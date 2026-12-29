English | [简体中文](README.zh-CN.md)

# agent

Pure-Lin AI Agent, RAG, tool-calling, policy guard, and DAG workflow orchestration engine built on top of the [Lin](https://github.com/linlang-dev/lin) ecosystem.

## Requirements

- Lin `>= 0.22.0`
- Pure-Lin dependencies: `lin-community/llm >=0.1.4`, `mcp >=0.1.0`, `vec-index >=0.1.0`, `tiktoken >=0.1.0`, `expr >=0.1.0`, `json-schema >=0.1.0`, `resilience >=0.1.0`, `kv >=0.1.0`

## Features

- **Multi-Provider Abstraction & Native TLS 1.3**: `ModelProvider` wraps `LlmProvider` (`llm >=0.1.4`, curl-free native TLS 1.3 with `LlmProviderKind` presets for `OpenAI`, `Anthropic`, and `Gemini`, `@When(BuildTarget.HAS_NET)`) and concurrency-safe `MockProvider` (including streaming chunk simulation via `PushStreamChunks` / `PushStreamChunksWithError`) for deterministic offline testing.
- **Validated Tool Registry & MCP Bridge**: `ToolRegistry` precompiles JSON Schemas (`json_schema`), validates arguments before dispatch, clips outputs on UTF-8 boundaries, recovers handler panics, and executes all user callbacks outside locks. `McpToolBridge` bridges `mcp` `tools/list` and `tools/call` payloads directly into `ToolRegistry`.
- **Fail-Closed Policy Guard**: `PolicyGuard` precompiles `expr` bytecode rules (zero dynamic `eval`) for pre-call (`Check`) and post-call (`CheckOutput`) allow/deny enforcement.
- **Bounded ReAct Agent Loop with Streaming Budget Abort**: `AgentLoop` enforces three hard budgets (`maxSteps`, `maxToolCalls`, `maxTotalTokens` via `tiktoken`), integrated with `resilience` retry backoff and circuit breaking. `RunStream` and `RunStreaming` emit incremental `StreamEvent` callbacks (`StepStarted`, `Token`, `ToolCalled`, `Completed`, `Error`) and abort streaming immediately when budgets are exceeded.
- **RAG Memory**: `RagMemory` provides pure in-memory cosine vector recall (`vec_index.FlatIndex`) with `tiktoken` context-window trimming. Optional `KvBackedMemory` (`@When(BuildTarget.HAS_FS && BuildTarget.HAS_THREADS)`) persists document text via `kv`.
- **Conditional, Parallel & HITL Acyclic Workflow Graph**: `WorkflowGraph` stores nodes and adjacency lists in a flat arena, performs iterative 3-color DFS cycle detection (`Validate` -> `.CycleDetected`), and supports:
  - Conditional routing via precompiled `expr` predicates (`AddConditionalEdge`)
  - Bounded parallel fan-out (`RunParallel` with `ParallelFanOutConfig` and `ParallelErrorPolicy`: `FailFast` / `CollectErrors`)
  - Human-in-the-loop approval gates & serializable checkpoints (`PauseForApproval`, `AddApprovalGate`, `WorkflowCheckpoint.ToJson` / `FromJson`, `Resume`, `ResumeWithDecision` with `ApprovalDecision`: `Approve`, `ModifyAndApprove`, `Reject`)

## Installation

Add to `lin.toml`:

```toml
[dependencies]
"lin-community/agent" = "0.1.2"
```

## Quick Start

```lin
import agent
import llm

let tools = agent.ToolRegistry.New()
_ = try tools.Register(agent.ToolSpec{
	name: "lookup_weather"
	description: "Returns weather for a city"
	schemaJson: "{\"type\":\"object\",\"properties\":{\"city\":{\"type\":\"string\"}},\"required\":[\"city\"]}"
	riskLevel: 1
}, (argsJson: String) => .Ok("Sunny 24C"))

var guard = agent.PolicyGuard.New()
try guard.AddDenyRule("no_high_risk", "riskLevel >= 3")

let mock = agent.MockProvider.New()
mock.PushToolCalls("thinking", [llm.ToolCall.Function("c1", "lookup_weather", "{\"city\":\"Shanghai\"}")])
mock.PushText("It is Sunny 24C in Shanghai.")

let loop = agent.AgentLoop.New(mock.AsProvider(), tools, guard, agent.AgentBudgets.Default())
let res = try loop.Run("You are a helpful assistant.", "Weather in Shanghai?")
```

### Streaming with Live Events

```lin
import agent

let res = try loop.RunStream("You are concise.", "Summarize Lin.", (ev: agent.StreamEvent) => {
	match ev {
		.Token(delta) => Print(delta)
		.ToolCalled(name, _) => Println("[tool] " + name)
		.Completed(steps, calls, tokens) => Println("done steps=" + steps.ToString() + " tokens=" + tokens.ToString())
		_ => ()
	}
})
```

### Conditional & Human-in-the-Loop Workflow

```lin
import agent

var g = agent.WorkflowGraph.New()
try g.AddNode("draft", (st: agent.WorkflowState) => .Next(st))
try g.AddApprovalGate("review", "requires manager approval")
try g.AddConditionalEdge("draft", "risk == \"high\"", "review")
try g.AddConditionalEdge("draft", "risk != \"high\"", "publish")
try g.AddNode("publish", (st: agent.WorkflowState) => .Done(st))
```

## Architecture & Safety Guarantees

- **No locks across callbacks**: `ToolRegistry.Call`, `AgentLoop`, and `WorkflowGraph.Run` always invoke user tool handlers, model providers, and workflow node handlers outside internal locks.
- **Fail-closed guards**: Invalid policy rule results or non-`Bool` expressions reject tool execution with `.ToolDenied`.
- **Hard budgets**: `maxSteps`, `maxToolCalls`, and `maxTotalTokens` terminate runaway loops and streaming responses with `.BudgetExceeded`.
- **Portability**: Core modules (`errors`, `provider`, `tools`, `guard`, `memory`, `loop`, `workflow`) avoid FS and threads; `KvBackedMemory` is gated behind `@file:When(BuildTarget.HAS_FS && BuildTarget.HAS_THREADS)` and `LlmProvider.Chat` / `ChatStream` behind `@When(BuildTarget.HAS_NET)`.

## Performance Baselines (Historical)

Historical baseline measured on `lin 0.20.2` (`aarch64-macos`, `samples=5`, `warmup=50ms`, `time=200ms`):

| Benchmark | Median | +/- | Mean | B/op | allocs/op |
| --- | ---: | ---: | ---: | ---: | ---: |
| `BenchToolValidateAndCall` | 19.8 us | 4.6% | 20.0 us | 1.0 KB | 10 |
| `BenchPolicyGuardEval` | 27.8 us | 20.3% | 29.7 us | 3.5 KB | 22 |
| `BenchRagRecallTop5` | 169.0 us | 5.9% | 174.0 us | 2.5 KB | 31 |
| `BenchAgentLoop5StepsMock` | 374.7 us | 5.1% | 376.8 us | 24.4 KB | 179 |

## Known Limitations

- `LlmProvider` delegates network calls to `lin-community/llm >=0.1.4` (callers must supply an API key for live OpenAI, Anthropic, or Gemini endpoints).
- `KvBackedMemory` requires `BuildTarget.HAS_FS && BuildTarget.HAS_THREADS` (matching `kv >=0.1.0`).
- `WorkflowGraph` enforces acyclic topologies (`Validate` rejects cycles with `.CycleDetected`) and bounded concurrency (`maxParallelConcurrency`, default `32`).

## Development

```bash
lin fetch .
lin fmt --check .
lin check --deny-warnings .
lin test --no-cache -v .
lin test --no-cache --race -v .
lin bench . --samples 5 --time 200ms
```

## License

Apache-2.0. See [LICENSE](LICENSE).

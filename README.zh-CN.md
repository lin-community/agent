[English](README.md) | 简体中文

# agent

基于 [Lin](https://github.com/linlang-dev/lin) 生态构建的纯 Lin AI Agent 编排引擎，整合多轮 ReAct 工具调用、JSON Schema 参数校验、MCP 桥接、`expr` 安全护栏、`tiktoken` 预算控制、`vec-index`/`kv` RAG 记忆以及支持条件/并行/人工审批的有向无环工作流图。

## 环境要求

- Lin `>= 0.22.0`
- 纯 Lin 依赖：`lin-community/llm >=0.1.4`、`mcp >=0.1.0`、`vec-index >=0.1.0`、`tiktoken >=0.1.0`、`expr >=0.1.0`、`json-schema >=0.1.0`、`resilience >=0.1.0`、`kv >=0.1.0`

## 核心能力

- **多厂商模型抽象与原生 TLS 1.3**：`ModelProvider` 统一封装 `LlmProvider`（基于零 `curl`、原生 TLS 1.3 的 `llm >=0.1.4`，通过 `LlmProviderKind` 内置 `OpenAI`、`Anthropic` 与 `Gemini` 预设，`@When(BuildTarget.HAS_NET)`）以及并发安全的离线 `MockProvider`（支持 `PushStreamChunks` / `PushStreamChunksWithError` 流式分片模拟）。
- **工具注册表与 MCP 桥接**：`ToolRegistry` 在注册阶段预编译 JSON Schema（`json_schema`），调用前严格校验参数，输出按 UTF-8 边界安全裁剪，自动 `recover` 工具 panic，并保证所有回调都在锁外执行。`McpToolBridge` 可直接将 `mcp` 的 `tools/list` / `tools/call` 桥接至 `ToolRegistry`。
- **默认拒绝的安全护栏**：`PolicyGuard` 使用 `expr` 预编译字节码规则（零动态 `eval`），支持调用前 `Check` 与调用后 `CheckOutput` 规则拦截。
- **支持流式预算中止的 ReAct 循环**：`AgentLoop` 强制限制 `maxSteps`、`maxToolCalls` 与 `maxTotalTokens`（通过 `tiktoken` 计数），并内置 `resilience` 重试退避与三态熔断器。`RunStream` 与 `RunStreaming` 实时回调 `StreamEvent`（`StepStarted`、`Token`、`ToolCalled`、`Completed`、`Error`），并在超预算时立即中止流式输出。
- **RAG 记忆层**：`RagMemory` 默认纯内存实现（`vec_index.FlatIndex` 余弦检索 + `tiktoken` 上下文窗口裁剪）；可选的 `KvBackedMemory`（`@When(BuildTarget.HAS_FS && BuildTarget.HAS_THREADS)`）通过 `kv` 持久化文档原文。
- **条件路由、并行扇出与 HITL 无环工作流图**：`WorkflowGraph` 采用扁平 Arena 存储节点与邻接表，执行三色 DFS 环检测（`Validate` 返回 `.CycleDetected`），并支持：
  - 基于预编译 `expr` 谓词的条件边路由（`AddConditionalEdge`）
  - 有界并行扇出（`RunParallel`，配合 `ParallelFanOutConfig` 与 `ParallelErrorPolicy`：`FailFast` / `CollectErrors`）
  - 人工审批门与可序列化检查点（`PauseForApproval`、`AddApprovalGate`、`WorkflowCheckpoint.ToJson` / `FromJson`、`Resume`、`ResumeWithDecision` 及 `ApprovalDecision`：`Approve`、`ModifyAndApprove`、`Reject`）

## 安装

在 `lin.toml` 中添加依赖：

```toml
[dependencies]
"lin-community/agent" = "0.1.6"
```

## 快速上手

```lin
import agent
import llm

let tools = agent.ToolRegistry.New()
_ = try tools.Register(agent.ToolSpec{
	name: "lookup_weather"
	description: "查询城市天气"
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

### 流式事件回调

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

### 条件分支与人工审批工作流

```lin
import agent

var g = agent.WorkflowGraph.New()
try g.AddNode("draft", (st: agent.WorkflowState) => .Next(st))
try g.AddApprovalGate("review", "requires manager approval")
try g.AddConditionalEdge("draft", "risk == \"high\"", "review")
try g.AddConditionalEdge("draft", "risk != \"high\"", "publish")
try g.AddNode("publish", (st: agent.WorkflowState) => .Done(st))
```

## 架构与安全保证

- **锁外执行外部回调**：`ToolRegistry.Call`、`AgentLoop` 与 `WorkflowGraph.Run` 均在锁外调用工具回调、模型提供者和工作流节点处理函数，避免队头阻塞与重入死锁。
- **安全失败关闭（Fail-Closed）**：策略规则求值异常或返回非 `Bool` 值时一律拒绝执行并返回 `.ToolDenied`。
- **硬预算防失控**：超步数、超工具调用次数、超 token 预算统一终止循环或流式响应并返回 `.BudgetExceeded`。
- **跨目标可移植**：核心模块无文件系统与线程依赖；`KvBackedMemory` 隔离在 `@file:When(BuildTarget.HAS_FS && BuildTarget.HAS_THREADS)` 后，`LlmProvider.Chat` / `ChatStream` 隔离在 `@When(BuildTarget.HAS_NET)` 后。

## 性能基准测试

在 `aarch64-macos`（**Lin `0.22.0`**，`lin bench --opt speed --time 100ms --samples 3 .`，100% 安全纯 Lin / 零 `unsafe`，原生 `Mutex` 并发锁与 Copy-on-Write 工具快照）下实测：

| 基准项 | `0.1.5` 基线 | `0.1.6` 优化后 | 变化 | B/op（`0.1.5` -> `0.1.6`） | allocs/op（`0.1.5` -> `0.1.6`） |
| --- | ---: | ---: | ---: | ---: | ---: |
| `BenchToolValidateAndCall` | `2.4 us` | **`2.3 us`** | **-1.8%** | `863 B` -> **`866 B`** | **`8`** |
| `BenchPolicyGuardEval` | `2.1 us` | **`2.0 us`** | **-2.7%** | `772 B` -> **`770 B`** | **`4`** |
| `BenchRagRecallTop5` | `15.5 us` | **`14.5 us`** | **-6.7%** | **`2.2 KB`** | **`26`** |
| `BenchAgentLoop5StepsMock` | `47.8 us` | **`42.7 us`** | **-10.7%** | `14.6 KB` -> **`12.3 KB`** | `121` -> **`98`** |

## 已知限制（Known Limitations）

- `LlmProvider` 委托 `lin-community/llm >=0.1.4` 发起网络调用（直连 OpenAI、Anthropic 或 Gemini 需由调用方提供 API Key）。
- `KvBackedMemory` 依赖 `BuildTarget.HAS_FS && BuildTarget.HAS_THREADS`（与 `kv >=0.1.0` 对齐）。
- `WorkflowGraph` 要求拓扑无环（`Validate` 对环返回 `.CycleDetected`），并行扇出受 `maxParallelConcurrency`（默认 `32`）限制。

## 本地验证

```bash
lin fetch .
lin fmt --check .
lin check --deny-warnings --include-tests .
lin test --no-cache -v .
lin test --no-cache --opt speed -v .
lin test --no-cache --race -v .
lin bench --opt speed --time 100ms --samples 3 .
```

## 许可证

Apache-2.0，详见 [LICENSE](LICENSE)。

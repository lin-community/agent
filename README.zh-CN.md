# agent

基于 [Lin](https://github.com/linlang-dev/lin) 生态构建的纯 Lin AI Agent 编排引擎，整合多轮 ReAct 工具调用、JSON Schema 参数校验、MCP 桥接、`expr` 安全护栏、`tiktoken` 预算控制、`vec-index`/`kv` RAG 记忆与有向无环工作流图。

## 核心能力

- **模型提供者抽象**：`ModelProvider` 统一封装 `LlmProvider`（基于 `llm@0.1.2`，兼容 OpenAI HTTP/HTTPS，`@When(BuildTarget.HAS_NET)`）以及并发安全的离线 `MockProvider`。
- **工具注册表与 MCP 桥接**：`ToolRegistry` 在注册阶段预编译 JSON Schema（`json_schema`），调用前严格校验参数，输出按 UTF-8 边界安全裁剪，自动 `recover` 工具 panic，并保证所有回调都在锁外执行（P8）。`McpToolBridge` 可直接将 `mcp` 的 `tools/list` / `tools/call` 桥接至 `ToolRegistry`。
- **默认拒绝的安全护栏**：`PolicyGuard` 使用 `expr` 预编译字节码规则（零动态 `eval`），支持调用前 `Check` 与调用后 `CheckOutput` 规则拦截。
- **三重硬预算 ReAct 循环**：`AgentLoop` 强制限制 `maxSteps`、`maxToolCalls` 与 `maxTotalTokens`（通过 `tiktoken` 计数），并内置 `resilience` 重试退避与三态熔断器。
- **RAG 记忆层**：`RagMemory` 默认纯内存实现（`vec_index.FlatIndex` 余弦检索 + `tiktoken` 上下文窗口裁剪）；可选的 `KvBackedMemory`（`@When(BuildTarget.HAS_FS && BuildTarget.HAS_THREADS)`）通过 `kv` 持久化文档原文。
- **无环工作流图**：`WorkflowGraph` 采用扁平 Arena 存储节点与邻接表，执行三色 DFS 环检测（`Validate` 返回 `.CycleDetected`），并支持 `PauseForApproval` / `Resume` 人工审批暂停与恢复。

## 环境要求

- Lin `>= 0.20.0`（已在 `lin 0.20.2` 验证）

## 安装

在 `lin.toml` 中添加依赖：

```toml
[dependencies]
"lin-community/agent" = ">=0.1.0"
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

## 架构与安全保证

- **锁外执行外部回调（P8）**：`ToolRegistry.Call`、`AgentLoop` 与 `WorkflowGraph.Run` 均在锁外调用工具回调、模型提供者和工作流节点处理函数，避免队头阻塞与重入死锁。
- **安全失败关闭（Fail-Closed）**：策略规则求值异常或返回非 `Bool` 值时一律拒绝执行并返回 `.ToolDenied`。
- **硬预算防失控**：超步数、超工具调用次数、超 token 预算统一返回 `.BudgetExceeded`。
- **跨目标可移植**：核心模块无文件系统与线程依赖；`KvBackedMemory` 隔离在 `@file:When(BuildTarget.HAS_FS && BuildTarget.HAS_THREADS)` 后，`LlmProvider.Chat` 隔离在 `@When(BuildTarget.HAS_NET)` 后。

## 性能基线（Performance Baselines）

测试命令：`lin bench . --samples 5 --time 200ms`（`lin 0.20.2 | aarch64-macos | samples=5, warmup=50ms, time=200ms`）：

| 基准项 | 中位数 | +/- | 均值 | 分配字节/次 | allocs/op |
| --- | ---: | ---: | ---: | ---: | ---: |
| `BenchToolValidateAndCall` | 19.8 us | 4.6% | 20.0 us | 1.0 KB | 10 |
| `BenchPolicyGuardEval` | 27.8 us | 20.3% | 29.7 us | 3.5 KB | 22 |
| `BenchRagRecallTop5` | 169.0 us | 5.9% | 174.0 us | 2.5 KB | 31 |
| `BenchAgentLoop5StepsMock` | 374.7 us | 5.1% | 376.8 us | 24.4 KB | 179 |

## 已知限制（Known Limitations）

- `AgentLoop` 流式 token 回调计划在 `0.2.0` 支持。
- `LlmProvider` 默认复用 `llm@0.1.2`（联网调用需由调用方提供 API Key）。
- `KvBackedMemory` 依赖 `BuildTarget.HAS_FS && BuildTarget.HAS_THREADS`（与 `kv@0.1.0` 对齐）；在 Linux `0.20.2` 下 `std.fs.File.Sync` 仅调用 `fflush`。
- `WorkflowGraph` 在 `.Next` 分支默认沿第一条出边流转，条件边路由将在后续版本补充。

## 本地验证

```bash
lin fetch .
lin fmt --check .
lin check --deny-warnings .
lin test --no-cache -v .
lin test --no-cache --race -v .
lin bench . --samples 5 --time 200ms
```

## 许可证

Apache-2.0，详见 [LICENSE](LICENSE)。

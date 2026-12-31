---
title: "Print Mode"
description: "Print 模式 (-p / --stdin): 非交互一次性执行, 复用 SDK 的 createAgentSession 装配完整会话, 订阅事件流输出 text 或逐行 stream-json; 覆盖旗标冲突矩阵、/ultra-code 特判、与交互模式的真实差异 (权限请求无消费方、计划审批无出口)、waitForBackground 等待策略、status 归并与退出码、result 汇总行字段"
local_path: "$HOME/github/yukino-code/packages/yukino"
local_commit: "71c95ef339fe06ced3af2515f2c2938e6cf033eb"
---

:::note[事实基线]

`$HOME/github/yukino-code/packages/yukino` · `71c95ef339fe` · `@yukino.js/yukino@0.0.31`

源码入口 · [`src/print/index.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/print/index.ts)、[`src/cli.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/cli.ts)、[`src/sdk/factory.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/sdk/factory.ts)

:::

Print 模式是非交互的执行模式: 一条命令进去, agent 循环跑完, 结果打印到 stdout, 进程退出; 用于脚本、CI 流水线和「把 Yukino 当 Unix 工具用」的组合场景。

```bash
yukino -p "explain this codebase"
yukino -p "fix the failing test" --output-format stream-json
echo "summarize the diff" | yukino --stdin
```

实现集中在 `src/print/index.ts` 的 `runPrintMode()`。它**不再自己拼装运行时**: 先用 `prepareInvocationSession()` 解析 cwd / config / system prompt 并开出 `SessionManager`, 再调 SDK 的 `createAgentSession()` 拿到一个和交互模式同源的 `AgentSession`, 订阅它的事件流按输出格式打印, 最后在 `finally` 里 abort、取 workflow 快照、dispose, 再取任务与消息快照。

```mermaid
flowchart TD
  A["-p prompt / --stdin / --output-format"] --> B["prepareInvocationSession: loadInvocation + SessionManager"]
  B --> C["createAgentSession: inputSource=print, 三个交互回调置为 unavailable"]
  C --> D["session.subscribe: 计数 turn_complete / 收集 tool_use / 捕获 error"]
  D --> E{outputFormat}
  E -- text --> F["stream_text 直接写 stdout"]
  E -- stream-json --> G["每个事件一行 JSON (jsonLine)"]
  C --> H["loadInvocationInput → parseCommand → session.prompt"]
  H --> I["status: completed 时 waitForBackground(60s)"]
  I --> J["finally: 必要时 abort → getWorkflowState → dispose → getTasks / getMessages"]
  J --> K["result 汇总行 + 退出码"]
```

## 旗标与解析

CLI 语法由 `src/cli.ts` 的 `createCliCommand()` 声明, print 模式由「给了 prompt 或给了 stdin」判定:

| 旗标                                             | 语义                                                            | 约束                                                                     |
| ------------------------------------------------ | --------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `-p <prompt>`                                    | 无终端执行一条 prompt, 值为 `-` 时读 stdin                      | 与 `--acp` / `--acp-ws` / `--remote` / `--rpc` / `--a2a` 冲突            |
| `--stdin`                                        | 从 stdin 读 prompt 文本                                         | 可与文本 prompt 合用, 与服务器模式互斥                                   |
| `--output-format text\|stream-json`              | 输出格式, 默认 `text`                                           | 单独出现 (没有 prompt/stdin) 报 `--output-format requires print mode.`   |
| `--session <id>` / `--continue` / `--no-persist` | 续写指定会话 / 续写 cwd 下最近的非空且未归档会话 / 全程只留内存 | 三者互相冲突; `--no-persist` 不能与 `--resume` 同用                      |
| `--resume [session-id]`                          | 提供 id 时续写指定会话, 省略 id 时打开 TUI 选择器               | Print 模式必须提供 id, 与 `--session`、`--continue`、`--no-persist` 互斥 |

```sh
yukino -p "继续上次的分析" --resume session-123
git diff | yukino -p "按文件总结下面的改动" --stdin
```

第一条的 session-123 需要换成本地会话 id. `tests/cli-args.test.ts` 验证 id 被写到 options.sessionId. 第二条由 `src/bootstrap/invocation.ts` 的 `loadInvocationInput` 把提示词、换行符和标准输入依次拼接.

prompt 也可以直接作为位置参数给出(`yukino "<prompt>"`), 与 `-p` 二选一, 同时出现报 `Prompt was already specified.`; prompt 本身以 `-` 开头时写成 `yukino -- "<prompt>"`, `--` 之后的 token 一律当数据。所有 usage 错误打印 `Error: <message>` 到 stderr 并以退出码 1 结束。没有 `--print` 长旗标。

运行时参数与交互模式同源, 且 print 模式额外支持覆盖:

- provider: `--provider` 指定名字, 否则走 `~/.yukino/config.yaml` 的 `default_provider` 下标 (`resolveDefaultProvider`, 越界回退第一个)
- 模型与思考档: `--model` / `--thinking` 作为 `overrides` 传给 `createAgentSession`
- 工作目录: `--cwd` 或 `process.cwd()`, 最终都会 `realpath` 后与 `SessionManager.cwd` 对齐
- 上下文窗口与输出上限: provider 的 `context_window` / `max_output_tokens`, 缺省分别是 `DEFAULT_CONTEXT_WINDOW = 1_000_000` 与 `DEFAULT_MAX_OUTPUT_TOKENS = 128_000`
- 权限: `--permission-mode` 或 config 的 `permission_mode`, 缺省 `default`

进程入口 `src/main.tsx` 在分发到 print 之前还会把 config 的 `env` 块灌进 `process.env`(只填空缺)、安装崩溃诊断、初始化遥测并 `setTelemetryMode("print")`, 结束时 `shutdownTelemetry()`; `runPrintMode` 抛出的异常被捕获后打印到 stderr 并置退出码 1(见 [telemetry](./telemetry.md))。

## prompt 的处理路径

prompt 先经 `loadInvocationInput()` 变成 `string | ContentBlock[]`, 再交给 `parseCommand()`(与交互模式同一套解析器, 见 [slash-command](./slash-command.md))。print 模式**只特判一条命令**:

- `/ultra-code <task>`: input 被替换为 `ULTRA_CODE_PROMPT` 加 `Task: <args>`, 引导主 agent 用 Workflow 工具编排多 agent(见 [workflow](./workflow.md))。

其余输入原样进入 session。其中 `/goal` 仍可用, 但拦截点是**会话层**`AgentSession.prompt`(内部调 `handleGoalCommand`, 见 [goal](./goal.md)); 而 `/workflows`、命名 workflow、skills 命令这类靠宿主分派层执行的命令在 print 下**不会生效**, 因为 `runPrintMode` 没有 `resolveCommand` 那一层, 它们会作为普通文本进入模型。多段输入会归一成 `{ text, attachments }`: 文本块拼接为 `text`, 非文本块放进 `attachments`。

## 与交互模式的差异

print 模式与交互模式**共用同一个 `createAgentSession()`**, 因此 hooks、skills、MCP、记忆召回、coordinator 模式、sandbox 全部按 config 生效, 不再是「print 不接线」的旧形态。真正的差异只有四处:

1. **三个交互回调没有消费方**。`onPermissionRequest`、`askUser`、`planApproval` 都指向同一个 `unavailable()`, 它把 `approvalRequired` 置真并 reject `Print mode requires explicit preauthorization or an interactive host`。于是任何需要用户点确认的操作 (权限询问、AskUserQuestion、计划审批) 都会让本次运行以 `failed` 收场, 而不是自动放行。
2. **没有 TUI**。没有流式渲染、没有会话切换、没有输入历史界面; 事件只用于写 stdout 与计数。
3. **inputSource 标记为 `print`**。输入历史的 `source` 枚举是 `cli` / `ws` / `print` / `rpc` / `acp` / `sdk`, 因此 print 会话在 `~/.yukino` 的输入历史里与交互式 (`cli`) 可区分。
4. **等待策略不同**。交互模式由人决定何时退出; print 模式在 `status === "completed"` 且未被 abort 时等一次 `waitForBackground({ timeoutMs: 60_000 })`, 把后台 agent 与 teammate 的结果纳入最终答案, 超时则记 `background_timed_out`。

:::warning

print 模式**不会**自动 `bypassPermissions`。它继承 `--permission-mode` / config 的设置; 若设置是 `default` 而任务触发了权限询问, 本次运行会直接失败。要在 CI 里跑无人值守任务, 应显式传 `--permission-mode bypassPermissions` 或 `acceptEdits`, 或预先写好允许规则 —— 反过来, 用 `bypassPermissions` 跑不可信输入等于任意代码执行(权限模型见 [permission](./permission.md))。

:::

会话持久化: 默认由 `SessionManager.create(cwd, { persist })` 新建会话并落 `~/.yukino/yukino.db`; `--session` / `--continue` 走 `SessionManager.open()` 续写, `--continue` 且 cwd 下没有任何会话时报 `No session is available to continue`; `--no-persist` 只留内存, 因此不会出现在 `--resume` 列表里。工具产物 (大输出溢写文件) 由 `createAgentRuntime({ cleanupArtifacts: false })` 保留。

## 工具集

工具注册表由 `createAgentRuntime()` 按 config 装配, print 模式不额外增删, 只透传三个命令行开关: `--tools <names>`(允许清单)、`--exclude-tools <names>`(排除清单)、`--no-tools`(连同间接调用一起禁用)。若 config 开了 `enable_coordinator_mode`, leader 拿到的仍是 coordinator 过滤器, 只保留编排类工具, 读写代码一律委派 teammate(见 [agent-team](./agent-team.md))。

MCP 也走同一条装配路径: `initializeMCPServers()` 连上配置的 server, `refreshMcpTools()` 注册包装工具, 再用 `decideAndApply()` 按「全部 MCP schema 的总大小 vs 上下文窗口」决定 eager / native / dispatch(见 [mcp](./mcp.md))。

结构化交付仍是 `SyntheticOutput` 工具: 工具输出即 JSON 文本, 在 stream-json 下随 `tool_result` 事件原样可见; print 模式注册的是无 schema 版本, 交付格式靠 prompt 约定(见下文)。

## text 输出

`stream_text` 事件直接写 stdout, 边生成边输出。循环结束后补一个换行, 再逐条打印非 shell 后台任务的 `[name: status]` 与输出; teammate 的 `[name: status]` 与最后一条消息同理。错误不走 stdout: `Print failed: <message>` 或 `Print stopped: an interaction requires preauthorization or an interactive host.` 一律写 stderr。

```text
$ yukino -p "总结 src/agent/index.ts 的职责"
Agent 循环封装: run() 是一个 AsyncGenerator...
```

## stream-json 输出

每个 `SessionEvent` 都以 `jsonLine(event)` 原样写成一行 JSON —— **没有字段映射、没有白名单**, 所以新增事件类型会自动出现在输出里。唯一的改写是 `Error` 实例被序列化成 `{ name, message, cause?, errors? }`(`AggregateError` 额外带 `errors`), 避免 `JSON.stringify(Error)` 得到 `{}`。

```jsonc
{ "sequence": 12, "sessionId": "…", "runId": "…", "source": "agent",
  "type": "stream_text", "payload": { "text": "Agent 循环封装..." } }
{ "type": "tool_use", "payload": { "toolName": "ReadFile", "toolId": "toolu_1", "args": { "file_path": "src/agent/index.ts" } } }
{ "type": "tool_result", "payload": { "toolName": "ReadFile", "toolId": "toolu_1", "output": "...", "isError": false, "elapsed": 0.02 } }
{ "type": "turn_complete", "payload": { ... } }
{ "type": "error", "payload": { "error": { "name": "Error", "message": "..." } } }
```

每条事件还带 `sequence`(单调递增)、`sessionId`、`runId` 与 `source`(`session` / `agent` / `task` / `subagent`)四个信封字段, 便于消费方去重与按来源分流。

由于事件对象直接序列化, 消费方应按 `type` 分支读取 `payload`, 并对未知类型做忽略处理 —— 这是把「白名单」的维护成本从工具侧转移到消费侧的取舍。

结束时的最后一行永远是汇总:

```jsonc
{
  "type": "result",
  "status": "completed",            // completed | failed | aborted
  "result": "Agent 循环封装: run() 是一个 AsyncGenerator...",
  "stop_reason": "end_turn",        // aborted 时固定为 interrupted
  "session_id": "…",
  "run_id": "…",
  "duration_ms": 8420,
  "num_turns": 3,
  "tool_calls": ["ReadFile", "Grep"],
  "usage": { "inputTokens": 12000, "outputTokens": 340, ... },
  "tasks": [ ... ],                 // session.getTasks()
  "workflows": [ ... ],             // session.getWorkflowState()
  "teammates": [ ... ],             // waitForBackground 的 teammates
  "error": { "name": "Error", "message": "…" }
}
```

`result` 取 `PromptResult.text`, `num_turns` 数 `turn_complete` 事件, `tool_calls` 是 `tool_use` 事件里的工具名序列, `usage` 直接用会话返回值。失败时还会追加 `approval_required: true`、`background_timed_out: true`、`cleanup_errors: [...]` 三个可选字段; 即使中途出错, 已产生的部分文本仍在 `result` 里。

## 退出行为

状态归并只有三步, 但决定了退出码:

1. `controller.signal.aborted` 或 `result.status === "aborted"` → `aborted`, 退出码 **130**(收到 SIGINT)或 **143**(SIGTERM)
2. 否则只要命中 `runError`、`approvalRequired`、`cleanupErrors.length > 0`、`result.status !== "completed"` 任一 → `failed`, 退出码 **1**
3. 其余 → `completed`, 退出码 **0**

`runError` 有三个来源: `error` 事件的 `payload.error`、`prompt()` 抛出的异常、以及退出前的失败探测 —— 非 shell 后台任务 `status === "failed"`、teammate 失败、`backgroundTimedOut` 都会补一个错误, 让「主循环看起来成功但后台挂了」的场景仍然失败退出。

`finally` 的顺序是固定的: 若已 abort / 有错 / 需要审批 / 状态非 completed, 先 `session.abort("background")` 停掉在跑的 agent 与工具; 然后取 `getWorkflowState()` 快照并 `session.dispose()`; 最后取 `getTasks()` 与 `getMessages()`(回填进 `result.messages`)。所有清理异常只进 `cleanupErrors`, 不掩盖原始错误、不改变已打印的内容。SIGINT/SIGTERM 监听器用 `process.once` 注册并在 finally 里移除。

## 结构化交付: SyntheticOutput

脚本场景往往需要机器可读的结果而不是散文; `SyntheticOutputTool` 让 agent 以结构化 JSON 交付最终结果, 在 stream-json 下随 `tool_result` 事件原样可见:

```bash
yukino -p "分析这个仓库的依赖, 用 SyntheticOutput 交付 { outdated: string[] }" \
  --output-format stream-json
```

工具本身支持带一份 JSON Schema 做交付校验, 但 print 模式注册的是无 schema 版本, 校验交给 prompt 约定。coordinator 模式下 SyntheticOutput 是 leader 白名单里的交付通道 —— leader 不动手干活, 汇总各 teammate 的结果后用它输出终稿(见 [agent-team](./agent-team.md))。

---

**延伸阅读**

- [react-and-agent-loop](./react-and-agent-loop.md): 事件流的生产端与消费顺序
- [permission](./permission.md): 权限模式矩阵与 `bypassPermissions` 的风险
- [mcp](./mcp.md): MCP 连接时机与 eager / native / dispatch 决策
- [goal](./goal.md): 会话内持久目标的续跑与预算总结
- [workflow](./workflow.md): `/workflows` 与命名 workflow 在非交互场景的执行路径

## 脚本怎么判断任务是否完成

一次运行里可能先输出文本, 再执行工具, 最后才返回状态. 读取 stream-json 时保留最后的结果并等待进程退出, 避免收到第一段文本就关闭管道

如果调用方要在执行中回复授权或连续发送多个请求, 使用 [RPC](./rpc.md), 分别处理响应、事件和交互

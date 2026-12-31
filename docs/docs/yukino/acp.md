---
title: "ACP: Agent Client Protocol 接入"
description: "yukino 的 ACP 支持: --acp 走 stdio、--acp-ws 走 WebSocket, 用 @agentclientprotocol/sdk 把 agent 会话暴露给编辑器客户端; 覆盖 initialize 能力声明、new/load/resume/list/close 会话生命周期、prompt 回合到 SessionUpdate 的映射、工具种类与权限请求、模型选择与传输安全"
local_path: "$HOME/github/yukino-code/packages/yukino"
local_commit: "71c95ef339fe06ced3af2515f2c2938e6cf033eb"
---

:::note[事实基线]

`$HOME/github/yukino-code/packages/yukino` · `71c95ef339fe` · `@yukino.js/yukino@0.0.31`

源码入口 · [`src/acp/agent.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/acp/agent.ts)、[`src/acp/turn.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/acp/turn.ts)、[`src/acp/updates.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/acp/updates.ts)、[`src/acp/websocket.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/acp/websocket.ts)

**行为验证** · [`tests/acp-session-config.test.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/tests/acp-session-config.test.ts)

当前模型若不在候选列表，先补入再计算重名标签。测试中三个重名项显示为 `[1]`、`[2]`、`[4]`，编号对应完整列表的位置。客户端提交选择时应使用选项的 `value`。

:::

ACP (Agent Client Protocol) 是编辑器与 coding agent 之间的标准协议: 编辑器负责工作区、文件视图与对话框, agent 负责推理与工具执行。它和另外两条协议正交 —— [MCP](./mcp.md) 解决「agent 接入工具」, [A2A](./a2a.md) 解决「agent 接入 agent」, ACP 解决「编辑器接入 agent」。

Yukino 的 ACP 实现集中在 `src/acp/`, 两种传输共用同一个 `AcpAgent`:

| 旗标              | 传输           | 说明                                                      |
| ----------------- | -------------- | --------------------------------------------------------- |
| `--acp`           | stdio (ndjson) | 子进程模式, 客户端把 stdin/stdout 交给 `ndJsonStream`     |
| `--acp-ws [addr]` | WebSocket      | 默认 `127.0.0.1:18889`, 路径 `/acp`, 只允许 loopback 地址 |

两种模式都与 `--rpc`、`--remote`、`--a2a`、`-p`、`--stdin`、`--attachment`、`--resume`、`--session`、`--continue` 冲突 (`cli.ts` 的 `acpConflicts`), `--acp` 与 `--acp-ws` 也互斥。

```mermaid
flowchart TD
  C[编辑器客户端] -->|initialize| I[能力声明]
  C -->|session/new · load · resume| S[AcpAgent 会话表]
  C -->|session/prompt| T[AcpTurn]
  T --> A[AgentSession.prompt]
  A -->|StreamEvent| U[SessionUpdate 映射]
  U -->|agent_message_chunk · tool_call · usage_update| C
  A -->|工具需要确认| P[client.session.requestPermission]
  P --> C
  C -->|session/cancel| T
  T -->|stopReason| C
```

## 一、两种传输

### 1.1 stdio

`runAcpMode` (`src/acp/stdio.ts`) 把 stdio 包成 SDK 需要的 Web Stream 对:

- 输入是 `Readable.toWeb(process.stdin)`, 输出包一层 `Writable` 直接写 `process.stdout`, 再交给 `ndJsonStream`
- 连接建立后立刻把 `stdout.write` 重定向到 stderr —— 业务代码和第三方库往 stdout 打日志不会污染协议帧
- `SIGINT` 置退出码 130、`SIGTERM` 置 143 并关闭连接; 输出流出错也关闭连接
- 连接关闭时 `host.dispose()` 释放会话, 再恢复 `stdout.write` 并摘掉监听器

### 1.2 WebSocket

`startAcpWebSocketServer` (`src/acp/websocket.ts`) 在一个裸 HTTP server 上挂 `ws` 的 `noServer` 升级:

- 地址经 `parseAcpWebSocketAddress` 解析, 必须命中 `LOOPBACK_HOSTS`, 否则报 "ACP WebSocket must listen on a loopback address."; 端口 0 表示临时端口
- 每次启动生成一个随机访问 token, 升级请求由 `authorizeWebSocketRequest` 校验路径 `/acp` 与 `?token=` 查询参数, 不合法直接 `rejectWebSocketUpgrade`
- 帧上限取 SDK 的 `DEFAULT_MAX_MESSAGE_BYTES`; 每条连接创建一个独立 `AcpAgent`, 连接关闭时 `dispose`
- 启动后在 stderr 打印 `ACP WebSocket listening at ws://...`, 关闭时先停 HTTP、断开所有连接, 再关 `AcpServer` 与 `WebSocketServer`

## 二、能力声明

`initialize` 直接返回常量, 不做协商 (`src/acp/agent.ts`):

```ts
const capabilities = {
  protocolVersion: PROTOCOL_VERSION,          // 来自 SDK
  agentInfo: { name: "yukino", title: "Yukino", version },
  authMethods: [],
  agentCapabilities: {
    loadSession: true,
    promptCapabilities: { image: true, embeddedContext: true },
    mcpCapabilities: { http: true },
    sessionCapabilities: { list: {}, resume: {}, close: {} },
  },
};
```

- 不支持认证: `authenticate` 一律抛 "No ACP authentication method is configured"
- 图像与内嵌上下文由 [content.ts](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/acp/content.ts) 转换: `text` 原样, `image` 与内嵌 `blob` 走 base64 图片块, `resource_link` 拍平成「标题 (uri) + 描述」文本, `resource` 的文本按「uri + 正文」拼接; 音频直接拒绝
- 客户端传来的 `additionalDirectories` 与 `systemPrompt` 不支持, 报 "Additional workspace roots and client system prompts are unsupported"

## 三、会话生命周期

`AcpAgent` 用 `sessions: Map<sessionId, ActiveSession>` 管理活跃会话, 每个 `ActiveSession` 持有 `AgentSession`、`SessionManager`、当前 MCP server 列表, 以及正在跑的 `AcpTurn`。

| 请求                      | 行为                                                                                                        |
| ------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `session/new`             | 校验 cwd 是绝对路径且真实存在 (`realpath` + `stat`), 建 `AgentSession`, 返回 `sessionId` 与 `configOptions` |
| `session/load`            | 复用或重建会话, 并把历史用 `replayHistory` 回放给客户端                                                     |
| `session/resume`          | 同上但不回放历史; `--no-persist` 下会话不存在时报 "Saved sessions cannot be restored with --no-persist."    |
| `session/list`            | 按 `ACP_SESSION_PAGE_SIZE = 50` 分页: 传 `cwd` 只列该项目, 省略则列全部项目; 坏会话被过滤掉                 |
| `session/close`           | 关闭并从表里移除; 正在加载中的会话报 "The session is already processing a request."                         |
| `session/prompt`          | 建一个 `AcpTurn` 跑这一轮, 同一会话已有回合或 `isBusy` 时拒绝                                               |
| `session/setConfigOption` | 只接受 `configId = "model"`                                                                                 |
| `session/cancel`          | 通知处理, 直接取消当前回合的 `AcpTurn`                                                                      |

两个细节:

- 会话 id 必须匹配 `^[A-Za-z0-9_-]+$` 且长度不超过 128, 否则报 "Invalid session ID"
- 恢复时如果传入的 MCP server 列表与活跃会话不同, 持久会话会被关掉重建; 内存会话 (`--no-persist`) 直接报 "The MCP servers of an in-memory session cannot be changed during restoration."

## 四、回合与更新映射

`AcpTurn` (`src/acp/turn.ts`) 订阅 `AgentSession` 的事件流, 把内部 `StreamEvent` 翻译成 ACP 的 `SessionUpdate`; 所有更新经 Promise 队列串行发送, 保证顺序:

| 内部事件             | SessionUpdate                                      |
| -------------------- | -------------------------------------------------- |
| 助手文本增量         | `agent_message_chunk`                              |
| 推理 / thinking 增量 | `agent_thought_chunk`                              |
| token 用量           | `usage_update`                                     |
| 工具开始             | `tool_call`（含 kind、标题、位置、原始参数）       |
| 工具结束 / 中断      | `tool_call_update`（status 为 completed / failed） |
| 用户消息回放         | `user_message_chunk`                               |

工具种类由 `ACP_TOOL_KINDS` 固定映射 (`src/acp/constants.ts`): `ReadFile` → `read`, `WriteFile` / `EditFile` → `edit`, `Glob` / `Grep` / `ToolSearch` → `search`, `Bash` / `PowerShell` / `CodeMode` / `ComputerUse` → `execute`, `Agent` / `TaskStop` / `TaskOutput` / `TodoWrite` → `think`, `EnterPlanMode` / `ExitPlanMode` → `switch_mode`, `WebFetch` → `fetch`, 其余为 `other`。`read` / `edit` / `search` 还会附带 `locations`, 让编辑器跳到对应文件。

回合结束的 `stopReason`: 内部 `budget_limited` → `max_tokens`, `max_tokens` / `max_turn_requests` / `refusal` 原样透传, 中止 → `cancelled`, 其余 → `end_turn`; 会话内部失败抛 `internalError`。`finally` 里取消剩余权限请求, 把未收尾的工具统一补一条 `failed` 的 `tool_call_update`。

### 4.1 权限与 plan 审批

工具需要人确认时, `AcpTurn` 发 `client.session.requestPermission`: 选项是 `allow_once` ("Allow once") / `reject_once` ("Deny"), 权限层给出可记忆 pattern 时再插入一个 `allow_always` ("Always allow ..."); 客户端的选择映射成 `allow` / `allowAlways` / `deny` 交回权限层; 等待期间权限请求进 `permissions` 集合, 回合取消时一并作废。

`ExitPlanMode` 走同一条通道但文案不同: 标题固定为 "Approve Yukino's plan", 正文是 plan 文本, 选项是 "Approve plan" (`allow_once`) 与 "Reject plan" (`reject_once`)。plan 审批的完整语义见 [permission](./permission.md) 与 [react-and-agent-loop](./react-and-agent-loop.md)。

## 五、模型选择

`sessionConfig` (`src/acp/session-config.ts`) 只暴露一个 `select`: `id = "model"`、`category = "model"`。

- 选项值不是模型名, 而是 `sha256(JSON.stringify([name, protocol, base_url, model]))` 的 hex, 因此同名模型在不同 provider 下不会撞值
- 标签形如 `<model> (<provider name>)`; 标签重复时追加 `[序号]` 区分
- `setConfigOption` 用同样的哈希反查候选模型, 命中才切换; 未知 id 或未知值报 "Unknown session config option or value" / "Unknown model"
- 当前模型不在候选列表里时, 会被临时插到列表首位, 保证客户端总能看到当前选择

## 六、与另外两种服务端的取舍

- **ACP vs RPC**: `--rpc` 是 Yukino 自己的 JSONL 协议, 客户端要理解 Yukino 的消息类型; ACP 是跨产品标准, 编辑器只认 ACP 就能接任何 agent
- **ACP vs A2A**: A2A 面向「另一个 agent 派任务」, 有 agent card、task 生命周期与流式状态; ACP 面向「人在编辑器里对话」, 有权限弹窗、文件跳转、plan 审批
- **共用内核**: 三种宿主都走 `AgentSession`, 差别只在事件如何映射到协议消息; 会话记录、权限判定、工具执行、压缩与记忆完全复用

## 模型列表里为什么有两个同名选项

[`tests/acp-session-config.test.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/tests/acp-session-config.test.ts) 构造了模型名和 provider 名相同、base_url 不同的配置

1. 当前配置不在可选列表里时, 先补进列表再给重名项编号
2. 显示名里的 `[4]` 代表列表位置, 中间可能穿插其它模型
3. 编辑器用 `currentValue` 匹配选项的 value, 不能把带编号的显示名保存成模型 id

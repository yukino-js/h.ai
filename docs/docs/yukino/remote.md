---
title: "Remote 模式: Express + 同端口 WebSocket 桥的浏览器 Agent 服务"
description: "Remote 模式把 Yukino 变成本地 Web 服务: Express HTTP 与同端口 WebSocket 桥把终端 Agent 循环暴露给浏览器 React 前端; 覆盖 127.0.0.1:18888 默认地址, token + 同源 WS 接入控制, 18 种入站 / 48 种出站消息协议, 请求生命周期与心跳, 前端组件与离线队列, 优雅关闭"
local_path: "$HOME/github/yukino-code/packages/yukino"
local_commit: "71c95ef339fe06ced3af2515f2c2938e6cf033eb"
---

:::note[事实基线]

`$HOME/github/yukino-code/packages/yukino` · `71c95ef339fe` · `@yukino.js/yukino@0.0.31`

源码入口 · [`src/remote/server.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/remote/server.ts)、[`src/remote/protocol.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/remote/protocol.ts)、[`src/bootstrap/tool-registry.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/bootstrap/tool-registry.ts)

:::

Remote 模式把 Yukino 变成一个本地 Web 服务: Express HTTP 服务器 + 同端口的 WebSocket 桥, 浏览器打开一个 React 前端, 得到与终端 UI 功能对齐的聊天界面 —— 流式回复、工具执行卡片、权限对话框、plan 审批、slash 命令、模型/provider 切换都在这里发生。

场景: 手机/平板访问开发机上的 agent、长跑任务放到服务器上跑、把 Yukino 嵌进自己的 Web 工作台。它和 [a2a](./a2a.md) 一样是服务器形态, 区别在于 Remote 服务的是浏览器里的人。本文按「启动与接入控制 → 架构装配 → WebSocket 协议 → 浏览器前端 → 生命周期」的顺序展开, 读者可以据此定位每一条断言对应的源码入口。

```mermaid
flowchart TB
  B["浏览器 React 前端"] -->|"WebSocket JSON 帧, 双向 zod 校验"| RS["RemoteServer (Express + ws)"]
  RS -->|"bridgeEvent: AgentEvent → WS 消息"| RA["AgentRuntime (封装全部 agent 状态)"]
  RA --> LLM["LLMClient (模型/provider 运行时可切换)"]
  RA --> TR["ToolRegistry (基座工具 + LoadSkill + teams + Agent + Workflow + MCP)"]
  RA --> CM["ConversationManager + 会话持久化 (SQLite 会话记录)"]
  RA --> FH["FileHistory (rewind 快照) + TaskList (共享任务板)"]
  RA --> PC["PermissionChecker (权限请求转发浏览器)"]
  RA --> HM["HookEngine / SkillCatalog / MemoryManager"]
  RA --> TM["TeamManager + TaskManager (teammate 与后台任务)"]
```

## 一、启动与地址解析

```bash
yukino --remote                  # 监听 127.0.0.1:18888
yukino --remote 9000             # 自定义 loopback 端口 (":9000" 也可以)
yukino --remote 0.0.0.0:9000     # 显式暴露到所有网卡 (没有内置鉴权)
yukino --remote 0                # OS 分配端口, 实际地址打印到 stderr
```

### 1.1 地址解析规则

来源: `src/cli.ts`（`--remote` 参数解析）、`src/remote/address.ts`（`parseRemoteAddress`）。

- 地址由 `parseRemoteAddress` 解析: 纯数字按端口处理 (`"9000"` 等价于 `":9000"`), 也接受 `host:port` 和 `[IPv6]:port`; host 缺省回落 `127.0.0.1`, 即默认只绑定 loopback, 绑定非 loopback 地址必须显式写 host; 缺省端口 `18888`, 合法范围 0-65535（`allowEphemeral: true` 时端口 0 合法, 否则下限为 1）。
- 端口 `0` 时由 OS 选空闲端口, listen 成功后把实际地址写到 stderr: `Remote server listening at http://<host>:<port>/#token=<accessToken>`（`src/remote/server.ts` 监听成功分支）。走 stderr 是为了不污染 stdout 上的 JSONL 日志流。
- HTTP 侧由 Express 托管打包好的浏览器前端（`src/remote/browser` 单独构建, `pnpm build:browser`, 产物落在 `browser/dist`; 发布时随 CLI dist 一起打包, 运行时按 `BROWSER_DIST` 候选路径定位）。另有 `/health` 探针返回 `{ status: "ok", remote: true, clients }`; 未命中的路径回退 `index.html` 支撑 SPA 路由。
- 配置装载与终端一致: `loadConfig(undefined, { allowEmptyProviders: true })` 允许空 provider 启动（失败留到运行时暴露）, 项目级 MCP 配置合并、hooks、sandbox、coordinator、`enable_memory` 等开关全部透传给 `RemoteServer`（`src/main.tsx` 的 `runRemoteMode`）。

### 1.2 WS 接入控制

来源: `src/remote/websocket-security.ts`（`authorizeWebSocketRequest`）。

- 每个 `RemoteServer` 实例构造时生成一次性访问 token: `randomBytes(32)` 编码为 base64url; 升级请求必须在 `?token=` 查询参数里携带, 用 `timingSafeEqual` 做时序安全比较（长度先比对再比较内容）, 不匹配返回 401。
- 升级路径必须是 `/ws`（否则 404）; `Origin` 头存在时必须与 `Host` 同源且协议为 `http:` 或 `https:`, 防浏览器跨站 WebSocket 劫持, 违反返回 403; 不带 Origin 的非浏览器客户端不受此限。
- token 只经 stderr/URL fragment 本地分发: 前端从 `location.hash` 读出后存入 `sessionStorage`（键 `yukino.remote.accessToken`）并把 fragment 从地址栏抹掉, 之后连接 `ws(s)://<host>/ws?token=...`; 页面收到新的 `#token=...` 导航（服务器重启换新 token）会自动采纳并重连。

:::warning

HTTP 层**没有任何账号体系**, 暴露到公网必须自己套反向代理 + 认证。

:::

## 二、架构装配

### 2.1 Agent 懒创建与共享会话

来源: `src/remote/server.ts`（`ensureAgent`、`buildEnvironment`）、`src/remote/runtime-environment.ts`（`createRuntimeEnvironment`）、`src/runtime/factory.ts`（`createAgentRuntime`）。

- agent 装配有懒创建兜底: 首个 WS 客户端连接时（配置了 provider 才触发）不阻塞地尝试 `ensureAgent()`, 内部经 `createRuntimeEnvironment()` 调 `createAgentRuntime` 组装 runtime; 失败（例如 provider 未配置）只记一条错误日志并向所有客户端广播 `error`, 推迟到第一条消息重试。初始化去重靠共享的 `agentInitPromise`, 并发请求只会触发一次装配。
- runtime 持有的是引擎的 `AgentRuntime`(会话句柄的唯一形态): 模型、工具注册表、会话、文件历史、任务板、权限检查器、hooks / skills / 记忆都在这一层, remote 只负责把事件翻译成 WS 消息。会话命令（`tree`、`fork`、`clone`、`export` 等）的占位注册已收敛到默认命令注册表, `createRuntimeEnvironment` 只负责重载项目资源, 不再补注册这批名字。
- 与 [terminal-ui](./terminal-ui.md) 共享同一套 Agent 循环和会话存储: remote 会话经同一套 `SessionManager` 写进 `~/.yukino/yukino.db`, 既能被 CLI `--resume` 恢复, 也能在浏览器里用 `/resume` 选择器恢复（最多列 50 条, `SESSION_LIST_LIMIT`）。
- 记忆的后台整理（consolidation）在 remote 和交互式 UI 都会运行, 同一套 `MemoryConsolidator` 门槛: 距上次整理 ≥ 24h、会话数 ≥ 5、文件锁互斥（`src/memory/constants.ts` 的 `DEFAULT_MIN_HOURS` / `DEFAULT_MIN_SESSIONS`）。

### 2.2 工具装配

来源: `src/bootstrap/tool-registry.ts`（`createToolRegistry`）、`src/runtime/factory.ts`（追加注册段）。

- `createToolRegistry` 给出 20 个基座工具, 其中 18 个无条件注册: Goal、TodoWrite/TeamTodoWrite(Todo 槽位二选一)、TaskOutput、Bash、PowerShell、ComputerUse、EditFile、ApplyPatch、EnterWorktree、ExitPlanMode、ExitWorktree、ReadFile、ToolSearch、McpCall、WriteFile、Glob、Grep、WebFetch; 另两个按条件注册: CodeMode(`code_mode.mode !== "off"`) 与 EnterPlanMode(显式 `enableModelPlanMode`, 未给时按 `interactionMode !== "non-interactive"` 决定, 非交互宿主默认不注册; 见 [function-calling](./function-calling.md))。
- 追加注册统一在 `createAgentRuntime` 里完成, 终端与 remote 共用同一份: LoadSkill、AskUserQuestion(仅在宿主提供了 `askUser` 回调时)、TeamCreate/SendMessage/TeamDelete/TeamList/TaskStop、Agent、Workflow(`attachWorkflow`)、MCPResources 与 MCP 工具包装; InstallSkill 在 `loadProjectResources !== false`(即项目可信) 时注册, remote 与终端一致, 差别只在各自的信任来源。
- skills 同时被接成 slash 命令: inline 模式注册为 `prompt` 类型, fork 模式注册为 `skill_fork` 类型（隔离 subagent 里执行, 见 [skills](./skills.md)、[slash-command](./slash-command.md)）。

## 三、WebSocket 协议

JSON 帧为 `{ type, data }`。双向 schema 定义在 `src/remote/protocol.ts`，按 `type` 区分消息。服务端 JSON 解码后用 `ClientMessageSchema.safeParse()` 校验，失败时记警告并丢弃。浏览器用共享的 `isServerMessage()` 校验服务端帧。

### 3.1 client → server（18 种）

`ClientMessageSchema` 定义客户端帧，`src/remote/server.ts` 的 `handleWsMessage` 负责分发。

| type                   | 用途                                    |
| ---------------------- | --------------------------------------- |
| user_message           | 发送用户消息（运行中则转为 steering）   |
| permission_response    | 权限请求应答 allow / deny / allowAlways |
| ask_user_response      | AskUserQuestion 应答                    |
| plan_approval_response | plan 审批应答 yolo / manual / feedback  |
| set_permission_mode    | 切换权限模式                            |
| model_list_request     | 请求当前 provider 的模型列表            |
| model_select           | 切换模型                                |
| provider_list_request  | 请求 provider 列表                      |
| provider_select        | 切换 provider                           |
| provider_save          | 保存 provider 配置                      |
| rewind_list_request    | 请求可回退的快照列表                    |
| rewind_action          | 执行回退                                |
| file_complete_request  | 文件路径补全（@ 提及）                  |
| image_upload           | 上传图片附件                            |
| background_shells      | 前台 shell 转后台（等价终端 Ctrl+B）    |
| mcp_app_request        | MCP app 交互请求                        |
| cancel                 | 中断当前 agent loop                     |
| ping                   | 心跳, 回 pong                           |

### 3.2 server → client（48 种）

`src/remote/protocol.ts` 的 `ServerMessageSchema` 定义 48 个消息类型。

- **连接与会话**: connected（session/cwd/streaming）、commands（slash 命令列表）、status（model/provider/permissionMode/thinkingLevel/thinkingLevels/sandboxEnabled/sandboxAutoAllow/contextWindow 快照）、session_list、runtime_status（运行时状态）、session_tree（会话树）、input_prefill（填入输入框）、clear、command_done、run_state（streaming）、pong、system（系统消息, 可带 markdown 标记）。
- **历史回放**: replay_user、replay_assistant。
- **流式输出**: stream_text、stream_end、thinking_text。
- **工具**: tool_use（toolId/toolName/args）、tool_result（output/isError/elapsed/mcpApp）、tool_output（增量输出）。
- **交互**: permission_request（id/toolName/description/rememberPatterns）、ask_user（id/questions）、plan_approval_request（id/planPath/planContent）、plan_approval_closed、interaction_snapshot（pendingIds/planId, 供重连方一次性对齐待决交互）、request_expired（待决请求失效）。
- **steering**: steering_queued、steering_delivered（流式期间追加消息）。
- **生命周期**: turn_complete（turn）、loop_complete（stopReason/totalTurns/elapsed）、usage（inputTokens/outputTokens/contextTokens/contextWindow）、error、compact、retry（reason/waitMs）。
- **面板与状态**: history、todo_update（boardId/tasks）、subagents、background_tasks、teammates、followups。
- **配置与选择器**: model_list、provider_list、rewind_list、thinking_form、file_complete_response、image_saved、image_error。
- **MCP**: mcp_app_response。

### 3.3 事件桥接与流式冲刷

来源: `src/remote/server.ts` 的 `bridgeEvent` 与 `streamAgentRun`。

- AgentEvent 到 WS 消息的转换在 `bridgeEvent`: agent loop 的事件流被逐条翻译成前端消息, 前端不感知 agent 内部结构。
- `streamAgentRun` 维护一个 `streamBuf` 文本缓冲: 遇到 `tool_result` / `turn_complete` / `loop_complete` 边界先以 `stream_end` 冲刷缓冲, 保证工具卡片和轮次边界出现在正确的文本之后; 其余 `stream_text` 增量随帧广播。
- 失败的工具结果、retry、compact 还会经 `AgentEventLogger` 输出结构化日志（输出预览截断到 800 字符, `TEXT_PREVIEW_CHARS`）, 例行进度不落日志。

### 3.4 新连接初始快照

来源: `src/remote/server.ts` 的 `setupWebSocket` connection 分支。

新客户端连上时会收到一整套初始快照: connected/status（agent 就绪时）、commands、最近 200 条输入历史（`INPUT_HISTORY_LIMIT`）、usage、已注册的 MCP app 卡片重放、待决的 plan 审批与权限/提问请求重放（F5、新标签页、重连后仍能看到同样的待决对话框, 不会触发工具重跑或超时重置）。

### 3.5 请求与生命周期细节

- **原子认领**: 权限请求（见 [permission](./permission.md)）与 AskUserQuestion 应答用原子认领处理: 第一个应答（对重复应答或竞速的超时/取消）恰好完成请求一次, 然后向所有客户端广播 `request_expired`; `allowAlways` 但没有可记忆 pattern 时自动降级为一次性 `allow`。
- **待决请求超时**: 10 分钟（`PENDING_REQUEST_TIMEOUT_MS = 10 * 60 * 1000`）无响应自动了结: 权限自动拒绝、提问按空答案继续、plan 审批过期, 均伴随 system 消息。
- **plan 审批与终端对齐**: plan 模式下一轮运行成功退出 plan（ExitPlanMode/EnterPlanMode 成功）后弹出审批, `yolo` 进 bypassPermissions、`manual` 回 default, 批准后读取 plan 文件构造执行 prompt 自动开工; `feedback` 则把反馈当作新消息继续规划。
- **双向心跳**: 前端每 10s 发 `ping`（`PING_INTERVAL_MS`）, 服务端只回发送者 `pong`; 服务端每 30s 向每个客户端发 WS 层 ping（`HEARTBEAT_INTERVAL_MS`）, 75s 没收到 pong 就 terminate（`HEARTBEAT_STALE_MS`）, 清理半开连接。
- **运行中发来的消息**: 普通文本与可 steering 的 prompt 命令（自定义命令、inline skill、命名 workflow、`/ultra-code`）走 steering（`steering_queued` → agent 注入成功后的 `steering_delivered`）, 投递太晚的 leftover 变成后续轮次; `/goal` 与 `/warming` 控制指令就地处理; `local` / `local_ui` / `skill_fork` 命令、带 `agent` 的 `/plan` `/review` 以及 Bash 命令进 followups 队列排队, 空闲槽位腾出后依次重放。注册表查不到的 `/xxx` 不再报错, 与普通文本一样进入对话（判定见 [slash-command](./slash-command.md) 的「流式期间」一节）。
- **空闲唤醒**: 服务端每 250ms 检查一次 leader 邮箱和后台任务通知（`WAKEUP_POLL_INTERVAL_MS`）, 有待投递的就起一轮无用户消息的通知轮（对齐终端的 `useNotificationWakeup`）; teammate 状态每 500ms diff 一次（`TEAMMATE_POLL_INTERVAL_MS`）, 有变化才广播 `teammates`。

## 四、浏览器前端

技术栈: React 19.2.7 + Tailwind CSS v4; 浏览器包改由 Vite 构建 (`src/remote/browser/vite.config.ts`, 替代原 tsup 配置), 静态资源从 `src/remote/browser/public/` (图标、favicon、PWA 图标) 产出后由 Express 托管; markdown 渲染用 marked + DOMPurify, 代码高亮用 shiki。

### 4.1 组件清单

来源: `src/remote/browser/src/components/`。

- **消息流**: message-list、user-message、assistant-message、system-message、error-message、thinking-block、streaming-cursor、tool-block（可折叠的工具调用卡片）、collapsible、diff-lines、markdown。
- **交互对话框**: permission-dialog、ask-user-dialog、plan-approval-dialog、session-picker、rewind-dialog、provider-dialog、modal、picker-list。
- **输入与导航**: input-area、slash-menu（斜杠命令补全）、welcome、status-bar、done-indicator、activity-panel、todo-progress、model-picker、thinking-picker、mcp-app、workspace-header（工作区头部）、image-attachments（图片附件预览）、invitation-form（接入邀请表单）。
- **`ui/` 基础件**: dialog、select、combobox、input-group、progress、scroll-area、tooltip 等; 早期的 checkbox、field、radio-group、separator 已被移除, 表单一律收敛到 select/combobox。

### 4.2 Hooks 与前端状态

来源: `src/remote/browser/src/hooks/`、`src/remote/browser/src/constants.ts`。 入站消息的分发收敛在 `hooks/incoming.ts` 的 `incomingMessages(dispatch)`; 图片附件的上传状态由 `hooks/use-image-uploads.ts` 管理 (`DraftImage`、`finishUpload`、`useImageUploads`), 草稿持久化在 `lib/draft.ts`, 接入邀请的解析在 `lib/invitation.ts`。服务端新增 `src/remote/listener.ts` (`listen`/`closeServer`, 把 `listening` 事件与关闭 Promise 化) 与 `src/remote/workspace.ts` (`workspaceRequest`, 按工作区转发请求)。

- `use-web-socket`: 连接与重连; `use-chat`: 消息 reducer, `ChatItem` 模型, 最多保留 1000 条（`MAX_CHAT_ITEMS`）; `use-auto-scroll`: 跟随滚动, 用户上翻或按住拖拽时暂停; `use-theme`; `offline-queue`。
- WebSocket 断开自动重连（3s 间隔, `RECONNECT_DELAY_MS`）, 连接状态 connecting / connected / reconnecting 展示在状态栏。
- 高频消息（`stream_text` / `thinking_text` / `tool_output`）按帧合并后经 `requestAnimationFrame` 批量派发, 避免每个 token 一次渲染。
- **离线队列**: 只重放 `user_message`（上限 100 条 / 1MB, `MAX_PENDING_MESSAGES` / `MAX_PENDING_BYTES`）; 权限/提问/plan 审批、ping、图片上传等离线即视为过期直接丢弃 —— 重连后重放旧授权可能重新授权或触发旧请求, 图片上传体积大且靠服务端应答闭环, 调用方会显式报告丢弃而非静默排队。

## 五、优雅关闭

`run()` 阻塞直到服务器停止（而不是一监听就返回）, 调用方的退出簿记因此总发生在服务器真正倒下之后。`/quit` 留 250ms（`SHUTDOWN_GRACE_MS`）给前端确认消息, 然后调用 `stop()`; Ctrl+C（SIGINT, 退出码 130）/ SIGTERM（退出码 143）由 `installRemoteTelemetrySignalHandlers` 安装处理器（`src/telemetry/index.ts`）触发的优雅关闭链:

1. `stop()` 置 stopping 标记, 清空 followups、待决 plan 执行与 MCP app 状态, `cancelActiveRun` 中断当前 agent loop、compact、用户 Bash 与 subagent 控制器, 把所有待决权限按拒绝了结、待决提问按空答案了结。
2. 停掉心跳/teammate 轮询/空闲唤醒三个定时器并中止在途的 model-list 请求, 关闭所有 WS 客户端, 依次关闭 WebSocketServer 与 HTTP 服务器。
3. 等待 `AgentRuntime` 处置完成: 停后台记忆任务、杀掉 detached 的后台 shell 和 teammate 进程、断开 MCP 子进程、处置工具注册表与 OS sandbox。
4. 解除 `run()` 的阻塞, 记录真实退出码, 等遥测 flush 完成后以该退出码结束进程。

```mermaid
sequenceDiagram
  participant Sig as SIGINT/SIGTERM
  participant RS as RemoteServer.stop()
  participant WS as WS 客户端/服务器
  participant RA as AgentRuntime
  Sig->>RS: 触发优雅关闭
  RS->>RS: 置 stopping, cancelActiveRun, 清 followups
  RS->>WS: 停定时器, 关闭 WS + HTTP
  RS->>RA: 等待处置
  RA->>RA: 停记忆任务, 杀 shell/teammate, 断 MCP
  RA-->>RS: 处置完成
  RS->>RS: 记录退出码, 等遥测 flush
```

### 5.1 取舍与适用边界

- Remote 与终端共享会话记录和工具注册表, 换来两端功能对齐; 代价是浏览器前端必须与 CLI 同版本发布, 协议 schema 双向 zod 校验把版本漂移挡在连接层。
- 内置鉴权只有一次性 token, 适合本机 loopback 与受控内网; 跨公网部署必须前置反向代理认证, 否则 token 泄露即等于开放执行通道。
- 离线队列只保用户文本, 牺牲了弱网下的审批可达性, 换取不会在重连后重放旧授权的安全性。

---

**延伸阅读**: [a2a](./a2a.md) · [terminal-ui](./terminal-ui.md) · [permission](./permission.md) · [slash-command](./slash-command.md) · [skills](./skills.md) · [subagent](./subagent.md)

## 两个浏览器同时打开会启动两个 Agent 吗

区分 HTTP 服务开始监听、浏览器建立连接和第一次实际交互. [`tests/remote-boundaries.test.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/tests/remote-boundaries.test.ts) 检查延迟初始化以及并发调用共享同一次初始化

调试时把监听地址、连接数和初始化次数分别记下来. 使用端口 0 时读取服务实际公布的地址, 不要把 0 当成连接端口

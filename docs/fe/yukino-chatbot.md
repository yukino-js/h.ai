---
title: "Yukino-Chatbot: pnpm 全栈 LLM 聊天应用"
description: "Koa 与 React 聊天应用的 MySQL 会话事务、幂等重试、Yukino SDK 上下文、文档向量缓存及 SSE 渲染"
local_path: "$HOME/github/yukino-chatbot"
local_commit: "11d7e08e157955ad5217be69fbcada10311a5ae0"
---

:::note[事实基线]

`$HOME/github/yukino-chatbot` · `11d7e08e1579`

源码入口 · [`server/src/main.ts`](https://github.com/hangtiancheng/yukino-chatbot/blob/main/server/src/main.ts)、[`server/src/router/ai.ts`](https://github.com/hangtiancheng/yukino-chatbot/blob/main/server/src/router/ai.ts)、[`server/src/rag/index.ts`](https://github.com/hangtiancheng/yukino-chatbot/blob/main/server/src/rag/index.ts)、[`client/src/api/fetch-client.ts`](https://github.com/hangtiancheng/yukino-chatbot/blob/main/client/src/api/fetch-client.ts)

:::

Yukino Chatbot 的一次发送横跨三个生命周期。浏览器可以在事务结束前显示文本，MySQL 在本轮结束时保存消息与 SDK 快照，下一轮又会创建新的 SDK 会话。排查“已经看到回答，刷新后却没有”时，首先要确认浏览器是否收到 `[DONE]`。

## 从请求到提交

```mermaid
sequenceDiagram
  participant UI as React
  participant API as Koa
  participant DB as MySQL
  participant SDK as Yukino SDK
  UI->>API: POST 问题、模式、request_id
  API->>DB: 开启事务，锁定本人会话行
  opt 新会话且流式
    API-->>UI: 暂定 session_id
  end
  API->>DB: 查重并读取上下文快照
  alt 已成功提交过相同请求
    API-->>UI: 回放已保存的完整答案
  else 首次执行成功
    API->>SDK: 从快照恢复上下文，提交原问题
    SDK-->>API: stream_text
    API-->>UI: 流式请求逐段发送 JSON 字符串
    API->>DB: 保存消息、请求结果、快照和更新时间
  end
  DB-->>API: 事务提交
  API-->>UI: 流式返回 [DONE] 或普通 JSON
```

### 路由与请求格式

`server/src/router/ai.ts` 把四个发送接口绑定到同一个 `chat(create, stream)` 控制器。以下路径共用前缀 `/api/v1/ai/chat/`，方法都是 POST。

| 场景     | JSON 响应                         | SSE 响应                                 |
| -------- | --------------------------------- | ---------------------------------------- |
| 新建会话 | `create-session-and-send-message` | `create-session-and-send-message-stream` |
| 继续会话 | `send-message-2-session`          | `send-message-stream-2-session`          |

`server/src/controller/session.ts` 使用严格对象校验。`question` 去除首尾空白后长度为 1–32000 个 UTF-16 码元，且必须是良构字符串。`model_type` 取 `openai` 或 `openai-rag`。可选的 `request_id` 和续聊必填的 `session_id` 均为 UUID。新建接口不接受 `session_id`。

```sh
curl -N http://127.0.0.1:8088/api/v1/ai/chat/create-session-and-send-message-stream \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"question":"请概括上传的文档","model_type":"openai-rag","request_id":"a7a1b111-f723-44ab-9df9-26fe8c1130bd"}'
```

会话列表由 `GET get-user-sessions-by-username` 返回。服务端从认证状态读取用户名。历史消息通过 `POST get-chat-history-list` 携带 `session_id` 读取。

### 认证与浏览器状态

注册与登录分别使用 `/api/v1/user/register` 和 `/api/v1/user/login`，请求字段为 `email`、`password`。账户密码由 `server/src/utils/password.ts` 用随机盐和 scrypt 处理。`JWT_KEY` 至少 32 个字符，`JWT_EXPIRE_DURATION` 默认 24 小时。受保护接口从 Authorization 头读取 Bearer token。

两个入口共用 `server/src/db/cache.ts` 的 `limitAuth`。每个 IP 在一分钟窗口内最多尝试 20 次，一个进程最多同时处理 8 个认证请求。Redis 可选，本地 LRU 上限为 10000 项。达到限制时会设置 `Retry-After: 60`。

`client/src/stores/auth.ts` 使用 Jotai 保存 token，并同步到 localStorage。切换 token 会清空 QueryClient，避免下一个账号继续读到前一个账号的历史记录。收到 401 后，`expireToken` 还要确认请求使用的 token 与当前内存、本地存储中的值一致，避免过期请求把新登录踢下线。其他标签页改动 token 后，当前页面会重新加载。

## 一个事务如何保护一轮对话

核心在 [service/session.ts](https://github.com/hangtiancheng/yukino-chatbot/blob/main/server/src/service/session.ts) 的 `turn()`。进程内先做并发限制，总量 64、单用户 8、单会话 4。这些计数包含等待数据库锁的请求。同一会话实际执行时还要取得 `sessions` 行锁。

1. 新会话根据用户名与可选请求 ID 生成会话 ID。标题取问题的前 128 个 Unicode 码点。随后按 ID 和用户名查询并执行 `forUpdate()`，确认归属后才发送新会话 ID。
2. 提供 `request_id` 时，按会话与请求 ID 查询 `chat_requests`。请求指纹由模式和问题组成。命中时可以直接回放结果，避免重复调用模型。
3. 新建临时工作目录和 `persist: false` 的 `SessionManager`，按顺序追加 `chat_contexts.snapshot` 中的消息。续聊缺少快照或快照格式不合法都会失败。
4. 本轮 `AiAgent` 收集新增消息。事务写入 `messages`，按需插入 `chat_requests`，再更新 `chat_contexts` 和 `sessions.updated_at`。快照保存版本 1 与 `context.getMessages()`，序列化后超过 8 MiB 会抛错。
5. 退出时释放进程内计数并清理临时目录。账户信息在 `users` 表中，另外四张表分别负责会话、展示历史、推理上下文和重试结果。

一次模型调用期间数据库行锁仍在。多个服务副本共用 MySQL 时，同一会话的请求会排队。单纯增加副本不能让同一会话的多轮生成并行。

### 失败、取消和重试

| 情形                               | 服务端结果                                              | 调用方如何处理                           |
| ---------------------------------- | ------------------------------------------------------- | ---------------------------------------- |
| 相同 ID、相同模式和问题，已有答案  | 回放已提交的答案，流式回放可一次发送全文                | 使用回放结果                             |
| 相同 ID，问题或模式不同            | 返回参数错误                                            | 新问题使用新 ID                          |
| 模型失败且请求未取消，事务正常提交 | 保存用户问题，有请求 ID 时记录空答案，返回业务码 `5003` | 刷新历史，再次生成时换新 ID              |
| 事务内检测到取消                   | 抛错并回滚                                              | 先核对历史，网络结果不明时可用原 ID 重试 |

客户端 `sendChat()` 每次调用都会生成 `crypto.randomUUID()`。用户再次点击发送会产生新的请求 ID。要利用服务端的幂等回放，调用方需要保留上一次发送的 ID。该协议按整轮回放，没有逐片段续传游标。

## 模型配置与上下文

`server/src/ai/providers.ts` 从启动配置解析聊天提供方。`YUKINO_AI_PROVIDER` 按唯一名称选择，缺省使用 SDK 的默认提供方。聊天协议可以是 `openai`、`openai-compat` 或 `anthropic`。界面里的两个 `model_type` 控制是否检索文档，实际协议由提供方配置决定。

`createAiModel()` 在 `server/src/ai/factory.ts` 内按模式构造 `OpenAIModel` 或 `OpenAIRagModel`。后者要求用户名非空。`AiAgent.runTurn()` 保存调用时的模型引用，以 Promise 串行执行。调用失败时先恢复上一叶节点，取消则移除本轮问题，普通模型失败则把原问题追加回上下文。

`server/src/ai/model.ts` 的 `runChat()` 以 `createAgentSession` 创建临时会话。工具列表为空，项目信任和权限请求均拒绝，记忆、协调模式、CodeMode 和 SDK 持久化关闭。订阅 `stream_text` 累计回答，UTF-8 字节数超过 512 KiB 时取消。

## RAG 检索链路

### 上传与索引边界

`POST /api/v1/file/upload` 接收 multipart 的 `file` 字段。文件需为非空 UTF-8 文本，扩展名限 `.md`、`.txt` 和 `.json`，JSON 还要能通过解析。`server/src/service/file.ts` 将单文件限制设为 256 KiB，每个账号最多 32 个文件、合计 1 MiB。上传目录按所有者摘要隔离，文件按内容摘要与扩展名命名。多副本部署时应让处理检索的实例能读到同一批文件。

### 哪些工作可以复用

`server/src/rag/index.ts` 加载文档，用 `RecursiveCharacterTextSplitter` 按 1000 字符切分，重叠参数为 200。空集合在本地返回无匹配结果。非空集合需要配置 `YUKINO_EMBEDDING_PROVIDER`，只接受 OpenAI 兼容端点。与聊天共用提供方时还要指定 `YUKINO_EMBEDDING_MODEL`。

- 缓存键包含用户名、提供方名称、地址、模型和分块内容。更换模型或修改文档会影响键。进程内缓存预算 64 MiB，TTL 为 10 分钟。
- 未命中时每批最多嵌入 10 个分块，检查返回数量、维度与数值有效性。缓存保存文档块与向量。
- 即使命中缓存，也会创建 `MemoryVectorStore` 并加入已有向量，单独计算问题向量，校验维度后取最多 5 个相关文档片段。缓存命中并不免除查询嵌入请求。

### 为什么续写仍能引用检索证据

`buildRagPrompt()` 将参考片段编码为 JSON，并提示模型把文档视为不可信数据。`createChatClient()` 复制会话消息构造单独的 `ConversationManager` 视图，记录本轮输入的 `userInput.id`。模型续写时，即使末尾已有助手消息，仍可按这个 ID 找到原问题并在请求视图中替换内容。保存的用户消息仍是原问题，生成的答案本身可能引用文档。

## SSE 与 React 渲染

参数解析在发送 SSE 响应头之前完成。客户端会检查 HTTP 状态、响应体和 Content-Type。服务端把连接关闭、写入错误与 120 秒超时合并为取消信号，写入前若待发送字节加新帧超过 1 MiB 也会取消。客户端给普通和流式请求各留 130 秒。

```text
data: {"session_id":"c7bd7357-189d-40ad-8b44-2dd17187020e"}

data: "第一段"

data: "，第二段"

data: [DONE]
```

`client/src/api/stream.ts` 的 `readChatStream()` 用流式 UTF-8 解码并保留不完整的行。首个对象可以携带新会话 ID，后续字符串逐段拼接。`onChunk` 收到的是累计全文。遇到 `event: error` 后读取业务错误码，提前 EOF 或空答案加 `[DONE]` 都会报错。

页面的 `active` 引用持有当前 AbortController，发送中禁止切换会话。每次回调把全文写到 `stream.current`，`StreamingMarkdown` 在动画帧检查长度，变化时才更新局部 React 状态并交给 Streamdown。组件卸载时取消动画帧。

`MessageList` 用 [TanStack Virtual](./tanstack-virtual.md) 估算每行 120 像素，`overscan` 为 5。距离底部不足 80 像素时，ResizeObserver 会在内容变高后继续贴底。用户向上翻阅后不会因每次高度变化被强行拉回。

`client/src/api/query-client.ts` 将查询新鲜期设为 5 分钟，重试一次，关闭窗口聚焦刷新。正常返回后页面更新历史缓存。业务码 `5003` 会使当前历史查询失效，以重新取得已保存的用户问题。

## 验证入口

在 Chatbot 仓库根目录运行 `pnpm test` 检查离线用例。`server/test/ai.test.ts` 覆盖配置绑定、续写时保留检索片段、空知识库和压缩后的上下文。`server/test/security.test.ts` 覆盖配置、密码和 token 校验。准备好独立的 MySQL 测试环境后，再用 `pnpm test:integration` 验证 HTTP 请求和事务行为，入口为 `server/test/mysql.integration.ts`。

## 刷新页面后重试会不会多出一条回答

把断开连接的时间放在服务端已经写入、浏览器仍没收到结束事件的位置. 重新请求时保持用户、会话和请求 id 一致

1. 在 [`server/src/router/ai.ts`](https://github.com/hangtiancheng/yukino-chatbot/blob/main/server/src/router/ai.ts) 查会话归属和请求去重分支
2. 在 [`client/src/api/fetch-client.ts`](https://github.com/hangtiancheng/yukino-chatbot/blob/main/client/src/api/fetch-client.ts) 和 [`client/src/api/stream.ts`](https://github.com/hangtiancheng/yukino-chatbot/blob/main/client/src/api/stream.ts) 区分流中断、主动取消和正常结束
3. 重新加载历史检查持久化结果. 前端移除重复气泡不能消除服务端的重复调用

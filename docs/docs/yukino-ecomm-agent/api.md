---
title: "HTTP API 和管理台"
description: "HTTP API 和管理台: API 服务拓扑与启动顺序、server/main.ts 离线任务入口、统一错误约定, 对话 / 知识库 / 数据飞轮与评测 / 管理各端点的请求响应契约、job runner, 以及 Lit 前端控制台的路由与架构要点"
local_path: "$HOME/github/yukino-ecomm-agent"
local_commit: "0df9f3580fcebaf96065f9e2eeae98ae8283af23"
---

:::note[事实基线]

`$HOME/github/yukino-ecomm-agent` · `0df9f3580fce`

源码入口 · [`server/src/server.ts`](https://github.com/hangtiancheng/yukino-ecomm-agent/blob/main/server/src/server.ts)、[`server/main.ts`](https://github.com/hangtiancheng/yukino-ecomm-agent/blob/main/server/main.ts)、[`server/src/core/jobs.ts`](https://github.com/hangtiancheng/yukino-ecomm-agent/blob/main/server/src/core/jobs.ts)、[`client/vite.config.ts`](https://github.com/hangtiancheng/yukino-ecomm-agent/blob/main/client/vite.config.ts)、[`server/src/api/http.ts`](https://github.com/hangtiancheng/yukino-ecomm-agent/blob/main/server/src/api/http.ts)

**行为验证** · [`server/tests/api-actions.test.ts`](https://github.com/hangtiancheng/yukino-ecomm-agent/blob/main/server/tests/api-actions.test.ts)

操作接口会拒绝其他用户的退款请求。恢复目标不明确时，请求也会失败，且不会创建工单。

:::

yukino-ecomm-agent 的对外表面分三块: API 服务 (Hono)、两个 MCP 服务 (见 [MCP 和 Skill](./mcp.md)) 和前端控制台. API 服务是唯一连接 <u>agent 图</u>、知识库、数据飞轮和管理页面的入口, 所有路由都挂在 `server/src/server.ts` 的 `createApp()` 里.

## 服务拓扑与启动

### API 服务

Hono + hono-pino 请求日志, 默认监听 `127.0.0.1:8000` (`HOST` / `PORT` 环境变量), `GET /healthz` 返回 `{ ok: true }`.

`server/src/index.ts` 负责前两步，随后调用 `server/src/server.ts` 的 `startServer()`。

1. `missingRuntimeConfig()` 检查 `CHAT_MODEL`、`CHAT_BASE_URL`、`CHAT_API_KEY` 三个必填项, 缺失直接退出 (提示填 `.env`); `EMBED_API_KEY` 与 `RERANK_API_KEY` 是可选开关, 由 `embeddingsEnabled()` / `rerankEnabled()` 判定 (见 [RAG](./rag.md));
2. `scanBuiltin()` 扫描内置工具;
3. 检查监听地址。若 `HOST` 不属于 `127.0.0.1`、`localhost`、`::1`，且未设置 `API_PASSWORD`，服务会在连接数据库前抛错退出。通过检查后，`assertDbReady()` 等待数据库就绪。
4. `initObservability()` 初始化可观测性;
5. 上下文预算检查: 预算不足时打 error 日志, 提示调大 `MODEL_CONTEXT_WINDOW` 或调小 `MAX_AGENT_STEPS` / `TOOL_RESULT_MAX_TOKENS` / `MAX_OUTPUT_TOKENS` / `RERANK_TOP_K`;
6. Milvus 预热: 仅在配置了 `MILVUS_URI` 时执行, 以 BM25 探针轮询最多 15 次 (间隔 1 秒), 超时或失败只告警不阻塞;
7. `runtime.initGraph()`: 自动创建 checkpointer 数据库、`PostgresSaver.setup()`、编译图;
8. 开始监听.

`SIGINT` / `SIGTERM` 触发优雅退出: 停止 HTTP 服务后，通过 `Promise.all` 并发调用 `runtime.closeGraph()`、`shutdownObservability()`、`closeDb()` 和 `milvus.close()`。清理异常会写入日志，最后调用 `flushLogs()` 并退出。

```mermaid
flowchart TD
    S0[进程入口 server/src/index.ts] --> S1[missingRuntimeConfig 检查 3 必填项]
    S1 --> S2[scanBuiltin 扫描内置工具]
    S2 --> Host{回环地址或已配置 API_PASSWORD}
    Host -->|否| Stop[启动失败]
    Host -->|是| S3[assertDbReady 等待数据库]
    S3 --> S4[initObservability]
    S4 --> S5[上下文预算检查]
    S5 --> S6[Milvus 预热 仅配置 URI 时]
    S6 --> S7[runtime.initGraph 建 checkpointer + 编译图]
    S7 --> S8[按 HOST 和 PORT 监听]
```

### 本地启动

根目录 `package.json` 要求 Node.js ≥ 24.12.0 和 pnpm 12，指定的包管理器版本为 `pnpm@12.10.1`。在仓库根目录执行 `pnpm install`，将 `server/.env.example` 复制为 `server/.env` 并填好 `DATABASE_URL` 与上游配置。首次启动前执行 `pnpm db:migrate`，它委托服务端执行 `prisma migrate deploy`。

`pnpm server:dev` 启动 API 与两个演示 MCP 服务。另开终端执行 `pnpm client-dev` 启动 Vite，`/api` 默认代理到 `http://127.0.0.1:8000`。代理目标可通过 `BACKEND_URL` 修改，参见 `client/vite.config.ts`。生产构建后的 API 入口是 `pnpm -C server start:prod`。

### 任务入口 server/main.ts

在仓库根目录执行 `pnpm tasks` 查看命令表。根脚本 `pnpm task <command>` 调用 `node server/main.ts <command>`。例如，下面的命令分别列出任务、预览知识库切片和跳过生成阶段运行 RAG 评测。

```sh
node server/main.ts help
node server/main.ts kb-preview
node server/main.ts eval-rag --skip-gen
```

`kb-preview` 只预览，不写数据库。评测需要先建好知识库并准备向量检索环境。常用命令如下。

- `dev` / `dev-down`: dev 先拉起两个 MCP 服务再 `pnpm dev` (即 `tsx watch src/index.ts`);
- `mcp-up` / `mcp-down`, `mcp-logistics(-up/-down)` / `mcp-aftersales(-up/-down)`: MCP 服务管理 (logistics :8101、aftersales :8102);
- 知识库: `kb-preview` / `kb-build` / `kb-mine` / `kb-vectorize` / `kb-repatch` / `kb-reset`;
- 基础设施: `milvus-up` / `milvus-down` (systemd 或 docker compose)、`langfuse-up` / `langfuse-down`;
- 数据与评测: `seed-conv`、`flywheel`、`eval-rag` (附加参数直通, 如 `--skip-gen`)、`eval-flywheel` (默认 `--triggered-by manual`)、`eval-retrieval`、`eval-judge`、`calibrate-confidence`、`cost-report` (默认 `--days 7`)、`eval-extract`、`eval-workflow`、`eval-intent`、`eval-intent2`、`eval-context`、`eval-mcp`、`eval-agent`、`eval-mining`、`eval-coref`、`eval-expand`、`eval-check`、`flywheel-samples`、`bare-agent-loop`;
- 冒烟: `smoke-embed` / `smoke-toolcall` / `smoke-langgraph` / `smoke-interrupt` / `smoke-milvus` / `smoke-bm25` / `smoke-rerank` / `smoke-rag` (bm25 + rerank 两个红线依次跑).

### 访问控制与请求大小

`createApp()` 按以下顺序处理 `/api/*` 请求。`GET /healthz` 不经过这组中间件，因此健康探针成功不能证明 API 凭据有效。

1. 请求头 `Sec-Fetch-Site: cross-site` 触发 `403`，即使凭据正确也会被拒绝。通过检查的请求设置响应头 `Cache-Control: no-store`。
2. 只要配置了 `API_PASSWORD`，即使监听回环地址也启用 HTTP Basic 认证，用户名固定为 `yukino`。未提供凭据时返回 `401` 和 `WWW-Authenticate`。服务端的 `apiHeaders()` 会按同一配置生成认证头。
3. 请求体上限为 512 KiB，超限返回 `413`。另有独立的输入预算检查，`/api/chat` 和 `/api/agent` 检查 `message`，`/api/extract` 检查 `text`，超过 `MAX_USER_INPUT_TOKENS`（默认 2000）返回 `400`。

可在 [API 契约测试](https://github.com/hangtiancheng/yukino-ecomm-agent/blob/main/server/tests/api-contracts.test.ts) 中对照健康检查、认证、跨站请求和输入预算的断言。

### 统一错误约定

:::note[统一错误约定]

`server/src/api/http.ts` 的 `parseJsonBody` 和 `parseQuery` 使用 Zod 校验，失败时返回首条错误消息（`400`）。JSON 请求体的错误还会附上存在的字段路径。`parseParamInt` 只接受无前导零、最大为 2147483647 的正整数字符串。

`HTTPException` 自带响应时原样返回，否则使用异常状态码和 `{ detail: message }`。未捕获异常返回 `500` 和通用错误消息，未匹配路径返回 `404` 和 `{ detail: "Not Found: <path>" }`。

:::

## 对话 API

### POST /api/chat (SSE)

请求: `{ user_id, message, conversation_id? }`。`user_id` 与 `message` 去除首尾空白后必须非空，`user_id` 最长 128 个字符。`conversation_id` 为正的 32 位有符号整数或 `null`，省略时默认为 `null`。

- 消息长度校验: 按 `EN_CHARS_PER_TOKEN` (默认 4) 估算 token 并加固定开销, 超过 `MAX_USER_INPUT_TOKENS` (默认 2000) 直接 `400`, 报错文案给出约 8000 字符的上限;
- `conversation_id` 为空时创建新会话; 会话不存在或不属于传入的 `user_id` 时以 SSE error 帧返回 "Conversation not found".

<u>SSE</u> 事件流 (一帧一行 `data:`, 见 `chatRouter`):

| 事件      | 负载                                                               | 含义                                                                                                                                         |
| --------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| (默认)    | `{ delta }`                                                        | 流式文本; 来自 `main_agent` 节点的流式输出, 或确定性节点 (`script_reply` / `complaint_reply` / `fallback_reply`) 一次性给出的整段 answer     |
| tool      | `{ event: "tool", name }`                                          | `agent_tools` 节点执行了某个工具 (不含 `submit_refund`)                                                                                      |
| citations | `{ event: "citations", items }`                                    | 证据引用列表; 由 `retrieve_knowledge` / `retrieve_policy` 节点产出, 每项为 `{ n, id, section_path, question, answer, content_type }`         |
| actions   | `{ event: "actions", items }`                                      | 动作卡片, 发送前按 type 去重; 四种: `select_order` (带 `orders`)、`create_ticket` (带 `draft`)、`refund_form` (带 `draft`)、`transfer_human` |
| interrupt | `{ event: "interrupt", kind, conversation_id, orders?, preview? }` | 图中断, 等待用户操作; `kind` 有两种: `select_order` (带订单列表)、`confirm_ticket` (带 `preview: { ticket_type, description }`)              |
| done      | `{ event: "done", conversation_id }`                               | 本轮结束                                                                                                                                     |
| error     | SSE 帧 `event: error`, 负载 `{ message }`                          | 数据库 (Prisma 错误统一为 "The database is temporarily unavailable...")、上游模型或会话不存在                                                |

`server/src/graph/runtime.ts` 用进程内的 `activeTurns` 集合跟踪运行中的会话。同一会话重复发起请求会触发 `TurnConflict`。流开始后，冲突消息通过 `event: error` 发送。错误帧发送后直接返回，客户端无需再等 `[DONE]`。

正常结束时发送 `data: [DONE]`。 被 interrupt 中断时不再发 `done` 事件, 直接以 `[DONE]` 结束, 后续走 `/api/actions/resume`.

### POST /api/agent

与 `/api/chat` 相同的输入, 但同步返回整轮结果 JSON, 供测试和联调使用:

```json
{
  "conversation_id": 1,
  "answer": "…",
  "tool_calls": [{ "id": "…", "name": "…", "args": {} }],
  "tool_results": [
    { "tool_call_id": "…", "name": "…", "ok": true, "content": "…" }
  ],
  "suggested_actions": [{ "type": "refund_form", "draft": {} }],
  "interrupt": null
}
```

执行阶段的错误映射为会话不存在或用户不匹配 `404`、同一会话已有进行中的请求 `409`、Prisma 错误 `503`、其余 `502`。

### POST /api/actions/resume (SSE)

请求体为 `{ conversation_id, order_id?, confirmed? }`。`order_id` 和 `confirmed` 恰好一个必须非空，同时提供两个非空值或两者都缺失均在开流前返回 `400`。`confirmed: false` 是有效输入。

`requireResume()` 读取当前会话检查点中的首个待处理 interrupt。`select_order` 接受订单号字符串，`confirm_ticket` 接受 `{ confirmed: boolean }`。没有匹配的待处理动作时，返回携带 `TurnConflict` 消息的 SSE 错误帧。会话不存在和其他执行错误分别返回会话不存在、上游暂不可用的错误帧。

### POST /api/actions/create-ticket / create-refund

两个入口都先查询会话，找不到时返回 `404`。退款入口还通过 `ownsOrder` 检查订单是否属于会话用户，不匹配时返回 `404` 和 `Order not found`。校验通过后直接创建工单。

- create-ticket: `{ conversation_id, description, ticket_type: "after_sales" | "complaint" | "inquiry" }`, 直接创建工单并把会话状态置为 transferred, 返回 `{ ticket_no, status: "transferred" }`; 数据库错误 `503`;
- create-refund: `{ conversation_id, order_id, reason: "no_reason_7_day" | "quality_issue" | "wrong_item" | "no_longer_wanted" | "other" }`, 以 `ticket_type = "refund"` 创建退款工单, description 为 `Refund request order_id=... reason=...`, 返回 `{ ticket_no, status: "Refund request submitted" }`.

### GET /api/conversations

- `GET /api/conversations?user_id=`: 会话列表 (`user_id` 必填, 缺失 `400`), 返回 `{ items: [{ id, status, preview, has_summary, updated_at }] }`, 最近 50 条, `preview` 取第一条用户消息的前 40 字符;
- `GET /api/conversations/:conversation_id/messages`: 会话消息历史, 返回 `{ items: [{ role, content, created_at }] }`; 会话不存在时返回 `404`。传入 `user_id` 时，服务端去掉首尾空白后核对归属，不匹配也返回 `404`。省略该参数时只检查会话是否存在。

### POST /api/feedback

`{ conversation_id, rating: "up" | "down", question }`:

- `up`: 只记日志, 返回 `{ ok: true, pooled: false }`;
- `down`: 写入低置信池 (source 为 `user_feedback`), 返回 `{ ok: true, pooled: true }`. 若 question 与该会话最后一条用户消息比对一致 (去空白比较) 且图中存有本轮检索快照, 则一并附带快照, 供后续飞轮分析.

### POST /api/extract

售后工单字段抽取: 输入 `{ text }`, 结构化输出 `{ order_id, request_type, expected_solution }`. `request_type` 为 `refund` / `exchange` / `repair` / `complaint` / `other` 之一; `order_id` 只在文本中明确出现时抽取, 占位值 (空串、`null`、`none`、`n/a`、`无`, 大小写不敏感) 归一化为 `null`, 绝不编造. 实现是 `EXTRACT_PROMPT` 管道接 zod structured output; 上游失败返回 `502`.

## 知识库 API (/api/kb/*)

- `GET /api/kb/overview`: chunk 统计 `{ total, pending, done, by_content_type, key_clause }`、最近 12 条 chunk、挖掘暂存统计、`db_error`、向量库状态 `{ online, count, collection }` (`count` 为本地向量库向量数)、`consistent` (`pending == 0` 且 `done ==` 向量库数量)、材料清单 `sources` (`server/data/kb/` 下 6 个文件: product-faq.md → faq、returns-policy.md → policy、after-sales-manual.md → manual、product-specs.md → spec、member-benefits.md → policy、billing-shipping.md → policy)、`content_types` 说明 (faq / policy / manual / spec) 以及 7 个知识库相关 job 的状态;
- `POST /api/kb/preview`: `{ text?, file?, content_type? }` 预览切割结果, 不写库. `file` 必须属于材料清单 (读取 `server/data/kb/<file>`); 粘贴文本要求非空、不超过 40000 字符且 `content_type ∈ faq / policy / manual / spec`. 响应含切割特征 `features` (sections、table_split、overlap、multi_piece_sections)、与库内及本批次指纹比对的 `duplicate` 标记和 `dedup_known`;
- `POST /api/kb/ingest`: 单条录入, 校验规则同 preview 的文本分支. 与库内指纹重复的 chunk 跳过 (响应 `skipped` + 最多 5 条 `skipped_samples`); 查重和落库都依赖本地库, 不可达返回 `503`. 非重复部分以 pending 状态双写, `vectorize` (默认 `true`) 时立即向量化; 向量化失败返回 `502` 但 chunk 仍保留 pending, 修好 embedding 上游后重新向量化即可, 无需重录;
- `POST /api/kb/vectorize`: 向量化所有 pending chunk, 返回 `{ vectorized, chunk_stats, milvus }`; embedding 上游失败 `502`;
- `POST /api/kb/search`: `{ q, strategy?, top_k? }` 检索试验, `strategy` 四种 (默认 `vector`: `vector` / `bm25` / `hybrid` / `hybrid_rerank`, 见 [RAG](./rag.md)), `top_k` 1-20 默认 5, 返回 `{ q, strategy, top_k, hits: [{ id, question, answer, score, rerank_score, section_path, content_type, category }] }`; 检索失败 `502`;
- `GET /api/kb/staging?limit=30`: 挖掘暂存区, 按 `extracted` / `kept` / `discarded` / `approved` / `rejected` 五种状态分组返回 (answer 截断 160 字符) + 统计;
- `POST /api/kb/staging/approve` `{ ids: [...] }`: 仅 `kept` 状态的行可审 (无匹配 `409`); 通过后作为 `mined` 类型 chunk 写入知识库并向量化, 失败时回滚已写 chunk、返回 `502`, 状态保持 `kept` 可重试;
- `POST /api/kb/staging/reject` `{ ids: [...] }`: 同样仅针对 `kept` 行, 置为 `rejected`.

:::tip[向量化失败可补录]

`POST /api/kb/ingest` 非重复部分以 pending 状态双写, `vectorize` (默认 `true`) 时立即向量化; 向量化失败返回 `502` 但 chunk 仍保留 pending, 修好 embedding 上游后重新向量化即可, 无需重录.

:::

## 数据飞轮与评测 API

- `GET /api/review/queue?status=`: 待审队列 `{ items: [{ id, normalized_question, ai_suggested_answer, occurrence_count, review_status, created_at }] }`;
- `GET /api/review/:review_id`: 条目详情 + `approved_answer` + `raws` (归并进该标准化问题的每条原始问题: `{ raw_question, source, reason, retrieved_chunks, created_at }`); 不存在时 `404` "Knowledge gap not found";
- `POST /api/review/:review_id/approve` `{ approved_answer }`: 仅 `pending_review` 可审 (否则 `409`); 批准答案以 `faq` 类型 chunk 写入知识库并向量化, 写回失败回滚 chunk、返回 `502`, 状态不变可重试; 状态更新遇并发冲突返回 `409` (知识已写入, 需人工核对); 成功返回 `{ ok, chunk_ids }`;
- `POST /api/review/:review_id/reject`: 仅 `pending_review` 可拒, 否则 `404` / `409`;
- `GET /api/rag-eval/overview`: 读取 `server/data/rag/reports/rag_eval.json` (报告不存在时返回 `present: false` 与重跑提示). 数据集 `server/tests/data/eval_rag.jsonl` 共 300 条样本 (5 桶各 60 条, 第五桶 `D_absent` 为库外拒答样本). 有报告时返回 `meta`、`retrieval` (四策略)、`evidence_coverage`、`generation`、`read_notes`、`best` (MRR 最高的策略)、`strategies`、`buckets` (`A_policy` / `B_model` / `C_colloquial` / `E_multi`) 以及产物文件状态与 `eval-rag` job 状态; 页面只读产物, 从不重算;
- `GET /api/rag-eval/faith-cases?status=&page=&size=`: 幻觉案例台账分页 (`page` ≥ 1 默认 1, `size` 1-50 默认 5, `status` ∈ `unresolved` / `resolved` / `dismissed`), 返回 `items`、`total`、`pages`、`counts` 与 `hallucination` 汇总 (evaluated、judged_rate、confirmed_rate、ledger 等); resolved 后又变回 unresolved 的案例带 `reopened: true`;
- `POST /api/rag-eval/faith-cases/:case_id/status` `{ status, resolution }`: 标记 `resolved` 必须写明如何解决, 标记 `dismissed` 必须写明为何无需改动 (`resolution` ≤ 300 字符, 否则 `400`); 案例不存在 `404`;
- `GET /api/observability/overview`: 三个块 —— `cost` (读取 `server/data/observability/reports/cost_by_intent.json`, 对应 `cost-report` job, 含按意图的 token 账单 rows / total_tokens / total_requests / top)、`trend` (数据库中最近 10 轮评测运行, 指标为 `recall_at_5` / `recall_at_10` / `mrr` / `faithfulness` / `refusal_rate`, 对应 `eval-flywheel` job)、`calibration` (读取 `confidence_calibration.json`, 对应 `calibrate-confidence` job; `in_use` 为 `EVIDENCE_CONFIDENCE_THRESHOLD` 默认 0.26, 权重 top1 = 0.5、valid_count = 0.2、margin = 0.2、key_clause = 0.1, `in_sync` ∈ `match` / `conservative` / `aggressive`).

## 管理 API 与 job runner

- `GET /api/admin/overview`: 四张状态卡片 `modules[]` —— 知识库 (`kb`, 指向 `/kb`)、RAG 评测 (`rageval`, `/rag-eval`)、数据飞轮 (`review`, `/review`)、可观测性 (`observability`, `/observability`). 每张卡片含 `{ key, title, page, lede, status, headline, metrics, note }`, `status` 为 `ok` / `attention` / `missing` / `error` (读取指标失败时兜底为 error), 一句话结论 `headline` 由指标现场推导;
- `GET /api/admin/jobs` 与 `GET /api/jobs` 等价: `statusAll()`, 不含日志;
- `GET /api/jobs/:name`: 单个 job 状态 + 日志末尾 400 行; 未注册的名字 `404`;
- `POST /api/jobs/:name`: 启动, 已在运行时 `409`;
- `POST /api/jobs/:name/stop`: 停止, 未在运行时 `409`.

管理页的 `Re-run` 通过 API 启动任务。`server/src/api/jobs.ts` 先检查 `server/src/core/jobs.ts` 的 `JOBS` 注册表，未注册的任务返回 `404`。这里有 13 个任务，范围小于 CLI 命令表。

- 允许的任务为 `kb-preview` / `kb-build` / `kb-mine` / `kb-vectorize` / `kb-repatch` / `kb-reset` / `seed-conv` / `milvus-up` / `milvus-down` / `eval-rag` / `eval-flywheel` / `calibrate-confidence` / `cost-report`。
- 子进程以 `server/` 为工作目录，使用 `process.execPath` 执行固定参数。`milvus-up` 和 `milvus-down` 经 `main.ts` 分派，其余任务直接执行 `scripts/<name>.ts`。请求不能追加 CLI 参数。
- job 以 detached 子进程运行 (cwd 为 server 目录), stdout / stderr 重定向到 `log/acceptance/<name>.log`, 日志文件起始写入 `$ <argv>` 和启动时间;
- 同一 job 不能并发运行; 状态机为 `idle → running → ok / failed / stopped`, 退出码 0 记 `ok`, 被停止记 `stopped`;

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> running: 启动
    running --> ok: 退出码 0
    running --> failed: 非 0 退出
    running --> stopped: 收到 SIGTERM / SIGKILL
    ok --> [*]
    failed --> [*]
    stopped --> [*]
```

- 停止时向整个进程组发 `SIGTERM`, 10 秒未退出升级为 `SIGKILL`;
- 状态视图含 `name` / `title` / `cmd` / `needs` / `heavy` / `status` / `pid` / `started_at` / `finished_at` / `returncode` / `log_mtime` (以及可选的 `log`).

:::warning[Job runner 安全: 不执行任意 shell]

只接受注册过的 13 个固定 `argv` 的 job 名 (`kb-preview` / `kb-build` / `kb-mine` / `kb-vectorize` / `kb-repatch` / `kb-reset` / `seed-conv` / `milvus-up` / `milvus-down` / `eval-rag` / `eval-flywheel` / `calibrate-confidence` / `cost-report`), 永远不会执行任意 shell 片段; 同一 job 不能并发运行.

:::

## 前端控制台

CSR-only SPA (`client/`): Lit + @yukino.js/lit-jsx (React 风格 JSX 编译成 lit-html) + Tailwind v4 (@tailwindcss/vite) + `@yukino.js/lit-jsx/community` 的路由器 (`createBrowserRouter` / `<route-view>`) + Chart.js + motion + @lottiefiles/dotlottie-web + lucide-static.

入口: `index.html` → `client/app/main.ts`: `createBrowserRouter(routes)` 建路由器后, 以 `createRoot` 在 `#app` 渲染 `<route-view>`, 再向 `document.body` 追加 `<toast-host>`. 路由表在 `client/app/routes.tsx` (七条 `RouteConfig`, 各页面元素由 `~/routes/*` 的副作用导入注册). 主题存 localStorage key `yukino_agent2_theme`, `index.html` 内联脚本在首帧前恢复 dark class. 开发时 vite 将 `/api` 代理到 `BACKEND_URL ?? http://127.0.0.1:8000`; 构建输出 `dist/`. 客户端使用 history 路由, 静态部署需将所有路径回退到 `index.html`.

路由 (`client/app/routes.tsx`):

| 路由             | 页面                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------ |
| `/`              | 聊天页: SSE 流式渲染、引用气泡、动作卡片 (选订单 / 工单确认 / 退款表单 / 转人工)、点踩反馈、会话侧边栏 |
| `/admin`         | 管理首页: 四张状态卡片 + job 状态与重跑                                                                |
| `/kb`            | 知识库: 概览、材料切割预览、单条录入、向量化、检索试验、挖掘暂存审核                                   |
| `/rag-eval`      | RAG 评测: 四策略对比图表、忠实度 / 拒答率、幻觉案例处理                                                |
| `/review`        | 待审队列: 标准化问题、出现次数、AI 建议答案、通过 (填写批准答案) / 拒绝                                |
| `/observability` | 可观测性: 按意图 token 账单、评测趋势、置信度校准、阅读笔记                                            |
| 其他路径         | `not-found-page` 兜底                                                                                  |

架构要点:

- 所有组件继承 `LightElement` (`client/app/lib/light-element.ts`): `createRenderRoot()` 返回 `this`, 渲染到 light DOM, 全局 Tailwind 样式才能生效;
- 页面组件继承 `DataLoaderElement<T>` (`client/app/lib/page-element.tsx`): `connectedCallback` 设置 `document.title` (统一前缀 "Yukino Ecomm")、滚动到顶部, 首次 connect 自动调用 `load()`; `loading` / `loadError` / `data` 三个 `@state` 驱动三态 UI, `reload()` 支持手动刷新和 job 完成后的回调;
- 依赖查询串的页面从路由接收属性: `/review` 把 `location.search` 作为 `search` 属性传入, `search` 变化时自动重新加载, 页内切换 `?status=` 即切换队列视图;
- `user_id` 来自 localStorage key `yukino_agent2_session_id`, 首次访问用 `crypto.randomUUID()` 生成;
- API 客户端 `client/app/lib/api.ts`: 非 2xx 时从响应体提取 `detail` 作为错误消息 (与服务端统一错误约定对齐); SSE 解析在 `client/app/lib/sse.ts`: 按 `\n\n` 分帧、读 `data:` 行, `[DONE]` 结束, `event: error` 帧直接抛错;
- 导航交给 lit-jsx 的 community 路由器: `Link`/`NavLink` 组件拦截普通左键点击后调用 `navigate()`, 浏览器前进后退由路由器监听; 带 `download`、`target` 或与当前地址相同的链接不走客户端导航。

---

**延伸阅读**

- [LangGraph 会话图编排](./workflow.md): SSE 事件、interrupt 确认流与恢复端点背后的图节点
- [知识库 RAG](./rag.md): `/api/kb/search` 检索策略与 `/api/kb/preview` 切割特征
- [可观测性和数据飞轮](./observable.md): job runner、评测报告与审核队列的数据来源
- [LLM 接入、表设计与工具设计](./llm.md): 工具审计与消息/会话表的字段契约
- [MCP 和 Skill](./mcp.md): 两个演示 MCP 服务的端口与工具清单

## 请求通过参数校验就能创建工单吗

按请求内容、会话归属和落库结果分开查

1. 用未知工单类型或退款原因验证输入校验
2. 换成不存在的会话, 检查 404, 避免产生孤立记录
3. 正常提交后同时查工单和会话状态. 对照 [`server/tests/api-actions.test.ts`](https://github.com/hangtiancheng/yukino-ecomm-agent/blob/main/server/tests/api-actions.test.ts), 只断言 HTTP 成功会漏掉状态更新

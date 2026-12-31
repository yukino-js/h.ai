---
title: "Slash Command: 命令拦截、类型分派与内置命令清单"
description: "Slash Command 以 / 开头的输入在进入 agent loop 前被拦截、解析、匹配注册表并按类型 (local / local_ui / prompt / skill_fork) 分派; 覆盖注册顺序与优先级, 未知命令回退为普通消息, 流式期间可 steering 的 prompt 命令, 内置命令清单, 用户自定义命令与参数替换, 命名 workflow, skill 命令, 输入补全与使用频率追踪, 各前端宿主差异"
local_path: "$HOME/github/yukino-code/packages/yukino"
local_commit: "71c95ef339fe06ced3af2515f2c2938e6cf033eb"
---

:::note[事实基线]

`$HOME/github/yukino-code/packages/yukino` · `71c95ef339fe` · `@yukino.js/yukino@0.0.31`

源码入口 · [`src/commands/index.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/commands/index.ts)、[`src/commands/commands.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/commands/commands.ts)、[`src/commands/loader.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/commands/loader.ts)

:::

Slash Command: 以 `/` 开头的输入在进入 agent loop 之前被命令系统拦截, 先解析、匹配注册表, 再按命令类型分派 —— 要么就地执行本地 UI 动作, 要么构造 prompt 发给 LLM。命令的定义、解析、注册集中在 `src/commands/`, 分派逻辑由各前端宿主（终端 UI、remote WebSocket server 等）各自实现。本文按「解析与注册 → 四种类型 → TUI 分派流程 → 流式期间的 steering → 内置命令清单 → prompt 命令 → 自定义命令 → 命名 workflow → skill 命令 → 补全与频率追踪 → 宿主差异」的顺序展开。

```mermaid
flowchart TD
  A["用户输入 / 开头"] --> B["parse + resolve 解析命令名与 args"]
  B --> C{"注册表命中?"}
  C -->|否| Z["resolve 返回 null: 交回普通用户消息"]
  C -->|是| D{"按类型分派"}
  D --> L["local: handler 结果作为 system 消息"]
  D --> U["local_ui: 动作 token, UI 执行对话框 / 模式切换"]
  D --> P["prompt: 构造 prompt; 带 agent 走 runSubagentCommand"]
  D --> F["skill_fork: 隔离 subagent 运行 skill"]
```

## 一、命令解析与注册

### 1.1 解析规则

来源: `src/commands/commands.ts`（`parse`、`resolve`）。

`parse` 把输入切成命令名 + args:

- 只有以 `/` 开头的输入才进入命令流程; 首个空白之前的部分是命令名, 其余部分去掉首尾空白后作为 `args`。
- 命令名不允许包含 `/`: 名字里带 `/` 的输入被判定为文件系统路径（如 `/path/to/file`）, `parse` 返回 `null`, 按普通用户消息处理。
- 注册表查找大小写不敏感（`/HELP` 命中 `help`）, `resolve` 返回注册时的规范命令名。
- `resolve` 只返回注册表里真实存在的命令: 查不到时返回 `null`, 与「不是命令」的输入走同一条路径 —— 宿主不再输出 `Unknown command`, 而是把这段文本当普通用户消息发给模型。`Unknown command` 只保留在 `/help <name>` 查不到命令时的提示文本里。

`resolve` 还内置了 `/skill` 路由捷径:

- `/skill <name> [args]` 改写为 `/<name> [args]`, 即按名运行 skill。
- `/skill reload` 路由到 `/skills reload`。
- `/skill` 不带参数时不改写; 注册表里没有 `skill` 命令, `resolve` 返回 `null`, 这句文本按普通用户消息发送。

### 1.2 Command 结构与 CommandRegistry

```ts
interface Command {
  resource?: "prompt" | "skill" | "workflow"; // 资源派生命令, /reload 时整批摘除重注册
  name: string;
  type: "local" | "local_ui" | "prompt" | "skill_fork";
  description: string;
  handler: (ctx: CommandContext) => string;
  agent?: string; // prompt 命令在指定名称的前台 subagent 里执行
  isSkill?: boolean; // skill 派生命令, 从 /help 清单中排除
  markdown?: boolean; // handler 返回 markdown 富渲染 (如 /help 的表格)
}
```

- handler 一律返回字符串, 含义随类型而变: local 型是展示文本, local_ui 型是动作 token, prompt 型是要发给 LLM 的 prompt 文本。
- `CommandContext` 携带 `cwd`、`args` 和一组可选能力钩子（`permissionMode`、`tokenCount`、`toolCount`、`memoryList`、`model`、thinking 级别的读写与持久化等）, 由宿主在调用时按需注入。
- `CommandRegistry.register` 遇到重名（不区分大小写）直接抛错 `Command '<name>' already registered`; 注册方捕获异常即可实现「先注册者赢」。
- `listCommands` 按字母序排列, 供 `/help` 和输入补全使用。

### 1.3 注册顺序与优先级

注册表由运行时装配统一构建: `createAgentRuntime`（`src/runtime/factory.ts`）以 `createDefaultRegistry()` 为底座追加注册, 装配收尾再经 `reloadRuntimeCommands`（`src/runtime/resources.ts`）摘除资源派生命令后重注册一遍; 终端 UI（`src/ui/app.tsx`）和 remote WebSocket server（`src/remote/server.ts`）初始化时各建一份占位注册表, 运行时接管后改用 `runtime.cmdRegistry`。名字已被占用时跳过, 生效顺序:

1. 内置命令（`src/commands/commands.ts` 的 `createDefaultRegistry`）: 先注册 `SESSION_COMMAND_NAMES` 里的会话命令（`tree`、`fork`、`clone`、`name`、`tags`、`archive`、`unarchive`、`maintenance`、`export`、`import`、`diagnostics`）与 `warming`, 统一为 `local_ui` 占位命令（handler 原样返回命令名）; 这批命令的真实实现由 TUI 和 remote 各自按名字拦截, 服务会话树、分支、归档与导入导出。remote 侧此前在 `createRuntimeEnvironment` 里补注册, 现已收敛到默认注册表, 两个宿主不再各留一份清单。
2. `/reload`、`/settings`、`/retry`、`/workflows`、`/ultra-code`、`/login`、`/model` 等其余内置命令。
3. `/provider`: 不在 `createDefaultRegistry` 里, 由 `createAgentRuntime` 统一补注册（TUI 的占位注册表也先注册一份）。
4. prompt 型自定义命令: 装配时先 `loadUserCommands()`（全局 `~/.yukino/prompts/`）, `reloadRuntimeCommands` 再换成 `project.loadCommands()` —— 受信项目会并入项目级 `.yukino/prompts/` 与配置里的 `prompts.paths`; 与内置命令同名时跳过, 保留内置命令。
5. skill 命令 `wireSkillsToRegistry()`; 跳过已占用的名字, 所以自定义 `*.md` 命令优先于同名 skill。
6. 命名 workflow 命令 `registerNamedCommands()`; 同样跳过已占用的名字。

## 二、四种命令类型

| 类型       | 进入 agent loop     | 行为                                                                                                    |
| ---------- | ------------------- | ------------------------------------------------------------------------------------------------------- |
| local      | 否                  | handler 返回的字符串直接作为 system 消息展示                                                            |
| local_ui   | 否                  | handler 返回动作 token（如 `"login"`、`"compact"`）, 由 UI 执行对应动作: 打开对话框、切换模式、重置会话 |
| prompt     | 是                  | handler 构造 prompt 作为用户消息发给 LLM API; 设置 `agent` 时在指定名称的前台 subagent 里执行           |
| skill_fork | 是（隔离 subagent） | skill 加载后自动注册的 fork 型命令, UI 构造 fork host 在独立 subagent 中执行                            |

:::note

**不参与 agent loop ≠ 不调用 LLM API**: `/compact` 是 `local_ui` 型, 但 `forceCompact` 会调用 LLM API 生成上下文摘要。反过来, `local` / `local_ui` 命令本身不会把用户输入送进 agent loop。

:::

## 三、分派流程（终端 UI）

提交入口 `processSubmission`（`src/ui/app.tsx`）: 先 `refreshSkillsIfNeeded`（skill 目录有变动时热重载并重接命令）, 再判断输入是否以 `/` 开头; 是则走 `handleSlashCommand`, 否则作为普通用户消息进入 agent loop。

```mermaid
flowchart TD
  A["用户输入 / 开头"] --> B{"resolve 返回 null?"}
  B -->|是| Z["交回普通用户消息"]
  B -->|否| C{"会话命令?"}
  C -->|是| S1["会话树 / 分支 / 归档 / 导入导出"]
  C -->|否| D{"/mcp 拦截?"}
  D -->|是| M["reload / connect / list"]
  D -->|否| E{"/goal 拦截?"}
  E -->|是| G["handleGoalCommand 本地处理"]
  E -->|否| F{"/status / /memory 拦截?"}
  F -->|是| S["实时状态渲染"]
  F -->|否| T["按类型分派: local_ui / local / prompt(agent) / skill_fork"]
```

`runSlashCommand` 的判定顺序:

1. `resolve` 返回 `null`（不以 `/` 开头、命令名含 `/`, 或注册表查不到该名字）→ 返回 false, 交回普通用户消息路径, 这段文本原样发给模型。
2. 命中 `SESSION_COMMAND_NAMES` → 交给会话管理层: `/tree` 打开会话树或按参数跳转/打标签, `/fork`、`/clone`、`/name`、`/tags`、`/export`、`/import`、`/diagnostics` 走 `sessionTransferCommand` 重建会话, `/archive`、`/unarchive`、`/maintenance` 走 `sessionMaintenanceCommand`。
3. `/mcp` 按名字拦截: `/mcp reload` 重读配置并 reconnect; 否则先尝试连接尚未连接的 server, 再列出已连接 server 和 MCP 工具数。
4. `/goal` 按名字拦截: 调用 `handleGoalCommand` 本地处理, 见 [goal](./goal.md)。
5. `/status`、`/memory` 按名字拦截, 用实时应用状态渲染比注册表 handler 更丰富的输出。
6. 之后按类型分派: local_ui 走动作 token 的 switch; local 执行 handler 并把结果作为 system 消息（例外: 裸 `/thinking` 且 client 支持设置时打开强度选择器）; prompt 型带 `agent` 的走 `runSubagentCommand`, 不带的把 handler 输出作为用户消息跑一轮 agent loop; skill_fork 走 `runFork`。

所有命令经 `handleSlashCommand` 包裹 try/catch: 命令抛错会变成 `Error: ...` 系统消息展示, 界面保持可操作, 不会变成未处理的 rejection。

每次命令执行都会通过 `recordInput` 记录一条带 `commandName`（解析后的规范命令名）的输入历史, 供使用频率统计（见下文）。

### 3.1 流式期间: 可 steering 的 prompt 命令

来源: `src/commands/commands.ts`（`isSteerableCommand`、`prepareSteeringPrompt`）、`src/ui/app.tsx`（`handleSubmit`）、`src/remote/server.ts`（steering 分支）、`src/sdk/agent-session.ts`（`queuePromptCommand`）。

agent loop 正在流式输出时, slash 输入不再一律排队等下一轮, 而是先判断这条命令能不能作为 steering 注入运行中的轮次:

- 判定函数 `isSteerableCommand`: 类型为 `prompt`、没有绑定 `agent`、且名字不是 `goal`。满足条件的命令（用户自定义命令、inline skill、命名 workflow、`/ultra-code`）可以把 handler 产出的 prompt 当作本轮用户消息, 在下一个 turn 边界注入。
- `prepareSteeringPrompt` 决定 prompt 何时求值: 普通 prompt 命令立即调用 handler 拿到字符串; `isSkill` 的 inline skill 返回一个 **惰性函数**, 到投递时刻才执行 handler —— 因为 skill 的 handler 在激活 skill 时才有副作用, 提前求值会在消息还没进对话时就把 skill 挂上, 撤回的 steering 也就留下了脏状态。
- 不可 steering 的命令（`local` / `local_ui` / `skill_fork`、带 `agent` 的 `/plan` `/review`、`/goal`）与 Bash 命令、空闲前的输入一起进 follow-up 队列, 等槽位空出后重放。
- handler 产出空字符串时直接丢弃这次提交; `steer()` 因为轮次已结束而失败时, 退回 follow-up 队列。
- 同一套语义在三个宿主实现: TUI 的 `handleSubmit`、remote 的 `handleSteeringMessage`、SDK 的 `queuePromptCommand`（队列里记录命令名与 prompt, 投递时同样按需求值）。SDK 对非可 steering 命令抛 `Expected a queueable prompt command`。

:::tip

流式期间提交 `/skill-name` 这类 inline skill 命令, skill 的激活发生在 steering 真正投递的那一刻; 在投递前用 ↑ 撤回队列消息, 就不会激活它。

:::

## 四、内置命令清单

来源: `src/commands/commands.ts`（`createDefaultRegistry`）、`src/ui/app.tsx` 与 `src/remote/server.ts` 的类型分派分支。

| 命令                   | 类型     | 行为                                                                                                                                                                                                                                                                                       |
| ---------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| /tree [query]          | local_ui | 打开会话树（可按 label / go 等参数直接定位条目）, 用于在分支历史里跳转; 由宿主按名字拦截（见 [agents-md-and-memory](./agents-md-and-memory.md) 的会话树）                                                                                                                                  |
| /fork [entryId]        | local_ui | 从指定条目（缺省为最近一条用户消息）分叉出新会话, 原会话保留                                                                                                                                                                                                                               |
| /clone                 | local_ui | 复制当前会话为新会话并切换过去                                                                                                                                                                                                                                                             |
| /name [name]           | local_ui | 给会话命名; `/name suggest` 用本地启发式生成候选名并请用户确认                                                                                                                                                                                                                             |
| /tags [a,b]            | local_ui | 查看或设置会话标签, `/tags clear` 清空                                                                                                                                                                                                                                                     |
| /archive /unarchive    | local_ui | 归档或取消归档会话, 从默认列表里收起                                                                                                                                                                                                                                                       |
| /maintenance           | local_ui | 会话库维护: `preview` / `cleanup` / `delete [JSON target]`                                                                                                                                                                                                                                 |
| /export                | local_ui | 导出会话为 jsonl 或 `--html` 单文件查看器; `--all` 导出整棵会话树                                                                                                                                                                                                                          |
| /import `<jsonl>`      | local_ui | 从导出文件导入会话                                                                                                                                                                                                                                                                         |
| /diagnostics [file]    | local_ui | 生成已脱敏的本地诊断预览（`--include-transcript` 附带对话原文）, 可确认后写文件; 不上传任何数据                                                                                                                                                                                            |
| /warming [status]      | local_ui | 缓存预热控制: `status`（默认）、`stop`、`resume`                                                                                                                                                                                                                                           |
| /reload                | local_ui | 重读配置与项目资源（skills、命令、MCP、偏好）, 必要时重新请求项目信任                                                                                                                                                                                                                      |
| /settings              | local_ui | 打开运行时设置面板（展示与偏好）                                                                                                                                                                                                                                                           |
| /retry [status]        | local_ui | 自动重试控制: `status`（默认）、`on`、`off`、`abort`（取消等待中的重试）                                                                                                                                                                                                                   |
| /workflows             | local_ui | 无参数打开 workflow 运行监控面板; 带参数交给 `WorkflowService.command`: `list`、`<runId>` 查看结果、`stop <runId>`、`resume <runId>`（见 [workflow](./workflow.md)）                                                                                                                       |
| /ultra-code [args]     | prompt   | handler 拼接 `ULTRA_CODE_PROMPT` + 任务描述, 引导主 agent 用 Workflow 工具编排多 subagent, 后台运行, 用 /workflows 监控（见 [workflow](./workflow.md)）                                                                                                                                    |
| /login                 | local_ui | 打开 provider 配置表单, 保存并激活一个 LLM provider                                                                                                                                                                                                                                        |
| /provider              | local_ui | 切换当前 provider; 配置里少于 2 个 provider 时只显示当前 provider 和模型, 否则打开 provider 选择对话框                                                                                                                                                                                     |
| /model [model]         | local_ui | 切换当前 provider 的模型; 无参数时打开模型选择器                                                                                                                                                                                                                                           |
| /help [command]        | local    | 无参数列出全部命令的 markdown 表格（不含 skill 派生命令）; 带参数显示单个命令的详情                                                                                                                                                                                                        |
| /clear                 | local_ui | 停掉后台任务和团队、生成新 session id、重置会话/消息/文件状态/记忆提取等状态, 重新注入长期记忆与 MCP 说明                                                                                                                                                                                  |
| /compact [focus]       | local_ui | 强制上下文压缩, 参数串作为附加关注点传给 `forceCompact`, 压缩边界持久化到会话记录（见 [context-compaction](./context-compaction.md)）                                                                                                                                                      |
| /status                | local    | UI 拦截后展示当前会话状态: 权限模式、模型、provider、token、工具数、沙箱、记忆、skills、MCP、session id、目录                                                                                                                                                                              |
| /session               | local    | 确认当前会话活跃（`Session is active. Use /resume to list past sessions.`）; 历史会话用 /resume                                                                                                                                                                                            |
| /plan [args]           | prompt   | 在内置 plan agent 里规划当前任务: handler 输出 `PLAN_AGENT_PROMPT` + 规划请求, `runSubagentCommand` 以 fork 方式继承父上下文; 成功后保存计划文件并进入 plan 审批（见 [subagent](./subagent.md)）                                                                                           |
| /goal [args]           | prompt   | 持久目标命令, 注册类型是 prompt 但各宿主都按名字拦截本地处理: status（默认）、pause、complete、clear 不消耗 LLM token; 设置/替换（`replace`, `--budget <tokens>`）和 resume / continue 才注入 prompt 启动循环（见 [goal](./goal.md)）                                                      |
| /resume [id]           | local_ui | 无参数列出有消息的历史会话并打开选择器; 带 id 时加载会话记录、重建会话（尊重压缩边界）并在该 session id 下继续                                                                                                                                                                             |
| /quit                  | local_ui | 退出                                                                                                                                                                                                                                                                                       |
| /memory                | local    | UI 拦截后列出自动记忆（`[type] name — description`）; `/memory clear` 清空; `enable_memory: false` 时提示记忆已禁用（见 [agents-md-and-memory](./agents-md-and-memory.md)）                                                                                                                |
| /skills                | local_ui | 列出 skill（`/name — description`）; `/skills reload` 从磁盘热重载 catalog 并重接命令, 新 skill 通过下一轮的 skillDelta 下发（见 [skills](./skills.md)）                                                                                                                                   |
| /skill `<name>` [args] | -        | 不是注册的命令, 而是 `resolve` 的路由捷径: 等价于 `/<name> [args]`; `/skill reload` 路由到 `/skills reload`                                                                                                                                                                                |
| /worktree              | local_ui | 执行 `git worktree list` 并展示结果; 不在 git 仓库或 worktree 不可用时给出提示（见 [worktree](./worktree.md)）                                                                                                                                                                             |
| /review [PR]           | prompt   | 在内置 review agent 里审查 PR: handler 输出审查 prompt（`gh pr list` / `gh pr view` / `gh pr diff`）, 只审查不改文件、不发 GitHub review; 无参数时先列出 open PR（见 [code-review](./code-review.md)）                                                                                     |
| /rewind                | local_ui | 文件历史有快照时打开检查点回退对话框, 否则提示没有可回退的检查点（见 [agents-md-and-memory](./agents-md-and-memory.md) 的文件历史）                                                                                                                                                        |
| /mcp                   | local    | UI 拦截后展示 MCP server 连接状态与工具总数, 先重试未连接的 server; `/mcp reload` 重读配置并重新连接（见 [mcp](./mcp.md)）                                                                                                                                                                 |
| /sandbox [mode]        | local_ui | 配置 OS 沙箱: `auto`（开启 + 自动放行）、`manual`（开启 + 手动确认）、`off`; 无参数时显示当前状态和用法（见 [sandbox](./sandbox.md)）                                                                                                                                                      |
| /thinking [level]      | local    | 无参数打开思考强度选择器（UI）或显示当前强度与用法; 带参数校验强度（off / minimal / low / medium / high / xhigh / max, 受 provider 和 client 支持范围限制）, 设置成功后 `persistThinkingLevel` 写入 `~/.yukino/config.yaml` 对应 provider 条目的 `thinking` 字段; 保存失败不回滚运行时设置 |

## 五、prompt 命令

prompt 型命令由 CLI 构造 prompt 发送给 LLM API, 消耗 token。来源有四类:

- **内置命令**: `/plan`、`/review`、`/goal`、`/ultra-code`。
- **命名 workflow 命令**: `.yukino/workflows/` 下的脚本自动注册（见下文）。
- **用户自定义命令**: `~/.yukino/prompts/` 下的 markdown 文件（见下文）。
- **inline 模式的 skill**: 加载后自动注册（见 [skills](./skills.md)）。

带 `agent` 字段的 prompt 命令（目前是 `/plan` 和 `/review`）走 `runSubagentCommand`（`src/commands/subagent.ts`）: 把原始输入和 subagent 结果分别以用户/助手消息写进会话与 session 文件, 通过 `Agent` 工具执行, 并对外发 tool_use / tool_result / stream_text / loop_complete 等事件。其中 plan agent 以 `fork: true` 继承父会话上下文, 其余以独立上下文运行; `/plan` 额外经过 `runPlanAgent`: 先进入 plan 权限模式, 成功后调用 `savePlan` 保存计划文件。`/goal` 虽然注册为 prompt 型, 但所有宿主都按名字拦截, handler 本身只是兜底（见 [goal](./goal.md)）。

不带 `agent` 的 prompt 命令（自定义命令、inline skill、`/ultra-code`、命名 workflow）把 handler 输出直接作为用户消息加入会话, 跑一轮完整的 agent loop。inline skill 的 handler 调用 `runInline`: 先通过 host 激活 skill, 再返回 skill prompt。

## 六、用户自定义命令

来源: `src/commands/loader.ts`。默认目录是用户级 `~/.yukino/prompts/`, 递归扫描 `*.md` 文件（symlink 的文件与目录一律跳过）; 受信项目还会并入项目级 `.yukino/prompts/`（`project.loadCommands()` 经 `loadPromptCommands` 合并全局与项目目录, `prompts.paths` 可改写目录集合, `prompts.disabled` 按名剔除）:

- 命令名由相对路径生成, 子目录命名空间化: `sub/dir/foo.md` 注册为 `sub:dir:foo`; 每段路径小写、空格转 `-`。
- 同一目录内同名冲突按源路径字典序排序, 最小的路径胜出, 其余记录警告日志; 多目录时后扫的目录覆盖先扫的同名命令; 与内置命令冲突时保留内置命令。
- 自定义命令固定是 prompt 类型, handler 渲染文件正文并做参数替换。

```md
---
description: 生成周报
argument-hint: [本周重点]
---

请根据本周的 git log 生成一份周报, 重点关注:
$ARGUMENTS
```

- frontmatter 只支持 `description` 和 `argument-hint` 两个键（js-yaml 解析 + zod 校验, 未知键被剥掉）; YAML 或 schema 解析失败时整个文件被跳过（返回 `null` 并记 error log）, 没有 frontmatter 块时正文原样作为模板。
- description 缺省为 `custom command`; 有 argument-hint 时为 `custom command (args: <hint>)`; 末尾统一追加 `[custom]` 标签, 补全菜单里渲染为独立 tag。

### 6.1 参数替换

`parseCommandArgs` 做带引号的位置参数解析: 支持双引号和单引号, 单引号内不处理转义, 双引号内 `\\` 和 `\"` 可转义; `"a b" c` 解析为两个参数。`renderBody` 支持的占位符（`ARGUMENT_PLACEHOLDER_RE`）:

- `$1`、`$2`、...: 第 N 个位置参数; `$@` 与 `$ARGUMENTS`: 全部位置参数以单空格拼接 —— 两者都经 `parseCommandArgs` 解析后再拼接, 不保留原始引号与间距。
- `${1:-main}`、`${@:-fallback}`、`${ARGUMENTS:-fallback}`: 缺省值, 取值为空时用 fallback。
- `${@:2:3}`: 位置参数切片（从第 2 个起取 3 个, 省略长度取到末尾）。
- 替换只做一遍, 参数值和 fallback 里的占位符文本保持字面, 不递归展开; 模板没有任何占位符且用户给了参数时, 参数追加到正文末尾。

:::tip

参数替换**只做一遍**: 参数值和 fallback 里的占位符文本保持字面, 不递归展开。编写模板时不要在 fallback 里再写占位符指望二次替换。

:::

## 七、命名 workflow 命令

来源: `src/workflow/service.ts`（`registerNamedCommands`）、`src/workflow/named-workflows.ts`、`src/workflow/constants.ts`（`WORKFLOW_DIR_NAME`、`WORKFLOW_SCRIPT_EXTENSIONS`）。

`WorkflowService.registerNamedCommands` 扫描项目下的 `.yukino/workflows/` 目录, 把每个 `.ts` / `.js` / `.mjs` 脚本按文件名注册为 prompt 命令（名字已被占用时跳过）。handler 输出 `buildNamedWorkflowPrompt`: 指示 agent 以 `name=<文件名>` 调用 Workflow 工具运行该脚本, 用户参数附在后面供 agent 转换为 JSON args。print 模式（`src/print/index.ts`）也支持按名运行这些 workflow（见 [workflow](./workflow.md)）。

## 八、skill 命令

来源: `src/bootstrap/tool-registry.ts`（`wireSkillsToRegistry`）。

`wireSkillsToRegistry` 把 catalog 里每个 skill 注册为命令, description 后缀 `[skill]`, 并标记 `isSkill: true` 以排除在 `/help` 清单之外（见 [skills](./skills.md)）:

- `mode` 为 `fork` 时注册为 skill_fork 型, handler 为空实现; 执行时 UI 构造 `SkillForkHost`（快照父会话消息 + 拉起 subagent）, 调用 `runFork` 在隔离 subagent 中运行。`forkContext` 决定是否携带父上下文: `recent` 取最近 5 条消息、`full` 取最近 100 条、`none`（默认）不带上下文。
- 其余（默认 inline）注册为 prompt 型, handler 调用 `runInline`: 通过 host 激活 skill 后返回 skill prompt, 作为用户消息跑一轮 agent loop。

skill 目录变动时, 每轮提交前 `refreshSkillsIfNeeded` 自动重载 catalog 并重接命令; `/skills reload` 手动触发同样的流程。

## 九、输入补全与使用频率追踪

### 9.1 补全

来源: `src/ui/input.tsx`。

输入框第一行以 `/` 开头且为单行时显示命令补全:

- 查询为空: 按使用得分取最近使用的 5 个命令置顶（RECENTLY USED 区）, 其余命令跟在后面。
- 查询非空: 三层匹配依次去重合并 —— 命令名全等、命令名前缀、模糊匹配（Fuse.js, threshold 0.4, 名称权重 3 高于描述权重 0.5）。
- `/thinking ` 或 `/think ` 后跟部分级别时, 下拉列表改为展示匹配的思考强度级别。
- 首选项以 ghost text 形式续写在光标后; Tab 或回车把选中项补全为 `/<name> `。

### 9.2 使用频率追踪

来源: `src/history/index.ts`、`src/commands/usage-tracker.ts`、`src/commands/constants.ts`。

命令使用记录随输入历史持久化在 `yukino.db`: 每次执行命令都会 `recordInput` 在 `inputs` 表插入一条带 `commandName` 的记录, 同时在 `command_usage` 表累加 `{ usageCount, lastUsedAt }`; 载入时直接读 `command_usage`, 未知命令不计数。

`CommandUsageTracker` 据此计算得分:

```text
得分 = usageCount × max(0.5 ^ (距上次使用的天数 / 7), 0.1)
```

半衰期 7 天（`COMMAND_RECENCY_HALF_LIFE_DAYS`）, recency 权重下限 0.1（`COMMAND_MIN_RECENCY_WEIGHT`）; `getRecentlyUsed(5)` 按得分取前 5 个命令名, 供输入补全置顶。

## 十、前端差异

同一套解析与注册逻辑在不同宿主里的分派深度不同:

- **终端 TUI**（`src/ui/app.tsx`）: 完整四类型分派, 本文「分派流程」一节即其行为。
- **remote WebSocket / 浏览器**（`src/remote/server.ts`）: 共用运行时装配的注册表（含 `/provider`）, `handleSlashCommand` 同样按类型分派, 并为 status / memory / mcp / thinking 提供浏览器侧的等价渲染; `/login` 和 `/provider` 在 agent 初始化之前直接广播 provider 列表（见 [remote](./remote.md)）。
- **print 模式**（`src/print/index.ts`）: print 层只特判 `/ultra-code`; `/goal` 由 `AgentSession.prompt` 内部处理(见 [goal](./goal.md)); 它没有命令分派层, 因此注册表里的其它命令(`/workflows`、命名 workflow、skills 命令等)会原样作为 prompt 文本进入模型（见 [print-mode](./print-mode.md)）。
- **SDK**（`src/sdk/agent-session.ts`）: `prompt()` 只拦截 `/goal`（本地处理后若有 prompt 再进入 agent loop）, 其余命令文本原样交给 agent loop; 另提供 `queuePromptCommand(text, delivery)` 把可 steering 的 prompt 命令排进队列（投递时按需渲染 prompt、记录 `commandName`）; 非可 steering 命令抛 `Expected a queueable prompt command`（`SDK_PROMPT_COMMAND_REQUIRED`, `src/sdk/constants.ts`）。
- **A2A / SDK 运行时**（`createAgentRuntime` 构造的 runtime, `src/remote/runtime-environment.ts`）: 只拦截 `/goal`（本地处理后若有 prompt 再进入 agent loop）, 其他 slash 输入原样进入对话; A2A executor 把任务文本直接传给 `runtime.run`（见 [a2a](./a2a.md)）。

### 10.1 取舍与适用边界

- **命令即 prompt**: 内置 local/local_ui 动作与 prompt 命令共用一张注册表, 好处是补全、帮助、频率追踪统一; 代价是 prompt 命令的 handler 只是字符串拼接, 复杂编排必须落到工具或 subagent。
- **先注册者赢**: 冲突静默跳过, 用户自定义命令与 skill 无法覆盖内置命令; 想覆盖内置行为需要改源码或换命令名。
- **宿主分派不齐**: 注册表是共享的, 但每个宿主只实现自己能渲染的动作; 浏览器或 print 模式下未实现的动作 token 会被降级为消息或原样透传。

---

**延伸阅读**: [skills](./skills.md) · [subagent](./subagent.md) · [workflow](./workflow.md) · [goal](./goal.md) · [remote](./remote.md) · [what-is-an-agent](./what-is-an-agent.md)

## 自定义命令怎么传带空格的参数

假设命令接收文件名和说明, 文件名为 `order list.ts`, 说明为空字符串. 按空格 split 会拆成两个文件名, 还会丢掉空参数

[`tests/command-loader.test.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/tests/command-loader.test.ts) 分别覆盖带引号的参数、位置参数、默认值和切片. 替换得到的文本即使包含新的占位符也不会递归展开

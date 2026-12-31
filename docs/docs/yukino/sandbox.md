---
title: "OS 级沙箱: macOS seatbelt 与 Linux bubblewrap 的命令隔离"
description: "OS 级沙箱把 Bash 命令放进 macOS seatbelt / Linux bubblewrap 隔离执行, 文件系统写入收敛到允许目录, 网络可整体关闭; 覆盖 sandbox 配置、RuntimeSandbox、每命令独立 worker、worktree 写根与 auto_allow"
local_path: "$HOME/github/yukino-code/packages/yukino"
local_commit: "71c95ef339fe06ced3af2515f2c2938e6cf033eb"
---

:::note[事实基线]

`$HOME/github/yukino-code/packages/yukino` · `71c95ef339fe` · `@yukino.js/yukino@0.0.31`

源码入口 · [`src/bootstrap/sandbox.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/bootstrap/sandbox.ts)、[`src/tools/bash.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/tools/bash.ts)、[`src/permissions/index.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/permissions/index.ts)

**行为验证** · [`tests/sandbox.test.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/tests/sandbox.test.ts)

依赖检查失败时，测试要求返回具体错误且没有执行命令。排查时可以先区分沙箱初始化失败和命令已经启动后返回非零退出码这两种情况。

:::

OS 级沙箱: 把 Bash 命令放进操作系统提供的隔离环境执行, 文件系统写入被收敛到允许的目录内, 网络可以整体关闭。

权限系统（见 [permission](./permission.md)）回答「这个工具调用要不要用户确认」, 沙箱回答「这条命令允许碰什么」; 两者独立又协同: 沙箱开启后, Bash 命令的破坏半径被 OS 收敛, 权限层就可以免人工确认（auto_allow）。本文沿着配置、策略组装、worker 执行、worktree 写根与权限裁决说明这条链路。

```mermaid
flowchart TB
  CFG["config.yaml sandbox 段 / /sandbox 切换"] --> BT["BashTool 注入字段<br/>sandbox / sandboxRequired / sandboxConfig"]
  BT --> CB{"sandboxRequired 或 sandbox 为真?"}
  CB -->|否| EXEC["默认 bash -c, 直接执行"]
  CB -->|是| SB["createSandbox(): macOS / Linux → RuntimeSandbox<br/>其他平台返回 null"]
  SB --> AV{"available() 且 prepare 成功?"}
  AV -->|否| ERR["命令不执行, 返回错误工具结果"]
  AV -->|是| WR["sandboxWriteRoots + 输出目录 + TMPDIR 注入"]
  WR --> SPAWN["启动 Node worker, 由 sandbox-runtime 执行与清理"]
  CHK["PermissionChecker"] -->|"sandboxEnabled && sandboxAutoAllow && Bash"| AL["auto-allow 放行"]
```

## 一、配置与运行时切换

### 1.1 配置文件

来源: `src/config/index.ts`（`SandboxYamlConfigSchema`）。

`~/.yukino/config.yaml` 的 `sandbox` 段, 三个键都是可选布尔值:

```yaml
sandbox:
  enabled: false # 主开关, 缺省 false
  auto_allow: false # 沙箱生效时, Bash 命令免人工确认（显式 deny/ask 规则仍然优先）
  enable_network: true # 沙箱内的命令是否可以访问网络, 缺省 true
```

`src/config/index.ts` 用 `z.strictObject` 校验这三个字段. `enable_network` 是 YAML 键, `networkEnabled` 是传给运行时的属性, 组装过程见 `src/bootstrap/sandbox.ts`.

### 1.2 `/sandbox` 运行时切换

命令注册于 `src/commands/commands.ts`（占位 handler, 实际处理在 `src/ui/app.tsx` 与 `src/remote/server.ts` 各有一份等价实现）:

- `/sandbox auto`: 开启沙箱 + auto_allow 自动放行。
- `/sandbox manual`: 开启沙箱 + 手动确认。
- `/sandbox off`: 关闭沙箱, 释放沙箱实例（`disposeSandbox` 调 `sandbox.dispose?.()`）, 并把 BashTool 上的 `sandbox` / `sandboxRequired` 复位为 `null` / `false`。
- 无参数或其他参数: 打印当前状态（`ON + auto-allow` / `ON + manual` / `OFF`）、运行时可用性（`ready` / `blocked`）和用法说明。

`/status` 也会输出一行沙箱状态: 开启时是 `ON (auto-allow), ready` 这类组合, 未开启时是 `OFF`。

### 1.3 默认策略组装

来源: `src/bootstrap/sandbox.ts`（`configureBashSandbox`）。

默认的沙箱策略由 `configureBashSandbox` 组装, 共享运行时工厂 `createAgentRuntime`（`src/runtime/factory.ts`）启动时调用它, print、remote、A2A 等非 TUI 宿主都经此创建运行时:

```ts
bash.sandboxRequired = config?.enabled ?? false;
if (bash.sandboxRequired) {
  bash.sandbox = await createSandbox();
  bash.sandboxConfig = {
    allowWrite: [cwd, tmpdir()], // 项目目录 + 临时目录
    denyWrite: [], // 此处没有附加拒写路径
    networkEnabled: config?.enable_network ?? true,
  };
}
if (checker) {
  checker.sandboxEnabled = bash.sandboxRequired;
  checker.sandboxAutoAllow = config?.auto_allow ?? false;
}
```

TUI（`src/ui/app.tsx`）有一份自己的同名闭包, 策略与之一致, `allowWrite` 同样是 `[cwd, tmpdir()]`; 每次 agent loop 启动和用户用 `!` 前缀直接执行命令前都会重新套用当前开关状态, 并按 `available()` 的真实结果决定权限层的 `sandboxEnabled` / `sandboxAutoAllow` 是否置位 —— 沙箱不可用时 auto_allow 不会生效。

临时目录也需要写权限，因为构建工具和 Git 会在那里创建文件。策略路径在交给运行时前会经过 `resolveToolPath` 与 `canonicalPath` 处理。

## 二、RuntimeSandbox 与策略映射

`src/sandbox/index.ts` 的 `createSandbox()` 在 macOS 和 Linux 返回 `RuntimeSandbox`。它用 `SandboxManager.checkDependenciesAsync()` 检查依赖，并将错误保存在 `availabilityError` 中。操作系统底层隔离由 `@anthropic-ai/sandbox-runtime` 提供，该检出的依赖声明为 `^0.0.83`。

`prepare(command, config, context)` 将 Yukino 的配置转换为运行时配置，再返回可以启动的 Node 命令。

| Yukino 输入      | 运行时配置                                                                                                        |
| ---------------- | ----------------------------------------------------------------------------------------------------------------- |
| `allowWrite`     | 按当前工作目录解析并规范化，作为字面路径传给 `filesystem.allowWrite`                                              |
| `denyWrite`      | 与运行时默认写保护路径合并。默认路径会过滤 `/dev/` 下的条目，以及落在某个显式可写根内的条目                       |
| `networkEnabled` | 域名列表为空。关闭网络时启用 `strictAllowlist` 并禁用本地监听。开启时允许本地监听，并在初始化时提供允许连接的回调 |

## 三、每条命令的运行时生命周期

`prepare` 以 `process.execPath` 为可执行文件，传入 `sandbox-worker${extname(import.meta.filename)}`（构建产物是 `.js`, 源码检出里是 `.ts`, 由主进程按自身扩展名拼接）和包含命令、策略、shell 路径及命令 ID 的 JSON 参数。每条 Bash 命令使用独立子进程，因为上游 `SandboxManager` 的策略与清理是进程全局的，并行 worktree 和后台命令需要分别持有各自的策略。

worker 在 `SandboxManager.initialize()` 前把 IPC 使用的 `TMPDIR` 设为 `/tmp`，避免深层 worktree 路径超过 Unix socket 路径限制。原命令临时目录按 `TMPDIR` → `TMP` → `TEMP` 依次回退读取，有值时将它传入 `CLAUDE_CODE_TMPDIR`。随后 `wrapWithSandboxArgv()` 生成受限执行的参数与环境，`execa` 接管子进程。worker 在退出时向 stderr 附加运行时收集到的沙箱违规信息，并在 `finally` 调用 `SandboxManager.reset()`。收到 SIGINT 或 SIGTERM 时，它通过同一个 `AbortSignal` 取消命令。

## 四、与 Bash 工具的集成

来源: `src/tools/bash.ts`、`src/tools/powershell.ts`、`src/tools/shell-background.ts`。

只有 Bash 工具消费 Sandbox 接口; PowerShell 明确不包裹 —— `PowerShellTool.prepareCommand` 直接返回 `pwsh` / `powershell.exe` 调用, 不经过沙箱（seatbelt 和 bwrap 包装的都是 `bash -c`, 而 Windows —— PowerShell 的主平台 —— 没有 OS 沙箱实现）。

BashTool 上的三个注入字段: `sandbox: Sandbox | null`、`sandboxRequired: boolean`、`sandboxConfig: SandboxConfig`（默认 `{ allowWrite: [], denyWrite: [], networkEnabled: true }`）。执行路径:

1. 沙箱未启用（`sandboxRequired` 和 `sandbox` 都为假）: prepared 就是默认的 `bash -c <command>`, 直接执行。
2. 启用了但 `sandbox` 为 null（平台不支持, `createSandbox()` 返回 null）: 返回错误工具结果 `Error: sandbox is enabled but unavailable; command was not executed`, 命令不执行 —— Windows 上配置 `sandbox.enabled: true` 就是这个后果, 每条 Bash 命令都直接报错。
3. `sandbox` 存在但 `available()` 为 false: 返回 `Error: <implementation> sandbox is unavailable; command was not executed`，其中实现名为 `sandbox-runtime`, 命令不执行。
4. prepare 时组装实际生效的 allowWrite:
   - 有 permissionChecker 时, 基础写根取 `checker.sandboxWriteRoots(sandboxConfig.allowWrite)` 而不是配置原值（见下节 worktree）; 没有 checker 就用配置原值。
   - 再追加命令输出文件所在目录: stdout/stderr 直写进会话产物目录（`~/.yukino/sessions/artifacts/<sessionId>/tool-results/`, 创建失败时回退 tmpdir）里的随机命名文件, 目录按会话稳定、文件名每条命令随机（输出文件在 prepare 之前就已创建）, 所以放行的是目录而非具体文件。
   - `checker.sandboxTempDirectory()` 有值时（隔离 worktree 场景）, `prepared.env` 追加 `TMPDIR` / `TMP` / `TEMP` 指向 worktree 专属临时目录。
5. prepare 抛错: 返回 `Error preparing sandbox: ...`, 命令不执行。

通用 shell 执行层支持 `PreparedSandboxCommand` 的可选回调，当前 `RuntimeSandbox` 在 worker 内完成违规说明与清理。对于提供回调的实现， 前台命令 settle 或后台任务结束时调用 `prepared.cleanup?.()`, cleanup 失败会在工具结果后追加 `Error cleaning up sandbox: ...`; `prepared.annotateStderr` 传给 `buildShellResult`, 用于给 stderr 附加沙箱违规说明。`BashTool.dispose()` 会调用 `sandbox.dispose?.()` 并置空引用。

:::warning

沙箱启用但平台不支持（`createSandbox()` 返回 null）或 `available()` 为 false 时, **每条 Bash 命令都会直接报错**、不执行 —— Windows 上配置 `sandbox.enabled: true` 即为此后果; `prepare` 抛错同样不执行命令。

:::

## 五、与 worktree 隔离的联动

来源: `src/permissions/index.ts`、`src/worktree/index.ts`。

PermissionChecker 提供两个方法把 worktree 隔离（见 [worktree](./worktree.md)）翻译进沙箱的写根:

- `sandboxWriteRoots(fallback)`: checker 处于隔离 worktree（`isolatedRoot`）时, 用 `[isolatedRoot]` 替换 fallback 写根, 再叠加 extraRoots 和所有已注册 worktree 的 git 写根 —— git 运行需要 per-tree index（gitDir）、共享对象库（`objects/`）和本分支的 `refs/heads/`、`logs/` 目录, 但绝不放行 common Git 目录整体或兄弟分支的 refs。
- `sandboxTempDirectory()`: 隔离 worktree 场景返回 `<gitDir>/yukino-tmp`（注册时以 `0o700` 创建）, 经 env 注入让沙箱内命令的临时文件也落在隔离区。

效果: 沙箱化的 Bash 命令在隔离 worktree 里能写 worktree 目录和它自己的 git 元数据, 写不到主 checkout 和其他 worktree。

## 六、auto_allow: 沙箱换确认

来源: `src/permissions/index.ts`（`checkAction` 判定链）。

沙箱生效后, Bash 命令的写破坏半径已经被 OS 限制, 权限层增加一道沙箱自动放行:

```ts
if (this.sandboxEnabled && this.sandboxAutoAllow && toolName === "Bash") {
  return { effect: "allow", reason: "Sandbox auto-allow: OS sandbox active" };
}
```

它位于判定链的中后段, 前面每一层都先短路, 所以 auto_allow 放行的命令有明确边界:

- **显式规则最先评估**: 命中 deny / ask 规则的命令在这一层之前就被拦下, 沙箱不能覆盖显式规则; Bash 的复合命令在规则评估阶段就按 `;`、`|`、`&`、`&&`、`||` 拆成子命令逐条匹配（deny / ask 规则还额外匹配可执行名 basename 归一化的形式）。
- **安全只读命令**（`isSafeCommand`）本来就在更前面的层放行, auto_allow 免确认的是「非只读但没有规则命中」的命令。
- **空命令 ask** 也在前面。
- `analyzeShell` 判定「不完整」的命令（含 `$` 展开、反引号、命令替换、重定向、未闭合引号等无法按字面分解的语法）会先落入 ask（reason: `Complex shell syntax requires approval`）—— 展开后的真实效果无法靠字面授权, 沙箱模式也不例外; 因此 auto_allow 实际放行的是可字面分解的命令。

只有 Bash 享受这一层: PowerShell 等其他 command 工具不会被 OS 沙箱包裹, `toolName === "Bash"` 的条件把它们排除在外。

两个开关标志的来源。非 TUI 宿主（print / remote / A2A）在运行时构造时置位（`src/runtime/agent-runtime.ts`）: `sandboxEnabled` 取自 Bash 的 `sandboxRequired`, `sandboxAutoAllow` 取自 `config.auto_allow`, 不与 `available()` 相与; TUI 在每次 agent loop 启动前重新计算, `checker.sandboxEnabled` / `checker.sandboxAutoAllow` 还要与 `available()` 的就绪结果相与 —— 沙箱不可用时不会自动放行。

### 6.1 取舍与适用边界

- **设计取舍**: 沙箱负责限制「能碰什么」, 规则负责表达「不许做什么」, `auto_allow` 把两者组合起来, 用 OS 隔离换掉大部分人工确认, 同时保留显式规则和复杂语法审批的最后否决权。
- **平台边界**: seatbelt 只在 macOS、bwrap 只在 Linux; Windows 既无实现也无 `available()` 路径, 配置开启即每条命令报错。
- **隔离强度**: seatbelt 是系统调用级策略过滤, bwrap 是 namespace 视图重建; 两者都不构成强安全容器, 显式 deny 规则仍在权限检查阶段独立生效。

---

**延伸阅读**: [permission](./permission.md) · [worktree](./worktree.md) · [terminal-ui](./terminal-ui.md) · [what-is-an-agent](./what-is-an-agent.md) · [remote](./remote.md)

## 怎么区分环境不可用和命令被拒绝

1. 检查 `createSandbox()` 返回的实现和 `availabilityError`, 确认依赖检查是否通过
2. 在同一个工作区测试普通文件、显式保护路径和工作区外路径, 分别记录允许范围
3. 最后看命令有没有启动和退出码. 依赖检查失败时命令可能根本没有执行, 见 [`tests/sandbox.test.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/tests/sandbox.test.ts)

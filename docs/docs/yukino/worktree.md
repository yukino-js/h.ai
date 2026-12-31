---
title: "Worktree: git worktree 隔离子系统"
description: "worktree 子系统: 用 git worktree 给每个并发工作单元一份独立检出, 覆盖路径与分支格式、创建与 HEAD 读取、创建后准备、进入/退出、变更检测与删除安全闸, 以及运行时所有权登记"
local_path: "$HOME/github/yukino-code/packages/yukino"
local_commit: "71c95ef339fe06ced3af2515f2c2938e6cf033eb"
---

:::note[事实基线]

`$HOME/github/yukino-code/packages/yukino` · `71c95ef339fe` · `@yukino.js/yukino@0.0.31`

源码入口 · [`src/tools/enter-worktree.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/tools/enter-worktree.ts)、[`src/worktree/index.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/worktree/index.ts)、[`src/agent/index.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/src/agent/index.ts)

**行为验证** · [`tests/worktree-safety.test.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/tests/worktree-safety.test.ts)

测试把用户已有的 `core.hooksPath` 与新工作树的 Husky 配置分开检查。若目标路径已经是普通目录，创建应失败并保留原内容。复用残留分支时也不能重置原提交。

:::

```mermaid
flowchart LR
  A["EnterWorktree / worktree:true / isolation"] --> B["createAgentWorktree"]
  B --> C["performPostCreationSetup"]
  C --> D["enterWorktree<br/>记录 worktreeSession"]
  D --> E["工具 cwd 覆盖为 worktree 路径"]
  E --> F{"ExitWorktree"}
  F -->|keep| G["保留分支与目录"]
  F -->|remove| H["变更检测 + 删除安全闸"]
  H --> I["git worktree remove + branch -d"]
```

worktree 子系统（`src/worktree/`）用 git worktree 给每个并发工作单元一份独立的检出: 独立的目录、独立的分支, 并发的文件修改互不覆盖, 产出落在各自的分支上, 是否合并由主 agent 决定。

三个入口共用同一套机制:

- 主会话直接调用 `EnterWorktree` / `ExitWorktree` 工具, 进出一次性的 worktree 会话
- subagent / teammate 指定 `worktree: true` 时, 在独立 worktree 中运行（见 [subagent](./subagent.md)、[agent-team](./agent-team.md)）
- Workflow 的 agent adapter 用 `isolation: "worktree"` 为每个脚本步骤开一个 worktree（见 [workflow](./workflow.md)）

worktree 目录放在 `~/.yukino` 下而不是仓库内, 不污染主工作区; 分支统一收在 `worktree/` 前缀下, 便于识别和清理。

## 一、路径与分支格式

```ts
// src/worktree/index.ts
const worktreeDir = yukinoPath(WORKTREES_DIR_NAME, projectKey(root), slug);
// ~/.yukino/worktrees/<projectKey>/<slug>
const branch = `worktree/${slug}/work`;
```

- worktree 目录在 `~/.yukino/worktrees/<projectKey>/` 下, 其中 `projectKey` 是仓库根规范路径的 sha256（`projectKey(cwd)`, `src/storage/index.ts`）, slug 作为最后一级目录名
- 分支名固定格式 `worktree/<slug>/work`
- slug 必须匹配 `/^[a-zA-Z0-9_-]+$/`（`WORKTREE_SLUG_PATTERN`, `src/worktree/constants.ts`）, 只允许字母、数字、连字符、下划线, 以此排除路径遍历（如 `../../etc/passwd`）和 shell 元字符; 不合法时报 `Invalid worktree slug: use only alphanumeric, hyphen, underscore`
- `EnterWorktree` 的 `slug` 参数可选, 缺省用随机 UUID（`src/tools/enter-worktree.ts`）
- subagent / teammate 的 slug 自动生成为 `agent-a<7位hex>`（`newAgentSlug`, `src/subagent/agent-tool.ts`: `randomBytes(4).toString("hex").slice(0, 7)`）; 用随机串而非任务描述, 因为描述里的空格和非 ASCII 字符不能直接进分支名

## 二、创建 worktree

`createAgentWorktree(slug, gitRoot?, cwd?)`（`src/worktree/index.ts`）负责创建, `gitRoot` 缺省时先 `git rev-parse --show-toplevel` 求仓库根:

下面两条命令按分支是否存在二选一, 尖括号内为路径或分支名占位符

```text
# 分支不存在: 新建分支并挂载
git worktree add -b worktree/<slug>/work -- <worktreeDir>

# 分支已存在: 重挂现有分支 tip, 不重置
git worktree add -- <worktreeDir> worktree/<slug>/work
```

先用 `git branch --list --format=%(refname) -- <branch>` 探测分支是否存在, 再二选一。已存在时选择重挂而不是强制覆盖（`-B`）: 并发场景下另一个 agent 可能刚在这个分支上提交了工作, `-B` 会把分支重置到 base, 悄悄丢掉这些提交。

目录已存在时先验证它确实是这个 worktree 的根: 在目录内跑 `git rev-parse --show-toplevel`, 与目录的 realpath 对比, 一致才复用（返回 `created: false`）, 否则报 `Existing directory is not a worktree root: <path>`。这一步防止把无关目录当成 worktree 使用, 也防止 git 向上搜索父目录、把主仓库的 HEAD 误报成该 worktree 的提交。

### 2.1 HEAD 读取

创建后要拿到 HEAD 的 commit SHA, 作为退出时变更检测的基准（存入 `headCommit`）。`readWorktreeHeadSha(worktreePath)` 经 `gitOutput` 跑 `git rev-parse --verify HEAD^{commit}`（execa 子进程, 带 `GIT_QUERY_TIMEOUT_MS = 10_000` 超时, 失败只记 debug 日志并返回空串）; 返回空时再回退一次 `git rev-parse HEAD`。

`getCurrentBranch(repoRoot)` 跑 `git symbolic-ref --quiet HEAD`, 去掉 `refs/heads/` 前缀返回当前分支名, detached HEAD 或非 git 仓库返回空串, 供退出时的身份校验使用。

### 2.2 创建后准备

`performPostCreationSetup` 在 `git worktree add` 之后执行, 把主仓库的环境带进新 worktree。所有步骤都是 best-effort: 失败只记日志, 不中断创建:

1. 复制 `.agents/` 的允许清单: `AGENTS.md` 和 `skills`（`SHARED_AGENTS_ENTRIES`）。项目级的 agent 定义等已全局存放在 `~/.yukino/agents/` 下、worktree 直接共享, 因此只需把仓库本地的 `.agents/` 条目复制过来
2. 共享 git hooks: worktree 没有既有 `core.hooksPath` 且仓库根存在 `.husky/` 目录时, 执行 `git config extensions.worktreeConfig true` + `git config --worktree core.hooksPath <.husky 绝对路径>`。这是 worktree 级配置, 不改动主仓库共享的 hooks 路径; 已有配置一律优先
3. node_modules 符号链接: 源仓库有 node_modules 而 worktree 没有时, 直接 symlink 过去, 免去重装依赖
4. 读取 `.worktreeinclude`（每行一个路径, 跳过空行和 `#` 注释, 跳过包含 `..` 的行）, 把列出的文件和目录复制到 worktree, 单项失败跳过、继续处理其余项

没有自动的依赖安装步骤（pnpm install / go mod tidy）: node_modules 靠 symlink, 其他生态靠 `.worktreeinclude` 或用户在 worktree 内自行安装。

## 三、进入 worktree

关键设计是不切换进程级 cwd —— 整个代码库没有 `process.chdir`。后台异步 subagent、agent team 成员会并发调用 Bash 工具, 如果共享并改写同一个进程 cwd, 会互相踩踏; 因此 worktree 只是一个「会话级工作目录」:

- 主会话: `PermissionChecker.enterWorktree` 记录一个 `worktreeSession`; agent loop 的 cwd 取值器优先返回 `worktreeSession.path`（`src/agent/index.ts`）, 于是每次工具调用（Bash、ReadFile、WriteFile 等）拿到的 cwd 都是 worktree 路径, 路径在 worktree 内解析。同时注入一条 working-directory 系统提醒, 告知模型新的工作目录和 worktree 分支（`src/agent/prompts.ts` 的 `<working-directory>` 块）
- 派生的 subagent / teammate: 用 `forWorktree` 生成一个隔离的 PermissionChecker（`isolatedRoot` 设为 worktree 路径, `PathSandbox` 根收敛到该路径）, 工具的 cwd 覆盖为 worktree 路径, 并在 prompt 前置一条 worktree 通知（`buildWorktreeNotice`）

```txt
You are working in a git worktree at: <wtPath>
The parent project is at: <parentCwd>
Changes made here are isolated from the parent working tree.
```

所有权把关: `enterWorktree` 只采纳本运行时创建或进入过的 worktree, 手工创建的、或别的运行时创建的 worktree 一律不接管（报 `Cannot enter a worktree that was not created by this runtime`）; `forWorktree` 更进一步, 只能认领新建的 worktree（`register` 对 `created: false` 返回 false, 抛 `ISOLATED_WORKTREE_CLAIM_ERROR`）, 因为隔离 agent 不允许接管现成目录。

## 四、退出 worktree

`ExitWorktree` 的参数: `action` 必填（`keep` | `remove`）, `discard_changes` 可选（布尔）。worktree 的路径、分支、创建时的 HEAD 都记录在 PermissionChecker 的 `worktreeSession` 里, 工具不需要也不接受这些参数。没有活跃会话时返回 no-op 提示: `No-op: there is no active EnterWorktree session to exit. No filesystem changes were made.`

- `action: "keep"`: 保留 worktree 和分支, 输出 `Your work is preserved at <path> on branch <branch>.`, 会话退回原工作目录
- `action: "remove"`: 先做身份校验和变更检测, 再决定是否真正删除

退出前要求原工作目录仍然存在（`stat(session.originalCwd)` 不是目录则报错）; 删除成功后 `leaveWorktree` 把会话 cwd 还原到 `originalCwd`。

### 4.1 变更检测

`countWorktreeChanges(path, headCommit)` 并发跑两条命令:

```bash
# 未 commit 的修改 (含 untracked)
git status --porcelain --untracked-files=all

# 相对创建基准新增的 commit 数
git rev-list --count <headCommit>..HEAD
```

前者按非空行计数得到 `changedFiles`, 后者得到 `commits`; 任一失败返回 `null`, 表示状态无法核实。`hasWorktreeChanges` 是更保守的布尔判断: `git status --porcelain` 非空、或当前 HEAD 偏离创建基准即为有变更, 检查失败时也按有变更处理。

### 4.2 删除安全闸

`action: "remove"` 且未给 `discard_changes: true` 时:

- 变更状态无法核实（count 返回 null）: 拒绝删除, 提示与用户确认后重试 `discard_changes: true` 或改用 `action: "keep"`（`WORKTREE_STATE_UNVERIFIED_GUIDANCE`）
- 有未 commit 文件或新增 commit: 拒绝删除, 报告具体数量（`Worktree has N uncommitted files and M commits.`）, 给出同样的两条出路
- 确无变更: 执行清理

下面按 discard_changes 分别列出底层 Git 参数. 强制删除会丢弃未提交修改, 删除未合并分支前先确认提交已保留

```text
# discard_changes=false: git 自己复查 dirty/locked; -d 在分支有未合并提交时拒绝删除
git worktree remove -- <path>
git branch -d -- <branch>

# discard_changes=true: 强制删除, 丢弃未 commit 修改和未合并 commit
git worktree remove --force -- <path>
git branch -D -- <branch>
```

:::warning

即便走到删除, 仍有一层身份校验: worktree 的 gitdir、commondir、gitdir 里的 gitdir 反向指针（必须指回 `<path>/.git`）、主仓库的 commondir、当前分支, 都要与创建时的记录一致; 任何一项被外部改动过就拒绝清理（`Worktree Git identity changed; refusing cleanup` / `Worktree registration or branch changed; refusing cleanup`）, 防止误删不属于自己的 worktree。

:::

## 五、所有权记录

`OwnedWorktrees` 是运行时持有的登记表（`src/worktree/index.ts`）, 只登记本运行时创建的 worktree（`created: true`）, 记录 gitdir、commondir、分支和一个 `0700` 的临时目录（`<gitdir>/yukino-tmp`）, 并派生一组沙箱写根: 该 worktree 自己的 gitdir、共享的 objects 目录、以及这个分支独占的 refs / logs 目录。git 在 worktree 里运行需要写这些位置（加锁、写 reflog、存对象）, 于是它们被并入沙箱允许写入的根集合（见 [sandbox](./sandbox.md)）; 共享的 git 目录本身和兄弟分支的 ref 永远不授权。登记时会预先 `mkdir` 出这个分支对应的 refs / logs 目录, 让这些沙箱写根真实存在。

## 六、清理

没有按前缀扫描的定时 GC, 不同入口的收尾策略不同:

- 主会话 worktree: 唯一的删除路径是 `ExitWorktree` 判定可删时的清理
- subagent（一次性）worktree: 结束后原样保留, 不自动 commit、不自动删除, 返回结果附 `Worktree retained at: <path>`
- teammate worktree: 保留, 路径记入成员元数据（`worktreePath`）, 供 Leader / 用户手动合并
- Workflow adapter（`isolation: "worktree"`）: agent 步骤结束后检查变更, 无变更则删除、有变更则保留并记日志（见 [workflow](./workflow.md)）

共同点是: **有变更的 worktree 永远不自动删除**。

进程崩溃、用户强制退出, 会在 `~/.yukino/worktrees/<projectKey>/` 下残留 worktree 目录; 用户可以调用 Bash 工具执行 `git worktree list` / `git worktree remove` 手动清理, 或用 `/worktree` 命令查看列表（UI 内执行 `git worktree list`）。

## 七、worktree 与 subagent

subagent 使用 `worktree: true` 时的启动流程:

1. 创建 worktree（slug 自动生成 `agent-a<7位hex>`, 分支 `worktree/agent-a.../work`）
2. 用 `forWorktree` 给 subagent 一个隔离的 PermissionChecker, 工具调用的 cwd 覆盖为 worktree 路径
3. prompt 前置一条 worktree 通知（`buildWorktreeNotice`）
4. 运行 subagent
5. 结束后 worktree 原样保留（不自动 commit、不自动删除）, 返回结果附 `Worktree retained at: <path>`
6. 主 agent review, 决定是否合并

考虑以下场景: subagent 在 worktree 中修改并提交了 `server.ts`, 主 agent 期望把这些变更 merge / rebase / cherry-pick 到主分支。Yukino 没有内置的 merge / rebase / cherry-pick 工具, 主 agent 调用 Bash 工具执行对应的 git 命令:

- merge / rebase / cherry-pick 不是 agent 的原子操作, 中途可能要解冲突、要 abort
- 主 agent 需要调用 ReadFile 查看冲突文件, 决定合并顺序和冲突解决策略
- 失败时主 agent 需要调用 Bash 工具 abort

把这些留给 Bash + ReadFile 组合, 比封装成一个半成品工具更灵活, 也更贴合「worktree 负责隔离、合并由主 agent 决策」的分工。

---

**延伸阅读**: [subagent](./subagent.md) · [workflow](./workflow.md) · [sandbox](./sandbox.md) · [agent-team](./agent-team.md) · [permission](./permission.md)

## 工作树目录已存在怎么办

区分已有普通目录、上次留下的分支和当前操作创建的工作树

- 普通目录即使名字相同也不能直接清空
- 残留分支可能包含未合并提交, 复用前后对比 commit id
- 创建新工作树后检查原仓库的 `core.hooksPath` 是否保持不变. 对照 [`tests/worktree-safety.test.ts`](https://github.com/hangtiancheng/yukino-code/blob/main/packages/yukino/tests/worktree-safety.test.ts)

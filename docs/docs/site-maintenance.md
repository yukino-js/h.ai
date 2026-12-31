---
title: "站点维护与发布"
description: "h.ai 的本地预览、内容编排、源码事实基线、静态产物与 GitHub Pages 发布流程"
---

h.ai 用 Fumadocs 管理 Markdown 内容，以 TanStack Start 预渲染页面，在 GitHub Pages 发布 `dist/client/`。站点基础路径为 `/h.ai/`，由 `src/lib/site.ts` 定义。内容分为[前端](../fe/index.md)、[后端](../be/index.md)、[Go](../go/index.md)和[工作文档](./index.md)。

## 本地运行

使用 `.node-version` 声明的 Node.js 24，以及 `package.json` 声明的 pnpm 12.10.1。在仓库根目录执行以下命令，打开 `http://localhost:3000/h.ai/`。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

发布前执行以下命令，再打开 `http://127.0.0.1:4173/h.ai/` 检查构建结果。

```sh
pnpm typecheck
pnpm build
pnpm preview
```

## 新增或修改文档

1. 按内容归属选择 `docs/fe/`、`docs/be/`、`docs/go/` 或 `docs/docs/`。填写 `title` 和 `description`，在所属目录的 `meta.json` 安排侧栏位置。分组写成 `---组名---`，`...` 纳入其余条目。
2. 用相对于正文文件的链接引用站内文档，例如 `[后端](../be/index.md)`。正文通过 `source.resolveHref()` 解析链接，Markdown 导出经 `source.config.ts` 转成本站的绝对地址。
3. Mermaid 图使用 `mermaid` 代码围栏。提示块使用 `:::note[标题]` 等指令，以独占一行的 `:::` 闭合。连续且带 `tab="标签"` 的代码围栏组成代码组。
4. 检查侧栏顺序、交叉引用和标题锚点。目录的 `index.md` 由文档页面组件补上直属页面和子栏目的卡片。

## 核对项目事实

源码文章在 frontmatter 中填写 `local_path` 和完整的 `local_commit`。在仓库根目录的 `tree.md` 查找本地检出，在页首「事实基线」记录正文核对过的提交。源码链接指向远程默认分支的入口、配置或测试，便于阅读最新实现。需要对照正文时，在本地按记录的提交查看文件。若 `local_path` 指向单个文件，将其所在目录传给 `git -C`。以下命令可定位仓库根目录、当前提交和指定版本的文件。

```sh
git -C /path/to/checkout rev-parse --show-toplevel
git -C /path/to/checkout rev-parse HEAD
git -C /path/to/checkout show "<commit>:<repo-relative-path>"
```

`local_commit` 相同也要复查正文。先用 `git status --short` 区分本地修改和提交内容，再对照入口、调用方和测试。例如检查 Yukino 的命令名和提示词时，可从以下检索开始。

```sh
git -C "$HOME/github/yukino-code" grep -n -e ULTRA_CODE_PROMPT HEAD -- packages/yukino/src/commands/commands.ts packages/yukino/src/print/index.ts
```

命中常量只能证明符号存在，还要核对注册的命令字符串和实际执行分支。更新事实基线前，核对实现、测试、配置默认值和示例命令。通用专题注明版本或规范依据。工程复盘说明工作记录的覆盖范围，标注数据属于实测记录还是设计参数。设计方案交代仓库中已有的能力及仍需实现的接入环节。

根目录的 `install.ts` 管理七个上游参考仓库，检出到用户的 `Downloads` 目录。用 `node install.ts --dry-run` 查看操作。实际同步通过 Git SSH 浅克隆或快进更新。其余项目的位置见 `tree.md`。

## 构建产物

| 访问路径                                  | 用途                          |
| ----------------------------------------- | ----------------------------- |
| `/h.ai/` 和各文档路由                     | 首页、栏目和正文的预渲染 HTML |
| `/h.ai/search.json`                       | 客户端全文搜索索引            |
| `/h.ai/llms.txt` 和 `/h.ai/llms-full.txt` | 文档索引和全文导出            |
| `/h.ai/fe/tanstack-start.md`              | 单页 Markdown 导出示例        |
| `/h.ai/sitemap.xml`                       | 正式页面的站点地图            |
| `/h.ai/404.html`                          | GitHub Pages 的 404 页面      |

`src/lib/llms.server.ts` 的 `staticPaths()` 提供页面和导出文件清单。`vite.config.ts` 关闭路径自动发现与链接爬取，并将导出文件和 404 排除在站点地图外。预渲染错误会导致构建失败。

## 发布与排查

`.github/workflows/deploy.yml` 在相关文件推送到 `main` 时触发，也支持手动触发。构建任务检出完整 Git 历史，安装锁定依赖、执行类型检查和构建，再上传 `dist/client/`。部署任务在构建成功后发布 Pages 产物。[GitHub Pages 自定义工作流](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)

- 页面可打开、侧栏找不到条目时，检查对应的 `meta.json`。
- 开发环境可打开、发布后返回 404 时，检查 `dist/client/` 是否包含目标 HTML，以及访问路径是否包含 `/h.ai/`。
- 搜索或 Markdown 导出失败时，在生产预览中直接请求对应文件，检查索引或导出内容是否包含目标页面。
- 构建通过但站点尚未更新时，在 GitHub Actions 的运行记录中核对部署任务和产物来源。

## 为什么新增页面在本地能打开, 部署后却找不到

1. 检查 `src/lib/source.ts` 能否收录文件. `staticPaths()` 从 `source.getPages()` 枚举路由, 目录页和普通页面统一补尾斜杠
2. 检查 `vite.config.ts` 的 pages. 当前关闭链接爬取, 只在其它页面加链接不会生成额外路由
3. 以本文为例, 在预览服务检查下面三个地址, 同时核对响应内容, 防止把 404 回退页误当成成功

```sh
curl -fsS http://127.0.0.1:4173/h.ai/docs/site-maintenance/ | grep -o '站点维护与发布' | head -1
curl -fsS http://127.0.0.1:4173/h.ai/docs/site-maintenance.md | head -1
curl -fsS http://127.0.0.1:4173/h.ai/llms.txt | grep 'site-maintenance'
```

<div align="center">

# h.ai

**A personal technical knowledge base — frontend, backend, and the Yukino family of projects.**

Built with [Fumadocs](https://www.fumadocs.dev/docs/tanstack-start) and TanStack Start,
deployed to GitHub Pages at
<https://yukino-js.github.io/h.ai/>.

![Fumadocs](https://img.shields.io/badge/Fumadocs-16-0052d9)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![pnpm](https://img.shields.io/badge/pnpm-workspace-F69220?logo=pnpm&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-f5a623.svg)

</div>

---

## What is this?

`h.ai` is a static documentation site that collects technical notes written during
study, internships, and work. It covers four broad areas:

- **Frontend** (`docs/fe`) — TanStack Query, Router, Start, Virtual and Form, Priority Hints,
  and the two meanings of SWR, plus the Yukino series: four app/agent analyses
  (`yukino-codegen`, `yukino-mcp`, `yukino-chatbot`, `yukino-chat`) and seven
  `yukino.js` package source analyses (anti-copy, bloom-filter, cache, lit-jsx,
  promises-a-plus, redis-lock, skiplist).
- **Backend** (`docs/be`) — the ClickHouse/Kafka manual, backend middleware and
  infrastructure (etcd, groupcache, gRPC, Prometheus/Grafana, OpenTelemetry),
  `generic-pool` and WANProxy source analyses, and the Yukino Go series across three
  layers — components (redis-lock, consistent-hash, cache-aside, redis-mq, tcc,
  time-wheel, lsm-tree, raft), apps (cloud-storage, raft-kv,
  scheduled-task, task-flow), and libs (yukino_cache, yukino_http, yukino_log,
  yukino_orm, yukino_rpc, yukino_skiplist).
- **Go** (`docs/go`) — Go tutorials, scripts, practical examples and translated Go blog posts.
- **Work notes & research** (`docs/docs`) — TikTok and IEG retrospectives,
  Docker/Kubernetes/NixOS and the JSError auto-fix sandbox, protocol research (A2UI, MCP Apps),
  coding-agent surveys (Claude Code, Pi), AI framework surveys (LangChain.js, LangGraph.js),
  and three source-analysis columns: `yukino` (the coding-agent CLI), `yukino-dev-agent`,
  and `yukino-ecomm-agent`.

Every document is grounded in project facts: source-code analysis is verified against the
actual repositories on disk.

## Getting started

Use **Node.js 24** to match GitHub Actions and the **pnpm** version in `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open `http://localhost:3000/h.ai/`.

| Command          | Description                                                |
| ---------------- | ---------------------------------------------------------- |
| `pnpm dev`       | Start the local dev server                                 |
| `pnpm build`     | Prerender the site into `dist/client/`                     |
| `pnpm preview`   | Preview the built site at `http://localhost:4173/h.ai/`    |
| `pnpm typecheck` | Type-check the app, routes, and Vite and MDX configuration |
| `pnpm lint`      | Lint and auto-fix with ESLint                              |
| `pnpm format`    | Format the repo with Prettier                              |
| `pnpm git:push`  | Stage, commit and push `main` to `origin`                  |

## Repository layout

```text
h.ai/
├── vite.config.ts      # TanStack Start, prerendering and sitemap
├── source.config.ts    # Fumadocs MDX compiler options
├── src/
│   ├── lib/source.ts   # Markdown and MDX collection
│   └── routes/         # home, docs, and static export routes
├── docs/
│   ├── meta.json       # top-level section order
│   ├── fe/             # frontend, full-stack, and agent notes
│   ├── be/             # backend notes
│   ├── go/             # Go tutorials and scripts
│   └── docs/           # work notes and open-source research
├── public/            # favicon and robots.txt
├── install.ts          # clone or pull seven reference repositories into ~/Downloads
└── dist/client/        # generated GitHub Pages artifact
```

## Docs conventions

- This site complements the `h` knowledge base (`~/github/h/docs`) with supplementary
  topics and source-analysis notes. See `tree.md` for the local source locations.
- Markdown and MDX frontmatter supply `title` and `description`. A section's `index.md`
  displays cards for its direct child pages.
- A directory's `meta.json` lists sidebar entries in `pages`. Use `---Group name---` for
  a section heading and `...` to include the remaining entries. The top-level sections
  use `root: true` to appear in the section switcher.
- Use links relative to the current source file, for example
  `[TanStack Query](../fe/tanstack-query.md)`. Fumadocs resolves them to document routes.
- Source-analysis pages declare `local_path` and `local_commit`. The commit is the HEAD of
  the repository that owns the path. Start the article with a `:::note[事实基线]` callout
  naming that checkout and commit. Paths, symbols, constants and APIs in the article
  must be locatable there.

## Authoring and publication

- Use fenced `mermaid` blocks for diagrams. The client renders them with Mermaid's Dagre
  layout and classic appearance.
- Use directives such as `:::tip[Title]`, `:::note[Title]`, `:::warning[Title]` and
  `:::danger[Title]` for callouts. Close the block with `:::` on its own line.
- Code blocks have line numbers. Consecutive fences with `tab="Label"` metadata form a
  Fumadocs code group.
- The build exports `search.json` for browser-side full-text search, `llms.txt`,
  `llms-full.txt`, and a `.md` export for each document. Document pages provide actions
  to copy or open their Markdown and edit the source on GitHub.
- TanStack Start prerenders the site under `/h.ai/` and generates `sitemap.xml`.
  The GitHub Pages workflow publishes `dist/client/` when relevant files change on `main`.

---
title: "工作文档"
description: "工作实践、开源项目调研与项目源码解析: TikTok/IEG 工作复盘、Docker/K8s/Nix 与 JSError 自动修复云沙箱实战、A2UI/MCP Apps 协议与方案调研、Coding Agent 调研、AI 框架与平台调研, 以及 yukino/yukino-dev-agent/yukino-ecomm-agent 三个项目专栏"
---

## 从一次线上问题开始

1. [前端监控](./ieg.md) 还原异常堆栈, [性能采集](./tiktok.md) 区分慢函数和数据查询耗时
2. [执行沙箱](./agent-sandbox.md) 说明如何复现问题和验证补丁, [Docker](./docker.md) 与 [Kubernetes](./k8s.md) 分别处理镜像和任务运行环境
3. [DevFlow](./yukino-dev-agent/dev-flow.md) 追踪仓库上下文, [Yukino](./yukino/index.md) 追踪工具调用与权限. 这几篇可以按处理问题的顺序阅读, 各项目独立运行

## 栏目导航

```mermaid
flowchart TB
  A[工作文档] --> B[工作实践]
  A --> C[协议与方案调研]
  A --> D[Coding Agent 调研]
  A --> E[AI 框架与平台调研]
  A --> F[项目专栏]
  F --> G[yukino]
  F --> H[yukino-dev-agent]
  F --> I[yukino-ecomm-agent]
```

本栏目收录工程复盘、协议和框架调研，以及三个项目的源码专栏。工程复盘在篇首注明工作记录、源码和设计示例各自的依据。修改本站内容或排查发布问题时，可查阅[站点维护与发布](./site-maintenance.md)。

## 工作实践

工作期间亲历的技术实践, 保留实测数据与决策过程:

- [tiktok](./tiktok.md): 移动端性能采集与数据链路. 设备端插桩与抓栈两种范式、JS 运行时采集与 CPU profiling 火焰图分析、Kafka/Hive/ClickHouse/MySQL/Redis 的链路分工、RPC 与 BFF 分层, 以及不定高虚拟滚动的实现与取舍.
- [ieg](./ieg.md): NoSQL 管理端与前端监控工程实践. 类组件迁移函数组件的语义映射与请求竞态、ffi 调用的内存模型与进程池隔离、TCP 连接池的四类异常处理、闭包引用导致的内存泄漏排查、可观测性体系, 以及 JSError 上报、rrweb 现场还原、sourcemap 定位、资源竞态、FSP 计算与手写 SWR 方案.
- [docker](./docker.md): Docker 容器原理与工程实践. namespace/cgroups/UnionFS、镜像构建、网络与存储、运行时安全, 以及面试知识体系.
- [k8s](./k8s.md): Kubernetes 架构与排障. Pod/控制器/Service/调度/探针/资源管理/RBAC, 以及场景题与速刷自检.
- [nix](./nix.md): Nix 与 NixOS. `/nix/store` 的输入寻址与闭包、Nix 语言与 `mkDerivation`、flakes 的输入锁与纯评估、NixOS 的模块系统与代际回滚; 并以 yukino-code 的 flake 为例，介绍 Node 和 Go 两个 CLI 如何共享浏览器资源，以及如何分别构建和验证。
- [agent-sandbox](./agent-sandbox.md): JSError 自动修复沙箱设计。结合 Yukino Codegen 的进程级工作区隔离，给出 Kubernetes Job 的设计示例。仓库中的工作区隔离不能证明集群已部署该流程。

## 协议与方案调研

- [a2ui](./a2ui.md): A2UI 声明式 UI 协议. 消息信封与 Catalog 契约、数据绑定与事件回传语义、basic/MCP/VegaChart 三份官方 catalog、多语言 SDK 与渲染器能力面、A2A 集成, 以及仓库内示例链路.
- [mcp-app](./mcp-app.md): MCP Apps 扩展. 工具与 UI 资源的声明契约、宿主与 iframe 的通信与安全模型、以真实工具为例的工程实践与降级路径, 以及与 A2UI 的对比.

## Coding Agent 调研

- [claude-code](./claude-code.md): 第三方 Claude Code 兼容实现的源码解析。Bun 代码分割构建、流式 Agent 循环与工具并发调度、核心白名单加延迟发现的工具系统, 以及把异构模型协议收敛到 Anthropic 内部格式的流适配器模式.
- [pi](./pi.md): Pi Agent Harness. 极简内核与扩展机制的边界、entry 树会话模型、TypeScript SDK 的进程内嵌入、durable 运行时的持久化不变量与执行环境抽象、pi-env 的远程执行协议、chord 应用组合运行时与遥测落库、codemode 的沙箱化脚本执行、统一 provider 面与容器化、五种接口形态与 TUI 渲染工程.

## AI 框架与平台调研

- [langchain](./langchain.md): LangChain.js 1.x. monorepo 包布局、langchain-core 的 Runnable 与消息/工具抽象、provider 集成模式、createAgent 与中间件体系, 以及构建、测试与发布设施.
- [langgraph](./langgraph.md): LangGraph.js. 从 monorepo 包分层讲到 StateGraph 到 Pregel 的超步执行循环、channels 与 reducers 的状态更新语义、节点间状态与上下文传递、上下文压缩与 Store 长期记忆、checkpointer 持久化与恢复、interrupt/resume 人机协同、流式输出模式与 SDK/前端集成.

## 项目

三个项目专栏, 均以对应仓库源码为唯一事实依据:

- [yukino](./yukino/index.md): 终端 Coding Agent Yukino Code (`@yukino.js/yukino`) 的引擎源码解析, 共 29 个页面 (含落地页). 覆盖 ReAct 主循环与事件流、LLM 三协议接入、工具调用与 MCP、system prompt 与上下文压缩、权限/沙箱/Hook、AGENTS.md 与三层记忆、Skill 与 Slash Command、Subagent/Agent Team/Workflow/Worktree/Goal 多代理协作、TUI/Print/RPC/Remote/A2A/ACP 宿主形态, 以及异步 SQLite 会话记录、任务跟踪与代码评审.
- [yukino-dev-agent](./yukino-dev-agent/index.md): TanStack Start + Nitro + AI SDK 全栈 AI 应用, 文档栏目共 4 篇 (含落地页). OnCall 值班助手与 DevFlow 工程副驾双产品面: Milvus 混合检索 RAG、ReAct 与 Plan-Execute-Replan 编排、A2UI 交互界面、MCP 工具体系、Langfuse/Prometheus 可观测性.
- [yukino-ecomm-agent](./yukino-ecomm-agent/index.md): 电商客服 Agent (Yukino Ecomm), 共 9 个页面 (含落地页). Hono + LangGraph 服务端与 Lit 控制台的总体组织、会话上下文分层、LLM 接入与表设计、MCP 工具、RAG 检索、[图编排与路由](./yukino-ecomm-agent/workflow.md)、[HTTP API 与操作校验](./yukino-ecomm-agent/api.md)、[可观测性与数据飞轮](./yukino-ecomm-agent/observable.md).

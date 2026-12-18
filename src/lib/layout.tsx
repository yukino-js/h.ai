import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import { githubUrl, publicPath, siteName } from "./site";

export const layoutOptions = {
  nav: {
    title: (
      <>
        <img
          src={publicPath("/h-mark.svg")}
          width={24}
          height={24}
          alt=""
          className="dark:hidden"
        />
        <img
          src={publicPath("/h-icon.svg")}
          width={24}
          height={24}
          alt=""
          className="hidden dark:block"
        />
        {siteName}
      </>
    ),
    url: "/",
  },
  githubUrl,
} satisfies BaseLayoutProps;

export const sections = [
  {
    text: "前端",
    url: "/fe/",
    description:
      "TanStack 专题、资源调度与缓存，以及 Yukino 前端和 Agent 源码解析。",
  },
  {
    text: "后端",
    url: "/be/",
    description: "存储与中间件、可观测性，以及 Yukino Go 组件、应用与库。",
  },
  {
    text: "工作文档",
    url: "/docs/",
    description:
      "工作实践复盘、AI 协议与框架调研，以及 Yukino Agent 项目专栏。",
  },
] as const;

export const siteName = "技术学习笔记";
export const siteDescription =
  "技术知识整理、实习与工作期间的技术笔记、项目源码解析";
export const siteLanguage = "zh-CN";
export const siteLocale = "zh_CN";
export const siteOrigin = "https://yukino-js.github.io";
export const siteBase = "/h.ai/";
export const githubUrl = "https://github.com/yukino-js/h.ai";

export function publicPath(path: string) {
  return `${siteBase}${path.replace(/^\//, "")}`;
}

export function canonicalUrl(path: string) {
  return new URL(publicPath(path), siteOrigin).href;
}

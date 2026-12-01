import { llms } from "fumadocs-core/source";
import { canonicalUrl, siteBase } from "./site";
import { source } from "./source";

const markdown = llms(source, {
  section: () => false,
  renderUrl: (node) => canonicalUrl(node.url),
  renderPage: async (page) =>
    `# ${page.data.title} (${canonicalUrl(`${page.url}/`)})\n\n${await page.data.getText("processed")}`,
});

export async function staticPaths() {
  return {
    pages: ["/", ...source.getPages().map((page) => `${page.url}/`)],
    files: ["/search.json", ...(await markdown.files())],
  };
}

export async function serveMarkdown(request: Request) {
  const path = new URL(request.url).pathname
    .slice(siteBase.length - 1)
    .replace(/\/$/, "");
  return (await markdown.serve(path)) ?? new Response(null, { status: 404 });
}

import { createFileRoute, notFound } from "@tanstack/react-router";
import { findParent } from "fumadocs-core/page-tree";
import { Card, Cards } from "fumadocs-ui/components/card";
import { DocsLayout } from "fumadocs-ui/layouts/docs";
import {
  DocsBody,
  DocsDescription,
  DocsPage,
  DocsTitle,
  EditOnGitHub,
  MarkdownCopyButton,
  PageLastUpdate,
  ViewOptionsPopover,
} from "fumadocs-ui/layouts/docs/page";
import mdxComponents from "fumadocs-ui/mdx";
import { use } from "react";
import { Mermaid } from "../components/mermaid";
import { layoutOptions } from "../lib/layout";
import { canonicalUrl, githubUrl, siteName } from "../lib/site";
import { source } from "../lib/source";

export const Route = createFileRoute("/$")({
  loader: async ({ params }) => {
    const page = source.getPage(params._splat?.split("/").filter(Boolean));
    if (!page) throw notFound();
    await page.data.load();
    return {
      slugs: page.slugs,
      title: page.data.title,
      description: page.data.description,
      url: page.url,
    };
  },
  head: ({ loaderData }) => {
    if (!loaderData) return {};
    const title = `${loaderData.title} | ${siteName}`;
    const url = canonicalUrl(`${loaderData.url}/`);
    return {
      meta: [
        { title },
        { name: "description", content: loaderData.description },
        { property: "og:title", content: title },
        { property: "og:url", content: url },
        { property: "og:description", content: loaderData.description },
      ],
      links: [{ rel: "canonical", href: url }],
    };
  },
  component: DocumentPage,
});

function DocumentPage() {
  const { slugs } = Route.useLoaderData();
  const page = source.getPage(slugs);
  if (!page) throw notFound();

  const tree = source.getPageTree();
  const { title, description } = page.data;
  const { body: Body, toc, lastModified } = use(page.data.load());
  const isIndex =
    page.path.endsWith("/index.md") || page.path.endsWith("/index.mdx");
  const children = isIndex
    ? findParent(tree, page.url)?.children.flatMap((node) => {
        if (node.type === "folder" && node.index) return [node.index];
        if (node.type === "page" && node.url !== page.url) return [node];
        return [];
      })
    : undefined;
  const markdownUrl = `${page.url}.md`;
  const fileUrl = `main/docs/${encodeURI(page.path)}`;
  const MarkdownLink: typeof mdxComponents.a = ({ href, ...props }) => (
    <mdxComponents.a {...props} href={href && source.resolveHref(href, page)} />
  );

  return (
    <DocsLayout {...layoutOptions} tree={tree} tabMode="top">
      <DocsPage toc={toc}>
        <DocsTitle>{title}</DocsTitle>
        <DocsDescription>{description}</DocsDescription>
        <div className="-mt-4 flex flex-wrap items-center gap-2 border-b pb-5">
          <MarkdownCopyButton markdownUrl={markdownUrl} />
          <ViewOptionsPopover
            markdownUrl={markdownUrl}
            githubUrl={`${githubUrl}/blob/${fileUrl}`}
          />
        </div>
        <DocsBody>
          <Body components={{ ...mdxComponents, a: MarkdownLink, Mermaid }} />
          {children && children.length > 0 && (
            <Cards className="mt-8">
              {children.map((child) => (
                <Card
                  key={child.url}
                  href={child.url}
                  title={child.name}
                  description={child.description}
                />
              ))}
            </Cards>
          )}
        </DocsBody>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <EditOnGitHub href={`${githubUrl}/edit/${fileUrl}`} />
          {lastModified && <PageLastUpdate date={lastModified} />}
        </div>
      </DocsPage>
    </DocsLayout>
  );
}

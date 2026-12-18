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
import { slug } from "github-slugger";
import { use } from "react";
import { layoutOptions } from "../lib/layout";
import {
  canonicalPageUrl,
  githubUrl,
  markdownPath,
  siteName,
} from "../lib/site";
import { type DocPage, source } from "../lib/source";
import { Mermaid } from "./mermaid";

export function pageHead(page: {
  title: string;
  description?: string;
  url: string;
}) {
  const title = page.url === "/" ? siteName : `${page.title} | ${siteName}`;
  const url = canonicalPageUrl(page.url);
  return {
    meta: [
      { title },
      { property: "og:title", content: title },
      { property: "og:url", content: url },
      ...(page.description
        ? [
            { name: "description", content: page.description },
            { property: "og:description", content: page.description },
          ]
        : []),
    ],
    links: [{ rel: "canonical", href: url }],
  };
}

export function DocumentPage({ page }: { page: DocPage }) {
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
  const markdownUrl = markdownPath(page.url);
  const fileUrl = `main/docs/${encodeURI(page.path)}`;
  const MarkdownLink: typeof mdxComponents.a = ({ href, ...props }) => (
    <mdxComponents.a {...props} href={href && source.resolveHref(href, page)} />
  );

  return (
    <DocsLayout {...layoutOptions} tree={tree} tabMode="top">
      <DocsPage toc={toc}>
        <DocsTitle id={slug(title)}>{title}</DocsTitle>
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
                  id={slug(String(child.name))}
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

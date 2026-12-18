import { createFileRoute, Link } from "@tanstack/react-router";
import { HomeLayout } from "fumadocs-ui/layouts/home";
import { ArrowUpRight } from "lucide-react";
import { layoutOptions, sections } from "../lib/layout";
import {
  canonicalUrl,
  githubUrl,
  siteDescription,
  siteName,
} from "../lib/site";

export const Route = createFileRoute("/")({
  component: Home,
  head: () => ({
    meta: [
      { title: siteName },
      { name: "description", content: siteDescription },
      { property: "og:title", content: siteName },
      { property: "og:url", content: canonicalUrl("/") },
      { property: "og:description", content: siteDescription },
    ],
    links: [{ rel: "canonical", href: canonicalUrl("/") }],
  }),
});

function Home() {
  return (
    <HomeLayout
      {...layoutOptions}
      links={sections.map(({ text, url }) => ({ text, url }))}
    >
      <main className="home-index mx-auto grid w-full max-w-6xl gap-12 px-6 py-16 md:grid-cols-[1.15fr_1fr] md:items-center md:gap-16 md:px-10 md:py-28">
        <section className="max-w-lg">
          <h1 className="text-4xl leading-tight font-bold tracking-tight sm:text-5xl lg:text-6xl">
            写给工程师的
            <br className="hidden sm:block" />
            技术学习笔记
          </h1>
          <p className="mt-5 max-w-sm text-base leading-relaxed text-fd-muted-foreground">
            {siteDescription}。
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Link
              to="/$/"
              params={{ _splat: "fe" }}
              className="rounded-lg bg-fd-primary px-4 py-2.5 text-sm font-semibold text-fd-primary-foreground"
            >
              开始阅读
            </Link>
            <a
              href={githubUrl}
              className="rounded-lg border border-fd-border px-4 py-2.5 text-sm font-semibold hover:bg-fd-accent"
            >
              GitHub
            </a>
          </div>
        </section>
        <nav
          aria-label="文档栏目"
          className="border-y border-fd-border md:border-y-0 md:border-s md:ps-8"
        >
          {sections.map(({ text, url, description }) => (
            <Link
              key={url}
              to="/$/"
              params={{ _splat: url.slice(1, -1) }}
              className="group flex items-start gap-4 border-b border-fd-border py-5 last:border-b-0"
            >
              <div className="flex-1">
                <h2 className="text-xl font-semibold group-hover:text-fd-primary">
                  {text}
                </h2>
                <p className="mt-1.5 text-sm leading-relaxed text-fd-muted-foreground">
                  {description}
                </p>
              </div>
              <ArrowUpRight
                aria-hidden="true"
                className="mt-1 size-4 text-fd-muted-foreground group-hover:text-fd-primary"
              />
            </Link>
          ))}
        </nav>
      </main>
    </HomeLayout>
  );
}

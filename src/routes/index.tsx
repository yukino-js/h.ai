import { createFileRoute } from "@tanstack/react-router";
import { HomeLayout } from "fumadocs-ui/layouts/home";
import { Cards, Card } from "fumadocs-ui/components/card";
import { DocsTitle, DocsDescription } from "fumadocs-ui/layouts/docs/page";
import { layoutOptions, sections } from "../lib/layout";
import { canonicalUrl, siteDescription, siteName } from "../lib/site";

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
      <section className="mx-auto w-full max-w-5xl px-6 py-16">
        <DocsTitle>{siteName}</DocsTitle>
        <DocsDescription>{siteDescription}</DocsDescription>
        <Cards className="md:grid-cols-2 lg:grid-cols-4">
          {sections.map(({ text, url, description, icon: Icon }) => (
            <Card
              key={url}
              title={text}
              href={url}
              description={description}
              icon={<Icon />}
            />
          ))}
        </Cards>
      </section>
    </HomeLayout>
  );
}

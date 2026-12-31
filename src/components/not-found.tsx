import { HomeLayout } from "fumadocs-ui/layouts/home";
import { DocsTitle, DocsBody } from "fumadocs-ui/layouts/docs/page";
import { Link } from "@tanstack/react-router";
import { layoutOptions } from "../lib/layout";

export function NotFound() {
  return (
    <HomeLayout {...layoutOptions}>
      <section className="m-auto text-center">
        <DocsTitle>页面不存在</DocsTitle>
        <DocsBody>
          <Link to="/">返回首页</Link>
        </DocsBody>
      </section>
    </HomeLayout>
  );
}

import { createFileRoute } from "@tanstack/react-router";
import { NotFound } from "../components/not-found";

export const Route = createFileRoute("/404")({
  component: NotFound,
  head: () => ({
    meta: [{ title: "页面不存在" }, { name: "robots", content: "noindex" }],
  }),
});

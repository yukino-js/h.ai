import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { fumadocsMdx } from "fumadocs-mdx/vite";
import { defineConfig, runnerImport } from "vite";
import { siteBase, siteOrigin } from "./src/lib/site.ts";

export default defineConfig(async ({ command }) => {
  const { pages, files } =
    command === "build"
      ? await (
          await runnerImport<typeof import("./src/lib/llms.server")>(
            "./src/lib/llms.server.ts",
            { plugins: [fumadocsMdx()] },
          )
        ).module.staticPaths()
      : { pages: [], files: [] };

  return {
    base: siteBase,
    server: { port: 3000 },
    preview: { host: "127.0.0.1", port: 4173 },
    resolve: {
      noExternal: ["fumadocs-core", "fumadocs-ui", "@fumadocs/base-ui"],
    },
    plugins: [
      fumadocsMdx(),
      tailwindcss(),
      tanstackStart({
        pages: [
          ...pages.map((path) => ({ path })),
          ...files.map((path) => ({ path, sitemap: { exclude: true } })),
          {
            path: "/404",
            prerender: { outputPath: "/404.html" },
            sitemap: { exclude: true },
          },
        ],
        prerender: {
          enabled: true,
          autoStaticPathsDiscovery: false,
          crawlLinks: false,
          failOnError: true,
          concurrency: 8,
        },
        sitemap: { host: `${siteOrigin}${siteBase}` },
      }),
      react(),
    ],
  };
});

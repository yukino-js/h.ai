import { loader } from "fumadocs-core/source";
import { pageSchema } from "fumadocs-core/source/schema";
import { defineDocs } from "fumadocs-mdx/macro";
import { z } from "zod";

const docs = defineDocs({
  dir: "docs",
  docs: {
    async: true,
    lastModified: true,
    postprocess: { includeProcessedMarkdown: true },
    schema: pageSchema.extend({
      local_path: z.string().optional(),
      local_commit: z.string().optional(),
    }),
  },
});

export const source = loader({ baseUrl: "/", source: docs.toFumadocsSource() });

export type DocPage = typeof source.$inferPage;

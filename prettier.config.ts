import type { Config } from "prettier";
import type { PluginOptions } from "prettier-plugin-tailwindcss";

export default {
  tailwindStylesheet: "./src/styles/app.css",
  plugins: ["prettier-plugin-tailwindcss"],
} satisfies Config & PluginOptions;

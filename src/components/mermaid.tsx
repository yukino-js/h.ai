import { useTheme } from "next-themes";
import { useEffect, useId, useState } from "react";

export function Mermaid({ chart }: { chart: string }) {
  const id = `mermaid-${useId().replace(/[^\w-]/g, "")}`;
  const { resolvedTheme } = useTheme();
  const [svg, setSvg] = useState<string>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let disposed = false;

    async function render() {
      const { default: mermaid } = await import("mermaid");
      if (disposed) return;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        theme: resolvedTheme === "dark" ? "dark" : "default",
        layout: "dagre",
        look: "classic",
      });
      const { svg } = await mermaid.render(id, chart);
      if (!disposed) {
        setSvg(svg);
        setFailed(false);
      }
    }

    void render().catch(() => {
      if (!disposed) setFailed(true);
    });
    return () => {
      disposed = true;
    };
  }, [chart, id, resolvedTheme]);

  if (failed) {
    return (
      <details className="my-6 rounded-lg border p-3">
        <summary>查看 Mermaid 源码</summary>
        <pre className="overflow-x-auto">{chart}</pre>
      </details>
    );
  }

  return (
    <figure
      className="mermaid-diagram not-prose my-6 overflow-x-auto rounded-xl border bg-fd-card p-4"
      aria-busy={!svg}
      dangerouslySetInnerHTML={svg ? { __html: svg } : undefined}
    />
  );
}

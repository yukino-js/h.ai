import { ImageZoom } from "fumadocs-ui/components/image-zoom";
import { CodeBlock, Pre } from "fumadocs-ui/components/codeblock";
import { useTheme } from "next-themes";
import { useEffect, useId, useRef, useState } from "react";

export function Mermaid({ chart }: { chart: string }) {
  const id = `mermaid-${useId().replace(/[^\w-]/g, "")}`;
  const { resolvedTheme } = useTheme();
  const figure = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  const [svg, setSvg] = useState<string>();
  useEffect(() => {
    const element = figure.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "400px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || !resolvedTheme) return;
    let disposed = false;

    async function render() {
      const { default: mermaid } = await import("mermaid");
      if (disposed) return;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        suppressErrorRendering: true,
        theme: resolvedTheme === "dark" ? "dark" : "default",
      });
      const result = await mermaid.render(id, chart);
      if (!disposed) setSvg(result.svg);
    }

    void render().catch(() => {
      if (!disposed) setSvg(undefined);
    });
    return () => {
      disposed = true;
    };
  }, [visible, chart, id, resolvedTheme]);

  return (
    <figure ref={figure} className="not-prose my-6">
      {svg ? (
        <ImageZoom>
          <span
            className="block cursor-zoom-in [&_svg]:mx-auto"
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        </ImageZoom>
      ) : (
        <details>
          <summary>查看 Mermaid 源码</summary>
          <CodeBlock>
            <Pre>
              <code>{chart}</code>
            </Pre>
          </CodeBlock>
        </details>
      )}
    </figure>
  );
}

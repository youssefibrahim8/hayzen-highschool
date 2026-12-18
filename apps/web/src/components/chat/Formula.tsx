import katex from "katex";
import "katex/dist/katex.min.css";
import "katex/contrib/mhchem";
import { useLayoutEffect, useRef } from "react";

export default function Formula({ text, display }: { text: string; display: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const node = ref.current!;
    try {
      if (text.length > 4000) throw new Error();
      katex.render(text, node, {
        displayMode: display,
        trust: false,
        maxExpand: 500,
        maxSize: 12,
        throwOnError: true,
      });
    } catch {
      node.textContent = text;
    }
  }, [text, display]);
  return (
    <span dir="ltr" ref={ref} className={display ? "block max-w-full overflow-x-auto py-1" : ""} />
  );
}

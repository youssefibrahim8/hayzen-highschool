import { useMemo, useState } from "react";
import hljs from "highlight.js/lib/core";
import python from "highlight.js/lib/languages/python";
import javascript from "highlight.js/lib/languages/javascript";
import java from "highlight.js/lib/languages/java";
import cpp from "highlight.js/lib/languages/cpp";
import "highlight.js/styles/github-dark.css";

for (const [name, lang] of Object.entries({ python, javascript, java, cpp }))
  hljs.registerLanguage(name, lang);

export default function Code({ lang, code }: { lang: string; code: string }) {
  const [source, setSource] = useState(code);
  const [editing, setEditing] = useState(false);
  const [output, setOutput] = useState("");
  const html = useMemo(
    () =>
      source.length <= 12000 && hljs.getLanguage(lang)
        ? hljs.highlight(source, { language: lang }).value
        : null,
    [lang, source],
  );
  const run = async () => {
    try {
      const { practice } = await import("@hayzen/core/practice");
      const result = practice(source).execute();
      setOutput(
        (result.output || "No output") +
          (result.trace.length ? "\n\nVariable trace\n" + result.trace.join("\n") : ""),
      );
    } catch (err) {
      setOutput(err instanceof Error ? err.message : "Cannot run that example.");
    }
  };
  return (
    <>
      {editing ? (
        <textarea
          aria-label="Python source"
          className="w-full bg-background p-3 font-mono text-sm"
          rows={Math.min(20, source.split("\n").length + 2)}
          value={source}
          onChange={(e) => {
            setSource(e.target.value);
            setOutput("");
          }}
        />
      ) : html ? (
        <pre
          className="hljs m-0! overflow-x-auto p-3!"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : (
        <pre>{source}</pre>
      )}
      {["py", "python", "python3"].includes(lang) && (
        <div className="space-y-2 px-3 py-2 text-xs">
          <div className="flex items-center gap-3">
            <button className="font-medium text-brand-ink" onClick={run}>
              Run locally
            </button>
            <button onClick={() => setEditing(!editing)}>{editing ? "Preview" : "Edit"}</button>
            <span className="text-fg-muted">Python subset · no imports or file access</span>
          </div>
          {output && (
            <pre aria-live="polite" className="max-h-60 overflow-auto">
              {output}
            </pre>
          )}
        </div>
      )}
    </>
  );
}

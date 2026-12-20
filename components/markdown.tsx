"use client";

import { createContext, memo, use, useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

const THEMES = { light: "github-light", dark: "github-dark" } as const;

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label="Copy code"
      className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground"
      onClick={() => navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [html, setHtml] = useState("");
  useEffect(() => {
    let live = true;
    import("shiki")
      .then(({ codeToHtml }) => codeToHtml(code, { lang, themes: THEMES }).catch(() => codeToHtml(code, { lang: "text", themes: THEMES })))
      .then((h) => live && setHtml(h), () => {});
    return () => { live = false; };
  }, [code, lang]);
  return (
    <div className="not-prose my-3 overflow-hidden rounded-lg border bg-muted/40 text-sm">
      <div className="flex items-center justify-between border-b px-3 py-1 text-xs text-muted-foreground">
        <span>{lang}</span>
        <CopyButton text={code} />
      </div>
      {html
        ? <div className="overflow-x-auto p-3" dangerouslySetInnerHTML={{ __html: html }} /> // shiki escapes the code itself
        : <pre className="overflow-x-auto p-3"><code>{code}</code></pre>}
    </div>
  );
}

// A picture from a website is never loaded by itself (see next.config.ts). This opens it when the user chooses to.
// Inside a link only its description is shown, so that the link itself works.
const InLink = createContext(false);
function WebPicture({ src, alt }: { src?: unknown; alt?: string }) {
  const url = typeof src === "string" && /^https?:/.test(src) ? src : "";
  if (use(InLink)) return alt || "Open link";
  if (!url) return alt;
  return (
    <button type="button" title={url} className="underline" onClick={() => window.open(url, "_blank", "noreferrer")}>
      Open picture{alt && `: ${alt}`} ({URL.parse(url)?.host ?? "website"})
    </button>
  );
}

export const Markdown = memo(function Markdown({ children }: { children: string }) {
  return (
    <div className="prose prose-neutral max-w-none break-words dark:prose-invert prose-code:before:content-none prose-code:after:content-none">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre: ({ children }) => <>{children}</>,
          code: ({ className, children }) => {
            const lang = /language-([\w+-]+)/.exec(className ?? "")?.[1];
            const text = String(children);
            return lang || text.includes("\n")
              ? <CodeBlock code={text.replace(/\n$/, "")} lang={lang ?? "text"} />
              : <code className="rounded bg-muted px-1 py-0.5 text-[0.9em] font-normal">{children}</code>;
          },
          a: ({ node: _node, children, ...props }) => <a {...props} target="_blank" rel="noreferrer"><InLink value>{children}</InLink></a>,
          img: ({ src, alt }) => <WebPicture src={src} alt={alt} />,
          table: ({ node: _node, ...props }) => <div className="overflow-x-auto"><table {...props} /></div>,
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
});

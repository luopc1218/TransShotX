import React, { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { invoke } from "@tauri-apps/api/core";
import { Check, Copy } from "lucide-react";

interface Props {
  content: string;
  className?: string;
}

const CodeBlock: React.FC<{ className?: string; children?: React.ReactNode }> = ({
  className,
  children,
}) => {
  const [copied, setCopied] = useState(false);
  const raw = String(children ?? "").replace(/\n$/, "");
  const lang = className?.replace(/^language-/, "") || "";

  const handleCopy = () => {
    void invoke("copy_text_to_clipboard", { text: raw }).catch(() => {
      navigator.clipboard?.writeText(raw).catch(() => {});
    });
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="group relative my-2 rounded-lg bg-slate-100 dark:bg-slate-950/85 border border-slate-200 dark:border-slate-800 overflow-hidden">
      <div className="flex items-center justify-between px-2.5 py-1 border-b border-slate-200/80 dark:border-slate-800/80 bg-slate-200/40 dark:bg-slate-900/60 text-[10px] text-slate-500 dark:text-slate-400">
        <span className="font-mono uppercase tracking-wider">{lang || "code"}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-slate-300/60 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer transition"
        >
          {copied ? (
            <Check className="w-3 h-3 text-emerald-500" />
          ) : (
            <Copy className="w-3 h-3" />
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-2.5 font-mono text-xs text-slate-800 dark:text-slate-200 leading-relaxed">
        <code>{raw}</code>
      </pre>
    </div>
  );
};

export const SimpleMarkdown: React.FC<Props> = ({ content, className = "" }) => {
  return (
    <div className={`select-text text-[13px] leading-relaxed text-slate-800 dark:text-slate-100 break-words ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => (
            <h1 className="mt-2.5 mb-1 text-[15px] font-bold text-slate-900 dark:text-white">
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2 className="mt-2.5 mb-1 text-sm font-semibold text-slate-900 dark:text-white">
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 className="mt-2.5 mb-1 text-xs font-semibold uppercase tracking-wider text-blue-600 dark:text-cyan-400 flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-blue-500 dark:bg-cyan-400 inline-block shrink-0" />
              <span>{children}</span>
            </h3>
          ),
          p: ({ children }) => (
            <p className="my-1.5 whitespace-pre-wrap break-words">{children}</p>
          ),
          strong: ({ children }) => (
            <strong className="font-semibold text-slate-900 dark:text-white">{children}</strong>
          ),
          em: ({ children }) => (
            <em className="italic text-slate-600 dark:text-slate-300">{children}</em>
          ),
          del: ({ children }) => (
            <del className="line-through text-slate-400 dark:text-slate-500">{children}</del>
          ),
          ul: ({ children }) => (
            <ul className="my-1.5 pl-4 space-y-1 list-disc marker:text-blue-500 dark:marker:text-cyan-400">
              {children}
            </ul>
          ),
          ol: ({ children }) => (
            <ol className="my-1.5 pl-4 space-y-1 list-decimal marker:text-blue-500 dark:marker:text-cyan-400">
              {children}
            </ol>
          ),
          li: ({ children }) => (
            <li className="text-[13px] leading-relaxed text-slate-700 dark:text-slate-200">
              {children}
            </li>
          ),
          blockquote: ({ children }) => (
            <blockquote className="my-2 pl-3 border-l-2 border-blue-400/70 dark:border-cyan-500/60 text-slate-600 dark:text-slate-300 italic">
              {children}
            </blockquote>
          ),
          hr: () => <hr className="my-2.5 border-slate-200 dark:border-slate-800" />,
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className="text-blue-600 dark:text-cyan-400 underline underline-offset-2 hover:brightness-110"
            >
              {children}
            </a>
          ),
          table: ({ children }) => (
            <div className="my-2 overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
              <table className="w-full text-left border-collapse text-xs">{children}</table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="bg-slate-100/90 dark:bg-slate-900/90 text-slate-700 dark:text-slate-200">
              {children}
            </thead>
          ),
          th: ({ children }) => (
            <th className="px-2.5 py-1.5 font-semibold border-b border-slate-200 dark:border-slate-800">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="px-2.5 py-1.5 border-b border-slate-200/70 dark:border-slate-800/70 text-slate-700 dark:text-slate-200">
              {children}
            </td>
          ),
          pre: ({ children }) => <>{children}</>,
          code: ({ className: codeClass, children }) => {
            const isBlock = Boolean(codeClass) || String(children ?? "").includes("\n");
            if (isBlock) {
              return <CodeBlock className={codeClass}>{children}</CodeBlock>;
            }
            return (
              <code className="rounded bg-slate-200/80 dark:bg-slate-800/90 px-1.5 py-0.5 font-mono text-[0.85em] text-blue-700 dark:text-cyan-300 border border-slate-300/70 dark:border-slate-700/60">
                {children}
              </code>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
};

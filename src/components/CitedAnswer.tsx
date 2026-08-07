import { useMemo, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import { Quote } from "lucide-react";

export type Citation = { page: number; quote: string };
export type Source = { page: number; text: string };

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/** Locate a quote inside its page's retrieved text and return surrounding context. */
function locate(quote: string, sources: Source[], page: number) {
  const q = norm(quote);
  const candidates = sources.filter((s) => s.page === page);
  for (const src of candidates) {
    const text = norm(src.text);
    const idx = text.toLowerCase().indexOf(q.toLowerCase());
    if (idx !== -1) {
      const start = Math.max(0, idx - 120);
      const end = Math.min(text.length, idx + q.length + 120);
      return {
        before: (start > 0 ? "… " : "") + text.slice(start, idx),
        match: text.slice(idx, idx + q.length),
        after: text.slice(idx + q.length, end) + (end < text.length ? " …" : ""),
        verified: true,
      };
    }
  }
  return { before: "", match: q, after: "", verified: false };
}

const CITE_RE = /\(pages?\s*\d+(?:\s*(?:,|and|&|-|–)\s*\d+)*\)/gi;

function withCitations(
  node: ReactNode,
  onSelect: (page: number) => void,
  active: number | null,
  key = 0,
): ReactNode {
  if (typeof node === "string") {
    const parts: ReactNode[] = [];
    let last = 0;
    let m: RegExpExecArray | null;
    CITE_RE.lastIndex = 0;
    while ((m = CITE_RE.exec(node))) {
      if (m.index > last) parts.push(node.slice(last, m.index));
      const pages = (m[0].match(/\d+/g) ?? []).map(Number);
      parts.push(
        <span key={`${key}-${m.index}`} className="mx-0.5 inline-flex gap-1">
          {pages.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => onSelect(p)}
              className={`rounded-full border px-2 py-0.5 align-baseline text-[11px] font-medium leading-none transition-colors ${
                active === p
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-primary/40 bg-primary/10 text-primary hover:bg-primary/20"
              }`}
              aria-label={`Show source snippet from page ${p}`}
            >
              p.{p}
            </button>
          ))}
        </span>,
      );
      last = m.index + m[0].length;
    }
    if (parts.length === 0) return node;
    if (last < node.length) parts.push(node.slice(last));
    return parts;
  }
  if (Array.isArray(node))
    return node.map((child, i) => withCitations(child, onSelect, active, i));
  return node;
}

export function CitedAnswer({
  content,
  citations,
  sources,
}: {
  content: string;
  citations: Citation[];
  sources: Source[];
}) {
  const [active, setActive] = useState<number | null>(null);

  const located = useMemo(
    () => citations.map((c) => ({ ...c, ...locate(c.quote, sources, c.page) })),
    [citations, sources],
  );

  const visible = active === null ? located : located.filter((c) => c.page === active);

  const wrap = (children: ReactNode) =>
    withCitations(children, (p) => setActive((cur) => (cur === p ? null : p)), active);

  return (
    <div className="space-y-3">
      <div className="prose prose-sm max-w-none text-sm text-foreground prose-headings:text-foreground prose-strong:text-foreground">
        <ReactMarkdown
          components={{
            p: ({ children }) => <p>{wrap(children)}</p>,
            li: ({ children }) => <li>{wrap(children)}</li>,
            td: ({ children }) => <td>{wrap(children)}</td>,
          }}
        >
          {content}
        </ReactMarkdown>
      </div>

      {located.length > 0 && (
        <div className="space-y-2 rounded-lg border border-border bg-card/60 p-3">
          <div className="flex items-center justify-between">
            <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <Quote className="h-3.5 w-3.5" />
              {active === null
                ? `Quoted snippets (${located.length})`
                : `Snippets from page ${active}`}
            </p>
            {active !== null && (
              <button
                type="button"
                onClick={() => setActive(null)}
                className="text-xs text-primary hover:underline"
              >
                Show all
              </button>
            )}
          </div>
          {visible.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No quoted snippet was recorded for page {active}.
            </p>
          ) : (
            visible.map((c, i) => (
              <blockquote
                key={`${c.page}-${i}`}
                className="rounded-md border-l-2 border-primary/60 bg-background px-3 py-2 text-xs leading-relaxed text-muted-foreground"
              >
                <span className="mb-1 block text-[11px] font-medium text-primary">
                  Page {c.page}
                  {!c.verified && (
                    <span className="ml-1 text-muted-foreground">
                      (paraphrased — not found verbatim)
                    </span>
                  )}
                </span>
                {c.before}
                <mark className="rounded bg-primary/20 px-0.5 text-foreground">
                  {c.match}
                </mark>
                {c.after}
              </blockquote>
            ))
          )}
        </div>
      )}
    </div>
  );
}

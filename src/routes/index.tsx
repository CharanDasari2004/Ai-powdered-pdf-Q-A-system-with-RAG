import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, FileText, Loader2, Plus, Send, Upload, X } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { chunkPages, cosineSimilarity, extractPdfPages, type Chunk } from "@/lib/pdf";
import { answerQuestion, embedChunks, embedQuery } from "@/lib/rag.functions";
import { exportChatJson, exportChatPdf } from "@/lib/export";
import { CitedAnswer, type Citation, type Source } from "@/components/CitedAnswer";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "PDF Q&A — Ask Questions Across Your Documents" },
      {
        name: "description",
        content:
          "Upload multiple PDFs, pick one, and ask questions in plain English. Answers are grounded in the document with page citations and quoted snippets.",
      },
      {
        property: "og:title",
        content: "PDF Q&A — Ask Questions Across Your Documents",
      },
      {
        property: "og:description",
        content:
          "Upload a library of PDFs and chat with any of them, with page citations and verbatim quoted snippets.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Home,
});

type Indexed = Chunk & { embedding: number[] };
type Message = {
  role: "user" | "assistant";
  content: string;
  citations?: Citation[];
  sources?: Source[];
};
type Doc = {
  id: string;
  name: string;
  pageCount: number;
  chunks: Indexed[];
  messages: Message[];
  status: string | null;
  error?: string;
};

function Home() {
  const runEmbedChunks = useServerFn(embedChunks);
  const runEmbedQuery = useServerFn(embedQuery);
  const runAnswer = useServerFn(answerQuestion);

  const [docs, setDocs] = useState<Doc[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [thinking, setThinking] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const active = useMemo(
    () => docs.find((d) => d.id === activeId) ?? null,
    [docs, activeId],
  );

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [active?.messages, thinking]);

  const patchDoc = useCallback((id: string, patch: Partial<Doc>) => {
    setDocs((all) => all.map((d) => (d.id === id ? { ...d, ...patch } : d)));
  }, []);

  const ingest = useCallback(
    async (file: File) => {
      if (!file.name.toLowerCase().endsWith(".pdf")) {
        toast.error(`${file.name} is not a PDF.`);
        return;
      }
      const id = crypto.randomUUID();
      setDocs((all) => [
        ...all,
        {
          id,
          name: file.name,
          pageCount: 0,
          chunks: [],
          messages: [],
          status: "Reading pages…",
        },
      ]);
      setActiveId((cur) => cur ?? id);

      try {
        const pages = await extractPdfPages(file);
        patchDoc(id, { pageCount: pages.length });

        const chunks = chunkPages(pages).slice(0, 400);
        if (chunks.length === 0) {
          throw new Error(
            "No selectable text found. This PDF may be a scanned image.",
          );
        }

        patchDoc(id, { status: `Embedding ${chunks.length} chunks…` });
        const { embeddings } = await runEmbedChunks({
          data: { chunks: chunks.map((c) => c.text) },
        });

        patchDoc(id, {
          status: null,
          chunks: chunks.map((c, i) => ({ ...c, embedding: embeddings[i] ?? [] })),
        });
        toast.success(`${file.name}: indexed ${chunks.length} chunks.`);
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : "Failed to process this PDF.";
        patchDoc(id, { status: null, error: msg });
        toast.error(`${file.name}: ${msg}`);
      }
    },
    [patchDoc, runEmbedChunks],
  );

  const ingestMany = useCallback(
    async (files: File[]) => {
      for (const file of files) await ingest(file);
    },
    [ingest],
  );

  const ask = useCallback(async () => {
    const question = input.trim();
    const doc = active;
    if (!question || thinking || !doc || doc.chunks.length === 0) return;
    setInput("");
    const history = doc.messages
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.content }));

    const append = (msg: Message) =>
      setDocs((all) =>
        all.map((d) =>
          d.id === doc.id ? { ...d, messages: [...d.messages, msg] } : d,
        ),
      );

    append({ role: "user", content: question });
    setThinking(true);
    try {
      const { embedding } = await runEmbedQuery({ data: { query: question } });
      const queryVec = embedding ?? [];
      const top = doc.chunks
        .map((c) => ({ c, score: cosineSimilarity(queryVec, c.embedding) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 6)
        .map(({ c }) => ({ page: c.page, text: c.text }));

      const { answer, citations } = await runAnswer({
        data: { question, contexts: top, history, docName: doc.name },
      });
      append({
        role: "assistant",
        content: answer,
        citations: citations ?? [],
        sources: top,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Something went wrong.";
      toast.error(msg);
      append({ role: "assistant", content: `⚠️ ${msg}` });
    } finally {
      setThinking(false);
    }
  }, [active, input, runAnswer, runEmbedQuery, thinking]);

  const removeDoc = useCallback((id: string) => {
    setDocs((all) => {
      const next = all.filter((d) => d.id !== id);
      setActiveId((cur) => (cur === id ? (next[0]?.id ?? null) : cur));
      return next;
    });
  }, []);

  const hasDocs = docs.length > 0;
  const activeReady = !!active && active.chunks.length > 0;

  const dropHandlers = {
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      setDragging(true);
    },
    onDragLeave: () => setDragging(false),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setDragging(false);
      const files = Array.from(e.dataTransfer.files ?? []);
      if (files.length) void ingestMany(files);
    },
  };

  return (
    <main className="min-h-screen bg-background text-foreground" {...dropHandlers}>
      <input
        ref={fileRef}
        type="file"
        accept="application/pdf"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length) void ingestMany(files);
          e.target.value = "";
        }}
      />

      <div className="mx-auto flex min-h-screen max-w-6xl gap-6 px-4 py-8">
        {hasDocs && (
          <aside className="hidden w-64 shrink-0 flex-col md:flex">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Library ({docs.length})
              </h2>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => fileRef.current?.click()}
              >
                <Plus className="mr-1 h-3.5 w-3.5" /> Add
              </Button>
            </div>
            <div className="space-y-1.5 overflow-y-auto">
              {docs.map((d) => {
                const isActive = d.id === activeId;
                return (
                  <div
                    key={d.id}
                    className={`group flex items-start gap-2 rounded-lg border p-2.5 transition-colors ${
                      isActive
                        ? "border-primary bg-accent/50"
                        : "border-border hover:bg-accent/30"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setActiveId(d.id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <span className="flex items-center gap-1.5">
                        {d.status ? (
                          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
                        ) : (
                          <FileText
                            className={`h-3.5 w-3.5 shrink-0 ${
                              d.error ? "text-destructive" : "text-primary"
                            }`}
                          />
                        )}
                        <span className="truncate text-sm font-medium">
                          {d.name}
                        </span>
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                        {d.status ??
                          d.error ??
                          `${d.pageCount} pages · ${d.chunks.length} chunks`}
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${d.name}`}
                      onClick={() => removeDoc(d.id)}
                      className="rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </aside>
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="mb-6">
            <h1 className="text-2xl font-semibold tracking-tight">Ask your PDFs</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Upload as many documents as you like, pick one, and ask anything.
              Answers cite pages and quote the exact supporting text.
            </p>
          </header>

          {!hasDocs ? (
            <div
              className={`flex flex-1 flex-col items-center justify-center rounded-xl border-2 border-dashed p-10 text-center transition-colors ${
                dragging ? "border-primary bg-accent/40" : "border-border"
              }`}
            >
              <Upload className="mb-3 h-8 w-8 text-muted-foreground" />
              <p className="text-sm font-medium">Drop PDFs here</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Text-based PDFs only · processed in your browser · multiple files
                supported
              </p>
              <Button className="mt-4" onClick={() => fileRef.current?.click()}>
                Choose files
              </Button>
            </div>
          ) : (
            <>
              <div className="mb-4 flex items-center gap-3 rounded-lg border border-border bg-card p-3">
                <FileText className="h-5 w-5 shrink-0 text-primary" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    {active?.name ?? "No document selected"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {active
                      ? (active.status ??
                        active.error ??
                        `${active.pageCount} pages · ${active.chunks.length} indexed chunks`)
                      : "Pick a document from your library"}
                  </p>
                </div>
                {active && active.messages.length > 0 && (
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        exportChatJson({
                          name: active.name,
                          pageCount: active.pageCount,
                          chunkCount: active.chunks.length,
                          messages: active.messages,
                        })
                      }
                    >
                      <Download className="mr-1 h-3.5 w-3.5" /> JSON
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        void exportChatPdf({
                          name: active.name,
                          pageCount: active.pageCount,
                          chunkCount: active.chunks.length,
                          messages: active.messages,
                        })
                      }
                    >
                      <Download className="mr-1 h-3.5 w-3.5" /> PDF
                    </Button>
                  </div>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  className="md:hidden"
                  onClick={() => fileRef.current?.click()}
                >
                  <Plus className="mr-1 h-3.5 w-3.5" /> Add
                </Button>
              </div>

              {docs.length > 1 && (
                <div className="mb-4 flex gap-2 overflow-x-auto pb-1 md:hidden">
                  {docs.map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => setActiveId(d.id)}
                      className={`shrink-0 rounded-full border px-3 py-1 text-xs transition-colors ${
                        d.id === activeId
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border text-muted-foreground"
                      }`}
                    >
                      {d.name.replace(/\.pdf$/i, "")}
                    </button>
                  ))}
                </div>
              )}

              <div className="flex-1 space-y-4 overflow-y-auto pb-4">
                {active && active.messages.length === 0 && (
                  <p className="py-10 text-center text-sm text-muted-foreground">
                    {activeReady
                      ? "Ask something like “What is this document about?”"
                      : (active.status ?? active.error ?? "Preparing document…")}
                  </p>
                )}
                {active?.messages.map((m, i) =>
                  m.role === "user" ? (
                    <div key={i} className="flex justify-end">
                      <div className="max-w-[85%] rounded-2xl bg-primary px-4 py-2 text-sm text-primary-foreground">
                        {m.content}
                      </div>
                    </div>
                  ) : (
                    <CitedAnswer
                      key={i}
                      content={m.content}
                      citations={m.citations ?? []}
                      sources={m.sources ?? []}
                    />
                  ),
                )}
                {thinking && (
                  <p className="animate-pulse text-sm text-muted-foreground">
                    Searching {active?.name}…
                  </p>
                )}
                <div ref={bottomRef} />
              </div>

              <div className="sticky bottom-0 flex items-end gap-2 border-t border-border bg-background pt-3">
                <Textarea
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void ask();
                    }
                  }}
                  placeholder={
                    activeReady
                      ? `Ask a question about ${active?.name}…`
                      : "Waiting for a ready document…"
                  }
                  rows={2}
                  disabled={!activeReady}
                  className="resize-none"
                />
                <Button
                  size="icon"
                  aria-label="Send question"
                  disabled={thinking || !input.trim() || !activeReady}
                  onClick={() => void ask()}
                >
                  {thinking ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    </main>
  );
}

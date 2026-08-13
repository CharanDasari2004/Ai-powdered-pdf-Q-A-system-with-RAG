import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, FileText, Loader2, Plus, Send, Sparkle, Upload, X } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  chunkPages,
  cosineSimilarity,
  extractPdfPages,
  renderPdfPageImages,
  type Chunk,
} from "@/lib/pdf";
import { answerQuestion, embedChunks, embedQuery, ocrPages } from "@/lib/rag.functions";
import { exportChatJson, exportChatPdf } from "@/lib/export";
import { CitedAnswer, type Citation, type Source } from "@/components/CitedAnswer";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "AI Powered PDF Question Answering System" },
      {
        name: "description",
        content:
          "Upload multiple PDFs, pick one, and ask questions in plain English. Answers are grounded in the document with page citations and quoted snippets.",
      },
      {
        property: "og:title",
        content: "AI Powered PDF Question Answering System",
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
  const runOcr = useServerFn(ocrPages);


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

        // Pages with no usable text layer (scanned images) get OCR'd with AI vision.
        const needsOcr = pages
          .map((t, i) => ({ page: i + 1, len: t.replace(/\s/g, "").length }))
          .filter((p) => p.len < 60)
          .map((p) => p.page)
          .slice(0, 30);

        if (needsOcr.length > 0) {
          patchDoc(id, {
            status: `Scanning ${needsOcr.length} image page${needsOcr.length > 1 ? "s" : ""} with OCR…`,
          });
          for (let i = 0; i < needsOcr.length; i += 2) {
            const batch = needsOcr.slice(i, i + 2);
            const images = await renderPdfPageImages(file, batch);
            if (images.length === 0) continue;
            const { pages: ocred } = await runOcr({ data: { images } });
            for (const r of ocred) {
              if (r.text.length > 20) pages[r.page - 1] = r.text;
            }
            patchDoc(id, {
              status: `OCR ${Math.min(i + 2, needsOcr.length)}/${needsOcr.length} pages…`,
            });
          }
        }

        const chunks = chunkPages(pages).slice(0, 400);
        if (chunks.length === 0) {
          throw new Error("No readable text could be extracted from this PDF.");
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
    [patchDoc, runEmbedChunks, runOcr],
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
    <main className="aurora-bg min-h-screen text-foreground" {...dropHandlers}>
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

      <div className="mx-auto flex min-h-screen max-w-7xl flex-col px-4 py-6 md:px-8">
        {/* Top bar */}
        <header className="glass-panel mb-6 flex flex-wrap items-center gap-4 rounded-2xl px-5 py-4">
          <div className="flex items-center gap-3">
            <span className="grid h-11 w-11 place-items-center rounded-xl bg-linear-to-br from-aurora-1 via-aurora-3 to-aurora-2 text-background shadow-lg">
              <Sparkle className="h-5 w-5" strokeWidth={2.5} />
            </span>
            <div>
              <h1 className="font-display text-lg font-bold leading-tight">
                <span className="text-aurora">AI</span> PDF Q&A System
              </h1>
              <p className="text-xs text-muted-foreground">
                Retrieval-augmented answers, grounded in your documents
              </p>
            </div>
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Stat label="Docs" value={docs.length} />
            <Stat
              label="Pages"
              value={docs.reduce((n, d) => n + d.pageCount, 0)}
            />
            <Stat
              label="Chunks"
              value={docs.reduce((n, d) => n + d.chunks.length, 0)}
            />
            <Button
              size="sm"
              className="ml-1 glow-primary rounded-full bg-linear-to-r from-aurora-1 to-aurora-3 font-semibold text-primary-foreground hover:opacity-90"
              onClick={() => fileRef.current?.click()}
            >
              <Plus className="mr-1 h-4 w-4" /> Upload PDF
            </Button>
          </div>
        </header>

        <div className="flex min-h-0 flex-1 gap-6">
          {hasDocs && (
            <aside className="glass-panel hidden w-72 shrink-0 flex-col rounded-2xl p-3 md:flex">
              <h2 className="px-2 pb-2 pt-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                Library · {docs.length}
              </h2>
              <div className="scroll-slim space-y-2 overflow-y-auto pr-1">
                {docs.map((d, idx) => {
                  const isActive = d.id === activeId;
                  const tint = ["aurora-1", "aurora-2", "aurora-3"][idx % 3];
                  return (
                    <div
                      key={d.id}
                      className={`group relative flex items-start gap-2.5 overflow-hidden rounded-xl border p-3 transition-all ${
                        isActive
                          ? "border-primary/60 bg-primary/10 shadow-[0_0_0_1px_var(--aurora-1)]"
                          : "border-border/70 bg-surface hover:border-primary/40 hover:bg-secondary/40"
                      }`}
                    >
                      <span
                        className={`absolute inset-y-0 left-0 w-[3px] bg-${tint} ${
                          isActive ? "opacity-100" : "opacity-30"
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() => setActiveId(d.id)}
                        className="min-w-0 flex-1 pl-1.5 text-left"
                      >
                        <span className="flex items-center gap-2">
                          {d.status ? (
                            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" />
                          ) : (
                            <FileText
                              className={`h-4 w-4 shrink-0 ${
                                d.error ? "text-destructive" : "text-primary"
                              }`}
                            />
                          )}
                          <span className="truncate text-sm font-medium">
                            {d.name.replace(/\.pdf$/i, "")}
                          </span>
                        </span>
                        <span className="mt-1 block truncate text-xs text-muted-foreground">
                          {d.status ??
                            d.error ??
                            `${d.pageCount} pages · ${d.chunks.length} chunks`}
                        </span>
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${d.name}`}
                        onClick={() => removeDoc(d.id)}
                        className="rounded-md p-1 text-muted-foreground opacity-0 transition hover:bg-destructive/15 hover:text-destructive group-hover:opacity-100"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="mt-3 flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-border py-2.5 text-xs font-medium text-muted-foreground transition hover:border-primary/60 hover:text-foreground"
              >
                <Plus className="h-3.5 w-3.5" /> Add more documents
              </button>
            </aside>
          )}

          <section className="flex min-h-0 min-w-0 flex-1 flex-col">
            {!hasDocs ? (
              <div
                className={`glass-panel flex flex-1 flex-col items-center justify-center rounded-3xl p-12 text-center transition-all ${
                  dragging ? "border-primary shadow-[0_0_0_2px_var(--aurora-1)]" : ""
                }`}
              >
                <span className="mb-5 grid h-20 w-20 place-items-center rounded-2xl bg-linear-to-br from-aurora-1/25 via-aurora-3/20 to-aurora-2/25 ring-1 ring-border">
                  <Upload className="h-8 w-8 text-primary" />
                </span>
                <h2 className="font-display text-2xl font-bold">
                  Drop your PDFs into the <span className="text-aurora">aurora</span>
                </h2>
                <p className="mt-2 max-w-md text-sm text-muted-foreground">
                  Text is extracted in your browser, embedded into a vector index,
                  and every answer comes back with page citations and verbatim
                  quotes.
                </p>
                <Button
                  className="glow-primary mt-6 rounded-full bg-linear-to-r from-aurora-1 to-aurora-3 px-6 font-semibold text-primary-foreground hover:opacity-90"
                  onClick={() => fileRef.current?.click()}
                >
                  Choose files
                </Button>
                <div className="mt-8 grid gap-3 sm:grid-cols-3">
                  {[
                    ["Extract", "Page-accurate text parsing"],
                    ["Embed", "Semantic vector search"],
                    ["Answer", "Cited, grounded responses"],
                  ].map(([t, s], i) => (
                    <div
                      key={t}
                      className="rounded-xl border border-border bg-surface px-4 py-3 text-left"
                    >
                      <p className="font-display text-sm font-semibold">
                        <span className="mr-1.5 text-primary">0{i + 1}</span>
                        {t}
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">{s}</p>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <>
                <div className="glass-panel mb-4 flex flex-wrap items-center gap-3 rounded-2xl p-4">
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary/15 ring-1 ring-primary/30">
                    <FileText className="h-5 w-5 text-primary" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-display text-sm font-semibold">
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
                  {activeReady && (
                    <span className="hidden items-center gap-1.5 rounded-full bg-primary/15 px-3 py-1 text-[11px] font-semibold text-primary ring-1 ring-primary/30 sm:inline-flex">
                      <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                      Indexed
                    </span>
                  )}
                  {active && active.messages.length > 0 && (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="outline"
                        className="rounded-full border-border bg-surface-2"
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
                        className="rounded-full border-border bg-surface-2"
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
                </div>

                {docs.length > 1 && (
                  <div className="scroll-slim mb-4 flex gap-2 overflow-x-auto pb-1 md:hidden">
                    {docs.map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => setActiveId(d.id)}
                        className={`shrink-0 rounded-full border px-3 py-1 text-xs transition ${
                          d.id === activeId
                            ? "border-transparent bg-linear-to-r from-aurora-1 to-aurora-3 font-semibold text-primary-foreground"
                            : "border-border text-muted-foreground"
                        }`}
                      >
                        {d.name.replace(/\.pdf$/i, "")}
                      </button>
                    ))}
                  </div>
                )}

                <div className="glass-panel flex min-h-0 flex-1 flex-col rounded-2xl p-4">
                  <div className="scroll-slim flex-1 space-y-4 overflow-y-auto pr-1">
                    {active && active.messages.length === 0 && (
                      <div className="flex h-full flex-col items-center justify-center py-10 text-center">
                        <p className="font-display text-base font-semibold">
                          {activeReady
                            ? "Ask anything about this document"
                            : (active.status ?? active.error ?? "Preparing document…")}
                        </p>
                        {activeReady && (
                          <div className="mt-4 flex flex-wrap justify-center gap-2">
                            {[
                              "Summarise this document",
                              "What are the key numbers?",
                              "List the main conclusions",
                            ].map((s) => (
                              <button
                                key={s}
                                type="button"
                                onClick={() => setInput(s)}
                                className="rounded-full border border-border bg-surface px-3.5 py-1.5 text-xs text-muted-foreground transition hover:border-primary/50 hover:text-foreground"
                              >
                                {s}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                    {active?.messages.map((m, i) =>
                      m.role === "user" ? (
                        <div key={i} className="flex justify-end">
                          <div className="max-w-[85%] rounded-2xl rounded-br-md bg-linear-to-r from-aurora-1 to-aurora-3 px-4 py-2.5 text-sm font-medium text-primary-foreground shadow-lg">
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
                      <p className="flex items-center gap-2 text-sm text-muted-foreground">
                        <Loader2 className="h-4 w-4 animate-spin text-primary" />
                        <span className="animate-pulse">
                          Searching {active?.name}…
                        </span>
                      </p>
                    )}
                    <div ref={bottomRef} />
                  </div>

                  <div className="mt-3 flex items-end gap-2 rounded-2xl border border-border bg-surface-2 p-2">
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
                      className="resize-none border-0 bg-transparent shadow-none focus-visible:ring-0"
                    />
                    <Button
                      size="icon"
                      aria-label="Send question"
                      className="glow-primary shrink-0 rounded-xl bg-linear-to-br from-aurora-1 to-aurora-3 text-primary-foreground hover:opacity-90"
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
                </div>
              </>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border border-border bg-surface px-3 py-1.5 text-center">
      <p className="font-display text-sm font-bold leading-none">{value}</p>
      <p className="mt-1 text-[10px] uppercase tracking-widest text-muted-foreground">
        {label}
      </p>
    </div>
  );
}

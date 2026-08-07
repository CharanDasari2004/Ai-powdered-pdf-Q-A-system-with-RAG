import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useRef, useState } from "react";
import { FileText, Loader2, Send, Upload, X } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { chunkPages, cosineSimilarity, extractPdfPages, type Chunk } from "@/lib/pdf";
import { answerQuestion, embedChunks, embedQuery } from "@/lib/rag.functions";
import { CitedAnswer, type Citation, type Source } from "@/components/CitedAnswer";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "PDF Q&A — Ask Questions About Any Document" },
      {
        name: "description",
        content:
          "Upload a PDF and ask questions in plain English. Answers are grounded in the document with page citations, powered by retrieval-augmented AI.",
      },
      { property: "og:title", content: "PDF Q&A — Ask Questions About Any Document" },
      {
        property: "og:description",
        content:
          "Upload a PDF and chat with answers grounded in the document, complete with page citations.",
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

function Home() {
  const runEmbedChunks = useServerFn(embedChunks);
  const runEmbedQuery = useServerFn(embedQuery);
  const runAnswer = useServerFn(answerQuestion);

  const [docName, setDocName] = useState<string | null>(null);
  const [index, setIndex] = useState<Indexed[]>([]);
  const [pageCount, setPageCount] = useState(0);
  const [status, setStatus] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [thinking, setThinking] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, thinking]);

  const ingest = useCallback(
    async (file: File) => {
      if (!file.name.toLowerCase().endsWith(".pdf")) {
        toast.error("Please choose a PDF file.");
        return;
      }
      setMessages([]);
      setIndex([]);
      setDocName(file.name);
      try {
        setStatus("Reading pages…");
        const pages = await extractPdfPages(file);
        setPageCount(pages.length);

        const chunks = chunkPages(pages).slice(0, 400);
        if (chunks.length === 0) {
          throw new Error(
            "No selectable text found. This PDF may be a scanned image.",
          );
        }

        setStatus(`Embedding ${chunks.length} chunks…`);
        const { embeddings } = await runEmbedChunks({
          data: { chunks: chunks.map((c) => c.text) },
        });

        setIndex(
          chunks.map((c, i) => ({ ...c, embedding: embeddings[i] ?? [] })),
        );
        setStatus(null);
        toast.success(`Indexed ${chunks.length} chunks from ${pages.length} pages.`);
      } catch (err) {
        setStatus(null);
        setDocName(null);
        toast.error(err instanceof Error ? err.message : "Failed to process PDF.");
      }
    },
    [runEmbedChunks],
  );

  const ask = useCallback(async () => {
    const question = input.trim();
    if (!question || thinking || index.length === 0) return;
    setInput("");
    const history = messages
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.content }));
    setMessages((m) => [...m, { role: "user", content: question }]);
    setThinking(true);
    try {
      const { embedding } = await runEmbedQuery({ data: { query: question } });
      const queryVec = embedding ?? [];
      const top = index
        .map((c) => ({ c, score: cosineSimilarity(queryVec, c.embedding) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 6)
        .map(({ c }) => ({ page: c.page, text: c.text }));

      const { answer, citations } = await runAnswer({
        data: {
          question,
          contexts: top,
          history,
          docName: docName ?? "the document",
        },
      });
      setMessages((m) => [
        ...m,
        {
          role: "assistant",
          content: answer,
          citations: citations ?? [],
          sources: top,
        },
      ]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Something went wrong.";
      toast.error(msg);
      setMessages((m) => [
        ...m,
        { role: "assistant", content: `⚠️ ${msg}` },
      ]);
    } finally {
      setThinking(false);
    }
  }, [docName, index, input, messages, runAnswer, runEmbedQuery, thinking]);

  const ready = index.length > 0;

  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto flex min-h-screen max-w-3xl flex-col px-4 py-8">
        <header className="mb-6">
          <h1 className="text-2xl font-semibold tracking-tight">
            Ask your PDF
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Upload a document, then ask anything. Answers are retrieved from the
            text itself and cite their pages.
          </p>
        </header>

        {!ready ? (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              const file = e.dataTransfer.files?.[0];
              if (file) void ingest(file);
            }}
            className={`flex flex-1 flex-col items-center justify-center rounded-xl border-2 border-dashed p-10 text-center transition-colors ${
              dragging ? "border-primary bg-accent/40" : "border-border"
            }`}
          >
            {status ? (
              <>
                <Loader2 className="mb-3 h-8 w-8 animate-spin text-primary" />
                <p className="text-sm text-muted-foreground">{status}</p>
              </>
            ) : (
              <>
                <Upload className="mb-3 h-8 w-8 text-muted-foreground" />
                <p className="text-sm font-medium">Drop a PDF here</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Text-based PDFs only · processed in your browser
                </p>
                <Button
                  className="mt-4"
                  onClick={() => fileRef.current?.click()}
                >
                  Choose file
                </Button>
              </>
            )}
            <input
              ref={fileRef}
              type="file"
              accept="application/pdf"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void ingest(file);
                e.target.value = "";
              }}
            />
          </div>
        ) : (
          <>
            <div className="mb-4 flex items-center gap-3 rounded-lg border border-border bg-card p-3">
              <FileText className="h-5 w-5 shrink-0 text-primary" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{docName}</p>
                <p className="text-xs text-muted-foreground">
                  {pageCount} pages · {index.length} indexed chunks
                </p>
              </div>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Remove document"
                onClick={() => {
                  setIndex([]);
                  setDocName(null);
                  setMessages([]);
                }}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto pb-4">
              {messages.length === 0 && (
                <p className="py-10 text-center text-sm text-muted-foreground">
                  Ask something like “What is this document about?”
                </p>
              )}
              {messages.map((m, i) =>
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
                  Searching the document…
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
                placeholder="Ask a question about this PDF…"
                rows={2}
                className="resize-none"
              />
              <Button
                size="icon"
                aria-label="Send question"
                disabled={thinking || !input.trim()}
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
    </main>
  );
}

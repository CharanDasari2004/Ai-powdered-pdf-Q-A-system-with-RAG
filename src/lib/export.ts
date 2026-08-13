import type { Citation } from "@/components/CitedAnswer";

export type ExportMessage = {
  role: "user" | "assistant";
  content: string;
  citations?: Citation[];
  confidence?: "high" | "medium" | "low";
  score?: number;
};

export type ExportDoc = {
  name: string;
  pageCount: number;
  chunkCount: number;
  messages: ExportMessage[];
};

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const baseName = (name: string) => name.replace(/\.pdf$/i, "").slice(0, 60);

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function exportChatJson(doc: ExportDoc) {
  const payload = {
    document: {
      name: doc.name,
      pageCount: doc.pageCount,
      indexedChunks: doc.chunkCount,
    },
    exportedAt: new Date().toISOString(),
    messages: doc.messages.map((m) => ({
      role: m.role,
      content: m.content,
      ...(m.role === "assistant"
        ? {
            confidence: m.confidence,
            score: m.score,
            citations: (m.citations ?? []).map((c) => ({
              page: c.page,
              docName: c.docName,
              quote: c.quote,
            })),
          }
        : {}),
    })),
  };
  download(
    new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }),
    `${baseName(doc.name)}-chat-${stamp()}.json`,
  );
}

export async function exportChatPdf(doc: ExportDoc) {
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ unit: "pt", format: "a4" });

  const M = 48;
  const W = pdf.internal.pageSize.getWidth() - M * 2;
  const H = pdf.internal.pageSize.getHeight();
  let y = M;

  const space = (n: number) => {
    if (y + n > H - M) {
      pdf.addPage();
      y = M;
    }
  };

  const write = (
    text: string,
    opts: {
      size?: number;
      style?: "normal" | "bold" | "italic";
      indent?: number;
      gap?: number;
    } = {},
  ) => {
    const { size = 10, style = "normal", indent = 0, gap = 6 } = opts;
    pdf.setFont("helvetica", style);
    pdf.setFontSize(size);
    const lines = pdf.splitTextToSize(text, W - indent) as string[];
    for (const line of lines) {
      space(size * 1.35);
      pdf.text(line, M + indent, y);
      y += size * 1.35;
    }
    y += gap;
  };

  write(`Chat transcript — ${doc.name}`, { size: 16, style: "bold", gap: 4 });
  write(
    `${doc.pageCount} pages · ${doc.chunkCount} indexed chunks · exported ${new Date().toLocaleString()}`,
    { size: 9, style: "italic", gap: 14 },
  );

  doc.messages.forEach((m, i) => {
    space(40);
    write(m.role === "user" ? "Question" : "Answer", {
      size: 11,
      style: "bold",
      gap: 3,
    });
    if (m.role === "assistant" && m.confidence) {
      write(`Confidence: ${m.confidence}${typeof m.score === "number" ? ` (top match ${Math.round(m.score * 100)}%)` : ""}`, {
        size: 9,
        style: "italic",
        gap: 4,
      });
    }
    const plain = m.content
      .replace(/^#{1,6}\s*/gm, "")
      .replace(/\*\*(.*?)\*\*/g, "$1")
      .replace(/\*(.*?)\*/g, "$1")
      .replace(/`([^`]*)`/g, "$1");
    write(plain, { size: 10, gap: 8 });

    const cites = m.citations ?? [];
    if (m.role === "assistant" && cites.length > 0) {
      write("Citations", { size: 9, style: "bold", gap: 3 });
      for (const c of cites) {
        const docLabel = c.docName ? `${c.docName}, ` : "";
        write(`Page ${c.page}${docLabel ? ` (${docLabel})` : ""}: “${c.quote}”`, {
          size: 9,
          style: "italic",
          indent: 14,
          gap: 4,
        });
      }
      y += 4;
    }

    if (i < doc.messages.length - 1) {
      space(14);
      pdf.setDrawColor(210);
      pdf.line(M, y, M + W, y);
      y += 14;
    }
  });

  pdf.save(`${baseName(doc.name)}-chat-${stamp()}.pdf`);
}

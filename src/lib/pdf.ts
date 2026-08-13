export type Chunk = { text: string; page: number };

/** Extract text per page from a PDF file in the browser. */
export async function extractPdfPages(file: File): Promise<string[]> {
  const pdfjs = await import("pdfjs-dist");
  const workerUrl = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

  const buffer = await file.arrayBuffer();
  const doc = await pdfjs.getDocument({ data: buffer }).promise;
  const pages: string[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const text = content.items
      .map((item) => ("str" in item ? item.str : ""))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    pages.push(text);
  }
  return pages;
}

/** Split page texts into overlapping chunks of ~1200 chars. */
export function chunkPages(pages: string[], size = 1200, overlap = 200): Chunk[] {
  const chunks: Chunk[] = [];
  pages.forEach((text, i) => {
    if (!text) return;
    let start = 0;
    while (start < text.length) {
      const end = Math.min(start + size, text.length);
      const slice = text.slice(start, end).trim();
      if (slice.length > 40) chunks.push({ text: slice, page: i + 1 });
      if (end === text.length) break;
      start = end - overlap;
    }
  });
  return chunks;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    dot += av * bv;
    na += av * av;
    nb += bv * bv;
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}

/** Render selected 1-based pages to JPEG data URLs (for OCR of scanned pages). */
export async function renderPdfPageImages(
  file: File,
  pageNumbers: number[],
  scale = 2,
): Promise<{ page: number; dataUrl: string }[]> {
  const pdfjs = await import("pdfjs-dist");
  const workerUrl = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

  const buffer = await file.arrayBuffer();
  const doc = await pdfjs.getDocument({ data: buffer }).promise;
  const out: { page: number; dataUrl: string }[] = [];
  for (const p of pageNumbers) {
    if (p < 1 || p > doc.numPages) continue;
    const page = await doc.getPage(p);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.min(2000, Math.floor(viewport.width));
    canvas.height = Math.floor((canvas.width / viewport.width) * viewport.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) continue;
    const used = page.getViewport({ scale: (canvas.width / viewport.width) * scale });
    await page.render({ canvas, canvasContext: ctx, viewport: used }).promise;
    out.push({ page: p, dataUrl: canvas.toDataURL("image/jpeg", 0.85) });
  }
  return out;
}

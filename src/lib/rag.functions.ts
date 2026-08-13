import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

const GATEWAY = "https://ai.gateway.lovable.dev/v1";
const EMBED_MODEL = "google/gemini-embedding-001";
const CHAT_MODEL = "google/gemini-3.6-flash";

function key() {
  const k = process.env["LOVABLE_API_KEY"];
  if (!k) throw new Error("Missing LOVABLE_API_KEY");
  return k;
}

async function embed(inputs: string[]): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < inputs.length; i += 50) {
    const batch = inputs.slice(i, i + 50);
    const res = await fetch(`${GATEWAY}/embeddings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key()}`,
      },
      body: JSON.stringify({ model: EMBED_MODEL, input: batch }),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Embedding failed (${res.status}): ${body.slice(0, 300)}`);
    }
    const json = (await res.json()) as {
      data: { index: number; embedding: number[] }[];
    };
    const sorted = [...json.data].sort((a, b) => a.index - b.index);
    for (const d of sorted) out.push(d.embedding);
  }
  return out;
}

export const embedChunks = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z.object({ chunks: z.array(z.string().min(1)).min(1).max(400) }).parse(input),
  )
  .handler(async ({ data }) => ({ embeddings: await embed(data.chunks) }));

export const embedQuery = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z.object({ query: z.string().min(1).max(4000) }).parse(input),
  )
  .handler(async ({ data }) => ({ embedding: (await embed([data.query]))[0] }));

const messageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string(),
});

/**
 * Multi-step retrieval: reformulate the user's question into a stronger
 * semantic search query, resolving pronouns/entities from conversation history.
 */
export const rewriteQuery = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        question: z.string().min(1).max(4000),
        history: z.array(messageSchema).max(20).default([]),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const system = `You reformulate a user's question into a concise search query for semantic vector search over PDF documents.
Rules:
- Output ONLY the search query. No quotes, no preamble, no explanation.
- Resolve pronouns and references using the conversation history (e.g. "it" → the actual subject, "the second one" → the named entity).
- Keep it under 25 words. Prefer concrete entities, key terms, and numbers over filler.
- If the question is already a strong standalone search query, return it nearly unchanged.`;

    const res = await fetch(`${GATEWAY}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key()}`,
      },
      body: JSON.stringify({
        model: CHAT_MODEL,
        temperature: 0.2,
        messages: [
          { role: "system", content: system },
          ...data.history.slice(-4),
          { role: "user", content: data.question },
        ],
      }),
    });
    if (res.status === 429)
      throw new Error("Rate limit reached. Please wait a moment and try again.");
    if (res.status === 402)
      throw new Error("AI credits exhausted. Add credits in Settings → Plans & credits.");
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Query rewrite failed (${res.status}): ${body.slice(0, 200)}`);
    }
    const json = (await res.json()) as {
      choices: { message: { content: string } }[];
    };
    const q = (json.choices[0]?.message?.content ?? "")
      .replace(/^["'\s]+|["'\s]+$/g, "")
      .trim();
    return { query: q.slice(0, 500) || data.question };
  });

type Citation = { docName?: string; page: number; quote: string };
type Confidence = "high" | "medium" | "low";

export const answerQuestion = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        question: z.string().min(1).max(4000),
        contexts: z
          .array(
            z.object({
              docName: z.string().optional(),
              page: z.number(),
              text: z.string(),
            }),
          )
          .max(16),
        history: z.array(messageSchema).max(20).default([]),
        docName: z.string().max(300).default("the document"),
        searchAll: z.boolean().default(false),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const context = data.contexts
      .map((c, i) => {
        const tag =
          data.searchAll && c.docName
            ? `[Excerpt ${i + 1} — ${c.docName}, page ${c.page}]`
            : `[Excerpt ${i + 1} — page ${c.page}]`;
        return `${tag}\n${c.text}`;
      })
      .join("\n\n---\n\n");

    const scope = data.searchAll
      ? "multiple PDF documents in your library"
      : `a PDF titled "${data.docName}"`;

    const system = `You answer questions strictly using excerpts retrieved from ${scope}.
Rules:
- Use ONLY the provided excerpts. If the information is not present in the excerpts, say clearly that the documents do not cover it — do not guess.
- Tables, numbers, grades, statistics, and figures: reproduce values exactly as they appear. When the relevant data is tabular, present it as a markdown table for clarity.
- Cite the source page inline like (page 4) or (pages 2, 5). When searching multiple documents and a fact comes from a specific document, you may name it, e.g. "per Resume.pdf (page 1)".
- Be concise and use markdown.
- For every page you cite, include the exact verbatim sentence(s) from the excerpt that support the claim.
- Assess confidence:
  "high" = the excerpts directly and completely answer the question.
  "medium" = the answer is partial, inferred, pieced together, or loosely related.
  "low" = the excerpts barely relate, or the answer is not found in the documents.

Respond ONLY with JSON of this shape:
{"answer": "markdown answer with inline (page N) citations",
 "citations": [{"page": 4, "quote": "verbatim snippet copied character-for-character from the excerpt", "docName": "optional, only when searching multiple documents"}],
 "confidence": "high" | "medium" | "low"}
Quotes must be copied verbatim from the excerpts (max ~300 characters each). Use an empty citations array and confidence "low" if the answer is not in the documents.`;

    const res = await fetch(`${GATEWAY}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key()}`,
      },
      body: JSON.stringify({
        model: CHAT_MODEL,
        response_format: { type: "json_object" },
        temperature: 0.2,
        messages: [
          { role: "system", content: system },
          ...data.history,
          {
            role: "user",
            content: `Retrieved excerpts:\n\n${context || "(none)"}\n\nQuestion: ${data.question}`,
          },
        ],
      }),
    });

    if (res.status === 429)
      throw new Error("Rate limit reached. Please wait a moment and try again.");
    if (res.status === 402)
      throw new Error("AI credits exhausted. Add credits in Settings → Plans & credits.");
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`AI request failed (${res.status}): ${body.slice(0, 300)}`);
    }

    const json = (await res.json()) as {
      choices: { message: { content: string } }[];
    };
    const raw = json.choices[0]?.message?.content ?? "";

    const parsed = safeParse(raw);
    return {
      answer: parsed.answer || raw || "No answer generated.",
      citations: parsed.citations,
      confidence: parsed.confidence,
    };
  });

function safeParse(raw: string): {
  answer: string;
  citations: Citation[];
  confidence: Confidence;
} {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?/i, "")
    .replace(/```$/, "")
    .trim();
  try {
    const obj = JSON.parse(cleaned) as unknown;
    const result = z
      .object({
        answer: z.string(),
        citations: z
          .array(
            z.object({
              docName: z.string().nullable().optional(),
              page: z.coerce.number().int().positive(),
              quote: z.string().max(600),
            }),
          )
          .default([]),
        confidence: z.enum(["high", "medium", "low"]).default("low"),
      })
      .parse(obj);
    return {
      answer: result.answer,
      citations: result.citations
        .filter((c) => c.quote.trim().length > 0)
        .map((c) => {
          const out: Citation = { page: c.page, quote: c.quote };
          if (c.docName) out.docName = c.docName;
          return out;
        }),
      confidence: result.confidence,
    };
  } catch {
    return { answer: cleaned, citations: [], confidence: "low" };
  }
}

/** OCR scanned PDF pages with a vision model (used when a page has no text layer). */
export const ocrPages = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        images: z
          .array(
            z.object({
              page: z.number().int().positive(),
              dataUrl: z.string().min(20),
            }),
          )
          .min(1)
          .max(4),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const results: { page: number; text: string }[] = [];
    for (const img of data.images) {
      const res = await fetch(`${GATEWAY}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key()}`,
        },
        body: JSON.stringify({
          model: CHAT_MODEL,
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: "Transcribe ALL text visible in this document page exactly. Preserve table structure as readable lines (use | to separate columns). Output only the transcribed text.",
                },
                { type: "image_url", image_url: { url: img.dataUrl } },
              ],
            },
          ],
        }),
      });
      if (res.status === 429) throw new Error("Rate limit reached. Please wait and retry.");
      if (res.status === 402)
        throw new Error("AI credits exhausted. Add credits in Settings → Plans & credits.");
      if (!res.ok) {
        const body = await res.text();
        throw new Error(`OCR failed (${res.status}): ${body.slice(0, 200)}`);
      }
      const json = (await res.json()) as {
        choices: { message: { content: string } }[];
      };
      results.push({
        page: img.page,
        text: (json.choices[0]?.message?.content ?? "").replace(/\s+/g, " ").trim(),
      });
    }
    return { pages: results };
  });

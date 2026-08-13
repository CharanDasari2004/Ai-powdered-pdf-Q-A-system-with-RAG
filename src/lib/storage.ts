import type { Chunk } from "@/lib/pdf";

export type StoredChunk = Chunk & { embedding: number[] };

export type StoredMessage = {
  role: "user" | "assistant";
  content: string;
  citations?: { docName?: string; page: number; quote: string }[];
  sources?: { docName?: string; page: number; text: string }[];
  confidence?: "high" | "medium" | "low";
  score?: number;
};

export type StoredDoc = {
  id: string;
  name: string;
  pageCount: number;
  chunks: StoredChunk[];
  messages: StoredMessage[];
  status: string | null;
  error?: string;
  createdAt: number;
};

const DB_NAME = "pdf-qa-store";
const DB_VERSION = 1;
const DOCS = "docs";
const SESSIONS = "sessions";

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(DOCS))
        db.createObjectStore(DOCS, { keyPath: "id" });
      if (!db.objectStoreNames.contains(SESSIONS))
        db.createObjectStore(SESSIONS, { keyPath: "docId" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function getAll<T>(db: IDBDatabase, store: string): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readonly");
    const req = tx.objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result as T[]);
    req.onerror = () => reject(req.error);
  });
}

export async function loadAllDocs(): Promise<StoredDoc[]> {
  if (typeof indexedDB === "undefined") return [];
  const db = await openDB();
  const [docs, sessions] = await Promise.all([
    getAll<Omit<StoredDoc, "messages">>(db, DOCS),
    getAll<{ docId: string; messages: StoredMessage[] }>(db, SESSIONS),
  ]);
  const sessionMap = new Map(sessions.map((s) => [s.docId, s.messages]));
  return docs
    .map((d) => ({ ...d, messages: sessionMap.get(d.id) ?? [] }))
    .sort((a, b) => a.createdAt - b.createdAt);
}

export async function saveDocMeta(doc: StoredDoc): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(DOCS, "readwrite");
    // strip messages — they live in the sessions store
    const { messages: _messages, ...meta } = doc;
    void _messages;
    tx.objectStore(DOCS).put(meta);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveMessages(
  docId: string,
  messages: StoredMessage[],
): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(SESSIONS, "readwrite");
    tx.objectStore(SESSIONS).put({ docId, messages });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteStoredDoc(id: string): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const db = await openDB();
  await Promise.all([
    new Promise<void>((resolve, reject) => {
      const tx = db.transaction(DOCS, "readwrite");
      tx.objectStore(DOCS).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    }),
    new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SESSIONS, "readwrite");
      tx.objectStore(SESSIONS).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    }),
  ]);
}

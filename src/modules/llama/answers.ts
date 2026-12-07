/**
 * Retrieval chunks are shown only when their directory file belongs to this client.
 * A chunk with no file id, or a file id from another client, is dropped.
 * If nothing in scope remains, the model's answer is discarded too.
 */

export type IndexedFile = { directoryFileId: string; versionId: string; filename: string };

export type RetrievalChunk = {
  content: string;
  score: number | null;
  directoryFileId: string | null;
  pageStart: number | null;
  pageEnd: number | null;
};

export type ScopedCitation = {
  versionId: string;
  filename: string;
  pageStart: number | null;
  pageEnd: number | null;
  quote: string;
  score: number | null;
};

export const UNCITED_ANSWER = "No passage in this client's documents supported an answer.";

export function scopeCitations(chunks: RetrievalChunk[], files: readonly IndexedFile[]): ScopedCitation[] {
  const byFile = new Map(files.map((file) => [file.directoryFileId, file]));
  const citations: ScopedCitation[] = [];
  for (const chunk of chunks) {
    if (!chunk.directoryFileId) continue;
    const file = byFile.get(chunk.directoryFileId);
    if (!file) continue;
    const quote = chunk.content.replace(/\s+/g, " ").trim().slice(0, 400);
    if (!quote) continue;
    citations.push({
      versionId: file.versionId,
      filename: file.filename,
      pageStart: chunk.pageStart,
      pageEnd: chunk.pageEnd,
      quote,
      score: chunk.score,
    });
  }
  return citations;
}

/** The answer staff see. Uncited model text is not returned. */
export function citedAnswer(modelAnswer: string, citations: readonly ScopedCitation[]): string {
  if (!citations.length) return UNCITED_ANSWER;
  const text = modelAnswer.replace(/\s+/g, " ").trim().slice(0, 4000);
  return text || UNCITED_ANSWER;
}

type Json = Record<string, unknown>;

function record(value: unknown): Json | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Json;
}

/** POST /api/v1/retrieval/retrieve result rows. */
export function readRetrievalChunks(payload: unknown): RetrievalChunk[] {
  const root = record(payload);
  const list = root && Array.isArray(root.results) ? root.results : [];
  const chunks: RetrievalChunk[] = [];
  for (const item of list) {
    const row = record(item);
    if (!row || typeof row.content !== "string") continue;
    const fields = record(row.static_fields);
    const pageStart = typeof fields?.page_range_start === "number" ? fields.page_range_start : null;
    const pageEnd = typeof fields?.page_range_end === "number" ? fields.page_range_end : null;
    const directoryFileId = typeof fields?.parsed_directory_file_id === "string" ? fields.parsed_directory_file_id : null;
    const score = typeof row.score === "number" ? row.score : null;
    chunks.push({ content: row.content, score, directoryFileId, pageStart, pageEnd });
  }
  return chunks;
}

/**
 * Chat streams Server-Sent Events. Deltas are concatenated. When a stream only sends a
 * full `content` or `answer` string, the last one is kept. Non-JSON lines are ignored.
 */
export function readChatStream(body: string): string {
  const deltas: string[] = [];
  let lastFull = "";
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      continue;
    }
    const row = record(parsed);
    const nested = record(row?.data) ?? row;
    if (!nested) continue;
    if (typeof nested.delta === "string") deltas.push(nested.delta);
    else if (typeof nested.text === "string") deltas.push(nested.text);
    else if (typeof nested.content === "string") lastFull = nested.content;
    else if (typeof nested.answer === "string") lastFull = nested.answer;
  }
  const joined = (deltas.length ? deltas.join("") : lastFull).replace(/\0/g, "").trim();
  return joined.slice(0, 4000);
}

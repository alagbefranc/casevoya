import { readChatStream, readRetrievalChunks, type RetrievalChunk } from "@/modules/llama/answers";
import { parseJobIdsForFile } from "@/modules/llama/citations";
import { LLAMA_DOCUMENT_RULES } from "@/modules/llama/types";
import { LlamaCallError, type LlamaRemote } from "@/modules/llama/pipeline";

const CALL_TIMEOUT_MS = 20_000;

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export type LlamaHttpOptions = {
  apiKey: string;
  baseUrl: string;
  fetch?: FetchLike;
  timeoutMs?: number;
};

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function errorFor(status: number): LlamaCallError {
  if (status === 429 || status >= 500) return new LlamaCallError(`http_${status}`, true);
  if (status === 401 || status === 403) return new LlamaCallError("unauthorized", false);
  return new LlamaCallError(`http_${status}`, false);
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return {};
  }
}

export function createLlamaRemote(options: LlamaHttpOptions): LlamaRemote & {
  retrieve(indexId: string, query: string): Promise<RetrievalChunk[]>;
  ask(indexId: string, prompt: string): Promise<{ answer: string; chunks: RetrievalChunk[] }>;
  deleteDirectoryFile(directoryId: string, directoryFileId: string): Promise<void>;
  deleteFile(fileId: string): Promise<void>;
  deleteIndex(indexId: string): Promise<void>;
  deleteDirectory(directoryId: string): Promise<void>;
  deleteRemoteJob(kind: "extract" | "classify" | "parse" | "split", id: string): Promise<void>;
} {
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? CALL_TIMEOUT_MS;
  const base = options.baseUrl.replace(/\/$/, "");

  async function call(path: string, init: RequestInit, idempotencyKey?: string): Promise<unknown> {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${options.apiKey}`);
    headers.set("Accept", "application/json");
    if (idempotencyKey) headers.set("Idempotency-Key", idempotencyKey);
    let response: Response;
    try {
      response = await fetchImpl(`${base}${path}`, { ...init, headers, signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw new LlamaCallError("timeout", true);
    }
    if (!response.ok) throw errorFor(response.status);
    return readJson(response);
  }

  async function callText(path: string, init: RequestInit): Promise<string> {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${options.apiKey}`);
    headers.set("Accept", "text/event-stream");
    headers.set("Content-Type", "application/json");
    let response: Response;
    try {
      response = await fetchImpl(`${base}${path}`, { ...init, headers, signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw new LlamaCallError("timeout", true);
    }
    if (!response.ok) throw errorFor(response.status);
    return (await response.text()).slice(0, 200_000);
  }

  async function remove(path: string): Promise<void> {
    const headers = new Headers();
    headers.set("Authorization", `Bearer ${options.apiKey}`);
    headers.set("Accept", "application/json");
    let response: Response;
    try {
      response = await fetchImpl(`${base}${path}`, { method: "DELETE", headers, signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw new LlamaCallError("timeout", true);
    }
    if (response.status === 404) return;
    if (!response.ok) throw errorFor(response.status);
  }

  function idOf(payload: unknown): string {
    const row = record(payload);
    const id = row?.id ?? row?.job_id;
    if (typeof id !== "string" || !id) throw new LlamaCallError("missing_id", false);
    return id;
  }

  function indexStatus(payload: unknown): string {
    const row = record(payload);
    const meta = record(row?.metadata);
    if (typeof meta?.status === "string") return meta.status;
    if (typeof row?.status === "string") return row.status;
    return "pending";
  }

  const rules = LLAMA_DOCUMENT_RULES.map((rule) => ({ type: rule.type, description: rule.description }));
  const categories = LLAMA_DOCUMENT_RULES.filter((rule) => rule.type !== "other").map((rule) => ({
    name: rule.type,
    description: rule.description,
  }));

  return {
    async uploadFile(input) {
      const body = new FormData();
      const copy = new ArrayBuffer(input.bytes.byteLength);
      new Uint8Array(copy).set(input.bytes);
      body.set("purpose", "user_data");
      body.set("file", new Blob([copy], { type: input.mediaType }), input.filename);
      const payload = await call("/api/v1/beta/files", { method: "POST", body }, input.idempotencyKey);
      return { id: idOf(payload) };
    },
    async startParse(fileId, idempotencyKey) {
      const payload = await call(
        "/api/v2/parse",
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ file_id: fileId, tier: "cost_effective", version: "latest" }) },
        idempotencyKey,
      );
      return { id: idOf(payload) };
    },
    async getParse(jobId) {
      const payload = await call(`/api/v2/parse/${encodeURIComponent(jobId)}`, { method: "GET" });
      const status = record(payload)?.status;
      return { status: typeof status === "string" ? status : "pending" };
    },
    async startSplit(fileId, idempotencyKey) {
      // Live API (2026-12-07): POST /api/v1/split/jobs, file_input is the file id or a completed parse job id. Returns 201.
      const payload = await call(
        "/api/v1/split/jobs",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ file_input: fileId, configuration: { categories } }),
        },
        idempotencyKey,
      );
      return { id: idOf(payload) };
    },
    getSplit(jobId) {
      return call(`/api/v1/split/jobs/${encodeURIComponent(jobId)}`, { method: "GET" });
    },
    async startClassify(input) {
      const payload = await call(
        "/api/v2/classify",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            file_input: input.fileId,
            configuration: { rules, parsing_configuration: { target_pages: input.pages } },
          }),
        },
        input.idempotencyKey,
      );
      return { id: idOf(payload) };
    },
    getClassify(jobId) {
      return call(`/api/v2/classify/${encodeURIComponent(jobId)}`, { method: "GET" });
    },
    async startExtract(input) {
      const payload = await call(
        "/api/v2/extract",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            file_input: input.fileId,
            configuration: {
              tier: "agentic",
              cite_sources: true,
              confidence_scores: true,
              extraction_target: "per_doc",
              target_pages: input.pages,
              data_schema: input.schema,
            },
          }),
        },
        input.idempotencyKey,
      );
      return { id: idOf(payload) };
    },
    getExtract(jobId) {
      return call(`/api/v2/extract/${encodeURIComponent(jobId)}?expand=extract_metadata`, { method: "GET" });
    },
    async createDirectory(name, idempotencyKey) {
      const payload = await call(
        "/api/v1/beta/directories",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, description: "Casevoya client documents. One directory per client." }),
        },
        idempotencyKey,
      );
      return { id: idOf(payload) };
    },
    async addDirectoryFile(directoryId, fileId, idempotencyKey) {
      const payload = await call(
        `/api/v1/beta/directories/${encodeURIComponent(directoryId)}/files`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ file_id: fileId }) },
        idempotencyKey,
      );
      const row = record(payload);
      const directoryFileId = typeof row?.id === "string" ? row.id : typeof row?.directory_file_id === "string" ? row.directory_file_id : "";
      if (!directoryFileId) throw new LlamaCallError("missing_id", false);
      return { directoryFileId };
    },
    async createIndex(directoryId, idempotencyKey) {
      const payload = await call(
        "/api/v1/indexes",
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source_directory_id: directoryId }) },
        idempotencyKey,
      );
      return { id: idOf(payload), status: indexStatus(payload) };
    },
    async syncIndex(indexId, idempotencyKey) {
      await call(`/api/v1/indexes/${encodeURIComponent(indexId)}/sync`, { method: "POST" }, idempotencyKey);
    },
    async getIndex(indexId) {
      const payload = await call(`/api/v1/indexes/${encodeURIComponent(indexId)}`, { method: "GET" });
      return { status: indexStatus(payload), body: payload };
    },
    async listParseJobs(fileId, parseJobId) {
      const payload = await call("/api/v2/parse", { method: "GET" });
      return parseJobIdsForFile(payload, fileId, parseJobId);
    },
    async retrieve(indexId, query) {
      const payload = await call("/api/v1/retrieval/retrieve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ index_id: indexId, query, top_k: 5 }),
      });
      return readRetrievalChunks(payload);
    },
    async ask(indexId, prompt) {
      const created = await call("/api/v1/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ index_ids: [indexId] }),
      });
      const sessionId = typeof record(created)?.session_id === "string" ? (record(created)?.session_id as string) : "";
      if (!sessionId) throw new LlamaCallError("missing_id", false);
      let answer = "";
      try {
        const stream = await callText(`/api/v1/chat/${encodeURIComponent(sessionId)}/messages/stream`, {
          method: "POST",
          body: JSON.stringify({ index_ids: [indexId], prompt, require_all_indexes: true }),
        });
        answer = readChatStream(stream);
      } finally {
        await remove(`/api/v1/chat/${encodeURIComponent(sessionId)}`).catch(() => undefined);
      }
      const chunks = await call("/api/v1/retrieval/retrieve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ index_id: indexId, query: prompt, top_k: 5 }),
      });
      return { answer, chunks: readRetrievalChunks(chunks) };
    },
    deleteDirectoryFile(directoryId, directoryFileId) {
      return remove(`/api/v1/beta/directories/${encodeURIComponent(directoryId)}/files/${encodeURIComponent(directoryFileId)}`);
    },
    deleteFile(fileId) {
      return remove(`/api/v1/beta/files/${encodeURIComponent(fileId)}`);
    },
    deleteIndex(indexId) {
      return remove(`/api/v1/indexes/${encodeURIComponent(indexId)}`);
    },
    deleteDirectory(directoryId) {
      return remove(`/api/v1/beta/directories/${encodeURIComponent(directoryId)}`);
    },
    deleteRemoteJob(kind, id) {
      const encoded = encodeURIComponent(id);
      switch (kind) {
        case "extract":
          return remove(`/api/v2/extract/${encoded}`);
        case "classify":
          return remove(`/api/v2/classify/${encoded}`);
        case "parse":
          return remove(`/api/v2/parse/${encoded}`);
        case "split":
          return remove(`/api/v1/split/jobs/${encoded}`);
        default: {
          const unreachable: never = kind;
          return remove(`/api/v2/parse/${String(unreachable)}`);
        }
      }
    },
  };
}

import { isLlamaFieldKey, LLAMA_MIN_FIELD_CONFIDENCE, type LlamaFieldKey } from "@/modules/llama/types";

export type FieldCitation = {
  field: LlamaFieldKey;
  value: string;
  page: number | null;
  quote: string | null;
  confidence: number | null;
  /** Empty, or confidence below the live-API threshold. Not a value to save. */
  needsReview: boolean;
};

type CitationPoint = { page?: number; matching_text?: string };

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function firstCitation(value: unknown): { page: number | null; quote: string | null; confidence: number | null } {
  const record = asRecord(value);
  const list = record && Array.isArray(record.citation) ? record.citation : [];
  const point = asRecord(list[0]) as CitationPoint | null;
  const page = typeof point?.page === "number" && Number.isInteger(point.page) && point.page > 0 ? point.page : null;
  const quote = typeof point?.matching_text === "string" ? point.matching_text.trim().slice(0, 400) : null;
  const raw = record?.confidence ?? record?.extraction_confidence;
  const confidence = typeof raw === "number" && Number.isFinite(raw) ? raw : null;
  return { page, quote: quote || null, confidence };
}

function fieldMetadata(payload: unknown): Record<string, unknown> | null {
  const root = asRecord(payload);
  const meta = asRecord(root?.extract_metadata);
  const fields = asRecord(meta?.field_metadata);
  if (!fields) return null;
  // Documented shape: field_metadata.document_metadata.<field>.citation[]
  const nested = asRecord(fields.document_metadata);
  return nested ?? fields;
}

/**
 * Reads an Extract job body (with expand=extract_metadata). The live shape (2026-12-07) is
 * extract_result plus field_metadata.document_metadata.<field>.citation[] (page, matching_text,
 * bounding boxes) and confidence. An empty string or confidence under LLAMA_MIN_FIELD_CONFIDENCE
 * is needsReview: it is not a value to save. Numbers such as a closing balance are kept as text.
 */
export function readExtractFields(payload: unknown): FieldCitation[] {
  const root = asRecord(payload);
  const result = asRecord(root?.extract_result);
  const meta = fieldMetadata(payload);
  if (!result) return [];
  const rows: FieldCitation[] = [];
  for (const [key, raw] of Object.entries(result)) {
    if (!isLlamaFieldKey(key)) continue;
    if (raw != null && typeof raw !== "string" && typeof raw !== "number") continue;
    const value = raw == null ? "" : String(raw).trim().slice(0, 500);
    const citation = firstCitation(meta?.[key]);
    const low = citation.confidence != null && citation.confidence < LLAMA_MIN_FIELD_CONFIDENCE;
    const needsReview = value.length === 0 || low;
    if (!value && !needsReview) continue;
    rows.push({
      field: key,
      value,
      page: citation.page,
      quote: needsReview && !value ? null : citation.quote,
      confidence: citation.confidence,
      needsReview,
    });
  }
  return rows;
}

const PARSE_ID_KEYS = ["parse_job_id", "associated_parse_job_id"];

/** Ids of parse jobs Extract, Classify, Split, or Index created beside the job we started. */
export function collectParseJobIds(payload: unknown, found: Set<string> = new Set()): string[] {
  if (!payload || typeof payload !== "object") return [...found];
  if (Array.isArray(payload)) {
    for (const item of payload) collectParseJobIds(item, found);
    return [...found];
  }
  const row = payload as Record<string, unknown>;
  for (const key of PARSE_ID_KEYS) {
    const id = row[key];
    if (typeof id === "string" && id.startsWith("pjb-")) found.add(id);
  }
  for (const value of Object.values(row)) collectParseJobIds(value, found);
  return [...found];
}

/** Parse-job list items that name this file or this parse job. Other clients' jobs are ignored. */
export function parseJobIdsForFile(payload: unknown, fileId: string, parseJobId: string | null): string[] {
  const root = asRecord(payload);
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(root?.items)
      ? root.items
      : Array.isArray(root?.jobs)
        ? root.jobs
        : Array.isArray(root?.data)
          ? root.data
          : [];
  const ids: string[] = [];
  for (const item of list) {
    const row = asRecord(item);
    if (!row || typeof row.id !== "string" || !row.id.startsWith("pjb-")) continue;
    const linked = row.file_id ?? row.file_input;
    if (linked === fileId || (parseJobId != null && linked === parseJobId)) ids.push(row.id);
  }
  return ids;
}

export type RemoteStatus = "pending" | "done" | "failed";

const PENDING = new Set(["pending", "processing", "running", "in_progress", "queued", "syncing"]);
const DONE = new Set(["completed", "success", "succeeded", "done", "ready"]);
const FAILED = new Set(["failed", "error", "cancelled", "canceled"]);

export function remoteStatus(value: unknown): RemoteStatus {
  const status = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (DONE.has(status)) return "done";
  if (FAILED.has(status)) return "failed";
  if (PENDING.has(status)) return "pending";
  return "pending";
}

export type SplitSegment = { pageStart: number; pageEnd: number; category: string | null };

function pageNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 5000) return value;
  if (typeof value === "string" && /^[0-9]{1,4}$/.test(value)) return Number(value);
  return null;
}

/** Accepts "1-3", [1, 2, 3], or { start, end } as Split may return any of those. */
export function parsePageSpan(value: unknown): { pageStart: number; pageEnd: number } | null {
  if (typeof value === "string") {
    const range = /^(\d{1,4})\s*-\s*(\d{1,4})$/.exec(value.trim());
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      if (start > 0 && end >= start && end <= 5000) return { pageStart: start, pageEnd: end };
    }
    const one = pageNumber(value.trim());
    if (one) return { pageStart: one, pageEnd: one };
    return null;
  }
  if (Array.isArray(value)) {
    const pages = value.map(pageNumber).filter((page): page is number => page != null);
    if (!pages.length) return null;
    return { pageStart: Math.min(...pages), pageEnd: Math.max(...pages) };
  }
  const record = asRecord(value);
  if (!record) return null;
  const start = pageNumber(record.start ?? record.page_start ?? record.pageStart);
  const end = pageNumber(record.end ?? record.page_end ?? record.pageEnd) ?? start;
  if (start == null || end == null || end < start) return null;
  return { pageStart: start, pageEnd: end };
}

export function readSplitSegments(payload: unknown): SplitSegment[] {
  const root = asRecord(payload);
  const result = asRecord(root?.result) ?? root;
  const list = result && Array.isArray(result.segments) ? result.segments : [];
  const segments: SplitSegment[] = [];
  for (const item of list) {
    const record = asRecord(item);
    if (!record) continue;
    const span = parsePageSpan(record.pages ?? record.page_span ?? record.pageSpan);
    if (!span) continue;
    const category = typeof record.category === "string" ? record.category : null;
    segments.push({ ...span, category });
  }
  return segments;
}

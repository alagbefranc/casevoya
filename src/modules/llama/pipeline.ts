import { collectParseJobIds, readExtractFields, readSplitSegments, remoteStatus } from "@/modules/llama/citations";
import {
  asLlamaDocumentType,
  extractSchema,
  isLlamaFieldKey,
  LLAMA_DOCUMENT_RULES,
  suggestionKind,
  type LlamaDocumentType,
  type LlamaPipelineStage,
} from "@/modules/llama/types";

export type SegmentProgress = {
  index: number;
  pageStart: number;
  pageEnd: number;
  classifyJobId?: string;
  documentType?: LlamaDocumentType;
  confidence?: number;
  reasoning?: string;
  extractJobId?: string;
  extracted?: boolean;
};

export type JobProgress = {
  fileId?: string;
  parseJobId?: string;
  /** Our parse job plus any side-effect parse jobs the other APIs returned. */
  parseJobIds?: string[];
  splitJobId?: string;
  segments?: SegmentProgress[];
  directoryId?: string;
  directoryFileId?: string;
  indexId?: string;
  /** The index poll reached ready. The next tick lists side-effect parse jobs for this file. */
  indexReady?: boolean;
  sideParseChecked?: boolean;
};

export type SectionDraft = {
  index: number;
  documentType: LlamaDocumentType;
  confidence: number | null;
  pageStart: number;
  pageEnd: number;
  reasoning: string | null;
};

export type SuggestionDraft = {
  sectionIndex: number;
  kind: "identity" | "financial";
  field: string;
  value: string;
  page: number | null;
  quote: string | null;
  needsReview?: boolean;
};

export type LlamaPatch = {
  stage?: LlamaPipelineStage;
  progress?: JobProgress;
  error?: string;
  retrySeconds?: number;
  sections?: SectionDraft[];
  suggestions?: SuggestionDraft[];
  index?: { directoryId?: string; indexId?: string; indexStatus?: string };
  file?: { fileId?: string; directoryFileId?: string };
};

export type PipelineJob = {
  id: string;
  organizationId: string;
  personId: string;
  mediaType: string;
  filename: string;
  stage: LlamaPipelineStage;
  progress: JobProgress;
  directoryId: string | null;
  indexId: string | null;
};

export class LlamaCallError extends Error {
  readonly retryable: boolean;
  readonly code: string;

  constructor(code: string, retryable: boolean) {
    super(code);
    this.name = "LlamaCallError";
    this.code = code;
    this.retryable = retryable;
  }
}

export type LlamaRemote = {
  uploadFile(input: { bytes: Uint8Array; mediaType: string; filename: string; idempotencyKey: string }): Promise<{ id: string }>;
  startParse(fileId: string, idempotencyKey: string): Promise<{ id: string }>;
  getParse(jobId: string): Promise<{ status: string }>;
  startSplit(fileId: string, idempotencyKey: string): Promise<{ id: string }>;
  getSplit(jobId: string): Promise<unknown>;
  startClassify(input: { fileId: string; pages: string; idempotencyKey: string }): Promise<{ id: string }>;
  getClassify(jobId: string): Promise<unknown>;
  startExtract(input: { fileId: string; pages: string; schema: Record<string, unknown>; idempotencyKey: string }): Promise<{ id: string }>;
  getExtract(jobId: string): Promise<unknown>;
  createDirectory(name: string, idempotencyKey: string): Promise<{ id: string }>;
  addDirectoryFile(directoryId: string, fileId: string, idempotencyKey: string): Promise<{ directoryFileId: string }>;
  createIndex(directoryId: string, idempotencyKey: string): Promise<{ id: string; status: string }>;
  syncIndex(indexId: string, idempotencyKey: string): Promise<void>;
  getIndex(indexId: string): Promise<{ status: string; body?: unknown }>;
  /** GET /api/v2/parse, filtered to this file. Used so a side-effect parse job can be deleted later. */
  listParseJobs(fileId: string, parseJobId: string | null): Promise<string[]>;
};

const POLL_SECONDS = 20;

function pagesOf(segment: SegmentProgress): string {
  return segment.pageStart === segment.pageEnd ? String(segment.pageStart) : `${segment.pageStart}-${segment.pageEnd}`;
}

function cloneProgress(progress: JobProgress, segments?: SegmentProgress[]): JobProgress {
  return { ...progress, ...(segments ? { segments } : {}) };
}

function sectionDrafts(segments: SegmentProgress[]): SectionDraft[] {
  return segments
    .filter((segment) => segment.documentType)
    .map((segment) => ({
      index: segment.index,
      documentType: segment.documentType as LlamaDocumentType,
      confidence: segment.confidence ?? null,
      pageStart: segment.pageStart,
      pageEnd: segment.pageEnd,
      reasoning: segment.reasoning ?? null,
    }));
}

function withParseIds(progress: JobProgress, payload: unknown): JobProgress {
  const found = collectParseJobIds(payload);
  if (!found.length && progress.parseJobId) return progress;
  const ids = new Set(progress.parseJobIds ?? []);
  if (progress.parseJobId) ids.add(progress.parseJobId);
  for (const id of found) ids.add(id);
  return { ...progress, parseJobIds: [...ids] };
}

/** Classify, Extract, and Split accept a completed parse job and then do not start another parse. */
function sourceId(progress: JobProgress, fileId: string): string {
  return progress.parseJobId ?? fileId;
}

function directoryName(job: PipelineJob): string {
  const org = job.organizationId.replace(/-/g, "");
  const person = job.personId.replace(/-/g, "");
  return `cv-${org}-${person}`.slice(0, 80);
}

/**
 * One LlamaCloud call, then stop. The cron runs this again on the next minute.
 * Pending remote jobs are polled. Ids already stored are not created again.
 */
export async function advanceJob(job: PipelineJob, remote: LlamaRemote, bytes: Uint8Array | null): Promise<LlamaPatch> {
  const progress = job.progress;
  const fileId = progress.fileId;

  if (!fileId) {
    if (!bytes) throw new LlamaCallError("file_unavailable", true);
    const uploaded = await remote.uploadFile({
      bytes,
      mediaType: job.mediaType,
      filename: job.filename,
      idempotencyKey: `${job.id}:upload`,
    });
    return { stage: "parsing", progress: { ...progress, fileId: uploaded.id }, file: { fileId: uploaded.id }, retrySeconds: 0 };
  }

  if (job.stage === "parsing" || job.stage === "queued") {
    if (!progress.parseJobId) {
      const started = await remote.startParse(fileId, `${job.id}:parse`);
      return {
        stage: "parsing",
        progress: { ...progress, parseJobId: started.id, parseJobIds: [started.id] },
        retrySeconds: POLL_SECONDS,
      };
    }
    const parsed = remoteStatus((await remote.getParse(progress.parseJobId)).status);
    if (parsed === "pending") return { stage: "parsing", retrySeconds: POLL_SECONDS };
    if (parsed === "failed") return { stage: "failed", error: "parse_failed" };
    if (job.mediaType !== "application/pdf") {
      const segments: SegmentProgress[] = [{ index: 0, pageStart: 1, pageEnd: 1 }];
      return { stage: "classifying", progress: { ...progress, segments }, retrySeconds: 0 };
    }
    return { stage: "splitting", retrySeconds: 0 };
  }

  if (job.stage === "splitting") {
    if (!progress.splitJobId) {
      const started = await remote.startSplit(sourceId(progress, fileId), `${job.id}:split`);
      return { stage: "splitting", progress: { ...progress, splitJobId: started.id }, retrySeconds: POLL_SECONDS };
    }
    const body = await remote.getSplit(progress.splitJobId);
    const status = remoteStatus((body as { status?: string }).status);
    if (status === "pending") return { stage: "splitting", retrySeconds: POLL_SECONDS };
    if (status === "failed") return { stage: "failed", error: "split_failed" };
    const read = readSplitSegments(body);
    const segments: SegmentProgress[] = (read.length ? read : [{ pageStart: 1, pageEnd: 1, category: null }]).map((segment, index) => ({
      index,
      pageStart: segment.pageStart,
      pageEnd: segment.pageEnd,
    }));
    return { stage: "classifying", progress: { ...withParseIds(progress, body), segments }, retrySeconds: 0 };
  }

  const segments = progress.segments ?? [];
  if (job.stage === "classifying") {
    const open = segments.find((segment) => !segment.documentType);
    if (!open) {
      return { stage: "extracting", sections: sectionDrafts(segments), retrySeconds: 0 };
    }
    if (!open.classifyJobId) {
      const started = await remote.startClassify({
        fileId: sourceId(progress, fileId),
        pages: pagesOf(open),
        idempotencyKey: `${job.id}:classify:${open.index}`,
      });
      const next = segments.map((segment) => (segment.index === open.index ? { ...segment, classifyJobId: started.id } : segment));
      return { stage: "classifying", progress: cloneProgress(progress, next), retrySeconds: POLL_SECONDS };
    }
    const body = (await remote.getClassify(open.classifyJobId)) as {
      status?: string;
      result?: { type?: string; category?: string; confidence?: number; reasoning?: string };
    };
    const status = remoteStatus(body.status);
    if (status === "pending") return { stage: "classifying", retrySeconds: POLL_SECONDS };
    const result = body.result;
    const label = result?.type ?? result?.category;
    const documentType = status === "done" && label ? asLlamaDocumentType(label) : "other";
    const schema = extractSchema(documentType);
    const next = segments.map((segment) =>
      segment.index === open.index
        ? {
            ...segment,
            documentType,
            confidence: typeof result?.confidence === "number" ? result.confidence : undefined,
            reasoning: typeof result?.reasoning === "string" ? result.reasoning.slice(0, 500) : undefined,
            extracted: schema == null,
          }
        : segment,
    );
    const finished = next.every((segment) => segment.documentType);
    return {
      stage: finished ? "extracting" : "classifying",
      progress: cloneProgress(withParseIds(progress, body), next),
      ...(finished ? { sections: sectionDrafts(next) } : {}),
      retrySeconds: finished ? 0 : POLL_SECONDS,
    };
  }

  if (job.stage === "extracting") {
    const open = segments.find((segment) => segment.documentType && !segment.extracted);
    if (!open || !open.documentType) {
      return { stage: "indexing", retrySeconds: 0 };
    }
    const schema = extractSchema(open.documentType);
    const kind = suggestionKind(open.documentType);
    if (!schema || !kind) {
      const next = segments.map((segment) => (segment.index === open.index ? { ...segment, extracted: true } : segment));
      return { stage: "extracting", progress: cloneProgress(progress, next), retrySeconds: 0 };
    }
    if (!open.extractJobId) {
      const started = await remote.startExtract({
        fileId: sourceId(progress, fileId),
        pages: pagesOf(open),
        schema,
        idempotencyKey: `${job.id}:extract:${open.index}`,
      });
      const next = segments.map((segment) => (segment.index === open.index ? { ...segment, extractJobId: started.id } : segment));
      return { stage: "extracting", progress: cloneProgress(progress, next), retrySeconds: POLL_SECONDS };
    }
    const body = await remote.getExtract(open.extractJobId);
    const status = remoteStatus((body as { status?: string }).status);
    if (status === "pending") return { stage: "extracting", retrySeconds: POLL_SECONDS };
    const fields = status === "done" ? readExtractFields(body) : [];
    if (status === "done") {
      const seen = new Set(fields.map((field) => field.field));
      const properties = schema.properties;
      if (properties && typeof properties === "object" && !Array.isArray(properties)) {
        for (const key of Object.keys(properties)) {
          if (!isLlamaFieldKey(key) || seen.has(key)) continue;
          fields.push({ field: key, value: "", page: null, quote: null, confidence: null, needsReview: true });
        }
      }
    }
    const next = segments.map((segment) => (segment.index === open.index ? { ...segment, extracted: true } : segment));
    const suggestions: SuggestionDraft[] = fields.map((field) => ({
      sectionIndex: open.index,
      kind,
      field: field.field,
      value: field.value,
      page: field.page,
      quote: field.quote,
      needsReview: field.needsReview,
    }));
    const finished = next.every((segment) => segment.extracted || !segment.documentType);
    return {
      stage: finished ? "indexing" : "extracting",
      progress: cloneProgress(withParseIds(progress, body), next),
      suggestions,
      retrySeconds: finished ? 0 : POLL_SECONDS,
    };
  }

  if (job.stage === "indexing") {
    const directoryId = progress.directoryId ?? job.directoryId;
    if (!directoryId) {
      const created = await remote.createDirectory(directoryName(job), `${job.organizationId}:${job.personId}:directory`);
      return {
        stage: "indexing",
        progress: { ...progress, directoryId: created.id },
        index: { directoryId: created.id },
        retrySeconds: 0,
      };
    }
    if (!progress.directoryFileId) {
      const added = await remote.addDirectoryFile(directoryId, fileId, `${job.id}:directory-file`);
      return {
        stage: "indexing",
        progress: { ...progress, directoryId, directoryFileId: added.directoryFileId },
        file: { fileId, directoryFileId: added.directoryFileId },
        retrySeconds: 0,
      };
    }
    const indexId = progress.indexId ?? job.indexId;
    if (!indexId) {
      const created = await remote.createIndex(directoryId, `${job.organizationId}:${job.personId}:index`);
      return {
        stage: "indexing",
        progress: { ...progress, directoryId, indexId: created.id },
        index: { directoryId, indexId: created.id, indexStatus: created.status },
        retrySeconds: POLL_SECONDS,
      };
    }
    if (!progress.indexId) {
      await remote.syncIndex(indexId, `${job.id}:sync`);
      return {
        stage: "indexing",
        progress: { ...progress, directoryId, indexId },
        index: { directoryId, indexId, indexStatus: "syncing" },
        retrySeconds: POLL_SECONDS,
      };
    }
    if (!progress.indexReady) {
      const current = await remote.getIndex(indexId);
      const status = remoteStatus(current.status);
      if (status === "failed") return { stage: "failed", error: "index_failed" };
      if (status !== "done") return { stage: "indexing", progress: withParseIds(progress, current.body), retrySeconds: POLL_SECONDS };
      return {
        stage: "indexing",
        progress: { ...withParseIds(progress, current.body), directoryId, indexId, indexReady: true },
        index: { directoryId, indexId, indexStatus: "ready" },
        retrySeconds: 0,
      };
    }
    const listed = await remote.listParseJobs(fileId, progress.parseJobId ?? null);
    const parseJobIds = [...new Set([...(progress.parseJobIds ?? []), ...listed])];
    return {
      stage: "ready",
      progress: { ...progress, directoryId, indexId, sideParseChecked: true, parseJobIds },
      index: { directoryId, indexId, indexStatus: "ready" },
      retrySeconds: 0,
    };
  }

  return { retrySeconds: POLL_SECONDS };
}

export { LLAMA_DOCUMENT_RULES };

import { LlamaCallError, advanceJob, type LlamaPatch, type LlamaRemote, type PipelineJob } from "@/modules/llama/pipeline";

export type ClaimedJob = PipelineJob & {
  storageBucket: string;
  storageKey: string;
  byteSize: number;
};

export type ClaimedPurge = {
  id: string;
  kind: "file" | "index";
  /** A storage step, or `extract|classify|parse|split:` plus the remote job id. */
  step: string;
  fileId: string | null;
  directoryId: string | null;
  directoryFileId: string | null;
  indexId: string | null;
};

type RpcResult = { data: unknown; error: { message: string } | null };

export type LlamaRunnerDeps = {
  claimJobs: (limit: number) => Promise<RpcResult>;
  saveJob: (jobId: string, patch: LlamaPatch) => Promise<RpcResult>;
  claimPurges: (limit: number) => Promise<RpcResult>;
  finishPurge: (purgeId: string, step: string, error: string | null) => Promise<RpcResult>;
  syncPurges: () => Promise<RpcResult>;
  download: (bucket: string, key: string) => Promise<Uint8Array | null>;
  remote: LlamaRemote & {
    deleteDirectoryFile(directoryId: string, directoryFileId: string): Promise<void>;
    deleteFile(fileId: string): Promise<void>;
    deleteIndex(indexId: string): Promise<void>;
    deleteDirectory(directoryId: string): Promise<void>;
    deleteRemoteJob(kind: "extract" | "classify" | "parse" | "split", id: string): Promise<void>;
    syncIndex(indexId: string, idempotencyKey: string): Promise<void>;
  };
};

export type LlamaRunSummary = {
  disabled: boolean;
  jobs: number;
  advanced: number;
  failed: number;
  purges: number;
  purged: number;
};

function list(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object");
}

function text(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

export function readClaimedJobs(value: unknown): ClaimedJob[] {
  return list(value).flatMap((row) => {
    const id = text(row.job_id);
    const organizationId = text(row.organization_id);
    const personId = text(row.person_id);
    const mediaType = text(row.media_type);
    const filename = text(row.filename);
    const stage = text(row.stage);
    const bucket = text(row.storage_bucket);
    const key = text(row.storage_key);
    if (!id || !organizationId || !personId || !mediaType || !filename || !stage || !bucket || !key) return [];
    const progress = row.progress && typeof row.progress === "object" && !Array.isArray(row.progress) ? row.progress : {};
    return [
      {
        id,
        organizationId,
        personId,
        mediaType,
        filename,
        stage: stage as ClaimedJob["stage"],
        progress: progress as ClaimedJob["progress"],
        directoryId: text(row.directory_id),
        indexId: text(row.index_id),
        storageBucket: bucket,
        storageKey: key,
        byteSize: typeof row.byte_size === "number" ? row.byte_size : 0,
      },
    ];
  });
}

export function readClaimedPurges(value: unknown): ClaimedPurge[] {
  return list(value).flatMap((row) => {
    const id = text(row.purge_id);
    const kind = text(row.kind);
    const step = text(row.step);
    if (!id || (kind !== "file" && kind !== "index") || !step) return [];
    return [
      {
        id,
        kind,
        step,
        fileId: text(row.file_id),
        directoryId: text(row.directory_id),
        directoryFileId: text(row.directory_file_id),
        indexId: text(row.index_id),
      },
    ];
  });
}

export function retrySeconds(attempt: number): number {
  const step = Math.min(Math.max(attempt, 1), 6);
  return Math.min(60 * 2 ** (step - 1), 1800);
}

async function runPurgeStep(purge: ClaimedPurge, remote: LlamaRunnerDeps["remote"]): Promise<void> {
  const remoteJob = /^(extract|classify|parse|split):([A-Za-z0-9_-]+)$/.exec(purge.step);
  if (remoteJob) {
    const kind = remoteJob[1] as "extract" | "classify" | "parse" | "split";
    await remote.deleteRemoteJob(kind, remoteJob[2]);
    return;
  }
  switch (purge.step) {
    case "directory_file":
      if (purge.directoryId && purge.directoryFileId) await remote.deleteDirectoryFile(purge.directoryId, purge.directoryFileId);
      return;
    case "file":
      if (purge.fileId) await remote.deleteFile(purge.fileId);
      return;
    case "sync":
      if (purge.indexId) await remote.syncIndex(purge.indexId, `${purge.id}:purge-sync`);
      return;
    case "index":
      if (purge.indexId) await remote.deleteIndex(purge.indexId);
      return;
    case "directory":
      if (purge.directoryId) await remote.deleteDirectory(purge.directoryId);
      return;
    case "done":
      return;
    default:
      throw new LlamaCallError("unknown_purge_step", false);
  }
}

/**
 * Each claimed job makes at most one LlamaCloud call (the upload step also downloads the
 * file from storage first). Purges make one delete or sync call. Nothing sleeps.
 * With no API key the caller should not invoke this: pass configured false and it does not claim.
 */
export async function runLlamaBatch(deps: LlamaRunnerDeps, options: { configured: boolean; limit?: number } = { configured: true }): Promise<LlamaRunSummary> {
  const summary: LlamaRunSummary = { disabled: !options.configured, jobs: 0, advanced: 0, failed: 0, purges: 0, purged: 0 };
  if (!options.configured) return summary;
  const limit = options.limit ?? 3;
  await deps.syncPurges();
  const claimed = await deps.claimJobs(limit);
  const jobs = claimed.error ? [] : readClaimedJobs(claimed.data);
  summary.jobs = jobs.length;
  let unauthorized = false;
  for (const job of jobs) {
    try {
      const needsBytes = !job.progress.fileId;
      const bytes = needsBytes ? await deps.download(job.storageBucket, job.storageKey) : null;
      if (needsBytes && (!bytes || bytes.byteLength === 0 || (job.byteSize > 0 && bytes.byteLength !== job.byteSize))) {
        await deps.saveJob(job.id, { error: "file_unavailable" });
        summary.failed += 1;
        continue;
      }
      const patch = await advanceJob(job, deps.remote, bytes);
      await deps.saveJob(job.id, patch);
      summary.advanced += 1;
    } catch (error) {
      const retryable = error instanceof LlamaCallError ? error.retryable : true;
      const code = error instanceof LlamaCallError ? error.code : "worker_error";
      if (!retryable || code === "unauthorized") {
        await deps.saveJob(job.id, { stage: "failed", error: code });
      } else {
        await deps.saveJob(job.id, { error: code });
      }
      summary.failed += 1;
      if (code === "unauthorized") {
        unauthorized = true;
        break;
      }
    }
  }
  if (unauthorized) return summary;

  const purges = await deps.claimPurges(limit);
  const rows = purges.error ? [] : readClaimedPurges(purges.data);
  summary.purges = rows.length;
  for (const purge of rows) {
    try {
      await runPurgeStep(purge, deps.remote);
      await deps.finishPurge(purge.id, purge.step, null);
      summary.purged += 1;
    } catch (error) {
      const code = error instanceof LlamaCallError ? error.code : "worker_error";
      await deps.finishPurge(purge.id, purge.step, code);
    }
  }
  return summary;
}

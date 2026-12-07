import { NextResponse } from "next/server";
import { emailRuntimeConfig } from "@/lib/email/env";
import { createServiceClient } from "@/lib/supabase/service";
import { bearerToken, cronBearerAuthorized } from "@/modules/email/cron-auth";
import { llamaCloudConfig } from "@/modules/llama/config";
import { createLlamaRemote } from "@/modules/llama/http";
import { runLlamaBatch } from "@/modules/llama/runner";
import type { LlamaPatch } from "@/modules/llama/pipeline";

/**
 * Polls LlamaParse for documents the firm has opted in to send, and deletes remote files
 * after retention removes the stored object. One LlamaCloud call per job. The Worker does
 * not wait out a provider job: the next minute polls again. No API key answers 200 and
 * sends nothing.
 */
export async function POST(request: Request) {
  const config = emailRuntimeConfig();
  if (!config.dispatchSecret || !config.serviceKey) {
    return NextResponse.json({ error: "The document reading runner is not configured." }, { status: 503 });
  }
  if (!(await cronBearerAuthorized(bearerToken(request), config))) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  const llama = llamaCloudConfig();
  if (!llama.configured) {
    return NextResponse.json({ disabled: true, jobs: 0, purges: 0 });
  }
  try {
    const service = createServiceClient();
    const rpc = (service as unknown as {
      rpc: (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
    }).rpc;
    const remote = createLlamaRemote({ apiKey: llama.apiKey, baseUrl: llama.baseUrl });
    const summary = await runLlamaBatch({
      claimJobs: (limit) => rpc("service_claim_llama_jobs", { p_limit: limit }),
      saveJob: (jobId, patch: LlamaPatch) => rpc("service_save_llama_job", { p_job_id: jobId, p_patch: patch as unknown as Record<string, unknown> }),
      claimPurges: (limit) => rpc("service_claim_llama_purges", { p_limit: limit }),
      finishPurge: (purgeId, step, error) =>
        rpc("service_finish_llama_purge", { p_purge_id: purgeId, p_step: step, p_error: error }),
      syncPurges: () => rpc("service_sync_llama_purges"),
      download: async (bucket, key) => {
        const downloaded = await service.storage.from(bucket).download(key);
        if (downloaded.error || !downloaded.data) return null;
        return new Uint8Array(await downloaded.data.arrayBuffer());
      },
      remote,
    });
    return NextResponse.json(summary);
  } catch {
    return NextResponse.json({ error: "The document reading runner failed." }, { status: 500 });
  }
}

"use server";

import { citedAnswer, scopeCitations, type IndexedFile } from "@/modules/llama/answers";
import { llamaCloudConfig } from "@/modules/llama/config";
import { createLlamaRemote } from "@/modules/llama/http";
import { verifyTotpCode } from "@/lib/auth/verify-totp";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/tenant/context";

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;

function clientRpc(supabase: unknown): Rpc {
  return (supabase as { rpc: Rpc }).rpc.bind(supabase);
}

async function staffClient(organizationId: string, code: string | null): Promise<{ error: string } | { rpc: Rpc }> {
  if (!isUuid(organizationId)) return { error: "Choose a firm." };
  const supabase = await createClient({ organizationId });
  const { data: claims } = await supabase.auth.getClaims();
  if (!claims?.claims?.sub) return { error: "Sign in first." };
  if (code != null) {
    const verified = await verifyTotpCode(supabase, code);
    if (!verified.ok) return { error: verified.error };
  }
  return { rpc: clientRpc(supabase) };
}

function messageOf(error: { message: string } | null, fallback: string): string {
  const text = error?.message ?? "";
  if (/already reviewed/i.test(text)) return "That reading was already reviewed.";
  if (/not searchable/i.test(text)) return "This client's documents are not searchable yet.";
  if (/off for this firm/i.test(text)) return "Document reading is off for this firm.";
  if (/too many questions/i.test(text)) return "Too many questions this hour. Try again later.";
  if (/passport|expiry|country|number|name needs|two-letter/i.test(text)) return text.replace(/^.*ERROR:\s*/, "").slice(0, 240);
  if (/step-up|document reading denied|permission denied/i.test(text)) return "You can’t change that reading.";
  return fallback;
}

export async function setLlamaCloudFirm(input: { organizationId: string; enabled: boolean; reason: string; code: string }) {
  const session = await staffClient(input.organizationId, input.code);
  if ("error" in session) return session;
  const { error } = await session.rpc("set_llama_cloud_firm", { p_enabled: input.enabled, p_reason: input.reason });
  if (error) return { error: messageOf(error, "Document reading was not changed.") };
  return { ok: true as const };
}

export async function reviewLlamaSuggestion(input: { organizationId: string; suggestionId: string; decision: "accepted" | "rejected"; code: string }) {
  if (!isUuid(input.suggestionId)) return { error: "Choose a reading." };
  const session = await staffClient(input.organizationId, input.code);
  if ("error" in session) return session;
  const { error } = await session.rpc("review_llama_suggestion", { p_suggestion_id: input.suggestionId, p_decision: input.decision });
  if (error) return { error: messageOf(error, "That figure was not saved.") };
  return { ok: true as const };
}

export async function reviewLlamaSection(input: { organizationId: string; sectionId: string; decision: "accepted" | "rejected"; code: string }) {
  if (!isUuid(input.sectionId)) return { error: "Choose a reading." };
  const session = await staffClient(input.organizationId, input.code);
  if ("error" in session) return session;
  const { error } = await session.rpc("review_llama_section", { p_section_id: input.sectionId, p_decision: input.decision });
  if (error) return { error: messageOf(error, "That document type was not saved.") };
  return { ok: true as const };
}

export async function acceptLlamaProfile(input: { organizationId: string; sectionId: string; code: string }) {
  if (!isUuid(input.sectionId)) return { error: "Choose a reading." };
  const session = await staffClient(input.organizationId, input.code);
  if ("error" in session) return session;
  const { data, error } = await session.rpc("accept_llama_profile", { p_section_id: input.sectionId });
  if (error) return { error: messageOf(error, "The profile was not changed.") };
  const body = data && typeof data === "object" ? (data as { birth_conflict?: boolean; birth_updated?: boolean }) : {};
  return { ok: true as const, birthConflict: body.birth_conflict === true, birthUpdated: body.birth_updated === true };
}

export async function askLlamaDocuments(input: { organizationId: string; matterId: string; personId: string; question: string }) {
  if (!isUuid(input.matterId) || !isUuid(input.personId)) return { error: "Choose a client." };
  const question = input.question.trim();
  if (question.length < 1 || question.length > 1000) return { error: "Ask a question of 1 to 1000 characters." };
  const session = await staffClient(input.organizationId, null);
  if ("error" in session) return session;
  const prepared = await session.rpc("llama_prepare_query", {
    p_person_id: input.personId,
    p_matter_id: input.matterId,
    p_question: question,
  });
  if (prepared.error) return { error: messageOf(prepared.error, "That question was not sent.") };
  const body = prepared.data && typeof prepared.data === "object" ? (prepared.data as Record<string, unknown>) : {};
  if (body.already === true) {
    return { ok: true as const, answer: typeof body.answer === "string" ? body.answer : "" };
  }
  const config = llamaCloudConfig();
  if (!config.configured) return { error: "Document reading is not configured." };
  const indexId = typeof body.index_id === "string" ? body.index_id : "";
  const queryId = typeof body.query_id === "string" ? body.query_id : "";
  const files: IndexedFile[] = Array.isArray(body.files)
    ? body.files.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const row = item as { directory_file_id?: string; version_id?: string };
        if (!row.directory_file_id || !row.version_id) return [];
        return [{ directoryFileId: row.directory_file_id, versionId: row.version_id, filename: "" }];
      })
    : [];
  if (!indexId || !queryId) return { error: "This client's documents are not searchable yet." };
  try {
    const remote = createLlamaRemote({ apiKey: config.apiKey, baseUrl: config.baseUrl });
    const asked = await remote.ask(indexId, question);
    const citations = scopeCitations(asked.chunks, files);
    const answer = citedAnswer(asked.answer, citations);
    const completed = await session.rpc("llama_complete_query", {
      p_query_id: queryId,
      p_answer: answer,
      p_citations: citations.map((item) => ({
        version_id: item.versionId,
        page_start: item.pageStart,
        page_end: item.pageEnd,
        quote: item.quote,
      })),
    });
    if (completed.error) return { error: messageOf(completed.error, "The answer could not be saved.") };
    const saved = completed.data && typeof completed.data === "object" ? (completed.data as { answer?: string }) : {};
    return { ok: true as const, answer: saved.answer ?? answer };
  } catch {
    await session.rpc("llama_complete_query", { p_query_id: queryId, p_answer: "", p_citations: [] });
    return { error: "The document search did not answer. Nothing was taken from another client." };
  }
}

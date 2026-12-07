import "server-only";

import { checklistGaps, type ChecklistRequest, type ClassifiedSection } from "@/modules/llama/checklist";
import { passportExpiry } from "@/modules/llama/expiry";
import type { LlamaReviewData } from "@/modules/llama/review";
import { LLAMA_FIELD_LABEL, LLAMA_TYPE_LABEL, asLlamaDocumentType, isLlamaFieldKey } from "@/modules/llama/types";

type RpcClient = {
  rpc: (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
};

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function rows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.flatMap((item) => (record(item) ? [record(item) as Record<string, unknown>] : [])) : [];
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function statusOf(value: unknown): "suggested" | "needs_review" | "accepted" | "rejected" {
  if (value === "accepted" || value === "rejected" || value === "needs_review") return value;
  return "suggested";
}

function sectionStatusOf(value: unknown): "suggested" | "accepted" | "rejected" {
  if (value === "accepted" || value === "rejected") return value;
  return "suggested";
}

function pages(start: unknown, end: unknown): string {
  const from = typeof start === "number" ? start : null;
  const to = typeof end === "number" ? end : from;
  if (from == null || to == null) return "Page not cited";
  return from === to ? `Page ${from}` : `Pages ${from}–${to}`;
}

function citation(page: unknown, quote: unknown): string {
  const where = typeof page === "number" ? `Page ${page}` : "Page not cited";
  const snippet = text(quote);
  return snippet ? `${where} · “${snippet}”` : where;
}

export async function loadLlamaReview(
  supabase: RpcClient,
  input: {
    organizationId: string;
    matterId: string;
    role: string;
    today: string;
    requests: ChecklistRequest[];
    personName: (personId: string) => string;
  },
): Promise<LlamaReviewData | null> {
  const { data, error } = await supabase.rpc("llama_matter_review", { p_matter_id: input.matterId });
  if (error || !data) return null;
  const body = record(data);
  if (!body) return null;
  const sectionRows = rows(body.sections);
  const suggestionRows = rows(body.suggestions);
  const classified: ClassifiedSection[] = sectionRows.map((section) => ({
    id: text(section.id),
    personId: text(section.person_id),
    documentType: text(section.document_type),
    status: text(section.status),
  }));
  const gaps = checklistGaps(input.requests, classified).map((gap) => ({
    requestId: gap.requestId,
    personName: input.personName(gap.personId),
    purpose: gap.purpose,
    state: gap.state,
  }));
  const sections = sectionRows.map((section) => {
    const type = asLlamaDocumentType(text(section.document_type));
    const confidence = typeof section.confidence === "number" ? `${Math.round(section.confidence * 100)}%` : "—";
    return {
      id: text(section.id),
      personName: input.personName(text(section.person_id)),
      typeLabel: LLAMA_TYPE_LABEL[type],
      pages: pages(section.page_start, section.page_end),
      confidence,
      status: sectionStatusOf(section.status),
      reasoning: text(section.reasoning) || null,
    };
  });
  const bySection = new Map<string, LlamaReviewData["identity"][number]>();
  const figures: LlamaReviewData["figures"] = [];
  for (const suggestion of suggestionRows) {
    const field = text(suggestion.field_key);
    if (!isLlamaFieldKey(field)) continue;
    const section = sectionRows.find((item) => item.id === suggestion.section_id);
    const type = asLlamaDocumentType(text(section?.document_type));
    const row = {
      id: text(suggestion.id),
      label: LLAMA_FIELD_LABEL[field],
      value: text(suggestion.value),
      citation: citation(suggestion.page, suggestion.quote),
      status: statusOf(suggestion.status),
    };
    if (suggestion.kind === "identity") {
      const sectionId = text(suggestion.section_id);
      const group = bySection.get(sectionId) ?? {
        sectionId,
        personName: input.personName(text(suggestion.person_id)),
        typeLabel: LLAMA_TYPE_LABEL[type],
        fields: [],
      };
      group.fields.push({
        ...row,
        expiry: field === "expires_on" ? passportExpiry(row.value, input.today) : null,
      });
      bySection.set(sectionId, group);
    } else if (suggestion.kind === "financial") {
      figures.push({ ...row, personName: input.personName(text(suggestion.person_id)) });
    }
  }
  const answers = rows(body.queries).map((query) => ({
    id: text(query.id),
    personName: input.personName(text(query.person_id)),
    question: text(query.question),
    answer: text(query.answer),
    citations: rows(query.citations).map((item) => ({
      filename: text(item.filename) || "Document",
      pages: pages(item.page_start, item.page_end),
      quote: text(item.quote),
    })),
  }));
  return {
    organizationId: input.organizationId,
    matterId: input.matterId,
    globalEnabled: body.global_enabled === true,
    firmEnabled: body.firm_enabled === true,
    effective: body.effective === true,
    owner: input.role === "firm_owner",
    gaps,
    sections,
    identity: [...bySection.values()],
    figures,
    people: rows(body.people).map((person) => ({
      id: text(person.id),
      name: text(person.name),
      indexReady: person.index_ready === true,
    })),
    answers,
  };
}

import { asLlamaDocumentType, type LlamaDocumentType } from "@/modules/llama/types";

/**
 * Maps a checklist purpose (document_requests.purpose, or a checklist template item's purpose)
 * onto a document type. The match is a reading aid. It does not fulfil the request.
 */
const PURPOSE: Record<Exclude<LlamaDocumentType, "other">, RegExp> = {
  passport: /\bpassports?\b/i,
  national_id: /\b(national id|identity card|photo id|driver'?s? licen[cs]e|pr card|permanent resident card)\b/i,
  bank_statement: /\b(bank statements?|proof of funds|account statements?)\b/i,
  pay_stub: /\b(pay ?stubs?|payslips?|pay slips?|earnings statements?)\b/i,
  language_test: /\b(ielts|celpip|tef|tcf|language tests?|language exams?)\b/i,
};

export function purposeDocumentType(purpose: string): LlamaDocumentType | null {
  const found = (Object.keys(PURPOSE) as Exclude<LlamaDocumentType, "other">[]).find((type) => PURPOSE[type].test(purpose));
  return found ?? null;
}

export type ChecklistRequest = {
  id: string;
  personId: string;
  purpose: string;
  /** document_requests.status. Cancelled rows should already be excluded by the caller. */
  status: string;
};

export type ClassifiedSection = {
  id: string;
  personId: string;
  documentType: string;
  /** suggested sections still count as "a reading found this". Rejected ones do not. */
  status: string;
};

export type ChecklistGap = {
  requestId: string;
  personId: string;
  purpose: string;
  documentType: LlamaDocumentType;
  state: "missing" | "needs_review";
  sectionId: string | null;
};

/**
 * Open checklist rows with no accepted reading of that type are missing.
 * A suggested reading is needs_review, not a fulfilled request.
 */
export function checklistGaps(requests: ChecklistRequest[], sections: ClassifiedSection[]): ChecklistGap[] {
  const gaps: ChecklistGap[] = [];
  for (const request of requests) {
    if (request.status !== "open") continue;
    const expected = purposeDocumentType(request.purpose);
    if (!expected) continue;
    const matches = sections.filter(
      (section) =>
        section.personId === request.personId &&
        section.status !== "rejected" &&
        asLlamaDocumentType(section.documentType) === expected,
    );
    if (matches.some((section) => section.status === "accepted")) continue;
    const suggested = matches.find((section) => section.status === "suggested");
    gaps.push({
      requestId: request.id,
      personId: request.personId,
      purpose: request.purpose,
      documentType: expected,
      state: suggested ? "needs_review" : "missing",
      sectionId: suggested?.id ?? null,
    });
  }
  return gaps;
}

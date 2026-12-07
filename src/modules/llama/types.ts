/**
 * LlamaParse document pipeline (Parse, Split, Classify, Extract, Index).
 * Types and the allow-lists the worker and the database both enforce.
 * Suggested values stay suggestions until a person accepts them.
 */

export const LLAMA_DOCUMENT_TYPES = [
  "passport",
  "national_id",
  "bank_statement",
  "pay_stub",
  "language_test",
  "other",
] as const;

export type LlamaDocumentType = (typeof LLAMA_DOCUMENT_TYPES)[number];

export const LLAMA_PIPELINE_STAGES = [
  "queued",
  "parsing",
  "splitting",
  "classifying",
  "extracting",
  "indexing",
  "ready",
  "failed",
] as const;

export type LlamaPipelineStage = (typeof LLAMA_PIPELINE_STAGES)[number];

/** Clean files the worker will send. HEIC is stored by Casevoya and is not sent. */
export const LLAMA_MEDIA_TYPES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
] as const;

export const LLAMA_MAX_BYTES = 20 * 1024 * 1024;
export const LLAMA_MAX_ATTEMPTS = 8;
/** A review flag, not an immigration rule. Six months is the window staff see. */
export const PASSPORT_EXPIRY_WARNING_DAYS = 183;
/**
 * Live Extract on 2026-12-07 returned a bank-statement period as "" with confidence 0.66 and no
 * citation, and a correct closing balance at 0.79. Below this, the field is missing and needs
 * a person, not a value to save.
 */
export const LLAMA_MIN_FIELD_CONFIDENCE = 0.75;

export const IDENTITY_FIELDS = [
  "given_names",
  "family_name",
  "date_of_birth",
  "nationality",
  "document_number",
  "issuing_country",
  "issued_on",
  "expires_on",
] as const;

export const BANK_FIELDS = [
  "account_holder",
  "institution",
  "period_start",
  "period_end",
  "closing_balance",
  "average_balance",
] as const;

export const PAY_FIELDS = [
  "employee_name",
  "employer",
  "pay_period_start",
  "pay_period_end",
  "gross_pay",
  "net_pay",
] as const;

export type LlamaFieldKey = (typeof IDENTITY_FIELDS)[number] | (typeof BANK_FIELDS)[number] | (typeof PAY_FIELDS)[number];

const FIELD_SET = new Set<string>([...IDENTITY_FIELDS, ...BANK_FIELDS, ...PAY_FIELDS]);

export function isLlamaDocumentType(value: string): value is LlamaDocumentType {
  return (LLAMA_DOCUMENT_TYPES as readonly string[]).includes(value);
}

export function asLlamaDocumentType(value: string): LlamaDocumentType {
  return isLlamaDocumentType(value) ? value : "other";
}

export function isLlamaFieldKey(value: string): value is LlamaFieldKey {
  return FIELD_SET.has(value);
}

export type LlamaRule = { type: LlamaDocumentType; description: string };

/** Classify rules and Split categories. Descriptions meet Classify's 10-character minimum. */
export const LLAMA_DOCUMENT_RULES: readonly LlamaRule[] = [
  {
    type: "passport",
    description: "A passport biodata page showing the holder, nationality, passport number, date of birth, and issue or expiry dates.",
  },
  {
    type: "national_id",
    description: "A national identity card, permanent resident card, or driver's licence used as photo identification.",
  },
  {
    type: "bank_statement",
    description: "A bank or credit-union statement naming the account holder, the institution, the period, and balances.",
  },
  {
    type: "pay_stub",
    description: "A pay stub or pay slip naming the employer, the employee, the pay period, and gross or net pay.",
  },
  {
    type: "language_test",
    description: "An IELTS, CELPIP, TEF, TCF, or other language-test result report.",
  },
  {
    type: "other",
    description: "A document that is not a passport, national ID, bank statement, pay stub, or language test.",
  },
];

export const LLAMA_FIELD_LABEL: Record<LlamaFieldKey, string> = {
  given_names: "Given names",
  family_name: "Family name",
  date_of_birth: "Date of birth",
  nationality: "Nationality",
  document_number: "Document number",
  issuing_country: "Issuing country",
  issued_on: "Issued on",
  expires_on: "Expires on",
  account_holder: "Account holder",
  institution: "Institution",
  period_start: "Period start",
  period_end: "Period end",
  closing_balance: "Closing balance",
  average_balance: "Average balance",
  employee_name: "Employee",
  employer: "Employer",
  pay_period_start: "Pay period start",
  pay_period_end: "Pay period end",
  gross_pay: "Gross pay",
  net_pay: "Net pay",
};

export const LLAMA_TYPE_LABEL: Record<LlamaDocumentType, string> = {
  passport: "Passport",
  national_id: "National ID",
  bank_statement: "Bank statement",
  pay_stub: "Pay stub",
  language_test: "Language test",
  other: "Other",
};

type JsonSchema = Record<string, unknown>;

function objectSchema(properties: Record<string, string>): JsonSchema {
  const entries = Object.entries(properties).map(([key, description]) => [key, { type: "string", description }]);
  return { type: "object", properties: Object.fromEntries(entries) };
}

export const IDENTITY_SCHEMA = objectSchema({
  given_names: "Given names printed on the document",
  family_name: "Family name printed on the document",
  date_of_birth: "Date of birth printed on the document, as YYYY-MM-DD",
  nationality: "Nationality or citizenship as a two-letter country code",
  document_number: "Passport or identity-document number, letters and digits only",
  issuing_country: "Issuing country as a two-letter country code",
  issued_on: "Issue date printed on the document, as YYYY-MM-DD",
  expires_on: "Expiry date printed on the document, as YYYY-MM-DD",
});

export const BANK_SCHEMA = objectSchema({
  account_holder: "Name of the account holder as printed",
  institution: "Bank or credit-union name as printed",
  period_start: "Statement period start as YYYY-MM-DD",
  period_end: "Statement period end as YYYY-MM-DD",
  closing_balance: "Closing balance, including the currency, as printed",
  average_balance: "Average balance, including the currency, as printed. Leave empty when the statement does not print one.",
});

export const PAY_SCHEMA = objectSchema({
  employee_name: "Employee name as printed on the pay stub",
  employer: "Employer name as printed on the pay stub",
  pay_period_start: "Pay period start as YYYY-MM-DD",
  pay_period_end: "Pay period end as YYYY-MM-DD",
  gross_pay: "Gross pay for the period, including the currency, as printed",
  net_pay: "Net pay for the period, including the currency, as printed",
});

/** Schema for Extract, or null when this type has no figure or identity fields. */
export function extractSchema(type: LlamaDocumentType): JsonSchema | null {
  switch (type) {
    case "passport":
    case "national_id":
      return IDENTITY_SCHEMA;
    case "bank_statement":
      return BANK_SCHEMA;
    case "pay_stub":
      return PAY_SCHEMA;
    case "language_test":
    case "other":
      return null;
    default: {
      const unreachable: never = type;
      return unreachable;
    }
  }
}

export function suggestionKind(type: LlamaDocumentType): "identity" | "financial" | null {
  switch (type) {
    case "passport":
    case "national_id":
      return "identity";
    case "bank_statement":
    case "pay_stub":
      return "financial";
    case "language_test":
    case "other":
      return null;
    default: {
      const unreachable: never = type;
      return unreachable;
    }
  }
}

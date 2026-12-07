/** What the matter Documents tab shows for LlamaParse. Synthetic fixtures use the same shape. */

export type LlamaExpiry = "expired" | "soon" | null;

export type LlamaFieldRow = {
  id: string;
  label: string;
  value: string;
  citation: string;
  expiry: LlamaExpiry;
  status: "suggested" | "needs_review" | "accepted" | "rejected";
};

export type LlamaIdentityGroup = {
  sectionId: string;
  personName: string;
  typeLabel: string;
  fields: LlamaFieldRow[];
};

export type LlamaFigureRow = {
  id: string;
  personName: string;
  label: string;
  value: string;
  citation: string;
  status: "suggested" | "needs_review" | "accepted" | "rejected";
};

export type LlamaSectionRow = {
  id: string;
  personName: string;
  typeLabel: string;
  pages: string;
  confidence: string;
  status: "suggested" | "accepted" | "rejected";
  reasoning: string | null;
};

export type LlamaGapRow = {
  requestId: string;
  personName: string;
  purpose: string;
  state: "missing" | "needs_review";
};

export type LlamaAnswerRow = {
  id: string;
  personName: string;
  question: string;
  answer: string;
  citations: { filename: string; pages: string; quote: string }[];
};

export type LlamaReviewData = {
  organizationId: string;
  matterId: string;
  globalEnabled: boolean;
  firmEnabled: boolean;
  effective: boolean;
  owner: boolean;
  gaps: LlamaGapRow[];
  sections: LlamaSectionRow[];
  identity: LlamaIdentityGroup[];
  figures: LlamaFigureRow[];
  people: { id: string; name: string; indexReady: boolean }[];
  answers: LlamaAnswerRow[];
};

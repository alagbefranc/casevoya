import type { LlamaReviewData } from "@/modules/llama/review";

/** Fictional review data for screenshots and the render test. Not a client record. */
export const LLAMA_REVIEW_FIXTURE: LlamaReviewData = {
  organizationId: "00000000-0000-4000-8000-000000000001",
  matterId: "00000000-0000-4000-8000-000000000002",
  globalEnabled: true,
  firmEnabled: true,
  effective: true,
  owner: true,
  gaps: [
    { requestId: "req-language", personName: "Alex Morgan", purpose: "IELTS result", state: "missing" },
    { requestId: "req-bank", personName: "Alex Morgan", purpose: "Bank statement", state: "needs_review" },
  ],
  sections: [
    {
      id: "section-passport",
      personName: "Alex Morgan",
      typeLabel: "Passport",
      pages: "Pages 1–1",
      confidence: "94%",
      status: "suggested",
      reasoning: "Biodata page with a passport number and an expiry date.",
    },
    {
      id: "section-bank",
      personName: "Alex Morgan",
      typeLabel: "Bank statement",
      pages: "Pages 2–3",
      confidence: "88%",
      status: "suggested",
      reasoning: "Statement pages naming an account holder and a closing balance.",
    },
  ],
  identity: [
    {
      sectionId: "section-passport",
      personName: "Alex Morgan",
      typeLabel: "Passport",
      fields: [
        { id: "field-given", label: "Given names", value: "Alex", citation: "Page 1 · “Given names / Prénoms ALEX”", expiry: null, status: "suggested" },
        { id: "field-family", label: "Family name", value: "Morgan", citation: "Page 1 · “Surname / Nom MORGAN”", expiry: null, status: "suggested" },
        { id: "field-birth", label: "Date of birth", value: "1992-04-03", citation: "Page 1 · “Date of birth 03 Apr 1992”", expiry: null, status: "suggested" },
        { id: "field-nation", label: "Nationality", value: "CA", citation: "Page 1 · “Nationality CANADIAN”", expiry: null, status: "suggested" },
        { id: "field-number", label: "Document number", value: "AB123456", citation: "Page 1 · “Passport no. AB123456”", expiry: null, status: "suggested" },
        { id: "field-issued", label: "Issued on", value: "2021-06-01", citation: "Page 1 · “Date of issue 01 Jun 2021”", expiry: null, status: "suggested" },
        { id: "field-expires", label: "Expires on", value: "2026-12-20", citation: "Page 1 · “Date of expiry 20 Dec 2026”", expiry: "soon", status: "suggested" },
      ],
    },
  ],
  figures: [
    {
      id: "field-holder",
      personName: "Alex Morgan",
      label: "Account holder",
      value: "Alex Morgan",
      citation: "Page 2 · “Account holder Alex Morgan”",
      status: "suggested",
    },
    {
      id: "field-institution",
      personName: "Alex Morgan",
      label: "Institution",
      value: "Example Credit Union",
      citation: "Page 2 · “Example Credit Union”",
      status: "suggested",
    },
    {
      id: "field-closing",
      personName: "Alex Morgan",
      label: "Closing balance",
      value: "CAD 12400.00",
      citation: "Page 3 · “Closing balance 12,400.00”",
      status: "suggested",
    },
    {
      id: "field-employer",
      personName: "Alex Morgan",
      label: "Employer",
      value: "Northwind Studio",
      citation: "Page 4 · “Employer Northwind Studio”",
      status: "suggested",
    },
    {
      id: "field-gross",
      personName: "Alex Morgan",
      label: "Gross pay",
      value: "CAD 3200.00",
      citation: "Page 4 · “Gross pay 3,200.00”",
      status: "suggested",
    },
  ],
  people: [{ id: "person-alex", name: "Alex Morgan", indexReady: true }],
  answers: [
    {
      id: "query-1",
      personName: "Alex Morgan",
      question: "What closing balance is printed on the bank statement?",
      answer: "The statement prints a closing balance of CAD 12,400.00.",
      citations: [{ filename: "funds.pdf", pages: "Page 3", quote: "Closing balance 12,400.00" }],
    },
  ],
};

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { LlamaReview } from "@/components/sheet/designer/llama-review";
import { LLAMA_REVIEW_FIXTURE } from "@/modules/llama/fixture";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/modules/llama/actions", () => ({
  setLlamaCloudFirm: vi.fn(),
  reviewLlamaSuggestion: vi.fn(),
  reviewLlamaSection: vi.fn(),
  acceptLlamaProfile: vi.fn(),
  askLlamaDocuments: vi.fn(),
}));

describe("document reading review", () => {
  it("shows the missing item, the passport citation, the expiry flag, and the cited answer", () => {
    const html = renderToStaticMarkup(createElement(LlamaReview, { data: LLAMA_REVIEW_FIXTURE }));
    expect(html).toContain("IELTS result");
    expect(html).toContain("Missing");
    expect(html).toContain("Needs review");
    expect(html).toContain("AB123456");
    expect(html).toContain("Page 1 · “Passport no. AB123456”");
    expect(html).toContain("Expires within 6 months");
    expect(html).toContain("Save to profile");
    expect(html).toContain("CAD 12400.00");
    expect(html).toContain("What closing balance is printed");
    expect(html).toContain("funds.pdf");
    expect(html).toContain("not an immigration decision");
  });
});

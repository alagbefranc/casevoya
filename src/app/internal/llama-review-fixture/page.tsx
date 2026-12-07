import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { LlamaReview } from "@/components/sheet/designer/llama-review";
import { LLAMA_REVIEW_FIXTURE } from "@/modules/llama/fixture";

export const metadata: Metadata = {
  title: "Document reading fixture",
  robots: { index: false, follow: false },
};

/** Synthetic review screen for screenshots. 404 unless LLAMA_REVIEW_FIXTURE=1. No client records. */
export default function LlamaReviewFixturePage() {
  if (process.env.LLAMA_REVIEW_FIXTURE !== "1") notFound();
  return (
    <main style={{ maxWidth: 960, margin: "24px auto", padding: 16 }}>
      <LlamaReview data={LLAMA_REVIEW_FIXTURE} />
    </main>
  );
}

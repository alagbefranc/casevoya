import { describe, expect, it, vi } from "vitest";
import { citedAnswer, readChatStream, scopeCitations, UNCITED_ANSWER } from "@/modules/llama/answers";
import { checklistGaps } from "@/modules/llama/checklist";
import { collectParseJobIds, parseJobIdsForFile, readExtractFields, readSplitSegments } from "@/modules/llama/citations";
import { llamaCloudConfig } from "@/modules/llama/config";
import { passportExpiry } from "@/modules/llama/expiry";
import { createLlamaRemote } from "@/modules/llama/http";
import { advanceJob, type PipelineJob } from "@/modules/llama/pipeline";
import { readClaimedJobs, runLlamaBatch, type LlamaRunnerDeps } from "@/modules/llama/runner";
import { LLAMA_REVIEW_FIXTURE } from "@/modules/llama/fixture";

const ORG = "11111111-1111-4111-8111-111111111111";
const PERSON = "22222222-2222-4222-8222-222222222222";

function job(overrides: Partial<PipelineJob> = {}): PipelineJob {
  return {
    id: "job-1",
    organizationId: ORG,
    personId: PERSON,
    mediaType: "application/pdf",
    filename: "bundle.pdf",
    stage: "queued",
    progress: {},
    directoryId: null,
    indexId: null,
    ...overrides,
  };
}

function remote(partial: Partial<LlamaRunnerDeps["remote"]> = {}): LlamaRunnerDeps["remote"] {
  return {
    uploadFile: vi.fn(async () => ({ id: "dfl-1" })),
    startParse: vi.fn(async () => ({ id: "pjb-1" })),
    getParse: vi.fn(async () => ({ status: "PENDING" })),
    startSplit: vi.fn(async () => ({ id: "split-1" })),
    getSplit: vi.fn(async () => ({ status: "pending" })),
    startClassify: vi.fn(async () => ({ id: "cls-1" })),
    getClassify: vi.fn(async () => ({ status: "PENDING" })),
    startExtract: vi.fn(async () => ({ id: "ext-1" })),
    getExtract: vi.fn(async () => ({ status: "PENDING" })),
    createDirectory: vi.fn(async () => ({ id: "dir-1" })),
    addDirectoryFile: vi.fn(async () => ({ directoryFileId: "dfi-1" })),
    createIndex: vi.fn(async () => ({ id: "idx-1", status: "pending" })),
    syncIndex: vi.fn(async () => undefined),
    getIndex: vi.fn(async () => ({ status: "ready" })),
    listParseJobs: vi.fn(async () => []),
    deleteDirectoryFile: vi.fn(async () => undefined),
    deleteFile: vi.fn(async () => undefined),
    deleteIndex: vi.fn(async () => undefined),
    deleteDirectory: vi.fn(async () => undefined),
    deleteRemoteJob: vi.fn(async () => undefined),
    ...partial,
  };
}

describe("llama checklist, expiry, and citations", () => {
  it("flags missing checklist items and leaves a suggested reading for review", () => {
    const gaps = checklistGaps(
      [
        { id: "r1", personId: PERSON, purpose: "Passport bio page", status: "open" },
        { id: "r2", personId: PERSON, purpose: "IELTS result", status: "open" },
        { id: "r3", personId: PERSON, purpose: "Bank statement", status: "fulfilled" },
      ],
      [{ id: "s1", personId: PERSON, documentType: "passport", status: "suggested" }],
    );
    expect(gaps).toEqual([
      { requestId: "r1", personId: PERSON, purpose: "Passport bio page", documentType: "passport", state: "needs_review", sectionId: "s1" },
      { requestId: "r2", personId: PERSON, purpose: "IELTS result", documentType: "language_test", state: "missing", sectionId: null },
    ]);
  });

  it("flags a passport that expires within six months and one that has expired", () => {
    expect(passportExpiry("2026-12-20", "2026-12-07")).toBe("soon");
    expect(passportExpiry("2026-01-01", "2026-12-07")).toBe("expired");
    expect(passportExpiry("2030-01-01", "2026-12-07")).toBeNull();
    expect(passportExpiry("not-a-date", "2026-12-07")).toBeNull();
  });

  it("reads extract citations from the documented metadata shape", () => {
    const fields = readExtractFields({
      status: "COMPLETED",
      extract_result: { given_names: "Alex", family_name: "", ignored: "no" },
      extract_metadata: {
        field_metadata: {
          document_metadata: {
            given_names: { citation: [{ page: 1, matching_text: "ALEX" }] },
          },
        },
      },
    });
    expect(fields).toEqual([
      { field: "given_names", value: "Alex", page: 1, quote: "ALEX", confidence: null, needsReview: false },
      { field: "family_name", value: "", page: null, quote: null, confidence: null, needsReview: true },
    ]);
  });

  it("treats an empty low-confidence field as needing review and keeps a number", () => {
    const fields = readExtractFields({
      status: "COMPLETED",
      extract_result: { account_holder: "Jane Example Testperson", period_start: "", closing_balance: 6457.39 },
      extract_metadata: {
        field_metadata: {
          document_metadata: {
            account_holder: { confidence: 0.94, citation: [{ page: 1, matching_text: "Jane Example Testperson" }] },
            period_start: { confidence: 0.6640441481675223 },
            closing_balance: { confidence: 0.7904687182532223, citation: [{ page: 1, matching_text: "$6,457.39" }] },
          },
        },
        parse_job_id: "pjb-sideeffect",
      },
    });
    expect(fields.find((field) => field.field === "period_start")).toMatchObject({ value: "", needsReview: true, quote: null });
    expect(fields.find((field) => field.field === "closing_balance")).toMatchObject({ value: "6457.39", needsReview: false });
    expect(fields.find((field) => field.field === "account_holder")?.needsReview).toBe(false);
    expect(collectParseJobIds({ extract_metadata: { parse_job_id: "pjb-sideeffect" } })).toEqual(["pjb-sideeffect"]);
    expect(parseJobIdsForFile({ items: [{ id: "pjb-ours", file_id: "file-1" }, { id: "pjb-theirs", file_id: "file-2" }] }, "file-1", null)).toEqual(["pjb-ours"]);
  });

  it("reads split segments from page ranges", () => {
    expect(
      readSplitSegments({
        status: "completed",
        result: { segments: [{ category: "bank_statement", pages: [2], confidence_category: "high" }] },
      }),
    ).toEqual([{ pageStart: 2, pageEnd: 2, category: "bank_statement" }]);
  });

  it("drops chunks that are not this client's files and withholds the answer", () => {
    const files = [{ directoryFileId: "dfi-ours", versionId: "ver-1", filename: "funds.pdf" }];
    const citations = scopeCitations(
      [
        { content: "Closing balance 12,400.00", score: 0.9, directoryFileId: "dfi-ours", pageStart: 3, pageEnd: 3 },
        { content: "Other client passport", score: 0.8, directoryFileId: "dfi-theirs", pageStart: 1, pageEnd: 1 },
        { content: "No file id", score: 0.7, directoryFileId: null, pageStart: 1, pageEnd: 1 },
      ],
      files,
    );
    expect(citations).toHaveLength(1);
    expect(citations[0]?.versionId).toBe("ver-1");
    expect(citedAnswer("The balance is 12400.", citations)).toContain("12400");
    expect(citedAnswer("A passport number from someone else.", [])).toBe(UNCITED_ANSWER);
  });

  it("joins chat stream deltas", () => {
    const body = ['data: {"delta":"The "}', 'data: {"delta":"balance."}', "data: [DONE]"].join("\n");
    expect(readChatStream(body)).toBe("The balance.");
  });
});

describe("llama pipeline steps", () => {
  it("uploads once, then polls the parse job it already stored", async () => {
    const calls = remote();
    const uploaded = await advanceJob(job(), calls, new Uint8Array([1, 2, 3]));
    expect(uploaded.progress?.fileId).toBe("dfl-1");
    expect(calls.uploadFile).toHaveBeenCalledTimes(1);
    expect(calls.startParse).not.toHaveBeenCalled();

    const parsing = await advanceJob(job({ stage: "parsing", progress: { fileId: "dfl-1" } }), calls, null);
    expect(parsing.progress?.parseJobId).toBe("pjb-1");
    const again = await advanceJob(job({ stage: "parsing", progress: { fileId: "dfl-1", parseJobId: "pjb-1" } }), calls, null);
    expect(again.stage).toBe("parsing");
    expect(calls.startParse).toHaveBeenCalledTimes(1);
    expect(calls.getParse).toHaveBeenCalledTimes(1);
  });

  it("classifies a segment it already started instead of creating another job", async () => {
    const calls = remote({
      getClassify: vi.fn(async () => ({ status: "COMPLETED", result: { type: "passport", confidence: 0.9, reasoning: "Biodata page." } })),
    });
    const patch = await advanceJob(
      job({
        stage: "classifying",
        progress: { fileId: "dfl-1", segments: [{ index: 0, pageStart: 1, pageEnd: 1, classifyJobId: "cls-1" }] },
      }),
      calls,
      null,
    );
    expect(calls.startClassify).not.toHaveBeenCalled();
    expect(patch.progress?.segments?.[0]?.documentType).toBe("passport");
    expect(patch.sections?.[0]?.documentType).toBe("passport");
    expect(patch.stage).toBe("extracting");
  });
});

describe("llama http client", () => {
  it("sends the bearer token and treats a missing remote file as already gone", async () => {
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      expect(new Headers(init.headers).get("Authorization")).toBe("Bearer test-key");
      if (init.method === "DELETE") return new Response(null, { status: 404 });
      return new Response(JSON.stringify({ id: "dfl-1" }), { status: 200 });
    });
    const client = createLlamaRemote({
      apiKey: "test-key",
      baseUrl: "https://api.cloud.llamaindex.ai",
      fetch: fetchMock as unknown as typeof fetch,
    });
    await client.uploadFile({ bytes: new Uint8Array([37, 80, 68, 70]), mediaType: "application/pdf", filename: "a.pdf", idempotencyKey: "job:upload" });
    await client.deleteFile("dfl-1");
    const upload = fetchMock.mock.calls[0];
    expect(String(upload?.[0])).toBe("https://api.cloud.llamaindex.ai/api/v1/beta/files");
    expect(new Headers(upload?.[1]?.headers).get("Idempotency-Key")).toBe("job:upload");
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("/api/v1/beta/files/dfl-1");
  });

  it("starts Split at /api/v1/split/jobs with file_input, and deletes a side-effect parse job", async () => {
    const bodies: string[] = [];
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (init.body && typeof init.body === "string") bodies.push(init.body);
      if (init.method === "DELETE") return new Response(null, { status: 200 });
      if (String(url).endsWith("/api/v1/split/jobs")) return new Response(JSON.stringify({ id: "spl-1", status: "pending" }), { status: 201 });
      return new Response("{}", { status: 200 });
    });
    const client = createLlamaRemote({ apiKey: "test-key", baseUrl: "https://api.cloud.llamaindex.ai", fetch: fetchMock as unknown as typeof fetch });
    await client.startSplit("pjb-main", "job:split");
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("https://api.cloud.llamaindex.ai/api/v1/split/jobs");
    expect(JSON.parse(bodies[0] ?? "{}")).toEqual({
      file_input: "pjb-main",
      configuration: { categories: expect.any(Array) },
    });
    expect(JSON.parse(bodies[0] ?? "{}").document_input).toBeUndefined();
    await client.deleteRemoteJob("parse", "pjb-side");
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe("https://api.cloud.llamaindex.ai/api/v2/parse/pjb-side");
    await client.deleteRemoteJob("split", "spl-1");
    expect(String(fetchMock.mock.calls[2]?.[0])).toBe("https://api.cloud.llamaindex.ai/api/v1/split/jobs/spl-1");
  });

  it("asks only the index it was given", async () => {
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (String(url).endsWith("/api/v1/chat")) return new Response(JSON.stringify({ session_id: "ses-1" }), { status: 200 });
      if (String(url).includes("/messages/stream")) return new Response('data: {"delta":"Cited."}\n', { status: 200 });
      if (String(url).endsWith("/api/v1/retrieval/retrieve")) {
        const body = JSON.parse(String(init.body));
        expect(body.index_id).toBe("idx-client");
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      if (init.method === "DELETE") return new Response(null, { status: 204 });
      return new Response("{}", { status: 200 });
    });
    const client = createLlamaRemote({ apiKey: "test-key", baseUrl: "https://api.cloud.llamaindex.ai", fetch: fetchMock as unknown as typeof fetch });
    const answer = await client.ask("idx-client", "What is the closing balance?");
    expect(answer.answer).toBe("Cited.");
    const chat = fetchMock.mock.calls.find((call) => String(call[0]).endsWith("/api/v1/chat"));
    expect(JSON.parse(String(chat?.[1]?.body)).index_ids).toEqual(["idx-client"]);
  });
});

describe("llama runner", () => {
  it("does nothing when no API key is configured", async () => {
    const claimJobs = vi.fn();
    const summary = await runLlamaBatch(
      {
        claimJobs,
        saveJob: vi.fn(),
        claimPurges: vi.fn(),
        finishPurge: vi.fn(),
        syncPurges: vi.fn(),
        download: vi.fn(),
        remote: remote(),
      },
      { configured: false },
    );
    expect(summary.disabled).toBe(true);
    expect(claimJobs).not.toHaveBeenCalled();
  });

  it("rejects a base URL that is not LlamaCloud", () => {
    expect(llamaCloudConfig({ LLAMA_CLOUD_API_KEY: "present", LLAMA_CLOUD_BASE_URL: "https://example.test" }).configured).toBe(false);
    expect(llamaCloudConfig({}).configured).toBe(false);
  });

  it("reads a claimed job and advances it one upload", async () => {
    const raw = [
      {
        job_id: "job-1",
        organization_id: ORG,
        person_id: PERSON,
        stage: "queued",
        progress: {},
        media_type: "application/pdf",
        filename: "bundle.pdf",
        storage_bucket: "documents",
        storage_key: "org/file",
        byte_size: 3,
      },
    ];
    expect(readClaimedJobs(raw)).toHaveLength(1);
    const saveJob = vi.fn(async () => ({ data: null, error: null }));
    const calls = remote();
    await runLlamaBatch({
      claimJobs: async () => ({ data: raw, error: null }),
      saveJob,
      claimPurges: async () => ({ data: [], error: null }),
      finishPurge: vi.fn(),
      syncPurges: async () => ({ data: 0, error: null }),
      download: async () => new Uint8Array([1, 2, 3]),
      remote: calls,
    });
    expect(calls.uploadFile).toHaveBeenCalledTimes(1);
    expect(saveJob).toHaveBeenCalledWith("job-1", expect.objectContaining({ stage: "parsing" }));
  });
});

describe("llama review fixture", () => {
  it("uses fictional values and keeps the expiry flag visible", () => {
    expect(LLAMA_REVIEW_FIXTURE.identity[0]?.fields.find((field) => field.label === "Expires on")?.expiry).toBe("soon");
    expect(LLAMA_REVIEW_FIXTURE.gaps.map((gap) => gap.state)).toEqual(["missing", "needs_review"]);
    expect(LLAMA_REVIEW_FIXTURE.answers[0]?.citations[0]?.quote).toContain("12,400.00");
  });
});

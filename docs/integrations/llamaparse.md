# LlamaParse document pipeline

Optional reading of a firm's clean client documents through LlamaIndex Cloud. Status: **built and tested with the HTTP API mocked; not applied to the database; not deployed.** No API key is in the repo.

## Sources consulted (retrieved 2026-12-07)

- Overview: https://developers.llamaindex.ai/llamaparse/
- API index and hosts: https://developers.llamaindex.ai/llms.txt (`https://api.cloud.llamaindex.ai`, EU `https://api.cloud.eu.llamaindex.ai`, `Authorization: Bearer`)
- Extract with citations: https://developers.llamaindex.ai/llamaparse/extract/examples/extract_data_with_citations/ and https://developers.llamaindex.ai/llamaparse/extract/api/
- Classify: https://developers.llamaindex.ai/reference/resources/classify/methods/create/ (`POST /api/v2/classify`)
- Split: `POST /api/v1/beta/split/jobs` (overview examples)
- Index: https://developers.llamaindex.ai/llamaparse/cloud-index-v2/getting_started/
- Retrieve: https://developers.llamaindex.ai/reference/resources/retrieval/methods/retrieve/ (`POST /api/v1/retrieval/retrieve`)
- Chat: https://developers.llamaindex.ai/reference/resources/chat/methods/create/ and https://developers.llamaindex.ai/reference/resources/chat/methods/stream/
- Deletes: `DELETE /api/v1/beta/files/{file_id}`, `DELETE /api/v1/beta/directories/{directory_id}`, `DELETE /api/v1/indexes/{index_id}`, `DELETE /api/v1/beta/directories/{directory_id}/files/{directory_file_id}`

The published completion path is polling. This integration does not invent a webhook. `POST /api/documents/llama/run` is the cron poller.

## Switches

Nothing is uploaded unless all three are true:

1. `LLAMA_CLOUD_API_KEY` is set in the server environment (never `NEXT_PUBLIC_`, never committed).
2. Global feature flag `documents.llama_cloud` is on. It is inserted off. The platform admin changes it with the existing flag tools.
3. That firm has an explicit `feature_flag_overrides` row with `enabled = true`. The firm owner sets it from the matter Documents tab (`public.set_llama_cloud_firm`, authenticator step-up, a reason, audited). A missing override stays off even if the global flag is on. This is stricter than `public.feature_flag_enabled`.

`LLAMA_CLOUD_BASE_URL` is optional. The default is `https://api.cloud.llamaindex.ai`. The only other accepted host is `https://api.cloud.eu.llamaindex.ai`. Any other value disables the pipeline.

On Cloudflare, set the key with `wrangler secret put LLAMA_CLOUD_API_KEY`. Do not put it in `wrangler.jsonc`.

## What it does

After a file is `clean`, ordinary, and at most 20 MB (PDF, JPEG, PNG, WebP, or DOCX), the cron claims a job and performs one LlamaCloud call. The next minute polls. Medical, criminal, and narrative files are not sent. HEIC is not sent.

Order, matching the live API on 2026-12-07: upload (`POST /api/v1/beta/files`), Parse (`POST /api/v2/parse`, status `COMPLETED`; markdown is not stored), Split for PDFs (`POST /api/v1/split/jobs` with `file_input` set to that parse job, status `completed`, segments `{category, pages, confidence_category}`), Classify (`POST /api/v2/classify`; the label is `result.type` or `result.category`), Extract (`POST /api/v2/extract`, citations and per-field confidence), then the client's directory and Index. Passing the parse job id lets Split, Classify, and Extract reuse it. A `parse_job_id` they still return, including `extract_metadata.parse_job_id`, is stored and deleted later. One directory and one index per client, named with ids only.

An extracted field that is empty, or whose confidence is below 0.75, is `needs_review`. It is shown as missing or low confidence and is not saved onto the profile. The live bank-statement period came back as an empty string at confidence 0.66 with no citation. A closing balance at 0.79 was kept.

Staff on the matter Documents tab see:

- checklist items (`document_requests`, including rows applied from `checklist_templates`) with no matching reading, or a reading that is still a suggestion
- suggested document types
- passport and national-ID fields, with the page and a short quote
- a flag when the printed expiry is already past or within 183 days
- bank-statement and pay-stub figures
- a question box limited to that client's index

Accepting a passport writes `person_identity_entries` (kind `passport`) through the same field checks as the identity history. A national ID can save a name and, only when the profile date of birth is empty, that date. It does not store the ID number as a passport number. An existing date of birth is not overwritten. Figures are marked accepted or rejected and are not posted to the ledger. Accepting a type does not fulfil a document request.

Questions use chat bound to that one index, then retrieval. A citation is kept only when its directory file belongs to that client. If none do, the model's text is replaced with a refusal. The chat session is deleted after the turn.

## Retention

`public.service_sync_llama_purges` queues a remote delete when a retention item of kind `document_file` is `deleted` or `missing`. The runner deletes extract, classify, parse (including side-effect parse jobs), and split jobs first (`DELETE /api/v2/extract/{id}`, `/api/v2/classify/{id}`, `/api/v2/parse/{id}`, `/api/v1/split/jobs/{id}`), then the directory file and the file. Deleting the file does not delete those jobs. When that client has no indexed file left, it deletes the index (`DELETE /api/v1/indexes/{id}`, 204) and the directory. A parse job is taken from a list response only when that item names this file. Person rows are not hard-deleted in Casevoya; the remote index follows the files. Purges run whenever the API key is set, including after the firm turns the flag off. Keep the key until queued purges finish.

## Workers

The app is deployed with OpenNext on Cloudflare Workers. The poller claims at most three jobs and three purges, makes one provider call each, and aborts that call after 20 seconds. It does not sleep or wait for a provider job to finish. A crashed attempt resumes from the stored remote id. Retries back off and stop after eight attempts. Create calls send `Idempotency-Key`. A process that dies after LlamaCloud accepts a create and before the id is stored can leave an orphan remote object; the next attempt sends the same key, which helps only if LlamaCloud honors it.

## Tests

`tests/llama-pipeline.test.ts` and `tests/llama-pipeline.rls.test.ts` mock the HTTP API or use PGlite. They cover the flag (global alone does not send), cross-firm reads, a finance user, profile accept without overwriting a date of birth, audit context without the passport number, and citation filtering. They do not call LlamaCloud.

## Still required before a firm is turned on

- Apply migration `20261207180000_llama_document_pipeline.sql` in a maintenance window. This change does not apply it.
- Confirm LlamaIndex's contract: no training on customer content, retention, deletion, region, and subprocessors. The default host is not in Canada.
- Update the privacy notice, the terms, and the subprocessor list. Do not treat this file as that notice.
- A firm opt-in is not the client's consent. Decide whether the engagement terms or a separate consent cover sending passports and financial documents to LlamaIndex.
- Run a live key against synthetic files before any real client file. Accuracy, credit cost, and the chat stream's event shape are untested against the live API.

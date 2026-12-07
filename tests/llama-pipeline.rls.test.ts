import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asMaintenance, asServiceRole, asUser, createTestDb, expectDbError, type TestDb } from "./helpers/postgres";

let db: TestDb;

const REGISTER = "https://register.college-ic.ca/Public-Register-EN";
const PROOF = "proof/synthetic-register-capture";
const PDF = "application/pdf";
const SHA = "b".repeat(64);

beforeAll(async () => {
  db = await createTestDb();
}, 120_000);

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  await asMaintenance(db);
});

function email(label: string) {
  return `${label}-${randomUUID().slice(0, 8)}@example.test`;
}

function slug() {
  return `f${randomUUID().replaceAll("-", "").slice(0, 12)}`;
}

function json<T>(value: unknown): T {
  return (typeof value === "string" ? JSON.parse(value) : value) as T;
}

async function createUser(address: string) {
  await asMaintenance(db);
  const id = randomUUID();
  await db.query(
    `insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
     values ($1, $2, now(), '{}'::jsonb)`,
    [id, address],
  );
  return id;
}

async function createOrg(ownerId: string) {
  await asUser(db, { userId: ownerId, aal: "aal2", totpAgeSeconds: 0 });
  const created = await db.query<{ id: string }>(
    `select (public.create_organization($1, $2, $3)).id as id`,
    ["Synthetic Legal Name", "Synthetic Firm", slug()],
  );
  const id = created.rows[0]?.id;
  if (!id) throw new Error("organization was not created");
  return id;
}

async function activeMembership(orgId: string, userId: string, role: string, createdBy: string) {
  await asMaintenance(db);
  const inserted = await db.query<{ id: string }>(
    `insert into public.memberships (organization_id, user_id, role, status, accepted_at, created_by)
     values ($1, $2, $3::public.org_role, 'active', now(), $4)
     returning id`,
    [orgId, userId, role, createdBy],
  );
  return inserted.rows[0].id;
}

async function firm() {
  const owner = await createUser(email("owner"));
  const consultant = await createUser(email("consultant"));
  const client = await createUser(email("client"));
  const finance = await createUser(email("finance"));
  const outsider = await createUser(email("outsider"));
  const orgId = await createOrg(owner);
  const consultantMembership = await activeMembership(orgId, consultant, "licensed_consultant", owner);
  await activeMembership(orgId, finance, "finance_user", owner);
  await activeMembership(orgId, client, "client", owner);
  await asMaintenance(db);
  const ownerMembership = (
    await db.query<{ id: string }>(`select id from public.memberships where organization_id = $1 and user_id = $2`, [orgId, owner])
  ).rows[0].id;
  await asUser(db, { userId: consultant, aal: "aal2", orgId, totpAgeSeconds: 0 });
  const credential = await db.query<{ id: string }>(
    `select public.declare_consultant_credential($1, 'RCIC'::public.licence_type, $2, 'Synthetic scope', $3) as id`,
    [consultantMembership, `R${randomUUID().slice(0, 6).toUpperCase()}`, PROOF],
  );
  await asUser(db, { userId: owner, aal: "aal2", orgId, totpAgeSeconds: 0 });
  await db.query(
    `select public.record_licence_check(
       $1, $2, statement_timestamp(), 'active'::public.register_licence_status,
       true, false, false, false, null, $3, 'Synthetic reviewer note'
     )`,
    [credential.rows[0].id, REGISTER, PROOF],
  );
  await asUser(db, { userId: consultant, aal: "aal2", orgId, totpAgeSeconds: 0 });
  const matter = await db.query<{ result: { id: string } }>(
    `select public.create_engaged_matter('Synthetic matter', true, $1, null, null) as result`,
    [consultantMembership],
  );
  const matterId = matter.rows[0].result.id;
  await db.exec("reset role");
  await db.query(`insert into public.persons (organization_id, display_name, is_sample, user_id) values ($1, 'Synthetic applicant', true, $2)`, [
    orgId,
    client,
  ]);
  await db.exec("set role authenticated");
  const applicant = (
    await db.query<{ id: string }>(`select id from public.persons where organization_id = $1 and display_name = 'Synthetic applicant'`, [orgId])
  ).rows[0].id;
  await db.query(`insert into public.matter_participants (organization_id, matter_id, person_id, role) values ($1, $2, $3, 'applicant')`, [
    orgId,
    matterId,
    applicant,
  ]);
  const otherOrg = await createOrg(outsider);
  return { owner, consultant, client, finance, outsider, orgId, otherOrg, ownerMembership, matterId, applicant };
}

async function cleanUpload(ctx: Awaited<ReturnType<typeof firm>>) {
  await asUser(db, { userId: ctx.client, aal: "aal1", orgId: ctx.orgId });
  const uploaded = await db.query<{ result: { version_id: string; storage_key: string; document_id: string } }>(
    `select public.create_upload_intent(
       $1, $2, 'passport.pdf', 40, 'Passport bio page', 'ordinary', 'subject', null, null, null
     ) as result`,
    [ctx.matterId, ctx.applicant],
  );
  await asMaintenance(db);
  await db.query(`insert into storage.objects (id, bucket_id, name, metadata) values ($1, 'documents', $2, jsonb_build_object('size', 40))`, [
    randomUUID(),
    uploaded.rows[0].result.storage_key,
  ]);
  await asServiceRole(db);
  const finished = await db.query<{ result: { upload_state: string } }>(
    `select public.finish_verified_document_upload($1, $2, $3, $4, $5) as result`,
    [uploaded.rows[0].result.version_id, ctx.client, SHA, 40, PDF],
  );
  expect(finished.rows[0].result.upload_state).toBe("clean");
  return uploaded.rows[0].result;
}

describe("llama document pipeline tenancy", () => {
  it("sends nothing until both switches are on, then keeps another firm's readings hidden", async () => {
    const ctx = await firm();
    const version = await cleanUpload(ctx);

    await asServiceRole(db);
    const before = json<unknown[]>(
      (await db.query<{ jobs: unknown }>(`select public.service_claim_llama_jobs(3) as jobs`)).rows[0].jobs,
    );
    expect(before).toEqual([]);

    await asMaintenance(db);
    await db.query(`update public.feature_flags set enabled = true where key = 'documents.llama_cloud'`);
    await asServiceRole(db);
    const globalOnly = json<unknown[]>(
      (await db.query<{ jobs: unknown }>(`select public.service_claim_llama_jobs(3) as jobs`)).rows[0].jobs,
    );
    expect(globalOnly).toEqual([]);

    await asMaintenance(db);
    await db.query(
      `insert into public.feature_flag_overrides (flag_key, organization_id, enabled) values ('documents.llama_cloud', $1, true)`,
      [ctx.orgId],
    );
    await asServiceRole(db);
    const claimed = json<{ job_id: string; organization_id: string }[]>(
      (await db.query<{ jobs: unknown }>(`select public.service_claim_llama_jobs(3) as jobs`)).rows[0].jobs,
    );
    expect(claimed).toHaveLength(1);
    expect(claimed[0]?.organization_id).toBe(ctx.orgId);

    const soon = new Date();
    soon.setUTCDate(soon.getUTCDate() + 10);
    const expires = soon.toISOString().slice(0, 10);
    await db.query(`select public.service_save_llama_job($1, $2::jsonb)`, [
      claimed[0].job_id,
      JSON.stringify({
        stage: "extracting",
        progress: {
          fileId: "dfl-synthetic",
          parseJobId: "pjb-synthetic",
          parseJobIds: ["pjb-synthetic", "pjb-side"],
          splitJobId: "spl-synthetic",
          segments: [{ extractJobId: "ext-synthetic", classifyJobId: "clj-synthetic" }],
        },
        file: { fileId: "dfl-synthetic", directoryFileId: "dfi-synthetic" },
        sections: [{ index: 0, documentType: "passport", confidence: 0.94, pageStart: 1, pageEnd: 1, reasoning: "Biodata page." }],
        suggestions: [
          { sectionIndex: 0, kind: "identity", field: "given_names", value: "Alex", page: 1, quote: "ALEX" },
          { sectionIndex: 0, kind: "identity", field: "family_name", value: "Morgan", page: 1, quote: "MORGAN" },
          { sectionIndex: 0, kind: "identity", field: "nationality", value: "CA", page: 1, quote: "CANADIAN" },
          { sectionIndex: 0, kind: "identity", field: "document_number", value: "AB123456", page: 1, quote: "AB123456" },
          { sectionIndex: 0, kind: "identity", field: "expires_on", value: expires, page: 1, quote: "expiry" },
          { sectionIndex: 0, kind: "identity", field: "date_of_birth", value: "1991-02-02", page: 1, quote: "02 Feb 1991" },
        ],
      }),
    ]);

    await asMaintenance(db);
    await db.query(`update public.persons set date_of_birth = '1990-01-01' where id = $1`, [ctx.applicant]);
    const section = (
      await db.query<{ id: string }>(`select id from public.llama_sections where document_version_id = $1`, [version.version_id])
    ).rows[0];
    const flagged = (
      await db.query<{ expires_soon: boolean }>(
        `select expires_soon from public.llama_suggestions where section_id = $1 and field_key = 'expires_on'`,
        [section.id],
      )
    ).rows[0];
    expect(flagged.expires_soon).toBe(true);

    await asUser(db, { userId: ctx.outsider, aal: "aal2", orgId: ctx.otherOrg, totpAgeSeconds: 0 });
    expect((await db.query(`select id from public.llama_suggestions`)).rows).toHaveLength(0);
    expect((await db.query(`select id from public.llama_sections`)).rows).toHaveLength(0);
    await expectDbError(() => db.query(`select public.accept_llama_profile($1)`, [section.id]), /document reading denied|step-up/);

    await asUser(db, { userId: ctx.consultant, aal: "aal2", orgId: ctx.otherOrg, totpAgeSeconds: 0 });
    expect((await db.query(`select id from public.llama_suggestions`)).rows).toHaveLength(0);

    await asUser(db, { userId: ctx.finance, aal: "aal2", orgId: ctx.orgId, totpAgeSeconds: 0 });
    expect((await db.query(`select id from public.llama_suggestions`)).rows).toHaveLength(0);
    await expectDbError(() => db.query(`select public.llama_matter_review($1)`, [ctx.matterId]), /document reading denied|staff access denied/);

    await asUser(db, { userId: ctx.consultant, aal: "aal2", orgId: ctx.orgId, totpAgeSeconds: 0 });
    const saved = json<{ birth_conflict: boolean; birth_updated: boolean }>(
      (await db.query<{ result: unknown }>(`select public.accept_llama_profile($1) as result`, [section.id])).rows[0].result,
    );
    expect(saved.birth_conflict).toBe(true);
    expect(saved.birth_updated).toBe(false);

    await asMaintenance(db);
    const birth = (await db.query<{ date_of_birth: string }>(`select date_of_birth::text from public.persons where id = $1`, [ctx.applicant])).rows[0];
    expect(birth.date_of_birth).toBe("1990-01-01");
    const passport = (
      await db.query<{ number: string }>(
        `select data->>'number' as number from public.person_identity_entries where person_id = $1 and kind = 'passport'`,
        [ctx.applicant],
      )
    ).rows[0];
    expect(passport.number).toBe("AB123456");
    const audit = (
      await db.query<{ context: unknown }>(
        `select context from public.audit_log where action = 'llama.profile_accepted' and organization_id = $1`,
        [ctx.orgId],
      )
    ).rows[0];
    expect(JSON.stringify(audit.context)).not.toContain("AB123456");

    await asMaintenance(db);
    await db.query(
      `insert into public.llama_client_indexes (organization_id, person_id, directory_id, index_id, index_status)
       values ($1, $2, 'dir-synthetic', 'idx-synthetic', 'ready')`,
      [ctx.orgId, ctx.applicant],
    );
    await asUser(db, { userId: ctx.consultant, aal: "aal2", orgId: ctx.orgId, totpAgeSeconds: 0 });
    const prepared = json<{ query_id: string; index_id: string }>(
      (
        await db.query<{ result: unknown }>(`select public.llama_prepare_query($1, $2, 'What closing balance is printed?') as result`, [
          ctx.applicant,
          ctx.matterId,
        ])
      ).rows[0].result,
    );
    expect(prepared.index_id).toBe("idx-synthetic");
    const completed = json<{ citations: { version_id: string }[]; answer: string }>(
      (
        await db.query<{ result: unknown }>(`select public.llama_complete_query($1, $2, $3::jsonb) as result`, [
          prepared.query_id,
          "The statement prints CAD 12400.",
          JSON.stringify([
            { version_id: version.version_id, page_start: 3, page_end: 3, quote: "Closing balance 12,400.00" },
            { version_id: randomUUID(), page_start: 1, page_end: 1, quote: "Someone else's passport AB999999" },
          ]),
        ])
      ).rows[0].result,
    );
    expect(completed.citations).toHaveLength(1);
    expect(completed.citations[0]?.version_id).toBe(version.version_id);
    expect(completed.answer).toContain("12400");
    expect(JSON.stringify(completed.citations)).not.toContain("AB999999");

    await asUser(db, { userId: ctx.outsider, aal: "aal2", orgId: ctx.otherOrg, totpAgeSeconds: 0 });
    expect((await db.query(`select id from public.llama_queries`)).rows).toHaveLength(0);
    await expectDbError(
      () => db.query(`select public.llama_prepare_query($1, $2, 'What is the passport number?')`, [ctx.applicant, ctx.matterId]),
      /document reading denied/,
    );

    await asServiceRole(db);
    await db.query(`select public.service_enqueue_llama_version_purge($1)`, [version.version_id]);
    const purges = json<{ step: string; file_id: string }[]>(
      (await db.query<{ rows: unknown }>(`select public.service_claim_llama_purges(3) as rows`)).rows[0].rows,
    );
    expect(purges[0]?.file_id).toBe("dfl-synthetic");
    expect(purges[0]?.step).toBe("extract:ext-synthetic");

    await asUser(db, { userId: ctx.owner, aal: "aal2", orgId: ctx.orgId, totpAgeSeconds: 0 });
    expect((await db.query(`select id from public.llama_purges`)).rows).toHaveLength(1);
    await asUser(db, { userId: ctx.outsider, aal: "aal2", orgId: ctx.otherOrg, totpAgeSeconds: 0 });
    expect((await db.query(`select id from public.llama_purges`)).rows).toHaveLength(0);
  });
});

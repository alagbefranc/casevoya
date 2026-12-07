-- Optional LlamaParse pipeline (Parse, Split, Classify, Extract, Index).
-- Not applied by this change. Additive only.
--
-- documents.llama_cloud is off until both the global flag and an explicit per-firm override are on.
-- That is stricter than public.feature_flag_enabled, which falls through to the global default.
-- Clean ordinary files are sent only while the firm is opted in. Medical, criminal, and narrative
-- files are not sent. Readings are suggestions: nothing is written onto a person until a staff
-- member accepts it. Passport numbers are not copied into the audit log.
-- Remote files and the client's index are purged when a retention job removes the stored file,
-- and the index is purged when that client has no indexed file left. Person rows are not deleted
-- by Casevoya; the remote index follows the files.

insert into public.feature_flags (key, description, enabled, danger, danger_note)
values (
  'documents.llama_cloud',
  'Send a firm''s clean ordinary documents to LlamaIndex Cloud to classify, extract, and search them. Off until that firm also opts in.',
  false,
  'critical',
  'On sends client identity and financial documents to LlamaIndex. Each firm must opt in separately. Off sends nothing.'
)
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.llama_pipeline_jobs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  document_id uuid not null,
  document_version_id uuid not null unique,
  person_id uuid not null,
  matter_id uuid,
  stage text not null default 'queued' check (stage in ('queued', 'parsing', 'splitting', 'classifying', 'extracting', 'indexing', 'ready', 'failed')),
  progress jsonb not null default '{}'::jsonb check (jsonb_typeof(progress) = 'object' and pg_column_size(progress) <= 8000),
  attempt_count integer not null default 0 check (attempt_count >= 0 and attempt_count <= 20),
  next_attempt_at timestamptz not null default now(),
  locked_until timestamptz,
  last_error text check (last_error is null or length(last_error) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (document_id, organization_id) references public.documents (id, organization_id),
  foreign key (document_version_id, organization_id) references public.document_versions (id, organization_id),
  foreign key (person_id, organization_id) references public.persons (id, organization_id),
  foreign key (matter_id, organization_id) references public.matters (id, organization_id)
);
comment on table public.llama_pipeline_jobs is
  'One LlamaParse reading of one document version. Progress stores remote ids only, not document text.';

create index llama_pipeline_jobs_due_idx on public.llama_pipeline_jobs (next_attempt_at) where stage not in ('ready', 'failed');
create index llama_pipeline_jobs_org_fk_idx on public.llama_pipeline_jobs (organization_id);
create index llama_pipeline_jobs_document_org_fk_idx on public.llama_pipeline_jobs (document_id, organization_id);
create index llama_pipeline_jobs_version_org_fk_idx on public.llama_pipeline_jobs (document_version_id, organization_id);
create index llama_pipeline_jobs_person_org_fk_idx on public.llama_pipeline_jobs (person_id, organization_id);
create index llama_pipeline_jobs_matter_org_fk_idx on public.llama_pipeline_jobs (matter_id, organization_id);

create table public.llama_sections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  job_id uuid not null,
  document_id uuid not null,
  document_version_id uuid not null,
  person_id uuid not null,
  matter_id uuid,
  section_index integer not null check (section_index >= 0 and section_index <= 40),
  document_type text not null check (document_type in ('passport', 'national_id', 'bank_statement', 'pay_stub', 'language_test', 'other')),
  confidence numeric check (confidence is null or (confidence >= 0 and confidence <= 1)),
  page_start integer not null check (page_start >= 1 and page_start <= 5000),
  page_end integer not null check (page_end >= page_start and page_end <= 5000),
  reasoning text check (reasoning is null or length(reasoning) <= 500),
  status text not null default 'suggested' check (status in ('suggested', 'accepted', 'rejected')),
  reviewed_by uuid references auth.users (id),
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (job_id, section_index),
  unique (id, organization_id),
  foreign key (job_id, organization_id) references public.llama_pipeline_jobs (id, organization_id),
  foreign key (document_id, organization_id) references public.documents (id, organization_id),
  foreign key (document_version_id, organization_id) references public.document_versions (id, organization_id),
  foreign key (person_id, organization_id) references public.persons (id, organization_id),
  foreign key (matter_id, organization_id) references public.matters (id, organization_id),
  check ((status = 'suggested') = (reviewed_at is null))
);
comment on table public.llama_sections is
  'A split section and its suggested type. Accepting the type does not fulfil a document request.';

create index llama_sections_job_org_fk_idx on public.llama_sections (job_id, organization_id);
create index llama_sections_org_fk_idx on public.llama_sections (organization_id);
create index llama_sections_document_org_fk_idx on public.llama_sections (document_id, organization_id);
create index llama_sections_version_org_fk_idx on public.llama_sections (document_version_id, organization_id);
create index llama_sections_person_org_fk_idx on public.llama_sections (person_id, organization_id);
create index llama_sections_matter_org_fk_idx on public.llama_sections (matter_id, organization_id);
create index llama_sections_reviewed_by_idx on public.llama_sections (reviewed_by);

create table public.llama_suggestions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  section_id uuid not null,
  document_id uuid not null,
  document_version_id uuid not null,
  person_id uuid not null,
  kind text not null check (kind in ('identity', 'financial')),
  field_key text not null check (field_key ~ '^[a-z_]{1,40}$'),
  value text not null check (length(value) <= 500),
  page integer check (page is null or (page >= 1 and page <= 5000)),
  quote text check (quote is null or length(quote) <= 400),
  expires_soon boolean not null default false,
  status text not null default 'suggested' check (status in ('suggested', 'needs_review', 'accepted', 'rejected')),
  reviewed_by uuid references auth.users (id),
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (section_id, field_key),
  unique (id, organization_id),
  foreign key (section_id, organization_id) references public.llama_sections (id, organization_id),
  foreign key (document_id, organization_id) references public.documents (id, organization_id),
  foreign key (document_version_id, organization_id) references public.document_versions (id, organization_id),
  foreign key (person_id, organization_id) references public.persons (id, organization_id),
  check ((status in ('suggested', 'needs_review')) = (reviewed_at is null))
);
comment on table public.llama_suggestions is
  'A suggested profile or figure value, with the page it was read from. Staff accept or reject it.';

create index llama_suggestions_section_org_fk_idx on public.llama_suggestions (section_id, organization_id);
create index llama_suggestions_org_fk_idx on public.llama_suggestions (organization_id);
create index llama_suggestions_document_org_fk_idx on public.llama_suggestions (document_id, organization_id);
create index llama_suggestions_version_org_fk_idx on public.llama_suggestions (document_version_id, organization_id);
create index llama_suggestions_person_org_fk_idx on public.llama_suggestions (person_id, organization_id);
create index llama_suggestions_reviewed_by_idx on public.llama_suggestions (reviewed_by);

create table public.llama_client_indexes (
  organization_id uuid not null references public.organizations (id),
  person_id uuid not null,
  directory_id text check (directory_id is null or length(directory_id) between 1 and 80),
  index_id text check (index_id is null or length(index_id) between 1 and 80),
  index_status text not null default 'pending' check (index_status in ('pending', 'syncing', 'ready', 'failed', 'purged')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (organization_id, person_id),
  foreign key (person_id, organization_id) references public.persons (id, organization_id)
);
comment on table public.llama_client_indexes is
  'One LlamaIndex directory and index per client. The name is ids only, not the client''s name.';

create index llama_client_indexes_person_org_fk_idx on public.llama_client_indexes (person_id, organization_id);

create table public.llama_indexed_files (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  person_id uuid not null,
  document_id uuid not null,
  document_version_id uuid not null unique,
  file_id text not null check (length(file_id) between 1 and 80),
  directory_file_id text check (directory_file_id is null or length(directory_file_id) between 1 and 80),
  purged_at timestamptz,
  created_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (person_id, organization_id) references public.persons (id, organization_id),
  foreign key (document_id, organization_id) references public.documents (id, organization_id),
  foreign key (document_version_id, organization_id) references public.document_versions (id, organization_id)
);
comment on table public.llama_indexed_files is
  'The LlamaCloud file id for a document version, so a later deletion can remove that remote file.';

create index llama_indexed_files_org_fk_idx on public.llama_indexed_files (organization_id);
create index llama_indexed_files_person_org_fk_idx on public.llama_indexed_files (person_id, organization_id);
create index llama_indexed_files_document_org_fk_idx on public.llama_indexed_files (document_id, organization_id);
create index llama_indexed_files_version_org_fk_idx on public.llama_indexed_files (document_version_id, organization_id);

create table public.llama_queries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  person_id uuid not null,
  matter_id uuid,
  asked_by uuid not null references auth.users (id),
  question text not null check (length(btrim(question)) between 1 and 1000),
  answer text check (answer is null or length(answer) <= 4000),
  citations jsonb not null default '[]'::jsonb check (jsonb_typeof(citations) = 'array' and pg_column_size(citations) <= 12000),
  status text not null default 'pending' check (status in ('pending', 'answered')),
  created_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (person_id, organization_id) references public.persons (id, organization_id),
  foreign key (matter_id, organization_id) references public.matters (id, organization_id)
);
comment on table public.llama_queries is
  'A staff question over one client''s index. Citations are that client''s document versions only.';

create index llama_queries_org_fk_idx on public.llama_queries (organization_id);
create index llama_queries_person_org_fk_idx on public.llama_queries (person_id, organization_id);
create index llama_queries_matter_org_fk_idx on public.llama_queries (matter_id, organization_id);
create index llama_queries_asked_by_idx on public.llama_queries (asked_by);
create index llama_queries_person_created_idx on public.llama_queries (person_id, created_at desc);

create table public.llama_purges (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  person_id uuid not null,
  document_version_id uuid,
  kind text not null check (kind in ('file', 'index')),
  file_id text check (file_id is null or length(file_id) between 1 and 80),
  directory_id text check (directory_id is null or length(directory_id) between 1 and 80),
  directory_file_id text check (directory_file_id is null or length(directory_file_id) between 1 and 80),
  index_id text check (index_id is null or length(index_id) between 1 and 80),
  progress jsonb not null default '{}'::jsonb check (jsonb_typeof(progress) = 'object'),
  status text not null default 'pending' check (status in ('pending', 'done', 'failed')),
  attempt_count integer not null default 0 check (attempt_count >= 0 and attempt_count <= 20),
  next_attempt_at timestamptz not null default now(),
  locked_until timestamptz,
  last_error text check (last_error is null or length(last_error) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (person_id, organization_id) references public.persons (id, organization_id),
  foreign key (document_version_id, organization_id) references public.document_versions (id, organization_id),
  check (kind = 'index' or document_version_id is not null)
);
comment on table public.llama_purges is
  'Remote LlamaCloud files and indexes waiting to be removed after a document or client file is deleted.';

create unique index llama_purges_open_file_idx on public.llama_purges (document_version_id) where kind = 'file' and status = 'pending';
create unique index llama_purges_open_index_idx on public.llama_purges (organization_id, person_id) where kind = 'index' and status = 'pending';
create index llama_purges_due_idx on public.llama_purges (next_attempt_at) where status = 'pending';
create index llama_purges_org_fk_idx on public.llama_purges (organization_id);
create index llama_purges_person_org_fk_idx on public.llama_purges (person_id, organization_id);
create index llama_purges_version_org_fk_idx on public.llama_purges (document_version_id, organization_id);

-- ---------------------------------------------------------------------------
-- RLS. Casework staff can read their own firm's rows. Writes go through functions.
-- ---------------------------------------------------------------------------

create function app.llama_casework(p_organization_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select app.has_org_role(
    p_organization_id,
    array['firm_owner', 'licensed_consultant', 'case_manager', 'assistant']::public.org_role[]
  );
$$;
revoke all on function app.llama_casework(uuid) from public, anon;
grant execute on function app.llama_casework(uuid) to authenticated;

alter table public.llama_pipeline_jobs enable row level security;
alter table public.llama_pipeline_jobs force row level security;
revoke all on public.llama_pipeline_jobs from public, anon, authenticated;
grant select on public.llama_pipeline_jobs to authenticated;
create policy llama_pipeline_jobs_select on public.llama_pipeline_jobs
  for select to authenticated
  using (
    organization_id = (select app.current_organization_id())
    and (select app.llama_casework(organization_id))
    and (select app.can_read_document(document_id))
  );

alter table public.llama_sections enable row level security;
alter table public.llama_sections force row level security;
revoke all on public.llama_sections from public, anon, authenticated;
grant select on public.llama_sections to authenticated;
create policy llama_sections_select on public.llama_sections
  for select to authenticated
  using (
    organization_id = (select app.current_organization_id())
    and (select app.llama_casework(organization_id))
    and (select app.can_read_document(document_id))
  );

alter table public.llama_suggestions enable row level security;
alter table public.llama_suggestions force row level security;
revoke all on public.llama_suggestions from public, anon, authenticated;
grant select on public.llama_suggestions to authenticated;
create policy llama_suggestions_select on public.llama_suggestions
  for select to authenticated
  using (
    organization_id = (select app.current_organization_id())
    and (select app.llama_casework(organization_id))
    and (select app.can_read_document(document_id))
  );

alter table public.llama_client_indexes enable row level security;
alter table public.llama_client_indexes force row level security;
revoke all on public.llama_client_indexes from public, anon, authenticated;
grant select on public.llama_client_indexes to authenticated;
create policy llama_client_indexes_select on public.llama_client_indexes
  for select to authenticated
  using (
    organization_id = (select app.current_organization_id())
    and (select app.llama_casework(organization_id))
    and (select app.can_read_person(person_id))
  );

alter table public.llama_indexed_files enable row level security;
alter table public.llama_indexed_files force row level security;
revoke all on public.llama_indexed_files from public, anon, authenticated;
grant select on public.llama_indexed_files to authenticated;
create policy llama_indexed_files_select on public.llama_indexed_files
  for select to authenticated
  using (
    organization_id = (select app.current_organization_id())
    and (select app.llama_casework(organization_id))
    and (select app.can_read_document(document_id))
  );

alter table public.llama_queries enable row level security;
alter table public.llama_queries force row level security;
revoke all on public.llama_queries from public, anon, authenticated;
grant select on public.llama_queries to authenticated;
create policy llama_queries_select on public.llama_queries
  for select to authenticated
  using (
    organization_id = (select app.current_organization_id())
    and (select app.llama_casework(organization_id))
    and (select app.can_read_person(person_id))
  );

alter table public.llama_purges enable row level security;
alter table public.llama_purges force row level security;
revoke all on public.llama_purges from public, anon, authenticated;
grant select on public.llama_purges to authenticated;
create policy llama_purges_select on public.llama_purges
  for select to authenticated
  using (
    organization_id = (select app.current_organization_id())
    and (select app.has_org_role(organization_id, array['firm_owner']::public.org_role[]))
  );

create function app.reject_llama_delete()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'llama readings are kept with the file' using errcode = '42501';
end;
$$;
revoke all on function app.reject_llama_delete() from public, anon, authenticated;

create trigger llama_pipeline_jobs_no_delete before delete on public.llama_pipeline_jobs
  for each row execute function app.reject_llama_delete();
create trigger llama_sections_no_delete before delete on public.llama_sections
  for each row execute function app.reject_llama_delete();
create trigger llama_suggestions_no_delete before delete on public.llama_suggestions
  for each row execute function app.reject_llama_delete();
create trigger llama_queries_no_delete before delete on public.llama_queries
  for each row execute function app.reject_llama_delete();

-- ---------------------------------------------------------------------------
-- Flag. Both the global switch and an explicit firm override must be on.
-- ---------------------------------------------------------------------------

create function app.llama_cloud_enabled(p_organization_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select flag.enabled from public.feature_flags flag where flag.key = 'documents.llama_cloud'), false)
     and coalesce((
       select override.enabled
       from public.feature_flag_overrides override
       where override.flag_key = 'documents.llama_cloud'
         and override.organization_id = p_organization_id
     ), false);
$$;
revoke all on function app.llama_cloud_enabled(uuid) from public, anon, authenticated;
grant execute on function app.llama_cloud_enabled(uuid) to service_role;

create function public.set_llama_cloud_firm(p_enabled boolean, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  org uuid := (select app.current_organization_id());
  reason text := btrim(coalesce(p_reason, ''));
begin
  if org is null or p_enabled is null or length(reason) < 3 or length(reason) > 500 then
    raise exception 'document reading denied' using errcode = '42501';
  end if;
  perform app.require_active_staff(org, array['firm_owner']::public.org_role[], true);
  insert into public.feature_flag_overrides (flag_key, organization_id, enabled, updated_by, updated_at)
  values ('documents.llama_cloud', org, p_enabled, (select auth.uid()), statement_timestamp())
  on conflict (flag_key, organization_id) do update
    set enabled = excluded.enabled, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  perform app.record_audit_event(
    org,
    case when p_enabled then 'llama.firm_enabled' else 'llama.firm_disabled' end,
    'public.feature_flag_overrides',
    org,
    'success',
    jsonb_build_object('flag', 'documents.llama_cloud', 'enabled', p_enabled)
  );
end;
$$;
revoke all on function public.set_llama_cloud_firm(boolean, text) from public, anon;
grant execute on function public.set_llama_cloud_firm(boolean, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Worker: claim, save, purge
-- ---------------------------------------------------------------------------

create function app.llama_worker()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce((select auth.jwt() ->> 'role'), '') is distinct from 'service_role' then
    raise exception 'worker role required' using errcode = '42501';
  end if;
end;
$$;
revoke all on function app.llama_worker() from public, anon, authenticated;

create function app.llama_backoff(p_attempt integer)
returns integer
language sql
immutable
set search_path = ''
as $$
  select least(60 * power(2, least(greatest(p_attempt, 1), 6) - 1)::integer, 1800);
$$;
revoke all on function app.llama_backoff(integer) from public;

create function app.llama_purge_step(
  p_kind text,
  p_file_id text,
  p_directory_id text,
  p_directory_file_id text,
  p_index_id text,
  p_progress jsonb
)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  item jsonb;
begin
  if p_kind = 'file' and jsonb_typeof(p_progress -> 'jobs') = 'array' then
    for item in select value from jsonb_array_elements(p_progress -> 'jobs') loop
      if coalesce(item ->> 'kind', '') in ('extract', 'classify', 'parse', 'split')
         and coalesce(item ->> 'id', '') ~ '^[A-Za-z0-9_-]{1,80}$'
         and coalesce(p_progress ->> ((item ->> 'kind') || ':' || (item ->> 'id')), '') is distinct from 'true' then
        return (item ->> 'kind') || ':' || (item ->> 'id');
      end if;
    end loop;
  end if;
  if p_kind = 'file' then
    if p_directory_id is not null and p_directory_file_id is not null and coalesce(p_progress ->> 'directory_file', '') is distinct from 'true' then
      return 'directory_file';
    end if;
    if p_file_id is not null and coalesce(p_progress ->> 'file', '') is distinct from 'true' then
      return 'file';
    end if;
    if p_index_id is not null and coalesce(p_progress ->> 'sync', '') is distinct from 'true' then
      return 'sync';
    end if;
    return 'done';
  end if;
  if p_index_id is not null and coalesce(p_progress ->> 'index', '') is distinct from 'true' then
    return 'index';
  end if;
  if p_directory_id is not null and coalesce(p_progress ->> 'directory', '') is distinct from 'true' then
    return 'directory';
  end if;
  return 'done';
end;
$$;
revoke all on function app.llama_purge_step(text, text, text, text, text, jsonb) from public;

create function app.service_enqueue_llama_client_purge(p_organization_id uuid, p_person_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  idx public.llama_client_indexes%rowtype;
begin
  perform app.llama_worker();
  select * into idx
  from public.llama_client_indexes
  where organization_id = p_organization_id and person_id = p_person_id;
  if idx.person_id is null or idx.index_status = 'purged' then
    return;
  end if;
  if idx.directory_id is null and idx.index_id is null then
    return;
  end if;
  insert into public.llama_purges (organization_id, person_id, kind, directory_id, index_id)
  values (p_organization_id, p_person_id, 'index', idx.directory_id, idx.index_id)
  on conflict do nothing;
end;
$$;
revoke all on function app.service_enqueue_llama_client_purge(uuid, uuid) from public, anon, authenticated;
grant execute on function app.service_enqueue_llama_client_purge(uuid, uuid) to service_role;

create function app.service_enqueue_llama_version_purge(p_version_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  file public.llama_indexed_files%rowtype;
  job public.llama_pipeline_jobs%rowtype;
  idx public.llama_client_indexes%rowtype;
  remote_file text;
  directory_file text;
  jobs jsonb := '[]'::jsonb;
  segment jsonb;
  remote_id text;
begin
  perform app.llama_worker();
  select * into file from public.llama_indexed_files where document_version_id = p_version_id;
  select * into job from public.llama_pipeline_jobs where document_version_id = p_version_id;
  if file.id is null and job.id is null then
    return;
  end if;
  select * into idx
  from public.llama_client_indexes
  where organization_id = coalesce(file.organization_id, job.organization_id)
    and person_id = coalesce(file.person_id, job.person_id);
  remote_file := coalesce(file.file_id, job.progress ->> 'fileId');
  directory_file := coalesce(file.directory_file_id, job.progress ->> 'directoryFileId');
  if remote_file is null and directory_file is null and coalesce(job.progress ->> 'parseJobId', '') = '' then
    return;
  end if;
  if job.id is not null then
    if jsonb_typeof(job.progress -> 'segments') = 'array' then
      for segment in select value from jsonb_array_elements(job.progress -> 'segments') loop
        remote_id := nullif(segment ->> 'extractJobId', '');
        if remote_id is not null then
          jobs := jobs || jsonb_build_array(jsonb_build_object('kind', 'extract', 'id', remote_id));
        end if;
        remote_id := nullif(segment ->> 'classifyJobId', '');
        if remote_id is not null then
          jobs := jobs || jsonb_build_array(jsonb_build_object('kind', 'classify', 'id', remote_id));
        end if;
      end loop;
    end if;
    if jsonb_typeof(job.progress -> 'parseJobIds') = 'array' then
      for segment in select value from jsonb_array_elements(job.progress -> 'parseJobIds') loop
        remote_id := nullif(segment #>> '{}', '');
        if remote_id is not null then
          jobs := jobs || jsonb_build_array(jsonb_build_object('kind', 'parse', 'id', remote_id));
        end if;
      end loop;
    end if;
    remote_id := nullif(job.progress ->> 'parseJobId', '');
    if remote_id is not null then
      jobs := jobs || jsonb_build_array(jsonb_build_object('kind', 'parse', 'id', remote_id));
    end if;
    remote_id := nullif(job.progress ->> 'splitJobId', '');
    if remote_id is not null then
      jobs := jobs || jsonb_build_array(jsonb_build_object('kind', 'split', 'id', remote_id));
    end if;
  end if;
  insert into public.llama_purges (
    organization_id, person_id, document_version_id, kind, file_id, directory_id, directory_file_id, index_id, progress
  ) values (
    coalesce(file.organization_id, job.organization_id),
    coalesce(file.person_id, job.person_id),
    p_version_id,
    'file',
    remote_file,
    coalesce(idx.directory_id, job.progress ->> 'directoryId'),
    directory_file,
    coalesce(idx.index_id, job.progress ->> 'indexId'),
    jsonb_build_object('jobs', jobs)
  )
  on conflict do nothing;
  update public.llama_pipeline_jobs
  set stage = 'failed', last_error = 'purged', locked_until = null, updated_at = statement_timestamp()
  where document_version_id = p_version_id and stage not in ('failed');
  perform app.record_audit_event(
    coalesce(file.organization_id, job.organization_id),
    'llama.purge_queued',
    'public.document_versions',
    p_version_id,
    'success',
    jsonb_build_object('person_id', coalesce(file.person_id, job.person_id), 'kind', 'file')
  );
end;
$$;
revoke all on function app.service_enqueue_llama_version_purge(uuid) from public, anon, authenticated;
grant execute on function app.service_enqueue_llama_version_purge(uuid) to service_role;

create function public.service_sync_llama_purges()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  item record;
  queued integer := 0;
begin
  perform app.llama_worker();
  for item in
    select distinct deletion.target_id
    from public.deletion_job_items deletion
    where deletion.kind = 'document_file'
      and deletion.status in ('deleted', 'missing')
      and (
        exists (select 1 from public.llama_indexed_files file where file.document_version_id = deletion.target_id and file.purged_at is null)
        or exists (
          select 1 from public.llama_pipeline_jobs job
          where job.document_version_id = deletion.target_id
            and coalesce(job.progress ->> 'fileId', '') <> ''
            and job.last_error is distinct from 'purged'
        )
      )
      and not exists (
        select 1 from public.llama_purges purge
        where purge.document_version_id = deletion.target_id and purge.kind = 'file' and purge.status in ('pending', 'done')
      )
    limit 20
  loop
    perform app.service_enqueue_llama_version_purge(item.target_id);
    queued := queued + 1;
  end loop;
  return queued;
end;
$$;
revoke all on function public.service_sync_llama_purges() from public, anon, authenticated;
grant execute on function public.service_sync_llama_purges() to service_role;

create function public.service_enqueue_llama_version_purge(p_version_id uuid)
returns void
language sql
security invoker
set search_path = ''
as $$
  select app.service_enqueue_llama_version_purge(p_version_id);
$$;
revoke all on function public.service_enqueue_llama_version_purge(uuid) from public, anon, authenticated;
grant execute on function public.service_enqueue_llama_version_purge(uuid) to service_role;

create function public.service_enqueue_llama_client_purge(p_organization_id uuid, p_person_id uuid)
returns void
language sql
security invoker
set search_path = ''
as $$
  select app.service_enqueue_llama_client_purge(p_organization_id, p_person_id);
$$;
revoke all on function public.service_enqueue_llama_client_purge(uuid, uuid) from public, anon, authenticated;
grant execute on function public.service_enqueue_llama_client_purge(uuid, uuid) to service_role;

create function public.service_claim_llama_jobs(p_limit integer default 3)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  max_rows integer := least(greatest(coalesce(p_limit, 3), 1), 5);
  due record;
  job_id uuid;
  claimed jsonb := '[]'::jsonb;
begin
  perform app.llama_worker();
  for due in
    select
      ver.id as version_id,
      ver.organization_id,
      ver.document_id,
      ver.storage_bucket,
      ver.storage_key,
      ver.original_filename,
      coalesce(ver.detected_media_type, ver.declared_media_type) as media_type,
      coalesce(ver.byte_size, ver.declared_byte_size) as byte_size,
      doc.person_id,
      (
        select ref.matter_id
        from public.document_matter_refs ref
        where ref.document_id = doc.id
          and ref.organization_id = doc.organization_id
          and ref.removed_at is null
        order by ref.created_at
        limit 1
      ) as matter_id
    from public.document_versions ver
    join public.documents doc
      on doc.id = ver.document_id and doc.organization_id = ver.organization_id
    where ver.upload_state = 'clean'
      and ver.superseded_at is null
      and doc.sensitivity = 'ordinary'
      and coalesce(ver.byte_size, ver.declared_byte_size) <= 20971520
      and coalesce(ver.detected_media_type, ver.declared_media_type) in (
        'application/pdf', 'image/jpeg', 'image/png', 'image/webp',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      )
      and app.llama_cloud_enabled(doc.organization_id)
      and not exists (select 1 from public.llama_pipeline_jobs existing where existing.document_version_id = ver.id)
      and not exists (
        select 1 from public.llama_purges purge
        where purge.document_version_id = ver.id and purge.kind = 'file'
      )
    order by ver.completed_at
    limit max_rows
  loop
    insert into public.llama_pipeline_jobs (organization_id, document_id, document_version_id, person_id, matter_id, stage)
    values (due.organization_id, due.document_id, due.version_id, due.person_id, due.matter_id, 'queued')
    returning id into job_id;
    perform app.record_audit_event(
      due.organization_id, 'llama.job_queued', 'public.llama_pipeline_jobs', job_id, 'success',
      jsonb_build_object('document_version_id', due.version_id, 'person_id', due.person_id)
    );
  end loop;

  for due in
    select job.*, ver.storage_bucket, ver.storage_key, ver.original_filename,
           coalesce(ver.detected_media_type, ver.declared_media_type) as media_type,
           coalesce(ver.byte_size, ver.declared_byte_size) as byte_size,
           idx.directory_id, idx.index_id
    from public.llama_pipeline_jobs job
    join public.document_versions ver on ver.id = job.document_version_id
    left join public.llama_client_indexes idx
      on idx.organization_id = job.organization_id and idx.person_id = job.person_id
    where job.stage not in ('ready', 'failed')
      and job.next_attempt_at <= statement_timestamp()
      and (job.locked_until is null or job.locked_until <= statement_timestamp())
      and job.attempt_count < 8
      and app.llama_cloud_enabled(job.organization_id)
      and not exists (
        select 1 from public.llama_purges purge
        where purge.document_version_id = job.document_version_id and purge.kind = 'file' and purge.status in ('pending', 'done')
      )
    order by job.next_attempt_at, job.created_at
    limit max_rows
    for update of job skip locked
  loop
    update public.llama_pipeline_jobs
    set locked_until = statement_timestamp() + interval '90 seconds',
        next_attempt_at = statement_timestamp() + interval '90 seconds',
        updated_at = statement_timestamp()
    where id = due.id;
    claimed := claimed || jsonb_build_array(jsonb_build_object(
      'job_id', due.id,
      'organization_id', due.organization_id,
      'person_id', due.person_id,
      'stage', due.stage,
      'progress', due.progress,
      'media_type', due.media_type,
      'filename', due.original_filename,
      'storage_bucket', due.storage_bucket,
      'storage_key', due.storage_key,
      'byte_size', due.byte_size,
      'directory_id', due.directory_id,
      'index_id', due.index_id
    ));
  end loop;
  return claimed;
end;
$$;
revoke all on function public.service_claim_llama_jobs(integer) from public, anon, authenticated;
grant execute on function public.service_claim_llama_jobs(integer) to service_role;

create function public.service_save_llama_job(p_job_id uuid, p_patch jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  job public.llama_pipeline_jobs%rowtype;
  item jsonb;
  found_section uuid;
  next_stage text;
  err text;
  retry integer := 0;
  attempts integer;
  field text;
  kind text;
  raw_value text;
  expires_flag boolean;
begin
  perform app.llama_worker();
  if p_patch is null or jsonb_typeof(p_patch) is distinct from 'object' then
    raise exception 'llama progress is not usable' using errcode = '22023';
  end if;
  select * into job from public.llama_pipeline_jobs where id = p_job_id for update;
  if job.id is null then
    raise exception 'llama job not found' using errcode = 'P0002';
  end if;
  if (p_patch ->> 'retry_seconds') ~ '^[0-9]{1,5}$' then
    retry := least((p_patch ->> 'retry_seconds')::integer, 3600);
  end if;
  err := nullif(left(regexp_replace(coalesce(p_patch ->> 'error', ''), '[[:cntrl:]]+', ' ', 'g'), 200), '');
  next_stage := job.stage;
  if nullif(p_patch ->> 'stage', '') is not null
     and (p_patch ->> 'stage') in ('queued', 'parsing', 'splitting', 'classifying', 'extracting', 'indexing', 'ready', 'failed') then
    next_stage := p_patch ->> 'stage';
  end if;
  attempts := job.attempt_count;
  if err is not null then
    attempts := job.attempt_count + 1;
    retry := app.llama_backoff(attempts);
    if attempts >= 8 or next_stage = 'failed' then
      next_stage := 'failed';
    end if;
  end if;
  if jsonb_typeof(p_patch -> 'progress') = 'object' then
    if pg_column_size(p_patch -> 'progress') > 6000 then
      raise exception 'llama progress is too large' using errcode = '22023';
    end if;
  end if;
  update public.llama_pipeline_jobs
  set stage = next_stage,
      progress = case when jsonb_typeof(p_patch -> 'progress') = 'object' then p_patch -> 'progress' else progress end,
      attempt_count = attempts,
      last_error = err,
      next_attempt_at = statement_timestamp() + make_interval(secs => retry),
      locked_until = null,
      updated_at = statement_timestamp()
  where id = job.id;

  if jsonb_typeof(p_patch -> 'index') = 'object' then
    insert into public.llama_client_indexes (organization_id, person_id, directory_id, index_id, index_status)
    values (
      job.organization_id,
      job.person_id,
      nullif(left(coalesce(p_patch -> 'index' ->> 'directoryId', ''), 80), ''),
      nullif(left(coalesce(p_patch -> 'index' ->> 'indexId', ''), 80), ''),
      case
        when coalesce(p_patch -> 'index' ->> 'indexStatus', '') in ('pending', 'syncing', 'ready', 'failed', 'purged')
          then p_patch -> 'index' ->> 'indexStatus'
        else 'pending'
      end
    )
    on conflict (organization_id, person_id) do update
      set directory_id = coalesce(excluded.directory_id, public.llama_client_indexes.directory_id),
          index_id = coalesce(excluded.index_id, public.llama_client_indexes.index_id),
          index_status = excluded.index_status,
          updated_at = statement_timestamp();
  end if;

  if jsonb_typeof(p_patch -> 'file') = 'object' and nullif(p_patch -> 'file' ->> 'fileId', '') is not null then
    insert into public.llama_indexed_files (organization_id, person_id, document_id, document_version_id, file_id, directory_file_id)
    values (
      job.organization_id, job.person_id, job.document_id, job.document_version_id,
      left(p_patch -> 'file' ->> 'fileId', 80),
      nullif(left(coalesce(p_patch -> 'file' ->> 'directoryFileId', ''), 80), '')
    )
    on conflict (document_version_id) do update
      set file_id = excluded.file_id,
          directory_file_id = coalesce(excluded.directory_file_id, public.llama_indexed_files.directory_file_id)
      where public.llama_indexed_files.purged_at is null;
  end if;

  if jsonb_typeof(p_patch -> 'sections') = 'array' then
    for item in select value from jsonb_array_elements(p_patch -> 'sections') loop
      if coalesce(item ->> 'documentType', '') not in ('passport', 'national_id', 'bank_statement', 'pay_stub', 'language_test', 'other') then
        continue;
      end if;
      if coalesce(item ->> 'index', '') !~ '^[0-9]{1,2}$' then
        continue;
      end if;
      if coalesce(item ->> 'pageStart', '') !~ '^[0-9]{1,4}$' or coalesce(item ->> 'pageEnd', '') !~ '^[0-9]{1,4}$' then
        continue;
      end if;
      if (item ->> 'pageEnd')::integer < (item ->> 'pageStart')::integer
         or (item ->> 'pageStart')::integer < 1
         or (item ->> 'pageEnd')::integer > 5000 then
        continue;
      end if;
      insert into public.llama_sections (
        organization_id, job_id, document_id, document_version_id, person_id, matter_id,
        section_index, document_type, confidence, page_start, page_end, reasoning
      ) values (
        job.organization_id, job.id, job.document_id, job.document_version_id, job.person_id, job.matter_id,
        (item ->> 'index')::integer,
        item ->> 'documentType',
        case when coalesce(item ->> 'confidence', '') ~ '^[0-9](\.[0-9]+)?$' then least((item ->> 'confidence')::numeric, 1) else null end,
        (item ->> 'pageStart')::integer,
        (item ->> 'pageEnd')::integer,
        nullif(left(coalesce(item ->> 'reasoning', ''), 500), '')
      )
      on conflict (job_id, section_index) do update
        set document_type = excluded.document_type,
            confidence = excluded.confidence,
            page_start = excluded.page_start,
            page_end = excluded.page_end,
            reasoning = excluded.reasoning
        where public.llama_sections.status = 'suggested';
    end loop;
  end if;

  if jsonb_typeof(p_patch -> 'suggestions') = 'array' then
    for item in select value from jsonb_array_elements(p_patch -> 'suggestions') loop
      kind := item ->> 'kind';
      field := item ->> 'field';
      raw_value := left(btrim(coalesce(item ->> 'value', '')), 500);
      if kind not in ('identity', 'financial') or coalesce(item ->> 'sectionIndex', '') !~ '^[0-9]{1,2}$' then
        continue;
      end if;
      if raw_value = '' and coalesce(item ->> 'needsReview', '') is distinct from 'true' then
        continue;
      end if;
      if kind = 'identity' and field not in (
        'given_names', 'family_name', 'date_of_birth', 'nationality', 'document_number', 'issuing_country', 'issued_on', 'expires_on'
      ) then
        continue;
      end if;
      if kind = 'financial' and field not in (
        'account_holder', 'institution', 'period_start', 'period_end', 'closing_balance', 'average_balance',
        'employee_name', 'employer', 'pay_period_start', 'pay_period_end', 'gross_pay', 'net_pay'
      ) then
        continue;
      end if;
      select id into found_section
      from public.llama_sections
      where llama_sections.job_id = job.id and llama_sections.section_index = (item ->> 'sectionIndex')::integer;
      if found_section is null then
        continue;
      end if;
      expires_flag := false;
      if field = 'expires_on' and raw_value ~ '^\d{4}-\d{2}-\d{2}$' then
        begin
          expires_flag := raw_value::date <= (app.firm_today(job.organization_id) + 183);
        exception when invalid_datetime_format or datetime_field_overflow then
          expires_flag := false;
        end;
      end if;
      insert into public.llama_suggestions (
        organization_id, section_id, document_id, document_version_id, person_id,
        kind, field_key, value, page, quote, expires_soon, status
      ) values (
        job.organization_id, found_section, job.document_id, job.document_version_id, job.person_id,
        kind, field, raw_value,
        case when coalesce(item ->> 'page', '') ~ '^[0-9]{1,4}$' then (item ->> 'page')::integer else null end,
        nullif(left(coalesce(item ->> 'quote', ''), 400), ''),
        expires_flag,
        case when coalesce(item ->> 'needsReview', '') = 'true' then 'needs_review' else 'suggested' end
      )
      on conflict (section_id, field_key) do update
        set value = excluded.value,
            page = excluded.page,
            quote = excluded.quote,
            expires_soon = excluded.expires_soon,
            status = excluded.status
        where public.llama_suggestions.status in ('suggested', 'needs_review');
    end loop;
  end if;

  if next_stage = 'ready' and job.stage is distinct from 'ready' then
    perform app.record_audit_event(
      job.organization_id, 'llama.job_ready', 'public.llama_pipeline_jobs', job.id, 'success',
      jsonb_build_object('document_version_id', job.document_version_id, 'person_id', job.person_id)
    );
  elsif next_stage = 'failed' and job.stage is distinct from 'failed' then
    perform app.record_audit_event(
      job.organization_id, 'llama.job_failed', 'public.llama_pipeline_jobs', job.id, 'failure',
      jsonb_build_object('document_version_id', job.document_version_id, 'error', err)
    );
  end if;
end;
$$;
revoke all on function public.service_save_llama_job(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.service_save_llama_job(uuid, jsonb) to service_role;

create function public.service_claim_llama_purges(p_limit integer default 3)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  max_rows integer := least(greatest(coalesce(p_limit, 3), 1), 5);
  due public.llama_purges%rowtype;
  claimed jsonb := '[]'::jsonb;
  step text;
begin
  perform app.llama_worker();
  for due in
    select *
    from public.llama_purges
    where status = 'pending'
      and next_attempt_at <= statement_timestamp()
      and (locked_until is null or locked_until <= statement_timestamp())
      and attempt_count < 8
    order by next_attempt_at, created_at
    limit max_rows
    for update skip locked
  loop
    step := app.llama_purge_step(due.kind, due.file_id, due.directory_id, due.directory_file_id, due.index_id, due.progress);
    update public.llama_purges
    set locked_until = statement_timestamp() + interval '90 seconds',
        updated_at = statement_timestamp()
    where id = due.id;
    claimed := claimed || jsonb_build_array(jsonb_build_object(
      'purge_id', due.id,
      'organization_id', due.organization_id,
      'person_id', due.person_id,
      'kind', due.kind,
      'step', step,
      'file_id', due.file_id,
      'directory_id', due.directory_id,
      'directory_file_id', due.directory_file_id,
      'index_id', due.index_id
    ));
  end loop;
  return claimed;
end;
$$;
revoke all on function public.service_claim_llama_purges(integer) from public, anon, authenticated;
grant execute on function public.service_claim_llama_purges(integer) to service_role;

create function public.service_finish_llama_purge(p_purge_id uuid, p_step text, p_error text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  due public.llama_purges%rowtype;
  err text := nullif(left(regexp_replace(coalesce(p_error, ''), '[[:cntrl:]]+', ' ', 'g'), 200), '');
  progressed jsonb;
  nxt text;
  attempts integer;
  remaining integer;
begin
  perform app.llama_worker();
  if p_step is null
     or (
       p_step not in ('directory_file', 'file', 'sync', 'index', 'directory', 'done')
       and p_step !~ '^(extract|classify|parse|split):[A-Za-z0-9_-]{1,80}$'
     ) then
    raise exception 'llama purge step is not usable' using errcode = '22023';
  end if;
  select * into due from public.llama_purges where id = p_purge_id for update;
  if due.id is null then
    raise exception 'llama purge not found' using errcode = 'P0002';
  end if;
  progressed := due.progress || jsonb_build_object(p_step, true);
  nxt := app.llama_purge_step(due.kind, due.file_id, due.directory_id, due.directory_file_id, due.index_id, progressed);
  attempts := due.attempt_count;
  if err is not null then
    attempts := due.attempt_count + 1;
  end if;
  update public.llama_purges
  set progress = progressed,
      attempt_count = attempts,
      last_error = err,
      status = case
        when err is not null and attempts >= 8 then 'failed'
        when err is null and nxt = 'done' then 'done'
        else 'pending'
      end,
      next_attempt_at = statement_timestamp() + make_interval(secs => case when err is null then 0 else app.llama_backoff(attempts) end),
      locked_until = null,
      updated_at = statement_timestamp()
  where id = due.id;

  if err is null and nxt = 'done' and due.kind = 'file' then
    update public.llama_indexed_files
    set purged_at = statement_timestamp()
    where document_version_id = due.document_version_id and purged_at is null;
    select count(*) into remaining
    from public.llama_indexed_files
    where organization_id = due.organization_id and person_id = due.person_id and purged_at is null;
    if remaining = 0 then
      perform app.service_enqueue_llama_client_purge(due.organization_id, due.person_id);
    end if;
    perform app.record_audit_event(
      due.organization_id, 'llama.remote_purged', 'public.document_versions', due.document_version_id, 'success',
      jsonb_build_object('person_id', due.person_id, 'kind', 'file')
    );
  elsif err is null and nxt = 'done' and due.kind = 'index' then
    update public.llama_client_indexes
    set index_status = 'purged', updated_at = statement_timestamp()
    where organization_id = due.organization_id and person_id = due.person_id;
    perform app.record_audit_event(
      due.organization_id, 'llama.remote_purged', 'public.persons', due.person_id, 'success',
      jsonb_build_object('person_id', due.person_id, 'kind', 'index')
    );
  end if;
end;
$$;
revoke all on function public.service_finish_llama_purge(uuid, text, text) from public, anon, authenticated;
grant execute on function public.service_finish_llama_purge(uuid, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- Staff review. Acceptance writes a passport or a name; it never overwrites a date of birth.
-- ---------------------------------------------------------------------------

create function app.llama_field(p_section_id uuid, p_field text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select suggestion.value
  from public.llama_suggestions suggestion
  where suggestion.section_id = p_section_id
    and suggestion.field_key = p_field
    and suggestion.status in ('suggested', 'accepted')
    and btrim(suggestion.value) <> ''
  limit 1;
$$;
revoke all on function app.llama_field(uuid, text) from public, anon, authenticated;

create function app.llama_day(p_value text)
returns date
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_value is null or p_value !~ '^\d{4}-\d{2}-\d{2}$' then
    return null;
  end if;
  return p_value::date;
exception when invalid_datetime_format or datetime_field_overflow then
  return null;
end;
$$;
revoke all on function app.llama_day(text) from public;

create function public.review_llama_suggestion(p_suggestion_id uuid, p_decision text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  row public.llama_suggestions%rowtype;
begin
  if p_decision is null or p_decision not in ('accepted', 'rejected') then
    raise exception 'document reading denied' using errcode = '42501';
  end if;
  select * into row from public.llama_suggestions where id = p_suggestion_id;
  if row.id is null
     or row.organization_id is distinct from (select app.current_organization_id())
     or app.can_read_document(row.document_id) is distinct from true then
    raise exception 'document reading denied' using errcode = '42501';
  end if;
  perform app.require_active_staff(
    row.organization_id,
    array['firm_owner', 'licensed_consultant', 'case_manager', 'assistant']::public.org_role[],
    true
  );
  if row.status not in ('suggested', 'needs_review') then
    raise exception 'That reading was already reviewed.' using errcode = 'PT409';
  end if;
  update public.llama_suggestions
  set status = p_decision, reviewed_by = (select auth.uid()), reviewed_at = statement_timestamp()
  where id = row.id and status in ('suggested', 'needs_review');
  perform app.record_audit_event(
    row.organization_id,
    case when p_decision = 'accepted' then 'llama.suggestion_accepted' else 'llama.suggestion_rejected' end,
    'public.llama_suggestions',
    row.id,
    'success',
    jsonb_build_object('person_id', row.person_id, 'field', row.field_key, 'kind', row.kind)
  );
end;
$$;
revoke all on function public.review_llama_suggestion(uuid, text) from public, anon;
grant execute on function public.review_llama_suggestion(uuid, text) to authenticated;

create function public.review_llama_section(p_section_id uuid, p_decision text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  row public.llama_sections%rowtype;
begin
  if p_decision is null or p_decision not in ('accepted', 'rejected') then
    raise exception 'document reading denied' using errcode = '42501';
  end if;
  select * into row from public.llama_sections where id = p_section_id;
  if row.id is null
     or row.organization_id is distinct from (select app.current_organization_id())
     or app.can_read_document(row.document_id) is distinct from true then
    raise exception 'document reading denied' using errcode = '42501';
  end if;
  perform app.require_active_staff(
    row.organization_id,
    array['firm_owner', 'licensed_consultant', 'case_manager', 'assistant']::public.org_role[],
    true
  );
  if row.status <> 'suggested' then
    raise exception 'That reading was already reviewed.' using errcode = 'PT409';
  end if;
  update public.llama_sections
  set status = p_decision, reviewed_by = (select auth.uid()), reviewed_at = statement_timestamp()
  where id = row.id and status = 'suggested';
  perform app.record_audit_event(
    row.organization_id,
    case when p_decision = 'accepted' then 'llama.section_accepted' else 'llama.section_rejected' end,
    'public.llama_sections',
    row.id,
    'success',
    jsonb_build_object('person_id', row.person_id, 'document_type', row.document_type)
  );
end;
$$;
revoke all on function public.review_llama_section(uuid, text) from public, anon;
grant execute on function public.review_llama_section(uuid, text) to authenticated;

create function public.accept_llama_profile(p_section_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  section public.llama_sections%rowtype;
  subject public.persons%rowtype;
  given text;
  family text;
  name_text text;
  country text;
  number text;
  issued date;
  expires date;
  birth date;
  stored jsonb;
  identity_id uuid;
  birth_updated boolean := false;
  birth_conflict boolean := false;
begin
  select * into section from public.llama_sections where id = p_section_id;
  if section.id is null
     or section.organization_id is distinct from (select app.current_organization_id())
     or app.can_read_document(section.document_id) is distinct from true then
    raise exception 'document reading denied' using errcode = '42501';
  end if;
  perform app.require_active_staff(
    section.organization_id,
    array['firm_owner', 'licensed_consultant', 'case_manager', 'assistant']::public.org_role[],
    true
  );
  if app.can_write_person(section.person_id) is distinct from true then
    raise exception 'document reading denied' using errcode = '42501';
  end if;
  if section.document_type not in ('passport', 'national_id') then
    raise exception 'Only a passport or identity reading can be saved to the profile.' using errcode = '22023';
  end if;
  select * into subject from public.persons where id = section.person_id;
  given := nullif(btrim(app.llama_field(section.id, 'given_names')), '');
  family := nullif(btrim(app.llama_field(section.id, 'family_name')), '');
  name_text := nullif(btrim(concat_ws(' ', given, family)), '');
  birth := app.llama_day(app.llama_field(section.id, 'date_of_birth'));

  if section.document_type = 'passport' then
    country := upper(btrim(coalesce(app.llama_field(section.id, 'nationality'), '')));
    if country !~ '^[A-Z]{2}$' then
      country := upper(btrim(coalesce(app.llama_field(section.id, 'issuing_country'), '')));
    end if;
    number := upper(regexp_replace(coalesce(app.llama_field(section.id, 'document_number'), ''), '\s', '', 'g'));
    issued := app.llama_day(app.llama_field(section.id, 'issued_on'));
    expires := app.llama_day(app.llama_field(section.id, 'expires_on'));
    stored := app.person_identity_data(
      'passport',
      jsonb_strip_nulls(jsonb_build_object(
        'country', country, 'number', number, 'name', name_text,
        'issued_on', issued, 'expires_on', expires, 'birth_date', birth, 'current', true
      ))
    );
    insert into public.person_identity_entries (organization_id, person_id, kind, data, created_by)
    values (subject.organization_id, subject.id, 'passport', stored, (select auth.uid()))
    returning id into identity_id;
  elsif name_text is not null then
    stored := app.person_identity_data('name', jsonb_build_object('name_kind', 'other', 'name', name_text));
    insert into public.person_identity_entries (organization_id, person_id, kind, data, created_by)
    values (subject.organization_id, subject.id, 'name', stored, (select auth.uid()))
    returning id into identity_id;
  end if;

  if birth is not null and subject.date_of_birth is null then
    update public.persons set date_of_birth = birth where id = subject.id and date_of_birth is null;
    birth_updated := true;
  elsif birth is not null and subject.date_of_birth is distinct from birth then
    birth_conflict := true;
  end if;

  update public.llama_suggestions
  set status = 'accepted', reviewed_by = (select auth.uid()), reviewed_at = statement_timestamp()
  where section_id = section.id and status = 'suggested' and kind = 'identity' and btrim(value) <> '';

  perform app.record_audit_event(
    section.organization_id,
    'llama.profile_accepted',
    'public.llama_sections',
    section.id,
    'success',
    jsonb_build_object(
      'person_id', section.person_id,
      'document_type', section.document_type,
      'birth_updated', birth_updated,
      'birth_conflict', birth_conflict
    )
  );
  return jsonb_build_object(
    'identity_id', identity_id,
    'birth_updated', birth_updated,
    'birth_conflict', birth_conflict,
    'document_type', section.document_type
  );
end;
$$;
revoke all on function public.accept_llama_profile(uuid) from public, anon;
grant execute on function public.accept_llama_profile(uuid) to authenticated;

create function public.llama_prepare_query(p_person_id uuid, p_matter_id uuid, p_question text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  subject public.persons%rowtype;
  asked_text text := btrim(coalesce(p_question, ''));
  idx public.llama_client_indexes%rowtype;
  existing public.llama_queries%rowtype;
  query_id uuid;
  recent integer;
begin
  select * into subject from public.persons where id = p_person_id;
  if subject.id is null or subject.organization_id is distinct from (select app.current_organization_id()) then
    raise exception 'document reading denied' using errcode = '42501';
  end if;
  perform app.require_active_staff(
    subject.organization_id,
    array['firm_owner', 'licensed_consultant', 'case_manager', 'assistant']::public.org_role[],
    false
  );
  if app.can_read_person(subject.id) is distinct from true then
    raise exception 'document reading denied' using errcode = '42501';
  end if;
  if p_matter_id is not null and (
    app.can_read_matter(p_matter_id) is distinct from true
    or not exists (
      select 1 from public.matter_participants participant
      where participant.matter_id = p_matter_id
        and participant.person_id = subject.id
        and participant.organization_id = subject.organization_id
    )
  ) then
    raise exception 'document reading denied' using errcode = '42501';
  end if;
  if length(asked_text) < 1 or length(asked_text) > 1000 then
    raise exception 'Ask a question of 1 to 1000 characters.' using errcode = '22023';
  end if;
  if app.llama_cloud_enabled(subject.organization_id) is distinct from true then
    raise exception 'Document reading is off for this firm.' using errcode = '42501';
  end if;
  select * into idx
  from public.llama_client_indexes
  where organization_id = subject.organization_id and person_id = subject.id;
  if idx.index_id is null or idx.index_status is distinct from 'ready' then
    raise exception 'This client''s documents are not searchable yet.' using errcode = '22023';
  end if;
  select * into existing
  from public.llama_queries
  where organization_id = subject.organization_id
    and person_id = subject.id
    and asked_by = (select auth.uid())
    and llama_queries.question = asked_text
    and status = 'answered'
    and created_at > statement_timestamp() - interval '1 minute'
  order by created_at desc
  limit 1;
  if existing.id is not null then
    return jsonb_build_object('query_id', existing.id, 'already', true, 'answer', existing.answer, 'citations', existing.citations);
  end if;
  select count(*) into recent
  from public.llama_queries
  where asked_by = (select auth.uid())
    and created_at > statement_timestamp() - interval '1 hour';
  if recent >= 30 then
    raise exception 'Too many questions this hour. Try again later.' using errcode = '22023';
  end if;
  insert into public.llama_queries (organization_id, person_id, matter_id, asked_by, question)
  values (subject.organization_id, subject.id, p_matter_id, (select auth.uid()), asked_text)
  returning id into query_id;
  return jsonb_build_object(
    'query_id', query_id,
    'already', false,
    'index_id', idx.index_id,
    'files', coalesce((
      select jsonb_agg(jsonb_build_object(
        'directory_file_id', file.directory_file_id,
        'version_id', file.document_version_id
      ))
      from public.llama_indexed_files file
      where file.organization_id = subject.organization_id
        and file.person_id = subject.id
        and file.purged_at is null
        and file.directory_file_id is not null
    ), '[]'::jsonb)
  );
end;
$$;
revoke all on function public.llama_prepare_query(uuid, uuid, text) from public, anon;
grant execute on function public.llama_prepare_query(uuid, uuid, text) to authenticated;

create function public.llama_complete_query(p_query_id uuid, p_answer text, p_citations jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  asked public.llama_queries%rowtype;
  item jsonb;
  version_id uuid;
  kept jsonb := '[]'::jsonb;
      quote text;
      page_start integer;
      page_end integer;
  filename text;
  stored_answer text;
begin
  select * into asked from public.llama_queries where id = p_query_id for update;
  if asked.id is null
     or asked.organization_id is distinct from (select app.current_organization_id())
     or asked.asked_by is distinct from (select auth.uid())
     or asked.status is distinct from 'pending' then
    raise exception 'document reading denied' using errcode = '42501';
  end if;
  perform app.require_active_staff(
    asked.organization_id,
    array['firm_owner', 'licensed_consultant', 'case_manager', 'assistant']::public.org_role[],
    false
  );
  if jsonb_typeof(p_citations) = 'array' then
    for item in select value from jsonb_array_elements(p_citations) loop
      begin
        version_id := (item ->> 'version_id')::uuid;
      exception when invalid_text_representation then
        version_id := null;
      end;
      if version_id is null then
        continue;
      end if;
      filename := null;
      select ver.original_filename into filename
      from public.document_versions ver
      join public.documents doc on doc.id = ver.document_id and doc.organization_id = ver.organization_id
      where ver.id = version_id
        and ver.organization_id = asked.organization_id
        and doc.person_id = asked.person_id
        and app.can_read_document(doc.id);
      if filename is null then
        continue;
      end if;
      quote := left(regexp_replace(coalesce(item ->> 'quote', ''), '[[:cntrl:]]+', ' ', 'g'), 400);
      page_start := case when coalesce(item ->> 'page_start', '') ~ '^[0-9]{1,4}$' then (item ->> 'page_start')::integer else null end;
      page_end := case when coalesce(item ->> 'page_end', '') ~ '^[0-9]{1,4}$' then (item ->> 'page_end')::integer else null end;
      if quote = '' then
        continue;
      end if;
      kept := kept || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'version_id', version_id, 'filename', filename, 'page_start', page_start, 'page_end', page_end, 'quote', quote
      )));
    end loop;
  end if;
  if jsonb_array_length(kept) = 0 then
    stored_answer := 'No passage in this client''s documents supported an answer.';
  else
    stored_answer := nullif(left(regexp_replace(coalesce(p_answer, ''), '[[:cntrl:]]+', ' ', 'g'), 4000), '');
    if stored_answer is null then
      stored_answer := 'No passage in this client''s documents supported an answer.';
      kept := '[]'::jsonb;
    end if;
  end if;
  update public.llama_queries
  set answer = stored_answer, citations = kept, status = 'answered'
  where id = asked.id;
  perform app.record_audit_event(
    asked.organization_id, 'llama.query', 'public.llama_queries', asked.id, 'success',
    jsonb_build_object('person_id', asked.person_id, 'citations', jsonb_array_length(kept))
  );
  return jsonb_build_object('answer', stored_answer, 'citations', kept);
end;
$$;
revoke all on function public.llama_complete_query(uuid, text, jsonb) from public, anon;
grant execute on function public.llama_complete_query(uuid, text, jsonb) to authenticated;

create function public.llama_matter_review(p_matter_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  matter public.matters%rowtype;
  org uuid;
begin
  select * into matter from public.matters where id = p_matter_id;
  org := (select app.current_organization_id());
  if matter.id is null or matter.organization_id is distinct from org or app.can_read_matter(matter.id) is distinct from true then
    raise exception 'document reading denied' using errcode = '42501';
  end if;
  perform app.require_active_staff(
    org,
    array['firm_owner', 'licensed_consultant', 'case_manager', 'assistant']::public.org_role[],
    false
  );
  return jsonb_build_object(
    'global_enabled', coalesce((select flag.enabled from public.feature_flags flag where flag.key = 'documents.llama_cloud'), false),
    'firm_enabled', coalesce((
      select override.enabled from public.feature_flag_overrides override
      where override.flag_key = 'documents.llama_cloud' and override.organization_id = org
    ), false),
    'effective', app.llama_cloud_enabled(org),
    'sections', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', section.id,
        'person_id', section.person_id,
        'document_type', section.document_type,
        'confidence', section.confidence,
        'page_start', section.page_start,
        'page_end', section.page_end,
        'status', section.status,
        'reasoning', section.reasoning
      ) order by section.created_at)
      from public.llama_sections section
      join public.document_matter_refs ref
        on ref.document_id = section.document_id
       and ref.organization_id = section.organization_id
       and ref.matter_id = matter.id
       and ref.removed_at is null
      where section.organization_id = org
    ), '[]'::jsonb),
    'suggestions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', suggestion.id,
        'section_id', suggestion.section_id,
        'person_id', suggestion.person_id,
        'kind', suggestion.kind,
        'field_key', suggestion.field_key,
        'value', suggestion.value,
        'page', suggestion.page,
        'quote', suggestion.quote,
        'expires_soon', suggestion.expires_soon,
        'status', suggestion.status
      ) order by suggestion.created_at)
      from public.llama_suggestions suggestion
      join public.llama_sections section on section.id = suggestion.section_id
      join public.document_matter_refs ref
        on ref.document_id = section.document_id
       and ref.organization_id = section.organization_id
       and ref.matter_id = matter.id
       and ref.removed_at is null
      where suggestion.organization_id = org
    ), '[]'::jsonb),
    'queries', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', asked.id,
        'person_id', asked.person_id,
        'question', asked.question,
        'answer', asked.answer,
        'citations', asked.citations,
        'status', asked.status
      ) order by asked.created_at desc)
      from (
        select query.*
        from public.llama_queries query
        join public.matter_participants participant
          on participant.person_id = query.person_id
         and participant.matter_id = matter.id
         and participant.organization_id = org
        where query.organization_id = org and query.status = 'answered'
        order by query.created_at desc
        limit 20
      ) asked
    ), '[]'::jsonb),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', person.id,
        'name', person.display_name,
        'index_ready', exists (
          select 1 from public.llama_client_indexes idx
          where idx.organization_id = org and idx.person_id = person.id and idx.index_status = 'ready' and idx.index_id is not null
        )
      ) order by person.display_name)
      from public.persons person
      join public.matter_participants participant
        on participant.person_id = person.id and participant.matter_id = matter.id and participant.organization_id = org
      where person.organization_id = org and app.can_read_person(person.id)
    ), '[]'::jsonb)
  );
end;
$$;
revoke all on function public.llama_matter_review(uuid) from public, anon;
grant execute on function public.llama_matter_review(uuid) to authenticated;

-- The scheduler posts to the app while a job or a purge is due. Polling is the documented
-- LlamaCloud completion path; this does not wait on the provider inside Postgres.
create function app.kick_llama_pipeline()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  url text;
  secret text;
begin
  if not exists (
    select 1 from public.llama_pipeline_jobs job
    where job.stage not in ('ready', 'failed') and job.next_attempt_at <= statement_timestamp()
    union all
    select 1 from public.llama_purges purge
    where purge.status = 'pending' and purge.next_attempt_at <= statement_timestamp()
  ) then
    return;
  end if;
  select decrypted_secret into url from vault.decrypted_secrets where name = 'email_dispatch_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'email_dispatch_secret';
  if url is null or secret is null or url !~ '^https://[^/]+/api/email/dispatch$' then
    return;
  end if;
  perform net.http_post(
    url := regexp_replace(url, '/api/email/dispatch$', '/api/documents/llama/run'),
    headers := jsonb_build_object('Authorization', 'Bearer ' || secret, 'Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 90000
  );
end;
$$;
revoke all on function app.kick_llama_pipeline() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron')
     and exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net;
    create extension if not exists pg_cron;
    perform cron.schedule('casevoya-llama-pipeline', '* * * * *', 'select app.kick_llama_pipeline()');
  end if;
end;
$$;

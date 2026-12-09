-- =============================================================================
-- 0071 — Supervisor from the Buildertrend job's responsáveis (pedido #7, Camila Haase, 12/08/26).
--   Every Buildertrend job has two people in its Project Manager field: the SUPERVISOR is the one that is not
--   Camila Haase or Carlos Basilio (those two are the PMs). ops/scripts/sync_job_supervisors.mjs reads the field
--   every daily round, writes what it derived here and in ops.job_contacts, and logs each replaced supervisor.
--   ops.bt_jobs: responsibles (raw field), supervisor / pm (derived), supervisor_issue (not exactly one supervisor).
--   ops.job_supervisor_changes: each time the job's supervisor was replaced (for the partners to review).
--   ops.v_job_supervisor_review: open changes + jobs without exactly one identifiable supervisor.
-- =============================================================================
alter table ops.bt_jobs add column if not exists responsibles text[];
alter table ops.bt_jobs add column if not exists supervisor text;
alter table ops.bt_jobs add column if not exists pm text;
alter table ops.bt_jobs add column if not exists supervisor_issue text;

create table if not exists ops.job_supervisor_changes (
  id              bigserial primary key,
  job_id          uuid references ops.jobs(id) on delete cascade,
  job_number      text,
  bt_job_id       bigint,
  old_supervisor  text,
  new_supervisor  text,
  responsibles    text[],
  changed_at      timestamptz not null default now(),
  reviewed_at     timestamptz,
  reviewed_by     text
);
create index if not exists idx_ops_job_supervisor_changes_job on ops.job_supervisor_changes(job_id);
alter table ops.job_supervisor_changes enable row level security;

create or replace view ops.v_job_supervisor_review with (security_invoker = true) as
  select 'replaced' as kind, c.job_number, c.old_supervisor, c.new_supervisor, c.responsibles, null::text as issue, c.changed_at as at
    from ops.job_supervisor_changes c where c.reviewed_at is null
  union all
  select 'issue', coalesce(j.job_number, b.job_number), null, b.supervisor, b.responsibles, b.supervisor_issue, b.updated_at
    from ops.bt_jobs b left join ops.jobs j on j.bt_job_id = b.bt_job_id
   where b.supervisor_issue is not null and coalesce(b.bt_status, 'Open') <> 'Closed';
revoke all on ops.job_supervisor_changes, ops.v_job_supervisor_review from anon, authenticated;

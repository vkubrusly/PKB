-- =============================================================================
-- 0068 — Every Buildertrend job is monitored (Victor, 12/01/26: "todas que estiverem no Buildertrend preciso você
-- monitorando"; a job without the parcel ID → e-mail to Guilherme, cc Victor and Carlos, asking to fill it in).
--   ops.bt_jobs gains what the Jobs List shows (ZIP, county, model, permit number, Presale/Open/Warranty).
--   ops.bt_parcel_requests: when the parcel request for a job went out (one e-mail for all, a reminder a week later).
-- =============================================================================
alter table ops.bt_jobs add column if not exists zip text;
alter table ops.bt_jobs add column if not exists county text;
alter table ops.bt_jobs add column if not exists model text;
alter table ops.bt_jobs add column if not exists permit text;
alter table ops.bt_jobs add column if not exists bt_status text;
create table if not exists ops.bt_parcel_requests (
  bt_job_id      bigint primary key,
  job_name       text,
  first_sent_at  timestamptz not null default now(),
  last_sent_at   timestamptz not null default now(),
  resolved_at    timestamptz
);
alter table ops.bt_parcel_requests enable row level security;

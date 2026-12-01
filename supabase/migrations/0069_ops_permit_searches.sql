-- 0069 — every house without a building permit is searched daily in its portal (rules/bt_jobs_monitor.mjs);
-- the last search per house: when, what was found, why nothing (Victor, 12/01/26: no house left unmonitored).
create table if not exists ops.permit_searches (
  job_id        uuid primary key references ops.jobs(id) on delete cascade,
  searched_at   timestamptz not null default now(),
  found_number  text,
  note          text
);
alter table ops.permit_searches enable row level security;

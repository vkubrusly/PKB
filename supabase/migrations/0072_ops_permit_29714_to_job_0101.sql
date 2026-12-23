-- =============================================================================
-- 0072 — Marion building permit BLDR-26-12-29714 belongs to house 0101, not 0075 (change request #10;
-- confirmed by Victor on 12/22/26). 0075 was cancelled on 12/03/26 and 0101 is the same lot (parcel 8006-0682-11,
-- same owner and model). While the permit sat on the cancelled house, bt_jobs_monitor refused to link it to 0101.
-- Moves the one permit case; idempotent. To undo: point job_id back to house 0075.
-- =============================================================================
with moved as (
  update ops.permit_cases c set job_id = dst.id
  from ops.jobs src, ops.jobs dst
  where c.portal = 'energov:marion' and c.number = 'BLDR-26-12-29714' and c.kind = 'building'
    and src.id = c.job_id and src.job_number = '0075' and src.status = 'cancelled'
    and dst.org_id = src.org_id and dst.job_number = '0101' and dst.parcel = src.parcel
    and not exists (select 1 from ops.permit_cases x where x.job_id = dst.id and x.kind = 'building')
  returning c.job_id, c.number
)
insert into ops.permit_searches (job_id, searched_at, found_number, note)
select job_id, now(), number, 'movido da casa 0075 (cancelada) para a 0101 — Victor, 12/22/26' from moved
on conflict (job_id) do update set searched_at = now(), found_number = excluded.found_number, note = excluded.note;

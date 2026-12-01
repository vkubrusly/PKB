#!/usr/bin/env node
// =============================================================================
// bt_jobs_monitor.mjs — every Buildertrend job is monitored (Victor, 12/01/26: "todas que estiverem no Buildertrend
// preciso você monitorando").
//   1. A job in Buildertrend (Presale, Open, Warranty — ops.bt_jobs, loaded daily from the Jobs List) that is not a
//      house in PKB Ops is added to ops.jobs (Warranty → completed; otherwise licensing).
//   2. A house without a building permit in PKB Ops gets one: the number typed in Buildertrend's Permit field, or —
//      Marion — the county portal searched by the street address: one "New Construction" permit at that house
//      number is linked. From then on the daily round collects it like any other permit.
//   3. A Buildertrend job without the parcel ID (so the county cannot be searched) → one e-mail to Guilherme, cc
//      Victor and Carlos, asking to fill it in; a reminder a week later while it is still missing.
//   node rules/bt_jobs_monitor.mjs [--dry-run] [--no-search] [--no-mail]
// =============================================================================
import { sql, q, DRY, orgId, usDate } from './lib.mjs';
import { sendEmail } from '../notify/email.mjs';
import { makeFinder, portalsFor } from './permit_find.mjs';
import { listPermits } from '../collectors/permit_lists.mjs';

const NO_SEARCH = process.argv.includes('--no-search');
const NO_MAIL = process.argv.includes('--no-mail');
const org = await orgId();
const bt = await sql(`select * from ops.bt_jobs where coalesce(bt_status, '') <> 'Closed' order by name`);
if (!bt.length) { console.log('bt_jobs_monitor: ops.bt_jobs is empty'); process.exit(0); }

// ---- 1. Buildertrend jobs that are not houses yet ----------------------------------------------------------------
const jobs = await sql(`select id, job_number, bt_job_id, address, parcel, county, status from ops.jobs where org_id = ${q(org)}`);
const addrOf = (b) => [b.street, b.city, b.zip ? `FL ${b.zip}` : 'FL'].filter(Boolean).join(', ');
let added = 0;
for (const b of bt) {
  if (!b.job_number) continue;   // PRIME jobs have no PKB number
  const j = jobs.find((x) => String(x.bt_job_id) === String(b.bt_job_id) || x.job_number === b.job_number);
  if (j) {
    // Fill what PKB Ops does not have yet (never overwrites).
    const set = [];
    if (!j.bt_job_id) set.push(`bt_job_id = ${b.bt_job_id}, bt_job_name = ${q(b.name)}`);
    if (!j.parcel && b.parcel) set.push(`parcel = ${q(b.parcel)}`);
    if (!j.county && b.county) set.push(`county = ${q(b.county)}`);
    if (set.length) { console.log(`${j.job_number}: filled from Buildertrend — ${set.join(', ')}`); if (!DRY) await sql(`update ops.jobs set ${set.join(', ')}, updated_at = now() where id = ${q(j.id)}`); }
    continue;
  }
  const status = b.bt_status === 'Warranty' ? 'completed' : 'licensing';
  console.log(`ADD ${b.job_number} ${b.name} [${b.bt_status || '?'}] → ${status}`);
  added++;
  if (!DRY) await sql(`insert into ops.jobs (org_id, job_number, bt_job_id, bt_job_name, address, parcel, county, model, status, note)
    values (${q(org)}, ${q(b.job_number)}, ${b.bt_job_id}, ${q(b.name)}, ${q(addrOf(b))}, ${q(b.parcel)}, ${q(b.county)}, ${q(b.model)}, ${q(status)},
      ${q(`added from Buildertrend ${usDate(new Date())} (${b.bt_status || 'job'})`)})
    on conflict (org_id, job_number) do nothing`);
}

// ---- 2. Houses without a building permit: searched every day in their portal ---------------------------------------
// Buildertrend's Permit field first; else the portal (permit_find.mjs: parcel where the portal searches by parcel,
// otherwise the address, and the permits PKB's own Fast Track / ProjectDox logins list). Every search is kept in
// ops.permit_searches, so a house without a permit yet shows when it was last looked for and what was found.
const open = await sql(`select j.id, j.job_number, j.address, j.county, coalesce(j.parcel, b.parcel) parcel, j.bt_job_id, b.permit bt_permit
  from ops.jobs j left join ops.bt_jobs b on b.bt_job_id = j.bt_job_id
  where j.org_id = ${q(org)} and j.status not in ('completed', 'cancelled')
    and not exists (select 1 from ops.permit_cases c where c.job_id = j.id and c.kind = 'building' and c.number is not null)
  order by j.job_number`);
const report = { linked: [], none: [] };
const lists = NO_SEARCH || !open.length ? [] : await listPermits([], { quiet: true }).catch((e) => { console.log(`permit lists: ${e.message}`); return []; });
const finder = await makeFinder({ lists });
const keep = async (j, found, note) => { if (!DRY) await sql(`insert into ops.permit_searches (job_id, searched_at, found_number, note) values (${q(j.id)}, now(), ${q(found)}, ${q(note)})
  on conflict (job_id) do update set searched_at = now(), found_number = excluded.found_number, note = excluded.note`); };
for (const j of open) {
  const btPermit = String(j.bt_permit || '').trim().toUpperCase();
  const portals = portalsFor(j);
  let r;
  if (btPermit && portals.length) r = { number: btPermit, portal: portals[0], note: 'campo Permit do Buildertrend' };
  else if (NO_SEARCH) continue;
  else r = await finder.find(j);
  if (r.number) {
    const taken = await sql(`select j.job_number from ops.permit_cases c join ops.jobs j on j.id = c.job_id where c.org_id = ${q(org)} and c.portal = ${q(r.portal)} and c.number = ${q(r.number)} and c.job_id <> ${q(j.id)}`);
    if (taken.length) { console.log(`${j.job_number}: ${r.number} already belongs to house ${taken[0].job_number} — not linked`); await keep(j, null, `${r.number} já está na casa ${taken[0].job_number} (casa duplicada?)`); report.none.push(`${j.job_number} (duplicada de ${taken[0].job_number})`); continue; }
    console.log(`LINK ${j.job_number}: ${r.number} (${r.portal}) — ${r.note}`);
    if (!DRY) await sql(`insert into ops.permit_cases (org_id, job_id, kind, portal, number, applied_at, tracked_by, ops_status)
      values (${q(org)}, ${q(j.id)}, 'building', ${q(r.portal)}, ${q(r.number)}, ${r.applied ? q(r.applied) : 'null'}, 'pkb', 'in_review')
      on conflict (org_id, portal, number) where number is not null do nothing`);
    await keep(j, r.number, r.note);
    report.linked.push(`${j.job_number} ${r.number}`);
  } else {
    console.log(`${j.job_number}: no permit yet — ${r.note}`);
    await keep(j, null, r.note);
    report.none.push(j.job_number);
  }
}
await finder.close();

// ProjectDox (City of Orlando) has no permit collector: its status comes from the project list PKB's login sees.
for (const l of lists.filter((x) => x.portal === 'projectdox:orlando')) {
  const number = l.number || (/\bBLD\d{4}-\d+/.exec(l.text) || [])[0];
  const st = (/(In Review|Issued|Approved|Corrections? Required|Resubmittal Required|On Hold|Closed|Finaled?)/i.exec(l.text) || [])[1];
  if (!number || !st || DRY) continue;
  const ops = /issued|approved/i.test(st) ? 'issued' : /correction|resubmit/i.test(st) ? 'corrections' : /final|closed/i.test(st) ? 'finaled' : 'in_review';
  await sql(`update ops.permit_cases set portal_status = ${q(st)}, ops_status = ${q(ops)}, last_collected_at = now() where portal = 'projectdox:orlando' and number = ${q(number)}`);
}

// ---- 3. Jobs without the parcel ID → ask Guilherme -----------------------------------------------------------------
const reqs = await sql(`select * from ops.bt_parcel_requests`);
const noParcel = bt.filter((b) => !String(b.parcel || '').trim());
if (!DRY) await sql(`update ops.bt_parcel_requests set resolved_at = now() where resolved_at is null
  and bt_job_id in (${bt.filter((b) => String(b.parcel || '').trim()).map((b) => b.bt_job_id).join(',') || 'null'})`);
const due = noParcel.filter((b) => { const r = reqs.find((x) => String(x.bt_job_id) === String(b.bt_job_id)); return !r || r.resolved_at || Date.now() - new Date(r.last_sent_at) > 7 * 86400000; });
if (due.length && !NO_MAIL) {
  const reminder = due.some((b) => reqs.find((x) => String(x.bt_job_id) === String(b.bt_job_id) && !x.resolved_at));
  const text = `Guilherme,

${reminder ? 'Lembrete: ' : ''}${due.length === 1 ? 'este job do Buildertrend está' : `estes ${due.length} jobs do Buildertrend estão`} sem o Parcel ID preenchido. Sem ele não consigo buscar a casa no condado (endereço oficial, permit) para seguir o monitoramento:

${due.map((b) => `- ${b.name} (${b.bt_status || 'job'})${b.county ? ` — ${b.county}` : ''}`).join('\n')}

Pode preencher o campo "Parcial ID" no Buildertrend (Job Info)? Assim que aparecer, a casa entra no monitoramento na rodada seguinte.

PKB Ops`;
  const subject = `${reminder ? 'Lembrete — ' : ''}Parcel ID faltando no Buildertrend (${due.length} job${due.length > 1 ? 's' : ''})`;
  console.log(`MAIL to guilherme (cc victor, carlos): ${subject}\n${due.map((b) => `  ${b.name}`).join('\n')}`);
  if (!DRY) {
    const r = await sendEmail({ to: 'guilherme@pkbhomes.com', cc: ['victor@pkbhomes.com', 'carlos@pkbhomes.com'], subject, text, alwaysCc: false });
    if (!r.dryRun) for (const b of due) await sql(`insert into ops.bt_parcel_requests (bt_job_id, job_name) values (${b.bt_job_id}, ${q(b.name)})
      on conflict (bt_job_id) do update set last_sent_at = now(), resolved_at = null, job_name = excluded.job_name`);
  }
}
console.log(`bt_jobs_monitor: ${bt.length} Buildertrend jobs · ${added} added · permits linked ${report.linked.length} · searched, no permit yet ${report.none.length} · without parcel ${noParcel.length}${DRY ? ' · DRY RUN' : ''}`);
if (report.none.length) console.log(`  no permit yet: ${report.none.join(', ')}`);

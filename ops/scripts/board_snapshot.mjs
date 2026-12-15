#!/usr/bin/env node
// =============================================================================
// board_snapshot.mjs — builds the PKB Ops portal data (budget.pkbhomes.com/ops/) and stores it
// in ops.snapshots (kind 'board'): one row per job, the per-job file (permits with the full
// review history, inspections, holds, pauses, inspection progress, construction clock, photos,
// invoices) and the chart aggregates. Runs at the end of every ops-daily round.
// Duplicate "S###" jobs (created by the first unattended run) are folded into the original job.
//   node scripts/board_snapshot.mjs [--out board.json] [--no-store]
// =============================================================================
import { sql } from './sb.mjs';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { clock, summarize } from '../analysis/construction_clock.mjs';
import { progressAll } from '../analysis/inspection_progress.mjs';
import { failuresAll } from '../analysis/inspection_failures.mjs';
import { jobPhase, phaseAverages, PHASES, STANDBY } from '../analysis/phase_board.mjs';

const prog = await progressAll();
// CO date: ops.jobs.co_at when set, else the building permit's final date once the county shows the CO.
const coDate = (b) => (b?.finaled_at && b.finaled_at <= new Date().toISOString().slice(0, 10) && /certificate of occupancy|\bc\.?o\.?\b|finaled/i.test(b.portal_status || '') ? b.finaled_at : null);
const d = (x) => (x ? String(x).slice(0, 10) : null);
const short = (s) => (s || '').replace(/ - 1 ?& ?2 Res(idential)? Fam(ily)?/i, '').replace(/1&2 Res Fam/i, '').replace(/ \((Permits|Building Permits|Permit & Plan|Permits & 911 Plans)\)/, '').replace(/ Department Review$/, '').trim();
const norm = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Buildertrend Daily Logs (ops.daily_logs): who wrote each one and when, Florida time.
const DL = await sql(`select job_number, log_date, to_char(logged_at, 'YYYY-MM-DD HH24:MI') at, author, title, left(notes, 1500) notes from ops.daily_logs where job_number is not null order by logged_at desc nulls last`);
const mail = await sql(`select job_number, category, received_at, subject, parsed from ops.inbound_emails where job_number is not null order by received_at desc`);
const [jobs, contacts, pauses, cases, subs, revs, insps, holds] = await Promise.all([
  sql(`select id, org_id, latitude, longitude, permit_office, job_number, company, status, address, parcel, county, model, owner_name, signed_at, second_draw_at, turtle_state, note, co_at, bt_job_id, photos_last_at, photos_last_by, photos_last_folder, photos_last_daily_log, photos_count from ops.jobs`),
  sql(`select job_id, role, name from ops.job_contacts`),
  sql(`select job_id, reason, started_at, ended_at, note from ops.job_pauses`),
  sql(`select c.id, c.job_id, c.kind, c.portal, c.number, c.portal_status, c.ops_status, c.ball_with, c.tracked_by, c.requested_at, c.applied_at, c.issued_at, c.finaled_at, mq.stage from ops.permit_cases c left join ops.monitoring_queue mq on mq.permit_case_id=c.id`),
  sql(`select permit_case_id, round, type, status, submitted_at, due_at, completed_at from ops.submittals order by round`),
  sql(`select permit_case_id, round, department, status, failed, reviewer, due_at, completed_at, comments from ops.review_items order by round, department`),
  sql(`select permit_case_id, number, type, status, passed, failed, coalesce(actual_at, scheduled_at, requested_at) at, inspector, comments from ops.inspections order by 4`),
  sql(`select permit_case_id, name, type, blocking, active, created_at, comments from ops.holds`),
]);

// --- fold duplicate S jobs into their originals (same parcel or address)
const byKey = new Map();
for (const j of jobs.filter((j) => !/^S/.test(j.job_number))) { if (j.parcel) byKey.set('p' + j.parcel, j); byKey.set('a' + norm(j.address), j); }
const canon = new Map(); // job id -> canonical job
for (const j of jobs) canon.set(j.id, /^S/.test(j.job_number) ? (byKey.get('p' + j.parcel) || byKey.get('a' + norm(j.address)) || j) : j);
const keep = jobs.filter((j) => canon.get(j.id) === j);

const BTF = new URL('../data/buildertrend/job_fields.json', import.meta.url);
const btf = existsSync(BTF) ? JSON.parse(readFileSync(BTF, 'utf8')) : { jobs: [] };
const BT = new Map((btf.jobs || btf).map((r) => [String(r.jobId), r]));
const J = new Map(keep.map((j) => [j.id, {
  bt: BT.get(String(j.bt_job_id)) || null,
  job_number: j.job_number, company: j.company, status: j.status, address: j.address, parcel: j.parcel, county: j.county, model: j.model,
  owner: j.owner_name, signed_at: d(j.signed_at), second_draw_at: d(j.second_draw_at), turtle_state: j.turtle_state, note: j.note, co_at: d(j.co_at),
  supervisor: null, pms: [], pauses: [], permits: [],
}]));
for (const c of contacts) { const x = J.get(canon.get(c.job_id)?.id); if (!x) continue; if (c.role === 'supervisor') x.supervisor = c.name; else if (c.role === 'pm') x.pms.push(c.name); }
const seenPause = new Set();
for (const p of pauses) {
  const x = J.get(canon.get(p.job_id)?.id); if (!x) continue;
  const k = x.job_number + p.reason + (p.ended_at ? 'e' : 'o'); if (seenPause.has(k)) continue; seenPause.add(k);
  x.pauses.push({ reason: p.reason, since: d(p.started_at), ended: d(p.ended_at), note: p.note });
}
const C = new Map();
for (const c of cases) {
  const x = J.get(canon.get(c.job_id)?.id); if (!x) continue;
  const pc = { kind: c.kind, portal: c.portal, number: c.number, portal_status: c.portal_status, ops_status: c.ops_status, stage: c.stage, ball_with: c.ball_with, tracked_by: c.tracked_by,
    requested_at: d(c.requested_at), applied_at: d(c.applied_at), issued_at: d(c.issued_at), finaled_at: d(c.finaled_at), rounds: [], inspections: [], holds: [] };
  x.permits.push(pc); C.set(c.id, pc);
}
for (const s of subs) { const pc = C.get(s.permit_case_id); if (pc) pc.rounds.push({ round: s.round, type: s.type, status: s.status, submitted_at: d(s.submitted_at), due_at: d(s.due_at), completed_at: d(s.completed_at), reviews: [] }); }
for (const r of revs) {
  const pc = C.get(r.permit_case_id); if (!pc) continue;
  let rd = pc.rounds.find((x) => x.round === r.round);
  if (!rd) { rd = { round: r.round, reviews: [] }; pc.rounds.push(rd); }
  rd.reviews.push({ department: short(r.department), status: r.status, failed: r.failed, reviewer: r.reviewer, due_at: d(r.due_at), completed_at: d(r.completed_at), comments: r.comments || null });
}
for (const pc of C.values()) pc.rounds.sort((a, b) => (a.round ?? 0) - (b.round ?? 0));
for (const i of insps) { const pc = C.get(i.permit_case_id); if (pc) pc.inspections.push({ type: short(i.type), status: i.status, passed: i.passed, failed: i.failed, at: d(i.at), inspector: i.inspector, comments: i.comments || undefined }); }
for (const h of holds) { const pc = C.get(h.permit_case_id); if (pc) pc.holds.push({ name: h.name, type: h.type, blocking: h.blocking, active: h.active, since: d(h.created_at), comments: h.comments }); }

// --- row summary per job (building permit drives the stage)
const rows = [];
const files = {};
const DL7 = new Date(Date.now() - 7 * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
for (const [xid, x] of J) {
  // drop placeholder septic cases copied from a duplicate S job
  if (x.permits.filter((p) => p.kind === 'septic').length > 1) x.permits = x.permits.filter((p) => !(p.kind === 'septic' && /^SEPTIC-S/.test(p.number || '')));
  x.permits.sort((a, b) => (a.kind === 'building' ? -1 : 1) - (b.kind === 'building' ? -1 : 1) || String(a.applied_at).localeCompare(String(b.applied_at)));
  const b = x.permits.find((p) => p.kind === 'building');
  const p = prog.jobs[x.job_number];
  if (p?.supported) x.progress = p;
  const fails = b ? b.inspections.filter((i) => i.failed) : [];
  const passed = b ? b.inspections.filter((i) => i.passed).sort((a, c) => String(c.at).localeCompare(String(a.at))) : [];
  const lastRound = b?.rounds.at(-1);
  const openCorr = lastRound?.reviews.filter((r) => r.failed) || [];
  // 2nd invoice paid: earliest Buildertrend "paid" e-mail for the 2nd Installment of this job.
  const paid2 = mail.filter((m) => m.job_number === x.job_number && m.category === 'bt_invoice_paid' && /2nd\s+installment/i.test(m.parsed?.title || '')).map((m) => d(m.received_at)).sort()[0] || null;
  const ck = b ? clock({ second_invoice_paid_at: paid2, status: x.status, bt_closed: x.bt ? (x.bt.btStatus ? /warranty|closed/i.test(x.bt.btStatus) : x.bt.status !== 1) : false, bt_actual_start: x.bt?.actualStart, bt_actual_completion: x.bt?.actualCompletion, issued_at: b.issued_at, co_at: x.co_at || coDate(b), second_draw_at: x.second_draw_at, pauses: x.pauses, inspections: b.inspections }) : { phase: 'no_permit' };
  x.clock = ck;
  const ph = jobPhase(x, b, ck);
  x.phase_entries = ph.entries;
  x.mail = mail.filter((m) => m.job_number === x.job_number && m.category.startsWith('bt_invoice')).filter((m, i, a) => a.findIndex((o) => (o.parsed?.invoice_id || o.parsed?.title) === (m.parsed?.invoice_id || m.parsed?.title)) === i).slice(0, 12).map((m) => ({ at: d(m.received_at), paid: m.category === 'bt_invoice_paid', title: m.parsed?.title, amount: m.parsed?.invoice_amount ?? m.parsed?.amount, status: m.parsed?.status }));
  const pj = jobs.filter((o) => canon.get(o.id)?.id === xid && o.photos_last_at).sort((m, n) => String(n.photos_last_at).localeCompare(String(m.photos_last_at)))[0];
  const ts = (v) => (v ? new Date(v).toISOString().slice(0, 16).replace('T', ' ') : null);
  x.photos = pj ? { last_upload: ts(pj.photos_last_at), by: pj.photos_last_by, folder: pj.photos_last_folder, daily_log: ts(pj.photos_last_daily_log), total_site_photos: pj.photos_count } : null;
  rows.push({
    photos_last_at: x.photos?.last_upload?.slice(0, 10) || null, photos_last_by: x.photos?.by || null, photos_total: x.photos?.total_site_photos ?? null,
    last_daily_log: d(DL.find((l) => l.job_number === x.job_number)?.log_date) || d(mail.find((m) => m.job_number === x.job_number && m.category === 'bt_daily_log')?.received_at),
    last_daily_log_at: DL.find((l) => l.job_number === x.job_number)?.at || null, last_daily_log_by: DL.find((l) => l.job_number === x.job_number)?.author || null,
    daily_logs_7d: DL.filter((l) => l.job_number === x.job_number && d(l.log_date) >= DL7).length,
    phase: ph.phase, phase_since: ph.since, standby: ph.standby, standby_since: ph.standby_since,
    clock_phase: ck.phase, build_start: ck.start || null, build_start_src: ck.startSource || null, build_days: ck.buildDays ?? null,
    finished_at: ck.finishedAt || null, finish_src: ck.finishSource || null, days_awaiting_co: ck.daysAwaitingCO ?? null,
    wait_to_start: ck.waitToStart ?? null, waiting_days: ck.waitingDays ?? null, wait_excuse: ck.excuse || null,
    permit_office: jobs.find((o) => o.job_number === x.job_number)?.permit_office || null,
    job_number: x.job_number, company: x.company, address: x.address, county: x.county, model: x.model, status: x.status, supervisor: x.supervisor, signed_at: x.signed_at,
    turtle: x.turtle_state !== 'none' ? x.turtle_state : null, pause: x.pauses.find((q) => !q.ended)?.reason || null,
    permit: b?.number || null, portal: b?.portal || null, stage: b?.stage || 'pre', ops_status: b?.ops_status || null,
    applied_at: b?.applied_at || null, issued_at: b?.issued_at || null, rounds: b?.rounds.length || 0,
    failed_depts_last_round: openCorr.map((r) => r.department), last_round_at: lastRound?.completed_at || lastRound?.submitted_at || null,
    reviews_collected: !!b?.rounds.some((r) => r.reviews.length),
    active_holds: b ? b.holds.filter((h) => h.active && h.blocking).length : 0,
    inspections: b?.inspections.length || 0, failed_inspections: fails.length,
    last_passed: passed[0] ? `${passed[0].type} (${passed[0].at})` : null,
    insp_progress: p?.supported ? `${p.passed}/${p.required}` : null, insp_pct: p?.supported ? p.percent : null,
    insp_next: p?.supported ? p.next : null, insp_failed_open: p?.supported ? p.failedOpen.map((f) => f.name) : [],
    ready_for_finals_est: p?.supported ? p.readyForFinalsEstimate : null,
  });
  x.daily_logs = DL.filter((l) => l.job_number === x.job_number).slice(0, 15).map((l) => ({ date: d(l.log_date), at: l.at, by: l.author, title: l.title, notes: l.notes }));
  x.permit_office = jobs.find((o) => o.job_number === x.job_number)?.permit_office || null;
  files[x.job_number] = x;
}
rows.sort((a, b) => a.job_number.localeCompare(b.job_number));

// --- aggregates
const pkb = rows.filter((r) => r.company === 'PKB');
const month = (s) => s?.slice(0, 7);
const count = (arr, f) => arr.reduce((m, r) => { const k = f(r); if (k) m[k] = (m[k] || 0) + 1; return m; }, {});
const signed = count(pkb, (r) => (r.signed_at >= '2025-10' ? month(r.signed_at) : null));
const FAIL_SINCE = new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 10);
const recentFails = [];
for (const x of Object.values(files)) for (const pc of x.permits) for (const i of pc.inspections) if (i.failed && i.at >= FAIL_SINCE) recentFails.push({ job_number: x.job_number, address: x.address, type: i.type, status: i.status, at: i.at, inspector: i.inspector, comments: i.comments || null });
recentFails.sort((a, b) => b.at.localeCompare(a.at));
const agg = {
  dept: await sql(`select department, count(*)::int reviews, count(*) filter (where failed)::int failures, count(distinct permit_case_id) filter (where failed)::int permits from ops.review_items group by 1 having count(*) filter (where failed) > 0 order by 3 desc limit 7`),
  insp: await sql(`select type, count(*)::int total, count(*) filter (where failed)::int failed from ops.inspections where status !~* 'cancel|scheduled|pending' group by 1 having count(*) >= 3 order by 3 desc, 2 desc limit 8`),
  cycle: await sql(`select j.county, count(*)::int n, percentile_cont(0.5) within group (order by c.issued_at - c.applied_at)::int median_days from ops.permit_cases c join ops.jobs j on j.id=c.job_id where c.kind='building' and c.issued_at >= c.applied_at group by 1 order by 2 desc`),
  rounds: (await sql(`with s as (select permit_case_id, completed_at, submitted_at, lead(submitted_at) over (partition by permit_case_id order by round) nx from ops.submittals) select coalesce(sum(completed_at - submitted_at) filter (where completed_at is not null),0)::int county_days, coalesce(sum(nx - completed_at) filter (where nx is not null and completed_at is not null),0)::int resubmit_days from s`))[0],
  monthly: await sql(`select to_char(issued_at,'YYYY-MM') m, count(*)::int n from ops.permit_cases where kind='building' and issued_at >= '2025-10-01' group by 1 order by 1`),
  // COs per month, last 12 months (zeros kept so the chart shows the whole year). CO date = the job's CO
  // date, else the county closing the issued building permit (finaled). Building finals passed per month
  // go alongside: the CO follows them.
  co: await (async () => {
    const rows = await sql(`select j.job_number, coalesce(j.co_at, (select min(c.finaled_at) from ops.permit_cases c where c.job_id = j.id and c.kind = 'building' and c.issued_at is not null)) at,
        case when j.co_at is not null then 'co_date' else 'permit_finaled' end src from ops.jobs j`);
    const finals = await sql(`select to_char(min(coalesce(i.actual_at, i.scheduled_at)), 'YYYY-MM') m, j.job_number from ops.inspections i join ops.permit_cases c on c.id = i.permit_case_id join ops.jobs j on j.id = c.job_id
        where i.passed and i.type ~* '(final structural|^building final|res building final)' group by j.job_number`);
    const months = []; const now = new Date();
    for (let k = 11; k >= 0; k--) { const x = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - k, 1)); months.push(x.toISOString().slice(0, 7)); }
    const jobs = rows.filter((r) => r.at).map((r) => ({ job_number: r.job_number, at: d(r.at), src: r.src }));
    const count = (list, key) => months.map((m) => ({ m, n: list.filter((x) => String(x[key] || '').slice(0, 7) === m).length }));
    return { monthly: count(jobs, 'at'), jobs, finals: count(finals, 'm').filter((x) => x.n), finalJobs: finals.filter((f) => months.includes(f.m)) };
  })(),
  signed: Object.entries(signed).sort().map(([m, n]) => ({ m, n })),
  requests: await sql(`select to_char(received_at,'YYYY-MM') m, count(*)::int n from ops.inbound_emails where category = 'work_request' group by 1 order by 1`),
  workRequests: (await sql(`select received_at::date d, parsed from ops.inbound_emails where category = 'work_request' order by received_at desc limit 20`)).map((r) => ({ at: d(r.d), ...r.parsed })),
  suggestions: await sql(`select key, area, impact, title, detail, title_pt, detail_pt, evidence, status, decided_by, decided_at::date decided_at, created_at::date created from ops.suggestions order by case impact when 'high' then 0 when 'medium' then 1 else 2 end, created_at`),
  inbox: await sql(`select category, count(*)::int n, max(received_at)::date last from ops.inbound_emails group by 1 order by 2 desc`),
};
agg.dept = agg.dept.map((r) => ({ ...r, department: short(r.department) }));
agg.insp = agg.insp.map((r) => ({ ...r, type: short(r.type) }));

const geo = JSON.parse(readFileSync(new URL('../config/job_geo.json', import.meta.url), 'utf8'));
const LL = new Map(keep.filter((j) => j.latitude != null).map((j) => [j.job_number, [j.latitude, j.longitude]]));
for (const r of rows) r.ll = LL.get(r.job_number) || geo[r.job_number]?.ll || null;
// Board tab: columns in order and each phase's average days over PKB jobs.
agg.phases = { order: [...PHASES.map(({ key, label }) => ({ key, label })), STANDBY], avg: phaseAverages(pkb.map((r) => files[r.job_number].phase_entries)) };
agg.clock = summarize(rows.filter((r) => r.company === 'PKB' && r.clock_phase !== 'no_permit').map((r) => files[r.job_number].clock));
// Field checklist (PKB field manual steps confirmed from field reports).
const FC = await sql(`select j.job_number, f.step_n, f.status, f.note, f.updated_by, f.updated_at::date at from ops.field_checklist f join ops.jobs j on j.id = f.job_id order by f.updated_at`);
for (const f of FC) if (files[f.job_number]) (files[f.job_number].field_checklist ||= []).push({ step: f.step_n, status: f.status, note: f.note, by: f.updated_by, at: d(f.at) });
const FR = await sql(`select j.job_number, count(*)::int n, max(r.confirmed_at)::date last from ops.field_reports r join ops.jobs j on j.id = r.job_id where r.status = 'confirmed' group by 1`);
for (const r of rows) { const x = FR.find((f) => f.job_number === r.job_number); r.field_reports = x?.n || 0; r.last_field_report = x ? d(x.last) : null; r.field_steps_done = (files[r.job_number]?.field_checklist || []).filter((f) => f.status === 'done').length; }

// People the Ask assistant may address (e-mail, Buildertrend name, role).
const CT = JSON.parse(readFileSync(new URL('../config/contacts.json', import.meta.url), 'utf8'));
const I = CT.internal, dirMap = new Map();
const addP = (p, role) => { if (!p?.name) return; const k = (p.email || p.name).toLowerCase(); const o = dirMap.get(k); if (o) { o.role += `, ${role}`; o.bt_name ||= p.bt_name || null; o.email ||= p.email || null; } else dirMap.set(k, { name: p.name, email: p.email || null, bt_name: p.bt_name || null, role }); };
for (const p of I.partners || []) addP(p, p.role === 'admin' ? 'partner (admin)' : 'partner');
addP(I.director, 'director'); addP(I.permits_owner, 'permits (Guilherme)'); addP(I.contractor_of_record, 'contractor of record');
for (const p of I.supervisors || []) addP(p, 'supervisor');
for (const p of I.project_managers || []) addP(p, 'project manager');
for (const [k, d] of Object.entries(CT.designers || {})) for (const p of d.people || []) addP(p, `${d.company || k} (${d.role || 'designer'})`);
for (const [k, v] of Object.entries(CT.vendors || {})) { if (v.people?.length) for (const p of v.people) addP(p, `${v.company || k} (${v.role || 'vendor'})`); else for (const e of v.to || []) addP({ name: v.company || k, email: e }, v.role || 'vendor'); }
agg.directory = [...dirMap.values()];
// Daily Logs of the last 60 days, one line each (the portal's "Daily logs" report and the Ask).
const DL60 = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
agg.daily_logs = DL.filter((l) => d(l.log_date) >= DL60).map((l) => ({ job_number: l.job_number, date: d(l.log_date), at: l.at, by: l.author, title: l.title }));
// Every Daily Log with its text (whole history) for the Ask's search / analysis (change request #4).
agg.daily_log_texts = DL.map((l) => ({ job_number: l.job_number, date: d(l.log_date), at: l.at, by: l.author, title: l.title, notes: l.notes }));
// Coverage check: Buildertrend e-mailed the bot about a Daily Log (last 30 days, older than 6 h so
// the next collection had its chance) but no log of that job is stored within a day of it — the
// collector missed it.
const DLmail = Date.now() - 30 * 864e5, DLfresh = Date.now() - 6 * 36e5;
agg.daily_log_gaps = mail.filter((m) => m.category === 'bt_daily_log' && +new Date(m.received_at) > DLmail && +new Date(m.received_at) < DLfresh)
  .filter((m) => { const md = new Date(m.received_at).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); return !DL.some((l) => l.job_number === m.job_number && Math.abs(new Date(d(l.log_date)) - new Date(md)) <= 864e5); })
  .map((m) => ({ job_number: m.job_number, mail_at: String(m.received_at).slice(0, 16), subject: m.subject }));
// Warranty claims (rules/warranty.mjs, Buildertrend Warranty): every item, open ones first.
const WC = await sql(`select w.item_no, w.received_at, w.homeowner, w.address, w.category, w.location, w.description, w.status, w.bt_claim_id, w.bt_status, w.bt_error, w.resolved_at, j.job_number
  from ops.warranty_claims w left join ops.jobs j on j.id = w.job_id order by (w.status in ('resolved', 'closed')), w.received_at`).catch(() => []);
const daysTo = (a, b) => Math.round((new Date(b) - new Date(a)) / 864e5);
const solved = WC.filter((w) => w.resolved_at);
agg.warranty = {
  open: WC.filter((w) => !['resolved', 'closed'].includes(w.status)).length, resolved: solved.length,
  avg_days_to_resolve: solved.length ? Math.round(solved.reduce((t, w) => t + daysTo(w.received_at, w.resolved_at), 0) / solved.length) : null,
  by_category: Object.entries(WC.reduce((m, w) => ((m[w.category || '—'] = (m[w.category || '—'] || 0) + 1), m), {})).map(([category, n]) => ({ category, n })).sort((a, b) => b.n - a.n),
  // Last 12 months: items received and items resolved per month (KPIs).
  monthly: (() => { const now = new Date(); const ms = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11 + i, 1)).toISOString().slice(0, 7));
    return ms.map((m) => ({ m, received: WC.filter((w) => d(w.received_at)?.slice(0, 7) === m).length, resolved: WC.filter((w) => d(w.resolved_at)?.slice(0, 7) === m).length })); })(),
  houses: new Set(WC.map((w) => w.job_number).filter(Boolean)).size,
  claims: WC.map((w) => ({ ...w, received_at: d(w.received_at), resolved_at: d(w.resolved_at), days_open: w.resolved_at ? null : daysTo(w.received_at, new Date()) })),
};
// Vendor invoices (invoice@ → bills): counts only, no amounts (the KPIs are seen by every partner).
const VI = (await sql(`select count(*) filter (where status in ('needs_review', 'duplicate'))::int waiting,
    coalesce(max(extract(day from now() - coalesce(question_sent_at, received_at))) filter (where status in ('needs_review', 'duplicate')), 0)::int oldest_days,
    count(*) filter (where status = 'created' and received_at > now() - interval '30 days')::int created_30d,
    count(*) filter (where status = 'in_bt' and received_at > now() - interval '30 days')::int in_bt_30d,
    (count(*) filter (where status = 'error') + (select count(*) from ops.vendor_invoice_lines where bt_status in ('error', 'unknown')))::int errors
  from ops.vendor_invoices`).catch(() => []))[0];
if (VI) agg.vendor_invoices = VI;
// Every performed inspection by step name, for the "Failures by inspection name" report (change request #9).
agg.insp_fail = await failuresAll();
const out = { asOf: new Date().toISOString().slice(0, 10), builtAt: new Date().toISOString(), jobs: rows, fails: recentFails.slice(0, 14), ...agg, files };
const json = JSON.stringify(out);
const o = process.argv.indexOf('--out');
if (o > 0) writeFileSync(process.argv[o + 1], json);
if (!process.argv.includes('--no-store')) {
  const org = keep[0]?.org_id;
  // The snapshot outgrew one SQL request (413 since 12/03): write it in pieces under a staging
  // kind, add the per-job files in ~600 KB batches, then publish it as 'board' in one step.
  const tag = '$snap' + Math.random().toString(36).slice(2, 8) + '$';
  const q = (v) => `${tag}${JSON.stringify(v)}${tag}::jsonb`;
  const { files: _f, insp_fail, ...head } = out;
  const [{ id }] = await sql(`insert into ops.snapshots (org_id, kind, data) values ('${org}', 'board_staging', ${q({ ...head, files: {} })}) returning id`);
  await sql(`update ops.snapshots set data = jsonb_set(data, '{insp_fail}', ${q(insp_fail)}) where id = ${id}`);
  let batch = {}, size = 0;
  const flush = async () => { if (!size) return; await sql(`update ops.snapshots set data = jsonb_set(data, '{files}', (data->'files') || ${q(batch)}) where id = ${id}`); batch = {}; size = 0; };
  for (const [k, v] of Object.entries(files)) { const n = JSON.stringify(v).length; if (size + n > 600000) await flush(); batch[k] = v; size += n; }
  await flush();
  if (process.argv.includes('--stage-only')) { const [{ n }] = await sql(`select jsonb_object_keys_count n from (select count(*)::int jsonb_object_keys_count from ops.snapshots, jsonb_object_keys(data->'files') where id = ${id}) x`); console.log(`staged ${n} files`); await sql(`delete from ops.snapshots where id = ${id}`); process.exit(0); }
  await sql(`update ops.snapshots set kind = 'board', created_at = now() where id = ${id}`);
  await sql(`delete from ops.snapshots where kind = 'board_staging' and created_at < now() - interval '1 day'`);
  await sql(`delete from ops.snapshots where kind = 'board' and created_at < now() - interval '14 days'`);
}
console.log(`board snapshot: ${rows.length} jobs · ${pkb.length} PKB · ${(json.length / 1024).toFixed(0)} KB${process.argv.includes('--no-store') ? ' · not stored' : ' · stored'}`);

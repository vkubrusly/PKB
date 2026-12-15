// Inspection failures by inspection NAME (change request #9, Carlos Basilio 12/03/26).
// One row per inspection actually performed (passed or failed) on any job with inspections
// (PKB and Prime, every county). Pending / Requested / Scheduled / Cancel(led) / Rescheduled and
// "Not Required" are not performed and are left out.
// Name = the progress step name from config/inspection_checklists.json for the permit's portal
// (e.g. "Flatwork Pre-Pour", "Final Electrical"); a type the checklist does not know keeps its
// portal name, cleaned.
// Failure class: 'not_ready' when the inspector's comment contains one of NOT_READY_WORDS
// ("job not ready / out of order" — a keyword classification of the comment, not a judgement);
// every other failure is 'technical'.
//   node ops/analysis/inspection_failures.mjs [--json out.json]

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadChecklists } from './inspection_progress.mjs';

export const NOT_READY_WORDS = ['not ready', 'order of inspections', 'no workers', 'unable to inspect', 'no door code', 'not formed'];
const NOT_READY_RE = new RegExp(NOT_READY_WORDS.map((w) => w.replace(/ /g, '\\s+')).join('|'), 'i');
const NOT_DONE_RE = /pending|requested|scheduled|cancel|not required/i; // "Rescheduled" matches "scheduled"

export const failClass = (comment) => (NOT_READY_RE.test(comment || '') ? 'not_ready' : 'technical');
export const performed = (i) => !NOT_DONE_RE.test(i.status || '') && !!(i.passed || i.failed);
const clean = (s) => (s || '').replace(/ - 1 ?& ?2 Res(idential)? Fam(ily)?/i, '').replace(/1&2 Res Fam/i, '').trim();

export function stepName(type, portal, checklists) {
  if (/^zz\b/i.test(type || '')) return clean(type);
  const s = (checklists[portal] || []).find((x) => x.re.test(type || ''));
  return s ? s.name : clean(type);
}

// raw: [{job_number, company, county, portal, type, status, passed, failed, at, inspector, comments}]
// → compact rows for the portal: [{j, co, cty, p, n, d, f, c, st, ins, cm}] (status/comment only on failures).
export function buildRows(raw, checklists = loadChecklists()) {
  return raw.filter(performed).map((i) => {
    const r = { j: i.job_number, co: i.company || null, cty: i.county || null, p: i.portal || null, n: stepName(i.type, i.portal, checklists), d: i.at ? String(i.at).slice(0, 10) : null, f: i.failed ? 1 : 0 };
    if (i.failed) Object.assign(r, { c: failClass(i.comments), st: i.status, ins: i.inspector || null, cm: i.comments ? String(i.comments).slice(0, 600) : null });
    return r;
  });
}

// Ranking by name. sort: 'failed' (default) or 'rate'.
export function rank(rows, sort = 'failed') {
  const m = new Map();
  for (const r of rows) {
    const x = m.get(r.n) || { name: r.n, done: 0, failed: 0, not_ready: 0, technical: 0, jobs: new Set() };
    x.done++;
    if (r.f) { x.failed++; x[r.c]++; x.jobs.add(r.j); }
    m.set(r.n, x);
  }
  const out = [...m.values()].map((x) => ({ ...x, rate: x.failed / x.done, jobs: [...x.jobs].sort() }));
  return out.sort((a, b) => (sort === 'rate' ? b.rate - a.rate || b.failed - a.failed : b.failed - a.failed || b.rate - a.rate) || a.name.localeCompare(b.name));
}

export const QUERY = `select j.job_number, j.company, j.county, c.portal, i.type, i.status, i.passed, i.failed,
    coalesce(i.actual_at, i.scheduled_at, i.requested_at) at, i.inspector, i.comments
  from ops.inspections i join ops.permit_cases c on c.id = i.permit_case_id join ops.jobs j on j.id = c.job_id`;

export async function failuresAll() {
  const { sql } = await import('../scripts/sb.mjs');
  return buildRows(await sql(QUERY));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rows = await failuresAll();
  const i = process.argv.indexOf('--json');
  if (i > 0) writeFileSync(process.argv[i + 1], JSON.stringify(rows));
  else for (const r of rank(rows).slice(0, 15)) console.log(`${r.name.padEnd(40)} ${String(r.failed).padStart(4)}/${String(r.done).padEnd(4)} ${(r.rate * 100).toFixed(0).padStart(3)}%  not ready ${r.not_ready} · technical ${r.technical} · ${r.jobs.length} jobs`);
}

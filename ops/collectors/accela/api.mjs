#!/usr/bin/env node
// =============================================================================
// api.mjs — Accela permits through Accela's official Construct API (apis.accela.com) instead of the
// Citizen Access web page. Since 12/07/26 the web record page answers robots with Cloudflare's
// "Sorry, you have been blocked" (Citrus, Charlotte and North Port alike); the API is Accela's own
// door for programs, anonymous with a registered App ID (developer.accela.com, Citizen app).
//
// Usage (same arguments as collect.mjs, so scripts/collect_all.mjs can switch):
//   ACCELA_APP_ID=… node collectors/accela/api.mjs --county citrus BLD2601-0420 [more...]
//
// Writes data/portal/<county>/<PERMIT>.json with source 'api': record status + inspections (the part the
// rules need: passed / failed inspections → e-mails, Daily Logs, Schedule). Review rounds, workflow and
// conditions stay as the last web collection left them (scripts/build_seed.mjs only loads status and
// inspections from an 'api' file). A permit the API cannot answer is written found = false, so the
// database keeps what it had.
// =============================================================================
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OPS_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const AGENCY = { citrus: 'CITRUS', charlotte: 'BOCC', northport: 'NORTHPORT' };
const BASE = 'https://apis.accela.com';

const args = process.argv.slice(2);
const flag = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const county = (flag('--county') || 'citrus').toLowerCase();
const STAGE = flag('--stage') || 'permit';
const permits = args.filter((a, i) => !a.startsWith('--') && !['--county', '--stage', '--limit'].includes(args[i - 1]));
const APP_ID = (process.env.ACCELA_APP_ID || '').trim();
if (!AGENCY[county]) { console.error(`Unknown county "${county}". Known: ${Object.keys(AGENCY).join(', ')}`); process.exit(2); }
if (!APP_ID) { console.error('ACCELA_APP_ID not set (register a Citizen app on developer.accela.com)'); process.exit(2); }
if (!permits.length) { console.error('Give at least one record number.'); process.exit(2); }
const OUT_DIR = join(OPS_ROOT, 'data', 'portal', county);
mkdirSync(OUT_DIR, { recursive: true });

const headers = { accept: 'application/json', 'x-accela-appid': APP_ID, 'x-accela-agency': AGENCY[county], 'x-accela-environment': process.env.ACCELA_ENVIRONMENT || 'PROD' };
async function get(path, attempt = 0) {
  const res = await fetch(BASE + path, { headers });
  const body = await res.json().catch(() => null);
  if ((res.status === 429 || res.status >= 500) && attempt < 3) { await new Promise((r) => setTimeout(r, 3000 * (attempt + 1))); return get(path, attempt + 1); }
  if (!res.ok) throw new Error(`${path.split('?')[0]}: HTTP ${res.status} ${body?.code || ''} ${body?.message || ''}`.trim());
  return body?.result ?? [];
}
// "2026-01-23 11:49:00" → "2026-01-23"
const day = (s) => (/^(\d{4}-\d{2}-\d{2})/.exec(String(s || '')) || [])[1] || null;
const txt = (v) => (v && typeof v === 'object' ? v.text || v.value : v) || null;

function inspection(i) {
  // The web page showed the type as "149 EROSION (132304)": code, name, inspection id. The id is the same
  // number, so the rows the web collector loaded are updated, not duplicated.
  const rawType = String(txt(i.type) || '').trim();
  const code = /^(\d+)\s+/.exec(rawType)?.[1] || null;
  let status = String(txt(i.status) || i.resultType || '').trim() || null;
  if (/^pass/i.test(status || '')) status = 'Passed';
  else if (/^fail/i.test(status || '')) status = 'Failed';
  const st = status || '';
  const failed = /fail|disapprov|partial|not ready|correction|denied/i.test(st);
  const passed = !failed && /pass|approv|complete|not required/i.test(st);
  const completed = !!i.completedDate || passed || failed;
  return {
    number: i.id != null ? String(i.id) : null, code, type: rawType.replace(/^\d+\s+/, '') || null, status,
    requestedAt: day(i.requestDate || i.requestedDate), scheduledAt: day(i.scheduleDate), actualAt: completed ? day(i.completedDate || i.resultDate) : null,
    inspector: i.inspectorFullName || txt(i.inspector) || null, reinspection: /re-?insp/i.test(rawType),
    passed, failed, cancelled: /cancel/i.test(st), completed, comments: i.resultComment || i.comment || null, raw: null,
  };
}

async function collectOne(number) {
  const recs = await get(`/v4/records?customId=${encodeURIComponent(number)}&limit=10`);
  const rec = (Array.isArray(recs) ? recs : [recs]).find((r) => String(r.customId || '').toUpperCase() === number.toUpperCase());
  if (!rec) return { permitNumber: number, found: false, error: 'record not found (API)' };
  const insp = await get(`/v4/records/${encodeURIComponent(rec.id)}/inspections?limit=1000`);
  return {
    permitNumber: number, found: true, source: 'api', url: null,
    permit: {
      number, caseId: rec.id, county, type: txt(rec.type), workclass: null, status: txt(rec.status), projectName: rec.name || null,
      address: null, parcel: null, appliedAt: day(rec.openedDate), issuedAt: null, expiresAt: null, finalizedAt: null,
      squareFeet: null, valuation: null, description: rec.description || null,
      submittals: [], reviewItems: [], workflow: [], inspections: (insp || []).map(inspection).filter((i) => i.number), holds: [], contacts: [], feeSummary: null, subRecords: [],
      collectedAt: new Date().toISOString(),
    },
  };
}

const summary = [];
let failures = 0;
for (const p of permits) {
  const t0 = Date.now();
  let res;
  try { res = await collectOne(p); } catch (e) { res = { permitNumber: p, found: false, error: e.message }; failures++; }
  const file = join(OUT_DIR, `${p.replace(/[^A-Za-z0-9-]/g, '_')}.json`);
  writeFileSync(file, JSON.stringify(res, null, 2));
  const s = res.found ? `${res.permit.status} · ${res.permit.inspections.length} inspections (API)` : `NOT FOUND (${res.error})`;
  console.log(`${p}: ${s} [${((Date.now() - t0) / 1000).toFixed(0)}s]`);
  summary.push({ permit: p, found: res.found, status: res.permit?.status || null, file });
}
writeFileSync(join(OUT_DIR, '_index.json'), JSON.stringify({ county, stage: STAGE, source: 'api', collectedAt: new Date().toISOString(), permits: summary }, null, 2));
// Every permit failing means the API itself refused (App ID, agency not open to anonymous calls): exit 1 so
// collect_all records the failure in ops.collector_runs.
process.exit(failures && failures === permits.length ? 1 : 0);

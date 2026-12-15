#!/usr/bin/env node
// restore_accela_status.mjs — one-time repair (12/15/26). From 12/07 to the fix, Accela's Cloudflare block page was
// loaded as permit data: every Accela permit (Citrus, Charlotte, North Port) got portal_status null, ops_status
// 'in_review' and ball_with 'county', even the issued ones (issued_at survived: it is coalesced).
// Puts back the ops_status of the last portal snapshot before the block (ops.snapshots id 552, 12/03/26), the
// matching ball_with, and the portal status of the committed web files (data/portal, 11/18/26) when one exists.
// Run only AFTER the collector fix is on the default branch, or the next round breaks it again.
//   node scripts/restore_accela_status.mjs           # dry run: prints the changes
//   node scripts/restore_accela_status.mjs --apply   # writes them
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from './sb.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const APPLY = process.argv.includes('--apply');
const SNAPSHOT = Number(process.argv.find((a, i) => process.argv[i - 1] === '--snapshot') || 552);
const q = (v) => (v == null ? 'null' : `'${String(v).replace(/'/g, "''")}'`);
const DIR = { 'accela:citrus': 'citrus', 'accela:charlotte': 'charlotte', 'accela:northport': 'northport' };

const [snap] = await sql(`select created_at, data->'jobs' jobs from ops.snapshots where id = ${SNAPSHOT}`);
if (!snap) { console.error(`snapshot ${SNAPSHOT} not found`); process.exit(1); }
const before = Object.fromEntries((snap.jobs || []).filter((j) => /^accela:/.test(j.portal || '') && j.permit).map((j) => [`${j.portal}|${j.permit}`, j.ops_status]));
const cases = await sql(`select c.id, c.portal, c.number, j.job_number, c.portal_status, c.ops_status, c.ball_with, c.issued_at from ops.permit_cases c join ops.jobs j on j.id = c.job_id
  where c.portal like 'accela:%' and c.portal_status is null and c.last_collected_at >= '2026-12-07'`);
console.log(`snapshot ${SNAPSHOT} (${snap.created_at}) · ${cases.length} Accela case(s) with the blocked page loaded`);
let n = 0;
for (const c of cases) {
  const ops = before[`${c.portal}|${c.number}`] || (c.issued_at ? 'issued' : null);
  if (!ops) { console.log(`skip ${c.job_number} ${c.number}: not in the snapshot and not issued`); continue; }
  const ball = ops === 'issued' ? null : ops === 'fees_due' ? 'pkb' : ops === 'corrections' ? c.ball_with : 'county';
  const f = join(ROOT, 'data', 'portal', DIR[c.portal], `${c.number.replace(/[^A-Za-z0-9-]/g, '_')}.json`);
  const web = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
  const webStatus = web?.found ? web.permit?.status || null : null;
  // The web file is from 11/18: its status only when it agrees with the snapshot (an issued permit is not 'Fees Due').
  const status = webStatus && (ops !== 'issued' || /issued|inspection|final|closed/i.test(webStatus)) ? webStatus : null;
  console.log(`${c.job_number} ${c.number}: ops ${c.ops_status} → ${ops} · ball ${c.ball_with} → ${ball} · portal status → ${status ?? '(stays empty)'}`);
  if (APPLY) await sql(`update ops.permit_cases set ops_status = ${q(ops)}, ball_with = ${q(ball)}, portal_status = coalesce(${q(status)}, portal_status) where id = ${q(c.id)}`);
  n++;
}
console.log(`${n} case(s) ${APPLY ? 'restored' : 'to restore · dry run (add --apply)'}`);

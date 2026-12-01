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

// ---- 2. Houses without a building permit ---------------------------------------------------------------------------
const portalOf = (j) => {
  const city = String(j.address || '').toLowerCase();
  if (/winter park/.test(city)) return 'energov:winterpark';
  if (/north port/.test(city)) return 'accela:northport';
  return { Marion: 'energov:marion', Citrus: 'accela:citrus', Charlotte: 'accela:charlotte', Orange: /orlando/.test(city) ? null : 'fasttrack:orange' }[j.county] || null;
};
const open = await sql(`select j.id, j.job_number, j.address, j.county, j.bt_job_id, b.permit bt_permit, b.street
  from ops.jobs j left join ops.bt_jobs b on b.bt_job_id = j.bt_job_id
  where j.org_id = ${q(org)} and j.status not in ('completed', 'cancelled')
    and not exists (select 1 from ops.permit_cases c where c.job_id = j.id and c.kind = 'building' and c.number is not null)
  order by j.job_number`);
const link = async (j, portal, number, how, applied = null) => {
  console.log(`LINK ${j.job_number}: ${number} (${portal}) — ${how}`);
  if (!DRY) await sql(`insert into ops.permit_cases (org_id, job_id, kind, portal, number, applied_at, tracked_by, ops_status)
    values (${q(org)}, ${q(j.id)}, 'building', ${q(portal)}, ${q(number)}, ${applied ? q(applied) : 'null'}, 'pkb', 'in_review')
    on conflict (org_id, portal, number) where number is not null do nothing`);
};
const report = { linked: [], none: [], manual: [] };
let browser = null, page = null;
const marionSearch = async (term) => {
  if (!page) { const { chromium } = await import('playwright'); browser = await chromium.launch(); page = await browser.newPage(); }
  let res = null;
  const h = async (r) => { if (r.url().includes('/api/energov/search/search')) res = await r.json().catch(() => null); };
  await page.goto('about:blank');   // the portal is a single-page app: a new hash alone does not search again
  page.on('response', h);
  await page.goto(`https://selfservice.marionfl.org/energov_prod/selfservice/#/search?m=1&fm=1&ps=10&pn=1&em=true&st=${encodeURIComponent(term)}`, { waitUntil: 'networkidle', timeout: 120000 }).catch(() => {});
  for (let i = 0; i < 20 && !res; i++) await page.waitForTimeout(1000);
  page.off('response', h);
  return res?.Result?.EntityResults || [];
};
for (const j of open) {
  const portal = portalOf(j);
  const btPermit = String(j.bt_permit || '').trim();
  if (btPermit && portal) { await link(j, portal, btPermit.toUpperCase(), 'Permit field in Buildertrend'); report.linked.push(`${j.job_number} ${btPermit}`); continue; }
  const street = String(j.address || '').split(',')[0].trim();
  const m = /^(\d+)\s+(.+)$/.exec(street);
  if (portal === 'energov:marion' && m && !NO_SEARCH) {
    const words = m[2].toUpperCase().split(/\s+/);
    const term = `${m[1]} ${words.slice(0, /^(N|S|E|W|NE|NW|SE|SW)$/.test(words[0]) ? 2 : 1).join(' ')}`;
    const hits = (await marionSearch(term)).filter((e) => /^BLDR/i.test(e.CaseNumber || '') && /new construction/i.test(e.CaseType || '')
      && String(e.AddressDisplay || '').toUpperCase().startsWith(`${m[1]} `));
    if (hits.length === 1) { await link(j, portal, hits[0].CaseNumber, `Marion portal, address "${term}"`, hits[0].ApplyDate?.slice(0, 10)); report.linked.push(`${j.job_number} ${hits[0].CaseNumber}`); }
    else if (hits.length > 1) { console.log(`${j.job_number}: ${hits.length} permits at ${term} (${hits.map((h) => h.CaseNumber).join(', ')}) — not linked`); report.manual.push(`${j.job_number} (${hits.map((h) => h.CaseNumber).join(', ')})`); }
    else { console.log(`${j.job_number}: no permit in the Marion portal for ${term} yet`); report.none.push(j.job_number); }
    continue;
  }
  console.log(`${j.job_number}: no permit number and ${portal ? `no address search for ${portal}` : `no portal known for ${j.county || 'unknown county'}`} (${j.address})`);
  report.manual.push(`${j.job_number} (${j.county || '?'})`);
}
if (browser) await browser.close();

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
console.log(`bt_jobs_monitor: ${bt.length} Buildertrend jobs · ${added} added · permits linked ${report.linked.length} · no permit yet ${report.none.length} · to check ${report.manual.length} · without parcel ${noParcel.length}${DRY ? ' · DRY RUN' : ''}`);
if (report.none.length) console.log(`  no permit in the portal yet: ${report.none.join(', ')}`);
if (report.manual.length) console.log(`  no automatic search: ${report.manual.join(', ')}`);

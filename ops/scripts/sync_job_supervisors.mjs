#!/usr/bin/env node
// sync_job_supervisors.mjs — supervisor and PM of each job from Buildertrend's Project Manager field (the job's two
// responsáveis; pedido #7, Camila Haase, 12/08/26). Reads data/buildertrend/job_fields.json (daily round):
//   ops.bt_jobs  ← responsibles, supervisor, pm, supervisor_issue (every Buildertrend job)
//   ops.job_contacts (role supervisor / pm) of the ops.jobs linked by bt_job_id ← derived people. The supervisor is
//     replaced only when Buildertrend shows exactly one; each replacement goes to ops.job_supervisor_changes for the
//     partners to review. A job without exactly one identifiable supervisor keeps its current one and is flagged.
// The old "Supervisor" custom field is ignored. --dry-run prints without writing.
//   node scripts/sync_job_supervisors.mjs [job_fields.json] [--dry-run]
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from './sb.mjs';
import { splitTeam } from './bt_people.mjs';

const q = (v) => (v == null ? 'null' : `'${String(v).replace(/'/g, "''")}'`);
const qa = (a) => (a?.length ? `array[${a.map(q).join(',')}]::text[]` : 'null');
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const DRY = process.argv.includes('--dry-run');
const file = process.argv.slice(2).find((a) => !a.startsWith('--')) || join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'buildertrend', 'job_fields.json');
if (!existsSync(file)) { console.log(`sync_job_supervisors: ${file} not found — nothing synced`); process.exit(0); }
const btJobs = (JSON.parse(readFileSync(file, 'utf8')).jobs || []).filter((j) => j.jobId);
if (!btJobs.length) { console.log('sync_job_supervisors: no jobs in the file'); process.exit(0); }

const team = new Map(btJobs.map((j) => [String(j.jobId), { name: j.name, ...splitTeam(j.projectManagers) }]));

// 1) ops.bt_jobs (rows are created by load_bt_jobs.mjs earlier in the round).
const values = [...team].map(([id, t]) => `(${Number(id)}, ${qa(t.names)}, ${q(t.supervisor)}, ${q(t.pm)}, ${q(t.issue)})`);
if (!DRY) await sql(`update ops.bt_jobs b set responsibles = v.r, supervisor = v.s, pm = v.p, supervisor_issue = v.i
  from (values ${values.join(',\n')}) as v(id, r, s, p, i) where b.bt_job_id = v.id`);

// 2) ops.jobs linked to these Buildertrend jobs.
const jobs = await sql(`select j.id, j.org_id, j.job_number, j.bt_job_id,
    (select array_agg(c.name order by c.created_at) from ops.job_contacts c where c.job_id = j.id and c.role = 'supervisor') sups,
    (select array_agg(c.name order by c.created_at) from ops.job_contacts c where c.job_id = j.id and c.role = 'pm') pms
  from ops.jobs j where j.bt_job_id in (${[...team.keys()].map(Number).join(',')})`);
const same = (a, b) => [...new Set((a || []).map(norm))].sort().join('|') === [...new Set((b || []).map(norm))].sort().join('|');
const stmts = [], changed = [], flagged = [];
for (const j of jobs) {
  const t = team.get(String(j.bt_job_id));
  if (t.issue) flagged.push(`${j.job_number}: ${t.issue}`);
  if (t.supervisor && !same(j.sups, [t.supervisor])) {
    stmts.push(`delete from ops.job_contacts where job_id = ${q(j.id)} and role = 'supervisor'`);
    stmts.push(`insert into ops.job_contacts (org_id, job_id, role, name) values (${q(j.org_id)}, ${q(j.id)}, 'supervisor', ${q(t.supervisor)})`);
    stmts.push(`insert into ops.job_supervisor_changes (job_id, job_number, bt_job_id, old_supervisor, new_supervisor, responsibles)
      values (${q(j.id)}, ${q(j.job_number)}, ${Number(j.bt_job_id)}, ${q((j.sups || []).join(', ') || null)}, ${q(t.supervisor)}, ${qa(t.names)})`);
    changed.push(`${j.job_number}: ${(j.sups || []).join(', ') || '(vazio)'} → ${t.supervisor}`);
  }
  if (t.pms.length && !same(j.pms, t.pms)) {
    stmts.push(`delete from ops.job_contacts where job_id = ${q(j.id)} and role = 'pm'`);
    for (const n of t.pms) stmts.push(`insert into ops.job_contacts (org_id, job_id, role, name) values (${q(j.org_id)}, ${q(j.id)}, 'pm', ${q(n)})`);
  }
}
if (!DRY && stmts.length) await sql(`begin;\n${stmts.join(';\n')};\ncommit;`);
const unlinked = (await sql(`select count(*)::int n from ops.jobs where bt_job_id is null and co_at is null`))[0]?.n ?? 0;
console.log(`sync_job_supervisors${DRY ? ' (dry-run)' : ''}: ${team.size} Buildertrend jobs, ${jobs.length} linked jobs | supervisor replaced: ${changed.length} | without exactly one supervisor: ${flagged.length} | jobs not linked to Buildertrend: ${unlinked}`);
for (const c of changed) console.log('  replaced', c);
for (const f of flagged) console.log('  ::warning::', f);

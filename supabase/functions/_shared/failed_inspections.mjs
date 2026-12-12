// =============================================================================
// Failed county inspections grouped by inspection type, across jobs (change request #8,
// Carlos, 12/11/26). Plain JS so the ops-ask Edge Function (Deno) and Node scripts share it.
//
// Input: the board snapshot (ops.snapshots → board): board.jobs (rows) + board.files[job].permits[].inspections[]
// (type already passed through short() in board_snapshot.mjs; status = county wording; failed = county failure).
// Same definition as the snapshot's per-job failed_inspections (inspection.failed), so with no year filter
// and include_partial=true the per-job counts reconcile with it.
// =============================================================================

// Equivalent county names → one type. Order matters (first match wins). Anything unmatched keeps its own name.
export const GROUPS = [
  ['Framing', /^(framing|frame|structural frame)$/],
  ['Power Release / TUG', /power release|^pre power$|^tug$|electrical service/],
  ['Foundation Pre-Pour (Mono)', /^mono$|^foundation pre-pour$/],
  ['Roof Sheathing / Assembly', /^roof assembly$|^roof sheathing$|roofing deck (sheathing|nailing)$/],
  ['Roof Dry-In', /^roof(ing)? dry[- ]in/],
  ['Lintel / Tie Beam', /lintel/],
  ['Plumbing Rough I', /^plumbing rough i$|^rough plumbing$/],
  ['Plumbing Rough II', /^plumbing rough ii$|^second rough plumbing$/],
  ['Plumbing Final', /^(plumbing final|final plumbing)$/],
  ['Electrical Rough', /^(electrical rough in|rough electrical)$/],
  ['Electrical Underground', /^(rough )?electrical underground$/],
  ['Electrical Final', /^(electrical final|final electrical)$/],
  ['Mechanical Rough', /^(mechanical rough in|rough mechanical)$/],
  ['Mechanical Final', /^(mechanical final|final mechanical)$/],
  ['Insulation', /insulation/],
  ['Water Service', /^water service$/],
  ['Sewer / Septic Hook-Up', /^sewer$|^sewer\/septic hook-up$/],
  ['Building Final', /^(building final|final structural|290 final)$/],
  ['Driveway Pre-Pour', /^(residential driveway pre-pour|flatwork pre-pour|oce driveway form-up)$/],
  ['Driveway Final', /^(residential driveway final|oce driveway final)$/],
  ['Lath', /lath/],
  ['Wall Sheathing', /^(wall sheathing|sub-siding|res exterior wall sheathing)$/],
  ['Erosion Control', /erosion/],
];

// Strip county suffixes/prefixes: "Framing - 1 & 2 Residential Family", "(TUG) … - 1 & 2 Res", "RVI - ", "ZZ Res Construction ".
export function cleanType(t) {
  return String(t || '').replace(/\s*-\s*1\s*&\s*2\b.*$/i, '').replace(/\s*-\s*1&2\b.*$/i, '').replace(/\((tug)\)/i, '$1')
    .replace(/^rvi\s*-\s*/i, '').replace(/^zz res construction\s*/i, '').replace(/\s+/g, ' ').trim();
}

export function inspectionGroup(type) {
  const c = cleanType(type), k = c.toLowerCase();
  for (const [name, re] of GROUPS) if (re.test(k)) return name;
  return c || '(no type)';
}

const isPartial = (s) => /partial/i.test(String(s || ''));
const STATUS = { in_progress: ['construction'], done: ['completed'] };

// opts: { year?: number, county?: string, company?: 'PKB'|'all', job_status?: ('in_progress'|'done'|'any')[], include_partial?: boolean, job_number?: string }
export function failedInspectionReport(board, opts = {}) {
  const low = (v) => String(v || '').toLowerCase();
  const year = opts.year ? String(opts.year) : null;
  const company = low(opts.company || 'all');
  const js = (Array.isArray(opts.job_status) && opts.job_status.length ? opts.job_status : ['in_progress', 'done']).map(low);
  const statuses = js.includes('any') ? null : js.flatMap((s) => STATUS[s] || [s]);
  const rows = (board.jobs || []).filter((j) =>
    (company === 'all' || low(j.company) === company) &&
    (!opts.county || low(j.county).includes(low(opts.county))) &&
    (!statuses || statuses.includes(low(j.status))) &&
    (!opts.job_number || low(j.job_number).endsWith(low(opts.job_number))));

  const types = new Map(); // group → { count, names: {}, jobs: Map(job → n) }
  const perJob = [];
  let total = 0, partialSkipped = 0;
  for (const j of rows) {
    const f = board.files?.[j.job_number];
    let n = 0;
    for (const p of f?.permits || []) for (const i of p.inspections || []) {
      if (!i.failed) continue;
      if (year && !String(i.at || '').startsWith(year)) continue;
      if (isPartial(i.status) && !opts.include_partial) { partialSkipped++; continue; }
      const g = inspectionGroup(i.type);
      if (!types.has(g)) types.set(g, { count: 0, names: {}, jobs: new Map() });
      const t = types.get(g);
      t.count++; t.names[cleanType(i.type)] = (t.names[cleanType(i.type)] || 0) + 1;
      t.jobs.set(j.job_number, (t.jobs.get(j.job_number) || 0) + 1);
      n++; total++;
    }
    if (n || j.failed_inspections) perJob.push({ job: j.job_number, county: j.county, company: j.company, status: j.status, counted: n, snapshot_failed_inspections: j.failed_inspections ?? null });
  }
  const by_type = [...types.entries()].sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0])).map(([type, t]) => ({
    type, count: t.count,
    jobs: [...t.jobs.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k, v]) => `${k}: ${v}`).join(', '),
    county_names: t.names,
  }));
  return {
    source: 'county portal inspections in the board snapshot (ops.inspections, failed = county failure status)',
    filters: { year: year || 'all years (inspection date)', county: opts.county || 'all', company: company === 'all' ? 'PKB + Prime' : opts.company, job_status: js, include_partial: !!opts.include_partial },
    jobs_in_scope: rows.length, jobs_with_failures: perJob.filter((r) => r.counted).length, grand_total: total,
    partial_excluded: opts.include_partial ? 0 : partialSkipped,
    by_type,
    per_job: perJob.sort((a, b) => b.counted - a.counted || a.job.localeCompare(b.job)),
    note: 'snapshot_failed_inspections counts every year and partial passes; it equals counted only with no year filter and include_partial=true.',
  };
}

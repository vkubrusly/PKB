// bt_people.mjs — who is the supervisor and who is the PM of a Buildertrend job (pedido #7, Camila Haase, 12/08/26).
// Each job has two people in Buildertrend's Project Manager field; the PMs are the people listed under
// internal.project_managers in config/contacts.json (Camila Haase, Carlos Basilio); the other one is the SUPERVISOR.
// Pure function, no database.
import { readFileSync } from 'node:fs';

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const contacts = JSON.parse(readFileSync(new URL('../config/contacts.json', import.meta.url), 'utf8'));
const PM_NAMES = new Set((contacts.internal.project_managers || []).flatMap((p) => [p.name, p.bt_name, ...(p.aliases || [])]).filter(Boolean).map(norm));
export const isPm = (name) => PM_NAMES.has(norm(name));

// names: the job's Project Manager field (array or string). Returns { names, supervisors, pms, supervisor, pm, issue }.
export function splitTeam(names) {
  const list = [...new Set([].concat(names ?? []).flatMap((n) => (typeof n === 'string' ? [n.trim()] : [])).filter(Boolean))];
  const pms = list.filter(isPm), supervisors = list.filter((n) => !isPm(n));
  const issues = [];
  if (!list.length) issues.push('nenhum responsável no Buildertrend');
  else if (!supervisors.length) issues.push(`sem supervisor (só PM: ${pms.join(', ')})`);
  else if (supervisors.length > 1) issues.push(`mais de um supervisor: ${supervisors.join(', ')}`);
  if (list.length && list.length !== 2) issues.push(`${list.length} responsáveis (esperado 2)`);
  return { names: list, supervisors, pms, supervisor: supervisors.length === 1 ? supervisors[0] : null, pm: pms.length === 1 ? pms[0] : pms.length ? pms.join(', ') : null, issue: supervisors.length === 1 && list.length === 2 ? null : issues.join('; ') || null };
}

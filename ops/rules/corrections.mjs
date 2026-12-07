#!/usr/bin/env node
// =============================================================================
// Rule R1/R2 — county review asked for corrections (latest round failed).
//
// R1: e-mail the designer (Sovereign) with the corrections itemized by department,
//     with the reviewer's comments, and the resubmission deadline:
//     2 business days per failed item (OPS_R1_DAYS_PER_ITEM), counted from the
//     day the round came back. Guilherme in Cc (OPS_ALWAYS_CC) on every e-mail.
// R2: no resubmission (no newer round on the portal) by the deadline → follow-up,
//     then again every 2 business days; from the 3rd follow-up Victor is in Cc.
// Stops as soon as a new round appears or the permit leaves "corrections".
//
// Only rounds that came back in the last RECENT_DAYS are announced; older ones are
// recorded as a baseline (no e-mail), so turning the rule on sends no history.
// Only permits tracked by the designer (Sovereign); PKB-tracked custom homes are listed.
//   node rules/corrections.mjs [--dry-run]
// =============================================================================
import { readFileSync } from 'node:fs';
import { sql, serviceKey } from '../scripts/sb.mjs';
const REF = process.env.SUPABASE_PROJECT_REF || 'fvjknahpmihueyeasgbx';
import { sendEmail } from '../notify/email.mjs';

const DRY = process.argv.includes('--dry-run');
const PER_ITEM = Number(process.env.OPS_R1_DAYS_PER_ITEM || 2);
const RECENT_DAYS = Number(process.env.OPS_RECENT_DAYS || 3);
const ORG = process.env.OPS_ORG_NAME || 'PKB Homes';
const q = (v) => (v == null ? 'null' : `'${String(v).replace(/'/g, "''")}'`);
const qa = (a) => (a.length ? `array[${a.map(q).join(',')}]::text[]` : `'{}'::text[]`);
const usDate = (d) => (d instanceof Date ? d : new Date(String(d).slice(0, 10) + 'T12:00:00Z')).toLocaleDateString('en-US', { timeZone: 'UTC', month: '2-digit', day: '2-digit', year: '2-digit' });
const addBusinessDays = (d, n) => { const x = new Date(String(d).slice(0, 10) + 'T12:00:00Z'); while (n > 0) { x.setUTCDate(x.getUTCDate() + 1); if (x.getUTCDay() % 6) n--; } return x; };
const clean = (c) => String(c || '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

const contacts = JSON.parse(readFileSync(new URL('../config/contacts.json', import.meta.url), 'utf8'));
const sov = contacts.designers.sovereign;
// Who coordinates each house's permit (config/permit_offices.json → ops.jobs.permit_office).
const offices = JSON.parse(readFileSync(new URL('../config/permit_offices.json', import.meta.url), 'utf8')).offices;
const target = (office) => office === 'sovereign'
  ? { key: 'sovereign', to: sov.to, cc: [...(sov.cc || [])], hello: 'Prezados da Sovereign,', external: true }
  : { key: office || 'pkb', to: offices[office]?.to || [contacts.internal.permits_owner.email], cc: [], hello: `${contacts.internal.permits_owner.name.split(' ')[0]},`, external: false,
      note: `\nEsta obra é coordenada pela PKB (escritório: ${offices[office]?.name || 'PKB'}), não pela Sovereign.\n` };
const director = contacts.internal.director.email;
const orgId = (await sql(`select id from public.orgs where name = ${q(ORG)} limit 1`))[0]?.id;
if (!orgId) throw new Error(`org "${ORG}" not found`);

const cases = await sql(`select c.id, c.number, c.portal, c.tracked_by, j.id as job_id, j.job_number, j.address, j.permit_office,
    (select max(round) from ops.review_items r where r.permit_case_id = c.id) as round
  from ops.permit_cases c join ops.jobs j on j.id = c.job_id
  where j.org_id = ${q(orgId)} and c.kind = 'building' and c.ops_status = 'corrections'`);

// Items of this round that ask again for what an earlier round of the same house asked (Victor, 12/07/26: "toda vez
// que vier as mesmas demandas de reviews anteriores na mesma casa, mande um e-mail questionando por que não foi
// resolvido no review anterior; e no e-mail das revisões deixe claro os itens repetidos"). Read by ops-invoice
// (mode repeats) once per round; kept in the R1 event so the follow-ups show them too.
async function findRepeats(c, items) {
  const prior = await sql(`select r.round, r.department, r.completed_at, r.comments, pc.number from ops.review_items r join ops.permit_cases pc on pc.id = r.permit_case_id
    where pc.job_id = ${q(c.job_id)} and r.failed and (r.permit_case_id <> ${q(c.id)} or r.round < ${c.round}) and coalesce(r.comments, '') <> '' order by r.completed_at`);
  if (!prior.length) return [];
  const key = await serviceKey();
  const r = await fetch(`https://${REF}.supabase.co/functions/v1/ops-invoice`, {
    method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${key}`, apikey: key },
    body: JSON.stringify({ mode: 'repeats', current: items.map((i, n) => ({ index: n, department: i.department, comments: clean(i.comments).slice(0, 4000) })),
      prior: prior.map((p, n) => ({ index: n, round: p.round, permit: p.number, date: p.completed_at, department: p.department, comments: clean(p.comments).slice(0, 3000) })) }),
  });
  const a = await r.json().catch(() => ({}));
  if (!r.ok || a.error) { console.error(`repeats ${c.job_number}: ${a.error || r.status}`); return null; }
  return (a.repeats || []).filter((x) => items[x.current] && prior[x.prior]).map((x) => ({ current: x.current, what: x.what, round: prior[x.prior].round, permit: prior[x.prior].number,
    date: prior[x.prior].completed_at, department: prior[x.prior].department, before: clean(prior[x.prior].comments).slice(0, 600) }));
}
const repeatMark = (rep, n) => rep.filter((x) => x.current === n).map((x) => `   ⚠ REPETIDO — já pedido na rodada ${x.round}${x.permit !== undefined ? ` (permit ${x.permit})` : ''} em ${usDate(x.date)}: ${x.what}`).join('\n');

const today = new Date();
for (const c of cases) {
  const items = await sql(`select department, status, reviewer, completed_at, comments from ops.review_items
    where permit_case_id = ${q(c.id)} and round = ${c.round} and failed order by department`);
  if (!items.length) continue;
  const t = target(c.permit_office);
  const backAt = items.map((i) => i.completed_at).filter(Boolean).sort().pop();
  const deadline = addBusinessDays(backAt, PER_ITEM * items.length);
  const street = String(c.address).split(',')[0];
  const keyReq = `r1.request:${c.id}:${c.round}`;
  const sentReq = (await sql(`select occurred_at, payload from ops.events where org_id = ${q(orgId)} and dedupe_key = ${q(keyReq)}`))[0];
  const followups = await sql(`select occurred_at from ops.events where org_id = ${q(orgId)} and dedupe_key like ${q(`r2.followup:${c.id}:${c.round}:%`)} order by occurred_at`);

  // Repeated items: read once for the round (R1), then taken from the R1 event.
  let rep = sentReq?.payload?.repeats || [];
  const listOf = () => items.map((i, n) => `${n + 1}. ${i.department}${i.reviewer ? ` (${i.reviewer})` : ''} — ${i.status} em ${usDate(i.completed_at)}
${clean(i.comments) ? clean(i.comments).split('\n').map((l) => '   ' + l).join('\n') : '   (sem comentário no portal: ver os documentos de revisão do condado)'}${repeatMark(rep, n) ? `\n${repeatMark(rep, n)}` : ''}`).join('\n\n');
  const repHeadOf = () => rep.length ? `\nATENÇÃO: ${rep.length} ${rep.length === 1 ? 'item repete' : 'itens repetem'} pedido(s) de rodada(s) anterior(es) desta casa (marcados com ⚠ REPETIDO abaixo).\n` : '';

  let kind, subject, text, cc = [...t.cc];
  if (!sentReq) {
    const recent = (today - new Date(backAt + 'T12:00:00Z')) / 864e5 <= RECENT_DAYS;
    if (!recent) {
      console.log(`${c.job_number} ${c.number} round ${c.round}: baseline (back on ${backAt}, no e-mail)`);
      if (!DRY) await sql(`insert into ops.events (org_id, job_id, permit_case_id, kind, source, occurred_at, payload, dedupe_key, processed_at)
        values (${q(orgId)}, ${q(c.job_id)}, ${q(c.id)}, 'corrections.requested', 'rule', ${q(backAt)}, ${q(JSON.stringify({ round: c.round, items: items.length, deadline, baseline: true }))}::jsonb, ${q(keyReq)}, now()) on conflict do nothing`);
      continue;
    }
    kind = 'R1';
    rep = (await findRepeats(c, items)) || [];
    const list = listOf(), repHead = repHeadOf();
    subject = `Correções do condado — ${c.job_number} · ${street} · Permit ${c.number} (rodada ${c.round})`;
    text = `${t.hello}
${t.note || ''}
O condado devolveu o permit ${c.number} (obra ${c.job_number} — ${c.address}) pedindo correções em ${items.length} ${items.length === 1 ? 'item' : 'itens'}:
${repHead}
${list}

Prazo para reenviar: ${usDate(deadline)} (${PER_ITEM} dias úteis por item).
Por favor, confirmem o recebimento e a previsão de reenvio.

Atenciosamente,
PKB Homes — ${contacts.internal.permits_owner.name}
(e-mail automático do PKB Ops)`;
  } else {
    if (today < deadline) continue;
    const last = followups.at(-1)?.occurred_at || deadline;
    if (followups.length && today < addBusinessDays(last, PER_ITEM)) continue;
    const n = followups.length + 1;
    kind = 'R2';
    if (n >= 3) cc.push(director);
    subject = `${n > 1 ? `(${n}º lembrete) ` : ''}Reenvio pendente — ${c.job_number} · ${street} · Permit ${c.number}`;
    text = `${t.hello}
${t.note || ''}
O prazo de reenvio das correções do permit ${c.number} (obra ${c.job_number} — ${c.address}) venceu em ${usDate(deadline)} e ainda não vemos o reenvio no portal do condado.

Itens pendentes:
${items.map((i, k) => `${k + 1}. ${i.department} — ${i.status} em ${usDate(i.completed_at)}${repeatMark(rep, k) ? `\n${repeatMark(rep, k)}` : ''}`).join('\n')}

Qual a previsão de reenvio?

Atenciosamente,
PKB Homes — ${contacts.internal.permits_owner.name}
(e-mail automático do PKB Ops)`;
  }
  let res = { dryRun: true };
  if (!DRY) { try { res = await sendEmail({ to: t.to, cc, subject, text, alwaysCc: t.external }); } catch (e) { res = { error: e.message }; } }
  const status = res.error ? 'failed' : res.dryRun ? 'draft' : 'sent';
  console.log(`${status.toUpperCase()} ${kind} ${c.job_number} ${c.number} [${t.key}] → ${t.to.join(', ')} cc ${[...cc, t.external ? process.env.OPS_ALWAYS_CC : null].filter(Boolean).join(', ')}`);
  if (DRY) { console.log(`--- ${subject}\n${text}\n`); continue; }
  if (status === 'failed') continue;
  const key = kind === 'R1' ? keyReq : `r2.followup:${c.id}:${c.round}:${followups.length + 1}`;
  const ev = await sql(`insert into ops.events (org_id, job_id, permit_case_id, kind, source, occurred_at, payload, dedupe_key, processed_at)
    values (${q(orgId)}, ${q(c.job_id)}, ${q(c.id)}, ${q(kind === 'R1' ? 'corrections.requested' : 'corrections.followup')}, 'rule', now(), ${q(JSON.stringify({ round: c.round, items: items.length, repeats: rep, deadline }))}::jsonb, ${q(key)}, now())
    on conflict (org_id, dedupe_key) do nothing returning id`);
  await sql(`update ops.permit_cases set ball_with = ${q(t.key === 'sovereign' ? 'sovereign' : 'pkb')} where id = ${q(c.id)};
    insert into ops.outbound_messages (org_id, job_id, channel, rule, to_addresses, cc_addresses, subject, body, status, external_id, in_reply_to_event, sent_at)
    values (${q(orgId)}, ${q(c.job_id)}, 'email', ${q(kind)}, ${qa(t.to)}, ${qa(res.cc || [...cc, t.external ? process.env.OPS_ALWAYS_CC : null].filter(Boolean))}, ${q(subject)}, ${q(text)}, ${q(status)}, ${q(res.id || null)}, ${ev[0]?.id ?? 'null'}, now())`);
  // Repeated items → a separate e-mail asking why they were not solved in the earlier round (Victor in Cc).
  if (kind === 'R1' && rep.length) {
    const qSubject = `Itens repetidos nas correções — ${c.job_number} · ${street} · Permit ${c.number} (rodada ${c.round})`;
    const qText = `${t.hello}
${t.note || ''}
Na rodada ${c.round} do permit ${c.number} (obra ${c.job_number} — ${c.address}) o condado pediu de novo ${rep.length === 1 ? 'um item que já tinha sido pedido' : `${rep.length} itens que já tinham sido pedidos`} em revisão anterior desta casa:

${rep.map((x, n) => `${n + 1}. ${items[x.current].department} — ${x.what}
   Já pedido na rodada ${x.round} (permit ${x.permit}, ${x.department}) em ${usDate(x.date)}:
${x.before.split('\n').map((l) => '     ' + l).join('\n')}`).join('\n\n')}

Por que ${rep.length === 1 ? 'este item não foi resolvido' : 'estes itens não foram resolvidos'} no reenvio anterior? Por favor, expliquem o que aconteceu e o que será feito para que não volte a se repetir.

Atenciosamente,
PKB Homes — ${contacts.internal.permits_owner.name}
(e-mail automático do PKB Ops)`;
    let qr = { dryRun: true };
    try { qr = await sendEmail({ to: t.to, cc: [...new Set([...t.cc, director])], subject: qSubject, text: qText, alwaysCc: t.external }); } catch (e) { qr = { error: e.message }; }
    const qs = qr.error ? 'failed' : qr.dryRun ? 'draft' : 'sent';
    console.log(`${qs.toUpperCase()} R1-REPEAT ${c.job_number} ${c.number}: ${rep.length} repeated item(s)`);
    await sql(`insert into ops.outbound_messages (org_id, job_id, channel, rule, to_addresses, cc_addresses, subject, body, status, external_id, sent_at)
      values (${q(orgId)}, ${q(c.job_id)}, 'email', 'R1-REPEAT', ${qa(t.to)}, ${qa(qr.cc || [director])}, ${q(qSubject)}, ${q(qText)}, ${q(qs)}, ${q(qr.id || null)}, ${qs === 'sent' ? 'now()' : 'null'})`);
  }
}
console.log(`corrections: ${cases.length} permit(s) waiting for resubmission${DRY ? ' · DRY RUN' : ''}`);

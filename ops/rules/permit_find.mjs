// =============================================================================
// permit_find.mjs — find a house's building permit in its county / city portal (Victor, 12/01/26: every
// Buildertrend house monitored; "você busca utilizando o parcel"). Used by rules/bt_jobs_monitor.mjs.
//   EnerGov (Marion, Winter Park): public search by parcel — Marion "3490 054 011"; Winter Park the Orange
//     County parcel with section and range swapped ("01-22-29-4332-01-050" → "292201433201050") — then by address.
//   Accela (Citrus, Charlotte, North Port, Polk): public search by street number + street name (these portals do
//     not search by parcel).
//   Orange County Fast Track and City of Orlando ProjectDox: the permits / projects PKB's own logins see
//     (collectors/permit_lists.mjs), matched by street number + street name.
//   Lake County: its permit portal is reached when it answers (it has been failing on its own certificate).
// A permit is taken when exactly one new-construction residential permit (not expired / void / withdrawn) applied
// in 2025 or later is found; several → the newest, said in the note.
// =============================================================================
import { chromium } from 'playwright';

const DEAD = /expired|void|withdrawn|cancel|denied|closed - |error/i;
const NOT_HOUSE = /demoli|pool|fence|roof|re-?roof|shed|solar|electrical|plumbing|mechanical|sign/i;
const NEWRES = /new construction|single family|residential (new|permit)|\bsfr\b|new residen/i;

const digits = (s) => String(s || '').replace(/\D/g, '');
const streetParts = (address) => {
  const street = String(address || '').split(',')[0].trim();
  const m = /^(\d+)\s+(?:(N|S|E|W|NE|NW|SE|SW)\.?\s+)?(.+)$/i.exec(street);
  if (!m) return null;
  const words = m[3].replace(/\b(street|st|road|rd|lane|ln|drive|dr|place|pl|court|ct|circle|cir|terrace|ter|avenue|ave|way|loop|trail|trl|run|boulevard|blvd)\b\.?/gi, '').trim().split(/\s+/);
  return { number: m[1], dir: m[2] || '', name: words.join(' '), first: words[0] || '' };
};
const sameHouse = (text, address) => {
  const p = streetParts(address); if (!p) return false;
  const t = String(text || '').toUpperCase().replace(/(\d+)(ST|ND|RD|TH)\b/g, '$1');
  return new RegExp(`\\b${p.number}\\s+(?:[NSEW]{1,2}\\s+)?${p.first.toUpperCase().replace(/(\d+)(ST|ND|RD|TH)$/, '$1')}\\b`).test(t);
};

export function portalsFor(job) {
  const city = String(job.address || '').toLowerCase();
  const county = String(job.county || '').toLowerCase();
  if (/winter park/.test(city)) return ['energov:winterpark', 'fasttrack:orange'];   // mailing "Winter Park" can be the county
  if (/north port/.test(city)) return ['accela:northport'];
  if (county === 'marion') return ['energov:marion'];
  if (county === 'citrus') return ['accela:citrus'];
  if (county === 'charlotte') return ['accela:charlotte'];
  if (county === 'polk') return ['accela:polk'];
  if (county === 'lake') return ['lake'];
  if (county === 'orange') return /orlando/.test(city) ? ['projectdox:orlando', 'fasttrack:orange'] : ['fasttrack:orange', 'projectdox:orlando'];
  return [];
}

const ENERGOV = { 'energov:marion': 'https://selfservice.marionfl.org/energov_prod/selfservice', 'energov:winterpark': 'https://selfservice.cityofwinterpark.org/energov_prod/selfservice' };
const ACCELA = { 'accela:citrus': 'https://aca-prod.accela.com/CITRUS', 'accela:charlotte': 'https://aca-prod.accela.com/BOCC', 'accela:northport': 'https://aca-prod.accela.com/NORTHPORT', 'accela:polk': 'https://aca-prod.accela.com/POLKCO' };

export async function makeFinder({ lists = [] } = {}) {
  let browser = null, page = null;
  const open = async () => { if (!page) { browser = await chromium.launch(); page = await browser.newPage(); } return page; };

  const energovSearch = async (portal, term) => {
    const pg = await open();
    let res = null;
    const h = async (r) => { if (r.url().includes('/api/energov/search/search')) res = await r.json().catch(() => null); };
    await pg.goto('about:blank');   // a single-page app: a new hash alone does not search again
    pg.on('response', h);
    await pg.goto(`${ENERGOV[portal]}/#/search?m=1&fm=1&ps=20&pn=1&em=true&st=${encodeURIComponent(term)}`, { waitUntil: 'networkidle', timeout: 120000 }).catch(() => {});
    for (let i = 0; i < 20 && !res; i++) await pg.waitForTimeout(1000);
    pg.off('response', h);
    if (!res) throw new Error('portal did not answer the search');
    return (res.Result?.EntityResults || []).map((e) => ({ number: e.CaseNumber, type: e.CaseType || '', status: e.CaseStatus || '', address: e.AddressDisplay || '', applied: e.ApplyDate?.slice(0, 10) || null }));
  };
  const accelaSearch = async (portal, address) => {
    const p = streetParts(address); if (!p) return [];
    const pg = await open();
    await pg.goto(`${ACCELA[portal]}/Cap/CapHome.aspx?module=Building&TabName=Building`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await pg.locator('input[id$="txtGSPermitNumber"]').first().waitFor({ timeout: 60000 });
    await pg.locator('input[id$="txtGSNumber_ChildControl0"]').first().fill(p.number);
    await pg.locator('input[id$="txtGSStreetName"]').first().fill(p.name);
    await Promise.all([pg.waitForLoadState('load').catch(() => {}), pg.locator('#ctl00_PlaceHolderMain_btnNewSearch').click()]);
    await pg.waitForTimeout(5000);
    if (/CapDetail/i.test(pg.url())) {
      const body = await pg.innerText('body');
      const number = (await pg.locator('[id$="lblPermitNumber"]').first().innerText().catch(() => '')).trim();
      const type = (await pg.locator('[id$="lblPermitType"]').first().innerText().catch(() => '')).trim();
      return number ? [{ number, type: type || 'Residential', status: ((/Record Status:\s*([^\n]*)/.exec(body) || [])[1] || '').trim(), address, applied: null }] : [];
    }
    return pg.$$eval('table[id*="gdvPermitList"] tr', (trs) => trs.slice(1).map((tr) => [...tr.cells].map((c) => c.innerText.trim())).filter((c) => c.length >= 5)
      .map((c) => { const t = c.filter(Boolean); const d = /(\d{2})\/(\d{2})\/(\d{4})/.exec(t[0] || ''); return { number: t[1], type: `${t[2] || ''} ${t[3] || ''}`, status: t[4] || '', address: t[5] || '', applied: d ? `${d[3]}-${d[1]}-${d[2]}` : null }; }));
  };

  // → { number, portal, note } | { number: null, note }
  async function find(job) {
    const portals = portalsFor(job);
    if (!portals.length) return { number: null, note: `condado/cidade não identificado (${job.county || '—'}, ${job.address || '—'})` };
    const notes = [];
    for (const portal of portals) {
      let hits = [];
      try {
        if (ENERGOV[portal]) {
          const parts = String(job.parcel || '').split(/[-\s]+/).filter(Boolean);
          const term = portal === 'energov:marion' ? parts.join(' ') : parts.length >= 3 ? [parts[2], parts[1], parts[0], ...parts.slice(3)].join('') : '';
          if (term) hits = (await energovSearch(portal, term)).map((h) => ({ ...h, by: `parcel ${job.parcel}` }));
          const p = streetParts(job.address);
          if (!hits.some((h) => NEWRES.test(h.type)) && p) hits = (await energovSearch(portal, `${p.number} ${p.dir} ${p.first}`.replace(/\s+/g, ' '))).filter((h) => sameHouse(h.address, job.address)).map((h) => ({ ...h, by: 'endereço' }));
        } else if (ACCELA[portal]) {
          hits = (await accelaSearch(portal, job.address)).filter((h) => !h.address || sameHouse(h.address, job.address)).map((h) => ({ ...h, by: 'endereço' }));
        } else if (portal === 'fasttrack:orange' || portal === 'projectdox:orlando') {
          const mine = lists.filter((l) => l.portal === portal);
          if (!mine.length) { notes.push(`${portal}: lista de permits da PKB não lida nesta rodada`); continue; }
          const seen = new Set();
          hits = mine.filter((l) => sameHouse(l.text, job.address)).map((l) => ({ number: l.number || (/\b[A-Z]{1,4}\d{4}-\d+|\b[A-Z]\d{8}\b/.exec(l.text) || [])[0], type: /residential|residence|digital permits/i.test(l.text) ? 'Residential new construction' : l.text, status: l.text, address: l.text, applied: null, by: 'lista da PKB' }))
            .filter((h) => h.number && !seen.has(h.number) && seen.add(h.number));
        } else if (portal === 'lake') {
          const r = await fetch('https://mcdplus.lakecountyfl.gov/oprs_PT/').catch((e) => ({ status: e.message }));
          notes.push(`Lake: portal do condado não responde (${r.status})`); continue;
        }
      } catch (e) { notes.push(`${portal}: ${e.message}`); continue; }
      const good = hits.filter((h) => NEWRES.test(h.type) && !NOT_HOUSE.test(h.type) && !DEAD.test(h.status) && (!h.applied || h.applied >= '2025-01-01'))
        .sort((a, b) => String(b.applied || '').localeCompare(String(a.applied || '')));
      if (good.length) return { number: good[0].number, portal, applied: good[0].applied, note: `${portal} por ${good[0].by}${good.length > 1 ? `; outros: ${good.slice(1).map((h) => h.number).join(', ')}` : ''}` };
      const other = hits.filter((h) => NEWRES.test(h.type)).map((h) => `${h.number} (${h.status})`);
      notes.push(`${portal}: nenhum permit de construção nova ativo${other.length ? ` — só ${other.join(', ')}` : ''}`);
    }
    return { number: null, note: notes.join(' · ') };
  }
  return { find, close: async () => { if (browser) await browser.close(); } };
}

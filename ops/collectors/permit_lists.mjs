#!/usr/bin/env node
// permit_lists.mjs — READ-ONLY: the permits / projects PKB's own logins see, with their address, so a house can be
// matched to its permit (Victor, 12/01/26: every Buildertrend house monitored).
//   Orange County Fast Track: "My Permits" of each login (ORANGE_PORTAL_USER/_PASS [_2]).
//   City of Orlando ProjectDox: the project list of each login (ORLANDO_PROJECTDOX_USER/_PASS [_2]).
// Prints JSON lines { portal, login, number, text }. Never prints the credentials.
//   node collectors/permit_lists.mjs [fasttrack] [projectdox]
import { chromium } from 'playwright';

const secrets = Object.entries(process.env).filter(([k]) => /PORTAL_(USER|PASS)|PROJECTDOX_(USER|PASS)/.test(k)).map(([, v]) => v).filter(Boolean);
const clean = (s) => secrets.reduce((t, x) => t.replaceAll(x, '<redacted>'), String(s)).replace(/\s+/g, ' ').trim();
export async function listPermits(want = [], { quiet = false } = {}) {
const on = (n) => !want.length || want.includes(n);
const out = [];
const emit = (o) => { o = { ...o, text: clean(o.text) }; out.push(o); if (!quiet) console.log(JSON.stringify(o)); };
const browser = await chromium.launch();
if (on('fasttrack')) {
  const B = 'https://fasttrack.ocfl.net/OnlineServices';
  for (const [n, user, pass] of [['1', process.env.ORANGE_PORTAL_USER, process.env.ORANGE_PORTAL_PASS], ['2', process.env.ORANGE_PORTAL_USER_2, process.env.ORANGE_PORTAL_PASS_2]].filter(([, u, p]) => u && p)) {
    const page = await (await browser.newContext()).newPage();
    try {
      await page.goto(`${B}/login.aspx`, { waitUntil: 'domcontentloaded', timeout: 90000 });
      await page.waitForTimeout(2000);
      await page.locator('#email').fill(user); await page.locator('#password').fill(pass);
      await Promise.all([page.waitForLoadState('domcontentloaded', { timeout: 60000 }).catch(() => {}), page.locator('#btnLogin').click()]);
      await page.waitForTimeout(4000);
      if (/login\.aspx/i.test(page.url())) throw new Error('login refused');
      await page.goto(`${B}/MyPermits.aspx`, { waitUntil: 'domcontentloaded', timeout: 90000 });
      await page.waitForSelector('a[href*="lnkPermit"]', { timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(1500);
      const rows = await page.$$eval('a[href*="lnkPermit"]', (els) => els.map((a) => ({ number: (a.innerText || '').trim(), text: (a.closest('tr')?.innerText || '') })));
      console.error(`fasttrack login ${n}: ${rows.length} permit(s)`);
      for (const r of rows) emit({ portal: 'fasttrack:orange', login: n, ...r });
    } catch (e) { console.error(`fasttrack login ${n}: ${e.message}`); }
    await page.context().close();
  }
}
if (on('projectdox')) {
  for (const [n, user, pass] of [['1', process.env.ORLANDO_PROJECTDOX_USER, process.env.ORLANDO_PROJECTDOX_PASS], ['2', process.env.ORLANDO_PROJECTDOX_USER_2, process.env.ORLANDO_PROJECTDOX_PASS_2]].filter(([, u, p]) => u && p)) {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
    try {
      await page.goto('https://orlando-fl-us-projectdoxwebui.avolvecloud.com/', { waitUntil: 'domcontentloaded', timeout: 90000 });
      await page.waitForSelector('#Email', { timeout: 60000 });
      await page.fill('#Email', user); await page.fill('#Password', pass);
      await Promise.all([page.waitForLoadState('domcontentloaded', { timeout: 60000 }).catch(() => {}), page.click('#login-button')]);
      await page.waitForTimeout(10000);
      const rows = await page.$$eval('a[href*="Project/Index"]', (els) => els.map((a) => ({ number: (a.innerText || '').trim(), href: a.getAttribute('href'), text: (a.closest('tr')?.innerText || a.closest('[role="row"]')?.innerText || '') })));
      console.error(`projectdox login ${n}: ${rows.length} project(s)`);
      for (const r of rows) emit({ portal: 'projectdox:orlando', login: n, number: r.number, text: r.text });
    } catch (e) { console.error(`projectdox login ${n}: ${e.message}`); }
    await page.context().close();
  }
}
await browser.close();
return out;
}

if (process.argv[1]?.endsWith('permit_lists.mjs')) await listPermits(process.argv.slice(2));

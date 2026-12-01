#!/usr/bin/env node
'use strict';
/* Version 7.4 browser checks — the screen side of the QA fixes of 30 Nov – 1 Dec 2026 (items 2, 3, 4, 5, 7, 8, 10).
   Starts the server on a fresh sample database and drives the ERP and the Fleet Planner in headless Chromium.
   Needs Playwright (preinstalled in the development container); skipped with a message when it is not available.
   Usage: node --no-warnings tests/ui_v7_4.js */
process.env.LOGIN_RATE_LIMIT = '1000';
const fs = require('fs'), path = require('path'), os = require('os');
let chromium; try { ({ chromium } = require('playwright')); } catch (e) { console.log('Playwright not available — browser checks skipped.'); process.exit(0); }
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-ui74-')), PW = 'ElieSons2026', results = [];
let BASE;
async function test(ref, name, fn) {
  let pass = false, actual;
  try { const r = await fn(); pass = r.pass; actual = r.actual; } catch (e) { actual = 'ERROR ' + e.message.split('\n')[0]; if (process.env.DEBUG) console.error(e); }
  results.push({ ref, name, pass }); console.log((pass ? '✓ ' : '✗ ') + ref + ' ' + name + (pass ? '' : ' → ' + actual));
}

(async () => {
  const srv = require('../server/server').start({ dataDir: DATA, port: 0, quiet: true, scheduler: false });
  await new Promise(r => srv.once('listening', r)); BASE = 'http://127.0.0.1:' + srv.address().port;
  const D = require('../server/db'), b = await chromium.launch();
  const page = async () => { const c = await b.newContext({ viewport: { width: 1400, height: 950 } }), p = await c.newPage(); p.errs = []; p.on('pageerror', e => p.errs.push(e.message)); return p; };
  const erp = async (user, hash) => { const p = await page(); await p.goto(BASE + '/erp/'); await p.fill('input[name=username]', user); await p.fill('input[name=password]', PW); await p.click('#loginForm button'); await p.waitForSelector('#app:not([hidden])'); if (hash) { await p.goto(BASE + '/erp/' + hash); await p.waitForTimeout(1200); } return p; };
  const text = (p, sel) => p.evaluate(s => (document.querySelector(s) || {}).innerText || '', sel);

  await test('UI74-02', 'Collection-only case: the status panel offers only the release, no QC check-in', async () => {
    const c = D.one("SELECT id FROM cases WHERE service_type='Collection only' AND status NOT IN ('Closed','Cancelled') AND id NOT IN (SELECT case_id FROM morgue_events) LIMIT 1");
    const p = await erp('qc', '#/operations/cases/' + c.id); await p.waitForSelector('#fsPanel .fst');
    const btns = await p.$$eval('#fsPanel button[data-act]', x => x.map(b => b.dataset.act).join(','));
    const na = await p.$$eval('#fsPanel li.na', x => x.length);
    return { pass: btns === 'qcRelease' && na === 5 && !p.errs.length, actual: btns + ' na ' + na + ' ' + p.errs.join(';') };
  });

  await test('UI74-03', 'Fleet Planner: auditor sees no booking or vehicle editing controls; rosehill is sent to the ERP pages and its menu never links the planner', async () => {
    const a = await page(); await a.goto(BASE + '/planner/#bookings'); await a.waitForSelector('#pslog');
    await a.fill('#pslog input[name=u]', 'auditor'); await a.fill('#pslog input[name=p]', PW); await a.click('#pslog .pri'); await a.waitForTimeout(2500);
    const ro = await a.evaluate(() => document.body.classList.contains('ro'));
    const visible = await a.$$eval('[data-new],[data-edit],[data-assign],[data-addveh],[data-editveh],#mSave', x => x.filter(e => e.offsetParent !== null).length);
    const bar = await text(a, '#psbar');
    const r = await erp('rosehill', '#/dashboard/home'), links = await r.$$eval('#nav a', x => x.map(e => e.getAttribute('href')));
    await r.goto(BASE + '/planner/#fleet'); await r.waitForTimeout(500);
    await r.waitForURL(u => /\/erp\/#\/planning\/calendar/.test(String(u)), { timeout: 8000 }).catch(() => { });
    const url = r.url(), shown = await r.evaluate(() => document.body.innerText.includes('Mercedes Hearse'));
    const ok = ro && visible === 0 && /view only/.test(bar) && !links.some(h => /planner/.test(h)) && /\/erp\/#\/planning\/calendar/.test(url) && !shown;
    return { pass: ok, actual: [ro, visible, bar, links.join(' '), url, shown].join(' | ') };
  });

  await test('UI74-04/05', 'Run page: no battery for a diesel vehicle; a window ending the next day shows both dates', async () => {
    const run = D.one("SELECT r.id, r.planned_start FROM runs r JOIN vehicles v ON v.id=r.vehicle_id WHERE v.power='Diesel' ORDER BY r.planned_start DESC LIMIT 1");
    const v = D.one('SELECT vehicle_id FROM runs WHERE id=?', run.id).vehicle_id;
    D.update('vehicles', v, { battery_pct: 88, battery_at: Date.now() - 3 * 864e5, battery_src: 'Driver reading at readiness check' }); // a stray reading on a diesel vehicle
    const end = run.planned_start + 23 * 3600e3; D.update('runs', run.id, { planned_end: end });
    const p = await erp('ops', '#/operations/runs/' + run.id); await p.waitForTimeout(800);
    const body = await text(p, '#view'), planned = await p.evaluate(() => { const k = [...document.querySelectorAll('#view dl.kv dt')].find(e => e.textContent.trim() === 'Planned'); return k && k.nextElementSibling ? k.nextElementSibling.innerText : ''; });
    const dates = (planned.match(/\d{1,2} [A-Z][a-z]{2} \d{4}/g) || []).length;
    return { pass: !/battery/i.test(body) && dates === 2, actual: 'battery shown ' + /battery/i.test(body) + ' · ' + planned };
  });

  await test('UI74-07', 'Dashboard drill-downs: readable column headers, no code keys', async () => {
    const p = await erp('admin', '#/dashboard/home'); await p.waitForSelector('[data-act=fig]');
    const keys = await p.$$eval('[data-act=fig]', x => x.map(e => e.dataset.k)), bad = [];
    for (const k of keys) {
      await p.click(`[data-act=fig][data-k="${k}"]`); await p.waitForTimeout(250);
      const hs = await p.$$eval('#mBody th', x => x.map(e => e.innerText.trim())); hs.filter(h => /_|[a-z][A-Z]|\bid\b/.test(h)).forEach(h => bad.push(k + ':' + h));
      await p.evaluate(() => document.querySelector('#modal').classList.remove('on'));
    }
    return { pass: keys.length > 10 && !bad.length && !p.errs.length, actual: keys.length + ' figures · ' + bad.join(', ') + ' ' + p.errs.join(';') };
  });

  await test('UI74-08', 'Wizard step 1: unknown contract and future date of death shown next to the fields, Next blocked', async () => {
    const p = await erp('dispatcher', '#/operations/wizard'); await p.waitForSelector('#wzF');
    await p.fill('#wzF [name=contract_no]', 'CT-NOPE'); await p.click('[data-act=wContract]'); await p.waitForTimeout(600);
    const e1 = await p.evaluate(() => { const i = document.querySelector('#wzF [name=contract_no]'); return i.getAttribute('aria-invalid') + ' ' + (i.nextElementSibling || {}).innerText; });
    await p.fill('#wzF [name=deceased]', 'QA person (synthetic)'); await p.fill('#wzF [name=dod]', '2099-01-01'); await p.selectOption('#wzF [name=service_type]', 'Burial');
    await p.click('[data-act=wNext]'); await p.waitForTimeout(600);
    const still = await p.evaluate(() => !!document.querySelector('#wzF [name=contract_no]')), e2 = await p.evaluate(() => (document.querySelector('#wzF [name=dod]').nextElementSibling || {}).innerText);
    await p.fill('#wzF [name=contract_no]', ''); await p.fill('#wzF [name=dod]', ''); await p.click('[data-act=wNext]'); await p.waitForTimeout(600);
    const moved = await p.evaluate(() => !!document.querySelector('#wzF [name=template]'));
    const ok = /^true Contract CT-NOPE not found/.test(e1) && still && /cannot be in the future/.test(e2) && moved;
    return { pass: ok, actual: [e1, still, e2, moved].join(' | ') };
  });

  await test('UI74-10', 'Sign-out clears the search text, the hidden results and the session (also after browser Back)', async () => {
    const p = await erp('dispatcher', '#/dashboard/home'); await p.fill('#gq', 'FL-00'); await p.waitForTimeout(900);
    const before = await p.$$eval('#gres a', x => x.length);
    await p.click('[data-act=logout]'); await p.waitForSelector('#login:not([hidden])'); await p.goBack().catch(() => { }); await p.waitForTimeout(500);
    const st = await p.evaluate(() => ({ q: document.querySelector('#gq').value, res: document.querySelector('#gres').innerHTML, view: document.querySelector('#view').innerHTML, nav: document.querySelector('#nav').innerHTML, tok: sessionStorage.length }));
    return { pass: before > 0 && !st.q && !st.res && !st.view && !st.nav && st.tok === 0, actual: before + ' ' + JSON.stringify(st).slice(0, 200) };
  });

  await b.close(); srv.close();
  const ok = results.filter(r => r.pass).length; console.log('\n' + ok + '/' + results.length + ' passed');
  process.exit(ok === results.length ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });

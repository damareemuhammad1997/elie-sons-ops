'use strict';
/* Version 5 regression tests — section 6 of the fourth-round testing comments (scenarios 1–9).
   Runs the application engine bundled in the HTML files on a fresh sample database, through the same API calls the ERP
   and the mobile app make. Usage: node --no-warnings tests/regression_v5.js → tests/REGRESSION_V5_ENGINE.md + tests/evidence/V5-*.json */
process.env.LOGIN_RATE_LIMIT = '1000';
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-v5-'));
const EVID = path.join(__dirname, 'evidence'); fs.mkdirSync(EVID, { recursive: true });
const PW = 'ElieSons2026', TZ = 4 * 3600e3, MIN = 60e3, HR = 3600e3;
const iso = ms => new Date(ms + TZ).toISOString().slice(0, 16), hm = ms => new Date(ms + TZ).toISOString().slice(11, 16), ymd = ms => new Date(ms + TZ).toISOString().slice(0, 10);
let BASE, REF; const results = [];
function client(token) { return async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: b === undefined ? undefined : JSON.stringify(b) }); const j = (r.headers.get('content-type') || '').includes('json') ? await r.json() : {}; if (!r.ok) { const e = new Error(j.error || r.status); e.status = r.status; e.code = j.code; e.details = j.details; throw e; } return j; }; }
const anon = client(null), erp = {}, mob = {};
const E = async u => erp[u] || (erp[u] = client((await anon('POST', '/api/auth/login', { username: u, password: PW, kind: 'erp' })).token));
const M = async u => { if (!mob[u]) { const r = await anon('POST', '/api/auth/login', { username: u, password: PW, kind: 'mobile', deviceLabel: 'V5 phone ' + u }); mob[u] = { api: client(r.token), dev: r.deviceId, emp: r.user.employee.id }; } return mob[u]; };
const eid = () => 'v5' + crypto.randomBytes(12).toString('hex');
const ev = async (m, type, run, payload, t, id) => (await m.api('POST', '/api/mobile/events', { events: [{ id: id || eid(), type, run_id: run || null, emp_id: m.emp, device_id: m.dev, original_at: t, payload: payload || {} }] })).results[0];
const refuse = async p => { try { return { ok: true, r: await p }; } catch (e) { return { ok: false, status: e.status, code: e.code, msg: e.message }; } };
const ALL_OK = l => Object.fromEntries(l.map(i => [i, 'Satisfactory']));
const leg = (f, t, o) => Object.assign({ from_loc: f, to_loc: t, wait_min: 10 }, o || {});
const run = (start, v, staff, legs, o) => Object.assign({ role: 'Run', required_categories: [], required_staff: staff.length, passengers: 0, prep_min: 10, clean_min: 10, planned_start: iso(start), vehicle_id: v, staff: staff.map((e, i) => ({ emp_id: e, role: i ? 'Funeral assistant' : 'Driver' })), legs }, o || {});
const op = (runs, o) => { o = o || {}; return { assign: o.assign !== false, case: o.caseId ? { id: o.caseId } : { branch_id: 'B1', deceased: o.name || 'V5 test (synthetic)', service_type: 'Burial', contract_no: o.contract || null }, missions: [{ kind: 'Funeral', name: o.mission || 'V5 mission', priority: 'Normal', runs }] }; };
const custodyLegs = () => [leg('BASE-PL', 'H-VIC', { needs_collection: true }), leg('H-VIC', 'FH-RH', { needs_handover: true }), leg('FH-RH', 'BASE-PL')];
const odoNow = async v => { const d = await (await E('fleet'))('GET', '/api/vehicles/' + v); return Math.ceil(d.odometer.estimated || (d.odometer.lastVerified || {}).km || 0) + 1; };

/** Drive a run through the phones with original times following its planned timetable (all in the past). */
async function drive(runId, users, o) {
  o = o || {}; const ms = []; for (const u of users) ms.push(await M(u));
  const disp = await E('dispatcher'), r0 = await disp('GET', '/api/runs/' + runId), T = r0.planned_start, log = [];
  const chk = (x, what) => { log.push(Object.assign({ what }, x)); if (x.status !== 'Processed') throw new Error(what + ': ' + x.code + ' ' + x.error); return x; };
  for (const m of ms) { const h = await m.api('GET', '/api/mobile/home'); if (!h.attendance) chk(await ev(m, 'clock_in', null, {}, T - 45 * MIN), 'clock_in ' + m.emp); chk(await ev(m, 'ack', runId, {}, T - 40 * MIN), 'ack ' + m.emp); }
  await disp('POST', '/api/runs/' + runId + '/transition', { to: 'Dispatched' });
  const d = ms[0], r = await d.api('GET', '/api/runs/' + runId), c = (await (await E('ops'))('GET', '/api/cases/' + r.mission.case_id)).case;
  chk(await ev(d, 'readiness', runId, { items: ALL_OK(REF.inspection.pretrip), batteryPct: /Electric|Plug/.test(r.vehicle.power) ? 90 : undefined }, T - 20 * MIN), 'readiness');
  const km0 = o.km0 || await odoNow(r.vehicle_id); chk(await ev(d, 'odometer', runId, { point: 'start', km: km0 }, T - 15 * MIN), 'odo start');
  chk(await ev(d, 'start', runId, {}, T), 'start');
  for (const m of ms.slice(1)) chk(await ev(m, 'join', runId, {}, T), 'join ' + m.emp);
  for (const b of o.breaks || []) { const m = ms[b.who]; chk(await ev(m, 'break_start', null, {}, T + b.at * MIN), 'break start'); chk(await ev(m, 'break_end', null, {}, T + (b.at + b.min) * MIN), 'break end'); }
  let t = T; const last = r.legs[r.legs.length - 1], delay = o.delayToNow ? Math.max(0, Date.now() - 12 * MIN - last.planned_arr) : 0; // late departure from the first stop (e.g. ceremony overran)
  for (const l of r.legs) {
    const D2 = l.seq > 1 ? delay : 0; l.planned_dep += D2; l.planned_arr += D2;
    if (l.seq > 1) chk(await ev(d, 'depart', runId, { seq: l.seq }, l.planned_dep), 'depart ' + l.seq);
    t = l.planned_arr; chk(await ev(d, 'arrive', runId, { seq: l.seq, gps: { lat: l.to_lat, lng: l.to_lng, acc: 12, at: t } }, t), 'arrive ' + l.seq);
    if (l.needs_collection) chk(await ev(d, 'collection', runId, { seq: l.seq, docRef: 'REL-' + l.seq, releasingParty: 'Hospital mortuary', receivingParty: 'Elie & Sons', idMethod: 'QR scan', scannedCode: c.internal_ref }, t + 5 * MIN), 'collection');
    if (l.needs_handover) chk(await ev(d, 'handover', runId, { seq: l.seq, docRef: 'TR-' + l.seq, releasingParty: 'Elie & Sons', receivingParty: 'Funeral home', idMethod: 'QR scan', scannedCode: c.internal_ref }, t + 5 * MIN), 'handover');
  }
  const end = o.endAt || t + 10 * MIN, kmRun = o.km || Math.max(5, Math.round(r.legs.reduce((s, l) => s + (l.km_est || 0), 0)));
  chk(await ev(d, 'odometer', runId, { point: 'end', km: km0 + kmRun }, end - 2 * MIN), 'odo end');
  for (const m of ms.slice(1)) chk(await ev(m, 'leave', runId, {}, end - 3 * MIN), 'leave ' + m.emp);
  chk(await ev(d, 'complete', runId, { items: ALL_OK(REF.inspection.posttrip) }, end), 'complete');
  if (!o.stayClocked) for (const m of ms) chk(await ev(m, 'clock_out', null, {}, end + 20 * MIN), 'clock_out ' + m.emp);
  return { ms, log, end, km0, kmRun };
}

async function test(ref, scenario, input, expected, fn) {
  let actual, pass = false; const evidence = {};
  try { const r = await fn(evidence); actual = r.actual; pass = r.pass; } catch (e) { actual = 'ERROR: ' + e.message + (e.code ? ' [' + e.code + ']' : ''); evidence.error = { message: e.message, code: e.code, stack: e.stack }; if (process.env.V5_DEBUG) console.error(e); }
  const file = 'V5-' + String(ref).padStart(2, '0') + '.json'; fs.writeFileSync(path.join(EVID, file), JSON.stringify(evidence, null, 1));
  results.push({ ref: 'V5-' + String(ref).padStart(2, '0'), scenario, input, expected, actual, evidence: 'tests/evidence/' + file, status: pass ? 'Pass' : 'FAIL' });
  console.log((pass ? '✓' : '✗') + ' V5-' + String(ref).padStart(2, '0') + ' ' + scenario + (pass ? '' : ' → ' + actual));
}

(async () => {
  const srv = require('../server/server').start({ dataDir: DATA, port: 0, quiet: true, scheduler: false });
  await new Promise(r => srv.listening ? r() : srv.once('listening', r)); BASE = 'http://127.0.0.1:' + srv.address().port;
  const disp = await E('dispatcher'), ops = await E('ops'), admin = await E('admin'), fin = await E('finance'), fleet = await E('fleet'), exec = await E('exec');
  REF = await disp('GET', '/api/ref');
  const now = Date.now(), today = ymd(now);
  const addM = n => { const d = new Date(now + 4 * 3600e3); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n + 1); d.setUTCDate(0); return d.toISOString().slice(0, 10); };
  const agr = async o => (await fin('POST', '/api/financing', Object.assign({ type: 'Bank loan', ref: 'V5-' + crypto.randomBytes(3).toString('hex'), start_date: addM(-1), first_due: addM(0), eom: true, freq_months: 1, rate: 0, early_fee_pct: 0, principal: 0 }, o))).id;
  const pay = (id, amount, kind, date, api) => (api || fin)('POST', '/api/financing/' + id + '/payments', { date: date || today, amount, kind: kind || 'Instalment', ref: 'V5-' + crypto.randomBytes(2).toString('hex') });
  const pos = async id => { const f = await fin('GET', '/api/financing/' + id + '?date=' + today); return { s: f.schedule, q: f.settlement, status: (await fin('GET', '/api/financing')).find(x => x.id === id).status }; };
  const rcs = s => { const r = s.reconciliation; return 'cash ' + r.cashPaid + ' = ' + (r.basis.startsWith('principal = rentals') ? 'rentals ' : 'principal ') + r.principal + ' + interest ' + r.interest + ' + charges ' + r.charges + ' + credit ' + r.unappliedCredit + ' (difference ' + r.difference + ')'; };
  const notes = async () => (await fin('GET', '/api/notifications')).map(n => n.title);
  const lease = (type, o) => agr(Object.assign({ type, n: 2, instalment: 1000, first_due: addM(1), start_date: addM(0) }, o || {}));

  await test(1, 'Operating lease settlement payment below the settlement quotation', 'Operating lease, finance lease and rental agreement, each with two future rentals of Rs 1,000 (Rs 2,000 commitment); Settlement payment of Rs 1 on each', 'Not settled; stays Active; Rs 1 applied to the first rental; net outstanding and quotation Rs 1,999; Finance Manager notified; payment fully reconciled', async ev0 => {
    const out = {}; for (const t of ['Operating lease', 'Finance lease', 'Rental']) { const id = await lease(t); await pay(id, 1, 'Settlement'); const p = await pos(id); out[t] = { status: p.status, settled: p.s.settled, net: p.s.netOutstanding, contractual: p.s.contractualOutstanding, quote: p.q.total, rows: p.s.rows.map(r => r.status + ' ' + (r.paid || 0)), rc: p.s.reconciliation }; }
    const n = (await notes()).filter(t => /does not settle/.test(t)).length; ev0.out = out; ev0.notifications = n;
    return { pass: Object.values(out).every(o => o.status === 'Active' && !o.settled && o.net === 1999 && o.contractual === 2000 && o.quote === 1999 && o.rc.difference === 0 && o.rc.principal === 1) && n >= 3, actual: Object.entries(out).map(([t, o]) => t + ': ' + o.status + ', net ' + o.net + ', quotation ' + o.quote + ', rentals ' + o.rows.join(' / ')).join(' | ') + ' | Finance Manager notifications: ' + n };
  });
  await test(2, 'Operating lease settlement payment equal to the settlement quotation', 'Operating lease 2 × Rs 1,000 with a 5% early-termination fee; settlement quotation requested, then paid exactly', 'Quotation Rs 2,100 (rentals 2,000 + fee 100); after payment: Settled, net 0, new quotation 0, credit 0; reconciliation rentals 2,000 + charges 100', async ev0 => {
    const id = await lease('Operating lease', { early_fee_pct: 5 }), q = (await pos(id)).q; await pay(id, q.total, 'Settlement'); const p = await pos(id);
    ev0.quote = q; ev0.after = { status: p.status, s: p.s.reconciliation, quote: p.q.total, credit: p.s.unappliedCredit };
    return { pass: q.total === 2100 && p.status === 'Settled' && p.s.settled && p.q.total === 0 && p.s.unappliedCredit === 0 && p.s.reconciliation.principal === 2000 && p.s.reconciliation.charges === 100 && p.s.reconciliation.difference === 0, actual: 'quotation Rs ' + q.total + ' (rentals ' + q.remainingRentals + ', fee ' + q.fee + '); after payment: ' + p.status + ', net ' + p.s.netOutstanding + ', quotation ' + p.q.total + '; ' + rcs(p.s) };
  });
  await test(3, 'Operating lease settlement payment exceeding the settlement quotation', 'Operating lease 2 × Rs 1,000; settlement of Rs 2,250 against a Rs 2,000 quotation', 'Settled; quotation 0; Rs 250 kept as unapplied credit (refund or reconcile); Finance Manager notified of the credit', async ev0 => {
    const id = await lease('Operating lease'); await pay(id, 2250, 'Settlement'); const p = await pos(id), n = (await notes()).filter(t => /Unapplied credit/.test(t)).length;
    ev0.after = { status: p.status, credit: p.s.unappliedCredit, quote: p.q.total, rc: p.s.reconciliation }; ev0.notifications = n;
    return { pass: p.status === 'Settled' && p.q.total === 0 && p.s.unappliedCredit === 250 && p.s.reconciliation.difference === 0 && n >= 1, actual: p.status + ', quotation ' + p.q.total + ', unapplied credit ' + p.s.unappliedCredit + '; ' + rcs(p.s) + '; credit notification: ' + (n >= 1) };
  });
  await test(4, 'Operating lease settlement with overdue rentals', 'Operating lease 4 × Rs 1,000, first rental due ' + addM(-2) + ' — two rentals overdue, nothing paid; (a) settlement of quotation − Rs 1; (b) then the remaining Rs 1 as a settlement', 'Quotation includes the overdue rentals (arrears 2,000 + remaining 2,000 = 4,000). (a) not settled, overdue rentals cleared first, Rs 1 outstanding. (b) settled, quotation 0', async ev0 => {
    const id = await agr({ type: 'Operating lease', n: 4, instalment: 1000, first_due: addM(-2), start_date: addM(-3) }); const q = (await pos(id)).q;
    await pay(id, q.total - 1, 'Settlement'); const a = await pos(id); await pay(id, 1, 'Settlement'); const b = await pos(id);
    ev0.quote = q; ev0.a = { status: a.status, net: a.s.netOutstanding, quote: a.q.total, rows: a.s.rows.map(r => r.due + ' ' + r.status) }; ev0.b = { status: b.status, quote: b.q.total, rc: b.s.reconciliation };
    return { pass: q.arrears === 2000 && q.remainingRentals === 2000 && q.total === 4000 && a.status === 'Active' && a.s.netOutstanding === 1 && a.s.rows[0].status === 'Paid' && a.s.rows[1].status === 'Paid' && b.status === 'Settled' && b.q.total === 0 && b.s.reconciliation.difference === 0, actual: 'quotation ' + q.total + ' (overdue ' + q.arrears + ' + remaining ' + q.remainingRentals + ') | (a) Rs ' + (q.total - 1) + ': ' + a.status + ', net ' + a.s.netOutstanding + ', rentals ' + a.s.rows.map(r => r.status).join(' / ') + ' | (b) Rs 1: ' + b.status + ', quotation ' + b.q.total + '; ' + rcs(b.s) };
  });
  await test(5, 'Additional principal repayment exceeding the outstanding loan principal', 'Interest-free bank loan Rs 2,000 (2 × Rs 1,000); extra principal repayment of Rs 2,300 (also on a loan whose start date is after the payment date)', 'Settled; principal 0; Rs 300 shown as unapplied credit; Rs 2,300 = principal 2,000 + credit 300', async ev0 => {
    const id = await agr({ principal: 2000, n: 2, instalment: 1000 }); await pay(id, 2300, 'Extra principal'); const p = await pos(id);
    const id2 = await agr({ principal: 2000, n: 2, instalment: 1000, start_date: addM(0), first_due: addM(1) }); await pay(id2, 2300, 'Extra principal'); const p2 = await pos(id2);   // paid before the agreement's start date
    ev0.after = { status: p.status, credit: p.s.unappliedCredit, principal: p.s.outstandingPrincipal, quote: p.q.total, rc: p.s.reconciliation }; ev0.beforeStart = { status: p2.status, credit: p2.s.unappliedCredit, rc: p2.s.reconciliation };
    const good = x => x.status === 'Settled' && x.s.unappliedCredit === 300 && x.s.outstandingPrincipal === 0 && x.q.total === 0 && x.s.reconciliation.principal === 2000 && x.s.reconciliation.unappliedCredit === 300 && x.s.reconciliation.difference === 0;
    return { pass: good(p) && good(p2), actual: p.status + ', principal ' + p.s.outstandingPrincipal + ', unapplied credit ' + p.s.unappliedCredit + ', quotation ' + p.q.total + '; ' + rcs(p.s) + ' | same payment made before the agreement start date: ' + p2.status + ', credit ' + p2.s.unappliedCredit + ', difference ' + p2.s.reconciliation.difference };
  });
  await test(6, 'Reconciliation of all financing payments to principal, interest, charges and credits', 'Loan Rs 10,000 at 12% (10 × Rs 1,055.82, 2% early fee), first due ' + addM(-4) + ': two instalments, a partial Rs 500, extra principal Rs 1,000, a short settlement Rs 2,000, then a settlement of quotation + Rs 75; and an authorised waiver on a rental agreement', 'After every payment: cash paid = principal + interest + charges + credit, difference 0. At the end: principal applied = Rs 10,000 exactly, credit Rs 75, Settled. Waiver: refused for a role without authority, without a documented reason and above the amount outstanding; when authorised, shown separately from cash', async ev0 => {
    const id = await agr({ principal: 10000, rate: 12, n: 10, instalment: 1055.82, start_date: addM(-5), first_due: addM(-4), early_fee_pct: 2 }); const steps = [];
    const step = async (amount, kind, date) => { await pay(id, amount, kind, date); const p = await pos(id); steps.push({ payment: kind + ' ' + amount, rc: p.s.reconciliation, status: p.status }); return p; };
    await step(1055.82, 'Instalment', addM(-4)); await step(1055.82, 'Instalment', addM(-3)); await step(500, 'Instalment', addM(-2)); await step(1000, 'Extra principal', addM(-1).slice(0, 8) + '10'); await step(2000, 'Settlement', today);
    const q = (await pos(id)).q; const end = await step(Math.round((q.total + 75) * 100) / 100, 'Settlement', today);
    const W = await agr({ type: 'Rental', n: 3, instalment: 800, first_due: addM(-1), start_date: addM(-2) }); await pay(W, 800, 'Instalment', addM(-1));
    const wr = { noAuthority: await refuse(exec('POST', '/api/financing/' + W + '/payments', { date: today, amount: 800, kind: 'Waiver', ref: 'W-1', reason: 'Negotiated early return of the vehicle agreed with lessor' })), noReason: await refuse(fin('POST', '/api/financing/' + W + '/payments', { date: today, amount: 800, kind: 'Waiver', ref: 'W-1', reason: 'agreed' })), tooHigh: await refuse(fin('POST', '/api/financing/' + W + '/payments', { date: today, amount: 5000, kind: 'Waiver', ref: 'W-1', reason: 'Negotiated early return of the vehicle agreed with lessor' })) };
    await fin('POST', '/api/financing/' + W + '/payments', { date: today, amount: 1600, kind: 'Waiver', ref: 'LESSOR-LTR-17', reason: 'Negotiated early return of the vehicle agreed with lessor, letter ref LESSOR-LTR-17' });
    const w = await pos(W), wp = (await fin('GET', '/api/financing/' + W)).payments.find(x => x.kind === 'Waiver');
    ev0.steps = steps; ev0.waiver = { refusals: wr, after: { status: w.status, rc: w.s.reconciliation, payment: wp } };
    const allZero = steps.every(s => s.rc.difference === 0), last = end.s.reconciliation;
    return { pass: allZero && last.principal === 10000 && last.unappliedCredit === 75 && end.status === 'Settled' && last.charges > 0 && !wr.noAuthority.ok && !wr.noReason.ok && !wr.tooHigh.ok && w.status === 'Settled' && w.s.reconciliation.waived === 1600 && w.s.reconciliation.cashPaid === 800 && w.s.reconciliation.difference === 0 && !!wp.authorised_by,
      actual: steps.map(s => s.payment + ' → difference ' + s.rc.difference).join('; ') + ' | final: ' + end.status + ', ' + rcs(end.s) + ' | waiver: no authority ' + (wr.noAuthority.ok ? 'ACCEPTED' : wr.noAuthority.code) + ', no reason ' + (wr.noReason.ok ? 'ACCEPTED' : wr.noReason.code) + ', too high ' + (wr.tooHigh.ok ? 'ACCEPTED' : wr.tooHigh.code) + '; authorised waiver Rs 1,600 by ' + wp.authorised_by + ' → ' + w.status + ', cash 800, waived ' + w.s.reconciliation.waived + ' (shown separately)' };
  });
  await test(7, 'Small expense allocations across numerous funeral cases', 'Rs 0.04 shared 12.5% across 8 cases (through the ERP and approved); plus 5,000 random allocations (Rs 0.01–999.99, 2–60 destinations, random and equal percentages); plus a legacy stored allocation with a duplicated case', 'No negative share; each total equals the expense exactly; 0.04 → four cases Rs 0.01 and four Rs 0.00; allocation report "Reconciled"; legacy allocation consolidated and reconciled', async ev0 => {
    const cases = (await admin('GET', '/api/cases')).filter(c => c.status !== 'Cancelled' && c.status !== 'Closed').slice(0, 8).map(c => c.id);
    const fid = (await ops('POST', '/api/files', { name: 'r.png', mime: 'image/png', data: Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), crypto.randomBytes(32)]).toString('base64') })).id;
    const x = await ops('POST', '/api/expenses', { at: iso(now - 3 * HR), category: 'Flowers & supplies', supplier: 'V5 Supplier', invoice_no: 'V5-SMALL', gross: 0.04, vat_basis: 'No VAT (receipt without VAT)', pay_method: 'Company card', fileId: fid, alloc_basis: 'cases', alloc: cases.map(c => ({ case_id: c, pct: 12.5 })) });
    await fin('POST', '/api/expenses/' + x.id + '/decision', { decision: 'approve' });
    const C = require('../server/engine/costing'), parts = C.allocate(Object.assign({}, require('../server/db').one('SELECT * FROM expenses WHERE id=?', x.id)));
    const rep = (await fin('GET', '/api/reports/expense-allocation?from=' + ymd(now - 864e5) + '&to=' + today)).rows.find(r => r.expense === x.id);
    let worst = { negatives: 0, mismatches: 0 }; for (let k = 0; k < 5000; k++) { const n = 2 + Math.floor(Math.random() * 59), net = Math.round((0.01 + Math.random() * 999.98) * 100) / 100, equal = Math.random() < 0.5; let w = Array.from({ length: n }, () => equal ? 1 : Math.random() + 0.001), t = w.reduce((a, b) => a + b, 0); const pct = w.map(v => v / t * 100); const p = C.allocate({ net, cost_policy: 'direct', alloc_basis: 'cases', alloc: JSON.stringify(pct.map((v, i) => ({ case_id: 'X' + i, pct: v }))) }); if (p.some(q => q.amount < 0)) worst.negatives++; if (Math.round(p.reduce((a, b) => a + b.amount, 0) * 100) !== Math.round(net * 100)) worst.mismatches++; }
    const legacy = { id: 'LEGACY-SMALL', net: 0.05, cost_policy: 'direct', alloc_basis: 'cases', alloc: JSON.stringify([{ case_id: cases[0], pct: 30 }, { case_id: cases[1], pct: 40 }, { case_id: cases[0], pct: 30 }]) }, lp = C.allocate(legacy), lc = C.allocationCheck(legacy);
    ev0.parts = parts; ev0.report = rep; ev0.random = worst; ev0.legacy = { parts: lp, check: lc };
    const amts = parts.map(p => p.amount);
    return { pass: amts.every(a => a >= 0) && Math.round(amts.reduce((a, b) => a + b, 0) * 100) === 4 && amts.filter(a => a === 0.01).length === 4 && rep && rep.result === 'Reconciled' && worst.negatives === 0 && worst.mismatches === 0 && lp.length === 2 && lc.ok && Math.round(lp.reduce((a, b) => a + b.amount, 0) * 100) === 5 && lp.every(p => p.amount >= 0),
      actual: 'Rs 0.04 over 8 cases: ' + amts.join(', ') + ' (total ' + (Math.round(amts.reduce((a, b) => a + b, 0) * 100) / 100) + ', report: ' + (rep ? rep.result : 'missing') + ') | 5,000 random allocations: ' + worst.negatives + ' negative shares, ' + worst.mismatches + ' totals not matching | legacy duplicate: ' + lp.map(p => p.id + ' ' + p.amount).join(', ') + ', reconciled ' + lc.ok };
  });

  /* GPS run in progress (driver yannick) */
  const TG = Math.floor((now - 2 * HR) / 300e3) * 300e3, g = await disp('POST', '/api/operations', op([run(TG, 'FL-009', ['E10'], [leg('BASE-PL', 'H-SSR', { wait_min: 15 }), leg('H-SSR', 'BASE-PL')])], { name: 'V5 GPS (synthetic)' })), GR = g.runs[0];
  const yan = await M('yannick'); { const h = await yan.api('GET', '/api/mobile/home'); if (!h.attendance) await ev(yan, 'clock_in', null, {}, TG - 40 * MIN); await ev(yan, 'ack', GR, {}, TG - 35 * MIN); await disp('POST', '/api/runs/' + GR + '/transition', { to: 'Dispatched' }); await ev(yan, 'readiness', GR, { items: ALL_OK(REF.inspection.pretrip), batteryPct: 80 }, TG - 20 * MIN); await ev(yan, 'odometer', GR, { point: 'start', km: await odoNow('FL-009') }, TG - 15 * MIN); const st = await ev(yan, 'start', GR, {}, TG); if (st.status !== 'Processed') throw new Error('GPS run start ' + st.code); }
  const P0 = (o, k) => Object.assign({ cid: 'v5' + (k || '') + crypto.randomBytes(6).toString('hex'), lat: -20.2, lng: 57.5, acc: 10, at: TG + 5 * MIN }, o);
  await test(8, 'Null, empty and missing GPS coordinates', '18 records for run ' + GR + ': latitude/longitude null, missing, empty "", blank "  ", boolean, array, text "abc", out of range (95, 200), 0,0, time null / text / 1970, accuracy −5 / "abc" / 50,000 m', 'Every record rejected with its own reason; none stored; distance and live position unchanged', async ev0 => {
    const before = (await disp('GET', '/api/runs/' + GR)).gpsPoints.n;
    const bad = [P0({ lat: null, lng: null }), P0({ lat: null }), P0({ lng: undefined }), (p => { delete p.lat; return p; })(P0({})), P0({ lat: '' }), P0({ lng: '  ' }), P0({ lat: true }), P0({ lat: [-20.2] }), P0({ lat: 'abc' }), P0({ lat: 95 }), P0({ lng: 200 }), P0({ lat: 0, lng: 0 }), P0({ at: null }), P0({ at: 'yesterday' }), P0({ acc: -5 }), P0({ acc: 'abc' })];
    bad.push(P0({ at: 0 }), P0({ acc: 50000 }));
    const r = await yan.api('POST', '/api/mobile/gps', { run_id: GR, points: bad }), after = (await disp('GET', '/api/runs/' + GR)).gpsPoints.n;
    ev0.results = r.results;
    return { pass: r.results.length === bad.length && r.results.every(x => x.status === 'rejected' && x.reason) && after === before, actual: r.results.length + ' records → ' + r.results.map(x => x.status + ' (' + x.reason + ')').join('; ') + ' | points stored before ' + before + ', after ' + after };
  });
  await test(9, 'Mixed valid and invalid GPS records within the same batch', 'One submission: valid A, null record, valid B, {lat:null,lng:null}, the text "garbage", valid C (latest), A again, a number, valid D with numeric-text coordinates, an array', 'Valid A, B, C, D stored; A again = duplicate; every malformed record rejected individually; nothing else affected; live position = C (latest valid)', async ev0 => {
    const t = Date.now() - 60e3, A = P0({ at: t - 30e3, lat: -20.21 }, 'A'), B = P0({ at: t - 20e3, lat: -20.22 }, 'B'), Cc = P0({ at: t, lat: -20.24, lng: 57.52 }, 'C'), Dd = P0({ at: t - 10e3, lat: '-20.23', lng: '57.51' }, 'D');
    const batch = [A, null, B, P0({ lat: null, lng: null }), 'garbage', Cc, Object.assign({}, A), 42, Dd, [1, 2]];
    const r = await yan.api('POST', '/api/mobile/gps', { run_id: GR, points: batch }), v = await fleet('GET', '/api/vehicles/FL-009');
    ev0.results = r.results; ev0.position = v.position; const s = r.results.map(x => x.status);
    return { pass: s.join(',') === 'stored,rejected,stored,rejected,rejected,stored,duplicate,rejected,stored,rejected' && v.position.at === t && Math.abs(v.position.lat + 20.24) < 1e-9, actual: r.results.map((x, i) => (i + 1) + ': ' + x.status + (x.reason ? ' (' + x.reason + ')' : '')).join('; ') + ' | live position ' + v.position.lat + ', ' + v.position.lng + ' at ' + iso(v.position.at) };
  });

  results.sort((a, b) => a.ref.localeCompare(b.ref));
  const pass = results.filter(r => r.status === 'Pass').length, cell = s => String(s == null ? '' : s).replace(/\|/g, '/').replace(/\n/g, ' ');
  fs.writeFileSync(path.join(__dirname, 'REGRESSION_V5_ENGINE.md'), ['| Ref | Scenario | Input | Expected | Actual | Evidence | Result |', '|---|---|---|---|---|---|---|'].concat(results.map(r => '| ' + [r.ref, r.scenario, r.input, r.expected, r.actual, r.evidence, r.status].map(cell).join(' | ') + ' |')).join('\n') + '\n');
  console.log('\n' + pass + '/' + results.length + ' passed');
  srv.close(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });

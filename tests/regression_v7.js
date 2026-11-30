'use strict';
/* Version 7 regression tests — section 2 of the sixth-round testing comments (financing reporting, scenarios 1–5).
   Runs the application engine bundled in the HTML files on a fresh sample database, through the same API calls the ERP
   and the mobile app make. Usage: node --no-warnings tests/regression_v7.js → tests/REGRESSION_V7_ENGINE.md + tests/evidence/V7-*.json */
process.env.LOGIN_RATE_LIMIT = '1000';
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-v7-'));
const EVID = path.join(__dirname, 'evidence'); fs.mkdirSync(EVID, { recursive: true });
const PW = 'ElieSons2026', TZ = 4 * 3600e3, MIN = 60e3, HR = 3600e3;
const iso = ms => new Date(ms + TZ).toISOString().slice(0, 16), hm = ms => new Date(ms + TZ).toISOString().slice(11, 16), ymd = ms => new Date(ms + TZ).toISOString().slice(0, 10);
let BASE, REF; const results = [];
function client(token) { return async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: b === undefined ? undefined : JSON.stringify(b) }); const j = (r.headers.get('content-type') || '').includes('json') ? await r.json() : {}; if (!r.ok) { const e = new Error(j.error || r.status); e.status = r.status; e.code = j.code; e.details = j.details; throw e; } return j; }; }
const anon = client(null), erp = {}, mob = {};
const E = async u => erp[u] || (erp[u] = client((await anon('POST', '/api/auth/login', { username: u, password: PW, kind: 'erp' })).token));
const M = async u => { if (!mob[u]) { const r = await anon('POST', '/api/auth/login', { username: u, password: PW, kind: 'mobile', deviceLabel: 'V7 phone ' + u }); mob[u] = { api: client(r.token), dev: r.deviceId, emp: r.user.employee.id }; } return mob[u]; };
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
  try { const r = await fn(evidence); actual = r.actual; pass = r.pass; } catch (e) { actual = 'ERROR: ' + e.message + (e.code ? ' [' + e.code + ']' : ''); evidence.error = { message: e.message, code: e.code, stack: e.stack }; if (process.env.V7_DEBUG) console.error(e); }
  const file = 'V7-' + String(ref).padStart(2, '0') + '.json'; fs.writeFileSync(path.join(EVID, file), JSON.stringify(evidence, null, 1));
  results.push({ ref: 'V7-' + String(ref).padStart(2, '0'), scenario, input, expected, actual, evidence: 'tests/evidence/' + file, status: pass ? 'Pass' : 'FAIL' });
  console.log((pass ? '✓' : '✗') + ' V7-' + String(ref).padStart(2, '0') + ' ' + scenario + (pass ? '' : ' → ' + actual));
}

(async () => {
  const srv = require('../server/server').start({ dataDir: DATA, port: 0, quiet: true, scheduler: false });
  await new Promise(r => srv.listening ? r() : srv.once('listening', r)); BASE = 'http://127.0.0.1:' + srv.address().port;
  const fin = await E('finance');
  const now = Date.now(), today = ymd(now), dAgo = n => ymd(now - n * 864e5);
  const addM = n => { const d = new Date(now + 4 * 3600e3); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n + 1); d.setUTCDate(0); return d.toISOString().slice(0, 10); };
  const M = n => ({ from: addM(n - 1).slice(0, 8) === addM(n).slice(0, 8) ? addM(n).slice(0, 8) + '01' : addM(n).slice(0, 8) + '01', to: addM(n), label: addM(n).slice(0, 7) });
  const agr = async o => (await fin('POST', '/api/financing', Object.assign({ type: 'Operating lease', ref: 'V7-' + crypto.randomBytes(3).toString('hex'), start_date: addM(0), first_due: addM(1), eom: true, freq_months: 1, rate: 0, early_fee_pct: 5, principal: 0, n: 2, instalment: 1000 }, o))).id;
  const pay = (id, amount, kind, date) => fin('POST', '/api/financing/' + id + '/payments', { date: date || today, amount, kind: kind || 'Instalment', ref: 'V7-' + crypto.randomBytes(2).toString('hex') });
  const rep = async (ref, m, extra) => (await fin('GET', '/api/reports/financing?' + new URLSearchParams(Object.assign({ from: m.from, to: m.to }, extra || {})))).rows.find(r => r.agreement === ref);
  const rec = async (v, m, extra) => (await fin('GET', '/api/costing/reconciliation?' + new URLSearchParams(Object.assign({ from: m.from, to: m.to, vehicle: v }, extra || {}))));
  const repl = async (v, m) => (await fin('GET', '/api/reports/fleet-replacement?' + new URLSearchParams({ from: m.from, to: m.to, vehicle: v }))).rows.find(r => r.vehicle === v);
  const refOf = async id => (await fin('GET', '/api/financing/' + id)).agreement.ref;
  const line = (m, r) => m.label + ': cash ' + r.cashPaidInPeriod + ' (rentals/principal ' + r.cashRentalsOrPrincipal + ', interest ' + r.cashInterest + ', charges ' + r.cashCharges + '), accounting cost ' + r.accountingCostInPeriod + (r.accountingCostStillToComeInPeriod ? ' (+' + r.accountingCostStillToComeInPeriod + ' still to come)' : '') + ', remaining commitments ' + r.remainingFutureCommitments + ', paid in advance ' + r.paidInAdvance + ', arrears ' + r.arrears + ', ' + r.statusAtCutoff;
  const N = M(0), Dm = M(1), J = M(2);

  await test(1, 'Early settlement cash payment appears in the correct reporting period', 'Operating lease on FL-005: rentals Rs 1,000 due ' + addM(1) + ' and ' + addM(2) + ', fee 5% (Rs 100); full settlement Rs 2,100 paid ' + today + '. Reports for ' + N.label + ', ' + Dm.label + ', ' + J.label + ': leasing and financing commitments, monthly reconciliation (fleet expenditure, FL-005) and fleet replacement (FL-005)', N.label + ': cash Rs 2,100 (rentals 2,000 + termination charge 100) and accounting cost Rs 2,100. ' + Dm.label + ' and ' + J.label + ': cash 0, cost 0. Fleet expenditure and ownership cost of FL-005 rise by Rs 2,100 in ' + N.label + ' only', async ev0 => {
    const r0 = { n: await repl('FL-005', N), d: await repl('FL-005', Dm) };
    const id = await agr({ vehicle_id: 'FL-005' }), ref = await refOf(id); await pay(id, 2100, 'Settlement');
    const n = await rep(ref, N), d = await rep(ref, Dm), j = await rep(ref, J), rn = await rec('FL-005', N), rd = await rec('FL-005', Dm), r1 = { n: await repl('FL-005', N), d: await repl('FL-005', Dm) };
    ev0.financing = { [N.label]: n, [Dm.label]: d, [J.label]: j }; ev0.reconciliation = { [N.label]: rn[1], [Dm.label]: rd[1] }; ev0.replacement = { before: r0, after: r1 };
    const dOwnN = Math.round((r1.n.ownershipCost - r0.n.ownershipCost) * 100) / 100, dOwnD = Math.round((r1.d.ownershipCost - r0.d.ownershipCost) * 100) / 100;
    return { pass: n.cashPaidInPeriod === 2100 && n.cashRentalsOrPrincipal === 2000 && n.cashCharges === 100 && n.accountingCostInPeriod === 2100 && d.cashPaidInPeriod === 0 && d.accountingCostInPeriod === 0 && d.accountingCostStillToComeInPeriod === 0 && j.cashPaidInPeriod === 0 && j.accountingCostInPeriod === 0 && rn[1].financingCash === 2100 && rd[1].financingCash === 0 && dOwnN === 2100 && dOwnD === 0,
      actual: [line(N, n), line(Dm, d), line(J, j)].join(' | ') + ' | reconciliation FL-005 financing cash: ' + N.label + ' ' + rn[1].financingCash + ', ' + Dm.label + ' ' + rd[1].financingCash + ' | fleet replacement FL-005 ownership cost change: ' + N.label + ' +' + dOwnN + ', ' + Dm.label + ' +' + dOwnD };
  });
  await test(2, 'Terminated future rentals are excluded from future commitments', 'The settled lease of (1) and an identical lease on FL-003 that is not settled; commitments report for ' + Dm.label + ' and ' + J.label, 'Settled lease: remaining future commitments 0, nothing due in ' + Dm.label + '/' + J.label + ', Rs 2,000 shown as terminated rentals, settlement quotation 0. Unsettled lease: Rs 2,000 remaining, Rs 1,000 due in each month', async ev0 => {
    const S = (await fin('GET', '/api/financing')).find(x => x.vehicle_id === 'FL-005'), O = await agr({ vehicle_id: 'FL-003' }), oref = await refOf(O);
    const sd = await rep(S.ref, Dm), sj = await rep(S.ref, J), od = await rep(oref, Dm), oj = await rep(oref, J);
    const due = (r, m) => r.accountingCostStillToComeInPeriod; ev0.settled = { [Dm.label]: sd, [J.label]: sj }; ev0.open = { [Dm.label]: od, [J.label]: oj };
    return { pass: sd.remainingFutureCommitments === 0 && sd.terminatedRentals === 2000 && sd.settlementQuotation === 0 && due(sd) === 0 && due(sj) === 0 && sd.statusAtCutoff === 'Settled' && od.remainingFutureCommitments === 2000 && due(od) === 1000 && due(oj) === 1000,
      actual: 'settled: remaining ' + sd.remainingFutureCommitments + ', terminated rentals ' + sd.terminatedRentals + ', still to come ' + Dm.label + ' ' + due(sd) + ' / ' + J.label + ' ' + due(sj) + ', quotation ' + sd.settlementQuotation + ', ' + sd.statusAtCutoff + ' | not settled: remaining ' + od.remainingFutureCommitments + ', still to come ' + Dm.label + ' ' + due(od) + ' / ' + J.label + ' ' + due(oj) + ', ' + od.statusAtCutoff };
  });
  await test(3, 'Fully prepaid active agreements retain the appropriate accounting and contractual treatment without duplicating cash expenditure', 'Operating lease on FL-006, rentals Rs 1,000 due ' + addM(1) + ' and ' + addM(2) + ': both paid in advance today (2 × Rs 1,000, ordinary rental payments); reports for ' + N.label + ', ' + Dm.label + ', ' + J.label + ' and for the three months together', 'Active — fully prepaid. Cash Rs 2,000 in ' + N.label + ' only (never again later); accounting cost 0 in ' + N.label + ', Rs 1,000 in each month the rental falls due; paid in advance Rs 2,000; remaining commitments 0. Three months together: cash 2,000, cost 2,000 — no duplication', async ev0 => {
    const id = await agr({ vehicle_id: 'FL-006' }), ref = await refOf(id); await pay(id, 1000); await pay(id, 1000);
    const n = await rep(ref, N), d = await rep(ref, Dm), j = await rep(ref, J), all = await rep(ref, { from: N.from, to: J.to }), rd = await rec('FL-006', Dm);
    ev0.months = { [N.label]: n, [Dm.label]: d, [J.label]: j }; ev0.threeMonths = all; ev0.reconciliationDec = rd[1];
    const cost = r => r.accountingCostInPeriod + r.accountingCostStillToComeInPeriod;
    return { pass: n.statusAtCutoff === 'Active — fully prepaid' && n.cashPaidInPeriod === 2000 && d.cashPaidInPeriod === 0 && j.cashPaidInPeriod === 0 && cost(n) === 0 && cost(d) === 1000 && cost(j) === 1000 && n.paidInAdvance === 2000 && n.remainingFutureCommitments === 0 && all.cashPaidInPeriod === 2000 && cost(all) === 2000 && rd[1].financingCash === 0,
      actual: [line(N, n), line(Dm, d), line(J, j)].join(' | ') + ' | three months: cash ' + all.cashPaidInPeriod + ', cost ' + cost(all) + ' | reconciliation FL-006 ' + Dm.label + ' financing cash ' + rd[1].financingCash };
  });
  await test(4, 'Partial payments and arrears reconcile to actual payments and outstanding commitments', '(a) Operating lease on FL-007: 4 rentals of Rs 1,000 due ' + addM(-2) + ', ' + addM(-1) + ', ' + addM(0) + ', ' + addM(1) + '; a partial payment of Rs 1,500 on ' + addM(-1).slice(0, 8) + '15. (b) Loan on FL-008: Rs 12,000 at 12%, 12 × Rs 1,066.19 from ' + addM(-3) + '; two instalments paid, then Rs 500', '(a) Original Rs 4,000 = cash paid 1,500 + arrears 500 + remaining future 2,000; cash Rs 1,500 in ' + M(-1).label + '; accounting cost Rs 1,000 in each month a rental fell due. (b) Cash = principal + interest; principal paid + outstanding principal = Rs 12,000; arrears = the unpaid part of the instalments due', async ev0 => {
    const A = await agr({ vehicle_id: 'FL-007', n: 4, start_date: addM(-3), first_due: addM(-2), early_fee_pct: 0 }), aref = await refOf(A); await pay(A, 1500, 'Instalment', addM(-1).slice(0, 8) + '15');
    const ra = await rep(aref, { from: M(-2).from, to: today }), rOct = await rep(aref, M(-1)), rSep = await rep(aref, M(-2));
    const B = await agr({ vehicle_id: 'FL-008', type: 'Bank loan', principal: 12000, rate: 12, n: 12, instalment: 1066.19, start_date: addM(-4), first_due: addM(-3), early_fee_pct: 0 }), bref = await refOf(B);
    await pay(B, 1066.19, 'Instalment', addM(-3)); await pay(B, 1066.19, 'Instalment', addM(-2)); await pay(B, 500, 'Instalment', addM(-1));
    const rb = await rep(bref, { from: M(-3).from, to: today }), fb = (await fin('GET', '/api/financing/' + B)).schedule;
    ev0.lease = { total: ra, [M(-2).label]: rSep, [M(-1).label]: rOct }; ev0.loan = { report: rb, outstandingPrincipal: fb.outstandingPrincipal, reconciliation: fb.reconciliation };
    const leaseOk = ra.cashPaidInPeriod === 1500 && rOct.cashPaidInPeriod === 1500 && rSep.cashPaidInPeriod === 0 && Math.round((ra.cashPaidInPeriod + ra.arrears + ra.remainingFutureCommitments) * 100) === Math.round(ra.originalContractual * 100) && ra.arrears === 500 + (addM(0) <= today ? 1000 : 0) && rSep.accountingCostInPeriod === 1000 && rOct.accountingCostInPeriod === 1000;
    const loanOk = Math.round((rb.cashRentalsOrPrincipal + rb.cashInterest) * 100) === Math.round(rb.cashPaidInPeriod * 100) && Math.round((fb.reconciliation.principal + fb.outstandingPrincipal) * 100) === 1200000 && rb.arrears > 0;
    return { pass: leaseOk && loanOk, actual: '(a) original ' + ra.originalContractual + ' = paid ' + ra.cashPaidInPeriod + ' + arrears ' + ra.arrears + ' + remaining ' + ra.remainingFutureCommitments + '; cash ' + M(-2).label + ' ' + rSep.cashPaidInPeriod + ', ' + M(-1).label + ' ' + rOct.cashPaidInPeriod + '; cost ' + M(-2).label + ' ' + rSep.accountingCostInPeriod + ', ' + M(-1).label + ' ' + rOct.accountingCostInPeriod + ' | (b) cash ' + rb.cashPaidInPeriod + ' = principal ' + rb.cashRentalsOrPrincipal + ' + interest ' + rb.cashInterest + '; principal paid ' + fb.reconciliation.principal + ' + outstanding ' + fb.outstandingPrincipal + ' = 12,000; arrears ' + rb.arrears + ', remaining ' + rb.remainingFutureCommitments };
  });
  await test(5, 'Historical financial reports remain correct before and after settlement', 'Operating lease on FL-001 (rentals due ' + addM(-1) + ', ' + addM(1) + ', ' + addM(2) + ', fee 0): first rental paid on its due date. Reports for ' + M(-1).label + ' and for ' + N.label + ' with cut-off ' + dAgo(1) + ' taken BEFORE the settlement; then settlement Rs 2,000 paid today; the same reports taken AFTER, plus ' + N.label + ' with cut-off today', M(-1).label + ' report identical before and after. ' + N.label + ' with cut-off ' + dAgo(1) + ' identical before and after (Active, Rs 2,000 remaining, no settlement cash). With cut-off today: Settled, cash Rs 2,000, remaining 0', async ev0 => {
    const id = await agr({ vehicle_id: 'FL-001', n: 3, start_date: addM(-2), first_due: addM(-1), early_fee_pct: 0 }), ref = await refOf(id); await pay(id, 1000, 'Instalment', addM(-1));
    const yo = { cutoff: dAgo(1) }, b1 = await rep(ref, M(-1)), b2 = await rep(ref, N, yo); await pay(id, 2000, 'Settlement'); const a1 = await rep(ref, M(-1)), a2 = await rep(ref, N, yo), a3 = await rep(ref, N);
    const same = (x, y) => JSON.stringify(x) === JSON.stringify(y); const future = await refuse(fin('GET', '/api/reports/financing?from=' + N.from + '&to=' + N.to + '&cutoff=2099-01-01'));
    ev0.before = { [M(-1).label]: b1, [N.label + ' cut-off ' + dAgo(1)]: b2 }; ev0.after = { [M(-1).label]: a1, [N.label + ' cut-off ' + dAgo(1)]: a2, [N.label + ' cut-off today']: a3 }; ev0.futureCutoff = future;
    return { pass: same(b1, a1) && same(b2, a2) && a2.statusAtCutoff === 'Active' && a2.remainingFutureCommitments === 2000 && a2.cashPaidInPeriod === 0 && a3.statusAtCutoff === 'Settled' && a3.cashPaidInPeriod === 2000 && a3.remainingFutureCommitments === 0 && !future.ok,
      actual: M(-1).label + ' identical before/after: ' + same(b1, a1) + ' (cash ' + a1.cashPaidInPeriod + ', cost ' + a1.accountingCostInPeriod + ') | ' + N.label + ' cut-off ' + dAgo(1) + ' identical: ' + same(b2, a2) + ' (' + a2.statusAtCutoff + ', remaining ' + a2.remainingFutureCommitments + ', cash ' + a2.cashPaidInPeriod + ') | cut-off today: ' + a3.statusAtCutoff + ', cash ' + a3.cashPaidInPeriod + ', remaining ' + a3.remainingFutureCommitments + ' | cut-off in the future: ' + (future.ok ? 'ACCEPTED' : future.code) };
  });

  results.sort((a, b) => a.ref.localeCompare(b.ref));
  const pass = results.filter(r => r.status === 'Pass').length, cell = s => String(s == null ? '' : s).replace(/\|/g, '/').replace(/\n/g, ' ');
  fs.writeFileSync(path.join(__dirname, 'REGRESSION_V7_ENGINE.md'), ['| Ref | Scenario | Input | Expected | Actual | Evidence | Result |', '|---|---|---|---|---|---|---|'].concat(results.map(r => '| ' + [r.ref, r.scenario, r.input, r.expected, r.actual, r.evidence, r.status].map(cell).join(' | ') + ' |')).join('\n') + '\n');
  console.log('\n' + pass + '/' + results.length + ' passed');
  srv.close(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });

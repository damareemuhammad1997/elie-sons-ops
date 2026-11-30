'use strict';
/* Version 6 regression tests — section 3 of the fifth-round testing comments (scenarios 1–7).
   Runs the application engine bundled in the HTML files on a fresh sample database, through the same API calls the ERP
   and the mobile app make. Usage: node --no-warnings tests/regression_v6.js → tests/REGRESSION_V6_ENGINE.md + tests/evidence/V6-*.json */
process.env.LOGIN_RATE_LIMIT = '1000';
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-v6-'));
const EVID = path.join(__dirname, 'evidence'); fs.mkdirSync(EVID, { recursive: true });
const PW = 'ElieSons2026', TZ = 4 * 3600e3, MIN = 60e3, HR = 3600e3;
const iso = ms => new Date(ms + TZ).toISOString().slice(0, 16), hm = ms => new Date(ms + TZ).toISOString().slice(11, 16), ymd = ms => new Date(ms + TZ).toISOString().slice(0, 10);
let BASE, REF; const results = [];
function client(token) { return async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: b === undefined ? undefined : JSON.stringify(b) }); const j = (r.headers.get('content-type') || '').includes('json') ? await r.json() : {}; if (!r.ok) { const e = new Error(j.error || r.status); e.status = r.status; e.code = j.code; e.details = j.details; throw e; } return j; }; }
const anon = client(null), erp = {}, mob = {};
const E = async u => erp[u] || (erp[u] = client((await anon('POST', '/api/auth/login', { username: u, password: PW, kind: 'erp' })).token));
const M = async u => { if (!mob[u]) { const r = await anon('POST', '/api/auth/login', { username: u, password: PW, kind: 'mobile', deviceLabel: 'V6 phone ' + u }); mob[u] = { api: client(r.token), dev: r.deviceId, emp: r.user.employee.id }; } return mob[u]; };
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
  try { const r = await fn(evidence); actual = r.actual; pass = r.pass; } catch (e) { actual = 'ERROR: ' + e.message + (e.code ? ' [' + e.code + ']' : ''); evidence.error = { message: e.message, code: e.code, stack: e.stack }; if (process.env.V6_DEBUG) console.error(e); }
  const file = 'V6-' + String(ref).padStart(2, '0') + '.json'; fs.writeFileSync(path.join(EVID, file), JSON.stringify(evidence, null, 1));
  results.push({ ref: 'V6-' + String(ref).padStart(2, '0'), scenario, input, expected, actual, evidence: 'tests/evidence/' + file, status: pass ? 'Pass' : 'FAIL' });
  console.log((pass ? '✓' : '✗') + ' V6-' + String(ref).padStart(2, '0') + ' ' + scenario + (pass ? '' : ' → ' + actual));
}

(async () => {
  const srv = require('../server/server').start({ dataDir: DATA, port: 0, quiet: true, scheduler: false });
  await new Promise(r => srv.listening ? r() : srv.once('listening', r)); BASE = 'http://127.0.0.1:' + srv.address().port;
  const admin = await E('admin'), fin = await E('finance'), exec = await E('exec');
  const now = Date.now(), today = ymd(now), dAgo = n => ymd(now - n * 864e5);
  const addM = n => { const d = new Date(now + 4 * 3600e3); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n + 1); d.setUTCDate(0); return d.toISOString().slice(0, 10); };
  const agr = async o => (await fin('POST', '/api/financing', Object.assign({ type: 'Operating lease', ref: 'V6-' + crypto.randomBytes(3).toString('hex'), start_date: addM(0), first_due: addM(1), eom: true, freq_months: 1, rate: 0, early_fee_pct: 5, principal: 0, n: 2, instalment: 1000 }, o))).id;
  const pay = (id, amount, kind, date, extra) => fin('POST', '/api/financing/' + id + '/payments', Object.assign({ date: date || today, amount, kind: kind || 'Instalment', ref: 'V6-' + crypto.randomBytes(2).toString('hex') }, extra || {}));
  const pos = async (id, date) => { const f = await fin('GET', '/api/financing/' + id + '?date=' + (date || today)); return { s: f.schedule, q: f.settlement, today: f.today, status: (await fin('GET', '/api/financing')).find(x => x.id === id).status }; };
  const rcs = s => { const r = s.reconciliation; return 'cash ' + r.cashPaid + ' = ' + (r.basis.startsWith('principal = rentals') ? 'rentals ' : 'principal ') + r.principal + ' + interest ' + r.interest + ' + charges ' + r.charges + ' + credit ' + r.unappliedCredit + (r.waived ? '; waived ' + r.waived + ' (charges ' + (r.waivedCharges || 0) + ')' : '') + ' (difference ' + r.difference + ')'; };
  const st = p => p.status + (p.s.prepaid ? ' (fully prepaid)' : '') + (p.s.closedBy ? ' — ' + p.s.closedBy : '');
  const notes = async () => (await fin('GET', '/api/notifications')).map(n => n.title);
  const WHY = { reason: 'Lessor agreed in writing to waive the early-termination fee (letter LT-2026-117)' };

  await test(1, 'Settlement payment below the quotation but equal to the outstanding rentals', 'Operating lease, finance lease and rental: 2 future rentals of Rs 1,000, early-termination fee 5% (quotation Rs 2,100); settlement payment Rs 2,000. Also a bank loan Rs 2,000 with 5% early-settlement fee repaid by extra principal Rs 2,000', 'Not settled and not terminated: status Active, rentals paid in advance ("fully prepaid"), quotation Rs 100 (the fee); Finance Manager told the payment does not settle. Loan: principal 0 but Rs 100 early-settlement charges outstanding, not settled, quotation Rs 100', async ev0 => {
    const out = {}; for (const t of ['Operating lease', 'Finance lease', 'Rental']) { const id = await agr({ type: t }); const q0 = (await pos(id)).q.total; await pay(id, 2000, 'Settlement'); const p = await pos(id); out[t] = { quoteBefore: q0, status: p.status, settled: p.s.settled, prepaid: p.s.prepaid, net: p.s.netOutstanding, quote: p.q.total, fee: p.q.fee, rows: p.s.rows.map(r => r.status), rc: p.s.reconciliation }; }
    const L = await agr({ type: 'Bank loan', principal: 2000 }); await pay(L, 2000, 'Extra principal'); const l = await pos(L);
    const n = (await notes()).filter(t => /does not settle/.test(t)).length; ev0.leases = out; ev0.loan = { status: l.status, settled: l.s.settled, charges: l.s.chargesOutstanding, quote: l.q, rc: l.s.reconciliation }; ev0.notifications = n;
    return { pass: Object.values(out).every(o => o.quoteBefore === 2100 && o.status === 'Active' && !o.settled && o.prepaid && o.net === 0 && o.quote === 100 && o.rc.difference === 0) && n >= 3 && l.status === 'Active' && !l.s.settled && l.s.chargesOutstanding === 100 && l.q.total === 100,
      actual: Object.entries(out).map(([t, o]) => t + ': quotation ' + o.quoteBefore + ' → paid 2,000 → ' + o.status + (o.prepaid ? ' (fully prepaid)' : '') + ', net ' + o.net + ', new quotation ' + o.quote + ' (fee)').join(' | ') + ' | "does not settle" notifications: ' + n + ' | loan: ' + l.status + ', principal ' + l.s.outstandingPrincipal + ', charges outstanding ' + l.s.chargesOutstanding + ', quotation ' + l.q.total };
  });
  await test(2, 'Settlement payment covering both rentals and applicable termination charges', '(a) Operating lease 2 × Rs 1,000, 5% fee: settlement Rs 2,100. (b) Same lease: Rs 2,000 settlement, then Rs 100 settlement. (c) Loan of (1): settlement Rs 100 for the charges', 'All settled early, quotation 0; charges Rs 100 recognised in the reconciliation; difference 0', async ev0 => {
    const A = await agr({}); await pay(A, 2100, 'Settlement'); const a = await pos(A);
    const B = await agr({}); await pay(B, 2000, 'Settlement'); await pay(B, 100, 'Settlement'); const b = await pos(B);
    const C = await agr({ type: 'Bank loan', principal: 2000 }); await pay(C, 2000, 'Extra principal'); await pay(C, 100, 'Settlement'); const c = await pos(C);
    ev0.a = { status: a.status, rc: a.s.reconciliation }; ev0.b = { status: b.status, rc: b.s.reconciliation }; ev0.c = { status: c.status, rc: c.s.reconciliation };
    const ok = x => x.status === 'Settled' && x.s.settled && x.q.total === 0 && x.s.reconciliation.charges === 100 && x.s.reconciliation.difference === 0;
    return { pass: ok(a) && ok(b) && ok(c), actual: '(a) ' + st(a) + '; ' + rcs(a.s) + ' | (b) ' + st(b) + '; ' + rcs(b.s) + ' | (c) loan ' + st(c) + '; ' + rcs(c.s) };
  });
  await test(3, 'Advance rental payments without contractual termination', '(a) Operating lease 2 × Rs 1,000 (5% fee): both rentals paid in advance as ordinary rental payments (Rs 2,000). (b) Lease whose 2 rentals fell due in the past and were paid', '(a) Active, fully prepaid, nothing outstanding, quotation Rs 100 if terminated early; rentals "Paid in advance"; continues to its end date. (b) Settled — contract term completed, quotation 0', async ev0 => {
    const A = await agr({}); await pay(A, 1000, 'Instalment'); await pay(A, 1000, 'Instalment'); const a = await pos(A);
    const B = await agr({ start_date: addM(-3), first_due: addM(-2) }); await pay(B, 1000, 'Instalment', addM(-2)); await pay(B, 1000, 'Instalment', addM(-1)); const b = await pos(B);
    ev0.a = { status: a.status, prepaid: a.s.prepaid, net: a.s.netOutstanding, quote: a.q, rows: a.s.rows.map(r => r.status), end: a.s.end }; ev0.b = { status: b.status, closedBy: b.s.closedBy, quote: b.q.total };
    return { pass: a.status === 'Active' && a.s.prepaid && !a.s.settled && a.s.netOutstanding === 0 && a.q.total === 100 && a.s.rows.every(r => r.status === 'Paid in advance') && b.status === 'Settled' && b.s.closedBy === 'Contract term completed' && b.q.total === 0,
      actual: '(a) ' + st(a) + ', net ' + a.s.netOutstanding + ', rentals ' + a.s.rows.map(r => r.status).join(' / ') + ', quotation if terminated ' + a.q.total + ', end ' + a.s.end + ' | (b) ' + st(b) + ', quotation ' + b.q.total };
  });
  await test(4, 'Authorised waiver of termination charges', 'Prepaid operating lease from (3a) style (Rs 2,000 rentals paid, fee Rs 100): waiver of Rs 100 by Executive Management; by the Finance Manager without a reason; of Rs 150; then Rs 100 by the Finance Manager with a documented reason', 'First three refused (no authority, no reason, above the quotation). Authorised waiver terminates the agreement: Settled — authorised waiver; cash Rs 2,000 = rentals; Rs 100 termination charges shown as waived; authoriser and reason recorded', async ev0 => {
    const A = await agr({}); await pay(A, 2000, 'Instalment');
    const r = { noAuthority: await refuse(exec('POST', '/api/financing/' + A + '/payments', Object.assign({ date: today, amount: 100, kind: 'Waiver', ref: 'LT-2026-117' }, WHY))), noReason: await refuse(fin('POST', '/api/financing/' + A + '/payments', { date: today, amount: 100, kind: 'Waiver', ref: 'LT-2026-117', reason: 'ok' })), tooHigh: await refuse(pay(A, 150, 'Waiver', today, WHY)) };
    await pay(A, 100, 'Waiver', today, WHY); const a = await pos(A), wp = (await fin('GET', '/api/financing/' + A)).payments.find(p => p.kind === 'Waiver');
    ev0.refusals = r; ev0.after = { status: a.status, closedBy: a.s.closedBy, rc: a.s.reconciliation, waiver: wp };
    return { pass: !r.noAuthority.ok && !r.noReason.ok && !r.tooHigh.ok && a.status === 'Settled' && /waiver/i.test(a.s.closedBy) && a.s.reconciliation.waivedCharges === 100 && a.s.reconciliation.cashPaid === 2000 && a.s.reconciliation.difference === 0 && wp.authorised_by && wp.note,
      actual: 'no authority: ' + (r.noAuthority.ok ? 'ACCEPTED' : r.noAuthority.code) + '; no reason: ' + (r.noReason.ok ? 'ACCEPTED' : r.noReason.code) + '; Rs 150: ' + (r.tooHigh.ok ? 'ACCEPTED' : r.tooHigh.code) + ' | authorised waiver → ' + st(a) + '; ' + rcs(a.s) + '; authorised by ' + wp.authorised_by };
  });
  await test(5, 'Future-dated settlement payments', 'Reporting date ' + today + '; operating lease with Rs 2,000 outstanding (no fee); settlement payment of Rs 2,000 dated 1 January 2027', 'Refused as an actual payment (FUTURE_DATED_PAYMENT); master status stays Active; position, quotation and status unchanged and consistent', async ev0 => {
    const A = await agr({ early_fee_pct: 0 }); const before = await pos(A); const r = await refuse(pay(A, 2000, 'Settlement', '2027-01-01')); const after = await pos(A);
    ev0.refused = r; ev0.before = { status: before.status, net: before.s.netOutstanding, quote: before.q.total }; ev0.after = { status: after.status, net: after.s.netOutstanding, quote: after.q.total, today: after.today };
    return { pass: !r.ok && r.code === 'FUTURE_DATED_PAYMENT' && after.status === 'Active' && !after.s.settled && after.s.netOutstanding === 2000 && after.q.total === 2000 && after.today.status === 'Active', actual: 'payment dated 2027-01-01: ' + (r.ok ? 'ACCEPTED' : r.code + ' — ' + r.msg) + ' | status ' + before.status + ' → ' + after.status + ', net ' + after.s.netOutstanding + ', quotation ' + after.q.total };
  });
  await test(6, 'Recording intervening payments before a future settlement', '(a) Active lease (no fee) with a settlement planned for later: a rental payment of Rs 1,000 recorded today. (b) Lease 3 × Rs 1,000 (first rental due ' + addM(-1) + ') settled by Rs 3,000 on ' + dAgo(3) + '; afterwards Finance records a rental payment of Rs 1,000 made on ' + dAgo(20) + ' (before the settlement)', '(a) accepted; Active, Rs 1,000 outstanding, quotation Rs 1,000. (b) The settled agreement still accepts the backdated payment (Record payment stays available); recalculated in date order: the settlement now exceeds its quotation by Rs 1,000, shown as unapplied credit; Settled; difference 0', async ev0 => {
    const A = await agr({ early_fee_pct: 0 }); await pay(A, 1000, 'Instalment'); const a = await pos(A);
    const B = await agr({ early_fee_pct: 0, n: 3, start_date: addM(-2), first_due: addM(-1) }); await pay(B, 3000, 'Settlement', dAgo(3)); const b0 = await pos(B);
    const r = await refuse(pay(B, 1000, 'Instalment', dAgo(20))); const b = await pos(B), credit = (await notes()).some(t => t.includes('Unapplied credit'));
    ev0.a = { status: a.status, net: a.s.netOutstanding, quote: a.q.total }; ev0.b = { before: { status: b0.status, credit: b0.s.unappliedCredit }, payment: r.ok, after: { status: b.status, credit: b.s.unappliedCredit, rc: b.s.reconciliation } };
    return { pass: a.status === 'Active' && a.s.netOutstanding === 1000 && a.q.total === 1000 && b0.status === 'Settled' && r.ok && b.status === 'Settled' && b.s.unappliedCredit === 1000 && b.s.reconciliation.difference === 0 && credit,
      actual: '(a) ' + st(a) + ', net ' + a.s.netOutstanding + ', quotation ' + a.q.total + ' | (b) before: ' + b0.status + ', credit ' + b0.s.unappliedCredit + '; backdated payment ' + (r.ok ? 'accepted' : 'REFUSED ' + r.code) + '; after: ' + st(b) + ', credit ' + b.s.unappliedCredit + '; ' + rcs(b.s) + '; credit notification ' + credit };
  });
  await test(7, 'Consistency between the master agreement status and the as-at financial position', 'Every agreement in the database (seeded and created by these tests); plus a lease settled today viewed as at yesterday and as at today', 'For every agreement: master status = settled/not settled as at today; Settled ⇔ quotation 0 and nothing outstanding; Active ⇒ something outstanding or fully prepaid. A past reporting date can show the earlier position while the master status shows the position today', async ev0 => {
    const list = await fin('GET', '/api/financing'), bad = [];
    for (const x of list) { const d = await fin('GET', '/api/financing/' + x.id), s = d.schedule, q = d.settlement; const expect = s.settled ? 'Settled' : 'Active';
      if (x.status !== expect || d.today.status !== expect || (s.settled && (q.total !== 0 || s.netOutstanding !== 0)) || (!s.settled && !s.prepaid && !(s.netOutstanding > 0 || q.total > 0))) bad.push({ id: x.id, master: x.status, settled: s.settled, prepaid: s.prepaid, net: s.netOutstanding, quote: q.total }); }
    const T = await agr({ early_fee_pct: 0 }); await pay(T, 2000, 'Settlement'); const y = await pos(T, dAgo(1)), t = await pos(T);
    ev0.checked = list.length; ev0.inconsistent = bad; ev0.example = { asAtYesterday: { settled: y.s.settled, net: y.s.netOutstanding, quote: y.q.total }, asAtToday: { settled: t.s.settled, quote: t.q.total }, master: t.status };
    return { pass: list.length >= 10 && !bad.length && !y.s.settled && y.s.netOutstanding === 2000 && t.s.settled && t.status === 'Settled', actual: list.length + ' agreements checked, ' + bad.length + ' inconsistent | lease settled today: as at ' + dAgo(1) + ' not settled, net ' + y.s.netOutstanding + '; as at today settled; master status ' + t.status };
  });

  results.sort((a, b) => a.ref.localeCompare(b.ref));
  const pass = results.filter(r => r.status === 'Pass').length, cell = s => String(s == null ? '' : s).replace(/\|/g, '/').replace(/\n/g, ' ');
  fs.writeFileSync(path.join(__dirname, 'REGRESSION_V6_ENGINE.md'), ['| Ref | Scenario | Input | Expected | Actual | Evidence | Result |', '|---|---|---|---|---|---|---|'].concat(results.map(r => '| ' + [r.ref, r.scenario, r.input, r.expected, r.actual, r.evidence, r.status].map(cell).join(' | ') + ' |')).join('\n') + '\n');
  console.log('\n' + pass + '/' + results.length + ' passed');
  srv.close(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });

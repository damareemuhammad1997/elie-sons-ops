'use strict';
/* Version 3 regression tests — section 13 of the second-round testing comments (scenarios 1–11 and 15).
   Runs the real engine on a fresh sample database through the same API used by the ERP and the mobile app.
   Operations are simulated with original event times in the recent past (as a phone sending its records would),
   so each run has realistic durations. Scenarios 12–14 (browser runtime) are in tests/browser_v3.py.
   Usage: node --no-warnings tests/regression_v3.js   → tests/REGRESSION_V3.md + tests/evidence/V3-*.json */
process.env.LOGIN_RATE_LIMIT = '1000';
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-v3-'));
const EVID = path.join(__dirname, 'evidence'); fs.mkdirSync(EVID, { recursive: true });
const PW = 'ElieSons2026', TZ = 4 * 3600e3, MIN = 60e3, HR = 3600e3;
const iso = ms => new Date(ms + TZ).toISOString().slice(0, 16), hm = ms => new Date(ms + TZ).toISOString().slice(11, 16), ymd = ms => new Date(ms + TZ).toISOString().slice(0, 10);
let BASE, REF; const results = [];
function client(token) { return async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: b === undefined ? undefined : JSON.stringify(b) }); const j = (r.headers.get('content-type') || '').includes('json') ? await r.json() : {}; if (!r.ok) { const e = new Error(j.error || r.status); e.status = r.status; e.code = j.code; e.details = j.details; throw e; } return j; }; }
const anon = client(null), erp = {}, mob = {};
const E = async u => erp[u] || (erp[u] = client((await anon('POST', '/api/auth/login', { username: u, password: PW, kind: 'erp' })).token));
const M = async u => { if (!mob[u]) { const r = await anon('POST', '/api/auth/login', { username: u, password: PW, kind: 'mobile', deviceLabel: 'V3 phone ' + u }); mob[u] = { api: client(r.token), dev: r.deviceId, emp: r.user.employee.id }; } return mob[u]; };
const eid = () => 'v3' + crypto.randomBytes(12).toString('hex');
const ev = async (m, type, run, payload, t, id) => (await m.api('POST', '/api/mobile/events', { events: [{ id: id || eid(), type, run_id: run || null, emp_id: m.emp, device_id: m.dev, original_at: t, payload: payload || {} }] })).results[0];
const refuse = async p => { try { return { ok: true, r: await p }; } catch (e) { return { ok: false, status: e.status, code: e.code, msg: e.message }; } };
const ALL_OK = l => Object.fromEntries(l.map(i => [i, 'Satisfactory']));
const leg = (f, t, o) => Object.assign({ from_loc: f, to_loc: t, wait_min: 10 }, o || {});
const run = (start, v, staff, legs, o) => Object.assign({ role: 'Run', required_categories: [], required_staff: staff.length, passengers: 0, prep_min: 10, clean_min: 10, planned_start: iso(start), vehicle_id: v, staff: staff.map((e, i) => ({ emp_id: e, role: i ? 'Funeral assistant' : 'Driver' })), legs }, o || {});
const op = (runs, o) => { o = o || {}; return { assign: o.assign !== false, case: o.caseId ? { id: o.caseId } : { branch_id: 'B1', deceased: o.name || 'V3 test (synthetic)', service_type: 'Burial', contract_no: o.contract || null }, missions: [{ kind: 'Funeral', name: o.mission || 'V3 mission', priority: 'Normal', runs }] }; };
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
  try { const r = await fn(evidence); actual = r.actual; pass = r.pass; } catch (e) { actual = 'ERROR: ' + e.message + (e.code ? ' [' + e.code + ']' : ''); evidence.error = { message: e.message, code: e.code, stack: e.stack }; if (process.env.V3_DEBUG) console.error(e); }
  const file = 'V3-' + String(ref).padStart(2, '0') + '.json'; fs.writeFileSync(path.join(EVID, file), JSON.stringify(evidence, null, 1));
  results.push({ ref: 'V3-' + String(ref).padStart(2, '0'), scenario, input, expected, actual, evidence: 'tests/evidence/' + file, status: pass ? 'Pass' : 'FAIL' });
  console.log((pass ? '✓' : '✗') + ' V3-' + String(ref).padStart(2, '0') + ' ' + scenario + (pass ? '' : ' → ' + actual));
}

(async () => {
  const srv = require('../server/server').start({ dataDir: DATA, port: 0, quiet: true, scheduler: false });
  await new Promise(r => srv.listening ? r() : srv.once('listening', r)); BASE = 'http://127.0.0.1:' + srv.address().port;
  const disp = await E('dispatcher'), ops = await E('ops'), admin = await E('admin'), fin = await E('finance'), fleet = await E('fleet'), hr = await E('hr');
  const C = require('../server/engine/costing'), F = require('../server/engine/fleet');
  REF = await disp('GET', '/api/ref');
  const up = await disp('GET', '/api/runs?from=' + ymd(Date.now()) + '&to=' + ymd(Date.now() + 7 * 864e5));
  for (const x of up.filter(x => ['Planned', 'Assigned', 'Awaiting Acknowledgement', 'Confirmed', 'Dispatched'].includes(x.status))) await disp('POST', '/api/runs/' + x.id + '/transition', { to: 'Cancelled', reason: 'V3 clean slate' });
  const now = Date.now(), day = 864e5, at = (dOff, h, m) => { const d = ymd(now + dOff * day); return Date.parse(d + 'T' + String(h).padStart(2, '0') + ':' + String(m || 0).padStart(2, '0') + ':00Z') - TZ; };

  /* 15 first: two-day operation on the two previous days */
  await test(15, 'Complete two-day funeral operation with multiple vehicles and employees', 'Contract CT-80455 · day 1 (2 days ago 14:00) hospital collection FL-002 E01+E05 · day 2 (yesterday) cortège: hearse FL-001 E01+E05, support van FL-004 E06, family coach FL-007 E02', 'All 4 runs completed through the phones, costed, approved; missions and case closed; case cost status "Final"/"All costs approved"; collection mission stays open until all its runs are done', async ev0 => {
    const d1 = at(-2, 14), d2h = at(-1, 13), d2v = at(-1, 13, 15), d2f = at(-1, 13, 30);
    const res = await disp('POST', '/api/operations', { assign: true, case: { branch_id: 'B1', deceased: 'Henri Moutou (synthetic)', contract_no: 'CT-80455', service_type: 'Burial', funeral_at: iso(at(-1, 15)) }, missions: [
      { kind: 'Collection', name: 'Hospital collection', runs: [run(d1, 'FL-002', ['E01', 'E05'], custodyLegs(), { role: 'Collection' })] },
      { kind: 'Funeral', name: 'Funeral cortège', runs: [run(d2h, 'FL-001', ['E01', 'E05'], [leg('BASE-PL', 'FH-RH', { wait_min: 20 }), leg('FH-RH', 'CH-STT', { wait_min: 45 }), leg('CH-STT', 'CEM-BIG', { wait_min: 30 }), leg('CEM-BIG', 'BASE-PL')], { role: 'Hearse' }), run(d2v, 'FL-004', ['E06'], [leg('BASE-PL', 'CH-STT', { wait_min: 60 }), leg('CH-STT', 'CEM-BIG', { wait_min: 30 }), leg('CEM-BIG', 'BASE-PL')], { role: 'Support van' }), run(d2f, 'FL-007', ['E02'], [leg('BASE-PL', 'CH-STT', { wait_min: 60 }), leg('CH-STT', 'BASE-PL')], { role: 'Family transport' })] }] });
    const cs = await ops('GET', '/api/cases/' + res.caseId), [m1, m2] = cs.missions; ev0.created = res;
    await drive(m1.runs[0].id, ['jeanmarc', 'fabrice']);
    await drive(m2.runs[0].id, ['jeanmarc', 'fabrice']); await drive(m2.runs[1].id, ['nadeem']);
    const mid = (await ops('GET', '/api/cases/' + res.caseId)).missions[1].status;
    await drive(m2.runs[2].id, ['ravi']);
    const notes = 'V3 review: simulated timetable';
    for (const x of [m1.runs[0], ...m2.runs]) await admin('POST', '/api/runs/' + x.id + '/approve', { note: notes });
    for (const m of [m1, m2]) await admin('POST', '/api/missions/' + m.id + '/close', { note: 'V3' });
    const after = await ops('GET', '/api/cases/' + res.caseId); ev0.case = { status: after.case.status, missions: after.missions.map(m => ({ id: m.id, status: m.status, runs: m.runs.map(r => ({ id: r.id, status: r.status, cost: r.cost.total, km: r.cost.km, version: r.cost.version })) })), costs: after.costs.buckets, completion: after.costs.completion };
    const ok = after.case.status === 'Closed' && after.missions.every(m => m.status === 'Closed') && after.costs.completion.allCostsApproved && mid !== 'Completed' && mid !== 'Closed';
    return { pass: ok, actual: 'Case ' + after.case.status + '; missions ' + after.missions.map(m => m.status).join('/') + '; cortège mission after 2 of 3 runs: ' + mid + '; approved cost Rs ' + after.costs.buckets['Approved actual'] + ' over ' + after.costs.km + ' km; cost status "' + after.costs.completion.label + '"' };
  });

  /* runs for 2,3,4,6,7: three vehicles, today, 4 hours ago */
  const T3 = Math.floor((now - 4 * HR) / 300e3) * 300e3;
  const three = await disp('POST', '/api/operations', op([run(T3, 'FL-002', ['E01', 'E05'], custodyLegs(), { role: 'Collection' }), run(T3 + 10 * MIN, 'FL-004', ['E06'], [leg('BASE-PL', 'CH-STT', { wait_min: 30 }), leg('CH-STT', 'BASE-PL')], { role: 'Support van' }), run(T3 + 20 * MIN, 'FL-007', ['E02'], [leg('BASE-PL', 'CH-SL', { wait_min: 30 }), leg('CH-SL', 'BASE-PL')], { role: 'Family' })], { name: 'V3 three-vehicle (synthetic)' }));
  const [RA, RB, RCx] = three.runs; const mission = (await disp('GET', '/api/runs/' + RA)).mission_id, caseId = three.caseId;
  let driveA;
  await test(4, 'Unpaid breaks are deducted from both payroll hours and operational labour costing', 'Run ' + RA + ': E05 takes a recorded unpaid break of 10 min during the run; E01 none', 'E05: run labour minutes = activity minutes − 10-min break (break reported, not costed); timesheet also excludes it; run labour ≤ paid attendance', async ev0 => {
    driveA = await drive(RA, ['jeanmarc', 'fabrice'], { breaks: [{ who: 1, at: 20, min: 10 }] });
    const x = await admin('GET', '/api/runs/' + RA), l5 = x.cost.labour.find(l => l.emp === 'E05'); l5.minutes = l5.hours * 60; const act5 = Object.values(l5.activities || {}).reduce((s, v) => s + v, 0);
    const ts = (await hr('GET', '/api/timesheets?emp=E05&from=' + ymd(T3) + '&to=' + ymd(T3)))[0].days[0]; ev0.labour = x.cost.labour; ev0.timesheet = { paidMin: ts.paidMin, breaksMin: ts.breaksMin, flags: ts.flags };
    const ok = l5.unpaidBreakMin >= 9.9 && Math.abs(l5.minutes + l5.unpaidBreakMin - act5) < 1.5 && l5.minutes <= ts.paidMin + 0.5 && ts.breaksMin >= 10 && !(l5.missingAttendanceMin > 0);
    return { pass: ok, actual: 'E05 activity ' + Math.round(act5) + ' min → costed ' + Math.round(l5.minutes) + ' min, unpaid break ' + Math.round(l5.unpaidBreakMin) + ' min not costed; timesheet paid ' + Math.round(ts.paidMin) + ' min, breaks ' + ts.breaksMin + ' min' };
  });
  await drive(RB, ['nadeem']); await drive(RCx, ['ravi']);

  await test(2, 'A dispatcher cannot approve a run without proper authority', 'Completed run ' + RA + ': dispatcher tries general status change to Approved and the approval function', 'Both refused; approval by an authorised approver creates an approved cost version', async ev0 => {
    const a = await refuse(disp('POST', '/api/runs/' + RA + '/transition', { to: 'Approved' })), b = await refuse(disp('POST', '/api/runs/' + RA + '/approve', { note: 'x' }));
    const before = await disp('GET', '/api/runs/' + RA); ev0.transition = a; ev0.approve = b;
    return { pass: !a.ok && !b.ok && before.status === 'Completed' && !before.versions.some(v => v.scope === 'run'), actual: 'transition: ' + (a.ok ? 'ACCEPTED' : a.code) + '; approve: ' + (b.ok ? 'ACCEPTED' : b.status + ' ' + b.code) + '; run still ' + before.status + ', no approved version' };
  });

  const up1 = async seed => (await ops('POST', '/api/files', { name: 'r.png', mime: 'image/png', data: Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), crypto.createHash('sha256').update(seed).digest()]).toString('base64') })).id;
  const expense = async (inv, extra) => ops('POST', '/api/expenses', Object.assign({ at: iso(T3 + 30 * MIN), category: 'Flowers & supplies', supplier: 'V3 Florist', invoice_no: inv, gross: 1000, vat_basis: 'No VAT (receipt without VAT)', pay_method: 'Company card', fileId: await up1(inv) }, extra));
  await test(3, 'One Rs 1,000 expense shared between three vehicles produces a total expense of exactly Rs 1,000', 'Three Rs 1,000 expenses on mission ' + mission + ' (3 runs): (a) mission as a whole, (b) shared by mileage, (c) 50/30/20 %', 'Each expense counted once: (a) not on any vehicle, Rs 1,000 at mission level; (b) and (c) shares on the three runs add up to exactly Rs 1,000', async ev0 => {
    const before = (await ops('GET', '/api/costing/case/' + caseId)), runSum = async () => { let t = 0; for (const id of three.runs) t += (await ops('GET', '/api/runs/' + id)).cost.expenses.total; return Math.round(t * 100) / 100; };
    const a = await expense('V3-A', { alloc_basis: 'mission', mission_id: mission }), b = await expense('V3-B', { alloc_basis: 'km', mission_id: mission }), c = await expense('V3-C', { alloc_basis: 'percent', mission_id: mission, alloc: [{ run_id: RA, pct: 50 }, { run_id: RB, pct: 30 }, { run_id: RCx, pct: 20 }] });
    for (const x of [a, b, c]) await fin('POST', '/api/expenses/' + x.id + '/decision', { decision: 'approve' });
    const bad = await refuse(expense('V3-D', { alloc_basis: 'percent', mission_id: mission, alloc: [{ run_id: RA, pct: 50 }, { run_id: RB, pct: 30 }] }));
    const perRun = []; for (const id of three.runs) { const x = await ops('GET', '/api/runs/' + id); perRun.push({ run: id, lines: x.cost.expenses.direct.map(l => ({ id: l.id, net: l.net, share: l.share, basis: l.basis })) }); }
    const sumOf = id => Math.round(perRun.reduce((t, r) => t + r.lines.filter(l => l.id === id).reduce((q, l) => q + l.net, 0), 0) * 100) / 100;
    const after = await ops('GET', '/api/costing/case/' + caseId), missionLevel = after.otherExpenses.filter(x => x.id === a.id).reduce((t, x) => t + x.net, 0);
    ev0.perRun = perRun; ev0.caseOther = after.otherExpenses; ev0.invalidPercent = bad;
    const ok = sumOf(a.id) === 0 && missionLevel === 1000 && sumOf(b.id) === 1000 && sumOf(c.id) === 1000 && !bad.ok && Math.abs(after.expectedTotal - before.expectedTotal - 3000) < 0.05;
    return { pass: ok, actual: '(a) on vehicles Rs ' + sumOf(a.id) + ', mission level Rs ' + missionLevel + '; (b) by mileage ' + perRun.map(r => (r.lines.find(l => l.id === b.id) || {}).net).join(' + ') + ' = Rs ' + sumOf(b.id) + '; (c) ' + perRun.map(r => (r.lines.find(l => l.id === c.id) || {}).net).join(' + ') + ' = Rs ' + sumOf(c.id) + '; case total rose by Rs ' + Math.round((after.expectedTotal - before.expectedTotal) * 100) / 100 + '; percentages ≠ 100%: ' + (bad.ok ? 'ACCEPTED' : bad.code) };
  });

  await test(6, 'Pending expenses are excluded from approved actual costs', 'Rs 500 expense on run ' + RB + ' left pending; run approved; Finance then approves the expense', 'Approved version excludes the Rs 500 (listed as excluded); after Finance approval an adjustment of Rs 500 is shown and a re-approval creates version 2 including it', async ev0 => {
    const x = await ops('POST', '/api/expenses', { at: iso(T3 + 40 * MIN), category: 'Tolls & parking', supplier: 'V3 Parking', invoice_no: 'V3-P', gross: 500, vat_basis: 'No VAT (receipt without VAT)', pay_method: 'Company card', run_id: RB, fileId: await up1('p500') });
    const prov = (await ops('GET', '/api/runs/' + RB)).cost; const ap = await admin('POST', '/api/runs/' + RB + '/approve', { note: 'V3' }); const v1 = (await ops('GET', '/api/runs/' + RB)).cost;
    await fin('POST', '/api/expenses/' + x.id + '/decision', { decision: 'approve' }); const adj = (await ops('GET', '/api/runs/' + RB)).cost;
    await fin('POST', '/api/costing/runs/' + RB + '/reapprove', { reason: 'V3: Finance approved parking expense' }); const v2 = (await ops('GET', '/api/runs/' + RB)).cost;
    ev0.provisional = { total: prov.total, expenses: prov.expenses }; ev0.v1 = { version: v1.version, total: v1.total, expenses: v1.expenses, excluded: v1.excludedPendingExpenses }; ev0.adjustment = adj.adjustment; ev0.v2 = { version: v2.version, total: v2.total };
    const ok = Math.abs(prov.total - v1.total - 500) < 0.05 && v1.excludedPendingExpenses.some(e => e.id === x.id) && adj.adjustment && adj.adjustment.difference === 500 && v2.version === 2 && Math.abs(v2.total - v1.total - 500) < 0.05;
    return { pass: ok, actual: 'provisional Rs ' + prov.total + ' (incl. pending 500); approved v1 Rs ' + v1.total + ' (500 excluded); after Finance approval: adjustment Rs ' + (adj.adjustment && adj.adjustment.difference) + '; re-approved v' + v2.version + ' Rs ' + v2.total };
  });

  await test(7, 'GPS records captured offline are preserved when the vehicle run is completed before synchronisation', 'Run ' + RA + ' completed; the phone then uploads 6 points recorded during the run, re-sends them, plus 1 point after completion and 1 from another phone', 'Points inside the run interval accepted after completion; re-sending adds nothing (idempotent); point after completion and other phone refused; GPS distance recomputed', async ev0 => {
    const m = await M('jeanmarc'), x0 = await disp('GET', '/api/runs/' + RA), s = x0.actual_start, e = x0.actual_end;
    const pts = [0, 1, 2, 3, 4, 5].map(i => ({ lat: -20.16 - i * 0.01, lng: 57.50 - i * 0.005, acc: 10, at: s + (i + 1) * Math.floor((e - s) / 8) }));
    const a = await m.api('POST', '/api/mobile/gps', { run_id: RA, points: pts.concat([{ lat: -20.3, lng: 57.4, acc: 10, at: e + 30 * MIN }]) });
    const b = await m.api('POST', '/api/mobile/gps', { run_id: RA, points: pts });
    const other = await anon('POST', '/api/auth/login', { username: 'jeanmarc', password: PW, kind: 'mobile', deviceLabel: 'V3 second phone' }), c = await refuse(client(other.token)('POST', '/api/mobile/gps', { run_id: RA, points: pts }));
    const x = await disp('GET', '/api/runs/' + RA); ev0.first = a; ev0.resend = b; ev0.otherPhone = c; ev0.gpsPoints = x.gpsPoints;
    return { pass: a.accepted === 6 && a.outsideInterval === 1 && b.accepted === 0 && b.duplicates === 6 && !c.ok && x.gpsPoints.n === 6 && x.gps_km > 0, actual: 'after completion: accepted ' + a.accepted + ', outside interval ' + a.outsideInterval + '; re-send: accepted ' + b.accepted + ', duplicates ' + b.duplicates + '; other phone: ' + (c.ok ? 'ACCEPTED' : c.code) + '; stored points ' + x.gpsPoints.n + ', GPS km ' + x.gps_km };
  });

  await test(10, 'A funeral case containing future outstanding runs is not marked fully costed', 'Case with a completed and approved collection run plus three funeral runs planned in 3 days', 'Cost status "Operations outstanding — costs not complete"; not marked fully costed; outstanding runs listed', async ev0 => {
    const T = at(-1, 17), d3 = at(3, 11);
    const r = await disp('POST', '/api/operations', { assign: true, case: { branch_id: 'B1', deceased: 'V3-10 (synthetic)', service_type: 'Burial' }, missions: [{ kind: 'Collection', name: 'Collection', runs: [run(T, 'FL-009', ['E10'], [leg('BASE-PL', 'H-SSR'), leg('H-SSR', 'BASE-PL')])] }, { kind: 'Funeral', name: 'Cortège', runs: [run(d3, 'FL-001', ['E01'], [leg('BASE-PL', 'CH-SL'), leg('CH-SL', 'BASE-PL')]), run(d3, 'FL-004', ['E06'], [leg('BASE-PL', 'CH-SL'), leg('CH-SL', 'BASE-PL')]), run(d3, 'FL-007', ['E02'], [leg('BASE-PL', 'CH-SL'), leg('CH-SL', 'BASE-PL')])] }] });
    const coll = r.runs[0]; await drive(coll, ['yannick'], { stayClocked: false }); await admin('POST', '/api/runs/' + coll + '/approve', { note: 'V3' });
    const k = await ops('GET', '/api/costing/case/' + r.caseId); ev0.completion = k.completion; ev0.buckets = k.buckets;
    return { pass: !k.actualComplete && !k.completion.allCostsApproved && k.completion.outstandingRuns.length === 3 && /outstanding/i.test(k.completion.label), actual: 'cost status "' + k.completion.label + '"; actual-to-date complete: ' + k.completion.actualToDateComplete + '; fully costed: ' + k.actualComplete + '; outstanding runs ' + k.completion.outstandingRuns.length + ' (Rs ' + k.completion.outstandingPlannedCommitted + ' planned/committed)' };
  });

  await test(8, 'Historical fuel consumption excludes subsequent transactions', 'Cost of run ' + RA + ' (FL-002) computed; then two approved full-tank fuel receipts dated today (after the run) implying 40 L/100 km; recomputed', 'The run’s fuel consumption and energy cost are unchanged; only fuel records up to the run date are used', async ev0 => {
    const before = C.computeRun(RA).energy, base = await odoNow('FL-002'), t1 = Date.now() - 20 * MIN, t2 = Date.now() - 10 * MIN, mk = async (odo, t, l, n) => { const x = await fleet('POST', '/api/fuel', { vehicle_id: 'FL-002', at: iso(t), supplier: 'V3 station', fuel_type: 'Diesel', litres: l, amount: l * 60, vat: Math.round(l * 60 * 0.13), odo, full_tank: true, pay_method: 'Fuel card', receipt_ref: n, fileId: await up1(n) }); await fin('POST', '/api/fuel/' + x.id + '/decision', { decision: 'Approved', notDuplicateConfirmed: true }); };
    await mk(base + 10, t1, 30, 'V3F1'); await mk(base + 260, t2, 100, 'V3F2');
    const after = C.computeRun(RA).energy, eff = F.fuelEfficiency('FL-002', 0, Date.now()); ev0.before = before; ev0.after = after; ev0.efficiencyIncludingNewRecords = eff;
    return { pass: before.l100 === after.l100 && before.cost === after.cost, actual: 'run consumption ' + before.l100 + ' → ' + after.l100 + ' L/100 km, energy Rs ' + before.cost + ' → ' + after.cost + ' (current-period efficiency including the new receipts would be ' + (eff ? eff.l100 : '—') + ')' };
  });

  await test(9, 'Historical financing reports exclude future payments', 'FA-1: (a) payment dated 31 Dec 2027 (refused since Version 5: only payments actually made can be recorded); (b) payment of Rs 200,000 made today; schedule viewed as at a reporting date one month ago', 'Future-dated payment refused. The position as at the earlier reporting date is identical before and after today\'s payment; the payment is listed but marked "after reporting date — not counted"', async ev0 => {
    const asOf = ymd(Date.now() - 31 * 864e5), b = await fin('GET', '/api/financing/FA-1?date=' + asOf);
    const fut = await refuse(fin('POST', '/api/financing/FA-1/payments', { date: '2027-12-31', amount: 200000, kind: 'Instalment', ref: 'V3-FUTURE' }));
    await fin('POST', '/api/financing/FA-1/payments', { date: ymd(Date.now()), amount: 200000, kind: 'Instalment', ref: 'V3-TODAY' });
    const a = await fin('GET', '/api/financing/FA-1?date=' + asOf), now2 = await fin('GET', '/api/financing/FA-1');
    ev0.future = fut; ev0.before = { outstanding: b.schedule.outstandingAmount, paid: b.schedule.rows.filter(r => r.status === 'Paid').length, settlement: b.settlement }; ev0.after = { outstanding: a.schedule.outstandingAmount, paid: a.schedule.rows.filter(r => r.status === 'Paid').length, settlement: a.settlement }; ev0.today = { paid: now2.schedule.rows.filter(r => /Paid/.test(r.status)).length };
    return { pass: !fut.ok && fut.code === 'FUTURE_DATED_PAYMENT' && ev0.before.outstanding === ev0.after.outstanding && ev0.before.paid === ev0.after.paid && ev0.before.settlement.total === ev0.after.settlement.total && a.payments.some(p => p.afterReportingDate), actual: 'payment dated 31 Dec 2027: ' + (fut.ok ? 'ACCEPTED' : fut.code) + '; as at ' + asOf + ': paid instalments ' + ev0.before.paid + ' → ' + ev0.after.paid + ', outstanding Rs ' + ev0.before.outstanding + ' → ' + ev0.after.outstanding + ', settlement Rs ' + ev0.before.settlement.total + ' → ' + ev0.after.settlement.total + '; as at today instalments paid ' + ev0.today.paid };
  });

  await test(5, 'A delayed funeral can be completed even when it affects subsequent bookings', 'Run X on FL-001 planned to end about 1 h ago; run Y on FL-001 planned 5 min from now; X actually completes now (late)', 'X completion recorded; Y reported as affected (delays list + dispatcher notification); Y can then be moved to another vehicle', async ev0 => {
    const TX = Math.floor((now - 4 * HR) / 300e3) * 300e3, x = await disp('POST', '/api/operations', op([run(TX, 'FL-001', ['E10'], [leg('BASE-PL', 'CH-SL', { wait_min: 15 }), leg('CH-SL', 'BASE-PL')])], { name: 'V3-05 delayed' }));
    const y = await disp('POST', '/api/operations', op([run(Math.ceil((Date.now() + 5 * MIN) / 60e3) * 60e3, 'FL-001', ['E02'], [leg('BASE-PL', 'H-VIC'), leg('H-VIC', 'BASE-PL')])], { name: 'V3-05 next' })), X = x.runs[0], Y = y.runs[0];
    const dr = await drive(X, ['yannick'], { delayToNow: true, stayClocked: true }); const xr = await disp('GET', '/api/runs/' + X);
    const dl = await disp('GET', '/api/delays'), aff = dl.conflicts.filter(c => c.src === X && c.ref_id === Y), notes = await disp('GET', '/api/notifications'), note = notes.find(n => /Delay affects/.test(n.title) && n.title.includes(X));
    const yel = await disp('GET', '/api/runs/' + Y); const mv = await refuse(disp('POST', '/api/runs/' + Y + '/reschedule', { start: iso(yel.planned_start), vehicleId: 'FL-002', reason: 'V3: FL-001 delayed on previous funeral' }));
    const dl2 = await disp('GET', '/api/delays'); ev0.x = { status: xr.status, plannedEnd: iso(xr.planned_end), actualEnd: iso(xr.actual_end) }; ev0.affected = aff; ev0.notification = note; ev0.yEligibility = yel.eligibility; ev0.reassign = mv; ev0.after = dl2.conflicts.filter(c => c.ref_id === Y);
    return { pass: xr.status === 'Completed' && aff.length > 0 && !!note && mv.ok && !ev0.after.length, actual: 'X ' + xr.status + ' (planned end ' + hm(xr.planned_end) + ', actual ' + hm(xr.actual_end) + '); affected bookings: ' + aff.map(a => a.ref_id + ' ' + a.kind + ' ' + a.overlapMin + ' min').join(', ') + '; dispatcher notified: ' + !!note + '; Y moved to FL-002: ' + (mv.ok ? 'yes' : mv.msg) + '; remaining conflicts for Y: ' + ev0.after.length };
  });

  /* 1: unavailable vehicle */
  await test(1, 'Unavailable vehicle cannot be started through any application function', 'Run on FL-004 dispatched, then FL-004 set Unavailable; try (a) driver start on phone, (b) general status change to In Progress, (c) ERP "record progress: start"', 'All three refused; run stays Dispatched', async ev0 => {
    const r = await disp('POST', '/api/operations', op([run(Math.floor((Date.now() + 40 * MIN) / 300e3) * 300e3, 'FL-004', ['E06'], [leg('BASE-PL', 'CH-SL'), leg('CH-SL', 'BASE-PL')])])), id = r.runs[0], m = await M('nadeem');
    const h = await m.api('GET', '/api/mobile/home'); if (!h.attendance) await ev(m, 'clock_in', null, {}, Date.now() - MIN); await ev(m, 'ack', id, {}, Date.now() - MIN);
    await disp('POST', '/api/runs/' + id + '/transition', { to: 'Dispatched' }); await ev(m, 'readiness', id, { items: ALL_OK(REF.inspection.pretrip), batteryPct: 90 }, Date.now()); await ev(m, 'odometer', id, { point: 'start', km: await odoNow('FL-004') }, Date.now());
    await fleet('PATCH', '/api/vehicles/FL-004', { status: 'Unavailable', status_reason: 'V3: gearbox fault', reason: 'V3 test' });
    const a = await ev(m, 'start', id, {}, Date.now()), b = await refuse(disp('POST', '/api/runs/' + id + '/transition', { to: 'In Progress' })), c = await refuse(disp('POST', '/api/runs/' + id + '/action', { type: 'start', reason: 'V3 phone broken', at: iso(Date.now()) }));
    const x = await disp('GET', '/api/runs/' + id); ev0.phone = a; ev0.transition = b; ev0.erpAction = c;
    await fleet('PATCH', '/api/vehicles/FL-004', { status: 'Active', reason: 'V3 restore' }); await disp('POST', '/api/runs/' + id + '/transition', { to: 'Cancelled', reason: 'V3 tidy' }); await ev(m, 'clock_out', null, {}, Date.now());
    return { pass: a.status !== 'Processed' && !b.ok && !c.ok && x.status === 'Dispatched' && !x.actual_start, actual: 'phone: ' + a.status + ' ' + a.code + '; general transition: ' + (b.ok ? 'ACCEPTED' : b.code) + '; ERP action: ' + (c.ok ? 'ACCEPTED' : c.code) + '; run ' + x.status };
  });

  await test(11, 'Pending mobile transactions remain associated with the original employee (server side)', 'Ravi\'s event submitted under Fabrice\'s sign-in on the same phone', 'Refused (WRONG_EMPLOYEE); not recorded for either employee. Phone-side separation of the queue is tested in tests/browser_v3.py', async ev0 => {
    const f = await M('fabrice'), rv = await M('ravi'); const e = { id: eid(), type: 'clock_in', run_id: null, emp_id: rv.emp, device_id: f.dev, original_at: Date.now(), payload: {} };
    const r = (await f.api('POST', '/api/mobile/events', { events: [e] })).results[0]; ev0.result = r;
    return { pass: r.status === 'Rejected' && r.code === 'WRONG_EMPLOYEE', actual: r.status + ' ' + r.code };
  });

  results.sort((a, b) => a.ref.localeCompare(b.ref));
  const pass = results.filter(r => r.status === 'Pass').length, cell = s => String(s == null ? '' : s).replace(/\|/g, '/').replace(/\n/g, ' ');
  fs.writeFileSync(path.join(__dirname, 'REGRESSION_V3_ENGINE.md'), ['| Ref | Scenario | Input | Expected | Actual | Evidence | Result |', '|---|---|---|---|---|---|---|'].concat(results.map(r => '| ' + [r.ref, r.scenario, r.input, r.expected, r.actual, r.evidence, r.status].map(cell).join(' | ') + ' |')).join('\n') + '\n');
  console.log('\n' + pass + '/' + results.length + ' passed');
  srv.close(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });

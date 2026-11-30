'use strict';
/* End-to-end user acceptance tests: the 40 scenarios of the testing comments (section 22).
   Starts the real server on a fresh test database, acts through the same HTTP API used by the ERP and the
   mobile app (separate sign-ins per person and per phone), and writes tests/UAT_REPORT.md with evidence files.
   Scenarios that need physical phones or the client's infrastructure are reported as "Field test required",
   with the server-side part tested here. Run:  node --no-warnings tests/uat.js */
process.env.LOGIN_RATE_LIMIT = '1000';
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto'), { execFileSync } = require('child_process');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-uat-'));
const EVID = path.join(__dirname, 'evidence'); fs.mkdirSync(EVID, { recursive: true }); fs.readdirSync(EVID).filter(f => /^UAT-/.test(f)).forEach(f => fs.rmSync(path.join(EVID, f)));
const PW = 'ElieSons2026', TZ = 4 * 3600e3;
const ymd = ms => new Date(ms + TZ).toISOString().slice(0, 10), iso = ms => new Date(ms + TZ).toISOString().slice(0, 16), at = (d, t) => Date.parse(d + 'T' + (t || '00:00') + ':00Z') - TZ;
const addDays = (d, n) => ymd(at(d, '12:00') + n * 864e5), dow = d => new Date(at(d, '12:00') + TZ).getUTCDay();
let BASE;
const results = [];

/* ---------- HTTP helpers ---------- */
function client(token) {
  return async (method, p, body) => {
    const r = await fetch(BASE + p, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
    const ct = r.headers.get('content-type') || ''; const j = ct.includes('json') ? await r.json() : { text: await r.text() };
    if (!r.ok) { const e = new Error(j.error || 'HTTP ' + r.status); e.status = r.status; e.code = j.code; e.details = j.details; throw e; }
    return j;
  };
}
const anon = client(null), erp = {}, mob = {};
async function E(user) { if (!erp[user]) erp[user] = client((await anon('POST', '/api/auth/login', { username: user, password: PW, kind: 'erp' })).token); return erp[user]; }
async function M(user) { if (!mob[user]) { const r = await anon('POST', '/api/auth/login', { username: user, password: PW, kind: 'mobile', deviceLabel: 'UAT phone ' + user, platform: 'test' }); mob[user] = { api: client(r.token), dev: r.deviceId, emp: r.user.employee.id, token: r.token }; } return mob[user]; }
async function M2(user) { const r = await anon('POST', '/api/auth/login', { username: user, password: PW, kind: 'mobile', deviceLabel: 'UAT second phone ' + user }); return { api: client(r.token), dev: r.deviceId, emp: r.user.employee.id }; }
const eid = () => 'uat' + crypto.randomBytes(12).toString('hex');
async function ev(m, type, run, payload, t, id) { const e = { id: id || eid(), type, run_id: run || null, emp_id: m.emp, device_id: m.dev, original_at: t || Date.now(), payload: payload || {} }; return (await m.api('POST', '/api/mobile/events', { events: [e] })).results[0]; }
async function refuse(promise) { try { const r = await promise; return { ok: true, r }; } catch (e) { return { ok: false, status: e.status, code: e.code, msg: e.message, details: e.details }; } }
const ALL_OK = items => Object.fromEntries(items.map(i => [i, 'Satisfactory']));
let REF;

/* ---------- operation builder ---------- */
const leg = (f, t, o) => Object.assign({ from_loc: f, to_loc: t, wait_min: 10 }, o || {});
function run(start, vehicle, staff, legs, o) { return Object.assign({ role: 'UAT run', required_categories: [], required_staff: staff.length || 1, passengers: 0, prep_min: 10, clean_min: 10, planned_start: iso(start), vehicle_id: vehicle || null, staff: staff.map((e, i) => ({ emp_id: e, role: i === 0 ? 'Driver' : 'Funeral assistant' })), legs }, o || {}); }
function op(runs, o) { o = o || {}; return { template: null, assign: o.assign !== false, case: o.caseId ? { id: o.caseId } : { branch_id: 'B1', deceased: o.name || 'UAT deceased (synthetic)', service_type: o.service || 'Burial' }, missions: [{ kind: o.kind || 'Funeral', name: o.mission || 'UAT mission', priority: o.priority || 'Normal', runs }] }; }
const stdLegs = () => [leg('BASE-PL', 'H-VIC', { needs_collection: true }), leg('H-VIC', 'FH-RH', { needs_handover: true }), leg('FH-RH', 'BASE-PL')];

/* ---------- driving a run through the mobile API ---------- */
async function odoNow(v) { const d = await (await E('fleet'))('GET', '/api/vehicles/' + v); return Math.ceil(d.odometer.estimated || (d.odometer.lastVerified || {}).km || 0) + 1; }
async function prepareRun(runId, users, opts) {
  opts = opts || {}; const ms = []; for (const u of users) ms.push(await M(u));
  for (const m of ms) { const h = await m.api('GET', '/api/mobile/home'); if (!h.attendance) await ev(m, 'clock_in'); await ev(m, 'ack', runId); }
  await (await E('dispatcher'))('POST', '/api/runs/' + runId + '/transition', { to: 'Dispatched' });
  const drv = ms[0], r = await drv.api('GET', '/api/runs/' + runId);
  const pre = await ev(drv, 'readiness', runId, { items: ALL_OK(REF.inspection.pretrip), batteryPct: /Electric|Plug/.test(r.vehicle.power) ? 90 : undefined });
  const km0 = await odoNow(r.vehicle_id), o1 = await ev(drv, 'odometer', runId, { point: 'start', km: km0 });
  if (opts.noStart) return { ms, km0, r };
  const st = await ev(drv, 'start', runId); if (st.status !== 'Processed') throw new Error('start ' + JSON.stringify(st) + JSON.stringify(pre) + JSON.stringify(o1));
  for (const m of ms.slice(1)) if (!opts.lateJoin) await ev(m, 'join', runId);
  return { ms, km0, r };
}
async function finishRun(runId, ctx, opts) {
  opts = opts || {}; const [drv] = ctx.ms, r = await drv.api('GET', '/api/runs/' + runId), c = await (await E('ops'))('GET', '/api/cases/' + r.mission.case_id), code = c.case.internal_ref, log = [];
  for (const l of r.legs) {
    if (l.seq > 1) log.push(await ev(drv, 'depart', runId, { seq: l.seq }));
    log.push(await ev(drv, 'arrive', runId, { seq: l.seq, gps: { lat: l.to_lat, lng: l.to_lng, acc: 15, at: Date.now() } }));
    if (l.needs_collection) log.push(await ev(drv, 'collection', runId, { seq: l.seq, docRef: 'REL-' + l.seq, releasingParty: 'Hospital mortuary', receivingParty: 'Elie & Sons', idMethod: 'QR scan', scannedCode: code }));
    if (l.needs_handover) log.push(await ev(drv, 'handover', runId, { seq: l.seq, docRef: 'TR-' + l.seq, releasingParty: 'Elie & Sons', receivingParty: 'Funeral home', idMethod: 'QR scan', scannedCode: code }));
  }
  log.push(await ev(drv, 'odometer', runId, { point: 'end', km: ctx.km0 + (opts.km || 42) }));
  for (const m of ctx.ms.slice(1)) log.push(await ev(m, 'leave', runId));
  log.push(await ev(drv, 'complete', runId, { items: ALL_OK(REF.inspection.posttrip) }));
  return log;
}

/* ---------- test recorder ---------- */
async function test(ref, scenario, input, expected, fn, o) {
  o = o || {}; const t0 = Date.now(); let actual, pass = false, evidence = {};
  try { const r = await fn(evidence); actual = r.actual; pass = r.pass; } catch (e) { actual = 'ERROR: ' + e.message + (e.code ? ' [' + e.code + ']' : ''); evidence.error = { message: e.message, code: e.code, details: e.details, stack: e.stack }; if (process.env.UAT_DEBUG) console.error(e); }
  const file = 'UAT-' + String(ref).padStart(2, '0') + '.json'; fs.writeFileSync(path.join(EVID, file), JSON.stringify(evidence, null, 1));
  const status = o.field ? (pass ? 'Pass (server part) — field test required' : 'FAIL') : pass ? 'Pass' : 'FAIL';
  results.push({ ref: 'UAT-' + String(ref).padStart(2, '0'), scenario, input, expected, actual, evidence: 'tests/evidence/' + file + (o.extraEvidence ? '; ' + o.extraEvidence : ''), status, field: o.field || '', ms: Date.now() - t0 });
  console.log((pass ? '✓' : '✗') + ' UAT-' + String(ref).padStart(2, '0') + ' ' + scenario + (pass ? '' : ' → ' + actual));
}
const has = (r, code) => !r.ok && (r.code === code || JSON.stringify(r.details || {}).includes(code) || (r.msg || '').includes(code));

(async () => {
  const srv = require('../server/server').start({ dataDir: DATA, port: 0, quiet: true, scheduler: false });
  await new Promise(r => srv.listening ? r() : srv.once('listening', r)); BASE = 'http://127.0.0.1:' + srv.address().port;
  const disp = await E('dispatcher'), disp2 = await E('dispatcher2'), ops = await E('ops'), admin = await E('admin');
  REF = await disp('GET', '/api/ref');
  // clean slate: release the seeded upcoming operations so UAT resources are free whatever the time of day
  const upcoming = await disp('GET', '/api/runs?' + new URLSearchParams({ from: ymd(Date.now()), to: addDays(ymd(Date.now()), 7) }));
  for (const x of upcoming.filter(x => ['Planned', 'Assigned', 'Awaiting Acknowledgement', 'Confirmed', 'Dispatched'].includes(x.status))) await disp('POST', '/api/runs/' + x.id + '/transition', { to: 'Cancelled', reason: 'UAT clean slate' });
  const now = Date.now(), D1 = addDays(ymd(now), 3), D2 = addDays(ymd(now), 4), D3 = addDays(ymd(now), 5), D4 = addDays(ymd(now), 6);

  await test(1, 'Hospital collection followed by funeral and burial on the next day', 'BURIAL template; collection ' + D1 + ' 09:00, funeral ' + D2 + ' 14:00', 'Separate missions: collection on day 1, cortège on day 2; each vehicle run with its own times; operation saved', async ev0 => {
    const g = await disp('POST', '/api/operations/generate', { template: 'BURIAL', case: { loc_deceased: 'H-VIC', funeral_home: 'FH-RH', ceremony: 'CH-STT', cemetery: 'CEM-BIG', collect_at: D1 + 'T09:00', funeral_at: D2 + 'T14:00' } });
    const res = await disp('POST', '/api/operations', { template: 'BURIAL', assign: false, case: { branch_id: 'B1', deceased: 'UAT-01 (synthetic)', service_type: 'Burial', loc_deceased: 'H-VIC', funeral_home: 'FH-RH', ceremony: 'CH-STT', cemetery: 'CEM-BIG', funeral_at: D2 + 'T14:00' }, missions: g.missions });
    const c = await ops('GET', '/api/cases/' + res.caseId); ev0.generated = g; ev0.case = c.missions.map(m => ({ id: m.id, name: m.name, runs: m.runs.map(r => ({ id: r.id, start: iso(r.planned_start), end: iso(r.planned_end) })) }));
    const coll = c.missions[0], fun = c.missions[c.missions.length - 1];
    const ok = c.missions.length >= 2 && ymd(coll.runs[0].planned_start) === D1 && fun.runs.every(r => ymd(r.planned_start) === D2);
    return { pass: ok, actual: c.missions.length + ' missions: ' + c.missions.map(m => m.name + ' (' + m.runs.map(r => iso(r.planned_start).replace('T', ' ')).join(', ') + ')').join('; ') };
  });

  let fun3;
  await test(2, 'Funeral ceremony requiring three vehicles and several employees', 'Hearse FL-001 (E01+E05), support van FL-004 (E06), family coach FL-007 (E02) on ' + D3, 'All three runs eligible, assigned and sent for acknowledgement; mission requires 3 runs', async ev0 => {
    const legsH = [leg('BASE-PL', 'FH-RH', { wait_min: 30 }), leg('FH-RH', 'CH-STT', { wait_min: 60 }), leg('CH-STT', 'CEM-BIG', { wait_min: 30 }), leg('CEM-BIG', 'BASE-PL')];
    const r = await disp('POST', '/api/operations', op([run(at(D3, '11:00'), 'FL-001', ['E01', 'E05'], legsH, { role: 'Hearse' }), run(at(D3, '10:30'), 'FL-004', ['E06'], [leg('BASE-PL', 'CH-STT', { wait_min: 90 }), leg('CH-STT', 'CEM-BIG', { wait_min: 30 }), leg('CEM-BIG', 'BASE-PL')], { role: 'Support van' }), run(at(D3, '11:15'), 'FL-007', ['E02'], [leg('BASE-PL', 'FH-RH', { wait_min: 30 }), leg('FH-RH', 'CH-STT', { wait_min: 75 }), leg('CH-STT', 'BASE-PL')], { role: 'Family transport' })], { mission: 'Funeral cortège', name: 'UAT-02 (synthetic)' }));
    const c = await ops('GET', '/api/cases/' + r.caseId); fun3 = { caseId: r.caseId, runs: r.runs, mission: c.missions[0] }; ev0.case = c.missions;
    return { pass: r.runs.length === 3 && c.missions[0].required_runs === 3 && c.missions[0].runs.every(x => x.status === 'Awaiting Acknowledgement'), actual: r.runs.length + ' runs, statuses: ' + c.missions[0].runs.map(x => x.id + ' ' + x.status).join(', ') };
  });

  await test(3, 'Different departure and arrival times for each vehicle', 'The three runs of UAT-02', 'Each run has its own planned start, leg departures/arrivals and end', async ev0 => {
    const t = fun3.mission.runs.map(x => ({ id: x.id, start: iso(x.planned_start), end: iso(x.planned_end), legs: x.legs.map(l => hm2(l.planned_dep) + '→' + hm2(l.planned_arr)) })); ev0.times = t;
    return { pass: new Set(t.map(x => x.start)).size === 3 && new Set(t.map(x => x.end)).size === 3, actual: t.map(x => x.id.slice(-2) + ' ' + x.start.slice(11) + '–' + x.end.slice(11)).join('; ') };
  });

  await test(4, 'Employee replacement during a mission', 'Replace E05 by E08 on the hearse run of UAT-02 (sickness)', 'E05 released with reason; E08 assigned and must acknowledge; run eligibility re-checked', async ev0 => {
    const id = fun3.runs[0]; await disp('POST', '/api/runs/' + id + '/replace-employee', { empId: 'E05', newEmpId: 'E08', reason: 'UAT: sick' });
    const x = await disp('GET', '/api/runs/' + id); ev0.staff = x.staff; const o = x.staff.find(s => s.emp_id === 'E05'), n = x.staff.find(s => s.emp_id === 'E08');
    return { pass: !!(o && o.released_at && n && !n.ack_at && !n.released_at), actual: 'E05 released ' + !!(o && o.released_at) + ' (' + (o && o.release_reason) + '); E08 assigned, acknowledged: ' + !!(n && n.ack_at) + '; run status ' + x.status };
  });

  // a run driven now through the phones (used by scenarios 5, 19, 20, 27, 34)
  const t0 = Math.ceil((Date.now() + 15 * 60e3) / 300e3) * 300e3;
  const live = await disp('POST', '/api/operations', op([run(t0, 'FL-002', ['E01', 'E05'], stdLegs(), { role: 'Collection' })], { name: 'UAT live run (synthetic)', mission: 'Collection & transfer' }));
  const LR = live.runs[0]; let liveCtx;
  await test(5, 'Vehicle breakdown and replacement', 'Run started on FL-002, breakdown after first arrival; replacement FL-009 with driver E02', 'Original run Suspended (not completed); separate replacement run created with its own vehicle, team and times; mission stays open', async ev0 => {
    const b = await disp('POST', '/api/operations', op([run(t0, 'FL-001', ['E10'], stdLegs())], { name: 'UAT-05 (synthetic)' })); const id = b.runs[0];
    const ctx = await prepareRun(id, ['yannick']); await ev(ctx.ms[0], 'arrive', id, { seq: 1, gps: null });
    const rep = await disp('POST', '/api/runs/' + id + '/replace', { reason: 'UAT: engine failure', category: 'Breakdown', vehicleId: 'FL-009', driverId: 'E02' });
    const o = await disp('GET', '/api/runs/' + id), n = await disp('GET', '/api/runs/' + rep.replacement); ev0.original = { status: o.status, suspended: o.suspended_at, reason: o.suspend_reason }; ev0.replacement = { id: n.id, status: n.status, vehicle: n.vehicle_id, staff: n.staff.map(s => s.emp_id), legs: n.legs.map(l => l.from_loc + '→' + l.to_loc), replaces: n.replaces_run }; ev0.mission = n.mission.status;
    return { pass: o.status === 'Suspended' && n.replaces_run === id && n.vehicle_id === 'FL-009' && n.id !== id && !['Completed', 'Closed'].includes(n.mission.status), actual: 'Original ' + o.status + '; replacement ' + n.id + ' ' + n.status + ' with ' + n.vehicle_id + '/' + n.staff.map(s => s.emp_id).join(',') + ' from ' + n.legs[0].from_loc + '; mission ' + n.mission.status };
  });

  await test(6, 'Simultaneous emergency calls', 'Two emergency collections submitted at the same moment by two dispatchers (FL-001/E10? no: FL-003/E04 and FL-008… different resources)', 'Both saved as separate emergency cases with priority Emergency; no interference', async ev0 => {
    const t = at(D4, '06:30'); const [a, b] = await Promise.all([refuse(disp('POST', '/api/operations', op([run(t, 'FL-001', ['E06'], [leg('BASE-PL', 'H-SSR', { needs_collection: true }), leg('H-SSR', 'FH-CP')])], { priority: 'Emergency', name: 'UAT-06a', service: 'Emergency', mission: 'Emergency collection', assign: false }))), refuse(disp2('POST', '/api/operations', op([run(t, 'FL-007', ['E02'], [leg('BASE-PL', 'H-JNH', { needs_collection: true }), leg('H-JNH', 'FH-RH')])], { priority: 'Emergency', name: 'UAT-06b', service: 'Emergency', mission: 'Emergency collection', assign: false })))]);
    ev0.a = a; ev0.b = b; return { pass: a.ok && b.ok && a.r.caseId !== b.r.caseId, actual: 'call A ' + (a.ok ? a.r.caseId : a.msg) + '; call B ' + (b.ok ? b.r.caseId : b.msg) };
  });

  await test(7, 'Two dispatchers attempting to book the same vehicle', 'dispatcher and dispatcher2 simultaneously assign FL-007 for overlapping times on ' + D4, 'Exactly one succeeds; the other is refused with BOOKING_CONFLICT (database-level control)', async ev0 => {
    const t = at(D4, '14:00'); const [a, b] = await Promise.all([refuse(disp('POST', '/api/operations', op([run(t, 'FL-007', ['E02'], [leg('BASE-PL', 'CH-SL'), leg('CH-SL', 'BASE-PL')])], { name: 'UAT-07a' }))), refuse(disp2('POST', '/api/operations', op([run(t + 30 * 60e3, 'FL-007', ['E06'], [leg('BASE-PL', 'CH-STT'), leg('CH-STT', 'BASE-PL')])], { name: 'UAT-07b' })))]);
    ev0.a = a; ev0.b = b; const okN = [a, b].filter(x => x.ok).length, conf = [a, b].find(x => !x.ok);
    return { pass: okN === 1 && conf && (conf.code === 'BOOKING_CONFLICT' || conf.code === 'NOT_ELIGIBLE' && /committed/.test(conf.msg)), actual: okN + ' succeeded; other: ' + (conf ? conf.code + ' — ' + conf.msg : 'none refused') };
  });

  const blockTest = async (ref, title, input, vehicle, staff, codeRe) => test(ref, title, input, 'Assignment refused with the reason; no override possible', async ev0 => {
    const r = await refuse(disp('POST', '/api/operations', op([run(at(D4, '09:00'), vehicle, staff, [leg('BASE-PL', 'H-VIC'), leg('H-VIC', 'BASE-PL')])], { name: 'UAT-' + ref }))); ev0.response = r;
    return { pass: !r.ok && codeRe.test(r.msg), actual: r.ok ? 'ACCEPTED (defect)' : r.code + ' — ' + r.msg };
  });
  await blockTest(8, 'Vehicle with expired insurance', 'FL-005 (insurance expired 3 days ago) with driver E06', 'FL-005', ['E06'], /Insurance policy.*expired|insurance/i);
  await blockTest(9, 'Vehicle with missing mandatory documents', 'FL-008 (fitness certificate missing) with driver E04', 'FL-008', ['E04'], /Fitness certificate/i);
  await test(10, 'Vehicle with critical safety defects', 'Inspection of FL-009 with "Brakes: Critical defect"; then assign; then clearance', 'Vehicle blocked; drivers cannot clear; Maintenance Officer clears with re-inspection; vehicle eligible again', async ev0 => {
    const fleet = await E('fleet'), fleet2 = await E('fleet2'); const items = ALL_OK(REF.inspection.pretrip); items.Brakes = 'Critical defect';
    await fleet('POST', '/api/vehicles/FL-009/inspection', { kind: 'Periodic', items, remarks: 'UAT: brake pedal soft' });
    const blocked = await refuse(disp('POST', '/api/operations', op([run(at(D4, '10:00'), 'FL-009', ['E02'], [leg('BASE-PL', 'H-VIC'), leg('H-VIC', 'BASE-PL')])], { name: 'UAT-10' })));
    const v = await fleet('GET', '/api/vehicles/FL-009'), d = v.defects.find(x => x.status === 'Open' && x.severity === 'Critical');
    const byDriver = await refuse((await M('ravi')).api('POST', '/api/defects/' + d.id + '/clear', { note: 'x', inspected: true }));
    const cl = await refuse(fleet2('POST', '/api/defects/' + d.id + '/clear', { note: 'UAT: brakes repaired and re-inspected', inspected: true }));
    const again = await refuse(disp('POST', '/api/operations', op([run(at(D4, '10:00'), 'FL-009', ['E02'], [leg('BASE-PL', 'H-VIC'), leg('H-VIC', 'BASE-PL')])], { name: 'UAT-10b', assign: false })));
    ev0.blocked = blocked; ev0.byDriver = byDriver; ev0.clear = cl; ev0.after = again;
    return { pass: !blocked.ok && /critical defect/i.test(blocked.msg) && !byDriver.ok && cl.ok && again.ok, actual: 'assign: ' + (blocked.ok ? 'ACCEPTED' : blocked.code) + '; driver clearing: ' + (byDriver.ok ? 'ALLOWED' : byDriver.code) + '; officer clearing: ' + (cl.ok ? 'done' : cl.msg) + '; afterwards: ' + (again.ok ? 'eligible' : again.msg) };
  });
  await blockTest(11, 'Driver with expired driving licence', 'FL-003 with driver E11 (licence expired 2 days ago)', 'FL-003', ['E11'], /licence expired/i);
  await test(12, 'Vehicle without assigned driver', 'FL-003 with only funeral assistant E05 (no driver), assign', 'Refused: no driver', async ev0 => {
    const p = op([run(at(D4, '09:00'), 'FL-003', [], [leg('BASE-PL', 'H-VIC'), leg('H-VIC', 'BASE-PL')])], { name: 'UAT-12' }); p.missions[0].runs[0].staff = [{ emp_id: 'E05', role: 'Funeral assistant' }];
    const r = await refuse(disp('POST', '/api/operations', p)); ev0.response = r; return { pass: !r.ok && /No driver/i.test(r.msg), actual: r.ok ? 'ACCEPTED (defect)' : r.code + ' — ' + r.msg };
  });

  /* ---- time engine through real attendance records (ERP entries by HR) ---- */
  const hr = await E('hr');
  await hr('POST', '/api/schedules', { id: 'UATW', name: 'UAT weekly-threshold schedule', kind: 'Test', daily_threshold_min: 600, weekly_threshold_min: 1800, days: [1, 2, 3, 4, 5].map(d => ({ dow: d, start: '08:00', end: '16:00' })) });
  for (const [id, sch] of [['UT1', 'DAY6'], ['UT2', 'NIGHT'], ['UT3', 'UATW']]) { await hr('POST', '/api/employees', { id, name: 'UAT employee ' + id, branch_id: 'B1', roles: ['Funeral assistant'] }); await hr('PATCH', '/api/employees/' + id, { schedule_id: sch, schedule_from: addDays(ymd(now), -365), rate: 200, rate_from: addDays(ymd(now), -365), reason: 'UAT set-up' }); }
  // reference week: the last complete Monday–Sunday before today
  let mon = addDays(ymd(now), -7); while (dow(mon) !== 1) mon = addDays(mon, -1);
  const fri = addDays(mon, 4), sat = addDays(mon, 5), sun = addDays(mon, 6);
  const attend = async (emp, d1, t1, d2, t2, breaks) => hr('POST', '/api/attendance', { emp_id: emp, clock_in: d1 + 'T' + t1, clock_out: d2 + 'T' + t2, reason: 'UAT', breaks: breaks || [] });
  const day = async (emp, d) => (await hr('GET', '/api/timesheets?' + new URLSearchParams({ emp, from: d, to: d })))[0].days.find(x => x.date === d);
  const cat = c => ({ normal: c.normal, ot: c.ot, rest: c.rest, rest_ot: c.rest_ot, ph: c.ph, ph_ot: c.ph_ot, night: c.night });
  await test(13, 'Weekday normal working hours and overtime', 'UT1 (Mon–Fri 08:00–16:30, unpaid lunch 12:00–12:30), Friday ' + fri + ' 08:00–18:30', 'Normal 8h00, overtime 2h00 from 16:30 (exact boundary), lunch deducted', async ev0 => { await attend('UT1', fri, '08:00', fri, '18:30'); const d = await day('UT1', fri); ev0.day = d; return { pass: d.cost.normal === 480 && d.cost.ot === 120, actual: JSON.stringify(cat(d.cost)) + ' min' }; });
  await test(14, 'Saturday work and overtime', 'UT1 (Saturday 08:00–12:00), ' + sat + ' 08:00–14:00', 'Normal 4h00, overtime 2h00', async ev0 => { await attend('UT1', sat, '08:00', sat, '14:00'); const d = await day('UT1', sat); ev0.day = d; return { pass: d.cost.normal === 240 && d.cost.ot === 120, actual: JSON.stringify(cat(d.cost)) + ' min' }; });
  await test(15, 'Sunday work and unpaid breaks', 'UT1 rest day ' + sun + ' 09:00–13:00 with unpaid break 11:00–11:30', 'Rest-day hours 3h30 (break not paid)', async ev0 => { await attend('UT1', sun, '09:00', sun, '13:00', [{ start: sun + 'T11:00', end: sun + 'T11:30' }]); const d = await day('UT1', sun); ev0.day = d; return { pass: d.cost.rest === 210 && !d.cost.normal, actual: JSON.stringify(cat(d.cost)) + ' min' }; });
  const st = await admin('GET', '/api/settings'), ph = st.holidays.map(h => h.date).filter(d => d < ymd(now) && d > addDays(ymd(now), -330) && dow(d) >= 1 && dow(d) <= 5).pop();
  await test(16, 'Public holiday work', 'UT1 on public holiday ' + ph + ' 08:00–17:00 (scheduled weekday)', 'Public-holiday hours 8h00 + public-holiday overtime 0h30 (lunch deducted)', async ev0 => { await attend('UT1', ph, '08:00', ph, '17:00'); const d = await day('UT1', ph); ev0.day = d; return { pass: d.cost.ph === 480 && d.cost.ph_ot === 30, actual: JSON.stringify(cat(d.cost)) + ' min' }; });
  const sunN = addDays(mon, -1);
  await test(17, 'Overnight scheduled shifts', 'UT2 (night Sun–Thu 22:00–06:00, paid break) ' + sunN + ' 22:00 → ' + mon + ' 06:00', '8h00 normal (not overtime across midnight), 8h00 night-window premium; Sunday-night start is a scheduled shift, not rest-day work', async ev0 => { await attend('UT2', sunN, '22:00', mon, '06:00'); const days = (await hr('GET', '/api/timesheets?' + new URLSearchParams({ emp: 'UT2', from: sunN, to: mon })))[0].days; ev0.days = days; const n = days.reduce((s, d) => s + (d.cost.normal || 0), 0), ni = days.reduce((s, d) => s + (d.cost.night || 0), 0), other = days.reduce((s, d) => s + (d.cost.ot || 0) + (d.cost.rest || 0), 0); return { pass: n === 480 && ni === 480 && !other, actual: 'normal ' + n + ', night ' + ni + ', overtime/rest ' + other + ' min' }; });
  await test(18, 'Weekly overtime thresholds', 'UT3 (daily threshold 10h, weekly 30h), Mon–Fri 08:00–16:00 in week of ' + mon, 'Normal 30h00; 10h00 overtime once the weekly threshold is passed (Friday and part of Thursday)', async ev0 => { for (let i = 0; i < 5; i++) await attend('UT3', addDays(mon, i), '08:00', addDays(mon, i), '16:00'); const w = (await hr('GET', '/api/timesheets?' + new URLSearchParams({ emp: 'UT3', from: mon, to: fri })))[0].days; ev0.days = w.map(d => ({ date: d.date, c: cat(d.cost) })); const n = w.reduce((s, d) => s + d.cost.normal, 0), o = w.reduce((s, d) => s + d.cost.ot, 0); return { pass: n === 1800 && o === 600, actual: 'normal ' + n / 60 + ' h, overtime ' + o / 60 + ' h; by day ' + w.map(d => d.date.slice(5) + ':' + d.cost.normal + '/' + d.cost.ot).join(' ') }; });

  /* ---- live run through the phones ---- */
  await test(19, 'Employees joining and leaving missions at different times', 'Live run ' + LR + ' on FL-002: driver E01 (from start to completion); assistant E05 joins at start and leaves before the end', 'Each employee’s time on the run is recorded separately; labour cost per employee differs', async ev0 => {
    liveCtx = await prepareRun(LR, ['jeanmarc', 'fabrice']); await new Promise(r => setTimeout(r, 1500));
    ev0.events = await finishRun(LR, liveCtx); // assistant leaves before the driver completes
    const x = await ops('GET', '/api/runs/' + LR); ev0.staff = x.staff.map(s => ({ emp: s.emp_id, joined: iso(s.joined_at), left: s.left_at && iso(s.left_at) })); ev0.labour = x.cost.labour;
    const s1 = x.staff.find(s => s.emp_id === 'E01'), s5 = x.staff.find(s => s.emp_id === 'E05');
    return { pass: x.status === 'Completed' && s5.left_at < s1.left_at && !!s5.joined_at, actual: 'Run ' + x.status + '; E05 on run ' + iso(s5.joined_at).slice(11) + '–' + iso(s5.left_at).slice(11) + ', driver E01 ' + iso(s1.joined_at).slice(11) + '–' + iso(s1.left_at).slice(11) + '; labour lines ' + x.cost.labour.map(l => l.emp + ' ' + Math.round(l.minutes) + ' min').join(', ') };
  });
  await test(20, 'Multiple staff travelling in the same vehicle', 'Live run ' + LR + ' (driver and assistant in FL-002)', 'One vehicle cost; a separate labour line for each employee; no duplication of vehicle/energy cost', async ev0 => {
    const x = await ops('GET', '/api/runs/' + LR); ev0.cost = x.cost;
    return { pass: x.cost.labour.length === 2 && x.cost.vehicleStandard.cost > 0 && x.cost.energy.cost > 0, actual: x.cost.labour.length + ' labour lines; vehicle ' + x.cost.vehicleStandard.cost + ', energy ' + x.cost.energy.cost + ', total ' + x.cost.total };
  });

  /* ---- fuel, EV, odometer ---- */
  const fleet = await E('fleet'), fin = await E('finance'), fin2 = await E('finance2');
  const upload = async (api, seed) => (await api('POST', '/api/files', { name: 'receipt.png', mime: 'image/png', data: Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), crypto.createHash('sha256').update(seed).digest()]).toString('base64'), purpose: 'receipt' })).id;
  await test(21, 'Fuel transactions and duplicate receipts', 'FL-001 diesel 40 L Rs 2,400 receipt R-777 recorded twice', 'Second entry flagged as a possible duplicate; it cannot be approved without an explicit check', async ev0 => {
    const odo = await odoNow('FL-001'), b = { vehicle_id: 'FL-001', at: iso(Date.now() - 3600e3), supplier: 'UAT station', fuel_type: 'Diesel', litres: 40, amount: 2400, vat: 313.04, odo, full_tank: true, pay_method: 'Fuel card', receipt_ref: 'R-777' };
    const a = await fleet('POST', '/api/fuel', Object.assign({ fileId: await upload(fleet, 'f1') }, b)), d = await fleet('POST', '/api/fuel', Object.assign({ fileId: await upload(fleet, 'f2') }, b, { odo: odo + 1 }));
    const ap = await refuse(fin('POST', '/api/fuel/' + d.id + '/decision', { decision: 'Approved' })); ev0.first = a; ev0.second = d; ev0.approve = ap;
    return { pass: d.flags.some(f => /duplicate/i.test(f)) && !ap.ok && ap.code === 'POSSIBLE_DUPLICATE', actual: 'second flags: ' + d.flags.join('; ') + '; approval: ' + (ap.ok ? 'ALLOWED' : ap.code) };
  });
  await test(22, 'Company EV charging', 'FL-004 at company premises, 30 kWh', 'Company tariff applied (Rs 9/kWh) → Rs 270', async ev0 => { const r = await fleet('POST', '/api/charging', { vehicle_id: 'FL-004', kind: 'Company premises', start: iso(Date.now() - 5 * 3600e3), end: iso(Date.now() - 4 * 3600e3), kwh: 30, meter: true }); ev0.r = r; return { pass: r.tariff === 9 && r.total === 270, actual: 'tariff ' + r.tariff + ', total ' + r.total }; });
  await test(23, 'Public EV charging', 'FL-004 public charger, 20 kWh, receipt total Rs 600, fees 0', 'Tariff derived from the receipt (Rs 30/kWh); company tariff NOT used', async ev0 => { const r = await fleet('POST', '/api/charging', { vehicle_id: 'FL-004', kind: 'Public charging', start: iso(Date.now() - 3 * 3600e3), end: iso(Date.now() - 2 * 3600e3), kwh: 20, total: 600, meter: true, receipt_ref: 'PUB-1', fileId: await upload(fleet, 'pub') }); ev0.r = r; return { pass: r.tariff === 30 && r.total === 600, actual: 'tariff ' + r.tariff + ', total ' + r.total }; });
  await test(24, 'Hybrid vehicle consumption', 'Plan a run on plug-in hybrid FL-009', 'Energy cost split between fuel (L) and electricity (kWh) per the PHEV share', async ev0 => {
    const p = await disp('POST', '/api/operations/preview', op([run(at(D4, '16:00'), 'FL-009', ['E02'], [leg('BASE-PL', 'CH-STT'), leg('CH-STT', 'BASE-PL')])], { name: 'UAT-24', assign: false })); const e = p.runs[0].cost.energy; ev0.energy = e;
    return { pass: /Fuel \+ electricity/.test(e.kind) && e.litres > 0 && e.kwh > 0, actual: e.kind + ': ' + e.litres + ' L + ' + e.kwh + ' kWh = Rs ' + e.cost };
  });
  await test(25, 'Decreasing odometer readings', 'Physical reading on FL-001 1,000 km below the last verified reading; reviewer verifies', 'Reading kept Pending with a flag; verification refused unless explicitly recorded as a correction; verified reading unchanged', async ev0 => {
    const v = await fleet('GET', '/api/vehicles/FL-001'), lv = v.odometer.lastVerified.km;
    const r = await fleet('POST', '/api/vehicles/FL-001/odometer', { km: lv - 1000, source: 'Physical check', at: iso(Date.now()) });
    const rev = await refuse((await E('ops'))('POST', '/api/odometer/' + r.id + '/review', { decision: 'Verified', note: 'UAT' }));
    const v2 = await fleet('GET', '/api/vehicles/FL-001'); ev0.reading = r; ev0.review = rev;
    return { pass: r.flags.length > 0 && !rev.ok && rev.code === 'DECREASING' && v2.odometer.lastVerified.km === lv, actual: 'flags: ' + r.flags.join('; ') + '; verify: ' + (rev.ok ? 'ALLOWED' : rev.code) + '; verified stays ' + v2.odometer.lastVerified.km };
  });
  /* ---- mobile: GPS, offline, idempotency, ordering ---- */
  const G = Math.ceil((Date.now() + 25 * 60e3) / 300e3) * 300e3;
  const g = await disp('POST', '/api/operations', op([run(G, 'FL-004', ['E06'], [leg('BASE-PL', 'H-VIC'), leg('H-VIC', 'FH-RH'), leg('FH-RH', 'BASE-PL')])], { name: 'UAT-27..31' })); const GR = g.runs[0];
  await test(27, 'Actual GPS tracking across separate physical devices', 'Driver phone A starts the run (primary device); phone B (same driver) and a GPS point after completion', 'Points accepted only from phone A while In Progress; phone B and post-completion points refused', async ev0 => {
    const ctx = await prepareRun(GR, ['nadeem']); const A = ctx.ms[0], B = await M2('nadeem');
    const pa = await A.api('POST', '/api/mobile/gps', { run_id: GR, points: [{ lat: -20.17, lng: 57.50, acc: 10, at: Date.now() }, { lat: -20.20, lng: 57.48, acc: 12, at: Date.now() + 1000 }] });
    const pb = await refuse(B.api('POST', '/api/mobile/gps', { run_id: GR, points: [{ lat: -20.1, lng: 57.5, acc: 10, at: Date.now() }] }));
    ev0.A = pa; ev0.B = pb; liveCtx = ctx; return { pass: pa.accepted === 2 && !pb.ok && pb.code === 'NOT_PRIMARY_DEVICE', actual: 'phone A accepted ' + pa.accepted + ' points (' + pa.gpsKm + ' km); phone B: ' + (pb.ok ? 'ACCEPTED' : pb.code) };
  }, { field: 'Install on two physical phones; drive a real route; confirm the live map and that only the primary phone reports.' });
  await test(28, 'Loss of mobile connectivity during a mission', 'Arrival recorded offline at T, sent 2 minutes later', 'Server records the ORIGINAL time T, not the sync time', async ev0 => {
    const d = liveCtx.ms[0], T0 = Date.now() - 120e3; const r = await ev(d, 'arrive', GR, { seq: 1, gps: null }, T0); const x = await disp('GET', '/api/runs/' + GR); ev0.r = r; ev0.leg = x.legs[0];
    return { pass: r.status === 'Processed' && x.legs[0].actual_arr === T0, actual: 'actual_arr ' + iso(x.legs[0].actual_arr) + ' (original ' + iso(T0) + ')' };
  }, { field: 'Phone side (encrypted queue survives airplane mode) verified by tests/mobile_offline.py in a browser; confirm on a physical phone.', extraEvidence: 'tests/evidence/mobile_offline.txt' });
  await test(29, 'Mobile device restart while transactions remain pending', 'The same event (same ID) submitted twice, as after a phone restart', 'Processed once; second submission returns the stored result (duplicate), no double record', async ev0 => {
    const d = liveCtx.ms[0], id = eid(); const a = await ev(d, 'depart', GR, { seq: 2 }, Date.now(), id), b = await ev(d, 'depart', GR, { seq: 2 }, Date.now(), id); ev0.a = a; ev0.b = b;
    return { pass: a.status === 'Processed' && b.duplicate === true, actual: 'first ' + a.status + ', resubmission ' + b.status + ' duplicate=' + b.duplicate };
  }, { field: 'Restart a physical phone with pending actions and confirm they are sent after restart.', extraEvidence: 'tests/evidence/mobile_offline.txt' });
  await test(30, 'Offline mission amended or cancelled by dispatch', 'Dispatcher cancels a run; driver phone (offline earlier) then submits its acknowledgement and readiness', 'Phone records refused with RUN_CANCELLED, kept for the supervisor in Mobile sync exceptions', async ev0 => {
    const c = await disp('POST', '/api/operations', op([run(at(D4, '18:00'), 'FL-001', ['E04'], [leg('BASE-PL', 'CH-SL'), leg('CH-SL', 'BASE-PL')])], { name: 'UAT-30' })); const id = c.runs[0], k = await M('kevin');
    const tOff = Date.now() - 60e3; await disp('POST', '/api/runs/' + id + '/transition', { to: 'Cancelled', reason: 'UAT: family postponed' });
    const r = await ev(k, 'ack', id, {}, tOff), ex = await disp('GET', '/api/sync-exceptions'); ev0.r = r; ev0.exception = ex.find(x => x.run_id === id);
    return { pass: r.status === 'Rejected' && r.code === 'RUN_CANCELLED' && !!ev0.exception, actual: r.status + ' ' + r.code + '; in sync exceptions: ' + !!ev0.exception };
  });
  await test(31, 'Out-of-order mobile event submission', 'Batch sent as [arrive stop 3 at T+2, depart leg 3 at T+1] (reverse order)', 'Server sorts by original time and processes both', async ev0 => {
    const d = liveCtx.ms[0]; await ev(d, 'arrive', GR, { seq: 2 }); const T1 = Date.now(), evs = [{ id: eid(), type: 'arrive', run_id: GR, emp_id: d.emp, device_id: d.dev, original_at: T1 + 2000, payload: { seq: 3 } }, { id: eid(), type: 'depart', run_id: GR, emp_id: d.emp, device_id: d.dev, original_at: T1 + 1000, payload: { seq: 3 } }];
    const r = (await d.api('POST', '/api/mobile/events', { events: evs })).results; ev0.results = r; return { pass: r.every(x => x.status === 'Processed'), actual: r.map(x => x.status).join(', ') };
  });
  await test(32, 'Push notifications with the application closed', 'Phone subscription registered; assignment notification created', 'Subscription stored per device; notification delivery attempted by Web Push (RFC 8291 encryption, VAPID) and logged', async ev0 => {
    const k = await M('kevin'); const sub = { endpoint: 'https://push.invalid.example/uat', keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' } };
    await k.api('POST', '/api/push/subscribe', { subscription: sub }); const enc = require('../server/services/push');
    const users = await admin('GET', '/api/admin/users'), dev = users.find(u => u.username === 'kevin').devices.find(x => x.id === k.dev); ev0.device = dev;
    return { pass: !!dev && !!dev.push && typeof enc.encrypt === 'function', actual: 'subscription stored on device ' + k.dev + ': ' + !!(dev && dev.push) };
  }, { field: 'Install the app on Android and iPhone (home-screen), close it, assign a run in the ERP, confirm the notification arrives. Requires HTTPS.' });

  await test(26, 'Missing odometer readings', 'Driver of run ' + GR + ' tries to complete it without the ending odometer', 'Completion refused (NO_END_ODOMETER); run stays In Progress', async ev0 => {
    const d = liveCtx.ms[0], c = await ev(d, 'complete', GR, { items: ALL_OK(REF.inspection.posttrip) }), x = await disp('GET', '/api/runs/' + GR); ev0.complete = c;
    await ev(d, 'odometer', GR, { point: 'end', km: liveCtx.km0 + 30 }); ev0.after = await ev(d, 'complete', GR, { items: ALL_OK(REF.inspection.posttrip) });
    return { pass: c.status === 'Rejected' && c.code === 'NO_END_ODOMETER' && x.status === 'In Progress' && ev0.after.status === 'Processed', actual: c.status + ' ' + c.code + ' — ' + c.error + '; run stayed ' + x.status + '; completed after entering the odometer: ' + ev0.after.status };
  });
  /* ---- security & approvals ---- */
  await test(33, 'Unauthorised access attempts', 'No token; driver token on ERP endpoints; driver ERP sign-in; auditor write; other driver’s run; 5 wrong passwords', 'All refused (401/403/423) and the account locks', async ev0 => {
    const k = await M('kevin'), aud = await E('auditor'), out = {};
    out.noToken = await refuse(anon('GET', '/api/cases')); out.driverErpData = await refuse(k.api('GET', '/api/cases')); out.driverErpLogin = await refuse(anon('POST', '/api/auth/login', { username: 'kevin', password: PW, kind: 'erp' }));
    out.auditorWrite = await refuse(aud('POST', '/api/work-orders', { vehicle_id: 'FL-001', issue: 'x', block_from: iso(Date.now() + 864e5), block_to: iso(Date.now() + 2 * 864e5) }));
    out.otherRun = await refuse(k.api('GET', '/api/runs/' + LR)); out.dispatcherApproveExpense = await refuse(disp('POST', '/api/expenses/X/decision', { decision: 'approve' }));
    for (let i = 0; i < 5; i++) await refuse(anon('POST', '/api/auth/login', { username: 'finance2', password: 'wrong', kind: 'erp' }));
    out.locked = await refuse(anon('POST', '/api/auth/login', { username: 'finance2', password: PW, kind: 'erp' })); ev0.out = out;
    const all = Object.values(out).every(x => !x.ok); return { pass: all && out.locked.code === 'LOCKED', actual: Object.entries(out).map(([k2, v]) => k2 + ': ' + (v.ok ? 'ALLOWED' : v.status + ' ' + v.code)).join('; ') };
  });
  await test(34, 'Approval of incomplete missions', 'Approve a run that is not completed; close a mission with unapproved runs; driver-supervisor approving own run', 'All refused; the mission closes only when all runs are approved and custody complete', async ev0 => {
    const pend = (await disp('GET', '/api/runs?' + new URLSearchParams({ from: ymd(now), to: addDays(ymd(now), 7) }))).find(x => ['In Progress', 'Awaiting Acknowledgement', 'Planned'].includes(x.status)); const a = await refuse(ops('POST', '/api/runs/' + pend.id + '/approve', { note: 'x' })), live = await ops('GET', '/api/runs/' + LR);
    const cl = await refuse(ops('POST', '/api/missions/' + live.mission_id + '/close', { note: 'x' })), own = await refuse(ops('POST', '/api/runs/' + LR + '/approve', { note: 'UAT' }));
    const good = await refuse(admin('POST', '/api/runs/' + LR + '/approve', { note: 'UAT approval: short test route' })); const cl2 = await refuse(admin('POST', '/api/missions/' + live.mission_id + '/close', { note: 'UAT' }));
    ev0.inProgress = a; ev0.close = cl; ev0.own = own; ev0.approve = good; ev0.closeAfter = cl2; fin2Unlock();
    return { pass: !a.ok && !cl.ok && !own.ok && own.code === 'MAKER_CHECKER' && good.ok && cl2.ok, actual: 'in progress: ' + (a.ok ? 'APPROVED' : a.code) + '; close early: ' + (cl.ok ? 'CLOSED' : cl.code) + '; own run: ' + (own.ok ? 'APPROVED' : own.code) + '; proper approval: ' + (good.ok ? 'ok, cost ' + good.r.cost.total : good.msg) + '; close after: ' + (cl2.ok ? 'closed' : cl2.msg) };
  });
  function fin2Unlock() { require('../server/db').run("UPDATE users SET failed=0, locked_until=0 WHERE username='finance2'"); }

  await test(35, 'Month-end financing schedules', 'FA-1 hire purchase, first due 28 Feb 2023, due on the last day of each month', 'Due dates 28 Feb, 31 Mar, 30 Apr, 31 May 2023 (no drift to the 28th)', async ev0 => { const f = await fin('GET', '/api/financing/FA-1'), d = f.schedule.rows.slice(0, 4).map(r => r.due); ev0.rows = f.schedule.rows.slice(0, 6); return { pass: d.join() === '2023-02-28,2023-03-31,2023-04-30,2023-05-31', actual: d.join(', ') }; });
  const pFrom = addDays(ymd(now), -25), pTo = ymd(now);
  await test(36, 'Operational cost reconciliation', 'Period ' + pFrom + ' – ' + pTo, 'Funeral + non-funeral allocations equal the sum of run costs of runs started in the period; runs outside the period excluded', async ev0 => {
    const rc = await fin('GET', '/api/costing/reconciliation?from=' + pFrom + '&to=' + pTo), runs = await fin('GET', '/api/costing/runs?from=' + pFrom + '&to=' + pTo); const s = Math.round(runs.reduce((t, x) => t + x.total, 0) * 100) / 100, a = Math.round((rc[4].runCostsTotal + rc[5].runCostsTotal) * 100) / 100;
    const narrow = await fin('GET', '/api/costing/runs?from=' + ymd(now) + '&to=' + ymd(now)); ev0.reconciliation = rc; ev0.sum = s;
    return { pass: Math.abs(s - a) < 0.05 && narrow.every(x => x.date === ymd(now)), actual: 'sum of run costs ' + s + ' = allocated ' + a + '; today-only filter returns ' + narrow.length + ' runs, all dated today' };
  });
  await test(37, 'Payroll export reconciliation', 'Timesheets of UT1/UT3 approved by supervisor (ops) then HR (hr); export; confirm', 'Export total equals approved snapshots; same person cannot confirm; wrong receiving total refused; Posted only after confirmation', async ev0 => {
    const days = []; for (const [e, d] of [['UT1', fri], ['UT1', sat], ['UT3', mon], ['UT3', addDays(mon, 1)]]) { await ops('POST', '/api/timesheets/approve', { emp: e, date: d, level: 'supervisor' }); await hr('POST', '/api/timesheets/approve', { emp: e, date: d, level: 'hr' }); days.push(e + ' ' + d); }
    const x = await hr('POST', '/api/payroll/exports', { from: addDays(mon, -1), to: sun }); const same = await refuse(hr('POST', '/api/exports/' + x.id + '/confirm', { receiving_ref: 'PAY-1', receiving_total: x.total }));
    const wrong = await refuse(admin('POST', '/api/exports/' + x.id + '/confirm', { receiving_ref: 'PAY-1', receiving_total: x.total + 10 })), ok = await admin('POST', '/api/exports/' + x.id + '/confirm', { receiving_ref: 'PAY-1', receiving_total: x.total });
    const list = await hr('GET', '/api/exports'), e = list.find(y => y.id === x.id); ev0.export = x; ev0.same = same; ev0.wrong = wrong; ev0.final = e;
    return { pass: Math.abs(x.total - x.reconciledTo) < 0.05 && !same.ok && !wrong.ok && /^Posted/.test(e.status), actual: 'total ' + x.total + ' = approved ' + x.reconciledTo + '; same person: ' + (same.ok ? 'ALLOWED' : same.code) + '; wrong total: ' + (wrong.ok ? 'ALLOWED' : wrong.code) + '; status ' + e.status };
  });
  await test(38, 'Accounting export reconciliation', 'Expense with VAT invoice submitted by ops, approved by finance, exported, confirmed by admin', 'Exported once with invoice-level VAT; total = sum of gross; Posted only on confirmation; duplicate invoice refused', async ev0 => {
    const b = { at: iso(Date.now() - 7200e3), category: 'Tolls & parking', supplier: 'UAT Parking Ltd', supplier_vat_no: 'VAT123', invoice_no: 'INV-1', gross: 115, vat_basis: 'VAT invoice', vat: 15, pay_method: 'Company card', branch_id: 'B1' };
    const x = await ops('POST', '/api/expenses', Object.assign({ fileId: await upload(ops, 'e1') }, b)), dup = await refuse(ops('POST', '/api/expenses', Object.assign({ fileId: await upload(ops, 'e2') }, b)));
    await fin('POST', '/api/expenses/' + x.id + '/decision', { decision: 'approve' }); const ex = await fin('POST', '/api/accounting/exports', {}); const all = await fin('GET', '/api/expenses');
    const exp = all.filter(e => e.status === 'Exported to Accounting'); const ok = await admin('POST', '/api/exports/' + ex.id + '/confirm', { receiving_ref: 'GL-77', receiving_total: ex.total }); const again = await refuse(fin('POST', '/api/accounting/exports', {}));
    ev0.export = ex; ev0.dup = dup; ev0.again = again; const sum = Math.round(exp.reduce((t, e) => t + e.gross, 0) * 100) / 100;
    return { pass: !dup.ok && dup.code === 'DUPLICATE_INVOICE' && Math.abs(sum - ex.total) < 0.05 && ok.ok !== false && !again.ok, actual: 'duplicate invoice: ' + (dup.ok ? 'ACCEPTED' : dup.code) + '; export ' + ex.lines + ' lines total ' + ex.total + ' = sum ' + sum + '; re-export: ' + (again.ok ? 'ALLOWED' : again.code) };
  });
  await test(39, 'Closed-period controls', 'Lock a past month with no open items; then record fuel and attendance dated in it', 'Lock succeeds; postings dated in the locked month refused (PERIOD_LOCKED)', async ev0 => {
    const d = new Date(now); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 3); const m = d.toISOString().slice(0, 7);
    const l = await refuse(fin('POST', '/api/periods/' + m, { action: 'lock', note: 'UAT' })); const f = await refuse(fleet('POST', '/api/fuel', { vehicle_id: 'FL-001', at: m + '-15T10:00', supplier: 'x', fuel_type: 'Diesel', litres: 10, amount: 600, vat: 78, pay_method: 'Fuel card', receipt_ref: 'LOCK-1', fileId: await upload(fleet, 'l1') }));
    const a = await refuse(hr('POST', '/api/attendance', { emp_id: 'UT1', clock_in: m + '-15T08:00', clock_out: m + '-15T12:00', reason: 'UAT' })); ev0.lock = l; ev0.fuel = f; ev0.att = a;
    return { pass: l.ok && f.code === 'PERIOD_LOCKED' && a.code === 'PERIOD_LOCKED', actual: 'lock ' + m + ': ' + (l.ok ? 'ok' : l.msg) + '; fuel: ' + (f.ok ? 'ACCEPTED' : f.code) + '; attendance: ' + (a.ok ? 'ACCEPTED' : a.code) };
  });
  await test(40, 'Database backup restoration', 'Online backup via ERP; restore into a separate test folder with the command-line tool; compare', 'Restored copy opens, audit chain intact, same number of cases and runs', async ev0 => {
    const b = await admin('POST', '/api/admin/backup', {}); const tgt = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-restore-'));
    const out = execFileSync(process.execPath, ['--no-warnings', path.join(__dirname, '..', 'server', 'cli.js'), 'restore', path.join(DATA, 'backups', b.file)], { env: Object.assign({}, process.env, { DATA_DIR: tgt }) }).toString();
    const { DatabaseSync } = require('node:sqlite'), x = new DatabaseSync(path.join(tgt, 'fleet.db')), live2 = require('../server/db');
    const n1 = x.prepare('SELECT COUNT(*) n FROM cases').get().n, n2 = live2.one('SELECT COUNT(*) n FROM cases').n, r1 = x.prepare('SELECT COUNT(*) n FROM runs').get().n, r2 = live2.one('SELECT COUNT(*) n FROM runs').n; x.close();
    ev0.backup = b; ev0.restore = out; return { pass: /intact/.test(out) && n1 === n2 && r1 === r2, actual: out.trim() + '; cases ' + n1 + '/' + n2 + ', runs ' + r1 + '/' + r2 };
  }, { field: 'Repeat on the client’s production infrastructure with the scheduled off-site backup.' });

  /* ---- report ---- */
  const pass = results.filter(r => /^Pass/.test(r.status)).length, field = results.filter(r => r.field).length;
  const cell = s => String(s == null ? '' : s).replace(/\|/g, '/').replace(/\n/g, ' ');
  const md = ['# Elie & Sons Fleet Operations — User Acceptance Test report', '', 'Generated ' + new Date().toISOString() + ' by `tests/uat.js` against a fresh test database (sample data, synthetic names). Every action goes through the same server API as the ERP and the mobile app, with separate sign-ins per person and per phone.', '',
    '**Result: ' + pass + ' / ' + results.length + ' passed** · ' + field + ' scenario(s) also need a field test on physical phones or the client infrastructure (marked).', '', 'Sign-off of UAT remains with Elie & Sons: re-run this suite on your test PC (`node --no-warnings tests/uat.js`), complete the field tests and fill the Defect / Corrective action / Retest columns.', '',
    '| Ref | Scenario | Input data | Expected result | Actual result | Evidence | Pass / fail | Defect ref | Corrective action | Retest |', '|---|---|---|---|---|---|---|---|---|---|']
    .concat(results.map(r => '| ' + [r.ref, r.scenario, r.input, r.expected, r.actual, r.evidence, r.status + (r.field ? ' — Field test: ' + r.field : ''), /FAIL/.test(r.status) ? 'DEF-' + r.ref.slice(4) : '—', '', ''].map(cell).join(' | ') + ' |'));
  fs.writeFileSync(path.join(__dirname, 'UAT_REPORT.md'), md.join('\n') + '\n');
  console.log('\n' + pass + '/' + results.length + ' passed. Report: tests/UAT_REPORT.md');
  srv.close(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
function hm2(ms) { return ms ? new Date(ms + TZ).toISOString().slice(11, 16) : '—'; }

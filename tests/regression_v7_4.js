#!/usr/bin/env node
'use strict';
/* Version 7.4 regression tests — the bugs found in the manual QA pass of 30 Nov – 1 Dec 2026 (Part A, items 1–10).
   Runs the server on a fresh sample database in this process. Usage: node --no-warnings tests/regression_v7_4.js */
process.env.LOGIN_RATE_LIMIT = '1000';
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-v74-'));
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


async function test(ref, name, fn) {
  let pass = false, actual;
  try { const r = await fn(); pass = r.pass; actual = r.actual; } catch (e) { actual = 'ERROR ' + e.message + (e.code ? ' [' + e.code + ']' : ''); if (process.env.DEBUG) console.error(e); }
  results.push({ ref, name, pass, actual }); console.log((pass ? '✓ ' : '✗ ') + ref + ' ' + name + (pass ? '' : ' → ' + actual));
}
async function raw(method, p, body, headers) { const r = await fetch(BASE + p, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}), body: body === undefined ? undefined : JSON.stringify(body) }); const j = await r.json().catch(() => ({})); return { status: r.status, code: j.code, body: j }; }
const DB = () => require('../server/db');
const notes = (title, since) => DB().all('SELECT DISTINCT title, body, role FROM notifications WHERE title LIKE ? AND created >= ?', title + '%', since || 0);
const flagsOf = id => DB().J(DB().one('SELECT flags FROM runs WHERE id=?', id).flags, []);

(async () => {
  const srv = require('../server/server').start({ dataDir: DATA, port: 0, quiet: true, scheduler: false });
  await new Promise(r => srv.once('listening', r)); BASE = 'http://127.0.0.1:' + srv.address().port;
  const admin = await E('admin'), disp = await E('dispatcher'), ops = await E('ops'); REF = await admin('GET', '/api/ref');
  const S = require('../server/services/scheduler'), A = require('../server/auth');

  const day = addDays(ymd(Date.now()), 3), FUN = day + 'T14:00';
  const burial = { branch_id: 'B3', service_type: 'Burial', deceased: 'QA cortège (synthetic)', loc_deceased: 'H-VIC', funeral_home: 'FH-RH', ceremony: 'CH-SL', cemetery: 'CEM-BIG', funeral_at: FUN, collect_at: day + 'T08:00' };
  const cerArr = run => (run.legs.find(l => l.to === 'CH-SL') || {}).arr;

  /* ---- 1. cortège reaches the ceremony before it starts ---- */
  await test('V74-01', 'Burial template: hearse, family transport and support van reach the ceremony before the funeral starts; a late run is blocked at planning', async () => {
    const g = await admin('POST', '/api/operations/generate', { template: 'BURIAL', case: burial });
    const pv = await admin('POST', '/api/operations/preview', { case: burial, template: 'BURIAL', missions: g.missions });
    const fun = at(day, '14:00'), cort = pv.runs.filter(r => r.legs.some(l => l.to === 'CH-SL')), log = [];
    log.push('cortège runs ' + cort.length + ' all in place 15 min before ' + cort.every(r => cerArr(r) <= fun - 15 * 6e4));
    log.push('no late control ' + !pv.runs.some(r => r.eligibility.issues.some(i => i.code === 'CEREMONY_LATE')));
    // the planner moves the hearse 40 minutes later: arrives after the start → blocking control in step 5
    const late = JSON.parse(JSON.stringify(g.missions)), h = late[1].runs.find(r => r.role === 'Hearse'); h.planned_start = iso(at(h.planned_start.slice(0, 10), h.planned_start.slice(11)) + 40 * 6e4);
    const pv2 = await admin('POST', '/api/operations/preview', { case: burial, template: 'BURIAL', missions: late }), hr = pv2.runs.find(r => r.role === 'Hearse'), iss = hr.eligibility.issues.find(i => i.code === 'CEREMONY_LATE');
    log.push('late hearse ' + (iss ? iss.level : 'none') + ' msg ' + /after the ceremony starts at 14:00/.test(iss && iss.msg));
    const want = 'cortège runs 3 all in place 15 min before true|no late control true|late hearse block msg true';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  /* ---- 2. QC steps only where they apply ---- */
  await test('V74-02', 'Collection-only service: QC steps refused on the server, only release offered; stage 5 shows open checklist items and the QC note', async () => {
    const qc = await E('qc'), log = [], open = st => DB().all("SELECT * FROM cases WHERE service_type=? AND status NOT IN ('Closed','Cancelled') AND id NOT IN (SELECT case_id FROM morgue_events)", st)[0];
    const co = open('Collection only'), st0 = await qc('GET', '/api/cases/' + co.id + '/status');
    log.push('actions ' + st0.actions.join(',') + ' na ' + st0.stages.filter(x => x.na).map(x => x.n).join(''));
    const ci = await refuse(qc('POST', '/api/cases/' + co.id + '/qc', { action: 'checkin', note: 'test', checklist: {} })), cr = await refuse(qc('POST', '/api/cases/' + co.id + '/qc', { action: 'cold_room', place: 'CR-1' }));
    const rel = await qc('POST', '/api/cases/' + co.id + '/qc', { action: 'released', to: 'Son of the deceased (synthetic)', note: 'Family took the body home' });
    log.push('checkin ' + ci.code + ' cold ' + cr.code + ' released → stage ' + rel.status.stage + ' next ' + rel.status.next + ' actions ' + rel.status.actions.length);
    const bu = open('Burial'), CL = st0.checklists, all = l => Object.fromEntries(l.map(i => [i, true])), q = (b) => qc('POST', '/api/cases/' + bu.id + '/qc', b);
    await q({ action: 'checkin', idCode: bu.internal_ref, checklist: all(CL.checkin), note: 'Brought by the family (test)' });
    await q({ action: 'prep_approved', embalmer: 'A. Embalmer (synthetic)', checklist: all(CL.prep) });
    const ready = await q({ action: 'ready', checklist: Object.assign(all(CL.ready), { [CL.ready[3]]: false }), note: 'Cosmetics to finish at the church' });
    const i5 = ready.status.stages[5].info;
    log.push('burial actions ' + ready.status.actions.join(',') + ' stage 5 open item ' + i5.includes('open items: ' + CL.ready[3]) + ' note ' + i5.includes('note: Cosmetics to finish at the church'));
    const done = DB().one("SELECT id FROM cases WHERE status='Completed' AND service_type='Burial' LIMIT 1"), stDone = await qc('GET', '/api/cases/' + done.id + '/status');
    log.push('completed case actions ' + stDone.actions.length + ' stage ' + stDone.stage);
    const want = 'actions released na 34567|checkin NOT_APPLICABLE cold NOT_APPLICABLE released → stage 8 next null actions 0|burial actions cold_room,released stage 5 open item true note true|completed case actions 0 stage 8';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  /* ---- 3. Fleet Planner: role and branch enforced on the server ---- */
  await test('V74-03', 'Fleet Planner: auditor views only (saves refused), rosehill (branch B3) refused and sent to the ERP pages, dispatcher can change it', async () => {
    const aud = await E('auditor'), rh = await E('rosehill'), log = [];
    const a = await aud('GET', '/api/planner/state'), aPut = await refuse(aud('PUT', '/api/planner/state/added', { value: [{ id: 'x1' }], rev: 0 }));
    const rGet = await refuse(rh('GET', '/api/planner/state')), rPut = await refuse(rh('PUT', '/api/planner/state/added', { value: [{ id: 'x2' }], rev: 0 }));
    const d = await disp('GET', '/api/planner/state'), dPut = await disp('PUT', '/api/planner/state/added', { value: [{ id: 'n9', v: 'merc' }], rev: (d.items.added || {}).rev || 0 });
    const veh = (await rh('GET', '/api/vehicles')).map(v => v.id).sort().join(',');
    log.push('auditor view ' + !a.canEdit + ' save ' + aPut.code, 'rosehill ' + rGet.code + ' save ' + rPut.code + ' ERP vehicles ' + veh, 'dispatcher edit ' + d.canEdit + ' saved ' + (dPut.rev > 0));
    const want = 'auditor view true save READ_ONLY|rosehill BRANCH_SCOPED save BRANCH_SCOPED ERP vehicles FL-003,FL-006|dispatcher edit true saved true';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  /* ---- 5. planned end never moves; the dashboard counts every unfinished run past its planned end ---- */
  await test('V74-05', 'Overrunning run keeps its planned end (projected end stored apart); dashboard counts unfinished runs of any status past their planned end, any date', async () => {
    const db = DB(), now = Date.now(), log = [];
    const pick = sql => db.one("SELECT r.id FROM runs r JOIN missions m ON m.id=r.mission_id WHERE m.branch_id='B1' AND " + sql + ' ORDER BY r.id LIMIT 1').id;
    const prog = pick("r.status IN ('Planned','Assigned','Confirmed') AND r.planned_start > " + now), ack = pick("r.status IN ('Planned','Assigned','Confirmed') AND r.planned_start > " + now + " AND r.id <> '" + prog + "'");
    // an In Progress run due to end 20 min ago, and a run still awaiting acknowledgement whose window ended last night
    db.update('runs', prog, { status: 'In Progress', actual_start: now - 3 * 3600e3, planned_start: now - 3 * 3600e3, planned_end: now - 20 * 6e4 });
    db.update('runs', ack, { status: 'Awaiting Acknowledgement', planned_start: now - 14 * 3600e3, planned_end: now - 12 * 3600e3 });
    S.JOBS.overruns(now); const r1 = db.one('SELECT planned_end, expected_end FROM runs WHERE id=?', prog);
    log.push('planned end kept ' + (r1.planned_end === now - 20 * 6e4) + ' projected ' + (r1.expected_end === now + 15 * 6e4));
    S.JOBS.overruns(now + 30 * 6e4); log.push('still kept on next tick ' + (db.one('SELECT planned_end FROM runs WHERE id=?', prog).planned_end === now - 20 * 6e4));
    const fig = (await disp('GET', '/api/dashboard')).figures.find(f => f.key === 'overrun'), ids = fig.rows.map(x => x.id);
    log.push('dashboard includes in progress ' + ids.includes(prog) + ' awaiting ack ' + ids.includes(ack) + ' no finished ' + !fig.rows.some(x => ['Completed', 'Approved', 'Closed', 'Cancelled'].includes(x.status)));
    const rh = (await (await E('rosehill'))('GET', '/api/dashboard')).figures.find(f => f.key === 'overrun');
    log.push('rosehill sees only B3 ' + !rh.rows.some(x => x.branch_id !== 'B3'));
    const want = 'planned end kept true projected true|still kept on next tick true|dashboard includes in progress true awaiting ack true no finished true|rosehill sees only B3 true';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  await test('V74-05b', 'Time windows show the end date when the end falls on another day (no "10:10–09:51")', async () => {
    const w = { localStorage: { getItem: () => null, setItem() {} }, navigator: { language: 'en' } }; w.window = w;
    require('vm').runInNewContext(require('fs').readFileSync(path.join(__dirname, '..', 'public', 'shared', 'common.js'), 'utf8'), w);
    const ES = w.ES, a = at('2026-11-30', '10:10'), b = at('2026-12-01', '09:51'), c = at('2026-11-30', '12:40');
    const log = [ES.span(a, b), ES.span(a, c), ES.span(a, null)];
    const want = '30 Nov 2026 10:10–1 Dec 2026 09:51|30 Nov 2026 10:10–12:40|30 Nov 2026 10:10–…';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  /* ---- 6. History: readable labels and values ---- */
  await test('V74-06', 'History shows labels and values in words (contract none, identity verified yes, checklist as a list) — never null, undefined or JSON', async () => {
    const w = { localStorage: { getItem: () => null, setItem() {} }, navigator: { language: 'en' } }; w.window = w;
    require('vm').runInNewContext(require('fs').readFileSync(path.join(__dirname, '..', 'public', 'shared', 'common.js'), 'utf8'), w);
    const ct = w.ES.changeText, strip = h => h.replace(/<li[^>]*>/g, '[').replace(/<\/li>/g, ']').replace(/<[^>]+>/g, '');
    // the real audit rows written by the wizard and the QC check-in on this database
    const wiz = DB().one("SELECT after FROM audit_log WHERE entity='Funeral case' AND action LIKE 'Created (funeral operation wizard)%' AND after LIKE '%\"contract\":null%' LIMIT 1");
    const qcRow = DB().one("SELECT after FROM audit_log WHERE entity='Funeral status' AND after LIKE '%idVerified%' LIMIT 1");
    const a = strip(ct(wiz ? wiz.after : '{"contract":null,"service":"Burial"}')), b = strip(ct(qcRow.after)), c = strip(ct('{"embalming":false,"missing":[],"scope":[null,"B3"],"at":1796101956843}'));
    const log = [a, /^Identity verified: yes, Checklist: 6\/6 ticked\[✓ Identity tag/.test(b), c, [a, b, c].some(x => /null|undefined|[{}"]/.test(x))];
    const want = 'Contract: none (non-contractual), Service: Burial|true|Embalming to be done: no, Open items: none, Scope: none; B3, At: 1 Dec 2026 09:12|false';
    return { pass: log.join('|') === want, actual: log.join(' ¦ ') };
  });

  /* ---- 9. travel-time refusal says when the vehicle is needed ---- */
  await test('V74-09', 'Vehicle refused for travel time: the reason gives the ready time, the time needed and the preparation', async () => {
    const db = DB(), O = require('../server/engine/ops'), now = Date.now(), RB = {}; let msg;
    const a = db.one("SELECT r.* FROM runs r WHERE r.vehicle_id IS NOT NULL AND r.status IN ('Assigned','Awaiting Acknowledgement','Confirmed') AND r.planned_start > ? ORDER BY r.planned_start LIMIT 1", now);
    const b = db.one("SELECT r.* FROM runs r WHERE r.id <> ? AND r.status IN ('Planned','Assigned','Awaiting Acknowledgement','Confirmed') AND r.planned_start > ? ORDER BY r.planned_start DESC LIMIT 1", a.id, now);
    try { db.tx(() => { db.update('runs', b.id, { vehicle_id: a.vehicle_id, planned_start: a.planned_end + 5 * 6e4, prep_min: 15 }); msg = (O.eligibility(b.id, { phase: 'plan', now }).issues.find(i => i.code === 'TRAVEL_TIME') || {}).msg; throw RB; }); } catch (e) { if (e !== RB) throw e; }
    const hm = require('../server/util').hm, start = a.planned_end + 5 * 6e4;
    const ok = msg && msg.includes('needed by ' + hm(start - 15 * 6e4) + ' (15 min preparation before the ' + hm(start) + ' start)') && /is ready at \d\d:\d\d/.test(msg);
    return { pass: !!ok, actual: msg };
  });

  /* ---- every run starts from the Pointe aux Sables base; the collection time is the departure from the base ---- */
  await test('V74-11', 'All branches: runs leave from and return to the Pointe aux Sables base; the vehicle leaves at the collection time, preparation before', async () => {
    const log = [];
    for (const br of ['B1', 'B2', 'B3']) {
      const cs = { branch_id: br, service_type: 'Collection only', deceased: 'QA base (synthetic)', loc_deceased: 'H-VIC', funeral_home: 'FH-RH', collect_at: day + 'T10:00' };
      const g = await admin('POST', '/api/operations/generate', { template: 'HOSP_COLL', case: cs }), pv = await admin('POST', '/api/operations/preview', { case: cs, template: 'HOSP_COLL', missions: g.missions }), r = pv.runs[0];
      log.push(br + ' ' + r.legs[0].from + '→…→' + r.legs[r.legs.length - 1].to + ' starts ' + iso(r.planned_start).slice(11) + ' departs ' + iso(r.legs[0].dep).slice(11));
    }
    const base = DB().one("SELECT name, type FROM locations WHERE id='BASE-PAS'"), branches = DB().all("SELECT base_location FROM branches").map(b => b.base_location).includes('BASE-PAS');
    log.push(base.name + ' · ' + base.type + ' · tied to a branch ' + branches);
    const want = 'B1 BASE-PAS→…→BASE-PAS starts 10:00 departs 10:00|B2 BASE-PAS→…→BASE-PAS starts 10:00 departs 10:00|B3 BASE-PAS→…→BASE-PAS starts 10:00 departs 10:00|Elie & Sons base — Pointe aux Sables · Base · tied to a branch false';
    return { pass: log.join('|') === want, actual: log.join('; ') };
  });

  const ok = results.filter(r => r.pass).length; console.log('\n' + ok + '/' + results.length + ' passed');
  srv.close(); process.exit(ok === results.length ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });

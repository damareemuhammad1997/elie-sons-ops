'use strict';
/* Version 4 regression tests — section 8 of the third-round testing comments (scenarios 1–14).
   Runs the application engine bundled in the HTML files on a fresh sample database, through the same API calls the ERP
   and the mobile app make. Usage: node --no-warnings tests/regression_v4.js → tests/REGRESSION_V4_ENGINE.md + tests/evidence/V4-*.json */
process.env.LOGIN_RATE_LIMIT = '1000';
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-v4-'));
const EVID = path.join(__dirname, 'evidence'); fs.mkdirSync(EVID, { recursive: true });
const PW = 'ElieSons2026', TZ = 4 * 3600e3, MIN = 60e3, HR = 3600e3;
const iso = ms => new Date(ms + TZ).toISOString().slice(0, 16), hm = ms => new Date(ms + TZ).toISOString().slice(11, 16), ymd = ms => new Date(ms + TZ).toISOString().slice(0, 10);
let BASE, REF; const results = [];
function client(token) { return async (m, p, b) => { const r = await fetch(BASE + p, { method: m, headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: b === undefined ? undefined : JSON.stringify(b) }); const j = (r.headers.get('content-type') || '').includes('json') ? await r.json() : {}; if (!r.ok) { const e = new Error(j.error || r.status); e.status = r.status; e.code = j.code; e.details = j.details; throw e; } return j; }; }
const anon = client(null), erp = {}, mob = {};
const E = async u => erp[u] || (erp[u] = client((await anon('POST', '/api/auth/login', { username: u, password: PW, kind: 'erp' })).token));
const M = async u => { if (!mob[u]) { const r = await anon('POST', '/api/auth/login', { username: u, password: PW, kind: 'mobile', deviceLabel: 'V3 phone ' + u }); mob[u] = { api: client(r.token), dev: r.deviceId, emp: r.user.employee.id }; } return mob[u]; };
const eid = () => 'v4' + crypto.randomBytes(12).toString('hex');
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
  try { const r = await fn(evidence); actual = r.actual; pass = r.pass; } catch (e) { actual = 'ERROR: ' + e.message + (e.code ? ' [' + e.code + ']' : ''); evidence.error = { message: e.message, code: e.code, stack: e.stack }; if (process.env.V4_DEBUG) console.error(e); }
  const file = 'V4-' + String(ref).padStart(2, '0') + '.json'; fs.writeFileSync(path.join(EVID, file), JSON.stringify(evidence, null, 1));
  results.push({ ref: 'V4-' + String(ref).padStart(2, '0'), scenario, input, expected, actual, evidence: 'tests/evidence/' + file, status: pass ? 'Pass' : 'FAIL' });
  console.log((pass ? '✓' : '✗') + ' V4-' + String(ref).padStart(2, '0') + ' ' + scenario + (pass ? '' : ' → ' + actual));
}

(async () => {
  const srv = require('../server/server').start({ dataDir: DATA, port: 0, quiet: true, scheduler: false });
  await new Promise(r => srv.listening ? r() : srv.once('listening', r)); BASE = 'http://127.0.0.1:' + srv.address().port;
  const disp = await E('dispatcher'), ops = await E('ops'), admin = await E('admin'), fin = await E('finance'), fleet = await E('fleet');
  REF = await disp('GET', '/api/ref');
  const up = await disp('GET', '/api/runs?from=' + ymd(Date.now()) + '&to=' + ymd(Date.now() + 7 * 864e5));
  for (const x of up.filter(x => ['Planned', 'Assigned', 'Awaiting Acknowledgement', 'Confirmed', 'Dispatched'].includes(x.status))) await disp('POST', '/api/runs/' + x.id + '/transition', { to: 'Cancelled', reason: 'V4 clean slate' });
  const now = Date.now(), month = ymd(now).slice(0, 7);
  const up1 = async (api, seed) => (await api('POST', '/api/files', { name: 'r.png', mime: 'image/png', data: Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), crypto.createHash('sha256').update(seed + Math.random()).digest()]).toString('base64') })).id;
  let invN = 0; const expense = async (api, extra, gross) => api('POST', '/api/expenses', Object.assign({ at: iso(now - 3 * HR), category: 'Flowers & supplies', supplier: 'V4 Supplier', invoice_no: 'V4-' + (++invN), gross: gross || 1000, vat_basis: 'No VAT (receipt without VAT)', pay_method: 'Company card', fileId: await up1(api, 'x' + invN) }, extra));
  /* fixture: a three-vehicle mission (B1) driven 5 hours ago, and a second case in branch B2 */
  const T3 = Math.floor((now - 5 * HR) / 300e3) * 300e3;
  const three = await disp('POST', '/api/operations', op([run(T3, 'FL-002', ['E01', 'E05'], custodyLegs(), { role: 'Collection' }), run(T3 + 10 * MIN, 'FL-004', ['E06'], [leg('BASE-PL', 'CH-STT', { wait_min: 30 }), leg('CH-STT', 'BASE-PL')], { role: 'Support van' }), run(T3 + 20 * MIN, 'FL-007', ['E02'], [leg('BASE-PL', 'CH-SL', { wait_min: 30 }), leg('CH-SL', 'BASE-PL')], { role: 'Family' })], { name: 'V4 three-vehicle (synthetic)' }));
  const [RA, RB, RC] = three.runs, mission = (await disp('GET', '/api/runs/' + RA)).mission_id, caseA = three.caseId;
  await drive(RA, ['jeanmarc', 'fabrice']); await drive(RB, ['nadeem']); await drive(RC, ['ravi']);
  const other = await disp('POST', '/api/operations', Object.assign(op([run(Math.floor((now + 3 * 864e5) / 300e3) * 300e3, 'FL-001', ['E10'], [leg('BASE-CP', 'CH-STT'), leg('CH-STT', 'BASE-CP')])], { name: 'V4 Curepipe case (synthetic)' }), {}));
  await disp('PATCH', '/api/cases/' + other.caseId, { reason: 'V4: branch B2 case' }).catch(() => { });
  const caseB = other.caseId, otherRun = other.runs[0];
  const cancelled = await disp('POST', '/api/operations', op([run(Math.floor((now + 4 * 864e5) / 300e3) * 300e3, 'FL-001', ['E10'], [leg('BASE-PL', 'CH-SL'), leg('CH-SL', 'BASE-PL')])], { name: 'V4 cancelled', assign: false })); await disp('POST', '/api/runs/' + cancelled.runs[0] + '/transition', { to: 'Cancelled', reason: 'V4' });

  await test(1, 'Reject allocation percentages of 150% and −50%', 'Rs 1,000 shared between runs ' + RA + ' 150% and ' + RB + ' −50%; also 0%, "abc" and 60/50', 'Each refused with the reason; nothing recorded', async ev0 => {
    const cases = { '150/-50': [{ run_id: RA, pct: 150 }, { run_id: RB, pct: -50 }], '0/100': [{ run_id: RA, pct: 0 }, { run_id: RB, pct: 100 }], 'abc/100': [{ run_id: RA, pct: 'abc' }, { run_id: RB, pct: 100 }], '60/50': [{ run_id: RA, pct: 60 }, { run_id: RB, pct: 50 }] };
    const out = {}; for (const k in cases) out[k] = await refuse(expense(ops, { alloc_basis: 'percent', mission_id: mission, alloc: cases[k] }));
    ev0.out = out; return { pass: Object.values(out).every(r => !r.ok && r.code === 'ALLOCATION'), actual: Object.entries(out).map(([k, r]) => k + ': ' + (r.ok ? 'ACCEPTED' : r.msg)).join(' | ') };
  });
  await test(2, 'Reject or correctly consolidate duplicate allocation destinations', 'Rs 1,000 at 50% + 50% to the same run ' + RA + ' (entry), and the same allocation stored by an earlier version (engine)', 'Entry refused; an existing duplicate is consolidated so the run recognises the full Rs 1,000', async ev0 => {
    const r = await refuse(expense(ops, { alloc_basis: 'percent', mission_id: mission, alloc: [{ run_id: RA, pct: 50 }, { run_id: RA, pct: 50 }] }));
    const D = require('../server/db'), C = require('../server/engine/costing'), x = { id: 'LEGACY-DUP', net: 1000, cost_policy: 'direct', alloc_basis: 'percent', alloc: JSON.stringify([{ run_id: RA, pct: 50 }, { run_id: RA, pct: 50 }]), mission_id: mission };
    const parts = C.allocate(x), chk = C.allocationCheck(x); ev0.entry = r; ev0.parts = parts; ev0.check = chk;
    return { pass: !r.ok && /more than once/.test(r.msg) && parts.length === 1 && parts[0].amount === 1000 && chk.ok, actual: 'entry: ' + (r.ok ? 'ACCEPTED' : r.msg) + ' | stored duplicate consolidated: ' + parts.map(p => p.id + ' Rs ' + p.amount).join(', ') + ', reconciled ' + chk.ok };
  });
  await test(3, 'Reject allocation to nonexistent or ineligible vehicle runs', 'Percent to NO-SUCH-RUN; mileage over [NO-SUCH-RUN]; cancelled run; run of an unrelated mission; mission outside the user\'s branch', 'All refused with the reason', async ev0 => {
    await admin('POST', '/api/admin/users', { username: 'v4branch', role: 'Operations Manager', entity_scope: '*', branch_scope: 'B3', password: 'V4passwordXy1' }); const b3 = client((await anon('POST', '/api/auth/login', { username: 'v4branch', password: 'V4passwordXy1', kind: 'erp' })).token);
    const out = { nonexistent: await refuse(expense(ops, { alloc_basis: 'percent', mission_id: mission, alloc: [{ run_id: RA, pct: 50 }, { run_id: 'NO-SUCH-RUN', pct: 50 }] })), mileageNonexistent: await refuse(expense(ops, { alloc_basis: 'km', mission_id: mission, alloc: [{ run_id: 'NO-SUCH-RUN' }] })), cancelledRun: await refuse(expense(ops, { alloc_basis: 'run', run_id: cancelled.runs[0] })), unrelatedRun: await refuse(expense(ops, { alloc_basis: 'percent', mission_id: mission, alloc: [{ run_id: RA, pct: 50 }, { run_id: otherRun, pct: 50 }] })), outOfScope: await refuse(expense(b3, { alloc_basis: 'mission', mission_id: mission })) };
    ev0.out = out; return { pass: Object.values(out).every(r => !r.ok), actual: Object.entries(out).map(([k, r]) => k + ': ' + (r.ok ? 'ACCEPTED' : r.msg)).join(' | ') };
  });
  await test(4, 'Total recognised expense always equals the original approved expense', 'Approved expenses on mission ' + mission + ': Rs 1,000 by mileage, Rs 1,000 by hours, Rs 1,000 at 33.33/33.33/33.34 %, Rs 1,000.01 by mileage, Rs 1,000 to the mission, Rs 1,000 shared 60/40 between two cases', 'For each expense: runs + mission + case recognition = expense to the cent; allocation report all "Reconciled"; case costs rise by the expected amounts', async ev0 => {
    const xs = [await expense(ops, { alloc_basis: 'km', mission_id: mission }), await expense(ops, { alloc_basis: 'hours', mission_id: mission }), await expense(ops, { alloc_basis: 'percent', mission_id: mission, alloc: [{ run_id: RA, pct: 33.33 }, { run_id: RB, pct: 33.33 }, { run_id: RC, pct: 33.34 }] }), await expense(ops, { alloc_basis: 'km', mission_id: mission }, 1000.01), await expense(ops, { alloc_basis: 'mission', mission_id: mission }), await expense(ops, { alloc_basis: 'cases', alloc: [{ case_id: caseA, pct: 60 }, { case_id: caseB, pct: 40 }] })];
    for (const x of xs) await fin('POST', '/api/expenses/' + x.id + '/decision', { decision: 'approve' });
    const rec = {}; for (const id of [RA, RB, RC]) (await admin('GET', '/api/runs/' + id)).cost.expenses.direct.forEach(l => { rec[l.id] = Math.round(((rec[l.id] || 0) + l.net) * 100) / 100; });
    const kA = await admin('GET', '/api/costing/case/' + caseA), kB = await admin('GET', '/api/costing/case/' + caseB); [...kA.otherExpenses, ...kB.otherExpenses].forEach(l => { rec[l.id] = Math.round(((rec[l.id] || 0) + l.net) * 100) / 100; });
    const rep = (await fin('GET', '/api/reports/expense-allocation?from=' + ymd(now - 864e5) + '&to=' + ymd(now))).rows.filter(r => xs.some(x => x.id === r.expense));
    const want = { [xs[3].id]: 1000.01 }; const ok = xs.every(x => rec[x.id] === (want[x.id] || 1000)) && rep.every(r => r.result === 'Reconciled' && r.difference === 0);
    ev0.recognised = rec; ev0.report = rep; return { pass: ok, actual: xs.map((x, i) => ['km', 'hours', '33.33/33.33/33.34%', 'km 1000.01', 'mission', 'cases 60/40'][i] + ' → Rs ' + rec[x.id]).join('; ') + '; allocation report: ' + rep.map(r => r.result).filter((v, i, a) => a.indexOf(v) === i).join(', ') };
  });

  /* 5 & 6: approved run with outstanding adjustment */
  const adj = await ops('POST', '/api/expenses', { at: iso(T3 + 30 * MIN), category: 'Tolls & parking', supplier: 'V4 Parking', invoice_no: 'V4-ADJ', gross: 500, vat_basis: 'No VAT (receipt without VAT)', pay_method: 'Company card', run_id: RB, fileId: await up1(ops, 'adj') });
  await admin('POST', '/api/runs/' + RB + '/approve', { note: 'V4' }); await admin('POST', '/api/runs/' + RC + '/approve', { note: 'V4' });
  await fin('POST', '/api/expenses/' + adj.id + '/decision', { decision: 'approve' });
  await test(5, 'Prevent ordinary month-end closing when an approved cost adjustment remains outstanding', 'Run ' + RB + ' approved at its cost; then a Rs 500 expense on it approved (adjustment pending); Finance tries to lock ' + month, 'Lock refused (CLOSING_EXCEPTIONS); the closing exception report lists the Rs 500 adjustment with the responsible officer', async ev0 => {
    const r = await refuse(fin('POST', '/api/periods/' + month, { action: 'lock', note: 'V4' })), ex = await fin('GET', '/api/periods/' + month + '/exceptions'), it = ex.items.find(i => i.category === 'Outstanding cost adjustment' && i.ref === RB);
    ev0.lock = r; ev0.byCategory = ex.byCategory; ev0.item = it;
    return { pass: !r.ok && r.code === 'CLOSING_EXCEPTIONS' && it && it.amount === 500 && it.officers.length > 0, actual: 'lock: ' + (r.ok ? 'ACCEPTED' : r.code) + '; ' + ex.count + ' exceptions (' + Object.entries(ex.byCategory).map(([k, v]) => k + ' ' + v).join(', ') + '); adjustment item: ' + (it ? it.ref + ' Rs ' + it.amount + ' → ' + it.responsible + ' (' + it.officers.join(', ') + ')' : 'missing') };
  });
  await test(6, 'Prevent Final cost classification before reconciliation', 'Exceptional close of ' + month + ': attempted by the Operations Manager, without a reason, with a wrong acknowledgement, then properly by the Finance Manager', 'Unauthorised/undocumented attempts refused; on the authorised exceptional close the adjusted run ' + RB + ' stays "Approved actual" (not Final) and the unresolved items are disclosed; reconciled run ' + RC + ' becomes Final', async ev0 => {
    const ex = await fin('GET', '/api/periods/' + month + '/exceptions');
    const a = await refuse(ops('POST', '/api/periods/' + month, { action: 'lock', override: true, reason: 'V4 exceptional close test with reason', acknowledgedCount: ex.count }));
    const b = await refuse(fin('POST', '/api/periods/' + month, { action: 'lock', override: true, reason: 'short', acknowledgedCount: ex.count })), c = await refuse(fin('POST', '/api/periods/' + month, { action: 'lock', override: true, reason: 'V4 exceptional close test with documented reason', acknowledgedCount: ex.count - 1 }));
    const ok1 = await fin('POST', '/api/periods/' + month, { action: 'lock', override: true, reason: 'V4 exceptional close test with documented reason', acknowledgedCount: ex.count });
    const vB = (await admin('GET', '/api/runs/' + RB)).cost.status, vC = (await admin('GET', '/api/runs/' + RC)).cost.status, per = (await fin('GET', '/api/periods')).find(p => p.month === month);
    await fin('POST', '/api/periods/' + month, { action: 'reopen', reason: 'V4: reopen after test' });
    ev0.attempts = { opsManager: a, noReason: b, wrongAck: c }; ev0.lock = ok1; ev0.period = { status: per.status, note: per.note, disclosed: JSON.parse(per.exceptions || '[]').length };
    return { pass: !a.ok && !b.ok && !c.ok && vB === 'Approved actual' && vC === 'Final' && ok1.notFinalised.includes(RB) && JSON.parse(per.exceptions).length === ex.count, actual: 'Operations Manager: ' + (a.ok ? 'ACCEPTED' : a.code) + '; no reason: ' + (b.ok ? 'ACCEPTED' : b.code) + '; wrong acknowledgement: ' + (c.ok ? 'ACCEPTED' : c.code) + '; authorised close: ' + ok1.finalised + ' cost version(s) Final, not finalised ' + ok1.notFinalised.join(', ') + '; ' + RB + ' is "' + vB + '", ' + RC + ' is "' + vC + '"; ' + JSON.parse(per.exceptions).length + ' items disclosed on the period' };
  });
  await test(7, 'Branch-specific and entity-specific shared expense reporting', 'Rs 1,000 mission-level expense on a Port Louis (B1) mission; monthly reconciliation for all, B1, B2, B3, LE1, LE2', 'The expense appears only in B1 (and its entity); branch totals and entity totals add up to the consolidated totals; nothing duplicated', async ev0 => {
    const q = f => fin('GET', '/api/costing/reconciliation?' + new URLSearchParams(Object.assign({ from: month + '-01', to: ymd(now) }, f)));
    const all = await q({}), bs = {}, es = {}; for (const b of ['B1', 'B2', 'B3']) bs[b] = await q({ branch: b }); for (const e of ['LE1', 'LE2']) es[e] = await q({ entity: e });
    const lvl = r => Math.round((r[4].missionLevelExpenses + r[5].missionLevelExpenses) * 100) / 100, tot = r => Math.round((r[4].total + r[5].total) * 100) / 100, sum = (o, f) => Math.round(Object.values(o).reduce((t, r) => t + f(r), 0) * 100) / 100;
    ev0.missionLevel = { all: lvl(all), B1: lvl(bs.B1), B2: lvl(bs.B2), B3: lvl(bs.B3), LE1: lvl(es.LE1), LE2: lvl(es.LE2) }; ev0.allocatedTotals = { all: tot(all), branches: sum(bs, tot), entities: sum(es, tot) };
    return { pass: lvl(bs.B2) === 0 && lvl(bs.B3) === 0 && lvl(bs.B1) === lvl(all) && sum(bs, lvl) === lvl(all) && sum(es, lvl) === lvl(all) && Math.abs(sum(bs, tot) - tot(all)) < 0.05 && Math.abs(sum(es, tot) - tot(all)) < 0.05, actual: 'mission/case-level expenses: all ' + lvl(all) + ', B1 ' + lvl(bs.B1) + ', B2 ' + lvl(bs.B2) + ', B3 ' + lvl(bs.B3) + ', LE1 ' + lvl(es.LE1) + ', LE2 ' + lvl(es.LE2) + '; allocated totals: consolidated ' + tot(all) + ' = branches ' + sum(bs, tot) + ' = entities ' + sum(es, tot) };
  });

  /* GPS: a run in progress (started 2 h ago) and the completed run RA */
  const TG = Math.floor((now - 2 * HR) / 300e3) * 300e3, g = await disp('POST', '/api/operations', op([run(TG, 'FL-009', ['E10'], [leg('BASE-PL', 'H-SSR', { wait_min: 15 }), leg('H-SSR', 'BASE-PL')])], { name: 'V4 GPS (synthetic)' })), GR = g.runs[0];
  const yan = await M('yannick'); { const r0 = await disp('GET', '/api/runs/' + GR); const h = await yan.api('GET', '/api/mobile/home'); if (!h.attendance) await ev(yan, 'clock_in', null, {}, TG - 40 * MIN); await ev(yan, 'ack', GR, {}, TG - 35 * MIN); await disp('POST', '/api/runs/' + GR + '/transition', { to: 'Dispatched' }); await ev(yan, 'readiness', GR, { items: ALL_OK(REF.inspection.pretrip), batteryPct: 80 }, TG - 20 * MIN); await ev(yan, 'odometer', GR, { point: 'start', km: await odoNow('FL-009') }, TG - 15 * MIN); const st = await ev(yan, 'start', GR, {}, TG); if (st.status !== 'Processed') throw new Error('GPS run start ' + st.code); }
  const mkPts = (n, from, step) => Array.from({ length: n }, (_, i) => ({ cid: 'p' + crypto.randomBytes(8).toString('hex'), lat: -20.16 - (i % 400) * 0.0005, lng: 57.50 - Math.floor(i / 400) * 0.0005, acc: 8, at: from + i * step }));
  const syncAll = async (m, runId, pts) => { let pending = pts.slice(), stored = 0, dup = 0, rej = 0, req = 0; while (pending.length) { const batch = pending.slice(0, 500), r = await m.api('POST', '/api/mobile/gps', { run_id: runId, points: batch }); req++; const st = new Map(r.results.map(x => [x.cid, x.status])); stored += r.accepted; dup += r.duplicates; rej += r.rejected; pending = pending.filter(p => !st.has(p.cid) || st.get(p.cid) === 'not_processed'); } return { stored, dup, rej, req }; };
  await test(8, 'Synchronise 2,001 GPS records without losing any legitimate data', '2,001 points recorded during run ' + GR + ' sent in one submission, then re-synchronised as the phone does', 'The server processes at most 500 per submission and returns an individual status for every point (the 1,501 others "not_processed"); after re-sending, all 2,001 are stored, none lost', async ev0 => {
    const pts = mkPts(2001, TG + 60e3, 1000); const one = await yan.api('POST', '/api/mobile/gps', { run_id: GR, points: pts }); const counts = {}; one.results.forEach(r => counts[r.status] = (counts[r.status] || 0) + 1);
    const rest = await syncAll(yan, GR, pts), x = await disp('GET', '/api/runs/' + GR); ev0.firstSubmission = counts; ev0.resync = rest; ev0.stored = x.gpsPoints.n;
    return { pass: one.results.length === 2001 && counts.stored === 500 && counts.not_processed === 1501 && x.gpsPoints.n === 2001, actual: 'single submission: ' + JSON.stringify(counts) + ' (every point acknowledged); after re-sending: ' + rest.stored + ' more stored, ' + rest.dup + ' recognised duplicates, in ' + rest.req + ' requests; points stored for the run: ' + x.gpsPoints.n };
  });
  await test(9, 'Synchronise 10,000 GPS records following a prolonged connectivity interruption', '10,000 further points (one per 0.5 s, 83 minutes offline) synchronised in batches; then all re-sent', 'All 10,000 stored in 20 batches; re-sending stores nothing new (idempotent); distance computed once', async ev0 => {
    const pts = mkPts(10000, TG + 2100e3 + 500, 500).map((p, i) => Object.assign(p, { lat: -20.20 - i * 0.00002 })); const t0 = Date.now(); const r1 = await syncAll(yan, GR, pts); const ms1 = Date.now() - t0; const km1 = (await disp('GET', '/api/runs/' + GR)).gps_km;
    const r2 = await syncAll(yan, GR, pts), x = await disp('GET', '/api/runs/' + GR); ev0.first = Object.assign(r1, { ms: ms1, km: km1 }); ev0.again = r2; ev0.total = x.gpsPoints.n;
    return { pass: r1.stored === 10000 && r1.req === 20 && r2.stored === 0 && r2.dup === 10000 && x.gpsPoints.n === 12001 && x.gps_km === km1, actual: 'stored ' + r1.stored + ' in ' + r1.req + ' batches (' + (ms1 / 1000).toFixed(1) + ' s); re-sent: ' + r2.stored + ' new, ' + r2.dup + ' duplicates; total points ' + x.gpsPoints.n + '; GPS distance ' + km1 + ' → ' + x.gps_km + ' km' };
  });
  await test(10, 'Handle duplicate, invalid and out-of-order GPS submissions', 'One submission: a new point, the same point again (same identifier), a point with latitude "abc", a point before the run started, an older point received after a newer one', 'New stored; duplicate recognised; invalid and pre-start rejected with reasons; the older point is stored for history but does not replace the newer live position', async ev0 => {
    const t = Date.now() - 30e3, newer = { cid: 'n1' + Date.now(), lat: -20.30, lng: 57.55, acc: 5, at: t }, older = { cid: 'o1' + Date.now(), lat: -20.10, lng: 57.40, acc: 5, at: t - 600e3 };
    const r = await yan.api('POST', '/api/mobile/gps', { run_id: GR, points: [newer, Object.assign({}, newer), { cid: 'bad' + Date.now(), lat: 'abc', lng: 57.5, at: t }, { cid: 'early' + Date.now(), lat: -20.2, lng: 57.5, at: TG - 3600e3 }] });
    const r2 = await yan.api('POST', '/api/mobile/gps', { run_id: GR, points: [older] }); const v = await fleet('GET', '/api/vehicles/FL-009');
    ev0.first = r.results; ev0.older = r2.results; ev0.position = v.position;
    const s = r.results.map(x => x.status).join(',');
    return { pass: s === 'stored,duplicate,rejected,rejected' && r2.results[0].status === 'stored' && v.position.at === t && Math.abs(v.position.lat + 20.30) < 1e-6, actual: 'statuses: ' + r.results.map(x => x.status + (x.reason ? ' (' + x.reason + ')' : '')).join('; ') + '; older point: ' + r2.results[0].status + '; live position kept at ' + iso(v.position.at) + ' (' + v.position.lat + ')' };
  });
  await test(11, 'Prevent unauthorised GPS tracking after mission completion', 'Completed run ' + RA + ': points exactly at the completion time, 30 s after, 10 min after; tracking-window definition returned by the server', 'Point at completion accepted; points after completion rejected (no tolerance after completion); distance unchanged by refused points', async ev0 => {
    const m = await M('jeanmarc'), x0 = await disp('GET', '/api/runs/' + RA), drv = x0.staff.find(s => s.role === 'Driver'), end = Math.max(x0.actual_end, drv.left_at);
    const r = await m.api('POST', '/api/mobile/gps', { run_id: RA, points: [{ cid: 'e0' + now, lat: -20.2, lng: 57.5, acc: 5, at: end }, { cid: 'e30' + now, lat: -20.3, lng: 57.6, acc: 5, at: end + 30e3 }, { cid: 'e600' + now, lat: -20.4, lng: 57.7, acc: 5, at: end + 600e3 }] });
    ev0.window = r.trackingWindow; ev0.results = r.results; ev0.completion = iso(end);
    return { pass: r.results.map(x => x.status).join(',') === 'stored,rejected,rejected' && r.trackingWindow.end === end, actual: 'tracking window ' + iso(r.trackingWindow.start) + ' → ' + new Date(r.trackingWindow.end + 4 * 3600e3).toISOString().slice(11, 19) + ' (completion); at completion: ' + r.results[0].status + '; +30 s: ' + r.results[1].status + '; +10 min: ' + r.results[2].status };
  });

  /* financing */
  const today = ymd(now), addM = n => { const d = new Date(now + 4 * 3600e3); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n + 1); d.setUTCDate(0); return d.toISOString().slice(0, 10); };
  const agr = async (o) => (await fin('POST', '/api/financing', Object.assign({ type: 'Bank loan', ref: 'V4-' + crypto.randomBytes(3).toString('hex'), start_date: addM(-1), first_due: addM(0), eom: true, freq_months: 1, rate: 0, early_fee_pct: 0 }, o))).id;
  const pos = async id => { const f = await fin('GET', '/api/financing/' + id + '?date=' + today); return { s: f.schedule, q: f.settlement, status: (await fin('GET', '/api/financing')).find(x => x.id === id).status }; };
  let F12;
  await test(12, 'Financing balances after a partial advance payment', 'Interest-free Rs 2,000 in 2 instalments of Rs 1,000; advance partial payment Rs 500; then settlement payment Rs 1,500', 'After Rs 500: contractual instalments outstanding Rs 2,000 (before credits), Rs 500 already paid, net outstanding Rs 1,500, principal Rs 1,500, settlement quote Rs 1,500. After Rs 1,500 settlement: settled, everything zero', async ev0 => {
    F12 = await agr({ principal: 2000, n: 2, instalment: 1000 }); await fin('POST', '/api/financing/' + F12 + '/payments', { date: today, amount: 500, kind: 'Instalment', ref: 'V4-ADV' });
    const a = await pos(F12); await fin('POST', '/api/financing/' + F12 + '/payments', { date: today, amount: 1500, kind: 'Settlement', ref: 'V4-SET' }); const b = await pos(F12);
    ev0.afterPartial = { contractual: a.s.contractualOutstanding, applied: a.s.appliedToOpenInstalments, credit: a.s.unappliedCredit, net: a.s.netOutstanding, principal: a.s.outstandingPrincipal, quote: a.q.total, rows: a.s.rows }; ev0.afterSettlement = { settled: b.s.settled, net: b.s.netOutstanding, principal: b.s.outstandingPrincipal, quote: b.q.total, status: b.status };
    return { pass: a.s.contractualOutstanding === 2000 && a.s.appliedToOpenInstalments === 500 && a.s.netOutstanding === 1500 && a.s.outstandingPrincipal === 1500 && a.q.total === 1500 && b.s.settled && b.s.netOutstanding === 0 && b.q.total === 0 && b.status === 'Settled', actual: 'after Rs 500: contractual ' + a.s.contractualOutstanding + ', paid on them ' + a.s.appliedToOpenInstalments + ', credit ' + a.s.unappliedCredit + ', net ' + a.s.netOutstanding + ', principal ' + a.s.outstandingPrincipal + ', settlement quote ' + a.q.total + ' | after Rs 1,500 settlement: settled ' + b.s.settled + ', net ' + b.s.netOutstanding + ', quote ' + b.q.total + ', agreement ' + b.status };
  });
  await test(13, 'Financing balances after extra principal repayments', '(a) Interest-free Rs 12,000 in 12 × Rs 1,000, 2 paid, extra principal Rs 3,000; (b) Rs 10,000 at 12% in 10 instalments, 3 paid, extra principal Rs 2,000', '(a) principal outstanding Rs 7,000, schedule shortened to 9 instalments. (b) principal reduced by Rs 2,000 and later interest recalculated (lower total interest)', async ev0 => {
    const A = await agr({ principal: 12000, n: 12, instalment: 1000, start_date: addM(-4), first_due: addM(-3) }); for (let i = 0; i < 2; i++) await fin('POST', '/api/financing/' + A + '/payments', { date: addM(-3 + i), amount: 1000, kind: 'Instalment', ref: 'V4-A' + i }); await fin('POST', '/api/financing/' + A + '/payments', { date: addM(-1).slice(0, 8) + '10', amount: 3000, kind: 'Extra principal', ref: 'V4-AX' });
    const a = await pos(A);
    const B = await agr({ principal: 10000, rate: 12, n: 10, instalment: 1055.82, start_date: addM(-5), first_due: addM(-4) }); for (let i = 0; i < 3; i++) await fin('POST', '/api/financing/' + B + '/payments', { date: addM(-4 + i), amount: 1055.82, kind: 'Instalment', ref: 'V4-B' + i });
    const b0 = await pos(B); await fin('POST', '/api/financing/' + B + '/payments', { date: addM(-1).slice(0, 8) + '05', amount: 2000, kind: 'Extra principal', ref: 'V4-BX' }); const b1 = await pos(B);
    const int = s => Math.round(s.rows.reduce((t, r) => t + (r.interest || 0), 0) * 100) / 100;
    ev0.a = { principal: a.s.outstandingPrincipal, instalments: a.s.rows.length, net: a.s.netOutstanding }; ev0.b = { before: { principal: b0.s.outstandingPrincipal, interest: int(b0.s) }, after: { principal: b1.s.outstandingPrincipal, interest: int(b1.s), instalments: b1.s.rows.length } };
    return { pass: a.s.outstandingPrincipal === 7000 && a.s.rows.length === 9 && Math.abs(b0.s.outstandingPrincipal - b1.s.outstandingPrincipal - 2000) < 0.05 && int(b1.s) < int(b0.s), actual: '(a) principal ' + a.s.outstandingPrincipal + ', ' + a.s.rows.length + ' instalments, net ' + a.s.netOutstanding + ' | (b) principal ' + b0.s.outstandingPrincipal + ' → ' + b1.s.outstandingPrincipal + ', total interest ' + int(b0.s) + ' → ' + int(b1.s) + ', ' + b1.s.rows.length + ' instalments' };
  });
  await test(14, 'A fully settled financing agreement has a zero settlement quotation', 'Rs 10,000 at 12%, 3 instalments paid; early settlement paid at the exact quotation; and an interest-free agreement whose two future instalments are overpaid in advance by Rs 300', 'After settlement: status Settled, net outstanding 0, principal 0, quotation 0. Overpaid agreement (all instalments paid in advance): nothing outstanding, quotation 0, Rs 300 shown as unapplied credit; since Version 5 it stays Active (fully prepaid) until its final due date instead of Settled', async ev0 => {
    const B = await agr({ principal: 10000, rate: 12, n: 10, instalment: 1055.82, start_date: addM(-5), first_due: addM(-4) }); for (let i = 0; i < 3; i++) await fin('POST', '/api/financing/' + B + '/payments', { date: addM(-4 + i), amount: 1055.82, kind: 'Instalment', ref: 'V4-S' + i });
    const q = (await pos(B)).q; await fin('POST', '/api/financing/' + B + '/payments', { date: today, amount: q.total, kind: 'Settlement', ref: 'V4-SETTLE' }); const b = await pos(B);
    const O = await agr({ principal: 2000, n: 2, instalment: 1000 }); await fin('POST', '/api/financing/' + O + '/payments', { date: today, amount: 2300, kind: 'Instalment', ref: 'V4-OVER' }); const o = await pos(O);
    ev0.quoteBefore = q; ev0.after = { settled: b.s.settled, net: b.s.netOutstanding, principal: b.s.outstandingPrincipal, quote: b.q.total, status: b.status }; ev0.overpaid = { settled: o.s.settled, prepaid: o.s.prepaid, status: o.status, net: o.s.netOutstanding, credit: o.s.unappliedCredit, quote: o.q.total };
    return { pass: b.s.settled && b.s.netOutstanding === 0 && b.s.outstandingPrincipal === 0 && b.q.total === 0 && b.status === 'Settled' && !o.s.settled && o.s.prepaid && o.status === 'Active' && o.s.netOutstanding === 0 && o.q.total === 0 && o.s.unappliedCredit === 300, actual: 'quotation paid Rs ' + q.total + ' → status ' + b.status + ', net ' + b.s.netOutstanding + ', principal ' + b.s.outstandingPrincipal + ', new quotation ' + b.q.total + ' | overpaid: ' + o.status + (o.s.prepaid ? ' (fully prepaid)' : '') + ', net ' + o.s.netOutstanding + ', quotation ' + o.q.total + ', unapplied credit ' + o.s.unappliedCredit };
  });

  results.sort((a, b) => a.ref.localeCompare(b.ref));
  const pass = results.filter(r => r.status === 'Pass').length, cell = s => String(s == null ? '' : s).replace(/\|/g, '/').replace(/\n/g, ' ');
  fs.writeFileSync(path.join(__dirname, 'REGRESSION_V4_ENGINE.md'), ['| Ref | Scenario | Input | Expected | Actual | Evidence | Result |', '|---|---|---|---|---|---|---|'].concat(results.map(r => '| ' + [r.ref, r.scenario, r.input, r.expected, r.actual, r.evidence, r.status].map(cell).join(' | ') + ' |')).join('\n') + '\n');
  console.log('\n' + pass + '/' + results.length + ' passed');
  srv.close(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });

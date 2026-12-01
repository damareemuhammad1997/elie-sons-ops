'use strict';
/* Dispatcher/management operations: the Create Funeral Operation wizard (generate → preview → commit in one transaction),
   assignments, rescheduling (incl. calendar drag-and-drop), replacements, run approval and mission closure. */
const D = require('../db');
const O = require('./ops');
const F = require('./fleet');
const C = require('./costing');
const R = require('./runs');
const { ymd, at, hm, MIN, HR, DAY, AppError, rid, str, num, parseTime, parseDate, round2, localIso } = require('../util');
const N = require('../services/notify');
const sse = require('../services/sse');

const PLANNING = ['Draft', 'Planned', 'Assigned', 'Awaiting Acknowledgement', 'Confirmed', 'Dispatched'];
const ROLLBACK = { rollback: true };

/* ---------- templates ---------- */
/* Every vehicle run starts from and returns to the transport base (setting transport_base: Pointe aux Sables), whatever
   the branch. Without that setting, the branch's base (or the nearest one) is used as before. */
function nearestBase(locId, branchId) {
  const tb = D.setting('transport_base', null); if (tb && D.one('SELECT id FROM locations WHERE id=?', tb)) return tb;
  const b = branchId && D.one('SELECT base_location FROM branches WHERE id=?', branchId); if (b && b.base_location) return b.base_location;
  const l = D.one('SELECT * FROM locations WHERE id=?', locId); const bases = D.all("SELECT * FROM locations WHERE type='Branch'");
  if (!l) return bases[0].id; return bases.map(x => [x.id, require('../util').hav(x, l)]).sort((a, b) => a[1] - b[1])[0][0];
}
/* Plausibility checks for case data (wizard, operations and case amendments). */
const PAST_TOLERANCE = 14 * DAY; // operations may be recorded after the event (same 14-day window as offline phone records), not later
function checkCase(cs, now, o) {
  if (module.exports.seeding) return; // sample data generator writes historical cases on purpose
  o = o || {}; const today = ymd(now);
  if (cs.dod) { const d = parseDate(cs.dod, 'date of death'); if (d > today) throw new AppError(400, 'DOD_FUTURE', 'The date of death cannot be in the future.'); }
  const fa = cs.funeral_at ? parseTime(cs.funeral_at, 'funeral date and time') : null;
  if (fa != null) {
    if (!o.amend && fa < now - PAST_TOLERANCE) throw new AppError(400, 'PAST_DATE', 'The funeral date and time is more than 14 days in the past.');
    if (cs.dod && fa < at(parseDate(cs.dod, 'date of death'))) throw new AppError(400, 'FUNERAL_BEFORE_DEATH', 'The funeral cannot be before the date of death.');
    if (o.amend && o.registered && fa < o.registered - 30 * DAY) throw new AppError(400, 'PAST_DATE', 'The funeral date is more than 30 days before the case was registered.');
  }
  const ca = cs.collect_at ? parseTime(cs.collect_at, 'collection time') : null;
  if (ca != null && ca < now - PAST_TOLERANCE) throw new AppError(400, 'PAST_DATE', 'The collection time is more than 14 days in the past.');
  if (ca != null && fa != null && fa < ca) throw new AppError(400, 'FUNERAL_BEFORE_COLLECTION', 'The funeral is planned before the collection.');
  if (cs.contract_no && !D.one('SELECT no FROM contracts WHERE no=?', String(cs.contract_no))) throw new AppError(400, 'CONTRACT_NOT_FOUND', 'Contract ' + cs.contract_no + ' was not found in the contract system.');
  [['deceased', 200], ['contact', 500], ['instructions', 2000]].forEach(([k, n]) => { if (cs[k] != null && String(cs[k]).length > n) throw new AppError(400, 'TOO_LONG', k[0].toUpperCase() + k.slice(1) + ' is too long (maximum ' + n + ' characters).'); });
}
/* Minutes from the run's departure (its planned start) until it arrives at `dest`, driving and waiting; null if it never goes there. */
function minutesToReach(legs, dest) { let t = 0; for (const l of legs) { t += F.legEst(l.from_loc, l.to_loc).min; if (l.to_loc === dest) return t; t += l.wait_min || 0; } return null; }
const ceremonyBuffer = () => +D.setting('ceremony_buffer_min', 15); // cortège vehicles are in place this long before the ceremony starts
/** Build the proposed operation (missions → runs → legs) from a template and the case details. */
function generate(templateId, cs, opts) {
  opts = opts || {}; const t = D.one('SELECT * FROM templates WHERE id=? AND active=1', templateId); if (!t) throw new AppError(400, 'TEMPLATE', 'Unknown template');
  const def = JSON.parse(t.definition), base = nearestBase(cs.loc_deceased || cs.funeral_home, cs.branch_id);
  const P = { $base: base, $deceased: cs.loc_deceased, $funeralHome: cs.funeral_home, $ceremony: cs.ceremony, $cemetery: cs.cemetery };
  checkCase(cs, opts.now || Date.now());
  const now = opts.now || Date.now(), collectAt = cs.collect_at ? parseTime(cs.collect_at, 'collection time') : Math.ceil((now + 45 * MIN) / (15 * MIN)) * 15 * MIN;
  const funeralAt = cs.funeral_at ? parseTime(cs.funeral_at, 'funeral date and time') : null;
  const missions = [];
  for (const md of def.missions) {
    if (md.needs && md.needs.some(k => !P[k])) continue;
    const anchor = md.anchor === 'funeral' ? funeralAt : collectAt; if (md.anchor === 'funeral' && !funeralAt) continue;
    const runs = md.runs.map((rd, i) => {
      const legs = rd.legs.map(l => ({ from_loc: P[l[0]] || l[0], to_loc: P[l[1]] || l[1], wait_min: (l[2] || {}).wait || 0, needs_collection: !!(l[2] || {}).collect, needs_handover: !!(l[2] || {}).handover })).filter(l => l.from_loc && l.to_loc && l.from_loc !== l.to_loc);
      const prep = rd.prep || 15; let start = anchor + (rd.offset || 0) * MIN; // planned start = departure from the base (preparation is before it)
      // cortège: the template's offset is a minimum lead time; the run starts early enough to reach the ceremony before it begins
      if (md.anchor === 'funeral' && P.$ceremony) { const toCer = minutesToReach(legs, P.$ceremony); if (toCer != null) start = Math.min(start, Math.floor((funeralAt - (ceremonyBuffer() + toCer) * MIN) / (5 * MIN)) * 5 * MIN); }
      return { role: rd.role, required_categories: rd.cats, required_staff: rd.staff, passengers: rd.passengers || 0, prep_min: prep, clean_min: rd.clean || 20, planned_start: localIso(start), optional: !!rd.optional, legs, vehicle_id: null, staff: [] };
    }).filter(r => r.legs.length);
    missions.push({ kind: md.kind, name: md.name, priority: md.priority || (def.emergency ? 'Emergency' : 'Normal'), runs });
  }
  return { template: t.id, service_type: t.service_type, budget: t.budget, missions };
}
/** Insert case + missions + runs + legs + staff. Must be called inside a transaction. */
function insertOperation(ctx, p) {
  const cs = p.case || {}, now = ctx.now;
  const existing = cs.id && D.one('SELECT * FROM cases WHERE id=?', cs.id);
  const branch = D.one('SELECT * FROM branches WHERE id=?', existing ? existing.branch_id : str(cs.branch_id, 'Branch')); if (!branch) throw new AppError(400, 'BRANCH', 'Unknown branch');
  ctx.scope(branch.id, branch.entity_id, 'this branch');
  let caseId = cs.id || null;
  if (!caseId) {
    checkCase(cs, now);
    const deceased = str(cs.deceased, 'Name of deceased', { max: 200 });
    caseId = D.nextNo('case:' + ymd(now).slice(0, 4), 'FC-' + ymd(now).slice(0, 4) + '-', 4);
    const internal = 'DID-' + require('crypto').randomBytes(4).toString('hex').toUpperCase();
    D.insert('cases', { id: caseId, contract_no: cs.contract_no || null, contractual: cs.contract_no ? 1 : 0, deceased, internal_ref: internal, dod: cs.dod || null, registered: now, contact: cs.contact || null, coordinator_id: cs.coordinator_id || null,
      branch_id: branch.id, entity_id: branch.entity_id, service_type: str(cs.service_type, 'Service type'), loc_deceased: cs.loc_deceased || null, funeral_home: cs.funeral_home || null, ceremony: cs.ceremony || null, cemetery: cs.cemetery || null,
      funeral_at: cs.funeral_at ? parseTime(cs.funeral_at, 'funeral date/time') : null, instructions: cs.instructions || null, status: 'Planned', template_id: p.template || null, budget: p.budget || null, created_by: ctx.user.username, client_type: cs.client_type || (cs.contract_no ? 'Scheme' : 'Invoice'), intake_status: 'Active', activated_at: now, activated_by: ctx.user.username });
    D.audit(ctx, 'Funeral case', caseId, 'Created (funeral operation wizard)', null, { contract: cs.contract_no || null, service: cs.service_type });
  } else { const c = D.one('SELECT * FROM cases WHERE id=?', caseId); if (!c) throw new AppError(404, 'NOT_FOUND', 'Case not found'); ctx.scope(c.branch_id, c.entity_id); }
  const created = [];
  for (const md of p.missions || []) {
    const runs = (md.runs || []).filter(r => !r.skip); if (!runs.length) continue;
    const mid = D.nextNo('mission:' + ymd(now).slice(0, 4), 'M-' + ymd(now).slice(0, 4) + '-', 5);
    D.insert('missions', { id: mid, case_id: caseId, kind: str(md.kind, 'Mission type'), name: md.name || md.kind, priority: md.priority || 'Normal', status: 'Planned', branch_id: branch.id, entity_id: branch.entity_id, required_runs: runs.length, instructions: md.instructions || null, created_by: ctx.user.username, created_at: now });
    runs.forEach((rd, i) => {
      const id = mid + '-R' + (i + 1);
      const start = parseTime(rd.planned_start, 'planned start of run ' + (i + 1));
      if (!module.exports.seeding && start < now - PAST_TOLERANCE) throw new AppError(400, 'PAST_DATE', 'Run ' + (i + 1) + ' starts more than 14 days in the past (' + localIso(start).replace('T', ' ') + ').');
      if (!rd.legs || !rd.legs.length) throw new AppError(400, 'NO_ROUTE', 'Run ' + (i + 1) + ' of ' + md.name + ' has no route.');
      D.insert('runs', { id, mission_id: mid, seq: i + 1, role: rd.role || null, vehicle_id: rd.vehicle_id || null, status: 'Planned', planned_start: start, planned_end: start + HR, prep_min: num(rd.prep_min == null ? 15 : rd.prep_min, 'preparation', { min: 0, max: 240 }), clean_min: num(rd.clean_min == null ? 20 : rd.clean_min, 'cleaning', { min: 0, max: 240 }),
        required_staff: num(rd.required_staff || 1, 'required staff', { min: 1, max: 30 }), passengers: num(rd.passengers || 0, 'passengers', { min: 0, max: 60 }), required_categories: JSON.stringify(rd.required_categories || []), needs_collection: rd.legs.some(l => l.needs_collection) ? 1 : 0, needs_handover: rd.legs.some(l => l.needs_handover) ? 1 : 0, flags: '[]' });
      rd.legs.forEach((l, j) => { if (!D.one('SELECT id FROM locations WHERE id=?', l.from_loc) || !D.one('SELECT id FROM locations WHERE id=?', l.to_loc)) throw new AppError(400, 'LOCATION', 'Unknown location on run ' + (i + 1)); D.insert('legs', { id: id + '-L' + (j + 1), run_id: id, seq: j + 1, from_loc: l.from_loc, to_loc: l.to_loc, wait_min: num(l.wait_min || 0, 'waiting time', { min: 0, max: 600 }), needs_collection: l.needs_collection ? 1 : 0, needs_handover: l.needs_handover ? 1 : 0, status: 'Planned' }); });
      const end = O.recalcLegs(id);
      (rd.staff || []).forEach(s => { if (!s.emp_id) return; D.insert('run_staff', { id: id + '-' + s.emp_id, run_id: id, emp_id: s.emp_id, role: s.role || 'Funeral assistant', planned_from: start - (rd.prep_min == null ? 15 : +rd.prep_min) * MIN, planned_to: end + D.one('SELECT clean_min FROM runs WHERE id=?', id).clean_min * MIN, status: 'Assigned' }); });
      O.syncBookings(id); // database-level conflict control
      created.push(id);
    });
    const span = D.one('SELECT MIN(planned_start) a, MAX(planned_end) b FROM runs WHERE mission_id=?', mid); D.update('missions', mid, { planned_start: span.a, planned_end: span.b });
  }
  return { caseId, runs: created };
}
function preview(ctx, p) {
  let result;
  try { D.tx(() => { const r = insertOperation(ctx, p); result = { runs: r.runs.map(id => runSummary(id, true)) }; throw ROLLBACK; }); }
  catch (e) { if (e !== ROLLBACK) { if (e.code === 'BOOKING_CONFLICT') return { ok: false, error: e.message, conflicts: e.details }; throw e; } }
  result.ok = result.runs.every(r => r.eligibility.ok); result.estimatedTotal = round2(result.runs.reduce((s, r) => s + r.cost.total, 0)); return result;
}
function runSummary(id, withElig) {
  const r = D.one('SELECT * FROM runs WHERE id=?', id), legs = D.all('SELECT * FROM legs WHERE run_id=? ORDER BY seq', id), staff = D.all('SELECT s.*, e.name FROM run_staff s JOIN employees e ON e.id=s.emp_id WHERE s.run_id=?', id);
  const out = { id, role: r.role, vehicle: r.vehicle_id, status: r.status, planned_start: r.planned_start, planned_end: r.planned_end, legs: legs.map(l => ({ seq: l.seq, from: l.from_loc, to: l.to_loc, km: l.km_est, min: l.min_est, wait: l.wait_min, dep: l.planned_dep, arr: l.planned_arr, collect: !!l.needs_collection, handover: !!l.needs_handover })), staff: staff.map(s => ({ emp: s.emp_id, name: s.name, role: s.role })) };
  if (withElig) { out.eligibility = O.eligibility(id, { phase: 'plan' }); out.cost = C.computeRun(id); }
  return out;
}
/** Commit the operation. If assignments are complete, staff are notified for acknowledgement; dispatch follows acknowledgement. */
function commit(ctx, p) {
  return D.tx(() => {
    const r = insertOperation(ctx, p), issues = [];
    if (p.assign) for (const id of r.runs) { const e = O.eligibility(id, { phase: 'plan', now: ctx.now }); if (!e.ok) issues.push({ run: id, blocks: e.blocks }); }
    if (issues.length) throw new AppError(409, 'NOT_ELIGIBLE', 'The operation cannot be assigned: ' + issues.map(i => i.run + ': ' + i.blocks.map(b => b.msg).join(' ')).join(' | '), { issues });
    if (p.assign) for (const id of r.runs) { O.transition(ctx, id, 'Assigned'); O.transition(ctx, id, 'Awaiting Acknowledgement'); }
    D.all('SELECT DISTINCT mission_id FROM runs WHERE id IN (' + r.runs.map(() => '?').join(',') + ')', ...r.runs).forEach(m => O.missionStatus(m.mission_id, ctx));
    sse.change('case', r.caseId); return r;
  });
}
/** Ranked alternative vehicles and employees for a run (used by the wizard, overrun impact and replacements). */
function alternatives(ctx, runId, opts) {
  opts = opts || {}; const r = D.one('SELECT * FROM runs WHERE id=?', runId), firstLoc = O.firstLoc(runId) && D.one('SELECT * FROM locations WHERE id=?', O.firstLoc(runId));
  const vehicles = [], staff = [];
  const cats = D.J(r.required_categories, []);
  for (const v of D.all("SELECT * FROM vehicles WHERE status='Active'")) {
    if (cats.length && !cats.includes(v.category)) continue;
    let e; try { D.tx(() => { D.update('runs', runId, { vehicle_id: v.id }); D.run("UPDATE bookings SET active=0 WHERE ref_type='run' AND ref_id=?", runId); e = O.eligibility(runId, { phase: opts.phase || 'plan', now: ctx.now }); throw ROLLBACK; }); } catch (x) { if (x !== ROLLBACK) throw x; }
    const vb = e.blocks.filter(b => b.res === v.id || ['NO_VEHICLE', 'CAPACITY', 'UNSUITABLE_VEHICLE', 'EV_RANGE', 'EV_BATTERY_UNKNOWN', 'DRIVER_NOT_AUTHORISED'].includes(b.code));
    const pos = v.pos_lat != null ? v : null, km = pos && firstLoc ? round2(require('../util').hav({ lat: v.pos_lat, lng: v.pos_lng }, firstLoc) * 1.35) : null;
    vehicles.push({ id: v.id, reg: v.reg, category: v.category, power: v.power, current: v.id === r.vehicle_id, eligible: !vb.length, blocks: vb.map(b => b.msg), kmToStart: km, position: F.position(v, ctx.now).kind });
  }
  vehicles.sort((a, b) => (b.eligible - a.eligible) || ((a.kmToStart == null ? 999 : a.kmToStart) - (b.kmToStart == null ? 999 : b.kmToStart)));
  const v = r.vehicle_id && D.one('SELECT * FROM vehicles WHERE id=?', r.vehicle_id);
  const assigned = D.all('SELECT emp_id FROM run_staff WHERE run_id=? AND released_at IS NULL', runId).map(x => x.emp_id);
  const driverAssigned = D.one("SELECT emp_id FROM run_staff WHERE run_id=? AND role='Driver' AND released_at IS NULL", runId);
  const T = require('./time');
  for (const e of D.all('SELECT * FROM employees WHERE active=1')) {
    const roles = D.J(e.roles, []); if (!roles.some(x => /Driver|assistant|leader|bearer/i.test(x))) continue;
    const probe = role => { let el; try { D.tx(() => { D.run('DELETE FROM run_staff WHERE run_id=? AND emp_id=?', runId, e.id); if (role === 'Driver') D.run("DELETE FROM run_staff WHERE run_id=? AND role='Driver'", runId); D.insert('run_staff', { id: runId + '-probe-' + e.id, run_id: runId, emp_id: e.id, role, planned_from: Math.max(r.planned_start, opts.from || 0), planned_to: r.planned_end + r.clean_min * MIN, status: 'Assigned' }); el = O.eligibility(runId, { phase: 'plan', now: ctx.now }); throw ROLLBACK; }); } catch (x) { if (x !== ROLLBACK) throw x; } return el.blocks.filter(b => b.res === e.id).map(b => b.msg); };
    const asDriver = roles.includes('Driver') ? probe('Driver') : null, asStaff = probe('Funeral assistant');
    const role = opts.role === 'Driver' && asDriver ? 'Driver' : opts.role && opts.role !== 'Driver' ? opts.role : (asDriver && (!driverAssigned || driverAssigned.emp_id === e.id) ? 'Driver' : 'Funeral assistant');
    if (opts.role === 'Driver' && !asDriver) continue;
    const blocks = role === 'Driver' ? asDriver : asStaff;
    // expected overtime of this assignment, from the employee's own schedule
    let otMin = 0; try { const c = T.classifyIntervals(e.id, [{ a: r.planned_start, b: r.planned_end, breaks: [{ a: 0, b: 0 }] }]); otMin = c.pieces.filter(p => p.cat !== 'normal').reduce((s, p) => s + p.min, 0); } catch (x) { }
    staff.push({ id: e.id, name: e.name, roles, role, assigned: assigned.includes(e.id), eligible: !blocks.length, blocks, driverEligible: !!asDriver && !asDriver.length, driverBlocks: asDriver || ['Not an authorised driver'], staffEligible: !asStaff.length, staffBlocks: asStaff, expectedOvertimeMin: Math.round(otMin) });
  }
  staff.sort((a, b) => (b.eligible - a.eligible) || (a.expectedOvertimeMin - b.expectedOvertimeMin));
  return { vehicles, staff };
}
function reAck(ctx, runId, why) {
  const r = D.one('SELECT * FROM runs WHERE id=?', runId);
  if (['Awaiting Acknowledgement', 'Confirmed', 'Dispatched'].includes(r.status)) {
    D.run('UPDATE run_staff SET ack_at=NULL, status=? WHERE run_id=? AND released_at IS NULL', 'Assigned', runId);
    D.update('runs', runId, { status: 'Awaiting Acknowledgement' });
    D.audit(ctx, 'Run', runId, 'Re-acknowledgement required', { status: r.status }, { status: 'Awaiting Acknowledgement' }, why);
  }
  D.all('SELECT * FROM run_staff WHERE run_id=? AND released_at IS NULL', runId).forEach(s => O.notifyEmp(ctx, s.emp_id, 'Assignment amended', 'Run ' + runId + ': ' + why + '. Please acknowledge again.', 'High', 'run:' + runId, 'amend:' + runId + ':' + s.emp_id + ':' + ctx.now));
}
function guardPlanning(r) { if (!PLANNING.includes(r.status)) throw new AppError(409, 'RUN_LOCKED', 'Run ' + r.id + ' is ' + r.status + '; use the replacement workflow for runs that have started.'); }
function assignVehicle(ctx, runId, vehicleId) {
  return D.tx(() => {
    const r = R.getRun(runId); guardPlanning(r); const v = D.one('SELECT * FROM vehicles WHERE id=?', vehicleId); if (!v) throw new AppError(404, 'NOT_FOUND', 'Vehicle not found');
    D.update('runs', runId, { vehicle_id: vehicleId }); O.syncBookings(runId);
    const e = O.eligibility(runId, { phase: 'plan', now: ctx.now }), vb = e.blocks.filter(b => b.res === vehicleId || ['CAPACITY', 'UNSUITABLE_VEHICLE'].includes(b.code));
    if (vb.length) throw new AppError(409, 'NOT_ELIGIBLE', 'Cannot assign ' + vehicleId + ': ' + vb.map(b => b.msg).join(' '), { issues: vb });
    D.audit(ctx, 'Run', runId, 'Vehicle assigned', { vehicle: r.vehicle_id }, { vehicle: vehicleId });
    if (r.vehicle_id && r.vehicle_id !== vehicleId) reAck(ctx, runId, 'vehicle changed to ' + vehicleId);
    R.changed(r); return e;
  });
}
function assignStaff(ctx, runId, empId, role) {
  return D.tx(() => {
    const r = R.getRun(runId); guardPlanning(r); if (!D.one('SELECT id FROM employees WHERE id=? AND active=1', empId)) throw new AppError(404, 'NOT_FOUND', 'Employee not found');
    if (D.one('SELECT id FROM run_staff WHERE run_id=? AND emp_id=? AND released_at IS NULL', runId, empId)) throw new AppError(409, 'DUPLICATE', 'Already assigned to this run.');
    if (!['Driver', 'Funeral assistant', 'Team leader', 'Bearer'].includes(role)) throw new AppError(400, 'ROLE', 'Invalid role');
    D.run('DELETE FROM run_staff WHERE run_id=? AND emp_id=? AND released_at IS NOT NULL AND joined_at IS NULL', runId, empId);
    D.insert('run_staff', { id: runId + '-' + empId + (D.one('SELECT id FROM run_staff WHERE id=?', runId + '-' + empId) ? '-' + Date.now().toString(36) : ''), run_id: runId, emp_id: empId, role, planned_from: O.crewFrom(r), planned_to: r.planned_end + r.clean_min * MIN, status: 'Assigned' });
    O.syncBookings(runId);
    const e = O.eligibility(runId, { phase: 'plan', now: ctx.now }), eb = e.blocks.filter(b => b.res === empId || b.code === 'MULTIPLE_DRIVERS');
    if (eb.length) throw new AppError(409, 'NOT_ELIGIBLE', eb.map(b => b.msg).join(' '), { issues: eb });
    D.audit(ctx, 'Run', runId, 'Employee assigned', null, { emp: empId, role });
    if (!['Draft', 'Planned', 'Assigned'].includes(r.status)) { O.notifyEmp(ctx, empId, 'New assignment', 'Run ' + runId + ' · report ' + localIso(r.planned_start - 30 * MIN).replace('T', ' '), 'High', 'run:' + runId, 'assign:' + runId + ':' + empId + ':' + r.planned_start); if (r.status !== 'Awaiting Acknowledgement') { D.update('runs', runId, { status: 'Awaiting Acknowledgement' }); } }
    R.changed(r, [empId]); return e;
  });
}
function removeStaff(ctx, runId, empId, reason) {
  return D.tx(() => {
    const r = R.getRun(runId); guardPlanning(r); const s = D.one('SELECT * FROM run_staff WHERE run_id=? AND emp_id=? AND released_at IS NULL', runId, empId); if (!s) throw new AppError(404, 'NOT_FOUND', 'Not assigned');
    D.run('DELETE FROM run_staff WHERE id=?', s.id); O.syncBookings(runId);
    D.audit(ctx, 'Run', runId, 'Employee removed', { emp: empId }, null, reason); O.notifyEmp(ctx, empId, 'Assignment cancelled', 'You have been released from run ' + runId + (reason ? ': ' + reason : ''), 'High', 'run:' + runId);
    R.changed(r, [empId]);
  });
}
/** Reschedule (also used by calendar drag-and-drop). Funeral timings already confirmed with the family require a reason. */
function reschedule(ctx, runId, newStart, opts) {
  opts = opts || {};
  return D.tx(() => {
    const r = R.getRun(runId); guardPlanning(r); const ms = parseTime(newStart, 'new start');
    const m = D.one('SELECT * FROM missions WHERE id=?', r.mission_id), c = m.case_id && D.one('SELECT * FROM cases WHERE id=?', m.case_id);
    if (m.kind === 'Funeral' && c && c.funeral_at && !opts.reason) throw new AppError(400, 'REASON_REQUIRED', 'This run is part of a confirmed funeral timing. Enter the reason for the change.');
    if (ms < ctx.now - PAST_TOLERANCE) throw new AppError(400, 'PAST_DATE', 'The new start time is more than 14 days in the past.');
    const before = { start: r.planned_start, vehicle: r.vehicle_id };
    D.update('runs', runId, { planned_start: ms }); O.recalcLegs(runId, r.planned_start);
    if (opts.vehicleId && opts.vehicleId !== r.vehicle_id) D.update('runs', runId, { vehicle_id: opts.vehicleId });
    if (opts.fromEmp && opts.toEmp) { const s = D.one('SELECT * FROM run_staff WHERE run_id=? AND emp_id=? AND released_at IS NULL', runId, opts.fromEmp); if (!s) throw new AppError(404, 'NOT_FOUND', 'Employee not on this run'); D.update('run_staff', s.id, { emp_id: opts.toEmp, ack_at: null }); }
    O.syncBookings(runId);
    const e = O.eligibility(runId, { phase: 'plan', now: ctx.now }); if (!e.ok && r.status !== 'Planned' && r.status !== 'Draft') throw new AppError(409, 'NOT_ELIGIBLE', 'Change rejected: ' + e.blocks.map(b => b.msg).join(' '), { issues: e.blocks });
    if (!e.ok) { const crit = e.blocks.filter(b => !['NO_VEHICLE', 'NO_DRIVER', 'STAFF_SHORT'].includes(b.code)); if (crit.length) throw new AppError(409, 'NOT_ELIGIBLE', 'Change rejected: ' + crit.map(b => b.msg).join(' '), { issues: crit }); }
    const span = D.one('SELECT MIN(planned_start) a, MAX(planned_end) b FROM runs WHERE mission_id=?', m.id); D.update('missions', m.id, { planned_start: span.a, planned_end: span.b });
    D.audit(ctx, 'Run', runId, opts.source === 'calendar' ? 'Rescheduled (calendar drag-and-drop)' : 'Rescheduled', before, { start: ms, vehicle: opts.vehicleId || r.vehicle_id, from: opts.fromEmp, to: opts.toEmp }, opts.reason);
    if (opts.fromEmp && opts.toEmp) O.notifyEmp(ctx, opts.fromEmp, 'Assignment cancelled', 'Run ' + runId + ' reassigned', 'High', 'run:' + runId);
    reAck(ctx, runId, 'new time ' + localIso(ms).replace('T', ' '));
    R.changed(r); return { ok: true, eligibility: e };
  });
}
/** Breakdown replacement: the original run stays suspended where it stopped; a separate run continues from that point. */
function replaceRun(ctx, runId, p) {
  return D.tx(() => {
    const r = R.getRun(runId); if (r.status === 'In Progress') R.suspend(ctx, runId, { reason: str(p.reason, 'Reason'), category: p.category || 'Breakdown', gps: p.gps });
    const o = R.getRun(runId); if (o.status !== 'Suspended') throw new AppError(409, 'INVALID_STATUS', 'Only a suspended (or in-progress) run can be replaced.');
    const legs = R.legsOf(runId), next = legs.filter(l => !l.actual_arr);
    if (!next.length) throw new AppError(409, 'NOTHING_LEFT', 'All destinations were reached; no replacement route is needed.');
    // starting point: measured breakdown position, else the last confirmed stop (labelled as such)
    let fromLoc;
    if (o.suspend_lat != null) { fromLoc = rid('LOC'); D.insert('locations', { id: fromLoc, name: 'Breakdown point — ' + runId + ' (GPS)', type: 'Incident location', lat: o.suspend_lat, lng: o.suspend_lng, geofence_m: 100 }); }
    else { const done = legs.filter(l => l.actual_arr); fromLoc = done.length ? done[done.length - 1].to_loc : legs[0].from_loc; }
    const id = r.mission_id + '-R' + (D.one('SELECT MAX(seq) s FROM runs WHERE mission_id=?', r.mission_id).s + 1), start = Math.max(ctx.now, o.suspended_at) + 5 * MIN;
    D.insert('runs', { id, mission_id: r.mission_id, seq: D.one('SELECT MAX(seq) s FROM runs WHERE mission_id=?', r.mission_id).s + 1, role: (r.role || 'Vehicle') + ' (replacement)', vehicle_id: str(p.vehicleId, 'Replacement vehicle'), status: 'Planned', planned_start: start, planned_end: start + HR, prep_min: 5, clean_min: r.clean_min,
      required_staff: r.required_staff, passengers: r.passengers, required_categories: r.required_categories, needs_collection: next.some(l => l.needs_collection) ? 1 : 0, needs_handover: next.some(l => l.needs_handover) ? 1 : 0, replaces_run: runId, flags: '[]' });
    const pts = [fromLoc].concat(next.map(l => l.to_loc));
    next.forEach((l, j) => D.insert('legs', { id: id + '-L' + (j + 1), run_id: id, seq: j + 1, from_loc: pts[j], to_loc: pts[j + 1], wait_min: l.wait_min, needs_collection: l.needs_collection, needs_handover: l.needs_handover, status: 'Planned' }));
    const end = O.recalcLegs(id);
    // release the original team at the suspension time; those continuing join the replacement
    const cont = new Set([str(p.driverId, 'Replacement driver')].concat(p.staffIds || []));
    D.all('SELECT * FROM run_staff WHERE run_id=? AND released_at IS NULL', runId).forEach(s => {
      D.update('run_staff', s.id, { released_at: Math.max(o.suspended_at, s.joined_at || o.suspended_at), release_reason: 'Run suspended — ' + o.suspend_reason, left_at: s.left_at || o.suspended_at, status: 'Released' });
      if (s.joined_at) O.generateTimeEntries(runId, s.emp_id, 'Released at suspension');
    });
    [...cont].forEach(e => D.insert('run_staff', { id: id + '-' + e, run_id: id, emp_id: e, role: e === p.driverId ? 'Driver' : 'Funeral assistant', planned_from: start, planned_to: end + r.clean_min * MIN, status: 'Assigned' }));
    O.syncBookings(runId); O.syncBookings(id);
    O.requireEligible(id, { phase: 'plan', now: ctx.now }, 'Replacement assignment');
    O.transition(ctx, id, 'Assigned'); O.transition(ctx, id, 'Awaiting Acknowledgement');
    const inc = D.one('SELECT id FROM incidents WHERE run_id=? ORDER BY at DESC LIMIT 1', runId); if (inc) D.update('incidents', inc.id, { replacement_run_id: id });
    D.audit(ctx, 'Run', runId, 'Replacement run created', null, { replacement: id, vehicle: p.vehicleId, driver: p.driverId });
    O.missionStatus(r.mission_id, ctx); R.changed(r); return { replacement: id };
  });
}
/** Employee replacement during a run: the original employee's time stops at release; the replacement has their own record. */
function replaceEmployee(ctx, runId, empId, newEmpId, reason) {
  return D.tx(() => {
    const r = R.getRun(runId), s = D.one('SELECT * FROM run_staff WHERE run_id=? AND emp_id=? AND released_at IS NULL', runId, empId); if (!s) throw new AppError(404, 'NOT_FOUND', 'Employee not active on this run');
    str(reason, 'Reason'); const now = ctx.now;
    D.update('run_staff', s.id, { released_at: now, release_reason: reason, left_at: s.joined_at ? (s.left_at || now) : null, status: 'Released' });
    if (s.joined_at) O.generateTimeEntries(runId, empId, 'Released during run');
    D.insert('run_staff', { id: runId + '-' + newEmpId + '-' + now.toString(36), run_id: runId, emp_id: newEmpId, role: s.role, planned_from: Math.max(now, s.planned_from), planned_to: Math.max(r.planned_end + r.clean_min * MIN, Math.max(now, s.planned_from) + HR), status: 'Assigned' });
    if (['Confirmed', 'Dispatched'].includes(r.status)) D.update('runs', runId, { status: 'Awaiting Acknowledgement' }); // the new team member must acknowledge before dispatch
    O.syncBookings(runId);
    const e = O.eligibility(runId, { phase: 'plan', now }), eb = e.blocks.filter(b => b.res === newEmpId); if (eb.length) throw new AppError(409, 'NOT_ELIGIBLE', eb.map(b => b.msg).join(' '));
    O.notifyEmp(ctx, newEmpId, r.status === 'In Progress' ? 'Urgent assignment' : 'New assignment', r.status === 'In Progress' ? 'Join run ' + runId + ' now (replacement)' : 'You replace a colleague on run ' + runId + '. Please acknowledge.', 'High', 'run:' + runId);
    O.notifyEmp(ctx, empId, 'Released from run', 'You have been released from run ' + runId + ': ' + reason, 'High', 'run:' + runId);
    D.audit(ctx, 'Run', runId, 'Employee replaced', { emp: empId }, { emp: newEmpId }, reason); R.changed(r, [empId, newEmpId]);
  });
}
/** Supervisor approval of a completed run. Approval verifies odometer readings and locks an approved cost version. */
function approveRun(ctx, runId, p) {
  p = p || {};
  return D.tx(() => {
    const r = R.getRun(runId);
    if (!(r.status === 'Completed' || r.status === 'Suspended')) throw new AppError(409, 'INCOMPLETE', 'Only completed (or suspended and replaced) runs can be approved. Current status: ' + r.status + '.');
    if (r.status === 'Suspended' && !D.one('SELECT id FROM runs WHERE replaces_run=?', runId)) throw new AppError(409, 'INCOMPLETE', 'A suspended run can only be approved once its replacement exists.');
    const flags = D.J(r.flags, []); if (flags.length && !(p.note && p.note.trim())) throw new AppError(400, 'EXPLANATION_REQUIRED', 'This run has review flags (' + flags.join('; ') + '). Enter the supervisor explanation.');
    // time confirmations entered by the supervisor for staff without mobile records
    (p.times || []).forEach(t => { const s = D.one('SELECT * FROM run_staff WHERE run_id=? AND emp_id=?', runId, t.emp_id); if (!s) return; const j = parseTime(t.joined_at, 'joined'), l = parseTime(t.left_at, 'left'); if (l <= j) throw new AppError(400, 'INVALID_TIME', 'Left must be after joined'); D.update('run_staff', s.id, { joined_at: j, left_at: s.released_at ? Math.min(l, s.released_at) : l, time_confirmed_by: ctx.user.username }); O.generateTimeEntries(runId, t.emp_id, 'Supervisor-confirmed participation'); });
    const noTime = D.all('SELECT s.*, e.name FROM run_staff s JOIN employees e ON e.id=s.emp_id WHERE s.run_id=? AND (s.joined_at IS NULL OR COALESCE(s.left_at, s.released_at) IS NULL)', runId).filter(s => !(s.released_at && !s.joined_at));
    if (noTime.length) throw new AppError(409, 'TIME_MISSING', 'Participation times missing for ' + noTime.map(s => s.name).join(', ') + '. Confirm their joining and leaving times.', { staff: noTime.map(s => s.emp_id) });
    for (const oid of [r.odo_start_id, r.odo_end_id].filter(Boolean)) { const o = D.one('SELECT * FROM odometer WHERE id=?', oid); if (o.status === 'Rejected') throw new AppError(409, 'ODOMETER_REJECTED', 'A run odometer reading was rejected; enter a corrected reading first.'); if (D.J(o.flags, []).length && o.status === 'Pending') throw new AppError(409, 'ODOMETER_REVIEW', 'Odometer reading ' + o.km + ' km is flagged (' + D.J(o.flags, []).join('; ') + ') and must be reviewed in Fleet › Odometer first.'); }
    if (r.status === 'Completed' && (!r.odo_start_id || !r.odo_end_id)) throw new AppError(409, 'ODOMETER_MISSING', 'Starting and ending odometer readings are required.');
    [r.odo_start_id, r.odo_end_id].filter(Boolean).forEach(oid => { const o = D.one('SELECT * FROM odometer WHERE id=?', oid); if (o.status === 'Pending') D.update('odometer', oid, { status: 'Verified', reviewed_by: ctx.user.username, reviewed_at: ctx.now, review_note: 'Verified with run approval ' + runId }); });
    D.update('runs', runId, { supervisor_note: p.note || null });
    const cost = C.approveRunCost(ctx, runId, p.reapprovalReason);
    D.update('runs', runId, { status: 'Approved', approved_by: ctx.user.username, approved_at: ctx.now });
    D.audit(ctx, 'Run', runId, 'Run approved', { status: r.status }, { status: 'Approved', cost: cost.total }, p.note);
    O.missionStatus(r.mission_id, ctx); R.changed(r); return { cost };
  });
}
function closeMission(ctx, missionId, note) {
  return D.tx(() => {
    const m = D.one('SELECT * FROM missions WHERE id=?', missionId); if (!m) throw new AppError(404, 'NOT_FOUND', 'Mission not found');
    const runs = D.all('SELECT * FROM runs WHERE mission_id=?', missionId);
    const open = runs.filter(r => !(['Approved', 'Cancelled'].includes(r.status) || (r.status === 'Suspended' && runs.some(x => x.replaces_run === r.id && x.status === 'Approved'))));
    if (open.length) throw new AppError(409, 'MISSION_INCOMPLETE', 'Mission cannot be closed: runs not approved or resolved — ' + open.map(r => r.id + ' (' + r.status + ')').join(', ') + '.');
    const missing = D.all("SELECT l.*, r.id rid FROM legs l JOIN runs r ON r.id=l.run_id WHERE r.mission_id=? AND r.status='Approved' AND ((l.needs_collection=1 AND NOT EXISTS(SELECT 1 FROM handovers h WHERE h.leg_id=l.id AND h.kind='Collection')) OR (l.needs_handover=1 AND NOT EXISTS(SELECT 1 FROM handovers h WHERE h.leg_id=l.id AND h.kind='Handover')))", missionId);
    const unresolved = missing.filter(l => !runs.some(x => x.replaces_run === l.rid));
    if (unresolved.length) throw new AppError(409, 'CUSTODY_INCOMPLETE', 'Chain-of-custody records missing on ' + unresolved.map(l => l.rid + ' stop ' + l.seq).join(', ') + '.');
    D.update('missions', missionId, { status: 'Closed', closed_at: ctx.now, closed_by: ctx.user.username });
    runs.filter(r => r.status === 'Approved').forEach(r => D.update('runs', r.id, { status: 'Closed' }));
    D.audit(ctx, 'Mission', missionId, 'Mission closed', { status: m.status }, { status: 'Closed' }, note);
    if (m.case_id) O.caseStatus(m.case_id, ctx); sse.change('mission', missionId); return { ok: true };
  });
}
module.exports = { minutesToReach, ceremonyBuffer, checkCase, generate, preview, commit, insertOperation, alternatives, assignVehicle, assignStaff, removeStaff, reschedule, replaceRun, replaceEmployee, approveRun, closeMission, runSummary, nearestBase, reAck };

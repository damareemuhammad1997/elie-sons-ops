'use strict';
/* Vehicle-run actions shared by the ERP and the mobile app. Each action validates the actor, the run status,
   the step sequence and the mandatory controls, and records only what the actor is responsible for. */
const D = require('../db');
const O = require('./ops');
const F = require('./fleet');
const C = require('./costing');
const { ymd, hm, MIN, HR, DAY, AppError, round2, hav, rid, num, str } = require('../util');
/* battery / charge level only exists on electric and plug-in hybrid vehicles; fuel vehicles never record one */
const hasBattery = power => /Electric|Plug-in/i.test(power || '');
const sse = require('../services/sse');
const N = require('../services/notify');

const PRETRIP_ITEMS = ['Tyres', 'Brakes', 'Lights & indicators', 'Fuel or battery level', 'Warning indicators', 'Visible damage', 'Safety equipment', 'Funeral equipment ready', 'Vehicle cleanliness', 'Vehicle documents on board'];
const POSTTRIP_ITEMS = ['Visible damage', 'Warning indicators', 'Tyres', 'Cleaning & sanitation completed', 'Funeral equipment verified & returned', 'Personal effects / documents handed in'];
const ANSWERS = ['Satisfactory', 'Defect identified', 'Critical defect'];

const getRun = id => { const r = D.one('SELECT * FROM runs WHERE id=?', id); if (!r) throw new AppError(404, 'NOT_FOUND', 'Vehicle run ' + id + ' not found'); return r; };
const legsOf = id => D.all('SELECT * FROM legs WHERE run_id=? ORDER BY seq', id);
const staffOf = (runId, empId) => D.one('SELECT * FROM run_staff WHERE run_id=? AND emp_id=?', runId, empId);
function driverOf(runId) { return D.one("SELECT * FROM run_staff WHERE run_id=? AND role='Driver' AND released_at IS NULL", runId); }
function requireDriver(ctx, r, empId) {
  if (ctx.mobile) { const d = driverOf(r.id); if (!d || d.emp_id !== empId) throw new AppError(403, 'NOT_RUN_DRIVER', 'Only the assigned driver can record vehicle-run progress. Supporting staff record their own participation.'); }
  else ctx.write(require('../auth').P.DISPATCH, 'record vehicle-run progress');
}
function requireStatus(r, list, what) { if (!list.includes(r.status)) throw new AppError(409, r.status === 'Cancelled' ? 'RUN_CANCELLED' : 'INVALID_STATUS', what + ' is not possible while the run is ' + r.status + '.'); }
function changed(r, empIds) { sse.change('run', r.id, empIds || D.all('SELECT emp_id FROM run_staff WHERE run_id=?', r.id).map(x => x.emp_id)); sse.change('mission', r.mission_id); }

/** Inspection: every item must be explicitly answered — nothing defaults to satisfactory. A critical defect blocks the vehicle immediately. */
function inspection(ctx, { vehicleId, runId, empId, kind, items, remarks, fileId, at }) {
  const list = kind === 'Post-trip' ? POSTTRIP_ITEMS : PRETRIP_ITEMS;
  if (!items || typeof items !== 'object') throw new AppError(400, 'INSPECTION_INCOMPLETE', 'All inspection items must be answered.');
  const missing = list.filter(i => !ANSWERS.includes(items[i]));
  if (missing.length) throw new AppError(400, 'INSPECTION_INCOMPLETE', 'Every inspection item must be explicitly answered. Not answered: ' + missing.join(', ') + '.');
  const crit = list.filter(i => items[i] === 'Critical defect'), def = list.filter(i => items[i] === 'Defect identified');
  if ((crit.length || def.length) && !(remarks && String(remarks).trim())) throw new AppError(400, 'REMARKS_REQUIRED', 'Describe the defect(s) found.');
  const result = crit.length ? 'Critical defect' : def.length ? 'Defects (non-critical)' : 'Satisfactory';
  const id = rid('IN');
  D.insert('inspections', { id, vehicle_id: vehicleId, run_id: runId || null, emp_id: empId || null, kind, at: at || ctx.now, items: JSON.stringify(items), result, remarks: remarks || null, file_id: fileId || null, device_id: ctx.device || null });
  crit.concat(def).forEach(item => D.insert('defects', { id: rid('DF'), vehicle_id: vehicleId, inspection_id: id, item, severity: crit.includes(item) ? 'Critical' : 'Defect', status: 'Open', reported_at: at || ctx.now, reported_by: empId || ctx.user.username }));
  D.audit(ctx, 'Inspection', vehicleId, kind + ' inspection', null, { result, defects: crit.concat(def) });
  if (crit.length) {
    ['Dispatcher', 'Fleet Manager', 'Operations Manager'].forEach(role => N.notify({ role, title: 'Critical safety defect — ' + vehicleId, body: crit.join(', ') + '. Vehicle blocked from dispatch until cleared by an authorised fleet officer.', prio: 'High', link: 'vehicle:' + vehicleId, dedupe: 'crit:' + id }));
    const active = D.one("SELECT * FROM runs WHERE vehicle_id=? AND status='In Progress'", vehicleId);
    if (active) N.notify({ role: 'Dispatcher', title: 'Unsafe vehicle on an active run', body: active.id + ' — ' + vehicleId + ' reported a critical defect during operation. Arrange a replacement.', prio: 'High', link: 'run:' + active.id, dedupe: 'critrun:' + id });
    D.all("SELECT r.id FROM runs r WHERE r.vehicle_id=? AND r.status IN ('Assigned','Awaiting Acknowledgement','Confirmed','Dispatched')", vehicleId).forEach(x => N.notify({ role: 'Dispatcher', title: 'Replacement vehicle needed', body: x.id + ': ' + vehicleId + ' has a critical defect', prio: 'High', link: 'run:' + x.id, dedupe: 'critrep:' + id + x.id }));
  }
  sse.change('vehicle', vehicleId); return { id, result, defects: crit.concat(def) };
}
function ack(ctx, runId, empId, at) {
  const r = getRun(runId), s = staffOf(runId, empId); if (!s || s.released_at) throw new AppError(403, 'NOT_ASSIGNED', 'You are no longer assigned to this run.');
  requireStatus(r, ['Assigned', 'Awaiting Acknowledgement', 'Confirmed', 'Dispatched'], 'Acknowledgement');
  if (!s.ack_at) D.update('run_staff', s.id, { ack_at: at || ctx.now, status: 'Acknowledged' });
  if (r.status === 'Awaiting Acknowledgement' && !D.one('SELECT id FROM run_staff WHERE run_id=? AND released_at IS NULL AND ack_at IS NULL', runId)) O.transition(ctx, runId, 'Confirmed', 'All assigned staff acknowledged');
  D.audit(ctx, 'Run', runId, 'Assignment acknowledged', null, { emp: empId }); changed(r); return { ok: true };
}
function readiness(ctx, runId, empId, data, at) {
  const r = getRun(runId); requireDriver(ctx, r, empId); requireStatus(r, ['Confirmed', 'Dispatched'], 'Vehicle readiness');
  const res = inspection(ctx, { vehicleId: r.vehicle_id, runId, empId, kind: 'Pre-trip', items: data.items, remarks: data.remarks, fileId: data.fileId, at });
  const pw = (D.one('SELECT power FROM vehicles WHERE id=?', r.vehicle_id) || {}).power || '';
  if (data.batteryPct != null && hasBattery(pw)) { const p = num(data.batteryPct, 'battery %', { min: 0, max: 100 }); D.update('vehicles', r.vehicle_id, { battery_pct: p, battery_at: at || ctx.now, battery_src: 'Driver reading at readiness check' }); }
  const s = staffOf(runId, empId); if (s && !s.joined_at) D.update('run_staff', s.id, { joined_at: at || ctx.now, status: 'On run' });
  changed(r); return res;
}
/** Physical odometer reading — always Pending until reviewed; never replaces the last verified reading automatically. */
function odometerReading(ctx, { vehicleId, km, source, empId, runId, point, at, note, fileId }) {
  km = num(km, 'odometer reading', { min: 0, max: 2e6 });
  const st = F.odometer(vehicleId, at), flags = [];
  if (st.lastVerified && km < st.lastVerified.km) flags.push('Lower than last verified reading (' + st.lastVerified.km + ' km)');
  if (st.estimated != null && km - st.estimated > 500) flags.push('Abnormally high vs estimate (+' + Math.round(km - st.estimated) + ' km)');
  if (point === 'end' && runId) { const r = getRun(runId), s = r.odo_start_id && D.one('SELECT km FROM odometer WHERE id=?', r.odo_start_id); if (s && km < s.km) throw new AppError(400, 'ODO_DECREASING', 'Ending odometer (' + km + ') is lower than the starting odometer (' + s.km + ').'); if (s && km - s.km > Math.max(80, O.runKm(runId) * 3)) flags.push('Run distance ' + Math.round(km - s.km) + ' km is far above the planned ' + Math.round(O.runKm(runId)) + ' km'); }
  const id = rid('OD');
  D.insert('odometer', { id, vehicle_id: vehicleId, at: at || ctx.now, km, source: source || 'Physical reading', emp_id: empId || null, run_id: runId || null, point: point || null, status: 'Pending', flags: JSON.stringify(flags), note: note || null, entered_by: ctx.user.username, file_id: fileId || null });
  if (flags.length) N.notify({ role: 'Fleet Manager', title: 'Odometer reading needs review — ' + vehicleId, body: km + ' km: ' + flags.join('; '), prio: 'Normal', link: 'vehicle:' + vehicleId, dedupe: 'odo:' + id });
  D.audit(ctx, 'Odometer', vehicleId, 'Reading entered (pending verification)', null, { km, point, flags }); sse.change('vehicle', vehicleId);
  return { id, flags };
}
function odoForRun(ctx, runId, empId, point, km, at) {
  const r = getRun(runId); requireDriver(ctx, r, empId);
  requireStatus(r, point === 'start' ? ['Confirmed', 'Dispatched'] : ['In Progress', 'Suspended'], (point === 'start' ? 'Starting' : 'Ending') + ' odometer');
  if (point === 'end' && legsOf(runId).some(l => !l.actual_arr) && r.status !== 'Suspended') throw new AppError(409, 'OUT_OF_SEQUENCE', 'Confirm arrival at every destination before entering the ending odometer.');
  const o = odometerReading(ctx, { vehicleId: r.vehicle_id, km, source: 'Driver — ' + point + ' of run', empId, runId, point, at });
  D.update('runs', runId, point === 'start' ? { odo_start_id: o.id } : { odo_end_id: o.id }); changed(r); return o;
}
function start(ctx, runId, empId, at, deviceId) {
  const r = getRun(runId); requireDriver(ctx, r, empId);
  if (r.status === 'Confirmed') throw new AppError(409, 'NOT_DISPATCHED', 'The run has not been dispatched yet. Contact the dispatcher.');
  requireStatus(r, ['Dispatched'], 'Starting the run');
  const t0 = at || ctx.now, early = r.planned_start - t0;
  if (early > 2 * HR && !D.J(r.flags, []).some(f => /^Early start authorised/.test(f))) throw new AppError(409, 'TOO_EARLY', 'This run is planned for ' + require('../util').localIso(r.planned_start).replace('T', ' ') + '. It cannot be started more than 2 hours early without the dispatcher\'s authorisation.');
  O.requireEligible(runId, { phase: 'start', now: t0 }, 'Start'); // revalidated at the actual time of departure
  const legs = legsOf(runId);
  D.update('runs', runId, { status: 'In Progress', actual_start: at || ctx.now, primary_device: deviceId || null });
  D.update('legs', legs[0].id, { actual_dep: at || ctx.now, status: 'In progress' });
  O.syncBookings(runId);
  D.audit(ctx, 'Run', runId, 'Run started', { status: r.status }, { status: 'In Progress', device: deviceId }); O.missionStatus(r.mission_id, ctx); changed(r);
  return { ok: true, trackingDevice: deviceId };
}
function geoNote(locId, gps, at) {
  const l = D.one('SELECT * FROM locations WHERE id=?', locId);
  if (!gps || gps.lat == null || !Number.isFinite(+gps.lat)) return { method: 'Manual confirmation (no GPS fix)', dist: null };
  const age = gps.at ? Math.abs((at || Date.now()) - gps.at) / MIN : 0, d = hav({ lat: +gps.lat, lng: +gps.lng }, l) * 1000;
  if (age > 5) return { method: 'Manual confirmation (GPS fix ' + Math.round(age) + ' min old)', dist: round2(d) };
  return { method: d <= l.geofence_m + (gps.acc || 0) ? 'Manual confirmation — GPS within geofence (' + Math.round(d) + ' m)' : 'Manual confirmation — GPS ' + (d / 1000).toFixed(1) + ' km from location', dist: round2(d) };
}
function arrive(ctx, runId, empId, seq, at, gps) {
  const r = getRun(runId); requireDriver(ctx, r, empId); requireStatus(r, ['In Progress'], 'Confirming arrival');
  const legs = legsOf(runId), l = legs.find(x => x.seq === seq); if (!l) throw new AppError(409, 'RUN_AMENDED', 'This stop no longer exists on the run (route amended by dispatch).');
  if (!l.actual_dep) throw new AppError(409, 'OUT_OF_SEQUENCE', 'Departure for this leg has not been recorded yet.');
  if (l.actual_arr) return { ok: true, already: true };
  const g = geoNote(l.to_loc, gps, at || ctx.now);
  D.update('legs', l.id, { actual_arr: at || ctx.now, arr_method: g.method, arr_gps_dist_m: g.dist, status: 'Arrived' });
  { // arrival confirmed far from the stop with a fresh GPS fix: flag the run for review and tell the dispatcher
    const loc = D.one('SELECT name, geofence_m FROM locations WHERE id=?', l.to_loc), lim = Math.max(1000, (loc.geofence_m || 150) + 2 * ((gps && gps.acc) || 0));
    if (g.dist != null && g.dist > lim && !/old\)$/.test(g.method)) {
      const fl = D.J(D.one('SELECT flags FROM runs WHERE id=?', runId).flags, []); fl.push('Arrival at ' + loc.name + ' confirmed ' + (g.dist / 1000).toFixed(1) + ' km away'); D.update('runs', runId, { flags: JSON.stringify(fl) });
      N.notify({ role: 'Dispatcher', title: 'Arrival confirmed away from the stop — ' + runId, body: 'Leg ' + seq + ': ' + loc.name + ' confirmed ' + (g.dist / 1000).toFixed(1) + ' km from the location.', prio: 'High', link: 'run:' + runId, dedupe: 'far:' + runId + ':' + seq });
    }
  }
  if (gps && gps.lat != null) setPos(r.vehicle_id, gps, at || ctx.now, 'GPS', 'Phone GPS at arrival');
  else { const loc = D.one('SELECT * FROM locations WHERE id=?', l.to_loc); D.update('vehicles', r.vehicle_id, { pos_lat: loc.lat, pos_lng: loc.lng, pos_at: at || ctx.now, pos_kind: 'Manual confirmation', pos_src: 'Arrival confirmed at ' + loc.name + ' (not GPS-measured)', pos_acc: null }); }
  D.audit(ctx, 'Run', runId, 'Arrival confirmed — leg ' + seq, null, { method: g.method }); changed(r); return { ok: true, method: g.method };
}
function depart(ctx, runId, empId, seq, at) {
  const r = getRun(runId); requireDriver(ctx, r, empId); requireStatus(r, ['In Progress'], 'Departure');
  const legs = legsOf(runId), l = legs.find(x => x.seq === seq), prev = legs.find(x => x.seq === seq - 1);
  if (!l) throw new AppError(409, 'RUN_AMENDED', 'This leg no longer exists on the run.');
  if (!prev || !prev.actual_arr) throw new AppError(409, 'OUT_OF_SEQUENCE', 'Arrival at the previous stop has not been confirmed.');
  if (prev.needs_collection && !D.one("SELECT id FROM handovers WHERE run_id=? AND leg_id=? AND kind='Collection'", runId, prev.id)) throw new AppError(409, 'COLLECTION_REQUIRED', 'Verify the collection before leaving ' + D.one('SELECT name FROM locations WHERE id=?', prev.to_loc).name + '.');
  if (prev.needs_handover && !D.one("SELECT id FROM handovers WHERE run_id=? AND leg_id=? AND kind='Handover'", runId, prev.id)) throw new AppError(409, 'HANDOVER_REQUIRED', 'Verify the handover before leaving.');
  if (l.actual_dep) return { ok: true, already: true };
  D.update('legs', l.id, { actual_dep: at || ctx.now, status: 'In progress' }); D.update('legs', prev.id, { status: 'Completed' });
  D.audit(ctx, 'Run', runId, 'Departed — leg ' + seq, null, null); changed(r); return { ok: true };
}
/** Collection / handover — independent of GPS. Requires release document reference, both parties and identity verification. */
function custody(ctx, runId, empId, seq, kind, data, at) {
  const r = getRun(runId); requireDriver(ctx, r, empId); requireStatus(r, ['In Progress'], kind);
  const l = legsOf(runId).find(x => x.seq === seq); if (!l) throw new AppError(409, 'RUN_AMENDED', 'This stop no longer exists on the run.');
  if (!l.actual_arr) throw new AppError(409, 'OUT_OF_SEQUENCE', 'Confirm arrival before verifying the ' + kind.toLowerCase() + '.');
  if (!(kind === 'Collection' ? l.needs_collection : l.needs_handover)) throw new AppError(400, 'NOT_REQUIRED', 'No ' + kind.toLowerCase() + ' is planned at this stop.');
  const m = D.one('SELECT * FROM missions WHERE id=?', r.mission_id), c = m.case_id && D.one('SELECT * FROM cases WHERE id=?', m.case_id);
  const doc = str(data.docRef, 'Release / transfer document reference', { max: 100 }), rel = str(data.releasingParty, 'Releasing party', { max: 200 }), rec = str(data.receivingParty, 'Receiving party', { max: 200 });
  const method = String(data.idMethod || '');
  if (!['QR scan', 'Barcode scan', 'Documentary check with witness'].includes(method)) throw new AppError(400, 'ID_METHOD', 'Select the identity verification method used.');
  let verified = 0;
  if (method !== 'Documentary check with witness') {
    if (!c) throw new AppError(400, 'NO_CASE', 'No funeral case linked for identity verification.');
    if (String(data.scannedCode || '').trim().toUpperCase() !== c.internal_ref) throw new AppError(409, 'ID_MISMATCH', 'The scanned identification code does not match this funeral case. Stop and contact the dispatcher.');
    verified = 1;
  } else {
    const w = str(data.witnessEmpId, 'Witness employee'); if (w === empId) throw new AppError(400, 'WITNESS', 'The witness must be another employee.');
    if (!D.one('SELECT id FROM run_staff WHERE run_id=? AND emp_id=? AND released_at IS NULL AND left_at IS NULL AND (joined_at IS NOT NULL OR role=?)', runId, w, 'Driver')) throw new AppError(400, 'WITNESS', 'The witness must be a member of the run team who has joined the run and is present.');
    str(data.exception, 'Reason the identification code could not be scanned'); verified = 1;
  }
  if (D.one('SELECT id FROM handovers WHERE run_id=? AND leg_id=? AND kind=?', runId, l.id, kind)) return { ok: true, already: true };
  const id = rid('HO');
  D.insert('handovers', { id, run_id: runId, leg_id: l.id, case_id: c ? c.id : null, kind, at: at || ctx.now, location_id: l.to_loc, releasing_party: rel, receiving_party: rec, emp_id: empId, witness_emp_id: data.witnessEmpId || null, doc_ref: doc, id_method: method, scanned_code: data.scannedCode || null, id_verified: verified, exception: data.exception || null, gps_lat: data.gps && data.gps.lat, gps_lng: data.gps && data.gps.lng, gps_acc: data.gps && data.gps.acc, device_id: ctx.device || null });
  if (data.exception) N.notify({ role: 'Dispatcher', title: kind + ' exception — ' + runId, body: data.exception, prio: 'High', link: 'run:' + runId, dedupe: 'hox:' + id });
  if (kind === 'Collection' && c) { // leaving the P.A.S morgue: the QC Officer must have completed the checklist once the body was checked in
    const gap = require('./morgue').checkLeaving(c.id, l.to_loc);
    if (gap && !require('./manage').seeding) { const fl = D.J(D.one('SELECT flags FROM runs WHERE id=?', runId).flags, []); fl.push(gap); D.update('runs', runId, { flags: JSON.stringify(fl) }); N.notify({ role: 'Operations Manager', title: 'Body left the morgue without QC — case ' + c.id, body: gap + '. Run ' + runId + '.', prio: 'High', link: 'case:' + c.id, dedupe: 'qcleave:' + c.id }); }
  }
  if (kind === 'Collection' && c) { // first collection: from the place of death; later ones: where the last handover left the deceased
    const last = D.one("SELECT * FROM handovers WHERE case_id=? AND id<>? ORDER BY at DESC, rowid DESC LIMIT 1", c.id, id);
    const ok = last ? last.kind === 'Handover' && last.location_id === l.to_loc : !c.loc_deceased || l.to_loc === c.loc_deceased;
    if (!ok) {
      const where = D.one('SELECT name FROM locations WHERE id=?', l.to_loc).name, note = 'Collected at ' + where + ' with no record of the deceased arriving there' + (last ? ' (last record: ' + last.kind.toLowerCase() + ' at ' + ((D.one('SELECT name FROM locations WHERE id=?', last.location_id) || {}).name || last.location_id) + ')' : ' (no earlier custody record)');
      const fl = D.J(D.one('SELECT flags FROM runs WHERE id=?', runId).flags, []); fl.push(note); D.update('runs', runId, { flags: JSON.stringify(fl) });
      ['Dispatcher', 'Operations Manager'].forEach(role => N.notify({ role, title: 'Chain of custody gap — case ' + c.id, body: note + '. Run ' + runId + '.', prio: 'High', link: 'case:' + c.id, dedupe: 'chain:' + id }));
    }
  }
  D.audit(ctx, 'Chain of custody', c ? c.id : runId, kind + ' verified', null, { run: runId, doc, method, rel, rec }); changed(r); return { ok: true, id };
}
function complete(ctx, runId, empId, data, at) {
  const r = getRun(runId); requireDriver(ctx, r, empId); requireStatus(r, ['In Progress'], 'Completing the run');
  const legs = legsOf(runId);
  const open = legs.filter(l => !l.actual_arr); if (open.length) throw new AppError(409, 'OUT_OF_SEQUENCE', 'Arrival not confirmed at: ' + open.map(l => D.one('SELECT name FROM locations WHERE id=?', l.to_loc).name).join(', ') + '.');
  const miss = legs.filter(l => (l.needs_collection && !D.one("SELECT id FROM handovers WHERE leg_id=? AND kind='Collection'", l.id)) || (l.needs_handover && !D.one("SELECT id FROM handovers WHERE leg_id=? AND kind='Handover'", l.id)));
  if (miss.length) throw new AppError(409, 'CUSTODY_INCOMPLETE', 'Collection/handover verification missing at: ' + miss.map(l => D.one('SELECT name FROM locations WHERE id=?', l.to_loc).name).join(', ') + '.');
  if (!r.odo_end_id) throw new AppError(409, 'NO_END_ODOMETER', 'Enter the physical ending odometer reading.');
  inspection(ctx, { vehicleId: r.vehicle_id, runId, empId, kind: 'Post-trip', items: data && data.items, remarks: data && data.remarks, at });
  D.run("UPDATE legs SET status='Completed' WHERE run_id=? AND actual_arr IS NOT NULL", runId);
  const end = legs[legs.length - 1].actual_arr, now = at || ctx.now, flags = D.J(r.flags, []);
  const d = F.runDistance(Object.assign({}, r, { odo_end_id: r.odo_end_id })), mins = (end - r.actual_start) / MIN, est = legs.reduce((s, l) => s + l.min_est, 0);
  if (mins > 0 && d.km / (mins / 60) > 90) flags.push('Implausible timing: ' + d.km + ' km in ' + Math.round(mins) + ' min (' + Math.round(d.km / (mins / 60)) + ' km/h average)');
  if (mins < est * 0.4) flags.push('Duration ' + Math.round(mins) + ' min is far below the estimated ' + est + ' min driving time');
  D.update('runs', runId, { status: 'Completed', actual_end: end, flags: JSON.stringify(flags) });
  const s = staffOf(runId, empId); D.update('run_staff', s.id, { left_at: now, status: 'Completed', joined_at: s.joined_at || r.actual_start });
  O.generateTimeEntries(runId, empId, 'Driver run record');
  O.syncBookings(runId);
  D.audit(ctx, 'Run', runId, 'Run completed', { status: 'In Progress' }, { status: 'Completed', flags });
  if (flags.length) N.notify({ role: 'Operations Manager', title: 'Run needs review — ' + runId, body: flags.join('; '), prio: 'Normal', link: 'run:' + runId, dedupe: 'flag:' + runId });
  O.missionStatus(r.mission_id, ctx); changed(r); return { ok: true, flags };
}
/** Supporting staff record their own participation; they never change the driver's run records. */
function participation(ctx, runId, empId, what, at) {
  const r = getRun(runId), s = staffOf(runId, empId); if (!s || s.released_at) throw new AppError(403, 'NOT_ASSIGNED', 'You are not assigned to this run.');
  if (!D.one('SELECT id FROM attendance WHERE emp_id=? AND clock_out IS NULL', empId)) throw new AppError(409, 'NOT_CLOCKED_IN', 'Clock in before joining a run.');
  if (what === 'join') { requireStatus(r, ['Confirmed', 'Dispatched', 'In Progress'], 'Joining'); if (!s.joined_at) D.update('run_staff', s.id, { joined_at: at || ctx.now, status: 'On run' }); }
  else { if (!s.joined_at) throw new AppError(409, 'OUT_OF_SEQUENCE', 'You have not joined this run.'); if ((at || ctx.now) < s.joined_at) throw new AppError(400, 'INVALID_TIME', 'Leaving time is before joining time.'); D.update('run_staff', s.id, { left_at: at || ctx.now, status: 'Completed' }); O.generateTimeEntries(runId, empId, 'Own participation record'); }
  O.syncBookings(runId); D.audit(ctx, 'Run', runId, 'Participation ' + what, null, { emp: empId }); changed(r, [empId]); return { ok: true };
}
/** Breakdown / unsafe condition: suspend the run at the actual time and place; history is preserved. */
function suspend(ctx, runId, data, at) {
  const r = getRun(runId); requireStatus(r, ['In Progress'], 'Suspending the run');
  const reason = str(data.reason, 'Reason'), now = at || ctx.now;
  D.update('runs', runId, { status: 'Suspended', suspended_at: now, suspend_reason: reason, suspend_lat: data.gps ? data.gps.lat : null, suspend_lng: data.gps ? data.gps.lng : null });
  const cur = legsOf(runId).find(l => l.actual_dep && !l.actual_arr); if (cur) D.update('legs', cur.id, { status: 'Interrupted' });
  const inc = { id: 'INC-' + D.nextNo('incident', '', 5), at: now, vehicle_id: r.vehicle_id, emp_id: data.empId || null, run_id: runId, mission_id: r.mission_id, category: data.category || 'Breakdown', description: reason, lat: data.gps ? data.gps.lat : null, lng: data.gps ? data.gps.lng : null, location_note: data.locationNote || null, status: 'Open', created_by: ctx.user.username };
  D.insert('incidents', inc);
  ['Dispatcher', 'Operations Manager', 'Fleet Manager'].forEach(role => N.notify({ role, title: (data.category || 'Breakdown') + ' — ' + runId, body: r.vehicle_id + ': ' + reason + '. Run suspended; create a replacement run.', prio: 'High', link: 'run:' + runId, dedupe: 'susp:' + runId }));
  O.syncBookings(runId); D.audit(ctx, 'Run', runId, 'Run suspended', { status: 'In Progress' }, { status: 'Suspended', reason, incident: inc.id }); O.missionStatus(r.mission_id, ctx); changed(r);
  return { incident: inc.id };
}
module.exports = { hasBattery, PRETRIP_ITEMS, POSTTRIP_ITEMS, ANSWERS, inspection, ack, readiness, odometerReading, odoForRun, start, arrive, depart, custody, complete, participation, suspend, getRun, legsOf, driverOf, changed, setPos };
function setPos(vehicleId, gps, at, kind, src) { D.update('vehicles', vehicleId, { pos_lat: +gps.lat, pos_lng: +gps.lng, pos_at: gps.at || at, pos_kind: kind, pos_src: src, pos_acc: gps.acc != null ? +gps.acc : null }); }

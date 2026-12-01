'use strict';
/* Mobile event ingestion with server-side idempotency. Each event carries its original ID, employee, device, run,
   original time and payload. Processed/rejected results are stored; a resubmitted event returns the stored result
   (never processed twice). Retryable sequencing problems are reported as 'Retry' so the phone keeps the event. */
const D = require('../db');
const R = require('../engine/runs');
const O = require('../engine/ops');
const { AppError, rid, num, str, ymd, MIN, HR } = require('../util');
const N = require('./notify');
const sse = require('./sse');

const RETRYABLE = new Set(['OUT_OF_SEQUENCE', 'NOT_DISPATCHED', 'NOT_CLOCKED_IN', 'BUSY']);
function handlers(ctx, ev, emp) {
  const p = ev.payload || {}, at = ev.original_at, run = ev.run_id;
  switch (ev.type) {
    case 'ack': return R.ack(ctx, run, emp, at);
    case 'readiness': return R.readiness(ctx, run, emp, p, at);
    case 'odometer': return R.odoForRun(ctx, run, emp, p.point, p.km, at);
    case 'start': return R.start(ctx, run, emp, at, ctx.device);
    case 'arrive': return R.arrive(ctx, run, emp, num(p.seq, 'stop'), at, p.gps);
    case 'depart': return R.depart(ctx, run, emp, num(p.seq, 'leg'), at);
    case 'collection': return R.custody(ctx, run, emp, num(p.seq, 'stop'), 'Collection', p, at);
    case 'handover': return R.custody(ctx, run, emp, num(p.seq, 'stop'), 'Handover', p, at);
    case 'complete': return R.complete(ctx, run, emp, p, at);
    case 'join': return R.participation(ctx, run, emp, 'join', at);
    case 'leave': return R.participation(ctx, run, emp, 'leave', at);
    case 'clock_in': {
      if (D.one('SELECT id FROM attendance WHERE emp_id=? AND clock_out IS NULL', emp)) throw new AppError(409, 'ALREADY_CLOCKED_IN', 'Already clocked in.');
      const id = rid('AT'); D.insert('attendance', { id, emp_id: emp, clock_in: at, source: 'Mobile', device_id: ctx.device, status: 'Open', note: p.note || null }); return { id };
    }
    case 'clock_out': {
      const a = D.one('SELECT * FROM attendance WHERE emp_id=? AND clock_out IS NULL ORDER BY clock_in DESC LIMIT 1', emp); if (!a) throw new AppError(409, 'NOT_CLOCKED_IN', 'No open clock-in.');
      const active = D.one("SELECT s.run_id FROM run_staff s JOIN runs r ON r.id=s.run_id WHERE s.emp_id=? AND s.joined_at IS NOT NULL AND s.left_at IS NULL AND s.released_at IS NULL AND r.status='In Progress'", emp);
      if (active) throw new AppError(409, 'RUN_ACTIVE', 'You are still on run ' + active.run_id + '. Leave the run (or complete it) before clocking out.');
      D.run("UPDATE breaks SET end=? WHERE attendance_id=? AND end IS NULL", at, a.id);
      D.update('attendance', a.id, { clock_out: at, status: 'Submitted' });
      D.run("INSERT INTO timesheet_days(emp_id,date,status,submitted_at) VALUES(?,?,?,?) ON CONFLICT(emp_id,date) DO UPDATE SET status=CASE WHEN status IN ('Draft','Open','Returned') THEN 'Submitted' ELSE status END, submitted_at=excluded.submitted_at", emp, ymd(a.clock_in), 'Submitted', at);
      return { id: a.id };
    }
    case 'break_start': { const a = D.one('SELECT * FROM attendance WHERE emp_id=? AND clock_out IS NULL', emp); if (!a) throw new AppError(409, 'NOT_CLOCKED_IN', 'Not clocked in.'); if (D.one('SELECT id FROM breaks WHERE attendance_id=? AND end IS NULL', a.id)) throw new AppError(409, 'ON_BREAK', 'Break already started.'); D.insert('breaks', { id: rid('BR'), attendance_id: a.id, start: at, paid: 0 }); return { ok: true }; }
    case 'break_end': { const b = D.one('SELECT b.* FROM breaks b JOIN attendance a ON a.id=b.attendance_id WHERE a.emp_id=? AND b.end IS NULL', emp); if (!b) throw new AppError(409, 'OUT_OF_SEQUENCE', 'No break in progress.'); D.update('breaks', b.id, { end: at }); return { ok: true }; }
    case 'correction': { str(p.text, 'Correction details'); N.notify({ role: 'Operations Manager', title: 'Time correction request', body: (D.one('SELECT name FROM employees WHERE id=?', emp) || {}).name + ' · ' + p.date + ': ' + p.text, link: 'timesheet:' + emp + ':' + p.date }); D.run("INSERT INTO timesheet_days(emp_id,date,status) VALUES(?,?,'Correction requested') ON CONFLICT(emp_id,date) DO UPDATE SET status='Correction requested'", emp, p.date); return { ok: true }; }
    case 'incident': {
      if (run && ['Breakdown', 'Accident', 'Critical vehicle defect'].includes(p.category)) { const r = R.getRun(run); if (r.status === 'In Progress') return R.suspend(ctx, run, { reason: str(p.description, 'Description'), category: p.category, gps: p.gps, empId: emp }, at); }
      const inc = { id: 'INC-' + D.nextNo('incident', '', 5), at, vehicle_id: p.vehicleId || null, emp_id: emp, run_id: run || null, mission_id: run ? (D.one('SELECT mission_id FROM runs WHERE id=?', run) || {}).mission_id : null, category: str(p.category, 'Category'), description: str(p.description, 'Description'), lat: p.gps && p.gps.lat, lng: p.gps && p.gps.lng, status: 'Open', file_id: p.fileId || null, created_by: ctx.user.username };
      D.insert('incidents', inc); ['Dispatcher', 'Fleet Manager'].forEach(role => N.notify({ role, title: inc.category + ' reported', body: (inc.vehicle_id || '') + ' · ' + inc.description, prio: 'High', link: 'incident:' + inc.id, dedupe: 'inc:' + inc.id }));
      if (p.critical && p.vehicleId) R.inspection(ctx, { vehicleId: p.vehicleId, runId: run, empId: emp, kind: 'Defect report', items: Object.fromEntries(R.PRETRIP_ITEMS.map(i => [i, i === p.item ? 'Critical defect' : 'Satisfactory'])), remarks: p.description, at });
      return { incident: inc.id };
    }
    case 'emergency': { const e = D.one('SELECT name FROM employees WHERE id=?', emp); ['Dispatcher', 'Operations Manager'].forEach(role => N.notify({ role, title: 'EMERGENCY ASSISTANCE', body: e.name + (run ? ' · run ' + run : '') + (p.gps ? ' · last GPS ' + (+p.gps.lat).toFixed(5) + ',' + (+p.gps.lng).toFixed(5) + ' (±' + Math.round(p.gps.acc || 0) + ' m)' : ' · no GPS fix'), prio: 'High', link: run ? 'run:' + run : 'dispatch', dedupe: 'sos:' + ev.id })); D.audit(ctx, 'Emergency', emp, 'Assistance requested', null, { gps: p.gps || null }); return { ok: true }; }
    case 'sfr_in': case 'sfr_out': return require('../engine/intake').sfrVisit(ctx, emp, p.case_id, ev.type === 'sfr_in' ? 'in' : 'out', at, p.gps);
    case 'battery': { const r = R.getRun(run); if (!R.hasBattery((D.one('SELECT power FROM vehicles WHERE id=?', r.vehicle_id) || {}).power)) throw new AppError(409, 'NO_BATTERY', 'This vehicle runs on fuel: there is no battery level to report.'); D.update('vehicles', r.vehicle_id, { battery_pct: num(p.pct, 'battery %', { min: 0, max: 100 }), battery_at: at, battery_src: 'Staff reading' }); return { ok: true }; }
    default: throw new AppError(400, 'UNKNOWN_EVENT', 'Unknown event type ' + ev.type);
  }
}
/** Process a batch from one device. Sorted by original time so out-of-order submission is handled. */
function processBatch(ctx, list, deviceNow) {
  if (!Array.isArray(list)) throw new AppError(400, 'INVALID', 'events must be an array');
  const emp = ctx.empId; if (!emp) throw new AppError(403, 'NO_EMPLOYEE', 'Your account is not linked to an employee.');
  const sorted = list.slice().sort((a, b) => (a.original_at || 0) - (b.original_at || 0));
  const results = [];
  for (const ev of sorted) {
    const id = String(ev.id || ''); if (!/^[A-Za-z0-9_-]{8,80}$/.test(id)) { results.push({ id, status: 'Rejected', code: 'INVALID_ID', error: 'Invalid event id' }); continue; }
    const prior = D.one('SELECT * FROM events WHERE id=?', id);
    if (prior && ['Processed', 'Rejected', 'Resolved'].includes(prior.status)) { results.push({ id, status: prior.status, duplicate: true, code: prior.code, error: prior.error, result: D.J(prior.result, null) }); continue; }
    if (ev.emp_id && ev.emp_id !== emp) { results.push(store(ctx, ev, prior, 'Rejected', 'WRONG_EMPLOYEE', 'Event belongs to another employee (' + ev.emp_id + '); it cannot be submitted under this sign-in.')); continue; }
    if (ev.device_id && ctx.device && ev.device_id !== ctx.device) { results.push(store(ctx, ev, prior, 'Rejected', 'WRONG_DEVICE', 'Event was recorded on another device.')); continue; }
    const t = Number(ev.original_at); if (!Number.isFinite(t) || t > Date.now() + 5 * MIN || t < Date.now() - 14 * 24 * HR) { results.push(store(ctx, ev, prior, 'Rejected', 'INVALID_TIME', 'Original event time is invalid.')); continue; }
    ev.original_at = t;
    if (ev.run_id) {
      const r = D.one('SELECT * FROM runs WHERE id=?', ev.run_id);
      if (!r) { results.push(store(ctx, ev, prior, 'Rejected', 'RUN_NOT_FOUND', 'The run no longer exists.')); continue; }
      const s = D.one('SELECT * FROM run_staff WHERE run_id=? AND emp_id=?', ev.run_id, emp);
      if (r.status === 'Cancelled') { results.push(store(ctx, ev, prior, 'Rejected', 'RUN_CANCELLED', 'Dispatch cancelled this run while you were offline' + (r.cancel_reason ? ': ' + r.cancel_reason : '') + '. Your record has been kept for the supervisor.')); continue; }
      if (!s || (s.released_at && s.released_at < t)) { results.push(store(ctx, ev, prior, 'Rejected', 'REASSIGNED', 'You were released or reassigned from this run before this action. Your record has been kept for the supervisor.')); continue; }
    }
    const ectx = Object.assign({}, ctx, { now: t, mobile: true });
    try {
      const res = D.tx(() => { const out = handlers(ectx, ev, emp); if (ev.run_id) checkClock(ctx, ev, t, deviceNow); return out; });
      results.push(store(ctx, ev, prior, 'Processed', null, null, res));
    } catch (e) {
      const err = D.translate(e); const code = err.code || 'ERROR';
      if (RETRYABLE.has(code)) results.push(store(ctx, ev, prior, 'Retry', code, err.message));
      else { results.push(store(ctx, ev, prior, 'Rejected', code, err.message || String(e))); if (!(err instanceof AppError)) console.error(e); }
    }
  }
  return results;
}
/* The phone's clock sets each event's time (needed for offline work), so it is cross-checked: a phone clock more than 5 minutes
   from the server's (sent with the batch), or a start before the run was dispatched, flags the run for the approver. */
function checkClock(ctx, ev, t, deviceNow) {
  const r = D.one('SELECT id, flags FROM runs WHERE id=?', ev.run_id); if (!r) return;
  const notes = [], skew = Number.isFinite(+deviceNow) && +deviceNow > 0 ? Date.now() - +deviceNow : null;
  if (skew != null && Math.abs(skew) > 5 * MIN) notes.push('Phone clock ' + Math.round(Math.abs(skew) / MIN) + ' min ' + (skew > 0 ? 'behind' : 'ahead of') + ' the server (' + ev.type + ' event)');
  if (ev.type === 'start') {
    const d = D.one("SELECT MAX(at) t FROM audit_log WHERE entity='Run' AND ref=? AND action='Status change' AND after LIKE '%Dispatched%'", r.id).t;
    if (d && t < d - 5 * MIN) notes.push('Start time ' + require('../util').localIso(t).replace('T', ' ') + ' is before the run was dispatched (' + require('../util').localIso(d).replace('T', ' ') + ')');
  }
  if (!notes.length) return;
  const fl = D.J(r.flags, []); notes.forEach(n => { if (!fl.includes(n)) fl.push(n); }); D.update('runs', r.id, { flags: JSON.stringify(fl) });
  N.notify({ role: 'Operations Manager', title: 'Check the times recorded on run ' + r.id, body: notes.join('; '), link: 'run:' + r.id, dedupe: 'clock:' + r.id + ':' + ev.type });
}
function store(ctx, ev, prior, status, code, error, result) {
  const row = { device_id: ctx.device || null, user_id: ctx.user.id, emp_id: ctx.empId, type: String(ev.type), run_id: ev.run_id || null, original_at: Number(ev.original_at) || 0, received_at: Date.now(), status, code, error, result: result == null ? null : JSON.stringify(result), payload: JSON.stringify(ev.payload || {}) };
  if (prior) D.update('events', ev.id, Object.assign(row, { attempts: prior.attempts + 1 })); else D.insert('events', Object.assign({ id: ev.id }, row));
  if (status === 'Rejected' && ['RUN_CANCELLED', 'REASSIGNED', 'ID_MISMATCH', 'NOT_ELIGIBLE'].includes(code)) N.notify({ role: 'Operations Manager', title: 'Mobile record needs attention', body: (D.one('SELECT name FROM employees WHERE id=?', ctx.empId) || {}).name + ' · ' + ev.type + (ev.run_id ? ' · ' + ev.run_id : '') + ': ' + error, link: 'sync', dedupe: 'ev:' + ev.id });
  return { id: ev.id, status, code, error, result };
}
/* GPS synchronisation rules (expressly defined):
   • only the run's primary tracking device, only an employee assigned to the run;
   • a point is accepted only if recorded between the actual start and the end of tracking: the driver's completion
     (or the suspension) — no tolerance after completion; while the run is in progress a clock tolerance of 60 s
     ahead of the server time is allowed for phone clock drift;
   • at most 500 points per submission: every point gets an individual status (stored / duplicate / rejected with reason /
     not_processed), so the phone deletes only stored or duplicate points and keeps the rest;
   • idempotent on the point identifier and on (run, device, time); an older point never replaces a more recent live position. */
const GPS_MAX_BATCH = 500, GPS_CLOCK_SKEW_MS = 60e3;
function trackingWindow(r) {
  const drv = D.one("SELECT left_at FROM run_staff WHERE run_id=? AND role='Driver' AND released_at IS NULL", r.id);
  const end = r.status === 'In Progress' ? Date.now() + GPS_CLOCK_SKEW_MS : r.status === 'Suspended' ? r.suspended_at : Math.max(r.actual_end || 0, (drv && drv.left_at) || 0) || r.actual_end;
  return { start: r.actual_start, end };
}
/* GPS record validation on the values as received, before any numeric conversion (null, '' and true would otherwise
   become 0 or 1). Coordinates: present, numeric (a number or a numeric text), finite, latitude −90…90, longitude −180…180,
   not the 0,0 'null island' placeholder. Time: epoch milliseconds, finite, after 2020. Accuracy and speed: optional, but if
   given must be numeric and ≥ 0 (accuracy ≤ 10,000 m). */
const GPS_MIN_TIME = Date.UTC(2020, 0, 1), GPS_MAX_ACC = 10000;
function gpsNum(v, name, req) {
  if (v === undefined || v === null) return req ? { error: name + ' missing' } : { value: null };
  if (typeof v === 'string') { if (!v.trim()) return { error: name + ' empty' }; if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(v.trim())) return { error: name + ' not a number' }; v = Number(v.trim()); }
  else if (typeof v !== 'number') return { error: name + ' not a number' };
  if (!Number.isFinite(v)) return { error: name + ' not a valid number' };
  return { value: v };
}
function checkPoint(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return { error: 'Malformed record' };
  const la = gpsNum(p.lat, 'Latitude', true), lo = gpsNum(p.lng, 'Longitude', true), tm = gpsNum(p.at, 'Time', true), ac = gpsNum(p.acc, 'Accuracy', false), sp = gpsNum(p.speed, 'Speed', false);
  for (const x of [la, lo, tm, ac, sp]) if (x.error) return { error: x.error };
  if (la.value < -90 || la.value > 90) return { error: 'Latitude outside −90…90' };
  if (lo.value < -180 || lo.value > 180) return { error: 'Longitude outside −180…180' };
  if (la.value === 0 && lo.value === 0) return { error: 'Coordinates 0,0 (no GPS fix)' };
  if (tm.value < GPS_MIN_TIME || !Number.isInteger(Math.round(tm.value))) return { error: 'Invalid time' };
  if (ac.value != null && (ac.value < 0 || ac.value > GPS_MAX_ACC)) return { error: 'Invalid accuracy (must be 0–' + GPS_MAX_ACC + ' m)' };
  if (sp.value != null && sp.value < 0) return { error: 'Invalid speed' };
  return { lat: la.value, lng: lo.value, t: Math.round(tm.value), acc: ac.value, speed: sp.value };
}
/* Tracking hand-over: the run's current driver can take over tracking on a new phone (driver swap, replaced or reinstalled
   phone) when the previous tracking phone belongs to someone no longer on the run, has been revoked, or has sent nothing
   for 5 minutes. Otherwise the existing phone stays the single tracking source. Every hand-over is audited and reported. */
function takeOverTracking(ctx, r, s) {
  const deny = () => { throw new AppError(409, 'NOT_PRIMARY_DEVICE', 'Another device is the primary tracking source for this run.'); };
  if (s.role !== 'Driver') deny();
  const old = r.primary_device && D.one('SELECT d.id, d.revoked, u.employee_id FROM devices d LEFT JOIN users u ON u.id=d.user_id WHERE d.id=?', r.primary_device);
  const ownerOnRun = old && old.employee_id && D.one('SELECT 1 FROM run_staff WHERE run_id=? AND emp_id=? AND released_at IS NULL', r.id, old.employee_id);
  const lastFix = old && D.one('SELECT MAX(recv_at) t FROM gps_points WHERE run_id=? AND device_id=?', r.id, old.id).t;
  const silent = !lastFix || Date.now() - lastFix > 5 * 60e3;
  const why = !old ? 'no tracking phone' : old.revoked ? 'previous phone revoked' : !ownerOnRun ? 'previous phone belongs to someone no longer on the run' : silent ? 'previous phone silent for over 5 minutes' : null;
  if (!why) deny();
  D.update('runs', r.id, { primary_device: ctx.device }); r.primary_device = ctx.device;
  D.audit(ctx, 'Run', r.id, 'Tracking moved to another phone', { device: old ? old.id : null }, { device: ctx.device }, why);
  require('./notify').notify({ role: 'Dispatcher', title: 'Tracking moved to another phone — ' + r.id, body: 'Now tracked by ' + ctx.device + ' (' + why + ').', link: 'run:' + r.id, dedupe: 'track:' + r.id + ':' + ctx.device });
}
function gps(ctx, body) {
  const r = D.one('SELECT * FROM runs WHERE id=?', String(body.run_id || '')); if (!r) throw new AppError(404, 'NOT_FOUND', 'Run not found');
  const s = D.one('SELECT * FROM run_staff WHERE run_id=? AND emp_id=? AND released_at IS NULL', r.id, ctx.empId); if (!s) throw new AppError(403, 'NOT_ASSIGNED', 'Not assigned to this run.');
  if (!r.actual_start || ['Planned', 'Assigned', 'Awaiting Acknowledgement', 'Confirmed', 'Dispatched', 'Cancelled', 'Draft'].includes(r.status)) throw new AppError(409, 'TRACKING_NOT_AUTHORISED', 'Tracking is only authorised for a run that has started.');
  if (r.primary_device !== ctx.device) takeOverTracking(ctx, r, s);
  const w = trackingWindow(r), all = Array.isArray(body.points) ? body.points : [], results = [];
  return D.tx(() => {
    let stored = 0;
    const storedPts = [];
    all.forEach((p, i) => {
      const obj = p && typeof p === 'object' && !Array.isArray(p), cid = obj && (typeof p.cid === 'string' || typeof p.cid === 'number') && String(p.cid).trim() ? String(p.cid).trim().slice(0, 80) : null, res = { cid, at: obj ? p.at : null };
      if (i >= GPS_MAX_BATCH) { res.status = 'not_processed'; res.reason = 'Batch limit of ' + GPS_MAX_BATCH + ' points — send again'; results.push(res); return; }
      try {   // one malformed record never stops the others in the same submission
        const v = checkPoint(p); if (v.error) { res.status = 'rejected'; res.reason = v.error; results.push(res); return; }
        const { lat, lng, t, acc, speed } = v;
        if (t < w.start || t > w.end) { res.status = 'rejected'; res.reason = t < w.start ? 'Recorded before the run started' : 'Recorded after tracking ended (completion ' + new Date(w.end).toISOString() + ')'; results.push(res); return; }
        if ((cid && D.one('SELECT id FROM gps_points WHERE cid=?', cid)) || D.one('SELECT id FROM gps_points WHERE run_id=? AND device_id=? AND at=?', r.id, ctx.device, t)) { res.status = 'duplicate'; results.push(res); return; }
        D.insert('gps_points', { cid, run_id: r.id, vehicle_id: r.vehicle_id, device_id: ctx.device, emp_id: ctx.empId, at: t, lat, lng, acc, speed, recv_at: Date.now() });
        res.status = 'stored'; stored++; results.push(res); storedPts.push({ lat, lng, acc, at: t });
      } catch (e) { res.status = 'rejected'; res.reason = 'Malformed record (' + String(e && e.message || e).slice(0, 80) + ')'; results.push(res); }
    });
    const good = D.all('SELECT lat, lng, at FROM gps_points WHERE run_id=? AND (acc IS NULL OR acc<=50) ORDER BY at', r.id); let km = 0;
    for (let i = 1; i < good.length; i++) { const d = require('../util').hav(good[i - 1], good[i]); if (d < 5) km += d; }
    D.update('runs', r.id, { gps_km: Math.round(km * 100) / 100 });
    if (r.status === 'In Progress') {
      const last = storedPts.slice().sort((a, b) => b.at - a.at)[0], v = D.one('SELECT pos_at FROM vehicles WHERE id=?', r.vehicle_id);
      if (last && (!v || v.pos_at == null || +last.at > v.pos_at)) R.setPos(r.vehicle_id, { lat: +last.lat, lng: +last.lng, acc: last.acc }, +last.at, 'GPS', 'Phone GPS · ' + ctx.device); // never older than the current live position
    }
    if (stored) sse.change('position', r.vehicle_id);
    const n = st => results.filter(x => x.status === st).length;
    return { results, accepted: stored, duplicates: n('duplicate'), rejected: n('rejected'), outsideInterval: results.filter(x => x.status === 'rejected' && /tracking ended|before the run/.test(x.reason)).length, notProcessed: n('not_processed'), batchLimit: GPS_MAX_BATCH, trackingWindow: w, gpsKm: Math.round(km * 100) / 100, runStatus: r.status, trackingEnded: r.status !== 'In Progress' };
  });
}
module.exports = { processBatch, gps, checkPoint };

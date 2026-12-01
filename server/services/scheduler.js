'use strict';
/* Scheduled backend service — runs inside the server process independent of any open browser screen.
   • compliance reminders at configurable thresholds (default 90/60/30/15/7/1 days, and on expiry)
   • preventive maintenance: auto work orders + vehicle calendar block when due
   • overrun impact: active runs past planned completion → impact on next bookings + alternatives
   • unacknowledged assignments escalation, stale GPS on active runs, licence expiry, lease instalments due
   • runs not started 10 min after their time, runs past their end, runs with no position at all */
const D = require('../db');
const F = require('../engine/fleet');
const O = require('../engine/ops');
const FIN = require('../engine/finance');
const N = require('./notify');
const { ymd, at, addDays, MIN, HR, DAY, hm, rid } = require('../util');

const SYS = { user: { id: 'system', username: 'scheduler', role: 'system' } };
function once(key) { if (D.one('SELECT key FROM reminders_sent WHERE key=?', key)) return false; D.insert('reminders_sent', { key, at: Date.now() }); return true; }
function compliance(now) {
  const days = D.setting('reminder_days', [90, 60, 30, 15, 7, 1]), today = ymd(now); let n = 0;
  for (const d of D.all("SELECT c.*, v.reg FROM compliance_docs c JOIN vehicles v ON v.id=c.vehicle_id WHERE c.status='Active'")) {
    const left = Math.round((at(d.expiry_date) - at(today)) / DAY);
    const th = left <= 0 ? 0 : days.filter(x => left <= x).sort((a, b) => a - b)[0];
    if (th == null) continue;
    if (once('doc:' + d.id + ':' + th)) { n++; N.notify({ role: 'Fleet Manager', title: (left <= 0 ? 'EXPIRED: ' : 'Renewal due: ') + d.type + ' — ' + d.vehicle_id, body: d.reg + ' · expires ' + d.expiry_date + (left > 0 ? ' (' + left + ' days)' : ' — vehicle cannot be dispatched'), prio: left <= 7 ? 'High' : 'Normal', link: 'vehicle:' + d.vehicle_id }); }
  }
  for (const e of D.all("SELECT * FROM employees WHERE active=1 AND licence_exp IS NOT NULL AND roles LIKE '%Driver%'")) {
    const left = Math.round((at(e.licence_exp) - at(today)) / DAY), th = left <= 0 ? 0 : days.filter(x => left <= x).sort((a, b) => a - b)[0];
    if (th != null && once('lic:' + e.id + ':' + e.licence_exp + ':' + th)) { n++; N.notify({ role: 'HR Officer', title: 'Driving licence ' + (left <= 0 ? 'expired' : 'expiring'), body: e.name + ' · ' + e.licence_exp, prio: left <= 7 ? 'High' : 'Normal', link: 'employee:' + e.id }); }
  }
  return n;
}
function maintenance(now) {
  let n = 0;
  for (const p of D.all('SELECT * FROM maint_plans')) {
    const s = F.maintenanceDue(p, now); if (s.state === 'OK') continue;
    const open = D.one("SELECT id FROM work_orders WHERE plan_id=? AND status NOT IN ('Completed','Cancelled')", p.id); if (open) continue;
    if (s.state === 'Due soon' && !once('mp-soon:' + p.id + ':' + (s.dueDate || s.dueKm))) continue;
    if (s.state === 'Due soon') { N.notify({ role: 'Fleet Manager', title: 'Maintenance due soon — ' + p.vehicle_id, body: p.item + (s.kmLeft != null ? ' · ' + Math.round(s.kmLeft) + ' km left' : '') + (s.daysLeft != null ? ' · ' + s.daysLeft + ' days' : ''), link: 'vehicle:' + p.vehicle_id }); continue; }
    // due now: create a preventive work order and block the next free half-day slot
    let start = at(addDays(ymd(now), 1), '08:00');
    for (let k = 0; k < 14; k++) { const a = start + k * DAY, b = a + 5 * HR; if (!D.one("SELECT id FROM bookings WHERE active=1 AND kind='vehicle' AND resource=? AND start<? AND end>?", p.vehicle_id, b, a)) { start = a; break; } }
    D.tx(() => {
      const id = 'WO-' + D.nextNo('wo', '', 5);
      D.insert('work_orders', { id, vehicle_id: p.vehicle_id, plan_id: p.id, kind: 'Preventive', issue: p.item + ' (due ' + (s.kmLeft != null && s.kmLeft <= 0 ? 'by mileage' : 'by date') + ')', priority: 'Normal', status: 'Scheduled', reported_by: 'scheduler', reported_at: now, provider: 'To be confirmed', block_from: start, block_to: start + 5 * HR, est: 0 });
      D.insert('bookings', { id: 'BK-WO-' + id, kind: 'vehicle', resource: p.vehicle_id, ref_type: 'work_order', ref_id: id, start, end: start + 5 * HR, active: 1 });
      D.audit(SYS, 'Maintenance', id, 'Preventive work order generated and calendar blocked', null, { vehicle: p.vehicle_id, item: p.item });
      N.notify({ role: 'Fleet Manager', title: 'Preventive maintenance scheduled — ' + p.vehicle_id, body: p.item + ' · ' + ymd(start) + ' ' + hm(start) + ' (calendar blocked)', link: 'vehicle:' + p.vehicle_id });
    }); n++;
  }
  return n;
}
function overruns(now) {
  let n = 0;
  for (const r of D.all("SELECT * FROM runs WHERE status='In Progress' AND planned_end < ?", now)) {
    // extend this run's commitment and detect which later bookings are affected
    const newEnd = now + 15 * MIN;
    const affectedV = r.vehicle_id ? O.conflictsFor('vehicle', r.vehicle_id, Math.max(r.planned_end, r.expected_end || 0), newEnd + r.clean_min * MIN, r.id) : [];
    const staff = D.all('SELECT * FROM run_staff WHERE run_id=? AND released_at IS NULL AND left_at IS NULL', r.id);
    const affectedE = staff.flatMap(s => O.conflictsFor('employee', s.emp_id, Math.max(r.planned_end, r.expected_end || 0), newEnd + r.clean_min * MIN, r.id).map(c => Object.assign(c, { emp: s.emp_id })));
    // the planned end is kept (reports and the dashboard measure lateness against it); only the projected end and the bookings move
    try { D.tx(() => { D.update('runs', r.id, { expected_end: newEnd }); O.syncBookings(r.id); }); } catch (e) { /* conflict: keep original commitment, report impact */ }
    const late = Math.round((now - r.planned_end) / MIN);
    if (late >= 15 && once('late:' + r.id + ':' + Math.floor(late / 60))) { n++; N.notify({ role: 'Dispatcher', title: 'Run running late — ' + r.id, body: late + ' min past its planned end' + (r.vehicle_id ? ' (' + r.vehicle_id + ')' : '') + '. Contact the team.', prio: late >= 60 ? 'High' : 'Normal', link: 'run:' + r.id }); }
    const all = affectedV.concat(affectedE).filter(c => c.ref_type === 'run');
    if (all.length) { const key = 'overrun:' + r.id + ':' + all.map(c => c.ref_id).sort().join(','); if (once(key)) { n++; N.notify({ role: 'Dispatcher', title: 'Overrun impact — ' + r.id, body: 'Running ' + Math.round((now - r.planned_end) / MIN) + ' min late. Affects ' + [...new Set(all.map(c => c.ref_id))].join(', ') + '. Open the run to see replacement alternatives.', prio: 'High', link: 'run:' + [...new Set(all.map(c => c.ref_id))][0] }); } }
  }
  return n;
}
function acknowledgements(now) {
  const lim = D.setting('ack_timeout_min', 15) * MIN; let n = 0;
  for (const s of D.all("SELECT s.*, r.planned_start, e.name FROM run_staff s JOIN runs r ON r.id=s.run_id JOIN employees e ON e.id=s.emp_id WHERE r.status='Awaiting Acknowledgement' AND s.ack_at IS NULL AND s.released_at IS NULL")) {
    const assigned = D.one("SELECT MAX(at) t FROM audit_log WHERE entity='Run' AND ref=? AND action='Status change'", s.run_id).t || now;
    if (s.planned_start - now > DAY) continue; // more than a day ahead: no chasing yet
    const base = Math.max(assigned, s.planned_start - DAY), steps = Math.floor((now - base) / lim), soon = s.planned_start - now <= 2 * HR;
    if (now - base > lim && once('ack:' + s.id + ':' + steps)) { n++; N.notify({ role: steps >= 2 ? 'Operations Manager' : 'Dispatcher', title: 'Assignment not acknowledged', body: s.name + ' · run ' + s.run_id + ' starts ' + ymd(s.planned_start) + ' ' + hm(s.planned_start) + ' (waiting ' + Math.round((now - assigned) / MIN) + ' min)', prio: soon ? 'High' : 'Normal', link: 'run:' + s.run_id }); }
  }
  return n;
}
function staleGps(now) {
  let n = 0;
  for (const r of D.all("SELECT r.*, v.pos_at, v.pos_kind FROM runs r JOIN vehicles v ON v.id=r.vehicle_id WHERE r.status='In Progress'")) {
    if (r.pos_kind === 'GPS' && now - r.pos_at > 5 * MIN && once('stale:' + r.id + ':' + Math.floor(r.pos_at / (30 * MIN)))) { n++; N.notify({ role: 'Dispatcher', title: 'GPS signal lost — ' + r.id, body: 'Last GPS position ' + Math.round((now - r.pos_at) / MIN) + ' min ago. Position shown as stale.', link: 'run:' + r.id }); }
  }
  return n;
}
/* A run that should have started but has not (hearse not on its way), and a run in progress that has never sent a position. */
function noStart(now) {
  let n = 0;
  for (const r of D.all("SELECT * FROM runs WHERE status IN ('Assigned','Awaiting Acknowledgement','Confirmed','Dispatched') AND actual_start IS NULL AND planned_start < ?", now - 10 * MIN)) {
    const late = Math.round((now - r.planned_start) / MIN), step = late >= 30 ? 2 : 1;
    if (once('nostart:' + r.id + ':' + step)) { n++; N.notify({ role: step === 2 ? 'Operations Manager' : 'Dispatcher', title: 'Run not started — ' + r.id, body: 'Planned start ' + hm(r.planned_start) + ', ' + late + ' min ago (status ' + r.status + (r.vehicle_id ? ', ' + r.vehicle_id : '') + '). Contact the driver.', prio: 'High', link: 'run:' + r.id }); }
  }
  return n;
}
function noPosition(now) {
  let n = 0;
  for (const r of D.all("SELECT r.*, v.pos_at, v.pos_kind FROM runs r LEFT JOIN vehicles v ON v.id=r.vehicle_id WHERE r.status='In Progress' AND r.actual_start < ?", now - 10 * MIN)) {
    const hasGps = D.one('SELECT 1 FROM gps_points WHERE run_id=? LIMIT 1', r.id);
    if (!hasGps && once('nogps:' + r.id)) { n++; N.notify({ role: 'Dispatcher', title: 'No position from run ' + r.id, body: 'Started ' + Math.round((now - r.actual_start) / MIN) + ' min ago and no GPS position has been received. Check the phone has location turned on and the app open.', link: 'run:' + r.id }); }
  }
  return n;
}
function leases(now) {
  let n = 0;
  for (const a of D.all("SELECT * FROM financing WHERE status='Active'")) {
    const s = FIN.schedule(a, ymd(now));
    s.rows.filter(r => r.status === 'Scheduled' && r.due <= addDays(ymd(now), 7)).forEach(r => { if (once('fin:' + a.id + ':' + r.due + ':' + (r.balloon ? 'b' : ''))) { n++; N.notify({ role: 'Finance Manager', title: 'Financing instalment due', body: a.ref + ' (' + (a.vehicle_id || '') + ') · Rs ' + r.payment.toLocaleString('en-US') + ' on ' + r.due, link: 'financing:' + a.id }); } });
    s.overdue.forEach(r => { if (once('finod:' + a.id + ':' + r.due)) { n++; N.notify({ role: 'Finance Manager', title: 'Financing instalment overdue', body: a.ref + ' · due ' + r.due, prio: 'High', link: 'financing:' + a.id }); } });
  }
  return n;
}
const JOBS = { compliance, maintenance, overruns, acknowledgements, staleGps, noStart, noPosition, leases };
function runAll(now) {
  now = now || Date.now(); const out = {};
  for (const [k, fn] of Object.entries(JOBS)) { const t0 = Date.now(); try { out[k] = fn(now); } catch (e) { out[k] = 'ERROR ' + e.message; console.error('[scheduler]', k, e); } D.insert('job_runs', { job: k, at: now, ms: Date.now() - t0, result: String(out[k]) }); }
  D.setSetting('scheduler_last_run', now); return out;
}
let timer = null;
function start(intervalMs) { if (timer) return; runAll(); timer = setInterval(() => runAll(), intervalMs || 60000); timer.unref && timer.unref(); }
function stop() { clearInterval(timer); timer = null; }
module.exports = { runAll, start, stop, JOBS };

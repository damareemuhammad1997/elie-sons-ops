'use strict';
/* Month-end closing validation. Lists every transaction that prevents a clean close of an operational month,
   with the responsible role and the people holding it. Used by the period lock and the closing exception report. */
const D = require('../db');
const C = require('./costing');
const { at, addDays, ymd, round2 } = require('../util');

function monthRange(m) { const a = at(m + '-01'), [y, mo] = m.split('-').map(Number), next = mo === 12 ? (y + 1) + '-01-01' : y + '-' + String(mo + 1).padStart(2, '0') + '-01'; return { a, b: at(next), from: m + '-01', to: addDays(next, -1) }; }
const officers = role => D.all('SELECT username FROM users WHERE role=? AND active=1', role).map(u => u.username);

function exceptions(month) {
  const R = monthRange(month), out = [];
  const add = (category, role, ref, description, amount) => out.push({ category, ref, description, amount: amount == null ? null : round2(amount), responsible: role, officers: officers(role) });
  // operations
  D.all("SELECT r.id, r.status, m.name FROM runs r JOIN missions m ON m.id=r.mission_id WHERE r.actual_start>=? AND r.actual_start<? AND r.status IN ('In Progress','Completed','Suspended')", R.a, R.b)
    .forEach(r => add('Unapproved vehicle run', 'Operations Manager', r.id, r.status + ' — ' + r.name + ': review and approve the run (or resolve the suspension)'));
  D.all("SELECT r.id, r.status FROM runs r WHERE r.actual_start IS NULL AND r.planned_start>=? AND r.planned_start<? AND r.status IN ('Draft','Planned','Assigned','Awaiting Acknowledgement','Confirmed','Dispatched')", R.a, R.b)
    .forEach(r => add('Planned run neither carried out nor cancelled', 'Dispatcher', r.id, r.status + ' — record the run or cancel it with a reason'));
  D.all("SELECT DISTINCT m.id, m.name, m.status FROM missions m JOIN runs r ON r.mission_id=m.id WHERE COALESCE(r.actual_start, r.planned_start)>=? AND COALESCE(r.actual_start, r.planned_start)<? AND m.status NOT IN ('Completed','Closed','Cancelled')", R.a, R.b)
    .forEach(m => add('Incomplete mission', 'Operations Manager', m.id, m.name + ' is ' + m.status));
  // costing
  for (const r of D.all("SELECT r.* FROM runs r WHERE r.actual_start>=? AND r.actual_start<? AND r.status IN ('Approved','Closed')", R.a, R.b)) {
    const k = C.runCost(r.id);
    if (k.adjustment) add('Outstanding cost adjustment', 'Finance Manager', r.id, k.adjustment.note, k.adjustment.difference);
    if (k.complete === false) add('Costing exception', 'Finance Manager', r.id, 'Cost incomplete: ' + (k.missing || []).join('; '));
  }
  D.all("SELECT o.id, o.vehicle_id, o.km FROM odometer o WHERE o.at>=? AND o.at<? AND o.status='Pending'", R.a, R.b).forEach(o => add('Mileage exception', 'Fleet Manager', o.id, o.vehicle_id + ' odometer ' + o.km + ' km awaiting review'));
  D.all("SELECT r.id FROM runs r WHERE r.actual_start>=? AND r.actual_start<? AND r.status NOT IN ('Cancelled') AND r.odo_end_id IS NULL AND r.status IN ('Completed','Approved','Closed')", R.a, R.b).forEach(r => add('Mileage exception', 'Fleet Manager', r.id, 'No ending odometer — distance not measured'));
  // expenses
  D.all("SELECT * FROM expenses WHERE at>=? AND at<? AND status IN ('Pending Approval','Returned for Amendment')", R.a, R.b).forEach(x => add('Pending expense approval', 'Finance Manager', x.id, x.category + ' · ' + x.supplier + ' · ' + x.status, x.gross));
  D.all("SELECT * FROM expenses WHERE at>=? AND at<? AND status NOT IN ('Rejected')", R.a, R.b).forEach(x => { const c = C.allocationCheck(x); if (!c.ok) add('Unresolved expense allocation', 'Finance Manager', x.id, c.problem, x.net); });
  D.all("SELECT * FROM expenses WHERE at>=? AND at<? AND status='Approved'", R.a, R.b).forEach(x => add('Approved expense not exported to accounting', 'Finance Manager', x.id, x.category + ' · ' + x.supplier, x.gross));
  // attendance & payroll
  D.all("SELECT a.id, a.emp_id, e.name FROM attendance a JOIN employees e ON e.id=a.emp_id WHERE a.clock_in>=? AND a.clock_in<? AND a.clock_out IS NULL", R.a, R.b).forEach(a => add('Missing clock-out', 'HR Officer', a.id, a.name + ' (' + a.emp_id + ')'));
  const days = new Map(D.all('SELECT * FROM timesheet_days WHERE date BETWEEN ? AND ?', R.from, R.to).map(t => [t.emp_id + '|' + t.date, t]));
  D.all("SELECT DISTINCT a.emp_id, e.name, a.clock_in FROM attendance a JOIN employees e ON e.id=a.emp_id WHERE a.clock_in>=? AND a.clock_in<?", R.a, R.b).forEach(a => { const d = ymd(a.clock_in), t = days.get(a.emp_id + '|' + d); if (t && t.status === 'reported') return; if (!t || !['HR approved', 'Exported'].includes(t.status)) { days.set(a.emp_id + '|' + d, { status: 'reported' }); add('Attendance not approved', t && t.status === 'Supervisor approved' ? 'HR Officer' : 'Operations Manager', a.emp_id + ' ' + d, a.name + ' — ' + (t ? t.status : 'not submitted/approved')); } });
  D.all("SELECT * FROM timesheet_days WHERE date BETWEEN ? AND ? AND status='HR approved' AND export_id IS NULL", R.from, R.to).forEach(t => add('Approved timesheet not exported to payroll', 'HR Officer', t.emp_id + ' ' + t.date, 'HR-approved day awaiting payroll export'));
  D.all("SELECT * FROM exports WHERE created_at>=? AND created_at<? AND status NOT LIKE 'Posted%'", R.a, R.b).forEach(e => add(e.kind === 'payroll' ? 'Payroll export not confirmed' : 'Accounting export not confirmed', e.kind === 'payroll' ? 'HR Officer' : 'Finance Manager', e.batch_ref, e.status + ' — total Rs ' + e.total, e.total));
  const byCat = {}; out.forEach(x => { byCat[x.category] = (byCat[x.category] || 0) + 1; });
  return { month, count: out.length, byCategory: byCat, items: out, generatedAt: Date.now() };
}
module.exports = { exceptions, monthRange };

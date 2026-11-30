'use strict';
/* Operational costing. Each vehicle run has exactly one cost status:
   Planned → Committed → Provisional actual → Approved actual (locked version) → Final (period reconciled & locked).
   Actual figures are derived only from actual data; anything estimated is flagged and the run is marked incomplete.
   Single source per cost: energy = consumption model (never purchases); vehicle overheads = standard rate; labour = approved
   activity time priced by the full day/week classification; expenses = direct only (items already in the standard rate or
   energy model are excluded and listed). */
const D = require('../db');
const F = require('./fleet');
const T = require('./time');
const { ymd, at, addDays, DAY, round2, AppError } = require('../util');

const STATUS_OF_RUN = { Draft: 'Planned', Planned: 'Planned', Assigned: 'Planned', 'Awaiting Acknowledgement': 'Planned', Confirmed: 'Committed', Dispatched: 'Committed', 'In Progress': 'Provisional actual', Completed: 'Provisional actual', Suspended: 'Provisional actual' };
const DIRECT_OK = ['Approved', 'Exported to Accounting', 'Posted', 'Paid/Reimbursed'];

function energy(v, km, ms) {
  const flags = [];
  if (!v) return { cost: 0, flags };
  if (v.power === 'Electric') {
    const c = F.evConsumption(v.id, ms), p = F.electricityPrice(v.id, ms); if (c.fallback) flags.push(c.basis); if (p.fallback) flags.push(p.basis);
    const kwh = km * c.kwh100 / 100; return { kind: 'Electricity', kwh: round2(kwh), price: round2(p.price), cost: round2(kwh * p.price), basis: [c.basis, p.basis], flags };
  }
  const fuelType = /Diesel/.test(v.power) ? 'Diesel' : 'Petrol';
  const eff = F.fuelEfficiency(v.id, ms - 365 * DAY, ms), l100 = eff ? eff.l100 : v.fuel_l100; if (!eff) flags.push('Manufacturer fuel consumption (insufficient verified full-to-full data)');
  const fp = F.fuelPrice(fuelType, ms); if (fp.fallback) flags.push(fp.basis);
  if (v.power === 'Plug-in hybrid') {
    const share = v.phev_ev_share || 0, ep = F.electricityPrice(v.id, ms); flags.push('Electric/fuel split uses configured share ' + Math.round(share * 100) + '% (approved methodology)'); if (ep.fallback) flags.push(ep.basis);
    const litres = km * (1 - share) * l100 / 100, kwh = km * share * (v.ev_kwh100 || 20) / 100;
    return { kind: 'Fuel + electricity', litres: round2(litres), kwh: round2(kwh), fuelPrice: round2(fp.price), price: round2(ep.price), cost: round2(litres * fp.price + kwh * ep.price), basis: ['Fuel ' + l100 + ' L/100 km', fp.basis, ep.basis], flags };
  }
  const litres = km * l100 / 100; return { kind: fuelType, litres: round2(litres), l100, price: round2(fp.price), cost: round2(litres * fp.price), basis: [(eff ? 'Verified full-to-full ' : 'Manufacturer ') + l100 + ' L/100 km', fp.basis], flags };
}
/* ---------- expense allocation: every direct expense is allocated exactly once, and the allocations add up to the expense ---------- */
const BASES = ['run', 'mission', 'km', 'hours', 'percent', 'cases'];
function runHours(r) { const a = r.actual_start || r.planned_start, b = r.actual_end || r.planned_end; return Math.max(0, (b - a) / 3600e3); }
/** Allocate one expense: returns [{ level: 'run'|'mission'|'case', id, amount, share }] whose amounts sum exactly to the expense net amount. */
function allocate(x) {
  const net = round2(x.net), basis = x.alloc_basis || (x.run_id ? 'run' : x.mission_id ? 'mission' : null), list = D.J(x.alloc, []);
  const split = (items, weightOf, level) => {
    // destinations are consolidated (a destination listed twice receives the sum of its shares) so nothing can disappear
    const m = new Map(); items.forEach(it => { const id = it.id || it.run_id || it.case_id; m.set(id, (m.get(id) || 0) + Math.max(0, weightOf(it) || 0)); });
    const ids = [...m.keys()], w = ids.map(k => m.get(k)), tot = w.reduce((s, v) => s + v, 0);
    if (!ids.length) return [];
    const parts = ids.map((id, i) => ({ level, id, share: tot > 0 ? w[i] / tot : 1 / ids.length }));
    // rounding in integer cents by the largest-remainder method: every share gets the whole cents of its exact amount,
    // the cents left over go one each to the shares with the largest remainders (ties: larger weight, then listed order).
    // No share can become negative and the shares always add up to the expense exactly, whatever the number of destinations.
    const sign = net < 0 ? -1 : 1, cents = Math.round(Math.abs(net) * 100);
    const exact = parts.map(p => cents * p.share), base = exact.map(v => Math.floor(v + 1e-9));
    let left = cents - base.reduce((t, v) => t + v, 0);
    const order = parts.map((p, i) => i).sort((i, j) => (exact[j] - base[j]) - (exact[i] - base[i]) || w[j] - w[i] || i - j);
    for (let k = 0; left > 0; k = (k + 1) % order.length, left--) base[order[k]]++;
    parts.forEach((p, i) => { p.amount = sign * base[i] / 100; });
    return parts;
  };
  if (basis === 'run') return x.run_id ? [{ level: 'run', id: x.run_id, amount: net, share: 1 }] : [];
  if (basis === 'mission') return x.mission_id ? [{ level: 'mission', id: x.mission_id, amount: net, share: 1 }] : [];
  if (basis === 'cases') return split(list, it => +it.pct, 'case');
  if (basis === 'percent') return split(list, it => +it.pct, 'run');
  if (basis === 'km' || basis === 'hours') {
    const runs = (list.length ? list.map(it => D.one("SELECT * FROM runs WHERE id=? AND status<>'Cancelled'", it.run_id || it.id)).filter(Boolean) : D.all("SELECT * FROM runs WHERE mission_id=? AND status<>'Cancelled' ORDER BY seq", x.mission_id));
    return split(runs, r => basis === 'km' ? F.runDistance(r).km : runHours(r), 'run');
  }
  return [];
}
/** Validation of an allocation before the expense is saved: valid numbers, each share 0 < % ≤ 100, total exactly 100 %,
    no duplicate destination, every destination exists, is not cancelled, belongs to the expense's mission (for runs)
    and is inside the user's authorised scope. */
function validateAllocation(b, ctx) {
  const basis = b.alloc_basis || (b.run_id ? 'run' : 'mission'), bad = m => { throw new AppError(400, 'ALLOCATION', m); };
  if (!BASES.includes(basis)) bad('Unknown allocation basis.');
  const scopeRun = r => { const m = D.one('SELECT * FROM missions WHERE id=?', r.mission_id); if (ctx && m && !ctx.inScope(m.branch_id, m.entity_id)) bad('Run ' + r.id + ' is outside your authorised branch/entity.'); return m; };
  const runOk = id => { const r = D.one('SELECT * FROM runs WHERE id=?', String(id || '')); if (!r) bad('Vehicle run ' + id + ' does not exist.'); if (r.status === 'Cancelled') bad('Vehicle run ' + id + ' is cancelled and cannot receive costs.'); if (b.mission_id && r.mission_id !== b.mission_id) bad('Vehicle run ' + id + ' does not belong to mission ' + b.mission_id + '.'); scopeRun(r); return r; };
  if (basis === 'run') { if (!b.run_id) bad('Select the vehicle run the expense belongs to.'); runOk(b.run_id); }
  if (['mission', 'km', 'hours'].includes(basis)) { if (!b.mission_id) bad('Select the mission the expense belongs to.'); const m = D.one('SELECT * FROM missions WHERE id=?', b.mission_id); if (!m) bad('Mission ' + b.mission_id + ' does not exist.'); if (m.status === 'Cancelled') bad('Mission ' + b.mission_id + ' is cancelled.'); if (ctx && !ctx.inScope(m.branch_id, m.entity_id)) bad('Mission ' + b.mission_id + ' is outside your authorised branch/entity.'); }
  if (basis === 'km' || basis === 'hours') {
    const list = b.alloc || [], ids = list.map(it => it.run_id || it.id);
    if (new Set(ids).size !== ids.length) bad('The same vehicle run is listed more than once.');
    ids.forEach(runOk);
    const n = list.length ? ids.length : D.one("SELECT COUNT(*) n FROM runs WHERE mission_id=? AND status<>'Cancelled'", b.mission_id).n; if (!n) bad('Mission ' + b.mission_id + ' has no active vehicle run to share the expense between.');
  }
  if (basis === 'percent' || basis === 'cases') {
    const list = b.alloc || []; if (!Array.isArray(list) || list.length < 2) bad('A shared expense needs at least two ' + (basis === 'cases' ? 'funeral cases' : 'vehicle runs') + '.');
    const ids = list.map(it => basis === 'cases' ? it.case_id : it.run_id);
    if (ids.some(id => !id)) bad('Every share needs a destination.');
    if (new Set(ids).size !== ids.length) bad('The same ' + (basis === 'cases' ? 'funeral case' : 'vehicle run') + ' is listed more than once — combine the percentages into one line.');
    list.forEach(it => { const v = it.pct; if (typeof v !== 'number' && (typeof v !== 'string' || !/^\s*\d+(\.\d+)?\s*$/.test(v))) bad('Percentage "' + v + '" is not a valid number.'); const n = +v; if (!Number.isFinite(n) || n <= 0 || n > 100) bad('Each percentage must be more than 0% and at most 100% (received ' + v + '%).'); });
    const tot = round2(list.reduce((t, it) => t + +it.pct, 0)); if (Math.abs(tot - 100) > 0.005) bad('The percentages add up to ' + tot + '%; they must total exactly 100%.');
    if (basis === 'percent') { const cs = new Set(ids.map(runOk).map(r => (D.one('SELECT case_id FROM missions WHERE id=?', r.mission_id) || {}).case_id || r.mission_id)); if (!b.mission_id && cs.size > 1) bad('Runs of different funeral cases cannot share one expense by run percentages — use "shared between funeral cases".'); }
    else ids.forEach(id => { const c = D.one('SELECT * FROM cases WHERE id=?', id); if (!c) bad('Funeral case ' + id + ' does not exist.'); if (c.status === 'Cancelled') bad('Funeral case ' + id + ' is cancelled.'); if (ctx && !ctx.inScope(c.branch_id, c.entity_id)) bad('Funeral case ' + id + ' is outside your authorised branch/entity.'); });
  }
  return basis;
}
/** Allocation reconciliation of one expense: the recognised amounts must equal the expense exactly. */
function allocationCheck(x) {
  const basis = x.alloc_basis || (x.run_id ? 'run' : x.mission_id ? 'mission' : null);
  if (x.cost_policy !== 'direct') return { ok: true, recognised: null };
  if (!basis) return { ok: true, recognised: 0, parts: [], unallocated: true, problem: null };
  const parts = allocate(x), recognised = round2(parts.reduce((t, p) => t + p.amount, 0));
  const missing = parts.filter(p => p.level === 'run' ? !D.one("SELECT id FROM runs WHERE id=? AND status<>'Cancelled'", p.id) : p.level === 'mission' ? !D.one('SELECT id FROM missions WHERE id=?', p.id) : !D.one('SELECT id FROM cases WHERE id=?', p.id));
  return { ok: parts.length > 0 && !missing.length && Math.abs(recognised - round2(x.net)) < 0.005, recognised, expense: round2(x.net), parts, problem: !parts.length ? 'No valid destination (e.g. all runs cancelled)' : missing.length ? 'Destination no longer valid: ' + missing.map(p => p.id).join(', ') : Math.abs(recognised - x.net) >= 0.005 ? 'Recognised ' + recognised + ' ≠ expense ' + x.net : null };
}
/** Expenses for one run. mode 'provisional' adds pending expenses (shown separately); approved costs use APPROVED expenses only. */
function expensesFor(r, mode) {
  const rows = D.all("SELECT * FROM expenses WHERE (run_id=? OR mission_id=? OR alloc LIKE ?) AND status NOT IN ('Rejected','Returned for Amendment')", r.id, r.mission_id, '%' + r.id + '%');
  const direct = [], excluded = [], pending = [];
  rows.forEach(x => {
    const mp = allocate(x).filter(a => a.level === 'run' && a.id === r.id); if (!mp.length) return; const mine = { amount: round2(mp.reduce((t, a) => t + a.amount, 0)), share: mp.reduce((t, a) => t + a.share, 0) };
    const line = { id: x.id, category: x.category, net: mine.amount, expense: x.net, basis: x.alloc_basis || 'run', share: round2(mine.share * 100) };
    if (x.cost_policy !== 'direct') excluded.push(Object.assign(line, { reason: x.cost_policy === 'in_energy_model' ? 'Energy is costed through the consumption model — purchase not charged again' : 'Included in the vehicle standard rate — not charged again' }));
    else if (DIRECT_OK.includes(x.status)) direct.push(line);
    else pending.push(Object.assign(line, { status: x.status }));
  });
  const appr = round2(direct.reduce((s, x) => s + x.net, 0)), pend = round2(pending.reduce((s, x) => s + x.net, 0));
  return { direct, excluded, pending, approvedTotal: appr, pendingTotal: pend, total: mode === 'provisional' ? round2(appr + pend) : appr };
}
/** Direct expenses charged at mission or case level (never duplicated onto the runs). */
function levelExpenses(level, id) {
  const rows = level === 'mission' ? D.all("SELECT * FROM expenses WHERE mission_id=? AND cost_policy='direct' AND status NOT IN ('Rejected','Returned for Amendment')", id) : D.all("SELECT * FROM expenses WHERE alloc_basis='cases' AND alloc LIKE ? AND cost_policy='direct' AND status NOT IN ('Rejected','Returned for Amendment')", '%' + id + '%');
  return rows.map(x => { const ps = allocate(x).filter(p => p.level === level && p.id === id), a = ps.length ? { amount: round2(ps.reduce((t, p) => t + p.amount, 0)), share: ps.reduce((t, p) => t + p.share, 0) } : null; return a && { id: x.id, category: x.category, supplier: x.supplier, net: a.amount, expense: x.net, share: round2(a.share * 100), status: x.status, approved: DIRECT_OK.includes(x.status) }; }).filter(Boolean);
}

/** Compute (not store) the cost of a run in its current status. */
function computeRun(runId, now, opts) {
  now = now || Date.now(); opts = opts || {};
  const r = D.one('SELECT * FROM runs WHERE id=?', runId); if (!r) throw new AppError(404, 'NOT_FOUND', 'Run not found');
  const v = r.vehicle_id && D.one('SELECT * FROM vehicles WHERE id=?', r.vehicle_id);
  const status = r.status === 'Cancelled' ? (r.actual_start ? 'Provisional actual' : 'Cancelled') : STATUS_OF_RUN[r.status] || 'Provisional actual';
  const planned = status === 'Planned' || status === 'Committed';
  const missing = [], flags = [];
  let km, kmBasis, ms;
  if (planned) { km = D.one('SELECT COALESCE(SUM(km_est),0) k FROM legs WHERE run_id=?', runId).k; kmBasis = 'Planned route estimate'; ms = r.planned_start; }
  else {
    const d = F.runDistance(r); km = d.km; kmBasis = d.basis === 'odometer' ? (d.verified ? 'Odometer (verified)' : 'Odometer (pending verification)') : d.basis === 'gps' ? 'GPS-measured' : 'ESTIMATE — no odometer or GPS distance';
    if (d.basis === 'estimate') missing.push('Measured distance (odometer readings)'); else if (d.basis === 'gps') flags.push('Distance from GPS — odometer readings missing');
    if (!r.actual_end && r.status !== 'In Progress') missing.push('Actual end time');
    ms = r.actual_start || r.planned_start;
  }
  const en = energy(v, km, ms); en.flags.forEach(f => flags.push('Energy: ' + f));
  const sr = v && F.stdRate(v.id, ymd(ms)); const vehStd = sr ? round2(km * sr.rate) : 0; if (v && !sr) missing.push('Vehicle standard rate');
  const labour = T.runLabour(runId, planned ? 'planned' : 'actual', now);
  labour.forEach(l => { if (l.missing) missing.push(l.missingAttendanceMin >= 1 ? 'Attendance record for ' + l.name + ' (' + Math.round(l.missingAttendanceMin) + ' min of run activity outside clock-in/clock-out)' : 'Activity time for ' + l.name); if (l.cost.missingRate) missing.push('Pay rate for ' + l.name); (l.flags || []).filter(f => f !== 'Planned participation').forEach(f => flags.push(l.name + ': ' + f)); });
  const ex = planned ? { direct: [], excluded: [], pending: [], total: 0, approvedTotal: 0, pendingTotal: 0 } : expensesFor(r, opts.forApproval ? 'approved' : 'provisional');
  if (ex.pending.length) flags.push(ex.pending.length + ' direct expense(s) awaiting approval' + (opts.forApproval ? ' — EXCLUDED from the approved cost; an adjustment will follow when Finance decides' : ' — included provisionally'));
  const lab = round2(labour.reduce((s, l) => s + l.cost.total, 0));
  const out = {
    run: runId, mission: r.mission_id, vehicle: r.vehicle_id, status, complete: !missing.length && !planned, missing, flags,
    km: round2(km), kmBasis, energy: en, vehicleStandard: { rate: sr ? sr.rate : null, components: sr ? D.J(sr.components, []) : [], cost: vehStd, from: sr && sr.from_date },
    labour: labour.map(l => ({ emp: l.emp, name: l.name, role: l.role, hours: l.hours || 0, minutes: l.min, normal: l.cost.base, premium: l.cost.premium, allowance: l.cost.allowance, employer: l.cost.employer, total: l.cost.total, activities: l.activities, released: l.released, flags: l.flags, unpaidBreakMin: l.unpaidBreakMin || 0, missingAttendanceMin: l.missingAttendanceMin || 0 })),
    labourTotal: lab, labourOT: round2(labour.reduce((s, l) => s + (l.cost.lines || []).filter(x => x.code !== 'NORMAL').reduce((q, x) => q + x.pay, 0), 0)),
    expenses: ex, total: round2(en.cost + vehStd + lab + ex.total), date: ymd(ms), computedAt: now
  };
  return out;
}
/** Cost of a run as reported: locked version if approved, else computed. */
function runCost(runId, now) {
  const v = D.one("SELECT * FROM cost_versions WHERE scope='run' AND ref_id=? ORDER BY version DESC LIMIT 1", runId);
  if (v) {
    const d = JSON.parse(v.data); d.status = v.status; d.version = v.version; d.lockedAt = v.created_at; d.approvedBy = v.created_by;
    // expenses decided (approved / rejected) after the cost was locked are shown as an adjustment awaiting a new approved version
    const r = D.one('SELECT * FROM runs WHERE id=?', runId), cur = expensesFor(r, 'approved'), lockedExp = (d.expenses && (d.expenses.approvedTotal != null ? d.expenses.approvedTotal : d.expenses.total)) || 0;
    const diff = round2(cur.approvedTotal - lockedExp);
    d.adjustment = (diff || cur.pending.length) ? { expensesNow: cur.approvedTotal, expensesLocked: lockedExp, difference: diff, pending: cur.pending, note: diff ? 'Approved expenses changed by Rs ' + diff + ' since this cost version was locked — re-approve to post the adjustment' : cur.pending.length + ' expense(s) still awaiting Finance decision' } : null;
    return d;
  }
  return computeRun(runId, now);
}
function approveRunCost(ctx, runId, reason) {
  const c = computeRun(runId, ctx.now, { forApproval: true }); // approved actual cost = verified costs only; pending expenses excluded
  if (c.status !== 'Provisional actual') throw new AppError(409, 'NOT_ACTUAL', 'Only actual (completed) runs can have their cost approved.');
  if (c.missing.length) throw new AppError(409, 'COST_INCOMPLETE', 'Cost cannot be approved while information is missing: ' + c.missing.join('; ') + '.');
  const last = D.one("SELECT MAX(version) v FROM cost_versions WHERE scope='run' AND ref_id=?", runId).v || 0;
  if (last && !reason) throw new AppError(400, 'REASON_REQUIRED', 'A reason is required to re-approve a previously approved cost.');
  c.status = 'Approved actual'; c.excludedPendingExpenses = c.expenses.pending;
  D.insert('cost_versions', { id: 'CV-' + runId + '-' + (last + 1), scope: 'run', ref_id: runId, version: last + 1, status: 'Approved actual', data: JSON.stringify(c), reason: reason || null, created_by: ctx.user.username, created_at: ctx.now, period: c.date.slice(0, 7) });
  D.audit(ctx, 'Cost version', runId, 'Approved cost version ' + (last + 1), null, { total: c.total }, reason);
  return c;
}
function caseCost(caseId, now) {
  const c = D.one('SELECT * FROM cases WHERE id=?', caseId);
  const runs = D.all("SELECT r.id, r.mission_id, r.vehicle_id, r.status, m.name mname FROM runs r JOIN missions m ON m.id=r.mission_id WHERE m.case_id=? ORDER BY r.planned_start", caseId);
  const B = { Budgeted: c.budget || 0, Planned: 0, Committed: 0, 'Provisional actual': 0, 'Approved actual': 0, Final: 0 };
  const lines = runs.map(r => { const k = runCost(r.id, now); if (B[k.status] != null) B[k.status] += k.total; return { run: r.id, mission: r.mission_id, missionName: r.mname, vehicle: r.vehicle_id, runStatus: r.status, cost: k }; });
  // direct expenses charged to a mission as a whole, or shared between cases — counted once, never on each vehicle
  const other = D.all('SELECT id, name FROM missions WHERE case_id=?', caseId).flatMap(m => levelExpenses('mission', m.id).map(x => Object.assign(x, { level: 'Mission ' + m.name }))).concat(levelExpenses('case', caseId).map(x => Object.assign(x, { level: 'Shared between cases' })));
  other.forEach(x => { B[x.approved ? 'Approved actual' : 'Provisional actual'] += x.net; });
  Object.keys(B).forEach(k => B[k] = round2(B[k]));
  const act = lines.filter(l => ['Provisional actual', 'Approved actual', 'Final'].includes(l.cost.status));
  const live = runs.filter(r => r.status !== 'Cancelled'), outstanding = live.filter(r => ['Draft', 'Planned', 'Assigned', 'Awaiting Acknowledgement', 'Confirmed', 'Dispatched', 'In Progress'].includes(r.status));
  const pendingOps = live.filter(r => ['Completed', 'Suspended'].includes(r.status)), pendingFin = D.all("SELECT id, gross, status FROM expenses WHERE case_id=? AND status='Pending Approval'", caseId).concat(lines.flatMap(l => (l.cost.adjustment && l.cost.adjustment.pending || []).concat(l.cost.expenses && l.cost.expenses.pending || []).map(p => ({ id: p.id, status: p.status || 'Pending Approval' })))).concat(other.filter(x => !x.approved).map(x => ({ id: x.id, status: x.status })));
  const pendFinIds = [...new Set(pendingFin.map(x => x.id))];
  const adjustments = lines.filter(l => l.cost.adjustment && l.cost.adjustment.difference).map(l => ({ run: l.run, difference: l.cost.adjustment.difference }));
  const incomplete = act.filter(l => l.cost.complete === false);
  const st = {
    operational: outstanding.length ? (live.some(r => r.status !== 'Planned' && r.status !== 'Draft' && !outstanding.includes(r)) || live.some(r => r.status === 'In Progress') ? 'Operations ongoing' : 'Operations not started') : live.length ? 'All operations completed' : 'No operations',
    actualToDateComplete: incomplete.length === 0, outstandingRuns: outstanding.map(r => r.id), outstandingPlannedCommitted: round2(B.Planned + B.Committed),
    pendingOperationalApprovals: pendingOps.map(r => r.id), pendingFinancialApprovals: pendFinIds, adjustmentsAwaitingReapproval: adjustments,
    allOperationsComplete: live.length > 0 && !outstanding.length, allCostsApproved: live.length > 0 && !outstanding.length && !pendingOps.length && !pendFinIds.length && !adjustments.length && act.every(l => ['Approved actual', 'Final'].includes(l.cost.status)),
    final: live.length > 0 && act.length === live.length && act.every(l => l.cost.status === 'Final') && !pendFinIds.length && !adjustments.length
  };
  st.label = st.final ? 'Final — reconciled and locked' : st.allCostsApproved ? 'All costs approved' : !st.allOperationsComplete ? 'Operations outstanding — costs not complete' : pendingOps.length ? 'Awaiting operational approval' : pendFinIds.length || adjustments.length ? 'Awaiting financial approval / adjustment' : 'Provisional';
  return { case: caseId, buckets: B, actualToDate: round2(B['Provisional actual'] + B['Approved actual'] + B.Final), expectedTotal: round2(B.Planned + B.Committed + B['Provisional actual'] + B['Approved actual'] + B.Final),
    actualComplete: st.allCostsApproved, completion: st, otherExpenses: other, km: round2(act.reduce((s, l) => s + l.cost.km, 0)), staffHours: round2(act.reduce((s, l) => s + l.cost.labour.reduce((q, x) => q + x.hours, 0), 0)), lines };
}
/** Actual run costs whose run STARTED inside the period — never the lifetime cost of a case. */
function periodRuns(from, to, f) {
  f = f || {};
  return D.all(`SELECT r.*, m.case_id, m.kind mkind, m.branch_id, m.entity_id FROM runs r JOIN missions m ON m.id=r.mission_id
    WHERE r.actual_start>=? AND r.actual_start<? AND r.status NOT IN ('Draft','Cancelled')
    AND (?='' OR m.branch_id=?) AND (?='' OR m.entity_id=?) AND (?='' OR r.vehicle_id=?) AND (?='' OR EXISTS(SELECT 1 FROM run_staff s WHERE s.run_id=r.id AND s.emp_id=?)) AND (?='' OR m.case_id=?) AND (?='' OR m.id=?)`,
    from, to, f.branch || '', f.branch || '', f.entity || '', f.entity || '', f.vehicle || '', f.vehicle || '', f.employee || '', f.employee || '', f.case || '', f.case || '', f.mission || '', f.mission || '');
}
module.exports = { allocationCheck, allocate, validateAllocation, levelExpenses, expensesFor, computeRun, runCost, approveRunCost, caseCost, periodRuns, energy, STATUS_OF_RUN };

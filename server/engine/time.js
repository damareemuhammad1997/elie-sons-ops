'use strict';
/* Working-time engine. Time is split EXACTLY (millisecond precision) at: shift start/end (incl. overnight shifts),
   midnight, public-holiday boundaries (midnight-based), night-work window edges, meal breaks, daily thresholds,
   weekly thresholds and pay-rule / rate effective dates (all date-based → midnight). No sampling or rounding. */
const D = require('../db');
const { ymd, hm, at, dow, addDays, weekKey, MIN, HR, DAY, AppError, round2 } = require('../util');

const CAT_LABEL = { normal: 'Normal', ot: 'Overtime', rest: 'Rest-day work', rest_ot: 'Rest-day work beyond normal hours', ph: 'Public holiday work', ph_ot: 'Public holiday work beyond normal hours' };
const PAY_CODE = { normal: 'NORMAL', ot: 'OT', rest: 'REST', rest_ot: 'RESTOT', ph: 'PH', ph_ot: 'PHOT' };

function schedOf(empId, date) {
  const r = D.one('SELECT s.* FROM emp_schedules es JOIN schedules s ON s.id=es.schedule_id WHERE es.emp_id=? AND es.from_date<=? ORDER BY es.from_date DESC LIMIT 1', empId, date);
  return r;
}
/** The shift that STARTS on local date `date` for the employee (rotating rosters override the pattern). */
function shiftFor(empId, date, cache) {
  const key = empId + '|' + date; if (cache && key in cache) return cache[key];
  let s = null;
  const ov = D.one('SELECT * FROM roster_overrides WHERE emp_id=? AND date=?', empId, date);
  let day = null;
  if (ov) day = ov.off ? null : ov;
  else { const sc = schedOf(empId, date); if (sc) day = D.one('SELECT * FROM schedule_days WHERE schedule_id=? AND dow=?', sc.id, dow(date)); }
  if (day && day.start && day.end) {
    const a = at(date, day.start), b = day.end <= day.start ? at(addDays(date, 1), day.end) : at(date, day.end);
    let ba = null, bb = null;
    if (day.break_start && day.break_end) { ba = at(day.break_start < day.start ? addDays(date, 1) : date, day.break_start); bb = at(day.break_end < day.start ? addDays(date, 1) : date, day.break_end); if (bb <= ba) bb += DAY; }
    s = { date, a, b, ba, bb, breakPaid: !!(day.break_paid), minutes: (b - a) / MIN - (ba && !day.break_paid ? (bb - ba) / MIN : 0) };
  }
  if (cache) cache[key] = s; return s;
}
const ruleAt = date => { const r = D.one('SELECT * FROM pay_rules WHERE from_date<=? ORDER BY from_date DESC LIMIT 1', date); if (!r) throw new AppError(500, 'NO_PAY_RULE', 'No pay rule effective on ' + date); return r; };
const rateAt = (empId, date) => { const r = D.one('SELECT rate FROM emp_rates WHERE emp_id=? AND from_date<=? ORDER BY from_date DESC LIMIT 1', empId, date); return r ? r.rate : null; };
const holiday = date => D.one('SELECT * FROM holidays WHERE date=?', date);

/** Remove sub-intervals (unpaid breaks) from [a,b). */
function subtract(a, b, cuts) {
  let parts = [[a, b]];
  for (const c of cuts) { const n = []; for (const [x, y] of parts) { if (c.b <= x || c.a >= y) { n.push([x, y]); continue; } if (c.a > x) n.push([x, c.a]); if (c.b < y) n.push([c.b, y]); } parts = n; }
  return parts.filter(p => p[1] > p[0]);
}

/** Classify worked intervals for one employee. intervals: [{a,b,att,breaks:[{a,b,paid}], open}] — must cover whole ISO weeks for weekly thresholds. */
function classifyIntervals(empId, intervals) {
  const cache = {}, pieces = [], flags = [];
  const rule0 = intervals.length ? ruleAt(ymd(intervals[0].a)) : null;
  for (const iv of intervals) {
    let cuts = (iv.breaks || []).filter(x => !x.paid && x.b > x.a).map(x => ({ a: Math.max(iv.a, x.a), b: Math.min(iv.b, x.b) })).filter(x => x.b > x.a);
    if (!(iv.breaks || []).length) {
      // no recorded break: deduct the scheduled unpaid meal break if the whole window was worked
      for (const d of [addDays(ymd(iv.a), -1), ymd(iv.a), ymd(iv.b - 1)]) { const s = shiftFor(empId, d, cache); if (s && s.ba && !s.breakPaid && s.ba >= iv.a && s.bb <= iv.b && !cuts.some(c => c.a === s.ba)) { cuts.push({ a: s.ba, b: s.bb }); iv.autoBreak = (iv.autoBreak || 0) + (s.bb - s.ba) / MIN; } }
    }
    for (const [A, B] of subtract(iv.a, iv.b, cuts)) {
      const bounds = new Set([A, B]);
      for (let d = addDays(ymd(A), -1); d <= ymd(B); d = addDays(d, 1)) {
        bounds.add(at(d)); const s = shiftFor(empId, d, cache); if (s) { bounds.add(s.a); bounds.add(s.b); }
        const r = ruleAt(d); bounds.add(at(d, r.night_start)); bounds.add(at(d, r.night_end));
      }
      const bs = [...bounds].filter(x => x >= A && x <= B).sort((x, y) => x - y);
      for (let i = 0; i < bs.length - 1; i++) {
        const p = bs[i], q = bs[i + 1]; if (q <= p) continue; const mid = p + (q - p) / 2, cal = ymd(mid);
        const sToday = shiftFor(empId, cal, cache), sPrev = shiftFor(empId, addDays(cal, -1), cache);
        const cover = sToday && mid >= sToday.a && mid < sToday.b ? sToday : sPrev && mid >= sPrev.a && mid < sPrev.b ? sPrev : null;
        const workingDay = !!sToday || !!(sPrev && sPrev.b > at(cal));
        const workDate = cover ? cover.date : cal;
        const ph = !!holiday(cal), r = ruleAt(cal);
        const h = hm(mid), night = r.night_start > r.night_end ? (h >= r.night_start || h < r.night_end) : (h >= r.night_start && h < r.night_end);
        const cat = ph ? (cover ? 'ph' : 'ph_ot') : cover ? 'normal' : workingDay ? 'ot' : 'rest';
        pieces.push({ a: p, b: q, cat, night, date: workDate, cal, att: iv.att, open: !!iv.open, inShift: !!cover });
      }
    }
  }
  pieces.sort((x, y) => x.a - y.a);
  // daily threshold: normal/rest/ph minutes beyond the daily limit move to the corresponding overtime category
  const byDate = {}; pieces.forEach(p => (byDate[p.date] = byDate[p.date] || []).push(p));
  const out = [];
  for (const date of Object.keys(byDate).sort()) {
    const sc = schedOf(empId, date), s = shiftFor(empId, date, cache);
    const limit = sc && sc.daily_threshold_min != null ? sc.daily_threshold_min : (s ? s.minutes : 480);
    let used = { normal: 0, rest: 0, ph: 0 }; const up = { normal: 'ot', rest: 'rest_ot', ph: 'ph_ot' };
    for (const p of byDate[date]) {
      if (!(p.cat in used)) { out.push(p); continue; }
      const len = (p.b - p.a) / MIN, room = Math.max(0, limit - used[p.cat]);
      if (len <= room) { used[p.cat] += len; out.push(p); }
      else if (room <= 0) out.push(Object.assign({}, p, { cat: up[p.cat], why: 'daily' }));
      else { const cut = p.a + room * MIN; used[p.cat] += room; out.push(Object.assign({}, p, { b: cut })); out.push(Object.assign({}, p, { a: cut, cat: up[p.cat], why: 'daily' })); }
    }
  }
  out.sort((x, y) => x.a - y.a);
  // weekly threshold: cumulative normal minutes in the ISO week beyond the contractual weekly hours become overtime
  const final = [], wk = {};
  for (const p of out) {
    if (p.cat !== 'normal') { final.push(p); continue; }
    const sc = schedOf(empId, p.date), lim = sc ? sc.weekly_threshold_min : 2700, k = weekKey(p.date); wk[k] = wk[k] || 0;
    const len = (p.b - p.a) / MIN, room = Math.max(0, lim - wk[k]);
    if (len <= room) { wk[k] += len; final.push(p); }
    else if (room <= 0) final.push(Object.assign({}, p, { cat: 'ot', why: 'weekly' }));
    else { const cut = p.a + room * MIN; wk[k] += room; final.push(Object.assign({}, p, { b: cut })); final.push(Object.assign({}, p, { a: cut, cat: 'ot', why: 'weekly' })); }
  }
  return { pieces: final.map(p => Object.assign(p, { min: (p.b - p.a) / MIN })), flags };
}
/** Price classified pieces with the rate and pay rule effective on each piece's date. */
function costPieces(empId, pieces) {
  let t = { normal: 0, ot: 0, rest: 0, rest_ot: 0, ph: 0, ph_ot: 0, night: 0, base: 0, premium: 0, allowance: 0, employer: 0, total: 0, missingRate: false, lines: [] };
  for (const p of pieces) {
    const r = ruleAt(p.date), rate = rateAt(empId, p.date);
    t[p.cat] += p.min; if (p.night) t.night += p.min; // hours are classified even when no pay rate is on file
    if (rate == null) { t.missingRate = true; continue; }
    const mult = { normal: 1, ot: r.ot_mult, rest: r.rest_mult, rest_ot: r.rest_ot_mult, ph: r.ph_mult, ph_ot: r.ph_ot_mult }[p.cat];
    const hrs = p.min / 60, pay = hrs * rate * mult, allow = p.night ? hrs * r.night_allow : 0, emp = pay * r.employer_pct / 100;
    t.base += hrs * rate; t.premium += pay - hrs * rate; t.allowance += allow; t.employer += emp; t.total += pay + allow + emp;
    t.lines.push({ date: p.date, code: PAY_CODE[p.cat], min: p.min, rate, mult, pay: round2(pay), night: p.night, allow: round2(allow), employer: round2(emp), rule: r.id });
  }
  ['base', 'premium', 'allowance', 'employer', 'total'].forEach(k => t[k] = round2(t[k])); return t;
}
function weekStart(ms) { const d = ymd(ms), w = (dow(d) + 6) % 7; return at(addDays(d, -w)); }
function attendanceIntervals(empId, from, to, now) {
  now = now || Date.now();
  const rows = D.all('SELECT * FROM attendance WHERE emp_id=? AND clock_in < ? AND COALESCE(clock_out, ?) > ? ORDER BY clock_in', empId, to, now, from);
  return rows.map(a => {
    let b = a.clock_out, open = false, missing = false;
    if (!b) { open = true; if (ymd(a.clock_in) === ymd(now) || now - a.clock_in < 16 * HR) b = Math.max(a.clock_in + 1, now); else { missing = true; b = a.clock_in + 1; } }
    const breaks = D.all('SELECT * FROM breaks WHERE attendance_id=?', a.id).map(x => ({ a: x.start, b: x.end || now, paid: !!x.paid }));
    return { a: a.clock_in, b, att: a.id, breaks, open, missing, status: a.status, source: a.source };
  });
}
/** Classify an employee's actual attendance over [from,to), extending to whole ISO weeks so weekly thresholds are applied correctly. */
function classifyEmployee(empId, from, to, now) {
  const wf = weekStart(from), wt = weekStart(to - 1) + 7 * DAY;
  const ivs = attendanceIntervals(empId, wf, wt, now);
  const r = classifyIntervals(empId, ivs.filter(i => !i.missing));
  return { ivs, pieces: r.pieces.filter(p => p.b > from && p.a < to).map(p => Object.assign({}, p, { a: Math.max(p.a, from), b: Math.min(p.b, to) })).map(p => Object.assign(p, { min: (p.b - p.a) / MIN })) };
}
/** Daily timesheet with reconciliation of attendance against activity time entries. */
function timesheet(empId, fromDate, toDate, now) {
  const from = at(fromDate), to = at(addDays(toDate, 1));
  const { ivs, pieces } = classifyEmployee(empId, from, to, now);
  const days = {};
  const dayOf = d => days[d] = days[d] || { date: d, pieces: [], attendance: [], entries: [], flags: [], breaksMin: 0 };
  pieces.forEach(p => dayOf(p.date).pieces.push(p));
  ivs.filter(i => i.a >= from && i.a < to).forEach(i => {
    const d = dayOf(ymd(i.a)); d.attendance.push({ id: i.att, in: i.a, out: i.open ? null : i.b, status: i.status, source: i.source });
    d.breaksMin += i.breaks.filter(x => !x.paid).reduce((s, x) => s + (x.b - x.a) / MIN, 0) + (i.autoBreak || 0);
    if (i.missing) d.flags.push('Missing clock-out — hours not counted until corrected');
    if (i.autoBreak) d.flags.push('Scheduled unpaid break deducted (' + i.autoBreak + ' min)');
  });
  const entries = D.all('SELECT * FROM time_entries WHERE emp_id=? AND start < ? AND end > ? ORDER BY start', empId, to, from);
  entries.forEach(e => dayOf(ymd(e.start)).entries.push(e));
  const rule = ruleAt(fromDate);
  const list = Object.values(days).sort((x, y) => x.date < y.date ? -1 : 1).map(d => {
    const cost = costPieces(empId, d.pieces), paid = d.pieces.reduce((s, p) => s + p.min, 0);
    if (cost.missingRate) d.flags.push('No pay rate in force on this date — hours classified but cost not calculated');
    const act = {}; d.entries.forEach(e => act[e.activity] = (act[e.activity] || 0) + (Math.min(e.end, to) - Math.max(e.start, from)) / MIN);
    const entryMin = Object.values(act).reduce((s, x) => s + x, 0);
    // entries outside attendance
    const outside = d.entries.reduce((s, e) => { const cov = d.pieces.reduce((c, p) => c + Math.max(0, Math.min(p.b, e.end) - Math.max(p.a, e.start)), 0); return s + Math.max(0, (e.end - e.start) - cov) / MIN; }, 0);
    if (outside > 1) d.flags.push('Activity time outside attendance: ' + Math.round(outside) + ' min');
    if (paid > rule.max_day_min) d.flags.push('Exceeds maximum daily working time (' + rule.max_day_min / 60 + ' h)');
    const st = D.one('SELECT * FROM timesheet_days WHERE emp_id=? AND date=?', empId, d.date);
    return { date: d.date, attendance: d.attendance, paidMin: round2(paid), breaksMin: d.breaksMin, activities: act, idleMin: round2(Math.max(0, paid - entryMin + outside)), cost, flags: d.flags, status: st ? st.status : (d.attendance.some(a => !a.out) ? 'Open' : 'Draft'), approval: st, pieces: d.pieces.map(p => ({ a: p.a, b: p.b, min: p.min, cat: p.cat, night: p.night, why: p.why || null })) };
  });
  // minimum rest between consecutive attendance records
  for (let i = 1; i < ivs.length; i++) { const gap = (ivs[i].a - ivs[i - 1].b) / MIN; if (gap >= 0 && gap < rule.min_rest_min) { const d = list.find(x => x.date === ymd(ivs[i].a)); if (d) d.flags.push('Rest period of ' + Math.round(gap / 60 * 10) / 10 + ' h is below ' + rule.min_rest_min / 60 + ' h'); } }
  return list;
}
/** Labour attributable to one vehicle run: the employee's activity entries for that run, priced with the employee's full-day/week classification. */
function runLabour(runId, mode, now) {
  const run = D.one('SELECT * FROM runs WHERE id=?', runId); const staff = D.all('SELECT * FROM run_staff WHERE run_id=?', runId);
  const out = [];
  for (const s of staff) {
    const emp = D.one('SELECT id,name FROM employees WHERE id=?', s.emp_id); const flags = [];
    if (mode === 'planned') {
      if (s.released_at && s.released_at <= run.planned_start) continue;
      const r = classifyIntervals(s.emp_id, [{ a: s.planned_from, b: s.planned_to, breaks: [{ a: 0, b: 0 }] }]);
      out.push(Object.assign({ emp: s.emp_id, name: emp.name, role: s.role, flags: ['Planned participation'] }, summary(s.emp_id, r.pieces))); continue;
    }
    const entries = D.all('SELECT * FROM time_entries WHERE emp_id=? AND run_id=? ORDER BY start', s.emp_id, runId);
    if (!entries.length) { out.push({ emp: s.emp_id, name: emp.name, role: s.role, flags: ['No approved activity time recorded'], min: {}, cost: costPieces(s.emp_id, []), activities: {}, missing: true }); continue; }
    const a = entries[0].start, b = entries[entries.length - 1].end;
    const { pieces } = classifyEmployee(s.emp_id, a - DAY, b + DAY, now);
    const mine = [], act = {}, atts = attendanceIntervals(s.emp_id, a - DAY, b + DAY, now);
    let unpaidBreakMin = 0, missingMin = 0;
    for (const e of entries) {
      act[e.activity] = (act[e.activity] || 0) + (e.end - e.start) / MIN;
      // only PAID attendance time is costed: pieces already exclude unpaid breaks (recorded or scheduled)
      let gaps = [{ a: e.start, b: e.end }];
      for (const p of pieces) { const x = Math.max(p.a, e.start), y = Math.min(p.b, e.end); if (y > x) { mine.push(Object.assign({}, p, { a: x, b: y, min: (y - x) / MIN })); gaps = subtract2(gaps, x, y); } }
      // what remains is either an unpaid break inside the attendance span, or time with no attendance record at all
      for (const g of gaps) { let inAtt = 0; for (const t of atts) inAtt += Math.max(0, Math.min(t.b, g.b) - Math.max(t.a, g.a)); unpaidBreakMin += inAtt / MIN; missingMin += ((g.b - g.a) - inAtt) / MIN; }
    }
    unpaidBreakMin = Math.round(unpaidBreakMin * 100) / 100; missingMin = Math.round(missingMin * 100) / 100;
    if (unpaidBreakMin >= 1) flags.push('Unpaid break during the run (' + Math.round(unpaidBreakMin) + ' min) — not costed');
    if (missingMin >= 1) flags.push('Activity time without attendance record (' + Math.round(missingMin) + ' min) — not costed until the timesheet is corrected');
    out.push(Object.assign({ emp: s.emp_id, name: emp.name, role: s.role, flags, activities: act, released: !!s.released_at, unpaidBreakMin, missingAttendanceMin: missingMin, missing: missingMin >= 1 }, summary(s.emp_id, mine)));
  }
  return out;
}
function subtract2(list, x, y) { const out = []; for (const g of list) { if (y <= g.a || x >= g.b) { out.push(g); continue; } if (x > g.a) out.push({ a: g.a, b: x }); if (y < g.b) out.push({ a: y, b: g.b }); } return out; }
function summary(empId, pieces) {
  const cost = costPieces(empId, pieces), min = {}; pieces.forEach(p => { min[p.cat] = (min[p.cat] || 0) + p.min; if (p.night) min.night = (min.night || 0) + p.min; });
  return { min, cost, hours: round2(pieces.reduce((s, p) => s + p.min, 0) / 60) };
}
module.exports = { shiftFor, ruleAt, rateAt, holiday, classifyIntervals, classifyEmployee, costPieces, timesheet, runLabour, weekStart, CAT_LABEL, PAY_CODE };

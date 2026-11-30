'use strict';
/* Vehicle state: compliance matrix, odometer (verified / pending / estimated / GPS), fuel efficiency,
   energy prices (weighted averages from actual purchases), maintenance due, positions. */
const D = require('../db');
const { ymd, at, addDays, daysInMonth, DAY, MIN, HR, hav, round2 } = require('../util');

/** Mandatory document matrix by vehicle category. Missing, unverified, inactive or expired documents are all failures. */
function compliance(vehicleId, onDate) {
  const v = D.one('SELECT * FROM vehicles WHERE id=?', vehicleId); if (!v) return { ok: false, items: [] };
  const cat = D.one('SELECT * FROM vehicle_categories WHERE name=?', v.category);
  const required = D.J(cat && cat.required_docs, []);
  const date = onDate || ymd(Date.now());
  const docs = D.all("SELECT * FROM compliance_docs WHERE vehicle_id=? AND status='Active' ORDER BY expiry_date DESC", vehicleId);
  const items = required.map(type => {
    const d = docs.filter(x => x.type === type);
    const valid = d.find(x => x.verified_at && x.expiry_date >= date && (!x.issue_date || x.issue_date <= date));
    if (valid) return { type, state: 'Valid', doc: valid, days: Math.round((at(valid.expiry_date) - at(date)) / DAY) };
    if (!d.length) return { type, state: 'Missing' };
    const unv = d.find(x => !x.verified_at && x.expiry_date >= date);
    if (unv) return { type, state: 'Unverified', doc: unv };
    const future = d.find(x => x.issue_date && x.issue_date > date && x.expiry_date >= date);
    if (future) return { type, state: 'Not yet in force', doc: future };
    return { type, state: 'Expired', doc: d[0], days: Math.round((at(d[0].expiry_date) - at(date)) / DAY) };
  });
  const optional = docs.filter(x => !required.includes(x.type)).map(x => ({ type: x.type, state: x.expiry_date < date ? 'Expired' : x.verified_at ? 'Valid' : 'Unverified', doc: x, optional: true }));
  return { ok: items.every(i => i.state === 'Valid'), items: items.concat(optional), required };
}
/** Odometer state — pending or rejected readings never replace the last verified reading. */
function odometer(vehicleId, now) {
  now = now || Date.now();
  const verified = D.one("SELECT * FROM odometer WHERE vehicle_id=? AND status='Verified' ORDER BY at DESC, km DESC LIMIT 1", vehicleId);
  const pending = D.all("SELECT * FROM odometer WHERE vehicle_id=? AND status='Pending' ORDER BY at DESC", vehicleId);
  // accepted distance since the last verified reading: approved runs measured by odometer, else GPS; unmeasured runs use their estimate (flagged)
  let since = 0, basis = [];
  if (verified) {
    D.all("SELECT r.* FROM runs r WHERE r.vehicle_id=? AND r.actual_end IS NOT NULL AND r.actual_end > ? AND r.status IN ('Completed','Approved','Closed','Suspended')", vehicleId, verified.at).forEach(r => {
      const m = runDistance(r); since += m.km; basis.push(m.basis);
    });
  }
  return {
    lastVerified: verified, pending, estimated: verified ? round2(verified.km + since) : null, sinceVerifiedKm: round2(since),
    estimateBasis: [...new Set(basis)], label: 'Estimated (last verified reading + run distances since) — not a physical reading'
  };
}
/** Distance of a run: odometer-measured (both readings present and not rejected) → GPS-measured → planned estimate (flagged). */
function runDistance(r) {
  const s = r.odo_start_id && D.one('SELECT * FROM odometer WHERE id=?', r.odo_start_id), e = r.odo_end_id && D.one('SELECT * FROM odometer WHERE id=?', r.odo_end_id);
  if (s && e && s.status !== 'Rejected' && e.status !== 'Rejected' && e.km >= s.km) return { km: round2(e.km - s.km), basis: 'odometer', verified: s.status === 'Verified' && e.status === 'Verified', odoKm: round2(e.km - s.km), gpsKm: r.gps_km };
  if (r.gps_km != null && r.gps_km > 0) return { km: round2(r.gps_km), basis: 'gps', verified: false, odoKm: null, gpsKm: r.gps_km };
  const km = D.one('SELECT COALESCE(SUM(km_est),0) km FROM legs WHERE run_id=? AND (actual_arr IS NOT NULL OR ?=1)', r.id, r.actual_end ? 0 : 1).km;
  return { km: round2(km), basis: 'estimate', verified: false, odoKm: null, gpsKm: r.gps_km };
}
/** Full-to-full consumption from APPROVED fuel transactions only (pending/rejected/duplicates excluded),
    using only transactions inside the reference period [sinceMs, untilMs] — a historical cost never uses later fuel records. */
function fuelEfficiency(vehicleId, sinceMs, untilMs) {
  const tx = D.all("SELECT * FROM fuel_tx WHERE vehicle_id=? AND status='Approved' AND dup_of IS NULL AND at>=? AND at<=? ORDER BY at", vehicleId, sinceMs || 0, untilMs == null ? Date.now() : untilMs);
  let last = null, litres = 0, segs = [];
  for (const t of tx) { if (last) litres += t.litres; if (t.full_tank && t.odo != null) { if (last && t.odo > last.odo) segs.push({ km: t.odo - last.odo, l: litres, from: last.id, to: t.id }); last = t; litres = 0; } }
  const km = segs.reduce((s, x) => s + x.km, 0), l = segs.reduce((s, x) => s + x.l, 0);
  return km >= 200 ? { l100: round2(l / km * 100), km, litres: round2(l), segments: segs.length, from: tx[0] && tx[0].at, until: untilMs == null ? Date.now() : untilMs } : null;
}
/** Weighted-average purchase price from approved transactions in the 90 days before `ms`. */
function fuelPrice(fuelType, ms) {
  const r = D.one("SELECT SUM(amount) a, SUM(litres) l FROM fuel_tx WHERE fuel_type=? AND status='Approved' AND dup_of IS NULL AND at BETWEEN ? AND ?", fuelType, ms - 90 * DAY, ms);
  if (r && r.l > 0) return { price: r.a / r.l, basis: 'Weighted average of approved purchases (90 days)' };
  const p = D.setting('reference_prices', {})[fuelType];
  return { price: p || 0, basis: 'Reference price (no approved purchases in 90 days)', fallback: true };
}
/** Effective electricity cost per kWh for a vehicle — every session priced at its own actual tariff (company or public), weighted by kWh. */
function electricityPrice(vehicleId, ms) {
  const r = D.one("SELECT SUM(total) t, SUM(kwh) k, SUM(CASE WHEN kind='Public charging' THEN kwh ELSE 0 END) pub FROM charging WHERE vehicle_id=? AND status='Approved' AND end BETWEEN ? AND ?", vehicleId, ms - 90 * DAY, ms);
  if (r && r.k > 0) return { price: r.t / r.k, basis: 'Weighted average of approved charging sessions (90 days, ' + Math.round(r.pub / r.k * 100) + '% public)' };
  const p = D.setting('reference_prices', {})['Electricity'];
  return { price: p || 0, basis: 'Reference company tariff (no approved charging sessions in 90 days)', fallback: true };
}
function evConsumption(vehicleId, ms) {
  const v = D.one('SELECT * FROM vehicles WHERE id=?', vehicleId);
  const ch = D.one("SELECT SUM(kwh) k FROM charging WHERE vehicle_id=? AND status='Approved' AND end BETWEEN ? AND ?", vehicleId, ms - 90 * DAY, ms);
  const km = D.all("SELECT * FROM runs WHERE vehicle_id=? AND actual_end BETWEEN ? AND ?", vehicleId, ms - 90 * DAY, ms).map(runDistance).filter(x => x.basis !== 'estimate').reduce((s, x) => s + x.km, 0);
  if (ch && ch.k > 0 && km > 300) return { kwh100: ch.k / km * 100, basis: 'Measured (charged kWh ÷ measured km, 90 days)' };
  return { kwh100: v.ev_kwh100, basis: 'Manufacturer consumption (insufficient measured data)', fallback: true };
}
const stdRate = (vehicleId, date) => D.one('SELECT * FROM std_rates WHERE vehicle_id=? AND from_date<=? ORDER BY from_date DESC LIMIT 1', vehicleId, date);
/** Contract date arithmetic: add months keeping the contractual day, clamped to month end (or always month end). */
function addMonths(date, n, dayOfMonth, eom) {
  const [y, m] = date.split('-').map(Number); const t = (y * 12 + (m - 1)) + n, Y = Math.floor(t / 12), M = t % 12 + 1, dim = daysInMonth(Y, M);
  const d = eom ? dim : Math.min(dayOfMonth || Number(date.slice(8, 10)), dim);
  return Y + '-' + String(M).padStart(2, '0') + '-' + String(d).padStart(2, '0');
}
/** Maintenance due — exact thresholds: due when current estimated mileage ≥ due km, or today ≥ due date. */
function maintenanceDue(plan, now) {
  const o = odometer(plan.vehicle_id, now), cur = o.estimated != null ? o.estimated : null;
  const dueKm = plan.every_km ? plan.last_km + plan.every_km : null, dueDate = plan.every_months ? addMonths(plan.last_date, plan.every_months, Number(plan.last_date.slice(8, 10))) : null;
  const today = ymd(now || Date.now());
  const kmLeft = dueKm != null && cur != null ? round2(dueKm - cur) : null, daysLeft = dueDate ? Math.round((at(dueDate) - at(today)) / DAY) : null;
  const due = (kmLeft != null && kmLeft <= 0) || (daysLeft != null && daysLeft <= 0);
  const soon = !due && ((kmLeft != null && kmLeft <= 1000) || (daysLeft != null && daysLeft <= 30));
  return { dueKm, dueDate, kmLeft, daysLeft, state: due ? 'Due' : soon ? 'Due soon' : 'OK', odometer: cur, odometerBasis: 'estimated' };
}
/** Position for display — measured GPS, stale GPS, manual confirmation or estimate are always distinguished. */
function position(v, now) {
  now = now || Date.now(); if (v.pos_at == null) return { kind: 'Unknown' };
  const age = (now - v.pos_at) / MIN;
  if (v.pos_kind === 'GPS') return { kind: age <= 3 ? 'GPS live' : 'GPS stale', lat: v.pos_lat, lng: v.pos_lng, at: v.pos_at, ageMin: Math.round(age), acc: v.pos_acc, src: v.pos_src };
  return { kind: v.pos_kind || 'Recorded', lat: v.pos_lat, lng: v.pos_lng, at: v.pos_at, ageMin: Math.round(age), src: v.pos_src };
}
const legEst = (fromId, toId) => { const a = D.one('SELECT * FROM locations WHERE id=?', fromId), b = D.one('SELECT * FROM locations WHERE id=?', toId); if (!a || !b) return { km: 0, min: 0 }; const km = round2(hav(a, b) * 1.35); return { km, min: Math.round(km / 38 * 60 + (km > 0 ? 6 : 0)) }; };
module.exports = { compliance, odometer, runDistance, fuelEfficiency, fuelPrice, electricityPrice, evConsumption, stdRate, addMonths, maintenanceDue, position, legEst };

'use strict';
/* Shared helpers. All instants are stored as epoch milliseconds (UTC).
   Calendar dates are 'YYYY-MM-DD' in Mauritius local time (UTC+4, no daylight saving). */
const crypto = require('crypto');
const TZ = 4 * 3600e3, MIN = 6e4, HR = 36e5, DAY = 864e5;

const ymd = ms => new Date(ms + TZ).toISOString().slice(0, 10);
const hm = ms => new Date(ms + TZ).toISOString().slice(11, 16);
const localIso = ms => new Date(ms + TZ).toISOString().slice(0, 16);
/** Mauritius local date + 'HH:MM' → epoch ms */
const at = (date, time) => Date.parse(date + 'T' + (time || '00:00') + ':00Z') - TZ;
const dow = msOrDate => new Date((typeof msOrDate === 'string' ? at(msOrDate) : msOrDate) + TZ).getUTCDay();
const dayStart = ms => at(ymd(ms));
const addDays = (date, n) => ymd(at(date) + n * DAY + HR);
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m: 1-12
/** ISO week key (Monday-based) for a local date */
function weekKey(date) {
  const d = new Date(Date.parse(date + 'T00:00:00Z')); const wd = (d.getUTCDay() + 6) % 7;
  return ymd(Date.parse(date + 'T00:00:00Z') - wd * DAY - TZ);
}
/** Parse a client-supplied local 'YYYY-MM-DDTHH:MM' or epoch number; throws on invalid input (B15). */
function parseTime(v, field) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(v)) {
    const ms = Date.parse(v.slice(0, 16) + ':00Z') - TZ;
    if (Number.isFinite(ms) && ymd(ms) === v.slice(0, 10)) return ms;
  }
  throw new AppError(400, 'INVALID_TIME', 'Invalid date/time for ' + (field || 'field') + ': ' + JSON.stringify(v));
}
function parseDate(v, field) {
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && ymd(at(v)) === v) return v;
  throw new AppError(400, 'INVALID_DATE', 'Invalid date for ' + (field || 'field') + ': ' + JSON.stringify(v));
}
function num(v, field, o) {
  o = o || {}; const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) { if (o.optional && (v == null || v === '')) return null; throw new AppError(400, 'INVALID_NUMBER', 'Invalid number for ' + field); }
  if (o.min != null && n < o.min) throw new AppError(400, 'OUT_OF_RANGE', field + ' must be ≥ ' + o.min);
  if (o.max != null && n > o.max) throw new AppError(400, 'OUT_OF_RANGE', field + ' must be ≤ ' + o.max);
  return n;
}
function str(v, field, o) {
  o = o || {};
  if (v == null || String(v).trim() === '') { if (o.optional) return null; throw new AppError(400, 'REQUIRED', field + ' is required'); }
  const s = String(v).trim(); if (s.length > (o.max || 2000)) throw new AppError(400, 'TOO_LONG', field + ' is too long'); return s;
}
class AppError extends Error {
  constructor(status, code, message, details) { super(message); this.status = status; this.code = code; this.details = details; }
}
const rid = p => p + '-' + crypto.randomBytes(6).toString('hex').toUpperCase();
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
const hav = (a, b) => { const R = 6371, r = x => x * Math.PI / 180, dLa = r(b.lat - a.lat), dLo = r(b.lng - a.lng); const h = Math.sin(dLa / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
const overlaps = (a1, b1, a2, b2) => a1 < b2 && a2 < b1;
module.exports = { TZ, MIN, HR, DAY, ymd, hm, localIso, at, dow, dayStart, addDays, daysInMonth, weekKey, parseTime, parseDate, num, str, AppError, rid, sha256, round2, hav, overlaps };

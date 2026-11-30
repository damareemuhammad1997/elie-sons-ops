'use strict';
/* Case intake and sales operation — the client's process (mind map, November 2026), replacing the WhatsApp groups:
   1. the Platform registers the call (information gathered from the caller);
   2. Sales Operation sees every new case and sorts it by client type (scheme, invoice, quotation, not yet deceased,
      repatriation) — each type is a list for its own team — and assigns the funeral representative (SFR);
   3. once the case is activated, the sales officer requests a transfer vehicle from the QC Officer;
   4. the QC Officer allocates the transfer team (vehicle, driver, assistants); the team acknowledges on the phone and the
      sales officer and the SFR see which team is coming and when;
   5. the SFR records time-in and time-out at the place of death on the phone (the transfer team's are taken from its run).
   Every step is audited and notifies the next team. */
const D = require('../db');
const N = require('../services/notify');
const sse = require('../services/sse');
const { AppError, rid, str, num, parseTime, localIso, MIN, HR, DAY } = require('../util');

const CLIENT_TYPES = ['Scheme', 'Invoice', 'Quotation', 'Not yet deceased', 'Repatriation'];
const ACTIVE_TYPES = ['Scheme', 'Invoice', 'Repatriation'];
const TYPE_LABEL = { Scheme: 'Scheme client (active)', Invoice: 'Invoice client (active)', Quotation: 'Quotation — potential client', 'Not yet deceased': 'Not yet deceased — potential client', Repatriation: 'Repatriation' };
const loc = id => id ? D.one('SELECT * FROM locations WHERE id=?', id) : null;
const empName = id => id ? ((D.one('SELECT name FROM employees WHERE id=?', id) || {}).name || id) : null;
const when = ms => ms ? localIso(ms).replace('T', ' ') : '';
const getCase = id => { const c = D.one('SELECT * FROM cases WHERE id=?', id); if (!c) throw new AppError(404, 'NOT_FOUND', 'Case not found'); return c; };

/** Coordinates from "lat, lng" or a pasted Google Maps link (…@-20.16,57.50… or …?q=-20.16,57.50…). */
function coords(text) {
  const m = /(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/.exec(String(text || '')); if (!m) return null;
  const lat = +m[1], lng = +m[2]; if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null; return { lat, lng };
}
/* ---------- 1. the Platform registers the call ---------- */
function createCall(ctx, b) {
  return D.tx(() => {
    const branch = D.one('SELECT * FROM branches WHERE id=?', str(b.branch_id, 'Branch')); if (!branch) throw new AppError(400, 'BRANCH', 'Unknown branch');
    ctx.scope(branch.id, branch.entity_id, 'this branch');
    const notDead = !!b.not_yet_deceased, type = b.client_type ? String(b.client_type) : notDead ? 'Not yet deceased' : null;
    if (type && !CLIENT_TYPES.includes(type)) throw new AppError(400, 'CLIENT_TYPE', 'Unknown client type');
    let place = b.loc_deceased || null;
    if (!place && (b.new_place_name || b.new_place_map)) { // a home or other address not yet in the list: create it from a map link or coordinates
      const xy = coords(b.new_place_map); if (!xy) throw new AppError(400, 'COORDINATES', 'Paste a Google Maps link or "latitude, longitude" for the new address.');
      place = rid('LOC'); D.insert('locations', { id: place, name: str(b.new_place_name, 'Name of the place (e.g. family residence — Vacoas)', { max: 120 }), type: str(b.new_place_type || 'Private residence', 'Type'), lat: xy.lat, lng: xy.lng, address: b.new_place_address ? String(b.new_place_address).slice(0, 300) : null, access: null, geofence_m: 150, branch_id: branch.id });
      D.audit(ctx, 'Location', place, 'Created from a call', null, { name: b.new_place_name });
    }
    if (place && !loc(place)) throw new AppError(400, 'INVALID_REFERENCE', 'Unknown place of death.');
    if (!notDead && b.dod && String(b.dod) > require('../util').ymd(Date.now())) throw new AppError(400, 'DOD_FUTURE', 'The date of death cannot be in the future.');
    if (b.contract_no && !D.one('SELECT no FROM contracts WHERE no=?', String(b.contract_no))) throw new AppError(400, 'CONTRACT_NOT_FOUND', 'Contract ' + b.contract_no + ' was not found in the contract system.');
    const now = ctx.now, id = D.nextNo('case:' + require('../util').ymd(now).slice(0, 4), 'FC-' + require('../util').ymd(now).slice(0, 4) + '-', 4);
    D.insert('cases', { id, contract_no: b.contract_no || null, contractual: b.contract_no ? 1 : 0, deceased: str(b.deceased, notDead ? 'Name of the person' : 'Name of deceased', { max: 200 }), internal_ref: 'DID-' + require('crypto').randomBytes(4).toString('hex').toUpperCase(),
      dod: notDead ? null : (b.dod || null), registered: now, contact: [b.caller_name, b.caller_phone].filter(Boolean).join(' · ') || null, coordinator_id: null, branch_id: branch.id, entity_id: branch.entity_id, service_type: b.service_type || 'To be confirmed',
      loc_deceased: place, funeral_home: null, ceremony: null, cemetery: null, funeral_at: null, instructions: b.notes ? String(b.notes).slice(0, 2000) : null, status: 'Registered', template_id: null, budget: null, created_by: ctx.user.username,
      client_type: type, intake_status: 'New', caller_name: str(b.caller_name, 'Caller name', { max: 120 }), caller_phone: str(b.caller_phone, 'Caller phone', { max: 40 }), caller_relation: b.caller_relation ? String(b.caller_relation).slice(0, 60) : null, death_address: b.address ? String(b.address).slice(0, 300) : null });
    D.audit(ctx, 'Funeral case', id, 'Call registered (platform)', null, { client_type: type, place, branch: branch.id });
    N.notify({ role: 'Sales Officer', title: 'New case from the platform — ' + id, body: (type ? TYPE_LABEL[type] + ' · ' : 'To sort · ') + (loc(place) ? loc(place).name : (b.address || 'place to confirm')) + ' · caller ' + b.caller_name, prio: 'High', link: 'case:' + id, dedupe: 'newcall:' + id });
    sse.change('case', id); return { id };
  });
}
/* ---------- 2. Sales Operation sorts the case and assigns the SFR ---------- */
function sortCase(ctx, caseId, b) {
  return D.tx(() => {
    const c = getCase(caseId); ctx.scope(c.branch_id, c.entity_id);
    if (['Closed', 'Cancelled'].includes(c.status)) throw new AppError(409, 'CASE_CLOSED', 'This case is ' + c.status.toLowerCase() + '.');
    const type = str(b.client_type, 'Client type'); if (!CLIENT_TYPES.includes(type)) throw new AppError(400, 'CLIENT_TYPE', 'Unknown client type');
    const ch = { client_type: type, sales_by: ctx.user.id };
    if (b.sfr_id) { const e = D.one('SELECT * FROM employees WHERE id=? AND active=1', b.sfr_id); if (!e || !D.J(e.roles, []).includes('SFR')) throw new AppError(400, 'NOT_SFR', 'Choose an active funeral representative (SFR).'); ch.sfr_id = e.id; }
    if (b.contract_no !== undefined && b.contract_no !== (c.contract_no || '')) { if (b.contract_no && !D.one('SELECT no FROM contracts WHERE no=?', String(b.contract_no))) throw new AppError(400, 'CONTRACT_NOT_FOUND', 'Contract ' + b.contract_no + ' was not found in the contract system.'); ch.contract_no = b.contract_no || null; ch.contractual = b.contract_no ? 1 : 0; }
    if (c.intake_status === 'New' || !c.intake_status) ch.intake_status = 'Assigned';
    D.update('cases', caseId, ch);
    D.audit(ctx, 'Funeral case', caseId, 'Sorted by Sales Operation', { client_type: c.client_type, sfr: c.sfr_id }, { client_type: type, sfr: ch.sfr_id || c.sfr_id }, b.note);
    if (ch.sfr_id && ch.sfr_id !== c.sfr_id) notifyEmp(ch.sfr_id, 'New case assigned — ' + caseId, TYPE_LABEL[type] + ' · ' + ((loc(c.loc_deceased) || {}).name || c.death_address || 'place to confirm'), 'case:' + caseId);
    sse.change('case', caseId); return { ok: true };
  });
}
function notifyEmp(empId, title, body, link) { const u = D.one('SELECT id FROM users WHERE employee_id=? AND active=1', empId); if (u) N.notify({ userId: u.id, title, body, prio: 'High', link, dedupe: title + '|' + empId }); }
/** Activation: the family confirms the service (active client). Quotation and not-yet-deceased clients are first changed to the agreed type. */
function activate(ctx, caseId, b) {
  return D.tx(() => {
    const c = getCase(caseId); ctx.scope(c.branch_id, c.entity_id);
    if (c.intake_status === 'Active') throw new AppError(409, 'ALREADY_DONE', 'The case is already active.');
    if (!ACTIVE_TYPES.includes(c.client_type || '')) throw new AppError(409, 'NOT_ACTIVE_CLIENT', 'Change the client type to Scheme, Invoice or Repatriation (the family has agreed) before activating.');
    if (!c.sfr_id) throw new AppError(409, 'NO_SFR', 'Assign the funeral representative (SFR) first.');
    const ch = { intake_status: 'Active', activated_at: ctx.now, activated_by: ctx.user.username, service_type: str(b.service_type || (c.service_type !== 'To be confirmed' ? c.service_type : ''), 'Service type') };
    if (!c.dod) ch.dod = str(b.dod, 'Date of death');
    if (b.funeral_home) { if (!loc(b.funeral_home)) throw new AppError(400, 'INVALID_REFERENCE', 'Unknown morgue / funeral home'); ch.funeral_home = b.funeral_home; }
    if (!(ch.funeral_home || c.funeral_home)) throw new AppError(400, 'MORGUE_REQUIRED', 'Choose the P.A.S morgue / funeral home the deceased will be taken to.');
    if (!c.loc_deceased && !b.loc_deceased) throw new AppError(400, 'PLACE_REQUIRED', 'Set the place of death before activating.');
    if (b.loc_deceased) ch.loc_deceased = b.loc_deceased;
    require('./manage').checkCase(Object.assign({}, ch), ctx.now, { amend: true });
    D.update('cases', caseId, ch);
    D.audit(ctx, 'Funeral case', caseId, 'Case activated', { intake: c.intake_status }, { intake: 'Active', service: ch.service_type }, b.note);
    notifyEmp(c.sfr_id, 'Case activated — ' + caseId, 'Go to ' + ((loc(ch.loc_deceased || c.loc_deceased) || {}).name || 'the place of death') + '. The transfer team will be confirmed in the app.', 'case:' + caseId);
    sse.change('case', caseId); return { ok: true };
  });
}
/* ---------- 3–4. transfer request to the QC Officer and allocation of the transfer team ---------- */
function requestTransfer(ctx, caseId, b) {
  return D.tx(() => {
    const c = getCase(caseId); ctx.scope(c.branch_id, c.entity_id);
    if (c.intake_status !== 'Active') throw new AppError(409, 'NOT_ACTIVE', 'Activate the case before requesting a transfer.');
    if (D.one("SELECT id FROM transfer_requests WHERE case_id=? AND status IN ('Requested','Allocated')", caseId)) throw new AppError(409, 'ALREADY_REQUESTED', 'A transfer is already requested or allocated for this case.');
    const from = b.from_loc || c.loc_deceased, to = b.to_loc || c.funeral_home;
    if (!loc(from) || !loc(to)) throw new AppError(400, 'INVALID_REFERENCE', 'Set the place of death and the morgue first.');
    const wanted = b.wanted_at ? parseTime(b.wanted_at, 'time wanted at the place of death') : ctx.now + 45 * MIN;
    if (wanted < ctx.now - 30 * MIN) throw new AppError(400, 'PAST_DATE', 'The time wanted is in the past.');
    const id = rid('TR'); D.insert('transfer_requests', { id, case_id: caseId, from_loc: from, to_loc: to, wanted_at: wanted, note: b.note ? String(b.note).slice(0, 500) : null, status: 'Requested', requested_by: ctx.user.username, requested_at: ctx.now });
    D.audit(ctx, 'Transfer request', id, 'Requested', null, { case: caseId, from, to, wanted }, b.note);
    N.notify({ role: 'QC Officer', title: 'Transfer requested — ' + caseId, body: loc(from).name + ' → ' + loc(to).name + ' · wanted ' + when(wanted) + (b.note ? ' · ' + b.note : ''), prio: 'High', link: 'case:' + caseId, dedupe: 'tr:' + id });
    sse.change('case', caseId); return { id };
  });
}
/** The operation (collection run) a transfer request creates, before any vehicle or staff is chosen. */
function transferPlan(ctx, tr) {
  const c = getCase(tr.case_id), from = loc(tr.from_loc), tpl = from && from.type === 'Private residence' ? 'RES_COLL' : 'HOSP_COLL';
  const g = require('./manage').generate(tpl, { loc_deceased: tr.from_loc, funeral_home: tr.to_loc, branch_id: c.branch_id, collect_at: localIso(Math.max(tr.wanted_at, ctx.now)) }, { now: ctx.now });
  g.missions.forEach(m => { m.name = 'Transfer ' + from.name + ' → ' + loc(tr.to_loc).name; });
  // the time asked for is the team's arrival at the place of death: leave early enough to drive there
  const r0 = g.missions[0].runs[0], first = r0.legs[0], drive = first ? require('./fleet').legEst(first.from_loc, first.to_loc).min : 0;
  r0.planned_start = localIso(Math.max(ctx.now, tr.wanted_at - ((r0.prep_min || 15) + drive) * MIN));
  return { tpl, g };
}
function candidates(ctx, reqId) {
  const tr = D.one('SELECT * FROM transfer_requests WHERE id=?', reqId); if (!tr) throw new AppError(404, 'NOT_FOUND', 'Transfer request not found');
  const c = getCase(tr.case_id); ctx.scope(c.branch_id, c.entity_id);
  const M = require('./manage'), { tpl, g } = transferPlan(ctx, tr); let out;
  try { D.tx(() => { const res = M.insertOperation(ctx, { case: { id: c.id }, template: tpl, missions: g.missions }); const a = M.alternatives(ctx, res.runs[0]); out = { vehicles: a.vehicles, staff: a.staff, planned_start: D.one('SELECT planned_start FROM runs WHERE id=?', res.runs[0]).planned_start }; throw { rb: 1 }; }); } catch (e) { if (!e.rb) throw D.translate(e); }
  return out;
}
function allocate(ctx, reqId, b) {
  return D.tx(() => {
    const tr = D.one('SELECT * FROM transfer_requests WHERE id=?', reqId); if (!tr) throw new AppError(404, 'NOT_FOUND', 'Transfer request not found');
    const c = getCase(tr.case_id); ctx.scope(c.branch_id, c.entity_id);
    if (tr.status !== 'Requested') throw new AppError(409, 'INVALID_STATUS', 'This request is ' + tr.status.toLowerCase() + '.');
    const vehicle = str(b.vehicle_id, 'Vehicle'), driver = str(b.driver_id, 'Driver'), assistants = (Array.isArray(b.assistants) ? b.assistants : String(b.assistants || '').split(',')).map(x => String(x).trim()).filter(Boolean).filter(x => x !== driver);
    const { tpl, g } = transferPlan(ctx, tr), r0 = g.missions[0].runs[0];
    r0.vehicle_id = vehicle; r0.staff = [{ emp_id: driver, role: 'Driver' }].concat(assistants.map(e => ({ emp_id: e, role: 'Funeral assistant' }))); r0.required_staff = r0.staff.length;
    g.missions = [g.missions[0]]; g.missions[0].runs = [r0];
    const res = require('./manage').commit(ctx, { case: { id: c.id }, template: tpl, missions: g.missions, assign: true });
    D.update('transfer_requests', reqId, { status: 'Allocated', run_id: res.runs[0], allocated_by: ctx.user.username, allocated_at: ctx.now });
    if (c.status === 'Registered') D.update('cases', c.id, { status: 'Planned' });
    require('./ops').caseStatus(c.id, ctx);
    const run = D.one('SELECT * FROM runs WHERE id=?', res.runs[0]), arr = D.one('SELECT planned_arr FROM legs WHERE run_id=? AND to_loc=? ORDER BY seq LIMIT 1', run.id, tr.from_loc);
    const team = r0.staff.map(s => empName(s.emp_id)).join(', '), msg = vehicle + ' · ' + team + ' · expected at ' + loc(tr.from_loc).name + ' ' + when(arr && arr.planned_arr);
    D.audit(ctx, 'Transfer request', reqId, 'Transfer team allocated', null, { run: run.id, vehicle, team: r0.staff.map(s => s.emp_id) });
    if (c.sfr_id) notifyEmp(c.sfr_id, 'Transfer team coming — ' + c.id, msg, 'case:' + c.id);
    const req = D.one('SELECT id FROM users WHERE username=?', tr.requested_by); if (req) N.notify({ userId: req.id, title: 'Transfer team allocated — ' + c.id, body: msg, link: 'case:' + c.id, dedupe: 'tra:' + reqId });
    sse.change('case', c.id); return { ok: true, run: run.id, message: msg };
  });
}
function cancelRequest(ctx, reqId, reason) {
  return D.tx(() => {
    const tr = D.one('SELECT * FROM transfer_requests WHERE id=?', reqId); if (!tr) throw new AppError(404, 'NOT_FOUND', 'Transfer request not found');
    const c = getCase(tr.case_id); ctx.scope(c.branch_id, c.entity_id);
    if (tr.status !== 'Requested') throw new AppError(409, 'INVALID_STATUS', 'Only a request not yet allocated can be withdrawn; cancel the run instead.');
    D.update('transfer_requests', reqId, { status: 'Cancelled', note: (tr.note ? tr.note + ' · ' : '') + 'Cancelled: ' + str(reason, 'Reason') });
    D.audit(ctx, 'Transfer request', reqId, 'Cancelled', null, null, reason); sse.change('case', c.id); return { ok: true };
  });
}
/* ---------- 5. SFR time-in / time-out at the place of death (from the phone; offline-capable through the event queue) ---------- */
function sfrVisit(ctx, empId, caseId, kind, at, gps) {
  const c = getCase(String(caseId || ''));
  if (c.sfr_id !== empId) throw new AppError(403, 'NOT_ASSIGNED', 'This case is not assigned to you.');
  if (c.intake_status !== 'Active') throw new AppError(409, 'NOT_ACTIVE', 'The case is not active yet.');
  const open = D.one('SELECT * FROM sfr_visits WHERE case_id=? AND emp_id=? AND time_out IS NULL ORDER BY time_in DESC LIMIT 1', c.id, empId), place = loc(c.loc_deceased);
  const dist = gps && gps.lat != null && place ? Math.round(require('../util').hav({ lat: +gps.lat, lng: +gps.lng }, place) * 1000) : null;
  if (kind === 'in') {
    if (open) return { ok: true, already: true };
    const id = rid('SV'); D.insert('sfr_visits', { id, case_id: c.id, emp_id: empId, location_id: c.loc_deceased, time_in: at, in_lat: gps && gps.lat, in_lng: gps && gps.lng, in_dist_m: dist, device_id: ctx.device || null });
    D.audit(ctx, 'Funeral case', c.id, 'SFR time-in at the place of death', null, { emp: empId, distance_m: dist });
    N.notify({ role: 'Sales Officer', title: 'SFR arrived — ' + c.id, body: empName(empId) + ' at ' + (place ? place.name : 'the place of death') + ' ' + when(at) + (dist != null && dist > 1000 ? ' (phone ' + (dist / 1000).toFixed(1) + ' km away)' : ''), link: 'case:' + c.id, dedupe: 'sfrin:' + id });
    sse.change('case', c.id); return { ok: true, id };
  }
  if (kind === 'out') {
    if (!open) throw new AppError(409, 'OUT_OF_SEQUENCE', 'Record your arrival first.');
    if (at < open.time_in) throw new AppError(409, 'OUT_OF_SEQUENCE', 'Time-out cannot be before time-in.');
    D.update('sfr_visits', open.id, { time_out: at, out_lat: gps && gps.lat, out_lng: gps && gps.lng, out_dist_m: dist });
    D.audit(ctx, 'Funeral case', c.id, 'SFR time-out at the place of death', null, { emp: empId, minutes: Math.round((at - open.time_in) / MIN) });
    sse.change('case', c.id); return { ok: true };
  }
  throw new AppError(400, 'INVALID', 'Unknown SFR step');
}
/* ---------- views ---------- */
/** Everything about the intake of one case: caller, client type, SFR, transfers (with the team's times at the place of death) and SFR visits. */
function summary(caseId) {
  const c = getCase(caseId);
  const transfers = D.all('SELECT * FROM transfer_requests WHERE case_id=? ORDER BY requested_at', caseId).map(t => {
    const run = t.run_id && D.one('SELECT id, status, vehicle_id, actual_start FROM runs WHERE id=?', t.run_id);
    const leg = run && D.one('SELECT planned_arr, actual_arr FROM legs WHERE run_id=? AND to_loc=? ORDER BY seq LIMIT 1', run.id, t.from_loc), next = run && D.one('SELECT actual_dep FROM legs WHERE run_id=? AND from_loc=? ORDER BY seq LIMIT 1', run.id, t.from_loc);
    return Object.assign(t, { from_name: (loc(t.from_loc) || {}).name, to_name: (loc(t.to_loc) || {}).name, run: run ? Object.assign(run, { team: D.all('SELECT s.role, e.name, s.ack_at FROM run_staff s JOIN employees e ON e.id=s.emp_id WHERE s.run_id=? AND s.released_at IS NULL', run.id), expected_at: leg && leg.planned_arr, time_in: leg && leg.actual_arr, time_out: next && next.actual_dep }) : null });
  });
  return { client_type: c.client_type, client_label: TYPE_LABEL[c.client_type] || 'To sort', intake_status: c.intake_status, caller: { name: c.caller_name, phone: c.caller_phone, relation: c.caller_relation }, address: c.death_address,
    sfr: c.sfr_id ? { id: c.sfr_id, name: empName(c.sfr_id) } : null, sales_by: c.sales_by ? (D.one('SELECT username FROM users WHERE id=?', c.sales_by) || {}).username : null, activated_at: c.activated_at, activated_by: c.activated_by,
    transfers, visits: D.all('SELECT v.*, e.name FROM sfr_visits v JOIN employees e ON e.id=v.emp_id WHERE v.case_id=? ORDER BY time_in', caseId) };
}
/** Sales Operation lists (one per client type, plus the cases still to sort). */
function salesQueue(ctx, q) {
  q = q || {};
  const rows = D.all("SELECT * FROM cases WHERE status NOT IN ('Closed','Cancelled') AND (intake_status IN ('New','Assigned') OR (intake_status='Active' AND registered > ?)) ORDER BY registered DESC", Date.now() - 14 * DAY).filter(c => ctx.inScope(c.branch_id, c.entity_id));
  const out = rows.map(c => { const s = summary(c.id), t = s.transfers[s.transfers.length - 1]; return { id: c.id, registered: c.registered, deceased: ctx.can('deceased.read') ? c.deceased : 'Restricted', place: (loc(c.loc_deceased) || {}).name || c.death_address, caller: c.caller_name, client_type: c.client_type || null, intake_status: c.intake_status, sfr: s.sfr && s.sfr.name, transfer: t ? t.status + (t.run ? ' · ' + t.run.vehicle_id + ' · ' + t.run.status : '') : null, sfr_in: (s.visits[s.visits.length - 1] || {}).time_in || null }; });
  const groups = [{ key: '', label: 'To sort (new calls)', count: out.filter(x => !x.client_type).length }].concat(CLIENT_TYPES.map(t => ({ key: t, label: TYPE_LABEL[t], count: out.filter(x => x.client_type === t).length })));
  return { groups, types: CLIENT_TYPES, labels: TYPE_LABEL, cases: q.type == null ? out : out.filter(x => (x.client_type || '') === q.type) };
}
function transferQueue(ctx, q) {
  const rows = D.all("SELECT t.*, c.branch_id, c.entity_id FROM transfer_requests t JOIN cases c ON c.id=t.case_id WHERE t.status=? OR t.requested_at > ? ORDER BY CASE t.status WHEN 'Requested' THEN 0 ELSE 1 END, t.wanted_at", 'Requested', Date.now() - 2 * DAY).filter(t => ctx.inScope(t.branch_id, t.entity_id));
  return rows.map(t => Object.assign(summary(t.case_id).transfers.find(x => x.id === t.id), { case_status: (D.one('SELECT client_type FROM cases WHERE id=?', t.case_id) || {}).client_type }));
}
/** Phone view of the SFR's own cases. */
function sfrCases(empId) {
  return D.all("SELECT * FROM cases WHERE sfr_id=? AND status NOT IN ('Closed','Cancelled') AND intake_status IN ('Assigned','Active') ORDER BY registered DESC LIMIT 20", empId).map(c => {
    const s = summary(c.id), p = loc(c.loc_deceased);
    return { id: c.id, deceased: c.deceased, client: s.client_label, intake_status: c.intake_status, contact: c.contact, caller: s.caller, place: p ? { name: p.name, type: p.type, lat: p.lat, lng: p.lng, address: p.address } : null, address: c.death_address, morgue: (loc(c.funeral_home) || {}).name || null, transfers: s.transfers, visits: s.visits.filter(v => v.emp_id === empId) };
  });
}
module.exports = { CLIENT_TYPES, ACTIVE_TYPES, TYPE_LABEL, coords, createCall, sortCase, activate, requestTransfer, candidates, allocate, cancelRequest, sfrVisit, summary, salesQueue, transferQueue, sfrCases };

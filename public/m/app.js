/* Elie & Sons Fleet Connect — mobile app for drivers, funeral assistants and team leaders.
   - Every action is an event with a unique ID, the employee, this device, the run and the ORIGINAL time.
   - Events are stored encrypted (AES-GCM, non-extractable device key) in IndexedDB and removed only when the
     server confirms them. Resubmission is safe: the server is idempotent on the event ID.
   - GPS is real (watchPosition), sent only from the run's primary device while the run is in progress. No position
     is ever invented: without a fix, arrival is recorded as a manual confirmation. */
'use strict';
const E = ES.esc, T = ES.T, hm = ES.hm, fd = ES.fd, fdt = ES.fdt;
/* The app can run full-screen on a phone, or embedded in the ERP's phone panel (browser test edition). */
const ROOT = window.__PHONE_ROOT__ || document, EMB = !!window.__PHONE_ROOT__;
const $ = s => ROOT.querySelector(s);
let vhash = '#home';
const curHash = () => EMB ? vhash : (location.hash || '#home');
function go(h) { if (EMB) { vhash = h; const sc = ROOT.querySelector('.mscroll'); if (sc) sc.scrollTop = 0; render(); } else location.hash = h; }
const S = { token: null, deviceId: null, me: null, home: null, runs: {}, queue: [], online: navigator.onLine, gps: null, route: 'home' };
const ACT = {};
/* Administrators: read-only "view as" — see a field employee's phone screens without acting for them (the server refuses their actions too). */
const viewing = () => !!(S.me && S.me.viewAs);
const canViewAs = () => !!(S.me && (S.me.viewAs || (!S.me.employee && (S.me.perms || []).includes('users.admin'))));
const asQ = () => viewing() ? '?as=' + encodeURIComponent(S.me.employee.id) : '';
const VIEW_ONLY = 'View only: an administrator cannot act for an employee.';
const VIEW_BLOCK = new Set(['sfr', 'ev', 'clockOut', 'step', 'incident', 'sos', 'battery', 'corr', 'dismiss']);

/* ---------------- encrypted local store (IndexedDB + WebCrypto) ---------------- */
const DB = window.__FC_DB__ = (() => {
  let dbp;
  const open = () => dbp || (dbp = new Promise((res, rej) => { const r = indexedDB.open('fleet-connect', 2); r.onupgradeneeded = () => { const d = r.result; ['kv', 'queue', 'gps'].forEach(n => { if (!d.objectStoreNames.contains(n)) d.createObjectStore(n, { keyPath: 'id' }); }); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }));
  const tx = async (store, mode, fn) => { const d = await open(); return new Promise((res, rej) => { const t = d.transaction(store, mode), s = t.objectStore(store); let out; Promise.resolve(fn(s)).then(v => out = v); t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); }); };
  const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  let key;
  async function getKey() {
    if (key) return key;
    const rec = await tx('kv', 'readonly', s => req(s.get('devkey')));
    if (rec) return key = rec.v;
    key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']); // non-extractable
    await tx('kv', 'readwrite', s => s.put({ id: 'devkey', v: key })); return key;
  }
  async function enc(obj) { const iv = crypto.getRandomValues(new Uint8Array(12)); const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await getKey(), new TextEncoder().encode(JSON.stringify(obj))); return { iv, ct }; }
  async function dec(b) { const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.iv }, await getKey(), b.ct); return JSON.parse(new TextDecoder().decode(pt)); }
  return {
    async put(store, id, obj, meta) { const b = await enc(obj); return tx(store, 'readwrite', s => req(s.put(Object.assign({ id, blob: b }, meta || {})))); },
    async get(store, id) { const r = await tx(store, 'readonly', s => req(s.get(id))); if (!r) return null; try { return Object.assign({ meta: r }, { v: await dec(r.blob) }); } catch (e) { return null; } },
    async all(store) { const rs = await tx(store, 'readonly', s => req(s.getAll())); const out = []; for (const r of rs) { try { out.push(Object.assign({}, r, { v: await dec(r.blob) })); } catch (e) { } } return out; },
    async meta(store, id, patch) { return tx(store, 'readwrite', async s => { const r = await req(s.get(id)); if (r) s.put(Object.assign(r, patch)); }); },
    async del(store, id) { return tx(store, 'readwrite', s => req(s.delete(id))); },
    async delMany(store, ids) { if (ids.length) return tx(store, 'readwrite', s => { ids.forEach(id => s.delete(id)); }); },
    async clear(store) { return tx(store, 'readwrite', s => req(s.clear())); }
  };
})();

/* ---------------- API ---------------- */
const api = ES.makeApi(() => S.token, async e => { if (e.code === 'DEVICE_REVOKED' || e.code === 'SESSION_EXPIRED' || e.code === 'UNAUTHENTICATED' || e.code === 'SESSION_TIMEOUT') await signOut(e.message); });
function toast(m, bad) { const d = document.createElement('div'); d.textContent = m; if (bad) d.className = 'bad'; $('#toast').appendChild(d); setTimeout(() => d.remove(), bad ? 8000 : 3500); }
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)).replace(/[^A-Za-z0-9_-]/g, '');

/* ---------------- event queue: enqueue → encrypted store → sync → delete on confirmation ---------------- */
async function enqueue(type, runId, payload, opts) {
  if (viewing()) { toast(VIEW_ONLY, true); return null; }
  const ev = { id: uid(), type, run_id: runId || null, emp_id: S.me.employee.id, device_id: S.deviceId, original_at: Date.now(), payload: payload || {} };
  await DB.put('queue', ev.id, ev, { status: 'Pending', attempts: 0, original_at: ev.original_at, type, run_id: ev.run_id });
  await loadQueue(); render(); sync();
  return ev;
}
/** When online, send a validation-critical action at once so a refusal is shown while the user is still on the form; offline it is queued. */
async function sendNow(type, runId, payload) {
  if (S.online) {
    try { const ev = { id: uid(), type, run_id: runId, emp_id: S.me.employee.id, device_id: S.deviceId, original_at: Date.now(), payload }; const res = (await api('POST', '/api/mobile/events', { events: [ev], device_now: Date.now() })).results[0]; if (res.status !== 'Processed') return res.error || res.code; await refresh(true); render(); return null; }
    catch (x) { if (!x.network) return x.message; S.online = false; }
  }
  await enqueue(type, runId, payload); return null;
}
const mine = q => S.me && S.me.employee && q.emp_id === S.me.employee.id && q.device_id === S.deviceId; // a shared phone keeps each employee's records apart
async function loadQueue() { const allQ = (await DB.all('queue')).map(r => Object.assign({ status: r.status, attempts: r.attempts, error: r.error, code: r.code }, r.v)); S.queue = allQ.filter(mine).sort((a, b) => a.original_at - b.original_at); S.othersPending = allQ.filter(q => !mine(q) && q.status !== 'Rejected').length; netBadge(); }
let syncing = false;
async function sync() {
  if (syncing || !S.token) return; syncing = true;
  try {
    await sendGps().catch(e => { if (e.network) throw e; });
    const todo = S.queue.filter(q => ['Pending', 'Retry', 'Sending'].includes(q.status));
    if (todo.length) {
      const res = await api('POST', '/api/mobile/events', { device_now: Date.now(), events: todo.map(q => ({ id: q.id, type: q.type, run_id: q.run_id, emp_id: q.emp_id, device_id: q.device_id, original_at: q.original_at, payload: q.payload })) });
      for (const r of res.results) {
        if (r.status === 'Processed' || r.status === 'Resolved') await DB.del('queue', r.id);            // confirmed by the server → safe to delete
        else if (r.status === 'Retry') await DB.meta('queue', r.id, { status: 'Retry', code: r.code, error: r.error, attempts: (todo.find(q => q.id === r.id) || {}).attempts + 1 });
        else { await DB.meta('queue', r.id, { status: 'Rejected', code: r.code, error: r.error }); toast(T('Rejected') + ': ' + (r.error || r.code), true); }
      }
      S.online = true;
    }
    await sendGps();
    await refresh(true);
  } catch (e) { if (e.network) S.online = false; else if (e.status !== 401) toast(e.message, true); }
  finally { syncing = false; await loadQueue(); render(); }
}
function netBadge() {
  const n = S.queue.filter(q => q.status !== 'Rejected').length, rej = S.queue.filter(q => q.status === 'Rejected').length, b = $('#net');
  b.className = 'net' + (!S.online ? ' off' : n || rej ? ' q' : '');
  b.textContent = (!S.online ? T('Offline') : T('Online')) + (n ? ' · ' + n + ' ' + T('Pending').toLowerCase() : '') + (rej ? ' · ' + rej + ' !' : '') + (S.gps && S.gps.watch != null ? ' · GPS' : '');
}
window.addEventListener('online', () => { S.online = true; netBadge(); sync(); });
window.addEventListener('offline', () => { S.online = false; netBadge(); });
setInterval(() => { if (document.visibilityState === 'visible') sync(); }, 20000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { gate().then(ok => ok && sync()); } });

/* ---------------- GPS: primary device only, run in progress only ---------------- */
function lastFix() { return S.gps && S.gps.last && Date.now() - S.gps.last.at < 5 * 60e3 ? S.gps.last : null; }
function oneFix() { return new Promise(res => { if (!navigator.geolocation) return res(null); navigator.geolocation.getCurrentPosition(p => res({ lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy), at: p.timestamp }), () => res(null), { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 }); }); }
function startTracking(runId) {
  if (!navigator.geolocation) { toast('This phone does not provide GPS to the app. Arrivals will be confirmed manually.', true); return; }
  if (S.gps && S.gps.run === runId && S.gps.watch != null) return;
  stopTracking();
  S.gps = { run: runId, watch: navigator.geolocation.watchPosition(async p => {
    const pt = { lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy), speed: p.coords.speed, at: p.timestamp };
    S.gps.last = pt; const cid = uid(); await DB.put('gps', cid, Object.assign({ cid, run_id: runId, emp_id: S.me.employee.id, device_id: S.deviceId }, pt), { state: 'pending' });
  }, err => { S.gps.error = err.message; netBadge(); }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 }) };
  if (navigator.wakeLock) navigator.wakeLock.request('screen').then(l => S.gps.lock = l).catch(() => { });
  netBadge();
}
function stopTracking() { if (S.gps && S.gps.watch != null) navigator.geolocation.clearWatch(S.gps.watch); if (S.gps && S.gps.lock) S.gps.lock.release().catch(() => { }); S.gps = null; netBadge(); }
/* test hook (used by the automated browser tests only; no effect on normal use) */
window.__FC_TEST__ = { DB: null, sendGps: () => sendGps(), api: (m, p, b) => api(m, p, b), S: () => S, uid: () => uid() };
async function sendGps() {
  // GPS points carry their own identifier and are sent in batches of 500. Each point receives its own status from the
  // server: only 'stored' and 'duplicate' points are deleted from the phone; 'not_processed' points are sent again;
  // 'rejected' points are kept (with the reason) and are not resent. Nothing is lost during a long interruption.
  const pts = (await DB.all('gps')).filter(p => mine(p.v) && p.state !== 'rejected'); if (!pts.length) return;
  const byRun = {}; pts.forEach(p => (byRun[p.v.run_id] = byRun[p.v.run_id] || []).push(p));
  for (const run in byRun) {
    const list = byRun[run].sort((a, b) => a.v.at - b.v.at);
    for (let i = 0; i < list.length; i += 500) {
      const batch = list.slice(i, i + 500);
      let r; try { r = await api('POST', '/api/mobile/gps', { run_id: run, points: batch.map(p => ({ cid: p.v.cid || p.id, lat: p.v.lat, lng: p.v.lng, acc: p.v.acc, speed: p.v.speed, at: p.v.at })) }); }
      catch (e) { if (e.network) throw e; for (const p of batch) await DB.meta('gps', p.id, { error: e.code }); if (['NOT_PRIMARY_DEVICE', 'NOT_ASSIGNED'].includes(e.code) && S.gps && S.gps.run === run) { stopTracking(); toast(e.message); } break; }
      const st = new Map((r.results || []).map(x => [x.cid, x]));
      const done = []; for (const p of batch) { const x = st.get(p.v.cid || p.id); if (!x || x.status === 'not_processed') continue; if (x.status === 'stored' || x.status === 'duplicate') done.push(p.id); else await DB.meta('gps', p.id, { state: 'rejected', reason: x.reason }); }
      await DB.delMany('gps', done);
      if (r.trackingEnded && S.gps && S.gps.run === run) stopTracking();
    }
  }
}

/* ---------------- authentication, device registration, biometric gate ---------------- */
async function saveSession() { await DB.put('kv', 'session', { token: S.token, deviceId: S.deviceId, me: S.me }); }
async function signOut(msg) { if (S.token) { try { await api('POST', '/api/auth/logout'); } catch (e) { } } stopTracking(); if (S.me && S.me.employee) { await DB.del('kv', 'home:' + S.me.employee.id); for (const k in S.runs) await DB.del('kv', 'run:' + S.me.employee.id + ':' + k); } S.runs = {}; S.home = null; S.queue = []; S.token = null; S.me = null; await DB.del('kv', 'session'); $('#tabs').hidden = true; loginView(msg); }
function loginView(msg) {
  $('#tabs').hidden = true;
  $('#v').innerHTML = `<div class="login"><h1>${T('Sign in')}</h1><p class="note">Use your own account. This phone is registered to you at sign-in; if it is lost, ask your supervisor to revoke it.</p>
  <form id="lf"><label class="f">${T('Username')}</label><input name="u" autocomplete="username" autocapitalize="none" required><label class="f">${T('Password')}</label><input name="p" type="password" autocomplete="current-password" required>
  <p class="iss bad" id="le" ${msg ? '' : 'hidden'}>${E(msg || '')}</p><button class="btn pri" style="margin-top:14px">${T('Sign in')}</button></form>
  <p class="note" style="margin-top:20px"><select id="lang2" style="width:auto">${['en', 'fr'].map(l => `<option ${ES.lang === l ? 'selected' : ''}>${l}</option>`).join('')}</select></p></div>`;
  $('#lang2').onchange = e => { ES.setLang(e.target.value); loginView(); };
  $('#lf').onsubmit = async ev => {
    ev.preventDefault(); const f = ev.target; $('#le').hidden = true;
    try {
      const uname = f.u.value.trim().toLowerCase(), prev = await DB.get('kv', 'device:' + uname); // each employee keeps their own registration on a shared phone
      const r = await api('POST', '/api/auth/login', { username: f.u.value.trim(), password: f.p.value, kind: 'mobile', deviceId: prev && prev.v.id, deviceLabel: deviceLabel(), platform: navigator.platform || '' });
      S.token = r.token; S.deviceId = r.deviceId; S.me = r.user; await DB.put('kv', 'device:' + uname, { id: r.deviceId }); await saveSession();
      if (r.mustChange) return passwordView(true);
      if (EMB) vhash = '#home'; else if (location.hash && location.hash !== '#home') history.replaceState(null, '', '#home');
      start();
    } catch (e) { $('#le').textContent = e.network ? 'No connection — signing in requires a network connection.' : e.message; $('#le').hidden = false; }
  };
}
function viewBanner() {
  const b = $('#viewas'); if (!b) return; b.hidden = !viewing();
  if (viewing()) b.innerHTML = `<span>👁 Viewing <b>${E(S.me.employee.name)}</b>'s phone · read-only</span><button class="btn sm" data-act="viewAs" type="button">Change</button>`;
}
async function pickView() {
  $('#tabs').hidden = true; const b = $('#viewas'); if (b) b.hidden = true;
  $('#v').innerHTML = `<h1>View the phone app as…</h1><p class="muted">Loading…</p>`;
  let l; try { l = await api('GET', '/api/mobile/people'); } catch (e) { $('#v').innerHTML = `<h1>View the phone app as…</h1><div class="iss warn">${E(e.network ? 'Choosing an employee needs a connection.' : e.message)}</div><button class="btn" data-act="logout">${T('Sign out')}</button>`; return; }
  const by = {}; l.forEach(x => (by[x.role] = by[x.role] || []).push(x));
  $('#v').innerHTML = `<h1>View the phone app as…</h1>
  <p class="note">You are signed in as <b>${E(S.me.username)}</b> (${E(S.me.role)}). Choose a driver, funeral assistant, team leader or SFR to see their phone exactly as they see it: assignments, runs, SFR visits and timesheet. Read-only — you cannot act for them.</p>
  ${Object.keys(by).sort().map(r => `<h2>${E(r)}</h2>` + by[r].map(x => `<button class="card pick" type="button" data-act="viewAs" data-id="${E(x.id)}" data-name="${E(x.name)}"><b>${E(x.name)}</b><span class="note">${E(x.position || '')} · ${E(x.username)}${x.runs ? ' · ' + x.runs + ' run' + (x.runs > 1 ? 's' : '') + ' this week' : ''}</span></button>`).join('')).join('') || '<p class="muted">No field employees with an account.</p>'}
  <button class="btn" style="margin-top:14px" data-act="logout">${T('Sign out')}</button>`;
}
ACT.viewAs = async d => {
  stopTracking(); S.home = null; S.runs = {}; S.queue = [];
  if (d.id) { S.me.employee = { id: d.id, name: d.name }; S.me.viewAs = true; } else { S.me.employee = null; S.me.viewAs = false; }
  await saveSession(); if (!d.id) return pickView();
  if (EMB) vhash = '#home'; else history.replaceState(null, '', '#home');
  start();
};
function deviceLabel() { const ua = navigator.userAgent; return (/iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android phone' : /iPad/.test(ua) ? 'iPad' : 'Browser') + ' · ' + new Date().toISOString().slice(0, 10); }
function passwordView(forced) {
  $('#v').innerHTML = `<h1>Change password</h1>${forced ? '<p class="iss warn">Your temporary password must be changed now.</p>' : ''}<form id="pf"><label class="f">Current password</label><input name="c" type="password" required><label class="f">New password (10+ characters, upper, lower, digit)</label><input name="n" type="password" required><p class="iss bad" id="pe" hidden></p><button class="btn pri" style="margin-top:12px">Change password</button></form>`;
  $('#pf').onsubmit = async ev => { ev.preventDefault(); try { await api('POST', '/api/auth/password', { current: ev.target.c.value, password: ev.target.n.value }); if (S.me) { S.me.mustChange = false; await saveSession(); } toast('Password changed.'); start(); } catch (e) { $('#pe').textContent = e.message; $('#pe').hidden = false; } };
}
// Biometric unlock: a WebAuthn platform authenticator (fingerprint / face) gates opening the app on this phone.
async function bioAvailable() { try { return !!(window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); } catch (e) { return false; } }
async function enableBio() {
  try {
    const c = await navigator.credentials.create({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), rp: { name: 'Elie & Sons Fleet Connect' }, user: { id: new TextEncoder().encode(S.me.id), name: S.me.username, displayName: S.me.employee ? S.me.employee.name : S.me.username }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }], authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required' }, timeout: 60000 } });
    await DB.put('kv', 'bio', { id: Array.from(new Uint8Array(c.rawId)) }); toast('Biometric unlock enabled on this phone.'); render();
  } catch (e) { toast('Biometric unlock could not be enabled: ' + e.message, true); }
}
let unlockedAt = 0;
async function gate() {
  const b = await DB.get('kv', 'bio'); if (!b || Date.now() - unlockedAt < 5 * 60e3) return true;
  try { await navigator.credentials.get({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), allowCredentials: [{ type: 'public-key', id: new Uint8Array(b.v.id) }], userVerification: 'required', timeout: 60000 } }); unlockedAt = Date.now(); return true; }
  catch (e) { $('#v').innerHTML = `<div class="login"><h1>Locked</h1><p>Unlock with your fingerprint or face to continue.</p><button class="btn pri" data-act="unlock">Unlock</button><button class="btn" style="margin-top:10px" data-act="logout">${T('Sign out')}</button></div>`; $('#tabs').hidden = true; return false; }
}
ACT.unlock = async () => { if (await gate()) start(); };

/* ---------------- push notifications ---------------- */
async function enablePush() {
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('This browser does not support push notifications. Install the app to the home screen (iPhone: Share → Add to Home Screen) and try again.');
    const perm = await Notification.requestPermission(); if (perm !== 'granted') throw new Error('Notifications were not allowed.');
    const reg = await navigator.serviceWorker.ready, k = await api('GET', '/api/push/key');
    const key = Uint8Array.from(atob(k.publicKey.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((k.publicKey.length + 3) % 4)), c => c.charCodeAt(0));
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await api('POST', '/api/push/subscribe', { subscription: sub.toJSON() }); toast('Notifications enabled on this phone.'); render();
  } catch (e) { toast(e.message, true); }
}

/* ---------------- data ---------------- */
async function refresh(quiet) {
  try {
    const h = await api('GET', '/api/mobile/home' + asQ()); S.home = h; S.online = true; await DB.put('kv', 'home:' + S.me.employee.id, h);
    const cur = h.runs.filter(r => ['Confirmed', 'Dispatched', 'In Progress', 'Suspended'].includes(r.status));
    for (const r of cur) { try { S.runs[r.id] = await api('GET', '/api/runs/' + r.id); await DB.put('kv', 'run:' + S.me.employee.id + ':' + r.id, S.runs[r.id]); } catch (e) { } }
    manageTracking();
  } catch (e) { if (e.network) { S.online = false; if (!S.home) { const c = await DB.get('kv', 'home:' + S.me.employee.id); if (c) S.home = c.v; } } else if (!quiet) toast(e.message, true); }
  netBadge(); if (!quiet) render();
}
function manageTracking() {
  if (viewing()) { if (S.gps) stopTracking(); return; }
  const mine = S.home.runs.find(r => r.status === 'In Progress' && r.primary_device === S.deviceId && r.my.role === 'Driver' && !r.my.released_at);
  if (mine) startTracking(mine.id); else if (S.gps && !queued(S.gps.run, 'start')) stopTracking();
}
const queued = (runId, type, pred) => S.queue.some(q => q.run_id === runId && q.type === type && q.status !== 'Rejected' && (!pred || pred(q.payload)));
const clockedIn = () => { const h = S.home; let on = !!(h && h.attendance); S.queue.filter(q => !q.run_id && /clock_/.test(q.type) && q.status !== 'Rejected').forEach(q => on = q.type === 'clock_in'); return on; };
const onBreak = () => { let b = !!(S.home && S.home.onBreak); S.queue.filter(q => /break_/.test(q.type) && q.status !== 'Rejected').forEach(q => b = q.type === 'break_start'); return b; };

/* ---------------- the 10-step driver workflow, derived from server state + this phone's pending actions ---------------- */
function nextStep(r) {
  const d = S.runs[r.id] || {}, drv = r.my.role === 'Driver';
  if (r.my.released_at) return { k: 'released' };
  if (!r.my.ack_at && !queued(r.id, 'ack')) return { k: 'ack', n: 1 };
  if (!clockedIn()) return { k: 'clock_in', n: 2 };
  if (!drv) {
    const joined = r.my.joined_at || queued(r.id, 'join'), left = r.my.left_at || queued(r.id, 'leave');
    if (left) return { k: 'done_staff' };
    if (!joined) return ['Confirmed', 'Dispatched', 'In Progress'].includes(r.status) ? { k: 'join' } : { k: 'wait', why: 'The run is ' + T(r.status).toLowerCase() + '. You can join once it is confirmed.' };
    return { k: 'on_run' };
  }
  if (['Assigned', 'Awaiting Acknowledgement'].includes(r.status) && !queued(r.id, 'start')) return { k: 'wait', why: 'Waiting for the rest of the team to acknowledge.' };
  const started = r.status === 'In Progress' || queued(r.id, 'start'), ended = ['Completed', 'Approved', 'Closed'].includes(r.status) || queued(r.id, 'complete');
  if (ended) return { k: 'completed' };
  if (r.status === 'Suspended') return { k: 'suspended' };
  if (!started) {
    const pre = (d.inspections || []).some(i => i.kind === 'Pre-trip') || queued(r.id, 'readiness');
    if (!pre) return { k: 'readiness', n: 3 };
    if (!(d.odometer && d.odometer.start) && !queued(r.id, 'odometer', p => p.point === 'start')) return { k: 'odo_start', n: 4 };
    if (r.status !== 'Dispatched') return { k: 'wait', why: 'Ready. Waiting for the dispatcher to dispatch the run (final check of vehicle and team).' };
    return { k: 'start', n: 5 };
  }
  const legs = r.legs, hand = d.handovers || [];
  for (let i = 0; i < legs.length; i++) {
    const l = legs[i], arrived = l.actual_arr || queued(r.id, 'arrive', p => p.seq === l.seq), departed = i === 0 || l.actual_dep || queued(r.id, 'depart', p => p.seq === l.seq);
    if (!departed) return { k: 'depart', n: 6, leg: l };
    if (!arrived) return { k: 'arrive', n: 6, leg: l };
    if (l.needs_collection && !hand.some(h => h.leg_id === l.id && h.kind === 'Collection') && !queued(r.id, 'collection', p => p.seq === l.seq)) return { k: 'collection', n: 7, leg: l };
    if (l.needs_handover && !hand.some(h => h.leg_id === l.id && h.kind === 'Handover') && !queued(r.id, 'handover', p => p.seq === l.seq)) return { k: 'handover', n: 7, leg: l };
  }
  if (!(d.odometer && d.odometer.end) && !queued(r.id, 'odometer', p => p.point === 'end')) return { k: 'odo_end', n: 8 };
  return { k: 'complete', n: 9 };
}
const STEP_LABEL = { ack: 'Acknowledge assignment', clock_in: 'Clock in', readiness: 'Confirm vehicle readiness', odo_start: 'Enter starting odometer', start: 'Start vehicle run', depart: 'Depart', arrive: 'Confirm arrival', collection: 'Verify collection', handover: 'Verify handover', odo_end: 'Enter ending odometer', complete: 'Complete vehicle run', join: 'Join run' };

/* ---------------- rendering ---------------- */
function render() {
  if (!S.me || !S.home) return;
  const r = curHash().slice(1).split('/'); S.route = r[0] || 'home';
  ROOT.querySelectorAll('.tabs a').forEach(a => a.classList.toggle('on', a.dataset.t === S.route || (S.route === 'run' && a.dataset.t === 'runs')));
  ROOT.querySelectorAll('[data-i]').forEach(b => b.textContent = T(b.dataset.i));
  $('#tabs').hidden = false; viewBanner();
  const fn = { home: homeView, runs: runsView, run: () => runView(r[1]), time: timeView, more: moreView, queue: queueView, notifications: notifView, expense: expenseView }[S.route] || homeView;
  if (document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && $('#v').contains(document.activeElement)) return; // never re-render under the user's typing
  fn();
}
if (!EMB) window.addEventListener('hashchange', () => { window.scrollTo(0, 0); render(); });
const badge = s => `<span class="b ${({ 'In Progress': 'act', Completed: 'ok', Approved: 'ok', Confirmed: 'info', Dispatched: 'info', 'Awaiting Acknowledgement': 'warn', Suspended: 'bad', Cancelled: 'bad', Rejected: 'bad', Retry: 'warn', Pending: 'warn' })[s] || ''}">${E(T(s))}</span>`;
function runSummary(r) {
  const drv = r.staff.find(s => s.role === 'Driver' && !s.released_at);
  return `<div class="row" style="justify-content:space-between"><b>${E(r.mission)}</b>${badge(r.status)}</div>
  <div class="small">${fdt(r.planned_start)} – ${hm(r.planned_end)} · ${E(r.vehicle_id || '—')} · your role: ${E(r.my.role)}</div>
  <div class="small muted">${r.legs.map(l => E(l.from_name)).concat(r.legs.length ? E(r.legs[r.legs.length - 1].to_name) : []).join(' → ')}</div>
  ${drv && r.my.role !== 'Driver' ? `<div class="small muted">${T('Driver')}: ${E(drv.name)}</div>` : ''}${r.priority === 'Emergency' ? '<div class="iss bad">Emergency mission</div>' : ''}`;
}
function homeView() {
  const h = S.home, runs = h.runs.filter(r => !['Completed', 'Approved', 'Closed', 'Cancelled'].includes(r.status) && !r.my.released_at), cur = runs.find(r => ['In Progress', 'Suspended'].includes(r.status)) || runs[0];
  const rej = S.queue.filter(q => q.status === 'Rejected').length + h.rejected.length;
  $('#v').innerHTML = `<h1>${E(h.employee.name)}</h1>
  ${!S.online ? '<div class="iss warn">You are offline. Actions are saved securely on this phone and sent automatically when the connection returns.</div>' : ''}
  ${S.othersPending ? `<div class="iss info">${S.othersPending} action(s) recorded on this phone by another employee are kept for that employee's next sign-in; they are never sent under your account.</div>` : ''}
  ${rej ? `<a class="iss bad" style="display:block" href="#queue">${rej} record(s) were refused by the server — tap to see why.</a>` : ''}
  ${h.employee.licence_exp && h.employee.licence_exp < ES.ymd(Date.now() + 30 * 864e5) && JSON.parse(h.employee.roles || '[]').includes('Driver') ? (h.employee.licence_exp < ES.ymd(Date.now()) ? `<div class="iss bad">Your driving licence expired on ${fd(h.employee.licence_exp)}. You cannot be assigned to drive until it is renewed.</div>` : `<div class="iss warn">Your driving licence expires on ${fd(h.employee.licence_exp)}.</div>`) : ''}
  ${sfrCards(h)}
  ${cur ? `<h2>${T(['In Progress', 'Suspended'].includes(cur.status) ? 'Current assignment' : 'Next assignment')}</h2><div class="card hi">${runSummary(cur)}${primaryAction(cur)}</div>` : (h.sfrCases || []).length ? '' : `<div class="card"><b>${T('No assignment')}</b><p class="small muted">New assignments appear here and are notified to this phone.</p></div>`}
  <div class="card"><div class="row"><div><div class="note">${clockedIn() ? 'Clocked in' + (h.attendance ? ' since ' + hm(h.attendance.clock_in) : '') : 'Not clocked in'}</div><div class="big">${h.today ? ES.dur(h.today.paidMin) : '0h00'}</div><div class="note">today · ${h.today ? 'normal ' + ES.dur(h.today.normal) + ' · overtime ' + ES.dur(h.today.overtime) : ''}</div></div>
   <div class="stack">${clockedIn() ? `<button class="btn" data-act="ev" data-t="${onBreak() ? 'break_end' : 'break_start'}">${T(onBreak() ? 'End break' : 'Start break')}</button><button class="btn" data-act="clockOut">${T('Clock out')}</button>` : `<button class="btn ok" data-act="ev" data-t="clock_in">${T('Clock in')}</button>`}</div></div></div>
  ${runs.length > 1 ? `<h2>${T('My runs')}</h2>` + runs.filter(r => r !== cur).map(r => `<a class="card" style="display:block;color:inherit;text-decoration:none" href="#run/${E(r.id)}">${runSummary(r)}</a>`).join('') : ''}
  <div class="row" style="margin-top:16px"><button class="btn" data-act="incident">⚠ ${T('Report a problem')}</button><button class="btn sos" data-act="sos">${T('Emergency assistance')}</button></div>`;
}
/* Funeral representative (SFR): own cases, the transfer team coming, and time-in / time-out at the place of death (works offline). */
function sfrCards(h) {
  const list = h.sfrCases || []; if (!list.length) return '';
  return `<h2>My cases</h2>` + list.map(c => {
    const v = c.visits[c.visits.length - 1], inQ = queued(null, 'sfr_in', p => p.case_id === c.id), outQ = queued(null, 'sfr_out', p => p.case_id === c.id);
    const isIn = (v && !v.time_out && !outQ) || (inQ && !outQ), done = (v && v.time_out) || outQ;
    const t = c.transfers[c.transfers.length - 1], team = t && t.run ? t.run.team.map(x => E(x.name)).join(', ') : '';
    const maps = c.place && c.place.lat != null ? 'https://www.google.com/maps/dir/?api=1&destination=' + c.place.lat + ',' + c.place.lng : null;
    return `<div class="card ${c.intake_status === 'Active' && !done ? 'hi' : ''}"><div class="row" style="justify-content:space-between"><b>${E(c.deceased)}</b>${badge(c.intake_status === 'Active' ? 'Confirmed' : 'Pending')}</div>
     <div class="small">${E(c.id)} · ${E(c.client)}</div>
     <div class="small"><b>${E(c.place ? c.place.name : 'Address: ' + (c.deceased_address || c.address || 'to confirm'))}</b>${c.place && c.address ? ' · ' + E(c.address) : ''}</div>
     ${!c.place && c.intake_status === 'Active' ? '<div class="iss info">This place is not on the map yet. Your position when you tap "Arrived" will set it for the transfer team.</div>' : ''}
     ${c.caller && c.caller.phone ? `<div class="small">Family: ${E(c.caller.name || '')} · <a href="tel:${E(c.caller.phone)}">${E(c.caller.phone)}</a></div>` : ''}
     ${c.intake_status !== 'Active' ? '<div class="iss info">Not yet activated by Sales. Wait for the confirmation before going.</div>' : ''}
     ${t ? `<div class="iss ${t.status === 'Allocated' ? 'ok' : 'warn'}">${t.status === 'Allocated' && t.run ? 'Transfer team: ' + E(t.run.vehicle_id) + ' · ' + team + ' · ' + (t.run.time_in ? 'arrived ' + hm(t.run.time_in) : 'expected ' + hm(t.run.expected_at)) : 'Transfer vehicle requested — waiting for the QC Officer.'}</div>` : (c.intake_status === 'Active' ? '<div class="iss warn">No transfer vehicle requested yet.</div>' : '')}
     ${c.intake_status === 'Active' ? (done ? `<div class="iss ok">Time-in ${v && v.time_in ? hm(v.time_in) : '(pending)'} · time-out ${v && v.time_out ? hm(v.time_out) : '(pending)'}</div>` : isIn ? `<div class="small">Time-in ${v && v.time_in ? hm(v.time_in) : '(pending sync)'}</div><button class="btn" style="margin-top:8px" data-act="sfr" data-t="sfr_out" data-case="${E(c.id)}">Left the place of death (time-out)</button>` : `<button class="btn pri" style="margin-top:8px" data-act="sfr" data-t="sfr_in" data-case="${E(c.id)}">Arrived at the place of death (time-in)</button>`) : ''}
     ${maps && c.intake_status === 'Active' && !done ? `<a class="btn" style="margin-top:8px" href="${maps}" target="_blank" rel="noopener">Navigate</a>` : ''}</div>`;
  }).join('');
}
ACT.sfr = async d => { const gps = await oneFix(); await enqueue(d.t, null, { case_id: d.case, gps }); toast(d.t === 'sfr_in' ? 'Time-in recorded' : 'Time-out recorded'); };
function primaryAction(r) {
  const s = nextStep(r);
  const open = `<a class="btn" style="margin-top:8px" href="#run/${E(r.id)}">Open run details</a>`;
  if (s.k === 'wait') return `<div class="iss info">${E(s.why)}</div>${open}`;
  if (s.k === 'released') return `<div class="iss warn">You have been released from this run.</div>`;
  if (s.k === 'on_run') return `<div class="iss ok">You are on this run.</div><button class="btn" style="margin-top:8px" data-act="ev" data-t="leave" data-run="${E(r.id)}">${T('Leave run')}</button>${open}`;
  if (s.k === 'done_staff' || s.k === 'completed') return `<div class="iss ok">Done — thank you.</div>`;
  if (s.k === 'suspended') return `<div class="iss bad">This run is suspended. Follow the dispatcher's instructions.</div>${open}`;
  // the immediate next destination, prominent, with one-tap navigation (drivers should not read the whole route)
  const nd = s.leg || (['ack', 'clock_in', 'readiness', 'odo_start', 'start'].includes(s.k) ? r.legs[0] : r.legs.find(l => !l.actual_arr && !queued(r.id, 'arrive', p => p.seq === l.seq)));
  const maps = nd ? 'https://www.google.com/maps/dir/?api=1&destination=' + nd.to_lat + ',' + nd.to_lng : null;
  return `<div class="steps">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(i => `<i class="${i < s.n ? 'd' : i === s.n ? 'c' : ''}"></i>`).join('')}</div>
   ${nd && !['odo_end', 'complete'].includes(s.k) ? `<div class="nextdest"><div class="note">${s.k === 'arrive' ? 'Driving to' : 'Next destination'}</div><div class="ndname">${E(nd.to_name)}</div><div class="small muted">${E(nd.to_type || '')}${nd.planned_arr ? ' · planned arrival ' + hm(nd.planned_arr) : ''}${nd.needs_collection ? ' · collection' : nd.needs_handover ? ' · handover' : ''}</div>${r.my.role === 'Driver' ? `<a class="btn ok" style="margin-top:8px" target="_blank" rel="noopener" href="${maps}">➤ Navigate (Google Maps)</a>` : ''}</div>` : ''}
   <button class="btn pri" style="margin-top:8px" data-act="step" data-run="${E(r.id)}" data-k="${s.k}" data-seq="${s.leg ? s.leg.seq : ''}">${E(T(STEP_LABEL[s.k]))}</button>${open}`;
}
function runsView() {
  const h = S.home;
  $('#v').innerHTML = `<h1>${T('My runs')}</h1>` + (h.runs.map(r => `<a class="card" style="display:block;color:inherit;text-decoration:none" href="#run/${E(r.id)}">${runSummary(r)}${!r.my.ack_at && !queued(r.id, 'ack') && !r.my.released_at ? '<div class="iss warn">Acknowledgement required</div>' : ''}</a>`).join('') || `<p class="muted">${T('No assignment')}</p>`);
}
function runView(id) {
  const r = S.home.runs.find(x => x.id === id); if (!r) { $('#v').innerHTML = '<p>Run not found.</p><a class="btn" href="#runs">Back</a>'; return; }
  const d = S.runs[id] || {}, pend = S.queue.filter(q => q.run_id === id);
  $('#v').innerHTML = `<a href="#runs" class="small">← ${T('My runs')}</a><h1>${E(r.id)}</h1><div class="card hi">${runSummary(r)}${primaryAction(r).replace(`<a class="btn" style="margin-top:8px" href="#run/${E(r.id)}">Open run details</a>`, '')}</div>
  ${d.case && d.case.deceased && d.case.deceased !== 'Restricted' ? `<div class="card"><b>${T('Case')}</b><div class="small">${E(d.case.id)} · ${E(d.case.deceased)}</div>${d.case.instructions ? `<div class="small">${E(d.case.instructions)}</div>` : ''}</div>` : ''}
  <h2>Route</h2><ul class="legs">${r.legs.map((l, i) => { const done = l.actual_arr || queued(id, 'arrive', p => p.seq === l.seq); return `<li class="${done ? 'done' : ''}"><span class="n">${l.seq}</span><div><b>${E(l.to_name)}</b><div class="small muted">${E(l.to_type)} · planned ${hm(l.planned_arr)}${l.wait_min ? ' · wait ' + l.wait_min + ' min' : ''}</div>${l.needs_collection ? '<span class="b warn">Collection</span> ' : ''}${l.needs_handover ? '<span class="b warn">Handover</span>' : ''}${l.actual_arr ? `<div class="note">Arrived ${hm(l.actual_arr)} · ${E(l.arr_method || '')}</div>` : done ? '<div class="note">Arrival saved on this phone</div>' : ''}</div></li>`; }).join('')}</ul>
  <h2>Team</h2><div class="list">${r.staff.map(s => `<div><b>${E(s.name)}</b> <span class="small muted">${E(s.role)}</span> ${s.ack_at ? '<span class="b ok">✓</span>' : '<span class="b warn">' + T('Pending') + '</span>'}${s.released_at ? ' <span class="b">released</span>' : ''}</div>`).join('')}</div>
  ${S.gps && S.gps.run === id ? `<div class="iss ok">${T('Tracking active')} — this phone is the tracking device for this run${S.gps.last ? ' · last fix ±' + S.gps.last.acc + ' m ' + ES.ago(S.gps.last.at) : ''}${S.gps.error ? ' · ' + E(S.gps.error) : ''}. Keep the app open during the run.</div>` : r.status === 'In Progress' && r.my.role === 'Driver' && r.primary_device && r.primary_device !== S.deviceId ? '<div class="iss warn">Another phone is the tracking device for this run.</div>' : ''}
  ${pend.length ? `<h2>Saved on this phone</h2><div class="list">${pend.map(q => `<div class="small">${E(q.type)} · ${hm(q.original_at)} · ${badge(q.status)} ${q.error ? E(q.error) : ''}</div>`).join('')}</div>` : ''}
  ${r.my.role === 'Driver' && r.status === 'In Progress' && r.vehicle_id && /Electric|Plug/.test((d.vehicle || {}).power || '') ? `<button class="btn" style="margin-top:12px" data-act="battery" data-run="${E(id)}">Report battery level</button>` : ''}
  <div class="row" style="margin-top:16px"><button class="btn" data-act="incident" data-run="${E(id)}">⚠ ${T('Report a problem')}</button><button class="btn sos" data-act="sos" data-run="${E(id)}">${T('Emergency assistance')}</button></div>`;
}

/* ---------------- step actions ---------------- */
function sheet(title, html) { $('#sTitle').textContent = title; $('#sBody').innerHTML = html; $('#sheet').classList.add('on'); }
function closeSheet() { stopCamera(); $('#sheet').classList.remove('on'); $('#sBody').innerHTML = ''; render(); }
ACT.closeSheet = closeSheet;
const runOf = id => S.home.runs.find(r => r.id === id);
ACT.ev = async d => { await enqueue(d.t, d.run || null, {}); toast(T('Pending') + ': ' + d.t.replace('_', ' ')); };
ACT.clockOut = () => { if (S.home.runs.some(r => r.status === 'In Progress' && (r.my.joined_at || queued(r.id, 'join') || queued(r.id, 'start')) && !r.my.left_at && !queued(r.id, 'leave') && !queued(r.id, 'complete'))) return toast('You are still on a run in progress. Complete or leave the run before clocking out.', true); confirmSheet(T('Clock out') + '?', 'Your attendance for today will be submitted for approval.', () => enqueue('clock_out')); };
function confirmSheet(title, text, fn) { sheet(title, `<p>${E(text)}</p><button class="btn pri" id="cfy">${T('Confirm')}</button><button class="btn" style="margin-top:8px" data-act="closeSheet">${T('Cancel')}</button>`); $('#cfy').onclick = async () => { $('#cfy').disabled = true; await fn(); closeSheet(); }; }
ACT.step = d => {
  const r = runOf(d.run), seq = d.seq ? +d.seq : null, leg = seq && r.legs.find(l => l.seq === seq);
  ({
    ack: () => confirmSheet(T('Acknowledge assignment'), 'I confirm I have received this assignment: ' + r.mission + ', ' + fdt(r.planned_start) + '.', () => enqueue('ack', r.id)),
    clock_in: () => enqueue('clock_in'),
    join: () => confirmSheet(T('Join run'), 'Record that you are starting work on this run now.', () => enqueue('join', r.id)),
    readiness: () => inspectionSheet(r, 'pretrip'),
    odo_start: () => odoSheet(r, 'start'),
    start: () => confirmSheet(T('Start vehicle run'), 'Start the run now. This phone becomes the GPS tracking device for the run until it is completed.', async () => { await enqueue('start', r.id); startTracking(r.id); }),
    depart: () => confirmSheet(T('Depart') + ' → ' + leg.to_name, 'Record departure now.', () => enqueue('depart', r.id, { seq })),
    arrive: async () => {
      sheet(T('Confirm arrival'), '<p>Getting your position…</p>'); const fix = lastFix() || await oneFix();
      sheet(T('Confirm arrival') + ': ' + leg.to_name, `${fix ? `<div class="iss ok">GPS position ±${fix.acc} m will be recorded with your confirmation.</div>` : '<div class="iss warn">No GPS position is available. Your arrival will be recorded as a manual confirmation without GPS.</div>'}<button class="btn pri" id="cfy">${T('Confirm arrival')}</button><button class="btn" style="margin-top:8px" data-act="closeSheet">${T('Cancel')}</button>`);
      $('#cfy').onclick = async () => { $('#cfy').disabled = true; await enqueue('arrive', r.id, { seq, gps: fix || null }); closeSheet(); };
    },
    collection: () => custodySheet(r, leg, 'Collection'), handover: () => custodySheet(r, leg, 'Handover'),
    odo_end: () => odoSheet(r, 'end'),
    complete: () => inspectionSheet(r, 'posttrip')
  })[d.k]();
};
function inspectionSheet(r, kind) {
  const items = S.home.inspection ? S.home.inspection[kind] : (kind === 'pretrip' ? ['Tyres', 'Brakes', 'Lights & indicators', 'Fuel or battery level', 'Warning indicators', 'Visible damage', 'Safety equipment', 'Funeral equipment ready', 'Vehicle cleanliness', 'Vehicle documents on board'] : ['Visible damage', 'Warning indicators', 'Tyres', 'Cleaning & sanitation completed', 'Funeral equipment verified & returned', 'Personal effects / documents handed in']);
  const ev = /Electric|Plug/.test(((S.runs[r.id] || {}).vehicle || {}).power || '');
  sheet(kind === 'pretrip' ? T('Confirm vehicle readiness') + ' · ' + r.vehicle_id : T('Complete vehicle run') + ' — post-trip check', `<p class="note">Answer every item. A critical defect stops the vehicle from being used until a fleet officer clears it.</p>
   <form id="inf">${items.map((it, i) => `<div class="insp"><b>${E(it)}</b><div class="seg">${[['Satisfactory', ''], ['Defect identified', 'd'], ['Critical defect', 'c']].map(([a, c]) => `<label class="${c}"><input type="radio" name="i${i}" value="${a}"><span>${E(T(a))}</span></label>`).join('')}</div></div>`).join('')}
   ${kind === 'pretrip' && ev ? '<label class="f">Battery level now (%)</label><input name="bat" type="number" inputmode="numeric" min="0" max="100" required>' : ''}
   <label class="f">Remarks (required if any defect)</label><textarea name="rem"></textarea><p class="iss bad" id="ie" hidden></p><button class="btn pri" style="margin-top:10px">${kind === 'pretrip' ? T('Save') : T('Complete vehicle run')}</button></form>`);
  $('#inf').onsubmit = async e => {
    e.preventDefault(); const f = e.target, ans = {}, miss = [];
    items.forEach((it, i) => { const v = f.querySelector(`[name=i${i}]:checked`); if (v) ans[it] = v.value; else miss.push(it); });
    if (miss.length) { $('#ie').textContent = 'Not answered: ' + miss.join(', '); $('#ie').hidden = false; return; }
    if (Object.values(ans).some(a => a !== 'Satisfactory') && !f.rem.value.trim()) { $('#ie').textContent = 'Describe the defect(s).'; $('#ie').hidden = false; return; }
    if (Object.values(ans).includes('Critical defect') && !f.dataset.crit) { f.dataset.crit = '1'; $('#ie').textContent = 'You reported a CRITICAL defect. The vehicle will be blocked and the dispatcher alerted. Press the button again to confirm.'; $('#ie').hidden = false; return; }
    await enqueue(kind === 'pretrip' ? 'readiness' : 'complete', r.id, { items: ans, remarks: f.rem.value.trim() || null, batteryPct: f.bat ? +f.bat.value : undefined });
    if (kind === 'posttrip') stopTracking();
    closeSheet();
  };
}
function odoSheet(r, point) {
  const st = (S.runs[r.id] || {}).odometer; sheet(T(point === 'start' ? 'Enter starting odometer' : 'Enter ending odometer') + ' · ' + r.vehicle_id, `<p class="note">Read the odometer on the dashboard. Do not estimate. The reading is checked against the last verified reading.</p>${point === 'end' && st && st.start ? `<p class="small">Starting reading for this run: <b>${st.start.km} km</b></p>` : ''}<form id="of"><label class="f">Odometer (km)</label><input name="km" type="number" inputmode="numeric" min="0" step="1" required><label class="f">Re-enter to confirm</label><input name="km2" type="number" inputmode="numeric" required><p class="iss bad" id="oe" hidden></p><button class="btn pri" style="margin-top:10px">${T('Save')}</button></form>`);
  $('#of').onsubmit = async e => { e.preventDefault(); const f = e.target; if (f.km.value !== f.km2.value) { $('#oe').textContent = 'The two readings do not match.'; $('#oe').hidden = false; return; } const er = await sendNow('odometer', r.id, { point, km: +f.km.value }); if (er) { $('#oe').textContent = er; $('#oe').hidden = false; return; } closeSheet(); };
}

/* ---------------- chain of custody with real QR / barcode scan ---------------- */
let cam = null;
function stopCamera() { if (cam) { cam.stop = true; if (cam.stream) cam.stream.getTracks().forEach(t => t.stop()); cam = null; } }
async function loadJsQR() { if (window.jsQR) return window.jsQR; await new Promise((res, rej) => { const s = document.createElement('script'); s.src = '/m/vendor/jsQR.js'; s.onload = res; s.onerror = () => rej(new Error('Scanner library could not be loaded (offline). Use the documentary check with a witness.')); document.head.appendChild(s); }); return window.jsQR; }
async function scanCode(video, onCode) {
  cam = { stop: false }; cam.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }); video.srcObject = cam.stream; await video.play();
  let det = null; if ('BarcodeDetector' in window) { try { det = new BarcodeDetector({ formats: ['qr_code', 'code_128', 'code_39', 'data_matrix'] }); } catch (e) { det = null; } }
  const jsqr = det ? null : await loadJsQR(); const c = document.createElement('canvas'), x = c.getContext('2d', { willReadFrequently: true });
  const tick = async () => {
    if (!cam || cam.stop) return;
    try {
      if (det) { const r = await det.detect(video); if (r.length) return onCode(r[0].rawValue); }
      else if (video.videoWidth) { c.width = video.videoWidth; c.height = video.videoHeight; x.drawImage(video, 0, 0); const im = x.getImageData(0, 0, c.width, c.height), r = jsqr(im.data, im.width, im.height); if (r && r.data) return onCode(r.data); }
    } catch (e) { }
    requestAnimationFrame(tick);
  };
  tick();
}
function custodySheet(r, leg, kind) {
  const team = r.staff.filter(s => s.role !== 'Driver' && !s.released_at);
  sheet(T(kind === 'Collection' ? 'Verify collection' : 'Verify handover') + ' · ' + leg.to_name, `<form id="cf"><label class="f">Release / transfer document reference</label><input name="doc" required><label class="f">${kind === 'Collection' ? 'Released by (hospital / family / authority)' : 'Released by'}</label><input name="rel" required value="${kind === 'Handover' ? E(S.home.employee.name) + ' (Elie & Sons)' : ''}"><label class="f">Received by</label><input name="rec" required value="${kind === 'Collection' ? E(S.home.employee.name) + ' (Elie & Sons)' : ''}">
   <h3>Identity verification</h3><p class="note">Scan the identification tag. The code is checked by the server against this funeral case.</p>
   <div id="scanBox"><button type="button" class="btn" id="scanBtn">📷 ${T('Scan code')}</button></div><input type="hidden" name="code"><div id="scanRes"></div>
   <details style="margin-top:10px"><summary class="small">The tag cannot be scanned</summary><label class="f">Witness (team member)</label><select name="wit"><option value="">—</option>${team.map(s => `<option value="${E(s.emp_id)}">${E(s.name)}</option>`).join('')}</select><label class="f">Why the code could not be scanned</label><input name="exc"></details>
   <p class="iss bad" id="ce" hidden></p><button class="btn pri" style="margin-top:12px">${T('Confirm')}</button></form>`);
  $('#scanBtn').onclick = async () => {
    $('#scanBox').innerHTML = '<video class="video" playsinline muted></video><button type="button" class="btn" id="stopScan" style="margin-top:6px">Stop camera</button>'; $('#stopScan').onclick = () => { stopCamera(); $('#scanBox').innerHTML = '<p class="note">Camera stopped.</p>'; };
    try { await scanCode($('#scanBox video'), code => { stopCamera(); if (navigator.vibrate) navigator.vibrate(120); $('#cf').code.value = code; $('#scanBox').innerHTML = ''; $('#scanRes').innerHTML = `<div class="iss ok">Code scanned: <b>${E(code)}</b> — verified by the server when sent.</div>`; }); }
    catch (e) { stopCamera(); $('#scanBox').innerHTML = `<div class="iss warn">Camera unavailable: ${E(e.message)}. Use the documentary check with a witness below.</div>`; }
  };
  $('#cf').onsubmit = async e => {
    e.preventDefault(); const f = e.target, code = f.code.value.trim(), err = m => { $('#ce').textContent = m; $('#ce').hidden = false; };
    if (!code && !(f.wit.value && f.exc.value.trim())) return err('Scan the identification tag, or select a witness and explain why it could not be scanned.');
    const p = { seq: leg.seq, docRef: f.doc.value.trim(), releasingParty: f.rel.value.trim(), receivingParty: f.rec.value.trim(), gps: lastFix() };
    if (code) Object.assign(p, { idMethod: 'QR scan', scannedCode: code }); else Object.assign(p, { idMethod: 'Documentary check with witness', witnessEmpId: f.wit.value, exception: f.exc.value.trim() });
    if (S.online) { // custody is verified immediately when online so an ID mismatch stops the team on the spot
      try { const ev = { id: uid(), type: kind.toLowerCase(), run_id: r.id, emp_id: S.me.employee.id, device_id: S.deviceId, original_at: Date.now(), payload: p }; const res = (await api('POST', '/api/mobile/events', { events: [ev], device_now: Date.now() })).results[0]; if (res.status === 'Rejected') return err(res.error); if (res.status === 'Retry') return err(res.error); toast(kind + ' verified.'); closeSheet(); refresh(); return; }
      catch (x) { if (!x.network) return err(x.message); }
    }
    await enqueue(kind.toLowerCase(), r.id, p); toast('Saved on this phone; the identity check will be confirmed by the server when the connection returns.'); closeSheet();
  };
}

/* ---------------- incidents, emergency, battery ---------------- */
ACT.incident = d => {
  sheet(T('Report a problem'), `<form id="icf"><label class="f">Category</label><select name="cat" required>${['Breakdown', 'Accident', 'Critical vehicle defect', 'Traffic delay', 'Route blocked', 'Family / venue issue', 'Other'].map(c => `<option>${c}</option>`).join('')}</select><label class="f">What happened</label><textarea name="desc" required></textarea><p class="note">A breakdown, accident or critical defect during a run suspends the run; the dispatcher arranges a separate replacement run.</p><button class="btn pri">${T('Confirm')}</button></form>`);
  $('#icf').onsubmit = async e => { e.preventDefault(); const f = e.target, r = d.run && runOf(d.run), fix = lastFix() || await oneFix(); await enqueue('incident', d.run || null, { category: f.cat.value, description: f.desc.value, gps: fix, vehicleId: r ? r.vehicle_id : null }); toast('Reported to dispatch.'); closeSheet(); };
};
ACT.sos = async d => {
  const phone = S.home.dispatcherPhone; sheet(T('Emergency assistance'), `<p>Send an emergency alert with your position to the dispatcher and operations manager.</p><button class="btn bad" id="sosGo">Send emergency alert</button>${phone ? `<a class="btn" style="margin-top:8px" href="tel:${E(phone)}">📞 Call dispatcher ${E(phone)}</a>` : ''}`);
  $('#sosGo').onclick = async () => { $('#sosGo').disabled = true; const fix = lastFix() || await oneFix(); await enqueue('emergency', d.run || null, { gps: fix }); toast(S.online ? 'Emergency alert sent.' : 'Offline: alert saved and will be sent when the connection returns — call the dispatcher.', !S.online); closeSheet(); };
};
ACT.battery = d => { sheet('Battery level', `<form id="bf"><label class="f">Battery (%)</label><input name="p" type="number" inputmode="numeric" min="0" max="100" required><button class="btn pri" style="margin-top:10px">${T('Save')}</button></form>`); $('#bf').onsubmit = async e => { e.preventDefault(); await enqueue('battery', d.run, { pct: +e.target.p.value }); closeSheet(); }; };

/* ---------------- timesheet, notifications, more, queue ---------------- */
async function timeView() {
  $('#v').innerHTML = `<h1>${T('Timesheet')}</h1><p class="muted">Loading…</p>`;
  let l; try { l = await api('GET', '/api/mobile/timesheet' + asQ()); } catch (e) { $('#v').innerHTML = `<h1>${T('Timesheet')}</h1><div class="iss warn">${E(e.network ? 'The timesheet needs a connection.' : e.message)}</div>`; return; }
  $('#v').innerHTML = `<h1>${T('Timesheet')}</h1><p class="note">Last 14 days. Hours are calculated by the company system from your clock-in/out, schedule, rest days and public holidays.</p>` + l.slice().reverse().map(d => `<div class="card"><div class="row" style="justify-content:space-between"><b>${fd(d.date)}</b>${badge(d.status)}</div><div class="small">${d.attendance.map(a => hm(a.in) + '–' + (a.out ? hm(a.out) : '…')).join(', ') || 'No attendance'}</div><div class="small">Paid ${ES.dur(d.paidMin)} · normal ${ES.dur(d.normal)} · overtime ${ES.dur(d.overtime)}${d.night ? ' · night ' + ES.dur(d.night) : ''} · breaks ${ES.dur(d.breaksMin)}</div>${d.flags.map(f => `<div class="iss warn">${E(f)}</div>`).join('')}${d.attendance.length && !['HR approved', 'Exported'].includes(d.status) ? `<button class="btn sm" data-act="corr" data-d="${d.date}">Request correction</button>` : ''}</div>`).join('');
}
ACT.corr = d => { sheet('Request correction · ' + fd(d.d), `<form id="crf"><label class="f">What is wrong and the correct times</label><textarea name="t" required></textarea><button class="btn pri" style="margin-top:10px">Send to supervisor</button></form>`); $('#crf').onsubmit = async e => { e.preventDefault(); await enqueue('correction', null, { date: d.d, text: e.target.t.value }); closeSheet(); }; };
async function notifView() {
  let l = []; try { l = await api('GET', '/api/notifications'); } catch (e) { }
  $('#v').innerHTML = `<h1>${T('Notifications')}</h1>` + (l.map(n => `<div class="card" style="${n.read_at ? 'opacity:.7' : ''}"><b>${E(n.title)}</b><div class="small">${E(n.body || '')}</div><div class="note">${fdt(n.created)}</div>${!n.acked_at ? `<button class="btn sm" data-act="nack" data-id="${n.id}">Acknowledge</button>` : '<span class="b ok">Acknowledged</span>'} ${n.link && n.link.startsWith('run:') ? `<a class="btn sm" href="#run/${E(n.link.slice(4))}">Open</a>` : ''}</div>`).join('') || '<p class="muted">No notifications.</p>');
  l.filter(n => !n.read_at).forEach(n => api('POST', '/api/notifications/' + n.id + '/read').catch(() => { }));
}
ACT.nack = async d => { try { await api('POST', '/api/notifications/' + d.id + '/ack'); notifView(); } catch (e) { toast(e.message, true); } };
function queueView() {
  const rej = S.home.rejected || [];
  $('#v').innerHTML = `<h1>${T('Sync queue')}</h1><p class="note">Actions recorded on this phone are kept here, encrypted, until the company system confirms them. Nothing is deleted before confirmation.</p>
  ${S.othersPending ? `<p class="iss info">${S.othersPending} action(s) on this phone belong to another employee; they are kept for that employee and are not shown or sent here.</p>` : ''}<button class="btn" data-act="syncNow">Synchronise now</button>
  ${S.gpsCounts ? `<p class="note">GPS points on this phone: ${S.gpsCounts.pending} waiting to be sent${S.gpsCounts.rejected ? ', ' + S.gpsCounts.rejected + ' refused by the server (kept for review)' : ''}.</p>` : ''}
  <h2>On this phone</h2>${S.queue.map(q => `<div class="card"><div class="row" style="justify-content:space-between"><b>${E(q.type)}</b>${badge(q.status)}</div><div class="small">${fdt(q.original_at)}${q.run_id ? ' · ' + E(q.run_id) : ''} · attempts ${q.attempts || 0}</div>${q.error ? `<div class="iss ${q.status === 'Rejected' ? 'bad' : 'warn'}">${E(q.error)}</div>` : ''}${q.status === 'Rejected' ? `<button class="btn sm" data-act="dismiss" data-id="${q.id}">Remove from phone</button> <span class="note">The server keeps a copy for your supervisor.</span>` : ''}</div>`).join('') || '<p class="muted">Nothing waiting.</p>'}
  ${rej.length ? `<h2>Refused by the server (kept for your supervisor)</h2>${rej.map(x => `<div class="card"><b>${E(x.type)}</b> ${x.run_id ? E(x.run_id) : ''}<div class="iss bad">${E(x.error || x.code)}</div><div class="note">${fdt(x.original_at)}</div></div>`).join('')}` : ''}`;
}
ACT.queue = async () => { const g = (await DB.all('gps')).filter(p => mine(p.v)); S.gpsCounts = { pending: g.filter(p => p.state !== 'rejected').length, rejected: g.filter(p => p.state === 'rejected').length }; go('#queue'); };
ACT.syncNow = () => sync();
ACT.dismiss = async d => { await DB.del('queue', d.id); await loadQueue(); render(); };
async function moreView() {
  const bio = await DB.get('kv', 'bio'), bioOk = await bioAvailable(), push = 'Notification' in window ? Notification.permission : 'unsupported';
  $('#v').innerHTML = `<h1>${T('More')}</h1>
  <a class="btn" href="#notifications">🔔 ${T('Notifications')}${S.home.unread ? ' (' + S.home.unread + ')' : ''}</a>
  <a class="btn" style="margin-top:8px" href="#expense/Expense">${T('Expense')}</a>
  <div class="row" style="margin-top:8px"><a class="btn" href="#expense/Fuel">⛽ ${T('Fuel')}</a><a class="btn" href="#expense/Charging">⚡ ${T('Charging')}</a></div>
  <a class="btn" style="margin-top:8px" href="#queue">${T('Sync queue')} (${S.queue.length})</a>
  <h2>${T('Profile')}</h2><div class="card"><dl class="kv"><dt>Name</dt><dd>${E(S.home.employee.name)}</dd><dt>Position</dt><dd>${E(S.home.employee.position || '')}</dd><dt>User</dt><dd>${E(S.me.username)} · ${E(S.me.role)}</dd><dt>This phone</dt><dd>${E(S.deviceId)}</dd></dl></div>
  <button class="btn" data-act="push" ${push === 'granted' ? 'disabled' : ''}>${push === 'granted' ? 'Notifications enabled' : T('Enable notifications')}</button>
  ${bioOk ? `<button class="btn" style="margin-top:8px" data-act="bio">${bio ? 'Biometric unlock is on — turn off' : T('Biometric unlock')}</button>` : '<p class="note">Biometric unlock is not available on this browser.</p>'}
  <label class="f">${T('Language')}</label><select id="lg">${[['en', 'English'], ['fr', 'Français']].map(l => `<option value="${l[0]}" ${ES.lang === l[0] ? 'selected' : ''}>${l[1]}</option>`).join('')}</select>
  <button class="btn" style="margin-top:12px" data-act="pw">Change password</button>
  <button class="btn" style="margin-top:8px" data-act="logout">${T('Sign out')}</button>
  ${S.queue.length ? '<p class="iss warn">Actions are still waiting to be sent. If you sign out they stay encrypted on this phone and are sent at your next sign-in.</p>' : ''}`;
  $('#lg').onchange = e => { ES.setLang(e.target.value); render(); };
}
ACT.push = enablePush;
ACT.bio = async () => { if (await DB.get('kv', 'bio')) { await DB.del('kv', 'bio'); toast('Biometric unlock turned off.'); render(); } else enableBio(); };
ACT.pw = () => passwordView(false);
ACT.logout = () => { const n = S.queue.filter(q => q.status !== 'Rejected').length; if (!n) return signOut('Signed out.'); confirmSheet(T('Sign out') + '?', n + ' action(s) recorded on this phone are not yet synchronised. They stay stored (encrypted) on this phone under your name and are sent the next time you sign in here. They are never sent under another employee\'s account.', () => signOut('Signed out. ' + n + ' pending action(s) kept for your next sign-in.')); };

/* ---------------- expenses, fuel, charging (receipt photo required; needs a connection to upload) ---------------- */
function expenseView() {
  const kind = decodeURIComponent((curHash().split('/')[1] || 'Expense')), runs = S.home.runs.filter(r => r.my.role === 'Driver' || true), now = ES.localIso(Date.now());
  const runSel = `<label class="f">Run (if for a run)</label><select name="run"><option value="">—</option>${runs.map(r => `<option value="${E(r.id)}" data-v="${E(r.vehicle_id || '')}">${E(r.id + ' · ' + (r.vehicle_id || ''))}</option>`).join('')}</select>`;
  const vehSel = `<label class="f">${T('Vehicle')}</label><input name="veh" value="${E((runs.find(r => r.status === 'In Progress') || runs[0] || {}).vehicle_id || '')}" required>`;
  const common = `<label class="f">Receipt photo</label><input name="file" type="file" accept="image/*,application/pdf" capture="environment" required><label class="f">Receipt number</label><input name="rno" required><label class="f">Supplier / station</label><input name="sup" required><label class="f">Payment</label><select name="pay" required><option>Fuel card</option><option>Company card</option><option>Cash (reimbursable)</option></select>`;
  const form = { Fuel: `${vehSel}<label class="f">Date & time</label><input name="at" type="datetime-local" value="${now}" required><label class="f">Fuel</label><select name="ft"><option>Diesel</option><option>Petrol</option></select><label class="f">Litres</label><input name="l" type="number" step="0.01" inputmode="decimal" required><label class="f">Total paid incl. VAT (Rs)</label><input name="amt" type="number" step="0.01" inputmode="decimal" required><label class="f">VAT shown on receipt (Rs)</label><input name="vat" type="number" step="0.01" inputmode="decimal" required><label class="f">Odometer (km)</label><input name="odo" type="number" inputmode="numeric" required><label style="display:flex;gap:8px;margin-top:10px"><input type="checkbox" name="full" style="width:auto"> Tank filled to full</label>${common}`,
    Charging: `${vehSel}<label class="f">Where</label><select name="kind"><option>Public charging</option><option>Company premises</option><option>Approved home charging</option></select><label class="f">Start</label><input name="s" type="datetime-local" required><label class="f">End</label><input name="e" type="datetime-local" value="${now}" required><label class="f">kWh delivered (from charger / receipt)</label><input name="kwh" type="number" step="0.01" required><label class="f">Total paid (public charging)</label><input name="tot" type="number" step="0.01"><label class="f">Battery before % / after %</label><div class="row"><input name="pb" type="number"><input name="pa" type="number"></div><label class="f">Receipt photo (required for public charging)</label><input name="file" type="file" accept="image/*,application/pdf" capture="environment"><label class="f">Receipt number</label><input name="rno">`,
    Expense: `${runSel}<label class="f">Category</label><select name="cat">${['Tolls & parking', 'Meals (staff on mission)', 'Mortuary / hospital fees', 'Permits & documents', 'Flowers & supplies', 'Cleaning (vehicle)', 'Other'].map(c => `<option>${c}</option>`).join('')}</select><label class="f">Total paid incl. VAT (Rs)</label><input name="amt" type="number" step="0.01" inputmode="decimal" required><label class="f">VAT treatment shown on the receipt</label><select name="vb"><option>No VAT (receipt without VAT)</option><option>VAT invoice</option><option>Exempt / zero-rated</option></select><label class="f">VAT amount (VAT invoice only)</label><input name="vat" type="number" step="0.01"><label class="f">Supplier VAT no. (VAT invoice only)</label><input name="svat"><label class="f">Description</label><input name="desc">${common}` }[kind];
  $('#v').innerHTML = `<a href="#more" class="small">← ${T('More')}</a><h1>${E(T(kind))}</h1>${!S.online ? '<div class="iss warn">Receipts are uploaded immediately — a connection is required. Keep the paper receipt and record it when back online.</div>' : ''}<form id="xf">${form}<p class="iss bad" id="xe" hidden></p><button class="btn pri" style="margin-top:12px">${T('Save')}</button></form>`;
  $('#xf').onsubmit = async e => {
    e.preventDefault(); const f = e.target, b = $('#xf button.pri'); b.disabled = true; $('#xe').hidden = true;
    try {
      const fileId = f.file.files[0] ? await ES.upload(api, f.file.files[0], kind.toLowerCase()) : null; let res;
      if (kind === 'Fuel') res = await api('POST', '/api/fuel', { vehicle_id: f.veh.value.trim(), at: f.at.value, fuel_type: f.ft.value, litres: f.l.value, amount: f.amt.value, vat: f.vat.value, odo: f.odo.value, full_tank: f.full.checked, supplier: f.sup.value, receipt_ref: f.rno.value, pay_method: f.pay.value, fileId });
      else if (kind === 'Charging') res = await api('POST', '/api/charging', { vehicle_id: f.veh.value.trim(), kind: f.kind.value, start: f.s.value, end: f.e.value, kwh: f.kwh.value, total: f.tot.value || undefined, pct_before: f.pb.value || undefined, pct_after: f.pa.value || undefined, receipt_ref: f.rno.value || null, meter: true, fileId });
      else { const run = f.run.value; res = await api('POST', '/api/expenses', { at: ES.localIso(Date.now()), category: f.cat.value, supplier: f.sup.value, invoice_no: f.rno.value, gross: f.amt.value, vat_basis: f.vb.value, vat: f.vat.value || 0, supplier_vat_no: f.svat.value || null, pay_method: f.pay.value, run_id: run || null, vehicle_id: run ? runOf(run).vehicle_id : null, description: f.desc.value, fileId }); }
      toast('Saved — awaiting approval.' + (res.flags && res.flags.length ? ' Flags: ' + res.flags.join('; ') : '')); go('#more');
    } catch (x) { $('#xe').textContent = x.network ? 'No connection. Try again when online.' : x.message; $('#xe').hidden = false; b.disabled = false; }
  };
}

/* ---------------- events, real-time, start ---------------- */
ROOT.addEventListener('click', e => { const a = e.target.closest('a[href^="#"]'); if (EMB && a) { e.preventDefault(); go(a.getAttribute('href')); return; } const t = e.target.closest('[data-act]'); if (!t) { if (e.target.id === 'sheet') closeSheet(); return; } const fn = ACT[t.dataset.act]; if (fn) { e.preventDefault(); if (viewing() && VIEW_BLOCK.has(t.dataset.act)) return toast(VIEW_ONLY, true); fn(t.dataset, t); } });
ROOT.addEventListener('submit', e => { if (viewing() && e.target.id !== 'pf') { e.preventDefault(); e.stopImmediatePropagation(); toast(VIEW_ONLY, true); } }, true);
let es;
function stream() { if (es) es.close(); es = new EventSource('/api/stream?token=' + encodeURIComponent(S.token)); es.onmessage = m => { let d; try { d = JSON.parse(m.data); } catch (x) { return; } if (d.type === 'notification') toast('New notification'); clearTimeout(stream.t); stream.t = setTimeout(() => refresh(true).then(render), 500); }; }
async function start() {
  if (S.me && S.me.mustChange) return passwordView(true);
  if (!(await gate())) return;
  if (canViewAs() && !S.me.employee) return pickView();
  await loadQueue(); S.home = S.home || ((await DB.get('kv', 'home:' + S.me.employee.id)) || {}).v || null;
  for (const k of (S.home ? S.home.runs : [])) { const c = await DB.get('kv', 'run:' + S.me.employee.id + ':' + k.id); if (c) S.runs[k.id] = c.v; }
  await refresh(true);
  if (!S.home) { $('#v').innerHTML = '<div class="iss warn">No connection and no saved data on this phone yet. Connect to the network to load your assignments.</div>'; return; }
  if (S.online) stream();
  sync(); render();
}
(async function boot() {
  if ('serviceWorker' in navigator && !EMB && location.protocol !== 'file:' && !window.__STANDALONE__) navigator.serviceWorker.register('/m/sw.js', { scope: '/m/' }).catch(() => { });
  const s = await DB.get('kv', 'session').catch(() => null);
  if (s && s.v.token) { S.token = s.v.token; S.deviceId = s.v.deviceId; S.me = s.v.me; start(); } else loginView();
})();

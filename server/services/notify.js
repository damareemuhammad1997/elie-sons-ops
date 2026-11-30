'use strict';
/* Central notification engine: stored notification + real-time (SSE) + Web Push to registered devices + email channel.
   Every delivery attempt is recorded on the notification (delivery and acknowledgement records). */
const D = require('../db');
const sse = require('./sse');
const push = require('./push');
const { rid } = require('../util');
const { ROLES } = require('../auth');

function recordDelivery(id, entry) {
  const n = D.one('SELECT delivery FROM notifications WHERE id=?', id); if (!n) return;
  const list = D.J(n.delivery, []); list.push(Object.assign({ at: Date.now() }, entry)); D.run('UPDATE notifications SET delivery=? WHERE id=?', JSON.stringify(list), id);
}
/** Branch and entity of the record a notification links to (run:, case:, vehicle:, incident:), or null when it has none. */
function branchOf(link) {
  const m = /^(run|case|vehicle|incident|employee):(.+)$/.exec(String(link || '')); if (!m) return null;
  const ent = b => b ? (D.one('SELECT entity_id FROM branches WHERE id=?', b) || {}).entity_id : null;
  if (m[1] === 'run') { const x = D.one('SELECT m.branch_id b, m.entity_id e FROM runs r JOIN missions m ON m.id=r.mission_id WHERE r.id=?', m[2]); return x; }
  if (m[1] === 'case') { const x = D.one('SELECT branch_id b, entity_id e FROM cases WHERE id=?', m[2]); return x; }
  if (m[1] === 'vehicle') { const x = D.one('SELECT branch_id b FROM vehicles WHERE id=?', m[2]); return x && { b: x.b, e: ent(x.b) }; }
  if (m[1] === 'employee') { const x = D.one('SELECT branch_id b FROM employees WHERE id=?', m[2]); return x && { b: x.b, e: ent(x.b) }; }
  if (m[1] === 'incident') { const x = D.one('SELECT vehicle_id, run_id FROM incidents WHERE id=?', m[2]); return x ? branchOf(x.run_id ? 'run:' + x.run_id : x.vehicle_id ? 'vehicle:' + x.vehicle_id : '') : null; }
  return null;
}
/** userId for a person, or role to reach every active user holding that role. Payloads never contain deceased or family details. */
function notify({ userId, role, title, body, prio, link, dedupe }) {
  // role notifications reach only users whose branch/entity limits include the record the notification is about
  const where = branchOf(link);
  const targets = userId ? [userId] : D.all('SELECT id, branch_scope, entity_scope FROM users WHERE role=? AND active=1', role).filter(u => !where || ((u.branch_scope === '*' || !where.b || u.branch_scope.split(',').includes(where.b)) && (u.entity_scope === '*' || !where.e || u.entity_scope.split(',').includes(where.e)))).map(u => u.id);
  const ids = [];
  for (const uid of targets) {
    const key = dedupe ? dedupe + '|' + uid : null;
    if (key && D.one('SELECT id FROM notifications WHERE dedupe_key=?', key)) continue;
    const n = { id: rid('NT'), user_id: uid, role: role || null, title, body: body || '', prio: prio || 'Normal', link: link || null, created: Date.now(), delivery: '[]', dedupe_key: key };
    D.insert('notifications', n); ids.push(n.id);
    sse.toUser(uid, { type: 'notification', id: n.id });
    recordDelivery(n.id, { channel: 'in-app', status: 'Available', detail: sse.online(uid) ? 'Delivered live (open session)' : 'Stored for next sign-in' });
    const devs = D.all("SELECT * FROM devices WHERE user_id=? AND revoked=0 AND push_sub IS NOT NULL", uid);
    if (!devs.length) recordDelivery(n.id, { channel: 'push', status: 'Not sent', detail: 'No device registered for push' });
    devs.forEach(dv => {
      const sub = D.J(dv.push_sub, null); if (!sub) return;
      setImmediate(() => push.send(sub, { title: n.title, body: n.body, prio: n.prio, id: n.id, link: n.link }, D.dataDir).then(r => {
        recordDelivery(n.id, { channel: 'push', device: dv.id, status: r.status, detail: r.detail });
        if (r.gone) D.run('UPDATE devices SET push_sub=NULL WHERE id=?', dv.id);
      }));
    });
    const smtp = process.env.SMTP_URL;
    const user = D.one('SELECT role FROM users WHERE id=?', uid);
    if (user && ROLES[user.role] && ROLES[user.role].nav.length && n.prio === 'High') recordDelivery(n.id, { channel: 'email', status: smtp ? 'Queued' : 'Not configured', detail: smtp ? 'Queued for SMTP relay' : 'Set SMTP_URL to enable email delivery' });
  }
  return ids;
}
module.exports = { notify, recordDelivery };

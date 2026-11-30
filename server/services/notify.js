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
/** userId for a person, or role to reach every active user holding that role. Payloads never contain deceased or family details. */
function notify({ userId, role, title, body, prio, link, dedupe }) {
  const targets = userId ? [userId] : D.all('SELECT id FROM users WHERE role=? AND active=1', role).map(u => u.id);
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

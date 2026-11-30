'use strict';
/* Server-Sent Events: real-time change signals to every signed-in ERP screen and mobile app.
   Messages carry only the entity type and id; clients re-read through permission-checked APIs. */
const clients = new Set();
function add(res, user) {
  const c = { res, userId: user.id, role: user.role, empId: user.employee_id };
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\n'); clients.add(c);
  const ka = setInterval(() => { try { res.write(': ka\n\n'); } catch (e) { } }, 25000);
  res.on('close', () => { clearInterval(ka); clients.delete(c); });
}
function send(c, msg) { try { c.res.write('data: ' + JSON.stringify(msg) + '\n\n'); } catch (e) { clients.delete(c); } }
/** Broadcast a change. Field staff only receive changes for records that concern them (empIds). */
function change(entity, id, empIds) {
  const msg = { type: 'change', entity, id, at: Date.now() };
  for (const c of clients) { if (c.empId && ['Driver', 'Funeral Assistant', 'Team Leader'].includes(c.role)) { if (empIds && empIds.includes(c.empId)) send(c, msg); } else send(c, msg); }
}
function toUser(userId, msg) { for (const c of clients) if (c.userId === userId) send(c, msg); }
const online = userId => [...clients].some(c => c.userId === userId);
module.exports = { add, change, toUser, online, count: () => clients.size };

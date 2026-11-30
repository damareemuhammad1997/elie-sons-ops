'use strict';
/* Command-line tools for the test installation.
   node server/cli.js reset            delete the test database and recreate it with the sample data
   node server/cli.js backup           consistent snapshot of the database into data/<env>/backups
   node server/cli.js restore <file>   replace the database with a backup (stop the server first)
   node server/cli.js verify-audit     check the integrity of the hash-chained audit trail */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const ENV = process.env.APP_ENV || 'development';
const dir = process.env.DATA_DIR || path.join(__dirname, '..', 'data', ENV);
const dbFile = () => fs.readdirSync(dir).find(f => /\.db$/.test(f) && !f.startsWith('backup'));
const [cmd, arg] = process.argv.slice(2);
const D = () => { const d = require('./db'); d.open(dir); return d; };
if (cmd === 'reset' || cmd === 'seed') {
  if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) if (/\.db(-wal|-shm)?$/.test(f)) fs.rmSync(path.join(dir, f));
  fs.mkdirSync(dir, { recursive: true }); const d = D(); require('./seed').seed({ env: ENV }); console.log('Test database recreated with sample data in ' + dir);
} else if (cmd === 'backup') {
  const d = D(); fs.mkdirSync(path.join(dir, 'backups'), { recursive: true });
  const f = path.join(dir, 'backups', 'fleet-' + new Date().toISOString().replace(/[:.]/g, '-') + '.db');
  d.db.exec("VACUUM INTO '" + f.replace(/'/g, "''") + "'");
  console.log('Backup: ' + f + '\nSHA-256: ' + crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'));
} else if (cmd === 'restore') {
  if (!arg || !fs.existsSync(arg)) { console.error('Usage: node server/cli.js restore <backup file>'); process.exit(1); }
  const cur = dbFile(); if (cur) { fs.renameSync(path.join(dir, cur), path.join(dir, cur + '.before-restore-' + Date.now())); ['-wal', '-shm'].forEach(x => fs.existsSync(path.join(dir, cur + x)) && fs.rmSync(path.join(dir, cur + x))); }
  fs.copyFileSync(arg, path.join(dir, cur || 'fleet.db'));
  const d = D(), v = d.verifyAuditChain(); console.log('Restored ' + arg + ' · audit trail ' + (v.ok ? 'intact (' + v.checked + ' entries)' : 'BROKEN at ' + v.brokenAt));
} else if (cmd === 'verify-audit') {
  const v = D().verifyAuditChain(); console.log(v.ok ? 'Audit trail intact: ' + v.checked + ' entries' : 'Audit trail BROKEN at entry ' + v.brokenAt); process.exit(v.ok ? 0 : 2);
} else { console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 7).join('\n')); }

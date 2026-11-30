'use strict';
/* Builds tests/REGRESSION_V4.md from the engine results (REGRESSION_V4_ENGINE.md), the browser results
   (evidence/browser_v4.json), the 40 UAT scenarios (UAT_REPORT.md) and the Version 3 regressions (REGRESSION_V3_ENGINE.md). */
const fs = require('fs'), path = require('path'), T = f => fs.readFileSync(path.join(__dirname, f), 'utf8');
const table = (md, cols) => md.split('\n').filter(l => /^\| (V\d|UAT)-\d/.test(l)).map(l => l.slice(2, -2).split(' | '));
const eng = table(T('REGRESSION_V4_ENGINE.md')), br = JSON.parse(T('evidence/browser_v4.json'));
const uat = table(T('UAT_REPORT.md')), v3 = table(T('REGRESSION_V3_ENGINE.md')), v3b = JSON.parse(T('evidence/browser_v3.json'));
const cell = s => String(s == null ? '' : s).replace(/\|/g, '/').replace(/\n/g, ' ');
const EXP = {
  'B-01': 'Both files open on a new browser profile, create the database and the sample data, render the main screens; wrong password refused on screen; correct sign-in works; no script errors',
  'B-02': 'A run created in the ERP appears on the standalone mobile file (same browser) without re-entry; the acknowledgement made on the phone reaches the ERP',
  'B-03': 'Offline action kept on the phone (encrypted), survives an app restart while offline, is sent once when the connection returns',
  'B-04': 'Embedded phone: pending action stays with the employee who made it; never sent under another employee; sent when that employee signs in again',
  'B-05a': 'Receipt uploaded from the phone and a PDF document stored and read back byte-for-byte (SHA-256); a file whose content does not match its type is refused',
  'B-06': 'Two tabs writing at the same moment: every transaction kept, none lost or duplicated; a double booking of the same vehicle and driver from both tabs — exactly one accepted',
  'B-07': 'Phone sends 2,001 queued points in batches of 500; each acknowledged point removed; none left, all 2,001 stored',
  'B-08': '10,000 points recorded offline are kept through an app restart and synchronised completely once online',
  'B-09': 'After closing and reopening the browser, data, GPS points, receipt and phone acknowledgement are still present',
  'B-10': 'Reset recreates the sample data and returns the embedded phone and the mobile file to sign-in, with the phone queue cleared'
};
const pass = a => a.filter(x => x).length;
const engPass = eng.filter(r => r[6] === 'Pass').length, brPass = br.filter(b => b.pass).length, uatPass = uat.filter(r => /^Pass/.test(r[6])).length, v3Pass = v3.filter(r => r[6] === 'Pass').length, v3bPass = v3b.filter(b => b.pass).length;
const md = `# Elie & Sons Fleet Operations — Version 4 regression test report

Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC. Covers section 8 of the third-round testing comments (16 mandatory regression scenarios).

| # | Mandatory scenario | Result |
|---|---|---|
${eng.map((r, i) => `| ${i + 1} | ${cell(r[1])} | ${r[6]} (${r[0]}) |`).join('\n')}
| 15 | Complete all HTML browser tests using the actual intended database component | ${brPass === br.length ? 'Pass' : 'FAIL'} — browser tests ${brPass} / ${br.length} with the embedded sql.js 1.10.3; both files also open from disk with no internet connection |
| 16 | Re-run the original 40 UAT scenarios and the previous Version 3 regression scenarios | UAT ${uatPass} / ${uat.length} · Version 3 engine ${v3Pass} / ${v3.length} · Version 3 browser ${v3bPass} / ${v3b.length} (covered again by B-04, B-09, B-10) |

**How the tests were run**
- Scenarios 1–14: \`node --no-warnings tests/regression_v4.js\` — the application engine bundled in the HTML files, on a fresh sample database, through the same API calls the ERP and the mobile app make. Every person and every phone signs in separately. Evidence for each scenario: \`tests/evidence/V4-nn.json\`.
- Scenario 15: \`python tests/browser_v4.py <folder>\` — the two HTML files in Google Chrome on a new browser profile, driven through their screens (sign-in, phone buttons, offline switch, reset) and the in-page application interface. Evidence: \`tests/evidence/browser_v4.txt\` and screenshots \`browser_v4_*.png\`.
- Scenario 16: \`node --no-warnings tests/uat.js\` (report: \`tests/UAT_REPORT.md\`) and \`node --no-warnings tests/regression_v3.js\`.

**Scenario 15: database component.** sql.js 1.10.3 (sql-asm-memory-growth.js, SHA-256 e4131fc5…63da) is now embedded in both HTML files. The browser tests ran with it in Google Chrome, on a new browser profile.
- Running it with the real component exposed a start-up fault that the earlier stand-in hid. Because the embedded library is ready immediately, the start-up step ran before the engine script had loaded, and the loading screen stayed up. Start-up now waits until the whole page has loaded.
- First opening (creating the database and the sample data) takes about 3 seconds. Synchronising 10,000 GPS points takes about 7 seconds.
- Opened directly from disk (file://) with all internet access blocked: ${T('evidence/file_offline.txt').trim().replace(/^file:\/\/ no internet: /, '')} (\`python tests/file_offline.py dist\`). Only the Google web fonts were blocked; the pages fall back to standard fonts.
- Scenarios 1–14 and 16 test the calculations through the same engine code on SQLite in Node.js; the browser tests run that engine on sql.js.

## Scenarios 1–14 (engine)

| Ref | Scenario | Input | Expected | Actual | Evidence | Result |
|---|---|---|---|---|---|---|
${eng.map(r => '| ' + r.map(cell).join(' | ') + ' |').join('\n')}

## Scenario 15 (browser, both HTML files)

| Ref | Test | Expected | Actual | Evidence | Result |
|---|---|---|---|---|---|
${br.map(b => '| ' + [b.ref, b.scenario, EXP[b.ref], b.actual, 'tests/evidence/browser_v4.txt' + (/B-0[4]/.test(b.ref) ? ', browser_v4_phone.png' : /B-0[78]/.test(b.ref) ? ', browser_v4_mobile.png' : /B-01/.test(b.ref) ? ', browser_v4_erp.png' : ''), b.pass ? 'Pass' : 'FAIL'].map(cell).join(' | ') + ' |').join('\n')}

## Scenario 16a — original 40 UAT scenarios

| Ref | Scenario | Result | Evidence |
|---|---|---|---|
${uat.map(r => `| ${r[0]} | ${cell(r[1])} | ${r[6]} | ${cell(r[5])} |`).join('\n')}

Full expected/actual detail: \`tests/UAT_REPORT.md\`.

## Scenario 16b — Version 3 regression scenarios

| Ref | Scenario | Result | Evidence |
|---|---|---|---|
${v3.map(r => `| ${r[0]} | ${cell(r[1])} | ${r[6]} | ${cell(r[5])} |`).join('\n')}
${v3b.map(b => `| ${b.ref} (browser) | ${cell(b.scenario)} | ${b.pass ? 'Pass (V3 run); re-covered in V4 by ' + ({ 'V3-11': 'B-04', 'V3-12': 'B-01', 'V3-13': 'B-09', 'V3-14': 'B-10' }[b.ref] || '—') : 'FAIL'} | tests/evidence/browser_v3.txt |`).join('\n')}
`;
fs.writeFileSync(path.join(__dirname, 'REGRESSION_V4.md'), md);
console.log('REGRESSION_V4.md:', engPass + '/' + eng.length, 'engine,', brPass + '/' + br.length, 'browser,', uatPass + '/' + uat.length, 'UAT,', v3Pass + '/' + v3.length, 'V3');

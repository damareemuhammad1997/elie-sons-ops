'use strict';
/* Combines tests/REGRESSION_V3_ENGINE.md and tests/evidence/browser_v3.json into tests/REGRESSION_V3.md. */
const fs = require('fs'), path = require('path');
const eng = fs.readFileSync(path.join(__dirname, 'REGRESSION_V3_ENGINE.md'), 'utf8').trim().split('\n').slice(2).map(l => l.split(' | ').map(x => x.replace(/^\| ?| ?\|$/g, '')));
const br = JSON.parse(fs.readFileSync(path.join(__dirname, 'evidence', 'browser_v3.json'), 'utf8'));
const EXP = {
  'V3-11': 'The phone warns at sign-out; Ravi\'s pending action stays on the phone under his name; it is never sent under Fabrice\'s sign-in; it is sent when Ravi signs in again',
  'V3-12': 'Both files open, prepare the sample data, sign in, render the main screens; wrong password refused; no script errors',
  'V3-13': 'After closing and reopening the browser the data is still there without re-preparing the sample data',
  'V3-14': 'Reset recreates the sample data and returns both the embedded phone and the mobile file to the sign-in screen'
};
const rows = eng.map(c => ({ ref: c[0], scenario: c[1], expected: c[3], actual: c[4], evidence: c[5], result: c[6] }));
br.forEach(b => { const i = rows.findIndex(r => r.ref === b.ref); const row = { ref: b.ref, scenario: b.scenario + (i >= 0 ? ' (phone side, in the browser)' : ''), expected: EXP[b.ref], actual: b.actual, evidence: 'tests/evidence/browser_v3.txt, browser_v3_phone.png', result: b.pass ? 'Pass' : 'FAIL' }; if (i >= 0) rows.splice(i + 1, 0, row); else rows.push(row); });
rows.sort((a, b) => a.ref.localeCompare(b.ref));
const pass = rows.filter(r => r.result === 'Pass').length, cell = s => String(s == null ? '' : s).replace(/\|/g, '/').replace(/\n/g, ' ');
const md = `# Elie & Sons Fleet Operations — Version 3 regression test report

Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC. Covers section 13 of the second-round testing comments (15 mandatory regression scenarios).

**Result: ${pass} / ${rows.length} checks passed.**

- Scenarios 1–11 and 15 run the application engine bundled in the HTML files, on a fresh sample database, through the same API calls the ERP and the mobile app make (\`node --no-warnings tests/regression_v3.js\`). Each person and each phone signs in separately. Operations are simulated with original event times in the recent past, as a phone sending its records would.
- Scenarios 11 (phone side), 12, 13 and 14 run the two HTML files in Chrome (\`python tests/browser_v3.py <folder>\`).
- **Limitation, scenarios 12–14:** my test environment has no internet access, so it could not download the sql.js database component. These browser tests used a stand-in that passes every database call to SQLite. The application code, the storage in the browser, the reset and the sharing between pages are the real ones. Only the database component itself was substituted. This has to be confirmed with the real component on your PC — see the delivery note.

| Ref | Scenario | Expected result | Actual result | Evidence | Result |
|---|---|---|---|---|---|
${rows.map(r => '| ' + [r.ref, r.scenario, r.expected, r.actual, r.evidence, r.result].map(cell).join(' | ') + ' |').join('\n')}

The 40 scenarios of the first-round UAT were re-run after these corrections: see \`tests/UAT_REPORT.md\`.
`;
fs.writeFileSync(path.join(__dirname, 'REGRESSION_V3.md'), md);
console.log('REGRESSION_V3.md: ' + pass + '/' + rows.length);

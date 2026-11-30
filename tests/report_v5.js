'use strict';
/* Builds tests/REGRESSION_V5.md (concise) from REGRESSION_V5_ENGINE.md, evidence/browser_v5.json, evidence/browser_v4.json,
   evidence/file_offline.txt, REGRESSION_V4_ENGINE.md, UAT_REPORT.md and REGRESSION_V3_ENGINE.md. */
const fs = require('fs'), path = require('path'), T = f => fs.readFileSync(path.join(__dirname, f), 'utf8');
const table = md => md.split('\n').filter(l => /^\| (V\d|UAT)-\d/.test(l)).map(l => l.slice(2, -2).split(' | '));
const cell = s => String(s == null ? '' : s).replace(/\|/g, '/').replace(/\n/g, ' ');
const v5 = table(T('REGRESSION_V5_ENGINE.md')), v4 = table(T('REGRESSION_V4_ENGINE.md')), uat = table(T('UAT_REPORT.md')), v3 = table(T('REGRESSION_V3_ENGINE.md'));
const b5 = JSON.parse(T('evidence/browser_v5.json')), b4 = JSON.parse(T('evidence/browser_v4.json')), off = T('evidence/file_offline.txt').trim();
const ok = a => a.every(x => x), P = (n, t) => n + ' / ' + t;
const v5p = v5.filter(r => r[6] === 'Pass').length, v4p = v4.filter(r => r[6] === 'Pass').length, up = uat.filter(r => /^Pass/.test(r[6])).length, v3p = v3.filter(r => r[6] === 'Pass').length, b4p = b4.filter(b => b.pass).length, b5c = Object.values(b5.checks);
const all = v5p === v5.length && v4p === v4.length && up === uat.length && v3p === v3.length && b4p === b4.length && ok(b5c);
const md = `# Elie & Sons Fleet Operations — Version 5 regression report

Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC · covers section 6 of the fourth-round testing comments. **Overall: ${all ? 'all checks passed' : 'FAILURES — see below'}.**

| # | Scenario | Result | Ref |
|---|---|---|---|
${v5.map((r, i) => `| ${i + 1} | ${cell(r[1])} | ${r[6]} | ${r[0]} |`).join('\n')}
| 10 | Regression of all previous financial, operational and browser scenarios | ${all ? 'Pass' : 'FAIL'} — Version 4: ${P(v4p, v4.length)} · original UAT: ${P(up, uat.length)} · Version 3: ${P(v3p, v3.length)} · browser tests on the embedded sql.js: ${P(b4p, b4.length)} · Version 5 checks inside the HTML file: ${P(b5c.filter(x => x).length, b5c.length)} | see below |

**How it was tested.** Scenarios 1–9 were run with \`node --no-warnings tests/regression_v5.js\`. This runs the application engine contained in the HTML files on a fresh sample database, through the same calls the ERP and the mobile app make; evidence is in \`tests/evidence/V5-nn.json\`. The key Version 5 corrections were also checked inside the ERP HTML file itself, with the embedded sql.js, opened from disk with internet access blocked (\`python tests/browser_v5.py dist\`). The full browser suite (\`tests/browser_v4.py\`) was repeated on the final files. File opened from disk with no internet: ${off.replace(/^file:\/\/ no internet: /, '')}.

## Scenarios 1–9: expected and actual

| Ref | Scenario | Expected | Actual | Result |
|---|---|---|---|---|
${v5.map(r => '| ' + [r[0], r[1], r[3], r[4], r[6]].map(cell).join(' | ') + ' |').join('\n')}

## Version 5 checks inside the ERP HTML file (embedded sql.js, no internet)

| Check | Result |
|---|---|
${Object.entries(b5.checks).map(([k, v]) => `| ${k} | ${v ? 'Pass' : 'FAIL'} |`).join('\n')}

Details: \`tests/evidence/browser_v5.txt\`.

## Scenario 10: previous scenarios re-run on Version 5

| Suite | Result | Report |
|---|---|---|
| Version 4 engine scenarios (allocation, closing, reporting, GPS, financing) | ${P(v4p, v4.length)} | tests/REGRESSION_V4_ENGINE.md |
| Original UAT scenarios | ${P(up, uat.length)} (5 also need a field test on real phones or the client infrastructure, as before) | tests/UAT_REPORT.md |
| Version 3 scenarios | ${P(v3p, v3.length)} | tests/REGRESSION_V3_ENGINE.md |
| Browser tests, both HTML files, embedded sql.js | ${P(b4p, b4.length)} | tests/evidence/browser_v4.txt |

${b4.map(b => `- ${b.ref} ${b.scenario}: ${b.pass ? 'Pass' : 'FAIL'}`).join('\n')}
`;
fs.writeFileSync(path.join(__dirname, 'REGRESSION_V5.md'), md);
console.log('REGRESSION_V5.md', all ? 'all pass' : 'FAILURES');

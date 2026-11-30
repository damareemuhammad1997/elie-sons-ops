'use strict';
/* Builds tests/REGRESSION_V6.md (concise) from REGRESSION_V6_ENGINE.md, evidence/browser_v6.json, REGRESSION_V5_ENGINE.md, evidence/browser_v5.json, evidence/browser_v4.json,
   evidence/file_offline.txt, REGRESSION_V4_ENGINE.md, UAT_REPORT.md and REGRESSION_V3_ENGINE.md. */
const fs = require('fs'), path = require('path'), T = f => fs.readFileSync(path.join(__dirname, f), 'utf8');
const table = md => md.split('\n').filter(l => /^\| (V\d|UAT)-\d/.test(l)).map(l => l.slice(2, -2).split(' | '));
const cell = s => String(s == null ? '' : s).replace(/\|/g, '/').replace(/\n/g, ' ');
const v6 = table(T('REGRESSION_V6_ENGINE.md')), b6 = JSON.parse(T('evidence/browser_v6.json')), v5 = table(T('REGRESSION_V5_ENGINE.md')), v4 = table(T('REGRESSION_V4_ENGINE.md')), uat = table(T('UAT_REPORT.md')), v3 = table(T('REGRESSION_V3_ENGINE.md'));
const b5 = JSON.parse(T('evidence/browser_v5.json')), b4 = JSON.parse(T('evidence/browser_v4.json')), off = T('evidence/file_offline.txt').trim();
const ok = a => a.every(x => x), P = (n, t) => n + ' / ' + t;
const v6p = v6.filter(r => r[6] === 'Pass').length, b6c = Object.values(b6.checks), v5p = v5.filter(r => r[6] === 'Pass').length, v4p = v4.filter(r => r[6] === 'Pass').length, up = uat.filter(r => /^Pass/.test(r[6])).length, v3p = v3.filter(r => r[6] === 'Pass').length, b4p = b4.filter(b => b.pass).length, b5c = Object.values(b5.checks);
const all = v6p === v6.length && ok(b6c) && v5p === v5.length && v4p === v4.length && up === uat.length && v3p === v3.length && b4p === b4.length && ok(b5c);
const md = `# Elie & Sons Fleet Operations — Version 6 regression report

Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC · covers section 3 of the fifth-round testing comments. **Overall: ${all ? 'all checks passed' : 'FAILURES — see below'}.**

| # | Scenario | Result | Ref |
|---|---|---|---|
${v6.map((r, i) => `| ${i + 1} | ${cell(r[1])} | ${r[6]} | ${r[0]} |`).join('\n')}
| 8 | Regression of all previous operational, financial and browser scenarios | ${all ? 'Pass' : 'FAIL'} — Version 5: ${P(v5p, v5.length)} · Version 4: ${P(v4p, v4.length)} · original UAT: ${P(up, uat.length)} · Version 3: ${P(v3p, v3.length)} · browser tests: ${P(b4p, b4.length)} · checks inside the HTML file: Version 6 ${P(b6c.filter(x => x).length, b6c.length)}, Version 5 ${P(b5c.filter(x => x).length, b5c.length)} | see below |

**How it was tested.**
- Scenarios 1–7 were run with \`node --no-warnings tests/regression_v6.js\`: the application engine contained in the HTML files, on a fresh sample database, through the same calls the ERP makes. Evidence is in \`tests/evidence/V6-nn.json\`.
- The two corrected defects and the related screens were also checked inside the ERP HTML file itself, with the embedded sql.js, opened from disk with internet access blocked (\`python tests/browser_v6.py dist\`; screenshots \`browser_v6_*.png\`). File opened from disk with no internet: ${off.replace(/^file:\/\/ no internet: /, '')}.

**Two earlier tests updated to the Version 6 rules** (they encoded the behaviour these comments asked to change):
- **V4-14:** a loan whose two future instalments were overpaid in advance now stays **Active (fully prepaid)** until its final due date, instead of Settled. The Rs 300 credit and the zero quotation are unchanged.
- **V3-09:** a payment dated 2027 is now **refused**. Historical positions are tested with a payment made today viewed as at a date one month earlier.

## Scenarios 1–7: expected and actual

| Ref | Scenario | Expected | Actual | Result |
|---|---|---|---|---|
${v6.map(r => '| ' + [r[0], r[1], r[3], r[4], r[6]].map(cell).join(' | ') + ' |').join('\n')}

## Checks inside the ERP HTML file (embedded sql.js, no internet)

| Check | Result |
|---|---|
${Object.entries(b6.checks).map(([k, v]) => `| ${k} | ${v ? 'Pass' : 'FAIL'} |`).join('\n')}
${Object.entries(b5.checks).map(([k, v]) => `| Version 5: ${k} | ${v ? 'Pass' : 'FAIL'} |`).join('\n')}

## Scenario 8: previous scenarios re-run on Version 6

| Suite | Result | Report |
|---|---|---|
| Version 5 scenarios (settlement, excess principal, allocation rounding, GPS validation) | ${P(v5p, v5.length)} | tests/REGRESSION_V5_ENGINE.md |
| Version 4 scenarios (allocation, closing, reporting, GPS, financing) | ${P(v4p, v4.length)} | tests/REGRESSION_V4_ENGINE.md |
| Original UAT scenarios | ${P(up, uat.length)} (5 also need a field test on real phones or the client infrastructure, as before) | tests/UAT_REPORT.md |
| Version 3 scenarios | ${P(v3p, v3.length)} | tests/REGRESSION_V3_ENGINE.md |
| Browser tests, both HTML files, embedded sql.js | ${P(b4p, b4.length)} | tests/evidence/browser_v4.txt |
`;
fs.writeFileSync(path.join(__dirname, 'REGRESSION_V6.md'), md);
console.log('REGRESSION_V6.md', all ? 'all pass' : 'FAILURES');

'use strict';
/* Builds tests/REGRESSION_V7.md (concise) from REGRESSION_V7_ENGINE.md, evidence/browser_v7.json, REGRESSION_V6_ENGINE.md, evidence/browser_v6.json, REGRESSION_V5_ENGINE.md, evidence/browser_v5.json, evidence/browser_v4.json,
   evidence/file_offline.txt, REGRESSION_V4_ENGINE.md, UAT_REPORT.md and REGRESSION_V3_ENGINE.md. */
const fs = require('fs'), path = require('path'), T = f => fs.readFileSync(path.join(__dirname, f), 'utf8');
const table = md => md.split('\n').filter(l => /^\| (V\d|UAT)-\d/.test(l)).map(l => l.slice(2, -2).split(' | '));
const cell = s => String(s == null ? '' : s).replace(/\|/g, '/').replace(/\n/g, ' ');
const v7 = table(T('REGRESSION_V7_ENGINE.md')), b7 = JSON.parse(T('evidence/browser_v7.json')), v6 = table(T('REGRESSION_V6_ENGINE.md')), b6 = JSON.parse(T('evidence/browser_v6.json')), v5 = table(T('REGRESSION_V5_ENGINE.md')), v4 = table(T('REGRESSION_V4_ENGINE.md')), uat = table(T('UAT_REPORT.md')), v3 = table(T('REGRESSION_V3_ENGINE.md'));
const b5 = JSON.parse(T('evidence/browser_v5.json')), b4 = JSON.parse(T('evidence/browser_v4.json')), off = T('evidence/file_offline.txt').trim();
const ok = a => a.every(x => x), P = (n, t) => n + ' / ' + t;
const v7p = v7.filter(r => r[6] === 'Pass').length, b7c = Object.values(b7.checks), v6p = v6.filter(r => r[6] === 'Pass').length, b6c = Object.values(b6.checks), v5p = v5.filter(r => r[6] === 'Pass').length, v4p = v4.filter(r => r[6] === 'Pass').length, up = uat.filter(r => /^Pass/.test(r[6])).length, v3p = v3.filter(r => r[6] === 'Pass').length, b4p = b4.filter(b => b.pass).length, b5c = Object.values(b5.checks);
const all = v7p === v7.length && ok(b7c) && v6p === v6.length && ok(b6c) && v5p === v5.length && v4p === v4.length && up === uat.length && v3p === v3.length && b4p === b4.length && ok(b5c);
const md = `# Elie & Sons Fleet Operations — Version 7 regression report

Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC · covers section 2 of the sixth-round testing comments (financing reporting). **Overall: ${all ? 'all checks passed' : 'FAILURES — see below'}.**

| # | Scenario | Result | Ref |
|---|---|---|---|
${v7.map((r, i) => `| ${i + 1} | ${cell(r[1])} | ${r[6]} | ${r[0]} |`).join('\n')}
| 6 | All previous regression scenarios continue to pass | ${all ? 'Pass' : 'FAIL'} — Version 6: ${P(v6p, v6.length)} · Version 5: ${P(v5p, v5.length)} · Version 4: ${P(v4p, v4.length)} · original UAT: ${P(up, uat.length)} · Version 3: ${P(v3p, v3.length)} · browser tests: ${P(b4p, b4.length)} · checks inside the HTML file: Version 7 ${P(b7c.filter(x => x).length, b7c.length)}, Version 6 ${P(b6c.filter(x => x).length, b6c.length)}, Version 5 ${P(b5c.filter(x => x).length, b5c.length)} | see below |

**How it was tested.**
- Scenarios 1–5 were run with \`node --no-warnings tests/regression_v7.js\`: the engine contained in the HTML files, on a fresh sample database, through the same report calls the ERP makes. Evidence is in \`tests/evidence/V7-nn.json\`.
- Your exact sixth-round case was also run inside the ERP HTML file itself, with the embedded sql.js, opened from disk with internet access blocked (\`python tests/browser_v7.py dist\`; screenshot \`browser_v7_financing_report.png\`). The four reports checked were leasing and financing commitments, monthly reconciliation, fleet expenditure and fleet replacement. File opened from disk with no internet: ${off.replace(/^file:\/\/ no internet: /, '')}.

## Scenarios 1–5: expected and actual

| Ref | Scenario | Expected | Actual | Result |
|---|---|---|---|---|
${v7.map(r => '| ' + [r[0], r[1], r[3], r[4], r[6]].map(cell).join(' | ') + ' |').join('\n')}

## Checks inside the ERP HTML file (embedded sql.js, no internet)

| Check | Result |
|---|---|
${Object.entries(b7.checks).map(([k, v]) => `| ${k} | ${v ? 'Pass' : 'FAIL'} |`).join('\n')}
${Object.entries(b6.checks).map(([k, v]) => `| Version 6: ${k} | ${v ? 'Pass' : 'FAIL'} |`).join('\n')}
${Object.entries(b5.checks).map(([k, v]) => `| Version 5: ${k} | ${v ? 'Pass' : 'FAIL'} |`).join('\n')}

## Scenario 6: previous scenarios re-run on Version 7

| Suite | Result | Report |
|---|---|---|
| Version 6 scenarios (termination fee, future-dated payments, master status) | ${P(v6p, v6.length)} | tests/REGRESSION_V6_ENGINE.md |
| Version 5 scenarios (settlement, excess principal, allocation rounding, GPS validation) | ${P(v5p, v5.length)} | tests/REGRESSION_V5_ENGINE.md |
| Version 4 scenarios (allocation, closing, reporting, GPS, financing) | ${P(v4p, v4.length)} | tests/REGRESSION_V4_ENGINE.md |
| Original UAT scenarios | ${P(up, uat.length)} (5 also need a field test on real phones or the client infrastructure, as before) | tests/UAT_REPORT.md |
| Version 3 scenarios | ${P(v3p, v3.length)} | tests/REGRESSION_V3_ENGINE.md |
| Browser tests, both HTML files, embedded sql.js | ${P(b4p, b4.length)} | tests/evidence/browser_v4.txt |
`;
fs.writeFileSync(path.join(__dirname, 'REGRESSION_V7.md'), md);
console.log('REGRESSION_V7.md', all ? 'all pass' : 'FAILURES');

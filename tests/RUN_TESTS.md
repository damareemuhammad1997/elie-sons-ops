# Retained regression and acceptance tests

Every test from Versions 3 to 7.2 is kept here for production acceptance testing. They all run against a fresh sample database, or against the two HTML files in `dist/` with the embedded sql.js, so they do not touch real data.

## One command

Run this from the package folder (the folder that contains `dist`, `server` and `tests`):

```
python tests/run_all.py
```

It runs all 13 suites and ends with `ALL PASSED — 13/13 suites`, or with the names of the suites that failed and their output. It takes about 10 minutes.

- `--engine-only` or `--browser-only` runs half of them.
- `--chrome "C:\Program Files\Google\Chrome\Application\chrome.exe"` uses your installed Chrome for the main browser suite.

## What you need on the computer (once)

1. **Node.js 22.13 or later** (https://nodejs.org) for the engine suites.
2. **Python 3.10 or later** (https://python.org). On Windows, tick "Add python.exe to PATH" during installation.
3. **Playwright**, which drives the browser in the browser suites:
   ```
   python -m pip install playwright
   python -m playwright install chromium
   ```

## The suites

| Suite | File | What it covers |
|---|---|---|
| Original UAT (40) | `uat.js` | The 40 original user acceptance scenarios → `UAT_REPORT.md` |
| Version 3 (12) | `regression_v3.js` | Status controls, shared expenses, labour, overruns, delays, historical financing → `REGRESSION_V3_ENGINE.md` |
| Version 4 (14) | `regression_v4.js` | Allocation validation, month-end closing, branch/entity reporting, GPS batches, financing balances → `REGRESSION_V4_ENGINE.md` |
| Version 5 (9) | `regression_v5.js` | Lease settlement, excess principal, payment reconciliation, allocation rounding, GPS validation → `REGRESSION_V5_ENGINE.md` |
| Version 6 (7) | `regression_v6.js` | Termination fee, advance payments, waivers, future-dated payments, master status → `REGRESSION_V6_ENGINE.md` |
| Version 7 (5) | `regression_v7.js` | Financing reporting: cash vs cost, commitments, prepayments, arrears, cut-off → `REGRESSION_V7_ENGINE.md` |
| Browser suite (10) | `browser_v4.py` | Both HTML files: first opening, sign-in, ERP ↔ phone sync, offline queue, shared phone, documents, two tabs, 2,001 and 10,000 GPS points, persistence, reset |
| Version 5, 6, 7 and 7.1 checks | `browser_v5.py`, `browser_v6.py`, `browser_v7.py`, `browser_v7_1.py` | The corrections of each round, checked inside the ERP HTML file opened from disk with the internet blocked |
| Version 7.2 check | `browser_v7_2.py` | The complete funeral creation wizard while Fleet Connect is signed in on the embedded phone, with the panel open and closed; the phone's sign-in screen layout |
| No internet | `file_offline.py` | Both files open from disk with every internet request blocked |

Evidence for each check (JSON, text and screenshots) is written to `tests/evidence/`.

## Running one suite on its own

```
node --no-warnings tests/regression_v7.js
python tests/browser_v7.py dist
```

`browser_v4.py` needs the two files served from one web address, so that both pages share browser storage:

```
python -m http.server 8095 --directory dist
python tests/browser_v4.py http://localhost:8095/
```

Run these two commands in separate windows. `run_all.py` does this for you.

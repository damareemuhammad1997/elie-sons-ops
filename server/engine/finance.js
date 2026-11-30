'use strict';
/* Financing & leases: contractual due dates (day-of-month clamped to month end, or end-of-month convention),
   any payment frequency, interest/principal split, balloon, irregular extra-principal payments, actual payment matching,
   outstanding instalments and early-settlement quotation. Cash flows and accounting cost are kept separate. */
const D = require('../db');
const { addMonths } = require('./fleet');
const { at, ymd, DAY, round2 } = require('../util');

/* Payment reconciliation, as at a reporting date (only payments made on or before it count). The same rules apply to
   bank loans, hire purchase, finance and operating leases and rentals, each according to its contractual terms.
   Four situations are kept apart:
   1. Advance payment of rentals / instalments (Instalment payments, or Extra principal on a lease or rental): applied to
      the contractual instalments in order. It does NOT end the agreement: when everything is paid ahead, the agreement
      is "fully prepaid" and stays active until its final contractual due date, when it completes.
   2. Early settlement: a Settlement payment that covers the settlement quotation on its date — outstanding and overdue
      rentals (leases) or outstanding principal, accrued and overdue interest (loans), plus the contractual early-termination
      / early-settlement fee and any termination charges outstanding, less unapplied credit. A Settlement payment below the
      quotation settles nothing: leases and rentals apply it to the rentals; loans to overdue instalments first, then principal.
   3. Loan prepayment: Extra principal reduces a loan's principal (later instalments recalculated). The contractual
      early-settlement fee (% of principal repaid ahead of schedule) is a termination charge; a loan repaid early is closed
      only when those charges are paid (from cash above what is due, or a settlement payment) or waived.
   4. Authorised waiver / negotiated termination (Waiver): never automatic; Finance Manager or Super Administrator with a
      documented reason. A waiver covering the whole settlement quotation terminates the agreement (the termination
      charges are shown as waived); a smaller waiver covers the oldest unpaid instalments. Waivers are not cash.
   Any cash above what is due is an unapplied credit to refund or reconcile, never lost.
   reconciliation: cash paid = principal (rentals) + interest + charges + unapplied credit; waivers shown separately. */
const isLease = a => /lease|rental/i.test(a.type);
function schedule(a, asOf, skip, asKind) {
  asOf = asOf || ymd(Date.now()); skip = skip || []; asKind = Object.assign({}, asKind || {});
  const lease = isLease(a), kindOf = p => asKind[p.id] || p.kind;
  const all = D.all('SELECT * FROM finance_payments WHERE agreement_id=? AND date<=? ORDER BY date, rowid', a.id, asOf).filter(p => !skip.includes(p.id));
  for (const st of all.filter(p => kindOf(p) === 'Settlement' || kindOf(p) === 'Waiver')) {
    const later = all.slice(all.indexOf(st)), before = skip.concat(later.map(p => p.id));
    const q = settlementQuote(a, st.date, before, asKind), waiver = kindOf(st) === 'Waiver';
    if (waiver ? (!q.settled && st.amount >= q.total - 0.005) : (q.settled || st.amount >= q.total - 0.005)) return closed(a, asOf, st, later, before, q, asKind, waiver);
    if (!waiver) { asKind[st.id] = lease ? 'Instalment' : 'Split'; asKind['short:' + st.id] = 1; if (!lease) asKind['arrears:' + st.id] = round2(Math.min(st.amount, q.arrears || 0)); }
  }
  return core(a, asOf, skip, asKind);
}
/** Agreement ended early by a settlement payment covering the quotation, or by an authorised waiver of the whole quotation. */
function closed(a, asOf, st, later, before, q, asKind, waiver) {
  const lease = isLease(a), kindOf = p => asKind[p.id] || p.kind, prior = core(a, st.date, before, asKind), gross = q.settled ? 0 : q.gross;
  const rows = prior.rows.map(r => r.settled || r.status === 'Paid' || r.status === 'Waived' ? r : Object.assign({}, r, { settled: true, status: waiver ? 'Terminated (waiver)' : r.due <= st.date ? 'Settled (in settlement)' : 'Settled early' }));
  const laterCash = later.slice(1).filter(p => kindOf(p) !== 'Waiver').reduce((t, p) => t + p.amount, 0), rc = Object.assign({}, prior.reconciliation);
  const charges = round2((q.fee || 0) + (q.chargesOutstanding || 0)); let credit;
  if (!waiver) {   // cash settlement: rentals / principal, interest and charges recognised, excess is credit
    credit = round2(prior.unappliedCredit + st.amount - gross + laterCash); rc.cashPaid = round2(rc.cashPaid + st.amount + laterCash);
    if (!q.settled) { rc.principal = round2(rc.principal + (lease ? q.remainingRentals + q.arrears : q.principal)); rc.interest = round2(rc.interest + (lease ? 0 : q.accruedInterest)); rc.charges = round2(rc.charges + charges); }
  } else {         // waiver: unapplied credit is used first, the waiver covers the rest of the quotation (charges first)
    const used = round2(Math.min(prior.unappliedCredit, gross)), waived = round2(gross - used);
    credit = round2(prior.unappliedCredit - used + laterCash); rc.cashPaid = round2(rc.cashPaid + laterCash); rc.principal = round2(rc.principal + used);
    rc.waivedCharges = round2((rc.waivedCharges || 0) + Math.min(waived, charges)); rc.waived = round2((rc.waived || 0) + waived);
  }
  rc.unappliedCredit = credit; rc.difference = round2(rc.cashPaid - rc.principal - rc.interest - rc.charges - rc.unappliedCredit);
  const closing = q.settled ? prior.closing : { date: st.date, by: waiver ? 'waiver' : 'settlement', fee: q.fee || 0, accruedSinceLastDue: q.accruedSinceLastDue || 0, waivedCharges: waiver ? round2(Math.min(round2(gross - Math.min(prior.unappliedCredit, gross)), charges)) : 0, waivedOther: waiver ? round2(Math.max(0, round2(gross - Math.min(prior.unappliedCredit, gross)) - charges)) : 0 };
  return { asOf, closing, chargeEvents: prior.chargeEvents, rows, contractualOutstanding: 0, appliedToOpenInstalments: 0, unappliedCredit: credit, netOutstanding: 0, overpaid: credit, outstandingPrincipal: 0, chargesOutstanding: 0, settled: true, prepaid: false,
    settledOn: prior.settled ? prior.settledOn : st.date, closedBy: q.settled ? prior.closedBy : waiver ? 'Authorised waiver / negotiated termination' : 'Early settlement', settlementPaid: waiver ? 0 : st.amount, settlementQuoted: q.total,
    outstandingInstalments: 0, outstandingAmount: 0, overdue: [], end: rows.length ? rows[rows.length - 1].due : null, unappliedPayments: credit, waived: rc.waived || 0, reconciliation: rc, insufficientSettlements: prior.insufficientSettlements };
}
function core(a, asOf, skip, asKind) {
  asKind = asKind || {}; const kindOf = p => asKind[p.id] || p.kind;
  const pays = [];   // a short loan settlement is split: arrears part as an instalment payment, the rest as extra principal
  D.all('SELECT * FROM finance_payments WHERE agreement_id=? AND date<=? ORDER BY date, rowid', a.id, asOf).filter(p => !(skip || []).includes(p.id)).forEach(p => {
    if (kindOf(p) !== 'Split') return pays.push(p); const arr = asKind['arrears:' + p.id] || 0;
    if (arr > 0) pays.push(Object.assign({}, p, { id: p.id + ':a', amount: arr, kind: 'Instalment' })); if (p.amount - arr > 0.005) pays.push(Object.assign({}, p, { id: p.id + ':p', amount: round2(p.amount - arr), kind: 'Extra principal' }));
  });
  const periodic = a.rate / 100 * a.freq_months / 12, lease = isLease(a);
  const reducing = lease ? [] : pays.filter(p => kindOf(p) === 'Extra principal'), waivers = pays.filter(p => kindOf(p) === 'Waiver');
  const regular = pays.filter(p => !reducing.includes(p) && !waivers.includes(p) && kindOf(p) !== 'Settlement');
  let bal = a.principal, rows = [], prevDate = a.start_date, settledOn = null, reduced = 0, excess = 0;
  const used = new Set(), chargeEvents = [], reduce = p => { used.add(p); const applied = round2(Math.min(p.amount, Math.max(0, bal))); bal = round2(bal - applied); reduced = round2(reduced + applied); excess = round2(excess + p.amount - applied); if (bal <= 0.005) settledOn = settledOn || p.date; const ch = round2(applied * (a.early_fee_pct || 0) / 100); if (ch > 0) chargeEvents.push({ date: p.date, amount: ch, reason: 'Early-settlement fee on principal repaid ahead of schedule' }); };
  for (let i = 0; i < a.n; i++) {
    const due = addMonths(a.first_due, i * a.freq_months, a.day_of_month, a.eom);
    let extra = 0; reducing.filter(p => !used.has(p) && (i === 0 || p.date > prevDate) && p.date <= due).forEach(p => { extra += p.amount; reduce(p); });   // first period includes payments made before the start date
    if (!lease && a.principal > 0 && bal <= 0.005) { rows.push({ n: i + 1, due, payment: 0, interest: 0, principal: 0, balance: 0, status: 'Settled early', settled: true }); prevDate = due; continue; }
    let interest = lease ? 0 : round2(bal * periodic), pay = a.instalment, principal = lease ? 0 : round2(pay - interest);
    const last = i === a.n - 1;
    if (!lease) {
      if (principal >= bal || last && !a.balloon) { principal = round2(bal); pay = round2(principal + interest); }
      bal = round2(bal - principal);
      if (last && a.balloon && bal > 0) { rows.push({ n: i + 1, due, payment: pay, interest, principal, balance: bal }); rows.push({ n: i + 1, due, payment: round2(bal), interest: 0, principal: round2(bal), balance: 0, balloon: true }); bal = 0; prevDate = due; continue; }
    }
    rows.push({ n: i + 1, due, payment: round2(pay), interest, principal, balance: lease ? 0 : round2(bal), extraBefore: extra || undefined });
    prevDate = due; if (!lease && bal <= 0.005) break;
  }
  // principal payments after the final due date: the schedule has amortised everything by then, so they go to unpaid instalments
  const lateReductions = reducing.filter(p => !used.has(p));
  let pool = round2(regular.concat(lateReductions).reduce((t, p) => t + p.amount, 0)), wpool = round2(waivers.reduce((t, p) => t + p.amount, 0));
  rows.forEach(r => {
    if (r.settled) return;
    const apply = round2(Math.min(pool, r.payment)); r.paid = apply; pool = round2(pool - apply);
    const w = round2(Math.min(wpool, r.payment - apply)); if (w > 0) { r.waived = w; wpool = round2(wpool - w); }
    const cov = round2(apply + (w || 0));
    r.status = cov >= r.payment - 0.005 ? (w > 0 ? 'Waived' : r.due > asOf ? 'Paid in advance' : 'Paid') : cov > 0 ? (r.due <= asOf ? 'Partially paid' : 'Part-paid in advance') : (r.due <= asOf ? 'Overdue' : 'Scheduled');
  });
  const covered = r => r.settled || r.status === 'Paid' || r.status === 'Paid in advance' || r.status === 'Waived';
  const open = rows.filter(r => !covered(r));
  const contractual = round2(open.reduce((t, r) => t + r.payment, 0)), applied = round2(open.reduce((t, r) => t + (r.paid || 0) + (r.waived || 0), 0));
  let principalOut = lease ? 0 : round2(a.principal - reduced - rows.filter(r => !r.settled).reduce((t, r) => t + Math.min(r.principal, Math.max(0, (r.paid || 0) + (r.waived || 0) - r.interest)), 0));
  if (principalOut < 0.005) principalOut = 0;
  // termination charges on loans: the contractual early-settlement fee on principal repaid ahead of schedule
  const chargesDue = lease ? 0 : round2(chargeEvents.reduce((t, c) => t + c.amount, 0)), rawCredit = round2(Math.max(0, pool) + excess);
  const chargesPaid = round2(Math.min(chargesDue, rawCredit)), wCh = round2(Math.min(wpool, chargesDue - chargesPaid)), chargesOut = round2(chargesDue - chargesPaid - wCh), credit = round2(rawCredit - chargesPaid);
  const lastDue = rows.length ? rows[rows.length - 1].due : null, termEnded = !!lastDue && lastDue <= asOf, earlyClosed = !lease && rows.some(r => r.settled);
  const loanClosed = earlyClosed && principalOut <= 0.005 && open.every(r => (r.interest || 0) <= (r.paid || 0) + (r.waived || 0) + 0.005) && chargesOut <= 0.005;
  const settled = rows.length > 0 && ((!open.length && termEnded && chargesOut <= 0.005) || loanClosed);
  const prepaid = !settled && rows.length > 0 && !open.length && !termEnded;
  const net = round2(contractual - applied + chargesOut - credit);
  const cashPaid = round2(pays.filter(p => kindOf(p) !== 'Waiver').reduce((t, p) => t + p.amount, 0));
  const intPaid = lease ? 0 : round2(rows.reduce((t, r) => t + Math.min(r.interest || 0, r.paid || 0), 0)), prinPaid = round2(reduced + rows.reduce((t, r) => t + (r.paid || 0), 0) - intPaid);
  const rc = { cashPaid, principal: prinPaid, interest: intPaid, charges: chargesPaid, unappliedCredit: credit, waived: round2(rows.reduce((t, r) => t + (r.waived || 0), 0) + wCh), waivedCharges: wCh, basis: lease ? 'principal = rentals' : 'principal and interest per instalment, interest first' };
  rc.difference = round2(rc.cashPaid - rc.principal - rc.interest - rc.charges - rc.unappliedCredit);
  return { asOf, rows, contractualOutstanding: settled ? 0 : contractual, appliedToOpenInstalments: settled ? 0 : applied, unappliedCredit: credit, netOutstanding: settled ? 0 : Math.max(0, net), overpaid: net < -0.005 ? round2(-net) : 0, outstandingPrincipal: settled ? 0 : principalOut,
    chargesOutstanding: settled ? 0 : chargesOut, chargeEvents, settled, prepaid, termEnded, settledOn: settled ? (loanClosed ? settledOn || lastDue : lastDue) : null, closedBy: settled ? (loanClosed && !termEnded ? 'Loan repaid early' : 'Contract term completed') : null,
    outstandingInstalments: settled ? 0 : open.length, outstandingAmount: settled ? 0 : Math.max(0, net), overdue: settled ? [] : rows.filter(r => r.status === 'Overdue' || r.status === 'Partially paid'), end: lastDue, unappliedPayments: credit, waived: rc.waived, reconciliation: rc,
    insufficientSettlements: Object.keys(asKind).filter(k => k.startsWith('short:')).map(k => k.slice(6)).map(id => ({ id, arrearsPaid: asKind['arrears:' + id] || 0, appliedAs: lease ? 'rentals' : 'overdue instalments first, then principal reduction' })) };
}
/** Early settlement quotation at a date. Loans: outstanding principal + interest accrued since the last due date + interest
    of overdue instalments + early-settlement fee on the outstanding principal + termination charges outstanding.
    Leases and rentals: overdue rentals and remaining rentals (net of amounts paid) + early-termination fee on the rentals
    not yet due (whether or not they were paid in advance). Unapplied credits are deducted. A settled agreement quotes zero. */
function settlementQuote(a, date, skip, asKind) {
  const s = schedule(a, date, skip, asKind);
  if (s.settled) return { date, principal: 0, accruedInterest: 0, fee: 0, credit: s.unappliedCredit, gross: 0, total: 0, settled: true, note: 'Agreement ' + (s.closedBy || 'settled').toLowerCase() + (s.settledOn ? ' on ' + s.settledOn : '') + (s.unappliedCredit ? '; unapplied credit Rs ' + s.unappliedCredit + ' to be refunded or reconciled' : '') };
  const unpaid = r => !r.settled && !['Paid', 'Paid in advance', 'Waived'].includes(r.status), left = r => round2(r.payment - (r.paid || 0) - (r.waived || 0));
  if (isLease(a)) {
    const remaining = round2(s.rows.filter(r => unpaid(r) && r.due > date).reduce((t, r) => t + left(r), 0)), arrears = round2(s.rows.filter(r => unpaid(r) && r.due <= date).reduce((t, r) => t + left(r), 0));
    const notYetDue = round2(s.rows.filter(r => !r.settled && r.due > date).reduce((t, r) => t + r.payment, 0)), fee = round2(notYetDue * a.early_fee_pct / 100), gross = round2(remaining + arrears + fee);
    return { date, remainingRentals: remaining, arrears, rentalsNotYetDue: notYetDue, fee, credit: s.unappliedCredit, gross, total: round2(Math.max(0, gross - s.unappliedCredit)), settled: false, prepaid: s.prepaid,
      note: 'Lease / rental: overdue and remaining rentals net of amounts paid, plus the early-termination fee (' + a.early_fee_pct + '% of the rentals not yet due, Rs ' + notYetDue + ')' + (s.prepaid ? '. All rentals are paid in advance: the agreement continues to ' + s.end + ' unless terminated early' : '') };
  }
  const lastDue = s.rows.filter(r => r.due <= date && !r.settled).map(r => r.due).pop() || a.start_date;
  const principal = s.outstandingPrincipal, days = Math.max(0, (at(date) - at(lastDue)) / DAY), accrued = round2(principal * a.rate / 100 * days / 365), fee = round2(principal * a.early_fee_pct / 100);
  const arrearsInterest = round2(s.rows.filter(r => unpaid(r) && r.due <= date).reduce((t, r) => t + Math.max(0, r.interest - Math.min(r.interest, (r.paid || 0) + (r.waived || 0))), 0));
  const chargesOutstanding = s.chargesOutstanding || 0, gross = round2(principal + accrued + arrearsInterest + fee + chargesOutstanding);
  return { date, principal, accruedInterest: round2(accrued + arrearsInterest), accruedSinceLastDue: accrued, arrearsInterest, fee, chargesOutstanding, credit: s.unappliedCredit, gross, total: round2(Math.max(0, gross - s.unappliedCredit)), arrears: round2(s.overdue.reduce((t, r) => t + left(r), 0)), settled: false, prepaid: s.prepaid };
}
/* ---------- period reporting (cash, accounting cost and commitments), as known at a reporting cut-off date ----------
   Built on the same calculation as the agreement's position, never on the original schedule alone:
   • cash: payments actually made in the period (dated from ≤ date < to and on or before the cut-off), analysed into
     rentals / principal, interest, early-settlement and termination charges and unapplied credit; waivers separately;
   • accounting cost (accrual, not cash): leases and rentals — each rental in the period in which it falls due (rentals paid
     in advance are a prepayment until then); on early termination the rentals not yet due and the termination fee are
     recognised on the termination date and nothing afterwards; waived amounts are not a cost. Loans and hire purchase —
     interest of the instalments falling due in the period, interest accrued up to an early settlement, and early-settlement
     charges on the date they arise (principal is not a cost; depreciation is computed on the vehicle);
   • commitments at the cut-off: original contractual total, rentals / instalments paid in advance, arrears, remaining
     unpaid future commitments (terminated rentals excluded), charges outstanding, unapplied credit, waivers. */
const prevDay = d => new Date(Date.parse(d + 'T00:00:00Z') - DAY).toISOString().slice(0, 10);
function periodReport(a, from, to, cutoff) {   // period = from ≤ date < to; cutoff = reporting date (default: last day of the period, or today if earlier)
  const lease = isLease(a), last = prevDay(to), today = ymd(Date.now());
  const cut = cutoff || (last < today ? last : today), before = prevDay(from), end = cut < before ? before : cut < last ? cut : last;   // nothing after the cut-off is counted
  const sEnd = schedule(a, end), sStart = schedule(a, prevDay(from)), s = schedule(a, cut), d = k => round2((sEnd.reconciliation[k] || 0) - (sStart.reconciliation[k] || 0));
  const cash = { total: d('cashPaid'), [lease ? 'rentals' : 'principal']: d('principal'), interest: d('interest'), charges: d('charges'), unappliedCredit: d('unappliedCredit'), waived: d('waived'), waivedCharges: d('waivedCharges') };
  const inP = x => x >= from && x < to && x <= cut, cl = s.closing, closeDate = cl ? cl.date : null;
  const terminatedLater = r => r.settled && closeDate && r.due > closeDate;
  let cost = 0, costLines = [];
  const add = (amount, what, date) => { amount = round2(amount); if (Math.abs(amount) > 0.004) { cost = round2(cost + amount); costLines.push({ date, what, amount }); } };
  s.rows.filter(r => inP(r.due) && !terminatedLater(r)).forEach(r => add(lease ? r.payment - (r.waived || 0) : (r.interest || 0), lease ? 'Rental due ' + r.due : 'Interest, instalment due ' + r.due, r.due));
  if (cl && inP(cl.date)) {
    if (lease) add(s.rows.filter(terminatedLater).reduce((t, r) => t + r.payment, 0) - (cl.waivedOther || 0), 'Rentals not yet due, recognised on early termination', cl.date);
    else add(cl.accruedSinceLastDue || 0, 'Interest accrued to early settlement', cl.date);
    add((cl.fee || 0) - (cl.waivedCharges || 0), lease ? 'Early-termination fee' : 'Early-settlement fee', cl.date);
  }
  (s.chargeEvents || []).filter(c => inP(c.date)).forEach(c => add(c.amount, c.reason, c.date));
  // still to come within the period after the cut-off (projection, not actual): rentals / interest falling due, unpaid or prepaid
  const later = s.rows.filter(r => r.due >= from && r.due < to && r.due > cut && !terminatedLater(r)), scheduled = round2(later.reduce((t, r) => t + (lease ? r.payment - (r.waived || 0) : (r.interest || 0)), 0));
  const unpaidLeft = r => !r.settled && !['Paid', 'Paid in advance', 'Waived'].includes(r.status) ? round2(r.payment - (r.paid || 0) - (r.waived || 0)) : 0;
  const original = schedule(a, '1900-01-01').rows.reduce((t, r) => t + r.payment, 0);
  const commitments = { asAt: cut, status: s.settled ? 'Settled' : s.prepaid ? 'Active — fully prepaid' : 'Active', closedBy: s.closedBy || null, originalContractual: round2(original),
    paidInAdvance: round2(s.rows.filter(r => !r.settled && r.due > cut).reduce((t, r) => t + Math.min(r.payment, r.paid || 0), 0)), arrears: round2(s.rows.filter(r => r.due <= cut).reduce((t, r) => t + unpaidLeft(r), 0)),
    remainingFuture: round2(s.rows.filter(r => r.due > cut).reduce((t, r) => t + unpaidLeft(r), 0)), terminatedRentals: lease ? round2(s.rows.filter(terminatedLater).reduce((t, r) => t + r.payment, 0)) : 0,
    chargesOutstanding: s.chargesOutstanding || 0, unappliedCredit: s.unappliedCredit, waived: s.reconciliation.waived || 0, outstandingPrincipal: s.outstandingPrincipal, netOutstanding: s.netOutstanding, settlementQuotation: settlementQuote(a, cut).total, ends: s.end };
  commitments.dueInPeriodAfterCutoff = round2(later.reduce((t, r) => t + unpaidLeft(r), 0));
  return { agreement: a.ref, type: a.type, period: { from, to: last }, cutoff: cut, cash, accountingCost: { total: cost, scheduledAfterCutoff: scheduled, lines: costLines }, commitments };
}
/** Accounting cost in a period (see periodReport). */
function accountingCost(a, from, to, cutoff) { return periodReport(a, from, to, cutoff).accountingCost.total; }
/** Actual cash paid in a period (see periodReport). */
function cashFlow(a, from, to, cutoff) { return periodReport(a, from, to, cutoff).cash.total; }
module.exports = { schedule, settlementQuote, accountingCost, cashFlow, periodReport };

'use strict';
/* Elie & Sons — module launcher. Shows every module as a card you toggle through (kiosk style).
   If an ERP session exists in this browser, the signed-in user is shown and modules outside their role are greyed out. */
(function () {
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ICON = {
    gauge: '<path d="M7 33a17 17 0 0 1 34 0"/><path d="M24 33l9-11"/><circle cx="24" cy="33" r="2.5"/><path d="M12 33h3M33 33h3"/>',
    ops: '<rect x="11" y="7" width="26" height="34" rx="3"/><path d="M17 16h14M17 22h14M17 28h9"/><path d="M29 33l3 3 5-6"/>',
    plan: '<rect x="7" y="10" width="34" height="30" rx="3"/><path d="M7 18h34M15 6v8M33 6v8"/><path d="M14 25h5M22 25h5M30 25h4M14 32h5M22 32h5"/>',
    hearse: '<path d="M4 32v-4c0-2 1-3 3-3l8-1 6-8h20c1.5 0 2.5 1 2.5 2.5V32z"/><path d="M23 17v7M33 17v7"/><circle cx="13" cy="33" r="3.5"/><circle cx="36" cy="33" r="3.5"/>',
    people: '<circle cx="18" cy="16" r="5"/><path d="M8 37c0-6 4.5-10 10-10s10 4 10 10"/><circle cx="33" cy="18" r="4"/><path d="M30 27c5.5 0 9 3.5 9 9"/>',
    coins: '<ellipse cx="24" cy="13" rx="13" ry="4.5"/><path d="M11 13v8c0 2.5 5.8 4.5 13 4.5S37 23.5 37 21v-8"/><path d="M11 21v8c0 2.5 5.8 4.5 13 4.5S37 31.5 37 29v-8"/><path d="M11 29v6c0 2.5 5.8 4.5 13 4.5S37 37.5 37 35v-6"/>',
    chart: '<path d="M8 40h32"/><path d="M14 35V25M22 35V13M30 35V20M38 35v-7"/>',
    phone: '<rect x="15" y="5" width="18" height="38" rx="3.5"/><path d="M21 38h6"/><path d="M19 16l3 3 6-6"/>',
    gear: '<circle cx="24" cy="24" r="6"/><path d="M24 6v6M24 36v6M6 24h6M36 24h6M11.3 11.3l4.2 4.2M32.5 32.5l4.2 4.2M11.3 36.7l4.2-4.2M32.5 15.5l4.2-4.2"/>'
  };
  const MODS = [
    { k: 'dashboard', t: 'Dashboard', i: 'gauge', nav: ['dashboard'], href: '/erp/#/dashboard/home', d: 'Today at a glance: funerals in progress, vehicle runs, alerts and the key figures.', links: [] },
    { k: 'operations', t: 'Funeral Operations', i: 'ops', nav: ['operations'], href: '/erp/#/operations/status', d: 'From the first call to the last run: new calls, sales operations, dispatch, funeral cases and the flower shop.', links: [['New call', '/erp/#/operations/intake'], ['Sales operation', '/erp/#/operations/sales'], ['Dispatch board', '/erp/#/operations/board'], ['Funeral cases', '/erp/#/operations/cases'], ['Vehicle runs', '/erp/#/operations/runs'], ['Flower shop', '/erp/#/operations/flowers']] },
    { k: 'planner', t: 'Fleet Planner', i: 'hearse', nav: ['fleet', 'planning'], href: '/planner/#fleet', tag: ['pv', 'Preview'], d: 'Vehicles, bookings calendar, drivers on duty, live tracking, servicing and renewals, cost report and destination benchmark.', links: [['Vehicles', '/planner/#fleet'], ['Bookings calendar', '/planner/#bookings'], ['Drivers on duty', '/planner/#drivers'], ['Live tracking', '/planner/#live'], ['Servicing & repairs', '/planner/#service'], ['Cost report', '/planner/#costs'], ['Destination benchmark', '/planner/#bench'], ['Driver app', '/planner/#app']] },
    { k: 'staff', t: 'Staff & Attendance', i: 'people', nav: ['staff'], href: '/erp/#/staff/employees', d: 'Employees, timesheets, schedules and payroll exports.', links: [['Employees', '/erp/#/staff/employees'], ['Timesheets', '/erp/#/staff/timesheets'], ['Schedules', '/erp/#/staff/schedules'], ['Payroll exports', '/erp/#/staff/payroll']] },
    { k: 'finance', t: 'Costing & Finance', i: 'coins', nav: ['finance'], href: '/erp/#/finance/costs', d: 'Run costs, monthly reconciliation, expenses, leasing, budgets and period close.', links: [['Costs', '/erp/#/finance/costs'], ['Reconciliation', '/erp/#/finance/reconciliation'], ['Expenses', '/erp/#/finance/expenses'], ['Budgets', '/erp/#/finance/budgets'], ['Period close', '/erp/#/finance/periods']] },
    { k: 'reports', t: 'Reports', i: 'chart', nav: ['reports'], href: '/erp/#/reports/reports', d: 'Operational, fleet, staff and financial reports with exports.', links: [] },
    { k: 'connect', t: 'Fleet Connect', i: 'phone', nav: null, href: '/m/', tag: ['lv', 'Phone app'], d: 'The phone app for drivers and funeral assistants: assignments, runs, QR handovers, odometer and timesheets.', links: [] },
    { k: 'settings', t: 'Settings', i: 'gear', nav: ['settings'], href: '/erp/#/settings/users', d: 'Users and devices, pay rules, mandatory documents, templates, locations, audit trail and system.', links: [['Users & devices', '/erp/#/settings/users'], ['Locations', '/erp/#/settings/locations'], ['Audit trail', '/erp/#/settings/audit'], ['System', '/erp/#/settings/system']] }
  ];
  const $ = id => document.getElementById(id), stage = $('stage'), dock = $('dock');
  let me = null, sel = 0;
  try { const s = new URLSearchParams(location.search).get('m') || sessionStorage.getItem('es-home-sel'); const i = MODS.findIndex(m => m.k === s); if (i >= 0) sel = i; } catch (e) { }
  const allowed = m => !me || !m.nav || m.nav.some(n => (me.nav || []).includes(n));
  /* an account limited to one branch or entity gets the ERP's own fleet and planning pages (filtered to its branch) instead of the planner preview */
  const ERP_FLEET = { t: 'Fleet & Planning', href: '/erp/#/planning/calendar', tag: null, d: 'Resource calendar, live tracking, vehicles, compliance, maintenance and fuel for your branch.', links: [['Resource calendar', '/erp/#/planning/calendar'], ['Live tracking', '/erp/#/planning/tracking'], ['Vehicles', '/erp/#/fleet/vehicles'], ['Compliance', '/erp/#/fleet/compliance'], ['Maintenance', '/erp/#/fleet/maintenance'], ['Fuel & electricity', '/erp/#/fleet/energy']] };
  const view = m => m.k === 'planner' && me && (me.branchScope !== '*' || me.entityScope !== '*') ? Object.assign({}, m, ERP_FLEET) : m;
  const svg = (k, cls) => `<svg viewBox="0 0 48 48" aria-hidden="true"${cls ? ` class="${cls}"` : ''}>${ICON[k]}</svg>`;
  function draw() {
    stage.innerHTML = MODS.map((m0, i) => { const m = view(m0);
      const ok = allowed(m);
      return `<div class="card${ok ? '' : ' off'}" role="option" aria-selected="false" data-i="${i}" id="mod-${m.k}" style="animation-delay:${i * 60}ms">
        <div class="row"><div class="ic">${svg(m.i)}</div><div><h2>${esc(m.t)}</h2>${!ok ? '<span class="tag no">Not in your role</span>' : m.tag ? `<span class="tag ${m.tag[0]}">${esc(m.tag[1])}</span>` : ''}</div></div>
        <p>${esc(m.d)}</p>
        ${m.links.length ? `<div class="links">${m.links.map(l => `<a href="${esc(l[1])}" tabindex="-1">${esc(l[0])}</a>`).join('')}</div>` : ''}
        <a class="enter" href="${esc(m.href)}" tabindex="-1">Enter ${esc(m.t)} →</a></div>`;
    }).join('');
    dock.innerHTML = MODS.map((m, i) => `<button type="button" data-i="${i}" aria-pressed="false" class="${allowed(m) ? '' : 'off'}" title="${esc(view(m).t)}">${svg(m.i)}<span>${esc(view(m).t)}</span></button>`).join('');
    mark(sel); requestAnimationFrame(() => go(sel, true));
  }
  function mark(i) {
    sel = i; try { sessionStorage.setItem('es-home-sel', MODS[i].k); } catch (e) { }
    stage.querySelectorAll('.card').forEach((c, j) => { const on = j === i; c.classList.toggle('sel', on); c.setAttribute('aria-selected', on); c.querySelectorAll('a').forEach(a => a.tabIndex = on && !c.classList.contains('off') ? 0 : -1); });
    dock.querySelectorAll('button').forEach((b, j) => b.setAttribute('aria-pressed', j === i));
  }
  function go(i, instant) {
    i = (i + MODS.length) % MODS.length; const c = stage.children[i]; if (!c) return;
    const left = c.offsetLeft - (stage.clientWidth - c.offsetWidth) / 2;
    stage.scrollTo({ left, behavior: instant ? 'auto' : 'smooth' }); mark(i);
  }
  let st;
  stage.addEventListener('scroll', () => { clearTimeout(st); st = setTimeout(() => { const mid = stage.scrollLeft + stage.clientWidth / 2; let best = 0, bd = 1e9; [...stage.children].forEach((c, j) => { const d = Math.abs(c.offsetLeft + c.offsetWidth / 2 - mid); if (d < bd) { bd = d; best = j; } }); if (best !== sel) mark(best); }, 90); }, { passive: true });
  stage.addEventListener('click', e => { const c = e.target.closest('.card'); if (!c) return; const i = +c.dataset.i; if (i !== sel) { e.preventDefault(); go(i); } });
  dock.addEventListener('click', e => { const b = e.target.closest('button'); if (b) go(+b.dataset.i); });
  $('prev').onclick = () => go(sel - 1); $('next').onclick = () => go(sel + 1);
  document.addEventListener('keydown', e => {
    if (e.target.closest('input,select,textarea')) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); go(sel + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); go(sel - 1); }
    else if (e.key === 'Enter' && !e.target.closest('a,button')) { const m = MODS[sel]; if (allowed(m)) location.href = view(m).href; }
    else if (/^[1-9]$/.test(e.key) && +e.key <= MODS.length) go(+e.key - 1);
  });
  addEventListener('resize', () => go(sel, true));
  function tick() {
    const n = new Date(); $('time').textContent = n.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    $('date').textContent = n.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const h = n.getHours(), who = me && (me.employee ? me.employee.name.replace(/\s*\(synthetic\)/, '').split(' ')[0] : me.username);
    $('greet').textContent = (h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening') + (who ? ', ' + who : '') + '. Choose a module';
  }
  tick(); setInterval(tick, 15000);
  draw();
  /* signed-in user (same browser session as the ERP) */
  let tok = null; try { tok = sessionStorage.getItem('es-erp-token') || localStorage.getItem('es-erp-token'); } catch (e) { }
  if (tok) fetch('/api/me', { headers: { Authorization: 'Bearer ' + tok } }).then(r => r.ok ? r.json() : null).then(u => {
    if (!u) return; me = u; $('who').innerHTML = `Signed in as <b>${esc(u.employee ? u.employee.name.replace(/\s*\(synthetic\)/, '') : u.username)}</b> · ${esc(u.role)}`; tick(); draw();
  }).catch(() => { });
  else $('who').innerHTML = 'Not signed in · <a href="/erp/">Sign in</a>';
})();

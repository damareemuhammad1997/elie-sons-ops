'use strict';
/* Standalone preview of the flower shop module (same rules as the Operations system's module, data kept in this browser only). */
(function () {
  const $ = s => document.querySelector(s), E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const HR = 3600e3, KEY = 'es-flower-preview-v3', TZ = 4 * HR;
  const rs = v => 'Rs ' + Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const localIso = ms => new Date(ms + TZ).toISOString().slice(0, 16), fromLocal = s => Date.parse(s + ':00Z') - TZ;
  const fdt = ms => { const d = new Date(ms + TZ); return d.getUTCDate() + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()] + ' ' + d.getUTCFullYear() + ' ' + d.toISOString().slice(11, 16); };
  const day = (n, hm) => { const t = new Date(Date.now() + TZ + n * 864e5).toISOString().slice(0, 10); return fromLocal(t + 'T' + hm); };
  const PLACES = [['CH-SL', 'St Louis Cathedral, Port Louis · Church'], ['CH-STT', 'Sainte-Thérèse Church, Curepipe · Church'], ['MO-JUM', 'Jummah Mosque, Port Louis · Mosque'], ['TE-KAY', 'Hindu temple — Port Louis · Temple'], ['FH-RH', 'Funeral home — Rose-Hill · Funeral home'], ['CEM-BIG', 'Bigara Cemetery, Curepipe · Cemetery'], ['CRE-PAS', 'Crematorium — Pointe aux Sables · Crematorium']];
  const placeName = id => ((PLACES.find(p => p[0] === id) || [])[1] || id).split(' · ')[0];
  const META = window.__FLOWER_META__, BASE_ITEMS = window.__FLOWER_CATALOGUE__, DELIV = META.delivery;
  const delivLabel = k => ({ own: 'Elie & Sons van', scheduled: 'supplier, scheduled', same_day: 'supplier, same day' })[k] || '';
  function fresh() {
    return { items: JSON.parse(JSON.stringify(BASE_ITEMS)), orders: [], seq: 0,
      cases: [{ id: 'FC-2026-0010', deceased: 'Gisèle Rivière (synthetic)', service: 'Burial', ceremony: 'CH-STT', funeral_at: day(1, '14:00') }, { id: 'FC-2026-0011', deceased: 'Raymond Bhunjun (synthetic)', service: 'Cremation', ceremony: 'TE-KAY', funeral_at: day(2, '11:00') }, { id: 'FC-2026-0014', deceased: 'Vijay Ramsamy (synthetic)', service: 'Burial', ceremony: 'CH-SL', funeral_at: day(3, '10:30') }] };
  }
  let S; try { S = JSON.parse(localStorage.getItem(KEY)) || fresh(); if (!S.items.some(p => 'supplier' in p)) S = fresh(); } catch (e) { S = fresh(); }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S, (k, v) => k === 'model_url' || k === 'photo_url' || k === 'photo_data' ? undefined : v)); } catch (e) { } };
  const PHOTOS = Object.fromEntries(BASE_ITEMS.map(p => [p.id, p.photo_data]));
  const local = {}; // files chosen on this computer (not saved after a reload)
  const item = id => S.items.find(p => p.id === id);
  const view = p => Object.assign({ photo_url: PHOTOS[p.id] || null }, p, local[p.id] || {});
  const avail = p => p.active && (p.stock == null || p.stock > 0);
  const availText = p => !p.active ? 'Not offered' : p.stock == null ? 'Made to order · ' + p.lead_hours + ' h' : p.stock > 0 ? p.stock + ' available' : 'Out of stock';
  function toast(m, bad) { const d = document.createElement('div'); d.textContent = m; if (bad) d.className = 'bad'; $('#toast').appendChild(d); setTimeout(() => d.remove(), bad ? 7000 : 3500); }
  class Refused extends Error { }
  /* ---------- same rules as the module ---------- */
  function placeOrder(c, f, lines) {
    if (!lines.length) throw new Refused('Choose at least one item.');
    if (!f.deliver_to) throw new Refused('Choose where the flowers are delivered.');
    const at = f.deliver_at ? fromLocal(f.deliver_at) : null; if (!at) throw new Refused('Choose when the flowers are delivered.');
    if (at < Date.now()) throw new Refused('The delivery time is in the past.');
    if (c.funeral_at && at > c.funeral_at) throw new Refused('The delivery is after the funeral (' + fdt(c.funeral_at) + ').');
    const opt = DELIV.find(o => o.key === (f.delivery || 'own')), today = localIso(Date.now()).slice(0, 10), sameDay = localIso(at).slice(0, 10) === today;
    if (opt.key === 'scheduled' && sameDay) throw new Refused('Scheduled delivery is for another day. For today choose same-day delivery or the Elie & Sons van.');
    if (opt.key === 'same_day' && !sameDay) throw new Refused('Same-day delivery is only for today. Choose scheduled delivery.');
    if (opt.key === 'same_day' && localIso(Date.now()).slice(11, 16) > opt.cutoff) throw new Refused('Same-day delivery must be ordered before ' + opt.cutoff + '. Use the Elie & Sons van.');
    for (const l of lines) { const p = item(l.product_id); if (!p || !p.active) throw new Refused('An item is no longer offered.'); if (p.stock != null && p.stock < l.qty) throw new Refused(p.name + ': only ' + p.stock + ' available.'); if (p.stock == null && at < Date.now() + p.lead_hours * HR) throw new Refused(p.name + ' is made to order and needs ' + p.lead_hours + ' h — earliest delivery ' + fdt(Date.now() + p.lead_hours * HR) + '.'); }
    const id = 'FO-' + String(++S.seq).padStart(5, '0');
    lines.forEach(l => { const p = item(l.product_id); if (p.stock != null) p.stock -= l.qty; l.name = p.name; l.unit_price = p.price; l.reserved = p.stock != null; });
    S.orders.unshift({ id, case_id: c.id, status: 'Ordered', deliver_to: f.deliver_to, deliver_at: at, card: f.card || '', ordered_for: f.ordered_for || '', note: f.note || '', lines, delivery: opt.key, delivery_fee: opt.fee, total: lines.reduce((t, l) => t + l.qty * l.unit_price, 0) + opt.fee, ordered_at: Date.now() });
    save(); return S.orders[0];
  }
  const NEXT = { Ordered: ['Preparing', 'Cancelled'], Preparing: ['Ready', 'Cancelled'], Ready: ['Delivered', 'Cancelled'], Delivered: [], Cancelled: [] };
  function setStatus(o, to, extra) {
    if (!NEXT[o.status].includes(to)) throw new Refused('An order that is ' + o.status.toLowerCase() + ' cannot become ' + to.toLowerCase() + '.');
    if (to === 'Cancelled') { if (!extra) throw new Refused('A reason is required.'); o.cancel_reason = extra; o.lines.forEach(l => { const p = item(l.product_id); if (l.reserved && p && p.stock != null) p.stock += l.qty; }); }
    if (to === 'Delivered') { o.delivered_at = Date.now(); o.received_by = extra || ''; }
    o.status = to; save();
  }
  /* ---------- 3D ---------- */
  function thumbs(root) { root.querySelectorAll('[data-thumb]').forEach(el => { const p = view(item(el.dataset.thumb)); if (p.photo_url && !p.model_url) { el.innerHTML = `<img alt="" src="${p.photo_url}"><span class="b3d">3D</span>`; return; } Flowers3D.thumb(p).then(u => { el.innerHTML = `<img alt="${E(p.name)}" src="${u}"><span class="b3d">3D</span>`; }).catch(() => { el.textContent = '3D view unavailable on this computer'; }); }); }
  let close3d = null;
  let cur3d = null;
  async function show3d(p, force3d) {
    p = view(p); cur3d = p; $('#v3d').hidden = false; $('#v3dTitle').textContent = p.name;
    $('#v3dInfo').innerHTML = `<b>${E(p.kind)}</b> · ${rs(p.price)} · ${E(availText(p))}${p.supplier ? ' · ' + E(p.supplier) + (p.supplier_url ? ` (<a href="${E(p.supplier_url)}" target="_blank" rel="noopener noreferrer">see it at the supplier ↗</a>)` : '') : ''}${p.description ? '<br>' + E(p.description) : ''}<br><span class="note">${p.model_url ? 'Uploaded 3D model.' : '3D model built from the description (flowers, colours, shape).'}${p.photo_credit ? ` · photo: <a href="${E(p.photo_credit_url)}" target="_blank" rel="noopener noreferrer">${E(p.photo_credit)}</a> (placeholder until Elie &amp; Sons' own photo)` : ''}</span>`;
    if (close3d) { close3d(); close3d = null; }
    if (p.photo_url && !p.model_url && !force3d) { $('#v3dCanvas').innerHTML = `<div class="v3dphoto"><img alt="${E(p.name)}" src="${p.photo_url}"><button class="btn pri" data-turn>Turn in 3D</button></div>`; return; }
    $('#v3dCanvas').innerHTML = '<p class="note" style="padding:20px">Loading the 3D view…</p>';
    try { close3d = await Flowers3D.view($('#v3dCanvas'), p); if (p.photo_url) { const bt = document.createElement('button'); bt.className = 'btn sm v3dback'; bt.dataset.back = '1'; bt.textContent = 'Back to the photo'; $('#v3dCanvas').appendChild(bt); } } catch (e) { $('#v3dCanvas').innerHTML = `<p class="iss bad" style="margin:16px">${E(e.message)}</p>`; }
  }
  function card(p, o) {
    return `<div class="flcard ${avail(p) ? '' : 'off'}"><div class="flimg" data-v3d="${E(p.id)}" data-thumb="${E(p.id)}">Preparing 3D view…</div><div class="flbody"><b>${E(p.name)}</b><span class="small muted">${E(p.kind)}</span><span class="pr">${rs(p.price)}</span><span class="small">${E(availText(p))}</span>${p.supplier ? `<span class="small muted">${E(p.supplier)}${p.test_data ? ' · test data' : ''}${p.supplier_url ? ` · <a href="${E(p.supplier_url)}" target="_blank" rel="noopener noreferrer">see it at the supplier ↗</a>` : ''}</span>` : ''}${p.photo_credit ? `<span class="small muted">Photo: <a href="${E(p.photo_credit_url)}" target="_blank" rel="noopener noreferrer">${E(p.photo_credit)}</a> (placeholder)</span>` : ''}
     ${o.order ? `<div class="qrow"><input type="number" min="0" step="1" value="0" data-q="${E(p.id)}" aria-label="Quantity"><input placeholder="Ribbon text (optional)" data-rb="${E(p.id)}" style="flex:1"></div>` : ''}
     ${o.manage ? `<div class="qrow"><button class="btn sm" data-edit="${E(p.id)}">Edit</button>${p.stock == null ? '' : `<button class="btn sm" data-stock="${E(p.id)}">Stock</button>`}</div>` : ''}</div></div>`;
  }
  /* ---------- views ---------- */
  let tab = 'order', caseId = S.cases[0].id;
  function render() {
    document.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('pri', b.dataset.tab === tab));
    ({ order: orderView, orders: ordersView, catalogue: catalogueView })[tab]();
  }
  function orderView() {
    const c = S.cases.find(x => x.id === caseId), items = S.items.filter(avail), mine = S.orders.filter(o => o.case_id === c.id);
    $('#view').innerHTML = `<div class="panel"><div class="bar"><h3 style="margin:0">Order flowers for a funeral</h3><span class="note">In the Operations system this opens from the case page (Funeral cases → case → Flowers).</span></div>
      <div class="fg"><label class="f w2">Funeral case<select id="cs">${S.cases.map(x => `<option value="${x.id}" ${x.id === c.id ? 'selected' : ''}>${x.id} · ${E(x.deceased)} · ${x.service} ${fdt(x.funeral_at)}</option>`).join('')}</select></label>
      <label class="f w2">Deliver to *<select id="dto">${PLACES.map(p => `<option value="${p[0]}" ${p[0] === c.ceremony ? 'selected' : ''}>${E(p[1])}</option>`).join('')}</select></label><label class="f">Deliver at *<input type="datetime-local" id="dat" value="${localIso(c.funeral_at - HR)}"></label>
      <label class="f w2">Delivery *<select id="dkind">${DELIV.map(o => `<option value="${o.key}">${E(o.label)} — ${o.fee ? rs(o.fee) : 'no charge'}</option>`).join('')}</select></label><label class="f">Ordered by / for (family member)<input id="ofor"></label><label class="f w2">Card message<input id="card"></label><label class="f w3">Note for the florist<input id="note"></label></div>
      <p class="note" style="margin:10px 0 8px">Only available items are shown. Click a picture to enlarge it or turn it in 3D. Enter a quantity on each item you want; stock is reserved when you confirm.</p>
      <div class="flgrid" id="grid">${items.map(p => card(p, { order: true })).join('')}</div>
      <div class="fltotal"><p class="err" id="err"></p><div class="bar"><b id="sum">No item chosen</b><span class="sp"></span><button class="btn pri" id="go" disabled>Confirm order</button></div></div></div>
      <div class="panel" style="margin-top:12px"><h3>Flowers already ordered for ${c.id}</h3>${mine.length ? table(mine, false) : '<p class="muted">No flowers ordered yet.</p>'}</div>`;
    thumbs($('#grid'));
    const lines = () => items.map(p => ({ product_id: p.id, qty: Math.floor(+($(`[data-q="${p.id}"]`) || {}).value || 0), ribbon: ($(`[data-rb="${p.id}"]`) || {}).value || '', p })).filter(l => l.qty > 0);
    const fee = () => DELIV.find(o => o.key === $('#dkind').value).fee;
    const sum = () => { const ls = lines(); $('#sum').textContent = ls.length ? ls.map(l => l.qty + ' × ' + l.p.name).join(', ') + (fee() ? ' + delivery ' + rs(fee()) : '') + ' — ' + rs(ls.reduce((a, l) => a + l.qty * l.p.price, 0) + fee()) : 'No item chosen'; $('#go').disabled = !ls.length; };
    $('#grid').addEventListener('input', sum); $('#dkind').onchange = sum;
    $('#cs').onchange = e => { caseId = e.target.value; render(); };
    $('#go').onclick = () => { $('#err').textContent = ''; try { const o = placeOrder(c, { delivery: $('#dkind').value, deliver_to: $('#dto').value, deliver_at: $('#dat').value, card: $('#card').value, ordered_for: $('#ofor').value, note: $('#note').value }, lines().map(l => ({ product_id: l.product_id, qty: l.qty, ribbon: l.ribbon }))); toast('Order ' + o.id + ' placed — ' + rs(o.total) + '. The florist is notified.'); render(); } catch (e) { if (!(e instanceof Refused)) throw e; $('#err').textContent = e.message; } };
  }
  function table(list, florist) {
    return `<div class="tw"><table><thead><tr><th>Order</th>${florist ? '<th>Case</th>' : ''}<th>Deliver</th><th>Items</th><th class="r">Total</th><th>Status</th>${florist ? '<th></th>' : ''}</tr></thead><tbody>${list.map(o => `<tr><td><b>${o.id}</b><div class="small muted">${fdt(o.ordered_at)}</div></td>${florist ? `<td>${o.case_id}</td>` : ''}<td><b>${fdt(o.deliver_at)}</b><div class="small">${E(placeName(o.deliver_to))}</div><div class="small muted">${E(delivLabel(o.delivery))}${o.delivery_fee ? ' · ' + rs(o.delivery_fee) : ''}</div></td>
      <td>${o.lines.map(l => `${l.qty} × <a href="#" data-v3d="${E(l.product_id)}">${E(l.name)}</a>${l.ribbon ? `<div class="small muted">ribbon: “${E(l.ribbon)}”</div>` : ''}`).join('<br>')}${o.card ? `<div class="small">card: “${E(o.card)}”</div>` : ''}</td><td class="r">${rs(o.total)}</td>
      <td><span class="b ${o.status === 'Delivered' ? 'ok' : o.status === 'Cancelled' ? 'bad' : o.status === 'Ordered' ? 'warn' : 'info'}">${o.status}</span>${o.received_by ? `<div class="small muted">received by ${E(o.received_by)}</div>` : ''}${o.cancel_reason ? `<div class="small muted">${E(o.cancel_reason)}</div>` : ''}</td>
      ${florist ? `<td>${NEXT[o.status].filter(n => n !== 'Cancelled').map(n => `<button class="btn sm pri" data-st="${n}" data-o="${o.id}">${{ Preparing: 'Start preparing', Ready: 'Mark ready', Delivered: 'Mark delivered' }[n]}</button>`).join(' ')}${NEXT[o.status].includes('Cancelled') ? ` <button class="btn sm" data-st="Cancelled" data-o="${o.id}">Cancel</button>` : ''}</td>` : ''}</tr>`).join('')}</tbody></table></div>`;
  }
  let flt = '';
  function ordersView() {
    const list = S.orders.filter(o => flt === 'all' || (flt ? o.status === flt : !['Delivered', 'Cancelled'].includes(o.status))).sort((a, b) => a.deliver_at - b.deliver_at);
    $('#view').innerHTML = `<div class="bar"><select id="flt">${[['', 'To prepare and deliver'], ['Delivered', 'Delivered'], ['Cancelled', 'Cancelled'], ['all', 'All']].map(o => `<option value="${o[0]}" ${o[0] === flt ? 'selected' : ''}>${o[1]}</option>`).join('')}</select><span class="note">The florist's list, sorted by delivery time.</span></div>${list.length ? table(list, true) : '<p class="muted">No order. Place one in "Order for a funeral".</p>'}`;
    $('#flt').onchange = e => { flt = e.target.value; render(); };
  }
  function catalogueView() {
    $('#view').innerHTML = `${S.items.some(p => p.test_data) ? '<div class="iss warn">Testing phase: items marked “test data” come from DodoMarket\'s public funeral range (names and prices, with a link to see each one on their site). Photos are free Pexels pictures of similar arrangements, as placeholders until Elie &amp; Sons uploads its own photos.</div>' : ''}<div class="bar"><span class="note">Click a picture to enlarge it or turn it in 3D. The florist edits items and stock here.</span><span class="sp"></span><button class="btn pri" data-edit="">+ Add item</button></div><div class="flgrid" id="grid">${S.items.map(p => card(p, { manage: true })).join('')}</div>`;
    thumbs($('#grid'));
  }
  /* ---------- florist: edit item with live 3D preview ---------- */
  let closePrev = null;
  function editItem(id) {
    const p = id ? item(id) : { id: 'FLW-N' + Date.now().toString(36), name: '', kind: 'Bouquet', description: '', price: 0, stock: 0, lead_hours: 0, active: true, visual: { shape: 'bouquet', flowers: [{ type: 'rose', color: '#ffffff', share: 1 }], ribbon: '#c9c9c9', stand: false } }, v = p.visual, f = i => v.flowers[i] || {};
    const sel = (n, list, val) => `<select name="${n}"><option value="">—</option>${list.map(x => `<option ${x === val ? 'selected' : ''}>${x}</option>`).join('')}</select>`;
    $('#mTitle').textContent = id ? 'Edit — ' + p.name : 'Add an item';
    $('#mBody').innerHTML = `<div class="editgrid"><form id="ef" class="fg">
      <label class="f w2">Name *<input name="name" value="${E(p.name)}" required></label><label class="f">Type *${sel('kind', META.kinds, p.kind)}</label><label class="f w3">Description<input name="description" value="${E(p.description)}"></label>
      <label class="f">Price (Rs) *<input name="price" type="number" step="any" value="${p.price}"></label><label class="f">Stock<input name="stock" type="number" value="${p.stock == null ? '' : p.stock}"></label><label class="f">Lead time if made to order (h)<input name="lead_hours" type="number" value="${p.lead_hours}"></label>
      <label class="f w3" style="flex-direction:row;gap:8px;align-items:center"><input type="checkbox" name="mto" ${p.stock == null ? 'checked' : ''}> Made to order (no stock)</label>
      <b class="small w3">3D visual — built from these, unless a 3D model file is chosen</b>
      <label class="f">Shape${sel('shape', META.shapes, v.shape)}</label><label class="f">Ribbon colour<input type="color" name="ribbon" value="${v.ribbon || '#c9c9c9'}"></label><label class="f" style="flex-direction:row;gap:8px;align-items:center"><input type="checkbox" name="stand" ${v.stand ? 'checked' : ''}> On an easel</label>
      ${[0, 1, 2].map(i => `<label class="f">Flower ${i + 1}${sel('f' + i + 't', META.flowerTypes, f(i).type)}</label><label class="f">Colour<input type="color" name="f${i}c" value="${f(i).color || '#ffffff'}"></label><label class="f">Share<input type="number" name="f${i}s" value="${f(i).share || (i ? '' : 1)}"></label>`).join('')}
      <label class="f w2">3D model file (.glb, optional)<input type="file" name="glb" accept=".glb,model/gltf-binary"></label><label class="f">Photo (optional)<input type="file" name="photo" accept="image/*"></label>
      <label class="f w3" style="flex-direction:row;gap:8px;align-items:center"><input type="checkbox" name="active" ${p.active ? 'checked' : ''}> Offered in the shop</label>
      <p class="err w3" id="eerr"></p><div class="bar w3"><button class="btn pri">Save</button><button class="btn" type="button" data-close>Cancel</button></div></form>
      <div><div id="prev" class="prev"></div><p class="note">Live preview — it updates as you change the shape, flowers and colours. Drag to turn.</p></div></div>`;
    $('#modal').classList.add('on');
    const read = () => { const fm = $('#ef'), g = n => fm.elements[n]; return { name: g('name').value.trim(), kind: g('kind').value, description: g('description').value, price: +g('price').value, stock: g('mto').checked ? null : Math.floor(+g('stock').value || 0), lead_hours: +g('lead_hours').value || 0, active: g('active').checked,
      visual: { shape: g('shape').value || 'bouquet', ribbon: g('ribbon').value, stand: g('stand').checked, size: 1, flowers: [0, 1, 2].filter(i => g('f' + i + 't').value).map(i => ({ type: g('f' + i + 't').value, color: g('f' + i + 'c').value, share: Math.max(1, Math.min(10, +g('f' + i + 's').value || 1)) })) } }; };
    let t = null; const preview = () => { clearTimeout(t); t = setTimeout(async () => { const d = read(); if (!d.visual.flowers.length) d.visual.flowers = [{ type: 'rose', color: '#ffffff', share: 1 }]; if (closePrev) closePrev(); closePrev = await Flowers3D.view($('#prev'), Object.assign({}, local[p.id] || {}, { id: p.id, name: d.name, visual: d.visual })); }, 250); };
    $('#ef').addEventListener('input', e => { if (e.target.type !== 'file') preview(); }); $('#ef').addEventListener('change', e => { if (e.target.name === 'glb' && e.target.files[0]) { local[p.id] = Object.assign(local[p.id] || {}, { model_url: URL.createObjectURL(e.target.files[0]) }); preview(); } if (e.target.name === 'photo' && e.target.files[0]) local[p.id] = Object.assign(local[p.id] || {}, { photo_url: URL.createObjectURL(e.target.files[0]) }); });
    preview();
    $('#ef').onsubmit = ev => { ev.preventDefault(); const d = read(); if (!d.name) return ($('#eerr').textContent = 'Enter a name.'); if (!(d.price >= 0)) return ($('#eerr').textContent = 'Enter a valid price.'); if (!d.visual.flowers.length) return ($('#eerr').textContent = 'Choose at least one flower.');
      if (id) Object.assign(p, d); else S.items.push(Object.assign(p, d)); save(); closeModal(); toast('Saved.'); render(); };
  }
  function closeModal() { if (closePrev) closePrev(); closePrev = null; $('#modal').classList.remove('on'); $('#mBody').innerHTML = ''; }
  /* In-page dialog (browser pop-ups are blocked on the published page). fields: [{k, l, type, req}] */
  function dialog(title, intro, fields, okLabel, onOk) {
    $('#mTitle').textContent = title;
    $('#mBody').innerHTML = `<form id="dlg" class="fg">${intro ? `<p class="w3" style="margin:0">${E(intro)}</p>` : ''}${fields.map(f => `<label class="f ${f.w || 'w3'}">${E(f.l)}${f.req ? ' *' : ''}<input name="${f.k}" type="${f.type || 'text'}" ${f.type === 'number' ? 'step="1"' : ''}></label>`).join('')}<p class="err w3" id="derr"></p><div class="bar w3"><button class="btn pri">${E(okLabel)}</button><button class="btn" type="button" data-close>Cancel</button></div></form>`;
    $('#modal').classList.add('on'); const first = $('#dlg input'); if (first) first.focus();
    $('#dlg').onsubmit = ev => { ev.preventDefault(); const v = {}; for (const f of fields) { v[f.k] = $('#dlg').elements[f.k].value.trim(); if (f.req && !v[f.k]) return ($('#derr').textContent = f.l + ' is required.'); }
      try { onOk(v); closeModal(); } catch (e) { if (!(e instanceof Refused)) throw e; $('#derr').textContent = e.message; } };
  }
  function stockItem(id) { const p = item(id); dialog('Stock — ' + p.name, 'Stock now: ' + p.stock + '.', [{ k: 'n', l: 'Quantity received (+) or removed (−)', type: 'number', req: true, w: 'w2' }, { k: 'why', l: 'Reason (e.g. delivery from grower, damaged)', req: true }], 'Save', v => { const d = Math.trunc(+v.n); if (!d) throw new Refused('Enter a whole number other than 0.'); if (p.stock + d < 0) throw new Refused('Stock cannot go below zero.'); p.stock += d; save(); toast('Stock now ' + p.stock + '.'); render(); }); }
  document.addEventListener('click', e => {
    const t = e.target.closest('[data-tab],[data-v3d],[data-edit],[data-stock],[data-st],[data-close],[data-close3d],[data-turn],[data-back],#reset'); if (!t) return;
    if (t.dataset.turn != null) return show3d(cur3d, true); if (t.dataset.back) return show3d(cur3d, false);
    if (t.dataset.tab) { tab = t.dataset.tab; render(); }
    else if (t.dataset.v3d) { e.preventDefault(); const p = item(t.dataset.v3d); if (p) show3d(p); }
    else if (t.dataset.edit != null) editItem(t.dataset.edit);
    else if (t.dataset.stock) stockItem(t.dataset.stock);
    else if (t.dataset.st) { const o = S.orders.find(x => x.id === t.dataset.o), to = t.dataset.st, done = extra => { setStatus(o, to, extra); toast('Order ' + o.id + ': ' + to.toLowerCase() + '.'); render(); };
      if (to === 'Cancelled') dialog('Cancel order ' + o.id, 'The reserved stock is returned.', [{ k: 'r', l: 'Reason for cancelling', req: true }], 'Cancel the order', v => done(v.r));
      else if (to === 'Delivered') dialog('Delivered — ' + o.id, '', [{ k: 'r', l: 'Received by (name at the venue)' }], 'Mark delivered', v => done(v.r));
      else { try { done(null); } catch (err) { toast(err.message, true); } } }
    else if (t.dataset.close != null) closeModal();
    else if (t.dataset.close3d != null) { if (close3d) close3d(); close3d = null; $('#v3d').hidden = true; }
    else if (t.id === 'reset') dialog('Reset the demo', 'This puts back the original catalogue and stock and deletes the orders made in this browser.', [], 'Reset', () => { S = fresh(); save(); caseId = S.cases[0].id; render(); toast('Demo data reset.'); });
  });
  render();
})();

'use strict';
/* Flower shop — floral tributes for a funeral.
   • Catalogue: each item has a price, a stock (or "made to order" with a lead time), and a 3D visual: either an uploaded
     3D model (.glb) or a model built from its description (shape, flowers, colours) by the browser.
   • Orders are placed from a funeral case by the staff booking the funeral: only available items can be chosen, stock is
     reserved at once, and made-to-order items must respect their lead time. Each order has a delivery place and time
     (by default the ceremony, one hour before the funeral), ribbon texts and a card message.
   • The florist prepares and delivers: Ordered → Preparing → Ready → Delivered (or Cancelled, which returns the stock).
   Every step is audited and notifies the next person. */
const D = require('../db');
const N = require('../services/notify');
const sse = require('../services/sse');
const { AppError, rid, str, num, parseTime, localIso, MIN, HR } = require('../util');

const KINDS = ['Bouquet', 'Wreath', 'Standing wreath', 'Heart', 'Cross', 'Casket spray', 'Standing spray', 'Arrangement', 'Single stems'];
const SHAPES = ['bouquet', 'wreath', 'heart', 'cross', 'casket', 'spray', 'arrangement', 'stems'];
const FLOWER_TYPES = ['rose', 'lily', 'carnation', 'chrysanthemum', 'orchid', 'anthurium', 'gerbera', 'gladiolus'];
const STATUSES = ['Ordered', 'Preparing', 'Ready', 'Delivered', 'Cancelled'];
const NEXT = { Ordered: ['Preparing', 'Cancelled'], Preparing: ['Ready', 'Cancelled'], Ready: ['Delivered', 'Cancelled'], Delivered: [], Cancelled: [] };

function visualFrom(v, kind) {
  let o = v; if (typeof v === 'string') { try { o = JSON.parse(v); } catch (e) { o = null; } }
  o = o && typeof o === 'object' ? o : {};
  const shape = SHAPES.includes(o.shape) ? o.shape : ({ Bouquet: 'bouquet', Wreath: 'wreath', 'Standing wreath': 'wreath', Heart: 'heart', Cross: 'cross', 'Casket spray': 'casket', 'Standing spray': 'spray', Arrangement: 'arrangement', 'Single stems': 'stems' }[kind] || 'bouquet');
  const flowers = (Array.isArray(o.flowers) ? o.flowers : []).filter(f => f && FLOWER_TYPES.includes(f.type)).slice(0, 4).map(f => ({ type: f.type, color: /^#[0-9a-f]{6}$/i.test(f.color) ? f.color : '#ffffff', share: Math.max(1, Math.min(10, +f.share || 1)) }));
  return { shape, flowers: flowers.length ? flowers : [{ type: 'rose', color: '#ffffff', share: 1 }], ribbon: /^#[0-9a-f]{6}$/i.test(o.ribbon) ? o.ribbon : null, stand: !!o.stand || /Standing/.test(kind || ''), size: Math.max(0.5, Math.min(2, +o.size || 1)) };
}
const productOut = p => p && Object.assign({}, p, { visual: visualFrom(p.visual, p.kind), available: p.active === 1 && (p.stock == null || p.stock > 0), made_to_order: p.stock == null });

/* ---------- catalogue (florist) ---------- */
function catalogue(q) { q = q || {}; return D.all('SELECT * FROM flower_products ' + (q.all ? '' : 'WHERE active=1 ') + 'ORDER BY kind, name').map(productOut); }
function saveProduct(ctx, id, b) {
  return D.tx(() => {
    const prev = id ? D.one('SELECT * FROM flower_products WHERE id=?', id) : null; if (id && !prev) throw new AppError(404, 'NOT_FOUND', 'Item not found');
    const kind = str(b.kind || (prev && prev.kind), 'Type'); if (!KINDS.includes(kind)) throw new AppError(400, 'KIND', 'Choose a valid type.');
    const row = { name: str(b.name != null ? b.name : prev && prev.name, 'Name', { max: 120 }), kind, description: b.description != null ? String(b.description).slice(0, 1000) : (prev ? prev.description : null),
      price: num(b.price != null ? b.price : prev && prev.price, 'price (Rs)', { min: 0, max: 1000000 }),
      stock: (b.made_to_order === true || b.made_to_order === 'true') ? null : b.stock != null && b.stock !== '' ? num(b.stock, 'stock', { min: 0, max: 100000 }) : (prev ? prev.stock : 0),
      lead_hours: num(b.lead_hours != null && b.lead_hours !== '' ? b.lead_hours : prev ? prev.lead_hours : 0, 'lead time (hours)', { min: 0, max: 240 }),
      visual: JSON.stringify(visualFrom(b.visual != null ? b.visual : prev && prev.visual, kind)), active: b.active === false || b.active === 'false' ? 0 : prev && b.active == null ? prev.active : 1 };
    if (b.supplier !== undefined) row.supplier = b.supplier ? String(b.supplier).slice(0, 80) : null;
    if (b.supplier_url !== undefined) { if (b.supplier_url && !/^https:\/\/[^\s<>"]+$/.test(b.supplier_url)) throw new AppError(400, 'URL', 'The supplier link must start with https://'); row.supplier_url = b.supplier_url || null; }
    if (b.test_data !== undefined) row.test_data = b.test_data === true || b.test_data === 'true' ? 1 : 0;
    if (b.photo_file_id) { row.photo_credit = null; row.photo_credit_url = null; }
    for (const k of ['model_file_id', 'photo_file_id']) if (b[k] !== undefined) { if (b[k] && !D.one('SELECT id FROM files WHERE id=?', b[k])) throw new AppError(400, 'INVALID_REFERENCE', 'File not found'); row[k] = b[k] || null; }
    if (b.model_file_id) { const f = D.one('SELECT mime FROM files WHERE id=?', b.model_file_id); if (f.mime !== 'model/gltf-binary') throw new AppError(400, 'FILE_TYPE', 'The 3D model must be a .glb file.'); }
    if (prev) { D.update('flower_products', id, row); D.audit(ctx, 'Flower shop', id, 'Item updated', { price: prev.price, stock: prev.stock, active: prev.active }, { price: row.price, stock: row.stock, active: row.active }); }
    else { id = rid('FLW'); D.insert('flower_products', Object.assign({ id, created_at: ctx.now }, row)); D.audit(ctx, 'Flower shop', id, 'Item added', null, { name: row.name, price: row.price, stock: row.stock }); }
    sse.change('flowers', id); return productOut(D.one('SELECT * FROM flower_products WHERE id=?', id));
  });
}
function adjustStock(ctx, id, b) {
  return D.tx(() => {
    const p = D.one('SELECT * FROM flower_products WHERE id=?', id); if (!p) throw new AppError(404, 'NOT_FOUND', 'Item not found');
    if (p.stock == null) throw new AppError(409, 'MADE_TO_ORDER', 'This item is made to order; it has no stock.');
    const delta = num(b.delta, 'quantity received (+) or removed (−)', { min: -100000, max: 100000 }), reason = str(b.reason, 'Reason');
    if (p.stock + delta < 0) throw new AppError(409, 'STOCK', 'Stock cannot go below zero (now ' + p.stock + ').');
    D.update('flower_products', id, { stock: p.stock + delta }); D.audit(ctx, 'Flower shop', id, 'Stock adjusted', { stock: p.stock }, { stock: p.stock + delta }, reason);
    sse.change('flowers', id); return productOut(D.one('SELECT * FROM flower_products WHERE id=?', id));
  });
}
/* ---------- orders ---------- */
function getCase(id) { const c = D.one('SELECT * FROM cases WHERE id=?', id); if (!c) throw new AppError(404, 'NOT_FOUND', 'Case not found'); return c; }
/** Default delivery: the ceremony (or the morgue for a viewing), one hour before the funeral. */
function defaults(c) { return { deliver_to: c.ceremony || c.funeral_home || c.cemetery || null, deliver_at: c.funeral_at ? c.funeral_at - HR : null, delivery: deliveryOptions() }; }
/** Delivery options: Elie & Sons' own van (no charge), or the supplier's scheduled / same-day delivery (fees from the settings; test values from DodoMarket's published rates). */
function deliveryOptions() { const f = D.setting('flower_delivery_fees', { scheduled: 270, same_day: 570, same_day_cutoff: '11:30' }); return [{ key: 'own', label: 'Elie & Sons van', fee: 0 }, { key: 'scheduled', label: 'Supplier — scheduled delivery (another day)', fee: f.scheduled }, { key: 'same_day', label: 'Supplier — same day (order before ' + f.same_day_cutoff + ')', fee: f.same_day, cutoff: f.same_day_cutoff }]; }
function placeOrder(ctx, caseId, b) {
  return D.tx(() => {
    const c = getCase(caseId); ctx.scope(c.branch_id, c.entity_id);
    if (['Closed', 'Cancelled'].includes(c.status)) throw new AppError(409, 'CASE_CLOSED', 'This case is ' + c.status.toLowerCase() + '.');
    const lines = (Array.isArray(b.lines) ? b.lines : []).filter(l => l && l.product_id && +l.qty > 0); if (!lines.length) throw new AppError(400, 'EMPTY', 'Choose at least one item.');
    const dflt = defaults(c), to = b.deliver_to || dflt.deliver_to; if (!to || !D.one('SELECT id FROM locations WHERE id=?', to)) throw new AppError(400, 'DELIVERY_PLACE', 'Choose where the flowers are delivered.');
    const at = b.deliver_at ? parseTime(b.deliver_at, 'delivery date and time') : dflt.deliver_at; if (!at) throw new AppError(400, 'DELIVERY_TIME', 'Choose when the flowers are delivered.');
    if (at < ctx.now) throw new AppError(400, 'PAST_DATE', 'The delivery time is in the past.');
    const opt = deliveryOptions().find(o => o.key === (b.delivery || 'own')); if (!opt) throw new AppError(400, 'DELIVERY', 'Choose a delivery option.');
    const today = localIso(ctx.now).slice(0, 10), sameDay = localIso(at).slice(0, 10) === today;
    if (opt.key === 'scheduled' && sameDay) throw new AppError(409, 'DELIVERY', 'Scheduled delivery is for another day. For today choose same-day delivery or the Elie & Sons van.');
    if (opt.key === 'same_day' && !sameDay) throw new AppError(409, 'DELIVERY', 'Same-day delivery is only for today. Choose scheduled delivery.');
    if (opt.key === 'same_day' && localIso(ctx.now).slice(11, 16) > opt.cutoff) throw new AppError(409, 'DELIVERY', 'Same-day delivery must be ordered before ' + opt.cutoff + '. Use the Elie & Sons van.');
    if (c.funeral_at && at > c.funeral_at) throw new AppError(400, 'AFTER_FUNERAL', 'The delivery is after the funeral (' + localIso(c.funeral_at).replace('T', ' ') + ').');
    const id = 'FO-' + D.nextNo('flowerorder', '', 5); let total = 0; const out = [];
    D.insert('flower_orders', { id, case_id: caseId, status: 'Ordered', deliver_to: to, deliver_at: at, card: b.card ? String(b.card).slice(0, 500) : null, note: b.note ? String(b.note).slice(0, 500) : null, total: 0, ordered_by: ctx.user.username, ordered_at: ctx.now, ordered_for: b.ordered_for ? String(b.ordered_for).slice(0, 120) : null });
    for (const l of lines) {
      const p = D.one('SELECT * FROM flower_products WHERE id=?', String(l.product_id)); if (!p || !p.active) throw new AppError(409, 'NOT_AVAILABLE', 'An item is no longer offered.');
      const qty = num(l.qty, 'quantity of ' + p.name, { min: 1, max: 500 }); if (!Number.isInteger(qty)) throw new AppError(400, 'QTY', 'Quantities must be whole numbers.');
      if (p.stock != null) { if (p.stock < qty) throw new AppError(409, 'OUT_OF_STOCK', p.name + ': only ' + p.stock + ' available.'); D.update('flower_products', p.id, { stock: p.stock - qty }); }
      else if (at < ctx.now + p.lead_hours * HR) throw new AppError(409, 'LEAD_TIME', p.name + ' is made to order and needs ' + p.lead_hours + ' h — earliest delivery ' + localIso(ctx.now + p.lead_hours * HR).replace('T', ' ') + '.');
      D.insert('flower_order_lines', { id: rid('FL'), order_id: id, product_id: p.id, name: p.name, qty, unit_price: p.price, ribbon: l.ribbon ? String(l.ribbon).slice(0, 120) : null, reserved: p.stock != null ? 1 : 0 });
      total += qty * p.price; out.push(qty + ' × ' + p.name);
    }
    total += opt.fee; D.update('flower_orders', id, { total: Math.round(total * 100) / 100, delivery: opt.key, delivery_fee: opt.fee });
    D.audit(ctx, 'Flower order', id, 'Ordered', null, { case: caseId, items: out, total, delivery: opt.key, deliver_to: to, deliver_at: at });
    N.notify({ role: 'Florist', title: 'Flower order ' + id + ' — ' + caseId, body: out.join(', ') + ' · deliver ' + localIso(at).replace('T', ' ') + ' at ' + ((D.one('SELECT name FROM locations WHERE id=?', to) || {}).name || to), prio: at - ctx.now < 6 * HR ? 'High' : 'Normal', link: 'case:' + caseId, dedupe: 'fo:' + id });
    sse.change('case', caseId); return { id, total: Math.round(total * 100) / 100 };
  });
}
function setStatus(ctx, orderId, b) {
  return D.tx(() => {
    const o = D.one('SELECT * FROM flower_orders WHERE id=?', orderId); if (!o) throw new AppError(404, 'NOT_FOUND', 'Order not found');
    const c = getCase(o.case_id); ctx.scope(c.branch_id, c.entity_id);
    const to = String(b.status || ''); if (!(NEXT[o.status] || []).includes(to)) throw new AppError(409, 'INVALID_TRANSITION', 'An order that is ' + o.status.toLowerCase() + ' cannot become ' + to.toLowerCase() + '.');
    const ch = { status: to };
    if (to === 'Cancelled') { ch.cancel_reason = str(b.reason, 'Reason for cancelling'); D.all('SELECT * FROM flower_order_lines WHERE order_id=? AND reserved=1', o.id).forEach(l => D.run('UPDATE flower_products SET stock=stock+? WHERE id=? AND stock IS NOT NULL', l.qty, l.product_id)); }
    if (to === 'Delivered') { ch.delivered_at = ctx.now; ch.delivered_by = ctx.user.username; ch.received_by = b.received_by ? String(b.received_by).slice(0, 120) : null; }
    D.update('flower_orders', o.id, ch); D.audit(ctx, 'Flower order', o.id, to, { status: o.status }, { status: to }, b.reason || b.received_by || null);
    const who = D.one('SELECT id FROM users WHERE username=?', o.ordered_by);
    if (who && ['Ready', 'Delivered', 'Cancelled'].includes(to)) N.notify({ userId: who.id, title: 'Flower order ' + o.id + ' ' + to.toLowerCase(), body: 'Case ' + o.case_id + (to === 'Cancelled' ? ' · ' + ch.cancel_reason : ''), link: 'case:' + o.case_id, dedupe: 'fos:' + o.id + ':' + to });
    sse.change('case', o.case_id); return { ok: true };
  });
}
function orderOut(o) {
  const loc = D.one('SELECT name FROM locations WHERE id=?', o.deliver_to);
  return Object.assign({}, o, { deliver_name: loc ? loc.name : o.deliver_to, lines: D.all('SELECT l.*, p.visual, p.kind, p.model_file_id, p.photo_file_id FROM flower_order_lines l LEFT JOIN flower_products p ON p.id=l.product_id WHERE l.order_id=?', o.id).map(l => Object.assign(l, { visual: visualFrom(l.visual, l.kind) })), next: NEXT[o.status] || [] });
}
function caseOrders(caseId) { const c = getCase(caseId); return { defaults: defaults(c), orders: D.all('SELECT * FROM flower_orders WHERE case_id=? ORDER BY ordered_at DESC', caseId).map(orderOut) }; }
function orders(ctx, q) {
  q = q || {}; const rows = D.all("SELECT o.*, c.branch_id, c.entity_id FROM flower_orders o JOIN cases c ON c.id=o.case_id WHERE (?='' AND o.status NOT IN ('Delivered','Cancelled')) OR (?<>'' AND o.status=?) OR (?='all') ORDER BY o.deliver_at", q.status || '', q.status || '', q.status || '', q.status || '').filter(o => ctx.inScope(o.branch_id, o.entity_id));
  return rows.map(orderOut);
}
module.exports = { deliveryOptions, KINDS, SHAPES, FLOWER_TYPES, STATUSES, catalogue, saveProduct, adjustStock, placeOrder, setStatus, caseOrders, orders, visualFrom };
/** Test catalogue (testing phase): DodoMarket's public funeral range — names, prices and types with a link to each item on
   their site; no photos or descriptions copied. Pictures are the built 3D views until Elie & Sons uploads its own photos.
   Two Elie & Sons stock items are kept so stock control can be tested. Never used in production. */
function demoCatalogue(now) {
  if (D.one('SELECT id FROM flower_products LIMIT 1')) return 0;
  const W = '#ffffff', CREAM = '#f6efd9', GREEN_W = '#eef3e6', RED = '#b3122e', DM = 'DodoMarket', U = p => 'https://dodomarket.mu/products/' + p, MTO = 4;
  const items = [
    ['Wreath crown — white', 'Wreath', 'White funeral wreath; ribbon text of your choice.', 3500, null, MTO, { flowers: [{ type: 'chrysanthemum', color: W, share: 3 }, { type: 'rose', color: CREAM, share: 1 }], ribbon: '#d9d9d9' }, DM, U('sympathy-funeral-flower-bouquet-wreath-crown')],
    ['Remembrance — spray', 'Standing spray', 'Large white funeral spray.', 4750, null, MTO, { flowers: [{ type: 'lily', color: W, share: 2 }, { type: 'gladiolus', color: W, share: 1 }], stand: true }, DM, U('sympathy-funeral-flowers-spray-remembrance')],
    ['Purity — spray', 'Standing spray', 'White funeral spray (sold out at the supplier when checked).', 3340, null, MTO, { flowers: [{ type: 'rose', color: W, share: 2 }, { type: 'lily', color: CREAM, share: 1 }], stand: true }, DM, U('sympathy-funeral-flowers-spray-purity'), 0],
    ['White spray arrangement (racquet shape)', 'Standing spray', 'White spray in a racquet shape.', 3199, null, MTO, { flowers: [{ type: 'chrysanthemum', color: W, share: 2 }, { type: 'carnation', color: W, share: 1 }], stand: true }, DM, U('funeral-flowers-white-spray-arrangement')],
    ['White cross', 'Cross', 'Cross of white flowers.', 3125, null, MTO, { flowers: [{ type: 'carnation', color: W, share: 3 }, { type: 'rose', color: W, share: 1 }], stand: true }, DM, U('sympathy-funeral-flower-bouquet-white-cross')],
    ['Bliss — bouquet', 'Bouquet', 'Sympathy bouquet.', 3070, null, MTO, { flowers: [{ type: 'rose', color: W, share: 1 }, { type: 'lily', color: W, share: 1 }], ribbon: '#c9c9c9' }, DM, U('sympathy-funeral-flower-bouquet-bliss')],
    ['Moonlight — bouquet', 'Bouquet', 'Bouquet in white tones.', 2625, null, MTO, { flowers: [{ type: 'rose', color: W, share: 2 }, { type: 'chrysanthemum', color: GREEN_W, share: 1 }], ribbon: '#d9d9d9' }, DM, U('funeral-flowers-bouquet-moonlight')],
    ['Sweet Embrace — bouquet', 'Bouquet', 'Condolence bouquet.', 1500, null, MTO, { flowers: [{ type: 'carnation', color: '#f3d1dc', share: 1 }, { type: 'rose', color: W, share: 1 }], ribbon: '#e8b4c4' }, DM, U('funeral-flowers-bouquet-sweet-embrace')],
    ['Twilight — arrangement', 'Arrangement', 'Small sympathy arrangement.', 1499, null, MTO, { flowers: [{ type: 'lily', color: W, share: 1 }, { type: 'carnation', color: LILAC_(), share: 1 }] }, DM, U('funeral-flowers-bouquet-twilight')],
    ['Peace — arrangement', 'Arrangement', 'Small white arrangement.', 1370, null, MTO, { flowers: [{ type: 'chrysanthemum', color: W, share: 1 }, { type: 'rose', color: W, share: 1 }] }, DM, U('funeral-flowers-peace')],
    ['Red anthurium arrangement', 'Arrangement', 'Mauritian red anthuriums (Elie & Sons stock, for testing stock control).', 3200, 6, 0, { flowers: [{ type: 'anthurium', color: RED, share: 1 }] }, 'Elie & Sons', null],
    ['Single long-stem rose', 'Single stems', 'One long-stem white rose for family members (Elie & Sons stock).', 150, 100, 0, { flowers: [{ type: 'rose', color: W, share: 1 }] }, 'Elie & Sons', null]
  ];
  function LILAC_() { return '#c9b8e3'; }
  items.forEach((it, i) => D.insert('flower_products', { id: 'FLW-' + String(i + 1).padStart(3, '0'), name: it[0], kind: it[1], description: it[2], price: it[3], stock: it[4], lead_hours: it[5], visual: JSON.stringify(visualFrom(it[6], it[1])), active: it[9] === 0 ? 0 : 1, created_at: now || Date.now(), supplier: it[7], supplier_url: it[8], test_data: it[7] === DM ? 1 : 0 }));
  return items.length;
}
/** Placeholder photos for the test catalogue (free Pexels photos, see server/demo/flowers/README.md), attached to items that have none. */
function demoPhotos() {
  const fs = require('fs'), path = require('path'), dir = path.join(__dirname, '..', 'demo', 'flowers'); let ids = {}; try { ids = JSON.parse(fs.readFileSync(path.join(dir, 'pexels-ids.json'), 'utf8')); } catch (e) { return 0; }
  let n = 0;
  for (const [itemId, pid] of Object.entries(ids)) {
    const p = D.one('SELECT id, photo_file_id FROM flower_products WHERE id=?', itemId), f = path.join(dir, itemId + '.jpg'); if (!p || p.photo_file_id || !fs.existsSync(f)) continue;
    const buf = fs.readFileSync(f), h = require('crypto').createHash('sha256').update(buf).digest('hex'), fp = path.join(D.dataDir, 'files', h);
    if (!fs.existsSync(fp)) fs.writeFileSync(fp, buf, { mode: 0o600 });
    const fid = 'F-DEMO-' + itemId; if (!D.one('SELECT id FROM files WHERE id=?', fid)) D.insert('files', { id: fid, sha256: h, mime: 'image/jpeg', size: buf.length, name: itemId + '.jpg', uploaded_by: 'system', uploaded_at: Date.now(), purpose: 'demo flower photo' });
    D.update('flower_products', itemId, { photo_file_id: fid, photo_credit: 'Pexels', photo_credit_url: 'https://www.pexels.com/photo/' + pid + '/' }); n++;
  }
  return n;
}
module.exports.demoCatalogue = demoCatalogue; module.exports.demoPhotos = demoPhotos;

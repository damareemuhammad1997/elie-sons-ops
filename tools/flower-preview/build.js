'use strict';
/* Builds a single, self-contained HTML preview of the flower shop module (no server, no sign-in, works offline).
   Usage: node --no-warnings tools/flower-preview/build.js <output.html> */
const fs = require('fs'), path = require('path'), os = require('os');
const ROOT = path.join(__dirname, '..', '..'), out = process.argv[2] || path.join(ROOT, 'flower-shop-preview.html');
const D = require(path.join(ROOT, 'server', 'db')); D.open(fs.mkdtempSync(path.join(os.tmpdir(), 'flprev-')));
const FL = require(path.join(ROOT, 'server', 'engine', 'flowers')); FL.demoCatalogue(Date.now());
const PHOTO_IDS = JSON.parse(fs.readFileSync(path.join(ROOT, 'server', 'demo', 'flowers', 'pexels-ids.json'), 'utf8')), photo = id => { const f = path.join(ROOT, 'server', 'demo', 'flowers', id + '.jpg'); return fs.existsSync(f) ? 'data:image/jpeg;base64,' + fs.readFileSync(f).toString('base64') : null; };
const items = FL.catalogue({ all: true }).map(p => ({ photo_data: photo(p.id), photo_credit: PHOTO_IDS[p.id] ? 'Pexels' : null, photo_credit_url: PHOTO_IDS[p.id] ? 'https://www.pexels.com/photo/' + PHOTO_IDS[p.id] + '/' : null, id: p.id, name: p.name, kind: p.kind, description: p.description, price: p.price, stock: p.stock, lead_hours: p.lead_hours, active: !!p.active, visual: p.visual, supplier: p.supplier, supplier_url: p.supplier_url, test_data: !!p.test_data }));
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/<\/script/gi, '<\\/script');
const css = fs.readFileSync(path.join(ROOT, 'public', 'erp', 'app.css'), 'utf8');
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Flower shop — module preview · Elie & Sons</title>
<style>${css}
body{background:#fff}.wrap{max-width:1240px;margin:0 auto;padding:16px}.top2{display:flex;flex-wrap:wrap;gap:10px;align-items:center;border-bottom:1px solid var(--line);padding-bottom:12px;margin-bottom:14px}.top2 h1{font:600 24px Georgia,serif;color:var(--navy);margin:0}
.fg{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}.fg .w2{grid-column:span 2}.fg .w3{grid-column:1/-1}.f{display:flex;flex-direction:column;font-size:13px;color:var(--muted);gap:3px}
.editgrid{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);gap:16px}.prev{height:420px;background:#f5f7fa;border-radius:8px}
@media(max-width:800px){.fg{grid-template-columns:1fr}.fg .w2{grid-column:1/-1}.editgrid{grid-template-columns:1fr}.prev{height:300px}}
.toast{position:fixed;bottom:18px;left:50%;transform:translateX(-50%);z-index:99;display:flex;flex-direction:column;gap:6px}</style></head>
<body><div class="wrap"><div class="top2"><h1>Elie &amp; Sons</h1><b>Flower shop — module preview</b><span class="sp"></span>
<button class="btn" data-tab="order">Order for a funeral</button><button class="btn" data-tab="orders">Florist: orders</button><button class="btn" data-tab="catalogue">Florist: catalogue</button><button class="btn" id="reset">Reset demo</button></div>
<p class="note">Preview of the flower shop module of the Operations system, with the same rules (stock reserved on order, made-to-order lead times, no delivery after the funeral, cancelling returns the stock). Data is kept in this browser only. Demo items and cases are synthetic.</p>
<div id="view"></div></div>
<div class="v3d" id="v3d" hidden><div class="v3dbox"><div class="mhead"><h2 id="v3dTitle"></h2><span class="note">In 3D: drag to turn · scroll or pinch to zoom</span><span class="sp"></span><button class="btn sm" data-close3d type="button">Close</button></div><div id="v3dCanvas" class="v3dc"></div><div id="v3dInfo" class="v3dinfo"></div></div></div>
<div class="modal" id="modal" role="dialog" aria-modal="true"><div class="mbox wide"><div class="mhead"><h2 id="mTitle"></h2><button class="btn sm" data-close type="button">Close</button></div><div id="mBody" class="mbody" style="padding:16px"></div></div></div>
<div class="toast" id="toast"></div>
<script>${read('public/shared/vendor/three/three.min.js')}</script>
<script>${read('public/shared/vendor/three/OrbitControls.js')}</script>
<script>${read('public/shared/vendor/three/GLTFLoader.js')}</script>
<script>${read('public/shared/flowers3d.js')}</script>
<script>window.__FLOWER_CATALOGUE__=${JSON.stringify(items).replace(/</g, '\\u003c')};window.__FLOWER_META__=${JSON.stringify({ kinds: FL.KINDS, shapes: FL.SHAPES, flowerTypes: FL.FLOWER_TYPES, delivery: FL.deliveryOptions() })};</script>
<script>${read('tools/flower-preview/app.js')}</script>
</body></html>`;
// --artifact: page content only (the publisher adds the document skeleton); one fixed light palette
const final = process.argv.includes('--artifact') ? html.replace(/^<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport"[^>]*>\n/, '').replace('<title>Flower shop — module preview · Elie & Sons</title>', '<title>Flower Shop Preview</title>').replace('</head>\n<body>', '').replace('</body></html>', '').replace('<style>', '<style>:root{color-scheme:light}\n') : html;
fs.writeFileSync(out, final); console.log('Wrote ' + out + ' (' + Math.round(final.length / 1024) + ' KB, ' + items.length + ' items)');

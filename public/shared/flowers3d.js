'use strict';
/* 3D visuals of floral tributes (three.js r147, served from /shared/vendor/three — no external CDN).
   A product either has an uploaded 3D model (.glb) or a visual description { shape, flowers:[{type,color,share}], ribbon, stand, size };
   the description is turned into a model here: wreath, heart, cross, casket spray, standing spray, bouquet, arrangement or single stems,
   made of roses, lilies, carnations, chrysanthemums, orchids, anthuriums, gerberas or gladioli.
   Flowers3D.view(el, product, opts) shows a model that can be turned and zoomed; Flowers3D.thumb(product) returns a still image. */
window.Flowers3D = (function () {
  let loading = null;
  function load() {
    if (window.THREE && THREE.OrbitControls && THREE.GLTFLoader) return Promise.resolve();
    if (loading) return loading;
    const add = src => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(s); });
    loading = add('/shared/vendor/three/three.min.js').then(() => Promise.all([add('/shared/vendor/three/OrbitControls.js'), add('/shared/vendor/three/GLTFLoader.js')]));
    return loading;
  }
  // deterministic random numbers so a product always looks the same
  function rng(seed) { let s = 0; for (const ch of String(seed)) s = (s * 31 + ch.charCodeAt(0)) >>> 0; s = s || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
  const mats = {};
  function mat(color, opt) { const k = color + JSON.stringify(opt || {}); if (!mats[k]) mats[k] = new THREE.MeshStandardMaterial(Object.assign({ roughness: 0.65, metalness: 0, side: THREE.DoubleSide }, opt || {}, { color: new THREE.Color(color).convertSRGBToLinear() })); return mats[k]; }
  const GREEN = '#3f6b3a', DARK_GREEN = '#2c4f2a', WOOD = '#7a5536';
  const geo = {};
  function sphere() { return geo.s || (geo.s = new THREE.SphereGeometry(1, 12, 10)); }
  function ell(color, sx, sy, sz, opt) { const m = new THREE.Mesh(sphere(), mat(color, opt)); m.scale.set(sx, sy, sz); return m; }
  function cyl(color, r, h) { const m = new THREE.Mesh(geo.c || (geo.c = new THREE.CylinderGeometry(1, 1, 1, 8)), mat(color)); m.scale.set(r, h, r); return m; }
  function shade(hex, f) { const c = new THREE.Color(hex); c.multiplyScalar(f); return '#' + c.getHexString(); }

  /* ---------- flower heads (built opening towards +Y, about 0.4 wide) ---------- */
  const HEADS = {
    rose(color) {
      const g = new THREE.Group(), inner = shade(color, 0.86);
      g.add(ell(inner, 0.07, 0.1, 0.07));
      [[5, 0.07, 0.35, 0.1], [7, 0.12, 0.7, 0.13], [9, 0.17, 1.05, 0.15]].forEach(([n, r, tilt, s], k) => {
        for (let i = 0; i < n; i++) { const a = i / n * Math.PI * 2 + k * 0.4, p = ell(k ? color : inner, s, s * 1.15, s * 0.32); p.position.set(Math.cos(a) * r, 0.02 - k * 0.025, Math.sin(a) * r); p.rotation.set(0, -a + Math.PI / 2, 0); p.rotateX(-tilt); g.add(p); }
      });
      return g;
    },
    lily(color) {
      const g = new THREE.Group();
      for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2, p = ell(i % 2 ? color : shade(color, 0.95), 0.075, 0.24, 0.02); const pv = new THREE.Group(); p.position.y = 0.22; pv.add(p); pv.rotation.set(0, a, 0); pv.rotateX(1.05); g.add(pv); }
      for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2 + 0.3, s = cyl('#c8c27a', 0.006, 0.18); s.position.set(Math.cos(a) * 0.03, 0.1, Math.sin(a) * 0.03); s.rotation.set(Math.sin(a) * 0.3, 0, -Math.cos(a) * 0.3); g.add(s); const t = ell('#b5541c', 0.018, 0.03, 0.012); t.position.set(Math.cos(a) * 0.06, 0.19, Math.sin(a) * 0.06); g.add(t); }
      return g;
    },
    carnation(color) {
      const g = new THREE.Group(), r = rng(color);
      for (let i = 0; i < 26; i++) { const a = r() * Math.PI * 2, e = 0.2 + r() * 1.1, p = ell(i % 3 ? color : shade(color, 0.9), 0.06, 0.05, 0.022); p.position.set(Math.cos(a) * Math.cos(e) * 0.13, Math.sin(e) * 0.1, Math.sin(a) * Math.cos(e) * 0.13); p.lookAt(0, -0.1, 0); g.add(p); }
      return g;
    },
    chrysanthemum(color) {
      const g = new THREE.Group();
      [[14, 0.15, 0.25], [11, 0.11, 0.7], [8, 0.07, 1.1], [5, 0.035, 1.4]].forEach(([n, r, tilt], k) => {
        for (let i = 0; i < n; i++) { const a = i / n * Math.PI * 2 + k * 0.3, p = ell(k > 2 ? shade(color, 0.9) : color, 0.018, 0.075, 0.012); const pv = new THREE.Group(); p.position.y = r; pv.add(p); pv.rotation.set(0, a, 0); pv.rotateX(Math.PI / 2 - tilt); pv.position.y = 0.02 * k; g.add(pv); }
      });
      return g;
    },
    orchid(color) {
      const g = new THREE.Group();
      [[0, 0.13, 0.13], [72, 0.11, 0.12], [144, 0.12, 0.08], [216, 0.12, 0.08], [288, 0.11, 0.12]].forEach(([deg, w, h]) => { const p = ell(color, w * 0.8, h, 0.012); const pv = new THREE.Group(); p.position.y = h * 0.9; pv.add(p); pv.rotation.set(0, 0, deg * Math.PI / 180); pv.rotateX(-0.3); g.add(pv); });
      const lip = ell('#d65c8a', 0.05, 0.06, 0.04); lip.position.set(0, -0.04, 0.04); g.add(lip); const col = ell('#f3e27a', 0.02, 0.03, 0.02); col.position.set(0, 0.02, 0.05); g.add(col);
      g.rotation.x = -Math.PI / 2; const w = new THREE.Group(); w.add(g); return w;
    },
    anthurium(color) {
      const g = new THREE.Group(), s = new THREE.Shape();
      s.moveTo(0, -0.2); s.bezierCurveTo(0.2, -0.05, 0.22, 0.14, 0.09, 0.17); s.bezierCurveTo(0.03, 0.18, 0, 0.13, 0, 0.11); s.bezierCurveTo(0, 0.13, -0.03, 0.18, -0.09, 0.17); s.bezierCurveTo(-0.22, 0.14, -0.2, -0.05, 0, -0.2);
      const sp = new THREE.Mesh(new THREE.ShapeGeometry(s, 10), mat(color, { roughness: 0.22 })); sp.rotation.x = -Math.PI / 2 + 0.25; g.add(sp);
      const sx = cyl('#efe0a0', 0.013, 0.11); sx.position.set(0, 0.045, 0.0); sx.rotation.x = -0.75; g.add(sx);
      return g;
    },
    gerbera(color) {
      const g = new THREE.Group();
      for (let i = 0; i < 22; i++) { const a = i / 22 * Math.PI * 2, p = ell(color, 0.028, 0.11, 0.008); const pv = new THREE.Group(); p.position.y = 0.12; pv.add(p); pv.rotation.set(0, a, 0); pv.rotateX(Math.PI / 2 - 0.15); g.add(pv); }
      const c = ell('#3b2a1a', 0.07, 0.025, 0.07); c.position.y = 0.01; g.add(c); return g;
    },
    gladiolus(color) {
      const g = new THREE.Group(), stem = cyl(GREEN, 0.012, 0.9); stem.position.y = 0.45; g.add(stem);
      for (let i = 0; i < 7; i++) { const f = HEADS.lily(color); f.scale.setScalar(0.55 - i * 0.04); f.position.set(i % 2 ? 0.05 : -0.05, 0.15 + i * 0.11, 0.03); f.rotation.x = Math.PI / 2 - 0.3; g.add(f); }
      return g;
    }
  };
  function leaf(scale) { const l = ell(GREEN, 0.07 * scale, 0.2 * scale, 0.012); return l; }
  function leafOut(scale, x, y, z, droop) { const w = new THREE.Group(), l = ell(GREEN, 0.06 * scale, 0.01, 0.17 * scale); l.position.z = 0.15 * scale; w.add(l); w.position.set(x, y, z); w.lookAt(x * 3, y - (droop == null ? 0.35 : droop) * Math.hypot(x, z) * 2, z * 3); return w; }
  function orient(o, normal) { o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal.clone().normalize()); }
  function picker(v, r) { const list = []; v.flowers.forEach(f => { for (let i = 0; i < f.share; i++) list.push(f); }); return () => list[Math.floor(r() * list.length)]; }
  function head(f, scale) { const h = (HEADS[f.type] || HEADS.rose)(f.color); h.scale.multiplyScalar(scale); return h; }

  /* ---------- arrangements ---------- */
  function easel(group, top) { const e = new THREE.Group(); [[-0.45, 0.25], [0.45, 0.25], [0, -0.5]].forEach(([x, z]) => { const l = cyl(WOOD, 0.025, top + 0.2); l.position.set(x * 0.8, (top + 0.2) / 2 - 0.1, z * 0.5 - 0.12); l.rotation.set(z < 0 ? -0.25 : 0.08, 0, -x * 0.12); e.add(l); }); group.add(e); }
  function flatFill(group, pts, pick, r, scale, z) { pts.forEach(p => { const h = head(pick(), scale * (0.85 + r() * 0.3)); h.position.set(p.x, p.y, (z || 0) + r() * 0.04); orient(h, new THREE.Vector3((r() - 0.5) * 0.4, (r() - 0.5) * 0.4, 1)); group.add(h); }); }
  const BUILD = {
    bouquet(v, r) {
      const g = new THREE.Group(), pick = picker(v, r), N = 20;
      for (let i = 0; i < N; i++) { const t = i / N, phi = Math.acos(1 - t * 0.55), th = i * 2.399, n = new THREE.Vector3(Math.sin(phi) * Math.cos(th), Math.cos(phi), Math.sin(phi) * Math.sin(th)); const h = head(pick(), 0.9 + r() * 0.2); h.position.copy(n.clone().multiplyScalar(0.42)).add(new THREE.Vector3(0, 1.05, 0)); orient(h, n); g.add(h); const s = cyl(GREEN, 0.012, 0.8); s.position.copy(h.position.clone().add(new THREE.Vector3(0, 0.3, 0)).multiplyScalar(0.5)); s.lookAt(h.position); s.rotateX(Math.PI / 2); g.add(s); }
      for (let i = 0; i < 9; i++) { const a = i / 9 * Math.PI * 2 + 0.2; g.add(leafOut(1.3, Math.cos(a) * 0.38, 0.9, Math.sin(a) * 0.38, 0.25)); }
      const wrap = new THREE.Mesh(new THREE.ConeGeometry(0.48, 0.95, 28, 1, true), mat('#efe6d3', { roughness: 0.9 })); wrap.rotation.x = Math.PI; wrap.position.y = 0.55; g.add(wrap);
      const rib = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.025, 8, 24), mat(v.ribbon || '#c9c9c9', { roughness: 0.35 })); rib.rotation.x = Math.PI / 2; rib.position.y = 0.3; g.add(rib);
      return g;
    },
    wreath(v, r) {
      const g = new THREE.Group(), pick = picker(v, r), R = 0.85, ring = new THREE.Mesh(new THREE.TorusGeometry(R, 0.17, 12, 48), mat(DARK_GREEN)); g.add(ring);
      for (let i = 0; i < 34; i++) { const a = i / 34 * Math.PI * 2, rr = R + (i % 2 ? 0.08 : -0.08), h = head(pick(), 0.85 + r() * 0.2); h.position.set(Math.cos(a) * rr, Math.sin(a) * rr, 0.14); orient(h, new THREE.Vector3(Math.cos(a) * 0.35 * (i % 2 ? 1 : -1), Math.sin(a) * 0.35 * (i % 2 ? 1 : -1), 1)); g.add(h); }
      for (let i = 0; i < 16; i++) { const a = i / 16 * Math.PI * 2, l = leaf(1.4); l.position.set(Math.cos(a) * (R + 0.2), Math.sin(a) * (R + 0.2), 0); l.rotation.z = a - Math.PI / 2; g.add(l); }
      if (v.ribbon) { const b = ell(v.ribbon, 0.2, 0.09, 0.04, { roughness: 0.35 }); b.position.set(0, -R, 0.28); g.add(b); }
      return stand(g, v, 1.3);
    },
    heart(v, r) {
      const g = new THREE.Group(), pick = picker(v, r), out = [];
      for (let t = 0; t < Math.PI * 2; t += 0.05) out.push(new THREE.Vector2(16 * Math.pow(Math.sin(t), 3) * 0.06, (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) * 0.06));
      const shape = new THREE.Shape(out), base = new THREE.Mesh(new THREE.ShapeGeometry(shape, 24), mat(DARK_GREEN)); base.scale.setScalar(1.06); base.position.z = -0.02; g.add(base);
      const inside = (x, y) => { let c = false; for (let i = 0, j = out.length - 1; i < out.length; j = i++) if (((out[i].y > y) !== (out[j].y > y)) && (x < (out[j].x - out[i].x) * (y - out[i].y) / (out[j].y - out[i].y) + out[i].x)) c = !c; return c; };
      const pts = []; for (let y = -1.05; y < 0.75; y += 0.17) for (let x = -1.0; x < 1.0; x += 0.17) { const xx = x + ((Math.round(y / 0.17) % 2) ? 0.085 : 0); if (inside(xx, y)) pts.push({ x: xx, y }); }
      flatFill(g, pts, pick, r, 0.85, 0.06); return stand(g, v, 1.4);
    },
    cross(v, r) {
      const g = new THREE.Group(), pick = picker(v, r), pts = [];
      for (let y = -1.2; y <= 1.0; y += 0.16) for (const x of [-0.08, 0.08]) pts.push({ x, y });
      for (let x = -0.62; x <= 0.62; x += 0.16) if (Math.abs(x) > 0.15) for (const y of [0.42, 0.58]) pts.push({ x, y });
      const v2 = { flowers: v.flowers.slice(0, 1).map(f => Object.assign({}, f, { share: 1 })) };
      const bar1 = new THREE.Mesh(new THREE.BoxGeometry(0.34, 2.5, 0.08), mat(DARK_GREEN)), bar2 = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.34, 0.08), mat(DARK_GREEN)); bar1.position.y = -0.1; bar2.position.y = 0.5; g.add(bar1, bar2);
      flatFill(g, pts, picker(v2, r), r, 0.7, 0.06);
      const accent = v.flowers[1] || v.flowers[0]; for (let i = 0; i < 6; i++) { const h = head(accent, 1); h.position.set((r() - 0.5) * 0.35, 0.5 + (r() - 0.5) * 0.3, 0.2); orient(h, new THREE.Vector3(0, 0, 1)); g.add(h); }
      return stand(g, v, 1.5);
    },
    casket(v, r) {
      const g = new THREE.Group(), pick = picker(v, r);
      const lid = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.1, 1.05), mat(WOOD, { roughness: 0.45 })); lid.position.y = -0.05; g.add(lid);
      const base = ell(DARK_GREEN, 1.15, 0.12, 0.33); base.position.y = 0.06; g.add(base);
      for (let i = 0; i < 48; i++) { const u = r() * 2 - 1, w = r() * 2 - 1; if (u * u + w * w > 1) { i--; continue; } const x = u * 1.15, z = w * 0.34, y = 0.08 + Math.sqrt(Math.max(0, 1 - u * u - w * w)) * 0.32; const h = head(pick(), 0.85 + r() * 0.25); h.position.set(x, y, z); orient(h, new THREE.Vector3(u * 0.6, 1, w * 1.2)); g.add(h); }
      for (let i = 0; i < 14; i++) { const s = i < 7 ? -1 : 1, l = leaf(1.6); l.position.set(s * (1.15 + r() * 0.2), 0.12, (r() - 0.5) * 0.5); l.rotation.set(Math.PI / 2, 0, s * (Math.PI / 2) + (r() - 0.5) * 0.8); g.add(l); }
      return g;
    },
    spray(v, r) {
      const g = new THREE.Group(), pick = picker(v, r), pts = [];
      for (let y = -1.1; y < 0.9; y += 0.17) { const w = y > 0 ? 0.75 * Math.sqrt(1 - Math.pow(y / 0.95, 2)) + 0.1 : 0.85 * (1 + y / 1.15); for (let x = -w; x <= w; x += 0.17) pts.push({ x, y }); }
      const back = ell(DARK_GREEN, 0.75, 1.05, 0.06); back.position.set(0, -0.1, -0.02); g.add(back);
      const spikes = v.flowers.filter(f => f.type === 'gladiolus'); const v2 = Object.assign({}, v, { flowers: v.flowers.filter(f => f.type !== 'gladiolus') }); if (!v2.flowers.length) v2.flowers = v.flowers;
      flatFill(g, pts, picker(v2, r), r, 0.8, 0.06);
      spikes.forEach(f => { for (let i = 0; i < 5; i++) { const s = HEADS.gladiolus(f.color); s.position.set((i - 2) * 0.22, 0.6, 0.05); s.rotation.z = (i - 2) * -0.18; g.add(s); } });
      return stand(g, v, 1.5);
    },
    arrangement(v, r) {
      const g = new THREE.Group(), pick = picker(v, r);
      const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.4, 0.35, 28), mat('#ede7dc', { roughness: 0.5 })); pot.position.y = 0.17; g.add(pot);
      const N = v.flowers.some(f => f.type === 'anthurium' || f.type === 'orchid') ? 11 : 16;
      for (let i = 0; i < N; i++) { const t = i / N, phi = Math.acos(1 - t * 0.7), th = i * 2.399, n = new THREE.Vector3(Math.sin(phi) * Math.cos(th), Math.cos(phi), Math.sin(phi) * Math.sin(th)); const h = head(pick(), 1.05); h.position.copy(n.clone().multiplyScalar(0.42)).add(new THREE.Vector3(0, 0.42, 0)); h.position.y += (1 - t) * 0.25; orient(h, n); g.add(h); }
      for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2 + 0.2; g.add(leafOut(1.5, Math.cos(a) * 0.42, 0.38, Math.sin(a) * 0.42, 0.45)); }
      return g;
    },
    stems(v, r) {
      const g = new THREE.Group(), f = v.flowers[0];
      for (let i = 0; i < Math.min(3, v.flowers.length || 1); i++) { const s = new THREE.Group(), st = cyl(GREEN, 0.012, 1.4); st.position.y = 0.7; s.add(st); const h = head(v.flowers[i] || f, 1.2); h.position.set(0, 1.42, 0.04); h.rotation.x = 0.95; s.add(h); const l = leaf(1.5); l.position.set(0.08, 0.8, 0); l.rotation.z = -0.6; s.add(l); s.rotation.z = (i - 0.5) * 0.25; g.add(s); }
      return g;
    }
  };
  function stand(g, v, top) { if (!v.stand) return g; const w = new THREE.Group(); g.position.y = top; w.add(g); easel(w, top); return w; }
  function build(product) { const v = product.visual || {}, r = rng(product.id || product.name || 'x'), g = (BUILD[v.shape] || BUILD.bouquet)(v, r); g.scale.multiplyScalar(v.size || 1); return g; }

  /* ---------- scene ---------- */
  function scene() {
    const s = new THREE.Scene(); s.background = new THREE.Color('#f5f7fa');
    s.add(new THREE.HemisphereLight(0xffffff, 0x6b7a6b, 0.75)); const d = new THREE.DirectionalLight(0xffffff, 0.85); d.position.set(2.5, 4, 3.5); s.add(d); const f = new THREE.DirectionalLight(0xffffff, 0.35); f.position.set(-3, 1.5, -2); s.add(f);
    return s;
  }
  function fit(camera, obj, controls) { const box = new THREE.Box3().setFromObject(obj), c = box.getCenter(new THREE.Vector3()), sz = box.getSize(new THREE.Vector3()), r = sz.length() / 2, flat = sz.y < sz.x * 0.5; const dir = new THREE.Vector3(0.12, flat ? 0.5 : 0.16, 1).normalize(), fov = Math.min(camera.fov, camera.fov * camera.aspect), dist = r / Math.sin(fov * Math.PI / 360) * 0.92; camera.position.copy(c).add(dir.multiplyScalar(dist)); camera.near = r / 50; camera.far = r * 40; camera.updateProjectionMatrix(); camera.lookAt(c); if (controls) { controls.target.copy(c); controls.update(); } }
  async function model(product, fetchFile) {
    if (product.model_url) { const gltf = await new Promise((res, rej) => new THREE.GLTFLoader().load(product.model_url, res, undefined, rej)); return gltf.scene; }
    if (product.model_file_id && fetchFile) {
      const blob = await fetchFile(product.model_file_id), url = URL.createObjectURL(blob);
      try { const gltf = await new Promise((res, rej) => new THREE.GLTFLoader().load(url, res, undefined, rej)); return gltf.scene; } finally { setTimeout(() => URL.revokeObjectURL(url), 5000); }
    }
    return build(product);
  }
  /** Interactive view (drag to turn, scroll or pinch to zoom). Returns a function that frees the view. */
  async function view(el, product, opts) {
    opts = opts || {}; await load();
    const w = el.clientWidth || 480, h = el.clientHeight || 380, renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1)); renderer.setSize(w, h); renderer.outputEncoding = THREE.sRGBEncoding; el.innerHTML = ''; el.appendChild(renderer.domElement);
    const sc = scene(), cam = new THREE.PerspectiveCamera(38, w / h, 0.01, 100), obj = await model(product, opts.fetchFile); sc.add(obj);
    const ctl = new THREE.OrbitControls(cam, renderer.domElement); ctl.enableDamping = true; ctl.autoRotate = opts.autoRotate !== false; ctl.autoRotateSpeed = 1.6; fit(cam, obj, ctl);
    let alive = true; renderer.domElement.addEventListener('pointerdown', () => { ctl.autoRotate = false; });
    const loop = () => { if (!alive) return; ctl.update(); renderer.render(sc, cam); requestAnimationFrame(loop); }; loop();
    return () => { alive = false; ctl.dispose(); renderer.dispose(); el.innerHTML = ''; };
  }
  let thumbR = null; const thumbs = {};
  /** Still image of the model (cached), for the catalogue cards. */
  async function thumb(product, opts) {
    opts = opts || {}; const key = (product.id || '') + '|' + (product.model_file_id || product.model_url || '') + '|' + JSON.stringify(product.visual || {});
    if (thumbs[key]) return thumbs[key];
    await load();
    if (!thumbR) { thumbR = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); thumbR.setPixelRatio(2); thumbR.setSize(300, 240); thumbR.outputEncoding = THREE.sRGBEncoding; }
    const sc = scene(), cam = new THREE.PerspectiveCamera(36, 300 / 240, 0.01, 100), obj = await model(product, opts.fetchFile); sc.add(obj); fit(cam, obj); thumbR.render(sc, cam);
    return (thumbs[key] = thumbR.domElement.toDataURL('image/png'));
  }
  return { load, view, thumb };
})();

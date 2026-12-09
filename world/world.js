/**
 * BONK website: the app's "Your world" globe, rebuilt for the browser with a plain 2D canvas
 * (no Skia / WebAssembly). Same projection, colours and motion as src/features/geo/Globe.tsx:
 * idle spin, drag with a short glide, pinch / trackpad zoom, tap a country to fly there and drop
 * a pin, then stamp it into a demo passport. Demo only: nothing is saved, nothing is sent.
 */
(() => {
  'use strict';
  const root = document.getElementById('world');
  if (!root) return;
  const T = JSON.parse(root.dataset.t);
  const LANG = document.documentElement.lang || 'en';

  const RAD = Math.PI / 180;
  const DEG = 180 / Math.PI;
  const MIN_ZOOM = 0.85;
  const MAX_ZOOM = 5;
  const MAX_LAT = 68;
  const FLY_MS = 1200;
  const SPIN = 4; // degrees per second
  const LAND = '#2C2244';
  const GOLD = '#F2C97D';
  const HEAT = ['#6E41C9', '#B330CC', '#FF4FA3'];
  const INKS = ['#FF9BD2', '#9D8CFF', '#F0459E'];

  const reducedQ = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reduced = reducedQ.matches;
  reducedQ.addEventListener?.('change', (e) => (reduced = e.matches));

  const $ = (s) => root.querySelector(s);
  const stage = $('.w-stage');
  const canvas = $('canvas');
  const ctx = canvas.getContext('2d');
  const pinEl = $('.w-pin');
  const card = $('.w-card');
  const scoreN = $('.w-score-n');
  const scoreWord = $('.w-score-word');
  const legend = $('.w-legend');
  const hint = $('.w-hint');
  const book = $('.w-stamps');
  const search = $('.w-search input');
  const loading = $('.w-loading');

  const plural = (n, f) => (n === 1 ? f[0] : f[1]).replace('#', fmtNum(n));
  const fmtNum = (n) => new Intl.NumberFormat(LANG).format(n);
  const compact = (n) => new Intl.NumberFormat(LANG, { notation: 'compact', maximumFractionDigits: 1 }).format(n);
  // Windows has no flag emoji, so flags are small images (flagcdn.com); a broken one just hides.
  const flagOf = (code, cls = 'flag') => `<img class="${cls}" src="https://flagcdn.com/${code.toLowerCase()}.svg" alt="" loading="lazy" onerror="this.remove()">`;
  const nameOf = (code) => T.names[code] || code;
  const fill = (s, v) => s.replace(/\{(\w+)\}/g, (_, k) => v[k]);
  const buzz = (p) => { try { navigator.vibrate?.(p); } catch { /* not supported */ } };

  // ---------- Geometry ----------
  let countries = [];
  let byCode = new Map();
  let graticule = [];
  let TOTAL = 0;
  const perContinent = new Map();

  function toVec(lon, lat) {
    const l = lon * RAD, p = lat * RAD, c = Math.cos(p);
    return [c * Math.cos(l), c * Math.sin(l), Math.sin(p)];
  }
  function ringOf(deg) {
    const v = new Float32Array((deg.length / 2) * 3);
    let sx = 0, sy = 0, sz = 0;
    for (let i = 0, j = 0; i < deg.length; i += 2, j += 3) {
      const [x, y, z] = toVec(deg[i], deg[i + 1]);
      v[j] = x; v[j + 1] = y; v[j + 2] = z;
      sx += x; sy += y; sz += z;
    }
    const n = Math.hypot(sx, sy, sz) || 1;
    const cx = sx / n, cy = sy / n, cz = sz / n;
    let minDot = 1;
    for (let i = 0; i < v.length; i += 3) minDot = Math.min(minDot, v[i] * cx + v[i + 1] * cy + v[i + 2] * cz);
    const sr = Math.sin(Math.min(Math.PI / 2, Math.acos(Math.max(-1, Math.min(1, minDot)))));
    return { v, cx, cy, cz, sr };
  }
  function boxOf(deg) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < deg.length; i += 2) {
      x0 = Math.min(x0, deg[i]); x1 = Math.max(x1, deg[i]);
      y0 = Math.min(y0, deg[i + 1]); y1 = Math.max(y1, deg[i + 1]);
    }
    return [x0, y0, x1, y1];
  }
  function buildGraticule() {
    const lines = [];
    for (let lat = -60; lat <= 60; lat += 30) {
      const l = [];
      for (let lon = -180; lon <= 180; lon += 5) l.push(...toVec(lon, lat));
      lines.push(l);
    }
    for (let lon = -180; lon < 180; lon += 30) {
      const l = [];
      for (let lat = -85; lat <= 85; lat += 5) l.push(...toVec(lon, lat));
      lines.push(l);
    }
    return lines;
  }
  function inRing(r, x, y) {
    let inside = false;
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      const xi = r[i], yi = r[i + 1], xj = r[j], yj = r[j + 1];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function countryAt(lon, lat, slop) {
    let near, nearD = Infinity;
    for (const c of countries) {
      for (let i = 0; i < c.deg.length; i++) {
        const [x0, y0, x1, y1] = c.boxes[i];
        if (lon >= x0 && lon <= x1 && lat >= y0 && lat <= y1 && inRing(c.deg[i], lon, lat)) return c.code;
        if (slop > 0 && (x1 - x0) * (y1 - y0) < 30) {
          const d = Math.hypot(Math.max(x0 - lon, 0, lon - x1), Math.max(y0 - lat, 0, lat - y1));
          if (d <= slop && d < nearD) { near = c.code; nearD = d; }
        }
      }
    }
    return near;
  }
  function spanDeg(code) {
    const c = byCode.get(code);
    if (!c) return 30;
    let best = 0;
    for (const [x0, y0, x1, y1] of c.boxes) best = Math.max(best, Math.min(x1 - x0, 120) * Math.cos(((y0 + y1) / 2) * RAD), y1 - y0);
    return Math.max(best, 1);
  }

  // ---------- View state ----------
  const view = { lon: 15, lat: 22, zoom: 1, vLon: 0, vLat: 0 };
  let W = 0, H = 0, dpr = 1;
  let baseR = 100, cx = 0, cy = 0;
  let target = { cx: 0, cy: 0, R: 100 };
  let idle = 0;
  let fly = null;
  let selected;
  const heat = new Map();
  let groups = { land: [], lit: [[], [], []], sel: [] };
  let stars = [];
  let visible = true;
  let running = false;

  function regroup() {
    const land = [], lit = [[], [], []], sel = [];
    for (const c of countries) {
      if (c.code === selected) sel.push(...c.rings);
      const n = heat.get(c.code) || 0;
      if (n <= 0) land.push(...c.rings);
      else lit[n >= 4 ? 2 : n >= 2 ? 1 : 0].push(...c.rings);
    }
    groups = { land, lit, sel };
  }

  function layout() {
    const r = stage.getBoundingClientRect();
    W = r.width; H = r.height;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
    stars = Array.from({ length: Math.round((W * H) / 9000) }, (_, i) => [hash01(i) * W, hash01(i + 500) * H, 0.4 + hash01(i + 900) * 0.6]);
    refocus(true);
  }
  /** Centre the globe in the space left between the header and the card. */
  function refocus(instant) {
    const open = card.classList.contains('open');
    const head = 24;
    const bottom = open ? card.offsetHeight + 32 : 24;
    const right = 0;
    const R = Math.max(80, Math.min((W - right) * 0.46, (H - head - bottom) * 0.5 - 8));
    target = { cx: (W - right) / 2, cy: head + (H - head - bottom) / 2, R };
    if (instant || reduced) { cx = target.cx; cy = target.cy; baseR = target.R; }
  }
  function hash01(i) {
    const x = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
    return x - Math.floor(x);
  }

  // ---------- Drawing ----------
  function ringsPath(rings, R) {
    const p = new Path2D();
    const cl = Math.cos(view.lon * RAD), sl = Math.sin(view.lon * RAD);
    const cp = Math.cos(view.lat * RAD), sp = Math.sin(view.lat * RAD);
    const vx = cp * cl, vy = cp * sl, vz = sp;
    for (const ring of rings) {
      if (ring.cx * vx + ring.cy * vy + ring.cz * vz < -ring.sr - 0.02) continue;
      const v = ring.v;
      let front = false;
      for (let i = 0; i < v.length; i += 3) if (v[i] * vx + v[i + 1] * vy + v[i + 2] * vz > 0) { front = true; break; }
      if (!front) continue;
      for (let i = 0; i < v.length; i += 3) {
        const x1 = v[i] * cl + v[i + 1] * sl;
        let sx = -v[i] * sl + v[i + 1] * cl;
        const z1 = v[i + 2];
        const d = x1 * cp + z1 * sp;
        let up = -x1 * sp + z1 * cp;
        if (d < 0) { const n = Math.hypot(sx, up) || 1; sx /= n; up /= n; }
        const px = cx + sx * R, py = cy - up * R;
        if (i === 0) p.moveTo(px, py); else p.lineTo(px, py);
      }
      p.closePath();
    }
    return p;
  }
  function linesPath(lines, R) {
    const p = new Path2D();
    const cl = Math.cos(view.lon * RAD), sl = Math.sin(view.lon * RAD);
    const cp = Math.cos(view.lat * RAD), sp = Math.sin(view.lat * RAD);
    for (const v of lines) {
      let pen = false;
      for (let i = 0; i < v.length; i += 3) {
        const x1 = v[i] * cl + v[i + 1] * sl;
        const sx = -v[i] * sl + v[i + 1] * cl;
        const d = x1 * cp + v[i + 2] * sp;
        const up = -x1 * sp + v[i + 2] * cp;
        if (d < 0) { pen = false; continue; }
        if (pen) p.lineTo(cx + sx * R, cy - up * R); else p.moveTo(cx + sx * R, cy - up * R);
        pen = true;
      }
    }
    return p;
  }
  function radial(x, y, r, colors, stops) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    colors.forEach((c, i) => g.addColorStop(stops ? stops[i] : i / (colors.length - 1), c));
    return g;
  }

  function draw() {
    const R = baseR * view.zoom;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    ctx.fillStyle = 'rgba(230,220,255,0.45)';
    for (const [x, y, s] of stars) { ctx.beginPath(); ctx.arc(x, y, 0.8 * s + 0.2, 0, Math.PI * 2); ctx.fill(); }

    // Atmosphere
    const gR = R * 1.16;
    ctx.fillStyle = radial(cx, cy, gR, ['rgba(0,0,0,0)', 'rgba(0,0,0,0)', 'rgba(170,120,255,0.32)', 'rgba(170,120,255,0)'], [0, 0.86, 0.9, 1]);
    ctx.beginPath(); ctx.arc(cx, cy, gR, 0, Math.PI * 2); ctx.fill();

    // Ocean
    const lx = cx - R * 0.38, ly = cy - R * 0.42, lr = R * 1.55;
    ctx.fillStyle = radial(lx, ly, lr, ['#2A1D48', '#160F28', '#0A0712']);
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fill();

    ctx.lineJoin = 'round';
    ctx.lineWidth = 0.7;
    ctx.strokeStyle = 'rgba(183,156,255,0.13)';
    ctx.stroke(linesPath(graticule, R));

    const land = ringsPath(groups.land, R);
    const lit = groups.lit.map((g) => ringsPath(g, R));
    ctx.fillStyle = LAND; ctx.fill(land);
    lit.forEach((p, i) => { ctx.fillStyle = HEAT[i]; ctx.fill(p); });
    ctx.lineWidth = 0.5; ctx.strokeStyle = 'rgba(11,8,17,0.85)'; ctx.stroke(land);
    ctx.lineWidth = 0.6;
    lit.forEach((p, i) => { ctx.strokeStyle = i === 2 ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.18)'; ctx.stroke(p); });

    if (groups.sel.length) {
      const sel = ringsPath(groups.sel, R);
      ctx.save();
      ctx.globalAlpha = 0.45; ctx.lineWidth = 7; ctx.strokeStyle = GOLD;
      ctx.shadowColor = GOLD; ctx.shadowBlur = 12;
      ctx.stroke(sel);
      ctx.restore();
      ctx.globalAlpha = 0.9; ctx.fillStyle = GOLD; ctx.fill(sel); ctx.globalAlpha = 1;
      ctx.lineWidth = 1.2; ctx.strokeStyle = '#FFF4DD'; ctx.stroke(sel);
    }

    // Light from the top-left, shade toward the bottom-right
    ctx.fillStyle = radial(lx, ly, lr, ['rgba(255,255,255,0.10)', 'rgba(255,255,255,0)', 'rgba(5,3,10,0.55)'], [0, 0.45, 1]);
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(200,180,255,0.35)';
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();

    placePin(R);
  }

  function placePin(R) {
    const c = selected && byCode.get(selected);
    if (!c) { pinEl.style.opacity = 0; return; }
    const [px, py, pz] = toVec(c.lon, c.lat);
    const cl = Math.cos(view.lon * RAD), sl = Math.sin(view.lon * RAD);
    const cp = Math.cos(view.lat * RAD), sp = Math.sin(view.lat * RAD);
    const x1 = px * cl + py * sl;
    const sx = -px * sl + py * cl;
    const d = x1 * cp + pz * sp;
    const up = -x1 * sp + pz * cp;
    pinEl.style.opacity = Math.max(0, Math.min(1, (d - 0.1) * 5));
    pinEl.style.transform = `translate(${cx + sx * R}px, ${cy - up * R}px)`;
  }

  // ---------- Motion ----------
  /** cubic-bezier(0.65, 0, 0.2, 1), the app's fly easing. */
  function ease(t) {
    const x1 = 0.65, y1 = 0, x2 = 0.2, y2 = 1;
    const bx = (s) => 3 * x1 * s * (1 - s) ** 2 + 3 * x2 * s * s * (1 - s) + s ** 3;
    const by = (s) => 3 * y1 * s * (1 - s) ** 2 + 3 * y2 * s * s * (1 - s) + s ** 3;
    let lo = 0, hi = 1, s = t;
    for (let i = 0; i < 24; i++) { s = (lo + hi) / 2; if (bx(s) < t) lo = s; else hi = s; }
    return by(s);
  }
  const lonDelta = (a, b) => ((((b - a) % 360) + 540) % 360) - 180;

  function flyTo(tLon, tLat, tZoom) {
    view.vLon = view.vLat = 0;
    const start = { lon: view.lon, lat: view.lat, z: view.zoom };
    const dLon = lonDelta(start.lon, tLon);
    const lat = Math.max(-MAX_LAT, Math.min(MAX_LAT, tLat));
    const turn = Math.hypot(dLon * Math.cos(((start.lat + lat) / 2) * RAD), lat - start.lat);
    const dip = reduced ? 0 : Math.min(0.9, (turn / 180) * Math.max(start.z, tZoom) * 0.7);
    fly = { t0: performance.now(), start, dLon, lat, z: tZoom, dip };
    kick();
  }

  let last = 0;
  function tick(now) {
    const dt = Math.min(64, last ? now - last : 16);
    last = now;
    if (fly) {
      const p = reduced ? 1 : Math.min(1, (now - fly.t0) / FLY_MS);
      const e = ease(p);
      const a = fly.start;
      view.lon = a.lon + fly.dLon * e;
      view.lat = a.lat + (fly.lat - a.lat) * e;
      view.zoom = Math.exp(Math.log(a.z) + (Math.log(fly.z) - Math.log(a.z)) * e - fly.dip * Math.sin(Math.PI * e));
      if (p >= 1) fly = null;
    } else if (!dragging) {
      if (view.vLon || view.vLat) {
        const k = Math.pow(0.985, dt);
        view.vLon *= k; view.vLat *= k;
        view.lon += (view.vLon * dt) / 1000;
        view.lat = Math.max(-MAX_LAT, Math.min(MAX_LAT, view.lat + (view.vLat * dt) / 1000));
        if (Math.abs(view.vLon) < 0.5 && Math.abs(view.vLat) < 0.5) view.vLon = view.vLat = 0;
      }
      idle += dt;
      if (!selected && !reduced && idle > 2500) view.lon += (SPIN * dt) / 1000;
    }
    // Ease the centre and size when the card opens or closes (≈320 ms).
    const k = reduced ? 1 : 1 - Math.pow(0.001, dt / 320);
    cx += (target.cx - cx) * k;
    cy += (target.cy - cy) * k;
    baseR += (target.R - baseR) * k;
    draw();
    if (visible && !document.hidden) requestAnimationFrame(tick);
    else { running = false; last = 0; }
  }
  function kick() {
    if (running || !visible || document.hidden) return;
    running = true;
    requestAnimationFrame(tick);
  }

  // ---------- Gestures ----------
  const pointers = new Map();
  let dragging = false;
  let pinchD = 0;
  let downAt = null;
  let lastMove = 0;

  function stopMotion() { fly = null; view.vLon = view.vLat = 0; idle = 0; }

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, t: e.timeStamp });
    stopMotion();
    dragging = true;
    if (pointers.size === 1) downAt = { x: e.clientX, y: e.clientY, t: e.timeStamp };
    else { downAt = null; pinchD = pinchDistance(); }
    kick();
  });
  canvas.addEventListener('pointermove', (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y, dts = Math.max(1, e.timeStamp - p.t);
    p.x = e.clientX; p.y = e.clientY; p.t = e.timeStamp;
    lastMove = e.timeStamp;
    idle = 0;
    const R = baseR * view.zoom;
    if (pointers.size === 1) {
      view.lon -= (dx / R) * DEG;
      view.lat = Math.max(-MAX_LAT, Math.min(MAX_LAT, view.lat + (dy / R) * DEG));
      // Smoothed velocity in degrees per second, for the glide on release.
      view.vLon = view.vLon * 0.6 + ((-dx / R) * DEG * 1000 / dts) * 0.4;
      view.vLat = view.vLat * 0.6 + (((dy / R) * DEG * 1000) / dts) * 0.4;
    } else if (pointers.size === 2) {
      const d = pinchDistance();
      if (pinchD) view.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, view.zoom * (d / pinchD)));
      pinchD = d;
    }
  });
  function release(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (pointers.size) { pinchD = pinchDistance(); return; }
    dragging = false;
    idle = 0;
    if (downAt && e.type === 'pointerup' && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) < 10 && e.timeStamp - downAt.t < 600) {
      view.vLon = view.vLat = 0;
      tapAt(e.clientX, e.clientY);
    } else if (reduced || e.timeStamp - lastMove > 80) {
      // Reduced motion, or the finger stopped before lifting: no glide.
      view.vLon = view.vLat = 0;
    }
    downAt = null;
  }
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', (e) => { view.vLon = view.vLat = 0; release(e); });
  function pinchDistance() {
    const [a, b] = [...pointers.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  }
  // Trackpad pinch (and ctrl + wheel). A plain wheel still scrolls the page.
  canvas.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    stopMotion();
    view.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, view.zoom * Math.exp(-e.deltaY * 0.01)));
    kick();
  }, { passive: false });

  function tapAt(clientX, clientY) {
    const r = canvas.getBoundingClientRect();
    const R = baseR * view.zoom;
    const sx = (clientX - r.left - cx) / R;
    const up = (cy - (clientY - r.top)) / R;
    const q = sx * sx + up * up;
    if (q > 1) return;
    const d = Math.sqrt(1 - q);
    const cl = Math.cos(view.lon * RAD), sl = Math.sin(view.lon * RAD);
    const cp = Math.cos(view.lat * RAD), sp = Math.sin(view.lat * RAD);
    const x1 = d * cp - up * sp;
    const z1 = d * sp + up * cp;
    const px = x1 * cl - sx * sl;
    const py = x1 * sl + sx * cl;
    const code = countryAt(Math.atan2(py, px) * DEG, Math.asin(Math.max(-1, Math.min(1, z1))) * DEG, (14 / R) * DEG);
    if (code) select(code);
  }

  // ---------- Selecting a country ----------
  function select(code) {
    const c = byCode.get(code);
    if (!c) return;
    buzz(8);
    const same = selected === code;
    selected = code;
    regroup();
    renderCard();
    card.classList.add('open');
    hint.hidden = true;
    refocus(false);
    flyTo(c.lon, c.lat, Math.max(1, Math.min(MAX_ZOOM - 0.5, 42 / spanDeg(code))));
    if (!same) dropPin(code);
  }
  function clearSelection() {
    selected = undefined;
    regroup();
    card.classList.remove('open');
    pinEl.innerHTML = '';
    refocus(false);
    flyTo(view.lon, Math.max(-30, Math.min(30, view.lat)), 1);
  }

  function dropPin(code) {
    pinEl.innerHTML = `
      <span class="ring"></span><span class="ring r2"></span><span class="shadow"></span>
      <svg class="pin" width="34" height="44" viewBox="0 0 34 44" aria-hidden="true">
        <defs><linearGradient id="pinG" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#B79CFF"/><stop offset=".5" stop-color="#E040FB"/><stop offset="1" stop-color="#FF4FA3"/></linearGradient></defs>
        <path d="M17 43C17 43 32 27.5 32 16.5C32 8 25.3 1.5 17 1.5C8.7 1.5 2 8 2 16.5C2 27.5 17 43 17 43Z" fill="url(#pinG)" stroke="#F7F2FF" stroke-opacity=".9" stroke-width="1.5"/>
        <circle cx="17" cy="16.5" r="5.5" fill="#0B0811"/>
      </svg>
      <span class="label"><span>${flagOf(code)} ${esc(nameOf(code))}</span></span>`;
    pinEl.classList.remove('drop');
    void pinEl.offsetWidth; // restart the CSS animation
    pinEl.classList.add('drop');
    if (!reduced) setTimeout(() => buzz(14), 420);
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  }

  // ---------- Country card ----------
  function facts(code) {
    const t = T.facts;
    const c = byCode.get(code);
    const people = heat.get(code) || 0;
    const total = [...heat.values()].reduce((a, b) => a + b, 0);
    const out = [];
    if (c.pop) {
      out.push(people
        ? { e: '🎯', v: fill(t.oneIn, { x: compact(Math.round(c.pop / people)) }), l: fill(t.ofPeopleHere, { pop: compact(c.pop) }) }
        : { e: '👥', v: compact(c.pop), l: t.liveHere });
    }
    const mine = [...heat.keys()].filter((k) => byCode.get(k)?.pop).sort((a, b) => byCode.get(a).pop - byCode.get(b).pop);
    if (people && mine.length >= 2) {
      if (mine[0] === code) out.push({ e: '💎', v: t.rarest, l: t.rarestLabel, gold: true });
      else if (mine[mine.length - 1] === code) out.push({ e: '🐘', v: t.biggest, l: t.biggestLabel, gold: true });
    }
    if (people) {
      const rank = 1 + [...heat.values()].filter((n) => n > people).length;
      out.push({ e: rank === 1 ? '🏆' : '🏅', v: fill(t.rank, { r: rank, of: heat.size }), l: fill(t.shareOfPeople, { pct: Math.round((people / total) * 100) }) });
    }
    if (c.k && c.k !== 'AN') {
      const have = [...heat.keys()].filter((k) => byCode.get(k)?.k === c.k).length;
      out.push({ e: '🌍', v: `${have} / ${perContinent.get(c.k)}`, l: fill(t.inContinent, { name: T.continents[c.k] }) });
    }
    return out;
  }

  function renderCard() {
    const code = selected;
    if (!code) return;
    const n = heat.get(code) || 0;
    const name = nameOf(code);
    card.innerHTML = `
      <div class="w-card-top">
        <span class="w-flag" aria-hidden="true">${flagOf(code, "")}</span>
        <div class="w-card-title"><h3>${esc(name)}</h3><p class="${n ? 'gold' : ''}">${esc(n ? plural(n, T.fromHere) : T.noOneYet)}</p></div>
        <button class="w-x" type="button" aria-label="${esc(T.close)}">✕</button>
      </div>
      <div class="w-facts">${facts(code).map((f, i) => `<div class="w-fact${f.gold ? ' gold' : ''}" style="animation-delay:${i * 60}ms"><b><span aria-hidden="true">${f.e}</span> ${esc(f.v)}</b><small>${esc(f.l)}</small></div>`).join('')}</div>
      <button class="w-stamp-btn" type="button">＋ ${esc(fill(T.stampFrom, { name }))}</button>`;
    card.querySelector('.w-x').onclick = clearSelection;
    card.querySelector('.w-stamp-btn').onclick = (ev) => stampCountry(code, ev.currentTarget);
    requestAnimationFrame(() => refocus(false));
  }

  // ---------- Score ----------
  function renderScore(bump) {
    const reached = heat.size;
    const people = [...heat.values()].reduce((a, b) => a + b, 0);
    scoreN.textContent = fmtNum(reached);
    scoreWord.textContent = reached === 1 ? T.scoreWord[0] : T.scoreWord[1];
    if (reached) {
      const share = new Intl.NumberFormat(LANG, { maximumFractionDigits: 1 }).format(Math.round((reached / TOTAL) * 1000) / 10);
      legend.innerHTML = `<span>${esc(fill(T.legend, { people: plural(people, T.people), share }))}</span>
        <span class="dots" aria-hidden="true">${['1', '2–3', '4+'].map((l, i) => `<i style="--c:${HEAT[i]}"></i>${l}`).join(' ')}</span>`;
      legend.hidden = false;
    }
    root.querySelector('.w-reset').hidden = !reached;
    if (bump && !reduced) {
      scoreN.classList.remove('bump');
      void scoreN.offsetWidth;
      scoreN.classList.add('bump');
    }
  }

  // ---------- Stamping ----------
  function stampCountry(code, btn) {
    const isNew = !heat.has(code);
    heat.set(code, (heat.get(code) || 0) + 1);
    regroup();
    renderScore(isNew);
    renderCard();
    btn?.blur();
    addStamp(code);
    kick();
  }

  const month = new Intl.DateTimeFormat(LANG, { month: 'short', year: 'numeric' }).format(new Date()).replace('.', '').toUpperCase();
  function fnv(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
  }
  function signaturePath(seed, w, h) {
    const r = (k) => (((Math.sin(seed * 12.9898 + k * 78.233) * 43758.5453) % 1) + 1) % 1;
    const loops = 3 + Math.floor(r(1) * 3);
    const span = w * 0.72;
    const RR = (span / (loops * 2 * Math.PI)) * (1.5 + r(2) * 0.6);
    const ry = h * (0.22 + r(3) * 0.12);
    const clx = (x) => Math.max(1, Math.min(w - 1, x));
    const cly = (y) => Math.max(1, Math.min(h - 1, y));
    const pts = [];
    for (let i = 0; i <= 72; i++) {
      const t = i / 72, th = t * loops * 2 * Math.PI, grow = 0.6 + 0.4 * Math.sin(t * Math.PI);
      pts.push([clx(4 + RR + t * span - RR * Math.sin(th)), cly(h * 0.42 - ry * grow * Math.cos(th) + (t - 0.5) * h * 0.18)]);
    }
    const [ex, ey] = pts[pts.length - 1];
    for (let i = 1; i <= 14; i++) {
      const t = i / 14;
      pts.push([clx(ex + 4 * Math.sin(t * Math.PI) - t * (ex - w * 0.18)), cly(ey + (h * 0.82 - ey) * Math.sin(t * Math.PI * 0.5))]);
    }
    let d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
    for (let i = 1; i < pts.length - 1; i++) {
      d += `Q${pts[i][0].toFixed(1)} ${pts[i][1].toFixed(1)} ${((pts[i][0] + pts[i + 1][0]) / 2).toFixed(1)} ${((pts[i][1] + pts[i + 1][1]) / 2).toFixed(1)}`;
    }
    const l = pts[pts.length - 1];
    return d + `L${l[0].toFixed(1)} ${l[1].toFixed(1)}`;
  }

  function addStamp(code) {
    const seed = fnv(code);
    const round = seed % 3 === 0;
    const ink = INKS[(seed >>> 7) % INKS.length];
    const tilt = ((seed >> 4) % 25) - 12;
    const n = heat.get(code);
    let el = book.querySelector(`[data-code="${code}"]`);
    if (el) {
      el.remove();
    } else {
      el = document.createElement('div');
      el.className = 'w-stamp' + (round ? ' round' : '');
      el.dataset.code = code;
      el.style.setProperty('--ink', ink);
      el.style.setProperty('--tilt', tilt + 'deg');
      el.setAttribute('role', 'listitem');
    }
    const w = 96, sw = Math.round(w * 0.62);
    el.setAttribute('aria-label', `${nameOf(code)}, ${month}${n > 1 ? ', ×' + n : ''}`);
    el.innerHTML = `
      <span class="ink-ring" aria-hidden="true"></span>
      <div class="mark" aria-hidden="true">
        <div class="outer"><div class="inner"><b>${code}</b><span class="city">${esc(nameOf(code))}</span><span class="date">${month}</span></div></div>
        ${n > 1 ? `<span class="count">×${n}</span>` : ''}
      </div>
      <svg class="sig" width="${sw}" height="22" aria-hidden="true"><path d="${signaturePath(seed, sw, 22)}"/></svg>`;
    book.prepend(el);
    const path = el.querySelector('.sig path');
    const len = Math.ceil(path.getTotalLength()) + 4;
    path.style.strokeDasharray = `${len} ${len}`;
    path.style.strokeDashoffset = len;
    el.classList.remove('land');
    void el.offsetWidth;
    el.classList.add('land');
    // Ink hits the paper at 210 ms: buzz, then the pen signs.
    setTimeout(() => {
      buzz(18);
      path.animate([{ strokeDashoffset: len }, { strokeDashoffset: 0 }], { duration: reduced ? 1 : 700, easing: 'cubic-bezier(.65,0,.35,1)', fill: 'forwards' });
    }, reduced ? 0 : 230);
  }

  function reset() {
    heat.clear();
    book.innerHTML = '';
    legend.hidden = true;
    clearSelection();
    hint.hidden = false;
    renderScore(false);
  }

  // ---------- Search ----------
  function wireSearch() {
    const list = root.querySelector('#w-countries');
    const entries = countries.map((c) => [nameOf(c.code), c.code]).sort((a, b) => a[0].localeCompare(b[0], LANG));
    list.innerHTML = entries.map(([n]) => `<option value="${esc(n)}"></option>`).join('');
    const lookup = new Map(entries.map(([n, c]) => [n.toLocaleLowerCase(LANG), c]));
    const go = () => {
      const code = lookup.get(search.value.trim().toLocaleLowerCase(LANG));
      if (code) { select(code); search.value = ''; search.blur(); }
    };
    search.addEventListener('change', go);
    search.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  }

  // ---------- Start ----------
  function init(data) {
    countries = Object.entries(data).map(([code, c]) => ({
      code, lon: c.c[0], lat: c.c[1], k: c.k, pop: c.p,
      rings: c.r.map(ringOf), deg: c.r, boxes: c.r.map(boxOf),
    }));
    byCode = new Map(countries.map((c) => [c.code, c]));
    TOTAL = countries.length;
    for (const c of countries) if (c.k && c.k !== 'AN') perContinent.set(c.k, (perContinent.get(c.k) || 0) + 1);
    graticule = buildGraticule();
    $('.w-score-of').textContent = `/ ${fmtNum(TOTAL)}`;
    regroup();
    layout();
    wireSearch();
    root.querySelector('.w-reset').onclick = reset;
    loading.remove();
    root.classList.add('ready');
    new ResizeObserver(() => { layout(); kick(); }).observe(stage);
    new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) kick(); }).observe(stage);
    document.addEventListener('visibilitychange', kick);
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && selected) clearSelection(); });
    kick();
  }

  fetch(root.dataset.src)
    .then((r) => r.json())
    .then(init)
    .catch(() => { loading.textContent = T.failed; });
})();

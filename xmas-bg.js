/* Новогодний фон клиентского экрана (наброски, 4 варианта).
   Неподвижная картинка (небо, холмы, ёлка) рисуется один раз, а каждый кадр — только снежинки и огоньки.
   Холст в половинном разрешении (960×540) и 30 кадров в секунду — чтобы не грузить слабую приставку. */
(function () {
  const W = 1920, H = 1080, K = 0.5;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const V = {
    1: { // Снежная ночь
      sky: ['#0d1b3a', '#081127', '#04070f'], stars: 70, snow: 240, snowCol: '255,255,255', glow: 'rgba(255,190,90,',
      hills: [['#0f1f3d', 1000, 50], ['#1a3360', 1045, 34]], tree: { x: 860, y: 1072, h: 104 }, extraTrees: [[640, 1060, 46], [700, 1066, 34], [1180, 1062, 52], [1240, 1068, 38], [1420, 1064, 44]],
      snowCap: '#dfe8ff'
    },
    2: { // Тёплый вечер
      sky: ['#2b170c', '#1a0d07', '#0c0604'], stars: 0, snow: 90, snowCol: '255,240,225', big: true, glow: 'rgba(255,170,70,',
      bokeh: true, garland: true, tree: { x: 1700, y: 1090, h: 520 }, hills: [], snowCap: '#fff2e0', glass: .80
    },
    3: { // Зимний лес
      sky: ['#0a2a3a', '#071b28', '#030b12'], stars: 110, moon: { x: 560, y: 92, r: 30 }, snow: 170, snowCol: '235,248,255', glow: 'rgba(255,200,110,',
      forest: true, hills: [['#0b2a38', 1040, 40]], tree: { x: 1460, y: 1090, h: 620 }, snowCap: '#d8f1ff', glass: .74
    },
    5: null, // ниже: «Снежная ночь» + гирлянда снизу (выбор Евгения 04.12)
    4: { // Светлое снежное утро
      sky: ['#cfe3f7', '#e8f2fb', '#f7fbff'], stars: 0, snow: 200, snowCol: '140,170,210', light: true, glow: 'rgba(255,170,60,',
      hills: [['#ffffff', 1000, 50], ['#eef5fc', 1045, 34]], tree: { x: 1060, y: 1072, h: 104 }, extraTrees: [[760, 1060, 50], [820, 1066, 36], [1300, 1062, 54], [1370, 1068, 40]], snowCap: '#ffffff', sun: true
    }
  };

  V[5] = Object.assign({}, V[1], { garland: 'bottom' });

  function fir(c, x, y, h, col, cap, sh) {
    const tiers = 4, w = h * 0.62;
    c.fillStyle = '#3a2414'; c.fillRect(x - h * .04, y - h * .1, h * .08, h * .1);
    for (let i = 0; i < tiers; i++) {
      const t = i / tiers, ty = y - h * .08 - h * .92 * t, bw = w * (1 - t * .62), th = h * .42;
      c.beginPath(); c.moveTo(x, ty - th); c.lineTo(x + bw / 2, ty); c.quadraticCurveTo(x, ty - th * .12, x - bw / 2, ty); c.closePath();
      const g = c.createLinearGradient(x - bw / 2, 0, x + bw / 2, 0); g.addColorStop(0, sh || col); g.addColorStop(.55, col); g.addColorStop(1, sh || col);
      c.fillStyle = g; c.fill();
      if (cap) { c.beginPath(); c.moveTo(x - bw / 2, ty); c.quadraticCurveTo(x, ty - th * .12, x + bw / 2, ty); c.quadraticCurveTo(x, ty - th * .02, x - bw / 2, ty); c.fillStyle = cap; c.globalAlpha = .55; c.fill(); c.globalAlpha = 1; }
    }
  }

  function hill(c, col, y, amp) {
    c.beginPath(); c.moveTo(0, H); c.lineTo(0, y);
    for (let x = 0; x <= W; x += 40) c.lineTo(x, y - Math.sin(x / 260 + y) * amp * .5 - Math.sin(x / 90 + y * 2) * amp * .12);
    c.lineTo(W, H); c.closePath(); c.fillStyle = col; c.fill();
  }

  function buildStatic(v) {
    const cv = document.createElement('canvas'); cv.width = W * K; cv.height = H * K;
    const c = cv.getContext('2d'); c.scale(K, K);
    const g = c.createLinearGradient(0, 0, 0, H); g.addColorStop(0, v.sky[0]); g.addColorStop(.55, v.sky[1]); g.addColorStop(1, v.sky[2]);
    c.fillStyle = g; c.fillRect(0, 0, W, H);
    if (v.sun) { const s = c.createRadialGradient(1500, -40, 10, 1500, -40, 700); s.addColorStop(0, 'rgba(255,236,200,.9)'); s.addColorStop(1, 'rgba(255,236,200,0)'); c.fillStyle = s; c.fillRect(0, 0, W, H); }
    for (let i = 0; i < v.stars; i++) { c.fillStyle = 'rgba(255,255,255,' + rnd(.15, .7) + ')'; c.beginPath(); c.arc(rnd(0, W), rnd(0, H * .75), rnd(.6, 1.8), 0, 7); c.fill(); }
    if (v.moon) { const m = v.moon, mg = c.createRadialGradient(m.x, m.y, m.r * .5, m.x, m.y, m.r * 4); mg.addColorStop(0, 'rgba(200,235,255,.16)'); mg.addColorStop(1, 'rgba(200,235,255,0)'); c.fillStyle = mg; c.fillRect(0, 0, W, H); c.fillStyle = '#eef8ff'; c.beginPath(); c.arc(m.x, m.y, m.r, 0, 7); c.fill(); }
    if (v.bokeh) {
      const cols = ['255,170,60', '255,120,60', '255,210,120', '255,90,90'];
      for (let i = 0; i < 26; i++) { const x = rnd(0, W), y = rnd(0, H), r = rnd(40, 140), col = cols[i % 4], b = c.createRadialGradient(x, y, 0, x, y, r); b.addColorStop(0, 'rgba(' + col + ',' + rnd(.10, .22) + ')'); b.addColorStop(1, 'rgba(' + col + ',0)'); c.fillStyle = b; c.fillRect(x - r, y - r, 2 * r, 2 * r); }
    }
    // тёплое свечение вокруг главной ёлки
    const t = v.tree, gl = c.createRadialGradient(t.x, t.y - t.h * .5, 10, t.x, t.y - t.h * .5, (v.glass ? 1.4 : 2.6) * t.h);
    gl.addColorStop(0, v.glow + (v.light ? '.35)' : v.glass ? '.20)' : '.32)')); gl.addColorStop(1, v.glow + '0)'); c.fillStyle = gl; c.fillRect(0, 0, W, H);
    if (v.forest) {
      for (let row = 0; row < 3; row++) for (let x = -40; x < W + 60; x += rnd(38, 70)) {
        const h = rnd(70, 150) * (1 - row * .22), y = 1080 - row * 22 + rnd(-6, 6);
        if (Math.abs(x - t.x) < 90 && row === 2) continue;
        fir(c, x, y, h, ['#0a2c3a', '#082331', '#051923'][row], 'rgba(200,235,255,.5)');
      }
    }
    (v.hills || []).forEach(hh => hill(c, hh[0], hh[1], hh[2]));
    (v.extraTrees || []).forEach(e => fir(c, e[0], e[1], e[2], v.light ? '#5d8a77' : '#16304a', v.snowCap));
    fir(c, t.x, t.y, t.h, v.light ? '#1f6b4a' : '#14583a', v.snowCap, v.light ? '#165238' : '#0c3b27');
    return cv;
  }

  function lightsFor(t) {
    const L = [], cols = ['#ffd36b', '#ff6b6b', '#7fd3ff', '#ffb04a', '#b8ff8a', '#ff8ad8'];
    for (let r = 0; r < 5; r++) {
      const fy = .2 + r * .16, y = t.y - t.h * .1 - t.h * .9 * (1 - fy), half = t.h * .31 * fy * 1.05, n = 3 + r * 2;
      for (let i = 0; i < n; i++) L.push({ x: t.x - half + (2 * half) * (i + .5) / n + rnd(-4, 4), y: y + rnd(-6, 6), c: cols[(i + r) % cols.length], p: rnd(0, 6.28), s: rnd(1.2, 2.6), r: Math.max(2.4, t.h / 70) });
    }
    return L;
  }

  function garland(gy0, gsag) {
    const pts = [], cols = ['#ff4d4d', '#ffd24d', '#4dd2ff', '#7dff6b', '#ff8af0'];
    // провод с провисами вдоль верхнего края
    for (let s = 0; s < 5; s++) { const x0 = s * W / 5, x1 = (s + 1) * W / 5; for (let i = 1; i < 8; i++) { const f = i / 8, x = x0 + (x1 - x0) * f, y = gy0 + Math.sin(f * Math.PI) * gsag; pts.push({ x, y, c: cols[(s * 7 + i) % cols.length], p: rnd(0, 6.28), s: rnd(1, 2) }); } }
    return pts;
  }

  window.XMAS = function (stage, n) {
    const v = V[n]; if (!v) return;
    const bg = buildStatic(v);
    const cv = document.createElement('canvas'); cv.className = 'xmas'; cv.width = W * K; cv.height = H * K;
    cv.style.cssText = 'position:absolute;left:0;top:0;width:1920px;height:1080px;z-index:0;pointer-events:none';
    stage.insertBefore(cv, stage.firstChild);
    if (v.glass) { const css = document.createElement('style'); const a = v.glass;
      css.textContent = '.dark .f.st-plain{background:linear-gradient(180deg,rgba(32,32,34,' + a + '),rgba(24,24,26,' + (a + .04) + '))!important}.dark .pill{background:rgba(28,28,30,' + a + ')!important}';
      document.head.appendChild(css); }
    const fx = stage.querySelector('.bgfx'); if (fx) fx.style.display = 'none';
    const c = cv.getContext('2d');
    const flakes = []; for (let i = 0; i < v.snow; i++) { const z = Math.random(); flakes.push({ x: rnd(0, W), y: rnd(0, H), z, r: (v.big ? 1.6 : 1) * (0.8 + z * 3.2), sp: 18 + z * 55, ph: rnd(0, 6.28), sw: rnd(10, 40) }); }
    const lights = lightsFor(v.tree), GY0 = v.garland === 'bottom' ? 1040 : 14, GS = v.garland === 'bottom' ? 22 : 46, gar = v.garland ? garland(GY0, GS) : null;
    let last = 0, prev = 0;
    function frame(ts) {
      requestAnimationFrame(frame);
      if (ts - last < 33) return; const dt = Math.min(.1, (ts - (prev || ts)) / 1000); prev = ts; last = ts;
      c.setTransform(1, 0, 0, 1, 0, 0); c.drawImage(bg, 0, 0); c.setTransform(K, 0, 0, K, 0, 0);
      const T = ts / 1000;
      // огоньки на ёлке
      for (const l of lights) { const a = .45 + .55 * Math.max(0, Math.sin(T * l.s + l.p)); c.globalAlpha = a * .5; c.fillStyle = l.c; c.beginPath(); c.arc(l.x, l.y, l.r * 2, 0, 7); c.fill(); c.globalAlpha = a; c.beginPath(); c.arc(l.x, l.y, l.r, 0, 7); c.fill(); }
      const t = v.tree, sa = .75 + .25 * Math.sin(T * 1.7); c.globalAlpha = sa * .45; c.fillStyle = '#ffe08a'; c.beginPath(); c.arc(t.x, t.y - t.h * 1.0, t.h / 6, 0, 7); c.fill(); c.globalAlpha = sa; c.beginPath(); c.arc(t.x, t.y - t.h * 1.0, t.h / 18, 0, 7); c.fill();
      if (gar) {
        c.globalAlpha = 1; c.strokeStyle = v.garland === 'bottom' ? 'rgba(10,18,36,.95)' : 'rgba(40,25,15,.9)'; c.lineWidth = 3; c.beginPath();
        for (let s = 0; s < 5; s++) { const x0 = s * W / 5, x1 = (s + 1) * W / 5; c.moveTo(x0, GY0); c.quadraticCurveTo((x0 + x1) / 2, GY0 + GS * 2, x1, GY0); } c.stroke();
        for (const l of gar) { const a = .35 + .65 * Math.max(0, Math.sin(T * l.s + l.p)); c.globalAlpha = a * .35; c.fillStyle = l.c; c.beginPath(); c.arc(l.x, l.y + 8, 22, 0, 7); c.fill(); c.globalAlpha = .6 + a * .4; c.beginPath(); c.ellipse(l.x, l.y + 10, 6, 9, 0, 0, 7); c.fill(); }
      }
      // снег
      c.fillStyle = 'rgb(' + v.snowCol + ')';
      for (const f of flakes) {
        f.y += f.sp * dt; if (f.y > H + 6) { f.y = -6; f.x = rnd(0, W); }
        const x = f.x + Math.sin(T * .6 + f.ph) * f.sw;
        c.globalAlpha = v.light ? .35 + f.z * .45 : .35 + f.z * .6; c.beginPath(); c.arc(x, f.y, f.r, 0, 7); c.fill();
      }
      c.globalAlpha = 1;
    }
    requestAnimationFrame(frame);
  };
})();

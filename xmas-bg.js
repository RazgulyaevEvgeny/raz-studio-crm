/* Новогодний фон клиентского экрана: «Снежная ночь» + гирлянда снизу (выбор Евгения 04.12.2026).
   Небо, холмы и ёлки рисуются один раз; каждый кадр — только снежинки и мигающие огоньки.
   Холст в половинном разрешении (960×540) и 30 кадров в секунду — чтобы не грузить приставку.
   В приложении «Студия» страница отдаёт неподвижную картинку, а снег и огоньки рисует сама приставка (RazApp.snow). */
(function () {
  const W = 1920, H = 1080, K = 0.5;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const TREE = { x: 860, y: 1072, h: 104 };
  const SMALL = [[640, 1060, 46], [700, 1066, 34], [1180, 1062, 52], [1240, 1068, 38], [1420, 1064, 44]];
  const GY0 = 1040, GS = 22, FLAKES = 240;

  function fir(c, x, y, h, col, sh) {
    const w = h * 0.62;
    c.fillStyle = '#3a2414'; c.fillRect(x - h * .04, y - h * .1, h * .08, h * .1);
    for (let i = 0; i < 4; i++) {
      const t = i / 4, ty = y - h * .08 - h * .92 * t, bw = w * (1 - t * .62), th = h * .42;
      c.beginPath(); c.moveTo(x, ty - th); c.lineTo(x + bw / 2, ty); c.quadraticCurveTo(x, ty - th * .12, x - bw / 2, ty); c.closePath();
      const g = c.createLinearGradient(x - bw / 2, 0, x + bw / 2, 0); g.addColorStop(0, sh || col); g.addColorStop(.55, col); g.addColorStop(1, sh || col);
      c.fillStyle = g; c.fill();
      c.beginPath(); c.moveTo(x - bw / 2, ty); c.quadraticCurveTo(x, ty - th * .12, x + bw / 2, ty); c.quadraticCurveTo(x, ty - th * .02, x - bw / 2, ty);
      c.fillStyle = '#dfe8ff'; c.globalAlpha = .55; c.fill(); c.globalAlpha = 1;
    }
  }
  function hill(c, col, y, amp) {
    c.beginPath(); c.moveTo(0, H); c.lineTo(0, y);
    for (let x = 0; x <= W; x += 40) c.lineTo(x, y - Math.sin(x / 260 + y) * amp * .5 - Math.sin(x / 90 + y * 2) * amp * .12);
    c.lineTo(W, H); c.closePath(); c.fillStyle = col; c.fill();
  }
  function wire(c) {
    c.strokeStyle = 'rgba(10,18,36,.95)'; c.lineWidth = 3; c.beginPath();
    for (let s = 0; s < 5; s++) { const x0 = s * W / 5, x1 = (s + 1) * W / 5; c.moveTo(x0, GY0); c.quadraticCurveTo((x0 + x1) / 2, GY0 + GS * 2, x1, GY0); }
    c.stroke();
  }
  // все огоньки: на ёлке (круглые) и на гирлянде (лампочки-овалы). g — радиус свечения, rx/ry — сама лампочка
  function lights() {
    const L = [], tc = ['#ffd36b', '#ff6b6b', '#7fd3ff', '#ffb04a', '#b8ff8a', '#ff8ad8'], gc = ['#ff4d4d', '#ffd24d', '#4dd2ff', '#7dff6b', '#ff8af0'], t = TREE, r0 = Math.max(2.4, t.h / 70);
    for (let r = 0; r < 5; r++) {
      const fy = .2 + r * .16, y = t.y - t.h * .1 - t.h * .9 * (1 - fy), half = t.h * .31 * fy * 1.05, n = 3 + r * 2;
      for (let i = 0; i < n; i++) L.push({ x: t.x - half + (2 * half) * (i + .5) / n + rnd(-4, 4), y: y + rnd(-6, 6), rx: r0, ry: r0, g: r0 * 2, ga: .5, c: tc[(i + r) % tc.length], p: rnd(0, 6.28), s: rnd(1.2, 2.6) });
    }
    L.push({ x: t.x, y: t.y - t.h, rx: t.h / 18, ry: t.h / 18, g: t.h / 6, ga: .45, c: '#ffe08a', p: 0, s: 1.7 });   // звезда
    for (let s = 0; s < 5; s++) { const x0 = s * W / 5, x1 = (s + 1) * W / 5; for (let i = 1; i < 8; i++) { const f = i / 8;
      L.push({ x: x0 + (x1 - x0) * f, y: GY0 + Math.sin(f * Math.PI) * GS + 10, rx: 6, ry: 9, g: 22, ga: .35, c: gc[(s * 7 + i) % gc.length], p: rnd(0, 6.28), s: rnd(1, 2) }); } }
    return L;
  }
  function drawLight(c, l, a) {
    c.fillStyle = l.c;
    c.globalAlpha = a * l.ga; c.beginPath(); c.arc(l.x, l.y - (l.ry > l.rx ? 2 : 0), l.g, 0, 7); c.fill();
    c.globalAlpha = .6 + a * .4; c.beginPath(); c.ellipse(l.x, l.y, l.rx, l.ry, 0, 0, 7); c.fill();
  }
  function scene(withLights, L) {
    const cv = document.createElement('canvas'); cv.width = W * K; cv.height = H * K;
    const c = cv.getContext('2d'); c.scale(K, K);
    const g = c.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#0d1b3a'); g.addColorStop(.55, '#081127'); g.addColorStop(1, '#04070f');
    c.fillStyle = g; c.fillRect(0, 0, W, H);
    for (let i = 0; i < 70; i++) { c.fillStyle = 'rgba(255,255,255,' + rnd(.15, .7) + ')'; c.beginPath(); c.arc(rnd(0, W), rnd(0, H * .75), rnd(.6, 1.8), 0, 7); c.fill(); }
    const t = TREE, gl = c.createRadialGradient(t.x, t.y - t.h * .5, 10, t.x, t.y - t.h * .5, 2.6 * t.h);
    gl.addColorStop(0, 'rgba(255,190,90,.32)'); gl.addColorStop(1, 'rgba(255,190,90,0)'); c.fillStyle = gl; c.fillRect(0, 0, W, H);
    hill(c, '#0f1f3d', 1000, 50); hill(c, '#1a3360', 1045, 34);
    SMALL.forEach(e => fir(c, e[0], e[1], e[2], '#16304a'));
    fir(c, t.x, t.y, t.h, '#14583a', '#0c3b27');
    wire(c);
    if (withLights) { L.forEach(l => drawLight(c, l, 1)); c.globalAlpha = 1; }
    return cv;
  }

  let cur = null;
  window.XMAS = {
    /* включён ли праздничный фон: с 1 декабря по 15 января (по времени Казахстана); ?xmas=1 / ?xmas=0 — проверка */
    on() { const q = /[?&]xmas=(\d)/.exec(location.search); if (q) return q[1] === '1';
      const d = new Date(Date.now() + 5 * 3600e3), m = d.getUTCMonth(), day = d.getUTCDate(); return m === 11 || (m === 0 && day <= 15); },
    start(stage, native) {
      if (cur) return cur;
      const L = lights(), app = native && window.RazApp && typeof RazApp.snow === 'function';
      const cv = document.createElement('canvas'); cv.className = 'xmas'; cv.width = W * K; cv.height = H * K;
      stage.insertBefore(cv, stage.firstChild);
      const c = cv.getContext('2d');
      cur = { cv, stop() { this.dead = true; cv.remove(); cur = null; try { if (app) RazApp.snow(''); } catch (e) {} } };
      if (native) {   // приложение снимает фон одним кадром: рисуем один раз, без анимации
        c.drawImage(scene(!app, L), 0, 0);
        if (app) try { const r = stage.getBoundingClientRect();
          RazApp.snow(JSON.stringify({ st: [r.left / innerWidth, r.top / innerHeight, r.width / innerWidth, r.height / innerHeight], flakes: 170,
            l: L.map(l => [Math.round(l.x), Math.round(l.y), l.rx, l.ry, l.g, l.ga, l.c, +l.p.toFixed(2), +l.s.toFixed(2)]) })); } catch (e) {}
        return cur;
      }
      const bg = scene(false, L), F = [];
      for (let i = 0; i < FLAKES; i++) { const z = Math.random(); F.push({ x: rnd(0, W), y: rnd(0, H), z, r: .8 + z * 3.2, sp: 18 + z * 55, ph: rnd(0, 6.28), sw: rnd(10, 40) }); }
      let last = 0, prev = 0;
      const frame = (ts) => {
        if (cur !== null && cur.cv !== cv) return; if (!cv.isConnected) return;
        requestAnimationFrame(frame);
        if (ts - last < 33 || document.hidden) return; const dt = Math.min(.1, (ts - (prev || ts)) / 1000); prev = ts; last = ts;
        c.setTransform(1, 0, 0, 1, 0, 0); c.globalAlpha = 1; c.drawImage(bg, 0, 0); c.setTransform(K, 0, 0, K, 0, 0);
        const T = ts / 1000;
        for (const l of L) drawLight(c, l, .45 + .55 * Math.max(0, Math.sin(T * l.s + l.p)));
        c.fillStyle = '#fff';
        for (const f of F) {
          f.y += f.sp * dt; if (f.y > H + 6) { f.y = -6; f.x = rnd(0, W); }
          c.globalAlpha = .35 + f.z * .6; c.beginPath(); c.arc(f.x + Math.sin(T * .6 + f.ph) * f.sw, f.y, f.r, 0, 7); c.fill();
        }
        c.globalAlpha = 1;
      };
      requestAnimationFrame(frame);
      return cur;
    },
    stop() { if (cur) cur.stop(); }
  };
})();

package kz.raz.tv;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.os.SystemClock;
import android.view.View;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Random;

/** Новогодний слой поверх фона: падающий снег и мигающие огоньки (ёлка и гирлянда).
 *  Картинку (небо, ёлку, провод) рисует страница одним снимком, здесь — только то, что движется.
 *  Координаты приходят в точках экрана страницы 1920×1080; ~30 кадров в секунду, только кружки — приставке легко. */
final class XmasView extends View {
  private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
  private final RectF oval = new RectF();
  private final Random rnd = new Random();
  private float sx, sy, sw, sh;                  // где страница-сцена на экране (доли ширины/высоты)
  private float[] fx = new float[0], fy, fz, fr, fsp, fph, fsw;
  private float[][] L = new float[0][];          // x, y, rx, ry, glow, glowAlpha, phase, speed
  private int[] lc = new int[0];
  private long prev;

  XmasView(Context c) { super(c); setWillNotDraw(false); }

  void set(JSONObject o) {
    JSONArray st = o.optJSONArray("st");
    sx = st != null ? (float) st.optDouble(0, 0) : 0; sy = st != null ? (float) st.optDouble(1, 0) : 0;
    sw = st != null ? (float) st.optDouble(2, 1) : 1; sh = st != null ? (float) st.optDouble(3, 1) : 1;
    int n = Math.max(0, Math.min(400, o.optInt("flakes", 170)));
    fx = new float[n]; fy = new float[n]; fz = new float[n]; fr = new float[n]; fsp = new float[n]; fph = new float[n]; fsw = new float[n];
    for (int i = 0; i < n; i++) { float z = rnd.nextFloat(); fz[i] = z; fx[i] = rnd.nextFloat() * 1920; fy[i] = rnd.nextFloat() * 1080;
      fr[i] = .8f + z * 3.2f; fsp[i] = 18 + z * 55; fph[i] = rnd.nextFloat() * 6.28f; fsw[i] = 10 + rnd.nextFloat() * 30; }
    JSONArray l = o.optJSONArray("l"); int m = l == null ? 0 : l.length();
    L = new float[m][]; lc = new int[m];
    for (int i = 0; i < m; i++) { JSONArray a = l.optJSONArray(i); if (a == null) { L[i] = new float[8]; continue; }
      L[i] = new float[] { (float) a.optDouble(0), (float) a.optDouble(1), (float) a.optDouble(2), (float) a.optDouble(3), (float) a.optDouble(4), (float) a.optDouble(5), (float) a.optDouble(7), (float) a.optDouble(8) };
      try { lc[i] = Color.parseColor(a.optString(6, "#ffd36b")); } catch (Exception e) { lc[i] = 0xFFFFD36B; } }
    prev = 0; invalidate();
  }

  @Override protected void onDraw(Canvas c) {
    int W = getWidth(), H = getHeight(); if (W <= 0 || H <= 0) return;
    long now = SystemClock.uptimeMillis(); float dt = prev == 0 ? 0 : Math.min(.1f, (now - prev) / 1000f); prev = now;
    float T = now / 1000f, k = sw * W / 1920f, ox = sx * W, oy = sy * H;
    for (int i = 0; i < L.length; i++) { float[] q = L[i]; if (q.length < 8) continue;
      float a = .45f + .55f * Math.max(0f, (float) Math.sin(T * q[7] + q[6]));
      float x = ox + q[0] * k, y = oy + q[1] * k;
      p.setColor(lc[i]);
      p.setAlpha(Math.round(255 * a * q[5])); c.drawCircle(x, y - (q[3] > q[2] ? 2 * k : 0), q[4] * k, p);
      p.setAlpha(Math.round(255 * (.6f + a * .4f))); oval.set(x - q[2] * k, y - q[3] * k, x + q[2] * k, y + q[3] * k); c.drawOval(oval, p); }
    p.setColor(Color.WHITE);
    for (int i = 0; i < fx.length; i++) {
      fy[i] += fsp[i] * dt; if (fy[i] > 1086) { fy[i] = -6; fx[i] = rnd.nextFloat() * 1920; }
      p.setAlpha(Math.round(255 * (.35f + fz[i] * .6f)));
      c.drawCircle(ox + (fx[i] + (float) Math.sin(T * .6f + fph[i]) * fsw[i]) * k, oy + fy[i] * k, fr[i] * k, p);
    }
    postInvalidateDelayed(33);
  }
}

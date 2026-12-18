// Виджеты на экран iPhone (приложение Scriptable): Kaspi, задачи, ведомость и оборудование.
// Бот раз в пару минут собирает короткую сводку и кладёт её в Realtime Database /pub/<ключ>.
// Читать её можно без входа, только зная длинный секретный ключ (как страницы заказов order.html).
// Ключ создаёт учёт (кнопка «Виджеты на iPhone») и кладёт в sig/widget/key — бот берёт его оттуда.
// В сводке нет денег, телефонов и сумм: только что сделать, сроки и состояние техники.
//
// Чтобы не тратить лимит Firestore (50 000 чтений в сутки): задачи и заказы читаем целиком раз в час,
// а между этим раз в 2 минуты спрашиваем только «что изменилось» (по отметке _ts) — пустой ответ стоит 1 чтение.
// Kaspi берём из воркера kaspi-orders (живые данные, базу не тратит), принтеры — из bambu-watch и своей копии сигналов.

import { SERVICE_NAMES } from './brain.js';

const KASPI_API = 'https://kaspi-orders.design-onegin.workers.dev';
const PRINT_API = 'https://bambu-watch.design-onegin.workers.dev/api/status';
const TICK = 60e3;              // как часто пересобираем сводку (раз в минуту: экран цеха должен быть свежим)
const KASPI_EVERY = 5 * 60e3;   // Kaspi — раз в 5 минут, как уведомления в Telegram
const FULL_EVERY = 60 * 60e3;   // задачи и заказы целиком — раз в час
const BEAT = 10 * 60e3;         // даже без изменений обновляем время, чтобы виджет видел, что ПК на связи
const OPEN = ['new', 'agree', 'design', 'prod', 'ready'];
const KASPI_ACTIVE = ['NEW', 'SIGN_REQUIRED', 'PICKUP', 'DELIVERY', 'KASPI_DELIVERY'];

const kzDay = (t = Date.now()) => new Date(+t + 5 * 3600e3).toISOString().slice(0, 10);
const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

export function startWidget({ fs, env, idToken, log }) {
  const rt = fs.rt;
  const say = (() => { const last = {}; return (k, ...a) => { const t = a.join(' '); if (last[k] !== t) { last[k] = t; log(...a); } }; })();

  // ---------- задачи и заказы: копия в памяти + догрузка изменений ----------
  const mk = (col, fullQ, keep) => ({ col, fullQ, keep, map: new Map(), maxTs: 0, fullAt: 0 });
  const tasks = mk('tasks', { where: { fieldFilter: { field: { fieldPath: 'done' }, op: 'EQUAL', value: { booleanValue: false } } } },
    t => !t.done || (t.doneAt && kzDay(t.doneAt) === kzDay())); // сделанные сегодня — для экрана цеха (зачёркнутыми)
  const orders = mk('orders', { where: { fieldFilter: { field: { fieldPath: 'status' }, op: 'IN', value: { arrayValue: { values: OPEN.map(stringValue => ({ stringValue })) } } } } },
    o => OPEN.includes(o.status) && !o.deletedAt);
  async function sync(s) {
    const put = d => { if (+d._ts > s.maxTs) s.maxTs = +d._ts; if (s.keep(d)) s.map.set(d.id, d); else s.map.delete(d.id); };
    if (Date.now() - s.fullAt > FULL_EVERY) {
      const list = await fs.query(s.col, s.fullQ);
      s.map.clear(); s.maxTs = 0; list.forEach(put); s.fullAt = Date.now();
      return true;
    }
    if (!s.maxTs) return false;
    const ch = await fs.query(s.col, { where: { fieldFilter: { field: { fieldPath: '_ts' }, op: 'GREATER_THAN', value: { timestampValue: new Date(s.maxTs + 1).toISOString() } } } });
    ch.forEach(put);
    return ch.length > 0;
  }

  // ---------- Kaspi ----------
  let kaspi = null, kaspiAt = 0, kaspiRaw = [];
  async function loadKaspi() {
    const r = await fetch(KASPI_API + '/?mode=active', { headers: { Authorization: 'Bearer ' + await idToken() } });
    if (!r.ok) throw new Error('Kaspi ' + r.status + (r.status === 403 ? ' (почты бота нет в ALLOWED_EMAILS воркера)' : ''));
    const { orders: list = [] } = await r.json();
    const today = kzDay();
    kaspiRaw = list;
    const act = list.filter(k => KASPI_ACTIVE.includes(k.state) && !k.returned && !['CANCELLED', 'CANCELLING', 'COMPLETED'].includes(k.status));
    const shipped = k => k.transmitted || ((k.assembled || k.waybill) && k.state !== 'KASPI_DELIVERY');
    const todo = act.filter(k => !shipped(k)).sort((a, b) => (+a.transmitPlan || +a.created || 0) - (+b.transmitPlan || +b.created || 0));
    const what = k => (k.items || []).map(i => cut(i.name || 'товар', 60) + (i.qty > 1 ? ' × ' + i.qty : '')).join(', ') || 'заказ ' + k.code;
    kaspi = {
      todo: todo.length,
      assemble: todo.filter(k => !(k.assembled || k.waybill)).length,
      hand: todo.filter(k => k.assembled || k.waybill).length,
      today: todo.filter(k => k.transmitPlan && kzDay(k.transmitPlan) <= today).length,
      onWay: act.filter(shipped).length,
      list: todo.slice(0, 12).map(k => ({ c: String(k.code || ''), w: cut(what(k), 90), s: k.assembled || k.waybill ? 'h' : 'a', p: +k.transmitPlan || 0 })),
    };
    kaspiAt = Date.now();
  }

  // ---------- оборудование ----------
  async function loadEquip() {
    const out = [];
    let bambu = null;
    try { bambu = (await (await fetch(PRINT_API, { cache: 'no-store' })).json()).printers || []; } catch (_) {}
    const one = (p, brand) => {
      const s = String(p.state || '').toUpperCase(), on = p.online !== false && p.online != null;
      const st = !on ? 'off' : (p.errorText || p.error) && !['IDLE', 'FINISH'].includes(s) ? 'err'
        : ['RUNNING', 'PRINTING'].includes(s) ? 'print' : ['PAUSE', 'PAUSED'].includes(s) ? 'pause'
        : ['PREPARE', 'SLICING'].includes(s) ? 'prep' : s === 'FAILED' ? 'err' : s === 'FINISH' ? 'done' : 'idle';
      const busy = ['print', 'pause', 'prep'].includes(st);
      const rem = busy && p.remain != null && p.remain !== '' ? +p.remain : null;
      return { n: cut(String(p.name || 'Принтер').replace(/^Anycubic\s*/i, ''), 24), b: brand, st,
        pc: busy && p.progress != null && p.progress !== '' ? Math.max(0, Math.min(100, Math.round(+p.progress))) : null,
        end: rem != null ? Math.round(((+p.updated || Date.now()) + rem * 60e3) / 60e3) * 60e3 : null, e: st === 'err' ? cut(p.errorText || 'ошибка', 60) : '' };
    };
    if (bambu) bambu.forEach(p => out.push(one(p, 'Bambu')));
    await rt.ready();
    const ac = rt.get('sig/printers/anycubic');
    if (ac && Date.now() - (+ac.at || 0) < 15 * 60e3) out.push(one(ac, 'Anycubic'));
    else if (ac) out.push({ n: cut(String(ac.name || 'Kobra X').replace(/^Anycubic\s*/i, ''), 24), b: 'Anycubic', st: 'off', pc: null, end: null, e: '' });
    const studio = rt.get('sig/studio') || {};
    const cam = studio.camera, fresh = t => t && Date.now() - t < 15 * 60e3;
    const devs = ((studio.tuya || {}).devices || {});
    const sens = (devs.list || []).filter(d => !/^(sp|dghsxj)$/.test(d.category));
    let smoke = 0, sOn = 0;
    if (fresh(devs.at)) for (const d of sens) {
      const s = d.status || {}, v = ['smoke_sensor_status', 'smoke_sensor_state'].map(k => s[k]).find(x => x != null);
      if (v === 'alarm' || v === '1' || v === true) smoke++;
      if (d.online) sOn++;
    }
    return { list: out, cam: cam ? (fresh(cam.at) ? (cam.online ? 'on' : 'off') : 'unk') : '', sens: sens.length, sOn, smoke, bambuErr: !bambu };
  }

  // ---------- экран цеха (ceh.html) ----------
  // Сводку экрана pub/<ключ цеха>/d обычно пишет открытый учёт. Если учёт нигде не открыт (его отметка sig/ceh/live
  // старше 3 минут), сводку раз в минуту пишет бот — из тех же данных, что уже есть у него в памяти (без лишних чтений базы).
  const OLD_PRINTERS = /^(abaya\s*115\s*[аa]?|termo|plotter)$/i;
  let cehLast = '', cehAt = 0;
  async function cehPublish(wk) {
    const ck = String((rt.get('sig/ceh') || {}).key || '');
    if (ck.length < 24) return;
    const live = +((rt.get('sig/ceh') || {}).live || 0);
    if (Date.now() - live < 3 * 60e3) { cehLast = ''; return; } // учёт открыт и сам обновляет экран
    const today = kzDay(), ds = t => t ? kzDay(t) : '';
    const hm = t => { const d = new Date(+t + 5 * 3600e3); return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'); };
    const svc = o => o.service === 'other' && o.customService ? o.customService : (SERVICE_NAMES[o.service] || o.customService || '');
    const tracked = i => !!i && (!!i.top || (+i.made > 0) || ((i.unit || 'шт') === 'шт' && +i.qty >= 2));
    const made = o => { let m = 0, q = 0; (o.items || []).forEach(i => { if (tracked(i)) { m += Math.min(+i.made || 0, +i.qty || 0); q += +i.qty || 0; } }); return { m, q }; };
    const what = o => { const n = [...new Set((o.items || []).map(i => String(i.name || '').trim()).filter(Boolean))].join(', '), v = String(svc(o) || '');
      return cut(n ? n + (v && !n.toLowerCase().includes(v.toLowerCase()) ? ', ' + v.toLowerCase() : '') : v, 70); };
    const one = (o, old) => { const m = made(o), sAt = (o.statusAt && o.statusAt[o.status]) || o.updatedAt || o.createdAt || 0;
      return { i: o.id, c: cut(o.client || 'Без имени', 32), n: o.num || '', w: what(o), s: o.status, d: o.deadline || '', df: o.deadlineFrom || '',
        r: o.receivedAt || (o.createdAt ? ds(o.createdAt) : ''), m: m.m, q: m.q,
        it: (o.items || []).slice(0, 24).map(i => ({ i: i.id || '', n: cut(i.name, 60), q: +i.qty || 0, u: i.unit || 'шт', ...(tracked(i) ? { m: Math.min(+i.made || 0, +i.qty || 0) } : {}) })),
        p: +o.price || 0, pd: +o.paid || 0, ds: cut(o.desc, 240), sv: cut(svc(o), 40), ...(old ? { o: 1, at: ds(sAt) } : {}) }; };
    const all = [...orders.map.values()].filter(o => !o.deletedAt && !o._del);
    // «в работе» — как на главной учёта: вместе с готовыми (ещё не выданными); готовые — в конце списка
    const act = all.filter(o => ['new', 'agree', 'design', 'prod', 'ready'].includes(o.status))
      .sort((a, b) => (a.status === 'ready') - (b.status === 'ready') || String(a.deadline || '9').localeCompare(String(b.deadline || '9')) || (+a.num || 0) - (+b.num || 0));
    const rec = []; // выданных бот в памяти не держит
    // задачи: как в учёте — открытые со сроком до сегодня (и без срока) + сделанные сегодня
    const later = t => t.showFrom && t.showFrom > today, dn = t => t.done && t.doneAt && ds(t.doneAt) === today;
    // задача «с … по …» висит каждый день, начиная с даты «с» (dateFrom), до выполнения
    const on = t => !t.date || t.date <= today || (t.dateFrom && t.dateFrom <= today);
    const tl = [...tasks.map.values()].filter(t => !t._del).filter(t => !t.equip || !later(t)).filter(t => dn(t) || (!t.done && !later(t) && on(t)))
      .sort((a, b) => (a.done ? 1 : 0) - (b.done ? 1 : 0) || String(a.date || '9').localeCompare(String(b.date || '9')) || String(a.time || '99').localeCompare(String(b.time || '99')));
    // ближайшие задачи (не обслуживание оборудования) на 14 дней — как в учёте
    const end14 = kzDay(Date.now() + 14 * 864e5);
    const st0 = t => t.dateFrom || t.date;
    const up = [...tasks.map.values()].filter(t => !t.done && !t._del && !t.equip && t.date && !on(t) && st0(t) <= end14)
      .sort((a, b) => String(st0(a)).localeCompare(String(st0(b))) || String(a.time || '99').localeCompare(String(b.time || '99')))
      .slice(0, 8).map(t => ({ i: t.id, t: cut(t.title, 90), d: t.date, tm: t.time || '', who: cut(t.who, 20) }));
    // Kaspi: что собрать/отдать; если нечего — что едет и когда придёт клиенту
    let kaspiC = null;
    if (kaspiAt && kaspiRaw.length) {
      const act2 = kaspiRaw.filter(k => KASPI_ACTIVE.includes(k.state) && !k.returned && !['CANCELLED', 'CANCELLING', 'COMPLETED'].includes(k.status));
      const shipped = k => k.transmitted || ((k.assembled || k.waybill) && k.state !== 'KASPI_DELIVERY');
      const kw = k => (k.items && k.items.length) ? k.items.map(i => (i.name || 'Товар') + (+i.qty > 1 ? ' × ' + i.qty : '')).join(', ') : 'Заказ № ' + (k.code || '');
      const todo = act2.filter(k => !shipped(k)).sort((x, y) => (+x.transmitPlan || +x.created || 0) - (+y.transmitPlan || +y.created || 0));
      const pday = k => ds(k.plannedDelivery) || ds(k.transmitPlan), end = kzDay(Date.now() + 21 * 864e5);
      const pay = act2.filter(k => shipped(k) && pday(k) && pday(k) <= end).sort((x, y) => pday(x).localeCompare(pday(y))).slice(0, 10);
      kaspiC = { todo: todo.slice(0, 10).map(k => ({ w: cut(kw(k), 80), s: k.assembled || k.waybill ? 'h' : 'a', p: +k.transmitPlan || 0 })),
        pay: pay.map(k => ({ d: pday(k), w: cut(kw(k), 80), t: cut(k.town || '', 24) })) };
    }
    // принтеры: Bambu по сети студии (bambu.js), если свежие; иначе облако без старых; плюс Kobra X
    const eq = [];
    const st = p => { const s = String(p.state || '').toUpperCase(), on = p.online !== false && p.online != null;
      return !on ? 'off' : ['RUNNING', 'PRINTING'].includes(s) ? 'print' : ['PAUSE', 'PAUSED'].includes(s) ? 'pause' : ['PREPARE', 'SLICING'].includes(s) ? 'prep' : 'idle'; };
    const put = p => { const k = st(p), busy = ['print', 'pause', 'prep'].includes(k), rem = busy && p.remain != null && p.remain !== '' ? +p.remain : null;
      eq.push({ n: cut(String(p.name || 'Принтер').replace(/^Anycubic\s*/i, ''), 20), st: k, pc: busy && p.progress != null && p.progress !== '' ? Math.max(0, Math.min(100, Math.round(+p.progress))) : 0,
        end: rem != null ? Math.round(((+p.updated || Date.now()) + rem * 60e3) / 60e3) * 60e3 : 0, e: p.online && (p.errorText || (p.error && +p.error)) && !['IDLE', 'FINISH'].includes(String(p.state || '').toUpperCase()) ? 1 : 0 }); };
    const lan = rt.get('sig/printers/bambu');
    if (lan && Array.isArray(lan.list) && lan.list.length && Date.now() - (+lan.at || 0) < 10 * 60e3) lan.list.forEach(put);
    else { let cl = []; try { cl = (await (await fetch(PRINT_API, { cache: 'no-store' })).json()).printers || []; } catch (_) {} cl.filter(p => !OLD_PRINTERS.test(String(p.name || '').trim())).forEach(put); }
    const ac = rt.get('sig/printers/anycubic');
    if (ac) put(Date.now() - (+ac.at || 0) < 15 * 60e3 ? ac : { name: ac.name || 'Kobra X', online: false });
    // WhatsApp: кто ждёт менеджера — тот же список и те же правила, что в виджете Ани в учёте:
    // без сотрудников, без тех, кого передали больше 3 дней назад, и без уже снятых кнопкой «Снять»
    const STAFF = /^(евгений(\s+кириллович)?|милана|милаша)\b/i;
    const doneK = new Set(Object.values(rt.get('sig/anna/chatDone') || {}).filter(Boolean).map(x => x.kind + ':' + x.id));
    const W = Object.values(rt.get('sig/anna/waiting') || {}).filter(c => c && !doneK.has('manager:' + c.id) && !STAFF.test(String(c.clientName || c.name || '').trim())
      && (Date.now() - (+c.managerCalledAt || +c.updatedAt || Date.now()) < 3 * 864e5)).sort((a, b) => (+a.managerCalledAt || 0) - (+b.managerCalledAt || 0));
    const wa = { n: W.length, list: W.slice(0, 6).map(c => ({ c: cut(c.clientName || c.name || c.phone || 'Клиент', 28), at: +c.managerCalledAt || +c.lastAt || 0 })) };
    const d = { v: 2, src: 'bot', wk: wk || '', wa, orders: { act: act.length, list: act.slice(0, 10).map(o => one(o)), rec: rec.map(o => one(o, 1)) },
      tasks: tl.slice(0, 14).map(t => ({ i: t.id, t: cut(t.title, 90), d: t.date || '', tm: t.time || '', who: cut(t.who, 20), ...(t.done ? { x: 1, at: hm(t.doneAt) } : {}) })),
      up, kaspi: kaspiC, eq };
    const j = JSON.stringify(d);
    if (j === cehLast && Date.now() - cehAt < 10 * 60e3) return;
    await rt.set('pub/' + ck + '/d', { ...d, at: Date.now() });
    if (!cehLast) log('Экран цеха: бот обновляет сводку сам (учёт не открыт)');
    cehLast = j; cehAt = Date.now();
  }

  // ---------- сборка и публикация ----------
  let last = '', sentAt = 0, sentKey = '', busy = false;
  async function tick(force) {
    if (busy) return; busy = true;
    try {
      await rt.ready();
      const key = String((rt.get('sig/widget') || {}).key || '');
      if (key.length < 24) { try { await sync(tasks); await sync(orders); if (Date.now() - kaspiAt > KASPI_EVERY) { try { await loadKaspi(); } catch (_) { kaspiAt = Date.now(); } } await cehPublish(''); } catch (e) { say('ceh', 'Экран цеха: не обновился:', e?.message || e); } return; } // ключа виджетов нет — обновляем только экран цеха
      if (sentKey && sentKey !== key) { try { await rt.remove('pub/' + sentKey); } catch (_) {} last = ''; }
      try { await sync(tasks); await sync(orders); say('db', ''); } catch (e) { say('db', 'Виджеты: задачи/заказы не обновились:', e?.message || e); }
      let kErr = '';
      if (force || Date.now() - kaspiAt > KASPI_EVERY) {
        try { await loadKaspi(); say('k', ''); } catch (e) { kErr = String(e?.message || e); say('k', 'Виджеты:', kErr); kaspiAt = Date.now(); }
      }
      const equip = await loadEquip();
      const today = kzDay();
      const later = t => t.showFrom && t.showFrom > today;
      const tl = [...tasks.map.values()].filter(t => !t.done && (t.kind === 'boss' || t.kind === 'mgr') && !later(t))
        .sort((a, b) => String(a.date || '9').localeCompare(String(b.date || '9')) || String(a.time || '').localeCompare(String(b.time || '')));
      const todayOther = [...tasks.map.values()].filter(t => !t.done && !(t.kind === 'boss' || t.kind === 'mgr') && t.date && t.date <= today).length;
      const ol = [...orders.map.values()].sort((a, b) => String(a.deadline || '9').localeCompare(String(b.deadline || '9')));
      const by = {}; for (const o of ol) by[o.status] = (by[o.status] || 0) + 1;
      const data = {
        v: 1,
        kaspi: kaspi ? { ...kaspi, at: kaspiAt, err: kErr ? 1 : 0 } : { err: 1 },
        tasks: { open: tl.length, late: tl.filter(t => t.date && t.date < today).length, today: todayOther,
          list: tl.slice(0, 12).map(t => ({ t: cut(t.title, 80), d: t.date || '', tm: t.time || '', who: cut(t.who, 20) })) },
        orders: { open: ol.length, late: ol.filter(o => o.deadline && o.deadline < today && o.status !== 'ready').length,
          today: ol.filter(o => o.deadline === today).length, by,
          list: ol.slice(0, 12).map(o => ({ c: cut(o.client || 'Без имени', 30), w: cut(SERVICE_NAMES[o.service] || o.customService || o.service || '', 30), s: o.status, d: o.deadline || '' })) },
        equip,
      };
      try { await cehPublish(key); } catch (e) { say('ceh', 'Экран цеха: не обновился:', e?.message || e); }
      const json = JSON.stringify(data);
      if (json === last && Date.now() - sentAt < BEAT && sentKey === key) return;
      await rt.set('pub/' + key, { ...data, at: Date.now() });
      if (!sentKey) log('Виджеты на iPhone: сводка опубликована');
      last = json; sentAt = Date.now(); sentKey = key;
    } catch (e) {
      say('w', 'Виджеты: ошибка', e?.message || e);
    } finally { busy = false; }
  }

  tick(true);
  setInterval(() => tick(false), TICK);
  // ключ создали или сменили в учёте — публикуем сразу
  let t = null;
  fs.onSignal(path => { if (path === '/' || path.startsWith('/widget')) { clearTimeout(t); t = setTimeout(() => tick(true), 1500); } });
  return { tick };
}

// Оплата заказов через Kaspi со страницы заказа (order.html).
//
// Как это работает:
//   1. Клиент на странице заказа жмёт «Оплатить в Kaspi» → страница кладёт заявку в Realtime Database sig/kpreq/<ключ страницы> = {at}.
//   2. Бот получает её сразу (поток /sig), находит заказ по ключу, считает «Осталось оплатить» и просит Kaspi Pay
//      сделать платёжную ссылку (Kaspi QR) ровно на эту сумму. Ссылку кладёт в kp/<ключ> — страница её читает и открывает Kaspi.kz.
//   3. Бот каждые 3 секунды спрашивает Kaspi, оплачено ли. Оплачено → в заказе «Оплачено» растёт на сумму, в журнал оплат
//      пишется строка «Kaspi», страница показывает «Оплачено», команде уходит сообщение в Telegram.
//
// Вход в Kaspi Pay — как приложение Kaspi Pay на телефоне, под ОТДЕЛЬНЫМ кассиром (решение Евгения 18.12: если Kaspi
// заблокирует, пострадает только кассир, а не основной аккаунт). Вход один раз: страница http://localhost:3777/kaspi,
// номер кассира и код из SMS. Ключи хранятся только на этом компьютере в папке kaspi\ (в репозиторий не попадают).
//
// Протокол Kaspi Pay взят из открытой программы kaspi-pos-automation (MIT, github.com/tapter-dev/kaspi-pos-automation):
// это неофициальный способ. Если Kaspi поднимет минимальную версию приложения, вход перестанет проходить с ошибкой
// «Обновите приложение» — тогда в .env нужно вписать KASPI_APP_VERSION и KASPI_APP_BUILD текущего Kaspi Pay для iPhone.

import crypto from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ENTRANCE = 'https://entrance-pay.kaspi.kz';
const MTOKEN = 'https://mtoken.kaspi.kz';
const QRPAY = 'https://qrpay.kaspi.kz';
const OCRA = 'OCRA-1:HOTP-SHA256-6:QH64-T1M';
const POLL_MS = 3000;
const LINK_LIFE = 170e3;           // если Kaspi не сказал срок ссылки — считаем, что она живёт ~3 минуты
const REQ_FRESH = 120e3;
// отметка «оплата через Kaspi работает»: страница заказа показывает кнопку, только если бот отметился за последний час
const STATUS_KEY = 'kaspi-status-0000000000000';           // заявки старше 2 минут (например, пока бот был выключен) не обрабатываем

let DIR_K = '', APP = null, DEVICE = null, KEY = null;
let session = null;                // {tokenSN, secret(base64), profileId, phone, orgName, at}
let auth = null;                   // вход в процессе: {processId, userToken, phone}
let ctx = null;                    // {fs, rt, log, alert}
let deadSince = 0;

const uuid = () => crypto.randomUUID().toUpperCase();
const md5 = s => crypto.createHash('md5').update(s).digest('hex');
const readJson = f => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const save = (f, v) => writeFileSync(f, JSON.stringify(v, null, 2));
const log = (...a) => (ctx?.log || console.log)('Kaspi:', ...a);

function nowISO() {
  const d = new Date(), off = -d.getTimezoneOffset(), s = off >= 0 ? '+' : '-';
  const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, '0'), mm = String(Math.abs(off) % 60).padStart(2, '0');
  const l = new Date(d.getTime() + off * 60e3).toISOString().replace('Z', '');
  return l + s + hh + mm;
}

// ---------- «устройство»: ключи и номер установки, как у приложения на телефоне (создаются один раз) ----------
function setup(DIR, env = {}) {
  if (DEVICE) return;
  DIR_K = join(DIR, 'kaspi');
  if (!existsSync(DIR_K)) mkdirSync(DIR_K, { recursive: true });
  APP = {
    version: String(env.KASPI_APP_VERSION || '26.1029').trim(), build: String(env.KASPI_APP_BUILD || '1128').trim(),
    platform: 'iOS', platformVer: '18.4', locale: 'ru-RU', model: 'iPhone16,2', brand: 'Apple', deviceName: 'iPhone',
    screenW: '430.0', screenH: '932.0', cfNetwork: 'CFNetwork/3826.400.120', darwin: 'Darwin/24.4.0',
  };
  const kf = join(DIR_K, 'keypair.json');
  let k = readJson(kf);
  if (!k) {
    const p = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    k = { privateKey: p.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'), publicKey: p.publicKey.export({ type: 'spki', format: 'der' }).toString('base64') };
    save(kf, k);
  }
  KEY = {
    priv: crypto.createPrivateKey({ key: Buffer.from(k.privateKey, 'base64'), format: 'der', type: 'pkcs8' }),
    pubDer: Buffer.from(k.publicKey, 'base64'),
  };
  const df = join(DIR_K, 'device.json');
  let d = readJson(df);
  if (!d) { d = { deviceId: uuid(), installId: uuid(), pinHash: md5(crypto.randomBytes(16)) }; save(df, d); }
  const pk = KEY.pubDer.subarray(KEY.pubDer.length - 65).toString('base64');
  DEVICE = { ...d, pk, pkTag: md5(pk), x509: KEY.pubDer.toString('base64') };
  session = readJson(join(DIR_K, 'session.json'));
}
const UA_NATIVE = () => `Kaspi%20Pay/${APP.build} ${APP.cfNetwork} ${APP.darwin}`;
const UA_BROWSER = () => `Mozilla/5.0 (iPhone; CPU iPhone OS ${APP.platformVer.replace('.', '_')} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148`;

// ---------- подписи ----------
const ecSign = data => { const s = crypto.createSign('SHA256'); s.update(data); s.end(); return s.sign(KEY.priv).toString('base64'); };
function xSign(url, headers, xsh, body) {
  const lines = xsh.split(',').map(n => n === 'url' ? 'url:' + url.toLowerCase() : n.toLowerCase() + ':' + (headers[n] || ''));
  let t = lines.join('\n'); if (body) t += '\n' + body;
  return ecSign(crypto.createHash('sha256').update(t, 'utf8').digest());
}
function tokenMac(tokenSN, secret) {
  if (!secret) return '000000';
  const hex = h => Buffer.from(h.match(/../g).map(x => parseInt(x, 16)));
  const step = (BigInt(Date.now()) / 30000n).toString(16).padStart(16, '0');
  const q = Buffer.from(tokenSN || '00000000').toString('hex').substring(0, 64).padEnd(256, '0');
  const data = Buffer.concat([Buffer.from(OCRA), Buffer.from([0]), hex(q), hex(step)]);
  const h = crypto.createHmac('sha256', secret).update(data).digest();
  const o = h[h.length - 1] & 0x0f;
  const bin = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 1000000).padStart(6, '0');
}
function qrHeaders(url, body) {
  const xsh = 'url,X-Install-ID,X-PI,X-App-Bld,X-Platform-Ver,X-Locale,X-App-Ver,X-Device-ID,X-SV,X-Time,X-Platform-Type,X-Call,X-Kb-TokenSnMac,X-Kb-TokenSn';
  const h = {
    'X-Kb-TokenSn': session.tokenSN, 'X-Kb-TokenSnMac': tokenMac(session.tokenSN, Buffer.from(session.secret, 'base64')),
    'X-PI': session.profileId != null ? String(session.profileId) : '', 'X-Install-ID': DEVICE.installId, 'X-Device-ID': DEVICE.deviceId,
    'X-App-Ver': APP.version, 'X-App-Bld': APP.build, 'X-Platform-Type': APP.platform, 'X-Platform-Ver': APP.platformVer, 'X-Locale': APP.locale,
    'X-Time': nowISO(), 'X-Request-ID': uuid(), 'X-Call': 'notConnected', 'X-SV': '2', 'X-SH': xsh,
    'User-Agent': UA_NATIVE(), Accept: '*/*', 'Accept-Language': 'ru',
  };
  h['X-Sign'] = xSign(url, h, xsh, body);
  if (body) h['Content-Type'] = 'application/json';
  return h;
}
async function kfetch(url, opt = {}) {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), 20e3);
  try { return await fetch(url, { ...opt, signal: ac.signal }); } finally { clearTimeout(t); }
}

// ---------- вход кассира: номер → SMS → готово ----------
const cookie = ut => `deviceId=${DEVICE.deviceId}; installId=${DEVICE.installId}; is_mobile_app=true; locale=${APP.locale}; ma_bld=${APP.build}; ma_platform_type=${APP.platform}; ma_platform_ver=${APP.platformVer}; ma_ver=${APP.version}; pk=${DEVICE.pk}; pkTag=${DEVICE.pkTag}; xs=R:0|E:0|RH:0|N:0` + (ut ? `; user_token=${ut}` : '');
const entranceHeaders = (referer, ut) => ({ Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json', 'Accept-Language': 'ru', Origin: ENTRANCE,
  'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', 'User-Agent': UA_BROWSER(), Referer: referer, Cookie: cookie(ut) });
function userTokenOf(r) {
  const all = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [r.headers.get('set-cookie') || ''];
  for (const c of all) { const m = /user_token=([^;]+)/.exec(c); if (m) return m[1]; }
  return null;
}
const kaspiError = b => { const e = b?.view?.onOpenAlarm?.error || b?.error || b?.data?.error || null; return e ? (e.label || e.desc || e.description || e.code || '') : (b?.data?.desc || ''); };

async function loginPhone(phoneRaw) {
  let phone = String(phoneRaw || '').replace(/\D/g, '');
  if (phone.length === 11 && /^[78]/.test(phone)) phone = phone.slice(1);
  if (phone.length !== 10) throw new Error('Номер нужен полностью: 10 цифр после +7');
  const q = `auth=2&appBuild=${APP.build}&appVersion=${APP.version}&platformVersion=${APP.platformVer}&platformType=IOS&deviceBrand=${APP.brand}&deviceModel=${APP.model}&deviceId=${DEVICE.deviceId}&installId=${DEVICE.installId}&frontCameraAvailable=true&sf=registration&pc=KPEntrance&noPass=0`;
  let r = await kfetch(`${ENTRANCE}/api/v1/entrance/step`, { method: 'POST', headers: entranceHeaders(`${ENTRANCE}/process/entrance/?${q}`),
    body: JSON.stringify({ data: {}, Data: Object.fromEntries(new URLSearchParams(q)), actType: 'Success' }) });
  let ut = userTokenOf(r), b = await r.json().catch(() => ({}));
  const processId = b?.meta?.pId;
  if (!processId) throw new Error('Kaspi не начал вход' + (kaspiError(b) ? ': ' + kaspiError(b) : ''));
  r = await kfetch(`${ENTRANCE}/api/v1/entrance/step`, { method: 'POST',
    headers: entranceHeaders(`${ENTRANCE}/process/universal-enter-phone-number?pId=${processId}&firstPage=KPUniversalEnterPhoneNumber`, ut),
    body: JSON.stringify({ meta: { pId: processId, sn: 'EnterPhoneNumber' }, data: { phoneNumber: phone }, actType: 'Success' }) });
  ut = userTokenOf(r) || ut; b = await r.json().catch(() => ({}));
  if (b?.view?.code !== 'EnterOtp') throw new Error('Kaspi не отправил SMS' + (kaspiError(b) ? ': ' + kaspiError(b) : ''));
  auth = { processId, userToken: ut, phone, at: Date.now() };
}

async function loginOtp(otp) {
  if (!auth) throw new Error('Сначала введите номер кассира');
  const r = await kfetch(`${ENTRANCE}/api/v1/entrance/step`, { method: 'POST',
    headers: entranceHeaders(`${ENTRANCE}/process/universal-enter-phone-number?pId=${auth.processId}&firstPage=KPUniversalEnterPhoneNumber`, auth.userToken),
    body: JSON.stringify({ meta: { pId: auth.processId, sn: 'ViewEnterOtp' }, data: { userOtp: String(otp || '').replace(/\D/g, ''), inputType: 'auto' }, actType: 'Success' }) });
  const b = await r.json().catch(() => ({}));
  if (!(b?.data?.type === 'kpDeviceRegistration' || b?.view?.code === 'KPMobileCall')) throw new Error('Код не подошёл' + (kaspiError(b) ? ': ' + kaspiError(b) : ''));
  // завершение: обмен ключами (ECDH) — так Kaspi выдаёт секрет для одноразовых кодов, как приложению
  const ecdh = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const signedB64 = Buffer.from(JSON.stringify({ installId: DEVICE.installId, time: nowISO(), auth: [{ value: '', type: 'pincode' }], userIdHash: '' })).toString('base64');
  const url = `${ENTRANCE}/api/v1/kpentrance/finish`;
  const h = { 'Content-Type': 'application/json', Accept: '*/*', 'Accept-Language': 'ru', 'User-Agent': UA_NATIVE(), 'X-Time': nowISO(), 'X-Call': 'notConnected',
    'X-Platform-Type': APP.platform, 'X-PkTag': DEVICE.pkTag, 'X-SU': md5(url.toLowerCase()), 'X-Net-Type': 'WIFI/ETHERNET', 'X-Emulator': '0', 'X-Locale': APP.locale,
    'X-SV': '2', 'X-Request-ID': uuid(), 'X-Time-Zone': 'GMT+05:00', 'X-SH': 'url,X-Time-Zone,X-Request-ID,X-Net-Type,X-Emulator,X-Call,X-Platform-Type,X-Locale,X-Time,X-SV' };
  const body = JSON.stringify({ signed: { sign: ecSign(signedB64), data: signedB64 },
    guard: { pinHash: DEVICE.pinHash, x509: ecdh.publicKey.export({ type: 'spki', format: 'der' }).toString('base64') }, processId: auth.processId });
  h['X-Sign'] = xSign(url, h, h['X-SH'], body);
  const fr = await kfetch(url, { method: 'POST', headers: h, body });
  const fb = await fr.json().catch(() => ({}));
  if (!fb?.success || !fb?.data?.tokenSN || !fb?.data?.x509) throw new Error('Kaspi не завершил вход' + (kaspiError(fb) ? ': ' + kaspiError(fb) : ''));
  const secret = crypto.diffieHellman({ privateKey: ecdh.privateKey, publicKey: crypto.createPublicKey({ key: Buffer.from(fb.data.x509, 'base64'), format: 'der', type: 'spki' }) });
  const s = { tokenSN: fb.data.tokenSN, secret: secret.toString('base64'), profileId: null, phone: auth.phone, orgName: '', at: Date.now() };
  // профиль организации (без него Kaspi не примет запросы оплаты)
  const ou = `${MTOKEN}/v08/organizations/org-context-otp`;
  const oh = { 'Content-Type': 'application/json', Accept: '*/*', 'Accept-Language': 'ru', 'User-Agent': UA_NATIVE(), 'X-Kb-TokenSn': s.tokenSN,
    'X-Kb-TokenSnMac': tokenMac(s.tokenSN, secret), 'X-Install-ID': DEVICE.installId, 'X-App-Ver': APP.version, 'X-App-Bld': APP.build, 'X-Locale': APP.locale,
    'X-Call': 'notConnected', 'X-Time': nowISO(), 'X-S': 'R:0|E:0|RH:0|N:0', 'X-SV': '2', 'X-Kb-Client-Ip': '192.168.1.96', 'X-PkTag': DEVICE.pkTag,
    'X-SU': md5(ou.toLowerCase()), 'X-SH': 'url,X-Kb-Client-Ip,X-Time,X-App-Ver,X-SV,X-Locale,X-App-Bld,X-Install-ID,X-Kb-TokenSn,X-S,X-Kb-TokenSnMac,X-Call', 'X-Request-ID': uuid() };
  const ob = JSON.stringify({ DeviceInformation: { SdkVersion: 'AOTP service', DeviceId: DEVICE.deviceId, ApplicationId: 'kz.kaspi.business', ScreenWidth: APP.screenW, Model: APP.model,
    ScreenHeight: APP.screenH, DeviceName: APP.deviceName, VersionName: APP.version, BuildRelease: `${APP.platform} ${APP.platformVer}`, Brand: APP.brand, Board: APP.platformVer,
    Platform: APP.platform, Product: 'Kaspi Pay', frontCameraAvailable: true, VersionCode: APP.build, InstallId: DEVICE.installId }, OrganizationId: 0 });
  oh['X-Sign'] = xSign(ou, oh, oh['X-SH'], ob);
  const or = await kfetch(ou, { method: 'POST', headers: oh, body: ob });
  const oj = await or.json().catch(() => ({}));
  s.profileId = oj?.Data?.Current?.ProfileId ?? null;
  s.orgName = oj?.Data?.Current?.OrganizationName || '';
  if (s.profileId == null) throw new Error('Kaspi не дал профиль организации: этот номер точно добавлен кассиром в Kaspi Pay?');
  session = s; auth = null; deadSince = 0;
  save(join(DIR_K, 'session.json'), s);
  log('кассир подключён:', s.orgName || '', '···' + s.phone.slice(-4));
  mark();
}

// ---------- оплата ----------
async function createLink(amount) {
  const url = `${QRPAY}/v01/qr-token/create`;
  const body = JSON.stringify({ PaymentAmount: Number(amount), DeviceInterface: 'Pos', Latitude: 52.280095, Longitude: 76.956216 }); // координаты студии
  const r = await kfetch(url, { method: 'POST', headers: qrHeaders(url, body), body });
  const j = await r.json().catch(() => ({}));
  const d = j?.Data;
  if (!d?.QrOperationId || !d?.QrToken) { sessionTrouble(j); throw new Error(j?.Message || j?.message || ('Kaspi ответил ' + r.status)); }
  const exp = d.ExpireDate ? Date.parse(d.ExpireDate + (/[zZ+]/.test(d.ExpireDate.slice(10)) ? '' : '+05:00')) : NaN;
  return { op: String(d.QrOperationId), link: String(d.QrToken).replace('https://qr.kaspi.kz/', 'https://pay.kaspi.kz/pay/'), exp: Number.isFinite(exp) ? exp : Date.now() + LINK_LIFE };
}
async function linkStatus(op) {
  const url = `${QRPAY}/v02/kaspi-qr/status?qrOperationId=${encodeURIComponent(op)}`;
  const r = await kfetch(url, { headers: qrHeaders(url) });
  const j = await r.json().catch(() => ({}));
  if (!j?.Data) { sessionTrouble(j); return null; }
  return j.Data.Status || null;
}
// счёт на номер клиента (удалённая оплата): клиенту приходит уведомление в Kaspi.kz
async function createInvoice(phone, amount, comment) {
  const url = `${QRPAY}/v01/remote/create`;
  const body = JSON.stringify({ PhoneNumber: phone, Amount: Number(amount), Comment: comment || '' });
  const r = await kfetch(url, { method: 'POST', headers: qrHeaders(url, body), body });
  const j = await r.json().catch(() => ({}));
  const d = j?.Data;
  if (!d?.QrOperationId) { sessionTrouble(j); const e = new Error(j?.Message || j?.message || ('Kaspi ответил ' + r.status)); e.kaspi = j; throw e; }
  return { op: String(d.QrOperationId) };
}
async function invoiceStatus(op) {
  const url = `${QRPAY}/v02/remote/details?operationId=${encodeURIComponent(op)}`;
  const r = await kfetch(url, { headers: qrHeaders(url) });
  const j = await r.json().catch(() => ({}));
  if (!j?.Data) { sessionTrouble(j); return null; }
  return j.Data.Status || null;
}
const INV_FAIL = new Set(['RemotePaymentCanceled', 'RemotePaymentRejected']);
const INV_LIFE = 24 * 3600e3;      // счёт на номер ждём оплату до суток
const FAIL = new Set(['CancelledByUser', 'NotConfirmedByUser', 'CancelledByExternalSource', 'ProcessingFailed', 'Rejected', 'InsufficientFunds', 'InsufficientFundsError', 'Error']);
const GONE = new Set(['QrTokenDiscarded', 'Expired']);

// Kaspi выкинул кассира (вход с другого устройства или сессия истекла) — сообщаем команде один раз
function sessionTrouble(j) {
  const code = j?.StatusCode ?? j?.Code;
  if (code !== -101001 && !/сесс|session|авториз|token/i.test(String(j?.Message || j?.message || ''))) return;
  if (deadSince) return;
  deadSince = Date.now();
  log('кассир Kaspi отключён, нужен повторный вход');
  mark();
  ctx?.alert?.('⚠️ Оплата через Kaspi на странице заказа отключилась: Kaspi завершил вход кассира. Откройте на компьютере студии http://localhost:3777/kaspi и войдите заново (номер кассира и код из SMS).');
}

// ---------- заявки со страниц заказов ----------
const busy = new Set();
const lastN = new Map();          // ключ страницы → метка последней заявки (страница ждёт ответ именно на неё)
const active = new Map();          // ключ страницы → {op, link, amt, exp, orderId}
const today = () => new Date(Date.now() + 5 * 36e5).toISOString().slice(0, 10); // дата по Павлодару
const money = n => Math.round(+n || 0).toLocaleString('ru-RU').replace(/\s/g, ' ') + ' ₸';

async function answer(key, v, n = lastN.get(key)) { try { await ctx.rt.set('kp/' + key, { ...v, ...(n ? { n } : {}), at: Date.now() }); } catch (e) { log('не записал ответ странице:', e?.message || e); } }

async function handle(key, req) {
  if (busy.has(key)) return;
  busy.add(key);
  try {
    try { await ctx.rt.remove('sig/kpreq/' + key); } catch (_) {}
    if (!req || Date.now() - (+req.at || 0) > REQ_FRESH) return;
    lastN.set(key, String(req.n || '').slice(0, 16));
    if (!session?.tokenSN || deadSince) return answer(key, { st: 'fail', why: 'Оплата через Kaspi сейчас недоступна. Напишите нам в WhatsApp, менеджер подскажет, как оплатить.' });
    const found = await ctx.fs.query('orders', { where: { fieldFilter: { field: { fieldPath: 'pub' }, op: 'EQUAL', value: { stringValue: key } } }, limit: 1 });
    const o = found[0];
    if (!o || o.deletedAt || o.status === 'cancel') return answer(key, { st: 'fail', why: 'Этот заказ сейчас нельзя оплатить онлайн. Напишите нам в WhatsApp.' });
    const rest = Math.round((+o.price || 0) - (+o.paid || 0));
    if (!(+o.price > 0)) return answer(key, { st: 'fail', why: 'Сумму заказа ещё не назвал менеджер. Напишите нам в WhatsApp.' });
    if (rest <= 0) return answer(key, { st: 'paid', amt: +o.paid || 0 });
    // уже есть живая ссылка на ту же сумму — отдаём её же, чтобы не плодить платежи
    const num = String(o.num || '').padStart(3, '0');
    const ph = String(req.ph || '').replace(/\D/g, '').slice(-10);
    const a = active.get(key);
    if (ph) {
      if (ph.length !== 10 || ph[0] !== '7') return answer(key, { st: 'fail', why: 'Проверьте номер: нужно 10 цифр после +7.' });
      const mask = '+7 ' + ph.slice(0, 3) + ' ··· ' + ph.slice(6, 8) + ' ' + ph.slice(8);
      let inv;
      try { inv = await createInvoice(ph, rest, 'Заказ № ' + num); }
      catch (e) {
        log('счёт на номер не выставлен:', e?.message || e);
        return answer(key, { st: 'fail', why: 'Не получилось выставить счёт на этот номер. Проверьте, что он привязан к Kaspi.kz, или выберите оплату в приложении Kaspi.' });
      }
      active.set(key, { type: 'inv', op: inv.op, amt: rest, exp: Date.now() + INV_LIFE, orderId: o.id, num, client: o.client || '', n: lastN.get(key) || '' });
      saveActive();
      log('счёт на номер по заказу №', num, money(rest));
      await answer(key, { st: 'sent', ph: mask, amt: rest });
      return poll();
    }
    if (a && a.type !== 'inv' && a.amt === rest && a.exp - Date.now() > 30e3) return answer(key, { st: 'link', link: a.link, amt: a.amt, exp: a.exp });
    const l = await createLink(rest);
    active.set(key, { type: 'qr', ...l, amt: rest, orderId: o.id, num, client: o.client || '', n: lastN.get(key) || '' });
    saveActive();
    log('ссылка на оплату заказа №', num, money(rest));
    await answer(key, { st: 'link', link: l.link, amt: rest, exp: l.exp });
    poll();
  } catch (e) {
    log('не получилось сделать ссылку:', e?.message || e);
    await answer(key, { st: 'fail', why: 'Не получилось подготовить оплату. Попробуйте ещё раз через минуту или напишите нам в WhatsApp.' });
  } finally { busy.delete(key); }
}

async function paid(key, a) {
  active.delete(key);
  saveActive();
  // перечитываем заказ: вдруг менеджер успел что-то поменять
  const o = await ctx.fs.get('orders/' + a.orderId);
  if (!o) return;
  const newPaid = Math.round((+o.paid || 0) + a.amt);
  const pays = [...(Array.isArray(o.pays) ? o.pays : []), { d: today(), a: a.amt, by: 'Kaspi (страница заказа)' }].slice(-60);
  await ctx.fs.patch('orders/' + a.orderId, { paid: newPaid, pays });
  try { await ctx.rt.update('pub/' + key, { paid: newPaid }); } catch (_) {} // страница увидит сразу, не дожидаясь учёта
  await answer(key, { st: 'paid', amt: a.amt }, a.n);
  log('оплачено через Kaspi: заказ №', a.num, money(a.amt));
  const left = Math.round((+o.price || 0) - newPaid);
  ctx.alert?.(`💳 Оплата через Kaspi: заказ № ${a.num}${a.client ? ' (' + a.client + ')' : ''} — ${money(a.amt)}. ${left > 0 ? 'Осталось ' + money(left) + '.' : 'Заказ оплачен полностью.'} В учёте уже отмечено.`);
}

// незавершённые оплаты переживают перезапуск бота (он перезапускается при каждом обновлении файлов)
const activeFile = () => join(DIR_K, 'active.json');
function saveActive() { try { save(activeFile(), Object.fromEntries(active)); } catch (_) {} }
function loadActive() { const v = readJson(activeFile()); if (v && typeof v === 'object') for (const [k, a] of Object.entries(v)) if (a && a.op && Date.now() < (+a.exp || 0) + 10 * 60e3) active.set(k, a); }

let pollT = null;
function poll() {
  if (pollT) return;
  pollT = setTimeout(async () => {
    pollT = null;
    for (const [key, a] of [...active]) {
      try {
        if (a.type === 'inv' && Date.now() - (a.seen || 0) < 15e3) continue; // счёт на номер проверяем реже
        a.seen = Date.now();
        const st = a.type === 'inv' ? await invoiceStatus(a.op) : await linkStatus(a.op);
        if (st === 'Processed') await paid(key, a);
        else if (FAIL.has(st) || INV_FAIL.has(st)) { active.delete(key); saveActive(); await answer(key, { st: 'fail', why: a.type === 'inv' ? 'Счёт отменён в Kaspi. Можно выставить новый.' : 'Оплата не прошла. Можно попробовать ещё раз.' }, a.n); }
        else if (GONE.has(st) || Date.now() > a.exp + 90e3) { active.delete(key); saveActive(); await answer(key, { st: 'expired' }, a.n); }
      } catch (e) { if (Date.now() > a.exp + 10 * 60e3) { active.delete(key); saveActive(); } }
    }
    if (active.size) poll();
  }, POLL_MS);
}

// раз в полчаса проверяем, что кассир ещё в системе (чтобы узнать об отключении до того, как клиент нажмёт кнопку)
async function ping() {
  if (!session?.tokenSN || deadSince) return;
  try {
    const url = `${QRPAY}/v02/history/operations`;
    const body = JSON.stringify({ EndDate: today(), LastTransactionDate: '', StatementPeriodCode: 0 });
    const r = await kfetch(url, { method: 'POST', headers: qrHeaders(url, body), body });
    const j = await r.json().catch(() => ({}));
    if (!(r.ok && (!j.StatusCode || j.StatusCode === 0))) sessionTrouble(j?.StatusCode ? j : { StatusCode: -101001 });
  } catch (_) {} // нет интернета — не повод будить людей
}

async function mark() { try { await ctx?.rt.set('kp/' + STATUS_KEY, { on: kaspiReady(), at: Date.now() }); } catch (_) {} }

export function kaspiReady() { return !!session?.tokenSN && !deadSince; }

export function startKaspi({ fs, env, log: lg, DIR, alert }) {
  setup(DIR, env);
  ctx = { fs, rt: fs.rt, log: lg, alert };
  const check = () => { const q = fs.rt.get('sig/kpreq') || {}; for (const [k, v] of Object.entries(q)) if (k.length >= 24) handle(k, v); };
  fs.onSignal(path => { if (path === '/' || path.startsWith('/kpreq')) check(); });
  fs.rt.ready().then(check);
  loadActive();
  if (active.size) poll();
  setInterval(async () => { await ping(); mark(); }, 20 * 60e3);
  fs.rt.ready().then(mark);
  log(session?.tokenSN ? 'оплата со страницы заказа включена (кассир ···' + String(session.phone || '').slice(-4) + ')' : 'кассир не подключён: войдите на http://localhost:3777/kaspi');
}

// ---------- страница входа кассира: http://localhost:3777/kaspi (только с этого компьютера) ----------
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function page(msg = '', bad = false) {
  const step = session?.tokenSN && !deadSince && !auth ? 'ok' : auth ? 'otp' : 'phone';
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Kaspi: вход кассира</title>
<body style="font-family:system-ui,sans-serif;max-width:520px;margin:40px auto;padding:0 16px;color:#222;line-height:1.45">
<h1 style="font-size:22px">Оплата через Kaspi на странице заказа</h1>
${msg ? `<p style="padding:10px 12px;border-radius:10px;background:${bad ? '#fde8e8;color:#a11' : '#e6f6ec;color:#176'}">${esc(msg)}</p>` : ''}
${step === 'ok' ? `<p>✅ Кассир подключён: <b>${esc(session.orgName || 'Kaspi Pay')}</b>, номер ···${esc(String(session.phone || '').slice(-4))}.<br>Клиенты могут оплачивать заказы по кнопке «Оплатить в Kaspi». Эту страницу можно закрыть.</p>
<form method="post" action="/kaspi/reset"><button style="padding:8px 14px">Подключить другого кассира</button></form>` : ''}
${step === 'phone' ? `${deadSince ? '<p style="color:#a11">Kaspi завершил вход кассира. Войдите заново.</p>' : ''}
<p>Введите номер <b>отдельного кассира</b>, которого вы добавили в Kaspi Pay. На этот номер придёт SMS с кодом.</p>
<form method="post" action="/kaspi/phone"><input name="phone" inputmode="numeric" placeholder="7071234567" style="font-size:18px;padding:8px;width:220px" autofocus>
<button style="font-size:16px;padding:8px 14px">Получить SMS</button></form>` : ''}
${step === 'otp' ? `<p>SMS с кодом отправлено на номер ···${esc(auth.phone.slice(-4))}. Введите код:</p>
<form method="post" action="/kaspi/otp"><input name="otp" inputmode="numeric" maxlength="6" style="font-size:22px;padding:8px;width:140px;letter-spacing:4px" autofocus>
<button style="font-size:16px;padding:8px 14px">Войти</button></form><p><a href="/kaspi/cancel">Ввести другой номер</a></p>` : ''}
<p style="color:#777;font-size:13px;margin-top:30px">Пока кассир подключён здесь, под его номером нельзя входить в приложение Kaspi Pay на телефоне: Kaspi отключит бота.</p></body>`;
}
export function kaspiHttp(req, res, DIR, env) {
  setup(DIR, env);
  const send = (html, code = 200) => { res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); };
  const go = () => { res.writeHead(303, { Location: '/kaspi' }); res.end(); };
  const path = req.url.split('?')[0];
  if (req.method === 'GET' && path === '/kaspi/cancel') { auth = null; return go(); }
  if (req.method === 'GET') return send(page());
  let raw = '';
  req.on('data', c => { raw += c; if (raw.length > 4096) req.destroy(); });
  req.on('end', async () => {
    const f = new URLSearchParams(raw);
    try {
      if (path === '/kaspi/phone') { await loginPhone(f.get('phone')); return send(page()); }
      if (path === '/kaspi/otp') { await loginOtp(f.get('otp')); return send(page('Готово! Кассир подключён, оплата на странице заказа работает.')); }
      if (path === '/kaspi/reset') { session = null; auth = null; writeFileSync(join(DIR_K, 'session.json'), 'null'); mark(); return go(); }
      go();
    } catch (e) {
      log('вход кассира:', e?.message || e);
      send(page(String(e?.message || e), true));
    }
  });
}

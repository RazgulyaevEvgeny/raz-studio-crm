// Распознавание накладных для склада (18.12): учёт кладёт файл в sig/ocr/<id> {f: base64, t: тип, status:'new'},
// бот отдаёт его бесплатному Gemini и пишет ответ туда же {status:'done', res:{supplier,bin,number,date,total,lines:[…]}}.
// Файл после чтения стирается, учёт сам убирает запись, когда забрал ответ.
import { GEMINI_MODELS } from './brain.js';

const PROMPT = `Это накладная, счёт или чек поставщика (Казахстан, русский или казахский язык). Извлеки данные и верни ТОЛЬКО JSON без пояснений:
{"supplier":"название поставщика (продавца), без ИП/ТОО в кавычках можно оставить","bin":"БИН или ИИН поставщика, только цифры, или пусто","number":"номер документа","date":"дата в формате ГГГГ-ММ-ДД","total":итоговая сумма числом,
"lines":[{"name":"наименование товара как в документе","qty":количество числом,"unit":"единица (шт, уп, м, л)","price":цена за единицу числом,"sum":сумма строки числом}]}
Покупатель — студия брендирования (ИП Разгуляев), его не путай с поставщиком. Пропусти строки доставки, итогов и НДС. Если поле не видно — пустая строка или 0.`;

const busy = new Set();

async function recognize(env, b64, mime) {
  const key = String(env.GEMINI_API_KEY || '').trim();
  if (!key) throw new Error('на рабочем ПК не задан ключ Gemini');
  let last = '';
  for (const model of GEMINI_MODELS) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ inlineData: { mimeType: mime, data: b64 } }, { text: PROMPT }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 8192, responseMimeType: 'application/json' },
      }),
    });
    if (r.status === 429 || r.status === 503 || r.status === 404) { last = 'Gemini занят (' + r.status + ')'; continue; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((j.error && j.error.message) || ('Gemini ответил ' + r.status));
    const txt = (j.candidates?.[0]?.content?.parts || []).filter(p => p.text && !p.thought).map(p => p.text).join('').trim();
    const m = txt.match(/\{[\s\S]*\}/);
    if (!m) { last = 'Gemini не вернул данные'; continue; }
    return JSON.parse(m[0]);
  }
  throw new Error(last || 'Gemini сейчас недоступен, попробуйте через минуту');
}

const num = v => { const n = +String(v ?? '').replace(/\s/g, '').replace(',', '.'); return isFinite(n) ? Math.round(n * 1000) / 1000 : 0; };
function clean(res) {
  const lines = (Array.isArray(res?.lines) ? res.lines : []).slice(0, 80).map(l => ({
    name: String(l?.name || '').trim().slice(0, 160), qty: num(l?.qty), unit: String(l?.unit || '').slice(0, 12), price: num(l?.price), sum: num(l?.sum),
  })).filter(l => l.name);
  return {
    supplier: String(res?.supplier || '').trim().slice(0, 100), bin: String(res?.bin || '').replace(/\D/g, '').slice(0, 12),
    number: String(res?.number || '').trim().slice(0, 40), date: /^\d{4}-\d\d-\d\d$/.test(res?.date || '') ? res.date : '', total: num(res?.total), lines,
  };
}

export function startOcr({ fs, env, log }) {
  const handle = async (id, v) => {
    if (busy.has(id) || !v || v.status !== 'new' || !v.f) return;
    if (Date.now() - (+v.at || 0) > 10 * 60e3) { try { await fs.rt.remove('sig/ocr/' + id); } catch (_) {} return; }
    busy.add(id);
    try {
      await fs.rt.update('sig/ocr/' + id, { status: 'work' });
      const res = clean(await recognize(env, v.f, String(v.t || 'application/pdf')));
      await fs.rt.set('sig/ocr/' + id, { status: 'done', res, at: v.at, doneAt: Date.now() });
      log(`накладная распознана: ${res.supplier || 'поставщик не найден'}, строк ${res.lines.length}`);
    } catch (e) {
      try { await fs.rt.set('sig/ocr/' + id, { status: 'error', error: String(e?.message || e).slice(0, 200), at: v.at }); } catch (_) {}
      log('накладная не распознана:', e?.message || e);
    } finally { busy.delete(id); }
  };
  const check = () => { const q = fs.rt.get('sig/ocr') || {}; for (const [k, v] of Object.entries(q)) handle(k, v); };
  fs.onSignal(path => { if (path === '/' || path.startsWith('/ocr')) check(); });
  fs.rt.ready().then(check);
  log('распознавание накладных для склада включено');
}

/**
 * ym-wave — посредник между экраном в студии и Яндекс Музыкой.
 * Крутит выбранную станцию (по умолчанию «Моя волна») и отдаёт экрану: название, исполнителя, обложку и ссылку на звук.
 *
 * Секреты (Cloudflare → ym-wave → Settings → Variables and secrets):
 *   YM_TOKEN  — OAuth-токен Яндекс Музыки (как пароль: никому не показывать)
 *   TV_KEY    — ключ; тот же ключ прописан в tv.html
 *
 * Адреса:
 *   GET  /stations?k=KEY                                   → { stations:[{id, name, type}] } — все станции Яндекса для выбора в админке
 *   GET  /wave?k=KEY&st=STATION&mood=&div=&lang=&last=ID   → { batchId, tracks:[{id, albumId, title, artist, cover, durationMs}] }
 *   GET  /url?k=KEY&id=TRACK_ID                            → { url }
 *   GET  /search?k=KEY&q=ТЕКСТ                             → { tracks:[…] } — поиск треков для пульта в телефоне
 *   POST /feedback?k=KEY                                   ← { st, type, trackId, albumId, batchId, played }
 *
 *   st=pl:newyear — не станция, а плейлист: ищем зарубежную рождественскую классику, берём официальный плейлист Яндекса
 *   (или самый популярный) и отдаём его треки вперемешку, по 10 за раз.
 *
 * API у Яндекс Музыки неофициальное. Если Яндекс что-то поменяет — правится здесь, экран трогать не нужно.
 */

const API = 'https://api.music.yandex.net';
const SALT = 'XGRlBW9FXlekgbPrRHuSiA';
const ALLOWED = ['https://razgulyaevevgeny.github.io'];
const MOODS = ['all', 'calm', 'fun', 'active', 'sad'];
const DIVS = ['default', 'favorite', 'popular', 'discover'];
const LANGS = ['any', 'russian', 'not-russian'];
const okStation = s => /^[a-z]+:[A-Za-z0-9_.-]+$/.test(s || '');

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const q = url.searchParams;
    const origin = req.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': ALLOWED.includes(origin) ? origin : ALLOWED[0],
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (q.get('k') !== env.TV_KEY) return json({ error: 'forbidden' }, 403, cors);

    const ym = (path, init = {}) => fetch(API + path, {
      ...init,
      headers: {
        Authorization: 'OAuth ' + env.YM_TOKEN,
        'X-Yandex-Music-Client': 'YandexMusicAndroid/24023621',
        'Content-Type': 'application/json',
        ...(init.headers || {}),
      },
    });

    try {
      if (url.pathname === '/stations') {
        const j = await (await ym('/rotor/stations/list?language=ru')).json();
        const stations = (j.result || []).map(x => x.station).filter(Boolean).map(s => ({
          id: s.id.type + ':' + s.id.tag, name: s.name, type: s.id.type,
        }));
        return json({ stations }, 200, cors);
      }

      if (url.pathname === '/wave' && (q.get('st') || '').startsWith('pl:')) {
        const tag = q.get('st').slice(3), tracks = await playlistTracks(ym, tag);
        return json({ batchId: '', tracks, from: (plCache[tag] || {}).from || '' }, 200, cors);
      }

      if (url.pathname === '/wave') {
        const st = okStation(q.get('st')) ? q.get('st') : 'user:onyourwave';
        const mood = MOODS.includes(q.get('mood')) ? q.get('mood') : 'calm';
        const div = DIVS.includes(q.get('div')) ? q.get('div') : 'default';
        const lang = LANGS.includes(q.get('lang')) ? q.get('lang') : 'any';
        await ym(`/rotor/station/${st}/settings2`, { method: 'POST', body: JSON.stringify({ moodEnergy: mood, diversity: div, language: lang, type: 'rotor' }) }).catch(() => {});
        const last = q.get('last');
        const r = await ym(`/rotor/station/${st}/tracks?settings2=true${last ? '&queue=' + encodeURIComponent(last) : ''}`);
        const j = await r.json();
        const res = j.result || {};
        const tracks = (res.sequence || []).map(s => s.track).filter(Boolean).map(mapTrack);
        return json({ batchId: res.batchId || '', tracks }, 200, cors);
      }

      if (url.pathname === '/search') {
        const text = (q.get('q') || '').trim().slice(0, 100);
        if (!text) return json({ tracks: [] }, 200, cors);
        const j = await (await ym(`/search?text=${encodeURIComponent(text)}&type=track&page=0&nocorrect=false`)).json();
        const list = (((j.result || {}).tracks || {}).results || []).filter(t => t && t.available !== false).slice(0, 30);
        return json({ tracks: list.map(mapTrack) }, 200, cors);
      }

      if (url.pathname === '/url') {
        const id = q.get('id');
        const r = await ym(`/tracks/${id}/download-info`);
        const list = (await r.json()).result || [];
        const mp3 = list.filter(x => x.codec === 'mp3').sort((a, b) => b.bitrateInKbps - a.bitrateInKbps)[0] || list[0];
        if (!mp3) return json({ error: 'no-stream' }, 404, cors);
        const xml = await (await fetch(mp3.downloadInfoUrl)).text();
        const tag = n => (xml.match(new RegExp(`<${n}>([^<]*)</${n}>`)) || [])[1] || '';
        const host = tag('host'), path = tag('path'), ts = tag('ts'), s = tag('s');
        const sign = await md5(SALT + path.slice(1) + s);
        return json({ url: `https://${host}/get-mp3/${sign}/${ts}${path}` }, 200, cors);
      }

      if (url.pathname === '/feedback' && req.method === 'POST') {
        const b = await req.json();
        if (String(b.st || '').startsWith('pl:')) return json({ ok: true }, 200, cors);   // у плейлиста нет «обучения волны»
        const st = okStation(b.st) ? b.st : 'user:onyourwave';
        const body = { type: b.type, timestamp: new Date().toISOString(), from: 'radio-mobile-' + st.replace(':', '-') + '-default' };
        if (b.trackId) body.trackId = b.albumId ? `${b.trackId}:${b.albumId}` : b.trackId;
        if (b.played != null) body.totalPlayedSeconds = b.played;
        await ym(`/rotor/station/${st}/feedback${b.batchId ? '?batch-id=' + encodeURIComponent(b.batchId) : ''}`,
          { method: 'POST', body: JSON.stringify(body) });
        return json({ ok: true }, 200, cors);
      }

      return json({ error: 'not-found' }, 404, cors);
    } catch (e) {
      return json({ error: String(e) }, 502, cors);
    }
  },
};

/* Плейлисты-подборки: какой текст искать. Найденный плейлист запоминаем на 6 часов. */
// newyear — зарубежная классика Рождества (Jingle Bells, Sinatra, Mariah Carey…): русские треки отсеиваем (по кириллице)
const PLAYLISTS = { newyear: { q: ['christmas classics', 'christmas hits', 'christmas songs', 'jingle bells'], noRu: true } };
const CYR = /[а-яё]/i;
const plCache = {};
async function playlistTracks(ym, tag) {
  const cfg = PLAYLISTS[tag]; if (!cfg) return []; const queries = cfg.q;
  let c = plCache[tag];
  if (!c || Date.now() - c.at > 6 * 3600e3) {
    let best = null;
    for (const text of queries) {
      const j = await (await ym(`/search?text=${encodeURIComponent(text)}&type=playlist&page=0&nocorrect=false`)).json();
      const list = (((j.result || {}).playlists || {}).results || []).filter(p => p && (p.trackCount || 0) >= 20 && !(cfg.noRu && CYR.test(p.title || '')));
      const login = p => String((p.owner && p.owner.login) || '');
      // сначала плейлисты самого Яндекса (yamusic-…, music-blog), потом самый популярный
      const off = list.filter(p => /^(yamusic|music-blog|yandexmusic)/i.test(login(p)));
      const pick = (off.length ? off : list).sort((a, b) => (b.likesCount || 0) - (a.likesCount || 0))[0];
      if (pick && (!best || (off.length && !/^(yamusic|music-blog|yandexmusic)/i.test(login(best))))) best = pick;
      if (best && /^(yamusic|music-blog|yandexmusic)/i.test(login(best))) break;
    }
    if (!best) return [];
    const uid = best.uid || (best.owner && best.owner.uid);
    const pj = await (await ym(`/users/${uid}/playlists/${best.kind}?rich-tracks=true`)).json();
    let items = ((pj.result || {}).tracks || []);
    let tracks = items.map(x => x.track).filter(t => t && t.available !== false);
    if (!tracks.length && items.length) {   // Яндекс отдал только номера треков — дозапрашиваем сами треки
      const ids = items.map(x => x.id).filter(Boolean).slice(0, 300).join(',');
      const tj = await (await ym('/tracks', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'track-ids=' + encodeURIComponent(ids) })).json();
      tracks = (tj.result || []).filter(t => t && t.available !== false);
    }
    let list = tracks.map(mapTrack);
    if (cfg.noRu) list = list.filter(t => !CYR.test(t.title + ' ' + t.artist));
    c = plCache[tag] = { at: Date.now(), tracks: list, from: (best.owner && best.owner.login) + '/' + best.kind + ' ' + (best.title || '') };
  }
  const all = c.tracks.slice();
  for (let i = all.length - 1; i > 0; i--) { const k = Math.floor(Math.random() * (i + 1)); [all[i], all[k]] = [all[k], all[i]]; }
  return all.slice(0, 10);
}

function mapTrack(t) {
  return {
    id: String(t.id),
    albumId: t.albums && t.albums[0] ? String(t.albums[0].id) : '',
    title: t.title + (t.version ? ` (${t.version})` : ''),
    artist: (t.artists || []).map(a => a.name).join(', '),
    cover: t.coverUri ? 'https://' + t.coverUri.replace('%%', '200x200') : '',
    durationMs: t.durationMs || 0,
  };
}

function json(o, status, headers) {
  return new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}
async function md5(str) {
  const buf = await crypto.subtle.digest('MD5', new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

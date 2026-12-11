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
 *   st=pl:likes — «Моя коллекция»: песни, отмеченные ❤ «Мне нравится» в Яндекс Музыке, ПО ПОРЯДКУ, как в приложении
 *   (сверху новые). Без last — с первой песни; с last=ID — следующие 10 после этой песни; в конце списка — снова сначала.
 *   st=pl:newyear — не станция, а плейлист: собираем зарубежную рождественскую классику
 *   (Sinatra, Mariah Carey, Wham!…) поиском по каждой песне и отдаём вперемешку, по 10 за раз.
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

      if (url.pathname === '/wave' && q.get('st') === 'pl:likes') {
        const tracks = await likedTracks(ym, q.get('last'));
        return json({ batchId: '', tracks, from: likesCache ? likesCache.ids.length + ' liked' : '' }, 200, cors);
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
// newyear — зарубежная классика Рождества. Чужие плейлисты оказались забиты каверами,
// поэтому собираем свой: ищем каждую песню по «исполнитель название» и берём первый найденный оригинал.
const PLAYLISTS = { newyear: [
  'Frank Sinatra Jingle Bells', 'Mariah Carey All I Want for Christmas Is You', 'Wham! Last Christmas', 'Bing Crosby White Christmas',
  'Michael Bublé It\'s Beginning to Look a Lot Like Christmas', 'Brenda Lee Rockin\' Around the Christmas Tree', 'Bobby Helms Jingle Bell Rock',
  'Dean Martin Let It Snow', 'Nat King Cole The Christmas Song', 'Andy Williams It\'s the Most Wonderful Time of the Year',
  'Burl Ives A Holly Jolly Christmas', 'José Feliciano Feliz Navidad', 'Chuck Berry Run Rudolph Run', 'Elvis Presley Blue Christmas',
  'Frank Sinatra Have Yourself a Merry Little Christmas', 'Ella Fitzgerald Sleigh Ride', 'Eartha Kitt Santa Baby', 'The Ronettes Sleigh Ride',
  'Darlene Love Christmas (Baby Please Come Home)', 'Paul McCartney Wonderful Christmastime', 'Band Aid Do They Know It\'s Christmas',
  'Slade Merry Xmas Everybody', 'Shakin\' Stevens Merry Christmas Everyone', 'Chris Rea Driving Home for Christmas', 'Boney M. Mary\'s Boy Child',
  'Louis Armstrong Zat You, Santa Claus', 'Dean Martin Baby It\'s Cold Outside', 'Perry Como It\'s Beginning to Look a Lot Like Christmas',
  'The Jackson 5 Santa Claus Is Coming to Town', 'Kelly Clarkson Underneath the Tree', 'Ariana Grande Santa Tell Me', 'Michael Bublé Holly Jolly Christmas',
  'John Lennon Happy Xmas (War Is Over)', 'Gene Autry Rudolph the Red-Nosed Reindeer', 'Judy Garland Have Yourself a Merry Little Christmas',
  'Frank Sinatra Let It Snow', 'ABBA Happy New Year', 'Bing Crosby Jingle Bells', 'Ella Fitzgerald Frosty the Snowman', 'Michael Bublé Santa Claus Is Coming to Town',
] };
const plCache = {};
async function playlistTracks(ym, tag) {
  const songs = PLAYLISTS[tag]; if (!songs) return [];
  let c = plCache[tag];
  if (!c || Date.now() - c.at > 12 * 3600e3 || c.tracks.length < 5) {
    const found = [], seen = new Set();
    for (let i = 0; i < songs.length; i += 8) {   // по 8 запросов за раз, чтобы Яндекс не обиделся
      const part = await Promise.all(songs.slice(i, i + 8).map(text =>
        ym(`/search?text=${encodeURIComponent(text)}&type=track&page=0&nocorrect=false`).then(r => r.json())
          .then(j => ((((j.result || {}).tracks || {}).results || []).find(t => t && t.available !== false)) || null).catch(() => null)));
      part.forEach(t => { if (t && !seen.has(String(t.id))) { seen.add(String(t.id)); found.push(mapTrack(t)); } });
    }
    c = plCache[tag] = { at: Date.now(), tracks: found, from: found.length + ' songs' };
  }
  const all = c.tracks.slice();
  for (let i = all.length - 1; i > 0; i--) { const k = Math.floor(Math.random() * (i + 1)); [all[i], all[k]] = [all[k], all[i]]; }
  return all.slice(0, 10);
}

/* «Моя коллекция» = песни с ❤ «Мне нравится» владельца токена, по порядку как в Яндекс Музыке (сверху новые).
   Список запоминаем на 20 минут (новые лайки подхватятся сами). Экран присылает last — последнюю песню,
   которая у него уже есть, и получает 10 следующих за ней. Дошли до конца — начинаем сначала. */
let likesCache = null;
async function likedTracks(ym, last) {
  if (!likesCache || Date.now() - likesCache.at > 20 * 60e3 || !likesCache.ids.length) {
    const acc = await (await ym('/account/status')).json();
    const uid = ((acc.result || {}).account || {}).uid;
    if (!uid) throw new Error('нет входа в Яндекс Музыку');
    const j = await (await ym(`/users/${uid}/likes/tracks`)).json();
    const list = (((j.result || {}).library || {}).tracks || []).map((t, i) => ({ t, i, ts: Date.parse(t.timestamp || '') || 0 }));
    list.sort((a, b) => (b.ts - a.ts) || (a.i - b.i));   // сверху — последние лайки, как в приложении
    likesCache = { at: Date.now(), ids: list.map(({ t }) => t.albumId ? `${t.id}:${t.albumId}` : String(t.id)) };
  }
  const ids = likesCache.ids; if (!ids.length) return [];
  const pos = last ? ids.findIndex(x => x.split(':')[0] === String(last).split(':')[0]) : -1;
  const out = [];
  for (let start = pos + 1, round = 0; out.length < 10 && round < 4; round++) {
    const pick = [];
    for (let k = 0; k < 14 && pick.length < ids.length; k++) pick.push(ids[(start + k) % ids.length]);
    start = (start + pick.length) % ids.length;
    const r = await (await ym('/tracks', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'track-ids=' + encodeURIComponent(pick.join(',')) + '&with-positions=false' })).json();
    const byId = {}; (r.result || []).forEach(t => { if (t) byId[String(t.id)] = t; });
    for (const id of pick) {   // Яндекс может вернуть песни не по порядку — раскладываем по своему списку
      const t = byId[id.split(':')[0]];
      if (t && t.available !== false && out.length < 10) out.push(mapTrack(t));
    }
    if (pick.length >= ids.length) break;
  }
  return out;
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

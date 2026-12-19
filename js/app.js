const LISTENBRAINZ_CONFIG = {
  username: 'nyanix',
  pollIntervalMs: 15000,
  statsPollIntervalMs: 300000
};

const LASTFM_CONFIG = {
  username: 'nyanixx',
  apiKey: ''
};

const LB_API = 'https://api.listenbrainz.org/1';
const LFM_PLACEHOLDER = '2a96cbd8b46e442fc41c2b86b821562f';

const CACHE_KEYS = {
  nowPlaying: 'nyanix_lb_np_v6',
  stats: 'nyanix_lb_stats_v8',
  avatars: 'nyanix_artist_avatars_v2',
  covers: 'nyanix_lfm_covers_v4'
};

const TTL = {
  nowPlaying: 12000,          // 12 сек — защита от спама при частых F5
  stats: 5 * 60 * 1000,       // 5 мин
  avatars: 7 * 24 * 3600000,  // 7 дней
  coverFound: 7 * 24 * 3600000,
  coverMiss: 30 * 60 * 1000   // 30 мин для треков без обложки
};

const npCoverLink = document.getElementById('np-cover-link');
const npCover = document.getElementById('np-cover');
const npStatus = document.getElementById('np-status');
const npTitle = document.getElementById('np-title');
const npSub = document.getElementById('np-sub');

const topArtistsGrid = document.getElementById('top-artists-grid');
const musicMinutesEl = document.getElementById('music-minutes');
const musicHoursEl = document.getElementById('music-hours');
const favTrackLink = document.getElementById('fav-track-link');
const favTrackCover = document.getElementById('fav-track-cover');
const favTrackTitle = document.getElementById('fav-track-title');
const favTrackArtist = document.getElementById('fav-track-artist');

let lastTrackKey = '';
let isFetchingNowPlaying = false;
let isFetchingStats = false;
let lbBackoffUntil = 0;

function readCache(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeCache(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

async function fetchJson(url, timeoutMs = 10000) {
  const isLb = url.startsWith(LB_API);
  if (isLb && Date.now() < lbBackoffUntil) return null;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
    if (res.status === 429) {
      const resetSec = Number(res.headers.get('X-RateLimit-Reset-In') || res.headers.get('Retry-After')) || 30;
      if (isLb) lbBackoffUntil = Date.now() + Math.min(Math.max(resetSec, 10), 120) * 1000;
      return null;
    }
    if (!res.ok || res.status === 204) return null;
    const text = await res.text();
    if (!text) return null;
    return JSON.parse(text);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function isValidLfmImage(url) {
  return Boolean(url && typeof url === 'string' && !url.includes(LFM_PLACEHOLDER));
}

function lastFmTrackUrl(artist, track) {
  const a = (artist || '').trim();
  const t = (track || '').trim();
  if (!a || !t) return `https://www.last.fm/user/${encodeURIComponent(LASTFM_CONFIG.username)}`;
  const enc = (s) => encodeURIComponent(s).replace(/%20/g, '+');
  return `https://www.last.fm/music/${enc(a)}/_/${enc(t)}`;
}

function caaCoverUrl(mbid) {
  return mbid ? `https://coverartarchive.org/release/${encodeURIComponent(mbid)}/front-250` : '';
}

function extractYoutubeThumb(add) {
  const url = add?.origin_url || add?.url || '';
  const m = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|music\.youtube\.com\/watch\?v=)([\w-]{11})/);
  return m ? `https://i.ytimg.com/vi/${m[1]}/hqdefault.jpg` : '';
}

function normalizeStr(s) {
  return (s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

function cleanQuery(str) {
  return (str || '')
    .replace(/~[^~]*~/g, ' ')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/[☆★♪♫]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokensMatch(a, b) {
  const na = normalizeStr(a);
  const nb = normalizeStr(b);
  if (!na || !nb) return false;
  if (na.includes(nb) || nb.includes(na)) return true;
  const wordsA = (a || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);
  const wordsB = (b || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);
  if (!wordsA.length || !wordsB.length) return false;
  return wordsA.some((w) => wordsB.includes(w));
}

// =========================================================
// Cover Fetcher (с жёстким кэшированием и защитой от спама)
// =========================================================
async function fetchTrackCover(artist, track, { album = '', allowRecent = false } = {}) {
  const cleanArtist = (artist || '').trim();
  const cleanTrack = (track || '').trim();
  const cleanAlbum = (album || '').trim();
  if (!cleanArtist || !cleanTrack) return '';

  const cacheKey = `${cleanArtist.toLowerCase()}:::${cleanTrack.toLowerCase()}:::${cleanAlbum.toLowerCase()}`;
  const coverCache = readCache(CACHE_KEYS.covers) || {};
  const cached = coverCache[cacheKey];

  if (cached && typeof cached === 'object') {
    const age = Date.now() - (cached.ts || 0);
    if (cached.url && age < TTL.coverFound) return cached.url;
    if (!cached.url && age < TTL.coverMiss) return '';
  }

  const saveAndReturn = (url) => {
    const valid = isValidLfmImage(url) ? url : '';
    coverCache[cacheKey] = { url: valid, ts: Date.now() };
    writeCache(CACHE_KEYS.covers, coverCache);
    return valid;
  };

  // 1. Официальный Last.fm API (если указан apiKey)
  if (LASTFM_CONFIG.apiKey) {
    const params = new URLSearchParams({
      method: 'track.getInfo',
      artist: cleanArtist,
      track: cleanTrack,
      api_key: LASTFM_CONFIG.apiKey,
      autocorrect: '1',
      format: 'json'
    });
    const data = await fetchJson(`https://ws.audioscrobbler.com/2.0/?${params.toString()}`, 5000);
    const images = data?.track?.album?.image || [];
    const img = (images[images.length - 1]?.['#text'] || '').trim();
    if (isValidLfmImage(img)) return saveAndReturn(img);
  }

  // 2. Последний скробл Last.fm (без ключа)
  if (allowRecent && LASTFM_CONFIG.username) {
    const recent = await fetchJson(
      `https://lastfm-last-played.biancarosa.com.br/${encodeURIComponent(LASTFM_CONFIG.username)}/latest-song`,
      4000
    );
    const lfmTrack = recent?.track;
    if (lfmTrack && tokensMatch(lfmTrack.name, cleanTrack)) {
      const images = lfmTrack.image || [];
      const img = (images[images.length - 1]?.['#text'] || '').trim();
      if (isValidLfmImage(img)) return saveAndReturn(img);
    }
  }

  // 3. iTunes JSONP со строгой проверкой совпадения
  const mbArtist = cleanQuery(cleanArtist);
  const mbTrack = cleanQuery(cleanTrack);
  const q = encodeURIComponent(`${mbArtist} ${mbTrack}`.trim());
  const it = await fetchJsonp(`https://itunes.apple.com/search?term=${q}&entity=song&limit=5`);
  const itMatch = (it?.results || []).find(
    (r) => tokensMatch(r.artistName, cleanArtist) || tokensMatch(r.trackName, cleanTrack)
  );
  if (itMatch?.artworkUrl100) {
    return saveAndReturn(itMatch.artworkUrl100.replace('100x100', '300x300'));
  }

  // 4. Deezer JSONP со строгой проверкой совпадения
  const dz = await fetchJsonp(`https://api.deezer.com/search/track?q=${q}&limit=5&output=jsonp`);
  const dzMatch = (dz?.data || []).find(
    (r) => tokensMatch(r.artist?.name, cleanArtist) || tokensMatch(r.title, cleanTrack)
  );
  const dzCover = dzMatch?.album?.cover_medium || dzMatch?.album?.cover_big || dzMatch?.album?.cover;
  if (dzCover) return saveAndReturn(dzCover);

  return saveAndReturn('');
}

function setImgWithFallback(imgEl, url, fallback) {
  if (!imgEl) return;
  if (!url) {
    if (imgEl.getAttribute('src') !== fallback) imgEl.src = fallback;
    return;
  }
  if (imgEl.getAttribute('src') === url) return;
  imgEl.onerror = () => {
    imgEl.onerror = null;
    imgEl.src = fallback;
  };
  imgEl.src = url;
}

// =========================================================
// Now Playing (живое обновление без спама)
// =========================================================
function applyNowPlaying(data) {
  if (!data) return;
  if (data.title) npTitle.textContent = data.title;
  if (data.sub) npSub.textContent = data.sub;
  if (data.status) npStatus.textContent = data.status;
  if (npCoverLink && data.href) npCoverLink.href = data.href;
  setImgWithFallback(npCover, data.coverUrl, 'assets/cover.png');
}

async function fetchNowPlaying({ force = false } = {}) {
  if (isFetchingNowPlaying || document.hidden) return;

  const cachedNp = readCache(CACHE_KEYS.nowPlaying);
  if (!force && cachedNp && Date.now() - (cachedNp.ts || 0) < TTL.nowPlaying) {
    return;
  }

  isFetchingNowPlaying = true;
  try {
    const user = encodeURIComponent(LISTENBRAINZ_CONFIG.username);
    let listen = null;
    let isPlaying = false;

    const npData = await fetchJson(`${LB_API}/user/${user}/playing-now`);
    if (npData?.payload?.playing_now && npData.payload.listens?.length) {
      listen = npData.payload.listens[0];
      isPlaying = true;
    } else {
      const recentData = await fetchJson(`${LB_API}/user/${user}/listens?count=1`);
      if (recentData?.payload?.listens?.length) {
        listen = recentData.payload.listens[0];
      }
    }

    if (!listen?.track_metadata) return;

    const meta = listen.track_metadata;
    const add = meta.additional_info || {};
    const mbidMap = meta.mbid_mapping || {};

    const artist = meta.artist_name || '';
    const track = meta.track_name || '';
    const release = meta.release_name || '';
    const releaseMbid = mbidMap.caa_release_mbid || mbidMap.release_mbid || add.release_mbid || '';
    const recordingMbid = mbidMap.recording_mbid || add.recording_mbid || '';
    const statusText = isPlaying ? 'NOW PLAYING' : 'LAST PLAYED';
    const trackKey = `${artist}:::${track}`;

    const sameTrackAsCache = cachedNp && cachedNp.title === `${artist} — ${track}`;
    const initialCover = sameTrackAsCache && cachedNp.coverUrl
      ? cachedNp.coverUrl
      : (caaCoverUrl(releaseMbid) || extractYoutubeThumb(add) || 'assets/cover.png');

    const payload = {
      title: artist && track ? `${artist} — ${track}` : npTitle.textContent,
      sub: release || 'ListenBrainz',
      status: statusText,
      href: lastFmTrackUrl(artist, track),
      coverUrl: initialCover,
      ts: Date.now()
    };

    applyNowPlaying(payload);
    writeCache(CACHE_KEYS.nowPlaying, payload);

    // Ищем обложку ТОЛЬКО если трек сменился или обложка ещё дефолтная
    if (trackKey !== lastTrackKey || initialCover === 'assets/cover.png') {
      lastTrackKey = trackKey;
      const foundCover = await fetchTrackCover(artist, track, { album: release, allowRecent: true });
      if (foundCover && lastTrackKey === trackKey) {
        payload.coverUrl = foundCover;
        payload.ts = Date.now();
        setImgWithFallback(npCover, foundCover, 'assets/cover.png');
        writeCache(CACHE_KEYS.nowPlaying, payload);
      }
    }
  } finally {
    isFetchingNowPlaying = false;
  }
}

// =========================================================
// Fixed Artists (кэш на 7 дней — 0 лишних запросов при F5)
// =========================================================
function fetchJsonp(url, timeoutMs = 4000) {
  return new Promise((resolve) => {
    const cbName = `__lb_cb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const script = document.createElement('script');
    let settled = false;

    const cleanup = () => {
      if (settled) return;
      settled = true;
      delete window[cbName];
      script.remove();
    };

    const timer = setTimeout(() => {
      cleanup();
      resolve(null);
    }, timeoutMs);

    window[cbName] = (data) => {
      clearTimeout(timer);
      cleanup();
      resolve(data);
    };

    script.onerror = () => {
      clearTimeout(timer);
      cleanup();
      resolve(null);
    };

    const sep = url.includes('?') ? '&' : '?';
    script.src = `${url}${sep}callback=${cbName}`;
    document.head.appendChild(script);
  });
}

async function fetchArtistAvatar(artistName) {
  if (!artistName) return '';
  const q = encodeURIComponent(artistName);

  const dz = await fetchJsonp(`https://api.deezer.com/search/artist?q=${q}&limit=1&output=jsonp`);
  const dzPic = dz?.data?.[0]?.picture_medium || dz?.data?.[0]?.picture_big || dz?.data?.[0]?.picture;
  if (dzPic) return dzPic;

  const it = await fetchJsonp(`https://itunes.apple.com/search?term=${q}&entity=album&limit=1`);
  const itArt = it?.results?.[0]?.artworkUrl100;
  if (itArt) return itArt.replace('100x100', '300x300');

  return '';
}

const FIXED_ARTISTS = [
  { name: 'Ado', genre: 'J-Pop / Utaite', avatar: 'assets/artist-ado.png', url: 'https://www.last.fm/music/Ado' },
  { name: '9Lana', genre: 'J-Pop / Utaite', url: 'https://www.last.fm/music/9Lana' },
  { name: 'Eve', genre: 'J-Pop / J-Rock', avatar: 'assets/artist-eve.png', url: 'https://www.last.fm/music/Eve' },
  { name: 'natori', genre: 'J-Pop / Alternative', url: 'https://www.last.fm/music/natori' },
  { name: 'YOASOBI', genre: 'J-Pop / Synth-pop', url: 'https://www.last.fm/music/YOASOBI' },
  { name: 'Creepy Nuts', genre: 'Hip-Hop / J-Rap', url: 'https://www.last.fm/music/Creepy+Nuts' }
];

function renderFixedArtists() {
  if (!topArtistsGrid) return;
  const layoutClasses = [
    'artist-item--tl',
    'artist-item--mid',
    'artist-item--tr',
    'artist-item--bl',
    'artist-item--mid',
    'artist-item--br'
  ];

  const cachedAvatars = readCache(CACHE_KEYS.avatars) || {};
  const frag = document.createDocumentFragment();

  FIXED_ARTISTS.forEach((artist, idx) => {
    const a = document.createElement('a');
    a.className = `artist-item ${layoutClasses[idx] || 'artist-item--mid'}`;
    a.href = artist.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';

    const entry = cachedAvatars[artist.name];
    const isFresh = entry && entry.url && Date.now() - (entry.ts || 0) < TTL.avatars;
    const initialAvatar = artist.avatar || (isFresh ? entry.url : 'assets/artist-fallback.png');

    a.innerHTML = `
      <span class="wavy-thumb">
        <img src="${initialAvatar}" alt="" class="wavy-thumb__img" decoding="async">
      </span>
      <span class="artist-item__meta">
        <span class="artist-item__name"></span>
        <span class="artist-item__sub"></span>
      </span>
    `;

    const imgEl = a.querySelector('img');
    imgEl.alt = artist.name;
    a.querySelector('.artist-item__name').textContent = artist.name;
    a.querySelector('.artist-item__sub').textContent = `#${idx + 1} · ${artist.genre}`;
    frag.appendChild(a);

    // Запрашиваем аватарку только если её нет в свежем кэше
    if (!artist.avatar && !isFresh) {
      fetchArtistAvatar(artist.name).then((url) => {
        if (url) {
          setImgWithFallback(imgEl, url, 'assets/artist-fallback.png');
          cachedAvatars[artist.name] = { url, ts: Date.now() };
          writeCache(CACHE_KEYS.avatars, cachedAvatars);
        }
      });
    }
  });

  topArtistsGrid.innerHTML = '';
  topArtistsGrid.appendChild(frag);
}

// =========================================================
// Music Tab Stats (кэш 5 минут — не дёргает API при частых F5)
// =========================================================
function applyMusicStats(stats) {
  if (!stats) return;
  if (typeof stats.totalMinutes === 'number' && stats.totalMinutes >= 0) {
    if (musicMinutesEl) musicMinutesEl.textContent = stats.totalMinutes.toLocaleString('en-US');
    if (musicHoursEl) musicHoursEl.textContent = `≈ ${stats.totalHours} hours total`;
  }
  if (stats.fav) {
    if (favTrackTitle) favTrackTitle.textContent = stats.fav.title || 'Vivarium';
    if (favTrackArtist) favTrackArtist.textContent = stats.fav.artist || 'Ado';
    if (favTrackLink && stats.fav.href) favTrackLink.href = stats.fav.href;
    setImgWithFallback(favTrackCover, stats.fav.coverUrl, 'assets/fav-fallback.png');
  }
}

async function fetchWeekListens(user, weekAgoSec) {
  const all = [];
  let maxTs = null;

  // Берём до 3 страниц по 1000 треков за последние 7 дней (покрывает 24/7 прослушивание)
  for (let page = 0; page < 3; page++) {
    const url = maxTs
      ? `${LB_API}/user/${user}/listens?count=1000&max_ts=${maxTs}`
      : `${LB_API}/user/${user}/listens?count=1000&min_ts=${weekAgoSec}`;
    const data = await fetchJson(url);
    const batch = data?.payload?.listens || [];
    if (!batch.length) break;

    let reachedOlder = false;
    for (const item of batch) {
      if ((item.listened_at || 0) >= weekAgoSec) {
        all.push(item);
      } else {
        reachedOlder = true;
      }
    }

    if (batch.length < 1000 || reachedOlder) break;
    const oldest = batch[batch.length - 1]?.listened_at;
    if (!oldest || oldest <= weekAgoSec) break;
    maxTs = oldest;
  }

  return all;
}

async function fetchMusicStats({ force = false } = {}) {
  if (isFetchingStats || document.hidden) return;

  const cachedStats = readCache(CACHE_KEYS.stats);
  if (!force && cachedStats && Date.now() - (cachedStats.ts || 0) < TTL.stats) {
    return;
  }

  isFetchingStats = true;
  try {
    const user = encodeURIComponent(LISTENBRAINZ_CONFIG.username);
    const weekAgoSec = Math.floor(Date.now() / 1000) - 7 * 86400;

    const [weekListens, favAll] = await Promise.all([
      fetchWeekListens(user, weekAgoSec),
      fetchJson(`${LB_API}/stats/user/${user}/recordings?count=1&range=all_time`)
    ]);

    if (!weekListens.length && !favAll) return;

    const listens = weekListens;
    let knownSec = 0;
    let knownCount = 0;
    let missingCount = 0;

    for (const item of listens) {
      const info = item?.track_metadata?.additional_info || {};
      const durMs = Number(info.duration_ms);
      const durSec = Number(info.duration);
      const sec = durMs > 0 ? durMs / 1000 : (durSec > 0 ? durSec : 0);
      if (sec > 0 && sec < 3600) {
        knownSec += sec;
        knownCount += 1;
      } else {
        missingCount += 1;
      }
    }

    const avgSec = knownCount > 0 ? knownSec / knownCount : 210;
    const totalSec = knownSec + missingCount * avgSec;
    const totalMinutes = Math.round(totalSec / 60);

    let topRec = favAll?.payload?.recordings?.[0] || null;

    if (!topRec && listens.length) {
      const trackMap = new Map();
      for (const item of listens) {
        const meta = item?.track_metadata;
        if (!meta?.track_name) continue;
        const key = `${meta.artist_name || ''}:::${meta.track_name}`;
        const mbidMap = meta.mbid_mapping || {};
        const entry = trackMap.get(key) || {
          track_name: meta.track_name,
          artist_name: meta.artist_name || '',
          recording_mbid: mbidMap.recording_mbid || '',
          caa_release_mbid: mbidMap.caa_release_mbid || mbidMap.release_mbid || '',
          listen_count: 0
        };
        entry.listen_count += 1;
        trackMap.set(key, entry);
      }
      topRec = Array.from(trackMap.values()).sort((a, b) => b.listen_count - a.listen_count)[0] || null;
    }

    const statsPayload = {
      totalMinutes,
      totalHours: (totalMinutes / 60).toFixed(1),
      fav: topRec
        ? {
            title: topRec.track_name || 'Vivarium',
            artist: topRec.artist_name || 'Ado',
            href: lastFmTrackUrl(topRec.artist_name, topRec.track_name),
            coverUrl: caaCoverUrl(topRec.caa_release_mbid || topRec.release_mbid || '')
          }
        : null,
      ts: Date.now()
    };

    applyMusicStats(statsPayload);
    writeCache(CACHE_KEYS.stats, statsPayload);

    if (statsPayload.fav && !statsPayload.fav.coverUrl) {
      const foundCover = await fetchTrackCover(statsPayload.fav.artist, statsPayload.fav.title);
      if (foundCover) {
        statsPayload.fav.coverUrl = foundCover;
        setImgWithFallback(favTrackCover, foundCover, 'assets/fav-fallback.png');
        writeCache(CACHE_KEYS.stats, statsPayload);
      }
    }
  } finally {
    isFetchingStats = false;
  }
}

// 1. Мгновенно поднимаем кэш до сети
const initialNp = readCache(CACHE_KEYS.nowPlaying);
if (initialNp) {
  applyNowPlaying(initialNp);
  lastTrackKey = initialNp.title || '';
}
applyMusicStats(readCache(CACHE_KEYS.stats));
renderFixedArtists();

// 2. Обновляем только то, у чего истёк TTL
fetchNowPlaying();
fetchMusicStats();

setInterval(() => fetchNowPlaying({ force: true }), LISTENBRAINZ_CONFIG.pollIntervalMs);
setInterval(() => fetchMusicStats({ force: true }), LISTENBRAINZ_CONFIG.statsPollIntervalMs);

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) fetchNowPlaying();
});

// =========================================================
// Bottom Navigation + Press Ripple
// =========================================================
const nav = document.getElementById('nav');
const navItems = Array.from(document.querySelectorAll('.nav-item'));
const panels = Array.from(document.querySelectorAll('.tab-panel'));

navItems.forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.target;
    navItems.forEach((item) => {
      const active = item === btn;
      item.classList.toggle('is-active', active);
      if (active) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    });

    panels.forEach((panel) => {
      const match = panel.dataset.tab === target;
      panel.hidden = !match;
      panel.classList.toggle('is-active', match);
    });
  });
});

function spawnNavRipple(item, event) {
  const host = item.querySelector('.nav-indicator');
  if (!host) return;
  const bounds = host.getBoundingClientRect();
  const size = Math.max(bounds.width, bounds.height) * 2;
  const wave = document.createElement('span');
  wave.className = 'nav-ripple';
  wave.setAttribute('aria-hidden', 'true');
  wave.style.width = wave.style.height = `${size}px`;
  const isPointer = event.type === 'pointerdown';
  wave.style.left = `${(isPointer ? event.clientX - bounds.left : bounds.width / 2) - size / 2}px`;
  wave.style.top = `${(isPointer ? event.clientY - bounds.top : bounds.height / 2) - size / 2}px`;
  wave.addEventListener('animationend', () => wave.remove(), { once: true });
  wave.addEventListener('animationcancel', () => wave.remove(), { once: true });
  host.append(wave);
}

nav.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  const item = event.target.closest('.nav-item');
  if (item && nav.contains(item)) spawnNavRipple(item, event);
});

nav.addEventListener('keydown', (event) => {
  if (event.repeat || (event.key !== 'Enter' && event.key !== ' ')) return;
  const item = event.target.closest('.nav-item');
  if (item && nav.contains(item)) spawnNavRipple(item, event);
});

// MD3 Ripple for Links
document.querySelectorAll('.link-btn').forEach((el) => {
  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const rect = el.getBoundingClientRect();
    const size = Math.max(rect.width, rect.height) * 1.4;
    const ripple = document.createElement('span');
    ripple.className = 'md3-ripple';
    ripple.style.width = ripple.style.height = `${size}px`;
    ripple.style.left = `${e.clientX - rect.left - size / 2}px`;
    ripple.style.top = `${e.clientY - rect.top - size / 2}px`;
    el.appendChild(ripple);
    ripple.addEventListener('animationend', () => ripple.remove(), { once: true });
  });
});

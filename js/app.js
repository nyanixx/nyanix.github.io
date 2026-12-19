const LISTENBRAINZ_CONFIG = {
  username: 'nyanix',
  pollIntervalMs: 5000,
  statsPollIntervalMs: 60000
};

const LASTFM_CONFIG = {
  username: 'nyanixx',
  apiKey: ''
};

const LB_API = 'https://api.listenbrainz.org/1';
const LFM_PLACEHOLDER = '2a96cbd8b46e442fc41c2b86b821562f';
const CACHE_KEYS = {
  nowPlaying: 'nyanix_lb_np_v4',
  stats: 'nyanix_lb_stats_v5',
  avatars: 'nyanix_artist_avatars_v1',
  artistMbids: 'nyanix_artist_mbids_v1',
  covers: 'nyanix_lfm_covers_v3'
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
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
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

async function fetchText(url, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) return '';
    return await res.text();
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

function isValidLfmImage(url) {
  return Boolean(url && typeof url === 'string' && !url.includes(LFM_PLACEHOLDER));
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

// =========================================================
// Cover Fetcher (Last.fm API -> MusicBrainz/CAA -> iTunes/Deezer со строгой проверкой)
// =========================================================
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

async function fetchLastFmCover(artist, track, { album = '', allowRecent = false } = {}) {
  const cleanArtist = (artist || '').trim();
  const cleanTrack = (track || '').trim();
  const cleanAlbum = (album || '').trim();
  if (!cleanArtist || !cleanTrack) return '';

  const cacheKey = `${cleanArtist.toLowerCase()}:::${cleanTrack.toLowerCase()}:::${cleanAlbum.toLowerCase()}`;
  const coverCache = readCache(CACHE_KEYS.covers) || {};
  if (isValidLfmImage(coverCache[cacheKey])) {
    return coverCache[cacheKey];
  }

  const saveAndReturn = (url) => {
    if (!isValidLfmImage(url)) return '';
    coverCache[cacheKey] = url;
    writeCache(CACHE_KEYS.covers, coverCache);
    return url;
  };

  // 1. Официальный Last.fm API (работает напрямую с CORS, если вставлен apiKey)
  if (LASTFM_CONFIG.apiKey) {
    const params = new URLSearchParams({
      method: 'track.getInfo',
      artist: cleanArtist,
      track: cleanTrack,
      api_key: LASTFM_CONFIG.apiKey,
      autocorrect: '1',
      format: 'json'
    });
    const data = await fetchJson(`https://ws.audioscrobbler.com/2.0/?${params.toString()}`, 6000);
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

  // 3. MusicBrainz + Cover Art Archive (официальный API с CORS, без ключа)
  const mbArtist = cleanQuery(cleanArtist);
  const mbTrack = cleanQuery(cleanTrack);
  const mbQuery = cleanAlbum && cleanAlbum !== 'ListenBrainz'
    ? `release:"${cleanQuery(cleanAlbum)}" AND artist:"${mbArtist}"`
    : `recording:"${mbTrack}" AND artist:"${mbArtist}"`;
  const mbEndpoint = cleanAlbum && cleanAlbum !== 'ListenBrainz' ? 'release' : 'recording';
  const mbData = await fetchJson(
    `https://musicbrainz.org/ws/2/${mbEndpoint}/?query=${encodeURIComponent(mbQuery)}&fmt=json&limit=3`,
    5000
  );
  const mbReleaseId = mbEndpoint === 'release'
    ? mbData?.releases?.[0]?.id
    : mbData?.recordings?.[0]?.releases?.[0]?.id;
  if (mbReleaseId) {
    const caa = caaCoverUrl(mbReleaseId);
    // Проверяем, что обложка реально существует в CAA
    try {
      const check = await fetch(caa, { method: 'HEAD' });
      if (check.ok) return saveAndReturn(caa);
    } catch {
      // идём дальше
    }
  }

  // 4. iTunes JSONP со строгой проверкой совпадения (чтобы не подставляло левые обложки)
  const q = encodeURIComponent(`${mbArtist} ${mbTrack}`.trim());
  const it = await fetchJsonp(`https://itunes.apple.com/search?term=${q}&entity=song&limit=5`);
  const itMatch = (it?.results || []).find(
    (r) => tokensMatch(r.artistName, cleanArtist) || tokensMatch(r.trackName, cleanTrack)
  );
  if (itMatch?.artworkUrl100) {
    return saveAndReturn(itMatch.artworkUrl100.replace('100x100', '300x300'));
  }

  // 5. Deezer JSONP со строгой проверкой совпадения
  const dz = await fetchJsonp(`https://api.deezer.com/search/track?q=${q}&limit=5&output=jsonp`);
  const dzMatch = (dz?.data || []).find(
    (r) => tokensMatch(r.artist?.name, cleanArtist) || tokensMatch(r.title, cleanTrack)
  );
  const dzCover = dzMatch?.album?.cover_medium || dzMatch?.album?.cover_big || dzMatch?.album?.cover;
  if (dzCover) return saveAndReturn(dzCover);

  return '';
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
// Now Playing (живое обновление без перезагрузки страницы)
// =========================================================
function applyNowPlaying(data) {
  if (!data) return;
  if (data.title) npTitle.textContent = data.title;
  if (data.sub) npSub.textContent = data.sub;
  if (data.status) npStatus.textContent = data.status;
  if (npCoverLink && data.href) npCoverLink.href = data.href;
  setImgWithFallback(npCover, data.coverUrl, 'assets/cover.png');
}

async function fetchNowPlaying() {
  if (isFetchingNowPlaying) return;
  isFetchingNowPlaying = true;

  try {
    const user = encodeURIComponent(LISTENBRAINZ_CONFIG.username);
    const [npData, recentData] = await Promise.all([
      fetchJson(`${LB_API}/user/${user}/playing-now`),
      fetchJson(`${LB_API}/user/${user}/listens?count=1`)
    ]);

    let listen = null;
    let isPlaying = false;

    if (npData?.payload?.playing_now && npData.payload.listens?.length) {
      listen = npData.payload.listens[0];
      isPlaying = true;
    } else if (recentData?.payload?.listens?.length) {
      listen = recentData.payload.listens[0];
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
    const trackKey = `${artist}:::${track}:::${statusText}`;

    const cachedNp = readCache(CACHE_KEYS.nowPlaying);
    const sameTrackAsCache = cachedNp && cachedNp.title === `${artist} — ${track}`;
    const initialCover = sameTrackAsCache && cachedNp.coverUrl
      ? cachedNp.coverUrl
      : (caaCoverUrl(releaseMbid) || extractYoutubeThumb(add) || 'assets/cover.png');

    const payload = {
      title: artist && track ? `${artist} — ${track}` : npTitle.textContent,
      sub: release || 'ListenBrainz',
      status: statusText,
      href: recordingMbid
        ? `https://listenbrainz.org/track/${encodeURIComponent(recordingMbid)}/`
        : `https://listenbrainz.org/user/${user}/`,
      coverUrl: initialCover
    };

    applyNowPlaying(payload);
    writeCache(CACHE_KEYS.nowPlaying, payload);

    // Если трек сменился или обложка ещё не с Last.fm — подтягиваем с Last.fm
    if (trackKey !== lastTrackKey || !payload.coverUrl.includes('lastfm.freetls.fastly.net')) {
      lastTrackKey = trackKey;
      const lfmCover = await fetchLastFmCover(artist, track, { album: release, allowRecent: true });
      if (lfmCover && lastTrackKey === trackKey) {
        payload.coverUrl = lfmCover;
        setImgWithFallback(npCover, lfmCover, 'assets/cover.png');
        writeCache(CACHE_KEYS.nowPlaying, payload);
      }
    }
  } finally {
    isFetchingNowPlaying = false;
  }
}

// =========================================================
// Fixed Artists (мгновенный рендер + кэш аватарок)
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

    const initialAvatar = artist.avatar || cachedAvatars[artist.name] || 'assets/artist-fallback.png';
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

    if (!artist.avatar) {
      fetchArtistAvatar(artist.name).then((url) => {
        if (url) {
          setImgWithFallback(imgEl, url, 'assets/artist-fallback.png');
          cachedAvatars[artist.name] = url;
          writeCache(CACHE_KEYS.avatars, cachedAvatars);
        }
      });
    }
  });

  topArtistsGrid.innerHTML = '';
  topArtistsGrid.appendChild(frag);
}

// =========================================================
// Music Tab Stats (ListenBrainz + обложка Favorite Track с Last.fm)
// =========================================================
function applyMusicStats(stats) {
  if (!stats) return;
  if (stats.totalMinutes > 0) {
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

async function fetchMusicStats() {
  const user = encodeURIComponent(LISTENBRAINZ_CONFIG.username);

  const [actWeek, favAll, recentData] = await Promise.all([
    fetchJson(`${LB_API}/stats/user/${user}/listening-activity?range=week`),
    fetchJson(`${LB_API}/stats/user/${user}/recordings?count=1&range=all_time`),
    fetchJson(`${LB_API}/user/${user}/listens?count=100`)
  ]);

  const sumBuckets = (d) =>
    (d?.payload?.listening_activity || []).reduce((acc, b) => acc + (Number(b.listen_count) || 0), 0);

  const listens = recentData?.payload?.listens || [];
  let totalMinutes = 0;

  const weekListensFromStats = sumBuckets(actWeek);
  if (weekListensFromStats > 0) {
    totalMinutes = Math.round(weekListensFromStats * 3.5);
  } else if (listens.length) {
    const weekAgoSec = Math.floor(Date.now() / 1000) - 7 * 86400;
    let totalSec = 0;
    for (const item of listens) {
      if ((item.listened_at || 0) >= weekAgoSec) {
        const durMs = item?.track_metadata?.additional_info?.duration_ms;
        const durSec = item?.track_metadata?.additional_info?.duration;
        totalSec += durMs ? durMs / 1000 : (durSec || 210);
      }
    }
    totalMinutes = Math.round(totalSec / 60);
  }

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
          href: topRec.recording_mbid
            ? `https://listenbrainz.org/track/${encodeURIComponent(topRec.recording_mbid)}/`
            : `https://listenbrainz.org/user/${user}/`,
          coverUrl: caaCoverUrl(topRec.caa_release_mbid || topRec.release_mbid || '')
        }
      : null
  };

  applyMusicStats(statsPayload);
  writeCache(CACHE_KEYS.stats, statsPayload);

  if (statsPayload.fav) {
    const lfmCover = await fetchLastFmCover(statsPayload.fav.artist, statsPayload.fav.title);
    if (lfmCover) {
      statsPayload.fav.coverUrl = lfmCover;
      setImgWithFallback(favTrackCover, lfmCover, 'assets/fav-fallback.png');
      writeCache(CACHE_KEYS.stats, statsPayload);
    }
  }
}

// Мгновенно поднимаем кэш до ответа сети
applyNowPlaying(readCache(CACHE_KEYS.nowPlaying));
applyMusicStats(readCache(CACHE_KEYS.stats));
renderFixedArtists();

// Живое обновление без перезагрузки страницы
fetchNowPlaying();
fetchMusicStats();
setInterval(fetchNowPlaying, LISTENBRAINZ_CONFIG.pollIntervalMs);
setInterval(fetchMusicStats, LISTENBRAINZ_CONFIG.statsPollIntervalMs);

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) fetchNowPlaying();
});
window.addEventListener('focus', () => {
  fetchNowPlaying();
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

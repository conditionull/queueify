const fs = require("fs");
const path = require("path");
const { Vibrant } = require("node-vibrant/node");
const { loadToken, saveToken } = require('./spotify-token-store');
const { getCanvas } = require("./canvas");

const MAX_CACHE_SIZE = 100;
const paletteCache = new Map();
const fallbackCache = new Map();

const currentTrackCache = {
  expiresAt: 0,
  value: null,
  pending: null
};

const SPOTIFY_PATTERN = /https:\/\/open\.spotify\.com\/(?:intl-[^/]+\/)?track\/[a-zA-Z0-9]{22}(?:\?si=[a-zA-Z0-9]+)?/;

function formatTrack(track) {
  const id = track.id || `local-${track.name}-${track.duration_ms}`;

  return {
    id,
    // Every id this song goes by - see core/sameTrack.js. Asked for with
    // market=from_token, Spotify plays a copy available in the streamer's
    // country and names the one that was asked for in linked_from.
    ids: [...new Set([id, track.linked_from?.id].filter(Boolean))],
    name: track.name,
    artists: track.artists?.map(artist => artist.name).join(', ') || 'Local Track',
    durationMs: track.duration_ms,

    cover: track.album?.images?.[0]?.url || null,
    // Spotify lists the sizes largest first. The smallest is what a chip in
    // the widget's Up next row needs, at a fraction of the download.
    thumb: track.album?.images?.at(-1)?.url || null,
    isLocal: !track.id
  };
}

const FALLBACK_VIDEO_DIR = path.join(__dirname, "assets", "fallback_videos");

const FALLBACK_VIDEOS = fs.existsSync(FALLBACK_VIDEO_DIR)
  ? fs.readdirSync(FALLBACK_VIDEO_DIR)
    .filter(file => file.endsWith(".mp4"))
    .map(file => `/assets/fallback_videos/${file}`)
  : [];

function getRandomFallbackVideo() {
  if (!FALLBACK_VIDEOS.length) {
    return null;
  }

  return FALLBACK_VIDEOS[
    Math.floor(Math.random() * FALLBACK_VIDEOS.length)
  ];
}

function trimCache(cache, maxSize) {
  while (cache.size > maxSize) {
    const oldestKey = cache.keys().next().value;
    cache.delete(oldestKey);
  }
}

async function getMedia(track) {
  const canvas = await getCanvas(track.id);

  if (canvas?.includes("canvaz.scdn.co") && canvas.endsWith(".mp4")) {
    return {
      type: "video",
      url: canvas
    };
  }

  if (track.cover) {
    return {
      type: "image",
      url: track.cover
    };
  }

  const fallbackKey = `${track.name}-${track.artists}-${track.durationMs}`;

  if (!fallbackCache.has(fallbackKey)) {
    fallbackCache.set(
      fallbackKey,
      getRandomFallbackVideo()
    );
    trimCache(fallbackCache, MAX_CACHE_SIZE);
  }

  return {
    type: "video",
    url: fallbackCache.get(fallbackKey)
  };
}

async function getPalette(trackId, imageUrl) {
  if (!imageUrl) return null;

  if (paletteCache.has(trackId)) {
    return paletteCache.get(trackId);
  }

  try {

    const palette = await Vibrant
      .from(imageUrl)
      .getPalette();

    const colors = {
      vibrant: palette.Vibrant?.hex,
      darkVibrant: palette.DarkVibrant?.hex,
      lightVibrant: palette.LightVibrant?.hex,

      muted: palette.Muted?.hex,
      darkMuted: palette.DarkMuted?.hex,
      lightMuted: palette.LightMuted?.hex
    };

    paletteCache.set(trackId, colors);
    trimCache(paletteCache, MAX_CACHE_SIZE);

    return colors;

  } catch (err) {
    console.error("Palette extraction failed:", err);
    return null;
  }
}

function getTrackId(url) {
  const match = url?.match(SPOTIFY_PATTERN);
  if (!match) return null;
  return match[0].split('/track/')[1].split('?')[0];
}

const MAX_FETCH_RETRIES = 2;
const FETCH_RETRY_DELAY_MS = 200;
const MAX_RATE_LIMIT_RETRIES = 3;

class SpotifyApiError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'SpotifyApiError';
    this.status = status;
  }
}

async function getApiError(response) {
  try {
    const data = await response.json();
    return data?.error?.message || data?.message || `Spotify API request failed with status ${response.status}`;
  } catch {
    return `Spotify API request failed with status ${response.status}`;
  }
}

function getRetryDelay(response, attempt) {
  const retryAfter = Number(response.headers?.get?.('Retry-After'));
  if (Number.isFinite(retryAfter) && retryAfter >= 0) {
    return retryAfter * 1000;
  }

  return FETCH_RETRY_DELAY_MS * 2 ** (attempt - 1);
}

async function fetchWithRateLimitRetry(url, options, attempt = 1) {
  const response = await fetch(url, options);

  if (response.status === 429 && attempt <= MAX_RATE_LIMIT_RETRIES) {
    const delay = getRetryDelay(response, attempt);
    console.warn(`Spotify rate limit reached, retrying in ${delay}ms (${attempt}/${MAX_RATE_LIMIT_RETRIES})...`);
    await new Promise(resolve => setTimeout(resolve, delay));
    return fetchWithRateLimitRetry(url, options, attempt + 1);
  }

  return response;
}

function shouldRetryFetchError(err) {
  if (!err) return false;
  const code = err.code || err?.cause?.code;
  return typeof code === 'string' && code.startsWith('UND_ERR');
}

async function fetchWithToken(url, options = {}, retry = true, attempt = 1) {
  let token = await getValidToken();

  try {
    const response = await fetch(url, {
      ...options,
      headers: {
        ...(options.headers || {}),
        Authorization: `Bearer ${token}`
      }
    });

    if (response.status === 401 && retry) {
      token = await refreshAccessToken(token);
      return fetchWithToken(url, options, false, attempt);
    }

    if (response.status === 429 && attempt <= MAX_RATE_LIMIT_RETRIES) {
      const delay = getRetryDelay(response, attempt);
      console.warn(`Spotify rate limit reached, retrying in ${delay}ms (${attempt}/${MAX_RATE_LIMIT_RETRIES})...`);
      await new Promise(resolve => setTimeout(resolve, delay));
      return fetchWithToken(url, options, retry, attempt + 1);
    }

    if (!response.ok) {
      throw new SpotifyApiError(response.status, await getApiError(response));
    }

    return response;
  } catch (err) {
    if (attempt <= MAX_FETCH_RETRIES && shouldRetryFetchError(err)) {
      console.warn(`Spotify fetch error, retrying (${attempt}/${MAX_FETCH_RETRIES})...`, err.code || err.message);
      await new Promise(resolve => setTimeout(resolve, FETCH_RETRY_DELAY_MS));
      return fetchWithToken(url, options, retry, attempt + 1);
    }

    throw err;
  }
}

let refreshPromise = null;

async function refreshAccessToken(expectedToken = null) {
  const currentTokenData = loadToken();

  // Someone else's concurrent refresh already replaced the token we were
  // trying to refresh away from - use it instead of firing another grant.
  if (expectedToken && currentTokenData.access_token !== expectedToken) {
    return currentTokenData.access_token;
  }

  if (!currentTokenData.refresh_token) {
    throw new Error('Missing Spotify refresh token. Run `node auth.js` first.');
  }

  if (!process.env.SPOTIFY_CLIENT_ID || !process.env.SPOTIFY_CLIENT_SECRET) {
    throw new Error('Missing SPOTIFY_CLIENT_ID or SPOTIFY_CLIENT_SECRET in .env');
  }

  if (!refreshPromise) {
    refreshPromise = (async () => {
      const response = await fetchWithRateLimitRetry('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Authorization': 'Basic ' + Buffer.from(
            process.env.SPOTIFY_CLIENT_ID + ':' + process.env.SPOTIFY_CLIENT_SECRET
          ).toString('base64')
        },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: currentTokenData.refresh_token
        })
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        if (response.status === 400 && data.error === 'invalid_grant') {
          throw new Error('Spotify refresh token expired or was revoked. Run `node auth.js` to authorize again.');
        }

        throw new Error(data.error_description || data.error || `Spotify token refresh failed with status ${response.status}`);
      }

      if (!data.access_token || !data.expires_in) {
        throw new Error(`Spotify token refresh response was incomplete: ${JSON.stringify(data)}`);
      }

      const updatedTokenData = {
        ...currentTokenData,
        access_token: data.access_token,
        expires_at: Date.now() + data.expires_in * 1000,
        ...(data.refresh_token ? { refresh_token: data.refresh_token } : {})
      };

      saveToken(updatedTokenData);
      console.log('Spotify token refreshed.');
      return updatedTokenData.access_token;
    })().finally(() => {
      refreshPromise = null;
    });
  }

  return refreshPromise;
}

async function getValidToken() {
  const currentTokenData = loadToken();

  if (currentTokenData.access_token && Date.now() < currentTokenData.expires_at - 60000) {
    return currentTokenData.access_token;
  }

  return await refreshAccessToken();
}

async function addToQueue(url, maxSongLengthSeconds, allowExplicit = true, trackData = null) {
  return addTrackToQueue(url, maxSongLengthSeconds, allowExplicit, trackData);
}

async function skipToNext() {
  try {
    await fetchWithToken('https://api.spotify.com/v1/me/player/next', {
      method: 'POST'
    });
    return true;
  } catch (err) {
    console.error('Spotify skip failed:', err.message, err.status ? `(HTTP ${err.status})` : '');
    return false;
  }
}

async function getTrack(url) {
  try {
    if (!url) return 'noinput';

    const trackId = getTrackId(url);
    if (!trackId) return 'invalid';

    // from_token: the copy that will actually play here, with the id that was
    // asked for in linked_from, so the request can be recognized whichever id
    // Spotify reports once it starts.
    const trackRes = await fetchWithToken(`https://api.spotify.com/v1/tracks/${trackId}?market=from_token`);

    if (!trackRes.ok) return null;

    return await trackRes.json();
  } catch (err) {
    console.error('Spotify track lookup failed:', err.message, err.status ? `(HTTP ${err.status})` : '');
    return null;
  }
}

async function addTrackToQueue(url, maxSongLengthSeconds, allowExplicit = true, trackData = null) {
  try {
    if (!url) return 'noinput';

    const trackId = getTrackId(url);
    if (!trackId) return 'invalid';

    const uri = `spotify:track:${trackId}`;
    trackData ??= await getTrack(url);
    if (!trackData) return 'failed';

    if (trackData.explicit && !allowExplicit) return 'explicit';
    if (trackData.duration_ms > maxSongLengthSeconds * 1000) return 'toolong';

    const queueRes = await fetchWithToken(`https://api.spotify.com/v1/me/player/queue?uri=${encodeURIComponent(uri)}`, {
      method: 'POST'
    });

    if (!queueRes.ok) return 'failed';

    return {
      status: 'ok',
      track: formatTrack(trackData)
    };
  } catch (err) {
    console.error('Spotify queue failed:', err.message, err.status ? `(HTTP ${err.status})` : '');
    return { status: 'failed', message: err.message };
  }
}

/**
 * What is playing, or `{ isPlaying: false }` when nothing is, or false when
 * Spotify could not be asked.
 *
 * Answers are shared for two seconds, because the widget asks constantly.
 * `fresh` skips that: the queue bookkeeping in services/syncQueue.js reads
 * this next to the queue, and a two-second-old answer next to a new queue is
 * what used to hand a request's credit to nobody at the moment a song changed.
 * `quiet` keeps a failure out of the console, for the background watcher that
 * would otherwise repeat it every few seconds.
 */
async function getCurrentTrack({ fresh = false, quiet = false } = {}) {
  if (!fresh) {
    const now = Date.now();
    if (currentTrackCache.expiresAt > now && currentTrackCache.value) {
      return currentTrackCache.value;
    }

    if (currentTrackCache.pending) {
      return currentTrackCache.pending;
    }
  }

  const lookup = fetchCurrentTrack(quiet);
  if (!fresh) {
    currentTrackCache.pending = lookup.finally(() => {
      currentTrackCache.pending = null;
    });
    return currentTrackCache.pending;
  }

  return lookup;
}

async function fetchCurrentTrack(quiet) {
  try {
    // from_token adds linked_from to a relinked track - see formatTrack.
    const response = await fetchWithToken(
      "https://api.spotify.com/v1/me/player?market=from_token"
    );

    if (response.status === 204) {
      return {
        isPlaying: false
      };
    }

    if (!response.ok) {
      throw new SpotifyApiError(response.status, await getApiError(response));
    }

    const data = await response.json();
    // When the playhead was read - taken now, before the cover art and its
    // colors are fetched, which can take a moment the first time a song is
    // seen. core/state.js times how far a song can have got by this.
    const fetchedAt = Date.now();

    if (!data.item || data.currently_playing_type !== "track") {
      return {
        isPlaying: false
      };
    }

    const track = formatTrack(data.item);
    const media = await getMedia(track);

    const result = {
      ...track,
      media,
      progressMs: data.progress_ms,
      durationMs: data.item.duration_ms,
      isPlaying: data.is_playing,
      fetchedAt,
      palette: await getPalette(track.id, track.cover),
      context: data.context ? { type: data.context.type ?? null, uri: data.context.uri ?? null } : null,
      shuffle: typeof data.shuffle_state === 'boolean' ? data.shuffle_state : null
    };

    currentTrackCache.value = result;
    currentTrackCache.expiresAt = Date.now() + 2000;
    return result;
  } catch (err) {
    if (!quiet) {
      console.error("Spotify active lookup failed:", err.message, err.status ? `(HTTP ${err.status})` : '');
    }
    return false;
  }
}

async function getUserQueue() {
  try {
    const response = await fetchWithToken('https://api.spotify.com/v1/me/player/queue');

    if (!response.ok) {
      throw new SpotifyApiError(response.status, await getApiError(response));
    }

    const data = await response.json();
    return {
      currentlyPlaying: data.currently_playing?.type === 'track' ? formatTrack(data.currently_playing) : null,
      queue: (data.queue || [])
        .filter(item => item.type === 'track')
        .map(formatTrack)
    };
  } catch (err) {
    console.error('Spotify queue lookup failed:', err.message, err.status ? `(HTTP ${err.status})` : '');
    return false;
  }
}

// Albums asked for by the stats page and the recaps. Cover links are only
// good for a while, so they are kept in memory and never written down.
const albumCache = new Map();
const ALBUM_CACHE_MS = 6 * 60 * 60 * 1000;
const ALBUM_CACHE_MAX = 2000;

/**
 * Cover, label and year for up to any number of album ids, 20 to a call as
 * Spotify allows. An album Spotify cannot find is left out of the answer.
 */
async function getAlbums(ids) {
  const now = Date.now();
  const wanted = [...new Set((ids || []).filter(id => typeof id === 'string' && /^[A-Za-z0-9]{10,40}$/.test(id)))];
  const missing = wanted.filter(id => !(albumCache.get(id)?.until > now));

  for (let start = 0; start < missing.length; start += 20) {
    const batch = missing.slice(start, start + 20);
    const response = await fetchWithToken(`https://api.spotify.com/v1/albums?ids=${batch.join(',')}&market=from_token`);
    const data = await response.json();
    for (const album of data.albums || []) {
      if (!album?.id) continue;
      albumCache.set(album.id, {
        until: now + ALBUM_CACHE_MS,
        value: {
          id: album.id,
          name: album.name,
          artists: (album.artists || []).map(artist => artist.name).join(', '),
          cover: album.images?.[0]?.url || null,
          thumb: album.images?.at(-1)?.url || album.images?.[0]?.url || null,
          label: album.label || null,
          year: Number(String(album.release_date || '').slice(0, 4)) || null
        }
      });
    }
  }
  trimCache(albumCache, ALBUM_CACHE_MAX);

  const out = {};
  for (const id of wanted) {
    const entry = albumCache.get(id);
    if (entry) out[id] = entry.value;
  }
  return out;
}

/**
 * Raw Spotify tracks by id, 100 to a call. Unknown ids come back as null.
 * Not cached here: services/catalog.js keeps the short-lived copy.
 */
async function getTracks(ids) {
  const wanted = [...new Set((ids || []).filter(id => typeof id === 'string' && /^[A-Za-z0-9]{10,40}$/.test(id)))];
  const out = {};
  for (let start = 0; start < wanted.length; start += 100) {
    const batch = wanted.slice(start, start + 100);
    const response = await fetchWithToken(`https://api.spotify.com/v1/tracks?ids=${batch.join(',')}&market=from_token`);
    if (!response.ok) throw new Error(`Spotify answered ${response.status}`);
    const data = await response.json();
    batch.forEach((id, i) => { out[id] = data.tracks?.[i] || null; });
  }
  return out;
}

module.exports = { addToQueue, skipToNext, getCurrentTrack, getUserQueue, getTrackId, getTrack, getAlbums, getTracks };

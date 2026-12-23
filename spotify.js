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

/*
 * Spotify answers 429 for two different things, told apart by the body
 * (https://developer.spotify.com/documentation/web-api/concepts/rate-limits):
 *
 * - A rate limit, with no `reason`: too many requests in a short time. "Read
 *   the Retry-After header and wait the specified number of seconds before
 *   retrying the request. Limit the number of retries to a small number, such
 *   as three to five attempts." Its own example waits 1 second when there is
 *   no Retry-After. The limit is on the app, so the wait is shared: once
 *   Spotify says to wait, every request waits, rather than each one being
 *   refused in turn and digging the hole deeper.
 *
 * - A quota, with "reason": "QUOTA_EXCEEDED": too many requests in total.
 *   "Stop sending requests to the affected endpoints and don't retry
 *   automatically. Wait until the time specified in the Retry-After header has
 *   passed, which can be much longer than for a rate limit." Which endpoints
 *   share a quota is "not published", so only the endpoint that was refused is
 *   left alone. That matters: batch lookups count "one unit of quota per item",
 *   so the year's recap covers can use a quota up, and that must not stop the
 *   songs viewers ask for. An endpoint that shares it is refused in its turn.
 *
 * Neither wait is sat through past MAX_RATE_LIMIT_WAIT_MS: the request fails
 * now, so a viewer hears Spotify is busy and a redeem is refunded, instead of
 * hanging for as long as Spotify said. The docs state no longest wait.
 */
const MAX_RATE_LIMIT_WAIT_MS = 30 * 1000;
const DEFAULT_RATE_LIMIT_WAIT_MS = 1000;
let rateLimitedUntil = 0;
// "GET /v1/albums" -> when Spotify said its quota is back.
const quotaBackAt = new Map();

// The endpoints a song request goes through, for `refusing`.
const ENDPOINTS = {
  queue: 'GET /v1/me/player/queue',
  player: 'GET /v1/me/player',
  track: 'GET /v1/tracks/:id',
  addToQueue: 'POST /v1/me/player/queue'
};

/** Retry-After in milliseconds, or null when it is missing or not a number. */
function retryAfterMs(response) {
  const seconds = Number(response.headers?.get?.('Retry-After') || NaN);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null;
}

/** "GET /v1/tracks/:id" for any track: the endpoint, whatever was asked of it. */
function endpointOf(url, options = {}) {
  let pathname;
  try {
    pathname = new URL(url).pathname;
  } catch {
    pathname = String(url).split('?')[0];
  }
  const path = pathname.split('/').map(part => (/^[0-9A-Za-z]{22}$/.test(part) ? ':id' : part)).join('/');
  return `${String(options.method || 'GET').toUpperCase()} ${path}`;
}

/** How long Spotify asked to be left alone for, from now. 0 when it hasn't. */
function rateLimitedFor() {
  return Math.max(0, rateLimitedUntil - Date.now());
}

function quotaBlockedFor(endpoint) {
  return Math.max(0, (quotaBackAt.get(endpoint) || 0) - Date.now());
}

/**
 * Whether Spotify is refusing these steps for longer than Queueify waits:
 * a long rate limit, or a quota used up on any of them. `steps` are keys of
 * ENDPOINTS. A failure then is Spotify being busy, not the song or the queue.
 */
function refusing(...steps) {
  if (rateLimitedFor() > MAX_RATE_LIMIT_WAIT_MS) return true;
  return steps.some(step => quotaBlockedFor(ENDPOINTS[step] || step) > 0);
}

/** For tests. */
function resetRateLimit() {
  rateLimitedUntil = 0;
  quotaBackAt.clear();
}

function rateLimitError(waitMs) {
  return new SpotifyApiError(429, `Spotify asked Queueify to wait ${Math.ceil(waitMs / 1000)} seconds before asking again`);
}

async function waitForRateLimit() {
  const wait = rateLimitedFor();
  if (!wait) return;
  if (wait > MAX_RATE_LIMIT_WAIT_MS) throw rateLimitError(wait);
  await new Promise(resolve => setTimeout(resolve, wait));
}

async function fetchWithRateLimitRetry(url, options, attempt = 1) {
  const response = await fetch(url, options);

  if (response.status === 429 && attempt <= MAX_RATE_LIMIT_RETRIES) {
    // Only Spotify's login endpoint comes through here, which does not say
    // whether it is a quota. Waited out like a rate limit, within the cap.
    const delay = retryAfterMs(response) ?? DEFAULT_RATE_LIMIT_WAIT_MS;
    // Handed back as the refusal it is rather than waited out. See above.
    if (delay > MAX_RATE_LIMIT_WAIT_MS) {
      console.warn(`Spotify rate limit reached, and it asked for ${Math.ceil(delay / 1000)} s. Not waiting that long.`);
      return response;
    }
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

/**
 * Whether Spotify may have done what it was asked, though the answer never
 * came: the connection broke after it was made, not before.
 */
function answerLost(err) {
  const code = err?.code || err?.cause?.code;
  return code === 'ECONNRESET' || (shouldRetryFetchError(err) && code !== 'UND_ERR_CONNECT_TIMEOUT');
}

async function fetchWithToken(url, options = {}, retry = true, attempt = 1) {
  await waitForRateLimit();
  const endpoint = endpointOf(url, options);
  const quotaWait = quotaBlockedFor(endpoint);
  if (quotaWait) {
    throw new SpotifyApiError(429, `Spotify's quota for ${endpoint} is used up for another ${Math.ceil(quotaWait / 1000)} seconds`);
  }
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

    if (response.status === 429) {
      const body = await response.clone().json().catch(() => ({}));
      if (body?.error?.reason === 'QUOTA_EXCEEDED') {
        const wait = retryAfterMs(response);
        if (wait !== null) quotaBackAt.set(endpoint, Date.now() + wait);
        console.warn(`Spotify's quota for ${endpoint} is used up${wait !== null ? ` for ${Math.ceil(wait / 1000)} s` : ''}. Not asking again until then.`);
        throw new SpotifyApiError(429, `Spotify's quota for ${endpoint} is used up`);
      }

      const delay = retryAfterMs(response) ?? DEFAULT_RATE_LIMIT_WAIT_MS;
      rateLimitedUntil = Math.max(rateLimitedUntil, Date.now() + delay);
      if (delay > MAX_RATE_LIMIT_WAIT_MS) {
        console.warn(`Spotify rate limit reached, and it asked for ${Math.ceil(delay / 1000)} s. Requests fail until then.`);
        throw rateLimitError(delay);
      }
      if (attempt <= MAX_RATE_LIMIT_RETRIES) {
        console.warn(`Spotify rate limit reached, retrying in ${delay}ms (${attempt}/${MAX_RATE_LIMIT_RETRIES})...`);
        // The wait itself happens at the top of the retry, shared with
        // every other request that comes along meanwhile.
        return fetchWithToken(url, options, retry, attempt + 1);
      }
    }

    if (!response.ok) {
      throw new SpotifyApiError(response.status, await getApiError(response));
    }

    return response;
  } catch (err) {
    // Reading again is harmless. Adding a song again could play it twice.
    const safe = !options.method || options.method === 'GET' || !answerLost(err);
    if (safe && attempt <= MAX_FETCH_RETRIES && shouldRetryFetchError(err)) {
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

    const track = await trackRes.json();
    // Spotify took linked_from away in February 2026, but still answers with
    // the copy that plays here. The id asked for is known, so it is put back:
    // without it a request that was swapped could lose its viewer's name.
    // https://developer.spotify.com/documentation/web-api/references/changes/february-2026
    if (track?.id && track.id !== trackId && !track.linked_from) track.linked_from = { id: trackId };
    return track;
  } catch (err) {
    console.error('Spotify track lookup failed:', err.message, err.status ? `(HTTP ${err.status})` : '');
    return null;
  }
}

/** "explicit" or "toolong" when the streamer's settings turn a song away, or null. */
function refusedBySettings(track, maxSongLengthSeconds, allowExplicit = true) {
  if (track.explicit && !allowExplicit) return 'explicit';
  if (track.duration_ms > maxSongLengthSeconds * 1000) return 'toolong';
  return null;
}

async function addTrackToQueue(url, maxSongLengthSeconds, allowExplicit = true, trackData = null) {
  try {
    if (!url) return 'noinput';

    const trackId = getTrackId(url);
    if (!trackId) return 'invalid';

    const uri = `spotify:track:${trackId}`;
    trackData ??= await getTrack(url);
    if (!trackData) return 'failed';

    const refused = refusedBySettings(trackData, maxSongLengthSeconds, allowExplicit);
    if (refused) return refused;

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
    // No answer, or Spotify breaking halfway, leaves it open whether the song
    // went in. Any other refusal is a plain no.
    return { status: 'failed', message: err.message, unsure: err.status >= 500 || answerLost(err), answerLost: answerLost(err) };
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
      // For the request log, which keeps every song's details: this read has
      // them already, and asking for them later costs quota for each song.
      details: require('./services/history').trackDetails(data.item),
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
    // A year's recap covers can be thousands of albums. Song requests share
    // the rate limit, so a long list is asked for with a breath in between.
    if (start) await new Promise(resolve => setTimeout(resolve, 250));
    const batch = missing.slice(start, start + 20);
    let data;
    try {
      const response = await fetchWithToken(`https://api.spotify.com/v1/albums?ids=${batch.join(',')}&market=from_token`);
      data = await response.json();
    } catch (err) {
      // The covers that did come back are still worth showing.
      if (!start) throw err;
      console.warn('Could not get every album cover from Spotify:', err.message);
      break;
    }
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

  // Before the trim: a big channel's recap links ask for more than the cache
  // keeps, and trimming first lost the covers of everything past it.
  const out = {};
  for (const id of wanted) {
    const entry = albumCache.get(id);
    if (entry) out[id] = entry.value;
  }
  trimCache(albumCache, ALBUM_CACHE_MAX);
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

module.exports = { addToQueue, refusedBySettings, formatTrack, skipToNext, getCurrentTrack, getUserQueue, getTrackId, getTrack, getAlbums, getTracks, rateLimitedFor, refusing, resetRateLimit, MAX_RATE_LIMIT_WAIT_MS };

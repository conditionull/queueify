/**
 * Spotify's details for songs the request log has only an id for: a song
 * heard without its album details, or a line written by a version that kept
 * ids only. Looked up when the stats or a recap are shown, kept in memory for
 * a day, never written to disk. A line that already has its details is left
 * as it is, so the stats need no Spotify for those.
 *
 * A song Spotify can't be asked about right now - no connection, or it's gone
 * from Spotify - shows as "Unknown song".
 */

const KEEP_MS = 24 * 60 * 60 * 1000;
const cache = new Map();
let fetchTracks = ids => require('../spotify').getTracks(ids);

function fresh(id, now) {
    const entry = cache.get(id);
    return entry && now - entry.at < KEEP_MS ? entry : null;
}

/** Ids not known, or known for too long. */
function missing(ids, now = Date.now()) {
    return [...new Set(ids)].filter(id => id && !fresh(id, now));
}

/**
 * Looks up whatever isn't known yet. Returns how many came back, so the
 * caller knows whether anything it built from the old details is stale.
 */
async function lookup(ids, now = Date.now()) {
    for (const [id, entry] of cache) if (now - entry.at >= KEEP_MS) cache.delete(id);
    const wanted = missing(ids, now);
    if (!wanted.length) return 0;
    const { trackDetails } = require('./history');
    const found = await fetchTracks(wanted);
    for (const id of wanted) cache.set(id, { at: now, details: trackDetails(found?.[id]) || null });
    return wanted.length;
}

const UNKNOWN = { name: 'Unknown song', artists: [] };

/**
 * Puts the looked-up details on each event's song, in place. An event's own
 * id and Queueify's facts are never changed.
 */
function hydrate(events, now = Date.now()) {
    for (const event of events) {
        const track = event?.track;
        if (!track?.id) continue;
        if (track.name && track.artists?.length && 'releaseDate' in track) continue;
        const details = fresh(track.id, now)?.details;
        event.track = details ? { ...track, ...details, id: track.id } : { ...UNKNOWN, ...track };
    }
    return events;
}

/** The song ids in a list of events that came without their details. */
function idsIn(events) {
    const ids = new Set();
    for (const event of events) {
        const track = event?.track;
        if (track?.id && !(track.name && track.artists?.length && 'releaseDate' in track)) ids.add(track.id);
    }
    return [...ids];
}

/** For tests: where songs are looked up, and a clean slate. */
function setFetcher(fn) {
    fetchTracks = fn;
    cache.clear();
}

module.exports = { lookup, hydrate, missing, idsIn, setFetcher, KEEP_MS };

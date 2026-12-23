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

// The most Spotify takes in one ask, and a breath between two: the rate limit
// is shared with the songs viewers request, and a long log needs many asks.
const BATCH = 100;
const PAUSE_MS = 250;
let running = Promise.resolve();

/**
 * Looks up whatever isn't known yet. Returns how many came back, so the
 * caller knows whether anything it built from the old details is stale.
 *
 * One lookup at a time: a page opened twice asks once. What came back is kept
 * even when Spotify stops answering partway, so the next try carries on from
 * there. `signal.aborted` stops it between two asks.
 */
function lookup(ids, now = Date.now(), { signal = null } = {}) {
    const run = running.then(() => lookupNow(ids, now, signal));
    running = run.catch(() => {});
    return run;
}

async function lookupNow(ids, now, signal) {
    for (const [id, entry] of cache) if (now - entry.at >= KEEP_MS) cache.delete(id);
    const wanted = missing(ids, now);
    const { trackDetails } = require('./history');
    let count = 0;
    for (let start = 0; start < wanted.length && !signal?.aborted; start += BATCH) {
        if (start) await new Promise(resolve => setTimeout(resolve, PAUSE_MS));
        if (signal?.aborted) break;
        const batch = wanted.slice(start, start + BATCH);
        let found;
        try {
            found = await fetchTracks(batch);
        } catch (err) {
            if (!count) throw err;
            console.warn('Could not look up every song on Spotify:', err.message);
            break;
        }
        for (const id of batch) cache.set(id, { at: now, details: trackDetails(found?.[id]) || null });
        count += batch.length;
    }
    return count;
}

const UNKNOWN = { name: 'Unknown song', artists: [] };

/**
 * Puts the looked-up details on each event's song, in place. An event's own
 * id and Queueify's facts are never changed.
 */
function hydrate(events, now = Date.now()) {
    const known = knownIn(events);
    for (const event of events) {
        const track = event?.track;
        if (!track?.id) continue;
        if (isFull(track)) continue;
        const details = known.get(track.id) || fresh(track.id, now)?.details;
        event.track = details ? { ...track, ...details, id: track.id } : { ...UNKNOWN, ...track };
    }
    return events;
}

const isFull = track => Boolean(track.name && track.artists?.length && 'releaseDate' in track);

/**
 * Songs these events hold the details of somewhere. A song played bare was
 * often requested too, and that line has everything: Spotify counts every
 * song asked about against a quota, so it is only asked about the rest.
 */
function knownIn(events) {
    const known = new Map();
    for (const event of events) if (event?.track?.id && isFull(event.track)) known.set(event.track.id, event.track);
    return known;
}

/** The song ids in a list of events with their details nowhere in it. */
function idsIn(events) {
    const known = knownIn(events);
    const ids = new Set();
    for (const event of events) {
        const track = event?.track;
        if (track?.id && !isFull(track) && !known.has(track.id)) ids.add(track.id);
    }
    return [...ids];
}

/** For tests: where songs are looked up, and a clean slate. */
function setFetcher(fn) {
    fetchTracks = fn;
    cache.clear();
}

/** What's been looked up, to hand to a worker thread (services/logWorker.js). */
const snapshot = (ids = null) => (ids ? ids.filter(id => cache.has(id)).map(id => [id, cache.get(id)]) : [...cache]);
function restore(entries) {
    for (const [id, entry] of entries || []) cache.set(id, entry);
}

module.exports = { lookup, hydrate, missing, idsIn, setFetcher, snapshot, restore, KEEP_MS };

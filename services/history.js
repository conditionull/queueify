const fs = require('fs');
const fsPromises = require('fs/promises');
const path = require('path');

/**
 * The request log - one line of JSON per thing that happened.
 *
 * Deliberately not `core/state.js`. That debounces a full rewrite of a whole
 * file (`scheduleWrite`), which is right for a settings blob and wrong for a
 * history: it would hold every event ever in memory and re-serialize all of
 * them on every request. Appending a line is O(1) and never touches what is
 * already on disk, so nothing already written can be damaged by a later write.
 *
 * Because there is no debounce here, a test can `await appendEvent(...)` and
 * read the file straight afterwards - no 250ms settle, unlike everything that
 * goes through core/state.
 */

// QUEUEIFY_DATA_DIR alone already redirects this, so a sandbox that only sets
// that one is still safe. QUEUEIFY_HISTORY_FILE is the finer handle, matching
// QUEUEIFY_SETTINGS_FILE. Both are read at load: an assignment after the
// require is too late.
const HISTORY_FILE = process.env.QUEUEIFY_HISTORY_FILE
    || path.join(
        process.env.QUEUEIFY_DATA_DIR || path.join(__dirname, '..'),
        'queue-history.jsonl'
    );

const SCHEMA_VERSION = 1;

// Longest a pasted string is kept when a request failed before we knew what
// track it was. Enough to tell a bad link from a song title, not enough to
// store somebody's whole message.
const MAX_INPUT_LENGTH = 200;

// Tail of the append chain. Appends are serialized through it so two requests
// landing together can never interleave half a line, and so the order on disk
// matches the order they were recorded in.
let writeChain = Promise.resolve();

function appendLine(line) {
    writeChain = writeChain.then(async () => {
        try {
            await fsPromises.appendFile(HISTORY_FILE, line);
        } catch (err) {
            // Analytics must never cost somebody their song request, so this
            // is as far as a write failure travels.
            console.error('Failed to append to queue-history.jsonl:', err.message);
        }
    });

    return writeChain;
}

/**
 * Record one event.
 *
 * Returns a promise for the sake of tests; callers in the request path are
 * expected to ignore it. It never rejects.
 */
function appendEvent(event) {
    return appendLine(JSON.stringify({
        v: SCHEMA_VERSION,
        t: new Date().toISOString(),
        ...event
    }) + '\n');
}

function truncateInput(input) {
    if (typeof input !== 'string') return undefined;

    const trimmed = input.trim();
    if (!trimmed) return undefined;

    return trimmed.length > MAX_INPUT_LENGTH
        ? trimmed.slice(0, MAX_INPUT_LENGTH)
        : trimmed;
}

/**
 * What the log keeps about a song: the details the stats and recaps read.
 * The same shape services/catalog.js fills in for a line that has only an id.
 *
 * Fields are picked rather than the object stored whole - a raw track is 4-6KB,
 * almost all of it `available_markets`. No cover URL either: Spotify's image
 * URLs rotate, so a stored one is a fact that stops being true.
 */
function summarizeTrack(track) {
    return trackDetails(track);
}

/**
 * Takes the *raw* API object, not `formatTrack`'s output: that joins the
 * artists into one string, and counting "top artist" off `"Daft Punk, Pharrell
 * Williams"` invents an artist who does not exist.
 */
function trackDetails(track) {
    if (!track?.id) return undefined;

    return {
        id: track.id,
        isrc: track.external_ids?.isrc ?? null,
        name: track.name,
        artists: (track.artists || []).map(artist => ({
            id: artist.id ?? null,
            name: artist.name
        })),
        albumId: track.album?.id ?? null,
        albumName: track.album?.name ?? null,
        // Where the song sits on its record: openers, closers and deep cuts.
        trackNumber: track.track_number ?? null,
        albumTracks: track.album?.total_tracks ?? null,
        albumType: track.album?.album_type ?? null,
        // Kept exactly as Spotify gives it - the precision varies between
        // "2002", "2002-08" and "2002-08-26", so it is parsed leniently on the
        // way out rather than flattened on the way in.
        releaseDate: track.album?.release_date ?? null,
        durationMs: track.duration_ms,
        explicit: Boolean(track.explicit)
    };
}

/**
 * Who asked.
 *
 * Three facts, no derived key. `id` is the only one that survives a rename;
 * `login` is the lowercase name, which is what chat has always passed, so it is
 * the join that lets a line written before ids existed be reconciled to one
 * later. `display` is recorded per event because it changes over time.
 *
 * Working out which lines are the same person happens when the log is read.
 * Nothing here is ever rewritten to back-fill an id.
 */
function summarizeRequester(requester = {}, fallbackUsername) {
    const login = requester.userLogin ?? fallbackUsername;

    return {
        id: requester.userId ?? null,
        login: login ? String(login).trim().toLowerCase() : null,
        display: requester.userName ?? fallbackUsername ?? null,
        sub: requester.sub ?? null,
        // 1, 2 or 3 where Twitch said; null where it did not (a chat badge
        // only says sub or not on channels without tier badges).
        tier: requester.subTier ?? null,
        mod: requester.mod ?? null
    };
}

function recordRequest({
    outcome,
    source,
    requester,
    username,
    track,
    input,
    queuePosition,
    refunded,
    blockedArtistName
}) {
    return appendEvent({
        type: 'request',
        outcome,
        source,
        user: summarizeRequester(requester, username),
        track: summarizeTrack(track),
        input: truncateInput(input),
        queuePosition,
        refunded,
        blockedArtistName
    });
}

function recordPlay({ track, queuedBy, queuedAt }) {
    return appendEvent({
        type: 'play',
        trackId: track.id,
        name: track.name,
        artists: track.artists,
        durationMs: track.durationMs,
        queuedBy: queuedBy ? String(queuedBy).trim().toLowerCase() : null,
        // The timestamp, not the wait. The wait is this event's `t` minus this.
        queuedAt
    });
}

/**
 * A song coming on, whoever chose it - the streamer's own music too.
 *
 * `play` stays requests only (analytics.js counts it as such). This is the
 * record of what the stream actually heard: the recaps derive minutes, real
 * skips and "chat built your playlist" from it.
 *
 * No end time and no length played. Both are derived when the log is read,
 * from the next song's start (and the stream's end), so there is nothing to
 * keep in step and a crash cannot leave a song that never ended.
 *
 * `startedAt` is when Queueify noticed it, and `progressMs` how far in it was
 * then, which is not 0 for a song already playing when the bot started.
 */
function recordHeard({ track, startedAt, progressMs, queuedBy, context, shuffle, previous }) {
    return appendEvent({
        type: 'heard',
        trackId: track.id,
        startedAt,
        progressMs: Number.isFinite(progressMs) ? progressMs : null,
        // How far the song before this one had got the last time Queueify
        // looked, and when that was. The gap to this song's start is time it
        // went on playing unseen, or sat paused - the log cannot tell which,
        // so it keeps both numbers rather than a guess.
        previous: previous?.trackId ? {
            trackId: previous.trackId,
            progressMs: Number.isFinite(previous.progressMs) ? previous.progressMs : null,
            seenAt: previous.seenAt ?? null
        } : null,
        queuedBy: queuedBy ? String(queuedBy).trim().toLowerCase() : null,
        // What it played from: a playlist, an album, an artist, or null for a
        // queue with nothing behind it.
        context: context?.uri ? { type: context.type ?? null, uri: context.uri } : null,
        shuffle: typeof shuffle === 'boolean' ? shuffle : null,
        track: track.album ? summarizeTrack(track) : {
            id: track.id,
            name: track.name,
            durationMs: track.durationMs ?? null
        }
    });
}

/**
 * The stream going live or ending, from Twitch.
 *
 * Streams used to be guessed from gaps of three hours between requests, which
 * cannot see a stream with no requests in it, or tell a long break from a new
 * stream. `startedAt` is Twitch's own, so the online seen at boot and the one
 * EventSub sends for the same broadcast match.
 */
function recordStream({ state, startedAt = null, kind = null }) {
    return appendEvent({
        type: 'stream',
        state,
        startedAt,
        kind
    });
}

/** How many were watching, sampled every few minutes while live. */
function recordViewers({ count, startedAt }) {
    return appendEvent({ type: 'viewers', count, startedAt: startedAt ?? null });
}

/** Somebody asking what is playing - !np and its aliases. */
function recordAsk({ trackId, by }) {
    return appendEvent({
        type: 'ask',
        trackId: trackId ?? null,
        by: by ? String(by).trim().toLowerCase() : null
    });
}

/**
 * A viewer changing their widget effect with !fx or the picker, for the recap.
 * `effect` is null when they went back to the streamer's.
 */
function recordEffect({ userId, login, effect, colors }) {
    return appendEvent({
        type: 'effect',
        user: { id: userId ? String(userId) : null, login: login ? String(login).trim().toLowerCase() : null },
        effect: effect || null,
        colors: colors || null
    });
}

function recordSkip({ trackId, name, by }) {
    return appendEvent({
        type: 'skip',
        trackId,
        name,
        by: by ? String(by).trim().toLowerCase() : null
    });
}

/**
 * Wait for every append handed over so far to be on disk.
 *
 * Callers in the request path deliberately do not await their writes, so
 * shutdown needs a way to let them finish - and a test needs one to read the
 * file back without guessing at a delay.
 */
function flush() {
    return writeChain;
}

/**
 * Every event on disk, oldest line first.
 *
 * A line that will not parse is skipped, not thrown - a hard kill can leave a
 * torn last line, and one bad line must not cost the whole history.
 */
function readEvents() {
    let raw;

    try {
        raw = fs.readFileSync(HISTORY_FILE, 'utf8');
    } catch (err) {
        if (err.code !== 'ENOENT') {
            console.error('Failed to read queue-history.jsonl:', err.message);
        }
        return [];
    }

    const events = [];

    for (const line of raw.split('\n')) {
        if (!line.trim()) continue;

        try {
            events.push(JSON.parse(line));
        } catch {
            // Ignored on purpose. See above.
        }
    }

    return events;
}

module.exports = {
    appendEvent,
    recordRequest,
    recordPlay,
    recordSkip,
    recordHeard,
    recordStream,
    recordViewers,
    recordAsk,
    recordEffect,
    readEvents,
    flush,
    summarizeTrack,
    trackDetails,
    HISTORY_FILE,
    SCHEMA_VERSION
};

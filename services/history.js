const fs = require('fs');
const fsPromises = require('fs/promises');
const path = require('path');
const { isMainThread } = require('worker_threads');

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
    || require('../core/paths').dataFile('queue-history.jsonl');

/*
 * One file per year, beside HISTORY_FILE: queue-history-2027.jsonl.
 *
 * Everything that runs every day - the stats page, the recap check, perks -
 * only needs this year, and one file for every year meant reading all of
 * them, every time: a big channel's few years made that seconds of work and
 * gigabytes of memory. An old year is only opened when something asks for it
 * (its recap, or All time on the stats page).
 *
 * HISTORY_FILE itself is the log as it was before the split. It is copied
 * into the year files once and never changed or deleted: it is the
 * streamer's backup, and a Queueify rolled back to an older version still
 * finds it and carries on writing to it. What that version adds is picked
 * up after the split mark (see ensureSplit).
 */
const LOG = path.parse(HISTORY_FILE);
const fileOf = year => path.join(LOG.dir, `${LOG.name}-${year}${LOG.ext}`);
const SPLIT_MARK = path.join(LOG.dir, `${LOG.name}.split.json`);
// What happens while the split has not worked yet: see ensureSplit.
const UNSORTED_FILE = path.join(LOG.dir, `${LOG.name}.unsorted${LOG.ext}`);
const YEAR_FILE = new RegExp('^' + escapeRegExp(LOG.name) + '-(\\d{4})' + escapeRegExp(LOG.ext) + '$');
function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, ch => '\\' + ch);
}

/** Local year, the streamer's clock, as everything else buckets by. */
function yearOfTime(t) {
    const at = typeof t === 'number' ? t : Date.parse(t);
    return Number.isFinite(at) ? new Date(at).getFullYear() : null;
}

const currentYear = (now = Date.now()) => new Date(now).getFullYear();

/** The years that have a file, oldest first. */
function yearsOnDisk() {
    ensureSplit();
    let names = [];
    try {
        names = fs.readdirSync(LOG.dir);
    } catch {
        return [];
    }
    return names.map(name => YEAR_FILE.exec(name)).filter(Boolean).map(match => Number(match[1])).sort((a, b) => a - b);
}

/*
 * The one-time copy of the old single file into year files. Checked once per
 * process, before the first read or write.
 *
 * Never overwrites a year file: if any exist and there is no mark, the split
 * already happened (or somebody made them by hand), so the mark is written
 * and nothing else. A legacy file that grew past the mark was written to by an
 * older Queueify after a rolled-back update, and only that new part is
 * copied over. One that shrank was replaced by hand; the year files win.
 *
 * It can fail halfway: a full disk, or a virus scanner holding a file. The
 * copies are made under another name, and the mark lists them before the first
 * one is renamed, so the next try knows which are still to be moved. Until it
 * has worked, new events wait in UNSORTED_FILE. In a year file of their own
 * they would look like a split that was done, and the old log would never be
 * read again.
 */
const SPLIT_RETRY_MS = 10000;
let splitChecked = false;
let splitRetryAt = 0;

function readMark() {
    try {
        const mark = JSON.parse(fs.readFileSync(SPLIT_MARK, 'utf8'));
        return Number.isFinite(mark?.size) ? mark : null;
    } catch {
        return null;
    }
}

function writeMark(size, moving) {
    fs.writeFileSync(`${SPLIT_MARK}.tmp`, JSON.stringify({ size, moving, at: new Date().toISOString() }) + '\n');
    fs.renameSync(`${SPLIT_MARK}.tmp`, SPLIT_MARK);
}

/** Gives the finished copies their real names, and marks the split as done. */
function moveCopies({ size, moving }) {
    for (const year of moving) {
        const copy = `${fileOf(year)}.splitting`;
        if (!fs.existsSync(copy)) continue;
        // A year file is never overwritten, and one here is already complete.
        if (fs.existsSync(fileOf(year))) fs.rmSync(copy, { force: true });
        else fs.renameSync(copy, fileOf(year));
    }
    writeMark(size);
}

/** Moves what was recorded while the split was failing to its year. */
function sortUnsorted() {
    if (!fs.existsSync(UNSORTED_FILE)) return;
    copyLines(UNSORTED_FILE, 0, fs.statSync(UNSORTED_FILE).size, { fresh: false });
    try {
        fs.rmSync(UNSORTED_FILE, { force: true });
    } catch {
        // Left as it is, it would be copied in again. Emptied is as good.
        fs.writeFileSync(UNSORTED_FILE, '');
    }
}

/**
 * Copies a file's bytes from `start` into the year files, line by
 * line, unchanged. A line that won't parse goes with the line before it; it
 * is skipped on reading anyway, as it always was.
 */
function copyLines(file, start, end, { fresh }) {
    const pending = new Map();
    const written = [];
    let lastYear = currentYear();
    const target = year => fresh ? `${fileOf(year)}.splitting` : fileOf(year);
    const flushYear = year => {
        const lines = pending.get(year);
        if (!lines?.length) return;
        fs.appendFileSync(target(year), lines.join(''));
        if (!written.includes(year)) written.push(year);
        pending.set(year, []);
    };
    let held = 0;
    eachLineOf(file, { start, end }, text => {
        let year = null;
        try {
            year = yearOfTime(JSON.parse(text).t);
        } catch {
            // Torn or damaged: see above.
        }
        if (year === null) year = lastYear;
        lastYear = year;
        if (!pending.has(year)) pending.set(year, []);
        pending.get(year).push(text + '\n');
        held += text.length;
        if (held > READ_CHUNK_BYTES) {
            for (const each of pending.keys()) flushYear(each);
            held = 0;
        }
    });
    for (const each of pending.keys()) flushYear(each);
    return written;
}

/** Returns whether the year files are complete, and can be added to. */
function ensureSplit() {
    // A worker only reads, and is started after the bot itself has sorted.
    if (splitChecked || !isMainThread) return true;
    if (Date.now() < splitRetryAt) return false;

    try {
        let legacy = null;
        try {
            legacy = fs.statSync(HISTORY_FILE);
        } catch (err) {
            // Only "no such file" means there is nothing to sort.
            if (err.code !== 'ENOENT') throw err;
        }

        let mark = readMark();
        if (Array.isArray(mark?.moving)) {
            moveCopies(mark);
            mark = readMark();
        }
        if (legacy && !mark) {
            const names = fs.readdirSync(LOG.dir);
            const copies = names.filter(name => name.startsWith(`${LOG.name}-`) && name.endsWith('.splitting'));
            if (legacy.size > 0 && (copies.length || !names.some(name => YEAR_FILE.test(name)))) {
                console.log('Sorting the request log into one file per year. This happens once...');
                for (const stale of copies) fs.rmSync(path.join(LOG.dir, stale), { force: true });
                const moving = copyLines(HISTORY_FILE, 0, legacy.size, { fresh: true });
                writeMark(legacy.size, moving);
                moveCopies({ size: legacy.size, moving });
            } else {
                writeMark(legacy.size);
            }
        } else if (legacy && legacy.size > mark.size) {
            copyLines(HISTORY_FILE, mark.size, legacy.size, { fresh: false });
            writeMark(legacy.size);
        } else if (legacy && legacy.size < mark.size) {
            writeMark(legacy.size);
        }
        sortUnsorted();
        splitChecked = true;
    } catch (err) {
        // The legacy file is untouched either way, so it can be tried again.
        splitRetryAt = Date.now() + SPLIT_RETRY_MS;
        console.error('Could not sort the request log by year. Trying again soon:', err.message);
    }
    return splitChecked;
}

const SCHEMA_VERSION = 1;

// Longest a pasted string is kept when a request failed before we knew what
// track it was. Enough to tell a bad link from a song title, not enough to
// store somebody's whole message.
const MAX_INPUT_LENGTH = 200;

// Tail of the append chain. Appends are serialized through it so two requests
// landing together can never interleave half a line, and so the order on disk
// matches the order they were recorded in.
let writeChain = Promise.resolve();

function appendLine(line, year = currentYear()) {
    writeChain = writeChain.then(async () => {
        try {
            await fsPromises.appendFile(ensureSplit() ? fileOf(year) : UNSORTED_FILE, line);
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
    const entry = { v: SCHEMA_VERSION, t: new Date().toISOString(), ...event };
    return appendLine(JSON.stringify(entry) + '\n', yearOfTime(entry.t) ?? currentYear());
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
        track: track.details ? track.details : track.album ? summarizeTrack(track) : {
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
 *
 * Read a piece at a time, never as one string: Node cannot make a string
 * longer than about 512 MB, and a log past that read as if it were empty -
 * request counts, perks, stats, and recaps all back to nothing. A big
 * channel gets there in a few years. A line is cut at its newline byte,
 * which never appears inside a multi-byte character, so splitting the bytes
 * there is safe.
 */
const READ_CHUNK_BYTES = 8 * 1024 * 1024;

/**
 * Calls `take` with each line's text, a piece at a time. Return false from
 * `take` to stop early. Throws on a read error; ENOENT is an empty file.
 */
function eachLineOf(file, { start = 0, end = Infinity, chunkBytes = READ_CHUNK_BYTES } = {}, take) {
    let fd;
    try {
        fd = fs.openSync(file, 'r');
    } catch (err) {
        if (err.code === 'ENOENT') return;
        throw err;
    }
    try {
        const chunk = Buffer.alloc(chunkBytes);
        let carry = Buffer.alloc(0);
        let position = start;
        for (;;) {
            const want = Math.min(chunk.length, end - position);
            if (want <= 0) break;
            const read = fs.readSync(fd, chunk, 0, want, position);
            if (read === 0) break;
            position += read;
            const piece = carry.length ? Buffer.concat([carry, chunk.subarray(0, read)]) : chunk.subarray(0, read);
            let from = 0;
            for (let newline = piece.indexOf(0x0a); newline !== -1; newline = piece.indexOf(0x0a, from)) {
                if (take(piece.subarray(from, newline).toString('utf8')) === false) return;
                from = newline + 1;
            }
            // Copied: `chunk` is reused for the next read.
            carry = Buffer.from(piece.subarray(from));
        }
        if (carry.length) take(carry.toString('utf8'));
    } finally {
        fs.closeSync(fd);
    }
}

function parseInto(events) {
    return text => {
        if (!text.trim()) return;
        try {
            events.push(JSON.parse(text));
        } catch {
            // A torn or damaged line. Ignored on purpose, see readEvents.
        }
    };
}

/**
 * Events on disk, oldest line first: the years asked for, or every year.
 *
 * A line that will not parse is skipped, not thrown - a hard kill can leave a
 * torn last line, and one bad line must not cost the whole history.
 *
 * Read a piece at a time, never as one string: Node cannot make a string
 * longer than about 512 MB. A line is cut at its newline byte, which never
 * appears inside a multi-byte character, so splitting the bytes there is safe.
 */
function readEvents({ years = yearsOnDisk(), chunkBytes = READ_CHUNK_BYTES } = {}) {
    ensureSplit();
    const events = [];
    for (const year of years) {
        const before = events.length;
        try {
            eachLineOf(fileOf(year), { chunkBytes }, parseInto(events));
        } catch (err) {
            // All or nothing for a year, never part of one.
            console.error(`Failed to read ${path.basename(fileOf(year))}:`, err.message);
            events.length = before;
        }
    }
    return events;
}

/**
 * The same, without holding everything else up: a turn for chat and the
 * overlay between pieces, and `onProgress(done, total)` in bytes, for All
 * time on the stats page. `signal.aborted` stops it, returning null.
 */
async function readEventsAsync({ years = yearsOnDisk(), onProgress = () => {}, signal = null, chunkBytes = 4 * 1024 * 1024 } = {}) {
    ensureSplit();
    const sizes = years.map(year => {
        try {
            return fs.statSync(fileOf(year)).size;
        } catch {
            return 0;
        }
    });
    const total = sizes.reduce((sum, size) => sum + size, 0);
    let done = 0;
    const events = [];
    for (const [index, year] of years.entries()) {
        const before = events.length;
        let position = 0;
        let handle;
        try {
            handle = await fsPromises.open(fileOf(year), 'r');
        } catch {
            continue;
        }
        try {
            const chunk = Buffer.alloc(chunkBytes);
            let carryBytes = Buffer.alloc(0);
            for (;;) {
                if (signal?.aborted) return null;
                const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
                if (!bytesRead) break;
                position += bytesRead;
                const piece = carryBytes.length ? Buffer.concat([carryBytes, chunk.subarray(0, bytesRead)]) : chunk.subarray(0, bytesRead);
                const last = piece.lastIndexOf(0x0a);
                const whole = last === -1 ? Buffer.alloc(0) : piece.subarray(0, last);
                carryBytes = Buffer.from(last === -1 ? piece : piece.subarray(last + 1));
                const take = parseInto(events);
                for (const line of whole.toString('utf8').split('\n')) take(line);
                done += bytesRead;
                onProgress(Math.min(done, total), total);
                await new Promise(resolve => setImmediate(resolve));
            }
            if (carryBytes.length) parseInto(events)(carryBytes.toString('utf8'));
        } catch (err) {
            console.error(`Failed to read ${path.basename(fileOf(year))}:`, err.message);
            events.length = before;
            done = sizes.slice(0, index + 1).reduce((sum, size) => sum + size, 0);
        } finally {
            await handle.close();
        }
    }
    onProgress(total, total);
    return events;
}

/**
 * The newest event `test` accepts, read from the end of the newest year
 * backwards, and older years only if needed. For "the last stream event",
 * which is near the end, without reading a year to find it.
 */
function lastEvent(test, { before = Infinity } = {}) {
    const years = yearsOnDisk().filter(year => year < before).reverse();
    for (const year of years) {
        const found = lastEventIn(fileOf(year), test);
        if (found) return found;
    }
    return null;
}

function lastEventIn(file, test, chunkBytes = 1024 * 1024) {
    let fd;
    try {
        fd = fs.openSync(file, 'r');
    } catch {
        return null;
    }
    try {
        let position = fs.fstatSync(fd).size;
        let carry = Buffer.alloc(0);
        const chunk = Buffer.alloc(chunkBytes);
        while (position > 0) {
            const size = Math.min(chunkBytes, position);
            position -= size;
            fs.readSync(fd, chunk, 0, size, position);
            let piece = Buffer.concat([chunk.subarray(0, size), carry]);
            // The first line of this piece may be cut; keep it for the next.
            const first = position > 0 ? piece.indexOf(0x0a) : -1;
            carry = first === -1 ? (position > 0 ? piece : Buffer.alloc(0)) : Buffer.from(piece.subarray(0, first));
            piece = first === -1 ? (position > 0 ? Buffer.alloc(0) : piece) : piece.subarray(first + 1);
            const lines = piece.toString('utf8').split('\n');
            for (let index = lines.length - 1; index >= 0; index -= 1) {
                if (!lines[index].trim()) continue;
                let event;
                try {
                    event = JSON.parse(lines[index]);
                } catch {
                    continue;
                }
                if (test(event)) return event;
            }
        }
    } finally {
        fs.closeSync(fd);
    }
    return null;
}

/**
 * The end of a year from the newest event `test` accepts: that event and
 * everything after it, oldest first, read backwards so the rest of the year
 * stays on disk. Null when nothing matches. For a stream still live at
 * midnight on New Year's Eve, whose start is in last year's file.
 */
function tailFrom(year, test) {
    const collected = [];
    const found = lastEventIn(fileOf(year), event => {
        collected.push(event);
        return test(event);
    });
    return found ? collected.reverse() : null;
}

/** A file kept beside a year's log, such as its summary. */
const sideFileOf = (year, suffix) => path.join(LOG.dir, `${LOG.name}-${year}.${suffix}`);

/** The first event in a year `test` accepts, stopping there. */
function firstEventIn(year, test) {
    let found = null;
    try {
        eachLineOf(fileOf(year), {}, text => {
            try {
                const event = JSON.parse(text);
                if (test(event)) {
                    found = event;
                    return false;
                }
            } catch {
                // Skipped, as everywhere.
            }
            return true;
        });
    } catch {
        return null;
    }
    return found;
}

/** Size and change time of a year's file, to tell when it changed. */
function statOf(year) {
    try {
        const stat = fs.statSync(fileOf(year));
        return { size: stat.size, mtimeMs: stat.mtimeMs };
    } catch {
        return { size: 0, mtimeMs: 0 };
    }
}

/** For tests: check for the legacy file again on the next read. */
function resetSplitCheck() {
    splitChecked = false;
    splitRetryAt = 0;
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
    readEventsAsync,
    lastEvent,
    firstEventIn,
    tailFrom,
    sideFileOf,
    yearsOnDisk,
    yearOfTime,
    currentYear,
    fileOf,
    statOf,
    resetSplitCheck,
    flush,
    summarizeTrack,
    trackDetails,
    HISTORY_FILE,
    SCHEMA_VERSION
};

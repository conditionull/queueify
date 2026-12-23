const fs = require('fs');

const history = require('./history');

/**
 * What a finished year leaves for the years after it, so nothing that runs
 * every day has to read an old year's log.
 *
 * Perks count a viewer's songs over all time, and the stats page knows who
 * is new and who is coming back. Those need a little from every year: how
 * many songs each viewer had, and when they first and last asked. The recap
 * shelf lists every finished month with its song count and cover. This is
 * all of that, per year, small next to the year's log.
 *
 * Kept on disk beside the year (queue-history-2027.summary.json), but only
 * as a cache: it is worked out from the year's log, carries the log's size
 * and change time, and is worked out again the moment they differ. Nothing
 * edits it, and deleting it costs one read of that year. A summary is only
 * made for a year that is over.
 */

const SUMMARY_VERSION = 1;

const fileOf = year => history.sideFileOf(year, 'summary.json');

/**
 * A viewer as the log names them, before any login is matched to an id:
 * the matching needs every year's logins, so it happens when years are put
 * together (resolveKey), the same as analytics.identityKey with all of them.
 */
function rawKeyOf(user) {
    if (!user) return null;
    if (user.id) return `u:${user.id}`;
    if (user.login) return `l:${user.login}`;
    if (user.display) return `n:${user.display.toLowerCase()}`;
    return null;
}

function resolveKey(raw, loginToId) {
    if (!raw.startsWith('l:')) return raw;
    const id = loginToId.get(raw.slice(2));
    return id ? `u:${id}` : raw;
}

/** The summary of one year's events. `shelf` comes from insights. */
function summarize(year, events, stat) {
    const logins = [];
    const seen = new Set();
    const people = {};
    for (const event of events) {
        const user = event.user;
        if (user?.id && user.login && !seen.has(user.login)) {
            seen.add(user.login);
            logins.push([user.login, user.id]);
        }
        if (event.type !== 'request' || event.outcome !== 'ok') continue;
        const raw = rawKeyOf(user);
        if (!raw) continue;
        // [songs for perks, songs with a track for stats, first, last, first track]
        const entry = people[raw] || (people[raw] = [0, 0, null, null, null]);
        entry[0] += 1;
        const at = Date.parse(event.t);
        if (!event.track?.id || !Number.isFinite(at)) continue;
        entry[1] += 1;
        if (entry[2] === null || at < entry[2]) {
            entry[2] = at;
            entry[4] = event.track;
        }
        if (entry[3] === null || at > entry[3]) entry[3] = at;
    }
    const shelf = require('./insights').shelfOfYear(year, events);
    return { v: SUMMARY_VERSION, year, size: stat.size, mtimeMs: stat.mtimeMs, logins, people, shelf };
}

const memory = new Map();

/** One finished year's summary: from memory, from disk, or worked out now. */
function summaryOf(year) {
    const stat = history.statOf(year);
    const fits = summary => summary && summary.v === SUMMARY_VERSION && summary.size === stat.size && summary.mtimeMs === stat.mtimeMs;

    const held = memory.get(year);
    if (fits(held)) return held;

    try {
        const saved = JSON.parse(fs.readFileSync(fileOf(year), 'utf8'));
        if (fits(saved)) {
            memory.set(year, saved);
            return saved;
        }
    } catch {
        // None yet, or damaged: worked out below.
    }

    const summary = summarize(year, history.readEvents({ years: [year] }), stat);
    memory.set(year, summary);
    try {
        fs.writeFileSync(`${fileOf(year)}.tmp`, JSON.stringify(summary));
        fs.renameSync(`${fileOf(year)}.tmp`, fileOf(year));
    } catch (err) {
        // Only a cache: next time it is worked out again.
        console.warn(`Could not save the summary of ${year}:`, err.message);
    }
    return summary;
}

// More than one: every January the stats page asks for this year and the last
// in turn (streamModel in insights.js), and each has to stay the same object.
const PASTS_KEPT = 3;
const pasts = new Map();

/**
 * Every year before `beforeYear`, put together: the logins matched to ids
 * (the first seen wins, as in analytics.buildLoginIndex), and per viewer,
 * as the log names them, their songs and their first and last request.
 */
function past(beforeYear = history.currentYear()) {
    const years = history.yearsOnDisk().filter(year => year < beforeYear);
    const key = years.map(year => {
        const stat = history.statOf(year);
        return `${year}:${stat.size}:${stat.mtimeMs}`;
    }).join('|');
    if (pasts.has(key)) return pasts.get(key);

    const loginToId = new Map();
    const raw = new Map();
    const shelves = [];
    for (const year of years) {
        const summary = summaryOf(year);
        for (const [login, id] of summary.logins) if (!loginToId.has(login)) loginToId.set(login, id);
        for (const [rawKey, [n, songs, firstAt, lastAt, firstTrack]] of Object.entries(summary.people)) {
            const entry = raw.get(rawKey) || { n: 0, songs: 0, firstAt: null, lastAt: null, firstTrack: null };
            entry.n += n;
            entry.songs += songs;
            if (firstAt !== null && (entry.firstAt === null || firstAt < entry.firstAt)) {
                entry.firstAt = firstAt;
                entry.firstTrack = firstTrack;
            }
            if (lastAt !== null && (entry.lastAt === null || lastAt > entry.lastAt)) entry.lastAt = lastAt;
            raw.set(rawKey, entry);
        }
        shelves.push(summary.shelf);
    }
    const value = { years, loginToId, raw, shelves };
    pasts.set(key, value);
    if (pasts.size > PASTS_KEPT) pasts.delete(pasts.keys().next().value);
    return value;
}

/** `past().raw` with every login matched that `loginToId` knows. */
function resolved(raw, loginToId) {
    const people = new Map();
    for (const [rawKey, entry] of raw) {
        const key = resolveKey(rawKey, loginToId);
        const held = people.get(key);
        if (!held) {
            people.set(key, { ...entry });
            continue;
        }
        held.n += entry.n;
        held.songs += entry.songs;
        if (entry.firstAt !== null && (held.firstAt === null || entry.firstAt < held.firstAt)) {
            held.firstAt = entry.firstAt;
            held.firstTrack = entry.firstTrack;
        }
        if (entry.lastAt !== null && (held.lastAt === null || entry.lastAt > held.lastAt)) held.lastAt = entry.lastAt;
    }
    return people;
}

/** A finished year whose summary is missing or out of date. */
function needsSummary(year) {
    const stat = history.statOf(year);
    const fits = summary => summary && summary.v === SUMMARY_VERSION && summary.size === stat.size && summary.mtimeMs === stat.mtimeMs;
    if (fits(memory.get(year))) return false;
    try {
        return !fits(JSON.parse(fs.readFileSync(fileOf(year), 'utf8')));
    } catch {
        return true;
    }
}

/**
 * Works out any missing summary in a worker thread (services/logWorker.js),
 * so nothing that needs one in a hurry has to make it then: a year of a big
 * channel took three seconds, with chat and the overlay held up. Run at
 * start and when a new year begins. If the worker can't run, each year is
 * done here, with a turn for chat in between.
 */
async function warm(beforeYear = history.currentYear()) {
    const years = history.yearsOnDisk().filter(year => year < beforeYear && needsSummary(year));
    if (!years.length) return;
    try {
        await new Promise((resolve, reject) => {
            const { Worker } = require('worker_threads');
            const worker = new Worker(require.resolve('./logWorker'), { workerData: { task: 'summaries', years } });
            worker.on('message', message => (message.type === 'done' ? resolve() : reject(new Error(message.error))));
            worker.on('error', reject);
            worker.on('exit', code => (code === 0 ? resolve() : reject(new Error(`stopped with ${code}`))));
        });
        // Saved by the worker: read from disk from now on.
        memory.clear();
        pasts.clear();
    } catch (err) {
        console.warn('Summarizing the request log in the background failed, so it is done now:', err.message);
        for (const year of years) {
            await new Promise(resolve => setImmediate(resolve));
            summaryOf(year);
        }
    }
}

/**
 * Works out the summaries at start, and again when a new year begins, so
 * the first reward count or stats page after either doesn't wait for one.
 * Resolves once the ones needed at start are there.
 */
function start() {
    let year = history.currentYear();
    const run = () => warm(year).catch(err => console.warn('Could not summarize the request log:', err.message));
    const ready = run();
    const timer = setInterval(() => {
        if (history.currentYear() === year) return;
        year = history.currentYear();
        run();
    }, 60 * 1000);
    timer.unref?.();
    return ready;
}

/** For tests. */
function forget() {
    memory.clear();
    pasts.clear();
}

module.exports = { start, past, resolved, resolveKey, rawKeyOf, summaryOf, warm, forget, SUMMARY_VERSION };

const fs = require('fs');

const history = require('./history');
const facts = require('./recapFacts');
const { buildLoginIndex, identityKey, SESSION_GAP_MS } = require('./analytics');
const catalog = require('./catalog');

/**
 * The stats page and the recaps, worked out from the request log.
 *
 * Like analytics.js, everything is derived when it is read and nothing is
 * written back. The log is read once and turned into a model (people, requests,
 * songs heard, streams); every view of it - a month, a year, one viewer - is a
 * filter over that model. It is cached until the file changes.
 *
 * Times are bucketed in this machine's own time zone, which is the streamer's:
 * a stream on New Year's Eve belongs to the year it was on their clock.
 */

// Recaps start here. Anything before it is left out of them on purpose: the
// log only started recording what a recap needs (every song heard, real
// stream times) in time for this year.
const RECAP_FIRST_YEAR = 2027;

// Away this long and back counts as returning.
const RETURN_GAP_MS = 60 * 24 * 60 * 60 * 1000;

// A persona says something about how somebody listens, which a couple of
// songs cannot. Below this they get true facts about their songs instead.
const MIN_FOR_PERSONA = 5;

// A gap to the next song longer than the song by more than this is a pause or
// the music stopping, not the song being listened to for longer.
const PLAYED_SLACK_MS = 10000;

let cache = { key: null, model: null };

/* ------------------------------------------------------------------ time */

function monthKey(ms) {
    const date = new Date(ms);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

/** [from, to) for "2027" or "2027-03", in local time. Null if malformed. */
function periodBounds(period) {
    const year = /^(\d{4})$/.exec(period || '');
    if (year) {
        const y = Number(year[1]);
        return { from: new Date(y, 0, 1).getTime(), to: new Date(y + 1, 0, 1).getTime(), kind: 'year', year: y };
    }

    const month = /^(\d{4})-(\d{2})$/.exec(period || '');
    if (month) {
        const y = Number(month[1]);
        const m = Number(month[2]) - 1;
        if (m < 0 || m > 11) return null;
        return { from: new Date(y, m, 1).getTime(), to: new Date(y, m + 1, 1).getTime(), kind: 'month', year: y, month: m };
    }

    return null;
}

function periodLabel(bounds) {
    if (!bounds) return '';
    if (bounds.kind === 'year') return String(bounds.year);
    return new Date(bounds.year, bounds.month, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });
}

/* ----------------------------------------------------------------- model */

function sortedBy(list, field) {
    return list.sort((a, b) => a[field] - b[field]);
}

function trackKey(track) {
    if (!track) return null;
    return track.isrc ? `isrc:${track.isrc}` : track.id ? `id:${track.id}` : null;
}

/**
 * The log, read into the shapes everything else filters.
 * `now` only decides whether a stream that has not ended is still live.
 */
function buildModel(events, now = Date.now()) {
    const loginToId = buildLoginIndex(events);
    const keyForLogin = login => {
        if (!login) return null;
        const id = loginToId.get(login);
        return id ? `u:${id}` : `l:${login}`;
    };

    const people = new Map();
    const requests = [];
    const rejections = [];
    const plays = [];
    const heard = [];
    const streamEvents = [];
    const asks = [];
    const effects = [];
    const viewers = [];

    for (const event of events) {
        const at = Date.parse(event.t);
        if (!Number.isFinite(at)) continue;

        if (event.type === 'request') {
            const key = identityKey(event.user, loginToId);
            if (!key) continue;

            if (event.outcome !== 'ok') {
                rejections.push({ at, key, outcome: event.outcome || 'unknown', name: event.user?.display || null });
                continue;
            }
            if (!event.track?.id) continue;

            requests.push({
                at,
                key,
                track: event.track,
                source: event.source || null,
                sub: event.user?.sub ?? null,
                tier: event.user?.tier ?? null
            });

            const person = people.get(key) || { key, names: [], firstAt: Infinity, lastAt: -Infinity };
            const display = event.user?.display || event.user?.login;
            if (display && person.names.at(-1) !== display) person.names.push(display);
            if (event.user?.login) person.login = String(event.user.login).toLowerCase();
            person.firstAt = Math.min(person.firstAt, at);
            person.lastAt = Math.max(person.lastAt, at);
            people.set(key, person);
        } else if (event.type === 'play') {
            const queuedAt = Date.parse(event.queuedAt);
            plays.push({
                at,
                key: keyForLogin(event.queuedBy),
                trackId: event.trackId,
                name: event.name,
                artists: event.artists,
                waitMs: Number.isFinite(queuedAt) && at >= queuedAt ? at - queuedAt : null
            });
        } else if (event.type === 'heard') {
            const started = Date.parse(event.startedAt);
            heard.push({
                at: Number.isFinite(started) ? started : at,
                key: keyForLogin(event.queuedBy),
                track: event.track || { id: event.trackId },
                context: event.context || null,
                shuffle: event.shuffle ?? null,
                progressMs: Number.isFinite(event.progressMs) ? event.progressMs : 0
            });
        } else if (event.type === 'stream') {
            streamEvents.push({ at, state: event.state, startedAt: Date.parse(event.startedAt), kind: event.kind ?? null });
        } else if (event.type === 'ask') {
            if (event.trackId) asks.push({ at, trackId: event.trackId });
        } else if (event.type === 'effect') {
            const key = identityKey(event.user, loginToId);
            if (key) effects.push({ at, key, effect: event.effect || null });
        } else if (event.type === 'viewers') {
            if (Number.isFinite(event.count)) viewers.push({ at, count: event.count });
        }
    }

    sortedBy(requests, 'at');
    sortedBy(rejections, 'at');
    sortedBy(plays, 'at');
    sortedBy(heard, 'at');
    sortedBy(streamEvents, 'at');

    // Ticket numbers: the order people made their first request in.
    const arrivals = [...people.values()].sort((a, b) => a.firstAt - b.firstAt);
    arrivals.forEach((person, index) => {
        person.ticket = index + 1;
        person.name = person.names.at(-1) || person.key;
        person.firstRequest = requests.find(request => request.key === person.key) || null;
    });

    deriveListening(heard);
    const streams = buildStreams(streamEvents, requests, heard, now);
    markInStream(heard, streams);

    return { people, requests, rejections, plays, heard, streams, asks, viewers, effects, keyForLogin, builtAt: now };
}

/**
 * How long each song really played, from when the next one came on. Nothing about this is logged; see history.recordHeard.
 */
function deriveListening(heard) {
    for (let index = 0; index < heard.length; index += 1) {
        const song = heard[index];
        const duration = Number.isFinite(song.track?.durationMs) ? song.track.durationMs : null;
        const left = duration === null ? null : Math.max(0, duration - song.progressMs);
        const next = heard[index + 1];
        const gap = next ? next.at - song.at : null;

        if (left === null) {
            song.playedMs = gap !== null ? Math.min(gap, 10 * 60 * 1000) : 0;
        } else if (gap !== null && gap <= left + PLAYED_SLACK_MS) {
            song.playedMs = Math.min(gap, left);
        } else {
            song.playedMs = left;
        }
    }
}

/**
 * Streams: Twitch's own start and end where the log has them, and otherwise
 * a guess from gaps of three hours in the activity, as analytics.js does.
 */
function buildStreams(streamEvents, requests, heard, now) {
    const real = [];
    let open = null;

    for (const event of streamEvents) {
        if (event.state === 'online') {
            if (open && open.startedAt !== event.startedAt) real.push(open);
            if (!open || open.startedAt !== event.startedAt) {
                open = { start: Number.isFinite(event.startedAt) ? event.startedAt : event.at, startedAt: event.startedAt, end: null, late: false };
            }
        } else if (event.state === 'offline' && open) {
            open.end = event.kind === 'late' ? null : event.at;
            open.late = event.kind === 'late';
            real.push(open);
            open = null;
        }
    }
    if (open) {
        open.live = true;
        open.end = now;
        real.push(open);
    }

    // An end Queueify never saw: the stream lasted until its last song or
    // request, as far as anyone can tell.
    const activity = [...requests.map(r => r.at), ...heard.map(h => h.at + (h.playedMs || 0))].sort((a, b) => a - b);
    real.forEach((stream, index) => {
        if (stream.end !== null) return;
        const limit = real[index + 1]?.start ?? Infinity;
        const inside = activity.filter(at => at >= stream.start && at < limit);
        stream.end = inside.length ? inside.at(-1) : stream.start;
    });

    // Guessed sessions for whatever no real stream covers - by when things
    // started: the last song of a stream can run on past its end.
    const starts = [...requests.map(r => r.at), ...heard.map(h => h.at)].sort((a, b) => a - b);
    const covered = at => real.some(stream => at >= stream.start - 5 * 60 * 1000 && at <= stream.end + 5 * 60 * 1000);
    const loose = starts.filter(at => !covered(at));
    const guessed = [];
    for (const at of loose) {
        const last = guessed.at(-1);
        if (last && at - last.end <= SESSION_GAP_MS) last.end = at;
        else guessed.push({ start: at, end: at, guessed: true });
    }

    return [...real.map(stream => ({ start: stream.start, end: stream.end, live: Boolean(stream.live), guessed: false })), ...guessed]
        .sort((a, b) => a.start - b.start)
        .map((stream, index) => ({ ...stream, id: `s${stream.start}`, number: index + 1 }));
}

function markInStream(heard, streams) {
    const real = streams.filter(stream => !stream.guessed);
    for (const song of heard) {
        song.inStream = real.length
            ? real.some(stream => song.at >= stream.start - 60000 && song.at <= stream.end + 60000)
            : true;
    }
}

function cachedModel() {
    let key = 'missing';
    try {
        const stat = fs.statSync(history.HISTORY_FILE);
        key = `${stat.size}:${stat.mtimeMs}`;
    } catch {
        // No log yet: an empty model.
    }

    // A live stream's end is "now", so a cached model goes stale on its own.
    if (cache.key === key && cache.model && Date.now() - cache.model.builtAt < 60000) return cache.model;

    const model = buildModel(catalog.hydrate(history.readEvents()));
    cache = { key, model };
    return model;
}

function clearCache() {
    cache = { key: null, model: null };
}

/**
 * Looks up Spotify's details for every song in the log that isn't known yet,
 * before the stats or a recap are built. Call it first; the getters stay
 * synchronous. Without Spotify, what's known is used and the rest is
 * "Unknown song" - see services/catalog.js.
 */
async function prepare() {
    try {
        if (await catalog.lookup(catalog.idsIn(history.readEvents()))) clearCache();
    } catch (err) {
        console.warn('Could not look up song details from Spotify:', err.message);
    }
}

/* -------------------------------------------------------------- helpers */

const inRange = (at, range) => at >= range.from && at < range.to;

function median(values) {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function percentile(values, share) {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
}

function artistNames(track) {
    return (track?.artists || []).map(artist => artist.name).filter(Boolean);
}

function songOf(track) {
    if (!track) return null;
    return {
        id: track.id,
        name: track.name || 'Unknown song',
        artists: artistNames(track).join(', ') || (typeof track.artists === 'string' ? track.artists : ''),
        albumId: track.albumId || null,
        albumName: track.albumName || null,
        releaseDate: track.releaseDate || null,
        durationMs: track.durationMs ?? null,
        explicit: Boolean(track.explicit)
    };
}

function countBy(list, keyOf) {
    const counts = new Map();
    for (const item of list) {
        const key = keyOf(item);
        if (key === null || key === undefined) continue;
        counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
}

function nameOf(model, key) {
    return model.people.get(key)?.name || (key ? key.replace(/^[a-z]:/, '') : null);
}

/** Minutes, rounded, from milliseconds. */
const minutes = ms => Math.round((ms || 0) / 60000);

/* -------------------------------------------------------- the numbers */

/**
 * What happened in a stretch of time. The stats page shows this for the
 * range picked, and every recap starts from it.
 */
function summarizeRange(model, range) {
    const requests = model.requests.filter(request => inRange(request.at, range));
    const rejections = model.rejections.filter(rejection => inRange(rejection.at, range));
    const plays = model.plays.filter(play => inRange(play.at, range));
    const heard = model.heard.filter(song => song.inStream && inRange(song.at, range));
    const streams = model.streams.filter(stream => stream.end >= range.from && stream.start < range.to);

    const byPerson = new Map();
    for (const request of requests) {
        const entry = byPerson.get(request.key) || { key: request.key, songs: 0, streams: new Set(), firstAt: request.at, minutesMs: 0 };
        entry.songs += 1;
        const stream = streams.find(s => request.at >= s.start - 60000 && request.at <= s.end + 60000);
        if (stream) entry.streams.add(stream.id);
        byPerson.set(request.key, entry);
    }

    const people = [...byPerson.values()].map(entry => {
        const person = model.people.get(entry.key);
        const before = model.requests.filter(request => request.key === entry.key && request.at < range.from);
        const lastBefore = before.at(-1)?.at ?? null;
        return {
            key: entry.key,
            name: nameOf(model, entry.key),
            songs: entry.songs,
            streams: entry.streams.size,
            firstAt: entry.firstAt,
            ticket: person?.ticket ?? null,
            isNew: Boolean(person && inRange(person.firstAt, range)),
            returning: lastBefore !== null && entry.firstAt - lastBefore >= RETURN_GAP_MS
        };
    });

    const chatHeard = heard.filter(song => song.key);
    const haveHeard = heard.length > 0;
    const requestedMs = requests.reduce((sum, request) => sum + (request.track.durationMs || 0), 0);

    const turnedAway = [...countBy(rejections, rejection => rejection.outcome)]
        .map(([outcome, count]) => ({ outcome, count }))
        .sort((a, b) => b.count - a.count);

    const waits = plays.map(play => play.waitMs).filter(Number.isFinite);

    const byTrack = new Map();
    for (const request of requests) {
        const key = trackKey(request.track);
        const entry = byTrack.get(key) || { song: songOf(request.track), count: 0, people: new Set() };
        entry.count += 1;
        entry.people.add(request.key);
        byTrack.set(key, entry);
    }
    const onRepeat = [...byTrack.values()]
        .filter(entry => entry.count >= 2)
        .sort((a, b) => b.count - a.count || b.people.size - a.people.size)
        .slice(0, 8)
        .map(entry => ({ ...entry.song, count: entry.count, people: [...entry.people].map(key => nameOf(model, key)) }));

    const byArtist = new Map();
    for (const request of requests) {
        for (const artist of request.track.artists || []) {
            const key = artist.id || artist.name;
            const entry = byArtist.get(key) || { id: artist.id || null, name: artist.name, count: 0, albumId: request.track.albumId || null, people: new Set() };
            entry.count += 1;
            entry.people.add(request.key);
            byArtist.set(key, entry);
        }
    }
    const topArtists = [...byArtist.values()].filter(entry => entry.count >= 2).sort((a, b) => b.count - a.count).slice(0, 8)
        .map(entry => ({ ...entry, people: entry.people.size }));
    const artistCount = byArtist.size;

    const streamRows = streams.map(stream => {
        const inside = at => at >= stream.start - 60000 && at <= stream.end + 60000;
        const queued = requests.filter(request => inside(request.at));
        const songs = model.heard.filter(song => song.inStream && inside(song.at));
        return {
            id: stream.id,
            start: stream.start,
            end: stream.end,
            live: stream.live,
            guessed: stream.guessed,
            queued: queued.length,
            turnedAway: rejections.filter(rejection => inside(rejection.at)).length,
            people: new Set(queued.map(request => request.key)).size,
            minutes: minutes(songs.reduce((sum, song) => sum + song.playedMs, 0)) || null
        };
    });

    return {
        from: range.from,
        to: range.to,
        totals: {
            songs: requests.length,
            people: people.length,
            newPeople: people.filter(person => person.isNew).length,
            streams: streams.length,
            turnedAway: rejections.length,
            playedFromChat: plays.length,
            // Real minutes where songs heard are logged; otherwise the length
            // of the songs queued, marked as an estimate.
            chatMinutes: haveHeard ? minutes(chatHeard.reduce((sum, song) => sum + song.playedMs, 0)) : minutes(requestedMs),
            onAirMinutes: haveHeard ? minutes(heard.reduce((sum, song) => sum + song.playedMs, 0)) : null,
            minutesEstimated: !haveHeard
        },
        waits: {
            medianMs: median(waits),
            longMs: percentile(waits, 0.9)
        },
        people: people.sort((a, b) => b.songs - a.songs || a.firstAt - b.firstAt),
        turnedAway,
        onRepeat,
        topArtists,
        artistCount,
        topAlbums: topAlbumsOf(requests),
        hours: hoursOf(requests),
        streams: streamRows,
        music: musicOf(requests.map(request => request.track), requests.map(request => request.at))
    };
}

/** The albums asked for most, with how often. */
function topAlbumsOf(requests, limit = 5) {
    const byAlbum = new Map();
    for (const request of requests) {
        const id = request.track.albumId;
        if (!id) continue;
        const entry = byAlbum.get(id) || { albumId: id, name: request.track.albumName || '', artists: artistNames(request.track).join(', '), count: 0 };
        entry.count += 1;
        byAlbum.set(id, entry);
    }
    return [...byAlbum.values()].sort((a, b) => b.count - a.count).slice(0, limit);
}

/** Requests by the hour of the day they came in, midnight first. */
function hoursOf(requests) {
    const hours = Array(24).fill(0);
    for (const request of requests) hours[new Date(request.at).getHours()] += 1;
    return hours;
}

/**
 * Pairs of people who asked for the same artists, closest first. Only people
 * with a fair few requests count: two people with three songs each sharing
 * one artist is luck, not taste.
 */
function twinsOf(model, requests, { minSongs = 8, minShared = 4 } = {}) {
    const artistsBy = new Map();
    const counts = countBy(requests, request => request.key);
    for (const request of requests) {
        if (counts.get(request.key) < minSongs) continue;
        if (!artistsBy.has(request.key)) artistsBy.set(request.key, new Map());
        for (const artist of request.track.artists || []) {
            const id = artist.id || artist.name;
            artistsBy.get(request.key).set(id, artist.name);
        }
    }
    const keys = [...artistsBy.keys()];
    const pairs = [];
    for (let i = 0; i < keys.length; i += 1) {
        for (let j = i + 1; j < keys.length; j += 1) {
            const a = artistsBy.get(keys[i]), b = artistsBy.get(keys[j]);
            const shared = [...a.keys()].filter(id => b.has(id));
            if (shared.length < minShared) continue;
            pairs.push({
                keys: [keys[i], keys[j]],
                names: [nameOf(model, keys[i]), nameOf(model, keys[j])],
                shared: shared.length,
                match: shared.length / (a.size + b.size - shared.length),
                artists: shared.slice(0, 3).map(id => a.get(id))
            });
        }
    }
    return pairs.sort((x, y) => y.match - x.match || y.shared - x.shared);
}

/** What chat asked !np about most in a range, and how often it asked at all. */
function asksIn(model, range) {
    const asks = model.asks.filter(ask => inRange(ask.at, range));
    if (!asks.length) return null;
    const [trackId, count] = [...countBy(asks, ask => ask.trackId)].sort((a, b) => b[1] - a[1])[0];
    const track = model.heard.find(song => song.track?.id === trackId)?.track
        || model.requests.find(request => request.track.id === trackId)?.track;
    return { total: asks.length, top: track ? { ...songOf(track), count } : null };
}

/**
 * Widget effect changes in a range: how many, the effect picked most, and who
 * changed theirs most. `key` narrows it to one viewer.
 */
function effectChanges(model, range, key = null) {
    const changes = (model.effects || []).filter(change => inRange(change.at, range) && (!key || change.key === key));
    if (!changes.length) return null;
    const picked = changes.filter(change => change.effect);
    const favorite = picked.length ? [...countBy(picked, change => change.effect)].sort((a, b) => b[1] - a[1])[0] : null;
    const byPerson = [...countBy(changes, change => change.key)].sort((a, b) => b[1] - a[1]);
    return {
        total: changes.length,
        people: byPerson.length,
        favorite: favorite ? { effect: favorite[0], count: favorite[1] } : null,
        most: key ? null : { name: nameOf(model, byPerson[0][0]), count: byPerson[0][1] }
    };
}

/** The most people watching at once in a range, and the stream it was in. */
function biggestCrowd(model, range, streams) {
    const samples = model.viewers.filter(sample => inRange(sample.at, range));
    if (!samples.length) return null;
    const peak = samples.reduce((best, sample) => (sample.count > best.count ? sample : best));
    const stream = streams.find(row => peak.at >= row.start - 60000 && peak.at <= row.end + 60000) || null;
    return { count: peak.count, at: peak.at, queued: stream?.queued ?? null, people: stream?.people ?? null };
}

/** The song year a set of requests leans to: half came out before it. */
function musicYear(music) {
    return Number.isFinite(music?.medianYear) ? Math.round(music.medianYear) : null;
}

/** The music facts for a list of requested tracks. */
function musicOf(tracks, times) {
    const known = (test) => tracks.map(test).filter(value => value !== null);
    const countries = [...countBy(tracks, facts.country)]
        .map(([code, count]) => ({ code, flag: facts.flag(code), count }))
        .sort((a, b) => b.count - a.count);
    const decades = [...countBy(tracks, facts.decade)]
        .map(([decade, count]) => ({ decade, count }))
        .sort((a, b) => a.decade - b.decade);
    const years = known(facts.releaseYear);

    const fresh = tracks
        .map((track, index) => ({ track, days: facts.daysAfterRelease(track, new Date(times[index]).toISOString()) }))
        .filter(entry => entry.days !== null)
        .sort((a, b) => a.days - b.days)[0] || null;
    const oldest = tracks
        .map(track => ({ track, year: facts.releaseYear(track) }))
        .filter(entry => entry.year !== null)
        .sort((a, b) => a.year - b.year)[0] || null;
    const longest = [...tracks].filter(track => Number.isFinite(track.durationMs)).sort((a, b) => b.durationMs - a.durationMs)[0] || null;

    const openers = known(facts.isOpener);
    const closers = known(facts.isCloser);
    const deep = known(facts.isDeepCut);
    const singles = known(facts.isSingle);

    return {
        countries,
        decades,
        medianYear: median(years),
        explicitShare: tracks.length ? tracks.filter(track => track.explicit).length / tracks.length : 0,
        placement: {
            known: openers.length,
            openers: openers.filter(Boolean).length,
            closers: closers.filter(Boolean).length,
            deepCuts: deep.filter(Boolean).length,
            singles: singles.filter(Boolean).length,
            singlesKnown: singles.length
        },
        freshest: fresh ? { ...songOf(fresh.track), days: fresh.days } : null,
        oldest: oldest ? { ...songOf(oldest.track), year: oldest.year } : null,
        longest: longest ? songOf(longest) : null
    };
}

/* ------------------------------------------------------------ the page */

/** The range the stats page asks for: stream, month, year or all. */
function rangeFor(model, range, now = Date.now()) {
    const today = new Date(now);
    if (range === 'stream') {
        const stream = model.streams.at(-1);
        if (stream) return { from: stream.start - 60000, to: Math.max(stream.end, stream.start) + 60001, label: stream.live ? 'This stream' : 'Last stream' };
        return { from: now, to: now, label: 'Last stream' };
    }
    if (range === 'month') {
        return { from: new Date(today.getFullYear(), today.getMonth(), 1).getTime(), to: new Date(today.getFullYear(), today.getMonth() + 1, 1).getTime(), label: 'This month' };
    }
    if (range === 'year') {
        return { from: new Date(today.getFullYear(), 0, 1).getTime(), to: new Date(today.getFullYear() + 1, 0, 1).getTime(), label: 'This year' };
    }
    return { from: -Infinity, to: Infinity, label: 'All time' };
}

function getStats(range = 'month', now = Date.now()) {
    const model = cachedModel();
    const bounds = rangeFor(model, range, now);
    const summary = summarizeRange(model, bounds);
    return {
        range,
        label: bounds.label,
        empty: model.requests.length === 0,
        ...summary,
        from: Number.isFinite(summary.from) ? summary.from : null,
        to: Number.isFinite(summary.to) ? summary.to : null
    };
}

/* ------------------------------------------------------------- personas */

// With fewer people than this to compare against, a persona is earned by
// clearing a fixed bar instead of by standing out from the rest of chat.
const MIN_TO_COMPARE = 6;

// How far up the channel somebody has to be on a measure for it to be theirs.
const STANDS_OUT = 0.7;

/**
 * Each measure a persona can be earned on, for one person's requests.
 *
 * `value` is what is compared between people, `bar` the fixed line used when
 * there are too few people to compare, and `floor` whether there is enough
 * behind it at all (two fresh songs are not a habit).
 */
function personaMeasures(model, key, requests, streamsInRange) {
    const n = requests.length;
    const tracks = requests.map(request => request.track);
    const share = (list, test) => {
        const known = list.map(test).filter(value => value !== null);
        const hits = known.filter(Boolean).length;
        return { hits, known: known.length, share: known.length ? hits / known.length : 0 };
    };

    const old = share(requests, request => {
        const age = facts.ageAt(request.track, new Date(request.at).toISOString());
        return age === null ? null : age >= 15;
    });
    const fresh = share(requests, request => {
        const days = facts.daysAfterRelease(request.track, new Date(request.at).toISOString());
        return days === null ? null : days <= 30;
    });
    const openers = share(tracks, facts.isOpener);
    const closers = share(tracks, facts.isCloser);
    const deep = share(tracks, facts.isDeepCut);
    const singles = share(tracks, facts.isSingle);
    const long = share(tracks, track => Number.isFinite(track.durationMs) ? track.durationMs >= 6 * 60 * 1000 : null);

    const countryCounts = [...countBy(tracks, facts.country)].sort((a, b) => b[1] - a[1]);
    const countryKnown = countryCounts.reduce((sum, [, count]) => sum + count, 0);
    const abroad = countryKnown ? 1 - countryCounts[0][1] / countryKnown : 0;

    const artistCounts = countBy(tracks.flatMap(track => (track.artists || []).map(artist => artist.name)), name => name);
    const [topArtist, topCount] = [...artistCounts].sort((a, b) => b[1] - a[1])[0] || [null, 0];
    const distinct = new Set(tracks.map(track => track.artists?.[0]?.id || track.artists?.[0]?.name)).size;

    const brought = artistsBroughtBy(model, key).filter(entry => entry.followers.length);
    const attended = new Set();
    for (const request of requests) {
        const stream = streamsInRange.find(s => request.at >= s.start - 60000 && request.at <= s.end + 60000);
        if (stream) attended.add(stream.id);
    }
    const realStreams = streamsInRange.length;

    return [
        { id: 'time-traveler', name: 'Time Traveler', value: old.share, bar: 0.5, floor: old.hits >= 3,
          receipt: `${old.hits} of your ${old.known} songs were at least 15 years old when you asked` },
        { id: 'fresh-ink', name: 'Fresh Ink', value: fresh.share, bar: 0.3, floor: fresh.hits >= 2,
          receipt: `${fresh.hits} of your songs were under a month old when you asked` },
        { id: 'opener', name: 'The Opener', value: openers.share, bar: 0.3, floor: openers.hits >= 2,
          receipt: `${openers.hits} of your songs were opening tracks` },
        { id: 'closer', name: 'The Closer', value: closers.share, bar: 0.2, floor: closers.hits >= 2,
          receipt: `${closers.hits} of your songs were closing tracks` },
        { id: 'crate-digger', name: 'Crate Digger', value: deep.share, bar: 0.4, floor: deep.hits >= 3,
          receipt: `${deep.hits} of your songs were deep cuts` },
        { id: 'singles-club', name: 'Singles Club', value: singles.share, bar: 0.6, floor: singles.hits >= 3,
          receipt: `${singles.hits} of your ${singles.known} songs were singles` },
        { id: 'globetrotter', name: 'Globetrotter', value: abroad, bar: 0.5, floor: countryCounts.length >= 4,
          receipt: `Your songs were recorded in ${countryCounts.length} countries, and ${Math.round(abroad * 100)}% came from outside ${countryCounts[0]?.[0] ? facts.countryName(countryCounts[0][0]) : 'the usual one'}` },
        { id: 'front-row', name: 'Front Row', value: n ? topCount / n : 0, bar: 0.3, floor: topCount >= 3,
          receipt: `${topCount} of your ${n} songs were ${topArtist}` },
        { id: 'long-haul', name: 'Long Haul', value: long.share, bar: 0.25, floor: long.hits >= 2,
          receipt: `${long.hits} of your songs ran past six minutes` },
        { id: 'mixtape', name: 'Mixtape Maker', value: n ? distinct / n : 0, bar: 0.85, floor: n >= 8,
          receipt: `${n} songs from ${distinct} different artists` },
        { id: 'trailblazer', name: 'Trailblazer', value: n ? brought.length / Math.sqrt(n) : 0, bar: 0.6, floor: brought.length >= 2,
          receipt: `${brought.length} artists you brought here were requested again by others` },
        { id: 'regular', name: 'Regular', value: realStreams ? attended.size / realStreams : 0, bar: 0.5, floor: realStreams >= 4 && attended.size >= 4,
          receipt: `You requested in ${attended.size} of ${realStreams} streams` }
    ];
}

/**
 * The measures for everybody who requested enough in a stretch of time, so
 * one person can be compared with the rest. Kept on the model per range.
 */
function populationFor(model, range, streamsInRange) {
    model.populations = model.populations || new Map();
    const cacheKey = `${range.from}:${range.to}`;
    if (model.populations.has(cacheKey)) return model.populations.get(cacheKey);

    const byPerson = new Map();
    for (const request of model.requests) {
        if (!inRange(request.at, range)) continue;
        if (!byPerson.has(request.key)) byPerson.set(request.key, []);
        byPerson.get(request.key).push(request);
    }

    const measures = new Map();
    for (const [key, requests] of byPerson) {
        if (requests.length < MIN_FOR_PERSONA) continue;
        for (const measure of personaMeasures(model, key, requests, streamsInRange)) {
            if (!measures.has(measure.id)) measures.set(measure.id, []);
            measures.get(measure.id).push(measure.value);
        }
    }

    model.populations.set(cacheKey, measures);
    return measures;
}

/**
 * Who somebody is as a requester, worked out from their songs.
 *
 * A persona is what sets somebody apart: with enough people to compare, it is
 * a measure they are near the top of chat on, and otherwise one that clears a
 * fixed bar. Every one they earn comes back, the most distinctive first, with
 * the reason in their own numbers. None is about what got turned away or cut
 * short. `score` is the share of chat they are ahead of on it.
 */
function personasFor(model, key, requests, streamsInRange, range = null) {
    if (requests.length < MIN_FOR_PERSONA) return [];

    const population = range ? populationFor(model, range, streamsInRange) : new Map();
    const compare = (population.get('time-traveler') || []).length >= MIN_TO_COMPARE;

    return personaMeasures(model, key, requests, streamsInRange)
        .filter(measure => measure.floor && measure.value > 0)
        .map(measure => {
            if (!compare) return { ...measure, score: measure.value / measure.bar, earned: measure.value >= measure.bar };
            const others = population.get(measure.id) || [];
            const below = others.filter(value => value < measure.value).length;
            const score = others.length > 1 ? below / (others.length - 1) : 0;
            return { ...measure, score, earned: score >= STANDS_OUT };
        })
        .filter(measure => measure.earned)
        .sort((a, b) => b.score - a.score || b.value / b.bar - a.value / a.bar)
        .map(({ id, name, receipt, score }) => ({ id, name, receipt, score: Math.round(score * 100) / 100 }));
}

/**
 * Artists this person was first to request on the channel, and who asked for
 * them afterwards.
 */
function artistsBroughtBy(model, key, until = Infinity) {
    const firstBy = new Map();
    const later = new Map();

    for (const request of model.requests) {
        if (request.at >= until) break;
        for (const artist of request.track.artists || []) {
            const id = artist.id || artist.name;
            if (!firstBy.has(id)) {
                firstBy.set(id, { id, name: artist.name, key: request.key, at: request.at, albumId: request.track.albumId || null });
            } else if (firstBy.get(id).key !== request.key) {
                if (!later.has(id)) later.set(id, new Set());
                later.get(id).add(request.key);
            }
        }
    }

    return [...firstBy.values()]
        .filter(entry => entry.key === key)
        .map(entry => ({ ...entry, followers: [...(later.get(entry.id) || [])].map(other => nameOf(model, other)) }))
        .sort((a, b) => b.followers.length - a.followers.length || a.at - b.at);
}

/* ---------------------------------------------------------------- viewer */

function findPerson(model, query) {
    if (!query) return null;
    if (model.people.has(query)) return model.people.get(query);
    const lower = String(query).toLowerCase();
    return [...model.people.values()].find(person =>
        person.names.some(name => name.toLowerCase() === lower) || person.key === `l:${lower}`) || null;
}

/**
 * Everyone with a recap for a finished period: their key, and the Twitch login
 * they last used. For the recap links (services/recapLinks.js).
 */
function peopleIn(period, now = Date.now()) {
    const model = cachedModel();
    const bounds = recapPeriod(period, now);
    if (!bounds) return [];
    const keys = new Set(model.requests.filter(request => inRange(request.at, bounds)).map(request => request.key));
    return [...keys].map(key => model.people.get(key)).filter(person => person?.login).map(person => ({ key: person.key, login: person.login, lastAt: person.lastAt }));
}

/** Everything about one requester, all time - the stats page's profile. */
function getViewer(query, now = Date.now()) {
    const model = cachedModel();
    const person = findPerson(model, query);
    if (!person) return null;

    const requests = model.requests.filter(request => request.key === person.key);
    const rejections = model.rejections.filter(rejection => rejection.key === person.key);
    const today = new Date(now);
    const months = [];
    for (let back = 11; back >= 0; back -= 1) {
        const start = new Date(today.getFullYear(), today.getMonth() - back, 1).getTime();
        const end = new Date(today.getFullYear(), today.getMonth() - back + 1, 1).getTime();
        months.push({ month: monthKey(start), songs: requests.filter(request => request.at >= start && request.at < end).length });
    }

    const all = { from: -Infinity, to: Infinity };
    const streams = model.streams;
    const attended = new Set(requests
        .map(request => streams.find(s => request.at >= s.start - 60000 && request.at <= s.end + 60000)?.id)
        .filter(Boolean));

    return {
        key: person.key,
        name: person.name,
        names: person.names,
        ticket: person.ticket,
        firstAt: person.firstAt,
        lastAt: person.lastAt,
        firstSong: songOf(person.firstRequest?.track),
        songs: requests.length,
        streams: attended.size,
        months,
        topArtists: [...countBy(requests.flatMap(request => artistNames(request.track)), name => name)]
            .sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, count]) => ({ name, count })),
        recent: requests.slice(-20).reverse().map(request => ({ ...songOf(request.track), at: request.at, source: request.source })),
        turnedAway: [...countBy(rejections, rejection => rejection.outcome)].map(([outcome, count]) => ({ outcome, count })),
        brought: artistsBroughtBy(model, person.key).slice(0, 6),
        personas: personasFor(model, person.key, requests, model.streams, all),
        music: musicOf(requests.map(request => request.track), requests.map(request => request.at))
    };
}

/* ---------------------------------------------------------------- recaps */

/** Every month and year there is a recap for, newest first. */
function listRecaps(now = Date.now()) {
    const model = cachedModel();
    const activity = [...model.requests.map(r => r.at), ...model.heard.map(h => h.at)];
    const first = new Date(RECAP_FIRST_YEAR, 0, 1).getTime();
    const months = new Map();

    for (const at of activity) {
        if (at < first || at > now) continue;
        const key = monthKey(at);
        months.set(key, (months.get(key) || 0) + 1);
    }

    const current = monthKey(now);
    // Only finished months and years open. The ones still running are listed
    // with when they unlock, and nothing else.
    const upcoming = [{ period: current, kind: 'month', label: periodLabel(periodBounds(current)), unlocksAt: periodBounds(current).to }];
    const thisYear = String(new Date(now).getFullYear());
    if (Number(thisYear) >= RECAP_FIRST_YEAR) {
        upcoming.unshift({ period: thisYear, kind: 'year', label: thisYear, unlocksAt: periodBounds(thisYear).to });
    }
    months.delete(current);
    const recaps = [...months.keys()].sort().reverse().map(period => {
        const bounds = periodBounds(period);
        const summary = summarizeRange(model, bounds);
        return {
            period,
            kind: 'month',
            label: periodLabel(bounds),
            songs: summary.totals.songs,
            people: summary.totals.people,
            albumId: topAlbum(model, bounds)
        };
    });

    const years = [...new Set(recaps.map(recap => recap.period.slice(0, 4)))].filter(year => year !== thisYear).sort().reverse().map(year => {
        const bounds = periodBounds(year);
        const summary = summarizeRange(model, bounds);
        return {
            period: year,
            kind: 'year',
            label: year,
            songs: summary.totals.songs,
            people: summary.totals.people,
            albumId: topAlbum(model, bounds)
        };
    });

    return {
        firstYear: RECAP_FIRST_YEAR,
        years,
        months: recaps,
        upcoming: upcoming.filter(entry => entry.unlocksAt > new Date(RECAP_FIRST_YEAR, 0, 1).getTime() && periodBounds(entry.period).year >= RECAP_FIRST_YEAR)
    };
}

/** The album requested most in a range - the recap's cover and colors. */
function topAlbum(model, range) {
    const counts = countBy(model.requests.filter(request => inRange(request.at, range)), request => request.track.albumId);
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
}

/**
 * Whether a period has a recap to open: one recaps cover, and over. A recap
 * is the look back at a finished month or year, so nobody - the streamer
 * included - gets to see one early.
 */
function recapPeriod(period, now) {
    const bounds = periodBounds(period);
    if (!bounds || bounds.year < RECAP_FIRST_YEAR || bounds.to > now) return null;
    return bounds;
}

/** Whether a period's recap is still locked because it is not over yet. */
function recapLocked(period, now = Date.now()) {
    const bounds = periodBounds(period);
    return Boolean(bounds && bounds.year >= RECAP_FIRST_YEAR && bounds.to > now);
}

/**
 * The channel's recap for a month or a year: the stats for it, plus the
 * stories that only make sense looking back.
 */
function getRecap(period, now = Date.now()) {
    const model = cachedModel();
    const bounds = recapPeriod(period, now);
    if (!bounds) return null;

    const summary = summarizeRange(model, bounds);
    const requests = model.requests.filter(request => inRange(request.at, bounds));
    const heard = model.heard.filter(song => song.inStream && inRange(song.at, bounds));
    const streams = model.streams.filter(stream => stream.end >= bounds.from && stream.start < bounds.to);

    // Everyone who asked this period, most songs first; a tie goes to who
    // asked first.
    const credits = [];
    const byKey = new Map();
    for (const request of requests) {
        const known = byKey.get(request.key);
        if (known) {
            known.songs += 1;
            continue;
        }
        const person = model.people.get(request.key);
        const entry = {
            name: nameOf(model, request.key),
            ticket: person?.ticket ?? null,
            isNew: Boolean(person && inRange(person.firstAt, bounds)),
            song: songOf(request.track),
            songs: 1
        };
        byKey.set(request.key, entry);
        credits.push(entry);
    }
    credits.sort((a, b) => b.songs - a.songs);

    // Artists heard on the channel for the first time this period.
    const before = new Set();
    for (const request of model.requests) {
        if (request.at >= bounds.from) break;
        for (const artist of request.track.artists || []) before.add(artist.id || artist.name);
    }
    const debuts = [];
    const debutIds = new Set();
    for (const request of requests) {
        for (const artist of request.track.artists || []) {
            const id = artist.id || artist.name;
            if (before.has(id) || debutIds.has(id)) continue;
            debutIds.add(id);
            debuts.push({ id, name: artist.name, by: nameOf(model, request.key), key: request.key, at: request.at, albumId: request.track.albumId || null });
        }
    }

    const busiest = [...summary.streams].sort((a, b) => b.people - a.people || b.queued - a.queued)[0] || null;

    // Who first brought each top artist to the channel, ever.
    const artistCards = summary.topArtists.slice(0, 5).map(artist => {
        const id = artist.id || artist.name;
        const first = model.requests.find(request => (request.track.artists || []).some(a => (a.id || a.name) === id));
        return { ...artist, firstBy: first ? nameOf(model, first.key) : null };
    });
    const twins = twinsOf(model, requests).slice(0, 1).map(({ keys, ...pair }) => pair)[0] || null;

    // The streamer's own music: what they played, skipped, and kept.
    const own = heard.filter(song => !song.key);
    const chat = heard.filter(song => song.key);
    const ownPlays = [...countBy(own, song => trackKey(song.track))].sort((a, b) => b[1] - a[1])[0];
    const ownTop = ownPlays && ownPlays[1] >= 3 ? { ...songOf(own.find(song => trackKey(song.track) === ownPlays[0]).track), times: ownPlays[1] } : null;
    const contexts = [...countBy(own.filter(song => song.context?.type === 'playlist'), song => song.context.uri)].sort((a, b) => b[1] - a[1]);

    // The year drawn as threads: one per song heard on stream.
    const threads = heard.map(song => {
        const date = new Date(song.at);
        return {
            day: Math.floor((song.at - bounds.from) / (24 * 60 * 60 * 1000)),
            minute: date.getHours() * 60 + date.getMinutes(),
            playedMs: song.playedMs,
            chat: Boolean(song.key),
            albumId: song.track.albumId || null
        };
    });

    const months = bounds.kind === 'year'
        ? Array.from({ length: 12 }, (_, month) => {
            const range = { from: new Date(bounds.year, month, 1).getTime(), to: new Date(bounds.year, month + 1, 1).getTime() };
            return { month, songs: model.requests.filter(request => inRange(request.at, range)).length };
        })
        : null;

    return {
        period,
        kind: bounds.kind,
        label: periodLabel(bounds),
        days: Math.round((bounds.to - bounds.from) / (24 * 60 * 60 * 1000)),
        albumId: topAlbum(model, bounds),
        ...summary,
        credits,
        newFaces: credits.filter(credit => credit.isNew),
        returning: summary.people.filter(person => person.returning).map(person => person.name),
        debuts: { count: debuts.length, some: debuts.slice(0, 12) },
        busiest,
        artistCards,
        twins,
        year: musicYear(summary.music),
        asks: asksIn(model, bounds),
        effects: effectChanges(model, bounds),
        crowd: biggestCrowd(model, bounds, summary.streams),
        first: requests[0] ? { ...songOf(requests[0].track), by: nameOf(model, requests[0].key), at: requests[0].at } : null,
        last: requests.at(-1) ? { ...songOf(requests.at(-1).track), by: nameOf(model, requests.at(-1).key), at: requests.at(-1).at } : null,
        streamer: {
            ownSongs: own.length,
            ownMinutes: minutes(own.reduce((sum, song) => sum + song.playedMs, 0)),
            chatSongs: chat.length,
            mostPlayed: ownTop,
            topPlaylist: contexts[0] ? { uri: contexts[0][0], share: own.length ? contexts[0][1] / own.length : 0 } : null,
            shuffleShare: own.length ? own.filter(song => song.shuffle === true).length / own.length : null
        },
        threads,
        months
    };
}

/** One viewer's recap for a month or a year. */
function getViewerRecap(period, query, now = Date.now()) {
    const model = cachedModel();
    const bounds = recapPeriod(period, now);
    const person = findPerson(model, query);
    if (!bounds || !person) return null;

    const requests = model.requests.filter(request => request.key === person.key && inRange(request.at, bounds));
    if (!requests.length) return null;

    const streams = model.streams.filter(stream => stream.end >= bounds.from && stream.start < bounds.to);
    const attended = new Set(requests
        .map(request => streams.find(s => request.at >= s.start - 60000 && request.at <= s.end + 60000)?.id)
        .filter(Boolean));
    const heard = model.heard.filter(song => song.key === person.key && song.inStream && inRange(song.at, bounds));

    const artistAlbum = new Map();
    for (const request of requests) for (const name of artistNames(request.track)) if (!artistAlbum.has(name)) artistAlbum.set(name, request.track.albumId || null);
    const artists = [...countBy(requests.flatMap(request => artistNames(request.track)), name => name)]
        .sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, count]) => ({ name, count, albumId: artistAlbum.get(name) }));
    const byTrack = new Map();
    for (const request of requests) {
        const key = trackKey(request.track);
        const entry = byTrack.get(key) || { ...songOf(request.track), count: 0 };
        entry.count += 1;
        byTrack.set(key, entry);
    }
    const topSongs = [...byTrack.values()].sort((a, b) => b.count - a.count).slice(0, 5);
    // Their twin is looked for among everyone who asked this period.
    const everyone = model.requests.filter(request => inRange(request.at, bounds));
    const twinPair = twinsOf(model, everyone).find(pair => pair.keys.includes(person.key)) || null;
    const twin = twinPair ? {
        name: twinPair.names[twinPair.keys[0] === person.key ? 1 : 0],
        shared: twinPair.shared,
        artists: twinPair.artists
    } : null;
    const music = musicOf(requests.map(request => request.track), requests.map(request => request.at));
    const brought = artistsBroughtBy(model, person.key, bounds.to).filter(entry => inRange(entry.at, bounds));

    return {
        period,
        kind: bounds.kind,
        label: periodLabel(bounds),
        name: person.name,
        ticket: person.ticket,
        people: model.people.size,
        firstEver: { at: person.firstAt, ...songOf(person.firstRequest?.track) },
        firstInPeriod: { at: requests[0].at, ...songOf(requests[0].track) },
        songs: requests.length,
        minutes: heard.length ? minutes(heard.reduce((sum, song) => sum + song.playedMs, 0)) : minutes(requests.reduce((sum, r) => sum + (r.track.durationMs || 0), 0)),
        minutesEstimated: !heard.length,
        streams: attended.size,
        streamsInPeriod: streams.length,
        covers: [...new Set(requests.map(request => request.track.albumId).filter(Boolean))].slice(0, 30),
        list: requests.map(request => songOf(request.track)),
        artists,
        topSongs,
        topAlbums: topAlbumsOf(requests, 3),
        artistCount: new Set(requests.flatMap(request => artistNames(request.track))).size,
        hours: hoursOf(requests),
        year: musicYear(music),
        twin,
        effects: effectChanges(model, bounds, person.key),
        brought: brought.slice(0, 5),
        music,
        personas: personasFor(model, person.key, requests, streams, bounds)
    };
}

module.exports = {
    prepare,
    peopleIn,
    getStats,
    getViewer,
    listRecaps,
    getRecap,
    getViewerRecap,
    recapLocked,
    clearCache,
    // For tests.
    buildModel,
    summarizeRange,
    personasFor,
    periodBounds,
    RECAP_FIRST_YEAR,
    MIN_FOR_PERSONA
};

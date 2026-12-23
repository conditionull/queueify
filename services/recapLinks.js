const fs = require('fs');
const path = require('path');

/**
 * Each viewer's yearly recap at a link of its own for 14 days, so they can
 * open it on their phone: `!recap` in chat gives it to them.
 *
 * Once a year is over, Queueify uploads every viewer's recap for it in one
 * go to the recap links service (cloud/recap-links), with nothing for the
 * streamer to do. The streamer's Twitch login proves which channel it is;
 * the service asks Twitch about it and keeps nothing of it. The request log
 * itself never leaves this computer - only the finished recaps do, and the
 * service deletes them after 14 days.
 *
 * Turning "Share viewer recaps as links" off takes the links down early.
 */

// The service the maintainer runs (cloud/recap-links). Every copy of
// Queueify shares with this one.
const SERVICE_URL = 'https://queueify-recaps.queueify-recap-links.workers.dev';
const DAYS = 14;
const TICK_MS = 60 * 60 * 1000;

// QUEUEIFY_RECAP_LINKS_URL points tests and local trials elsewhere. Set it
// empty to share with nothing.
const serviceUrl = () => (process.env.QUEUEIFY_RECAP_LINKS_URL ?? SERVICE_URL).replace(/\/+$/, '');

function stateFile() {
    return require('../core/paths').dataFile('recap-links.json');
}

function read() {
    try {
        const parsed = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

function write(all) {
    try {
        // Written whole, then swapped in, so a crash halfway keeps the old file.
        const file = stateFile();
        fs.writeFileSync(`${file}.tmp`, JSON.stringify(all, null, 2));
        fs.renameSync(`${file}.tmp`, file);
    } catch (err) {
        console.warn('Could not save the recap links:', err.message);
    }
}

// The first year with recaps (services/insights.js).
const FIRST_YEAR = 2027;
// The most parts the service takes from one channel, about 1,500 viewers.
const MAX_PARTS = 10;
// The longest one viewer's recap can be, as the service counts it.
const MAX_LINE = 64 * 1024;

/**
 * The year whose links can go up: last year, any time this year. Its 14 days
 * start whenever they first go up - the first time Queueify runs after the
 * year ends - not on January 1. Null before the first year with recaps.
 */
function dueYear(now = Date.now()) {
    const year = new Date(now).getFullYear() - 1;
    return year >= FIRST_YEAR ? String(year) : null;
}

// An upload that broke partway carries on this soon.
const RESUME_MS = 5 * 60 * 1000;
const withoutPartial = ({ partial, ...rest }) => rest;

const isOver = (entry, now) => Boolean(entry.over || (entry.expiresAt && now >= entry.expiresAt));

/** Every album a recap shows a cover for. */
function albumIdsIn(recap) {
    const ids = new Set();
    JSON.stringify(recap, (key, value) => {
        if ((key === 'albumId' || key === 'hero') && typeof value === 'string') ids.add(value);
        if (key === 'covers' && Array.isArray(value)) value.forEach(id => typeof id === 'string' && ids.add(id));
        return value;
    });
    return [...ids];
}

// Recaps go up in parts of about this size (roughly 150 viewers), so each
// request stays within the CPU time Cloudflare's free plan allows.
const PART_SIZE = 2 * 1024 * 1024;

/**
 * One line per viewer, sorted by login: their login, a tab, then their recap
 * and the covers it shows.
 */
// The recap links service refuses these characters anywhere in a recap, so no
// text in one can ever become HTML on the phone page. A song or name that has
// one gets the typographic lookalike instead, which reads the same.
// A backslash too: the service refuses any, so no JSON escape can hide one of
// the others. Control characters become spaces for the same reason (JSON
// writes them as escapes), and a broken surrogate pair becomes \uFFFD.
const LOOKALIKES = { '<': '\u2039', '>': '\u203A', '"': '\u201D', '`': '\u2018', '\\': '\u29F5' };
function plainText(value) {
    if (typeof value === 'string') {
        return value.toWellFormed().replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[<>"`\\]/g, ch => LOOKALIKES[ch]);
    }
    if (Array.isArray(value)) return value.map(plainText);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, inner]) => [plainText(key), plainText(inner)]));
    }
    return value;
}

async function buildUpload(year, { insights = require('./insights'), getAlbums = require('../spotify').getAlbums, now = Date.now() } = {}) {
    // That year's log, its song details, and its twins searched a slice at a
    // time: the viewer recaps below are then quick.
    if (insights.prepareRecap) await insights.prepareRecap(String(year), now);
    else await insights.prepare();
    const viewers = [];
    const ids = new Set();
    for (const { key, login, lastAt } of insights.peopleIn(year, now)) {
        // A turn for everything else between viewers: this runs on the first
        // start of a year, often with a stream going, and a channel with
        // thousands of viewers must not hold up chat and the overlay meanwhile.
        await new Promise(resolve => setImmediate(resolve));
        const full = insights.getViewerRecap(year, key, now);
        if (!full) continue;
        // Every song they asked for: no slide shows it, and it's most of the size.
        const { list, ...recap } = full;
        const albums = albumIdsIn(recap);
        albums.forEach(id => ids.add(id));
        viewers.push({ key, login, lastAt, recap, albums });
    }
    let covers = {};
    try {
        covers = await getAlbums([...ids]);
    } catch (err) {
        // Without covers the recap shows drawn ones instead.
        console.warn('Could not get album covers for the recap links:', err.message);
    }
    // A login somebody gave up and somebody else took later: the link goes to
    // whoever has it now, who queued last.
    const byLogin = new Map();
    for (const viewer of viewers) {
        const held = byLogin.get(viewer.login);
        if (!held || viewer.lastAt > held.lastAt) byLogin.set(viewer.login, viewer);
    }
    const kept = [...byLogin.values()].sort((a, b) => (a.login < b.login ? -1 : 1));
    const lines = kept.map(viewer => {
        const albums = Object.fromEntries(viewer.albums.filter(id => covers[id]).map(id => [id, covers[id]]));
        return { login: viewer.login, text: `${viewer.login}\t${JSON.stringify(plainText({ recap: viewer.recap, albums }))}` };
    // The service refuses an upload with a line over 64 KB; a real recap is
    // about 15 KB at most. One that somehow isn't stays on the Stats page.
    }).filter(line => Buffer.byteLength(line.text) <= MAX_LINE);
    return { lines, viewers: kept.map(({ key, login }) => ({ key, login })) };
}

/** Sorted lines into parts of at most PART_SIZE bytes. */
function splitParts(lines, size = PART_SIZE) {
    const parts = [];
    let current = [], bytes = 0;
    for (const line of lines) {
        const length = Buffer.byteLength(line.text) + 1;
        if (current.length && bytes + length > size) {
            parts.push(current);
            current = [];
            bytes = 0;
        }
        current.push(line);
        bytes += length;
    }
    if (current.length) parts.push(current);
    return parts;
}

function twitchToken() {
    return require('../twitch-token-store').loadToken().access_token;
}

/**
 * Uploads, or takes down, whatever is due. Returns what it did, for tests and
 * the log. Safe to call often: it only acts when something changed.
 */

async function sync({ state, now = Date.now(), fetchImpl = fetch, build = buildUpload, token = twitchToken, log = console.log, parts: split = splitParts } = {}) {
    const base = serviceUrl();
    const year = dueYear(now);
    if (!base || !year) return 'idle';
    const all = read();
    const entry = all[year] || {};

    if (!state?.recapLinks) {
        if (!entry.token || entry.removed) return 'off';
        const response = await fetchImpl(`${base}/api/upload/${year}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token()}` } });
        if (!response.ok) return 'off';
        all[year] = { ...entry, removed: now };
        write(all);
        log(`  ♪ The ${year} recap links were taken down.`);
        return 'removed';
    }

    // Its 14 days are up: the links are gone for good, the recaps stay here.
    if (isOver(entry, now)) return 'expired';
    // Links from before each viewer got their own signed link need going up
    // again: the old ones opened anyone's recap.
    if (entry.token && entry.key && !entry.removed) return 'shared';
    if (entry.tooMany || entry.none) return entry.none ? 'nobody' : 'too-many';
    if (entry.retryAt && now < entry.retryAt) return 'waiting';

    const { lines, viewers } = await build(year, { now });
    if (!viewers.length) {
        all[year] = { none: true, checkedAt: now };
        write(all);
        return 'nobody';
    }
    const parts = split(lines);
    if (parts.length > MAX_PARTS) {
        all[year] = { tooMany: true, checkedAt: now };
        write(all);
        log(`  ♪ ${viewers.length} viewers is too many for recap links. Their recaps are on the Stats page.`);
        return 'too-many';
    }
    const firsts = parts.map(part => part[0].login);
    // An upload cut off partway carries on from the part that failed, as long
    // as it's still the same upload: the year is over, so it normally is.
    const resume = entry.partial && entry.partial.parts === parts.length
        && JSON.stringify(entry.partial.firsts) === JSON.stringify(firsts) ? entry.partial : null;
    const progress = resume ? { ...resume } : { parts: parts.length, firsts, next: 0 };
    let response, answer;
    // In order: the first part makes the links the others join. A part that
    // fails stops it, and the upload carries on from there a little later.
    while (progress.next < parts.length) {
        const part = progress.next;
        const head = parts.length > 1 ? { period: year, part, parts: parts.length, firsts } : { period: year };
        response = await fetchImpl(`${base}/api/upload`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'text/plain; charset=utf-8' },
            body: [JSON.stringify(head), ...parts[part].map(line => line.text)].join('\n')
        });
        answer = await response.json().catch(() => ({}));
        // Already written: an earlier try got through but its answer was lost.
        const already = response.status === 409 && answer.error === 'duplicate';
        if (!response.ok && !already) break;
        if (response.ok && answer.token) {
            progress.token = answer.token;
            // A key that isn't the service's 32 random bytes would make links that never open.
            if (answer.key && /^[A-Za-z0-9_-]{43}$/.test(answer.key)) progress.key = answer.key;
            // From how long the service says is left, by this computer's clock.
            progress.expiresAt = now + (Number(answer.expiresIn) || DAYS * 24 * 60 * 60 * 1000);
        }
        progress.next += 1;
    }
    if (progress.next < parts.length) {
        if (response.status === 503 && answer.error === 'limit') {
            all[year] = { ...withoutPartial(entry), ...(progress.next > 0 ? { partial: progress } : {}), limit: true, retryAt: answer.resetAt };
            write(all);
            log(`  ♪ Cloudflare's free daily limit for recap links was reached. Queueify tries again tomorrow.`);
            return 'limit';
        }
        if (response.status === 403) {
            // Not Queueify's own Twitch app, or a channel the service turned
            // away: it won't take recaps from it. Tried again a day later, in
            // case that's changed.
            all[year] = { ...withoutPartial(entry), refused: answer.error || 'refused', retryAt: now + 24 * 60 * 60 * 1000 };
            write(all);
            log(answer.error === 'blocked'
                ? '  ♪ The recap links service has turned this channel away. Your recaps are still on the Stats page.'
                : '  ♪ Recap links only work with Queueify\'s own Twitch app. Your recaps are still on the Stats page.');
            return 'refused';
        }
        if (response.status === 413 && answer.error === 'too-many-parts') {
            // Channels that aren't affiliates or partners get fewer parts.
            all[year] = { ...withoutPartial(entry), tooMany: true, checkedAt: now };
            write(all);
            log(`  ♪ Recap links for over ${answer.most * 150} viewers need an affiliate or partner channel. Their recaps are on the Stats page.`);
            return 'too-many';
        }
        if (response.status === 410) {
            // The service already ran this channel's 14 days for the year.
            all[year] = { ...withoutPartial(entry), over: true };
            write(all);
            return 'expired';
        }
        if (response.status === 429 && answer.retryAt) {
            all[year] = { ...withoutPartial(entry), retryAt: answer.retryAt };
            write(all);
            return 'waiting';
        }
        if (response.status === 409 && answer.error === 'start-over') {
            // Too long since the first part: the next try starts from it.
            all[year] = { ...withoutPartial(entry), retryAt: now + TICK_MS };
            write(all);
            return 'failed';
        }
        // Started but not finished: carry on soon, before anything else is
        // due. Not started: try again in an hour.
        all[year] = progress.next > 0
            ? { ...withoutPartial(entry), partial: progress, error: answer.error || `HTTP ${response.status}`, retryAt: now + RESUME_MS }
            : { ...withoutPartial(entry), error: answer.error || `HTTP ${response.status}`, retryAt: now + TICK_MS };
        write(all);
        return 'failed';
    }
    all[year] = {
        token: progress.token,
        // Signs each viewer's own link. Kept on this computer and the service.
        key: progress.key,
        expiresAt: progress.expiresAt,
        uploadedAt: now,
        viewers: Object.fromEntries(viewers.map(viewer => [viewer.key, viewer.login]))
    };
    write(all);
    log(`  ♪ ${viewers.length} viewer recaps for ${year} are up. Viewers type !recap for their link.`);
    return 'uploaded';
}

/**
 * What `!recap` says to a viewer. `userId` and `login` are theirs, from
 * chat. Returns [message key, values].
 */
function answerFor({ userId, login, state, now = Date.now() }) {
    const year = dueYear(now);
    const values = { username: login, year: year || String(new Date(now).getFullYear()) };
    if (!year) return ['recaps.notYet', values];
    if (!state?.recapLinks || !serviceUrl()) return ['recaps.off', values];
    const entry = read()[year];
    if (!entry) return ['recaps.soon', values];
    if (entry.none) return ['recaps.none', values];
    if (entry.tooMany) return ['recaps.tooMany', values];
    if (entry.removed) return ['recaps.off', values];
    if (isOver(entry, now)) return ['recaps.expired', values];
    if (entry.refused) return ['recaps.off', values];
    if (!entry.token || !entry.key) return [entry.limit ? 'recaps.limit' : 'recaps.soon', values];
    const lower = String(login).toLowerCase();
    const linkLogin = (userId && entry.viewers?.[`u:${userId}`]) || entry.viewers?.[`l:${lower}`]
        || Object.values(entry.viewers || {}).find(name => name === lower);
    if (!linkLogin) return ['recaps.none', values];
    const days = Math.max(1, Math.ceil((entry.expiresAt - now) / (24 * 60 * 60 * 1000)));
    return ['recaps.link', { ...values, url: linkFor(entry, linkLogin), days }];
}

/**
 * A viewer's own link: the links' id, their login, and HMAC(key, login), so
 * changing the name in it opens nobody else's recap. The service checks it.
 */
function linkFor(entry, login) {
    // The same message the service signs: a version, the links' id, the login.
    const sig = require('crypto').createHmac('sha256', Buffer.from(entry.key, 'base64url')).update(`queueify-recap-v1:${entry.token}:${login}`).digest('base64url').slice(0, 22);
    return `${serviceUrl()}/r/#${entry.token}/${login}/${sig}`;
}

function start(state) {
    const tick = () => sync({ state }).catch(err => console.warn('Could not share the recap links:', err.message));
    tick();
    setInterval(tick, TICK_MS).unref?.();
}

module.exports = { sync, answerFor, buildUpload, plainText, linkFor, splitParts, dueYear, albumIdsIn, start, serviceUrl, DAYS, MAX_PARTS };

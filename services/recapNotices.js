const fs = require('fs');
const path = require('path');

/**
 * Telling the streamer a recap is ready: in chat, in the terminal, and on the
 * dashboard, once a month or a year is over.
 *
 * Chat only hears it while the stream is live, ten minutes in - said into an
 * offline chat, nobody would read it, and right at the start the streamer is
 * busy going live. It is said on at most three days, and the terminal prints
 * it on three days too. It stops early once the streamer has seen it, which
 * is any of: opening the recap, dismissing it on the dashboard, or answering
 * "yes" in chat. Only the streamer's own "yes" counts, and only soon after
 * the bot asked, so a viewer cannot dismiss it and a "yes" said hours later
 * about something else does not either.
 *
 * Read from disk on every call, never kept, like the rest of what a user can
 * change while the bot runs.
 */

const DAYS = 3;
const TICK_MS = 60 * 1000;
const LIVE_FOR_MS = 10 * 60 * 1000;
const YES_WINDOW_MS = 30 * 60 * 1000;
// A month that finished longer ago than this is not news: a first install in
// the middle of a year should not open by announcing an old month. Last
// year's recap stays news all through this year, so a streamer who first runs
// Queueify in March still hears about it.
const NEWS_FOR_MS = 31 * 24 * 60 * 60 * 1000;
// How long the dashboard keeps offering one that was never opened.
const DASHBOARD_FOR_MS = 14 * 24 * 60 * 60 * 1000;

function noticesFile() {
    return require('../core/paths').dataFile('recap-notices.json');
}

function read() {
    try {
        const parsed = JSON.parse(fs.readFileSync(noticesFile(), 'utf8'));
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

function write(all) {
    try {
        // Written whole, then swapped in: a crash halfway leaves the old file,
        // not half a file that would start the reminders over.
        const file = noticesFile();
        fs.writeFileSync(`${file}.tmp`, JSON.stringify(all, null, 2));
        fs.renameSync(`${file}.tmp`, file);
    } catch (err) {
        console.warn('Could not save the recap notices:', err.message);
    }
}

/** The local calendar day a time falls on, which is what "three days" counts. */
const dayOf = at => {
    const d = new Date(at);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * Which finished recaps are news on this day, worked out once a day.
 *
 * This is asked every minute, and the answer needs this year's log read and
 * rebuilt: on a big channel that held everything up for seconds, every
 * minute of every stream.
 * Only finished months and years count, and what a stream adds goes into the
 * month still running, so the answer only changes with the day. It is
 * worked out again sooner if the log was replaced rather than added to, or
 * the stats were thrown away (services/insights.js clearCache).
 */
let newsCache = { key: null, size: 0, fresh: null };

function logIdentity(now) {
    // This year's file: finished years only change through their summaries,
    // which insights.cacheGeneration and the day already cover.
    const history = require('./history');
    const file = history.fileOf(history.currentYear(now));
    try {
        const size = fs.statSync(file).size;
        const head = Buffer.alloc(Math.min(size, 256));
        const fd = fs.openSync(file, 'r');
        try {
            fs.readSync(fd, head, 0, head.length, 0);
        } finally {
            fs.closeSync(fd);
        }
        return { head: head.toString('utf8').split('\n')[0], size };
    } catch {
        return { head: '', size: 0 };
    }
}

function newsOn(now) {
    const insights = require('./insights');
    const log = logIdentity(now);
    const key = `${dayOf(now)}|${insights.cacheGeneration()}|${log.head}`;
    if (newsCache.key === key && log.size >= newsCache.size) return newsCache.fresh;

    const list = insights.listRecaps(now);
    const fresh = [list.months[0], list.years[0]]
        .filter(Boolean)
        .filter(recap => recap.songs > 0)
        .filter(recap => recap.kind === 'year'
            ? insights.periodBounds(recap.period).year === new Date(now).getFullYear() - 1
            : now - insights.periodBounds(recap.period).to < NEWS_FOR_MS);
    newsCache = { key, size: log.size, fresh };
    return fresh;
}

/**
 * The recaps that are news now: the newest finished month, and the newest
 * finished year, if they ended lately and have any requests in them. Each is
 * written down the first time it is seen, which is when its three days start.
 */
function ready(now = Date.now()) {
    const fresh = newsOn(now);

    const all = read();
    let changed = false;
    for (const recap of fresh) {
        // A record edited or damaged by hand is filled in, not thrown on.
        const held = all[recap.period];
        if (held && typeof held === 'object') {
            const before = JSON.stringify(held);
            for (const days of ['chatDays', 'terminalDays']) if (!Array.isArray(held[days])) held[days] = [];
            if (typeof held.label !== 'string') held.label = `${recap.label} recap`;
            if (!Number.isFinite(held.readyAt)) held.readyAt = now;
            if (JSON.stringify(held) !== before) changed = true;
        }
        if (!held || typeof held !== 'object') {
            all[recap.period] = { label: `${recap.label} recap`, kind: recap.kind, readyAt: now, chatDays: [], terminalDays: [] };
            changed = true;
        }
    }
    if (changed) write(all);
    return fresh.map(recap => ({ period: recap.period, ...all[recap.period] }));
}

/** The ones the streamer has not seen yet. */
function unseen(now = Date.now()) {
    return ready(now).filter(notice => !notice.seenAt);
}

/** What the dashboard offers: unseen, and not left for weeks. */
function forDashboard(now = Date.now()) {
    return unseen(now)
        .filter(notice => now - notice.readyAt < DASHBOARD_FOR_MS)
        .map(({ period, label, kind }) => ({ period, label: label.replace(/ recap$/, ''), kind }));
}

/** "your November 2027 recap" or "your December 2027 and 2027 recaps". */
function names(notices) {
    const labels = notices.map(notice => notice.label.replace(/ recap$/, ''));
    if (labels.length === 1) return `${labels[0]} recap is`;
    return `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)} recaps are`;
}

/**
 * Marks recaps seen. `period` null marks every one waiting. Returns whether
 * anything changed.
 */
function markSeen(period = null, how = 'dashboard', now = Date.now()) {
    const all = read();
    let changed = false;
    for (const [key, notice] of Object.entries(all)) {
        if (notice.seenAt || (period && key !== period)) continue;
        notice.seenAt = now;
        notice.seenHow = how;
        changed = true;
    }
    if (changed) write(all);
    return changed;
}

function createRecapNotices({ say, log = console.log, isLive, liveSince, now = Date.now, broadcaster = () => process.env.TWITCH_BROADCASTER_USERNAME }) {
    // When the bot last asked is kept in the file with everything else, so a
    // restart right after asking still takes the streamer's "yes".

    /** Says and prints what is due. Returns what it did, for tests. */
    function tick() {
        const at = now();
        const today = dayOf(at);
        const waiting = unseen(at);
        const done = { chat: null, terminal: null };
        if (!waiting.length) return done;

        const all = read();
        const forTerminal = waiting.filter(n => !n.terminalDays.includes(today) && n.terminalDays.length < DAYS);
        if (forTerminal.length) {
            const text = `Your ${names(forTerminal)} ready. Open it from Stats on the dashboard.`;
            log(`\n  ♪ ${text}\n`);
            for (const notice of forTerminal) all[notice.period].terminalDays.push(today);
            done.terminal = text;
        }

        const since = liveSince();
        const forChat = waiting.filter(n => !n.chatDays.includes(today) && n.chatDays.length < DAYS);
        // Bot replies off, or this message switched off: the window and the
        // dashboard still say it, and chat hears it if replies come back on.
        const mayTellChat = require('./replies').allowed('recaps.ready', undefined, { reply: false });
        if (mayTellChat && forChat.length && isLive() && since && at - since >= LIVE_FOR_MS) {
            const { message } = require('./messages');
            const text = message('recaps.ready', { username: broadcaster() || '', recaps: names(forChat) });
            if (text) {
                for (const notice of forChat) {
                    all[notice.period].chatDays.push(today);
                    all[notice.period].askedAt = at;
                }
                done.chat = text;
                // A message Twitch refused was never read: that day doesn't count.
                Promise.resolve(say(text)).then(sent => {
                    if (sent !== false) return;
                    const now = read();
                    for (const notice of forChat) {
                        const days = now[notice.period]?.chatDays;
                        if (days) days.splice(days.lastIndexOf(today), 1);
                        if (now[notice.period]) delete now[notice.period].askedAt;
                    }
                    write(now);
                });
            }
        }

        if (done.chat || done.terminal) write(all);
        return done;
    }

    /**
     * A chat message, for the streamer's "yes". Returns the reply to say, or
     * null when it was not an answer to the bot.
     */
    function noteChat(username, text) {
        const at = now();
        if (String(username).toLowerCase() !== String(broadcaster() || '').toLowerCase()) return null;
        if (!/^\s*yes\b/i.test(text)) return null;
        const askedAt = Math.max(0, ...unseen(at).map(notice => notice.askedAt || 0));
        if (!askedAt || at - askedAt > YES_WINDOW_MS) return null;
        if (!markSeen(null, 'chat', at)) return null;
        const { message } = require('./messages');
        return message('recaps.seen', { username });
    }

    return { tick, noteChat };
}

/** Whether newsOn has today's answer already. */
function isWorkedOut(now) {
    const log = logIdentity(now);
    return newsCache.key === `${dayOf(now)}|${require('./insights').cacheGeneration()}|${log.head}` && log.size >= newsCache.size;
}

/** The reply to "yes", unless it or every reply is switched off. */
function sayThanks(say, reply) {
    if (require('./replies').allowed('recaps.seen')) say(reply);
}

/** Starts it for the bot's chat client. */
function start(client) {
    const streamLog = require('./streamLog');
    const channel = () => client.getChannels()[0] || `#${process.env.TWITCH_BROADCASTER_USERNAME}`;
    const say = text => Promise.resolve(client.say(channel(), text)).then(() => true, err => {
        console.warn('Could not say the recap is ready:', err?.message || err);
        return false;
    });
    const notices = createRecapNotices({ say, isLive: streamLog.isLive, liveSince: streamLog.liveSince });

    const tick = async () => {
        try {
            // Once a day the answer is worked out from this year's log. Read
            // a slice at a time first, so chat never waits for it.
            const now = Date.now();
            if (!isWorkedOut(now)) await require('./insights').prepareModel(new Date(now).getFullYear(), now);
            notices.tick();
        } catch (err) {
            console.warn('Could not check for a finished recap:', err.message);
        }
    };
    tick();
    setInterval(tick, TICK_MS).unref?.();
    return {
        noteChat(username, text) {
            const reply = notices.noteChat(username, text);
            if (reply) sayThanks(say, reply);
            return reply;
        }
    };
}

module.exports = { createRecapNotices, start, sayThanks, ready, unseen, forDashboard, markSeen, names, DAYS, TICK_MS };

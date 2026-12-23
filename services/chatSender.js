/**
 * Keeps the bot's chat messages inside Twitch's rate limits.
 *
 * Twitch's limits (https://dev.twitch.tv/docs/chat/#rate-limits): a bot that
 * is not the broadcaster, a moderator, or a VIP may send 20 messages per 30
 * seconds and 1 message per second per channel. Going over makes Twitch
 * ignore its messages for an hour. A broadcaster, moderator, or VIP bot may
 * send 100 per 30 seconds and is never locked out.
 *
 * A message is sent straight away when the limits allow it, so a quiet chat
 * sees no change. When they do not, it waits, and messages that pile up while
 * waiting go out together in one message: "@a song added · @b song added".
 * Everyone named is still pinged, nothing is dropped, and a burst of 40
 * requests costs a few messages instead of 40.
 *
 * Every caller of client.say goes through here, because the limit is per
 * account, not per feature.
 */

const WINDOW_MS = 30 * 1000;

// A little under Twitch's numbers: its clock and ours are not the same, and a
// message spends time on the wire. Being a second slow costs nothing; being a
// message over costs an hour.
const LIMITS = {
    regular: { perWindow: 18, gapMs: 1100 },
    privileged: { perWindow: 90, gapMs: 0 }
};

// "The message is limited to a maximum of 500 characters."
// https://dev.twitch.tv/docs/api/reference/#send-chat-message
const MAX_LENGTH = 500;
const JOINER = ' · ';

const channelKey = channel => '#' + String(channel || '').replace(/^#/, '').toLowerCase();

// Twitch commands (/me, /announce, ...) are not chat text and cannot be glued
// onto another message.
const bundleable = text => !/^[/.\\]/.test(text);

/** What the bot is in this channel, from the USERSTATE Twitch sent it. */
function standingIn(client, channel) {
    const key = channelKey(channel);
    const bot = String(client.getUsername?.() || '').toLowerCase();
    if (bot && key === '#' + bot) return 'broadcaster';

    const tags = client.userstate?.[key];
    if (!tags) return null;   // not joined yet: unknown
    const badges = tags.badges || {};
    if (badges.broadcaster) return 'broadcaster';
    if (tags.mod || badges.moderator || tags['user-type'] === 'mod') return 'moderator';
    if (badges.vip || tags.vip) return 'vip';
    return 'regular';
}

const isPrivileged = standing => standing === 'broadcaster' || standing === 'moderator' || standing === 'vip';

/**
 * Replaces client.say with one that paces and bundles. Returns the client.
 *
 * The promise each say returns settles when its message is actually sent:
 * resolved with what tmi.js resolved, or rejected with what it rejected, such
 * as 'Not connected to server.'.
 */
function pace(client, { now = Date.now, setTimer = setTimeout } = {}) {
    const send = client.say.bind(client);
    const channels = new Map();

    function slot(channel) {
        const key = channelKey(channel);
        if (!channels.has(key)) channels.set(key, { channel, waiting: [], sentAt: [], timer: null });
        return channels.get(key);
    }

    function waitFor(entry) {
        const limit = isPrivileged(standingIn(client, entry.channel)) ? LIMITS.privileged : LIMITS.regular;
        const at = now();
        entry.sentAt = entry.sentAt.filter(time => at - time < WINDOW_MS);

        let wait = 0;
        if (entry.sentAt.length >= limit.perWindow) {
            wait = entry.sentAt[entry.sentAt.length - limit.perWindow] + WINDOW_MS - at;
        }
        const last = entry.sentAt[entry.sentAt.length - 1];
        if (last !== undefined) wait = Math.max(wait, last + limit.gapMs - at);
        return Math.max(0, wait);
    }

    function flush(entry) {
        entry.timer = null;
        if (!entry.waiting.length) return;

        const wait = waitFor(entry);
        if (wait > 0) {
            entry.timer = setTimer(() => flush(entry), wait);
            entry.timer?.unref?.();
            return;
        }

        const batch = [entry.waiting.shift()];
        let text = batch[0].text;
        if (bundleable(text)) {
            while (entry.waiting.length && bundleable(entry.waiting[0].text)) {
                const joined = text + JOINER + entry.waiting[0].text;
                if (joined.length > MAX_LENGTH) break;
                text = joined;
                batch.push(entry.waiting.shift());
            }
        }

        // tmi.js splits a message of 500 or more into pieces it sends itself;
        // each piece counts against the limit.
        const pieces = Math.max(1, Math.ceil(text.length / (MAX_LENGTH - 1)));
        for (let i = 0; i < pieces; i++) entry.sentAt.push(now());

        let sending;
        try {
            sending = Promise.resolve(send(entry.channel, text));
        } catch (err) {
            sending = Promise.reject(err);
        }
        sending.then(
            result => batch.forEach(item => item.resolve(result)),
            err => batch.forEach(item => item.reject(err))
        );

        if (entry.waiting.length) flush(entry);
    }

    client.say = (channel, message) => new Promise((resolve, reject) => {
        const entry = slot(channel);
        entry.waiting.push({ text: String(message ?? ''), resolve, reject });
        if (!entry.timer) flush(entry);
    });

    return client;
}

/* ------------------------------------------------- telling the streamer */

let watched = null;

/** The words for a bot that is not a mod or VIP, or null when it is fine. */
function modHint(bot, standing) {
    if (standing !== 'regular') return null;
    return `The bot account ${bot} isn't a mod or VIP in your channel, so Twitch only lets it send 20 messages `
        + `every 30 seconds, and ignores it for an hour if it sends more. Type /mod ${bot} in your Twitch chat.`;
}

/**
 * Says once in the window, when the bot joins, if it is not a mod or VIP. The
 * dashboard asks `currentStanding` instead, which reads Twitch's latest
 * USERSTATE each time: Twitch sends one whenever the bot speaks, so modding it
 * clears the note without a restart.
 */
function watchStanding(client, { log = console.log } = {}) {
    watched = client;
    let told = false;
    client.on('join', (channel, username, self) => {
        if (!self || told) return;
        const hint = modHint(client.getUsername(), standingIn(client, channel));
        if (!hint) return;
        told = true;
        log(`\n  ${hint}\n`);
    });
}

/** For the dashboard: what the bot is in the channel right now, or null before it joins. */
function currentStanding() {
    if (!watched) return null;
    const channel = watched.getChannels?.()[0];
    if (!channel) return null;
    const standing = standingIn(watched, channel);
    if (!standing) return null;
    const bot = watched.getUsername();
    return { bot, channel: channel.replace(/^#/, ''), standing, hint: modHint(bot, standing) };
}

module.exports = {
    pace, standingIn, isPrivileged, watchStanding, currentStanding, modHint,
    LIMITS, WINDOW_MS, MAX_LENGTH, JOINER
};

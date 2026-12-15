const history = require('./history');

/**
 * When the stream goes live and when it ends, written to the history log.
 *
 * Two sources, and they overlap on purpose. EventSub says so as it happens,
 * but only while Queueify is running, and the bot is often started after going
 * live or closed before ending. So Twitch is also asked once per EventSub
 * session whether the channel is live right now.
 *
 * Twitch's `started_at` is what makes the two agree: the online seen at boot
 * and the one EventSub sends for the same broadcast carry the same time, so it
 * is written once. The ids are not used for this - Twitch's docs never say the
 * EventSub id and the Get Streams id are the same value.
 */

let last;

/** The newest stream event on disk, read once. */
function lastEvent() {
    if (last === undefined) {
        last = null;
        for (const event of history.readEvents()) {
            if (event.type === 'stream') last = event;
        }
    }
    return last;
}

function remember(event) {
    last = event;
}

function noteOnline({ startedAt, kind = null }) {
    const previous = lastEvent();
    if (previous?.state === 'online' && previous.startedAt === startedAt) return false;

    // A stream that ended while Queueify was closed never got its offline.
    // Close it before opening the next one, marked late: when it really ended
    // is not known, so the recaps end it at its last song instead.
    if (previous?.state === 'online') {
        const closing = { type: 'stream', state: 'offline', startedAt: previous.startedAt, kind: 'late' };
        history.recordStream(closing);
    }

    const event = { type: 'stream', state: 'online', startedAt, kind };
    history.recordStream(event);
    remember(event);
    return true;
}

function noteOffline({ late = false } = {}) {
    const previous = lastEvent();
    if (previous?.state !== 'online') return false;

    const event = { type: 'stream', state: 'offline', startedAt: previous.startedAt, kind: late ? 'late' : null };
    history.recordStream(event);
    remember(event);
    return true;
}

/**
 * Ask Twitch whether the channel is live and note the answer.
 * `twitchGet` is eventsub.js's helper: it resolves to the parsed body or throws.
 */
async function checkLive(broadcasterId, twitchGet) {
    const data = await twitchGet(`streams?user_id=${encodeURIComponent(broadcasterId)}`);
    const stream = Array.isArray(data?.data) ? data.data[0] : null;

    if (stream?.started_at) {
        const opened = noteOnline({ startedAt: stream.started_at, kind: stream.type ?? null });
        if (Number.isFinite(stream.viewer_count)) {
            history.recordViewers({ count: stream.viewer_count, startedAt: stream.started_at });
        }
        return opened;
    }
    return noteOffline({ late: true });
}

/** Whether the log has the stream as live right now. */
function isLive() {
    return lastEvent()?.state === 'online';
}

/** When the stream that is live now started, by Twitch's clock, or null. */
function liveSince() {
    const event = lastEvent();
    if (event?.state !== 'online') return null;
    const at = Date.parse(event.startedAt);
    return Number.isFinite(at) ? at : null;
}

// Asked again every few minutes: that is the viewer count over the stream,
// and it also closes a stream whose offline never arrived. Get Streams needs
// no scope, and this is a dozen calls an hour.
const CHECK_EVERY_MS = 5 * 60 * 1000;
let checking = null;

function keepChecking(broadcasterId, twitchGet) {
    if (checking?.broadcasterId === broadcasterId) return;
    stopChecking();
    const timer = setInterval(() => {
        checkLive(broadcasterId, twitchGet).catch(err => {
            console.warn('Could not check whether the stream is live:', err.message);
        });
    }, CHECK_EVERY_MS);
    timer.unref?.();
    checking = { broadcasterId, timer };
}

function stopChecking() {
    if (checking) clearInterval(checking.timer);
    checking = null;
}

/** For tests: forget what was read from disk. */
function reset() {
    last = undefined;
    stopChecking();
}

module.exports = { noteOnline, noteOffline, checkLive, isLive, liveSince, keepChecking, stopChecking, reset };

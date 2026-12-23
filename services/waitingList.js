/**
 * Requests that wait in Queueify until Spotify's queue has room.
 *
 * Spotify's queue holds a hundred songs, which its docs do not say. Tried on a
 * real account in December 2026: it answered yes to 120, kept the first 100,
 * and dropped the rest without an error. Those viewers would have been told
 * their song was added and never heard it. Its own app lists about eighty at a
 * time. So Spotify is given fifty requests at most. The rest wait here, in the
 * order they were asked for, and go in one at a time as songs play.
 *
 * Spotify only shows an app the next twenty songs, so the back of those fifty
 * is out of sight. Anything decided about it has to come from Queueify's own
 * lists, or wait until it comes into view (see settle).
 *
 * It only starts once IN_SPOTIFY requests are waiting. Until then every
 * request goes straight to Spotify, where the streamer can see and move it.
 *
 * These are kept apart from state.pendingQueue on purpose. That list is what
 * core/state.js lines up with Spotify's queue to work out whose song is
 * playing, so it may only ever hold songs Spotify has.
 */

const { sameTrack } = require('../core/sameTrack');

// Half of what Spotify holds: the rest is room for songs the streamer queues by
// hand, and all of them show in Spotify's app.
const IN_SPOTIFY = 50;
// What Spotify shows an app of its queue.
const IN_SIGHT = 20;
// Songs the streamer may have queued by hand between the last request and one
// Spotify never answered about. This many must be in view past the last
// request before that one counts as not there.
const PAST_THE_END = 5;
const TICK_MS = 3000;
const MAX_BACKOFF_MS = 60000;
// How many tries the song in front gets before the one behind it is tried.
const TRIES_BEFORE_NEXT = 5;

const heldIn = state => state.heldQueue || [];

/** Everything chat is waiting to hear, in order: in Spotify, then held here. */
const allWaiting = state => [...(state.pendingQueue || []), ...heldIn(state)];

/**
 * Whether a new request has to wait here. Anything held already means yes,
 * even with room in Spotify: going straight in would jump the line.
 */
function mustWait(state, room = IN_SPOTIFY) {
    return heldIn(state).length > 0 || (state.pendingQueue || []).length >= room;
}

/** Whether chat is already waiting to hear this song. */
function alreadyWaiting(state, track) {
    return allWaiting(state).some(item => sameTrack(item, track));
}

/**
 * How long until a request added behind everyone else's would start, not
 * counting what is left of the song on - or null when that is not known.
 * `queue` is Spotify's queue: the streamer's own songs in between are part of
 * the wait too, as far as Spotify shows them.
 */
function msAheadOfNext(state, queue) {
    if (!Array.isArray(queue)) return null;

    const pending = state.pendingQueue || [];
    const inSight = item => Number.isInteger(item.queueAt) && item.queueAt < queue.length;
    const hidden = pending.filter(item => !inSight(item));
    // Out of sight only makes sense behind a full view.
    if (hidden.length && queue.length < IN_SIGHT) return null;

    const shown = hidden.length ? queue : queue.slice(0, Math.max(-1, ...pending.map(item => item.queueAt)) + 1);
    const ahead = [...shown, ...hidden, ...heldIn(state)];
    if (ahead.some(item => !Number.isFinite(item.durationMs))) return null;
    return ahead.reduce((total, item) => total + item.durationMs, 0);
}

/**
 * Moves held requests into Spotify as room opens.
 *
 * `onLost(item)` is told about a song Spotify will not take at all.
 */
function createFeeder({ state, addToQueue, refusing, takeTurn, placeRequest, onLost = () => {}, room = IN_SPOTIFY, tickMs = TICK_MS }) {
    let failures = 0;
    // The front song, when it was the last thing refused.
    let refused = null;
    // The front song, once Spotify took the one behind it instead.
    let suspect = null;
    let feeding = false;
    let stopped = false;
    let timer = null;

    const hasRoom = () => (state.pendingQueue || []).length < room;

    /**
     * Where the requests end in the last read of Spotify's queue, or null when
     * that is further back than Spotify shows.
     */
    function endInSight() {
        const queue = state.lastSpotifyQueue;
        const places = (state.pendingQueue || []).map(item => (item.queueReadAt === state.lastSpotifyQueueAt ? item.queueAt : null));
        if (!Array.isArray(queue) || !places.every(Number.isInteger)) return null;

        const end = Math.max(-1, ...places) + 1;
        return queue.length < IN_SIGHT || queue.length - end >= PAST_THE_END ? end : null;
    }

    /**
     * A song Spotify never answered about: it may be in there or not, and
     * sending it again could play it twice. So nothing more is sent until a
     * read shows the end of the queue. Already playing by then, core/state.js
     * has taken it off the list. Resolves to whether it is settled.
     */
    async function settle(item) {
        const { placed, before } = await takeTurn(state);
        try {
            if (!before || !heldIn(state).includes(item)) return false;
            const end = endInSight();
            if (end === null) return false;

            const queue = state.lastSpotifyQueue;
            const at = queue.findIndex((song, index) => index >= end && sameTrack(song, item));
            if (at === -1) {
                state.markHeldTrack(item, false);
            } else {
                const claimed = new Set(state.pendingQueue.map(other => other.queueAt));
                state.releaseHeldTrack(item, {
                    copiesAhead: queue.filter((song, index) => index < at && !claimed.has(index) && sameTrack(song, item)).length,
                    queueAt: at,
                    queueReadAt: state.lastSpotifyQueueAt,
                    seenInQueue: true
                });
            }
            return true;
        } finally {
            placed();
        }
    }

    /** Put one held request into Spotify. Resolves to whether it went in. */
    async function send(item) {
        const { placed, before } = await takeTurn(state);
        try {
            if (!before) return false;
            // The turn read Spotify again, and !qclear may have run meanwhile.
            if (!hasRoom() || !heldIn(state).includes(item)) return null;
            // !qclear leaves this one alone from here: it may be about to go in.
            state.sendingHeld = item;

            // Accepted when it was asked for, so a length or explicit setting
            // changed since does not turn it away now.
            const result = await addToQueue(item.url, Infinity, true, { duration_ms: item.durationMs });
            const where = await placeRequest(state, before.queue, item).catch(() => ({ copiesAhead: null }));

            // An answer that never arrived is not a no: when the song is in
            // the queue where a new one goes, it went in. Sending it again
            // would play it twice.
            const went = result?.status === 'ok' || Number.isInteger(where.insertedAt);
            if (went) state.releaseHeldTrack(item, where);
            // Not seen there is not a no either: that read can fail too, with
            // the connection down. settle looks again before it is sent again.
            else if (result?.unsure) state.markHeldTrack(item, true);
            return went;
        } finally {
            state.sendingHeld = null;
            placed();
        }
    }

    function giveUpOn(item) {
        failures = 0;
        refused = null;
        suspect = null;
        if (state.dropHeldTrack(item)) onLost(item);
    }

    /** Fill the room there is. Resolves to whether Spotify took what it was given. */
    async function feed() {
        if (feeding) return true;
        feeding = true;
        // Whether Spotify has taken anything just now, so it is open.
        let open = false;
        try {
            while (heldIn(state).length && hasRoom()) {
                if (refusing('addToQueue', 'queue', 'player')) return false;

                const doubtful = heldIn(state).find(item => item.maybeSent);
                if (doubtful) {
                    if (!await settle(doubtful)) return true;
                    continue;
                }

                // Spotify closed and a song it will not take look the same
                // from here. The next song tells them apart: if that one goes
                // in, the first may be the problem. Or Spotify was opened
                // between the two tries, so the first gets one more, and is
                // only given up on when Spotify refuses it while taking others.
                const [first, second] = heldIn(state);
                const worthAsking = () => Boolean(second) && (failures >= TRIES_BEFORE_NEXT || suspect === first);
                const asking = refused === first && worthAsking();
                const went = await send(asking ? second : first);

                if (went === null) return true;
                if (went) {
                    failures = 0;
                    refused = null;
                    open = true;
                    if (!asking) continue;
                    if (suspect === first) giveUpOn(first);
                    else suspect = first;
                    continue;
                }

                failures += 1;
                refused = asking ? null : first;
                if (asking || first.maybeSent) return false;
                if (open && suspect === first && !refusing('addToQueue', 'queue', 'player')) giveUpOn(first);
                else if (!worthAsking()) return false;
            }
            return true;
        } finally {
            feeding = false;
        }
    }

    function schedule() {
        if (stopped) return;
        timer = setTimeout(async () => {
            await feed().catch(err => {
                failures += 1;
                console.error('Sending a waiting request to Spotify failed:', err.message);
            });
            schedule();
        }, Math.min(tickMs * 2 ** Math.min(failures, 10), MAX_BACKOFF_MS));
        timer.unref?.();
    }

    return {
        feed,
        start() {
            stopped = false;
            schedule();
            return this;
        },
        stop() {
            stopped = true;
            clearTimeout(timer);
        }
    };
}

/** Give a redeem's points back. False when there were none to give. */
async function refund(item, state) {
    if (!item.redemptionId) return false;
    return require('./refundRedeem')(item.redemptionId, item.broadcasterId || state.broadcasterId, item.rewardId || state.spotifyRewardId);
}

function start(client, state) {
    const { addToQueue, refusing } = require('../spotify');
    const { takeTurn, placeRequest } = require('./syncQueue');

    return createFeeder({
        state, addToQueue, refusing, takeTurn, placeRequest,
        onLost: async item => {
            console.warn(`Spotify would not take "${item.name}", which @${item.queuedBy} asked for. Moving on to the next one.`);
            const refunded = await refund(item, state);
            const channel = client.getChannels()[0] || `#${process.env.TWITCH_BROADCASTER_USERNAME}`;
            require('./messages').sayMessage(client, channel, 'queue.lost', {
                username: item.queuedBy, name: item.name, refundSuffix: refunded ? ' (points refunded)' : ''
            });
        }
    }).start();
}

module.exports = { IN_SPOTIFY, TRIES_BEFORE_NEXT, mustWait, alreadyWaiting, allWaiting, msAheadOfNext, createFeeder, refund, start };

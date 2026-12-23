const { message } = require('./messages');

/**
 * Says in chat whose song it is when a viewer's request starts playing.
 *
 * Fed by services/syncQueue.js, which hears about each request starting from
 * core/state.js's updateActiveTrack - the one place that decides who queued
 * what. A song it cannot put a name to is never announced, rather than
 * announced with a guess.
 *
 * Whether it is on is read from the settings each time, so the dashboard
 * switch works while the bot runs.
 */

// A request found this close to its end - Spotify was out of sight while it
// played - is not worth announcing as starting.
const NEARLY_OVER_MS = 15000;

function keyOf(track) {
    return `${track.id}:${track.queuedBy}:${track.queuedAt}`;
}

function createRequestAnnouncer({ say, state = require('../core/state') }) {
    // Once per request, not per play: scrubbing back to the start makes a new
    // play of the same request, and chat has already been told. Seeded with
    // the song playing at startup, so restarting the bot mid-song does not
    // announce it again.
    let lastKey = state.activeTrack?.queuedBy ? keyOf(state.activeTrack) : null;

    /** A request started. Returns what was said, or null. */
    function requestStarted(track) {
        if (!track?.id || !track.queuedBy) return null;

        const key = keyOf(track);
        if (key === lastKey) return null;
        lastKey = key;

        if (!state.announceRequests) return null;
        if (!require('./replies').allowed('playback.requestStarted', state, { reply: false })) return null;

        const left = Number(track.durationMs) - Number(track.lastProgressMs);
        if (Number.isFinite(left) && left < NEARLY_OVER_MS) return null;

        const text = message('playback.requestStarted', {
            name: track.name || 'Unknown song',
            artists: track.artists || 'Unknown artist',
            queuedBy: track.queuedBy
        });
        if (!text) return null;

        say(text);
        return text;
    }

    return { requestStarted };
}

/** Starts it for the bot's chat client. */
function start(client) {
    const announcer = createRequestAnnouncer({
        say: text => {
            const channel = client.getChannels()[0] || `#${process.env.TWITCH_BROADCASTER_USERNAME}`;
            Promise.resolve(client.say(channel, text)).catch(err => {
                console.warn('Could not announce the request playing:', err?.message || err);
            });
        }
    });

    require('./syncQueue').onRequestStart(announcer.requestStarted);
    return announcer;
}

module.exports = { createRequestAnnouncer, start, NEARLY_OVER_MS };

const state = require('./core/state');
const WebSocket = require('ws');
const queueSong = require('./services/queueSong');
const refundRedeem = require('./services/refundRedeem');
const perks = require('./services/perks');
const { fetchTwitch } = require('./services/twitchAuth');
const { syncRewardPromptQuietly } = require('./services/subOnly');
const streamLog = require('./services/streamLog');

// Read when needed, never at load: on a first run this file is required
// before the dashboard has saved the channel name, and a copy taken then
// stays empty until a restart. EventSub then asked Twitch about a user called
// "undefined" and failed, over and over.
const broadcasterLogin = () => process.env.TWITCH_BROADCASTER_USERNAME;
const rewardName = () => process.env.SPOTIFY_REWARD_NAME || 'Spotify Queue';
// Overridable only so a test can stand in for Twitch.
const eventSubUrl = () => process.env.QUEUEIFY_EVENTSUB_URL || 'wss://eventsub.wss.twitch.tv/ws';
const MAX_BACKOFF_MS = 60_000;
// Twitch promises a keepalive within keepalive_timeout_seconds of silence, so
// that value is when a keepalive is *due*, not when the link is dead. Closing
// at exactly the deadline means ordinary network jitter (a keepalive landing a
// few ms late) tears down a perfectly healthy socket, which shows up as a
// connect/subscribe/close/reconnect loop every ~10s. Wait a grace period past
// the deadline before giving up.
const KEEPALIVE_GRACE_MS = 5000;

async function twitchGet(endpoint) {
    const res = await fetchTwitch(`https://api.twitch.tv/helix/${endpoint}`);
    const data = await res.json();
    if (!res.ok) throw new Error(JSON.stringify(data, null, 2));
    return data;
}

async function getBroadcasterId() {
    const login = broadcasterLogin();
    if (!login) throw new Error('No Twitch channel is set. Finish the Twitch step on the dashboard.');
    const data = await twitchGet(`users?login=${encodeURIComponent(login)}`);

    if (!data.data?.length) {
        throw new Error(`Broadcaster username "${login}" not found`);
    }

    const broadcaster = data.data[0];

    if (!['affiliate', 'partner'].includes(broadcaster.broadcaster_type)) {
        return null;
    }

    return broadcaster.id;
}

/**
 * Resolve our reward, preferring the id we stored when it was created. Falling
 * back to the title means renaming it in the Creator Dashboard is safe, and
 * only_manageable_rewards keeps us from latching onto another app's reward.
 */
async function findReward(broadcasterId, rewardName, knownId) {
    const data = await twitchGet(`channel_points/custom_rewards?broadcaster_id=${broadcasterId}&only_manageable_rewards=true`);
    const rewards = data.data || [];

    return rewards.find(reward => knownId && reward.id === knownId)
        || rewards.find(reward => reward.title.toLowerCase() === rewardName.toLowerCase())
        // Exactly one reward we own is unambiguous even after a rename.
        || (rewards.length === 1 ? rewards[0] : undefined);
}

const REDEMPTION = 'channel.channel_points_custom_reward_redemption.add';
// Going live and ending, for the history log (services/streamLog.js). Twitch
// needs no scope for either.
const STREAM_EVENTS = ['stream.online', 'stream.offline'];

/** Resolves to false when Twitch already had it (409), true when created. */
async function createSubscription(sessionId, type, condition) {
    const res = await fetchTwitch('https://api.twitch.tv/helix/eventsub/subscriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            type,
            version: '1',
            condition,
            transport: { method: 'websocket', session_id: sessionId }
        })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok && res.status !== 409) throw new Error(JSON.stringify(data, null, 2));
    return res.status !== 409;
}

/**
 * Stream start and end. Never allowed to stop redemptions: a failure here is
 * a gap in the stats, said once in the console.
 */
async function watchStream(sessionId, broadcasterId) {
    for (const type of STREAM_EVENTS) {
        try {
            await createSubscription(sessionId, type, { broadcaster_user_id: broadcasterId });
        } catch (err) {
            console.warn(`Could not watch for ${type}:`, err.message);
        }
    }

    try {
        await streamLog.checkLive(broadcasterId, twitchGet);
    } catch (err) {
        console.warn('Could not check whether the stream is live:', err.message);
    }
    streamLog.keepChecking(broadcasterId, twitchGet);
}

module.exports = function startEventSub(client) {
    let activeSocket = null;
    let reconnectTimer = null;
    let keepaliveTimer = null;
    let stopped = false;
    let backoff = 1000;
    let reconnectAttempts = 0;
    let generation = 0;
    const sockets = new Set();
    const seenNotifications = new Map();
    let keepaliveSeconds = 10;
    let warnedAboutReward = false;
    let lastSetupError = null;

    function clearKeepalive() {
        if (keepaliveTimer) clearTimeout(keepaliveTimer);
        keepaliveTimer = null;
    }

    function scheduleReconnect(reason) {
        if (stopped || reconnectTimer) return;
        const delay = backoff;
        backoff = Math.min(MAX_BACKOFF_MS, backoff * 2);
        // Only log the first attempt of a streak so a flapping connection
        // doesn't bury everything else in the console.
        if (reconnectAttempts === 0) {
            console.warn(`EventSub disconnected (${reason}); reconnecting...`);
        }
        reconnectAttempts += 1;
        reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            connect(eventSubUrl());
        }, delay);
    }

    function rememberNotification(messageId) {
        if (!messageId) return true;
        const now = Date.now();
        for (const [id, seenAt] of seenNotifications) {
            if (now - seenAt > 10 * 60 * 1000) seenNotifications.delete(id);
        }
        if (seenNotifications.has(messageId)) return false;
        seenNotifications.set(messageId, now);
        return true;
    }

    function armKeepalive(ws, seconds, socketGeneration) {
        clearKeepalive();
        keepaliveSeconds = seconds || 10;
        keepaliveTimer = setTimeout(() => {
            if (socketGeneration === generation && ws === activeSocket) {
                try { ws.close(); } catch {}
            }
        }, Math.max(10, keepaliveSeconds) * 1000 + KEEPALIVE_GRACE_MS);
    }

    async function setupSession(sessionId, socketGeneration) {
        const broadcasterId = await getBroadcasterId();

        if (!broadcasterId) {
            console.log(
                'Channel Points unavailable - song requests from chat only.'
            );
            stopped = true;
            return;
        }

        if (socketGeneration !== generation) return;

        // First, and whether or not there is a reward: chat-only channels have
        // streams too, and it gives the socket its subscription inside the 10
        // seconds Twitch allows before closing an unused one.
        await watchStream(sessionId, broadcasterId);
        if (socketGeneration !== generation) return;

        let changed = false;
        if (state.broadcasterId !== broadcasterId) {
            state.broadcasterId = broadcasterId;
            changed = true;
        }

        const reward = await findReward(broadcasterId, rewardName(), state.spotifyRewardId);

        // No reward is a perfectly normal way to run Queueify: channel points
        // need an Affiliate or Partner channel, and chat requests do not. Say
        // so once and leave the socket alone rather than treating it as a
        // failure and reconnecting over and over.
        if (!reward) {
            if (!warnedAboutReward) {
                warnedAboutReward = true;
                console.log('No channel point reward found - song requests from chat only.');
                console.log('Create one on the dashboard and restart to accept redemptions.');
            }
            return;
        }
        if (state.spotifyRewardId !== reward.id) {
            state.spotifyRewardId = reward.id;
            changed = true;
        }
        if (changed) state.saveSettings();
        if (socketGeneration !== generation) return;
        // Sub-only may have been switched while the bot was off, or the
        // description edited since: put the note on or take it off to match.
        // Not waited on - it must not hold up taking redemptions.
        syncRewardPromptQuietly({ state });
        const created = await createSubscription(sessionId, REDEMPTION, {
            broadcaster_user_id: broadcasterId,
            reward_id: reward.id
        });
        if (created) console.log('EventSub ready.');
    }

    async function handleNotification(msg) {
        const event = msg.payload.event;
        const type = msg.metadata.subscription_type;
        if (type === 'stream.online') return streamLog.noteOnline({ startedAt: event.started_at, kind: event.type ?? null });
        if (type === 'stream.offline') return streamLog.noteOffline();
        if (type !== REDEMPTION) return;
        console.log('Redemption:', event.user_name, event.user_input);

        if (event.reward.id === state.spotifyRewardId) {
            if (!state.redeemsEnabled) {
                console.log('Redeem ignored (currently disabled)');
                return refundRedeem(event.id, state.broadcasterId, state.spotifyRewardId);
            }
            // A redeem says nothing of their sub, so their effect needs asking.
            const subTier = await perks.redeemerSubTier(event.user_id);
            return queueSong({
                client,
                channel: broadcasterLogin(),
                username: event.user_name,
                url: event.user_input,
                state,
                isRedeem: true,
                redemptionId: event.id,
                broadcasterId: state.broadcasterId,
                // A redeem carries the login separately, where chat only ever
                // sends the lowercase name. Passing it keeps the same person
                // from becoming two rows in the request log.
                requester: {
                    userId: event.user_id ?? null,
                    userLogin: event.user_login ?? event.user_name,
                    userName: event.user_name,
                    ...(subTier === null ? {} : { sub: subTier > 0, subTier })
                }
            });
        }
    }

    function connect(url, isMigration = false) {
        if (stopped) return;
        const socketGeneration = ++generation;
        const ws = new WebSocket(url);
        let migrated = isMigration;
        sockets.add(ws);

        ws.on('open', () => {});
        ws.on('message', async raw => {
            if (stopped) return;
            let msg;
            try { msg = JSON.parse(raw.toString()); } catch (err) {
                console.error('EventSub message parse failed:', err.message);
                return;
            }

            const type = msg.metadata?.message_type;
            if (socketGeneration !== generation && ws !== activeSocket) return;
            if (type === 'session_keepalive') {
                if (ws === activeSocket) armKeepalive(ws, msg.payload?.session?.keepalive_timeout_seconds ?? keepaliveSeconds, socketGeneration);
                return;
            }
            if (type === 'session_reconnect') {
                const reconnectUrl = msg.payload?.session?.reconnect_url;
                if (!reconnectUrl) return scheduleReconnect('missing reconnect URL');
                migrated = true;
                connect(reconnectUrl, true);
                return;
            }
            if (type === 'session_welcome') {
                const previousSocket = activeSocket;
                activeSocket = ws;
                armKeepalive(ws, msg.payload.session.keepalive_timeout_seconds, socketGeneration);
                if (!migrated) {
                    try { await setupSession(msg.payload.session.id, socketGeneration); }
                    catch (err) {
                        // Said once per streak, like the reconnects. A failure
                        // that repeats (a wrong channel name, a missing scope)
                        // would otherwise print on every attempt.
                        if (err.message !== lastSetupError) {
                            lastSetupError = err.message;
                            console.error('EventSub setup failed:', err.message);
                        }
                        if (ws === activeSocket) {
                            try { ws.close(); } catch {}
                            scheduleReconnect('session setup failed');
                        }
                        return;
                    }
                }
                // Only a session that is set up counts as back. Resetting on
                // the welcome alone made a setup that always fails retry
                // every second, forever, instead of backing off.
                backoff = 1000;
                if (reconnectAttempts > 1) {
                    console.log(`EventSub reconnected after ${reconnectAttempts} attempts.`);
                }
                reconnectAttempts = 0;
                lastSetupError = null;
                if (previousSocket && previousSocket !== ws) {
                    try { previousSocket.close(); } catch {}
                }
                return;
            }
            if (type === 'revocation') {
                console.error(`EventSub subscription revoked: ${msg.payload?.subscription?.status || 'unknown reason'}`);
                if (ws === activeSocket) {
                    try { ws.close(); } catch {}
                }
                return;
            }
            if (type === 'notification' && ws === activeSocket) {
                if (!rememberNotification(msg.metadata.message_id)) return;
                armKeepalive(ws, keepaliveSeconds, socketGeneration);
                try { await handleNotification(msg); } catch (err) { console.error('EventSub notification failed:', err.message); }
            }
        });
        ws.on('error', err => console.error('EventSub WS error:', err.message));
        ws.on('close', () => {
            sockets.delete(ws);
            if (ws === activeSocket) {
                activeSocket = null;
                clearKeepalive();
            }
            // A stale/superseded socket (e.g. the old connection after a
            // successful session_reconnect migration) closing is expected
            // and shouldn't trigger a reconnect - only the latest attempt
            // closing means the connection is actually down. This also
            // covers the case where the very first connect() fails before
            // ever reaching session_welcome (activeSocket is still null).
            if (socketGeneration !== generation) return;
            scheduleReconnect('socket closed');
        });
    }

    connect(eventSubUrl());
    return {
        stop() {
            stopped = true;
            streamLog.stopChecking();
            if (reconnectTimer) clearTimeout(reconnectTimer);
            clearKeepalive();
            for (const socket of sockets) socket.close();
            sockets.clear();
            activeSocket = null;
        }
    };
};

const { addToQueue, getTrackId, getTrack, getUserQueue, getCurrentTrack, refusing, refusedBySettings, formatTrack } = require("../spotify.js");
const { syncWithQueue, placeRequest, takeTurn } = require("./syncQueue.js")
const { sayMessage, isReworded } = require('./messages');
const refundRedeem = require('./refundRedeem');
const history = require('./history');
const perks = require('./perks');
const { mustWait, alreadyWaiting, allWaiting, msAheadOfNext } = require('./waitingList');
const { sameTrack } = require('../core/sameTrack');
const { subStatus, isStreamer } = require('./subOnly');

const activeQueueRequests = new Set();

// Spotify is refusing this step for longer than Queueify waits (a rate limit,
// or a used-up quota - see spotify.js), so the true answer is that Spotify is
// busy - not that the song doesn't exist or the queue can't be read.
const spotifyBusy = (...steps) => refusing(...steps);

async function rejectRequest({ client, channel, key, values = {}, isRedeem, redemptionId, broadcasterId, state }) {
    if (isRedeem && redemptionId) {
        const refunded = await refundRedeem(redemptionId, broadcasterId, state.spotifyRewardId);
        sayMessage(client, channel, key, {
            ...values,
            refundSuffix: refunded ? ' (points refunded)' : ''
        });
        return refunded;
    }

    sayMessage(client, channel, key, values);
    return undefined;
}

async function queueSongInternal({
    client,
    channel,
    username,
    url,
    state,
    isRedeem = false,
    redemptionId = null,
    broadcasterId = state.broadcasterId,
    requester
}) {
    // Every branch below ends in one of these. Outcome names match the message
    // keys so the two stay greppable together, and nothing here is awaited -
    // a log that cannot be written must not hold up a song.
    const log = (outcome, extra = {}) => history.recordRequest({
        outcome,
        source: isRedeem ? 'redeem' : 'chat',
        requester,
        username,
        ...extra
    });

    // Kept: where Spotify puts the new song is worked out against this.
    const synced = await syncWithQueue(state);

    // A sync also fails when the song playing changed under it (see
    // readSnapshot in syncQueue.js). That is no reason to turn a viewer away,
    // so only a Spotify that cannot be read at all is.
    if (!synced && (await getUserQueue()) === false) {
        if (spotifyBusy('queue', 'player')) {
            const refunded = await rejectRequest({
                client, channel, key: 'queue.spotifyBusy', values: { username },
                isRedeem, redemptionId, broadcasterId, state
            });
            log('spotifyBusy', { input: url, refunded });
            return;
        }

        sayMessage(client, channel, 'queue.spotifyQueueCheckFailed', { username });

        let refunded;
        if (isRedeem && redemptionId) {
            refunded = await refundRedeem(redemptionId, broadcasterId, state.spotifyRewardId);
        }

        log('syncFailed', { input: url, refunded });
        return;
    }

    if (!state.queueEnabled) {
        const refunded = await rejectRequest({
            client, channel, key: 'queue.closed', values: { username },
            isRedeem, redemptionId, broadcasterId, state
        });

        log('queueClosed', { input: url, refunded });
        return;
    }

    if (state.subOnly) {
        const sub = subStatus({ requester, username, channel, state });

        if (sub !== true) {
            // A redeem carries no badge. When neither Twitch nor chat knows
            // whether they subscribe, saying "subs only" to a sub would be
            // wrong - so they are told how to be recognized instead.
            const outcome = sub === null ? 'subOnlyUnconfirmed' : 'subOnly';
            const refunded = await rejectRequest({
                client, channel, key: `queue.${outcome}`, values: { username, refundSuffix: '' },
                isRedeem, redemptionId, broadcasterId, state
            });

            log(outcome, { input: url, refunded });
            return;
        }
    }

    const requesterKey = String(username).trim().toLowerCase();
        if (state.blacklist.has(requesterKey)) {
            const refunded = await rejectRequest({
                client, channel, key: 'queue.blockedUser', values: { username, refundSuffix: '' },
                isRedeem, redemptionId, broadcasterId, state
        });
    log('blockedUser', { input: url, refunded });
    return;
    }

    const cooldownKey = requesterKey;
    const cooldownMs = state.cooldownSeconds * 1000;
    const lastUsed = state.cooldowns.get(cooldownKey);

    if (lastUsed) {
        const remaining = cooldownMs - (Date.now() - lastUsed);

        if (remaining > 0) {
            const seconds = Math.ceil(remaining / 1000);
            const refunded = await rejectRequest({
                client, channel, key: 'queue.cooldown', values: { username, seconds },
                isRedeem, redemptionId, broadcasterId, state
            });

            log('cooldown', { input: url, refunded });
            return;
        }
    }

    const trackId = getTrackId(url);

    if (!trackId) {
        const refunded = await rejectRequest({
            client, channel, key: 'queue.invalidUrl', values: { username },
            isRedeem, redemptionId, broadcasterId, state
        });

        // The track is genuinely unknown here, so what they pasted is the only
        // record of what went wrong.
        log('invalidUrl', { input: url, refunded });
        return;
    }

    const track = await getTrack(url);

    if (!track) {
        const busy = spotifyBusy('track');
        const refunded = await rejectRequest({
            client,
            channel,
            username,
            key: busy ? 'queue.spotifyBusy' : 'queue.notFound',
            values: { username },
            isRedeem,
            redemptionId,
            broadcasterId,
            state
        });

        log(busy ? 'spotifyBusy' : 'notFound', { input: url, refunded });
        return;
    }

    const blockedArtist = track.artists?.find(artist =>
        state.blockedArtists.has(artist.name.trim().toLowerCase())
    );

    if (blockedArtist) {
        const refunded = await rejectRequest({
            client,
            channel,
            key: 'queue.blockedArtist',
            values: { username, artist: blockedArtist.name },
            isRedeem,
            redemptionId,
            broadcasterId,
            state
        });

        // Which artist, specifically: a track can have several and only one of
        // them is the reason this was turned away.
        log('blockedArtist', { track, refunded, blockedArtistName: blockedArtist.name });
        return;
    }


    // The link's own id as well as the one Spotify will play: a link from
    // another country is relinked to a local copy with a different id, and a
    // song blocked by either is still that song.
    if (state.blockedSongs.has(trackId) || state.blockedSongs.has(track.id)) {
        const refunded = await rejectRequest({
            client,
            channel,
            key: 'queue.blockedSong',
            values: { username },
            isRedeem,
            redemptionId,
            broadcasterId,
            state
        });

        log('blockedSong', { track, refunded });
        return;
    }

    const recentRequest = state.getRecentRequest(username, trackId);

    if (recentRequest) {
        const requestedAt = Date.parse(recentRequest.requestedAt);
        const remaining =
            state.repeatBlockSeconds * 1000 - (Date.now() - requestedAt);

        const seconds = Math.max(1, Math.ceil(remaining / 1000));
        let refunded;

        if (isRedeem && redemptionId) {
            refunded = await refundRedeem(
                redemptionId,
                broadcasterId,
                state.spotifyRewardId
            );

            sayMessage(client, channel, 'queue.recent', {
                username,
                seconds,
                refundSuffix: refunded ? ' (points refunded)' : ''
            });
        } else {
            sayMessage(client, channel, 'queue.recent', { username, seconds, refundSuffix: '' });
        }

        log('recentlyRequested', { track, refunded });
        return;
    }

    // One request goes into Spotify at a time, and from the moment it may be
    // in Spotify's queue until it is in the pending list, nothing reads the
    // queue - see takeTurn. `before` is the queue just before it goes in.
    //
    // With requests already held back, this one joins them and nothing goes
    // into Spotify, so it needs no turn: nothing below is waited for until it
    // is on the list, which keeps the checks as safe as a turn does.
    const { placed, before } = (state.heldQueue || []).length
        ? { placed: () => {}, before: null }
        : await takeTurn(state);
    const queueBefore = before ? before.queue : synced ? synced.queue : null;

    // Checked here, inside the turn, against the queue as it is right before
    // the song would go in: two viewers asking for the same song at once must
    // not both get through. A second copy of a song in the queue is what makes
    // it impossible to tell later whose copy is playing, so by default it is
    // never let in - nobody's name is then ever in doubt over it.
    const asked = { id: track.id, ids: [trackId, track.id, track.linked_from?.id].filter(Boolean) };
    //
    // Queueify's own lists are asked too: Spotify only shows the next twenty
    // songs, so one further back is not in its answer.
    if (state.blockQueuedSongs !== false &&
        ((queueBefore || []).some(item => sameTrack(item, asked)) || alreadyWaiting(state, asked))) {
        placed();
        const refunded = await rejectRequest({
            client, channel, key: 'queue.alreadyQueued', values: { username, refundSuffix: '' },
            isRedeem, redemptionId, broadcasterId, state
        });

        log('alreadyQueued', { track, refunded });
        return;
    }

    // Also inside the turn: the pending list is only complete once the
    // request before this one has been placed in it, so two songs sent close
    // together are both counted. The streamer is never held to it.
    const limit = state.maxSongsPerViewer;
    if (limit > 0 && !isStreamer({ requester, username, channel, state }) &&
        waitingFor(allWaiting(state), { requester, username }) >= limit) {
        placed();
        const refunded = await rejectRequest({
            client, channel, key: 'queue.userLimit',
            values: { username, limit: limit === 1 ? '1 song' : `${limit} songs`, refundSuffix: '' },
            isRedeem, redemptionId, broadcasterId, state
        });

        log('userLimit', { track, refunded });
        return;
    }

    // Counted before it is logged, so the count and the log agree.
    const hold = (extra = {}) => state.addHeldTrack(formatTrack(track), username, {
        ...perks.accept(requester, username),
        url: `https://open.spotify.com/track/${trackId}`,
        ...(isRedeem ? { redemptionId, broadcasterId, rewardId: state.spotifyRewardId } : {}),
        ...extra
    });

    // Said and logged the same way whether the song went into Spotify or is
    // waiting its turn: to the viewer it is in the queue either way.
    const accepted = async aheadMs => {
        // The link's id, which is what getRecentRequest is asked with above.
        state.rememberRecentRequest(username, trackId);

        // Taken now: another request can come in while the wait is worked out.
        const count = allWaiting(state).length;

        // Roughly when it plays: the songs ahead of it, plus what is left
        // of the one on now. Only when the streamer switched it on, and a
        // reworded `added` is their own wording, so it is kept as it is.
        const wanted = state.sayWaitTime === true && !isReworded('queue.added');
        const minutes = wanted ? await minutesUntil(aheadMs) : null;
        const withWait = minutes !== null;
        sayMessage(client, channel, withWait ? 'queue.addedWithWait' : 'queue.added', {
            username,
            count,
            ...(withWait ? { minutes } : {})
        });

        // Logged here rather than next to addToQueue below, so a request
        // Spotify ends up refusing is never recorded as a success. The
        // queue depth is only true at this moment and cannot be worked out
        // from the log afterwards, so it is stored rather than derived.
        log('ok', { track, queuePosition: count });
    };

    const turnedAway = async status => {
        const tooLong = status === 'toolong';
        const refunded = await rejectRequest({
            client, channel, key: tooLong ? 'queue.tooLong' : 'queue.explicit',
            values: { username, ...(tooLong ? { maxSeconds: state.maxSongLength } : {}) },
            isRedeem, redemptionId, broadcasterId, state
        });

        log(tooLong ? 'tooLong' : 'explicit', { track, refunded });
    };

    // Spotify has as many requests as it is given at once - see
    // services/waitingList.js. addToQueue checks the length and explicit
    // settings for a song going in now, so they are checked here for this one.
    if (mustWait(state)) {
        const refused = refusedBySettings(track, state.maxSongLength, state.allowExplicit);
        if (refused) {
            placed();
            return turnedAway(refused);
        }

        const aheadMs = msAheadOfNext(state, queueBefore);
        state.cooldowns.set(cooldownKey, Date.now());
        hold();
        placed();
        return accepted(aheadMs);
    }

    let result;
    try {
        result = await addToQueue(url, state.maxSongLength, state.allowExplicit, track);
    } catch (err) {
        placed();
        throw err;
    }
    const status = typeof result === "string" ? result : result.status;

    if (status === "ok") {
        state.cooldowns.set(cooldownKey, Date.now());
    } else {
        placed();
    }

    // It may be in Spotify's queue already. It waits here, and is looked for
    // before it is ever sent again - see settle in services/waitingList.js.
    if (status === "failed" && result.answerLost) {
        state.cooldowns.set(cooldownKey, Date.now());
        const aheadMs = msAheadOfNext(state, queueBefore);
        hold({ maybeSent: true });
        return accepted(aheadMs);
    }

    setTimeout(async () => {
        if (status === "ok") {
            let aheadMs = null;
            try {
                const where = await placeRequest(state, queueBefore, result.track).catch(() => ({ copiesAhead: null }));
                // Behind more songs than Spotify shows, its place cannot be
                // seen. It is still behind every other request.
                const outOfSight = state.pendingQueue.some(item => !Number.isInteger(item.queueAt));
                aheadMs = where.aheadMs ?? (outOfSight ? msAheadOfNext(state, queueBefore) : null);

                // Counted before it is logged, so the count and the log agree.
                state.addPendingTrack(result.track, username, { ...perks.accept(requester, username), ...where });
            } finally {
                placed();
            }
            await accepted(aheadMs);
        } else if (status === "toolong" || status === "explicit") {
            await turnedAway(status);
        } else if (status === "failed") {
            if (result.message) {
                console.error(`Failed to add song for @${username}:`, result.message);
            }

            const busy = spotifyBusy('addToQueue');
            const refunded = await rejectRequest({
                client,
                channel,
                key: busy ? 'queue.spotifyBusy' : 'queue.addFailed',
                values: { username },
                isRedeem,
                redemptionId,
                broadcasterId,
                state
            });

            log(busy ? 'spotifyBusy' : 'addFailed', { track, refunded });
        }
    }, 1000);
}

//function call to avoid a race condition and allow multiple requests at once
async function queueSong(args) {
    const {
        client,
        channel,
        username,
        url,
        state,
        isRedeem = false,
        redemptionId = null,
        broadcasterId = state.broadcasterId,
        requester
    } = args;

    const cooldownKey = String(username).trim().toLowerCase();

    if (activeQueueRequests.has(cooldownKey)) {
        let refunded;

        if (isRedeem && redemptionId) {
            refunded = await rejectRequest({
                client,
                channel,
                key: "queue.requestPending",
                values: { username },
                isRedeem,
                redemptionId,
                broadcasterId,
                state
            });
        }

        // Chat is told nothing here, but it still happened - somebody spamming
        // the command is exactly the kind of thing worth being able to see.
        history.recordRequest({
            outcome: 'requestPending',
            source: isRedeem ? 'redeem' : 'chat',
            requester,
            username,
            input: url,
            refunded
        });

        return;
    }

    activeQueueRequests.add(cooldownKey);

    try {
        return await queueSongInternal(args);
    } finally {
        activeQueueRequests.delete(cooldownKey);
    }
}

/**
 * How many of this viewer's requests are still waiting to play. The one
 * playing has already left the pending list, so it does not count.
 *
 * By Twitch id where both sides have one, so a rename does not reset it.
 * Otherwise by name: chat passes the login and a redeem the display name,
 * so both are tried.
 */
function waitingFor(pendingQueue, { requester = {}, username }) {
    const id = requester.userId ? String(requester.userId) : null;
    const names = new Set([username, requester.userLogin, requester.userName]
        .filter(Boolean)
        .map(name => String(name).trim().toLowerCase()));

    return pendingQueue.filter(item => {
        if (id && item.requesterId) return String(item.requesterId) === id;
        return names.has(String(item.queuedBy || '').trim().toLowerCase());
    }).length;
}

/**
 * Whole minutes until a request plays, at least 1, or null when the queue
 * ahead of it is unknown. Paused, the song on now has as long left as it
 * had when it stopped.
 */
async function minutesUntil(aheadMs) {
    if (!Number.isFinite(aheadMs)) return null;

    let leftMs = 0;
    try {
        const current = await getCurrentTrack();
        if (current && Number.isFinite(current.durationMs) && Number.isFinite(current.progressMs)) {
            const since = current.isPlaying && Number.isFinite(current.fetchedAt) ? Date.now() - current.fetchedAt : 0;
            leftMs = Math.max(0, current.durationMs - current.progressMs - since);
        }
    } catch {
        // Without the song on now the wait is a little short, not wrong.
    }

    return Math.max(1, Math.round((aheadMs + leftMs) / 60000));
}

module.exports = queueSong;

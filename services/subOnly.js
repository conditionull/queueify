const { fetchTwitch } = require('./twitchAuth');

/**
 * Sub-only mode: who may queue while it is on, and the "[SUBS ONLY]" note
 * on the end of the channel point reward's description.
 *
 * Twitch has no sub-only setting for a reward, so anyone can still redeem it
 * while sub-only is on, and a non-sub's points come straight back. The note
 * tells them before they spend anything.
 *
 * The description is read from Twitch every time, never kept: the streamer
 * can edit it in the Creator Dashboard whenever they like, and this only ever
 * touches its end.
 */

/**
 * Whether a requester may queue while sub-only is on: true, false, or null
 * when it cannot be told (a redeem from somebody Twitch would not say about
 * and chat has never seen).
 *
 * The streamer always may - they cannot subscribe to their own channel.
 * Mods are not let through for being mods: sub-only means subs.
 */
function subStatus({ requester = {}, username, channel, state }) {
    if (isStreamer({ requester, username, channel, state })) return true;

    if (requester.sub === true || requester.subTier > 0) return true;
    if (requester.sub === false || requester.subTier === 0) return false;
    return null;
}

/** Whether the request is the streamer's own, by Twitch id or by login. */
function isStreamer({ requester = {}, username, channel, state }) {
    const login = String(requester.userLogin || username || '').trim().toLowerCase();
    const channelLogin = String(channel || '').replace(/^#/, '').trim().toLowerCase();
    return Boolean((requester.userId && state.broadcasterId && String(requester.userId) === String(state.broadcasterId)) ||
        (login && login === channelLogin));
}

// Kept short: it shares the description with the streamer's own words.
// Twitch's API docs give no limit for a description, so a long one is left
// for Twitch to refuse, and its reason is passed on.
const MAX_SUFFIX_LENGTH = 50;

/**
 * `prompt` with any of `suffixes` taken off its end. Repeated, so a note that
 * somehow went on twice comes off whole.
 */
function stripSuffixes(prompt, suffixes) {
    const notes = [...new Set(suffixes.map(each => String(each || '').trim()).filter(Boolean))];
    let text = String(prompt || '').trimEnd();

    let removed = true;
    while (removed) {
        removed = false;
        for (const note of notes) {
            if (text.endsWith(note)) {
                text = text.slice(0, -note.length).trimEnd();
                removed = true;
            }
        }
    }

    return text;
}

/**
 * What the description should say: `prompt` without the note, then with the
 * current one on the end if sub-only is on. `previousSuffixes` are notes that
 * may still be there from before the text was changed.
 */
function desiredPrompt(prompt, { subOnly, suffix, previousSuffixes = [] }) {
    const base = stripSuffixes(prompt, [suffix, ...previousSuffixes]);
    if (!subOnly) return base;
    return base ? `${base} ${suffix.trim()}` : suffix.trim();
}

class RewardPromptError extends Error {}

async function twitchJson(res) {
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new RewardPromptError(data.message || `Twitch answered ${res.status}`);
    return data;
}

/**
 * Brings the reward's description in line with the sub-only setting.
 *
 * Resolves to `{ changed, prompt }`, or `{ skipped: true }` when there is no
 * reward to change yet - creating one runs this too. Throws a
 * RewardPromptError when Twitch will not have it; the setting itself is left
 * alone either way, because turning away non-subs works without the note.
 */
async function syncRewardPrompt({ previousSuffixes = [], state = require('../core/state') } = {}) {
    if (!state.spotifyRewardId || !state.broadcasterId) return { skipped: true };

    const base = 'https://api.twitch.tv/helix/channel_points/custom_rewards' +
        `?broadcaster_id=${encodeURIComponent(state.broadcasterId)}&id=${encodeURIComponent(state.spotifyRewardId)}`;

    const found = await twitchJson(await fetchTwitch(base));
    const reward = found.data?.[0];
    if (!reward) throw new RewardPromptError('the reward is not on Twitch any more');

    const prompt = desiredPrompt(reward.prompt, {
        subOnly: state.subOnly,
        suffix: state.subOnlySuffix,
        previousSuffixes
    });

    if (prompt === (reward.prompt || '')) return { changed: false, prompt };

    await twitchJson(await fetchTwitch(base, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt })
    }));

    return { changed: true, prompt };
}

/** The same, for callers that only want it to happen: failures are logged. */
async function syncRewardPromptQuietly(options) {
    try {
        return await syncRewardPrompt(options);
    } catch (err) {
        console.warn(`Could not update the reward description for sub-only mode: ${err.message}`);
        return null;
    }
}

module.exports = {
    subStatus,
    isStreamer,
    MAX_SUFFIX_LENGTH,
    RewardPromptError,
    stripSuffixes,
    desiredPrompt,
    syncRewardPrompt,
    syncRewardPromptQuietly
};

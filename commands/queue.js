const queueSong = require("../services/queueSong");
const syncQueue = require("../services/syncQueue");
const { sayMessage, message } = require('../services/messages');
const { subTierFrom } = require('../services/perks');
const { allWaiting } = require('../services/waitingList');

function cleanArg(arg) {
    return arg.replace(/[\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '');
}

function formatQueueItem(item, index) {
    return message('queue.item', {
        position: index + 1,
        name: item.name,
        queuedBy: item.queuedBy
    });
}

function sendQueueList(client, channel, queueItems) {
    for (let i = 0; i < queueItems.length; i += 5) {
        sayMessage(client, channel, 'queue.itemList', {
            items: queueItems.slice(i, i + 5).map((item, index) => formatQueueItem(item, i + index)).join(' | ')
        });
    }
}

module.exports = {
    name: 'queue',
    aliases: ['q', 'sr', 'add'],

    async execute({ client, channel, username, tags, args, state, cooldowns }) {
        const cleanedArgs = args.map(cleanArg).filter(arg => arg.trim());

        if (cleanedArgs.length > 0 && !state.chatEnabled) {
            sayMessage(client, channel, state.redeemsEnabled
                ? 'queue.chatDisabledRedeemEnabled'
                : 'queue.chatAndRedeemDisabled', { username });
            return;
        }

        if (cleanedArgs.length === 0) {
            const synced = await syncQueue(state);

            if (!synced) {
                sayMessage(client, channel, 'queue.spotifyQueueCheckFailed');
                return;
            }

            // Ten, so a long queue is not a wall of chat messages - and the
            // rest are counted, so nobody thinks their song fell out.
            const waiting = allWaiting(state);
            const visibleQueue = waiting.slice(0, 10);
            const hidden = waiting.length - visibleQueue.length;

            if (visibleQueue.length === 0) {
                sayMessage(client, channel, 'queue.empty');
                return;
            }

            sendQueueList(client, channel, visibleQueue);
            if (hidden > 0) sayMessage(client, channel, 'queue.more', { count: hidden });
            return;
        }

        const url =
            cleanedArgs.find(a => a.includes("spotify.com/track/")) ??
            cleanedArgs[0];

        await queueSong({
            client,
            channel,
            username,
            url,
            state,
            cooldowns,
            // For the request log only. `username` still drives the cooldown
            // key and every chat message; this is extra, not a replacement.
            // The id is the only part that survives somebody renaming.
            requester: {
                userId: tags?.['user-id'] ?? null,
                userLogin: tags?.username ?? username,
                userName: tags?.['display-name'] ?? username,
                sub: Boolean(tags?.subscriber),
                subTier: await subTierFrom(tags),
                mod: Boolean(tags?.mod)
            }
        });
    }
};

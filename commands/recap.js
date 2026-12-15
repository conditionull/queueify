const { sayMessage } = require('../services/messages');
const recapLinks = require('../services/recapLinks');

/**
 * A viewer's own link to their yearly recap, for 14 days after the year ends.
 * See services/recapLinks.js.
 */
module.exports = {
    name: 'recap',
    aliases: ['myrecap'],

    async execute({ client, channel, state, tags, username }) {
        // The streamer rarely queues on their own channel, so "no recap for
        // you" would be wrong: theirs is the channel's, on the Stats page.
        if (tags?.badges?.broadcaster || (tags?.['room-id'] && tags['room-id'] === tags['user-id'])) {
            return sayMessage(client, channel, 'recaps.streamer', { username: tags?.['display-name'] || username });
        }
        const [key, values] = recapLinks.answerFor({ userId: tags?.['user-id'], login: tags?.username || username, state });
        sayMessage(client, channel, key, { ...values, username: tags?.['display-name'] || username });
    }
};

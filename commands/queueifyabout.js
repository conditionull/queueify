const { sayMessage } = require('../services/messages');

/** What the bot is and where to get it, for a viewer who asks. */
module.exports = {
    name: 'queueifyabout',

    async execute({ client, channel, username }) {
        // The links are part of the wording, not filled in: the dashboard
        // won't save a message that dropped one of its {{words}}, and a
        // streamer may want only one of the two.
        sayMessage(client, channel, 'general.about', { username });
    }
};

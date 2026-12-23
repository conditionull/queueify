const { sayMessage } = require('../services/messages');
const { refund } = require('../services/waitingList');

module.exports = {
    name: 'qclear',
    aliases: ['clearqueue', 'queueclear'],
    modOnly: true,

    async execute({ client, channel, state }) {
        const dropped = state.clearHeldQueue();

        if (!dropped.length) {
            sayMessage(client, channel, 'settings.waitingEmpty');
            return;
        }

        sayMessage(client, channel, 'settings.waitingCleared', { count: dropped.length });

        // One at a time, after the reply: a long list is many calls to Twitch,
        // and they share its rate limit with everything else.
        for (const item of dropped) await refund(item, state);
    }
};

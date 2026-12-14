const { sayMessage } = require('../services/messages');
const { syncRewardPrompt } = require('../services/subOnly');

module.exports = {
    name: 'subonly',
    aliases: ['subsonly', 'submode'],
    modOnly: true,

    async execute({ client, channel, state, args }) {
        const action = (args[0] || '').toLowerCase();

        if (action !== 'on' && action !== 'off') {
            sayMessage(client, channel, 'settings.subOnlyUsage');
            return;
        }

        const enabled = action === 'on';

        if (state.subOnly === enabled) {
            sayMessage(client, channel, enabled ? 'settings.subOnlyAlreadyOn' : 'settings.subOnlyAlreadyOff');
        } else {
            // Saved first: turning non-subs away does not depend on Twitch
            // taking the new description.
            state.subOnly = enabled;
            state.saveSettings();
            sayMessage(client, channel, enabled ? 'settings.subOnlyOn' : 'settings.subOnlyOff');
        }

        // Even when it was already set: a description Twitch refused last
        // time gets another go.
        try {
            await syncRewardPrompt({ state });
        } catch (err) {
            sayMessage(client, channel, 'settings.subOnlyRewardFailed', { reason: err.message });
        }
    }
};

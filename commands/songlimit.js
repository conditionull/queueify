const { sayMessage } = require('../services/messages');

// The dashboard allows the same range - see QUEUE_FIELDS in services/adminConfig.js.
const MAX = 50;

const inWords = limit => (limit === 1 ? '1 song' : `${limit} songs`);

module.exports = {
    name: 'songlimit',
    aliases: ['maxsongs', 'userlimit'],
    modOnly: true,

    execute({ client, channel, args, state }) {
        const arg = String(args[0] ?? '').trim().toLowerCase();

        if (!arg) {
            const limit = state.maxSongsPerViewer;
            if (limit > 0) sayMessage(client, channel, 'settings.currentSongLimit', { limit: inWords(limit) });
            else sayMessage(client, channel, 'settings.songLimitOff');
            return;
        }

        const limit = arg === 'off' ? 0 : Number(arg);
        if (!Number.isInteger(limit) || limit < 0 || limit > MAX) {
            sayMessage(client, channel, 'settings.invalidSongLimit');
            return;
        }

        state.maxSongsPerViewer = limit;
        state.saveSettings();

        if (limit > 0) sayMessage(client, channel, 'settings.songLimitUpdated', { limit: inWords(limit) });
        else sayMessage(client, channel, 'settings.songLimitDisabled');
    }
};

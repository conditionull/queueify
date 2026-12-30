const widgetLayout = require('./widgetLayout');
const { reportObsFailure } = require('./obsFeedback');
const { sayMessage } = require('./messages');
const settings = require('../config/userSettings');

const CUSTOM_MESSAGES = {
    onlyMods: 'widget.spotOnlyMods',
    saved: 'widget.spotSaved',
    permission: 'widget.spotPermission',
    missing: 'widget.spotMissing'
};

/**
 * A chat command that puts the widget in a saved spot, and with `set` saves it.
 *
 * `!tr`, `!bc`, and every one the streamer made are the same command with
 * another name, so what "set" means can't differ between them.
 */
module.exports = function positionCommand({ name, aliases = [], messages = CUSTOM_MESSAGES }) {
    return {
        name,
        // Changing it is for mods, so a mod hears back even with bot replies off.
        modCommand: true,
        aliases,

        async execute({ client, channel, username, isMod, args }) {
            const theme = widgetLayout.readWidgetConfig().theme || 'default';
            const say = key => sayMessage(client, channel, messages[key], { username, theme, command: name });

            if (args[0]?.toLowerCase() === 'set') {
                if (!isMod) return say('onlyMods');

                try {
                    const result = await widgetLayout.savePreset(theme, name);
                    if (!result.saved) throw Object.assign(new Error('OBS is not set up yet.'), { code: result.reason });
                } catch (err) {
                    // A misconfigured OBS is the usual cause here, and the reply
                    // names the setting to fix. Anything else is a real fault.
                    if (reportObsFailure(client, channel, username, err)) return;
                    throw err;
                }

                return say('saved');
            }

            if (!isMod && !settings.isAllowedUser(username)) return say('permission');

            const placed = await widgetLayout.moveToSpot(theme, name);

            if (placed.reason === 'no_preset') return say('missing');

            if (!placed.applied) {
                const err = placed.error
                    || Object.assign(new Error(placed.message || 'OBS could not be updated.'), { code: placed.reason });

                if (reportObsFailure(client, channel, username, err)) return;
                throw err;
            }
        }
    };
};

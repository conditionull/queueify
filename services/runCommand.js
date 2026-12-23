const replies = require('./replies');
const { sayMessage } = require('./messages');

/** Runs a chat command, and says so in chat when it fails. */
async function attempt(handler, command, context) {
    const { client, channel, username } = context;
    try {
        await handler.execute(context);
    } catch (err) {
        const networkCode = err?.code || err?.cause?.code;
        if (networkCode) {
            console.error(`Command ${command} failed: could not reach Twitch (${networkCode}). Try again in a moment.`);
        } else {
            console.error(`Command ${command} failed:`, err);
        }
        sayMessage(client, channel, 'general.commandFailed', { username });
    }
}

/**
 * A mod running a mod's command hears back even with bot replies off, and
 * that includes hearing that it failed. See services/replies.js.
 */
function runCommand(handler, command, context) {
    const run = () => attempt(handler, command, context);
    return context.isMod && replies.isModCommand(handler) ? replies.asModCommand(run) : run();
}

module.exports = runCommand;

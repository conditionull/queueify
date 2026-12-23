const { AsyncLocalStorage } = require('async_hooks');

/**
 * Whether the bot may say something in chat.
 *
 * Two settings, both in queue-settings.json and both re-read on every message:
 *
 * - `botReplies`: off, the bot stays quiet except when answering a mod's
 *   command (!qoff, !block, !delay 60...), so mods can still tell it worked.
 *   Commands keep working either way: songs are queued and points refunded,
 *   only the reply is left unsaid.
 * - `mutedMessages`: single messages switched off in the dashboard's chat
 *   message editor, as "queue.added". Never said, mod or not.
 *
 * Which reply answers a mod's command is known from where it is said: index.js
 * runs a mod's command inside `asModCommand`, and AsyncLocalStorage carries
 * that through every await and timer the command starts, down to sayMessage.
 */
const context = new AsyncLocalStorage();

function asModCommand(run) {
    return context.run({ modCommand: true }, run);
}

/**
 * `key` is the message's "category.key", or null for text that is not one of
 * Queueify's messages (the !fx reminder, which has its own switch).
 *
 * `reply` false is for what the bot says on its own - a song starting, a
 * reminder - which is never an answer to a mod, even when a mod's !skip is
 * what started the song.
 */
function allowed(key, settings = require('../core/state'), { reply = true } = {}) {
    const muted = Array.isArray(settings.mutedMessages) ? settings.mutedMessages : [];
    if (key && muted.includes(key)) return false;
    if (settings.botReplies === false && !(reply && context.getStore()?.modCommand)) return false;
    return true;
}

/** Whether a command's replies count as answering a mod, when a mod runs it. */
function isModCommand(handler) {
    return Boolean(handler?.modOnly || handler?.modCommand);
}

module.exports = { allowed, asModCommand, isModCommand };

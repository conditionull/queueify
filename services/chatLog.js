/**
 * What tmi.js prints in the window Queueify runs in.
 *
 * With `debug: true` tmi.js logs every chat message, ban, timeout, and room
 * mode change, and on a busy channel that buries Queueify's own lines and the
 * dashboard link within minutes. Terminals all cap their scrollback already,
 * each its own way, and Queueify cannot change their settings, so the place to
 * keep the window readable is here, before anything is printed.
 *
 * tmi.js writes everything that belongs to a channel as `[#channel] ...` and
 * whispers as `[WHISPER] ...`. Those are chat. Connecting, joining, and
 * reconnecting have no brackets, and warnings and errors always show: they are
 * what someone looks at the window for when chat stops answering.
 *
 * `showChat` is asked on every line rather than once, so switching it in the
 * dashboard takes effect straight away.
 */
function createChatLogger({ showChat, sink = require('tmi.js/lib/logger') }) {
    const isChat = message => typeof message === 'string' && message.startsWith('[');

    const filtered = level => message => {
        if (isChat(message) && !showChat()) return;
        sink[level](message);
    };

    return {
        // tmi.js only ever sets the level on its own logger, never on this
        // one, so this is never called. It is here in case a later version does.
        setLevel: level => sink.setLevel?.(level),
        trace: filtered('trace'),
        debug: filtered('debug'),
        info: filtered('info'),
        warn: message => sink.warn(message),
        error: message => sink.error(message),
        fatal: message => sink.fatal(message)
    };
}

module.exports = { createChatLogger };

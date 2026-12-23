const test = require('node:test');
const assert = require('node:assert');
const tmi = require('tmi.js');
const parser = require('tmi.js/lib/parser');

const { createChatLogger } = require('../services/chatLog');

// Records what would have been printed, by level.
function fakeSink() {
    const lines = [];
    const sink = {};
    for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal']) {
        sink[level] = message => lines.push([level, message]);
    }
    return { sink, lines };
}

test('chat lines are dropped while chat is off, everything else is printed', () => {
    const { sink, lines } = fakeSink();
    const logger = createChatLogger({ showChat: () => false, sink });

    logger.info('[#channel] <viewer>: hello');
    logger.info('[WHISPER] <viewer>: psst');
    logger.info('Connected to server.');
    logger.info('Joined #channel');
    logger.warn('[#channel] Could not parse');
    logger.error('Ping timeout.');
    logger.error(new Error('boom'));

    assert.deepStrictEqual(lines.map(([level]) => level), ['info', 'info', 'warn', 'error', 'error']);
    assert.deepStrictEqual(lines.slice(0, 2).map(([, message]) => message), ['Connected to server.', 'Joined #channel']);
});

test('the setting is asked on every line, so a dashboard switch applies straight away', () => {
    const { sink, lines } = fakeSink();
    let show = false;
    const logger = createChatLogger({ showChat: () => show, sink });

    logger.info('[#channel] <viewer>: first');
    show = true;
    logger.info('[#channel] <viewer>: second');
    show = false;
    logger.info('[#channel] <viewer>: third');

    assert.deepStrictEqual(lines, [['info', '[#channel] <viewer>: second']]);
});

// Against tmi.js itself: if an update changes how it writes chat, the filter
// would quietly stop working, and this is where that shows.
test('real tmi.js chat goes through the filter', () => {
    const { sink, lines } = fakeSink();
    let show = false;
    const client = new tmi.Client({
        options: { debug: true },
        logger: createChatLogger({ showChat: () => show, sink }),
        channels: ['channel']
    });
    client.on('error', () => {});

    const feed = raw => client.handleMessage(parser.msg(raw));
    const chat = '@display-name=Viewer;user-id=1 :viewer!viewer@viewer.tmi.twitch.tv PRIVMSG #channel :!sr some song';
    const action = '@display-name=Viewer;user-id=1 :viewer!viewer@viewer.tmi.twitch.tv PRIVMSG #channel :\u0001ACTION waves\u0001';
    const timeout = '@ban-duration=60 :tmi.twitch.tv CLEARCHAT #channel :viewer';

    feed(chat);
    feed(action);
    feed(timeout);
    assert.deepStrictEqual(lines, [], 'chat, actions, and timeouts are hidden while chat is off');

    show = true;
    feed(chat);
    assert.strictEqual(lines.length, 1);
    assert.match(lines[0][1], /^\[#channel\] <viewer>: !sr some song$/);
});

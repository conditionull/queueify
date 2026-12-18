// EventSub against a stand-in for Twitch: a local WebSocket that welcomes
// every connection, and a fake Helix that answers what eventsub.js asks.
//
// The first test is the first run of a fresh install: eventsub.js is loaded
// before the dashboard has saved the channel name. It used to keep the empty
// name it saw at load, ask Twitch about a user called "undefined", fail, and
// reconnect every second until restarted - the second test is that loop.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { WebSocketServer } = require('ws');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-eventsub-'));
process.env.QUEUEIFY_DATA_DIR = sandbox;
process.env.QUEUEIFY_WIDGET_URL = 'http://127.0.0.1:9';

const root = path.join(__dirname, '..');
const twitchAuthPath = require.resolve(path.join(root, 'services', 'twitchAuth'));
const eventsubPath = require.resolve(path.join(root, 'eventsub'));

// What the fake Helix answers; each test sets its own.
let helix = () => ({ status: 500, body: {} });
const asked = [];

require.cache[twitchAuthPath] = {
    id: twitchAuthPath,
    filename: twitchAuthPath,
    loaded: true,
    exports: {
        async fetchTwitch(url) {
            const endpoint = url.replace('https://api.twitch.tv/helix/', '');
            asked.push(endpoint);
            const { status, body } = helix(endpoint);
            return { ok: status < 300, status, json: async () => body };
        },
        async getVerifiedAccessToken() { return 'fake'; },
    },
};

/** A fake EventSub server: welcomes every connection, and notes when. */
async function fakeTwitch() {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise(resolve => server.once('listening', resolve));
    const connections = [];
    server.on('connection', ws => {
        connections.push(Date.now());
        ws.send(JSON.stringify({
            metadata: { message_type: 'session_welcome' },
            payload: { session: { id: `session-${connections.length}`, keepalive_timeout_seconds: 30 } },
        }));
    });
    process.env.QUEUEIFY_EVENTSUB_URL = `ws://127.0.0.1:${server.address().port}`;
    return { connections, close: () => new Promise(resolve => server.close(resolve)) };
}

function capture(method) {
    const lines = [];
    const original = console[method];
    console[method] = (...args) => lines.push(args.join(' '));
    return { lines, restore: () => { console[method] = original; } };
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test.after(() => {
    delete require.cache[twitchAuthPath];
    fs.rmSync(sandbox, { recursive: true, force: true });
});

test('the channel saved after eventsub.js loads is the one it asks about', async () => {
    delete process.env.TWITCH_BROADCASTER_USERNAME;
    const startEventSub = require(eventsubPath);

    // Now the dashboard's Twitch step finishes, the way a first run goes.
    process.env.TWITCH_BROADCASTER_USERNAME = 'mychannel';

    asked.length = 0;
    helix = endpoint => {
        if (endpoint.startsWith('users?')) return { status: 200, body: { data: [{ id: '42', broadcaster_type: 'affiliate' }] } };
        if (endpoint.startsWith('channel_points/')) return { status: 200, body: { data: [] } };
        if (endpoint.startsWith('streams')) return { status: 200, body: { data: [] } };
        return { status: 202, body: {} };
    };

    const twitch = await fakeTwitch();
    const log = capture('log');
    const errors = capture('error');
    const eventSub = startEventSub({});
    try {
        await wait(600);
    } finally {
        eventSub.stop();
        log.restore();
        errors.restore();
        await twitch.close();
    }

    assert.ok(asked.includes('users?login=mychannel'), `asked: ${asked.join(', ')}`);
    assert.ok(!asked.some(endpoint => endpoint.includes('undefined')), `asked: ${asked.join(', ')}`);
    assert.deepStrictEqual(errors.lines, []);
    assert.strictEqual(twitch.connections.length, 1);
});

test('a setup that keeps failing backs off and says so once', async () => {
    process.env.TWITCH_BROADCASTER_USERNAME = 'mychannel';
    const startEventSub = require(eventsubPath);
    helix = () => ({ status: 500, body: { message: 'Twitch is down' } });

    const twitch = await fakeTwitch();
    const errors = capture('error');
    const warnings = capture('warn');
    const eventSub = startEventSub({});
    try {
        await wait(3600);
    } finally {
        eventSub.stop();
        errors.restore();
        warnings.restore();
        await twitch.close();
    }

    // 1s, then 2s: three connections in 3.6s. Retrying at a flat second, as
    // it used to, makes four, with two lines printed for each.
    const [first, second, third] = twitch.connections;
    assert.strictEqual(twitch.connections.length, 3, `connected at +${twitch.connections.map(t => t - first).join(', +')}ms`);
    assert.ok(third - second > (second - first) * 1.5, 'the wait between attempts grows');

    assert.strictEqual(errors.lines.filter(line => line.includes('EventSub setup failed')).length, 1, errors.lines.join('\n'));
    assert.strictEqual(warnings.lines.filter(line => line.includes('reconnecting')).length, 1, warnings.lines.join('\n'));
});

test('no channel set is a plain message, not a lookup of "undefined"', async () => {
    delete process.env.TWITCH_BROADCASTER_USERNAME;
    const startEventSub = require(eventsubPath);
    asked.length = 0;
    helix = () => ({ status: 200, body: { data: [] } });

    const twitch = await fakeTwitch();
    const errors = capture('error');
    const warnings = capture('warn');
    const eventSub = startEventSub({});
    try {
        await wait(400);
    } finally {
        eventSub.stop();
        errors.restore();
        warnings.restore();
        await twitch.close();
    }

    assert.ok(!asked.some(endpoint => endpoint.startsWith('users?')), `asked: ${asked.join(', ')}`);
    assert.match(errors.lines.join('\n'), /No Twitch channel is set/);
});

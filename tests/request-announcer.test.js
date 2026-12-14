const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-announce-'));

// syncQueue reaches history.js, which resolves its path at load.
process.env.QUEUEIFY_DATA_DIR = sandbox;
process.env.QUEUEIFY_HISTORY_FILE = path.join(sandbox, 'queue-history.jsonl');
process.env.QUEUEIFY_WIDGET_URL = 'http://127.0.0.1:9';

const spotifyPath = require.resolve('../spotify.js');
const historyPath = require.resolve('../services/history');
const syncQueuePath = require.resolve('../services/syncQueue.js');
const announcerPath = require.resolve('../services/requestAnnouncer.js');
const messagesPath = require.resolve('../services/messages.js');
const reload = [spotifyPath, historyPath, syncQueuePath, announcerPath, messagesPath];

for (const module of reload) delete require.cache[module];

require.cache[spotifyPath] = {
    id: spotifyPath, filename: spotifyPath, loaded: true,
    exports: { getUserQueue: async () => ({ queue: [] }), getCurrentTrack: async () => ({ id: 'whatever' }) }
};
require.cache[messagesPath] = {
    id: messagesPath, filename: messagesPath, loaded: true,
    exports: {
        sayMessage: () => {},
        message: (key, values) => `${key}|${values.name}|${values.artists}|${values.queuedBy}`
    }
};

const syncQueue = require('../services/syncQueue');
const { createRequestAnnouncer } = require('../services/requestAnnouncer');
const history = require('../services/history');

test.after(async () => {
    await history.flush();
    for (const key of ['QUEUEIFY_DATA_DIR', 'QUEUEIFY_HISTORY_FILE']) delete process.env[key];
    for (const module of reload) delete require.cache[module];
    fs.rmSync(sandbox, { recursive: true, force: true });
});

const request = {
    id: 'TRACK1',
    name: 'Around the World',
    artists: 'Daft Punk',
    durationMs: 429000,
    lastProgressMs: 1200,
    queuedBy: 'NyxTheCat',
    queuedAt: '2026-12-13T20:00:00.000Z',
    startedAt: '2026-12-13T20:04:00.000Z'
};

function announcer(state = {}) {
    const said = [];
    const it = createRequestAnnouncer({
        say: text => said.push(text),
        state: { announceRequests: true, activeTrack: null, ...state }
    });
    return { said, ...it };
}

test('a request starting is announced with its song and who queued it', () => {
    const { said, requestStarted } = announcer();

    requestStarted(request);
    assert.deepStrictEqual(said, ['playback.requestStarted|Around the World|Daft Punk|NyxTheCat']);
});

test('once per request: replaying or scrubbing back is not a new announcement', () => {
    const { said, requestStarted } = announcer();

    requestStarted(request);
    requestStarted({ ...request, startedAt: '2026-12-13T20:05:00.000Z', lastProgressMs: 0 });
    assert.strictEqual(said.length, 1);

    // The same song asked for again is a new request, and is said again.
    requestStarted({ ...request, queuedAt: '2026-12-13T20:30:00.000Z' });
    assert.strictEqual(said.length, 2);
});

test('a song nobody asked for is never announced', () => {
    const { said, requestStarted } = announcer();

    requestStarted({ ...request, queuedBy: null });
    requestStarted(null);
    assert.deepStrictEqual(said, []);
});

test('switched off in the dashboard, nothing is said - and switching it on mid-song does not say it late', () => {
    const said = [];
    const state = { announceRequests: false, activeTrack: null };
    const { requestStarted } = createRequestAnnouncer({ say: text => said.push(text), state });

    requestStarted(request);
    state.announceRequests = true;
    requestStarted(request);
    assert.deepStrictEqual(said, [], 'that request was already passed over');

    requestStarted({ ...request, id: 'TRACK2', queuedAt: '2026-12-13T20:10:00.000Z' });
    assert.strictEqual(said.length, 1, 'the next one is announced');
});

test('restarting the bot mid-song does not announce it again', () => {
    const { said, requestStarted } = announcer({ activeTrack: request });

    requestStarted(request);
    assert.deepStrictEqual(said, []);
});

test('a request first seen in its last seconds is not announced as starting', () => {
    const { said, requestStarted } = announcer();

    requestStarted({ ...request, lastProgressMs: request.durationMs - 5000 });
    assert.deepStrictEqual(said, []);
});

test('syncQueue tells the announcer once, however often it syncs', async () => {
    const heard = [];
    const stop = syncQueue.onRequestStart(track => heard.push(track.queuedBy));
    const state = { updateActiveTrack: () => request };

    try {
        await syncQueue(state);
        await syncQueue(state);
        assert.deepStrictEqual(heard, ['NyxTheCat']);
    } finally {
        stop();
    }
});

test('a listener that throws does not break the sync', async () => {
    const stop = syncQueue.onRequestStart(() => { throw new Error('chat is down'); });
    const state = { updateActiveTrack: () => ({ ...request, startedAt: '2026-12-13T21:00:00.000Z' }) };

    try {
        assert.strictEqual(await syncQueue(state), true);
    } finally {
        stop();
    }
});

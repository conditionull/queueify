const test = require('node:test');
const logFiles = require('./log-files');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-streamlog-'));
const historyFile = path.join(sandbox, 'queue-history.jsonl');

// Before the requires: history.js resolves its path at load.
process.env.QUEUEIFY_DATA_DIR = sandbox;
process.env.QUEUEIFY_HISTORY_FILE = historyFile;

const historyPath = require.resolve('../services/history');
const streamLogPath = require.resolve('../services/streamLog');
delete require.cache[historyPath];
delete require.cache[streamLogPath];
const history = require('../services/history');
const streamLog = require('../services/streamLog');

test.after(() => {
    delete process.env.QUEUEIFY_DATA_DIR;
    delete process.env.QUEUEIFY_HISTORY_FILE;
    delete require.cache[historyPath];
    delete require.cache[streamLogPath];
    fs.rmSync(sandbox, { recursive: true, force: true });
});

async function events() {
    await history.flush();
    if (!logFiles.exists(historyFile)) return [];
    return logFiles.read(historyFile).split('\n').filter(Boolean).map(line => JSON.parse(line));
}

function fresh(lines = []) {
    logFiles.write(historyFile, lines.map(line => JSON.stringify(line) + '\n').join(''));
    streamLog.reset();
}

const live = startedAt => async () => ({ data: [{ id: 'x', type: 'live', started_at: startedAt }] });
const offline = async () => ({ data: [] });

test('the same broadcast seen at boot and from EventSub is written once', async () => {
    fresh();
    await streamLog.checkLive('1', live('2027-01-04T20:00:00Z'));
    streamLog.noteOnline({ startedAt: '2027-01-04T20:00:00Z', kind: 'live' });

    const written = await events();
    assert.strictEqual(written.length, 1);
    assert.deepStrictEqual(
        { type: written[0].type, state: written[0].state, startedAt: written[0].startedAt },
        { type: 'stream', state: 'online', startedAt: '2027-01-04T20:00:00Z' }
    );
});

test('an offline closes the stream that was open, and only once', async () => {
    fresh();
    streamLog.noteOnline({ startedAt: '2027-01-04T20:00:00Z' });
    streamLog.noteOffline();
    streamLog.noteOffline();

    const written = await events();
    assert.deepStrictEqual(written.map(event => event.state), ['online', 'offline']);
    assert.strictEqual(written[1].startedAt, '2027-01-04T20:00:00Z');
    assert.strictEqual(written[1].kind, null);
});

test('a stream that ended while the bot was closed is closed late, before the next opens', async () => {
    // Dated before any clock this runs on: each year has its own file, read oldest first.
    fresh([{ v: 1, t: '2025-01-04T20:00:01Z', type: 'stream', state: 'online', startedAt: '2025-01-04T20:00:00Z' }]);
    await streamLog.checkLive('1', live('2027-01-06T19:00:00Z'));

    const written = await events();
    assert.deepStrictEqual(written.map(event => [event.state, event.kind ?? null]), [
        ['online', null],
        ['offline', 'late'],
        ['online', 'live']
    ]);
});

test('booting offline after a stream that was never closed closes it late', async () => {
    // Dated before any clock this runs on: each year has its own file, read oldest first.
    fresh([{ v: 1, t: '2025-01-04T20:00:01Z', type: 'stream', state: 'online', startedAt: '2025-01-04T20:00:00Z' }]);
    await streamLog.checkLive('1', offline);
    await streamLog.checkLive('1', offline);

    const written = await events();
    assert.deepStrictEqual(written.map(event => [event.state, event.kind ?? null]), [['online', null], ['offline', 'late']]);
});

test('a live check notes how many are watching', async () => {
    fresh();
    await streamLog.checkLive('1', async () => ({ data: [{ type: 'live', started_at: '2027-01-02T20:00:00Z', viewer_count: 42 }] }));
    await streamLog.checkLive('1', async () => ({ data: [{ type: 'live', started_at: '2027-01-02T20:00:00Z', viewer_count: 57 }] }));

    const viewers = (await events()).filter(event => event.type === 'viewers');
    assert.deepStrictEqual(viewers.map(event => event.count), [42, 57]);
    assert.ok(viewers.every(event => event.startedAt === '2027-01-02T20:00:00Z'));
    assert.strictEqual(streamLog.isLive(), true);

    // Offline: nothing to count.
    await streamLog.checkLive('1', async () => ({ data: [] }));
    assert.strictEqual((await events()).filter(event => event.type === 'viewers').length, 2);
    assert.strictEqual(streamLog.isLive(), false);
});

test('!np asks, and how far the last song got are written down', async () => {
    fresh();
    history.recordAsk({ trackId: 'T1', by: 'Nyx' });
    history.recordHeard({
        track: { id: 'T2', name: 'Two', durationMs: 200000 },
        startedAt: 1000,
        progressMs: 0,
        previous: { trackId: 'T1', progressMs: 181000, seenAt: 900 }
    });
    history.recordHeard({ track: { id: 'T3', name: 'Three' }, startedAt: 2000, progressMs: 0 });

    const [ask, heard, first] = await events();
    assert.deepStrictEqual([ask.trackId, ask.by], ['T1', 'nyx']);
    assert.deepStrictEqual(heard.previous, { trackId: 'T1', progressMs: 181000, seenAt: 900 });
    assert.strictEqual(first.previous, null);
});

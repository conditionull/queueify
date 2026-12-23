const test = require('node:test');
const logFiles = require('./log-files');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Set before the require: history.js resolves its path at load.
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-history-read-'));
process.env.QUEUEIFY_DATA_DIR = sandbox;
process.env.QUEUEIFY_HISTORY_FILE = path.join(sandbox, 'queue-history.jsonl');
delete require.cache[require.resolve('../services/history')];
const history = require('../services/history');

test.after(() => {
    delete process.env.QUEUEIFY_DATA_DIR;
    delete process.env.QUEUEIFY_HISTORY_FILE;
    delete require.cache[require.resolve('../services/history')];
    fs.rmSync(sandbox, { recursive: true, force: true });
});

// Names and songs whose characters take two, three, and four bytes, so that
// small pieces cut through the middle of them.
const events = [
    { v: 1, type: 'request', user: { login: 'zoë' }, track: { name: 'Café del Mar' } },
    { v: 1, type: 'request', user: { login: 'ゆき' }, track: { name: '夜に駆ける' } },
    { v: 1, type: 'request', user: { login: 'nyx' }, track: { name: '🎧 Around the World 🌍' } },
    { v: 1, type: 'chat', minute: '2027-01-01T00:00:00.000Z', messages: 4, chatters: 2 }
];

const body = [
    JSON.stringify(events[0]),
    '',                                  // a blank line
    JSON.stringify(events[1]) + '\r',    // a line saved with Windows line endings
    '{"v":1,"type":"broken"',            // a line that will not parse
    JSON.stringify(events[2]),
    '   ',
    JSON.stringify(events[3]),
    '{"v":1,"type":"torn'                // a hard kill mid-write, no newline after
].join('\n');

test('every piece size reads the same events, skipping what will not parse', () => {
    logFiles.write(process.env.QUEUEIFY_HISTORY_FILE, body);
    for (let chunkBytes = 1; chunkBytes <= 64; chunkBytes += 1) {
        assert.deepStrictEqual(history.readEvents({ chunkBytes }), events, `pieces of ${chunkBytes} bytes`);
    }
    assert.deepStrictEqual(history.readEvents(), events);
});

test('a missing log is an empty one', () => {
    logFiles.remove(process.env.QUEUEIFY_HISTORY_FILE);
    assert.deepStrictEqual(history.readEvents(), []);
});

test('the last line is read whether or not it ends in a newline', () => {
    logFiles.write(process.env.QUEUEIFY_HISTORY_FILE, JSON.stringify(events[0]) + '\n' + JSON.stringify(events[1]));
    assert.deepStrictEqual(history.readEvents({ chunkBytes: 5 }), events.slice(0, 2));
    logFiles.write(process.env.QUEUEIFY_HISTORY_FILE, JSON.stringify(events[0]) + '\n' + JSON.stringify(events[1]) + '\n');
    assert.deepStrictEqual(history.readEvents({ chunkBytes: 5 }), events.slice(0, 2));
});

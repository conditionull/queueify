const test = require('node:test');
const assert = require('node:assert');

// msAhead is pure: no Spotify, no files. Required through a stubbed spotify.js
// all the same, so loading syncQueue can never reach the real one.
const spotifyPath = require.resolve('../spotify');
require.cache[spotifyPath] = { id: spotifyPath, filename: spotifyPath, loaded: true, exports: {} };
const historyPath = require.resolve('../services/history');
require.cache[historyPath] = { id: historyPath, filename: historyPath, loaded: true, exports: {} };
const { msAhead } = require('../services/syncQueue');

const track = (id, durationMs = 180000) => ({ id, ids: [id], durationMs });

test('the wait is the songs ahead of where the request went in', () => {
    const before = [track('a', 100000), track('b', 200000), track('p', 999999)];
    const after = [track('a', 100000), track('b', 200000), track('new'), track('p', 999999)];
    assert.strictEqual(msAhead(before, after), 300000);
});

test('going in first means no songs ahead', () => {
    assert.strictEqual(msAhead([track('p')], [track('new'), track('p')]), 0);
});

test('next to another copy of the same song the wait is still known', () => {
    const before = [track('a', 60000), track('x', 120000)];
    const after = [track('a', 60000), track('x', 120000), track('x', 120000)];
    assert.strictEqual(msAhead(before, after), 180000);
});

test('a queue that moved in between gives no wait rather than a wrong one', () => {
    assert.strictEqual(msAhead([track('a'), track('b')], [track('b'), track('new')]), null);
    assert.strictEqual(msAhead([track('a')], [track('a'), track('new'), track('z')]), null);
    assert.strictEqual(msAhead(null, [track('new')]), null);
});

test('a song ahead with no length gives no wait', () => {
    assert.strictEqual(msAhead([{ id: 'a', ids: ['a'] }], [{ id: 'a', ids: ['a'] }, track('new')]), null);
});

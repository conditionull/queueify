const test = require('node:test');
const assert = require('node:assert');

// Stubbed so nothing reads or watches config/messages.json.
const messagesPath = require.resolve('../services/messages');
const commandPath = require.resolve('../commands/songlimit');
const said = [];
delete require.cache[commandPath];
require.cache[messagesPath] = {
    id: messagesPath, filename: messagesPath, loaded: true,
    exports: { sayMessage: (client, channel, key, values = {}) => said.push([key, values.limit]) }
};
const songlimit = require('../commands/songlimit');

test.after(() => {
    delete require.cache[messagesPath];
    delete require.cache[commandPath];
});

function send(args, state) {
    said.length = 0;
    songlimit.execute({ client: {}, channel: '#test', args, state });
    return said[0];
}

test('!songlimit shows, sets, and turns off the per-viewer limit', () => {
    let saves = 0;
    const state = { maxSongsPerViewer: 0, saveSettings() { saves += 1; } };

    assert.deepStrictEqual(send([], state), ['settings.songLimitOff', undefined]);

    assert.deepStrictEqual(send(['3'], state), ['settings.songLimitUpdated', '3 songs']);
    assert.strictEqual(state.maxSongsPerViewer, 3);
    assert.deepStrictEqual(send([], state), ['settings.currentSongLimit', '3 songs']);

    assert.deepStrictEqual(send(['1'], state), ['settings.songLimitUpdated', '1 song']);

    assert.deepStrictEqual(send(['OFF'], state), ['settings.songLimitDisabled', undefined]);
    assert.strictEqual(state.maxSongsPerViewer, 0);
    assert.strictEqual(saves, 3);
});

test('!songlimit refuses anything outside 0-50 and leaves the limit alone', () => {
    const state = { maxSongsPerViewer: 2, saveSettings() { throw new Error('should not save'); } };

    for (const bad of ['51', '-1', '2.5', 'lots']) {
        assert.deepStrictEqual(send([bad], state), ['settings.invalidSongLimit', undefined], bad);
    }
    assert.strictEqual(state.maxSongsPerViewer, 2);
});

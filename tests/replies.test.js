const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Set before anything is required: core/state and messages.js read their
// files at load, and the real ones hold the streamer's own settings.
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-replies-'));
process.env.QUEUEIFY_DATA_DIR = sandbox;
process.env.QUEUEIFY_SETTINGS_FILE = path.join(sandbox, 'queue-settings.json');
process.env.QUEUEIFY_MESSAGES_FILE = path.join(sandbox, 'messages.local.json');
process.env.QUEUEIFY_SHIPPED_MESSAGES_FILE = path.join(sandbox, 'messages.json');
process.env.QUEUEIFY_WIDGET_URL = 'http://127.0.0.1:9';
const fresh = ['../core/state', '../services/messages', '../services/replies', '../services/adminConfig', '../services/requestAnnouncer', '../services/runCommand', '../services/recapNotices'];
for (const mod of fresh) delete require.cache[require.resolve(mod)];

const state = require('../core/state');
const { sayMessage } = require('../services/messages');
const { allowed, asModCommand } = require('../services/replies');
const adminConfig = require('../services/adminConfig');
const { createRequestAnnouncer } = require('../services/requestAnnouncer');

test.after(async () => {
    // Let the debounced settings write land in the sandbox before it goes.
    await new Promise(resolve => setTimeout(resolve, 600));
    for (const key of ['QUEUEIFY_DATA_DIR', 'QUEUEIFY_SETTINGS_FILE', 'QUEUEIFY_MESSAGES_FILE', 'QUEUEIFY_SHIPPED_MESSAGES_FILE']) delete process.env[key];
    for (const mod of fresh) delete require.cache[require.resolve(mod)];
    fs.rmSync(sandbox, { recursive: true, force: true });
});

function chat() {
    const said = [];
    return { said, client: { say: (channel, text) => { said.push(text); return Promise.resolve(); } } };
}

function settings(overrides) {
    state.botReplies = true;
    state.mutedMessages = [];
    Object.assign(state, overrides);
}

test('replies are said as before when nothing is switched off', async () => {
    settings({});
    const { said, client } = chat();
    assert.strictEqual(await sayMessage(client, '#c', 'queue.added', { username: 'ada', count: 1 }), true);
    assert.strictEqual(said.length, 1);
});

test('with bot replies off, a viewer hears nothing, but a mod\'s command is still answered', async () => {
    settings({ botReplies: false });
    const { said, client } = chat();

    assert.strictEqual(await sayMessage(client, '#c', 'queue.added', { username: 'ada', count: 1 }), false);
    assert.deepStrictEqual(said, []);

    // Through an await and a timer, the way a command's reply comes later.
    await asModCommand(async () => {
        await new Promise(resolve => setTimeout(resolve, 5));
        await sayMessage(client, '#c', 'settings.queueClosed', {});
    });
    assert.strictEqual(said.length, 1);

    // Once the mod's command is done, quiet again.
    await sayMessage(client, '#c', 'queue.added', { username: 'ada', count: 1 });
    assert.strictEqual(said.length, 1);
});

test('a message switched off is never said, not even to a mod', async () => {
    settings({ mutedMessages: ['queue.added', 'settings.queueClosed'] });
    const { said, client } = chat();
    await sayMessage(client, '#c', 'queue.added', { username: 'ada', count: 1 });
    await asModCommand(() => sayMessage(client, '#c', 'settings.queueClosed', {}));
    await sayMessage(client, '#c', 'queue.tooLong', { username: 'ada', maxSeconds: 600 });
    assert.deepStrictEqual(said.length, 1, 'only the message still on');
});

test('what the bot says on its own is never counted as answering a mod', () => {
    settings({ botReplies: false });
    // A mod's !skip starts the next song, and its announcement comes from
    // inside the mod's command.
    asModCommand(() => {
        assert.strictEqual(allowed('playback.requestStarted', state, { reply: false }), false);
        assert.strictEqual(allowed('playback.skipped', state), true);
    });
});

test('the request announcement stays quiet with bot replies off', () => {
    const said = [];
    const fakeState = { announceRequests: true, botReplies: false, mutedMessages: [], activeTrack: null };
    const announcer = createRequestAnnouncer({ say: text => said.push(text), state: fakeState });
    const track = { id: 't1', name: 'Song', artists: 'A', queuedBy: 'ada', queuedAt: '2027-01-01T00:00:00Z', durationMs: 200000, lastProgressMs: 0 };
    assert.strictEqual(announcer.requestStarted(track), null);

    fakeState.botReplies = true;
    assert.ok(announcer.requestStarted({ ...track, queuedAt: '2027-01-01T00:05:00Z' }));
    assert.strictEqual(said.length, 1);
});

test('the dashboard saves which messages are off, and refuses ones that do not exist', () => {
    settings({});
    assert.deepStrictEqual(adminConfig.writeMutedMessages(['queue.added', 'queue.added', 'playback.requestStarted']), ['queue.added', 'playback.requestStarted']);
    assert.deepStrictEqual(state.mutedMessages, ['queue.added', 'playback.requestStarted']);

    const queue = adminConfig.readMessages().find(group => group.category === 'queue');
    assert.strictEqual(queue.messages.find(entry => entry.key === 'added').muted, true);
    assert.strictEqual(queue.messages.find(entry => entry.key === 'tooLong').muted, false);

    assert.throws(() => adminConfig.writeMutedMessages(['queue.nope']), /no message called/);
    assert.throws(() => adminConfig.writeMutedMessages('queue.added'), /must be a list/);
    assert.deepStrictEqual(state.mutedMessages, ['queue.added', 'playback.requestStarted'], 'a refused save changes nothing');
});

test('a mod hears that their command failed with bot replies off, and a viewer does not', async () => {
    const runCommand = require('../services/runCommand');
    const failing = { modOnly: true, execute: async () => { throw new Error('Twitch said no'); } };
    settings({ botReplies: false });
    const { said, client } = chat();
    const quiet = console.error;
    console.error = () => {};
    try {
        await runCommand(failing, 'redeemoff', { client, channel: '#c', username: 'moddy', isMod: true });
        assert.strictEqual(said.length, 1);
        await runCommand({ ...failing, modOnly: false }, 'q', { client, channel: '#c', username: 'ada', isMod: false });
        assert.strictEqual(said.length, 1);
    } finally {
        console.error = quiet;
    }
});

test('the thanks for opening a recap follows both switches', () => {
    const recapNotices = require('../services/recapNotices');
    const said = [];
    const reply = overrides => {
        settings(overrides);
        said.length = 0;
        recapNotices.sayThanks(text => said.push(text), 'Enjoy it!');
        return said.length;
    };
    assert.strictEqual(reply({}), 1);
    assert.strictEqual(reply({ mutedMessages: ['recaps.seen'] }), 0);
    assert.strictEqual(reply({ botReplies: false }), 0);
});

test('the bot replies switch is on the admin settings, on unless turned off', () => {
    assert.strictEqual(adminConfig.QUEUE_FIELDS.botReplies.type, 'boolean');
    delete require.cache[require.resolve('../core/state')];
    fs.writeFileSync(process.env.QUEUEIFY_SETTINGS_FILE, '{}');
    const loaded = require('../core/state');
    assert.strictEqual(loaded.botReplies, true);
    assert.deepStrictEqual(loaded.mutedMessages, []);
});

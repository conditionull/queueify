const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Nothing is listening here, so no test can reach a running Queueify.
process.env.QUEUEIFY_WIDGET_URL = 'http://127.0.0.1:9';

const twitchAuthPath = require.resolve('../services/twitchAuth.js');
const subOnlyPath = require.resolve('../services/subOnly.js');
const subOnlyCommandPath = require.resolve('../commands/subonly.js');
const messagesPath = require.resolve('../services/messages.js');

// A fake Twitch reward. fetchTwitch is stubbed, so nothing leaves the machine.
const twitch = { prompt: 'Paste a Spotify track URL', exists: true, refuse: null, calls: [] };

function respond(status, body) {
    return { ok: status >= 200 && status < 300, status, json: async () => body };
}

const fetchTwitch = async (url, options = {}) => {
    const method = options.method || 'GET';
    twitch.calls.push(method);

    if (twitch.refuse) return respond(403, { message: twitch.refuse });
    if (!twitch.exists) return respond(200, { data: [] });

    if (method === 'PATCH') twitch.prompt = JSON.parse(options.body).prompt;
    return respond(200, { data: [{ id: 'R1', prompt: twitch.prompt }] });
};

for (const module of [twitchAuthPath, subOnlyPath, subOnlyCommandPath, messagesPath]) delete require.cache[module];
require.cache[twitchAuthPath] = { id: twitchAuthPath, filename: twitchAuthPath, loaded: true, exports: { fetchTwitch } };

const said = [];
require.cache[messagesPath] = {
    id: messagesPath, filename: messagesPath, loaded: true,
    exports: { sayMessage: (client, channel, key, values) => said.push({ key, values }), message: key => key }
};

const subOnlyReward = require('../services/subOnly');
const { subStatus } = subOnlyReward;
const subonly = require('../commands/subonly');

test.after(() => {
    for (const module of [twitchAuthPath, subOnlyPath, subOnlyCommandPath, messagesPath]) delete require.cache[module];
});

function fakeState(overrides = {}) {
    return {
        subOnly: false,
        subOnlySuffix: '[SUBS ONLY]',
        spotifyRewardId: 'R1',
        broadcasterId: 'B1',
        saved: 0,
        saveSettings() { this.saved += 1; },
        ...overrides
    };
}

function resetTwitch(prompt = 'Paste a Spotify track URL') {
    Object.assign(twitch, { prompt, exists: true, refuse: null, calls: [] });
    said.length = 0;
}

/* ------------------------------------------------------- the description */

test('the note goes on the end once, and comes off whole', () => {
    const { desiredPrompt } = subOnlyReward;
    const on = { subOnly: true, suffix: '[SUBS ONLY]' };
    const off = { subOnly: false, suffix: '[SUBS ONLY]' };

    assert.strictEqual(desiredPrompt('Paste a link', on), 'Paste a link [SUBS ONLY]');
    assert.strictEqual(desiredPrompt('Paste a link [SUBS ONLY]', on), 'Paste a link [SUBS ONLY]', 'never twice');
    assert.strictEqual(desiredPrompt('Paste a link [SUBS ONLY] [SUBS ONLY]', off), 'Paste a link', 'a doubled note comes off whole');
    assert.strictEqual(desiredPrompt('Paste a link [SUBS ONLY]  ', off), 'Paste a link');
    assert.strictEqual(desiredPrompt('', on), '[SUBS ONLY]', 'no stray space before it');
    assert.strictEqual(desiredPrompt('[SUBS ONLY] songs here', off), '[SUBS ONLY] songs here',
        'only the end is touched - the streamer\'s own words stay');
});

test('changing the note swaps the old one for the new one', () => {
    const prompt = subOnlyReward.desiredPrompt('Paste a link [SUBS ONLY]', {
        subOnly: true, suffix: '(subs only)', previousSuffixes: ['[SUBS ONLY]']
    });
    assert.strictEqual(prompt, 'Paste a link (subs only)');

    const off = subOnlyReward.desiredPrompt('Paste a link [SUBS ONLY]', {
        subOnly: false, suffix: '(subs only)', previousSuffixes: ['[SUBS ONLY]']
    });
    assert.strictEqual(off, 'Paste a link', 'switched off with a new note, the old one still comes off');
});

test('the reward on Twitch follows the setting, and is left alone when it already does', async () => {
    resetTwitch();
    const state = fakeState({ subOnly: true });

    let result = await subOnlyReward.syncRewardPrompt({ state });
    assert.strictEqual(result.changed, true);
    assert.strictEqual(twitch.prompt, 'Paste a Spotify track URL [SUBS ONLY]');

    twitch.calls.length = 0;
    result = await subOnlyReward.syncRewardPrompt({ state });
    assert.strictEqual(result.changed, false);
    assert.deepStrictEqual(twitch.calls, ['GET'], 'nothing written when nothing differs');

    state.subOnly = false;
    await subOnlyReward.syncRewardPrompt({ state });
    assert.strictEqual(twitch.prompt, 'Paste a Spotify track URL');
});

test('a description edited on Twitch keeps the edit', async () => {
    resetTwitch('Any song you like!');
    await subOnlyReward.syncRewardPrompt({ state: fakeState({ subOnly: true }) });
    assert.strictEqual(twitch.prompt, 'Any song you like! [SUBS ONLY]');
});

test('no reward yet is nothing to do, not a failure', async () => {
    resetTwitch();
    const result = await subOnlyReward.syncRewardPrompt({ state: fakeState({ subOnly: true, spotifyRewardId: null }) });
    assert.deepStrictEqual(result, { skipped: true });
    assert.deepStrictEqual(twitch.calls, [], 'Twitch is not asked');
});

test('Twitch refusing the change is reported, and a reward gone from Twitch too', async () => {
    resetTwitch();
    twitch.refuse = 'Client-Id header must match';
    await assert.rejects(() => subOnlyReward.syncRewardPrompt({ state: fakeState({ subOnly: true }) }), /Client-Id/);

    resetTwitch();
    twitch.exists = false;
    await assert.rejects(() => subOnlyReward.syncRewardPrompt({ state: fakeState({ subOnly: true }) }), /not on Twitch/);
});

/* ----------------------------------------------------------- the command */

test('!subonly on and off switch it, save it, and update the reward', async () => {
    resetTwitch();
    const state = fakeState();

    await subonly.execute({ client: {}, channel: '#c', state, args: ['on'] });
    assert.strictEqual(state.subOnly, true);
    assert.strictEqual(state.saved, 1);
    assert.deepStrictEqual(said.map(each => each.key), ['settings.subOnlyOn']);
    assert.strictEqual(twitch.prompt, 'Paste a Spotify track URL [SUBS ONLY]');

    said.length = 0;
    await subonly.execute({ client: {}, channel: '#c', state, args: ['ON'] });
    assert.deepStrictEqual(said.map(each => each.key), ['settings.subOnlyAlreadyOn']);
    assert.strictEqual(state.saved, 1, 'nothing to save');

    said.length = 0;
    await subonly.execute({ client: {}, channel: '#c', state, args: ['off'] });
    assert.strictEqual(state.subOnly, false);
    assert.deepStrictEqual(said.map(each => each.key), ['settings.subOnlyOff']);
    assert.strictEqual(twitch.prompt, 'Paste a Spotify track URL');
});

test('!subonly with anything else only says how to use it', async () => {
    resetTwitch();
    const state = fakeState();

    for (const args of [[], ['maybe']]) {
        said.length = 0;
        await subonly.execute({ client: {}, channel: '#c', state, args });
        assert.deepStrictEqual(said.map(each => each.key), ['settings.subOnlyUsage']);
    }
    assert.strictEqual(state.subOnly, false);
    assert.deepStrictEqual(twitch.calls, []);
});

test('!subonly still turns non-subs away when Twitch will not take the description', async () => {
    resetTwitch();
    twitch.refuse = 'Client-Id header must match';
    const state = fakeState();

    await subonly.execute({ client: {}, channel: '#c', state, args: ['on'] });

    assert.strictEqual(state.subOnly, true, 'the setting stands');
    assert.deepStrictEqual(said.map(each => each.key), ['settings.subOnlyOn', 'settings.subOnlyRewardFailed']);
    assert.match(said[1].values.reason, /Client-Id/);
});

/* ------------------------------------------------------------ who may ask */

test('subs and the streamer may queue; non-subs and mods may not; an unknown redeemer is unknown', () => {
    const state = { broadcasterId: 'B1' };
    const ask = (requester, username = 'viewer', channel = '#streamer') => subStatus({ requester, username, channel, state });

    assert.strictEqual(ask({ sub: true, subTier: 1 }), true);
    assert.strictEqual(ask({ sub: true }), true);
    assert.strictEqual(ask({ subTier: 3 }), true);
    assert.strictEqual(ask({ sub: false, subTier: 0 }), false);
    assert.strictEqual(ask({ sub: false, mod: true }), false, 'sub-only means subs');

    // The streamer cannot sub to their own channel.
    assert.strictEqual(ask({ sub: false, userId: 'B1' }), true, 'by id, as a redeem has it');
    assert.strictEqual(ask({ sub: false }, 'Streamer', '#streamer'), true, 'by name, as chat has it');
    assert.strictEqual(ask({ sub: false, userLogin: 'streamer' }, 'Streamer', 'streamer'), true, 'a redeem\'s channel has no #');

    // A redeem from somebody Twitch would not say about and chat never saw.
    assert.strictEqual(ask({ userId: 'U9', userLogin: 'viewer' }), null);
    assert.strictEqual(ask(undefined), null);
});

/* --------------------------------------------------------- the dashboard */

test('the dashboard switches sub-only, checks the note, and updates the reward', async () => {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-subonly-'));
    const statePath = require.resolve('../core/state.js');
    const adminPath = require.resolve('../services/adminConfig.js');
    const userSettingsPath = require.resolve('../config/userSettings.js');
    const keys = ['QUEUEIFY_DATA_DIR', 'QUEUEIFY_SETTINGS_FILE', 'QUEUEIFY_USER_SETTINGS_FILE',
        'QUEUEIFY_MESSAGES_FILE', 'QUEUEIFY_SHIPPED_MESSAGES_FILE', 'QUEUEIFY_ALIASES_FILE'];

    process.env.QUEUEIFY_DATA_DIR = sandbox;
    process.env.QUEUEIFY_SETTINGS_FILE = path.join(sandbox, 'queue-settings.json');
    process.env.QUEUEIFY_USER_SETTINGS_FILE = path.join(sandbox, 'settings.js');
    process.env.QUEUEIFY_MESSAGES_FILE = path.join(sandbox, 'messages.local.json');
    process.env.QUEUEIFY_SHIPPED_MESSAGES_FILE = path.join(sandbox, 'messages.json');
    process.env.QUEUEIFY_ALIASES_FILE = path.join(sandbox, 'aliases.json');
    for (const module of [statePath, adminPath, userSettingsPath]) delete require.cache[module];

    try {
        resetTwitch();
        const state = require(statePath);
        const admin = require(adminPath);
        state.spotifyRewardId = 'R1';
        state.broadcasterId = 'B1';

        assert.strictEqual(state.subOnly, false, 'off for everybody who had Queueify before it');
        assert.strictEqual(state.subOnlySuffix, '[SUBS ONLY]');
        assert.strictEqual(state.announceRequests, true);

        await admin.writeQueueSettings({ subOnly: true });
        assert.strictEqual(twitch.prompt, 'Paste a Spotify track URL [SUBS ONLY]');

        await admin.writeQueueSettings({ subOnlySuffix: '  (subs only)  ' });
        assert.strictEqual(state.subOnlySuffix, '(subs only)', 'trimmed');
        assert.strictEqual(twitch.prompt, 'Paste a Spotify track URL (subs only)', 'the old note is replaced');

        await assert.rejects(() => admin.writeQueueSettings({ subOnlySuffix: '   ' }), /cannot be empty/);
        await assert.rejects(() => admin.writeQueueSettings({ subOnlySuffix: 'x'.repeat(51) }), /at most 50/);

        // Saved even when Twitch says no: turning non-subs away does not need it.
        twitch.refuse = 'Client-Id header must match';
        await assert.rejects(() => admin.writeQueueSettings({ subOnly: false, cooldownSeconds: 30 }), /Saved, but Twitch/);
        assert.strictEqual(state.subOnly, false);
        assert.strictEqual(state.cooldownSeconds, 30, 'and nothing else is lost with it');

        await new Promise(resolve => setTimeout(resolve, 250));
        const saved = JSON.parse(fs.readFileSync(process.env.QUEUEIFY_SETTINGS_FILE, 'utf8'));
        assert.strictEqual(saved.subOnly, false);
        assert.strictEqual(saved.subOnlySuffix, '(subs only)');
        assert.strictEqual(saved.announceRequests, true);
    } finally {
        for (const key of keys) delete process.env[key];
        for (const module of [statePath, adminPath, userSettingsPath]) delete require.cache[module];
        fs.rmSync(sandbox, { recursive: true, force: true });
    }
});

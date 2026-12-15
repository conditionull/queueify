// Twitch renewal tokens work once (https://dev.twitch.tv/docs/authentication/refresh-tokens/):
// each renewal hands back a new one, which has to be saved, and two renewals
// must never send the same one.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-refresh-'));
process.env.TWITCH_TOKEN_FILE = path.join(sandbox, 'twitch-token.json');
for (const mod of ['../twitch-token-store', '../services/twitchAuth']) delete require.cache[require.resolve(mod)];
const store = require('../twitch-token-store');
const auth = require('../services/twitchAuth');

test.after(() => {
    delete process.env.TWITCH_TOKEN_FILE;
    for (const mod of ['../twitch-token-store', '../services/twitchAuth']) delete require.cache[require.resolve(mod)];
    fs.rmSync(sandbox, { recursive: true, force: true });
});

/** Twitch as documented: a renewal token is good for one use. */
function fakeTwitch(t) {
    const used = new Set();
    let n = 0;
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        const sent = new URLSearchParams(options.body).get('refresh_token');
        calls.push(sent);
        if (used.has(sent)) return new Response(JSON.stringify({ status: 400, message: 'Invalid refresh token' }), { status: 400 });
        used.add(sent);
        n += 1;
        return new Response(JSON.stringify({ access_token: `access-${n}`, refresh_token: `refresh-${n}`, expires_in: 14000 }));
    });
    return calls;
}

test('each renewal saves the new renewal token, so the next renewal works', async t => {
    const calls = fakeTwitch(t);
    store.saveToken({ access_token: 'access-0', refresh_token: 'refresh-0', expires_at: 0, client_id: 'c' });
    assert.strictEqual(await auth.refreshAccessToken('access-0'), 'access-1');
    assert.strictEqual(store.loadToken().refresh_token, 'refresh-1');
    assert.strictEqual(await auth.refreshAccessToken('access-1'), 'access-2');
    assert.strictEqual(store.loadToken().refresh_token, 'refresh-2');
    assert.deepStrictEqual(calls, ['refresh-0', 'refresh-1']);
    assert.ok(!fs.existsSync(`${process.env.TWITCH_TOKEN_FILE}.tmp`));
});

test('many renewals at once send the renewal token once', async t => {
    const calls = fakeTwitch(t);
    store.saveToken({ access_token: 'old', refresh_token: 'only-once', expires_at: 0, client_id: 'c' });
    const results = await Promise.all(Array.from({ length: 8 }, () => auth.refreshAccessToken('old')));
    assert.deepStrictEqual(calls, ['only-once']);
    assert.ok(results.every(token => token === 'access-1'));
    // A caller still holding the old login after that gets the new one, without asking Twitch.
    assert.strictEqual(await auth.refreshAccessToken('old'), 'access-1');
    assert.strictEqual(calls.length, 1);
});

test('a refused renewal leaves the saved login as it was', async t => {
    t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ status: 400, message: 'Invalid refresh token' }), { status: 400 }));
    store.saveToken({ access_token: 'kept', refresh_token: 'kept-refresh', expires_at: 0, client_id: 'c' });
    await assert.rejects(auth.refreshAccessToken('kept'), /Invalid refresh token/);
    assert.strictEqual(store.loadToken().refresh_token, 'kept-refresh');
});

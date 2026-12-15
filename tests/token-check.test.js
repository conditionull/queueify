// The hourly Twitch token check Twitch asks every app to run.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-token-check-'));
process.env.QUEUEIFY_DATA_DIR = sandbox;
process.env.QUEUEIFY_ENV_FILE = path.join(sandbox, '.env');
process.env.TWITCH_TOKEN_FILE = path.join(sandbox, 'twitch-token.json');
fs.writeFileSync(process.env.TWITCH_TOKEN_FILE, JSON.stringify({ access_token: 'tok', refresh_token: 'r' }));
const { checkOnce } = require('../services/tokenCheck');

test.after(() => {
    delete process.env.TWITCH_TOKEN_FILE;
    fs.rmSync(sandbox, { recursive: true, force: true });
});

test('a good token is left alone, an expired one is refreshed, and no answer changes nothing', async () => {
    const refreshed = [];
    const refresh = async token => { refreshed.push(token); };
    const seen = [];
    await checkOnce({ validate: async token => { seen.push(token); return { valid: true }; }, refresh });
    assert.deepStrictEqual(seen, ['tok'], 'the sandbox token, never the real one');
    assert.strictEqual(await checkOnce({ validate: async () => ({ valid: true }), refresh }), 'valid');
    assert.strictEqual(await checkOnce({ validate: async () => null, refresh }), 'unknown');
    assert.deepStrictEqual(refreshed, []);
    assert.strictEqual(await checkOnce({ validate: async () => ({ valid: false }), refresh }), 'refreshed');
    assert.strictEqual(await checkOnce({ validate: async () => ({ valid: false }), refresh: async () => { throw new Error('no'); }, warn: () => {} }), 'expired');
});

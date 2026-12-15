// The dashboard's "your previous setup needs attention" banner comes from the
// startup check. It has to go away as soon as the problem is fixed - a new
// Twitch login - not stay until the bot restarts.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-health-'));
process.env.TWITCH_TOKEN_FILE = path.join(sandbox, 'twitch-token.json');
process.env.QUEUEIFY_ENV_FILE = path.join(sandbox, '.env');
process.env.QUEUEIFY_WIDGET_URL = 'http://127.0.0.1:9';
fs.writeFileSync(process.env.QUEUEIFY_ENV_FILE, '');
for (const mod of ['../twitch-token-store', '../setup/server']) delete require.cache[require.resolve(mod)];
const store = require('../twitch-token-store');
const server = require('../setup/server');

test.after(() => {
    delete process.env.TWITCH_TOKEN_FILE;
    delete process.env.QUEUEIFY_ENV_FILE;
    for (const mod of ['../twitch-token-store', '../setup/server']) delete require.cache[require.resolve(mod)];
    fs.rmSync(sandbox, { recursive: true, force: true });
});

const codes = () => server.buildStatus().issues.map(issue => issue.code);

test('"expired or revoked" goes away once a new login is saved, without a restart', () => {
    // At startup the login was refused and cleared.
    store.clearToken();
    server.setHealthIssues([{ code: 'twitch_token_invalid', message: 'Your saved Twitch login expired or was revoked. Reconnect Twitch.' }]);
    assert.deepStrictEqual(codes(), ['twitch_token_invalid']);
    // The streamer reconnects.
    store.saveToken({ access_token: 'fresh', refresh_token: 'r', expires_at: Date.now() + 3600e3 });
    assert.deepStrictEqual(codes(), []);
});

test('"a different app" goes away once a new login is saved', () => {
    store.clearToken();
    server.setHealthIssues([{ code: 'twitch_client_changed', message: 'x' }]);
    store.saveToken({ access_token: 'fresh2', refresh_token: 'r', expires_at: Date.now() + 3600e3 });
    assert.deepStrictEqual(codes(), []);
});

test('missing permissions stay through a renewal, which keeps the same permissions', () => {
    store.saveToken({ access_token: 'old', refresh_token: 'r', expires_at: Date.now() + 3600e3 });
    server.setHealthIssues([{ code: 'twitch_scopes_missing', message: 'x' }, { code: 'reward_unmanageable', message: 'y' }]);
    store.saveToken({ access_token: 'renewed', refresh_token: 'r2', expires_at: Date.now() + 3600e3 });
    assert.deepStrictEqual(codes(), ['twitch_scopes_missing', 'reward_unmanageable']);
    assert.ok(!JSON.stringify(server.buildStatus().issues).includes('renewed'), 'no login is sent to the page');
});

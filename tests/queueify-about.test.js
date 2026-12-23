// !queueifyabout: what it says, and that a streamer can rename it, reword it,
// and set how often it runs, like any other command.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-about-'));
process.env.QUEUEIFY_DATA_DIR = sandbox;
process.env.QUEUEIFY_SETTINGS_FILE = path.join(sandbox, 'queue-settings.json');
process.env.QUEUEIFY_MESSAGES_FILE = path.join(sandbox, 'messages.local.json');
process.env.QUEUEIFY_ALIASES_FILE = path.join(sandbox, 'aliases.local.json');
process.env.QUEUEIFY_WIDGET_URL = 'http://127.0.0.1:9';

const about = require('../commands/queueifyabout');
const admin = require('../services/adminConfig');
const state = require('../core/state');
const cooldowns = require('../services/commandCooldowns');

test.after(async () => {
    await state.flushPendingWrites?.();
    fs.rmSync(sandbox, { recursive: true, force: true });
});

async function said() {
    const lines = [];
    const client = { say: async (channel, text) => { lines.push(text); } };
    await about.execute({ client, channel: '#chan', username: 'olticul' });
    await new Promise(resolve => setTimeout(resolve, 30));
    return lines;
}

test('it links to the website and the download page', async () => {
    const [line, ...more] = await said();
    assert.deepStrictEqual(more, []);
    // On their own between spaces, or Twitch makes the next word part of the link.
    const words = line.split(' ');
    assert.ok(words.includes('https://queueify-docs.vercel.app'));
    assert.ok(words.includes('https://queueify-docs.vercel.app/download'));
    assert.ok(line.length < 480);
});

test('its wording can be changed, with only one of the links kept', async () => {
    await admin.writeMessages({ general: { about: 'Get the bot: https://queueify-docs.vercel.app/download' } });
    delete require.cache[require.resolve('../services/messages')];
    const { message } = require('../services/messages');
    assert.strictEqual(message('general.about'), 'Get the bot: https://queueify-docs.vercel.app/download');
});

test('it can be given a shorter name and its own waits', async () => {
    const row = admin.readAliases().find(command => command.name === 'queueifyabout');
    assert.deepStrictEqual(row.cooldowns, { global: 10, user: 30 });

    assert.deepStrictEqual((await admin.writeAliases({ queueifyabout: ['!Bot'] })).queueifyabout, ['bot']);

    admin.writeCommandCooldowns({ queueifyabout: { global: 60, user: 0 } });
    cooldowns.reset();
    const now = Date.now();
    assert.strictEqual(cooldowns.allow(state, 'queueifyabout', 'olticul', now), true);
    assert.strictEqual(cooldowns.allow(state, 'queueifyabout', 'nyx', now + 59000), false);
    assert.strictEqual(cooldowns.allow(state, 'queueifyabout', 'nyx', now + 60000), true);
});

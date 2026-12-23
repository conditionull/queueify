const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const path = require('path');

const { pace, standingIn, WINDOW_MS, MAX_LENGTH, JOINER } = require('../services/chatSender');

const repo = path.join(__dirname, '..');

// In its own process: a rejection nobody handles ends the process it is in,
// which here would be the test runner, and that is exactly what is checked.
test('a reply while chat is disconnected does not end the bot', () => {
    const script = `
        const fs = require('fs'), os = require('os'), path = require('path');
        const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-say-'));
        process.env.QUEUEIFY_MESSAGES_FILE = path.join(sandbox, 'messages.local.json');
        process.env.QUEUEIFY_SHIPPED_MESSAGES_FILE = path.join(sandbox, 'messages.json');
        const tmi = require('tmi.js');
        const { sayMessage } = require('./services/messages');
        // A real tmi.js client that never connected rejects every say.
        const client = new tmi.Client({ identity: { username: 'bot', password: 'oauth:x' }, channels: ['channel'] });
        sayMessage(client, '#channel', 'general.commandFailed', { username: 'viewer' })
            .then(sent => setTimeout(() => {
                console.log('alive, sent=' + sent);
                fs.rmSync(sandbox, { recursive: true, force: true });
            }, 200));
    `;
    const run = spawnSync(process.execPath, ['-e', script], { cwd: repo, encoding: 'utf8', timeout: 20000 });
    assert.strictEqual(run.status, 0, `the process ended with ${run.status}:\n${run.stderr}`);
    assert.match(run.stdout, /alive, sent=false/);
});

/* ------------------------------------------------------------- pacing */

// A chat client and a clock that only move when the test says so.
function harness({ userstate = {}, bot = 'queuebot' } = {}) {
    let time = 0;
    const timers = [];
    const sent = [];
    const client = {
        userstate,
        getUsername: () => bot,
        say: (channel, text) => {
            sent.push({ at: time, channel, text });
            return Promise.resolve([channel, text]);
        }
    };
    pace(client, {
        now: () => time,
        setTimer: (fn, ms) => {
            const timer = { at: time + ms, fn };
            timers.push(timer);
            return timer;
        }
    });
    // Runs every timer due up to `until`, in order, letting promises settle.
    async function advance(until) {
        for (;;) {
            timers.sort((a, b) => a.at - b.at);
            const next = timers[0];
            if (!next || next.at > until) break;
            timers.shift();
            time = next.at;
            next.fn();
            await new Promise(resolve => setImmediate(resolve));
        }
        time = until;
    }
    return { client, sent, advance };
}

const regular = { '#channel': { badges: {}, mod: false } };
const replies = count => Array.from({ length: count }, (_, i) => `@viewer${i} song added to queue!! DinoDance (${i + 1} in queue)`);

function assertWithinLimits(sent, { perWindow, gapMs }) {
    for (let i = 0; i < sent.length; i++) {
        const inWindow = sent.filter(m => m.at <= sent[i].at && m.at > sent[i].at - WINDOW_MS).length;
        assert.ok(inWindow <= perWindow, `${inWindow} messages in 30 s at ${sent[i].at} ms`);
        if (i > 0) assert.ok(sent[i].at - sent[i - 1].at >= gapMs, `two messages ${sent[i].at - sent[i - 1].at} ms apart`);
    }
}

test('a quiet chat gets every reply straight away, on its own', async () => {
    const { client, sent, advance } = harness({ userstate: regular });
    await client.say('#channel', 'first');
    await advance(5000);
    await client.say('#channel', 'second');
    assert.deepStrictEqual(sent.map(m => [m.at, m.text]), [[0, 'first'], [5000, 'second']]);
});

test('a burst of 40 replies stays within Twitch limits for a bot that is not a mod', async () => {
    const { client, sent, advance } = harness({ userstate: regular });
    const texts = replies(40);
    const settled = Promise.all(texts.map(text => client.say('#channel', text)));
    await advance(10 * 60 * 1000);
    await settled;

    assertWithinLimits(sent, { perWindow: 20, gapMs: 1000 });
    // Nothing dropped, nothing changed, in the order they were asked for.
    assert.deepStrictEqual(sent.flatMap(m => m.text.split(JOINER)), texts);
    assert.ok(sent.every(m => m.text.length <= MAX_LENGTH));
    assert.ok(sent.length < 10, `${sent.length} messages for 40 replies`);
});

test('replies that wait together go out together, each viewer still pinged', async () => {
    const { client, sent, advance } = harness({ userstate: regular });
    client.say('#channel', '@ada song added');
    client.say('#channel', '@bob song added');
    client.say('#channel', '@cy song added');
    await advance(5000);
    assert.deepStrictEqual(sent.map(m => m.text), ['@ada song added', `@bob song added${JOINER}@cy song added`]);
    assert.ok(sent[1].at >= 1000);
});

test('a mod bot is not held to one message a second', async () => {
    const { client, sent, advance } = harness({ userstate: { '#channel': { badges: { moderator: '1' }, mod: true } } });
    const texts = replies(30);
    const settled = Promise.all(texts.map(text => client.say('#channel', text)));
    await advance(1000);
    await settled;
    assert.strictEqual(sent.length, 30);
    assertWithinLimits(sent, { perWindow: 100, gapMs: 0 });
});

test('a mod bot that would go past 100 in 30 seconds waits too', async () => {
    const { client, sent, advance } = harness({ userstate: { '#channel': { badges: { moderator: '1' }, mod: true } } });
    const texts = replies(150);
    const settled = Promise.all(texts.map(text => client.say('#channel', text)));
    await advance(5 * 60 * 1000);
    await settled;
    assertWithinLimits(sent, { perWindow: 100, gapMs: 0 });
    assert.deepStrictEqual(sent.flatMap(m => m.text.split(JOINER)), texts);
});

test('a command such as /me is never glued to another message', async () => {
    const { client, sent, advance } = harness({ userstate: regular });
    client.say('#channel', 'first');
    client.say('#channel', '/me waves');
    client.say('#channel', '@ada song added');
    await advance(10000);
    assert.deepStrictEqual(sent.map(m => m.text), ['first', '/me waves', '@ada song added']);
});

test('a failed send rejects every reply in it, and the next one still goes', async () => {
    let time = 0;
    let connected = false;
    const timers = [];
    const delivered = [];
    // Underneath the pacing: what tmi.js does while disconnected.
    const client = pace({
        userstate: regular,
        getUsername: () => 'queuebot',
        say: (channel, text) => connected
            ? (delivered.push(text), Promise.resolve())
            : Promise.reject('Not connected to server.')
    }, { now: () => time, setTimer: (fn, ms) => timers.push({ at: time + ms, fn }) });

    const lost = [client.say('#channel', 'lost one'), client.say('#channel', 'lost two')];
    await assert.rejects(lost[0], /Not connected/);
    time = timers[0].at;
    timers.shift().fn();
    await assert.rejects(lost[1], /Not connected/);

    connected = true;
    time += 2000;
    await client.say('#channel', 'kept');
    assert.deepStrictEqual(delivered, ['kept']);
});

test('what the bot is in a channel comes from Twitch USERSTATE', () => {
    const client = { getUsername: () => 'queuebot', userstate: {} };
    assert.strictEqual(standingIn(client, '#channel'), null, 'unknown before joining');
    client.userstate['#channel'] = { badges: {}, mod: false };
    assert.strictEqual(standingIn(client, 'Channel'), 'regular');
    client.userstate['#channel'] = { badges: { vip: '1' } };
    assert.strictEqual(standingIn(client, '#channel'), 'vip');
    client.userstate['#channel'] = { badges: {}, mod: true };
    assert.strictEqual(standingIn(client, '#channel'), 'moderator');
    assert.strictEqual(standingIn(client, '#queuebot'), 'broadcaster', 'its own channel');
});

// Against tmi.js itself, with USERSTATE lines as Twitch sends them, so a
// change in how tmi.js stores them shows up here.
test('the window is told once, on joining, when the bot is not a mod', () => {
    const tmi = require('tmi.js');
    const parser = require('tmi.js/lib/parser');
    const { watchStanding, currentStanding } = require('../services/chatSender');

    const client = new tmi.Client({ options: { debug: false, skipUpdatingEmotesets: true }, identity: { username: 'queuebot', password: 'oauth:x' }, channels: ['channel'] });
    client.on('error', () => {});
    client.username = 'queuebot';
    client.getUsername = () => 'queuebot';
    client.ws = { send() {} };   // not connected: nothing leaves the test
    const lines = [];
    watchStanding(client, { log: text => lines.push(text) });

    const feed = raw => client.handleMessage(parser.msg(raw));
    feed('@badge-info=;badges=;color=;display-name=QueueBot;emote-sets=0;mod=0;subscriber=0;user-type= :tmi.twitch.tv USERSTATE #channel');
    assert.strictEqual(lines.length, 1);
    assert.match(lines[0], /\/mod queuebot/);
    assert.strictEqual(currentStanding().standing, 'regular');
    assert.match(currentStanding().hint, /isn't a mod or VIP/);

    // Modded mid-stream: the next USERSTATE says so, and the note goes.
    feed('@badge-info=;badges=moderator/1;color=;display-name=QueueBot;emote-sets=0;mod=1;subscriber=0;user-type=mod :tmi.twitch.tv USERSTATE #channel');
    assert.strictEqual(currentStanding().standing, 'moderator');
    assert.strictEqual(currentStanding().hint, null);

    feed('@badge-info=;badges=vip/1;color=;display-name=QueueBot;emote-sets=0;mod=0;subscriber=0;user-type= :tmi.twitch.tv USERSTATE #channel');
    assert.strictEqual(currentStanding().standing, 'vip');
    assert.strictEqual(lines.length, 1, 'told once');
});

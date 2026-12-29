const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * Requests past what Spotify is given at once (services/waitingList.js), run
 * through the real queueSong, syncQueue, and state against a small Spotify that
 * shows twenty songs and quietly drops any past a hundred, as the real one does.
 */

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-waiting-'));
process.env.QUEUEIFY_DATA_DIR = path.join(sandbox, 'boot');
process.env.QUEUEIFY_SETTINGS_FILE = path.join(sandbox, 'settings.json');
process.env.QUEUEIFY_HISTORY_FILE = path.join(sandbox, 'queue-history.jsonl');
fs.mkdirSync(process.env.QUEUEIFY_DATA_DIR);

const paths = Object.fromEntries(['spotify', 'services/history', 'services/messages', 'services/refundRedeem', 'services/perks',
    'services/syncQueue', 'services/queueSong', 'services/waitingList', 'services/upNext', 'commands/queue', 'commands/qclear', 'core/state']
    .map(name => [name, require.resolve('../' + name)]));
for (const file of Object.values(paths)) delete require.cache[file];
const stub = (name, exports) => { require.cache[paths[name]] = { id: paths[name], filename: paths[name], loaded: true, exports }; };

const LENGTH = 200000;
const idOf = name => name.padEnd(22, 'x');
const link = name => `https://open.spotify.com/track/${idOf(name)}`;
const track = name => ({ id: idOf(name), ids: [idOf(name)], name, artists: 'Artist', durationMs: LENGTH });

const HOLDS = 100;
let fake;
function freshSpotify() {
    fake = { queue: [], current: { ...track('first'), progressMs: 0 }, mode: 'ok', refused: new Set(), adds: 0 };
}

stub('spotify', {
    getTrackId: url => /track\/(\w{22})/.exec(url)?.[1] ?? null,
    getTrack: async url => {
        const id = /track\/(\w{22})/.exec(url)[1];
        const name = id.replace(/x+$/, '');
        return { id, name, artists: [{ name: 'Artist' }], duration_ms: name.startsWith('long') ? 900000 : LENGTH, explicit: name.startsWith('rude') };
    },
    formatTrack: raw => track(raw.name),
    refusedBySettings: (raw, max, explicit) => (raw.explicit && !explicit ? 'explicit' : raw.duration_ms > max * 1000 ? 'toolong' : null),
    getCurrentTrack: async () => (fake.mode === 'down' ? false : { ...fake.current, isPlaying: true, fetchedAt: Date.now() }),
    getUserQueue: async () => (fake.mode === 'down' ? false : { currentlyPlaying: fake.current, queue: fake.queue.slice(0, 20) }),
    refusing: () => fake.mode === 'busy',
    addToQueue: async url => {
        fake.adds += 1;
        const id = /track\/(\w{22})/.exec(url)[1];
        if (fake.mode === 'closed' || fake.refused.has(id)) return { status: 'failed', message: 'no' };
        if (fake.mode === 'lost request') return { status: 'failed', message: 'timeout', unsure: true };
        const song = track(id.replace(/x+$/, ''));
        if (fake.queue.length < HOLDS) fake.queue.push(song);
        // Spotify took it, and the answer never got back.
        if (fake.mode === 'lost answer') return { status: 'failed', message: 'timeout', unsure: true, answerLost: true };
        return { status: 'ok', track: song };
    }
});
const logged = [];
stub('services/history', { recordRequest: event => logged.push(event), recordPlay() {}, recordHeard() {} });
const said = [];
stub('services/messages', { sayMessage: (client, channel, key, values) => said.push({ key, ...values }), message: (key, values) => values.name, isReworded: () => false });
const refunds = [];
stub('services/refundRedeem', async id => { refunds.push(id); return true; });
let accepted = 0;
stub('services/perks', { normalizeSettings: value => value || {}, accept: () => { accepted += 1; return { requestNumber: accepted }; }, forSong: () => null, subTierFrom: async () => 0 });

let sandboxes = 0;
const booted = [];
function boot(dir) {
    if (!dir) {
        dir = path.join(sandbox, `run-${sandboxes += 1}`);
        fs.mkdirSync(dir);
    }
    process.env.QUEUEIFY_DATA_DIR = dir;
    delete require.cache[paths['core/state']];
    const state = require('../core/state');
    state.dataDir = dir;
    state.cooldownSeconds = 0;
    booted.push(state);
    return state;
}
const written = () => Promise.all(booted.map(state => state.saved()));

const queueSong = require('../services/queueSong');
const { takeTurn, placeRequest, syncWithQueue } = require('../services/syncQueue');
const { IN_SPOTIFY, TRIES_BEFORE_NEXT, createFeeder, mustWait } = require('../services/waitingList');
const { createUpNext } = require('../services/upNext');
const spotify = require('../spotify');

const ask = (state, by, name, extra = {}) => queueSong({ client: {}, channel: '#t', username: by, url: link(name), state, requester: { userLogin: by }, ...extra });
const feederFor = (state, onLost) => createFeeder({ state, takeTurn, placeRequest, addToQueue: spotify.addToQueue, refusing: spotify.refusing, onLost });

/** Requests straight into Spotify, without queueSong's one second each. */
async function fill(state, count = IN_SPOTIFY) {
    for (let at = 0; at < count; at += 1) {
        const { placed, before } = await takeTurn(state);
        fake.queue.push(track(`s${at}`));
        state.addPendingTrack(track(`s${at}`), `viewer${at}`, await placeRequest(state, before.queue, track(`s${at}`)));
        placed();
    }
}

async function nextSong(state) {
    fake.current = { ...fake.queue.shift(), progressMs: 0 };
    await syncWithQueue(state);
}

const names = list => list.map(item => item.name);

test.beforeEach(() => {
    freshSpotify();
    said.length = logged.length = refunds.length = 0;
});
test.after(async () => {
    for (const file of Object.values(paths)) delete require.cache[file];
    for (const key of ['QUEUEIFY_DATA_DIR', 'QUEUEIFY_SETTINGS_FILE', 'QUEUEIFY_HISTORY_FILE']) delete process.env[key];
    await written();
    fs.rmSync(sandbox, { recursive: true, force: true });
});

test('a short queue goes straight to Spotify, as it always has', async () => {
    const state = boot();
    await fill(state, IN_SPOTIFY - 1);
    assert.strictEqual(mustWait(state), false);
    await ask(state, 'ada', 'a');
    await new Promise(resolve => setTimeout(resolve, 1100));

    assert.strictEqual(state.heldQueue.length, 0);
    assert.strictEqual(fake.queue.at(-1).name, 'a');
    assert.strictEqual(state.pendingQueue.length, IN_SPOTIFY);
});

test('a hundred and twenty requests: every one plays, in order, with its name', async () => {
    const state = boot();
    await fill(state);
    const late = 120 - IN_SPOTIFY;
    for (let at = 0; at < late; at += 1) await ask(state, `late${at}`, `q${at}`);

    assert.strictEqual(fake.queue.length, IN_SPOTIFY, 'Spotify is only given so many');
    assert.strictEqual(said.at(-1).key, 'queue.added');
    assert.strictEqual(said.at(-1).count, 120);
    assert.strictEqual(logged.filter(event => event.outcome === 'ok').length, late);

    const feeder = feederFor(state);
    const heard = [];
    for (let at = 0; at < 120; at += 1) {
        await nextSong(state);
        heard.push(`${state.activeTrack.name} ${state.activeTrack.queuedBy}`);
        await feeder.feed();
        assert.ok(fake.queue.length <= IN_SPOTIFY);
    }

    assert.deepStrictEqual(heard, [
        ...Array.from({ length: IN_SPOTIFY }, (_, at) => `s${at} viewer${at}`),
        ...Array.from({ length: late }, (_, at) => `q${at} late${at}`)
    ]);
    assert.strictEqual(state.pendingQueue.length + state.heldQueue.length, 0);
});

test('a song waiting its turn cannot be asked for again, however far back it is', async () => {
    const state = boot();
    await fill(state);
    for (let at = 0; at < 30; at += 1) await ask(state, `late${at}`, `q${at}`);

    await ask(state, 'ada', 'q29');
    assert.strictEqual(said.at(-1).key, 'queue.alreadyQueued');
    await ask(state, 'ada', 's14');
    assert.strictEqual(said.at(-1).key, 'queue.alreadyQueued');
    assert.strictEqual(state.heldQueue.length, 30);
});

test('a burst at once keeps every request, once each', async () => {
    const state = boot();
    await fill(state);
    await Promise.all(Array.from({ length: 40 }, (_, at) => ask(state, `late${at}`, `q${at}`)));
    assert.strictEqual(new Set(names(state.heldQueue)).size, 40);
    assert.strictEqual(state.heldQueue.length, 40);
});

test('two viewers asking for the same song at once: one gets in', async () => {
    const state = boot();
    await fill(state);
    await Promise.all([ask(state, 'ada', 'same'), ask(state, 'ben', 'same')]);
    assert.strictEqual(state.heldQueue.length, 1);
    assert.deepStrictEqual(said.map(line => line.key).sort(), ['queue.added', 'queue.alreadyQueued']);
});

test('the limit per viewer counts the ones waiting their turn', async () => {
    const state = boot();
    await fill(state);
    state.maxSongsPerViewer = 2;
    for (const name of ['a', 'b', 'c']) await ask(state, 'ada', name);
    assert.deepStrictEqual(names(state.heldQueue), ['a', 'b']);
    assert.strictEqual(said.at(-1).key, 'queue.userLimit');
});

test('length and explicit settings turn a song away before it waits, and refund it', async () => {
    const state = boot();
    await fill(state);
    state.allowExplicit = false;
    await ask(state, 'ada', 'long', { isRedeem: true, redemptionId: 'R1' });
    await ask(state, 'ben', 'rude', { isRedeem: true, redemptionId: 'R2' });

    assert.strictEqual(state.heldQueue.length, 0);
    assert.deepStrictEqual(said.map(line => line.key), ['queue.tooLong', 'queue.explicit']);
    assert.deepStrictEqual(refunds, ['R1', 'R2']);
});

test('a new request never jumps the ones waiting, even with room in Spotify', async () => {
    const state = boot();
    await fill(state);
    await ask(state, 'ada', 'a');
    for (let at = 0; at < 4; at += 1) await nextSong(state);
    await ask(state, 'ben', 'b');

    assert.deepStrictEqual(names(state.heldQueue), ['a', 'b']);
    await feederFor(state).feed();
    assert.deepStrictEqual(names(fake.queue).slice(-2), ['a', 'b']);
});

test('restarting queueify keeps the ones waiting, and never sends one twice', async () => {
    let state = boot();
    await fill(state);
    await ask(state, 'ada', 'a');
    await ask(state, 'ben', 'b', { isRedeem: true, redemptionId: 'R1' });
    await written();

    state = boot(state.dataDir);
    assert.deepStrictEqual(state.heldQueue.map(item => [item.name, item.queuedBy, item.redemptionId]), [['a', 'ada', null], ['b', 'ben', 'R1']]);

    // Stopped after the song was written down as sent, before it was taken
    // off the waiting list.
    const waitingFile = path.join(state.dataDir, 'queue-waiting.json');
    const before = fs.readFileSync(waitingFile);
    await nextSong(state);
    await feederFor(state).feed();
    await written();
    fs.writeFileSync(waitingFile, before);
    state = boot(state.dataDir);
    assert.deepStrictEqual(names(state.heldQueue), ['b']);
});

test('nothing is lost or reordered while Spotify is closed, busy, or down', async () => {
    const state = boot();
    await fill(state);
    for (const name of ['a', 'b', 'c']) await ask(state, 'ada', name);
    const feeder = feederFor(state, () => assert.fail('no song is at fault here'));

    for (const mode of ['closed', 'busy', 'down']) {
        fake.mode = 'ok';
        await nextSong(state);
        fake.mode = mode;
        for (let at = 0; at < TRIES_BEFORE_NEXT * 3; at += 1) await feeder.feed();
        assert.deepStrictEqual(names(state.heldQueue), ['a', 'b', 'c'], mode);
    }

    fake.mode = 'ok';
    await feeder.feed();
    assert.deepStrictEqual(names(fake.queue).slice(-3), ['a', 'b', 'c']);
});

test('a song Spotify will not take is dropped, and the rest go on', async () => {
    const state = boot();
    await fill(state);
    await ask(state, 'ada', 'gone', { isRedeem: true, redemptionId: 'R1' });
    await ask(state, 'ben', 'b');
    await ask(state, 'cy', 'c');
    fake.refused.add(idOf('gone'));
    await nextSong(state);
    await nextSong(state);

    const lost = [];
    const feeder = feederFor(state, item => lost.push(item));
    for (let at = 0; at < TRIES_BEFORE_NEXT + 3; at += 1) await feeder.feed();

    assert.deepStrictEqual(lost.map(item => [item.name, item.redemptionId]), [['gone', 'R1']]);
    assert.deepStrictEqual(names(fake.queue).slice(-2), ['b', 'c']);
    assert.strictEqual(state.heldQueue.length, 0);
});

test('a song Spotify took without answering is not sent again', async () => {
    let state = boot();
    await fill(state);
    await ask(state, 'ada', 'a');
    await nextSong(state);

    fake.mode = 'lost answer';
    let feeder = feederFor(state);
    await feeder.feed();
    fake.mode = 'ok';

    // Too far back to see, so nothing more is sent - not even after a restart.
    await ask(state, 'ben', 'b');
    await feeder.feed();
    assert.deepStrictEqual(names(state.heldQueue), ['a', 'b']);
    await written();
    state = boot(state.dataDir);
    feeder = feederFor(state);

    const heard = [];
    while (fake.queue.length) {
        await nextSong(state);
        heard.push(`${state.activeTrack.name} ${state.activeTrack.queuedBy}`);
        await feeder.feed();
    }
    assert.deepStrictEqual(heard.slice(-2), ['a ada', 'b ben']);
    assert.strictEqual(heard.filter(song => song === 'a ada').length, 1);
});

test('a short queue: a song Spotify took without answering keeps its name, and plays once', async () => {
    const state = boot();
    await fill(state, 3);
    fake.mode = 'lost answer';
    await ask(state, 'ada', 'a');
    fake.mode = 'ok';
    assert.strictEqual(said.at(-1).key, 'queue.added');

    await feederFor(state).feed();
    assert.deepStrictEqual(names(fake.queue), ['s0', 's1', 's2', 'a']);
    assert.strictEqual(state.heldQueue.length, 0);
    for (let at = 0; at < 4; at += 1) await nextSong(state);
    assert.strictEqual(state.activeTrack.queuedBy, 'ada');
});

test('a song that never reached Spotify is sent again once that can be seen', async () => {
    const state = boot();
    await fill(state);
    await ask(state, 'ada', 'a');
    await nextSong(state);

    // No answer, and it did not go in either.
    fake.mode = 'lost request';
    const feeder = feederFor(state);
    await feeder.feed();
    fake.mode = 'ok';

    const heard = [];
    while (fake.queue.length) {
        await nextSong(state);
        heard.push(`${state.activeTrack.name} ${state.activeTrack.queuedBy}`);
        await feeder.feed();
    }
    assert.strictEqual(heard.at(-1), 'a ada');
    assert.strictEqual(heard.length, IN_SPOTIFY);
});

test('!q, the widget, and the wait all count the ones waiting their turn', async () => {
    const state = boot();
    await fill(state);
    state.sayWaitTime = true;
    await ask(state, 'ada', 'a');
    await ask(state, 'ben', 'b');

    // Those in Spotify, one held, and the song on.
    assert.strictEqual(said.at(-1).key, 'queue.addedWithWait');
    assert.strictEqual(said.at(-1).minutes, Math.round((IN_SPOTIFY + 1 + 1) * LENGTH / 60000));

    said.length = 0;
    await require('../commands/queue').execute({ client: {}, channel: '#t', username: 'x', tags: {}, args: [], state });
    assert.strictEqual(said.at(-1).key, 'queue.more');
    assert.strictEqual(said.at(-1).count, IN_SPOTIFY + 2 - 10);

    const shown = await createUpNext({ state, syncWithQueue })(fake.current);
    assert.strictEqual(shown.waiting, IN_SPOTIFY + 2);
});

test('!qclear empties the waiting list, and gives redeems their points back', async () => {
    const state = boot();
    await fill(state);
    await ask(state, 'ada', 'a', { isRedeem: true, redemptionId: 'R1' });
    await ask(state, 'ben', 'b');
    said.length = 0;

    const qclear = require('../commands/qclear');
    await qclear.execute({ client: {}, channel: '#t', state });
    assert.deepStrictEqual(said, [{ key: 'settings.waitingCleared', count: 2 }]);
    assert.deepStrictEqual(refunds, ['R1']);
    assert.strictEqual(state.heldQueue.length, 0);
    assert.strictEqual(state.pendingQueue.length, IN_SPOTIFY, 'what Spotify has is not queueify\'s to clear');

    await qclear.execute({ client: {}, channel: '#t', state });
    assert.strictEqual(said.at(-1).key, 'settings.waitingEmpty');
});

test('clearing while a song is on its way to Spotify does not bring the list back', async () => {
    const state = boot();
    await fill(state);
    await ask(state, 'ada', 'a');
    await ask(state, 'ben', 'b');
    await nextSong(state);

    const sending = feederFor(state).feed();
    state.clearHeldQueue();
    await sending;
    assert.strictEqual(state.heldQueue.length, 0);
    assert.ok(!names(fake.queue).includes('b'));
});

test('Spotify opened between two tries does not cost the song in front its place', async () => {
    // Opened after any number of refusals, which is where the next try lands.
    for (const refusals of [5, 6, 7, 8, 9, 10]) {
        freshSpotify();
        const again = boot();
        await fill(again);
        for (const name of ['a', 'b', 'c']) await ask(again, 'ada', name);
        for (let at = 0; at < 3; at += 1) await nextSong(again);

        fake.mode = 'closed';
        const feeder = createFeeder({
            state: again, takeTurn, placeRequest, refusing: spotify.refusing,
            addToQueue: (...args) => {
                if (fake.adds >= refusals) fake.mode = 'ok';
                return spotify.addToQueue(...args);
            },
            onLost: item => assert.fail(`${item.name} was given up on after ${refusals}`)
        });
        for (let at = 0; at < 14; at += 1) await feeder.feed();
        assert.deepStrictEqual(names(fake.queue).slice(-3).sort(), ['a', 'b', 'c']);
        assert.strictEqual(again.heldQueue.length, 0);
    }
});

test('a song Spotify will not take does not hold up a queue with one place at a time', async () => {
    const state = boot();
    await fill(state);
    for (const name of ['gone', 'b', 'c', 'd']) await ask(state, 'ada', name);
    fake.refused.add(idOf('gone'));

    const lost = [];
    const feeder = feederFor(state, item => lost.push(item.name));
    for (let song = 0; song < 4; song += 1) {
        await nextSong(state);
        for (let at = 0; at < TRIES_BEFORE_NEXT + 1; at += 1) await feeder.feed();
    }
    assert.deepStrictEqual(lost, ['gone']);
    assert.deepStrictEqual(names(fake.queue).slice(-3), ['b', 'c', 'd']);
});

test('the connection gone right after a song went in: it is not sent again', async () => {
    const state = boot();
    await fill(state, 3);
    state.addHeldTrack({ ...track('a'), url: link('a') }, 'ada');

    // The queue's end is in sight, but the read that would show the song fails.
    const feeder = createFeeder({
        state, takeTurn, refusing: spotify.refusing, addToQueue: spotify.addToQueue,
        placeRequest: async () => { throw new Error('offline'); }
    });
    fake.mode = 'lost answer';
    await feeder.feed();
    fake.mode = 'ok';
    await feederFor(state).feed();

    assert.deepStrictEqual(names(fake.queue), ['s0', 's1', 's2', 'a']);
    assert.strictEqual(state.heldQueue.length, 0);
    assert.strictEqual(state.pendingQueue.at(-1).queuedBy, 'ada');
});

test('a song Spotify never answered about, already playing: it keeps its name and plays once', async () => {
    let state = boot();
    await syncWithQueue(state);
    state.addHeldTrack({ ...track('a'), url: link('a') }, 'ada', { maybeSent: true });
    await written();

    // Started while queueify was closed.
    state = boot(state.dataDir);
    fake.current = { ...track('a'), progressMs: 0 };
    fake.queue = [];
    const feeder = feederFor(state);
    await feeder.feed();
    await feeder.feed();

    assert.strictEqual(fake.adds, 0);
    assert.strictEqual(state.heldQueue.length, 0);
    assert.strictEqual(state.activeTrack.queuedBy, 'ada');
});

test('!qclear gives no points back for a song that may still play', async () => {
    const state = boot();
    await fill(state);
    for (const [name, id] of [['a', 'R1'], ['b', 'R2']]) await ask(state, 'ada', name, { isRedeem: true, redemptionId: id });
    await nextSong(state);

    // Cleared while Spotify is taking its time over the first one.
    let answer;
    const slow = new Promise(resolve => { answer = resolve; });
    let asked;
    const reached = new Promise(resolve => { asked = resolve; });
    const feeder = createFeeder({
        state, takeTurn, placeRequest, refusing: spotify.refusing,
        addToQueue: async (...args) => { asked(); await slow; return spotify.addToQueue(...args); }
    });
    const feeding = feeder.feed();
    await reached;
    await require('../commands/qclear').execute({ client: {}, channel: '#t', state });
    answer();
    await feeding;
    assert.deepStrictEqual(refunds, ['R2']);
    assert.strictEqual(state.pendingQueue.at(-1).name, 'a');
    assert.strictEqual(state.heldQueue.length, 0);

    // And one that may be in there already.
    state.addHeldTrack({ ...track('c'), url: link('c') }, 'ada', { maybeSent: true, redemptionId: 'R3' });
    await require('../commands/qclear').execute({ client: {}, channel: '#t', state });
    assert.deepStrictEqual(refunds, ['R2']);
    assert.deepStrictEqual(names(state.heldQueue), ['c']);
});

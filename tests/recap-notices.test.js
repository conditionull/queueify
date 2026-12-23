// Recaps stay shut until their month or year is over, and the streamer is
// told when one opens: in chat while live, in the terminal, on up to three
// days, until they have seen it.
const test = require('node:test');
const logFiles = require('./log-files');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-recap-notices-'));
process.env.QUEUEIFY_DATA_DIR = sandbox;
process.env.QUEUEIFY_HISTORY_FILE = path.join(sandbox, 'queue-history.jsonl');
for (const mod of ['../services/history', '../services/yearSummaries', '../services/insights', '../services/recapNotices']) delete require.cache[require.resolve(mod)];
const insights = require('../services/insights');
const notices = require('../services/recapNotices');

test.after(() => {
    delete process.env.QUEUEIFY_DATA_DIR;
    delete process.env.QUEUEIFY_HISTORY_FILE;
    fs.rmSync(sandbox, { recursive: true, force: true });
});

const request = (t, login, id) => ({ v: 1, t, type: 'request', outcome: 'ok', source: 'chat', user: { id: login, login, display: login }, track: { id, name: id, artists: [{ id: 'a', name: 'A' }], durationMs: 180000, albumId: 'al' } });

function log(events) {
    logFiles.write(process.env.QUEUEIFY_HISTORY_FILE, events.map(event => JSON.stringify(event)).join('\n') + '\n');
    fs.rmSync(path.join(sandbox, 'recap-notices.json'), { force: true });
    insights.clearCache();
}

const at = iso => new Date(iso).getTime();

test('a recap stays shut until its month or year is over, for everyone', () => {
    log([request('2027-03-03T20:00:00', 'ada', 's1'), request('2027-03-04T20:00:00', 'ben', 's2')]);
    const march = at('2027-03-20T12:00:00');

    assert.strictEqual(insights.getRecap('2027-03', march), null);
    assert.strictEqual(insights.getViewerRecap('2027-03', 'ada', march), null);
    assert.strictEqual(insights.recapLocked('2027-03', march), true);
    assert.strictEqual(insights.recapLocked('2027', march), true);

    const list = insights.listRecaps(march);
    assert.deepStrictEqual(list.months, []);
    assert.deepStrictEqual(list.years, []);
    assert.deepStrictEqual(list.upcoming.map(u => u.period), ['2027', '2027-03']);
    assert.ok(!('songs' in list.upcoming[1]), 'nothing about a shut recap is given away');

    const april = at('2027-04-01T00:00:01');
    assert.ok(insights.getRecap('2027-03', april));
    assert.ok(insights.getViewerRecap('2027-03', 'ada', april));
    assert.strictEqual(insights.recapLocked('2027-03', april), false);
    assert.strictEqual(insights.recapLocked('2027', april), true);
});

function harness(start, { live = true, liveFor = 20 * 60 * 1000 } = {}) {
    const said = [];
    const printed = [];
    const clock = { now: at(start), live };
    const n = notices.createRecapNotices({
        say: text => said.push(text),
        log: text => printed.push(text),
        isLive: () => clock.live,
        liveSince: () => (clock.live ? clock.now - liveFor : null),
        now: () => clock.now,
        broadcaster: () => 'streamer'
    });
    return { n, said, printed, clock };
}

test('chat hears it while live on three days, the terminal on three days, then it stops', () => {
    log([request('2027-03-03T20:00:00', 'ada', 's1')]);
    const { n, said, printed, clock } = harness('2027-04-02T20:00:00', { live: false });

    n.tick();
    assert.strictEqual(said.length, 0, 'not said into an offline chat');
    assert.strictEqual(printed.length, 1);
    assert.match(printed[0], /March 2027 recap is ready/);

    clock.live = true;
    n.tick();
    n.tick();
    assert.strictEqual(said.length, 1, 'once a day');
    assert.match(said[0], /^@streamer your March 2027 recap is ready .*Type yes/);
    assert.strictEqual(printed.length, 1, 'the terminal also once a day');

    for (const day of ['2027-04-03T20:00:00', '2027-04-04T20:00:00', '2027-04-05T20:00:00', '2027-04-06T20:00:00']) {
        clock.now = at(day);
        n.tick();
    }
    assert.strictEqual(said.length, 3, 'three days in all');
    assert.strictEqual(printed.length, 3);
});

test('a message Twitch refused does not use up one of the three days', async () => {
    log([request('2027-03-03T20:00:00', 'ada', 's1')]);
    const tries = [];
    const clock = { now: at('2027-04-02T20:00:00') };
    const n = notices.createRecapNotices({
        say: text => { tries.push(text); return Promise.resolve(tries.length > 1); },
        log: () => {},
        isLive: () => true,
        liveSince: () => clock.now - 20 * 60 * 1000,
        now: () => clock.now,
        broadcaster: () => 'streamer'
    });
    n.tick();
    await new Promise(resolve => setImmediate(resolve));
    n.tick();
    await new Promise(resolve => setImmediate(resolve));
    assert.strictEqual(tries.length, 2, 'tried again the same day');
    for (const day of ['2027-04-03T20:00:00', '2027-04-04T20:00:00', '2027-04-05T20:00:00']) {
        clock.now = at(day);
        n.tick();
    }
    assert.strictEqual(tries.length, 4, 'three days that reached chat');
});

test('not in the first ten minutes of a stream, when the streamer is busy going live', () => {
    log([request('2027-03-03T20:00:00', 'ada', 's1')]);
    const { n, said } = harness('2027-04-02T20:00:00', { liveFor: 3 * 60 * 1000 });
    n.tick();
    assert.strictEqual(said.length, 0);
});

test('only the streamer\'s "yes", soon after the bot asked, stops it', () => {
    log([request('2027-03-03T20:00:00', 'ada', 's1')]);
    const { n, said, clock } = harness('2027-04-02T20:00:00');

    assert.strictEqual(n.noteChat('streamer', 'yes'), null, 'nothing was asked yet');
    n.tick();
    assert.strictEqual(n.noteChat('ada', 'yes'), null, 'a viewer cannot dismiss it');
    clock.now += 45 * 60 * 1000;
    assert.strictEqual(n.noteChat('streamer', 'yes'), null, 'too long after');

    clock.now = at('2027-04-03T20:00:00');
    n.tick();
    assert.strictEqual(said.length, 2);
    assert.match(n.noteChat('streamer', 'Yes!'), /no more reminders/);
    clock.now = at('2027-04-04T20:00:00');
    n.tick();
    assert.strictEqual(said.length, 2, 'seen: no third day');
    assert.deepStrictEqual(notices.forDashboard(clock.now), []);
});

test('opening it on the dashboard, or dismissing it there, stops it too', () => {
    log([request('2027-03-03T20:00:00', 'ada', 's1')]);
    const { n, said } = harness('2027-04-02T20:00:00');
    assert.deepStrictEqual(notices.forDashboard(at('2027-04-02T20:00:00')).map(r => r.period), ['2027-03']);
    notices.markSeen('2027-03', 'opened');
    n.tick();
    assert.strictEqual(said.length, 0);
});

test('a month and a year that end together are said in one line', () => {
    log([request('2027-12-03T20:00:00', 'ada', 's1')]);
    const { n, said } = harness('2028-01-01T20:00:00');
    n.tick();
    assert.strictEqual(said.length, 1);
    assert.match(said[0], /your December 2027 and 2027 recaps are ready/);
});

test('an old finished month is not news on a first install', () => {
    log([request('2027-03-03T20:00:00', 'ada', 's1')]);
    const { n, said, printed } = harness('2027-06-20T20:00:00');
    n.tick();
    assert.strictEqual(said.length + printed.length, 0);
});

test('last year\'s recap is still news to a streamer who first runs Queueify in March', () => {
    log([request('2027-05-03T20:00:00', 'ada', 's1')]);
    const { n, said } = harness('2028-03-15T20:00:00');
    n.tick();
    assert.strictEqual(said.length, 1);
    assert.match(said[0], /your 2027 recap is ready|your 2027 recaps? (is|are) ready/);
    // Not once the next year is over: then that one is the news.
    log([request('2027-05-03T20:00:00', 'ada', 's1')]);
    const next = harness('2029-03-15T20:00:00');
    next.n.tick();
    assert.ok(next.said.every(line => !/2027/.test(line)));
});

test('restarting the bot many times in a day reminds once, and still takes the streamer\'s "yes"', () => {
    log([request('2027-03-03T20:00:00', 'ada', 's1')]);
    const first = harness('2027-04-02T20:00:00');
    first.n.tick();
    assert.strictEqual(first.said.length, 1);
    assert.strictEqual(first.printed.length, 1);
    // Five restarts later the same evening: nothing new in chat or the terminal.
    let later;
    for (let restart = 1; restart <= 5; restart += 1) {
        later = harness(`2027-04-02T20:0${restart}:00`);
        later.n.tick();
        assert.deepStrictEqual([later.said, later.printed], [[], []]);
    }
    // The "yes" goes to the bot that's running now, not the one that asked.
    assert.ok(later.n.noteChat('streamer', 'yes'));
    const next = harness('2027-04-03T20:00:00');
    next.n.tick();
    assert.deepStrictEqual([next.said, next.printed], [[], []], 'and it stays stopped');
});

test('a damaged log or reminder file doesn\'t break the recaps or the reminders', () => {
    log([request('2027-03-03T20:00:00', 'ada', 's1'), request('2027-03-04T20:00:00', 'ada', 's2')]);
    // A crash halfway through a line, and junk: both skipped, the rest kept.
    logFiles.append(process.env.QUEUEIFY_HISTORY_FILE, 'not json at all\n{"v":1,"t":"2027-03-05T20:00:00","type":"requ');
    insights.clearCache();
    const recap = insights.getRecap('2027-03', at('2027-04-02T20:00:00'));
    assert.strictEqual(recap.totals.songs, 2);

    // A reminder file that's junk starts over rather than failing.
    fs.writeFileSync(path.join(sandbox, 'recap-notices.json'), '{"2027-03": {"label": "March');
    const junk = harness('2027-04-02T20:00:00');
    assert.doesNotThrow(() => junk.n.tick());
    assert.strictEqual(junk.said.length, 1);

    // One with a half-filled entry is filled in, and keeps what it has.
    fs.writeFileSync(path.join(sandbox, 'recap-notices.json'), JSON.stringify({ '2027-03': { chatDays: ['2027-04-02'] } }));
    const half = harness('2027-04-02T21:00:00');
    assert.doesNotThrow(() => half.n.tick());
    assert.strictEqual(half.said.length, 0, 'chat already heard it today');
    assert.strictEqual(half.printed.length, 1);
    assert.ok(!fs.existsSync(path.join(sandbox, 'recap-notices.json.tmp')), 'no temp file left behind');
});

// The check runs every minute. Rebuilding every recap from the whole log each
// time held everything up for seconds per minute once the log was big.
test('an hour of streaming rebuilds the recap list once, not every minute', () => {
    log([request('2027-10-12T20:00:00Z', 'ada', 't1'), request('2027-10-13T20:00:00Z', 'bob', 't2')]);
    const realList = insights.listRecaps;
    let rebuilt = 0;
    insights.listRecaps = (...args) => { rebuilt += 1; return realList(...args); };
    try {
        const start = at('2027-11-04T18:00:00Z');
        for (let minute = 0; minute < 60; minute += 1) {
            const now = start + minute * 60000;
            // What a live stream adds every minute.
            logFiles.append(process.env.QUEUEIFY_HISTORY_FILE, JSON.stringify({ v: 1, t: new Date(now).toISOString(), type: 'chat', minute: new Date(now).toISOString(), messages: 5, chatters: 3 }) + '\n');
            const waiting = notices.unseen(now);
            assert.deepStrictEqual(waiting.map(n => n.period), ['2027-10'], `minute ${minute}`);
        }
        assert.strictEqual(rebuilt, 1);

        // A new day asks again.
        notices.unseen(at('2027-11-05T18:00:00Z'));
        assert.strictEqual(rebuilt, 2);

        // So does a log that was replaced rather than added to.
        log([request('2027-09-12T20:00:00Z', 'cy', 't3')]);
        assert.deepStrictEqual(notices.unseen(at('2027-11-05T18:05:00Z')).map(n => n.period), []);
        logFiles.write(process.env.QUEUEIFY_HISTORY_FILE, JSON.stringify(request('2027-10-01T20:00:00Z', 'dee', 't4')) + '\n');
        assert.deepStrictEqual(notices.unseen(at('2027-11-05T18:06:00Z')).map(n => n.period), ['2027-10']);
    } finally {
        insights.listRecaps = realList;
    }
});

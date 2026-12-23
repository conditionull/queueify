// Queueify's side of the recap links: uploading each viewer's yearly recap
// once the year is over, and what !recap says. The service is faked.
const test = require('node:test');
const logFiles = require('./log-files');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-recap-links-'));
process.env.QUEUEIFY_DATA_DIR = sandbox;
process.env.QUEUEIFY_HISTORY_FILE = path.join(sandbox, 'queue-history.jsonl');
process.env.QUEUEIFY_RECAP_LINKS_URL = 'https://links.test';
for (const mod of ['../services/history', '../services/yearSummaries', '../services/insights', '../services/recapLinks', '../services/catalog']) delete require.cache[require.resolve(mod)];
const insights = require('../services/insights');
const recapLinks = require('../services/recapLinks');

test.after(() => {
    delete process.env.QUEUEIFY_DATA_DIR;
    delete process.env.QUEUEIFY_HISTORY_FILE;
    delete process.env.QUEUEIFY_RECAP_LINKS_URL;
    fs.rmSync(sandbox, { recursive: true, force: true });
});

const track = id => ({ id, name: `Song ${id}`, artists: [{ id: 'a', name: 'Artist' }], albumId: `al${id}`, releaseDate: '2010-01-01', durationMs: 180000 });
const request = (t, login, id) => ({ v: 1, t, type: 'request', outcome: 'ok', source: 'chat', user: { id: `id-${login}`, login, display: login }, track: track(id) });

function reset(events) {
    logFiles.write(process.env.QUEUEIFY_HISTORY_FILE, events.map(event => JSON.stringify(event)).join('\n') + '\n');
    fs.rmSync(path.join(sandbox, 'recap-links.json'), { force: true });
    insights.clearCache();
}

const jan5 = new Date('2028-01-05T12:00:00').getTime();
const fakeService = (answer, status = 200) => {
    const calls = [];
    const fetchImpl = async (url, options) => {
        calls.push({ url, ...options });
        return new Response(JSON.stringify(answer), { status });
    };
    return { calls, fetchImpl };
};
const quiet = { log: () => {}, token: () => 'tok' };

test('once the year is over, every viewer\'s recap goes up in one upload, covers included', async () => {
    reset([request('2027-03-03T20:00:00', 'ada', 's1'), request('2027-03-04T20:00:00', 'bob', 's2'), request('2027-03-05T20:00:00', 'ada', 's3')]);
    // The service's clock is a year behind: the link still lasts 14 days here.
    const { calls, fetchImpl } = fakeService({ token: 'TOKENTOKENTOKEN123', key: 'KEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYk', expiresAt: jan5 - 365 * 864e5, expiresIn: 14 * 864e5 });
    const getAlbums = async ids => Object.fromEntries(ids.map(id => [id, { cover: `https://i.scdn.co/image/${id}` }]));
    const result = await recapLinks.sync({ state: { recapLinks: true }, now: jan5, fetchImpl, build: (year, opts) => recapLinks.buildUpload(year, { ...opts, getAlbums }), ...quiet });
    assert.strictEqual(result, 'uploaded');
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].url, 'https://links.test/api/upload');
    assert.strictEqual(calls[0].headers.Authorization, 'Bearer tok');
    const [head, ...lines] = calls[0].body.split('\n');
    assert.deepStrictEqual(JSON.parse(head), { period: '2027' });
    assert.deepStrictEqual(lines.map(line => line.split('\t')[0]), ['ada', 'bob'], 'sorted by login');
    const ada = JSON.parse(lines.find(line => line.startsWith('ada\t')).split('\t')[1]);
    assert.strictEqual(ada.recap.songs, 2);
    assert.ok(!('list' in ada.recap), 'every song they asked for stays home: no slide shows it');
    assert.ok(Object.keys(ada.albums).length > 0, 'the covers the recap shows go with it');
    assert.strictEqual(ada.recap.name, 'ada', 'each line is that viewer\'s own recap');

    // Done: nothing more is sent.
    assert.strictEqual(await recapLinks.sync({ state: { recapLinks: true }, now: jan5 + 3600e3, fetchImpl, ...quiet }), 'shared');
    assert.strictEqual(calls.length, 1);
});

test('!recap gives a viewer their own link, and says why when there isn\'t one', () => {
    const state = { recapLinks: true };
    const [key, values] = recapLinks.answerFor({ userId: 'id-ada', login: 'ada', state, now: jan5 });
    assert.strictEqual(key, 'recaps.link');
    assert.strictEqual(values.url, recapLinks.linkFor({ token: 'TOKENTOKENTOKEN123', key: 'KEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYk' }, 'ada'));
    assert.match(values.url, /^https:\/\/links\.test\/r\/#TOKENTOKENTOKEN123\/ada\/[A-Za-z0-9_-]{22}$/, 'each viewer has their own signed link');
    assert.notStrictEqual(recapLinks.linkFor({ token: 'T', key: 'KEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYk' }, 'ada').split('/').pop(), recapLinks.linkFor({ token: 'T', key: 'KEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYk' }, 'ben').split('/').pop());
    assert.strictEqual(values.days, 14);
    assert.strictEqual(recapLinks.answerFor({ userId: '999', login: 'zed', state, now: jan5 })[0], 'recaps.none');
    assert.strictEqual(recapLinks.answerFor({ login: 'ada', state, now: jan5 + 15 * 864e5 })[0], 'recaps.expired');
    assert.strictEqual(recapLinks.answerFor({ login: 'ada', state: { recapLinks: false }, now: jan5 })[0], 'recaps.off');
    assert.strictEqual(recapLinks.answerFor({ login: 'ada', state, now: new Date('2027-06-01').getTime() })[0], 'recaps.notYet');
});

test('a viewer who renamed still gets their link, by their Twitch id', () => {
    const [key, values] = recapLinks.answerFor({ userId: 'id-ada', login: 'ada_new', state: { recapLinks: true }, now: jan5 });
    assert.strictEqual(key, 'recaps.link');
    assert.ok(/\/ada\/[A-Za-z0-9_-]{22}$/.test(values.url));
});

test('when Cloudflare\'s free limit is reached it tries again after the reset, and !recap says why', async () => {
    reset([request('2027-03-03T20:00:00', 'ada', 's1')]);
    const resetAt = jan5 + 6 * 3600e3;
    const full = fakeService({ error: 'limit', what: 'uploads', resetAt }, 503);
    assert.strictEqual(await recapLinks.sync({ state: { recapLinks: true }, now: jan5, fetchImpl: full.fetchImpl, ...quiet }), 'limit');
    assert.strictEqual(recapLinks.answerFor({ login: 'ada', state: { recapLinks: true }, now: jan5 })[0], 'recaps.limit');
    assert.strictEqual(await recapLinks.sync({ state: { recapLinks: true }, now: jan5 + 3600e3, fetchImpl: full.fetchImpl, ...quiet }), 'waiting');
    assert.strictEqual(full.calls.length, 1, 'no retry before the reset');
    const ok = fakeService({ token: 'TOKENTOKENTOKEN456', key: 'KEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYk', expiresAt: jan5 + 14 * 864e5 });
    assert.strictEqual(await recapLinks.sync({ state: { recapLinks: true }, now: resetAt + 1, fetchImpl: ok.fetchImpl, ...quiet }), 'uploaded');
});

test('turning it off takes the links down; nothing happens without the service set up', async () => {
    reset([request('2027-03-03T20:00:00', 'ada', 's1')]);
    const up = fakeService({ token: 'TOKENTOKENTOKEN789', key: 'KEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYk', expiresAt: jan5 + 14 * 864e5 });
    await recapLinks.sync({ state: { recapLinks: true }, now: jan5, fetchImpl: up.fetchImpl, ...quiet });
    const down = fakeService({ ok: true });
    assert.strictEqual(await recapLinks.sync({ state: { recapLinks: false }, now: jan5 + 1, fetchImpl: down.fetchImpl, ...quiet }), 'removed');
    assert.strictEqual(down.calls[0].method, 'DELETE');
    assert.strictEqual(down.calls[0].url, 'https://links.test/api/upload/2027');

    const saved = process.env.QUEUEIFY_RECAP_LINKS_URL;
    process.env.QUEUEIFY_RECAP_LINKS_URL = '';
    try {
        assert.strictEqual(await recapLinks.sync({ state: { recapLinks: true }, now: jan5, fetchImpl: () => assert.fail('no service, no upload'), ...quiet }), 'idle');
    } finally {
        process.env.QUEUEIFY_RECAP_LINKS_URL = saved;
    }
});

test('a big channel goes up in parts, in order, each starting where the index says', async () => {
    const lines = ['ada', 'bob', 'cy', 'dee', 'eve'].map(login => ({ login, text: `${login}\t${JSON.stringify({ recap: { name: login, pad: 'x'.repeat(300) } })}` }));
    const parts = recapLinks.splitParts(lines, 700);
    assert.ok(parts.length > 1);
    assert.deepStrictEqual(parts.flat().map(line => line.login), ['ada', 'bob', 'cy', 'dee', 'eve'], 'nothing lost or reordered');
    assert.ok(parts.every(part => part.reduce((bytes, line) => bytes + Buffer.byteLength(line.text) + 1, 0) <= 700 || part.length === 1));

    reset([request('2027-03-03T20:00:00', 'ada', 's1')]);
    const { calls, fetchImpl } = fakeService({ token: 'TOKENTOKENTOKEN999', key: 'KEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYk', expiresIn: 14 * 864e5 });
    const build = async () => ({ lines, viewers: lines.map(line => ({ key: `l:${line.login}`, login: line.login })) });
    // Small parts for the test: the real size is a few megabytes.
    const realSplit = recapLinks.splitParts;
    assert.strictEqual(await recapLinks.sync({ state: { recapLinks: true }, now: jan5, fetchImpl, build, ...quiet, parts: lines2 => realSplit(lines2, 700) }), 'uploaded');
    const heads = calls.map(call => JSON.parse(call.body.split('\n')[0]));
    assert.ok(heads.length > 1);
    heads.forEach((head, i) => {
        assert.strictEqual(head.part, i);
        assert.strictEqual(head.parts, heads.length);
        assert.strictEqual(head.firsts[i], calls[i].body.split('\n')[1].split('\t')[0]);
    });
});

test('two viewers who used the same login: the link goes to whoever queued last', async () => {
    reset([
        request('2027-02-01T20:00:00', 'ada', 's1'),
        { ...request('2027-09-01T20:00:00', 'ada', 's2'), user: { id: 'someone-else', login: 'ada', display: 'ada' } }
    ]);
    const { lines, viewers } = await recapLinks.buildUpload('2027', { getAlbums: async () => ({}), now: jan5 });
    assert.strictEqual(lines.length, 1);
    assert.strictEqual(viewers[0].key, 'u:someone-else');
});

test('last year\'s links can go up any time this year, and none before the first recap year', () => {
    assert.strictEqual(recapLinks.dueYear(new Date('2028-01-01T00:00:01').getTime()), '2027');
    assert.strictEqual(recapLinks.dueYear(new Date('2028-09-30T12:00:00').getTime()), '2027');
    assert.strictEqual(recapLinks.dueYear(new Date('2029-02-01T12:00:00').getTime()), '2028');
    assert.strictEqual(recapLinks.dueYear(new Date('2027-07-01').getTime()), null);
});

test('a streamer who first runs Queueify in March still gets 14 days, from then', async () => {
    reset([request('2027-03-03T20:00:00', 'ada', 's1')]);
    const march = new Date('2028-03-10T12:00:00').getTime();
    const up = fakeService({ token: 'TOKENTOKENTOKENMAR', key: 'KEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYk', expiresIn: 14 * 864e5 });
    assert.strictEqual(await recapLinks.sync({ state: { recapLinks: true }, now: march, fetchImpl: up.fetchImpl, ...quiet }), 'uploaded');
    const [key, values] = recapLinks.answerFor({ userId: 'id-ada', login: 'ada', state: { recapLinks: true }, now: march + 3 * 864e5 });
    assert.strictEqual(key, 'recaps.link');
    assert.strictEqual(values.days, 11);
    // After the 14 days: nothing more is sent, and !recap says they've expired.
    const later = march + 15 * 864e5;
    assert.strictEqual(await recapLinks.sync({ state: { recapLinks: true }, now: later, fetchImpl: () => assert.fail('nothing is sent after the 14 days'), ...quiet }), 'expired');
    assert.strictEqual(recapLinks.answerFor({ login: 'ada', state: { recapLinks: true }, now: later })[0], 'recaps.expired');
});

test('the service saying the 14 days already ran, or to wait, is taken as said', async () => {
    reset([request('2027-03-03T20:00:00', 'ada', 's1')]);
    const over = fakeService({ error: 'over' }, 410);
    assert.strictEqual(await recapLinks.sync({ state: { recapLinks: true }, now: jan5, fetchImpl: over.fetchImpl, ...quiet }), 'expired');
    assert.strictEqual(recapLinks.answerFor({ login: 'ada', state: { recapLinks: true }, now: jan5 })[0], 'recaps.expired');

    reset([request('2027-03-03T20:00:00', 'ada', 's1')]);
    const wait = fakeService({ error: 'too-soon', retryAt: jan5 + 3600e3 }, 429);
    assert.strictEqual(await recapLinks.sync({ state: { recapLinks: true }, now: jan5, fetchImpl: wait.fetchImpl, ...quiet }), 'waiting');
    assert.strictEqual(await recapLinks.sync({ state: { recapLinks: true }, now: jan5 + 60e3, fetchImpl: () => assert.fail('waits'), ...quiet }), 'waiting');
    assert.strictEqual(recapLinks.answerFor({ login: 'ada', state: { recapLinks: true }, now: jan5 })[0], 'recaps.soon');
});

test('a channel too big for the service is told so, once, and keeps its recaps', async () => {
    reset([request('2027-03-03T20:00:00', 'ada', 's1')]);
    const lines = Array.from({ length: recapLinks.MAX_PARTS + 1 }, (_, i) => ({ login: `v${String(i).padStart(2, '0')}`, text: `v${i}\t{}` }));
    const build = async () => ({ lines, viewers: lines.map(line => ({ key: `l:${line.login}`, login: line.login })) });
    const one = lines2 => lines2.map(line => [line]);
    assert.strictEqual(await recapLinks.sync({ state: { recapLinks: true }, now: jan5, fetchImpl: () => assert.fail('not sent'), build, parts: one, ...quiet }), 'too-many');
    assert.strictEqual(await recapLinks.sync({ state: { recapLinks: true }, now: jan5 + 3600e3, fetchImpl: () => assert.fail('not sent'), build, parts: one, ...quiet }), 'too-many');
    assert.strictEqual(recapLinks.answerFor({ login: 'v00', state: { recapLinks: true }, now: jan5 })[0], 'recaps.tooMany');
});

test('an upload that breaks partway carries on from the part that failed, minutes later, and hands out no link until it\'s whole', async () => {
    reset([request('2027-03-03T20:00:00', 'ada', 's1')]);
    const lines = ['ada', 'bob', 'cy'].map(login => ({ login, text: `${login}\t{}` }));
    const build = async () => ({ lines, viewers: lines.map(line => ({ key: `l:${line.login}`, login: line.login })) });
    const one = all => all.map(line => [line]);
    const sent = [];
    let failPart = 2;
    const fetchImpl = async (url, options) => {
        const head = JSON.parse(options.body.split('\n')[0]);
        sent.push(head.part);
        if (head.part === failPart) return new Response('{"error":"boom"}', { status: 500 });
        return new Response(JSON.stringify({ token: 'TOKENTOKENTOKENRES', key: 'KEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYk', expiresIn: 14 * 864e5 }));
    };
    const args = { state: { recapLinks: true }, fetchImpl, build, parts: one, ...quiet };
    assert.strictEqual(await recapLinks.sync({ ...args, now: jan5 }), 'failed');
    assert.deepStrictEqual(sent, [0, 1, 2]);
    assert.strictEqual(recapLinks.answerFor({ login: 'ada', state: { recapLinks: true }, now: jan5 })[0], 'recaps.soon', 'no link to a half-finished upload');
    assert.strictEqual(await recapLinks.sync({ ...args, now: jan5 + 60e3 }), 'waiting');

    failPart = -1;
    sent.length = 0;
    assert.strictEqual(await recapLinks.sync({ ...args, now: jan5 + 5 * 60e3 }), 'uploaded');
    assert.deepStrictEqual(sent, [2], 'only the part that failed is sent again');
    const [key, values] = recapLinks.answerFor({ login: 'cy', state: { recapLinks: true }, now: jan5 + 5 * 60e3 });
    assert.strictEqual(key, 'recaps.link');
    assert.match(values.url, /TOKENTOKENTOKENRES\/cy\/[A-Za-z0-9_-]{22}$/);
    assert.strictEqual(values.days, 14, 'the 14 days count from the first part, by this computer\'s clock');
});

test('a part the service already has counts as sent, and "start over" starts from the first part', async () => {
    reset([request('2027-03-03T20:00:00', 'ada', 's1')]);
    const lines = ['ada', 'bob'].map(login => ({ login, text: `${login}\t{}` }));
    const build = async () => ({ lines, viewers: lines.map(line => ({ key: `l:${line.login}`, login: line.login })) });
    const one = all => all.map(line => [line]);
    const answers = { 0: [200, { token: 'TOKENTOKENTOKENDUP', key: 'KEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYk', expiresIn: 14 * 864e5 }], 1: [409, { error: 'duplicate' }] };
    const fetchImpl = async (url, options) => {
        const [status, body] = answers[JSON.parse(options.body.split('\n')[0]).part];
        return new Response(JSON.stringify(body), { status });
    };
    assert.strictEqual(await recapLinks.sync({ state: { recapLinks: true }, now: jan5, fetchImpl, build, parts: one, ...quiet }), 'uploaded');

    reset([request('2027-03-03T20:00:00', 'ada', 's1')]);
    answers[1] = [500, { error: 'boom' }];
    assert.strictEqual(await recapLinks.sync({ state: { recapLinks: true }, now: jan5, fetchImpl, build, parts: one, ...quiet }), 'failed');
    answers[1] = [409, { error: 'start-over' }];
    const sent = [];
    const watch = async (url, options) => { sent.push(JSON.parse(options.body.split('\n')[0]).part); return fetchImpl(url, options); };
    assert.strictEqual(await recapLinks.sync({ state: { recapLinks: true }, now: jan5 + 5 * 60e3, fetchImpl: watch, build, parts: one, ...quiet }), 'failed');
    answers[1] = [200, { token: 'TOKENTOKENTOKENDUP', key: 'KEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYKEYk', expiresIn: 14 * 864e5 }];
    sent.length = 0;
    assert.strictEqual(await recapLinks.sync({ state: { recapLinks: true }, now: jan5 + 70 * 60e3, fetchImpl: watch, build, parts: one, ...quiet }), 'uploaded');
    assert.deepStrictEqual(sent, [0, 1], 'from the start');
});

test('!recap from the streamer points to the Stats page, not "no recap for you"', async () => {
    const recap = require('../commands/recap');
    const said = [];
    const client = { say: (channel, text) => said.push(text) };
    await recap.execute({ client, channel: '#host', state: { recapLinks: true }, username: 'host',
        tags: { username: 'host', 'display-name': 'Host', 'user-id': '1', 'room-id': '1', badges: { broadcaster: '1' } } });
    assert.match(said[0], /Stats page/);
    await recap.execute({ client, channel: '#host', state: { recapLinks: true }, username: 'viewer',
        tags: { username: 'viewer', 'display-name': 'viewer', 'user-id': '2', 'room-id': '1' } });
    assert.doesNotMatch(said[1], /Stats page in the dashboard/);
});

test('no character the links service refuses survives the swap: HTML, backslashes, control characters', () => {
    const cleaned = recapLinks.plainText({ name: 'AC\\DC <3 "x" `y`\tz\u0000', 'k\\': ['\ud800'] });
    const text = JSON.stringify(cleaned);
    assert.doesNotMatch(text.replace(/^\{|\}$/g, ''), /[<>`\\]/, 'nothing for the service to refuse');
    assert.strictEqual(cleaned.name, 'AC\u29F5DC \u20393 \u201Dx\u201D \u2018y\u2018 z ');
});

// Built on the first start of a year, often mid-stream. A channel with
// thousands of viewers must not hold chat and the overlay up while it runs.
test('building the links lets other work run between viewers', async () => {
    const people = Array.from({ length: 50 }, (_, i) => ({ key: `u:${i}`, login: `viewer${i}`, lastAt: i }));
    let calls = 0;
    const fakeInsights = {
        prepare: async () => {},
        peopleIn: () => people,
        getViewerRecap: () => {
            calls += 1;
            // Long enough per viewer that a timer is due by the next one.
            const until = Date.now() + 2;
            while (Date.now() < until) { /* busy */ }
            return { name: 'x', list: [] };
        }
    };
    let turns = 0;
    const ticking = setInterval(() => { turns += 1; }, 0);
    try {
        await recapLinks.buildUpload('2027', { insights: fakeInsights, getAlbums: async () => ({}), now: Date.parse('2028-01-05T12:00:00Z') });
    } finally {
        clearInterval(ticking);
    }
    assert.strictEqual(calls, 50);
    assert.ok(turns >= 10, `a timer ran ${turns} times during 50 viewers`);
});

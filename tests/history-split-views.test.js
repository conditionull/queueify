// Reading only this year's log, plus a summary of each year before it, must
// give the same numbers as reading every year: reward counts, the stats page,
// and the request twins searched in slices.
const nodeTest = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const logFiles = require('./log-files');

// The worker that reads All time never keeps the process open by itself. In
// the bot, chat and the dashboard do; here nothing would, and Node 20 and 22
// end the run while a test still waits for the worker.
const test = (name, run) => nodeTest(name, async () => {
    const open = setInterval(() => {}, 1000);
    try {
        await run();
    } finally {
        clearInterval(open);
    }
});

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-split-views-'));
const historyFile = path.join(sandbox, 'queue-history.jsonl');
process.env.QUEUEIFY_DATA_DIR = sandbox;
process.env.QUEUEIFY_HISTORY_FILE = historyFile;
process.env.QUEUEIFY_SETTINGS_FILE = path.join(sandbox, 'queue-settings.json');
process.env.QUEUEIFY_VIEWER_EFFECTS_FILE = path.join(sandbox, 'viewer-effects.json');
process.env.QUEUEIFY_WIDGET_URL = 'http://127.0.0.1:9';
process.env.QUEUEIFY_RECAP_LINKS_URL = '';

const modules = ['../services/history', '../services/analytics', '../services/yearSummaries', '../services/catalog', '../services/insights', '../services/perks']
    .map(name => require.resolve(name));
for (const module of modules) delete require.cache[module];
const history = require('../services/history');
const analytics = require('../services/analytics');
const yearSummaries = require('../services/yearSummaries');
const catalog = require('../services/catalog');
const insights = require('../services/insights');
const perks = require('../services/perks');

// Every song in these logs carries its details: nothing to ask Spotify.
catalog.setFetcher(async ids => Object.fromEntries(ids.map(id => [id, null])));

nodeTest.after(async () => {
    insights.releaseAllTime();
    insights.clearCache();
    await perks.flush();
    for (const name of ['QUEUEIFY_DATA_DIR', 'QUEUEIFY_HISTORY_FILE', 'QUEUEIFY_SETTINGS_FILE', 'QUEUEIFY_VIEWER_EFFECTS_FILE', 'QUEUEIFY_WIDGET_URL', 'QUEUEIFY_RECAP_LINKS_URL']) {
        delete process.env[name];
    }
    for (const module of modules) delete require.cache[module];
    fs.rmSync(sandbox, { recursive: true, force: true });
});

const THIS_YEAR = new Date().getFullYear();
const strip = value => JSON.parse(JSON.stringify(value));
const iso = (year, month, day, hour, minute = 0) => new Date(year, month, day, hour, minute).toISOString();

function random(seed) {
    let value = seed;
    return () => {
        value = (value * 1103515245 + 12345) % 2147483648;
        return value / 2147483648;
    };
}

const track = (id, artist) => ({ id, name: id, artists: [{ id: artist, name: artist }], durationMs: 180000, albumId: `al-${id}` });

/*
 * Three years of streams. Viewers come and go between years, some first
 * asked before Twitch ids were recorded (a login only), one is known only by
 * a display name, and one renames.
 */
function threeYears({ seed = 7, people = 60, perStream = 12, last = THIS_YEAR } = {}) {
    const next = random(seed);
    const pick = list => list[Math.floor(next() * list.length)];
    const lines = [];
    const push = event => lines.push(JSON.stringify({ v: 1, ...event }));
    const viewers = Array.from({ length: people }, (_, i) => ({ id: String(1000 + i), login: `viewer${i}` }));

    for (const year of [last - 2, last - 1, last]) {
        // This year only up to a little before now, so nothing is in the future.
        const months = year === THIS_YEAR ? Math.max(1, new Date().getMonth()) : 12;
        for (let month = 0; month < months; month += 1) {
            for (const day of [3, 17]) {
                const start = iso(year, month, day, 20);
                push({ t: start, type: 'stream', state: 'online', startedAt: start });
                for (let i = 0; i < perStream; i += 1) {
                    const viewer = pick(viewers.slice(0, Math.floor(people * (0.4 + 0.3 * (year - last + 2)))));
                    const index = Number(viewer.id) - 1000;
                    let user = { id: viewer.id, login: viewer.login, display: viewer.login };
                    // The first few viewers asked before ids were written down.
                    if (year === last - 2 && index < 5) user = { login: viewer.login, display: viewer.login };
                    if (index === 7) user = { display: 'NoLogin' };
                    if (index === 9 && year === last) user = { ...user, login: 'renamed9', display: 'Renamed9' };
                    const at = iso(year, month, day, 20, 2 + i * 4);
                    const outcome = next() < 0.85 ? 'ok' : 'cooldown';
                    const artist = `artist${Math.floor(next() * 30)}`;
                    push({ t: at, type: 'request', outcome, source: 'chat', user, ...(outcome === 'ok' ? { track: track(`${artist}-${Math.floor(next() * 6)}`, artist) } : {}) });
                }
                const end = iso(year, month, day, 22);
                push({ t: end, type: 'stream', state: 'offline', startedAt: start });
            }
        }
    }
    return lines.join('\n') + '\n';
}

async function useLog(text) {
    await perks.flush();
    logFiles.write(historyFile, text);
    yearSummaries.forget();
    insights.releaseAllTime();
    insights.clearCache();
    perks.reset();
}

test('reward counts over every year are the same as reading every year', async () => {
    await useLog(threeYears());
    assert.ok(logFiles.yearFiles(historyFile).length === 3);

    const events = history.readEvents();
    const loginToId = analytics.buildLoginIndex(events);
    const expected = new Map();
    for (const event of events) {
        if (event.type !== 'request' || event.outcome !== 'ok') continue;
        const key = analytics.identityKey(event.user, loginToId);
        expected.set(key, (expected.get(key) || 0) + 1);
    }

    const users = new Map();
    for (const event of events) if (event.user?.login) users.set(event.user.login, event.user);
    assert.ok(users.size > 20);
    for (const user of users.values()) {
        const want = expected.get(analytics.identityKey(user, loginToId)) || 0;
        assert.strictEqual(perks.acceptedCount({ userId: user.id, userLogin: user.login }, user.login), want, user.login);
    }
    // Seen with a login only two years ago: their songs then are theirs.
    assert.strictEqual(perks.acceptedCount({ userId: '1000', userLogin: 'viewer0' }), expected.get('u:1000'));
    // Each finished year left a summary beside its log.
    assert.ok(fs.existsSync(history.sideFileOf(THIS_YEAR - 1, 'summary.json')));
});

test('this year\'s stats count new and returning people over every year', async () => {
    await useLog(threeYears());
    const now = Date.now();
    const old = insights.buildModel(catalog.hydrate(history.readEvents(), now), now);
    const current = insights.currentModel(now);
    for (const period of [String(THIS_YEAR), `${THIS_YEAR}-${String(Math.max(1, new Date().getMonth())).padStart(2, '0')}`]) {
        const bounds = insights.periodBounds(period);
        assert.deepStrictEqual(strip(insights.summarizeRange(current, bounds)), strip(insights.summarizeRange(old, bounds)), period);
    }
});

test('all time loads in the background, and is let go', async () => {
    await useLog(threeYears());
    assert.throws(() => insights.getStats('all'), err => err.code === 'LOADING');
    const loading = insights.loadAllTime();
    assert.strictEqual(insights.allTimeStatus().state, 'loading');
    await loading;
    const status = insights.allTimeStatus();
    assert.strictEqual(status.state, 'ready');
    assert.ok(status.done === status.total && status.total > 0);

    // Built in a worker thread: the same as building it here.
    const fromWorker = strip(insights.getStats('all'));
    const profile = await insights.getViewerAllTime('viewer3');
    assert.strictEqual(profile.scope, 'all');
    insights.releaseAllTime();
    assert.strictEqual(insights.allTimeStatus().state, 'idle');
    assert.throws(() => insights.getStats('all'), err => err.code === 'LOADING');

    await insights.loadAllTimeHere();
    assert.deepStrictEqual(strip(insights.getStats('all')), fromWorker);
    assert.deepStrictEqual(strip(insights.getViewer('viewer3', Date.now(), { allTime: true })), strip(profile));
    const now = Date.now();
    const old = insights.buildModel(catalog.hydrate(history.readEvents(), now), now);
    assert.deepStrictEqual(fromWorker.totals, strip(insights.summarizeRange(old, { from: -Infinity, to: Infinity }).totals));
    insights.releaseAllTime();
});

// Recaps start in 2027 (insights.RECAP_FIRST_YEAR): these two are set in
// 2030, with the clock passed in.
const LATER = 2030;

test('a year recap counts its own year: tickets, first songs, and twins', async () => {
    await useLog(threeYears({ people: 160, perStream: 40, last: LATER }));
    const year = String(LATER - 1);
    const after = new Date(LATER, 0, 2).getTime();

    // Searched in slices, then built: the same twins as searched in one go.
    await insights.prepareRecap(year, after);
    const sliced = insights.getRecap(year, after);
    insights.clearCache();
    const straight = insights.getRecap(year, after);
    assert.ok(sliced.twins);
    assert.deepStrictEqual(sliced.twins, straight.twins);

    // The first person to ask that year holds ticket 1, whoever came before.
    const events = history.readEvents({ years: [LATER - 1] });
    const first = events.find(event => event.type === 'request' && event.outcome === 'ok');
    const people = insights.peopleIn(year, after);
    const firstKey = people.find(person => person.login === first.user.login)?.key;
    const recap = insights.getViewerRecap(year, firstKey, after);
    assert.strictEqual(recap.ticket, 1);
    assert.strictEqual(recap.firstEver.at, Date.parse(first.t));
});

test('a stream live at midnight on New Year\'s Eve belongs to both years', async () => {
    const start = iso(LATER - 1, 11, 31, 22);
    const lines = [
        { t: start, type: 'stream', state: 'online', startedAt: start },
        { t: iso(LATER - 1, 11, 31, 23, 30), type: 'request', outcome: 'ok', source: 'chat', user: { id: '1', login: 'ada' }, track: track('s1', 'A') },
        { t: iso(LATER, 0, 1, 0, 30), type: 'request', outcome: 'ok', source: 'chat', user: { id: '2', login: 'ben' }, track: track('s2', 'B') },
        { t: iso(LATER, 0, 1, 1), type: 'stream', state: 'offline', startedAt: start }
    ];
    await useLog(lines.map(line => JSON.stringify({ v: 1, ...line })).join('\n') + '\n');
    assert.deepStrictEqual(logFiles.yearFiles(historyFile).map(file => path.basename(file)),
        [`queue-history-${LATER - 1}.jsonl`, `queue-history-${LATER}.jsonl`]);

    // This year's model has the whole stream, both songs in it.
    const current = insights.currentModel(new Date(LATER, 5, 1).getTime());
    assert.strictEqual(current.streams.length, 1);
    assert.strictEqual(current.streams[0].start, Date.parse(start));
    assert.strictEqual(current.streams[0].live, false);

    // Last year's recap sees a stream that ended, and only its own song.
    const recap = insights.getRecap(String(LATER - 1), new Date(LATER, 0, 2).getTime());
    assert.strictEqual(recap.totals.songs, 1);
    assert.strictEqual(recap.totals.streams, 1);
});

test('a finished year\'s summary is worked out again when its log changes', async () => {
    await useLog(threeYears());
    const before = perks.acceptedCount({ userId: '1003', userLogin: 'viewer3' });
    // A backup put back by hand, with one more song two years ago.
    const file = history.fileOf(THIS_YEAR - 2);
    fs.appendFileSync(file, JSON.stringify({ v: 1, t: iso(THIS_YEAR - 2, 5, 5, 21), type: 'request', outcome: 'ok', source: 'chat', user: { id: '1003', login: 'viewer3' }, track: track('x', 'X') }) + '\n');
    perks.reset();
    assert.strictEqual(perks.acceptedCount({ userId: '1003', userLogin: 'viewer3' }), before + 1);
});

const jsonl = events => events.map(event => JSON.stringify({ v: 1, ...event })).join('\n') + '\n';
const ada = { id: '1', login: 'ada', display: 'ada' };
const ben = { id: '2', login: 'ben', display: 'ben' };
const ask = (t, user, id, artist) => ({ t, type: 'request', outcome: 'ok', source: 'chat', user, track: { ...track(id, artist), releaseDate: null } });

test('in January, the last stream is last year\'s until there is a new one', async () => {
    const day = (year, month, date, hour) => iso(year, month, date, hour);
    await useLog(jsonl([
        ask(day(LATER - 2, 2, 1, 20), ada, 's0', 'A'),
        { t: day(LATER - 1, 11, 20, 20), type: 'stream', state: 'online', startedAt: day(LATER - 1, 11, 20, 20) },
        ask(day(LATER - 1, 11, 20, 21), ada, 's1', 'A'),
        ask(day(LATER - 1, 11, 20, 21), ben, 's2', 'B'),
        { t: day(LATER - 1, 11, 20, 23), type: 'stream', state: 'offline', startedAt: day(LATER - 1, 11, 20, 20) }
    ]));
    const now = new Date(LATER, 0, 5, 12).getTime();
    await insights.prepare({ now, range: 'stream' });
    const last = insights.getStats('stream', now);
    const old = insights.buildModel(history.readEvents(), now);
    assert.strictEqual(last.totals.songs, 2);
    assert.strictEqual(last.empty, false);
    // The same as with every year read: ada is back after months, ben is new.
    assert.deepStrictEqual(strip(last.people), strip(insights.summarizeRange(old, { from: last.from, to: last.to }).people));
    assert.strictEqual(last.totals.newPeople, 1);

    // Someone in that stream opens, with last year's numbers and said so.
    const profile = insights.getViewer('u:2', now);
    assert.deepStrictEqual([profile.year, profile.songs, profile.months.length, profile.months.at(-1).songs], [LATER - 1, 1, 12, 1]);

    // This month and this year have nothing yet, which isn't "nothing ever".
    const month = insights.getStats('month', now);
    assert.deepStrictEqual([month.totals.songs, month.empty], [0, false]);
});

test('all time looks up songs from every year, and stops when it is let go', async () => {
    const bare = (year, n) => ({ t: iso(year, 3, 1, 20, n), type: 'heard', trackId: `old${n}`, startedAt: iso(year, 3, 1, 20, n), progressMs: 0, track: { id: `old${n}`, name: `Old ${n}`, durationMs: 180000 } });
    const log = jsonl([
        ask(iso(THIS_YEAR - 1, 3, 1, 20), ada, 'full', 'A'),
        { t: iso(THIS_YEAR - 1, 3, 1, 19, 59), type: 'request', outcome: 'ok', source: 'chat', user: ada, track: { id: 'idonly' } },
        ...Array.from({ length: 50 }, (_, n) => bare(THIS_YEAR - 1, n))
    ]);
    const asked = [];
    let hold = null;
    catalog.setFetcher(async ids => {
        asked.push(...ids);
        if (hold) await hold;
        return Object.fromEntries(ids.map(id => [id, { id, name: `Name of ${id}`, artists: [{ id: 'art', name: 'Found Artist' }], album: { id: 'alb', name: 'Album', images: [], release_date: '2001-01-01' }, duration_ms: 180000 }]));
    });
    try {
        await useLog(log);
        await insights.loadAllTime();
        assert.strictEqual(insights.allTimeStatus().state, 'ready');
        assert.ok(asked.includes('idonly') && asked.includes('old7'));
        const profile = await insights.getViewerAllTime('u:1');
        assert.ok(profile.recent.some(song => song.name === 'Name of idonly' && song.artists === 'Found Artist'), JSON.stringify(profile.recent));
        insights.releaseAllTime();

        // Let go while Spotify is being asked: it ends there.
        catalog.setFetcher(async ids => { asked.push(...ids); await hold; return {}; });
        let open;
        hold = new Promise(resolve => { open = resolve; });
        const loading = insights.loadAllTime();
        while (insights.allTimeStatus().step !== 'songs') await new Promise(resolve => setTimeout(resolve, 5));
        insights.releaseAllTime();
        open();
        await loading;
        assert.strictEqual(insights.allTimeStatus().state, 'idle');
    } finally {
        catalog.setFetcher(async ids => Object.fromEntries(ids.map(id => [id, null])));
    }
});

test('songs are looked up a hundred at a time, once, and what came back is kept', async () => {
    const ids = Array.from({ length: 250 }, (_, n) => `song${n}`);
    const batches = [];
    let fail = true;
    catalog.setFetcher(async batch => {
        batches.push(batch.length);
        if (batches.length === 2 && fail) throw new Error('Spotify is busy');
        return Object.fromEntries(batch.map(id => [id, null]));
    });
    const warn = console.warn;
    console.warn = () => {};
    try {
        assert.strictEqual(await catalog.lookup(ids), 100);
        fail = false;
        // Two pages opened at once: the second finds it all there.
        const counts = await Promise.all([catalog.lookup(ids), catalog.lookup(ids)]);
        assert.deepStrictEqual(counts, [150, 0]);
        assert.deepStrictEqual(batches, [100, 100, 100, 50]);

        catalog.setFetcher(async batch => Object.fromEntries(batch.map(id => [id, null])));
        const signal = { aborted: false };
        const stopped = catalog.lookup(ids, Date.now(), { signal });
        setTimeout(() => { signal.aborted = true; }, 60);
        assert.strictEqual(await stopped, 100);
    } finally {
        console.warn = warn;
        catalog.setFetcher(async batch => Object.fromEntries(batch.map(id => [id, null])));
    }
});

test('opening a page while chat adds to the log reads it once, and misses nothing', async () => {
    await useLog(threeYears());
    const now = Date.now();
    await insights.prepare({ now });
    const model = insights.currentModel(now);
    logFiles.append(historyFile, JSON.stringify({ v: 1, t: new Date(now).toISOString(), type: 'request', outcome: 'ok', source: 'chat', user: ada, track: track('new', 'N') }) + '\n');
    assert.strictEqual(insights.currentModel(now), model, 'the page it was built for is not made to wait again');
    await insights.prepare({ now });
    assert.strictEqual(insights.currentModel(now).requests.length, model.requests.length + 1);
});

test('a played song with its details in another line isn\'t asked about', async () => {
    const full = { ...track('s1', 'A'), releaseDate: '2001' };
    const events = [
        { type: 'heard', track: { id: 's1', name: 's1' } },
        { type: 'request', track: full },
        { type: 'heard', track: { id: 's2', name: 's2' } }
    ];
    assert.deepStrictEqual(catalog.idsIn(events), ['s2']);
    catalog.hydrate(events);
    assert.strictEqual(events[0].track.albumId, 'al-s1');
});

test('counting ahead of time gives the same rewards, and gives way to a request', async () => {
    const log = threeYears();
    await useLog(log);
    const want = perks.acceptedCount({ userId: '1003', userLogin: 'viewer3' });
    perks.reset();
    await perks.prepare();
    assert.strictEqual(perks.acceptedCount({ userId: '1003', userLogin: 'viewer3' }), want);
    // A request accepted while it is still reading is counted, once.
    perks.reset();
    const preparing = perks.prepare();
    assert.strictEqual(perks.accept({ userId: '1003', userLogin: 'viewer3', sub: false }).requestNumber, want + 1);
    await preparing;
    assert.strictEqual(perks.acceptedCount({ userId: '1003', userLogin: 'viewer3' }), want + 1);
});

test('this year and the last can be asked for in turn without either being worked out again', async () => {
    await useLog(jsonl([ask(iso(THIS_YEAR - 2, 3, 1, 20), ada, 's1', 'A'), ask(iso(THIS_YEAR - 1, 3, 1, 20), ada, 's2', 'B')]));
    const last = yearSummaries.past(THIS_YEAR - 1);
    const current = yearSummaries.past(THIS_YEAR);
    assert.strictEqual(yearSummaries.past(THIS_YEAR - 1), last);
    assert.strictEqual(yearSummaries.past(THIS_YEAR), current);
});

test('a profile asked for just before All time is let go is still answered', async () => {
    await useLog(jsonl([ask(iso(THIS_YEAR - 1, 3, 1, 20), ada, 's1', 'A')]));
    await insights.loadAllTime();
    const asked = insights.getViewerAllTime('u:1');
    insights.releaseAllTime();
    const outcome = await Promise.race([
        asked.then(() => 'answered', () => 'refused'),
        new Promise(resolve => setTimeout(resolve, 3000, 'nothing'))
    ]);
    assert.notStrictEqual(outcome, 'nothing');
});

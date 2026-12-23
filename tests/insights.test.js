const test = require('node:test');
const logFiles = require('./log-files');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-insights-'));
process.env.QUEUEIFY_DATA_DIR = sandbox;
process.env.QUEUEIFY_HISTORY_FILE = path.join(sandbox, 'queue-history.jsonl');

for (const mod of ['../services/history', '../services/analytics', '../services/yearSummaries', '../services/insights']) delete require.cache[require.resolve(mod)];
const insights = require('../services/insights');

test.after(() => {
    delete process.env.QUEUEIFY_DATA_DIR;
    delete process.env.QUEUEIFY_HISTORY_FILE;
    fs.rmSync(sandbox, { recursive: true, force: true });
});

const track = (id, artist, extra = {}) => ({ id, name: id, artists: [{ id: artist, name: artist }], durationMs: 180000, albumId: `al-${id}`, ...extra });
const request = (t, login, tr) => ({ v: 1, t, type: 'request', outcome: 'ok', source: 'chat', user: { id: login, login, display: login }, track: tr });

test('a month is summarized from its own requests, and people keep their arrival ticket', () => {
    const model = insights.buildModel([
        request('2026-12-30T20:00:00', 'old', track('a', 'X')),
        request('2027-01-04T20:00:00', 'ada', track('b', 'X')),
        request('2027-01-04T20:05:00', 'ben', track('c', 'Y')),
        request('2027-01-04T20:10:00', 'ada', track('b', 'X')),
        { v: 1, t: '2027-01-04T20:11:00', type: 'request', outcome: 'tooLong', user: { id: 'ben', login: 'ben' } }
    ]);
    const month = insights.summarizeRange(model, insights.periodBounds('2027-01'));

    assert.strictEqual(month.totals.songs, 3);
    assert.strictEqual(month.totals.people, 2);
    assert.strictEqual(month.totals.newPeople, 2);
    assert.strictEqual(month.totals.turnedAway, 1);
    assert.strictEqual(month.onRepeat[0].count, 2);
    assert.deepStrictEqual(month.people.map(p => [p.name, p.ticket]), [['ada', 2], ['ben', 3]]);
});

test('recaps do not cover anything before 2027', () => {
    assert.strictEqual(insights.getRecap('2026'), null);
    assert.strictEqual(insights.getRecap('2026-12'), null);
});

test('a few songs earn no persona, a pattern earns one with its receipt', () => {
    const model = insights.buildModel([]);
    const old = i => ({ at: Date.parse(`2027-02-0${i}T20:00:00Z`), key: 'u:ada', track: track(`s${i}`, `A${i}`, { releaseDate: '1985-05-01' }) });

    assert.deepStrictEqual(insights.personasFor(model, 'u:ada', [1, 2, 3].map(old), []), []);
    const personas = insights.personasFor(model, 'u:ada', [1, 2, 3, 4, 5, 6].map(old), []);
    assert.strictEqual(personas[0].id, 'time-traveler');
    assert.match(personas[0].receipt, /6 of your 6 songs/);
});

test('a distributor prefix counts as the country that issued it', () => {
    const facts = require('../services/recapFacts');
    assert.strictEqual(facts.country({ isrc: 'QZES82012345' }), 'US');
    assert.strictEqual(facts.country({ isrc: 'TCADX2112345' }), 'US');
    assert.strictEqual(facts.country({ isrc: 'SEUM71801234' }), 'SE');
    assert.strictEqual(facts.country({ isrc: null }), null);
});

test('album placement is unknown, not "no", for singles and old requests', () => {
    const facts = require('../services/recapFacts');
    assert.strictEqual(facts.isOpener({ trackNumber: 1, albumTracks: 1, albumType: 'single' }), null);
    assert.strictEqual(facts.isOpener({}), null);
    assert.strictEqual(facts.isCloser({ trackNumber: 12, albumTracks: 12, albumType: 'album' }), true);
    assert.strictEqual(facts.isDeepCut({ trackNumber: 9, albumTracks: 12, albumType: 'album' }), true);
    assert.strictEqual(facts.isDeepCut({ trackNumber: 2, albumTracks: 12, albumType: 'album' }), false);
});

test('a stream Twitch reported is one stream, even when its last song runs past the end', () => {
    const at = iso => ({ t: iso });
    const model = insights.buildModel([
        { v: 1, t: '2027-03-02T19:00:10', type: 'stream', state: 'online', startedAt: '2027-03-02T19:00:00' },
        { ...at('2027-03-02T21:58:00'), v: 1, type: 'heard', trackId: 'z', startedAt: '2027-03-02T21:58:00', progressMs: 0, track: track('z', 'Z', { durationMs: 600000 }) },
        { v: 1, t: '2027-03-02T22:00:00', type: 'stream', state: 'offline', startedAt: '2027-03-02T19:00:00' }
    ]);
    assert.strictEqual(model.streams.length, 1);
    assert.strictEqual(model.streams[0].guessed, false);
});

test('a recap finds request twins, the busiest hour, top albums, and the song chat asked about', () => {
    const artistsOf = names => names.map(name => ({ id: name, name }));
    const events = [];
    // ada and ben share four artists; cal shares one with each.
    ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].forEach((artist, i) => {
        const at = `2027-03-02T21:${String(i).padStart(2, '0')}:00`;
        events.push(request(at, 'ada', { ...track(`a${i}`, artist), artists: artistsOf([artist]), albumId: i < 5 ? 'al-big' : `al-${i}` }));
        events.push(request(at, 'ben', { ...track(`b${i}`, i < 4 ? artist : `Z${i}`), artists: artistsOf([i < 4 ? artist : `Z${i}`]) }));
        events.push(request(`2027-03-02T09:0${i}:00`, 'cal', { ...track(`c${i}`, i === 0 ? 'A' : `Y${i}`), artists: artistsOf([i === 0 ? 'A' : `Y${i}`]) }));
    });
    events.push({ v: 1, t: '2027-03-02T21:30:00', type: 'heard', trackId: 'a0', startedAt: '2027-03-02T21:29:00', track: track('a0', 'A') });
    events.push({ v: 1, t: '2027-03-02T21:31:00', type: 'ask', trackId: 'a0', by: 'cal' });
    events.push({ v: 1, t: '2027-03-02T21:32:00', type: 'ask', trackId: 'a0', by: 'ben' });
    events.push({ v: 1, t: '2027-03-02T21:35:00', type: 'viewers', count: 88 });
    logFiles.write(process.env.QUEUEIFY_HISTORY_FILE, events.map(event => JSON.stringify(event)).join('\n') + '\n');
    insights.clearCache();

    const now = Date.parse('2027-04-10T12:00:00');
    const recap = insights.getRecap('2027-03', now);
    // Twins are a year's slide: a month shows only its top songs and artists.
    assert.strictEqual(recap.twins, null);
    const year = insights.getRecap('2027', Date.parse('2028-01-10T12:00:00'));
    assert.deepStrictEqual(year.twins.names, ['ada', 'ben']);
    assert.strictEqual(year.twins.shared, 4);
    assert.strictEqual(recap.hours[21], 16);
    assert.strictEqual(recap.hours[9], 8);
    assert.strictEqual(recap.topAlbums[0].albumId, 'al-big');
    assert.strictEqual(recap.topAlbums[0].count, 5);
    assert.strictEqual(recap.asks.total, 2);
    assert.strictEqual(recap.asks.top.name, 'a0');
    assert.strictEqual(recap.crowd.count, 88);
    // A is the top artist, and cal asked for it first, that morning.
    assert.strictEqual(recap.artistCards[0].name, 'A');
    assert.strictEqual(recap.artistCards[0].firstBy, 'cal');

    const ben = insights.getViewerRecap('2027-03', 'ben', now);
    assert.strictEqual(ben.twin.name, 'ada');
    // cal shares one artist with each: not enough to be anyone's twin.
    assert.strictEqual(insights.getViewerRecap('2027-03', 'cal', now).twin, null);
});

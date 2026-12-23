// Every stat a recap slide shows has to come from something the bot really
// writes down. This drives the same recording calls the bot makes - a request
// as queueSong logs it, a song as the playback watcher logs it, a stream and
// its viewer count as Twitch reports them, an !np - and checks each slide's
// numbers come out the other end, for a month and for a year.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-recap-tracking-'));
process.env.QUEUEIFY_DATA_DIR = sandbox;
process.env.QUEUEIFY_HISTORY_FILE = path.join(sandbox, 'queue-history.jsonl');
process.env.QUEUEIFY_VIEWER_EFFECTS_FILE = path.join(sandbox, 'viewer-effects.json');
for (const mod of ['../services/history', '../services/streamLog', '../services/yearSummaries', '../services/insights', '../services/perks', '../services/catalog']) delete require.cache[require.resolve(mod)];
const history = require('../services/history');
const streamLog = require('../services/streamLog');
const insights = require('../services/insights');
const perks = require('../services/perks');
const catalog = require('../services/catalog');

test.after(() => {
    delete process.env.QUEUEIFY_DATA_DIR;
    delete process.env.QUEUEIFY_HISTORY_FILE;
    delete process.env.QUEUEIFY_VIEWER_EFFECTS_FILE;
    fs.rmSync(sandbox, { recursive: true, force: true });
});

// A track the way Spotify's API hands it over.
// The ISRC is one per recording, its first two letters the country.
// Every one made is what the fake Spotify answers lookups with: the log only
// keeps ids, and the names come back from Spotify when a recap is built.
const spotifyTracks = new Map();
const spotifyTrack = (id, artist, opts) => {
    const track = makeTrack(id, artist, opts);
    spotifyTracks.set(id, track);
    return track;
};
const makeTrack = (id, artist, { year = 2008, country = 'GB', album = `al-${id}` } = {}) => ({
    id,
    name: `Song ${id}`,
    artists: [{ id: `ar-${artist}`, name: artist }],
    album: { id: album, name: `Album ${album}`, total_tracks: 12, album_type: 'album', release_date: `${year}-05-01` },
    track_number: 3,
    duration_ms: 200000,
    explicit: false,
    external_ids: { isrc: `${country}AAA27${id.padStart(5, '0')}` }
});
const viewer = login => ({ userId: `id-${login}`, userLogin: login, userName: login, sub: true, subTier: 1 });

test('every recap slide gets its numbers from what the bot records', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-03-02T19:59:00') });
    const at = iso => t.mock.timers.setTime(Date.parse(iso));
    streamLog.reset();

    // The stream goes live, as Twitch reports it, with people watching.
    at('2027-03-02T20:00:00');
    await streamLog.checkLive('b1', async () => ({ data: [{ started_at: '2027-03-02T20:00:00Z', type: 'live', viewer_count: 57 }] }));

    // ada and ben ask for the same four artists; cal asks for one of them.
    const shared = ['Moth', 'Glass', 'Polar', 'Lunar'];
    const songs = [];
    for (let i = 0; i < 10; i += 1) {
        const ada = spotifyTrack(`a${i}`, shared[i % 4] + (i >= 8 ? 'X' : ''), { year: 1990 + i, country: i % 2 ? 'US' : 'SE', album: i < 4 ? 'al-big' : `al-a${i}` });
        const ben = spotifyTrack(`b${i}`, shared[i % 4], { year: 2015, album: `al-b${i % 3}` });
        songs.push(['ada', ada], ['ben', ben]);
    }
    songs.push(['cal', spotifyTrack('c0', 'Moth')]);
    // ben comes back to one of his own.
    songs.push(['ben', spotifyTrack('b0', 'Moth', { year: 2015, album: 'al-b0' })]);
    // A song asked for three times, so chat has a top song to show.
    // Same recording as ada's a0, so the same ISRC.
    songs.push(['cal', spotifyTrack('a0', 'Moth', { album: 'al-big', country: 'SE' })], ['ben', spotifyTrack('a0', 'Moth', { album: 'al-big', country: 'SE' })]);

    let clock = Date.parse('2027-03-02T20:05:00');
    for (const [login, track] of songs) {
        at(new Date(clock).toISOString());
        history.recordRequest({ outcome: 'ok', source: 'chat', requester: viewer(login), username: login, track, queuePosition: 1 });
        clock += 30000;
    }
    // The songs come on, the way the playback watcher logs them.
    for (const [login, track] of songs) {
        at(new Date(clock).toISOString());
        history.recordHeard({
            track: { id: track.id, name: track.name, durationMs: track.duration_ms },
            startedAt: clock,
            progressMs: 0,
            queuedBy: login,
            context: { type: 'playlist', uri: 'spotify:playlist:p1' },
            shuffle: true
        });
        clock += 200000;
    }
    // The streamer's own music between requests, from one playlist on shuffle.
    for (let i = 0; i < 24; i += 1) {
        at(new Date(clock).toISOString());
        const own = spotifyTrack(i % 3 ? `own${i}` : 'own-fave', 'Streamer Pick');
        history.recordHeard({ track: { id: own.id, name: own.name, durationMs: 200000 }, startedAt: clock, progressMs: 0, queuedBy: null, context: { type: 'playlist', uri: 'spotify:playlist:p1' }, shuffle: true });
        clock += 200000;
    }
    // ada changes her widget effect, the way !fx saves it. The same pick sent
    // twice is not a change.
    perks.setPick('id-ada', 'ada', 'neon');
    perks.setPick('id-ada', 'ada', 'neon');
    perks.setPick('id-ada', 'ada', 'confetti');
    perks.setPick('id-ada', 'ada', 'neon', 'gold');
    perks.setPick('id-ben', 'ben', 'neon');
    // Chat asks what's playing.
    at(new Date(clock).toISOString());
    history.recordAsk({ trackId: 'a0', by: 'cal' });
    history.recordAsk({ trackId: 'a0', by: 'ben' });
    // Still live five minutes on, with more watching; then the stream ends.
    await streamLog.checkLive('b1', async () => ({ data: [{ started_at: '2027-03-02T20:00:00Z', type: 'live', viewer_count: 88 }] }));
    at(new Date(clock + 60000).toISOString());
    streamLog.noteOffline();
    await history.flush();
    insights.clearCache();
    const looked = [];
    catalog.setFetcher(async ids => {
        looked.push(...ids);
        return Object.fromEntries(ids.map(id => [id, spotifyTracks.get(id) || null]));
    });
    await insights.prepare();
    // Songs heard without their album details are looked up; requests carry theirs.
    assert.ok(looked.length > 0, 'a song heard with only its id is looked up from Spotify');

    const now = Date.parse('2028-01-05T12:00:00');
    for (const period of ['2027-03', '2027']) {
        const r = insights.getRecap(period, now);
        const where = `the ${period} recap`;
        assert.ok(r, where);
        assert.strictEqual(r.totals.songs, songs.length, `${where}: songs queued`);
        assert.strictEqual(r.totals.streams, 1, `${where}: streams`);
        assert.ok(r.totals.chatMinutes > 0 && !r.totals.minutesEstimated, `${where}: real minutes played`);
        assert.ok(r.first?.by, `${where}: first request`);
        assert.ok(r.onRepeat.length >= 1 && r.onRepeat[0].count === 3, `${where}: top songs`);
        assert.ok(r.artistCards.length >= 3 && r.artistCards.every(card => card.firstBy && card.albumId && card.people), `${where}: artist cards`);
        assert.strictEqual(r.topAlbums[0].albumId, 'al-big', `${where}: top albums`);
        assert.ok(Number.isFinite(r.year), `${where}: the year chat listens like`);
        assert.ok(r.music.decades.filter(d => d.count).length >= 3, `${where}: eras`);
        assert.strictEqual(r.hours[20], songs.length, `${where}: busiest hour`);
        assert.ok(r.artistCount >= 4 && r.debuts.count >= 4, `${where}: artists brought`);
        assert.deepStrictEqual(r.music.countries.map(c => c.code).sort(), ['GB', 'SE', 'US'], `${where}: countries`);
        if (period === '2027') assert.deepStrictEqual([...r.twins.names].sort(), ['ada', 'ben'], `${where}: request twins`);
        else assert.strictEqual(r.twins, null, `${where}: no twins search for a month`);
        assert.deepStrictEqual([r.asks.total, r.asks.top?.id], [2, 'a0'], `${where}: !np`);
        assert.strictEqual(r.crowd.count, 88, `${where}: biggest crowd`);
        assert.deepStrictEqual([r.effects.total, r.effects.people, r.effects.favorite.effect, r.effects.most.name, r.effects.most.count], [4, 2, 'neon', 'ada', 3], `${where}: effect changes`);
        assert.ok(r.streamer.ownSongs >= 20 && r.streamer.mostPlayed?.times >= 3, `${where}: the streamer's most played`);
        assert.ok(r.streamer.topPlaylist?.share > 0.4 && r.streamer.shuffleShare === 1, `${where}: playlist and shuffle`);
        assert.strictEqual(r.credits.length, 3, `${where}: credits`);
        if (period === '2027') assert.strictEqual(r.months[2].songs, songs.length, 'month by month');

        const ada = insights.getViewerRecap(period, 'ada', now);
        assert.strictEqual(ada.songs, 10, `${where}: ada's songs`);
        assert.ok(ada.minutes > 0 && !ada.minutesEstimated, `${where}: ada's real minutes`);
        assert.ok(ada.firstEver.name, `${where}: ada's first song`);
        assert.ok(ada.artists.length >= 2 && ada.artists.every(a => a.albumId), `${where}: ada's artist cards`);
        assert.strictEqual(ada.topAlbums[0].albumId, 'al-big', `${where}: ada's top album`);
        assert.ok(Number.isFinite(ada.year), `${where}: ada's year`);
        assert.strictEqual(ada.hours[20], 10, `${where}: ada's busiest hour`);
        assert.strictEqual(ada.twin?.name, 'ben', `${where}: ada's twin`);
        assert.ok(ada.brought.some(b => b.followers.length), `${where}: trailblazer`);
        assert.ok(ada.personas.length, `${where}: persona`);
        assert.deepStrictEqual([ada.effects.total, ada.effects.favorite.effect], [3, 'neon'], `${where}: ada's effect changes`);

        const ben = insights.getViewerRecap(period, 'ben', now);
        assert.ok(ben.topSongs[0].count >= 2, `${where}: ben's top songs`);
    }
});

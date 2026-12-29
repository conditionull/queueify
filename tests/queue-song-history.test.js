const test = require('node:test');
const logFiles = require('./log-files');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-queuesong-'));
const historyFile = path.join(sandbox, 'queue-history.jsonl');

// Set before anything is required. queueSong pulls in history.js, which
// resolves its path at load.
process.env.QUEUEIFY_DATA_DIR = sandbox;
process.env.QUEUEIFY_HISTORY_FILE = historyFile;

const spotifyPath = require.resolve('../spotify.js');
const syncQueuePath = require.resolve('../services/syncQueue.js');
const messagesPath = require.resolve('../services/messages');
const refundPath = require.resolve('../services/refundRedeem');
const historyPath = require.resolve('../services/history');
const queueSongPath = require.resolve('../services/queueSong');

const stubbed = [spotifyPath, syncQueuePath, messagesPath, refundPath, historyPath, queueSongPath];
for (const module of stubbed) delete require.cache[module];

// Stand-ins for everything queueSong reaches for. Loading the real spotify.js
// would read a token file and try to talk to the network.
const spotify = {
    getTrackId: url => (String(url).includes('spotify.com/track/') ? 'TRACKID0000000000000A' : null),
    getTrack: async () => spotify.nextTrack,
    addToQueue: async () => { spotify.addCalls += 1; return spotify.nextAddResult; },
    // Only asked when a sync fails, to tell a Spotify that cannot be read
    // from one whose song changed mid-read.
    getUserQueue: async () => spotify.nextQueue,
    // Which steps Spotify is refusing for longer than queueify waits. See spotify.js.
    refusing: (...steps) => steps.some(step => spotify.refused.includes(step)),
    refused: [],
    addCalls: 0,
    nextTrack: null,
    nextQueue: { currentlyPlaying: null, queue: [] },
    nextAddResult: { status: 'ok', track: { id: 'TRACKID0000000000000A' } }
};

const said = [];
let refundResult = true;

require.cache[spotifyPath] = { id: spotifyPath, filename: spotifyPath, loaded: true, exports: spotify };
require.cache[syncQueuePath] = {
    id: syncQueuePath, filename: syncQueuePath, loaded: true,
    exports: {
        syncWithQueue: async () => (syncResult ? { queue: [] } : false),
        placeRequest: async () => ({ copiesAhead: 0 }),
        // turnQueue: Spotify's queue as read just before a request goes in.
        takeTurn: async () => ({ placed: () => {}, before: { queue: turnQueue } })
    }
};
require.cache[messagesPath] = {
    id: messagesPath, filename: messagesPath, loaded: true,
    exports: { sayMessage: (client, channel, key) => said.push(key), message: key => key }
};
require.cache[refundPath] = {
    id: refundPath, filename: refundPath, loaded: true,
    exports: async () => refundResult
};

let syncResult = true;
let turnQueue = [];

const history = require('../services/history');
const queueSong = require('../services/queueSong');
const { blacklist } = require('../core/state');

test.after(() => {
    delete process.env.QUEUEIFY_DATA_DIR;
    delete process.env.QUEUEIFY_HISTORY_FILE;
    for (const module of stubbed) delete require.cache[module];
    fs.rmSync(sandbox, { recursive: true, force: true });
});

const rawTrack = {
    id: 'TRACKID0000000000000A',
    name: 'Around the World',
    artists: [
        { id: 'ART1', name: 'Daft Punk' },
        { id: 'ART2', name: 'Pharrell Williams' }
    ],
    album: { id: 'ALB1', name: 'Homework', release_date: '1997-01-20' },
    duration_ms: 429000,
    explicit: false,
    popularity: 71,
    external_ids: { isrc: 'GBDUW9700018' },
    available_markets: new Array(180).fill('GB')
};

function freshState(overrides = {}) {
    return {
        queueEnabled: true,
        cooldownSeconds: 0,
        repeatBlockSeconds: 600,
        maxSongLength: 600,
        allowExplicit: true,
        blockedArtists: new Set(),
        blockedSongs: new Set(),
        blacklist: new Set(),
        broadcasterId: 'B1',
        spotifyRewardId: 'R1',
        cooldowns: new Map(),
        pendingQueue: [],
        addPendingTrack() { this.pendingQueue.push({}); },
        rememberRecentRequest() {},
        getRecentRequest: () => null,
        ...overrides
    };
}

async function run(args = {}, state = freshState()) {
    logFiles.write(historyFile, '');
    said.length = 0;
    syncResult = true;
    refundResult = true;
    spotify.nextTrack = rawTrack;
    spotify.nextAddResult = { status: 'ok', track: { id: rawTrack.id } };
    spotify.nextQueue = { currentlyPlaying: null, queue: [] };
    spotify.refused = [];

    Object.assign(spotify, args.spotify || {});
    if (args.sync === false) syncResult = false;

    await queueSong({
        client: {},
        channel: '#test',
        username: args.username ?? 'NyxTheCat',
        url: args.url ?? 'https://open.spotify.com/track/TRACKID0000000000000A',
        state,
        isRedeem: args.isRedeem ?? false,
        redemptionId: args.redemptionId ?? null,
        requester: args.requester
    });

    // The success and post-add branches sit behind a deliberate 1s timeout in
    // queueSong (it is what stops a burst of requests racing the cooldown).
    // Production timing is not changed to suit the test; the test waits.
    await new Promise(resolve => setTimeout(resolve, 1100));

    // Then for the line itself, which a busy computer can be late with. Every
    // request here logs one.
    const deadline = Date.now() + 10000;
    while (!history.readEvents().length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    await history.flush();

    return history.readEvents();
}

test('a successful request is logged once, with the whole track', async () => {
    const events = await run({
        requester: { userId: '9001', userLogin: 'nyxthecat', userName: 'NyxTheCat', sub: true, mod: false }
    });

    assert.strictEqual(events.length, 1);
    const [event] = events;

    assert.strictEqual(event.outcome, 'ok');
    assert.strictEqual(event.source, 'chat');
    assert.strictEqual(event.user.id, '9001');
    assert.strictEqual(event.user.login, 'nyxthecat');
    assert.strictEqual(event.user.sub, true);

    // A collaboration keeps both artists, which is the whole reason the raw
    // track is used here rather than formatTrack's joined string.
    assert.deepStrictEqual(event.track.artists.map(a => a.name), ['Daft Punk', 'Pharrell Williams']);
    assert.strictEqual(event.track.isrc, 'GBDUW9700018');
    assert.strictEqual(event.track.available_markets, undefined);

    // Only true at the moment it was queued, so it is stored rather than derived.
    assert.strictEqual(event.queuePosition, 1);
});

test('a request Spotify refuses is not logged as a success', async () => {
    const events = await run({ spotify: { nextAddResult: { status: 'toolong' } } });

    assert.strictEqual(events.length, 1);
    assert.strictEqual(events[0].outcome, 'tooLong');
    assert.strictEqual(events[0].track.id, rawTrack.id, 'the track is known here, so it is kept');
});

test('every rejection branch records its own outcome', async () => {
    const cases = [
        ['queueClosed', { }, freshState({ queueEnabled: false })],
        ['cooldown', { }, freshState({ cooldownSeconds: 60, cooldowns: new Map([['nyxthecat', Date.now()]]) })],
        ['invalidUrl', { url: 'banana' }, freshState()],
        ['notFound', { spotify: { nextTrack: null } }, freshState()],
        ['blockedArtist', { }, freshState({ blockedArtists: new Set(['daft punk']) })],
        ['blockedSong', { }, freshState({ blockedSongs: new Set(['TRACKID0000000000000A']) })],
        ['recentlyRequested', { }, freshState({ getRecentRequest: () => ({ requestedAt: new Date().toISOString() }) })],
        ['explicit', { spotify: { nextAddResult: { status: 'explicit' } } }, freshState()],
        ['addFailed', { spotify: { nextAddResult: { status: 'failed' } } }, freshState()],
        ['syncFailed', { sync: false, spotify: { nextQueue: false } }, freshState()]
    ];

    for (const [expected, args, state] of cases) {
        const events = await run(args, state);
        assert.strictEqual(events.length, 1, `${expected} should log exactly one event`);
        assert.strictEqual(events[0].outcome, expected);
    }
});

test('a sync that fails only because the song changed mid-read still queues the song', async () => {
    // syncWithQueue gives false both when Spotify cannot be read and when the
    // song playing kept changing under the read. Only the first is a reason
    // to turn the viewer away.
    const events = await run({ sync: false });

    assert.deepStrictEqual(said, ['queue.added']);
    assert.strictEqual(events.length, 1);
    assert.strictEqual(events[0].outcome, 'ok');
});

test('sub-only turns non-subs away, refunds a redeem, and lets subs and the streamer through', async () => {
    const subOnly = () => freshState({ subOnly: true });

    let events = await run({ requester: { userId: 'U1', userLogin: 'nyxthecat', sub: false, subTier: 0 } }, subOnly());
    assert.deepStrictEqual(said, ['queue.subOnly']);
    assert.strictEqual(events[0].outcome, 'subOnly');

    events = await run({
        isRedeem: true, redemptionId: 'RD1',
        requester: { userId: 'U1', userLogin: 'nyxthecat', sub: false, subTier: 0 }
    }, subOnly());
    assert.strictEqual(events[0].outcome, 'subOnly');
    assert.strictEqual(events[0].refunded, true, 'their points come back');

    // A redeem from somebody nobody can vouch for either way.
    events = await run({ isRedeem: true, redemptionId: 'RD2', requester: { userId: 'U2', userLogin: 'nyxthecat' } }, subOnly());
    assert.deepStrictEqual(said, ['queue.subOnlyUnconfirmed']);
    assert.strictEqual(events[0].refunded, true);

    events = await run({ requester: { userId: 'U1', userLogin: 'nyxthecat', sub: true, subTier: 1 } }, subOnly());
    assert.strictEqual(events[0].outcome, 'ok');

    events = await run({ username: 'test', requester: { userId: 'B1', userLogin: 'test', sub: false, subTier: 0 } }, subOnly());
    assert.strictEqual(events[0].outcome, 'ok', 'the streamer cannot sub to themselves');

    events = await run({ requester: { userId: 'U1', userLogin: 'nyxthecat', sub: false, subTier: 0 } });
    assert.strictEqual(events[0].outcome, 'ok', 'switched off, everybody may');
});

test('a song already in the Spotify queue is turned away, unless that is switched off', async () => {
    spotify.addCalls = 0;

    try {
        turnQueue = [{ id: 'OTHER' }, { id: 'TRACKID0000000000000A', ids: ['TRACKID0000000000000A'] }];

        let events = await run();
        assert.deepStrictEqual(said, ['queue.alreadyQueued']);
        assert.strictEqual(events[0].outcome, 'alreadyQueued');
        assert.strictEqual(spotify.addCalls, 0, 'it never reaches Spotify');

        // A local copy Spotify plays in place of the link counts too.
        turnQueue = [{ id: 'LOCALCOPY', ids: ['LOCALCOPY', 'TRACKID0000000000000A'] }];
        events = await run();
        assert.strictEqual(events[0].outcome, 'alreadyQueued');

        events = await run({}, freshState({ blockQueuedSongs: false }));
        assert.strictEqual(events[0].outcome, 'ok', 'switched off, the copy is let in');
        assert.strictEqual(spotify.addCalls, 1);
    } finally {
        turnQueue = [];
    }
});

test('a blocked artist names which artist it was', async () => {
    const events = await run({}, freshState({ blockedArtists: new Set(['pharrell williams']) }));

    assert.strictEqual(events[0].outcome, 'blockedArtist');
    assert.strictEqual(events[0].blockedArtistName, 'Pharrell Williams',
        'a track has several artists and only one of them is the reason');
});

test('a rejected redeem records whether the points came back', async () => {
    const events = await run(
        { isRedeem: true, redemptionId: 'RD1' },
        freshState({ queueEnabled: false })
    );

    assert.strictEqual(events[0].source, 'redeem');
    assert.strictEqual(events[0].refunded, true);
});

test('what was pasted is kept when the track could not be identified', async () => {
    const events = await run({ url: 'https://youtube.com/watch?v=dQw4w9WgXcQ' });

    assert.strictEqual(events[0].outcome, 'invalidUrl');
    assert.strictEqual(events[0].input, 'https://youtube.com/watch?v=dQw4w9WgXcQ');
    assert.strictEqual(events[0].track, undefined);
});

test('the per-viewer limit turns away a song past it, counting only that viewer\'s waiting songs', async () => {
    const mine = { queuedBy: 'nyxthecat', requesterId: 'U1' };
    const theirs = { queuedBy: 'someoneelse', requesterId: 'U2' };
    const chat = { userId: 'U1', userLogin: 'nyxthecat', userName: 'NyxTheCat' };
    const limited = (pendingQueue, limit = 2) => freshState({ maxSongsPerViewer: limit, pendingQueue });

    spotify.addCalls = 0;
    let events = await run({ requester: chat }, limited([mine, mine]));
    assert.deepStrictEqual(said, ['queue.userLimit']);
    assert.strictEqual(events[0].outcome, 'userLimit');
    assert.strictEqual(spotify.addCalls, 0, 'it never reaches Spotify');

    events = await run({ requester: chat }, limited([mine, theirs, theirs]));
    assert.strictEqual(events[0].outcome, 'ok', 'other viewers\' songs are not theirs');

    events = await run({ requester: chat }, limited([mine, mine, mine], 0));
    assert.strictEqual(events[0].outcome, 'ok', '0 is no limit');

    events = await run({ requester: chat }, freshState({ pendingQueue: [mine, mine, mine] }));
    assert.strictEqual(events[0].outcome, 'ok', 'off unless it is set');

    // A redeem passes the display name, which can differ from the login in
    // every way. The Twitch id still matches.
    events = await run({
        username: 'ニクス', isRedeem: true, redemptionId: 'RD1',
        requester: { userId: 'U1', userLogin: 'nyxthecat', userName: 'ニクス' }
    }, limited([mine, mine]));
    assert.strictEqual(events[0].outcome, 'userLimit');
    assert.strictEqual(events[0].refunded, true, 'their points come back');

    // Requests saved before ids were kept are matched by name.
    events = await run({ requester: chat }, limited([{ queuedBy: 'NyxTheCat' }, { queuedBy: 'nyxthecat' }]));
    assert.strictEqual(events[0].outcome, 'userLimit');

    events = await run({ username: 'test', requester: { userId: 'B1', userLogin: 'test' } },
        limited([{ queuedBy: 'test', requesterId: 'B1' }], 1));
    assert.strictEqual(events[0].outcome, 'ok', 'the streamer has no limit');
});

test('two songs sent back to back by one viewer are both counted against the limit', async () => {
    // The second request reaches the check only after the first has been
    // placed in the pending list (takeTurn), so it sees the first.
    const state = freshState({
        maxSongsPerViewer: 1,
        addPendingTrack(track, queuedBy) { this.pendingQueue.push({ queuedBy }); }
    });

    let events = await run({ requester: { userLogin: 'nyxthecat' } }, state);
    assert.strictEqual(events[0].outcome, 'ok');

    events = await run({ requester: { userLogin: 'nyxthecat' } }, state);
    assert.strictEqual(events[0].outcome, 'userLimit');
});

// Spotify asked for a wait longer than queueify sits through. Whichever step
// it showed up in, the viewer hears that Spotify is busy - not that the song
// doesn't exist - and a redeem gets its points back.
test('a request while Spotify is rate limiting says Spotify is busy and refunds a redeem', async () => {
    const steps = [
        ['reading the queue', { sync: false, spotify: { nextQueue: false, refused: ['queue'] } }],
        ['looking the song up', { spotify: { nextTrack: null, refused: ['track'] } }],
        ['adding the song', { spotify: { nextAddResult: { status: 'failed' }, refused: ['addToQueue'] } }]
    ];
    for (const [step, args] of steps) {
        const events = await run({ ...args, isRedeem: true, redemptionId: 'RD1' });
        assert.deepStrictEqual(said, ['queue.spotifyBusy'], step);
        assert.strictEqual(events.length, 1, step);
        assert.strictEqual(events[0].outcome, 'spotifyBusy', step);
        assert.strictEqual(events[0].refunded, true, step);
    }

    // Spotify refusing some other step says nothing about this failure.
    const events = await run({ spotify: { nextTrack: null, refused: ['addToQueue'] } });
    assert.deepStrictEqual(said, ['queue.notFound']);
    assert.strictEqual(events[0].outcome, 'notFound');
});

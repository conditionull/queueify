const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Set before the require: the token store resolves its path at load.
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-spotify-429-'));
process.env.QUEUEIFY_DATA_DIR = sandbox;
process.env.SPOTIFY_TOKEN_FILE = path.join(sandbox, 'spotify-token.json');
fs.writeFileSync(process.env.SPOTIFY_TOKEN_FILE, JSON.stringify({
    access_token: 'test-token', refresh_token: 'test-refresh', expires_at: Date.now() + 3600 * 1000
}));
for (const mod of ['../spotify-token-store', '../spotify']) delete require.cache[require.resolve(mod)];
const spotify = require('../spotify');

const realFetch = global.fetch;
test.after(() => {
    global.fetch = realFetch;
    delete process.env.QUEUEIFY_DATA_DIR;
    delete process.env.SPOTIFY_TOKEN_FILE;
    fs.rmSync(sandbox, { recursive: true, force: true });
});

const TRACK = 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC';
const track = { id: '4uLU6hMCjMI75M1A2tKUQC', name: 'Song', artists: [{ id: 'a', name: 'A' }], duration_ms: 180000, explicit: false, album: { id: 'al', images: [] } };

// A fake Spotify: answers from the list in turn, and counts what it was asked.
function fakeSpotify(answers) {
    const asked = [];
    global.fetch = async url => {
        asked.push(String(url));
        const answer = answers.length > 1 ? answers.shift() : answers[0];
        return new Response(answer.body ? JSON.stringify(answer.body) : null, { status: answer.status, headers: answer.headers || {} });
    };
    return asked;
}

const within = (promise, ms) => Promise.race([
    promise.then(value => ({ settled: true, value })),
    new Promise(resolve => setTimeout(() => resolve({ settled: false }), ms).unref())
]);

test('Spotify asking for an hour\'s wait fails the lookup now instead of hanging for the hour', async () => {
    spotify.resetRateLimit();
    fakeSpotify([{ status: 429, headers: { 'Retry-After': '3600' } }]);
    const outcome = await within(spotify.getTrack(TRACK), 2000);
    assert.ok(outcome.settled, 'still waiting after 2 seconds');
    assert.strictEqual(outcome.value, null);
    assert.ok(spotify.rateLimitedFor() > 3500 * 1000, 'remembers how long Spotify asked for');
});

test('while Spotify has asked for a long wait, nothing more is sent to it', async () => {
    spotify.resetRateLimit();
    const asked = fakeSpotify([{ status: 429, headers: { 'Retry-After': '600' } }]);
    await spotify.getTrack(TRACK);
    assert.strictEqual(asked.length, 1);

    for (let i = 0; i < 5; i++) assert.strictEqual(await spotify.getTrack(TRACK), null);
    assert.strictEqual(asked.length, 1, 'five more requests did not reach Spotify');
});

test('a short wait is waited out and the request still goes through', async () => {
    spotify.resetRateLimit();
    const asked = fakeSpotify([{ status: 429, headers: { 'Retry-After': '1' } }, { status: 200, body: track }]);
    const started = Date.now();
    const found = await spotify.getTrack(TRACK);
    assert.strictEqual(found?.id, track.id);
    assert.ok(Date.now() - started >= 950, 'waited the second Spotify asked for');
    assert.strictEqual(asked.length, 2);
});

test('a short wait holds other requests back too, instead of each one hitting the limit', async () => {
    spotify.resetRateLimit();
    const asked = fakeSpotify([{ status: 429, headers: { 'Retry-After': '1' } }, { status: 200, body: track }]);
    const first = spotify.getTrack(TRACK);
    await new Promise(resolve => setTimeout(resolve, 100));
    const second = spotify.getTrack(TRACK);
    await Promise.all([first, second]);
    // The first was refused once and retried; the second waited instead of
    // being sent into the limit.
    assert.strictEqual(asked.length, 3);
});

/* ------------------------------------------------------ quota, not rate */

// What Spotify's docs say a quota error looks like: a 429 whose body has
// "reason": "QUOTA_EXCEEDED", with a Retry-After header.
// https://developer.spotify.com/documentation/web-api/concepts/rate-limits
const quota = seconds => ({
    status: 429,
    headers: { 'Retry-After': String(seconds), 'Content-Type': 'application/json' },
    body: { error: { status: 429, message: 'Too many requests', reason: 'QUOTA_EXCEEDED' } }
});

test('a quota error is not retried automatically, even with a short Retry-After', async () => {
    // "When you receive a quota error, stop sending requests to the affected
    // endpoints and don't retry automatically."
    spotify.resetRateLimit();
    const asked = fakeSpotify([quota(2), { status: 200, body: track }]);
    assert.strictEqual(await spotify.getTrack(TRACK), null);
    assert.strictEqual(asked.length, 1, 'asked Spotify once, not again');
});

test('a quota error on album covers does not stop song requests', async () => {
    // Batch lookups use quota per item, so the yearly recap's covers are the
    // likeliest thing to run out. The songs viewers ask for must still go in.
    spotify.resetRateLimit();
    const asked = fakeSpotify([quota(7200), { status: 200, body: track }]);
    await spotify.getAlbums(['album000000000000000a']).catch(() => {});
    assert.strictEqual(asked.length, 1);

    const found = await spotify.getTrack(TRACK);
    assert.strictEqual(found?.id, track.id, 'a song lookup still reaches Spotify');

    // The albums themselves are left alone until Spotify's wait is over.
    await spotify.getAlbums(['album000000000000000b']).catch(() => {});
    assert.strictEqual(asked.filter(url => url.includes('/v1/albums')).length, 1);
});

test('a request whose own step ran out of quota is told Spotify is busy', async () => {
    spotify.resetRateLimit();
    fakeSpotify([quota(3600)]);
    assert.strictEqual(await spotify.getTrack(TRACK), null);
    assert.strictEqual(spotify.refusing('track'), true);
    assert.strictEqual(spotify.refusing('addToQueue'), false, 'adding to the queue was never refused');
});

test('a rate limit with no Retry-After waits a second before trying again, as Spotify\'s example does', async () => {
    spotify.resetRateLimit();
    const asked = fakeSpotify([{ status: 429 }, { status: 200, body: track }]);
    const started = Date.now();
    assert.strictEqual((await spotify.getTrack(TRACK))?.id, track.id);
    assert.ok(Date.now() - started >= 950, `retried after ${Date.now() - started} ms`);
    assert.strictEqual(asked.length, 2);
});

const answering = make => {
    const asked = [];
    global.fetch = async url => {
        asked.push(String(url));
        const answer = make(String(url), asked.length);
        return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status ?? 200, headers: answer.headers || {} });
    };
    return asked;
};

test('a song swapped for the copy that plays here keeps the id that was asked for', async () => {
    spotify.resetRateLimit();
    // As Spotify answers since linked_from was removed.
    answering(() => ({ body: { ...track, id: '1111111111111111111111' } }));
    const swapped = await spotify.getTrack(TRACK);
    assert.strictEqual(swapped.linked_from.id, track.id);
    const added = await spotify.addToQueue(TRACK, 600, true, swapped);
    const { sameTrack } = require('../core/sameTrack');
    assert.ok(sameTrack(added.track, { id: track.id }) && sameTrack(added.track, { id: '1111111111111111111111' }));
    // A song that wasn't swapped is left as it came.
    answering(() => ({ body: track }));
    assert.strictEqual((await spotify.getTrack(TRACK)).linked_from, undefined);
});

test('covers past the cache\'s size are still answered, and so is what came before Spotify stopped', async () => {
    spotify.resetRateLimit();
    const realTimeout = global.setTimeout;
    global.setTimeout = (fn, ms, ...rest) => realTimeout(fn, ms === 250 ? 0 : ms, ...rest);
    const idsOf = url => new URL(url).searchParams.get('ids').split(',');
    try {
        answering(url => ({ body: { albums: idsOf(url).map(id => ({ id, name: id, artists: [], images: [{ url: 'https://i.scdn.co/x' }] })) } }));
        const many = Array.from({ length: 2300 }, (_, n) => `album${String(n).padStart(10, '0')}`);
        assert.strictEqual(Object.keys(await spotify.getAlbums(many)).length, 2300);

        answering((url, n) => (n === 2
            ? { status: 429, headers: { 'Retry-After': '3600' }, body: { error: { status: 429, reason: 'QUOTA_EXCEEDED' } } }
            : { body: { albums: idsOf(url).map(id => ({ id, name: id, artists: [], images: [] })) } }));
        const next = Array.from({ length: 60 }, (_, n) => `later${String(n).padStart(10, '0')}`);
        assert.strictEqual(Object.keys(await spotify.getAlbums(next)).length, 20);
    } finally {
        global.setTimeout = realTimeout;
        spotify.resetRateLimit();
    }
});

test('a song is not sent again when the connection breaks after it was sent', async () => {
    spotify.resetRateLimit();
    let sent = 0;
    const failWith = code => {
        sent = 0;
        global.fetch = async () => {
            sent += 1;
            throw Object.assign(new TypeError('fetch failed'), { cause: { code } });
        };
        return spotify.addToQueue(TRACK, 600, true, track);
    };

    const lost = await failWith('UND_ERR_SOCKET');
    assert.strictEqual(sent, 1);
    assert.strictEqual(lost.answerLost, true);

    // Never got through at all, so trying again is safe.
    const unreached = await failWith('UND_ERR_CONNECT_TIMEOUT');
    assert.ok(sent > 1);
    assert.strictEqual(unreached.answerLost, false);
});

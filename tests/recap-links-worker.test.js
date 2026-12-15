// The recap links service (cloud/recap-links), run against a made-up KV, a
// made-up Durable Object namespace, and a made-up Twitch: no Cloudflare, no
// network.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { pathToFileURL } = require('url');

const src = file => pathToFileURL(path.join(__dirname, '..', 'cloud', 'recap-links', 'src', file)).href;
const load = async () => ({ ...(await import(src('worker.mjs'))), ...(await import(src('limits.mjs'))) });

function fakeKv({ failReads = false, failWrites = false } = {}) {
    const store = new Map();
    return {
        store,
        async get(key, type) {
            if (failReads) throw new Error('KV GET failed: 429');
            const value = store.get(key)?.value ?? null;
            return type === 'json' && value ? JSON.parse(value) : value;
        },
        async put(key, value, options) {
            if (failWrites) throw new Error('KV PUT failed: 429');
            store.set(key, { value, options });
        },
        async delete(key) { store.delete(key); }
    };
}

/**
 * Durable Objects as Cloudflare runs them: one object per name, and one
 * request at a time per object, each with its own storage.
 */
function fakeChannels(Channel) {
    const stores = new Map();
    const queues = new Map();
    return {
        stores,
        idFromName: name => name,
        get: id => ({
            fetch(url, init) {
                if (!stores.has(id)) stores.set(id, new Map());
                const store = stores.get(id);
                const storage = { get: async key => structuredClone(store.get(key)), put: async (key, value) => { store.set(key, structuredClone(value)); } };
                const run = (queues.get(id) || Promise.resolve()).then(() => new Channel({ storage }).fetch(new Request(url, init)));
                queues.set(id, run.catch(() => {}));
                return run;
            }
        })
    };
}

let ChannelClass, StorageClass;
const channelsFor = kv => kv.channels || (kv.channels = fakeChannels(ChannelClass));
const storageFor = kv => kv.storageGate || (kv.storageGate = fakeChannels(StorageClass));
const env = kv => ({ RECAPS: kv, CHANNELS: channelsFor(kv), STORAGE: storageFor(kv), DEV_FAKE_TWITCH: '1' });
const liveEnv = kv => ({ RECAPS: kv, CHANNELS: channelsFor(kv), STORAGE: storageFor(kv) });
test.before(async () => { ({ Channel: ChannelClass, Storage: StorageClass } = await import(src('channel.mjs'))); });

// Twitch as the service sees it: validate says who and which app, Helix says
// when the account was made.
const QUEUEIFY_APP = '0o55rqq21tii8am27wymksvpn1nh9k';
const fakeTwitch = ({ clientId = QUEUEIFY_APP, createdAt = '2015-01-01T00:00:00Z', broadcasterType = 'affiliate' } = {}) => async url => String(url).includes('/helix/users')
    ? new Response(JSON.stringify({ data: [{ id: '1', created_at: createdAt, broadcaster_type: broadcasterType }] }))
    : new Response(JSON.stringify({ user_id: '1', login: 'streamer', client_id: clientId }));

/** A viewer's own link, signed with the key the upload returned. */
const sigFor = (key, login, token) => require('crypto').createHmac('sha256', Buffer.from(key, 'base64url')).update(`queueify-recap-v1:${token}:${login}`).digest('base64url').slice(0, 22);
const openRecap = (token, key, login, sig = sigFor(key, login, token)) =>
    new Request('https://x.workers.dev/api/recap', { headers: { 'X-Recap-Link': `${token}/${login}/${sig}` } });

/** Moves every channel's gate record, as if time had passed. */
function shiftGate(kv, change) {
    for (const store of channelsFor(kv).stores.values()) {
        const record = store.get('r');
        if (record) change(record);
    }
}
const bundle = (period, viewers) => [JSON.stringify({ period, channel: 'whoever' }), ...Object.entries(viewers).map(([login, v]) => `${login}\t${JSON.stringify(v)}`)].join('\n');
const post = (body, token = 'dev:streamer') => new Request('https://x.workers.dev/api/upload', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body });
const get = p => new Request(`https://x.workers.dev${p}`);

test('an upload gives a link per viewer, and a viewer gets only their own recap', async () => {
    const { default: worker } = await load();
    const kv = fakeKv();
    const response = await worker.fetch(post(bundle('2025', { ada: { recap: { name: 'ada', songs: 3 } }, ben: { recap: { name: 'ben', songs: 9 } } })), env(kv));
    assert.strictEqual(response.status, 200);
    const { token, key, expiresAt, channel } = await response.json();
    assert.strictEqual(channel, 'streamer', 'the channel is the one Twitch vouched for, not what the upload says');
    assert.ok(expiresAt - Date.now() > 13.9 * 86400000 && expiresAt - Date.now() <= 14 * 86400000);
    assert.strictEqual(kv.store.get(`b:${token}`).options.expiration, Math.floor(expiresAt / 1000), 'KV deletes it on its own');

    const ben = await (await worker.fetch(openRecap(token, key, 'ben'), env(kv))).json();
    assert.deepStrictEqual(ben.viewer, { recap: { name: 'ben', songs: 9 } });
    assert.strictEqual(ben.meta.channel, 'streamer');
    assert.ok(!JSON.stringify(ben).includes('ada'), 'nobody else in it');

    const nobody = await worker.fetch(openRecap(token, key, 'zed'), env(kv));
    assert.strictEqual(nobody.status, 404);
    const guessed = await worker.fetch(openRecap('AAAAAAAAAAAAAAAAAAAAAAAA', key, 'ben'), env(kv));
    assert.strictEqual(guessed.status, 404);
    // Ada's link with Ben's name in it opens nothing.
    const swapped = await worker.fetch(openRecap(token, key, 'ben', sigFor(key, 'ada', token)), env(kv));
    assert.strictEqual(swapped.status, 404);
    assert.ok(!(await swapped.text()).includes('ben'), 'and says nothing about who is in it');
    assert.ok(!JSON.stringify(ben).includes(key), 'the key never goes out with a recap');
});

// As if the channel's last upload was this long ago.
const ago = (kv, ms) => shiftGate(kv, record => { record.at -= ms; if (record.session) record.session.at -= ms; });

test('uploading the same year again keeps the links and the end date, but not straight away', async () => {
    const { default: worker } = await load();
    const kv = fakeKv();
    const first = await (await worker.fetch(post(bundle('2025', { ada: { recap: 1 } })), env(kv))).json();
    const soon = await worker.fetch(post(bundle('2025', { ada: { recap: 2 } })), env(kv));
    assert.strictEqual(soon.status, 429, 'one upload an hour per channel');
    assert.ok((await soon.json()).retryAt > Date.now());
    ago(kv, 61 * 60 * 1000);
    const second = await (await worker.fetch(post(bundle('2025', { ada: { recap: 2 } })), env(kv))).json();
    assert.strictEqual(second.token, first.token);
    assert.strictEqual(second.expiresAt, first.expiresAt);
    assert.strictEqual(second.key, first.key, 'the same links, so the same key');
    const ada = await (await worker.fetch(openRecap(first.token, first.key, 'ada'), env(kv))).json();
    assert.strictEqual(ada.viewer.recap, 2);
});

test('refuses a login Twitch does not accept, a year not over, and names that are not Twitch names', async () => {
    const { default: worker } = await load();
    const kv = fakeKv();
    const noToken = new Request('https://x.workers.dev/api/upload', { method: 'POST', body: bundle('2025', {}) });
    assert.strictEqual((await worker.fetch(noToken, env(kv))).status, 401);
    const future = String(new Date().getUTCFullYear());
    const live = liveEnv(kv);
    const realTwitch = fakeTwitch();
    const saved = globalThis.fetch;
    globalThis.fetch = realTwitch;
    try {
        assert.strictEqual((await worker.fetch(post(bundle(future, { ada: {} }), 'real-token'), live)).status, 400, 'this year is not over');
    } finally {
        globalThis.fetch = saved;
    }
    assert.strictEqual((await worker.fetch(post(bundle('2025', { 'a<b>': {} })), env(kv))).status, 400);
    assert.strictEqual(kv.store.size, 0);
});

test('without the dev switch, a dev token is just a token Twitch is asked about', async t => {
    const { default: worker } = await load();
    const asked = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        asked.push([String(url), options.headers.Authorization]);
        return new Response('{"status":401}', { status: 401 });
    });
    const response = await worker.fetch(post(bundle('2025', { ada: {} })), liveEnv(fakeKv()));
    assert.strictEqual(response.status, 401);
    assert.deepStrictEqual(asked, [['https://id.twitch.tv/oauth2/validate', 'OAuth dev:streamer']]);
});

test('when Cloudflare\'s free limit is reached it says so, with when it resets', async () => {
    const { default: worker, nextReset } = await load();
    const full = await worker.fetch(post(bundle('2025', { ada: {} })), env(fakeKv({ failWrites: true })));
    assert.strictEqual(full.status, 503);
    const body = await full.json();
    assert.strictEqual(body.error, 'limit');
    assert.strictEqual(body.what, 'uploads');
    assert.strictEqual(body.resetAt, nextReset());
    assert.strictEqual(new Date(body.resetAt).getUTCHours(), 0);

    const reads = await worker.fetch(openRecap('AAAAAAAAAAAAAAAAAAAAAAAA', 'a'.repeat(43), 'ada'), env(fakeKv({ failReads: true })));
    assert.strictEqual(reads.status, 503);
    assert.strictEqual((await reads.json()).what, 'reads');
});

test('the streamer can take the links down early, and putting them back keeps the same 14 days', async () => {
    const { default: worker } = await load();
    const kv = fakeKv();
    const first = await (await worker.fetch(post(bundle('2025', { ada: {} })), env(kv))).json();
    const del = new Request('https://x.workers.dev/api/upload/2025', { method: 'DELETE', headers: { Authorization: 'Bearer dev:streamer' } });
    assert.strictEqual((await worker.fetch(del, env(kv))).status, 200);
    assert.strictEqual((await worker.fetch(openRecap(first.token, first.key, 'ada'), env(kv))).status, 404);
    assert.deepStrictEqual([...kv.store.keys()].filter(key => key.startsWith('b:')), [], 'every recap is gone');
    ago(kv, 61 * 60 * 1000);
    const again = await (await worker.fetch(post(bundle('2025', { ada: {} })), env(kv))).json();
    assert.strictEqual(again.expiresAt, first.expiresAt, 'no fresh 14 days');
});

test('once a channel\'s 14 days are over, that year can\'t go up again', async () => {
    const { default: worker } = await load();
    const kv = fakeKv();
    await worker.fetch(post(bundle('2025', { ada: {} })), env(kv));
    shiftGate(kv, record => { record.expiresAt = Date.now() - 1; record.at -= 86400000; record.session.at -= 86400000; });
    assert.strictEqual((await worker.fetch(post(bundle('2025', { ada: {} })), env(kv))).status, 410);
});

test('only last year, and no more than 10 parts', async () => {
    const { default: worker } = await load();
    const kv = fakeKv();
    const lastYear = String(new Date().getUTCFullYear() - 1);
    const twoAgo = String(new Date().getUTCFullYear() - 2);
    const saved = globalThis.fetch;
    globalThis.fetch = fakeTwitch();
    try {
        assert.strictEqual((await worker.fetch(post(bundle(twoAgo, { ada: {} }), 'real'), liveEnv(kv))).status, 400, 'an older year');
        assert.strictEqual((await worker.fetch(post(bundle(lastYear, { ada: {} }), 'real'), liveEnv(kv))).status, 200, 'last year');
    } finally {
        globalThis.fetch = saved;
    }
    const firsts = Array.from({ length: 11 }, (_, i) => `v${i}`);
    const head = JSON.stringify({ period: '2025', part: 0, parts: 11, firsts });
    assert.strictEqual((await worker.fetch(post(`${head}\nv0\t{}`), env(fakeKv()))).status, 400);
});

test('a big channel in parts: each viewer is found in their part, and taking it down clears every part', async () => {
    const { default: worker } = await load();
    const kv = fakeKv();
    const logins = ['ada', 'bob', 'cy', 'dee', 'eve', 'fay'];
    const parts = [logins.slice(0, 2), logins.slice(2, 4), logins.slice(4)];
    const firsts = parts.map(part => part[0]);
    const send = (part, i) => worker.fetch(post([JSON.stringify({ period: '2025', part: i, parts: parts.length, firsts }), ...part.map(login => `${login}\t${JSON.stringify({ recap: { name: login } })}`)].join('\n')), env(kv));

    // A later part can't come first: it has no links to join yet.
    assert.strictEqual((await send(parts[1], 1)).status, 409);
    const first = await (await send(parts[0], 0)).json();
    for (let i = 1; i < parts.length; i += 1) assert.strictEqual((await send(parts[i], i)).status, 200);
    assert.strictEqual((await send(parts[2], 2)).status, 409, 'a part already written is not written again');

    for (const login of logins) {
        const body = await (await worker.fetch(openRecap(first.token, first.key, login), env(kv))).json();
        assert.strictEqual(body.viewer.recap.name, login);
        assert.ok(!('firsts' in body.meta), 'the index of other viewers stays on the server');
    }
    assert.strictEqual((await worker.fetch(openRecap(first.token, first.key, 'bea'), env(kv))).status, 404);
    assert.strictEqual((await worker.fetch(openRecap(first.token, first.key, 'zed'), env(kv))).status, 404);

    const del = new Request('https://x.workers.dev/api/upload/2025', { method: 'DELETE', headers: { Authorization: 'Bearer dev:streamer' } });
    assert.strictEqual((await worker.fetch(del, env(kv))).status, 200);
    assert.deepStrictEqual([...kv.store.keys()].filter(key => key.startsWith('b:')), [], 'no part left behind');
});

test('a burst of the same upload at once is written once, and the hour still holds', async () => {
    const { default: worker } = await load();
    const kv = fakeKv();
    let writes = 0;
    const put = kv.put;
    kv.put = async (...args) => { writes += 1; return put(...args); };
    const answers = await Promise.all(Array.from({ length: 20 }, () => worker.fetch(post(bundle('2025', { ada: {} })), env(kv))));
    const statuses = answers.map(answer => answer.status);
    assert.strictEqual(statuses.filter(status => status === 200).length, 1, 'exactly one gets through');
    assert.ok(statuses.every(status => status === 200 || status === 429));
    assert.strictEqual(writes, 2, 'one recap value and one channel record, not 40');
});

test('a part that failed can be sent again, and a burst of one part is written once', async () => {
    const { default: worker } = await load();
    const kv = fakeKv();
    const firsts = ['ada', 'cy', 'eve'];
    const send = i => worker.fetch(post([JSON.stringify({ period: '2025', part: i, parts: 3, firsts }), `${firsts[i]}\t{}`].join('\n')), env(kv));
    assert.strictEqual((await send(0)).status, 200);
    // Part 1's write fails: it's released, so trying again is allowed.
    const put = kv.put;
    kv.put = async () => { throw new Error('KV PUT failed: 500'); };
    assert.strictEqual((await send(1)).status, 503);
    kv.put = put;
    const burst = await Promise.all(Array.from({ length: 10 }, () => send(1)));
    assert.strictEqual(burst.filter(answer => answer.status === 200).length, 1);
    assert.strictEqual((await send(2)).status, 200);
    // An hour on, the upload in progress is over: later parts start over.
    ago(kv, 61 * 60 * 1000);
    const late = await send(2);
    assert.strictEqual(late.status, 409);
    assert.strictEqual((await late.json()).error, 'start-over');
});

test('a failed first part doesn\'t use up the hour', async () => {
    const { default: worker } = await load();
    const kv = fakeKv();
    const put = kv.put;
    kv.put = async () => { throw new Error('KV PUT failed: 429'); };
    assert.strictEqual((await worker.fetch(post(bundle('2025', { ada: {} })), env(kv))).status, 503);
    kv.put = put;
    assert.strictEqual((await worker.fetch(post(bundle('2025', { ada: {} })), env(kv))).status, 200);
});

test('taking the links down again and again deletes once', async () => {
    const { default: worker } = await load();
    const kv = fakeKv();
    await worker.fetch(post(bundle('2025', { ada: {} })), env(kv));
    let deletes = 0;
    const del = kv.delete;
    kv.delete = async key => { deletes += 1; return del(key); };
    const take = () => worker.fetch(new Request('https://x.workers.dev/api/upload/2025', { method: 'DELETE', headers: { Authorization: 'Bearer dev:streamer' } }), env(kv));
    const answers = await Promise.all(Array.from({ length: 10 }, take));
    assert.ok(answers.every(answer => answer.status === 200));
    assert.strictEqual(deletes, 1);
});

test('a recap that is not one JSON object is refused, so it can\'t rewrite the reply', async () => {
    const { default: worker } = await load();
    const kv = fakeKv();
    const head = JSON.stringify({ period: '2025', part: 0, parts: 1 });
    for (const recap of ['{"a":1}},"x":{"b":2', '"<img src=x onerror=alert(1)>"', '[1,2]', 'not json',
        '{"recap":{"name":"<b>hi</b>"}}', '{"recap":{"top":[{"name":"x\\" onmouseover=\\"y"}]}}', '{"<i>":1}', '{"a":"`"}']) {
        const res = await worker.fetch(post(`${head}\nada\t${recap}\n`), env(kv));
        assert.strictEqual(res.status, 400, recap);
    }
    assert.strictEqual(kv.store.size, 0);
});

test('Queueify swaps HTML characters for lookalikes before uploading, and the service takes the result', async () => {
    const recapLinks = require('../services/recapLinks');
    const cleaned = recapLinks.plainText({ recap: { name: 'Love <3 "Live"', list: ['a>b', 5], 'k<': '`x`' } });
    assert.doesNotMatch(JSON.stringify(cleaned).replace(/\\"/g, '').replace(/^"|"$/g, ''), /[<>`]/);
    assert.strictEqual(cleaned.recap.name, 'Love \u20393 \u201DLive\u201D');
    const { default: worker } = await load();
    const kv = fakeKv();
    const head = JSON.stringify({ period: '2025', part: 0, parts: 1 });
    const res = await worker.fetch(post(`${head}\nada\t${JSON.stringify(cleaned)}\n`), env(kv));
    assert.strictEqual(res.status, 200);
});

test('a line that only looks like one recap is never passed on: it is parsed and written out fresh', async () => {
    const { default: worker } = await load();
    const kv = fakeKv();
    const head = JSON.stringify({ period: '2025', part: 0, parts: 1 });
    // Starts and ends with a brace, so the upload scan lets it in...
    const up = await (await worker.fetch(post(`${head}\nada\t{"recap":1},"meta":{"channel":"someone_else"}\nbo\t{"recap":{"a":"x","a":"y"}}`), env(kv))).json();
    // ...but opening it parses it: not one object, so nothing.
    assert.strictEqual((await worker.fetch(openRecap(up.token, up.key, 'ada'), env(kv))).status, 404);
    // A repeated key comes out once, as JSON.parse read it.
    const bo = await (await worker.fetch(openRecap(up.token, up.key, 'bo'), env(kv))).json();
    assert.deepStrictEqual(bo.viewer, { recap: { a: 'y' } });
});

test('only Queueify\'s own Twitch app, and a brand-new account is fine', async () => {
    const { default: worker } = await load();
    const lastYear = String(new Date().getUTCFullYear() - 1);
    const saved = globalThis.fetch;
    try {
        globalThis.fetch = fakeTwitch({ clientId: 'some-other-app' });
        const other = await worker.fetch(post(bundle(lastYear, { ada: {} }), 'real'), liveEnv(fakeKv()));
        assert.strictEqual(other.status, 403);
        assert.strictEqual((await other.json()).error, 'not-queueify');
        globalThis.fetch = fakeTwitch({ createdAt: new Date(Date.now() - 5 * 86400000).toISOString() });
        const young = await worker.fetch(post(bundle(lastYear, { ada: {} }), 'real'), liveEnv(fakeKv()));
        assert.strictEqual(young.status, 200);
        globalThis.fetch = fakeTwitch({ clientId: 'own-app' });
        const own = await worker.fetch(post(bundle(lastYear, { ada: {} }), 'real'), { ...liveEnv(fakeKv()), ALLOWED_CLIENT_IDS: 'own-app' });
        assert.strictEqual(own.status, 200, 'an app the service was told about');
    } finally {
        globalThis.fetch = saved;
    }
});

test('putting links back up after a takedown gives new links, so a leaked one stays dead', async () => {
    const { default: worker } = await load();
    const kv = fakeKv();
    const first = await (await worker.fetch(post(bundle('2025', { ada: { recap: 1 } })), env(kv))).json();
    const del = new Request('https://x.workers.dev/api/upload/2025', { method: 'DELETE', headers: { Authorization: 'Bearer dev:streamer' } });
    await worker.fetch(del, env(kv));
    ago(kv, 61 * 60 * 1000);
    const again = await (await worker.fetch(post(bundle('2025', { ada: { recap: 2 } })), env(kv))).json();
    assert.notStrictEqual(again.token, first.token);
    assert.notStrictEqual(again.key, first.key);
    assert.strictEqual(again.expiresAt, first.expiresAt, 'the 14 days still don\'t restart');
    assert.strictEqual((await worker.fetch(openRecap(first.token, first.key, 'ada'), env(kv))).status, 404);
    assert.strictEqual((await (await worker.fetch(openRecap(again.token, again.key, 'ada'), env(kv))).json()).viewer.recap, 2);
});

test('every channel together stays under the storage cap', async () => {
    const { Storage } = await import(src('channel.mjs'));
    const store = new Map();
    const gate = new Storage({ storage: { get: async k => structuredClone(store.get(k)), put: async (k, v) => { store.set(k, structuredClone(v)); } } });
    const ask = async body => (await gate.fetch(new Request('https://s/', { method: 'POST', body: JSON.stringify({ cap: 100, expiresAt: Date.now() + 1e6, ...body }) }))).json();
    assert.ok((await ask({ action: 'reserve', id: 'a:2025:0', bytes: 60 })).allow);
    assert.ok(!(await ask({ action: 'reserve', id: 'b:2025:0', bytes: 60 })).allow, 'would go over');
    assert.ok((await ask({ action: 'reserve', id: 'a:2025:0', bytes: 90 })).allow, 'a re-upload replaces its own count');
    await ask({ action: 'free', prefix: 'a:2025:' });
    assert.ok((await ask({ action: 'reserve', id: 'b:2025:0', bytes: 60 })).allow, 'a takedown frees it');
    await ask({ action: 'reserve', id: 'c:2025:0', bytes: 40, expiresAt: Date.now() - 1 });
    assert.ok((await ask({ action: 'reserve', id: 'd:2025:0', bytes: 40 })).allow, 'expired parts don\'t count');
});

test('a body bigger than allowed is cut off while it arrives, whatever Content-Length says', async () => {
    const { default: worker } = await load();
    const big = new ReadableStream({ start(c) { for (let i = 0; i < 30; i += 1) c.enqueue(new Uint8Array(100 * 1024)); c.close(); } });
    const request = new Request('https://x.workers.dev/api/upload', { method: 'POST', headers: { Authorization: 'Bearer dev:streamer' }, body: big, duplex: 'half' });
    assert.strictEqual((await worker.fetch(request, env(fakeKv()))).status, 413);
});

test('channels that are not affiliates get 2 parts, and share a smaller pool of storage', async t => {
    const { default: worker } = await load();
    const realFetch = global.fetch;
    t.after(() => { global.fetch = realFetch; });
    const header = { period: '2025', part: 0, parts: 3, firsts: ['ada', 'ben', 'cy'] };
    const body = [JSON.stringify(header), `ada\t${JSON.stringify({ recap: { name: 'ada' } })}`].join('\n');
    global.fetch = fakeTwitch({ broadcasterType: '' });
    const open = await worker.fetch(post(body, 'real-token'), liveEnv(fakeKv()));
    assert.strictEqual(open.status, 413);
    assert.deepStrictEqual(await open.json(), { error: 'too-many-parts', most: 2 });
    global.fetch = fakeTwitch({ broadcasterType: 'affiliate' });
    assert.strictEqual((await worker.fetch(post(body, 'real-token'), liveEnv(fakeKv()))).status, 200);

    // The pool: the open pool fills while affiliates still have room.
    const kv = fakeKv();
    const gate = req => storageFor(kv).get(storageFor(kv).idFromName('all')).fetch(new Request('https://storage/', { method: 'POST', body: JSON.stringify(req) })).then(r => r.json());
    const later = Date.now() + 86400000;
    assert.strictEqual((await gate({ action: 'reserve', id: 'a:2025:0', bytes: 80, expiresAt: later, cap: 1000, pool: 'open', poolCap: 100 })).allow, true);
    assert.strictEqual((await gate({ action: 'reserve', id: 'b:2025:0', bytes: 30, expiresAt: later, cap: 1000, pool: 'open', poolCap: 100 })).allow, false);
    assert.strictEqual((await gate({ action: 'reserve', id: 'c:2025:0', bytes: 500, expiresAt: later, cap: 1000, pool: 'affiliate', poolCap: 1000 })).allow, true);
});

test('a failed re-upload puts the old part back in the count instead of freeing it', async () => {
    const kv = fakeKv();
    const gate = req => storageFor(kv).get(storageFor(kv).idFromName('all')).fetch(new Request('https://storage/', { method: 'POST', body: JSON.stringify(req) })).then(r => r.json());
    const later = Date.now() + 86400000;
    await gate({ action: 'reserve', id: 'a:2025:0', bytes: 400, expiresAt: later, cap: 1000 });
    const again = await gate({ action: 'reserve', id: 'a:2025:0', bytes: 900, expiresAt: later, cap: 1000 });
    assert.strictEqual(again.previous.bytes, 400);
    await gate({ action: 'restore', id: 'a:2025:0', previous: again.previous });
    // 400 still counted: 700 more fits, 601 doesn't.
    assert.strictEqual((await gate({ action: 'reserve', id: 'b:2025:0', bytes: 601, expiresAt: later, cap: 1000 })).allow, false);
    assert.strictEqual((await gate({ action: 'reserve', id: 'b:2025:0', bytes: 600, expiresAt: later, cap: 1000 })).allow, true);
});

test('one viewer over 64 KB, or broken UTF-8, is refused', async () => {
    const { default: worker } = await load();
    const huge = await worker.fetch(post(bundle('2025', { ada: { recap: { name: 'x'.repeat(70 * 1024) } } })), env(fakeKv()));
    assert.strictEqual(huge.status, 400);
    const broken = Buffer.concat([Buffer.from(bundle('2025', { ada: { recap: { name: 'ok' } } }).slice(0, -3)), Buffer.from([0xff, 0xfe]), Buffer.from('"}}')]);
    assert.strictEqual((await worker.fetch(post(broken), env(fakeKv()))).status, 400);
});

test('a blocked channel cannot upload, and its links stop opening', async t => {
    const { default: worker } = await load();
    const realFetch = global.fetch;
    t.after(() => { global.fetch = realFetch; });
    global.fetch = fakeTwitch();
    const refused = await worker.fetch(post(bundle('2025', { ada: { recap: {} } }), 'real-token'), { ...liveEnv(fakeKv()), BLOCKED_CHANNELS: '9, 1' });
    assert.strictEqual(refused.status, 403);
    assert.deepStrictEqual(await refused.json(), { error: 'blocked' });

    const kv = fakeKv();
    const { token, key } = await (await worker.fetch(post(bundle('2025', { ada: { recap: { name: 'ada' } } })), env(kv))).json();
    assert.strictEqual((await worker.fetch(openRecap(token, key, 'ada'), env(kv))).status, 200);
    assert.strictEqual((await worker.fetch(openRecap(token, key, 'ada'), { ...env(kv), BLOCKED_CHANNELS: 'dev-streamer' })).status, 404);
});

test('a signature only works for its own bundle and version', async () => {
    const { default: worker } = await load();
    const kv = fakeKv();
    const { token, key } = await (await worker.fetch(post(bundle('2025', { ada: { recap: { name: 'ada' } } })), env(kv))).json();
    const bare = require('crypto').createHmac('sha256', Buffer.from(key, 'base64url')).update('ada').digest('base64url').slice(0, 22);
    assert.strictEqual((await worker.fetch(openRecap(token, key, 'ada', bare), env(kv))).status, 404, 'login alone, without the bundle and version');
    assert.strictEqual((await worker.fetch(openRecap(token, key, 'ada', sigFor(key, 'ada', 'A'.repeat(24))), env(kv))).status, 404, 'another bundle\'s signature');
    assert.strictEqual((await worker.fetch(openRecap(token, key, 'ada'), env(kv))).status, 200);
});

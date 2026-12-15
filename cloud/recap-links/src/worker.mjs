/**
 * Queueify recap links: each viewer's yearly recap at a link of its own, for
 * 14 days, so they can open it on their phone.
 *
 * One upload per channel per year, sent by that channel's Queueify on its
 * own. The recap page itself is a static file (public/r/index.html, copied
 * from setup/public/recap.html by build.js) - Cloudflare serves those free and
 * without limit, so even on a day the free plan's limits are reached the page
 * still opens and can say so.
 *
 * Storage: one KV value per channel and year, holding every viewer's recap as
 * one line each, so a viewer's page reads one value and never parses the
 * rest (the free plan allows 10 ms of CPU a request).
 *
 * A big channel comes in parts, sorted by login, each small enough to handle
 * inside that time. Each part is its own value, and the first value becomes
 * an index of where each part starts, so a viewer's page reads two values.
 */

import { DAYS, nextReset } from './limits.mjs';
export { Channel, Storage } from './channel.mjs';
// Queueify sends parts of up to 2 MB (about 150 viewers); a little over that
// for the header. Checking a part has to fit the free plan's 10 ms of CPU.
const MAX_PART = 2.5 * 1024 * 1024;
// About 1,500 viewers, 25 MB, for affiliates and partners. Anyone else gets 2
// parts (about 300 viewers): a throwaway account can't be an affiliate.
const MAX_PARTS = 10;
const MAX_PARTS_OPEN = 2;
// Every channel together stays under the free plan's 1 GB of KV storage, and
// channels that aren't affiliates share a third of it, so a crowd of
// throwaway accounts can fill at most that and never lock affiliates out.
const STORAGE_CAP = 900 * 1024 * 1024;
const OPEN_POOL_CAP = 300 * 1024 * 1024;
// One viewer's recap is about 13 KB, 20 KB at most. A bigger line would only
// be there to make opening it cost more CPU than the free plan allows.
const MAX_LINE = 64 * 1024;
// Signed into every link, so a key can only ever vouch for its own bundle.
const SIG_VERSION = 'queueify-recap-v1';
// Queueify's own Twitch app. A token another app got from the same streamer
// isn't accepted - only Queueify uploads recaps. ALLOWED_CLIENT_IDS (comma
// separated) adds more, for someone running Queueify with their own app.
const QUEUEIFY_CLIENT_ID = '0o55rqq21tii8am27wymksvpn1nh9k';
// The channel's record of its 14 days outlives them, so turning the links off
// and on again can't start a new 14 days.
const REMEMBER_SECONDS = 400 * 24 * 60 * 60;

/**
 * The channel's gate (src/channel.mjs): one per channel and year, deciding
 * one request at a time. One upload an hour, each part written once, and the
 * 14 days never restarted - even for requests sent all at once.
 */
function gateFor(env, channelId, period) {
    const stub = env.CHANNELS.get(env.CHANNELS.idFromName(`${channelId}:${period}`));
    return async body => (await stub.fetch('https://channel/', { method: 'POST', body: JSON.stringify(body) })).json();
}
const LOGIN = /^[a-z0-9_]{1,25}$/;
const TOKEN = /^[A-Za-z0-9_-]{16,64}$/;
const SIG = /^[A-Za-z0-9_-]{22}$/;

/** Every channel's stored bytes, in one place (src/channel.mjs, Storage). */
function storageGate(env) {
    const stub = env.STORAGE.get(env.STORAGE.idFromName('all'));
    return async body => (await stub.fetch('https://storage/', { method: 'POST', body: JSON.stringify(body) })).json();
}

const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = text => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), ch => ch.charCodeAt(0));

/**
 * A viewer's own part of the link. The bundle's id alone opens nothing: each
 * viewer's link carries HMAC(key, login), and the key never leaves the server
 * and the streamer's Queueify. So changing the name in a link opens nobody
 * else's recap.
 */
async function signatureFor(key, token, login) {
    const hmacKey = await crypto.subtle.importKey('raw', fromB64url(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return b64url(await crypto.subtle.sign('HMAC', hmacKey, new TextEncoder().encode(`${SIG_VERSION}:${token}:${login}`))).slice(0, 22);
}

/** The same in constant time, so the answer's timing gives no letters away. */
function sameText(a, b) {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
}

const MARKUP = /[<>"`]/;
/** No character HTML is made of, anywhere: keys, strings, at any depth. */
function plain(value, depth = 0) {
    if (depth > 12) return false;
    if (typeof value === 'string') return !MARKUP.test(value);
    if (typeof value === 'number' || typeof value === 'boolean' || value === null) return true;
    if (Array.isArray(value)) return value.every(inner => plain(inner, depth + 1));
    if (typeof value === 'object') return Object.entries(value).every(([key, inner]) => !MARKUP.test(key) && plain(inner, depth + 1));
    return false;
}

/** The body, stopping as soon as it's too big, whatever Content-Length said. */
async function readLimited(request, limit) {
    if (!request.body) return '';
    const reader = request.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) {
            await reader.cancel();
            return null;
        }
        chunks.push(value);
    }
    const all = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) { all.set(chunk, at); at += chunk.byteLength; }
    // Strict: broken UTF-8 is refused, not quietly turned into something else.
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(all);
    } catch {
        return '';
    }
}

const json = (body, status = 200) => new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' }
});

const limitReached = what => json({ error: 'limit', what, resetAt: nextReset() }, 503);

function randomToken(size = 18) {
    return b64url(crypto.getRandomValues(new Uint8Array(size)));
}

/**
 * Who is uploading, by asking Twitch about the token they sent. The token is
 * used for that one question and kept nowhere.
 */
async function channelOf(request, env) {
    const auth = request.headers.get('Authorization') || '';
    const token = auth.replace(/^Bearer\s+/i, '').trim();
    if (!token) return null;
    // Local testing only: `.dev.vars` is never deployed.
    if (env.DEV_FAKE_TWITCH === '1' && token.startsWith('dev:')) return { id: `dev-${token.slice(4)}`, login: token.slice(4), dev: true };
    const response = await fetch('https://id.twitch.tv/oauth2/validate', { headers: { Authorization: `OAuth ${token}` } });
    if (!response.ok) return null;
    const data = await response.json();
    if (!data.user_id || !data.login) return null;
    const allowed = [QUEUEIFY_CLIENT_ID, ...String(env.ALLOWED_CLIENT_IDS || '').split(',').map(id => id.trim()).filter(Boolean)];
    if (!allowed.includes(data.client_id)) return { refused: 'not-queueify' };
    if (blocked(env, data.user_id)) return { refused: 'blocked' };
    return { id: data.user_id, login: data.login, token, clientId: data.client_id };
}

/** Channels the operator has turned away (BLOCKED_CHANNELS: Twitch user ids, comma-separated). */
function blocked(env, channelId) {
    return Boolean(channelId) && String(env.BLOCKED_CHANNELS || '').split(',').map(id => id.trim()).includes(String(channelId));
}

/** Whether the channel is an affiliate or partner, from Twitch itself. */
async function accountOf(channel) {
    if (channel.dev) return { affiliate: channel.login !== 'open' };
    const response = await fetch(`https://api.twitch.tv/helix/users?id=${encodeURIComponent(channel.id)}`, {
        headers: { Authorization: `Bearer ${channel.token}`, 'Client-Id': channel.clientId }
    });
    if (!response.ok) return null;
    const user = (await response.json()).data?.[0];
    if (!user) return null;
    return { affiliate: user.broadcaster_type === 'affiliate' || user.broadcaster_type === 'partner' };
}

async function upload(request, env) {
    const channel = await channelOf(request, env);
    if (!channel) return json({ error: 'Twitch did not accept that login.' }, 401);
    if (channel.refused) return json({ error: channel.refused }, 403);
    const size = Number(request.headers.get('Content-Length') || 0);
    if (size > MAX_PART) return json({ error: 'Too big for one part.' }, 413);
    const body = await readLimited(request, MAX_PART);
    if (body === null) return json({ error: 'Too big for one part.' }, 413);
    const account = await accountOf(channel);
    if (!account) return json({ error: 'Twitch did not accept that login.' }, 401);

    // First line: what it is. Then one line per viewer: login, a tab, their recap.
    const newline = body.indexOf('\n');
    let head;
    try {
        head = JSON.parse(body.slice(0, newline));
    } catch {
        return json({ error: 'Not a recap upload.' }, 400);
    }
    const period = String(head.period || '');
    // Only last year: once it's over, and only until the next one is. Local
    // testing (`.dev.vars`) takes any year, so a made-up one can be tried out.
    const lastYear = String(new Date().getUTCFullYear() - 1);
    if (!/^\d{4}$/.test(period) || (period !== lastYear && env.DEV_FAKE_TWITCH !== '1')) return json({ error: 'Only last year can be shared.' }, 400);
    const part = Number(head.part ?? 0);
    const parts = Number(head.parts ?? 1);
    const firsts = parts > 1 ? head.firsts : null;
    if (!Number.isInteger(parts) || parts < 1 || parts > MAX_PARTS || !Number.isInteger(part) || part < 0 || part >= parts) return json({ error: 'Not a recap upload.' }, 400);
    if (!account.affiliate && parts > MAX_PARTS_OPEN) return json({ error: 'too-many-parts', most: MAX_PARTS_OPEN }, 413);
    if (firsts && (!Array.isArray(firsts) || firsts.length !== parts || !firsts.every(login => LOGIN.test(login)))) return json({ error: 'Not a recap upload.' }, 400);
    // Parsing every recap here would take more CPU than the free plan gives a
    // request, so this is a scan: no character HTML is made of, and no
    // backslash, so no escape in the JSON can hide one either. Queueify swaps
    // them all for lookalikes before uploading. Each recap is parsed and
    // checked properly when it's opened, one at a time (see viewer()).
    const lines = body.slice(newline + 1);
    if (/[<>`\\]/.test(lines)) return json({ error: 'A viewer\'s recap is not valid.' }, 400);
    for (const line of lines.split('\n')) {
        if (!line) continue;
        const tab = line.indexOf('\t');
        if (!LOGIN.test(line.slice(0, tab))) return json({ error: 'A viewer name is not a Twitch name.' }, 400);
        if (line[tab + 1] !== '{' || line[line.length - 1] !== '}' || line.length > MAX_LINE) return json({ error: 'A viewer\'s recap is not valid.' }, 400);
    }

    const key = `c:${channel.id}:${period}`;
    let known = null;
    try {
        known = await env.RECAPS.get(key, 'json');
    } catch {
        return limitReached('reads');
    }
    const gate = gateFor(env, channel.id, period);
    const verdict = await gate({ action: 'begin', part, parts });
    if (!verdict.allow) {
        if (verdict.why === 'over') return json({ error: 'over' }, 410);
        if (verdict.why === 'too-soon') return json({ error: 'too-soon', retryAt: verdict.retryAt }, 429);
        if (verdict.why === 'duplicate') return json({ error: 'duplicate' }, 409);
        // A later part with no upload in progress: start again from the first.
        return json({ error: 'start-over' }, 409);
    }
    const release = () => gate({ action: 'end', part, ok: false });
    // Links shared before the gate existed are only in KV.
    if (!verdict.expiresAt && known?.expiresAt && Date.now() >= known.expiresAt) {
        await release();
        return json({ error: 'over' }, 410);
    }
    // The same links for a second upload of the same year, and the same end
    // date: 14 days from the first.
    // Links taken down and put back up get a new id and key, so a link that
    // leaked before the takedown stays dead. The 14 days still don't restart.
    const fresh = part === 0 && verdict.removed;
    const token = (!fresh && (verdict.token || known?.token)) || (part === 0 ? randomToken() : null);
    const linkKey = (!fresh && (verdict.key || known?.key)) || (part === 0 ? randomToken(32) : null);
    if (!token || !linkKey) {
        await release();
        return json({ error: 'start-over' }, 409);
    }
    const expiresAt = verdict.expiresAt || known?.expiresAt || Date.now() + DAYS * 24 * 60 * 60 * 1000;
    const expiration = Math.floor(expiresAt / 1000);
    const storageId = `${channel.id}:${period}:${part}`;
    const room = await storageGate(env)({ action: 'reserve', id: storageId, bytes: body.length, expiresAt, cap: STORAGE_CAP,
        pool: account.affiliate ? 'affiliate' : 'open', poolCap: account.affiliate ? STORAGE_CAP : OPEN_POOL_CAP });
    if (!room.allow) {
        await release();
        return limitReached('storage');
    }
    try {
        // The key is stored with the links, and only ever read back here.
        if (parts === 1) {
            await env.RECAPS.put(`b:${token}`, `${JSON.stringify({ channel: channel.login, channelId: channel.id, period, expiresAt, key: linkKey })}\n${lines}`, { expiration });
        } else {
            await env.RECAPS.put(`b:${token}:${part}`, lines, { expiration });
            if (part === 0) await env.RECAPS.put(`b:${token}`, JSON.stringify({ channel: channel.login, channelId: channel.id, period, expiresAt, parts, firsts, key: linkKey }), { expiration });
        }
        if (part === 0) await env.RECAPS.put(key, JSON.stringify({ token, key: linkKey, expiresAt, parts, at: Date.now() }), { expirationTtl: REMEMBER_SECONDS });
    } catch {
        await release();
        // Whatever was there before is still there: count that again.
        await storageGate(env)({ action: 'restore', id: storageId, previous: room.previous || null });
        return limitReached('uploads');
    }
    await gate({ action: 'end', part, ok: true, token, key: linkKey, expiresAt });
    // How long is left, as well as when: the streamer's clock may be off.
    return json({ token, key: linkKey, expiresAt, expiresIn: expiresAt - Date.now(), channel: channel.login });
}

async function remove(request, env, period) {
    const channel = await channelOf(request, env);
    if (!channel || channel.refused) return json({ error: 'Twitch did not accept that login.' }, 401);
    const key = `c:${channel.id}:${period}`;
    // Already down: deletes nothing, however often it's asked.
    const verdict = await gateFor(env, channel.id, period)({ action: 'remove' });
    if (!verdict.allow) return json({ ok: true });
    try {
        const known = verdict.token ? { token: verdict.token, parts: verdict.parts } : await env.RECAPS.get(key, 'json');
        if (known?.token) {
            await env.RECAPS.delete(`b:${known.token}`);
            for (let part = 0; part < (known.parts || 1) && known.parts > 1; part += 1) await env.RECAPS.delete(`b:${known.token}:${part}`);
        }
        await storageGate(env)({ action: 'free', prefix: `${channel.id}:${period}:` });
        // The record of its 14 days stays, so putting the links back up keeps
        // the same end date.
    } catch {
        return limitReached('deletes');
    }
    return json({ ok: true });
}

/**
 * One viewer's recap. Only their own line is parsed, then checked and
 * written out fresh: nothing stored is ever passed on as raw text.
 */
async function viewer(env, token, login, sig) {
    const notHere = () => json({ error: 'not-here' }, 404);
    if (!TOKEN.test(token) || !LOGIN.test(login) || !SIG.test(sig)) return json({ error: 'gone' }, 404);
    let text;
    try {
        text = await env.RECAPS.get(`b:${token}`);
    } catch {
        return limitReached('reads');
    }
    if (!text) return json({ error: 'gone' }, 404);
    const cut = text.indexOf('\n');
    const meta = JSON.parse(cut < 0 ? text : text.slice(0, cut));
    // Checked before looking for the viewer, so a wrong name and a wrong
    // signature look the same from outside.
    if (!meta.key || !sameText(await signatureFor(meta.key, token, login), sig)) return notHere();
    if (blocked(env, meta.channelId)) return notHere();
    if (meta.parts > 1) {
        // The last part starting at or before this login holds it.
        let part = 0;
        while (part + 1 < meta.parts && meta.firsts[part + 1] <= login) part += 1;
        try {
            text = await env.RECAPS.get(`b:${token}:${part}`);
        } catch {
            return limitReached('reads');
        }
        if (text === null) return json({ error: 'gone' }, 404);
        text = `\n${text}`;
    }
    const start = text.indexOf(`\n${login}\t`);
    if (start < 0) return notHere();
    const from = start + login.length + 2;
    const end = text.indexOf('\n', from);
    let recap;
    try {
        recap = JSON.parse(text.slice(from, end < 0 ? undefined : end));
    } catch {
        return notHere();
    }
    if (!recap || typeof recap !== 'object' || Array.isArray(recap) || !plain(recap)) return notHere();
    return json({ meta: { channel: meta.channel, period: meta.period, expiresAt: meta.expiresAt }, viewer: recap });
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        const parts = url.pathname.split('/').filter(Boolean);
        if (parts[0] === 'api' && parts[1] === 'upload') {
            if (request.method === 'POST') return upload(request, env);
            if (request.method === 'DELETE' && /^\d{4}$/.test(parts[2] || '')) return remove(request, env, parts[2]);
        }
        // The link travels in a header, not the address, so it stays out of
        // request logs: /r/#<token>/<login>/<signature>.
        if (url.pathname === '/api/recap' && request.method === 'GET') {
            const [token = '', login = '', sig = ''] = String(request.headers.get('X-Recap-Link') || '').split('/');
            return viewer(env, token, login.toLowerCase(), sig);
        }
        if (url.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n');
        return new Response('Not found', { status: 404 });
    }
};

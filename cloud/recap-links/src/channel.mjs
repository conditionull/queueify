/**
 * One per channel: decides, one request at a time, whether an upload may go
 * ahead. KV can't do this - it takes up to a minute to agree with itself, so
 * two requests sent together would both see "no upload yet" and both write.
 * A Durable Object handles one request at a time, so a burst of copies gets
 * exactly one through.
 *
 * What it remembers for the channel's year:
 *   at        when the last upload started (one an hour)
 *   token     the links' id, the same for every upload of the year
 *   expiresAt the end of its 14 days, once set (never moved)
 *   session   the upload in progress: how many parts, which arrived, which
 *             are being written right now
 *   removedAt when the links were taken down, if they still are
 *
 * A failed write is released, so it doesn't count against the channel.
 */

export const UPLOAD_EVERY_MS = 60 * 60 * 1000;

export class Channel {
    constructor(state) {
        this.storage = state.storage;
    }

    async fetch(request) {
        const { action, part = 0, parts = 1, now = Date.now(), expiresAt, token, key, ok } = await request.json();
        // While this runs, no other request reaches this object: storage
        // calls hold the next one back until the reply is sent.
        const record = (await this.storage.get('r')) || {};
        const reply = body => Response.json(body);
        const save = () => this.storage.put('r', record);

        if (action === 'begin') {
            if (record.expiresAt && now >= record.expiresAt) return reply({ allow: false, why: 'over' });
            const session = record.session;
            const live = session && now - session.at < UPLOAD_EVERY_MS && session.parts === parts;
            if (part === 0) {
                if (record.at && now - record.at < UPLOAD_EVERY_MS) return reply({ allow: false, why: 'too-soon', retryAt: record.at + UPLOAD_EVERY_MS });
                record.session = { at: now, parts, got: [], writing: [0], before: record.at || 0 };
                record.at = now;
            } else {
                // Later parts only join an upload that started within the hour.
                if (!live || !session.got.includes(0)) return reply({ allow: false, why: 'start-over' });
                if (session.got.includes(part) || session.writing.includes(part)) return reply({ allow: false, why: 'duplicate' });
                session.writing.push(part);
            }
            await save();
            return reply({ allow: true, token: record.token, key: record.key, expiresAt: record.expiresAt, removed: Boolean(record.removedAt) && part === 0 });
        }

        if (action === 'end') {
            const session = record.session;
            if (!session) return reply({ ok: true });
            session.writing = session.writing.filter(n => n !== part);
            if (ok) {
                if (!session.got.includes(part)) session.got.push(part);
                if (part === 0) {
                    if (!record.expiresAt && expiresAt) record.expiresAt = expiresAt;
                    // A new id and key after a takedown; otherwise the first ones stay.
                    if (token && (!record.token || record.removedAt)) record.token = token;
                    if (key && (!record.key || record.removedAt)) record.key = key;
                    record.parts = session.parts;
                    delete record.removedAt;
                }
            } else if (part === 0) {
                // Nothing was written: the attempt doesn't use up the hour.
                record.at = session.before;
                delete record.session;
            }
            await save();
            return reply({ ok: true });
        }

        if (action === 'remove') {
            // Taking them down again before anything went back up deletes nothing.
            if (record.removedAt && (!record.session || record.session.at <= record.removedAt)) return reply({ allow: false });
            record.removedAt = now;
            await save();
            return reply({ allow: true, token: record.token, parts: record.parts });
        }

        return reply({ error: 'unknown action' });
    }
}

/**
 * One for every channel together: how many bytes are stored, so a crowd of
 * accounts can't fill the free plan's storage. Each part is counted until it
 * expires; a re-upload replaces its own count.
 */
export class Storage {
    constructor(state) {
        this.storage = state.storage;
    }

    async fetch(request) {
        const { action, id, prefix, previous, bytes = 0, expiresAt = 0, cap = Infinity, pool = 'affiliate', poolCap = Infinity, now = Date.now() } = await request.json();
        const parts = (await this.storage.get('parts')) || {};
        for (const [name, entry] of Object.entries(parts)) if (entry.expiresAt <= now) delete parts[name];
        let reply = { allow: true };
        if (action === 'reserve') {
            let used = 0, inPool = 0;
            for (const [name, entry] of Object.entries(parts)) {
                if (name === id) continue;
                used += entry.bytes;
                if ((entry.pool || 'affiliate') === pool) inPool += entry.bytes;
            }
            if (used + bytes > cap || inPool + bytes > poolCap) return Response.json({ allow: false, used });
            // What this part replaces, so a failed write can put its count back.
            reply = { allow: true, previous: parts[id] || null };
            parts[id] = { bytes, expiresAt, pool };
        } else if (action === 'restore') {
            if (previous) parts[id] = previous;
            else delete parts[id];
        } else if (action === 'free') {
            for (const name of Object.keys(parts)) if (name === id || (prefix && name.startsWith(prefix))) delete parts[name];
        }
        await this.storage.put('parts', parts);
        return Response.json(reply);
    }
}

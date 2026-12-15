const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const messagesPath = require.resolve('../services/messages');

// config/messages.json as it shipped. Changing it at all makes `git pull` fail
// for every streamer who edited theirs - new wording goes in defaultMessages
// in services/messages.js instead.
const SHIPPED_SHA256 = '4d4e7675f40d0e83b0bd2a69e35ba9694ece804e5b141d4596815f2eb3cd1cda';

/** The committed file, not the working copy - that one may hold somebody's own wording. */
function committedShippedFile() {
    try {
        return execFileSync('git', ['show', 'HEAD:config/messages.json'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
        return null;
    }
}

/** messages.js loaded against a sandbox of its own. */
function freshMessages(files = {}) {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-msgfiles-'));
    const shipped = path.join(sandbox, 'messages.json');
    const local = path.join(sandbox, 'messages.local.json');
    if (files.shipped) fs.writeFileSync(shipped, JSON.stringify(files.shipped));
    if (files.local) fs.writeFileSync(local, JSON.stringify(files.local));

    process.env.QUEUEIFY_SHIPPED_MESSAGES_FILE = shipped;
    process.env.QUEUEIFY_MESSAGES_FILE = local;
    delete require.cache[messagesPath];
    const messages = require(messagesPath);

    return {
        messages,
        local,
        readLocal: () => JSON.parse(fs.readFileSync(local, 'utf8')),
        done() {
            delete process.env.QUEUEIFY_SHIPPED_MESSAGES_FILE;
            delete process.env.QUEUEIFY_MESSAGES_FILE;
            delete require.cache[messagesPath];
            fs.rmSync(sandbox, { recursive: true, force: true });
        }
    };
}

test('config/messages.json has not changed since it shipped, and says what the defaults say', t => {
    const committed = committedShippedFile();
    if (committed === null) return t.skip('not a git checkout');

    assert.strictEqual(crypto.createHash('sha256').update(committed).digest('hex'), SHIPPED_SHA256,
        'config/messages.json changed - put new wording in defaultMessages in services/messages.js');

    // Wording moved out of messages.json is whatever differs from the
    // defaults, so the two must agree for that to be only the streamer's.
    const { messages, done } = freshMessages();
    try {
        assert.deepStrictEqual(messages.changedFromDefaults(JSON.parse(committed)), {});
    } finally {
        done();
    }
});

test('messages.local.json wins over messages.json, which wins over the defaults', () => {
    const { messages, done } = freshMessages({
        shipped: { queue: { closed: 'shipped closed', empty: 'shipped empty' } },
        local: { queue: { closed: 'local closed' } }
    });

    try {
        assert.strictEqual(messages.message('queue.closed'), 'local closed');
        assert.strictEqual(messages.message('queue.empty'), 'shipped empty');
        assert.strictEqual(messages.message('queue.added', { username: 'a', count: 1 }), '@a song added to queue!! DinoDance (1 in queue)');
    } finally {
        done();
    }
});

test('wording changed in messages.json is moved to messages.local.json once', () => {
    const { messages, local, readLocal, done } = freshMessages({
        shipped: {
            queue: {
                added: '@{{username}} added!! dancer ({{count}} in queue)',
                closed: '@{{username}} the queue is currently closed Sadge',
                gone: 'a message Queueify no longer has'
            },
            nonsense: { a: 'b' }
        }
    });

    try {
        assert.strictEqual(messages.moveSavedWording(), 1);
        // Only the reworded one: the unchanged one would pin today's default,
        // and the others are not Queueify's.
        assert.deepStrictEqual(readLocal(), { queue: { added: '@{{username}} added!! dancer ({{count}} in queue)' } });
        assert.strictEqual(messages.message('queue.added', { username: 'a', count: 2 }), '@a added!! dancer (2 in queue)');

        // Once it exists it is the streamer's, and is never written over.
        fs.writeFileSync(local, JSON.stringify({ queue: { closed: 'mine' } }));
        assert.strictEqual(messages.moveSavedWording(), 0);
        assert.deepStrictEqual(readLocal(), { queue: { closed: 'mine' } });
    } finally {
        done();
    }
});

test('nothing is written when messages.json is as it shipped, missing, or broken', () => {
    for (const shipped of [{ queue: { closed: '@{{username}} the queue is currently closed Sadge' } }, undefined]) {
        const { messages, local, done } = freshMessages({ shipped });
        try {
            assert.strictEqual(messages.moveSavedWording(), 0);
            assert.ok(!fs.existsSync(local));
        } finally {
            done();
        }
    }

    const { messages, local, done } = freshMessages();
    const warn = console.warn;
    try {
        console.warn = () => {};
        fs.writeFileSync(process.env.QUEUEIFY_SHIPPED_MESSAGES_FILE, '{ not json');
        assert.strictEqual(messages.moveSavedWording(), 0);
        assert.ok(!fs.existsSync(local));
    } finally {
        console.warn = warn;
        done();
    }
});

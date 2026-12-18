const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

/**
 * The one-click updater against a release server on this computer. Every way
 * a download can go wrong must leave the install exactly as it was: the app
 * untouched, data/ untouched, nothing staged for the launcher to swap in.
 */

process.env.QUEUEIFY_UPDATE_STALL_MS = '1500';

const updater = require('../services/updater');
const CURRENT = require('../package.json').version;
const NEXT = '999.0.0';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-updater-'));

/** A release payload: what release/build.js packs as queueify-app-x.tar.gz. */
function payload(version, { omit = [], extra = {} } = {}) {
    const dir = fs.mkdtempSync(path.join(work, 'payload-'));
    const files = {
        'package.json': JSON.stringify({ name: 'queueify', version }),
        'index.js': 'console.log("hi")',
        'node_modules/express/package.json': '{}',
        'release/launcher.js': '// launcher',
        ...extra
    };

    for (const [name, contents] of Object.entries(files)) {
        if (omit.includes(name)) continue;
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), contents);
    }

    const archive = `${dir}.tar.gz`;
    execFileSync(updater.tarCommand(), ['-czf', archive, '-C', dir, '.']);
    return fs.readFileSync(archive);
}

/** A release server. `mode` decides how it misbehaves. */
function serve(body, { mode = 'ok', feed = {} } = {}) {
    const sha256 = crypto.createHash('sha256').update(body).digest('hex');

    const server = http.createServer((req, res) => {
        if (req.url === '/latest.json') {
            if (mode === 'no-release') return res.writeHead(404).end();
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ version: NEXT, url: 'app.tar.gz', sha256, size: body.length, minNode: 20, changes: [{ version: NEXT, markdown: `## ${NEXT}\n\n### New\n\n- Something` }], ...feed }));
        }

        if (req.url === '/app.tar.gz') {
            res.writeHead(200, { 'content-type': 'application/gzip' });
            if (mode === 'truncate') return res.end(body.subarray(0, body.length >> 1));
            if (mode === 'oversize') return res.end(Buffer.concat([body, Buffer.alloc(4096)]));
            if (mode === 'stall') {
                res.write(body.subarray(0, 10));
                return; // and never another byte
            }
            if (mode === 'drop') {
                res.write(body.subarray(0, 10));
                return req.socket.destroy();
            }
            return res.end(body);
        }

        res.writeHead(404).end();
    });

    return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
        process.env.QUEUEIFY_UPDATE_FEED = `http://127.0.0.1:${server.address().port}/latest.json`;
        resolve(server);
    }));
}

/** A downloaded release, part way through its life. */
function install() {
    const root = fs.mkdtempSync(path.join(work, 'install-'));
    fs.mkdirSync(path.join(root, 'app'));
    fs.writeFileSync(path.join(root, 'app', 'package.json'), JSON.stringify({ version: CURRENT }));
    fs.mkdirSync(path.join(root, 'data', 'themes', 'mine'), { recursive: true });
    fs.writeFileSync(path.join(root, 'data', '.env'), 'TWITCH_BROADCASTER_USERNAME=someone\n');
    fs.writeFileSync(path.join(root, 'data', 'twitch-token.json'), '{"refresh_token":"x"}');
    fs.writeFileSync(path.join(root, 'data', 'themes', 'mine', 'theme.json'), '{}');
    process.env.QUEUEIFY_INSTALL_DIR = root;
    return root;
}

function snapshot(dir) {
    const out = {};
    const walk = current => {
        for (const name of fs.readdirSync(current)) {
            const full = path.join(current, name);
            if (fs.statSync(full).isDirectory()) walk(full);
            else out[path.relative(dir, full)] = fs.readFileSync(full, 'utf8');
        }
    };
    walk(dir);
    return out;
}

/** What a failed attempt must leave: the install as it was. */
function assertUntouched(root, dataBefore) {
    assert.ok(!fs.existsSync(path.join(root, 'app.new')), 'nothing staged');
    assert.ok(!fs.existsSync(path.join(root, 'app.new.partial')), 'no half-unpacked folder');
    assert.ok(!fs.existsSync(path.join(root, 'update-download.tar.gz')), 'no download left');
    assert.deepStrictEqual(snapshot(path.join(root, 'data')), dataBefore, 'data untouched');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(root, 'app', 'package.json'), 'utf8')).version, CURRENT);
}

async function attempt(mode, body = payload(NEXT), feed) {
    updater.resetForTests();
    const root = install();
    const dataBefore = snapshot(path.join(root, 'data'));
    const server = await serve(body, { mode, feed });

    try {
        let error = null;
        try {
            await updater.installUpdate({ restart: false });
        } catch (err) {
            error = err;
        }
        return { root, dataBefore, error, status: await updater.getStatus() };
    } finally {
        await new Promise(resolve => {
            server.closeAllConnections?.();
            server.close(resolve);
        });
    }
}

test.after(() => {
    delete process.env.QUEUEIFY_INSTALL_DIR;
    delete process.env.QUEUEIFY_UPDATE_FEED;
    delete process.env.QUEUEIFY_UPDATE_STALL_MS;
    fs.rmSync(work, { recursive: true, force: true });
});

test('a good update is staged whole, with data backed up and left in place', async () => {
    const { root, dataBefore, error } = await attempt('ok');
    assert.strictEqual(error, null);

    const staged = path.join(root, 'app.new');
    assert.strictEqual(fs.readFileSync(path.join(staged, '.queueify-complete'), 'utf8'), NEXT);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(staged, 'package.json'), 'utf8')).version, NEXT);
    assert.ok(!fs.existsSync(path.join(root, 'update-download.tar.gz')));

    // data/ itself is never touched by the updater...
    assert.deepStrictEqual(snapshot(path.join(root, 'data')), dataBefore);
    // ...and a whole copy of it sits in backups.
    const backups = fs.readdirSync(path.join(root, 'backups'));
    assert.deepStrictEqual(backups, [`data-${CURRENT}-before-${NEXT}`]);
    assert.deepStrictEqual(snapshot(path.join(root, 'backups', backups[0])), dataBefore);
    // The running app is not replaced until the launcher swaps it.
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(root, 'app', 'package.json'), 'utf8')).version, CURRENT);
});

test('a download that does not match its checksum is thrown away', async () => {
    const { root, dataBefore, error, status } = await attempt('ok', payload(NEXT), { sha256: 'a'.repeat(64) });
    assert.strictEqual(error.code, 'bad_download');
    assert.strictEqual(status.install.phase, 'failed');
    assertUntouched(root, dataBefore);
});

test('a download cut off halfway is thrown away', async () => {
    const { root, dataBefore, error } = await attempt('truncate');
    assert.strictEqual(error.code, 'download_failed');
    assertUntouched(root, dataBefore);
});

test('a connection dropped mid-download is thrown away', async () => {
    const { root, dataBefore, error } = await attempt('drop');
    assert.strictEqual(error.code, 'download_failed');
    assertUntouched(root, dataBefore);
});

test('a download that stops sending is given up on, not waited on forever', async () => {
    const started = Date.now();
    const { root, dataBefore, error } = await attempt('stall');
    assert.strictEqual(error.code, 'download_failed');
    assert.ok(Date.now() - started < 10000);
    assertUntouched(root, dataBefore);
});

test('a download larger than the release says is refused', async () => {
    const { root, dataBefore, error } = await attempt('oversize');
    assert.strictEqual(error.code, 'bad_download');
    assertUntouched(root, dataBefore);
});

test('an archive that will not unpack is refused, even with a matching checksum', async () => {
    const { root, dataBefore, error } = await attempt('ok', crypto.randomBytes(4096));
    assert.strictEqual(error.code, 'extract_failed');
    assertUntouched(root, dataBefore);
});

test('an archive claiming a different version than the release is refused', async () => {
    const { root, dataBefore, error } = await attempt('ok', payload('998.0.0'));
    assert.strictEqual(error.code, 'bad_contents');
    assertUntouched(root, dataBefore);
});

test('an archive missing its packages is refused', async () => {
    const { root, dataBefore, error } = await attempt('ok', payload(NEXT, { omit: ['node_modules/express/package.json'] }));
    assert.strictEqual(error.code, 'bad_contents');
    assertUntouched(root, dataBefore);
});

test('an archive with no launcher is refused, since it could never update again', async () => {
    const { root, dataBefore, error } = await attempt('ok', payload(NEXT, { omit: ['release/launcher.js'] }));
    assert.strictEqual(error.code, 'bad_contents');
    assertUntouched(root, dataBefore);
});

test('an update needing a newer Node than the bundled one asks for a fresh download', async () => {
    const { root, dataBefore, error, status } = await attempt('ok', payload(NEXT), { minNode: 999 });
    assert.strictEqual(error.code, 'runtime');
    assert.strictEqual(status.reason, 'runtime');
    assert.strictEqual(status.canInstall, false);
    assertUntouched(root, dataBefore);
});

test('a failed attempt can simply be tried again', async () => {
    const failed = await attempt('truncate');
    assert.ok(failed.error);

    // Same install, server fixed.
    updater.resetForTests();
    process.env.QUEUEIFY_INSTALL_DIR = failed.root;
    const body = payload(NEXT);
    const server = await serve(body);
    try {
        await updater.installUpdate({ restart: false });
        assert.ok(fs.existsSync(path.join(failed.root, 'app.new', '.queueify-complete')));
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});

test('leftovers of an attempt interrupted by a crash are cleared before the next', async () => {
    updater.resetForTests();
    const root = install();
    fs.mkdirSync(path.join(root, 'app.new.partial', 'half'), { recursive: true });
    fs.writeFileSync(path.join(root, 'update-download.tar.gz'), 'half a download');
    // A staged folder from an older attempt the launcher never got to.
    fs.mkdirSync(path.join(root, 'app.new'));
    fs.writeFileSync(path.join(root, 'app.new', 'package.json'), '{"version":"500.0.0"}');

    const server = await serve(payload(NEXT));
    try {
        await updater.installUpdate({ restart: false });
        assert.strictEqual(JSON.parse(fs.readFileSync(path.join(root, 'app.new', 'package.json'), 'utf8')).version, NEXT);
        assert.ok(!fs.existsSync(path.join(root, 'app.new.partial')));
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});

test('two clicks start one install', async () => {
    updater.resetForTests();
    install();
    const server = await serve(payload(NEXT));
    try {
        const first = updater.installUpdate({ restart: false });
        await assert.rejects(updater.installUpdate({ restart: false }), err => err.code === 'busy');
        await first;
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});

test('only the three newest data backups are kept, and half-made ones go', async () => {
    const root = install();
    const backups = path.join(root, 'backups');
    fs.mkdirSync(backups);
    for (let i = 0; i < 5; i++) {
        const dir = path.join(backups, `data-1.0.${i}-before-1.0.${i + 1}`);
        fs.mkdirSync(dir);
        const time = new Date(Date.now() - (10 - i) * 60000);
        fs.utimesSync(dir, time, time);
    }
    fs.mkdirSync(path.join(backups, 'data-x-before-y.partial'));

    updater.backupData({ data: path.join(root, 'data'), backups }, CURRENT, NEXT);

    const kept = fs.readdirSync(backups).sort();
    assert.strictEqual(kept.length, 3);
    assert.ok(kept.includes(`data-${CURRENT}-before-${NEXT}`));
    assert.ok(!kept.some(name => name.endsWith('.partial')));
});

test('no release published yet is not an error', async () => {
    updater.resetForTests();
    install();
    const server = await serve(payload(NEXT), { mode: 'no-release' });
    try {
        const status = await updater.getStatus({ force: true });
        assert.strictEqual(status.available, false);
        assert.strictEqual(status.error, undefined);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});

test('offline, the status says so and nothing throws', async () => {
    updater.resetForTests();
    install();
    process.env.QUEUEIFY_UPDATE_FEED = 'http://127.0.0.1:9/latest.json';
    const status = await updater.getStatus({ force: true });
    assert.strictEqual(status.available, false);
    assert.match(status.error, /online/);
});

test('a git checkout is told to use git, and cannot install', async () => {
    updater.resetForTests();
    delete process.env.QUEUEIFY_INSTALL_DIR;
    const server = await serve(payload(NEXT));
    try {
        const status = await updater.getStatus({ force: true });
        assert.strictEqual(status.available, true);
        assert.strictEqual(status.release, false);
        assert.strictEqual(status.reason, 'git');
        await assert.rejects(updater.installUpdate({ restart: false }), err => err.code === 'not_release');
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});

test('the changes shown are only the versions being skipped over', async () => {
    updater.resetForTests();
    install();
    const server = await serve(payload(NEXT), {
        feed: {
            changes: [
                { version: NEXT, markdown: `## ${NEXT}\n\n- new` },
                { version: CURRENT, markdown: `## ${CURRENT}\n\n- what you have` },
                { version: '1.0.0', markdown: '## 1.0.0\n\n- ancient' }
            ]
        }
    });
    try {
        const status = await updater.getStatus({ force: true });
        assert.deepStrictEqual(status.changes.map(change => change.version), [NEXT]);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});

test('a feed that is malformed or points somewhere insecure is refused', () => {
    const good = { version: NEXT, url: 'https://example.com/a.tar.gz', sha256: 'a'.repeat(64), size: 10 };
    const base = 'https://github.com/x/latest.json';

    assert.doesNotThrow(() => updater.readFeed(good, base));
    for (const bad of [
        { ...good, version: 'latest' },
        { ...good, sha256: 'nope' },
        { ...good, size: 0 },
        { ...good, url: '' },
        { ...good, url: 'http://example.com/a.tar.gz' },
        null
    ]) {
        assert.throws(() => updater.readFeed(bad, base), err => err.code === 'bad_feed');
    }
    // Plain http is for this computer only.
    assert.doesNotThrow(() => updater.readFeed({ ...good, url: 'http://127.0.0.1:5000/a.tar.gz' }, base));
});

test('versions compare as numbers, not as text', () => {
    assert.strictEqual(updater.compareVersions('44.10.0', '44.9.0'), 1);
    assert.strictEqual(updater.compareVersions('44.9.0', '44.9.0'), 0);
    assert.strictEqual(updater.compareVersions('9.0.0', '10.0.0'), -1);
});

test('an archive that tries to write outside its folder cannot', async () => {
    // Built by hand with -P, which keeps the "../" a normal tar would strip.
    const dir = fs.mkdtempSync(path.join(work, 'evil-'));
    fs.mkdirSync(path.join(dir, 'inner'));
    fs.writeFileSync(path.join(dir, 'escaped.txt'), 'outside');
    const archive = path.join(dir, 'evil.tar.gz');
    execFileSync(updater.tarCommand(), ['-P', '-czf', archive, '-C', path.join(dir, 'inner'), '../escaped.txt']);
    fs.rmSync(path.join(dir, 'escaped.txt'));

    const { root, error } = await attempt('ok', fs.readFileSync(archive));
    assert.ok(error);
    assert.ok(!fs.existsSync(path.join(root, 'escaped.txt')), 'nothing landed beside app.new.partial');
    assert.ok(!fs.existsSync(path.join(root, 'app.new')));
});

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { migrateData, MigrationError, LEGACY_FILES, SHIPPED } = require('../helpers/migrateData');
const { BUILT_IN_THEMES } = require('../core/paths');

const ROOT = path.join(__dirname, '..');

/**
 * An install from before the data folder: every file a streamer could have,
 * in the place the old code kept it, each with contents that can be told
 * apart. Returns a fingerprint of every one, to compare with afterwards.
 */
function oldInstall() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-migrate-'));
    const appDir = path.join(root, 'app');
    const dataDir = path.join(appDir, 'data');
    const expected = {};

    for (const [from, to] of LEGACY_FILES) {
        const file = path.join(appDir, from);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        // Not valid JSON, unicode and a NUL: contents are moved, never read.
        const contents = Buffer.concat([
            Buffer.from(`${from} ✓ ünïcode 🎵\n`),
            crypto.randomBytes(64),
            Buffer.from([0])
        ]);
        fs.writeFileSync(file, contents);
        expected[to] = contents;
    }

    for (const theme of BUILT_IN_THEMES) {
        fs.mkdirSync(path.join(appDir, 'widget', 'themes', theme), { recursive: true });
        fs.writeFileSync(path.join(appDir, 'widget', 'themes', theme, 'index.html'), `<head></head>${theme}`);
    }

    for (const theme of ['my-theme', 'stream-2']) {
        const dir = path.join(appDir, 'widget', 'themes', theme);
        fs.mkdirSync(path.join(dir, 'nested'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'theme.json'), JSON.stringify({ label: theme }));
        fs.writeFileSync(path.join(dir, 'index.html'), `<head></head>${theme}`);
        fs.writeFileSync(path.join(dir, 'nested', 'asset.bin'), crypto.randomBytes(256));
        expected[path.join('themes', theme)] = fingerprint(dir);
    }

    return { root, appDir, dataDir, expected };
}

function fingerprint(dir) {
    const hash = crypto.createHash('sha256');
    const walk = current => {
        for (const name of fs.readdirSync(current).sort()) {
            const full = path.join(current, name);
            hash.update(path.relative(dir, full));
            if (fs.statSync(full).isDirectory()) walk(full);
            else hash.update(fs.readFileSync(full));
        }
    };
    walk(dir);
    return hash.digest('hex');
}

function assertAllMoved({ dataDir, expected }) {
    for (const [name, contents] of Object.entries(expected)) {
        const target = path.join(dataDir, name);
        if (Buffer.isBuffer(contents)) {
            assert.ok(fs.readFileSync(target).equals(contents), `${name} arrived intact`);
        } else {
            assert.strictEqual(fingerprint(target), contents, `${name} arrived intact`);
        }
    }
}

function migrate(install, extra = {}) {
    return migrateData({
        appDir: install.appDir,
        dataDir: install.dataDir,
        builtInThemes: BUILT_IN_THEMES,
        ...extra
    });
}

test('every file of an old install arrives in the data folder byte for byte', () => {
    const install = oldInstall();
    try {
        const result = migrate(install);

        assertAllMoved(install);
        assert.strictEqual(result.moved.length, LEGACY_FILES.length + 2);
        assert.deepStrictEqual(result.conflicts, []);

        for (const [from] of LEGACY_FILES) {
            if (SHIPPED[from]) continue;
            assert.ok(!fs.existsSync(path.join(install.appDir, from)), `${from} left the old place`);
        }
    } finally {
        fs.rmSync(install.root, { recursive: true, force: true });
    }
});

test('the shipped themes stay with the app, the streamer\'s own move', () => {
    const install = oldInstall();
    try {
        migrate(install);

        for (const theme of BUILT_IN_THEMES) {
            assert.ok(fs.existsSync(path.join(install.appDir, 'widget', 'themes', theme, 'index.html')), `${theme} stayed`);
            assert.ok(!fs.existsSync(path.join(install.dataDir, 'themes', theme)), `${theme} was not copied`);
        }
        assert.deepStrictEqual(fs.readdirSync(path.join(install.dataDir, 'themes')).sort(), ['my-theme', 'stream-2']);
    } finally {
        fs.rmSync(install.root, { recursive: true, force: true });
    }
});

test('running it again changes nothing', () => {
    const install = oldInstall();
    try {
        migrate(install);
        const before = fingerprint(install.root);
        const second = migrate(install);

        assert.deepStrictEqual(second.moved, []);
        assert.deepStrictEqual(second.conflicts, []);
        assert.strictEqual(fingerprint(install.root), before);
    } finally {
        fs.rmSync(install.root, { recursive: true, force: true });
    }
});

test('a file already in the data folder is never overwritten', () => {
    const install = oldInstall();
    try {
        fs.mkdirSync(path.join(install.dataDir, 'themes', 'my-theme'), { recursive: true });
        fs.writeFileSync(path.join(install.dataDir, '.env'), 'NEWER=1\n');
        fs.writeFileSync(path.join(install.dataDir, 'themes', 'my-theme', 'index.html'), 'newer');

        const result = migrate(install);

        assert.strictEqual(fs.readFileSync(path.join(install.dataDir, '.env'), 'utf8'), 'NEWER=1\n');
        assert.strictEqual(fs.readFileSync(path.join(install.dataDir, 'themes', 'my-theme', 'index.html'), 'utf8'), 'newer');
        // And the old copies are still there to rescue by hand.
        assert.ok(fs.existsSync(path.join(install.appDir, '.env')));
        assert.ok(fs.existsSync(path.join(install.appDir, 'widget', 'themes', 'my-theme', 'theme.json')));
        assert.deepStrictEqual(result.conflicts.map(c => c.label).sort(), ['.env', 'widget/themes/my-theme']);
    } finally {
        fs.rmSync(install.root, { recursive: true, force: true });
    }
});

test('an old copy identical to the data folder\'s is only clutter, and goes', () => {
    const install = oldInstall();
    try {
        fs.mkdirSync(install.dataDir, { recursive: true });
        fs.copyFileSync(path.join(install.appDir, '.env'), path.join(install.dataDir, '.env'));
        fs.cpSync(path.join(install.appDir, 'widget', 'themes', 'stream-2'), path.join(install.dataDir, 'themes', 'stream-2'), { recursive: true });

        const result = migrate(install);

        assert.ok(!fs.existsSync(path.join(install.appDir, '.env')));
        assert.ok(!fs.existsSync(path.join(install.appDir, 'widget', 'themes', 'stream-2')));
        assert.deepStrictEqual(result.removed.sort(), ['.env', 'widget/themes/stream-2']);
        assert.deepStrictEqual(result.conflicts, []);
        assertAllMoved(install);
    } finally {
        fs.rmSync(install.root, { recursive: true, force: true });
    }
});

test('stopped partway, nothing is lost and the next start finishes the job', () => {
    // Fail at every possible point in turn: the files before it have moved,
    // the rest have not, and every byte is in exactly one of the two places.
    const total = LEGACY_FILES.length + 2;

    for (let failAt = 0; failAt < total; failAt++) {
        const install = oldInstall();
        try {
            let calls = 0;
            const flaky = (from, to) => {
                if (calls++ === failAt) {
                    const err = new Error('locked');
                    err.code = 'EISDIR';
                    throw err;
                }
                fs.renameSync(from, to);
            };

            assert.throws(() => migrate(install, { rename: flaky }), err => {
                assert.ok(err instanceof MigrationError);
                assert.ok(fs.existsSync(err.from), 'the file it could not move is still in the old place');
                return true;
            });

            const result = migrate(install);
            assert.strictEqual(result.moved.length, total - failAt);
            assertAllMoved(install);
        } finally {
            fs.rmSync(install.root, { recursive: true, force: true });
        }
    }
});

test('a file Windows has open for a moment is waited for, not given up on', () => {
    const install = oldInstall();
    try {
        let busy = 3;
        const rename = (from, to) => {
            if (from.endsWith('.env') && busy-- > 0) {
                const err = new Error('busy');
                err.code = 'EBUSY';
                throw err;
            }
            fs.renameSync(from, to);
        };

        migrate(install, { rename });
        assertAllMoved(install);
    } finally {
        fs.rmSync(install.root, { recursive: true, force: true });
    }
});

test('a data folder on another drive is copied, never half-written', () => {
    const install = oldInstall();
    try {
        const acrossDrives = () => {
            const err = new Error('cross-device');
            err.code = 'EXDEV';
            throw err;
        };

        // What an interrupted copy leaves behind: a half-copy beside the target.
        fs.mkdirSync(install.dataDir, { recursive: true });
        fs.writeFileSync(path.join(install.dataDir, 'twitch-token.json.moving'), 'half');

        migrate(install, { rename: acrossDrives });

        assertAllMoved(install);
        assert.ok(!fs.existsSync(path.join(install.dataDir, 'twitch-token.json.moving')));
        assert.ok(!fs.existsSync(path.join(install.appDir, 'twitch-token.json')));
        assert.ok(!fs.existsSync(path.join(install.appDir, 'widget', 'themes', 'my-theme')));
    } finally {
        fs.rmSync(install.root, { recursive: true, force: true });
    }
});

test('the tracked blocklist is put back exactly as it shipped, so git pull keeps working', () => {
    const install = oldInstall();
    try {
        const file = path.join(install.appDir, 'queue-blacklist.json');
        const mine = JSON.stringify({ users: ['spammer'], artists: [], songs: [] });
        fs.writeFileSync(file, mine);

        migrate(install);

        assert.strictEqual(fs.readFileSync(path.join(install.dataDir, 'queue-blacklist.json'), 'utf8'), mine);
        assert.strictEqual(fs.readFileSync(file, 'utf8'), SHIPPED['queue-blacklist.json']);

        // Next start: the shipped copy has nothing of theirs, so no conflict.
        assert.deepStrictEqual(migrate(install).conflicts, []);
    } finally {
        fs.rmSync(install.root, { recursive: true, force: true });
    }
});

test('a blocklist still as shipped is left alone', () => {
    const install = oldInstall();
    try {
        const file = path.join(install.appDir, 'queue-blacklist.json');
        // Formatted differently, same contents - a CRLF checkout, say.
        fs.writeFileSync(file, '{"users":[],\r\n"artists":[],"songs":[]}');

        migrate(install);

        assert.ok(fs.existsSync(file));
        assert.ok(!fs.existsSync(path.join(install.dataDir, 'queue-blacklist.json')));
    } finally {
        fs.rmSync(install.root, { recursive: true, force: true });
    }
});

function gitAvailable() {
    try {
        execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: ROOT, stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
}

test('the shipped blocklist matches what git ships', { skip: !gitAvailable() }, () => {
    const shipped = execFileSync('git', ['show', 'HEAD:queue-blacklist.json'], { cwd: ROOT }).toString('utf8');
    assert.strictEqual(SHIPPED['queue-blacklist.json'], shipped.replace(/\r\n/g, '\n'));
});

test('the built-in theme list is exactly the themes git ships', { skip: !gitAvailable() }, () => {
    // A shipped theme missing from the list would be moved out of the app on
    // every git install; an extra one would leave somebody's theme behind.
    const tracked = execFileSync('git', ['ls-files', 'widget/themes'], { cwd: ROOT }).toString('utf8')
        .split('\n').filter(Boolean).map(file => file.split('/')[2]);
    assert.deepStrictEqual([...new Set(tracked)].sort(), [...BUILT_IN_THEMES].sort());
});

test('every file .gitignore keeps out of the project root is one the move knows about', () => {
    // A new saved file that was added to .gitignore but not to the move would
    // be stranded in the old place on every existing install.
    const ignored = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8').split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => /^[\w.-]+\.(json|jsonl)$/.test(line) || line === '.env' || line === 'config/settings.js'
            || /^config\/[\w.-]+\.json$/.test(line) || line === 'widget/config.json');
    const known = new Set(LEGACY_FILES.map(([from]) => from.split(path.sep).join('/')));

    for (const file of ignored) {
        assert.ok(known.has(file), `${file} is ignored by git but not moved into the data folder`);
    }
});

test('a release, a test or the sandbox never has the project\'s files moved into it', () => {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-boot-'));
    const migratePath = require.resolve('../helpers/migrateData');
    const bootPath = require.resolve('../helpers/boot');
    const original = require.cache[migratePath];

    let called = false;
    require.cache[migratePath] = { id: migratePath, filename: migratePath, loaded: true, exports: { migrateData: () => { called = true; return { moved: [], conflicts: [] }; } } };
    delete require.cache[bootPath];

    const saved = process.env.QUEUEIFY_DATA_DIR;
    process.env.QUEUEIFY_DATA_DIR = sandbox;
    try {
        require('../helpers/boot')();
        assert.strictEqual(called, false);
        assert.ok(fs.existsSync(sandbox));
    } finally {
        if (saved === undefined) delete process.env.QUEUEIFY_DATA_DIR; else process.env.QUEUEIFY_DATA_DIR = saved;
        if (original) require.cache[migratePath] = original; else delete require.cache[migratePath];
        delete require.cache[bootPath];
        fs.rmSync(sandbox, { recursive: true, force: true });
    }
});

test('after the move, Queueify reads the streamer\'s settings back from the data folder', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-migrate-read-'));
    const appDir = path.join(root, 'app');
    const dataDir = path.join(appDir, 'data');
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(appDir, 'queue-settings.json'), JSON.stringify({ cooldownSeconds: 777, maxSongLength: 123 }));
    fs.writeFileSync(path.join(appDir, '.env'), 'OBS_SCENE=Gaming\n');

    migrateData({ appDir, dataDir, builtInThemes: BUILT_IN_THEMES });

    const statePath = require.resolve('../core/state');
    const envPath = require.resolve('../setup/envFile');
    const saved = process.env.QUEUEIFY_DATA_DIR;
    process.env.QUEUEIFY_DATA_DIR = dataDir;
    delete require.cache[statePath];
    delete require.cache[envPath];

    try {
        const state = require('../core/state');
        assert.strictEqual(state.cooldownSeconds, 777);
        assert.strictEqual(require('../setup/envFile').readEnv().OBS_SCENE, 'Gaming');
    } finally {
        await new Promise(resolve => setTimeout(resolve, 250));
        if (saved === undefined) delete process.env.QUEUEIFY_DATA_DIR; else process.env.QUEUEIFY_DATA_DIR = saved;
        delete require.cache[statePath];
        delete require.cache[envPath];
        fs.rmSync(root, { recursive: true, force: true });
    }
});

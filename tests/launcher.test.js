const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * release/launcher.js against a pretend install whose app is a tiny script
 * that does what each test tells it to: start, crash, ask for an update. The
 * real Node runs it, through the real spawn, so exit codes and the health
 * file go the same way they do for a streamer.
 *
 * Whatever happens, data/ is compared byte for byte before and after.
 */

const launcher = require('../release/launcher');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-launcher-'));
test.after(() => fs.rmSync(work, { recursive: true, force: true }));

// The pretend app. Reads its orders for its own version from data/plan.json,
// notes that it ran, and does as it is told.
const FAKE_APP = `
const fs = require('fs');
const path = require('path');
const version = require('./package.json').version;
const data = process.env.QUEUEIFY_DATA_DIR;
const root = process.env.QUEUEIFY_INSTALL_DIR;
const plan = (JSON.parse(fs.readFileSync(path.join(root, 'plan.json'), 'utf8'))[version]) || {};
fs.appendFileSync(path.join(root, 'runs.log'), version + '\\n');
// Asks for an update on its first run only, as a streamer presses the
// button once - not again after the update was rolled back.
const firstRun = fs.readFileSync(path.join(root, 'runs.log'), 'utf8').split('\\n').filter(v => v === version).length === 1;

if (plan.crash) process.exit(plan.crash);
if (plan.signal) process.kill(process.pid, 'SIGKILL');
if (plan.cleanExitBeforeStart) process.exit(0);

fs.writeFileSync(process.env.QUEUEIFY_HEALTH_FILE, version);

if (plan.stage && firstRun) {
    // What services/updater.js does: a whole copy, renamed into place.
    const partial = path.join(root, 'app.new.partial');
    fs.cpSync(__dirname, partial, { recursive: true });
    fs.writeFileSync(path.join(partial, 'package.json'), JSON.stringify({ version: plan.stage }));
    if (plan.newLauncher) fs.writeFileSync(path.join(partial, 'release', 'launcher.js'), plan.newLauncher);
    fs.writeFileSync(path.join(partial, '.queueify-complete'), plan.stage);
    fs.renameSync(partial, path.join(root, 'app.new'));
    process.exit(75);
}

process.exit(plan.exit || 0);
`;

function makeInstall(plan, version = '1.0.0') {
    const root = fs.mkdtempSync(path.join(work, 'install-'));
    const app = path.join(root, 'app');
    fs.mkdirSync(path.join(app, 'release'), { recursive: true });
    fs.writeFileSync(path.join(app, 'index.js'), FAKE_APP);
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ version }));
    fs.writeFileSync(path.join(app, 'release', 'launcher.js'), '// launcher v1');
    fs.mkdirSync(path.join(root, 'runtime'));
    fs.writeFileSync(path.join(root, 'runtime', 'launcher.js'), '// launcher v1');
    fs.writeFileSync(path.join(root, 'plan.json'), JSON.stringify(plan));

    fs.mkdirSync(path.join(root, 'data', 'themes', 'mine'), { recursive: true });
    fs.writeFileSync(path.join(root, 'data', '.env'), 'TWITCH_BROADCASTER_USERNAME=someone\n');
    fs.writeFileSync(path.join(root, 'data', 'spotify-token.json'), crypto.randomBytes(32).toString('hex'));
    fs.writeFileSync(path.join(root, 'data', 'themes', 'mine', 'theme.json'), '{"label":"Mine"}');
    return root;
}

function dataHash(root) {
    const hash = crypto.createHash('sha256');
    const walk = dir => {
        for (const name of fs.readdirSync(dir).sort()) {
            const full = path.join(dir, name);
            hash.update(name);
            if (fs.statSync(full).isDirectory()) walk(full);
            else hash.update(fs.readFileSync(full));
        }
    };
    walk(path.join(root, 'data'));
    return hash.digest('hex');
}

const quiet = { log: () => {}, stdio: 'ignore', retryMs: 0 };
const runs = root => fs.readFileSync(path.join(root, 'runs.log'), 'utf8').trim().split('\n');
const appVersion = root => launcher.versionOf(path.join(root, 'app'));
const result = root => JSON.parse(fs.readFileSync(path.join(root, 'update-result.json'), 'utf8'));

test('an update is swapped in and started, and nothing of the streamer\'s changes', async () => {
    const root = makeInstall({ '1.0.0': { stage: '2.0.0', newLauncher: '// launcher v2' } });
    const before = dataHash(root);

    const code = await launcher.run(root, quiet);

    assert.strictEqual(code, 0);
    assert.deepStrictEqual(runs(root), ['1.0.0', '2.0.0']);
    assert.strictEqual(appVersion(root), '2.0.0');
    assert.strictEqual(launcher.versionOf(path.join(root, 'app.old')), '1.0.0', 'the old version is kept to go back to');
    assert.deepStrictEqual(result(root), { ...result(root), kind: 'updated', from: '1.0.0', to: '2.0.0' });
    assert.ok(!fs.existsSync(path.join(root, '.update-pending.json')));
    assert.strictEqual(dataHash(root), before);
});

test('the new launcher is installed only once its version has started', async () => {
    const root = makeInstall({ '1.0.0': { stage: '2.0.0', newLauncher: '// launcher v2' } });
    await launcher.run(root, quiet);
    assert.strictEqual(fs.readFileSync(path.join(root, 'runtime', 'launcher.js'), 'utf8'), '// launcher v2');

    const broken = makeInstall({ '1.0.0': { stage: '2.0.0', newLauncher: '// launcher v2' }, '2.0.0': { crash: 1 } });
    await launcher.run(broken, quiet);
    assert.strictEqual(fs.readFileSync(path.join(broken, 'runtime', 'launcher.js'), 'utf8'), '// launcher v1');
});

test('an update that crashes before it starts is rolled back, and the old version runs', async () => {
    const root = makeInstall({ '1.0.0': { stage: '2.0.0' }, '2.0.0': { crash: 1 } });
    const before = dataHash(root);

    const code = await launcher.run(root, quiet);

    assert.strictEqual(code, 0);
    assert.deepStrictEqual(runs(root), ['1.0.0', '2.0.0', '1.0.0']);
    assert.strictEqual(appVersion(root), '1.0.0');
    assert.ok(!fs.existsSync(path.join(root, 'app.failed')), 'the broken copy is cleared away');
    assert.ok(!fs.existsSync(path.join(root, '.update-pending.json')));
    const rolled = result(root);
    assert.strictEqual(rolled.kind, 'rolled-back');
    assert.strictEqual(rolled.version, '2.0.0');
    assert.strictEqual(rolled.from, '1.0.0');
    assert.strictEqual(dataHash(root), before);
});

test('an update that started fine and later exits with an error is not rolled back', async () => {
    const root = makeInstall({ '1.0.0': { stage: '2.0.0' }, '2.0.0': { exit: 1 } });
    const code = await launcher.run(root, quiet);

    assert.strictEqual(code, 1);
    assert.strictEqual(appVersion(root), '2.0.0');
    assert.strictEqual(result(root).kind, 'updated');
});

test('closing the new version while it is still starting is not a failed update', async () => {
    const root = makeInstall({ '1.0.0': { stage: '2.0.0' }, '2.0.0': { cleanExitBeforeStart: true } });
    await launcher.run(root, quiet);

    assert.strictEqual(appVersion(root), '2.0.0');
    // Still on probation: it has not proven itself yet, so the next start
    // can still roll it back.
    assert.ok(fs.existsSync(path.join(root, '.update-pending.json')));
});

test('a new version killed from outside is not mistaken for a broken one', { skip: process.platform === 'win32' && 'SIGKILL has no signal on Windows' }, async () => {
    const root = makeInstall({ '1.0.0': { stage: '2.0.0' }, '2.0.0': { signal: true } });
    await launcher.run(root, quiet);
    assert.strictEqual(appVersion(root), '2.0.0');
});

test('a plain stop exits with the app\'s own code and leaves everything as it was', async () => {
    const root = makeInstall({ '1.0.0': { exit: 3 } });
    const code = await launcher.run(root, quiet);
    assert.strictEqual(code, 3);
    assert.strictEqual(appVersion(root), '1.0.0');
    assert.ok(!fs.existsSync(path.join(root, 'app.old')));
    assert.ok(!fs.existsSync(path.join(root, 'update-result.json')));
});

test('a swap Windows will not allow leaves the current version running', async () => {
    const root = makeInstall({ '1.0.0': { stage: '2.0.0' } });

    // The second rename - app.new into place - is refused every time, as a
    // virus scanner holding a file would.
    const rename = (from, to) => {
        if (from.endsWith('app.new')) {
            const err = new Error('locked');
            err.code = 'EPERM';
            throw err;
        }
        fs.renameSync(from, to);
    };

    const code = await launcher.run(root, { ...quiet, rename });

    assert.strictEqual(code, 0);
    assert.strictEqual(appVersion(root), '1.0.0');
    assert.ok(fs.existsSync(path.join(root, 'app.new', '.queueify-complete')), 'kept, to try again next start');
    assert.ok(!fs.existsSync(path.join(root, '.update-pending.json')));
});

test('a folder Windows has busy for a moment is waited for', async () => {
    const root = makeInstall({ '1.0.0': { stage: '2.0.0' } });
    let busy = 3;
    const rename = (from, to) => {
        if (busy-- > 0) {
            const err = new Error('busy');
            err.code = 'EBUSY';
            throw err;
        }
        fs.renameSync(from, to);
    };

    await launcher.run(root, { ...quiet, retryMs: 5000, rename });
    assert.strictEqual(appVersion(root), '2.0.0');
});

/* --------------------------------------- interrupted at every point */

function stage(root, version) {
    const staged = path.join(root, 'app.new');
    fs.cpSync(path.join(root, 'app'), staged, { recursive: true });
    fs.writeFileSync(path.join(staged, 'package.json'), JSON.stringify({ version }));
    fs.writeFileSync(path.join(staged, '.queueify-complete'), version);
}

const CRASHES = {
    'the unpack never finished': root => {
        fs.mkdirSync(path.join(root, 'app.new.partial', 'node_modules'), { recursive: true });
    },
    'app.new is there without its marker': root => {
        fs.mkdirSync(path.join(root, 'app.new'));
        fs.writeFileSync(path.join(root, 'app.new', 'index.js'), '');
    },
    'the update was staged but never swapped': root => stage(root, '2.0.0'),
    'the pending note was written, nothing renamed yet': root => {
        stage(root, '2.0.0');
        fs.writeFileSync(path.join(root, '.update-pending.json'), JSON.stringify({ from: '1.0.0', to: '2.0.0' }));
    },
    'between the two renames of a swap': root => {
        stage(root, '2.0.0');
        fs.writeFileSync(path.join(root, '.update-pending.json'), JSON.stringify({ from: '1.0.0', to: '2.0.0' }));
        fs.renameSync(path.join(root, 'app'), path.join(root, 'app.old'));
    },
    'between the two renames of a rollback': root => {
        stage(root, '2.0.0');
        fs.writeFileSync(path.join(root, '.update-pending.json'), JSON.stringify({ from: '1.0.0', to: '2.0.0' }));
        fs.renameSync(path.join(root, 'app'), path.join(root, 'app.old'));
        fs.renameSync(path.join(root, 'app.new'), path.join(root, 'app'));
        fs.renameSync(path.join(root, 'app'), path.join(root, 'app.failed'));
    }
};

for (const [moment, crash] of Object.entries(CRASHES)) {
    test(`interrupted when ${moment}, the next start runs a whole version`, async () => {
        const root = makeInstall({});
        const before = dataHash(root);
        crash(root);

        const code = await launcher.run(root, quiet);

        assert.strictEqual(code, 0);
        const version = appVersion(root);
        assert.ok(['1.0.0', '2.0.0'].includes(version), `app/ holds a whole version (${version})`);
        assert.ok(fs.existsSync(path.join(root, 'app', 'index.js')));
        assert.ok(!fs.existsSync(path.join(root, 'app.new.partial')));
        assert.ok(!fs.existsSync(path.join(root, 'app.failed')));
        assert.strictEqual(dataHash(root), before);
    });
}

test('with the app folder gone and nothing to restore, it says so instead of guessing', () => {
    const root = makeInstall({});
    fs.rmSync(path.join(root, 'app'), { recursive: true });
    assert.throws(() => launcher.recover(root, quiet), /Download Queueify again/);
});

/* ------------------------------------------------------------ the lock */

test('a second launcher in the same folder stands down', () => {
    const root = makeInstall({});
    const release = launcher.takeLock(root);
    try {
        assert.ok(release);
        // Another process holding it: pretend with our parent's pid, which is alive.
        fs.writeFileSync(path.join(root, '.launcher.lock'), String(process.ppid));
        assert.strictEqual(launcher.takeLock(root), null);
    } finally {
        fs.rmSync(path.join(root, '.launcher.lock'), { force: true });
    }
});

test('a lock left by a launcher that crashed is taken over', () => {
    const root = makeInstall({});
    // A pid that is not running.
    fs.writeFileSync(path.join(root, '.launcher.lock'), '2147483646');
    const release = launcher.takeLock(root);
    assert.ok(release);
    release();
    assert.ok(!fs.existsSync(path.join(root, '.launcher.lock')));
});

test('launcher files are only replaced where this platform has them', () => {
    const root = makeInstall({});
    fs.writeFileSync(path.join(root, 'app', 'release', 'start.sh'), 'new');
    fs.writeFileSync(path.join(root, 'app', 'release', 'launcher.js'), '// newer');

    launcher.syncLauncherFiles(root);

    assert.ok(!fs.existsSync(path.join(root, 'start.sh')), 'a Windows folder does not grow a shell script');
    assert.strictEqual(fs.readFileSync(path.join(root, 'runtime', 'launcher.js'), 'utf8'), '// newer');
});

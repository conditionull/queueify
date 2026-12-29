const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

/**
 * Moving from a git copy to the desktop version. Whatever goes wrong, the git
 * copy must be left able to run with all its data, and data the desktop
 * version already had must never be lost. release/verify-switch.js does it
 * for real, with the real installer.
 */

process.env.QUEUEIFY_UPDATE_STALL_MS = '1500';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-desktop-switch-'));
process.env.QUEUEIFY_DATA_DIR = path.join(work, 'git data ünï');

const updater = require('../services/updater');
const desktop = require('../services/desktopSwitch');
const { handOff, copyData, fingerprint, cleanEnv } = require('../services/switchHandoff');

const CURRENT = require('../package.json').version;
const NEXT = '999.0.0';
let count = 0;
let root;
let server;

const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const read = file => fs.readFileSync(file, 'utf8');
const mine = () => process.env.QUEUEIFY_DATA_DIR;

test.beforeEach(() => {
    root = path.join(work, `desktop ${count += 1} ünï`);
    process.env.QUEUEIFY_SWITCH_DIR = root;
    fs.rmSync(mine(), { recursive: true, force: true });
    write(path.join(mine(), '.env'), 'TWITCH_CHANNEL=ada\nOBS_SCENE="Main"\n');
    write(path.join(mine(), 'twitch-token.json'), '{"refresh_token":"git"}');
    write(path.join(mine(), 'themes', 'my-théme', 'theme.json'), '{"label":"Mine"}');
    updater.resetForTests();
});
test.afterEach(() => { server?.close(); server = null; });
test.after(() => fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }));

/** What the installer leaves behind. */
function installFiles(dir, version = NEXT) {
    write(path.join(dir, 'app', 'package.json'), JSON.stringify({ version }));
    write(path.join(dir, 'app', 'index.js'), '');
    write(path.join(dir, 'app', 'node_modules', 'express', 'package.json'), '{}');
    write(path.join(dir, 'app', 'release', 'launcher.js'), '');
    write(path.join(dir, 'runtime', 'node.exe'), '');
    write(path.join(dir, 'runtime', 'launcher.js'), '');
    write(path.join(dir, 'Queueify.bat'), '');
}

/** A release on this computer, and stand-ins for the parts that need Windows. */
async function setUp({ version = NEXT, mode = 'ok', ...parts } = {}) {
    const body = Buffer.from('pretend installer '.repeat(500));
    const sha = crypto.createHash('sha256').update(body).digest('hex');
    server = http.createServer((req, res) => {
        if (req.url === '/latest.json') return res.end(JSON.stringify({ version, url: 'v/app.tar.gz', sha256: 'a'.repeat(64), size: 1 }));
        if (req.url === '/v/SHA256SUMS.txt') {
            if (mode === 'no-sums') return res.writeHead(500).end();
            return res.end(`${'b'.repeat(64)}  Queueify-windows-x64.zip\n` + (mode === 'no-installer' ? '' : `${mode === 'wrong' ? 'c'.repeat(64) : sha}  Queueify-Setup.exe\n`));
        }
        if (req.url === '/v/Queueify-Setup.exe') {
            res.writeHead(200, { 'content-length': body.length });
            if (mode === 'drop') { res.write(body.subarray(0, 100)); return setTimeout(() => res.destroy(), 50); }
            if (mode === 'stall') return res.write(body.subarray(0, 100));
            return res.end(body);
        }
        res.writeHead(404).end();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    process.env.QUEUEIFY_UPDATE_FEED = `http://127.0.0.1:${server.address().port}/latest.json`;

    const calls = { installed: 0, stopped: 0, released: 0, job: null };
    desktop.replaceForTests({
        platform: 'win32',
        enoughSpace: () => true,
        runInstaller: async (file, dir) => { assert.deepStrictEqual(fs.readFileSync(file), body); calls.installed += 1; installFiles(dir, version); },
        takeTurn: async () => () => { calls.released += 1; },
        startHelper: async dir => { calls.job = JSON.parse(read(path.join(dir, 'job.json'))); fs.rmSync(dir, { recursive: true }); },
        stop: async () => { calls.stopped += 1; },
        ...parts
    });
    return calls;
}

const settle = () => new Promise(resolve => setTimeout(resolve, 1600));

/* ------------------------------------------------------- before it closes */

test('it installs, hands over, and only then closes this copy', async () => {
    const calls = await setUp();
    const status = await desktop.getStatus();
    assert.deepStrictEqual([status.offered, status.version, status.desktop.installed, status.desktop.has], [true, NEXT, null, false]);

    const before = fingerprint(mine());
    await desktop.switchToDesktop();
    assert.strictEqual(calls.stopped, 0, 'the page hears about it first');
    assert.deepStrictEqual([calls.job.root, calls.job.version, calls.job.keep, calls.job.sourceData, calls.job.pid], [root, NEXT, 'this', mine(), process.pid]);
    await settle();
    assert.strictEqual(calls.stopped, 1);
    assert.deepStrictEqual(fingerprint(mine()), before);
});

for (const [mode, says] of [['wrong', /did not match/], ['drop', /stopped partway/], ['stall', /stopped partway/], ['no-installer', /no Windows installer/], ['no-sums', /Could not reach/]]) {
    test(`a download that goes wrong (${mode}) changes nothing, and this copy keeps running`, async () => {
        const calls = await setUp({ mode });
        await assert.rejects(() => desktop.switchToDesktop(), says);
        assert.deepStrictEqual([calls.installed, calls.job], [0, null]);
        assert.ok(!fs.existsSync(root));
        const status = await desktop.getStatus();
        assert.strictEqual(status.phase, 'failed');
        assert.match(status.error, says);
        await settle();
        assert.strictEqual(calls.stopped, 0);
    });
}

test('an installer that fails, or leaves half a queueify, stops it there', async () => {
    let calls = await setUp({ runInstaller: async () => { throw new updater.UpdateError('The installer did not finish (code 5).', 'install_failed'); } });
    await assert.rejects(() => desktop.switchToDesktop(), /code 5/);
    assert.strictEqual(calls.job, null);
    server.close();

    calls = await setUp({ runInstaller: async (file, dir) => { installFiles(dir); fs.rmSync(path.join(dir, 'runtime', 'node.exe')); } });
    await assert.rejects(() => desktop.switchToDesktop(), /missing files/);
    assert.strictEqual(calls.job, null);
});

test('a helper that will not start, or a request that will not finish, lets everything go on', async () => {
    let calls = await setUp({ startHelper: async () => { throw new updater.UpdateError('The move could not start.', 'helper_failed'); } });
    await assert.rejects(() => desktop.switchToDesktop(), /could not start/);
    assert.strictEqual(calls.released, 1, 'song requests are let in again');
    server.close();

    calls = await setUp({ takeTurn: async () => { throw new updater.UpdateError('A song request is still going in.', 'busy'); } });
    await assert.rejects(() => desktop.switchToDesktop(), /still going in/);
    await settle();
    assert.deepStrictEqual([calls.job, calls.stopped], [null, 0]);
});

test('after a failure it can be tried again, without installing twice', async () => {
    let fail = true;
    const calls = await setUp({ takeTurn: async () => { if (fail) throw new Error('once'); return () => {}; } });
    await assert.rejects(() => desktop.switchToDesktop(), /once/);
    fail = false;
    await desktop.switchToDesktop();
    assert.strictEqual(calls.installed, 1);
    assert.ok(calls.job);
    await settle();
});

test('two clicks start one switch', async () => {
    const calls = await setUp();
    const [first, second] = await Promise.allSettled([desktop.switchToDesktop(), desktop.switchToDesktop()]);
    assert.strictEqual(first.status, 'fulfilled');
    assert.match(second.reason.message, /already under way/);
    assert.strictEqual(calls.installed, 1);
    await settle();
});

test('data the desktop version already has is asked about, never assumed', async () => {
    const calls = await setUp();
    installFiles(root);
    write(path.join(root, 'data', 'settings.js'), '// made by opening it once');
    assert.strictEqual((await desktop.getStatus()).desktop.has, false);

    write(path.join(root, 'data', '.env'), 'TWITCH_CHANNEL=ben');
    const status = await desktop.getStatus();
    assert.strictEqual(status.desktop.has, true);
    assert.ok(Date.parse(status.desktop.lastUsed));

    for (const keep of [undefined, '', 'both']) await assert.rejects(() => desktop.switchToDesktop({ keep }), { code: 'choose' });
    assert.strictEqual((await desktop.getStatus()).phase, 'idle', 'a question is not a failure');
    await desktop.switchToDesktop({ keep: 'desktop' });
    assert.strictEqual(calls.job.keep, 'desktop');
    await settle();
});

test('it is refused while the desktop version is open, and where the two would be one folder', async () => {
    const calls = await setUp();
    installFiles(root);
    write(path.join(root, '.launcher.lock'), String(process.pid));
    await assert.rejects(() => desktop.switchToDesktop(), /Close it first/);
    write(path.join(root, '.launcher.lock'), '999999999');
    process.env.QUEUEIFY_SWITCH_DIR = path.join(__dirname, '..', 'inside');
    await assert.rejects(() => desktop.switchToDesktop(), /somewhere else/);
    assert.deepStrictEqual([calls.installed, calls.job], [0, null]);
});

test('a full disk is noticed before anything is downloaded', async () => {
    const calls = await setUp({ enoughSpace: () => false });
    await assert.rejects(() => desktop.switchToDesktop(), /disk space/);
    assert.strictEqual(calls.installed, 0);
});

test('it is offered only where it can work', async () => {
    await setUp({ platform: 'linux' });
    assert.strictEqual((await desktop.getStatus()).reason, 'platform');
    server.close();
    await setUp({ version: '0.0.1' });
    assert.strictEqual((await desktop.getStatus()).reason, 'newer', 'older code may not read newer data');
    await assert.rejects(() => desktop.switchToDesktop(), /newer than the newest release/);
    server.close();
    updater.resetForTests();
    await setUp({ version: CURRENT });
    assert.strictEqual((await desktop.getStatus()).offered, true, 'the same version is fine');
    server.close();
    updater.resetForTests();
    process.env.QUEUEIFY_UPDATE_FEED = 'http://127.0.0.1:9/latest.json';
    assert.strictEqual((await desktop.getStatus()).reason, 'offline');
    process.env.QUEUEIFY_INSTALL_DIR = root;
    try {
        assert.strictEqual((await desktop.getStatus()).reason, 'desktop');
    } finally {
        delete process.env.QUEUEIFY_INSTALL_DIR;
    }
});

/* --------------------------------------------------------- while closed */

/** A handover with nothing running, which starts what `parts` says. */
async function hand(job = {}, parts = {}) {
    installFiles(root);
    const seen = { desktop: null, source: null, stopped: [] };
    const done = await handOff({
        pid: 999999999, sourceApp: path.join(work, 'git'), sourceScript: 'index.js', sourceData: mine(),
        root, version: NEXT, keep: 'this', ports: [], stamp: 'x1', ...job
    }, {
        env: { PATH: 'p', TWITCH_CHANNEL: 'old', QUEUEIFY_THEMES_DIR: 'x', npm_config: 'y' },
        limits: { close: 300, start: 600, ports: 300 },
        startDesktop: async (_, env) => { seen.desktop = env; },
        startSource: async (_, env) => { seen.source = env; },
        stopTree: pid => seen.stopped.push(pid),
        answering: async () => NEXT,
        ...parts
    });
    return { done, ...seen };
}
const failure = () => JSON.parse(read(path.join(mine(), 'switch-result.json')));

test('the data arrives whole, and the desktop version is told where it came from', async () => {
    // The same address as before, where a page is already open and waiting.
    const free = net.createServer();
    await new Promise(resolve => free.listen(0, '127.0.0.1', resolve));
    const { port } = free.address();
    await new Promise(resolve => free.close(resolve));
    fs.appendFileSync(path.join(mine(), '.env'), `SETUP_PORT=${port}\n`);

    const before = fingerprint(mine());
    const { done, desktop: env, source } = await hand({ ports: [port] });
    assert.strictEqual(done, true);
    assert.deepStrictEqual(fingerprint(path.join(root, 'data')), before);
    assert.deepStrictEqual(fingerprint(mine()), before);
    assert.strictEqual(source, null);
    const result = JSON.parse(read(path.join(root, 'update-result.json')));
    assert.deepStrictEqual([result.kind, result.kept, result.backup], ['switched', 'this', null]);
    // Its own .env is what counts from here, not what this copy had loaded.
    assert.deepStrictEqual(env, { PATH: 'p', QUEUEIFY_NO_BROWSER: '1' });
    assert.ok(!fs.existsSync(path.join(root, 'data.incoming')));
});

test('data the desktop version had is set aside, or kept, as asked', async () => {
    write(path.join(root, 'data', '.env'), 'TWITCH_CHANNEL=ben');
    assert.strictEqual((await hand()).done, true);
    assert.match(read(path.join(root, 'data', '.env')), /ada/);
    const { backup } = JSON.parse(read(path.join(root, 'update-result.json')));
    assert.strictEqual(read(path.join(backup, '.env')), 'TWITCH_CHANNEL=ben');
    // The updater clears old backups of its own. This is not one of them.
    write(path.join(root, 'data', 'x'), '');
    for (const to of ['1', '2', '3', '4']) updater.backupData({ data: path.join(root, 'data'), backups: path.join(root, 'backups') }, '0', to);
    assert.ok(fs.existsSync(backup));

    root += ' b';
    write(path.join(root, 'data', '.env'), 'TWITCH_CHANNEL=ben');
    assert.strictEqual((await hand({ keep: 'desktop' })).done, true);
    assert.strictEqual(read(path.join(root, 'data', '.env')), 'TWITCH_CHANNEL=ben');
    assert.ok(!fs.existsSync(path.join(root, 'backups')));
});

test('a desktop version that will not start is undone, and this copy comes back', async () => {
    write(path.join(root, 'data', '.env'), 'TWITCH_CHANNEL=ben');
    const before = fingerprint(mine());
    const { done, source } = await hand({}, { answering: async () => null });
    assert.strictEqual(done, false);
    assert.strictEqual(read(path.join(root, 'data', '.env')), 'TWITCH_CHANNEL=ben');
    assert.ok(!fs.existsSync(path.join(root, 'update-result.json')));
    assert.deepStrictEqual(fingerprint(mine()), before);
    assert.match(failure().error, /did not start/);
    assert.strictEqual(failure().backup, null);
    assert.deepStrictEqual(source, { PATH: 'p', QUEUEIFY_THEMES_DIR: 'x', QUEUEIFY_NO_BROWSER: '1' });
});

test('one that starts and then stops is given up on at once, not after a minute and a half', async () => {
    const lock = path.join(root, '.launcher.lock');
    const at = Date.now();
    const { done } = await hand({}, {
        limits: { close: 300, ports: 300, start: 60000, gone: 300 },
        startDesktop: async () => { write(lock, String(process.pid)); setTimeout(() => fs.rmSync(lock), 700); },
        answering: async () => null
    });
    assert.strictEqual(done, false);
    assert.ok(Date.now() - at < 10000);
});

test('a login the desktop version renewed before it was undone comes back too', async () => {
    const { done } = await hand({}, {
        startDesktop: async () => write(path.join(root, 'data', 'twitch-token.json'), '{"refresh_token":"renewed"}'),
        answering: async () => null
    });
    assert.strictEqual(done, false);
    assert.match(read(path.join(mine(), 'twitch-token.json')), /renewed/);
});

test('a copy that is not whole is never used', async () => {
    const real = fs.cpSync;
    fs.cpSync = (from, to, options) => { real(from, to, options); fs.writeFileSync(path.join(to, '.env'), 'cut sh'); };
    try {
        assert.throws(() => copyData(mine(), path.join(work, 'copy')), /did not copy over whole/);
        write(path.join(root, 'data', '.env'), 'TWITCH_CHANNEL=ben');
        const { done, desktop: env, source } = await hand();
        assert.deepStrictEqual([done, env], [false, null]);
        assert.ok(source);
        assert.strictEqual(read(path.join(root, 'data', '.env')), 'TWITCH_CHANNEL=ben');
    } finally {
        fs.cpSync = real;
    }
});

test('a full disk partway through leaves both sides as they were', async () => {
    const real = fs.cpSync;
    fs.cpSync = () => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }); };
    try {
        write(path.join(root, 'data', '.env'), 'TWITCH_CHANNEL=ben');
        assert.strictEqual((await hand()).done, false);
        assert.match(failure().error, /disk space/);
        assert.strictEqual(read(path.join(root, 'data', '.env')), 'TWITCH_CHANNEL=ben');
    } finally {
        fs.cpSync = real;
    }
});

test('a copy that will not close is ended before its data is touched', async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
    const { done, stopped } = await hand({ pid: child.pid }, { stopTree: () => child.kill('SIGKILL') });
    assert.strictEqual(done, false);
    assert.deepStrictEqual(stopped, []);
    assert.match(failure().error, /too long to close/);
    assert.ok(!fs.existsSync(path.join(root, 'data')));
});

test('another queueify still holding a port stops it', async () => {
    const other = net.createServer();
    await new Promise(resolve => other.listen(0, '127.0.0.1', resolve));
    const { done, desktop: env } = await hand({ ports: [other.address().port] });
    other.close();
    assert.deepStrictEqual([done, env], [false, null]);
    assert.match(failure().error, /still running/);
});

test('settings this copy loaded are not passed on, whatever way they are written', () => {
    const file = path.join(work, 'env');
    write(file, '# A=1\nexport B=2\r\n  C = 3\nD=\n');
    assert.deepStrictEqual(cleanEnv({ A: '1', B: '2', C: '3', D: '4', E: '5', QUEUEIFY_X: '6', npm_y: '7' }, file), { A: '1', E: '5' });
});

/* ------------------------------------------------------------- closing */

test('Quit answers the page, then stops, but never partway through a switch', async () => {
    const lifecycle = require('../core/lifecycle');
    const real = lifecycle.stop;
    const stops = [];
    lifecycle.stop = code => stops.push(code);
    const { createApp } = require('../setup/server');
    const dash = createApp().listen(0, '127.0.0.1');
    await new Promise(resolve => dash.once('listening', resolve));
    const quit = headers => fetch(`http://127.0.0.1:${dash.address().port}/api/quit`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json', ...headers } });
    const later = () => new Promise(resolve => setTimeout(resolve, 450));
    try {
        assert.strictEqual((await quit({ origin: 'http://evil.example' })).status, 403);

        let install;
        await setUp({ runInstaller: async (file, dir) => { await new Promise(resolve => { install = resolve; }); installFiles(dir); } });
        const switching = desktop.switchToDesktop();
        while (!install) await new Promise(resolve => setTimeout(resolve, 10));
        assert.strictEqual((await quit()).status, 409);
        await later();
        assert.deepStrictEqual(stops, []);
        install();
        await switching;
        await settle();
        server.close();

        await setUp();
        assert.deepStrictEqual(await (await quit()).json(), { ok: true, release: false });
        await later();
        assert.deepStrictEqual(stops, [0]);
    } finally {
        lifecycle.stop = real;
        dash.closeAllConnections();
        dash.close();
    }
});


test('closing waits for the last save, but not forever', async () => {
    const lifecycle = require('../core/lifecycle');
    const statePath = require.resolve('../core/state');
    const had = require.cache[statePath];
    let landed = false;
    try {
        require.cache[statePath] = { exports: { saved: () => new Promise(resolve => setTimeout(() => { landed = true; resolve(); }, 600)) } };
        await lifecycle.saved();
        assert.strictEqual(landed, true);

        require.cache[statePath] = { exports: { saved: () => new Promise(() => {}) } };
        const at = Date.now();
        await lifecycle.saved(200);
        assert.ok(Date.now() - at < 1500);

        require.cache[statePath] = { exports: { saved: () => Promise.reject(new Error('no')) } };
        await lifecycle.saved();
    } finally {
        if (had) require.cache[statePath] = had; else delete require.cache[statePath];
    }
});

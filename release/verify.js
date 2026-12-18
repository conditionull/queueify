#!/usr/bin/env node
/**
 * Proves a built download works the way somebody without git meets it:
 * unpacked into a folder whose name has a space and an accent, started by the
 * same script they double-click (Queueify.bat, Queueify.command, start.sh),
 * and answering on its dashboard with the version being released.
 *
 * Nothing is published unless this passes: the release workflow runs it on
 * each package's own OS, and on the Windows installer after a silent install.
 * `npm run release:check` builds this computer's download and runs it, and
 * the pre-commit hook (.githooks/pre-commit) runs that before every commit.
 *
 *   node release/verify.js                      this computer's download in dist/
 *   node release/verify.js --build              build it first
 *   node release/verify.js --platform linux-x64
 *   node release/verify.js --platform mac-x64 --no-start   unpack and inspect only
 *   node release/verify.js --folder <Queueify>  an installed copy, as it is
 *
 * Built-ins only, like the launcher: CI runs it with nothing installed.
 */
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');

const PLATFORMS = {
    // The installer builds from the zip's folder, and takes its icon from it
    'windows-x64': { archive: 'Queueify-windows-x64.zip', starter: 'Queueify.bat', node: 'node.exe', extra: ['app/release/queueify.ico'] },
    'mac-arm64': { archive: 'Queueify-mac-arm64.zip', starter: 'Queueify.command', node: 'node' },
    'mac-x64': { archive: 'Queueify-mac-x64.zip', starter: 'Queueify.command', node: 'node' },
    'linux-x64': { archive: 'Queueify-linux-x64.tar.gz', starter: 'start.sh', node: 'node' },
};

// How long a cold start may take: a CI runner's first launch of Node and the
// app is slow, a user's is not.
const START_TIMEOUT_MS = 90_000;

function option(args, name) {
    const index = args.indexOf(name);
    return index === -1 ? null : args[index + 1];
}

function hostPlatform() {
    if (process.platform === 'win32') return 'windows-x64';
    if (process.platform === 'darwin') return process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64';
    return 'linux-x64';
}

class CheckFailed extends Error {}

function fail(message) {
    throw new CheckFailed(message);
}

function ok(message) {
    console.log(`  ✓ ${message}`);
}

/* ----------------------------------------------------------- unpacking */

function unpack(archive, into) {
    fs.mkdirSync(into, { recursive: true });
    if (archive.endsWith('.tar.gz')) {
        execFileSync('tar', ['-xzf', archive, '-C', into]);
    } else if (process.platform === 'win32') {
        // Windows' own bsdtar reads zips; Git's GNU tar on the PATH does not,
        // and misreads C: as a remote host.
        execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', archive, '-C', into]);
    } else if (process.platform === 'darwin') {
        // What Finder uses, so permissions come out as a double-click leaves them
        execFileSync('ditto', ['-x', '-k', archive, into]);
    } else {
        execFileSync('unzip', ['-q', archive, '-d', into]);
    }
}

/**
 * Fails on any symlink in an archive. Read from its listing, not from an
 * unpacked copy, because each system unpacks a link differently. A link is
 * broken in a download: the first release's installer failed on one that
 * pointed into the computer that built it.
 */
function refuseLinks(archive) {
    const name = path.basename(archive);
    let listing;
    if (process.platform === 'win32') {
        listing = execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-tvf', archive], { maxBuffer: 1 << 28 });
    } else if (archive.endsWith('.zip') && process.platform !== 'darwin') {
        listing = execFileSync('zipinfo', [archive], { maxBuffer: 1 << 28 });
    } else {
        listing = execFileSync('tar', ['-tvf', archive], { maxBuffer: 1 << 28 });
    }
    const links = listing.toString().split('\n').filter(line => line.startsWith('l'));
    if (links.length) fail(`${name} holds ${links.length} symlink(s), which break on other computers:\n    ${links.slice(0, 5).join('\n    ')}`);
    ok(`${name} holds no symlinks`);
}

/* ------------------------------------------------------------ inspecting */

function inspect(folder, spec, version, { installed }) {
    const must = relative => {
        if (!fs.existsSync(path.join(folder, relative))) fail(`${relative} is missing`);
    };

    for (const relative of [
        spec.starter,
        `runtime/${spec.node}`,
        'runtime/launcher.js',
        'runtime/LICENSE',
        'app/package.json',
        'app/index.js',
        'app/release/launcher.js',
        'app/node_modules/express/package.json',
        ...(spec.extra || []),
    ]) must(relative);
    if (!installed) must('README.txt');
    ok('every file a start needs is there');

    const shipped = JSON.parse(fs.readFileSync(path.join(folder, 'app', 'package.json'), 'utf8')).version;
    if (shipped !== version) fail(`the app inside is ${shipped}, not ${version}`);
    ok(`the app inside is ${version}`);

    // A user's own things must never come in a download, and nor must ours
    for (const relative of ['data', 'backups', 'app/data', 'app/.env', 'app/tests', 'app/dist', 'app/.github']) {
        if (fs.existsSync(path.join(folder, relative))) fail(`${relative} should not be in the download`);
    }
    ok('no data, secrets, or tests inside');

    const starter = fs.readFileSync(path.join(folder, spec.starter), 'latin1');
    if (spec.starter.endsWith('.bat')) {
        // cmd reads an LF-only .bat line by line wrongly: labels and ifs break
        if (/(^|[^\r])\n/.test(starter)) fail(`${spec.starter} has LF line endings; it needs CRLF`);
        ok(`${spec.starter} has CRLF line endings`);
    } else {
        if (starter.includes('\r')) fail(`${spec.starter} has CRLF line endings; /bin/sh cannot run it`);
        ok(`${spec.starter} has LF line endings`);
        if (process.platform !== 'win32') {
            for (const relative of [spec.starter, `runtime/${spec.node}`]) {
                if (!(fs.statSync(path.join(folder, relative)).mode & 0o111)) fail(`${relative} is not executable`);
            }
            ok(`${spec.starter} and node are executable`);
        }
    }
}

/* -------------------------------------------------------------- starting */

function freePort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.unref();
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            server.close(() => resolve(port));
        });
    });
}

function portOpen(port) {
    return new Promise(resolve => {
        const socket = net.connect(port, '127.0.0.1');
        socket.once('connect', () => { socket.destroy(); resolve(true); });
        socket.once('error', () => resolve(false));
    });
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Starts the double-click script, as a person would, on spare ports. */
function startStarter(folder, spec, ports) {
    const env = {};
    // Whatever Queueify settings this shell has (a test's, a dev's) must not
    // leak into the copy being checked.
    for (const [key, value] of Object.entries(process.env)) {
        if (!key.startsWith('QUEUEIFY_') && key !== 'SETUP_PORT') env[key] = value;
    }
    Object.assign(env, {
        SETUP_PORT: String(ports.setup),
        QUEUEIFY_WIDGET_PORT: String(ports.widget),
        QUEUEIFY_CANVAS_PORT: String(ports.canvas),
        QUEUEIFY_NO_BROWSER: '1',
        // A dead address: the check must not depend on, or be counted by, GitHub
        QUEUEIFY_UPDATE_FEED: 'http://127.0.0.1:9/latest.json',
    });

    const starter = path.join(folder, spec.starter);
    const child = process.platform === 'win32'
        // cmd /s strips one pair of quotes around the whole command, so the
        // path keeps its own: a space in the folder name is the point.
        ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `""${starter}""`], {
            cwd: folder, env, windowsVerbatimArguments: true, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
        })
        : spawn(starter, [], { cwd: folder, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });

    // The .bat pauses on a failure for somebody to read it; an empty stdin
    // lets that pause end instead of hanging the check.
    child.stdin.end();
    let output = '';
    const keep = chunk => { output = (output + chunk).slice(-20_000); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
    child.output = () => output;
    return child;
}

function stopTree(child) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
        if (process.platform === 'win32') {
            execFileSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
        } else {
            process.kill(-child.pid, 'SIGTERM');
        }
    } catch {
        // Already gone
    }
}

async function getJson(url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw new Error(`${url} answered ${res.status}`);
    return res.json();
}

async function run(folder, spec, version) {
    const ports = { setup: await freePort(), widget: await freePort(), canvas: await freePort() };
    const child = startStarter(folder, spec, ports);
    const dashboard = `http://127.0.0.1:${ports.setup}`;

    try {
        const deadline = Date.now() + START_TIMEOUT_MS;
        let status = null;
        let exited = null;
        child.exited.then(result => { exited = result; });

        while (!status) {
            if (exited) fail(`it stopped before the dashboard came up (exit ${exited.code ?? exited.signal})`);
            if (Date.now() > deadline) fail(`the dashboard did not come up within ${START_TIMEOUT_MS / 1000}s`);
            await wait(500);
            status = await getJson(`${dashboard}/api/update`).catch(() => null);
        }
        ok(`${spec.starter} started it, and the dashboard answers`);

        if (status.current !== version) fail(`the running app says ${status.current}, not ${version}`);
        if (status.release !== true) fail('the running app does not know it is a downloaded copy, so it cannot update itself');
        ok(`it runs ${version} as a downloaded copy, able to update itself`);

        const page = await fetch(dashboard, { signal: AbortSignal.timeout(4000) });
        const html = await page.text();
        if (!page.ok || !html.includes('<q-header')) fail(`the dashboard page did not load (${page.status})`);
        ok('the dashboard page loads');

        if (!fs.existsSync(path.join(folder, '.started'))) fail('it never told the launcher it started, so every update would roll back');
        if (!fs.existsSync(path.join(folder, 'data'))) fail('it did not make its data folder');
        ok('it made its data folder and told the launcher it started');
    } catch (err) {
        if (err instanceof CheckFailed) {
            console.error('\n  What it printed:\n');
            console.error(child.output().split('\n').map(line => `    ${line}`).join('\n'));
        }
        throw err;
    } finally {
        stopTree(child);
        // The dashboard's port coming free is the only sure sign it is gone
        for (let i = 0; i < 40 && await portOpen(ports.setup); i++) await wait(250);
        if (process.platform !== 'win32') {
            try { process.kill(-child.pid, 'SIGKILL'); } catch {}
        }
    }
}

/* ------------------------------------------------------------------ main */

async function verify(args = process.argv.slice(2)) {
    const platform = option(args, '--platform') || hostPlatform();
    const spec = PLATFORMS[platform];
    if (!spec) fail(`Unknown platform "${platform}". Known: ${Object.keys(PLATFORMS).join(', ')}`);
    const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
    const given = option(args, '--folder');
    const dist = path.resolve(option(args, '--dist') || path.join(ROOT, 'dist'));

    if (args.includes('--build')) {
        execFileSync(process.execPath, [path.join(__dirname, 'build.js'), '--platforms', platform, '--out', dist], { stdio: 'inherit' });
    }

    let scratch = null;
    let folder;
    if (given) {
        folder = path.resolve(given);
        console.log(`\nChecking the installed copy in ${folder}`);
    } else {
        const archive = path.join(dist, spec.archive);
        if (!fs.existsSync(archive)) fail(`${archive} does not exist. Build it first: node release/build.js --platforms ${platform}`);
        console.log(`\nChecking ${spec.archive}`);
        refuseLinks(archive);
        // The update package every platform downloads, when it was built too
        const update = path.join(dist, `queueify-app-${version}.tar.gz`);
        if (fs.existsSync(update)) refuseLinks(update);
        scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-verify-'));
        const into = path.join(scratch, 'My Stuff ünï');
        unpack(archive, into);
        folder = path.join(into, 'Queueify');
        if (!fs.existsSync(folder)) fail('the archive does not unpack to a Queueify folder');
        ok('it unpacks to a Queueify folder');
    }

    try {
        inspect(folder, spec, version, { installed: Boolean(given) });
        if (args.includes('--no-start')) {
            console.log(`  - not started: ${platform} cannot run here`);
        } else {
            await run(folder, spec, version);
        }
    } finally {
        // A just-killed process can hold files on Windows for a moment
        if (scratch) fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    }
    console.log(`\n${spec.archive} works.\n`);
}

if (require.main === module) {
    verify().catch(err => {
        console.error(`\n  ✗ ${err.message}\n`);
        console.error(err instanceof CheckFailed
            ? 'The download is broken. Do not release it.\n'
            : err.stack);
        process.exit(1);
    });
}

module.exports = { verify, PLATFORMS };

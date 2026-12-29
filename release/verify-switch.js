#!/usr/bin/env node
/**
 * Rehearses moving from a git copy to the desktop version, for real: a copy
 * of queueify started with node, its own switch endpoint, the installer,
 * and Queueify.bat in a window. Then once more with a desktop version that
 * cannot start, which has to end with the git copy running again.
 *
 *   node release/verify-switch.js                               on the Windows zip in dist/
 *   node release/verify-switch.js --setup dist/Queueify-Setup.exe   with the real installer
 *
 * The first leaves out the installer, because running it here would replace
 * the queueify somebody has installed. The release workflow does the second,
 * on a computer that has none. Everything else is the same in both.
 */
const assert = require('assert');
const crypto = require('crypto');
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');

const { fingerprint } = require('../services/switchHandoff');

const ROOT = path.join(__dirname, '..');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const ZIP = path.join(ROOT, 'dist', 'Queueify-windows-x64.zip');
const setupAt = process.argv.indexOf('--setup');
const SETUP = setupAt === -1 ? null : path.resolve(process.argv[setupAt + 1]);
const TAR = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const ok = message => console.log(`  ✓ ${message}`);

function freePort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer().on('error', reject);
        server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
    });
}

async function get(url, options) {
    const res = await fetch(url, { signal: AbortSignal.timeout(options ? 300000 : 15000), headers: { 'content-type': 'application/json' }, ...options });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error);
    return body;
}

async function until(what, check, seconds = 120) {
    const deadline = Date.now() + seconds * 1000;
    while (Date.now() < deadline) {
        const value = await Promise.resolve().then(check).catch(() => null);
        if (value) return value;
        await wait(500);
    }
    throw new Error(`Waited ${seconds}s for ${what}`);
}

const running = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

const CONSOLE = `Add-Type -Namespace W -Name C -MemberDefinition '
        [DllImport("kernel32.dll")] public static extern bool FreeConsole();
        [DllImport("kernel32.dll")] public static extern bool AttachConsole(uint pid);
        [DllImport("kernel32.dll")] public static extern bool GenerateConsoleCtrlEvent(uint e, uint g);
        [DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(IntPtr h, bool add);'`;

/**
 * Starts the git copy as a terminal would, listening to Ctrl+C. Whatever runs
 * this script may be ignoring it, and everything started from here would too.
 */
function startGitCopy(cwd, env) {
    const script = `${CONSOLE}
        [void][W.C]::SetConsoleCtrlHandler([IntPtr]::Zero, $false)
        & $env:REHEARSE_NODE index.js`;
    return spawn('powershell', ['-NoProfile', '-Command', script], { cwd, env: { ...env, REHEARSE_NODE: process.execPath }, stdio: 'ignore', windowsHide: true });
}

/** Presses Ctrl+C in the window a program runs in. */
function pressCtrlC(pid) {
    const script = `${CONSOLE}
        [void][W.C]::FreeConsole()
        if (-not [W.C]::AttachConsole(${pid})) { exit 3 }
        [void][W.C]::SetConsoleCtrlHandler([IntPtr]::Zero, $true)
        if (-not [W.C]::GenerateConsoleCtrlEvent(0, 0)) { exit 4 }
        Start-Sleep -Milliseconds 500`;
    execFileSync('powershell', ['-NoProfile', '-Command', script], { stdio: 'ignore', windowsHide: true });
}

/** Ends whatever was started from under a folder: windows, launchers, and copies. */
function stopUnder(folder) {
    const script = 'Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains($env:STOP_UNDER) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; exit 0';
    execFileSync('powershell', ['-NoProfile', '-Command', script], { env: { ...process.env, STOP_UNDER: folder }, stdio: 'ignore' });
}

async function rehearse(name, { broken = false, useSetup = false, own = false } = {}) {
    console.log(`\n${name}`);
    // The full spelling. GitHub's temp folder is under RUNNER~1, PowerShell starts
    // the git copy from runneradmin, and stopUnder() would not know them as one.
    const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-rehearse-')));
    const place = path.join(scratch, 'My Stuff ünï');
    const unpack = into => { fs.mkdirSync(into, { recursive: true }); execFileSync(TAR, ['-xf', ZIP, '-C', into]); return path.join(into, 'Queueify'); };
    const git = path.join(unpack(path.join(place, 'git')), 'app');
    const desktop = useSetup ? path.join(place, 'desktop', 'Queueify') : unpack(path.join(place, 'desktop'));

    const exe = useSetup ? fs.readFileSync(SETUP) : Buffer.from('not used');
    const sums = `${crypto.createHash('sha256').update(exe).digest('hex')}  Queueify-Setup.exe\n`;
    const server = http.createServer((req, res) => {
        if (req.url === '/latest.json') return res.end(JSON.stringify({ version: VERSION, url: 'app.tar.gz', sha256: 'a'.repeat(64), size: 1 }));
        if (req.url === '/SHA256SUMS.txt') return res.end(sums);
        if (req.url === '/Queueify-Setup.exe') return res.end(exe);
        res.writeHead(404).end();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

    const ports = [await freePort(), await freePort(), await freePort()];
    const data = path.join(git, 'data');
    fs.mkdirSync(path.join(data, 'themes', 'mine'), { recursive: true });
    fs.writeFileSync(path.join(data, 'rehearsal.txt'), 'from the git copy');
    fs.writeFileSync(path.join(data, 'themes', 'mine', 'note.txt'), 'ünï');
    fs.writeFileSync(path.join(data, '.env'), [
        `SETUP_PORT=${ports[0]}`, `QUEUEIFY_WIDGET_PORT=${ports[1]}`, `QUEUEIFY_CANVAS_PORT=${ports[2]}`,
        `QUEUEIFY_UPDATE_FEED=http://127.0.0.1:${server.address().port}/latest.json`, 'QUEUEIFY_NO_BROWSER=1', ''
    ].join('\n'));
    if (own) {
        fs.mkdirSync(path.join(desktop, 'data'), { recursive: true });
        fs.writeFileSync(path.join(desktop, 'data', '.env'), '# what the desktop version had\n');
    }
    // Whole enough to pass the checks, and stops as soon as it is started.
    if (broken) fs.writeFileSync(path.join(desktop, 'app', 'index.js'), 'console.error("broken on purpose"); process.exit(0);');

    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('QUEUEIFY_') && key !== 'SETUP_PORT'));
    env.QUEUEIFY_SWITCH_DIR = desktop;
    const child = startGitCopy(git, env);
    const page = `http://127.0.0.1:${ports[0]}`;

    try {
        const status = await until('the git copy to start', () => get(`${page}/api/switch`));
        assert.strictEqual(status.offered, true, `not offered: ${status.reason}`);
        ok('the git copy runs, and offers the switch');

        await get(`${page}/api/switch`, { method: 'POST', body: JSON.stringify({ keep: 'this' }) });
        ok(useSetup ? 'the installer ran, and the helper took over' : 'the helper took over');
        const before = fingerprint(data);
        await until('the git copy to close', () => !running(child.pid), 60);
        ok('the git copy closed');

        if (broken) {
            const back = await until('the git copy to come back', async () => { const now = await get(`${page}/api/switch`); return now.reason !== 'desktop' && now.result && now; }, 150);
            assert.match(back.result.error, /did not start/);
            ok(`the git copy is back, and says why: ${back.result.error}`);
            assert.strictEqual(fs.readFileSync(path.join(desktop, 'data', '.env'), 'utf8'), '# what the desktop version had\n');
            ok('the desktop version has its own data back');
            assert.strictEqual(fs.readFileSync(path.join(data, 'rehearsal.txt'), 'utf8'), 'from the git copy');
            return;
        }

        const up = await until('the desktop version to answer', async () => { const now = await get(`${page}/api/update`); return now.release && now; });
        assert.strictEqual(up.current, VERSION);
        assert.strictEqual(up.result.kind, 'switched');
        ok(`the desktop version ${up.current} answers at the same address`);
        for (const [file, hash] of before) assert.strictEqual(fingerprint(data).get(file), hash, file);
        ok('the git copy still has all its data, unchanged');
        for (const file of ['rehearsal.txt', path.join('themes', 'mine', 'note.txt'), '.env']) {
            assert.deepStrictEqual(fs.readFileSync(path.join(desktop, 'data', file)), fs.readFileSync(path.join(data, file)), file);
        }
        ok('the desktop version has the data');
        if (own) {
            assert.ok(fs.existsSync(path.join(up.result.backup, '.env')));
            ok('what the desktop version had is in backups');
        }
        const launcher = Number(fs.readFileSync(path.join(desktop, '.launcher.lock'), 'utf8'));
        pressCtrlC(launcher);
        await until('Ctrl+C to close it', () => !running(launcher), 20);
        ok('Ctrl+C in its window closes it');
    } finally {
        server.close();
        stopUnder(place);
        await wait(1000);
        fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    }
}

async function main() {
    if (process.platform !== 'win32') throw new Error('The switch is for Windows.');
    if (!fs.existsSync(ZIP)) throw new Error(`${ZIP} does not exist. Build it first: node release/build.js --platforms windows-x64`);
    await rehearse('Switching to the desktop version', { useSetup: Boolean(SETUP), own: true });
    await rehearse('Switching to one that cannot start', { broken: true, own: true });
    console.log('\nThe switch works.\n');
}

main().catch(err => {
    console.error(`\n  ✗ ${err.stack}\n`);
    process.exit(1);
});

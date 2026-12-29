/**
 * The part of moving from a git copy to the desktop version that happens
 * while neither is running. services/desktopSwitch.js starts it, as a program
 * of its own, once the desktop version is installed.
 *
 * It waits for the git copy to close, copies its data folder over, starts the
 * desktop version, and waits for that to answer. If any of it fails, it puts
 * the desktop version's own data back and starts the git copy again. It never
 * changes the git copy, with one exception: see giveLoginsBack.
 *
 * Built-in modules only: nothing here may depend on a package that is missing
 * from the copy being left behind.
 */
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const CLOSE_TIMEOUT_MS = 45000;
const START_TIMEOUT_MS = 90000;
const PORTS_TIMEOUT_MS = 10000;
// How long it may be without its launcher running before it counts as
// stopped: at first, when a virus scanner may still be reading it, and after.
const APPEAR_TIMEOUT_MS = 25000;
const GONE_TIMEOUT_MS = 4000;
// A virus scanner or a sync program can hold a fresh folder for a moment.
const RENAME_RETRY_MS = 20000;
// About this move, not part of what is moved.
const RESULT_FILE = 'switch-result.json';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

class SwitchFailed extends Error {}

function isRunning(pid) {
    if (!pid) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        return err.code === 'EPERM';
    }
}

/** The launcher of the desktop version, when it is running. It writes its pid down. */
function launcherPid(root) {
    try {
        const pid = Number(fs.readFileSync(path.join(root, '.launcher.lock'), 'utf8'));
        return isRunning(pid) ? pid : null;
    } catch {
        return null;
    }
}

function portBusy(port) {
    return new Promise(resolve => {
        const socket = net.connect(port, '127.0.0.1');
        const answer = busy => { socket.destroy(); resolve(busy); };
        socket.setTimeout(2000, () => answer(false));
        socket.once('connect', () => answer(true));
        socket.once('error', () => answer(false));
    });
}

async function until(check, timeoutMs, everyMs = 250) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        if (await check()) return true;
        if (Date.now() >= deadline) return false;
        await wait(everyMs);
    }
}

async function rename(from, to) {
    const deadline = Date.now() + RENAME_RETRY_MS;
    for (;;) {
        try {
            fs.renameSync(from, to);
            return;
        } catch (err) {
            if (!['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(err.code) || Date.now() >= deadline) throw err;
            await wait(250);
        }
    }
}

const remove = target => fs.rmSync(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });

/** Every file under a folder with a checksum of what is in it. */
function fingerprint(dir, inside = '') {
    const found = new Map();
    for (const name of fs.readdirSync(path.join(dir, inside)).sort()) {
        const relative = path.join(inside, name);
        if (relative === RESULT_FILE) continue;
        const full = path.join(dir, relative);
        if (fs.statSync(full).isDirectory()) {
            for (const [file, hash] of fingerprint(dir, relative)) found.set(file, hash);
        } else {
            found.set(relative, crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex'));
        }
    }
    return found;
}

/** A copy of the data folder that is known to be whole, or an error. */
function copyData(from, to) {
    remove(to);
    fs.cpSync(from, to, {
        recursive: true,
        // A linked theme folder arrives as the real thing: the link may not
        // work from the other place.
        dereference: true,
        filter: source => path.relative(from, source) !== RESULT_FILE
    });

    const before = fingerprint(from);
    const after = fingerprint(to);
    const wrong = [...before].filter(([file, hash]) => after.get(file) !== hash).map(([file]) => file);
    if (wrong.length || before.size !== after.size) {
        throw new SwitchFailed(`Your data did not copy over whole (${wrong[0] || 'extra files'}).`);
    }
    return before.size;
}

/** The names a .env file sets. Only the names: the values are not needed. */
function envNames(file) {
    try {
        return fs.readFileSync(file, 'utf8').split(/\r?\n/)
            .map(line => /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1])
            .filter(Boolean);
    } catch {
        return [];
    }
}

function envPort(file) {
    try {
        return Number(/^\s*SETUP_PORT\s*=\s*["']?(\d+)/m.exec(fs.readFileSync(file, 'utf8'))?.[1]) || null;
    } catch {
        return null;
    }
}

/**
 * This program was started by the git copy, which had loaded its .env. Handed
 * on, those values would beat the desktop version's own .env from then on, so
 * a login changed there would seem not to save.
 */
function cleanEnv(env, sourceEnvFile) {
    const loaded = new Set(envNames(sourceEnvFile));
    return Object.fromEntries(Object.entries(env)
        .filter(([key]) => !loaded.has(key) && !/^(QUEUEIFY_|npm_)/i.test(key)));
}

/**
 * Twitch and Spotify can swap a login for a new one when it is used, and the
 * old one then stops working. If the desktop version ran for a moment before
 * it was undone, the only working login is in its copy.
 */
function giveLoginsBack(from, to) {
    for (const name of ['twitch-token.json', 'spotify-token.json']) {
        try {
            const theirs = fs.readFileSync(path.join(from, name));
            JSON.parse(theirs);
            if (theirs.equals(fs.readFileSync(path.join(to, name)))) continue;
            fs.writeFileSync(path.join(to, `${name}.tmp`), theirs);
            fs.renameSync(path.join(to, `${name}.tmp`), path.join(to, name));
        } catch {
            // Not there, or not readable: the one the git copy has stays.
        }
    }
}

/** Opens a program in a window of its own, the way a double-click does. */
function openWindow(title, folder, command, env) {
    const child = spawn(process.env.ComSpec || 'cmd.exe',
        ['/d', '/s', '/c', `"start "${title}" /D "${folder}" ${command}"`],
        { cwd: folder, env, windowsVerbatimArguments: true, windowsHide: true, stdio: 'ignore' });
    return new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', code => (code ? reject(new SwitchFailed(`Windows would not open ${title} (${code}).`)) : resolve()));
    });
}

const system = {
    startDesktop: (job, env) => openWindow('queueify', job.root,
        `"${process.env.ComSpec || 'cmd.exe'}" /d /s /c ""${path.join(job.root, 'Queueify.bat')}""`, env),
    startSource: (job, env) => openWindow('queueify', job.sourceApp, `"${process.execPath}" "${job.sourceScript}"`, env),
    stopTree: pid => {
        try {
            execFileSync('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
        } catch {
            // Already gone.
        }
    },
    /** The version answering as a downloaded copy, or null. Not just anything on that port. */
    answering: async port => {
        try {
            // Longer than the update check inside it takes to give up offline.
            const res = await fetch(`http://127.0.0.1:${port}/api/update`, { signal: AbortSignal.timeout(15000) });
            const status = await res.json();
            return status.release === true ? status.current : null;
        } catch {
            return null;
        }
    }
};

/**
 * `job`: pid (the git copy), sourceApp, sourceScript, sourceData, root (the
 * desktop version), version, keep ('this' or 'desktop'), ports, stamp.
 *
 * Resolves to true when the desktop version is up, and false when the git
 * copy was started again instead.
 */
async function handOff(job, { env = process.env, log = () => {}, limits = {}, ...replaced } = {}) {
    const run = { ...system, ...replaced };
    const limit = { close: CLOSE_TIMEOUT_MS, start: START_TIMEOUT_MS, ports: PORTS_TIMEOUT_MS, appear: APPEAR_TIMEOUT_MS, gone: GONE_TIMEOUT_MS, ...limits };
    const data = path.join(job.root, 'data');
    const incoming = path.join(job.root, 'data.incoming');
    const aside = path.join(job.root, 'backups', `desktop-data-before-switch-${job.stamp}`);
    const result = path.join(job.root, 'update-result.json');
    const health = path.join(job.root, '.started');
    let movedAside = false;
    let copied = false;
    let started = false;

    try {
        log(`waiting for ${job.pid} to close`);
        if (!await until(() => !isRunning(job.pid), limit.close)) {
            // It was told to close and is stuck partway: no use to anybody.
            run.stopTree(job.pid);
            await until(() => !isRunning(job.pid), 5000);
            throw new SwitchFailed('queueify took too long to close.');
        }
        for (const port of job.ports) {
            if (!await until(async () => !await portBusy(port), limit.ports)) {
                throw new SwitchFailed('Another queueify is still running. Close its window first.');
            }
        }
        if (launcherPid(job.root)) throw new SwitchFailed('The desktop version was opened in the meantime. Close it first.');

        if (job.keep === 'this') {
            log('copying the data folder');
            const files = copyData(job.sourceData, incoming);
            log(`${files} files copied and compared`);
            if (fs.existsSync(data)) {
                fs.mkdirSync(path.dirname(aside), { recursive: true });
                await rename(data, aside);
                movedAside = true;
            }
            await rename(incoming, data);
            copied = true;
        }

        fs.rmSync(health, { force: true });
        // Before it starts, so the first page it shows already knows.
        fs.writeFileSync(result, JSON.stringify({
            kind: 'switched', to: job.version, from: job.sourceApp, kept: job.keep,
            backup: movedAside ? aside : null, at: new Date().toISOString()
        }, null, 2));

        const clean = cleanEnv(env, path.join(job.sourceData, '.env'));
        const port = Number(clean.SETUP_PORT) || envPort(path.join(data, '.env')) || 3002;
        // The page that asked for this is still open, waiting on the same
        // address. A second one is only wanted when the address changed.
        if (port === job.ports[0]) clean.QUEUEIFY_NO_BROWSER = '1';

        log(`starting the desktop version, expecting it on ${port}`);
        started = true;
        await run.startDesktop(job, clean);
        let version = null;
        let seen = false;
        let lastSeen = Date.now();
        const up = async () => {
            version = await run.answering(port);
            if (version) return true;
            if (launcherPid(job.root)) {
                seen = true;
                lastSeen = Date.now();
            } else if (Date.now() - lastSeen > (seen ? limit.gone : limit.appear)) {
                throw new SwitchFailed('The desktop version did not start.');
            }
            return false;
        };
        if (!await until(up, limit.start, 200)) {
            throw new SwitchFailed('The desktop version did not start.');
        }
        log(`${version} is up`);
        return true;
    } catch (err) {
        log(`failed: ${err.stack}`);
        const undo = [];
        const attempt = async (what, action) => {
            try { await action(); } catch (error) { undo.push(what); log(`could not ${what}: ${error.stack}`); }
        };

        if (started) {
            await attempt('stop the desktop version', async () => {
                const pid = launcherPid(job.root);
                if (pid) run.stopTree(pid);
                await until(() => !launcherPid(job.root), 10000);
            });
        }
        await attempt('clear the note about the move', () => fs.rmSync(result, { force: true }));
        await attempt('clear the copied data', () => remove(incoming));
        if (copied) {
            giveLoginsBack(data, job.sourceData);
            await attempt('take the copied data out', async () => {
                await rename(data, incoming);
                remove(incoming);
            });
        }
        if (movedAside && !fs.existsSync(data)) await attempt('put the desktop data back', () => rename(aside, data));

        const why = err instanceof SwitchFailed ? err.message
            : err.code === 'ENOSPC' ? 'There is not enough free disk space.'
                : `Something went wrong (${err.code || err.message}).`;
        await attempt('write down what happened', () => fs.writeFileSync(path.join(job.sourceData, RESULT_FILE), JSON.stringify({
            kind: 'failed', error: why, at: new Date().toISOString(),
            // Only when the desktop data is not where it belongs.
            backup: movedAside && fs.existsSync(aside) ? aside : null
        }, null, 2)));
        await attempt('start the git copy again', () => run.startSource(job, sourceEnv(env, path.join(job.sourceData, '.env'))));
        return false;
    }
}

/** The git copy starts with what it had, and reads its own .env again. Its page is still open. */
function sourceEnv(env, envFile) {
    const loaded = new Set(envNames(envFile));
    return {
        ...Object.fromEntries(Object.entries(env).filter(([key]) => !loaded.has(key) && !/^npm_/i.test(key))),
        QUEUEIFY_NO_BROWSER: '1'
    };
}

async function main() {
    const work = path.resolve(process.argv[2]);
    const job = JSON.parse(fs.readFileSync(path.join(work, 'job.json'), 'utf8'));
    const log = line => {
        try { fs.appendFileSync(path.join(work, 'switch.log'), `${new Date().toISOString()} ${line}\n`); } catch { /* only a log */ }
    };
    // desktopSwitch closes the git copy only after it has seen this.
    fs.writeFileSync(path.join(work, 'ready'), String(process.pid));

    if (!await handOff(job, { log })) return;   // The log stays, to see what went wrong.
    // Windows will not delete the folder a program is in.
    process.chdir(path.dirname(work));
    try { remove(work); } catch { /* Clutter in the temp folder, and nothing more. */ }
}

if (require.main === module) {
    main().catch(err => {
        console.error(err);
        process.exitCode = 1;
    });
}

module.exports = { handOff, copyData, fingerprint, cleanEnv, giveLoginsBack, launcherPid, portBusy, isRunning, RESULT_FILE };

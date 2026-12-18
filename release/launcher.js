#!/usr/bin/env node
/**
 * Starts a downloaded Queueify, and swaps in updates while nothing is running.
 *
 * A release is one folder:
 *
 *   Queueify.bat       what the streamer double-clicks (.command on a Mac)
 *   runtime/           Node itself, and this file
 *   app/               Queueify - replaced whole by an update
 *   data/              the streamer's logins, settings and themes - never touched
 *
 * The app downloads an update into app.new beside itself and exits with
 * UPDATE_EXIT_CODE (services/updater.js). This file then renames app to
 * app.old and app.new to app, and starts it again. The swap is done here, by
 * a process that is not running from app/, because Windows will not rename a
 * folder a running program is using - and because two renames can be resumed
 * after a crash, where overwriting files one by one cannot.
 *
 * If the new version stops before it has even loaded, it is renamed out of
 * the way and app.old comes back. data/ is not touched either way; the
 * updater backed it up before any of this started.
 *
 * Built-in modules only, and kept small: this is the one file an update
 * cannot fix if it is broken, so it is replaced only after the version that
 * shipped it has started (see syncLauncherFiles).
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const UPDATE_EXIT_CODE = 75;
// Windows refuses a folder rename while anything has a file in it open. A
// virus scanner reading the freshly unpacked node_modules is the usual one,
// and it lets go within seconds. OneDrive can take longer.
const RENAME_RETRY_MS = 20000;
const HEALTH_POLL_MS = 500;
// Shipped in app/release/, installed at these places in the folder. The
// launcher sits in runtime/ rather than beside the start script because
// Windows hides extensions, and double-clicking a .js file there runs it with
// Windows Script Host - an error box, not Queueify.
const LAUNCHER_FILES = {
    'launcher.js': path.join('runtime', 'launcher.js'),
    'Queueify.bat': 'Queueify.bat',
    'Queueify.command': 'Queueify.command',
    'start.sh': 'start.sh'
};

function layout(root) {
    return {
        root,
        app: path.join(root, 'app'),
        staged: path.join(root, 'app.new'),
        partial: path.join(root, 'app.new.partial'),
        old: path.join(root, 'app.old'),
        failed: path.join(root, 'app.failed'),
        data: path.join(root, 'data'),
        pending: path.join(root, '.update-pending.json'),
        health: path.join(root, '.started'),
        lock: path.join(root, '.launcher.lock'),
        result: path.join(root, 'update-result.json')
    };
}

function exists(file) {
    return fs.existsSync(file);
}

function sleep(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function renameRetrying(from, to, { retryMs = RENAME_RETRY_MS, rename = fs.renameSync } = {}) {
    const deadline = Date.now() + retryMs;
    for (;;) {
        try {
            rename(from, to);
            return;
        } catch (err) {
            if (!['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(err.code) || Date.now() >= deadline) throw err;
            sleep(250);
        }
    }
}

function versionOf(dir) {
    try {
        return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version || null;
    } catch {
        return null;
    }
}

function isComplete(dir) {
    return exists(path.join(dir, '.queueify-complete')) && exists(path.join(dir, 'index.js'));
}

function readJson(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return null;
    }
}

function writeJson(file, value) {
    const temp = `${file}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(value, null, 2));
    fs.renameSync(temp, file);
}

function removeQuietly(target) {
    try {
        fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
        // Clutter, not damage: it is retried on the next start.
    }
}

/**
 * Puts the folders right after anything that was interrupted - a closed
 * terminal, a crash, a power cut - at any point of an update. Safe to run on
 * every start, and a no-op when there is nothing to fix.
 */
function recover(root, options) {
    const p = layout(root);

    // An unpack that never finished. The updater only renames a whole,
    // checked copy to app.new, so this was never going to be swapped in.
    removeQuietly(p.partial);
    removeQuietly(p.failed);

    if (!exists(p.app)) {
        if (isComplete(p.staged)) {
            // Stopped between the two renames of a swap: finish it.
            renameRetrying(p.staged, p.app, options);
        } else if (exists(p.old)) {
            // Stopped partway through putting the old version back.
            renameRetrying(p.old, p.app, options);
        } else {
            throw new Error(`The app folder is missing from ${root}. Download Queueify again and copy your data folder into it.`);
        }
    }

    if (exists(p.staged) && !isComplete(p.staged)) removeQuietly(p.staged);

    // A pending check that no longer describes what is in app/ - left by an
    // interrupted swap that was then put back.
    const pending = readJson(p.pending);
    if (pending && versionOf(p.app) !== pending.to) fs.rmSync(p.pending, { force: true });
}

/**
 * Swaps a staged update in. The pending note is written first, so however
 * this is interrupted, the next start knows the version in app/ is still on
 * probation.
 */
function applyStaged(root, options) {
    const p = layout(root);
    if (!isComplete(p.staged)) return null;

    const from = versionOf(p.app);
    const to = versionOf(p.staged);

    writeJson(p.pending, { from, to, at: new Date().toISOString() });

    removeQuietly(p.old);
    if (exists(p.old)) {
        // Something is holding the previous backup open. Better to keep
        // running the version we have than to swap without a way back.
        fs.rmSync(p.pending, { force: true });
        throw new Error(`Could not clear ${p.old} to make room for the update.`);
    }

    renameRetrying(p.app, p.old, options);

    try {
        renameRetrying(p.staged, p.app, options);
    } catch (err) {
        renameRetrying(p.old, p.app, options);
        fs.rmSync(p.pending, { force: true });
        throw err;
    }

    return { from, to };
}

/** The new version could not start: put the one before it back. */
function rollBack(root, options) {
    const p = layout(root);
    if (!exists(p.old)) return false;

    removeQuietly(p.failed);
    renameRetrying(p.app, p.failed, options);
    renameRetrying(p.old, p.app, options);
    removeQuietly(p.failed);
    return true;
}

/**
 * Copies the launcher and start scripts a new version shipped over the ones
 * at the top of the folder. Only once that version has started, so a broken
 * launcher can never be installed by the update that would need it to roll
 * back. Each file is written beside its target and renamed over it; a script
 * that is running keeps reading the copy it opened.
 */
function syncLauncherFiles(root) {
    const p = layout(root);

    for (const [name, place] of Object.entries(LAUNCHER_FILES)) {
        const source = path.join(p.app, 'release', name);
        const target = path.join(root, place);

        // Only the ones this platform's download has: a Windows folder does
        // not grow a .command file.
        if (!exists(source) || !exists(target)) continue;

        try {
            const next = fs.readFileSync(source);
            if (next.equals(fs.readFileSync(target))) continue;

            const temp = `${target}.new`;
            fs.writeFileSync(temp, next, { mode: 0o755 });
            fs.renameSync(temp, target);
        } catch (err) {
            console.warn(`Could not update ${name}: ${err.message}`);
        }
    }
}

/**
 * One launcher per folder. Two would both try to swap the same folders, and
 * a second copy of the bot fails to start - which, straight after an update,
 * would read as the update failing.
 */
function takeLock(root) {
    const { lock } = layout(root);

    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
            return () => fs.rmSync(lock, { force: true });
        } catch (err) {
            if (err.code !== 'EEXIST') throw err;

            const pid = Number(fs.readFileSync(lock, 'utf8'));
            if (pid && pid !== process.pid && isRunning(pid)) return null;

            // Left by a launcher that did not get to clean up.
            fs.rmSync(lock, { force: true });
        }
    }

    return null;
}

function isRunning(pid) {
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        return err.code === 'EPERM';
    }
}

function startApp(root, { nodePath = process.execPath, stdio = 'inherit', extraEnv = {} } = {}) {
    const p = layout(root);

    return spawn(nodePath, [path.join(p.app, 'index.js')], {
        cwd: p.app,
        stdio,
        env: {
            ...process.env,
            ...extraEnv,
            QUEUEIFY_INSTALL_DIR: root,
            QUEUEIFY_DATA_DIR: p.data,
            QUEUEIFY_HEALTH_FILE: p.health
        }
    });
}

/**
 * Runs the app until it stops for a reason other than an update. Resolves
 * with the exit code the launcher should exit with.
 */
async function run(root, options = {}) {
    const p = layout(root);
    const log = options.log || (message => console.log(message));
    let stopping = false;

    const onSignal = () => { stopping = true; };
    // Ctrl+C reaches the app too - it shares the terminal - and the app stops
    // itself cleanly. The launcher just waits for it rather than dying first
    // and leaving the app behind.
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, onSignal);

    try {
        for (;;) {
            recover(root, options);

            let swapped = null;
            try {
                swapped = applyStaged(root, options);
            } catch (err) {
                // applyStaged has already put the current version back. Run
                // it: a bot that starts beats an update that might, and the
                // staged copy is tried again next time.
                log(`Could not install the update yet (${err.code || err.message}). Starting ${versionOf(p.app)} as it is; it will try again next time.`);
            }
            if (swapped) log(`Updating Queueify from ${swapped.from} to ${swapped.to}...`);

            const pending = readJson(p.pending);
            fs.rmSync(p.health, { force: true });

            const child = startApp(root, options);
            let confirmed = false;

            const confirm = () => {
                if (confirmed || !pending) return;
                let started = null;
                try {
                    started = fs.readFileSync(p.health, 'utf8').trim();
                } catch {
                    return;
                }
                if (started !== pending.to) return;

                confirmed = true;
                fs.rmSync(p.pending, { force: true });
                writeJson(p.result, { kind: 'updated', from: pending.from, to: pending.to, at: new Date().toISOString() });
                syncLauncherFiles(root);
            };

            const timer = pending ? setInterval(confirm, HEALTH_POLL_MS) : null;
            const { code, signal } = await new Promise(resolve => {
                child.on('exit', (exitCode, exitSignal) => resolve({ code: exitCode, signal: exitSignal }));
                child.on('error', err => resolve({ code: 1, signal: null, error: err }));
            });
            if (timer) clearInterval(timer);
            confirm();

            if (code === UPDATE_EXIT_CODE && !stopping) continue;

            // Stopped by a signal or by Ctrl+C is somebody closing it, not a
            // failed update - even if it happened during startup.
            const failedToStart = pending && !confirmed && !stopping && !signal && code !== 0;

            if (failedToStart && rollBack(root, options)) {
                fs.rmSync(p.pending, { force: true });
                writeJson(p.result, {
                    kind: 'rolled-back',
                    version: pending.to,
                    from: pending.from,
                    code,
                    at: new Date().toISOString()
                });
                log('');
                log(`Queueify ${pending.to} could not start, so ${pending.from} has been put back. Nothing in your data folder was changed.`);
                log('');
                continue;
            }

            return code ?? 0;
        }
    } finally {
        for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.off(signal, onSignal);
    }
}

async function main() {
    const root = path.join(__dirname, '..');
    const release = takeLock(root);

    if (!release) {
        console.error('');
        console.error('  Queueify is already running in another window.');
        console.error('');
        process.exitCode = 1;
        return;
    }

    try {
        process.exitCode = await run(root);
    } catch (err) {
        console.error('');
        console.error(`  Queueify could not start: ${err.message}`);
        console.error('');
        process.exitCode = 1;
    } finally {
        release();
    }
}

if (require.main === module) main();

module.exports = {
    UPDATE_EXIT_CODE,
    LAUNCHER_FILES,
    layout,
    recover,
    applyStaged,
    rollBack,
    syncLauncherFiles,
    takeLock,
    run,
    versionOf
};

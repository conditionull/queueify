/**
 * Moving from a git copy to the desktop version, in one click. Windows only:
 * it is the one with an installer, and so with one known place to move to.
 *
 * Everything slow or likely to fail happens here, while the git copy keeps
 * running as if nothing were going on: the download, its checksum, and the
 * install. Only then does it close and leave the rest - the data folder, and
 * starting the desktop version - to services/switchHandoff.js, which puts
 * everything back if that fails.
 *
 * The git copy is left as it is, so there is always a way back.
 */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync, spawn } = require('child_process');

const paths = require('../core/paths');
const updater = require('./updater');
const { getLiveValue } = require('../config/liveEnv');
const { launcherPid, portBusy, RESULT_FILE } = require('./switchHandoff');

const { UpdateError } = updater;

const INSTALLER = 'Queueify-Setup.exe';
// The AppId in release/queueify.iss, as Windows lists it.
const UNINSTALL_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{6C1F2E8A-9B4D-4F1E-A6B2-51D0C3E7A9F4}_is1';
const INSTALL_TIMEOUT_MS = 5 * 60 * 1000;
const READY_TIMEOUT_MS = 15000;
const TURN_TIMEOUT_MS = 15000;
const SUMS_TIMEOUT_MS = 10000;
// The installer, what it unpacks to, and room to spare.
const SPACE_NEEDED = 600 * 1024 * 1024;

let progress = { phase: 'idle' };

/* ------------------------------------------------------- where it goes */

let installedAt;

/** Where Windows says the desktop version is, or where the installer puts it. */
function targetDir() {
    if (process.env.QUEUEIFY_SWITCH_DIR) return path.resolve(process.env.QUEUEIFY_SWITCH_DIR);
    if (installedAt === undefined || progress.phase === 'idle') installedAt = registeredDir();
    return installedAt || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'Queueify');
}

function registeredDir() {
    try {
        // Its answer is in the console's old code page unless asked otherwise,
        // which turns an accent in a user name into a different letter. A
        // folder that is not there is then ignored rather than created.
        const answer = execFileSync('reg', ['query', UNINSTALL_KEY, '/v', 'InstallLocation'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
        const dir = /InstallLocation\s+REG_SZ\s+(.+)/.exec(answer)?.[1].trim();
        return dir && fs.existsSync(dir) ? path.resolve(dir) : null;
    } catch {
        return null;
    }
}

function versionIn(root) {
    try {
        return JSON.parse(fs.readFileSync(path.join(root, 'app', 'package.json'), 'utf8')).version || null;
    } catch {
        return null;
    }
}

/** Throws when what the installer left is not a queueify that can start. */
function verifyInstalled(root, version) {
    updater.verifyUnpacked(path.join(root, 'app'), version);
    for (const file of ['Queueify.bat', path.join('runtime', 'node.exe'), path.join('runtime', 'launcher.js')]) {
        if (!fs.existsSync(path.join(root, file))) throw new UpdateError('The desktop version is missing files.', 'bad_contents');
    }
}

/**
 * Whether the desktop version has been used, and when last. A folder it only
 * made by being opened once is nobody's data.
 */
function desktopData(root) {
    const data = path.join(root, 'data');
    let names = [];
    try {
        names = fs.readdirSync(data);
    } catch {
        return { has: false, lastUsed: null };
    }

    const has = names.some(name => name === '.env' || name.endsWith('-token.json') || /^queue-history/.test(name))
        || (names.includes('themes') && fs.readdirSync(path.join(data, 'themes')).length > 0);
    if (!has) return { has: false, lastUsed: null };

    const times = names.map(name => {
        try { return fs.statSync(path.join(data, name)).mtimeMs; } catch { return 0; }
    });
    return { has: true, lastUsed: new Date(Math.max(...times)).toISOString() };
}

/* -------------------------------------------------------------- status */

const resultFile = () => paths.dataFile(RESULT_FILE);

function readResult() {
    try {
        return JSON.parse(fs.readFileSync(resultFile(), 'utf8'));
    } catch {
        return null;
    }
}

function clearResult() {
    fs.rmSync(resultFile(), { force: true });
    if (progress.phase === 'failed') progress = { phase: 'idle' };
}

/** Why it is not on offer, or null when it is. */
function whyNot(feed) {
    if (system.platform !== 'win32') return 'platform';
    if (updater.installDir()) return 'desktop';
    if (!feed) return 'offline';
    // An older version may not understand what a newer one saved.
    if (updater.compareVersions(feed.version, updater.currentVersion()) < 0) return 'newer';
    return null;
}

/** Everything the dashboard needs to offer it. Never throws. */
async function getStatus() {
    let feed = null;
    if (system.platform === 'win32' && !updater.installDir()) feed = await updater.fetchFeed().catch(() => null);

    const reason = whyNot(feed);
    const status = { offered: !reason, reason, ...progress, result: updater.installDir() ? null : readResult() };
    if (!reason) {
        const root = targetDir();
        const { has, lastUsed } = desktopData(root);
        Object.assign(status, { version: feed.version, root, desktop: { installed: versionIn(root), has, lastUsed } });
    }
    return status;
}

/* ---------------------------------------------------------- installing */

/** The installer's address and checksum, from beside the release it belongs to. */
async function findInstaller(feed) {
    const beside = name => new URL(name, feed.url).href;
    let sums;
    try {
        const res = await fetch(beside('SHA256SUMS.txt'), { signal: AbortSignal.timeout(SUMS_TIMEOUT_MS) });
        if (!res.ok) throw new Error(String(res.status));
        sums = await res.text();
    } catch {
        throw new UpdateError('Could not reach the download. Is this computer online?', 'download_failed');
    }

    const line = sums.split(/\r?\n/).map(text => /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(text.trim())).find(match => match?.[2] === INSTALLER);
    if (!line) throw new UpdateError('This release has no Windows installer.', 'bad_feed');
    return { url: beside(INSTALLER), sha256: line[1].toLowerCase() };
}

function enoughSpace(dir) {
    let at = dir;
    while (!fs.existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
    try {
        const { bavail, bsize } = fs.statfsSync(at);
        return bavail * bsize >= SPACE_NEEDED;
    } catch {
        return true;   // Not known is not a reason to refuse: the copy itself still checks.
    }
}

/** Runs the installer without its windows. It puts nothing in the data folder. */
function runInstaller(file, root) {
    return new Promise((resolve, reject) => {
        const failed = why => reject(new UpdateError(`The installer did not finish (${why}). You can run it yourself from the download page instead.`, 'install_failed'));
        execFile(file, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/DIR=${root}`], { timeout: INSTALL_TIMEOUT_MS, windowsHide: true }, err => {
            if (!err) return resolve();
            if (err.killed) return failed('it took too long');
            // Not a number is Windows refusing to start it: an antivirus, or a policy.
            failed(typeof err.code === 'number' ? `code ${err.code}` : 'Windows blocked it');
        });
    });
}

/* ---------------------------------------------------------- the switch */

let system = { platform: process.platform, runInstaller, enoughSpace, startHelper, takeTurn, stop: code => require('../core/lifecycle').stop(code) };

/**
 * Holds back the next song request, and waits for one going in to finish, so
 * none is half in when this closes. Resolves to a function that lets them on.
 */
async function takeTurn() {
    // Only the bot takes requests, not the setup page on its own.
    if (path.basename(require.main?.filename || '') !== 'index.js') return () => {};

    const turn = require('./syncQueue').takeTurn(require('../core/state'));
    let timer;
    const late = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new UpdateError('A song request is still going in. Try again in a moment.', 'busy')), TURN_TIMEOUT_MS);
    });
    try {
        return (await Promise.race([turn, late])).placed;
    } catch (err) {
        // Its turn may still come. Nobody is waiting for it any more.
        turn.then(({ placed }) => placed(), () => {});
        throw err;
    } finally {
        clearTimeout(timer);
    }
}

/** Starts the program that takes over, and waits to hear it is running. */
async function startHelper(work) {
    // Through cmd, and not detached. Windows makes a detached program ignore
    // Ctrl+C, and so does every program it opens: Ctrl+C did nothing in the
    // desktop version's window. Node ends the cmd along with this copy, but
    // what cmd started lives on, in a hidden window of its own.
    const helper = spawn(process.env.ComSpec || 'cmd.exe',
        ['/d', '/s', '/c', `""${process.execPath}" "${path.join(__dirname, 'switchHandoff.js')}" "${work}""`], {
            // Not in the git folder: nothing should be held open there.
            cwd: work, windowsVerbatimArguments: true, windowsHide: true, stdio: 'ignore'
        });
    let gone = null;
    helper.once('error', err => { gone = err.message; });
    helper.once('exit', code => { gone = `code ${code}`; });

    const deadline = Date.now() + READY_TIMEOUT_MS;
    while (!fs.existsSync(path.join(work, 'ready'))) {
        if (gone || Date.now() > deadline) {
            // All of it: a helper that got going later would end this copy.
            if (!gone) spawn('taskkill', ['/pid', String(helper.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
            throw new UpdateError(`The move could not start (${gone || 'no answer'}).`, 'helper_failed');
        }
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    helper.unref();
}

function samePlace(a, b) {
    const inside = path.relative(path.resolve(a).toLowerCase(), path.resolve(b).toLowerCase());
    return !inside || (!inside.startsWith('..') && !path.isAbsolute(inside));
}

/**
 * `keep` is whose data to go on with when the desktop version has its own:
 * 'this' copy's, or 'desktop'. Without it, that is refused with the code
 * 'choose'. Resolves once the helper has taken over; this copy closes just
 * after, so the page has a moment to hear it.
 */
async function switchToDesktop({ keep } = {}) {
    if (!['idle', 'failed'].includes(progress.phase)) throw new UpdateError('The switch is already under way.', 'busy');

    progress = { phase: 'checking' };
    let work = null;
    let release = null;

    try {
        const feed = await updater.fetchFeed({ force: true });
        const reason = whyNot(feed);
        if (reason) {
            throw new UpdateError({
                platform: 'Switching in one click only works on Windows.',
                desktop: 'This is the desktop version already.',
                offline: 'No release was found.',
                newer: 'This copy is newer than the newest release. Try again after the next one.'
            }[reason], reason);
        }

        const root = targetDir();
        if (samePlace(root, paths.APP_DIR) || samePlace(paths.APP_DIR, root)) {
            throw new UpdateError('This copy is in the folder the desktop version goes in. Move it somewhere else first.', 'same_folder');
        }
        if (launcherPid(root)) throw new UpdateError('The desktop version is open. Close it first.', 'running');

        const own = desktopData(root);
        if (own.has && !['this', 'desktop'].includes(keep)) {
            throw new UpdateError('The desktop version has data of its own. Choose which to keep.', 'choose');
        }

        // The setup page can run on its own beside the bot. Closing only the
        // page would leave the bot holding what the desktop version needs.
        const widgetPort = Number(getLiveValue('QUEUEIFY_WIDGET_PORT')) || 3001;
        if (path.basename(require.main?.filename || '') === 'setup.js' && await portBusy(widgetPort)) {
            throw new UpdateError('queueify is running in another window. Close that one first.', 'running');
        }

        work = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-switch-'));

        // Already there from an earlier try, or installed by hand.
        const installed = versionIn(root);
        let ready = Boolean(installed) && updater.compareVersions(installed, feed.version) >= 0;
        if (ready) {
            try { verifyInstalled(root, installed); } catch { ready = false; }
        }

        if (!ready) {
            if (!system.enoughSpace(root)) throw new UpdateError('There is not enough free disk space.', 'disk_full');

            const installer = await findInstaller(feed);
            const file = path.join(work, INSTALLER);
            progress = { phase: 'downloading', received: 0, total: 0 };
            await updater.download(installer, file, (received, total) => Object.assign(progress, { received, total }));

            // Opened while that was going on?
            if (launcherPid(root)) throw new UpdateError('The desktop version is open. Close it first.', 'running');
            progress = { phase: 'installing' };
            await system.runInstaller(file, root);
            verifyInstalled(root, feed.version);
            fs.rmSync(file, { force: true });
        }

        progress = { phase: 'moving' };
        clearResult();
        release = await system.takeTurn();
        fs.writeFileSync(path.join(work, 'job.json'), JSON.stringify({
            pid: process.pid,
            sourceApp: paths.APP_DIR,
            sourceScript: require.main?.filename || path.join(paths.APP_DIR, 'index.js'),
            sourceData: paths.dataDir(),
            root,
            version: versionIn(root),
            keep: own.has ? keep : 'this',
            ports: [Number(process.env.SETUP_PORT) || 3002, widgetPort],
            stamp: `${new Date().toISOString().slice(0, 10)}-${crypto.randomBytes(3).toString('hex')}`
        }));
        await system.startHelper(work);
    } catch (err) {
        release?.();
        if (work) fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        // A question, not a failure.
        progress = err.code === 'choose' ? { phase: 'idle' }
            : { phase: 'failed', error: err instanceof UpdateError ? err.message : err.code === 'ENOSPC' ? 'There is not enough free disk space.' : `Something went wrong (${err.code || err.message}).` };
        throw err instanceof UpdateError ? err : new UpdateError(progress.error, 'failed');
    }

    setTimeout(() => {
        // The helper ends this copy if it cannot end itself.
        Promise.resolve(system.stop(0)).catch(err => console.error('Closing for the switch:', err.message));
    }, 1500);
    return { ...progress };
}

/** Partway through a switch: not a moment to stop. */
function isBusy() {
    return !['idle', 'failed'].includes(progress.phase);
}

/** Lets a test stand in for the parts that need Windows. Returns the real ones. */
function replaceForTests(parts) {
    const real = system;
    system = { ...system, ...parts };
    progress = { phase: 'idle' };
    return real;
}

module.exports = { getStatus, switchToDesktop, clearResult, isBusy, targetDir, desktopData, replaceForTests };

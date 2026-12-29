const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

/**
 * One-click updates for a downloaded release.
 *
 * A release is laid out as runtime/ (Node), app/ (this code), data/ (the
 * streamer's) and a launcher beside them - see release/launcher.js. The
 * launcher tells the app where that folder is through QUEUEIFY_INSTALL_DIR. A
 * git checkout has no such folder, updates with git pull, and gets none of
 * this: installDir() is null and every entry point here says so.
 *
 * Installing never touches the running app. It downloads the new version,
 * checks it against the checksum the release published, unpacks it beside
 * the app as app.new, backs up data/, and only then stops the bot with
 * UPDATE_EXIT_CODE. The launcher does the swap while nothing is running, and
 * puts the old version back if the new one cannot start. Any failure before
 * that point leaves the install exactly as it was.
 */

const UPDATE_EXIT_CODE = 75;
// latest.json is published with every release. "releases/latest/download" is
// GitHub's fixed address for the newest release's files, so this never
// changes - and it is a plain download, not the rate-limited API.
const DEFAULT_FEED = 'https://github.com/conditionull/queueify/releases/latest/download/latest.json';
const FEED_CACHE_MS = 10 * 60 * 1000;
const FEED_TIMEOUT_MS = 10000;
// No byte for this long and the download is given up, rather than hanging the
// dashboard on "Downloading" forever over a dead connection.
const STALL_TIMEOUT_MS = Number(process.env.QUEUEIFY_UPDATE_STALL_MS) || 30000;
const BACKUPS_KEPT = 3;
// Far over any release, for a file whose size the release does not state.
const LARGEST_UNSIZED = 500 * 1024 * 1024;

let feedCache = null;
let install = { phase: 'idle' };

function installDir() {
    return process.env.QUEUEIFY_INSTALL_DIR ? path.resolve(process.env.QUEUEIFY_INSTALL_DIR) : null;
}

function feedUrl() {
    return process.env.QUEUEIFY_UPDATE_FEED || DEFAULT_FEED;
}

function currentVersion() {
    return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version;
}

function compareVersions(a, b) {
    const parse = version => String(version).split('.').map(part => Number(part.replace(/[^0-9]/g, '')) || 0);
    const left = parse(a);
    const right = parse(b);

    for (let i = 0; i < Math.max(left.length, right.length); i++) {
        const diff = (left[i] || 0) - (right[i] || 0);
        if (diff) return Math.sign(diff);
    }
    return 0;
}

function layout(root = installDir()) {
    return {
        root,
        app: path.join(root, 'app'),
        staged: path.join(root, 'app.new'),
        partial: path.join(root, 'app.new.partial'),
        archive: path.join(root, 'update-download.tar.gz'),
        data: path.join(root, 'data'),
        backups: path.join(root, 'backups'),
        result: path.join(root, 'update-result.json')
    };
}

class UpdateError extends Error {
    constructor(message, code) {
        super(message);
        this.code = code;
    }
}

/* ------------------------------------------------------------------ feed */

/**
 * The feed is checked rather than trusted: it decides what gets downloaded
 * and run, so anything malformed is refused instead of half-used.
 */
function readFeed(raw, base) {
    if (!raw || typeof raw !== 'object') throw new UpdateError('The update feed is not readable.', 'bad_feed');

    const { version, url, sha256, size } = raw;

    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
        throw new UpdateError('The update feed names no version.', 'bad_feed');
    }
    if (typeof url !== 'string' || !url) throw new UpdateError('The update feed has no download.', 'bad_feed');
    if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(sha256)) {
        throw new UpdateError('The update feed has no checksum.', 'bad_feed');
    }
    if (!Number.isInteger(size) || size <= 0) throw new UpdateError('The update feed has no size.', 'bad_feed');

    const resolved = new URL(url, base);
    if (resolved.protocol !== 'https:' && !isLoopback(resolved)) {
        throw new UpdateError('The update feed points somewhere insecure.', 'bad_feed');
    }

    return {
        version,
        url: resolved.href,
        sha256: sha256.toLowerCase(),
        size,
        minNode: Number.isInteger(raw.minNode) ? raw.minNode : null,
        // Changelog sections, newest first, for the versions in this release
        // and a few before it - the dashboard shows the ones you are missing.
        changes: Array.isArray(raw.changes)
            ? raw.changes.filter(item => item && typeof item.version === 'string' && typeof item.markdown === 'string')
            : []
    };
}

// http is only accepted from this computer, which is how the tests (and a
// rehearsal of an update) serve a release without a certificate.
function isLoopback(url) {
    return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
}

async function fetchFeed({ force = false } = {}) {
    if (!force && feedCache && Date.now() - feedCache.at < FEED_CACHE_MS) return feedCache.feed;

    const url = feedUrl();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FEED_TIMEOUT_MS);

    try {
        const res = await fetch(url, { signal: controller.signal, headers: { accept: 'application/json' } });
        // No release published yet is a normal state, not an error to show.
        if (res.status === 404) return null;
        if (!res.ok) throw new UpdateError(`Could not check for updates (GitHub answered ${res.status}).`, 'feed_unreachable');

        const feed = readFeed(await res.json(), res.url || url);
        feedCache = { at: Date.now(), feed };
        return feed;
    } catch (err) {
        if (err instanceof UpdateError) throw err;
        throw new UpdateError('Could not check for updates. Is this computer online?', 'feed_unreachable');
    } finally {
        clearTimeout(timer);
    }
}

/* ---------------------------------------------------------------- status */

function readResult(root) {
    try {
        return JSON.parse(fs.readFileSync(layout(root).result, 'utf8'));
    } catch {
        return null;
    }
}

function clearResult() {
    const root = installDir();
    if (root) fs.rmSync(layout(root).result, { force: true });
}

/**
 * Everything the dashboard needs to draw the update card. Never throws: an
 * offline check is a line on the card, not a broken page.
 */
async function getStatus({ force = false } = {}) {
    const root = installDir();
    const current = currentVersion();
    const status = {
        current,
        release: Boolean(root),
        install: { ...install },
        result: root ? readResult(root) : null
    };

    let feed = null;
    try {
        feed = await fetchFeed({ force });
    } catch (err) {
        status.error = err.message;
    }

    status.latest = feed?.version || null;
    status.available = Boolean(feed && compareVersions(feed.version, current) > 0);
    status.changes = status.available
        ? feed.changes.filter(item => compareVersions(item.version, current) > 0)
        : [];

    if (!status.available) {
        status.canInstall = false;
    } else if (!root) {
        // A git checkout. The card shows the commands instead of a button.
        status.canInstall = false;
        status.reason = 'git';
    } else if (feed.minNode && Number(process.versions.node.split('.')[0]) < feed.minNode) {
        // The app is replaced on update; the bundled Node is not. A version
        // that needs a newer Node needs a fresh download, with data/ copied in.
        status.canInstall = false;
        status.reason = 'runtime';
    } else {
        status.canInstall = true;
    }

    return status;
}

/* ------------------------------------------------------------- installing */

async function download(feed, file, onProgress) {
    const controller = new AbortController();
    let stall = setTimeout(() => controller.abort(), STALL_TIMEOUT_MS);
    const keepAlive = () => {
        clearTimeout(stall);
        stall = setTimeout(() => controller.abort(), STALL_TIMEOUT_MS);
    };

    const hash = crypto.createHash('sha256');
    let received = 0;
    let expected = feed.size || 0;
    const limit = feed.size || LARGEST_UNSIZED;
    // A file handle rather than a write stream: a full disk then rejects the
    // write in front of us, instead of surfacing as an 'error' event that
    // nothing is listening for - which would take the whole bot down.
    const out = await fs.promises.open(file, 'w');

    try {
        const res = await fetch(feed.url, { signal: controller.signal });
        if (!res.ok || !res.body) throw new UpdateError(`The download failed (GitHub answered ${res.status}).`, 'download_failed');
        // The installer is listed with a checksum and no size.
        expected ||= Number(res.headers.get('content-length')) || 0;

        for await (const chunk of res.body) {
            keepAlive();
            received += chunk.length;
            // A server sending more than it promised is not sending this file.
            if (received > limit) throw new UpdateError('The download was larger than the release says it is.', 'bad_download');
            hash.update(chunk);
            await out.write(chunk);
            onProgress(received, expected);
        }
    } catch (err) {
        if (err instanceof UpdateError) throw err;
        if (err.code === 'ENOSPC') throw diskFull();
        throw new UpdateError('The download stopped partway. Check your connection and try again.', 'download_failed');
    } finally {
        clearTimeout(stall);
        await out.close().catch(() => {});
    }

    if (feed.size && received !== feed.size) {
        throw new UpdateError('The download stopped partway. Check your connection and try again.', 'download_failed');
    }
    if (hash.digest('hex') !== feed.sha256) {
        throw new UpdateError('The download did not match the release, so it was thrown away. Try again.', 'bad_download');
    }
}

function diskFull() {
    return new UpdateError('There is not enough free disk space for the update.', 'disk_full');
}

/**
 * The tar that comes with the system: bsdtar on Windows 10 and later and on
 * macOS, GNU tar on Linux. All three read .tar.gz and refuse paths that climb
 * out of the folder.
 *
 * On Windows the full path matters - Git for Windows puts its own GNU tar
 * first on PATH, and that one reads "C:\..." as a remote host.
 */
function tarCommand() {
    if (process.platform === 'win32') {
        return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    }
    return 'tar';
}

function extract(archive, into) {
    return new Promise((resolve, reject) => {
        execFile(tarCommand(), ['-xzf', archive, '-C', into], { windowsHide: true }, (err, stdout, stderr) => {
            if (!err) return resolve();
            if (/space/i.test(stderr)) return reject(diskFull());
            reject(new UpdateError(`The update could not be unpacked: ${String(stderr || err.message).trim().split('\n')[0]}`, 'extract_failed'));
        });
    });
}

/** The unpacked folder is the version it claims to be, and is all there. */
function verifyUnpacked(dir, version) {
    let pkg;
    try {
        pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    } catch {
        throw new UpdateError('The update is missing files, so it was not installed.', 'bad_contents');
    }

    if (pkg.version !== version) {
        throw new UpdateError(`The update says it is ${pkg.version}, not ${version}, so it was not installed.`, 'bad_contents');
    }

    // Every package it depends on, the way the app's own startup check looks
    // for them - an update that would stop at "part of queueify is missing"
    // is refused here instead.
    const packages = Object.keys(pkg.dependencies || {}).map(name => path.join('node_modules', ...name.split('/'), 'package.json'));

    for (const required of ['index.js', path.join('node_modules', 'express', 'package.json'), path.join('release', 'launcher.js'), ...packages]) {
        if (!fs.existsSync(path.join(dir, required))) {
            throw new UpdateError('The update is missing files, so it was not installed.', 'bad_contents');
        }
    }
}

/**
 * A copy of data/ from just before the update, so a version that turns out
 * to read something differently can be undone by hand. Copied beside its
 * final name and renamed, so a backup folder is always a whole one.
 */
function backupData(paths, from, to) {
    if (!fs.existsSync(paths.data)) return null;

    fs.mkdirSync(paths.backups, { recursive: true });

    let name = `data-${from}-before-${to}`;
    if (fs.existsSync(path.join(paths.backups, name))) name += `-${Date.now()}`;

    const finished = path.join(paths.backups, name);
    const partial = `${finished}.partial`;

    fs.rmSync(partial, { recursive: true, force: true });
    fs.cpSync(paths.data, partial, { recursive: true });
    fs.renameSync(partial, finished);

    pruneBackups(paths.backups);
    return finished;
}

function pruneBackups(dir) {
    let entries = [];
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return;
    }

    for (const entry of entries) {
        // Left by a backup interrupted partway; never a whole copy.
        if (entry.name.endsWith('.partial')) fs.rmSync(path.join(dir, entry.name), { recursive: true, force: true });
    }

    const backups = entries
        .filter(entry => entry.isDirectory() && entry.name.startsWith('data-') && !entry.name.endsWith('.partial'))
        .map(entry => ({ dir: path.join(dir, entry.name), at: fs.statSync(path.join(dir, entry.name)).mtimeMs }))
        .sort((a, b) => b.at - a.at);

    for (const old of backups.slice(BACKUPS_KEPT)) fs.rmSync(old.dir, { recursive: true, force: true });
}

function setPhase(phase, extra = {}) {
    install = { ...install, ...extra, phase };
}

/**
 * Downloads, checks and stages the update, then stops the bot so the launcher
 * can swap it in. Resolves once the update is staged; the stop follows
 * shortly after, so the dashboard has a moment to hear "restarting".
 */
async function installUpdate({ restart = true } = {}) {
    if (install.phase !== 'idle' && install.phase !== 'failed') {
        throw new UpdateError('An update is already being installed.', 'busy');
    }

    const root = installDir();
    if (!root) throw new UpdateError('This copy of queueify came from git. Update it with git pull.', 'not_release');

    install = { phase: 'checking' };

    try {
        const feed = await fetchFeed({ force: true });
        const current = currentVersion();

        if (!feed || compareVersions(feed.version, current) <= 0) {
            throw new UpdateError('You already have the newest version.', 'up_to_date');
        }
        if (feed.minNode && Number(process.versions.node.split('.')[0]) < feed.minNode) {
            throw new UpdateError('This update needs a fresh download from the queueify website.', 'runtime');
        }

        const paths = layout(root);
        install.target = feed.version;

        // Anything a previous attempt left behind.
        for (const leftover of [paths.partial, paths.staged, paths.archive]) {
            fs.rmSync(leftover, { recursive: true, force: true });
        }

        // A real write, not fs.access: on Windows that reports every folder
        // as writable, whatever its permissions say.
        try {
            const probe = path.join(root, '.queueify-write-test');
            fs.writeFileSync(probe, '');
            fs.rmSync(probe, { force: true });
        } catch {
            throw new UpdateError(`queueify cannot write to its own folder (${root}). Move the queueify folder somewhere you own, like Documents, and try again.`, 'read_only');
        }

        setPhase('downloading', { received: 0, total: feed.size });
        await download(feed, paths.archive, (received, total) => {
            install.received = received;
            install.total = total;
        });

        setPhase('unpacking');
        fs.mkdirSync(paths.partial);
        await extract(paths.archive, paths.partial);
        verifyUnpacked(paths.partial, feed.version);

        setPhase('backing-up');
        try {
            install.backup = backupData(paths, current, feed.version);
        } catch (err) {
            throw err.code === 'ENOSPC' ? diskFull() : new UpdateError(`Your data could not be backed up (${err.code || err.message}), so nothing was changed.`, 'backup_failed');
        }

        // The marker goes in last and the folder is renamed into place, so
        // app.new only ever exists as a whole, checked copy. The launcher
        // swaps in nothing else.
        fs.writeFileSync(path.join(paths.partial, '.queueify-complete'), feed.version);
        fs.renameSync(paths.partial, paths.staged);
        fs.rmSync(paths.archive, { force: true });

        setPhase('restarting');
    } catch (err) {
        const paths = layout(root);
        for (const leftover of [paths.partial, paths.archive]) fs.rmSync(leftover, { recursive: true, force: true });

        const message = err instanceof UpdateError ? err.message
            : err.code === 'ENOSPC' ? diskFull().message
            : `The update failed: ${err.message}`;
        setPhase('failed', { error: message });
        throw err instanceof UpdateError ? err : new UpdateError(message, 'failed');
    }

    if (restart) {
        setTimeout(() => require('../core/lifecycle').stop(UPDATE_EXIT_CODE), 1500).unref?.();
    }

    return { ...install };
}

/**
 * Tells the launcher this version got as far as loading. It only rolls an
 * update back when the new version stops before this - see launcher.js.
 */
function reportStarted() {
    const file = process.env.QUEUEIFY_HEALTH_FILE;
    if (!file) return;

    try {
        fs.writeFileSync(file, currentVersion());
    } catch (err) {
        console.warn(`Could not tell the launcher queueify started: ${err.message}`);
    }
}

/** Partway through an update: not a moment to stop. */
function isBusy() {
    return !['idle', 'failed'].includes(install.phase);
}

function resetForTests() {
    feedCache = null;
    install = { phase: 'idle' };
}

module.exports = {
    UPDATE_EXIT_CODE,
    DEFAULT_FEED,
    installDir,
    getStatus,
    installUpdate,
    clearResult,
    isBusy,
    reportStarted,
    fetchFeed,
    readFeed,
    compareVersions,
    backupData,
    download,
    UpdateError,
    currentVersion,
    verifyUnpacked,
    tarCommand,
    resetForTests
};

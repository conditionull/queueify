const fs = require('fs');
const path = require('path');

/**
 * Moves an older install's files into the data folder, once.
 *
 * Before the data folder existed, Queueify kept the streamer's files wherever
 * the code that wrote them happened to live: the project root, config/ and
 * widget/. This puts each one where core/paths.js now looks for it.
 *
 * It has to be safe to interrupt at any moment, because it runs at startup and
 * people close terminals. So every step is one rename - the file is either in
 * the old place or the new one, never half in each - and the whole thing can
 * simply run again and pick up where it stopped.
 *
 * It never overwrites. If a file is in both places, the data folder's copy is
 * the one Queueify has been using, so it stays, and the old one is left where
 * it is with a warning - unless the two are byte for byte the same, in which
 * case the old one is only clutter.
 */

// Old place, relative to the app folder -> name in the data folder.
const LEGACY_FILES = [
    ['.env', '.env'],
    ['spotify-token.json', 'spotify-token.json'],
    ['twitch-token.json', 'twitch-token.json'],
    ['queue-settings.json', 'queue-settings.json'],
    ['queue-state.json', 'queue-state.json'],
    ['queue-pending.json', 'queue-pending.json'],
    ['queue-recent.json', 'queue-recent.json'],
    ['queue-active.json', 'queue-active.json'],
    ['queue-blacklist.json', 'queue-blacklist.json'],
    ['queue-history.jsonl', 'queue-history.jsonl'],
    ['viewer-effects.json', 'viewer-effects.json'],
    ['recap-links.json', 'recap-links.json'],
    ['recap-notices.json', 'recap-notices.json'],
    [path.join('config', 'settings.js'), 'settings.js'],
    [path.join('config', 'aliases.local.json'), 'aliases.local.json'],
    [path.join('config', 'messages.local.json'), 'messages.local.json'],
    [path.join('config', 'scene-themes.json'), 'scene-themes.json'],
    [path.join('widget', 'config.json'), 'widget-config.json']
];

// Files git tracks, with the contents they ship with. A git install must be
// left with these exactly as shipped: a tracked file that has gone missing or
// changed makes `git pull` refuse to update for anybody whose copy differs.
// So the streamer's copy moves to the data folder and the shipped one is put
// back - and a copy still as shipped has nothing of theirs in it to move.
const SHIPPED = {
    'queue-blacklist.json': '{\n  "users": [],\n  "artists": [],\n  "songs": []\n}'
};

// Windows refuses a rename while something else has the file open - an
// antivirus scan, or a backup tool - and lets go a moment later.
const BUSY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RETRY_FOR_MS = 3000;

class MigrationError extends Error {
    constructor(message, { from, to, cause } = {}) {
        super(message);
        this.code = 'migration_failed';
        this.from = from;
        this.to = to;
        this.cause = cause;
    }
}

function sleep(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function exists(file) {
    try {
        fs.lstatSync(file);
        return true;
    } catch (err) {
        if (err.code === 'ENOENT') return false;
        throw err;
    }
}

function renameWithRetry(from, to, rename = fs.renameSync) {
    const deadline = Date.now() + RETRY_FOR_MS;

    for (;;) {
        try {
            rename(from, to);
            return;
        } catch (err) {
            if (!BUSY_CODES.has(err.code) || Date.now() >= deadline) throw err;
            sleep(100);
        }
    }
}

/**
 * A data folder on another drive cannot be renamed into, so the file is
 * copied beside its final name and renamed there - the final name still only
 * ever holds a complete copy - and the original goes last.
 */
function copyAcross(from, to) {
    const staging = `${to}.moving`;
    fs.rmSync(staging, { recursive: true, force: true });
    fs.cpSync(from, staging, { recursive: true, errorOnExist: true, force: false });
    fs.renameSync(staging, to);
    fs.rmSync(from, { recursive: true, force: true });
}

function sameFile(a, b) {
    try {
        const statA = fs.statSync(a);
        const statB = fs.statSync(b);
        if (!statA.isFile() || !statB.isFile() || statA.size !== statB.size) return false;
        return fs.readFileSync(a).equals(fs.readFileSync(b));
    } catch {
        return false;
    }
}

/** Two folders holding the same files with the same contents. */
function sameTree(a, b) {
    try {
        const namesA = fs.readdirSync(a).sort();
        const namesB = fs.readdirSync(b).sort();
        if (namesA.join('\n') !== namesB.join('\n')) return false;

        return namesA.every(name => {
            const childA = path.join(a, name);
            const childB = path.join(b, name);
            return fs.statSync(childA).isDirectory()
                ? fs.statSync(childB).isDirectory() && sameTree(childA, childB)
                : sameFile(childA, childB);
        });
    } catch {
        return false;
    }
}

function isShipped(file, shipped) {
    try {
        return JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8'))) === JSON.stringify(JSON.parse(shipped));
    } catch {
        return false;
    }
}

function legacyThemes(appDir, builtInThemes) {
    const dir = path.join(appDir, 'widget', 'themes');
    let entries = [];

    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
        if (err.code === 'ENOENT') return [];
        throw err;
    }

    return entries
        .filter(entry => entry.isDirectory() && !builtInThemes.includes(entry.name))
        .map(entry => entry.name);
}

/**
 * Moves what it can find. Returns what it did; throws a MigrationError naming
 * the file when something cannot be moved, so the caller can stop before the
 * bot starts up looking like a fresh install with the streamer's logins
 * stranded in the old place.
 */
function migrateData({ appDir, dataDir, builtInThemes, rename } = {}) {
    const result = { moved: [], removed: [], conflicts: [] };
    const jobs = LEGACY_FILES.map(([from, to]) => ({
        from: path.join(appDir, from),
        to: path.join(dataDir, to),
        label: from.split(path.sep).join('/'),
        shipped: SHIPPED[from]
    }));

    for (const name of legacyThemes(appDir, builtInThemes)) {
        jobs.push({
            from: path.join(appDir, 'widget', 'themes', name),
            to: path.join(dataDir, 'themes', name),
            label: `widget/themes/${name}`,
            theme: true
        });
    }

    for (const job of jobs) {
        if (!exists(job.from)) continue;
        if (job.shipped && isShipped(job.from, job.shipped)) continue;

        // A copy interrupted on its way across drives. The original is still
        // where it was, so the half-copy is only in the way.
        fs.rmSync(`${job.to}.moving`, { recursive: true, force: true });

        if (exists(job.to)) {
            // The same thing twice is what a copy across drives leaves when it
            // is interrupted after the copy but before the original goes.
            if (job.theme ? sameTree(job.from, job.to) : sameFile(job.from, job.to)) {
                fs.rmSync(job.from, { recursive: true, force: true });
                result.removed.push(job.label);
            } else {
                result.conflicts.push({ label: job.label, from: job.from, to: job.to });
            }
            continue;
        }

        try {
            fs.mkdirSync(path.dirname(job.to), { recursive: true });

            try {
                renameWithRetry(job.from, job.to, rename);
            } catch (err) {
                if (err.code !== 'EXDEV') throw err;
                copyAcross(job.from, job.to);
            }
        } catch (err) {
            throw new MigrationError(
                `Could not move ${job.label} into the data folder (${err.code || err.message}).`,
                { from: job.from, to: job.to, cause: err }
            );
        }

        if (job.shipped) fs.writeFileSync(job.from, job.shipped);

        result.moved.push(job.label);
    }

    return result;
}

module.exports = { migrateData, MigrationError, LEGACY_FILES, SHIPPED };

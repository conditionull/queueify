const fs = require('fs');
const path = require('path');

// Two files, the second winning command by command. aliases.json ships with
// Queueify and is never changed again: a streamer who edited it by hand would
// otherwise have `git pull` refuse to update. What the dashboard saves goes to
// aliases.local.json, which git ignores. New default aliases belong in the
// command module's own `aliases`.
const SHIPPED_FILE = path.join(__dirname, '../config/aliases.json');
const LOCAL_FILE = process.env.QUEUEIFY_ALIASES_FILE || require('../core/paths').dataFile('aliases.local.json');
const RELOAD_DELAY_MS = 100;

let defaultAliases = {};
let activeAliases = {};
let reloadTimer;
let onReloadCallback = null;

function setDefaultAliases(aliases) {
    defaultAliases = aliases;
    loadAliases();
}

function readAliasFile(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
        if (err.code !== 'ENOENT') {
            console.warn(`Failed to load ${path.basename(file)}; leaving it out:`, err.message);
        }
        return {};
    }
}

function loadAliases() {
    activeAliases = { ...defaultAliases, ...readAliasFile(SHIPPED_FILE), ...readAliasFile(LOCAL_FILE) };
    onReloadCallback?.();
}

function getAliases(commandName) {
    return activeAliases[commandName] ?? defaultAliases[commandName] ?? [];
}

function onReload(callback) {
    onReloadCallback = callback;
}

function watchAliases() {
    for (const file of [SHIPPED_FILE, LOCAL_FILE]) {
        const watcher = fs.watchFile(file, { interval: 500 }, () => {
            clearTimeout(reloadTimer);
            reloadTimer = setTimeout(loadAliases, RELOAD_DELAY_MS);
        });

        watcher.unref?.();
    }
}

watchAliases();

/** What a command answers to before anyone renames anything. */
function getDefaults(commandName) {
    return defaultAliases[commandName] ?? [];
}

module.exports = { setDefaultAliases, getAliases, getDefaults, onReload, SHIPPED_FILE, LOCAL_FILE };

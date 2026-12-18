const fs = require('fs');
const path = require('path');

/**
 * Where Queueify keeps what belongs to the streamer.
 *
 * Everything a streamer makes or is given - logins, settings, the queue, their
 * own themes - lives in one data folder, apart from the code. A download of a
 * new version can then replace the code wholesale without anything of theirs
 * being in the way, and a backup is one folder.
 *
 * From a git checkout that folder is data/ in the project. A downloaded release
 * keeps it beside the app folder instead, and its launcher says so through
 * QUEUEIFY_DATA_DIR - the same variable tests use to point it at a sandbox.
 *
 * These are functions rather than constants on purpose: a module that reads
 * its path at call time keeps doing so, and a test that changes the variable
 * between sandboxes still gets the sandbox it asked for.
 */

const APP_DIR = path.join(__dirname, '..');

function dataDir() {
    if (process.env.QUEUEIFY_DATA_DIR) return path.resolve(process.env.QUEUEIFY_DATA_DIR);
    // Set by tests/isolate-data.js for every test process, so a test that
    // forgets its sandbox still never reaches the real data folder.
    if (process.env.QUEUEIFY_TEST_DATA_DIR) return path.resolve(process.env.QUEUEIFY_TEST_DATA_DIR);
    return path.join(APP_DIR, 'data');
}

function dataFile(name) {
    return path.join(dataDir(), name);
}

function ensureDataDir() {
    fs.mkdirSync(dataDir(), { recursive: true });
    return dataDir();
}

// The hand-written themes that ship with Queueify. Every other theme folder is
// somebody's own and lives in the data folder. tests/data-migration.test.js
// checks this against what git tracks, because a shipped theme missing here
// would be moved out of the app on every git install.
const BUILT_IN_THEMES = ['default', 'minimal', 'swag'];

/**
 * The two places a theme can be: the streamer's own, and the shipped ones.
 *
 * QUEUEIFY_THEMES_DIR on its own still means "all themes are here", which is
 * what every test sandbox already assumes - so the shipped folder only splits
 * off when nothing overrides it, or when a test asks for both.
 */
function themeDirs() {
    const override = process.env.QUEUEIFY_THEMES_DIR;
    const user = override ? path.resolve(override) : dataFile('themes');
    const builtIn = process.env.QUEUEIFY_BUILTIN_THEMES_DIR
        ? path.resolve(process.env.QUEUEIFY_BUILTIN_THEMES_DIR)
        : override ? user : path.join(APP_DIR, 'widget', 'themes');

    return user === builtIn ? [user] : [user, builtIn];
}

module.exports = {
    APP_DIR,
    BUILT_IN_THEMES,
    dataDir,
    dataFile,
    ensureDataDir,
    themeDirs
};

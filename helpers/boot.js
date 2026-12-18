/**
 * The first thing every entry point runs.
 *
 * In this order, because each step needs the one before it: packages present,
 * then the data folder in place with an older install's files moved into it,
 * then .env loaded from there. Anything that reads a path at require time has
 * to come after this - so it is the first require of index.js, setup.js,
 * reward.js and twitch-login.js.
 */
function boot() {
    require('./ensureDependencies')();

    const paths = require('../core/paths');

    // Only a git checkout has files from before the data folder. A release, a
    // test or the setup sandbox names its data folder itself - and moving the
    // project's real files into a sandbox is exactly what must never happen.
    if (!process.env.QUEUEIFY_DATA_DIR) {
        moveOldFiles(paths);
    }

    paths.ensureDataDir();

    // dotenv on its own reads .env from wherever the terminal happens to be,
    // which was only ever right by luck.
    require('dotenv').config({ path: require('../setup/envFile').ENV_FILE, quiet: true });
}

function moveOldFiles(paths) {
    const { migrateData } = require('./migrateData');
    let result;

    try {
        result = migrateData({
            appDir: paths.APP_DIR,
            dataDir: paths.dataDir(),
            builtInThemes: paths.BUILT_IN_THEMES
        });
    } catch (err) {
        // Starting anyway would look like a fresh install - asking for logins
        // the streamer already has, which are sitting one folder over.
        console.error('');
        console.error(`  ${err.message}`);
        console.error('');
        console.error('  Nothing was lost. The file is still here:');
        console.error(`    ${err.from}`);
        console.error('');
        console.error('  Close anything that might have it open (an editor, a file window),');
        console.error('  then start Queueify again. It picks up where it stopped.');
        console.error('');
        process.exit(1);
    }

    if (result.moved.length) {
        console.log(`Moved ${result.moved.length} of your files into ${paths.dataDir()} - your logins, settings and themes live there now.`);
    }

    for (const conflict of result.conflicts) {
        console.warn(`Found ${conflict.label} in two places. Using ${conflict.to}; the old copy at ${conflict.from} is ignored and can be deleted once you are sure.`);
    }
}

module.exports = boot;

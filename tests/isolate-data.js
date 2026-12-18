/**
 * Loaded before every test file (see "test" in package.json).
 *
 * Gives each test process a data folder of its own, so a test that forgets an
 * override - or deletes QUEUEIFY_DATA_DIR in its cleanup and then requires
 * something - reads and writes an empty throwaway folder instead of the real
 * data/ beside it, which holds the logins and settings of whoever is running
 * the suite.
 *
 * It sets the fallback core/paths.js uses when QUEUEIFY_DATA_DIR is unset,
 * rather than QUEUEIFY_DATA_DIR itself, so a test that sets and clears its own
 * sandbox still lands back here instead of in the project.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-test-data-'));
process.env.QUEUEIFY_TEST_DATA_DIR = dir;
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

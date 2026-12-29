const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

/**
 * The name is queueify, in lowercase, everywhere people read it. Files,
 * downloads, and install folders were named before that, and copies out there
 * look for those exact names, so they keep their capital.
 */

const ROOT = path.join(__dirname, '..');
const LOOK_IN = ['CHANGELOG.md', 'README.md', 'index.js', 'setup.js', 'twitch-login.js', 'version-check.js', 'spotify.js', 'eventsub.js',
    'commands', 'config', 'core', 'helpers', 'services', 'setup', 'widget', 'release', 'cloud/recap-links/src'];
const FILE = /Queueify(?:-(?:windows|mac|linux|Setup|\$\{)|\.(?:bat|command)\b)|Programs(?:[\\/]+|', ')Queueify|, 'Queueify'(?:\)|\]|, desktop)/g;

function* textFiles(at) {
    if (fs.statSync(at).isDirectory()) {
        for (const name of fs.readdirSync(at)) if (name !== 'node_modules') yield* textFiles(path.join(at, name));
    } else if (/\.(js|mjs|json|html|css|md|bat|command|sh|iss)$/.test(at)) yield at;
}

test('the name is in lowercase everywhere people read it', () => {
    const wrong = [];
    for (const place of LOOK_IN) {
        for (const file of textFiles(path.join(ROOT, place))) {
            fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
                if (/\bQueueify\b/.test(line.replace(FILE, '').replace(/['"], 'Queueify'\], /, ''))) wrong.push(`${path.relative(ROOT, file)}:${i + 1} ${line.trim().slice(0, 90)}`);
            });
        }
    }
    assert.deepStrictEqual(wrong, []);
});

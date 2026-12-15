const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');

// Read as text rather than required: requiring services/messages would start
// it watching config/messages.json.
function defaultKeys() {
    const source = fs.readFileSync(path.join(root, 'services', 'messages.js'), 'utf8');
    const body = source.slice(source.indexOf('const defaultMessages = {'), source.indexOf('let activeMessages'));
    const defaults = new Function(`${body}; return defaultMessages;`)();
    return defaults;
}

// Where code that runs in the bot lives. The pages under setup/public and the
// recap site have no chat to talk to.
const SKIP = new Set(['node_modules', '.git', 'cloud', 'public', 'tests', 'Spotify-Canvas-API', 'agents']);

function sourceFiles(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        if (SKIP.has(entry.name)) return [];
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return sourceFiles(full);
        return entry.name.endsWith('.js') ? [full] : [];
    });
}

test('every chat message the code says has a default', () => {
    // A key with no default is said as an empty message - Twitch shows
    // nothing, so the command looks like it ignored whoever ran it. The
    // dashboard rewrites config/messages.json from the defaults, so a key that
    // only lived in that file disappears the first time somebody saves.
    const defaults = defaultKeys();
    const groups = Object.keys(defaults).join('|');
    const reference = new RegExp(`['"\`](${groups})\\.([A-Za-z]+)['"\`]`, 'g');
    const missing = [];
    let seen = 0;

    for (const file of sourceFiles(root)) {
        for (const [, group, key] of fs.readFileSync(file, 'utf8').matchAll(reference)) {
            // 'settings.js' and the like are file names, not messages.
            if (key === 'js' || key === 'json') continue;
            seen += 1;
            if (typeof defaults[group][key] !== 'string') {
                missing.push(`${group}.${key} in ${path.relative(root, file)}`);
            }
        }
    }

    assert.ok(seen > 50, `found ${seen} message keys - the pattern has stopped matching`);
    assert.deepStrictEqual(missing, [], 'add these to defaultMessages in services/messages.js');
});

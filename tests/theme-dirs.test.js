const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * Shipped themes live with the app and the streamer's own live in the data
 * folder. The two are read as one list, saving only ever writes to the
 * streamer's folder, and the widget serves a theme from whichever has it.
 */

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-theme-dirs-'));
const userDir = path.join(sandbox, 'data', 'themes');
const builtInDir = path.join(sandbox, 'app', 'widget', 'themes');

function writeTheme(dir, name, { editable = false, css = 'body{}' } = {}) {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    fs.writeFileSync(path.join(dir, name, 'index.html'), `<html><head></head><body>${name}</body></html>`);
    fs.writeFileSync(path.join(dir, name, 'style.css'), css);
    if (editable) fs.writeFileSync(path.join(dir, name, 'theme.json'), JSON.stringify({ label: `${name} label` }));
}

writeTheme(builtInDir, 'default');
writeTheme(builtInDir, 'minimal');
writeTheme(userDir, 'mine', { editable: true, css: '.mine{}' });

process.env.QUEUEIFY_THEMES_DIR = userDir;
process.env.QUEUEIFY_BUILTIN_THEMES_DIR = builtInDir;
process.env.QUEUEIFY_WIDGET_CONFIG_FILE = path.join(sandbox, 'widget-config.json');
process.env.QUEUEIFY_WIDGET_URL = 'http://127.0.0.1:9';
process.env.QUEUEIFY_WIDGET_PORT = '0';

const storePath = require.resolve('../services/themeStore');
const serverPath = require.resolve('../widget/server');
delete require.cache[storePath];
delete require.cache[serverPath];
const store = require('../services/themeStore');

test.after(() => {
    for (const key of ['QUEUEIFY_THEMES_DIR', 'QUEUEIFY_BUILTIN_THEMES_DIR', 'QUEUEIFY_WIDGET_CONFIG_FILE', 'QUEUEIFY_WIDGET_URL', 'QUEUEIFY_WIDGET_PORT']) {
        delete process.env[key];
    }
    delete require.cache[storePath];
    delete require.cache[serverPath];
    fs.rmSync(sandbox, { recursive: true, force: true });
});

test('the theme list is both folders together', async () => {
    const themes = await store.listThemes();
    assert.deepStrictEqual(themes.map(theme => theme.name), ['default', 'mine', 'minimal']);
    assert.strictEqual(themes.find(theme => theme.name === 'mine').editable, true);
    assert.strictEqual(themes.find(theme => theme.name === 'default').builtIn, true);
});

test('a new theme is saved to the streamer\'s folder, never beside the shipped ones', async () => {
    const model = await store.readModel('mine').catch(() => null);
    await store.saveTheme('brand-new', model || {});

    assert.ok(fs.existsSync(path.join(userDir, 'brand-new', 'theme.json')));
    assert.ok(!fs.existsSync(path.join(builtInDir, 'brand-new')));
});

test('a shipped theme cannot be overwritten or deleted from its new home', async () => {
    await assert.rejects(store.saveTheme('default', {}), err => err.code === 'not_editable');
    await assert.rejects(store.deleteTheme('default'), err => err.code === 'not_editable');
    assert.ok(fs.existsSync(path.join(builtInDir, 'default', 'index.html')));
    assert.ok(!fs.existsSync(path.join(userDir, 'default')));
});

test('deleting the streamer\'s theme removes it from their folder only', async () => {
    await store.deleteTheme('brand-new');
    assert.ok(!fs.existsSync(path.join(userDir, 'brand-new')));
    assert.ok(fs.existsSync(path.join(builtInDir, 'default')));
});

test('with no theme folder of their own yet, the shipped themes still list', async () => {
    const empty = path.join(sandbox, 'fresh', 'themes');
    process.env.QUEUEIFY_THEMES_DIR = empty;
    delete require.cache[storePath];

    try {
        const fresh = require('../services/themeStore');
        assert.deepStrictEqual((await fresh.listThemes()).map(theme => theme.name), ['default', 'minimal']);
    } finally {
        process.env.QUEUEIFY_THEMES_DIR = userDir;
        delete require.cache[storePath];
    }
});

test('the widget serves a theme from whichever folder has it', async () => {
    fs.writeFileSync(process.env.QUEUEIFY_WIDGET_CONFIG_FILE, JSON.stringify({ theme: 'mine' }));
    const startWidgetServer = require('../widget/server');
    const server = await startWidgetServer();
    server.unref();
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;

    try {
        const names = await (await fetch(`${base}/api/widget/themes`)).json();
        assert.deepStrictEqual([...names].sort(), ['default', 'mine', 'minimal']);

        assert.strictEqual(await (await fetch(`${base}/themes/mine/style.css`)).text(), '.mine{}');
        assert.strictEqual(await (await fetch(`${base}/themes/default/style.css`)).text(), 'body{}');

        // The streamer's theme, picked, is the page OBS gets.
        assert.match(await (await fetch(`${base}/`)).text(), /<body>mine<\/body>/);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});

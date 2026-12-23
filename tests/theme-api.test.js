const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');

// Nothing is listening here, so the file-writing fallback is what runs.
process.env.QUEUEIFY_WIDGET_URL = 'http://127.0.0.1:9';

const modules = [
    path.join(__dirname, '..', 'setup', 'envFile.js'),
    path.join(__dirname, '..', 'config', 'liveEnv.js'),
    path.join(__dirname, '..', 'services', 'themeStore.js'),
    // Both of these read the widget config file path at load time, and the
    // theme routes now go through them to put a theme on screen.
    path.join(__dirname, '..', 'services', 'widgetLayout.js'),
    path.join(__dirname, '..', 'services', 'sceneThemes.js'),
    path.join(__dirname, '..', 'setup', 'server.js')
];

/** A hand-written theme, exactly like the shipped ones: no theme.json. */
function writeBuiltIn(themesDir, name) {
    fs.mkdirSync(path.join(themesDir, name), { recursive: true });
    fs.writeFileSync(path.join(themesDir, name, 'index.html'), '<div class="widget"></div>');
    fs.writeFileSync(path.join(themesDir, name, 'style.css'), '.widget { color: red; }');
    fs.writeFileSync(path.join(themesDir, name, 'properties.json'), '{}');
}

async function withServer(run) {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-theme-api-'));
    const themesDir = path.join(sandbox, 'themes');
    fs.mkdirSync(themesDir);
    writeBuiltIn(themesDir, 'default');

    const widgetConfig = path.join(sandbox, 'widget-config.json');
    fs.writeFileSync(widgetConfig, JSON.stringify({ theme: 'default' }));

    process.env.QUEUEIFY_THEMES_DIR = themesDir;
    process.env.QUEUEIFY_WIDGET_CONFIG_FILE = widgetConfig;
    process.env.QUEUEIFY_ENV_FILE = path.join(sandbox, '.env');
    fs.writeFileSync(process.env.QUEUEIFY_ENV_FILE, 'OBS_WEBSOCKET_IP=\n');

    for (const modulePath of modules) delete require.cache[require.resolve(modulePath)];

    const { createApp } = require(modules[modules.length - 1]);
    const server = await new Promise(resolve => {
        const s = createApp().listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
        await run({
            base: `http://127.0.0.1:${server.address().port}`,
            themesDir,
            widgetConfig,
            readWidgetConfig: () => JSON.parse(fs.readFileSync(widgetConfig, 'utf8'))
        });
    } finally {
        await new Promise(done => server.close(done));
        for (const key of ['QUEUEIFY_THEMES_DIR', 'QUEUEIFY_WIDGET_CONFIG_FILE', 'QUEUEIFY_ENV_FILE']) {
            delete process.env[key];
        }
        for (const modulePath of modules) delete require.cache[require.resolve(modulePath)];
        fs.rmSync(sandbox, { recursive: true, force: true });
    }
}

function put(base, name, model) {
    return fetch(`${base}/api/themes/${name}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model })
    });
}

async function defaults(base) {
    return (await (await fetch(`${base}/api/themes`)).json()).defaults;
}

test('a theme saved through the dashboard becomes a real, listed theme', async () => {
    await withServer(async ({ base, themesDir }) => {
        const model = await defaults(base);
        model.label = 'Neon';

        const res = await put(base, 'neon', model);
        assert.strictEqual(res.status, 200);

        // The widget discovers themes by folder, so the files are the feature.
        for (const file of ['index.html', 'style.css', 'properties.json', 'theme.json']) {
            assert.ok(fs.existsSync(path.join(themesDir, 'neon', file)), `${file} missing`);
        }

        const listed = await (await fetch(`${base}/api/themes`)).json();
        const neon = listed.themes.find(theme => theme.name === 'neon');
        assert.strictEqual(neon.label, 'Neon');
        assert.strictEqual(neon.editable, true);
    });
});

test('activating a theme points the live widget at it', async () => {
    await withServer(async ({ base, readWidgetConfig }) => {
        await put(base, 'neon', await defaults(base));

        const res = await fetch(`${base}/api/themes/neon/activate`, { method: 'POST', headers: { Origin: base } });
        assert.strictEqual(res.status, 200);
        assert.strictEqual(readWidgetConfig().theme, 'neon');
    });
});

test('deleting the live theme falls back instead of leaving a dead pointer', async () => {
    await withServer(async ({ base, readWidgetConfig, themesDir }) => {
        await put(base, 'neon', await defaults(base));
        await fetch(`${base}/api/themes/neon/activate`, { method: 'POST', headers: { Origin: base } });

        const res = await fetch(`${base}/api/themes/neon`, { method: 'DELETE', headers: { Origin: base } });
        assert.strictEqual(res.status, 200);
        assert.strictEqual((await res.json()).switchedTo, 'default');
        assert.strictEqual(readWidgetConfig().theme, 'default');
        assert.ok(!fs.existsSync(path.join(themesDir, 'neon')));
    });
});

test('built-in themes cannot be edited or deleted over the API', async () => {
    await withServer(async ({ base, themesDir }) => {
        const save = await put(base, 'default', await defaults(base));
        assert.strictEqual(save.status, 400);
        assert.strictEqual((await save.json()).code, 'not_editable');

        const remove = await fetch(`${base}/api/themes/default`, { method: 'DELETE', headers: { Origin: base } });
        assert.strictEqual(remove.status, 400);

        const open = await fetch(`${base}/api/themes/default`);
        assert.strictEqual(open.status, 400);

        assert.strictEqual(
            fs.readFileSync(path.join(themesDir, 'default', 'style.css'), 'utf8'),
            '.widget { color: red; }'
        );
    });
});

test('a name that could escape the themes folder is refused', async () => {
    await withServer(async ({ base, themesDir }) => {
        for (const name of ['..%2Fevil', 'Uppercase', 'has%20space']) {
            const res = await put(base, name, await defaults(base));
            assert.strictEqual(res.status, 400, `${name} should be refused`);
        }

        assert.deepStrictEqual(fs.readdirSync(themesDir), ['default']);
    });
});

test('the preview stylesheet comes from the same generator as the saved file', async () => {
    await withServer(async ({ base, themesDir }) => {
        const model = await defaults(base);
        model.modules.find(module => module.type === 'title').fontSize = 41;

        const preview = await (await fetch(`${base}/api/themes-preview/css`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model })
        })).json();

        assert.ok(preview.css.includes('font-size: 41px;'));

        await put(base, 'neon', model);
        const saved = fs.readFileSync(path.join(themesDir, 'neon', 'style.css'), 'utf8');

        assert.strictEqual(saved, preview.css, 'what the editor shows must be what gets written');
    });
});

test('the preview always has a song to draw, even with no widget server', async () => {
    await withServer(async ({ base }) => {
        const song = await (await fetch(`${base}/api/themes-preview/song`)).json();

        assert.strictEqual(song.sample, true);
        assert.ok(song.title && song.artist);
        assert.ok(song.palette.vibrant);
    });
});

/* ------------------------------------------------------ the themes popup */

const post = (url, body, base) => fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify(body)
});

test('the list says when each theme was last edited, so the popup can', async () => {
    await withServer(async ({ base }) => {
        const before = Date.now() - 2000;
        await put(base, 'neon', { ...await defaults(base), label: 'Neon' });

        const { themes } = await (await fetch(`${base}/api/themes`)).json();
        assert.ok(themes.find(theme => theme.name === 'neon').edited >= before);
        assert.strictEqual(themes.find(theme => theme.name === 'default').edited, null, 'a built-in one is not edited');
    });
});

test('a theme can be drawn without opening it', async () => {
    await withServer(async ({ base }) => {
        await put(base, 'neon', { ...await defaults(base), label: 'Neon' });

        const preview = await (await fetch(`${base}/api/themes/neon/preview`)).json();
        assert.strictEqual(preview.model.label, 'Neon');
        assert.match(preview.page, /<div class="widget">/);
        assert.ok(!preview.page.includes('<script'), 'a picture runs nothing');
        assert.ok((await fetch(`${base}/api/themes/nope/preview`)).status >= 400);
    });
});

test('renaming changes the name people see and nothing else', async () => {
    await withServer(async ({ base, themesDir }) => {
        await put(base, 'neon', { ...await defaults(base), label: 'Neon' });
        const read = file => fs.readFileSync(path.join(themesDir, 'neon', file), 'utf8');
        const was = { css: read('style.css'), html: read('index.html'), model: JSON.parse(read('theme.json')) };

        const res = await post(`${base}/api/themes/neon/label`, { label: '  Neon "Nights"  ' }, base);
        assert.strictEqual(res.status, 200);
        assert.deepStrictEqual(JSON.parse(read('theme.json')), { ...was.model, label: 'Neon "Nights"' });
        assert.strictEqual(read('style.css'), was.css);
        assert.strictEqual(read('index.html'), was.html);
    });
});

test('a theme cannot be renamed to nothing, and a built-in or missing one not at all', async () => {
    await withServer(async ({ base, themesDir }) => {
        await put(base, 'neon', { ...await defaults(base), label: 'Neon' });

        assert.ok((await post(`${base}/api/themes/neon/label`, { label: '   ' }, base)).status >= 400);
        assert.ok((await post(`${base}/api/themes/neon/label`, {}, base)).status >= 400);
        assert.ok((await post(`${base}/api/themes/default/label`, { label: 'Mine' }, base)).status >= 400);
        assert.ok((await post(`${base}/api/themes/nope/label`, { label: 'Mine' }, base)).status >= 400);
        assert.strictEqual(JSON.parse(fs.readFileSync(path.join(themesDir, 'neon', 'theme.json'), 'utf8')).label, 'Neon');
        assert.ok(!fs.existsSync(path.join(themesDir, 'nope')));
    });
});

test('a theme brings the shapes of its own icons, so it never waits for the whole library', async () => {
    await withServer(async ({ base }) => {
        const model = { ...await defaults(base), label: 'Festive', icons: [{ name: 'gift' }, { name: 'candy-cane' }, { name: 'gift' }] };
        await put(base, 'festive', model);

        const opened = await (await fetch(`${base}/api/themes/festive`)).json();
        assert.deepStrictEqual(opened.icons.map(icon => icon.name), ['gift', 'candy-cane']);
        assert.ok(opened.icons.every(icon => icon.body.includes('<path')));

        // A premade or an imported file only goes through here.
        const drawn = await (await post(`${base}/api/themes-preview/css`, { model }, base)).json();
        assert.deepStrictEqual(drawn.icons, opened.icons);
    });
});

test('the icon library is read without holding the bot up', async () => {
    await withServer(async ({ base }) => {
        let longest = 0;
        let last = performance.now();
        const tick = setInterval(() => { longest = Math.max(longest, performance.now() - last); last = performance.now(); }, 5);

        const { icons } = await (await fetch(`${base}/api/icons`)).json();
        clearInterval(tick);

        assert.ok(icons.length > 1500 && icons.every(icon => icon.name && icon.body && Array.isArray(icon.tags)));
        // Generous for a busy machine: one after another it was about a second.
        assert.ok(longest < 500, `nothing else ran for ${Math.round(longest)} ms`);
    });
});

test('every element the editor looks up is on its page', () => {
    const page = fs.readFileSync(path.join(__dirname, '..', 'setup', 'public', 'editor.html'), 'utf8');
    const ids = new Set([...page.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));
    const missing = [...new Set([...page.matchAll(/\$\('([\w-]+)'\)/g)].map(match => match[1]))].filter(id => !ids.has(id));
    assert.deepStrictEqual(missing, []);
});

test('a remembered zoom is set before any theme is open, without stopping the editor', () => {
    // It did: with 200% saved, the editor always opened on a blank theme.
    const page = fs.readFileSync(path.join(__dirname, '..', 'setup', 'public', 'editor.html'), 'utf8');
    const lift = name => page.match(new RegExp('^function ' + name + '\\([\\s\\S]*?^}', 'm'))[0];
    const box = { style: { setProperty() {} }, value: '' };
    const state = { model: null };

    new Function('state', '$', 'drag', `const STAGE_ROOM = 88;\n${['applyZoom', 'sizeStage', 'fitZoom', 'setZoomMode'].map(lift).join('\n')}
        for (const mode of ['fit', 0.5, 2]) setZoomMode(mode);`)(state, () => box, null);
    assert.strictEqual(state.zoom, 2);
});

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');

/**
 * The premade themes: JSON files in services/presets, read fresh on every
 * call so one edited in the editor shows without a restart.
 *
 * The first half checks the files that ship. The rest runs against a copy in
 * a sandbox, set before the store is required - the store reads the folder's
 * path when it loads, and a write must never land in the real one.
 */

const SHIPPED = path.join(__dirname, '..', 'services', 'presets');
const storePath = require.resolve('../services/themeStore');

function freshStore(presetsDir) {
    delete require.cache[storePath];
    if (presetsDir) process.env.QUEUEIFY_PRESETS_DIR = presetsDir;
    else delete process.env.QUEUEIFY_PRESETS_DIR;
    const store = require(storePath);
    delete require.cache[storePath];
    delete process.env.QUEUEIFY_PRESETS_DIR;
    return store;
}

function sandboxCopy() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-premades-'));
    for (const file of fs.readdirSync(SHIPPED)) fs.copyFileSync(path.join(SHIPPED, file), path.join(dir, file));
    return dir;
}

/* ------------------------------------------------------ the shipped files */

test('every shipped premade is already in the shape the store would save it in', () => {
    const store = freshStore();

    for (const file of fs.readdirSync(SHIPPED)) {
        const raw = JSON.parse(fs.readFileSync(path.join(SHIPPED, file), 'utf8'));

        // Anything that differs is a typo the normalizer papered over - a font
        // that does not exist, an icon Lucide does not have, a bad color.
        assert.deepStrictEqual(store.normalizeModel(raw.model, { label: raw.label }), raw.model,
            `${file} is not what it would normalize to`);
        assert.ok(raw.label && raw.description && Array.isArray(raw.tags) && raw.tags.length, `${file} is missing its blurb`);
    }
});

test('every part of every premade starts inside its own canvas, switched on or not', () => {
    for (const preset of freshStore().listPresets()) {
        const { width, height } = preset.model.canvas;
        const parts = [...preset.model.modules, ...preset.model.cards, ...preset.model.icons, ...preset.model.labels];

        for (const part of parts) {
            const name = `${preset.id}: ${part.type || part.name || part.text || part.id}`;
            assert.ok(part.x >= 0 && part.y >= 0, `${name} starts off the top or left`);
            assert.ok(part.x + part.w <= width && part.y + part.h <= height, `${name} hangs off the bottom or right`);
        }
    }
});

test('Detached Wide is Detached on its side, right after it, with every tile apart', () => {
    const presets = freshStore().listPresets();
    const at = presets.findIndex(preset => preset.id === 'detached-wide');
    const { canvas, cards, modules } = presets[at].model;
    const part = type => modules.find(module => module.type === type);
    const art = part('art');
    const [text, bar] = cards;

    assert.strictEqual(presets[at - 1].id, 'detached');
    assert.ok(canvas.width > canvas.height * 2.5, 'wide');
    assert.strictEqual(art.w, art.h, 'square art');
    assert.ok(text.x > art.x + art.w && bar.x > art.x + art.w, 'the tiles are beside the art');
    assert.ok(bar.y > text.y + text.h, 'the bar tile is under the text tile, with a gap');

    const inside = (module, card) => module.x >= card.x && module.x + module.w <= card.x + card.w &&
        module.y >= card.y && module.y + module.h <= card.y + card.h;
    assert.ok(inside(part('title'), text) && inside(part('artist'), text), 'the song on its tile');
    for (const type of ['progress', 'elapsed', 'duration']) assert.ok(inside(part(type), bar), `${type} on the bar tile`);
});

test('every pop-out premade has something sticking out past its card, with room for it', () => {
    const popOuts = freshStore().listPresets().filter(preset => preset.tags.includes('Pop-out'));
    const ids = popOuts.map(preset => preset.id);
    for (const id of ['peek', 'sticker', 'encore', 'lollipop', 'vinyl', 'blocky', 'grimoire']) {
        assert.ok(ids.includes(id), `${id} is a pop-out`);
    }

    for (const { id, model } of popOuts) {
        const { canvas } = model;
        const [top, right, bottom, left] = canvas.inset;
        // The card the song is on: the panel, or the card or drawing behind the title.
        const title = model.modules.find(module => module.type === 'title');
        const under = [...model.cards, ...model.icons].filter(card => !card.hidden && card.z < title.z &&
            title.x >= card.x && title.x + title.w <= card.x + card.w &&
            title.y >= card.y && title.y + title.h <= card.y + card.h).sort((a, b) => b.z - a.z)[0];
        const card = canvas.hidden ? under
            : { x: left, y: top, w: canvas.width - left - right, h: canvas.height - top - bottom };
        assert.ok(card, `${id} has the title on a card`);

        const sticksOut = part => !part.hidden && (part.x < card.x || part.y < card.y ||
            part.x + part.w > card.x + card.w || part.y + part.h > card.y + card.h);
        const parts = [...model.modules, ...model.cards, ...model.icons].filter(part => part !== card);
        assert.ok(parts.some(sticksOut), `nothing sticks out of ${id}`);
        assert.ok(model.modules.filter(module => ['title', 'artist'].includes(module.type)).every(module => !sticksOut(module)),
            `${id} keeps its words on the card`);
    }
});

test('Peek has no progress bar unless asked, and can take its colors from the art', () => {
    const store = freshStore();
    const preset = store.listPresets().find(entry => entry.id === 'peek');
    const bar = model => model.modules.find(module => module.type === 'progress');

    assert.strictEqual(bar(preset.model).hidden, true);
    assert.deepStrictEqual(store.presetWithOptions('peek', {}).model, preset.model);

    const { model } = store.presetWithOptions('peek', { bar: true, colors: 'album' });
    const artist = model.modules.find(module => module.type === 'artist');
    assert.strictEqual(bar(model).hidden, false);
    assert.ok(artist.y + artist.h <= bar(model).y, 'the artist moves up out of its way');
    assert.strictEqual(model.canvas.background, 'var(--album-dark)');
});

test('Pixel Quest says who requested the song, unless that is turned off', () => {
    const store = freshStore();
    const line = choices => store.presetWithOptions('pixel-quest', choices).model.labels.find(label => label.text.includes('{requester}'));

    assert.strictEqual(line({}).hidden, false);
    assert.strictEqual(line({ requester: false }).hidden, true);
    // In the empty space over the title, and not on it.
    const title = store.presetWithOptions('pixel-quest', {}).model.modules.find(module => module.type === 'title');
    assert.ok(line({}).y + line({}).h <= title.y);
});

test('Broadcast is no longer a premade', () => {
    assert.ok(!freshStore().listPresets().some(preset => preset.id === 'broadcast'));
});

test('Orbit and Orbit Wide are no longer premades', () => {
    const ids = freshStore().listPresets().map(preset => preset.id);
    assert.ok(!ids.includes('orbit') && !ids.includes('orbit-wide'));
});

test('the premades come in their order, Default first', () => {
    const presets = freshStore().listPresets();

    assert.strictEqual(presets[0].id, 'default');
    assert.ok(presets.length >= 10, 'there should be plenty to pick from');
    for (let at = 1; at < presets.length; at += 1) {
        assert.ok(presets[at - 1].order <= presets[at].order, `${presets[at].id} is out of order`);
    }
});

/* ------------------------------------------------------------- in a sandbox */

test('an edited premade shows on the next read, without a restart', () => {
    const dir = sandboxCopy();
    try {
        const store = freshStore(dir);
        const file = path.join(dir, 'vinyl.json');
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        raw.label = 'Record Player';
        fs.writeFileSync(file, JSON.stringify(raw));

        assert.strictEqual(store.listPresets().find(preset => preset.id === 'vinyl').label, 'Record Player');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('a broken premade file costs that premade, not the gallery', () => {
    const dir = sandboxCopy();
    const error = console.error;
    console.error = () => {};
    try {
        fs.writeFileSync(path.join(dir, 'broken.json'), '{ not json');
        fs.writeFileSync(path.join(dir, 'Bad Name.json'), '{}');
        const ids = freshStore(dir).listPresets().map(preset => preset.id);

        assert.ok(!ids.includes('broken'));
        assert.ok(ids.includes('default'));
    } finally {
        console.error = error;
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

/* ---------------------------------------------------------------- the API */

async function withServer(run) {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-premades-api-'));
    const themesDir = path.join(sandbox, 'themes');
    const presetsDir = sandboxCopy();
    fs.mkdirSync(themesDir, { recursive: true });

    process.env.QUEUEIFY_WIDGET_URL = 'http://127.0.0.1:9';
    process.env.QUEUEIFY_THEMES_DIR = themesDir;
    process.env.QUEUEIFY_PRESETS_DIR = presetsDir;
    process.env.QUEUEIFY_WIDGET_CONFIG_FILE = path.join(sandbox, 'widget-config.json');
    process.env.QUEUEIFY_ENV_FILE = path.join(sandbox, '.env');
    fs.writeFileSync(process.env.QUEUEIFY_ENV_FILE, '');

    const modules = ['../services/themeStore', '../services/widgetLayout', '../services/sceneThemes', '../setup/server']
        .map(name => require.resolve(name));
    for (const modulePath of modules) delete require.cache[modulePath];

    const { createApp } = require('../setup/server');
    const server = await new Promise(resolve => { const s = createApp().listen(0, '127.0.0.1', () => resolve(s)); });

    try {
        await run({ base: `http://127.0.0.1:${server.address().port}`, themesDir, presetsDir });
    } finally {
        await new Promise(done => server.close(done));
        for (const modulePath of modules) delete require.cache[modulePath];
        for (const key of ['QUEUEIFY_WIDGET_URL', 'QUEUEIFY_THEMES_DIR', 'QUEUEIFY_PRESETS_DIR', 'QUEUEIFY_WIDGET_CONFIG_FILE', 'QUEUEIFY_ENV_FILE']) {
            delete process.env[key];
        }
        fs.rmSync(sandbox, { recursive: true, force: true });
        fs.rmSync(presetsDir, { recursive: true, force: true });
    }
}

test('the gallery gets every premade as a page it can draw, with no script in it', async () => {
    await withServer(async ({ base }) => {
        const { presets } = await (await fetch(`${base}/api/presets`)).json();
        const { page } = presets.find(preset => preset.id === 'aurora');

        assert.ok(page.includes('<style>html, body'), 'its stylesheet written in');
        assert.ok(!page.includes('<script'), 'nothing that would run');
        assert.ok(page.includes('requested by {requester}'), 'with its own words on it');
    });
});

test('the premade and queue dev tools are gone from the dashboard', async () => {
    await withServer(async ({ base, presetsDir }) => {
        const before = fs.readFileSync(path.join(presetsDir, 'default.json'), 'utf8');
        const send = (method, route, body) => fetch(`${base}${route}`, {
            method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
        });

        assert.strictEqual((await send('PUT', '/api/presets/default', { model: {} })).status, 404);
        assert.strictEqual((await send('POST', '/api/dev/queue', { links: 'https://open.spotify.com/track/x' })).status, 404);
        assert.strictEqual(fs.readFileSync(path.join(presetsDir, 'default.json'), 'utf8'), before, 'the premade is untouched');
    });
});

test('a card leans by its slant, and a card with none writes nothing new', () => {
    const store = freshStore();
    const base = store.defaultModel();
    const card = slant => store.normalizeModel({ ...base, cards: [{ x: 10, y: 10, w: 40, h: 40, slant }] });

    assert.match(store.generateCss(card(24)), /\.card-c0 \{[^}]*transform: skewX\(-24deg\);/);
    assert.ok(!/skewX/.test(store.generateCss(card(0))));
    assert.strictEqual(card(90).cards[0].slant, 40);
    assert.strictEqual(card('no').cards[0].slant, 0);
    // A card saved before slants existed has none.
    assert.strictEqual(store.normalizeModel({ ...base, version: 10, cards: [{ x: 1, y: 1, w: 9, h: 9 }] }).cards[0].slant, 0);
});

test('a card can have its corners cut off, and one that is not cut writes nothing new', () => {
    const store = freshStore();
    const base = store.defaultModel();
    const card = cut => store.normalizeModel({ ...base, cards: [{ x: 10, y: 10, w: 40, h: 40, cut }] });

    assert.match(store.generateCss(card([0, 12, 0, 8])),
        /clip-path: polygon\(0px 0, calc\(100% - 12px\) 0, 100% 12px, 100% calc\(100% - 0px\), calc\(100% - 0px\) 100%, 8px 100%, 0 calc\(100% - 8px\), 0 0px\);/);
    assert.strictEqual(card([0, 0, 0, 0]).cards[0].cut, null);
    assert.strictEqual(card('no').cards[0].cut, null);
    assert.deepStrictEqual(card([999, -4, 3, 0]).cards[0].cut, [200, 0, 3, 0]);
    assert.ok(!/polygon/.test(store.generateCss(card(null))));
});

test('Dynamic Island offers its options, and each combination still fits its canvas', () => {
    const store = freshStore();
    const preset = store.listPresets().find(entry => entry.id === 'dynamic-island');

    assert.deepStrictEqual(preset.options.map(option => [option.id, option.value]), [['motion', 'island'], ['time', true], ['requester', true]]);
    // The picker is told what it can choose, not how each choice is made.
    assert.ok(!JSON.stringify(preset.options).includes('"changes":') && !JSON.stringify(preset.options).includes('"off":'));
    assert.deepStrictEqual(store.presetWithOptions('dynamic-island', {}).model, preset.model);

    for (const motion of ['island', 'island-bloom', 'island-bounce', 'island-slide']) {
        for (const time of [true, false]) {
            for (const requester of [true, false]) {
                const { model } = store.presetWithOptions('dynamic-island', { motion, time, requester });
                const { width, height, inset } = model.canvas;
                const name = JSON.stringify({ motion, time, requester });

                assert.strictEqual(model.properties.transition, motion, name);
                assert.strictEqual(model.modules.find(module => module.type === 'progress').hidden, !time, name);
                assert.strictEqual(model.labels[0].hidden, !requester, name);
                for (const part of [...model.modules, ...model.icons, ...model.labels].filter(item => !item.hidden)) {
                    assert.ok(part.y >= 0 && part.y + part.h <= height, `${name}: ${part.type || part.id} hangs off`);
                }
                // The island itself stays 6px in from the top and, without the
                // name under it, from the bottom.
                assert.strictEqual(inset[0], 6, name);
                if (!requester) assert.strictEqual(inset[2], 6, name);
                assert.ok(width === 420);
            }
        }
    }
});

test('an option nobody heard of, or a premade that does not exist, is not a crash', () => {
    const store = freshStore();

    assert.strictEqual(store.presetWithOptions('dynamic-island', { motion: 'teleport', nonsense: 1 }).model.properties.transition, 'island');
    assert.throws(() => store.presetWithOptions('../secrets', {}), /no premade theme/);
    assert.throws(() => store.presetWithOptions('not-a-premade', {}), /no premade theme/);
});

test('the song length can count down instead, and is the plain length unless asked', () => {
    const store = freshStore();
    const base = store.defaultModel();
    const withCountdown = countdown => store.normalizeModel({
        ...base, modules: base.modules.map(module => (module.type === 'duration' ? { ...module, countdown } : module))
    });

    assert.ok(store.generateHtml('t', withCountdown(true)).includes('<div class="duration-wrapper" data-countdown="1">'));
    assert.ok(store.generateHtml('t', withCountdown(false)).includes('<div class="duration-wrapper">'));
    assert.strictEqual(store.normalizeModel(base).modules.find(module => module.type === 'duration').countdown, false);
});

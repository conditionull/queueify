const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');

// Nothing is listening here, so the zoom and the theme go to the file.
process.env.QUEUEIFY_WIDGET_URL = 'http://127.0.0.1:9';

const modules = [
    path.join(__dirname, '..', 'setup', 'envFile.js'),
    path.join(__dirname, '..', 'config', 'liveEnv.js'),
    path.join(__dirname, '..', 'services', 'themeStore.js'),
    path.join(__dirname, '..', 'core', 'state.js'),
    path.join(__dirname, '..', 'services', 'obs.js'),
    path.join(__dirname, '..', 'services', 'widgetLayout.js'),
    path.join(__dirname, '..', 'services', 'sceneThemes.js')
];

const websocketPath = require.resolve('obs-websocket-js');

const ENV_KEYS = ['QUEUEIFY_THEMES_DIR', 'QUEUEIFY_WIDGET_CONFIG_FILE', 'QUEUEIFY_SETTINGS_FILE',
    'QUEUEIFY_DATA_DIR', 'QUEUEIFY_ENV_FILE', 'QUEUEIFY_SCENE_THEMES_FILE'];

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * One widget source in several scenes.
 *
 * It has a single size in pixels however many scenes it is in. Only the scene
 * named in the settings used to be looked at, so a widget made bigger in any
 * other one was stretched by OBS and went blurry.
 */
async function withScenes(run, { items = {}, live = 'Gaming', mapping = {}, theme = 'strip', size = [400, 40] } = {}) {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-scenes-'));
    const themesDir = path.join(sandbox, 'themes');
    fs.mkdirSync(themesDir);

    for (const [name, [width, height]] of Object.entries({ strip: [400, 40], panel: [300, 400], odd: [414, 40], tall: [137, 311] })) {
        fs.mkdirSync(path.join(themesDir, name));
        fs.writeFileSync(path.join(themesDir, name, 'index.html'), '<div class="widget"></div>');
        fs.writeFileSync(path.join(themesDir, name, 'style.css'),
            `.widget { width: ${width}px; height: ${height}px; }`);
        fs.writeFileSync(path.join(themesDir, name, 'properties.json'), '{}');
    }

    process.env.QUEUEIFY_THEMES_DIR = themesDir;
    process.env.QUEUEIFY_WIDGET_CONFIG_FILE = path.join(sandbox, 'widget-config.json');
    process.env.QUEUEIFY_SETTINGS_FILE = path.join(sandbox, 'queue-settings.json');
    process.env.QUEUEIFY_DATA_DIR = sandbox;
    process.env.QUEUEIFY_ENV_FILE = path.join(sandbox, '.env');
    process.env.QUEUEIFY_SCENE_THEMES_FILE = path.join(sandbox, 'scene-themes.json');

    fs.writeFileSync(process.env.QUEUEIFY_WIDGET_CONFIG_FILE, JSON.stringify({ theme }));
    fs.writeFileSync(process.env.QUEUEIFY_SCENE_THEMES_FILE, JSON.stringify(mapping));
    fs.writeFileSync(process.env.QUEUEIFY_ENV_FILE,
        'OBS_WEBSOCKET_IP=127.0.0.1\nOBS_SCENE=Gaming\nOBS_SOURCE=queueify\n');

    // What the source is set to, and what OBS still says it is for a moment.
    const settings = { width: size[0], height: size[1] };
    const reported = { ...settings };
    const listeners = {};
    const writes = [];
    let program = live;

    const scenes = {};
    for (const [name, item] of Object.entries({ Gaming: {}, ...items })) {
        scenes[name] = {
            scaleX: 1, scaleY: 1, positionX: 100, positionY: 200, alignment: 5, rotation: 0,
            boundsType: 'OBS_BOUNDS_NONE', boundsWidth: 0, boundsHeight: 0, ...item
        };
    }

    const transformOf = name => ({ ...scenes[name], sourceWidth: reported.width, sourceHeight: reported.height });
    const emit = (name, event) => { for (const listener of listeners[name] || []) listener(event); };

    class FakeObsWebSocket {
        constructor() { this.identified = false; }
        on(name, listener) { (listeners[name] ||= []).push(listener); }
        off() {}
        async connect() { this.identified = true; }
        async disconnect() { this.identified = false; }

        async call(request, payload) {
            await null;
            if (request.startsWith('Set')) writes.push({ request, payload });

            switch (request) {
                case 'GetSceneList':
                    return { currentProgramSceneName: program, scenes: Object.keys(scenes).map(sceneName => ({ sceneName })) };
                case 'GetSceneItemList':
                    return {
                        sceneItems: [
                            { sourceName: 'camera', sceneItemId: 1, sceneItemTransform: {} },
                            { sourceName: 'queueify', sceneItemId: 7, sceneItemTransform: transformOf(payload.sceneName) }
                        ]
                    };
                case 'GetSceneItemTransform':
                    return { sceneItemTransform: transformOf(payload.sceneName) };
                case 'GetInputSettings':
                    return { inputKind: 'browser_source', inputSettings: { ...settings } };
                case 'SetInputSettings':
                    Object.assign(settings, payload.inputSettings);
                    setTimeout(() => Object.assign(reported, settings), 40);
                    return {};
                case 'SetSceneItemTransform':
                    Object.assign(scenes[payload.sceneName], payload.sceneItemTransform);
                    emit('SceneItemTransformChanged', { sceneName: payload.sceneName });
                    return {};
                default:
                    return {};
            }
        }
    }

    const realWebsocket = require.cache[websocketPath];
    require.cache[websocketPath] = {
        id: websocketPath,
        filename: websocketPath,
        loaded: true,
        exports: { OBSWebSocket: FakeObsWebSocket, EventSubscription: { All: 1, SceneItemTransformChanged: 2 } }
    };

    for (const modulePath of modules) delete require.cache[require.resolve(modulePath)];

    try {
        await run({
            layout: require(modules[5]),
            sceneThemes: require(modules[6]),
            settings,
            writes,
            scenes,
            zoom: () => JSON.parse(fs.readFileSync(process.env.QUEUEIFY_WIDGET_CONFIG_FILE, 'utf8')).renderScale,
            shownWidth: name => settings.width * scenes[name].scaleX,
            drag: (name, scale) => {
                Object.assign(scenes[name], { scaleX: scale, scaleY: scale });
                emit('SceneItemTransformChanged', { sceneName: name });
            },
            cutTo: name => {
                program = name;
                emit('CurrentProgramSceneChanged', { sceneName: name });
            }
        });
        // The settings file is written a moment after it is asked for.
        await wait(250);
    } finally {
        if (realWebsocket) require.cache[websocketPath] = realWebsocket;
        else delete require.cache[websocketPath];
        for (const key of ENV_KEYS) delete process.env[key];
        for (const modulePath of modules) delete require.cache[require.resolve(modulePath)];
        fs.rmSync(sandbox, { recursive: true, force: true });
    }
}

const near = (actual, expected, message) =>
    assert.ok(Math.abs(actual - expected) < 1, `${message}: ${actual}, expected ${expected}`);

test('making the widget bigger in a scene other than the one in the settings re-renders it', () =>
    withScenes(async ({ layout, settings, scenes, zoom, shownWidth, drag }) => {
        layout.watchObsResizes({ debounceMs: 20 });
        drag('Intermission', 3.75);
        await wait(200);

        assert.deepStrictEqual(settings, { width: 1500, height: 150 });
        assert.strictEqual(zoom(), 3.75);
        near(scenes.Intermission.scaleX, 1, 'OBS no longer stretches it');
        near(shownWidth('Intermission'), 1500, 'it stays the size it was dragged to');
        near(shownWidth('Gaming'), 400, 'the scene from the settings keeps its size');
        near(shownWidth('BRB'), 200, 'so does every other scene');
    }, { live: 'Intermission', items: { Intermission: {}, BRB: { scaleX: 0.5, scaleY: 0.5 } } }));

test('past four times its design the page is still zoomed to fill the source', () =>
    withScenes(async ({ layout, settings, zoom }) => {
        const result = await layout.reconcile();

        assert.ok(result.applied, result.message);
        assert.strictEqual(settings.width, 1920);
        assert.strictEqual(zoom(), 4.8);
    }, { items: { Gaming: { scaleX: 4.8, scaleY: 4.8 } } }));

test('a design is never given more pixels than the page can be zoomed to fill', () => {
    const { renderSizeFor, MAX_RENDER_SCALE } = require('../services/obs');
    const fit = renderSizeFor({ displayedWidth: 3000, displayedHeight: 300, designWidth: 200, designHeight: 20 });

    assert.strictEqual(fit.width, 200 * MAX_RENDER_SCALE);
    assert.strictEqual(fit.displayedWidth, 3000);
});

test('cutting between scenes renders for the live one and moves nothing', () =>
    withScenes(async ({ sceneThemes, settings, shownWidth, cutTo }) => {
        sceneThemes.watch();

        for (let round = 0; round < 3; round += 1) {
            cutTo('Intermission');
            await wait(60);
            assert.strictEqual(settings.width, 1500);

            cutTo('Gaming');
            await wait(60);
            assert.strictEqual(settings.width, 400);
        }

        near(shownWidth('Intermission'), 1500, 'Intermission');
        near(shownWidth('Gaming'), 400, 'Gaming');
    }, { items: { Intermission: { scaleX: 3.75, scaleY: 3.75 } } }));

// Sizes that don't divide evenly, so every cut has something to round. Taking
// the smaller axis lost 2 or 3 px each time, which only shows over many cuts.
for (const [theme, size, other] of [['odd', [437, 42], 3.5217], ['tall', [201, 456], 1.937]]) {
    test(`forty cuts between scenes do not shrink the ${theme} theme`, () =>
        withScenes(async ({ sceneThemes, shownWidth, cutTo }) => {
            sceneThemes.watch();
            const before = ['Gaming', 'Intermission', 'BRB'].map(name => [name, shownWidth(name)]);

            for (let round = 0; round < 20; round += 1) {
                for (const scene of ['Intermission', 'Gaming']) {
                    cutTo(scene);
                    await wait(15);
                }
            }

            for (const [name, width] of before) near(shownWidth(name), width, name);
        }, { theme, size, items: { Intermission: { scaleX: other, scaleY: other }, BRB: { scaleX: 0.572, scaleY: 0.572 } } }));
}

test('cuts that arrive while one is being applied end on the last scene', () =>
    withScenes(async ({ sceneThemes, settings, cutTo }) => {
        sceneThemes.watch();
        cutTo('Intermission');
        cutTo('Gaming');
        cutTo('Intermission');
        cutTo('BRB');
        await wait(200);

        assert.strictEqual(settings.width, 800);
    }, { items: { Intermission: { scaleX: 3.75, scaleY: 3.75 }, BRB: { scaleX: 2, scaleY: 2 } } }));

test('themes of different shapes do not shrink the widget in the other scenes', () =>
    withScenes(async ({ sceneThemes, scenes, shownWidth, cutTo }) => {
        sceneThemes.watch();
        cutTo('Intermission');
        await wait(80);

        const strip = shownWidth('Intermission');
        near(strip, 1500, 'the strip starts at');

        let panel = null;
        for (let round = 0; round < 3; round += 1) {
            cutTo('Gaming');
            await wait(80);
            panel ??= shownWidth('Intermission');
            near(shownWidth('Intermission'), panel, 'the panel keeps the size it first had there');
            assert.strictEqual(scenes.Intermission.scaleX, scenes.Intermission.scaleY);

            cutTo('Intermission');
            await wait(80);
            near(shownWidth('Intermission'), strip, 'the strip comes back');
        }
    }, {
        items: { Intermission: { scaleX: 3.75, scaleY: 3.75 } },
        mapping: { Intermission: 'strip', Gaming: 'panel' }
    }));

test('a live scene without the widget leaves the scene from the settings in charge', () =>
    withScenes(async ({ layout, settings }) => {
        await layout.reconcile();
        assert.strictEqual(settings.width, 800);
    }, { live: 'Somewhere else', items: { Gaming: { scaleX: 2, scaleY: 2 }, BRB: { scaleX: 3, scaleY: 3 } } }));

test('a bounding box and a flipped widget in another scene are kept', () =>
    withScenes(async ({ layout, settings, scenes, writes }) => {
        await layout.reconcile();

        assert.strictEqual(settings.width, 800);
        assert.strictEqual(scenes.Flipped.scaleX, -0.5);
        assert.strictEqual(scenes.Flipped.scaleY, 0.5);
        assert.ok(!writes.some(write => write.payload.sceneName === 'Boxed'));
    }, {
        items: {
            Gaming: { scaleX: 2, scaleY: 2 },
            Flipped: { scaleX: -1, scaleY: 1 },
            Boxed: { boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsWidth: 600, boundsHeight: 300 }
        }
    }));

test('nothing is written once every scene is right', () =>
    withScenes(async ({ layout, writes }) => {
        await layout.reconcile();
        await wait(60);
        writes.length = 0;
        await layout.reconcile();
        assert.deepStrictEqual(writes, []);
    }, { live: 'Intermission', items: { Intermission: { scaleX: 3.75, scaleY: 3.75 } } }));

test('a drag straight after a scene change is not missed', { timeout: 10000 }, () =>
    withScenes(async ({ layout, sceneThemes, settings, drag, cutTo }) => {
        layout.watchObsResizes({ debounceMs: 20 });
        sceneThemes.watch();
        cutTo('Intermission');
        await wait(80);
        drag('Intermission', 2);
        await wait(1900);

        assert.strictEqual(settings.width, 800);
    }, { items: { Intermission: {} } }));

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');

/**
 * Position commands the streamer makes, beside `!tr` and `!bc`.
 *
 * Every one of them remembers a spot for each theme, so the same command puts
 * one theme here and another there.
 */

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-spots-'));
const themesDir = path.join(sandbox, 'themes');

for (const [name, width, height] of [['strip', 400, 40], ['panel', 300, 400], ['fresh', 500, 100]]) {
    fs.mkdirSync(path.join(themesDir, name), { recursive: true });
    fs.writeFileSync(path.join(themesDir, name, 'index.html'), '<div class="widget"></div>');
    fs.writeFileSync(path.join(themesDir, name, 'style.css'), `.widget { width: ${width}px; height: ${height}px; }`);
    fs.writeFileSync(path.join(themesDir, name, 'properties.json'), '{}');
}

Object.assign(process.env, {
    QUEUEIFY_THEMES_DIR: themesDir,
    QUEUEIFY_WIDGET_CONFIG_FILE: path.join(sandbox, 'widget-config.json'),
    QUEUEIFY_SETTINGS_FILE: path.join(sandbox, 'queue-settings.json'),
    QUEUEIFY_DATA_DIR: sandbox,
    QUEUEIFY_ENV_FILE: path.join(sandbox, '.env'),
    QUEUEIFY_SCENE_THEMES_FILE: path.join(sandbox, 'scene-themes.json'),
    QUEUEIFY_HISTORY_FILE: path.join(sandbox, 'history.jsonl'),
    QUEUEIFY_ALIASES_FILE: path.join(sandbox, 'aliases.local.json'),
    QUEUEIFY_MESSAGES_FILE: path.join(sandbox, 'messages.local.json'),
    // Nothing is listening there, so nothing can reach a running queueify.
    QUEUEIFY_WIDGET_URL: 'http://127.0.0.1:9'
});

fs.writeFileSync(process.env.QUEUEIFY_WIDGET_CONFIG_FILE, JSON.stringify({ theme: 'strip' }));
fs.writeFileSync(process.env.QUEUEIFY_ENV_FILE,
    'OBS_WEBSOCKET_IP=127.0.0.1\nOBS_SCENE=Gaming\nOBS_SOURCE=queueify\n');

const source = { width: 400, height: 40 };
let item = {
    scaleX: 1, scaleY: 1, positionX: 100, positionY: 200, alignment: 5, rotation: 0,
    boundsType: 'OBS_BOUNDS_NONE', boundsWidth: 0, boundsHeight: 0
};
let reachable = true;
const transform = () => ({
    ...item, sourceWidth: source.width, sourceHeight: source.height,
    width: source.width * item.scaleX, height: source.height * item.scaleY
});

class FakeObsWebSocket {
    constructor() { this.identified = false; }
    on() {}
    off() {}
    async connect() {
        if (!reachable) throw new Error('connect ECONNREFUSED 127.0.0.1:4455');
        this.identified = true;
    }
    async disconnect() { this.identified = false; }
    async call(request, payload) {
        if (!reachable) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'obs_unreachable' });
        switch (request) {
            case 'GetSceneItemList': return { sceneItems: [{ sourceName: 'queueify', sceneItemId: 7, sceneItemTransform: transform() }] };
            case 'GetSceneItemTransform': return { sceneItemTransform: transform() };
            case 'GetVideoSettings': return { baseWidth: 1920, baseHeight: 1080 };
            case 'GetInputSettings': return { inputKind: 'browser_source', inputSettings: { ...source } };
            case 'SetInputSettings': Object.assign(source, payload.inputSettings); return {};
            case 'SetSceneItemTransform': item = { ...item, ...payload.sceneItemTransform }; return {};
            default: return {};
        }
    }
}

const websocketPath = require.resolve('obs-websocket-js');
require.cache[websocketPath] = {
    id: websocketPath, filename: websocketPath, loaded: true,
    exports: { OBSWebSocket: FakeObsWebSocket, EventSubscription: { All: 1, SceneItemTransformChanged: 2 } }
};

const state = require('../core/state');
const aliases = require('../services/aliases');
const layout = require('../services/widgetLayout');
const presets = require('../services/widgetPresets');
const spots = require('../services/widgetSpots');
const adminConfig = require('../services/adminConfig');
const { buildCatalog } = require('../services/commandCatalog');
const { createApp } = require('../setup/server.js');

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
let server;
let base;

test.before(async () => {
    server = await new Promise(resolve => {
        const listening = createApp().listen(0, '127.0.0.1', () => resolve(listening));
    });
    base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
    await new Promise(done => server.close(done));
    await wait(250);
    fs.rmSync(sandbox, { recursive: true, force: true });
});

test.beforeEach(async () => {
    reachable = true;
    for (const name of spots.list()) spots.remove(name);
    state.widgetPresets = {};
    state.widgetPositions = {};
    state.activeWidgetPosition = 'topright';
    await showTheme('strip');
});

const said = [];
const client = { say: async (channel, text) => { said.push(text); } };

/** Types a command in chat, the way index.js runs one it has no file for. */
async function chat(line, { isMod = true, username = 'mod' } = {}) {
    const [word, ...args] = line.replace(/^!/, '').split(' ');
    const handler = spots.handlerFor(word)
        || [require('../commands/topright'), require('../commands/bottomcenter')]
            .find(command => command.name === word || command.aliases.includes(word));
    if (!handler) return false;

    said.length = 0;
    await handler.execute({ client, channel: '#c', username, isMod, args });
    await wait(5);
    return true;
}

async function showTheme(theme) {
    await layout.activateTheme(theme);
    const placed = await layout.restorePosition(theme);
    if (placed.reason === 'no_preset') await layout.reconcile();
}

const drag = (x, y, width) => {
    const scale = width / source.width;
    item = { ...item, positionX: x, positionY: y, scaleX: scale, scaleY: scale };
};

const at = (x, y, width, message) => {
    const shown = transform();
    for (const [got, wanted] of [[shown.positionX, x], [shown.positionY, y], [shown.width, width]]) {
        assert.ok(Math.abs(got - wanted) < 1.5, `${message}: ${shown.positionX}, ${shown.positionY}, ${shown.width}`);
    }
};

const request = (method, url, body) => fetch(base + url, {
    // Origin, because a browser always sends it with a change.
    method, headers: { 'Content-Type': 'application/json', Origin: base }, body: body && JSON.stringify(body)
}).then(async res => ({ status: res.status, body: await res.json() }));

test('any number of commands, and each puts every theme in its own place', async () => {
    const names = ['cam', 'lower-left', 'spot_3', '4'];
    for (const name of names) spots.add(name);

    const placeOf = (theme, index) => theme === 'strip'
        ? [50 + index * 100, 60 + index * 40, 400 + index * 50]
        : [900 + index * 60, 300 + index * 30, 200 + index * 20];

    for (const theme of ['strip', 'panel']) {
        await showTheme(theme);
        for (const [index, name] of names.entries()) {
            drag(...placeOf(theme, index));
            // What letting go of it in OBS does.
            await layout.reconcile();
            await chat(`!${name} set`);
        }
    }

    for (const theme of ['strip', 'panel', 'strip']) {
        await showTheme(theme);
        for (const [index, name] of names.entries()) {
            await chat(`!${name}`);
            at(...placeOf(theme, index), `!${name} on ${theme}`);
            assert.strictEqual(state.activeWidgetPosition, name);
        }
    }
});

test('!tr and !bc still have a spot for each theme beside them', async () => {
    spots.add('cam');
    drag(10, 10, 400);
    await chat('!tr set');
    drag(700, 900, 500);
    await chat('!cam set');
    await showTheme('panel');
    drag(1500, 30, 240);
    await chat('!tr set');

    await chat('!tr');
    at(1500, 30, 240, 'panel');
    await showTheme('strip');
    await chat('!tr');
    at(10, 10, 400, 'strip');
    await chat('!cam');
    at(700, 900, 500, 'strip cam');
});

test('a command not set for this theme says so and moves nothing', async () => {
    spots.add('cam');
    drag(700, 900, 500);
    await chat('!cam set');
    await showTheme('panel');
    drag(1500, 30, 240);
    state.activeWidgetPosition = 'bottomcenter';

    await chat('!cam');
    assert.match(said[0], /!cam is not set for panel\. Use !cam set/);
    at(1500, 30, 240, 'it stayed');
    assert.strictEqual(state.activeWidgetPosition, 'bottomcenter', 'the mode in force did not change either');
});

test('a theme without a spot for the command in force goes back where it last was', async () => {
    spots.add('cam');
    await showTheme('panel');
    drag(1500, 30, 240);
    await layout.reconcile();

    await showTheme('strip');
    drag(100, 900, 600);
    await chat('!cam set');
    await chat('!cam');

    await showTheme('panel');
    at(1500, 30, 240, 'panel');
    await showTheme('strip');
    at(100, 900, 600, 'strip');
});

test('viewers cannot set a spot, and only whitelisted ones can move the widget', async () => {
    spots.add('cam');
    await chat('!cam set', { isMod: false, username: 'viewer' });
    assert.match(said[0], /only mods/);
    assert.deepStrictEqual(state.widgetPresets, {});

    await chat('!cam', { isMod: false, username: 'viewer' });
    assert.match(said[0], /lack permission/);
});

test('a name that is taken or cannot be typed is refused', async () => {
    spots.add('!Cam ');
    assert.deepStrictEqual(spots.list(), ['cam'], 'the ! and the capital are dropped');

    for (const name of ['cam', 'CAM', 'skip', 'topright', 'tr', 'bc', 'np', 'sr']) {
        const { status } = await request('POST', '/api/widget/spots', { name });
        assert.strictEqual(status, 409, name);
    }
    for (const name of ['', ' ', 'two words', 'a:b', '../x', '<b>', 'é', '-x', '__proto__', 'constructor', 'x'.repeat(31), null, {}]) {
        const { status } = await request('POST', '/api/widget/spots', { name });
        assert.strictEqual(status, 400, String(name));
    }
    assert.deepStrictEqual(spots.list(), ['cam']);
});

test('an alias cannot take a position command\'s name', async () => {
    spots.add('cam');
    await assert.rejects(adminConfig.writeAliases({ skip: ['cam'] }), /already the name of another command/);
});

test('it is on the Commands tab, and can have aliases and waits', async () => {
    spots.add('cam');
    const listed = () => buildCatalog().find(entry => entry.group === 'Widget').commands.find(command => command.name === 'cam');
    assert.strictEqual(listed().audience, 'mods + whitelisted viewers');

    await adminConfig.writeAliases({ cam: ['face'] });
    adminConfig.writeCommandCooldowns({ cam: { global: 30, user: 0 } });
    // The alias file is watched, and the watcher needs a moment.
    for (let i = 0; i < 40 && !aliases.getAliases('cam').length; i += 1) await wait(50);

    assert.strictEqual(spots.handlerFor('face').name, 'cam');
    assert.throws(() => spots.add('face'), /already another name for !cam/);

    spots.remove('cam');
    assert.strictEqual(spots.handlerFor('cam'), null);
    assert.strictEqual(spots.handlerFor('face'), null);
    assert.ok(!('cam' in state.commandCooldowns));
    assert.ok(!('cam' in JSON.parse(fs.readFileSync(process.env.QUEUEIFY_ALIASES_FILE, 'utf8'))));
});

test('removing one deletes only its own spots, and the same name starts empty', async () => {
    spots.add('cam');
    spots.add('cam2');
    drag(700, 900, 500);
    for (const name of ['cam', 'cam2', 'tr']) await chat(`!${name} set`);
    await chat('!cam');

    assert.strictEqual((await request('DELETE', '/api/widget/spots/cam')).status, 200);
    assert.strictEqual((await request('DELETE', '/api/widget/spots/cam')).status, 404);
    assert.strictEqual((await request('DELETE', '/api/widget/spots/topright')).status, 404);
    assert.deepStrictEqual(Object.keys(state.widgetPresets).sort(), ['cam2:strip', 'topright:strip']);
    assert.strictEqual(state.activeWidgetPosition, 'topright');

    // The theme is still where it was, for the next switch back to it.
    await showTheme('panel');
    await showTheme('strip');
    at(700, 900, 500, 'strip');

    spots.add('cam');
    await chat('!cam');
    assert.match(said[0], /not set for strip/);
});

test('the editor is told about every command, and can save and move with it', async () => {
    await request('POST', '/api/widget/spots', { name: 'cam' });
    drag(700, 900, 500);
    assert.strictEqual((await request('POST', '/api/widget/placement', { kind: 'cam', action: 'save' })).status, 200);
    drag(5, 5, 400);
    assert.strictEqual((await request('POST', '/api/widget/placement', { kind: 'cam', action: 'apply' })).status, 200);
    at(700, 900, 500, 'moved');

    const { body } = await request('GET', '/api/widget/fit?theme=strip');
    assert.deepStrictEqual(body.spots.map(spot => [spot.command, spot.custom]), [['!tr', false], ['!bc', false], ['!cam', true]]);
    assert.deepStrictEqual(body.presets.map(preset => preset.kind), ['cam']);
});

test('commands and their spots survive a restart', async () => {
    spots.add('cam');
    drag(700, 900, 500);
    await chat('!cam set');
    await wait(250);

    const statePath = require.resolve('../core/state');
    const running = require.cache[statePath];
    delete require.cache[statePath];
    const restarted = require('../core/state');
    require.cache[statePath] = running;

    assert.deepStrictEqual(restarted.widgetSpots, ['cam']);
    assert.strictEqual(restarted.widgetPresets['cam:strip'].positionX, 700);
});

test('OBS being closed is said, and changes nothing', async () => {
    spots.add('cam');
    drag(700, 900, 500);
    await chat('!cam set');
    const saved = JSON.stringify(state.widgetPresets);
    reachable = false;

    await chat('!cam set').catch(() => {});
    await chat('!cam').catch(() => {});
    assert.strictEqual(JSON.stringify(state.widgetPresets), saved);
    assert.strictEqual(state.activeWidgetPosition, 'topright');
});

test('a theme that changed shape keeps the edge its spot was nearest to', () => {
    const canvas = { width: 1920, height: 1080 };
    const anchored = (x, y) => presets.anchorAt({ x, y, width: 400, height: 100, alignment: 5, canvas }, 200, 50, 'cam');

    assert.deepStrictEqual(anchored(1500, 960), { x: 1700, y: 1010 }, 'bottom right');
    assert.deepStrictEqual(anchored(20, 20), { x: 20, y: 20 }, 'top left');
    assert.deepStrictEqual(anchored(760, 960), { x: 860, y: 1010 }, 'bottom center');
});

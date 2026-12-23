const assert = require('assert');
const test = require('node:test');

const { createUpNext, waitingCount } = require('../services/upNext');
const store = require('../services/themeStore');

/**
 * How many requests are waiting, on the widget: a label with {queue} in it.
 *
 * It has to be the number !q gives, and a theme that does not use it has to
 * stay the page and stylesheet it was.
 */

const item = (id, queuedBy = 'someone') => ({ id, name: 'Song ' + id, artists: 'Artist', queuedBy });

/* ------------------------------------------------------------ the number */

test('every request still to come is counted, past the five the widget lists', async () => {
    const state = { activeTrack: null, pendingQueue: Array.from({ length: 23 }, (_, at) => item(String(at))) };
    const read = createUpNext({ state, syncWithQueue: async () => ({ queue: [] }), now: () => 0 });

    assert.strictEqual((await read({ id: 'x' })).waiting, 23);
});

test('the count follows the list straight away, without waiting for Spotify to be asked again', async () => {
    const state = { activeTrack: null, pendingQueue: [item('a')] };
    const read = createUpNext({ state, syncWithQueue: async () => ({ queue: [] }), now: () => 0 });

    assert.strictEqual((await read({ id: 'x' })).waiting, 1);
    state.pendingQueue.push(item('b'));
    assert.strictEqual((await read({ id: 'x' })).waiting, 2);
    state.pendingQueue.length = 0;
    assert.strictEqual((await read({ id: 'x' })).waiting, 0);
});

test('somebody else waiting for the song playing now is still waiting', async () => {
    // Song a is playing for nightowl, and lena asked for it too, third in line.
    const state = { activeTrack: { id: 'a', queuedBy: 'nightowl' }, pendingQueue: [item('b'), item('c'), item('a', 'lena'), item('d')] };
    const read = createUpNext({ state, syncWithQueue: async () => ({ queue: [] }), now: () => 0 });

    assert.strictEqual((await read({ id: 'a' })).waiting, 4);
});

test('with Spotify not answering, a request that has started is not counted as waiting', () => {
    const pendingQueue = [item('a'), item('b')];

    assert.strictEqual(waitingCount({ activeTrack: null, pendingQueue }, 'a', false), 1);
    assert.strictEqual(waitingCount({ activeTrack: { id: 'a', queuedBy: 'nightowl' }, pendingQueue }, 'a', false), 2,
        'the one playing already left the list, so this is another copy');
    assert.strictEqual(waitingCount({ activeTrack: null, pendingQueue }, 'z', false), 2);
    assert.strictEqual(waitingCount({ activeTrack: null, pendingQueue: undefined }, 'a', false), 0);
});

test('with nothing playing, the count is given without asking Spotify', () => {
    let asks = 0;
    const read = createUpNext({ state: { activeTrack: null, pendingQueue: [item('a')] }, syncWithQueue: async () => { asks += 1; } });

    assert.strictEqual(read.waiting(), 1);
    assert.strictEqual(asks, 0);
});

/* ------------------------------------------------------------- the label */

const withLabel = label => store.normalizeModel({ ...store.defaultModel(), labels: [label] });

test('a label with the number loads what draws it, and never paints the braces', () => {
    const html = store.generateHtml('demo', withLabel({ text: '{queue} in queue', countStyle: 'flip', countEmpty: 'hide' }));

    assert.match(html, /data-text="\{queue\} in queue" data-count="flip" data-count-empty="hide"/);
    assert.match(html, /<span class="qlabel-text"><\/span>/);
    assert.ok(html.indexOf('/count.js') > 0 && html.indexOf('/count.js') < html.indexOf('/app.js'));
});

test('a theme without one is the page and stylesheet it was', () => {
    const model = withLabel({ text: 'Requested by {requester}', countStyle: 'pop', countFont: 'inter', countColor: '#ff0000' });
    const html = store.generateHtml('demo', model);

    assert.ok(!html.includes('count'), html);
    assert.ok(!store.generateCss(model).includes('qcount'));
    assert.ok(!store.googleFonts(model).some(font => font.family === 'Inter'), 'a font nothing uses is not fetched');
});

test('the number can have a font and color of its own', () => {
    const model = withLabel({ text: '{queue} waiting', font: 'system', fontWeight: 700, countFont: 'vt323', countColor: 'var(--album-vibrant)' });
    const css = store.generateCss(model);

    assert.match(css, /\.qlabel-l0 \.qcount \{\s+font-family: [^;]*VT323[^;]*;\s+font-weight: 400;\s+color: var\(--album-vibrant\);/);
    assert.deepStrictEqual(store.googleFonts(model).find(font => font.family === 'VT323'), { family: 'VT323', weights: [400] },
        'at a weight the font has, not the label\'s 700');
});

test('a theme saved before it, or a doctored one, gets the defaults', () => {
    const plain = withLabel({ text: '{queue}' }).labels[0];
    assert.deepStrictEqual([plain.countStyle, plain.countEmpty, plain.countFont, plain.countColor], ['roll', 'show', null, null]);

    const odd = withLabel({ text: '{queue}', countStyle: '"><script>', countEmpty: 7, countFont: 'nope', countColor: 'red; } body {' }).labels[0];
    assert.deepStrictEqual([odd.countStyle, odd.countEmpty, odd.countFont, odd.countColor], ['roll', 'show', 'system', null]);
});

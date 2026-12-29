const assert = require('assert');
const test = require('node:test');

const store = require('../services/themeStore');

/**
 * The progress bar as a waveform: a row of lines of differing heights, with
 * the played part in the fill color.
 *
 * Both shapes keep the same contract with the widget runtime - `.progress` is
 * the played part and app.js sets its width as a percentage - so the waveform
 * is two identical rows of bars with the fill row clipped by that width.
 */

const progressOf = (over) => store.normalizeModel({
    ...store.defaultModel(),
    modules: [{ type: 'progress', ...over }]
});

const moduleOf = (model, type) => model.modules.find(m => m.type === type);
const ruleFor = (css, selector) => {
    const at = css.indexOf(selector + ' {');
    return at === -1 ? null : css.slice(at).split('}')[0];
};

test('a new theme is still a plain bar', () => {
    const model = store.normalizeModel(store.defaultModel());

    assert.strictEqual(moduleOf(model, 'progress').style, 'bar');
    assert.ok(!store.generateCss(model).includes('.wave'));
    assert.ok(!store.generateHtml('demo', model).includes('wave'));
});

test('a theme saved before the waveform existed draws the bar it always did', () => {
    // Version 5 is every theme written between the icons and this.
    const model = store.normalizeModel({
        version: 5,
        canvas: { width: 680, height: 192 },
        modules: [{ type: 'progress', trackColor: '#222222', fillColor: '#00ff00' }]
    });

    assert.strictEqual(moduleOf(model, 'progress').style, 'bar');

    const rule = ruleFor(store.generateCss(model), '.progress');
    assert.match(rule, /background: #00ff00;/);
    assert.ok(!store.generateCss(model).includes('.wave'));
});

test('a waveform draws the lines twice, so the played part can be clipped', () => {
    const html = store.generateHtml('demo', progressOf({ style: 'waveform', bars: 12 }));

    assert.match(html, /<div class="wave track">(<i><\/i>){12}<\/div>/);
    assert.match(html, /<div class="progress"><div class="wave fill">(<i><\/i>){12}<\/div><\/div>/);
});

/**
 * The fill row is pinned to the width of the whole box in pixels. A
 * percentage would be a percentage of the clip, so the bars would squash
 * together as the song played instead of staying under the track's.
 */
test('the two rows stay lined up however far along the song is', () => {
    const css = store.generateCss(progressOf({ style: 'waveform', w: 420 }));

    assert.match(ruleFor(css, '.wave.fill'), /width: 420px;/);
    // And the clip needs a containing block, or the fill escapes it entirely.
    assert.match(ruleFor(css, '.progress'), /position: relative;/);
    assert.match(ruleFor(css, '.progress'), /overflow: hidden;/);
});

test('the track shows through, so the container is not painted over it', () => {
    const css = store.generateCss(progressOf({
        style: 'waveform', trackColor: '#333333', fillColor: '#ff0000'
    }));

    assert.match(ruleFor(css, '.progress-container'), /background: transparent;/);
    assert.match(ruleFor(css, '.wave.track > i'), /background: #333333;/);
    assert.match(ruleFor(css, '.wave.fill > i'), /background: #ff0000;/);
});

test('the lines differ in height, which is the whole point of it', () => {
    const css = store.generateCss(progressOf({ style: 'waveform', bars: 40 }));
    const heights = [...css.matchAll(/\.wave > i:nth-child\(\d+\) \{ height: (\d+)%; \}/g)]
        .map(match => Number(match[1]));

    assert.strictEqual(heights.length, 40, 'one height per line');
    assert.ok(new Set(heights).size > 12, 'a waveform, not a row of equal ticks');
    assert.ok(Math.min(...heights) >= 18, 'short lines, never gaps');
    assert.ok(Math.max(...heights) <= 100);
});

/**
 * The seed is stored and the heights are worked out from it. Storing the
 * heights would be storing a derived value - and a list that silently stops
 * matching the moment the line count changes.
 */
test('the same seed always gives the same waveform', () => {
    const once = store.generateCss(progressOf({ style: 'waveform', seed: 42 }));
    const again = store.generateCss(progressOf({ style: 'waveform', seed: 42 }));

    assert.strictEqual(once, again, 'a theme must not reshape itself when it is saved');
});

test('a different seed gives a different waveform', () => {
    const heights = (seed) => [...store.generateCss(progressOf({ style: 'waveform', seed }))
        .matchAll(/height: (\d+)%/g)].map(m => m[1]).join(',');

    assert.notStrictEqual(heights(1), heights(2));
});

test('changing the line count reshapes rather than truncating', () => {
    const model = progressOf({ style: 'waveform', bars: 24, seed: 9 });
    const css = store.generateCss(model);

    assert.strictEqual(moduleOf(model, 'bars'), undefined);
    assert.strictEqual([...css.matchAll(/nth-child\(\d+\) \{ height:/g)].length, 24);
});

/* ------------------------------------------------------------ moving it */

const wave = require('../widget/public/wave');
const page = (over) => store.generateHtml('demo', progressOf({ style: 'waveform', ...over }));

/**
 * Only when somebody asks. A browser source cannot hear what Spotify is
 * playing, so the movement is made up, and it is work for the computer that
 * is encoding the stream.
 */
test('a waveform stays still until it is told to move', () => {
    for (const over of [{}, { animate: true }, { waveMotion: 'none' }, { waveMotion: 'boogie' }, { waveMotion: 7 }]) {
        const model = progressOf({ style: 'waveform', ...over });

        assert.strictEqual(moduleOf(model, 'progress').waveMotion, 'none');
        assert.ok(!/\.wave[^{]*\{[^}]*animation/.test(store.generateCss(model)), 'nothing animating the lines');
        assert.ok(!store.generateHtml('demo', model).includes('/wave.js'), 'and no script for it');
    }
});

test('a theme saved before waveforms could move keeps the page and stylesheet it had', () => {
    const old = { ...store.defaultModel(), version: 12, modules: [{ type: 'progress', style: 'waveform', bars: 20, seed: 5 }] };
    const now = progressOf({ style: 'waveform', bars: 20, seed: 5 });

    assert.strictEqual(store.generateCss(store.normalizeModel(old)), store.generateCss(now));
    assert.match(store.generateHtml('demo', store.normalizeModel(old)), /<div class="wave track">(<i><\/i>){20}<\/div>/);
});

test('one that moves loads the script before app.js, and the rows are the same shape', () => {
    for (const waveMotion of wave.MOTIONS) {
        const html = page({ waveMotion, bars: 30, seed: 77, waveSpeed: 1.5 });

        assert.ok(html.indexOf('/wave.js') > 0 && html.indexOf('/wave.js') < html.indexOf('/app.js'));
        assert.ok(html.includes(`data-motion="${waveMotion}" data-speed="1.5" data-bars="30" data-seed="77"`));

        const shapes = [...html.matchAll(/ d="(M[^"]+)"/g)].map(match => match[1]);
        assert.strictEqual(shapes.length, 2);
        assert.strictEqual(shapes[0], shapes[1], 'or the played part would not lie over its track');
        assert.strictEqual(shapes[0].split('M').length - 1, 30, 'one shape per line');
    }
});

test('at rest a moving waveform is the still one, line for line', () => {
    const still = [...store.generateCss(progressOf({ style: 'waveform', w: 400, h: 100, bars: 24, seed: 9 }))
        .matchAll(/\{ height: (\d+)%; \}/g)].map(match => Number(match[1]));
    const shape = / d="(M[^"]+)"/.exec(page({ w: 400, h: 100, bars: 24, seed: 9, radius: 0, waveMotion: 'dance' }))[1];
    const moving = [...shape.matchAll(/v(\d+(?:\.\d+)?)h-/g)].map(match => Math.round(Number(match[1])));

    assert.deepStrictEqual(moving, still);
});

test('every line stays inside its box and never disappears, however it moves', () => {
    for (const motion of wave.MOTIONS) {
        for (const [count, seed] of [[8, 1], [48, 1234], [96, 9999]]) {
            const rest = wave.heights(count, seed);
            const move = wave.mover(motion, count, seed);
            let moved = 0;

            for (let t = 0; t < 60; t += 0.05) {
                rest.forEach((height, i) => {
                    const at = move(i, t);
                    const now = wave.level(height, at);
                    assert.ok(at >= -1 && at <= 1, `${motion} ${at}`);
                    assert.ok(now >= wave.SHORTEST && now <= 1, `${motion} line ${i} is ${now}`);
                    moved = Math.max(moved, Math.abs(now - height));
                });
            }
            assert.ok(moved > 0.2, 'and it does move');
            assert.ok(rest.every(height => wave.level(height, 0) === height), 'with no movement it is at rest');
        }
    }
});

test('the ends of a line are never rounded past half of it, even a thin one', () => {
    for (const size of [{ width: 60, height: 6, gap: 0, radius: 6 }, { width: 40, height: 50, gap: 12, radius: 6 }, { width: 400, height: 4, gap: 2, radius: 6 }]) {
        const d = wave.path(wave.heights(96, 3), size);
        assert.ok(!/NaN|Infinity|undefined/.test(d));
        for (const [, radius] of d.matchAll(/a(-?[\d.]+) /g)) assert.ok(Number(radius) > 0 && Number(radius) <= 6);
        for (const [, down] of d.matchAll(/v([\d.-]+)a/g)) assert.ok(Number(down) >= 0, 'nothing folds back on itself');
    }
});

test('nothing moves in a bar nobody can see', () => {
    assert.ok(!page({ waveMotion: 'dance', hidden: true }).includes('data-motion'));
    assert.ok(!page({ waveMotion: 'dance', hidden: true }).includes('/wave.js'));

    const off = store.normalizeModel({
        ...store.defaultModel(),
        modules: [{ type: 'progress', style: 'waveform', waveMotion: 'dance' }],
        properties: { showProgress: false }
    });
    assert.ok(!store.generateHtml('demo', off).includes('/wave.js'));
    // Another shape keeps the setting for later, and has no lines to move.
    assert.ok(!store.generateHtml('demo', progressOf({ style: 'bar', waveMotion: 'dance' })).includes('/wave.js'));
});

test('a theme picture has the waveform and runs nothing', () => {
    const picture = store.previewHtml(progressOf({ style: 'waveform', waveMotion: 'dance' }));

    assert.ok(!picture.includes('<script'));
    assert.match(picture, /<svg class="wave track"[^>]*><path d="M/);
});

test('a moving waveform takes the same colors, and a gradient runs across all of it', () => {
    const colors = { waveMotion: 'dance', trackColor: '#333333', fillColor: '#ff0000', fillTo: '#0000ff', w: 420 };
    const solid = store.generateCss(progressOf({ style: 'waveform', ...colors }));
    assert.match(ruleFor(solid, '.wave.track path'), /fill: #333333;/);
    assert.match(ruleFor(solid, '.wave.fill path'), /fill: #ff0000;/);
    assert.match(ruleFor(solid, '.wave.fill'), /width: 420px;/);

    const css = store.generateCss(progressOf({ style: 'waveform', ...colors, fillMode: 'gradient' }));
    assert.match(css, /\.wave\.fill stop \{ stop-color: #ff0000; \}/);
    assert.match(css, /\.wave\.fill stop \+ stop \{ stop-color: #0000ff; \}/);
    assert.match(page({ ...colors, fillMode: 'gradient' }), /gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="420" y2="0"/);
});

test('the box does not cut the ends off the first and last line', () => {
    // The default radius is 999, which made the box a pill around the lines.
    assert.match(ruleFor(store.generateCss(progressOf({ style: 'waveform', waveMotion: 'dance', radius: 999 })),
        '.progress-container'), /border-radius: 0;/);
});

test('the speed of a waveform is clamped, and what is saved comes back', () => {
    const speed = value => moduleOf(progressOf({ style: 'waveform', waveSpeed: value }), 'progress').waveSpeed;
    assert.deepStrictEqual([speed(undefined), speed(99), speed(-1), speed('"><script>'), speed(1.337)], [1, 3, 0.25, 1, 1.34]);

    const saved = JSON.parse(JSON.stringify(progressOf({ style: 'waveform', waveMotion: 'ripple', waveSpeed: 2 })));
    const { waveMotion, waveSpeed } = moduleOf(store.normalizeModel(saved), 'progress');
    assert.deepStrictEqual([waveMotion, waveSpeed], ['ripple', 2]);
});

test('a hidden progress bar is hidden whichever shape it is', () => {
    for (const style of ['bar', 'waveform']) {
        assert.match(ruleFor(store.generateCss(progressOf({ style, hidden: true })),
            '.progress-container'), /display: none;/);
    }
});

/* ------------------------------------------------- untrusted theme.json */

test('an unknown shape falls back to the bar rather than generating nothing', () => {
    const model = progressOf({ style: 'wave-form-deluxe' });

    assert.strictEqual(moduleOf(model, 'progress').style, 'bar');
    assert.ok(!store.generateCss(model).includes('.wave'));
});

test('the line count is clamped, so a theme cannot ask for ten thousand rules', () => {
    assert.strictEqual(moduleOf(progressOf({ style: 'waveform', bars: 99999 }), 'progress').bars, 96);
    assert.strictEqual(moduleOf(progressOf({ style: 'waveform', bars: -5 }), 'progress').bars, 8);
});

test('the seed is a number, not something that reaches the stylesheet', () => {
    const model = progressOf({ style: 'waveform', seed: '1; } body { display: none } .x {' });

    assert.strictEqual(moduleOf(model, 'progress').seed, 1);
    assert.ok(!store.generateCss(model).includes('display: none'));
});

test('the gap is clamped like every other number', () => {
    assert.strictEqual(moduleOf(progressOf({ style: 'waveform', barGap: 900 }), 'progress').barGap, 12);
    assert.strictEqual(moduleOf(progressOf({ style: 'waveform', barGap: -3 }), 'progress').barGap, 0);
});

test('a waveform theme survives a round trip through the model', () => {
    const saved = JSON.parse(JSON.stringify(progressOf({
        style: 'waveform', bars: 64, barGap: 3, seed: 1234
    })));

    const progress = moduleOf(store.normalizeModel(saved), 'progress');

    assert.strictEqual(progress.style, 'waveform');
    assert.strictEqual(progress.bars, 64);
    assert.strictEqual(progress.barGap, 3);
    assert.strictEqual(progress.seed, 1234);
});

/* ------------------------------------------------------ just for looks */

test('a bar that is just for looks is full in every shape, with no track and no knob', () => {
    const track = {
        bar: /\.progress-container \{ background: transparent; \}/,
        waveform: /\.wave\.track \{ display: none; \}/,
        squiggle: /\.progress-container::before \{ display: none; \}/
    };
    for (const [style, hidden] of Object.entries(track)) {
        const model = progressOf({ style, cosmetic: true, knob: 14 });
        const css = store.generateCss(model);

        // app.js writes the song's progress inline, so nothing less beats it.
        assert.match(css, /\.progress \{ width: 100% !important;/, style);
        assert.match(css, hidden, style);
        assert.ok(!css.includes('.progress-knob'), style);
        assert.ok(!store.generateHtml('demo', model).includes('progress-knob'), style);
        assert.strictEqual(moduleOf(model, 'progress').knob, 14, 'the knob is kept for when it is turned off again');
    }
});

test('a bar shows the song until somebody says otherwise', () => {
    for (const style of ['bar', 'waveform', 'squiggle']) {
        const model = progressOf({ style, knob: 14 });
        assert.strictEqual(moduleOf(model, 'progress').cosmetic, false);
        assert.ok(!store.generateCss(model).includes('!important; transition: none'));
        assert.ok(store.generateHtml('demo', model).includes('progress-knob'));
    }
});

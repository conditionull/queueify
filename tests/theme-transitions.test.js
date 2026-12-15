const assert = require('assert');
const test = require('node:test');

const store = require('../services/themeStore');

/**
 * Song-change animations: the art, title, and artist go out, the next song
 * comes in. app.js drives them with classes on the widget; the stylesheet
 * holds the animations themselves.
 */

const withTransition = (transition, art = {}) => store.normalizeModel({
    ...store.defaultModel(),
    modules: store.defaultModel().modules.map(module => (module.type === 'art' ? { ...module, ...art } : module)),
    properties: { ...store.defaultModel().properties, transition }
});

test('a theme saved before the animations changes songs the way it always did', () => {
    const model = store.normalizeModel({ version: 9, canvas: { width: 600, height: 200 }, modules: [{ type: 'art' }] });

    assert.strictEqual(model.properties.transition, 'none');
    assert.ok(!store.generateCss(model).includes('song-out'));
});

test('a new theme starts with one', () => {
    assert.strictEqual(store.normalizeModel(store.defaultModel()).properties.transition, 'slide');
});

test('every style writes its way out, its way in, and the text a beat behind the art', () => {
    for (const style of store.TRANSITIONS.filter(name => name !== 'none')) {
        const css = store.generateCss(withTransition(style));

        assert.match(css, /@keyframes qf-art-out \{/, style);
        assert.match(css, /@keyframes qf-text-in \{/, style);
        // A beat behind, however fast the animation runs.
        assert.match(css, /\.widget\.song-out \.title-wrapper \{ animation: qf-text-out [^;]+ \.0\d+s both; \}/, style);
        assert.match(css, /\.widget\.song-in \.artist-wrapper \{ animation: qf-text-in [^;]+ \.\d+s both; \}/, style);
        assert.match(css, /\.widget\.dir-prev \{ --qf-dir: -1; \}/, style);
    }
});

test('only transforms, opacity, and clip-path move - never a filter', () => {
    for (const style of store.TRANSITIONS.filter(name => name !== 'none')) {
        const css = store.generateCss(withTransition(style));
        const frames = css.slice(css.indexOf('/* Changing songs'));

        assert.ok(!/@keyframes qf-[^{]+\{[^}]*filter/.test(frames), style + ' animates a filter');
    }
});

test('a wipe runs the other way on a skip back, and a flip gets its depth', () => {
    assert.match(store.generateCss(withTransition('wipe')), /\.widget\.dir-prev\.song-in \.cover,\n\.widget\.dir-prev\.song-in \.canvas \{ animation: qf-art-in-back /);
    assert.match(store.generateCss(withTransition('flip')), /\.widget\.song-out,\n\.widget\.song-in \{ perspective: 900px; \}/);
});

test('spinning art keeps spinning through a song change', () => {
    const css = store.generateCss(withTransition('slide', { spin: 8 }));

    assert.match(css, /\.widget\.song-out \.canvas \{ animation: queueify-spin 8s linear infinite, qf-art-out /);
    assert.match(css, /\.widget\.song-in \.canvas \{ animation: queueify-spin 8s linear infinite, qf-art-in /);
});

test('an unknown animation from a doctored file is none', () => {
    assert.strictEqual(withTransition('explode').properties.transition, 'none');
});

test('the island squeezes the panel into a pill round its own middle and opens it back to its shape', () => {
    const model = withTransition('island');
    Object.assign(model.canvas, { width: 420, height: 158, radius: 44, inset: [6, 10, 36, 10] });
    const css = store.generateCss(model);

    // The panel runs 6 to 122 down, so its middle is at 64, not the canvas's 79.
    assert.match(css, /@keyframes qf-island-out \{ to \{ clip-path: inset\(48px 154px 78px 154px round 999px\); scale: \.94 \.86; \} \}/);
    assert.match(css, /@keyframes qf-island-shape \{ from \{ clip-path: inset\(48px 154px 78px 154px round 999px\); \} to \{ clip-path: inset\(6px 10px 36px 10px round 44px\); \} \}/);
    assert.match(css, /transform-origin: 210px 64px;/);
    // The shape and the body each move in one spring, with a plain ease
    // before them for a browser that does not know linear().
    assert.match(css, /\.widget\.song-in \{ animation: qf-island-shape \.62s cubic-bezier\([^)]+\) both, qf-island-body \.62s cubic-bezier\([^)]+\) both; \}\n\.widget\.song-in \{ animation: qf-island-shape \.62s linear\(0, [^)]+, 1\) both, qf-island-body \.62s linear\(0, [^)]+, 1\) both; \}/);
    assert.ok(!/@keyframes qf-island-(shape|body) \{[^}]*%/.test(css), 'no stops part of the way');
    // The other animations leave the panel alone.
    assert.ok(!store.generateCss(withTransition('slide')).includes('qf-island'));
});

test('every island fits the time the widget gives it, and stays inside its canvas', () => {
    for (const style of store.ISLAND_TRANSITIONS) {
        const css = store.generateCss(withTransition(style));
        const timing = css.match(/--qf-out-ms: (\d+); --qf-in-ms: (\d+);/);
        const [outMs, inMs] = timing ? [Number(timing[1]), Number(timing[2])] : [240, 640];
        const out = Number(css.match(/\.widget\.song-out \{ animation: qf-island-out ([\d.]+)s/)[1]);
        const shape = Number(css.match(/\.widget\.song-in \{ animation: qf-island-shape ([\d.]+)s/)[1]);
        assert.ok(out * 1000 <= outMs + 10 && shape * 1000 <= inMs, style);
    }

    // Dynamic Island's panel: 400 wide, with 10px either side. Bounce never
    // squashes wider than that.
    const island = transition => store.normalizeModel({
        ...withTransition(transition),
        canvas: { ...store.defaultModel().canvas, width: 420, height: 158, inset: [6, 10, 36, 10], radius: 44 }
    });
    const bounce = store.generateCss(island('island-bounce'));
    const wide = Number(bounce.match(/qf-island-out \{ to \{ clip-path: [^;]+; scale: ([\d.]+) /)[1]);
    assert.ok(wide > 1 && (wide - 1) * 400 / 2 <= 10, `bounce reaches ${(wide - 1) * 200}px out`);

    // Slide closes to a ball as tall as the island, at its left end, and
    // never moves or scales the island itself.
    const slide = store.generateCss(island('island-slide'));
    assert.match(slide, /qf-island-out \{ to \{ clip-path: inset\(6px 294px 36px 10px round 999px\); scale: 1; \} \}/);
    assert.ok(!/qf-island-(out|body)[^}]*translate: calc/.test(slide));
});

test('glitch tears the parts into slices without a filter', () => {
    const css = store.generateCss(withTransition('glitch'));

    assert.match(css, /@keyframes qf-art-out \{ 0% \{ clip-path: inset\(-40px\)/);
    assert.match(css, /\.widget\.song-out \.cover,\n\.widget\.song-out \.canvas \{ animation: qf-art-out \.2s linear both; \}/);
    assert.ok(!/@keyframes qf-[a-z-]+ \{[^@]*filter/.test(css));
});

test('a requester label can show as the song starts, with the panel growing round it', () => {
    const model = store.normalizeModel({
        ...store.defaultModel(),
        canvas: { ...store.defaultModel().canvas, width: 420, height: 158, inset: [6, 10, 36, 10] },
        labels: [{ text: 'Requested by {requester}', x: 30, y: 122, w: 360, h: 22, showFor: 5 }]
    });
    const css = store.generateCss(model);

    assert.ok(store.extraMarkup(model).includes('data-show-for="5"'));
    assert.match(css, /\.widget:not\(\.revealing\) \.qlabel-l0 \{\n    opacity: 0;/);
    // 158 tall, the label ends at 144, and the panel stops 12px under it.
    assert.match(css, /\.widget\.revealing::before \{\n    bottom: 2px;/);

    // All song long, as labels always were: nothing new is written.
    const always = store.normalizeModel({ ...model, labels: [{ ...model.labels[0], showFor: 0 }] });
    assert.ok(!store.generateCss(always).includes('revealing'));
    assert.ok(!store.extraMarkup(always).includes('data-show-for'));
    // Only a label naming the requester can, since that is what shows it.
    const plain = store.normalizeModel({ ...model, labels: [{ ...model.labels[0], text: 'Now playing' }] });
    assert.ok(!store.generateCss(plain).includes('revealing'));
});

test('the song change runs at the theme\'s speed, and tells the widget how long to wait', () => {
    const at = (style, speed) => store.generateCss(store.normalizeModel({
        ...withTransition(style),
        properties: { ...withTransition(style).properties, transitionSpeed: speed }
    }));

    // The usual pace changes nothing, so an older theme's stylesheet is the same.
    assert.strictEqual(at('slide', 1), store.generateCss(withTransition('slide')));
    assert.ok(!at('slide', 1).includes('--qf-out-ms'));

    // Twice as fast: half the time, and the widget waits half as long.
    const fast = at('slide', 2);
    assert.match(fast, /qf-art-in \.23s /);
    assert.match(fast, /--qf-out-ms: 120; --qf-in-ms: 320;/);

    // Slide on the island is slower at its own pace, and a speed scales that.
    assert.match(at('island-slide', 1), /--qf-out-ms: 420; --qf-in-ms: 1120;/);
    assert.match(at('island-slide', 2), /--qf-out-ms: 210; --qf-in-ms: 560;/);
    // Sped back up to the usual pace, it needs no timings of its own.
    assert.ok(!at('island-slide', 1.75).includes('--qf-out-ms'));

    // A speed out of range is brought back into it; none at all is 1.
    assert.strictEqual(store.normalizeModel({ properties: { transitionSpeed: 9 } }).properties.transitionSpeed, 2.5);
    assert.strictEqual(store.normalizeModel({ properties: {} }).properties.transitionSpeed, 1);
});

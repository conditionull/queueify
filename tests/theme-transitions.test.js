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
        // Writing goes over the words themselves, not over their box.
        const artist = style === 'write' ? 'artist' : 'artist-wrapper';
        assert.match(css, new RegExp(`\\.widget\\.song-in \\.${artist} \\{ animation: qf-text-in [^;]+ \\.\\d+s both; \\}`), style);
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

test('writing goes title, artist, then the rest, and the widget waits for all of it', () => {
    const model = store.normalizeModel({
        ...withTransition('write'),
        labels: [{ text: 'requested by {requester}' }, { text: '{queue} waiting' }],
        icons: [{ name: 'heart' }, { name: 'heart', motion: 'own' }, { name: 'spellbook' }]
    });
    const css = store.generateCss(model);
    const starts = [...css.matchAll(/^(\.widget\.song-in [^{]*)\{ animation: (?:qf-text-in|qf-draw) ([\d.]+)s linear ([\d.]+)s both; \}/gm)]
        .map(([, who, takes, from]) => ({ who, from: Number(from), done: Number(from) + Number(takes) }));

    assert.deepStrictEqual(starts.map(({ who }) => who.trim()), [
        '.widget.song-in .title', '.widget.song-in .artist',
        // Not the counter, which has moves of its own, a moving icon, or a drawing.
        '.widget.song-in .qlabel-l0 .qlabel-text', '.widget.song-in .icon-i0 > svg > *'
    ]);
    assert.ok(starts[0].from < starts[1].from && starts[1].from < starts[2].from);
    const waits = Number(/--qf-in-ms: (\d+);/.exec(css)[1]);
    assert.ok(starts.every(({ done }) => done * 1000 <= waits), 'nothing is cut short');

    // The edge only ever goes forward, and leaves nothing hidden.
    const edges = [...css.slice(css.indexOf('@keyframes qf-text-in')).split('\n')[0].matchAll(/, calc\((-?[\d.]+)% [^,]*-30%, calc\((-?[\d.]+)%/g)].map(([, top, bottom]) => [Number(top), Number(bottom)]);
    assert.ok(edges.length > 10);
    for (let at = 1; at < edges.length; at += 1) assert.ok(edges[at][0] >= edges[at - 1][0] && edges[at][1] >= edges[at - 1][1]);
    assert.deepStrictEqual(edges[edges.length - 1], [100, 100]);

    const slow = store.generateCss({ ...model, properties: { ...model.properties, transitionSpeed: 0.5 } });
    assert.match(slow, /\.widget\.song-in \.title \{ animation: qf-text-in 1\.7s /);
    assert.match(slow, new RegExp(`--qf-in-ms: ${waits * 2};`));
});

test('an unknown animation from a doctored file is none', () => {
    assert.strictEqual(withTransition('explode').properties.transition, 'none');
});

test('the island squeezes the panel into a pill round its own middle and opens it back to its shape', () => {
    const model = withTransition('island');
    Object.assign(model.canvas, { width: 420, height: 158, radius: 44, inset: [6, 10, 36, 10] });
    // Inside the panel, so it is the panel alone that is measured.
    for (const part of model.modules) Object.assign(part, { x: 40, y: 40, w: 60, h: 40 });
    const css = store.generateCss(model);

    // The panel runs 6 to 122 down, so its middle is at 64, not the canvas's 79.
    const open = String.raw`clip-path: inset\(6px 10px 36px 10px round 44px\);`;
    const pill = String.raw`clip-path: inset\(48px 154px 78px 154px round 16px\);`;
    assert.match(css, new RegExp(`@keyframes qf-island-close \\{ from \\{ ${open} \\} to \\{ ${pill} \\} \\}`));
    assert.match(css, new RegExp(`@keyframes qf-island-shape \\{ from \\{ ${pill} \\} to \\{ ${open} \\} \\}`));
    assert.match(css, /transform-origin: 210px 64px;/);
    // The shape and the body each move in one spring, with a plain ease
    // before them for a browser that does not know linear().
    assert.match(css, /\.widget\.song-in \{ animation: qf-island-shape \.62s cubic-bezier\([^)]+\) both, qf-island-body \.62s cubic-bezier\([^)]+\) both; \}\n\.widget\.song-in \{ animation: qf-island-shape \.62s linear\(0, [^)]+, 1\) both, qf-island-body \.62s linear\(0, [^)]+, 1\) both; \}/);
    assert.ok(!/@keyframes qf-island-(shape|body|close|leave) \{[^}]*%/.test(css), 'no stops part of the way');
    // The other animations leave the panel alone.
    assert.ok(!store.generateCss(withTransition('slide')).includes('qf-island'));
});

test('every island fits the time the widget gives it, and stays inside its canvas', () => {
    for (const style of store.ISLAND_TRANSITIONS) {
        const css = store.generateCss(withTransition(style));
        const timing = css.match(/--qf-out-ms: (\d+); --qf-in-ms: (\d+);/);
        const [outMs, inMs] = timing ? [Number(timing[1]), Number(timing[2])] : [240, 640];
        // Each animation's length, and the delay some start with.
        const longest = state => Math.max(...css.split('\n').filter(line => line.startsWith(`.widget.${state} { animation: qf-island`))
            .flatMap(line => [...line.matchAll(/qf-island-[a-z]+ ([\d.]+)s (?:[^,;()]|\([^)]*\))*?(?: ([\d.]+)s)? both/g)])
            .map(found => (Number(found[1]) + Number(found[2] || 0)) * 1000));
        assert.ok(longest('song-out') > 100 && longest('song-out') <= outMs + 10, style);
        assert.ok(longest('song-in') > 100 && longest('song-in') <= inMs, style);
    }

    // Dynamic Island's panel: 400 wide, with 10px either side. Bounce never
    // squashes wider than that.
    const island = transition => store.normalizeModel({
        ...withTransition(transition),
        canvas: { ...store.defaultModel().canvas, width: 420, height: 158, inset: [6, 10, 36, 10], radius: 44 }
    });
    const bounce = store.generateCss(island('island-bounce'));
    const wide = Number(bounce.match(/qf-island-leave \{ from \{[^}]*\} to \{ scale: ([\d.]+) /)[1]);
    assert.ok(wide > 1 && (wide - 1) * 400 / 2 <= 10, `bounce reaches ${(wide - 1) * 200}px out`);

    // Slide closes to a ball as tall as the island, at its left end, and
    // never moves or scales the island itself.
    const slide = store.generateCss(island('island-slide'));
    assert.match(slide, /qf-island-close \{ from \{[^}]*\} to \{ clip-path: inset\(6px 294px 36px 10px round 58px\); \} \}/);
    assert.match(slide, /qf-island-leave \{ from \{[^}]*\} to \{ scale: 1; \} \}/);
});

test('no island jumps: every move says where it starts, in shapes that blend', () => {
    for (const style of store.ISLAND_TRANSITIONS) {
        const css = store.generateCss(withTransition(style));
        const moves = [...css.matchAll(/@keyframes (qf-island-[a-z]+) \{ from \{ ([^}]*) \} to \{ ([^}]*) \} \}/g)];
        assert.strictEqual(moves.length, 4, style);

        for (const [, name, from, to] of moves) {
            // Without a start, clip-path begins at none, which cannot turn
            // into a shape gradually: the panel became a pill in one frame.
            assert.strictEqual(from.includes('clip-path'), to.includes('clip-path'), `${style} ${name}`);
            // 999px corners are round after one frame, whatever they came from.
            assert.ok(!/999px/.test(from + to), `${style} ${name}`);
        }
        // One ends where the next begins.
        const at = name => moves.find(move => move[1] === 'qf-island-' + name);
        assert.strictEqual(at('close')[3], at('shape')[2], style);
        assert.strictEqual(at('leave')[3], at('body')[2], style);
        assert.strictEqual(at('close')[2], at('shape')[3], style);
    }
});

test('a part sticking out over the panel is not cut off when the island moves', () => {
    const model = withTransition('island-bounce');
    Object.assign(model.canvas, { width: 420, height: 158, radius: 44, inset: [20, 10, 36, 10] });
    for (const part of model.modules) Object.assign(part, { x: 40, y: 40, w: 60, h: 40 });
    const open = () => store.generateCss(model).match(/qf-island-close \{ from \{ clip-path: ([^;]+);/)[1];
    assert.strictEqual(open(), 'inset(20px 10px 36px 10px round 44px)');

    // The art 4px from the top, over an edge that is 20px down.
    const art = model.modules.find(part => part.type === 'art');
    Object.assign(art, { y: 4, hidden: false });
    assert.strictEqual(open(), 'inset(4px 10px 36px 10px round 0px)');
    art.hidden = true;
    assert.strictEqual(open(), 'inset(20px 10px 36px 10px round 44px)');
});

test('squeeze and bloom go different ways, on a thin bar too', () => {
    const bar = style => {
        const model = withTransition(style);
        Object.assign(model.canvas, { width: 414, height: 40, radius: 28 });
        return store.generateCss(model).match(/@keyframes qf-island-leave \{ from \{[^}]*\} to \{ ([^}]*) \} \}/)[1];
    };

    // Squeeze stays where it is; bloom lifts a little, well short of the bar's height, and fades.
    assert.ok(!/translate|opacity/.test(bar('island')));
    const lift = Number(bar('island-bloom').match(/translate: 0 -([\d.]+)px/)[1]);
    assert.ok(lift >= 8 && lift <= 16, lift + 'px');
    assert.match(bar('island-bloom'), /opacity: 0;/);
});

test('bloom starts to open before the ball has settled, so it never stops in between', () => {
    const css = store.generateCss(withTransition('island-bloom'));
    const line = css.split('\n').filter(row => row.startsWith('.widget.song-in {') && row.includes('linear(')).pop();
    const [, wait] = line.match(/qf-island-shape [\d.]+s linear\([^)]*\) ([\d.]+)s both/);
    const [, land] = line.match(/qf-island-body ([\d.]+)s linear\([^)]*\) both/);
    assert.ok(Number(wait) <= Number(land) * 0.2, `opens ${wait}s in, lands over ${land}s`);
});

test('the bigger the panel, the less of it an island closes, and the longer it takes', () => {
    const sized = (style, width, height) => {
        const model = withTransition(style);
        Object.assign(model.canvas, { width, height, radius: 28 });
        for (const part of model.modules) Object.assign(part, { x: 10, y: 10, w: 60, h: 20 });
        const css = store.generateCss(model);
        const [top, right, bottom, left] = css.match(/qf-island-close \{ from \{[^}]*\} to \{ clip-path: inset\(([^)]*) round/)[1].split(' ').map(parseFloat);
        return { wide: (width - left - right) / width, tall: (height - top - bottom) / height, out: Number((css.match(/--qf-out-ms: (\d+)/) || [0, 240])[1]) };
    };

    for (const style of ['island', 'island-bloom']) {
        const [bar, middle, big] = [[414, 40], [680, 160], [560, 380]].map(([w, h]) => sized(style, w, h));
        assert.ok(bar.wide < 0.3 && bar.out === 240, style);
        assert.ok(bar.wide < middle.wide && middle.wide < big.wide && big.wide > 0.55 && big.tall > 0.55, style);
        assert.ok(bar.out < middle.out && middle.out < big.out, style);
    }

    // Slide leaves a ball on a bar. On a panel taller than it is wide it goes
    // up instead, where it used to have nowhere to go.
    const ball = sized('island-slide', 414, 40);
    assert.ok(Math.abs(ball.wide * 414 - 40) < 1 && ball.tall === 1);
    const tall = sized('island-slide', 300, 400);
    assert.ok(tall.wide === 1 && tall.tall < 0.6);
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
    // On a small panel: a bigger one takes longer, see the test for that.
    const slide = speed => {
        const model = withTransition('island-slide');
        Object.assign(model.canvas, { width: 414, height: 40 });
        model.properties.transitionSpeed = speed;
        return store.generateCss(model);
    };
    assert.match(slide(1), /--qf-out-ms: 420; --qf-in-ms: 1120;/);
    assert.match(slide(2), /--qf-out-ms: 210; --qf-in-ms: 560;/);
    // Sped back up to the usual pace, it needs no timings of its own.
    assert.ok(!slide(1.75).includes('--qf-out-ms'));

    // A speed out of range is brought back into it; none at all is 1.
    assert.strictEqual(store.normalizeModel({ properties: { transitionSpeed: 9 } }).properties.transitionSpeed, 2.5);
    assert.strictEqual(store.normalizeModel({ properties: {} }).properties.transitionSpeed, 1);
});

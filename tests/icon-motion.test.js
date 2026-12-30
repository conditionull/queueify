const assert = require('assert');
const test = require('node:test');

const store = require('../services/themeStore');
const iconMotion = require('../services/iconMotion');

/**
 * Icons that move: a few motions for any icon, and some made for one drawing.
 *
 * The wrapper holds the icon's rotation and shadow, so only the <svg> and its
 * shapes may ever be animated.
 */

const withIcons = (icons) => store.normalizeModel({ ...store.defaultModel(), icons });
const motionCss = (icons) => (store.generateCss(withIcons(icons)).split('/* Icons that move.')[1] || '').split('\n/* ')[0];
const SIMPLE = iconMotion.SIMPLE.map(([id]) => id);

test('an icon is still until it is told to move, and adds nothing to the theme', () => {
    const model = withIcons([{ name: 'heart' }, { name: 'audio-lines' }]);

    assert.deepStrictEqual(model.icons.map(icon => [icon.motion, icon.motionSpeed]), [['none', 0.3], ['none', 0.3]]);
    assert.strictEqual(motionCss([{ name: 'heart' }]), '');
    assert.ok(!store.generateCss(model).includes('--qf-on'));
    assert.match(store.generateHtml('demo', model), /<path d="M2 10v3" \/>/, 'drawn as Lucide draws it');
});

test('a theme saved before icons could move keeps the page and stylesheet it had', () => {
    const icon = { name: 'star', x: 40, y: 20, rotate: 30, shadow: 4 };
    const old = store.normalizeModel({ ...store.defaultModel(), version: 12, icons: [icon] });
    const now = withIcons([{ ...icon, motion: 'none', motionSpeed: 2 }]);

    assert.strictEqual(store.generateCss(old), store.generateCss(now));
    assert.strictEqual(store.generateHtml('demo', old), store.generateHtml('demo', now));
});

test('a drawing made of moving parts has all of them', () => {
    for (const name of ['blue-flowers', 'wild-grass', 'block-sheep']) {
        // Painted ones are pictures side by side, and the rest are groups.
        const body = store.iconBody(name);
        const parts = (body.match(/<image /g) || body.match(/^\s*<g[ >]|> *<g>|<\/g>\s*<g/g)).length;
        for (const [, child] of motionCss([{ name, motion: 'own' }]).matchAll(/ > svg > :nth-child\((\d+)\) \{/g)) {
            assert.ok(Number(child) <= parts, `${name} has no part ${child}`);
        }
    }
});

test('every simple motion works on any icon', () => {
    assert.ok(SIMPLE.length >= 5);
    for (const motion of SIMPLE) {
        const css = motionCss([{ name: 'gamepad-2', motion }]);
        assert.match(css, new RegExp(`\\.icon-i0 > svg \\{[^}]*animation: queueify-icon-${motion} `), motion);
        assert.ok(css.includes(`@keyframes queueify-icon-${motion} {`), motion);
    }
});

test('a motion made for one icon is only for that icon', () => {
    for (const name of iconMotion.OWN) assert.strictEqual(withIcons([{ name, motion: 'own' }]).icons[0].motion, 'own', name);

    assert.strictEqual(withIcons([{ name: 'gamepad-2', motion: 'own' }]).icons[0].motion, 'none');
    assert.strictEqual(withIcons([{ name: 'gamepad-2', motion: 'constructor' }]).icons[0].motion, 'none');
    assert.strictEqual(iconMotion.describe('constructor', '<path/>'), null);
});

test('every keyframe asked for is there once, and ends where it starts', () => {
    const everything = [...iconMotion.OWN.map(name => ({ name, motion: 'own' })), ...SIMPLE.map(motion => ({ name: 'star', motion }))];

    for (let at = 0; at < everything.length; at += 12) {
        const css = motionCss(everything.slice(at, at + 12));
        const asked = new Set([...css.matchAll(/animation: (queueify-icon-[\w-]+) /g)].map(match => match[1]));
        const there = [...css.matchAll(/@keyframes (queueify-icon-[\w-]+) \{\n([\s\S]*?)\n\}/g)];

        assert.deepStrictEqual([...asked].sort(), there.map(match => match[1]).sort());
        assert.ok(!/NaN|undefined|Infinity|null/.test(css));

        for (const [, name, body] of there) {
            // Turning all the way round, or a pattern moved along by its own
            // length, looks the same at both ends without being the same.
            if (/spin|signal/.test(name)) continue;
            const line = percent => new RegExp(`^    ${percent}% \\{ (.*) \\}$`, 'm').exec(body)[1]
                .replace(/ animation-timing-function: [^;]+(\([^)]*\))?;/, '');
            assert.strictEqual(line(0), line(100), `${name} would jump each time round`);
        }
    }
});

test('the wrapper is never animated: it holds the rotation and the shadow', () => {
    const css = store.generateCss(withIcons(iconMotion.OWN.map(name => ({ name, motion: 'own', rotate: 20, shadow: 5 }))));

    for (const [, selector] of css.matchAll(/([^\n}]*icon-i\d+[^\n{]*) \{[^}]*animation: queueify-icon/g)) {
        assert.match(selector, / > svg/, selector);
    }
    assert.match(css, /\.icon-i0 \{[^}]*transform: rotate\(20deg\);/);
});

/**
 * Chromium rounds a picture that moves to whole pixels as long as it is square
 * to the page, and a slow icon then stands still and jumps. See STEADY.
 */
test('nothing moves or grows while square to the page', () => {
    const everything = [...iconMotion.OWN.map(name => ({ name, motion: 'own' })), ...SIMPLE.map(motion => ({ name: 'star', motion }))];
    const css = everything.map(icon => motionCss([icon])).join('\n');
    const moves = [...css.matchAll(/transform: ([^;]+);/g)].map(match => match[1]);

    assert.ok(moves.length > 50);
    for (const move of moves) assert.match(move, /rotate\(|skewX\(/, move);
});

test('the heart only rests once, after both of its beats', () => {
    const css = motionCss([{ name: 'heart', motion: 'own' }]);
    const sizes = [...css.matchAll(/^    (\d+)% \{ transform: \S+ scale\((?:1|calc\(1 \+ var\(--qf-on, 1\) \* ([\d.]+)\)),/gm)]
        .map(([, at, more]) => [Number(at), Number(more || 0)]);

    const beats = sizes.filter(([, more], at) => at && at < sizes.length - 1 && more > sizes[at - 1][1] && more > sizes[at + 1][1]);
    assert.strictEqual(beats.length, 2);
    assert.ok(beats[0][1] > beats[1][1], 'the first is the strong one');
    assert.ok(sizes.filter(([at]) => at > beats[0][0] && at < beats[1][0]).every(([, more]) => more > 0.02));
});

test('everything stops with the music, and eases back to rest', () => {
    const css = motionCss([{ name: 'bell', motion: 'own' }, { name: 'star', motion: 'bounce' }]);

    for (const target of ['.icon-i0 > svg', '.icon-i0 > svg > :nth-child(1)', '.icon-i1 > svg']) {
        assert.ok(css.includes(`.widget.paused ${target}`), target);
    }
    assert.match(css, /\.widget\.paused \.icon-i0 \{ --qf-on: 0; \}/);
    assert.match(css, /@property --qf-on \{ syntax: '<number>'; inherits: true; initial-value: 1; \}/);

    // Every movement is multiplied by it, but for the hair's turn that keeps
    // it steady. A record is the one thing that
    // stops where it is.
    for (const [, name, body] of css.matchAll(/@keyframes (queueify-icon-[\w-]+) \{\n([\s\S]*?)\n\}/g)) {
        const left = body.replaceAll('rotate(.03deg) ', '').replace(/calc\((?:[^()]|\([^()]*\))*\)/g, 'at rest');
        assert.ok(!/(?:rotate|translate[XY]|skewX)\((?!0|at rest)/.test(left), `${name}: ${left}`);
        assert.ok(!/scale\((?!(?:1|at rest), (?:1|at rest)\))/.test(left), `${name}: ${left}`);
    }
});

test('the speed is clamped and divides the time a motion takes', () => {
    const speed = motionSpeed => withIcons([{ name: 'star', motion: 'spin', motionSpeed }]).icons[0].motionSpeed;
    assert.deepStrictEqual([speed(undefined), speed(99), speed(0), speed('1; } body {'), speed(1.337)], [0.3, 3, 0.1, 0.3, 1.34]);

    assert.match(motionCss([{ name: 'star', motion: 'spin' }]), /queueify-icon-spin 13\.333s linear infinite/, 'calm until it is changed');
    assert.match(motionCss([{ name: 'star', motion: 'spin', motionSpeed: 1 }]), /queueify-icon-spin 4s linear infinite/);
    // The editor writes the speed itself when it adds an icon.
    const editor = require('fs').readFileSync(require('path').join(__dirname, '..', 'setup', 'public', 'editor.html'), 'utf8');
    assert.strictEqual(Number(/const ICON_SPEED = ([\d.]+);/.exec(editor)[1]), iconMotion.USUAL_SPEED);
    assert.match(motionCss([{ name: 'star', motion: 'spin', motionSpeed: 2 }]), /queueify-icon-spin 2s linear infinite/);
});

test('a hidden icon does not move', () => {
    assert.strictEqual(motionCss([{ name: 'star', motion: 'spin', hidden: true }]), '');
});

test('motion survives a round trip through the model', () => {
    const saved = JSON.parse(JSON.stringify(withIcons([{ name: 'flame', motion: 'own', motionSpeed: 1.5 }])));
    const [icon] = store.normalizeModel(saved).icons;
    assert.deepStrictEqual([icon.motion, icon.motionSpeed], ['own', 1.5]);
});

test('the page and the editor draw an icon with the same shapes', () => {
    for (const name of iconMotion.OWN) {
        const model = withIcons([{ name, motion: 'own' }]);
        const [{ body, own }] = store.iconsOf(model);

        assert.ok(own.label && own.words && own.body, name);
        assert.ok(store.generateHtml('demo', model).includes(`stroke-linejoin="round">${own.body}</svg>`), name);
        assert.ok(store.generateHtml('demo', withIcons([{ name }])).includes(`stroke-linejoin="round">${body}</svg>`), name);
    }
    assert.ok(!('own' in store.iconsOf(withIcons([{ name: 'star' }]))[0]));
});

/**
 * The bars are drawn longer than Lucide's, with a dash along them that is as
 * long as the bar should be. With the animation off - as in the theme pictures
 * - that has to come out as exactly the lines Lucide has.
 */
test('bars at rest are the lines Lucide draws', () => {
    // Either way up: a line down from the top or up from the foot.
    const line = shape => {
        const [, x, y, to, way] = /M([\d.]+) ([\d.]+)([vV])(-?[\d.]+)/.exec(shape);
        const end = to === 'V' ? Number(way) : Number(y) + Number(way);
        return { x: Number(x), from: Number(y), end, up: end < Number(y) };
    };

    for (const name of ['audio-lines', 'chart-no-axes-column']) {
        const [{ body, own }] = store.iconsOf(withIcons([{ name, motion: 'own' }]));
        const css = motionCss([{ name, motion: 'own' }]);
        const theirs = body.match(/<path[^>]*>/g).map(line);
        const ours = own.body.match(/<path[^>]*>/g).map(line);
        assert.strictEqual(ours.length, theirs.length, name);

        ours.forEach((path, at) => {
            const [, dash, gap, offset] = new RegExp(`:nth-child\\(${at + 1}\\) \\{\\n    ` +
                'stroke-dasharray: ([\\d.]+)px ([\\d.]+)px; stroke-dashoffset: ([\\d.]+)px;').exec(css).map(Number);
            const start = Number(dash) + Number(gap) - Number(offset);
            const way = path.up ? -1 : 1;
            const drawn = [path.from + way * start, path.from + way * (start + Number(dash))].sort((a, b) => a - b);
            const wanted = [theirs[at].from, theirs[at].end].sort((a, b) => a - b);

            assert.strictEqual(path.x, theirs[at].x, name);
            drawn.forEach((value, end) => assert.ok(Math.abs(value - wanted[end]) < 0.01, `${name} bar ${at + 1}: ${drawn} is not ${wanted}`));
        });
    }
});

/**
 * These motions move Lucide's own shapes by where they come in the drawing. If
 * an update to Lucide redraws one, look at its motion again, and then change
 * what is here.
 */
test('the drawings are still the ones their motions were made for', () => {
    const starts = {
        'volume-2': ['M11 4.7', 'M16 9a5', 'M19.364'],
        'volume-1': ['M11 4.7', 'M16 9a5'],
        bell: ['M10.268 21', 'M3.262 15'],
        heart: ['M2 9.5'],
        flame: ['M12 3q1'],
        'audio-waveform': ['M2 13a2 2 0 0 0 2-2V7a2 2 0 0 1 4 0v13a2 2 0 0 0 4 0V4a2 2 0 0 1 4 0v13a2 2 0 0 0 4 0v-4a2 2 0 0 1 2-2'],
        activity: ['M22 12h']
    };
    for (const [name, wanted] of Object.entries(starts)) {
        const shapes = [...store.iconBody(name).matchAll(/<path d="([^"]+)"/g)].map(match => match[1]);
        assert.strictEqual(shapes.length, wanted.length, name);
        shapes.forEach((shape, at) => assert.ok(shape.startsWith(wanted[at]), `${name} ${at + 1}: ${shape}`));
    }
    for (const name of iconMotion.OWN) assert.ok(store.iconBody(name), `${name} is in Lucide`);
});

test('the picker gets every motion made for an icon', () => {
    const css = iconMotion.pickerRules();
    for (const name of iconMotion.OWN) assert.ok(css.includes(`.icon-choice.moves-${name} > svg`), name);
});

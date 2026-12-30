/**
 * How a theme's icons move.
 *
 * Two kinds. The simple motions move a whole icon, so they work on all of
 * Lucide. The others are made for one drawing - the bars of `audio-lines` rise
 * and fall one by one, the waves of `volume-2` leave the speaker - and only
 * that icon can have them. In a theme those are all called 'own'.
 *
 * It is CSS and nothing else, so an icon moves the same in the widget and in
 * the editor's preview, which share the stylesheet.
 *
 * Four rules keep it from looking broken:
 *
 * - The wrapper is never animated. It carries the icon's rotation and drop
 *   shadow, and the song changes fade it. Only the <svg> and its shapes move
 * - With the animation off, an icon is Lucide's drawing. The theme pictures
 *   are drawn with every animation off
 * - When the music stops, an icon eases back to rest from wherever it was. It
 *   does not freeze half way through a jump. Every keyframe is multiplied by
 *   --qf-on, which goes from 1 to 0 while the animation itself is held still.
 *   An OBS too old to know @property goes to rest at once instead. The two
 *   that stop where they are, the record and the waveform, say why
 *
 * - Nothing moves or grows without STEADY. The browser rounds a moving picture
 *   to whole pixels as long as it is square to the page, so a small icon that
 *   moves slowly stood still and then jumped, up to a pixel at a time. Turned
 *   by even a hair, it is drawn between the pixels. Measured frame by frame,
 *   `float` stood still for four frames out of five without it
 *
 * Movement is written as `transform`, not `translate` or `rotate`: OBS 28 to
 * 30 has a Chromium from before those were properties of their own.
 */

// How fast an icon moves until somebody changes it. At 1 the movement pulls the
// eye off the game, so it starts out calm.
const USUAL_SPEED = 0.3;

const ON = 'var(--qf-on, 1)';
const round = value => Math.round(value * 1000) / 1000;

/** `value`, as long as the music plays, and nothing once it has stopped. */
const by = (value, unit = '') => (value ? `calc(${ON} * ${round(value)}${unit})` : `0${unit}`);

/** A scale or an opacity that is `value` while the music plays, and 1 after. */
const from1 = value => (value === 1 ? '1' : `calc(1 + ${ON} * ${round(value - 1)})`);

const scale = (x, y = x) => `scale(${from1(x)}, ${from1(y)})`;

// Far too small a turn to see. First in a transform, and in every one of its
// keyframes, so that it never changes along the way. Not needed for what
// already turns or leans.
const STEADY = 'rotate(.03deg)';

/* --------------------------------------------------------- the bars */

// A gap longer than any bar, so a dashed line only ever shows one dash.
const GAP = 99;

// How tall a bar is as it goes, from its shortest to its tallest. Each bar
// starts somewhere else in this and takes its own time over it, so no two are
// ever in step.
const LEVELS = [0.3, 0.95, 0.45, 1, 0.2, 0.72, 0.08, 0.6];
const TIMES = [0, 11, 24, 38, 51, 65, 81, 92];

/**
 * A bar that grows and shrinks.
 *
 * It is a line as long as the bar ever gets, with one dash along it that is as
 * long as the bar is now. Scaling the line would flatten its round ends; a
 * dash has round ends of its own at any length.
 *
 * `rest` is the length Lucide draws. `low` is what is left of it once the
 * music stops. `end` is for bars that stand on the ground: they only grow
 * upward, where the others grow both ways from the middle.
 */
function bar({ child, most, rest, low, seconds, turn, end = false }) {
    const dash = length => {
        const plain = typeof length === 'number';
        // Where the dash starts: the bar's foot, or whatever centers it.
        const back = end ? GAP : GAP - most / 2;
        const per = end ? 1 : 1.5;
        return plain
            ? `stroke-dasharray: ${length}px ${GAP}px; stroke-dashoffset: ${round(back + per * length)}px;`
            : `stroke-dasharray: calc(${low}px + ${ON} * ${round(length.up)}px) ${GAP}px; ` +
              `stroke-dashoffset: calc(${round(back + per * low)}px + ${ON} * ${round(per * length.up)}px);`;
    };

    const frames = TIMES.map((time, at) => {
        const level = LEVELS[(at + turn) % LEVELS.length];
        return [time, dash({ up: level * (most - low) })];
    });

    return {
        child, name: `bar-${end ? 'up' : 'mid'}-${most}-${low}-${turn}`, seconds, ease: 'ease-in-out',
        still: dash(rest),
        frames: [...frames, [100, frames[0][1]]]
    };
}

const bars = list => list.map((entry, at) => bar({ ...entry, child: at + 1, turn: (at * 3) % LEVELS.length }));

/* ------------------------------------------------------ the motions */

/**
 * Each motion is a list of moving parts:
 *   child    which shape of the drawing moves, counted from 1. Left out, the
 *            whole icon does
 *   name     what its keyframes are called
 *   seconds  how long it takes at speed 1
 *   frames   [percent, declarations]
 *   ease     between those frames
 *   origin   what it turns or grows around
 *   still    what the shape needs to look like Lucide's with no animation
 */
const SIMPLE = {
    pulse: {
        label: 'Pulse',
        parts: [{
            name: 'pulse', seconds: 1.7, ease: 'ease-in-out',
            frames: [[0, `transform: ${STEADY} ${scale(1)};`], [50, `transform: ${STEADY} ${scale(1.16)};`], [100, `transform: ${STEADY} ${scale(1)};`]]
        }]
    },
    // It stops where it is, like the record. Going back to upright would whip
    // it round backwards.
    spin: {
        label: 'Spin',
        parts: [{
            name: 'spin', seconds: 4, ease: 'linear',
            frames: [[0, 'transform: rotate(0deg);'], [100, 'transform: rotate(360deg);']]
        }]
    },
    bounce: {
        label: 'Bounce',
        parts: [{
            name: 'bounce', seconds: 1, ease: 'linear', origin: '50% 100%',
            frames: [
                [0, `transform: ${STEADY} translateY(0%) ${scale(1.1, 0.88)}; animation-timing-function: ease-out;`],
                [12, `transform: ${STEADY} translateY(0%) ${scale(1)}; animation-timing-function: cubic-bezier(.2, .6, .4, 1);`],
                [50, `transform: ${STEADY} translateY(${by(-26, '%')}) ${scale(0.97, 1.03)}; animation-timing-function: cubic-bezier(.6, 0, .8, .4);`],
                [88, `transform: ${STEADY} translateY(0%) ${scale(1)}; animation-timing-function: ease-in;`],
                [100, `transform: ${STEADY} translateY(0%) ${scale(1.1, 0.88)};`]
            ]
        }]
    },
    sway: {
        label: 'Sway',
        parts: [{
            name: 'sway', seconds: 2.4, ease: 'ease-in-out',
            frames: [[0, `transform: rotate(${by(-11, 'deg')});`], [50, `transform: rotate(${by(11, 'deg')});`],
                [100, `transform: rotate(${by(-11, 'deg')});`]]
        }]
    },
    float: {
        label: 'Float',
        parts: [{
            name: 'float', seconds: 3.4, ease: 'ease-in-out',
            frames: [[0, `transform: ${STEADY} translateY(${by(6, '%')});`], [50, `transform: ${STEADY} translateY(${by(-8, '%')});`],
                [100, `transform: ${STEADY} translateY(${by(6, '%')});`]]
        }]
    }
};

/** One of the speaker's sound waves, `at` steps out from it. */
const soundWave = (child, at) => ({
    child, name: 'sound-wave', seconds: 1.5, ease: 'ease-in-out', origin: '11px 12px', delay: at * 0.2 - 1.5,
    frames: [
        [0, `opacity: ${from1(0.15)}; transform: ${STEADY} ${scale(0.84)};`],
        [38, `opacity: 1; transform: ${STEADY} ${scale(1.03)};`],
        [62, `opacity: 1; transform: ${STEADY} ${scale(1)};`],
        [100, `opacity: ${from1(0.15)}; transform: ${STEADY} ${scale(0.84)};`]
    ]
});

const SPEAKER = child => Array.from({ length: child }, (_, at) => soundWave(at + 2, at));

const GROUND = { most: 18, low: 2, end: true };

/** A gap running along a drawing that is one single line. It closes at rest. */
const SIGNAL = {
    label: 'Signal',
    words: 'heartbeat monitor pulse line',
    body: body => body.replace('<path ', '<path pathLength="100" '),
    parts: [{
        child: 1, name: 'signal', seconds: 2.6, ease: 'linear',
        frames: [0, 100].map(at => [at,
            `stroke-dasharray: calc(100px - ${ON} * 20px) ${by(20, 'px')}; stroke-dashoffset: ${at ? '-100px' : '0px'};`])
    }]
};

/**
 * The line of `audio-waveform` with its two peaks and two dips somewhere else.
 * The turns stay as round as they are, only the lines between them get longer
 * or shorter. The first of the shapes below is Lucide's.
 */
const waveLine = ([peak, dip, nextPeak, nextDip]) => 'd: path("M2 13A2 2 0 0 0 4 11' +
    `V${peak}A2 2 0 0 1 8 ${peak}V${dip}A2 2 0 0 0 12 ${dip}V${nextPeak}A2 2 0 0 1 16 ${nextPeak}` +
    `V${nextDip}A2 2 0 0 0 20 ${nextDip}V13A2 2 0 0 1 22 11");`;

/**
 * How big the heart is as it beats: a strong beat, a softer one, and a rest.
 * Worked out from two smooth swells and written down in small steps, because
 * an easing between a few big ones slows to a stop at every one of them.
 */
const HEARTBEAT = Array.from({ length: 51 }, (_, step) => {
    const at = step * 2;
    const swell = (peak, before, after) => Math.exp(-(((at - peak) / (at < peak ? before : after)) ** 2));
    return [at, step ? round(1 + 0.17 * swell(20, 8, 10) + 0.1 * swell(44, 9, 17)) : 1];
}).filter(([at, size]) => at === 0 || at === 100 || size > 1);

/**
 * Plants in a light wind. Each stem leans from its own foot, by its own amount
 * and in its own time, so a bunch never swings as one. The leaves low down
 * hardly move. Each row is [part, lean, seconds, where its foot is].
 */
const breeze = (name, stems) => stems.map(([child, lean, seconds, foot]) => ({
    child, name: `${name}-${child}`, seconds, ease: 'ease-in-out', origin: foot, delay: -child * 0.37,
    frames: [[0, -lean * 0.6], [38, lean], [62, lean * 0.35], [100, -lean * 0.6]]
        .map(([at, turn]) => [at, `transform: rotate(${by(turn, 'deg')});`])
}));

const BREEZE = breeze('breeze', [
    [1, .7, 3.4, '98px 132px'], [2, 2.6, 2.6, '82px 142px'], [3, 2.9, 2.9, '114px 143px'], [4, 2.4, 2.5, '98px 140px'],
    [5, 1.9, 3.1, '102px 140px'], [6, 2.1, 2.7, '100px 142px'], [7, 3, 2.3, '96px 142px'], [8, .8, 3.3, '99px 140px']
]);

const TALL_GRASS = breeze('grass', [
    [1, 3.4, 2.8, '66px 128px'], [2, 1.8, 3.3, '100px 128px'], [3, 1.6, 3, '112px 128px'], [4, 2.2, 2.6, '132px 128px'],
    [5, 3.6, 2.4, '150px 128px']
]);

/**
 * The motions made for one icon, by its name in Lucide.
 *
 * `child` counts Lucide's own shapes, and an update to Lucide can change
 * those. tests/icon-motion.test.js holds each drawing to what it was when
 * its motion was made, so that shows up there and not on somebody's stream.
 */
const OWN = {
    'audio-lines': {
        label: 'Volume bars',
        words: 'equalizer levels music playing sound fluctuating',
        body: () => [[2, 7.5, 8], [6, 4.5, 14], [10, 3, 18], [14, 4.5, 14], [18, 3.5, 16], [22, 7.5, 8]]
            .map(([x, y, most]) => `<path d="M${x} ${y}v${most}" />`).join(''),
        parts: bars([
            { most: 8, rest: 3, low: 1, seconds: 1.24 },
            { most: 14, rest: 11, low: 2, seconds: 1.48 },
            { most: 18, rest: 18, low: 3, seconds: 1.06 },
            { most: 14, rest: 7, low: 2, seconds: 1.62 },
            { most: 16, rest: 13, low: 2, seconds: 1.17 },
            { most: 8, rest: 3, low: 1, seconds: 1.39 }
        ])
    },
    'chart-no-axes-column': {
        label: 'Equalizer',
        words: 'volume bars levels music playing sound',
        // Every bar drawn as tall as it can get. See bar().
        body: () => [5, 12, 19].map(x => `<path d="M${x} 21V3" />`).join(''),
        parts: bars([
            { ...GROUND, rest: 6, seconds: 1.15 },
            { ...GROUND, rest: 18, seconds: 1.42 },
            { ...GROUND, rest: 12, seconds: 0.98 }
        ])
    },
    'volume-2': { label: 'Sound waves', words: 'speaker loud music playing', parts: SPEAKER(2) },
    'volume-1': { label: 'Sound wave', words: 'speaker quiet music playing', parts: SPEAKER(1) },
    'disc-3': {
        label: 'Spinning record',
        words: 'vinyl cd rotate turning music',
        parts: [{ ...SIMPLE.spin.parts[0], seconds: 3.2 }]
    },
    flame: {
        label: 'Flicker',
        words: 'fire burning hot lit',
        parts: [{
            name: 'flicker', seconds: 1.9, ease: 'ease-in-out', origin: '50% 92%',
            frames: [[0, 1, 1, 0], [13, 0.96, 1.07, -3], [27, 1.03, 0.95, 2], [41, 0.95, 1.1, 4], [56, 1.02, 0.97, -2],
                [70, 0.97, 1.06, -4], [85, 1.03, 0.96, 1.5], [100, 1, 1, 0]]
                // It is on its way past upright when it starts over, so it must
                // not slow down for that.
                .map(([at, x, y, lean]) => [at, `transform: ${scale(x, y)} skewX(${by(lean, 'deg')});` +
                    ({ 0: ' animation-timing-function: ease-out;', 85: ' animation-timing-function: ease-in;' }[at] || '')])
        }]
    },
    heart: {
        label: 'Heartbeat',
        words: 'love beat pulse like',
        // Two beats that run into each other: it only comes to rest once the
        // second has died away. Stopping between them looked like a hitch.
        parts: [{
            name: 'heartbeat', seconds: 1.25, ease: 'linear',
            frames: HEARTBEAT.map(([at, size]) => [at, `transform: ${STEADY} ${scale(size)};`])
        }]
    },
    bell: {
        label: 'Ring',
        words: 'ringing alert notification',
        parts: [
            {
                name: 'ring', seconds: 2.4, ease: 'ease-in-out', origin: '50% 9%',
                frames: [[0, 0], [7, 15], [17, -13], [27, 10], [37, -7], [47, 4], [57, 0], [100, 0]]
                    .map(([at, turn]) => [at, `transform: rotate(${by(turn, 'deg')});`])
            },
            // The clapper is thrown the other way, a moment behind the bell.
            {
                child: 1, name: 'clapper', seconds: 2.4, ease: 'ease-in-out',
                frames: [[0, 0], [10, -2.2], [20, 2], [30, -1.5], [40, 1], [50, -0.5], [60, 0], [100, 0]]
                    .map(([at, across]) => [at, `transform: ${STEADY} translateX(${by(across, 'px')});`])
            }
        ]
    },
    // It stops where it is: any of these is a whole waveform, and a path
    // cannot be multiplied down to rest the way the others are.
    'audio-waveform': {
        label: 'Waveform',
        words: 'sound wave audio music playing line',
        parts: [{
            child: 1, name: 'waveform', seconds: 2.2, ease: 'ease-in-out',
            frames: [[0, 7, 20, 4, 17], [17, 5, 16, 8, 19], [33, 9, 18, 5, 15], [50, 4, 14.5, 7, 20], [67, 8, 19, 4, 16],
                [84, 6, 15, 9, 18], [100, 7, 20, 4, 17]].map(([at, ...line]) => [at, waveLine(line)])
        }]
    },
    activity: SIGNAL,

    // queueify's own drawings, from services/drawings. Their shapes are groups,
    // in the order the file has them.
    'blue-flowers': {
        label: 'Breeze',
        words: 'flowers wind sway meadow plant',
        parts: BREEZE
    },
    'wild-grass': {
        label: 'Tall grass',
        words: 'grass flowers wind sway meadow field',
        parts: TALL_GRASS
    },
    'block-sheep': {
        label: 'Grazing',
        words: 'sheep animal eating farm blocks',
        // Head down, a few bites, a look round, and down again. It moves by
        // whole blocks, a frame at a time, as anything made of blocks does.
        parts: [{
            child: 2, name: 'graze', seconds: 3.6, ease: 'step-end',
            frames: [[0, 0, 0], [30, 0, 1], [31.5, -1, 3], [33, -1, 5], [38, -1, 4], [40, -1, 5], [45, -1, 4], [47, -1, 5],
                [53, -1, 4], [55, -1, 5], [62, -1, 3], [63.5, 0, 1], [65, 0, 0], [80, 0, 1], [82, 0, 0], [100, 0, 0]]
                .map(([at, x, y]) => [at, `transform: ${STEADY} translate(${by(x * 4, 'px')}, ${by(y * 4, 'px')});`])
        }]
    }
};

const own = name => (Object.hasOwn(OWN, name) ? OWN[name] : null);

/** What an icon can be set to. Only a drawing with a motion made for it has 'own'. */
function motionsFor(name) {
    return ['none', ...(own(name) ? ['own'] : []), ...Object.keys(SIMPLE)];
}

function motionOf({ name, motion }) {
    if (motion === 'own') return own(name);
    return Object.hasOwn(SIMPLE, motion) ? SIMPLE[motion] : null;
}

/**
 * What goes inside the icon's <svg>: Lucide's shapes, or for a few motions the
 * same drawing put another way, which `still` makes look the same at rest.
 */
function bodyFor(icon, body) {
    const motion = motionOf(icon);
    return motion && motion.body && body ? motion.body(body) : body;
}

/** What the editor has to know about an icon with a motion of its own. */
function describe(name, body) {
    const motion = own(name);
    if (!motion || !body) return null;
    // `order` is how the picker shows them: as they are listed above.
    return { label: motion.label, words: motion.words, order: Object.keys(OWN).indexOf(name), body: bodyFor({ name, motion: 'own' }, body) };
}

const keyframes = part => `@keyframes queueify-icon-${part.name} {
${part.frames.map(([at, css]) => `    ${at}% { ${css} }`).join('\n')}
}`;

/**
 * The rules for a set of moving icons.
 *
 * `icons` are { selector, name, motion, motionSpeed }. An icon that is hidden,
 * or does not move, adds nothing - and with none left there is nothing at all,
 * so a theme without them keeps the stylesheet it had.
 */
function motionRules(icons) {
    const moving = icons.map(icon => ({ ...icon, moves: motionOf(icon) })).filter(icon => icon.moves);
    if (!moving.length) return '';

    const named = new Map();
    const each = moving.map(({ selector, moves, motionSpeed }) => {
        const targets = [];
        const rules = moves.parts.map(part => {
            named.set(part.name, part);
            const target = `${selector} > svg${part.child ? ` > :nth-child(${part.child})` : ''}`;
            targets.push(target);
            const speed = motionSpeed || USUAL_SPEED;
            const delay = part.delay ? ` ${round(part.delay / speed)}s` : '';
            return `${target} {${part.still ? `
    ${part.still}` : ''}${part.origin ? `
    transform-origin: ${part.origin};` : ''}
    animation: queueify-icon-${part.name} ${round(part.seconds / speed)}s ${part.ease}${delay} infinite;
}`;
        });

        return `${selector} { --qf-on: 1; transition: --qf-on .45s ease; }
.widget.paused ${selector} { --qf-on: 0; }

${rules.join('\n')}
${targets.map(target => `.widget.paused ${target}`).join(',\n')} { animation-play-state: paused; }`;
    });

    return `

/* Icons that move. When the music stops they ease back to rest. */

@property --qf-on { syntax: '<number>'; inherits: true; initial-value: 1; }

${[...named.values()].map(keyframes).join('\n\n')}

${each.join('\n\n')}
`;
}

/** Every icon with a motion of its own, moving as it will once added, for the editor's icon picker. */
const pickerRules = () => motionRules(Object.keys(OWN)
    .map(name => ({ selector: `.icon-choice.moves-${name}`, name, motion: 'own', motionSpeed: USUAL_SPEED })));

module.exports = {
    USUAL_SPEED,
    SIMPLE: Object.entries(SIMPLE).map(([id, { label }]) => [id, label]),
    OWN: Object.keys(OWN),
    motionsFor,
    bodyFor,
    describe,
    motionRules,
    pickerRules
};

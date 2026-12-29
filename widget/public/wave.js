/*
 * The waveform progress bar: the shape of its lines, and how they move.
 *
 * Shared three ways, so none of them can drift from the others:
 *   - services/themeStore.js draws the resting waveform with it
 *   - the widget moves it on stream. A theme's page only loads this when its
 *     waveform moves (see generateHtml in services/themeStore.js)
 *   - the theme editor's preview moves it the same way
 *
 * The whole waveform is drawn as one shape, twice: the track, and the played
 * part over it. Moving every line on its own in CSS was measured first, with
 * the most lines a theme can have, and took two to three times the work - on
 * the computer that is also encoding the stream.
 *
 * It does not follow the sound. A browser source cannot hear what Spotify is
 * playing, so the movement is made up.
 */
(function (root, make) {
    if (typeof module === 'object' && module.exports) {
        module.exports = make();
    } else {
        root.QueueifyWave = make();
        root.QueueifyWave.start();
    }
})(typeof self === 'undefined' ? this : self, () => {
    'use strict';

    const MOTIONS = ['dance', 'ripple'];

    // The shortest a moving line gets, as a fraction of the box. Never gone:
    // a line that vanishes reads as a gap in the bar.
    const SHORTEST = 0.12;

    // How long the lines take to settle when the music stops, or to pick up
    // again. The time constant, in seconds: it is nearly there after three.
    const SETTLE = 0.16;

    const round = value => Math.round(value * 100) / 100;

    /**
     * The line heights of a waveform, as fractions of the box.
     *
     * Deterministic, and deliberately so: the same theme has to generate the same
     * waveform every time it is saved. `Math.random` would reshape somebody's
     * design every time they touched anything else in it.
     *
     * It is not flat noise either. Pure random heights read as a bar chart; a
     * waveform has loud passages and quiet ones. So a slow swell decides roughly
     * how tall this stretch is and the noise varies each bar within it, which is
     * what gives the clusters and the occasional spike.
     */
    function heights(count, seed) {
        // A small integer hash. Enough for a shape nobody can see the pattern in,
        // and short enough to read.
        let state = (seed * 2654435761) >>> 0;
        const random = () => {
            state = (state * 1664525 + 1013904223) >>> 0;
            return state / 4294967296;
        };

        // Two swells at unrelated speeds, so the loud stretches do not arrive on
        // a beat you can count.
        const phase = random() * Math.PI * 2;
        const slow = 2.1 + random() * 1.7;
        const fast = 6.3 + random() * 3.1;

        const out = [];

        for (let i = 0; i < count; i += 1) {
            const at = i / Math.max(1, count - 1);
            const swell =
                0.5 + 0.32 * Math.sin(at * slow * Math.PI * 2 + phase)
                    + 0.18 * Math.sin(at * fast * Math.PI * 2 + phase * 1.7);

            // Weighted towards the swell so neighbors stay related, with enough
            // per-bar noise that no two bars in a run are the same height.
            const unit = Math.min(1, Math.max(0, swell * 0.62 + random() * 0.38));

            // Never a bar with no height at all - the reference waveform has short
            // bars, not gaps.
            out.push(Math.round((0.18 + unit * 0.82) * 100) / 100);
        }

        return out;
    }

    /**
     * The lines as one SVG path, centered on the middle of the box.
     *
     * Rounded the way `border-radius` rounds the still waveform's lines: never
     * by more than half a line's width or height, so a short one ends in a
     * smaller curve instead of a squashed one.
     */
    function path(levels, { width, height, gap, radius }) {
        const line = Math.max(1, (width - gap * (levels.length - 1)) / levels.length);
        let d = '';

        for (let i = 0; i < levels.length; i += 1) {
            const tall = levels[i] * height;
            const x = round(i * (line + gap));
            const r = round(Math.min(radius, line / 2, tall / 2));
            const top = round((height - tall) / 2);
            const across = round(line - 2 * r);
            const down = round(tall - 2 * r);

            d += r > 0
                ? `M${x} ${round(top + r)}a${r} ${r} 0 0 1 ${r} ${-r}h${across}a${r} ${r} 0 0 1 ${r} ${r}` +
                  `v${down}a${r} ${r} 0 0 1 ${-r} ${r}h${-across}a${r} ${r} 0 0 1 ${-r} ${-r}z`
                : `M${x} ${top}h${across}v${down}h${-across}z`;
        }

        return d;
    }

    /**
     * What each line does over time: -1 is as short as it gets, 1 as tall.
     *
     * Dance gives every line three beats of its own at speeds that never line
     * up, so it does not repeat in front of anybody. Ripple is one wave
     * traveling along the bar, the way the song goes.
     */
    function mover(motion, count, seed) {
        if (motion === 'ripple') {
            const wavelength = Math.min(26, count / 1.5);
            return (i, t) => Math.sin((i / wavelength - t * 0.55) * Math.PI * 2);
        }

        let state = (seed * 40503 + 977) >>> 0;
        const random = () => {
            state = (state * 1664525 + 1013904223) >>> 0;
            return state / 4294967296;
        };
        const lines = Array.from({ length: count }, () => ({
            a: 4.2 + random() * 2.6, b: 7.4 + random() * 3.2, c: 1.1 + random() * 0.9,
            p: random() * 6.283, q: random() * 6.283, r: random() * 6.283
        }));

        return (i, t) => {
            const line = lines[i];
            return 0.5 * Math.sin(t * line.a + line.p) + 0.28 * Math.sin(t * line.b + line.q) +
                0.22 * Math.sin(t * line.c + line.r);
        };
    }

    /**
     * How tall a line is, from its resting height and where its movement is.
     *
     * Measured from the resting height, so the loud passages stay the loud
     * ones and the waveform keeps the shape its pattern gave it. It never
     * reaches past the box, so nothing is ever cut off flat at the top.
     */
    function level(rest, move) {
        const room = move > 0
            ? Math.min(1 - rest, rest * 0.8 + 0.1)
            : Math.max(0, rest - SHORTEST) * 0.85;
        return rest + move * room;
    }

    /* ------------------------------------------------------- moving it */

    // Kept between waveforms, not with one: the editor puts a new one down
    // each time a setting changes, and it carries on from where the last was.
    let clock = 0;
    let strength = null;
    let live = null;

    function stop() {
        if (!live) return;
        cancelAnimationFrame(live.frame);
        live.watcher.disconnect();
        live = null;
    }

    /**
     * Moves the waveform in `box`, if it has one that moves.
     *
     * While the music plays, that is: app.js puts `paused` on the widget when
     * it stops, the lines ease back to the waveform's own shape, and nothing
     * runs until it plays again.
     */
    function start(box = document.querySelector('.progress-container')) {
        stop();

        const track = box && box.querySelector('.wave.track[data-motion]');
        const fill = box && box.querySelector('.wave.fill');
        if (!track || !fill || !MOTIONS.includes(track.dataset.motion)) return;

        const shapes = [track, fill].map(row => row.querySelector('path'));
        const widget = track.closest('.widget');
        const { width, height } = track.viewBox.baseVal;
        const size = { width, height, gap: Number(track.dataset.gap), radius: Number(track.dataset.radius) };
        const speed = Number(track.dataset.speed) || 1;
        const rest = heights(Number(track.dataset.bars), Number(track.dataset.seed));
        const move = mover(track.dataset.motion, rest.length, Number(track.dataset.seed));
        const playing = () => !widget || !(widget.classList.contains('paused') || widget.classList.contains('hidden'));

        const draw = () => {
            // The two rows get the same shape, so the played part always lies
            // exactly over its track.
            const d = path(rest.map((at, i) => level(at, move(i, clock) * strength)), size);
            for (const shape of shapes) shape.setAttribute('d', d);
        };

        const mine = { frame: 0, watcher: null };
        let last = null;

        const tick = now => {
            mine.frame = 0;
            // A hidden source or a background tab stops the frames, so the
            // next one can be minutes later. It carries on; it does not jump.
            const passed = last === null ? 0 : Math.min(0.1, Math.max(0, (now - last) / 1000));
            last = now;

            const wanted = playing() ? 1 : 0;
            strength += (wanted - strength) * (1 - Math.exp(-passed / SETTLE));
            if (Math.abs(wanted - strength) < 0.004) strength = wanted;
            clock += passed * speed;
            draw();

            if (strength || wanted) mine.frame = requestAnimationFrame(tick);
        };

        const wake = () => {
            if (mine.frame || (!playing() && !strength)) return;
            last = null;
            mine.frame = requestAnimationFrame(tick);
        };

        if (strength === null) strength = playing() ? 1 : 0;
        mine.watcher = new MutationObserver(wake);
        if (widget) mine.watcher.observe(widget, { attributes: true, attributeFilter: ['class'] });
        live = mine;
        draw();
        wake();
    }

    return { MOTIONS, SHORTEST, heights, path, mover, level, start, stop };
});

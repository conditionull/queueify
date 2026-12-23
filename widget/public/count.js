/*
 * The number in a {queue} label: how many requests are waiting, and how it
 * changes from one number to the next.
 *
 * On its own rather than in app.js because the editor's preview draws with it
 * too, so what is tried there is what the stream gets. A theme's page only
 * loads it when a label asks for the number (see generateHtml in
 * services/themeStore.js).
 *
 * Every digit sits in a cell of its own, so 12 to 13 only moves the 3. The
 * digit in the cell's flow is always the new one: it is what gives the cell
 * its width and its baseline. While it changes that digit is hidden, and
 * copies laid over it do the moving, so nothing around the number jumps.
 *
 *   QueueifyCount.write(label, { requester, waiting })
 */
(function () {
    'use strict';

    const TOKEN = '{queue}';
    // A big jump rolls through this many digits at most. More is a blur.
    const ROLL_MOST = 10;
    const EASE = 'cubic-bezier(.2, .8, .2, 1)';

    const wrap = digit => ((digit % 10) + 10) % 10;

    /** A copy of a digit laid over its cell, `at` cells down from it. */
    function copy(cell, text, at = 0) {
        const element = cell.ownerDocument.createElement('span');
        element.textContent = text;
        element.style.cssText = `position:absolute;left:0;right:0;top:${at * 100}%;text-align:center;`;
        return element;
    }

    /**
     * A strip of digits that slides through the cell. Counting up it travels
     * up, counting down it travels down.
     */
    function strip(cell, digits, up, duration, delay) {
        const holder = cell.ownerDocument.createElement('span');
        holder.style.cssText = 'position:absolute;inset:0;';
        digits.forEach((digit, index) => holder.append(copy(cell, digit, up ? index : -index)));
        cell.append(holder);
        // Only top and bottom: an outline or a wide digit may lean sideways.
        cell.style.clipPath = 'inset(0 -.5em)';
        const far = (digits.length - 1) * (up ? -100 : 100);
        return [holder.animate([{ transform: 'none' }, { transform: `translateY(${far}%)` }],
            { duration, delay, easing: EASE, fill: 'both' })];
    }

    function pair(cell, was, now, leave, arrive, { out, into, delay, wait = 0, easing = EASE }) {
        const old = copy(cell, was);
        const next = copy(cell, now);
        cell.append(old, next);
        return [
            old.animate(leave, { duration: out, delay, easing: 'ease-in', fill: 'both' }),
            next.animate(arrive, { duration: into, delay: delay + wait, easing, fill: 'both' })
        ];
    }

    const STYLES = {
        roll(cell, { was, now, from, to, up, delay }) {
            const digits = [was];
            const steps = Math.min(Math.abs(to - from), ROLL_MOST);
            for (let left = steps - 1; left > 0; left -= 1) digits.push(String(wrap(to + (up ? -left : left))));
            digits.push(now);
            return strip(cell, digits, up, 450 + steps * 55, delay);
        },
        slide: (cell, { was, now, up, delay }) => strip(cell, [was, now], up, 420, delay),
        flip: (cell, { was, now, up, delay }) => pair(cell, was, now,
            [{ transform: 'perspective(4em) rotateX(0)' }, { transform: `perspective(4em) rotateX(${up ? 90 : -90}deg)` }],
            [{ transform: `perspective(4em) rotateX(${up ? -90 : 90}deg)` }, { transform: 'perspective(4em) rotateX(0)' }],
            { out: 170, into: 330, wait: 170, delay }),
        pop: (cell, { was, now, delay }) => pair(cell, was, now,
            [{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(.4)', opacity: 0 }],
            [{ transform: 'scale(.3)', opacity: 0 }, { transform: 'scale(1.18)', opacity: 1, offset: .6 }, { transform: 'scale(1)', opacity: 1 }],
            { out: 130, into: 420, wait: 90, delay, easing: 'ease-out' }),
        fade: (cell, { was, now, delay }) => pair(cell, was, now,
            [{ opacity: 1, filter: 'blur(0)' }, { opacity: 0, filter: 'blur(.12em)' }],
            [{ opacity: 0, filter: 'blur(.12em)' }, { opacity: 1, filter: 'blur(0)' }],
            { out: 260, into: 420, wait: 120, delay })
    };

    /** The number as it ends up, with nothing moving. */
    function settle(count) {
        for (const animation of count.getAnimations ? count.getAnimations({ subtree: true }) : []) animation.cancel();
        count.replaceChildren(...[...count.dataset.value].map(digit => {
            const cell = count.ownerDocument.createElement('span');
            cell.style.cssText = 'display:inline-block;position:relative;';
            cell.textContent = digit;
            return cell;
        }));
    }

    /**
     * Shows a number. The first one is simply there: a widget that has just
     * loaded is not a queue that has just grown.
     */
    function set(count, value, style) {
        const next = String(Math.max(0, Math.round(value)));
        const was = count.dataset.value;
        if (was === next) return;

        if (was !== undefined) settle(count);
        const view = count.ownerDocument.defaultView;
        const widths = was === undefined || !view ? [] :
            [...count.children].map(cell => parseFloat(view.getComputedStyle(cell).width) || 0);

        count.dataset.value = next;
        settle(count);

        const animate = STYLES[style];
        if (was === undefined || !animate || !count.animate) return;

        const up = Number(next) > Number(was);
        const running = [];

        // From the right, so ones line up with ones when a digit comes or goes.
        for (let place = 0; place < Math.max(was.length, next.length); place += 1) {
            const before = was[was.length - 1 - place] || '';
            const after = next[next.length - 1 - place] || '';
            const unit = 10 ** place;
            const from = Math.floor(Number(was) / unit);
            const to = Math.floor(Number(next) / unit);
            // 13 to 23 leaves the 3 alone, though it passed ten numbers.
            if (before === after) continue;

            let cell = after && count.children[next.length - 1 - place];
            if (!cell) {
                // A digit on its way out: kept until the end, closing up.
                cell = count.ownerDocument.createElement('span');
                cell.style.cssText = 'display:inline-block;position:relative;';
                count.prepend(cell);
            }

            const width = parseFloat(view.getComputedStyle(cell).width) || 0;
            const old = before ? widths[was.length - 1 - place] || 0 : 0;

            const holder = count.ownerDocument.createElement('span');
            holder.style.visibility = 'hidden';
            holder.textContent = after || before;
            cell.replaceChildren(holder);

            running.push(...animate(cell, { was: before, now: after, from, to, up, delay: place * 45 }));
            if (Math.abs(width - old) > .1) {
                running.push(cell.animate([{ width: old + 'px' }, { width: width + 'px' }], { duration: 300, easing: EASE, fill: 'both' }));
            }
        }

        Promise.all(running.map(animation => animation.finished))
            .then(() => { if (count.dataset.value === next) settle(count); })
            // Canceled: another number came in, and settled this one itself.
            .catch(() => {});
    }

    /**
     * Writes a label: its words, whoever requested the song, and the number.
     * The words are only put down again when they change, or every answer
     * would replace the number half way through a move.
     */
    function write(label, { requester = '', waiting = 0 }) {
        const text = label.querySelector('.qlabel-text');
        if (!text) return;

        const [first, ...rest] = (label.dataset.text || '').split(TOKEN)
            .map(words => words.replace(/\{requester\}/g, requester));
        const words = JSON.stringify([first, ...rest]);

        if (text.dataset.words !== words) {
            text.dataset.words = words;
            text.replaceChildren(first, ...rest.flatMap(after => {
                const count = label.ownerDocument.createElement('span');
                count.className = 'qcount';
                return [count, after];
            }));
        }

        for (const count of text.querySelectorAll('.qcount')) set(count, waiting, label.dataset.count);
    }

    window.QueueifyCount = { TOKEN, STYLES: Object.keys(STYLES), write };
})();

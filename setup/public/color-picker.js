/*
 * The theme editor's color picker.
 *
 * Its own, because <input type="color"> opens whatever the browser has. In
 * Firefox on Windows that is the system dialog from the nineties, it is
 * different again in every other browser, and none of them do opacity: picking
 * a color for something see-through made it solid.
 *
 * Plain elements and pointer events, so it is the same everywhere. Nothing
 * here opens a system window or asks for a permission, which is why there is no
 * pick-from-the-screen button: only some browsers have one.
 *
 *   ColorPicker.create({ value, groups, onInput, onBad })   to put in the page
 *   ColorPicker.open(button, { ... })                       beside a button
 *
 * `onInput(color, first)` runs for every color passed on the way. `first` is
 * true once per drag, so that a drag is one undo and not a hundred.
 */
(function (root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make();
  else root.ColorPicker = make();
})(typeof self === 'undefined' ? this : self, () => {
  'use strict';

  const RECENT_KEY = 'queueify-recent-colors';
  const RECENT_MOST = 8;
  // How far a slider's thumb stops from each end, so it never hangs over. The
  // gradients in the page's styles start and end there too.
  const INSET = 7;
  const clamp = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value));

  /* ------------------------------------------------------- the colors */

  /** #rgb, #rgba, #rrggbb, #rrggbbaa, rgb() or rgba(), as { r, g, b, a }. Anything else is null. */
  function parse(text) {
    const value = String(text ?? '').trim();
    const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value);
    if (hex) {
      const digits = hex[1].length < 6 ? [...hex[1]].map(digit => digit + digit).join('') : hex[1];
      const [r, g, b, a = 255] = digits.match(/../g).map(pair => parseInt(pair, 16));
      return { r, g, b, a: a / 255 };
    }
    const rgb = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*(?:[,/]\s*([\d.]+)(%?)\s*)?\)$/i.exec(value);
    if (!rgb) return null;
    const [r, g, b] = rgb.slice(1, 4).map(part => Math.round(clamp(Number(part), 0, 255)));
    const a = rgb[4] === undefined ? 1 : clamp(Number(rgb[4]) / (rgb[5] ? 100 : 1));
    return [r, g, b, a].some(Number.isNaN) ? null : { r, g, b, a };
  }

  const hexOf = ({ r, g, b }) => '#' + [r, g, b].map(part => part.toString(16).padStart(2, '0')).join('');

  /** How a theme keeps a color: #rrggbb, or rgba() for one that is see-through. */
  function format(color) {
    const a = Math.round(color.a * 100) / 100;
    return a >= 1 ? hexOf(color) : `rgba(${color.r},${color.g},${color.b},${a})`;
  }

  function toHsv({ r, g, b }) {
    const [x, y, z] = [r / 255, g / 255, b / 255];
    const v = Math.max(x, y, z);
    const spread = v - Math.min(x, y, z);
    const turn = !spread ? 0 : v === x ? ((y - z) / spread + 6) % 6 : v === y ? (z - x) / spread + 2 : (x - y) / spread + 4;
    return { h: turn * 60, s: v ? spread / v : 0, v };
  }

  function fromHsv({ h, s, v }) {
    const part = n => {
      const k = (n + h / 60) % 6;
      return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255);
    };
    return { r: part(5), g: part(3), b: part(1) };
  }

  /** What a color is called in a list: #ffffff, or #ffffff 18% when it is see-through. */
  function describe(text) {
    const color = parse(text);
    if (!color) return text;
    return hexOf(color) + (color.a < 0.995 ? ` ${Math.round(color.a * 100)}%` : '');
  }

  /** Anything CSS calls a color, so typing "red" or an hsl() works too. */
  function typed(text) {
    const value = text.trim();
    const plain = parse(value) || parse('#' + value);
    if (plain) return plain;
    // An unknown color leaves the one before it, so it is tried over two.
    const context = document.createElement('canvas').getContext('2d');
    const read = over => { context.fillStyle = over; context.fillStyle = value; return context.fillStyle; };
    const [first, second] = [read('#000000'), read('#ffffff')];
    return first === second ? parse(first) : null;
  }

  /* ------------------------------------------- the ones used lately */

  // Storage can be switched off or full. It only ever costs the list.
  function recent() {
    try {
      const list = JSON.parse(localStorage.getItem(RECENT_KEY));
      return Array.isArray(list) ? list.filter(parse).slice(0, RECENT_MOST) : [];
    } catch { return []; }
  }

  function remember(color, instead) {
    try {
      const list = recent().filter(other => other !== color && other !== instead);
      localStorage.setItem(RECENT_KEY, JSON.stringify([color, ...list].slice(0, RECENT_MOST)));
    } catch { /* see recent() */ }
  }

  /* ------------------------------------------------------- the picker */

  const make = (tag, className, more = {}) => Object.assign(document.createElement(tag), { className }, more);

  function create({ value, groups = [], onInput, onBad }) {
    const box = make('div', 'cp');
    const start = parse(value);
    let { h, s, v } = toHsv(start || { r: 255, g: 255, b: 255 });
    let a = start ? start.a : 1;
    let changing = false;
    let kept = null;

    const color = () => ({ ...fromHsv({ h, s, v }), a });

    const send = () => {
      draw();
      onInput(format(color()), !changing);
      changing = true;
    };
    const settle = () => {
      if (!changing) return;
      changing = false;
      const now = format(color());
      remember(now, kept);
      kept = now;
    };
    const take = next => {
      const to = toHsv(next);
      // Gray has no hue and black no strength either. Keeping the last ones
      // stops the slider jumping back to red on the way past them.
      if (to.s && to.v) h = to.h;
      if (to.v) s = to.s;
      ({ v } = to);
      a = next.a;
      send();
      settle();
    };

    /** Something to drag along, with the arrow keys as well. */
    const drag = (element, label, { move, step, inset = 0 }) => {
      element.tabIndex = 0;
      element.setAttribute('role', 'slider');
      element.setAttribute('aria-label', label);
      element.append(make('span', 'cp-thumb'));

      const at = event => {
        const area = element.getBoundingClientRect();
        move(clamp((event.clientX - area.left - inset) / (area.width - inset * 2)), clamp((event.clientY - area.top) / area.height));
        send();
      };
      let held = null;
      element.addEventListener('pointerdown', event => {
        if (event.button) return;
        event.preventDefault();
        held = event.pointerId;
        element.setPointerCapture(held);
        element.focus({ preventScroll: true });
        at(event);
      });
      element.addEventListener('pointermove', event => {
        if (event.pointerId !== held) return;
        // Let go of outside the window, where the release can go unheard: the
        // color would follow the pointer about with no button down.
        if (!event.buttons) {
          held = null;
          if (element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId);
          settle();
          return;
        }
        at(event);
      });
      for (const over of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        element.addEventListener(over, () => { held = null; settle(); });
      }

      element.addEventListener('keydown', event => {
        const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[event.key];
        if (!way) return;
        event.preventDefault();
        event.stopPropagation();   // not the arrow that nudges a part
        step(way[0], way[1], event.shiftKey ? 10 : 1);
        send();
      });
      element.addEventListener('keyup', settle);
      element.addEventListener('blur', settle);
      return element;
    };

    const shade = drag(make('div', 'cp-shade'), 'Shade', {
      move: (x, y) => { s = x; v = 1 - y; },
      step: (x, y, far) => { s = clamp(s + x * far / 100); v = clamp(v + y * far / 100); }
    });
    const hue = drag(make('div', 'cp-line cp-hue'), 'Hue', {
      inset: INSET,
      // Never all the way round: 360 is 0, and the thumb would leap back.
      move: x => { h = Math.min(359.9, x * 360); },
      step: (x, y, far) => { h = clamp(h + (x || y) * far, 0, 359.9); }
    });
    const alpha = drag(make('div', 'cp-line cp-alpha'), 'Opacity', {
      inset: INSET,
      move: x => { a = Math.round(x * 100) / 100; },
      step: (x, y, far) => { a = clamp(Math.round(a * 100 + (x || y) * far) / 100); }
    });

    const was = make('button', 'cp-was', { type: 'button', title: 'Back to the color it was' });
    was.setAttribute('aria-label', 'Back to the color it was');
    const now = make('span', 'cp-now');
    const compare = make('div', 'cp-compare');
    compare.append(was, now);
    if (start) was.addEventListener('click', () => take(start));
    else was.disabled = true;
    was.style.setProperty('--c', start ? format(start) : 'transparent');

    const code = make('input', 'cp-code', { type: 'text', spellcheck: false, autocomplete: 'off', maxLength: 60, title: 'A color code, such as #1db954. A name like red works too' });
    code.setAttribute('aria-label', 'Color code');
    const percent = make('input', 'cp-percent', { type: 'text', inputMode: 'numeric', autocomplete: 'off', maxLength: 4, title: 'Opacity: 100% is solid, 0% is see-through' });
    percent.setAttribute('aria-label', 'Opacity, in percent');

    code.addEventListener('focus', () => code.select());
    code.addEventListener('change', () => {
      const next = typed(code.value);
      if (!next) {
        draw();
        if (onBad) onBad();
        return;
      }
      // A code with no opacity in it says nothing about the opacity.
      if (!/^#?([0-9a-f]{4}|[0-9a-f]{8})$|[,/][^,/]*[,/][^,/]*[,/]|\//i.test(code.value.trim())) next.a = a || 1;
      take(next);
    });
    percent.addEventListener('focus', () => percent.select());
    percent.addEventListener('change', () => {
      const next = parseFloat(percent.value);
      if (Number.isFinite(next)) {
        a = clamp(Math.round(next) / 100);
        send();
        settle();
      }
      draw();
    });
    for (const input of [code, percent]) {
      input.addEventListener('keydown', event => { if (event.key === 'Enter') input.blur(); });
    }

    const row = make('div', 'cp-row');
    row.append(compare, code, percent);
    box.append(shade, hue, alpha, row);

    for (const { label, colors, title } of [...groups, { label: 'Used lately', colors: recent() }]) {
      if (!colors.length) continue;
      const list = make('div', 'cp-swatches');
      for (const swatch of colors) {
        const button = make('button', 'cp-swatch', { type: 'button', title: describe(swatch) + (title ? '. ' + title : '') });
        button.setAttribute('aria-label', describe(swatch));
        button.style.setProperty('--c', swatch);
        button.addEventListener('click', () => take(parse(swatch)));
        list.append(button);
      }
      box.append(make('p', 'cp-label', { textContent: label }), list);
    }

    // Only what is not being typed in: a half-typed code is not a color yet.
    function draw() {
      const c = color();
      box.style.setProperty('--hue', `hsl(${h}, 100%, 50%)`);
      box.style.setProperty('--solid', hexOf(c));
      box.style.setProperty('--now', format(c));
      shade.firstChild.style.left = s * 100 + '%';
      shade.firstChild.style.top = (1 - v) * 100 + '%';
      for (const [line, at] of [[hue, h / 360], [alpha, a]]) {
        line.firstChild.style.left = `calc(${INSET}px + (100% - ${INSET * 2}px) * ${at})`;
      }
      shade.setAttribute('aria-valuenow', Math.round(v * 100));
      shade.setAttribute('aria-valuetext', `${hexOf(c)}, strength ${Math.round(s * 100)}%, brightness ${Math.round(v * 100)}%`);
      hue.setAttribute('aria-valuemax', 360);
      hue.setAttribute('aria-valuenow', Math.round(h));
      alpha.setAttribute('aria-valuenow', Math.round(a * 100));
      alpha.setAttribute('aria-valuetext', Math.round(a * 100) + '%');
      code.value = hexOf(c);
      percent.value = Math.round(a * 100) + '%';
    }

    // The page's own keys are for the part: Delete here would take it off the
    // theme. Undo and save still get through.
    box.addEventListener('keydown', event => {
      if (!event.ctrlKey && !event.metaKey) event.stopPropagation();
    });

    draw();
    return { element: box, focus: () => shade.focus({ preventScroll: true }), settle };
  }

  /* ----------------------------------------------- beside a button */

  let shown = null;
  // Where it was dragged to. The next color opens there too: it was moved off
  // something, and that is still there. Double-clicking the bar forgets it.
  let moved = null;

  const EDGE = 12;
  function putAt(panel, left, top) {
    panel.style.left = clamp(left, EDGE, Math.max(EDGE, innerWidth - panel.offsetWidth - EDGE)) + 'px';
    panel.style.top = clamp(top, EDGE, Math.max(EDGE, innerHeight - panel.offsetHeight - EDGE)) + 'px';
  }

  /** The bar along the top: what is being colored, and the part to drag it by. */
  function bar(panel, label) {
    const head = make('div', 'cp-bar', { title: 'Drag to move. Double-click to put it back' });
    const shut = make('button', 'cp-shut', { type: 'button', title: 'Close' });
    shut.setAttribute('aria-label', 'Close');
    shut.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    shut.addEventListener('click', () => close({ focus: true }));
    const grip = make('span', 'cp-grip');
    grip.innerHTML = '<svg viewBox="0 0 10 16" fill="currentColor" aria-hidden="true">' +
      [3, 8, 13].map(y => `<circle cx="2" cy="${y}" r="1.5"/><circle cx="8" cy="${y}" r="1.5"/>`).join('') + '</svg>';
    head.append(grip, make('span', 'cp-title', { textContent: label }), shut);

    let held = null;
    const drop = () => { held = null; head.classList.remove('held'); };
    head.addEventListener('pointerdown', event => {
      if (event.button || shut.contains(event.target)) return;
      event.preventDefault();   // or it selects the words, and takes the focus
      const at = panel.getBoundingClientRect();
      held = { id: event.pointerId, x: event.clientX - at.left, y: event.clientY - at.top };
      head.setPointerCapture(event.pointerId);
      head.classList.add('held');
    });
    head.addEventListener('pointermove', event => {
      if (!held || event.pointerId !== held.id) return;
      // Let go of outside the window. See drag() above.
      if (!event.buttons) return drop();
      moved = { left: event.clientX - held.x, top: event.clientY - held.y };
      putAt(panel, moved.left, moved.top);
    });
    for (const over of ['pointerup', 'pointercancel', 'lostpointercapture']) head.addEventListener(over, drop);
    head.addEventListener('dblclick', event => {
      if (shut.contains(event.target)) return;
      moved = null;
      place();
    });
    return head;
  }

  function place() {
    if (!shown) return;
    const { button, panel } = shown;
    if (!button.isConnected) return close();
    if (moved) return putAt(panel, moved.left, moved.top);

    const at = button.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = panel;
    const below = at.bottom + 8;
    const above = at.top - height - 8;
    let left = Math.min(at.left, innerWidth - width - EDGE);
    let top = below + height + EDGE <= innerHeight ? below : above;

    // No room over or under it: beside it, so the button stays in sight.
    if (top < EDGE) {
      top = at.top - 40;
      left = at.left - width - 10;
    }
    putAt(panel, left, top);
  }

  function close({ focus = false } = {}) {
    if (!shown) return;
    const { button, panel, picker } = shown;
    shown = null;
    picker.settle();
    panel.remove();
    button.setAttribute('aria-expanded', 'false');
    if (focus && button.isConnected) button.focus({ preventScroll: true });
  }

  function open(button, options) {
    const again = shown && shown.button === button;
    close();
    if (again) return;

    const picker = create(options);
    const panel = make('div', 'cp-pop');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', options.label || 'Pick a color');
    panel.append(bar(panel, options.label || 'Pick a color'), picker.element);
    document.body.append(panel);
    shown = { button, panel, picker };
    button.setAttribute('aria-expanded', 'true');
    place();
    picker.focus();

    panel.addEventListener('focusout', event => {
      const to = event.relatedTarget;
      if (to && shown && shown.panel === panel && !panel.contains(to) && !button.contains(to)) close();
    });
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('pointerdown', event => {
      if (shown && !shown.panel.contains(event.target) && !shown.button.contains(event.target)) close();
    }, true);
    document.addEventListener('keydown', event => {
      if (!shown || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close({ focus: true });
    }, true);
    window.addEventListener('resize', place);
    document.addEventListener('scroll', event => { if (shown && !shown.panel.contains(event.target)) place(); }, true);
  }

  return { create, open, close, place, parse, format, describe, toHsv, fromHsv };
});

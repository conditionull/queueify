const assert = require('assert');
const fs = require('fs');
const path = require('path');
const test = require('node:test');

const picker = require('../setup/public/color-picker');
const store = require('../services/themeStore');

/** The theme editor's color picker: the colors it reads and writes. The rest of it needs a browser. */

test('every way a theme can hold a color is read', () => {
    const read = text => { const c = picker.parse(text); return c && [c.r, c.g, c.b, Math.round(c.a * 100) / 100]; };

    assert.deepStrictEqual(read('#1db954'), [29, 185, 84, 1]);
    assert.deepStrictEqual(read('#FFF'), [255, 255, 255, 1]);
    assert.deepStrictEqual(read('#0008'), [0, 0, 0, 0.53]);
    assert.deepStrictEqual(read('#ff000080'), [255, 0, 0, 0.5]);
    assert.deepStrictEqual(read('rgba(255,255,255,0.18)'), [255, 255, 255, 0.18]);
    assert.deepStrictEqual(read('rgb(20, 20, 25)'), [20, 20, 25, 1]);
    for (const not of ['', null, undefined, 'transparent', 'var(--album-dark)', '#12345', 'red; }', 'rgb(1,2)', 'rgb(1..2,3,4)']) assert.strictEqual(picker.parse(not), null, String(not));
});

test('what it writes is what the theme store keeps, so no color is ever dropped on save', () => {
    for (const [r, g, b] of [[0, 0, 0], [255, 255, 255], [23, 20, 35], [1, 200, 99]]) {
        for (const a of [0, 0.01, 0.18, 0.5, 0.99, 1]) {
            const text = picker.format({ r, g, b, a });
            const model = store.normalizeModel({ ...store.defaultModel(), icons: [{ name: 'heart', color: text }] });
            assert.strictEqual(model.icons[0].color, text);
            assert.deepStrictEqual(picker.parse(text), { r, g, b, a });
        }
    }
});

test('a color comes back from hue, strength, and brightness as it went in', () => {
    for (let r = 0; r < 256; r += 15) for (let g = 0; g < 256; g += 15) for (let b = 0; b < 256; b += 15) {
        assert.deepStrictEqual(picker.fromHsv(picker.toHsv({ r, g, b })), { r, g, b });
    }
});

test('a see-through color says so in the list', () => {
    assert.strictEqual(picker.describe('rgba(255,255,255,0.18)'), '#ffffff 18%');
    assert.strictEqual(picker.describe('#1DB954'), '#1db954');
});

test('nothing in the dashboard opens the system color window', () => {
    const folder = path.join(__dirname, '..', 'setup', 'public');
    for (const file of fs.readdirSync(folder).filter(name => /\.(html|js)$/.test(name))) {
        const code = fs.readFileSync(path.join(folder, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        assert.ok(!/type\s*=\s*["']color["']/.test(code), file);
    }
});

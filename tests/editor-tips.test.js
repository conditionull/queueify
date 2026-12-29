const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

/** The tips under the preview. Which ones show for what is picked needs a browser. */

const page = fs.readFileSync(path.join(__dirname, '..', 'setup', 'public', 'editor.html'), 'utf8').replace(/\r/g, '');
const source = page.slice(page.indexOf('const TIPS = ['), page.indexOf('/** Which tips go with what is picked'));
const { TIPS, TIPS_SHOWN, PART_TIPS } = new Function(source + '; return { TIPS, TIPS_SHOWN, PART_TIPS };')();

test('every kind of part has three tips of its own, which leaves room for the main ones', () => {
  const kinds = ['canvas', 'art', 'title', 'artist', 'progress', 'elapsed', 'duration', 'next', 'icon', 'card', 'requester', 'queue', 'label', 'group'];
  assert.deepStrictEqual(Object.keys(PART_TIPS).sort(), [...kinds].sort());
  for (const [kind, tips] of Object.entries(PART_TIPS)) {
    assert.strictEqual(tips.length, 3, kind);
    assert.strictEqual(new Set(tips.map(([title]) => title)).size, 3, kind);
  }
  assert.ok(TIPS_SHOWN > 3 && TIPS.length >= TIPS_SHOWN * 2);
  assert.strictEqual(new Set(TIPS.map(([title]) => title)).size, TIPS.length);
});

test('a tip is short enough to be read whole', () => {
  for (const [title, text] of [...TIPS, ...Object.values(PART_TIPS).flat()]) {
    assert.ok(title.length <= 30, title);
    assert.ok(text.length <= 95, text);
  }
});

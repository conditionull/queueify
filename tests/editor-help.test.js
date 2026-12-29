const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { ANSWERS, build } = require('../setup/public/editor-help');

const page = fs.readFileSync(path.join(__dirname, '..', 'setup', 'public', 'editor.html'), 'utf8');
const tips = new Function('return {' + page.split('const FIELD_TIPS = {')[1].split('\n};')[0].replace(/\r/g, '') + '}')();
const ask = build(tips);

// How people really type: no capitals, typos, half a question, British spelling.
const ASKED = [
  ['how do i show who requested the song', 'requester'], ['requester name', 'requester'], ['show viewers name when their song plays', 'requester'], ['who asked for this song', 'requester'],
  ['how many songs in queue', 'queue'], ['song counter', 'queue'], ['queue count', 'queue'], ['show number of requests', 'queue'],
  ['up next', 'next'], ['show upcoming songs', 'next'], ['add emoji', 'icon'], ['add a heart', 'icon'], ['box behind text', 'card'],
  ['can i add my own gif', 'image'], ['upload image', 'image'], ['delete a widget', 'remove'], ['get rid of the artist', 'remove'],
  ['stop snaping', 'snap'], ['it keeps snapping', 'snap'], ['what is the pink line', 'pink'], ['move two things together', 'several'], ['select multiple', 'several'],
  ['bring to front', 'layer'], ['lock', 'lock'], ['make art stick out', 'stick-out'],
  ['change font', 'font'], ['typeface', 'font'], ['fnot', 'font'], ['use my own font', 'own-font'], ['upload a font', 'own-font'], ['make title bigger', 'text-size'], ['text is too small', 'text-size'],
  ['title is cut off', 'long'], ['long song names', 'long'], ['cant read the text', 'readable'], ['text hard to read on bright covers', 'readable'],
  ['transparent background', 'background'], ['remove background', 'background'], ['change background colour', 'background-color'], ['gradient background', 'background-color'],
  ['color picker', 'color-picker'], ['move the color picker', 'color-picker'], ['see through color', 'color-picker'], ['type a hex code', 'color-picker'],
  ['rounded corners', 'round'], ['add border', 'border'], ['make the widget bigger', 'size'], ['resize canvas', 'size'],
  ['spinning record', 'spin'], ['spining album cover', 'spin'], ['turn off canvas video', 'video'], ['progress bar style', 'bar'], ['waveform', 'bar'], ['hide progress bar', 'hide-bar'], ['time remaining', 'time'], ['countdown', 'time'],
  ['change transition', 'animation'], ['island animation', 'animation'], ['animation too fast', 'speed'], ['slow down animation', 'speed'], ['snow', 'drift'], ['falling particles', 'drift'],
  ['cosmetic bar', 'bar-looks'], ['decorative waveform', 'bar-looks'], ['bar just for looks', 'bar-looks'], ['animated icons', 'icon-motion'], ['make icon move', 'icon-motion'], ['moving volume bars', 'icon-motion'], ['animate the waveform', 'wave-motion'], ['moving waveform', 'wave-motion'],
  ['hide widget when paused', 'hide'], ['turn off fireworks', 'rewards'], ['milestone', 'milestone'],
  ['theme per scene', 'scene'], ['different theme on brb scene', 'scene'], ['move widget to top right', 'place'], ['widget not showing in obs', 'not-in-obs'], ['obs is blank', 'not-in-obs'], ['blurry in obs', 'blurry'],
  ['put it on stream', 'obs'], ['go live with this theme', 'obs'], ['open another theme', 'themes'], ['templates', 'premade'], ['premade themes', 'premade'], ['new theme', 'new'], ['rename theme', 'rename'], ['duplicate', 'rename'],
  ['send theme to a friend', 'share'], ['export', 'share'], ['undo', 'undo'], ['i messed up', 'undo'], ['does it autosave', 'save'], ['did i lose my changes', 'save'],
  ['test with bright cover', 'try'], ['zoom', 'zoom'], ['keybinds', 'keys'], ['light mode', 'night'], ['why does the colour keep changing', 'colors'], ['keep color the same', 'colors'],
  ['my title disappeared', 'gone'], ['change the words', 'wording'], ['customise text', 'wording'], ['change bot messages', 'chat'], ['connect spotify', 'spotify'], ['add something', 'add'],
  // Settings with no answer of their own are found by their name.
  ['what does bevel do', 'setting:Bevel'], ['frost', 'setting:Frost'], ['pixelate', 'setting:Pixelate'], ['letter spacing', 'setting:Letter spacing'], ['knob', 'setting:Knob'], ['uppercase', 'setting:UPPERCASE'], ['italics', 'setting:Italic']
];

test('questions the way people type them get the right answer first', () => {
  const wrong = ASKED.map(([question, wanted]) => [question, wanted, ask(question).map(entry => entry.id)])
    .filter(([, wanted, got]) => got[0] !== wanted)
    .map(([question, wanted, got]) => `"${question}" wanted ${wanted}, got ${got.join(', ') || 'nothing'}`);
  assert.deepStrictEqual(wrong, []);
});

test('a question that could mean two things shows both', () => {
  const got = ask('text is behind the card').map(entry => entry.id);
  assert.ok(got.includes('layer') && got.includes('card'), got.join());
});

test('something else entirely gets no answer, not a wrong one', () => {
  for (const question of ['pizza recipe', 'weather tomorrow', 'asdfghjkl', 'who won the football', '', '???', 'how do i']) {
    assert.deepStrictEqual(ask(question).map(entry => entry.id), [], question);
  }
});

test('each question finds its own answer, and none shows how anything is stored', () => {
  assert.strictEqual(new Set(ANSWERS.map(entry => entry.id)).size, ANSWERS.length);
  for (const entry of ANSWERS) {
    assert.strictEqual(ask(entry.q)[0].id, entry.id, entry.q);
    assert.ok(!/[{}<>]/.test(entry.q + entry.a), entry.id);
  }
});

test('answers that count things count right', () => {
  const presets = fs.readdirSync(path.join(__dirname, '..', 'services', 'presets')).filter(name => name.endsWith('.json'));
  assert.ok(ANSWERS.find(entry => entry.id === 'premade').a.includes(String(presets.length)));
  const fonts = Object.keys(require('../services/themeStore').FONTS).length;
  assert.ok(ANSWERS.find(entry => entry.id === 'own-font').a.includes(String(fonts)));
});

/*
 * The theme editor's answers, and how a question finds one.
 *
 * There is no AI in it. Every answer is written here, so it is the same each
 * time, needs no download, and cannot make anything up. A question is matched
 * on its words: typos, British spelling, and other words for the same thing
 * are allowed for. The editor adds what it says about each setting (its "?"
 * tips) to what can be found, so a setting with no answer of its own is still
 * found by name.
 *
 * To teach it something, add to ANSWERS:
 *   q      the question, as somebody would ask it
 *   words  what else people call it
 *   a      the answer. One or two short sentences
 *   show   what "Show me" points at, or nothing:
 *          { setting }, { section }, { widget }, { add: true }, { on: selector }, or { tab }
 *   link   a page to go to instead, as [text, address]
 *
 * tests/editor-help.test.js asks it questions the way people type them. Add the
 * ones it gets wrong.
 */
(function (root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make();
  else root.EditorHelp = make();
})(typeof self === 'undefined' ? this : self, () => {
  const ANSWERS = [
    /* the first things people ask */
    { id: 'add', common: true, q: 'How do I add something to my theme?', words: 'widget new part element put insert', a: 'In Parts, open Add a widget and press Add on the one you want. It then shows up under On your theme.', show: { add: true } },
    { id: 'obs', common: true, q: 'How do I show my theme on stream?', words: 'obs live put go live activate apply set default use', a: 'Press Use on stream at the top. The widget in OBS changes to it straight away.', show: { on: '#btn-activate' } },
    { id: 'requester', common: true, q: 'How do I show who requested the song?', words: 'requester viewer name username asked by person credit', a: 'In Parts, open Add a widget and add Requested by. It shows the viewer\'s name when their song plays.', show: { widget: 'requester' } },
    { id: 'wording', common: true, q: 'How do I change what a line says?', words: 'wording words text rename customize custom label edit write type caption phrase', a: 'Click it on your theme, then type your own words under What it says.', show: { setting: ['It says', 'Text'], none: { title: 'Your theme has no words to change yet', text: 'The title and artist come from Spotify. Add one of these three, then type your own words.', widgets: ['requester', 'queue', 'text'] } } },
    { id: 'colors', common: true, q: 'Why do the colors keep changing?', words: 'album art cover follow vibrant dark light muted different every song fixed same stay stop', a: 'Vibrant, Dark, Light, and Muted are taken from the album cover, so they change with each song. Pick a color of your own to keep it the same.', show: { section: 'Colors' } },
    { id: 'gone', common: true, q: 'Why can\'t I see one of my parts?', words: 'missing hidden faded gone disappeared invisible vanished lost where not showing title artist text cover', a: 'Check the eye beside it in Parts. If it is on, another part may be covering it: use To front beside Layer. Requested by also fades when nobody requested the song.', show: { section: 'Parts' } },

    /* widgets */
    { id: 'queue', q: 'How do I show how many songs are waiting?', words: 'queue count counter number requests line length total amount', a: 'In Parts, open Add a widget and add Requests waiting. It counts the songs chat asked for that haven\'t started yet.', show: { widget: 'queue' } },
    { id: 'count-motion', q: 'How do I change how the number animates?', words: 'requests waiting animation roll slide flip pop fade digits', a: 'Click Requests waiting and pick one under How the number changes. Request a song and Start the next let you watch it.', show: { widget: 'queue' } },
    { id: 'next', q: 'How do I show the next songs?', words: 'up next upcoming coming queue list after', a: 'In Parts, open Add a widget and add Up next. It can show up to 5 songs, or only the ones chat requested.', show: { widget: 'next' } },
    { id: 'icon', q: 'How do I add an icon?', words: 'symbol emoji heart logo sticker picture lucide', a: 'In Parts, open Add a widget and press Add on Icon. There are over 2,000, and you can search them by name.', show: { add: true } },
    { id: 'icon-motion', q: 'How do I make an icon move?', words: 'animated icons animate moving motion volume bars equalizer fluctuating pulse bounce heartbeat', a: 'Press Add on Icon and pick one under Animated. For an icon you already have, click it and pick a Motion.', show: { add: true } },
    { id: 'card', q: 'How do I put a box behind the text?', words: 'card tile shape rectangle background panel separate behind', a: 'In Parts, open Add a widget and add a Card. Drag it into place, and resize it from its corners.', show: { add: true } },
    { id: 'remove', q: 'How do I remove a part?', words: 'delete take off get rid erase trash clear title artist', a: 'In Parts, press the x beside it. The parts every theme has, like the title, have an eye instead: click it to hide them.', show: { section: 'Parts' } },
    { id: 'image', q: 'Can I add my own picture?', words: 'image gif photo upload png logo custom video file', a: 'No. A theme can hold text, icons, and cards, along with the album art. For a picture of your own, add it in OBS under or over the widget.' },

    /* moving and arranging */
    { id: 'snap', q: 'How do I stop parts snapping?', words: 'snap sticky stick magnet jump align grid freely guide', a: 'Hold Ctrl or Shift while you drag, and the part moves freely.' },
    { id: 'pink', q: 'What are the pink lines?', words: 'marks guides blocks dashed snap align number gap', a: 'They show what you have lined up with. Two pink blocks mean the gap is the same as one you already have.' },
    { id: 'move', q: 'How do I move a part?', words: 'position drag place nudge arrow keys pixel exact center middle', a: 'Drag it. The arrow keys move it 1 px, or 10 with Shift. For an exact spot, type X and Y under Position & size.', show: { setting: 'X' } },
    { id: 'several', q: 'How do I move or change several parts at once?', words: 'multiple many group select all together both', a: 'Drag a box across them from an empty spot, or Ctrl+click each one. Then drag any of them, or use Change all of them.' },
    { id: 'layer', q: 'How do I put a part in front of or behind another?', words: 'layer order over under behind back forward top overlap covering card text z index', a: 'Click the part and use the Layer buttons under Position & size. Ctrl+] and Ctrl+[ do the same.', show: { setting: 'Layer' } },
    { id: 'lock', q: 'How do I lock a part in place?', words: 'padlock fixed freeze click through cannot select underneath unlock stuck', a: 'Press the padlock beside it in Parts. It then can\'t be dragged, and clicks go through to what is under it. Press it again to unlock.', show: { section: 'Parts' } },
    { id: 'stick-out', q: 'How do I make a part stick out of the panel?', words: 'overhang outside edge inset pop out over border', a: 'Open Shape and raise Panel inset. The panel gets smaller than the canvas, and parts can hang over its edge.', show: { section: 'Shape', setting: 'Panel inset' } },

    /* text */
    { id: 'font', q: 'How do I change the font?', words: 'typeface letters lettering style google', a: 'Open Words to change all the text at once. To change one line, click it on your theme and pick a Font.', show: { section: 'Words', setting: 'Font' } },
    { id: 'own-font', q: 'Can I use my own font?', words: 'custom upload install ttf otf import typeface file', a: 'Not from a file. The list has 66 fonts, including pixel ones, and each one is shown in its own letters.', show: { section: 'Words', setting: 'Font' } },
    { id: 'text-size', q: 'How do I make the text bigger?', words: 'font size larger smaller letters tiny small', a: 'Open Words. Sizes has a slider for every line of text.', show: { section: 'Words' } },
    { id: 'long', q: 'Why is the song title cut off?', words: 'long title scroll cropped ellipsis dots too fit truncated marquee slide', a: 'It is longer than its box. Drag the box wider, or turn on Scroll long text in Words to have it slide.', show: { section: 'Words', setting: 'Scroll long text' } },
    { id: 'readable', q: 'How do I make text easier to read?', words: 'readable hard see contrast bright cover outline glow shadow legible gameplay', a: 'Click the text and raise Outline or Glow under Effects. Then check Bright cover under Other songs.', show: { setting: 'Outline' } },

    /* shape and color */
    { id: 'background', q: 'How do I remove the background?', words: 'transparent transparency panel canvas clear see through no box invisible', a: 'In Parts, click the eye beside Canvas. The art and text then sit right on your game.', show: { section: 'Parts' } },
    { id: 'color-picker', q: 'How do I pick a see-through color?', words: 'color picker opacity alpha translucent percent slider hex code move drag window recent palette', a: 'Click any color and drag the second slider, or type a percentage. Drag the picker by its top bar to move it.', show: { section: 'Colors' } },
    { id: 'background-color', q: 'How do I change the background color?', words: 'panel canvas fill gradient paint', a: 'Open Shape and pick a Background. Background style can make it a gradient.', show: { section: 'Shape', setting: ['Background', 'Gradient from'] } },
    { id: 'round', q: 'How do I round the corners?', words: 'rounded radius square curve edges circle corner', a: 'Open Shape for the panel, or click the art or a card for its own. Then change Corner radius.', show: { section: 'Shape', setting: 'Corner radius' } },
    { id: 'border', q: 'How do I add a border?', words: 'outline edge frame stroke line ring around', a: 'Open Shape for the panel, or click the art or a card. Raise Border width under Border.', show: { section: 'Shape', setting: 'Border width' } },
    { id: 'size', q: 'How do I make the widget bigger?', words: 'size resize width height canvas small large dimensions scale', a: 'Open Shape to change the canvas. To scale the whole widget as it is, resize it in OBS instead.', show: { section: 'Shape', setting: 'Width' } },

    /* the art and the bar */
    { id: 'spin', q: 'How do I make the album art spin?', words: 'record vinyl rotate turn disc cd round cover', a: 'Click the album art and raise Spin under Effects. It stops when the music does.', show: { setting: 'Spin' } },
    { id: 'video', q: 'How do I turn the moving video off?', words: 'canvas spotify video loop cover album animated clip on play', a: 'Open Motion and set Album art to the cover only. It is the short video Spotify has for some songs.', show: { section: 'Motion', setting: 'Album art' } },
    { id: 'bar', q: 'How do I change the progress bar?', words: 'waveform squiggle wave line style track fill time playhead', a: 'Click the bar on your theme. Shape makes it a plain bar, a waveform, or a squiggle.', show: { setting: 'Just for looks' } },
    { id: 'wave-motion', q: 'How do I make the progress bar move?', words: 'waveform animated animate moving motion dance ripple lines', a: 'Click the progress bar and set Shape to A waveform. Then pick a Motion.', show: { setting: 'Just for looks' } },
    { id: 'bar-looks', q: 'Can the bar be just for looks?', words: 'cosmetic decoration decorative without progress no playhead full filled no knob', a: 'Yes. Click the bar and turn on Just for looks. All of it is filled, and it stops showing how far the song is.', show: { setting: 'Just for looks' } },
    { id: 'hide-bar', q: 'How do I hide the progress bar?', words: 'remove turn off no bar without', a: 'Open Motion and turn off Show progress bar.', show: { section: 'Motion', setting: 'Show progress bar' } },
    { id: 'time', q: 'How do I show the time left?', words: 'remaining countdown elapsed length duration clock minutes seconds timer', a: 'Click the song length and turn on Count down. If it isn\'t on your theme, click its eye in Parts first.', show: { setting: 'Count down' } },

    /* motion and rewards */
    { id: 'animation', q: 'How do I change the song animation?', words: 'transition motion island squeeze bloom bounce slide song change effect switch', a: 'Open Motion and pick one under Song change. Next song, above the preview, plays it.', show: { section: 'Motion', setting: 'Animation' } },
    { id: 'speed', q: 'How do I slow the animation down?', words: 'fast faster slower speed quick transition song change', a: 'Open Motion and change Speed under Song change. Under 1 is slower, and over 1 is faster.', show: { section: 'Motion', setting: 'Speed' } },
    { id: 'drift', q: 'How do I add snow or other falling things?', words: 'ambience drift particles falling petals hearts background floating effect rain stars', a: 'Open Motion and pick one under Drift. It moves across the widget while music plays.', show: { section: 'Motion', setting: 'Drift' } },
    { id: 'hide', q: 'How do I hide the widget when nothing is playing?', words: 'paused pause stop idle silence fade out always show keep', a: 'Open Motion and set Hide the widget after, in seconds. -1 keeps it on screen always.', show: { section: 'Motion', setting: 'Hide the widget after' } },
    { id: 'rewards', q: 'How do I turn viewer effects off?', words: 'rewards perks fireworks confetti celebrate on effect', a: 'Open Rewards and turn off Reward effects. That is for this theme only. Who earns what is set in the admin panel.', show: { section: 'Rewards' } },
    { id: 'milestone', q: 'What are milestones?', words: '100th song celebrate hundred viewer takeover', a: 'On a viewer\'s 100th song, for example, the widget steps aside to celebrate them. Turn it on or off in Rewards.', show: { section: 'Rewards' } },

    /* OBS */
    { id: 'scene', q: 'How do I use a different theme for each scene?', words: 'scenes per assign switch automatic brb gaming chatting', a: 'Open OBS and press Assign to OBS scenes. The widget then changes theme when you change scene.', show: { section: 'OBS' } },
    { id: 'place', q: 'How do I move the widget in OBS?', words: 'position corner top right bottom center tr bc place screen location stream', a: 'Open OBS and use Place in OBS. Save this spot remembers where the widget is, and Move here puts it back there. Every theme has its own spots.', show: { section: 'OBS' } },
    { id: 'spots', q: 'How do I add more commands like !tr and !bc?', words: 'position command custom own extra another more spot place name chat mods', a: 'Open OBS. Under Place in OBS, type a name and press Add. A command named cam gives you !cam to move the widget and !cam set to save the spot, for each theme.', show: { section: 'OBS' } },
    { id: 'not-in-obs', q: 'Why isn\'t the widget showing in OBS?', words: 'not working blank empty missing broken black nothing see stream appear', a: 'Open OBS in this panel. It says if OBS is connected and which theme is on stream. The widget also hides when no music has played for a while.', show: { section: 'OBS' } },
    { id: 'blurry', q: 'Why is the widget blurry in OBS?', words: 'pixelated fuzzy low quality sharp stretched resolution', a: 'Connect OBS on the dashboard. queueify then draws the widget at the size you make it in OBS, about a second after you let go. If it is connected, open OBS here to see what is wrong.', show: { section: 'OBS' } },

    /* themes and saving */
    { id: 'themes', q: 'Where are my themes?', words: 'open switch load saved list other change pick find', a: 'Click the theme\'s name at the top. Every theme has a picture, and the one on stream says so.', show: { on: '#btn-themes' } },
    { id: 'premade', q: 'Are there ready-made themes?', words: 'premade preset template starter example default built in design popout pop out', a: 'Yes, 20. Click the theme\'s name at the top, then Premade.', show: { on: '#btn-themes' } },
    { id: 'new', q: 'How do I start a new theme?', words: 'blank create scratch fresh make', a: 'Click the theme\'s name at the top, then New theme.', show: { on: '#btn-themes' } },
    { id: 'rename', q: 'How do I rename, copy, or delete a theme?', words: 'duplicate name remove erase', a: 'Click the theme\'s name at the top. Those are all in the dots under each theme.', show: { on: '#btn-themes' } },
    { id: 'share', q: 'How do I share a theme?', words: 'export import file send friend download backup somebody else', a: 'Click the theme\'s name at the top. Export is in the dots under a theme, and Import opens a file somebody sent you.', show: { on: '#btn-themes' } },
    { id: 'undo', q: 'How do I undo something?', words: 'mistake back revert redo reset wrong restore messed broke', a: 'Press Ctrl+Z, and Ctrl+Shift+Z to redo. Revert to last save, at the top, undoes everything since you saved.', show: { on: '#btn-undo' } },
    { id: 'save', q: 'Does it save by itself?', words: 'autosave saved lose losing lost changes keep', a: 'No. Press Save, or Ctrl+S. If the theme is on stream, saving changes the stream too.', show: { on: '#btn-save' } },

    /* the editor itself */
    { id: 'try', q: 'How do I test my theme on other songs?', words: 'try preview different cover bright dark long title sample check', a: 'Use Other songs, under the preview. It has a long title, a bright cover, and a dark cover.', show: { tab: 'songs' } },
    { id: 'zoom', q: 'How do I zoom in?', words: 'closer preview percent bigger view fit magnify', a: 'Use the menu at the right end of the bar above the preview. It only changes your view, not the theme.', show: { on: '#zoom' } },
    { id: 'keys', q: 'What are the keyboard shortcuts?', words: 'keys hotkeys keybinds ctrl commands', a: 'They are under the preview, in Shortcuts.', show: { tab: 'keys' } },
    { id: 'night', q: 'How do I switch between dark and light mode?', words: 'night white black editor appearance eyes', a: 'Use the button in the bottom right corner. It changes the editor, not your theme.', show: { on: '[data-color-mode-toggle]' } },
    { id: 'find', q: 'How do I find a setting?', words: 'search looking where option', a: 'Press / and type a word, like shadow. It looks through every section at once.', show: { on: '#panel-search' } },
    { id: 'chat', q: 'How do I change what the bot says in chat?', words: 'messages replies commands twitch cooldown limit points aliases quiet silent settings', a: 'That isn\'t part of a theme. Chat messages, limits, and commands are in the admin panel.', link: ['Open the admin panel', '/admin.html'] },
    { id: 'spotify', q: 'How do I connect Spotify, Twitch, or OBS?', words: 'login log in account setup set up password token websocket disconnected', a: 'That is on the dashboard, step by step.', link: ['Open the dashboard', '/'] }
  ];

  // Words that say nothing about which answer is wanted.
  const EMPTY = new Set(('a an and another any are as at be been but by can cant could did do does doesnt dont for from get gets getting got had has have help hey hi how i id if im in into is isnt it its ' +
    'just know let like make makes making me my need of on one or our please should so some someone something that the them then there these they thing things this to too trying us ' +
    'use using want wants was way we what whats when which who why will wish with without wont would you your theres where').split(' '));

  // Other words for the same thing, each written as the one on the left.
  const SAME = {};
  for (const line of [
    'color colour hue tint', 'font typeface typography', 'remove delete erase rid trash', 'bigger big larger large enlarge increase grow',
    'smaller small shrink tiny reduce', 'animation animate animated animating anim', 'transition transitions', 'center centre middle',
    'requester requested requestor', 'picture image photo pic img gif png jpg', 'transparent transparency opaque', 'stream streaming live broadcast',
    'song track music tune', 'cover artwork art album', 'corner corners', 'border borders stroke', 'undo revert undone', 'waiting queued pending',
    'number digit count counter counts', 'emoji symbol sticker', 'gray grey', 'theme skin overlay', 'shortcut shortcuts hotkey hotkeys keybind keybinds',
    'hidden invisible missing gone disappeared vanished', 'widget widgets', 'text word words lettering', 'viewer viewers chatter user'
  ]) {
    const [first, ...others] = line.split(' ');
    for (const other of others) SAME[other] = first;
  }

  const stem = word => {
    if (SAME[word]) return SAME[word];
    const short = word.length > 4 ? word.replace(/(?:ings?|ed|es|s)$/, '') : word.replace(/s$/, '');
    // "snapping" and "snapped" are "snap".
    const cut = short.length > 3 && short !== word && /([bdgmnprt])\1$/.test(short) ? short.slice(0, -1) : short;
    return SAME[cut] || cut || word;
  };
  const split = text => String(text).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/['\u2019]/g, '').split(/[^a-z0-9]+/).filter(Boolean);
  const terms = text => split(text).filter(word => !EMPTY.has(word)).map(stem);

  /** The same word with a letter or two wrong. */
  function near(a, b) {
    if (a.length < 4 || b.length < 4 || Math.abs(a.length - b.length) > 2) return false;
    const allowed = Math.min(a.length, b.length) > 6 ? 2 : 1;
    let before = [];
    let row = Array.from({ length: b.length + 1 }, (_, at) => at);
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++) {
        next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        // Two letters the wrong way round is one mistake.
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) next[j] = Math.min(next[j], before[j - 2] + 1);
      }
      before = row;
      row = next;
    }
    return row[b.length] <= allowed;
  }

  /** The settings' own tips, as answers: { Glow: 'A halo around...' }. */
  function fromTips(tips) {
    return Object.entries(tips).map(([name, tip]) => ({
      id: 'setting:' + name, q: 'What does ' + name + ' do?', name, words: '', a: tip, show: { setting: name }, tip: true
    }));
  }

  /**
   * An index of everything that can be answered. `ask(question)` gives the best
   * few, best first, and nothing at all when nothing fits: a wrong answer to a
   * question about something else is worse than none.
   */
  function build(tips = {}) {
    const entries = [...ANSWERS, ...fromTips(tips)].map(entry => {
      const weights = new Map();
      const add = (words, weight) => { for (const word of words) weights.set(word, Math.max(weights.get(word) || 0, weight)); };
      add(terms(entry.words), 0.85);
      add(terms(entry.name || entry.q), 1);
      // What a setting does is a weaker clue than what it is called.
      if (entry.tip) add(terms(entry.a), 0.3);
      return { entry, weights };
    });

    const uses = new Map();
    for (const { weights } of entries) for (const word of weights.keys()) uses.set(word, (uses.get(word) || 0) + 1);
    // A word in one answer says far more than a word in ten.
    const worth = word => Math.log(1 + entries.length / (uses.get(word) || 1));

    return function ask(question, limit = 4) {
      const asked = [...new Set(terms(question))];
      if (!asked.length) return [];

      const known = asked.map(word => {
        if (uses.has(word)) return { word, found: [[word, 1]] };
        const close = [...uses.keys()].map(other => {
          if (word.length > 2 && other.startsWith(word)) return [other, 0.8];
          if (other.length > 3 && word.startsWith(other)) return [other, 0.7];
          return near(word, other) ? [other, 0.75] : null;
        }).filter(Boolean);
        return { word, found: close };
      });
      const total = known.reduce((sum, { found, word }) => sum + (found.length ? Math.max(...found.map(([other]) => worth(other))) : worth(word)), 0);

      return entries.map(({ entry, weights }) => {
        let score = 0;
        for (const { found } of known) {
          score += Math.max(0, ...found.map(([word, match]) => (weights.get(word) || 0) * match * worth(word)));
        }
        const share = score / total;
        // Of two that fit as well, the one with an answer written for it.
        return { entry, share: entry.tip ? share * 0.92 : share };
      })
        .filter(({ share }) => share >= 0.34)
        .sort((a, b) => b.share - a.share)
        .filter(({ share }, at, all) => at === 0 || share >= all[0].share * 0.55)
        .slice(0, limit)
        .map(({ entry }) => entry);
    };
  }

  return { ANSWERS, build };
});

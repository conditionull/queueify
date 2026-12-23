# Writing a test that cannot touch real data

Queueify's tests run against a live install: the same machine holds real
tokens, real themes and real settings. Every one of those is overridable, and a
test that forgets one writes to the user's own files.

## The overrides

Every default below is in `data/`, which `core/paths.js` resolves at call time
from `QUEUEIFY_DATA_DIR`, then `QUEUEIFY_TEST_DATA_DIR`, then `<repo>/data`.
`npm test` sets `QUEUEIFY_TEST_DATA_DIR` to a temp folder per process (see
`tests/isolate-data.js`). That catches a forgotten override; it does not
replace setting one, and a test run with plain `node --test` has no net.

| Variable | Replaces |
|---|---|
| `QUEUEIFY_DATA_DIR` | the whole `data/` folder. Set by the launcher in a release, and it turns off the old-layout migration |
| `QUEUEIFY_THEMES_DIR` | `data/themes/`. Set alone, it also stands in for the built-in themes, the way every older test expects |
| `QUEUEIFY_BUILTIN_THEMES_DIR` | `widget/themes/`, the three shipped themes. Set it with `QUEUEIFY_THEMES_DIR` to test the two folders apart |
| `QUEUEIFY_WIDGET_CONFIG_FILE` | `data/widget-config.json` |
| `QUEUEIFY_SETTINGS_FILE` | `data/queue-settings.json` |
| `QUEUEIFY_HISTORY_FILE` | the request log. Its folder and name are used for each year's file too: `queue-history-2027.jsonl` and `queue-history-2027.summary.json`. Write and read a test's log with `tests/log-files.js` |
| `QUEUEIFY_VIEWER_EFFECTS_FILE` | `viewer-effects.json`, the effect each sub picked with `!fx` |
| `QUEUEIFY_ENV_FILE` | `data/.env` |
| `QUEUEIFY_SCENE_THEMES_FILE` | `data/scene-themes.json` |
| `QUEUEIFY_PRESETS_DIR` | `services/presets/` (the premade themes) |
| `QUEUEIFY_MESSAGES_FILE` | `data/messages.local.json`, the chat wording saved from the dashboard |
| `QUEUEIFY_SHIPPED_MESSAGES_FILE` | `config/messages.json`, which may hold the streamer's own wording from before |
| `QUEUEIFY_WIDGET_URL` | the running widget server |
| `QUEUEIFY_INSTALL_DIR` | the release folder the updater stages into. Unset means a git install, and no one-click update |
| `QUEUEIFY_UPDATE_FEED` | the release feed's `latest.json`. Point it at a local server; never the real one |
| `QUEUEIFY_HEALTH_FILE` | the file the app writes once it is up, which tells the launcher an update worked |
| `QUEUEIFY_EVENTSUB_URL` | Twitch's EventSub WebSocket, for a test's fake one (see `tests/eventsub.test.js`) |
| `QUEUEIFY_NO_BROWSER` | stops the dashboard opening a browser, for scripted runs |

## Set them before the require

This is the one that bites, and it has bitten:

```js
// Wrong. themeStore read the real widget/themes/ at require time, and
// saveTheme() then wrote a theme into the user's own install.
const store = require('../services/themeStore');
process.env.QUEUEIFY_THEMES_DIR = sandbox;

// Right.
process.env.QUEUEIFY_THEMES_DIR = sandbox;
const store = require('../services/themeStore');
```

`themeStore`, `widgetLayout`, `core/state`, `services/history`, `widget/server`
and `setup/server` all resolve their paths at module load. An assignment after
the `require` is too late, and nothing complains — the test passes while writing
to the wrong place.

`services/history` is reached indirectly by `services/queueSong`,
`services/syncQueue` and `commands/skip`, so a test touching any of those has to
set the override too — otherwise it appends to the log of whoever is running it.

## Bust the module cache between sandboxes

Because those paths are captured at load, a second sandbox in the same process
gets the first one's paths unless the modules are re-required:

```js
const modules = [envFilePath, liveEnvPath, storePath, statePath, layoutPath];
for (const m of modules) delete require.cache[require.resolve(m)];
```

Clear the same list again in the `finally`, so the next test file starts clean.
`tests/widget-layout.test.js` and `tests/scene-themes.test.js` both show the
full shape.

## Point the widget URL at a dead port

```js
process.env.QUEUEIFY_WIDGET_URL = 'http://127.0.0.1:9';
```

Without it, `activateTheme` and `saveRenderScale` reach a Queueify the user has
running and change their live overlay. Port 9 refuses instantly, which also
exercises the file-write fallback those functions have.

## Let the writes finish before deleting the sandbox

`core/state` debounces (100ms) and chains its writes. Removing the directory
straight after the assertions races them:

```js
await new Promise(resolve => setTimeout(resolve, 250));
fs.rmSync(sandbox, { recursive: true, force: true });
```

`services/history` is the exception: it appends rather than rewriting and has no
debounce, so `await appendEvent(...)` is already on disk. Do not copy the 250ms
wait into a test that only touches the log.

## Standing in for OBS

`services/obs.js` constructs its client at module load, so a fake goes into
`require.cache` for `obs-websocket-js` *before* requiring it — see
`tests/obs-match-widget.test.js`. That fake is also where OBS's real behavior
gets modeled: `laggyResize` reproduces a browser source resize that OBS has
not applied yet, which is a real bug this repo has already shipped once.

## Scratch scripts count

Anything run by hand during development follows the same rules. A one-off
Playwright script that required `themeStore` before setting the env var is
exactly how a stray `demo` theme once landed in `widget/themes/`.

## Testing an update for real

`tests/updater.test.js` and `tests/launcher.test.js` cover the logic against a
local feed. Before a release that changes either, also try it end to end in a
scratch folder, never the repo: build with `node release/build.js --out
<scratch>`, unzip it somewhere with a space and a non-ASCII letter in the path,
serve a newer `latest.json` and app over loopback HTTP, and start it with
`QUEUEIFY_UPDATE_FEED` pointing there. Then break it: a version whose
`index.js` throws must roll back, and killing both processes mid-download must
leave a folder that still starts. Compare `data/` byte for byte before and
after each.

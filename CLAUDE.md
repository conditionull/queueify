# queueify

A Twitch bot that queues Spotify tracks, plus an OBS overlay widget, a setup
dashboard and a visual theme editor. Node, no build step, no framework.

```
npm start        # the bot + widget (3001) + dashboard (3002)
npm test         # node --test, ~220 tests, no network
npm run screenshot   # capture the widget from a running instance
node release/build.js --platforms windows-x64   # a release download in dist/
npm run release:check   # build this computer's download and start it like a user
```

Everything a user owns lives in `data/` (gitignored): `.env`, tokens, the
`queue-` files, `settings.js`, the `.local.json` files, and `themes/` for the
themes they made. `core/paths.js` decides where that is. `helpers/boot.js`
moves an old install's files there on first start, never overwriting.

## Rules that actually bite

**Tests must never touch real data.** `npm test` preloads
`tests/isolate-data.js`, which points `QUEUEIFY_TEST_DATA_DIR` at a temp folder,
so anything a test forgets to override still lands outside the project. That is
a safety net, not permission. Every persisted path is overridable:
`QUEUEIFY_THEMES_DIR`, `QUEUEIFY_BUILTIN_THEMES_DIR`, `QUEUEIFY_WIDGET_CONFIG_FILE`, `QUEUEIFY_SETTINGS_FILE`,
`QUEUEIFY_DATA_DIR`, `QUEUEIFY_ENV_FILE`, `QUEUEIFY_SCENE_THEMES_FILE`,
`QUEUEIFY_HISTORY_FILE`, `QUEUEIFY_PRESETS_DIR`, `QUEUEIFY_VIEWER_EFFECTS_FILE`, `QUEUEIFY_WIDGET_URL`,
`QUEUEIFY_MESSAGES_FILE`, `QUEUEIFY_SHIPPED_MESSAGES_FILE`,
`QUEUEIFY_RECAP_LINKS_URL` (set it to a fake address, or empty, so a test never uploads to the real recap links service). **Set them before requiring the
module** — `themeStore`, `widgetLayout`, `core/state`, `services/history` and
`widget/server` all read them at load time, so
a `require` above the assignment writes to the real project. Bust
`require.cache` for those modules between sandboxes. Point `QUEUEIFY_WIDGET_URL`
at a dead port so a test can never reach a queueify the user is running.

**A green test suite does not mean the widget looks right.** Anything touching
the overlay or the editor gets rendered in a real browser and looked at —
Playwright is a devDependency for exactly this. Sample the *first painted frame*
too, not just the settled one: a scene switch reloads the page, so the first
frame is what people actually see.

**OBS sizing is one uniform scale, never one per axis.** `services/obs.js` sets
the browser source size and the scene item transform in a single pass, on
purpose: OBS applies a source resize asynchronously, so reading `sourceWidth`
back straight afterwards returns the *old* number and any scale derived from it
is wrong. Never split that into resize-then-reposition.

**Saved `!tr` / `!bc` positions are rectangles, not scales.** A scale only means
something against the source size it was measured at, and that size changes with
every theme. Nothing outside `services/widgetPresets.js` should compute one.

**Who queued a song is decided in one place.** `updateActiveTrack` in
`core/state.js` is the only code that decides which request is playing. `!np`
and the widget only read `state.activeTrack`. Requests are followed by their
place in Spotify's queue, not matched by song. When two copies of a song can't
be told apart, a viewer's song playing straight away is theirs (the
streamer's rule); with two viewers' copies in doubt it names nobody. `tests/requester-tracking.test.js` runs
thousands of made-up streams against a fake Spotify that knows the real
answer. Keep it green, and add a scenario there for any new way a name could
go wrong.

**The request log is one file per year.** `services/history.js` reads and writes
`queue-history-YYYY.jsonl`. Anything that runs during a stream reads this year's
file only; what it needs from before comes from the small summaries in
`services/yearSummaries.js`. Only All time on the stats page reads every year, in
a worker thread. The old `queue-history.jsonl` is never changed or deleted.

**Themes are user data.** Adding a field to the theme model means bumping
`MODEL_VERSION` in `services/themeStore.js` *and* giving `normalizeModel` a
fallback, so a theme somebody already saved does not change under them.

**`config/aliases.json` and `config/messages.json` never change.** They ship
with queueify, and a streamer who edited one by hand would have `git pull`
refuse to update. New default aliases go in the command module's `aliases`, and
new messages or wording in `defaultMessages` in `services/messages.js`. The
dashboard saves to `aliases.local.json` and `messages.local.json` in `data/`.
`queue-blacklist.json` is tracked too: the migration moves the user's copy to
`data/` and writes the shipped one back, so `git pull` stays clean. `tests/messages-files.test.js` fails if
`messages.json` changes.

**The dashboard is loopback-only.** `setup/server.js` guards on that. It serves
tokens and settings; it must never bind anywhere else.

**Releases update themselves; the launcher owns the swap.** A downloaded
queueify is `runtime/` (Node plus `launcher.js`), `app/`, and `data/`.
`services/updater.js` only downloads, verifies, and stages `app.new`, then exits
with 75. `release/launcher.js` swaps the folders and puts the old one back if
the new one dies before writing `QUEUEIFY_HEALTH_FILE`. The updater must never
touch `data/` or rename `app/` itself: the running app cannot replace its own
folder on Windows. `release/launcher.js` uses Node built-ins only, because it
is the one file an update cannot fix if it breaks. `release/build.js` and
`.github/workflows/release.yml` publish a release on every version bump
pushed to main.

**A download that doesn't start never ships.** Most streamers never see git:
every commit to main is a release they get as a zip or an installer.
`release/verify.js` unpacks a download into a folder named with a space and an
accent, starts it with the script they double-click (`Queueify.bat`,
`Queueify.command`, `start.sh`), and waits for the dashboard to answer on the
right version. The release workflow runs it for the Windows and Linux packages
on their own OS, and on the installed copy, before publishing anything. A
release never waits for a Mac: it goes out with the previous Mac downloads, and
`mac-downloads.yml` checks the new ones and swaps them in. The pre-commit hook
(`.githooks/pre-commit`, on with `git config core.hooksPath .githooks`) runs
`npm test` and `npm run release:check` first. A failing check means a bug or a
broken download: fix it, don't skip it.

**Moving from git to the desktop version never risks the git copy.**
`services/desktopSwitch.js` downloads and installs while the git copy runs;
`services/switchHandoff.js` is its own program that copies `data/`, starts the
desktop version, and puts everything back if it doesn't answer. Data the
desktop version already had is set aside, never deleted. It is only offered
when the release is as new as the git copy. `node release/verify-switch.js`
rehearses it for real in a temp folder; the release workflow does that with
the real installer. Never point a test at `%LOCALAPPDATA%\Programs\Queueify`:
set `QUEUEIFY_SWITCH_DIR`.

**The logo is the docs site's.** The wordmark is live text in Bricolage
Grotesque 750, width 86: `.qf-wordmark` on the site, `.d-wordmark` in
`setup/public/docus.css` here. The README shows the site's
`/img/wordmark-*.svg`, the same letters outlined. Change one, change all.

**Nothing needs a restart.** Credentials, settings, aliases, messages and themes
are re-read while the bot runs. Keep it that way — no boot-time snapshots of
things a user can edit.

## Style

Match the file you are in. No linter, no house style beyond that. Comments
explain *why*, especially where the obvious approach is wrong — most of the
comments in `services/obs.js` and `services/widgetPresets.js` exist because
somebody already made that mistake.

Bullet points do not end in a full stop.

The name is `queueify`, in lowercase, everywhere people read it, also at the start of a
sentence. File names, downloads, and install folders keep their capital, because copies
out there look for them.

## Going deeper

The rules above are the short version. `agents/skills/` has the detail, worth
reading before the kind of work it covers:

- `sandboxed-tests.md` — the env-var overrides and the order they have to be set in
- `visual-verification.md` — how to actually look at a widget change, including the first painted frame
- `persisted-state.md` — theme versioning, and why a stored value must not be a derived one

Twitch API behavior (scopes, limits, error codes) is checked against the docs, not memory:
<https://dev.twitch.tv/llms.txt> indexes every page as plain markdown. What the docs do not state
(the reward description has no documented length limit) is left for Twitch to refuse, not hardcoded.

## Reviewing a pull request

See `.github/claude-review.md` for what to prioritize and how to write the
reply.

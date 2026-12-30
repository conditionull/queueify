require('./helpers/boot')();
const fs = require('fs');
const path = require('path');
const tmi = require('tmi.js');
const state = require('./core/state');

const startEventSub = require("./eventsub");
const startWidgetServer = require("./widget/server");
const { createUpNext } = require('./services/upNext');

const obs = require("./services/obs");
const { sayMessage } = require('./services/messages');
const aliases = require('./services/aliases');
const history = require('./services/history');
const perks = require('./services/perks');
const commandCooldowns = require('./services/commandCooldowns');
const userSettings = require('./config/userSettings');
const { getVerifiedAccessToken } = require('./services/twitchAuth');
const openBrowser = require('./helpers/openBrowser');
const { createChatLogger } = require('./services/chatLog');
const chatSender = require('./services/chatSender');
const runCommand = require('./services/runCommand');
const widgetSpots = require('./services/widgetSpots');

// Wording saved before messages.local.json existed is in messages.json, which
// git tracks. Copied out once, so that file can go back to how it shipped.
const movedMessages = require('./services/messages').moveSavedWording();
if (movedMessages) {
  console.log('Moved your chat wording to messages.local.json in your data folder.');
  console.log('config/messages.json can go back to how it shipped: git restore config/messages.json');
}

const commands = new Map();

const commandFiles = fs
  .readdirSync(path.join(__dirname, 'commands'))
  .filter(f => f.endsWith('.js'));

const loadedCommands = commandFiles
  .map(file => require(`./commands/${file}`))
  .filter(command => {
    if (!command.name || !command.execute) {
      console.warn(`Invalid command file: ${command.name || '(unknown)'}`);
      return false;
    }
    return true;
  });

function buildCommandMap() {
  commands.clear();

  for (const command of loadedCommands) {
    const commandNames = [command.name, ...aliases.getAliases(command.name)];

    for (const name of commandNames) {
      commands.set(name.toLowerCase(), command);
    }
  }
}

aliases.setDefaultAliases(
  Object.fromEntries(loadedCommands.map(command => [command.name, command.aliases || []]))
);
aliases.onReload(buildCommandMap);
buildCommandMap();

const cooldowns = new Map();

// Set once chat is connected. See services/fxReminder.js.
let fxReminder = null;
// Set once chat is connected. See services/recapNotices.js.
let recapNotices = null;

// Built after ensureSetup(), since setup may be what writes these env values.
function createClient() {
  return new tmi.Client({
    // debug turns on tmi.js's own log, and the logger decides which of it
    // reaches the window: chat only when the streamer asked for it.
    // skipUpdatingEmotesets: tmi.js otherwise asks Twitch's retired v5
    // emote API for the bot's emote sets, with its login, every 60 s. That
    // API answers 404, and queueify never uses emote sets.
    options: { debug: true, skipUpdatingEmotesets: true },
    logger: createChatLogger({ showChat: () => state.showChatInTerminal }),
    identity: {
      username: process.env.TWITCH_BOT_USERNAME,
      password: async () => `oauth:${await getVerifiedAccessToken()}`
    },
    channels: [process.env.TWITCH_BROADCASTER_USERNAME]
  });
}

function dashboardUrl() {
  return require('./config/liveEnv').getDashboardUrl();
}

/**
 * Blocks until Twitch, Spotify and the reward are configured, hosting the
 * setup dashboard while we wait. Returns the dashboard if it started one here,
 * so the caller can keep it up rather than closing it. No-op once setup is
 * done.
 */
async function ensureSetup() {
  const { setupIsComplete, waitForSetup, setHealthIssues } = require('./setup/server');
  const { repairSetupState } = require('./services/setupHealth');

  // Verify the saved credentials still work with the configured Twitch app
  // before trusting them. Anything unusable is cleared, which routes the user
  // into the matching setup step instead of failing later.
  const issues = await repairSetupState();
  setHealthIssues(issues);

  for (const issue of issues) {
    console.warn(`Setup needs attention: ${issue.message}`);
  }

  if (setupIsComplete()) return null;

  const { url, close } = await openDashboard(null);

  if (close) {
    openBrowser(url);
  } else {
    // Setup is already open in another terminal - just wait for it to finish.
    console.log('Setup is already running elsewhere.');
  }

  console.log('');
  console.log(`  queueify needs setup. Open:  ${url}`);
  console.log('');

  if (close) {
    await waitForSetup();
  } else {
    // Not our server, so poll instead of waiting on our own signal.
    while (!setupIsComplete()) {
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }

  console.log('Setup complete. Starting queueify...');

  // Deliberately left running: the same page is the settings page from here on.
  return close ? { url, close } : null;
}

/** Is a dashboard - another queueify, or `npm run setup` - already serving? */
async function dashboardIsServed(url) {
  const controller = new AbortController();
  // Cleared in `finally`: a live timer here would outlast the probe and keep
  // the process from exiting promptly on Ctrl+C.
  const timer = setTimeout(() => controller.abort(), 700);

  try {
    const res = await fetch(`${url}/api/status`, { signal: controller.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Keeps the dashboard reachable for the whole session, so fixing a scene name
 * or a stale cookie never means stopping the bot. Someone else's dashboard on
 * the port is fine - the URL still works, we just do not own it.
 *
 * The port is asked before it is taken: Windows lets a second process bind a
 * port that is already listening, so EADDRINUSE alone would let two instances
 * fight over which one the browser reaches.
 */
async function openDashboard(existing) {
  if (existing) return existing;

  const { startSetupServer } = require('./setup/server');
  const url = dashboardUrl();

  if (await dashboardIsServed(url)) return { url, close: null };

  try {
    return await startSetupServer();
  } catch (err) {
    if (err.code !== 'EADDRINUSE') throw err;
    return { url, close: null };
  }
}

/** The size the browser source needs, which follows the sharpness setting. */
async function widgetSourceSize() {
  try {
    const res = await fetch('http://localhost:3001/api/widget/config');
    const config = await res.json();
    return { width: config.width || 680, height: config.height || 192 };
  } catch {
    return { width: 680, height: 192 };
  }
}

function printBanner(dashboard, widget) {
  // Color only for a real terminal, and never when NO_COLOR is set, so a log
  // file or a pipe gets plain text instead of escape codes.
  const color = process.stdout.isTTY && !process.env.NO_COLOR;
  const paint = code => text => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
  const bold = paint('1'), dim = paint('2'), green = paint('32'), cyan = paint('36'), pink = paint('1;95');
  const { version } = require('./package.json');

  const lines = [
    `${green('●')} ${bold('queueify is running')}  ${dim('v' + version)}`,
    '',
    `${dim('OBS source')}   ${cyan('http://localhost:3001')}   ${dim(widget.width + ' × ' + widget.height)}`,
    `${dim('Dashboard')}    ${cyan(dashboard.url)}`,
    '',
    dim('Reconnect an account, fix OBS, or paste a new Spotify cookie in'),
    dim('the dashboard. Changes apply right away, no restart needed.'),
    '',
    `Press ${pink('Enter')} to show this again, or ${pink('o')} then ${pink('Enter')} to open the dashboard.`,
    `To quit queueify, press ${pink('q')} then ${pink('Enter')}.`,
  ];

  // Padding goes by what shows on screen, not by the escape codes around it.
  const shown = text => text.replace(/\x1b\[[0-9;]*m/g, '').length;
  const width = Math.max(...lines.map(shown)) + 2;
  const edge = text => dim(text);

  console.log('');
  console.log('  ' + edge('╭' + '─'.repeat(width + 2) + '╮'));
  for (const text of lines) {
    console.log('  ' + edge('│') + '  ' + text + ' '.repeat(width - shown(text)) + edge('│'));
  }
  console.log('  ' + edge('╰' + '─'.repeat(width + 2) + '╯'));
  console.log('');

  // The tab title keeps the dashboard's address in view once the log has
  // pushed this box off the screen.
  if (process.stdout.isTTY) process.stdout.write(`\x1b]0;queueify  ${dashboard.url}\x07`);
}

/**
 * The links above scroll away under the log. Enter brings them back, o opens
 * the dashboard, and q quits. Whole lines rather than single keys, so the terminal
 * stays in its usual mode and Ctrl+C still stops the bot.
 */
function listenForKeys(dashboard) {
  if (!process.stdin.isTTY) return null;
  const lines = require('readline').createInterface({ input: process.stdin, terminal: false });
  lines.on('line', async line => {
    const key = line.trim().toLowerCase();
    if (key === 'o') openInBrowser(dashboard.url);
    else if (key === 'q') require('./core/lifecycle').stop(0);
    else if (key === '') printBanner(dashboard, await widgetSourceSize());
  });
  return lines;
}

/** The streamer's own browser, on whichever system this is. */
function openInBrowser(url) {
  const { spawn } = require('child_process');
  const [command, args] = process.platform === 'win32' ? ['explorer', [url]]
    : process.platform === 'darwin' ? ['open', [url]]
    : ['xdg-open', [url]];
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => console.log(`  Could not open a browser. The dashboard is at ${url}`));
    child.unref();
  } catch {
    console.log(`  Could not open a browser. The dashboard is at ${url}`);
  }
}

/**
 * A port already in use almost always means queueify is running in another
 * window. That deserves a sentence, not a stack trace - and stopping here is
 * right, because a second copy would fight the first over OBS and the queue.
 */
function reportBusyPort(err, what) {
  if (err?.code !== 'EADDRINUSE') return false;

  console.error('');
  console.error(`  queueify cannot start: ${what} needs port ${err.port}, and something else has it.`);
  console.error('');
  console.error('  If queueify is already running in another terminal, close that one first.');
  console.error('  Otherwise, quit whatever is using the port and try again.');
  console.error('');

  return true;
}

async function main() {
  // Loaded before anything waits, so a release that cannot even load its
  // dashboard has not yet told the launcher it started.
  require('./setup/server');
  require('./services/updater').reportStarted();

  const startedDashboard = await ensureSetup();

  const { syncWithQueue } = require('./services/syncQueue');

  try {
    await startWidgetServer({
      queue: createUpNext({ state, syncWithQueue })
    });
  } catch (err) {
    if (reportBusyPort(err, 'the widget')) process.exit(1);
    throw err;
  }

  const { default: startCanvasApi } = await import("./Spotify-Canvas-API/index.js");

  try {
    await startCanvasApi();
  } catch (err) {
    if (reportBusyPort(err, 'the Canvas API')) process.exit(1);
    throw err;
  }

  const { checkVersion } = require('./version-check');
  await checkVersion();

  // Best effort only: OBS settings are re-read from .env on every widget
  // command, so filling them in (or fixing them) later takes effect on the
  // next !tr / !bc without restarting the bot.
  const { getObsConfig } = require('./config/liveEnv');

  const widgetLayout = require('./services/widgetLayout');

  // Registered before connecting, and kept whether or not that succeeds: these
  // are listeners on the OBS client itself, so opening OBS an hour from now
  // still resizes and reloads the widget - keepConnected() below is what
  // actually notices it opening.
  widgetLayout.watchObsResizes();
  widgetLayout.refreshOnConnect();

  // A theme can belong to an OBS scene; this is what notices the switch.
  require('./services/sceneThemes').watch();

  if (getObsConfig().connectable) {
    try {
      await obs.connect();

      // Give the widget the pixels it needs for the space it has in OBS, so
      // nobody has to redo their layout after switching themes.
      const layout = await widgetLayout.reconcile();

      if (layout.applied && layout.changed) {
        console.log(`Widget now renders at ${layout.width} x ${layout.height}, matching its size in OBS.`);
      }
    } catch (err) {
      console.warn("Could not connect to OBS yet:", err.message);
      console.warn("queueify connects on its own as soon as OBS is open.");
    }
  } else {
    console.log('OBS is not set up yet. The dashboard link below adds it - no restart needed afterwards.');
  }

  // Started after the first attempt, so a boot with OBS already open does not
  // race it. Knocks only while OBS is closed.
  obs.keepConnected();

  // Who queued the song playing is worked out as songs change, not when
  // somebody asks - see services/playbackWatcher.js.
  const playbackWatcher = require('./services/playbackWatcher').start({
    state,
    getCurrentTrack: require('./spotify').getCurrentTrack,
    syncWithQueue
  });

  const client = createClient();
  // Before anything can say a word: every reply, announcement, and reminder
  // shares the one rate limit Twitch gives the bot account.
  chatSender.pace(client);
  chatSender.watchStanding(client);
  client.on('message', (channel, tags, message, self) => handleMessage(client, channel, tags, message, self));

  // What every viewer has queued so far, ahead of chat asking for songs.
  require('./services/yearSummaries').start().then(() => perks.prepare())
    .catch(err => console.warn('Could not count earlier requests ahead of time:', err.message));
  await client.connect();
  fxReminder = require('./services/fxReminder').start(client);
  recapNotices = require('./services/recapNotices').start(client);
  require('./services/tokenCheck').start();
  require('./services/recapLinks').start(state);
  require('./services/requestAnnouncer').start(client);
  // Sends the requests past Spotify's room in as songs play.
  const waitingList = require('./services/waitingList').start(client, state);
  const eventSub = startEventSub(client);

  const dashboard = await openDashboard(startedDashboard);
  printBanner(dashboard, await widgetSourceSize());
  const keys = listenForKeys(dashboard);

  // Code 0 for Ctrl+C. The updater asks for its own code through
  // core/lifecycle, which the release launcher reads as "swap in the update
  // and start again".
  const shutdown = async (code = 0) => {
    console.log('Shutting down...');
    // Offline, saying goodbye to Twitch can take forever. Quitting must not.
    setTimeout(() => process.exit(code), 10000).unref();
    keys?.close();
    eventSub.stop();
    playbackWatcher.stop();
    waitingList.stop();
    if (dashboard.close) await dashboard.close().catch(() => {});
    await client.disconnect().catch(() => {});
    // Saves and request-log appends are handed over without being waited for,
    // so the last song of a stream would otherwise be lost to a Ctrl+C.
    await require('./core/lifecycle').saved();
    // Registering a signal handler suppresses Node's default terminate-on-signal
    // behavior, and the widget/canvas HTTP servers keep the event loop alive
    // indefinitely, so an explicit exit is required here.
    process.exit(code);
  };
  require('./core/lifecycle').onShutdown(shutdown);
  process.once('SIGINT', () => require('./core/lifecycle').stop(0));
  process.once('SIGTERM', () => require('./core/lifecycle').stop(0));
  // The window's X. Not on Linux, where it would undo nohup.
  if (process.platform !== 'linux') process.once('SIGHUP', () => require('./core/lifecycle').stop(0));
}

main().catch(err => {
  console.error("Failed to start bot:", err);
  process.exit(1);
});


async function handleMessage(client, channel, tags, message, self) {
  if (self) return;

  message = sanitizeChatMessage(message);

  // Every message, not only commands: a channel point redeem does not say
  // whether somebody subscribes, so this is how their perk knows.
  perks.noteChatter(tags);
  // The !fx reminder waits for chat to be talking before it says anything.
  fxReminder?.noteChat();

  const broadcaster = process.env.TWITCH_BROADCASTER_USERNAME?.toLowerCase();
  const username = tags.username.toLowerCase();
  const isMod = tags.mod || username === broadcaster;

  // The streamer answering "yes" to the bot saying a recap is ready.
  if (username === broadcaster && recapNotices?.noteChat(username, message)) return;

  if (!message.startsWith('!')) return;

  const args = message.slice(1).split(' ').filter(Boolean);
  
  const command = args.shift()?.toLowerCase();
  if (!command) return;

  const handler = commands.get(command) || widgetSpots.handlerFor(command);
  if (!handler) return;

  // Before the mod check and without a reply. The blocklist is for bots that
  // repeat chat - a translation bot echoing somebody's "!skip" runs it with
  // the bot's own mod rights - and answering one is only more to repeat.
  if (userSettings.isDeniedUser(username)) {
    console.log(`Ignored !${command} from ${username} - they are on the command blocklist.`);
    return;
  }

  if (handler.modOnly && !isMod) {
    sayMessage(client, channel, 'general.permissionDenied', { username });
    return;
  }

  // Mods are usually checking on something that looks stuck, which is when
  // being made to wait is least useful. Everyone else gets whatever wait the
  // command has been given, and is turned down without a word - see
  // services/commandCooldowns.js for why it stays quiet.
  if (!isMod && !commandCooldowns.allow(state, handler.name, username)) return;

  const context = {
    client,
    channel,
    tags,
    message,
    username,
    isMod,
    args,
    state,
    cooldowns
  };

  await runCommand(handler, command, context);
}

function sanitizeChatMessage(msg) {
  return msg
    .replace(/[\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
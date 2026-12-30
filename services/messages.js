const fs = require('fs');
const path = require('path');

// Three layers, each winning message by message: the defaults below, then
// config/messages.json, then messages.local.json in the data folder.
// messages.json ships
// with queueify and is never changed again: a streamer who edited it would
// otherwise have `git pull` refuse to update. What the dashboard saves goes to
// messages.local.json, which is the streamer's own. New messages belong in
// defaultMessages, and tests/messages-files.test.js keeps messages.json
// saying exactly what the defaults say.
const SHIPPED_FILE = process.env.QUEUEIFY_SHIPPED_MESSAGES_FILE || path.join(__dirname, '../config/messages.json');
const LOCAL_FILE = process.env.QUEUEIFY_MESSAGES_FILE || require('../core/paths').dataFile('messages.local.json');
const RELOAD_DELAY_MS = 100;

// To change what the bot says, use the dashboard's Chat messages page, or edit
// messages.local.json in the data folder.
const defaultMessages = {
    general: {
        permissionDenied: '@{{username}} you don\'t have permission to use this command. wuh',
        commandFailed: '@{{username}} command failed. umm',
        // !queueifyabout. The links have a space on both sides: Twitch takes
        // whatever touches one as part of it.
        about: 'queueify is an advanced Twitch and Spotify queue bot! Check it out here: https://queueify-docs.vercel.app DinoDance | One-click install: https://queueify-docs.vercel.app/download'
    },
    queue: {
        chatDisabledRedeemEnabled: '@{{username}} Chat requests are disabled. Use the channel point redeem instead :)',
        chatAndRedeemDisabled: '@{{username}} Both chat and channel point redeems are disabled Sadge',
        spotifyQueueCheckFailed: 'Couldn\'t check the Spotify queue. umm',
        empty: 'No queued songs are currently pending Aware',
        item: '{{position}}. {{name}} (@{{queuedBy}})',
        itemList: '{{items}}',
        // After the list, when it was cut short.
        more: '...and {{count}} more after these',
        closed: '@{{username}} the queue is currently closed Sadge',
        cooldown: '@{{username}} wait {{seconds}}s before queueing again',
        invalidUrl: '@{{username}} invalid song URL, try: https://open.spotify.com/track/<id>',
        notFound: '@{{username}} couldn\'t find that Spotify song',
        blockedArtist: '@{{username}} the artist {{artist}} is blocked',
        blockedSong: '@{{username}} that song is blocked',
        // A viewer taken off requests with !deny.
        blockedUser: '@{{username}} you can\'t queue songs',
        // Only said for a redeem: their last request was still going in.
        requestPending: '@{{username}} your last request is still going in. Try again in a moment{{refundSuffix}}',
        // {{limit}} is said in words, like "1 song" or "3 songs".
        userLimit: '@{{username}} you can only have {{limit}} in the queue at a time. Wait for one to play{{refundSuffix}}',
        recent: '@{{username}} you queued that song recently. Try again in {{seconds}}s{{refundSuffix}}',
        added: '@{{username}} song added to queue!! DinoDance ({{count}} in queue)',
        // Used in place of `added` when how long until it plays is known,
        // unless `added` has been reworded - see queueSong.js.
        addedWithWait: '@{{username}} song added to queue!! DinoDance ({{count}} in queue, plays in about {{minutes}} min)',
        tooLong: '@{{username}} song is too long, max {{maxSeconds}}s{{refundSuffix}}',
        explicit: '@{{username}} no explicit songs allowed{{refundSuffix}}',
        alreadyQueued: '@{{username}} that song is already in the queue{{refundSuffix}}',
        addFailed: '@{{username}} couldn\'t add that song to the queue right now.',
        // A song that was waiting its turn, which Spotify then would not take.
        lost: '@{{username}} Spotify wouldn\'t play {{name}}, so it\'s off the queue{{refundSuffix}}',
        // Spotify asked queueify to wait longer than it will - see spotify.js.
        spotifyBusy: '@{{username}} Spotify is busy right now. Try again in a few minutes{{refundSuffix}}',
        subOnly: '@{{username}} song requests are for subs only right now{{refundSuffix}}',
        // A redeem says nothing of a sub. Saying anything in chat shows their
        // badge, which is what lets the next try through.
        subOnlyUnconfirmed: '@{{username}} couldn\'t confirm you\'re a sub. Say something in chat, then try again{{refundSuffix}}'
    },
    moderation: {
        usageAllow: 'usage: !allow <username>', allowed: '@{{username}} can queue songs again smileCat',
        usageDeny: 'usage: !deny <username>', denied: '@{{username}} can no longer queue songs D: wuh',
        usageBlockArtist: 'usage: !blockartist <artist_name>', blockedArtist: 'artist blocked: {{artist}}',
        usageBlockSong: 'usage: !blocksong <spotify_track_url>', blockedSong: 'song blocked',
        usageUnblockArtist: 'usage: !unblockartist <artist_name>', artistNotBlocked: 'artist was not blocked: {{artist}}',
        artistUnblocked: 'artist unblocked: {{artist}}', usageUnblockSong: 'usage: !unblocksong <spotify_track_url>', songUnblocked: 'song unblocked'
    },
    settings: {
        queueAlreadyClosed: 'Queue is already closed', queueClosed: 'Song queue is now closed! DinoDance',
        queueAlreadyOpen: 'Queue is already open', queueOpened: 'Song queue is now open! DinoDance',
        // !qclear. The rest of the queue is in Spotify, which queueify cannot
        // take songs out of.
        waitingCleared: 'Cleared {{count}} waiting. What\'s already in Spotify still plays',
        waitingEmpty: 'Nothing to clear. Every request is already in Spotify',
        chatAlreadyDisabled: 'Chat queue is already disabled', chatDisabled: 'Chat song requests disabled',
        chatAlreadyEnabled: 'Chat queue is already enabled', chatEnabled: 'Chat song requests enabled',
        redeemsDisabled: 'Spotify redeems are now disabled Aware', redeemsEnabled: 'Spotify redeems are now enabled YIPPIE',
        currentDelay: 'You can queue a song every {{delay}}', invalidDelay: 'usage: !delay <seconds> (0-3600)',
        delayUpdated: 'Queue delay set to {{delay}}', currentDuration: 'Current max song length: {{duration}}',
        invalidDuration: '@{{username}} please provide a valid duration in seconds (must be > 0)',
        durationUpdated: '@{{username}} the maximum song length has been set to {{duration}}',
        permissionToChange: '@{{username}} you don\'t have permission to change this value',
        explicitAlreadyAllowed: 'Explicit songs are already allowed', explicitAllowed: 'Explicit songs are now allowed',
        explicitAlreadyBlocked: 'Explicit songs are already blocked', explicitBlocked: 'Explicit songs are now blocked',
        explicitUsage: 'Usage: !explicit on | !explicit off', currentRepeatDelay: 'Current same-song repeat block is {{delay}}',
        invalidRepeatDelay: 'usage: !repeatdelay <seconds> (0-86400)', repeatDelayUpdated: 'Same-song queue delay set to {{delay}}',
        subOnlyOn: 'Song requests are now for subs only', subOnlyOff: 'Song requests are open to everyone again',
        subOnlyAlreadyOn: 'Song requests are already subs only', subOnlyAlreadyOff: 'Song requests are already open to everyone',
        subOnlyUsage: 'Usage: !subonly on | !subonly off',
        subOnlyRewardFailed: 'Couldn\'t update the channel point reward\'s description: {{reason}}',
        // {{limit}} is said in words, like "1 song" or "3 songs".
        currentSongLimit: 'Each viewer can have {{limit}} in the queue at a time',
        songLimitOff: 'There is no limit on how many songs a viewer can have queued',
        songLimitUpdated: 'Each viewer can now have {{limit}} in the queue at a time',
        songLimitDisabled: 'Viewers can now queue as many songs as they like',
        invalidSongLimit: 'usage: !songlimit <1-50> | !songlimit off'
    },
    playback: {
        currentLookupFailed: 'Couldn\'t check the current Spotify song. Is Spotify running?',
        nothingPlaying: 'No Spotify track is currently playing.', currentSong: 'Current song: {{name}} - {{artists}} DinoDance',
        // Only used when queueify is certain this is the song it queued for
        // that person - otherwise currentSong above is said instead.
        currentSongQueuedBy: 'Current song: {{name}} - {{artists}}, queued by @{{queuedBy}} DinoDance',
        // Said when a viewer's song starts, if that is switched on in the
        // admin dashboard.
        requestStarted: 'Now playing: {{name}} - {{artists}}, queued by @{{queuedBy}} DinoDance',
        skipped: 'Skipped to the next track! DinoDance',
        skipFailed: 'Couldn\'t skip the Spotify track. Check that Spotify is playing on an active device.'
    },
    widget: {
        bottomOnlyMods: '@{{username}} only mods can save presets.', bottomSaved: 'Saved Bottom Center preset for {{theme}}.',
        bottomPermission: '@{{username}} you lack permission to use this command.', bottomMissing: 'Bottom Center preset not set for {{theme}}. Use !bc set',
        topOnlyMods: '@{{username}} only mods can save presets.', topSaved: 'Saved Top Right preset for {{theme}}.',
        topPermission: '@{{username}} you lack permission to use this command.', topMissing: 'Top Right preset not set for {{theme}}. Use !tr set',
        // For the position commands the streamer made - see services/widgetSpots.js.
        spotOnlyMods: '@{{username}} only mods can save presets.', spotSaved: 'Saved !{{command}} for {{theme}}.',
        spotPermission: '@{{username}} you lack permission to use this command.', spotMissing: '!{{command}} is not set for {{theme}}. Use !{{command}} set',
        obsNotConfigured: '@{{username}} OBS is not connected yet. Open the dashboard at {{dashboard}} and finish the OBS step - it applies straight away, no restart needed.',
        obsUnreachable: '@{{username}} could not reach OBS at {{ip}}:{{port}}. Open OBS, enable Tools -> WebSocket Server Settings, then run the command again.',
        obsSceneMissing: '@{{username}} OBS has no scene called "{{scene}}". Open {{dashboard}} and pick your scene from the list, then try again.',
        obsSourceMissing: '@{{username}} "{{source}}" is not in the "{{scene}}" scene. Open {{dashboard}} and pick the widget source from the list, then try again.',
        availableThemes: 'Current theme: {{current}} | Available themes: {{themes}}', unknownTheme: 'Unknown theme "{{theme}}". Available: {{themes}}',
        themeAlreadySet: 'Widget theme is already set to {{theme}}', themeChanged: 'Widget theme changed to {{theme}}',
        position: 'Position: X={{x}}, Y={{y}}'
    },
    recaps: {
        // Said to the streamer while live, on up to three days, once a month
        // or a year is over - see services/recapNotices.js.
        ready: '@{{username}} your {{recaps}} ready DinoDance Open it from Stats in the dashboard. Type yes and I\'ll stop reminding you',
        seen: '@{{username}} got it, no more reminders smileCat',
        // !recap, for a viewer's own yearly recap link - see services/recapLinks.js.
        link: '@{{username}} your {{year}} recap: {{url}} (link works for {{days}} more days)',
        none: '@{{username}} you didn\'t queue any songs in {{year}}, so there\'s no recap for you',
        notYet: '@{{username}} recap links come out once the year is over',
        soon: '@{{username}} the recap links aren\'t up yet. Try again in a bit',
        tooMany: '@{{username}} this channel has too many viewers for recap links. Your recap is still on the streamer\'s Stats page',
        limit: '@{{username}} Cloudflare\'s free daily limit for recap links was reached, so they\'ll be up tomorrow',
        expired: '@{{username}} the {{year}} recap links have expired. They last 14 days',
        off: '@{{username}} recap links are turned off on this channel',
        streamer: '@{{username}} your recap and everyone\'s are on the Stats page in the dashboard'
    },
    perks: {
        link: '@{{username}} subs can pick an effect for when their songs start: {{url}}',
        set: '@{{username}} your songs now start with {{effect}} DinoDance',
        cleared: '@{{username}} your songs are back to the default effect',
        notSub: '@{{username}} picking an effect is a sub perk. Have a look at them here: {{url}}',
        unknown: '@{{username}} there is no effect called "{{effect}}". Pick one here: {{url}}',
        unknownColor: '@{{username}} there are no colors called "{{colors}}". Try one of: {{list}}',
        needsTier: '@{{username}} {{effect}} is for Tier {{tier}} subs and up. Pick another here: {{url}}',
        disabled: '@{{username}} song effects are turned off on this channel'
    }
};

let activeMessages = structuredClone(defaultMessages);
let reloadTimer;

function getNestedValue(source, key) {
    return key.split('.').reduce((value, part) => value?.[part], source);
}

/** A messages file, or {} when there is none. A file that does not parse throws. */
function readMessageFile(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8')) || {};
    } catch (err) {
        if (err.code === 'ENOENT') return {};
        throw new Error(`${path.basename(file)}: ${err.message}`);
    }
}

function loadMessages() {
    try {
        const shipped = readMessageFile(SHIPPED_FILE);
        const local = readMessageFile(LOCAL_FILE);
        const merged = structuredClone(defaultMessages);
        for (const [category, defaults] of Object.entries(defaultMessages)) {
            merged[category] = { ...defaults, ...(shipped[category] || {}), ...(local[category] || {}) };
        }
        activeMessages = merged;
    } catch (err) {
        // Caught mid-save, or broken by hand: what was working stays.
        console.warn(`Failed to load chat messages; keeping previous messages:`, err.message);
    }
}

/**
 * The messages in `source` that differ from the defaults, by group. Anything
 * that is not one of queueify's messages is left out.
 */
function changedFromDefaults(source = {}) {
    const changed = {};
    for (const [category, defaults] of Object.entries(defaultMessages)) {
        for (const [key, text] of Object.entries(source[category] || {})) {
            if (typeof defaults[key] !== 'string' || typeof text !== 'string' || text === defaults[key]) continue;
            (changed[category] ??= {})[key] = text;
        }
    }
    return changed;
}

/** Written whole and then swapped in, so the watcher never reads half a file. */
function writeMessageFile(file, contents) {
    const temp = `${file}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(contents, null, 2) + '\n');
    fs.renameSync(temp, file);
}

/**
 * Once, on the first start with messages.local.json: wording changed in
 * messages.json - by hand, or by a dashboard from before, which saved there -
 * is copied into messages.local.json. messages.json can then be put back the
 * way it shipped without losing any of it. Only what differs from the
 * defaults is copied, and the shipped file says what they say, so that is
 * exactly what the streamer changed.
 *
 * Returns how many messages were copied.
 */
function moveSavedWording() {
    if (fs.existsSync(LOCAL_FILE)) return 0;

    let changed;
    try {
        changed = changedFromDefaults(readMessageFile(SHIPPED_FILE));
    } catch (err) {
        console.warn('Could not read chat messages to move them:', err.message);
        return 0;
    }

    const count = Object.values(changed).reduce((total, group) => total + Object.keys(group).length, 0);
    if (!count) return 0;

    try {
        writeMessageFile(LOCAL_FILE, changed);
    } catch (err) {
        console.warn(`Could not write ${path.basename(LOCAL_FILE)}:`, err.message);
        return 0;
    }

    loadMessages();
    return count;
}

function formatMessage(template, values = {}) {
    return template.replace(/{{\s*([\w.]+)\s*}}/g, (token, key) => {
        if (!(key in values)) {
            console.warn(`Missing value for message placeholder ${token}`);
            return '';
        }
        return String(values[key]);
    });
}

function message(key, values = {}) {
    const active = getNestedValue(activeMessages, key);
    const template = typeof active === 'string' ? active : getNestedValue(defaultMessages, key);
    if (typeof template !== 'string') {
        console.warn(`Unknown chat message key: ${key}`);
        return '';
    }
    return formatMessage(template, values);
}

/**
 * Says a message in chat. Never throws and never rejects: tmi.js rejects a
 * message sent while chat is disconnected (Twitch reconnects every bot now and
 * then), and a rejection nobody handles ends the whole process on Node 15 and
 * later. A missed reply is worth a line in the window, not the bot.
 * Resolves true once sent, false if it could not be.
 */
function sayMessage(client, channel, key, values = {}) {
    // Switched off in the dashboard, for everyone or for this message alone.
    // See services/replies.js. Resolves false like any reply that wasn't sent.
    if (!require('./replies').allowed(key)) return Promise.resolve(false);
    const text = message(key, values);
    let sending;
    try {
        sending = Promise.resolve(client.say(channel, text));
    } catch (err) {
        sending = Promise.reject(err);
    }
    return sending.then(() => true, err => {
        console.warn(`Could not say in chat (${err?.message || err}): ${text}`);
        return false;
    });
}

function watchMessages() {
    for (const file of [SHIPPED_FILE, LOCAL_FILE]) {
        const watcher = fs.watchFile(file, { interval: 500 }, () => {
            clearTimeout(reloadTimer);
            reloadTimer = setTimeout(loadMessages, RELOAD_DELAY_MS);
        });

        watcher.unref?.();
    }
}

loadMessages();
watchMessages();

// `defaults` is exported so the admin page can show what a message started
// as, and warn when an edit drops a placeholder.
/** Whether a message has been changed from queueify's own wording. */
function isReworded(key) {
    const active = getNestedValue(activeMessages, key);
    return typeof active === 'string' && active !== getNestedValue(defaultMessages, key);
}

module.exports = {
    message, sayMessage, isReworded, moveSavedWording, changedFromDefaults, writeMessageFile,
    defaults: defaultMessages, SHIPPED_FILE, LOCAL_FILE
};

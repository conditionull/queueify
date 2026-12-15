const fs = require('fs');
const path = require('path');

const MESSAGES_FILE = path.join(__dirname, '../config/messages.json');
const RELOAD_DELAY_MS = 100;

// Only edit config/messages.json to change messages. This file acts as a fallback for invalid or missing messages in config/messages.json
const defaultMessages = {
    general: {
        permissionDenied: '@{{username}} you don\'t have permission to use this command. wuh',
        commandFailed: '@{{username}} command failed. umm'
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
        recent: '@{{username}} you queued that song recently. Try again in {{seconds}}s{{refundSuffix}}',
        added: '@{{username}} song added to queue!! DinoDance ({{count}} in queue)',
        // Used in place of `added` when how long until it plays is known,
        // unless `added` has been reworded - see queueSong.js.
        addedWithWait: '@{{username}} song added to queue!! DinoDance ({{count}} in queue, plays in about {{minutes}} min)',
        tooLong: '@{{username}} song is too long, max {{maxSeconds}}s{{refundSuffix}}',
        explicit: '@{{username}} no explicit songs allowed{{refundSuffix}}',
        alreadyQueued: '@{{username}} that song is already in the queue{{refundSuffix}}',
        addFailed: '@{{username}} couldn\'t add that song to the queue right now.',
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
        chatAlreadyDisabled: 'Chat queue is already disabled', chatDisabled: 'Chat song requests disabled',
        chatAlreadyEnabled: 'Chat queue is already enabled', chatEnabled: 'Chat song requests enabled',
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
        subOnlyRewardFailed: 'Couldn\'t update the channel point reward\'s description: {{reason}}'
    },
    playback: {
        currentLookupFailed: 'Couldn\'t check the current Spotify song. Is Spotify running?',
        nothingPlaying: 'No Spotify track is currently playing.', currentSong: 'Current song: {{name}} - {{artists}} DinoDance',
        // Only used when Queueify is certain this is the song it queued for
        // that person - otherwise currentSong above is said instead.
        currentSongQueuedBy: 'Current song: {{name}} - {{artists}}, queued by @{{queuedBy}} DinoDance',
        // Said when a viewer's song starts, if that is switched on in the
        // admin dashboard.
        requestStarted: 'Now playing: {{name}} - {{artists}}, queued by @{{queuedBy}} DinoDance',
        skipped: 'Skipped to the next track! DinoDance',
        skipFailed: 'Couldn\'t skip the Spotify track; check that Spotify is playing on an active device.'
    },
    widget: {
        bottomOnlyMods: '@{{username}} only mods can save presets.', bottomSaved: 'Saved Bottom Center preset for {{theme}}.',
        bottomPermission: '@{{username}} you lack permission to use this command.', bottomMissing: 'Bottom Center preset not set for {{theme}}. Use !bc set',
        topOnlyMods: '@{{username}} only mods can save presets.', topSaved: 'Saved Top Right preset for {{theme}}.',
        topPermission: '@{{username}} you lack permission to use this command.', topMissing: 'Top Right preset not set for {{theme}}. Use !tr set',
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

function loadMessages() {
    try {
        const parsed = JSON.parse(fs.readFileSync(MESSAGES_FILE, 'utf8'));
        activeMessages = { ...structuredClone(defaultMessages), ...parsed };
        for (const [category, defaults] of Object.entries(defaultMessages)) {
            activeMessages[category] = { ...defaults, ...(parsed[category] || {}) };
        }
    } catch (err) {
        console.warn(`Failed to load ${path.basename(MESSAGES_FILE)}; keeping previous messages:`, err.message);
    }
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
    const template = getNestedValue(activeMessages, key) ?? getNestedValue(defaultMessages, key);
    if (typeof template !== 'string') {
        console.warn(`Unknown chat message key: ${key}`);
        return '';
    }
    return formatMessage(template, values);
}

function sayMessage(client, channel, key, values = {}) {
    client.say(channel, message(key, values));
}

function watchMessages() {
    const watcher = fs.watchFile(MESSAGES_FILE, { interval: 500 }, () => {
        clearTimeout(reloadTimer);
        reloadTimer = setTimeout(loadMessages, RELOAD_DELAY_MS);
    });

    watcher.unref?.();
}

loadMessages();
watchMessages();

// `defaults` is exported so the admin page can show what a message started
// as, and warn when an edit drops a placeholder.
/** Whether a message has been changed from Queueify's own wording. */
function isReworded(key) {
    const active = getNestedValue(activeMessages, key);
    return typeof active === 'string' && active !== getNestedValue(defaultMessages, key);
}

module.exports = { message, sayMessage, isReworded, defaults: defaultMessages };

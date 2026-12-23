const fs = require('fs');
const fsPromises = require('fs/promises');
const path = require('path');

const state = require('../core/state');
const setRewardEnabled = require('./setRewardEnabled');
const aliases = require('./aliases');
const userSettings = require('../config/userSettings');
const { buildCatalog } = require('./commandCatalog');
const commandCooldowns = require('./commandCooldowns');
const subOnlyReward = require('./subOnly');

/**
 * Reading and writing the things the bot is configured with, for the admin
 * pages.
 *
 * Everything here goes to the same files the bot already watches - queue
 * settings through `core/state`, aliases and messages as their own JSON - so a
 * change from the browser lands exactly where a change by hand would, and is
 * picked up without a restart.
 */

// Where the dashboard saves chat messages - not config/messages.json, which
// ships with Queueify. See services/messages.js. Worked out here as well as
// there, so a test's sandbox is used even when messages.js was loaded first.
const MESSAGES_FILE = process.env.QUEUEIFY_MESSAGES_FILE
    || require('../core/paths').dataFile('messages.local.json');
const SHIPPED_MESSAGES_FILE = process.env.QUEUEIFY_SHIPPED_MESSAGES_FILE
    || path.join(__dirname, '..', 'config', 'messages.json');

// Where the dashboard saves aliases - not config/aliases.json, which ships
// with Queueify. See services/aliases.js.
const ALIASES_FILE = process.env.QUEUEIFY_ALIASES_FILE || aliases.LOCAL_FILE;

class ConfigError extends Error {
    constructor(message) {
        super(message);
        this.code = 'invalid_config';
    }
}

/* ------------------------------------------------------------- settings */

// Everything an admin can change about how the queue behaves, with the limits
// the chat commands enforce, so both routes agree.
const QUEUE_FIELDS = {
    cooldownSeconds: {
        label: 'Wait between requests', min: 0, max: 3600, unit: 'seconds',
        hint: 'How long a viewer waits after queueing a song before they can queue another. 0 means no wait'
    },
    repeatBlockSeconds: {
        label: 'Block the same song for', min: 0, max: 86400, unit: 'seconds',
        hint: 'How long before a viewer can queue the same song again. 0 means no block'
    },
    maxSongLength: {
        label: 'Longest song allowed', min: 1, max: 3600, unit: 'seconds',
        hint: 'Longer songs are turned away, and redeems get their points back'
    },
    maxSongsPerViewer: {
        label: 'Queued songs per viewer', min: 0, max: 50, unit: 'songs',
        hint: "How many songs one viewer can have waiting in the queue at once. The song playing doesn't count, and the streamer has no limit. 0 means no limit"
    },
    chatEnabled: { label: 'Requests from chat', type: 'boolean' },
    redeemsEnabled: { label: 'Channel point requests', type: 'boolean' },
    allowExplicit: { label: 'Allow explicit tracks', type: 'boolean' },
    blockQueuedSongs: {
        label: 'Turn away songs already in the queue',
        type: 'boolean',
        hint: "When someone requests a song that's already coming up in Spotify's queue, it's refused so the same song doesn't play twice. That's Spotify's own queue, so songs coming up from your playlist, album, or autoplay count too, not just viewer requests. Redeems get their points back. Only the next 20 songs are checked"
    },
    queueEnabled: { label: 'Queue open', type: 'boolean' },
    subOnly: {
        label: 'Subs only',
        type: 'boolean',
        hint: 'Non-subs are turned away and their points refunded. Also !subonly on | off'
    },
    subOnlySuffix: {
        label: 'Reward note while subs only',
        type: 'text',
        maxLength: subOnlyReward.MAX_SUFFIX_LENGTH,
        hint: "Added to the end of the reward's description while subs only is on"
    },
    botReplies: {
        label: 'Bot replies in chat',
        type: 'boolean',
        hint: "Off, the bot only answers mods' commands, like !qoff or !delay 60. Songs still get queued and points refunded, without a word in chat. To quiet just some replies, switch them off in Chat messages"
    },
    announceRequests: {
        label: 'Announce requests as they play',
        type: 'boolean',
        hint: 'Says the song and who queued it in chat when it starts'
    },
    sayWaitTime: {
        label: 'Say when a queued song will play',
        type: 'boolean',
        hint: 'Adds "plays in about 9 min" to the message when a song is queued'
    },
    recapLinks: {
        label: 'Share viewer recaps as links',
        type: 'boolean',
        hint: 'When the year is over, each viewer gets a link to their recap for 14 days with !recap'
    },
    showChatInTerminal: {
        label: 'Show chat in the Queueify window',
        type: 'boolean',
        hint: "Prints every chat message in the window Queueify runs in. Off, the window only shows what Queueify does, so its own messages don't scroll away"
    }
};

function readQueueSettings() {
    const values = {};

    for (const key of Object.keys(QUEUE_FIELDS)) {
        values[key] = state[key];
    }

    return values;
}

/**
 * Applies the queue settings, doing whatever the matching chat command does.
 *
 * Most of these are just a flag the bot reads. Channel point requests are not:
 * !redeemon and !redeemoff also enable or disable the reward on Twitch, so
 * that viewers cannot spend points on something the bot is ignoring. Setting
 * the flag alone left the reward live and the points being taken.
 */
async function writeQueueSettings(input = {}) {
    const changed = [];
    const previousSuffix = state.subOnlySuffix;

    for (const [key, field] of Object.entries(QUEUE_FIELDS)) {
        if (!(key in input)) continue;
        if (key === 'redeemsEnabled') continue;   // handled below, it talks to Twitch

        if (field.type === 'boolean') {
            const value = Boolean(input[key]);
            if (state[key] === value) continue;
            state[key] = value;
        } else if (field.type === 'text') {
            const value = String(input[key] ?? '').trim();
            if (!value) throw new ConfigError(`${field.label} cannot be empty.`);
            if (value.length > field.maxLength) {
                throw new ConfigError(`${field.label} can be at most ${field.maxLength} characters.`);
            }
            if (state[key] === value) continue;
            state[key] = value;
        } else {
            const value = Number(input[key]);

            if (!Number.isFinite(value) || value < field.min || value > field.max) {
                throw new ConfigError(`${field.label} must be between ${field.min} and ${field.max}.`);
            }

            const rounded = Math.round(value);
            if (state[key] === rounded) continue;
            state[key] = rounded;
        }

        changed.push(key);
    }

    if (changed.length) {
        state.saveSettings();
        // Whether the queue is open lives in its own file.
        if (changed.includes('queueEnabled')) state.saveQueueState();
    }

    // After saving: turning non-subs away works whether or not Twitch takes
    // the new description. The refusal is held until the reward below has had
    // its turn, so one "no" from Twitch does not cost the other change.
    let promptError = null;
    if (changed.includes('subOnly') || changed.includes('subOnlySuffix')) {
        try {
            await subOnlyReward.syncRewardPrompt({ previousSuffixes: [previousSuffix], state });
        } catch (err) {
            promptError = new ConfigError(`Saved, but Twitch would not update the reward's description: ${err.message}`);
        }
    }

    // Last, because Twitch can refuse it. Everything above is already saved
    // by then, so a sulking Twitch does not take an unrelated change down
    // with it.
    if ('redeemsEnabled' in input && Boolean(input.redeemsEnabled) !== state.redeemsEnabled) {
        await setRedeemsEnabled(Boolean(input.redeemsEnabled));
        changed.push('redeemsEnabled');
    }

    if (promptError) throw promptError;
    return { changed };
}

/**
 * Turns the channel point reward on or off on Twitch, then records it.
 *
 * The order matters: if Twitch refuses, the flag is left alone, so the bot and
 * the reward never disagree about whether points should be spent.
 */
async function setRedeemsEnabled(enabled) {
    if (!state.spotifyRewardId || !state.broadcasterId) {
        throw new ConfigError(
            'The channel point reward is not set up yet. Create it on the setup dashboard first.'
        );
    }

    try {
        await setRewardEnabled(state.broadcasterId, state.spotifyRewardId, enabled);
    } catch (err) {
        // Twitch's own explanation is more use than a generic failure, but
        // only its first line: the rest is a wall of advice for the terminal.
        const [reason] = String(err.message).split(/\r?\n/);
        throw new ConfigError(`Twitch would not ${enabled ? 'enable' : 'disable'} the reward: ${reason}`);
    }

    state.redeemsEnabled = enabled;
    state.saveSettings();
}

/* ---------------------------------------------------------------- perks */

function readPerks() {
    const perks = require('./perks');
    return {
        perks: state.perks,
        effects: perks.EFFECTS,
        palettes: perks.PALETTES,
        limits: perks.STYLE_LIMITS,
        minutes: perks.REMINDER_MINUTES,
        chatLines: perks.REMINDER_CHAT_LINES,
        maxLength: perks.REMINDER_MAX_LENGTH,
        defaults: perks.DEFAULT_SETTINGS
    };
}

/**
 * Saves the perk settings. What cannot be made sense of is refused rather
 * than quietly replaced: two tiers from the same count would leave one of
 * them never playing, with nothing on the page saying why.
 */
function writePerks(input = {}) {
    const perks = require('./perks');
    const next = perks.normalizeSettings({ ...state.perks, ...input });

    const counts = next.tiers.map(tier => tier.at);
    if (new Set(counts).size !== counts.length) {
        throw new ConfigError('Two tiers start at the same number of songs. Give each its own.');
    }

    if (typeof input.pickerUrl === 'string' && input.pickerUrl.trim() && next.pickerUrl !== input.pickerUrl.trim()) {
        throw new ConfigError('The picker page has to be a web address, starting with https://');
    }

    state.perks = next;
    state.saveSettings();
    return next;
}

/* ------------------------------------------------------------ whitelist */

function cleanNames(users, what) {
    if (!Array.isArray(users)) throw new ConfigError(`The ${what} has to be a list of names.`);

    const cleaned = [...new Set(users
        .map(user => String(user || '').trim().toLowerCase().replace(/^@/, ''))
        .filter(Boolean))];

    for (const user of cleaned) {
        if (!/^[a-z0-9_]{1,25}$/.test(user)) {
            throw new ConfigError(`"${user}" is not a Twitch username.`);
        }
    }

    return cleaned;
}

function listBody(users) {
    return users.map(user => `        ${JSON.stringify(user)}`).join(',\n') + (users.length ? '\n' : '');
}

/**
 * Who may move the widget, and who may never move it.
 *
 * Both lists live in the one file, which is rewritten whole - so whichever
 * list is not being changed is read back and written out again, rather than
 * saving one list and quietly emptying the other.
 */
function writeWidgetAccess({ allowed, denied } = {}) {
    const allowedUsers = allowed === undefined ? userSettings.allowedUsers : cleanNames(allowed, 'whitelist');
    const deniedUsers = denied === undefined ? userSettings.deniedUsers : cleanNames(denied, 'blocklist');

    const body = `// Viewers who may move the widget with !topright / !bottomcenter even though
// they are not mods. Usernames are case-insensitive.
//
// Queueify re-reads this file whenever it changes, so save and use the command
// straight away - no restart needed.

module.exports = {
    allowedUsers: [
${listBody(allowedUsers)}    ],

    // Accounts whose commands are all ignored, even if they are a mod. For
    // bots that repeat other people's messages - a translation bot echoing
    // "!skip" would otherwise run it with its own mod permissions.
    deniedUsers: [
${listBody(deniedUsers)}    ]
};
`;

    fs.writeFileSync(userSettings.SETTINGS_FILE, body);
    return { allowed: allowedUsers, denied: deniedUsers };
}

function writeWhitelist(users) {
    return writeWidgetAccess({ allowed: users }).allowed;
}

/* -------------------------------------------------------------- aliases */

function readAliases() {
    const commands = buildCatalog().flatMap(group => group.commands);

    let saved = {};
    try {
        saved = JSON.parse(fs.readFileSync(ALIASES_FILE, 'utf8'));
    } catch {
        // No file yet, or a broken one: the defaults stand on their own.
    }

    return commands.map(command => ({
        name: command.name,
        group: command.group,
        summary: command.summary,
        defaults: aliases.getDefaults(command.name),
        aliases: command.aliases,
        customized: Array.isArray(saved[command.name]),
        cooldowns: commandCooldowns.limitsFor(state, command.name)
    }));
}

// A wait is in seconds, and an hour is already far longer than anything
// sensible - the upper bound is only here to catch a typo.
const MAX_COOLDOWN_SECONDS = 3600;

/**
 * How often each command may be run.
 *
 * Stored for every command the panel sends, zeros included: a 0 is somebody
 * deciding a command needs no wait, which has to survive a restart rather than
 * falling back to the built-in default.
 */
function writeCommandCooldowns(input = {}) {
    const known = new Set(buildCatalog().flatMap(group => group.commands).map(command => command.name));
    const cleaned = {};

    for (const [name, pair] of Object.entries(input)) {
        if (!known.has(name)) throw new ConfigError(`There is no command called "${name}".`);

        const limits = {};

        for (const which of ['global', 'user']) {
            const value = Number(pair?.[which] ?? 0);

            if (!Number.isFinite(value) || value < 0 || value > MAX_COOLDOWN_SECONDS) {
                const label = which === 'global' ? 'Global cooldown' : 'Per-user cooldown';
                throw new ConfigError(`${label} for !${name} must be between 0 and ${MAX_COOLDOWN_SECONDS}.`);
            }

            limits[which] = Math.round(value);
        }

        cleaned[name] = limits;
    }

    state.commandCooldowns = { ...state.commandCooldowns, ...cleaned };
    state.saveSettings();

    return state.commandCooldowns;
}

async function writeAliases(input = {}) {
    const known = new Set(buildCatalog().flatMap(group => group.commands).map(command => command.name));
    const cleaned = {};
    const taken = new Map();

    for (const [name, list] of Object.entries(input)) {
        if (!known.has(name)) throw new ConfigError(`There is no command called "${name}".`);
        if (!Array.isArray(list)) throw new ConfigError(`Aliases for "${name}" have to be a list.`);

        const names = [...new Set(list
            .map(alias => String(alias || '').trim().toLowerCase().replace(/^!/, ''))
            .filter(Boolean))];

        for (const alias of names) {
            if (!/^[a-z0-9_-]{1,30}$/.test(alias)) {
                throw new ConfigError(`"${alias}" cannot be a command name - use letters, numbers, - and _.`);
            }

            // Two commands answering to one word means one of them never runs.
            const owner = taken.get(alias);
            if (owner && owner !== name) {
                throw new ConfigError(`"!${alias}" is set on both ${owner} and ${name}.`);
            }
            if (known.has(alias) && alias !== name) {
                throw new ConfigError(`"!${alias}" is already the name of another command.`);
            }

            taken.set(alias, name);
        }

        cleaned[name] = names;
    }

    await fsPromises.writeFile(ALIASES_FILE, JSON.stringify(cleaned, null, 4) + '\n');
    return cleaned;
}

/* ------------------------------------------------------------- messages */

function readMessageJson(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8')) || {};
    } catch {
        // Same as above: the defaults are the fallback.
        return {};
    }
}

/** A message's wording in a file, if the file has it as text. */
function wordingIn(saved, category, key) {
    const text = saved[category]?.[key];
    return typeof text === 'string' ? text : undefined;
}

function readMessages() {
    const defaults = require('./messages').defaults;
    const shipped = readMessageJson(SHIPPED_MESSAGES_FILE);
    const local = readMessageJson(MESSAGES_FILE);

    const groups = [];

    for (const [category, entries] of Object.entries(defaults)) {
        groups.push({
            category,
            messages: Object.entries(entries).map(([key, fallback]) => {
                const current = wordingIn(local, category, key) ?? wordingIn(shipped, category, key);

                return {
                    key,
                    text: typeof current === 'string' ? current : fallback,
                    fallback,
                    // The bits that get replaced at runtime, so the editor can
                    // warn when one goes missing.
                    placeholders: [...new Set((fallback.match(/{{\s*[\w.]+\s*}}/g) || []))],
                    customized: typeof current === 'string' && current !== fallback,
                    // Switched off: never said. See services/replies.js.
                    muted: state.mutedMessages.includes(`${category}.${key}`)
                };
            })
        });
    }

    return groups;
}

/**
 * Saves the dashboard's wording to messages.local.json. What was saved before
 * and is not in `input` is kept.
 *
 * Only what says something new is written. A message put back to its default
 * is taken out, so it follows the default if that is ever reworded - unless
 * messages.json words it differently, and then the default has to be written
 * to win over it.
 */
async function writeMessages(input = {}) {
    const { defaults, writeMessageFile } = require('./messages');
    const shipped = readMessageJson(SHIPPED_MESSAGES_FILE);
    const saved = readMessageJson(MESSAGES_FILE);

    // Starts from what is saved, Queueify's own messages only.
    const output = {};
    for (const [category, entries] of Object.entries(defaults)) {
        for (const key of Object.keys(entries)) {
            const text = wordingIn(saved, category, key);
            if (text !== undefined) (output[category] ??= {})[key] = text;
        }
    }

    for (const [category, entries] of Object.entries(input)) {
        if (!defaults[category]) throw new ConfigError(`There is no message group called "${category}".`);
        output[category] ??= {};

        for (const [key, text] of Object.entries(entries)) {
            const fallback = defaults[category][key];
            if (typeof fallback !== 'string') throw new ConfigError(`There is no message called "${category}.${key}".`);

            const value = String(text ?? '').trim();
            if (!value) throw new ConfigError(`"${category}.${key}" cannot be empty.`);
            if (value.length > 480) throw new ConfigError(`"${category}.${key}" is too long for Twitch chat.`);

            // A message that drops a placeholder loses the very thing it was
            // meant to say, so that is refused rather than half-working.
            for (const placeholder of fallback.match(/{{\s*[\w.]+\s*}}/g) || []) {
                if (!value.includes(placeholder)) {
                    throw new ConfigError(`"${category}.${key}" needs to keep ${placeholder}.`);
                }
            }

            const underneath = wordingIn(shipped, category, key) ?? fallback;
            if (value === fallback && underneath === fallback) delete output[category][key];
            else output[category][key] = value;
        }
    }

    for (const category of Object.keys(output)) {
        if (!Object.keys(output[category]).length) delete output[category];
    }

    writeMessageFile(MESSAGES_FILE, output);
    return output;
}

/**
 * The messages switched off in the dashboard, as "queue.added". Saved with
 * the queue settings and read on every message, so it applies straight away.
 */
function writeMutedMessages(keys = []) {
    if (!Array.isArray(keys)) throw new ConfigError('Switched-off messages must be a list.');
    const defaults = require('./messages').defaults;
    const muted = [];
    for (const key of keys) {
        const [category, name, ...rest] = String(key).split('.');
        if (rest.length || typeof defaults[category]?.[name] !== 'string') {
            throw new ConfigError(`There is no message called "${key}".`);
        }
        if (!muted.includes(`${category}.${name}`)) muted.push(`${category}.${name}`);
    }
    state.mutedMessages = muted;
    state.saveSettings();
    return muted;
}

module.exports = {
    ConfigError,
    QUEUE_FIELDS,
    writeMutedMessages,
    MESSAGES_FILE,
    ALIASES_FILE,
    readQueueSettings,
    writeQueueSettings,
    setRedeemsEnabled,
    writeWhitelist,
    writeWidgetAccess,
    readAliases,
    writeAliases,
    writeCommandCooldowns,
    readMessages,
    writeMessages,
    readPerks,
    writePerks
};

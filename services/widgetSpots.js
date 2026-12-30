const fs = require('fs');

const aliases = require('./aliases');
const state = require('../core/state');
const widgetPresets = require('./widgetPresets');

/**
 * The position commands the streamer made, beside `!tr` and `!bc`.
 *
 * One of these is only a name, such as "cam". `!cam set` saves where the
 * widget is, and `!cam` puts it back there. Where that is belongs to a theme,
 * the same as for `!tr` and `!bc`: it is saved in state.widgetPresets under
 * "cam:<theme>", so one command puts every theme in its own place.
 *
 * The name is the identity, which is why there is no rename: another word for
 * the same command is an alias, on the Commands tab.
 */

class SpotError extends Error {
    constructor(message, code) {
        super(message);
        this.code = code;
    }
}

const NAME = /^[a-z0-9][a-z0-9_-]{0,29}$/;

function clean(name) {
    return String(name ?? '').trim().toLowerCase().replace(/^!+/, '');
}

function list() {
    return [...state.widgetSpots];
}

function has(name) {
    return state.widgetSpots.includes(name);
}

/** What already answers to a word in chat, or null. */
function ownerOf(name) {
    // Not at the top: the catalog lists these commands, so each needs the other.
    const commands = require('./commandCatalog').buildCatalog().flatMap(group => group.commands);
    const owner = commands.find(command => command.name === name || command.aliases.includes(name));
    return owner ? owner.name : null;
}

function add(input) {
    const name = clean(input);

    if (!name) throw new SpotError('Type a name for the command, such as cam.', 'invalid');
    // "constructor" and the like would be found on every plain object.
    if (!NAME.test(name) || name in {}) {
        throw new SpotError(`"${name}" can't be a command. Use up to 30 letters, numbers, - and _.`, 'invalid');
    }

    const owner = ownerOf(name);
    if (owner) {
        throw new SpotError(owner === name
            ? `There is already a !${name} command.`
            : `!${name} is already another name for !${owner}.`, 'taken');
    }

    state.widgetSpots = [...state.widgetSpots, name];
    state.saveSettings();
    return name;
}

/** Removes a command, with the spots every theme saved for it. */
function remove(input) {
    const name = clean(input);
    if (!has(name)) throw new SpotError(`There is no !${name} position.`, 'unknown');

    state.widgetSpots = state.widgetSpots.filter(spot => spot !== name);

    // Otherwise a new command with this name would start with old spots.
    state.widgetPresets = Object.fromEntries(
        Object.entries(state.widgetPresets).filter(([key]) => !key.startsWith(`${name}:`)));

    const { [name]: _wait, ...waits } = state.commandCooldowns;
    state.commandCooldowns = waits;

    // Where each theme was last seen still counts. It moves to the mode that
    // takes over, because only a spot from the mode in force is used.
    if (state.activeWidgetPosition === name) state.activeWidgetPosition = 'topright';
    for (const last of Object.values(state.widgetPositions)) {
        if (last.kind === name) last.kind = widgetPresets.kindOf(state.activeWidgetPosition);
    }

    state.saveSettings();
    dropAliases(name);
    return name;
}

function dropAliases(name) {
    try {
        const saved = JSON.parse(fs.readFileSync(aliases.LOCAL_FILE, 'utf8'));
        if (!Object.hasOwn(saved, name)) return;
        delete saved[name];
        fs.writeFileSync(aliases.LOCAL_FILE, JSON.stringify(saved, null, 4) + '\n');
    } catch {
        // No aliases saved, or a file that can't be read: nothing to tidy.
    }
}

/**
 * The command a word in chat runs, if the streamer made one for it.
 *
 * Looked up on every message rather than kept in index.js's command map, so
 * one added in the dashboard works on the next message. index.js asks its own
 * map first, so a command that ships with queueify always wins.
 */
function handlerFor(word) {
    const name = state.widgetSpots.find(spot => spot === word || aliases.getAliases(spot).includes(word));
    return name ? require('./positionCommand')({ name }) : null;
}

module.exports = { SpotError, list, has, add, remove, handlerFor };

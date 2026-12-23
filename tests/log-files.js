// The request log as tests see it: one file per year beside
// QUEUEIFY_HISTORY_FILE (services/history.js), read and written as if it were
// still the one file. Not a test itself: node --test only runs *.test.js.
const fs = require('fs');
const path = require('path');

function parts(historyFile) {
    const log = path.parse(historyFile);
    const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, ch => '\\' + ch);
    const yearFile = new RegExp('^' + escape(log.name) + '-(\\d{4})' + escape(log.ext) + '$');
    return { log, yearFile };
}

/** Every year's file, oldest first. */
function yearFiles(historyFile) {
    const { log, yearFile } = parts(historyFile);
    let names = [];
    try {
        names = fs.readdirSync(log.dir);
    } catch {
        return [];
    }
    return names.filter(name => yearFile.test(name)).sort().map(name => path.join(log.dir, name));
}

const exists = historyFile => yearFiles(historyFile).length > 0;

/** Every year's lines, oldest first, as one text. */
function read(historyFile) {
    return yearFiles(historyFile).map(file => fs.readFileSync(file, 'utf8')).join('');
}

/** Removes every year's file and what is kept beside them. */
function remove(historyFile) {
    const { log, yearFile } = parts(historyFile);
    let names = [];
    try {
        names = fs.readdirSync(log.dir);
    } catch {
        return;
    }
    for (const name of names) {
        const beside = name.startsWith(`${log.name}-`) && (yearFile.test(name) || name.endsWith('.summary.json'));
        if (beside || name === `${log.name}.split.json`) fs.rmSync(path.join(log.dir, name), { force: true });
    }
}

function yearOfLine(line, fallback) {
    try {
        const year = new Date(JSON.parse(line).t).getFullYear();
        return Number.isFinite(year) ? year : fallback;
    } catch {
        return fallback;
    }
}

/**
 * Replaces the log: each line goes to the year of its `t`, and a line
 * without one, or that isn't JSON, to the year before it (this year first).
 */
function write(historyFile, text) {
    remove(historyFile);
    const { log } = parts(historyFile);
    fs.mkdirSync(log.dir, { recursive: true });
    const byYear = new Map();
    let year = new Date().getFullYear();
    for (const line of text.split(/(?<=\n)/)) {
        if (!line) continue;
        year = yearOfLine(line, year);
        byYear.set(year, (byYear.get(year) || '') + line);
    }
    for (const [each, lines] of byYear) fs.writeFileSync(path.join(log.dir, `${log.name}-${each}${log.ext}`), lines);
}

/**
 * Adds raw text to the end of the log, as appendEvent or a torn write would:
 * a line to the year of its `t`, one without, to the newest year's file.
 */
function append(historyFile, text) {
    const { log } = parts(historyFile);
    fs.mkdirSync(log.dir, { recursive: true });
    const newest = yearFiles(historyFile).at(-1);
    let year = newest ? Number(/-(\d{4})\.[^.]*$/.exec(newest)[1]) : new Date().getFullYear();
    for (const line of text.split(/(?<=\n)/)) {
        if (!line) continue;
        year = yearOfLine(line, year);
        fs.appendFileSync(path.join(log.dir, `${log.name}-${year}${log.ext}`), line);
    }
}

module.exports = { yearFiles, exists, read, write, remove, append };

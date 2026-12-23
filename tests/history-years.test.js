const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

/*
 * The request log as one file per year. Each test gets its own folder and a
 * fresh copy of services/history: the file names are worked out at load.
 */
function sandbox() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queueify-years-'));
    process.env.QUEUEIFY_DATA_DIR = dir;
    process.env.QUEUEIFY_HISTORY_FILE = path.join(dir, 'queue-history.jsonl');
    delete require.cache[require.resolve('../services/history')];
    const history = require('../services/history');
    const file = name => path.join(dir, name);
    return { dir, history, file, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test.after(() => {
    delete process.env.QUEUEIFY_DATA_DIR;
    delete process.env.QUEUEIFY_HISTORY_FILE;
    delete require.cache[require.resolve('../services/history')];
});

// Local noon, so the year is the same in every time zone the suite runs in.
const at = (y, m, d) => new Date(y, m - 1, d, 12).toISOString();
const line = (t, extra = {}) => JSON.stringify({ v: 1, t, type: 'request', outcome: 'ok', ...extra }) + '\n';

test('an old single log is copied into one file per year, and left exactly as it was', () => {
    const { history, file, cleanup } = sandbox();
    try {
        const legacy = line(at(2026, 3, 1), { n: 1 }) + line(at(2026, 12, 30), { n: 2 }) + 'torn{"v":1\n' + line(at(2027, 1, 2), { n: 3 }) + line(at(2028, 5, 5), { n: 4 });
        fs.writeFileSync(file('queue-history.jsonl'), legacy);

        assert.deepStrictEqual(history.yearsOnDisk(), [2026, 2027, 2028]);
        assert.strictEqual(fs.readFileSync(file('queue-history.jsonl'), 'utf8'), legacy, 'the original is the backup: untouched');
        // The torn line went with the line before it, as it was.
        assert.strictEqual(fs.readFileSync(file('queue-history-2026.jsonl'), 'utf8'), line(at(2026, 3, 1), { n: 1 }) + line(at(2026, 12, 30), { n: 2 }) + 'torn{"v":1\n');
        assert.deepStrictEqual(history.readEvents().map(e => e.n), [1, 2, 3, 4]);
        assert.deepStrictEqual(history.readEvents({ years: [2027] }).map(e => e.n), [3]);
        assert.deepStrictEqual(history.readEvents({ years: [2031] }), []);
    } finally {
        cleanup();
    }
});

test('the split happens once, and never overwrites a year file', () => {
    const { dir, file, cleanup } = sandbox();
    try {
        fs.writeFileSync(file('queue-history.jsonl'), line(at(2027, 2, 2), { n: 1 }));
        delete require.cache[require.resolve('../services/history')];
        require('../services/history').readEvents();
        fs.appendFileSync(file('queue-history-2027.jsonl'), line(at(2027, 2, 3), { n: 2 }));

        // A new start: the mark says it is done.
        delete require.cache[require.resolve('../services/history')];
        assert.deepStrictEqual(require('../services/history').readEvents().map(e => e.n), [1, 2]);

        // The mark deleted by hand, with year files there: still not redone.
        fs.rmSync(file('queue-history.split.json'));
        delete require.cache[require.resolve('../services/history')];
        assert.deepStrictEqual(require('../services/history').readEvents().map(e => e.n), [1, 2]);
        assert.ok(fs.existsSync(path.join(dir, 'queue-history.split.json')));
    } finally {
        cleanup();
    }
});

test('what an older Queueify writes after a rolled-back update is picked up', () => {
    const { file, cleanup } = sandbox();
    try {
        fs.writeFileSync(file('queue-history.jsonl'), line(at(2027, 2, 2), { n: 1 }));
        delete require.cache[require.resolve('../services/history')];
        require('../services/history').readEvents();

        // The old version only knows the single file, and adds to it.
        fs.appendFileSync(file('queue-history.jsonl'), line(at(2027, 2, 9), { n: 2 }) + line(at(2028, 1, 1), { n: 3 }));
        delete require.cache[require.resolve('../services/history')];
        const history = require('../services/history');
        assert.deepStrictEqual(history.readEvents().map(e => e.n), [1, 2, 3]);

        // And only once.
        delete require.cache[require.resolve('../services/history')];
        assert.deepStrictEqual(require('../services/history').readEvents().map(e => e.n), [1, 2, 3]);
    } finally {
        cleanup();
    }
});

test('new events go to this year\'s file', async () => {
    const { history, file, cleanup } = sandbox();
    try {
        await history.appendEvent({ type: 'ask', trackId: 'x' });
        const year = new Date().getFullYear();
        assert.ok(fs.existsSync(file(`queue-history-${year}.jsonl`)));
        assert.ok(!fs.existsSync(file('queue-history.jsonl')), 'no single file is made any more');
        assert.strictEqual(history.readEvents({ years: [year] })[0].trackId, 'x');
    } finally {
        cleanup();
    }
});

test('reading without holding everything up gives the same events, with progress', async () => {
    const { history, file, cleanup } = sandbox();
    try {
        let body = '';
        for (let n = 0; n < 3000; n += 1) body += line(at(2027, 1 + (n % 12), 1 + (n % 28)), { n, name: 'Café ' + '🎵'.repeat(n % 5) });
        fs.writeFileSync(file('queue-history-2027.jsonl'), body + 'torn{"v":');
        fs.writeFileSync(file('queue-history-2028.jsonl'), line(at(2028, 1, 1), { n: 'last' }));

        const progress = [];
        const events = await history.readEventsAsync({ chunkBytes: 4096, onProgress: (done, total) => progress.push([done, total]) });
        assert.deepStrictEqual(events, history.readEvents());
        assert.ok(progress.length > 10, 'progress as it goes');
        assert.deepStrictEqual(progress.at(-1), [progress[0][1], progress[0][1]]);

        const signal = { aborted: true };
        assert.strictEqual(await history.readEventsAsync({ signal }), null);
    } finally {
        cleanup();
    }
});

test('the newest matching event is found from the end, in older years if needed', () => {
    const { history, file, cleanup } = sandbox();
    try {
        let body = line(at(2027, 1, 1), { type: 'stream', state: 'online', id: 'first' });
        for (let n = 0; n < 5000; n += 1) body += line(at(2027, 6, 1), { n });
        body += line(at(2027, 12, 31), { type: 'stream', state: 'online', id: 'last' }) + line(at(2027, 12, 31), { n: 'after' }) + 'torn';
        fs.writeFileSync(file('queue-history-2027.jsonl'), body);
        fs.writeFileSync(file('queue-history-2028.jsonl'), line(at(2028, 1, 1), { n: 'new year' }));

        assert.strictEqual(history.lastEvent(event => event.type === 'stream').id, 'last');
        assert.strictEqual(history.lastEvent(event => event.type === 'stream', { before: 2027 }), null);
        assert.strictEqual(history.firstEventIn(2027, event => event.type === 'stream').id, 'first');
        assert.strictEqual(history.lastEvent(() => false), null);
    } finally {
        cleanup();
    }
});

/** A fresh start of Queueify on the same folder. */
function restart() {
    delete require.cache[require.resolve('../services/history')];
    return require('../services/history');
}

/** Runs `run` with one of fs's functions failing whenever `when` says so. */
async function failing(name, when, run) {
    const real = fs[name];
    const quiet = console.error;
    console.error = () => {};
    fs[name] = (...args) => {
        if (when(...args)) throw Object.assign(new Error('EPERM: held by another program'), { code: 'EPERM' });
        return real(...args);
    };
    try {
        return await run();
    } finally {
        fs[name] = real;
        console.error = quiet;
    }
}

const threeYears = line(at(2025, 3, 1), { n: 1 }) + line(at(2026, 3, 1), { n: 2 }) + line(at(2027, 1, 2), { n: 3 });

test('a year file that could not be moved into place is moved on the next start', async () => {
    const { dir, history, file, cleanup } = sandbox();
    try {
        fs.writeFileSync(file('queue-history.jsonl'), threeYears);
        await failing('renameSync', from => from.endsWith('2026.jsonl.splitting'), () => {
            history.readEvents();
            assert.ok(fs.existsSync(file('queue-history-2026.jsonl.splitting')));
        });

        assert.deepStrictEqual(restart().readEvents().map(e => e.n), [1, 2, 3]);
        assert.deepStrictEqual(fs.readdirSync(dir).filter(name => /splitting|unsorted|tmp/.test(name)), []);
        assert.deepStrictEqual(restart().readEvents().map(e => e.n), [1, 2, 3], 'and only once');
    } finally {
        cleanup();
    }
});

test('copies left behind without a mark are made again', () => {
    const { history, file, cleanup } = sandbox();
    try {
        fs.writeFileSync(file('queue-history.jsonl'), threeYears);
        fs.writeFileSync(file('queue-history-2025.jsonl'), line(at(2025, 3, 1), { n: 1 }));
        fs.writeFileSync(file('queue-history-2026.jsonl.splitting'), 'half a li');
        assert.deepStrictEqual(history.readEvents().map(e => e.n), [1, 2, 3]);
    } finally {
        cleanup();
    }
});

test('what is recorded while the old log cannot be sorted does not hide it, and is kept', async () => {
    const { dir, history, file, cleanup } = sandbox();
    try {
        fs.writeFileSync(file('queue-history.jsonl'), threeYears);
        await failing('appendFileSync', target => target.endsWith('.splitting'), async () => {
            await history.appendEvent({ type: 'ask', t: at(2027, 6, 1), n: 4 });
            await history.appendEvent({ type: 'ask', t: at(2027, 6, 2), n: 5 });
        });

        const events = restart().readEvents();
        assert.deepStrictEqual(events.map(e => e.n), [1, 2, 3, 4, 5]);
        assert.ok(!fs.readdirSync(dir).some(name => name.includes('unsorted')));
    } finally {
        cleanup();
    }
});

test('an old log that cannot be opened is not taken for no old log', async () => {
    const { history, file, cleanup } = sandbox();
    try {
        fs.writeFileSync(file('queue-history.jsonl'), threeYears);
        await failing('statSync', target => target === file('queue-history.jsonl'), () => history.appendEvent({ type: 'ask', t: at(2027, 6, 1), n: 4 }));
        assert.deepStrictEqual(restart().readEvents().map(e => e.n), [1, 2, 3, 4]);
    } finally {
        cleanup();
    }
});

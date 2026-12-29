/**
 * Stopping the bot on purpose, from anywhere.
 *
 * index.js knows how to stop cleanly - disconnect chat, flush the request log,
 * let debounced state writes land - but that knowledge lives inside main().
 * The updater needs the same clean stop with a different exit code, so main()
 * hands its shutdown in here and the updater asks for it by code.
 *
 * Before main() has registered anything (the bot still waiting on first-time
 * setup), a stop is a wait for pending writes and a plain exit.
 */

// Closing must never hang on a disk that has stopped answering.
const SAVE_TIMEOUT_MS = 5000;

let shutdownHandler = null;
let stopping = false;

function onShutdown(handler) {
    shutdownHandler = handler;
}

async function stop(code = 0) {
    if (stopping) return;
    stopping = true;

    if (shutdownHandler) {
        await shutdownHandler(code);
        return;
    }

    await saved();
    process.exit(code);
}

/**
 * Resolves once what was changed last is on the disk, or after a few seconds
 * if that never happens. It used to be a fixed quarter of a second, which a
 * busy computer can need more than.
 */
async function saved(timeoutMs = SAVE_TIMEOUT_MS) {
    // Only when something loaded them: loading them here would read every
    // file just to close.
    const loaded = file => require.cache[require.resolve(file)]?.exports;
    const writes = [
        loaded('./state')?.saved?.(),
        loaded('../services/history')?.flush?.(),
        loaded('../services/perks')?.flush?.()
    ].map(write => Promise.resolve(write).catch(() => {}));

    let timer;
    await Promise.race([
        Promise.all(writes),
        new Promise(resolve => { timer = setTimeout(resolve, timeoutMs); })
    ]);
    clearTimeout(timer);
}

function isStopping() {
    return stopping;
}

module.exports = { onShutdown, stop, saved, isStopping };

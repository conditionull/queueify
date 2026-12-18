/**
 * Stopping the bot on purpose, from anywhere.
 *
 * index.js knows how to stop cleanly - disconnect chat, flush the request log,
 * let debounced state writes land - but that knowledge lives inside main().
 * The updater needs the same clean stop with a different exit code, so main()
 * hands its shutdown in here and the updater asks for it by code.
 *
 * Before main() has registered anything (the bot still waiting on first-time
 * setup), a stop is a short wait for pending writes and a plain exit.
 */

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

    // core/state.js debounces its writes by ~100ms.
    await new Promise(resolve => setTimeout(resolve, 250));
    process.exit(code);
}

function isStopping() {
    return stopping;
}

module.exports = { onShutdown, stop, isStopping };

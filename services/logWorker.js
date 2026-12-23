const { parentPort, workerData } = require('worker_threads');

/*
 * Work on the request log that takes seconds on a big channel, done away
 * from chat and the overlay:
 *
 * - allTime: every year read and built for All time on the stats page
 *   (services/insights.js). Holds it until ended, and answers for a
 *   profile meanwhile.
 * - summaries: each finished year's summary worked out and saved
 *   (services/yearSummaries.js), for the bot to read from disk.
 */
const catalog = require('./catalog');
catalog.restore(workerData?.catalog);

if (workerData?.task === 'summaries') {
    const yearSummaries = require('./yearSummaries');
    try {
        for (const year of workerData.years) yearSummaries.summaryOf(year);
        parentPort.postMessage({ type: 'done' });
    } catch (err) {
        parentPort.postMessage({ type: 'failed', error: err.message });
    }
} else {
    const insights = require('./insights');

    let lastSent = 0;
    const progress = (done, total) => {
        const now = Date.now();
        if (now - lastSent < 200 && done < total) return;
        lastSent = now;
        parentPort.postMessage({ type: 'progress', done, total });
    };

    // Song details come from the bot's side, which has the Spotify login.
    let detailsArrived = null;
    const lookUp = ids => new Promise(resolve => {
        detailsArrived = resolve;
        parentPort.postMessage({ type: 'lookup', ids });
    });

    parentPort.on('message', message => {
        if (message.op === 'details') {
            catalog.restore(message.entries);
            detailsArrived?.();
        }
        if (message.op !== 'viewer') return;
        let value = null;
        try {
            value = insights.getViewer(message.query, message.now, { allTime: true });
        } catch {
            // Nobody by that name: the page says so.
        }
        parentPort.postMessage({ type: 'answer', id: message.id, value });
    });

    insights.loadAllTimeHere({ onProgress: progress, lookUp }).then(() => {
        const status = insights.allTimeStatus();
        if (status.state !== 'ready') {
            parentPort.postMessage({ type: 'failed', error: status.error || 'Could not read the request log.' });
            return;
        }
        parentPort.postMessage({ type: 'ready', stats: insights.getStats('all'), loadedAt: status.loadedAt });
    });
}

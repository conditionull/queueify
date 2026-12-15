// Kept apart from worker.mjs: a Worker's main file may only export handlers.

/** How long a recap link lasts. */
export const DAYS = 14;

/** Midnight UTC, when Cloudflare's daily free limits reset. */
export const nextReset = (now = Date.now()) => {
    const d = new Date(now);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
};

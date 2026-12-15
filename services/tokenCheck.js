const { loadToken } = require('../twitch-token-store');

/**
 * Twitch asks every app that keeps a login to check its token with
 * /oauth2/validate when it starts and every hour after - see
 * https://dev.twitch.tv/docs/authentication/validate-tokens/. Startup is
 * covered by setupHealth; this is the hourly part. A token Twitch says is
 * no longer good is refreshed, the same as after any other 401.
 */

const HOUR_MS = 60 * 60 * 1000;

async function checkOnce({ validate = require('./setupHealth').validateToken, refresh = require('./twitchAuth').refreshAccessToken, warn = console.warn } = {}) {
    const token = loadToken().access_token;
    if (!token) return 'none';
    const result = await validate(token);
    // Null means Twitch couldn't be reached: try again next hour.
    if (!result) return 'unknown';
    if (result.valid) return 'valid';
    try {
        await refresh(token);
        return 'refreshed';
    } catch (err) {
        warn('Twitch says the login expired, and refreshing it failed:', err.message);
        return 'expired';
    }
}

function start() {
    const timer = setInterval(() => checkOnce().catch(() => {}), HOUR_MS);
    timer.unref?.();
    return timer;
}

module.exports = { checkOnce, start, HOUR_MS };

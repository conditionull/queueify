const express = require('express');
const fs = require('fs');
const path = require('path');

const { readEnv, updateEnv } = require('./envFile');
const { loadToken: loadTwitchToken, clearToken, TOKEN_FILE: TWITCH_TOKEN_FILE } = require('../twitch-token-store');
const { loadToken: loadSpotifyToken } = require('../spotify-token-store');
const {
    requestDeviceCode,
    pollForDeviceToken,
    getTokenIdentity,
    REQUESTED_SCOPES
} = require('../services/twitchDeviceAuth');
const { startSpotifyAuth } = require('../services/spotifyAuthFlow');
const { ensureSpotifyReward } = require('../services/createReward');
const obs = require('../services/obs');
const { repairSetupState } = require('../services/setupHealth');
const { DEFAULT_TWITCH_CLIENT_ID } = require('../config/twitchApp');
const { getObsConfig, getLiveValue, DEFAULT_DASHBOARD_PORT } = require('../config/liveEnv');
const themeStore = require('../services/themeStore');
const iconMotion = require('../services/iconMotion');
const adminConfig = require('../services/adminConfig');
const { readChangelog, parse: parseChangelog } = require('../services/changelog');
const analytics = require('../services/analytics');
const userSettings = require('../config/userSettings');
const widgetLayout = require('../services/widgetLayout');
const widgetPresets = require('../services/widgetPresets');
const widgetSpots = require('../services/widgetSpots');
const sceneThemes = require('../services/sceneThemes');
const state = require('../core/state');

const DEFAULT_PORT = DEFAULT_DASHBOARD_PORT;
// Loopback only: this UI writes .env and holds OAuth tokens, so it must not be
// reachable from the LAN the way the widget server (0.0.0.0) intentionally is.
const HOST = '127.0.0.1';
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** Hostname from a `host` header or a URL authority, port removed. */
function hostnameOf(authority) {
    if (!authority) return '';
    // Keep bracketed IPv6 literals whole; strip a trailing :port from the rest.
    const match = /^(\[[^\]]*\]|[^:]*)(?::\d+)?$/.exec(authority.trim());
    return match ? match[1].toLowerCase() : '';
}

/** Opening one of the dashboard's pages in the browser, and nothing else. */
function isPageVisit(req) {
    return req.method === 'GET' && req.headers['sec-fetch-dest'] === 'document' && req.headers['sec-fetch-mode'] === 'navigate'
        && /^\/(?:[a-z0-9-]+\.html)?$/.test(req.path);
}

function isOwnOrigin(origin, host) {
    try {
        const url = new URL(origin);
        return url.protocol === 'http:' && LOOPBACK_HOSTNAMES.has(hostnameOf(url.host)) && url.host.toLowerCase() === String(host || '').toLowerCase();
    } catch {
        return false;
    }
}


/**
 * Binding to 127.0.0.1 keeps the LAN out, but not the user's own browser: this
 * server sits on a predictable port, and any page they have open can reach it.
 * It writes .env, holds OAuth tokens, and can wipe the Twitch login - so two
 * checks stand between a hostile page and that:
 *
 * Host - blocks DNS rebinding, where an attacker's hostname resolves to
 * 127.0.0.1 and every request from their page then looks same-origin.
 *
 * Origin - blocks cross-origin requests, notably form POSTs, which browsers
 * send without a preflight. The real UI is unaffected: a same-origin fetch
 * either omits Origin or sends our own.
 */
function guardLoopbackOnly(req, res, next) {
    if (!LOOPBACK_HOSTNAMES.has(hostnameOf(req.headers.host))) {
        res.status(403).json({ error: 'Setup only accepts requests addressed to localhost.' });
        return;
    }

    // Its own page exactly: same host and port. Another program on this
    // computer (a different port) is a different origin, and so is "null".
    const origin = req.headers.origin;
    if (origin && !isOwnOrigin(origin, req.headers.host)) {
        res.status(403).json({ error: 'Setup only accepts requests from its own page.' });
        return;
    }

    // A link, image, or script tag on another site sends no Origin, but the
    // browser says where it came from. From anywhere but its own pages (or a
    // request typed in or bookmarked, which says "none"), only opening a
    // page is allowed, so the docs can link to the dashboard. Everything else
    // is refused - an allowlist, not "/api/", because routes match /API/ too.
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none' && !isPageVisit(req)) {
        res.status(403).json({ error: 'Setup only accepts requests from its own page.' });
        return;
    }

    // A browser too old to send Origin or Sec-Fetch-Site could still post a
    // form here from another site. A form can't send JSON, and JSON is all the
    // dashboard reads, so a change with neither its own Origin nor a JSON
    // body is refused.
    const changes = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (changes && !origin && !req.is('application/json')) {
        res.status(403).json({ error: 'Setup only accepts requests from its own page.' });
        return;
    }

    // No other site may show the dashboard in a frame and trick a click on it.
    res.set({
        'X-Frame-Options': 'SAMEORIGIN',
        'Content-Security-Policy': "frame-ancestors 'self'",
        'X-Content-Type-Options': 'nosniff'
    });
    next();
}

// A single in-flight Twitch device flow. Starting a new one supersedes the old.
let twitchFlow = null;
// Same for Spotify: one pending browser round trip at a time.
let spotifyFlow = null;
// Set once every required step is satisfied, so `npm start` can wait on it.
let onSetupComplete = null;
// Problems found by the startup health check, surfaced in the dashboard.
let healthIssues = [];

// Problems with the Twitch login itself. A new login fixes every one of them.
const LOGIN_ISSUES = new Set(['twitch_token_invalid', 'twitch_client_changed', 'twitch_scopes_missing', 'twitch_sub_tiers_missing']);

function setHealthIssues(issues) {
    // Each remembers which login it was about, so it stops showing once that
    // login is replaced, however it was replaced.
    const login = loadTwitchToken().access_token || '';
    healthIssues = (issues || []).map(issue => ({ ...issue, login }));
}

function clearLoginIssues() {
    healthIssues = healthIssues.filter(issue => !LOGIN_ISSUES.has(issue.code));
}

/**
 * The startup problems that still hold. "Expired or revoked" and "a
 * different app" were about a login that is gone once any new one is saved;
 * missing scopes stay until a fresh login, since a renewal keeps the scopes.
 */
function currentHealthIssues() {
    const login = loadTwitchToken().access_token || '';
    return healthIssues
        .filter(issue => !(['twitch_token_invalid', 'twitch_client_changed'].includes(issue.code) && login && login !== issue.login))
        .map(({ login: _login, ...issue }) => issue);
}

function resetTwitchFlow() {
    if (twitchFlow?.controller) twitchFlow.controller.abort();
    twitchFlow = null;
}

async function resetSpotifyFlow() {
    if (spotifyFlow?.close) await spotifyFlow.close().catch(() => {});
    spotifyFlow = null;
}

/**
 * Enough to run: Twitch and Spotify.
 *
 * The channel point reward is deliberately not in here. Channel points need an
 * Affiliate or Partner channel, so plenty of people cannot make one at all,
 * and plenty more do not want one - requiring it meant the bot never started
 * for them. Chat requests work on their own.
 */
function setupIsComplete(status = buildStatus()) {
    return status.twitch.connected && status.spotify.connected;
}

function notifyIfComplete() {
    if (onSetupComplete && setupIsComplete()) {
        const done = onSetupComplete;
        onSetupComplete = null;
        done();
    }
}

function twitchStatus() {
    const env = readEnv();
    const token = loadTwitchToken();

    return {
        connected: Boolean(token.access_token),
        canRefresh: Boolean(token.refresh_token),
        clientId: Boolean(env.TWITCH_CLIENT_ID || process.env.TWITCH_CLIENT_ID),
        broadcaster: env.TWITCH_BROADCASTER_USERNAME || process.env.TWITCH_BROADCASTER_USERNAME || '',
        identity: twitchFlow?.identity || null,
        tokenFile: TWITCH_TOKEN_FILE
    };
}

function spotifyStatus() {
    const env = readEnv();
    const token = loadSpotifyToken();

    return {
        connected: Boolean(token.refresh_token),
        clientId: Boolean(env.SPOTIFY_CLIENT_ID || process.env.SPOTIFY_CLIENT_ID),
        clientSecret: Boolean(env.SPOTIFY_CLIENT_SECRET || process.env.SPOTIFY_CLIENT_SECRET)
    };
}

function rewardStatus() {
    try {
        const settingsFile = process.env.QUEUEIFY_SETTINGS_FILE || require('../core/paths').dataFile('queue-settings.json');
        const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
        return { created: Boolean(settings.spotifyRewardId) };
    } catch {
        return { created: false };
    }
}

function obsStatus() {
    const config = getObsConfig();

    return {
        // Reachable *and* pointed at a scene/source: anything less and the
        // widget commands cannot actually move anything.
        configured: config.configured,
        ip: config.ip,
        port: config.port,
        scene: config.scene,
        source: config.source,
        hasPassword: Boolean(config.password)
    };
}

function canvasStatus() {
    return { configured: Boolean(getLiveValue('SP_DC')) };
}


// Overridable so tests never reach a queueify that happens to be running on
// this machine - hitting the real widget server would change a live overlay.
const WIDGET_URL = process.env.QUEUEIFY_WIDGET_URL || 'http://localhost:3001';
const WIDGET_CONFIG_FILE = process.env.QUEUEIFY_WIDGET_CONFIG_FILE || require('../core/paths').dataFile('widget-config.json');

function readWidgetConfig() {
    try {
        return JSON.parse(fs.readFileSync(WIDGET_CONFIG_FILE, 'utf8'));
    } catch {
        return {};
    }
}



function widgetStatus() {
    // One definition of "the size this widget needs", shared with the code
    // that puts OBS right.
    const config = readWidgetConfig();
    const needed = widgetLayout.requiredSize(config);

    return {
        url: WIDGET_URL,
        renderScale: needed.renderScale,
        width: Math.round(needed.width),
        height: Math.round(needed.height),
        baseWidth: needed.designWidth,
        baseHeight: needed.designHeight,
        fromTheme: Boolean(themeStore.canvasSizeOf(needed.theme))
    };
}

function activateTheme(theme) {
    return widgetLayout.activateTheme(theme);
}

function themeError(res, err) {
    const status = err.code === 'not_found' ? 404
        : ['invalid_name', 'not_editable', 'invalid_theme'].includes(err.code) ? 400
        : 500;

    res.status(status).json({ error: err.message, code: err.code || 'error' });
}

function themeError(res, err) {
    const status = err.code === 'not_found' ? 404
        : ['invalid_name', 'not_editable', 'invalid_theme'].includes(err.code) ? 400
        : 500;

    res.status(status).json({ error: err.message, code: err.code || 'error' });
}

function buildStatus() {
    const env = readEnv();
    const customClientId = env.TWITCH_CLIENT_ID || process.env.TWITCH_CLIENT_ID || '';

    const status = {
        issues: currentHealthIssues(),
        // A pre-existing install still pinned to its own Twitch app: it works,
        // but it misses out on the built-in app's tokenless setup.
        legacyClientId: Boolean(customClientId && customClientId !== DEFAULT_TWITCH_CLIENT_ID),
        // Whether the bot is a mod or VIP in the channel, as Twitch last said.
        // Null until the bot has joined chat. See services/chatSender.js.
        chatBot: require('../services/chatSender').currentStanding(),
        twitch: twitchStatus(),
        spotify: spotifyStatus(),
        reward: rewardStatus(),
        obs: obsStatus(),
        canvas: canvasStatus(),
        widget: widgetStatus()
    };

    status.complete = setupIsComplete(status);
    return status;
}

function createApp() {
    const app = express();
    // Before the body parser: a rejected request should not be parsed at all.
    app.use(guardLoopbackOnly);
    app.use(express.json());

    /**
     * What has changed, for the "What's new" page. Read from CHANGELOG.md on
     * every request so an update is visible without restarting the dashboard.
     */
    app.get('/api/changelog', (req, res) => {
        res.json({
            version: require('../package.json').version,
            releases: readChangelog()
        });
    });

    /**
     * Updates, for a downloaded release - see services/updater.js. A git
     * checkout gets the same answer with release: false, and the page shows
     * it the git commands instead of a button.
     */
    app.get('/api/update', async (req, res) => {
        const updater = require('../services/updater');
        const status = await updater.getStatus({ force: req.query.force === '1' });

        // The changelog sections arrive as the markdown CHANGELOG.md is written
        // in, and go through the same reader the What's new page uses.
        status.changes = parseChangelog(status.changes.map(item => item.markdown).join('\n\n'));
        res.json(status);
    });

    app.post('/api/update', async (req, res) => {
        const updater = require('../services/updater');

        try {
            res.json(await updater.installUpdate());
        } catch (err) {
            res.status(err.code === 'busy' ? 409 : 400).json({ error: err.message, code: err.code });
        }
    });

    app.post('/api/update/dismiss', (req, res) => {
        require('../services/updater').clearResult();
        res.json({ ok: true });
    });

    /** The Quit button. The same clean stop as Ctrl+C, once the page has its answer. */
    app.post('/api/quit', (req, res) => {
        if (require('../services/updater').isBusy() || require('../services/desktopSwitch').isBusy()) {
            res.status(409).json({ error: 'An update is being installed. queueify restarts by itself when it is done.', code: 'busy' });
            return;
        }
        res.json({ ok: true, release: Boolean(require('../services/updater').installDir()) });
        setTimeout(() => require('../core/lifecycle').stop(0), 300);
    });

    /** From a git copy to the desktop version - see services/desktopSwitch.js. */
    app.get('/api/switch', async (req, res) => {
        res.json(await require('../services/desktopSwitch').getStatus());
    });

    app.post('/api/switch', async (req, res) => {
        try {
            res.json(await require('../services/desktopSwitch').switchToDesktop({ keep: req.body?.keep }));
        } catch (err) {
            res.status(['busy', 'choose'].includes(err.code) ? 409 : 400).json({ error: err.message, code: err.code });
        }
    });

    app.post('/api/switch/dismiss', (req, res) => {
        require('../services/desktopSwitch').clearResult();
        res.json({ ok: true });
    });

    app.get('/api/status', (req, res) => {
        res.json(buildStatus());
    });

    app.post('/api/twitch/start', async (req, res) => {
        resetTwitchFlow();

        const controller = new AbortController();
        const flow = {
            controller,
            state: 'pending',
            error: null,
            identity: null,
            prompt: null
        };
        twitchFlow = flow;

        try {
            const prompt = await requestDeviceCode({ scopes: REQUESTED_SCOPES, signal: controller.signal });
            flow.prompt = prompt;

            // Poll in the background; the browser watches /api/twitch/status.
            pollForDeviceToken(prompt, { signal: controller.signal })
                .then(async result => {
                    if (twitchFlow !== flow) return;
                    flow.identity = await getTokenIdentity(result.accessToken, prompt.clientId);
                    flow.missingScopes = result.missingScopes;
                    flow.canRefresh = Boolean(result.refreshToken);
                    // A fresh login has every scope and works, so every reminder
                    // to reconnect is done.
                    clearLoginIssues();
                    flow.state = 'complete';
                    notifyIfComplete();
                })
                .catch(err => {
                    if (twitchFlow !== flow) return;
                    flow.state = 'error';
                    flow.error = { code: err.code || 'unknown', message: err.message };
                });

            res.json({
                userCode: prompt.userCode,
                verificationUri: prompt.verificationUri,
                expiresAt: prompt.expiresAt
            });
        } catch (err) {
            flow.state = 'error';
            flow.error = { code: err.code || 'unknown', message: err.message };
            res.status(400).json(flow.error);
        }
    });

    app.get('/api/twitch/status', (req, res) => {
        if (!twitchFlow) {
            res.json({ state: 'idle' });
            return;
        }

        res.json({
            state: twitchFlow.state,
            error: twitchFlow.error,
            identity: twitchFlow.identity,
            missingScopes: twitchFlow.missingScopes || [],
            canRefresh: twitchFlow.canRefresh !== false,
            userCode: twitchFlow.prompt?.userCode || null,
            verificationUri: twitchFlow.prompt?.verificationUri || null,
            expiresAt: twitchFlow.prompt?.expiresAt || null
        });
    });

    app.post('/api/twitch/cancel', (req, res) => {
        resetTwitchFlow();
        res.json({ ok: true });
    });

    app.post('/api/spotify/start', async (req, res) => {
        await resetSpotifyFlow();

        try {
            const flow = await startSpotifyAuth();
            spotifyFlow = { ...flow, state: 'pending', error: null };

            flow.completion.then(async result => {
                if (!spotifyFlow) return;
                if (result.ok) {
                    spotifyFlow.state = 'complete';
                    // Nothing else will arrive on the redirect URI, so give the
                    // port back - `node auth.js` uses the same one. A failed
                    // attempt deliberately keeps the server up to be retried.
                    await flow.close().catch(() => {});
                    notifyIfComplete();
                } else {
                    spotifyFlow.state = 'error';
                    spotifyFlow.error = result.error;
                }
            });

            res.json({ authorizeUrl: flow.authorizeUrl, redirectUri: flow.redirectUri });
        } catch (err) {
            res.status(400).json({ code: err.code || 'unknown', message: err.message });
        }
    });

    app.get('/api/spotify/status', (req, res) => {
        if (!spotifyFlow) {
            res.json({ state: 'idle' });
            return;
        }
        res.json({ state: spotifyFlow.state, error: spotifyFlow.error });
    });

    app.post('/api/reward/create', async (req, res) => {
        try {
            const reward = await ensureSpotifyReward();
            notifyIfComplete();
            res.json(reward);
        } catch (err) {
            res.status(400).json({ message: err.message });
        }
    });

    // Clean slate for the Twitch half only: drops the old app's credentials
    // and reward link so the user can reconnect against the built-in app.
    // Spotify and all queue settings are left untouched.
    //
    // This is the most destructive thing the dashboard can do, so it will not
    // act on a bare POST: the caller has to say so explicitly. That keeps a
    // stray or replayed request - which carries no body - from unlinking a
    // working setup, and pairs with the cross-origin guard above.
    app.post('/api/migrate/twitch', (req, res) => {
        if (req.body?.confirm !== true) {
            res.status(400).json({ message: 'Switching Twitch applications must be confirmed explicitly.' });
            return;
        }

        try {
            updateEnv({
                TWITCH_CLIENT_ID: '',
                TWITCH_CLIENT_SECRET: '',
                TWITCH_ACCESS_TOKEN: '',
                TWITCH_REFRESH_TOKEN: ''
            });
            delete process.env.TWITCH_CLIENT_ID;
            delete process.env.TWITCH_CLIENT_SECRET;

            clearToken();
            state.forgetSpotifyReward();
            setHealthIssues([]);

            res.json({ ok: true });
        } catch (err) {
            res.status(500).json({ message: err.message });
        }
    });

    app.post('/api/obs/test', async (req, res) => {
        const { ip, port, password } = req.body || {};

        if (!ip || !port) {
            res.status(400).json({ ok: false, error: 'Enter the OBS WebSocket IP and port.' });
            return;
        }

        try {
            // The page is never sent the saved password, so its box is empty
            // on every load. Empty means "the one in .env", not "none" -
            // otherwise the check logs in without it, OBS refuses, and the
            // page reports OBS closed while the bot is using it fine. An OBS
            // without a password just ignores it.
            res.json(await obs.testConnection({ ip, port, password: password || getObsConfig().password }));
        } catch (err) {
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    // Checks the saved sp_dc cookie against Spotify. Loaded lazily: importing
    // the Canvas service starts its TOTP refresh, which setup has no use for
    // unless the user actually asks for this check.
    app.post('/api/canvas/test', async (req, res) => {
        try {
            const { verifyCookie } = await import('../Spotify-Canvas-API/services/spotifyAuthService.js');
            res.json(await verifyCookie());
        } catch (err) {
            res.status(500).json({ ok: false, reason: 'request_failed', message: err.message });
        }
    });

    // Built from the command modules themselves, so the list cannot drift
    // from what chat actually answers to.
    app.get('/api/commands', (req, res) => {
        try {
            const { buildCatalog } = require('../services/commandCatalog');
            res.json({ groups: buildCatalog() });
        } catch (err) {
            res.status(500).json({ error: `Could not read the command list: ${err.message}` });
        }
    });

    // Makes the OBS browser source match a design, rather than asking the
    // user to shrink the design to fit the source.
    app.post('/api/widget/source-size', async (req, res) => {
        const width = Number(req.body?.width);
        const height = Number(req.body?.height);

        if (!Number.isFinite(width) || !Number.isFinite(height) || width < 120 || height < 40) {
            res.status(400).json({ error: 'Give a width of at least 120 and a height of at least 40.' });
            return;
        }

        if (!getObsConfig().configured) {
            res.status(400).json({ error: 'OBS is not connected, so the browser source cannot be resized from here.' });
            return;
        }

        try {
            // Sized for the design that was asked for, not for whatever theme
            // happens to be live. Sizing for the live theme is what used to
            // undo this the instant it was done - the fit button in the editor
            // set the source and the old theme's numbers put it straight back.
            const matched = await widgetLayout.reconcile({ design: { width, height } });

            if (!matched.applied) {
                res.status(400).json({ error: matched.message || 'OBS could not be updated.' });
                return;
            }

            res.json({
                ok: true,
                width: matched.width,
                height: matched.height,
                displayedWidth: matched.displayedWidth,
                displayedHeight: matched.displayedHeight,
                renderScale: matched.renderScale,
                refitted: matched.refitted
            });
        } catch (err) {
            res.status(400).json({ error: err.message });
        }
    });

    /**
     * What OBS is actually showing the widget at, for the theme the editor has
     * open - including the saved !tr / !bc positions and whether they still
     * hold for the size it is now.
     */
    /*
     * The position commands, as buttons.
     *
     * `!tr` / `!bc` put the widget where that theme's preset says, and
     * `!tr set` / `!bc set` save where it is sitting now as that preset. Both
     * go through the same widgetLayout calls the commands do, so the dashboard
     * cannot drift from what a mod gets by typing it.
     *
     * They act on the theme that is live in OBS, because that is the one OBS
     * is showing - which is not necessarily the one open in the editor. The
     * page says so rather than guessing.
     */
    app.post('/api/widget/placement', async (req, res) => {
        const kind = req.body?.kind;
        const action = req.body?.action === 'save' ? 'save' : 'apply';

        if (!widgetPresets.isKind(kind)) {
            return res.status(404).json({
                error: 'That position is not there any more. Reload the page.',
                reason: 'unknown_position'
            });
        }

        try {
            const theme = widgetLayout.readWidgetConfig().theme || 'default';

            if (action === 'save') {
                const saved = await widgetLayout.savePreset(theme, kind);

                if (!saved.saved) {
                    return res.status(409).json({ error: 'OBS is not set up yet.', reason: saved.reason });
                }

                return res.json({ ok: true, action, kind, theme });
            }

            const placed = await widgetLayout.moveToSpot(theme, kind);

            if (placed.reason === 'no_preset') {
                return res.status(409).json({
                    error: 'Nothing saved for this theme yet. Put the widget where you want it in OBS, then press Save this spot.',
                    reason: 'no_preset'
                });
            }

            if (!placed.applied) {
                return res.status(409).json({
                    error: placed.message || 'OBS could not be updated.',
                    reason: placed.reason || 'error'
                });
            }

            return res.json({ ok: true, action, kind, theme });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    // The streamer's own position commands, beside !tr and !bc.
    const spotRoute = change => (req, res) => {
        try {
            res.json({ ok: true, name: change(req), spots: widgetSpots.list() });
        } catch (err) {
            const status = { invalid: 400, taken: 409, unknown: 404 }[err.code] || 500;
            res.status(status).json({ error: err.message, reason: err.code });
        }
    };

    app.post('/api/widget/spots', spotRoute(req => widgetSpots.add(req.body?.name)));
    app.delete('/api/widget/spots/:name', spotRoute(req => widgetSpots.remove(req.params.name)));

    app.get('/api/widget/fit', async (req, res) => {
        try {
            res.json(await widgetLayout.describeFit({
                theme: typeof req.query.theme === 'string' ? req.query.theme : '',
                width: Number(req.query.width),
                height: Number(req.query.height)
            }));
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    /**
     * Which theme belongs to which OBS scene. Switching scenes in OBS then
     * switches the widget with it.
     */
    app.get('/api/scene-themes', async (req, res) => {
        try {
            const scenes = await sceneThemes.listScenes().catch(err => ({ ok: false, error: err.message }));

            // Only asked once OBS has answered, so an unreachable OBS costs
            // one connection attempt rather than two.
            if (scenes.ok) {
                scenes.current = await obs.currentProgramScene().catch(() => null);
            }

            res.json({
                mapping: sceneThemes.read(),
                themes: await themeStore.listThemes(),
                obs: scenes
            });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    app.put('/api/scene-themes', async (req, res) => {
        try {
            const { mapping, dropped } = await sceneThemes.write(req.body?.mapping);

            // Applying it straight away means the change can be seen rather
            // than taken on trust until the next scene switch.
            let applied = null;
            try {
                applied = await sceneThemes.applyForScene(await obs.currentProgramScene());
            } catch {
                // OBS is not reachable; the mapping still saved.
            }

            res.json({ mapping, dropped, applied });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    // ---- Admin pages ---------------------------------------------------

    function adminError(res, err) {
        const status = err.code === 'invalid_config' ? 400 : 500;
        res.status(status).json({ error: err.message });
    }

    app.get('/api/admin/settings', (req, res) => {
        try {
            res.json({
                fields: adminConfig.QUEUE_FIELDS,
                queue: adminConfig.readQueueSettings(),
                whitelist: userSettings.allowedUsers,
                blocklist: userSettings.deniedUsers,
                whitelistFile: userSettings.SETTINGS_FILE,
                widget: widgetStatus(),
                themes: [],
                obs: obsStatus(),
                canvas: canvasStatus()
            });
        } catch (err) {
            adminError(res, err);
        }
    });

    app.put('/api/admin/settings', async (req, res) => {
        try {
            // The whitelist first: the queue settings can be refused by Twitch,
            // and there is no reason for that to lose an unrelated edit.
            // One write for both lists: they share a file.
            let whitelist = userSettings.allowedUsers;
            let blocklist = userSettings.deniedUsers;
            if (Array.isArray(req.body?.whitelist) || Array.isArray(req.body?.blocklist)) {
                ({ allowed: whitelist, denied: blocklist } = adminConfig.writeWidgetAccess({
                    allowed: req.body.whitelist,
                    denied: req.body.blocklist
                }));
            }

            const result = await adminConfig.writeQueueSettings(req.body?.queue || {});

            res.json({ ok: true, changed: result.changed, whitelist, blocklist, queue: adminConfig.readQueueSettings() });
        } catch (err) {
            adminError(res, err);
        }
    });

    app.get('/api/admin/aliases', (req, res) => {
        try {
            res.json({ commands: adminConfig.readAliases(), file: adminConfig.ALIASES_FILE });
        } catch (err) {
            adminError(res, err);
        }
    });

    // The Commands tab saves in one go, so this takes both the aliases and the
    // waits. Cooldowns go first: they are validated in memory and cannot half
    // apply, where writing the alias file can.
    app.put('/api/admin/aliases', async (req, res) => {
        try {
            const cooldowns = req.body?.cooldowns
                ? adminConfig.writeCommandCooldowns(req.body.cooldowns)
                : undefined;

            res.json({
                ok: true,
                aliases: await adminConfig.writeAliases(req.body?.aliases || {}),
                cooldowns
            });
        } catch (err) {
            adminError(res, err);
        }
    });

    app.get('/api/admin/perks', (req, res) => {
        try {
            res.json(adminConfig.readPerks());
        } catch (err) {
            adminError(res, err);
        }
    });

    app.put('/api/admin/perks', (req, res) => {
        try {
            res.json({ ok: true, perks: adminConfig.writePerks(req.body?.perks || {}) });
        } catch (err) {
            adminError(res, err);
        }
    });

    // Themes saved before rewards existed have them off. One button switches
    // them on everywhere, instead of opening each theme in the editor.
    app.get('/api/admin/perks/themes', async (req, res) => {
        try {
            res.json({ off: await themeStore.themesWithRewardsOff() });
        } catch (err) {
            adminError(res, err);
        }
    });

    app.post('/api/admin/perks/themes', async (req, res) => {
        try {
            const result = await themeStore.turnOnRewardsEverywhere();
            // The theme on screen shows the change straight away.
            const active = readWidgetConfig().theme;
            if (result.changed.includes(active)) await activateTheme(active).catch(() => {});
            res.json({ ok: true, ...result });
        } catch (err) {
            adminError(res, err);
        }
    });

    app.get('/api/admin/messages', (req, res) => {
        try {
            res.json({ groups: adminConfig.readMessages(), file: adminConfig.MESSAGES_FILE });
        } catch (err) {
            adminError(res, err);
        }
    });

    app.put('/api/admin/messages', async (req, res) => {
        try {
            await adminConfig.writeMessages(req.body?.messages || {});
            if (req.body && 'muted' in req.body) adminConfig.writeMutedMessages(req.body.muted);
            res.json({ ok: true, groups: adminConfig.readMessages() });
        } catch (err) {
            adminError(res, err);
        }
    });

    // ---- Theme editor -------------------------------------------------

    app.get('/api/themes', async (req, res) => {
        try {
            res.json({
                themes: await themeStore.listThemes(),
                active: readWidgetConfig().theme || 'default',
                defaults: themeStore.defaultModel(),
                presets: themeStore.listPresets(),
                fonts: themeStore.FONTS,
                fontCategories: themeStore.FONT_CATEGORIES
            });
        } catch (err) {
            themeError(res, err);
        }
    });

    app.get('/api/themes/:name', async (req, res) => {
        try {
            const model = await themeStore.readModel(req.params.name);
            res.json({ name: req.params.name, model, icons: themeStore.iconsOf(model) });
        } catch (err) {
            themeError(res, err);
        }
    });

    // A saved theme, ready to draw. One at a time and only as its card comes
    // into view: somebody with thirty themes sees nine of them at once.
    app.get('/api/themes/:name/preview', async (req, res) => {
        try {
            const model = await themeStore.readModel(req.params.name);
            res.json({ name: req.params.name, model, page: themeStore.previewHtml(model) });
        } catch (err) {
            themeError(res, err);
        }
    });

    app.post('/api/themes/:name/label', async (req, res) => {
        try {
            res.json(await themeStore.renameTheme(req.params.name, req.body?.label));
        } catch (err) {
            themeError(res, err);
        }
    });

    app.put('/api/themes/:name', async (req, res) => {
        try {
            const saved = await themeStore.saveTheme(req.params.name, req.body?.model);

            // Saving over the theme that is on screen should show up there
            // straight away, which a re-activate does by reloading the widget.
            let reloaded = false;
            let obsResult = null;

            if (readWidgetConfig().theme === saved.name) {
                reloaded = (await activateTheme(saved.name).catch(() => ({ live: false }))).live;
                // Same design, possibly a new canvas size - and OBS needs to
                // reload the page to show the change either way.
                const placed = await widgetLayout.restorePosition(saved.name);
                obsResult = placed.reason === 'no_preset'
                    ? await widgetLayout.reconcile()
                    : placed;
            }

            res.json({ ...saved, reloaded, obs: obsResult });
        } catch (err) {
            themeError(res, err);
        }
    });

    app.delete('/api/themes/:name', async (req, res) => {
        try {
            const removed = await themeStore.deleteTheme(req.params.name);

            // Never leave the widget pointing at a theme that is gone.
            let switchedTo = null;
            if (readWidgetConfig().theme === removed.name) {
                switchedTo = 'default';
                await activateTheme(switchedTo).catch(() => {});
            }

            res.json({ ...removed, switchedTo });
        } catch (err) {
            themeError(res, err);
        }
    });

    app.post('/api/themes/:name/activate', async (req, res) => {
        try {
            if (!themeStore.exists(req.params.name)) {
                throw new themeStore.ThemeError(`There is no theme called "${req.params.name}".`, 'not_found');
            }

            const { live } = await activateTheme(req.params.name);

            // The new theme may be a different size, and an OBS source that
            // was suspended will not have heard the widget's own reload.
            // Restoring this theme's saved position sizes the source too, in
            // one pass; with no saved position there is only the sizing to do.
            const placed = await widgetLayout.restorePosition(req.params.name);
            const obsResult = placed.reason === 'no_preset'
                ? await widgetLayout.reconcile()
                : placed;

            res.json({ active: req.params.name, live, obs: obsResult, placed });
        } catch (err) {
            themeError(res, err);
        }
    });

    /*
     * Every Lucide icon, once.
     *
     * Names, keywords and drawing instructions together come to well under a
     * megabyte, and this is a loopback-only dashboard - so the picker takes
     * the lot in one request and then searches and draws without going back
     * to the network on every keystroke.
     */
    let iconLibrary = null;

    app.get('/api/icons', async (req, res) => {
        try {
            iconLibrary = iconLibrary || themeStore.iconLibrary();
            // And what makes the animated ones move in the picker.
            res.json({ icons: await iconLibrary, motionCss: iconMotion.pickerRules() });
        } catch (err) {
            // Asked again, it is read again, rather than failing for good.
            iconLibrary = null;
            themeError(res, err);
        }
    });

    // The preview is styled by the very same generator that writes the file,
    // so what the editor shows cannot drift from what the widget renders.
    app.post('/api/themes-preview/css', (req, res) => {
        try {
            const model = themeStore.normalizeModel(req.body?.model);
            // The markup too, for the parts that only exist when a theme uses
            // them - labels, Up next, the knob - so the preview is built from
            // the same generator as the page OBS loads.
            res.json({
                css: themeStore.generateCss(model),
                markup: themeStore.extraMarkup(model),
                bar: themeStore.barMarkup(model),
                icons: themeStore.iconsOf(model),
                model,
                // The whole page, for the small pictures of the theme as it
                // stands, saved or not.
                ...(req.body?.page ? { page: themeStore.previewHtml(model) } : {})
            });
        } catch (err) {
            themeError(res, err);
        }
    });

    // The premade gallery: every premade, ready to draw. Read fresh on every
    // open, so a premade edited a moment ago shows as it is now.
    app.get('/api/presets', (req, res) => {
        try {
            res.json({
                presets: themeStore.listPresets().map(preset => ({
                    ...preset,
                    page: themeStore.previewHtml(preset.model)
                }))
            });
        } catch (err) {
            themeError(res, err);
        }
    });

    // A premade with its options as chosen in the picker, ready to draw.
    app.post('/api/presets/:id/options', (req, res) => {
        try {
            const preset = themeStore.presetWithOptions(req.params.id, req.body?.choices);
            res.json({ model: preset.model, page: themeStore.previewHtml(preset.model) });
        } catch (err) {
            themeError(res, err);
        }
    });

    // The editor previews against the real song when the widget server is up,
    // and against a sample track when it is not, so it always shows something.
    app.get('/api/themes-preview/song', async (req, res) => {
        try {
            // With the queue, so the preview's Up next row and {requester}
            // labels show what the widget would, not stand-ins.
            const upstream = await fetch(`${WIDGET_URL}/api/widget/song?queue=1`);
            const song = await upstream.json();
            if (song && song.title) {
                res.json({ ...song, sample: false });
                return;
            }
        } catch {
            // Falls through to the sample below.
        }

        res.json({
            sample: true,
            isPlaying: true,
            title: 'Every Little Thing She Does Is Magic',
            artist: 'The Police',
            cover: null,
            progressMs: 62000,
            durationMs: 261000,
            palette: {
                vibrant: '#7c5cff',
                darkMuted: '#171423',
                lightVibrant: '#e9e2ff',
                muted: 'rgba(255,255,255,.72)'
            }
        });
    });

    // How sharp the widget is is not a setting any more - queueify sizes the
    // browser source for the design and the space it is shown in. This just
    // re-runs that, for the dashboard's "check it again" button.
    app.post('/api/widget/rematch', async (req, res) => {
        const result = await widgetLayout.reconcile();

        if (!result.applied && result.reason === 'obs_not_configured') {
            res.status(400).json({ error: 'OBS is not connected, so there is nothing to resize.' });
            return;
        }

        if (!result.applied) {
            res.status(400).json({ error: result.message || 'OBS could not be updated.' });
            return;
        }

        res.json(result);
    });

    app.post('/api/env', (req, res) => {
        const updates = req.body || {};
        const allowed = [
            'TWITCH_CLIENT_ID',
            'TWITCH_BROADCASTER_USERNAME',
            'TWITCH_BOT_USERNAME',
            'SPOTIFY_CLIENT_ID',
            'SPOTIFY_CLIENT_SECRET',
            'SPOTIFY_REWARD_NAME',
            'OBS_WEBSOCKET_IP',
            'OBS_WEBSOCKET_PORT',
            'OBS_WEBSOCKET_PASSWORD',
            'OBS_SCENE',
            'OBS_SOURCE',
            'SP_DC'
        ];

        const filtered = {};
        for (const [key, value] of Object.entries(updates)) {
            if (allowed.includes(key) && typeof value === 'string') {
                filtered[key] = value.trim();
            }
        }

        if (!Object.keys(filtered).length) {
            res.status(400).json({ error: 'No supported settings provided' });
            return;
        }

        try {
            updateEnv(filtered);
            res.json({ ok: true, saved: Object.keys(filtered) });
        } catch (err) {
            // A rejected value is the user's paste, not a broken install.
            if (err.code === 'invalid_value') {
                res.status(400).json({ error: err.message });
                return;
            }
            res.status(500).json({ error: `Could not write .env: ${err.message}` });
        }
    });

    /* ------------------------------------------------------------- stats */

    /**
     * The request log, counted up.
     *
     * Read straight off disk on every request - the bot is appending to the
     * same file while this serves it, and there is no restart in between. All
     * three answer with an empty-but-well-formed shape when nothing has been
     * recorded yet, so a brand new install renders as "nothing yet" rather
     * than as an error.
     *
     * These sit inside createApp() so they are behind guardLoopbackOnly: the
     * log names every viewer who has ever made a request, and it stays on this
     * machine.
     */
    // A copy of the request log, to keep somewhere safe. It is the only record
    // of every request; the stats and every year's recaps are read from it.
    // Every year's file one after the other, oldest first: one .jsonl, the
    // same shape the log always had.
    app.get('/api/stats/backup', async (req, res) => {
        const history = require('../services/history');
        const files = history.yearsOnDisk().map(history.fileOf).filter(file => fs.existsSync(file));
        if (!files.length) return res.status(404).json({ error: 'Nothing has been requested yet, so there is nothing to back up.' });
        const now = new Date();
        const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        res.attachment(`queueify-stats-${day}.jsonl`);
        res.type('application/x-ndjson');
        try {
            for (const file of files) {
                await new Promise((resolve, reject) => {
                    const stream = fs.createReadStream(file);
                    // A download canceled partway: nothing more is read.
                    const canceled = () => {
                        stream.destroy();
                        reject(new Error('The download was canceled.'));
                    };
                    res.once('close', canceled);
                    stream.on('error', reject);
                    stream.on('end', () => {
                        res.off('close', canceled);
                        resolve();
                    });
                    stream.pipe(res, { end: false });
                });
            }
            res.end();
        } catch (err) {
            console.warn('The stats backup stopped partway:', err.message);
            res.destroy();
        }
    });

    app.get('/api/stats/overview', (req, res) => {
        try {
            res.json(analytics.getOverview());
        } catch (err) {
            res.status(500).json({ error: `Could not read the request log: ${err.message}` });
        }
    });

    app.get('/api/stats/leaderboards', (req, res) => {
        try {
            res.json(analytics.getLeaderboards());
        } catch (err) {
            res.status(500).json({ error: `Could not read the request log: ${err.message}` });
        }
    });

    app.get('/api/stats/sessions', (req, res) => {
        try {
            res.json({ sessions: analytics.getSessions() });
        } catch (err) {
            res.status(500).json({ error: `Could not read the request log: ${err.message}` });
        }
    });

    /*
     * The reworked stats page and the recaps (services/insights.js). Same
     * loopback guard as above: these name viewers too.
     */
    const insights = require('../services/insights');
    const STAT_RANGES = new Set(['stream', 'month', 'year', 'all']);
    // Song names and the rest come from Spotify each time, not the log.
    // `period` is a recap's: its own year is read, and its twins searched
    // a slice at a time, before it is built (insights.prepareRecap).
    // All time has its own reader, so `range` 'all' prepares nothing here.
    const readLog = async (res, read, { period = null, range = null } = {}) => {
        try {
            if (period) await insights.prepareRecap(period);
            else if (range !== 'all') await insights.prepare({ range });
            const value = await read();
            if (value === null) return res.status(404).json({ error: 'Nothing recorded for that.' });
            res.json(value);
        } catch (err) {
            res.status(500).json({ error: `Could not read the request log: ${err.message}` });
        }
    };

    // All time reads every year, so it loads in the background: until it's
    // ready the page gets 202 and how far along it is, and shows that.
    const allTimeLoading = res => {
        const status = insights.allTimeStatus();
        if (status.state === 'ready') return false;
        if (status.state === 'failed') {
            insights.releaseAllTime();
            res.status(500).json({ error: `Could not read the request log: ${status.error}` });
            return true;
        }
        insights.loadAllTime();
        res.status(202).json({ loading: true, ...insights.allTimeStatus() });
        return true;
    };

    app.get('/api/insights', (req, res) => {
        const range = STAT_RANGES.has(req.query.range) ? req.query.range : 'month';
        if (range === 'all' && allTimeLoading(res)) return;
        readLog(res, () => ({ ...insights.getStats(range), loadedAt: range === 'all' ? insights.allTimeStatus().loadedAt : null }), { range });
    });
    // The page leaving All time, or closing: every year it read is let go.
    app.post('/api/insights/all/release', (req, res) => {
        insights.releaseAllTime();
        res.json({ ok: true });
    });
    app.get('/api/insights/viewer/:who', (req, res) => {
        const range = STAT_RANGES.has(req.query.range) ? req.query.range : null;
        // Let go after a while with the page still open: loaded again.
        if (range === 'all' && allTimeLoading(res)) return;
        readLog(res, () => (range === 'all' ? insights.getViewerAllTime(req.params.who) : insights.getViewer(req.params.who)), { range });
    });
    app.get('/api/recaps', (req, res) => readLog(res, () => insights.listRecaps()));
    // A month or year still running has no recap yet, for anyone. Said
    // apart from "nothing recorded", so the page can say when it opens.
    const unlessLocked = (req, res, next) => {
        if (!insights.recapLocked(req.params.period)) return next();
        res.status(423).json({ error: 'Not over yet.', locked: true, unlocksAt: insights.periodBounds(req.params.period).to });
    };
    app.get('/api/recaps/:period', unlessLocked, (req, res) => readLog(res, () => insights.getRecap(req.params.period), { period: req.params.period }));

    // A finished recap the streamer has not opened yet, for the banner on
    // every dashboard page. Opening any recap, dismissing the banner, or "yes"
    // in chat stops every reminder - see services/recapNotices.js.
    app.get('/api/recap-notices', (req, res) => {
        try {
            res.json({ ready: require('../services/recapNotices').forDashboard() });
        } catch (err) {
            res.json({ ready: [], error: err.message });
        }
    });
    app.post('/api/recap-notices/seen', (req, res) => {
        // Every one waiting, not only the one opened: a month and a year that
        // finish together were announced together.
        require('../services/recapNotices').markSeen(null, req.body?.how === 'opened' ? 'opened' : 'dashboard');
        res.json({ ok: true });
    });
    app.get('/api/recaps/:period/viewer/:who', unlessLocked, (req, res) =>
        readLog(res, () => insights.getViewerRecap(req.params.period, req.params.who), { period: req.params.period }));

    // Covers and labels for the albums the pages show. Spotify's links expire,
    // so they are looked up when wanted rather than kept in the log.
    app.get('/api/albums', async (req, res) => {
        const ids = String(req.query.ids || '').split(',').filter(Boolean).slice(0, 100);
        try {
            const { getAlbums } = require('../spotify');
            res.json({ albums: await getAlbums(ids) });
        } catch (err) {
            // A page without covers still works; it just shows its own art.
            res.json({ albums: {}, error: err.message });
        }
    });

    // The perk effects the widget plays, for the editor's and the admin
    // page's previews. One file, so a preview is the real thing.
    app.get('/effects.js', (req, res) => {
        res.sendFile(path.join(__dirname, '..', 'widget', 'public', 'effects.js'));
    });
    // The number in a {queue} label, for the same reason.
    app.get('/count.js', (req, res) => {
        res.sendFile(path.join(__dirname, '..', 'widget', 'public', 'count.js'));
    });
    // And the waveform that moves.
    app.get('/wave.js', (req, res) => {
        res.sendFile(path.join(__dirname, '..', 'widget', 'public', 'wave.js'));
    });
    // The Glow effects' textures, which effects.js loads from beside itself.
    app.use('/fx-textures', express.static(path.join(__dirname, '..', 'widget', 'public', 'fx-textures')));

    app.use(express.static(path.join(__dirname, 'public')));
    // The README's screenshots double as the setup page's walkthrough images.
    app.use('/assets', express.static(path.join(__dirname, '..', 'assets')));

    return app;
}

function startSetupServer({ port = Number(process.env.SETUP_PORT) || DEFAULT_PORT } = {}) {
    const app = createApp();

    return new Promise((resolve, reject) => {
        const server = app.listen(port, HOST, () => {
            resolve({
                server,
                url: `http://${HOST}:${port}`,
                close: () => new Promise(done => server.close(done))
            });
        });

        server.on('error', reject);
    });
}

/**
 * Resolves once Twitch, Spotify and the reward are all configured.
 *
 * Polls rather than relying only on the completion signal: status is derived
 * from files that are written with a debounce, so a step can finish moments
 * before its state is readable on disk. Polling also covers setup being
 * completed by a different process.
 */
function waitForSetup({ intervalMs = 1000 } = {}) {
    if (setupIsComplete()) return Promise.resolve();

    return new Promise(resolve => {
        const timer = setInterval(() => {
            if (!setupIsComplete()) return;
            clearInterval(timer);
            resolve();
        }, intervalMs);

        onSetupComplete = () => {
            clearInterval(timer);
            resolve();
        };
    });
}

module.exports = {
    createApp,
    repairSetupState,
    setHealthIssues,
    startSetupServer,
    buildStatus,
    setupIsComplete,
    waitForSetup,
    DEFAULT_PORT
};

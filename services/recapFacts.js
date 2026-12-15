/**
 * What one song is, worked out from the fields the request log keeps.
 *
 * Every recap slide, persona and stat that talks about the music asks these.
 * They live in one place so a closer is a closer everywhere, and so each rule
 * has one test. All of them take the log's track summary (services/history.js)
 * and answer null when the log does not hold what they need - a request made
 * before a field was recorded is "unknown", never "no".
 */

const DAY_MS = 24 * 60 * 60 * 1000;

// Below this a record is a single or an EP, and "track 1" or "the last track"
// says nothing about how somebody listens.
const REAL_ALBUM_TRACKS = 4;

/** Release year, from Spotify's "2002", "2002-08" or "2002-08-26". */
function releaseYear(track) {
    const year = Number(String(track?.releaseDate || '').slice(0, 4));
    return Number.isInteger(year) && year > 1900 ? year : null;
}

/** The release date, but only when Spotify gave the day. */
function releaseDay(track) {
    const text = String(track?.releaseDate || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
    const at = Date.parse(`${text}T00:00:00Z`);
    return Number.isFinite(at) ? at : null;
}

/** Whole years between the release and `at` (a request's time). */
function ageAt(track, at) {
    const year = releaseYear(track);
    const when = new Date(at);
    if (year === null || Number.isNaN(when.getTime())) return null;
    return Math.max(0, when.getUTCFullYear() - year);
}

/** Days from release to `at`, when the release day is known. */
function daysAfterRelease(track, at) {
    const day = releaseDay(track);
    const when = Date.parse(at);
    if (day === null || !Number.isFinite(when)) return null;
    return Math.max(0, Math.floor((when - day) / DAY_MS));
}

// Prefixes handed out on top of a country's own, mostly to US distributors
// once its own ran short. Read as a country they are wrong: QZ is not a
// country, and TC would put every TuneCore upload in the Turks and Caicos.
const EXTRA_CODES = { QM: 'US', QT: 'US', QZ: 'US', TC: 'US' };

/**
 * The country the recording was registered in: the first two letters of its
 * ISRC. Not where the artist is from - a US label can register a Swedish band.
 */
function country(track) {
    const code = String(track?.isrc || '').slice(0, 2).toUpperCase();
    if (!/^[A-Z]{2}$/.test(code)) return null;
    return EXTRA_CODES[code] || code;
}

function onRealAlbum(track) {
    return Number.isInteger(track?.trackNumber) && Number.isInteger(track?.albumTracks) &&
        track.albumTracks >= REAL_ALBUM_TRACKS && track.albumType !== 'single';
}

function isOpener(track) {
    if (!onRealAlbum(track)) return null;
    return track.trackNumber === 1;
}

function isCloser(track) {
    if (!onRealAlbum(track)) return null;
    return track.trackNumber === track.albumTracks;
}

/** Past the halfway mark of a real album, and not its last track. */
function isDeepCut(track) {
    if (!onRealAlbum(track)) return null;
    return track.trackNumber > track.albumTracks / 2 && track.trackNumber !== track.albumTracks;
}

function isSingle(track) {
    if (!track?.albumType) return null;
    return track.albumType === 'single';
}

function decade(track) {
    const year = releaseYear(track);
    return year === null ? null : Math.floor(year / 10) * 10;
}

// Regional indicator letters: "SE" becomes the Swedish flag. Shown next to the
// code, never instead of it, because Windows draws them as two letters.
function flag(code) {
    if (!/^[A-Z]{2}$/.test(code || '')) return '';
    return String.fromCodePoint(...[...code].map(letter => 0x1F1E6 + letter.charCodeAt(0) - 65));
}

let regionNames = null;
try {
    regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
} catch {
    // A Node built without its country names: the code is still true.
}

/** "SE" as "Sweden", for anything a person reads. */
function countryName(code) {
    try {
        return (regionNames && regionNames.of(code)) || code;
    } catch {
        return code;
    }
}

module.exports = {
    countryName,
    releaseYear,
    releaseDay,
    ageAt,
    daysAfterRelease,
    country,
    isOpener,
    isCloser,
    isDeepCut,
    isSingle,
    decade,
    flag,
    REAL_ALBUM_TRACKS
};

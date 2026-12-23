/*
 * Shared by the stats page and the recaps: album covers, and the art drawn
 * when there is no cover to show.
 *
 * Covers come from Spotify through /api/albums when they are wanted. Without
 * Spotify connected, or for an album it no longer has, every place a cover
 * goes gets a record drawn from the album's id instead, the same one every
 * time, so the page never has a hole in it.
 */
(function () {
    const known = new Map();

    function hash(text) {
        let h = 2166136261;
        for (const char of String(text || '')) {
            h ^= char.codePointAt(0);
            h = Math.imul(h, 16777619);
        }
        return h >>> 0;
    }

    /** A hue that belongs to this id, for art and accents. */
    function hueOf(id) {
        return hash(id) % 360;
    }

    /** A record seen from above, colored by the id: the stand-in cover. */
    // A made-up sleeve for an album with no cover to hand: two colors from its
    // id, a sun and some lines, so a row of them still reads as albums.
    function drawnCover(id) {
        const hue = hueOf(id);
        const second = (hue + 40 + (hash(id + 'b') % 80)) % 360;
        const x = 25 + (hash(id + 'x') % 50);
        const y = 25 + (hash(id + 'y') % 50);
        const r = 14 + (hash(id + 'r') % 18);
        let lines = '';
        const count = 3 + (hash(id + 'l') % 5);
        for (let i = 0; i < count; i += 1) {
            const ly = 62 + i * (34 / count);
            lines += `<rect x="0" y="${ly.toFixed(1)}" width="100" height="${(1.2 + i * .5).toFixed(1)}" fill="hsl(${second} 70% 70% / .55)"/>`;
        }
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">` +
            `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue} 55% 30%)"/><stop offset="1" stop-color="hsl(${hue} 45% 12%)"/></linearGradient></defs>` +
            `<rect width="100" height="100" fill="url(#g)"/>` +
            `<circle cx="${x}" cy="${y}" r="${r}" fill="hsl(${second} 75% 64%)"/>${lines}</svg>`;
        return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    }

    /**
     * Covers for these album ids, as { id: album }. Asked for once per id per
     * page; whatever Spotify cannot give comes back missing, not as an error.
     */
    // Set on a recap link: the covers came with the recap, and there is no
    // dashboard to ask for more.
    let given = false;

    /** Covers handed over with a recap link. Only Spotify's own image server. */
    function useAlbums(albums) {
        given = true;
        const safe = url => (typeof url === 'string' && url.startsWith('https://i.scdn.co/') ? url : null);
        for (const [id, album] of Object.entries(albums || {})) {
            if (!album) continue;
            known.set(id, { ...album, cover: safe(album.cover), thumb: safe(album.thumb) || safe(album.cover) });
        }
    }

    async function loadAlbums(ids) {
        const wanted = given ? [] : [...new Set(ids.filter(Boolean))].filter(id => !known.has(id));
        for (let start = 0; start < wanted.length; start += 100) {
            const batch = wanted.slice(start, start + 100);
            batch.forEach(id => known.set(id, null));
            try {
                const response = await fetch('/api/albums?ids=' + batch.join(','));
                const { albums } = await response.json();
                for (const [id, album] of Object.entries(albums || {})) known.set(id, album);
            } catch {
                // No covers: the drawn ones stand in.
            }
        }
        const out = {};
        for (const id of ids) if (known.get(id)) out[id] = known.get(id);
        return out;
    }

    function coverUrl(id, small) {
        const album = known.get(id);
        return (album && (small ? album.thumb : album.cover)) || drawnCover(id || 'none');
    }

    /** An <img> for an album, real cover or drawn. */
    function coverImg(id, { small = false, alt = '', className = 'cover' } = {}) {
        return `<img class="${className}" data-album="${String(id || '').replace(/[^A-Za-z0-9]/g, '')}"${small ? ' data-small' : ''} src="${coverUrl(id, small)}" alt="${String(alt).replace(/"/g, '&quot;')}" loading="lazy" decoding="async">`;
    }

    /**
     * The color a cover is known by: the hue of its most colorful pixels, so a
     * cover with a wide black border still gives its real color. Null when
     * there's no cover, or it is too gray to have one.
     */
    async function coverHue(albumId) {
        if (!albumId) return null;
        const albums = await loadAlbums([albumId]);
        const url = albums[albumId]?.thumb;
        if (!url) return null;
        try {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.src = url;
            await img.decode();
            const c = document.createElement('canvas'); c.width = c.height = 24;
            const g = c.getContext('2d'); g.drawImage(img, 0, 0, 24, 24);
            const px = g.getImageData(0, 0, 24, 24).data;
            let best = null;
            for (let i = 0; i < px.length; i += 4) {
                const [r, gr, b] = [px[i] / 255, px[i + 1] / 255, px[i + 2] / 255];
                const max = Math.max(r, gr, b), min = Math.min(r, gr, b), chroma = max - min;
                if (!best || chroma > best.chroma) {
                    let h = 0;
                    if (chroma) h = max === r ? ((gr - b) / chroma) % 6 : max === gr ? (b - r) / chroma + 2 : (r - gr) / chroma + 4;
                    best = { chroma, hue: Math.round(h * 60 + 360) % 360 };
                }
            }
            return best && best.chroma > 0.12 ? best.hue : null;
        } catch {
            // The cover would not give up its pixels.
            return null;
        }
    }

    /** Put the real covers in, once they have come back, wherever a drawn one stands in. */
    // A cover Spotify's image server won't hand over shows the drawn record
    // instead of a broken image.
    document.addEventListener('error', event => {
        const img = event.target;
        if (!(img instanceof HTMLImageElement) || !('album' in img.dataset) || img.dataset.drawn) return;
        img.dataset.drawn = '1';
        img.src = drawnCover(img.dataset.album || 'none');
    }, true);

    async function fillCovers(root = document) {
        const imgs = [...root.querySelectorAll('img[data-album]')];
        await loadAlbums(imgs.map(img => img.dataset.album));
        for (const img of imgs) {
            const album = known.get(img.dataset.album);
            const url = album && ('small' in img.dataset ? album.thumb : album.cover);
            if (url && img.src !== url) img.src = url;
        }
    }

    const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

    const plural = (count, one, many = one + 's') => `${Number(count).toLocaleString('en-US')} ${count === 1 ? one : many}`;

    const REJECTIONS = {
        cooldown: ['Asked again too soon', 'Cooldown'],
        queueClosed: ['The queue was closed', null],
        recentlyRequested: ['That song played a moment ago', 'Repeat block'],
        recent: ['That song played a moment ago', 'Repeat block'],
        tooLong: ['Longer than the song limit', 'Longest song allowed'],
        explicit: ['Explicit songs are off', 'Explicit songs'],
        blockedArtist: ['That artist is blocked', 'Blocked artists'],
        blockedSong: ['That song is blocked', 'Blocked songs'],
        blockedUser: ['They are blocked from requesting', 'Blocked viewers'],
        alreadyQueued: ['That song was already in the queue', 'Let the same song in twice'],
        userLimit: ['Already had the most songs allowed in the queue', 'Queued songs per viewer'],
        invalidUrl: ['Not a Spotify song link', null],
        notFound: ['Spotify had no such song', null],
        addFailed: ['Spotify refused it', null],
        syncFailed: ['Spotify could not be reached', null],
        spotifyBusy: ['Spotify was too busy to answer', null],
        notSub: ['Not a sub, while subs only was on', 'Subs only'],
        subOnly: ['Not a sub, while subs only was on', 'Subs only'],
        subOnlyUnconfirmed: ['Could not confirm they were a sub', 'Subs only'],
        requestPending: ['Already had a request going in', null]
    };

    function rejection(outcome) {
        const [label, setting] = REJECTIONS[outcome] || [outcome.replace(/([A-Z])/g, ' $1').toLowerCase(), null];
        return { label, setting };
    }

    window.RecapArt = { hash, hueOf, drawnCover, loadAlbums, useAlbums, fillCovers, coverUrl, coverImg, escapeHtml, plural, rejection, coverHue };
})();

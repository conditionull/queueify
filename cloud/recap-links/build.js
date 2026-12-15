// Copies the recap page from the dashboard, so the phone link shows exactly
// what the streamer sees. Run before `wrangler dev` or `wrangler deploy`.
const fs = require('fs');
const path = require('path');

const from = path.join(__dirname, '..', '..', 'setup', 'public');
const to = path.join(__dirname, 'public', 'r');
fs.rmSync(path.join(__dirname, 'public'), { recursive: true, force: true });
fs.mkdirSync(to, { recursive: true });
fs.copyFileSync(path.join(from, 'recap.html'), path.join(to, 'index.html'));
fs.copyFileSync(path.join(from, 'recap-art.js'), path.join(to, 'recap-art.js'));
fs.writeFileSync(path.join(__dirname, 'public', 'robots.txt'), 'User-agent: *\nDisallow: /\n');

// Anyone with a Twitch account can upload recaps for their own channel, so the
// page shows text someone else wrote. It escapes it, and this is the second
// line: the browser runs no script but the page's own (its inline script by
// hash), and loads only from the places the page uses.
const crypto = require('crypto');
const html = fs.readFileSync(path.join(to, 'index.html'), 'utf8');
const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map(match => `'sha256-${crypto.createHash('sha256').update(match[1]).digest('base64')}'`);
const policy = [
    "default-src 'none'",
    `script-src 'self' ${inline.join(' ')}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https://i.scdn.co",
    "connect-src 'self' https://i.scdn.co https://fonts.googleapis.com https://fonts.gstatic.com",
    // Workers fall back to script-src, not default-src, so say it outright.
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'"
].join('; ');
fs.writeFileSync(path.join(__dirname, 'public', '_headers'), `/r/*
  Content-Security-Policy: ${policy}
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Cross-Origin-Opener-Policy: same-origin
  Strict-Transport-Security: max-age=31536000
`);
console.log('Copied the recap page into public/r');

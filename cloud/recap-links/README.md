# Recap links

Hosts each viewer's yearly recap at its own link for 14 days, so they can open
it on their phone. Viewers get their link by typing `!recap` in chat.

Runs on Cloudflare's free plan. The Queueify maintainer sets it up once.
Streamers do nothing: every copy of Queueify uploads to this one service.

## What it keeps

- Each viewer's finished recap for last year, and the album covers it shows
- Nothing else: no request log, no tokens. The streamer's Twitch login is only
  used to ask Twitch which channel is uploading
- Everything is deleted by Cloudflare after 14 days, or straight away when the
  streamer turns the links off

## Limits on each channel

So no one channel can use up the free plan for everyone:

- Only last year can go up
- One 14-day window per channel per year, starting at its first upload. Taking the links down and
  putting them back keeps the same end date
- One upload an hour. A Durable Object per channel (`src/channel.mjs`) decides one request at a
  time, so uploads sent all at once can't get around it, and each part is written once
- At most 10 parts of 2 MB, about 1,500 viewers, for affiliates and partners (Twitch's `broadcaster_type`).
  Other channels get 2 parts, about 300 viewers. A bigger channel keeps its recaps on its Stats page only
- One viewer's recap can be at most 64 KB. A real one is about 15 KB
- Only from Queueify's own Twitch app (`ALLOWED_CLIENT_IDS` adds more)
- Every channel together stays under 900 MB, counted by one Durable Object (`Storage`). Channels that
  aren't affiliates share 300 MB of that, so throwaway accounts can't lock real channels out
- `BLOCKED_CHANNELS` (Twitch user ids, comma-separated) turns a channel away: it can't upload, and its
  links stop opening

## Who can open what

- Each viewer's link is `/r/#<id>/<login>/<signature>`. The signature is HMAC(key, `queueify-recap-v1:<id>:<login>`);
  the key stays on the service and the streamer's Queueify. Changing the name in a link opens nothing
- The page sends the link in a header, so it stays out of request logs
- Taking the links down and putting them back gives a new id and key, so a leaked link stays dead.
  A takedown can take up to a minute to reach every Cloudflare location
- Uploads are scanned for `< > `` ` `` \`; each recap is parsed, checked, and written out fresh when it's opened.
  The page also has a strict Content-Security-Policy (`build.js` writes it)

## Free plan limits

- 1,000 writes a day. A channel's upload takes two. A channel with more than about 150 viewers
  goes up in parts and takes two more than its number of parts
- 100,000 recap views a day
- Going over gives errors until midnight UTC, never a bill. Viewers see that the
  daily limit was reached and when it resets. Queueify retries the upload then

## One-time setup

1. Make a free account: https://dash.cloudflare.com/sign-up
2. In this folder:
   ```
   npm install
   npx wrangler login
   npx wrangler kv namespace create RECAPS
   ```
3. Paste the `id` it prints into `wrangler.jsonc`, in place of `REPLACE_WITH_YOUR_KV_ID`
4. `npm run deploy`. It prints the address, like `https://queueify-recaps.<you>.workers.dev`
5. Put that address in `SERVICE_URL` in `services/recapLinks.js`, then commit. It's set now:
   https://queueify-recaps.queueify-recap-links.workers.dev

To update it after changing the recap page: `npm run deploy` again.

## Trying it locally

1. Put `DEV_FAKE_TWITCH=1` in a file named `.dev.vars` in this folder. It lets
   any token starting with `dev:` upload, and lets a year that isn't over upload
2. `npm run dev`. It runs at http://127.0.0.1:8787
3. Start Queueify with `QUEUEIFY_RECAP_LINKS_URL=http://127.0.0.1:8787`

Never deploy with `DEV_FAKE_TWITCH` set.

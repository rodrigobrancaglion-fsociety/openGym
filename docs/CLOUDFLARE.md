# Short link for the Strava workout description (Cloudflare Worker + KV)

Optional. When enabled, the description of every strength workout sent to Strava ends with a short link to the workout in openGym:

```
Check the full workout on openGym:
https://gym.<your-domain>/wk/<code>
```

Without it, nothing changes: the description is sent as before, without that line. If the Worker is down, openGym still works and the workout is still sent to Strava.

You need: a Cloudflare account with your domain on it, and openGym running on your server with HTTPS under the same domain.

## 1. Create the KV namespace (where the links are stored)

1. In the Cloudflare dashboard, open **Storage & databases → Workers KV**.
2. Click **Create instance** and name it `opengym-links`.
3. Note the namespace **ID** (shown in the list or in Settings). You will use it in step 3.

## 2. Create the Worker

1. Open **Workers & Pages → Create application → Start with Hello World!**.
2. Name it `opengym-wk` and click **Deploy**. The example code is replaced in step 4.

## 3. Put the Worker code in the repository and connect it to the KV

The Worker code lives in the `cloudflare/worker/shortlink/` folder of the openGym repository. It has two files:

- `cloudflare/worker/shortlink/worker.js`: the code.
- `cloudflare/worker/shortlink/wrangler.toml`: the configuration (name, entry file and the KV binding).

Edit `cloudflare/worker/shortlink/wrangler.toml` and replace `REPLACE_WITH_KV_ID` with the ID from step 1.

In a terminal, inside the `cloudflare/worker/shortlink/` folder:

```
npx wrangler login
npx wrangler secret put OPENGYM_KEY
npx wrangler deploy
```

- `OPENGYM_KEY` is a secret you choose. Generate one with `openssl rand -hex 32`. Keep it: the openGym server needs the same value (step 5).
- `wrangler deploy` publishes `worker/worker.js` to the `opengym-wk` Worker.

## 4. Create the route of the Worker on your domain

1. Open the `opengym-wk` Worker → **Settings → Domains & Routes → Add → Route**.
2. Route: `gym.<your-domain>/wk/*` (the slash and the asterisk at the end are required).
3. Zone: your domain.
4. Failure mode: **Fail open (proceed)**.
5. Save.

The route only covers `/wk/*`. The rest of your site keeps going to the server as before.

## 5. Give the openGym server the key

In the server's `.env`, add the same key you used for `OPENGYM_KEY`:

```
CLOUDFLARE_SHORTLINK_KEY=<the same key>
```

Then restart the API container: `docker compose up -d api`.

## 6. Test

Create a test link (replace `<key>`):

```
curl -i -X POST https://gym.<your-domain>/wk/ \
  -H "X-Opengym-Key: <key>" -H "Content-Type: application/json" \
  -d '{"payload":"1.d.test"}'
```

Expected: `HTTP/2 201` and `{"url":"https://gym.<your-domain>/wk/<code>"}`.

Open the link: `curl -i https://gym.<your-domain>/wk/<code>` should answer `302` with `location: https://opengym.ch/r#...`.

Real test: finish a strength workout in the web app and check the last line of the Strava description.

## If it does not work

- **POST answers 302 to `/`**: the trailing slash is missing. Use `/wk/`, with the slash.
- **POST answers 403**: the key in the request is not the same as the Worker's `OPENGYM_KEY`.
- **The link exists in Cloudflare but the description has no link line**: check `CLOUDFLARE_SHORTLINK_KEY` in `.env` and that the API container was restarted.
- **No link in the description and nothing in the KV**: check the API log: `docker compose logs api --tail 100 | grep -i shortlink`.

## Limits

- No expiry: links stay in the KV forever.
- The payload is at most 2000 characters. A workout bigger than that is sent without a link.
- Delete the test keys in the KV (payloads `1.d.test`). Keep only the real links.

---

## SHORTCUT — Implementation Summary

This section describes the Cloudflare Shortcut integration for sharing openGym workouts to Strava.

**What it does:**
- When a user finishes a workout, the server builds a routine bundle containing its exercises and sets. If `CLOUDFLARE_SHORTLINK_KEY` is configured and the Worker responds, it adds the resulting short link to the Strava description.
- This bundle is encoded and sent to the Cloudflare Worker to generate a short link (`https://gym.<domain>/wk/<code>`).
- The short link is appended to the Strava activity description as: `Check the full workout on openGym: https://gym.<domain>/wk/<code>`.

**Files involved:**
- `api/integrations/share/routine-bundle.js` — builds the routine bundle (includes `from` field with user's name when "Your name" toggle is enabled)
- `api/integrations/share/cloudflare-shortlinks.js` — encodes payload and calls Cloudflare Worker
- `cloudflare/worker/shortlink/worker.js` — Cloudflare Worker for short links (stores payload in KV, redirects to `https://opengym.ch/r#<payload>`)
- `api/integrations/providers/strava.js` — generates an optional share link and appends it to the Strava description
- `api/integrations/providers/strava-workout-structured.js` — uses `descriptionWithLink()` to append the short link to the description

**Key behavior:**
- The user's name (`from` field) is included in the **routine bundle** (not in the Strava description).
- When someone opens the short link, the openGym app reads the `from` field and displays it on the workout view (e.g., "From Rodrigo Brancaglion" at the top).
- The Strava description only contains the workout details + the short link — **no user name in the Strava description**.

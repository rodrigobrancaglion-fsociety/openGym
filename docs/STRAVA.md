# Strava in openGym

This file describes the versions of the Strava integration. Each version is a way of sending the workout. You choose the version with your server's `.env`, and you can go back to a previous one at any time.

| Version | What it sends | How to enable |
|---|---|---|
| **V1** (original openGym) | A manual activity with the description as text. No structured sets, so no muscle map and no exercise list. | Default. `STRAVA_FEATURE_VERSION` unset or `1`. |
| **V2** (this version) | Strength workouts as structured JSON, with sets, exercises and the muscle map. The description ends with the workout's short link, when configured. | `STRAVA_FEATURE_VERSION=2` in `.env` |
| **V3** (future) | V2 + the workout photo (the image the app generates), attached to the activity created by V2. | `STRAVA_FEATURE_VERSION=3` in `.env` (blocked by Strava 401 on photo upload). |

Cardio is sent the same way in every version.

## Common setup (all versions)

In the server's `.env`:

```
INTEGRATIONS=webhook,strava
STRAVA_CLIENT_ID=<your Strava application id>
STRAVA_CLIENT_SECRET=<your application secret>
```

- Create the application at https://www.strava.com/settings/api. **Authorization Callback Domain** is your server's domain, without `https://`.
- Connect in **Settings → Integrations → Strava → Connect** and tick both permissions: reading and uploading activities. Reading is required for the photo (V3).
- The access tokens are stored in your profile, encrypted with the server key (`data/secret`). They are **not** in `.env`.

## V1 — original

- Sends `POST /api/v3/activities` (a manual activity): name, type, start, duration and the description as text.
- The description lists exercises, sets and weights as text. Strava does not receive the structured sets, so it does not draw the muscle map or the exercise section.
- Still used for cardio, and for anyone who does not enable V2.

## V2 — structured upload (this version)

### What changes from V1

- Strength workouts go through `POST /api/v3/uploads` (multipart), with a JSON body: `data_type=json`, `sport_type=WeightTraining`.
- The `file` field is a JSON document with:
  - `version`, `start_time` (UTC), `utc_offset`, `elapsed_time` and `creator`;
  - `sets`: one entry per set, with `exercise_type` (a Strava enum), `repetitions`, `weight` (kg), or `duration` (cardio).
- `external_id` is `opengym_<workout id>`: sending the same workout twice does not create a duplicate.
- The upload is asynchronous. openGym polls `GET /api/v3/uploads/{id}` until it gets the `activity_id`.
- If Strava answers that the workout already exists (`duplicate of activity`), it counts as success.

### Exercise mapping

Each openGym exercise becomes a Strava `exercise_type` by its name (`api/integrations/providers/strava_v2.js`, table `TYPES`). An exercise with no match falls back to a generic type based on the catalogue's target muscle. This is what lets Strava recognise the muscle map.

### Description

```
Logged with openGym

6 Exercises, 19 Sets, 1035 kg lifted

<exercise>
Set 1: 12.5 kg x 8
...

Check the full workout on openGym:
https://<your domain>/wk/<code>
```

- The link line appears only when `CLOUDFLARE_SHORTLINK_KEY` is set (see `docs/CLOUDFLARE_SHORTLINK.md`).
- If the description goes over 3500 characters, the body is cut. The link is never cut.
- The link's routine is built on the server from the workout (`api/integrations/share/routine-bundle.js`). Pyramids, time- or distance-based modes and custom exercises are reduced to their basic form.

### V2/V3 variables

- `STRAVA_FEATURE_VERSION=2`: enables V2 (structured strength upload with sets, muscle map).
- `STRAVA_FEATURE_VERSION=3`: enables V3 (V2 + photo upload) — currently blocked by Strava 401.
- Unset or `1`: V1 (legacy plain-text description).
- `STRAVA_UTC_OFFSET_SEC=3600`: the server's offset from UTC, in seconds (V2/V3). Strava uses it to show the right start time. 3600 is winter time in Italy; in summer use 7200.

### How to turn it off

Remove `STRAVA_FEATURE_VERSION` (or set to `1`) from `.env` and restart the API container (`docker compose up -d api`). Following workouts go back to V1. Workouts already sent do not change.

## V3 — workout photo (future)

Goal: send the image the app generates (the same as the Share button, square, dark theme) and attach it to the activity created by V2.

Current state - Beta:

- The module `api/integrations/providers/strava_v3.js` is ready and tested (`api/test/strava-v3.test.js`). It calls `POST /api/v3/activities/{id}/upload_media`, then `PUT`s the image to the signed URL it returns.
- **Blocked:** Strava answers 401 (`Authorization Error`) to `upload_media`, even with the right token and both permissions. There is no verification option on the Strava API page. The way forward is to ask the developer support (developers@strava.com) whether the app may use the photo endpoint.
- We do not test with another application's flow or tokens. That is not an authorised flow.

When it is released, the next step is to call the module at the end of the V2 upload, behind its own switch (`STRAVA_V3=1`).

## Short link for the workout

Optional, in any description version. See `docs/CLOUDFLARE_SHORTLINK.md` to set up the Cloudflare Worker and KV.

## Variables summary

| Variable | Required | What it does |
|---|---|---|
| `INTEGRATIONS` | yes | Include `strava` so the card appears. |
| `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET` | yes | Your Strava application credentials. |
| `STRAVA_FEATURE_VERSION` | no | `2` = V2 (sets, muscle map), `3` = V3 (V2 + photo), unset/1 = V1. |
| `STRAVA_UTC_OFFSET_SEC` | no | Server offset from UTC, in seconds (V2/V3). |
| `CLOUDFLARE_SHORTLINK_KEY` | no | Enables the short link in the description. |

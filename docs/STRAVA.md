# Strava in openGym

The integration chooses the upload format from the workout automatically:

- Cardio workouts use Strava's standard activity upload.
- Strength workouts use Strava's structured JSON upload when strength uploads are enabled in the
  Strava integration. Strava receives the individual sets and can show its exercise and muscle views.
- If `CLOUDFLARE_SHORTLINK_KEY` is configured and the Cloudflare Worker responds, the workout
  description includes a short link. If the key is missing or the Worker fails, the activity is
  still uploaded without a link.
- When a workout event includes its share image and the structured strength upload succeeds,
  openGym attempts to attach that image to the new Strava activity.

## Configuration

In the server's `.env`:

```env
INTEGRATIONS=webhook,strava
STRAVA_CLIENT_ID=<your Strava application id>
STRAVA_CLIENT_SECRET=<your application secret>
```

- Create the application at https://www.strava.com/settings/api. **Authorization Callback Domain** is your server's domain, without `https://`.
- Connect in **Settings → Integrations → Strava → Connect** and approve read and upload access.
- The access tokens are stored in your profile, encrypted with the server key (`data/secret`). They are **not** in `.env`.

## Cardio and standard activity uploads

- Sends `POST /api/v3/activities` (a manual activity): name, type, start, duration and the description as text.
- Used for cardio workouts. Structured strength workouts use the upload flow below.

## Structured strength upload

- Strength workouts go through `POST /api/v3/uploads` (multipart), with a JSON body: `data_type=json`, `sport_type=WeightTraining`.
- The `file` field is a JSON document with:
  - `version`, `start_time` (UTC), `utc_offset`, `elapsed_time` and `creator`;
  - `sets`: one entry per set, with `exercise_type` (a Strava enum), `repetitions`, `weight` (kg), or `duration` (cardio).
- `external_id` is `opengym_<workout id>`: sending the same workout twice does not create a duplicate.
- The upload is asynchronous. openGym polls `GET /api/v3/uploads/{id}` until it gets the `activity_id`.
- If Strava answers that the workout already exists (`duplicate of activity`), it counts as success.

### Exercise types

Each exercise in the OpenGym catalogue is associated by its stable exercise ID with a Strava
`exercise_type` in `api/integrations/data/opengym-strava-exercise-map.json`. The mapping is local and
explicit; the app does not infer a type from the exercise name or call Strava to look one up. The
allowed values come from the separate local snapshot `strava-supported-exercise-types.json`.

When a new exercise is added to the OpenGym catalogue, add its ID and a supported Strava type to the
mapping JSON. Run `node scripts/strava/validate-exercise-map.mjs` to check that every catalogue ID is
mapped and every chosen type is supported. Exercises without a known catalogue ID use
`TOTAL_BODY_GENERIC`.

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

- The link line appears only when `CLOUDFLARE_SHORTLINK_KEY` is set (see `docs/CLOUDFLARE.md`).
- If the description goes over 3500 characters, the body is cut. The link is never cut.
- The shared workout link includes the exercise list and set details. Pyramids, time- or distance-based modes and custom exercises are simplified in the shared view.

`STRAVA_UTC_OFFSET_SEC` optionally sets the server's offset from UTC. Strava uses it to show the
right start time. For Italy, use 3600 in winter and 7200 in summer.

## Photo attachment

When the workout event contains the app-generated share image, openGym uploads it after the
structured workout upload returns an activity ID. It calls Strava's
`POST /api/v3/activities/{id}/upload_media` endpoint, then sends the image bytes to the signed URL
returned by Strava. Photo upload does not depend on a version flag.

Activity creation uses the regular OpenGym Strava connection. The photo extension uses separate
credentials configured locally, outside the standard integration settings. A photo failure does not
undo a successful workout upload; the delivery result and integration log report the photo status
separately, without recording tokens.

## Short link for the workout

Optional on any workout description. See `docs/CLOUDFLARE.md` to set up the Cloudflare Worker and KV.

## Variables summary

| Variable | Required | What it does |
|---|---|---|
| `INTEGRATIONS` | yes | Include `strava` so the card appears. |
| `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET` | yes | Your regular Strava application credentials. |
| `STRAVA_UTC_OFFSET_SEC` | no | Server offset from UTC, in seconds. |
| `CLOUDFLARE_SHORTLINK_KEY` | no | Enables the short link in the description. |

/*
 * Strava v3 — envio de foto para uma atividade já criada pela v2.
 *
 *   POST https://www.strava.com/api/v3/activities/:id/upload_media   JSON: media_metadata[{taken_at, media_type: 1}]
 *   PUT  <uri pré-assinada da resposta>                              corpo: bytes da imagem, header da resposta
 *
 * A imagem é gerada pelo app (ShareWorkout.jsx) e recebida pelo servidor. Este módulo só envia.
 * Só roda com STRAVA_V3=1 (ver strava.js). `fetchFn` é injetável para os testes.
 */

export const MEDIA_UPLOAD_URL = id => `https://www.strava.com/api/v3/activities/${id}/upload_media`;
const MEDIA_TYPE_PHOTO = 1;
const TIMEOUT_MS = 30_000;

/**
 * Token and authorization used here (where to change them to test):
 *   1. The access token is passed in by the caller. In strava.js it comes from the connection
 *      saved for the profile (data/integrations/u-<uid>.json, sealed with data/secret).
 *   2. The token only gets the photo permission if the app asked for activity:read and
 *      activity:write (SCOPE in strava.js), and the user ticked both boxes at Connect.
 *   3. Client id and secret come from STRAVA_CLIENT_ID / STRAVA_CLIENT_SECRET in .env.
 * To test whether the 401 comes from our token or our app, create a second Strava app under
 * your own account, put its id and secret in .env, Connect again and call uploadPhoto with
 * that token. Do not use another app's credentials or tokens: that is not an authorized flow.
 */
/** Envia uma foto a uma atividade. Retorna { ok, status, retry, code, msg }. */
export async function uploadPhoto({ token, activityId, bytes, contentType = 'image/jpeg',
                                    takenAt = new Date(), fetchFn = globalThis.fetch }) {
  if (!token) return { ok: false, retry: false, code: 'reconnect', msg: 'Reconnect Strava: no sign-in to upload with.' };
  if (!bytes || !bytes.length) throw new Error('strava_v3: empty photo');

  let meta;
  try {
    meta = await fetchFn(MEDIA_UPLOAD_URL(activityId), {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ media_metadata: [{ taken_at: takenAt.toISOString(), media_type: MEDIA_TYPE_PHOTO }] }),
      timeout: TIMEOUT_MS,
    });
  } catch { return { ok: false, retry: true, code: 'network', msg: 'Could not reach Strava.' }; }
  if (meta.status === 429) return { ok: false, retry: true, status: 429, code: 'rate', msg: 'Strava says slow down.' };
  if (meta.status >= 500) return { ok: false, retry: true, status: meta.status, code: 'http', msg: `Strava answered ${meta.status}.` };
  if (meta.status === 401 || meta.status === 403) return { ok: false, retry: false, status: meta.status, code: 'reconnect', msg: 'Strava refused the photo upload for this token.' };
  if (meta.status >= 300) return { ok: false, retry: false, status: meta.status, code: 'http', msg: `Strava refused the photo (${meta.status}).` };

  const m = ((await meta.json()).media_metadata || [])[0];
  if (!m?.uri) return { ok: false, retry: false, code: 'no-uri', msg: 'Strava did not return an upload address.' };

  // The signed URL expires after an hour: send the bytes right away, with the headers Strava asked for.
  const headers = Object.fromEntries(Object.entries({ 'Content-Type': contentType, ...(m.header || {}) })
    .filter(([k]) => k.toLowerCase() !== 'host'));
  let put;
  try { put = await fetchFn(m.uri, { method: m.method || 'PUT', headers, body: bytes, timeout: TIMEOUT_MS }); }
  catch { return { ok: false, retry: true, code: 'network', msg: 'Could not send the photo to Strava storage.' }; }
  if (put.status >= 300) return { ok: false, retry: put.status >= 500, status: put.status, code: 's3', msg: `Photo storage answered ${put.status}.` };
  return { ok: true, status: put.status };
}

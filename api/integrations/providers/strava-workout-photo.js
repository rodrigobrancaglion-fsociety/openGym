/* Private Strava workout-photo upload extension.
 * Beta app credentials and the media-upload endpoint stay outside the shared Strava provider.
 */

const TOKEN_URL = 'https://www.strava.com/oauth/token';
const PHOTO_UPLOAD_TIMEOUT_MS = 30_000;
const MEDIA_TYPE_PHOTO = 1;

export const MEDIA_UPLOAD_URL = id => `https://www.strava.com/api/v3/activities/${id}/upload_media`;

export async function uploadPhoto({ token, activityId, bytes, contentType = 'image/jpeg', takenAt, fetchFn }) {
  if (!token) return { ok: false, retry: false, code: 'reconnect', msg: 'Reconnect Strava: no sign-in to upload with.' };
  if (!bytes?.length) throw new Error('strava-workout-photo: empty photo');

  const takenAtUnix = Math.floor(Number(takenAt) / 1000) || Math.floor(Date.now() / 1000);
  let meta;
  try {
    meta = await fetchFn(MEDIA_UPLOAD_URL(activityId), {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ media_metadata: [{ taken_at: takenAtUnix, media_type: MEDIA_TYPE_PHOTO }], access_token: token }),
      timeout: PHOTO_UPLOAD_TIMEOUT_MS,
    });
  } catch { return { ok: false, retry: true, code: 'network', msg: 'Could not reach Strava.' }; }
  if (meta.status === 429) return { ok: false, retry: true, status: 429, code: 'rate', msg: 'Strava says slow down.' };
  if (meta.status >= 500) return { ok: false, retry: true, status: meta.status, code: 'http', msg: `Strava answered ${meta.status}.` };
  if (meta.status === 401 || meta.status === 403) return { ok: false, retry: false, status: meta.status, code: 'reconnect', msg: 'Strava refused the photo upload for this token.' };
  if (meta.status >= 300) return { ok: false, retry: false, status: meta.status, code: 'http', msg: `Strava refused the photo (${meta.status}).` };

  const mediaData = await meta.json();
  const media = (Array.isArray(mediaData?.media_metadata) ? mediaData.media_metadata : []).flat(Infinity)[0];
  if (!media?.uri) return { ok: false, retry: false, code: 'no-uri', msg: 'Strava did not return an upload address.' };

  const headers = Object.fromEntries(Object.entries({ 'Content-Type': contentType, ...(media.header || {}) })
    .filter(([key]) => key.toLowerCase() !== 'host'));
  let put;
  try {
    put = await fetchFn(media.uri, { method: media.method || 'PUT', headers, body: bytes, timeout: PHOTO_UPLOAD_TIMEOUT_MS });
  } catch { return { ok: false, retry: true, code: 'network', msg: 'Could not send the photo to Strava storage.' }; }
  if (put.status >= 300) return { ok: false, retry: put.status >= 500, status: put.status, code: 's3', msg: `Photo storage answered ${put.status}.` };
  return { ok: true, status: put.status };
}

export function createStravaWorkoutPhotoExtension({ env = process.env, fetchFn = globalThis.fetch, now = Date.now } = {}) {
  const clientId = String(env.STRAVA_CLIENT_ID_BETA || '').trim();
  const clientSecret = String(env.STRAVA_CLIENT_SECRET_BETA || '').trim();
  const refreshToken = String(env.STRAVA_REFRESH_TOKEN_BETA || '').trim();

  async function refreshBeta(reveal, reseal) {
    if (!clientId || !clientSecret) return { ok: false, retry: false, code: 'beta-config', msg: 'Beta Strava photo credentials are not configured.' };
    const rt = reveal('betaRefresh') || refreshToken;
    if (!rt) return { ok: false, retry: false, code: 'beta-token', msg: 'Beta Strava photo refresh token is missing.' };
    let response;
    try {
      const body = new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: 'refresh_token', refresh_token: rt });
      const res = await fetchFn(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: body.toString() });
      response = { status: res.status, data: await res.json() };
    } catch { return { ok: false, retry: true, code: 'network', msg: 'Could not refresh the beta photo sign-in.' }; }
    const data = response.data;
    if (response.status !== 200 || !data?.access_token) return {
      ok: false, retry: response.status >= 500 || response.status === 429, status: response.status,
      code: response.status === 400 || response.status === 401 ? 'beta-reconnect' : 'beta-refresh',
      msg: `Beta Strava refused the photo sign-in (${response.status}).`,
    };
    reseal({ betaAccess: data.access_token, betaRefresh: data.refresh_token || rt, betaExpires: String(Number(data.expires_at) * 1000 || now() + 3600_000) });
    return { access: data.access_token };
  }

  return async function afterActivityUpload({ workout, result, reveal, reseal }) {
    const photo = workout?.stravaPhoto ? Buffer.from(workout.stravaPhoto, 'base64') : workout?.photo;
    if (!photo && !workout?.stravaPhotoOmitted) return {};
    if (!photo) {
      const reason = workout.stravaPhotoOmitted;
      const msg = reason === 'outbox-size'
        ? 'The share card was omitted to fit the integration event size limit.'
        : reason === 'render'
          ? 'The app could not render a share card for this workout.'
          : 'No share card was included in the workout event.';
      return { photoUpload: { ok: false, retry: false, code: reason || 'no-card', msg } };
    }

    try {
      let token = reveal('betaAccess');
      if (!token || (Number(reveal('betaExpires')) || 0) - now() < 120_000) {
        const refreshed = await refreshBeta(reveal, reseal);
        if (refreshed.error || !refreshed.access) return { photoUpload: refreshed.error || refreshed };
        token = refreshed.access;
      }
      const photoResult = await uploadPhoto({
        token, activityId: result.activityId, bytes: photo,
        contentType: workout.stravaPhotoType || workout.photoType || 'image/jpeg',
        takenAt: workout.startedAt ? new Date(workout.startedAt) : new Date(), fetchFn,
      });
      return { photoUpload: photoResult };
    } catch (e) {
      return { photoUpload: { ok: false, retry: false, msg: String(e) } };
    }
  };
}

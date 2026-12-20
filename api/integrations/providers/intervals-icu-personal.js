/* Temporary personal Intervals.icu upload using the athlete's API key. */
import { LIB_BY_ID } from '../../coach/core/library.js';
import { descriptionFor, sessionRpe, titleCase } from '../workout-description.js';

const ENDPOINT = 'https://intervals.icu/api/v1/athlete/0/activities/manual/bulk';
const kg = (n, unit) => unit === 'lb' ? Math.round(n * 0.45359237 * 1000) / 1000 : n;

// Intervals validates against Wavio's category and muscle names. The openGym
// catalogue uses different labels (e.g. "upper legs" and "pectorals").
const categories = {
  back: 'back', cardio: 'cardio', chest: 'chest', 'full body': 'full-body',
  'lower arms': 'arms', 'lower legs': 'legs', neck: 'shoulders',
  shoulders: 'shoulders', 'upper arms': 'arms', 'upper legs': 'legs', waist: 'abs',
};
const muscles = {
  abductors: 'abductors', abs: 'abs', adductors: 'adductors', biceps: 'biceps',
  calves: 'calves', forearms: 'forearms', 'front delts': 'shoulders',
  glutes: 'glutes', hamstrings: 'hamstrings', 'hip flexors': 'hip-flexors',
  lats: 'lats', 'levator scapulae': 'traps', obliques: 'obliques',
  pectorals: 'chest', quads: 'quads', 'rear delts': 'shoulders',
  'serratus anterior': 'serratus', shins: 'tibialis', 'side delts': 'shoulders',
  spine: 'lower-back', traps: 'traps', triceps: 'triceps', 'upper back': 'traps',
};

function localTime(w) {
  const date = new Date(w.startedAt || w.date);
  if (!Number.isFinite(date.getTime())) return null;
  const zone = w.timeZone || 'UTC';
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('sv-SE', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(date).map(p => [p.type, p.value]));
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
  } catch { return date.toISOString().slice(0, 19); }
}

// Use the same strength shape as the successful manual API test. Catalogue tags are
// optional; custom exercises retain their names and sets without invented muscle tags.
export function intervalsActivity(w, description) {
  if (!w?.id || !Array.isArray(w.exercises)) return null;
  const start = localTime(w);
  if (!start) return null;
  const exercises = [];
  for (const ex of w.exercises) {
    const sets = (ex.sets || []).flatMap(set => {
      const parts = set.sides ? [set.sides.left, set.sides.right] : [set];
      return parts.filter(s => s && Number.isFinite(s.reps) && s.reps > 0).map(s => ({
        type: set.warmup ? 'warmup' : 'normal', reps: s.reps,
        ...(Number.isFinite(s.weight) ? { kg: kg(s.weight, w.unit) } : {}),
      }));
    });
    if (!sets.length) continue;
    const catalogue = LIB_BY_ID.get(String(ex.id));
    const tag = muscles[catalogue?.tg];
    const category = categories[catalogue?.bp];
    exercises.push({ name: titleCase(ex.name || String(ex.id)), measure: 'weight_reps',
      ...(category ? { category } : {}), ...(tag ? { muscles: [tag] } : {}), sets });
  }
  if (!exercises.length) return null;
  const rpe = sessionRpe(w);
  return {
    name: w.name || 'openGym strength', type: 'WeightTraining', start_date_local: start,
    external_id: 'opengym-' + String(w.id).slice(0, 100),
    ...(Number.isFinite(w.durationMin) && w.durationMin > 0 ? { elapsed_time: Math.round(w.durationMin * 60) } : {}),
    description: description ?? descriptionFor(w),
    ...(rpe != null ? { icu_rpe: rpe } : {}),
    strength: { exercises },
  };
}

export function intervalsPersonalProvider({ env = process.env, fetchFn = globalThis.fetch } = {}) {
  const send = async (key, url, opts = {}) => fetchFn(url, {
    ...opts, headers: { ...opts.headers, Authorization: 'Basic ' + Buffer.from('API_KEY:' + key).toString('base64') },
    signal: AbortSignal.timeout(20_000), redirect: 'error',
  });
  const refuse = (status, message, code) => { throw Object.assign(new Error(message), { status, code }); };
  const verify = async input => {
    const athleteId = typeof input.athleteId === 'string' ? input.athleteId.trim() : '';
    const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(athleteId) || !apiKey || apiKey.length > 512 || /[\s\x00-\x1f\x7f]/.test(apiKey))
      refuse(400, 'Enter a valid Athlete ID and API Key.', 'input');
    let response, athlete;
    try {
      response = await send(apiKey, 'https://intervals.icu/api/v1/athlete/0');
      if (response.ok) athlete = await response.json();
    } catch { refuse(502, 'Could not verify the Intervals.icu account. Try again.', 'network'); }
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) refuse(400, 'Intervals.icu rejected the API Key.', 'key');
      refuse(502, 'Could not verify the Intervals.icu account. Try again.', 'upstream');
    }
    if (athlete?.id == null || String(athlete.id) !== athleteId)
      refuse(400, 'The Athlete ID does not match the API Key.', 'mismatch');
    return { athleteId, athlete: String(athlete.name || athleteId).slice(0, 100) };
  };
  return {
    id: 'intervals-icu-personal', kind: 'personal', category: 'training', events: ['workout.finished'], sharedWorkoutDescription: true,
    needsWorkoutDescription: w => (w.exercises || []).some(e => (e.sets || []).some(s =>
      (s.sides ? [s.sides.left, s.sides.right] : [s]).some(part => part?.reps > 0))),
    env: [],
    configured: () => true,
    max: 1, rate: { capacity: 30, refillMs: 2000 }, connRate: { capacity: 5, refillMs: 12_000 },
    verify,
    uniqueInfo: 'athleteId',
    connect: (input, verified) => ({ label: 'Intervals.icu personal', events: ['workout.finished'], info: verified, secrets: { apiKey: input.apiKey.trim() } }),
    update: input => typeof input.paused === 'boolean' ? { paused: input.paused } : {},
    async deliver(job, reveal, { description } = {}) {
      const key = reveal('apiKey');
      if (!key) return { ok: false, retry: false, code: 'credentials', msg: 'Reconnect Intervals.icu with your Athlete ID and API Key.' };
      const workout = job.payload?.data?.workout;
      const activity = job.ev === 'test' ? null : intervalsActivity(workout, description);
      if (job.ev !== 'test' && !activity) return { ok: true, status: 0, msg: 'No strength sets to upload.' };
      try {
        const res = job.ev === 'test'
          ? await send(key, 'https://intervals.icu/api/v1/athlete/0')
          : await send(key, ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify([activity]) });
        if (res.ok) {
          if (job.ev === 'test') return { ok: true, status: res.status };
          const result = await res.json();
          const saved = Array.isArray(result) ? result[0] : result;
          if (saved?.id) {
            // The manual upload can omit activity metadata. Set it on the saved activity.
            const metadata = { description: activity.description,
              ...(activity.icu_rpe != null ? { icu_rpe: activity.icu_rpe } : {}) };
            try {
              const update = await send(key, 'https://intervals.icu/api/v1/activity/' + encodeURIComponent(saved.id), {
                method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(metadata),
              });
              if (update.ok) return { ok: true, status: res.status };
            } catch { /* The activity already exists; do not retry the upload. */ }
            return { ok: false, retry: false, code: 'metadata',
              msg: 'Activity created, but description or RPE could not be confirmed. Check it in Intervals.icu before retrying.' };
          }
          return { ok: false, retry: false, code: 'response', msg: 'Intervals.icu did not confirm the activity. Check the calendar before retrying.' };
        }
        return { ok: false, status: res.status, retry: res.status === 429 || res.status >= 500,
          code: 'http', msg: 'Intervals.icu rejected the request.', ...(res.status === 429 ? { retryAfterMs: 60_000 } : {}) };
      } catch { return { ok: false, retry: job.ev === 'test', code: 'network', msg: 'Could not confirm the Intervals.icu request. Check the calendar before retrying.' }; }
    },
  };
}

/*
 * Strava v2 — envio de treino de força com séries (JSON estruturado), como o app do Lyfta faz.
 *
 *   POST https://www.strava.com/api/v3/uploads      multipart: file=json, data_type=json, sport_type=WeightTraining
 *   GET  https://www.strava.com/api/v3/uploads/:id   polling até activity_id
 *
 * Por que existe: POST /activities cria atividade manual sem séries. Sem séries não há gráfico de
 * músculos nem seção de exercícios no Strava. O JSON traz exercise_type (enum do Strava).
 *
 * Só roda com STRAVA_FEATURE_VERSION=2 ou 3 (ver strava.js). Documentação: https://developers.strava.com/docs/uploads/
 * `fetchFn(url, { method, headers, body })` → { status, json() } é injetável para os testes.
 */

export const UPLOAD_URL = 'https://www.strava.com/api/v3/uploads';
export const uploadStatusUrl = id => `${UPLOAD_URL}/${id}`;

const POLL_EVERY_MS = 1500;   // o Strava pede 1 s ou mais entre consultas
const POLL_MAX_MS = 60_000;
const TIMEOUT_MS = 15_000;
const STRAVA_DESC_MAX = 3500;
const LB = 0.45359237;

// Nome do exercício do openGym → enum do Strava. A primeira regex que bater vence.
const TYPES = [
  [/step.?up.*dumbbell|dumbbell.*glute.*step|glute.*step.?up/, 'STEP_UP'],
  [/goblet/, 'GOBLET_SQUAT'],
  [/smith.*(split|lunge)|split.*smith/, 'SMITH_MACHINE_LUNGE'],
  [/hack squat/, 'MACHINE_HACK_SQUAT'],
  [/leg press/, 'MACHINE_LEG_PRESS'],
  [/bulgarian/, 'DUMBBELL_BULGARIAN_SPLIT_SQUATS'],
  [/smith.*squat/, 'SMITH_MACHINE_SQUAT'],
  [/back squat|barbell squat/, 'BARBELL_BACK_SQUAT'],
  [/leg extension/, 'MACHINE_LEG_EXTENSION'],
  [/leg curl/, 'MACHINE_LEG_CURL_SEATED'],
  [/hip thrust/, 'BARBELL_HIP_THRUST'],
  [/calf raise/, 'STANDING_CALF_RAISE'],
  [/lat pulldown|pulldown/, 'LAT_PULLDOWN'],
  [/pull.?up|chin.?up/, 'PULL_UP_GENERIC'],
  [/bent.?over.*row|barbell row/, 'BENT_OVER_BARBELL_ROW'],
  [/seated.*row|cable row/, 'SEATED_CABLE_ROW'],
  [/close.?grip.*bench|bench.*close.?grip/, 'CLOSE_GRIP_BARBELL_BENCH_PRESS'],
  [/bench press/, 'BARBELL_BENCH_PRESS'],
  [/overhead.*tricep|tricep.*overhead/, 'CABLE_OVERHEAD_TRICEPS_EXTENSION'],
  [/pushdown|triceps? extension/, 'CABLE_TRICEPS_PUSHDOWN'],
  [/hammer curl/, 'DUMBBELL_HAMMER_CURL'],
  [/barbell curl|biceps? curl/, 'BARBELL_BICEPS_CURL'],
  [/wrist curl/, 'DUMBBELL_WRIST_CURL'],
  [/shoulder press|overhead press/, 'OVERHEAD_DUMBBELL_PRESS'],
  [/plank/, 'PLANK_GENERIC'],
  [/elliptical|cross.?trainer|treadmill|walk|run|bike|stair/, 'CARDIO_GENERIC'],
  // Genéricos, para nomes que não batem com nenhum acima.
  [/curl/, 'CURL_GENERIC'], [/row/, 'ROW_GENERIC'], [/lunge/, 'LUNGE_GENERIC'],
  [/squat/, 'SQUAT_GENERIC'], [/deadlift|romanian/, 'DEADLIFT_GENERIC'],
  [/press/, 'BENCH_PRESS_GENERIC'], [/raise/, 'LATERAL_RAISE_GENERIC'],
  [/extension|pushdown/, 'TRICEPS_EXTENSION_GENERIC'], [/crunch|core|ab /, 'CORE_GENERIC'],
];

export function stravaExerciseType(e = {}) {
  const n = String(e.name || '').toLowerCase();
  for (const [re, type] of TYPES) if (re.test(n)) return type;
  return 'TOTAL_BODY_GENERIC';
}

const isCardioSet = s => Number(s.minutes) > 0 && !(Number(s.reps) > 0);
const liveSets = e => (e.sets || []).filter(s => !s.warmup);
const kgOf = (v, unit) => Math.round((unit === 'lb' ? Number(v) * LB : Number(v)) * 100) / 100;
const kgText = (v, unit) => String(Math.round(Number(v) * 100) / 100);
const num = v => Number(v) || 0;

/** Início e duração do treino. O openGym grava startedAt (ISO) e durationMin. */
export function spanOf(w) {
  const start = Date.parse(w.startedAt) || Date.now();
  const elapsed = w.durationMin > 0 ? Math.round(Number(w.durationMin) * 60) : 60;
  return { start, elapsed };
}

/** JSON "Strength Training" do Strava (docs/uploads, versão 1.0). */
export function strengthJson(w, { utcOffsetSec = 0, creator = 'openGym' } = {}) {
  const unit = w.unit === 'lb' ? 'lb' : 'kg';
  const sets = [];
  for (const e of w.exercises || []) {
    const type = stravaExerciseType(e);
    for (const s of liveSets(e)) {
      if (s.sides) {
        for (const side of [s.sides.left, s.sides.right]) {
          if (side) sets.push(lift(type, side, unit));
        }
      } else if (isCardioSet(s)) {
        const set = { exercise_type: 'CARDIO_GENERIC', duration: Math.round(num(s.minutes) * 60) };
        const km = s.distanceKm != null ? num(s.distanceKm) : (s.speedKmh ? num(s.speedKmh) * num(s.minutes) / 60 : 0);
        if (km > 0) set.distance = Math.round(km * 1000);
        sets.push(set);
      } else if (s.seconds != null && !(num(s.reps) > 0)) {
        sets.push({ exercise_type: type, duration: Math.round(num(s.seconds)) });
      } else {
        sets.push(lift(type, s, unit));
      }
    }
  }
  if (!sets.length) throw new Error('strava_v2: treino sem séries');
  const { start, elapsed } = spanOf(w);
  return {
    version: '1.0',
    start_time: new Date(start).toISOString(),
    utc_offset: utcOffsetSec,
    elapsed_time: elapsed,
    creator: { name: creator },
    sets,
  };
}

function lift(type, s, unit) {
  const set = { exercise_type: type, repetitions: num(s.reps) };
  if (num(s.weight) > 0) set.weight = kgOf(s.weight, unit);
  return set;
}

/** Texto no formato do Lyfta (aprovado). */
export function descriptionFor(w) {
  const unit = w.unit === 'lb' ? 'lb' : 'kg';
  const body = [];
  let exercises = 0, sets = 0, volume = 0;
  for (const e of w.exercises || []) {
    const live = liveSets(e);
    if (!live.length) continue;
    exercises += 1;
    body.push(titleCase(e.name || 'Exercise'));
    live.forEach((s, i) => {
      sets += 1;
      if (isCardioSet(s)) body.push(`Set ${i + 1}: ${Math.round(num(s.minutes))} min`);
      else if (s.sides) body.push(`Set ${i + 1}: L ${kgText(s.sides.left?.weight, unit)} x ${num(s.sides.left?.reps)} / R ${kgText(s.sides.right?.weight, unit)} x ${num(s.sides.right?.reps)}`);
      else {
        volume += kgOf(s.weight, unit) * num(s.reps);
        body.push(`Set ${i + 1}: ${kgText(s.weight, unit)} ${unit} x ${num(s.reps)}`);
      }
    });
    body.push('');
  }
  const head = ['Logged with openGym', ''];
  if (Array.isArray(w.records) && w.records.length) head.push(`🥇 ${w.records.length} Records`);
  head.push(`${exercises} Exercises, ${sets} Sets, ${Math.round(volume)} ${unit} lifted`, '');
  return [...head, ...body].join('\n').trim();
}

// Appends the workout's link to the description. Strava caps descriptions, so the body is cut
// before the link, never the link itself.
export function descriptionWithLink(body, url) {
  if (!url) return body;
  const tail = `\n\nCheck the full workout on openGym:\n${url}`;
  return body.slice(0, STRAVA_DESC_MAX - tail.length) + tail;
}

function titleCase(s) {
  return String(s).replace(/\b[a-z]/g, c => c.toUpperCase());
}

/** Hora local com offset: o formato que o Strava quer em start_date_local (2026-12-08T15:33:51+01:00). */
export function localIso(ms, offsetSec) {
  const d = new Date(ms + offsetSec * 1000);
  const sign = offsetSec >= 0 ? '+' : '-';
  const a = Math.abs(offsetSec);
  const hh = String(Math.floor(a / 3600)).padStart(2, '0'), mm = String(Math.floor((a % 3600) / 60)).padStart(2, '0');
  return d.toISOString().slice(0, 19) + sign + hh + ':' + mm;
}

/**
 * Envia o treino. Retorna o formato que o hub do strava.js já usa:
 * { ok, status, retry, msg, code, gone }; em sucesso também { activityId, uploadId }.
 */
export async function deliverV2(w, { getToken, workoutId = w.id, utcOffsetSec = 0, name = 'Strength training', shareUrl = null,
                                    fetchFn = globalThis.fetch, now = Date.now,
                                    sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const token = await getToken();
  if (!token) return { ok: false, retry: false, gone: true, code: 'reconnect', msg: 'Reconnect Strava: no sign-in to upload with.' };

  const json = strengthJson(w, { utcOffsetSec });
  const { start } = spanOf(w);
  const form = new FormData();
  form.append('file', new Blob([JSON.stringify(json)], { type: 'application/json' }), `openGym_${workoutId}.json`);
  form.append('data_type', 'json');
  form.append('sport_type', 'WeightTraining');
  form.append('name', String(name).slice(0, 120));
  form.append('description', descriptionWithLink(descriptionFor(w), shareUrl));
  form.append('elapsed_time', String(json.elapsed_time));
  form.append('start_date_local', localIso(start, utcOffsetSec));
  form.append('trainer', '1');
  form.append('commute', '0');
  form.append('external_id', `opengym_${workoutId}`);

  let up;
  try { up = await fetchFn(UPLOAD_URL, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form, timeout: TIMEOUT_MS }); }
  catch { return { ok: false, retry: true, code: 'network', msg: 'Could not reach Strava.' }; }
  if (up.status === 429) return { ok: false, retry: true, retryAfterMs: 15 * 60_000, status: 429, code: 'rate', msg: 'Strava says slow down, trying again in 15 minutes.' };
  if (up.status >= 500) return { ok: false, retry: true, status: up.status, code: 'http', msg: `Strava answered ${up.status}.` };
  if (up.status === 401 || up.status === 403) return { ok: false, retry: false, gone: true, status: up.status, code: 'reconnect', msg: 'Reconnect Strava: it no longer lets openGym upload.' };
  if (up.status >= 300) return { ok: false, retry: false, status: up.status, code: 'http', msg: `Strava refused the upload (${up.status}).` };
  const uploadId = (await up.json()).id;

  const t0 = now();
  while (now() - t0 < POLL_MAX_MS) {
    await sleep(POLL_EVERY_MS);
    let j;
    try { j = await (await fetchFn(uploadStatusUrl(uploadId), { method: 'GET', headers: { Authorization: `Bearer ${token}` }, timeout: TIMEOUT_MS })).json(); }
    catch { continue; }
    if (j.error) {
      const dup = /duplicate of activity (\d+)/i.exec(j.error);   // já foi enviado: não é erro
      if (dup) return { ok: true, status: 200, uploadId, activityId: Number(dup[1]), duplicate: true };
      return { ok: false, retry: false, code: 'http', msg: `Strava: ${String(j.error).replace(/<[^>]+>/g, '')}` };
    }
    if (j.activity_id) return { ok: true, status: 201, uploadId, activityId: j.activity_id };
  }
  return { ok: false, retry: true, code: 'http', msg: 'Strava is still processing the upload.' };
}

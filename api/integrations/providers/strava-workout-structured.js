/*
 * Strava structured workout upload — strength sets and exercise details.
 *
 *   POST https://www.strava.com/api/v3/uploads      multipart: file=json, data_type=json, sport_type=WeightTraining
 *   GET  https://www.strava.com/api/v3/uploads/:id   polling até activity_id
 *
 * Por que existe: POST /activities cria atividade manual sem séries. Sem séries não há gráfico de
 * músculos nem seção de exercícios no Strava. O JSON traz exercise_type (enum do Strava).
 *
 * Usado automaticamente para treinos de força com séries quando o envio de força está ativo.
 * Documentação: https://developers.strava.com/docs/uploads/
 * `fetchFn(url, { method, headers, body })` → { status, json() } é injetável para os testes.
 */

import { descriptionFor, descriptionWithLink } from '../workout-description.js';
export { descriptionFor, descriptionWithLink } from '../workout-description.js';
import { stravaExerciseType } from '../strava-exercise-mapping.js';

export { stravaExerciseType };

export const UPLOAD_URL = 'https://www.strava.com/api/v3/uploads';
export const uploadStatusUrl = id => `${UPLOAD_URL}/${id}`;

const POLL_EVERY_MS = 1500;   // o Strava pede 1 s ou mais entre consultas
const POLL_MAX_MS = 60_000;
const TIMEOUT_MS = 15_000;
const LB = 0.45359237;

const isCardioSet = s => Number(s.minutes) > 0 && !(Number(s.reps) > 0);
const liveSets = e => (e.sets || []).filter(s => !s.warmup);
const kgOf = (v, unit) => Math.round((unit === 'lb' ? Number(v) * LB : Number(v)) * 100) / 100;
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
  if (!sets.length) throw new Error('strava-workout-structured: treino sem séries');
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
export async function deliverStructuredWorkout(w, { getToken, workoutId = w.id, utcOffsetSec = 0, name = 'Strength training', shareUrl = null, description,
                                    fetchFn = globalThis.fetch, now = Date.now,
                                    uploadId = null, uploadStarted = false, saveUpload, resendId = null,
                                    sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const token = await getToken();
  if (!token) return { ok: false, retry: false, gone: true, code: 'reconnect', msg: 'Reconnect Strava: no sign-in to upload with.' };

  const uncertain = () => ({ ok: false, retry: false, code: 'upload-uncertain',
    msg: 'Previous Strava upload was not confirmed. Check Strava before retrying.' });
  if (uploadStarted && !uploadId) return uncertain();

  if (!uploadId) {
    const json = strengthJson(w, { utcOffsetSec, creator: 'openGym' });
    const { start } = spanOf(w);
    // A confirmed deleted upload can retain its external ID at Strava.
    // Only an explicit resend gets a new identity, which survives retries.
    const externalId = `openGym_${workoutId}` + (resendId ? `_${resendId}` : '');
    const form = new FormData();
    form.append('file', new Blob([JSON.stringify(json)], { type: 'application/json' }), `${externalId}.json`);
    form.append('data_type', 'json');
    form.append('sport_type', 'WeightTraining');
    form.append('name', String(name).slice(0, 120));
    form.append('description', description ?? descriptionWithLink(descriptionFor(w), shareUrl));
    form.append('elapsed_time', String(json.elapsed_time));
    form.append('start_date_local', localIso(start, utcOffsetSec));
    form.append('trainer', '1');
    form.append('commute', '0');
    form.append('external_id', externalId);

    await saveUpload?.(null);
    let up;
    try { up = await fetchFn(UPLOAD_URL, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form, signal: AbortSignal.timeout(TIMEOUT_MS) }); }
    catch { return uncertain(); }
    if (up.status === 429) {
      await saveUpload?.(null, true);
      return { ok: false, retry: true, retryAfterMs: 15 * 60_000, status: 429, code: 'rate', msg: 'Strava says slow down, trying again in 15 minutes.' };
    }
    if (up.status >= 500) return uncertain();
    if (up.status === 401 || up.status === 403) return { ok: false, retry: false, gone: true, status: up.status, code: 'reconnect', msg: 'Reconnect Strava: it no longer lets openGym upload.' };
    if (up.status >= 300) return { ok: false, retry: false, status: up.status, code: 'http', msg: `Strava refused the upload (${up.status}).` };
    let data;
    try { data = await up.json(); } catch { return uncertain(); }
    const id = String(data?.id_str || data?.id || '');
    if (!/^\d+$/.test(id)) return uncertain();
    await saveUpload?.(id);
    uploadId = id;
  }

  const t0 = now();
  while (now() - t0 < POLL_MAX_MS) {
    await sleep(POLL_EVERY_MS);
    let j;
    try {
      const response = await fetchFn(uploadStatusUrl(uploadId), { method: 'GET', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (response.status === 401 || response.status === 403)
        return { ok: false, retry: false, gone: true, status: response.status, code: 'reconnect', msg: 'Reconnect Strava to check this upload.' };
      if (response.status === 429)
        return { ok: false, retry: true, retryAfterMs: 15 * 60_000, status: 429, code: 'rate', msg: 'Strava says slow down, trying again in 15 minutes.' };
      if (response.status >= 300) continue;
      j = await response.json();
    }
    catch { continue; }
    if (/\bactivity has been deleted\b/i.test(String(j.status || ''))) {
      return { ok: false, retry: false, code: 'activity-deleted', uploadId,
        msg: 'Strava reports that the created activity was deleted. Check Strava before sending again.' };
    }
    if (j.error) {
      const dup = /duplicate of activity (\d+)/i.exec(j.error);   // já foi enviado: não é erro
      if (dup) return { ok: true, status: 200, uploadId, activityId: Number(dup[1]), duplicate: true };
      return { ok: false, retry: false, code: 'http', msg: `Strava: ${String(j.error).replace(/<[^>]+>/g, '')}` };
    }
    if (j.activity_id) return { ok: true, status: 201, uploadId, activityId: j.activity_id };
  }
  return { ok: false, retry: true, code: 'http', msg: 'Strava is still processing the upload.' };
}

import { readFileSync } from 'node:fs';
import { EXERCISES } from '../coach/core/library-data.js';

const typeSnapshot = JSON.parse(readFileSync(new URL('./data/strava-supported-exercise-types.json', import.meta.url), 'utf8'));
const SUPPORTED_STRAVA_EXERCISE_TYPES = new Set(typeSnapshot.categories.flatMap(category => category.exerciseTypes));
const idSnapshot = JSON.parse(readFileSync(new URL('./data/opengym-strava-exercise-map.json', import.meta.url), 'utf8'));
const mapping = idSnapshot.exercises;
const catalogueIds = new Set(EXERCISES.map(exercise => String(exercise.id)));

for (const [id, type] of Object.entries(mapping)) {
  if (!catalogueIds.has(id)) throw new Error(`Stale OpenGym exercise mapping ID: ${id}`);
  if (!SUPPORTED_STRAVA_EXERCISE_TYPES.has(type)) throw new Error(`Unsupported Strava type ${type} for OpenGym exercise ${id}`);
}
for (const id of catalogueIds) {
  if (!Object.hasOwn(mapping, id)) throw new Error(`Missing Strava mapping for OpenGym exercise ${id}`);
}

/** Resolve a catalogue ID from the explicit local map; use Strava's generic type for unknown exercises. */
export function stravaExerciseType(exercise = {}) {
  const type = mapping[String(exercise.id)];
  return type || 'TOTAL_BODY_GENERIC';
}

export { mapping as OPENGYM_STRAVA_EXERCISE_MAP };

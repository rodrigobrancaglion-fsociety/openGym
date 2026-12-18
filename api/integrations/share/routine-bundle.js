/*
 * Routine bundle for the workout share link, built on the server.
 *
 * The share link (https://opengym.ch/r#1.d.<payload>) carries a routine: the workout's exercises,
 * sets, reps and (optionally) weights. The app builds it on the phone from the same workout; here the
 * server builds it from the workout payload it already sends to the providers. The bundle's shape is
 * the one the app reads: opengym_plan (format version), name, unit, routines[], names{}, from.
 *
 * Scope: strength workouts and simple cardio. Pyramids, time- or distance-based modes and custom exercises
 * are reduced to their basic form (exercise id, sets, reps, weight), so the link shows the workout's
 * exercises and numbers. The encoding is done by api/integrations/share/cloudflare-shortlinks.js.
 */

export const PLAN_FORMAT = 1;

const isWarmup = s => !!s?.warmup;
const isCardio = s => Number(s?.minutes) > 0 && !(Number(s?.reps) > 0);

/** The working sets of an exercise, in order (warm-ups left out). */
function workingSets(exercise) {
  return (exercise?.sets || []).filter(s => !isWarmup(s));
}

/**
 * Builds the bundle from the workout payload (events.js workoutPayload).
 * `opts.unit` is 'kg' or 'lb'. `opts.from` is the sender's name; empty means no name in the link.
 */
export function buildRoutineBundle(payload, { unit = 'kg', from = '' } = {}) {
  const ex = [];
  const names = {};

  for (const exercise of payload?.exercises || []) {
    const sets = workingSets(exercise);
    if (!sets.length) continue;

    const id = String(exercise.id);
    names[id] = String(exercise.name || id);
    const first = sets[0];

    // Cardio: sets are minutes of work.
    if (isCardio(first)) {
      ex.push({ id, mode: 'cardio', sets: sets.length, min: Math.round(Number(first.minutes)) });
      continue;
    }

    // Strength: the routine stores one reps value and one weight per exercise, taken from the first working set.
    const entry = { id, mode: 'reps', sets: sets.length, reps: Number(first.reps) || 0 };
    const weight = Number(first.weight);
    if (weight > 0) entry.weight = weight;
    ex.push(entry);
  }

  const name = String(payload?.name || 'Workout');
  const bundle = {
    opengym_plan: PLAN_FORMAT,
    name,
    unit: unit === 'lb' ? 'lb' : 'kg',
    routines: [{ id: String(payload?.id || 'workout'), name, ex }],
    names,
  };
  if (from) bundle.from = String(from).slice(0, 60);
  return bundle;
}

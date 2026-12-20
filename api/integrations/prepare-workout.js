// Prepare the text and share link once for all activity destinations.
import { descriptionFor, descriptionWithLink } from './workout-description.js';
import { shareLinkFor } from './share/cloudflare-shortlinks.js';
import { buildRoutineBundle } from './share/routine-bundle.js';

export async function prepareWorkoutDescription(workout, { env = process.env, fetchFn = globalThis.fetch } = {}) {
  const body = descriptionFor(workout);
  const link = env.CLOUDFLARE_SHORTLINK_KEY
    ? await shareLinkFor(buildRoutineBundle(workout, { unit: workout.unit, from: workout.sharerName }), { env, fetchFn })
    : null;
  return descriptionWithLink(body, link);
}

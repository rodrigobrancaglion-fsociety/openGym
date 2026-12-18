import { readFile } from 'node:fs/promises';
import { EXERCISES } from '../../api/coach/core/library-data.js';
const supportedSnapshot = JSON.parse(await readFile(new URL('../../api/integrations/data/strava-supported-exercise-types.json', import.meta.url), 'utf8'));
const supportedTypes = new Set(supportedSnapshot.categories.flatMap(category => category.exerciseTypes));
const map = JSON.parse(await readFile(new URL('../../api/integrations/data/opengym-strava-exercise-map.json', import.meta.url), 'utf8'));

const catalogueIds = new Set(EXERCISES.map(item => String(item.id)));
for (const [id, type] of Object.entries(map.exercises)) {
  if (!catalogueIds.has(id)) throw new Error(`Stale OpenGym exercise ID in map: ${id}`);
  if (!supportedTypes.has(type)) throw new Error(`Unsupported Strava type ${type} for OpenGym exercise ${id}`);
}
for (const id of catalogueIds) {
  if (!Object.hasOwn(map.exercises, id)) throw new Error(`Missing Strava mapping for OpenGym exercise ${id}`);
}
console.log(`Validated ${catalogueIds.size} OpenGym ID mappings against ${supportedTypes.size} supported Strava types.`);

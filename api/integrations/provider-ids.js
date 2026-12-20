// Normalize older Intervals IDs in saved connections and deliveries.
const legacyIntervalsIds = ['intervals-personal', 'intervals-icu-personal'];
export const providerId = id => legacyIntervalsIds.includes(id) ? 'intervals-icu' : id;
export function deliveryKey(key) {
  if (typeof key !== 'string') return key;
  const separator = key.indexOf(':');
  if (separator < 0) return key;
  const id = key.slice(0, separator);
  return providerId(id) + key.slice(separator);
}

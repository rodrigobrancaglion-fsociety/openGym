// Migrate the original personal Intervals identifier in saved connections and deliveries.
export const providerId = id => id === 'intervals-personal' ? 'intervals-icu-personal' : id;
export const deliveryKey = key => typeof key === 'string' && key.startsWith('intervals-personal:')
  ? 'intervals-icu-personal:' + key.slice('intervals-personal:'.length) : key;

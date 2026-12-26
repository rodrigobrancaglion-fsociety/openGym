import { DEFAULT_INDEX_URL } from '../../../api/coach/core/routine-library.js'

// Resolve the configured library address without loading the library UI.
export function routineIndexUrl(config) {
  const set = config?.coach?.routinesUrl
  if (set === 'off' || set === '') return null
  return typeof set === 'string' && /^https:\/\//.test(set) ? set : DEFAULT_INDEX_URL
}

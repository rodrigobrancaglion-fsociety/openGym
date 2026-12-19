// A finished workout's share card waits here only until its next state sync. It is attached to
// the outgoing copy of that workout, then removed from the queue after the server accepts it.
const KEY = 'gym_strava_share_cards'

function readQueue() {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) || '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch { return {} }
}

function writeQueue(value) {
  try {
    if (Object.keys(value).length) localStorage.setItem(KEY, JSON.stringify(value))
    else localStorage.removeItem(KEY)
    return true
  } catch { return false }
}

/** Hold one rendered card until the completed workout reaches the server. */
export function queueStravaCard(workoutId, image) {
  if (workoutId == null || String(workoutId) === '') return false
  const queue = readQueue()
  const base64 = typeof image?.base64 === 'string' && image.base64.length <= 48 * 1024
    ? image.base64
    : null
  queue[String(workoutId)] = base64
    ? { base64, type: image.type === 'image/png' ? 'image/png' : 'image/jpeg' }
    : { reason: typeof image?.reason === 'string' ? image.reason.slice(0, 40) : 'render' }
  return writeQueue(queue)
}

/** Return a transient copy of state with queued cards attached to matching workout IDs. */
export function stateWithStravaCards(state) {
  if (!state || !Array.isArray(state.workouts)) return { state, ids: [] }
  const queue = readQueue()
  const ids = []
  const workouts = state.workouts.map(workout => {
    if (!workout || typeof workout !== 'object' || workout.id == null) return workout
    const card = queue[String(workout.id)]
    if (!card) return workout
    ids.push(String(workout.id))
    return card.base64
      ? { ...workout, stravaPhoto: card.base64, stravaPhotoType: card.type || 'image/jpeg' }
      : { ...workout, stravaPhotoOmitted: card.reason || 'render' }
  })
  return ids.length ? { state: { ...state, workouts }, ids } : { state, ids }
}

/** Forget cards only after the server has accepted the state sync. */
export function clearStravaCards(ids) {
  if (!Array.isArray(ids) || !ids.length) return
  const queue = readQueue()
  for (const id of ids) if (id != null) delete queue[String(id)]
  writeQueue(queue)
}

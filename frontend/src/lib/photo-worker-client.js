const PHOTO_TIMEOUT = 12000

// Keep expensive decoding off the UI thread when the browser supports it. Terminating
// the worker also stops a decode that has exceeded the time limit.
export async function importPhoto(file) {
  const deadline = Date.now() + PHOTO_TIMEOUT
  return new Promise((resolve, reject) => {
    let worker, settled = false
    const finish = (error, result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      worker?.terminate()
      if (error) reject(error)
      else resolve(result)
    }
    const timeout = () => finish(new Error('photo-timeout'))
    const timer = setTimeout(timeout, PHOTO_TIMEOUT)
    const fallback = async () => {
      worker?.terminate()
      worker = null
      try {
        const { importCodeFromImageWeb } = await import('./scan-web.js')
        const result = await importCodeFromImageWeb(file, { deadline })
        if (Date.now() >= deadline) timeout()
        else finish(null, result)
      } catch (error) { finish(error) }
    }
    try {
      if (typeof Worker !== 'function') { fallback(); return }
      worker = new Worker(new URL('./qr-photo.worker.js', import.meta.url), { type: 'module' })
      worker.onmessage = ({ data }) => {
        if (data.timeout) timeout()
        else if (data.unsupported) fallback()
        else finish(null, data.result)
      }
      worker.onerror = () => fallback()
      worker.postMessage(file)
    } catch { fallback() }
  })
}

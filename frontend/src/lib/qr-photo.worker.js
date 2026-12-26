import { importCodeFromImageWeb } from './scan-web.js'

self.onmessage = async ({ data: file }) => {
  if (typeof OffscreenCanvas !== 'function' || typeof createImageBitmap !== 'function') {
    self.postMessage({ unsupported: true })
    return
  }
  try {
    const result = await importCodeFromImageWeb(file, { deadline: Date.now() + 12000 })
    self.postMessage({ result })
  } catch (error) {
    self.postMessage(error?.message === 'photo-timeout' ? { timeout: true } : { unsupported: true })
  }
}

// Browser-side code decoding for the gym check-in — the PWA half of lib/scan.js. The app build
// hands scanning to ML Kit; here in a browser tab (installed PWA on a phone, most often) we do
// it ourselves: draw the source — an uploaded photo or a live <video> frame — onto an offscreen
// canvas and decode the pixels.
//
// Decoders, tried in order:
//   1. BarcodeDetector — the browser's own (Chrome/Edge on Android, Samsung Internet). Native
//      speed and quality when it exists; asked for QR and the 1D formats we can redraw.
//   2. jsQR (Apache-2.0, see NOTICE.md) — pure JS QR, works everywhere including iOS Safari,
//      which has no BarcodeDetector. Loaded with a dynamic import so it only ships when someone
//      scans.
//   3. lib/barcode.js — our own 1D reader, for the same browsers jsQR covers.
//
// decodeImageData is the pure core (pixels in, string out) and is what the unit test exercises;
// decodeSource wraps it with the canvas plumbing the browser paths need.
import { normalizeFmt } from './qr.js'
import { decodeBarcodeImage } from './barcode.js'

let _jsqr = null
async function loadJsQr() {
  if (!_jsqr) _jsqr = (await import('jsqr')).default
  return _jsqr
}

let _detector = null
function nativeDetector() {
  if (_detector !== null) return _detector
  try {
    _detector = (typeof BarcodeDetector === 'function')
      ? new BarcodeDetector({ formats: ['qr_code', 'code_128', 'code_39', 'ean_13', 'ean_8', 'upc_a'] })
      : false
  } catch (e) { _detector = false }
  return _detector
}

// { data, width, height } (an ImageData or anything shaped like one) → { value, fmt } | null.
// jsQR, then our 1D reader; the native detector wants a drawable, not raw pixels, so it lives
// in decodeSource.
export async function decodeImageData(img) {
  if (!img || !img.data || !img.width || !img.height) return null
  const jsQR = await loadJsQr()
  const hit = jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' })
  return hit && hit.data ? { value: hit.data, fmt: 'qrcode' } : decodeBarcodeImage(img)
}

// Decode from anything drawImage accepts: <video>, <img>, ImageBitmap, canvas. The source is
// scaled down to at most `max` px on its long edge — plenty for a QR, and it keeps jsQR fast
// enough to run on every few video frames on a phone. Reuses one
// canvas across calls.
const MAX = 800
let _canvas = null
function makeCanvas() {
  return typeof document !== 'undefined' ? document.createElement('canvas') : new OffscreenCanvas(1, 1)
}
function checkDeadline(deadline) {
  if (Date.now() >= deadline) throw new Error('photo-timeout')
}
export async function decodeSource(source, max = MAX) {
  const sw = source.videoWidth || source.naturalWidth || source.width || 0
  const sh = source.videoHeight || source.naturalHeight || source.height || 0
  if (!sw || !sh) return null
  const k = Math.min(1, max / Math.max(sw, sh))
  const w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k))
  if (!_canvas) _canvas = makeCanvas()
  _canvas.width = w; _canvas.height = h
  const ctx = _canvas.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(source, 0, 0, w, h)

  const det = nativeDetector()
  if (det) {
    try {
      const found = await det.detect(_canvas)
      const b = found && found.find(x => x.rawValue)
      if (b) return { value: b.rawValue, fmt: normalizeFmt(b.format) || 'qrcode' }
    } catch (e) { /* fall through to jsQR */ }
  }
  return decodeImageData(ctx.getImageData(0, 0, w, h))
}

// Overlapping regions let the QR reader ignore a screen, borders and other details around
// a small code. Start in the middle, where a photographed code usually is.
export function photoRegions(w, h) {
  const short = Math.min(w, h)
  const side = Math.max(1, Math.min(short, Math.round(short * 0.7 / 100) * 100 || short))
  const xs = [...new Set([Math.round((w - side) / 2), 0, w - side])]
  const ys = [...new Set([Math.round((h - side) / 2), Math.round((h - side) / 4),
    Math.round(3 * (h - side) / 4), 0, h - side])]
  return ys.flatMap(y => xs.map(x => ({ x, y, side })))
}

async function photoImage(file) {
  // Some browsers expose createImageBitmap but cannot decode a particular photo with it.
  if (typeof createImageBitmap === 'function') {
    try { return { image: await createImageBitmap(file), release: null } } catch { /* try img */ }
  }
  if (typeof document === 'undefined') throw new Error('photo-worker-unsupported')
  const url = URL.createObjectURL(file)
  try {
    const image = await new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('bad image'))
      img.src = url
    })
    return { image, release: () => URL.revokeObjectURL(url) }
  } catch (e) { URL.revokeObjectURL(url); throw e }
}

// Draw a whole photo or a crop at a bounded size. Large phone photos can contain
// tens of millions of pixels, while a QR usually needs far fewer for the first pass.
function photoPixels(image, canvas, x, y, width, height, max) {
  const scale = Math.min(1, max / Math.max(width, height))
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale))
  canvas.width = w; canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(image, x, y, width, height, 0, 0, w, h)
  return ctx.getImageData(0, 0, w, h)
}

// A picked File → { value, fmt } | null. Try small, likely views first and
// reserve the expensive second decoder and overlapping crops for difficult photos.
export async function importCodeFromImageWeb(file, { deadline = Infinity } = {}) {
  if (!file) return null
  checkDeadline(deadline)
  const { image, release } = await photoImage(file)
  try {
    checkDeadline(deadline)
    const w = image.naturalWidth || image.width, h = image.naturalHeight || image.height
    if (!w || !h) return null
    const crop = makeCanvas()
    const jsQR = await loadJsQr()
    const qr = (pixels, inversionAttempts = 'dontInvert') => {
      const hit = jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts })
      return hit?.data ? { value: hit.data, fmt: 'qrcode' } : null
    }
    const small = photoPixels(image, crop, 0, 0, w, h, 768)
    const detector = nativeDetector()
    if (detector) {
      try {
        const found = (await detector.detect(crop))?.find(x => x.rawValue)
        if (found) return { value: found.rawValue, fmt: normalizeFmt(found.format) || 'qrcode' }
      } catch { /* continue with the local readers */ }
    }
    let hit = qr(small)
    if (hit) return hit
    // Screens photographed by a phone can contain fine moiré patterns. A
    // slightly larger view or the second reader often recovers them directly.
    checkDeadline(deadline)
    const medium = photoPixels(image, crop, 0, 0, w, h, 960)
    hit = qr(medium)
    if (hit) return hit
    const { decodeQrFallback } = await import('./qr-fallback.js')
    for (const pixels of [small, medium]) {
      checkDeadline(deadline)
      const value = await decodeQrFallback(pixels)
      if (value) return { value, fmt: 'qrcode' }
    }
    const regions = photoRegions(w, h)
    // A code photographed up close is usually centered. Preserve more detail
    // here before trying a full-resolution search.
    const center = regions[0]
    checkDeadline(deadline)
    const middle = photoPixels(image, crop, center.x, center.y, center.side, center.side, 900)
    hit = qr(middle)
    if (hit) return hit
    // Check nearby areas before invoking the slower perspective reader.
    for (const { x, y, side } of regions.slice(1, 4)) {
      checkDeadline(deadline)
      hit = qr(photoPixels(image, crop, x, y, side, side, 850))
      if (hit) return hit
    }
    checkDeadline(deadline)
    const full = photoPixels(image, crop, 0, 0, w, h, 1400)
    hit = qr(full, 'attemptBoth')
    if (hit) return hit
    const barcode = decodeBarcodeImage(full)
    if (barcode) return barcode
    // The alternate reader helps with perspective and logos. Run it on the
    // center before expanding to all regions.
    checkDeadline(deadline)
    for (const pixels of [middle, full]) {
      checkDeadline(deadline)
      const value = await decodeQrFallback(pixels)
      if (value) return { value, fmt: 'qrcode' }
    }
    for (const { x, y, side } of regions.slice(4)) {
      checkDeadline(deadline)
      hit = qr(photoPixels(image, crop, x, y, side, side, 850))
      if (hit) return hit
      await new Promise(resolve => setTimeout(resolve, 0))
    }
    return null
  } finally {
    if (image.close) image.close()
    release?.()
  }
}

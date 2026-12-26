import { afterEach, expect, it, vi } from 'vitest'
import { generate } from 'lean-qr'
import { importCodeFromImageWeb } from './scan-web.js'

// A small canvas substitute for testing the actual photo passes with QR pixels.
let draws
class PixelCanvas {
  constructor() { this.width = 1; this.height = 1 }
  getContext() {
    let pixels
    return {
      drawImage: (image, sx, sy, sw, sh, dx, dy, w, h) => {
        draws.push([w, h])
        const data = new Uint8ClampedArray(w * h * 4)
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          const src = (Math.floor(sy + y * sh / h) * image.width + Math.floor(sx + x * sw / w)) * 4
          data.set(image.data.subarray(src, src + 4), (y * w + x) * 4)
        }
        pixels = { data, width: w, height: h }
      },
      getImageData: () => pixels
    }
  }
}
afterEach(() => vi.unstubAllGlobals())

it('reads a clear phone photo on the first small pass', async () => {
  draws = []
  const value = 'liftio://machine/test-123'
  const qr = generate(value), scale = 12
  const width = 1800, height = 1400
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  const x0 = Math.floor((width - qr.size * scale) / 2)
  const y0 = Math.floor((height - qr.size * scale) / 2)
  for (let y = 0; y < qr.size * scale; y++) for (let x = 0; x < qr.size * scale; x++) {
    if (!qr.get(Math.floor(x / scale), Math.floor(y / scale))) continue
    const i = ((y0 + y) * width + x0 + x) * 4
    data[i] = data[i + 1] = data[i + 2] = 0
  }
  vi.stubGlobal('OffscreenCanvas', PixelCanvas)
  vi.stubGlobal('createImageBitmap', async () => ({ width, height, data }))
  expect(await importCodeFromImageWeb({})).toEqual({ value, fmt: 'qrcode' })
  expect(draws).toEqual([[768, 597]])
})

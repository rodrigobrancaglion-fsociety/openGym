import { beforeEach, afterEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn(), remove: vi.fn(), fallback: vi.fn() }))
vi.mock('./mobile.js', () => ({ MOBILE: true }))
vi.mock('./channel.js', () => ({ nativeScanner: async () => true }))
vi.mock('@capacitor-mlkit/barcode-scanning', () => ({ BarcodeScanner: { readBarcodesFromImage: mocks.read } }))
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Cache: 'CACHE' },
  Filesystem: { writeFile: mocks.write, deleteFile: mocks.remove }
}))
vi.mock('./photo-worker-client.js', () => ({ importPhoto: mocks.fallback }))
import { importCodeFromImage } from './scan.js'

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('FileReader', class {
    readAsDataURL() { this.result = 'data:image/heic;base64,YQ=='; this.onload() }
  })
  mocks.write.mockResolvedValue({ uri: 'cache://photo.heic' })
  mocks.remove.mockResolvedValue()
})
afterEach(() => vi.unstubAllGlobals())

it('uses ML Kit first and removes the temporary file', async () => {
  mocks.read.mockResolvedValue({ barcodes: [{ rawValue: 'machine', format: 'QR_CODE' }] })
  expect(await importCodeFromImage({ name: 'photo.heic' })).toEqual({ value: 'machine', fmt: 'qrcode' })
  expect(mocks.fallback).not.toHaveBeenCalled()
  expect(mocks.remove).toHaveBeenCalledOnce()
})

it('tries the web readers when ML Kit cannot decode the photo', async () => {
  mocks.read.mockResolvedValue({ barcodes: [] })
  mocks.fallback.mockResolvedValue({ value: 'machine', fmt: 'qrcode' })
  const file = { name: 'photo.heic' }
  expect(await importCodeFromImage(file)).toEqual({ value: 'machine', fmt: 'qrcode' })
  expect(mocks.remove).toHaveBeenCalledOnce()
  expect(mocks.fallback).toHaveBeenCalledWith(file)
})

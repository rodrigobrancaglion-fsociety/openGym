import { afterEach, describe, expect, it, vi } from 'vitest'
import { importPhoto } from './photo-worker-client.js'

describe('photo decoding worker', () => {
  let worker
  const installWorker = () => {
    vi.stubGlobal('Worker', class {
      constructor() { worker = this; this.terminate = vi.fn(); this.postMessage = vi.fn() }
    })
  }
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('returns a decoded code and releases the worker', async () => {
    installWorker()
    const file = new Blob(['image'])
    const result = importPhoto(file)
    expect(worker.postMessage).toHaveBeenCalledWith(file)
    worker.onmessage({ data: { result: { value: 'machine-1', fmt: 'qrcode' } } })
    expect(await result).toEqual({ value: 'machine-1', fmt: 'qrcode' })
    expect(worker.terminate).toHaveBeenCalledOnce()
  })

  it('stops a worker that never answers', async () => {
    vi.useFakeTimers()
    installWorker()
    const result = importPhoto(new Blob(['image']))
    const rejected = expect(result).rejects.toThrow('photo-timeout')
    await vi.advanceTimersByTimeAsync(12000)
    await rejected
    expect(worker.terminate).toHaveBeenCalledOnce()
  })
})

// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { useUI } from '../store/useUI.js'
import { scanMachineSheet } from './ScanMachine.jsx'

vi.mock('../lib/platform-now.js', () => ({ platformNow: () => 'ios' }))
vi.mock('../lib/nfc.js', async importOriginal => ({
  ...await importOriginal(),
  nfcReadSupport: async () => ({ supported: false, enabled: false, mode: null }),
}))
const camera = vi.hoisted(() => vi.fn())
vi.mock('./ScanCode.jsx', () => ({ scanQrWith: camera }))

it('keeps the iOS scan chooser open when NFC is unavailable', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  useUI.setState({ sheets: [] })
  scanMachineSheet({ onExercise: () => {} })
  const sheet = useUI.getState().sheets.at(-1)
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    await act(async () => root.render(sheet.render(() => {})))
    expect(host.textContent).toContain('Read NFC tag')
    expect(host.textContent).toContain('Scan QR code')
    expect(camera).not.toHaveBeenCalled()
    act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Read NFC tag').click())
    expect(useUI.getState().toastMsg).toContain('NFC is unavailable')
    expect(camera).not.toHaveBeenCalled()
  } finally { act(() => root.unmount()) }
})

// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEF, useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import { EXDB } from './lib/exercises.ts'
import { exercisePicker } from './sheets.jsx'

const scanner = vi.hoisted(() => ({ open: vi.fn() }))
vi.mock('./components/ScanMachine.jsx', () => ({ scanMachineSheet: scanner.open }))
let root, host
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  scanner.open.mockClear()
  useUI.setState({ sheets: [], toastMsg: '' })
  useStore.setState({ S: structuredClone(DEF), user: null })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

it('opens the machine scanner from search and passes the found exercise to the picker', async () => {
  const pick = vi.fn()
  exercisePicker(pick)
  const sheet = useUI.getState().sheets.at(-1)
  act(() => root.render(sheet.render(() => {})))
  const button = host.querySelector('.picker-search button[aria-label="Scan QR code"]')
  expect(button).toBeTruthy()
  await act(async () => { button.click() })
  expect(scanner.open).toHaveBeenCalledOnce()
  const ex = EXDB[0]
  act(() => scanner.open.mock.calls[0][0].onExercise(ex.id))
  expect(scanner.open.mock.calls[0][0]).toMatchObject({ confirm: true })
  expect(pick).toHaveBeenCalledWith(ex, true)
})

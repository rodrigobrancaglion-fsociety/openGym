// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { EXDB } from '../lib/exercises.ts'
import { scanMachineSheet, linkMachineSheet } from './ScanMachine.jsx'

const scanner = vi.hoisted(() => ({ read: null }))
vi.mock('./ScanCode.jsx', () => ({
  scanQrWith: async cb => { scanner.read = cb },
  indexAddress: async () => null,
}))
let root, host
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  scanner.read = null
  useUI.setState({ sheets: [] })
  useStore.setState({ S: structuredClone(DEF) })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })
function renderSheet() {
  const sheet = useUI.getState().sheets.at(-1)
  const close = Object.assign(() => useUI.getState().closeSheet(sheet.id), {
    replace: render => useUI.getState().replaceSheet(sheet.id, render),
  })
  act(() => root.render(sheet.render(close)))
}
const button = text => [...host.querySelectorAll('button')].find(b => b.textContent === text)

it('chooses, confirms and links an unlinked code in the same sheet', async () => {
  const onExercise = vi.fn()
  scanMachineSheet({ onExercise, confirm: true, workout: true })
  await act(async () => { renderSheet() })
  await act(async () => { await scanner.read('liftio://machine/test-123') })
  renderSheet()
  act(() => button('Link to an exercise…').click())
  renderSheet()
  const ex = EXDB[0]
  act(() => host.querySelector('.item-open').click())
  renderSheet()
  expect(host.querySelector('h3').textContent).toContain('to this workout?')
  expect(useStore.getState().S.machineCodes?.[ex.id]).toBeUndefined()
  expect(onExercise).not.toHaveBeenCalled()
  expect(useUI.getState().sheets).toHaveLength(1)
  act(() => button('Link and add').click())
  expect(useStore.getState().S.machineCodes[ex.id]).toContain('t:liftio://machine/test-123')
  expect(onExercise).toHaveBeenCalledWith(ex.id)
})

it('asks before adding an already linked exercise', async () => {
  const ex = EXDB[0], onExercise = vi.fn()
  useStore.setState({ S: { ...structuredClone(DEF), machineCodes: { [ex.id]: ['t:liftio://machine/test-123'] } } })
  scanMachineSheet({ onExercise, confirm: true, workout: true })
  await act(async () => { renderSheet() })
  await act(async () => { await scanner.read('liftio://machine/test-123') })
  renderSheet()
  expect(onExercise).not.toHaveBeenCalled()
  act(() => button('Add exercise').click())
  expect(onExercise).toHaveBeenCalledWith(ex.id)
})

it('offers unlink after linking without displaying the code', async () => {
  const ex = EXDB[0]
  linkMachineSheet(ex)
  await act(async () => { renderSheet() })
  await act(async () => { await scanner.read('https://machine.example/secret') })
  renderSheet()
  expect(host.textContent).not.toContain('machine.example')
  expect(button('Scan another code on this machine')).toBeTruthy()
  expect(button('Done')).toBeUndefined()
  expect(button('Unlink').classList.contains('danger')).toBe(true)
  expect(button('Unlink').closest('.menu-group')).not.toBe(button('Scan another code on this machine').closest('.menu-group'))
  expect(useStore.getState().S.machineCodes[ex.id]).toHaveLength(1)
  act(() => button('Unlink').click())
  expect(useStore.getState().S.machineCodes[ex.id]).toBeUndefined()
})

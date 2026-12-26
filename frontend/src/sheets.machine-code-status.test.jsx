// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { DEF, useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import { EXDB } from './lib/exercises.ts'
import { exConfigSheet, exerciseDetailSheet } from './sheets.jsx'

let root, host
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const ex = EXDB[0]
  useStore.setState({ S: { ...structuredClone(DEF), machineCodes: { [ex.id]: ['t:machine-123'] } } })
  useUI.setState({ sheets: [] })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

it.each([
  ['details', ex => exerciseDetailSheet(ex)],
  ['settings', ex => exConfigSheet(ex, null, () => {})],
])('shows the linked code status in exercise %s', (_, open) => {
  open(EXDB[0])
  const sheet = useUI.getState().sheets.at(-1)
  act(() => root.render(sheet.render(() => {})))
  expect(host.querySelector('.machine-code-btn.connected')).toBeTruthy()
  expect(host.querySelector('.exercise-header-actions .fav-btn')).toBeTruthy()
})

it('unlinks from the blue icon and turns it gray', () => {
  const ex = EXDB[0]
  exerciseDetailSheet(ex)
  const detail = useUI.getState().sheets.at(-1)
  act(() => root.render(detail.render(() => {})))
  act(() => host.querySelector('.machine-code-btn').click())
  const links = useUI.getState().sheets.at(-1)
  act(() => root.render(links.render(() => {})))
  const unlink = [...host.querySelectorAll('button')].find(b => b.textContent === 'Unlink')
  expect(unlink).toBeTruthy()
  expect(unlink.classList.contains('danger')).toBe(true)
  const scan = [...host.querySelectorAll('button')].find(b => b.textContent === 'Scan another code on this machine')
  expect(unlink.closest('.menu-group')).not.toBe(scan.closest('.menu-group'))
  act(() => unlink.click())
  expect(useStore.getState().S.machineCodes[ex.id]).toBeUndefined()
  act(() => root.render(detail.render(() => {})))
  expect(host.querySelector('.machine-code-btn.connected')).toBeNull()
})

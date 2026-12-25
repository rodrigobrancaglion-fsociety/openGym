// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const mocks = vi.hoisted(() => ({ api: vi.fn(), sync: vi.fn(), navigate: vi.fn(), user: { id: 'u' }, S: null }))
vi.mock('../lib/api.js', () => ({ api: mocks.api }))
vi.mock('../store/useStore.js', () => ({ useStore: { getState: () => ({ user: mocks.user, S: mocks.S, syncNow: mocks.sync }) } }))
vi.mock('./ShareWorkout.jsx', () => ({ stravaShareCard: async () => ({ base64: '/9j/', type: 'image/jpeg' }) }))
vi.mock('react-router-dom', () => ({ useNavigate: () => mocks.navigate, useLocation: () => ({ pathname: '/workout' }) }))
vi.mock('../lib/nav.js', () => ({ onSheetEntry: () => true }))
import TrainingShareSheet from './TrainingShareSheet.jsx'

let host, root
beforeEach(() => {
  vi.resetAllMocks()
  mocks.user = { id: 'u' }
  mocks.S = null
  mocks.sync.mockResolvedValue({})
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })
const mount = async () => {
  await act(async () => { root.render(<TrainingShareSheet workout={{ id: 'w1', name: 'Push', d: '2020-01-01' }} close={() => {}} />) })
}
const button = label => [...host.querySelectorAll('button')].find(b => b.textContent.trim() === label)
const click = async el => { await act(async () => { el.click() }) }

it('shows connected brands and re-sends directly', async () => {
  let state = 'sent'
  mocks.api.mockImplementation(async (path, opts) => {
    if (opts?.method === 'POST') { state = 'queued'; return { state } }
    return { connections: [
      { id: 's', provider: 'strava', eligible: true, state },
      { id: 'i', provider: 'intervals-icu', eligible: true, state: 'unknown' },
    ] }
  })
  await mount()
  expect(host.querySelectorAll('img.brand-icon')).toHaveLength(2)
  expect(host.textContent).toContain('Intervals.icu')
  await click(button('Re-send'))
  expect(host.textContent).not.toContain('duplicate')
  expect(mocks.api.mock.calls.filter(([, o]) => o?.method === 'POST')).toHaveLength(1)
  expect(JSON.parse(mocks.api.mock.calls.find(([, o]) => o?.method === 'POST')[1].body))
    .toEqual({ workoutId: 'w1', connectionId: 's', force: true })
})

it('lists connections even when the workout has not synced', async () => {
  mocks.sync.mockResolvedValue({ offline: true })
  mocks.api.mockImplementation(async path => {
    if (path === '/api/integrations') return { connections: [
      { id: 's', provider: 'strava', status: 'connected' },
      { id: 'i', provider: 'intervals-icu', status: 'connected' },
    ] }
    throw new Error('Workout unavailable')
  })
  await mount()
  expect(host.textContent).toContain('Strava')
  expect(host.textContent).toContain('Intervals.icu')
  expect(mocks.sync).not.toHaveBeenCalled()
  await click(button('Send'))
  expect(host.querySelector('[role="alert"]')).toBeTruthy()
  expect(mocks.api.mock.calls.some(([, o]) => o?.method === 'POST')).toBe(false)
})

it('opens integration settings from the share sheet', async () => {
  mocks.api.mockResolvedValue({ connections: [] })
  await mount()
  await click(button('Connect training apps'))
  expect(mocks.navigate).toHaveBeenCalledWith('/settings/integrations?section=training', { replace: true })
})

it('keeps the other training app button enabled while one send is starting', async () => {
  let release
  mocks.sync.mockImplementation(() => new Promise(resolve => { release = resolve }))
  mocks.api.mockResolvedValue({ connections: [
    { id: 's', provider: 'strava', eligible: true, state: 'unknown' },
    { id: 'i', provider: 'intervals-icu', eligible: true, state: 'unknown' },
  ] })
  await mount()
  await click([...host.querySelectorAll('button')].find(b => b.textContent.trim() === 'Send'))
  const sends = [...host.querySelectorAll('button')].filter(b => b.textContent.trim() === 'Send')
  expect(sends[0].disabled).toBe(true)
  expect(sends[1].disabled).toBe(false)
  await act(async () => { release({ offline: true }) })
})

it.each(['unknown', 'sent'])('includes the Strava card when sending a %s workout', async state => {
  mocks.S = { modules: { motivation: true } }
  mocks.api.mockImplementation(async (path, opts) => opts?.method === 'POST' ? { state: 'queued' }
    : { connections: [{ id: 's', provider: 'strava', eligible: true, state }] })
  await mount()
  await click(button(state === 'sent' ? 'Re-send' : 'Send'))
  const post = mocks.api.mock.calls.find(([, o]) => o?.method === 'POST')
  expect(post[0]).toBe('/api/integrations/workout')
  expect(JSON.parse(post[1].body)).toMatchObject({
    force: state === 'sent', stravaCard: { base64: '/9j/', type: 'image/jpeg' },
  })
})

it('keeps Sending visible while refreshing the delivery status', async () => {
  vi.useFakeTimers()
  let release, checks = 0
  mocks.api.mockImplementation(async path => {
    if (path === '/api/integrations') return { connections: [{ id: 's', provider: 'strava' }] }
    if (++checks > 1) return new Promise(resolve => { release = resolve })
    return { connections: [{ id: 's', state: 'queued', eligible: true }] }
  })
  try {
    await mount()
    expect(button('Sending…')).toBeTruthy()
    await act(async () => { vi.advanceTimersByTime(3000); await Promise.resolve() })
    expect(button('Sending…')).toBeTruthy()
    expect(button('Send')).toBeFalsy()
    await act(async () => { release({ connections: [{ id: 's', state: 'sent', eligible: true }] }) })
    expect(button('Re-send')).toBeTruthy()
  } finally { vi.useRealTimers() }
})

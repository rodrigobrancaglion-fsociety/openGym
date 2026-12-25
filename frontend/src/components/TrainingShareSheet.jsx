import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { api } from '../lib/api.js'
import { t } from '../lib/i18n.js'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { onSheetEntry } from '../lib/nav.js'
import { CARD } from '../lib/integrations.js'
import { legacySyncKey } from '../lib/workout-date.ts'
import { isOn } from '../lib/modules.js'
import Icon from './Icon.jsx'
import { Button } from './ui.jsx'

// Connections can be shown even when the workout has not reached the server yet.
export default function TrainingShareSheet({ workout, close }) {
  const navigate = useNavigate()
  const location = useLocation()
  const openingSettings = useRef(false)
  const [rows, setRows] = useState(null)
  const [error, setError] = useState('')
  const [busyRows, setBusyRows] = useState({})
  const alive = useRef(true)
  const loadVersion = useRef(0)
  const id = String(workout.id ?? legacySyncKey(workout))
  const statusUrl = '/api/integrations/workout?workoutId=' + encodeURIComponent(id)

  const load = useCallback(async () => {
    const version = ++loadVersion.current
    const current = () => alive.current && version === loadVersion.current
    try {
      const r = await api('/api/integrations')
      const connections = (r.connections || []).filter(c => ['strava', 'intervals-icu'].includes(c.provider))
      try {
        const status = await api('/api/integrations/workout?workoutId=' + encodeURIComponent(id))
        const byId = new Map((status.connections || []).map(c => [c.id, c]))
        if (current()) setRows(connections.map(c => ({ ...c, ...byId.get(c.id) })))
      } catch {
        // Keep the last known delivery state while a status request is unavailable.
        if (current()) setRows(prev => connections.map(c => ({ ...prev?.find(p => p.id === c.id), ...c })))
      }
    } catch {
      if (current()) setError(t('Could not load training apps. Try again.'))
    }
  }, [id])
  useEffect(() => {
    alive.current = true
    load()
    return () => { alive.current = false }
  }, [load])
  // Closing a sheet can rewind its history entry. Wait until the router has
  // committed the destination so that the sheet cannot rewind the navigation.
  useEffect(() => {
    if (openingSettings.current && location.pathname === '/settings/integrations') {
      openingSettings.current = false
      useUI.getState().closeAll()
    }
  }, [location.pathname, close])
  const waiting = rows?.some(r => r.state === 'queued')
  useEffect(() => {
    if (!waiting) return
    const timer = setInterval(load, 3000)
    return () => clearInterval(timer)
  }, [waiting, load])

  const renderCard = async () => {
    const state = useStore.getState().S
    if (state && isOn(state, 'motivation') && state.modules?.integrations !== false) {
      try {
        const { stravaShareCard } = await import('./ShareWorkout.jsx')
        return await stravaShareCard(workout, state) || { reason: 'render' }
      } catch { return { reason: 'render' } }
    }
  }
  const upload = async (row, force = false) => {
    const stravaCard = row.provider === 'strava' ? await renderCard() : undefined
    await api('/api/integrations/workout', { method: 'POST', body: JSON.stringify({ workoutId: id, connectionId: row.id, force, stravaCard }) })
    await load()
  }
  const act = async row => {
    setBusyRows(prev => ({ ...prev, [row.id]: true })); setError('')
    try {
      const sync = await useStore.getState().syncNow()
      if (sync?.offline || sync?.auth || sync?.held || sync?.pending || sync?.lastError) {
        setError(t('Sync this workout to your server first.')); return
      }
      const result = await api(statusUrl)
      const current = result.connections?.find(c => c.id === row.id)
      if (!current) { await load(); return }
      setRows(prev => prev?.map(c => c.id === row.id ? { ...c, ...current } : c))
      if (current.paused || current.attention || !current.eligible || current.state === 'queued') return
      await upload(current, current.state === 'sent')
    } catch (e) {
      setError(e.data?.code === 'workout-missing' ? t('Sync this workout to your server first.')
        : t('Could not send this workout. Try again.'))
    } finally {
      if (alive.current) setBusyRows(prev => ({ ...prev, [row.id]: false }))
    }
  }
  return <div className="training-share">
    <h3>{t('Share training apps')}</h3>
    <p className="muted small">{workout.name} · {workout.d}</p>
    {!rows && !error && <p role="status">{t('Checking…')}</p>}
    {error && <div role="alert" className="muted">{error} <button type="button" onClick={() => { setError(''); load() }}>{t('Try again')}</button></div>}
    {rows?.length === 0 && <p className="muted">{t('No training apps connected.')}</p>}
    {!!rows?.length && <div className="list training-share-list">
      {rows.map(row => {
        const card = CARD[row.provider]
        if (!card) return null
        const unavailable = row.paused || row.attention || row.status === 'attention' || row.eligible === false
        const label = row.state === 'queued' ? t('Sending…') : row.state === 'sent' ? t('Re-send')
          : row.state === 'failed' ? t('Retry') : t('Send')
        return <div key={row.id}>
          <div className="lrow">
            <span className="lrow-i"><Icon name={card.icon} /></span>
            <span className="lrow-m"><span className="lrow-t">{card.name}</span>
              <span className="lrow-s">{row.paused || row.attention || row.status === 'attention' ? t('Check connection')
                : row.eligible === false ? t('Workout not supported') : row.state === 'sent' ? t('Sent')
                : row.state === 'failed' ? (row.message || t('Send failed')) : ''}</span></span>
            <Button disabled={unavailable || !!busyRows[row.id] || row.state === 'queued'}
              onClick={() => act(row)}>{label}</Button>
          </div>
        </div>
      })}
    </div>}
    <Button className="training-share-footer" onClick={() => {
      openingSettings.current = true
      navigate('/settings/integrations?section=training', onSheetEntry() ? { replace: true } : undefined)
    }}>{t('Connect training apps')}</Button>
  </div>
}

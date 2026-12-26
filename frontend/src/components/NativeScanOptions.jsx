import { useEffect, useRef, useState } from 'react'
import { importCodeFromImage, scanCode } from '../lib/scan.js'
import { t } from '../lib/i18n.js'
import { Button } from './ui.jsx'
import Icon from './Icon.jsx'

// Keep ML Kit for iOS camera and photo decoding. The sheet also gives people
// a way to import an existing photo without leaving the link flow.
export default function NativeScanOptions({ onFound, onCancel, onError }) {
  const file = useRef(null)
  const mounted = useRef(true)
  const busy = useRef(false)
  const [processing, setProcessing] = useState(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const camera = async () => {
    if (busy.current) return
    busy.current = true
    try {
      const code = await scanCode()
      if (!mounted.current) return
      if (code) await onFound(code)
      else onCancel()
    } catch { if (mounted.current) onError(t('Could not start the scanner')) }
    finally { busy.current = false }
  }
  const photo = async e => {
    const image = e.target.files?.[0]
    e.target.value = ''
    if (!image || busy.current) return
    busy.current = true
    setProcessing(true)
    let timer
    try {
      const code = await Promise.race([
        importCodeFromImage(image),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('photo-timeout')), 12000) })
      ])
      if (!mounted.current) return
      if (code) await onFound(code)
      else onError(t('No code found in that image'))
    } catch (error) {
      if (mounted.current) onError(error?.message === 'photo-timeout'
        ? t('Reading the photo took too long. Try a closer photo.') : t('Could not read that image'))
    } finally {
      clearTimeout(timer)
      busy.current = false
      if (mounted.current) setProcessing(false)
    }
  }
  return <>
    <h3>{t('Scan')}</h3>
    {processing ? <div className="qr-processing" role="status" aria-live="polite">
      <span className="qr-processing-icon" aria-hidden="true"><Icon name="barbell" /></span>
      <span>{t('Processing QR code…')}</span>
    </div> : <>
      <Button variant="primary" icon="qr" onClick={camera}>{t('Scan QR code')}</Button>
      <div style={{ height: 8 }} />
      <input ref={file} type="file" accept="image/*" hidden onChange={photo} />
      <Button icon="image" onClick={() => file.current?.click()}>{t('Import photo')}</Button>
    </>}
    <div style={{ height: 8 }} />
    <Button onClick={onCancel}>{t('Cancel')}</Button>
  </>
}

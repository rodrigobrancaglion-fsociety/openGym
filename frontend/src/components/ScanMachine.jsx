// Scan a machine: a QR code or NFC tag already on a gym machine. Route mode (the workout, the
// Exercises list) takes what it reads to the exercise linked to it, or links it on the spot.
// Link mode (an exercise's details) links the code it reads to that exercise. The rules for
// what may be linked and how a code is read: lib/machine-codes.js.
import { useEffect, useState } from 'react'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t } from '../lib/i18n.js'
import { exerciseNameText } from '../lib/format.ts'
import { EXIDX, canonicalExId } from '../lib/exercises.ts'
import { entryProgress } from '../lib/exercise-chips.js'
import { codeFromQr, codeFromNfc, nfcRecord, refusal, exercisesFor, link, unlink, searchHint } from '../lib/machine-codes.js'
import { pickForScan } from '../lib/machine-scan.js'
import { routeScannedText } from '../lib/scan-route.js'
import { routineIndexUrl } from '../lib/routine-index-url.js'
import { parseTagUrl } from '../lib/nfc-tags.js'
import { nfcReadSupport, readMachineTags, readMachineTagOnce } from '../lib/nfc.js'
import { platformNow } from '../lib/platform-now.js'
import { ExercisePicker, exercisePicker } from '../sheets.jsx'
import { ActionList, Row } from './ui.jsx'

const ui = () => useUI.getState()
const store = () => useStore.getState()
// The camera and openGym's own codes (components/ScanCode.jsx), loaded when a scan needs them:
// ScanCode opens this sheet the same way, so neither pulls the other into the first chunk.
const scanCode = () => import('./ScanCode.jsx')

const REFUSED = {
  own: () => t('This is an openGym code. It already has a job.'),
  'gym-card': () => t('That’s your gym membership code. It can’t be linked to an exercise.'),
  'random-uid': () => t('This tag changes its ID every time, so it can’t be linked.'),
  empty: () => t('Couldn’t read this tag. Try its QR code.'),
}

const nameOf = id => {
  const S = store().S
  return exerciseNameText(EXIDX[id] || (S.customEx || []).find(e => e && e.id === id) || { id, name: id })
}

// What a read is: openGym's own code (`own`: its route) or a machine code, the same for QR text
// and for an NFC tag (whose link record may itself be one of ours).
async function classify({ text, tag }) {
  const S = store().S
  const raw = text !== undefined ? text : nfcRecord(tag || {})?.value
  const route = typeof raw === 'string' ? routeScannedText(raw, { indexAddress: routineIndexUrl(store().config) }) : null
  const own = route && ['routine-link', 'library', 'tag'].includes(route.kind) ? route : null
  const code = text !== undefined ? codeFromQr(text) : codeFromNfc(tag)
  return { S, raw, own, code }
}

async function onRead(input, { mode, ex, onExercise, live, ownStickers, confirm, workout }, sheet) {
  const { S, raw, own, code } = await classify(input)
  // Keep the scanner's history entry while showing the next step. Closing and reopening
  // between steps races the browser's asynchronous history.back() on iOS.
  const show = sheet?.replace || (render => { sheet?.(); return ui().openSheet(render) })
  const leave = () => sheet?.()
  const found = id => {
    if (confirm) show(close => <ConfirmExercise id={id} close={close} onExercise={onExercise} workout={workout} />)
    else { leave(); onExercise(id) }
  }
  if (mode === 'link') {
    const why = refusal(S, code, { own: !!own })
    if (why) { leave(); ui().toast(REFUSED[why]()); return }
    return linkTo(ex, code, show)
  }
  if (own) {
    const sticker = own.kind === 'tag' ? parseTagUrl(own.url) : null
    if (sticker?.kind === 'exercise' && !ownStickers) {
      // The sticker's exercise, if this profile has it (a deleted own one it no longer does).
      const id = canonicalExId(sticker.id)
      if (EXIDX[id] || (S.customEx || []).some(e => e && e.id === id)) found(id)
      else { leave(); ui().toast(t('This sticker is for an exercise you don’t have.')) }
    } else { leave(); await (await scanCode()).handleScannedText(raw, { indexAddress: routineIndexUrl(store().config) }) }
    return
  }
  const why = refusal(S, code)
  if (why) { leave(); ui().toast(REFUSED[why]()); return }
  const ids = exercisesFor(S, code)
  if (!ids.length) { show(close => <Unlinked code={code} close={close} onExercise={onExercise} confirm={confirm} workout={workout} />); return }
  const id = pickForScan(live, ids)
  if (id) found(id)
  else show(close => <Which ids={ids} live={live} close={close} onExercise={confirm ? found : onExercise} keepOpen={confirm} />)
}

const openUnlinked = (code, onExercise) => ui().openSheet(close => <Unlinked code={code} close={close} onExercise={onExercise} />)

function ConfirmExercise({ id, close, onExercise, workout, code }) {
  const name = nameOf(id)
  const accept = () => {
    if (code) {
      store().update(s => { link(s, id, code) })
      ui().toast(t('Linked to {0}', name))
    }
    close()
    onExercise(id)
  }
  return <>
    <h3>{workout ? t('Add {0} to this workout?', name) : t('Use {0}?', name)}</h3>
    {code && <p className="small muted">{t('This code will be linked to the exercise.')}</p>}
    <ActionList items={[
      { icon: 'check', accent: true, onClick: accept, label: code
        ? workout ? t('Link and add') : t('Link exercise')
        : workout ? t('Add exercise') : t('Use exercise') },
      { icon: 'chevronLeft', label: t('Cancel'), onClick: close },
    ]} />
  </>
}

function Unlinked({ code, close, onExercise, confirm, workout }) {
  const go = () => {
    // Keep the scanner's sheet entry while choosing and confirming the exercise.
    // Closing it and immediately opening another picker races browser history on iOS.
    if (close.replace) {
      close.replace(next => <ExercisePicker title={t('Link to an exercise…')} query={searchHint(code)}
        hideScan close={next} onPick={ex => next.replace(last =>
          <ConfirmExercise id={ex.id} code={code} close={last} onExercise={onExercise} workout={confirm && workout} />)} />)
      return
    }
    close()
    const picker = exercisePicker(ex => {
      picker.close()
      store().update(s => { link(s, ex.id, code) })
      onExercise(ex.id)
    }, { query: searchHint(code) })
  }
  return <>
    <h3>{t('Scan a machine')}</h3>
    <div className="small muted" style={{ margin: '4px 0 10px' }}>{t('This code isn’t linked yet.')}</div>
    <ActionList items={[
      { icon: 'link', label: t('Link to an exercise…'), accent: true, onClick: go },
      { icon: 'chevronLeft', label: t('Cancel'), onClick: close },
    ]} />
  </>
}

function Which({ ids, live, close, onExercise, keepOpen }) {
  const entries = live?.entries || []
  const state = id => { const mine = entries.filter(x => canonicalExId(x.id) === canonicalExId(id)); return !mine.length ? 'absent' : mine.every(e => entryProgress(e) === 'done') ? 'done' : 'open' }
  const rank = { open: 0, done: 1, absent: 2 }
  const sorted = [...ids].sort((a, b) => rank[state(a)] - rank[state(b)])
  return <>
    <h3>{t('Which exercise?')}</h3>
    <ActionList items={sorted.map(id => ({ icon: state(id) === 'done' ? 'check' : 'dumbbell', label: nameOf(id),
      onClick: () => { if (!keepOpen) close(); onExercise(id) } })).concat([{ icon: 'chevronLeft', label: t('Cancel'), onClick: close }])} />
  </>
}

function linkTo(ex, code, show = render => ui().openSheet(render)) {
  const others = exercisesFor(store().S, code).filter(id => id !== ex.id)
  const finish = only => {
    store().update(s => { link(s, ex.id, code, { insteadOf: only ? others : [] }) })
    ui().toast(t('Linked to {0}', exerciseNameText(ex)))
    show(close => <>
      <h3>{t('Linked to {0}', exerciseNameText(ex))}</h3>
      <ActionList items={[
        { icon: 'qr', label: t('Scan another code on this machine'), accent: true, onClick: () => linkMachineSheet(ex, close) },
      ]} />
      <ActionList items={[
        { icon: 'trash', label: t('Unlink'), danger: true, onClick: () => {
          store().update(s => { unlink(s, ex.id, code) })
          ui().toast(t('Code removed'))
          close()
        } },
      ]} />
    </>)
  }
  if (!others.length) { finish(false); return }
  show(close => <>
    <h3>{t('This code also opens {0}.', others.map(nameOf).join(', '))}</h3>
    <ActionList items={[
      { icon: 'check', label: t('Open both'), accent: true, onClick: () => finish(false) },
      { icon: 'check', label: t('Only {0}', exerciseNameText(ex)), onClick: () => finish(true) },
      { icon: 'chevronLeft', label: t('Cancel'), onClick: close },
    ]} />
  </>)
}

function ScanMachine({ close, ...ctx }) {
  const [nfc, setNfc] = useState(null)
  const [failed, setFailed] = useState(null) // the reader did not start: writeErrorCode's code
  const read = async input => {
    try { await onRead(input, ctx, close) }
    catch { ui().toast(t('Could not start the scanner')) }
  }
  const camera = async () => {
    if (!close.replace) close()
    const scanner = await scanCode()
    scanner.scanQrWith(text => read({ text }),
      { replaceSheet: close.replace, onCancel: close, offerPhoto: true })
  }
  const ios = platformNow() === 'ios'
  const mode = ios && nfc ? 'button' : nfc?.supported && nfc.enabled ? nfc.mode : null

  useEffect(() => {
    let gone = false
    nfcReadSupport().then(r => { if (!gone) setNfc(r || { supported: false }) }).catch(() => { if (!gone) setNfc({ supported: false }) })
    return () => { gone = true }
  }, [])
  // Without NFC the camera is the only way in: straight to it.
  useEffect(() => { if (nfc && !mode) camera() }, [nfc]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (mode !== 'hold' || failed) return undefined
    return readMachineTags(tag => read({ tag }), setFailed)
  }, [mode, failed]) // eslint-disable-line react-hooks/exhaustive-deps

  const readOnce = async () => {
    if (!nfc?.supported || !nfc.enabled) {
      ui().toast(t('NFC is unavailable in this iOS build. Use a QR code instead.'))
      return
    }
    try {
      const tag = await readMachineTagOnce({ alert: t('Hold the top of your iPhone near the sticker.') })
      if (tag) read({ tag })
    } catch { ui().toast(REFUSED.empty()) }
  }
  if (!nfc) return <h3>{t('Scan a machine')}</h3>
  return <>
    <h3>{t('Scan a machine')}</h3>
    {mode === 'hold' && failed && <>
      <div className="small" role="alert" style={{ color: 'var(--red)', margin: '4px 0 12px' }}>{failed === 'denied' ? t('openGym isn’t allowed to use NFC here.')
        : failed === 'disabled' ? t('NFC is off. Turn it on in your phone’s settings and try again.') : REFUSED.empty()}</div>
      <ActionList items={[{ icon: 'nfc', label: t('Try again'), onClick: () => setFailed(null) }]} />
    </>}
    {mode === 'hold' && !failed && <div className="small muted" style={{ margin: '4px 0 12px' }}>{t('Hold your phone to the machine’s NFC tag, or scan its QR code.')}</div>}
    {mode && <ActionList items={[
      ...(mode === 'button' ? [{ icon: 'nfc', label: t('Read NFC tag'), accent: true, onClick: readOnce }] : []),
      { icon: 'qr', label: t('Scan QR code'), accent: mode === 'hold', onClick: camera },
      { icon: 'chevronLeft', label: t('Cancel'), onClick: close },
    ]} />}
  </>
}

/**
 * Route mode. `onExercise(id)` is told which exercise the machine is; `live` is the workout in
 * progress. `ownStickers`: openGym's own exercise stickers do what a tap on one does (Plan's scan).
 */
export const scanMachineSheet = ({ onExercise, live = null, ownStickers = false, confirm = false, workout = false }) =>
  ui().openSheet(close => <ScanMachine mode="route" onExercise={onExercise} live={live} ownStickers={ownStickers} confirm={confirm} workout={workout} close={close} />)

/** The "Which exercise?" chooser on its own, for a machine code read outside the sheet (Plan's camera scan). */
export const whichExerciseSheet = ({ ids, live = null, onExercise }) =>
  ui().openSheet(close => <Which ids={ids} live={live} close={close} onExercise={onExercise} />)

/**
 * "This code isn't linked yet" for a machine code read outside the sheet (Plan's camera scan on a
 * device without NFC): refused codes are said, any other is offered for linking.
 */
export function unlinkedCodeSheet({ code, onExercise }) {
  const why = refusal(store().S, code)
  if (why) { ui().toast(REFUSED[why]()); return }
  openUnlinked(code, onExercise)
}

/** Link mode: read one code and link it to `ex`. */
export const linkMachineSheet = (ex, replace) => {
  const render = close => <ScanMachine mode="link" ex={ex} close={close} />
  if (replace?.replace) return replace.replace(render)
  if (replace) { replace(); return ui().openSheet(render) }
  return ui().openSheet(render)
}

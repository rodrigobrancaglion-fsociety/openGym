/* The outbox: every delivery an integration owes (a webhook POST now, a Strava upload later) is a
 * job here first, written to DATA_DIR/integrations/outbox.json before anything is sent, so a
 * restart or a host reset in the middle neither loses it nor sends it twice.
 *
 *   idempotency  Each job has a key ("webhook:<connection>:workout.finished:<workout id>"). A key
 *                that is queued, or was delivered in the last DONE_KEEP_MS, is not queued again:
 *                the same workout pushed by two devices, a sync retried after a 409, a backup
 *                restored over the profile, all end in one delivery.
 *   retries      A failure the far side may get over (a timeout, a 5xx, a 429) is tried again after
 *                backoffDelay(attempt): 30 s doubling to at most 6 h, give or take a quarter
 *                (jitter, so a receiver that was down is not hit by every job at the same second),
 *                eight tries over about an hour.
 *                A Retry-After the receiver sent wins when it is longer. After MAX_ATTEMPTS, or at
 *                once for a refusal that will never change (a 4xx), the job moves to `failed`,
 *                where the app's Retry button can bring it back.
 *   rate limit   Token buckets per provider and per connection (rateOf), so one profile's burst
 *                cannot hammer a receiver or use up a provider's quota for everyone. A job that
 *                finds no token waits for one without spending an attempt.
 *
 * Bounded: MAX_JOBS in all, MAX_PER_USER per profile, FAILED_MAX failures kept. `now` and `random`
 * are injectable so the tests can walk the clock. */
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { atomicWrite } from '../durable.js';
import { providerId, deliveryKey } from './provider-ids.js';

export const MAX_ATTEMPTS = 8;
export const BASE_MS = 30_000;
export const CAP_MS = 6 * 3600_000;
export const RETRY_AFTER_CAP_MS = 6 * 3600_000;
export const DONE_KEEP_MS = 45 * 86400_000;
export const DONE_MAX = 20_000;
export const MAX_JOBS = 5_000;
export const MAX_PER_USER = 200;
export const FAILED_MAX = 200;
export const PAYLOAD_MAX = 64 * 1024;

/** How long to wait before attempt `attempt + 1`, after `attempt` failures (1-based). */
export function backoffDelay(attempt, random = Math.random) {
  const raw = Math.min(CAP_MS, BASE_MS * 2 ** Math.max(0, attempt - 1));
  return Math.round(raw * (0.75 + 0.5 * random()));
}

/** Token buckets: `take(key, { capacity, refillMs })` answers 0 (go) or the ms until a token. */
export function createBuckets({ now = Date.now, maxKeys = 5000 } = {}) {
  const m = new Map();
  return {
    take(key, { capacity, refillMs }) {
      const t = now();
      let b = m.get(key);
      if (!b) {
        if (m.size >= maxKeys) m.delete(m.keys().next().value);
        b = { tokens: capacity, at: t };
      }
      // refillMs is the time one token takes to come back.
      b.tokens = Math.min(capacity, b.tokens + (t - b.at) / refillMs);
      b.at = t;
      m.delete(key); m.set(key, b);
      if (b.tokens >= 1) { b.tokens -= 1; return 0; }
      return Math.ceil((1 - b.tokens) * refillMs);
    },
    reset: () => m.clear(),
  };
}

const okKey = k => typeof k === 'string' && k.length > 0 && k.length <= 200;

export function createOutbox({ file, deliver, rateOf = () => [], onSettled = () => {}, now = Date.now, random = Math.random, concurrency = 2 }) {
  let st = { jobs: [], done: {}, failed: [], trainingReceipts: {} };
  let migrated = false;
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (d && typeof d === 'object') {
      st.jobs = Array.isArray(d.jobs) ? d.jobs.filter(j => j && okKey(j.key)).slice(0, MAX_JOBS) : [];
      st.done = d.done && typeof d.done === 'object' && !Array.isArray(d.done) ? d.done : {};
      st.failed = Array.isArray(d.failed) ? d.failed.filter(j => j && okKey(j.key)).slice(-FAILED_MAX) : [];
      st.trainingReceipts = d.trainingReceipts && typeof d.trainingReceipts === 'object' && !Array.isArray(d.trainingReceipts) ? d.trainingReceipts : {};
    }
  } catch (e) { if (e.code !== 'ENOENT') console.error('integrations: outbox unreadable, starting empty', e.message); }
  for (const job of [...st.jobs, ...st.failed]) {
    const provider = providerId(job.provider), key = deliveryKey(job.key);
    if (provider !== job.provider || key !== job.key) {
      job.provider = provider;
      job.key = key;
      migrated = true;
    }
  }
  // Older structured uploads did not retain the upload id. Retrying them would
  // submit the file again while Strava may still be processing the first one.
  const uncertain = st.jobs.filter(j => j.provider === 'strava' && j.ev === 'workout.finished'
    && !j.uploadId && (j.stravaUploadStarted || j.attempts > 0 || j.running));
  if (uncertain.length) {
    st.jobs = st.jobs.filter(j => !uncertain.includes(j));
    st.failed = [...st.failed, ...uncertain.map(j => ({ ...j, running: false, failedAt: now(),
      msg: 'Previous Strava upload was not confirmed. Check Strava before retrying.' }))].slice(-FAILED_MAX);
    migrated = true;
  }
  for (const key of Object.keys(st.done)) {
    const next = deliveryKey(key);
    if (next !== key) {
      st.done[next] = Math.max(st.done[next] || 0, st.done[key]);
      delete st.done[key];
      migrated = true;
    }
  }
  // Recover recent training receipts from the older, expiring deduplication index.
  for (const [key, at] of Object.entries(st.done)) {
    const [provider, uid, conn, event] = key.split(':');
    const base = key.split(':manual:')[0];
    if (['strava', 'intervals-icu'].includes(provider) && event === 'workout.finished') {
      if (!st.trainingReceipts[base] || st.trainingReceipts[base].at < at) st.trainingReceipts[base] = { at, uid, conn };
    }
  }
  // A job that was being sent when the process stopped is due again: at-least-once, and the
  // receiver gets the same delivery id to tell (docs/INTEGRATIONS.md).
  for (const j of st.jobs) delete j.running;

  const buckets = createBuckets({ now });
  const preparations = new Map();
  let timer = null, kick = null, running = false, poke = null; // poke: wakes a pass that waits on a slow job

  function prune() {
    const cut = now() - DONE_KEEP_MS;
    let keys = Object.keys(st.done).filter(k => st.done[k] >= cut);
    if (keys.length > DONE_MAX) keys = keys.sort((a, b) => st.done[a] - st.done[b]).slice(-DONE_MAX);
    if (keys.length !== Object.keys(st.done).length) st.done = Object.fromEntries(keys.map(k => [k, st.done[k]]));
  }
  function persist(required = false) {
    prune();
    try { atomicWrite(file, JSON.stringify(st), 0o600); }
    catch (e) {
      console.error('integrations: could not save the outbox', e.message);
      if (required) throw e;
    }
  }
  const soon = () => {
    if (kick || !timer) return;
    kick = setTimeout(() => { kick = null; run(); }, 20);
    kick.unref?.();
  };

  /** 'queued', 'duplicate' or 'full'. */
  function enqueue(job) {
    if (!okKey(job?.key)) throw new Error('job key required');
    if (st.done[job.key] || st.trainingReceipts[job.key] || st.jobs.some(j => j.key === job.key) || st.failed.some(j => j.key === job.key)) return 'duplicate';
    if (st.jobs.length >= MAX_JOBS || st.jobs.filter(j => j.uid === job.uid).length >= MAX_PER_USER) return 'full';
    const body = JSON.stringify(job.payload ?? null);
    if (body.length > PAYLOAD_MAX) return 'full';
    st.jobs.push({
      id: job.id, key: job.key, uid: job.uid, conn: job.conn, provider: job.provider, ev: job.ev,
      payload: job.payload ?? null, attempts: 0, createdAt: now(), nextAt: now(),
      ...(job.stravaResendId ? { stravaResendId: job.stravaResendId } : {}),
      ...(job.stravaCheckExisting ? { stravaCheckExisting: true, stravaActivityId: job.stravaActivityId } : {}),
    });
    persist();
    soon(); poke?.();
    return 'queued';
  }

  async function runOne(j) {
    // Rate limits first: no token is a wait, not a failure.
    for (const r of rateOf(j)) {
      const wait = buckets.take(r.key, r);
      if (wait > 0) { j.nextAt = now() + wait; return true; }  // held: nothing sent, nothing to save yet
    }
    j.running = true;
    let res;
    try { res = await deliver(j); }
    catch (e) { res = { ok: false, retry: true, msg: e?.message || 'delivery failed' }; }
    delete j.running;
    if (!st.jobs.includes(j)) return;                  // dropped meanwhile (disconnected)
    // Not now, and not a failure either (a paused connection): later, without spending an attempt.
    if (res?.defer) { j.nextAt = now() + res.defer; return; }
    j.attempts += 1;
    if (res?.ok) {
      st.jobs = st.jobs.filter(x => x !== j);
      const skipped = ['strava', 'intervals-icu'].includes(j.provider) && res.status === 0;
      if (!skipped) st.done[j.key] = now();
      if (!skipped && ['strava', 'intervals-icu'].includes(j.provider) && j.ev === 'workout.finished') {
        st.trainingReceipts[j.key.split(':manual:')[0]] = { at: now(), uid: j.uid, conn: j.conn,
          ...(j.provider === 'strava' && res.activityId ? { activityId: res.activityId } : {}) };
      }
      onSettled(j, res, { final: true });
      return;
    }
    const final = !res?.retry || j.attempts >= MAX_ATTEMPTS;
    if (final) {
      st.jobs = st.jobs.filter(x => x !== j);
      st.failed = [...st.failed, { ...j, failedAt: now(), failureCode: res?.code, msg: String(res?.msg || '').slice(0, 160) }].slice(-FAILED_MAX);
    } else {
      const after = Math.min(RETRY_AFTER_CAP_MS, Math.max(0, res.retryAfterMs || 0));
      j.nextAt = now() + Math.max(backoffDelay(j.attempts, random), after);
    }
    onSettled(j, res, { final });
  }

  /** Send what is due. One pass at a time; resolves when the pass is over. A slot frees as soon
   * as its job ends, and a profile holds one slot at a time: a receiver that never answers makes
   * that profile wait on itself, not everyone else. Oldest due job first; a job comes round again
   * in the same pass only once it was rescheduled and is due (a retry behind a long pass). */
  async function run() {
    if (running) { poke?.(); return; }  // a pass waiting on a slow job looks again for what came due
    running = true;
    try {
      const tried = new WeakMap(), busy = new Set(), flight = new Set();   // weak: a finished job is let go mid-pass
      for (;;) {
        while (flight.size < concurrency) {
          let j = null;
          for (const x of st.jobs) {
            if (x.running || busy.has(x.uid) || x.nextAt > now() || x.nextAt <= tried.get(x)) continue;
            if (!j || x.nextAt < j.nextAt) j = x;
          }
          if (!j) break;
          tried.set(j, now()); busy.add(j.uid);
          const p = runOne(j)
            .catch(e => console.error('integrations: outbox job failed', e?.message))
            .then(held => { busy.delete(j.uid); flight.delete(p); if (!held) persist(); poke?.(); }); // a pass can last long: save as each delivery ends
          flight.add(p);
        }
        if (!flight.size) break;
        // Woken by a delivery ending or by poke(); racing the pending deliveries again on every wake
        // stacked a reaction on each of them per timer tick while one hung.
        await new Promise(r => { poke = r; });
      }
    } finally { running = false; }
  }

  if (migrated) persist();
  return {
    enqueue,
    run,
    // Include explicit re-sends in the same logical workout's delivery status.
    workoutStatus(key) {
      const matches = k => k === key || k.startsWith(key + ':manual:');
      const pending = st.jobs.find(j => matches(j.key));
      if (pending) return { state: 'queued' };
      const failed = st.failed.filter(j => matches(j.key)).sort((a, b) => b.failedAt - a.failedAt)[0];
      const sent = Object.entries(st.done).filter(([k]) => matches(k)).sort((a, b) => b[1] - a[1])[0];
      if (st.trainingReceipts[key] && (!sent || st.trainingReceipts[key].at > sent[1])) {
        if (failed && failed.failedAt >= st.trainingReceipts[key].at) return { state: 'failed', message: failed.msg };
        return { state: 'sent', at: st.trainingReceipts[key].at };
      }
      if (failed && (!sent || failed.failedAt >= sent[1])) return { state: 'failed', message: failed.msg };
      return sent ? { state: 'sent', at: sent[1] } : { state: 'unknown' };
    },
    trainingReceipt(key) { return st.trainingReceipts[key] ? { ...st.trainingReceipts[key] } : null; },
    retryWorkout(key, stravaCard = null) {
      const back = st.failed.filter(j => j.key === key || j.key.startsWith(key + ':manual:'));
      if (!back.length) return 0;
      st.failed = st.failed.filter(j => !back.includes(j));
      for (const j of back) {
        const w = j.payload?.data?.workout;
        if (j.provider === 'strava' && w && stravaCard) {
          delete w.stravaPhoto; delete w.stravaPhotoType; delete w.stravaPhotoOmitted;
          Object.assign(w, stravaCard);
          if (w.stravaPhoto && JSON.stringify(j.payload).length > PAYLOAD_MAX) {
            delete w.stravaPhoto; delete w.stravaPhotoType; w.stravaPhotoOmitted = 'outbox-size';
          }
        }
        delete j.failedAt; delete j.msg; delete j.running;
        if (j.failureCode === 'activity-deleted') {
          delete j.uploadId; delete j.stravaUploadStarted;
          j.stravaResendId = randomUUID();
          j.stravaCheckExisting = true;
        }
        delete j.failureCode;
        if (!j.uploadId) delete j.stravaUploadStarted;
        j.attempts = 0; j.nextAt = now(); st.jobs.push(j);
      }
      persist(); soon(); poke?.();
      return back.length;
    },
    // Persist the intent before POST and the id immediately after Strava accepts it.
    // A restart between those steps requires a manual check before another POST.
    saveStravaUpload(job, uploadId = null, clear = false) {
      if (!st.jobs.includes(job)) throw new Error('Upload job is no longer queued.');
      if (clear) { delete job.stravaUploadStarted; delete job.uploadId; }
      else if (uploadId != null) { job.uploadId = String(uploadId); job.stravaUploadStarted = true; }
      else job.stravaUploadStarted = true;
      persist(true);
    },
    // Save the shared preparation with each delivery for retries and restarts.
    async prepareWorkout(job, prepare, accepts = () => true) {
      if (typeof job.preparedDescription === 'string') return job.preparedDescription;
      const id = job.payload?.data?.workout?.id;
      if (!id || job.ev !== 'workout.finished') return undefined;
      const key = JSON.stringify([job.uid, id]);
      const matches = j => j.uid === job.uid && j.ev === job.ev
        && j.payload?.data?.workout?.id === id && accepts(j.provider);
      const existing = [...st.jobs, ...st.failed].find(j => matches(j) && typeof j.preparedDescription === 'string');
      if (existing) return existing.preparedDescription;
      if (!preparations.has(key)) {
        const pending = Promise.resolve().then(prepare).then(description => {
          for (const j of [...st.jobs, ...st.failed]) if (matches(j)) j.preparedDescription = description;
          persist();
          return description;
        }).finally(() => preparations.delete(key));
        preparations.set(key, pending);
      }
      return preparations.get(key);
    },
    start(everyMs = 5000) { if (!timer) { timer = setInterval(run, everyMs); timer.unref?.(); } soon(); },
    stop() { clearInterval(timer); clearTimeout(kick); timer = null; kick = null; },
    /** The connection's failed jobs, queued again from attempt 0. Answers how many. */
    retry(uid, conn) {
      const back = st.failed.filter(j => j.uid === uid && j.conn === conn);
      if (!back.length) return 0;
      st.failed = st.failed.filter(j => !back.includes(j));
      for (const j of back) {
        delete j.failedAt; delete j.msg;
        if (j.failureCode === 'activity-deleted') {
          delete j.uploadId; delete j.stravaUploadStarted;
          j.stravaResendId = randomUUID();
          j.stravaCheckExisting = true;
        }
        delete j.failureCode;
        if (!j.uploadId) delete j.stravaUploadStarted;
        st.jobs.push({ ...j, attempts: 0, nextAt: now() });
      }
      persist(); soon(); poke?.();
      return back.length;
    },
    dropConnection(uid, conn) {
      st.jobs = st.jobs.filter(j => !(j.uid === uid && j.conn === conn));
      st.failed = st.failed.filter(j => !(j.uid === uid && j.conn === conn));
      for (const k of Object.keys(st.done)) if (k.includes(':' + uid + ':' + conn + ':')) delete st.done[k];
      for (const [k, r] of Object.entries(st.trainingReceipts)) if (r.uid === uid && r.conn === conn) delete st.trainingReceipts[k];
      persist();
    },
    dropUser(uid) {
      st.jobs = st.jobs.filter(j => j.uid !== uid);
      st.failed = st.failed.filter(j => j.uid !== uid);
      for (const k of Object.keys(st.done)) if (k.includes(':' + uid + ':')) delete st.done[k];
      for (const [k, r] of Object.entries(st.trainingReceipts)) if (r.uid === uid) delete st.trainingReceipts[k];
      persist();
    },
    counts(uid, conn) {
      const mine = j => j.uid === uid && j.conn === conn;
      return { queued: st.jobs.filter(mine).length, failed: st.failed.filter(mine).length };
    },
    snapshot: () => structuredClone(st),
  };
}

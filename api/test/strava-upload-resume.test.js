import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createOutbox } from '../integrations/outbox.js';

test('Strava upload intent and id survive a restart, and legacy uncertain jobs require review', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-upload-resume-'));
  const file = path.join(dir, 'outbox.json');
  const job = { id: 'evt', key: 'strava:u:c:workout.finished:w', uid: 'u', conn: 'c',
    provider: 'strava', ev: 'workout.finished', payload: {} };
  let box;
  try {
    box = createOutbox({ file, deliver: async j => {
      box.saveStravaUpload(j);
      box.saveStravaUpload(j, '77');
      return { ok: false, retry: true };
    } });
    box.enqueue(job);
    await box.run();
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.jobs[0].uploadId, '77');
    assert.equal(saved.jobs[0].stravaUploadStarted, true);
    const reopened = createOutbox({ file, deliver: async () => { throw Error('unexpected'); } });
    assert.equal(reopened.snapshot().jobs[0].uploadId, '77');
    reopened.stop();

    delete saved.jobs[0].uploadId;
    delete saved.jobs[0].stravaUploadStarted;
    fs.writeFileSync(file, JSON.stringify(saved));
    const legacy = createOutbox({ file, deliver: async () => { throw Error('unexpected'); } });
    assert.equal(legacy.snapshot().jobs.length, 0);
    assert.equal(legacy.workoutStatus(job.key).state, 'failed');
    legacy.stop();
  } finally { box?.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

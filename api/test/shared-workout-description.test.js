import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createIntegrations } from '../integrations/index.js';
import { createOutbox } from '../integrations/outbox.js';

test('Strava and Intervals receive the same description and create one short link', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-workout-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const fetchFn = async (url, opts = {}) => {
    calls.push({ url, opts });
    const reply = (status, data) => ({ status, ok: status < 300, json: async () => data });
    if (url.endsWith('/athlete/0')) return reply(200, { id: 'i1', name: 'Test' });
    if (url.includes('/wk/')) return reply(201, { url: 'https://example.com/wk/shared' });
    if (url.includes('/oauth/token')) return reply(200, {
      access_token: 'access', refresh_token: 'refresh', expires_at: Math.floor(Date.now() / 1000) + 3600,
      athlete: { id: 1, firstname: 'Test' },
    });
    if (url.endsWith('/uploads')) return reply(201, { id: 7 });
    if (url.endsWith('/uploads/7')) return reply(200, { activity_id: 8 });
    if (url.endsWith('/activities/manual/bulk')) return reply(201, [{ id: 'i1' }]);
    if (url.endsWith('/activity/i1')) return reply(200, {});
    throw new Error('Unexpected request');
  };
  const hub = createIntegrations({ dataDir: dir, secret: 's'.repeat(64), fetchFn, env: {
    INTEGRATIONS: 'strava,intervals-icu-personal', STRAVA_CLIENT_ID: '1', STRAVA_CLIENT_SECRET: 'secret',
    INTERVALS_API_KEY: 'key', INTERVALS_PERSONAL_PROFILE_ID: 'u1', CLOUDFLARE_SHORTLINK_KEY: 'link-key',
  } });
  const url = hub.oauthStart('u1', 'strava', 'https://example.com/callback');
  const { connection } = await hub.oauthFinish({ state: new URL(url).searchParams.get('state'),
    code: 'code', scope: 'read,activity:read,activity:write' }, 'u1');
  hub.update('u1', connection.id, { strength: true });
  await hub.connect('u1', 'intervals-icu-personal', { athleteId: 'i1', apiKey: 'key' });
  const now = Date.now();
  const workout = { id: 'w1', name: 'Push', start: now - 3600000, end: now,
    entries: [{ id: '0025', sets: [{ w: 60, r: 8, rpe: 8, done: true }] }] };
  assert.equal(hub.onStateWrite('u1', { workouts: [] }, { unit: 'kg', workouts: [workout] }), 2);
  await hub._outbox().run();
  assert.equal(calls.filter(c => c.url.includes('/wk/')).length, 1);
  const strava = calls.find(c => c.url.endsWith('/uploads')).opts.body.get('description');
  const intervals = JSON.parse(calls.find(c => c.url.endsWith('/activities/manual/bulk')).opts.body)[0];
  assert.equal(strava, intervals.description);
  assert.match(strava, /https:\/\/example.com\/wk\/shared/);
  assert.deepEqual(JSON.parse(calls.find(c => c.url.endsWith('/activity/i1')).opts.body), {
    description: strava, icu_rpe: 8,
  });
});

test('prepared text survives an outbox restart and is reused for another destination', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-outbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const options = { file: path.join(dir, 'outbox.json'), deliver: async () => ({ ok: true }) };
  const box = createOutbox(options);
  for (const provider of ['strava', 'intervals-icu-personal']) {
    box.enqueue({ id: provider, key: provider, uid: 'u1', conn: provider, provider,
      ev: 'workout.finished', payload: { data: { workout: { id: 'w1' } } } });
  }
  const [a, b] = box.snapshot().jobs;
  assert.equal(await box.prepareWorkout(a, async () => 'shared text'), 'shared text');
  const restarted = createOutbox(options);
  const job = restarted.snapshot().jobs[1];
  assert.equal(await restarted.prepareWorkout(job, async () => { throw new Error('prepared twice'); }), 'shared text');
});

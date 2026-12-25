import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createIntegrations } from '../integrations/index.js';
import { stravaProvider } from '../integrations/providers/strava.js';

test('historical workouts can be shared individually, with durable deduplication and explicit re-send', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-share-'));
  const uploads = [];
  const fetchFn = async (url, opts = {}) => {
    if (url.endsWith('/athlete/0')) return Response.json({ id: 'i1', name: 'Athlete' });
    if (url.includes('/activities/manual/bulk')) {
      uploads.push(JSON.parse(opts.body));
      return Response.json([{ id: 'activity-1' }]);
    }
    if (url.includes('/activity/activity-1')) return Response.json({});
    throw new Error('Unexpected request: ' + url);
  };
  const options = { dataDir: dir, secret: 'b'.repeat(64), env: { INTEGRATIONS: 'intervals-icu' }, fetchFn };
  const hub = createIntegrations(options);
  try {
    const { connection } = await hub.connect('u1', 'intervals-icu', { athleteId: 'i1', apiKey: 'secret' });
    const doc = { unit: 'kg', workouts: [{ id: 'old', name: 'Push', d: '2020-01-01',
      start: Date.parse('2020-01-01T10:00:00Z'), end: Date.parse('2020-01-01T11:00:00Z'),
      entries: [{ id: '0025', sets: [{ w: 60, r: 8, done: true }] }] }] };
    const send = force => hub.workoutSharing('u1', doc, 'old', { connectionId: connection.id, force });
    assert.equal(hub.workoutSharing('u1', doc, 'old')[0].state, 'unknown');
    const legacy = { ...doc.workouts[0], id: undefined };
    const legacyKey = `${legacy.d}|${legacy.start}`;
    assert.equal(hub.workoutSharing('u1', { workouts: [legacy] }, legacyKey)[0].eligible, true);
    assert.throws(() => hub.workoutSharing('u1', { workouts: [legacy] }, 'undefined'), e => e.code === 'workout-missing');
    assert.throws(() => hub.workoutSharing('u2', doc, 'old', { connectionId: connection.id }), e => e.status === 404);
    assert.throws(() => hub.workoutSharing('u1', doc, 'missing'), e => e.code === 'workout-missing');
    assert.equal(send().state, 'queued');
    assert.equal(send().state, 'queued');
    await hub._outbox().run();
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0][0].external_id, 'opengym-old');
    assert.equal(uploads[0][0].start_date_local.slice(0, 10), '2020-01-01');
    assert.equal(send().state, 'sent');
    assert.equal(uploads.length, 1);
    assert.equal(send(true).state, 'queued');
    await hub._outbox().run();
    assert.equal(uploads.length, 2);
    const reopened = createIntegrations(options);
    assert.equal(reopened.workoutSharing('u1', doc, 'old')[0].state, 'sent');
    reopened.stop();
  } finally { hub.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a deleted Strava activity does not disable the connection and can be retried', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-strava-share-'));
  let posts = 0;
  const externalIds = [];
  let photoPuts = 0;
  let activityDeleted = false;
  const fetchFn = async (url, opts = {}) => {
    if (url.endsWith('/uploads') && opts.method === 'POST') {
      externalIds.push(opts.body.get('external_id'));
      return Response.json({ id: ++posts });
    }
    if (url.endsWith('/uploads/1')) return Response.json({ status: 'The created activity has been deleted.' });
    if (url.endsWith('/uploads/2')) return Response.json({ activity_id: 123 });
    if (url.endsWith('/uploads/3')) return Response.json({ activity_id: 123 });
    if (url.endsWith('/activities/123')) return activityDeleted
      ? new Response(null, { status: 404 }) : Response.json({ id: 123 });
    if (url.includes('/athlete/activities?')) return Response.json([]);
    if (url.endsWith('/activities/123/upload_media')) return Response.json({ media_metadata: [{ uri: 'https://storage.example/photo', method: 'PUT' }] });
    if (url === 'https://storage.example/photo' && opts.method === 'PUT') { photoPuts++; return new Response(null, { status: 200 }); }
    throw new Error('Unexpected request: ' + url);
  };
  const hub = createIntegrations({ dataDir: dir, secret: 'b'.repeat(64),
    env: { INTEGRATIONS: 'strava', STRAVA_CLIENT_ID: 'test', STRAVA_CLIENT_SECRET: 'test' }, fetchFn });
  try {
    const store = hub._store();
    const id = 'c_test';
    store.add('u1', { id, provider: 'strava', label: 'Strava', events: ['workout.finished'],
      info: { strength: 'on' }, secrets: {
        access: store.seal('u1', id, 'access', 'token'),
        expires: store.seal('u1', id, 'expires', String(Date.now() + 3600000)),
        betaAccess: store.seal('u1', id, 'betaAccess', 'beta-token'),
        betaExpires: store.seal('u1', id, 'betaExpires', String(Date.now() + 3600000)),
      } });
    const doc = { unit: 'kg', workouts: [{ id: 'w1', name: 'Push', d: '2026-12-25',
      start: Date.now() - 600000, end: Date.now(),
      entries: [{ id: '0025', sets: [{ w: 60, r: 8, done: true }] }] }] };
    const status = () => hub.workoutSharing('u1', doc, 'w1')[0];
    const stravaCard = { base64: Buffer.from([255, 216, 255, 224]).toString('base64'), type: 'image/jpeg' };
    const send = (force = false) => hub.workoutSharing('u1', doc, 'w1', { connectionId: id, force, stravaCard });
    send();
    await hub._outbox().run();
    assert.equal(status().state, 'failed');
    assert.equal(status().attention, false);
    // Older persisted connection errors must also be usable without reconnecting.
    store.update('u1', id, r => { r.status = 'attention'; });
    assert.equal(status().attention, false);
    send();
    await hub._outbox().run();
    assert.equal(status().state, 'sent');
    assert.equal(posts, 2);
    assert.equal(externalIds[0], 'openGym_w1');
    assert.match(externalIds[1], /^openGym_w1_[0-9a-f-]+$/);
    assert.equal(photoPuts, 1);
    send(true);
    await hub._outbox().run();
    assert.equal(status().state, 'sent');
    assert.equal(posts, 2, 'an existing Strava activity is not uploaded again');
    activityDeleted = true;
    send(true);
    await hub._outbox().run();
    assert.equal(status().state, 'sent');
    assert.equal(posts, 3);
    assert.equal(photoPuts, 2, 'retry and re-send both attach the card');
    assert.match(externalIds[2], /^openGym_w1_[0-9a-f-]+$/);
    assert.notEqual(externalIds[2], externalIds[1], 'each explicit re-send has a new external ID');
  } finally { hub.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a legacy Strava receipt checks external IDs before creating an activity', async () => {
  const calls = [];
  const provider = stravaProvider({ env: {}, fetchFn: async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET' });
    if (url.includes('/athlete/activities?')) return Response.json([
      { id: 123, external_id: 'openGym_w1_12345678-1234-1234-1234-123456789abc' },
    ]);
    if (url.endsWith('/activities/123')) return Response.json({ id: 123, total_photo_count: 1 });
    throw new Error('Unexpected request');
  } });
  const result = await provider.deliver({ stravaCheckExisting: true, payload: { data: { workout: {
    id: 'w1', startedAt: '2026-12-25T10:00:00Z', exercises: [{ sets: [{ reps: 8 }] }],
  } } } }, name => name === 'access' ? 'token' : String(Date.now() + 3600000), { info: { strength: 'on' } });
  assert.equal(result.activityId, 123);
  assert.equal(result.duplicate, true);
  assert.ok(calls.every(c => c.method === 'GET'));
});

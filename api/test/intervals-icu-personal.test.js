import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createIntegrations } from '../integrations/index.js';
import { intervalsActivity } from '../integrations/providers/intervals-icu-personal.js';
import { createStore } from '../integrations/store.js';
import { createOutbox } from '../integrations/outbox.js';

test('renames saved connections and queued deliveries without losing their state', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'intervals-migration-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const connectionFile = path.join(dir, 'u-u1.json');
  fs.writeFileSync(connectionFile, JSON.stringify({ connections: [
    { id: 'c1', provider: 'intervals-personal', label: 'Intervals', events: ['workout.finished'] },
  ] }));
  const store = createStore({ dir, key: Buffer.alloc(32) });
  assert.equal(store.get('u1', 'c1').provider, 'intervals-icu-personal');
  assert.equal(JSON.parse(fs.readFileSync(connectionFile)).connections[0].provider, 'intervals-icu-personal');

  const file = path.join(dir, 'outbox.json');
  fs.writeFileSync(file, JSON.stringify({
    jobs: [{ provider: 'intervals-personal', key: 'intervals-personal:u1:c1:workout.finished:w1' }],
    failed: [], done: { 'intervals-personal:u1:c1:workout.finished:w0': Date.now() },
  }));
  const box = createOutbox({ file, deliver: async () => ({ ok: true }) });
  assert.equal(box.snapshot().jobs[0].provider, 'intervals-icu-personal');
  assert.equal(box.snapshot().jobs[0].key, 'intervals-icu-personal:u1:c1:workout.finished:w1');
  assert.ok(box.snapshot().done['intervals-icu-personal:u1:c1:workout.finished:w0']);
});

test('personal upload is restricted to the selected profile and sends structured sets', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'intervals-icu-personal-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const hub = createIntegrations({ dataDir: dir, secret: 's'.repeat(64),
    env: { INTEGRATIONS: 'intervals-icu-personal', INTERVALS_API_KEY: 'private-key', INTERVALS_PERSONAL_PROFILE_ID: 'u1' },
    fetchFn: async (url, opts) => { calls.push({ url, opts }); return { ok: true, status: 201, json: async () => [{ id: 'a1' }] }; },
  });
  assert.deepEqual(hub.describe('u2').providers, []);
  assert.throws(() => hub.connect('u2', 'intervals-icu-personal', {}), e => e.status === 404);
  const { connection } = hub.connect('u1', 'intervals-icu-personal', {});
  assert.equal(JSON.stringify(hub.describe('u1')).includes('private-key'), false);
  const workout = { id: 'w1', name: 'Push', start: Date.now() - 3600000, end: Date.now(),
    entries: [{ id: '0001', sets: [{ w: 100, r: 8, done: true }, { w: 50, r: 10, done: true, phase: 'warmup' }] }] };
  assert.equal(hub.onStateWrite('u2', { workouts: [] }, { workouts: [workout] }), 0);
  assert.equal(hub.onStateWrite('u1', { workouts: [] }, { unit: 'lb', workouts: [workout] }), 1);
  await hub._outbox().run();
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /activities\/manual\/bulk$/);
  assert.equal(calls[0].opts.headers.Authorization, 'Basic ' + Buffer.from('API_KEY:private-key').toString('base64'));
  const [activity] = JSON.parse(calls[0].opts.body);
  assert.equal(activity.strength.exercises[0].sets[0].kg, 45.359);
  assert.equal(activity.strength.exercises[0].sets[1].type, 'warmup');
  assert.equal(activity.external_id, 'opengym-w1');
  assert.match(activity.description, /Logged with openGym/);
  assert.equal(calls[1].opts.method, 'PUT');
  assert.deepEqual(JSON.parse(calls[1].opts.body), { description: activity.description });
  assert.equal(hub.describe('u1').connections[0].id, connection.id);
  assert.equal(intervalsActivity({ id: 'x', startedAt: '2026-01-01T00:00:00Z', exercises: [] }), null);
});

test('strength names, shared description and working-set RPE are sent without Feel', () => {
  const a = intervalsActivity({ id: 'w', startedAt: '2026-01-01T10:00:00Z', unit: 'kg', exercises: [
    { id: 'x', name: 'dumbbell glute dominant step up', sets: [
      { reps: 10, weight: 45, rpe: 7 }, { reps: 10, weight: 45, rpe: 9 },
      { reps: 10, weight: 20, rpe: 2, warmup: true }, { reps: 10, weight: 45 },
    ] },
  ] });
  assert.equal(a.strength.exercises[0].name, 'Dumbbell Glute Dominant Step Up');
  assert.equal(a.icu_rpe, 8);
  assert.equal('perceived_exertion' in a, false);
  assert.equal('feel' in a, false);
  assert.match(a.description, /Dumbbell Glute Dominant Step Up\nSet 1: 45 kg x 10/);
  assert.equal('icu_rpe' in intervalsActivity({ id: 'w', startedAt: '2026-01-01T10:00:00Z',
    exercises: [{ name: 'Squat', sets: [{ reps: 5 }] }] }), false);
});

test('catalogue muscle labels are converted to accepted Intervals names', () => {
  const a = intervalsActivity({ id: 'w', startedAt: '2026-01-01T10:00:00Z',
    exercises: [{ id: '0001', name: 'Sit-up', sets: [{ reps: 10, weight: 0 }] }] });
  assert.equal(a.strength.exercises[0].category, 'abs');
  assert.deepEqual(a.strength.exercises[0].muscles, ['abs']);
});

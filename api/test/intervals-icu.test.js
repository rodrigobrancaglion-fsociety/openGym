import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createIntegrations, enabledIds } from '../integrations/index.js';
import { intervalsActivity } from '../integrations/providers/intervals-icu.js';
import { createStore } from '../integrations/store.js';
import { createOutbox } from '../integrations/outbox.js';

for (const legacy of ['intervals-personal', 'intervals-icu-personal']) {
  test(`renames ${legacy} connections and deliveries without losing their state`, t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'intervals-migration-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const connectionFile = path.join(dir, 'u-u1.json');
    fs.writeFileSync(connectionFile, JSON.stringify({ connections: [
      { id: 'c1', provider: legacy, label: 'Intervals', events: ['workout.finished'] },
    ] }));
    const store = createStore({ dir, key: Buffer.alloc(32) });
    assert.equal(store.get('u1', 'c1').provider, 'intervals-icu');
    assert.equal(JSON.parse(fs.readFileSync(connectionFile)).connections[0].provider, 'intervals-icu');

    const file = path.join(dir, 'outbox.json');
    fs.writeFileSync(file, JSON.stringify({
      jobs: [{ provider: legacy, key: legacy + ":u1:c1:workout.finished:w1" }],
      failed: [], done: { [legacy + ':u1:c1:workout.finished:w0']: Date.now() },
    }));
    const box = createOutbox({ file, deliver: async () => ({ ok: true }) });
    assert.equal(box.snapshot().jobs[0].provider, 'intervals-icu');
    assert.equal(box.snapshot().jobs[0].key, 'intervals-icu:u1:c1:workout.finished:w1');
    assert.ok(box.snapshot().done['intervals-icu:u1:c1:workout.finished:w0']);
  });
}

test('legacy environment IDs resolve to the current integration', () => {
  assert.deepEqual(enabledIds({ INTEGRATIONS: 'intervals-personal,intervals-icu-personal,intervals-icu' }, ['intervals-icu']), ['intervals-icu']);
});

test('connections verify identity, isolate keys and route each workout to its owner', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'intervals-icu-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const hub = createIntegrations({ dataDir: dir, secret: 's'.repeat(64),
    env: { INTEGRATIONS: 'intervals-icu' },
    fetchFn: async (url, opts) => {
      const auth = opts.headers.Authorization;
      calls.push({ url, opts, auth });
      const reply = (status, data) => ({ ok: status < 300, status, json: async () => data });
      if (url.endsWith('/athlete/0')) {
        if (auth === 'Basic ' + Buffer.from('API_KEY:key1').toString('base64')) return reply(200, { id: 'i1', name: 'Athlete One' });
        if (auth === 'Basic ' + Buffer.from('API_KEY:key2').toString('base64')) return reply(200, { id: 'i2', name: 'Athlete Two' });
        return reply(401, {});
      }
      return url.endsWith('/activities/manual/bulk') ? reply(201, [{ id: 'a1' }]) : reply(200, {});
    },
  });
  const provider = 'intervals-icu';
  assert.equal(hub.describe('u2').providers[0].id, provider);
  await assert.rejects(hub.connect('u1', provider, { athleteId: 'i2', apiKey: 'key1' }), e => e.code === 'mismatch');
  await assert.rejects(hub.verify('u1', provider, { athleteId: 'i1', apiKey: 'bad' }), e => e.code === 'key');
  assert.deepEqual(await hub.verify('u1', provider, { athleteId: 'i1', apiKey: 'key1' }), { athleteId: 'i1', athlete: 'Athlete One' });
  assert.equal(hub.describe('u1').connections.length, 0);
  const { connection: c1 } = await hub.connect('u1', provider, { athleteId: 'i1', apiKey: 'key1' });
  await assert.rejects(hub.connect('u2', provider, { athleteId: 'i1', apiKey: 'key1' }), e => e.code === 'duplicate');
  const { connection: c2 } = await hub.connect('u2', provider, { athleteId: 'i2', apiKey: 'key2' });
  assert.equal(JSON.stringify(hub.describe('u1')).includes('key1'), false);
  assert.equal(fs.readFileSync(path.join(dir, 'integrations', 'u-u1.json'), 'utf8').includes('key1'), false);
  assert.throws(() => hub.disconnect('u2', c1.id), e => e.status === 404);
  assert.notEqual(c1.id, c2.id);
  calls.length = 0;
  const now = Date.now();
  const workout = { id: 'w1', name: 'Push', start: now - 3600000, end: now,
    entries: [{ id: '0001', sets: [{ w: 100, r: 8, done: true }] }] };
  assert.equal(hub.onStateWrite('u1', { workouts: [] }, { unit: 'kg', workouts: [workout] }), 1);
  assert.equal(hub.onStateWrite('u2', { workouts: [] }, { unit: 'kg', workouts: [{ ...workout, id: 'w2' }] }), 1);
  await hub._outbox().run();
  const uploads = calls.filter(c => c.url.endsWith('/activities/manual/bulk'));
  assert.equal(uploads.length, 2);
  assert.deepEqual(new Set(uploads.map(c => c.auth)), new Set(['key1', 'key2'].map(k => 'Basic ' + Buffer.from('API_KEY:' + k).toString('base64'))));
  assert.equal(JSON.parse(uploads[0].opts.body)[0].external_id.startsWith('opengym-w'), true);
  hub.disconnect('u1', c1.id);
  assert.equal(hub.describe('u1').connections.length, 0);
  assert.equal(hub.describe('u2').connections.length, 1);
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

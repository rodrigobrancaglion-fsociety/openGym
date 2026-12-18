import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { buildRoutineBundle } from '../integrations/share/routine-bundle.js';
import { encodePayload } from '../integrations/share/cloudflare-shortlinks.js';

const payload = {
  id: 'w1', name: 'Push Day', unit: 'kg',
  exercises: [
    { id: '0739', name: 'Sled 45° Leg Press', sets: [{ reps: 10, weight: 40 }, { reps: 11, weight: 60 }] },
    { id: 'cardio1', name: 'Walk Elliptical', sets: [{ minutes: 10 }] },
    { id: 'chest', name: 'Chest Dip', sets: [{ reps: 8, weight: 0, warmup: true }, { reps: 10, weight: 12.5 }] },
  ],
};

test('builds the routine shape the app reads', () => {
  const b = buildRoutineBundle(payload, { from: 'Rodrigo' });
  assert.equal(b.opengym_plan, 1);
  assert.equal(b.name, 'Push Day');
  assert.equal(b.unit, 'kg');
  assert.equal(b.from, 'Rodrigo');
  assert.equal(b.routines.length, 1);
  assert.equal(b.routines[0].name, 'Push Day');
});

test('strength exercises keep sets, reps and weight; warm-ups are left out', () => {
  const ex = buildRoutineBundle(payload).routines[0].ex;
  assert.deepEqual(ex[0], { id: '0739', mode: 'reps', sets: 2, reps: 10, weight: 40 });
  assert.deepEqual(ex[2], { id: 'chest', mode: 'reps', sets: 1, reps: 10, weight: 12.5 });
});

test('cardio keeps its minutes', () => {
  const ex = buildRoutineBundle(payload).routines[0].ex;
  assert.deepEqual(ex[1], { id: 'cardio1', mode: 'cardio', sets: 1, min: 10 });
});

test('no weight key when the weight is zero; no name key without a sender', () => {
  const b = buildRoutineBundle({ id: 'x', name: 'x', exercises: [{ id: 'a', sets: [{ reps: 5, weight: 0 }] }] });
  assert.equal(b.routines[0].ex[0].weight, undefined);
  assert.equal(b.from, undefined);
});

test('unit is lb only when asked; any other value is kg', () => {
  assert.equal(buildRoutineBundle(payload, { unit: 'lb' }).unit, 'lb');
  assert.equal(buildRoutineBundle(payload, { unit: 'xyz' }).unit, 'kg');
});

test('the encoded payload decodes back to the same bundle', () => {
  const b = buildRoutineBundle(payload, { from: 'Rodrigo' });
  const p = encodePayload(b);
  const back = JSON.parse(zlib.inflateRawSync(Buffer.from(p.slice(4).replace(/-/g, '+').replace(/_/g, '/'), 'base64')).toString('utf8'));
  assert.deepEqual(back, b);
});

test('a workout with no exercises still gives a valid, empty routine', () => {
  const b = buildRoutineBundle({ id: 'e', name: 'Empty', exercises: [] });
  assert.deepEqual(b.routines[0].ex, []);
  assert.equal(b.opengym_plan, 1);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { stravaExerciseType, strengthJson, descriptionFor, deliverStructuredWorkout, localIso } from '../integrations/providers/strava-workout-structured.js';

const workout = {
  id: 'w1', name: 'Leg+ Day', startedAt: '2026-12-08T14:33:51.000Z', durationMin: 2, unit: 'kg',
  exercises: [
    { id: '2287', name: 'Sled 45° Leg Press', sets: [{ reps: 10, weight: 40 }, { reps: 11, weight: 60 }] },
    { id: '2141', name: 'Walk Elliptical Cross Trainer', sets: [{ minutes: 10 }] },
    { name: 'Mystery Machine', sets: [{ reps: 8, weight: 20 }, { reps: 9, weight: 20, warmup: true }] },
  ],
};

test('catalogue IDs use the explicit Strava map, unknown exercises use a generic fallback', () => {
  assert.equal(stravaExerciseType({ id: '2287', name: 'Sled 45° Leg Press' }), 'MACHINE_LEG_PRESS');
  assert.equal(stravaExerciseType({ id: '0046', name: 'Sled Hack Squat' }), 'MACHINE_HACK_SQUAT');
  assert.equal(stravaExerciseType({ id: '1760', name: 'Kettlebell Goblet Squat' }), 'GOBLET_SQUAT');
  assert.equal(stravaExerciseType({ id: '0968', name: 'Cable Biceps Curl' }), 'BARBELL_BICEPS_CURL');
  assert.equal(stravaExerciseType({ name: 'Mystery Machine' }), 'TOTAL_BODY_GENERIC');
});

test('strengthJson follows the Strava strength format', () => {
  const j = strengthJson(workout, { utcOffsetSec: 3600 });
  assert.equal(j.version, '1.0');
  assert.equal(j.start_time, '2026-12-08T14:33:51.000Z');
  assert.equal(j.utc_offset, 3600);
  assert.equal(j.elapsed_time, 120);
  assert.deepEqual(j.creator, { name: 'openGym' });
  assert.equal(j.sets.length, 4);                       // warm-up de 'Mystery Machine' fica de fora
  assert.deepEqual(j.sets[0], { exercise_type: 'MACHINE_LEG_PRESS', repetitions: 10, weight: 40 });
  assert.deepEqual(j.sets[2], { exercise_type: 'CARDIO_GENERIC', duration: 600 });
});

test('pounds are converted to kilograms in the JSON', () => {
  const j = strengthJson({ ...workout, unit: 'lb', exercises: [{ name: 'Sled 45° Leg Press', sets: [{ reps: 10, weight: 100 }] }] });
  assert.equal(j.sets[0].weight, 45.36);
});

test('strengthJson refuses a workout with no sets', () => {
  assert.throws(() => strengthJson({ startedAt: '2026-12-08T14:00:00Z', exercises: [] }), /sem séries/);
});

test('description matches the Lyfta layout', () => {
  const d = descriptionFor(workout);
  assert.match(d, /^Logged with openGym\n\n3 Exercises, 4 Sets, 1220 kg lifted/);
  assert.match(d, /Sled 45° Leg Press\nSet 1: 40 kg x 10/);
});

test('description does not include sharer name (name goes in bundle, not description)', () => {
  const w = { ...workout, sharerName: 'Rodrigo' };
  const d = descriptionFor(w);
  assert.match(d, /^Logged with openGym\n\n3 Exercises, 4 Sets, 1220 kg lifted/);
  assert.ok(!d.includes('From Rodrigo'), 'sharer name should not be in Strava description');
});

test('localIso writes local time with its offset', () => {
  assert.equal(localIso(Date.UTC(2026, 11, 8, 14, 33, 51), 3600), '2026-12-08T15:33:51+01:00');
});

function fakeFetch(steps) {
  const calls = [];
  const fetchFn = async (url, opts) => {
    calls.push({ url, method: opts.method, body: opts.body });
    const step = steps.shift();
    return { status: step.status, json: async () => step.body };
  };
  return { fetchFn, calls };
}

test('deliverStructuredWorkout uploads, polls and returns the activity id', async () => {
  const { fetchFn, calls } = fakeFetch([
    { status: 201, body: { id: 77 } },
    { status: 200, body: { id: 77, error: null, activity_id: null } },
    { status: 200, body: { id: 77, error: null, activity_id: 991 } },
  ]);
  const r = await deliverStructuredWorkout(workout, { getToken: async () => 'tok', fetchFn, sleep: async () => {}, workoutId: 'w1', name: 'Leg+ Day' });
  assert.equal(r.ok, true);
  assert.equal(r.activityId, 991);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, 'https://www.strava.com/api/v3/uploads');
  assert.equal(calls[1].url, 'https://www.strava.com/api/v3/uploads/77');
  assert.equal(calls[0].body.get('name'), 'Leg+ Day', 'the activity title stays the workout name');
  assert.equal(calls[0].body.get('external_id'), 'openGym_w1');
  assert.deepEqual(JSON.parse(await calls[0].body.get('file').text()).creator, { name: 'openGym' });
  assert.equal(calls.length, 3);
});

test('deliverStructuredWorkout treats a duplicate as success', async () => {
  const { fetchFn } = fakeFetch([
    { status: 201, body: { id: 5 } },
    { status: 200, body: { id: 5, error: 'x.json duplicate of activity 4242', activity_id: null } },
  ]);
  const r = await deliverStructuredWorkout(workout, { getToken: async () => 'tok', fetchFn, sleep: async () => {} });
  assert.equal(r.ok, true);
  assert.equal(r.activityId, 4242);
  assert.equal(r.duplicate, true);
});

test('deliverStructuredWorkout asks to reconnect when there is no token', async () => {
  const r = await deliverStructuredWorkout(workout, { getToken: async () => null, fetchFn: async () => { throw new Error('no'); } });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'reconnect');
});

test('deliverStructuredWorkout backs off on 429', async () => {
  const { fetchFn } = fakeFetch([{ status: 429, body: {} }]);
  const r = await deliverStructuredWorkout(workout, { getToken: async () => 'tok', fetchFn, sleep: async () => {} });
  assert.equal(r.code, 'rate');
  assert.equal(r.retry, true);
});

test('a timed-out upload resumes by polling the saved id without posting again', async () => {
  let time = 0;
  const saved = [];
  const first = fakeFetch([{ status: 201, body: { id: 77 } },
    ...Array.from({ length: 41 }, () => ({ status: 200, body: { activity_id: null } }))]);
  const pending = await deliverStructuredWorkout(workout, {
    getToken: async () => 'tok', fetchFn: first.fetchFn, now: () => time,
    sleep: async ms => { time += ms; }, saveUpload: (...args) => saved.push(args),
  });
  assert.equal(pending.retry, true);
  assert.deepEqual(saved, [[null], ['77']]);
  const second = fakeFetch([{ status: 200, body: { activity_id: 991 } }]);
  const done = await deliverStructuredWorkout(workout, {
    getToken: async () => 'tok', fetchFn: second.fetchFn, uploadId: '77',
    uploadStarted: true, sleep: async () => {},
  });
  assert.equal(done.activityId, 991);
  assert.deepEqual(second.calls.map(c => [c.method, c.url]), [['GET', 'https://www.strava.com/api/v3/uploads/77']]);
});

test('an uncertain POST is never automatically repeated', async () => {
  let posts = 0;
  const fetchFn = async () => { posts++; throw new Error('connection lost'); };
  const first = await deliverStructuredWorkout(workout, { getToken: async () => 'tok', fetchFn });
  assert.equal(first.retry, false);
  const resumed = await deliverStructuredWorkout(workout, {
    getToken: async () => 'tok', fetchFn, uploadStarted: true,
  });
  assert.equal(resumed.code, 'upload-uncertain');
  assert.equal(posts, 1);
});

test('a deleted Strava activity ends polling and requires a manual resend', async () => {
  const { fetchFn, calls } = fakeFetch([{ status: 200, body: {
    status: 'The created activity has been deleted.', error: null, activity_id: null,
  } }]);
  const r = await deliverStructuredWorkout(workout, {
    getToken: async () => 'tok', fetchFn, uploadId: '77', uploadStarted: true, sleep: async () => {},
  });
  assert.equal(r.code, 'activity-deleted');
  assert.equal(r.retry, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'GET');
});


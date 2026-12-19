import test from 'node:test';
import assert from 'node:assert/strict';
import { uploadPhoto } from '../integrations/providers/strava-workout-photo.js';

const photoBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);

test('uploadPhoto asks for a signed URL, then PUTs the bytes to it', async () => {
  const calls = [];
  const steps = [
    { status: 200, body: { media_metadata: [{ uri: 'https://strava-photo-uploads-prod.s3.example/x.jpg', method: 'PUT', header: { 'Content-Type': 'image/jpeg', Host: 'x' } }] } },
    { status: 200, body: {} },
  ];
  const fetchFn = async (url, opts) => {
    calls.push({ url, method: opts.method, headers: opts.headers, body: opts.body });
    const step = steps.shift();
    return { status: step.status, json: async () => step.body };
  };
  const r = await uploadPhoto({ token: 'tok', activityId: 77, bytes: photoBytes, fetchFn, takenAt: new Date('2026-12-09T15:00:00Z') });
  assert.equal(r.ok, true);
  assert.equal(calls[0].url, 'https://www.strava.com/api/v3/activities/77/upload_media');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers.Authorization, 'Bearer tok');
  assert.equal(calls[1].method, 'PUT');
  assert.equal(calls[1].headers.Host, undefined);
  assert.equal(calls[1].headers['Content-Type'], 'image/jpeg');
  assert.equal(calls[1].body, photoBytes);
});

test('uploadPhoto handles authorization, rate-limit and missing upload URL errors', async () => {
  const makeFetch = status => async () => ({ status, json: async () => ({}) });
  assert.equal((await uploadPhoto({ token: 'tok', activityId: 77, bytes: photoBytes, fetchFn: makeFetch(401) })).code, 'reconnect');
  const limited = await uploadPhoto({ token: 'tok', activityId: 77, bytes: photoBytes, fetchFn: makeFetch(429) });
  assert.equal(limited.code, 'rate');
  assert.equal(limited.retry, true);
  const noUrl = await uploadPhoto({ token: 'tok', activityId: 77, bytes: photoBytes, fetchFn: makeFetch(200) });
  assert.equal(noUrl.code, 'no-uri');
});

test('uploadPhoto rejects an empty photo and asks to reconnect without a token', async () => {
  await assert.rejects(uploadPhoto({ token: 'tok', activityId: 77, bytes: Buffer.alloc(0) }), /empty photo/);
  const noToken = await uploadPhoto({ token: null, activityId: 77, bytes: photoBytes, fetchFn: async () => ({}) });
  assert.equal(noToken.code, 'reconnect');
});

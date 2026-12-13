import test from 'node:test';
import assert from 'node:assert/strict';
import { uploadPhoto } from '../integrations/providers/strava_v3.js';

const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);

function fakeFetch(steps) {
  const calls = [];
  const fetchFn = async (url, opts) => {
    calls.push({ url, method: opts.method, headers: opts.headers });
    const step = steps.shift();
    return { status: step.status, ok: step.status < 300, json: async () => step.body };
  };
  return { fetchFn, calls };
}

test('uploadPhoto asks for a signed URL, then PUTs the bytes to it', async () => {
  const { fetchFn, calls } = fakeFetch([
    { status: 200, body: { media_metadata: [{ uri: 'https://strava-photo-uploads-prod.s3.example/x.jpg', method: 'PUT', header: { 'Content-Type': 'image/jpeg', Host: 'x' } }] } },
    { status: 200, body: {} },
  ]);
  const r = await uploadPhoto({ token: 'tok', activityId: 77, bytes, fetchFn, takenAt: new Date('2026-12-09T15:00:00Z') });
  assert.equal(r.ok, true);
  assert.equal(calls[0].url, 'https://www.strava.com/api/v3/activities/77/upload_media');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers.Authorization, 'Bearer tok');
  assert.equal(calls[1].method, 'PUT');
  assert.equal(calls[1].headers.Host, undefined);
  assert.equal(calls[1].headers['Content-Type'], 'image/jpeg');
});

test('uploadPhoto asks to reconnect on 401', async () => {
  const { fetchFn } = fakeFetch([{ status: 401, body: {} }]);
  const r = await uploadPhoto({ token: 'tok', activityId: 77, bytes, fetchFn });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'reconnect');
});

test('uploadPhoto backs off on 429', async () => {
  const { fetchFn } = fakeFetch([{ status: 429, body: {} }]);
  const r = await uploadPhoto({ token: 'tok', activityId: 77, bytes, fetchFn });
  assert.equal(r.code, 'rate');
  assert.equal(r.retry, true);
});

test('uploadPhoto stops when Strava gives no upload address', async () => {
  const { fetchFn } = fakeFetch([{ status: 200, body: { media_metadata: [] } }]);
  const r = await uploadPhoto({ token: 'tok', activityId: 77, bytes, fetchFn });
  assert.equal(r.code, 'no-uri');
});

test('uploadPhoto refuses an empty photo', async () => {
  await assert.rejects(uploadPhoto({ token: 'tok', activityId: 77, bytes: Buffer.alloc(0), fetchFn: async () => ({}) }), /empty photo/);
});

test('uploadPhoto without a token asks to reconnect', async () => {
  const r = await uploadPhoto({ token: null, activityId: 77, bytes, fetchFn: async () => ({}) });
  assert.equal(r.code, 'reconnect');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { encodePayload, createShortLink, shareLinkFor, SHORT_BASE } from '../integrations/share/cloudflare-shortlinks.js';

const bundle = { opengym_plan: 1, name: 'Leg+ Day', unit: 'kg', routines: [{ id: 'r1', name: 'Leg+ Day', ex: [{ id: '0739', sets: 2, reps: 10, weight: 40 }] }], names: { '0739': 'sled 45° leg press' }, from: 'Rodrigo' };

test('encodePayload is 1.d.<base64url> of deflate-raw JSON, the format the app reads', () => {
  const p = encodePayload(bundle);
  assert.match(p, /^1\.d\.[A-Za-z0-9_-]+$/);
  const back = JSON.parse(zlib.inflateRawSync(Buffer.from(p.slice(4).replace(/-/g, '+').replace(/_/g, '/'), 'base64')).toString('utf8'));
  assert.deepEqual(back, bundle);
});

test('createShortLink returns the URL from a 201 response', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push({ url, opts }); return { status: 201, json: async () => ({ url: 'https://gym.rodrigobrancaglion.dev/wk/abc12345' }) }; };
  const url = await createShortLink('1.d.x', { env: { CLOUDFLARE_SHORTLINK_KEY: 'k' }, fetchFn });
  assert.equal(url, 'https://gym.rodrigobrancaglion.dev/wk/abc12345');
  assert.equal(calls[0].url, SHORT_BASE);
  assert.equal(calls[0].opts.headers['x-opengym-key'], 'k');
});

test('createShortLink returns null without a key, on a wrong key, on a network error', async () => {
  assert.equal(await createShortLink('1.d.x', { env: {}, fetchFn: async () => ({ status: 201 }) }), null);
  assert.equal(await createShortLink('1.d.x', { env: { CLOUDFLARE_SHORTLINK_KEY: 'k' }, fetchFn: async () => ({ status: 403 }) }), null);
  assert.equal(await createShortLink('1.d.x', { env: { CLOUDFLARE_SHORTLINK_KEY: 'k' }, fetchFn: async () => { throw new Error('down'); } }), null);
});

test('shareLinkFor is null for no bundle and for a payload over the limit', async () => {
  assert.equal(await shareLinkFor(null, { env: { CLOUDFLARE_SHORTLINK_KEY: 'k' }, fetchFn: async () => ({ status: 201 }) }), null);
  const big = { opengym_plan: 1, routines: [{ name: 'x', ex: Array.from({ length: 400 }, (_, i) => ({ id: String(i), note: Math.random().toString(36).repeat(4) })) }] };
  assert.equal(await shareLinkFor(big, { env: { CLOUDFLARE_SHORTLINK_KEY: 'k' }, fetchFn: async () => ({ status: 201, json: async () => ({ url: 'x' }) }) }), null);
});

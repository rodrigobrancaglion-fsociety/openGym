/*
 * Share link for a finished workout. The app builds the bundle (lib/routine-link.js routineLinkBundle),
 * the server encodes it the same way the app does (1.d.<base64url of deflate-raw JSON>) and asks the
 * short-link Worker for a short URL. Any failure returns null, so the workout is still sent without a link.
 *
 * Needs CLOUDFLARE_SHORTLINK_KEY in .env (the same value as the Worker's OPENGYM_KEY secret).
 */
import zlib from 'node:zlib';

export const SHORT_BASE = 'https://gym.rodrigobrancaglion.dev/wk/';   // trailing slash: the route is /wk/*
export const MAX_PAYLOAD = 2000;                                      // same limit the Worker and the app use
const TIMEOUT_MS = 5000;

export function toBase64Url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The payload the app reads from a link: "1.d.<base64url>" (deflate-raw JSON). */
export function encodePayload(bundle) {
  const json = Buffer.from(JSON.stringify(bundle), 'utf8');
  return `1.d.${toBase64Url(zlib.deflateRawSync(json))}`;
}

/** Sends the payload to the Worker. Returns the short URL, or null on any problem. Never throws. */
export async function createShortLink(payload, { env = process.env, fetchFn = globalThis.fetch, timeoutMs = TIMEOUT_MS } = {}) {
  const key = env.CLOUDFLARE_SHORTLINK_KEY;
  if (!key) return null;
  try {
    const r = await fetchFn(SHORT_BASE, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-opengym-key': key },
      body: JSON.stringify({ payload }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (r.status !== 201) return null;
    const j = await r.json();
    return typeof j?.url === 'string' ? j.url : null;
  } catch {
    return null;
  }
}

/** The short share link for a bundle, or null when there is no bundle, it is too big, or the Worker fails. */
export async function shareLinkFor(bundle, opts = {}) {
  if (!bundle || typeof bundle !== 'object') return null;
  const payload = encodePayload(bundle);
  if (payload.length > MAX_PAYLOAD) return null;
  return createShortLink(payload, opts);
}

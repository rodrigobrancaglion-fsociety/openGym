// openGym short links: gym.rodrigobrancaglion.dev/wk/<code> → https://opengym.ch/r#<payload>
// The payload lives in the URL fragment; it is stored here only because the short link must carry it.
//
//   POST /wk            body: {"payload":"1.d.<base64url>"}  header: X-Opengym-Key: <secret>
//                       → 201 {"url":"https://gym.rodrigobrancaglion.dev/wk/<code>"}
//   GET  /wk/<code>     → 302 Location: https://opengym.ch/r#<payload>
//
// Secrets: OPENGYM_KEY (wrangler secret put OPENGYM_KEY). Binding: LINKS (KV namespace).

const SHORT_BASE = 'https://gym.rodrigobrancaglion.dev/wk/';
const LONG_BASE = 'https://opengym.ch/r#';
const MAX_PAYLOAD = 2000;                        // same limit as MAX_LINK in the app
const CODE_LEN = 8;
const ALPHABET = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PAYLOAD_RE = /^1\.[dj]\.[A-Za-z0-9_-]+$/;  // format "1.d.<base64url>" or "1.j.<base64url>"

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

const text = (msg, status) =>
  new Response(msg, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });

// Compare in constant time so the key cannot be guessed by timing.
function sameKey(given, expected) {
  if (typeof given !== 'string' || typeof expected !== 'string' || given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

function newCode() {
  const bytes = new Uint8Array(CODE_LEN);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return out;
}

async function create(request, env) {
  if (!env.OPENGYM_KEY || !sameKey(request.headers.get('x-opengym-key'), env.OPENGYM_KEY)) {
    return text('forbidden', 403);
  }
  let body;
  try { body = await request.json(); } catch { return text('bad json', 400); }
  const payload = typeof body?.payload === 'string' ? body.payload : '';
  if (!PAYLOAD_RE.test(payload) || payload.length > MAX_PAYLOAD) return text('bad payload', 400);

  // Retry on the rare collision so an existing link is never overwritten.
  for (let tries = 0; tries < 5; tries++) {
    const code = newCode();
    const taken = await env.LINKS.get(`c:${code}`);
    if (taken === null) {
      await env.LINKS.put(`c:${code}`, payload);
      return json({ url: SHORT_BASE + code }, 201);
    }
  }
  return text('try again', 503);
}

async function open(code, env) {
  if (!/^[A-Za-z0-9]{8}$/.test(code)) return text('not found', 404);
  const payload = await env.LINKS.get(`c:${code}`);
  if (payload === null) return text('not found', 404);
  return new Response(null, {
    status: 302,
    headers: { location: LONG_BASE + payload, 'cache-control': 'public, max-age=3600' },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // The route is gym.../wk/*, which only matches paths under /wk/, so POST /wk/ is the form to call.
    if (request.method === 'POST' && (url.pathname === '/wk' || url.pathname === '/wk/')) return create(request, env);
    if (request.method === 'GET' && url.pathname.startsWith('/wk/')) {
      return open(url.pathname.slice('/wk/'.length), env);
    }
    return text('not found', 404);
  },
};

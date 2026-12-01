// Photo manager for vicaneconstruction.com/admin
//
// Login: a 6-digit code is emailed to MAIL_TO (the only address the MAILER binding can send to),
// so only someone with that inbox can sign in. The session is an HMAC-signed cookie (SESSION_SECRET).
// Photos live in the PHOTOS KV namespace:
//   index          JSON list [{ id, caption, w, h, added }], newest first
//   img:<id>:lg    JPEG, longest side 1600 px (lightbox)
//   img:<id>:sm    JPEG, longest side 700 px (grid)

import { EmailMessage } from 'cloudflare:email';

const SESSION_DAYS = 30;
const CODE_MINUTES = 10;
const CODE_TRIES = 5;
const MAX_PHOTOS = 200;
const MAX_LG = 4 * 1024 * 1024;
const MAX_SM = 1024 * 1024;
const COOKIE = 'vc_admin';

// ---------- public: photo list + images ----------

export async function listPhotos(env) {
  const index = (await env.PHOTOS.get('index', 'json')) || [];
  return new Response(JSON.stringify(index.map(p => ({ id: p.id, caption: p.caption, w: p.w, h: p.h, added: p.added }))), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=60' },
  });
}

export async function servePhoto(request, env, ctx, id, size) {
  if (!/^[a-z0-9]{8,40}$/.test(id) || !['lg', 'sm'].includes(size)) return new Response('Not found', { status: 404 });
  // KV keeps a hot copy at each Cloudflare location for an hour; no long-lived cache, so a deleted photo is gone within the hour
  const body = await env.PHOTOS.get(`img:${id}:${size}`, { type: 'arrayBuffer', cacheTtl: 3600 });
  if (!body) return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
  return new Response(body, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=3600' } });
}

// ---------- admin API ----------

export async function adminApi(request, env, url) {
  const path = url.pathname.replace(/^\/api\/admin/, '');
  const method = request.method;

  // every admin call must come from our own pages (blocks cross-site form tricks)
  if (method !== 'GET') {
    const origin = request.headers.get('origin');
    const oh = hostOf(origin);
    const dev = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(oh);
    if (!origin || (oh !== url.host && !dev)) return json(403, { message: 'Forbidden' });
  }

  if (env.ADMIN_LIMIT) {
    const ip = request.headers.get('cf-connecting-ip') || 'unknown';
    const { success } = await env.ADMIN_LIMIT.limit({ key: ip });
    if (!success) return json(429, { message: 'Too many tries. Wait a minute and try again.' });
  }

  if (path === '/login/start' && method === 'POST') return loginStart(env);
  if (path === '/login/verify' && method === 'POST') return loginVerify(request, env);
  if (path === '/logout' && method === 'POST') return json(200, { ok: true }, clearCookie());

  // everything below needs a valid session
  if (!(await validSession(request, env))) return json(401, { message: 'Please sign in.' });

  if (path === '/me' && method === 'GET') return json(200, { ok: true });
  if (path === '/photos' && method === 'GET') return json(200, (await env.PHOTOS.get('index', 'json')) || []);
  if (path === '/photos' && method === 'POST') return upload(request, env);

  const m = path.match(/^\/photos\/([a-z0-9]{8,40})$/);
  if (m && method === 'DELETE') return remove(env, m[1]);
  if (m && method === 'PATCH') return edit(request, env, m[1]);

  return json(404, { message: 'Not found' });
}

async function loginStart(env) {
  // don't send a new code more than once every 30 s (stops someone flooding his inbox)
  const prev = await env.PHOTOS.get('login', 'json');
  if (prev && prev.exp - Date.now() > CODE_MINUTES * 60000 - 30000) return json(200, { ok: true, sentTo: maskEmail(env.MAIL_TO) });

  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
  await env.PHOTOS.put('login', JSON.stringify({ hash: await sha256(code), exp: Date.now() + CODE_MINUTES * 60000, tries: 0 }),
    { expirationTtl: CODE_MINUTES * 60 });

  const from = env.MAIL_FROM, to = env.MAIL_TO;
  const body = [
    `Your Vicane website sign-in code is:`,
    ``,
    `    ${code}`,
    ``,
    `It works for ${CODE_MINUTES} minutes. If you didn't try to sign in, ignore this email.`,
    `Nobody can sign in without this code.`,
  ].join('\r\n');
  const raw = [
    `From: "Vicane Website" <${from}>`,
    `To: <${to}>`,
    `Subject: Your sign-in code: ${code}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${crypto.randomUUID()}@${from.split('@')[1]}>`,
    `MIME-Version: 1.0`,
    `Content-Type: text/plain; charset=UTF-8`,
    ``,
    body,
    ``,
  ].join('\r\n');
  try {
    await env.MAILER.send(new EmailMessage(from, to, raw));
  } catch (err) {
    console.error('login email failed:', err.message);
    return json(502, { message: 'Could not send the code. Try again in a minute.' });
  }
  return json(200, { ok: true, sentTo: maskEmail(to) });
}

async function loginVerify(request, env) {
  let code = '';
  try { code = String((await request.json()).code || '').replace(/\D/g, ''); } catch {}
  const rec = await env.PHOTOS.get('login', 'json');
  if (!rec || Date.now() > rec.exp) return json(400, { message: 'That code expired. Send a new one.' });
  if (rec.tries >= CODE_TRIES) {
    await env.PHOTOS.delete('login');
    return json(400, { message: 'Too many wrong tries. Send a new code.' });
  }
  if (code.length !== 6 || !timingSafeEqual(await sha256(code), rec.hash)) {
    await env.PHOTOS.put('login', JSON.stringify({ ...rec, tries: rec.tries + 1 }), { expirationTtl: CODE_MINUTES * 60 });
    return json(400, { message: 'Wrong code. Check the email and try again.' });
  }
  await env.PHOTOS.delete('login'); // one use only
  const exp = Date.now() + SESSION_DAYS * 86400000;
  const token = `${exp}.${await hmac(env, String(exp))}`;
  return json(200, { ok: true }, {
    'set-cookie': `${COOKIE}=${token}; Path=/; Max-Age=${SESSION_DAYS * 86400}; HttpOnly; Secure; SameSite=Strict`,
  });
}

async function validSession(request, env) {
  if (!env.SESSION_SECRET) return false;
  const cookie = request.headers.get('cookie') || '';
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=(\\d+)\\.([A-Za-z0-9_-]+)`));
  if (!m) return false;
  const [, exp, sig] = m;
  if (Date.now() > Number(exp)) return false;
  return timingSafeEqual(sig, await hmac(env, exp));
}

async function upload(request, env) {
  if (!(request.headers.get('content-type') || '').startsWith('multipart/form-data')) return json(415, { message: 'Unsupported' });
  if (Number(request.headers.get('content-length') || 0) > MAX_LG + MAX_SM + 100000) return json(413, { message: 'That photo is too large.' });
  let fd;
  try { fd = await request.formData(); } catch { return json(400, { message: 'Bad upload' }); }
  const lg = fd.get('lg'), sm = fd.get('sm');
  if (!lg || !sm || typeof lg !== 'object' || typeof sm !== 'object') return json(400, { message: 'Missing photo' });
  if (lg.size > MAX_LG || sm.size > MAX_SM) return json(413, { message: 'That photo is too large.' });
  const lgBytes = new Uint8Array(await lg.arrayBuffer()), smBytes = new Uint8Array(await sm.arrayBuffer());
  if (!isJpeg(lgBytes) || !isJpeg(smBytes)) return json(400, { message: 'Photos must be JPEG.' });

  const index = (await env.PHOTOS.get('index', 'json')) || [];
  if (index.length >= MAX_PHOTOS) return json(400, { message: `The gallery is full (${MAX_PHOTOS} photos). Delete some old ones first.` });

  const id = Date.now().toString(36) + hex(crypto.getRandomValues(new Uint8Array(6)));
  const w = clampInt(fd.get('w'), 1, 10000), h = clampInt(fd.get('h'), 1, 10000);
  const caption = cleanCaption(fd.get('caption'));
  await env.PHOTOS.put(`img:${id}:lg`, lgBytes);
  await env.PHOTOS.put(`img:${id}:sm`, smBytes);
  index.unshift({ id, caption, w, h, added: new Date().toISOString() });
  await env.PHOTOS.put('index', JSON.stringify(index));
  return json(200, { ok: true, id });
}

async function remove(env, id) {
  const index = (await env.PHOTOS.get('index', 'json')) || [];
  const next = index.filter(p => p.id !== id);
  if (next.length === index.length) return json(404, { message: 'Photo not found' });
  await env.PHOTOS.put('index', JSON.stringify(next));
  await Promise.all([env.PHOTOS.delete(`img:${id}:lg`), env.PHOTOS.delete(`img:${id}:sm`)]);
  return json(200, { ok: true });
}

async function edit(request, env, id) {
  let body = {};
  try { body = await request.json(); } catch {}
  const index = (await env.PHOTOS.get('index', 'json')) || [];
  const i = index.findIndex(p => p.id === id);
  if (i < 0) return json(404, { message: 'Photo not found' });
  if ('caption' in body) index[i].caption = cleanCaption(body.caption);
  if (body.move === 'top') index.unshift(...index.splice(i, 1));
  await env.PHOTOS.put('index', JSON.stringify(index));
  return json(200, { ok: true });
}

// ---------- helpers ----------

function cleanCaption(s) { return String(typeof s === 'string' ? s : '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 120); }
function clampInt(v, lo, hi) { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo; }
function isJpeg(b) { return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff; }
function hostOf(u) { try { return new URL(u).host; } catch { return ''; } }
function hex(bytes) { return [...bytes].map(b => b.toString(16).padStart(2, '0')).join(''); }
function maskEmail(e) { const [u, d] = String(e).split('@'); return `${u.slice(0, 2)}${'•'.repeat(Math.max(1, u.length - 2))}@${d}`; }
async function sha256(s) { return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))); }
async function hmac(env, msg) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg)));
  return btoa(String.fromCharCode(...sig)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
function clearCookie() { return { 'set-cookie': `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict` }; }
function json(status, data, extra = {}) {
  return new Response(JSON.stringify(data), {
    status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra },
  });
}

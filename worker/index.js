// Vicane Construction site on Cloudflare Workers.
//
//   /api/reviews   live Google rating + reviews, cached in KV (one copy for the whole world)
//   /api/estimate  estimate form -> email to Vicane (with up to 5 photos attached)
//   /admin         photo manager (email-code login), /api/admin/*, /api/photos, /photos/<id>-lg|sm.jpg
//   everything else: static files from the repo, with security headers
//
// Secret:   GOOGLE_PLACES_API_KEY   (npx wrangler secret put GOOGLE_PLACES_API_KEY)
// Secret:   SESSION_SECRET          (signs the admin login cookie)
// Bindings: ASSETS, REVIEWS + PHOTOS (KV), MAILER (send_email), ESTIMATE_LIMIT + ADMIN_LIMIT (rate limits)
// Vars:     PLACE_ID, MAIL_FROM, MAIL_TO   (wrangler.jsonc)

import { EmailMessage } from 'cloudflare:email';
import { adminApi, listPhotos, servePhoto, withFaq } from './admin.js';

const SECURITY_HEADERS = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com",
    "img-src 'self' data: blob: https://*.googleusercontent.com",
    "connect-src 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
    'upgrade-insecure-requests',
  ].join('; '),
};

export default {
  async fetch(request, env, ctx) {
    return secure(await route(request, env, ctx));
  },
};

async function route(request, env, ctx) {
  const url = new URL(request.url);

  // www -> apex, http -> https (skipped on localhost for wrangler dev)
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.hostname.startsWith('www.') || (url.protocol === 'http:' && !local)) {
    url.hostname = url.hostname.replace(/^www\./, '');
    url.protocol = 'https:';
    return redirect(url);
  }

  // one URL per page: /index.html -> /
  if (url.pathname.endsWith('/index.html')) {
    url.pathname = url.pathname.slice(0, -'index.html'.length);
    return redirect(url);
  }

  // short link to send customers to: vicaneconstruction.com/review -> Google "write a review"
  // 302 (not 301) so browsers don't cache it and we can change the target later
  if (/^\/(review|reviews|google)\/?$/i.test(url.pathname)) {
    return new Response(null, {
      status: 302,
      headers: {
        location: `https://search.google.com/local/writereview?placeid=${encodeURIComponent(env.PLACE_ID)}`,
        'cache-control': 'no-store',
      },
    });
  }

  if (url.pathname === '/api/reviews') return reviews(env, ctx);
  if (url.pathname === '/api/photos') return listPhotos(env);
  if (url.pathname.startsWith('/api/admin/')) return adminApi(request, env, url);
  const photo = url.pathname.match(/^\/photos\/([a-z0-9]+)-(lg|sm)\.jpg$/);
  if (photo) return servePhoto(request, env, ctx, photo[1], photo[2]);

  // photo manager page (not indexed by search engines)
  if (url.pathname === '/admin' || url.pathname === '/admin/') {
    url.pathname = '/admin.html';
    const res = new Response((await env.ASSETS.fetch(new Request(url, request))).body, {
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' },
    });
    return res;
  }
  if (url.pathname === '/admin.html') { url.pathname = '/admin'; return redirect(url); }
  if (url.pathname === '/api/estimate') return estimate(request, env);
  if (url.pathname.startsWith('/api/')) return reply(404, 'Not found');

  if (request.method !== 'GET' && request.method !== 'HEAD') return reply(405, 'Method not allowed');

  // folder URLs serve their index.html (the home page gets his edited FAQ, if any)
  if (url.pathname.endsWith('/')) {
    url.pathname += 'index.html';
    if (url.pathname !== '/index.html') return env.ASSETS.fetch(new Request(url, request));
    // the home page can change when he edits the FAQ, so never answer "not modified" from the file's ETag
    const headers = new Headers(request.headers);
    headers.delete('if-none-match'); headers.delete('if-modified-since');
    const res = await env.ASSETS.fetch(new Request(url, { method: request.method, headers }));
    return res.status === 200 ? withFaq(res, env) : res;
  }
  return env.ASSETS.fetch(request);
}

function secure(res) {
  const out = new Response(res.body, res); // copy so headers are mutable
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  return out;
}

function redirect(url) {
  return new Response(null, { status: 301, headers: { location: url.toString() } });
}

// ---------- Google reviews ----------

const FRESH_MS = 12 * 60 * 60 * 1000; // ask Google at most about twice a day
const RETRY_MS = 15 * 60 * 1000;      // after a Google error, wait before trying again
const KV_KEY = 'reviews:v1';

async function reviews(env, ctx) {
  // stored = { data, fetchedAt, failedAt }
  const stored = await env.REVIEWS.get(KV_KEY, 'json');
  const now = Date.now();
  const fresh = stored?.data && now - stored.fetchedAt < FRESH_MS;
  const coolingDown = stored?.failedAt && now - stored.failedAt < RETRY_MS;

  if (fresh || coolingDown) return stored?.data ? reviewsJson(stored.data) : unavailable();

  try {
    const data = await fromGoogle(env);
    ctx.waitUntil(env.REVIEWS.put(KV_KEY, JSON.stringify({ data, fetchedAt: now })));
    return reviewsJson(data);
  } catch (err) {
    console.error('reviews:', err.message);
    // remember the failure so a broken key or outage doesn't hit Google on every page view
    ctx.waitUntil(env.REVIEWS.put(KV_KEY, JSON.stringify({ ...stored, failedAt: now })));
    return stored?.data ? reviewsJson(stored.data) : unavailable();
  }
}

async function fromGoogle(env) {
  if (!env.GOOGLE_PLACES_API_KEY) throw new Error('GOOGLE_PLACES_API_KEY is not set');
  const res = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(env.PLACE_ID)}`, {
    headers: {
      'X-Goog-Api-Key': env.GOOGLE_PLACES_API_KEY,
      'X-Goog-FieldMask': 'rating,userRatingCount,googleMapsUri,reviews',
    },
  });
  if (!res.ok) throw new Error(`Google ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const p = await res.json();
  return {
    rating: p.rating ?? null,
    count: p.userRatingCount ?? null,
    mapsUri: p.googleMapsUri ?? null,
    reviews: (p.reviews || []).map(r => ({
      rating: r.rating,
      text: r.text?.text || r.originalText?.text || '',
      when: r.relativePublishTimeDescription || '',
      author: r.authorAttribution?.displayName || 'Google user',
      authorUri: r.authorAttribution?.uri || null,
      photo: r.authorAttribution?.photoUri || null,
      uri: r.googleMapsUri || null,
    })),
    updated: new Date().toISOString(),
  };
}

function reviewsJson(data) {
  return new Response(JSON.stringify(data), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=3600' },
  });
}
function unavailable() {
  return new Response(JSON.stringify({ error: 'unavailable' }), {
    status: 503, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

// ---------- estimate requests -> email ----------

const MAX_BODY = 20 * 1024 * 1024;         // whole upload
const MAX_PHOTOS = 5;
const MAX_PHOTO = 5 * 1024 * 1024;         // per photo (the page shrinks them to ~0.5 MB first)
const MAX_PHOTOS_TOTAL = 12 * 1024 * 1024; // keeps the email under the 25 MB limit after encoding

const CONTACT_TEXT = 'I authorize Vicane Construction LLC to contact me by phone or email at the number and address I provided about my estimate request.';
const SMS_TEXT = 'I agree to receive SMS text messages from Vicane Construction LLC about my estimate, scheduling and project updates. Message frequency varies. Msg & data rates may apply. Reply STOP to opt out, HELP for help. Consent is not a condition of purchase.';
const EMAIL_RE = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;

async function estimate(request, env) {
  if (request.method !== 'POST') return reply(405, 'Method not allowed');

  // only accept posts from our own pages
  const origin = request.headers.get('origin');
  const self = new URL(request.url).host;
  const oh = hostOf(origin);
  const devOrigin = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(oh);
  if (!origin || (oh !== self && !devOrigin)) return reply(403, 'Forbidden');

  // 5 requests a minute per visitor
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  if (env.ESTIMATE_LIMIT) {
    const { success } = await env.ESTIMATE_LIMIT.limit({ key: ip });
    if (!success) return reply(429, 'Too many requests. Please wait a minute, or call us at (817) 714-9858.');
  }

  const len = Number(request.headers.get('content-length') || 0);
  if (len > MAX_BODY) return reply(413, 'Those photos are too large. Please send fewer photos.');
  if (!(request.headers.get('content-type') || '').startsWith('multipart/form-data')) return reply(415, 'Unsupported');

  let fd;
  try { fd = await request.formData(); } catch { return reply(400, 'Bad request'); }
  const v = k => { const x = fd.get(k); return typeof x === 'string' ? x.trim() : ''; };
  const cut = (k, n) => v(k).replace(/\r\n?/g, '\n').slice(0, n);
  const line = (k, n) => v(k).replace(/[\r\n\t]+/g, ' ').slice(0, n); // single-line fields

  // spam traps: hidden field must be empty, and a person takes more than 3 s to fill the form
  const t = Number(v('t'));
  if (v('website') || (t && Date.now() - t < 3000)) return reply(200, 'ok');

  const name = line('name', 100), phone = line('phone', 40), email = line('email', 120);
  const city = line('city', 80), type = line('type', 40), details = cut('details', 4000);
  if (!name || phone.replace(/\D/g, '').length < 10) return reply(400, 'Please enter your name and a 10-digit phone number.');
  if (email && !EMAIL_RE.test(email)) return reply(400, 'Please check your email address.');
  if (v('consent_contact') !== 'yes') return reply(400, 'Please check the box that lets us contact you.');
  const sms = v('consent_sms') === 'yes';

  // photos: only real images (checked by their first bytes, not the name), size-capped
  const files = fd.getAll('photos').filter(f => typeof f === 'object' && f.size > 0);
  if (files.length > MAX_PHOTOS) return reply(400, `Please send up to ${MAX_PHOTOS} photos.`);
  const photos = [];
  let total = 0;
  for (const f of files) {
    if (f.size > MAX_PHOTO) return reply(413, 'One of the photos is too large (5 MB max).');
    total += f.size;
    if (total > MAX_PHOTOS_TOTAL) return reply(413, 'Those photos are too large together. Please send fewer photos.');
    const bytes = new Uint8Array(await f.arrayBuffer());
    const kind = sniffImage(bytes);
    if (!kind) return reply(400, 'Photos must be JPG, PNG, WebP or HEIC images.');
    photos.push({ bytes, ...kind, name: `photo-${photos.length + 1}.${kind.ext}` });
  }

  const when = new Date().toLocaleString('en-US', { timeZone: 'America/Chicago', dateStyle: 'full', timeStyle: 'short' });
  const body = [
    `New estimate request from vicaneconstruction.com`,
    ``,
    `Name:    ${name}`,
    `Phone:   ${phone}`,
    `Email:   ${email || '(not given)'}`,
    `City:    ${city || '(not given)'}`,
    `Project: ${type || '(not given)'}`,
    `Photos:  ${photos.length ? `${photos.length} attached` : 'none'}`,
    ``,
    `Details:`,
    details || '(none)',
    ``,
    `----------------------------------------`,
    `Consent to be contacted by phone/email: YES`,
    `  "${CONTACT_TEXT}"`,
    `Consent to receive SMS text messages: ${sms ? 'YES' : 'NO'}`,
    sms ? `  "${SMS_TEXT}"` : `  Do not text this customer.`,
    `Submitted: ${when} (Central)`,
    `Page: ${line('page', 200) || 'unknown'}`,
    ``,
    email ? `Reply to this email to answer ${name} directly.` : `Call or text ${name} back at ${phone}.`,
  ].join('\n').replace(/\n/g, '\r\n');

  const from = env.MAIL_FROM;
  const to = env.MAIL_TO;
  const subject = `Estimate request: ${type || 'Project'} - ${name}${city ? ` (${city})` : ''}`;
  const boundary = `vicane-${crypto.randomUUID()}`;
  const textPart = `Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap(b64(new TextEncoder().encode(body)))}`;
  const headers = [
    `From: "Vicane Website" <${from}>`,
    `To: <${to}>`,
    email ? `Reply-To: ${encodeWord(name)} <${email}>` : null,
    `Subject: ${encodeWord(subject)}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${crypto.randomUUID()}@${from.split('@')[1]}>`,
    `MIME-Version: 1.0`,
  ].filter(Boolean).join('\r\n');

  const raw = !photos.length
    ? `${headers}\r\n${textPart}\r\n`
    : `${headers}\r\nContent-Type: multipart/mixed; boundary="${boundary}"\r\n\r\n` +
      [textPart, ...photos.map(p =>
        `Content-Type: ${p.mime}; name="${p.name}"\r\nContent-Disposition: attachment; filename="${p.name}"\r\n` +
        `Content-Transfer-Encoding: base64\r\n\r\n${wrap(b64(p.bytes))}`)]
        .map(part => `--${boundary}\r\n${part}`).join('\r\n') +
      `\r\n--${boundary}--\r\n`;

  try {
    await env.MAILER.send(new EmailMessage(from, to, raw));
  } catch (err) {
    console.error('estimate email failed:', err.message);
    return reply(502, 'Sorry, we could not send your request.');
  }
  return reply(200, 'ok');
}

function sniffImage(b) {
  const at = (i, s) => [...s].every((c, j) => b[i + j] === c.charCodeAt(0));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (b[0] === 0x89 && at(1, 'PNG')) return { mime: 'image/png', ext: 'png' };
  if (at(0, 'RIFF') && at(8, 'WEBP')) return { mime: 'image/webp', ext: 'webp' };
  if (at(4, 'ftyp') && ['heic', 'heix', 'mif1', 'msf1', 'hevc'].some(s => at(8, s))) return { mime: 'image/heic', ext: 'heic' };
  return null;
}

function hostOf(u) { try { return new URL(u).host; } catch { return ''; } }

function b64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function wrap(s) { return s.replace(/.{76}/g, '$&\r\n').replace(/\r\n$/, ''); }
function encodeWord(s) {
  // header-safe: strip line breaks, then RFC 2047 encode
  return `=?UTF-8?B?${b64(new TextEncoder().encode(s.replace(/[\r\n]+/g, ' ')))}?=`;
}
function reply(status, message) {
  return new Response(JSON.stringify({ ok: status === 200, message }), {
    status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

// Vicane Construction site on Cloudflare Workers.
// Serves the static site and /api/reviews (live Google rating + reviews).
// Secret: GOOGLE_PLACES_API_KEY (wrangler secret put GOOGLE_PLACES_API_KEY)
// Var:    PLACE_ID (wrangler.jsonc)
// Email:  MAILER send_email binding -> estimate requests go to the verified address in wrangler.jsonc

import { EmailMessage } from 'cloudflare:email';

const FRESH_SECONDS = 12 * 60 * 60;      // ask Google at most twice a day
const BACKUP_SECONDS = 14 * 24 * 60 * 60; // if Google is down, serve the last good copy

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // www -> apex, http -> https (skipped on localhost for wrangler dev)
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.hostname.startsWith('www.') || (url.protocol === 'http:' && !local)) {
      url.hostname = url.hostname.replace(/^www\./, '');
      url.protocol = 'https:';
      return Response.redirect(url.toString(), 301);
    }

    // one URL per page: /index.html -> /
    if (url.pathname.endsWith('/index.html')) {
      url.pathname = url.pathname.slice(0, -'index.html'.length);
      return Response.redirect(url.toString(), 301);
    }

    if (url.pathname === '/api/reviews') return reviews(env, ctx, url);
    if (url.pathname === '/api/estimate') return estimate(request, env);

    // folder URLs serve their index.html
    if (url.pathname.endsWith('/')) {
      url.pathname += 'index.html';
      return env.ASSETS.fetch(new Request(url, request));
    }

    return env.ASSETS.fetch(request);
  },
};

async function reviews(env, ctx, url) {
  const cache = caches.default;
  const freshKey = new Request(`${url.origin}/__cache/reviews-fresh`);
  const backupKey = new Request(`${url.origin}/__cache/reviews-backup`);

  const hit = await cache.match(freshKey);
  if (hit) return hit;

  try {
    const data = await fromGoogle(env);
    const body = JSON.stringify(data);
    ctx.waitUntil(Promise.all([
      cache.put(freshKey, json(body, FRESH_SECONDS)),
      cache.put(backupKey, json(body, BACKUP_SECONDS)),
    ]));
    return json(body, FRESH_SECONDS);
  } catch (err) {
    console.error('reviews:', err.message);
    const backup = await cache.match(backupKey);
    if (backup) return backup;
    return new Response(JSON.stringify({ error: 'unavailable' }), {
      status: 503,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  }
}

async function fromGoogle(env) {
  if (!env.GOOGLE_PLACES_API_KEY) throw new Error('GOOGLE_PLACES_API_KEY is not set');
  const res = await fetch(`https://places.googleapis.com/v1/places/${env.PLACE_ID}`, {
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

function json(body, maxAge) {
  return new Response(body, {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': `public, max-age=${Math.min(maxAge, 3600)}, s-maxage=${maxAge}`,
    },
  });
}

// ---------- estimate requests -> email ----------

const CONTACT_TEXT = 'I authorize Vicane Construction LLC to contact me by phone or email at the number and address I provided about my estimate request.';
const SMS_TEXT = 'I agree to receive SMS text messages from Vicane Construction LLC about my estimate, scheduling and project updates. Message frequency varies. Msg & data rates may apply. Reply STOP to opt out, HELP for help. Consent is not a condition of purchase.';

async function estimate(request, env) {
  if (request.method !== 'POST') return reply(405, 'Method not allowed');
  const origin = request.headers.get('origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) return reply(403, 'Forbidden');

  let f;
  try { f = await request.json(); } catch { return reply(400, 'Bad request'); }
  const v = k => String(f?.[k] ?? '').trim();
  const cut = (k, n) => v(k).slice(0, n);

  // spam traps: hidden field must be empty, and a person takes more than 3 s to fill the form
  if (v('website') || (Number(f.t) && Date.now() - Number(f.t) < 3000)) return reply(200, 'ok');

  const name = cut('name', 100), phone = cut('phone', 40), email = cut('email', 120);
  const city = cut('city', 80), type = cut('type', 40), details = cut('details', 4000);
  if (!name || phone.replace(/\D/g, '').length < 10) return reply(400, 'Please enter your name and a 10-digit phone number.');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply(400, 'Please check your email address.');
  if (f.consent_contact !== true) return reply(400, 'Please check the box that lets us contact you.');
  const sms = f.consent_sms === true;

  const when = new Date().toLocaleString('en-US', { timeZone: 'America/Chicago', dateStyle: 'full', timeStyle: 'short' });
  const body = [
    `New estimate request from vicaneconstruction.com`,
    ``,
    `Name:    ${name}`,
    `Phone:   ${phone}`,
    `Email:   ${email || '(not given)'}`,
    `City:    ${city || '(not given)'}`,
    `Project: ${type || '(not given)'}`,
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
    `Page: ${cut('page', 200) || 'unknown'}`,
    ``,
    email ? `Reply to this email to answer ${name} directly.` : `Call or text ${name} back at ${phone}.`,
  ].join('\r\n');

  const from = env.MAIL_FROM;
  const to = env.MAIL_TO;
  const subject = `Estimate request: ${type || 'Project'} - ${name}${city ? ` (${city})` : ''}`;
  const headers = [
    `From: "Vicane Website" <${from}>`,
    `To: <${to}>`,
    email ? `Reply-To: ${encodeWord(name)} <${email}>` : null,
    `Subject: ${encodeWord(subject)}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${crypto.randomUUID()}@${from.split('@')[1]}>`,
    `MIME-Version: 1.0`,
    `Content-Type: text/plain; charset=UTF-8`,
    `Content-Transfer-Encoding: base64`,
  ].filter(Boolean).join('\r\n');
  const raw = `${headers}\r\n\r\n${b64(body).replace(/.{76}/g, '$&\r\n')}\r\n`;

  try {
    await env.MAILER.send(new EmailMessage(from, to, raw));
  } catch (err) {
    console.error('estimate email failed:', err.message);
    return reply(502, 'Sorry, we could not send your request.');
  }
  return reply(200, 'ok');
}

function b64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const x of bytes) bin += String.fromCharCode(x);
  return btoa(bin);
}
function encodeWord(s) {
  // header-safe: strip line breaks, then RFC 2047 encode
  return `=?UTF-8?B?${b64(s.replace(/[\r\n]+/g, ' '))}?=`;
}
function reply(status, message) {
  return new Response(JSON.stringify({ ok: status === 200, message }), {
    status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

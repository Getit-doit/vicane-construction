// Vicane Construction site on Cloudflare Workers.
// Serves the static site and /api/reviews (live Google rating + reviews).
// Secret: GOOGLE_PLACES_API_KEY (wrangler secret put GOOGLE_PLACES_API_KEY)
// Var:    PLACE_ID (wrangler.jsonc)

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

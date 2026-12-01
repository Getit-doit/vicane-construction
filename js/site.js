const yr = document.getElementById('yr');
if (yr) yr.textContent = new Date().getFullYear();

// reveal on scroll
const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), {threshold: .12});
document.querySelectorAll('.reveal').forEach(el => io.observe(el));

// lightbox: works for every photo in a [data-gallery], including ones added later
const lb = document.getElementById('lb');
if (lb) {
  const lbImg = lb.querySelector('img');
  let shots = [], cur = 0;
  const show = i => {
    cur = (i + shots.length) % shots.length;
    const img = shots[cur];
    lbImg.src = img.dataset.full || img.src; lbImg.alt = img.alt;
  };
  document.addEventListener('click', e => {
    const btn = e.target.closest('[data-gallery] .shot');
    if (!btn) return;
    shots = [...document.querySelectorAll('[data-gallery] .shot img')];
    show(shots.indexOf(btn.querySelector('img')));
    lb.classList.add('open');
  });
  lb.querySelector('.x').onclick = () => lb.classList.remove('open');
  lb.querySelector('.p').onclick = () => show(cur - 1);
  lb.querySelector('.nx').onclick = () => show(cur + 1);
  lb.addEventListener('click', e => { if (e.target === lb) lb.classList.remove('open'); });
  document.addEventListener('keydown', e => {
    if (!lb.classList.contains('open')) return;
    if (e.key === 'Escape') lb.classList.remove('open');
    if (e.key === 'ArrowLeft') show(cur - 1);
    if (e.key === 'ArrowRight') show(cur + 1);
  });
}

// photos uploaded through /admin (newest first). Hidden if there are none or the API isn't there.
(async () => {
  const box = document.getElementById('latest');
  if (!box) return;
  let list;
  try { const r = await fetch('/api/photos'); if (!r.ok) return; list = await r.json(); } catch { return; }
  if (!Array.isArray(list) || !list.length) return;
  const show = list.slice(0, 12);
  box.replaceChildren(...show.map(p => {
    const fig = document.createElement('figure');
    const b = document.createElement('button'); b.className = 'shot'; b.setAttribute('aria-label', 'View photo');
    const img = document.createElement('img');
    img.src = `/photos/${p.id}-sm.jpg`; img.dataset.full = `/photos/${p.id}-lg.jpg`;
    img.alt = p.caption || 'Concrete project by Vicane Construction';
    img.loading = 'lazy'; img.decoding = 'async';
    if (p.w && p.h) { img.width = 700; img.height = Math.round(700 * p.h / p.w); }
    b.append(img); fig.append(b);
    if (p.caption) { const c = document.createElement('figcaption'); c.textContent = p.caption; fig.append(c); }
    return fig;
  }));
  box.hidden = false;
})();

// estimate form -> Worker emails it to Vicane (/api/estimate), with up to 5 photos.
// Photos are shrunk in the browser first (faster upload, and re-encoding strips GPS/EXIF data).
// If the Worker can't be reached, fall back to opening the visitor's email app.
const form = document.getElementById('estimate');
if (form) {
  const MAX_PHOTOS = 5;
  const loaded = Date.now();
  const msg = document.getElementById('form-msg');
  const picker = form.querySelector('input[name=photos]');
  const thumbs = document.getElementById('thumbs');
  let picked = [];

  const show = (text, ok) => { if (!msg) return; msg.textContent = text; msg.className = 'form-msg ' + (ok ? 'ok' : 'err'); msg.hidden = false; };

  const drawThumbs = () => {
    thumbs.querySelectorAll('img').forEach(i => URL.revokeObjectURL(i.src));
    thumbs.replaceChildren(...picked.map((file, i) => {
      const d = document.createElement('div'); d.className = 'thumb';
      const img = document.createElement('img'); img.alt = `Photo ${i + 1}`; img.src = URL.createObjectURL(file);
      const x = document.createElement('button'); x.type = 'button'; x.textContent = '×'; x.setAttribute('aria-label', `Remove photo ${i + 1}`);
      x.onclick = () => { picked.splice(i, 1); drawThumbs(); };
      d.append(img, x); return d;
    }));
  };
  if (picker) picker.addEventListener('change', () => {
    const imgs = [...picker.files].filter(f => f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name));
    const all = picked.concat(imgs);
    picked = all.slice(0, MAX_PHOTOS);
    if (all.length > MAX_PHOTOS) show(`Up to ${MAX_PHOTOS} photos. We kept the first ${MAX_PHOTOS}.`, false);
    else if (msg && msg.classList.contains('err')) msg.hidden = true;
    picker.value = '';
    drawThumbs();
  });

  // longest side 1600 px, JPEG ~80%. Falls back to the original file if the browser can't decode it (e.g. HEIC on some desktops).
  const shrink = async file => {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      bmp.close?.();
      const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.8));
      if (blob) return blob;
    } catch {}
    return file;
  };

  const mailto = f => {
    const yes = n => f.get(n) ? 'YES' : 'NO';
    const body =
`Name: ${f.get('name')}
Phone: ${f.get('phone')}
Email: ${f.get('email') || ''}
City: ${f.get('city')}
Project: ${f.get('type')}

${f.get('details')}
${picked.length ? '\n(Please attach your photos to this email.)\n' : ''}
---
Consent to be contacted by phone/email about this request: ${yes('consent_contact')}
Consent to receive SMS text messages: ${yes('consent_sms')}
Submitted: ${new Date().toLocaleString()} from ${location.href}`;
    location.href = `mailto:estimates@vicaneconstruction.com?subject=${encodeURIComponent('Estimate request: ' + f.get('type'))}&body=${encodeURIComponent(body)}`;
  };

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const f = new FormData(form);
    const btn = form.querySelector('button[type=submit]');
    const label = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = picked.length ? 'Uploading photos…' : 'Sending…';

    const out = new FormData();
    for (const k of ['name', 'phone', 'email', 'city', 'type', 'details', 'website']) out.append(k, f.get(k) || '');
    out.append('consent_contact', f.get('consent_contact') ? 'yes' : '');
    out.append('consent_sms', f.get('consent_sms') ? 'yes' : '');
    out.append('t', loaded);
    out.append('page', location.href);
    for (const [i, file] of picked.entries()) {
      const b = await shrink(file);
      out.append('photos', b, b === file ? file.name : `photo-${i + 1}.jpg`);
    }

    let res;
    try { res = await fetch('/api/estimate', { method: 'POST', body: out }); } catch { res = null; }
    btn.disabled = false;
    btn.innerHTML = label;

    if (res && res.ok) {
      form.classList.add('sent');
      show(`Thanks, ${f.get('name')}! Your request${picked.length ? ' and photos were' : ' was'} sent. We'll be in touch soon. Need us sooner? Call (817) 714-9858.`, true);
      picked = []; drawThumbs();
      form.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (res && [400, 413, 429].includes(res.status)) {
      const d = await res.json().catch(() => ({}));
      show(d.message || 'Please check the form and try again.', false);
      return;
    }
    // server missing or failed: use the visitor's email app instead
    show('We could not send this from the website, so we opened your email app instead. You can also call (817) 714-9858.', false);
    mailto(f);
  });
}

// live Google rating + reviews (served by the Cloudflare Worker at /api/reviews).
// If the API isn't there (local file, old host, Google down), the static numbers stay.
(async () => {
  const list = document.getElementById('rv-list');
  if (!list) return;
  let d;
  try {
    const r = await fetch('/api/reviews', { headers: { accept: 'application/json' } });
    if (!r.ok) return;
    d = await r.json();
  } catch { return; }
  if (!d || typeof d.rating !== 'number') return;

  const score = d.rating.toFixed(1);
  const starStr = n => '★'.repeat(Math.round(n)) + '☆'.repeat(5 - Math.round(n));
  document.querySelectorAll('[data-rv="score"]').forEach(el => el.textContent = score);
  document.querySelectorAll('[data-rv="count"]').forEach(el => el.textContent = d.count);
  document.querySelectorAll('[data-rv="stars"]').forEach(el => {
    el.textContent = starStr(d.rating);
    el.setAttribute('aria-label', `${score} out of 5 stars`);
  });

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const safe = u => (typeof u === 'string' && u.startsWith('https://')) ? u : null;

  (d.reviews || []).filter(rv => rv.text).forEach(rv => {
    const card = el('article', 'rv');
    const who = el('div', 'who');
    const photo = safe(rv.photo);
    if (photo) {
      const img = el('img'); img.src = photo; img.alt = ''; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer'; img.width = 38; img.height = 38;
      who.append(img);
    } else {
      who.append(el('span', 'av', (rv.author || '?').trim().charAt(0).toUpperCase()));
    }
    const meta = el('div');
    const name = el('div', 'name');
    const authorUri = safe(rv.authorUri);
    if (authorUri) { const a = el('a', null, rv.author); a.href = authorUri; a.target = '_blank'; a.rel = 'noopener'; name.append(a); }
    else name.textContent = rv.author;
    meta.append(name, el('div', 'when', rv.when));
    who.append(meta);
    const stars = el('div', 'stars', starStr(rv.rating || 5));
    stars.setAttribute('aria-label', `${rv.rating} out of 5 stars`);
    card.append(who, stars, el('p', null, rv.text));
    const uri = safe(rv.uri);
    if (uri) { const a = el('a', 'more', 'Read on Google →'); a.href = uri; a.target = '_blank'; a.rel = 'noopener'; card.append(a); }
    list.append(card);
  });
  if (list.children.length) {
    list.hidden = false;
    document.getElementById('rv-credit').hidden = false;
  }
})();

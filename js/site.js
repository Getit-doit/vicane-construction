const yr = document.getElementById('yr');
if (yr) yr.textContent = new Date().getFullYear();

// reveal on scroll
const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), {threshold: .12});
document.querySelectorAll('.reveal').forEach(el => io.observe(el));

// lightbox
const lb = document.getElementById('lb');
if (lb) {
  const shots = [...document.querySelectorAll('[data-gallery] .shot img')];
  const lbImg = lb.querySelector('img');
  let cur = 0;
  const show = i => { cur = (i + shots.length) % shots.length; lbImg.src = shots[cur].src; lbImg.alt = shots[cur].alt; };
  shots.forEach((img, i) => img.parentElement.addEventListener('click', () => { show(i); lb.classList.add('open'); }));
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

// estimate form -> email (consent choices are included in the message)
const form = document.getElementById('estimate');
if (form) form.addEventListener('submit', e => {
  e.preventDefault();
  const f = new FormData(form);
  const yes = n => f.get(n) ? 'YES' : 'NO';
  const body =
`Name: ${f.get('name')}
Phone: ${f.get('phone')}
City: ${f.get('city')}
Project: ${f.get('type')}

${f.get('details')}

---
Consent to be contacted by phone/email about this request: ${yes('consent_contact')}
Consent to receive SMS text messages: ${yes('consent_sms')}
Submitted: ${new Date().toLocaleString()} from ${location.href}`;
  location.href = `mailto:vicaneconstructionllc@gmail.com?subject=${encodeURIComponent('Estimate request: ' + f.get('type'))}&body=${encodeURIComponent(body)}`;
});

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

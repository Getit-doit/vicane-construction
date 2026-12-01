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

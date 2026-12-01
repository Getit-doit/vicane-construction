// Photo manager (vicaneconstruction.com/admin). Talks to /api/admin/* in the Worker.
const $ = id => document.getElementById(id);
const api = async (path, opts = {}) => {
  const res = await fetch('/api/admin' + path, { credentials: 'same-origin', ...opts });
  let data = {};
  try { data = await res.json(); } catch {}
  return { ok: res.ok, status: res.status, data };
};
const say = (el, text, ok) => { el.textContent = text; el.className = 'msg ' + (ok ? 'ok' : 'err'); el.hidden = !text; };
const jsonPost = body => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

// ---------- sign in ----------
async function start() {
  const me = await api('/me');
  if (me.ok) return showApp();
  $('login').hidden = false;
}

async function sendCode() {
  const b = $('send'); b.disabled = true;
  const r = await api('/login/start', { method: 'POST' });
  b.disabled = false;
  if (!r.ok) return say($('loginMsg'), r.data.message || 'Could not send the code.', false);
  $('step1').hidden = true; $('step2').hidden = false;
  say($('loginMsg'), `Code sent to ${r.data.sentTo || 'the Vicane inbox'}. Check spam if you don't see it.`, true);
  $('code').focus();
}
$('send').onclick = sendCode;
$('resend').onclick = sendCode;

async function verify() {
  const code = $('code').value.replace(/\D/g, '');
  if (code.length !== 6) return say($('loginMsg'), 'Enter the 6-digit code.', false);
  $('verify').disabled = true;
  const r = await api('/login/verify', jsonPost({ code }));
  $('verify').disabled = false;
  if (!r.ok) return say($('loginMsg'), r.data.message || 'That code did not work.', false);
  $('login').hidden = true;
  showApp();
}
$('verify').onclick = verify;
$('code').addEventListener('keydown', e => { if (e.key === 'Enter') verify(); });
$('code').addEventListener('input', e => { if (e.target.value.replace(/\D/g, '').length === 6) verify(); });

$('logout').onclick = async () => { await api('/logout', { method: 'POST' }); location.reload(); };

function showApp() {
  $('app').hidden = false;
  $('logout').hidden = false;
  loadGrid();
}

// ---------- upload ----------
let queue = [];
const drawQueue = () => {
  $('queue').querySelectorAll('img').forEach(i => URL.revokeObjectURL(i.src));
  $('queue').replaceChildren(...queue.map((f, i) => {
    const d = document.createElement('div');
    const img = document.createElement('img'); img.src = URL.createObjectURL(f); img.alt = '';
    const x = document.createElement('button'); x.type = 'button'; x.textContent = '×'; x.setAttribute('aria-label', 'Remove');
    x.onclick = () => { queue.splice(i, 1); drawQueue(); };
    d.append(img, x); return d;
  }));
  $('publish').disabled = !queue.length;
  $('publish').textContent = queue.length ? `Publish ${queue.length} photo${queue.length > 1 ? 's' : ''}` : 'Publish photos';
};
$('files').addEventListener('change', e => {
  queue = queue.concat([...e.target.files].filter(f => f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name))).slice(0, 30);
  e.target.value = '';
  say($('upMsg'), '', true);
  drawQueue();
});

async function resize(bitmap, max, quality) {
  const k = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bitmap.width * k); c.height = Math.round(bitmap.height * k);
  c.getContext('2d').drawImage(bitmap, 0, 0, c.width, c.height);
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', quality));
  return { blob, w: c.width, h: c.height };
}

$('publish').onclick = async () => {
  const caption = $('caption').value.trim();
  const btn = $('publish'); btn.disabled = true;
  let done = 0, failed = 0;
  for (const [i, file] of [...queue].entries()) {
    btn.textContent = `Uploading ${i + 1} of ${queue.length}…`;
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const lg = await resize(bmp, 1600, 0.82);
      const sm = await resize(bmp, 700, 0.8);
      bmp.close?.();
      const fd = new FormData();
      fd.append('lg', lg.blob, 'lg.jpg'); fd.append('sm', sm.blob, 'sm.jpg');
      fd.append('w', lg.w); fd.append('h', lg.h); fd.append('caption', caption);
      const r = await api('/photos', { method: 'POST', body: fd });
      if (r.status === 401) { location.reload(); return; }
      if (!r.ok) throw new Error(r.data.message || 'Upload failed');
      done++;
    } catch (err) {
      failed++;
      console.error(err);
    }
  }
  queue = []; drawQueue(); $('caption').value = '';
  say($('upMsg'), failed
    ? `${done} uploaded, ${failed} failed. If a photo won't upload, try taking a screenshot of it or saving it as JPG.`
    : `${done} photo${done > 1 ? 's' : ''} published. They'll show on the site within about a minute.`, !failed);
  loadGrid();
};

// ---------- manage existing ----------
async function loadGrid() {
  const r = await api('/photos');
  if (r.status === 401) return location.reload();
  const list = r.ok ? r.data : [];
  const grid = $('grid');
  if (!list.length) {
    const p = document.createElement('p'); p.className = 'empty'; p.textContent = 'No photos yet. Add some above.';
    return grid.replaceChildren(p);
  }
  grid.replaceChildren(...list.map((p, i) => {
    const item = document.createElement('div'); item.className = 'item';
    const img = document.createElement('img'); img.src = `/photos/${p.id}-sm.jpg`; img.alt = p.caption || ''; img.loading = 'lazy';
    const body = document.createElement('div'); body.className = 'body';
    const cap = document.createElement('input'); cap.type = 'text'; cap.maxLength = 120; cap.value = p.caption || ''; cap.placeholder = 'Add a caption';
    const meta = document.createElement('div'); meta.className = 'meta'; meta.textContent = 'Added ' + new Date(p.added).toLocaleDateString();
    const acts = document.createElement('div'); acts.className = 'acts';
    const save = document.createElement('button'); save.textContent = 'Save';
    save.onclick = async () => {
      save.disabled = true;
      const r = await api(`/photos/${p.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ caption: cap.value }) });
      save.disabled = false; save.textContent = r.ok ? 'Saved ✓' : 'Error';
      setTimeout(() => save.textContent = 'Save', 1500);
    };
    const top = document.createElement('button'); top.textContent = 'Move to top'; top.disabled = i === 0;
    top.onclick = async () => { await api(`/photos/${p.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ move: 'top' }) }); loadGrid(); };
    const del = document.createElement('button'); del.textContent = 'Delete'; del.className = 'del';
    del.onclick = async () => {
      if (!confirm('Delete this photo from the website? This cannot be undone.')) return;
      await api(`/photos/${p.id}`, { method: 'DELETE' }); loadGrid();
    };
    acts.append(save, top, del);
    body.append(cap, meta, acts);
    item.append(img, body);
    return item;
  }));
}

start();

// ---------- tabs ----------
document.querySelectorAll('.tabs [data-tab]').forEach(b => b.onclick = () => {
  if (b.dataset.tab !== 'faq' && faqDirty && !confirm('You have unsaved FAQ changes. Leave without saving?')) return;
  document.querySelectorAll('.tabs [data-tab]').forEach(x => x.setAttribute('aria-selected', x === b));
  $('tab-photos').hidden = b.dataset.tab !== 'photos';
  $('tab-faq').hidden = b.dataset.tab !== 'faq';
  if (b.dataset.tab === 'faq' && !faqLoaded) loadFaq();
});

// ---------- FAQ editor ----------
let faq = [], faqLoaded = false, faqDirty = false;
const setDirty = d => { faqDirty = d; $('faqDirty').hidden = !d; $('faqSave').disabled = !d; };
window.addEventListener('beforeunload', e => { if (faqDirty) { e.preventDefault(); e.returnValue = ''; } });

async function loadFaq() {
  const r = await api('/faq');
  if (r.status === 401) return location.reload();
  faq = r.ok ? r.data.items.map(x => ({ ...x })) : [];
  faqLoaded = true;
  $('faqReset').hidden = !(r.ok && r.data.custom);
  setDirty(false);
  drawFaq();
}

function drawFaq() {
  const list = $('faqList');
  if (!faq.length) {
    const p = document.createElement('p'); p.className = 'empty'; p.textContent = 'No questions. The FAQ section is hidden on the site until you add one.';
    return list.replaceChildren(p);
  }
  list.replaceChildren(...faq.map((item, i) => {
    const box = document.createElement('div'); box.className = 'faq-item';
    const num = document.createElement('div'); num.className = 'num'; num.textContent = `Question ${i + 1}`;
    const q = document.createElement('input'); q.type = 'text'; q.maxLength = 200; q.value = item.q; q.placeholder = 'Question';
    q.oninput = () => { item.q = q.value; setDirty(true); };
    const a = document.createElement('textarea'); a.maxLength = 1500; a.value = item.a; a.placeholder = 'Answer';
    a.oninput = () => { item.a = a.value; setDirty(true); };
    const acts = document.createElement('div'); acts.className = 'acts';
    const mk = (label, fn, cls) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; if (cls) b.className = cls; b.onclick = fn; return b; };
    const up = mk('↑ Up', () => { [faq[i - 1], faq[i]] = [faq[i], faq[i - 1]]; setDirty(true); drawFaq(); }); up.disabled = i === 0;
    const down = mk('↓ Down', () => { [faq[i + 1], faq[i]] = [faq[i], faq[i + 1]]; setDirty(true); drawFaq(); }); down.disabled = i === faq.length - 1;
    const del = mk('Delete', () => { if (!confirm('Delete this question?')) return; faq.splice(i, 1); setDirty(true); drawFaq(); }, 'del');
    acts.append(up, down, del);
    box.append(num, q, a, acts);
    return box;
  }));
}

$('faqAdd').onclick = () => {
  if (faq.length >= 25) return say($('faqMsg'), 'Up to 25 questions.', false);
  faq.push({ q: '', a: '' }); setDirty(true); drawFaq();
  const items = $('faqList').querySelectorAll('.faq-item input');
  items[items.length - 1].focus();
};

$('faqSave').onclick = async () => {
  const missing = faq.findIndex(x => (x.q.trim() && !x.a.trim()) || (!x.q.trim() && x.a.trim()));
  if (missing >= 0) return say($('faqMsg'), `Question ${missing + 1} needs both a question and an answer.`, false);
  $('faqSave').disabled = true;
  const r = await api('/faq', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: faq }) });
  if (r.status === 401) return location.reload();
  if (!r.ok) { $('faqSave').disabled = false; return say($('faqMsg'), r.data.message || 'Could not save.', false); }
  say($('faqMsg'), 'Saved. The FAQ on the website updates within about a minute.', true);
  await loadFaq();
};

$('faqReset').onclick = async () => {
  if (!confirm('Put back the original FAQ from when the site was built? Your edits will be replaced.')) return;
  const r = await api('/faq', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reset: true }) });
  say($('faqMsg'), r.ok ? 'Original FAQ restored.' : 'Could not restore.', r.ok);
  await loadFaq();
};

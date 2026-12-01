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

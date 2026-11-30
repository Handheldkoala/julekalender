'use strict';
/* Julekalender — a 24-day calendar of shared memories.
   Viewer (far): logs in, opens one hatch a day, can revisit earlier ones.
   Owner: fills each day with photos + text, creates the viewer's login, previews as the viewer. */

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const store = makeStore();
const S = { role: 'none', settings: { ...DEFAULT_SETTINGS }, days: {}, opened: new Set(), count: 0, preview: false, members: [] };
const ORDER = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 24, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23];

/* ---------- Springs (Apple-style damping + response, as CSS linear() easing) ---------- */
const LINEAR_OK = typeof CSS !== 'undefined' && CSS.supports('transition-timing-function', 'linear(0, 1)');
function spring(response = 0.4, bounce = 0) {
  if (reduced) return { duration: 160, easing: 'ease-out' };
  const z = Math.max(0.05, 1 - bounce), w = (2 * Math.PI) / response;
  const x = t => {
    if (z >= 1) return 1 - Math.exp(-w * t) * (1 + w * t);
    const wd = w * Math.sqrt(1 - z * z);
    return 1 - Math.exp(-z * w * t) * (Math.cos(wd * t) + (z * w / wd) * Math.sin(wd * t));
  };
  let T = response; while (T < 4 && (Math.exp(-z * w * T) * (1 + w * T) > 0.002)) T += 0.02;
  if (!LINEAR_OK) return { duration: T * 1000, easing: bounce ? 'cubic-bezier(.3,1.25,.4,1)' : 'cubic-bezier(.2,.9,.25,1)' };
  const pts = []; const N = 48;
  for (let i = 0; i <= N; i++) pts.push(+x((T * i) / N).toFixed(4));
  pts[N] = 1;
  return { duration: T * 1000, easing: `linear(${pts.join(', ')})` };
}
const project = (v, d = 0.998) => (v / 1000) * d / (1 - d);

/* ---------- Sounds (Web Audio: decoded once, played on the same frame as the motion) ---------- */
const Sound = {
  ctx: null, buf: {}, vol: { open: 0.55, chime: 0.35, locked: 0.6 },
  unlock() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    this.ctx = new AC();
    for (const k of Object.keys(this.vol)) {
      fetch(`sounds/${k}.wav`).then(r => r.arrayBuffer()).then(a => new Promise((ok, no) => this.ctx.decodeAudioData(a, ok, no))).then(b => { this.buf[k] = b; }).catch(() => {});
    }
  },
  play(k, delay = 0, offset = 0) {
    const c = this.ctx, b = this.buf[k]; if (!c || !b) return;
    const s = c.createBufferSource(), g = c.createGain(); g.gain.value = this.vol[k];
    s.buffer = b; s.connect(g).connect(c.destination); s.start(c.currentTime + delay, offset);
  },
};
// Browsers only allow sound after a touch, so wake the audio on the first one.
addEventListener('pointerdown', () => Sound.unlock(), { passive: true });

/* ---------- Small UI helpers ---------- */
let toastT;
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms);
}
function show(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('on', s.id === id));
  window.scrollTo(0, 0);
}
const pad = n => String(n).padStart(2, '0');
const dayLabel = n => `${n}. december`;
function authMsg(e) {
  const c = e?.code || '';
  if (/invalid-credential|wrong-password|user-not-found|invalid-login/.test(c)) return 'Forkert email eller adgangskode.';
  if (c.includes('too-many-requests')) return 'For mange forsøg. Vent lidt og prøv igen.';
  if (c.includes('email-already-in-use')) return 'Der findes allerede en konto med den email. Log ind i stedet.';
  if (c.includes('weak-password')) return 'Adgangskoden skal være mindst 6 tegn.';
  if (c.includes('invalid-email') || c.includes('missing-email')) return 'Emailen ser forkert ud.';
  if (c.includes('network')) return 'Ingen forbindelse til internettet.';
  if (c.includes('permission-denied')) return 'Det har du ikke adgang til.';
  return 'Noget gik galt. Prøv igen.';
}
function copy(text) {
  (navigator.clipboard?.writeText(text) || Promise.reject()).then(() => toast('Kopieret')).catch(() => {
    const ta = document.createElement('textarea'); ta.value = text; document.body.append(ta); ta.select();
    try { document.execCommand('copy'); toast('Kopieret'); } catch { toast('Kunne ikke kopiere'); } ta.remove();
  });
}

/* ---------- Routing ---------- */
async function route() {
  try { S.role = await store.role(); }
  catch (e) { S.role = 'none'; console.error(e); }
  if (S.role === 'none') return showLogin();
  if (S.role === 'norules') return notice('Næsten klar', 'Kalenderens sikkerhedsregler er ikke slået til i Firebase endnu. Indsæt reglerne fra firestore.full.rules og tryk Publish — så prøv igen.', 'Prøv igen', route);
  if (S.role === 'unclaimed') return notice('Velkommen', 'Kalenderen har ingen ejer endnu. Gør din konto til den, der fylder minder i kalenderen.', 'Gør mig til ejer', async () => {
    try { await store.claimOwner(); toast('Du er nu ejer af kalenderen'); route(); } catch (e) { toast(authMsg(e)); }
  });
  if (S.role === 'stranger') return notice('Ingen adgang endnu', 'Din konto er ikke tilknyttet kalenderen. Bed den, der har lavet den, om at give dig adgang.', 'Prøv igen', route);
  S.settings = await store.getSettings();
  applySettings();
  if (S.role === 'owner') return openAdmin();
  return openCalendar();
}
function notice(title, text, btn, fn) {
  $('#noticeTitle').textContent = title; $('#noticeText').textContent = text;
  const b = $('#noticeBtn'); b.textContent = btn; b.onclick = fn;
  show('notice');
}
async function signOut() { await store.signOut(); S.preview = false; S.opened = new Set(); sessionStorage.removeItem('jk.intro'); showLogin(); }
$('#noticeOut').onclick = signOut; $('#calOut').onclick = signOut; $('#admOut').onclick = signOut;

/* ---------- Login ---------- */
let signupMode = false;
function showLogin() {
  setSignup(false); $('#loginMsg').textContent = ''; $('#pass').value = '';
  show('login');
  if (store.demo) { $('#email').value = store.as === 'owner' ? 'mig@eksempel.dk' : 'far@eksempel.dk'; $('#pass').value = 'demo1234'; }
}
function setSignup(on) {
  signupMode = on;
  $('#loginBtn').textContent = on ? 'Opret konto' : 'Log ind';
  $('#signupToggle').textContent = on ? 'Har du en konto? Log ind' : 'Første gang? Opret konto';
  $('#pass').autocomplete = on ? 'new-password' : 'current-password';
  $('#loginMsg').textContent = '';
}
$('#signupToggle').onclick = () => setSignup(!signupMode);
$('#loginForm').onsubmit = async e => {
  e.preventDefault();
  const btn = $('#loginBtn'), msg = $('#loginMsg');
  btn.disabled = true; msg.textContent = ''; msg.className = 'form-msg';
  try {
    const email = $('#email').value.trim(), pass = $('#pass').value;
    if (signupMode) await store.signUp(email, pass); else await store.signIn(email, pass);
    await route();
  } catch (err) { msg.textContent = authMsg(err); }
  finally { btn.disabled = false; }
};
$('#forgotBtn').onclick = async () => {
  const email = $('#email').value.trim(), msg = $('#loginMsg');
  if (!email) { msg.className = 'form-msg'; msg.textContent = 'Skriv din email først, så sender vi et link.'; $('#email').focus(); return; }
  try { await store.resetPassword(email); msg.className = 'form-msg ok'; msg.textContent = 'Tjek din mail for et link til en ny adgangskode.'; }
  catch (err) { msg.className = 'form-msg'; msg.textContent = authMsg(err); }
};

function applySettings() {
  const s = S.settings;
  $('#calTitle').textContent = s.title; $('#admTitle').textContent = s.title; $('#loginTitle').textContent = s.title;
  $('#coverL').textContent = s.coverLeft; $('#coverR').textContent = s.coverRight;
  $('#pvName').textContent = (s.name || 'far').toLowerCase();
  $('#previewBtn').textContent = `Se som ${(s.name || 'far').toLowerCase()}`;
  $('[data-tab="people"]').textContent = s.name || 'Far';
  document.title = s.title;
}

/* ---------- Calendar ---------- */
async function openCalendar() {
  $('#previewBar').hidden = !S.preview;
  if (S.preview) {
    S.count = +$('#pvDay').value;
  } else {
    S.count = openCount(cphToday());
    const me = await store.getMe();
    S.opened = new Set(me?.opened || []);
    S.days = await store.getDays(S.count);
  }
  renderGrid();
  renderSub();
  show('cal');
  playIntro();
}
function renderSub() {
  const c = S.count, sub = $('#calSub');
  if (c === 0) sub.textContent = 'Den første låge åbner 1. december.';
  else if (c === 1 && !S.opened.has(1)) sub.textContent = S.settings.birthday + ' Åbn låge 1.';
  else if (c < 24 && !S.opened.has(c)) sub.textContent = `Låge ${c} venter på dig.`;
  else if (c < 24) sub.textContent = 'Ny låge i morgen.';
  else sub.textContent = 'Glædelig jul.';
}
function renderGrid() {
  const g = $('#grid'); g.innerHTML = '';
  for (const n of ORDER) {
    const d = S.days[n], locked = n > S.count, opened = !locked && S.opened.has(n);
    const b = document.createElement('button');
    b.className = 'tile' + (n === 24 ? ' big' : '') + (locked ? ' locked' : '') + (opened ? ' opened' : '') + (!locked && n === S.count ? ' today' : '') + (!locked && !d?.thumb ? ' empty' : '');
    b.dataset.n = n; b.setAttribute('role', 'listitem');
    b.setAttribute('aria-label', locked ? `Låge ${n}, låst` : `Låge ${n}${d?.title ? ': ' + d.title : ''}`);
    b.innerHTML = `<div class="inside"${d?.thumb ? ` style="background-image:url('${d.thumb}')"` : ''}></div>${opened ? `<span class="badge">${n}</span>` : ''}<div class="door"><span class="num">${n}</span></div>`;
    b.onclick = () => tapTile(b, n);
    g.append(b);
  }
}
function daysUntil(n) {
  const today = cphToday(); const a = Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10));
  return Math.round((Date.UTC(YEAR, 11, n) - a) / 864e5);
}
function tapTile(b, n) {
  if (n > S.count) {
    b.classList.remove('shake'); void b.offsetWidth; b.classList.add('shake');
    const k = S.preview ? n - S.count : daysUntil(n);
    toast(k <= 1 ? `Låge ${n} åbner i morgen` : `Låge ${n} åbner om ${k} dage`);
    navigator.vibrate?.(12); Sound.play('locked');
    return;
  }
  if (S.opened.has(n)) return openSheet(n, b);
  // First time: swing the door open, then rise into the memory.
  const door = b.querySelector('.door');
  S.opened.add(n);
  if (!S.preview) store.markOpened(n);
  const sp = spring(0.55, 0.12);
  const a = door.animate([{ transform: 'rotateY(0deg)' }, { transform: 'rotateY(-118deg)' }], { ...sp, fill: 'forwards' });
  navigator.vibrate?.(8); Sound.play('open', 0, 0.45); Sound.play('chime', 0.38);
  setTimeout(() => openSheet(n, b, true), reduced ? 80 : 380);
  a.finished.then(() => { b.classList.add('opened'); b.insertAdjacentHTML('beforeend', `<span class="badge">${n}</span>`); a.cancel(); renderSub(); });
}

/* Intro: the box's two covers swing open once per visit */
function playIntro() {
  const cover = $('#cover');
  if (sessionStorage.getItem('jk.intro') || reduced) { cover.classList.add('gone'); return; }
  sessionStorage.setItem('jk.intro', '1');
  cover.classList.remove('gone');
  const L = cover.querySelector('.l'), R = cover.querySelector('.r'), seal = cover.querySelector('.seal');
  const sp = spring(1.1, 0);
  const delay = 1400;
  seal.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(0.6) rotate(40deg)' }], { duration: 380, delay: delay - 300, easing: 'ease-in', fill: 'forwards' });
  L.animate([{ transform: 'rotateY(0)' }, { transform: 'rotateY(-150deg)', opacity: 0 }], { ...sp, delay, fill: 'forwards' });
  const a = R.animate([{ transform: 'rotateY(0)' }, { transform: 'rotateY(150deg)', opacity: 0 }], { ...sp, delay, fill: 'forwards' });
  $('#grid').animate([{ opacity: 0.25, transform: 'scale(0.97)' }, { opacity: 1, transform: 'none' }], { ...spring(1.2, 0), delay: delay + 100, fill: 'backwards' });
  a.finished.then(() => { cover.classList.add('gone'); cover.getAnimations({ subtree: true }).forEach(x => x.cancel()); });
}

/* ---------- Hatch sheet ---------- */
let sheetTile = null, sheetN = 0;
async function openSheet(n, tile, fresh) {
  sheetTile = tile; sheetN = n;
  const d = S.days[n] || {};
  $('#shDate').textContent = dayLabel(n);
  $('#shTitle').textContent = d.title || (S.preview ? 'Tom låge' : 'Et minde');
  $('#shWhen').textContent = d.when || '';
  $('#shWhen').hidden = !d.when;
  $('#shText').textContent = d.text || (S.preview ? 'Du har ikke skrevet noget til denne låge endnu.' : '');
  const bday = $('#shBday'); bday.hidden = n !== 1; bday.textContent = S.settings.birthday;
  const gal = $('#gallery'), dots = $('#dots');
  const count = d.photoCount || 0;
  gal.classList.toggle('none', !count); gal.scrollLeft = 0;
  gal.innerHTML = Array.from({ length: count }, (_, i) => `<div class="slide loading">${i === 0 && d.thumb ? `<div class="blur" style="background-image:url('${d.thumb}')"></div><img alt="" src="${d.thumb}">` : ''}</div>`).join('');
  dots.innerHTML = count > 1 ? Array.from({ length: count }, (_, i) => `<i${i ? '' : ' class="on"'}></i>`).join('') : '';
  $('#shScroll').scrollTop = 0;

  const sheet = $('#sheet');
  sheet.hidden = false; $('#scrim').classList.add('on');
  document.body.style.overflow = 'hidden';
  animateSheet(true, tile);
  if ((n === 1 || n === 24) && fresh) setTimeout(() => confetti(), reduced ? 0 : 350);

  if (count) {
    const photos = await store.getPhotos(n, count);
    if (sheetN !== n) return;
    const slides = gal.querySelectorAll('.slide');
    photos.forEach((src, i) => {
      const s = slides[i]; if (!s) return;
      s.innerHTML = `<div class="blur" style="background-image:url('${src}')"></div><img alt="Billede ${i + 1} fra ${esc(dayLabel(n))}" src="${src}">`;
      s.classList.remove('loading');
    });
    slides.forEach((s, i) => { if (i >= photos.length) s.remove(); });
    if (photos.length < 2) dots.innerHTML = '';
  }
  $('#shClose').focus({ preventScroll: true });
}
$('#gallery').addEventListener('scroll', () => {
  const g = $('#gallery'), i = Math.round(g.scrollLeft / g.clientWidth);
  $('#dots').querySelectorAll('i').forEach((d, k) => d.classList.toggle('on', k === i));
}, { passive: true });

// FLIP between the tile and the full sheet, so the memory grows out of its hatch and returns to it.
function tileDelta(tile) {
  const sheet = $('#sheet');
  const prev = sheet.style.transform; sheet.style.transform = 'none';
  const f = sheet.getBoundingClientRect(); sheet.style.transform = prev;
  const r = tile?.isConnected ? tile.getBoundingClientRect() : null;
  if (!r || !r.width) return null;
  return `translate(${r.left - f.left}px, ${r.top - f.top}px) scale(${r.width / f.width}, ${r.height / f.height})`;
}
function animateSheet(opening, tile, fromY = 0) {
  const sheet = $('#sheet'), inner = $('#shScroll');
  const t = tileDelta(tile) || 'translateY(100%)';
  sheet.getAnimations().forEach(a => a.cancel()); inner.getAnimations().forEach(a => a.cancel());
  if (opening) {
    sheet.animate([{ transform: t, borderRadius: '6px', opacity: 0.6 }, { transform: 'none', opacity: 1 }], spring(0.5, 0));
    inner.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, delay: 90, easing: 'ease-out', fill: 'backwards' });
    return Promise.resolve();
  }
  inner.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: 'ease-in', fill: 'forwards' });
  const a = sheet.animate([{ transform: `translateY(${fromY}px)`, opacity: 1 }, { transform: t, borderRadius: '6px', opacity: 0.4 }], { ...spring(0.42, 0), fill: 'forwards' });
  return a.finished;
}
let closing = false;
async function closeSheet(fromY = 0) {
  const sheet = $('#sheet');
  if (sheet.hidden || closing) return;
  closing = true;
  $('#scrim').classList.remove('on');
  await animateSheet(false, sheetTile, fromY);
  sheet.hidden = true; sheet.style.transform = '';
  sheet.getAnimations().forEach(a => a.cancel()); $('#shScroll').getAnimations().forEach(a => a.cancel());
  document.body.style.overflow = ''; sheetN = 0; closing = false;
  sheetTile?.focus({ preventScroll: true });
}
$('#shClose').onclick = () => closeSheet();
$('#scrim').onclick = () => closeSheet();
addEventListener('keydown', e => { if (e.key === 'Escape') { if (!$('#editor').hidden) closeEditor(); else closeSheet(); } });

// Pull down to dismiss (touch), tracking the finger 1:1 and projecting the flick.
(() => {
  const sheet = $('#sheet'), scroller = $('#shScroll');
  let y0 = 0, x0 = 0, dy = 0, drag = false, decided = false, hist = [];
  sheet.addEventListener('touchstart', e => {
    if (e.touches.length !== 1) return;
    y0 = e.touches[0].clientY; x0 = e.touches[0].clientX; dy = 0; drag = false; decided = false; hist = [{ y: y0, t: e.timeStamp }];
  }, { passive: true });
  sheet.addEventListener('touchmove', e => {
    const t = e.touches[0], my = t.clientY - y0, mx = t.clientX - x0;
    if (!decided) {
      if (Math.abs(my) < 8 && Math.abs(mx) < 8) return;
      decided = true;
      drag = my > 0 && Math.abs(my) > Math.abs(mx) && scroller.scrollTop <= 0;
      if (drag) y0 = t.clientY;
    }
    if (!drag) return;
    e.preventDefault();
    dy = Math.max(0, t.clientY - y0);
    sheet.style.transform = `translateY(${dy}px)`;
    $('#scrim').style.opacity = String(Math.max(0.2, 1 - dy / 500));
    hist.push({ y: t.clientY, t: e.timeStamp }); if (hist.length > 5) hist.shift();
  }, { passive: false });
  sheet.addEventListener('touchend', () => {
    if (!drag) return;
    drag = false; $('#scrim').style.opacity = '';
    const a = hist[0], b = hist[hist.length - 1];
    const v = b && a && b.t > a.t ? ((b.y - a.y) / (b.t - a.t)) * 1000 : 0;
    if (dy + project(v, 0.99) > sheet.offsetHeight * 0.3) { closeSheet(dy); return; }
    const from = dy; sheet.style.transform = '';
    sheet.animate([{ transform: `translateY(${from}px)` }, { transform: 'none' }], spring(0.35, 0.15));
  });
})();

/* ---------- Confetti (gold, on the birthday and Christmas Eve) ---------- */
function confetti() {
  if (reduced) return;
  const c = $('#confetti'), x = c.getContext('2d'), dpr = devicePixelRatio || 1;
  c.width = innerWidth * dpr; c.height = innerHeight * dpr; x.scale(dpr, dpr);
  const cols = ['#f6dc96', '#e2bd6a', '#c9973d', '#fff4d6', '#b8862f'];
  const P = Array.from({ length: 140 }, () => ({
    x: innerWidth / 2 + (Math.random() - 0.5) * 80, y: innerHeight * 0.35,
    vx: (Math.random() - 0.5) * 13, vy: -Math.random() * 13 - 4, r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3,
    w: 5 + Math.random() * 6, h: 3 + Math.random() * 4, c: cols[(Math.random() * cols.length) | 0],
  }));
  const t0 = performance.now();
  (function f(now) {
    const k = (now - t0) / 1000; x.clearRect(0, 0, innerWidth, innerHeight);
    for (const p of P) {
      p.vy += 0.32; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      x.save(); x.translate(p.x, p.y); x.rotate(p.r); x.globalAlpha = Math.max(0, 1 - k / 3.2);
      x.fillStyle = p.c; x.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 2))); x.restore();
    }
    if (k < 3.3) requestAnimationFrame(f); else x.clearRect(0, 0, innerWidth, innerHeight);
  })(t0);
}

/* ---------- Soft snowfall in the background ---------- */
(() => {
  if (reduced) return;
  const c = $('#snow'), x = c.getContext('2d');
  let W, H, flakes;
  const size = () => {
    const dpr = Math.min(devicePixelRatio || 1, 2); W = innerWidth; H = innerHeight;
    c.width = W * dpr; c.height = H * dpr; x.setTransform(dpr, 0, 0, dpr, 0, 0);
    flakes = Array.from({ length: Math.round(Math.min(70, W / 12)) }, () => ({ x: Math.random() * W, y: Math.random() * H, r: 0.6 + Math.random() * 1.6, s: 0.15 + Math.random() * 0.45, d: Math.random() * 6 }));
  };
  size(); addEventListener('resize', size);
  (function f(t) {
    if (!document.hidden) {
      x.clearRect(0, 0, W, H);
      for (const p of flakes) {
        p.y += p.s; p.x += Math.sin(t / 2400 + p.d) * 0.2;
        if (p.y > H + 4) { p.y = -4; p.x = Math.random() * W; }
        x.globalAlpha = 0.12 + p.r * 0.08; x.fillStyle = '#fff3d6';
        x.beginPath(); x.arc(p.x, p.y, p.r, 0, 7); x.fill();
      }
    }
    requestAnimationFrame(f);
  })(0);
})();

/* ---------- Owner ---------- */
async function openAdmin() {
  S.preview = false;
  show('admin');
  await refreshDays();
  fillSettingsForm();
  renderPeople();
}
async function refreshDays() {
  try { S.days = await store.getDays(); } catch (e) { toast(authMsg(e)); }
  renderDayList();
}
function isReady(d) { return d && (d.title || d.text) && d.photoCount; }
function renderDayList() {
  const ready = Array.from({ length: 24 }, (_, i) => S.days[i + 1]).filter(isReady).length;
  $('#progBar').style.width = (ready / 24) * 100 + '%';
  $('#progTxt').textContent = `${ready} af 24 klar`;
  const ul = $('#dayList'); ul.innerHTML = '';
  for (let n = 1; n <= 24; n++) {
    const d = S.days[n];
    const status = !d ? 'Tom' : isReady(d) ? `${d.photoCount} billede${d.photoCount > 1 ? 'r' : ''}${d.text ? ' · tekst' : ''}` : (d.photoCount ? 'Mangler tekst' : 'Mangler billede');
    const li = document.createElement('li');
    li.innerHTML = `<button class="day-row" type="button">
      <span class="n">${n}</span>
      <span class="th"${d?.thumb ? ` style="background-image:url('${d.thumb}')"` : ''}>${d?.thumb ? '' : '+'}</span>
      <span class="meta"><span class="t">${esc(d?.title || dayLabel(n))}</span><span class="s${isReady(d) ? '' : ' todo'}">${status}</span></span>
      <span class="chev">›</span></button>`;
    li.firstElementChild.onclick = () => openEditor(n);
    ul.append(li);
  }
}

// Segmented control
$('#seg').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const tabs = [...$('#seg').querySelectorAll('button')], i = tabs.indexOf(b);
  tabs.forEach(t => t.setAttribute('aria-selected', String(t === b)));
  $('.seg-pill').style.transform = `translateX(${i * 100}%)`;
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('on', t.id === 'tab-' + b.dataset.tab));
  if (b.dataset.tab === 'people') renderPeople();
});

// Settings
function fillSettingsForm() {
  const f = $('#setForm');
  for (const k of Object.keys(DEFAULT_SETTINGS)) if (f.elements[k]) f.elements[k].value = S.settings[k] || '';
}
$('#setForm').onsubmit = async e => {
  e.preventDefault();
  const f = e.target, s = {};
  for (const k of Object.keys(DEFAULT_SETTINGS)) s[k] = f.elements[k].value.trim() || DEFAULT_SETTINGS[k];
  try { await store.saveSettings(s); S.settings = s; applySettings(); toast('Gemt'); } catch (err) { toast(authMsg(err)); }
};

// People (the viewer's login)
function friendlyPassword() {
  const w = ['Stjerne', 'Nisse', 'Gran', 'Sne', 'Kakao', 'Lys', 'Kane', 'Pebernød', 'Hjerte', 'Mandel'];
  const a = new Uint32Array(3); crypto.getRandomValues(a);
  return `${w[a[0] % w.length]}-${1000 + (a[1] % 9000)}-${w[a[2] % w.length].toLowerCase()}`.replace('ø', 'o');
}
const appLink = () => location.origin + location.pathname;
async function renderPeople(created) {
  const box = $('#tab-people');
  try { S.members = await store.listMembers(); } catch { S.members = []; }
  const name = S.settings.name || 'Far';
  const cards = S.members.map(m => {
    const op = (m.opened || []).slice().sort((a, b) => a - b);
    return `<div class="card person">
      <h3>${esc(m.name || name)}</h3><p class="muted">${esc(m.email)}</p>
      <p class="hint">${op.length ? 'Har åbnet:' : 'Har ikke åbnet nogen låger endnu.'}</p>
      ${op.length ? `<div class="opened-chips">${op.map(n => `<span>${n}</span>`).join('')}</div>` : ''}
      <button class="link danger" data-rm="${esc(m.uid)}" type="button" style="padding-left:0">Fjern adgang</button>
    </div>`;
  }).join('');
  const send = created ? `<div class="card person">
      <h3>Send dette til ${esc(created.name)}</h3>
      <p class="hint">Adgangskoden vises kun nu. Kopiér den og send den med linket.</p>
      <div class="copy-row" style="margin-top:10px"><code>${esc(created.email)} · ${esc(created.pass)}</code><button class="btn small gold" type="button" id="copyLogin">Kopiér</button></div>
    </div>` : '';
  box.innerHTML = `<div class="people">
    ${send}
    <div class="card"><p class="ed-label" style="margin-bottom:6px">Link til kalenderen</p>
      <div class="copy-row"><code>${esc(appLink())}</code><button class="btn small ghost" type="button" id="copyLink">Kopiér</button></div>
      <p class="hint" style="margin-top:10px">På iPhone: åbn linket i Safari → Del → “Føj til hjemmeskærm”, så ligger kalenderen som en app.</p>
    </div>
    ${cards}
    <form class="card form" id="memberForm">
      <p class="ed-label" style="margin:0">${S.members.length ? 'Giv en til adgang' : `Opret ${esc(name.toLowerCase())}s login`}</p>
      <label class="field"><span>Navn</span><input name="name" value="${S.members.length ? '' : esc(name)}" required maxlength="40"></label>
      <label class="field"><span>Hans email</span><input name="email" type="email" autocomplete="off" autocapitalize="off" spellcheck="false" required></label>
      <label class="field"><span>Adgangskode</span><div class="inline-row"><input name="pass" required minlength="6" autocomplete="off" spellcheck="false"><button class="btn small ghost" type="button" id="genPass">Lav en</button></div></label>
      <p class="form-msg" id="memberMsg"></p>
      <button class="btn gold" type="submit">Opret login</button>
    </form>
  </div>`;
  $('#copyLink').onclick = () => copy(appLink());
  if (created) $('#copyLogin').onclick = () => copy(`${S.settings.title}\n${appLink()}\n\nEmail: ${created.email}\nAdgangskode: ${created.pass}`);
  const f = $('#memberForm');
  $('#genPass').onclick = () => { f.elements.pass.value = friendlyPassword(); };
  if (!f.elements.pass.value) f.elements.pass.value = friendlyPassword();
  f.onsubmit = async e => {
    e.preventDefault();
    const btn = f.querySelector('[type=submit]'), msg = $('#memberMsg');
    const v = { name: f.elements.name.value.trim(), email: f.elements.email.value.trim(), pass: f.elements.pass.value };
    btn.disabled = true; msg.textContent = '';
    try { await store.createMember(v.name, v.email, v.pass); toast('Login oprettet'); renderPeople(v); }
    catch (err) { msg.textContent = authMsg(err); btn.disabled = false; }
  };
  box.querySelectorAll('[data-rm]').forEach(b => b.onclick = async () => {
    if (!confirm('Fjern adgangen til kalenderen? Kontoen kan ikke længere se lågerne.')) return;
    try { await store.removeMember(b.dataset.rm); toast('Adgang fjernet'); renderPeople(); } catch (err) { toast(authMsg(err)); }
  });
}

// Preview as the viewer
(() => {
  const sel = $('#pvDay');
  sel.innerHTML = `<option value="0">30. nov</option>` + Array.from({ length: 24 }, (_, i) => `<option value="${i + 1}">${i + 1}. dec</option>`).join('');
})();
$('#previewBtn').onclick = () => {
  S.preview = true; S.opened = new Set();
  $('#pvDay').value = String(Math.max(1, openCount(cphToday())));
  sessionStorage.removeItem('jk.intro');
  openCalendar();
};
$('#pvDay').onchange = () => { S.count = +$('#pvDay').value; S.opened = new Set(); renderGrid(); renderSub(); };
$('#pvExit').onclick = () => { closeSheet(); openAdmin(); };

/* ---------- Day editor ---------- */
const ED = { n: 0, photos: [], dirty: false, oldCount: 0, snapshot: '' };
async function openEditor(n) {
  const d = S.days[n] || {};
  Object.assign(ED, { n, photos: [], dirty: false, oldCount: d.photoCount || 0 });
  $('#edTitle').textContent = `Låge ${n} · ${n}. dec`;
  const f = $('#edForm');
  f.elements.title.value = d.title || ''; f.elements.when.value = d.when || ''; f.elements.text.value = d.text || '';
  ED.snapshot = formSnap();
  $('#edMsg').textContent = '';
  $('#edSave').disabled = false;
  const ed = $('#editor'); ed.hidden = false; document.body.style.overflow = 'hidden';
  ed.animate([{ transform: 'translateY(100%)' }, { transform: 'none' }], spring(0.45, 0));
  ED.loading = ED.oldCount;
  renderEdPhotos();
  if (ED.oldCount) {
    const photos = await store.getPhotos(n, ED.oldCount);
    if (ED.n !== n) return;
    ED.photos = photos; ED.loading = 0; renderEdPhotos();
  }
}
const formSnap = () => { const f = $('#edForm'); return [f.elements.title.value, f.elements.when.value, f.elements.text.value].join('\u0001'); };
function renderEdPhotos() {
  const box = $('#edPhotos');
  const tiles = ED.photos.map((src, i) => `<div class="ed-ph" style="background-image:url('${src}')" data-i="${i}" title="${i ? 'Tryk for at gøre til forside' : 'Forside'}">
      ${i === 0 ? '<span class="first">Forside</span>' : ''}<button class="x" type="button" data-x="${i}" aria-label="Fjern billede">✕</button></div>`);
  for (let i = 0; i < (ED.loading || 0); i++) tiles.push('<div class="ed-ph busy"></div>');
  if (!ED.loading && ED.photos.length < MAX_PHOTOS) tiles.push('<button class="ed-add" type="button" id="edAdd"><b>+</b>Tilføj</button>');
  box.innerHTML = tiles.join('');
  $('#edAdd')?.addEventListener('click', () => $('#edFile').click());
  box.querySelectorAll('[data-x]').forEach(b => b.onclick = e => { e.stopPropagation(); ED.photos.splice(+b.dataset.x, 1); ED.dirty = true; renderEdPhotos(); });
  box.querySelectorAll('.ed-ph[data-i]').forEach(t => t.onclick = () => {
    const i = +t.dataset.i; if (!i) return;
    ED.photos.unshift(...ED.photos.splice(i, 1)); ED.dirty = true; renderEdPhotos();
  });
}
$('#edFile').onchange = async e => {
  const files = [...e.target.files].slice(0, MAX_PHOTOS - ED.photos.length); e.target.value = '';
  if (!files.length) return;
  ED.loading = files.length; renderEdPhotos();
  for (const file of files) {
    try { ED.photos.push(await compress(file, 1600, 880000)); ED.dirty = true; }
    catch { toast('Et billede kunne ikke læses. Prøv JPG eller PNG.'); }
    ED.loading--; renderEdPhotos();
  }
};
async function decode(src) {
  if (typeof src !== 'string') {
    try { return await createImageBitmap(src, { imageOrientation: 'from-image' }); } catch {}
    src = URL.createObjectURL(src);
  }
  const img = new Image(); img.src = src; await img.decode(); return img;
}
// Resize + JPEG-encode until the data URL fits in one Firestore document.
async function compress(fileOrUrl, max, maxChars) {
  const img = await decode(fileOrUrl);
  let w = img.width, h = img.height, scale = Math.min(1, max / Math.max(w, h));
  for (let tries = 0; tries < 6; tries++) {
    const c = document.createElement('canvas'); c.width = Math.round(w * scale); c.height = Math.round(h * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    for (let q = 0.86; q >= 0.5; q -= 0.09) {
      const url = c.toDataURL('image/jpeg', q);
      if (url.length <= maxChars) return url;
    }
    scale *= 0.8;
  }
  throw new Error('too big');
}
async function closeEditor(force) {
  const ed = $('#editor'); if (ed.hidden) return;
  if (!force && (ED.dirty || formSnap() !== ED.snapshot) && !confirm('Kassér ændringerne?')) return;
  ED.n = 0;
  await ed.animate([{ transform: 'none' }, { transform: 'translateY(100%)' }], { ...spring(0.35, 0), fill: 'forwards' }).finished;
  ed.hidden = true; ed.getAnimations().forEach(a => a.cancel()); document.body.style.overflow = '';
}
$('#edCancel').onclick = () => closeEditor();
$('#edSave').onclick = async () => {
  if (ED.loading) { toast('Vent til billederne er klar'); return; }
  const f = $('#edForm'), n = ED.n, btn = $('#edSave'), msg = $('#edMsg');
  btn.disabled = true; msg.className = 'form-msg ok';
  try {
    const thumb = ED.photos[0] ? await compress(ED.photos[0], 440, 70000) : '';
    const meta = { title: f.elements.title.value.trim(), when: f.elements.when.value.trim(), text: f.elements.text.value.trim(), photoCount: ED.photos.length, thumb };
    await store.saveDay(n, meta, ED.dirty ? ED.photos : null, ED.oldCount, (i, k) => { msg.textContent = `Gemmer billede ${i} af ${k}…`; });
    S.days[n] = meta; renderDayList();
    msg.textContent = '';
    await closeEditor(true);
    toast(`Låge ${n} er gemt`);
  } catch (err) {
    console.error(err); msg.className = 'form-msg'; msg.textContent = authMsg(err); btn.disabled = false;
  }
};

/* ---------- Start ---------- */
(async () => {
  try { await store.init(); }
  catch (e) { console.error(e); notice('Ingen forbindelse', 'Kalenderen kunne ikke hentes. Tjek internettet og prøv igen.', 'Prøv igen', () => location.reload()); $('#noticeOut').hidden = true; return; }
  route();
})();

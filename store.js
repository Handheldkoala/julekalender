'use strict';
/* Julekalender data layer.
   Firebase (shared with the Lift Log project, but every collection here starts with "advent_"):
     advent_config/owner      {uid}                       who edits the calendar (claimed once)
     advent_config/settings   {title, name, coverLeft, coverRight, birthday}
     advent_members/{uid}     {name, email, opened:[n]}   accounts that may view the calendar
     advent_days/{n}          {title, when, text, photoCount, thumb, unlockAt, updatedAt}
     advent_photos/{n}-{i}    {image, unlockAt}
   The Firestore rules (firestore.rules) only hand a viewer a day once its unlockAt has passed.
   Add ?demo=owner or ?demo=far to the address to try the app with made-up data and no account. */

const FB_CONFIG = {
  apiKey: 'AIzaSyBU10g7hslXAnV0GinIkN2fo5MBvBwHZ1A',
  authDomain: 'liftlog-5baa0.firebaseapp.com',
  projectId: 'liftlog-5baa0',
  storageBucket: 'liftlog-5baa0.firebasestorage.app',
  messagingSenderId: '825907351672',
  appId: '1:825907351672:web:d449d69cf08f89bab15d8d',
};
const FB_V = '11.0.2';
const P = 'advent_';
const YEAR = 2026;
const MAX_PHOTOS = 4;

const DEFAULT_SETTINGS = {
  title: 'Fars julekalender',
  name: 'Far',
  coverLeft: 'Hver låge gemmer et minde fra vores tid sammen.',
  coverRight: 'Tillykke med fødselsdagen, og glædelig jul.',
  birthday: 'Tillykke med fødselsdagen!',
};

// Midnight in Copenhagen (CET, UTC+1 in December) on the given December day.
const unlockMs = n => Date.UTC(YEAR, 11, n) - 3600e3;

// Today's date in Copenhagen as YYYY-MM-DD.
function cphToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Copenhagen', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
// How many hatches are open on that date (0–24).
function openCount(today) {
  const start = `${YEAR}-12-01`;
  if (today < start) return 0;
  if (today >= `${YEAR}-12-24`) return 24;
  return +today.slice(8, 10);
}

/* ---------------- Firebase ---------------- */
class FirebaseStore {
  constructor() { this.demo = false; }

  async init() {
    const base = `https://www.gstatic.com/firebasejs/${FB_V}/`;
    const [appM, authM, fs] = await Promise.all(['firebase-app', 'firebase-auth', 'firebase-firestore'].map(n => import(base + n + '.js')));
    // A separate app name keeps this calendar's sign-in apart from Lift Log's on the same domain.
    const app = appM.initializeApp(FB_CONFIG, 'julekalender');
    Object.assign(this, { appM, authM, fs, app, auth: authM.getAuth(app), db: fs.getFirestore(app) });
    await this.auth.authStateReady();
  }
  get user() { return this.auth.currentUser; }
  d(...path) { return this.fs.doc(this.db, ...path); }

  signIn(email, pass) { return this.authM.signInWithEmailAndPassword(this.auth, email, pass); }
  signUp(email, pass) { return this.authM.createUserWithEmailAndPassword(this.auth, email, pass); }
  resetPassword(email) { return this.authM.sendPasswordResetEmail(this.auth, email); }
  signOut() { return this.authM.signOut(this.auth); }

  async role() {
    const u = this.user;
    if (!u) return 'none';
    let owner;
    try { owner = await this.fs.getDoc(this.d(P + 'config', 'owner')); }
    catch (e) { return e.code === 'permission-denied' ? 'norules' : Promise.reject(e); }
    if (!owner.exists()) return 'unclaimed';
    if (owner.data().uid === u.uid) return 'owner';
    try { const m = await this.fs.getDoc(this.d(P + 'members', u.uid)); return m.exists() ? 'member' : 'stranger'; }
    catch { return 'stranger'; }
  }
  claimOwner() { return this.fs.setDoc(this.d(P + 'config', 'owner'), { uid: this.user.uid }); }

  async getSettings() {
    try { const s = await this.fs.getDoc(this.d(P + 'config', 'settings')); return { ...DEFAULT_SETTINGS, ...(s.exists() ? s.data() : {}) }; }
    catch { return { ...DEFAULT_SETTINGS }; }
  }
  saveSettings(s) { return this.fs.setDoc(this.d(P + 'config', 'settings'), s); }

  async getMe() {
    try { const m = await this.fs.getDoc(this.d(P + 'members', this.user.uid)); return m.exists() ? m.data() : null; } catch { return null; }
  }
  markOpened(n) {
    return this.fs.updateDoc(this.d(P + 'members', this.user.uid), { opened: this.fs.arrayUnion(n) }).catch(() => {});
  }

  // Owner: every day. Viewer: only the days whose date has come (the rules refuse the rest).
  async getDays(upTo) {
    const out = {};
    if (upTo == null) {
      const snap = await this.fs.getDocs(this.fs.collection(this.db, P + 'days'));
      snap.forEach(x => { out[+x.id] = x.data(); });
      return out;
    }
    await Promise.all(Array.from({ length: upTo }, (_, i) => i + 1).map(async n => {
      try { const x = await this.fs.getDoc(this.d(P + 'days', String(n))); if (x.exists()) out[n] = x.data(); } catch {}
    }));
    return out;
  }
  async getPhotos(n, count) {
    const res = await Promise.all(Array.from({ length: count }, async (_, i) => {
      try { const x = await this.fs.getDoc(this.d(P + 'photos', `${n}-${i}`)); return x.exists() ? x.data().image : null; } catch { return null; }
    }));
    return res.filter(Boolean);
  }
  // photos: array of data URLs, or null to leave the stored photos alone.
  async saveDay(n, meta, photos, oldCount, progress) {
    const unlockAt = this.fs.Timestamp.fromMillis(unlockMs(n));
    if (photos) {
      for (let i = 0; i < photos.length; i++) {
        progress?.(i + 1, photos.length);
        await this.fs.setDoc(this.d(P + 'photos', `${n}-${i}`), { image: photos[i], unlockAt });
      }
      for (let i = photos.length; i < Math.max(oldCount, MAX_PHOTOS); i++) {
        await this.fs.deleteDoc(this.d(P + 'photos', `${n}-${i}`)).catch(() => {});
      }
    }
    await this.fs.setDoc(this.d(P + 'days', String(n)), { ...meta, unlockAt, updatedAt: this.fs.serverTimestamp() });
  }

  // Creates the viewer's login with a second Firebase app, so the owner stays signed in.
  async createMember(name, email, pass) {
    const app2 = this.appM.initializeApp(FB_CONFIG, 'julekalender-new-' + Date.now());
    const auth2 = this.authM.getAuth(app2);
    try {
      const r = await this.authM.createUserWithEmailAndPassword(auth2, email, pass);
      await this.fs.setDoc(this.d(P + 'members', r.user.uid), { name, email, opened: [] });
      await this.authM.signOut(auth2);
    } finally { this.appM.deleteApp(app2).catch(() => {}); }
  }
  async listMembers() {
    const snap = await this.fs.getDocs(this.fs.collection(this.db, P + 'members'));
    return snap.docs.map(x => ({ uid: x.id, ...x.data() }));
  }
  removeMember(uid) { return this.fs.deleteDoc(this.d(P + 'members', uid)); }
}

/* ---------------- Demo (no account, data stays in this tab) ---------------- */
class DemoStore {
  constructor(as) {
    this.demo = true;
    this.as = as === 'far' ? 'member' : 'owner';
    this.user = null;
    this.settings = { ...DEFAULT_SETTINGS };
    this.members = [{ uid: 'far', name: 'Far', email: 'far@eksempel.dk', opened: [] }];
    this.days = {}; this.photos = {};
    const tints = ['#3b5b8c', '#8c5b3b', '#4c7a5a', '#7a4c6e', '#5a6f86', '#86705a'];
    for (let n = 1; n <= 24; n++) {
      if (n % 7 === 0) continue;
      const svg = c => 'data:image/svg+xml;utf8,' + encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c}"/><stop offset="1" stop-color="#111"/></linearGradient></defs><rect width="800" height="1000" fill="url(#g)"/><circle cx="560" cy="300" r="140" fill="#fff" opacity=".12"/><text x="60" y="920" font-family="Georgia" font-size="90" fill="#fff" opacity=".5">Minde ${n}</text></svg>`);
      const count = n % 3 === 0 ? 2 : 1;
      this.photos[n] = Array.from({ length: count }, (_, i) => svg(tints[(n + i) % tints.length]));
      this.days[n] = {
        title: ['Fisketuren', 'Første cykeltur', 'Sommer i Skagen', 'Da vi byggede skuret', 'Juleaften 2015', 'Fodboldkampen'][n % 6],
        when: ['Juli 2012', 'Foråret 2010', 'Skagen, 2016', 'Efteråret 2018'][n % 4],
        text: 'Kan du huske den dag? Vi stod op før solen, og du lærte mig at binde den knude, jeg stadig bruger.\n\nTak for alle de små øjeblikke.',
        photoCount: count, thumb: this.photos[n][0],
      };
    }
  }
  async init() {}
  async signIn() { this.user = { uid: this.as === 'owner' ? 'me' : 'far' }; }
  async signUp() { return this.signIn(); }
  async resetPassword() {}
  async signOut() { this.user = null; }
  async role() { return this.user ? this.as : 'none'; }
  async claimOwner() {}
  async getSettings() { return { ...this.settings }; }
  async saveSettings(s) { this.settings = { ...s }; }
  async getMe() { return this.members[0]; }
  async markOpened(n) { const o = this.members[0].opened; if (!o.includes(n)) o.push(n); }
  async getDays(upTo) {
    const out = {};
    for (const [n, d] of Object.entries(this.days)) if (upTo == null || +n <= upTo) out[n] = { ...d };
    return out;
  }
  async getPhotos(n) { await new Promise(r => setTimeout(r, 250)); return [...(this.photos[n] || [])]; }
  async saveDay(n, meta, photos, _old, progress) {
    if (photos) { for (let i = 0; i < photos.length; i++) { progress?.(i + 1, photos.length); await new Promise(r => setTimeout(r, 300)); } this.photos[n] = photos; }
    this.days[n] = { ...meta };
  }
  async createMember(name, email) { this.members.push({ uid: 'm' + Date.now(), name, email, opened: [] }); }
  async listMembers() { return this.members.map(m => ({ ...m })); }
  async removeMember(uid) { this.members = this.members.filter(m => m.uid !== uid); }
}

function makeStore() {
  const demo = new URLSearchParams(location.search).get('demo');
  return demo != null ? new DemoStore(demo) : new FirebaseStore();
}

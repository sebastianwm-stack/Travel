// Zustand der App: letzter Stand vom Server plus abgeleitete Hilfen.
import { api, cacheState } from './api.js';
import { todayIn, daysBetween } from './ui.js';
import { frameOf } from './frame.js';
import { norm } from './geo.js';
import { standOf, weightOf, LATER } from './votes.js';
import { groupsFor, waitingFor } from './groups.js';

export const S = {
  data: null,        // Antwort von /api/trip
  offlineSince: null,
  listeners: new Set(),
};

export function setData(d, { cache = true } = {}) {
  S.data = d;
  if (cache) cacheState(d);
  S.listeners.forEach((fn) => fn());
}
export const onChange = (fn) => S.listeners.add(fn);

let lastJSON = '';
// Eigene Änderungen gehen vor: Eine Antwort, die davor losgeschickt wurde, ist veraltet und wird verworfen
let changes = 0, pending = 0;
let queue = Promise.resolve();
let locateChecks = 0;
export async function refresh() {
  const seen = changes;
  const d = await api('/trip');
  S.offlineSince = null;
  S.fresh = true; // ab hier zählt der Stand vom Server, nicht mehr der gespeicherte
  if (S.data && (pending || seen !== changes)) { refreshSoon(); return d; }
  // nur neu zeichnen, wenn sich wirklich etwas geändert hat
  const j = JSON.stringify(d);
  if (j !== lastJSON || !S.data) { lastJSON = j; setData(d); }
  // der Server sucht gerade die Lage von Orten: bald nochmal nachsehen (begrenzt, falls der Dienst klemmt)
  if (d.locating && locateChecks++ < 10) refreshSoon(6000);
  return d;
}
let refreshTimer;
export function refreshSoon(ms = 400) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => refresh().catch(() => {}), ms);
}

// Nach einer Änderung neu laden, Fehler zeigt der Aufrufer
// Änderung an den Server schicken. Mit `local` wird sie sofort angezeigt (optimistisch) und im
// Hintergrund gespeichert; ohne `local` wartet der Aufruf, bis der neue Stand geladen ist.
export async function mutate(path, opts, local) {
  if (local && S.data) {
    local(S.data);
    changes++; pending++;
    lastJSON = ''; // auch wenn der Server ablehnt, gilt danach wieder sein Stand
    S.listeners.forEach((fn) => fn());
    let wait = 400;
    try {
      // inOrder: nacheinander schicken, damit die letzte Stimme auch zuletzt ankommt
      if (!opts.inOrder) return await api(path, opts);
      const job = queue.then(() => api(path, opts));
      queue = job.catch(() => {});
      return await job;
    } catch (e) { wait = 0; throw e; }
    finally { changes++; pending--; refreshSoon(wait); }
  }
  const r = await api(path, opts);
  await refresh().catch(() => {});
  return r;
}

// Bausteine für sofortige Änderungen
export const localPlace = (id, fields) => (d) => { const p = d.places.find((x) => x.id === id); if (p) Object.assign(p, fields); };
export const localHeart = (id) => (d) => {
  const me = d.me.id;
  const i = d.hearts.findIndex(([p, m]) => p === id && m === me);
  if (i >= 0) d.hearts.splice(i, 1); else d.hearts.push([id, me, 1]);
  d.laters = (d.laters || []).filter((p) => p !== id);
};
export const localVote = (id, vote) => (d) => {
  const other = ([p, m]) => !(p === id && m === d.me.id);
  d.hearts = d.hearts.filter(other); d.nopes = (d.nopes || []).filter(other);
  if (vote > 0) d.hearts.push([id, d.me.id, vote]);
  if (vote < 0) d.nopes.push([id, d.me.id]);
  d.laters = (d.laters || []).filter((p) => p !== id);
  if (vote === LATER) d.laters.push(id);
  const p = d.places.find((x) => x.id === id); if (p) p.decision = null;
};

// ---------- Suche in den eigenen Orten ----------
export function matchPlaces(q, places = S.data.places) {
  const words = norm(q).split(' ').filter(Boolean);
  if (!words.length) return [];
  const out = [];
  for (const p of places) {
    const title = norm(p.title), rest = norm(`${p.area} ${p.note} ${p.cat}`);
    const glued = title.replace(/ /g, '');
    if (!words.every((w) => title.includes(w) || rest.includes(w) || glued.includes(w))) continue;
    const score = (title.startsWith(words[0]) ? 3 : 0) + words.filter((w) => title.includes(w) || glued.includes(w)).length * 2 + (p.day ? 0 : 0.5);
    out.push([score, p]);
  }
  return out.sort((a, b) => b[0] - a[0] || a[1].title.localeCompare(b[1].title, 'de')).map(([, p]) => p);
}

// ---------- Ableitungen ----------
// Anreise und Abreise aus den Flugdaten (Landung, Hotel, Check-out, ab zum Flughafen)
export const frame = () => frameOf(S.data.trip, S.data.items);

// Wetter je Reisetag: einmal laden, nach drei Stunden neu
const wx = { trip: null, at: 0, days: {}, loading: false };
const WXKEY = (id) => `rb.wx.${id}`;
export function weatherOf(day) {
  const t = S.data.trip;
  // zuletzt gesehenes Wetter aus dem Speicher, falls gerade kein Netz da ist
  if (wx.trip !== t.id && !wx.loading) { try { const c = JSON.parse(localStorage.getItem(WXKEY(t.id)) || 'null'); if (c) Object.assign(wx, { trip: t.id, at: 0, days: c }); } catch { /* egal */ } }
  if ((wx.trip !== t.id || Date.now() - wx.at > 3 * 3600e3) && !wx.loading) {
    wx.loading = true;
    api('/weather')
      .then((r) => { Object.assign(wx, { trip: t.id, at: Date.now(), days: r.days || {} }); try { localStorage.setItem(WXKEY(t.id), JSON.stringify(wx.days)); } catch { /* egal */ } window.dispatchEvent(new Event('rb:render')); })
      .catch(() => { Object.assign(wx, { trip: t.id, at: Date.now() - 3 * 3600e3 + 5 * 60e3 }); })
      .finally(() => { wx.loading = false; });
  }
  return wx.trip === t.id ? wx.days[day] || null : null;
}

export const me = () => S.data.me;
export const trip = () => S.data.trip;
export const member = (id) => S.data.members.find((m) => m.id === id);
export const place = (id) => S.data.places.find((p) => p.id === id);

// Abstimmung in drei Stufen (votes.js), je Reise eingestellt. Sonst zählen Herzen.
export const steps = () => trip().voting === 'stufen';
export function votesOf(placeId) {
  const v = new Map();
  for (const [p, m, l] of S.data.hearts) if (p === placeId) v.set(m, l || 1);
  for (const [p, m] of S.data.nopes || []) if (p === placeId) v.set(m, -1);
  return v;
}
export const isLater = (placeId) => (S.data.laters || []).includes(placeId);
export const myVote = (placeId) => votesOf(placeId).get(S.data.me.id) || 0;
// Wie oft ich "Unbedingt" vergeben habe (auch für schon geplante Orte), immer aus den aktuellen Stimmen
export const mustList = () => S.data.places.filter((p) => myVote(p.id) === 2);
const ids = () => S.data.members.map((m) => m.id);
export const standFor = (p) => standOf(votesOf(p.id), ids(), p.decision);
// Ähnliche Orte, die alle wollen (groups.js). Nur mit den drei Stufen, dort lässt sich die Grenze auch einstellen.
export const groupsNow = () => {
  if (!steps()) return [];
  const w = (p) => weightOf(votesOf(p.id), ids(), p.decision), all = S.data.places.filter((p) => ['ja', 'zeit'].includes(standFor(p)));
  all.sort((a, b) => w(b) - w(a) || (b.g?.rating || 0) - (a.g?.rating || 0) || a.title.localeCompare(b.title, 'de'));
  return groupsFor(all, { limits: trip().limits, duels: S.data.duels, members: ids() });
};
export const groupsWaiting = () => (steps() ? waitingFor(S.data.places, (p) => votesOf(p.id), me().id, ids()) : new Map());
export const scoreOf = (p) => (steps() ? (myVote(p.id) ? weightOf(votesOf(p.id), ids(), p.decision) ?? -1 : 0) : heartsOf(p.id).length);

export function heartsOf(placeId) {
  // Bei drei Stufen sieht man die anderen erst, wenn man selbst abgestimmt hat
  if (steps() && !myVote(placeId)) return [];
  return S.data.hearts.filter(([p]) => p === placeId).map(([, m]) => member(m)).filter(Boolean);
}
export const iHeart = (placeId) => S.data.hearts.some(([p, m]) => p === placeId && m === S.data.me.id);
export const commentsOf = (target) => S.data.comments.filter((c) => c.target === target);

// Abschnitte des Tages (statt fester Uhrzeiten)
export const SLOTS = ['frueh', 'vormittag', 'mittag', 'nachmittag', 'abend'];
export const SLOT_LABEL = { frueh: 'Frühstück', vormittag: 'Vormittag', mittag: 'Mittag', nachmittag: 'Nachmittag', abend: 'Abend' };
export function slotOf(p) {
  if (SLOTS.includes(p.slot)) return p.slot;
  if (!p.time) return null;
  const [h, m] = p.time.split(':').map(Number);
  const x = h + m / 60;
  return x < 10.5 ? 'frueh' : x < 12 ? 'vormittag' : x < 14.5 ? 'mittag' : x < 17.5 ? 'nachmittag' : 'abend';
}
export const whenLabel = (p) => p.time || SLOT_LABEL[slotOf(p)] || 'Zeit offen';
const slotIdx = (p) => { const s = slotOf(p); return s ? SLOTS.indexOf(s) : 9; };
const byTime = (a, b) => slotIdx(a) - slotIdx(b) || (a.time || '99:99').localeCompare(b.time || '99:99') || a.ord - b.ord;
export const stopsOf = (day) => S.data.places.filter((p) => p.day === day).sort(byTime);
export const pool = () => S.data.places.filter((p) => !p.day);

// Phase der Reise aus Sicht von heute (Ortszeit am Ziel)
export function phase() {
  const t = trip();
  const today = todayIn(t.tz);
  if (!t.start || !t.end) return { kind: 'open', today };
  if (today < t.start) return { kind: 'before', today, days: daysBetween(today, t.start) };
  if (today > t.end) return { kind: 'after', today };
  return { kind: 'during', today, index: daysBetween(t.start, today) };
}

export function defaultDay() {
  const p = phase();
  const days = trip().days;
  if (p.kind === 'during') return p.today;
  return days[0] || null;
}

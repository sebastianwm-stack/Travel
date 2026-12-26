// Lage von Orten: wo die Suche ansetzt (Reiseziel, solange noch kein Ort eine Lage hat) und das Nachschlagen
// von Orten, die nur mit Namen gespeichert sind. Übernommen wird nur, was sicher passt. Den Rest setzt man
// im Ort-Fenster von Hand ("Lage setzen").
import { S, norm, refresh } from './state.js';
import { api } from './api.js';
import { photon, searchPlaces } from './search.js';

// ---------- Reiseziel ----------
const RKEY = (dest) => `rb.dest.${norm(dest)}`;
const regions = new Map();

// Mitte und Ausdehnung des Reiseziels: { lat, lng, zoom, box: [west, süd, ost, nord] | null }
export function regionFrom(features) {
  const f = (features || []).find((x) => ['place', 'boundary'].includes(x.properties?.osm_key));
  if (!f) return null;
  const [lng, lat] = f.geometry.coordinates;
  const e = f.properties.extent;
  const box = e?.length === 4 ? [Math.min(e[0], e[2]), Math.min(e[1], e[3]), Math.max(e[0], e[2]), Math.max(e[1], e[3])] : null;
  const span = box ? Math.max(box[2] - box[0], box[3] - box[1]) : 0;
  return { lat, lng, zoom: span > 3 ? 6 : span > 1.2 ? 9 : 12, box };
}
export function regionOf(dest) {
  const key = norm(dest);
  if (!key) return Promise.resolve(null);
  if (regions.has(key)) return regions.get(key);
  const job = (async () => {
    try { const c = JSON.parse(localStorage.getItem(RKEY(dest)) || 'null'); if (c) return c; } catch { /* neu holen */ }
    // bei mehreren Zielen ("Kopenhagen und Malmö") zählt das erste
    const r = regionFrom(await photon({ q: dest.split(/,|&|\+|\/| und /)[0].trim(), limit: '8', lang: 'en' }));
    if (r) try { localStorage.setItem(RKEY(dest), JSON.stringify(r)); } catch { /* egal */ }
    return r;
  })();
  regions.set(key, job);
  job.catch(() => regions.delete(key)); // ohne Netz: beim nächsten Mal wieder versuchen
  return job;
}

// Wo die Suche ansetzt: Mitte der Orte, sonst die Unterkunft, sonst das Reiseziel
export async function searchNear() {
  const ps = S.data.places.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  if (ps.length) return { lat: ps.reduce((n, p) => n + p.lat, 0) / ps.length, lng: ps.reduce((n, p) => n + p.lng, 0) / ps.length };
  const { hotel, dest } = S.data.trip;
  if (Number.isFinite(hotel?.lat)) return { lat: hotel.lat, lng: hotel.lng };
  return regionOf(dest).catch(() => null);
}

// ---------- Orte ohne Lage nachschlagen ----------
const FILL = new Set(['the', 'der', 'die', 'das', 'und', 'and', 'of', 'in', 'im', 'at', 'am', 'an', 'a', 'de', 'la', 'le']);
const words = (s, drop) => new Set(norm(s).split(' ').filter((w) => w && !FILL.has(w) && !drop?.has(w)));
const subset = (a, b) => [...a].every((w) => b.has(w));
const rad = (x) => (x * Math.PI) / 180;
const km = (a, b) => 12742 * Math.asin(Math.sqrt(Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2));
const spread = (list) => Math.max(0, ...list.map((r) => km(list[0], r)));

// Zusätze wie " – noch nicht gebucht" oder "(Tipp von Oma)" gehören nicht zum Namen
export const coreTitle = (t) => String(t || '').split(/\s[–—-]\s|\(/)[0].trim();

const inRegion = (r, g) => {
  if (!g.box) return km(r, g) < 40;
  const pad = 0.3; // Ausflugsziele am Stadtrand zählen mit
  return r.lng >= g.box[0] - pad && r.lat >= g.box[1] - pad && r.lng <= g.box[2] + pad && r.lat <= g.box[3] + pad;
};

// Den einen sicheren Treffer finden, sonst null
export function pickSure(place, results, dest, region) {
  const drop = words(dest);
  const title = words(coreTitle(place.title), drop);
  if (!title.size) return null;
  let ok = results.filter((r) => {
    const name = words(r.title, drop);
    // alle Wörter des Treffers stehen im Titel, und was im Titel übrig bleibt, steht in der Adresse
    if (!name.size || !subset(name, title) || !inRegion(r, region)) return false;
    if (![...title].every((w) => name.has(w) || words(r.address).has(w))) return false;
    // ein einzelnes Wort ("Rooftop", "Frühstück") heißt schnell auch irgendein Lokal so
    return title.size > 1 || !['shop', 'amenity', 'building', 'highway', 'office'].includes(r.key);
  });
  if (spread(ok) > 1.5) {
    // mehrere Filialen oder Straßen gleichen Namens: nur, wenn die Gegend entscheidet
    const area = words(place.area, drop);
    const hits = (r) => [...words(`${r.address} ${r.post}`, drop)].filter((w) => area.has(w) && !title.has(w)).length;
    const best = Math.max(...ok.map(hits));
    ok = best ? ok.filter((r) => hits(r) === best) : [];
    if (spread(ok) > 1.5) return null;
  }
  const r = ok[0];
  // Viertel und Straßen haben nur eine ungefähre Lage, dort führt der Name besser zum Ziel
  return r ? { lat: r.lat, lng: r.lng, approx: r.type !== 'house' } : null;
}

// Im Hintergrund, jeder Ort nur einmal (für alle Geräte). Ohne Netz geht es beim nächsten Öffnen weiter.
let running = false;
export async function fillLocations({ pause = 1000 } = {}) {
  const open = (p) => !Number.isFinite(p.lat) && !p.geoTried;
  const { id: tripId, dest } = S.data.trip;
  if (running || !dest || !S.data.places.some(open)) return 0;
  running = true;
  let found = 0, tried = 0;
  try {
    const region = await regionOf(dest);
    if (!region) return 0;
    for (const p of S.data.places.filter(open)) {
      if (S.data.trip.id !== tripId) break;
      const core = coreTitle(p.title);
      const q = subset(words(dest), words(core)) ? core : `${core} ${dest}`;
      const hit = pickSure(p, await searchPlaces(q, region), dest, region);
      await api(`/places/${p.id}`, { method: 'PATCH', body: hit ? { ...hit, auto: true } : { geoTried: true } });
      tried++;
      if (hit) found++;
      await new Promise((r) => setTimeout(r, pause));
    }
  } catch { /* gedrosselt oder ohne Netz */ }
  finally { running = false; }
  if (tried) await refresh().catch(() => {});
  return found;
}

// Orte finden: gemeinsame Regeln für App und Server (reine Funktionen, ohne Netz).
// Beide Quellen (Photon beim Tippen, Nominatim beim Nachschlagen auf dem Server) werden auf dieselbe Form gebracht:
// { title, address, post, key, type: 'house' | ungenauer, lat, lng }

// unempfindlich für Groß/klein, Akzente, Apostrophe
export const norm = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’‘`´]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9äöüß]+/g, ' ').trim();

// ---------- Reiseziel ----------
// Mitte und Ausdehnung: { lat, lng, zoom, box: [west, süd, ost, nord] | null }
export function regionOfBox(lat, lng, e) {
  const box = e?.length === 4 ? [Math.min(e[0], e[2]), Math.min(e[1], e[3]), Math.max(e[0], e[2]), Math.max(e[1], e[3])] : null;
  const span = box ? Math.max(box[2] - box[0], box[3] - box[1]) : 0;
  return { lat, lng, zoom: span > 3 ? 6 : span > 1.2 ? 9 : 12, box };
}
export function regionFrom(features) {
  const f = (features || []).find((x) => ['place', 'boundary'].includes(x.properties?.osm_key));
  return f ? regionOfBox(f.geometry.coordinates[1], f.geometry.coordinates[0], f.properties.extent) : null;
}
// bei mehreren Zielen ("Kopenhagen und Malmö") zählt das erste
export const firstDest = (dest) => String(dest || '').split(/,|&|\+|\/| und /)[0].trim();

// ---------- Sichere Treffer ----------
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
const withDest = (q, dest) => (subset(words(dest), words(q)) ? q : `${q}, ${dest}`);

// Bleibt vom Titel etwas übrig, wenn man das Reiseziel weglässt?
const named = (place, dest) => words(coreTitle(place.title), words(dest)).size > 0;
export const titleQuery = (place, dest) => (named(place, dest) ? withDest(coreTitle(place.title), dest) : null);

// Den einen sicheren Treffer zum Namen finden, sonst null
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
  if (!ok.length) return null;
  // passt die Gegend, geht dieser Treffer vor; mehrere Filialen ohne passende Gegend sind nicht sicher
  const area = words(place.area, drop);
  const hits = (r) => [...words(`${r.address} ${r.post || ''}`, drop)].filter((w) => area.has(w) && !title.has(w)).length;
  const best = Math.max(...ok.map(hits));
  if (best) ok = ok.filter((r) => hits(r) === best);
  if (spread(ok) > 1.5) return null;
  // Viertel und Straßen haben nur eine ungefähre Lage, dort führt der Name besser zum Ziel
  return { lat: ok[0].lat, lng: ok[0].lng, approx: ok[0].type !== 'house' };
}

// Steht in der Gegend eine Adresse ("28 Greek Street, London W1D 5DQ")? Dann danach suchen: ganz, sonst nur die Straße.
const street = (place) => coreTitle(String(place.area || '').split(',')[0]);
export function addressQueries(place, dest) {
  const area = String(place.area || '').trim();
  if (!named(place, dest) || !/\d/.test(area) || ![...words(street(place), words(dest))].some((w) => !/\d/.test(w))) return [];
  return [...new Set([withDest(area, dest), withDest(street(place), dest)])];
}
export function pickAddress(place, results, dest, region) {
  const drop = words(dest);
  const st = words(street(place), drop);
  const name = [...st].filter((w) => !/\d/.test(w)), num = [...st].filter((w) => /\d/.test(w));
  let ok = results.filter((r) => { const a = words(`${r.title} ${r.address}`); return name.length && name.every((w) => a.has(w)) && inRegion(r, region); });
  const codes = [...words(place.area, drop)].filter((w) => /\d/.test(w) && !num.includes(w));
  const same = ok.filter((r) => { const a = words(`${r.address} ${r.post || ''}`); return codes.some((w) => a.has(w)); });
  if (same.length) ok = same;
  if (!ok.length || spread(ok) > 1.5) return null;
  const exact = ok.find((r) => r.type === 'house' && num.length && num.every((w) => words(r.address).has(w)));
  const r = exact || ok[0];
  return { lat: r.lat, lng: r.lng, approx: !exact };
}

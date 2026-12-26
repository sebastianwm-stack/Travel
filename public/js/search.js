// Ortssuche für alle Suchfelder. Beim Tippen: Google (wenn ein Schlüssel da ist), sonst Photon (komoot, ohne Schlüssel).
// Photon ist nicht von überall erreichbar. Dann, oder wenn nichts dabei ist, sucht der Knopf "Suchen" bzw. die
// Eingabetaste über unseren Server bei OpenStreetMap. Dieser Weg darf laut Nutzungsregeln nie beim Tippen laufen.
import { api } from './api.js';
import { S } from './state.js';
import { searchNear } from './locate.js';
import { esc, ICON } from './ui.js';
import { norm } from './geo.js';

const CAT_BY = [
  [(k, v) => k === 'amenity' && /^(restaurant|fast_food|food_court|biergarten)$/.test(v), 'Essen'],
  [(k, v) => (k === 'amenity' && /^(cafe|ice_cream)$/.test(v)) || (k === 'shop' && /^(bakery|pastry|coffee|confectionery)$/.test(v)), 'Café'],
  [(k, v) => k === 'amenity' && /^(bar|pub|nightclub)$/.test(v), 'Nachts'],
  [(k, v) => (k === 'amenity' && /^(theatre|cinema|arts_centre)$/.test(v)) || (k === 'tourism' && /^(museum|gallery)$/.test(v)), 'Kultur'],
  [(k, v) => k === 'leisure' && /^(park|garden|nature_reserve)$/.test(v), 'Natur'],
  [(k) => k === 'shop', 'Shopping'],
];
function catOf(props) {
  if (/bagel|bakery|caf[eé]|coffee|donut|patisserie|bread/i.test(props.name || '')) return 'Café';
  const hit = CAT_BY.find(([f]) => f(props.osm_key, props.osm_value));
  return hit ? hit[1] : 'Sehen';
}


const unique = (list) => {
  const seen = new Set();
  return list.filter((r) => { const key = `${r.title}|${r.address}`; if (!r.title || seen.has(key)) return false; seen.add(key); return true; });
};

// near: { lat, lng, zoom?, box? }. Bei großen Zielen (Land) reicht die Nähe allein nicht, dort zuerst nur im Gebiet suchen.
let photonOff = 0; // nicht erreichbar: zehn Minuten nicht mehr versuchen, sonst wartet man bei jedem Buchstaben
async function photon(params) {
  if (Date.now() < photonOff) throw new Error('Photon ist nicht erreichbar.');
  try {
    const res = await fetch(`https://photon.komoot.io/api/?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) throw new Error(`Photon ${res.status}`);
    return (await res.json()).features || [];
  } catch (e) { photonOff = Date.now() + 10 * 60e3; throw e; }
}
export async function searchPlaces(q, near) {
  const params = { q, limit: '8', lang: 'en', ...(near ? { lat: near.lat.toFixed(4), lon: near.lng.toFixed(4) } : {}), ...(near?.zoom ? { zoom: String(near.zoom) } : {}) };
  const wide = near?.box && near.zoom < 9;
  let features = await photon(wide ? { ...params, bbox: near.box.map((x) => x.toFixed(3)).join(',') } : params);
  if (wide && !features.length) features = await photon(params);
  return unique(features.map((f) => {
    const p = f.properties;
    const street = [p.street, p.housenumber].filter(Boolean).join(' ');
    return {
      title: p.name || street,
      area: p.district || p.locality || p.suburb || p.city || '',
      address: [street, p.district || p.locality, p.city].filter(Boolean).join(', '),
      lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], cat: catOf(p),
    };
  }));
}

// Google läuft auf dem Server, der Schlüssel bleibt dort; bei Fehlern die freie Suche
async function whileTyping(q, near) {
  if (S.data.trip.google) {
    try { return (await api(`/google/search?${new URLSearchParams({ q, ...(near ? { lat: near.lat.toFixed(4), lng: near.lng.toFixed(4) } : {}) })}`)).results; } catch { /* freie Suche */ }
  }
  return searchPlaces(q, near);
}
async function onRequest(q) {
  const { results } = await api(`/search?${new URLSearchParams({ q })}`);
  const first = (r) => (norm(r.title).startsWith(norm(q)) ? 0 : 1); // was so anfängt wie gesucht, steht oben
  return unique(results.sort((a, b) => first(a) - first(b)).map((r) => {
    const street = [r.street, r.num].filter(Boolean).join(' ');
    return { title: r.title || street, area: r.area || r.city, address: [street === r.title ? '' : street, r.area, r.city].filter(Boolean).join(', '), lat: r.lat, lng: r.lng, cat: catOf({ name: r.title, osm_key: r.key, osm_value: r.value }) };
  }));
}

// Suchfeld verbinden. draw(q, results, foot) zeichnet: foot ist der Hinweis oder Knopf unter den Treffern.
// skip(q): für diese Eingabe nicht suchen (z. B. ein eingefügter Link).
export function liveSearch(input, box, draw, { skip = () => false } = {}) {
  const near = searchNear();
  let timer, seq = 0, results = [];
  const val = () => input.value.trim();
  const show = (foot = '') => draw(val(), results, foot);
  const hint = (t) => `<p class="hint">${t}</p>`;
  const button = () => `<button class="res" type="button" data-exact>${ICON.map}<span><b>Nach "${esc(val())}" suchen</b></span></button>`;
  const idle = () => val().length < 2 || skip(val());
  const typed = async () => {
    const mine = ++seq, q = val();
    if (idle()) { results = []; show(); return; }
    let r = null;
    try { r = await whileTyping(q, near); } catch { /* dann mit dem Knopf */ }
    if (mine !== seq) return;
    results = r || [];
    show(results.length ? '' : button());
  };
  const exact = async () => {
    if (idle()) return;
    clearTimeout(timer);
    const mine = ++seq;
    input.blur(); // Tastatur weg, sonst verdeckt sie die Treffer
    results = [];
    show(hint('Suche läuft …'));
    let r = null;
    try { r = await onRequest(val()); } catch { /* unten */ }
    if (mine !== seq) return;
    results = r || [];
    show(results.length ? '' : r ? hint('Nichts gefunden. Versuch es kürzer oder mit der Adresse.') : hint('Die Suche ist gerade nicht erreichbar. Versuch es gleich noch mal.') + button());
  };
  input.enterKeyHint = 'search';
  input.addEventListener('input', () => {
    clearTimeout(timer); seq++; results = [];
    show(!idle() && Date.now() < photonOff && !S.data.trip.google ? button() : '');
    timer = setTimeout(typed, 280);
  });
  // Treffer da: Eingabetaste schließt nur die Tastatur
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (results.length) input.blur(); else exact(); } });
  box.addEventListener('click', (e) => { if (e.target.closest('[data-exact]')) exact(); });
  if (val()) typed();
}
export const resultHTML = (icon) => (r, i) => `<button class="res" data-i="${i}">${typeof icon === 'function' ? icon(r) : icon}<span><b>${esc(r.title)}</b><small>${esc(r.address || r.area)}</small></span></button>`;

// Karte mit MapLibre (lokal unter vendor/) und Vektorkacheln von OpenFreeMap, ohne Schlüssel.
// Der Stil steht in mapstyle.js. Pins sind HTML-Sticker mit Symbol, die Route eine gepunktete Linie.
import { CATS } from './themes.js';
import { MAP_STYLE } from './mapstyle.js';
import { ruleFor } from './illus.js';
import { ICON, fmtShort } from './ui.js';

let ready = null;
export function loadMapLib() {
  if (!ready) {
    ready = new Promise((res, rej) => {
      const css = document.createElement('link');
      css.rel = 'stylesheet'; css.href = '/vendor/maplibre/maplibre-gl.css';
      document.head.appendChild(css);
      const s = document.createElement('script');
      s.src = '/vendor/maplibre/maplibre-gl-csp.js';
      s.onload = () => { window.maplibregl.setWorkerUrl('/vendor/maplibre/maplibre-gl-csp-worker.js'); res(window.maplibregl); };
      s.onerror = () => { ready = null; rej(new Error('Die Karte konnte nicht geladen werden.')); };
      document.head.appendChild(s);
    });
  }
  return ready;
}

export function baseMap(ml, el, { center = [10, 48.5], zoom = 3 } = {}) {
  const map = new ml.Map({
    container: el, style: MAP_STYLE, center, zoom, pitch: 0, maxPitch: 0,
    attributionControl: { compact: true, customAttribution: '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> · <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">© OpenMapTiles</a> · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap</a>' },
    dragRotate: false, pitchWithRotate: false, touchPitch: false,
  });
  map.touchZoomRotate.disableRotation();
  return map;
}

// ---------- Pins ----------
// Symbol und Farbe je Art. Der Name entscheidet zuerst ("Roti King" ist Essen, auch wenn der Ort unter Sehen steht).
const G = {
  essen: '<path d="M7 3v7a2.5 2.5 0 0 0 5 0V3M9.5 3v18M17 21v-7h-2V7c0-2.500 1-4 2-4z"/>',
  schale: '<path d="M3 11h18a9 9 0 0 1-6 8H9a9 9 0 0 1-6-8zM9 8l7-5M13 8l6-4"/>',
  kaffee: '<path d="M5 9h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5zM16 10h1.500a2.500 2.500 0 0 1 0 5H16M8 3v2.500M12 3v2.500"/>',
  kuchen: '<path d="M4 20V12h16v8zM4 16h16M8 12V9M12 12V9M16 12V9M8 5.500v.1M12 5.500v.1M16 5.500v.1"/>',
  tasche: '<path d="M5 8h14l1 12H4zM8.500 8V7a3.500 3.500 0 0 1 7 0v1"/>',
  ticket: '<path d="M4 7h16v3.500a1.500 1.500 0 0 0 0 3V17H4v-3.500a1.500 1.500 0 0 0 0-3zM14 7v2M14 11v2M14 15v2"/>',
  baum: '<path d="M12 21v-8M12 16l3-2.500M12 3a5 5 0 0 1 4.500 7A4 4 0 0 1 15 16H9a4 4 0 0 1-1.500-6A5 5 0 0 1 12 3z"/>',
  glas: '<path d="M5 4h14l-7 8zM12 12v8M8 20h8"/>',
  bett: '<path d="M3 19V6M3 16h18v3M21 16v-3a3 3 0 0 0-3-3h-7v6M7 12.500v.1"/>',
  bahn: '<path d="M7 4h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM5 11h14M9 14v.1M15 14v.1M8 17l-2 4M16 17l2 4"/>',
  stern: '<path d="M12 3v18M4.500 7.500l15 9M19.500 7.500l-15 9"/>',
  kamera: '<path d="M4 8h3.500L9 5.500h6L16.500 8H20v11H4zM12 16.500a3.200 3.200 0 1 0 0-6.400 3.200 3.200 0 0 0 0 6.400z"/>',
  schuh: '<path d="M8 20l2.500-6-2-3 2-4 3 2.500 3 .5M10.500 14l3.500 2 1 4M12.500 4v.1"/>',
};
const KIND = {
  suitcase: ['bett', null], walk: ['schuh', 'Sehen'], pizza: ['essen', 'Essen'], bagel: ['essen', 'Essen'], burger: ['essen', 'Essen'], taco: ['essen', 'Essen'],
  chicken: ['essen', 'Essen'], dumpling: ['schale', 'Essen'], ramen: ['schale', 'Essen'], donut: ['kuchen', 'Café'], bread: ['kuchen', 'Café'], coffee: ['kaffee', 'Café'],
  bag: ['tasche', 'Shopping'], xmas: ['stern', 'Weihnachten'], ticket: ['ticket', 'Kultur'], tree: ['baum', 'Natur'], cocktail: ['glas', 'Nachts'],
};
const MORE = [
  [/\bhotel\b|hostel/i, 'suitcase'],
  [/station\b|\bpier\b|bahnhof|st\.? pancras|platform/i, ['bahn', null]],
  [/\bbao\b|\bbun\b|\broti\b|canteen|kitchen|restaurant|ristorante|trattoria|osteria|brasserie|bistro|grill|diner|\bfood\b/i, ['essen', 'Essen']],
  [/crumble|\bcakes?\b|p[aâ]tisserie|gelat|ice cream|dessert/i, ['kuchen', 'Café']],
  [/cinema|kino|studio tour|galler(y|ie)/i, 'ticket'],
];
const BY_CAT = { Essen: 'essen', Café: 'kaffee', Sehen: 'kamera', Shopping: 'tasche', Kultur: 'ticket', Natur: 'baum', Nachts: 'glas', Weihnachten: 'stern' };
const NEUTRAL = { bg: '#3B5BDB', fg: '#FFFFFF' }; // Hotels, Bahnhöfe, Anleger
export function pinLook(p) {
  let k = MORE.find(([re]) => re.test(p.title))?.[1] || ruleFor(p.title);
  if (typeof k === 'string') k = KIND[k];
  // Märkte: was die Reise sagt (Borough Market ist Essen), sonst Einkaufen
  if (!k && p.cat === 'Sehen' && /market|markt/i.test(p.title)) k = KIND.bag;
  const [icon, cat] = k || [BY_CAT[p.cat] || 'kamera', p.cat];
  return { icon, ...(cat ? CATS[cat] || CATS.Sehen : NEUTRAL) };
}
const svg = (icon) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${G[icon]}</svg>`;

// Geplanter Stopp: großer Tropfen mit Symbol und Nummer. Idee (faint): runder Pin, wird bei Gedränge zum Punkt.
export function addPin(ml, map, p, label = '', { faint = false, onClick } = {}) {
  const c = pinLook(p);
  const el = document.createElement('button');
  // Idee, die schon an einem anderen Tag steht: Punkt mit Haken
  const planned = faint && p.day;
  el.className = `pin${faint ? ' faint' : ''}`;
  el.type = 'button';
  el.setAttribute('aria-label', planned ? `${p.title}, geplant am ${fmtShort(p.day)}` : p.title);
  el.style.setProperty('--c', c.bg); el.style.setProperty('--t', c.fg);
  el.innerHTML = faint ? `<span class="dot">${svg(c.icon)}</span><b class="pin-n"></b>${planned ? `<i class="done">${ICON.check}</i>` : ''}` : `<span class="drop"><b>${svg(c.icon)}</b></span><i>${label}</i>`;
  if (faint) el.querySelector('.pin-n').textContent = p.title;
  if (onClick) el.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
  return new ml.Marker({ element: el, anchor: faint ? 'center' : 'bottom' }).setLngLat([p.lng, p.lat]).addTo(map);
}

// Wie bei Google und Apple Maps: Wo es eng wird, bleibt vorne einer mit Symbol, die anderen werden Punkte.
// Namen stehen erst dran, wenn man nah genug ist und Platz ist. fixed: [lng, lat] der Pins, die immer groß bleiben.
export function declutter(map, pins, fixed = []) {
  const hit = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
  const run = () => {
    const taken = fixed.map(([x, y]) => { const q = map.project([x, y]); return [q.x - 20, q.y - 44, q.x + 20, q.y]; });
    const names = map.getZoom() >= 13.5;
    const big = [];
    for (const { m, p } of pins) {
      if (m.getElement().classList.contains('out')) continue; // weggefiltert
      const q = map.project([p.lng, p.lat]), box = [q.x - 15, q.y - 15, q.x + 15, q.y + 15];
      const small = taken.some((t) => hit(box, t));
      m.getElement().classList.toggle('small', small);
      m.getElement().classList.remove('named');
      if (!small) { taken.push(box); big.push({ m, p, q }); }
    }
    if (!names) return;
    for (const { m, p, q } of big) {
      const w = Math.min(130, p.title.length * 6.6 + 8) / 2, box = [q.x - w, q.y + 15, q.x + w, q.y + (p.title.length > 19 ? 44 : 31)];
      if (taken.some((t) => hit(box, t))) continue;
      taken.push(box); m.getElement().classList.add('named');
    }
  };
  map.on('zoomend', run); map.on('resize', run);
  run();
  return run;
}

// ---------- Ausschnitt ----------
const km = (a, b) => Math.hypot((a.lat - b.lat) * 111.2, (a.lng - b.lng) * 111.2 * Math.cos((a.lat * Math.PI) / 180));
// Wo am meisten los ist: der Ort mit den meisten Nachbarn im Umkreis (km) und die Mitte dieser Gruppe
export function hotspot(points, r = 2) {
  let best = null;
  for (const p of points) {
    const near = points.filter((q) => km(p, q) <= r);
    if (!best || near.length > best.length) best = near;
  }
  return best && { lat: best.reduce((n, p) => n + p.lat, 0) / best.length, lng: best.reduce((n, p) => n + p.lng, 0) / best.length };
}
export const NEAR = 12; // darunter erkennt man keine Viertel mehr

export function addRoute(map, points) {
  const add = () => {
    if (map.getSource('route')) return;
    map.addSource('route', { type: 'geojson', data: { type: 'Feature', geometry: { type: 'LineString', coordinates: points.map((p) => [p.lng, p.lat]) } } });
    map.addLayer({ id: 'route-halo', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#FFFFFF', 'line-width': 8 } });
    map.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#E8553A', 'line-width': 4 } });
  };
  if (map.isStyleLoaded()) add(); else map.once('load', add);
}

// ---------- Bahnnetz ----------
// Linien in ihren Farben, gerade von Station zu Station. Teilen sich mehrere Linien ein Stück, liegen sie nebeneinander.
export function netGeo(net) {
  const at = (i) => [net.stations[i][2] / 1e5, net.stations[i][1] / 1e5];
  const pairs = new Map(), used = new Map();
  for (let i = 0; i < net.edges.length; i += 4) {
    const [a, b, r] = net.edges.slice(i, i + 3);
    if (net.routes[r][4]) continue; // Busse würden die Karte zudecken
    const k = a < b ? `${a}|${b}` : `${b}|${a}`;
    pairs.set(k, [...(pairs.get(k) || []), r]);
    for (const s of [a, b]) used.set(s, (used.get(s) || new Set()).add(r));
  }
  const lines = [...pairs].flatMap(([k, rs]) => {
    const [a, b] = k.split('|').map(Number);
    // Linien gleicher Farbe (New York: A und C) zeichnen wir nur einmal
    const colors = [...new Set(rs.map((r) => net.routes[r][1]))];
    return colors.map((c, i) => ({ type: 'Feature', properties: { c, o: i - (colors.length - 1) / 2 }, geometry: { type: 'LineString', coordinates: [at(a), at(b)] } }));
  });
  const stops = [...used].map(([s, rs]) => ({ type: 'Feature', properties: { n: net.stations[s][0], k: -rs.size }, geometry: { type: 'Point', coordinates: at(s) } }));
  return { lines: { type: 'FeatureCollection', features: lines }, stops: { type: 'FeatureCollection', features: stops } };
}
const NET_LAYERS = ['netz-rand', 'netz', 'netz-halt', 'netz-name'];
export function showNet(map, net, on) {
  const go = () => {
    if (!map.getSource('netz')) {
      if (!on) return;
      const g = netGeo(net), below = map.getLayer('route-halo') ? 'route-halo' : undefined;
      const w = (add) => ['interpolate', ['linear'], ['zoom'], 10, 1.2 + add, 13, 2.6 + add, 16, 4.5 + add], off = ['interpolate', ['linear'], ['zoom'], 10, ['*', ['get', 'o'], 1.2], 13, ['*', ['get', 'o'], 2.6], 16, ['*', ['get', 'o'], 4.5]];
      map.addSource('netz', { type: 'geojson', data: g.lines });
      map.addSource('netz-halte', { type: 'geojson', data: g.stops });
      const line = (id, color, add, opacity) => map.addLayer({ id, type: 'line', source: 'netz', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': color, 'line-width': w(add), 'line-offset': off, 'line-opacity': opacity } }, below);
      line('netz-rand', '#FFFFFF', 2, 0.7); line('netz', ['get', 'c'], 0, 0.85);
      map.addLayer({ id: 'netz-halt', type: 'circle', source: 'netz-halte', minzoom: 11.8, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 2, 16, 5], 'circle-color': '#FFFFFF', 'circle-stroke-color': '#161616', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 12, 1, 16, 2] } }, below);
      map.addLayer({ id: 'netz-name', type: 'symbol', source: 'netz-halte', minzoom: 12.8, layout: { 'text-field': ['get', 'n'], 'text-font': ['Noto Sans Bold'], 'text-size': 11, 'text-anchor': 'top', 'text-offset': [0, 0.6], 'text-max-width': 8, 'symbol-sort-key': ['get', 'k'] }, paint: { 'text-color': '#161616', 'text-halo-color': '#FFFFFF', 'text-halo-width': 1.6 } }, below);
    }
    for (const id of NET_LAYERS) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  };
  if (map.isStyleLoaded()) go(); else map.once('load', go);
}

// Die Unterkunft: eigener Pin mit Haus, immer sichtbar
export function addHome(ml, map, hotel) {
  const el = document.createElement('div');
  el.className = 'home-pin';
  el.setAttribute('aria-label', hotel.name);
  el.innerHTML = `<span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"><path d="M4 11 12 4l8 7v9h-5v-6H9v6H4z"/></svg></span><b>${hotel.name.replace(/</g, '')}</b>`;
  return new ml.Marker({ element: el, anchor: 'bottom' }).setLngLat([hotel.lng, hotel.lat]).addTo(map);
}

export const hasCoords = (p) => Number.isFinite(p.lat) && Number.isFinite(p.lng);

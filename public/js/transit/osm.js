// Baut aus OpenStreetMap-Daten (Overpass) das Streckennetz einer Stadt: U-Bahn, S-Bahn, Zug, Straßenbahn.
// Gleiches Format wie nyc.js und lon.js. OSM kennt Linien und Halte, aber keine Fahrpläne: Zeiten sind
// aus Entfernung und üblichem Tempo geschätzt (net.approx), die App schreibt deshalb "ca." davor.
const MODES = { // m/s zwischen den Halten, Halt in Sekunden, Wartezeit in Sekunden ohne Taktangabe
  subway: [11.5, 40, 180], light_rail: [11.5, 40, 300], monorail: [10, 40, 240], train: [16, 55, 600], tram: [6.5, 25, 300],
};
const COLOR = { subway: '#2F4BFF', light_rail: '#2E7D4F', monorail: '#7A4BD0', train: '#4A4A4A', tram: '#C0392B' };
const WALK = [180, 90, 180]; // Weg zum Bahnsteig, hinaus, beim Umsteigen (Sekunden)
const MAX_ROUTES = 160, MAX_STATIONS = 1800;

const inBox = (b, p) => p.lat >= b.s && p.lat <= b.n && p.lon >= b.w && p.lon <= b.e;
const meters = (a, b) => Math.hypot((a.lat - b.lat) * 111200, (a.lon - b.lon) * 111200 * Math.cos((a.lat * Math.PI) / 180));
const fold = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, '');

// Gebiet der Reise auf 0,05 Grad gerundet: Mitte der Orte, 12 bis höchstens 25 km in jede Richtung
export function areaOf(points) {
  const ps = points.filter((p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng));
  if (!ps.length) return null;
  const mid = (k) => ps.map((p) => p[k]).sort((a, b) => a - b)[Math.floor(ps.length / 2)];
  const lat = mid('lat'), lng = mid('lng'), f = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const reach = (k, scale) => { const c = k === 'lat' ? lat : lng; return Math.min(25, Math.max(12, ...ps.map((p) => Math.abs(p[k] - c) * 111.2 * scale + 2).filter((x) => x <= 25))) / (111.2 * scale); };
  const dy = reach('lat', 1), dx = reach('lng', f), down = (x) => Math.floor(x * 20) / 20, up = (x) => Math.ceil(x * 20) / 20;
  return { s: down(lat - dy), w: down(lng - dx), n: up(lat + dy), e: up(lng + dx) };
}
export const queryFor = (b) => `[out:json][timeout:60];relation[type=route][route~"^(${Object.keys(MODES).join('|')})$"](${b.s},${b.w},${b.n},${b.e})->.r;.r out body;node(r.r:"stop","stop_entry_only","stop_exit_only")(${b.s},${b.w},${b.n},${b.e});out body;`;

// Takt aus "10", "00:10" oder "00:10:00" → halbe Taktzeit in Sekunden
export function waitOf(interval, fallback) {
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(interval || ''), min = m ? Number(m[1]) * 60 + Number(m[2]) : Number(interval);
  return min >= 1 && min <= 240 ? Math.min(900, Math.max(60, Math.round(min * 30))) : fallback;
}
const textOn = (c) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)); return r * 0.299 + g * 0.587 + b * 0.114 > 150 ? '#161616' : '#FFFFFF'; };
// Kurzer Name fürs Schild: Liniennummer, sonst der Anfang des Namens ("GWR: London → Penzance")
const labelOf = (t) => (t.ref || (t.name || '').split(/:|\s[–-]\s|=>|→/)[0] || t.operator || '').split(/[;,]/)[0].trim().slice(0, 14);

export function buildNet(osm, box, name = '') {
  const els = Array.isArray(osm?.elements) ? osm.elements : [];
  const nodes = new Map(els.filter((e) => e.type === 'node' && inBox(box, e)).map((e) => [e.id, e]));
  const stations = [], byName = new Map(), stationOf = new Map(), grid = new Map();
  const cell = (p) => [Math.round(p.lat * 500), Math.round(p.lon * 500)];
  const station = (n) => {
    if (stationOf.has(n.id)) return stationOf.get(n.id);
    const title = (n.tags?.name || '').trim(), k = fold(title), [cy, cx] = cell(n);
    // gleicher Name in der Nähe oder direkt daneben (die Halte je Linie und Richtung sind einzelne Punkte)
    let i = k ? (byName.get(k) || []).find((x) => meters(stations[x], n) < 500) : undefined;
    if (i === undefined) for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) for (const c of grid.get(`${y},${x}`) || []) if (i === undefined && (!k || !stations[c].name) && meters(stations[c], n) < 120) i = c;
    if (i === undefined) { i = stations.length; stations.push({ name: title, lat: n.lat, lon: n.lon }); const g = `${cy},${cx}`; grid.set(g, [...(grid.get(g) || []), i]); }
    if (k) { if (!stations[i].name) stations[i].name = title; if (!byName.get(k)?.includes(i)) byName.set(k, [...(byName.get(k) || []), i]); }
    stationOf.set(n.id, i);
    return i;
  };
  const routes = [], routeOf = new Map(), ride = new Map();
  // Nahverkehr zuerst, damit bei sehr großen Netzen eher der Fernzug wegfällt
  const order = ['subway', 'light_rail', 'monorail', 'tram', 'train'];
  const rels = els.filter((e) => e.type === 'relation' && MODES[e.tags?.route] && !/long_distance|high_speed|night|tourism|car/.test(`${e.tags.service || ''} ${e.tags.usage || ''}`))
    .sort((a, b) => order.indexOf(a.tags.route) - order.indexOf(b.tags.route));
  for (const e of rels) {
    const t = e.tags, [speed, dwell, wait] = MODES[t.route], label = labelOf(t);
    const stops = (e.members || []).filter((m) => m.type === 'node' && /^stop/.test(m.role || '')).map((m) => nodes.get(m.ref) || null);
    if (!label || stops.filter(Boolean).length < 2) continue;
    const key = `${t.route}|${label}`;
    let r = routeOf.get(key);
    if (r === undefined) {
      if (routes.length >= MAX_ROUTES) continue;
      r = routes.length; routeOf.set(key, r);
      const own = /^#[0-9a-f]{6}$/i.test(t.colour || '') ? t.colour.toUpperCase() : null;
      routes.push({ label, own, base: COLOR[t.route], wait: waitOf(t.interval, wait) });
    }
    if (!routes[r].own && /^#[0-9a-f]{6}$/i.test(t.colour || '')) routes[r].own = t.colour.toUpperCase();
    routes[r].wait = Math.min(routes[r].wait, waitOf(t.interval, wait));
    let prev = null;
    for (const n of stops) {
      if (!n) { prev = null; continue; } // außerhalb des Gebiets
      const s = station(n);
      if (prev !== null && prev !== s) {
        const [a, b] = prev < s ? [prev, s] : [s, prev], m = meters(stations[a], stations[b]) * 1.15;
        ride.set(`${a}|${b}|${r}`, Math.round(m / speed + dwell));
      }
      prev = s;
    }
  }
  if (stations.length > MAX_STATIONS) throw new Error('Netz zu groß');
  const edges = [];
  for (const [k, sec] of ride) edges.push(...k.split('|').map(Number), sec);
  const xfers = [];
  for (let i = 0; i < stations.length; i++) for (let j = i + 1; j < stations.length; j++) {
    if (Math.abs(stations[i].lat - stations[j].lat) > 0.003) continue;
    const m = meters(stations[i], stations[j]);
    if (m < 300) xfers.push(i, j, Math.round(100 + m * 0.8));
  }
  return {
    name, source: 'OpenStreetMap', approx: true, box, walk: WALK,
    stations: stations.map((s) => [(s.name || 'Haltestelle').slice(0, 60), Math.round(s.lat * 1e5), Math.round(s.lon * 1e5)]),
    routes: routes.map((r) => { const c = r.own || r.base; return [r.label, c, textOn(c), [r.wait, r.wait, r.wait]]; }),
    edges, xfers,
  };
}

// Prüft ein Netz, das ein Handy hochlädt: nur Zahlen, kurze Namen, echte Farben, alles in den Grenzen
export function checkNet(n) {
  const int = (x, max) => Number.isInteger(x) && x >= 0 && x < max, hex = (c) => /^#[0-9A-F]{6}$/i.test(c || '');
  const S = n?.stations, R = n?.routes, b = n?.box;
  if (!b || ![b.s, b.w, b.n, b.e].every(Number.isFinite) || b.n - b.s > 1 || b.e - b.w > 3 || b.n <= b.s || b.e <= b.w) return null;
  if (![S, R, n.edges, n.xfers].every(Array.isArray) || S.length > MAX_STATIONS || R.length > MAX_ROUTES || n.edges.length > 60000 || n.xfers.length > 60000 || n.edges.length % 4 || n.xfers.length % 3) return null;
  if (!S.every((s) => Array.isArray(s) && typeof s[0] === 'string' && s[0].length <= 60 && Number.isInteger(s[1]) && Number.isInteger(s[2]) && Math.abs(s[1]) <= 9e6 && Math.abs(s[2]) <= 18e6)) return null;
  if (!R.every((r) => Array.isArray(r) && typeof r[0] === 'string' && r[0].length <= 20 && hex(r[1]) && hex(r[2]) && Array.isArray(r[3]) && r[3].length === 3 && r[3].every((w) => int(w, 3601)))) return null;
  for (let i = 0; i < n.edges.length; i += 4) if (!int(n.edges[i], S.length) || !int(n.edges[i + 1], S.length) || !int(n.edges[i + 2], R.length) || !int(n.edges[i + 3], 20000)) return null;
  for (let i = 0; i < n.xfers.length; i += 3) if (!int(n.xfers[i], S.length) || !int(n.xfers[i + 1], S.length) || !int(n.xfers[i + 2], 3600)) return null;
  return { name: String(n.name || '').slice(0, 60), source: 'OpenStreetMap', approx: true, walk: WALK, box: { s: b.s, w: b.w, n: b.n, e: b.e }, stations: S.map((s) => s.slice(0, 3)), routes: R.map((r) => r.slice(0, 4)), edges: n.edges, xfers: n.xfers };
}

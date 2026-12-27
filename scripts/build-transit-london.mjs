// Baut aus den Fahrplänen von Transport for London (TfL Unified API, ohne Schlüssel) das Londoner Streckennetz:
// U-Bahn, Elizabeth line, Overground, DLR und Tram. Format wie in scripts/build-transit.mjs.
// Aufruf: node scripts/build-transit-london.mjs <zwischenspeicher-ordner>   → public/js/transit/lon.js
// Bewusst langsam: ohne Schlüssel erlaubt TfL 50 Anfragen pro Minute. Antworten bleiben im Ordner liegen.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const DIR = process.argv[2];
if (!DIR) { console.error('Ordner für den Zwischenspeicher angeben'); process.exit(1); }
mkdirSync(DIR, { recursive: true });
async function get(name, path) {
  const f = join(DIR, `${name}.json`);
  if (existsSync(f)) return JSON.parse(readFileSync(f, 'utf8'));
  await new Promise((r) => setTimeout(r, 1600));
  const r = await fetch(`https://api.tfl.gov.uk${path}`);
  if (r.status === 429) throw new Error('TfL drosselt, später nochmal starten');
  if (!r.ok) { console.warn(r.status, path); return null; }
  const j = await r.json();
  writeFileSync(f, JSON.stringify(j));
  return j;
}

const LOOK = { // Name auf dem Schild, Linienfarbe, Schrift
  bakerloo: ['Bakerloo', '#B36305', '#FFFFFF'], central: ['Central', '#E32017', '#FFFFFF'], circle: ['Circle', '#FFD300', '#161616'], district: ['District', '#00782A', '#FFFFFF'],
  'hammersmith-city': ['Hammersmith & City', '#F3A9BB', '#161616'], jubilee: ['Jubilee', '#A0A5A9', '#161616'], metropolitan: ['Metropolitan', '#9B0056', '#FFFFFF'], northern: ['Northern', '#000000', '#FFFFFF'],
  piccadilly: ['Piccadilly', '#003688', '#FFFFFF'], victoria: ['Victoria', '#0098D4', '#FFFFFF'], 'waterloo-city': ['Waterloo & City', '#95CDBA', '#161616'], elizabeth: ['Elizabeth', '#6950A1', '#FFFFFF'],
  dlr: ['DLR', '#00A4A7', '#FFFFFF'], tram: ['Tram', '#84B817', '#161616'], liberty: ['Liberty', '#676B6E', '#FFFFFF'], lioness: ['Lioness', '#FFA600', '#161616'], mildmay: ['Mildmay', '#006FE6', '#FFFFFF'],
  suffragette: ['Suffragette', '#18A95D', '#FFFFFF'], weaver: ['Weaver', '#9B0058', '#FFFFFF'], windrush: ['Windrush', '#DC241F', '#FFFFFF'],
};
// Üblicher Takt tagsüber, halbe Zeit in Sekunden: für Elizabeth line und Overground gibt TfL hier keinen Fahrplan heraus,
// bei Central, Hammersmith & City und DLR fehlen Fahrten oder zählen Zweige zusammen
const USUAL = { central: 120, 'hammersmith-city': 300, dlr: 150, elizabeth: 180, liberty: 900, lioness: 450, mildmay: 300, suffragette: 450, weaver: 450, windrush: 300 };
// Tempo ohne Fahrplan (m/s Luftlinie, Halt in Sekunden)
const SPEED = (id) => (id === 'elizabeth' ? [17, 40] : [12.5, 35]);
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const meters = (a, b) => Math.hypot((a.lat - b.lat) * 111200, (a.lon - b.lon) * 111200 * Math.cos((a.lat * Math.PI) / 180));
// Name des Fahrplans → werktags, samstags, sonntags (freitags eigener Plan zählt nicht extra)
const daysOf = (n) => (/daily/i.test(n) ? [0, 1, 2] : [/monday|mo-|weekday|tuesday/i.test(n) && 0, /saturday/i.test(n) && 1, /sunday/i.test(n) && 2].filter((x) => x !== false));

const lines = await get('lines', '/Line/Mode/tube,dlr,overground,elizabeth-line,tram');
const stations = [], index = new Map();
const station = (s) => {
  if (!index.has(s.id)) { index.set(s.id, stations.length); stations.push({ id: s.id, hub: s.topMostParentId || s.id, name: s.name.replace(/ (Underground|DLR|Rail|Tram Stop|Tram)( Station| Stop)?$/i, '').replace(/ \(.*(Line|H&C).*\)$/i, '').trim(), lat: s.lat, lon: s.lon }); }
  return index.get(s.id);
};
const ride = new Map(), routes = [];
for (const l of lines) {
  const r = routes.length;
  const calls = [new Map(), new Map(), new Map()]; // Abfahrten 10 bis 20 Uhr je Station
  for (const dir of ['outbound', 'inbound']) {
    const seq = await get(`seq_${l.id}_${dir}`, `/Line/${l.id}/Route/Sequence/${dir}?excludeCrowding=true`);
    for (const q of seq?.stopPointSequences || []) {
      const ids = q.stopPoint.map(station);
      // Strecke zunächst geschätzt, falls der Fahrplan ein Stück nicht hergibt
      for (let i = 1; i < ids.length; i++) if (ids[i] !== ids[i - 1]) { const k = [ids[i - 1], ids[i]].sort((x, y) => x - y).join('|') + `|${r}`; if (!ride.has(k)) ride.set(k, []); }
    }
    if (dir === 'inbound') continue;
    for (const first of new Set((seq?.orderedLineRoutes || []).map((o) => o.naptanIds[0]))) {
      const tt = (await get(`tt_${l.id}_${first}`, `/Line/${l.id}/Timetable/${first}?direction=outbound`))?.timetable;
      for (const t of tt?.routes || []) for (const sch of t.schedules) {
        const days = daysOf(sch.name);
        for (const j of sch.knownJourneys) {
          const iv = t.stationIntervals.find((x) => Number(x.id) === j.intervalId)?.intervals || [];
          const h = Number(j.hour); if (h < 9 || h >= 21) continue;
          let prev = { s: index.get(first), t: 0 };
          if (h >= 10 && h < 20) for (const d of days) calls[d].set(prev.s, (calls[d].get(prev.s) || 0) + 1);
          for (const x of iv) {
            const s = index.get(x.stopId); if (s === undefined) { prev = null; continue; }
            if (prev && prev.s !== s) { const k = [prev.s, s].sort((a, b) => a - b).join('|') + `|${r}`; if (ride.has(k)) ride.get(k).push((x.timeToArrival - prev.t) * 60); }
            if (h >= 10 && h < 20) for (const d of days) calls[d].set(s, (calls[d].get(s) || 0) + 1);
            prev = { s, t: x.timeToArrival };
          }
        }
      }
    }
  }
  // halbe Taktzeit an einer typischen Station der Linie; kennt der Fahrplan den Tag nicht, gilt werktags
  const w = calls.map((c) => (c.size ? Math.min(900, Math.round(36000 / median([...c.values()]) / 2)) : null));
  routes.push([...(LOOK[l.id] || [l.name, '#4A4A4A', '#FFFFFF']), w.map((x) => USUAL[l.id] ?? x ?? w[0] ?? 300)]);
}
const edges = []; let guessed = 0;
for (const [k, list] of ride) {
  const [a, b, r] = k.split('|').map(Number);
  // Fahrplanminuten sind gerundet: Mittel statt Median; ohne Zeiten aus der Entfernung
  const good = list.filter((x) => x >= 0);
  if (!good.length) guessed++;
  const [v, stop] = SPEED(lines[r].id);
  edges.push(a, b, r, good.length ? Math.max(45, Math.round(good.reduce((n, x) => n + x, 0) / good.length)) : Math.round(meters(stations[a], stations[b]) / v + stop));
}
const xfers = [];
stations.forEach((a, i) => stations.forEach((b, j) => {
  if (j <= i) return;
  const m = meters(a, b);
  if (m < 350 || (a.hub === b.hub && m < 700)) xfers.push(i, j, Math.round(100 + m * 0.8));
}));
// Lange Wege in den Stationen: Eingang, Ausgang und Umstieg am TfL-Routenplaner abgeglichen
const net = { name: 'London', walk: [300, 240, 300], source: 'TfL Open Data', feed: new Date().toISOString().slice(0, 10), stations: stations.map((s) => [s.name, Math.round(s.lat * 1e5), Math.round(s.lon * 1e5)]), routes, edges, xfers };
const out = new URL('../public/js/transit/lon.js', import.meta.url);
writeFileSync(out, `// Erzeugt mit scripts/build-transit-london.mjs aus den Fahrplänen von TfL. Nicht von Hand ändern.\n// Powered by TfL Open Data. Contains OS data © Crown copyright and database rights 2016 and Geomni UK Map data © and database rights 2019.\nexport default ${JSON.stringify(net)};\n`);
console.log(`${stations.length} Stationen, ${routes.length} Linien, ${edges.length / 4} Strecken (${guessed} geschätzt), ${xfers.length / 3} Umstiege`);
for (const r of routes) console.log(r[0].padEnd(20), r[3].join(' '));

// Echte Verbindungen in London mit allem, was fährt: Bus, U-Bahn, Zug, Boot, Tram, Seilbahn (TfL-Routenplaner).
// Der Browser fragt direkt, ohne Schlüssel sind 50 Anfragen pro Minute erlaubt. Antworten bleiben 30 Tage auf dem
// Gerät, damit unterwegs ohne Netz alles da ist. Bis eine Antwort kommt, gilt der Router mit dem Bahnnetz.
import { km } from './router.js';

const MODES = 'bus,tube,dlr,overground,elizabeth-line,tram,national-rail,river-bus,cable-car,walking';
const KEEP = 30 * 86400e3, MAX = 400;
const LOOK = { bus: ['#DC241F', '#FFFFFF'], 'river-bus': ['#0072BC', '#FFFFFF'], 'cable-car': ['#734FA0', '#FFFFFF'], 'national-rail': ['#1D3C6E', '#FFFFFF'] };
export const HOURS = { frueh: '0900', vormittag: '1030', mittag: '1230', nachmittag: '1500', abend: '1830', zurueck: '2130' };

// Fahrpläne gibt es nur für die nächsten Wochen: für spätere Reisen zählt derselbe Wochentag demnächst, ohne die Feiertage
export function timetableDay(date, now = Date.now()) {
  const iso = (t) => new Date(t).toISOString().slice(0, 10), today = Date.parse(iso(now)), want = Date.parse(date);
  if (want >= today && want - today <= 14 * 86400e3) return date;
  let t = today + 7 * 86400e3; t += ((new Date(want).getUTCDay() - new Date(t).getUTCDay() + 7) % 7) * 86400e3;
  while (/-12-2[4-9]|-12-3|-01-01/.test(iso(t))) t += 7 * 86400e3;
  return iso(t);
}

// Antwort von TfL → { min, lines, from, to } oder { min: null }, wenn nur Laufen sinnvoll ist
export function pickJourney(data, colors = {}) {
  const rides = (j) => j.legs.filter((l) => l.mode?.name !== 'walking');
  const list = (data?.journeys || []).filter((j) => Array.isArray(j.legs) && rides(j).length);
  if (!list.length) return { min: null };
  // ein Umstieg weniger darf vier Minuten kosten
  const best = list.map((j) => [j.duration + rides(j).length * 4, j]).sort((a, b) => a[0] - b[0])[0][1];
  const lines = [], clean = (s) => (s || '').replace(/ (Underground|DLR|Rail|Tram)? ?(Station|Stop)$/i, '').slice(0, 60);
  for (const l of rides(best)) {
    const kind = l.mode.name, raw = (l.routeOptions?.[0]?.name || '').replace(/ line$/i, '').replace(/^Boat /, '');
    const name = (kind === 'bus' ? `Bus ${raw}` : kind === 'river-bus' ? `Boot ${raw}` : kind === 'cable-car' ? 'Seilbahn' : raw || 'Zug').trim().slice(0, 24);
    const [color, text] = colors[raw] || LOOK[kind] || ['#4A4A4A', '#FFFFFF'];
    if (lines[lines.length - 1]?.name !== name) lines.push({ name, color, text });
  }
  const r = rides(best);
  return { min: Math.round(best.duration), lines, from: clean(r[0].departurePoint?.commonName), to: clean(r[r.length - 1].arrivalPoint?.commonName) };
}

export function londonWays(tripId, net, onNew) {
  const store = `rb.wege.${tripId}`, colors = Object.fromEntries(net.routes.map((r) => [r[0], [r[1], r[2]]]));
  let have = {}; try { have = JSON.parse(localStorage.getItem(store) || '{}') || {}; } catch { /* leer */ }
  const queue = new Map(), failed = new Map(), sent = [];
  let running = false;
  const pt = (p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`;
  async function run() {
    if (running) return; running = true;
    let fresh = false;
    while (queue.size) {
      // höchstens 30 pro Minute, dann kommt der Rest beim nächsten Öffnen
      const now = Date.now(); while (sent.length && now - sent[0] > 60e3) sent.shift();
      const batch = [...queue].slice(0, Math.min(3, 30 - sent.length));
      if (!batch.length) { queue.clear(); break; }
      await Promise.all(batch.map(async ([key, [a, b, date, slot]]) => {
        queue.delete(key); sent.push(now);
        try {
          const r = await fetch(`https://api.tfl.gov.uk/Journey/JourneyResults/${pt(a)}/to/${pt(b)}?mode=${MODES}&date=${timetableDay(date).replace(/-/g, '')}&time=${HOURS[slot] || '1300'}&timeIs=Departing`, { signal: AbortSignal.timeout(12e3) });
          // 404: keine Verbindung gefunden, das bleibt so
          if (!r.ok && r.status !== 404) throw new Error(r.status);
          have[key] = { ...(r.ok ? pickJourney(await r.json(), colors) : { min: null }), at: now }; fresh = true;
        } catch { failed.set(key, now); }
      }));
    }
    running = false;
    if (!fresh) return;
    const keep = Object.entries(have).filter(([, v]) => Date.now() - v.at < KEEP).sort((a, b) => b[1].at - a[1].at).slice(0, MAX);
    have = Object.fromEntries(keep);
    try { localStorage.setItem(store, JSON.stringify(have)); } catch { /* voll */ }
    onNew();
  }
  // Verbindung aus dem Speicher; fehlt sie oder ist sie alt, wird sie nebenbei geholt
  return (a, b, date, slot) => {
    if (km(a, b) < 0.6) return null;
    const key = `${pt(a)}>${pt(b)}|${new Date(date).getUTCDay()}|${slot}`, hit = have[key];
    if ((!hit || Date.now() - hit.at > KEEP) && Date.now() - (failed.get(key) || 0) > 600e3) { queue.set(key, [a, b, date, slot]); setTimeout(run, 0); }
    return hit || null;
  };
}

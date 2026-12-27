// Tagesvorschlag: verteilt Ideen ohne Tag so auf die Reisetage, dass nahe Orte am selben Tag liegen.
// Rein rechnerisch (Entfernungen, Herzen), so klappt es auch ohne KI.
//
// Ausreißer (weit weg von allen anderen Ideen, z. B. Dyker Heights draußen in Brooklyn) bestimmen nicht die
// Tagesgebiete. Sie kommen als "Abstecher" ans Ende eines passenden Tages, frühestens am späten Nachmittag.
// Feste Termine eines Tages (mit Uhrzeit) bleiben frei; vorgeschlagene Stopps werden drumherum gelegt.

import { daySlots, dayStartOf } from '../public/js/frame.js';
import { timingOf, dayScore, timeScore, wants, isStay } from '../public/js/timing.js';

const R = 6371;
export function km(a, b) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const DURATION = { Essen: 1.25, Café: 0.75, Sehen: 1.25, Shopping: 2, Kultur: 2.5, Natur: 1.5, Nachts: 2, Weihnachten: 1 };
const OUTLIER_KM = 2.5;     // so weit weg vom nächsten anderen Ort gilt als Ausreißer
const LATEST_END = 23;      // später endet kein vorgeschlagener Stopp
const ABSTECHER_FROM = 17.5;
const LUNCH = 11.5;

const hasPos = (p) => Number.isFinite(p.lat) && Number.isFinite(p.lng);
const dur = (p) => p.hours || DURATION[p.cat] || 1.25;
// Wegezeit in Minuten. Mit Fahrplan-Router (tt) echte U-Bahn- bzw. Fußwege, sonst eine Schätzung aus der Entfernung.
// tt(a, b, date) → Minuten oder null (Ort außerhalb des Netzes)
export function minutes(a, b, tt, date) {
  if (!a || !b || !hasPos(a) || !hasPos(b)) return 15;
  const m = tt ? tt(a, b, date) : null;
  if (m != null) return m;
  const k = km(a, b);
  return k < 1 ? k * 12.5 : 12 + Math.min(75, k * 4.8);
}
// Wegezeit in Stunden mit etwas Puffer
const travelOf = (tt, date) => (a, b) => (a && b && hasPos(a) && hasPos(b) ? minutes(a, b, tt, date) / 60 + 0.1 : 0.25);
const toH = (t) => { const [h, m] = String(t).split(':').map(Number); return h + m / 60; };

export function findOutliers(candidates, others = []) {
  const all = [...candidates, ...others.filter(hasPos)];
  return new Set(candidates.filter((p) => {
    const nn = Math.min(Infinity, ...all.filter((q) => q.id !== p.id).map((q) => km(p, q)));
    return all.length > 2 && nn > OUTLIER_KM;
  }).map((p) => p.id));
}

// places: [{id, lat, lng, cat, hearts, day, time, hours}], days: ['YYYY-MM-DD', ...]
export function suggestPlan(places, days, { perDay = 6, lightDays = [], dayStart = {}, home = null, tt = null } = {}) {
  const planned = new Map(days.map((d) => [d, places.filter((p) => p.day === d)]));
  const cap = new Map(days.map((d) => [d, Math.max(0, (lightDays.includes(d) ? 2 : perDay) - planned.get(d).length)]));
  const open = days.filter((d) => cap.get(d) > 0);
  if (!open.length) return [];
  const total = open.reduce((n, d) => n + cap.get(d), 0);

  const candidates = places.filter((p) => !p.day && hasPos(p)).sort((a, b) => (b.hearts || 0) - (a.hearts || 0));
  const outliers = findOutliers(candidates, places.filter((p) => p.day));
  const pool = candidates.filter((p) => !outliers.has(p.id)).slice(0, total);

  const out = [];
  const dayEnd = new Map();   // Ende des letzten vorgeschlagenen Stopps je Tag
  const dayCenter = new Map();

  if (pool.length) {
    // Startzentren: bereits geplante Orte eines Tages, sonst weit auseinanderliegende Ideen (ohne Ausreißer)
    const centers = [];
    for (const d of open) {
      const pl = planned.get(d).filter(hasPos);
      if (pl.length) centers.push(mean(pl));
    }
    while (centers.length < open.length) {
      let best = null, bestD = -1;
      for (const p of pool) {
        const dist = centers.length ? Math.min(...centers.map((c) => km(c, p))) : (p.hearts || 0);
        if (dist > bestD) { bestD = dist; best = p; }
      }
      centers.push({ lat: best.lat, lng: best.lng });
    }

    let assign = new Map();
    for (let iter = 0; iter < 12; iter++) {
      assign = new Map(open.map((d) => [d, []]));
      const pairs = [];
      pool.forEach((p) => open.forEach((d, i) => pairs.push([km(centers[i], p), p, d])));
      pairs.sort((a, b) => a[0] - b[0]);
      const done = new Set();
      for (const [, p, d] of pairs) {
        if (done.has(p.id) || assign.get(d).length >= cap.get(d)) continue;
        assign.get(d).push(p);
        done.add(p.id);
      }
      open.forEach((d, i) => {
        const all = [...assign.get(d), ...planned.get(d).filter(hasPos)];
        if (all.length) centers[i] = mean(all);
      });
    }

    open.forEach((d, i) => {
      const travel = travelOf(tt, d);
      dayCenter.set(d, centers[i]);
      const blocked = fixedBlocks(planned.get(d));
      let t = dayStart[d] ?? 9.5;
      let prev = home && hasPos(home) ? home : null; // jeder Tag beginnt an der Unterkunft
      let ord = planned.get(d).length;
      // Cafés morgens zuerst, Restaurants frühestens mittags (sonst der nächste andere Ort vorgezogen)
      const queue = route(assign.get(d), planned.get(d), home, (a, b) => minutes(a, b, tt, d)).sort((a, b) => (b.cat === 'Café') - (a.cat === 'Café'));
      while (queue.length) {
        let k = 0;
        if (queue[0].cat === 'Essen' && t < LUNCH) { const alt = queue.findIndex((q) => q.cat !== 'Essen'); if (alt > 0) k = alt; }
        const p = queue.splice(k, 1)[0];
        t += prev ? travel(prev, p) : 0;
        const slot = fit(t, dur(p), blocked);
        if (slot === null) continue; // passt nicht mehr in den Tag, bleibt in den Ideen
        out.push({ id: p.id, day: d, time: fmt(slot), ord: ++ord });
        t = slot + dur(p);
        prev = p;
      }
      dayEnd.set(d, { t, prev, ord });
    });
  }

  // Abstecher: je Tag höchstens einer, nicht an Anreise- oder Abreisetag, beliebteste zuerst
  const used = new Set();
  for (const p of candidates.filter((x) => outliers.has(x.id))) {
    const options = days.filter((d) => !lightDays.includes(d) && !used.has(d))
      .map((d) => ({ d, c: dayCenter.get(d) || mean(planned.get(d).filter(hasPos)) || p }))
      .sort((a, b) => km(a.c, p) - km(b.c, p));
    for (const { d } of options) {
      const travel = travelOf(tt, d);
      const end = dayEnd.get(d) || { t: dayStart[d] ?? 9.5, prev: null, ord: planned.get(d).length };
      const start = Math.max(ABSTECHER_FROM, end.t + travel(end.prev, p));
      const slot = fit(start, dur(p), fixedBlocks(planned.get(d)), travel(end.prev, p));
      if (slot === null) continue;
      out.push({ id: p.id, day: d, time: fmt(slot), ord: end.ord + 1, note: 'Abstecher, etwas weiter weg' });
      used.add(d);
      break;
    }
  }
  return out;
}

// Feste Termine als belegte Zeitfenster (mit Puffer für den Weg dorthin)
function fixedBlocks(list) {
  return list.filter((p) => p.time).map((p) => [toH(p.time) - 0.5, toH(p.time) + dur(p)]);
}
// Frühester Beginn ab t, der weder mit festen Terminen kollidiert noch zu spät endet
function fit(t, d, blocked, gap = 0) {
  let s = t;
  for (let guard = 0; guard < 20; guard++) {
    const hit = blocked.find(([a, b]) => s < b && s + d > a);
    if (!hit) break;
    s = hit[1] + Math.max(gap, 0.25);
  }
  return s + d > LATEST_END ? null : s;
}

function mean(ps) {
  if (!ps.length) return null;
  return { lat: ps.reduce((n, p) => n + p.lat, 0) / ps.length, lng: ps.reduce((n, p) => n + p.lng, 0) / ps.length };
}
function fmt(h) {
  const q = Math.round(h * 4) / 4;
  const hh = Math.min(23, Math.floor(q)), mm = Math.round((q - Math.floor(q)) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}
// Reihenfolge nach dem jeweils nächsten Ort. Start: ein schon geplanter Ort des Tages, sonst die Unterkunft, sonst der westlichste.
function route(stops, fixed, home = null, cost = km) {
  if (stops.length < 2) return stops;
  const rest = [...stops];
  const startFrom = fixed.find(hasPos) || (home && hasPos(home) ? home : null);
  let cur = startFrom || rest.reduce((a, b) => (b.lng < a.lng ? b : a));
  const out = [];
  if (!startFrom) { out.push(cur); rest.splice(rest.indexOf(cur), 1); }
  while (rest.length) {
    let bi = 0;
    rest.forEach((p, i) => { if (cost(cur, p) < cost(cur, rest[bi])) bi = i; });
    cur = rest.splice(bi, 1)[0];
    out.push(cur);
  }
  return out;
}

// ---------- Tagesgerüst: Frühstück, Vormittag, Mittag, Nachmittag, Abend ----------
// Statt minutengenauer Zeiten bekommt jeder Tag fünf lockere Abschnitte. Für freie Abschnitte schlägt die App
// je einen Ort vor (plus zwei Alternativen), passend zur Gegend des Tages und nach Herzen sortiert.

export const SLOTS = ['frueh', 'vormittag', 'mittag', 'nachmittag', 'abend'];
export function slotOfTime(t) {
  const h = toH(t);
  return h < 10.5 ? 'frueh' : h < 12 ? 'vormittag' : h < 14.5 ? 'mittag' : h < 17.5 ? 'nachmittag' : 'abend';
}
export const slotOf = (p) => (SLOTS.includes(p.slot) ? p.slot : p.time ? slotOfTime(p.time) : null);

const EVENING = /christmas|weihnacht|lichter|lights|rockefeller|rooftop|dach|bar\b|show|broadway|times square/i;
const FIT = {
  frueh: (p) => (p.cat === 'Café' ? 3 : 0),
  vormittag: (p) => (['Sehen', 'Natur', 'Kultur', 'Shopping'].includes(p.cat) ? 2 : p.cat === 'Weihnachten' ? 1 : 0),
  mittag: (p) => (p.cat === 'Essen' ? 3 : p.cat === 'Café' ? 1 : 0),
  nachmittag: (p) => (['Sehen', 'Shopping', 'Kultur', 'Weihnachten', 'Natur'].includes(p.cat) ? 2 : p.cat === 'Café' ? 1 : 0),
  abend: (p) => (p.cat === 'Nachts' ? 3 : 0) + (p.cat === 'Essen' ? 2 : 0) + (EVENING.test(`${p.title} ${p.note || ''}`) ? 2 : 0),
};
export const slotFit = (p, slot) => FIT[slot](p);

// Welche Abschnitte ein Tag hat: Anreise nur abends, Abreise nur bis mittags
// Freie Abschnitte je Tag: hängen am Anreisetag von der Landung, am Abreisetag vom Abflug ab (siehe frame.js)
export { daySlots };

// Bei Regen oder Schnee (laut Vorhersage) lieber drinnen
const WET_FIT = { Natur: -2, Weihnachten: -1, Kultur: 1, Shopping: 1, Café: 1, Essen: 1 };

const MUST = 4;  // ab hier: "Machen wir" (weightOf in votes.js)
const FAR = 60;  // weiter als so viele Minuten zählt der Weg nicht mehr, sonst fällt Entferntes immer heraus
// Was die Kurzinfo vom Ort hält, entscheidet nur zwischen sonst gleich Beliebten
const VERDICT = { top: 1, meh: -1.5 };

// Die Gegenden stehen fest, aber nicht, welche an welchem Tag dran ist: so tauschen, dass Wochentage passen
// (Samstagsmarkt am Samstag, nichts am Ruhetag). Tage mit festen Stopps, An- und Abreise bleiben, wie sie sind.
function swapDays(groups, days, places, byId, timing) {
  const free = days.slice(1, -1).filter((d) => !places.some((p) => p.day === d));
  const worth = (ids, d) => [...ids].reduce((n, id) => n + (dayScore(timing.get(id), d) ?? -12) * (1 + (byId.get(id).hearts || 0) / 3), 0);
  for (let again = true, i = 0; again && i < 20; i++) {
    again = false;
    for (const a of free) for (const b of free) {
      if (a >= b) continue;
      const A = groups.get(a), B = groups.get(b);
      if (worth(B, a) + worth(A, b) > worth(A, a) + worth(B, b) + 0.01) { groups.set(a, B); groups.set(b, A); again = true; }
    }
  }
}

// "Machen wir" zuerst: Jeder dieser Orte sucht sich seinen besten freien Abschnitt über alle Tage. Dran ist jeweils der,
// für den am meisten auf dem Spiel steht (großer Abstand zum zweitbesten Platz), so nimmt keiner einem anderen den
// einzigen passenden Abend weg. Rückgabe: Map "Tag Abschnitt" -> id
function placeMusts(places, days, { groups, timing, start, end, frame, home, wet }) {
  const open = days.flatMap((d) => {
    const filled = new Set(places.filter((p) => p.day === d).map(slotOf));
    return daySlots(d, { start, end, frame }).filter((s) => !filled.has(s)).map((s) => [d, s]);
  });
  const center = new Map(days.map((d) => [d, mean(places.filter((p) => hasPos(p) && (p.day === d || groups.get(d).has(p.id))))]));
  // weit draußen: gehört zu keiner Gegend und kommt erst nach den anderen dran, damit es keinen vollen Tag zerreißt
  const wide = (p) => hasPos(p) && days.every((d) => !center.get(d) || km(center.get(d), p) > 6);
  const value = (p, d, slot) => {
    const t = timing.get(p.id), when = timeScore(t, d, slot);
    const fit = slotFit(p, slot) || (wants(t, slot) ? 1.5 : 0);
    if (!fit || when === null) return -Infinity;
    const c = d === end && home && hasPos(home) ? home : center.get(d); // am Abreisetag nichts Weites
    const near = c && hasPos(p) ? Math.min(d === end ? 30 : 6, km(c, p)) * 0.5 : 1;
    return fit * 2 + when * 1.5 + (wet[d] ? WET_FIT[p.cat] || 0 : 0) * 2 + (groups.get(d).has(p.id) && !wide(p) ? 2 : 0) - near;
  };
  const rest = new Set(places.filter((p) => !p.day && (p.hearts || 0) >= MUST));
  const taken = new Map();
  while (rest.size) {
    let next = null;
    for (const p of rest) {
      const v = open.filter(([d, s]) => !taken.has(`${d} ${s}`)).map(([d, s]) => [value(p, d, s), `${d} ${s}`]).filter(([x]) => x > -Infinity).sort((a, b) => b[0] - a[0]);
      if (!v.length) { rest.delete(p); continue; }
      const stake = (v[1] ? v[0][0] - v[1][0] : 20) + p.hearts * 2 - (wide(p) ? 8 : 0);
      if (!next || stake > next.stake) next = { p, stake, at: v[0][1] };
    }
    if (!next) break;
    taken.set(next.at, next.p.id);
    rest.delete(next.p);
  }
  return taken;
}

export function draftPlan(all, days, { start, end, home = null, tt = null, frame = null, wet = {} } = {}) {
  const places = all.filter((p) => p.day || (p.hearts || 0) >= 2 || !isStay(p));
  const timing = new Map(places.map((p) => [p.id, timingOf(p)]));
  // Gegenden der Tage aus dem Tagesvorschlag (nahe Orte zusammen, Ausreißer als Abstecher)
  const groups = new Map(days.map((d) => [d, new Set()]));
  for (const m of suggestPlan(places, days, { perDay: 5, lightDays: [start, end].filter(Boolean), dayStart: start ? dayStartOf(frame, start) : {}, home, tt })) {
    groups.get(m.day)?.add(m.id);
  }
  const byId = new Map(places.map((p) => [p.id, p]));
  swapDays(groups, days, places, byId, timing);
  const used = new Set(places.filter((p) => p.day).map((p) => p.id));
  const out = {};
  const taken = placeMusts(places, days, { groups, timing, start, end, frame, home, wet });
  taken.forEach((id) => used.add(id));
  for (const d of days) {
    const onDay = places.filter((p) => p.day === d);
    const filled = new Set(onDay.map(slotOf).filter(Boolean));
    // Abreisetag: nichts Weites mehr, die Gegend ist die rund um die Unterkunft
    const leaving = d === end && home && hasPos(home);
    if (leaving) groups.set(d, new Set());
    const group = [...groups.get(d)].map((id) => byId.get(id)).filter(Boolean);
    const center = leaving ? home : mean([...onDay, ...group].filter(hasPos)) || mean(places.filter(hasPos));
    out[d] = {};
    // Route: jeder Abschnitt möglichst nah am vorigen Stopp und am nächsten festen Termin.
    // Der Tag beginnt und endet an der Unterkunft.
    const slots = daySlots(d, { start, end, frame });
    const fixedAt = (slot) => onDay.find((p) => slotOf(p) === slot && hasPos(p)) || (hasPos(byId.get(taken.get(`${d} ${slot}`)) || {}) ? byId.get(taken.get(`${d} ${slot}`)) : undefined);
    const homePos = home && hasPos(home) ? home : null;
    let prev = homePos;
    for (const [si, slot] of slots.entries()) {
      if (filled.has(slot)) { prev = fixedAt(slot) || prev; continue; }
      // danach nur noch Feststehendes oder nichts mehr: zurück Richtung Unterkunft denken
      const laterOpen = slots.slice(si + 1).some((s) => !filled.has(s));
      const nextFixed = slots.slice(si + 1).map(fixedAt).find(Boolean) || (laterOpen ? null : homePos);
      const score = (p) => {
        const t = timing.get(p.id), when = timeScore(t, d, slot); // aus Notiz, Kurzinfo und Öffnungszeiten
        const fit = slotFit(p, slot) || (wants(t, slot) ? 1.5 : 0);
        if (!fit || when === null) return -Infinity;
        const rain = wet[d] ? WET_FIT[p.cat] || 0 : 0;
        const dist = center && hasPos(p) ? km(center, p) : 3;
        if (!groups.get(d).has(p.id) && dist > 3 && !(dayScore(t, d) > 0)) return -Infinity; // nur Orte in der Gegend des Tages
        // Frühstück und Abend lieber in der Nähe der Unterkunft
        const nearHome = home && hasPos(home) && hasPos(p) && (slot === 'frueh' || slot === 'abend') ? minutes(home, p, tt, d) * 0.035 : 0;
        // Wegezeit vom vorigen Stopp und zum nächsten festen Termin (Minuten)
        const leg = hasPos(p) ? (prev ? Math.min(FAR, minutes(prev, p, tt, d)) * 0.045 : 0) + (nextFixed ? Math.min(FAR, minutes(nextFixed, p, tt, d)) * 0.03 : 0) : 1;
        return (fit + rain) * 2 + (p.hearts || 0) * 1.5 + when + (VERDICT[p.blurb_v] || 0) + (groups.get(d).has(p.id) ? 2 : 0) - Math.min(6, dist) * 0.4 - nearHome - leg;
      };
      const ranked = places.filter((p) => !p.day && !used.has(p.id))
        .map((p) => [score(p), p]).filter(([s]) => s > -Infinity)
        .sort((a, b) => b[0] - a[0]).map(([, p]) => p.id);
      const first = taken.get(`${d} ${slot}`);
      if (first) ranked.unshift(first);
      if (!ranked.length) continue;
      used.add(ranked[0]);
      out[d][slot] = { pick: ranked[0], alts: ranked.slice(1, 3) };
      if (hasPos(byId.get(ranked[0]))) prev = byId.get(ranked[0]);
    }
  }
  return out;
}

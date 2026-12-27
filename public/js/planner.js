// Vorplanung der ganzen Reise. Rein rechnerisch, ohne KI, läuft auf dem Handy (draft.js); der Server nutzt sie nur noch für alte App-Stände. So würde man auch von Hand planen:
//  1. Festes bleibt: Gebuchtes, Uhrzeiten, Flug und (beim Lückenfüllen) alles schon Eingeplante.
//  2. Großes zuerst: eine Studiotour weit draußen ist ein halber Tag und belegt ihre Abschnitte (stay.js).
//  3. "Machen wir" bekommt seinen Platz am passenden Wochentag und zur passenden Tageszeit (timing.js).
//  4. "Wenn Zeit bleibt" füllt die Lücken, die auf dem Weg liegen. Offene Stimmen kommen erst danach.
//  5. Ein Tag ist eine Runde ab der Unterkunft: Wege kosten, Kreuz und Quer lohnt sich nicht.
//  6. Abwechslung: je Gruppe ähnlicher Orte eine Grenze (groups.js), eine Pizza reicht. "Machen wir" bleibt trotzdem drin,
//     bis ihr im Duell etwas anderes entscheidet (dann kommt der Ort mit out hier an).
//  7. Läden, die nah beieinander liegen, sind ein gemeinsamer Bummel und kein Stopp je Laden.
// Statt Abschnitt für Abschnitt den nächstbesten Ort zu nehmen, bekommt jeder ganze Reiseplan eine Punktzahl. Gesucht wird
// der beste Plan durch viele kleine Tauschschritte (simuliertes Abkühlen, fester Zufall: gleiche Lage, gleicher Plan).
import { daySlots, SLOTS } from './frame.js';
import { timingOf, timeScore, wants, isStay } from './timing.js';
import { groupOf, isMarket } from './groups.js';
import { km, hasPos, roughMin, coversOf, kindsOf, isLong, KIND } from './stay.js';

export { SLOTS, km };
const toH = (t) => { const [h, m] = String(t).split(':').map(Number); return h + m / 60; };
export function slotOfTime(t) {
  const h = toH(t);
  return h < 10.5 ? 'frueh' : h < 12 ? 'vormittag' : h < 14.5 ? 'mittag' : h < 17.5 ? 'nachmittag' : 'abend';
}
export const slotOf = (p) => (SLOTS.includes(p.slot) ? p.slot : p.time ? slotOfTime(p.time) : null);

// ---------- Was passt wann ----------
const EVENING = /rooftop|dach|bar\b|show|broadway|times square/i;
const XMAS = /christmas|weihnacht|lichter|lights|rockefeller/i, winter = (d) => ['11', '12', '01'].includes(d.slice(5, 7)); // Lichter gibt es nur im Winter
const BREAKFAST = /frühstück|brunch|waff|pancake|bagel|rund um die uhr/i;
const HEARTY = /pizza|burger|sushi/i; // steht oft als Café drin, ist aber kein Frühstück
const text = (p) => `${p.title} ${p.blurb || ''} ${p.note || ''}`;
const sight = (p) => ['Sehen', 'Natur', 'Kultur', 'Shopping'].includes(p.cat) || groupOf(p) === 'markte';
const FIT = {
  frueh: (p) => (p.cat === 'Café' ? (HEARTY.test(text(p)) ? 0 : 3) : p.cat === 'Essen' && BREAKFAST.test(text(p)) ? 2 : 0),
  vormittag: (p) => (sight(p) ? 2 : p.cat === 'Weihnachten' ? 1 : 0),
  mittag: (p) => (p.cat === 'Essen' ? 3 : p.cat === 'Café' ? 1 : 0),
  nachmittag: (p) => (sight(p) || p.cat === 'Weihnachten' ? 2 : p.cat === 'Café' ? 1.5 : 0),
  abend: (p, d) => { const t = `${p.title} ${p.note || ''}`; return (p.cat === 'Nachts' ? 3 : 0) + (p.cat === 'Essen' ? 2 : 0) + (EVENING.test(t) || (winter(d) && XMAS.test(t)) ? 2 : 0); },
};
// Bei Regen oder Schnee (laut Vorhersage) lieber drinnen
const WET_FIT = { Natur: -2, Weihnachten: -1, Kultur: 1, Shopping: 1, Café: 1, Essen: 1 };
const NO_STOP = /^\s*(flug|rückflug|hinflug|flight)\b/i;

// ---------- Punkte ----------
const MUST = 4; // ab hier "Machen wir" (weightOf in votes.js)
const wish = (w) => (w >= MUST ? 26 + 6 * w :  w >= 2 ? 2 + 2.5 * w : 1.5 * w); // offene Stimmen zählen deutlich weniger
const VERDICT = { top: 1, meh: -1.5 };
const way = (min) => min * 0.1 + Math.max(0, min - 20) * 0.1; // lange Wege tun mehr weh
const ROUNDS = 4, STEPS = 4800; // Tauschschritte je freiem Abschnitt
const SAME_DAY = 4, CAFE_AGAIN = 1.5, SAME_TRIP = 1.5;
const POOL = 60, NEAR_CAFES = 6;
const TOO_MANY = 400; // je Ort über der Grenze seiner Gruppe
const STROLL = 2, STROLL_KM = 0.5; // so viele Läden kommen beim Bummeln höchstens dazu, so weit weg
// Halbtagesziele fangen früh an, sonst ist die Hälfte zu, wenn man ankommt
const BIG_START = { frueh: 1, vormittag: 3, mittag: -8, nachmittag: -18, abend: -30 };

const weekend = (d) => [0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay()); // dort ist es dann am vollsten

function randomOf(seed) { // mulberry32
  let a = seed;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// all: Orte mit hearts (Gewicht aus der Abstimmung). tt(a, b, tag): Minuten laut Fahrplan oder null.
// replan: schon Eingeplantes darf umziehen, außer es ist gebucht, hat eine Uhrzeit oder liegt vor `today`.
// limits: { gruppe: höchstens so viele } oder null. p.out: im Duell ausgeschieden, nicht einplanen.
// Rückgabe: { tag: { abschnitt: { pick, alts, leg, covers, mit } } }, mit: Läden gleich nebenan, die dazugehören, leg: Minuten Weg vom Stopp davor
export function draftPlan(all, days, { start, end, home = null, tt = null, frame = null, wet = {}, replan = false, limits = null, today = '', seed = 7, onScore = null } = {}) {
  const stays = (p) => p.day && (!replan || p.booked || p.time || p.day < today);
  const fixed = all.filter(stays), base = hasPos(home) ? home : null;

  // --- freie Abschnitte ---
  const plan = days.map((d) => {
    const here = fixed.filter((p) => p.day === d), slots = daySlots(d, { start, end, frame });
    const at = Object.fromEntries(SLOTS.map((s) => [s, here.filter((p) => slotOf(p) === s)]));
    const gone = new Set(here.flatMap((p) => coversOf(p, slotOf(p), base)));
    return { d, at, shown: SLOTS.filter((s) => slots.includes(s) || at[s].length), free: slots.filter((s) => !at[s].length && !gone.has(s) && !(d < today)) };
  });
  const open = plan.flatMap((x, i) => x.free.map((slot) => ({ day: i, slot })));
  const out = Object.fromEntries(days.map((d) => [d, {}]));
  if (!open.length) return out;
  const indexAt = new Map(open.map((o, i) => [`${o.day}${o.slot}`, i]));

  // --- Kandidaten: wo keiner hinwill, nur wenn es sonst zu wenig gibt ---
  let pool = all.filter((p) => !stays(p) && !p.out && !NO_STOP.test(p.title || '') && ((p.hearts || 0) >= 2 || !isStay(p)));
  const wanted = pool.filter((p) => p.hearts > 0);
  if (wanted.length >= open.length) pool = wanted;
  // --- Bummeln: Läden nah beieinander zusammenfassen, der beliebteste steht für alle ---
  const mit = new Map(), along = new Set();
  const shops = pool.filter((p) => p.cat === 'Shopping' && hasPos(p) && !p.approx && !isMarket(p) && p.hearts >= 2).sort((a, b) => b.hearts - a.hearts);
  for (const p of shops) {
    if (along.has(p)) continue;
    const near = shops.filter((x) => x !== p && !along.has(x) && !mit.has(x) && km(p, x) <= STROLL_KM).sort((a, b) => b.hearts - a.hearts || km(p, a) - km(p, b)).slice(0, STROLL);
    if (near.length) { mit.set(p, near); near.forEach((x) => along.add(x)); }
  }
  pool = pool.filter((p) => !along.has(p));

  const ranked = pool.map((p) => ({ p, w: (p.hearts || 0) + (VERDICT[p.blurb_v] || 0) * 0.1 + ((p.g?.rating || 4.3) - 4.3) * 0.2 })).sort((a, b) => b.w - a.w).map((x) => x.p);
  // Frühstück beim Hotel muss immer zur Wahl stehen, auch wenn die Liste lang ist
  const nearHotel = base ? ranked.slice(POOL).filter((p) => p.cat === 'Café' && hasPos(p) && km(base, p) < 1).slice(0, NEAR_CAFES) : [];
  pool = [...ranked.slice(0, POOL), ...nearHotel];

  // --- Wert jedes Orts in jedem Abschnitt, -Infinity: geht nicht ---
  const opens = (p, d, slot) => timeScore(timingOf(p), d, slot) !== null;
  const value = pool.map((p) => {
    const t = timingOf(p), own = wish(p.hearts || 0) + (VERDICT[p.blurb_v] || 0) + Math.max(-1, Math.min(0.7, (p.g?.rating || 4.3) - 4.3)) - (hasPos(p) ? 0 : 1);
    const big = isLong(p, base);
    return open.map(({ day, slot }) => {
      const d = days[day], when = timeScore(t, d, slot), fit = FIT[slot](p, d) || (wants(t, slot) && !(slot === 'vormittag' && p.cat === 'Café') ? 1.5 : 0);
      if (!fit || when === null) return -Infinity;
      if (big && (d === start || d === end)) return -Infinity; // Halbtagesausflüge nicht zwischen Flug und Koffer
      const extra = mit.get(p) || [];
      if (extra.some((x) => x.hearts >= MUST && !opens(x, d, slot))) return -Infinity; // sonst stünde "Machen wir" vor verschlossener Tür
      const stroll = extra.reduce((n, x) => n + (x.hearts >= MUST ? wish(x.hearts) : opens(x, d, slot) ? wish(x.hearts) * 0.4 : 0), 0);
      return own + stroll + fit * 1.2 + when + (wet[d] ? WET_FIT[p.cat] || 0 : 0) + (big ? BIG_START[slot] - (weekend(d) ? 2 : 0) : 0);
    });
  });
  const covers = pool.map((p) => open.map(({ slot }) => coversOf(p, slot, base)));

  // --- Wege, jedes Paar nur einmal gerechnet ---
  const everyone = [base, ...fixed, ...pool], N = everyone.length, first = 1 + fixed.length; // pool[x] hat die Nummer first + x
  const no = new Map(everyone.map((p, i) => [p, i])), placed = everyone.map((p) => hasPos(p)), ways = new Float64Array(N * N).fill(-1);
  const min = (i, j) => {
    if (i === j) return 0;
    if (!placed[i] || !placed[j]) return 15;
    const k = i < j ? i * N + j : j * N + i;
    if (ways[k] < 0) ways[k] = tt?.(everyone[i], everyone[j], days[0]) ?? roughMin(everyone[i], everyone[j]);
    return ways[k];
  };
  const kindNo = [[], ...[...fixed, ...pool].map((p) => kindsOf(p).map((k) => KIND.indexOf(k)))];

  const groupKeys = limits ? Object.keys(limits) : [], groupNo = [-1, ...[...fixed, ...pool].map((p) => (limits ? groupKeys.indexOf(groupOf(p)) : -1))];
  const groupMax = groupKeys.map((k) => limits[k]), groupAll = new Int16Array(groupKeys.length), groupSoft = new Int16Array(groupKeys.length);

  // --- Punktzahl eines Tages: Wünsche, Wege als Runde ab der Unterkunft, Abwechslung ---
  const has = open.map(() => -1); // Abschnitt -> Index im pool
  const whereIs = pool.map(() => -1);
  // je Tag die Abschnitte der Reihe nach: Nummern der festen Stopps und der freie Platz (-1: keiner)
  const lines = plan.map(({ at, shown }, i) => shown.map((s) => ({ s, at: at[s].map((p) => no.get(p)), o: indexAt.get(`${i}${s}`) ?? -1 })));
  const long = everyone.map((p) => Boolean(p && p !== base && isLong(p, base)));
  const cafe = everyone.map((p) => p?.cat === 'Café');
  const dayCount = new Int8Array(KIND.length), tripCount = new Int8Array(KIND.length);
  function dayPoints(i) {
    const far = days[i] === end ? 1.6 : 1; // am Abreisetag nichts Weites
    let sum = 0, prev = base ? 0 : -1, blocked = 0, cafes = 0;
    dayCount.fill(0);
    // Frühstück ohne Umweg, erst recht vor einem Halbtagesausflug
    const early = lines[i].some(({ at, o }) => at.some((n) => long[n]) || (o >= 0 && has[o] >= 0 && long[first + has[o]])) ? 3.5 : 1.4;
    const visit = (n, s) => {
      if (placed[n]) { if (prev >= 0) sum -= way(min(prev, n)) * far * (s === 'frueh' ? early : 1); prev = n; }
      for (const k of kindNo[n]) if (dayCount[k]++) sum -= SAME_DAY;
      if (cafe[n] && cafes++) sum -= CAFE_AGAIN * (cafes - 1);
    };
    for (const { s, at, o } of lines[i]) {
      for (const n of at) visit(n, s);
      if (o < 0 || has[o] < 0) continue;
      sum += value[has[o]][o];
      for (const c of covers[has[o]][o]) blocked |= 1 << SLOTS.indexOf(c);
      visit(first + has[o], s);
    }
    if (blocked) for (const { s, at, o } of lines[i]) if (blocked & (1 << SLOTS.indexOf(s)) && (at.length || (o >= 0 && has[o] >= 0))) sum -= 1000;
    if (base && prev > 0) sum -= way(min(prev, 0)) * 0.5 * far;
    return sum;
  }
  const again = () => {
    let sum = 0;
    tripCount.fill(0);
    for (let n = 1; n < first; n++) for (const k of kindNo[n]) tripCount[k]++;
    for (const x of has) if (x >= 0) for (const k of kindNo[first + x]) if (tripCount[k]++) sum -= SAME_TRIP;
    if (!groupKeys.length) return sum;
    groupAll.fill(0); groupSoft.fill(0);
    for (let n = 1; n < first; n++) if (groupNo[n] >= 0) groupAll[groupNo[n]]++;
    for (const x of has) if (x >= 0 && groupNo[first + x] >= 0) { groupAll[groupNo[first + x]]++; if (pool[x].hearts < MUST) groupSoft[groupNo[first + x]]++; }
    for (let g = 0; g < groupMax.length; g++) sum -= Math.max(0, Math.min(groupAll[g] - groupMax[g], groupSoft[g])) * TOO_MANY;
    return sum;
  };
  const points = days.map((_, i) => dayPoints(i));
  let total = points.reduce((a, b) => a + b, 0) + again();

  // Ort x in Abschnitt o legen (x = -1: leeren). Wer dort war, rückt auf den alten Platz von x, wenn er dort passt.
  function put(o, x) {
    const old = has[o], from = x >= 0 ? whereIs[x] : -1;
    if (from === o || (x < 0 && old < 0)) return null;
    has[o] = x; if (x >= 0) whereIs[x] = o;
    if (from >= 0) has[from] = old >= 0 && value[old][from] > -Infinity ? old : -1;
    if (old >= 0) whereIs[old] = from >= 0 && has[from] === old ? from : -1;
    const a = open[o].day, b = from >= 0 ? open[from].day : a, pa = points[a], pb = points[b], t0 = total;
    points[a] = dayPoints(a); if (b !== a) points[b] = dayPoints(b);
    total = points.reduce((p, q) => p + q, 0) + again();
    return { gain: total - t0, undo: () => { has[o] = old; if (from >= 0) has[from] = x; if (x >= 0) whereIs[x] = from; if (old >= 0) whereIs[old] = o; points[a] = pa; points[b] = pb; total = t0; } };
  }

  // Zwei ganze Tage tauschen, Abschnitt für Abschnitt. Nur wenn jeder Ort auch am anderen Tag geht.
  function swapDays(a, b) {
    if (a === b) return null;
    const pairs = SLOTS.map((s) => [indexAt.get(`${a}${s}`), indexAt.get(`${b}${s}`)]).filter(([p, q]) => p !== undefined && q !== undefined);
    if (!pairs.length || pairs.some(([p, q]) => (has[p] >= 0 && value[has[p]][q] === -Infinity) || (has[q] >= 0 && value[has[q]][p] === -Infinity))) return null;
    const flip = () => pairs.forEach(([p, q]) => { [has[p], has[q]] = [has[q], has[p]]; if (has[p] >= 0) whereIs[has[p]] = p; if (has[q] >= 0) whereIs[has[q]] = q; });
    const pa = points[a], pb = points[b], t0 = total;
    flip(); points[a] = dayPoints(a); points[b] = dayPoints(b); total += points[a] + points[b] - pa - pb;
    return { gain: total - t0, undo: () => { flip(); points[a] = pa; points[b] = pb; total = t0; } };
  }

  const fits = open.map((_, o) => pool.map((_, x) => x).filter((x) => value[x][o] > -Infinity));
  const rnd = randomOf(seed), pick = (n) => Math.floor(rnd() * n), steps = Math.min(120000, open.length * STEPS);
  const settle = (to) => {
    to.forEach((x, o) => { has[o] = x; }); whereIs.fill(-1); has.forEach((x, o) => { if (x >= 0) whereIs[x] = o; });
    days.forEach((_, i) => { points[i] = dayPoints(i); }); total = points.reduce((p, q) => p + q, 0) + again();
  };
  let best = [...has], bestTotal = total, last = 0;
  for (let i = 0; i < steps; i++) {
    // mehrere Durchgänge: erst grob über die ganze Reise, dann immer wieder vom besten Stand aus aufwärmen
    const round = Math.floor((i / steps) * ROUNDS), t = (i / steps) * ROUNDS - round, heat = (round ? 11 : 20) * (1 - t) ** 2 + 0.05;
    if (round !== last) { last = round; settle(best); }
    let m;
    if (rnd() < 0.06) m = swapDays(pick(days.length), pick(days.length));
    else {
      const o = pick(open.length);
      if (!fits[o].length) continue;
      // Beliebte öfter probieren: die Liste ist nach Gewicht sortiert
      m = put(o, rnd() < 0.08 ? -1 : fits[o][Math.floor(rnd() ** 1.7 * fits[o].length)]);
    }
    if (!m) continue;
    if (m.gain < 0 && rnd() >= Math.exp(m.gain / heat)) { m.undo(); continue; }
    if (total > bestTotal + 1e-9) { bestTotal = total; best = [...has]; }
  }
  settle(best);
  // Feinschliff: jeder einzelne Tausch, solange einer etwas bringt
  for (let better = true, n = 0; better && n < 6; n++) {
    better = false;
    for (let o = 0; o < open.length; o++) for (const x of [-1, ...fits[o]]) { const m = put(o, x); if (m) { if (m.gain > 0.01) better = true; else m.undo(); } }
  }

  onScore?.(total);

  // --- Ergebnis: je Abschnitt der Ort und zwei Alternativen, die an dieser Stelle am besten passen ---
  plan.forEach(({ d }, i) => {
    let prev = base ? 0 : -1;
    const gone = new Set(lines[i].flatMap(({ o }) => (o >= 0 && has[o] >= 0 ? covers[has[o]][o] : [])));
    for (const { s, at, o } of lines[i]) {
      for (const n of at) if (placed[n]) prev = n;
      const x = o < 0 ? -1 : has[o];
      if (x < 0 || gone.has(s)) continue;
      const alts = fits[o].filter((y) => whereIs[y] < 0).map((y) => { const m = put(o, y), g = m.gain; m.undo(); return [g, y]; })
        .filter(([g]) => g > -200).sort((a, b) => b[0] - a[0]).slice(0, 3).map(([, y]) => pool[y].id);
      const next = (mit.get(pool[x]) || []).filter((y) => opens(y, d, s)).sort((a, b) => km(pool[x], a) - km(pool[x], b)).map((y) => y.id);
      out[d][s] = { pick: pool[x].id, alts, leg: prev >= 0 && placed[first + x] ? Math.round(min(prev, first + x)) : null, ...(covers[x][o].length ? { covers: covers[x][o] } : {}), ...(next.length ? { mit: next } : {}) };
      if (placed[first + x]) prev = first + x;
    }
  });
  return out;
}

// Plan: zwei Ansichten eines Tages.
//  Ablauf: fünf lockere Abschnitte (Frühstück bis Abend); freie Abschnitte zeigen einen Vorschlag aus den Ideen.
//  Karte: der Tag als Route, darunter die Stopps als wischbare Karten.
import { esc, ICON, fmtLong, toast, openSheet, weekday, dayNum, monthName } from './ui.js';
import { S, scoreOf, frame, trip, stopsOf, defaultDay, heartsOf, commentsOf, place, mutate, SLOTS, SLOT_LABEL, slotOf, whenLabel, localPlace, steps } from './state.js';
import { api } from './api.js';
import { dayChips, stopCard, sticker, avatars, empty, register, routeUrl, areaOf, photo, blurbHTML } from './components.js';
import { thread, mountThread, openPlace, keepOpen } from './sheets.js';
import { loadMapLib, baseMap, addPin, addRoute, addHome, hasCoords, declutter, hotspot, NEAR, showNet } from './map.js';
import { filterButton, applyFilter, listBase } from './filter.js';
import { tripRouter } from './transit/auto.js';
import { londonWays } from './transit/tfl.js';
import { walkWins } from './transit/router.js';
import { coversOf, nextDoor } from './stay.js';
import { draft } from './draft.js';
import { km } from './transit/router.js';
import { daySlots } from './frame.js';
import { reasonFor, isStay } from './timing.js';
import { standTag } from './vote.js';
import { mountDrag } from './drag.js';
import { weatherLine, weatherInfo } from './weather.js';

export const planUi = { day: null, mode: 'ablauf', draft: null, stamp: '', loading: false, alt: {}, skip: new Set(), undo: null };
let map = null;

function miniCard(p, i) {
  const hs = heartsOf(p.id);
  const nc = commentsOf(`place:${p.id}`).length;
  return `<article class="mini has-ph ${p.booked ? 'booked' : ''}" data-act="openPlace" data-id="${p.id}" data-i="${i}" tabindex="0">
    <div class="mini-ph">${photo(p)}</div>
    <div class="mini-top"><span class="num">${i + 1}</span><span class="time">${esc(whenLabel(p))}</span>${sticker(p.cat, 'sm')}${p.booked ? '<span class="okmini">gebucht</span>' : ''}</div>
    <h3>${esc(p.title)}</h3>
    <p class="ar">${esc(areaOf(p))}</p>
    <div class="ft">${avatars(hs)}${nc ? `<span class="cnt">${ICON.chat}${nc}</span>` : ''}<a class="go" href="${routeUrl(p)}" target="_blank" rel="noopener" data-stop>Route →</a></div>
  </article>`;
}

export function viewPlan() {
  const t = trip();
  if (!planUi.day || !t.days.includes(planUi.day)) planUi.day = defaultDay();
  const d = planUi.day;
  if (!d) return `<div class="top"><h1>Plan</h1></div><div class="page">${empty('Noch keine Reisedaten', 'Die Reiseleitung trägt Start und Ende unter Infos ein.')}</div>`;
  const stops = stopsOf(d);
  const notes = commentsOf(`day:${d}`).length;
  const head = `<div class="plan-head">
      <div class="plan-title"><h1><small>${dayNum(d)}. ${monthName(d)}</small>${weekday(d)}</h1>
        <div class="seg" role="group" aria-label="Ansicht"><button class="${planUi.mode === 'ablauf' ? 'on' : ''}" data-act="planMode" data-m="ablauf">Ablauf</button><button class="${planUi.mode === 'karte' ? 'on' : ''}" data-act="planMode" data-m="karte">Karte</button></div></div>
      ${dayChips(d)}
      ${weatherLine(d, 'in-head')}
    </div>`;
  const tools = `<div class="plan-tools">
      <button class="btn sm" data-act="suggest">${ICON.spark}Reise vorplanen</button>
      ${planUi.undo ? `<button class="btn sm" data-act="planUndo">${ICON.back}Alter Plan</button>` : ''}
      <button class="btn sm" data-act="pickFromPool" data-day="${d}">${ICON.heart}Aus den Ideen</button>
      <button class="btn sm" data-act="dayNotes" data-day="${d}">${ICON.chat}Notizen${notes ? ` (${notes})` : ''}</button>
    </div>`;

  if (planUi.mode === 'ablauf') return `<div class="plan-list">${head}<div class="page">${tools}${ablauf(d)}</div></div>`;
  return `<div class="planmap">
    ${head}
    <div id="map" role="application" aria-label="Karte des Tages"></div>
    <div class="carousel-wrap">
      <div class="map-tools"><button class="map-net" type="button" data-map-net hidden>${TRAIN_IC}Bahnnetz</button>${filterButton()}<button class="map-all" type="button" data-map-all hidden>Alle Orte</button></div>
      ${tools}
      <div class="carousel" data-carousel>
        ${stops.map(miniCard).join('')}
        <article class="mini add">
          <b>${stops.length ? 'Noch was?' : 'Der Tag ist noch frei'}</b>
          <p class="ar">${stops.length ? 'Weitere Orte für diesen Tag' : 'Holt euch Orte aus den Ideen oder lasst einen Vorschlag machen.'}</p>
          <div class="row-btns"><button class="btn sm primary" data-act="addIdea" data-day="${d}">${ICON.plus}Neuer Ort</button></div>
        </article>
      </div>
    </div>
  </div>`;
}

// ---------- Ablauf ----------
const I = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const SLOT_IC = {
  frueh: I('<path d="M5 9h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5z"/><path d="M16 10h1.5a2.5 2.5 0 0 1 0 5H16M8 3v2M11 3v2"/>'),
  vormittag: I('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5"/>'),
  mittag: I('<path d="M7 3v8a2 2 0 0 0 4 0V3M9 11v10M17 3c-2 1-3 4-3 7h3v11"/>'),
  nachmittag: I('<path d="M3 17h18M6 17a6 6 0 0 1 12 0M12 5v3M5 9l2 1.5M19 9l-2 1.5"/>'),
  abend: I('<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>'),
};
function daySlotsOf(d) {
  const t = trip();
  const base = daySlots(d, { start: t.start, end: t.end, frame: frame() });
  const used = new Set(stopsOf(d).map(slotOf).filter(Boolean));
  return SLOTS.filter((s) => base.includes(s) || used.has(s));
}
const HOME_IC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"><path d="M4 11 12 4l8 7v9h-5v-6H9v6H4z"/></svg>';
const dur = (min) => (min < 60 ? `${min} Min.` : `${Math.floor(min / 60)} Std.${min % 60 ? ` ${min % 60} Min.` : ''}`);
const stampOf = () => S.data.places.map((p) => `${p.id}${p.day || ''}${p.slot || ''}${p.time || ''}${p.note || ''}${p.blurb || ''}`).join() + JSON.stringify([S.data.duels, trip().limits, S.data.hearts, S.data.nopes, S.data.places.map((p) => p.decision)]) + JSON.stringify(trip().hotel) + JSON.stringify(S.data.items.map((i) => i.data)) + Boolean(router.r);

export const draftFor = (opt) => draft(Promise.race([ensureRouter(), new Promise((ok) => setTimeout(ok, 3000, null))]), opt); // ein neues Netz aus OSM kann dauern
function ensureDraft() {
  const st = stampOf();
  if (planUi.stamp === st || planUi.loading) return;
  // nach einem Fehlschlag (z. B. kein Netz) erst nach einer Minute wieder versuchen, sonst Endlosschleife
  if (planUi.failedAt && Date.now() - planUi.failedAt < 60e3) return;
  planUi.loading = true;
  const id = trip().id;
  draftFor()
    .then((r) => { if (trip().id !== id) return; planUi.draft = r; planUi.stamp = st; planUi.alt = {}; planUi.failedAt = 0; window.dispatchEvent(new Event('rb:render')); })
    .catch(() => { planUi.failedAt = Date.now(); })
    .finally(() => { planUi.loading = false; });
}
// Aktueller Vorschlag für einen Abschnitt (mit "Andere" durchblättern)
function suggestionFor(d, slot) {
  const key = `${d}:${slot}`;
  if (planUi.skip.has(key)) return null;
  const e = planUi.draft?.[d]?.[slot];
  if (!e) return null;
  const list = [e.pick, ...e.alts].map(place).filter((p) => p && !p.day);
  if (!list.length) return null;
  const p = list[(planUi.alt[key] || 0) % list.length];
  return { p, n: list.length, mit: p.id === e.pick ? (e.mit || []).map(place).filter((x) => x && !x.day) : [] };
}

// ---------- Gleich nebenan ----------
// Was auch auf eurer Liste steht und nur ein paar Schritte neben einem Stopp des Tages liegt
function nextDoors(d, stops) {
  const inDraft = new Set(Object.values(planUi.draft || {}).flatMap((x) => Object.values(x).flatMap((e) => [e.pick, ...(e.mit || [])])));
  const from = steps() ? 2 : 1;
  const ideas = S.data.places.filter((p) => !p.day && !inDraft.has(p.id) && !isStay(p));
  const found = nextDoor(stops, ideas, (p) => (scoreOf(p) >= from ? scoreOf(p) : 0));
  return (p) => {
    const list = found.get(p.id) || [];
    return list.length ? `<div class="nexts"><small>Gleich nebenan</small>${list.map((n) => `<button data-act="openPlace" data-id="${n.p.id}">${esc(n.p.title)}<i>${n.min} Min.</i></button>`).join('')}</div>` : '';
  };
}

// ---------- Verschieben per Ziehen ----------
// In einen Abschnitt (mit Reihenfolge) oder auf einen anderen Tag. Eine Uhrzeit, die nicht zum neuen
// Abschnitt passt, fällt weg; bei gebuchten Stopps wird vorher gefragt.
async function dropStop({ id, kind, day, slot, index }) {
  const p = place(id);
  if (!p) return;
  if (kind === 'day') {
    if (day === p.day) return;
    if (p.booked && p.time && !confirm(`${p.title} ist für ${p.time} Uhr gebucht. Trotzdem auf einen anderen Tag legen?`)) return;
    const mv = { id, day, slot: slotOf(p), time: p.time || '', ord: Date.now() };
    await applyMoves([mv], `Auf ${weekday(day)} verschoben`);
    return;
  }
  const toSlot = slot || null;
  const keepTime = p.time && (!toSlot || slotOfTimeH(p.time) === toSlot);
  if (p.time && !keepTime && p.booked && !confirm(`${p.title} ist für ${p.time} Uhr gebucht. Die Uhrzeit passt nicht zum neuen Abschnitt und wird entfernt. Trotzdem verschieben?`)) return;
  const same = stopsOf(day).filter((x) => x.id !== id && (slotOf(x) || null) === toSlot);
  same.splice(Math.min(index ?? same.length, same.length), 0, p);
  const moves = same.map((x, i) => ({ id: x.id, day, slot: toSlot, time: x.id === id ? (keepTime ? p.time : '') : (x.time || ''), ord: i + 1 }));
  const changed = (slotOf(p) || null) !== toSlot || p.day !== day;
  await applyMoves(moves, changed ? (toSlot ? `Jetzt: ${SLOT_LABEL[toSlot]}` : 'Ohne festen Abschnitt') : '');
}
const slotOfTimeH = (t) => { const [h, m] = t.split(':').map(Number); const x = h + m / 60; return x < 10.5 ? 'frueh' : x < 12 ? 'vormittag' : x < 14.5 ? 'mittag' : x < 17.5 ? 'nachmittag' : 'abend'; };
async function applyMoves(moves, msg) {
  try {
    await mutate('/plan/apply', { method: 'POST', body: { moves } }, (d) => {
      for (const mv of moves) { const x = d.places.find((q) => q.id === mv.id); if (x) Object.assign(x, { day: mv.day, slot: mv.slot, time: mv.time, ord: mv.ord }); }
    });
    if (msg) toast(msg);
  } catch (e) { toast(e.message); }
}

// ---------- Wege zwischen den Stopps und Bahnnetz ----------
let router = { key: null, r: null, loading: null };
function ensureRouter() {
  const t = trip(), points = [t.hotel, ...S.data.places].filter((p) => p && hasCoords(p));
  // mit den ersten Orten einer neuen Reise nochmal nachsehen
  const key = `${t.id}|${points.length > 0}`;
  if (router.key === key) return router.loading;
  const mine = router = { key, r: null, loading: null };
  mine.loading = tripRouter(t, points).catch(() => null).then((r) => {
    mine.r = r;
    if (r?.name === 'London') mine.live = londonWays(t.id, r.net, () => { if (router === mine && planUi.mode === 'ablauf') window.dispatchEvent(new Event('rb:render')); });
    if (r && router === mine && planUi.mode === 'ablauf') window.dispatchEvent(new Event('rb:render'));
    return r;
  });
  return mine.loading;
}
const WALK_IC = I('<circle cx="13" cy="4" r="2"/><path d="m9 21 2-6 3 3v3M10 12l1-4 3 2 3 1M11 8l-3 2-1 4"/>');
const BUS_IC = I('<rect x="4" y="4" width="16" height="14" rx="3"/><path d="M4 12h16M7 18v2.500M17 18v2.500M2 8v3M22 8v3"/><circle cx="8" cy="15" r=".6"/><circle cx="16" cy="15" r=".6"/>');
const TRAIN_IC = I('<rect x="5" y="3" width="14" height="14" rx="4"/><path d="M5 11h14M8 21l2-4M16 21l-2-4"/><circle cx="9" cy="14" r=".6"/><circle cx="15" cy="14" r=".6"/>');
// Echte Verbindung (transit/tfl.js) statt der gerechneten; Laufen bleibt die Wahl, wenn es kaum länger dauert
function withLive(r, live, a, b) {
  const far = km(a, b), walk = r?.walk || (far < 4 ? { min: Math.max(1, Math.round(far * 12.5)) } : null);
  if (live.min === null) return r || walk && { min: walk.min, mode: 'walk', lines: [], walk };
  const mode = walk && walkWins(walk.min, live.min) ? 'walk' : 'transit';
  return { min: mode === 'walk' ? walk.min : live.min, mode, walk, transit: live };
}
// Weg zwischen zwei Stopps: empfohlene Art zuerst, bei Wegen bis 35 Min. zu Fuß auch die andere Möglichkeit
function leg(a, b, d, slot, sug = false) {
  if (b && !hasCoords(b) && a) return `<button class="leg leg-miss" data-act="locatePlace" data-id="${b.id}">${ICON.pin || ICON.map}<span>Kein Weg, die Lage fehlt noch. <u>Lage setzen</u></span></button>`;
  if (!router.r || !a || !b || !hasCoords(a) || !hasCoords(b)) return '';
  let r = router.r.trip(a, b, { date: d });
  const live = router.live?.(a, b, d, slot);
  if (live) r = withLive(r, live, a, b);
  const about = router.r.approx ? 'ca. ' : '';
  const url = (mode) => `https://www.google.com/maps/dir/?api=1&origin=${a.lat},${a.lng}&destination=${b.lat},${b.lng}&travelmode=${mode}`;
  if (!r) return `<div class="leg ${sug ? 'to-sug' : ''}"><a class="leg-o" href="${url('transit')}" target="_blank" rel="noopener" data-stop>${ICON.map}<span>Weg in Google Maps ansehen</span></a></div>`;
  const walkOpt = r.walk ? `<a class="leg-o" href="${url('walking')}" target="_blank" rel="noopener" data-stop aria-label="${r.walk.min} Minuten zu Fuß">${WALK_IC}<span>${r.walk.min} Min. zu Fuß</span></a>` : '';
  const t = r.transit;
  const trainOpt = t ? `<a class="leg-o" href="${url('transit')}" target="_blank" rel="noopener" data-stop aria-label="${t.min} Minuten mit ${esc(t.lines.map((l) => l.name).join(', '))} ab ${esc(t.from)}">${t.lines.every((l) => /^Bus /.test(l.name)) ? BUS_IC : TRAIN_IC}<span>${about}${t.min} Min. ${t.lines.map((l) => `<i class="ln" style="background:${l.color};color:${l.text}">${esc(l.name)}</i>`).join('')}${r.mode === 'transit' ? `<small>ab ${esc(t.from)}</small>` : ''}</span></a>` : '';
  // die andere Möglichkeit nur, wenn sie eine echte Wahl ist (Bahn kaum langsamer, Laufweg nicht zu lang)
  const showOther = r.mode === 'walk' ? t && r.walk.min >= 10 && t.min <= r.walk.min + 5 : r.walk && r.walk.min <= 35;
  const first = r.mode === 'walk' ? walkOpt : trainOpt;
  const other = showOther ? (r.mode === 'walk' ? trainOpt : walkOpt) : '';
  return `<div class="leg ${sug ? 'to-sug' : ''} ${r.min >= 45 ? 'long' : ''}">${first}${other ? `<span class="leg-alt"><em>oder</em>${other}</span>` : ''}</div>`;
}

const GRIP = '<svg viewBox="0 0 24 24" aria-hidden="true"><g fill="currentColor"><circle cx="9" cy="6" r="1.7"/><circle cx="15" cy="6" r="1.7"/><circle cx="9" cy="12" r="1.7"/><circle cx="15" cy="12" r="1.7"/><circle cx="9" cy="18" r="1.7"/><circle cx="15" cy="18" r="1.7"/></g></svg>';
function rowCard(p) {
  const hs = heartsOf(p.id);
  return `<article class="row-card ${p.booked ? 'booked' : ''}" data-act="openPlace" data-id="${p.id}" tabindex="0">
    <div class="rc-ph">${photo(p)}</div>
    <div class="rc-main"><b>${esc(p.title)}</b><span class="ar">${esc([p.time, areaOf(p)].filter(Boolean).join(' · '))}</span>
      <span class="rc-ft">${sticker(p.cat, 'sm')}${p.booked ? '<span class="okmini">gebucht</span>' : ''}${avatars(hs, 'xs')}</span>
      ${blurbHTML(p, 'one')}</div>
    <button class="drag-h" data-drag="${p.id}" data-stop aria-label="${esc(p.title)} verschieben" title="Ziehen zum Verschieben">${GRIP}</button>
  </article>`;
}

// Woher die Fahrzeiten kommen (die Quellen möchten genannt werden)
function netSource() {
  if (!router.r) return '';
  const src = { 'TfL Open Data': 'Bus und Bahn: Powered by TfL Open Data', 'MTA GTFS': 'Fahrzeiten: Fahrplan der MTA', OpenStreetMap: 'Linien: © OpenStreetMap-Mitwirkende. Fahrzeiten geschätzt.' }[router.r.source];
  return src ? `<p class="net-src">${src}</p>` : '';
}

function ablauf(d) {
  ensureDraft();
  ensureRouter();
  const t = trip();
  const stops = stopsOf(d);
  const fr = frame();
  const arrive = d === t.start ? fr.arrive : null;
  const leave = d === t.end ? fr.leave : null;
  // Route des Tages: Unterkunft → Stopps und Vorschläge → Unterkunft
  let last = t.hotel && (d !== t.start || arrive) ? t.hotel : null;
  const step = (p, sug, slot = slotOf(p)) => { const h = leg(last, p, d, slot, sug); if (hasCoords(p)) last = p; return h; };
  const loose = stops.filter((p) => !slotOf(p));
  let anySug = false;
  // Vorschläge des Tages vorab, damit Belegtes und "gleich nebenan" sie mitzählen
  const slotsToday = daySlotsOf(d), sugs = new Map(slotsToday.filter((s) => !stops.some((p) => slotOf(p) === s)).map((s) => [s, suggestionFor(d, s)]).filter(([, x]) => x));
  const busy = new Map();
  for (const [p, s] of [...stops.map((p) => [p, slotOf(p)]), ...[...sugs].map(([s, x]) => [x.p, s])]) for (const c of coversOf(p, s, t.hotel)) busy.set(c, p);
  const beside = nextDoors(d, [...stops, ...[...sugs.values()].map((x) => x.p)]);
  const sections = slotsToday.map((slot) => {
    const here = stops.filter((p) => slotOf(p) === slot);
    let body = here.map((p) => step(p) + rowCard(p) + beside(p)).join('');
    if (!here.length) {
      const sg = busy.has(slot) ? null : sugs.get(slot);
      if (busy.has(slot)) body = `<p class="slot-free">Da seid ihr bei ${esc(busy.get(slot).title)}.</p>`;
      else if (sg) {
        anySug = true;
        const hs = heartsOf(sg.p.id), why = reasonFor(sg.p, d, slot), tag = standTag(sg.p);
        body = step(sg.p, true, slot) + `<div class="sugcard">
          <div class="sc-ph" data-act="openPlace" data-id="${sg.p.id}">${photo(sg.p)}</div>
          <div class="sc-main"><small>Vorschlag${tag}</small><b data-act="openPlace" data-id="${sg.p.id}">${esc(sg.p.title)}</b>
            <span class="ar">${esc([areaOf(sg.p), hs.length ? `${hs.map((m) => m.name).join(', ')} ${hs.length === 1 ? 'will' : 'wollen'} hin` : ''].filter(Boolean).join(' · '))}</span>${why ? `<span class="sc-why">${esc(why)}</span>` : ''}${sg.mit.length ? `<span class="sc-why">Dazu gleich nebenan: ${esc(sg.mit.map((x) => x.title).join(', '))}</span>` : ''}
            <div class="sc-btns"><button class="btn sm primary" data-act="sugTake" data-day="${d}" data-slot="${slot}" data-id="${sg.p.id}">${ICON.check}Passt</button>
              ${sg.n > 1 ? `<button class="btn sm" data-act="sugNext" data-day="${d}" data-slot="${slot}">${ICON.refresh}Andere</button>` : ''}
              <button class="icon" data-act="sugSkip" data-day="${d}" data-slot="${slot}" aria-label="Frei lassen">${ICON.close}</button></div></div>
        </div>${beside(sg.p)}`;
      } else {
        body = `<p class="slot-free">${planUi.loading && !planUi.draft ? 'Suche Vorschläge …' : 'Frei. Zeit zum Treibenlassen.'}</p>`;
      }
    }
    return `<section class="slot ${here.length ? 'filled' : ''}" data-slot="${slot}" data-day="${d}"><div class="slot-h"><span class="slot-ic" aria-hidden="true">${SLOT_IC[slot]}</span><h3>${SLOT_LABEL[slot]}</h3>
      <button class="slot-add" data-act="addIdea" data-day="${d}" data-slot="${slot}" aria-label="Ort für ${SLOT_LABEL[slot]} hinzufügen">${ICON.plus}</button></div>${body}</section>`;
  }).join('');
  const back = t.hotel ? leg(last, t.hotel, d, leave ? 'nachmittag' : 'zurueck') : '';
  const isAdmin = S.data.me.role === 'admin';
  const missing = (what) => `<p class="hint">${what} ${isAdmin ? '<a href="#/infos">Unter Infos die Flugzeiten eintragen</a>, dann plant die App das genau.' : 'Sobald die Flugzeiten unter Infos stehen, plant die App das genau.'}</p>`;
  const wi = weatherInfo(d);
  const hint = (d === t.start && !arrive ? missing('Anreisetag: Ankunft am späten Nachmittag, nach der Einreise bleibt der Abend.') : '')
    + (d === t.end && !leave ? missing('Abreisetag: Der Vormittag ist noch frei, abends geht der Flug.') : '')
    + (leave ? `<p class="hint">Check-out bis ${esc(leave.checkout)} Uhr. Das Gepäck kann bis zur Abfahrt im Hotel bleiben.</p>` : '')
    + (wi?.wet ? '<p class="hint">Regen oder Schnee angesagt, die Vorschläge setzen eher auf drinnen.</p>' : '');
  const hm = (cls, extra = '') => (t.hotel ? `<div class="home-row ${cls}">${HOME_IC}<span>${esc(t.hotel.name)}${extra}</span></div>` : '');
  const startRow = arrive
    ? `<div class="trip-row">${ICON.plane}<span><b>Landung ${esc(arrive.land)}${arrive.airport ? ` in ${esc(arrive.airport)}` : ''}</b><small>Einreise, Gepäck und Fahrt ins Hotel, ca. ${dur(75 + arrive.transfer)}</small></span></div>${hm('start', `<small>ca. ${esc(arrive.hotelAt)}</small>`)}`
    : d !== t.start ? hm('start') : '';
  const endRow = leave
    ? back + hm('end', '<small>Gepäck holen</small>') + `<div class="trip-row go">${ICON.plane}<span><b>Ab zum Flughafen um ${esc(leave.leaveAt)}</b><small>Abflug ${esc(leave.dep)}${leave.airport ? ` in ${esc(leave.airport)}` : ''}, Fahrt ca. ${dur(leave.transfer)}, 3 Std. vorher da sein</small></span></div>`
    : t.hotel ? back + hm('end') : '';
  return `${hint}
    ${anySug ? `<button class="btn primary wide" data-act="sugTakeAll" data-day="${d}">${ICON.check}Vorschläge für ${weekday(d)} übernehmen</button>` : ''}
    <div class="slots">${startRow}${sections}${endRow}</div>
    ${netSource()}
    ${loose.length ? `<section class="slot" data-slot="" data-day="${d}"><div class="slot-h"><span class="slot-ic" aria-hidden="true">${I('<circle cx="12" cy="12" r="3"/>')}</span><h3>Irgendwann</h3></div>${loose.map(rowCard).join('')}</section>` : ''}`;
}

export async function mountPlan(root) {
  planUi.refilter = null;
  if (planUi.mode !== 'karte') { mountDrag(root, dropStop); return; }
  const el = root.querySelector('#map');
  if (!el) return;
  let ml;
  try { ml = await loadMapLib(); } catch (e) { el.innerHTML = `<p class="empty">${esc(e.message)}</p>`; return; }
  if (!el.isConnected) return;
  if (map) { map.remove(); map = null; }
  map = baseMap(ml, el);
  const d = planUi.day;
  const all = stopsOf(d);
  const stops = all.filter(hasCoords);
  const markers = new Map();
  // Alle anderen Orte blass im Hintergrund, damit man sieht, was in der Nähe liegt
  // Lieblinge zuerst, die behalten bei Gedränge ihr Symbol
  // Orte, die schon an einem anderen Tag stehen, bleiben sichtbar und tragen einen Haken
  const sorted = S.data.places.filter((p) => p.day !== d && hasCoords(p)).sort((a, b) => scoreOf(b) - scoreOf(a));
  const matches = () => { const on = new Set(applyFilter(listBase())); return sorted.filter((p) => on.has(p)); };
  let ideas = matches();
  const ideaPins = sorted.map((p) => ({ p, m: addPin(ml, map, p, '', { faint: true, onClick: () => openPlace(p.id) }) }));
  stops.forEach((p) => {
    const i = all.indexOf(p);
    markers.set(i, { m: addPin(ml, map, p, String(i + 1), { onClick: () => scrollToCard(i) }), p });
  });
  const hotel = trip().hotel;
  if (hotel) addHome(ml, map, hotel);
  // Route: morgens von der Unterkunft los, abends dorthin zurück
  const path = hotel && stops.length ? [hotel, ...stops, hotel] : stops;
  if (path.length > 1) addRoute(map, path);
  const bottomPad = root.querySelector('.carousel-wrap')?.offsetHeight || 200;
  const padding = { top: 170, bottom: bottomPad + 30, left: 50, right: 50 };
  const fit = (list, opt = {}) => {
    const b = new ml.LngLatBounds();
    list.forEach((p) => b.extend([p.lng, p.lat]));
    map.fitBounds(b, { padding, maxZoom: 15, duration: 0, ...opt });
  };
  // Tag geplant: genau der Tag. Sonst dorthin, wo die meisten Ideen liegen; ein Ausreißer am Stadtrand macht nicht alles klein.
  const allOf = () => [...stops, ...ideas, ...(hotel ? [hotel] : [])];
  const start = (opt) => {
    if (stops.length) { fit(hotel ? [...stops, hotel] : stops, opt); return; }
    const everything = allOf();
    const c = map.cameraForBounds(everything.reduce((b, p) => b.extend([p.lng, p.lat]), new ml.LngLatBounds()), { padding, maxZoom: 15 });
    if (c && c.zoom >= NEAR) { fit(everything, opt); return; }
    const h = hotspot(ideas) || hotel;
    map.easeTo({ center: [h.lng, h.lat], zoom: NEAR + 0.6, offset: [0, (padding.top - padding.bottom) / 2], duration: 0, ...opt });
  };
  if (allOf().length) start();
  const markOut = () => { const on = new Set(ideas); for (const { m, p } of ideaPins) m.getElement().classList.toggle('out', !on.has(p)); };
  markOut();
  const tidy = declutter(map, ideaPins, [...stops, ...(hotel ? [hotel] : [])].map((p) => [p.lng, p.lat]));
  // Umschalten zwischen nah dran und allem, nur wenn es einen Unterschied macht
  const all0 = root.querySelector('[data-map-all]');
  const inView = (p) => { const q = map.project([p.lng, p.lat]); return q.x > 0 && q.x < el.clientWidth && q.y > 0 && q.y < el.clientHeight; };
  let wide = false;
  const showAll = () => { if (all0) all0.hidden = !wide && allOf().every(inView); };
  showAll();
  if (all0) {
    all0.addEventListener('click', () => {
      wide = !wide;
      if (wide) fit(allOf(), { duration: 500 }); else start({ duration: 500 });
      all0.textContent = wide ? 'Näher ran' : 'Alle Orte';
    });
  }

  // Bahnnetz ein und aus, die Wahl merkt sich das Handy
  const nb = root.querySelector('[data-map-net]'), here = map;
  ensureRouter()?.then((r) => {
    if (!r || !nb || !el.isConnected || map !== here) return;
    let on = localStorage.getItem('rb.bahnnetz') !== 'aus';
    const draw = () => { nb.classList.toggle('on', on); nb.setAttribute('aria-pressed', on); showNet(here, r.net, on); };
    nb.hidden = false;
    nb.addEventListener('click', () => { on = !on; try { localStorage.setItem('rb.bahnnetz', on ? 'an' : 'aus'); } catch { /* egal */ } draw(); });
    draw();
  });

  planUi.refilter = () => {
    if (!el.isConnected) return false;
    ideas = matches();
    markOut(); tidy();
    root.querySelector('[data-act=openFilter]').outerHTML = filterButton();
    // liegt kein Treffer im Bild, dorthin fahren
    if (ideas.length && !ideas.some(inView)) fit(ideas, { duration: 500 });
    showAll();
    return true;
  };

  // Karte folgt der Karte im Karussell
  const car = root.querySelector('[data-carousel]');
  let active = -1;
  const setActive = (i) => {
    if (i === active) return;
    markers.get(active)?.m.getElement().classList.remove('active');
    active = i;
    const cur = markers.get(i);
    if (cur) {
      cur.m.getElement().classList.add('active');
      // nur verschieben, wenn der Ort nicht ohnehin gut sichtbar ist; Zoom bleibt
      const pt = map.project([cur.p.lng, cur.p.lat]);
      const h = el.clientHeight, w = el.clientWidth, bottom = h - bottomPad - 20;
      if (!(pt.x > 40 && pt.x < w - 40 && pt.y > 170 && pt.y < bottom)) {
        map.easeTo({ center: [cur.p.lng, cur.p.lat], offset: [0, (170 - bottomPad) / 2], duration: 450 });
      }
    }
    car.querySelectorAll('.mini').forEach((c) => c.classList.toggle('on', Number(c.dataset.i) === i));
  };
  let raf;
  car.addEventListener('scroll', () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      const mid = car.scrollLeft + car.clientWidth / 2;
      let best = -1, bestD = Infinity;
      car.querySelectorAll('.mini[data-i]').forEach((c) => {
        const dd = Math.abs(c.offsetLeft + c.offsetWidth / 2 - mid);
        if (dd < bestD) { bestD = dd; best = Number(c.dataset.i); }
      });
      if (best >= 0) setActive(best);
    });
  }, { passive: true });
  function scrollToCard(i) {
    const c = car.querySelector(`.mini[data-i="${i}"]`);
    if (c) car.scrollTo({ left: c.offsetLeft - (car.clientWidth - c.offsetWidth) / 2, behavior: 'smooth' });
    setActive(i);
  }
}

window.addEventListener('rb:goto-day', (e) => { planUi.day = e.detail; window.dispatchEvent(new Event('rb:render')); });

register({
  sugTake: async (el) => {
    const { id, day, slot } = el.dataset, sg = suggestionFor(day, slot), now = Date.now();
    const moves = [id, ...(sg?.p.id === id ? sg.mit.map((x) => x.id) : [])].map((x, i) => ({ id: x, day, slot, ord: now + i }));
    mutate('/plan/apply', { method: 'POST', body: { moves } }, (d) => moves.forEach((m) => localPlace(m.id, { day, slot, time: '', ord: m.ord })(d))).catch((e) => toast(e.message));
  },
  sugNext: (el) => { const k = `${el.dataset.day}:${el.dataset.slot}`; planUi.alt[k] = (planUi.alt[k] || 0) + 1; window.dispatchEvent(new Event('rb:render')); },
  sugSkip: (el) => { planUi.skip.add(`${el.dataset.day}:${el.dataset.slot}`); window.dispatchEvent(new Event('rb:render')); },
  sugTakeAll: async (el) => {
    const d = el.dataset.day;
    const moves = daySlotsOf(d).map((slot) => ({ slot, sg: suggestionFor(d, slot) })).filter((x) => x.sg && !stopsOf(d).some((p) => slotOf(p) === x.slot))
      .flatMap((x) => [x.sg.p, ...x.sg.mit].map((p) => ({ id: p.id, day: d, slot: x.slot }))).map((x, i) => ({ ...x, ord: Date.now() + i }));
    if (!moves.length) return;
    mutate('/plan/apply', { method: 'POST', body: { moves } }, (data) => moves.forEach((m) => localPlace(m.id, { day: m.day, slot: m.slot, time: '', ord: m.ord })(data))).catch((e) => toast(e.message));
    toast(`${moves.length} Orte für ${weekday(d)} eingeplant`);
  },
  planUndo: async () => {
    const moves = planUi.undo; planUi.undo = null;
    try { await mutate('/plan/apply', { method: 'POST', body: { moves } }); toast('Euer alter Plan ist wieder da'); } catch (e) { planUi.undo = moves; toast(e.message); }
  },
  planMode: (el) => { planUi.mode = el.dataset.m; window.dispatchEvent(new Event('rb:render')); },
  pickDay: (el) => { planUi.day = el.dataset.day; if (location.hash !== '#/plan') location.hash = '#/plan'; else window.dispatchEvent(new Event('rb:render')); },
  gotoDay: (el) => { planUi.day = el.dataset.day; location.hash = '#/plan'; },
  dayNotes: (el) => {
    const d = el.dataset.day;
    keepOpen(() => {
      const sheet = openSheet(`<div class="sh-head"><h2>Notizen zu ${esc(fmtLong(d))}</h2><button class="icon" data-close aria-label="Schließen">${ICON.close}</button></div>
        ${thread(`day:${d}`, { placeholder: 'Treffpunkt, Tickets, Ideen …' })}`, { tall: true });
      mountThread(sheet);
    });
  },
});

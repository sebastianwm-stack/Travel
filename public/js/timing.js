// Wann passt ein Ort am besten? Liest Notiz und Kurzinfo ("früh hin", "ab Mittag Schlange", "Haupttag ist Samstag",
// "am besten gegen 20 Uhr") und die Öffnungszeiten von Google. Feste Regeln, keine KI. Läuft im Browser und im Worker.
import { SLOTS, SLOT_HOURS } from './frame.js';

const DOW = ['sonntag', 'montag', 'dienstag', 'mittwoch', 'donnerstag', 'freitag', 'samstag'];
const SHORT = { so: 0, mo: 1, di: 2, mi: 3, do: 4, fr: 5, sa: 6 };
const dowOf = (day) => new Date(`${day}T12:00:00Z`).getUTCDay();

const CALM = /\bkein\w*\s+(\w+\s+)?(schlange|wartezeit|andrang|gedränge)|ruhiger|leerer|weniger (los|voll|überlaufen|andrang)|\bkaum\b|am besten|lohnt|schön/;
const BUSY = /\bvoll\b|voller|überfüllt|überlaufen|gedränge|andrang|schlange|\bwart|\blaut|leer und|geschlossen|ruhetag|\bzu\b(?! (fuß|zweit|einer|einem|fairen|kleinen|guten))|meiden/;
const CLOSED = /geschlossen|ruhetag|\bzu$|macht zu/;
const BOOKING = /ticket|reserv|buch|vorher|voranmeld|einlösung/;
const FOOD = ['Essen', 'Café'];

const slotAt = (h) => SLOTS.find((s) => h < SLOT_HOURS[s][1]) || 'abend';
const hour = (h, m) => Number(h) + Number(m || 0) / 60;

// { slots: { frueh: 1 | -1, … }, shut: Set(Abschnitte), days: { 0–6: 1 | -1 }, only: Set | null, never: Set, dates: Set(Tag im Monat), why: [{ slots, days, text }] }
export function timingOf(p) {
  const t = { slots: {}, shut: new Set(), days: {}, only: null, never: new Set(), dates: new Set(), why: [] };
  const seen = new Set();
  for (const text of [p.blurb, p.note]) {
    // Punkte in "z. B.", "13. Mai" und Webadressen beenden keinen Satz
    for (const sentence of String(text || '').split(/\n+|(?<=[^\s\d][^\s\d.][.!?])\s+/)) {
      if (!sentence.trim() || seen.has(sentence)) continue;
      seen.add(sentence);
      const hit = { slots: new Set(), days: new Set() };
      let bad = false;
      for (const part of sentence.toLowerCase().split(/[,;()]|\baber\b|\bdaher\b/)) {
        const c = part.trim().replace(/[.!?]+$/, '');
        // "kann laut werden, besonders abends": gehört zum Teil davor
        bad = (/^(besonders|vor allem|gerade)\b/.test(c) && bad && !CALM.test(c)) || (BUSY.test(c) && !CALM.test(c));
        if (c) readClause(c, bad, p, t, hit);
      }
      if (hit.slots.size || hit.days.size) t.why.push({ ...hit, text: sentence.trim() });
    }
  }
  t.open = openHours(p.g?.hours);
  return t;
}

function readClause(c, bad, p, t, hit) {
  const sunset = /sonnenuntergang|sunset/.test(c);
  const booking = BOOKING.test(c) && !sunset;
  const slot = (s, v) => { if (v > 0) { t.slots[s] = 1; hit.slots.add(s); } else if (!(t.slots[s] > 0)) t.slots[s] = -1; };
  const day = (d, v) => { if (v > 0) { t.days[d] = 1; hit.days.add(d); } else if (!(t.days[d] > 0)) t.days[d] = -1; };

  // --- Wochentage ---
  const days = new Set();
  DOW.forEach((n, i) => { if (new RegExp(`\\b${n}(s|e|en)?\\b|\\b${n}(morgen|vormittag|mittag|nachmittag|abend)s?\\b`).test(c)) days.add(i); });
  const range = c.match(/\b(mo|di|mi|do|fr|sa|so)\.?\s*(?:-|–|bis)\s*(mo|di|mi|do|fr|sa|so)\b/);
  if (range) for (let i = SHORT[range[1]], n = 0; n < 7; i = (i + 1) % 7, n++) { days.add(i); if (i === SHORT[range[2]]) break; }
  if (/wochenende/.test(c)) [6, 0].forEach((d) => days.add(d));
  if (/unter der woche|werktag|wochentags/.test(c)) [1, 2, 3, 4, 5].forEach((d) => days.add(d));
  if (days.size && !booking) {
    if (CLOSED.test(c) && !/oft|teils|manchmal/.test(c)) days.forEach((d) => t.never.add(d));
    else if (bad) days.forEach((d) => day(d, -1));
    else if (/\bnur\b/.test(c) || (range && /offen|öffn/.test(c))) { t.only = new Set([...(t.only || []), ...days]); days.forEach((d) => day(d, 1)); }
    else if (/haupttag|markt|am besten|besser|ruhiger|leerer|findet|lohnt|schön|geöffnet|offen/.test(c)) days.forEach((d) => day(d, 1));
  }
  // "am 17." ohne Monat: gemeint ist ein Tag der Reise
  const date = !booking && c.match(/\bam (\d{1,2})(?:\.(?!\s*(?:\d|jan|feb|mär|apr|mai|jun|jul|aug|sep|okt|nov|dez))|$)/);
  if (date) t.dates.add(Number(date[1]));

  // --- Uhrzeiten ---
  for (const m of c.matchAll(/\b(vor|bis|ab|nach|gegen|um|zwischen|von)?\s*(\d{1,2})(?:[:.](\d{2}))?\s*(?:(?:-|–|bis|und)\s*(\d{1,2})(?:[:.](\d{2}))?\s*)?uhr/g)) {
    const from = hour(m[2], m[3]), to = m[4] ? hour(m[4], m[5]) : null;
    if (from > 24 || booking) continue;
    const opens = /öffnet|geöffnet|offen|öffnungszeit/.test(c), closes = /schließt|schliesst|letzter einlass|geschlossen/.test(c);
    const inside = (a, b) => SLOTS.filter((s) => Math.min(b, SLOT_HOURS[s][1]) - Math.max(a, SLOT_HOURS[s][0]) >= 0.75);
    let list;
    if (opens || closes) {
      const ok = to != null ? inside(from, to <= from ? to + 24 : to) : closes || m[1] === 'bis' ? inside(0, from) : inside(from, 24);
      SLOTS.filter((s) => !ok.includes(s)).forEach((s) => t.shut.add(s));
      continue;
    }
    if (to != null) list = inside(from, to);
    else if (m[1] === 'vor' || m[1] === 'bis') list = SLOTS.filter((s) => SLOT_HOURS[s][0] < from);
    else if (m[1] === 'ab' || m[1] === 'nach') list = SLOTS.filter((s) => SLOT_HOURS[s][1] > from + 0.5);
    else list = [slotAt(from)];
    list.forEach((s) => slot(s, bad ? -1 : 1));
  }
  if (/\d\s*uhr/.test(c)) return;

  // --- Tageszeiten in Worten ---
  if (booking || days.size && bad) return; // "Samstagmorgens voll" sagt nur etwas über den Samstag
  const v = bad ? -1 : 1;
  if (/\bab (dem )?mittag|\bnachmittags? (ist|wird|sind)/.test(c)) { ['mittag', 'nachmittag'].forEach((s) => slot(s, v)); return; }
  if (/schließt früh|früh geschlossen|macht früh zu/.test(c)) { slot('abend', -1); return; }
  const food = FOOD.includes(p.cat);
  if (/\bfrüh\s?morgens|\bmorgens früh|sonnenaufgang/.test(c)) { slot('frueh', v); slot('vormittag', v); return; }
  if (/\bfrüh(er|zeitig)?\b/.test(c) && !/\bzu früh|\bfrüher (ein|mal|war)/.test(c)) {
    // Beim Essen heißt "früh" vor allem: nicht zur Stoßzeit. Das Café passt zum Frühstück, alles andere gleich danach.
    if (p.cat === 'Café') slot('frueh', 1); else if (!food) { slot('vormittag', 1); slot('nachmittag', -1); slot('mittag', -1); }
  }
  if (/\bam (frühen )?morgen\b|\bmorgens\b|\bvormittag/.test(c)) { slot('vormittag', v); if (food) slot('frueh', v); }
  if (/\bnachmittag/.test(c)) slot('nachmittag', v);
  if (/letzte stunde|kurz vor ladenschluss/.test(c)) slot('nachmittag', v);
  if (/\babends?\b|\bnachts\b|bei nacht\b|bei dunkelheit|im dunkeln|wenn es dunkel|beleuchtet|lichterglanz/.test(c) || sunset) slot('abend', sunset ? 1 : v);
  if (food) {
    if (/\bfrühstück(s|en)?\b|\bfrühstücks|\bbrunch/.test(c) && !bad) { slot('frueh', 1); if (/brunch/.test(c)) slot('vormittag', 1); }
    if (/\bmittagessen|\blunch/.test(c) && !bad) slot('mittag', 1);
    if (/\babendessen|\bdinner/.test(c) && !bad) slot('abend', 1);
  }
}

// Google: ["Montag: 10:00–18:00 Uhr", "Dienstag: Geschlossen", …] → je Wochentag die offenen Abschnitte, null: unbekannt
function openHours(lines) {
  if (!Array.isArray(lines)) return null;
  const out = {};
  for (const l of lines) {
    const i = DOW.indexOf(String(l).split(':')[0].trim().toLowerCase());
    if (i < 0) return null;
    if (/geschlossen/i.test(l)) { out[i] = []; continue; }
    if (/24 stunden/i.test(l)) { out[i] = SLOTS; continue; }
    const spans = [...l.matchAll(/(\d{1,2}):(\d{2})\s*(?:Uhr)?\s*[–-]\s*(\d{1,2}):(\d{2})/g)].map((m) => { const a = hour(m[1], m[2]), b = hour(m[3], m[4]); return [a, b <= a ? b + 24 : b]; });
    if (!spans.length) continue;
    // abends lohnt es sich erst, wenn gut bis 19:30 Uhr offen ist
    out[i] = SLOTS.filter((s) => spans.some(([a, b]) => Math.min(b, SLOT_HOURS[s][1]) - Math.max(a, SLOT_HOURS[s][0]) >= (s === 'abend' ? 1.75 : 0.75)));
  }
  return out;
}

// Unterkünfte liegen oft mit in den Ideen, sind aber kein Programmpunkt
export const isStay = (p) => /\bhotel\b|hostel/i.test(p.title) || /\bhotel\b[^.]*\b(zimmer|lage)|\bzimmer\b[^.]*(bett|sauber|geräumig|klein)|\/ ?nacht\b|pro nacht|aparthotel/i.test(`${p.blurb || ''} ${p.note || ''}`);

const likes = (t) => SLOTS.some((s) => t.slots[s] > 0);
export const wants = (t, slot) => t.slots[slot] > 0;

// Wie gut passt der Tag? null: geht nicht
export function dayScore(t, day) {
  const d = dowOf(day);
  if (t.never.has(d) || (t.only && !t.only.has(d)) || t.open?.[d]?.length === 0) return null;
  if (t.dates.size) return t.dates.has(Number(day.slice(8))) ? 8 : -8;
  if (Object.values(t.days).some((v) => v > 0)) return t.days[d] > 0 ? 4 : -5;
  return t.days[d] < 0 ? -3 : 0;
}
// Wie gut passen Tag und Abschnitt zusammen? null: geht nicht
export function timeScore(t, day, slot) {
  const d = dayScore(t, day);
  const open = t.open?.[dowOf(day)];
  if (d === null || t.shut.has(slot) || (open && !open.includes(slot))) return null;
  const s = t.slots[slot] || 0;
  return d + (s > 0 ? 3 : s < 0 ? -5 : likes(t) ? -4 : 0);
}
// Der Satz, der für diesen Tag und Abschnitt spricht (steht beim Vorschlag dabei)
export function reasonFor(p, day, slot) {
  const t = timingOf(p), d = dowOf(day);
  const w = t.why.find((x) => x.slots.has(slot)) || t.why.find((x) => x.days.has(d));
  if (!w) return '';
  return w.text.length > 110 ? `${w.text.slice(0, 105).replace(/\s+\S*$/, '')} …` : w.text;
}

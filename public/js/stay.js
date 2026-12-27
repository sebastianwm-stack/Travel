// Wie lange bleibt man an einem Ort, und welche Abschnitte des Tages sind damit weg?
// Eine Studiotour weit draußen ist ein halber Tag, kein Stopp zwischen zwei Cafés. Läuft im Browser und im Worker.
import { SLOTS, SLOT_HOURS, toH } from './frame.js';
import { GROUPS, groupOf } from './groups.js';

const rad = (d) => (d * Math.PI) / 180;
export function km(a, b) {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
export const hasPos = (p) => Number.isFinite(p?.lat) && Number.isFinite(p?.lng);
// Wegezeit in Minuten, geschätzt aus der Entfernung
export function roughMin(a, b) {
  if (!hasPos(a) || !hasPos(b)) return 15;
  const k = km(a, b);
  return k < 1 ? k * 12.5 : k < 10 ? 12 + k * 4.8 : 60 + (k - 10) * 0.7;
}

const HOURS = { Essen: 1.25, Café: 0.75, Sehen: 1.25, Shopping: 1.5, Kultur: 2, Natur: 1.5, Nachts: 2, Weihnachten: 1 };
const BIG = /studio ?tour|studios\b|theme ?park|freizeitpark|vergnügungspark|disney|legoland|safari|wasserpark|aquapark|\bzoo\b|tierpark|therme\b/i;
const DAYLONG = /tagesausflug|ganzen tag|ganzer tag|ganztägig|day ?trip/i;
const HALFDAY = /halbe[rn]? tag|halbtägig|halbtags/i;
const WAITING = /schlange|wart|ansteh|anfahrt|fahrt|zug|vorher|vorab|reserv/i;
const num = (x) => Number(String(x).replace(',', '.'));

// Aufenthalt in Stunden: eigene Angabe, sonst aus Notiz und Kurzinfo ("3 bis 4 Stunden"), sonst nach Art
export function stayHours(p) {
  if (p.hours > 0) return p.hours;
  const text = `${p.note || ''}. ${p.blurb || ''}`;
  if (DAYLONG.test(text) || DAYLONG.test(p.title || '')) return 8;
  if (HALFDAY.test(text)) return 4;
  for (const s of text.split(/[.!?;]\s|[,;\n]/)) {
    const m = !WAITING.test(s) && s.match(/(\d+(?:[.,]5)?)\s*(?:(?:-|–|bis)\s*(\d+(?:[.,]5)?)\s*)?(?:stunden|std)\b/i);
    if (m) { const h = m[2] ? (num(m[1]) + num(m[2])) / 2 : num(m[1]); if (h >= 0.5 && h <= 10) return h; }
  }
  return BIG.test(p.title || '') ? 3.5 : HOURS[p.cat] || 1.25;
}

// Zusätzliche Fahrt je Richtung in Stunden. Die normale halbe Stunde durch die Stadt steckt schon in den Abschnitten.
const extra = (p, home) => (hasPos(home) && hasPos(p) ? Math.max(0, roughMin(home, p) - 30) / 60 : 0);
export const isLong = (p, home) => stayHours(p) + 2 * extra(p, home) >= 3;

// Welche anderen Abschnitte ein langer Stopp mitbelegt. Es muss mehr als eine gute Stunde übrig bleiben, damit noch etwas geht.
export function coversOf(p, slot, home) {
  if (!SLOTS.includes(slot) || !isLong(p, home)) return [];
  const from = p.time ? toH(p.time) : SLOT_HOURS[slot][0], way = extra(p, home), begin = from - way, end = from + stayHours(p) + way;
  return SLOTS.filter((s) => {
    const [a, b] = SLOT_HOURS[s], lost = Math.min(b, end) - Math.max(a, begin);
    return s !== slot && lost > 0 && b - a - lost < 1.25;
  });
}

// Was sich ähnelt, soll nicht am selben Tag und möglichst nicht zweimal auf der Reise stehen
const KINDS = {
  aussicht: /aussicht|rundumblick|blick (über|auf)|rooftop|skyline|viewpoint|360/i,
  pizza: /pizza/i, burger: /burger|smash/i, bagel: /bagel/i, fisch: /fish (and|&) chips/i, buns: /\bbao\b|\bbuns?\b|dim sum/i, steak: /steak/i, ramen: /ramen|udon/i,
};
export const KIND = [...new Set([...Object.keys(KINDS), ...Object.keys(GROUPS)])];
export const kindsOf = (p) => { const t = `${p.title} ${p.blurb || ''}`, g = groupOf(p); return KIND.filter((k) => k === g || KINDS[k]?.test(t)); };

// Orte ein paar Schritte neben den Stopps eines Tages, die auch auf eurer Liste stehen. Jeder nur einmal, beim nächsten Stopp.
// worth(p): wie gern ihr hinwollt, 0 oder weniger heißt nicht zeigen
export function nextDoor(stops, ideas, worth, { max = 2, within = 0.45 } = {}) {
  const out = new Map(stops.map((s) => [s.id, []]));
  const near = ideas.filter((p) => hasPos(p) && !p.approx && worth(p) > 0).map((p) => {
    const best = stops.filter(hasPos).map((s) => [km(s, p), s]).sort((a, b) => a[0] - b[0])[0];
    return best && best[0] <= within ? { p, at: best[1].id, min: Math.max(1, Math.round(best[0] * 13)) } : null;
  }).filter(Boolean).sort((a, b) => worth(b.p) - worth(a.p) || a.min - b.min);
  for (const n of near) if (out.get(n.at).length < max) out.get(n.at).push(n);
  return out;
}

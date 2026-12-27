// Ein Filter für Liste und Karte: ein Knopf öffnet alle Möglichkeiten. Die Auswahl gilt in beiden Ansichten.
// Innerhalb einer Gruppe reicht ein Treffer, zwischen den Gruppen müssen alle passen.
import { esc, ICON, openSheet, closeSheet } from './ui.js';
import { S, me, trip, steps, votesOf, myVote, standFor, heartsOf, isLater } from './state.js';
import { CATS, CAT_NAMES } from './themes.js';
import { VERDICT } from './components.js';
import { STAND, VOTES } from './votes.js';

const fresh = () => ({ trip: trip().id, art: new Set(), wahl: new Set(), tipp: new Set(), free: false });
let f = null;
const cur = () => (f?.trip === trip().id ? f : (f = fresh()));

const WAHL = {
  ja: [STAND.ja, (p) => decided(p, 'ja')],
  zeit: [STAND.zeit, (p) => decided(p, 'zeit')],
  reden: [STAND.reden, (p) => decided(p, 'reden')],
  getrennt: [STAND.getrennt, (p) => decided(p, 'getrennt')],
  lassen: [STAND.lassen, (p) => decided(p, 'lassen')],
  ich: ['Du fehlst noch', (p) => !myVote(p.id)],
  spaeter: ['Für später gemerkt', (p) => isLater(p.id)],
  warten: ['', (p) => myVote(p.id) && standFor(p) === 'offen'],
  must: [`Dein ${VOTES[2]}`, (p) => myVote(p.id) === 2],
};
// Ergebnisse erst zeigen, wenn man selbst abgestimmt hat
const decided = (p, s) => myVote(p.id) && standFor(p) === s;
const HERZ = {
  meine: ['Will ich', (p) => heartsOf(p.id).some((m) => m.id === me().id)],
  alle: ['Wollen alle', (p) => heartsOf(p.id).length === S.data.members.length],
  spaeter: ['Für später gemerkt', (p) => isLater(p.id)],
  keiner: ['Noch ohne Herz', (p) => !heartsOf(p.id).length],
};
const wahl = () => (steps() ? WAHL : HERZ);
const waitLabel = () => { const o = S.data.members.filter((m) => m.id !== me().id); return o.length === 1 ? `Wartet auf ${o[0].name}` : 'Wartet auf andere'; };

const tests = {
  art: (p, k) => p.cat === k,
  wahl: (p, k) => !!wahl()[k]?.[1](p),
  tipp: (p, k) => (k === 'ohne' ? !p.blurb : !!p.blurb && (VERDICT[p.blurbV] ? p.blurbV : 'ok') === k),
};
const passes = (p, skip = '') => Object.keys(tests).every((g) => g === skip || !cur()[g].size || [...cur()[g]].some((k) => tests[g](p, k)));

export const filterCount = () => cur().art.size + cur().wahl.size + cur().tipp.size + (cur().free ? 1 : 0);
export const applyFilter = (list) => (filterCount() ? list.filter((p) => passes(p)) : list);
// Geplantes bleibt sichtbar und ist markiert (ausdrücklicher Wunsch), auf Wunsch zeigt der Schalter nur Orte ohne Tag
export const listBase = () => (cur().free ? S.data.places.filter((p) => !p.day) : S.data.places);
export const clearFilter = () => { f = fresh(); };

const label = (g, k) => (g === 'art' ? k : g === 'tipp' ? (k === 'ohne' ? 'Ohne Kurzinfo' : VERDICT[k]) : k === 'warten' ? waitLabel() : wahl()[k]?.[0] || '');
export const filterText = () => [...['art', 'wahl', 'tipp'].flatMap((g) => [...cur()[g]].map((k) => label(g, k))), ...(cur().free ? ['noch ohne Tag'] : [])].join(', ');

export function filterButton() {
  const n = filterCount();
  return `<button class="filter-b ${n ? 'on' : ''}" type="button" data-act="openFilter" aria-label="${n ? `Filter, ${n} aktiv` : 'Filter'}">${ICON.filter}<span>Filter</span>${n ? `<i>${n}</i>` : ''}</button>`;
}

export function openFilter() {
  const group = (g, title, keys) => {
    const base = listBase(), pool = base.filter((p) => passes(p, g));
    const chips = keys.map((k) => [k, pool.filter((p) => tests[g](p, k)).length]).filter(([k, n]) => cur()[g].has(k) || n || base.some((p) => tests[g](p, k)));
    if (!chips.length) return '';
    return `<h4>${title}</h4><div class="chips wrap">${chips.map(([k, n]) => `<button class="chip ${g === 'art' ? 'cat' : ''} ${cur()[g].has(k) ? 'on' : ''}" ${g === 'art' ? `style="--c:${CATS[k].bg}"` : ''} data-g="${g}" data-k="${k}" aria-pressed="${cur()[g].has(k)}">${esc(label(g, k))}<small>${n}</small></button>`).join('')}</div>`;
  };
  const sheet = openSheet('<div data-f></div>', { tall: true, onClose: () => window.dispatchEvent(new Event('rb:filter')) });
  const box = sheet.querySelector('[data-f]');
  const draw = () => {
    const n = applyFilter(listBase()).length;
    box.innerHTML = `<div class="sh-head"><h2>Filter</h2><button class="icon" data-x aria-label="Schließen">${ICON.close}</button></div>
      ${group('art', 'Was', CAT_NAMES)}
      ${group('wahl', 'Abstimmung', Object.keys(wahl()))}
      ${group('tipp', 'Empfehlung der KI', ['top', 'ok', 'meh', 'ohne'])}
      <label class="switch"><input type="checkbox" data-p ${cur().free ? 'checked' : ''}> Nur Orte, die noch keinen Tag haben</label>
      <div class="filter-foot"><button class="btn" data-clear ${filterCount() ? '' : 'disabled'}>Zurücksetzen</button><button class="btn primary" data-x>${n === 1 ? '1 Ort' : `${n || 'Keine'} Orte`} zeigen</button></div>`;
    box.querySelectorAll('[data-x]').forEach((b) => b.addEventListener('click', closeSheet));
    box.querySelectorAll('[data-g]').forEach((b) => b.addEventListener('click', () => { const s = cur()[b.dataset.g]; if (!s.delete(b.dataset.k)) s.add(b.dataset.k); draw(); }));
    box.querySelector('[data-p]')?.addEventListener('change', (e) => { cur().free = e.target.checked; draw(); });
    box.querySelector('[data-clear]').addEventListener('click', () => { clearFilter(); draw(); });
  };
  draw();
}

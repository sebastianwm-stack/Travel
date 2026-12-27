// Ähnliche Orte im Duell: Karten unter "Wir", das Duell selbst und die Grenze je Gruppe.
import { esc, ICON, toast, openSheet, closeSheet } from './ui.js';
import { S, me, member, mutate, place, groupsNow, groupsWaiting } from './state.js';
import { register, photo, areaOf, mapsUrl } from './components.js';
import { ANY, GROUPS, duelOf } from './groups.js';

export const openDuels = () => groupsNow().filter((g) => g.needed && g.open.includes(me().id));
const names = (l) => l.map((m) => esc(member(m)?.name || '')).join(' und ');
const titles = (l) => l.map((p) => esc(p.title)).join(', ');

// Neu eingetragen oder noch nicht von allen abgestimmt: gehört dazu, kommt aber erst danach ins Duell
function waiting(l = []) {
  const line = (list, before, after) => (list.length ? `<p class="hint grp-w">${before} ${list.slice(0, 3).map((x) => `<button class="link" data-act="openPlace" data-id="${x.p.id}">${esc(x.p.title)}</button>`).join(', ')}${list.length > 3 ? ` und ${list.length - 3} mehr` : ''}. ${after}</p>` : '');
  const mine = l.filter((x) => x.mine), who = [...new Set(mine.flatMap((x) => x.open))];
  return line(l.filter((x) => !x.mine), 'Deine Stimme fehlt noch bei', 'Wollen es alle, kommt es ins Duell.') + line(mine, `Wartet auf die Stimme von ${names(who)}:`, 'Danach kommt es ins Duell.');
}

function card(g, wait) {
  const mine = g.open.includes(me().id), others = g.open.filter((m) => m !== me().id), planned = g.drop.filter((p) => p.day);
  const state = !g.needed ? '<p class="hint">Kein Duell nötig, alle dürfen in den Plan.</p>'
    : g.decided ? `<p class="hint"><b>In den Plan: ${titles(g.keep)}.</b>${g.tie ? ' Es war Gleichstand, vorn liegt, was mehr Stimmen oder die bessere Bewertung hat.' : ''}${planned.length ? ` Noch im Plan, obwohl ausgeschieden: ${titles(planned)}.` : ''}</p>`
      : mine ? '' : `<p class="hint">Du bist durch. ${names(others)} ${others.length === 1 ? 'fehlt' : 'fehlen'} noch.</p>`;
  return `<article class="grp"><div class="grp-h"><h3>${esc(g.label)}</h3><span class="cnt">${g.list.length}</span></div>
    <div class="grp-ps">${g.list.map((p) => `<button data-act="openPlace" data-id="${p.id}" class="${g.decided ? (g.keep.includes(p) ? 'win' : 'lost') : ''}">${photo(p)}<b>${g.keep.includes(p) ? ICON.check : ''}${esc(p.title)}</b></button>`).join('')}</div>
    ${state}${waiting(wait)}
    <div class="grp-f"><div class="seg" role="group" aria-label="Wie viele davon in den Plan dürfen"><span>Höchstens</span>${[1, 2, 3, ANY].map((n) => `<button class="${g.max === n ? 'on' : ''}" aria-pressed="${g.max === n}" data-act="groupMax" data-kind="${g.kind}" data-n="${n}">${n === ANY ? 'Egal' : n}</button>`).join('')}</div>
      ${g.needed ? `<button class="btn sm ${mine ? 'primary' : ''}" data-act="duel" data-kind="${g.kind}">${mine ? 'Duell starten' : 'Nochmal'}</button>` : ''}</div></article>`;
}

export function groupsHTML() {
  const list = groupsNow(), wait = groupsWaiting();
  if (!list.length) return '';
  const rank = (g) => (g.needed && g.open.includes(me().id) ? 0 : g.needed ? 1 : 2);
  return `<section class="block"><div class="block-h"><h2>Ähnliche Orte</h2><span class="cnt">${list.length}</span></div>
    <p class="hint">Davon braucht ihr nicht alle. Im Duell wählt jeder für sich, die Favoriten kommen in den Plan.</p>
    ${[...list].sort((a, b) => rank(a) - rank(b)).map((g) => card(g, wait.get(g.kind))).join('')}</section>`;
}

export function duelTeaser() {
  const l = openDuels();
  if (!l.length) return '';
  return `<button class="teaser" data-act="showDuels"><span class="teaser-stack" aria-hidden="true"><i></i><i></i></span>
    <span class="teaser-t"><b>${l.length === 1 ? 'Ein Duell wartet' : `${l.length} Duelle warten`} auf dich</b><small>${l.slice(0, 3).map((g) => esc(g.label)).join(', ')}${l.length > 3 ? ' und mehr' : ''}</small></span><span class="teaser-go">Los</span></button>`;
}

const saveLocal = (kind, ranks) => (d) => { d.duels = [...(d.duels || []).filter(([k, m]) => !(k === kind && m === d.me.id)), [kind, d.me.id, ranks]]; };

export function openDuel(kind) {
  const g = groupsNow().find((x) => x.kind === kind);
  if (!g?.needed) return;
  const ids = g.list.map((p) => p.id), before = g.ranks.get(me().id) || [];
  // kam nur ein Ort dazu, muss man nicht alles nochmal vergleichen
  const again = !g.open.includes(me().id), known = again ? [] : before;
  const duel = duelOf(known, ids.filter((id) => !known.includes(id)));
  const total = duel.left();
  const sheet = openSheet('<div data-d></div>', { tall: true }), box = sheet.querySelector('[data-d]');
  const head = `<div class="sh-head"><h2>${esc(g.label)}</h2><button class="icon" data-x aria-label="Schließen">${ICON.close}</button></div>`;
  const wire = () => box.querySelectorAll('[data-x]').forEach((b) => b.addEventListener('click', closeSheet));
  function ask() {
    const pair = duel.pair();
    if (!pair) { finish(); return; }
    const [fresh, old] = pair, show = (Math.random() < 0.5 ? [fresh, old] : [old, fresh]).map(place);
    if (show.some((p) => !p)) { closeSheet(); toast('Ein Ort wurde gerade entfernt. Bitte nochmal starten.'); return; }
    box.innerHTML = `${head}<div class="duel-bar" aria-hidden="true"><i style="width:${Math.round(100 * (1 - duel.left() / total))}%"></i></div>
      <p class="hint">Wohin lieber?</p>
      <div class="duel">${show.map((p) => `<div class="duel-i"><button class="duel-c" data-win="${p.id}">${photo(p)}<b>${esc(p.title)}</b><small>${p.g?.rating ? `★ ${String(p.g.rating).replace('.', ',')} ` : ''}${esc(areaOf(p) || '')}</small>${p.blurb ? `<span>${esc(p.blurb)}</span>` : ''}</button>
        <a class="btn sm" href="${esc(mapsUrl(p))}" target="_blank" rel="noopener" aria-label="${esc(p.title)} in Google Maps ansehen">${ICON.map}Maps</a></div>`).join('')}</div>
      <button class="btn wide" data-same>Beide gleich gut</button>`;
    wire();
    const choose = (id) => { duel.pick(id); ask(); };
    box.querySelectorAll('[data-win]').forEach((b) => b.addEventListener('click', () => choose(b.dataset.win)));
    box.querySelector('[data-same]').addEventListener('click', () => choose(old));
  }
  function finish() {
    const ranks = duel.result();
    mutate(`/duels/${kind}`, { method: 'PUT', body: { ranks }, inOrder: true }, saveLocal(kind, ranks)).catch((e) => toast(e.message, 5000));
    const now = groupsNow().find((x) => x.kind === kind), next = openDuels()[0], wait = (now?.open || []).filter((m) => m !== me().id);
    box.innerHTML = `${head}<div class="duel-end"><p><b>Dein Favorit: ${esc(place(ranks[0])?.title || '')}</b></p>
      <p class="hint">${now?.decided ? `In den Plan: ${titles(now.keep)}.${now.tie ? ' Es war Gleichstand, vorn liegt, was mehr Stimmen oder die bessere Bewertung hat.' : ''}` : wait.length ? `Sobald ${names(wait)} auch gewählt ${wait.length === 1 ? 'hat' : 'haben'}, steht fest, was in den Plan kommt.` : ''}</p>
      <ol>${ranks.map((id) => `<li>${esc(place(id)?.title || '')}</li>`).join('')}</ol></div>
      ${next ? `<button class="btn primary big" data-next>Weiter mit ${esc(next.label)}</button>` : ''}<button class="btn wide" data-x>Fertig</button>`;
    wire();
    box.querySelector('[data-next]')?.addEventListener('click', () => { closeSheet(); openDuel(next.kind); });
  }
  ask();
}

register({
  duel: (el) => openDuel(el.dataset.kind),
  groupMax: (el) => {
    const kind = el.dataset.kind, n = Number(el.dataset.n);
    if (!GROUPS[kind]) return;
    mutate(`/limits/${kind}`, { method: 'PUT', body: { n }, inOrder: true }, (d) => { d.trip.limits = { ...d.trip.limits, [kind]: n }; }).catch((e) => toast(e.message));
  },
});

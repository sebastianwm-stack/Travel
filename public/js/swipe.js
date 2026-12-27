// Ideen bewerten, Karte für Karte: drei Stufen (vote.js) oder Herzen, dann gibt es ein Match, wenn alle wollen.
import { esc, ICON, avatar, toast } from './ui.js';
import { S, me, member, pool, heartsOf, iHeart, mutate, localHeart, commentsOf, steps, votesOf, myVote, place, localVote } from './state.js';
import { castVote, mustList } from './vote.js';
import { MUST_MAX } from './votes.js';
import { CATS } from './themes.js';
import { register, areaOf, photo, mapsUrl, blurbHTML, voteButtons } from './components.js';

const nopeKey = () => `rb.nope.${S.data.me.id}`;
function nopes() { try { return new Set(JSON.parse(localStorage.getItem(nopeKey()) || '[]')); } catch { return new Set(); } }
function saveNopes(set) { try { localStorage.setItem(nopeKey(), JSON.stringify([...set])); } catch { /* egal */ } }

// Noch nicht bewertete Ideen: ohne Tag, ohne mein Herz, nicht weggewischt
// Auf der Karte ohne Links (z. B. "Weitere Filiale: https://…"), die stehen vollständig im Ort-Fenster
// Neben der Kurzinfo nur Notizen von Leuten aus der Gruppe ("Anni: …"), keine Stichworte wie "Thai"
const showNote = (p) => { const n = cardNote(p.note); return Boolean(n) && (!p.blurb || S.data.members.some((m) => n.startsWith(`${m.name}: `))); };
const cardNote = (n) => String(n || '').split('\n').filter((l) => !/^Weitere Filiale/.test(l)).join(' ').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();

// Bei drei Stufen: alles ohne meine Stimme. Zuerst, wo die anderen schon abgestimmt haben (ohne zu verraten, wie),
// dann nach Einschätzung der Kurzinfo.
const RANK = { top: 0, ok: 1, meh: 3 };
export function deck() {
  if (steps()) {
    const voted = (p) => (votesOf(p.id).size ? 0 : 1);
    return pool().filter((p) => !myVote(p.id)).sort((a, b) => voted(a) - voted(b) || (RANK[a.blurbV] ?? 2) - (RANK[b.blurbV] ?? 2) || a.title.localeCompare(b.title, 'de'));
  }
  const no = nopes();
  return pool().filter((p) => !iHeart(p.id) && !no.has(p.id))
    .sort((a, b) => heartsOf(b.id).length - heartsOf(a.id).length || a.title.localeCompare(b.title, 'de'));
}

let history = [];

function cardHTML(p, depth) {
  const c = CATS[p.cat] || CATS.Sehen;
  const hs = heartsOf(p.id);
  const by = member(p.createdBy);
  const talk = commentsOf(`place:${p.id}`).filter((c) => !c.ai); // Kommentare von KI-Assistenten nur im Ort-Fenster
  return `<article class="swcard" data-id="${p.id}" style="--bg:${c.bg};--fg:${c.fg};--d:${depth}" ${depth ? 'aria-hidden="true"' : ''}>
    <div class="sw-top with-ph">
      ${photo(p, 'sw-ph')}
      <span class="st big" style="background:var(--fg);color:var(--bg)">${esc(p.cat)}</span>
    </div>
    <div class="sw-title"><h2>${esc(p.title)}</h2>${areaOf(p) ? `<p>${esc(areaOf(p))}</p>` : ''}
      <div class="sw-g">${p.g?.rating ? `<span>★ ${String(p.g.rating).replace('.', ',')}</span>` : ''}<a class="gm" href="${mapsUrl(p)}" target="_blank" rel="noopener" data-stop>In Google Maps ansehen →</a></div></div>
    <div class="sw-body">
      ${blurbHTML(p)}
      ${showNote(p) ? `<p class="note"><span class="cl2">${esc(cardNote(p.note))}</span></p>` : ''}
      ${talk.slice(-2).map((c) => `<p class="sw-cmt"><span class="cl2"><b>${esc(member(c.by)?.name || 'Ehemalig')}:</b> ${esc(c.body || 'hat ein Foto geteilt')}</span></p>`).join('')}
      ${!p.note && !p.blurb && !talk.length ? '<p class="hint">Noch keine Notiz. Unter Details kannst du eine schreiben.</p>' : ''}
      ${hs.length ? `<p class="who">${hs.map((m) => avatar(m)).join('')} ${hs.map((m) => esc(m.name)).join(', ')} ${hs.length === 1 ? 'will' : 'wollen'} hin</p>`
        : by && p.source !== 'import' ? `<p class="who">${avatar(by)} von ${esc(by.name)}</p>` : ''}
    </div>
  </article>`;
}

export function swipeHTML() {
  const list = deck();
  const total = pool().length;
  if (!list.length) {
    return `<div class="sw-done"><b>Alles bewertet</b><p>Du bist durch alle ${total} Ideen durch. Neue Ideen tauchen hier automatisch auf.</p>
      <div class="row-btns center"><button class="btn" data-act="ideasMode" data-m="${steps() ? 'wir' : 'alle'}">${steps() ? 'Was machen wir?' : 'Alle Ideen ansehen'}</button>${!steps() && nopes().size ? '<button class="btn ghost" data-act="resetNopes">Aussortierte nochmal zeigen</button>' : ''}</div></div>`;
  }
  const id = list[0].id;
  return `<div class="sw-wrap">
    <div class="sw-bar"><button class="link" data-act="swipeUndo" ${history.length ? '' : 'disabled'}>${ICON.back}Zurück</button><span class="sw-count">Noch ${list.length} von ${total}</span><button class="link" data-act="openPlace" data-id="${id}">Details</button></div>
    <div class="sw-stack" data-stack>${list.slice(0, 3).map((p, i) => cardHTML(p, i)).reverse().join('')}</div>
    ${steps() ? voteButtons(id, 0, 'swipeVote') : `<div class="votes two"><button class="vote no" data-act="swipeVote" data-v="-1">${ICON.close}<span>Eher nicht</span></button><button class="vote nice" data-act="swipeVote" data-v="1">${ICON.heartFill}<span>Will ich</span></button></div>`}
  </div>`;
}

async function decide(id, v) {
  if (steps()) {
    if (!(await castVote(id, v))) { window.dispatchEvent(new Event('rb:render')); return; }
    history.push(id);
    window.dispatchEvent(new Event('rb:render'));
  } else if (v > 0) {
    const p = mutate(`/places/${id}/heart`, { method: 'POST' }, localHeart(id));
    history.push(id);
    const n = heartsOf(id).length;
    if (n === S.data.members.length && n > 1) match(id);
    try { await p; } catch (e) { toast(e.message); }
  } else {
    const no = nopes(); no.add(id); saveNopes(no);
    history.push(id);
    window.dispatchEvent(new Event('rb:render'));
  }
}

function match(id) {
  const p = S.data.places.find((x) => x.id === id);
  const el = document.getElementById('match');
  el.innerHTML = `<div class="match-in"><span class="match-st">Match!</span><b>${esc(p.title)}</b><p>Alle ${S.data.members.length} wollen hin.</p>
    <p class="avs big">${S.data.members.map((m) => avatar(m)).join('')}</p></div>`;
  el.hidden = false;
  setTimeout(() => { el.hidden = true; }, 2200);
  el.onclick = () => { el.hidden = true; };
}

// Abgestimmt wird nur über die Knöpfe: Beim Wischen gingen zu oft Karten auf oder die Seite scrollte.
let flying = false;
function vote(v) {
  const card = document.querySelector('[data-stack] .swcard:last-child');
  if (!card || flying) return;
  flying = true;
  // "Unbedingt" ist voll: Karte liegen lassen und erst tauschen
  if (steps() && v === 2 && mustList().length >= MUST_MAX) { decide(card.dataset.id, v).finally(() => { flying = false; }); return; }
  card.style.transition = 'transform .28s ease-in, opacity .28s ease-in';
  card.style.transform = v === 2 ? 'translateY(-420px) scale(.9)' : `translate(${v > 0 ? 480 : -480}px, -30px) rotate(${v > 0 ? 18 : -18}deg)`;
  card.style.opacity = '0';
  setTimeout(() => { flying = false; decide(card.dataset.id, v); }, 220);
}

// Früher hat sich nur dieses Gerät gemerkt, was "eher nicht" war. Einmal als "Ohne mich" übernehmen.
let moving = false;
export async function moveNopes() {
  if (moving || !steps() || !nopes().size) return;
  moving = true;
  try {
    for (const id of nopes()) {
      if (place(id) && !myVote(id)) await mutate(`/places/${id}/vote`, { method: 'POST', body: { vote: -1 } }, localVote(id, -1));
      const no = nopes(); no.delete(id); saveNopes(no);
    }
  } catch { /* beim nächsten Öffnen weiter */ }
  moving = false;
}

register({
  swipeVote: (el) => vote(Number(el.dataset.v)),
  swipeUndo: async () => {
    const id = history.pop();
    if (!id) return;
    if (steps()) castVote(id, 0);
    else if (nopes().has(id)) { const no = nopes(); no.delete(id); saveNopes(no); window.dispatchEvent(new Event('rb:render')); }
    else mutate(`/places/${id}/heart`, { method: 'POST' }, localHeart(id)).catch((e) => toast(e.message));
  },
  resetNopes: () => { saveNopes(new Set()); window.dispatchEvent(new Event('rb:render')); },
});

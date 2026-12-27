// Abstimmen in drei Stufen: Stimme abgeben, "Unbedingt" tauschen, gemeinsame Liste "Wir".
import { esc, ICON, toast, openSheet, closeSheet, fmtChip } from './ui.js';
import { S, me, member, mustList, steps, mutate, votesOf, myVote, standFor, scoreOf, localVote, localPlace, place } from './state.js';
import { register, photo, areaOf } from './components.js';
import { VOTES, STAND, MUST_MAX } from './votes.js';
import { groupsHTML } from './duel.js';

const send = (id, vote) => mutate(`/places/${id}/vote`, { method: 'POST', body: { vote }, inOrder: true }, localVote(id, vote));

let voting = false;
// Gibt true zurück, wenn die Stimme zählt. Sind alle "Unbedingt" vergeben, lässt sich eins tauschen.
export async function castVote(id, vote) {
  const have = mustList().filter((p) => p.id !== id);
  if (vote === 2 && have.length >= MUST_MAX) return swap(id, have);
  voting = true;
  send(id, vote).catch((e) => toast(e.message, 5000));
  voting = false;
  checkAgreed(true);
  return true;
}

function swap(id, have) {
  return new Promise((done) => {
    let ok = false;
    const sheet = openSheet(`<div class="sh-head"><h2>Schon ${MUST_MAX} Mal Unbedingt</h2><button class="icon" data-close aria-label="Schließen">${ICON.close}</button></div>
      <p class="hint">Mehr gibt es nicht, damit klar bleibt, was dir am wichtigsten ist. Was wird dafür zu "${VOTES[1]}"?</p>
      <div class="picklist">${have.map((p) => `<button class="sug" data-out="${p.id}"><b>${esc(p.title)}</b><span class="link">tauschen</span></button>`).join('')}</div>`, { tall: true, onClose: () => { if (!ok) done(false); } });
    sheet.querySelectorAll('[data-out]').forEach((b) => b.addEventListener('click', async () => {
      ok = true; closeSheet();
      // nacheinander, sonst ist für den Server noch keins frei
      try { await send(b.dataset.out, 1); done(await castVote(id, 2)); } catch (e) { toast(e.message, 5000); done(false); }
    }));
  });
}

// ---------- Einig ----------
// Jeder soll es mitbekommen, auch wer zuerst abgestimmt hat. Das Handy merkt sich, was es schon gezeigt hat.
const seenKey = () => `rb.einig.${me().id}`;
function readSeen() { try { return JSON.parse(localStorage.getItem(seenKey()) || '{}') || {}; } catch { return {}; } }

export function checkAgreed(mine = false) {
  if (voting || !steps() || S.data.members.length < 2) return;
  const old = readSeen(), now = {};
  for (const p of S.data.places) { const s = myVote(p.id) ? standFor(p) : ''; if (s === 'ja' || s === 'zeit') now[p.id] = s; }
  // neu einig, oder aus "Wenn Zeit bleibt" wurde "Machen wir"
  const fresh = Object.keys(now).filter((id) => !old[id] || (now[id] === 'ja' && old[id] === 'zeit'));
  try { localStorage.setItem(seenKey(), JSON.stringify(now)); } catch { return; } // sonst käme es jedes Mal wieder
  if (fresh.length) celebrate(fresh.map(place), now, mine);
}

let matchTimer;
function celebrate(list, stand, mine) {
  const el = document.getElementById('match'), one = list.length === 1 ? list[0] : null, ja = one && stand[one.id] === 'ja';
  const both = S.data.members.length === 2;
  clearTimeout(matchTimer);
  if (one) {
    el.innerHTML = `<div class="match-in ${ja ? '' : 'soft'}"><span class="match-st">${ja ? 'Machen wir!' : 'Passt!'}</span><b>${esc(one.title)}</b><p>${both ? 'Ihr wollt beide hin' : 'Ihr wollt alle hin'}${ja ? '.' : ', wenn Zeit bleibt.'}</p></div>`;
    matchTimer = setTimeout(() => { el.hidden = true; }, !mine ? 3200 : ja ? 1900 : 1400); // kommt es von den anderen, schaut man vielleicht gerade nicht hin
  } else {
    const top = [...list].sort((a, b) => scoreOf(b) - scoreOf(a)), rest = top.length - 4;
    el.innerHTML = `<div class="match-in"><span class="match-st">${list.length} Treffer!</span><p>Da seid ihr euch einig:</p>
      <ul>${top.slice(0, 4).map((p) => `<li><b>${esc(p.title)}</b></li>`).join('')}</ul>${rest > 0 ? `<p>und ${rest} ${rest === 1 ? 'weiterer' : 'weitere'}</p>` : ''}
      <button class="btn" data-act="showWir">Ansehen</button></div>`;
  }
  el.classList.toggle('pass', !!one && !ja); // hält beim Weitertippen nicht auf
  el.hidden = false;
  el.onclick = () => { clearTimeout(matchTimer); el.hidden = true; };
}

// Kleines Schild an Vorschlägen: was ihr zu dem Ort beschlossen habt
export const standTag = (p) => { const s = steps() && myVote(p.id) ? standFor(p) : ''; return ['ja', 'zeit'].includes(s) ? `<em class="tag-${s}">${STAND[s]}</em>` : ''; };
const others = () => S.data.members.filter((m) => m.id !== me().id);
const names = (l) => l.map((m) => esc(m.name)).join(' und ');
function voteLine(p) {
  const v = votesOf(p.id);
  return [...v].map(([m, x]) => `<span class="vl ${x === 2 ? 'must' : x === 1 ? 'nice' : 'no'}">${m === me().id ? 'Du' : esc(member(m)?.name || '')}: ${VOTES[x]}</span>`).join('');
}
const decideButtons = (attr) => [['ja', 'Zusammen hin'], ['getrennt', 'Getrennt'], ['lassen', 'Streichen']].map(([k, l]) => `<button class="btn sm" ${attr(k)}>${l}</button>`).join('');

// Im Ort-Fenster: wie es steht. Was die anderen sagen, erst nach der eigenen Stimme.
export function standBox(p) {
  if (!myVote(p.id)) return '<p class="hint">Was die anderen sagen, siehst du nach deiner Stimme.</p>';
  const s = standFor(p), open = others().filter((m) => !votesOf(p.id).has(m.id));
  return `<div class="stand s-${s}"><b>${s === 'offen' ? `${names(open)} ${open.length === 1 ? 'fehlt' : 'fehlen'} noch` : STAND[s]}</b><p class="vls">${voteLine(p)}</p>
    ${s === 'reden' ? `<div class="row-btns">${decideButtons((k) => `data-decide="${k}"`)}</div>` : p.decision ? '<button class="link" data-decide="">Doch nochmal reden</button>' : ''}</div>`;
}

function row(p) {
  const s = standFor(p);
  return `<article class="wir-row"><div class="row-card" data-act="openPlace" data-id="${p.id}" tabindex="0"><div class="rc-ph">${photo(p)}</div>
      <div class="rc-main"><b>${esc(p.title)}</b><span class="ar">${esc([p.day ? fmtChip(p.day) : '', areaOf(p)].filter(Boolean).join(' · '))}</span><span class="vls">${voteLine(p)}</span></div></div>
    ${s === 'reden' ? `<div class="row-btns">${decideButtons((k) => `data-act="decide" data-id="${p.id}" data-d="${k}"`)}</div>` : ''}</article>`;
}

export function wirHTML(left, later) {
  const mine = S.data.places.filter((p) => myVote(p.id));
  const by = {};
  for (const p of mine) (by[standFor(p)] ||= []).push(p);
  for (const l of Object.values(by)) l.sort((a, b) => scoreOf(b) - scoreOf(a) || a.title.localeCompare(b.title, 'de'));
  const n = mine.length - (by.offen?.length || 0);
  const wait = others().map((m) => [m, mine.filter((p) => !votesOf(p.id).has(m.id)).length]).filter(([, x]) => x);
  const sec = (k, hint) => (by[k] ? `<section class="block wir s-${k}"><div class="block-h"><h2>${STAND[k]}</h2><span class="cnt">${by[k].length}</span></div><p class="hint">${hint}</p>${by[k].map(row).join('')}</section>` : '');
  return `<div class="wir-top"><p><b>${n ? `${n} ${n === 1 ? 'Ort ist' : 'Orte sind'} entschieden.` : 'Noch ist nichts entschieden.'}</b>
      ${left ? ` Du hast noch ${left} vor dir.` : later ? '' : ' Du bist durch.'}${later ? ` ${later} hast du dir für später gemerkt.` : ''}${wait.map(([m, x]) => ` ${esc(m.name)} fehlt noch bei ${x}, die du schon hast.`).join('')}</p>
      <p class="must-n">${ICON.star}<span>${mustList().length} von ${MUST_MAX} Unbedingt vergeben</span></p>
      ${left || later ? '<button class="btn primary wide" data-act="ideasMode" data-m="swipen">Weiter abstimmen</button>' : ''}</div>
    ${sec('reden', 'Einer will unbedingt, einer nicht. Wie macht ihr es?')}
    ${groupsHTML()}
    ${sec('ja', 'Wird beim Planen zuerst verteilt.')}
    ${sec('zeit', 'Füllt die Lücken im Plan.')}
    ${sec('getrennt', 'Jeder macht hier sein eigenes Ding.')}
    ${by.lassen ? `<details class="edit wir"><summary>${STAND.lassen} (${by.lassen.length})</summary>${by.lassen.map(row).join('')}</details>` : ''}`;
}

register({
  decide: (el) => { const d = el.dataset.d; mutate(`/places/${el.dataset.id}`, { method: 'PATCH', body: { decision: d } }, localPlace(el.dataset.id, { decision: d })).catch((e) => toast(e.message)); },
});

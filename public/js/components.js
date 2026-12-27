// Wiederverwendbare Bausteine: Kopf mit Skyline, Ortskarten, Tageschips, Sticker.
import { esc, ICON, avatar, fmtChip } from './ui.js';
import { CATS } from './themes.js';
import { S, heartsOf, iHeart, commentsOf, trip, member, whenLabel, steps, myVote, isLater, mustList } from './state.js';
import { VOTES, MUST_MAX, LATER, LATER_LABEL } from './votes.js';
import { themeFor, skylineSVG } from './themes.js';
import { fileUrl } from './api.js';
import { illusFor } from './illus.js';

export const actions = {};
export const register = (obj) => Object.assign(actions, obj);

export function sticker(cat, extra = '') {
  const c = CATS[cat] || CATS.Sehen;
  return `<span class="st ${extra}" style="background:${c.bg};color:${c.fg}">${esc(cat)}</span>`;
}

export function avatars(list, cls = '') {
  return list.length ? `<span class="avs ${cls}">${list.map((m) => avatar(m)).join('')}</span>` : '';
}

export function hero({ pill, title, sub, badge }) {
  const th = themeFor(trip());
  const members = S.data.members;
  return `<header class="hero" style="--hero:${th.hero};--hero-ink:${th.ink};--orb:${th.orb}">
    <div class="orb" aria-hidden="true"></div>
    ${skylineSVG(th)}
    <div class="hero-in">
      <div class="hero-row"><button class="pill" data-act="trips" aria-label="Reise wechseln">${esc(pill)}<span aria-hidden="true">▾</span></button>${avatars(members, 'on-hero')}</div>
      <h1>${title}</h1>
      ${sub ? `<p class="sub">${esc(sub)}</p>` : ''}
      ${badge ? `<span class="badge">${esc(badge)}</span>` : ''}
    </div>
  </header>`;
}

export function dayChips(selected, { withPool = false, counts = true } = {}) {
  const days = trip().days;
  const c = (d) => S.data.places.filter((p) => p.day === d).length;
  return `<div class="chips days" role="tablist">
    ${days.map((d) => `<button class="chip ${d === selected ? 'on' : ''}" role="tab" aria-selected="${d === selected}" data-act="pickDay" data-day="${d}">${fmtChip(d)}${counts ? `<small>${c(d)}</small>` : ''}</button>`).join('')}
    ${withPool ? `<button class="chip ${selected === 'pool' ? 'on' : ''}" data-act="pickDay" data-day="pool">Ohne Tag<small>${S.data.places.filter((p) => !p.day).length}</small></button>` : ''}
  </div>`;
}

export const areaOf = (p) => (p.area && p.area.trim().toLowerCase() !== p.title.trim().toLowerCase() ? p.area : '');

// Bild eines Ortes: Foto (https-Link oder eigenes Foto file:<id>) über einer Illustration.
// Fehlt das Foto oder lädt es nicht, bleibt die Illustration sichtbar.
export const ownCredit = (p) => (!p.image || !p.imageCredit?.t ? '' : p.imageCredit.l ? `<a href="${esc(p.imageCredit.l)}" target="_blank" rel="noopener">Foto: ${esc(p.imageCredit.t)}</a>` : `Foto: ${esc(p.imageCredit.t)}`);
export const photoCredit = (p) => p.g?.photo ? `<figcaption>${p.g.by ? `Foto: ${p.g.byUrl ? `<a href="${esc(p.g.byUrl)}" target="_blank" rel="noopener">${esc(p.g.by)}</a>` : esc(p.g.by)} · ` : ''}Google</figcaption>` : ownCredit(p) ? `<figcaption>${ownCredit(p)}</figcaption>` : '';
export function photo(p, cls = '') {
  const alt = esc(p.title);
  const c = CATS[p.cat] || CATS.Sehen;
  const art = `<span class="illus" style="--bgc:${c.bg}" role="img" aria-label="${alt}">${illusFor(p)}</span>`;
  let img = '';
  // lädt das Google-Foto nicht (z. B. Tageslimit erreicht), kommt das eigene Bild
  if (p.g?.photo) img = `<img class="ph" src="/api/gphoto/${esc(p.id)}?v=${esc(p.g.v || '')}"${p.image ? ` data-own="${esc(p.image)}" data-own-credit="${esc(ownCredit(p))}"` : ''} alt="${alt}" loading="lazy" decoding="async">`;
  else if (p.image?.startsWith('file:')) img = `<img class="ph" data-file-img="${esc(p.image.slice(5))}" alt="${alt}">`;
  else if (p.image) img = `<img class="ph" src="${esc(p.image)}" alt="${alt}" loading="lazy" decoding="async" referrerpolicy="no-referrer">`;
  return `<span class="phw ${cls}"${img ? '' : ` data-nophoto="${esc(p.id)}"`}>${art}${img}</span>`;
}
// Ein Fenster bleibt beim Auffrischen stehen. Kommt ein Foto erst nach, während es offen ist, wird nur das Bild getauscht.
export function latePhotos(root) {
  root.querySelectorAll('.phw[data-nophoto]').forEach((old) => {
    const p = S.data?.places.find((x) => x.id === old.dataset.nophoto);
    if (!p || !(p.g?.photo || p.image)) return;
    const box = document.createElement('div'), fig = old.closest('figure.sh-ph');
    box.innerHTML = photo(p);
    const neu = box.firstElementChild;
    neu.className = old.className;
    old.replaceWith(neu);
    if (fig) { fig.classList.remove('art'); fig.insertAdjacentHTML('beforeend', photoCredit(p)); }
    resolveImages(neu);
  });
}
export function resolveImages(root) {
  root.querySelectorAll('img[data-file-img]:not([src])').forEach(async (img) => {
    try { img.src = await fileUrl(img.dataset.fileImg); } catch { img.remove(); }
  });
  // Foto lädt nicht: eigenes Bild nehmen, sonst entfernen, dann ist die Illustration darunter zu sehen
  root.querySelectorAll('img.ph').forEach((img) => img.addEventListener('error', async () => {
    const own = img.dataset.own;
    if (!own) { img.remove(); return; }
    delete img.dataset.own;
    const cap = img.closest('figure')?.querySelector('figcaption');
    if (cap) { if (img.dataset.ownCredit) cap.innerHTML = img.dataset.ownCredit; else cap.remove(); }
    img.referrerPolicy = 'no-referrer';
    try { img.src = own.startsWith('file:') ? await fileUrl(own.slice(5)) : own; } catch { img.remove(); }
  }));
}

export function mapsUrl(p) {
  if (p.url && /google\.|goo\.gl/.test(p.url)) return p.url;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${p.title} ${p.area || ''} ${trip().dest || ''}`.trim())}`;
}

// Route vom aktuellen Standort, gleich mit Bus und Bahn (sonst zeigt Maps oft zuerst das Auto)
export function routeUrl(p) {
  const dest = Number.isFinite(p.lat) && !p.approx ? `${p.lat},${p.lng}` : encodeURIComponent(`${p.title} ${p.area || ''} ${trip().dest || ''}`.trim());
  return `https://www.google.com/maps/dir/?api=1&destination=${dest}&travelmode=transit`;
}

export function stopCard(p, { walkAfter = '' } = {}) {
  const hs = heartsOf(p.id);
  const nc = commentsOf(`place:${p.id}`).length;
  return `<article class="card has-ph ${p.booked ? 'booked' : ''}" data-act="openPlace" data-id="${p.id}" tabindex="0">
    ${p.booked ? '<span class="ok">gebucht ✓</span>' : ''}
    <div class="card-ph">${photo(p)}</div>
    <div class="card-top"><span class="time">${esc(whenLabel(p))}</span>${sticker(p.cat)}</div>
    <h3 class="ti">${esc(p.title)}</h3>
    ${areaOf(p) ? `<p class="ar">${esc(areaOf(p))}</p>` : ''}
    ${blurbHTML(p, 'one')}
    ${p.note ? `<p class="note">${esc(p.note)}</p>` : ''}
    <div class="ft">${avatars(hs)}${nc ? `<span class="cnt">${ICON.chat}${nc}</span>` : ''}
      <a class="go" href="${routeUrl(p)}" target="_blank" rel="noopener" data-stop>Route →</a></div>
  </article>${walkAfter}`;
}

// Kurzinfo (KI) mit Einordnung
export const VERDICT = { top: 'Lohnt sich', ok: 'Wenn es passt', meh: 'Eher nicht' };
export function blurbHTML(p, cls = '') {
  if (!p.blurb) return '';
  const v = VERDICT[p.blurbV] ? p.blurbV : 'ok';
  return `<p class="blurb ${cls}"><span class="vd vd-${v}">${VERDICT[v]}</span> ${esc(p.blurb)}</p>`;
}

export const VOTE_ICON = { 2: ICON.star, 1: ICON.heartFill, '-1': ICON.close, 0: ICON.heart, [LATER]: ICON.later };
export const VOTE_CLS = { 2: 'must', 1: 'nice', '-1': 'no', 0: '', [LATER]: 'later' };
const voteState = (id) => myVote(id) || (isLater(id) ? LATER : 0);
export const laterButton = (id, on, act) => `<button class="vote later ${on ? 'on' : ''}" data-act="${act}" data-id="${id}" data-v="${LATER}" aria-pressed="${on}">${ICON.later}<span>${LATER_LABEL}</span></button>`;
// Die Knöpfe zum Abstimmen, überall gleich. act: Aktion beim Antippen
export function voteButtons(id, mine, act = 'vote', later = false) {
  return `<div class="votes" role="group" aria-label="Abstimmen">${[-1, LATER, 1, 2].map((v) => (v === LATER ? laterButton(id, later, act) : `<button class="vote ${VOTE_CLS[v]} ${mine === v ? 'on' : ''}" data-act="${act}" data-id="${id}" data-v="${v}" aria-pressed="${mine === v}">${VOTE_ICON[v]}<span>${VOTES[v]}</span>${v === 2 ? `<i aria-label="${mustList().length} von ${MUST_MAX} vergeben">${mustList().length}/${MUST_MAX}</i>` : ''}</button>`)).join('')}</div>`;
}

export function ideaCard(p) {
  const hs = heartsOf(p.id);
  const mine = iHeart(p.id);
  const nc = commentsOf(`place:${p.id}`).length;
  const by = member(p.createdBy);
  return `<article class="idea" data-act="openPlace" data-id="${p.id}" tabindex="0">
    <div class="idea-ph">${photo(p)}</div>
    <div class="idea-main">
      <div class="card-top">${sticker(p.cat)}${p.day ? `<span class="daytag plan">${ICON.check}Geplant ${fmtChip(p.day)}${p.time ? ' · ' + esc(p.time) : ''}</span>` : ''}</div>
      <h3 class="ti sm">${esc(p.title)}</h3>
      <p class="ar">${esc(p.area || '')}${by && p.source !== 'import' ? ` · von ${esc(by.name)}` : ''}</p>
      ${blurbHTML(p, 'one')}
      <div class="ft">${avatars(hs)}${nc ? `<span class="cnt">${ICON.chat}${nc}</span>` : ''}</div>
    </div>
    ${steps() ? `<button class="heart ${VOTE_CLS[voteState(p.id)]}" data-act="openPlace" data-id="${p.id}" aria-label="${VOTES[myVote(p.id)] || (isLater(p.id) ? 'Für später gemerkt' : 'Noch nicht abgestimmt')}">${VOTE_ICON[voteState(p.id)]}</button></article>` : `<button class="heart ${mine ? 'on' : ''}" data-act="toggleHeart" data-id="${p.id}" aria-pressed="${mine}" aria-label="${mine ? 'Herz entfernen' : 'Herz geben'}">${mine ? ICON.heartFill : ICON.heart}<span>${hs.length || ''}</span></button>
  </article>`}`;
}

export function empty(title, text, btn = '') {
  return `<div class="empty"><b>${esc(title)}</b><p>${esc(text)}</p>${btn}</div>`;
}

// Hauptansichten: Heute, Ideen, Infos. Der Plan liegt in plan.js. Klicks laufen über data-act.
import { esc, ICON, avatar, fmtChip, fmtShort, weekday, dayNum, monthName, ago, toast, openSheet, closeSheet } from './ui.js';
import { S, trip, me, member, place, stopsOf, pool, phase, heartsOf, mutate, commentsOf, frame, matchPlaces, steps, myVote, standFor, scoreOf } from './state.js';
import { wirHTML } from './vote.js';
import { duelTeaser } from './duel.js';
import { weatherInfo, weatherLine } from './weather.js';
import { saveOffline, offlineInfo, offlineSupported } from './offline.js';
import { hero, stopCard, ideaCard, sticker, avatars, empty, register, photo, resolveImages, actions } from './components.js';
import { showLink } from './sheets.js';
import { storyRing, openStory } from './story.js';
import { deck, laterList, swipeHTML, moveNopes } from './swipe.js';
import { planUi } from './plan.js';
import { applyFilter, listBase, filterButton, filterCount, filterText, openFilter, clearFilter } from './filter.js';
import { CATS, THEMES } from './themes.js';
import { api, getToken } from './api.js';
import { liveSearch, resultHTML } from './search.js';
import { pushState, enablePush, disablePush, testPush } from './push.js';

export const ui = { q: '', ideasMode: null, limit: 40 };

const askBar = () => `<button class="askbar" data-act="ask">${ICON.spark}<span>Frag den Reiseberater …</span><b>Fragen</b></button>`;
const shortTitle = (s) => s.replace(/\s*\(.*\)/, '');

// ---------- HEUTE ----------
export function viewToday() {
  const t = trip();
  const ph = phase();
  const booked = S.data.places.filter((p) => p.booked).sort((a, b) => (a.day || '').localeCompare(b.day || ''));
  let h;
  let body = '';

  if (ph.kind === 'during') {
    const stops = stopsOf(ph.today);
    const nowHM = new Intl.DateTimeFormat('de-DE', { timeZone: t.tz, hour: '2-digit', minute: '2-digit' }).format(new Date());
    const next = stops.find((p) => p.time && p.time >= nowHM);
    h = hero({
      pill: `${t.dest || t.name} · Tag ${ph.index + 1} von ${t.days.length}`,
      title: `${weekday(ph.today)},<br>${dayNum(ph.today)}. ${monthName(ph.today)}`,
      sub: `${stops.length} ${stops.length === 1 ? 'Stopp' : 'Stopps'} geplant`,
      badge: next ? `Gleich: ${next.time} ${shortTitle(next.title).split(' ').slice(0, 3).join(' ')}` : '',
    });
    body += todayFrame(ph.today);
    body += offlineHint();
    body += storiesRow();
    body += announceBlock();
    body += next ? `<section class="block"><div class="block-h"><h2>Als Nächstes</h2></div>${stopCard(next)}</section>` : '';
    body += stops.length ? '' : empty('Heute ist noch frei', 'Holt euch was aus den Ideen oder lasst euch einen Vorschlag machen.', `<button class="btn primary" data-act="suggest" data-day="${ph.today}">${ICON.spark}Vorschlag für heute</button>`);
  } else if (ph.kind === 'after') {
    h = hero({ pill: t.dest || t.name, title: 'Schön<br>war es.', sub: `${S.data.comments.length} Notizen und ${Object.keys(S.data.files).length} Fotos und Dateien` });
    body += storiesRow('Eure Tage zum Nachblättern');
  } else {
    const n = ph.days;
    h = hero({
      pill: `${t.dest || t.name}${t.start ? ` · ${fmtChip(t.start)} bis ${fmtChip(t.end)}` : ''}`,
      title: n === 1 ? 'Morgen<br>geht es los' : n ? `Noch<br>${n} Tage` : esc(t.name),
      sub: `${S.data.members.map((m) => m.name).join(', ')}`,
      badge: booked.length ? `${shortTitle(booked[0].title).split(' ').slice(0, 2).join(' ')} gebucht` : '',
    });
    body += storiesRow();
    body += weatherRow();
    if (n <= 10) body += offlineHint();
    body += swipeTeaser() + duelTeaser();
    body += favorites();
    body += newsBlock();
  }
  return `${h}<div class="page">${body}</div>${askBar()}`;
}

// Wetter für alle Reisetage (vor der Reise)
function weatherRow() {
  const t = trip();
  const list = t.days.map((d) => [d, weatherInfo(d)]).filter(([, w]) => w);
  if (!list.length) return '';
  const typical = list.every(([, w]) => w.typical);
  return `<section class="block"><div class="block-h"><h2>Wetter</h2><small class="muted">${typical ? `üblich für die Tage, Vorhersage ab ${fmtShort(list[0][1].from)}` : 'Vorhersage'}</small></div>
    <div class="wx-days">${list.map(([d, w]) => `<a class="wx-day" href="#/plan" data-act="gotoDay" data-day="${d}">${w.icon}<b>${fmtChip(d)}</b><span>${w.short}</span></a>`).join('')}</div></section>`;
}
// Während der Reise: Wetter, und am An- bzw. Abreisetag die Zeiten
function todayFrame(day) {
  const t = trip();
  const fr = frame();
  let out = weatherLine(day, 'today');
  if (fr.arrive && day === t.start) out += `<div class="trip-row">${ICON.plane}<span><b>Landung ${esc(fr.arrive.land)}${fr.arrive.airport ? ` in ${esc(fr.arrive.airport)}` : ''}</b><small>Im Hotel ca. ${esc(fr.arrive.hotelAt)}, Check-in ab ${esc(fr.arrive.checkin)}</small></span></div>`;
  if (fr.leave && day === t.end) out += `<div class="trip-row go">${ICON.plane}<span><b>Ab zum Flughafen um ${esc(fr.leave.leaveAt)}</b><small>Check-out bis ${esc(fr.leave.checkout)}, Abflug ${esc(fr.leave.dep)}${fr.leave.airport ? ` in ${esc(fr.leave.airport)}` : ''}</small></span></div>`;
  return out ? `<section class="block today-frame">${out}</section>` : '';
}

function storiesRow(title = 'Eure Tage') {
  const t = trip();
  if (!t.days.length) return '';
  return `<section class="block"><div class="block-h"><h2>${title}</h2><a class="link" href="#/plan">Auf der Karte</a></div>
    <div class="rings">${t.days.map((d, i) => storyRing(d, i)).join('')}</div></section>`;
}

function swipeTeaser() {
  const n = deck().length;
  if (!n) return '';
  const next = deck()[0];
  const c = CATS[next.cat] || CATS.Sehen;
  return `<button class="teaser" data-act="goSwipe" style="--bg:${c.bg};--fg:${c.fg}">
    <span class="teaser-stack" aria-hidden="true"><i></i><i></i><i></i></span>
    <span class="teaser-t"><b>${n} Ideen warten auf dein Urteil</b><small>${steps() ? 'Unbedingt, wär schön oder ohne dich?' : 'Will ich oder eher nicht?'}</small></span>
    <span class="teaser-go">Los</span></button>`;
}

const favCard = (p, h, all = false) => `<button class="fav has-ph" data-act="openPlace" data-id="${p.id}" style="--bg:${(CATS[p.cat] || CATS.Sehen).bg};--fg:${(CATS[p.cat] || CATS.Sehen).fg}">${photo(p, 'fav-ph')}
      ${all ? '<span class="fav-m">alle</span>' : ''}<b>${esc(shortTitle(p.title))}</b><span class="avs xs">${h.map((m) => avatar(m)).join('')}</span>
      ${p.day ? `<small>${fmtChip(p.day)}</small>` : '<small>noch ohne Tag</small>'}</button>`;
function favorites() {
  if (steps()) {
    const l = S.data.places.filter((p) => myVote(p.id) && standFor(p) === 'ja').sort((a, b) => scoreOf(b) - scoreOf(a));
    return l.length ? `<section class="block"><div class="block-h"><h2>Machen wir</h2></div><div class="favs">${l.map((p) => favCard(p, [])).join('')}</div></section>` : '';
  }
  const n = S.data.members.length;
  const ranked = S.data.places.map((p) => ({ p, h: heartsOf(p.id) })).filter((x) => x.h.length >= 2)
    .sort((a, b) => b.h.length - a.h.length || a.p.title.localeCompare(b.p.title, 'de')).slice(0, 8);
  if (!ranked.length) return '';
  return `<section class="block"><div class="block-h"><h2>Lieblinge der Bande</h2></div>
    <div class="favs">${ranked.map(({ p, h }) => favCard(p, h, h.length === n)).join('')}</div></section>`;
}

function newsBlock() {
  const mine = me().id;
  const news = [...S.data.comments].filter((c) => c.by !== mine).sort((a, b) => b.at - a.at).slice(0, 4);
  const fresh = [...S.data.places].filter((p) => member(p.createdBy) && p.createdBy !== mine && p.source !== 'import').sort((a, b) => b.createdAt - a.createdAt).slice(0, 3);
  const items = [
    ...news.map((c) => ({ at: c.at, html: newsComment(c) })),
    ...fresh.map((p) => ({ at: p.createdAt, html: `<button class="news" data-act="openPlace" data-id="${p.id}">${avatar(member(p.createdBy))}<span><b>${esc(member(p.createdBy)?.name)}</b> hat <b>${esc(p.title)}</b> zu den Ideen gelegt<small>${ago(p.createdAt)}</small></span></button>` })),
  ].sort((a, b) => b.at - a.at).slice(0, 5);
  return `<section class="block"><div class="block-h"><h2>Neu in der Bande</h2></div>
    ${items.map((x) => x.html).join('') || '<p class="hint">Sobald jemand etwas kommentiert oder eine Idee einträgt, steht es hier.</p>'}
    <button class="btn wide ghost" data-act="announce">${ICON.bell}Nachricht an alle</button></section>`;
}
function newsComment(c) {
  const m = member(c.by);
  let where = 'an alle';
  let act = '';
  if (c.target.startsWith('place:')) { const p = place(c.target.slice(6)); where = p ? `zu ${esc(p.title)}` : ''; act = p ? `data-act="openPlace" data-id="${p.id}"` : ''; }
  else if (c.target.startsWith('day:')) { where = `zu ${fmtShort(c.target.slice(4))}`; act = `data-act="gotoDay" data-day="${c.target.slice(4)}"`; }
  const text = c.body || (c.file ? 'hat eine Datei angehängt' : '');
  return `<button class="news" ${act}>${avatar(m)}<span><b>${esc(m?.name || '')}</b> ${where}: ${esc(text.slice(0, 120))}<small>${ago(c.at)}</small></span></button>`;
}

function announceBlock() {
  const recent = commentsOf('trip').filter((c) => Date.now() - c.at < 24 * 3600e3).slice(-3).reverse();
  return `<section class="block tight">
    ${recent.map((c) => `<div class="announce">${avatar(member(c.by))}<p><b>${esc(member(c.by)?.name || '')}:</b> ${esc(c.body)}<small>${ago(c.at)}</small></p></div>`).join('')}
    <button class="btn wide ghost" data-act="announce">${ICON.bell}Nachricht an alle, zum Beispiel ein Treffpunkt</button></section>`;
}

// ---------- IDEEN ----------
export function viewIdeas() {
  if (!ui.ideasMode) ui.ideasMode = deck().length ? 'swipen' : steps() ? 'wir' : 'alle';
  if (ui.ideasMode === 'wir' && !steps()) ui.ideasMode = 'alle';
  const seg = `<div class="seg" role="group" aria-label="Ansicht"><button class="${ui.ideasMode === 'swipen' ? 'on' : ''}" data-act="ideasMode" data-m="swipen">Abstimmen</button>${steps() ? `<button class="${ui.ideasMode === 'wir' ? 'on' : ''}" data-act="ideasMode" data-m="wir">Wir</button>` : ''}<button class="${ui.ideasMode === 'alle' ? 'on' : ''}" data-act="ideasMode" data-m="alle">Alle</button></div>`;
  const top = `<div class="top"><h1>Ideen</h1><div class="top-r">${steps() ? '' : seg}<button class="icon solid" data-act="addIdea" aria-label="Neue Idee">${ICON.plus}</button></div></div>${steps() ? `<div class="seg-row">${seg}</div>` : ''}`;
  if (ui.ideasMode === 'wir') return `${top}<div class="page">${wirHTML(deck().length, laterList().length)}</div>`;
  if (ui.ideasMode === 'swipen') return `${top}<div class="page">${swipeHTML()}</div>`;

  const t = trip();
  const q = ui.q.trim().toLowerCase();
  const list = ideasList();
  const synced = t.mapsSyncedAt ? `zuletzt ${ago(t.mapsSyncedAt)}` : 'noch nie abgeglichen';
  return `${top}
    <div class="page">
      <div class="find"><input class="search" type="search" placeholder="Suchen …" value="${esc(ui.q)}" data-search aria-label="Ideen durchsuchen">${filterButton()}</div>
      <div data-results>${ideasResults(list, q)}</div>
      ${t.mapsSyncedAt ? `<p class="foot">Neue Orte aus eurer Google-Maps-Liste kommen automatisch dazu. Zuletzt ${ago(t.mapsSyncedAt)}.</p>` : ''}
    </div>${askBar()}`;
}

// Liste für "Alle": beim Suchen über alle Orte (auch geplante, jede Kategorie), sonst nach Filter
function ideasList() {
  if (ui.q.trim()) return matchPlaces(ui.q);
  return applyFilter(listBase()).sort((a, b) => scoreOf(b) - scoreOf(a) || a.title.localeCompare(b.title, 'de'));
}
function ideasResults(list, q) {
  const n = q ? 0 : filterCount(), planned = list.filter((p) => p.day).length;
  const info = n ? `<p class="filter-info"><span>${list.length} ${list.length === 1 ? 'Ort' : 'Orte'}: ${esc(filterText())}${planned ? ` (${planned} schon im Plan)` : ''}</span><button class="link" data-act="clearFilter">Zurücksetzen</button></p>` : '';
  if (!list.length) return info + empty('Nichts gefunden', q ? 'Nichts in euren Orten. Über das Plus oben suchst du am Reiseziel und legst den Ort neu an.' : n ? 'Kein Ort passt zu allen Filtern.' : 'Hier stehen alle Orte eurer Reise.');
  return `${info}${q ? `<p class="hint">${list.length} Treffer in allen Orten, auch geplanten.</p>` : ''}<div class="ideas">${list.slice(0, ui.limit).map(ideaCard).join('')}</div>${list.length > ui.limit ? `<button class="btn wide" data-act="moreIdeas">${list.length - ui.limit} weitere zeigen</button>` : ''}`;
}

// ---------- Für unterwegs (offline) ----------
const fmtWhen = (ts) => new Date(ts).toLocaleString('de-DE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
function offlineBlock() {
  if (!offlineSupported()) return '';
  const info = offlineInfo();
  return `<section class="block" id="offline"><div class="block-h"><h2>Für unterwegs</h2></div>
    <p class="hint">In der U-Bahn gibt es meist kein Netz. Speichere vorher im WLAN die Karte eures Gebiets und alle Fotos auf diesem Handy, zusammen etwa 60 MB. Plan, Ideen, Notizen und U-Bahn-Zeiten sind dann auch ohne Netz da.</p>
    ${info ? `<p class="hint ok-line">${ICON.check} Gespeichert ${fmtWhen(info.at)}: Karte eures Gebiets und ${info.photos} Fotos.${info.failed ? ` ${info.failed} Teile fehlten, einfach nochmal speichern.` : ''}</p>` : ''}
    <div class="off-prog" hidden><div class="meter"><i></i></div><small></small></div>
    <button class="btn ${info ? '' : 'primary'}" data-act="offlineSave">${ICON.down}${info ? 'Auffrischen' : 'Jetzt speichern'}</button></section>`;
}
// Kurz vor und während der Reise auf "Heute", solange noch nichts gespeichert ist
function offlineHint() {
  if (!offlineSupported() || offlineInfo()) return '';
  return `<section class="block offline-hint"><div class="trip-row">${ICON.down}<span><b>Für unterwegs speichern</b><small>Karte und Fotos aufs Handy laden, damit in der U-Bahn alles da ist. Am besten im WLAN.</small></span></div>
    <button class="btn primary" data-act="offlineSave">Jetzt speichern</button></section>`;
}

// ---------- Google-Daten (Fotos, Öffnungszeiten, Bewertung, Suche) ----------
const GC = 'https://console.cloud.google.com';
function googleBlock() {
  const t = trip();
  const all = S.data.places.length;
  if (t.google) {
    const withG = S.data.places.filter((p) => p.g).length;
    const withPh = S.data.places.filter((p) => p.g?.photo).length;
    const open = S.data.places.filter((p) => !p.gTried).length;
    return `<section class="block"><div class="block-h"><h2>Fotos und Öffnungszeiten</h2></div>
      <p class="hint">Google ist verbunden. ${withG} von ${all} Orten gefunden, ${withPh} mit Foto.${open ? ` ${open} werden gerade noch gesucht.` : ''} Neue Orte bekommen ihre Daten automatisch.</p>
      <div class="row-btns">${open ? `<button class="btn" data-act="googleFill">${ICON.refresh}Weiter suchen</button>` : ''}<button class="btn ghost" data-act="googleOff">Schlüssel entfernen</button></div></section>`;
  }
  return `<section class="block"><div class="block-h"><h2>Fotos und Öffnungszeiten</h2></div>
    <p class="hint">Mit einem Google-Schlüssel bekommt jeder Ort sein Foto, Bewertung, Öffnungszeiten und Website, und die Suche beim Hinzufügen funktioniert wie in Google Maps. Bevor Googles kostenloses Kontingent im Monat aufgebraucht ist, hört Reisebande von selbst auf und nimmt eure eigenen Bilder.</p>
    <details class="edit"><summary>${ICON.plus} So geht's (ca. 5 Minuten)</summary>
      <ol class="steps">
        <li><span><a href="${GC}/projectcreate" target="_blank" rel="noopener">Projekt anlegen</a>, Name zum Beispiel "Reisebande".</span></li>
        <li><span><a href="${GC}/billing" target="_blank" rel="noopener">Abrechnung</a> mit dem Projekt verknüpfen. Google will eine Kreditkarte, auch wenn nichts anfällt.</span></li>
        <li><span><a href="${GC}/apis/library/places.googleapis.com" target="_blank" rel="noopener">Places API (New)</a> aktivieren.</span></li>
        <li><span><a href="${GC}/apis/credentials" target="_blank" rel="noopener">Anmeldedaten</a>: Anmeldedaten erstellen, API-Schlüssel. Danach beim Schlüssel unter API-Einschränkungen nur "Places API (New)" erlauben.</span></li>
        <li><span>Den Schlüssel (beginnt mit AIza) hier einfügen. Er bleibt auf dem Server, die Handys sehen ihn nie.</span></li>
      </ol>
      <form class="form" data-gkey><label>Google-API-Schlüssel<input name="gkey" autocomplete="off" spellcheck="false" placeholder="AIza…" required></label><button class="btn primary">Verbinden</button></form>
    </details></section>`;
}

// ---------- KI-Zugang (MCP, server/mcp.js) ----------
function assistantBlock() {
  const list = S.data.assistants || [];
  return `<section class="block"><div class="block-h"><h2>KI-Zugang</h2></div>
    <p class="hint">${me().role === 'admin' ? 'Ein Assistent wie Muse trägt direkt Orte ein, bewertet und plant, ohne Browser. Die Assistenten der anderen geben nur eigene Ideen dazu.' : 'Dein Assistent, zum Beispiel Muse, trägt Orte direkt bei den Ideen ein und bewertet sie. Orte von anderen und den Tagesplan fasst er nicht an.'} Flüge, Dateien und Kommentare sieht er nicht.</p>
    <div class="members">${list.map((a) => `<div class="mem ai"><span class="ic">${ICON.spark}</span><span><b>${esc(a.name)}</b><small>${a.owner && a.owner !== me().id && !a.name.endsWith(` von ${member(a.owner)?.name}`) ? `von ${esc(member(a.owner)?.name || 'jemandem')}, ` : ''}${a.light && me().role === 'admin' ? 'nur eigene Ideen, ' : ''}${a.lastSeen ? `zuletzt ${ago(a.lastSeen)}` : 'noch nicht verbunden'}</small></span>
      <span class="ai-btns"><button class="btn sm" data-act="aiKey" data-id="${a.id}" data-name="${esc(a.name)}">Verbinden</button>
      <button class="btn sm ghost" data-act="aiOff" data-id="${a.id}" data-name="${esc(a.name)}">Entfernen</button></span></div>`).join('')}</div>
    <button class="btn wide${list.length ? ' ghost' : ' primary'}" data-act="aiNew">${ICON.plus}Assistent hinzufügen</button></section>`;
}
function showAiKey(name, token) {
  const url = `${location.origin}/mcp`;
  const msg = `Richte bitte einen Custom Connector ein. Name: Reisebande ${trip().dest}. Es ist ein MCP-Server mit Streamable HTTP unter ${url}. Anmeldung mit dem Header "Authorization: Bearer <Schlüssel>". Schick bei jeder Anfrage auch den Header "User-Agent: Reisebande-Connector/1.0" mit, sonst blockt Cloudflare manche Programme mit 403. Frag mich über deine sichere Eingabe nach dem Schlüssel, nicht hier im Chat. Ruf danach zum Test reise_ansehen auf und nutz ab jetzt nur noch diesen Connector statt des Browsers.`;
  const sheet = openSheet(`<div class="sh-head"><h2>${esc(name)} verbinden</h2><button class="icon" data-close aria-label="Schließen">${ICON.close}</button></div>
    <p class="hint">1. Diesen Text ${esc(name)} in den Chat schicken.</p>
    <button class="btn primary wide" data-copy="msg">${ICON.link}Text kopieren</button>
    <p class="hint">2. Wenn ${esc(name)} nach dem Schlüssel fragt, diesen einfügen. Er wird nur jetzt angezeigt.</p>
    <button class="btn wide" data-copy="key">${ICON.link}Schlüssel kopieren</button>
    <p class="hint">Wer den Schlüssel hat, kann die Orte dieser Reise sehen und ${me().role === 'admin' ? 'ändern' : 'neue eintragen'}. Mit "Entfernen" ist er sofort ungültig.</p>`, { tall: true });
  sheet.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-copy]');
    if (!b) return;
    const text = b.dataset.copy === 'key' ? token : msg;
    try { await navigator.clipboard.writeText(text); toast('Kopiert'); }
    catch { b.insertAdjacentHTML('afterend', `<textarea class="copybox" readonly rows="4">${esc(text)}</textarea>`); sheet.querySelector('.copybox').select(); }
  });
}

// ---------- INFOS ----------
const FLIGHT_DIR = { hin: 'Hinflug', rueck: 'Rückflug' };
function itemSub(i) {
  const d = i.data || {};
  if (i.kind === 'flight') {
    if (d.dep || d.arr) return `<small>${[d.date ? fmtShort(d.date) : '', `${d.dep || '?'} ${esc(d.from || '')} → ${d.arr || '?'} ${esc(d.to || '')}`, d.no ? esc(d.no) : ''].filter(Boolean).join(' · ')}</small>`;
    return '<small class="warn">Uhrzeiten fehlen noch</small>';
  }
  if (i.kind === 'stay' && d.from) return `<small>${fmtShort(d.from)} bis ${fmtShort(d.to)}${d.checkin || d.checkout ? ` · Check-in ${esc(d.checkin || '15:00')}, Check-out ${esc(d.checkout || '11:00')}` : ''}</small>`;
  return d.status ? `<small>${esc(d.status)}</small>` : '';
}
// Formular für Flug, Unterkunft oder Anreise; ohne Eintrag zum Anlegen, sonst zum Bearbeiten
function itemForm(i) {
  const k = i?.kind || 'flight';
  const d = { ...(i?.data || {}) };
  const t = trip();
  // ältere Flug-Einträge ohne Richtung: aus dem Titel ableiten
  if (k === 'flight' && !d.dir) d.dir = /rück|zurück|return/i.test(i?.title || '') ? 'rueck' : 'hin';
  const v = (x) => esc(x ?? '');
  const fs = (kind, html) => `<fieldset data-k="${kind}" ${k === kind ? '' : 'disabled hidden'}>${html}</fieldset>`;
  return `<form class="form" data-itemform ${i ? `data-id="${i.id}"` : ''}>
    ${i ? `<input type="hidden" name="kind" value="${k}">` : `<label>Art<select name="kind" data-kindsel><option value="flight">Flug</option><option value="stay">Unterkunft</option><option value="transport">Anreise, Zug, Auto</option></select></label>`}
    ${fs('flight', `
      <div class="two"><label>Richtung<select name="d.dir"><option value="hin" ${d.dir !== 'rueck' ? 'selected' : ''}>Hinflug</option><option value="rueck" ${d.dir === 'rueck' ? 'selected' : ''}>Rückflug</option></select></label>
        <label>Datum (Abflug)<input type="date" name="d.date" value="${v(d.date || (d.dir === 'rueck' ? t.end : t.start))}"></label></div>
      <div class="two"><label>Von (Flughafen)<input name="d.from" value="${v(d.from)}" maxlength="4" placeholder="FRA" autocapitalize="characters"></label>
        <label>Nach<input name="d.to" value="${v(d.to)}" maxlength="4" placeholder="JFK" autocapitalize="characters"></label></div>
      <div class="two"><label>Abflug (Ortszeit)<input type="time" name="d.dep" value="${v(d.dep)}"></label>
        <label>Ankunft (Ortszeit)<input type="time" name="d.arr" value="${v(d.arr)}"></label></div>
      <label>Flugnummer<input name="d.no" value="${v(d.no)}" maxlength="12" placeholder="DE 2014"></label>
      <p class="hint">Mit den Uhrzeiten plant die App Anreise- und Abreisetag: Einreise, Fahrt ins Hotel, wann ihr zum Flughafen müsst.</p>`)}
    ${fs('stay', `
      <div class="two"><label>Von<input type="date" name="d.from" value="${v(d.from || t.start)}"></label><label>Bis<input type="date" name="d.to" value="${v(d.to || t.end)}"></label></div>
      <div class="two"><label>Check-in ab<input type="time" name="d.checkin" value="${v(d.checkin || '15:00')}"></label><label>Check-out bis<input type="time" name="d.checkout" value="${v(d.checkout || '11:00')}"></label></div>
      <label>Link zur Buchung<input name="d.link" type="url" value="${v(d.link)}" placeholder="https://…"></label>`)}
    <label>Titel<input name="title" maxlength="300" value="${v(i?.title)}" placeholder="z. B. Condor FRA nach JFK"></label>
    <label>Notiz<textarea name="note" rows="2" maxlength="2000" placeholder="Buchungsnummer, wer die Tickets hat">${v(i?.note)}</textarea></label>
    <button class="btn primary">${i ? 'Speichern' : 'Eintragen'}</button></form>`;
}

export function viewInfos() {
  const t = trip();
  const isAdmin = me().role === 'admin';
  const travel = S.data.items;
  const ps = pushState();
  const icon = { flight: ICON.plane, stay: ICON.bed, transport: ICON.car };

  return `<div class="top"><h1>Infos</h1></div>
  <div class="page">
    <section class="block"><div class="block-h"><h2>Flüge und Hotel</h2></div>
      ${travel.map((i) => `<details class="info"><summary><span class="ic">${icon[i.kind] || ICON.doc}</span><span><b>${esc(i.title)}</b>${itemSub(i)}</span></summary>
        ${i.note ? `<p>${esc(i.note)}</p>` : ''}${i.data.link ? `<p><a href="${esc(i.data.link)}" target="_blank" rel="noopener">Buchung ansehen</a></p>` : ''}
        ${isAdmin ? `<details class="edit"><summary>${ICON.edit} Bearbeiten</summary>${itemForm(i)}</details>
          <p><button class="link" data-act="delItem" data-id="${i.id}">${ICON.trash}Entfernen</button></p>` : ''}</details>`).join('') || '<p class="hint">Noch nichts eingetragen.</p>'}
      ${isAdmin ? `<details class="edit"><summary>${ICON.plus} Flug, Hotel oder Anreise eintragen</summary>${itemForm(null)}</details>` : ''}
    </section>

    <section class="block"><div class="block-h"><h2>Unterkunft auf der Karte</h2></div>
      <div class="mem"><span class="ic">${ICON.bed}</span><span><b>${esc(t.hotel?.name || 'Noch nicht festgelegt')}</b><small>${t.hotel ? 'Startpunkt und Ziel jedes Tages' : 'Dann starten und enden die Tage dort.'}</small></span>
        ${isAdmin ? `<button class="btn sm" data-act="setHotel">${t.hotel ? 'Ändern' : 'Festlegen'}</button>` : ''}</div>
    </section>

    ${offlineBlock()}
    ${isAdmin ? googleBlock() : ''}

    <section class="block"><div class="block-h"><h2>Die Bande</h2></div>
      <div class="members">${S.data.members.map((m) => `<div class="mem">${avatar(m)}<span><b>${esc(m.name)}</b><small>${m.role === 'admin' ? 'Reiseleitung' : !m.claimed ? 'wartet auf die Einladung' : m.lastSeen ? `zuletzt ${ago(m.lastSeen)}` : 'dabei'}</small></span>
        ${isAdmin && m.claimed && m.id !== me().id ? `<button class="btn sm ghost" data-act="relink" data-id="${m.id}" data-name="${esc(m.name)}" title="Falls das Handy weg ist">Neuer Link</button>` : ''}</div>`).join('')}</div>
      ${isAdmin ? `<button class="btn primary wide" data-act="invite">${ICON.plus}Jemanden einladen</button>` : ''}
      <button class="btn wide ghost" data-act="trips">Andere Reise öffnen</button>
    </section>
    ${assistantBlock()}

    <section class="block"><div class="block-h"><h2>Abendbriefing</h2></div>
      <p class="hint">Um ${t.briefingHour} Uhr Ortszeit kommt der Plan für morgen aufs Handy, am Abend vor dem Abflug schon zu Hause.</p>
      ${ps === 'unsupported' ? '<p class="hint">Auf dem iPhone geht das nur in der App vom Home-Bildschirm (Safari, Teilen, Zum Home-Bildschirm).</p>'
        : ps === 'on' ? `<div class="row-btns"><button class="btn" data-act="testPush">${ICON.bell}Test schicken</button><button class="btn ghost" data-act="pushOff">Ausschalten</button></div>`
        : `<button class="btn primary" data-act="pushOn">${ICON.bell}Benachrichtigungen einschalten</button>`}
    </section>

    <section class="block"><div class="block-h"><h2>Ich</h2></div>
      <form class="form" data-me>
        <div class="two"><label>Name<input name="name" value="${esc(me().name)}" maxlength="40"></label><label>Farbe<input name="color" type="color" value="${esc(me().color)}"></label></div>
        <button class="btn">Speichern</button>
      </form>
      <button class="btn wide ghost" data-act="myLink">${ICON.link}Auf anderem Gerät öffnen</button>
    </section>

    ${isAdmin ? `<section class="block"><div class="block-h"><h2>Reise einstellen</h2></div>
      <form class="form" data-trip>
        <label>Name<input name="name" value="${esc(t.name)}"></label>
        <label>Reiseziel<input name="dest" value="${esc(t.dest)}"></label>
        <div class="two"><label>Von<input type="date" name="start" value="${esc(t.start || '')}"></label><label>Bis<input type="date" name="end" value="${esc(t.end || '')}"></label></div>
        <label>Gestaltung<select name="theme">${Object.entries(THEMES).map(([k, v]) => `<option value="${k}" ${k === t.theme ? 'selected' : ''}>${v.label}</option>`).join('')}</select></label>
        <label>Abstimmen<select name="voting"><option value="stufen" ${t.voting === 'stufen' ? 'selected' : ''}>Drei Stufen (gut zu zweit)</option><option value="herz" ${t.voting === 'stufen' ? '' : 'selected'}>Herzen (für Gruppen)</option></select></label>
        <label>Zeitzone am Ziel<input name="tz" value="${esc(t.tz)}"></label>
        <label>Briefing um (Uhr)<input name="briefingHour" type="number" min="0" max="23" value="${t.briefingHour}"></label>
        <button class="btn primary">Speichern</button>
      </form></section>` : ''}
    <p class="foot">Reisebande · <span id="ver"></span></p>
  </div>`;
}

export function mountView(root, name) {
  resolveImages(root);
  if (name === 'ideen') moveNopes();
  const search = root.querySelector('[data-search]');
  // beim Tippen nur die Treffer neu zeichnen, nicht das Suchfeld (sonst schließt sich auf dem iPhone die Tastatur)
  if (search) search.addEventListener('input', () => {
    ui.q = search.value;
    const box = root.querySelector('[data-results]');
    if (!box) return;
    box.innerHTML = ideasResults(ideasList(), ui.q.trim());
    resolveImages(box);
  });
  root.querySelector('form[data-me]')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await mutate('/me', { method: 'PATCH', body: Object.fromEntries(new FormData(e.target)) }); toast('Gespeichert'); } catch (err) { toast(err.message); }
  });
  root.querySelector('form[data-trip]')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    f.briefingHour = Number(f.briefingHour);
    try { await mutate('/trip', { method: 'PATCH', body: f }); toast('Gespeichert'); } catch (err) { toast(err.message); }
  });
  root.querySelector('form[data-gkey]')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button'); btn.disabled = true; btn.textContent = 'Prüfe …';
    try { await mutate('/trip', { method: 'PATCH', body: { gkey: e.target.gkey.value.trim() } }); toast('Google ist verbunden. Die Fotos kommen nach und nach.'); actions.googleFill?.(); }
    catch (err) { toast(err.message, 5000); btn.disabled = false; btn.textContent = 'Verbinden'; }
  });
  root.querySelectorAll('[data-kindsel]').forEach((sel) => sel.addEventListener('change', () => {
    sel.closest('form').querySelectorAll('fieldset[data-k]').forEach((f) => { const on = f.dataset.k === sel.value; f.disabled = !on; f.hidden = !on; });
  }));
  root.querySelectorAll('form[data-itemform]').forEach((form) => form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const id = form.dataset.id;
    const old = id ? S.data.items.find((x) => x.id === id) : null;
    const data = { ...(old?.data || {}) };
    for (const [k, val] of f.entries()) if (k.startsWith('d.')) data[k.slice(2)] = ['from', 'to'].includes(k.slice(2)) && f.get('kind') === 'flight' ? String(val).trim().toUpperCase() : String(val).trim();
    let title = String(f.get('title') || '').trim();
    if (!title && f.get('kind') === 'flight') title = `${FLIGHT_DIR[data.dir] || 'Flug'} ${data.from || ''} → ${data.to || ''}`.trim();
    if (!title) { toast('Bitte einen Titel angeben.'); return; }
    const body = { kind: f.get('kind'), title, note: f.get('note') || '', data };
    try { await mutate(id ? `/items/${id}` : '/items', { method: id ? 'PATCH' : 'POST', body }); toast(id ? 'Gespeichert' : 'Eingetragen'); } catch (err) { toast(err.message); }
  }));
  const ver = root.querySelector('#ver');
  if (ver) fetch('/version.txt', { cache: 'no-store' }).then((r) => r.text()).then((v) => { ver.textContent = `Version ${v.trim()}`; }).catch(() => {});
}

// Gefiltert: auf der Karte nur die Pins umschalten (Ausschnitt bleibt), sonst neu zeichnen
window.addEventListener('rb:filter', () => { ui.limit = 40; if (!planUi.refilter?.()) window.dispatchEvent(new Event('rb:render')); });

register({
  story: (el) => openStory(el.dataset.day),
  showWir: () => { ui.ideasMode = 'wir'; if (location.hash === '#/ideen') window.dispatchEvent(new Event('rb:render')); else location.hash = '#/ideen'; },
  showDuels: () => { actions.showWir(); requestAnimationFrame(() => document.querySelector('.grp')?.closest('.block').scrollIntoView({ behavior: 'smooth' })); },
  goSwipe: () => { ui.ideasMode = 'swipen'; location.hash = '#/ideen'; },
  ideasMode: (el) => { ui.ideasMode = el.dataset.m; window.dispatchEvent(new Event('rb:render')); },
  openFilter: () => openFilter(),
  clearFilter: () => { clearFilter(); window.dispatchEvent(new Event('rb:filter')); },
  moreIdeas: () => { ui.limit += 60; window.dispatchEvent(new Event('rb:render')); },
  relink: async (el) => {
    if (!confirm(`Neuen persönlichen Link für ${el.dataset.name} erzeugen? Der alte gilt dann nicht mehr. Das braucht man nur, wenn das Handy weg ist.`)) return;
    try { const r = await api(`/members/${el.dataset.id}/link`, { method: 'POST' }); showLink(el.dataset.name, r.token); } catch (err) { toast(err.message); }
  },
  myLink: () => showLink(me().name, getToken()),
  aiNew: async () => {
    const name = prompt('Wie heißt der Assistent?', 'Muse')?.trim();
    if (!name) return;
    try { const r = await mutate('/members', { method: 'POST', body: { name, role: 'assistant' } }); showAiKey(r.name || name, r.token); } catch (err) { toast(err.message); }
  },
  aiKey: async (el) => {
    const { id, name } = el.dataset;
    if (!confirm(`Neuen Schlüssel für ${name} erzeugen? Bisherige Zugänge von ${name} zu dieser Reise gelten dann nicht mehr.`)) return;
    try { const r = await mutate(`/members/${id}/link`, { method: 'POST' }); showAiKey(name, r.token); } catch (err) { toast(err.message); }
  },
  aiOff: async (el) => {
    if (!confirm(`${el.dataset.name} den Zugang nehmen? Eingetragene Orte bleiben.`)) return;
    try { await mutate(`/members/${el.dataset.id}`, { method: 'DELETE' }); toast('Zugang entfernt'); } catch (err) { toast(err.message); }
  },
  syncMaps: async (el) => {
    el.disabled = true; el.classList.add('busy');
    try { const r = await mutate('/maps/sync', { method: 'POST' }); toast(`${r.total} Orte gelesen, ${r.added} neu, ${r.updated} ergänzt`, 4000); }
    catch (err) { toast(err.message, 6000); }
    el.disabled = false; el.classList.remove('busy');
  },
  announce: () => {
    const sheet = openSheet(`<div class="sh-head"><h2>Nachricht an alle</h2><button class="icon" data-close aria-label="Schließen">${ICON.close}</button></div>
      <p class="hint">Kommt bei allen als Benachrichtigung an und steht oben auf Heute, zum Beispiel ein Treffpunkt.</p>
      <form class="form" data-ann><textarea name="text" rows="3" maxlength="300" placeholder="Treffpunkt 15 Uhr in der Hotel-Lobby" autofocus></textarea>
      <button class="btn primary big">${ICON.send}Schicken</button></form>`);
    sheet.querySelector('[data-ann]').addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = e.target.text.value.trim();
      if (!text) return;
      try { const r = await mutate('/announce', { method: 'POST', body: { text } }); closeSheet(); toast(r.sent ? `An ${r.sent} Geräte geschickt` : 'Gespeichert. Benachrichtigungen hat noch niemand eingeschaltet.'); } catch (err) { toast(err.message); }
    });
  },
  pickFromPool: (el) => pickFromPool(el.dataset.day),
  setHotel: () => {
    const sheet = openSheet(`<div class="sh-head"><h2>Unterkunft</h2><button class="icon" data-close aria-label="Schließen">${ICON.close}</button></div>
      <input class="search big" type="search" placeholder="Hotel oder Adresse suchen" autocomplete="off" autofocus data-q aria-label="Unterkunft suchen">
      <div class="results"></div>`, { tall: true });
    const input = sheet.querySelector('[data-q]'); const box = sheet.querySelector('.results');
    let results = [], have = [];
    liveSearch(input, box, (q, found, foot) => {
      results = found;
      // steht das Hotel schon in den Ideen? Dann ohne Suche übernehmen
      have = q.length > 1 ? matchPlaces(q).filter((p) => Number.isFinite(p.lat)).slice(0, 4) : [];
      box.innerHTML = (have.length ? `<p class="res-h">Schon bei euch</p>${have.map((p, i) => `<button class="res mine" data-have="${i}">${ICON.bed}<span><b>${esc(p.title)}</b><small>${esc(p.area)}</small></span></button>`).join('')}` : '') + found.map(resultHTML(ICON.bed)).join('') + foot;
    });
    box.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-i], [data-have]'); if (!b) return;
      const r = b.dataset.have ? have[Number(b.dataset.have)] : results[Number(b.dataset.i)];
      try { await mutate('/trip', { method: 'PATCH', body: { hotel: { name: r.title, lat: r.lat, lng: r.lng } } }); closeSheet(); toast('Unterkunft gespeichert'); } catch (err) { toast(err.message); }
    });
  },
  offlineSave: async (el) => {
    const box = el.closest('section');
    const prog = box.querySelector('.off-prog') || (() => { const d = document.createElement('div'); d.className = 'off-prog'; d.innerHTML = '<div class="meter"><i></i></div><small></small>'; el.before(d); return d; })();
    prog.hidden = false; el.disabled = true;
    const bar = prog.querySelector('i'), txt = prog.querySelector('small');
    try {
      const info = await saveOffline(({ done, total, phase }) => {
        bar.style.width = `${Math.round((done / total) * 100)}%`;
        txt.textContent = `${phase === 'map' ? 'Karte' : 'Fotos'}: ${done} von ${total}`;
      });
      toast(info.failed ? `Gespeichert, ${info.failed} Teile fehlten. Später nochmal versuchen.` : 'Alles gespeichert. Gute Fahrt!', 4000);
      window.dispatchEvent(new Event('rb:render'));
    } catch (err) { toast(err.message || 'Speichern hat nicht geklappt.', 4000); el.disabled = false; prog.hidden = true; }
  },
  googleOff: async () => { if (!confirm('Google-Schlüssel entfernen? Fotos, Bewertungen und Öffnungszeiten von Google verschwinden dann, eure eigenen Bilder bleiben.')) return; try { await mutate('/trip', { method: 'PATCH', body: { gkey: '' } }); } catch (err) { toast(err.message); } },
  delItem: async (el) => { if (!confirm('Eintrag entfernen?')) return; try { await mutate(`/items/${el.dataset.id}`, { method: 'DELETE' }); } catch (err) { toast(err.message); } },
  pushOn: async () => { try { await enablePush(); window.dispatchEvent(new Event('rb:render')); toast('Benachrichtigungen sind an'); } catch (e) { toast(e.message, 5000); } },
  pushOff: async () => { await disablePush(); window.dispatchEvent(new Event('rb:render')); },
  testPush: async () => {
    try {
      const r = await testPush();
      if (r.ok) toast('Ist unterwegs');
      else if (!r.devices) toast('Dieses Gerät ist nicht angemeldet. Bitte Benachrichtigungen aus- und wieder einschalten.', 5000);
      else toast(`Nicht angekommen (${r.results?.[0]?.status || '?'} ${r.results?.[0]?.detail || ''}). Bitte aus- und wieder einschalten.`, 6000);
    } catch (e) { toast(e.message); }
  },
});

// Ideen auswählen und auf einen Tag legen
function pickFromPool(day) {
  const list = pool().sort((a, b) => scoreOf(b) - scoreOf(a) || a.title.localeCompare(b.title, 'de'));
  const sheet = openSheet(`<div class="sh-head"><h2>Auf ${fmtShort(day)} legen</h2><button class="icon" data-close aria-label="Schließen">${ICON.close}</button></div>
    <input class="search" type="search" placeholder="Suchen …" data-q aria-label="Ideen durchsuchen">
    <div class="picklist">${list.map((p) => `<label class="sug" data-name="${esc((p.title + ' ' + p.area).toLowerCase())}"><input type="checkbox" value="${p.id}">${sticker(p.cat, 'sm')}<b>${esc(p.title)}</b>${avatars(heartsOf(p.id), 'xs')}</label>`).join('')}</div>
    <button class="btn primary big" data-ok>${ICON.check}Hinzufügen</button>`, { tall: true });
  sheet.querySelector('[data-q]').addEventListener('input', (e) => {
    const q = e.target.value.toLowerCase();
    sheet.querySelectorAll('.picklist label').forEach((l) => { l.hidden = q && !l.dataset.name.includes(q); });
  });
  sheet.querySelector('[data-ok]').addEventListener('click', async () => {
    const ids = [...sheet.querySelectorAll('input[type=checkbox]:checked')].map((c) => c.value);
    if (!ids.length) { closeSheet(); return; }
    const base = stopsOf(day).length;
    try { await mutate('/plan/apply', { method: 'POST', body: { moves: ids.map((id, i) => ({ id, day, time: '', ord: base + i + 1 })) } }); closeSheet(); toast(`${ids.length} Orte auf ${fmtShort(day)}`); } catch (e) { toast(e.message); }
  });
}

// Die Schnittstelle der App. Jede Person hat einen eigenen Einladungslink mit geheimem Schlüssel;
// die App schickt ihn als "Authorization: Bearer …" mit. Gespeichert ist nur sein Hash.
import { json, fail, sha256, rid, newToken, str, isDate, isTime, num, daysOf, addDays, localParts } from './util.js';
import { validCat, guessCat } from './cats.js';
import { draftPlan, SLOTS } from '../public/js/planner.js';
import { routerFor, ttOf } from '../public/js/transit/index.js';
import { makeRouter } from '../public/js/transit/router.js';
import { checkNet, withoutRoad } from '../public/js/transit/osm.js';
import { frameOf } from '../public/js/frame.js';
import { weatherFor, wetDays, weatherLoc } from './weather.js';
import { writeBlurbs, cleanBlurb } from './blurbs.js';
import { googleKey, validKeyFormat, testKey, fillPlaces, photoResponse, searchGoogle } from './google.js';
import { syncTrip, resolveUrl, importList, parseList, listIdFromUrl } from './maps.js';
import { locatePlaces, needsLocate, regionOut, searchExact } from './geo.js';
import { ask, askStream } from './ai.js';
import { norm } from '../public/js/geo.js';
import { MUST_MAX, LATER, weightOf } from '../public/js/votes.js';
import { GROUPS, ANY } from '../public/js/groups.js';
import { briefingFor } from './briefing.js';
import { validEndpoint, pushReady, pushToTrip, sendPushVerbose } from './push.js';

const COLORS = ['#C8F25A', '#FF8AD1', '#FF5B3A', '#2F4BFF', '#7A4DFF', '#0E6B47', '#FFB627', '#16B5C9'];
const MAX_FILE = 20 * 1024 * 1024;
const ITEM_KINDS = ['flight', 'stay', 'transport'];

async function body(request) {
  return request.json().catch(() => ({}));
}

// Assistenten (role "assistant") bearbeiten mit, sind aber keine Mitreisenden: nicht in der Bande, keine Herzen.
// Ihr Schlüssel (mcp_…) gilt nur für Anfragen, die mcp.js selbst stellt.
export const viaMcp = new WeakSet();
const newMcpToken = () => `mcp_${newToken()}`;

// Person und Reise mit einer einzigen Abfrage (jede Datenbank-Runde kostet Zeit)
const TRIP_COLS = ['id', 'name', 'dest', 'theme', 'start', 'end', 'tz', 'home_tz', 'maps_url', 'maps_synced_at', 'briefing_hour', 'last_briefing', 'created_at', 'hotel', 'gkey', 'region', 'voting', 'limits'];
const TRIP_JSON = `json_object(${TRIP_COLS.map((c) => `'${c}', t."${c}"`).join(', ')})`;
async function auth(request, env, ctx) {
  const h = request.headers.get('authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (token.length < 20 || token.startsWith('mcp_') !== viaMcp.has(request)) return null;
  const row = await env.DB.prepare(`SELECT m.*, ${TRIP_JSON} AS trip_json FROM members m JOIN trips t ON t.id = m.trip_id WHERE m.id = (SELECT id FROM members WHERE token_hash = ?1 UNION ALL SELECT member_id FROM member_tokens WHERE token_hash = ?1 LIMIT 1)`).bind(await sha256(token)).first();
  if (!row) return null;
  const { trip_json, ...me } = row;
  const trip = JSON.parse(trip_json);
  if (!me.last_seen || Date.now() - me.last_seen > 5 * 60e3) {
    const upd = env.DB.prepare('UPDATE members SET last_seen = ? WHERE id = ?').bind(Date.now(), me.id).run();
    if (ctx?.waitUntil) ctx.waitUntil(upd); else await upd;
  }
  return { me, trip };
}

const publicMember = (m) => ({ id: m.id, name: m.name, color: m.color, role: m.role, claimed: !!m.claimed, lastSeen: m.last_seen });

async function loadState(env, trip) {
  // alles in einer Datenbank-Runde
  const q = (sql) => env.DB.prepare(sql).bind(trip.id);
  const res = await env.DB.batch([
    q('SELECT * FROM members WHERE trip_id = ? ORDER BY created_at'),
    q('SELECT * FROM places WHERE trip_id = ? AND deleted = 0'),
    q('SELECT h.* FROM hearts h JOIN places p ON p.id = h.place_id WHERE p.trip_id = ?'),
    q('SELECT * FROM comments WHERE trip_id = ? ORDER BY created_at'),
    q('SELECT * FROM items WHERE trip_id = ? ORDER BY ord'),
    q('SELECT * FROM files WHERE trip_id = ?'),
    q('SELECT n.* FROM nopes n JOIN places p ON p.id = n.place_id WHERE p.trip_id = ?'),
    q('SELECT l.* FROM laters l JOIN places p ON p.id = l.place_id WHERE p.trip_id = ? ORDER BY l.at'),
    q('SELECT * FROM duels WHERE trip_id = ?'),
  ]);
  const [members, places, hearts, comments, items, files, nopes, laters, duels] = res.map((r) => r.results || []);
  const helpers = new Set(members.filter((m) => m.role === 'assistant').map((m) => m.id));
  return { members: members.filter((m) => !helpers.has(m.id)), assistants: members.filter((m) => helpers.has(m.id)), places, hearts: hearts.filter((h) => !helpers.has(h.member_id)), nopes: nopes.filter((h) => !helpers.has(h.member_id)), laters, duels, comments, items, files };
}

function tripOut(trip) {
  const { id, name, dest, theme, start, end, tz, home_tz, maps_url, maps_synced_at, briefing_hour } = trip;
  return { id, name, dest, theme, start, end, tz, homeTz: home_tz, mapsUrl: maps_url, mapsSyncedAt: maps_synced_at, briefingHour: briefing_hour, voting: trip.voting === 'stufen' ? 'stufen' : 'herz', days: daysOf(trip), hotel: safeJSON(trip.hotel || 'null', null), limits: safeJSON(trip.limits || '{}', {}), region: regionOut(trip), google: Boolean(trip.gkey || trip.genv) };
}

// google: ohne Schlüssel gehen keine Google-Daten an die App (Fotos laden dann nicht, Öffnungszeiten veralten).
// Sie bleiben gespeichert und sind mit einem neuen Schlüssel sofort wieder da.
const savedNet = async (env, trip) => safeJSON((await env.DB.prepare('SELECT net FROM nets WHERE trip_id = ?').bind(trip.id).first())?.net || 'null', null);
const PLANNING = ['day', 'slot', 'time', 'ord', 'booked', 'decision'];
const NO_PLANNING = 'Einplanen machen die Mitreisenden selbst. Neue Orte landen bei den Ideen.';
const NOT_YOURS = 'Ändern, bewerten und entfernen kannst du nur Orte, die du selbst eingetragen hast (in reise_ansehen mit von_dir).';
const ownsAi = (me, t) => me.role === 'member' && t?.role === 'assistant' && t.owner === me.id;
function placeOut(p, google, assistants = []) {
  return {
    id: p.id, title: p.title, area: p.area, cat: p.cat, note: p.note, lat: p.lat, lng: p.lng, approx: !!p.approx,
    slot: p.slot || null, url: p.url, image: p.image, imageCredit: safeJSON(p.image_credit || 'null', null), imageTried: !!p.image_tried, source: p.source, day: p.day, time: p.time, ord: p.ord, booked: !!p.booked, hours: p.hours, decision: p.decision || null,
    createdBy: p.created_by, createdAt: p.created_at, updatedAt: p.updated_at,
    g: google ? gOut(p) : null, gTried: !!p.gtried, blurb: p.blurb || null, blurbV: p.blurb_v || null,
    blurbBy: (p.blurb_by && assistants.find((a) => a.id === p.blurb_by)?.name) || null,
  };
}
function gOut(p) {
  const g = safeJSON(p.ginfo || 'null', null);
  if (!g) return null;
  return { rating: g.rating, n: g.n, hours: g.hours, web: g.web, maps: g.maps, type: g.type || undefined, photo: Boolean(g.photo), by: g.by, byUrl: g.byUrl, v: g.photo ? g.photo.slice(-8) : '' };
}
function itemOut(i) {
  return { id: i.id, kind: i.kind, title: i.title, note: i.note, data: safeJSON(i.data, {}), ord: i.ord };
}
const safeJSON = (s, d) => { try { return JSON.parse(s); } catch { return d; } };

const within = (promise, ms, fallback) => Promise.race([promise, new Promise((r) => setTimeout(() => r(fallback), ms))]);

// ---------- Anlegen einer Reise aus einer Importdatei ----------

export async function createTrip(env, data, now = Date.now()) {
  const t = data?.trip || {};
  if (!str(t.name)) throw new Error('Die Reise braucht einen Namen.');
  const tripId = rid();
  const stmts = [];
  stmts.push(env.DB.prepare(
    `INSERT INTO trips (id, name, dest, theme, start, end, tz, home_tz, maps_url, briefing_hour, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(tripId, str(t.name, 120), str(t.dest, 120), str(t.theme, 30) || 'stadt', isDate(t.start) ? t.start : null, isDate(t.end) ? t.end : null,
    str(t.tz, 60) || 'Europe/Berlin', str(t.homeTz, 60) || 'Europe/Berlin', str(t.mapsUrl, 500), Number.isInteger(t.briefingHour) ? t.briefingHour : 20, now));

  const members = Array.isArray(data.members) && data.members.length ? data.members : [{ key: 'ich', name: 'Ich', role: 'admin' }];
  const keyToId = new Map();
  const links = [];
  let i = 0;
  for (const m of members.slice(0, 30)) {
    const id = rid();
    const token = newToken();
    keyToId.set(m.key ?? m.name, id);
    const claimed = m.role === 'admin' || m.claimed === true ? 1 : 0;
    stmts.push(env.DB.prepare('INSERT INTO members (id, trip_id, name, color, role, token_hash, claimed, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, tripId, str(m.name, 40) || 'Gast', m.color || COLORS[i % COLORS.length], m.role === 'admin' ? 'admin' : 'member', await sha256(token), claimed, now + i));
    links.push({ id, name: str(m.name, 40), role: m.role === 'admin' ? 'admin' : 'member', token });
    i++;
  }
  let ord = 0;
  for (const p of (data.places || []).slice(0, 1000)) {
    const pid = rid();
    stmts.push(env.DB.prepare(
      `INSERT INTO places (id, trip_id, title, area, cat, note, lat, lng, approx, url, source, day, time, ord, booked, hours, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'import', ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(pid, tripId, str(p.title, 200) || 'Ort', str(p.area, 120), validCat(p.cat), str(p.note, 2000), num(p.lat), num(p.lng), p.approx ? 1 : 0, str(p.url, 500),
      isDate(p.day) ? p.day : null, isTime(p.time) ? p.time : '', ord++, p.booked ? 1 : 0, num(p.hours), keyToId.get(p.by) || null, now, now));
    for (const k of p.hearts || []) if (keyToId.has(k)) stmts.push(env.DB.prepare('INSERT OR IGNORE INTO hearts (place_id, member_id) VALUES (?, ?)').bind(pid, keyToId.get(k)));
  }
  ord = 0;
  for (const it of (data.items || []).slice(0, 1000)) {
    if (!ITEM_KINDS.includes(it.kind)) continue;
    stmts.push(env.DB.prepare('INSERT INTO items (id, trip_id, kind, title, note, data, ord, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(rid(), tripId, it.kind, str(it.title, 300) || 'Eintrag', str(it.note, 2000), JSON.stringify(it.data || {}).slice(0, 4000), ord++, now));
  }
  for (let k = 0; k < stmts.length; k += 50) await env.DB.batch(stmts.slice(k, k + 50));
  return { tripId, links };
}

// ---------- Google-Maps-Link eines einzelnen Ortes auslesen ----------

export function parsePlaceUrl(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!/google\.[a-z.]+$|goo\.gl$/.test(u.hostname)) return null;
  const s = decodeURIComponent(u.pathname + u.search + u.hash);
  const out = {};
  const name = s.match(/\/place\/([^/@]+)/);
  if (name) out.title = name[1].replace(/\+/g, ' ').trim();
  const precise = s.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);
  const at = s.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
  const c = precise || at;
  if (c) { out.lat = Number(c[1]); out.lng = Number(c[2]); }
  const q = u.searchParams.get('q') || u.searchParams.get('query');
  if (q) {
    const ll = q.match(/^(-?\d+\.\d+),\s*(-?\d+\.\d+)$/);
    if (ll) { out.lat = Number(ll[1]); out.lng = Number(ll[2]); } else if (!out.title) out.title = q.replace(/\+/g, ' ');
  }
  return out.title || out.lat ? out : null;
}

// ---------- Router ----------

export async function handleApi(request, env, url, ctx) {
  let m0;
  const path = url.pathname.replace(/^\/api/, '');
  const method = request.method;

  let gm;
  if ((gm = path.match(/^\/gphoto\/([a-z0-9]{8,20})$/)) && method === 'GET') {
    const row = await env.DB.prepare('SELECT p.id, p.gplace, p.ginfo, t.gkey FROM places p JOIN trips t ON t.id = p.trip_id WHERE p.id = ? AND p.deleted = 0').bind(gm[1]).first();
    if (!row) return new Response('', { status: 404 });
    return photoResponse(env, ctx, row);
  }
  if (path === '/status' && method === 'GET') {
    const any = await env.DB.prepare('SELECT COUNT(*) AS n FROM trips').first();
    return json({ setup: any.n > 0, push: pushReady(env), vapid: env.VAPID_PUBLIC || null, ai: Boolean(env.AI) });
  }

  // Erste Reise anlegen: nur solange noch keine existiert, oder mit SETUP_KEY
  if (path === '/setup' && method === 'POST') {
    const any = await env.DB.prepare('SELECT COUNT(*) AS n FROM trips').first();
    const key = request.headers.get('x-setup-key') || '';
    if (any.n > 0 && !(env.SETUP_KEY && key === env.SETUP_KEY)) return fail(403, 'Es gibt schon eine Reise. Neue Reisen legt die Reiseleitung in der App an.');
    const data = await body(request);
    try { return json(await createTrip(env, data)); } catch (e) { return fail(400, e.message); }
  }

  // Einladung ansehen und annehmen (ohne Anmeldung, nur mit Code)
  if ((m0 = path.match(/^\/invite\/([a-z0-9]{8,40})$/)) && method === 'GET') {
    const inv = await validInvite(env, m0[1]);
    if (!inv) return fail(404, 'Diese Einladung ist abgelaufen oder schon benutzt. Frag nach einer neuen.');
    const trip = await env.DB.prepare('SELECT * FROM trips WHERE id = ?').bind(inv.trip_id).first();
    const by = inv.created_by ? await env.DB.prepare('SELECT name FROM members WHERE id = ?').bind(inv.created_by).first() : null;
    const { results: seats } = await env.DB.prepare('SELECT id, name, color FROM members WHERE trip_id = ? AND claimed = 0 ORDER BY created_at').bind(trip.id).all();
    return json({ trip: { id: trip.id, name: trip.name, dest: trip.dest, theme: trip.theme, start: trip.start, end: trip.end }, by: by?.name || '', seats });
  }
  if (path === '/join' && method === 'POST') {
    const b = await body(request);
    const inv = await validInvite(env, str(b.code, 40));
    if (!inv) return fail(404, 'Diese Einladung ist abgelaufen oder schon benutzt. Frag nach einer neuen.');
    const token = newToken();
    const now = Date.now();
    let memberId;
    // Den Namen gibt es schon: nicht noch einmal anlegen, sondern nachfragen (b.same: ja, das bin ich)
    const name = str(b.name, 40);
    const { results: there } = await env.DB.prepare("SELECT id, name, role, claimed FROM members WHERE trip_id = ? ORDER BY created_at").bind(inv.trip_id).all();
    // KI-Assistenten kommen nur über den KI-Zugang (MCP) rein, nie als Mitreisende
    const ai = there.find((x) => x.role === 'assistant' && (x.id === b.same || x.id === b.seat || (norm(name) && norm(x.name) === norm(name))));
    if (ai) return json({ error: `${ai.name} ist hier als KI-Assistent eingetragen und tritt nicht als Person bei. Bitte den KI-Zugang (MCP) mit dem Schlüssel von der Reiseleitung benutzen: ${url.origin}/mcp` }, 409);
    const twin = b.seat ? null : there.find((x) => (b.same ? x.id === b.same && x.claimed : norm(name) && norm(x.name) === norm(name)));
    if (twin?.role === 'admin') return json({ error: `${twin.name} leitet die Reise. Bist du das, öffne auf deinem anderen Gerät Infos und dort "Auf anderem Gerät öffnen". Sonst nimm bitte einen anderen Namen.` }, 409);
    if (twin?.claimed && !b.same) return json({ error: `${twin.name} ist schon dabei. Lade die Seite neu und versuch es noch mal, oder nimm einen anderen Namen.`, same: { id: twin.id, name: twin.name } }, 409);
    if (b.same && !twin) return fail(404, 'Diese Person gibt es hier nicht.');
    if (twin?.claimed) {
      memberId = twin.id;
      await env.DB.prepare('INSERT INTO member_tokens (token_hash, member_id, created_at) VALUES (?, ?, ?)').bind(await sha256(token), memberId, now).run();
    } else if (b.seat || twin) {
      const seat = await env.DB.prepare('SELECT id FROM members WHERE id = ? AND trip_id = ? AND claimed = 0').bind(twin?.id || str(b.seat, 40), inv.trip_id).first();
      if (!seat) return fail(409, 'Dieser Platz ist schon vergeben.');
      memberId = seat.id;
      await env.DB.prepare('UPDATE members SET token_hash = ?, claimed = 1, last_seen = ? WHERE id = ?').bind(await sha256(token), now, memberId).run();
    } else {
      if (!name) return fail(400, 'Wie heißt du?');
      const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM members WHERE trip_id = ?').bind(inv.trip_id).first();
      if (count.n >= 30) return fail(400, 'Die Reise ist voll.');
      memberId = rid();
      await env.DB.prepare('INSERT INTO members (id, trip_id, name, color, role, token_hash, claimed, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)')
        .bind(memberId, inv.trip_id, name, COLORS[count.n % COLORS.length], 'member', await sha256(token), now, now).run();
    }
    if (inv.uses_left !== null) await env.DB.prepare('UPDATE invites SET uses_left = uses_left - 1 WHERE code_hash = ?').bind(inv.code_hash).run();
    return json({ token, tripId: inv.trip_id });
  }

  // Automatischer Abgleich: die GitHub-Aktion schickt die rohe Google-Antwort (Schlüssel SYNC_KEY)
  if (path === '/maps/import' && method === 'POST') {
    if (!env.SYNC_KEY || request.headers.get('x-sync-key') !== env.SYNC_KEY) return fail(403, 'Kein Zugriff.');
    const listId = str(url.searchParams.get('list'), 80);
    const text = await request.text();
    let parsed;
    try { parsed = parseList(JSON.parse(text.replace(/^\)\]\}'\s*/, ''))); } catch { return fail(400, 'Die Antwort von Google ließ sich nicht lesen.'); }
    const { results: trips } = await env.DB.prepare("SELECT * FROM trips WHERE maps_url != ''").all();
    const targets = trips.filter((t) => listIdFromUrl(t.maps_url) === listId);
    const out = [];
    for (const t of targets) out.push({ trip: t.name, ...(await importList(env, t, parsed)) });
    // neue Orte gleich mit Google-Daten versorgen
    for (const t of targets) if (googleKey(env, t)) ctx?.waitUntil?.(fillPlaces(env, t, { limit: 20 }).catch(() => {}));
    return json({ ok: true, places: parsed.places.length, trips: out });
  }

  const session = await auth(request, env, ctx);
  if (!session) return fail(401, 'Dieser Link ist nicht mehr gültig.');
  const { me, trip } = session;
  if (env.GOOGLE_PLACES_KEY) trip.genv = true;
  const isAdmin = me.role === 'admin';
  // Assistenten von Mitreisenden sind Ideengeber: nur eigene Orte, kein Tagesplan. So kommen sich mehrere nicht in die Quere.
  const light = me.role === 'assistant' && Boolean(me.owner) && (await env.DB.prepare('SELECT role FROM members WHERE id = ?').bind(me.owner).first())?.role !== 'admin';
  const now = Date.now();
  let m;

  if (path === '/trip' && method === 'GET') {
    const s = await loadState(env, trip);
    // Orte ohne Lage im Hintergrund nachschlagen, sie kommen mit einem der nächsten Abrufe
    const locating = needsLocate(trip, s.places);
    if (locating) ctx?.waitUntil?.(locatePlaces(env, trip).catch((e) => console.error('geo', e)));
    return json({
      ...(locating ? { locating } : {}),
      me: publicMember(me), trip: tripOut(trip),
      members: s.members.map(publicMember),
      // den eigenen Assistenten verwaltet jeder selbst, die Reiseleitung sieht alle
      assistants: me.role === 'assistant' ? [] : s.assistants.filter((a) => isAdmin || a.owner === me.id).map((a) => ({ ...publicMember(a), owner: a.owner || null, light: Boolean(a.owner) && s.members.find((x) => x.id === a.owner)?.role !== 'admin' })),
      places: s.places.map((p) => placeOut(p, Boolean(googleKey(env, trip)), s.assistants)),
      hearts: s.hearts.map((h) => [h.place_id, h.member_id, h.level]),
      nopes: s.nopes.map((h) => [h.place_id, h.member_id]),
      laters: s.laters.filter((h) => h.member_id === me.id).map((h) => h.place_id), // geht nur einen selbst etwas an
      duels: s.duels.map((x) => [x.kind, x.member_id, safeJSON(x.ranks, [])]),
      comments: s.comments.map((c) => ({ id: c.id, target: c.target, by: c.member_id, body: c.body, file: c.file_id, at: c.created_at, ai: s.assistants.find((a) => a.id === c.member_id)?.name })),
      items: s.items.map(itemOut),
      files: Object.fromEntries(s.files.map((f) => [f.id, { name: f.name, type: f.type, size: f.size, by: f.member_id }])),
    });
  }

  if (path === '/trip' && method === 'PATCH') {
    if (!isAdmin) return fail(403, 'Nur die Reiseleitung kann das ändern.');
    const b = await body(request);
    const f = {};
    if ('name' in b) f.name = str(b.name, 120) || trip.name;
    if ('dest' in b) {
      f.dest = str(b.dest, 120);
      // neues Ziel: Orte ohne Lage nochmal nachschlagen
      if (f.dest !== trip.dest) await env.DB.prepare('UPDATE places SET geo_tried = 0 WHERE trip_id = ? AND lat IS NULL').bind(trip.id).run();
    }
    if ('theme' in b) f.theme = str(b.theme, 30) || 'stadt';
    if ('start' in b && isDate(b.start)) f.start = b.start;
    if ('end' in b && isDate(b.end)) f.end = b.end;
    if ('tz' in b) f.tz = str(b.tz, 60) || trip.tz;
    if (['stufen', 'herz'].includes(b.voting)) f.voting = b.voting;
    if ('mapsUrl' in b) f.maps_url = str(b.mapsUrl, 500);
    if ('briefingHour' in b && Number.isInteger(b.briefingHour) && b.briefingHour >= 0 && b.briefingHour <= 23) f.briefing_hour = b.briefingHour;
    if ('gkey' in b) {
      const k = String(b.gkey || '').trim();
      if (k && !validKeyFormat(k)) return fail(400, 'Das sieht nicht nach einem Google-API-Schlüssel aus (beginnt mit AIza).');
      if (k) { try { await testKey(k); } catch (e) { return fail(400, `Google lehnt den Schlüssel ab: ${e.message}`); } }
      f.gkey = k || null;
      if (k) await env.DB.prepare('UPDATE places SET gtried = 0 WHERE trip_id = ? AND gplace IS NULL').bind(trip.id).run();
    }
    if ('hotel' in b) f.hotel = b.hotel && num(b.hotel.lat) !== null && num(b.hotel.lng) !== null ? JSON.stringify({ name: str(b.hotel.name, 120) || 'Unterkunft', lat: num(b.hotel.lat), lng: num(b.hotel.lng) }) : null;
    const keys = Object.keys(f);
    if (keys.length) await env.DB.prepare(`UPDATE trips SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...keys.map((k) => f[k]), trip.id).run();
    return json({ ok: true });
  }

  // --- Ähnliche Orte: eigene Reihenfolge aus dem Duell, gemeinsame Grenze je Gruppe ---
  if ((m = path.match(/^\/(duels|limits)\/([a-z]+)$/)) && method === 'PUT') {
    if (me.role === 'assistant') return fail(403, 'Abstimmen können nur Mitreisende.');
    const [, what, kind] = m, b = await body(request);
    if (!Object.hasOwn(GROUPS, kind)) return fail(404, 'Diese Gruppe gibt es nicht.');
    if (what === 'limits') {
      if (![1, 2, 3, ANY].includes(b.n)) return fail(400, 'Diese Grenze gibt es nicht.');
      await env.DB.prepare("UPDATE trips SET limits = json_set(coalesce(limits, '{}'), ?, ?) WHERE id = ?").bind(`$.${kind}`, b.n, trip.id).run();
      return json({ ok: true });
    }
    const ranks = Array.isArray(b.ranks) ? [...new Set(b.ranks)] : [];
    if (!ranks.length || ranks.length > 20 || !ranks.every((x) => /^[a-z0-9]{1,40}$/.test(x))) return fail(400, 'Diese Reihenfolge geht nicht.');
    await env.DB.prepare('INSERT INTO duels (trip_id, kind, member_id, ranks, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (trip_id, kind, member_id) DO UPDATE SET ranks = excluded.ranks, at = excluded.at').bind(trip.id, kind, me.id, JSON.stringify(ranks), now).run();
    return json({ ok: true });
  }

  // --- Bewertungen von Assistenten: Urteil und Kurzinfo, stehen direkt auf den Karten ---
  if (path === '/blurbs' && method === 'POST') {
    if (me.role !== 'assistant') return fail(403, 'Das ist nur für KI-Assistenten.');
    const { list } = await body(request);
    if (!Array.isArray(list) || !list.length || list.length > 40) return fail(400, 'Bitte 1 bis 40 Orte angeben.');
    if (light) {
      const { results } = await env.DB.prepare('SELECT id FROM places WHERE trip_id = ? AND created_by = ? AND deleted = 0').bind(trip.id, me.id).all();
      if (list.some((x) => !results.some((p) => p.id === x.id))) return fail(403, NOT_YOURS);
    }
    await env.DB.batch(list.map((x) => env.DB.prepare('UPDATE places SET blurb = ?, blurb_v = ?, blurb_by = ? WHERE id = ? AND trip_id = ? AND deleted = 0')
      .bind(cleanBlurb(str(x.text, 200)), ['top', 'ok', 'meh'].includes(x.verdict) ? x.verdict : 'ok', me.id, str(x.id, 40), trip.id)));
    return json({ ok: true });
  }
  if (path === '/mcp-check') return json({ ok: true, light });

  if (path === '/me' && method === 'PATCH') {
    const b = await body(request);
    const name = str(b.name, 40) || me.name;
    const color = /^#[0-9a-fA-F]{6}$/.test(b.color || '') ? b.color : me.color;
    await env.DB.prepare('UPDATE members SET name = ?, color = ? WHERE id = ?').bind(name, color, me.id).run();
    return json({ ok: true });
  }

  // --- Orte ---
  if (path === '/places' && method === 'POST') {
    const b = await body(request);
    if (light && PLANNING.some((k) => k in b)) return fail(403, NO_PLANNING);
    let info = {};
    if (b.link) {
      let link = str(b.link, 1000);
      try { link = await resolveUrl(link); } catch { /* Kurzlink nicht auflösbar, weiter mit Original */ }
      info = parsePlaceUrl(link) || {};
      if (!info.title && !b.title) return fail(400, 'Aus dem Link ließ sich kein Ort lesen. Gib den Namen bitte von Hand ein.');
      info.url = link;
    }
    const title = str(b.title || info.title, 200);
    if (!title) return fail(400, 'Der Ort braucht einen Namen.');
    const id = rid();
    await env.DB.prepare(
      `INSERT INTO places (id, trip_id, title, area, cat, note, lat, lng, approx, url, source, day, time, ord, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(id, trip.id, title, str(b.area, 120), b.cat ? validCat(b.cat) : guessCat(title + ' ' + (b.note || '')), str(b.note, 2000), num(b.lat ?? info.lat), num(b.lng ?? info.lng),
      str(info.url || b.url, 1000), b.link ? 'link' : 'manual', isDate(b.day) ? b.day : null, isTime(b.time) ? b.time : '', now, me.id, now, now).run();
    if (SLOTS.includes(b.slot) && isDate(b.day)) await env.DB.prepare('UPDATE places SET slot = ? WHERE id = ?').bind(b.slot, id).run();
    if (typeof b.gplace === 'string' && /^[A-Za-z0-9_-]{10,300}$/.test(b.gplace)) await env.DB.prepare('UPDATE places SET gplace = ? WHERE id = ?').bind(b.gplace, id).run();
    if (me.role !== 'assistant') await env.DB.prepare('INSERT OR IGNORE INTO hearts (place_id, member_id) VALUES (?, ?)').bind(id, me.id).run();
    // Google-Daten und danach gleich die Kurzinfo, damit der Ort sofort in die richtige Gruppe kommt. Assistenten schreiben ihre selbst.
    ctx?.waitUntil?.((async () => {
      if (googleKey(env, trip)) await fillPlaces(env, trip, { ids: [id], limit: 1 }).catch(() => {});
      if (me.role !== 'assistant') await writeBlurbs(env, { ids: [id], limit: 1 }).catch(() => {});
    })());
    return json({ id });
  }

  if ((m = path.match(/^\/places\/([a-z0-9]+)$/))) {
    const p = await env.DB.prepare('SELECT * FROM places WHERE id = ? AND trip_id = ? AND deleted = 0').bind(m[1], trip.id).first();
    if (!p) return fail(404, 'Ort nicht gefunden.');
    if (light && p.created_by !== me.id) return fail(403, NOT_YOURS);
    if (method === 'PATCH') {
      const b = await body(request);
      if (light && PLANNING.some((k) => k in b)) return fail(403, NO_PLANNING);
      const f = {};
      if ('title' in b) f.title = str(b.title, 200) || p.title;
      if ('area' in b) f.area = str(b.area, 120);
      if ('cat' in b) f.cat = validCat(b.cat);
      if ('note' in b) f.note = str(b.note, 2000);
      if ('day' in b) { f.day = isDate(b.day) ? b.day : null; if (!f.day) f.slot = null; }
      if ('slot' in b) f.slot = SLOTS.includes(b.slot) ? b.slot : null;
      if ('time' in b && isTime(b.time)) f.time = b.time;
      if ('ord' in b && num(b.ord) !== null) f.ord = num(b.ord);
      if ('booked' in b) f.booked = b.booked ? 1 : 0;
      if ('hours' in b) f.hours = num(b.hours);
      if ('decision' in b) f.decision = ['ja', 'getrennt', 'lassen'].includes(b.decision) ? b.decision : null;
      if ('url' in b) f.url = str(b.url, 1000);
      if ('image' in b) {
        const img = str(b.image, 1000);
        if (img && !/^https:\/\//.test(img) && !/^file:[a-z0-9]+$/.test(img)) return fail(400, 'Das Bild braucht einen https-Link.');
        const c = b.imageCredit && typeof b.imageCredit === 'object' ? { t: str(b.imageCredit.t, 80), l: /^https:\/\//.test(b.imageCredit.l || '') ? str(b.imageCredit.l, 500) : undefined } : null;
        f.image = img;
        f.image_credit = img.startsWith('file:') ? JSON.stringify({ t: `Foto von ${me.name}` }) : img ? JSON.stringify(c || { t: new URL(img).hostname }) : '';
        f.image_tried = 1;
      }
      if ('imageTried' in b) f.image_tried = b.imageTried ? 1 : 0;
      if ('lat' in b && 'lng' in b) { f.lat = num(b.lat); f.lng = num(b.lng); f.approx = 0; }
      // neuer Name oder neue Gegend: nochmal nachschlagen (geo.js)
      if (p.lat === null && ((f.title ?? p.title) !== p.title || (f.area ?? p.area) !== p.area)) f.geo_tried = 0;
      f.updated_at = now;
      const keys = Object.keys(f);
      await env.DB.prepare(`UPDATE places SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...keys.map((k) => f[k]), p.id).run();
      return json({ ok: true });
    }
    if (method === 'DELETE') {
      if (light && p.day) return fail(403, 'Der Ort ist schon eingeplant, entfernen können ihn nur die Mitreisenden.');
      await env.DB.prepare('UPDATE places SET deleted = 1, updated_at = ? WHERE id = ?').bind(now, p.id).run();
      return json({ ok: true });
    }
  }

  if ((m = path.match(/^\/places\/([a-z0-9]+)\/heart$/)) && method === 'POST') {
    // umschalten mit höchstens zwei Abfragen
    const removed = await env.DB.prepare('DELETE FROM hearts WHERE place_id = ? AND member_id = ? AND place_id IN (SELECT id FROM places WHERE trip_id = ?) RETURNING place_id').bind(m[1], me.id, trip.id).first();
    if (removed) return json({ hearted: false });
    const added = await env.DB.prepare('INSERT OR IGNORE INTO hearts (place_id, member_id) SELECT id, ? FROM places WHERE id = ? AND trip_id = ? RETURNING place_id').bind(me.id, m[1], trip.id).first();
    if (!added) return fail(404, 'Ort nicht gefunden.');
    await env.DB.batch(['nopes', 'laters'].map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE place_id = ? AND member_id = ?`).bind(m[1], me.id)));
    return json({ hearted: true });
  }

  // --- Abstimmung in drei Stufen: 2 Unbedingt, 1 Wär schön, -1 Ohne mich, 0 zurücknehmen, LATER nur merken ---
  if ((m = path.match(/^\/places\/([a-z0-9]+)\/vote$/)) && method === 'POST') {
    if (me.role === 'assistant') return fail(403, 'Abstimmen können nur Mitreisende.');
    const { vote } = await body(request);
    if (![2, 1, 0, -1, LATER].includes(vote)) return fail(400, 'Diese Stimme gibt es nicht.');
    const p = await env.DB.prepare('SELECT id FROM places WHERE id = ? AND trip_id = ? AND deleted = 0').bind(m[1], trip.id).first();
    if (!p) return fail(404, 'Ort nicht gefunden.');
    if (vote === 2) {
      const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM hearts h JOIN places p ON p.id = h.place_id WHERE h.member_id = ? AND h.level = 2 AND h.place_id <> ? AND p.trip_id = ? AND p.deleted = 0').bind(me.id, p.id, trip.id).first();
      if (n >= MUST_MAX) return json({ error: `Du hast schon ${MUST_MAX} Mal "Unbedingt" vergeben.`, full: true }, 409);
    }
    const run = (sql, ...x) => env.DB.prepare(sql).bind(...x);
    await env.DB.batch([
      run('DELETE FROM hearts WHERE place_id = ? AND member_id = ?', p.id, me.id),
      run('DELETE FROM nopes WHERE place_id = ? AND member_id = ?', p.id, me.id),
      run('DELETE FROM laters WHERE place_id = ? AND member_id = ?', p.id, me.id),
      ...(vote > 0 ? [run('INSERT INTO hearts (place_id, member_id, level) VALUES (?, ?, ?)', p.id, me.id, vote)] : []),
      ...(vote < 0 ? [run('INSERT INTO nopes (place_id, member_id) VALUES (?, ?)', p.id, me.id)] : []),
      ...(vote === LATER ? [run('INSERT INTO laters (place_id, member_id, at) VALUES (?, ?, ?)', p.id, me.id, Date.now())] : []),
      run('UPDATE places SET decision = NULL WHERE id = ?', p.id), // neue Stimme, neu entscheiden
    ]);
    return json({ ok: true });
  }

  // --- Kurzinfos von Hand anstoßen (Reiseleitung), sonst läuft das einmal am Tag ---
  if (path === '/blurbs/run' && method === 'POST') {
    if (!isAdmin) return fail(403, 'Nur die Reiseleitung kann das.');
    const debug = url.searchParams.get('debug') ? [] : null;
    return json({ ...(await writeBlurbs(env, { limit: 18, tripId: trip.id, debug })), ...(debug ? { debug } : {}) });
  }

  // --- Google: Daten nachholen, Suche ---
  if (path === '/google/fill' && method === 'POST') {
    if (!googleKey(env, trip)) return fail(400, 'Noch kein Google-Schlüssel eingetragen.');
    return json(await fillPlaces(env, trip, { limit: 12 }));
  }
  if (path === '/google/search' && method === 'GET') {
    const key = googleKey(env, trip);
    if (!key) return fail(400, 'Noch kein Google-Schlüssel eingetragen.');
    const q = str(url.searchParams.get('q'), 120);
    if (q.length < 2) return json({ results: [] });
    const lat = num(url.searchParams.get('lat')), lng = num(url.searchParams.get('lng'));
    try { return json({ results: await searchGoogle(env, key, q, lat !== null && lng !== null ? { lat, lng } : null) }); }
    catch (e) { return fail(502, `Google-Suche: ${e.message}`); }
  }

  // --- Ortssuche auf Knopfdruck (nicht beim Tippen aufrufen, siehe geo.js) ---
  if (path === '/search' && method === 'GET') {
    const q = str(url.searchParams.get('q'), 120);
    if (q.length < 2) return json({ results: [] });
    try { return json({ results: await searchExact(env, trip, q) }); }
    catch (e) { console.error('search', e.message); return fail(502, 'Die Suche ist gerade nicht erreichbar.'); }
  }

  // --- Wetter je Reisetag ---
  if (path === '/weather' && method === 'GET') {
    const places = (await env.DB.prepare('SELECT lat, lng FROM places WHERE trip_id = ? AND deleted = 0 AND lat IS NOT NULL LIMIT 200').bind(trip.id).all()).results;
    return json({ days: await weatherFor(env, trip, weatherLoc(trip, places)).catch(() => ({})) });
  }

  // --- Streckennetz: baut ein Handy aus OpenStreetMap (public/js/transit/auto.js), hier liegt es für alle ---
  if (path === '/transit' && method === 'GET') return json({ net: await savedNet(env, trip) });
  if (path === '/transit' && method === 'PUT') {
    if (Number(request.headers.get('content-length') || 0) > 1.8e6) return fail(413, 'Das Netz ist zu groß.');
    const net = checkNet(await body(request));
    if (!net) return fail(400, 'Das Netz ist unvollständig.');
    await env.DB.prepare('INSERT INTO nets (trip_id, net, at) VALUES (?, ?, ?) ON CONFLICT(trip_id) DO UPDATE SET net = excluded.net, at = excluded.at').bind(trip.id, JSON.stringify(net), now).run();
    return json({ ok: true });
  }

  // --- Tagesgerüst und Vorschläge (die App rechnet inzwischen selbst, siehe public/js/draft.js) ---
  if (path === '/plan/draft' && method === 'POST') {
    const s = await loadState(env, trip);
    const hc = new Map();
    s.hearts.forEach((h) => hc.set(h.place_id, (hc.get(h.place_id) || 0) + 1));
    let places = s.places;
    if (trip.voting === 'stufen') {
      // was ihr machen wollt zuerst, Abgelehntes und Strittiges gar nicht vorschlagen
      const ids = s.members.map((x) => x.id), votes = new Map(s.places.map((p) => [p.id, new Map()]));
      s.hearts.forEach((h) => votes.get(h.place_id)?.set(h.member_id, h.level));
      s.nopes.forEach((h) => votes.get(h.place_id)?.set(h.member_id, -1));
      places = s.places.filter((p) => { const w = weightOf(votes.get(p.id), ids, p.decision); hc.set(p.id, w || 0); return p.day || w !== null; });
    }
    const days = daysOf(trip);
    const b = await body(request);
    const home = safeJSON(trip.hotel || 'null', null);
    const [router, wx] = await Promise.all([routerFor([home, ...s.places]).then(async (r) => { const n = r ? null : await savedNet(env, trip).catch(() => null); const rail = n && withoutRoad(n); return r || (rail?.edges.length ? makeRouter(rail) : null); }), within(weatherFor(env, trip, weatherLoc(trip, s.places)).catch(() => ({})), 1500, {})]);
    const frame = frameOf(trip, s.items.map(itemOut));
    const draft = draftPlan(places.map((p) => ({ ...p, hearts: hc.get(p.id) || 0, g: trip.gkey ? safeJSON(p.ginfo || 'null', null) : null })), days, { start: trip.start, end: trip.end, home, tt: ttOf(router), frame, wet: wetDays(wx), replan: b.replan === true, today: new Date().toLocaleDateString('sv-SE', { timeZone: trip.tz || 'UTC' }) });
    if (Array.isArray(b.days)) for (const d of Object.keys(draft)) if (!b.days.includes(d)) delete draft[d];
    return json({ draft });
  }
  if (path === '/plan/apply' && method === 'POST') {
    const b = await body(request);
    const moves = Array.isArray(b.moves) ? b.moves.slice(0, 200) : [];
    // day: null legt einen Ort zurück zu den Ideen (nur, was nicht gebucht ist)
    const back = moves.filter((x) => x.day === null).map((x) => env.DB.prepare("UPDATE places SET day = NULL, slot = NULL, time = '', updated_at = ? WHERE id = ? AND trip_id = ? AND booked = 0").bind(now, x.id, trip.id));
    const stmts = moves.filter((x) => isDate(x.day) && isTime(x.time || '')).map((x) =>
      env.DB.prepare('UPDATE places SET day = ?, slot = ?, time = ?, ord = ?, updated_at = ? WHERE id = ? AND trip_id = ?')
        .bind(x.day, SLOTS.includes(x.slot) ? x.slot : null, x.time || '', num(x.ord) ?? now, now, x.id, trip.id)).concat(back);
    for (let k = 0; k < stmts.length; k += 50) await env.DB.batch(stmts.slice(k, k + 50));
    return json({ ok: true, applied: stmts.length });
  }

  // --- Kommentare ---
  if (path === '/comments' && method === 'POST') {
    const b = await body(request);
    const target = str(b.target, 80);
    if (!/^(place:[a-z0-9]+|day:\d{4}-\d{2}-\d{2}|trip)$/.test(target)) return fail(400, 'Unbekanntes Ziel.');
    const text = str(b.body, 4000);
    const fileId = b.file && /^[a-z0-9]+$/.test(b.file) ? b.file : null;
    if (!text && !fileId) return fail(400, 'Leerer Kommentar.');
    const id = rid();
    await env.DB.prepare('INSERT INTO comments (id, trip_id, target, member_id, body, file_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id, trip.id, target, me.id, text, fileId, now).run();
    // Die anderen bekommen eine Benachrichtigung (gleiche Unterhaltung ersetzt die vorige auf dem Gerät)
    let where = 'an alle', link = '/#/heute';
    if (target.startsWith('place:')) {
      const pl = await env.DB.prepare('SELECT title FROM places WHERE id = ?').bind(target.slice(6)).first();
      where = pl ? `zu ${pl.title}` : ''; link = '/#/ideen';
    } else if (target.startsWith('day:')) {
      const d = new Date(target.slice(4) + 'T12:00:00Z');
      where = `zu ${['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][d.getUTCDay()]} ${d.getUTCDate()}.${d.getUTCMonth() + 1}.`; link = '/#/plan';
    }
    const send = pushToTrip(env, trip.id, { title: `${me.name} ${where}`.trim(), body: text ? text.slice(0, 180) : 'hat ein Foto geteilt', tag: `c-${target}`, url: link }, { exceptMember: me.id });
    if (ctx?.waitUntil) ctx.waitUntil(send.catch(() => {})); else await send.catch(() => {});
    return json({ id });
  }
  if ((m = path.match(/^\/comments\/([a-z0-9]+)$/)) && method === 'DELETE') {
    const c = await env.DB.prepare('SELECT * FROM comments WHERE id = ? AND trip_id = ?').bind(m[1], trip.id).first();
    if (!c) return fail(404, 'Kommentar nicht gefunden.');
    if (c.member_id !== me.id && !isAdmin) return fail(403, 'Nur eigene Kommentare lassen sich löschen.');
    await env.DB.prepare('DELETE FROM comments WHERE id = ?').bind(c.id).run();
    if (c.file_id) { await env.FILES.delete(`file:${c.file_id}`); await env.DB.prepare('DELETE FROM files WHERE id = ?').bind(c.file_id).run(); }
    return json({ ok: true });
  }

  // --- Dateien (Fotos, PDFs, Tickets) ---
  if (path === '/files' && method === 'POST') {
    const size = Number(request.headers.get('content-length') || 0);
    if (size > MAX_FILE) return fail(413, 'Die Datei ist zu groß (höchstens 20 MB).');
    const buf = await request.arrayBuffer();
    if (!buf.byteLength || buf.byteLength > MAX_FILE) return fail(413, 'Die Datei ist leer oder zu groß (höchstens 20 MB).');
    const type = str(request.headers.get('content-type'), 100) || 'application/octet-stream';
    const name = str(decodeURIComponent(request.headers.get('x-name') || 'Datei'), 200);
    const id = rid(16);
    await env.FILES.put(`file:${id}`, buf, { metadata: { type } });
    await env.DB.prepare('INSERT INTO files (id, trip_id, member_id, name, type, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id, trip.id, me.id, name, type, buf.byteLength, now).run();
    return json({ id, name, type, size: buf.byteLength });
  }
  if ((m = path.match(/^\/files\/([a-z0-9]+)$/)) && method === 'GET') {
    const f = await env.DB.prepare('SELECT * FROM files WHERE id = ? AND trip_id = ?').bind(m[1], trip.id).first();
    if (!f) return fail(404, 'Datei nicht gefunden.');
    const data = await env.FILES.get(`file:${f.id}`, 'arrayBuffer');
    if (!data) return fail(404, 'Datei nicht gefunden.');
    return new Response(data, { headers: { 'content-type': f.type, 'cache-control': 'private, max-age=86400', 'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(f.name)}` } });
  }

  // --- Reise-Infos: Flüge, Unterkunft, Anreise ---
  if (path === '/items' && method === 'POST') {
    const b = await body(request);
    if (!ITEM_KINDS.includes(b.kind)) return fail(400, 'Unbekannte Art.');
    const title = str(b.title, 300);
    if (!title) return fail(400, 'Bitte einen Titel angeben.');
    const id = rid();
    await env.DB.prepare('INSERT INTO items (id, trip_id, kind, title, note, data, ord, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, trip.id, b.kind, title, str(b.note, 2000), JSON.stringify(b.data || {}).slice(0, 4000), now, now).run();
    return json({ id });
  }
  if ((m = path.match(/^\/items\/([a-z0-9]+)$/))) {
    const it = await env.DB.prepare('SELECT * FROM items WHERE id = ? AND trip_id = ?').bind(m[1], trip.id).first();
    if (!it) return fail(404, 'Eintrag nicht gefunden.');
    if (method === 'PATCH') {
      const b = await body(request);
      const f = {};
      if ('title' in b) f.title = str(b.title, 300) || it.title;
      if ('note' in b) f.note = str(b.note, 2000);
      if ('data' in b) f.data = JSON.stringify(b.data || {}).slice(0, 4000);
      f.updated_at = now;
      const keys = Object.keys(f);
      await env.DB.prepare(`UPDATE items SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...keys.map((k) => f[k]), it.id).run();
      return json({ ok: true });
    }
    if (method === 'DELETE') {
      await env.DB.prepare('DELETE FROM items WHERE id = ?').bind(it.id).run();
      return json({ ok: true });
    }
  }

  // --- Mitglieder und Einladungen ---
  if (path === '/invites' && method === 'POST') {
    if (!isAdmin) return fail(403, 'Nur die Reiseleitung kann einladen.');
    const b = await body(request);
    const code = rid(12);
    await env.DB.prepare('INSERT INTO invites (code_hash, trip_id, created_by, uses_left, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(await sha256(code), trip.id, me.id, b.multi ? null : 1, now + 14 * 864e5, now).run();
    return json({ code, multi: !!b.multi, expiresAt: now + 14 * 864e5 });
  }
  if (path === '/members' && method === 'POST') {
    const b = await body(request);
    if (!isAdmin && !(me.role === 'member' && b.role === 'assistant')) return fail(403, 'Nur die Reiseleitung kann einladen.');
    let name = str(b.name, 40);
    if (!name) return fail(400, 'Bitte einen Namen angeben.');
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM members WHERE trip_id = ?').bind(trip.id).first();
    const id = rid();
    const role = ['admin', 'assistant'].includes(b.role) ? b.role : 'member';
    const token = role === 'assistant' ? newMcpToken() : newToken();
    if (role === 'assistant') {
      // zwei "Muse" in einer Reise auseinanderhalten
      const { results } = await env.DB.prepare("SELECT name, owner FROM members WHERE trip_id = ? AND role = 'assistant'").bind(trip.id).all();
      if (!isAdmin && results.filter((r) => r.owner === me.id).length >= 3) return fail(400, 'Mehr als drei Assistenten gehen nicht. Entferne erst einen.');
      const taken = (x) => results.some((r) => norm(r.name) === norm(x));
      if (taken(name)) name = `${name} von ${me.name}`.slice(0, 40);
      if (taken(name)) return fail(409, `${name} gibt es schon.`);
    }
    await env.DB.prepare('INSERT INTO members (id, trip_id, name, color, role, token_hash, created_at, owner) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, trip.id, name, COLORS[count.n % COLORS.length], role, await sha256(token), now, role === 'assistant' ? me.id : null).run();
    return json({ id, token, name });
  }
  if ((m = path.match(/^\/members\/([a-z0-9]+)\/link$/)) && method === 'POST') {
    const t = await env.DB.prepare('SELECT id, role, owner FROM members WHERE id = ? AND trip_id = ?').bind(m[1], trip.id).first();
    if (!isAdmin && m[1] !== me.id && !ownsAi(me, t)) return fail(403, 'Nur die Reiseleitung kann Links erneuern.');
    if (!t) return fail(404, 'Person nicht gefunden.');
    const token = t.role === 'assistant' ? newMcpToken() : newToken();
    await env.DB.prepare('UPDATE members SET token_hash = ? WHERE id = ?').bind(await sha256(token), t.id).run();
    // der neue Link sperrt alle bisherigen Geräte (Handy weg)
    await env.DB.batch(['push_subs', 'member_tokens'].map((x) => env.DB.prepare(`DELETE FROM ${x} WHERE member_id = ?`).bind(t.id)));
    return json({ token });
  }
  if ((m = path.match(/^\/members\/([a-z0-9]+)$/)) && method === 'DELETE') {
    const t = await env.DB.prepare('SELECT id, role, owner FROM members WHERE id = ? AND trip_id = ?').bind(m[1], trip.id).first();
    if (m[1] === me.id || !(isAdmin || ownsAi(me, t))) return fail(403, 'Das geht nicht.');
    // wer geht, nimmt seinen Assistenten mit: dessen Schlüssel gilt dann auch nicht mehr
    const gone = "SELECT id FROM members WHERE trip_id = ?2 AND (id = ?1 OR (role = 'assistant' AND owner = ?1))";
    await env.DB.prepare(`DELETE FROM member_tokens WHERE member_id IN (${gone})`).bind(m[1], trip.id).run();
    await env.DB.prepare(`DELETE FROM members WHERE id IN (${gone})`).bind(m[1], trip.id).run();
    return json({ ok: true });
  }

  // --- Neue Reise (Reiseleitung), z. B. später mit Freunden ---
  if (path === '/trips' && method === 'POST') {
    if (!isAdmin) return fail(403, 'Nur die Reiseleitung kann Reisen anlegen.');
    const data = await body(request);
    if (!data.members) data.members = [{ key: 'me', name: me.name, role: 'admin', color: me.color }];
    try { return json(await createTrip(env, data)); } catch (e) { return fail(400, e.message); }
  }

  // --- Google-Maps-Liste ---
  if (path === '/maps/sync' && method === 'POST') {
    try { return json(await syncTrip(env, trip, me.id)); } catch (e) { return fail(502, e.message); }
  }

  // --- Reiseberater ---
  if (path === '/ask' && method === 'POST') {
    const b = await body(request);
    const question = str(b.question, 1000);
    if (!question) return fail(400, 'Was möchtest du wissen?');
    const history = (Array.isArray(b.history) ? b.history : []).filter((h) => ['user', 'assistant'].includes(h.role)).map((h) => ({ role: h.role, content: str(h.content, 2000) }));
    const s = await loadState(env, trip);
    try {
      const input = { trip, members: s.members, places: s.places, hearts: s.hearts, me, question, history };
      if (b.stream) return await askStream(env, input);
      return json(await ask(env, input));
    } catch (e) {
      return fail(502, 'Der Reiseberater ist gerade nicht erreichbar. Versuch es gleich noch mal.');
    }
  }

  // --- Push / Abendbriefing ---
  if (path === '/push/subscribe' && method === 'POST') {
    if (!pushReady(env)) return fail(503, 'Benachrichtigungen sind auf dem Server noch nicht eingerichtet.');
    const b = await body(request);
    if (!validEndpoint(b.endpoint) || !b.p256dh || !b.auth) return fail(400, 'Ungültige Anmeldung.');
    await env.DB.prepare('INSERT INTO push_subs (endpoint, member_id, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET member_id = excluded.member_id, p256dh = excluded.p256dh, auth = excluded.auth')
      .bind(b.endpoint, me.id, str(b.p256dh, 200), str(b.auth, 100), now).run();
    return json({ ok: true });
  }
  if (path === '/push/subscribe' && method === 'DELETE') {
    const b = await body(request);
    await env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ? AND member_id = ?').bind(str(b.endpoint, 1000), me.id).run();
    return json({ ok: true });
  }
  if (path === '/push/test' && method === 'POST') {
    if (!pushReady(env)) return fail(503, 'Benachrichtigungen sind auf dem Server noch nicht eingerichtet.');
    const { results } = await env.DB.prepare('SELECT * FROM push_subs WHERE member_id = ?').bind(me.id).all();
    const s = await loadState(env, trip);
    const bday = nextBriefingDay(trip);
    const msg = briefingFor(trip, s.places, bday, { frame: frameOf(trip, s.items.map(itemOut)), wx: await within(weatherFor(env, trip, weatherLoc(trip, s.places)).catch(() => ({})), 2000, {}) });
    const out = [];
    for (const sub of results) out.push(await sendPushVerbose(env, sub, { ...msg, tag: 'briefing', url: '/#/heute' }));
    const ok = out.filter((r) => r.status >= 200 && r.status < 300).length;
    return json({ ok: ok > 0, sent: ok, devices: results.length, results: out });
  }
  if (path === '/briefing' && method === 'GET') {
    const s = await loadState(env, trip);
    const day = nextBriefingDay(trip);
    const wx = await within(weatherFor(env, trip, weatherLoc(trip, s.places)).catch(() => ({})), 2000, {});
    return json({ day, ...briefingFor(trip, s.places, day, { frame: frameOf(trip, s.items.map(itemOut)), wx }) });
  }
  if (path === '/announce' && method === 'POST') {
    // kurze Nachricht an alle, z. B. "Treffpunkt 15 Uhr Lobby"
    const b = await body(request);
    const text = str(b.text, 300);
    if (!text) return fail(400, 'Leere Nachricht.');
    await env.DB.prepare('INSERT INTO comments (id, trip_id, target, member_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(rid(), trip.id, 'trip', me.id, text, now).run();
    const r = await pushToTrip(env, trip.id, { title: me.name, body: text, tag: 'announce', url: './#/heute' }, { exceptMember: me.id });
    return json({ ok: true, sent: r.sent });
  }

  return fail(404, 'Nicht gefunden.');
}

async function validInvite(env, code) {
  if (!code || code.length < 8) return null;
  const inv = await env.DB.prepare('SELECT * FROM invites WHERE code_hash = ?').bind(await sha256(code)).first();
  if (!inv || inv.expires_at < Date.now() || (inv.uses_left !== null && inv.uses_left <= 0)) return null;
  return inv;
}

function nextBriefingDay(trip) {
  const today = localParts(trip.tz).date;
  if (trip.start && today < trip.start) return trip.start;
  const d = addDays(today, 1);
  return trip.end && d > trip.end ? trip.end : d;
}

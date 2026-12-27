// Google Places (New): Foto, Bewertung, Öffnungszeiten und Website zu jedem Ort, dazu die Suche beim Hinzufügen.
// Der Schlüssel kommt aus dem Cloudflare-Secret GOOGLE_PLACES_KEY oder wird von der Reiseleitung in der App
// eingetragen (trips.gkey). Er verlässt den Server nie.
//
// Gespeichert wird je Ort die Google-Place-ID (darf dauerhaft gespeichert werden) und ein kleiner Auszug
// (ginfo). Fotos holt der Server bei Bedarf und lässt sie eine Woche im Cloudflare-Cache.
import { guessCat } from './cats.js';
import { regionOut } from './geo.js';
import { coreTitle, norm as plain } from '../public/js/geo.js';

const API = 'https://places.googleapis.com/v1';
const DETAIL = 'id,displayName,formattedAddress,location,rating,userRatingCount,regularOpeningHours.weekdayDescriptions,websiteUri,googleMapsUri,photos,types,primaryType';
const SEARCH = 'places.id,places.displayName,places.formattedAddress,places.location,places.types,places.primaryType';

export const googleKey = (env, trip) => env.GOOGLE_PLACES_KEY || trip?.gkey || null;
export const validKeyFormat = (k) => typeof k === 'string' && /^AIza[0-9A-Za-z_-]{30,40}$/.test(k.trim());

// Kostenbremse: Google rechnet je Abrufart und Monat ein kostenloses Kontingent (Suche 5000, Suche mit Bewertung und
// Öffnungszeiten 1000, Ortsdetails 1000, Fotos 1000; developers.google.com/maps/billing-and-pricing/pricing). Knapp
// davor hören wir bis zum nächsten Monat auf. Die App nimmt dann eigene Bilder und die freie Suche.
// Gezählt wird für alle Reisen zusammen in meta (google:2026-12:fotos). Googles Monat läuft nach Pazifikzeit.
export const LIMITS = { suche: 4500, abgleich: 900, details: 900, fotos: 900 };
export const googleMonth = (now = Date.now()) => new Date(now).toLocaleDateString('sv-SE', { timeZone: 'America/Los_Angeles' }).slice(0, 7);
async function spend(env, kind) {
  const row = await env.DB.prepare("INSERT INTO meta (k, v) VALUES (?, '1') ON CONFLICT(k) DO UPDATE SET v = CAST(meta.v AS INTEGER) + 1 WHERE CAST(meta.v AS INTEGER) < ? RETURNING v").bind(`google:${googleMonth()}:${kind}`, LIMITS[kind]).first();
  if (!row) { const e = new Error('Das kostenlose Google-Kontingent für diesen Monat ist aufgebraucht.'); e.status = 429; throw e; }
}

async function call(key, path, { body, fields, method = body ? 'POST' : 'GET' } = {}) {
  const r = await fetch(`${API}/${path}`, {
    method,
    headers: { 'x-goog-api-key': key, 'x-goog-fieldmask': fields, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j?.error?.message || `Google ${r.status}`); e.status = r.status; throw e; }
  return j;
}

const rad = (x) => (x * Math.PI) / 180;
const km = (a, b) => 12742 * Math.asin(Math.sqrt(Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2));
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
function similar(a, b) {
  const x = new Set(norm(a).split(' ').filter((w) => w.length > 1)), y = new Set(norm(b).split(' ').filter((w) => w.length > 1));
  if (!x.size || !y.size) return 0;
  let n = 0; x.forEach((w) => { if (y.has(w)) n++; });
  return n / Math.min(x.size, y.size);
}

const CAT = [
  [/^(restaurant|.*_restaurant|meal_takeaway|meal_delivery|food_court|pizza|sandwich_shop|deli|diner|bar_and_grill|gastropub|bistro|steak_house|food_delivery)$/, 'Essen'],
  [/^(cafe|.*_cafe|coffee_shop|coffee_stand|coffee_roastery|bakery|cafeteria|tea_house|tea_store|dessert_shop|ice_cream_shop|donut_shop|bagel_shop|cake_shop|pastry_shop|juice_shop|confectionery|chocolate_shop)$/, 'Café'],
  [/^(bar|night_club|pub|irish_pub|wine_bar|cocktail_bar|lounge_bar|beer_garden)$/, 'Nachts'],
  [/^(museum|.*_museum|art_gallery|performing_arts_theater|movie_theater|concert_hall|opera_house|cultural_center|auditorium)$/, 'Kultur'],
  [/^(park|.*_park|garden|botanical_garden|zoo|aquarium|beach)$/, 'Natur'],
  [/(store|shopping_mall|market|shop)$/, 'Shopping'],
];
// Hauptart, bei der die Nebenarten in die Irre führen (Hotels haben ein Restaurant, Sehenswürdigkeiten einen Laden)
const SIGHT = /hotel|lodging|hostel|_inn$|^inn$|attraction|landmark|historical|monument|observation|station|airport|terminal|pier|bridge|church|cathedral|plaza|amusement|theme_park|studio/;
export const catOf = (types = [], primary = '') => {
  const of = (t) => CAT.find(([re]) => re.test(t))?.[1];
  if (primary && SIGHT.test(primary)) return 'Sehen';
  return [primary, ...types].filter(Boolean).map(of).find(Boolean) || (types.includes('food') ? 'Essen' : 'Sehen');
};
// "Sehen" heißt meist nur, dass die App nichts Besseres wusste. Dann, oder wenn die Art nur aus dem Namen geraten war,
// gilt Googles Einordnung. Eine bewusst gewählte Art bleibt.
export function betterCat(p, g) {
  const c = catOf(g.types, g.primaryType);
  if (c === 'Sehen' || p.cat === 'Weihnachten') return p.cat;
  if (p.cat === 'Sehen') return c;
  return p.cat === guessCat(`${p.title} ${p.note || ''}`) && !/market$/.test(g.primaryType || '') ? c : p.cat;
}

// Suche beim Hinzufügen, wie in Google Maps
export async function searchGoogle(env, key, q, near) {
  await spend(env, 'suche');
  const j = await call(key, 'places:searchText', {
    fields: SEARCH,
    body: { textQuery: q, languageCode: 'de', maxResultCount: 8, ...(near ? { locationBias: { circle: { center: { latitude: near.lat, longitude: near.lng }, radius: 30000 } } } : {}) },
  });
  return (j.places || []).map((g) => {
    const parts = (g.formattedAddress || '').split(',').map((s) => s.trim());
    return { title: g.displayName?.text || parts[0] || '', area: parts.length > 2 ? parts[parts.length - 3] : '', address: g.formattedAddress || '', lat: g.location?.latitude, lng: g.location?.longitude, cat: catOf(g.types, g.primaryType), gplace: g.id };
  }).filter((r) => r.title && Number.isFinite(r.lat));
}

// kleiner Auszug, der beim Ort gespeichert wird
export function ginfoOf(g) {
  const ph = g.photos?.[0];
  const by = ph?.authorAttributions?.[0];
  return {
    rating: g.rating ?? null, n: g.userRatingCount ?? null,
    hours: g.regularOpeningHours?.weekdayDescriptions || null,
    web: g.websiteUri || null, maps: g.googleMapsUri || null,
    type: (g.primaryType || '').replace(/_/g, ' ') || null,
    photo: ph?.name || null, by: by?.displayName || null, byUrl: by?.uri || null,
    at: Date.now(),
  };
}

// Nur "London" oder gar nichts als Gegend: bei Ketten ist dann offen, welche Filiale gemeint ist
const vague = (p, dest) => !Number.isFinite(p.lat) && [...plain(p.area).split(' ')].every((w) => !w || plain(dest).split(' ').includes(w));
// Filialen desselben Ladens: alle eigenen Wörter des Titels stehen im Namen. Die nächste an der Unterkunft gewinnt.
export function nearestBranch(p, list, dest, home) {
  const own = plain(coreTitle(p.title)).split(' ').filter((w) => w && !plain(dest).split(' ').includes(w));
  const same = list.filter((g) => { const n = plain(g.displayName?.text).split(' '); return own.length && own.every((w) => n.includes(w)); });
  const far = (g) => km(home, { lat: g.location.latitude, lng: g.location.longitude });
  return same.sort((a, b) => far(a) - far(b))[0] || null;
}

// Liegt ein Treffer am Reiseziel (mit rund 50 km Luft)? Sonst landet eine Kette schnell in der Filiale auf einem anderen Kontinent.
export function atDest(g, region) {
  if (!region || !g?.location) return true;
  const { latitude: y, longitude: x } = g.location, b = region.box;
  return b ? x > b[0] - 0.7 && x < b[2] + 0.7 && y > b[1] - 0.45 && y < b[3] + 0.45 : km(region, { lat: y, lng: x }) < 80;
}

// Den passenden Google-Ort zu einem unserer Orte finden
export async function matchPlace(env, key, p, dest = '', home = null, region = null) {
  const open = vague(p, dest) && Number.isFinite(home?.lat) && Number.isFinite(home?.lng);
  const known = p.gplace && !open;
  await spend(env, known ? 'details' : 'abgleich');
  const hasPos = Number.isFinite(p.lat) && Number.isFinite(p.lng) && !p.approx;
  if (known) {
    const g = await call(key, `places/${p.gplace}?languageCode=de`, { fields: DETAIL });
    // selbst gesetzte Lage: der Ort darf auch weiter weg sein. Sonst war der frühere Treffer falsch, also neu suchen.
    if (hasPos || atDest(g, region)) return g;
    await spend(env, 'abgleich');
  }
  const bias = hasPos || open ? { locationBias: { circle: { center: hasPos ? { latitude: p.lat, longitude: p.lng } : { latitude: home.lat, longitude: home.lng }, radius: hasPos ? 500 : 3000 } } } : region ? { locationBias: { circle: { center: { latitude: region.lat, longitude: region.lng }, radius: 30000 } } } : {};
  const search = async (textQuery) => ((await call(key, 'places:searchText', {
    fields: DETAIL.split(',').map((f) => `places.${f}`).join(','),
    body: { textQuery, languageCode: 'de', maxResultCount: open ? 10 : 3, ...bias },
  })).places || []).filter((g) => g.location && (hasPos || atDest(g, region)));
  const list = await search([p.title, p.area, dest].filter(Boolean).join(', '));
  const hit = (open && nearestBranch(p, list, dest, home)) || list.find((g) => fits(p, g, dest, hasPos));
  if (hit) return hit;
  // Mit ganzer Adresse in der Suche nennt Google manchmal nur das Haus, nicht das Lokal darin: noch einmal nur mit dem Namen.
  const nums = addressParts(p.area);
  if (!nums.length) return null;
  await spend(env, 'abgleich');
  const again = await search([p.title, dest].filter(Boolean).join(', '));
  // Ohne eigene Lage muss die Adresse stimmen, sonst wäre es womöglich eine andere Filiale
  return again.find((g) => fits(p, g, dest, hasPos) && (hasPos || addressParts(g.formattedAddress).some((x) => nums.includes(x)))) || null;
}

// Teile der Adresse mit Ziffern ab drei Zeichen, vor allem die Postleitzahl ("2SX", "10013")
const addressParts = (s) => plain(s).split(' ').filter((w) => w.length > 2 && /\d/.test(w));
const FOOD = new Set(['Essen', 'Café', 'Nachts']);
// nah dran und ähnlicher Name, sonst lieber nichts als ein falsches Foto
function fits(p, g, dest, hasPos) {
  const d = hasPos ? km(p, { lat: g.location.latitude, lng: g.location.longitude }) : null, name = g.displayName?.text;
  const ok = (s) => (d === null ? s >= 0.6 : (d < 0.25 && s >= 0.3) || (d < 0.8 && s >= 0.6));
  if (ok(similar(p.title, name))) return true;
  // "Laden London" heißt bei Google oft "Laden Bakery": die Stadt im Namen zählt nicht mit, dafür muss die Art passen
  const city = norm(dest).split(' '), own = norm(p.title).split(' ').filter((w) => w.length > 1 && !city.includes(w));
  return own.length > 0 && ok(similar(own.join(' '), name)) && FOOD.has(p.cat) === FOOD.has(catOf(g.types, g.primaryType));
}

// Orte ohne Google-Daten nachholen, ein paar pro Aufruf
export async function fillPlaces(env, trip, { limit = 10, ids = null } = {}) {
  const key = googleKey(env, trip);
  if (!key) return { done: 0, left: 0, error: 'kein Schlüssel' };
  const where = ids ? `id IN (${ids.map(() => '?').join(',')})` : 'gtried = 0';
  const { results } = await env.DB.prepare(`SELECT * FROM places WHERE trip_id = ? AND deleted = 0 AND ${where} LIMIT ?`).bind(trip.id, ...(ids || []), limit).all();
  const region = regionOut(trip);
  let done = 0, error = null, home = null;
  try { home = JSON.parse(trip.hotel || 'null'); } catch { /* egal */ }
  for (let i = 0; i < results.length; i += 4) {
    await Promise.all(results.slice(i, i + 4).map(async (p) => {
      try {
        const g = await matchPlace(env, key, p, trip.dest, home, region);
        await env.DB.prepare('UPDATE places SET gplace = ?, ginfo = ?, gtried = 1, cat = ? WHERE id = ?').bind(g?.id || null, g ? JSON.stringify(ginfoOf(g)) : null, g ? betterCat(p, g) : p.cat, p.id).run();
        // Google kennt die Lage: übernehmen, wenn wir noch keine haben. Ohne genaue Gegend auch die Adresse, damit klar ist, welche Filiale.
        if (p.lat === null && Number.isFinite(g?.location?.latitude)) {
          const area = vague(p, trip.dest) && g.formattedAddress ? g.formattedAddress.split(',').slice(0, -1).join(',').trim().slice(0, 120) : '';
          await env.DB.prepare("UPDATE places SET area = CASE WHEN ? != '' THEN ? ELSE area END, lat = ?, lng = ?, approx = 0 WHERE id = ? AND lat IS NULL AND title = ? AND area = ?")
            .bind(area, area, g.location.latitude, g.location.longitude, p.id, p.title, p.area).run();
        }
        done++;
      } catch (e) {
        error = e.message;
        // Schlüssel falsch oder Kontingent erschöpft: nicht als erledigt markieren, später nochmal
        if (![400, 401, 403, 429].includes(e.status)) await env.DB.prepare('UPDATE places SET gtried = 1 WHERE id = ?').bind(p.id).run();
      }
    }));
    if (error && /API key|PERMISSION|quota|Kontingent|exhausted/i.test(error)) break;
  }
  const left = (await env.DB.prepare('SELECT COUNT(*) AS n FROM places WHERE trip_id = ? AND deleted = 0 AND gtried = 0').bind(trip.id).first()).n;
  return { done, left, error };
}

// Foto ausliefern (öffentlich über die zufällige Orts-ID, damit <img> es laden kann)
export async function photoResponse(env, ctx, row) {
  const key = googleKey(env, { gkey: row.gkey });
  let info = null;
  try { info = JSON.parse(row.ginfo || 'null'); } catch { /* egal */ }
  if (!key || !info?.photo) return new Response('', { status: 404 });
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const ck = new Request(`https://reisebande.pages.dev/__gphoto/${row.id}/${encodeURIComponent(info.photo.slice(-24))}`);
  const hit = cache && (await cache.match(ck));
  if (hit) return hit;
  const none = () => new Response('', { status: 404, headers: { 'cache-control': 'public, max-age=3600' } });
  try { await spend(env, 'fotos'); } catch { return none(); }
  let r = await fetch(`${API}/${info.photo}/media?maxWidthPx=900&key=${encodeURIComponent(key)}`);
  if (!r.ok && row.gplace && [400, 404].includes(r.status)) {
    // Fotonamen laufen ab: frisch holen und nochmal
    try {
      await spend(env, 'details');
      const g = await call(key, `places/${row.gplace}?languageCode=de`, { fields: DETAIL });
      const fresh = ginfoOf(g);
      await env.DB.prepare('UPDATE places SET ginfo = ? WHERE id = ?').bind(JSON.stringify(fresh), row.id).run();
      if (fresh.photo) await spend(env, 'fotos');
      if (fresh.photo) r = await fetch(`${API}/${fresh.photo}/media?maxWidthPx=900&key=${encodeURIComponent(key)}`);
    } catch { /* bleibt beim Fehler */ }
  }
  if (!r.ok) return none();
  const out = new Response(r.body, { headers: { 'content-type': r.headers.get('content-type') || 'image/jpeg', 'cache-control': 'public, max-age=604800' } });
  if (cache) ctx?.waitUntil?.(cache.put(ck, out.clone()));
  return out;
}

// Googles Kurzbeschreibung und ein paar Bewertungen als Grundlage für die Kurzinfo (nicht gespeichert)
export async function googleNotes(env, key, gplace) {
  await spend(env, 'details');
  const g = await call(key, `places/${gplace}?languageCode=de`, { fields: 'editorialSummary,reviews' });
  const out = [];
  if (g.editorialSummary?.text) out.push(`Google-Beschreibung: ${g.editorialSummary.text}`);
  const rv = (g.reviews || []).slice(0, 4).map((r) => (r.text?.text || r.originalText?.text || '').replace(/\s+/g, ' ').slice(0, 220)).filter(Boolean);
  if (rv.length) out.push(`Aus Bewertungen: ${rv.join(' / ')}`);
  return out.join(' | ');
}

// Schlüssel vor dem Speichern prüfen (ein günstiger Abruf)
export async function testKey(key) {
  await call(key, 'places:searchText', { fields: 'places.id', body: { textQuery: 'Times Square New York', maxResultCount: 1 } });
  return true;
}

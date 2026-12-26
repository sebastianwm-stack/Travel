// Orte ohne Lage nachschlagen (und die Lage des Reiseziels). Läuft auf dem Server, sobald jemand die Reise abruft,
// damit es nicht davon abhängt, welche App-Version oder welches Netz ein Gerät hat.
//
// Quelle ist Nominatim (OpenStreetMap). Nutzungsregeln: https://operations.osmfoundation.org/policies/nominatim/
// (höchstens 1 Anfrage pro Sekunde für die ganze App, Antworten zwischenspeichern, nie beim Tippen suchen,
// nur auf ausdrücklichen Tipp oder Eingabetaste).
// Abschalten ohne Deploy: UPDATE meta SET v = '9999999999999' WHERE k = 'geo_until'
import { regionOfBox, firstDest, titleQuery, addressQueries, pickSure, pickAddress, withDest, norm } from '../public/js/geo.js';

const UA = { 'user-agent': 'reisebande/1.0 (+https://reisebande.pages.dev)', referer: 'https://reisebande.pages.dev/' };
const GAP = 1100, RUN = 40e3, PAUSE = 10 * 60e3, SHORT = 60e3, KEEP = 60 * 86400;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const refused = (msg) => /nominatim\S* (403|429)/.test(msg);
async function getJSON(url) {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`${new URL(url).hostname} ${r.status}`);
  return r.json();
}
const fromNominatim = (x) => {
  const a = x.address || {};
  return {
    title: x.name || '', address: x.display_name || '', post: a.postcode || '', key: x.category, value: x.type, type: x.place_rank >= 30 ? 'house' : 'area',
    lat: Number(x.lat), lng: Number(x.lon), box: x.boundingbox?.map(Number),
    street: a.road || '', num: a.house_number || '', area: a.neighbourhood || a.suburb || a.quarter || a.city_district || '', city: a.city || a.town || a.village || a.municipality || '',
  };
};

// Platz in der Warteschlange: höchstens eine Anfrage pro `gap`, über alle Geräte und Läufe hinweg
async function turn(env, gap) {
  const now = Date.now();
  const { v } = await env.DB.prepare("INSERT INTO meta (k, v) VALUES ('geo_next', ?) ON CONFLICT(k) DO UPDATE SET v = MAX(CAST(meta.v AS INTEGER), ?) + ? RETURNING v").bind(String(now + gap), now, gap).first();
  const wait = Number(v) - gap - now;
  if (wait > 0) await sleep(Math.min(wait, 15e3));
}

// Eine Anfrage, mit Abstand zur vorigen und Zwischenspeicher
function lookup(env, gap) {
  return async (q, near) => {
    const ck = `geo2:${norm(q)}`;
    try { const hit = JSON.parse(await env.FILES.get(ck, 'text')); if (hit) return hit; } catch { /* neu holen */ }
    const url = `https://nominatim.openstreetmap.org/search?${new URLSearchParams({ q, format: 'jsonv2', limit: '8', addressdetails: '1', 'accept-language': 'en', ...(near?.box ? { viewbox: near.box.join(',') } : {}) })}`;
    await turn(env, gap);
    // kurzer Aussetzer: einmal nachfassen, bei Sperre oder Drosselung nicht
    const res = await getJSON(url).catch(async (e) => { if (refused(e.message)) throw e; await sleep(gap); await turn(env, gap); return getJSON(url); });
    const out = res.map(fromNominatim);
    try { await env.FILES.put(ck, JSON.stringify(out), { expirationTtl: KEEP }); } catch { /* egal */ }
    return out;
  };
}

const regionOut = (trip) => { try { const r = JSON.parse(trip.region || 'null'); return r?.dest === trip.dest ? r : null; } catch { return null; } };
export { regionOut };
const isOpen = (p) => p.lat === null && !p.geo_tried;
export const needsLocate = (trip, places) => Boolean(firstDest(trip.dest)) && (!regionOut(trip) || places.some(isOpen));

export async function locatePlaces(env, trip, { limit = 8, gap = GAP } = {}) {
  // immer nur ein Durchlauf gleichzeitig, für alle Reisen zusammen
  const now = Date.now();
  const setUntil = (t) => env.DB.prepare("UPDATE meta SET v = ? WHERE k = 'geo_until'").bind(String(t)).run();
  const claim = await env.DB.prepare("INSERT INTO meta (k, v) VALUES ('geo_until', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE CAST(meta.v AS INTEGER) < ?").bind(String(now + RUN), now).run();
  if (!claim.meta.changes) return { found: 0, busy: true };
  let found = 0;
  try {
    const find = lookup(env, gap);
    let region = regionOut(trip);
    if (!region) {
      const r = (await find(firstDest(trip.dest))).find((x) => x.box);
      region = r ? regionOfBox(r.lat, r.lng, [r.box[2], r.box[0], r.box[3], r.box[1]]) : null;
      if (region) await env.DB.prepare('UPDATE trips SET region = ? WHERE id = ? AND dest = ?').bind(JSON.stringify({ ...region, dest: trip.dest }), trip.id, trip.dest).run();
    }
    const { results } = await env.DB.prepare('SELECT id, title, area FROM places WHERE trip_id = ? AND deleted = 0 AND lat IS NULL AND geo_tried = 0 ORDER BY created_at LIMIT ?').bind(trip.id, limit).all();
    for (const p of region ? results : []) {
      if (Date.now() - now > 22e3) break; // der Rest kommt beim nächsten Abruf
      const tq = titleQuery(p, trip.dest);
      let hit = tq && pickSure(p, await find(tq, region), trip.dest, region);
      for (const q of hit ? [] : addressQueries(p, trip.dest)) if ((hit = pickAddress(p, await find(q, region), trip.dest, region))) break;
      // nur, wenn der Ort inzwischen nicht geändert wurde
      const r = await env.DB.prepare('UPDATE places SET lat = ?, lng = ?, approx = ?, geo_tried = 1 WHERE id = ? AND lat IS NULL AND title = ? AND area = ?')
        .bind(hit?.lat ?? null, hit?.lng ?? null, hit?.approx ? 1 : 0, p.id, p.title, p.area).run();
      if (hit && r.meta.changes) found++;
    }
    await setUntil(0);
    return { found };
  } catch (e) {
    console.error('geo', e.message);
    await setUntil(Date.now() + (refused(e.message) ? PAUSE : SHORT)); // drosselt oder gerade nicht erreichbar
    await env.DB.prepare("INSERT INTO meta (k, v) VALUES ('geo_error', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(`${new Date().toISOString()} ${e.message}`.slice(0, 300)).run();
    return { found, error: e.message };
  }
}

// Suche auf ausdrücklichen Wunsch (Knopf oder Eingabetaste): erst am Reiseziel, sonst überall
export async function searchExact(env, trip, q, { gap = GAP } = {}) {
  const until = Number((await env.DB.prepare("SELECT v FROM meta WHERE k = 'geo_until'").first())?.v || 0);
  if (until - Date.now() > RUN) throw new Error('pausiert');
  const find = lookup(env, gap), near = regionOut(trip), local = withDest(q, firstDest(trip.dest));
  const hits = await find(local, near);
  return hits.length || local === q ? hits : find(q, near);
}

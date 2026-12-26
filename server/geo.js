// Orte ohne Lage nachschlagen (und die Lage des Reiseziels). Läuft auf dem Server, sobald jemand die Reise abruft,
// damit es nicht davon abhängt, welche App-Version oder welches Netz ein Gerät hat.
//
// Quelle ist Nominatim (OpenStreetMap), Photon springt ein. Nutzungsregeln von Nominatim:
// https://operations.osmfoundation.org/policies/nominatim/ (höchstens 1 Anfrage pro Sekunde für die ganze App,
// Antworten zwischenspeichern, nie für die Suche beim Tippen verwenden).
// Abschalten ohne Deploy: UPDATE meta SET v = '9999999999999' WHERE k = 'geo_until'
import { regionOfBox, regionFrom, firstDest, titleQuery, addressQueries, pickSure, pickAddress, norm } from '../public/js/geo.js';

const UA = { 'user-agent': 'reisebande/1.0 (+https://reisebande.pages.dev)', referer: 'https://reisebande.pages.dev/' };
const GAP = 1100, RUN = 40e3, PAUSE = 10 * 60e3, SHORT = 60e3, KEEP = 60 * 86400;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const refused = (msg) => /nominatim\S* (403|429)/.test(msg);
async function getJSON(url, ms = 8000) {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`${new URL(url).hostname} ${r.status}`);
  return r.json();
}
const photon = async (params, ms) => (await getJSON(`https://photon.komoot.io/api/?${new URLSearchParams({ limit: '8', lang: 'en', ...params })}`, ms)).features || [];
const fromPhoton = (f) => {
  const p = f.properties;
  return { title: p.name || '', address: [p.housenumber, p.street, p.locality, p.district, p.city, p.county].filter(Boolean).join(', '), post: p.postcode || '', key: p.osm_key, type: p.type, lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] };
};
const fromNominatim = (x) => ({ title: x.name || '', address: x.display_name || '', post: '', key: x.category, type: x.place_rank >= 30 ? 'house' : 'area', lat: Number(x.lat), lng: Number(x.lon), box: x.boundingbox?.map(Number) });

// Eine Anfrage, mit Abstand zur vorigen und Zwischenspeicher
function lookup(env, gap) {
  let last = 0;
  return async (q, near) => {
    const ck = `geo:${norm(q)}`;
    try { const hit = JSON.parse(await env.FILES.get(ck, 'text')); if (hit) return hit; } catch { /* neu holen */ }
    const wait = last + gap - Date.now();
    if (last && wait > 0) await sleep(wait);
    last = Date.now();
    let out;
    const url = `https://nominatim.openstreetmap.org/search?${new URLSearchParams({ q, format: 'jsonv2', limit: '6', 'accept-language': 'en' })}`;
    try {
      // kurzer Aussetzer: einmal nachfassen, bei Sperre oder Drosselung nicht
      const res = await getJSON(url).catch(async (e) => { if (refused(e.message)) throw e; await sleep(gap * 2); last = Date.now(); return getJSON(url); });
      out = res.map(fromNominatim);
    }
    catch (e) {
      try {
        const f = await photon({ q, ...(near ? { lat: near.lat, lon: near.lng } : {}) });
        out = f.map((x) => ({ ...fromPhoton(x), ...(near ? {} : { region: regionFrom([x]) }) }));
      } catch (e2) { throw new Error(`${e.message}; ${e2.message}`); }
    }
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
      const r = (await find(firstDest(trip.dest))).find((x) => x.region || x.box);
      region = r ? r.region || regionOfBox(r.lat, r.lng, [r.box[2], r.box[0], r.box[3], r.box[1]]) : null;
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

// Suche beim Tippen, falls ein Gerät Photon nicht direkt erreicht
export const photonSearch = (params) => photon(params, 4000);

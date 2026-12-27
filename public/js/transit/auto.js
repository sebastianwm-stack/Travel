// Streckennetz der Reise: fest eingebaut (New York, London), sonst automatisch aus OpenStreetMap.
// Geladen wird höchstens einmal je Reise, vom Handy aus, danach liegt es beim Server für alle und auf dem Gerät.
// Overpass ist ein gemeinnütziger Dienst: nie öfter fragen, nach einem Fehler erst am nächsten Tag wieder.
// https://dev.overpass-api.de/overpass-doc/en/preface/commons.html
import { api } from '../api.js';
import { staticNet } from './index.js';
import { makeRouter } from './router.js';

const SERVERS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
const DAY = 20 * 3600e3;
const read = (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* voll */ } };
const covers = (net, a) => Boolean(net?.box) && (a.s + a.n) / 2 > net.box.s && (a.s + a.n) / 2 < net.box.n && (a.w + a.e) / 2 > net.box.w && (a.w + a.e) / 2 < net.box.e;
const routerOf = (net) => (net?.edges?.length ? makeRouter(net) : null); // Orte ganz ohne Bahn: leeres Netz

export async function tripRouter(trip, points) {
  const fixed = await staticNet(points);
  if (fixed) return makeRouter(fixed);
  const { areaOf, queryFor, buildNet } = await import('./osm.js');
  const area = areaOf(points), key = `rb.netz.${trip.id}`;
  if (!area) return null;
  const mine = read(key);
  if (covers(mine, area)) return routerOf(mine);
  const { net } = await api('/transit');
  if (covers(net, area)) { write(key, net); return routerOf(net); }

  const tried = `${key}.versuch`;
  if (Date.now() - (read(tried) || 0) < DAY) return null;
  write(tried, Date.now());
  for (const url of SERVERS) {
    try {
      const r = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: queryFor(area) }), referrerPolicy: 'origin', signal: AbortSignal.timeout(100e3) });
      if (!r.ok) continue;
      const osm = await r.json();
      if (osm.remark && !osm.elements?.length) continue; // Dienst hat abgebrochen
      const built = buildNet(osm, area, trip.dest);
      write(key, built);
      api('/transit', { method: 'PUT', body: built }).catch(() => {});
      return routerOf(built);
    } catch { /* nächster Server */ }
  }
  return null;
}

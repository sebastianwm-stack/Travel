// Welches Streckennetz passt zur Reise? Fest eingebaut sind Städte mit amtlichem Fahrplan, geladen wird nur,
// was zu den Orten passt. Für alle anderen Ziele baut auto.js das Netz einmalig aus OpenStreetMap.
import { makeRouter } from './router.js';

const NETWORKS = [
  { id: 'nyc', box: { s: 40.49, n: 40.92, w: -74.27, e: -73.68 }, load: () => import('./nyc.js') },
  { id: 'lon', box: { s: 51.28, n: 51.72, w: -0.62, e: 0.33 }, load: () => import('./lon.js') },
];
const loaded = {};
const inBox = (p, b) => p && Number.isFinite(p.lat) && p.lat > b.s && p.lat < b.n && p.lng > b.w && p.lng < b.e;

export function networkFor(points) {
  return NETWORKS.find((n) => points.filter(Boolean).some((p) => inBox(p, n.box))) || null;
}
export const staticNet = async (points) => { const n = networkFor(points); return n ? (await n.load()).default : null; };
export function routerFor(points) {
  const net = networkFor(points);
  if (!net) return Promise.resolve(null);
  return (loaded[net.id] ||= net.load().then((m) => makeRouter(m.default)));
}
// Für die Planung: (a, b, datum) → Minuten oder null
export const ttOf = (router) => (router ? (a, b, date) => router.trip(a, b, { date })?.min ?? null : null);

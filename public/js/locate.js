// Wo die Ortssuche ansetzt: Mitte der Orte, sonst die Unterkunft, sonst das Reiseziel.
// Orte, die nur mit Namen gespeichert sind, schlägt der Server nach (server/geo.js).
import { S } from './state.js';
import { photon } from './search.js';
import { regionFrom, firstDest } from './geo.js';

export async function searchNear() {
  const ps = S.data.places.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  if (ps.length) return { lat: ps.reduce((n, p) => n + p.lat, 0) / ps.length, lng: ps.reduce((n, p) => n + p.lng, 0) / ps.length };
  const { hotel, dest, region } = S.data.trip;
  if (Number.isFinite(hotel?.lat)) return { lat: hotel.lat, lng: hotel.lng };
  if (region) return region;
  if (!firstDest(dest)) return null;
  return photon({ q: firstDest(dest), limit: '8', lang: 'en' }).then(regionFrom).catch(() => null);
}

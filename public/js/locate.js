// Wo die Ortssuche ansetzt: Mitte der Orte, sonst die Unterkunft, sonst das Reiseziel (kennt der Server, server/geo.js).
import { S } from './state.js';

export function searchNear() {
  const ps = S.data.places.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  if (ps.length) return { lat: ps.reduce((n, p) => n + p.lat, 0) / ps.length, lng: ps.reduce((n, p) => n + p.lng, 0) / ps.length };
  const { hotel, region } = S.data.trip;
  return Number.isFinite(hotel?.lat) ? { lat: hotel.lat, lng: hotel.lng } : region || null;
}

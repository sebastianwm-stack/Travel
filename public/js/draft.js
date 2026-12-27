// Reise vorplanen auf dem Gerät: sammelt Stimmen, Öffnungszeiten, Wetter und Fahrzeiten und fragt planner.js.
// Hier statt auf dem Server, weil die Suche Rechenzeit braucht und so auch ohne Netz klappt.
import { S, trip, steps, votesOf, frame, phase, groupsNow } from './state.js';
import { weatherInfo } from './weather.js';
import { weightOf } from './votes.js';
import { draftPlan } from './planner.js';
import { GROUPS, groupOf, limitOf } from './groups.js';
import { ttOf } from './transit/index.js';
import { makeRouter } from './transit/router.js';
import { withoutRoad } from './transit/osm.js';

let rail = { of: null, tt: null };
// Mit Bussen dauert die Suche zu lange, Bahn und Fähre reichen für die Reihenfolge
function railTimes(router) {
  if (!router) return null;
  if (rail.of !== router) { const net = withoutRoad(router.net); rail = { of: router, tt: ttOf(net === router.net ? router : net.edges.length ? makeRouter(net) : null) }; }
  return rail.tt;
}

export async function draft(router, { replan = false } = {}) {
  const t = trip(), ids = S.data.members.map((m) => m.id);
  // Ist das Duell entschieden, zählt es: Sieger vor dem Rest, der Rest der Gruppe bleibt draußen
  const won = new Set(), over = new Set();
  for (const g of groupsNow()) if (g.decided) { over.add(g.kind); g.keep.forEach((p) => won.add(p.id)); }
  const places = S.data.places.flatMap((p) => {
    const w = steps() ? weightOf(votesOf(p.id), ids, p.decision) : S.data.hearts.filter(([x]) => x === p.id).length;
    // Abgelehntes und Strittiges gar nicht vorschlagen
    return p.day || w !== null ? [{ ...p, blurb_v: p.blurbV, hearts: won.has(p.id) ? Math.max(w || 0, 3.4) : w || 0, out: !won.has(p.id) && over.has(groupOf(p)) }] : [];
  });
  const wet = Object.fromEntries(t.days.map((d) => [d, Boolean(weatherInfo(d)?.wet)]));
  return draftPlan(places, t.days, { start: t.start, end: t.end, home: t.hotel, tt: railTimes(await router), frame: frame(), wet, replan, limits: steps() ? Object.fromEntries(Object.keys(GROUPS).map((k) => [k, limitOf(k, t.limits)])) : null, today: phase().today });
}

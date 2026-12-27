// Reise vorplanen auf dem Gerät: sammelt Stimmen, Öffnungszeiten, Wetter und Fahrzeiten und fragt planner.js.
// Hier statt auf dem Server, weil die Suche Rechenzeit braucht und so auch ohne Netz klappt.
import { S, trip, steps, votesOf, frame, phase } from './state.js';
import { weatherInfo } from './weather.js';
import { weightOf } from './votes.js';
import { draftPlan } from './planner.js';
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
  const places = S.data.places.flatMap((p) => {
    const w = steps() ? weightOf(votesOf(p.id), ids, p.decision) : S.data.hearts.filter(([x]) => x === p.id).length;
    // Abgelehntes und Strittiges gar nicht vorschlagen
    return p.day || w !== null ? [{ ...p, blurb_v: p.blurbV, hearts: w || 0 }] : [];
  });
  const wet = Object.fromEntries(t.days.map((d) => [d, Boolean(weatherInfo(d)?.wet)]));
  return draftPlan(places, t.days, { start: t.start, end: t.end, home: t.hotel, tt: railTimes(await router), frame: frame(), wet, replan, today: phase().today });
}

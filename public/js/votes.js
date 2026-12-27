// Abstimmung in drei Stufen, für App und Server dieselben Regeln.
// Stimmen: 2 "Unbedingt" (davon hat jeder nur MUST_MAX), 1 "Wär schön", -1 "Ohne mich".
export const MUST_MAX = 8;
export const VOTES = { 2: 'Unbedingt', 1: 'Wär schön', '-1': 'Ohne mich' };
// "Später" ist keine Stimme: Der Ort bleibt offen und kommt am Ende nochmal dran.
export const LATER = 'spaeter';
export const LATER_LABEL = 'Später';
export const parseVote = (v) => (v === LATER ? v : Number(v));
export const STAND = { ja: 'Machen wir', zeit: 'Wenn Zeit bleibt', reden: 'Reden wir drüber', getrennt: 'Machen wir getrennt', lassen: 'Lassen wir', offen: 'Noch offen' };

// votes: Map Mitglied -> Stimme, ids: alle Mitreisenden, decision: was ihr beim Drüberreden entschieden habt
export function standOf(votes, ids, decision = null) {
  if (['ja', 'getrennt', 'lassen'].includes(decision)) return decision;
  const v = ids.map((id) => votes.get(id) || 0);
  if (!v.length || v.includes(0)) return 'offen';
  const must = v.includes(2);
  if (!v.includes(-1)) return must ? 'ja' : 'zeit';
  return must ? 'reden' : 'lassen';
}

// Gewicht für Sortierung und Tagesvorschläge, null: nicht vorschlagen
export function weightOf(votes, ids, decision = null) {
  const s = standOf(votes, ids, decision);
  if (s === 'ja') return 4 + ids.filter((id) => votes.get(id) === 2).length;
  if (s === 'zeit') return 2;
  if (s === 'offen') return ids.some((id) => votes.get(id) === -1) ? 0 : ids.reduce((n, id) => n + Math.max(0, votes.get(id) || 0), 0) * 0.75;
  return null;
}

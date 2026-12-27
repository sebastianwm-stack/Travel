// Ähnliche Orte: Vier Pizzerien auf der Liste sind schön, in fünf Tagen reicht eine. Je Gruppe gibt es eine Grenze,
// und im Duell sortiert jeder für sich, was ihm am liebsten ist. Läden zum Stöbern gehören bewusst in keine Gruppe.
// Reine Logik für App, Server und Tests; die Oberfläche steht in duel.js.
const FOOD = ['Essen', 'Café'], MEAL = ['Essen'], SEE = ['Sehen', 'Natur', 'Kultur', 'Nachts'];
export const ANY = 99; // keine Grenze
const g = (label, max, cats, is, more = {}) => ({ label, max, cats, is, ...more });
// Zuerst das, was man genau benennen kann. wide: allgemeiner, zählt nur, wenn nichts Genaueres passt. title: nur der Name zählt.
export const GROUPS = {
  // Essen
  pizza: g('Pizza', 1, FOOD, /pizz/),
  burger: g('Burger', 1, FOOD, /burger|\bsmash/),
  bagel: g('Bagels', 1, FOOD, /b(a|ei)gel/),
  fisch: g('Fish and Chips', 1, FOOD, /(fish|cod)[ -](and|&|n'?)[ -]chips|superfish/),
  buns: g('Bao und Dumplings', 1, FOOD, /\bbaos?\b|dim sum|din tai fung|(kantonesische|bao|steamed)[ -]buns|dumpling/),
  sandwich: g('Sandwiches', 1, FOOD, /sandwich|\bsandos?\b|panini|ciabatta/),
  austern: g('Austern', 1, FOOD, /austern|oyster/),
  steak: g('Steak', 1, FOOD, /steak(?! tart)/),
  ramen: g('Ramen und Nudeln', 1, MEAL, /ramen|udon|noodle|(handgezogene|handgemachte) nudeln/),
  sushi: g('Sushi und Izakaya', 1, FOOD, /\bsushi\b(?!-)|sashimi|izakaya/),
  tacos: g('Tacos', 1, FOOD, /\btacos?\b|taquer|burrito/),
  // Süßes
  schnecken: g('Zimtschnecken', 1, FOOD, /zimtschnecke|cinnamon (roll|bun)/),
  cookies: g('Cookies', 1, FOOD, /cookie|\bkekse?n?\b/),
  donuts: g('Donuts', 1, FOOD, /donut|doughnut|krispy kreme/),
  eis: g('Eis und Frozen Yogurt', 1, FOOD, /\beis(diele|creme)?\b|gelat|ice cream|froz?en yogh?urt|soft-serve|shave ice/),
  pancakes: g('Pancakes', 1, FOOD, /pancake|griddle/),
  // Küchen
  italien: g('Italienisch', 1, MEAL, /\bpasta|italien|\bitalian restaurant|trattoria|trüffelpasta|venezianisch/, { wide: true }),
  korea: g('Koreanisch', 1, MEAL, /korea|kimch|bibimbap/, { wide: true }),
  china: g('Chinesisch', 1, FOOD, /chinesisch(?!e burger)|chinese restaurant|taiwan|sichuan|szechuan|kantonesisch/, { wide: true }),
  thai: g('Thailändisch', 1, MEAL, /\bthai/, { wide: true }),
  vietnam: g('Vietnamesisch', 1, FOOD, /vietnam|\bpho\b|rinderpho|banh mi/, { wide: true }),
  indien: g('Indisch', 1, MEAL, /\bindisch|indian restaurant|bombay|\bcurry\b|dishoom/, { wide: true }),
  nahost: g('Döner, Falafel und Nahost', 1, MEAL, /doner|kebab|falafel|nahostlich|borekas|levantin/, { wide: true }),
  frankreich: g('Französisch', 1, MEAL, /franzosisch|french restaurant|brasserie|bistro/, { wide: true }),
  tapas: g('Tapas', 1, MEAL, /\btapas/, { wide: true }),
  pubs: g('Pubs', 1, ['Essen', 'Nachts'], /(gastro)?pub\b/, { wide: true }),
  kuchen: g('Kuchen und Desserts', 2, FOOD, /kuchen|cheesecake|cupcake|dessert|\bcake|crumble|patisserie|churros/, { wide: true }),
  ketten: g('Kaffeeketten', 1, FOOD, /starbucks|joe & the juice|\bpret\b|costa coffee|dunkin/, { title: true }),
  matcha: g('Matcha', 2, ['Café'], /matcha/, { wide: true }),
  // Sehen und Erleben
  boot: g('Bootsfahrten', 1, SEE, /bootsanleger|bootstour|bootsfahrt|furs boot|\bferry\b|\bfahre\b|river cruise/),
  foto: g('Fotoautomaten', 1, SEE, /fotoautomat|fotobox|photo ?booth/),
  kino: g('Kinos', 1, SEE, /\b(luxus)?kino\b|cinema/),
  museum: g('Museen und Galerien', 2, ['Kultur', 'Sehen'], /museum|gallery|galerie|moderne kunst|kunstsammlung/),
  aussicht: g('Aussicht', 2, ['Sehen', 'Natur', 'Nachts'], /aussicht|(rundum|panorama|skyline|city|grad|gro(ss|ß)er|times square)[ -]?blick|dachterrasse|rooftop|viewpoint|observation/),
  shows: g('Shows und Konzerte', 2, ['Kultur', 'Nachts'], /musical|spektakel|jazz|shakespeare|\bshows?\b/, { wide: true }),
  kirchen: g('Kirchen', 1, ['Kultur', 'Sehen'], /abbey|cathedral|kathedrale|\bchurch\b|kirche/, { title: true }),
  hauser: g('Bunte Häuserzeilen', 1, ['Sehen'], /pastell|\bmews\b/),
  brucken: g('Brücken', 2, ['Sehen'], /\bbridge\b|brucke/, { title: true }),
  eisbahn: g('Eisbahnen', 1, ['Weihnachten', 'Sehen'], /eisbahn|\brink\b/),
  parks: g('Parks und Gärten', 2, ['Natur'], /\bpark\b|garten|garden/, { wide: true }),
  bars: g('Bars', 2, ['Nachts'], /cocktail|speakeasy|\bbar\b(?!-)/, { wide: true }),
  markte: g('Märkte', 3, [...FOOD, ...SEE, 'Shopping'], /market\b|markt\b|markthalle|mercado|marche/, { title: true }),
};
const flat = (t) => (t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
for (const x of Object.values(GROUPS)) x.is = new RegExp(flat(x.is.source), 'i'); // Akzente und Umlaute zählen nicht
const MARKET = /market|markt|mercado|marché/i;
export const isMarket = (p) => MARKET.test(p.title || '');

// Höchstens eine Gruppe je Ort. Genaues vor Allgemeinem, der Name vor der Kurzinfo (sonst Notiz), dort zählt das zuerst Genannte.
// Sagt beides nichts, etwa bei einem gerade erst eingetragenen Ort, hilft Googles Art ("dumpling restaurant").
const known = new Map();
export function groupOf(p) {
  const about = p.blurb || p.note || '', type = p.g?.type || '', key = `${p.cat}|${p.title}|${about}|${type}`;
  if (known.has(key)) return known.get(key);
  const title = flat(p.title), blurb = flat(about), all = Object.entries(GROUPS).filter(([, x]) => x.cats.includes(p.cat));
  const first = (list, t) => list.map(([k, x]) => [k, t.search(x.is)]).filter(([, i]) => i >= 0).sort((a, b) => a[1] - b[1])[0]?.[0];
  const sharp = all.filter(([, x]) => !x.wide && !x.title), wide = all.filter(([, x]) => x.wide), named = all.filter(([, x]) => x.title);
  const market = isMarket(p) && p.cat === 'Shopping';
  const hit = (!market && (first(sharp, title) || first(named.filter(([k]) => k !== 'markte'), title) || first(sharp, blurb) || first(wide, title) || first(wide, blurb))) || first(named, title) || (!market && type && (first(sharp, type) || first(wide, type))) || null;
  if (known.size > 3000) known.clear();
  known.set(key, hit);
  return hit;
}
export const limitOf = (kind, limits) => (limits?.[kind] > 0 ? limits[kind] : GROUPS[kind].max);

const MOST = 8; // mehr Orte je Duell will niemand vergleichen
// wanted: Orte, die alle wollen, das Beliebteste zuerst. duels: [gruppe, mitglied, [ids, liebster zuerst]].
// Entschieden ist eine Gruppe, wenn alle ihre Orte sortiert haben. Dann kommen nur die ersten `max` in den Plan.
// Orte, die in eine Gruppe gehören, bei denen aber noch eine Stimme fehlt: votes gibt je Ort Mitglied -> Stimme
export function waitingFor(places, votes, me, members) {
  const by = new Map();
  for (const p of places) {
    const v = votes(p), mine = v.get(me) || 0, open = members.filter((m) => !v.get(m)), kind = open.length && !p.decision && groupOf(p);
    // was andere gestimmt haben, sieht man erst nach der eigenen Stimme
    if (!kind || mine < 0 || (mine && members.some((m) => v.get(m) < 0))) continue;
    by.set(kind, [...(by.get(kind) || []), { p, mine: mine > 0, open }]);
  }
  return by;
}

export function groupsFor(wanted, { limits = {}, duels = [], members = [] } = {}) {
  const by = new Map();
  for (const p of wanted) { const k = groupOf(p); if (k) by.set(k, [...(by.get(k) || []), p]); }
  return Object.keys(GROUPS).filter((k) => by.get(k)?.length > 1).map((kind) => {
    const all = by.get(kind), list = all.slice(0, MOST), max = limitOf(kind, limits), needed = all.length > max;
    const ranks = new Map(duels.filter(([k, m]) => k === kind && members.includes(m)).map(([, m, ids]) => [m, ids.filter((id) => list.some((p) => p.id === id))]));
    const open = members.filter((m) => list.some((p) => !ranks.get(m)?.includes(p.id)));
    const decided = needed && !open.length && members.length > 0;
    const points = new Map(list.map((p) => [p.id, [...ranks.values()].reduce((n, ids) => n + ids.indexOf(p.id), 0)]));
    // Bei Gleichstand bleibt die Reihenfolge von `wanted`
    const ranked = decided ? [...list].sort((a, b) => points.get(a.id) - points.get(b.id)) : list;
    const tie = decided && points.get(ranked[max - 1].id) === points.get(ranked[max]?.id);
    return { kind, label: GROUPS[kind].label, max, needed, decided, open, ranks, tie, list: ranked, keep: decided ? ranked.slice(0, max) : [], drop: decided ? [...ranked.slice(max), ...all.slice(MOST)] : [] };
  });
}

// Sortieren durch Einfügen: wenige Fragen, immer zwei Orte. order: schon sortiert, todo: kommt noch dran.
export function duelOf(order, todo) {
  const out = [...order], rest = [...todo];
  if (!out.length && rest.length) out.push(rest.shift());
  let lo = 0, hi = out.length;
  const mid = () => (lo + hi) >> 1;
  const asks = (n) => Math.ceil(Math.log2(n + 1));
  return {
    pair: () => (rest.length ? [rest[0], out[mid()]] : null),
    pick(id) {
      if (!rest.length) return;
      if (id === rest[0]) hi = mid(); else lo = mid() + 1;
      if (lo >= hi) { out.splice(lo, 0, rest.shift()); lo = 0; hi = out.length; }
    },
    left: () => (rest.length ? asks(hi - lo) + rest.slice(1).reduce((n, _, i) => n + asks(out.length + 1 + i), 0) : 0),
    result: () => [...out],
  };
}

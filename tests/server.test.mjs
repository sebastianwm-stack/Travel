// Tests für den Server-Teil: Web-Push-Verschlüsselung, Maps-Auslesen, Tagesvorschlag, Schnittstelle.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { encryptPayload } from '../server/push.js';
import { parseList, listIdFromUrl } from '../server/maps.js';
import { parsePlaceUrl, createTrip } from '../server/api.js';
import { briefingFor } from '../server/briefing.js';
import { guessCat } from '../server/cats.js';
import worker from '../server/worker.js';
import { b64uEncode } from '../server/util.js';

// --- D1-Nachbau im Arbeitsspeicher ---
function memoryD1() {
  const db = new DatabaseSync(':memory:');
  const st = (sql, params = []) => ({
    sql,
    bind: (...p) => st(sql, p),
    first: async () => { const r = db.prepare(sql).get(...params); return r ? { ...r } : null; },
    all: async () => ({ results: db.prepare(sql).all(...params).map((r) => ({ ...r })) }),
    run: async () => ({ meta: { changes: db.prepare(sql).run(...params).changes } }),
  });
  return { prepare: (sql) => st(sql), batch: async (list) => { const out = []; for (const s of list) out.push(/^\s*select/i.test(s.sql || '') ? await s.all() : await s.run()); return out; } };
}

test('Web Push: Nachricht lässt sich mit dem Empfängerschlüssel wieder entschlüsseln (RFC 8291)', async () => {
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const uaPub = new Uint8Array(await crypto.subtle.exportKey('raw', ua.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const body = await encryptPayload({ p256dh: b64uEncode(uaPub), auth: b64uEncode(auth) }, 'Morgen: 09:00 Bagels');

  // Empfängerseite nachbauen
  const salt = body.slice(0, 16);
  const idlen = body[20];
  const asPub = body.slice(21, 21 + idlen);
  const cipher = body.slice(21 + idlen);
  const hmac = async (k, d) => new Uint8Array(await crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw', k, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), d));
  const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
  const te = (s) => new TextEncoder().encode(s);
  const asKey = await crypto.subtle.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, ua.privateKey, 256));
  const ikm = await hmac(await hmac(auth, shared), cat(te('WebPush: info\0'), uaPub, asPub, new Uint8Array([1])));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, cat(te('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, cat(te('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), cipher));
  assert.equal(plain[plain.length - 1], 2);
  assert.equal(new TextDecoder().decode(plain.slice(0, -1)), 'Morgen: 09:00 Bagels');
});

test('Maps: Listen-ID aus verschiedenen Linkformen', () => {
  assert.equal(listIdFromUrl('https://www.google.com/maps/@53.59,9.97,14z/data=!4m2!11m1!2srNY-AfUQ28LAF0akAz3W0m-ipRE4BA?entry=ttu'), 'rNY-AfUQ28LAF0akAz3W0m-ipRE4BA');
  assert.equal(listIdFromUrl('https://www.google.com/maps/placelists/list/AbCdEfGhIjKlMnOpQrSt'), 'AbCdEfGhIjKlMnOpQrSt');
  assert.equal(listIdFromUrl('https://example.com'), null);
});

test('Maps: Orte aus einer Antwort im Google-Format lesen', () => {
  const entry = (name, lat, lng, note) => [null, [null, null, 'X', null, `${name}, 1 Main St, New York`, [null, null, lat, lng], ['0x89c2:0x' + name.length]], name, note];
  const data = [[null, null, null, null, 'nyc', null, null, null, [entry('Apollo Bagels', 40.7268, -73.9876, 'lecker'), entry('High Line', 40.748, -74.0048, '')]]];
  const r = parseList(data);
  assert.equal(r.places.length, 2);
  assert.deepEqual([r.places[0].title, r.places[0].lat, r.places[0].lng, r.places[0].note], ['Apollo Bagels', 40.7268, -73.9876, 'lecker']);
});

test('Ortslink aus Google Maps', () => {
  const p = parsePlaceUrl('https://www.google.com/maps/place/Joe%27s+Pizza/@40.73,-74.00,17z/data=!3d40.7305503!4d-73.9995');
  assert.equal(p.title, "Joe's Pizza");
  assert.equal(p.lat, 40.7305503);
  assert.equal(parsePlaceUrl('https://example.com/x'), null);
});

test('Kategorien raten', () => {
  assert.equal(guessCat('Prince Street Pizza'), 'Essen');
  assert.equal(guessCat("Leon's Bagels"), 'Café');
  assert.equal(guessCat('MoMA'), 'Kultur');
});

test('Briefing nennt Uhrzeit und Gebuchtes', () => {
  const trip = { start: '2026-12-17', end: '2026-12-21', dest: 'New York', name: 'NY' };
  const m = briefingFor(trip, [
    { day: '2026-12-19', time: '22:00', title: 'Radio City', booked: 1, ord: 2 },
    { day: '2026-12-19', time: '09:00', title: 'Apollo Bagels', booked: 0, ord: 1 },
  ], '2026-12-19');
  assert.match(m.body, /^Start 09:00/);
  assert.match(m.body, /Gebucht: Radio City/);
});

test('Schnittstelle: Einrichten, Zugriff nur mit Link, Herzen und Kommentare', async () => {
  const env = { DB: memoryD1(), FILES: new Map() };
  const call = (path, { method = 'GET', body, token } = {}) => worker.fetch(new Request(`http://x/api${path}`, {
    method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined,
  }), env);

  let r = await call('/status');
  assert.equal((await r.json()).setup, false);
  r = await call('/setup', { method: 'POST', body: { trip: { name: 'Test', dest: 'New York', start: '2026-12-17', end: '2026-12-19' }, members: [{ key: 'S', name: 'Seb', role: 'admin' }, { key: 'M', name: 'Mama' }], places: [{ title: 'High Line', cat: 'Natur', lat: 40.748, lng: -74.0048, hearts: ['M'] }] } });
  const { links } = await r.json();
  assert.equal(links.length, 2);
  // zweites Einrichten verboten
  assert.equal((await call('/setup', { method: 'POST', body: { trip: { name: 'X' } } })).status, 403);
  // ohne Link kein Zugriff
  assert.equal((await call('/trip')).status, 401);
  assert.equal((await call('/trip', { token: 'x'.repeat(32) })).status, 401);

  const mama = links[1].token;
  const state = await (await call('/trip', { token: mama })).json();
  assert.equal(state.me.name, 'Mama');
  assert.equal(state.places.length, 1);
  assert.equal(state.hearts.length, 1);
  const pid = state.places[0].id;
  await call(`/places/${pid}/heart`, { method: 'POST', token: mama });
  await call('/comments', { method: 'POST', token: mama, body: { target: `place:${pid}`, body: 'Schön!' } });
  await call(`/places/${pid}`, { method: 'PATCH', token: mama, body: { day: '2026-12-18', time: '10:00' } });
  const s2 = await (await call('/trip', { token: links[0].token })).json();
  assert.equal(s2.hearts.length, 0);
  assert.equal(s2.comments[0].body, 'Schön!');
  assert.equal(s2.places[0].day, '2026-12-18');
  // Mitglied einladen nur als Reiseleitung
  assert.equal((await call('/members', { method: 'POST', token: mama, body: { name: 'Lena' } })).status, 403);
  const inv = await (await call('/members', { method: 'POST', token: links[0].token, body: { name: 'Lena' } })).json();
  assert.ok(inv.token.length >= 20);
});

test('Einladungen: einmal gültig, offene Plätze, getrennte Reisen', async () => {
  const env = { DB: memoryD1(), FILES: new Map() };
  const call = async (path, { method = 'GET', body, token } = {}) => {
    const r = await worker.fetch(new Request(`http://x/api${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }), env);
    return { status: r.status, data: await r.json() };
  };
  const setup = await call('/setup', { method: 'POST', body: { trip: { name: 'NY' }, members: [{ key: 'S', name: 'Seb', role: 'admin' }, { key: 'M', name: 'Mama' }] } });
  const admin = setup.data.links[0].token;
  const inv = await call('/invites', { method: 'POST', token: admin, body: {} });
  const info = await call(`/invite/${inv.data.code}`);
  assert.equal(info.data.trip.name, 'NY');
  assert.deepEqual(info.data.seats.map((x) => x.name), ['Mama']);
  // Mama übernimmt ihren Platz
  const joined = await call('/join', { method: 'POST', body: { code: inv.data.code, seat: info.data.seats[0].id } });
  const me = await call('/trip', { token: joined.data.token });
  assert.equal(me.data.me.name, 'Mama');
  // Einmal-Link ist verbraucht
  assert.equal((await call('/join', { method: 'POST', body: { code: inv.data.code, name: 'Fremd' } })).status, 404);
  // Gruppen-Link: mehrere neue Personen
  const multi = await call('/invites', { method: 'POST', token: admin, body: { multi: true } });
  const a = await call('/join', { method: 'POST', body: { code: multi.data.code, name: 'Lena' } });
  const b = await call('/join', { method: 'POST', body: { code: multi.data.code, name: 'Tom' } });
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  // Nur Reiseleitung lädt ein
  assert.equal((await call('/invites', { method: 'POST', token: a.data.token, body: {} })).status, 403);
  // Zweite Reise ist von der ersten getrennt
  const second = await call('/trips', { method: 'POST', token: admin, body: { trip: { name: 'Freunde' } } });
  const s2 = await call('/trip', { token: second.data.links[0].token });
  assert.equal(s2.data.trip.name, 'Freunde');
  assert.equal(s2.data.members.length, 1);
  const lena = await call('/trip', { token: a.data.token });
  assert.equal(lena.data.trip.name, 'NY');
});

test('Bildsuche: Suchbegriffe und Auswahl', async () => {
  const { searchTerms, fromWikipedia, similarity } = await import('../public/js/images.js');
  assert.equal(searchTerms('Brooklyn Bridge zu Fuß').full, 'Brooklyn Bridge');
  assert.deepEqual(searchTerms('One World Trade Center und 9/11 Memorial').parts, ['One World Trade Center', '9', '11 Memorial'].filter((x) => x.length > 2));
  assert.equal(searchTerms('Bootstour zur Freiheitsstatue').full, 'Statue of Liberty');
  assert.ok(similarity('High Line', 'High Line') === 1);
  // Gefälschte Wikipedia-Antwort: Logo wird übersprungen, passender Artikel genommen
  const fake = async () => ({ ok: true, status: 200, json: async () => ({ query: { pages: {
    1: { pageid: 1, index: 1, title: 'MoMA PS1', thumbnail: { source: 'https://x/logo.svg/960px-logo.svg.png' } },
    2: { pageid: 2, index: 2, title: 'Museum of Modern Art', thumbnail: { source: 'https://x/moma.jpg' }, coordinates: [{ lat: 40.7614, lon: -73.9776 }] },
    3: { pageid: 3, index: 3, title: 'High Line', thumbnail: { source: 'https://x/hl.jpg' } },
  } } }) });
  const r = await fromWikipedia({ title: 'High Line', lat: 40.748, lng: -74.0048 }, 'New York', fake);
  assert.equal(r.url, 'https://x/hl.jpg');
  // Zu allgemein: kein Bild statt irgendeines Hotels
  assert.equal(await fromWikipedia({ title: 'Ankommen, Hotel, erster Abendspaziergang' }, 'New York', fake), null);
});

test('Schema lässt sich mehrfach ausführen (neue Isolates)', async () => {
  const { SCHEMA } = await import('../server/schema.js');
  const db = new DatabaseSync(':memory:');
  const stmts = SCHEMA.split(';').map((s) => s.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').trim()).filter(Boolean);
  for (let round = 0; round < 2; round++) for (const s of stmts) db.exec(s);
  assert.ok(stmts.every((s) => /IF NOT EXISTS/.test(s)), 'jedes CREATE braucht IF NOT EXISTS');
});

test('Tagesgerüst: Vorschläge passen zum Abschnitt, belegte Abschnitte bleiben frei', async () => {
  const { draftPlan } = await import('../public/js/planner.js');
  const at = (i) => ({ lat: 40.72 + i * 0.001, lng: -73.99 });
  const places = [
    { id: 'cafe', cat: 'Café', title: 'Bagels', ...at(0), hearts: 2 },
    { id: 'pizza', cat: 'Essen', title: 'Pizza', ...at(1), hearts: 1 },
    { id: 'park', cat: 'Natur', title: 'Park', ...at(2), hearts: 3 },
    { id: 'shop', cat: 'Shopping', title: 'Laden', ...at(3) },
    { id: 'lights', cat: 'Weihnachten', title: 'Christmas lights', ...at(4) },
    { id: 'fixed', cat: 'Kultur', title: 'Show', ...at(5), day: '2026-12-19', time: '20:00' },
  ];
  const d = draftPlan(places, ['2026-12-18', '2026-12-19', '2026-12-20'], { start: '2026-12-18', end: '2026-12-20' });
  assert.deepEqual(Object.keys(d['2026-12-18']).filter((s) => s !== 'abend'), [], 'Anreisetag nur abends');
  const mid = d['2026-12-19'];
  assert.equal(mid.abend, undefined, 'Abend ist durch die Show belegt');
  if (mid.frueh) assert.equal(mid.frueh.pick, 'cafe');
  if (mid.mittag) assert.equal(mid.mittag.pick, 'pizza');
  const picks = Object.values(d).flatMap((x) => Object.values(x).map((e) => e.pick));
  assert.equal(new Set(picks).size, picks.length, 'kein Ort doppelt vorgeschlagen');
});

test('Tagesgerüst: Abreisetag bleibt nah an der Unterkunft, Abschnitte folgen der Route', async () => {
  const { draftPlan, km } = await import('../public/js/planner.js');
  const home = { lat: 40.711, lng: -74.010 };
  const P = (id, cat, lat, lng, hearts = 0) => ({ id, title: id, cat, lat, lng, hearts });
  const places = [
    P('cafe-nah', 'Café', 40.713, -74.008), P('cafe-weit', 'Café', 40.760, -73.980, 2),
    P('sehen-a', 'Sehen', 40.720, -74.000), P('essen-a', 'Essen', 40.721, -73.999), P('sehen-b', 'Sehen', 40.722, -73.998),
    P('essen-weit', 'Essen', 40.735, -73.990),
  ];
  const days = ['2026-12-18', '2026-12-19'];
  const d = draftPlan(places, days, { start: '2026-12-18', end: '2026-12-19', home });
  const leave = d['2026-12-19'];
  assert.equal(leave.frueh?.pick, 'cafe-nah', 'Frühstück am Abreisetag in Hotelnähe, trotz mehr Herzen weiter weg');
  for (const e of Object.values(leave)) {
    const p = places.find((x) => x.id === e.pick);
    assert.ok(km(home, p) < 2.5, `${p.id} zu weit weg für den Abreisetag`);
  }
});

test('U-Bahn-Router: plausible Fahrzeiten aus dem MTA-Fahrplan', async () => {
  const { routerFor, ttOf } = await import('../public/js/transit/index.js');
  const hotel = { lat: 40.7114, lng: -74.0102 }; // Lower Manhattan
  const r = await routerFor([hotel]);
  assert.ok(r, 'New York hat ein Netz');
  const ts = r.trip(hotel, { lat: 40.758, lng: -73.9855 }, { date: '2026-12-18' }); // Times Square
  assert.equal(ts.mode, 'transit');
  assert.ok(ts.min >= 15 && ts.min <= 35, `Times Square ${ts.min} Min.`);
  assert.ok(ts.lines.length >= 1 && ts.lines[0].color.startsWith('#'));
  const near = r.trip(hotel, { lat: 40.7128, lng: -74.0060 }, { date: '2026-12-18' }); // ein paar Blocks
  assert.equal(near.mode, 'walk');
  const dyker = r.trip(hotel, { lat: 40.6168, lng: -74.0183 }, { date: '2026-12-20' });
  assert.ok(dyker.min >= 40 && dyker.min <= 75, `Dyker Heights ${dyker.min} Min.`);
  // Wochenende: B und W fahren nicht
  const sun = r.trip(hotel, { lat: 40.758, lng: -73.9855 }, { date: '2026-12-20' });
  assert.ok(!sun.lines.some((l) => l.name === 'B' || l.name === 'W'));
  // außerhalb des Netzes kein Router
  assert.equal(await routerFor([{ lat: 52.52, lng: 13.40 }]), null);
  assert.equal(ttOf(null), null);
});

test('Reiserahmen: Flugzeiten bestimmen die freien Abschnitte an An- und Abreisetag', async () => {
  const { frameOf, daySlots } = await import('../public/js/frame.js');
  const trip = { start: '2026-12-17', end: '2026-12-21' };
  const items = [
    { kind: 'flight', data: { dir: 'hin', date: '2026-12-17', dep: '10:15', arr: '13:05', from: 'FRA', to: 'JFK' } },
    { kind: 'flight', data: JSON.stringify({ dir: 'rueck', date: '2026-12-21', dep: '18:30', from: 'JFK', to: 'FRA' }) },
    { kind: 'stay', data: { checkout: '12:00' } },
  ];
  const fr = frameOf(trip, items);
  assert.equal(fr.arrive.hotelAt, '15:30'); // 13:05 + 75 Min. Einreise + 70 Min. Fahrt, aufgerundet
  assert.equal(fr.leave.leaveAt, '14:15');  // 18:30 − 3 Std. − 70 Min. Fahrt
  assert.equal(fr.leave.checkout, '12:00');
  assert.deepEqual(daySlots('2026-12-17', { ...trip, frame: fr }), ['nachmittag', 'abend']);
  assert.deepEqual(daySlots('2026-12-21', { ...trip, frame: fr }), ['frueh', 'vormittag', 'mittag']);
  assert.deepEqual(daySlots('2026-12-19', { ...trip, frame: fr }), ['frueh', 'vormittag', 'mittag', 'nachmittag', 'abend']);
  // ohne Uhrzeiten wie bisher
  const none = frameOf(trip, [{ kind: 'flight', data: {} }]);
  assert.deepEqual(daySlots('2026-12-17', { ...trip, frame: none }), ['abend']);
  assert.deepEqual(daySlots('2026-12-21', { ...trip, frame: none }), ['frueh', 'vormittag']);
});

test('Wetter: Vorhersage für nahe Tage, übliche Werte für ferne, alles zwischengespeichert', async () => {
  const { weatherFor, wetDays, weatherSentence } = await import('../server/weather.js');
  const store = new Map();
  const env = { FILES: { get: async (k) => store.get(k) ?? null, put: async (k, v) => { store.set(k, v); } } };
  const today = new Date().toISOString().slice(0, 10);
  const add = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const trip = { start: add(today, 14), end: add(today, 18), tz: 'UTC' };
  let calls = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    calls++;
    const u = new URL(url);
    const s = u.searchParams.get('start_date'), e = u.searchParams.get('end_date');
    const days = []; for (let d = s; d <= e; d = add(d, 1)) days.push(d);
    const daily = u.hostname.startsWith('archive')
      ? { time: days, temperature_2m_max: days.map(() => 6), temperature_2m_min: days.map(() => 0), precipitation_sum: days.map((_, i) => (i % 2 ? 3 : 0)), snowfall_sum: days.map(() => 0) }
      : { time: days, weather_code: days.map(() => 63), temperature_2m_max: days.map(() => 5.4), temperature_2m_min: days.map(() => 1.2), precipitation_probability_max: days.map(() => 80), snowfall_sum: days.map(() => 0) };
    return new Response(JSON.stringify({ daily }), { status: 200 });
  };
  try {
    const wx = await weatherFor(env, trip, { lat: 40.71, lng: -74.01 });
    assert.equal(wx[trip.start].kind, 'forecast');
    assert.equal(wx[trip.start].tmax, 5);
    assert.equal(wx[trip.end].kind, 'typical');
    assert.equal(wx[trip.end].tmax, 6);
    assert.ok(wetDays(wx)[trip.start], 'Regen angesagt');
    assert.ok(!wetDays(wx)[trip.end], 'übliche Werte lösen keinen Regentag aus');
    assert.match(weatherSentence(wx[trip.start]), /1 bis 5 Grad, Regen wahrscheinlich/);
    const n = calls;
    await weatherFor(env, trip, { lat: 40.71, lng: -74.01 });
    assert.equal(calls, n, 'zweites Mal aus dem Zwischenspeicher');
  } finally { globalThis.fetch = realFetch; }
});

test('Abendbriefing nennt Landung, Abfahrt zum Flughafen und Wetter', async () => {
  const { frameOf } = await import('../public/js/frame.js');
  const trip = { start: '2026-12-17', end: '2026-12-21', dest: 'New York', name: 'NYC' };
  const frame = frameOf(trip, [
    { kind: 'flight', data: { dir: 'hin', date: '2026-12-17', dep: '10:15', arr: '13:05', from: 'FRA', to: 'JFK' } },
    { kind: 'flight', data: { dir: 'rueck', date: '2026-12-21', dep: '18:30', from: 'JFK' } },
  ]);
  const first = briefingFor(trip, [], '2026-12-17', { frame, wx: { '2026-12-17': { kind: 'forecast', tmin: 1, tmax: 5, rain: 10, snow: 0 } } });
  assert.match(first.body, /Abflug 10:15 in FRA, Landung 13:05 in JFK, im Hotel ca\. 15:30/);
  assert.match(first.body, /1 bis 5 Grad, eher trocken/);
  const last = briefingFor(trip, [], '2026-12-21', { frame });
  assert.match(last.body, /Check-out bis 11:00, ab zum Flughafen um 14:15/);
});

test('Google Places: Schlüssel prüfen, Orte zuordnen, Foto ausliefern, Schlüssel bleibt geheim', async () => {
  const env = { DB: memoryD1(), FILES: new Map() };
  const handle = (e, path, { method = 'GET', body, token } = {}) => worker.fetch(new Request(`http://x/api${path}`, {
    method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined,
  }), e);
  const setup = await handle(env, '/setup', { method: 'POST', body: { trip: { name: 'NYC', dest: 'New York', start: '2026-12-17', end: '2026-12-21' }, members: [{ key: 'S', name: 'Seb', role: 'admin' }], places: [
    { title: "Joe's Pizza", area: 'West Village', lat: 40.7306, lng: -74.0021, cat: 'Essen' },
    { title: 'Irgendwas Unbekanntes', lat: 40.70, lng: -73.90 },
  ] } });
  const { links } = await setup.json();
  const token = links[0].token;
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    calls.push(u);
    if (u.includes('/media?')) return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } });
    if (opts.headers?.['x-goog-api-key'] !== 'AIzaTESTTESTTESTTESTTESTTESTTESTTEST123') return new Response(JSON.stringify({ error: { message: 'API key not valid' } }), { status: 400 });
    const body = JSON.parse(opts.body || '{}');
    if (/Joe/.test(body.textQuery || '')) return Response.json({ places: [{ id: 'ChIJjoe', displayName: { text: "Joe's Pizza" }, location: { latitude: 40.7306, longitude: -74.0022 }, rating: 4.5, userRatingCount: 12000, regularOpeningHours: { weekdayDescriptions: ['Montag: 10:00–02:00'] }, photos: [{ name: 'places/ChIJjoe/photos/abc', authorAttributions: [{ displayName: 'Ana' }] }] }] });
    return Response.json({ places: [] });
  };
  const call = (path, init = {}) => handle(env, path, { ...init, token });
  try {
    let r = await call('/trip', { method: 'PATCH', body: { gkey: 'AIzaFALSCHFALSCHFALSCHFALSCHFALSCH12' } });
    assert.equal(r.status, 400, 'falscher Schlüssel wird abgelehnt');
    r = await call('/trip', { method: 'PATCH', body: { gkey: 'AIzaTESTTESTTESTTESTTESTTESTTESTTEST123' } });
    assert.equal(r.status, 200);
    r = await call('/google/fill', { method: 'POST' });
    const fill = await r.json();
    assert.equal(fill.left, 0);
    const state = await (await call('/trip')).json();
    assert.ok(!JSON.stringify(state).includes('AIzaTEST'), 'Schlüssel geht nie an die App');
    assert.equal(state.trip.google, true);
    const joe = state.places.find((p) => p.title === "Joe's Pizza");
    assert.equal(joe.g.rating, 4.5);
    assert.equal(joe.g.photo, true);
    assert.equal(joe.g.by, 'Ana');
    const other = state.places.find((p) => p.title === 'Irgendwas Unbekanntes');
    assert.equal(other.g, null, 'kein falscher Treffer');
    assert.equal(other.gTried, true);
    const ph = await handle(env, `/gphoto/${joe.id}`, {});
    assert.equal(ph.status, 200);
    assert.equal(ph.headers.get('content-type'), 'image/jpeg');
    assert.ok(calls.some((c) => c.includes('/places/ChIJjoe/photos/abc/media')));
    // Schlüssel weg: keine veralteten Google-Daten mehr. Schlüssel wieder da: sofort zurück
    const joeNow = async () => (await (await call('/trip')).json()).places.find((p) => p.id === joe.id);
    await call('/trip', { method: 'PATCH', body: { gkey: '' } });
    assert.equal((await joeNow()).g, null);
    await call('/trip', { method: 'PATCH', body: { gkey: 'AIzaTESTTESTTESTTESTTESTTESTTESTTEST123' } });
    assert.equal((await joeNow()).g.rating, 4.5);
    // Kostenbremse: gezählt wird jeder Abruf, am Limit geht nichts mehr an Google
    const { LIMITS, googleMonth, fillPlaces } = await import('../server/google.js');
    const count = async (k) => Number((await env.DB.prepare('SELECT v FROM meta WHERE k = ?').bind(`google:${googleMonth()}:${k}`).first())?.v || 0);
    assert.equal(googleMonth(Date.parse('2027-01-01T05:00:00Z')), '2026-12');
    assert.equal(await count('fotos'), 1);
    assert.ok(await count('abgleich') >= 2);
    for (const [k, v] of Object.entries(LIMITS)) await env.DB.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(`google:${googleMonth()}:${k}`, String(v - 1)).run();
    calls.length = 0;
    assert.equal((await handle(env, `/gphoto/${joe.id}`, {})).status, 200);
    assert.equal((await handle(env, `/gphoto/${joe.id}`, {})).status, 404);
    assert.equal((await call('/google/search?q=Joe')).status, 200);
    assert.notEqual((await call('/google/search?q=Joe')).status, 200);
    assert.equal(calls.length, 2);
    // Abgleich am Limit: Ort bleibt offen und kommt nächsten Monat dran
    await env.DB.prepare("UPDATE meta SET v = '99999' WHERE k LIKE 'google:%'").run();
    await env.DB.prepare("UPDATE places SET gtried = 0 WHERE title = 'Irgendwas Unbekanntes'").run();
    const t = await env.DB.prepare('SELECT * FROM trips').first();
    assert.equal((await fillPlaces(env, t)).left, 1);
    assert.equal(calls.length, 2);
  } finally { globalThis.fetch = realFetch; }
});

test('Kurzinfos: einmal je Ort, Hausregeln im Text, ohne neue Orte kein KI-Aufruf', async () => {
  const { writeBlurbs, dailyBlurbs, cleanBlurb } = await import('../server/blurbs.js');
  const env = { DB: memoryD1(), FILES: new Map() };
  const handle = (path, { method = 'GET', body, token } = {}) => worker.fetch(new Request(`http://x/api${path}`, {
    method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined,
  }), env);
  const setup = await handle('/setup', { method: 'POST', body: { trip: { name: 'NYC', dest: 'New York', start: '2026-12-17', end: '2026-12-21' }, members: [{ key: 'S', name: 'Seb', role: 'admin' }], places: [
    { title: "Joe's Pizza", area: 'West Village', cat: 'Essen', note: 'Anni: Klassiker' }, { title: 'High Line', cat: 'Natur' },
  ] } });
  const { links } = await setup.json();
  let calls = 0;
  env.AI = { run: async (model, input) => {
    calls++;
    const n = input.messages[1].content.split('\n').length;
    return { response: { items: Array.from({ length: n }, (_, k) => ({ i: k + 1, text: k ? 'Alte Bahntrasse als Park – schön bei Sonnenuntergang.' : '„Der“ Klassiker für ein Stück Käsepizza auf die Hand, abends lange Schlange.', verdict: k ? 'top' : 'ok' })) } };
  } };
  const r = await writeBlurbs(env, {});
  assert.equal(r.written, 2);
  assert.equal(r.left, 0);
  const state = await (await handle('/trip', { token: links[0].token })).json();
  const hl = state.places.find((p) => p.title === 'High Line');
  assert.equal(hl.blurbV, 'top');
  assert.ok(!/[–—]/.test(hl.blurb), 'keine Gedankenstriche');
  assert.ok(!/[„“]/.test(state.places.find((p) => p.title === "Joe's Pizza").blurb), 'gerade Anführungszeichen');
  // nichts Neues: kein Aufruf, auch nicht am selben Tag nochmal
  const before = calls;
  await writeBlurbs(env, {});
  assert.equal(calls, before);
  const d1 = await dailyBlurbs(env, Date.parse('2026-11-19T07:00:00Z'));
  const d2 = await dailyBlurbs(env, Date.parse('2026-11-19T08:00:00Z'));
  assert.equal(d2.skipped, true);
  assert.equal(d1.written, 0);
  assert.equal(calls, before);
  assert.equal(cleanBlurb('a'.repeat(300)).length <= 232, true);
});

test('Für unterwegs: Kacheln decken das Gebiet aller Orte ab, Fotos aus Google und Wikipedia', async () => {
  globalThis.window ||= {};
  const { tileList, photoList } = await import('../public/js/offline.js');
  const pts = [{ lat: 40.7114, lng: -74.0102 }, { lat: 40.7587, lng: -73.9787 }, { lat: 40.6168, lng: -74.0183 }];
  const urls = tileList(pts, 'https://t/{z}/{x}/{y}.pbf', 14);
  assert.ok(urls.length > 50 && urls.length < 200, `${urls.length} Kacheln`);
  assert.ok(urls.includes('https://t/14/4823/6160.pbf'), 'Kachel am Hotel dabei');
  assert.equal(new Set(urls).size, urls.length);
  const ph = photoList([{ id: 'a', g: { photo: true, v: 'x' } }, { id: 'b', image: 'https://upload.wikimedia.org/x.jpg' }, { id: 'c' }]);
  assert.deepEqual(ph.map((p) => p.url), ['/api/gphoto/a?v=x', 'https://upload.wikimedia.org/x.jpg']);
});

const LISSABON = { lat: 38.7078, lng: -9.1366, zoom: 12, box: [-9.2298, 38.6914, -9.0863, 38.7968] };

test('Suche: Orte, sonst Unterkunft, sonst Reiseziel geben die Richtung vor; ohne Photon kein Warten', async () => {
  const { regionOfBox } = await import('../public/js/geo.js');
  const { searchNear } = await import('../public/js/locate.js');
  const { S } = await import('../public/js/state.js');
  const { searchPlaces } = await import('../public/js/search.js');
  assert.deepEqual(regionOfBox(38.7078, -9.1366, [-9.2298, 38.7968, -9.0863, 38.6914]), LISSABON);
  assert.equal(regionOfBox(39.6, -8, [-9.5, 42.2, -6.2, 36.9]).zoom, 6);

  const real = globalThis.fetch;
  const urls = [];
  const hit = { geometry: { coordinates: [-9.14, 38.71] }, properties: { name: 'Mercado', city: 'Lisbon', osm_key: 'amenity' } };
  try {
    S.data = { trip: { id: 't', dest: 'Lissabon', hotel: null, region: LISSABON }, places: [{ title: 'Alfama', lat: null, lng: null }] };
    globalThis.fetch = async (u) => { urls.push(new URL(u)); return Response.json({ features: [hit] }); };
    assert.equal((await searchPlaces('Mercado', searchNear()))[0].title, 'Mercado');
    assert.equal(urls[0].searchParams.get('lat'), '38.7078');
    assert.equal(urls[0].searchParams.get('bbox'), null);
    // ganzes Land: erst nur im Gebiet, ohne Treffer dann überall
    urls.length = 0;
    globalThis.fetch = async (u) => { urls.push(new URL(u)); return Response.json({ features: urls.length > 1 ? [hit] : [] }); };
    assert.equal((await searchPlaces('Mercado', { lat: 39.6, lng: -8, zoom: 6, box: [-9.5, 36.9, -6.2, 42.2] })).length, 1);
    assert.deepEqual(urls.map((u) => u.searchParams.get('bbox')), ['-9.500,36.900,-6.200,42.200', null]);
    // Unterkunft geht vor Reiseziel, Orte gehen vor Unterkunft
    S.data.trip.hotel = { name: 'H', lat: 1, lng: 2 };
    assert.deepEqual(searchNear(), { lat: 1, lng: 2 });
    S.data.places.push({ title: 'X', lat: 3, lng: 4 });
    assert.deepEqual(searchNear(), { lat: 3, lng: 4 });
    // nicht erreichbar: nur einmal probieren
    urls.length = 0;
    globalThis.fetch = async (u) => { urls.push(u); throw new TypeError('Load failed'); };
    await assert.rejects(searchPlaces('Mercado', null));
    await assert.rejects(searchPlaces('Mercado', null));
    assert.equal(urls.length, 1);
  } finally { globalThis.fetch = real; S.data = null; }
});

test('Lage nachschlagen: nur sichere Treffer', async () => {
  const { pickSure, pickAddress, addressQueries, titleQuery } = await import('../public/js/geo.js');
  const region = LISSABON;
  const r = (title, lng, lat, x = {}) => ({ title, lng, lat, address: '', post: '', key: 'tourism', type: 'house', ...x });
  const pick = (title, res, area = '') => pickSure({ title, area }, res, 'Lissabon', region);

  assert.deepEqual(pick('Torre de Belém Lissabon', [r('Torre de Belém', -9.216, 38.6916)]), { lat: 38.6916, lng: -9.216, approx: false });
  // Gegend im Titel steht beim Treffer in der Adresse, Zusätze zählen nicht
  assert.ok(pick('Café Azul Chiado – noch nicht reserviert', [r('Café Azul', -9.14, 38.71, { key: 'amenity', address: 'Rua 1, Chiado, Lisbon' })]));
  // Viertel und Straßen: ungefähr
  assert.equal(pick('Alfama', [r('Alfama', -9.13, 38.71, { key: 'place', type: 'district' })]).approx, true);
  // nicht sicher: halber Name, anderer Ort, falsche Stadt, Allerweltswort, kein Ort
  assert.equal(pick('Hotel Azul am Hafen', [r('Hotel Azul', -9.14, 38.71)]), null);
  assert.equal(pick('Café Azul', [r('Café Azul Belém', -9.2, 38.7)]), null);
  assert.equal(pick('Torre de Belém', [r('Torre de Belém', -46.6, -23.5)]), null);
  assert.equal(pick('Frühstück', [r('Frühstück', -9.14, 38.71, { key: 'amenity' })]), null);
  assert.equal(pick('Lissabon Mai 2030 – Datum offen', [r('Lisbon', -9.13, 38.7, { key: 'place' })]), null);
  // zwei Filialen: nur, wenn die Gegend entscheidet
  const two = [r('Pão Bom', -9.14, 38.71, { address: 'Rua 1, Chiado' }), r('Pão Bom', -9.2, 38.7, { address: 'Rua 2, Belém' })];
  assert.equal(pick('Pão Bom', two), null);
  assert.equal(pick('Pão Bom', two, 'Belém').lng, -9.2);

  // Adresse in der Gegend: genau nur mit Hausnummer; ohne Straße keine Suche
  const cafe = { title: 'Café Unbekannt', area: '12 Rua Azul, Lissabon 1200-109' };
  assert.deepEqual(addressQueries(cafe, 'Lissabon'), ['12 Rua Azul, Lissabon 1200-109', '12 Rua Azul, Lissabon']);
  assert.deepEqual(addressQueries({ title: 'Günstig essen', area: 'Lissabon (u. a. Rua Azul 3)' }, 'Lissabon'), []);
  assert.deepEqual(addressQueries({ title: 'Lissabon', area: '12 Rua Azul' }, 'Lissabon'), []);
  assert.equal(titleQuery({ title: 'Lissabon 🎉' }, 'Lissabon'), null);
  const rua = [r('Rua Azul', -9.2, 38.7, { type: 'area', address: 'Rua Azul, Belém, 1300-001' }), r('', -9.14, 38.71, { address: '12, Rua Azul, Chiado, 1200-109' })];
  assert.deepEqual(pickAddress(cafe, rua, 'Lissabon', region), { lat: 38.71, lng: -9.14, approx: false });
  assert.equal(pickAddress({ ...cafe, area: '14 Rua Azul, Lissabon 1200-109' }, rua, 'Lissabon', region).approx, true);
  assert.equal(pickAddress({ ...cafe, area: '12 Rua Verde, Lissabon' }, rua, 'Lissabon', region), null);
});

test('Lage nachschlagen auf dem Server: beim Abruf, einmal je Ort, bei Störung Pause', async () => {
  const { locatePlaces } = await import('../server/geo.js');
  const files = new Map();
  const env = { DB: memoryD1(), FILES: { get: async (k) => files.get(k) ?? null, put: async (k, v) => { files.set(k, v); } } };
  const jobs = [];
  const call = (path, { method = 'GET', body, token } = {}) => worker.fetch(new Request(`http://x/api${path}`, {
    method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined,
  }), env, { waitUntil: (p) => jobs.push(p) });
  const real = globalThis.fetch;
  const asked = [];
  let down = false;
  const nom = (name, lat, lon, x = {}) => ({ name, lat: String(lat), lon: String(lon), category: 'tourism', place_rank: 30, display_name: `${name}, Lisbon`, boundingbox: ['38.6914', '38.7968', '-9.2298', '-9.0863'], ...x });
  globalThis.fetch = async (u) => {
    const url = new URL(u);
    if (down) return new Response('', { status: 429 });
    const q = url.searchParams.get('q'); asked.push(q);
    return Response.json(q === 'Lissabon' ? [nom('Lisbon', 38.7078, -9.1366)] : /^Torre de/.test(q) ? [nom('Torre de Belém', 38.6916, -9.216)] : []);
  };
  try {
    const { links } = await (await call('/setup', { method: 'POST', body: { trip: { name: 'T', dest: 'Lissabon' }, members: [{ key: 'A', name: 'A', role: 'admin' }], places: [{ title: 'Torre de Belém' }] } })).json();
    const token = links[0].token;
    const get = async () => (await call('/trip', { token })).json();
    assert.equal((await get()).locating, true);
    await Promise.all(jobs);
    let s = await get();
    assert.equal(s.locating, undefined);
    assert.deepEqual([s.places[0].lat, s.places[0].approx], [38.6916, false]);
    assert.deepEqual(s.trip.region.box, [-9.2298, 38.6914, -9.0863, 38.7968]);
    assert.deepEqual(asked, ['Lissabon', 'Torre de Belém, Lissabon']);

    // Unauffindbares nur einmal, nach Umbenennen wieder
    const { id } = await (await call('/places', { method: 'POST', token, body: { title: 'Irgendwas Schönes' } })).json();
    const trip = { id: s.trip.id, dest: 'Lissabon', region: JSON.stringify({ ...s.trip.region, dest: 'Lissabon' }) };
    assert.equal((await locatePlaces(env, trip, { gap: 0 })).found, 0);
    assert.equal((await get()).locating, undefined);
    await call(`/places/${id}`, { method: 'PATCH', token, body: { title: 'Torre de Belém' } });
    assert.equal((await locatePlaces(env, trip, { gap: 0 })).found, 1);
    // von Hand geht immer
    await call(`/places/${id}`, { method: 'PATCH', token, body: { lat: 1, lng: 2 } });
    assert.equal((await get()).places.find((p) => p.id === id).lat, 1);

    // Suche auf Knopfdruck: am Reiseziel, sonst überall, Wiederholung aus dem Speicher
    asked.length = 0;
    const search = async (q) => call(`/search?q=${encodeURIComponent(q)}`, { token });
    const hits = (await (await search('torre de belem')).json()).results;
    assert.deepEqual([hits[0].title, hits[0].lat], ['Torre de Belém', 38.6916]);
    await search('torre de belem');
    await search('Xyz');
    assert.deepEqual(asked, ['Xyz, Lissabon', 'Xyz']);
    assert.equal((await call('/search?q=abc')).status, 401);

    // Dienst gestört: nichts als erledigt markieren, zehn Minuten Ruhe
    await call('/places', { method: 'POST', token, body: { title: 'Noch ein Ort' } });
    down = true;
    assert.match((await locatePlaces(env, trip, { gap: 0 })).error, /429/);
    assert.equal((await locatePlaces(env, trip, { gap: 0 })).busy, true);
    assert.equal((await search('Neu')).status, 502);
    assert.equal((await get()).locating, true);
    await Promise.all(jobs);
  } finally { globalThis.fetch = real; }
});

test('Karte: Symbol nach Name, sonst nach Art; Ausschnitt dort, wo die meisten Orte liegen', async () => {
  const { pinLook, hotspot } = await import('../public/js/map.js');
  const { CATS } = await import('../public/js/themes.js');
  assert.deepEqual(pinLook({ title: 'Canteen Alfama', cat: 'Sehen' }), { icon: 'essen', ...CATS.Essen });
  assert.equal(pinLook({ title: 'Hotel Beispiel', cat: 'Sehen' }).icon, 'bett');
  assert.equal(pinLook({ title: 'Mercado Market', cat: 'Essen' }).icon, 'essen');
  assert.equal(pinLook({ title: 'Flea Market', cat: 'Sehen' }).icon, 'tasche');
  assert.equal(pinLook({ title: 'Torre de Belém', cat: 'Sehen' }).icon, 'kamera');
  assert.equal(pinLook({ title: 'Irgendwas', cat: 'gibt es nicht' }).icon, 'kamera');
  const h = hotspot([{ lat: 38.71, lng: -9.14 }, { lat: 38.712, lng: -9.138 }, { lat: 38.711, lng: -9.142 }, { lat: 38.9, lng: -9.4 }]);
  assert.ok(Math.abs(h.lat - 38.711) < 0.001);
  assert.equal(hotspot([]), null);
});

test('MCP: Assistent trägt Orte ein, ist aber kein Mitglied, und sein Schlüssel gilt nur dort', async () => {
  const env = { DB: memoryD1(), FILES: new Map() };
  const handle = (path, { method = 'GET', body, token } = {}) => worker.fetch(new Request(`http://x${path}`, {
    method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined,
  }), env);
  const setup = await handle('/api/setup', { method: 'POST', body: { trip: { name: 'Lissabon', dest: '', start: '2027-03-01', end: '2027-03-03' }, members: [{ key: 'A', name: 'Ada', role: 'admin' }], places: [{ title: 'Alfama', lat: 38.71, lng: -9.13 }] } });
  const admin = (await setup.json()).links[0].token;
  const { id: aid, token } = await (await handle('/api/members', { method: 'POST', token: admin, body: { name: 'Robo', role: 'assistant' } })).json();
  assert.match(token, /^mcp_/);
  const rpc = (body, t = token, path = '/mcp') => handle(path, { method: 'POST', body: { jsonrpc: '2.0', id: 1, ...body }, token: t });
  const tool = async (name, args = {}) => { const { result } = await (await rpc({ method: 'tools/call', params: { name, arguments: args } })).json(); return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text); };

  // Schlüssel: nur für MCP, App-Schlüssel nur für die App
  assert.equal((await handle('/api/trip', { token })).status, 401);
  assert.equal((await rpc({ method: 'ping' }, admin)).status, 401);
  assert.equal((await rpc({ method: 'ping' }, 'mcp_falschfalschfalschfalsch')).status, 401);
  assert.equal((await rpc({ method: 'ping' }, null, `/mcp/${token}`)).status, 200);
  assert.equal((await handle('/mcp')).status, 405);
  assert.equal((await handle('/.well-known/oauth-protected-resource')).status, 404);

  const init = await (await rpc({ method: 'initialize', params: { protocolVersion: '2025-06-18' } })).json();
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal((await handle('/mcp', { method: 'POST', token, body: { jsonrpc: '2.0', method: 'notifications/initialized' } })).status, 202);
  const { result: { tools } } = await (await rpc({ method: 'tools/list' })).json();
  assert.ok(tools.every((t) => /^[a-z_]+$/.test(t.name) && t.inputSchema.type === 'object'));

  const add = await tool('orte_hinzufuegen', { orte: [{ name: 'Torre Beispiel', art: 'Sehen', tag: '2027-03-02', abschnitt: 'mittag' }, { name: 'ALFAMA' }] });
  assert.equal(add.angelegt.length, 1);
  assert.equal(add.gab_es_schon.length, 1);
  const id = add.angelegt[0].id;
  assert.match((await tool('orte_hinzufuegen', { orte: [{ name: 'Gut' }, { name: 'Schlecht', tag: '2030-01-01' }] })).error, /Reisetag/);
  await tool('ort_aendern', { id, notiz: 'Früh hin', tag: '' });
  assert.match((await tool('ort_aendern', { id, abschnitt: 'mittag' })).error, /tag/);
  assert.match((await tool('ort_entfernen', { id: 'gibtsnicht' })).error, /id/);

  // Bewertung: landet als Urteil und Kurzinfo auf den Karten, ganz oder gar nicht
  const rate = (...bewertungen) => tool('orte_bewerten', { bewertungen });
  const good = { id, urteil: 'lohnt_sich', kurzinfo: 'Schöner Blick über den Fluss – am besten früh hin.' };
  assert.match((await rate(good, { ...good, urteil: 'super' })).error, /urteil/);
  assert.match((await rate(good, { ...good, kurzinfo: 'x'.repeat(141) })).error, /141/);
  assert.match((await rate(good, { ...good, kurzinfo: 'Gelobt wird der Blick, kritisiert werden die' })).error, /Satz/);
  assert.match((await rate(good, { ...good, kurzinfo: '4,6 Sterne aus 100 Bewertungen, Blick top.' })).error, /Sterne/);
  assert.match((await rate(good, { ...good, id: 'gibtsnicht' })).error, /id/);
  const card = async () => (await (await handle('/api/trip', { token: admin })).json()).places.find((p) => p.id === id);
  assert.equal((await card()).blurb, null, 'nichts halb gespeichert');
  assert.equal((await rate(good)).bewertet, 1);
  const rated = await card();
  assert.deepEqual([rated.blurb, rated.blurbV, rated.blurbBy, rated.note], ['Schöner Blick über den Fluss, am besten früh hin.', 'top', 'Robo', 'Früh hin']);
  assert.deepEqual((await tool('reise_ansehen')).orte.find((o) => o.id === id).bewertung, { urteil: 'lohnt_sich', kurzinfo: rated.blurb, von: 'Robo' });
  assert.equal((await handle('/api/blurbs', { method: 'POST', token: admin, body: { list: [{ id, text: 'x', verdict: 'top' }] } })).status, 403);

  // Für die Bande unsichtbar: kein Mitglied, kein Herz, auch wenn eins in der Datenbank steht
  await env.DB.prepare('INSERT INTO hearts (place_id, member_id) VALUES (?, ?)').bind(id, aid).run();
  const t = await (await handle('/api/trip', { token: admin })).json();
  assert.deepEqual(t.members.map((m) => m.name), ['Ada']);
  assert.deepEqual(t.assistants.map((m) => m.name), ['Robo']);
  assert.equal(t.hearts.filter(([p]) => p === id).length, 0);
  assert.equal(t.places.length, 2, 'nichts halb angelegt');
  assert.deepEqual([t.places.find((p) => p.id === id).note, t.places.find((p) => p.id === id).day], ['Früh hin', null]);
  const seen = await tool('reise_ansehen');
  assert.equal(seen.orte.length, 2);
  assert.ok(!JSON.stringify(seen).includes('comments'));

  await tool('ort_entfernen', { id });
  assert.equal((await tool('reise_ansehen')).orte.length, 1);
  await handle(`/api/members/${aid}`, { method: 'DELETE', token: admin });
  assert.equal((await rpc({ method: 'ping' })).status, 401, 'entfernt heißt sofort zu');
});

test('Einladung: derselbe Name legt niemanden doppelt an, ein zweites Gerät kommt zur selben Person', async () => {
  const env = { DB: memoryD1(), FILES: new Map() };
  const call = async (path, { method = 'GET', body, token } = {}) => { const r = await worker.fetch(new Request(`http://x/api${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }), env); return { status: r.status, ...(await r.json()) }; };
  const setup = await call('/setup', { method: 'POST', body: { trip: { name: 'Lissabon', dest: '' }, members: [{ key: 'A', name: 'Ada', role: 'admin' }, { key: 'C', name: 'Cem' }], places: [] } });
  const admin = setup.links[0].token;
  const { code } = await call('/invites', { method: 'POST', token: admin, body: { multi: true } });
  const join = (body) => call('/join', { method: 'POST', body: { code, ...body } });
  const count = async () => (await call('/trip', { token: admin })).members.length;

  const first = await join({ name: 'Bea' });
  const ask = await join({ name: ' béa ' });
  assert.equal(ask.status, 409);
  assert.equal(ask.token, undefined);
  assert.equal(ask.same.name, 'Bea');
  assert.equal(await count(), 3);
  const second = await join({ same: ask.same.id });
  assert.equal(await count(), 3, 'niemand doppelt');
  const ids = await Promise.all([first, second].map(async (x) => (await call('/trip', { token: x.token })).me.id));
  assert.deepEqual(ids, [ask.same.id, ask.same.id], 'beide Geräte bleiben angemeldet');

  // Reiseleitung lässt sich so nicht übernehmen, auch nicht über die id
  const adminId = (await call('/trip', { token: admin })).me.id;
  assert.equal((await join({ name: 'Ada' })).status, 409);
  assert.equal((await join({ name: 'Ada' })).same, undefined);
  assert.equal((await join({ same: adminId })).status, 409);
  assert.equal((await join({ same: 'gibtsnicht' })).status, 404);
  // vorbereiteter Platz: Name tippen reicht
  assert.ok((await join({ name: 'cem' })).token);
  assert.equal(await count(), 3);
  assert.ok((await join({ name: 'Bea K' })).token);

  // ein KI-Assistent kommt über den Einladungslink nicht als Person dazu
  await call('/members', { method: 'POST', token: admin, body: { name: 'Robo', role: 'assistant' } });
  const before = await count();
  const robo = await join({ name: 'robo' });
  assert.equal(robo.status, 409);
  assert.match(robo.error, /KI-Zugang/);
  assert.equal(await count(), before);

  // neuer Link sperrt alle alten Geräte
  const fresh = await call(`/members/${ask.same.id}/link`, { method: 'POST', token: admin });
  assert.deepEqual(await Promise.all([first, second, fresh].map(async (x) => (await call('/trip', { token: x.token })).status)), [401, 401, 200]);
});

test('Kategorie: Google weiß es besser als der Name, bewusst Gewähltes bleibt', async () => {
  const { catOf, betterCat } = await import('../server/google.js');
  const { guessCat } = await import('../server/cats.js');
  assert.equal(catOf(['taiwanese_restaurant', 'restaurant', 'food'], 'taiwanese_restaurant'), 'Essen');
  assert.equal(catOf(['hotel', 'restaurant', 'bar'], 'hotel'), 'Sehen', 'Hotel bleibt kein Restaurant');
  assert.equal(catOf(['tourist_attraction', 'store'], 'tourist_attraction'), 'Sehen');
  assert.equal(catOf(['food', 'establishment'], ''), 'Essen');
  const rest = { primaryType: 'restaurant', types: ['restaurant'] };
  assert.equal(betterCat({ title: 'Haus Eins', cat: 'Sehen' }, rest), 'Essen');
  assert.equal(betterCat({ title: 'Vintage Garden', cat: 'Natur' }, { primaryType: 'clothing_store' }), 'Natur', 'nicht geraten, also gewählt');
  assert.equal(betterCat({ title: 'Garden Eins', cat: 'Natur' }, rest), 'Essen', 'nur aus dem Namen geraten');
  assert.equal(betterCat({ title: 'Haus Eins', cat: 'Nachts' }, rest), 'Nachts');
  assert.equal(betterCat({ title: 'Haus Eins', cat: 'Essen' }, { primaryType: 'hotel', types: ['hotel'] }), 'Essen');
  assert.equal(guessCat('Bao Beispiel'), 'Essen');
  assert.equal(guessCat('Vintage Garden'), 'Shopping');
});

test('Abstimmung in drei Stufen: Ergebnis, Grenze, Entscheidung und Vorschläge', async () => {
  const { standOf, MUST_MAX } = await import('../public/js/votes.js');
  const st = (a, b, d) => standOf(new Map([['a', a], ['b', b]].filter(([, v]) => v)), ['a', 'b'], d);
  assert.deepEqual([st(2, 2), st(2, 1), st(1, 1), st(2, -1), st(1, -1), st(-1, -1), st(2, 0), st(2, -1, 'getrennt')], ['ja', 'ja', 'zeit', 'reden', 'lassen', 'lassen', 'offen', 'getrennt']);

  const env = { DB: memoryD1(), FILES: new Map() };
  const call = async (path, { method = 'GET', body, token } = {}) => { const r = await worker.fetch(new Request(`http://x${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }), env); return { status: r.status, ...(await r.json()) }; };
  const setup = await call('/api/setup', { method: 'POST', body: { trip: { name: 'Lissabon', dest: '', start: '2027-03-01', end: '2027-03-02' }, members: [{ key: 'A', name: 'Ada', role: 'admin' }, { key: 'B', name: 'Bea' }], places: Array.from({ length: 10 }, (_, i) => ({ title: `Ort ${i}`, cat: 'Sehen', lat: 38.71 + i / 1000, lng: -9.13 })) } });
  const [ada, bea] = setup.links.map((l) => l.token);
  await call('/api/trip', { method: 'PATCH', token: ada, body: { voting: 'stufen' } });
  const state = () => call('/api/trip', { token: ada });
  const ids = (await state()).places.map((p) => p.id);
  const vote = (token, i, v) => call(`/api/places/${ids[i]}/vote`, { method: 'POST', token, body: { vote: v } });

  for (let i = 0; i < MUST_MAX; i++) assert.equal((await vote(ada, i, 2)).status, 200);
  assert.equal((await vote(ada, 0, 2)).status, 200, 'dieselbe Stimme noch mal geht');
  const full = await vote(ada, 8, 2);
  assert.deepEqual([full.status, full.full], [409, true]);
  await vote(ada, 7, 1);
  assert.equal((await vote(ada, 8, 2)).status, 200, 'nach dem Tauschen ist eins frei');
  assert.equal((await vote(ada, 1, 3)).status, 400);
  await vote(bea, 0, 1); await vote(bea, 1, -1); await vote(bea, 7, -1);
  let s = await state();
  assert.equal(s.hearts.find(([p, , l]) => p === ids[0] && l === 2).length, 3);
  assert.equal(s.nopes.length, 2);

  // Strittiges und Abgelehntes schlägt die App nicht vor, Entschiedenes schon
  const drafted = async () => JSON.stringify((await call('/api/plan/draft', { method: 'POST', token: ada, body: {} })).draft);
  let d = await drafted();
  assert.ok(d.includes(ids[0]) && !d.includes(ids[1]) && !d.includes(ids[7]));
  await call(`/api/places/${ids[1]}`, { method: 'PATCH', token: ada, body: { decision: 'ja' } });
  d = await drafted();
  assert.ok(d.includes(ids[1]));
  // neue Stimme hebt die Entscheidung auf, Herz ersetzt "Ohne mich"
  await vote(bea, 1, -1);
  assert.equal((await state()).places.find((p) => p.id === ids[1]).decision, null);
  await call(`/api/places/${ids[1]}/heart`, { method: 'POST', token: bea });
  assert.equal((await state()).nopes.length, 1);

  // "Später": keine Stimme, nur für einen selbst sichtbar, zuletzt Gemerktes hinten, eine Stimme räumt es weg
  for (const i of [3, 4, 3]) assert.equal((await vote(bea, i, 'spaeter')).status, 200);
  assert.deepEqual((await call('/api/trip', { token: bea })).laters.sort(), [ids[3], ids[4]].sort());
  s = await state();
  assert.deepEqual([s.laters, s.hearts.some(([p, m]) => p === ids[3] && m !== s.me.id)], [[], false]);
  await vote(bea, 3, 1);
  await call(`/api/places/${ids[4]}/heart`, { method: 'POST', token: bea });
  assert.deepEqual((await call('/api/trip', { token: bea })).laters, []);

  const { token } = await call('/api/members', { method: 'POST', token: ada, body: { name: 'Robo', role: 'assistant' } });
  const r = await call('/mcp', { method: 'POST', token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'reise_ansehen', arguments: {} } } });
  const o = JSON.parse(r.result.content[0].text).orte.find((x) => x.id === ids[0]);
  assert.deepEqual([o.stand, o.stimmen], ['Machen wir', { Ada: 'Unbedingt', Bea: 'Wär schön' }]);
});

test('Beste Zeit aus Notiz, Kurzinfo und Öffnungszeiten', async () => {
  const { timingOf, timeScore, reasonFor, isStay } = await import('../public/js/timing.js');
  const T = (blurb, cat = 'Sehen', more = {}) => timingOf({ title: 'X', blurb, cat, ...more });
  const good = (t) => Object.keys(t.slots).filter((s) => t.slots[s] > 0).sort().join();
  const bad = (t) => Object.keys(t.slots).filter((s) => t.slots[s] < 0).sort().join();
  const cases = [
    ['Früh hin, ab Mittag wartet man bis zu einer Stunde.', 'Sehen', 'vormittag', 'mittag,nachmittag'],
    ['Am besten vor 10 Uhr da sein.', 'Café', 'frueh', ''],
    ['Abends gegen 20 Uhr keine Schlange.', 'Café', 'abend', ''],
    ['Kann sehr voll und laut werden, besonders abends.', 'Essen', '', 'abend'],
    ['Romantisch, besonders bei Sonnenuntergang.', 'Sehen', 'abend', ''],
    ['Ideal für einen entspannten Nachmittag.', 'Sehen', 'nachmittag', ''],
    ['Leckerer Brunch und guter Kaffee.', 'Café', 'frueh,vormittag', ''],
    // sagt nichts über die beste Zeit
    ['Gutes Frühstück, aber dunkle Zimmer.', 'Sehen', '', ''],
    ['Tickets montags ab 10 Uhr, drei Wochen vorher.', 'Sehen', '', ''],
    ['Rund um die Uhr offen, 170 Pfund.', 'Essen', '', ''],
  ];
  for (const [text, cat, g, b] of cases) { const t = T(text, cat); assert.deepEqual([good(t), bad(t)], [g, b], text); }

  const [fr, sa, so, mo] = ['2027-05-28', '2027-05-29', '2027-05-30', '2027-05-31'];
  const at = (t, d, s = 'vormittag') => timeScore(t, d, s);
  const market = T('Trödel und Streetfood, Haupttag ist Samstag.', 'Shopping');
  assert.ok(at(market, sa) > 0 && at(market, so) < 0);
  assert.equal(at(T('Montags geschlossen.'), mo), null);
  assert.equal(at(T('Nur sonntags.'), sa), null);
  assert.ok(at(T('Am Wochenende dichtes Gedränge.'), sa) < 0);
  assert.equal(at(T('Öffnet erst um 12 Uhr.'), fr), null);
  assert.equal(at(T('Schließt um 17 Uhr.'), fr, 'abend'), null);
  const g = { hours: ['Freitag: 12:00–23:00 Uhr', 'Samstag: Geschlossen', 'Sonntag: 24 Stunden geöffnet', 'Montag: 18:00–02:00 Uhr'] };
  const o = T('', 'Essen', { g });
  assert.deepEqual([at(o, fr), at(o, fr, 'mittag'), at(o, sa, 'mittag'), at(o, so), at(o, mo, 'mittag'), at(o, mo, 'abend')], [null, 0, null, 0, null, 0]);
  assert.equal(reasonFor({ title: 'X', cat: 'Sehen', blurb: 'Schöner Blick. Früh hin, ab Mittag Schlange.' }, fr, 'vormittag'), 'Früh hin, ab Mittag Schlange.');
  assert.equal(reasonFor({ title: 'X', cat: 'Sehen', blurb: 'Schöner Blick. Früh hin, ab Mittag Schlange.' }, fr, 'abend'), '');
  assert.ok(isStay({ title: 'Hotel Beispiel' }) && !isStay({ title: 'Café', blurb: 'Neben einem Hotel, guter Kuchen.' }));
});

test('Vorplanen: Wunsch vor Rest, Markttag, frühe Orte vormittags, Entferntes fällt nicht heraus', async () => {
  const { draftPlan } = await import('../public/js/planner.js');
  const days = ['2027-05-27', '2027-05-28', '2027-05-29', '2027-05-30', '2027-05-31'];
  const near = (i, lat, lng) => ({ lat: lat + (i % 4) * 0.002, lng: lng + (i % 3) * 0.002 });
  const cats = ['Café', 'Sehen', 'Essen', 'Shopping', 'Essen', 'Sehen'];
  const filler = [[51.51, -0.2], [51.51, -0.08], [51.54, -0.14]].flatMap(([a, b], k) => Array.from({ length: 12 }, (_, i) => ({ id: `f${k}-${i}`, title: `Ort ${k}-${i}`, cat: cats[i % 6], hearts: 0, ...near(i, a, b) })));
  const places = [...filler,
    { id: 'markt', title: 'Markt', cat: 'Shopping', hearts: 5, note: 'Haupttag ist Samstag.', lat: 51.512, lng: -0.202 },
    { id: 'frueh', title: 'Burg', cat: 'Kultur', hearts: 5, blurb: 'Früh kommen lohnt sich, mittags voll.', lat: 51.511, lng: -0.079 },
    { id: 'abend', title: 'Brücke', cat: 'Sehen', hearts: 5, blurb: 'Am schönsten bei Sonnenuntergang.', lat: 51.512, lng: -0.078 },
    { id: 'weit', title: 'Studio', cat: 'Sehen', hearts: 6, lat: 51.69, lng: -0.42 },
    { id: 'schlaf', title: 'Hotel Beispiel', cat: 'Sehen', hearts: 1, lat: 51.541, lng: -0.141 },
  ];
  const d = draftPlan(places, days, { start: days[0], end: days[4], home: { lat: 51.53, lng: -0.12 } });
  const where = Object.fromEntries(Object.entries(d).flatMap(([day, s]) => Object.entries(s).map(([slot, e]) => [e.pick, [day, slot]])));
  assert.equal(where.markt?.[0], '2027-05-29');
  assert.equal(where.frueh?.[1], 'vormittag');
  assert.equal(where.abend?.[1], 'abend');
  assert.ok(where.weit);
  assert.ok(!JSON.stringify(d).includes('schlaf'));
});

test('Jeder verbindet seinen eigenen Assistenten, fremde bleiben tabu', async () => {
  const env = { DB: memoryD1(), FILES: new Map() };
  const call = async (path, { method = 'GET', body, token } = {}) => { const r = await worker.fetch(new Request(`http://x${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }), env); return { status: r.status, ...(await r.json().catch(() => ({}))) }; };
  const setup = await call('/api/setup', { method: 'POST', body: { trip: { name: 'Lissabon', dest: '', start: '2027-03-01', end: '2027-03-02' }, members: [{ key: 'A', name: 'Ada', role: 'admin' }, { key: 'B', name: 'Bea' }, { key: 'C', name: 'Cem' }], places: [{ title: 'Turm', cat: 'Sehen' }] } });
  const [ada, bea, cem] = setup.links.map((l) => l.token);
  const add = (token, body) => call('/api/members', { method: 'POST', token, body });
  const list = async (token) => (await call('/api/trip', { token })).assistants.map((a) => a.name);
  const mcp = (token) => call('/mcp', { method: 'POST', token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'reise_ansehen', arguments: {} } } });

  const a = await add(ada, { name: 'Robo', role: 'assistant' });
  const b = await add(bea, { name: 'Robo', role: 'assistant' });
  assert.deepEqual([b.status, b.name], [200, 'Robo von Bea']);
  assert.equal((await add(bea, { name: 'Robo', role: 'assistant' })).status, 409);
  assert.ok((await mcp(b.token)).result);

  // Mitreisende laden weiterhin niemanden ein, Assistenten legen nichts an
  for (const role of ['member', 'admin', undefined]) assert.equal((await add(bea, { name: 'Neu', role })).status, 403);
  assert.equal((await add(b.token, { name: 'Zweitbot', role: 'assistant' })).status, 401); // Schlüssel gilt nur für /mcp

  assert.deepEqual([await list(ada), await list(bea), await list(cem)], [['Robo', 'Robo von Bea'], ['Robo von Bea'], []]);
  for (const [token, id] of [[bea, a.id], [cem, b.id]]) {
    assert.equal((await call(`/api/members/${id}/link`, { method: 'POST', token })).status, 403);
    assert.equal((await call(`/api/members/${id}`, { method: 'DELETE', token })).status, 403);
  }
  const fresh = await call(`/api/members/${b.id}/link`, { method: 'POST', token: bea });
  assert.deepEqual([(await mcp(b.token)).status, (await mcp(fresh.token)).status], [401, 200]);

  // Geht Bea, gilt auch der Schlüssel des Assistenten nicht mehr, der andere bleibt
  const beaId = (await call('/api/trip', { token: bea })).me.id;
  assert.equal((await call(`/api/members/${beaId}`, { method: 'DELETE', token: ada })).status, 200);
  assert.equal((await mcp(fresh.token)).status, 401);
  assert.deepEqual(await list(ada), ['Robo']);
});

test('Assistent eines Mitreisenden: eigene Ideen ja, Fremdes und Plan nein', async () => {
  const env = { DB: memoryD1(), FILES: new Map() };
  const call = async (path, { method = 'GET', body, token } = {}) => (await worker.fetch(new Request(`http://x${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined }), env)).json();
  const setup = await call('/api/setup', { method: 'POST', body: { trip: { name: 'Lissabon', dest: '', start: '2027-03-01', end: '2027-03-02' }, members: [{ key: 'A', name: 'Ada', role: 'admin' }, { key: 'B', name: 'Bea' }], places: [{ title: 'Turm', cat: 'Sehen' }] } });
  const [ada, bea] = setup.links.map((l) => l.token);
  const bot = async (token) => (await call('/api/members', { method: 'POST', token, body: { name: 'Robo', role: 'assistant' } })).token;
  const full = await bot(ada), light = await bot(bea);
  const rpc = async (token, method, params) => (await call('/mcp', { method: 'POST', token, body: { jsonrpc: '2.0', id: 1, method, params } })).result;
  const tool = async (token, name, args = {}) => { const r = await rpc(token, 'tools/call', { name, arguments: args }); return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text); };
  const props = async (token) => (await rpc(token, 'tools/list')).tools.map((t) => JSON.stringify(t.inputSchema)).join();
  assert.match(await props(full), /"tag"/); assert.doesNotMatch(await props(light), /"tag"|"abschnitt"/);

  const rate = (id) => ({ bewertungen: [{ id, urteil: 'lohnt_sich', kurzinfo: 'Weiter Blick über den Fluss, abends am schönsten.' }] });
  const turm = (await tool(light, 'reise_ansehen')).orte[0].id;
  for (const [name, args] of [['ort_aendern', { id: turm, notiz: 'x' }], ['ort_entfernen', { id: turm }], ['orte_bewerten', rate(turm)]]) assert.match((await tool(light, name, args)).error, /selbst eingetragen/);
  assert.match((await tool(light, 'orte_hinzufuegen', { orte: [{ name: 'Kiosk', tag: '2027-03-01' }] })).error, /Einplanen/);

  const kiosk = (await tool(light, 'orte_hinzufuegen', { orte: [{ name: 'Kiosk' }, { name: 'Turm' }] }));
  assert.deepEqual([kiosk.angelegt.length, kiosk.gab_es_schon.length], [1, 1]);
  const { id } = kiosk.angelegt[0];
  assert.ok((await tool(light, 'ort_aendern', { id, notiz: 'Nur bar' })).geaendert);
  assert.ok((await tool(light, 'orte_bewerten', rate(id))).bewertet);
  assert.match((await tool(light, 'ort_aendern', { id, tag: '2027-03-01' })).error, /Einplanen/);
  assert.equal((await tool(light, 'reise_ansehen')).orte.find((o) => o.id === id).von_dir, true);

  // Der Assistent der Reiseleitung darf weiter alles; Eingeplantes entfernt der Ideengeber nicht mehr
  assert.ok((await tool(full, 'ort_aendern', { id, tag: '2027-03-01', abschnitt: 'abend' })).geaendert);
  assert.match((await tool(light, 'ort_entfernen', { id })).error, /eingeplant/);
  assert.ok((await tool(full, 'orte_bewerten', rate(turm))).bewertet);
});

test('London-Router: Zeiten nah am TfL-Routenplaner', async () => {
  const { routerFor } = await import('../public/js/transit/index.js');
  const kx = { lat: 51.5308, lng: -0.1238 }, r = await routerFor([kx]);
  assert.equal(r.name, 'London'); assert.equal(r.approx, false);
  // in Klammern: TfL-Planer an einem Werktag, 13 Uhr
  for (const [lat, lng, tfl] of [[51.5081, -0.0759, 36], [51.5049, -0.0195, 33], [51.4826, -0.0077, 50], [51.4713, -0.4543, 61], [51.6634, -0.3965, 69]]) {
    const t = r.trip(kx, { lat, lng }, { date: '2027-05-28' }).transit;
    assert.ok(Math.abs(t.min - tfl) <= Math.max(6, tfl * 0.2), `${t.to}: ${t.min} statt ${tfl} Min.`);
  }
});

test('Bahnnetz aus OpenStreetMap: bauen, prüfen, für die Reise speichern', async () => {
  const { buildNet, checkNet, withoutRoad, areaOf, waitOf, queryFor } = await import('../public/js/transit/osm.js');
  const { makeRouter } = await import('../public/js/transit/router.js');
  const { netGeo } = await import('../public/js/map.js');
  const box = areaOf([{ lat: 60.17, lng: 24.94 }, { lat: 60.2, lng: 24.9 }, { lat: 40, lng: 2 }]);
  assert.ok(box.s < 60.1 && box.n > 60.25 && box.n - box.s < 0.6 && box.e - box.w < 1.1, JSON.stringify(box));
  assert.match(queryFor(box), /subway/);
  assert.deepEqual([waitOf('10', 1), waitOf('00:10', 1), waitOf('00:06:00', 1), waitOf('?', 77), waitOf(undefined, 77)], [300, 300, 180, 77, 77]);

  // M1 mit vier Halten (je Richtung eigene Punkte), eine Tram quer dazu, ein Fernzug und ein Halt außerhalb
  const node = (id, name, lat, lon) => ({ type: 'node', id, lat, lon, tags: { name } });
  const rel = (tags, refs) => ({ type: 'relation', id: refs[0], tags: { type: 'route', ...tags }, members: refs.map((ref) => ({ type: 'node', role: 'stop', ref })).concat({ type: 'way', role: '', ref: 1 }) });
  const osm = { elements: [
    node(1, 'Hafen', 60.16, 24.94), node(2, 'Markt', 60.17, 24.94), node(3, 'Oper', 60.18, 24.94), node(4, 'Zoo', 60.2, 24.94), node(12, 'Märkt', 60.1702, 24.9401), node(13, 'Markt', 60.1701, 24.9399), node(5, 'Museum', 60.1701, 24.96), node(9, 'Weit weg', 61.5, 24.9),
    rel({ route: 'subway', ref: 'M1', colour: '#008d41', interval: '4' }, [1, 2, 3, 4, 9]), rel({ route: 'subway', ref: 'M1' }, [4, 3, 13, 1]),
    rel({ route: 'tram', name: 'Tram 7: Markt → Museum', ref: '7;8', colour: 'red"><script>' }, [13, 5]), rel({ route: 'train', ref: 'ICE', service: 'long_distance' }, [1, 4]),
  ] };
  const net = buildNet(osm, box, 'Helsinki');
  assert.deepEqual(net.routes.map((r) => [r[0], r[1], r[3][0]]), [['M1', '#008D41', 120], ['7', '#C0392B', 300]]);
  assert.deepEqual(net.stations.map((s) => s[0]).sort(), ['Hafen', 'Markt', 'Museum', 'Oper', 'Zoo']);
  const t = makeRouter(net).trip({ lat: 60.16, lng: 24.941 }, { lat: 60.1702, lng: 24.961 });
  assert.deepEqual(t.transit.lines.map((l) => l.name), ['M1', '7']);
  assert.equal(netGeo(net).lines.features.length, 4);

  // Busse: oft nur mit "platform" erfasst. In der Vorplanung und auf der Karte bleiben sie außen vor.
  const bus = rel({ route: 'bus', ref: '24' }, [13, 5]); bus.members.forEach((m) => { if (m.type === 'node') m.role = 'platform'; });
  const all = buildNet({ elements: [...osm.elements, bus, rel({ route: 'ferry', name: 'Fähre Insel' }, [1, 5])] }, box);
  assert.deepEqual(all.routes.map((r) => [r[0], r[4]]), [['M1', 0], ['7', 0], ['Fähre Insel', 0], ['Bus 24', 1]]);
  assert.deepEqual([all.edges.length / 4, withoutRoad(all).edges.length / 4, netGeo(all).lines.features.length], [6, 5, 5]);
  assert.equal(checkNet(all).routes[3][4], 1);

  assert.ok(checkNet(net));
  const bad = (f) => { const n = structuredClone(net); f(n); assert.equal(checkNet(n), null); };
  bad((n) => { n.routes[0][1] = 'red;background:url(x)'; }); bad((n) => { n.edges[0] = 99; }); bad((n) => { n.stations[0][1] = 'x'; }); bad((n) => { delete n.box; });

  const env = { DB: memoryD1(), FILES: new Map() };
  const call = async (path, { method = 'GET', body, token } = {}) => { const r = await worker.fetch(new Request(`http://x${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined }), env); return { status: r.status, ...(await r.json()) }; };
  const { links: [{ token }] } = await call('/api/setup', { method: 'POST', body: { trip: { name: 'Helsinki', dest: '', start: '2027-03-01', end: '2027-03-02' }, members: [{ key: 'A', name: 'Ada', role: 'admin' }], places: [{ title: 'Hafen', lat: 60.16, lng: 24.94 }, { title: 'Museum', lat: 60.17, lng: 24.96 }] } });
  assert.equal((await call('/api/transit', { token })).net, null);
  assert.equal((await call('/api/transit', { method: 'PUT', token, body: { ...net, edges: [1] } })).status, 400);
  assert.equal((await call('/api/transit', { method: 'PUT', token, body: net })).status, 200);
  assert.deepEqual((await call('/api/transit', { token })).net.edges, net.edges);
  assert.ok((await call('/api/plan/draft', { method: 'POST', token, body: {} })).draft);
});

test('London: Verbindung aus der Antwort des TfL-Planers, Fahrplantag für ferne Reisen', async () => {
  const { pickJourney, timetableDay } = await import('../public/js/transit/tfl.js');
  const leg = (mode, name, from, to) => ({ mode: { name: mode }, routeOptions: name ? [{ name }] : [], departurePoint: { commonName: from }, arrivalPoint: { commonName: to } });
  const far = { duration: 63, legs: [leg('walking'), leg('tube', 'Victoria', "King's Cross St. Pancras Underground Station", 'Euston Underground Station'), leg('national-rail', 'West Midlands Trains', 'London Euston Rail Station', 'Watford Junction Rail Station'), leg('bus', '20', 'Watford Junction Station', 'Leavesden, Ashfields')] };
  assert.deepEqual(pickJourney({ journeys: [far] }, { Victoria: ['#0098D4', '#FFFFFF'] }), { min: 63, from: "King's Cross St. Pancras", to: 'Leavesden, Ashfields',
    lines: [{ name: 'Victoria', color: '#0098D4', text: '#FFFFFF' }, { name: 'West Midlands Trains', color: '#1D3C6E', text: '#FFFFFF' }, { name: 'Bus 20', color: '#DC241F', text: '#FFFFFF' }] });
  // drei Minuten länger, dafür ohne Umsteigen
  const boat = { duration: 34, legs: [leg('river-bus', 'Boat RB6', 'Tower Pier', 'Greenwich Pier')] }, dlr = { duration: 31, legs: [leg('dlr', 'DLR', 'A', 'B'), leg('bus', '188', 'B', 'C')] };
  assert.deepEqual(pickJourney({ journeys: [dlr, boat] }).lines.map((l) => l.name), ['Boot RB6']);
  assert.deepEqual(pickJourney({ journeys: [{ duration: 9, legs: [leg('walking')] }] }), { min: null });

  const now = Date.parse('2026-12-27T10:00:00Z');
  assert.equal(timetableDay('2027-01-05', now), '2027-01-05');
  const d = timetableDay('2027-05-28', now); // Freitag, nicht Neujahr
  assert.deepEqual([new Date(d).getUTCDay(), d], [5, '2027-01-08']);
});

test('Google: Lage übernehmen, bei Ketten die Filiale nah am Hotel; Laufen, wenn es schneller ist', async () => {
  const { nearestBranch, fillPlaces } = await import('../server/google.js');
  const { walkWins } = await import('../public/js/transit/router.js');
  const g = (id, text, latitude, longitude) => ({ id, displayName: { text }, formattedAddress: `${id} Road, London W1, Vereinigtes Königreich`, location: { latitude, longitude } });
  const list = [g('fern', 'Kette Coffee', 51.50, -0.20), g('nah', 'Kette Coffee', 51.529, -0.121), g('fremd', 'Coffee Haus', 51.53, -0.12)], home = { lat: 51.53, lng: -0.12 };
  assert.equal(nearestBranch({ title: 'Kette Coffee London' }, list, 'London', home).id, 'nah');
  assert.equal(nearestBranch({ title: 'Anderer Laden' }, list, 'London', home), null);

  const writes = [], places = [
    { id: 'a', title: 'Kette Coffee', area: 'London', cat: 'Café', lat: null, lng: null, gplace: 'fern' },
    { id: 'b', title: 'Kette Coffee', area: 'Soho', cat: 'Café', lat: null, lng: null, gplace: 'fern' },
    { id: 'c', title: 'Kette Coffee', area: 'London', cat: 'Café', lat: 51.5, lng: -0.2, gplace: 'fern' }];
  const env = { DB: { prepare: (sql) => ({ bind: (...v) => ({ all: async () => ({ results: places }), first: async () => (/COUNT/.test(sql) ? { n: 0 } : { v: '1' }), run: async () => { writes.push([sql, v]); } }) }) } };
  const real = globalThis.fetch, bodies = [];
  globalThis.fetch = async (u, o) => { bodies.push(o.body ? JSON.parse(o.body) : u); return Response.json(o.body ? { places: list } : list[0]); };
  try { assert.equal((await fillPlaces(env, { id: 't', dest: 'London', gkey: 'x', hotel: JSON.stringify(home) })).done, 3); } finally { globalThis.fetch = real; }
  assert.equal(bodies.filter((b) => b.textQuery).length, 1, 'nur der Ort ohne Gegend wird neu gesucht');
  const pos = writes.filter(([q]) => /SET area/.test(q)).map(([, v]) => [v[4], v[0], v[2]]).sort();
  assert.deepEqual(pos, [['a', 'nah Road, London W1', 51.529], ['b', '', 51.5]]); // c hat schon eine Lage

  assert.deepEqual([walkWins(33, 35), walkWins(28, 25), walkWins(33, 31), walkWins(20, 10)], [true, true, false, false]);
});

test('Google: Filiale in einer anderen Stadt wird verworfen und am Reiseziel neu gesucht', async () => {
  const { atDest, matchPlace } = await import('../server/google.js');
  const region = { lat: 51.507, lng: -0.128, box: [-0.51, 51.287, 0.334, 51.692] };
  const g = (id, latitude, longitude) => ({ id, displayName: { text: 'Mode London' }, location: { latitude, longitude } });
  const ny = g('ny', 40.72, -74), ldn = g('ldn', 51.514, -0.152);
  assert.deepEqual([atDest(ny, region), atDest(ldn, region), atDest(g('x', 51.69, -0.42), region), atDest(ny, null), atDest(ny, { lat: 51.5, lng: -0.1, box: null })], [false, true, true, true, false]);
  const env = { DB: { prepare: () => ({ bind: () => ({ first: async () => ({ v: '1' }) }) }) } }, p = { title: 'Mode London', area: '400 Oxford Street, London', lat: null, lng: null, gplace: 'ny' };
  const real = globalThis.fetch; let found = [ny, ldn];
  globalThis.fetch = async (u, o) => Response.json(o.body ? { places: found } : ny);
  try {
    assert.equal((await matchPlace(env, 'k', p, 'London', null, region)).id, 'ldn');
    found = [ny]; assert.equal(await matchPlace(env, 'k', p, 'London', null, region), null, 'lieber nichts als die falsche Stadt');
    assert.equal((await matchPlace(env, 'k', { ...p, lat: 40.72, lng: -74 }, 'London', null, region)).id, 'ny', 'selbst gesetzte Lage gilt');
  } finally { globalThis.fetch = real; }
});

const TRIP5 = ['2027-05-27', '2027-05-28', '2027-05-29', '2027-05-30', '2027-05-31']; // Donnerstag bis Montag
const HOTEL = { lat: 51.53, lng: -0.12 };
const placedIn = (d) => Object.fromEntries(Object.entries(d).flatMap(([day, s]) => Object.entries(s).map(([slot, e]) => [e.pick, { day, slot, ...e }])));

test('Aufenthalt: Dauer aus Notiz und Titel, lange Ziele belegen mehrere Abschnitte', async () => {
  const { stayHours, coversOf, kindsOf, nextDoor } = await import('../public/js/stay.js');
  const h = (note, extra = {}) => stayHours({ title: 'Ort', cat: 'Sehen', note, ...extra });
  assert.deepEqual([h('Dauert 3 bis 4 Stunden.'), h('Halber Tag einplanen'), h('Schlange bis zu 2 Stunden'), h('', { hours: 2 }), h('', { title: 'Studio Tour' })], [3.5, 4, 1.25, 2, 3.5]);
  const far = { title: 'Studio Tour', cat: 'Sehen', lat: 51.69, lng: -0.42 };
  assert.deepEqual(coversOf(far, 'vormittag', HOTEL), ['mittag']);
  assert.deepEqual(coversOf({ title: 'Café', cat: 'Café', ...HOTEL }, 'vormittag', HOTEL), []);
  assert.deepEqual(kindsOf({ title: 'Turm', blurb: 'Tolle Aussicht und Pizza.' }), ['aussicht', 'pizza']);
  const near = nextDoor([{ id: 'a', ...HOTEL }], [{ id: 'n', lat: 51.531, lng: -0.12 }, { id: 'w', lat: 51.56, lng: -0.12 }, { id: 'x', lat: 51.53, lng: -0.121 }], (p) => (p.id === 'x' ? 0 : 2));
  assert.deepEqual(near.get('a').map((n) => n.p.id), ['n']);
});

test('Vorplanen: Halbtagesausflug zuerst und vormittags, nichts Belegtes doppelt, Gegend bleibt zusammen', async () => {
  const { draftPlan } = await import('../public/js/planner.js');
  const at = (lat, lng, i) => ({ lat: lat + (i % 3) * 0.001, lng: lng + (i % 2) * 0.001 });
  const cats = ['Café', 'Sehen', 'Essen', 'Shopping', 'Essen'];
  const west = cats.map((cat, i) => ({ id: `w${i}`, title: `West ${i}`, cat, hearts: 5, ...at(51.51, -0.2, i) }));
  const ost = cats.map((cat, i) => ({ id: `o${i}`, title: `Ost ${i}`, cat, hearts: 5, ...at(51.51, -0.08, i) }));
  const offen = Array.from({ length: 8 }, (_, i) => ({ id: `z${i}`, title: `Offen ${i}`, cat: cats[i % 5], hearts: 0.75, ...at(51.515, -0.14, i) }));
  const places = [...west, ...ost, ...offen, { id: 'studio', title: 'Studio Tour', cat: 'Sehen', hearts: 6, lat: 51.69, lng: -0.42 }];
  const d = draftPlan(places, TRIP5, { start: TRIP5[0], end: TRIP5[4], home: HOTEL }), w = placedIn(d);
  for (const p of places.filter((x) => x.hearts >= 5)) assert.ok(w[p.id], `${p.title} fehlt`);
  assert.equal(w.studio.slot, 'vormittag');
  assert.deepEqual([w.studio.covers, d[w.studio.day].mittag], [['mittag'], undefined]);
  assert.ok(![TRIP5[0], TRIP5[4]].includes(w.studio.day));
  // höchstens ein Wechsel zwischen den Gegenden am Tag
  for (const day of TRIP5) { const side = Object.values(d[day]).map((e) => e.pick[0]).filter((x) => 'wo'.includes(x)); assert.ok(side.filter((x, i) => i && x !== side[i - 1]).length <= 1, `Zickzack: ${side}`); }
  assert.deepEqual(draftPlan(places, TRIP5, { start: TRIP5[0], end: TRIP5[4], home: HOTEL }), d, 'gleiche Lage, gleicher Plan');
});

test('Neu ordnen: Gebuchtes und Uhrzeiten bleiben, der Rest darf umziehen; zurück zu den Ideen', async () => {
  const { draftPlan } = await import('../public/js/planner.js');
  const P = (id, cat, lng, x = {}) => ({ id, title: id, cat, hearts: 5, lat: 51.51, lng, ...x });
  const places = [
    P('show', 'Kultur', -0.13, { day: TRIP5[2], time: '11:00', booked: 1 }),
    P('studio', 'Sehen', -0.42, { title: 'Studio Tour', lat: 51.69, day: TRIP5[1], slot: 'nachmittag' }),
    P('laden', 'Shopping', -0.15, { day: TRIP5[1], slot: 'vormittag' }),
    P('essen', 'Essen', -0.09, { day: TRIP5[1], slot: 'mittag' }),
    P('flug', 'Sehen', -0.45, { title: 'Flug nach Hause' }),
  ];
  const opt = { start: TRIP5[0], end: TRIP5[4], home: HOTEL };
  const gaps = placedIn(draftPlan(places, TRIP5, opt)), neu = placedIn(draftPlan(places, TRIP5, { ...opt, replan: true }));
  assert.deepEqual(Object.keys(gaps), []);
  assert.deepEqual(Object.keys(neu).sort(), ['essen', 'laden', 'studio']);
  assert.equal(neu.studio.slot, 'vormittag');
  assert.ok(!Object.values(neu).some((x) => x.day === TRIP5[2] && x.slot === 'vormittag'), 'der gebuchte Termin bleibt frei');
  assert.ok(!placedIn(draftPlan(places, TRIP5, { ...opt, replan: true, today: TRIP5[2] })).studio, 'Vergangenes bleibt, wie es war');

  const env = { DB: memoryD1(), FILES: new Map() };
  const call = async (path, body, token) => (await worker.fetch(new Request(`http://x${path}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }), env)).json();
  const { links: [{ token }] } = await call('/api/setup', { trip: { name: 'T', dest: '', start: TRIP5[0], end: TRIP5[4] }, members: [{ key: 'A', name: 'Ada', role: 'admin' }], places: [{ title: 'Eins', cat: 'Sehen', day: TRIP5[1] }, { title: 'Zwei', cat: 'Sehen', day: TRIP5[1] }] });
  const now = async () => (await call('/api/trip', null, token)).places;
  const [a, b] = await now();
  await env.DB.prepare('UPDATE places SET booked = 1 WHERE id = ?').bind(b.id).run();
  await call('/api/plan/apply', { moves: [{ id: a.id, day: null }, { id: b.id, day: null }] }, token);
  assert.deepEqual((await now()).map((p) => [p.id, p.day]).sort(), [[a.id, null], [b.id, TRIP5[1]]].sort(), 'Gebuchtes lässt sich so nicht entfernen');
});

test('Ähnliche Orte: Einteilung nach Name und Kurzinfo', async () => {
  const { groupOf } = await import('../public/js/groups.js');
  const of = (title, cat, blurb = '') => groupOf({ title, cat, blurb });
  const want = [
    ['Slice Haus', 'Café', 'Große Pizzastücke mit luftigem Teig', 'pizza'], ['Beigel Bake', 'Essen', '', 'bagel'], ['Chips & Co', 'Essen', 'Knusprige Fish and Chips', 'fisch'],
    ['Stoffladen fish and chips', 'Shopping', '', null], ['Dachgarten', 'Natur', 'Kostenloser Rooftop-Garten', 'aussicht'], ['Stadtpark', 'Natur', 'Ruhiger Park mit See', 'parks'],
    ['Turmblick', 'Essen', 'Restaurant mit weiter Aussicht', null], ['Kunsthalle', 'Kultur', 'Moderne Kunst, oben Aussicht', 'museum'], ['Nonna am Fisch Market', 'Essen', 'Frische Pasta', 'italien'],
    ['Hafen Market', 'Essen', 'Riesige Auswahl', 'markte'], ['Bánh Mì Ecke', 'Essen', '', 'vietnam'], ['Döner Eck', 'Essen', '', 'nahost'], ['Starbucks Nord', 'Café', 'Kaffee', 'ketten'], ['Jackenladen', 'Shopping', 'Gute Jacken', null], ['Rolle', 'Café', 'Üppige Zimtschnecken und Matcha', 'schnecken'],
  ];
  for (const [t, c, b, g] of want) assert.equal(of(t, c, b), g, t);
});

test('Duell: wenige Fragen, richtige Reihenfolge, entschieden erst wenn alle dran waren', async () => {
  const { duelOf, groupsFor } = await import('../public/js/groups.js');
  const order = ['c', 'a', 'e', 'b', 'd'], d = duelOf([], ['a', 'b', 'c', 'd', 'e']);
  let n = 0; const guess = d.left();
  for (let p; (p = d.pair()); n++) d.pick(order.indexOf(p[0]) < order.indexOf(p[1]) ? p[0] : p[1]);
  assert.deepEqual(d.result(), order); assert.ok(n <= guess && n <= 8 && d.left() === 0);
  const more = duelOf(['x', 'y'], ['z']); let m = 0; while (more.pair()) { more.pick('z'); m++; }
  assert.deepEqual(more.result(), ['z', 'x', 'y']); assert.ok(m <= 2);

  const P = ['a', 'b', 'c'].map((id) => ({ id, title: `Pizza ${id}`, cat: 'Essen' })), of = (duels, limits) => groupsFor(P, { duels, limits, members: ['s', 'm'] })[0];
  assert.deepEqual([of([]).open, of([]).decided, of([]).drop], [['s', 'm'], false, []]);
  assert.deepEqual(of([['pizza', 's', ['b', 'a', 'c']]]).open, ['m']);
  const g = of([['pizza', 's', ['b', 'a', 'c']], ['pizza', 'm', ['a', 'b', 'c']], ['pizza', 'fremd', ['c', 'b', 'a']]]);
  assert.deepEqual([g.decided, g.tie, g.keep.map((p) => p.id), g.drop.map((p) => p.id)], [true, true, ['a'], ['b', 'c']]);
  assert.equal(of([], { pizza: 3 }).needed, false);
});

test('Vorplanen: Grenze je Gruppe, "Machen wir" bleibt, Läden nebeneinander gehören zusammen', async () => {
  const { draftPlan } = await import('../public/js/planner.js');
  const P = (id, title, cat, hearts, i, x = {}) => ({ id, title, cat, hearts, lat: 51.51 + (i % 4) * 0.004, lng: -0.13 + (i % 3) * 0.005, ...x });
  const pizza = [0, 1, 2, 3, 4].map((i) => P(`p${i}`, `Pizza ${i}`, 'Essen', 2, i)), rest = [0, 1, 2].map((i) => P(`s${i}`, `Platz ${i}`, 'Sehen', 2, i));
  const run = (places, limits) => { const d = draftPlan(places, TRIP5, { start: TRIP5[0], end: TRIP5[4], home: HOTEL, limits }); return Object.values(d).flatMap((x) => Object.values(x)); };
  const n = (l) => l.filter((e) => e.pick.startsWith('p')).length;
  assert.ok(n(run([...pizza, ...rest], null)) > 1);
  assert.equal(n(run([...pizza, ...rest], { pizza: 1 })), 1);
  assert.equal(n(run([...pizza, ...rest], { pizza: 2 })), 2);
  assert.equal(n(run([...pizza.map((p, i) => (i < 2 ? { ...p, hearts: 5 } : p)), ...rest], { pizza: 1 })), 2, 'zwei Mal "Machen wir" bleibt');
  assert.deepEqual(run([...pizza.map((p, i) => ({ ...p, hearts: 5, out: i !== 3 })), ...rest], { pizza: 1 }).map((e) => e.pick).filter((x) => x[0] === 'p'), ['p3'], 'im Duell ausgeschieden');
  assert.equal(n(run([{ ...pizza[0], day: TRIP5[1], slot: 'mittag' }, ...pizza.slice(1), ...rest], { pizza: 1 })), 0, 'schon eine im Plan');

  const shop = (id, hearts, lng, x) => ({ id, title: `Laden ${id}`, cat: 'Shopping', hearts, lat: 51.513, lng, ...x });
  const l = run([shop('l1', 5, -0.14), shop('l2', 5, -0.141), shop('l3', 2, -0.142), shop('l4', 2, -0.2), ...rest], {});
  const e = l.find((x) => x.pick === 'l1' || x.pick === 'l2');
  assert.deepEqual([e.pick, ...e.mit].sort(), ['l1', 'l2', 'l3']);
  assert.equal(l.find((x) => x.pick === 'l4')?.mit, undefined);
});

test('Duelle und Grenzen speichern: jeder seine eigene Reihenfolge, Assistenten nicht', async () => {
  const env = { DB: memoryD1(), FILES: new Map() };
  const call = async (path, method, body, token) => { const r = await worker.fetch(new Request(`http://x${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }), env); return { status: r.status, ...(await r.json()) }; };
  const { links: [{ token: A }, { token: B }] } = await call('/api/setup', 'POST', { trip: { name: 'T', dest: '', start: TRIP5[0], end: TRIP5[4] }, members: [{ key: 'A', name: 'Ada', role: 'admin' }, { key: 'B', name: 'Bo', role: 'member' }], places: [] });
  assert.equal((await call('/api/duels/pizza', 'PUT', { ranks: ['a1', 'b2'] }, A)).status, 200);
  assert.equal((await call('/api/duels/pizza', 'PUT', { ranks: ['b2', 'a1'] }, A)).status, 200);
  assert.equal((await call('/api/duels/pizza', 'PUT', { ranks: ['a1', 'b2'] }, B)).status, 200);
  assert.equal((await call('/api/limits/aussicht', 'PUT', { n: 3 }, B)).status, 200);
  assert.equal((await call('/api/limits/pizza', 'PUT', { n: 99 }, A)).status, 200);
  const t = await call('/api/trip', 'GET', null, B), a = t.members.find((m) => m.name === 'Ada').id;
  assert.deepEqual(t.trip.limits, { aussicht: 3, pizza: 99 });
  assert.equal(t.duels.length, 2);
  assert.deepEqual(t.duels.find((d) => d[1] === a), ['pizza', a, ['b2', 'a1']]);
  for (const [p, b] of [['duels/nix', { ranks: ['a'] }], ['duels/constructor', { ranks: ['a'] }], ['duels/pizza', { ranks: [] }], ['duels/pizza', { ranks: ['<b>'] }], ['limits/pizza', { n: 7 }]]) assert.ok((await call(`/api/${p}`, 'PUT', b, A)).status >= 400, p);
  assert.equal((await call('/api/duels/pizza', 'PUT', { ranks: ['a1'] })).status, 401);
});

test('Google: findet Lokale trotz Adresse in der Suche und Stadt im Namen, aber keine fremde Filiale', async () => {
  const { matchPlace } = await import('../server/google.js');
  const region = { lat: 51.507, lng: -0.128, box: [-0.51, 51.287, 0.334, 51.692] };
  const env = { DB: { prepare: () => ({ bind: () => ({ first: async () => ({ v: '1' }) }) }) } };
  const g = (id, text, lat, lng, primaryType, formattedAddress = '') => ({ id, displayName: { text }, location: { latitude: lat, longitude: lng }, types: [primaryType], primaryType, formattedAddress });
  const real = globalThis.fetch, asked = [];
  const run = async (p, byArea, byName) => { asked.length = 0; globalThis.fetch = async (u, o) => { const q = JSON.parse(o.body).textQuery; asked.push(q); return Response.json({ places: q.includes(p.area) ? byArea : byName }); }; try { return (await matchPlace(env, 'k', p, 'London', null, region))?.id || null; } finally { globalThis.fetch = real; } };
  const house = g('haus', '1 Testweg', 51.506, -0.087, 'premise'), bar = g('bar', "Adas - Cocktail Bar", 51.5061, -0.0871, 'bar');
  const P = { title: "Ada's - Cocktail Bar", area: 'Haus, 1 Testweg, London SE1 2ZZ', cat: 'Nachts', lat: 51.506, lng: -0.087 };
  assert.equal(await run(P, [house], [bar]), 'bar'); assert.deepEqual(asked, [`${P.title}, ${P.area}, London`, `${P.title}, London`]);
  assert.equal(await run(P, [bar], []), 'bar'); assert.equal(asked.length, 1, 'zweite Suche nur wenn nötig');
  const K = { title: 'Kette Ost', area: '3 Ostweg, London NW1 3ZZ', cat: 'Café', lat: null, lng: null };
  assert.equal(await run(K, [], [g('west', 'Kette', 51.5, -0.2, 'cafe', '9 Westweg, London W1A 1AA')]), null);
  assert.equal(await run(K, [], [g('ost', 'Kette', 51.52, -0.13, 'cafe', '3 Ostweg, London NW1 3ZZ')]), 'ost');
  const F = { title: 'Zuckel London', area: 'Soho', cat: 'Café', lat: null, lng: null };
  assert.equal(await run(F, [g('nagel', 'Zuckel Nails', 51.51, -0.13, 'beauty_salon'), g('keks', 'Zuckel Cookies', 51.51, -0.13, 'bakery')], []), 'keks'); assert.equal(asked.length, 1);
});

test('Neuer Ort: Googles Art hilft beim Einteilen, offene Stimmen stehen an der Gruppe, Kurzinfo kommt sofort', async () => {
  const { groupOf, waitingFor } = await import('../public/js/groups.js');
  const of = (type, cat = 'Essen', blurb = '') => groupOf({ title: 'Haus Lotus', cat, blurb, g: { type } });
  assert.deepEqual([of('dumpling restaurant'), of('chinese restaurant'), of('pizza restaurant'), of('restaurant'), of('chinese restaurant', 'Essen', 'Frische Pasta')], ['buns', 'china', 'pizza', null, 'italien']);
  assert.equal(groupOf({ title: 'Din Tai Fung', cat: 'Essen' }), 'buns');

  const P = (id, votes, x) => ({ id, title: `Pizza ${id}`, cat: 'Essen', votes: new Map(Object.entries(votes)), ...x });
  const ask = (me, ...l) => (waitingFor(l, (p) => p.votes, me, ['s', 'm']).get('pizza') || []).map((x) => [x.p.id, x.mine, x.open]);
  const neu = P('neu', { m: 1 }), all = P('alle', { s: 1, m: 2 }), nein = P('nein', { s: -1 });
  assert.deepEqual(ask('m', neu, all), [['neu', true, ['s']]]);
  assert.deepEqual(ask('s', neu, all, nein), [['neu', false, ['s']]]);
  assert.deepEqual(ask('m', nein), [['nein', false, ['m']]], 'fremdes Nein bleibt bis zur eigenen Stimme verborgen');

  const env = { DB: memoryD1(), FILES: new Map() }, later = [], ctx = { waitUntil: (p) => later.push(p) };
  let asked = 0; env.AI = { run: async () => { asked++; return { response: { items: [{ i: 1, text: 'Suppendumplings in vielen Sorten, abends oft lange Schlange vor der Tür.', verdict: 'top' }] } }; } };
  const call = async (path, method, body, token) => (await worker.fetch(new Request(`http://x${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }), env, ctx)).json();
  const { links: [{ token }] } = await call('/api/setup', 'POST', { trip: { name: 'T', dest: '', start: TRIP5[0], end: TRIP5[4] }, members: [{ key: 'A', name: 'Ada', role: 'admin' }], places: [{ title: 'Alt', cat: 'Sehen' }] });
  const { id } = await call('/api/places', 'POST', { title: 'Haus Lotus', cat: 'Essen' }, token); await Promise.all(later);
  const t = await call('/api/trip', 'GET', null, token), p = t.places.find((x) => x.id === id);
  assert.equal(asked, 1); assert.equal(groupOf(p), 'buns');
  assert.equal(t.places.find((x) => x.title === 'Alt').blurb, null, 'nur der neue Ort');
});

// Datenbankschema. Der Worker legt es beim ersten Aufruf selbst an (idempotent),
// damit nach einem Git-Push keine Migration von Hand nötig ist.
// Spätere Änderungen: neue Einträge an MIGRATIONS anhängen, nie bestehende ändern.

export const SCHEMA = `
-- Reisebande: Grundschema (Cloudflare D1 / SQLite)

CREATE TABLE IF NOT EXISTS trips (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  dest TEXT NOT NULL DEFAULT '',
  theme TEXT NOT NULL DEFAULT 'stadt',
  start TEXT,                       -- YYYY-MM-DD
  end TEXT,
  tz TEXT NOT NULL DEFAULT 'Europe/Berlin',       -- Zeitzone am Reiseziel
  home_tz TEXT NOT NULL DEFAULT 'Europe/Berlin',
  maps_url TEXT NOT NULL DEFAULT '',
  maps_synced_at INTEGER,
  briefing_hour INTEGER NOT NULL DEFAULT 20,
  last_briefing TEXT,               -- Datum (Ortszeit), an dem zuletzt verschickt wurde
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY,
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#2F4BFF',
  role TEXT NOT NULL DEFAULT 'member',   -- admin | member
  token_hash TEXT NOT NULL UNIQUE,
  claimed INTEGER NOT NULL DEFAULT 1,    -- 0 = vorab angelegt, wartet auf die Person (Platz in der Einladung)
  created_at INTEGER NOT NULL,
  last_seen INTEGER
);

-- Einladungslinks der Reiseleitung. Gespeichert ist nur der Hash des Codes.
CREATE TABLE IF NOT EXISTS invites (
  code_hash TEXT PRIMARY KEY,
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  created_by TEXT,
  uses_left INTEGER,                     -- NULL = beliebig oft
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS members_trip ON members(trip_id);

CREATE TABLE IF NOT EXISTS places (
  id TEXT PRIMARY KEY,
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  area TEXT NOT NULL DEFAULT '',
  cat TEXT NOT NULL DEFAULT 'Sehen',
  note TEXT NOT NULL DEFAULT '',
  lat REAL,
  lng REAL,
  approx INTEGER NOT NULL DEFAULT 0,     -- Koordinaten nur ungefähr
  url TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '',        -- Bild-URL (https) oder file:<id> für ein eigenes Foto
  image_credit TEXT NOT NULL DEFAULT '', -- JSON { t: Quelle, l: Link }
  image_tried INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'manual', -- manual | maps | import
  source_ref TEXT,                       -- z. B. Google-Kennung, für den Abgleich
  day TEXT,                              -- YYYY-MM-DD oder NULL = noch ohne Tag
  time TEXT NOT NULL DEFAULT '',
  ord REAL NOT NULL DEFAULT 0,
  booked INTEGER NOT NULL DEFAULT 0,
  hours REAL,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS places_trip ON places(trip_id, deleted);
CREATE UNIQUE INDEX IF NOT EXISTS places_ref ON places(trip_id, source_ref) WHERE source_ref IS NOT NULL;

CREATE TABLE IF NOT EXISTS hearts (
  place_id TEXT NOT NULL REFERENCES places(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  PRIMARY KEY (place_id, member_id)
);

CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  target TEXT NOT NULL,                  -- place:<id> | day:<YYYY-MM-DD> | trip
  member_id TEXT REFERENCES members(id) ON DELETE SET NULL,
  body TEXT NOT NULL DEFAULT '',
  file_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS comments_trip ON comments(trip_id, target);

CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  member_id TEXT,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

-- Flüge, Unterkunft und Anreise
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                    -- flight | stay | transport
  title TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL DEFAULT '{}',       -- JSON, je nach Art (Zeitraum, Link, Status)
  ord REAL NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS items_trip ON items(trip_id, kind);

CREATE TABLE IF NOT EXISTS push_subs (
  endpoint TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
`;

// Zusätzliche Schritte für spätere Versionen (Index = Version - 1)
export const MIGRATIONS = [
  // 1: Abschnitt des Tages (frueh, vormittag, mittag, nachmittag, abend) statt fester Uhrzeit
  ['ALTER TABLE places ADD COLUMN slot TEXT'],
  // 2: Unterkunft als Anker auf der Karte, JSON { name, lat, lng }
  ['ALTER TABLE trips ADD COLUMN hotel TEXT'],
  // 3: Google Places: Schlüssel der Reise (nur auf dem Server), je Ort Place-ID, Auszug und ob schon gesucht
  ['ALTER TABLE trips ADD COLUMN gkey TEXT', 'ALTER TABLE places ADD COLUMN gplace TEXT', 'ALTER TABLE places ADD COLUMN ginfo TEXT', 'ALTER TABLE places ADD COLUMN gtried INTEGER NOT NULL DEFAULT 0'],
  // 4: Kurzinfo je Ort (KI, einmal), Einordnung top/ok/meh, Versuche
  ['ALTER TABLE places ADD COLUMN blurb TEXT', 'ALTER TABLE places ADD COLUMN blurb_v TEXT', 'ALTER TABLE places ADD COLUMN blurb_tries INTEGER NOT NULL DEFAULT 0'],
  // 5: Lage schon automatisch nachgeschlagen (Orte, die nur mit Namen angelegt wurden)
  ['ALTER TABLE places ADD COLUMN geo_tried INTEGER NOT NULL DEFAULT 0'],
  // 6: Lage und Ausdehnung des Reiseziels, JSON { dest, lat, lng, zoom, box }
  ['ALTER TABLE trips ADD COLUMN region TEXT'],
  // 7: weitere Geräte derselben Person (der erste Schlüssel steht in members.token_hash)
  ['CREATE TABLE IF NOT EXISTS member_tokens (token_hash TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE, created_at INTEGER NOT NULL)', 'CREATE INDEX IF NOT EXISTS member_tokens_member ON member_tokens(member_id)'],
  // 8: wer die Kurzinfo geschrieben hat (Assistent), leer: die eingebaute KI
  ['ALTER TABLE places ADD COLUMN blurb_by TEXT'],
  // 9: Abstimmung in drei Stufen (public/js/votes.js): Herz mit Stufe 1 oder 2, "Ohne mich" in nopes, Entscheidung nach dem Reden
  ["ALTER TABLE trips ADD COLUMN voting TEXT NOT NULL DEFAULT 'herz'", 'ALTER TABLE hearts ADD COLUMN level INTEGER NOT NULL DEFAULT 1', 'ALTER TABLE places ADD COLUMN decision TEXT',
    'CREATE TABLE IF NOT EXISTS nopes (place_id TEXT NOT NULL REFERENCES places(id) ON DELETE CASCADE, member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE, PRIMARY KEY (place_id, member_id))'],
  // 10: "Später" beim Abstimmen: gemerkt, zählt nicht als Stimme
  ['CREATE TABLE IF NOT EXISTS laters (place_id TEXT NOT NULL REFERENCES places(id) ON DELETE CASCADE, member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE, at INTEGER NOT NULL, PRIMARY KEY (place_id, member_id))'],
  // 11: wem ein KI-Assistent gehört (leer: Reiseleitung)
  ['ALTER TABLE members ADD COLUMN owner TEXT'],
  // 12: Streckennetz des Ziels aus OpenStreetMap (public/js/transit/osm.js), einmal je Reise
  ['CREATE TABLE IF NOT EXISTS nets (trip_id TEXT PRIMARY KEY REFERENCES trips(id) ON DELETE CASCADE, net TEXT NOT NULL, at INTEGER NOT NULL)'],
  // 13: Orte, die Google kennt, denen aber die Lage fehlt, noch einmal abgleichen (server/google.js übernimmt sie jetzt)
  ['UPDATE places SET gtried = 0 WHERE lat IS NULL AND gplace IS NOT NULL AND deleted = 0'],
  // 14: ähnliche Orte (public/js/groups.js): Reihenfolge je Mitglied aus dem Duell und Grenze je Gruppe, JSON { pizza: 1 }
  ['CREATE TABLE IF NOT EXISTS duels (trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE, kind TEXT NOT NULL, member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE, ranks TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (trip_id, kind, member_id))', 'ALTER TABLE trips ADD COLUMN limits TEXT'],
  // 15: Orte ohne Google-Treffer noch einmal abgleichen, die Suche findet jetzt mehr (server/google.js). Nur Reisen, die noch kommen.
  ["UPDATE places SET gtried = 0 WHERE gplace IS NULL AND deleted = 0 AND trip_id IN (SELECT id FROM trips WHERE \"end\" >= date('now'))"],
];

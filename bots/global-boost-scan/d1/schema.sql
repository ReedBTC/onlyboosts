-- OnlyBoosts Tier 2 — Cloudflare D1 schema (lean, edge-queryable projection of
-- the box SQLite source of truth). No raw event blob (that lives in Tier 0 /
-- per-show shards); podcast & episode aggregates are precomputed so list views
-- are one indexed read. Rebuildable from the box DB anytime.
--
-- Apply:  wrangler d1 execute onlyboosts --remote --file=bots/global-boost-scan/d1/schema.sql
--   (local dev: same with --local)

CREATE TABLE IF NOT EXISTS boosts (
  event_id       TEXT PRIMARY KEY,
  booster_pubkey TEXT NOT NULL,          -- hex; the API also accepts npub on input and converts
  booster_npub   TEXT,                   -- stored for output (avoids hex->npub encode at the edge)
  created_at     INTEGER NOT NULL,
  sats           INTEGER,
  amount_source  TEXT,                   -- amount_tag | zap_receipt | content | t_tag | none
  podcast_guid   TEXT,
  item_guid      TEXT,
  item_url       TEXT,
  client         TEXT,                   -- RAW NIP-89 tag as signed; on ~1.3% of boosts
  -- ⚠️ ADDED OUT-OF-BAND with ALTER TABLE ... ADD COLUMN on the live remote, the
  -- same way `language`, `artwork` and the profiles fields were.
  -- DERIVED by the collector's clients.py — our inference, not a publisher's claim.
  client_id      TEXT,                   -- app that PUBLISHED the note; NULL = unattributed
  client_via     TEXT,                   -- app a RELAYED boost came from (only under a
                                         -- relaying publisher, e.g. chadf-boostbot). Those
                                         -- apps speak no NIP-73 and are never a client_id.
  message        TEXT,
  -- ⚠️ ADDED OUT-OF-BAND (2026-12-19) on the live remote, then backfilled:
  --   ALTER TABLE boosts ADD COLUMN as_signed_guid TEXT;
  -- podcast_guid above is the EFFECTIVE guid (canonical over as-signed). This is
  -- the guid as signed, only where the two differ, else NULL: a song boosted
  -- through a playlist (the playlist's guid), or a phantom the alias pass folded.
  as_signed_guid TEXT
);
CREATE INDEX IF NOT EXISTS idx_boosts_client ON boosts(client_id);
CREATE INDEX IF NOT EXISTS idx_boosts_created ON boosts(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_boosts_podcast ON boosts(podcast_guid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_boosts_item    ON boosts(item_guid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_boosts_booster ON boosts(booster_pubkey, created_at DESC);
-- The Boosts feed's "Largest boost" order (BOOST_ORDERS.sats in the site's
-- functions/api/v1/_common.js), tiebreakers included, so a page on all time
-- reads its LIMIT rows rather than sorting the table. Added 2026-12-01.
CREATE INDEX IF NOT EXISTS idx_boosts_sats    ON boosts(sats DESC, created_at DESC, event_id DESC);

-- Value-time-split dual credit (split_credit.py). A boost made while a host
-- episode played someone else's song has two rows here, role 'track' and role
-- 'host', and is counted through them: sats by `sats` (the two add up to the
-- boost's), the boost and its booster once on each side. A boost with no rows
-- here is counted through `boosts` as before; the `boosts` row of a split boost
-- is unchanged, so its podcast_guid / item_guid may name either side.
-- `pct` is the track's share as the host feed wrote it (0-100); NULL means
-- unknown, the track row then carries every sat and the host row 0. `method`:
-- 'rss' measured from the host's valueTimeSplit, 'medium' / 'tag' inferred.
-- The collector pushes these in a batch of their own, after the boost delta,
-- and that batch opens with this same DDL (d1_sync.CREDITS_DDL), so the table
-- creates itself; a failed credit batch costs the credits and nothing else.
CREATE TABLE IF NOT EXISTS boost_credits (
  event_id     TEXT NOT NULL,
  role         TEXT NOT NULL,          -- 'track' | 'host'
  podcast_guid TEXT,
  item_guid    TEXT NOT NULL,
  sats         INTEGER NOT NULL,
  pct          REAL,
  method       TEXT NOT NULL,          -- 'rss' | 'medium' | 'tag'
  PRIMARY KEY (event_id, role)
);
CREATE INDEX IF NOT EXISTS idx_credits_podcast ON boost_credits(podcast_guid);
CREATE INDEX IF NOT EXISTS idx_credits_item    ON boost_credits(item_guid);

-- Every collector alias (guid_aliases, chains flattened), so /show/<old guid>
-- can redirect after a show is merged into another. Replaced whole by the delta
-- when the alias set changes (d1_sync.push_aliases, which carries this DDL).
CREATE TABLE IF NOT EXISTS podcast_aliases (
  from_guid TEXT PRIMARY KEY,
  to_guid   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS podcasts (
  podcast_guid  TEXT PRIMARY KEY,
  title         TEXT,
  image         TEXT,
  artwork       TEXT,               -- second-chance art URL (<itunes:image> when it differs from <image>); site falls back when `image` 404s
  feed_url      TEXT,
  medium        TEXT,
  author        TEXT,               -- <itunes:author>: 'Artist' on music, weak 'by' on podcasts; raw string
  -- ⚠️ ADDED OUT-OF-BAND with ALTER TABLE ... ADD COLUMN on the live remote, the
  -- same way `artwork` and the profiles fields were — see the note over `profiles`.
  language      TEXT,               -- RSS <language>, primary subtag only ('en','de'); NULL = feed declares
                                    -- none, which is NOT English (48% of music feeds vs 99% of podcasts)
  -- ⚠️ ADDED OUT-OF-BAND with ALTER TABLE ... ADD COLUMN on the live remote,
  -- like `language`. The publisher (artist) feed this show's RSS declares itself
  -- part of (<podcast:publisher> / flat medium="publisher" remoteItem); joins
  -- publishers.publisher_guid. NULL = the feed declares none.
  publisher_guid TEXT,
  -- ⚠️ BOTH ADDED OUT-OF-BAND (2026-10-17), like `language`:
  --   ALTER TABLE podcasts ADD COLUMN description TEXT;
  --   ALTER TABLE podcasts ADD COLUMN first_boost_ts INTEGER;
  -- description: the channel <description> off PI's byguid answer, HTML stripped
  -- (the show page and podcasts_fts read it). first_boost_ts: created_at of the
  -- show's OLDEST live boost — the "New and Noteworthy" rail's axis (first boost
  -- within a window), stored raw so the query picks the window. Measured at
  -- build: 41 shows first boosted in the trailing 30 days, 98 in 90, and only 3
  -- of the 41 had three boosters, so the rail wants 90 days and a boosters floor.
  description   TEXT,
  first_boost_ts INTEGER,
  -- ⚠️ ADDED OUT-OF-BAND (2026-10-29): ALTER TABLE podcasts ADD COLUMN newest_item_ts INTEGER;
  -- The newest episode's datePublished off PI episodes/byfeedid (byguid carries
  -- no such field), unix seconds; NULL when PI lists no item and on the music
  -- side, which is never asked. The recommendation rails skip a PODCAST whose
  -- newest episode is over 183 days old (Reed's call); albums are never
  -- filtered on it. Kept fresh by the collector's show refresh gate.
  newest_item_ts INTEGER,
  -- ⚠️ ADDED OUT-OF-BAND (2026-12-19): ALTER TABLE podcasts ADD COLUMN track_count INTEGER;
  -- Music only: the feed's playable items, Podcast Index's episodeCount first and
  -- the feed's own <item>/<enclosure> count where PI has none (db.py's shows
  -- migration has the detail). A single is exactly 1; NULL is UNKNOWN, which the
  -- site reads as "not a single" (Reed, 2026-12-19: singles come off the Albums
  -- chart). Podcasts are always NULL. Kept fresh by the show refresh gate and
  -- the daily podroll sweep.
  track_count   INTEGER,
  boost_count   INTEGER,
  total_sats    INTEGER,
  booster_count INTEGER,
  episode_count INTEGER,
  latest_ts     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_podcasts_publisher ON podcasts(publisher_guid);
CREATE INDEX IF NOT EXISTS idx_podcasts_first  ON podcasts(first_boost_ts DESC);
CREATE INDEX IF NOT EXISTS idx_podcasts_latest ON podcasts(latest_ts DESC);
CREATE INDEX IF NOT EXISTS idx_podcasts_sats   ON podcasts(total_sats DESC);
CREATE INDEX IF NOT EXISTS idx_podcasts_boosts ON podcasts(boost_count DESC);

CREATE TABLE IF NOT EXISTS episodes (
  item_guid      TEXT PRIMARY KEY,
  podcast_guid   TEXT,
  title          TEXT,
  image          TEXT,
  published      INTEGER,
  duration       INTEGER,
  episode_number INTEGER,
  enclosure_url  TEXT,
  description    TEXT,                    -- full shownotes (the one heavier column)
  boost_count    INTEGER,
  total_sats     INTEGER,
  booster_count  INTEGER,                 -- DISTINCT boosters; 'Most boosters' sort
  latest_ts      INTEGER,                 -- newest boost on this episode; 'Latest boost' sort
  -- ⚠️ ADDED OUT-OF-BAND (2026-10-17): ALTER TABLE episodes ADD COLUMN first_boost_ts INTEGER;
  first_boost_ts INTEGER                  -- oldest live boost on this episode; the podcasts column's twin
);
CREATE INDEX IF NOT EXISTS idx_episodes_podcast ON episodes(podcast_guid);
CREATE INDEX IF NOT EXISTS idx_episodes_first   ON episodes(first_boost_ts DESC, total_sats DESC, item_guid);
-- One index per ranked sort /api/v1/episodes offers. Each is (sort column,
-- then the endpoint's exact tiebreakers) so ORDER BY is an index walk rather
-- than a temp B-tree over every episode: measured 19,499 rows read → 202 for an
-- all-time top-100. The trailing columns are load-bearing, not padding — an
-- index of (total_sats DESC) alone does NOT satisfy
-- `ORDER BY total_sats DESC, item_guid` and the scan comes back. Keep these in
-- step with `tiebreak` in functions/api/v1/episodes.js.
CREATE INDEX IF NOT EXISTS idx_episodes_sats      ON episodes(total_sats DESC, item_guid);
CREATE INDEX IF NOT EXISTS idx_episodes_boosts    ON episodes(boost_count DESC, total_sats DESC, item_guid);
CREATE INDEX IF NOT EXISTS idx_episodes_boosters  ON episodes(booster_count DESC, total_sats DESC, item_guid);
CREATE INDEX IF NOT EXISTS idx_episodes_latest    ON episodes(latest_ts DESC, total_sats DESC, item_guid);
CREATE INDEX IF NOT EXISTS idx_episodes_published ON episodes(published DESC, total_sats DESC, item_guid);

-- <podcast:podroll> — the shows a feed recommends, one row per recommendation.
-- Parsed from raw RSS by the collector (Podcast Index does not carry this tag).
--
-- BOTH endpoints' display fields are denormalized onto the edge on purpose. The
-- show page reads this table in two directions — what this show recommends, and
-- who recommends this show — and a join to `podcasts` would only answer for the
-- half of targets that have boosts, since that table holds nothing else. Carrying
-- the fields makes either direction one indexed read that renders every card. The
-- table is a few hundred rows; the duplication costs nothing.
--
-- *_linked is 1 when that end has a /show page (boosts AND a title). A 0 means
-- render the card but point it at the feed, not at us.
CREATE TABLE IF NOT EXISTS podroll (
  source_guid    TEXT NOT NULL,
  position       INTEGER NOT NULL,   -- order in the block = the publisher's ranking
  target_guid    TEXT,               -- remoteItem feedGuid; nullable (a few give only a URL)
  target_url     TEXT,
  source_title   TEXT,
  source_image   TEXT,
  source_artwork TEXT,
  source_medium  TEXT,
  source_author  TEXT,
  source_linked  INTEGER,
  target_title   TEXT,
  target_image   TEXT,
  target_artwork TEXT,
  target_medium  TEXT,
  target_author  TEXT,
  target_linked  INTEGER,
  PRIMARY KEY (source_guid, position)
);
CREATE INDEX IF NOT EXISTS idx_podroll_target ON podroll(target_guid);

-- <podcast:publisher> — the artist tier above albums. `publishers` is one row
-- per publisher feed (title/art/description parsed from the feed itself by the
-- collector's publishers pass); `publisher_albums` is that feed's channel-level
-- album list, ordered, with display fields denormalized like podroll's and for
-- the same reason: a join to `podcasts` only answers for the albums that have
-- boosts, and most of a publisher's catalogue doesn't. Both are replaced
-- wholesale by `d1_sync.py --remote-publishers`; the boost delta never touches
-- them. show_count = indexed shows declaring this publisher (post-exclusion) —
-- what a /api/v1/publishers listing would rank by. album_linked = that album
-- has a /show page here (boosts AND a title); 0 = render the card but point it
-- at the feed.
CREATE TABLE IF NOT EXISTS publishers (
  publisher_guid TEXT PRIMARY KEY,
  feed_url       TEXT,
  title          TEXT,               -- the artist, in practice
  image          TEXT,
  artwork        TEXT,               -- second-chance art URL, cover-art chain rules
  description    TEXT,
  show_count     INTEGER
);
CREATE TABLE IF NOT EXISTS publisher_albums (
  publisher_guid TEXT NOT NULL,
  position       INTEGER NOT NULL,   -- order in the publisher's own feed
  album_guid     TEXT,               -- remoteItem feedGuid; joins podcasts.podcast_guid
  album_url      TEXT,
  album_title    TEXT,
  album_image    TEXT,
  album_artwork  TEXT,
  album_medium   TEXT,
  album_author   TEXT,
  album_linked   INTEGER,
  PRIMARY KEY (publisher_guid, position)
);
CREATE INDEX IF NOT EXISTS idx_pub_albums_album ON publisher_albums(album_guid);

-- Playlists (musicL feeds; Reed 2026-12-18: everything Boost Me Bitch surfaces,
-- OnlyBoosts surfaces). The list of lists is playlists.json at the repo root;
-- bots/global-boost-scan/playlists.py is the design record. One row per playlist
-- feed, keyed by its channel podcast:guid; its songs in feed order, with display
-- fields carried on the row because most songs have no `episodes` row here.
-- Written by `d1_sync.py --remote-playlists`, per playlist and only when its
-- content changed; the boost delta never touches either table. A playlist that
-- answered 404/410 or left its source keeps its rows with gone=1.
-- source = the playlists.json key (bmb, v4vmusic, podtunes, chadf);
-- owner_pubkey = hex, from BMB's authenticated maker or the CHANNEL-level
-- <podcast:txt purpose="npub"|"nostr">, never an item's or a person's, else NULL;
-- value_json = the channel podcast:value as parsed, for display only;
-- updated = lastBuildDate, else pubDate (epoch seconds).
CREATE TABLE IF NOT EXISTS playlists (
  playlist_guid TEXT PRIMARY KEY,
  feed_url      TEXT,
  title         TEXT,
  description   TEXT,
  author        TEXT,
  image         TEXT,
  link          TEXT,
  source        TEXT,
  source_page   TEXT,
  owner_pubkey  TEXT,
  value_json    TEXT,
  song_count    INTEGER,             -- rows in playlist_items (exclusions applied)
  updated       INTEGER,
  fetched_at    INTEGER,
  gone          INTEGER NOT NULL DEFAULT 0,
  -- ⚠️ ADDED OUT-OF-BAND (2026-12-19) on the live remote:
  --   ALTER TABLE playlists ADD COLUMN source_feed TEXT;
  --   ALTER TABLE playlists ADD COLUMN language TEXT;
  source_feed   TEXT,                -- channel txt purpose="source-feed" URL, http(s) only
  language      TEXT,                -- channel <language> primary subtag; NULL = none declared, never English
  --   ALTER TABLE playlists ADD COLUMN in_pi INTEGER;
  --   ALTER TABLE playlists ADD COLUMN pi_checked_at INTEGER;
  -- in_pi: 1 = Podcast Index holds the guid (byguid), 0 = it answered no, NULL =
  -- never asked; an error leaves the last answer. Daily. The heart shows on 1 only
  -- (BMB writes a playlist favorite to kind 10333 only for one PI holds).
  in_pi         INTEGER,
  pi_checked_at INTEGER,
  --   ALTER TABLE playlists ADD COLUMN changed_at INTEGER;   (2026-12-20)
  -- changed_at: when the playlist's content last changed (epoch seconds): its
  -- row less bookkeeping, or any song as projected (a swap at the same count, a
  -- song's fields, an exclusion). An unchanged refetch leaves it. OnlyBoosts
  -- Radio refetches a playlist it keeps on the phone when this moves.
  changed_at    INTEGER,
  --   ALTER TABLE playlists ADD COLUMN non_music INTEGER;   (2026-12-20)
  -- non_music: of the song_count songs, how many have a medium (playlist_items
  -- .medium as the site derives it) that is declared and is not music, case-folded.
  -- OnlyBoosts Radio shows music only and keeps song_count - non_music.
  non_music     INTEGER
);
-- position = the remoteItem's index in the feed; a song in an excluded show is
-- left out, so positions can skip. resolved: 1 = the song is in `episodes`,
-- 0 = its display fields came from its own feed or Podcast Index, NULL =
-- nothing answered yet (feed_guid/item_guid only).
CREATE TABLE IF NOT EXISTS playlist_items (
  playlist_guid TEXT NOT NULL,
  position      INTEGER NOT NULL,
  feed_guid     TEXT,
  item_guid     TEXT,
  feed_url      TEXT,
  medium        TEXT,                -- lowercased: our show's, else the remoteItem's, else the song feed's own (db.PLAYLIST_ITEM_MEDIUM)
  item_title    TEXT,
  item_image    TEXT,
  album_title   TEXT,
  author        TEXT,
  enclosure_url TEXT,
  duration      INTEGER,             -- seconds
  resolved      INTEGER,
  -- ⚠️ ADDED OUT-OF-BAND (2026-12-19) on the live remote:
  --   ALTER TABLE playlist_items ADD COLUMN section TEXT;
  --   ALTER TABLE playlist_items ADD COLUMN section_purpose TEXT;
  -- The text of the nearest channel <podcast:txt> above the song whose purpose
  -- is episode or playcount (ChadF's "166th Edition", "26 plays"), in document
  -- order; both NULL before the first one. Taken before exclusions.
  section         TEXT,
  section_purpose TEXT,
  PRIMARY KEY (playlist_guid, position)
);
CREATE INDEX IF NOT EXISTS idx_playlist_items_item ON playlist_items(item_guid);
-- Per playlist and boost-time window (Reed 2026-12-19: playlists are a Music
-- chart view like albums, counted like one): every credited row whose item is
-- one of the playlist's songs, or whose boost was SIGNED on the playlist's guid
-- (a direct boost, or a song boosted through it), each boost once. Only the box
-- knows the as-signed guid of every boost, so the edge reads this table for every
-- range and computes none of it. Written on every tick, changed rows only; a
-- playlist with no boost in a window has no row there. A boost on a playlist is
-- never a podcasts row (db.not_playlist).
-- range: '1w' | '1m' | '1y' | 'all'.
CREATE TABLE IF NOT EXISTS playlist_windows (
  range         TEXT NOT NULL,
  playlist_guid TEXT NOT NULL,
  boost_count   INTEGER NOT NULL,
  total_sats    INTEGER NOT NULL,
  booster_count INTEGER NOT NULL,
  boosted_songs INTEGER NOT NULL,     -- distinct item_guid among the window's boosts
  latest_ts     INTEGER,
  PRIMARY KEY (range, playlist_guid)
);
-- Windowed figures (Reed, 2026-12-18: precompute the charts, after D1 reads
-- tripled). Per show and per episode inside each boost-time window, the numbers
-- the windowed branches of /api/v1/podcasts and /api/v1/episodes used to GROUP
-- over `CREDITED` on every request: same definition (db.credited_rows, a boost
-- counted by COUNT(DISTINCT event_id)), the window's cutoff taken at the
-- collector's tick, so at most one tick (2 min) behind. `d1_sync.py
-- --remote-windows` writes only the rows that changed, on every tick; a show or
-- episode with no boost left in a window is deleted from that range. Follows,
-- an explicit `since` and per-show drawers stay live: they are personal or small.
-- range: '1w' | '1m' | '1y' (RANGE_DAYS less `all`, which the podcasts and
-- episodes columns already precompute).
CREATE TABLE IF NOT EXISTS podcast_windows (
  range         TEXT NOT NULL,
  podcast_guid  TEXT NOT NULL,
  boost_count   INTEGER NOT NULL,
  total_sats    INTEGER NOT NULL,
  booster_count INTEGER NOT NULL,
  episode_count INTEGER NOT NULL,     -- distinct item_guid among the window's boosts
  latest_ts     INTEGER,
  PRIMARY KEY (range, podcast_guid)
);
CREATE TABLE IF NOT EXISTS episode_windows (
  range          TEXT NOT NULL,
  item_guid      TEXT NOT NULL,
  b_podcast_guid TEXT,                -- MIN(podcast_guid) over the group, as AGG_SELECT takes it
  boost_count    INTEGER NOT NULL,
  total_sats     INTEGER NOT NULL,
  booster_count  INTEGER NOT NULL,
  latest_ts      INTEGER,
  PRIMARY KEY (range, item_guid)
);

-- Show similarity (2026-10-17; bots/global-boost-scan/similar.py is the design
-- record). For every show with >= 3 distinct boosters, its 20 most similar shows
-- on the same medium side by cosine over the DISTINCT-booster sets,
-- |A∩B| / sqrt(|A|·|B|), relay-bot publisher keys left out. Replaced wholesale by
-- `d1_sync.py --remote-similar` on the daily podroll run; the boost delta never
-- touches it. Nothing per member lives here: the edge POSTs a member's seed
-- shows and sums `score` over the candidates. The full top 20 is stored rather
-- than a floored list so a single-seed rail can insist on shared_boosters >= 2
-- (half of all pairs share exactly one booster) while the summed rail relaxes
-- it, with no resync. ~12k rows at build.
CREATE TABLE IF NOT EXISTS show_similar (
  podcast_guid    TEXT NOT NULL,
  other_guid      TEXT NOT NULL,     -- joins podcasts.podcast_guid (always a boosted show)
  score           REAL NOT NULL,     -- cosine, 0 < score <= 1
  shared_boosters INTEGER NOT NULL,  -- |A∩B|
  rank            INTEGER NOT NULL,  -- 1..20 within podcast_guid; score desc, shared desc, guid asc
  PRIMARY KEY (podcast_guid, rank)
);
CREATE INDEX IF NOT EXISTS idx_show_similar_other ON show_similar(other_guid);

-- Song similarity (2026-12-19, Reed's songs-first go; similar.py#compute_songs).
-- show_similar's rule one level down: for every song (a music item_guid) with
-- >= 3 distinct boosters, its 20 most similar songs by the same cosine, where a
-- boost during a value-time split counts on the song it played over
-- (boost_credits role='track'). Keyed on item_guid alone, like episodes. Same-
-- album pairs are kept; the homepage rail applies its own album and artist caps
-- (OB-web, 2026-12-19), and the feed guids ride each row so that cap needs no
-- join. Replaced wholesale with show_similar by `d1_sync.py --remote-similar`.
CREATE TABLE IF NOT EXISTS song_similar (
  item_guid          TEXT NOT NULL,
  other_item_guid    TEXT NOT NULL,  -- joins episodes.item_guid (always a boosted song)
  podcast_guid       TEXT,           -- item_guid's feed (canonical, never a playlist)
  other_podcast_guid TEXT,           -- other_item_guid's feed
  score              REAL NOT NULL,  -- cosine, 0 < score <= 1
  shared_boosters    INTEGER NOT NULL,
  rank               INTEGER NOT NULL, -- 1..20 within item_guid; score desc, shared desc, guid asc
  PRIMARY KEY (item_guid, rank)
);
CREATE INDEX IF NOT EXISTS idx_song_similar_other ON song_similar(other_item_guid);

-- ⚠️ CREATE TABLE IF NOT EXISTS DOES NOT ADD A COLUMN to an existing remote
-- table, so applying this file is NOT how the five fields below reach a D1 that
-- already has a `profiles` table. They were added out-of-band with ALTER TABLE
-- ... ADD COLUMN, the same way `podcasts.artwork` was. This declaration is for a
-- database built from scratch; keep the two in step by hand.
CREATE TABLE IF NOT EXISTS profiles (
  pubkey       TEXT PRIMARY KEY,
  name         TEXT,
  display_name TEXT,
  picture      TEXT,
  nip05        TEXT,
  about        TEXT,
  lud16        TEXT,   -- lightning address; lud06 is the older bech32 LNURL form
  lud06        TEXT,   -- of the same field, kept separate because it renders differently
  website      TEXT,
  banner       TEXT
);

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);

-- Full-text search (SQLite FTS5, built into D1). Standalone tables that carry the
-- row id UNINDEXED alongside the searchable text: MATCH the text, get the id back,
-- join to the base table. Populated by the sync step.
--
-- CHANGING A COLUMN LIST HERE IS NOT ENOUGH. `CREATE VIRTUAL TABLE IF NOT EXISTS`
-- silently keeps an existing table's old shape, so applying this file over a live
-- D1 will NOT add a column — the table has to be dropped and repopulated. That is
-- what `d1_sync.py --rebuild-fts` does, and it is the only supported path.
CREATE VIRTUAL TABLE IF NOT EXISTS boosts_fts   USING fts5(event_id UNINDEXED, message);
-- author alongside title: an artist name is what people type when they're looking
-- for a music feed, and matching it here is what lets /api/v1/search?type=podcasts
-- answer that server-side instead of only the static rollup doing it client-side.
-- description joined both tables on 2026-10-17 for the front-door search (6.1 MB
-- of show notes over 11.5k episodes, p50 578 bytes, max 9.5 KB; already plain
-- text). ⚠️ EVERY EXISTING MATCH SITE NAMES ITS COLUMNS — `{title author} : (…)`
-- through _common.js#ftsMatch's second argument — so the feed typeaheads kept
-- their title/author/show semantics when the column arrived; only a search that
-- wants show notes omits the column list.
CREATE VIRTUAL TABLE IF NOT EXISTS podcasts_fts USING fts5(podcast_guid UNINDEXED, title, author, description);
-- `show` alongside the episode title because the feed contract is "episode title,
-- plus the show behind it" — typing a show name into the Episodes feed has to list
-- that show's episodes. Title alone regresses it badly: "UNGOVERNABLE" is 135
-- episodes of that show but only 2 episodes with the word in their own title, both
-- belonging to other shows.
CREATE VIRTUAL TABLE IF NOT EXISTS episodes_fts USING fts5(item_guid UNINDEXED, title, show, description);
-- Artist names, for the same search; replaced with the publisher projection.
CREATE VIRTUAL TABLE IF NOT EXISTS publishers_fts USING fts5(publisher_guid UNINDEXED, title);

-- ⚠️ WRITTEN BY THE SITE, NOT THE COLLECTOR. `/api/v1/boosts/ingest`
-- (functions/api/v1/boosts/ingest.js) indexes a boost sent from OnlyBoosts the
-- moment its note is published, ahead of the scan, and records every row it
-- wrote here so the collector can tell an edge-written boost from its own. The
-- endpoint creates this table itself (CREATE TABLE IF NOT EXISTS on its write
-- batch) so it works from first deploy; this copy is so a rebuilt database
-- carries it. Two collector duties hang off it — see d1_sync.py:
--   1. a boost in this table is REPLACED by the delta, not ignored, so the
--      collector's parse, guid canonicalization and client classification win;
--   2. a row here older than a few hours with no local counterpart is an orphan
--      (the note never reached a relay the scan reads) and is deleted, with the
--      show and episode it touched recounted.
-- The stub `podcasts` / `episodes` rows the endpoint may create (title only)
-- are overwritten by the collector's INSERT OR REPLACE with no marker needed.
CREATE TABLE IF NOT EXISTS boosts_edge (
  event_id     TEXT PRIMARY KEY,
  ingested_at  INTEGER NOT NULL,   -- unix seconds, when the edge wrote it
  podcast_guid TEXT,
  item_guid    TEXT
);

-- Everyone's PUBLIC PC 2.0 favorites (kind 10333), for the "Most Favorited"
-- rails. Written by the collector (favorites.py; it creates the table on first
-- push, this copy is for a rebuild). One row per entry of each author's newest
-- list: a feed favorite has item_guid '', a legacy item with no feed above it
-- has feed_guid ''. A newer list replaces its author's rows whole; an author a
-- pass did not see keeps them. Excluded boosters, shows and episodes never
-- land, and an aliased feed guid is written as the show it became. The
-- encrypted private half is never read. The site decides who counts (Reed
-- 2026-12-24: only people who have boosted).
CREATE TABLE IF NOT EXISTS favorites (
  pubkey          TEXT NOT NULL,     -- hex, the list's author
  feed_guid       TEXT NOT NULL,     -- lowercased; '' for a legacy item with no feed
  item_guid       TEXT NOT NULL,     -- as written (opaque, sometimes a URL); '' for a feed favorite
  list_created_at INTEGER NOT NULL,  -- created_at of the list these rows came from
  PRIMARY KEY (pubkey, feed_guid, item_guid)
);
CREATE INDEX IF NOT EXISTS idx_favorites_item ON favorites(item_guid);
CREATE INDEX IF NOT EXISTS idx_favorites_feed ON favorites(feed_guid);

-- Value Playback Receipts (kind 3369) and their running totals (kind 33369),
-- ChadF's PC20-Nostr draft (nip-value-playback-events.md): a listener's own
-- record of sats a stream interval or an auto boost settled. Written by the
-- collector (playback.py; it creates the table on first push, this copy is for
-- a rebuild): each record on relay.onlyboosts.social, parsed; of a 33369 only
-- the newest per author and d; none excluded. Self-reported (no receipt or
-- preimage is checked), and nothing on the site reads it yet (Reed, 2027-01-01).
CREATE TABLE IF NOT EXISTS playback_receipts (
  id              TEXT PRIMARY KEY,
  kind            INTEGER NOT NULL,  -- 3369 or 33369
  pubkey          TEXT NOT NULL,     -- hex, the listener
  d               TEXT,              -- a 33369's d: the podcast id it totals
  feed_guid       TEXT,              -- from the i tags, as written
  item_guid       TEXT,
  publisher_guid  TEXT,
  action          TEXT,              -- stream, auto or boost (3369)
  amount_msat     INTEGER NOT NULL,  -- the interval's (3369) or the total (33369)
  start_at        INTEGER,
  end_at          INTEGER,
  position        INTEGER,
  session         TEXT,
  app             TEXT,
  created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_playback_feed ON playback_receipts(feed_guid);
CREATE INDEX IF NOT EXISTS idx_playback_item ON playback_receipts(item_guid);
CREATE INDEX IF NOT EXISTS idx_playback_pubkey ON playback_receipts(pubkey);

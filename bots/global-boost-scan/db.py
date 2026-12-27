#!/usr/bin/env python3
"""SQLite index for the OnlyBoosts global podcast-boost collector.

The collector-side source of truth. kind-1 boosts are immutable, so dedup is by
`event_id` (INSERT OR IGNORE). Shows / episodes / profiles are enrichment caches
keyed by their natural id and refreshed in place. `scan_state` holds each
relay's resumable backfill cursor so a killed deep scan continues where it left
off.

Nothing here touches the network — pure storage. The website never queries this
DB directly; a separate exporter renders static JSON shards from it.
"""

import json
import sqlite3
import sys
import time
from pathlib import Path

if str(Path(__file__).resolve().parent) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

import excludes as excludes_mod
from classify import MAX_BOOST_SATS


# ── the ingest guard ──────────────────────────────────────────────────────────
# Everything stored here is somebody else's text: a signed note, a feed, a
# kind 0. D1 refuses a statement over 100 KB, a NUL or a lone surrogate can
# fail a bind or a batch, and `d1_sync` retries a failed batch on every tick
# forever, so one hostile row would stall every push behind it (the
# Coordinator's review after the Primal worm, 2026-12-10). So the text is
# made safe where it is written, with caps measured against what real data
# needed on the day: the longest boost message stored was 7,941 bytes, an
# item guid 429, an episode description 9,456, a profile picture 12,927 (a
# data: URI), a profile `about` 1,963.
BOOST_MESSAGE_MAX = 16_384
KEY_MAX = 1_024              # a guid or url longer than this is not one
FEED_DESCRIPTION_MAX = 32_768
FEED_TEXT_MAX = 4_096
PROFILE_IMAGE_MAX = 16_384   # picture, banner: data: URIs are real
PROFILE_FIELD_MAX = 4_096
FUTURE_SLACK = 3_600         # a note dated later than this is read again later

_URLISH = ("url", "image", "artwork", "picture", "banner", "website")


def clean_text(v, max_bytes, truncate=True):
    """A string fit to store, or None. Not a string → None. NULs removed, lone
    surrogates (which json.loads makes of "\\ud800" and sqlite3 cannot bind)
    replaced, and the UTF-8 cut to `max_bytes` at a character boundary; with
    `truncate=False` an over-long value is None instead, for a URL, which cut
    short is a broken link rather than a shorter one."""
    if not isinstance(v, str):
        return None
    b = v.replace("\x00", "").encode("utf-8", "replace")
    if len(b) > max_bytes:
        if not truncate:
            return None
        b = b[:max_bytes]
    return b.decode("utf-8", "ignore")


def _clean_fields(row, caps):
    """`clean_text` over every string field of a metadata row; `caps` maps a
    field to its cap, the rest take FEED_TEXT_MAX. Non-string values pass."""
    out = dict(row)
    for k, v in row.items():
        if isinstance(v, str):
            out[k] = clean_text(v, caps.get(k, FEED_TEXT_MAX),
                                truncate=not k.endswith(_URLISH))
    return out


def _boost_fit(b, now):
    """The boost as it may be stored, or None to drop it. A note is signed by
    whoever wrote it, so a verified one can still carry a megabyte message, a
    NUL, a guid no feed has, or a date in 2100 that would top every "latest"
    list for 75 years."""
    ts = b.get("created_at")
    if type(ts) is not int or ts <= 0 or ts > now + FUTURE_SLACK:
        return None
    for key in ("podcast_guid", "item_guid"):
        v = b.get(key)
        if v is not None and (not isinstance(v, str) or "\x00" in v
                              or len(v.encode("utf-8", "replace")) > KEY_MAX):
            return None
    sats = b.get("sats")
    paid = b.get("paid_at")
    return {**b,
            "sats": sats if type(sats) is int and sats >= 0 else None,
            "paid_at": paid if type(paid) is int and 0 < paid <= ts else None,
            "message": clean_text(b.get("message"), BOOST_MESSAGE_MAX),
            "item_url": clean_text(b.get("item_url"), KEY_MAX, truncate=False),
            "show_url": clean_text(b.get("show_url"), KEY_MAX, truncate=False),
            "client": clean_text(b.get("client"), FEED_TEXT_MAX)}

SCHEMA = """
CREATE TABLE IF NOT EXISTS boosts (
    event_id        TEXT PRIMARY KEY,
    booster_pubkey  TEXT NOT NULL,
    booster_npub    TEXT,
    created_at      INTEGER NOT NULL,
    sats            INTEGER,
    amount_source   TEXT,
    podcast_guid    TEXT,          -- as-signed by the note (may be a phantom: feed id / item guid / slug)
    canonical_guid  TEXT,          -- resolved real podcast guid when podcast_guid is a phantom; NULL = trust podcast_guid
    item_guid       TEXT,
    item_url        TEXT,
    show_url        TEXT,
    message         TEXT,
    client          TEXT,          -- RAW NIP-89 client tag, exactly as signed. On 1.3%
                                   -- of boosts. Never overwritten by the classifier.
    -- Derived by clients.py — OUR inference, not anything a publisher wrote.
    client_id       TEXT,          -- slug of the app that PUBLISHED the note
    client_via      TEXT,          -- for a relayed boost, the app it came FROM. Only
                                   -- chadf-boostbot sets this; those apps published
                                   -- nothing to Nostr, so they are never a client_id.
    client_src      TEXT,          -- how client_id was reached: boostbot-pubkey |
                                   -- client-tag | fountain-itag. NULL = unattributed.
    r_urls          TEXT,          -- JSON array
    raw_json        TEXT,          -- full signed event, for anything we didn't model
    excluded        INTEGER NOT NULL DEFAULT 0
                                   -- 1 = on the exclusion list, or over
                                   -- classify.MAX_BOOST_SATS and not in screen_allow;
                                   -- still indexed here, never published. Materialized
                                   -- by apply_excludes(); see excludes.py.
);
CREATE INDEX IF NOT EXISTS idx_boosts_created  ON boosts(created_at);
CREATE INDEX IF NOT EXISTS idx_boosts_booster  ON boosts(booster_pubkey);
CREATE INDEX IF NOT EXISTS idx_boosts_podcast  ON boosts(podcast_guid);
CREATE INDEX IF NOT EXISTS idx_boosts_item     ON boosts(item_guid);

-- Phantom-guid canonicalization. A client sometimes puts a value that is NOT a
-- podcast:guid (a Podcast Index feed id, an item guid, or a freeform episode
-- slug) into the NIP-73 podcast:guid tag, fragmenting one real show into many
-- phantom rows. This maps a raw (as-signed) guid onto the real podcast guid.
-- The boost row keeps its as-signed podcast_guid; canonical_guid is materialized
-- from this table by the resolver, and everything downstream reads
-- COALESCE(canonical_guid, podcast_guid). See resolve_guids.py.
CREATE TABLE IF NOT EXISTS guid_aliases (
    raw_guid        TEXT PRIMARY KEY,   -- the phantom value as it appears in the tag
    canonical_guid  TEXT NOT NULL,      -- the real podcast:guid it belongs to
    method          TEXT,               -- how it was resolved (feedurl-local, pi-byfeedid, suffix-strip, curated, ...)
    resolved_at     INTEGER
);

CREATE TABLE IF NOT EXISTS shows (
    podcast_guid  TEXT PRIMARY KEY,
    title         TEXT,
    image         TEXT,
    artwork       TEXT,          -- second-chance art URL (<itunes:image> when it
                                 -- differs from <image>); the site falls back to it
                                 -- when `image` 404s. NULL when there's no distinct
                                 -- alternate. See enrich._show_from_feed.
    feed_url      TEXT,
    feed_id       INTEGER,
    itunes_id     INTEGER,
    medium        TEXT,
    author        TEXT,          -- <itunes:author>: artist on music feeds, a weak
                                 -- "by" line on podcasts (may be a network/publisher,
                                 -- not a host). Raw string; the site hides it when it
                                 -- just repeats the title. NOT a podcast:person credit.
    language      TEXT,          -- RSS channel <language>, normalized to the PRIMARY
                                 -- SUBTAG, lowercased: en-US/en-us/en-gb all store
                                 -- 'en'. See enrich._normalize_language for why the
                                 -- region is dropped. NULL means the feed declares
                                 -- none — which is NOT "English", and is 52% of music
                                 -- feeds (Wavlake emits no <language>), so a filter
                                 -- must never fold NULL into a language.
    discovered_via TEXT,         -- provenance: NULL/'boost' = someone boosted it;
                                 -- 'podroll' = resolved only because another feed
                                 -- recommends it, so it may have no boosts at all and
                                 -- then appears in no export or D1 row — it exists to
                                 -- give a podroll card its title and artwork. Written
                                 -- once at insert and never promoted, so it records how
                                 -- a show FIRST arrived; nothing counts off it (stats()
                                 -- asks the boosts table directly, which self-corrects).
    podroll_checked_at INTEGER,  -- last time we fetched this feed looking for a podroll
    podroll_status TEXT,         -- outcome of that fetch: ok | none | truncated | http-<n> | err-<Type>
    publisher_guid TEXT,         -- the publisher feed (artist tier) this feed's channel
                                 -- declares itself part of, via <podcast:publisher> or a flat
                                 -- medium="publisher" remoteItem. Extracted by
                                 -- podroll.py#parse_publisher on the podroll sweep's clean
                                 -- reads; see the publishers table for the other end.
    publisher_feed_url TEXT,
    checked_at    INTEGER,       -- when we last LOOKED at Podcast Index for this show
                                 -- (the refresh gate — see shows_needing_refresh)
    updated_at    INTEGER,       -- when the row's CONTENT last changed (the D1 drift gate)
    track_count   INTEGER,       -- music only: the feed's playable items (a single is 1).
                                 -- NULL = unknown, never "not a single". See the migration.
    track_count_src TEXT,        -- 'pi' | 'rss' | 'mi': who answered; local only, never projected
    meta_src     TEXT,           -- 'mi' when Music Index built the row; NULL = Podcast Index. Local only
    mi_feed_url  TEXT            -- Music Index's feed URL for an 'mi' row; feed_url only once verified. Local only
);

-- <podcast:podroll> — the shows a show's own feed recommends. Feed-level only:
-- every remoteItem observed in the wild points at a feed (feedGuid/feedUrl), none
-- at an item, so there is no item column. Parsed from raw RSS by podroll.py;
-- Podcast Index does not carry this tag.
--
-- Rows are an ORDERED LIST replaced wholesale per source (delete-then-insert), so
-- `position` is a stable part of the key and a removed recommendation disappears
-- rather than lingering. `target_guid` is a real podcast:guid and joins straight to
-- shows.podcast_guid — but it is nullable (a few feeds give only a feedUrl), which
-- is the other reason the key is (source, position) rather than (source, target).
CREATE TABLE IF NOT EXISTS podroll (
    source_guid   TEXT NOT NULL,   -- the show whose feed carries the block
    position      INTEGER NOT NULL,-- order within the block = the publisher's own ranking
    target_guid   TEXT,            -- remoteItem feedGuid (the join key; ~99% present)
    target_url    TEXT,            -- remoteItem feedUrl
    target_title  TEXT,            -- remoteItem title attr, if any — publisher's hint only
    target_medium TEXT,            -- remoteItem medium attr, if any — publisher's hint only
    updated_at    INTEGER,
    PRIMARY KEY (source_guid, position)
);
CREATE INDEX IF NOT EXISTS idx_podroll_target ON podroll(target_guid);

-- <podcast:publisher> — the publisher feed (artist tier) each album feed
-- declares itself part of. The LINK lives on shows.publisher_guid /
-- shows.publisher_feed_url (extracted during the podroll sweep at zero extra
-- fetches); these two tables are the other end — the publisher feeds
-- themselves, fetched by publishers.py, which carries the design record.
CREATE TABLE IF NOT EXISTS publishers (
    publisher_guid  TEXT PRIMARY KEY, -- the guid album feeds link by (equal to the
                                      -- feed's own podcast:guid on every clean case)
    feed_url        TEXT,
    title           TEXT,             -- the artist, in practice
    image           TEXT,
    artwork         TEXT,             -- enrich convention: <itunes:image> when it differs
    description     TEXT,
    checked_at      INTEGER,          -- when the publisher feed was last fetched
    status          TEXT,             -- ok | not-publisher | http-<n> | err-<Type>
    updated_at      INTEGER
);

-- The albums a publisher feed lists (its channel-level remoteItems), an ordered
-- list replaced wholesale per publisher — the podroll shape one tier up, and the
-- reverse edge exists even for albums nobody has boosted yet.
CREATE TABLE IF NOT EXISTS publisher_albums (
    publisher_guid  TEXT NOT NULL,
    position        INTEGER NOT NULL, -- order in the publisher's own list
    album_guid      TEXT,             -- remoteItem feedGuid — ⚠️ NOT a reliable join key
                                      -- against shows.podcast_guid: Wavlake writes its
                                      -- INTERNAL feed id here, not the album's declared
                                      -- podcast:guid (see the parse-site note in
                                      -- publishers.py). Join via album_url instead.
                                      -- Nullable like podroll.
    album_url       TEXT,             -- remoteItem feedUrl
    album_title     TEXT,             -- remoteItem title attr, if any — publisher's own hint
    album_medium    TEXT,             -- remoteItem medium attr ('music' on all observed)
    updated_at      INTEGER,
    PRIMARY KEY (publisher_guid, position)
);
CREATE INDEX IF NOT EXISTS idx_pub_albums_album ON publisher_albums(album_guid);

-- Playlists (musicL feeds), fetched by playlists.py, which carries the design
-- record; the list of lists is the repo's playlists.json. `playlists` keeps the
-- last good copy of each feed (a failed fetch changes only status/checked_at;
-- a 404/410 or a feed its source stopped naming sets gone=1). `playlist_items`
-- is its song list as the feed gives it, replaced wholesale per playlist.
-- d1_hash is what --remote-playlists last pushed, so only a changed playlist is
-- rewritten there. changed_at is when the playlist's CONTENT last changed (see
-- stamp_playlist_changes); content_hash, local only, is what it compares.
CREATE TABLE IF NOT EXISTS playlists (
    playlist_guid   TEXT PRIMARY KEY,  -- the channel podcast:guid
    feed_url        TEXT,
    title           TEXT,
    description     TEXT,
    author          TEXT,
    image           TEXT,
    link            TEXT,
    source          TEXT,              -- playlists.json key
    source_page     TEXT,
    owner_pubkey    TEXT,              -- hex; BMB's maker or the channel txt npub
    value_json      TEXT,
    updated         INTEGER,           -- lastBuildDate, else pubDate
    fetched_at      INTEGER,           -- last good fetch
    checked_at      INTEGER,           -- last attempt
    status          TEXT,              -- ok | http-<n> | err-<Type> | skip-<why> | left-source
    gone            INTEGER NOT NULL DEFAULT 0,
    d1_hash         TEXT,
    source_feed     TEXT,              -- the channel txt purpose="source-feed" URL
    language        TEXT,              -- channel <language>, primary subtag; NULL = none declared
    in_pi           INTEGER,           -- 1 Podcast Index holds the guid, 0 it says no, NULL never asked
    pi_checked_at   INTEGER,           -- when in_pi was last answered (an error leaves both)
    changed_at      INTEGER,           -- when the content last changed (stamp_playlist_changes)
    content_hash    TEXT               -- the hash changed_at was stamped on; local only
);
CREATE TABLE IF NOT EXISTS playlist_items (
    playlist_guid   TEXT NOT NULL,
    position        INTEGER NOT NULL,  -- remoteItem index in the feed
    feed_guid       TEXT,
    item_guid       TEXT,
    feed_url        TEXT,              -- the remoteItem's feedUrl, if it gave one
    medium          TEXT,
    section         TEXT,              -- the nearest channel txt above it, purpose episode|playcount
    section_purpose TEXT,              -- that txt's purpose; both NULL before the first one
    PRIMARY KEY (playlist_guid, position)
);
CREATE INDEX IF NOT EXISTS idx_playlist_items_item ON playlist_items(item_guid);
-- Display fields for playlist songs we hold no `episodes` row for, from the
-- song's own feed (one fetch per feed). resolved 0 = answered, NULL = nothing
-- answered yet; asked again after playlists.SONG_RETRY. Never published as an
-- episode: `episodes` stays the boosted corpus. medium is the song feed's own
-- <podcast:medium>, lowercased (NULL: none declared or never read); medium_at is
-- when the feed was last read for it, so a row cached before the column existed
-- is read once more.
CREATE TABLE IF NOT EXISTS playlist_songs (
    feed_guid       TEXT NOT NULL,
    item_guid       TEXT NOT NULL,
    title           TEXT,
    image           TEXT,
    album_title     TEXT,
    author          TEXT,
    enclosure_url   TEXT,
    duration        INTEGER,
    resolved        INTEGER,
    checked_at      INTEGER,
    medium          TEXT,
    medium_at       INTEGER,
    PRIMARY KEY (feed_guid, item_guid)
);

-- The windowed figures D1 last received (d1_sync --remote-windows), so a tick
-- pushes only what changed. figures = the JSON list db.window_rows produced.
CREATE TABLE IF NOT EXISTS windows_pushed (
    tbl     TEXT NOT NULL,   -- podcast_windows | episode_windows
    range   TEXT NOT NULL,   -- 1w | 1m | 1y
    key     TEXT NOT NULL,   -- podcast_guid | item_guid
    figures TEXT NOT NULL,
    PRIMARY KEY (tbl, range, key)
);

CREATE TABLE IF NOT EXISTS episodes (
    item_guid       TEXT PRIMARY KEY,
    title           TEXT,
    image           TEXT,
    published       INTEGER,       -- air date, unix seconds
    duration        INTEGER,
    episode_number  INTEGER,
    podcast_guid    TEXT,
    feed_id         INTEGER,
    enclosure_url   TEXT,
    enclosure_type  TEXT,
    description     TEXT,          -- full shownotes (plain text, NOT length-capped)
    duration_src    TEXT,          -- where `duration` came from: pi | rss | live | probe
    duration_checked_at INTEGER,   -- when a duration DERIVATION was last attempted (see episodes_needing_duration)
    checked_at      INTEGER,       -- when we last LOOKED (the refresh gate)
    updated_at      INTEGER        -- when the row last CHANGED (the D1 drift gate)
);

CREATE TABLE IF NOT EXISTS profiles (
    pubkey        TEXT PRIMARY KEY,
    name          TEXT,
    display_name  TEXT,
    picture       TEXT,
    nip05         TEXT,
    about         TEXT,          -- bio paragraph
    lud16         TEXT,          -- lightning address (user@host)
    lud06         TEXT,          -- bech32 LNURL; the older form of the same field,
                                 -- stored separately because it renders differently
    website       TEXT,
    banner        TEXT,
    event_at      INTEGER,       -- the kind-0's own created_at; box-side only, never
                                 -- projected. Stops a refresh moving backwards.
    checked_at    INTEGER,       -- when we last LOOKED (the refresh gate)
    updated_at    INTEGER        -- when the row last CHANGED (the D1 drift gate)
);

CREATE TABLE IF NOT EXISTS scan_state (
    relay             TEXT PRIMARY KEY,
    backfill_cursor   INTEGER,     -- oldest `until` still to walk (None once complete)
    backfilled_to     INTEGER,     -- oldest created_at actually reached
    last_incremental  INTEGER,     -- newest created_at seen on the incremental tail
    timeouts          INTEGER NOT NULL DEFAULT 0,  -- consecutive outbox runs ending in a handshake timeout
    last_timeout      INTEGER      -- when the latest of those happened (the parking clock)
);

CREATE TABLE IF NOT EXISTS meta (
    key    TEXT PRIMARY KEY,
    value  TEXT
);

-- Negative cache: guids/pubkeys we tried to enrich and couldn't (Podcast Index
-- has no record, or a URL/opaque guid it rejects; no kind-0 anywhere). Without
-- this, every incremental run re-queries every permanently-unresolvable id and
-- hammers Podcast Index. Retried only after a cooldown, in case data appears.
CREATE TABLE IF NOT EXISTS enrich_failed (
    kind      TEXT,          -- 'show' | 'episode' | 'profile'
    id        TEXT,
    last_try  INTEGER,
    PRIMARY KEY (kind, id)
);

-- The exclusion list, projected from the repo's excludes.json by apply_excludes().
-- Rebuilt wholesale on every run, so an entry deleted from the file disappears
-- here and its content comes back — nothing is ever removed from `boosts`.
-- `reason` is carried across only so the CLI can report it; nothing joins on it.
CREATE TABLE IF NOT EXISTS excluded_ids (
    kind    TEXT NOT NULL,   -- 'show' | 'show_feed' | 'episode' | 'booster' | 'boost'
    id      TEXT NOT NULL,
    reason  TEXT,
    added   TEXT,
    PRIMARY KEY (kind, id)
);

-- Boosts over classify.MAX_BOOST_SATS that are published anyway, by hand, with
-- `onlyboosts_globalscan.py screened --allow <event id> "<reason>"`. Here rather
-- than in excludes.json because that file is the public, hand-edited takedown
-- list and this is the opposite: an exception to a rule the collector applies.
-- Lifts the cap only; an excludes.json entry still hides the row.
CREATE TABLE IF NOT EXISTS screen_allow (
    event_id  TEXT PRIMARY KEY,
    reason    TEXT NOT NULL,
    added     TEXT NOT NULL      -- YYYY-MM-DD
);

-- Value-time-split dual credit (split_credit.py). Two rows per placed boost, one
-- per role; the boosts row itself is never changed. `pct` is the track's share as
-- the host feed wrote it (0-100), NULL when it is unknown, in which case the track
-- row carries every sat and the host row 0. The two `sats` always add up to the
-- boost's. `method` says how the host was told apart from the track: 'rss' (the
-- host's own valueTimeSplit), 'medium' or 'tag' (inferred; pct NULL).
CREATE TABLE IF NOT EXISTS boost_credits (
    event_id      TEXT NOT NULL,
    role          TEXT NOT NULL CHECK (role IN ('track', 'host')),
    podcast_guid  TEXT,
    item_guid     TEXT NOT NULL,
    sats          INTEGER NOT NULL,
    pct           REAL,
    method        TEXT NOT NULL,
    checked_at    INTEGER NOT NULL,
    d1_synced     INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (event_id, role)
);
CREATE INDEX IF NOT EXISTS idx_credits_podcast ON boost_credits(podcast_guid);
CREATE INDEX IF NOT EXISTS idx_credits_item    ON boost_credits(item_guid);
CREATE INDEX IF NOT EXISTS idx_credits_unsynced ON boost_credits(d1_synced);

-- When split_credit last looked at a two-item note, and what it decided. The
-- retry clock for a note nothing placed and for a placement with no percentage.
CREATE TABLE IF NOT EXISTS split_checks (
    event_id    TEXT PRIMARY KEY,
    checked_at  INTEGER NOT NULL,
    outcome     TEXT
);

-- Rows D1 has to be told about out of band. The projection is upsert-only and
-- driven by NEW boosts, so a row that must DISAPPEAR (excluded) or be RECOUNTED
-- (its show/episode lost boosts to an exclusion) has no other way to reach it.
-- Drained by d1_sync --remote-delta; see cmd_remote_delta.
CREATE TABLE IF NOT EXISTS d1_reproject (
    kind  TEXT NOT NULL,     -- 'boost' (delete) | 'podcast' | 'episode' | 'profile' (re-derive or delete) | 'credit' (delete a boost's split credits)
    id    TEXT NOT NULL,
    PRIMARY KEY (kind, id)
);
"""

# Re-attempt a failed enrichment at most this often.
ENRICH_RETRY_COOLDOWN = 7 * 24 * 60 * 60

# How long a stored kind-0 is trusted before it is re-read, and how many pubkeys
# one pass may spend on it. See pubkeys_needing_profile for why both exist.
PROFILE_MAX_AGE = 30 * 24 * 60 * 60
PROFILE_BATCH = 100

# ⚠️ A BOOSTER'S FIRST-EVER PROFILE MISS GETS A SHORT COOLDOWN, NOT
# ENRICH_RETRY_COOLDOWN, AND THE RACE IS WHY. The incremental tick runs every 2
# minutes, so a first boost is typically looked up within a minute of arriving —
# before a brand-new account has published its kind-0 at all. Measured
# 2026-09-11: Boostr_Bot's first boost landed at 01:15:15, the profile pass ran
# at 01:15:59, and the account published its kind-0 at 01:22:49, seven minutes
# later. The flat 7-day cooldown then held that member as a bare npub on every
# surface until 2026-09-15. The fast tick is what created the race; a slower one
# would have missed it.
#
# It costs nothing. A profile fetch is ONE REQ per relay carrying up to
# PROFILE_BATCH authors, so a handful of re-queried new pubkeys ride in a batch
# already being sent — the cap only binds above 100, and new boosters run ~1.4 a
# day. And it is scoped to the window deliberately: of the 99 boosters with no
# profile row on 2026-09-11, NONE was a race (median lag from first boost to the
# failed attempt: 594 days), and 77 have no kind-0 on any of 15 relays tested.
# Those keep the 7-day cooldown, so nothing hammers a relay for a profile that
# does not exist.
PROFILE_NEW_WINDOW = 7 * 24 * 60 * 60
PROFILE_NEW_RETRY = 30 * 60

# How long a stored episode's metadata is trusted before it is re-read.
#
# ⚠️ TWO WINDOWS, BECAUSE FRESHNESS IS WORTH MORE ON A RECENT EPISODE. A monthly
# sweep is the wrong answer for the case that produced this feature: a weekly show
# corrects an episode, and nobody sees the correction for up to 30 days — four more
# episodes published in the meantime. It is the right answer for a three-year-old
# back-catalogue item nobody is editing and nobody is looking at.
#
# So an episode that AIRED inside EPISODE_RECENT_WINDOW is re-read daily and
# everything else monthly. Measured 2026-08-19 over 7,044 episodes, only 967 (14%)
# aired inside 90 days, which is what makes the fast tier cheap:
#
#   everything daily          7,044 Podcast Index requests/day   (24.5 per tick)
#   recent daily, rest monthly  1,169 requests/day               ( 4.1 per tick)  <-
#   monthly (what shipped first)  234 requests/day
#
# The cap is still sized on the Podcast Index budget rather than the row count. One
# episode is one serial `episodes/byguid` call at 0.16s median, so a full batch is
# ~16s of the 5-minute tick. The steady state is ~4 rows a tick; the cap exists for
# the day the corpus comes due together, which it does — see guids_needing_episode.
#
# ⚠️ `episodes/byfeedid` LOOKS LIKE THE CHEAP WAY TO MAKE EVERYTHING DAILY. IT IS
# NOT — MEASURE BYTES, NOT REQUESTS. It returns a whole show in one call and covers
# 100% of our stored episodes, so a full daily sweep is 902 requests against 7,044,
# and on request count alone it beats even the tiered scheme above. But its median
# response is 214KB where `episodes/byguid` is 2.7KB:
#
#   tiered per-episode (this file)  1,169 req x 2.7KB  =   3.1 MB/day
#   bulk per-feed, everything         902 req x 214KB  = 188.5 MB/day
#
# 62x the bandwidth to save 267 requests, and the thing it buys is the BACK
# CATALOGUE going from monthly to daily — episodes measured drifting at ~0.08%/day,
# which nobody is waiting on. It does not close the enrichment gap either: tested
# against the 198 boosted-but-unenriched episodes on the 15 feeds holding most of
# them, it recovered 1. Those items are genuinely absent from Podcast Index.
#
# So bulk is the answer to a question we do not have. Revisit it only if the fast
# tier ever has to cover the whole corpus AND the bandwidth is acceptable; it would
# also need paging past 1,000 items and a fallback for episodes with no feed_id.
EPISODE_RECENT_WINDOW = 90 * 24 * 60 * 60    # "recent" = aired inside this
EPISODE_MAX_AGE_RECENT = 24 * 60 * 60        # re-read a recent episode daily
EPISODE_MAX_AGE = 30 * 24 * 60 * 60          # re-read everything else monthly
EPISODE_BATCH = 100

# Shows ride the same cadence as their episodes (Reed's ask, 2026-09-04: "when we
# check for updated episode art we also look for updated show art"): a show with
# an episode aired inside EPISODE_RECENT_WINDOW is re-read daily, the rest
# monthly. Before this a show row was written once, at first sight, and never
# read again — Chad and Reeds Podcast changed its art on 2026-08-10 and the site
# still showed the July cover on 2026-09-04 while every EPISODE row already had
# the new one. Budget: 196 recent + ~1,400 dormant boosted shows → ~250
# Podcast Index calls a day, one per tick on average. The cap is what stands
# between the NULL-checked_at migration and 1,600 requests in one tick.
SHOW_BATCH = 25

# The show a boost really belongs to: its resolved canonical guid if the as-signed
# podcast_guid was a phantom, else the as-signed value. Used everywhere boosts are
# grouped by show or joined to `shows`. `b` is the `boosts` table alias in the query.
def effective_guid(alias="b"):
    p = f"{alias}." if alias else ""
    return f"COALESCE({p}canonical_guid, {p}podcast_guid)"


def as_signed_guid(alias="b"):
    """The guid as signed, where it differs from the effective one; else NULL.
    D1's `boosts.podcast_guid` is the effective guid, so this is the only way a
    reader there learns a song boost came through a playlist (OB-web, 2026-12-19)."""
    p = f"{alias}." if alias else ""
    return (f"(CASE WHEN {p}canonical_guid IS NOT NULL "
            f"AND {p}canonical_guid IS NOT {p}podcast_guid THEN {p}podcast_guid END)")


def not_playlist(col):
    """A playlist is not a show (Reed, 2026-12-19: a playlist is boosted like an
    album, and its boosts are its own). A boost on a playlist guid with no song
    to credit it to keeps the playlist as its effective guid; it stays in `boosts`
    and counts for its booster and its playlist (playlist_window_rows), but no
    podcasts row, podcast_windows row, show shard or similarity row is ever made
    for it. Matched on `playlists` alone: a list feed nobody lists is still a show."""
    # The IS NOT NULL is load-bearing: one NULL in a NOT IN list makes it NULL for
    # every row, and every show would drop out (TEXT PRIMARY KEY allows NULL).
    return (f"COALESCE({col}, '') NOT IN "
            f"(SELECT playlist_guid FROM playlists WHERE playlist_guid IS NOT NULL)")


# ── what a total counts: the credited rows ────────────────────────────────────
# ⚠️ EVERY AGGREGATE (podcasts / episodes total_sats, boost_count, booster_count,
# episode_count, latest_ts, first_boost_ts) COUNTS THESE ROWS, NOT `boosts`. A
# boost with value-time-split credits (split_credit.py) is one row per credit, at
# the credit's sats, under the credit's guid and item; every other boost is one
# row as it always was. The edge mirrors this SQL for its windowed charts, so a
# change here is a change there (docs/data-pipeline.md).
def credited_rows(podcast=False, item=False):
    """A FROM-clause subquery `(...)`: event_id, booster_pubkey, created_at,
    podcast_guid (effective), item_guid, sats. Exclusions already applied.

    Two arms: boosts with no credits, as they are, and one row per credit. Pass
    podcast=True or item=True to filter BOTH arms on a `?` the caller binds
    TWICE; the filter sits inside each arm so the item lookups stay on their
    indexes (a CASE column outside would scan every boost)."""
    fb = (f" AND {effective_guid('b')} = ?" if podcast else "") + (" AND b.item_guid = ?" if item else "")
    fc = (" AND c.podcast_guid = ?" if podcast else "") + (" AND c.item_guid = ?" if item else "")
    return (f"""(SELECT b.event_id, b.booster_pubkey, b.created_at,
                {effective_guid('b')} AS podcast_guid, b.item_guid, b.sats
         FROM boosts b
         WHERE {not_excluded('b')}{fb}
           AND NOT EXISTS (SELECT 1 FROM boost_credits x WHERE x.event_id = b.event_id)
         UNION ALL
         SELECT b.event_id, b.booster_pubkey, b.created_at,
                c.podcast_guid, c.item_guid, c.sats
         FROM boost_credits c JOIN boosts b ON b.event_id = c.event_id
         WHERE {not_excluded('b')}{fc})""")


# ── the exclusion list ────────────────────────────────────────────────────────
# Everything that reaches a reader is filtered here. Use this rather than writing
# the flags by hand, so the one predicate is greppable. Two gates, two mechanisms:
# `excluded` is the takedown list (recomputed wholesale from excludes.json by
# apply_excludes on every connect — which is exactly why duplicates cannot ride
# it), and `dup_of` marks a republisher's second note for a payment another app
# already published; see dedupe.py.
# ── windowed figures (the D1 precompute) ─────────────────────────────────────
# Per-show and per-episode figures inside each boost-time window, the same
# numbers the edge's windowed branches GROUP over `CREDITED` for (Reed,
# 2026-12-18: precompute the charts; reads had tripled). d1_sync pushes only
# the rows that changed, so a quiet tick writes nothing.
WINDOW_DAYS = {"1w": 7, "1m": 30, "1y": 365}


def window_rows(conn, now=None):
    """{(table, range, key): figures} for podcast_windows and episode_windows.

    podcast_windows figures: (boost_count, total_sats, booster_count,
    episode_count, latest_ts); episode_windows: (b_podcast_guid, boost_count,
    total_sats, booster_count, latest_ts), b_podcast_guid the group's MIN as the
    edge's AGG_SELECT takes it. A boost counts by COUNT(DISTINCT event_id)."""
    now = now or int(time.time())
    src = credited_rows()
    out = {}
    for rng, days in WINDOW_DAYS.items():
        cut = now - days * 86400
        for r in conn.execute(
                f"""SELECT podcast_guid, COUNT(DISTINCT event_id), COALESCE(SUM(sats), 0),
                           COUNT(DISTINCT booster_pubkey), COUNT(DISTINCT item_guid),
                           MAX(created_at)
                    FROM {src} x WHERE created_at >= ? AND podcast_guid IS NOT NULL
                      AND {not_playlist('podcast_guid')}
                    GROUP BY podcast_guid""", (cut,)):
            out[("podcast_windows", rng, r[0])] = tuple(r[1:])
        for r in conn.execute(
                f"""SELECT item_guid, MIN(podcast_guid), COUNT(DISTINCT event_id),
                           COALESCE(SUM(sats), 0), COUNT(DISTINCT booster_pubkey),
                           MAX(created_at)
                    FROM {src} x WHERE created_at >= ? AND item_guid IS NOT NULL
                    GROUP BY item_guid""", (cut,)):
            out[("episode_windows", rng, r[0])] = tuple(r[1:])
    return out


def windows_pushed(conn):
    """What D1 last received: {(table, range, key): figures}."""
    return {(t, r, k): tuple(json.loads(f)) for t, r, k, f in conn.execute(
        "SELECT tbl, range, key, figures FROM windows_pushed")}


def record_windows_pushed(conn, upserts, deletes):
    conn.executemany(
        "INSERT OR REPLACE INTO windows_pushed (tbl, range, key, figures) VALUES (?,?,?,?)",
        [(t, r, k, json.dumps(list(f))) for (t, r, k), f in upserts.items()])
    conn.executemany("DELETE FROM windows_pushed WHERE tbl=? AND range=? AND key=?",
                     list(deletes))


PLAYLIST_WINDOW_DAYS = {**WINDOW_DAYS, "all": None}


def playlist_window_rows(conn, now=None):
    """{("playlist_windows", range, playlist_guid): (boost_count, total_sats,
    booster_count, boosted_songs, latest_ts)} for 1w/1m/1y/all.

    A playlist counts like an album (Reed, 2026-12-19): its songs' boosts and
    its own. Over every playlist the site shows (not gone, not excluded), a
    credited row counts when its item is one of the playlist's songs (the song
    not excluded) OR the boost was signed on the playlist's guid: a direct boost
    to the playlist (no item) or a song boosted through it. One source filtered,
    not a union, so a through-playlist song boost is one boost and its sats once.
    boosted_songs ignores the direct boosts' NULL item. A playlist with no boost
    in a window has no row. The edge reads this table for every range."""
    now = now or int(time.time())
    cuts = {r: (now - d * 86400 if d else None) for r, d in PLAYLIST_WINDOW_DAYS.items()}
    cols = ",\n".join(
        f"""COUNT(DISTINCT CASE WHEN {w} THEN x.event_id END),
            COALESCE(SUM(CASE WHEN {w} THEN x.sats END), 0),
            COUNT(DISTINCT CASE WHEN {w} THEN x.booster_pubkey END),
            COUNT(DISTINCT CASE WHEN {w} THEN x.item_guid END),
            MAX(CASE WHEN {w} THEN x.created_at END)"""
        for w in (f"x.created_at >= {int(c)}" if c is not None else "1" for c in cuts.values()))
    out = {}
    # Two arms joined to the credited rows, then UNION (not UNION ALL): a song
    # boosted through the playlist is the same credited row from both arms and
    # collapses to one, so its sats are summed once. An OR join here took minutes.
    for r in conn.execute(
            f"""WITH p AS (SELECT playlist_guid FROM playlists
                         WHERE gone = 0 AND NOT {show_excluded('playlist_guid', 'feed_url')}),
                 x AS MATERIALIZED (SELECT * FROM {credited_rows()}),
                 hits AS (
                   SELECT s.playlist_guid, x.event_id, x.booster_pubkey, x.created_at,
                          x.podcast_guid, x.item_guid, x.sats
                   FROM (SELECT DISTINCT i.playlist_guid, i.item_guid
                         FROM playlist_items i JOIN p ON p.playlist_guid = i.playlist_guid
                         WHERE i.item_guid IS NOT NULL AND i.item_guid != ''
                           AND NOT ({_playlist_song_excluded('i')})) s
                   JOIN x ON x.item_guid = s.item_guid
                   UNION
                   SELECT b.podcast_guid, x.event_id, x.booster_pubkey, x.created_at,
                          x.podcast_guid, x.item_guid, x.sats
                   FROM boosts b JOIN p ON p.playlist_guid = b.podcast_guid
                   JOIN x ON x.event_id = b.event_id)
                SELECT x.playlist_guid, {cols} FROM hits x
                GROUP BY x.playlist_guid"""):
        for k, rng in enumerate(cuts):
            f = tuple(r[1 + 5 * k: 6 + 5 * k])
            if f[0]:
                out[("playlist_windows", rng, r[0])] = f
    return out


def not_excluded(alias="b"):
    p = f"{alias}." if alias else ""
    return f"({p}excluded = 0 AND {p}dup_of IS NULL)"


def _excluded_expr(alias="b"):
    """1 when this boost is on the list, by any of the ways of naming it, or
    claims more than classify.MAX_BOOST_SATS and has no screen_allow row.

    The cap rides this predicate so that an over-cap boost is withheld by the same
    flag, the same D1 re-projection and the same filters as a listed one, and an
    allow takes effect the way removing a list entry does.

    A guid is matched against EVERY identity slot, not the one its list is named
    after, and that is load-bearing rather than sloppy. Two reasons:

      • The as-signed `podcast_guid` and the resolved `canonical_guid` both have to
        answer, so a takedown naming the guid a client actually signed works after
        we've aliased it onto the real feed, and one naming the real feed works on
        boosts still carrying the phantom.
      • Clients demonstrably sign an ITEM guid in the `podcast:guid` tag — that's
        what guid_aliases exists to repair, and it doesn't always manage it.
        Measured on the live index, 52 of the 107 boosts to one episode name it in
        the show slot with no item_guid at all. Matching `episode` against
        `item_guid` alone would have left every one of them published.

    These ids are opaque and unique, so a listed id turning up in another slot only
    ever means the same content, and erring toward hiding is the right direction
    for a list whose entries are undertakings not to publish.
    """
    p = f"{alias}."
    eg = effective_guid(alias)
    return f"""(EXISTS (SELECT 1 FROM excluded_ids x WHERE
                   (x.kind='boost'   AND x.id = {p}event_id)
                OR (x.kind='booster' AND x.id = {p}booster_pubkey)
                OR (x.kind IN ('show','episode')
                    AND x.id IN ({p}podcast_guid, {eg}, {p}item_guid)))
           OR EXISTS (SELECT 1 FROM shows s
                      JOIN excluded_ids x ON x.kind='show_feed' AND x.id = s.feed_url
                      WHERE s.podcast_guid = {eg})
           OR ({p}sats > {int(MAX_BOOST_SATS)}
               AND NOT EXISTS (SELECT 1 FROM screen_allow a
                               WHERE a.event_id = {p}event_id)))"""


def show_excluded(guid_col, feed_col=None):
    """Predicate for a SHOW row itself — the podroll graph is the one surface that
    renders a show we hold no boosts for, so filtering boosts doesn't reach it.

    Takes `episode` ids against the guid column too, for the phantom-guid reason
    in _excluded_expr: a listed 'episode' can be what a feed is keyed by here.
    """
    return ("EXISTS (SELECT 1 FROM excluded_ids x WHERE "
            f"(x.kind IN ('show','episode') AND x.id = {guid_col})"
            + (f" OR (x.kind='show_feed' AND x.id = {feed_col})" if feed_col else "")
            + ")")


def excluded_booster_ids(conn):
    return {r[0] for r in conn.execute(
        "SELECT id FROM excluded_ids WHERE kind='booster'").fetchall()}


def apply_excludes(conn, ex=None):
    """Project excludes.json onto `excluded_ids` + `boosts.excluded`.

    Runs on every connect. Returns the number of boost rows whose flag MOVED —
    normally 0, non-zero only on the run after the file was edited.

    Both directions are handled, because the list has to be reversible: an entry
    added hides content, an entry removed brings it back. The rows that moved are
    queued in `d1_reproject`, which is the only way a *deletion* can reach D1 (the
    projection is upsert-only and driven by new boosts). The JSON shards need no
    equivalent — they are rewritten whole on every export.
    """
    if ex is None:
        ex = excludes_mod.load()
    _rebuild_excluded_ids(conn, ex)

    expr = _excluded_expr("b")
    eg = effective_guid("b")
    moved = conn.execute(f"""
        SELECT * FROM (
            SELECT b.event_id, b.booster_pubkey, b.item_guid, {eg} AS pod_guid,
                   b.excluded AS was, CASE WHEN {expr} THEN 1 ELSE 0 END AS now
            FROM boosts b)
        WHERE was <> now""").fetchall()
    if not moved:
        return 0

    conn.executemany("UPDATE boosts SET excluded=? WHERE event_id=?",
                     [(r["now"], r["event_id"]) for r in moved])

    # Un-mark every moved row so the next delta re-derives it: an un-excluded boost
    # is re-inserted by the ordinary path, and an excluded one is filtered out of
    # _unsynced_boosts, so the marker would otherwise lie in both directions.
    if _has_table(conn, "d1_boosts_synced"):
        conn.executemany("DELETE FROM d1_boosts_synced WHERE event_id=?",
                         [(r["event_id"],) for r in moved])
    queue, unqueue = [], []
    for r in moved:
        (queue if r["now"] else unqueue).append(("boost", r["event_id"]))
        for kind, val in (("podcast", r["pod_guid"]), ("episode", r["item_guid"]),
                          ("profile", r["booster_pubkey"])):
            if val:
                queue.append((kind, val))
    conn.executemany("INSERT OR IGNORE INTO d1_reproject (kind,id) VALUES (?,?)", queue)
    # An exclude→un-exclude round trip between two pushes must not leave a pending
    # DELETE behind the re-insert.
    conn.executemany("DELETE FROM d1_reproject WHERE kind=? AND id=?", unqueue)
    conn.commit()
    return len(moved)


def _rebuild_excluded_ids(conn, ex):
    """Replace the table with the file's contents, touching nothing when they agree
    (the common case — this runs on every connect)."""
    want = {(e["kind"], e["id"]): (e["reason"], e["added"]) for e in ex.entries}
    have = {(r["kind"], r["id"]): (r["reason"], r["added"])
            for r in conn.execute("SELECT kind,id,reason,added FROM excluded_ids")}
    if want == have:
        return
    conn.execute("DELETE FROM excluded_ids")
    conn.executemany("INSERT INTO excluded_ids (kind,id,reason,added) VALUES (?,?,?,?)",
                     [(k, i, r, a) for (k, i), (r, a) in want.items()])
    conn.commit()


def _migrate(conn):
    """Additive migrations for DBs created before a column existed."""
    cols = {r[1] for r in conn.execute("PRAGMA table_info(boosts)")}
    if "canonical_guid" not in cols:
        conn.execute("ALTER TABLE boosts ADD COLUMN canonical_guid TEXT")
    if "excluded" not in cols:
        conn.execute("ALTER TABLE boosts ADD COLUMN excluded INTEGER NOT NULL DEFAULT 0")
    if "dup_of" not in cols:
        # The kept partner's event_id when this row is a duplicate note for a
        # payment already indexed under another note (dedupe.py). NULL = live.
        conn.execute("ALTER TABLE boosts ADD COLUMN dup_of TEXT")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_boosts_dup ON boosts(dup_of)")
    for col in ("client_id", "client_via", "client_src"):
        if col not in cols:
            conn.execute(f"ALTER TABLE boosts ADD COLUMN {col} TEXT")
    if "paid_at" not in cols:
        # When a relay bot's own receipt says the payment was made (classify.
        # receipt_paid_at): dedupe's tier 0 reads it for a copy the bot posted
        # hours late. NULL for every note whose receipt the bot did not sign.
        conn.execute("ALTER TABLE boosts ADD COLUMN paid_at INTEGER")
    # Rows migrate with these NULL; `reclassify-clients` fills them from raw_json,
    # which is the only input the classifier needs.
    conn.execute("CREATE INDEX IF NOT EXISTS idx_boosts_client_id ON boosts(client_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_boosts_canonical ON boosts(canonical_guid)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_boosts_excluded  ON boosts(excluded)")
    # Episodes gained the same two-timestamp split profiles have. Existing rows
    # migrate with checked_at = updated_at: before the split, updated_at meant
    # "last written", which is the closer of the two meanings to "last looked".
    # ⚠️ Seeding it is not cosmetic — left NULL, every episode in the index would
    # be due on the first tick after deploy. Measured 2026-08-19: 6,615 of 7,043
    # rows share one updated_at day (the initial backfill), so the seed does not
    # spread them either; the per-tick cap in guids_needing_episode is what does.
    ep_cols = {r[1] for r in conn.execute("PRAGMA table_info(episodes)")}
    # Duration provenance + attempt stamp (the #40HPW evenness work, 2026-08-24).
    # Existing rows migrate with duration_src NULL; rows holding a non-zero
    # duration are all Podcast Index's, so they are seeded 'pi' to make the
    # provenance column true from day one rather than only going forward.
    if "duration_src" not in ep_cols:
        conn.execute("ALTER TABLE episodes ADD COLUMN duration_src TEXT")
        conn.execute("UPDATE episodes SET duration_src='pi' "
                     "WHERE duration IS NOT NULL AND duration > 0")
    if "duration_checked_at" not in ep_cols:
        conn.execute("ALTER TABLE episodes ADD COLUMN duration_checked_at INTEGER")
    if "checked_at" not in ep_cols:
        conn.execute("ALTER TABLE episodes ADD COLUMN checked_at INTEGER")
        conn.execute("UPDATE episodes SET checked_at = updated_at "
                     "WHERE checked_at IS NULL")
    show_cols = {r[1] for r in conn.execute("PRAGMA table_info(shows)")}
    if "author" not in show_cols:
        conn.execute("ALTER TABLE shows ADD COLUMN author TEXT")
    if "artwork" not in show_cols:
        conn.execute("ALTER TABLE shows ADD COLUMN artwork TEXT")
    if "language" not in show_cols:
        conn.execute("ALTER TABLE shows ADD COLUMN language TEXT")
    for col, decl in (("discovered_via", "TEXT"), ("podroll_checked_at", "INTEGER"),
                      ("podroll_status", "TEXT")):
        if col not in show_cols:
            conn.execute(f"ALTER TABLE shows ADD COLUMN {col} {decl}")
    for col in ("publisher_guid", "publisher_feed_url"):
        if col not in show_cols:
            conn.execute(f"ALTER TABLE shows ADD COLUMN {col} TEXT")
    if "checked_at" not in show_cols:
        # 2026-09-04: the show refresh gate. NULL = never re-read since, so every
        # existing row comes due at once and SHOW_BATCH meters it out.
        conn.execute("ALTER TABLE shows ADD COLUMN checked_at INTEGER")
    if "description" not in show_cols:
        # 2026-10-17: the channel <description> off PI's byguid answer, for the
        # show page and the front-door search. Existing rows migrate NULL and
        # backfill_description.py fills them (the refresh gate would take a
        # month); the fill bumps updated_at, which is what carries it to D1.
        conn.execute("ALTER TABLE shows ADD COLUMN description TEXT")
    if "newest_item_ts" not in show_cols:
        # 2026-10-29: the newest item's datePublished (PI episodes/byfeedid),
        # for the recommendation rails to skip dormant podcasts; podcasts
        # only, music stays NULL. backfill_newest.py fills existing rows; the
        # refresh gate keeps it moving (daily for a show with a recent episode,
        # monthly for a dormant one, which is the one that does not change).
        conn.execute("ALTER TABLE shows ADD COLUMN newest_item_ts INTEGER")
    # 2026-12-19 (OB-web, Reed's "treat each playlist as an album"): the channel's
    # source-feed link and language, and ChadF's in-list section headers per song.
    # Existing rows stay NULL until the next playlists pass rewrites them.
    pl_cols = {r[1] for r in conn.execute("PRAGMA table_info(playlists)")}
    for col in ("source_feed", "language"):
        if col not in pl_cols:
            conn.execute(f"ALTER TABLE playlists ADD COLUMN {col} TEXT")
    # 2026-12-19 (OB-web, Reed: BMB favorites a playlist publicly only when
    # Podcast Index holds it): whether it does, refreshed on the daily pass.
    for col in ("in_pi", "pi_checked_at"):
        if col not in pl_cols:
            conn.execute(f"ALTER TABLE playlists ADD COLUMN {col} INTEGER")
    # 2026-12-20 (OB-web for OnlyBoosts Radio, Reed's go): when a playlist's
    # content last changed, so the app refetches only then. Stamped on the next pass.
    if "changed_at" not in pl_cols:
        conn.execute("ALTER TABLE playlists ADD COLUMN changed_at INTEGER")
    if "content_hash" not in pl_cols:
        conn.execute("ALTER TABLE playlists ADD COLUMN content_hash TEXT")
    # 2026-12-20 (OB-web for OnlyBoosts Radio, which shows music only): each
    # song feed's declared medium. A row cached before this is read again once.
    ps_cols = {r[1] for r in conn.execute("PRAGMA table_info(playlist_songs)")}
    if "medium" not in ps_cols:
        conn.execute("ALTER TABLE playlist_songs ADD COLUMN medium TEXT")
    if "medium_at" not in ps_cols:
        conn.execute("ALTER TABLE playlist_songs ADD COLUMN medium_at INTEGER")
    pli_cols = {r[1] for r in conn.execute("PRAGMA table_info(playlist_items)")}
    for col in ("section", "section_purpose"):
        if col not in pli_cols:
            conn.execute(f"ALTER TABLE playlist_items ADD COLUMN {col} TEXT")
    if "feed_moved_to" not in show_cols:
        # 2026-11-27: where the show's feed now lives, when the podroll sweep's
        # fetch of `feed_url` was answered by permanent redirects only (301/308).
        # The show refresh hands it to enrich.resolve_show, which takes the
        # Podcast Index entry at that address over byguid's when both name the
        # same podcast:guid (record_feed_move). Never cleared by a clean fetch of
        # the new address: once switched, feed_url IS that address and the fetch
        # has nothing to redirect, yet byguid still names the old entry.
        conn.execute("ALTER TABLE shows ADD COLUMN feed_moved_to TEXT")
    for col, decl in (("track_count", "INTEGER"), ("track_count_src", "TEXT")):
        if col not in show_cols:
            # 2026-12-19 (Reed's songs-first go, via OB-web): how many tracks a
            # music feed carries, so the site can tell a single (1) from an album
            # and take singles off the Albums chart. Podcast Index's episodeCount
            # first (enrich._show_from_feed; it matched the feed's own <item>
            # count 39 of 39 on a sample), the feed's own count of <item>s with an
            # <enclosure> as the fallback where PI has no entry or no count
            # (podroll.count_tracks on the podroll sweep's complete reads,
            # set_rss_track_count). NULL means unknown, and the site reads NULL
            # as "not a single", so nothing here ever guesses 0 or 1. Podcasts
            # stay NULL. backfill_track_count.py fills existing rows.
            conn.execute(f"ALTER TABLE shows ADD COLUMN {col} {decl}")
    if "meta_src" not in show_cols:
        # 2026-12-25 (Reed): 'mi' when the row's facts came from Music Index
        # because Podcast Index does not hold the guid (enrich.resolve_show_mi);
        # NULL for every Podcast Index row. Podcast Index answering later
        # rewrites the row and clears it. Local only, never projected to D1.
        conn.execute("ALTER TABLE shows ADD COLUMN meta_src TEXT")
    if "mi_feed_url" not in show_cols:
        # Music Index's feed URL, held apart from feed_url until the collector
        # has read that RSS and found the guid in it (enrich.verify_mi_feed;
        # Reed, 2026-12-25). Local only: d1_sync never projects it.
        conn.execute("ALTER TABLE shows ADD COLUMN mi_feed_url TEXT")
    # The boost monitor's incidents (monitor.py): one row per reported burst, so
    # a burst is reported once and a later boost extending it is folded in.
    conn.execute("""CREATE TABLE IF NOT EXISTS monitor_incidents (
                      id           INTEGER PRIMARY KEY,
                      rule         TEXT NOT NULL,
                      podcast_guid TEXT,
                      first_ts     INTEGER NOT NULL,
                      last_ts      INTEGER NOT NULL,
                      event_ids    TEXT NOT NULL,
                      issue_url    TEXT,
                      opened_at    INTEGER NOT NULL)""")
    # Show similarity (similar.py): recomputed whole on the daily podroll run,
    # replaced wholesale in D1 on the podroll rule. rank is 1..TOP per show.
    conn.execute("""CREATE TABLE IF NOT EXISTS show_similar (
                      podcast_guid    TEXT NOT NULL,
                      other_guid      TEXT NOT NULL,
                      score           REAL NOT NULL,
                      shared_boosters INTEGER NOT NULL,
                      rank            INTEGER NOT NULL,
                      PRIMARY KEY (podcast_guid, rank))""")
    # Song similarity (similar.py#compute_songs), the same rule one level down:
    # keyed on item_guid alone, as D1's episodes are. Recomputed and replaced
    # with show_similar.
    conn.execute("""CREATE TABLE IF NOT EXISTS song_similar (
                      item_guid          TEXT NOT NULL,
                      other_item_guid    TEXT NOT NULL,
                      podcast_guid       TEXT,
                      other_podcast_guid TEXT,
                      score              REAL NOT NULL,
                      shared_boosters    INTEGER NOT NULL,
                      rank               INTEGER NOT NULL,
                      PRIMARY KEY (item_guid, rank))""")
    # The refresh gate asks "does this show have a recently aired episode" once
    # per boosted show; without this it is a 12k-row scan per show.
    conn.execute("CREATE INDEX IF NOT EXISTS idx_episodes_podcast ON episodes(podcast_guid)")
    # A ledger, not a work queue — see apply_aliases. Rows created before
    # `deleted_at` existed migrate with it NULL, so they are re-sent exactly once
    # and then go quiet.
    conn.execute("""CREATE TABLE IF NOT EXISTS d1_podcasts_orphaned (
                      podcast_guid TEXT PRIMARY KEY, deleted_at INTEGER)""")
    # Profile fields added for the per-booster pages. Every existing row migrates
    # with these NULL and is filled by the refresh gate below — `updated_at` is
    # what makes them due, and bumping it is what carries them to D1 on the
    # metadata-drift pass.
    prof_cols = {r[1] for r in conn.execute("PRAGMA table_info(profiles)")}
    for col in ("about", "lud16", "lud06", "website", "banner"):
        if col not in prof_cols:
            conn.execute(f"ALTER TABLE profiles ADD COLUMN {col} TEXT")
    for col in ("event_at", "checked_at"):
        if col not in prof_cols:
            conn.execute(f"ALTER TABLE profiles ADD COLUMN {col} INTEGER")
    if "checked_at" not in prof_cols:
        # Rows that predate the split were written when updated_at meant "last
        # written", which is the closer of the two meanings to "last looked".
        conn.execute("UPDATE profiles SET checked_at = updated_at "
                     "WHERE checked_at IS NULL")
    orphan_cols = {r[1] for r in conn.execute("PRAGMA table_info(d1_podcasts_orphaned)")}
    if "deleted_at" not in orphan_cols:
        conn.execute("ALTER TABLE d1_podcasts_orphaned ADD COLUMN deleted_at INTEGER")
    ss_cols = {r[1] for r in conn.execute("PRAGMA table_info(scan_state)")}
    if "timeouts" not in ss_cols:
        conn.execute("ALTER TABLE scan_state ADD COLUMN timeouts INTEGER NOT NULL DEFAULT 0")
    if "last_timeout" not in ss_cols:
        conn.execute("ALTER TABLE scan_state ADD COLUMN last_timeout INTEGER")
    conn.commit()


def connect(db_path, check_same_thread=True, apply_exclusions=True):
    Path(db_path).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path, timeout=30, check_same_thread=check_same_thread)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.executescript(SCHEMA)
    _migrate(conn)
    # Deliberately on the CONNECTION, not in the pipeline scripts: every publish
    # path filters on `boosts.excluded`, so a command that opened the DB without
    # refreshing it would publish against a stale list. There is no path to the
    # data that skips this one. Idempotent and near-free when nothing changed.
    if apply_exclusions:
        apply_excludes(conn)
    return conn


# ── boosts ────────────────────────────────────────────────────────────────────
def upsert_boosts(conn, boosts):
    """Insert classified boost dicts, ignoring ones already stored (immutable).
    Returns the count of NEW rows. A row `_boost_fit` refuses is dropped and
    counted in a warning; the rest are stored cleaned."""
    now = int(time.time())
    fit = [_boost_fit(b, now) for b in boosts]
    refused = [b.get("event_id") for b, f in zip(boosts, fit) if f is None]
    if refused:
        print(f"  [warn] ingest: refused {len(refused)} boost(s) with an invalid date or "
              f"guid: {', '.join(str(e)[:12] for e in refused[:5])}")
    boosts = [f for f in fit if f is not None]
    before = conn.total_changes
    conn.executemany(
        """INSERT OR IGNORE INTO boosts
           (event_id, booster_pubkey, booster_npub, created_at, sats,
            amount_source, podcast_guid, item_guid, item_url, show_url,
            message, client, client_id, client_via, client_src, r_urls, raw_json,
            paid_at)
           VALUES (:event_id, :booster_pubkey, :booster_npub, :created_at, :sats,
            :amount_source, :podcast_guid, :item_guid, :item_url, :show_url,
            :message, :client, :client_id, :client_via, :client_src, :r_urls, :raw_json,
            :paid_at)""",
        [{
            "event_id":       b["event_id"],
            "booster_pubkey": b["booster_pubkey"],
            "booster_npub":   b.get("booster_npub"),
            "created_at":     b["created_at"],
            "sats":           b.get("sats"),
            "amount_source":  b.get("amount_source"),
            "podcast_guid":   b.get("podcast_guid"),
            "item_guid":      b.get("item_guid"),
            "item_url":       b.get("item_url"),
            "show_url":       b.get("show_url"),
            "message":        b.get("message"),
            "client":         b.get("client"),
            # Derived, defaulted so a caller that predates the classifier writes
            # NULL rather than failing the bind — `reclassify-clients` fills them.
            "client_id":      b.get("client_id"),
            "client_via":     b.get("client_via"),
            "client_src":     b.get("client_src"),
            "r_urls":         json.dumps(b.get("r_urls") or []),
            "raw_json":       json.dumps(b["raw"]) if b.get("raw") is not None else None,
            "paid_at":        b.get("paid_at"),
        } for b in boosts],
    )
    conn.commit()
    return conn.total_changes - before


# ── enrichment caches ─────────────────────────────────────────────────────────
# What upsert_show writes, minus the two timestamps and the insert-only
# provenance. `updated_at` moves only when one of these differs — see the
# episode twin below for why a look that found nothing new must not stamp it.
SHOW_CONTENT_COLS = ("title", "image", "artwork", "feed_url", "feed_id", "itunes_id",
                     "medium", "author", "language", "description", "newest_item_ts",
                     "track_count")


def upsert_show(conn, show, discovered_via="boost"):
    """Cache a resolved show. `discovered_via` is recorded on INSERT only — a
    re-resolve must not rewrite how the show first arrived.

    Two timestamps, the same split upsert_episode documents: `checked_at` is
    when we last LOOKED and is the refresh gate; `updated_at` is when the row
    CHANGED and is what the D1 drift pass selects on. Until 2026-09-04 this
    stamped `updated_at` unconditionally, which was harmless while a show was
    written once; under the refresh gate it would re-push every re-read show
    to D1 whether or not Podcast Index said anything new. Returns whether the
    content changed."""
    now = int(time.time())
    show = {"language": None, "description": None, "newest_item_ts": None,
            "track_count": None, "meta_src": None, "mi_feed_url": None, **show}
    show = _clean_fields(show, {"description": FEED_DESCRIPTION_MAX, "podcast_guid": KEY_MAX})
    # `language` and `description` are defaulted ahead of the spread so a builder
    # that predates the column writes NULL instead of failing the bind and taking
    # the whole cycle down; every current builder supplies them explicitly.
    before = conn.execute(
        f"SELECT updated_at, track_count_src, {', '.join(SHOW_CONTENT_COLS)} "
        f"FROM shows WHERE podcast_guid=?",
        (show["podcast_guid"],)).fetchone()
    if show.get("newest_item_ts") is None and before is not None and before["newest_item_ts"]:
        # A missed newest-item lookup (or a builder that never asks, like the
        # music side) is not news: keep the date we had rather than NULL it.
        show = {**show, "newest_item_ts": before["newest_item_ts"]}
    if show.get("track_count") is None and before is not None:
        # Same rule for the track count: PI with no count (or a feed PI does not
        # know, answered by the RSS fallback) keeps what we had.
        show = {**show, "track_count": before["track_count"]}
        src = before["track_count_src"]
    else:
        src = (show.get("track_count_src") or "pi") if show.get("track_count") is not None else None
    changed = before is None or any(before[c] != show.get(c) for c in SHOW_CONTENT_COLS)
    conn.execute(
        """INSERT INTO shows (podcast_guid, title, image, artwork, feed_url, feed_id,
                              itunes_id, medium, author, language, description,
                              newest_item_ts, track_count, track_count_src,
                              discovered_via, meta_src, mi_feed_url, checked_at, updated_at)
           VALUES (:podcast_guid, :title, :image, :artwork, :feed_url, :feed_id,
                   :itunes_id, :medium, :author, :language, :description,
                   :newest_item_ts, :track_count, :track_count_src,
                   :discovered_via, :meta_src, :mi_feed_url, :now, :updated_at)
           ON CONFLICT(podcast_guid) DO UPDATE SET
             title=excluded.title, image=excluded.image, artwork=excluded.artwork,
             feed_url=excluded.feed_url,
             feed_id=excluded.feed_id, itunes_id=excluded.itunes_id,
             medium=excluded.medium, author=excluded.author,
             language=excluded.language, description=excluded.description,
             newest_item_ts=excluded.newest_item_ts,
             track_count=excluded.track_count, track_count_src=excluded.track_count_src,
             meta_src=excluded.meta_src, mi_feed_url=excluded.mi_feed_url,
             checked_at=excluded.checked_at,
             updated_at=excluded.updated_at""",
        {**show, "track_count_src": src, "discovered_via": discovered_via, "now": now,
         "updated_at": now if changed else before["updated_at"]})
    conn.commit()
    return changed


def show_meta_src(conn, podcast_guid):
    """'mi' when Music Index built this shows row, else None."""
    r = conn.execute("SELECT meta_src FROM shows WHERE podcast_guid=?", (podcast_guid,)).fetchone()
    return r[0] if r else None


def mark_show_checked(conn, podcast_guid):
    """A refresh where Podcast Index answered nothing still counts as a look, or
    the same show fills the cap on every tick forever. The row is untouched."""
    conn.execute("UPDATE shows SET checked_at=? WHERE podcast_guid=?",
                 (int(time.time()), podcast_guid))
    conn.commit()


def _show_stale_expr():
    """Stale when not looked at for a day (a show with a recently aired episode)
    or a month (everyone else). Binds, in order: recent-window cutoff, recent
    max-age cutoff, old max-age cutoff — _episode_stale_binds supplies them,
    so the two gates can never disagree about what "recent" means."""
    return ("COALESCE(s.checked_at, 0) < (CASE WHEN EXISTS ("
            "SELECT 1 FROM episodes e WHERE e.podcast_guid = s.podcast_guid "
            "AND COALESCE(e.published, 0) >= ?) THEN ? ELSE ? END)")


def _boosted_shows_expr():
    """Shows with at least one published boost — the only ones worth a request.
    `IN (subquery)`, not a correlated EXISTS: see apply_aliases."""
    return (f"s.podcast_guid IN (SELECT DISTINCT {effective_guid('b')} FROM boosts b "
            f"WHERE {not_excluded('b')})")


def shows_needing_refresh(conn, limit=SHOW_BATCH):
    """Boosted shows whose row is due a re-read from Podcast Index, on the episode
    cadence. Under the cap a show with a recent episode outranks a dormant one,
    the longest-unchecked first, and among equals the show whose newest episode
    aired most recently — that is the show somebody is looking at, and the one
    whose publisher most plausibly just changed the art."""
    now = int(time.time())
    rows = conn.execute(
        f"""SELECT s.podcast_guid,
                   EXISTS (SELECT 1 FROM episodes e WHERE e.podcast_guid = s.podcast_guid
                           AND COALESCE(e.published, 0) >= ?) AS recent,
                   COALESCE(s.checked_at, 0) AS seen,
                   (SELECT MAX(e.published) FROM episodes e
                    WHERE e.podcast_guid = s.podcast_guid) AS latest_aired
           FROM shows s
           WHERE {_boosted_shows_expr()} AND {_show_stale_expr()}
           ORDER BY recent DESC, seen ASC, latest_aired DESC
           LIMIT ?""",
        (now - EPISODE_RECENT_WINDOW, *_episode_stale_binds(now), limit)).fetchall()
    return [r[0] for r in rows]


def show_refresh_backlog(conn):
    """(recent-due, dormant-due) counts, so a capped pass can say what it left."""
    now = int(time.time())
    r = conn.execute(
        f"""SELECT COALESCE(SUM(recent), 0), COALESCE(SUM(NOT recent), 0) FROM (
              SELECT EXISTS (SELECT 1 FROM episodes e WHERE e.podcast_guid = s.podcast_guid
                             AND COALESCE(e.published, 0) >= ?) AS recent
              FROM shows s WHERE {_boosted_shows_expr()} AND {_show_stale_expr()})""",
        (now - EPISODE_RECENT_WINDOW, *_episode_stale_binds(now))).fetchone()
    return r[0], r[1]


# The columns that make up the row's CONTENT — everything upsert_episode writes
# except the two timestamps. What "the row changed" is measured over.
EPISODE_CONTENT_COLS = ("title", "image", "published", "duration", "episode_number",
                        "podcast_guid", "feed_id", "enclosure_url", "enclosure_type",
                        "description")


def upsert_episode(conn, ep):
    """Store the metadata we just read for one episode.

    ⚠️ TWO TIMESTAMPS, AND THEY ARE NOT THE SAME QUESTION — the same split
    upsert_profile documents. `checked_at` is when we last LOOKED and is the
    refresh gate guids_needing_episode reads; `updated_at` is when the row last
    CHANGED and is what the D1 metadata-drift pass selects on.

    This function used to stamp `updated_at` unconditionally, which was harmless
    while an episode was fetched exactly once. Under the refresh gate it is not:
    every sweep would bump `updated_at` on all 7,043 rows whether or not Podcast
    Index said anything new, and the drift pass would re-push the entire episodes
    table to D1 on every sweep — thousands of statements to carry no change.

    So `updated_at` moves only on a real difference in EPISODE_CONTENT_COLS, and
    `checked_at` is written unconditionally in its own statement, because a look
    that found nothing new is still a look. Without that a row nobody edits is
    due again on the very next tick.
    """
    now = int(time.time())
    ep = _clean_fields(ep, {"description": FEED_DESCRIPTION_MAX,
                            "item_guid": KEY_MAX, "podcast_guid": KEY_MAX})
    # ⚠️ AN EPISODE IS FILED UNDER OUR GUID FOR ITS SHOW, NOT PODCAST INDEX'S.
    # A show pinned to a moved feed (resolve_guids `feeds`, Radio Detox
    # 2026-11-27) is read through a PI entry that carries ANOTHER guid, and
    # episodes/byguid reports that guid; stored as-is, 25 episodes left their
    # show and their pages named an untitled one. The alias is our decision
    # that the two are one show, so it applies here too.
    if ep.get("podcast_guid") and _has_table(conn, "guid_aliases"):
        a = conn.execute("SELECT canonical_guid FROM guid_aliases WHERE raw_guid=?",
                         (ep["podcast_guid"],)).fetchone()
        if a and a[0]:
            ep["podcast_guid"] = a[0]
    before = conn.execute(
        f"SELECT updated_at, duration_src, {', '.join(EPISODE_CONTENT_COLS)} "
        f"FROM episodes WHERE item_guid=?",
        (ep["item_guid"],)).fetchone()
    # ⚠️ A ZERO NEVER ERASES A REAL DURATION. Podcast Index reports duration: 0
    # faithfully for feeds that publish no <itunes:duration> at all (Homegrown
    # Hits: 0 of 149 items), so a duration derived anywhere else — the RSS
    # fallback, a liveItem's ended window, the enclosure probe — would be wiped
    # by the very next refresh if this upsert stayed unconditional. A non-zero
    # incoming duration still always wins: that is a fresh read of the
    # publisher's own claim, which outranks anything we derived.
    ep = dict(ep)
    ep.setdefault("duration_src", "pi" if ep.get("duration") else None)
    if not ep.get("duration") and before and (before["duration"] or 0) > 0:
        ep["duration"] = before["duration"]
        ep["duration_src"] = before["duration_src"]
    changed = before is None or any(before[c] != ep.get(c) for c in EPISODE_CONTENT_COLS)
    conn.execute(
        """INSERT INTO episodes (item_guid, title, image, published, duration,
                                 episode_number, podcast_guid, feed_id,
                                 enclosure_url, enclosure_type, description,
                                 duration_src, checked_at, updated_at)
           VALUES (:item_guid, :title, :image, :published, :duration,
                   :episode_number, :podcast_guid, :feed_id,
                   :enclosure_url, :enclosure_type, :description,
                   :duration_src, :now, :updated_at)
           ON CONFLICT(item_guid) DO UPDATE SET
             title=excluded.title, image=excluded.image, published=excluded.published,
             duration=excluded.duration, episode_number=excluded.episode_number,
             podcast_guid=excluded.podcast_guid, feed_id=excluded.feed_id,
             enclosure_url=excluded.enclosure_url, enclosure_type=excluded.enclosure_type,
             description=excluded.description, duration_src=excluded.duration_src,
             updated_at=excluded.updated_at""",
        {**ep, "now": now,
         "updated_at": now if changed else (before["updated_at"] if before else now)})
    # Unconditional: we looked, whether or not the look changed anything.
    conn.execute("UPDATE episodes SET checked_at=? WHERE item_guid=?", (now, ep["item_guid"]))
    conn.commit()
    return changed


def mark_episode_checked(conn, item_guid):
    """Record a look that produced nothing, without touching the stored row.

    ⚠️ THE MISS PATH NEEDS THIS OR THE GATE HOT-LOOPS. A refresh where Podcast
    Index no longer answers must still count as a look; otherwise that episode is
    due on every tick forever and the cap fills with the same rows.
    """
    conn.execute("UPDATE episodes SET checked_at=? WHERE item_guid=?",
                 (int(time.time()), item_guid))
    conn.commit()


# ── derived durations (the #40HPW evenness work) ─────────────────────────────
# `/api/v1/members/hours` sums episodes.duration, which turns it from a display
# field into a score — and whole feeds publish no <itunes:duration> at all, so
# their listeners could never score. The `durations` command derives one where
# the publisher declares none: the feed's own <itunes:duration> first, then an
# ended <podcast:liveItem>'s scheduled window, then a bounded probe of the
# enclosure's MPEG headers (duration_probe.py). These write through
# set_episode_duration, never upsert_episode, so a derivation can only ever
# FILL a hole — a publisher-declared duration always outranks it.

#: Retry cooldown for a duration derivation that produced nothing. A feed that
#: publishes no duration and an enclosure we cannot read are stable facts;
#: weekly is often enough to catch a host coming back up.
DURATION_RETRY = 7 * 24 * 60 * 60


def set_episode_duration(conn, item_guid, seconds, src):
    """Write a DERIVED duration onto an episode that has none.

    Refuses to touch a row already holding a non-zero duration: the publisher's
    own claim (pi/rss) outranks every derivation, and one derivation does not
    overwrite another. Bumps `updated_at` so the D1 metadata-drift pass carries
    it, and stamps `duration_checked_at` so the row leaves the due queue.
    """
    if not seconds or seconds <= 0:
        return False
    now = int(time.time())
    cur = conn.execute(
        """UPDATE episodes
           SET duration=?, duration_src=?, duration_checked_at=?, updated_at=?
           WHERE item_guid=? AND (duration IS NULL OR duration <= 0)""",
        (int(seconds), src, now, now, item_guid))
    conn.commit()
    return cur.rowcount > 0


def mark_duration_checked(conn, item_guid):
    """Record a duration derivation that produced nothing, so the row is not
    retried until DURATION_RETRY lapses. The row itself is untouched."""
    conn.execute("UPDATE episodes SET duration_checked_at=? WHERE item_guid=?",
                 (int(time.time()), item_guid))
    conn.commit()


def episodes_needing_duration(conn, limit=0, retry_age=DURATION_RETRY):
    """Boosted episodes with no usable duration, due a derivation attempt.

    Only episodes carrying at least one live boost — the board is the reason
    this exists, and a boost is what puts an episode on it. Rows whose last
    attempt is inside `retry_age` are skipped; limit=0 means no cap.
    """
    cutoff = int(time.time()) - retry_age
    sql = f"""SELECT e.item_guid, e.title, e.enclosure_url, e.enclosure_type,
                     e.podcast_guid, s.feed_url
              FROM episodes e
              LEFT JOIN shows s ON s.podcast_guid = e.podcast_guid
              WHERE (e.duration IS NULL OR e.duration <= 0)
                AND (e.duration_checked_at IS NULL OR e.duration_checked_at < ?)
                AND EXISTS (SELECT 1 FROM boosts b
                            WHERE b.item_guid = e.item_guid AND {not_excluded('b')})
              ORDER BY (SELECT COUNT(*) FROM boosts b2
                        WHERE b2.item_guid = e.item_guid) DESC"""
    params = [cutoff]
    if limit:
        sql += " LIMIT ?"
        params.append(limit)
    return conn.execute(sql, params).fetchall()


def upsert_profile(conn, pubkey, prof):
    """Store the newest kind-0 we could read for this pubkey.

    Every field is overwritten, including with NULL: the newest kind-0 is the
    truth, so a booster who deleted their picture loses it here too. What must
    NOT reach this function is a profile we merely failed to READ — two guards,
    at two different layers:

    - an all-empty parse is dropped by enrich.resolve_profiles and never arrives;
    - an OLDER kind-0 than the one behind the stored row is refused here, by the
      `event_at` check in the WHERE clause below. `resolve_profiles` takes the
      newest across whichever relays answered, so a relay outage can make
      "newest reachable" older than what we already have. Without this, every
      30-day refresh is a chance to ratchet a profile backwards; with it, a
      degraded read is a no-op.

    `event_at` is box-side only and deliberately NOT projected to D1 — it is how
    we decide what to store, not something a consumer reads. A row written
    before the column existed has it NULL and is treated as "unknown", i.e.
    overwritable, which is what lets the first refresh establish a baseline.

    ⚠️ TWO TIMESTAMPS, AND THEY ARE NOT THE SAME QUESTION. `checked_at` is when
    we last LOOKED and is the refresh gate; `updated_at` is when the row last
    CHANGED and is what the D1 metadata-drift pass selects on. They are written
    by two separate statements because a refused write must still count as a
    look — otherwise a row whose newest reachable kind-0 is permanently older
    than what we stored would be due on every 5-minute tick forever, and the
    guard above would have bought a hot loop."""
    now = int(time.time())
    prof = _clean_fields(prof, {**{k: PROFILE_FIELD_MAX for k in prof},
                                "picture": PROFILE_IMAGE_MAX, "banner": PROFILE_IMAGE_MAX})
    conn.execute(
        """INSERT INTO profiles (pubkey, name, display_name, picture, nip05,
                                 about, lud16, lud06, website, banner,
                                 event_at, checked_at, updated_at)
           VALUES (:pubkey, :name, :display_name, :picture, :nip05,
                   :about, :lud16, :lud06, :website, :banner,
                   :event_at, :now, :now)
           ON CONFLICT(pubkey) DO UPDATE SET
             name=excluded.name, display_name=excluded.display_name,
             picture=excluded.picture, nip05=excluded.nip05,
             about=excluded.about, lud16=excluded.lud16, lud06=excluded.lud06,
             website=excluded.website, banner=excluded.banner,
             event_at=excluded.event_at,
             updated_at=excluded.updated_at
           WHERE profiles.event_at IS NULL OR excluded.event_at IS NULL
              OR excluded.event_at >= profiles.event_at""",
        {"pubkey": pubkey, "event_at": prof.get("event_at"), "now": now,
         "name": prof.get("name"),
         "display_name": prof.get("display_name") or prof.get("displayName"),
         "picture": prof.get("picture"), "nip05": prof.get("nip05"),
         "about": prof.get("about"), "lud16": prof.get("lud16"),
         "lud06": prof.get("lud06"), "website": prof.get("website"),
         "banner": prof.get("banner")})
    # Unconditional: we looked, whether or not the look changed anything.
    conn.execute("UPDATE profiles SET checked_at=? WHERE pubkey=?", (now, pubkey))
    conn.commit()


# ── work queues for the enrichment pass ───────────────────────────────────────
# Each excludes ids that failed enrichment within the cooldown (see enrich_failed).
# The profile queue is the one exception: a booster inside PROFILE_NEW_WINDOW gets
# the much shorter PROFILE_NEW_RETRY instead — see `_profile_cooldown_clause`.
def _cutoff():
    return int(time.time()) - ENRICH_RETRY_COOLDOWN


# Each also skips excluded boosts: enrichment exists to make a row publishable, so
# fetching Podcast Index and kind-0s for content we've undertaken not to show is
# outbound traffic about exactly the show that asked us to stop.
def guids_needing_show(conn):
    """Shows to ask Podcast Index about. A split credit names feeds no boosts row
    does (the song of a host-primary boost, the host of a song-primary one), and
    a credit on a feed with no shows row renders untitled, so those count too."""
    eg = effective_guid("b")
    rows = conn.execute(
        f"""SELECT g FROM (
               SELECT {eg} AS g FROM boosts b WHERE {not_excluded('b')}
               UNION
               SELECT c.podcast_guid FROM boost_credits c
               JOIN boosts b ON b.event_id = c.event_id WHERE {not_excluded('b')})
           LEFT JOIN shows s ON s.podcast_guid = g
           LEFT JOIN enrich_failed f ON f.kind='show' AND f.id = g
           WHERE g IS NOT NULL AND s.podcast_guid IS NULL
             AND (f.id IS NULL OR f.last_try < ?)""", (_cutoff(),)).fetchall()
    return [r[0] for r in rows]


def _episode_stale_expr():
    """The staleness test, as SQL. Recent episodes go stale after a day, the rest
    after a month — see EPISODE_MAX_AGE. Shared by the gate and the backlog count
    so the two can never disagree about what "due" means.

    Binds, in order: recent-window cutoff, recent max-age cutoff, old max-age
    cutoff. `published` NULL counts as old: an episode with no air date is not
    evidence of a recent one.
    """
    return ("COALESCE(e.checked_at, 0) < "
            "(CASE WHEN COALESCE(e.published, 0) >= ? THEN ? ELSE ? END)")


def _episode_stale_binds(now=None):
    now = now or int(time.time())
    return [now - EPISODE_RECENT_WINDOW, now - EPISODE_MAX_AGE_RECENT,
            now - EPISODE_MAX_AGE]


def guids_needing_episode(conn, limit=EPISODE_BATCH, only_guids=None, only_show=None):
    """Episodes to ask Podcast Index about: the ones we have never resolved, then
    the ones whose stored metadata has gone stale. Returns (item_guid, known)
    pairs — `known` is 0 for a first fetch and 1 for a refresh, and the caller
    must treat the two differently. See cmd_enrich.

    ⚠️ THIS USED TO BE `WHERE e.item_guid IS NULL` — enrich once, on the first
    tick after an episode's first boost, and never look again. Whatever Podcast
    Index happened to report in that moment was frozen permanently. That is the
    same defect `pubkeys_needing_profile` documents having fixed for kind-0s, and
    it shipped here as a reader-visible bug: two episodes of Chad and Reeds
    Podcast both rendered "Ep. 1" because PI answered `episode: 1` for the second
    one at first sight, and by 2026-08-19 PI itself said 2 while our row did not.

    `checked_at` is the gate, NOT `updated_at` — see upsert_episode. Gating on
    `updated_at` would re-read every episode nobody has edited on every tick.

    Two properties carried over from the profile gate, for the same reasons:

    - **New guids sort first.** A refresh makes an existing page better; a first
      fetch is what makes /episode/<guid> render at all. Under the cap, refreshes
      are what gets starved.
    - **The cap is per-tick and sized on the Podcast Index budget** — see
      EPISODE_MAX_AGE. Measured 2026-08-19, 6,615 of 7,043 rows share one
      `updated_at` day, so the corpus does come due together and the cap is the
      only thing standing between that and one tick making 7,043 requests.

    And one that is not carried over, because episodes have an axis profiles do
    not: **an episode that aired recently is re-read daily, the rest monthly**,
    and a recent one also outranks an old one under the cap. A month is far too
    long for the case this whole feature exists for — a weekly show correcting an
    episode and waiting four more episodes to see it — and about right for a
    back-catalogue item nobody is editing. See EPISODE_MAX_AGE for the arithmetic
    that makes the fast tier affordable.

    `only_guids` / `only_show` are for the `re-enrich-episodes` subcommand, which
    exists so a corrected feed can be picked up now rather than on the natural
    cadence. Both bypass the age gate — an operator asking for a specific episode
    has already decided it is stale — but never the exclusion list.
    """
    where, params = [], []
    if only_guids:
        where.append(f"b.item_guid IN ({','.join('?' * len(only_guids))})")
        params += list(only_guids)
    if only_show:
        where.append(f"{effective_guid('b')} = ?")
        params.append(only_show)
    now = int(time.time())
    if only_guids or only_show:
        gate = "1"                      # explicit target: age gate off, cooldown off
    else:
        gate = (f"(e.item_guid IS NULL OR {_episode_stale_expr()}) "
                "AND (f.id IS NULL OR f.last_try < ?)")
        params += _episode_stale_binds(now) + [_cutoff()]
    # Under the cap, a recent episode outranks an old one: it is the one somebody
    # is looking at, and the one a publisher has just corrected. New guids still
    # outrank both — a refresh improves a page, a first fetch is what makes it exist.
    rows = conn.execute(
        f"""SELECT b.item_guid, MIN(e.item_guid IS NOT NULL) AS known,
                   MAX(COALESCE(e.published, 0) >= ?) AS recent,
                   MIN(COALESCE(e.checked_at, 0)) AS seen
           FROM boosts b
           LEFT JOIN episodes e ON e.item_guid = b.item_guid
           LEFT JOIN enrich_failed f ON f.kind='episode' AND f.id = b.item_guid
           WHERE b.item_guid IS NOT NULL AND {not_excluded('b')}
             AND {' AND '.join(where) if where else '1'}
             AND {gate}
           GROUP BY b.item_guid
           ORDER BY known ASC, recent DESC, seen ASC
           LIMIT ?""", (now - EPISODE_RECENT_WINDOW, *params, limit)).fetchall()
    return [(r[0], r[1]) for r in rows]


def episode_refresh_backlog(conn):
    """(never-fetched, stale) counts, so a capped pass can say what it left."""
    return conn.execute(
        f"""SELECT COUNT(*) FILTER (WHERE known = 0),
                   COUNT(*) FILTER (WHERE known = 1)
           FROM (SELECT b.item_guid, MIN(e.item_guid IS NOT NULL) AS known
                 FROM boosts b
                 LEFT JOIN episodes e ON e.item_guid = b.item_guid
                 LEFT JOIN enrich_failed f ON f.kind='episode' AND f.id = b.item_guid
                 WHERE b.item_guid IS NOT NULL AND {not_excluded('b')}
                   AND (e.item_guid IS NULL OR {_episode_stale_expr()})
                   AND (f.id IS NULL OR f.last_try < ?)
                 GROUP BY b.item_guid)""",
        (*_episode_stale_binds(), _cutoff())).fetchone()


def _profile_cooldown_clause():
    """The retry gate for a kind-0 fetch, as a HAVING fragment plus its binds.

    Two cooldowns, selected by how old the booster's FIRST boost is — see
    PROFILE_NEW_RETRY. It has to be HAVING rather than WHERE: the window is a
    property of the booster (MIN over their boosts), not of the boost row the
    join is standing on.

    COALESCE(f.last_try, 0) is what lets a never-failed pubkey through — 0 is
    below every cutoff — so this replaces the old `f.id IS NULL OR ...` pair
    rather than sitting beside it.
    """
    now = int(time.time())
    return ("""MIN(COALESCE(f.last_try, 0)) <
                 CASE WHEN MIN(b.created_at) >= ? THEN ? ELSE ? END""",
            [now - PROFILE_NEW_WINDOW, now - PROFILE_NEW_RETRY,
             now - ENRICH_RETRY_COOLDOWN])


def pubkeys_needing_profile(conn, limit=PROFILE_BATCH, max_age=PROFILE_MAX_AGE):
    """Pubkeys to fetch a kind-0 for: the ones we have never resolved, then the
    ones whose stored profile has gone stale.

    ⚠️ THIS USED TO BE `WHERE p.pubkey IS NULL` — fetch once, on the first tick
    after a booster's first boost, and never look again. That was a tolerable
    fit for a name and an avatar and a bad one for `about` and `lud16`: someone
    who adds a lightning address after their first boost would never get one on
    their page. `checked_at` is the gate now — NOT `updated_at`, which moves
    only when the row's content actually changed and is what the D1 drift pass
    selects on. Gating on `updated_at` would mean a profile nobody edits gets
    re-read every tick forever; see upsert_profile.

    Two properties that are not decoration:

    - **New pubkeys sort first.** A refresh makes an existing page better; a new
      fetch is what makes a page render at all. Under the cap, refreshes are
      what gets starved.
    - **A first-week booster's miss is retried in 30 minutes, not 7 days.** The
      2-minute tick looks for a kind-0 before a brand-new account has published
      one; see PROFILE_NEW_RETRY and `_profile_cooldown_clause`.
    - **The cap is per-tick, and it is sized on the RELAY budget, not the row
      count.** `resolve_profiles` queries PROFILE_RELAYS serially at up to 30s
      of wall each per batch of 100, and the incremental timer fires every 300s
      behind a lock that skips a busy tick. One batch is what fits. Without a
      cap the whole corpus comes due on the same day — they were all last
      written by the same backfill — and one tick tries to walk 1,948 pubkeys.
      At this cap the corpus turns over in ~20 ticks whenever it does come due.
    """
    cooldown, cd_binds = _profile_cooldown_clause()
    rows = conn.execute(
        f"""SELECT b.booster_pubkey, MIN(p.pubkey IS NOT NULL) AS known,
                   MIN(COALESCE(p.checked_at, 0)) AS seen
           FROM boosts b
           LEFT JOIN profiles p ON p.pubkey = b.booster_pubkey
           LEFT JOIN enrich_failed f ON f.kind='profile' AND f.id = b.booster_pubkey
           WHERE {not_excluded('b')}
             AND (p.pubkey IS NULL OR COALESCE(p.checked_at, 0) < ?)
           GROUP BY b.booster_pubkey
           HAVING {cooldown}
           ORDER BY known ASC, seen ASC
           LIMIT ?""",
        [int(time.time()) - max_age, *cd_binds, limit]).fetchall()
    return [r[0] for r in rows]


def profile_refresh_backlog(conn, max_age=PROFILE_MAX_AGE):
    """(never-fetched, stale) counts, so a capped pass can say what it left."""
    cooldown, cd_binds = _profile_cooldown_clause()
    return conn.execute(
        f"""SELECT COUNT(*) FILTER (WHERE known = 0),
                   COUNT(*) FILTER (WHERE known = 1)
           FROM (SELECT b.booster_pubkey, MIN(p.pubkey IS NOT NULL) AS known
                 FROM boosts b
                 LEFT JOIN profiles p ON p.pubkey = b.booster_pubkey
                 LEFT JOIN enrich_failed f ON f.kind='profile' AND f.id = b.booster_pubkey
                 WHERE {not_excluded('b')}
                   AND (p.pubkey IS NULL OR COALESCE(p.checked_at, 0) < ?)
                 GROUP BY b.booster_pubkey
                 HAVING {cooldown})""",
        [int(time.time()) - max_age, *cd_binds]).fetchone()


def mark_enrich_failed(conn, kind, ids):
    """Record that these ids failed enrichment now, so they aren't retried until
    the cooldown lapses. `ids` may be a single id or an iterable."""
    if isinstance(ids, str):
        ids = [ids]
    now = int(time.time())
    conn.executemany(
        """INSERT INTO enrich_failed (kind, id, last_try) VALUES (?, ?, ?)
           ON CONFLICT(kind, id) DO UPDATE SET last_try=excluded.last_try""",
        [(kind, i, now) for i in ids])
    conn.commit()


# ── podroll ───────────────────────────────────────────────────────────────────
#: A read we never completed (rate-limited, timed out, server error, cut short)
#: is not evidence about the feed, so it earns a shorter cooldown than a clean
#: answer. `http-404` is deliberately NOT in here: a feed that is gone is a real
#: answer, and retrying it daily forever is what an unloved crawler does.
PODROLL_TRANSIENT = ("http-429", "http-5", "err-", "truncated")


def shows_needing_podroll(conn, max_age, retry_age=None, only_boosted=True):
    """Feeds due a podroll fetch: never checked, or last checked too long ago.

    Two ages, because a failed read and a successful one mean different things —
    see PODROLL_TRANSIENT. `retry_age` defaults to a sixth of `max_age`.

    Ordered oldest-first so an interrupted pass resumes where it left off.
    `only_boosted` keeps the sweep to shows the site actually has a page for:
    podroll-discovered shows have feed URLs too, but crawling THEIR podrolls
    walks the graph outward one hop per run, and the second hop is a set of shows
    nothing on the site links to."""
    if retry_age is None:
        retry_age = max_age // 6
    now = int(time.time())
    transient = " OR ".join("s.podroll_status LIKE ?" for _ in PODROLL_TRANSIENT)
    scope = ""
    if only_boosted:
        eg = effective_guid("b")
        scope = (f" AND EXISTS (SELECT 1 FROM boosts b "
                 f"WHERE {eg} = s.podcast_guid AND {not_excluded('b')})")
    return conn.execute(
        f"""SELECT s.podcast_guid, s.feed_url FROM shows s
            WHERE s.feed_url IS NOT NULL
              AND NOT {show_excluded('s.podcast_guid', 's.feed_url')}
              AND (s.podroll_checked_at IS NULL
                   OR s.podroll_checked_at < ?
                   OR (({transient}) AND s.podroll_checked_at < ?)){scope}
            ORDER BY COALESCE(s.podroll_checked_at, 0), s.podcast_guid""",
        (now - max_age, *[p + "%" for p in PODROLL_TRANSIENT], now - retry_age)).fetchall()


def replace_podroll(conn, source_guid, items):
    """Swap in a show's whole podroll. The block is an ordered list the publisher
    rewrites as a unit, so this deletes every row for the source before inserting
    — a dropped recommendation has to actually disappear."""
    now = int(time.time())
    items = [_clean_fields(it, {"target_guid": KEY_MAX}) for it in items]
    conn.execute("DELETE FROM podroll WHERE source_guid=?", (source_guid,))
    conn.executemany(
        """INSERT INTO podroll (source_guid, position, target_guid, target_url,
                                target_title, target_medium, updated_at)
           VALUES (?,?,?,?,?,?,?)""",
        [(source_guid, i, it.get("target_guid"), it.get("target_url"),
          it.get("target_title"), it.get("target_medium"), now)
         for i, it in enumerate(items)])


def record_feed_move(conn, podcast_guid, moved_to):
    """The podroll sweep saw this show's feed permanently redirect to `moved_to`."""
    conn.execute("UPDATE shows SET feed_moved_to=? WHERE podcast_guid=?",
                 (clean_text(moved_to, KEY_MAX, truncate=False), podcast_guid))


def feed_moved_to(conn, podcast_guid):
    row = conn.execute("SELECT feed_moved_to FROM shows WHERE podcast_guid=?",
                       (podcast_guid,)).fetchone()
    return row[0] if row else None


def mark_podroll_checked(conn, source_guid, status):
    conn.execute("UPDATE shows SET podroll_checked_at=?, podroll_status=? "
                 "WHERE podcast_guid=?", (int(time.time()), status, source_guid))


def podroll_targets_needing_show(conn):
    """Podroll target guids with no `shows` row yet — the cards that would render
    with no title or artwork. Excludes ones inside the enrich-failure cooldown."""
    rows = conn.execute(
        f"""SELECT DISTINCT p.target_guid FROM podroll p
           LEFT JOIN shows s ON s.podcast_guid = p.target_guid
           LEFT JOIN enrich_failed f ON f.kind='show' AND f.id = p.target_guid
           WHERE p.target_guid IS NOT NULL AND s.podcast_guid IS NULL
             AND NOT {show_excluded('p.target_guid', 'p.target_url')}
             AND (f.id IS NULL OR f.last_try < ?)""", (_cutoff(),)).fetchall()
    return [r[0] for r in rows]


#: The excluded-edge test, shared by podroll_rows and the podroll figures in
#: stats() so the graph and its counts can't disagree. Both endpoints are tested,
#: by guid and by feed URL; see the WHERE clause in podroll_rows for why it is a
#: NOT EXISTS rather than a NOT ... IN.
_PODROLL_EDGE_OK = """NOT EXISTS (
    SELECT 1 FROM excluded_ids x
     WHERE (x.kind IN ('show','episode') AND x.id IN (p.source_guid, p.target_guid))
        OR (x.kind='show_feed' AND x.id IN (src.feed_url, tgt.feed_url, p.target_url)))"""

_PODROLL_FILTERED = f"""(podroll p
    LEFT JOIN shows src ON src.podcast_guid = p.source_guid
    LEFT JOIN shows tgt ON tgt.podcast_guid = p.target_guid)
    WHERE {_PODROLL_EDGE_OK}"""


def podroll_rows(conn):
    """Every podroll edge with both endpoints' display metadata resolved.

    The one join both consumers read — the JSON exporter and the D1 projection —
    so the two can't drift into disagreeing about what a card says. `*_boosted`
    is whether that end has boosts, which is exactly whether it has a /show page.

    The boosted set is materialized ONCE in a CTE and left-joined. A correlated
    EXISTS per endpoint reads far more naturally and is a trap: the effective guid
    is a COALESCE, which no index can serve, so each one re-scans every boost.
    """
    return conn.execute(f"""
        WITH boosted AS (SELECT DISTINCT podcast_guid AS g FROM {credited_rows()}
                         WHERE podcast_guid IS NOT NULL)
        SELECT p.source_guid, p.position, p.target_guid, p.target_url,
               p.target_title, p.target_medium,
               src.title AS src_title, src.image AS src_img, src.artwork AS src_art2,
               src.medium AS src_medium, src.author AS src_author, src.feed_url AS src_feed,
               tgt.title AS tgt_title, tgt.image AS tgt_img, tgt.artwork AS tgt_art2,
               tgt.medium AS tgt_medium, tgt.author AS tgt_author, tgt.feed_url AS tgt_feed,
               (sb.g IS NOT NULL) AS src_boosted,
               (tb.g IS NOT NULL) AS tgt_boosted
        FROM podroll p
        LEFT JOIN shows   src ON src.podcast_guid = p.source_guid
        LEFT JOIN shows   tgt ON tgt.podcast_guid = p.target_guid
        LEFT JOIN boosted sb  ON sb.g = p.source_guid
        LEFT JOIN boosted tb  ON tb.g = p.target_guid
        -- Excluded at EITHER end drops the edge. This is the one surface that can
        -- render a show we hold no boosts for, so `boosts.excluded` never reaches
        -- it; an excluded feed must not survive as somebody else's podroll tile.
        -- Written as NOT EXISTS with the ids on the inside so a NULL target_guid
        -- (url-only edges) stays harmless — `NULL IN (…)` inside NOT (…) drops the
        -- row, inside EXISTS it just fails to match.
        WHERE {_PODROLL_EDGE_OK}
        ORDER BY p.source_guid, p.position""").fetchall()


# ── publishers (the artist tier above albums; see publishers.py) ─────────────
def set_show_publisher(conn, podcast_guid, pub_guid, pub_url):
    """Record which publisher feed a show's channel declares (extracted by
    podroll.py#parse_publisher on the podroll sweep — same clean-read-only gate
    as replace_podroll, which the caller enforces).

    Bumps updated_at ONLY when the link actually moved: that bump is what
    carries the new value to D1 on the metadata-drift pass, and an
    unconditional one would re-project every show on every daily sweep.
    Clearing (both None) is a real answer — a link removed from the feed comes
    off the show. Returns whether anything moved."""
    pub_guid = clean_text(pub_guid, KEY_MAX, truncate=False)
    pub_url = clean_text(pub_url, KEY_MAX, truncate=False)
    row = conn.execute(
        "SELECT publisher_guid, publisher_feed_url FROM shows WHERE podcast_guid=?",
        (podcast_guid,)).fetchone()
    if row is None or (row["publisher_guid"] == pub_guid
                       and row["publisher_feed_url"] == pub_url):
        return False
    conn.execute(
        "UPDATE shows SET publisher_guid=?, publisher_feed_url=?, updated_at=? "
        "WHERE podcast_guid=?",
        (pub_guid, pub_url, int(time.time()), podcast_guid))
    return True


def set_rss_track_count(conn, podcast_guid, n):
    """The podroll sweep's count of a music feed's playable items
    (podroll.count_tracks), written only where Podcast Index did not answer
    (track_count_src is not 'pi'): PI first, the feed itself as the fallback.
    `n` is None on an incomplete read and writes nothing; podcasts are never
    written. Bumps updated_at only on a change, which carries it to D1 on the
    metadata-drift pass. Returns whether anything moved."""
    if not n:
        return False
    cur = conn.execute(
        "UPDATE shows SET track_count=?, track_count_src='rss', updated_at=? "
        "WHERE podcast_guid=? AND medium='music' AND COALESCE(track_count_src,'') <> 'pi' "
        "AND track_count IS NOT ?",
        (int(n), int(time.time()), podcast_guid, int(n)))
    return cur.rowcount > 0


def publishers_needing_fetch(conn, max_age, retry_age=None):
    """Distinct publisher feeds due a fetch: declared by at least one show, and
    never fetched or fetched too long ago. Same two-age transient rule as the
    podroll sweep (PODROLL_TRANSIENT); 'not-publisher' is deliberately NOT
    transient — a link resolving to a non-publisher feed is a real answer,
    re-read on the ordinary schedule in case the publisher fixes it."""
    if retry_age is None:
        retry_age = max_age // 6
    now = int(time.time())
    transient = " OR ".join("p.status LIKE ?" for _ in PODROLL_TRANSIENT)
    return conn.execute(
        f"""SELECT s.publisher_guid, MAX(s.publisher_feed_url) AS feed_url,
                   COUNT(*) AS declared_by
            FROM shows s
            LEFT JOIN publishers p ON p.publisher_guid = s.publisher_guid
            WHERE s.publisher_guid IS NOT NULL AND s.publisher_feed_url IS NOT NULL
              AND NOT {show_excluded('s.publisher_guid', 's.publisher_feed_url')}
              AND (p.checked_at IS NULL
                   OR p.checked_at < ?
                   OR (({transient}) AND p.checked_at < ?))
            GROUP BY s.publisher_guid
            ORDER BY COALESCE(MAX(p.checked_at), 0), s.publisher_guid""",
        (now - max_age, *[t + "%" for t in PODROLL_TRANSIENT], now - retry_age)).fetchall()


def upsert_publisher(conn, pub):
    """Cache a publisher feed's channel metadata (from the feed itself, or the
    Podcast Index fallback). Wholesale overwrite like upsert_show — the feed is
    the authority on its own channel."""
    conn.execute(
        """INSERT INTO publishers (publisher_guid, feed_url, title, image, artwork,
                                   description, updated_at)
           VALUES (:publisher_guid, :feed_url, :title, :image, :artwork,
                   :description, :updated_at)
           ON CONFLICT(publisher_guid) DO UPDATE SET
             feed_url=excluded.feed_url, title=excluded.title,
             image=excluded.image, artwork=excluded.artwork,
             description=excluded.description, updated_at=excluded.updated_at""",
        {"description": None,
         **_clean_fields(pub, {"description": FEED_DESCRIPTION_MAX, "publisher_guid": KEY_MAX}),
         "updated_at": int(time.time())})


def mark_publisher_checked(conn, publisher_guid, status):
    conn.execute("INSERT OR IGNORE INTO publishers (publisher_guid) VALUES (?)",
                 (publisher_guid,))
    conn.execute("UPDATE publishers SET checked_at=?, status=? WHERE publisher_guid=?",
                 (int(time.time()), status, publisher_guid))


def replace_publisher_albums(conn, publisher_guid, items):
    """Swap in a publisher's whole album list — ordered, replaced wholesale, the
    replace_podroll rule: a dropped album has to actually disappear."""
    now = int(time.time())
    items = [_clean_fields(it, {"album_guid": KEY_MAX}) for it in items]
    conn.execute("DELETE FROM publisher_albums WHERE publisher_guid=?",
                 (publisher_guid,))
    conn.executemany(
        """INSERT INTO publisher_albums (publisher_guid, position, album_guid,
                                         album_url, album_title, album_medium,
                                         updated_at)
           VALUES (?,?,?,?,?,?,?)""",
        [(publisher_guid, i, it.get("album_guid"), it.get("album_url"),
          it.get("album_title"), it.get("album_medium"), now)
         for i, it in enumerate(items)])


def upsert_playlist(conn, r, now=None):
    """Store one good playlist fetch: the channel row, and its song list replaced
    wholesale (the replace_podroll rule: a dropped song has to disappear)."""
    now = now or int(time.time())
    m = r["meta"]
    owner = r.get("owner_pubkey") or m.get("owner_pubkey")
    conn.execute(
        """INSERT INTO playlists (playlist_guid, feed_url, title, description, author,
               image, link, source, source_page, owner_pubkey, value_json, updated,
               fetched_at, checked_at, status, gone, source_feed, language)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'ok',0,?,?)
           ON CONFLICT(playlist_guid) DO UPDATE SET
             feed_url=excluded.feed_url, title=excluded.title,
             description=excluded.description, author=excluded.author,
             image=excluded.image, link=excluded.link, source=excluded.source,
             source_page=excluded.source_page, owner_pubkey=excluded.owner_pubkey,
             value_json=excluded.value_json, updated=excluded.updated,
             fetched_at=excluded.fetched_at, checked_at=excluded.checked_at,
             status='ok', gone=0, source_feed=excluded.source_feed,
             language=excluded.language""",
        (m["playlist_guid"][:KEY_MAX], r["feed_url"], m.get("title"),
         (m.get("description") or "")[:FEED_DESCRIPTION_MAX] or None, m.get("author"),
         m.get("image"), m.get("link"), r["source"], r.get("source_page"), owner,
         m.get("value_json"), m.get("updated"), now, now, m.get("source_feed"),
         m.get("language")))
    conn.execute("DELETE FROM playlist_items WHERE playlist_guid=?", (m["playlist_guid"],))
    conn.executemany(
        """INSERT INTO playlist_items (playlist_guid, position, feed_guid, item_guid,
                                       feed_url, medium, section, section_purpose)
           VALUES (?,?,?,?,?,?,?,?)""",
        [(m["playlist_guid"], it["position"], (it["feed_guid"] or "")[:KEY_MAX],
          (it["item_guid"] or "")[:KEY_MAX], it.get("feed_url"), it.get("medium"),
          it.get("section"), it.get("section_purpose"))
         for it in r["items"]])


def mark_playlist_failed(conn, feed_url, status, now=None):
    """A failed fetch keeps the last good copy; a 404/410 marks it gone."""
    gone = 1 if status in ("http-404", "http-410") else None
    conn.execute(
        """UPDATE playlists SET checked_at=?, status=?, gone=COALESCE(?, gone)
           WHERE feed_url=?""", (now or int(time.time()), status, gone, feed_url))


def set_playlists_in_pi(conn, answers, now=None):
    """{playlist_guid: held} from playlists.pi_holds. A guid it could not ask
    about is absent, so its last answer stands."""
    now = now or int(time.time())
    conn.executemany("UPDATE playlists SET in_pi=?, pi_checked_at=? WHERE playlist_guid=?",
                     [(int(held), now, g) for g, held in answers.items()])


def mark_playlists_left(conn, sources_read, feed_urls):
    """A playlist whose source answered but no longer names it is gone. Sources
    that failed this run say nothing, so their playlists are left alone."""
    if not sources_read:
        return 0
    keep = {u.lower() for u in feed_urls}
    marks = ",".join("?" * len(sources_read))
    rows = conn.execute(
        f"SELECT playlist_guid, feed_url FROM playlists WHERE gone=0 AND source IN ({marks})",
        list(sources_read)).fetchall()
    left = [r[0] for r in rows if (r[1] or "").lower() not in keep]
    conn.executemany("UPDATE playlists SET gone=1, status='left-source' WHERE playlist_guid=?",
                     [(g,) for g in left])
    return len(left)


def playlist_songs_pending(conn, retry, now=None):
    """Songs on a playlist with no `episodes` row whose display fields are not
    cached yet, or were asked for over `retry` seconds ago and nothing answered,
    or were answered but their medium is not known yet (cached before the cache
    kept it, or the feed could not be read for it) and were last asked over
    `retry` seconds ago, so a flaky feed is asked again daily, never dropped.
    Rows: feed_guid, item_guid, feed_url (the remoteItem's, else our show's)."""
    now = now or int(time.time())
    return conn.execute(
        """SELECT i.feed_guid, i.item_guid,
                  COALESCE(MAX(i.feed_url), (SELECT s.feed_url FROM shows s
                                             WHERE s.podcast_guid = i.feed_guid)) AS feed_url
           FROM playlist_items i
           LEFT JOIN playlist_songs c ON c.feed_guid = i.feed_guid AND c.item_guid = i.item_guid
           WHERE NOT EXISTS (SELECT 1 FROM episodes e WHERE e.item_guid = i.item_guid)
             AND (c.item_guid IS NULL OR (c.resolved IS NULL AND c.checked_at < ?)
                  OR (c.resolved = 0 AND c.medium_at IS NULL AND c.checked_at < ?))
           GROUP BY i.feed_guid, i.item_guid""", (now - retry, now - retry)).fetchall()


def store_playlist_songs(conn, asked, found, now=None, mediums=None):
    """Record one resolution round: `found` {(feed_guid, item_guid): fields}
    answered (resolved=0); everything else in `asked` answered nothing (NULL).
    `mediums` {(feed_guid, item_guid): medium or None} names every song whose
    feed was read, found or not, so a feed that dropped the song still says
    what it is. A song answered before keeps its fields when its feed is read
    again and no longer answers (the once-more read for the medium)."""
    now = now or int(time.time())
    mediums = mediums or {}
    for fg, ig in asked:
        f = found.get((fg, ig))
        read = (fg, ig) in mediums
        med, med_at = mediums.get((fg, ig)), (now if read else None)
        if not f and conn.execute("SELECT 1 FROM playlist_songs WHERE feed_guid=? AND item_guid=? "
                                  "AND resolved=0", (fg, ig)).fetchone():
            conn.execute("UPDATE playlist_songs SET medium=COALESCE(?, medium), medium_at=?, checked_at=? "
                         "WHERE feed_guid=? AND item_guid=?", (med, med_at, now, fg, ig))
            continue
        conn.execute(
            """INSERT INTO playlist_songs (feed_guid, item_guid, title, image, album_title,
                   author, enclosure_url, duration, resolved, checked_at, medium, medium_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(feed_guid, item_guid) DO UPDATE SET
                 title=excluded.title, image=excluded.image,
                 album_title=excluded.album_title, author=excluded.author,
                 enclosure_url=excluded.enclosure_url, duration=excluded.duration,
                 resolved=excluded.resolved, checked_at=excluded.checked_at,
                 medium=excluded.medium, medium_at=excluded.medium_at""",
            (fg, ig, *((f["title"], f["image"], f["album_title"], f["author"],
                        f["enclosure_url"], f["duration"], 0) if f else (None,) * 7), now,
             med, med_at))


def playlist_rows(conn):
    """Every playlist the site may show: not on the exclusion list. song_count
    counts the songs playlist_item_rows keeps; non_music counts those of them
    whose medium (PLAYLIST_ITEM_MEDIUM) is declared and is not music, which
    OnlyBoosts Radio leaves out (OB-web, 2026-12-20)."""
    return conn.execute(
        f"""SELECT p.*, (SELECT COUNT(*) FROM playlist_items i
                         WHERE i.playlist_guid = p.playlist_guid
                           AND NOT ({_playlist_song_excluded('i')})) AS song_count,
                   (SELECT COUNT(*) FROM playlist_items i {PLAYLIST_ITEM_JOINS}
                         WHERE i.playlist_guid = p.playlist_guid
                           AND NOT ({_playlist_song_excluded('i')})
                           AND {PLAYLIST_ITEM_MEDIUM} <> 'music') AS non_music
            FROM playlists p
            WHERE NOT {show_excluded('p.playlist_guid', 'p.feed_url')}
            ORDER BY p.playlist_guid""").fetchall()


#: Columns of a playlist row that are bookkeeping, not content: a refetch that
#: finds nothing new still moves them. `updated` is the curator's own
#: lastBuildDate, which their software may bump with nothing changed.
PLAYLIST_NOT_CONTENT = {"updated", "fetched_at", "checked_at", "status", "d1_hash",
                        "in_pi", "pi_checked_at", "changed_at", "content_hash"}


def stamp_playlist_changes(conn, now=None):
    """Move changed_at on every playlist whose content differs from the last
    stamp; returns how many moved. Content is exactly what the site and the app
    read: the row less PLAYLIST_NOT_CONTENT (song_count and gone included), and
    every song as playlist_item_rows projects it, so a swap at the same count, a
    song's new title, art, enclosure or duration, and a song newly excluded all
    count. An unchanged refetch moves nothing. A row never stamped takes its
    fetched_at, so the column is never NULL after the first pass."""
    import hashlib
    now = now or int(time.time())
    moved = 0
    for p in playlist_rows(conn):
        guid = p["playlist_guid"]
        row = {k: p[k] for k in p.keys() if k not in PLAYLIST_NOT_CONTENT}
        items = [list(r) for r in playlist_item_rows(conn, guid)]
        h = hashlib.sha256(json.dumps([row, items], sort_keys=True, default=str)
                           .encode()).hexdigest()
        if h == p["content_hash"]:
            continue
        at = now if p["content_hash"] is not None else (p["fetched_at"] or now)
        conn.execute("UPDATE playlists SET content_hash=?, changed_at=? WHERE playlist_guid=?",
                     (h, at, guid))
        moved += 1
    return moved


def _playlist_song_excluded(alias):
    a = alias
    return (f"""EXISTS (SELECT 1 FROM excluded_ids x WHERE
                   (x.kind IN ('show','episode') AND x.id IN ({a}.feed_guid, {a}.item_guid))
                OR (x.kind='show_feed' AND x.id IN ({a}.feed_url,
                    (SELECT s.feed_url FROM shows s WHERE s.podcast_guid = {a}.feed_guid))))""")


#: The joins every playlist-song projection reads: our episode row, our show by
#: the playlist's feedGuid (display), our show by the episode's own show else
#: that feedGuid (medium, the guid the site's D1 join uses), and the cache.
PLAYLIST_ITEM_JOINS = """LEFT JOIN episodes e ON e.item_guid = i.item_guid
            LEFT JOIN shows s ON s.podcast_guid = i.feed_guid
            LEFT JOIN shows sm ON sm.podcast_guid = COALESCE(e.podcast_guid, i.feed_guid)
            LEFT JOIN playlist_songs c ON c.feed_guid = i.feed_guid AND c.item_guid = i.item_guid"""

#: A playlist song's medium, lowercased, NULL when nothing declares one: our
#: show's first, then the playlist's remoteItem attribute, then the song feed's
#: own (the cache). The show's comes first because the site does the same, reading
#: D1 podcasts.medium before playlist_items.medium (functions/_shared/playlists.js,
#: songRecord), and D1 podcasts.medium is this same shows.medium; so what the site
#: derives for a song is exactly this, and non_music counts what the site shows.
PLAYLIST_ITEM_MEDIUM = ("LOWER(COALESCE(NULLIF(TRIM(sm.medium), ''), NULLIF(TRIM(i.medium), ''), "
                        "NULLIF(TRIM(c.medium), '')))")


def playlist_item_rows(conn, playlist_guid):
    """One playlist's songs with display fields: our episode row when we hold the
    song (resolved=1), else the cache (0, or NULL when nothing answered). medium
    is PLAYLIST_ITEM_MEDIUM, not only the remoteItem's own attribute."""
    return conn.execute(
        f"""SELECT i.playlist_guid, i.position, i.feed_guid, i.item_guid,
                   COALESCE(i.feed_url, s.feed_url) AS feed_url, {PLAYLIST_ITEM_MEDIUM} AS medium,
                   COALESCE(e.title, c.title) AS item_title,
                   COALESCE(e.image, s.image, c.image) AS item_image,
                   COALESCE(s.title, c.album_title) AS album_title,
                   COALESCE(s.author, c.author) AS author,
                   COALESCE(e.enclosure_url, c.enclosure_url) AS enclosure_url,
                   COALESCE(e.duration, c.duration) AS duration,
                   CASE WHEN e.item_guid IS NOT NULL THEN 1 ELSE c.resolved END AS resolved,
                   i.section, i.section_purpose
            FROM playlist_items i
            {PLAYLIST_ITEM_JOINS}
            WHERE i.playlist_guid = ? AND NOT ({_playlist_song_excluded('i')})
            ORDER BY i.position""", (playlist_guid,)).fetchall()


def publisher_albums_needing_show(conn, limit=0):
    """Album guids a publisher lists that have no `shows` row yet — the cards
    that would render bare. Same shape as podroll_targets_needing_show, with a
    cap because a publisher lists its WHOLE catalogue."""
    lim = f" LIMIT {int(limit)}" if limit else ""
    rows = conn.execute(
        f"""SELECT DISTINCT a.album_guid FROM publisher_albums a
            LEFT JOIN shows s ON s.podcast_guid = a.album_guid
            LEFT JOIN enrich_failed f ON f.kind='show' AND f.id = a.album_guid
            WHERE a.album_guid IS NOT NULL AND s.podcast_guid IS NULL
              AND NOT {show_excluded('a.album_guid', 'a.album_url')}
              AND (f.id IS NULL OR f.last_try < ?){lim}""", (_cutoff(),)).fetchall()
    return [r[0] for r in rows]


#: The excluded-publisher test, shared by publisher_rows, publisher_album_rows
#: and the publisher figures in stats(): a publisher survives only when its own
#: ids are not listed AND at least one non-excluded show still declares it.
def _publisher_ok(alias="p"):
    return (f"(NOT {show_excluded(alias + '.publisher_guid', alias + '.feed_url')} "
            f"AND EXISTS (SELECT 1 FROM shows s2 "
            f"WHERE s2.publisher_guid = {alias}.publisher_guid "
            f"AND NOT {show_excluded('s2.podcast_guid', 's2.feed_url')}))")


def publisher_rows(conn):
    """Every publishable publisher, with how many indexed shows declare it."""
    return conn.execute(f"""
        SELECT p.publisher_guid, p.feed_url, p.title, p.image, p.artwork,
               p.description, p.status,
               (SELECT COUNT(*) FROM shows s WHERE s.publisher_guid = p.publisher_guid
                 AND NOT {show_excluded('s.podcast_guid', 's.feed_url')}) AS show_count
        FROM publishers p
        WHERE {_publisher_ok('p')}
        ORDER BY p.publisher_guid""").fetchall()


def replace_show_similar(conn, rows):
    """Wholesale replace of the similarity table (similar.py#compute's rows)."""
    conn.execute("DELETE FROM show_similar")
    conn.executemany(
        "INSERT INTO show_similar (podcast_guid, other_guid, score, shared_boosters, rank) "
        "VALUES (?,?,?,?,?)", rows)
    conn.commit()


SONG_SIMILAR_COLS = ("item_guid", "other_item_guid", "podcast_guid", "other_podcast_guid",
                     "score", "shared_boosters", "rank")


def replace_song_similar(conn, rows):
    """Wholesale replace of song_similar (similar.py#compute_songs's rows)."""
    conn.execute("DELETE FROM song_similar")
    conn.executemany(f"INSERT INTO song_similar ({', '.join(SONG_SIMILAR_COLS)}) "
                     "VALUES (?,?,?,?,?,?,?)", rows)
    conn.commit()


def song_similar_rows(conn):
    return conn.execute(f"SELECT {', '.join(SONG_SIMILAR_COLS)} FROM song_similar "
                        "ORDER BY item_guid, rank").fetchall()


def similar_rows(conn):
    """The whole similarity table, in projection order."""
    return conn.execute(
        "SELECT podcast_guid, other_guid, score, shared_boosters, rank "
        "FROM show_similar ORDER BY podcast_guid, rank").fetchall()


def publisher_album_rows(conn):
    """Every publisher→album edge with the album's display metadata resolved —
    the one join both projections would read; podroll_rows one tier up (same
    boosted-CTE trick, same hint-loses-to-resolved-title rule downstream)."""
    return conn.execute(f"""
        WITH boosted AS (SELECT DISTINCT podcast_guid AS g FROM {credited_rows()}
                         WHERE podcast_guid IS NOT NULL)
        SELECT a.publisher_guid, a.position, a.album_guid, a.album_url,
               a.album_title, a.album_medium,
               s.title AS alb_title, s.image AS alb_img, s.artwork AS alb_art2,
               s.medium AS alb_medium, s.author AS alb_author, s.feed_url AS alb_feed,
               (b.g IS NOT NULL) AS alb_boosted
        FROM publisher_albums a
        JOIN publishers p ON p.publisher_guid = a.publisher_guid
        LEFT JOIN shows s ON s.podcast_guid = a.album_guid
        LEFT JOIN boosted b ON b.g = a.album_guid
        WHERE {_publisher_ok('p')}
          AND NOT EXISTS (SELECT 1 FROM excluded_ids x
                WHERE (x.kind IN ('show','episode') AND x.id = a.album_guid)
                   OR (x.kind='show_feed' AND x.id IN (s.feed_url, a.album_url)))
        ORDER BY a.publisher_guid, a.position""").fetchall()


def feed_id_for_guid(conn, podcast_guid):
    row = conn.execute("SELECT feed_id FROM shows WHERE podcast_guid=?",
                       (podcast_guid,)).fetchone()
    return row[0] if row else None


def show_feed_for_guid(conn, podcast_guid):
    """(feed_url, image) for a show — what the raw-RSS enrichment fallback needs
    when Podcast Index has no episode for a guid. None when the show is unknown."""
    return conn.execute("SELECT feed_url, image FROM shows WHERE podcast_guid=?",
                        (podcast_guid,)).fetchone()


# ── phantom-guid aliasing ─────────────────────────────────────────────────────
def raw_guids_needing_alias(conn):
    """Distinct as-signed podcast_guids that carry no alias yet. The resolver looks
    at each and decides whether it's a phantom that maps to a real guid.

    Skips the ones whose last Podcast Index lookup failed inside the enrich
    cooldown (`enrich_failed` kind 'alias'). Until 2026-09-06 there was no
    such gate: fifteen URL-shaped raw guids — episode PAGE urls like
    `fatburningman.com/?p=19122` sitting in the show slot, plus two feeds PI
    does not know — were asked of `podcasts/byfeedurl` on every 2-minute
    tick, answered 400 every time, and were asked again: ~10,800 calls a day
    for an answer that cannot change. The local rungs (suffix-strip, the
    `unknown:` placeholder, curated) never mark a failure, so a slug stays
    cheap to re-ask and the `unknown:` rung still heals on the tick its
    episode does."""
    rows = conn.execute(
        f"""SELECT DISTINCT b.podcast_guid FROM boosts b
           LEFT JOIN guid_aliases a ON a.raw_guid = b.podcast_guid
           LEFT JOIN enrich_failed f ON f.kind = 'alias' AND f.id = b.podcast_guid
           WHERE b.podcast_guid IS NOT NULL AND a.raw_guid IS NULL
             AND (f.id IS NULL OR f.last_try < ?)
             AND {not_excluded('b')}""", (_cutoff(),)).fetchall()
    return [r[0] for r in rows]


def sample_tag_url(conn, raw_guid):
    """The url (3rd element) of the `podcast:guid` i-tag for one boost carrying this
    raw guid — often the real feed URL, which is enough to resolve the show."""
    import json
    row = conn.execute(
        "SELECT raw_json FROM boosts WHERE podcast_guid=? AND raw_json IS NOT NULL LIMIT 1",
        (raw_guid,)).fetchone()
    if not row:
        return None
    try:
        ev = json.loads(row[0])
    except Exception:
        return None
    for t in ev.get("tags", []):
        if len(t) >= 3 and t[0] == "i" and isinstance(t[1], str) \
                and t[1] == f"podcast:guid:{raw_guid}":
            return t[2] or None
    return None


def feed_url_to_guid(conn, feed_url):
    """The real podcast_guid of an already-known show with this feed URL, or None."""
    if not feed_url:
        return None
    row = conn.execute("SELECT podcast_guid FROM shows WHERE feed_url=?",
                       (feed_url,)).fetchone()
    return row[0] if row else None


def episode_show_guid(conn, item_guid):
    """The podcast_guid on an already-enriched episode row, or None. The anchor
    for a boost whose show slot is `unknown:<item_guid>` — see resolve_guids."""
    if not item_guid:
        return None
    row = conn.execute("SELECT podcast_guid FROM episodes WHERE item_guid=?",
                       (item_guid,)).fetchone()
    return row[0] if row else None


def upsert_alias(conn, raw_guid, canonical_guid, method):
    conn.execute(
        """INSERT INTO guid_aliases (raw_guid, canonical_guid, method, resolved_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(raw_guid) DO UPDATE SET
             canonical_guid=excluded.canonical_guid, method=excluded.method,
             resolved_at=excluded.resolved_at""",
        (raw_guid, canonical_guid, method, int(time.time())))
    conn.commit()


def _has_table(conn, name):
    return conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone() is not None


def apply_aliases(conn):
    """Materialize guid_aliases onto boosts.canonical_guid. Only rows whose value
    actually changes are touched; those are also un-marked in the D1 sync table (if
    present) so the next delta re-pushes them under the corrected guid. Returns the
    number of boost rows re-keyed."""
    # Recorded unconditionally, BEFORE the no-op return: an alias applied on an
    # earlier run leaves the same emptied row behind, and that run had nothing
    # left to re-key by the time anyone noticed.
    #
    # ⚠️ This table is a LEDGER, not a work queue, and the difference is the whole
    # reason `deleted_at` exists. The SELECT below is a standing fact — an alias
    # whose raw guid has no boosts will never have boosts again — so a row cleared
    # by DELETE was simply re-inserted on the next cycle, forever. That is how the
    # delta came to re-issue the same 128 deletes every five minutes (256
    # statements a cycle, ~74k D1 statements a day, all no-ops). A deleted row is
    # therefore MARKED rather than removed, and `orphaned_podcast_guids` returns
    # only the unmarked ones.
    conn.execute("""CREATE TABLE IF NOT EXISTS d1_podcasts_orphaned (
                      podcast_guid TEXT PRIMARY KEY, deleted_at INTEGER)""")
    # Re-arm first: a guid that has boosts again is not an orphan, so forget we
    # ever deleted it. Without this the ledger is a one-way door — un-aliasing a
    # guid and later re-aliasing it would leave the second emptying unreported,
    # since INSERT OR IGNORE won't disturb a row already marked deleted.
    # ⚠️ The outer column MUST be qualified. `boosts` has its own `podcast_guid`,
    # so a bare name binds to the INNER table and the condition degrades to
    # `COALESCE(b.canonical_guid, b.podcast_guid) = b.podcast_guid` — true for
    # every un-aliased boost, which deletes the whole ledger on every cycle.
    #
    # ⚠️ `IN (subquery)`, NOT A CORRELATED `EXISTS` — the same trap stats() notes.
    # The effective guid is a COALESCE, so no index serves it, and a correlated
    # EXISTS re-scans the whole boosts table once per outer row. The table is
    # fat (raw_json is inline), so that is ~100MB of page reads per alias:
    # 923 aliases cost 48s of CPU — half of it in the kernel — every five
    # minutes, on a step whose answer was "0 re-keyed" (measured 2026-09-04).
    # The IN form materializes the set of live effective guids once.
    live = (f"SELECT DISTINCT {effective_guid('b')} FROM boosts b "
            f"WHERE {effective_guid('b')} IS NOT NULL")
    conn.execute(f"DELETE FROM d1_podcasts_orphaned WHERE podcast_guid IN ({live})")
    conn.execute(
        f"""INSERT OR IGNORE INTO d1_podcasts_orphaned (podcast_guid)
            SELECT DISTINCT a.raw_guid FROM guid_aliases a
            WHERE a.raw_guid <> a.canonical_guid
              AND a.raw_guid NOT IN ({live})""")
    conn.commit()

    # ⚠️ A CHAIN IS FOLLOWED TO ITS END. An alias's canonical guid can itself be
    # aliased: since 2026-11-27 a real guid can be merged by hand onto another
    # (resolve_guids `exact`), and Fountain had already mapped its own phantoms
    # onto those guids, so one hop left 3 boosts on the merged-away guid (Abel
    # James, Bitcoin Magazine). Rewriting the ledger to the end guid makes the
    # one-hop UPDATE below right; a cycle is left as it is.
    amap = dict(conn.execute("SELECT raw_guid, canonical_guid FROM guid_aliases"))
    for raw, canon in amap.items():
        end, seen = canon, {raw}
        while end in amap and end not in seen:
            seen.add(end)
            end = amap[end]
        if end != canon and end != raw:
            conn.execute("UPDATE guid_aliases SET canonical_guid=? WHERE raw_guid=?", (end, raw))

    to_change = [r[0] for r in conn.execute(
        """SELECT b.event_id FROM boosts b JOIN guid_aliases a ON a.raw_guid = b.podcast_guid
           WHERE b.canonical_guid IS NOT a.canonical_guid""").fetchall()]
    if not to_change:
        return 0
    conn.execute(
        """UPDATE boosts
           SET canonical_guid = (SELECT a.canonical_guid FROM guid_aliases a
                                 WHERE a.raw_guid = boosts.podcast_guid)
           WHERE event_id IN (
             SELECT b.event_id FROM boosts b JOIN guid_aliases a ON a.raw_guid = b.podcast_guid
             WHERE b.canonical_guid IS NOT a.canonical_guid)""")
    if _has_table(conn, "d1_boosts_synced"):
        conn.executemany("DELETE FROM d1_boosts_synced WHERE event_id=?",
                         [(i,) for i in to_change])
    # ⚠️ UN-SYNCING ALONE DOES NOT RE-KEY A ROW D1 ALREADY HOLDS. The delta's
    # boost insert is OR IGNORE on event_id — a boost is immutable — so a
    # re-pushed row that D1 has under the old guid is a no-op, and the row
    # stays filed under the phantom while the box has it right. That was the
    # documented state until 2026-09-06 ("run a full --remote after a bulk
    # re-key"), and the single-row case had no answer at all: the 420-sat
    # boost re-keyed from `unknown:<item>` to Stacker News Live sat in D1
    # under the placeholder after a delta that reported pushing it. Queueing
    # the row for reprojection makes the SAME cycle delete it first — the
    # queue's statements lead the delta's on purpose — and the un-synced
    # insert then lands under the canonical guid, FTS row included.
    if _has_table(conn, "d1_reproject"):
        conn.executemany("INSERT OR IGNORE INTO d1_reproject (kind, id) VALUES ('boost', ?)",
                         [(i,) for i in to_change])
    conn.commit()
    return len(to_change)


# ── songs boosted off a playlist ──────────────────────────────────────────────
# A playlist (podcast:medium `musicL`, and any other `*L` list medium) owns no
# items: each entry is a remoteItem naming the song's own feed and item guid. A
# client playing one signs the boost with the PLAYLIST's guid, or with none at
# all, and either way the boost credited the wrong show, or no show: the medium
# split read `musicL` as not-music and every chart missed it (2026-11-19, 21 of
# Reed's BoostMeBuddy boosts). resolve_guids.credit_playlist_songs moves each
# onto the song's feed through `canonical_guid`, per boost and never as a
# `guid_aliases` row, because one playlist guid points at a different feed on
# every boost. The as-signed `podcast_guid` is left alone, so which playlist a
# boost came through stays on the row.
LIST_MEDIUM_GLOB = "*L"
PLAYLIST_RETRY = 24 * 60 * 60     # a playlist gains songs weekly; the PI cooldown is a week


def playlist_credit_candidates(conn):
    """Boosts to credit to the song: no canonical guid yet, an item guid, and a
    show slot that is empty or names a list feed the item does not sit on.

    A named feed that is NOT a list is deliberately out of scope, even when the
    item turns out to live elsewhere: that is a moved or mirrored feed, or a
    value-time split. A moved feed belongs to the alias rungs; a value-time split
    is split_credit.py's, which credits song and host side by side in
    `boost_credits` and leaves canonical_guid alone."""
    # A playlist we list (playlists.py) counts as a list feed before anyone has
    # boosted it, when it has no `shows` row to carry the medium yet.
    return conn.execute(
        f"""SELECT b.event_id, b.podcast_guid, b.item_guid, b.raw_json,
                   COALESCE(s.feed_url, pl.feed_url) AS list_feed_url
           FROM boosts b
           LEFT JOIN shows s ON s.podcast_guid = b.podcast_guid
           LEFT JOIN playlists pl ON pl.playlist_guid = b.podcast_guid
           WHERE b.canonical_guid IS NULL AND b.item_guid IS NOT NULL
             AND {not_excluded('b')}
             AND (b.podcast_guid IS NULL OR s.medium GLOB ?
                  OR (s.podcast_guid IS NULL AND pl.playlist_guid IS NOT NULL))
             AND NOT EXISTS (SELECT 1 FROM episodes e
                             WHERE e.item_guid = b.item_guid
                               AND e.podcast_guid = b.podcast_guid)""",
        (LIST_MEDIUM_GLOB,)).fetchall()


def item_owner_guids(conn, item_guid):
    """The feeds an already-enriched item sits on, list feeds left out."""
    return [r[0] for r in conn.execute(
        """SELECT DISTINCT e.podcast_guid FROM episodes e
           LEFT JOIN shows s ON s.podcast_guid = e.podcast_guid
           WHERE e.item_guid = ? AND e.podcast_guid IS NOT NULL
             AND COALESCE(s.medium, '') NOT GLOB ?
             AND e.podcast_guid NOT IN (SELECT playlist_guid FROM playlists)""",
        (item_guid, LIST_MEDIUM_GLOB)).fetchall()]


def is_list_feed(conn, guid):
    """A list feed by its medium, or a playlist we list before it has a shows row."""
    return conn.execute("SELECT 1 FROM shows WHERE podcast_guid=? AND medium GLOB ? "
                        "UNION ALL SELECT 1 FROM playlists WHERE playlist_guid=?",
                        (guid, LIST_MEDIUM_GLOB, guid)).fetchone() is not None


def playlists_cooling(conn):
    """List feeds fetched inside PLAYLIST_RETRY that left a boost unplaced."""
    return {r[0] for r in conn.execute(
        "SELECT id FROM enrich_failed WHERE kind='playlist' AND last_try >= ?",
        (int(time.time()) - PLAYLIST_RETRY,)).fetchall()}


def credit_boosts(conn, moves):
    """Set canonical_guid on each (event_id, as_signed_guid, song_guid) and queue
    what D1 has to redo, the way apply_aliases does: the boost is un-synced and
    queued for reprojection (the delta's insert is OR IGNORE, so un-syncing alone
    leaves it under the old show), and the old show is recounted, which deletes
    its row once nothing is left on it. Returns the rows actually moved.

    The item's episode-enrichment failure is forgotten too: it was recorded
    against the playlist's feed, whose raw RSS holds no items, and would
    otherwise hold the song's first real lookup back a week."""
    moved = []
    for event_id, old, new in moves:
        cur = conn.execute("UPDATE boosts SET canonical_guid=? "
                           "WHERE event_id=? AND canonical_guid IS NULL", (new, event_id))
        if cur.rowcount:
            moved.append((event_id, old))
    if not moved:
        return 0
    conn.execute(
        f"""DELETE FROM enrich_failed WHERE kind='episode' AND id IN
            (SELECT item_guid FROM boosts WHERE event_id IN ({','.join('?' * len(moved))}))""",
        [e for e, _ in moved])
    if _has_table(conn, "d1_boosts_synced"):
        conn.executemany("DELETE FROM d1_boosts_synced WHERE event_id=?",
                         [(e,) for e, _ in moved])
    if _has_table(conn, "d1_reproject"):
        conn.executemany("INSERT OR IGNORE INTO d1_reproject (kind, id) VALUES (?, ?)",
                         [("boost", e) for e, _ in moved]
                         + [("podcast", g) for g in {o for _, o in moved if o}])
    conn.commit()
    return len(moved)


def enrichment_gap_size(conn):
    """How many boosted item_guids still have no `episodes` row.

    These are invisible everywhere downstream — the D1 projection inner-joins
    metadata, so they can't be ranked, searched, or linked. That silence is
    exactly why the population went unwatched for so long, so the sync prints
    this number rather than leaving it to be discovered."""
    return conn.execute(
        f"""SELECT COUNT(DISTINCT b.item_guid) FROM boosts b
           LEFT JOIN episodes e ON e.item_guid = b.item_guid
           WHERE b.item_guid IS NOT NULL AND e.item_guid IS NULL
             AND {not_excluded('b')}""").fetchone()[0]


def orphaned_podcast_guids(conn):
    """Guids whose D1 podcasts row should be deleted (emptied by re-keying), and
    that we have not already deleted. See the ledger note in apply_aliases."""
    if not _has_table(conn, "d1_podcasts_orphaned"):
        return []
    return [r[0] for r in conn.execute(
        "SELECT podcast_guid FROM d1_podcasts_orphaned WHERE deleted_at IS NULL").fetchall()]


def mark_orphaned_podcasts_deleted(conn, guids):
    """Record that D1 has been told about these, so the next cycle doesn't repeat
    the DELETE. Marks rather than removes — apply_aliases would just re-insert."""
    conn.executemany(
        "UPDATE d1_podcasts_orphaned SET deleted_at=? WHERE podcast_guid=?",
        [(int(time.time()), g) for g in guids])
    conn.commit()


# ── value-time-split credits (split_credit.py) ────────────────────────────────
def split_credit_candidates(conn, retry_before):
    """Boosts whose note names two item guids that split_credit has not settled:
    never looked at, or last looked at before `retry_before` and either unplaced
    or placed with no percentage. A placed percentage is final. The LIKE is a
    prefilter (70ms over the whole table, measured 2026-11-23); split_credit
    counts distinct guids itself."""
    return conn.execute(
        f"""SELECT b.event_id, b.sats, b.raw_json, b.item_guid,
                   {effective_guid('b')} AS credited_guid,
                   c.pct AS had_pct, c.method AS had_method
            FROM boosts b
            LEFT JOIN boost_credits c ON c.event_id = b.event_id AND c.role = 'host'
            LEFT JOIN split_checks k ON k.event_id = b.event_id
            WHERE {not_excluded('b')}
              AND b.raw_json LIKE '%podcast:item:guid:%podcast:item:guid:%'
              AND (c.event_id IS NULL OR c.pct IS NULL)
              AND (k.event_id IS NULL OR k.checked_at < ?)""", (retry_before,)).fetchall()


def write_credits(conn, rows, checks):
    """Replace both credit rows of each boost in `rows` (event_id, role,
    podcast_guid, item_guid, sats, pct, method, checked_at) and record `checks`
    (event_id, checked_at, outcome). Every written row is un-synced, so the next
    D1 delta pushes it."""
    events = sorted({r[0] for r in rows})
    recount = _credit_recount_pairs(conn, events)          # the credits being replaced
    conn.executemany(
        """INSERT OR REPLACE INTO boost_credits
           (event_id, role, podcast_guid, item_guid, sats, pct, method, checked_at, d1_synced)
           VALUES (?,?,?,?,?,?,?,?,0)""", rows)
    recount |= _credit_recount_pairs(conn, events)         # and the ones replacing them
    if _has_table(conn, "d1_reproject"):
        conn.executemany("INSERT OR IGNORE INTO d1_reproject (kind, id) VALUES (?, ?)",
                         sorted(recount))
    conn.executemany(
        """INSERT INTO split_checks (event_id, checked_at, outcome) VALUES (?,?,?)
           ON CONFLICT(event_id) DO UPDATE SET checked_at=excluded.checked_at,
                                               outcome=excluded.outcome""", checks)
    conn.commit()


def _credit_recount_pairs(conn, event_ids):
    """('podcast', guid) / ('episode', item) for every side a credit change moves
    sats between: each credit row's guid and item, and the boost row's own. The
    reproject queue recounts each from credited_rows() (and deletes a row nothing
    is left on)."""
    if not event_ids:
        return set()
    ph = ",".join("?" * len(event_ids))
    out = set()
    for g, i in conn.execute(
            f"""SELECT podcast_guid, item_guid FROM boost_credits WHERE event_id IN ({ph})
                UNION SELECT {effective_guid('b')}, b.item_guid FROM boosts b
                WHERE b.event_id IN ({ph})""", list(event_ids) * 2):
        if g:
            out.add(("podcast", g))
        if i:
            out.add(("episode", i))
    return out


CREDIT_AGGREGATES_KEY = "credit_aggregates_queued"


def queue_credit_recount_once(conn):
    """The day aggregates start counting through credits, every guid an existing
    credit names has to be recounted once; credits written after that queue their
    own. Recorded in `meta` so it happens exactly once."""
    if get_meta(conn, CREDIT_AGGREGATES_KEY):
        return 0
    events = [r[0] for r in conn.execute("SELECT DISTINCT event_id FROM boost_credits")]
    pairs = set()
    for i in range(0, len(events), 400):
        pairs |= _credit_recount_pairs(conn, events[i:i + 400])
    if _has_table(conn, "d1_reproject"):
        conn.executemany("INSERT OR IGNORE INTO d1_reproject (kind, id) VALUES (?, ?)", sorted(pairs))
    set_meta(conn, CREDIT_AGGREGATES_KEY, str(int(time.time())))
    conn.commit()
    return len(pairs)


def drop_credits(conn, event_ids):
    """Remove the credits of boosts that became excluded or duplicates, here and,
    through the reproject queue, in D1."""
    recount = _credit_recount_pairs(conn, event_ids)
    conn.executemany("DELETE FROM boost_credits WHERE event_id=?", [(e,) for e in event_ids])
    if _has_table(conn, "d1_reproject"):
        conn.executemany("INSERT OR IGNORE INTO d1_reproject (kind, id) VALUES ('credit', ?)",
                         [(e,) for e in event_ids])
        conn.executemany("INSERT OR IGNORE INTO d1_reproject (kind, id) VALUES (?, ?)",
                         sorted(recount))
    conn.commit()


def reproject_queue(conn):
    """What D1 has to be told about that no new boost will tell it — see the
    d1_reproject table comment. {kind: [id, …]}."""
    if not _has_table(conn, "d1_reproject"):
        return {}
    out = {}
    for r in conn.execute("SELECT kind, id FROM d1_reproject").fetchall():
        out.setdefault(r["kind"], []).append(r["id"])
    return out


def clear_reproject_queue(conn, pairs):
    conn.executemany("DELETE FROM d1_reproject WHERE kind=? AND id=?", list(pairs))
    conn.commit()


# ── scan cursors ──────────────────────────────────────────────────────────────
def get_scan_state(conn, relay):
    row = conn.execute("SELECT * FROM scan_state WHERE relay=?", (relay,)).fetchone()
    return dict(row) if row else None


def note_relay_timeout(conn, relay, now):
    """One more consecutive outbox run on which this relay's handshake timed
    out. `timeouts` is the count the parking rule reads; `last_timeout` is when
    a parked relay gets its next look."""
    conn.execute(
        """INSERT INTO scan_state (relay, timeouts, last_timeout) VALUES (?, 1, ?)
           ON CONFLICT(relay) DO UPDATE SET
             timeouts = scan_state.timeouts + 1, last_timeout = excluded.last_timeout""",
        (relay, now))


def clear_relay_timeouts(conn, relay):
    """The relay answered a handshake this run: the streak is over."""
    conn.execute("UPDATE scan_state SET timeouts = 0 WHERE relay = ? AND timeouts > 0",
                 (relay,))


def relay_parked(state, now, after, days):
    """True when a relay has timed out on `after` or more consecutive runs and
    its latest timeout is under `days` old — it is skipped until then, when it
    gets one probe: a success clears the streak, another timeout re-parks it
    for another `days`. A relay that once answered and has gone dark stays a
    weekly probe forever, which is the cost of a name that might come back."""
    if not state or (state.get("timeouts") or 0) < after:
        return False
    return now - (state.get("last_timeout") or 0) < days * 86400


def set_backfill_cursor(conn, relay, cursor, backfilled_to):
    conn.execute(
        """INSERT INTO scan_state (relay, backfill_cursor, backfilled_to)
           VALUES (?, ?, ?)
           ON CONFLICT(relay) DO UPDATE SET
             backfill_cursor=excluded.backfill_cursor,
             backfilled_to=MIN(COALESCE(scan_state.backfilled_to, excluded.backfilled_to),
                               excluded.backfilled_to)""",
        (relay, cursor, backfilled_to))
    conn.commit()


def set_last_incremental(conn, relay, newest):
    conn.execute(
        """INSERT INTO scan_state (relay, last_incremental) VALUES (?, ?)
           ON CONFLICT(relay) DO UPDATE SET
             last_incremental=MAX(COALESCE(scan_state.last_incremental, 0), excluded.last_incremental)""",
        (relay, newest))
    conn.commit()


# ── the publish gate ──────────────────────────────────────────────────────────
# The incremental cycle exports and pushes only when the index CHANGED, and this
# is how it knows. A digest over every published column of every published
# table: `export --per-show` records it (EXPORT_FP_KEY), `push` records that the
# recorded export reached the VPS (PUSHED_FP_KEY), and `publish-due` compares
# the live digest with both. See run-incremental.sh for the block it gates.
#
# ⚠️ CONTENT, NOT BOOKKEEPING. The skipped columns are the ones that record
# that we LOOKED rather than what we found (the refresh gates — checked_at and
# friends — and event_at/resolved_at), the raw blobs nothing publishes, and
# `updated_at`, which is redundant with the content it stamps (upsert_show bumps
# it on an identical re-upsert). A look that found nothing new must not cost a
# re-export, or the gate is worth nothing. A new content column is covered
# automatically, and so is a schema change (the column list is hashed); a new
# look-timestamp has to be added here or every sweep that stamps it re-exports
# the world — the failure is loud in `Consumed`, not silent.
FINGERPRINT_TABLES = ("boosts", "episodes", "shows", "profiles", "podroll",
                      "publishers", "publisher_albums", "guid_aliases", "excluded_ids")
FINGERPRINT_SKIP = frozenset({"raw_json", "r_urls", "paid_at", "updated_at", "checked_at",
                              "duration_checked_at", "podroll_checked_at",
                              "event_at", "resolved_at"})
EXPORT_FP_KEY = "export_fingerprint"    # meta: the index the shards on disk were built from
PUSHED_FP_KEY = "pushed_fingerprint"    # meta: the EXPORT_FP_KEY value the VPS last received


def content_fingerprint(conn):
    """sha256 hex over the published content of the index; ~0.5s on 40k boosts.

    Rows are read in rowid order and hashed as tuples — NOT `repr(row)`, which
    on a sqlite3.Row is an object address and would differ on every call."""
    import hashlib
    h = hashlib.sha256()
    for table in FINGERPRINT_TABLES:
        if not _has_table(conn, table):
            continue
        cols = [r[1] for r in conn.execute(f"PRAGMA table_info({table})")
                if r[1] not in FINGERPRINT_SKIP]
        h.update(f"{table}:{','.join(cols)}\n".encode())
        for row in conn.execute(f"SELECT {', '.join(cols)} FROM {table} ORDER BY rowid"):
            h.update(repr(tuple(row)).encode())
            h.update(b"\n")
    return h.hexdigest()


def get_meta(conn, key, default=None):
    row = conn.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
    return row[0] if row else default


def set_meta(conn, key, value):
    conn.execute("INSERT INTO meta (key, value) VALUES (?, ?) "
                 "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                 (key, str(value)))
    conn.commit()


# ── stats ─────────────────────────────────────────────────────────────────────
def stats(conn):
    """Every figure here is published — meta.json, the manifest totals and the
    /about stat strip all read it — so every one of them is net of exclusions.
    `nx` is the flag test; the metadata-cache counts subtract excluded rows the
    same way, since "excluded from all feeds and stats" means the counts too."""
    def one(q):
        return conn.execute(q).fetchone()[0]
    nx = not_excluded("")
    return {
        "boosts":          one(f"SELECT COUNT(*) FROM boosts WHERE {nx}"),
        "distinct_shows":  one("SELECT COUNT(DISTINCT COALESCE(canonical_guid, podcast_guid)) "
                               f"FROM boosts WHERE podcast_guid IS NOT NULL AND {nx}"),
        "distinct_eps":    one("SELECT COUNT(DISTINCT item_guid) FROM boosts "
                               f"WHERE item_guid IS NOT NULL AND {nx}"),
        "distinct_boosters": one(f"SELECT COUNT(DISTINCT booster_pubkey) FROM boosts WHERE {nx}"),
        "total_sats":      one(f"SELECT COALESCE(SUM(sats),0) FROM boosts WHERE {nx}"),
        # Shows that have boosts AND metadata. Filtered rather than a bare
        # COUNT(*) because `shows` also caches podroll targets nobody has boosted;
        # those must not inflate a number the website prints. Reads the boosts
        # table directly so it self-corrects when a podroll target later gets one.
        # `IN (subquery)`, NOT a correlated EXISTS: the effective guid is a
        # COALESCE, so no index can serve it and EXISTS re-scans all 22k boosts
        # once per show — 6.2s versus 0.02s here, on a function the exporter calls.
        "shows_enriched":  one(f"SELECT COUNT(*) FROM shows WHERE podcast_guid IN "
                               f"(SELECT DISTINCT {effective_guid('')} FROM boosts "
                               f" WHERE podcast_guid IS NOT NULL AND {nx})"),
        "eps_enriched":    one("SELECT COUNT(*) FROM episodes e WHERE NOT EXISTS "
                               "(SELECT 1 FROM excluded_ids x "
                               " WHERE x.kind IN ('show','episode') "
                               "   AND x.id IN (e.item_guid, e.podcast_guid))"),
        "profiles":        one("SELECT COUNT(*) FROM profiles p WHERE NOT EXISTS "
                               "(SELECT 1 FROM excluded_ids x "
                               " WHERE x.kind='booster' AND x.id = p.pubkey)"),
        # Same edge filter as podroll_rows, minus its metadata join — these are
        # counts, and re-running that query's boosts CTE twice per export to get
        # two integers is the expensive way to agree with it.
        "podroll_edges":   one(f"SELECT COUNT(*) FROM {_PODROLL_FILTERED}"),
        "podroll_shows":   one(f"SELECT COUNT(DISTINCT p.source_guid) FROM {_PODROLL_FILTERED}"),
        # Publisher tier, net of exclusions the same way (see _publisher_ok).
        "publishers":      one(f"SELECT COUNT(*) FROM publishers p WHERE {_publisher_ok('p')}"),
        "publisher_shows": one(f"SELECT COUNT(*) FROM shows s WHERE s.publisher_guid IS NOT NULL "
                               f"AND NOT {show_excluded('s.podcast_guid', 's.feed_url')}"),
        "earliest":        one(f"SELECT MIN(created_at) FROM boosts WHERE {nx}"),
        "latest":          one(f"SELECT MAX(created_at) FROM boosts WHERE {nx}"),
    }

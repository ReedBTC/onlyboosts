#!/usr/bin/env python3
"""Sync the box SQLite (Tier 0 source of truth) into the Cloudflare D1 projection.

Two modes:
  --emit-sql <file>   Write a full-load SQL file (schema-compatible INSERTs +
                      precomputed aggregates + FTS rows). Use it to seed a LOCAL
                      D1 for dev, or to do the first REMOTE load:
                        wrangler d1 execute onlyboosts --local  --file=seed.sql
                        wrangler d1 execute onlyboosts --remote --file=seed.sql
  --remote            Push directly to the D1 HTTP query API using a scoped CF
                      token (systemd-safe; for the recurring collector step).
                      Delta by default (only event_ids new since last sync);
                      --full recomputes everything.

D1 is a derived, disposable projection — a full re-emit rebuilds it from scratch,
so drift can never accumulate. Between full loads the delta path keeps it honest
in two directions: new boosts (the `d1_boosts_synced` marker) and changed
metadata (the `meta_synced_at` watermark) — see build_meta_drift_sql.
"""

import argparse
import hashlib
import math
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "shared"))
import db                                                        # noqa: E402
from nostr_utils import load_config                             # noqa: E402

DB_PATH = str(HERE / "data" / "onlyboosts.db")
CREDENTIALS = "/home/reed/.config/nostr-bots/credentials.env"


def q(v):
    """SQLite literal: a string with single quotes doubled, a number, or NULL
    for None. A bool is 1/0 (str(True) is an identifier to SQLite), inf and
    NaN are NULL (no literal spells them), and a string loses its NULs and
    lone surrogates: any of those failed the batch, and a failed batch is
    retried on every tick forever (2026-12-10)."""
    if v is None:
        return "NULL"
    if isinstance(v, bool):
        return "1" if v else "0"
    if isinstance(v, int):
        return str(v)
    if isinstance(v, float):
        return repr(v) if math.isfinite(v) else "NULL"
    v = str(v).replace("\x00", "").encode("utf-8", "replace").decode("utf-8")
    return "'" + v.replace("'", "''") + "'"


# D1 refuses a statement over 100 KB, and a refused statement fails its batch,
# which is retried on every tick forever. db.py's ingest guard keeps every row
# well under it; this is the net behind that guard, not the guard.
D1_STATEMENT_MAX = 100_000


def _fit(stmts):
    """`stmts` less any one D1 would refuse for size, each skipped loudly."""
    out = []
    for st in stmts:
        n = len(st.encode("utf-8", "replace"))
        if n > D1_STATEMENT_MAX - 1_000:
            print(f"[error] D1: skipped a {n:,}-byte statement (over the 100 KB limit): {st[:120]!r}")
            continue
        out.append(st)
    return out


# ── projection builders (return list of SQL statements) ───────────────────────
def _boost_rows(conn):
    # Project the CANONICAL guid as podcast_guid so D1 (and the show pages'
    # GROUP BY podcast_guid) see de-fragmented shows, not the as-signed phantoms.
    eg = db.effective_guid("")
    rows = conn.execute(
        f"""SELECT event_id, booster_pubkey, booster_npub, created_at, sats, amount_source,
                  {eg} AS podcast_guid, {db.as_signed_guid("")} AS as_signed_guid,
                  item_guid, item_url, client, client_id, client_via, message
           FROM boosts WHERE {db.not_excluded('')}""").fetchall()
    for r in rows:
        yield r


def build_podroll_sql(conn):
    """Replace the whole podroll projection.

    Always a full replace, never a delta, and it is NOT part of the boost delta
    path: podroll changes when a publisher edits their feed, which is unrelated to
    any boost arriving. The collector's weekly podroll pass is what moves it, so
    that pass pushes it — a few hundred rows in one batch. Wholesale replacement
    is also what makes a *removed* recommendation actually disappear.
    """
    out = ["DELETE FROM podroll;"]
    for r in db.podroll_rows(conn):
        # Our resolved title wins over the remoteItem's own `title` attribute —
        # same rule as the JSON shards (the attribute is a hint in someone else's
        # feed and goes stale). Same for medium.
        t_title = r["tgt_title"] or r["target_title"]
        out.append(
            "INSERT INTO podroll (source_guid,position,target_guid,target_url,"
            "source_title,source_image,source_artwork,source_medium,source_author,source_linked,"
            "target_title,target_image,target_artwork,target_medium,target_author,target_linked"
            ") VALUES ("
            f"{q(r['source_guid'])},{q(r['position'])},{q(r['target_guid'])},"
            f"{q(r['tgt_feed'] or r['target_url'])},"
            f"{q(r['src_title'])},{q(r['src_img'])},{q(r['src_art2'])},{q(r['src_medium'])},"
            f"{q(r['src_author'])},{q(1 if (r['src_boosted'] and r['src_title']) else 0)},"
            f"{q(t_title)},{q(r['tgt_img'])},{q(r['tgt_art2'])},"
            f"{q(r['tgt_medium'] or r['target_medium'])},{q(r['tgt_author'])},"
            f"{q(1 if (r['tgt_boosted'] and t_title) else 0)});")
    return out


def build_publishers_sql(conn):
    """Replace the publisher projection (both tables) wholesale — the podroll
    rule: it moves when a publisher edits their feed, never when a boost
    arrives, so the collector's `publishers` pass is what pushes it. Album
    display fields are denormalized onto the edge for podroll's reason: a join
    to `podcasts` only answers for albums that have boosts, and most of a
    publisher's catalogue doesn't. Our resolved title/medium win over the
    remoteItem's own attributes — hints in someone else's feed go stale."""
    out = ["DELETE FROM publishers;", "DELETE FROM publisher_albums;",
           "DELETE FROM publishers_fts;"]
    for r in db.publisher_rows(conn):
        out.append(
            "INSERT INTO publishers (publisher_guid,feed_url,title,image,artwork,"
            "description,show_count) VALUES ("
            f"{q(r['publisher_guid'])},{q(r['feed_url'])},{q(r['title'])},"
            f"{q(r['image'])},{q(r['artwork'])},{q(r['description'])},{q(r['show_count'])});")
        if r["title"]:
            # An artist name is what the front-door search is typed for most.
            out.append("INSERT INTO publishers_fts (publisher_guid,title) VALUES ("
                       f"{q(r['publisher_guid'])},{q(r['title'])});")
    for r in db.publisher_album_rows(conn):
        title = r["alb_title"] or r["album_title"]
        out.append(
            "INSERT INTO publisher_albums (publisher_guid,position,album_guid,album_url,"
            "album_title,album_image,album_artwork,album_medium,album_author,album_linked"
            ") VALUES ("
            f"{q(r['publisher_guid'])},{q(r['position'])},{q(r['album_guid'])},"
            f"{q(r['alb_feed'] or r['album_url'])},{q(title)},{q(r['alb_img'])},"
            f"{q(r['alb_art2'])},{q(r['alb_medium'] or r['album_medium'])},"
            f"{q(r['alb_author'])},{q(1 if (r['alb_boosted'] and title) else 0)});")
    return out


def build_similar_sql(conn):
    """Replace the show-similarity projection wholesale — the podroll rule
    again: it is recomputed whole on the daily run (similar.py) and a show
    that dropped out of a neighbour list has to actually disappear. ~12k rows,
    so they go as multi-row INSERTs (SIMILAR_PER_STMT rows per statement)
    rather than one statement per row; at BATCH statements per request that
    is a dozen API calls, not a hundred and twenty."""
    out = ["DELETE FROM show_similar;"]
    rows = db.similar_rows(conn)
    for i in range(0, len(rows), SIMILAR_PER_STMT):
        vals = ",".join(
            f"({q(r['podcast_guid'])},{q(r['other_guid'])},{q(r['score'])},"
            f"{q(r['shared_boosters'])},{q(r['rank'])})"
            for r in rows[i:i + SIMILAR_PER_STMT])
        out.append("INSERT INTO show_similar (podcast_guid,other_guid,score,"
                   f"shared_boosters,rank) VALUES {vals};")
    # song_similar rides the same push, replaced the same way.
    out.append("DELETE FROM song_similar;")
    rows = db.song_similar_rows(conn)
    for i in range(0, len(rows), SIMILAR_PER_STMT):
        vals = ",".join("(" + ",".join(q(r[c]) for c in db.SONG_SIMILAR_COLS) + ")"
                        for r in rows[i:i + SIMILAR_PER_STMT])
        out.append(f"INSERT INTO song_similar ({','.join(db.SONG_SIMILAR_COLS)}) VALUES {vals};")
    return out


SIMILAR_PER_STMT = 50
PLAYLIST_ROWS_PER_STMT = 40
PLAYLIST_COLS = ("playlist_guid", "feed_url", "title", "description", "author", "image",
                 "link", "source", "source_page", "owner_pubkey", "value_json",
                 "song_count", "updated", "fetched_at", "gone", "source_feed", "language",
                 "in_pi", "pi_checked_at", "changed_at", "non_music")
PLAYLIST_ITEM_COLS = ("playlist_guid", "position", "feed_guid", "item_guid", "feed_url",
                      "medium", "item_title", "item_image", "album_title", "author",
                      "enclosure_url", "duration", "resolved", "section", "section_purpose")


def build_playlists_sql(conn):
    """[(playlist_guid, d1_hash or None, [statements], song rows)] for every playlist whose
    D1 copy is out of date — the rest are left alone, so a quiet day writes
    nothing. Each group replaces one playlist whole: its row, then its songs
    (display fields included, so a song resolved since the last push changes the
    hash). A playlist now on the exclusion list is deleted there (hash None)."""
    import json as _json
    groups, live = [], set()
    for p in db.playlist_rows(conn):
        guid = p["playlist_guid"]
        live.add(guid)
        row = [p[c] for c in PLAYLIST_COLS]
        items = [[r[c] for c in PLAYLIST_ITEM_COLS] for r in db.playlist_item_rows(conn, guid)]
        h = hashlib.sha256(_json.dumps([row, items], default=str).encode()).hexdigest()
        if h == p["d1_hash"]:
            continue
        out = [f"DELETE FROM playlist_items WHERE playlist_guid={q(guid)};",
               f"INSERT OR REPLACE INTO playlists ({','.join(PLAYLIST_COLS)}) VALUES "
               f"({','.join(q(v) for v in row)});"]
        for i in range(0, len(items), PLAYLIST_ROWS_PER_STMT):
            vals = ",".join("(" + ",".join(q(v) for v in it) + ")"
                            for it in items[i:i + PLAYLIST_ROWS_PER_STMT])
            out.append(f"INSERT INTO playlist_items ({','.join(PLAYLIST_ITEM_COLS)}) "
                       f"VALUES {vals};")
        groups.append((guid, h, out, len(items)))
    for (guid,) in conn.execute("SELECT playlist_guid FROM playlists WHERE d1_hash IS NOT NULL"):
        if guid not in live:
            groups.append((guid, None, [f"DELETE FROM playlist_items WHERE playlist_guid={q(guid)};",
                                        f"DELETE FROM playlists WHERE playlist_guid={q(guid)};"], 0))
    return groups
WINDOW_ROWS_PER_STMT = 50
WINDOW_COLS = {
    "podcast_windows": ("podcast_guid", "boost_count", "total_sats", "booster_count",
                        "episode_count", "latest_ts"),
    "episode_windows": ("item_guid", "b_podcast_guid", "boost_count", "total_sats",
                        "booster_count", "latest_ts"),
    "playlist_windows": ("playlist_guid", "boost_count", "total_sats", "booster_count",
                         "boosted_songs", "latest_ts"),
}


def build_windows_sql(current, pushed):
    """(statements, upserts, deletes): what D1 needs to match `current`, given
    it holds `pushed` (both db.window_rows-shaped). Only changed rows move."""
    upserts = {k: f for k, f in current.items() if pushed.get(k) != f}
    deletes = [k for k in pushed if k not in current]
    out = []
    for tbl, cols in WINDOW_COLS.items():
        rows = [(r, key, f) for (t, r, key), f in sorted(upserts.items()) if t == tbl]
        for i in range(0, len(rows), WINDOW_ROWS_PER_STMT):
            vals = ",".join("(" + ",".join(q(v) for v in (r, key, *f)) + ")"
                            for r, key, f in rows[i:i + WINDOW_ROWS_PER_STMT])
            out.append(f"INSERT OR REPLACE INTO {tbl} (range,{','.join(cols)}) VALUES {vals};")
        gone = sorted((r, key) for t, r, key in deletes if t == tbl)
        for i in range(0, len(gone), WINDOW_ROWS_PER_STMT):
            chunk = gone[i:i + WINDOW_ROWS_PER_STMT]
            cond = " OR ".join(f"(range={q(r)} AND {cols[0]}={q(key)})" for r, key in chunk)
            out.append(f"DELETE FROM {tbl} WHERE {cond};")
    return out, upserts, deletes


def build_full_sql(conn):
    """Full-load statements: wipe the projection tables and repopulate."""
    out = []
    out.append("PRAGMA foreign_keys=OFF;")
    for t in ("boosts", "podcasts", "episodes", "profiles", "meta",
              "boosts_fts", "podcasts_fts", "episodes_fts", "show_similar"):
        out.append(f"DELETE FROM {t};")

    # boosts + FTS
    for r in _boost_rows(conn):
        out.append(
            "INSERT INTO boosts (event_id,booster_pubkey,booster_npub,created_at,sats,"
            "amount_source,podcast_guid,as_signed_guid,item_guid,item_url,client,client_id,client_via,"
            "message) VALUES ("
            f"{q(r['event_id'])},{q(r['booster_pubkey'])},{q(r['booster_npub'])},{q(r['created_at'])},"
            f"{q(r['sats'])},{q(r['amount_source'])},{q(r['podcast_guid'])},{q(r['as_signed_guid'])},"
            f"{q(r['item_guid'])},{q(r['item_url'])},{q(r['client'])},"
            f"{q(r['client_id'])},{q(r['client_via'])},{q(r['message'])});")
        if r["message"]:
            out.append("INSERT INTO boosts_fts (event_id,message) VALUES ("
                       f"{q(r['event_id'])},{q(r['message'])});")

    # podcasts (aggregates joined with show metadata)
    # Counted through db.credited_rows(): a split boost once per credited side.
    for a in conn.execute(f"""
        SELECT b.podcast_guid AS guid,
               COUNT(DISTINCT b.event_id) AS boost_count, COALESCE(SUM(b.sats),0) AS total_sats,
               COUNT(DISTINCT b.booster_pubkey) AS booster_count,
               COUNT(DISTINCT b.item_guid) AS episode_count,
               MAX(b.created_at) AS latest_ts, MIN(b.created_at) AS first_boost_ts,
               s.title, s.image, s.artwork, s.feed_url, s.medium, s.author, s.language,
               s.publisher_guid, s.description, s.newest_item_ts, s.track_count
        FROM {db.credited_rows()} b LEFT JOIN shows s ON s.podcast_guid=b.podcast_guid
        WHERE b.podcast_guid IS NOT NULL AND {db.not_playlist('b.podcast_guid')}
        GROUP BY b.podcast_guid""").fetchall():
        # `artwork` is the second-chance art URL (<itunes:image> when it differs
        # from <image>); the show page falls back to it when `image` 404s. The
        # remote D1 `podcasts.artwork` column shipped out-of-band (ALTER + backfill),
        # so it's projected here and in the --remote-delta path below.
        out.append(
            "INSERT INTO podcasts (podcast_guid,title,image,artwork,feed_url,medium,author,language,"
            "publisher_guid,description,newest_item_ts,track_count,boost_count,total_sats,booster_count,episode_count,"
            "latest_ts,first_boost_ts) VALUES ("
            f"{q(a['guid'])},{q(a['title'])},{q(a['image'])},{q(a['artwork'])},{q(a['feed_url'])},"
            f"{q(a['medium'])},{q(a['author'])},{q(a['language'])},{q(a['publisher_guid'])},"
            f"{q(a['description'])},{q(a['newest_item_ts'])},{q(a['track_count'])},{q(a['boost_count'])},{q(a['total_sats'])},"
            f"{q(a['booster_count'])},{q(a['episode_count'])},{q(a['latest_ts'])},"
            f"{q(a['first_boost_ts'])});")
        if a["title"] or a["author"] or a["description"]:
            out.append("INSERT INTO podcasts_fts (podcast_guid,title,author,description) VALUES ("
                       f"{q(a['guid'])},{q(a['title'])},{q(a['author'])},{q(a['description'])});")

    # episodes (metadata + per-episode aggregates). The aggregate subquery is an
    # INNER join, so filtering it is also what drops an excluded episode entirely:
    # with no surviving boost it produces no row to join to.
    for e in conn.execute(f"""
        SELECT e.item_guid, e.podcast_guid, e.title, e.image, e.published,
               e.duration, e.episode_number, e.enclosure_url, e.description,
               s.title AS show_title,
               agg.boost_count, agg.total_sats, agg.booster_count, agg.latest_ts,
               agg.first_boost_ts
        FROM episodes e
        JOIN (SELECT item_guid, COUNT(DISTINCT event_id) boost_count, COALESCE(SUM(sats),0) total_sats,
                     COUNT(DISTINCT booster_pubkey) booster_count, MAX(created_at) latest_ts,
                     MIN(created_at) first_boost_ts
              FROM {db.credited_rows()} WHERE item_guid IS NOT NULL
              GROUP BY item_guid) agg
          ON agg.item_guid = e.item_guid
        LEFT JOIN shows s ON s.podcast_guid = e.podcast_guid""").fetchall():
        out.append(
            "INSERT INTO episodes (item_guid,podcast_guid,title,image,published,"
            "duration,episode_number,enclosure_url,description,boost_count,total_sats,"
            "booster_count,latest_ts,first_boost_ts) VALUES ("
            f"{q(e['item_guid'])},{q(e['podcast_guid'])},{q(e['title'])},{q(e['image'])},"
            f"{q(e['published'])},{q(e['duration'])},{q(e['episode_number'])},"
            f"{q(e['enclosure_url'])},{q(e['description'])},{q(e['boost_count'])},{q(e['total_sats'])},"
            f"{q(e['booster_count'])},{q(e['latest_ts'])},{q(e['first_boost_ts'])});")
        if e["title"] or e["show_title"] or e["description"]:
            out.append("INSERT INTO episodes_fts (item_guid,title,show,description) VALUES ("
                       f"{q(e['item_guid'])},{q(e['title'])},{q(e['show_title'])},{q(e['description'])});")

    # profiles (excluded boosters lose their identity row here as in the shards)
    for p in conn.execute(
        f"SELECT {PROFILE_COLS} FROM profiles p "
        "WHERE NOT EXISTS (SELECT 1 FROM excluded_ids x "
        "                  WHERE x.kind='booster' AND x.id = p.pubkey)").fetchall():
        out.extend(_profile_upsert_sql(p, verb="INSERT"))

    out.extend(build_podroll_sql(conn))
    out.extend(build_publishers_sql(conn))
    out.extend(build_similar_sql(conn))    # show_similar and song_similar, each emptied first
    out.extend(CREDITS_DDL)
    out.append("DELETE FROM boost_credits;")
    out.extend(_credit_insert_sql(c) for c in conn.execute(
        f"""SELECT c.* FROM boost_credits c JOIN boosts b ON b.event_id = c.event_id
            WHERE {db.not_excluded('b')}""").fetchall())

    s = db.stats(conn)
    for k, v in {"generated_at": int(time.time()), "boosts": s["boosts"],
                 "total_sats": s["total_sats"], "distinct_shows": s["distinct_shows"],
                 "distinct_boosters": s["distinct_boosters"]}.items():
        out.append(f"INSERT INTO meta (key,value) VALUES ({q(k)},{q(v)});")
    return out


# The projected `profiles` column list, in one place. It was restated at five
# sites and a partial edit is a silent NULL rather than an error — the column is
# simply never written and the page renders a blank line. Every path that reads
# or writes a profile row goes through these two names.
PROFILE_COL_LIST = ("pubkey", "name", "display_name", "picture", "nip05",
                    "about", "lud16", "lud06", "website", "banner")
PROFILE_COLS = ",".join(PROFILE_COL_LIST)

# ⚠️ Adding a name here also needs an out-of-band ALTER TABLE on the remote D1
# BEFORE the change ships: `d1/schema.sql` is CREATE TABLE IF NOT EXISTS, so it
# will not add a column to a table that already exists, and a projection naming
# an absent column fails the whole batch — which returns before `_mark_synced`,
# so boosts stop reaching D1 entirely until it is fixed.

# ── single-row upserts (shared by the delta and metadata-drift paths) ─────────
def _podcast_upsert_sql(conn, guid):
    """Re-project one podcasts row (aggregates recomputed from ALL its boosts).

    Returns [] when the show has no publishable boost left — every caller reads
    that as "delete it", which is how an excluded show's D1 row goes away — and
    for a playlist, which is never a show (db.not_playlist).
    """
    if conn.execute("SELECT 1 FROM playlists WHERE playlist_guid=?", (guid,)).fetchone():
        return []
    a = conn.execute(
        f"""SELECT b.podcast_guid AS guid, COUNT(DISTINCT b.event_id) AS boost_count,
                  COALESCE(SUM(b.sats),0) AS total_sats,
                  COUNT(DISTINCT b.booster_pubkey) AS booster_count,
                  COUNT(DISTINCT b.item_guid) AS episode_count,
                  MAX(b.created_at) AS latest_ts, MIN(b.created_at) AS first_boost_ts,
                  s.title, s.image, s.artwork, s.feed_url, s.medium, s.author, s.language,
                  s.publisher_guid, s.description, s.newest_item_ts, s.track_count
           FROM {db.credited_rows(podcast=True)} b LEFT JOIN shows s ON s.podcast_guid=b.podcast_guid
           GROUP BY b.podcast_guid""", (guid, guid)).fetchone()
    if not a:
        return []
    # `artwork` (second-chance art URL) is projected here and in the full load;
    # the remote D1 column exists.
    out = ["INSERT OR REPLACE INTO podcasts (podcast_guid,title,image,artwork,feed_url,medium,author,language,"
           "publisher_guid,description,newest_item_ts,track_count,boost_count,total_sats,booster_count,episode_count,"
           "latest_ts,first_boost_ts) VALUES ("
           f"{q(a['guid'])},{q(a['title'])},{q(a['image'])},{q(a['artwork'])},{q(a['feed_url'])},"
           f"{q(a['medium'])},{q(a['author'])},{q(a['language'])},{q(a['publisher_guid'])},"
           f"{q(a['description'])},{q(a['newest_item_ts'])},{q(a['track_count'])},{q(a['boost_count'])},{q(a['total_sats'])},"
           f"{q(a['booster_count'])},{q(a['episode_count'])},{q(a['latest_ts'])},"
           f"{q(a['first_boost_ts'])});",
           f"DELETE FROM podcasts_fts WHERE podcast_guid={q(guid)};"]
    if a["title"] or a["author"] or a["description"]:
        out.append("INSERT INTO podcasts_fts (podcast_guid,title,author,description) VALUES ("
                   f"{q(guid)},{q(a['title'])},{q(a['author'])},{q(a['description'])});")
    return out


def _episode_upsert_sql(conn, item_guid):
    """Re-project one episodes row, or nothing if the box has no metadata for it
    yet (a boosted item_guid with no `episodes` row is the enrichment gap, not
    something to project as an untitled placeholder).

    Also nothing when every boost on it is excluded. That case can't arise on the
    delta path — the row is there because a new boost landed on it — but it is the
    whole point on the reprojection path, where [] means "delete it".
    """
    e = conn.execute(
        f"""SELECT e.item_guid,e.podcast_guid,e.title,e.image,e.published,e.duration,
                  e.episode_number,e.enclosure_url,e.description, s.title AS show_title,
                  agg.boost_count, agg.total_sats, agg.booster_count, agg.latest_ts,
                  agg.first_boost_ts
           FROM episodes e
           LEFT JOIN shows s ON s.podcast_guid = e.podcast_guid
           LEFT JOIN (SELECT COUNT(DISTINCT event_id) AS boost_count,
                             COALESCE(SUM(sats),0) AS total_sats,
                             COUNT(DISTINCT booster_pubkey) AS booster_count,
                             MAX(created_at) AS latest_ts, MIN(created_at) AS first_boost_ts
                      FROM {db.credited_rows(item=True)}) agg ON 1
           WHERE e.item_guid=?""", (item_guid, item_guid, item_guid)).fetchone()
    if not e or not e["boost_count"]:
        return []
    out = ["INSERT OR REPLACE INTO episodes (item_guid,podcast_guid,title,image,published,"
           "duration,episode_number,enclosure_url,description,boost_count,total_sats,"
           "booster_count,latest_ts,first_boost_ts) VALUES ("
           f"{q(e['item_guid'])},{q(e['podcast_guid'])},{q(e['title'])},{q(e['image'])},"
           f"{q(e['published'])},{q(e['duration'])},{q(e['episode_number'])},"
           f"{q(e['enclosure_url'])},{q(e['description'])},{q(e['boost_count'])},{q(e['total_sats'])},"
           f"{q(e['booster_count'])},{q(e['latest_ts'])},{q(e['first_boost_ts'])});",
           f"DELETE FROM episodes_fts WHERE item_guid={q(e['item_guid'])};"]
    if e["title"] or e["show_title"] or e["description"]:
        out.append("INSERT INTO episodes_fts (item_guid,title,show,description) VALUES ("
                   f"{q(e['item_guid'])},{q(e['title'])},{q(e['show_title'])},{q(e['description'])});")
    return out


def _profile_upsert_sql(p, verb="INSERT OR REPLACE"):
    return [f"{verb} INTO profiles ({PROFILE_COLS}) VALUES ("
            + ",".join(q(p[c]) for c in PROFILE_COL_LIST) + ");"]


# ── delta projection (only what changed since last sync) ──────────────────────
def _boost_insert_sql(r, replace=False):
    """One boost row + its FTS row. OR IGNORE by default — a boost is immutable
    and a re-push must not clobber it. OR REPLACE for a row the EDGE wrote
    first (see build_edge_sql): the collector's parse, guid canonicalization
    and client classification have to land over the provisional row, and the
    FTS row is deleted first because FTS5 has no primary key to replace on."""
    out = []
    if replace:
        out.append(f"DELETE FROM boosts_fts WHERE event_id={q(r['event_id'])};")
    out.append(
        f"INSERT OR {'REPLACE' if replace else 'IGNORE'} INTO boosts (event_id,booster_pubkey,"
        "booster_npub,created_at,sats,amount_source,podcast_guid,as_signed_guid,item_guid,"
        "item_url,client,client_id,client_via,message) VALUES ("
        f"{q(r['event_id'])},{q(r['booster_pubkey'])},{q(r['booster_npub'])},{q(r['created_at'])},"
        f"{q(r['sats'])},{q(r['amount_source'])},{q(r['podcast_guid'])},{q(r['as_signed_guid'])},"
        f"{q(r['item_guid'])},{q(r['item_url'])},{q(r['client'])},"
        f"{q(r['client_id'])},{q(r['client_via'])},{q(r['message'])});")
    if r["message"]:
        out.append("INSERT INTO boosts_fts (event_id,message) VALUES ("
                   f"{q(r['event_id'])},{q(r['message'])});")
    return out


def build_delta_sql(conn, rows, edge_ids=frozenset()):
    """SQL for `rows` (boosts not yet in D1): the new boosts (OR IGNORE, immutable)
    + FTS, plus a recomputed upsert of every podcast/episode they touched (an
    aggregate depends on ALL its boosts, so it's recomputed from the box DB) +
    the boosters' profiles + refreshed meta.

    A row whose event_id is in `edge_ids` — the site wrote it to D1 at the
    moment the note was acked, before this scan saw it — is INSERT OR REPLACEd
    instead, so the collector's version lands over the edge's. The marker row
    that made it an edge id is dropped by build_edge_sql in the same push.

    Returns (statements, podcast_guids, item_guids, skipped) — the caller feeds
    those guid sets to build_meta_drift_sql so a row isn't projected twice in one
    push. `skipped` counts episodes a NEW boost landed on that we still can't
    name; it is reported rather than swallowed (see db.enrichment_gap_size)."""
    out = []
    pods, items, pubs = set(), set(), set()
    for r in rows:
        out.extend(_boost_insert_sql(r, replace=r["event_id"] in edge_ids))
        if r["podcast_guid"]:
            pods.add(r["podcast_guid"])
        if r["item_guid"]:
            items.add(r["item_guid"])
        pubs.add(r["booster_pubkey"])

    for pg in pods:
        out.extend(_podcast_upsert_sql(conn, pg))
    skipped = 0
    for ig in items:
        stmts = _episode_upsert_sql(conn, ig)
        out.extend(stmts)
        skipped += not stmts

    if pubs:
        ph = ",".join("?" * len(pubs))
        for p in conn.execute(
            f"SELECT {PROFILE_COLS} FROM profiles WHERE pubkey IN ({ph})",
                tuple(pubs)).fetchall():
            out.extend(_profile_upsert_sql(p))

    out.extend(_meta_sql(conn))
    return out, pods, items, skipped


# ── the edge-written boosts: `boosts_edge` ───────────────────────────────────
# Since 2026-09-06 the site writes its OWN boosts straight into D1 the moment a
# relay acks the note (`functions/api/v1/boosts/ingest.js`; design record: "The
# Boost Is Indexed At The Edge Before The Collector Sees It" in
# docs/money-paths.md). Every such row is recorded in `boosts_edge`, and the
# collector owes that table two things, both done here on every delta:
#
#   1. REPLACE, NOT IGNORE. The delta's boost insert is OR IGNORE, so for an
#      edge-written row the collector's parse would never land — no guid
#      canonicalization, no client reclassification. A local row whose id is
#      in boosts_edge is INSERT OR REPLACEd (build_delta_sql) and its marker
#      dropped, so the marker means "the edge's version is still in place".
#      If the edge wrote the boost under a guid the collector resolves to a
#      different one, the edge's guid is recounted too, which deletes the
#      title-only stub it made (the upsert-or-delete rule below).
#   2. THE ORPHAN SWEEP. A note no relay the scan reads ever carried has an
#      edge row with no local counterpart; every recount the collector pushes
#      excludes it while the row sits in D1 and in the counts the edge wrote.
#      A marker older than EDGE_ORPHAN_AGE with no local row is deleted with
#      its boost and FTS rows, and its show and episode are recounted from the
#      box — which DELETES a stub with nothing left, the way an excluded
#      show's row goes. The sweep is self-healing in the other direction: a
#      swept note the scan finds later is an ordinary new boost, re-inserted
#      by the next delta.
#
# Three smaller cases fall out of the same walk: a marker whose local row is
# excluded or a duplicate (the reproject queue removes the boost; here the
# marker goes with it, and the recount is repeated, which is free); a marker
# whose local row was already synced (the collector's insert won a race with
# the edge's, or an earlier read of this table failed) — re-pushed as a
# replace so the outcome does not depend on that history; and a marker
# younger than the age with no local row, which is simply left for next tick.
#
# The read of boosts_edge FAILS OPEN: before the first edge boost lands the
# table does not exist and the query answers 400, and a transient CF error
# must not stall the delta. Either way the edge rows are left as written and
# the walk runs on the next cycle.
EDGE_ORPHAN_AGE = 3 * 3600   # the scan's INCREMENTAL_OVERLAP: a note it can see, it has seen by then


def _d1_rows(url, hdr, sql):
    """SELECT against D1. Returns (rows, None) or (None, detail) — the URL and
    token never appear in `detail`."""
    import json
    import urllib.error
    import urllib.request
    req = urllib.request.Request(url, data=json.dumps({"sql": sql}).encode(),
                                 headers=hdr, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            data = json.loads(resp.read())
    except urllib.error.HTTPError as e:
        try:
            return None, json.loads(e.read()).get("errors")
        except Exception:
            return None, f"HTTP {e.code}"
    except Exception as e:
        return None, type(e).__name__
    if not data.get("success"):
        return None, data.get("errors")
    res = data.get("result") or []
    return ((res[0] or {}).get("results") or []) if res else [], None


def _edge_rows(cf):
    """Every boosts_edge row, or [] with a printed reason when it cannot be read."""
    rows, detail = _d1_rows(*cf, "SELECT event_id, ingested_at, podcast_guid, item_guid FROM boosts_edge")
    if rows is None:
        if "no such table" in str(detail):
            return []            # nothing has been ingested at the edge yet
        print(f"[warn] boosts_edge unreadable ({detail}) — edge rows left as written this cycle")
        return []
    return rows


def _local_boost_state(conn, event_id):
    """(exists, published, synced) for one event id in the box DB."""
    r = conn.execute(
        f"""SELECT ({db.not_excluded('b')}) AS published,
                  EXISTS (SELECT 1 FROM d1_boosts_synced d WHERE d.event_id=b.event_id) AS synced
           FROM boosts b WHERE b.event_id=?""", (event_id,)).fetchone()
    if not r:
        return False, False, False
    return True, bool(r["published"]), bool(r["synced"])


def build_edge_sql(conn, edge_rows, delta_rows, now, delta_pods=(), delta_items=()):
    """The boosts_edge walk described above. Statements go BEFORE the delta's in
    the same push (the delta's replace must follow the FTS delete emitted here
    for a re-pushed synced row, and its podcast/episode upserts supersede any
    recount of the same guid emitted here).

    Returns (statements, counts) — counts keyed replaced / repushed / removed /
    orphaned / pending."""
    delta_by_id = {r["event_id"]: r for r in delta_rows}
    counts = {"replaced": 0, "repushed": 0, "removed": 0, "orphaned": 0, "pending": 0}
    out = []
    recount_pods, recount_items = set(), set()

    def drop_boost(eid):
        out.append(f"DELETE FROM boosts WHERE event_id={q(eid)};")
        out.append(f"DELETE FROM boosts_fts WHERE event_id={q(eid)};")

    def drop_marker(eid):
        out.append(f"DELETE FROM boosts_edge WHERE event_id={q(eid)};")

    def recount(e, local=None):
        # The edge counted the boost under the guids the NOTE named; the
        # collector counts it under the canonical ones. Any guid the edge
        # touched that the collector's own upsert will not is recounted here.
        if e.get("podcast_guid") and (not local or e["podcast_guid"] != local["podcast_guid"]):
            recount_pods.add(e["podcast_guid"])
        if e.get("item_guid") and (not local or e["item_guid"] != local["item_guid"]):
            recount_items.add(e["item_guid"])

    for e in edge_rows:
        eid = e["event_id"]
        local = delta_by_id.get(eid)
        if local is not None:                       # duty 1: the delta replaces it
            counts["replaced"] += 1
            drop_marker(eid)
            recount(e, local)
            continue
        exists, published, synced = _local_boost_state(conn, eid)
        if exists and published:
            # Synced already (a race, or a failed earlier read of this table):
            # re-push the collector's row so the edge's never wins by history.
            row = conn.execute(f"{_delta_select()} WHERE b.event_id=?", (eid,)).fetchone()
            out.extend(_boost_insert_sql(row, replace=True))
            counts["repushed"] += 1
            drop_marker(eid)
            recount(e, row)
            continue
        if exists:                                  # excluded or a duplicate
            counts["removed"] += 1
            drop_boost(eid)
            drop_marker(eid)
            recount(e)
            continue
        if now - int(e.get("ingested_at") or 0) < EDGE_ORPHAN_AGE:
            counts["pending"] += 1                  # the scan may still find it
            continue
        counts["orphaned"] += 1                     # duty 2
        drop_boost(eid)
        drop_marker(eid)
        recount(e)

    for g in sorted(recount_pods - set(delta_pods)):
        out.extend(_podcast_upsert_sql(conn, g)
                   or [f"DELETE FROM podcasts WHERE podcast_guid={q(g)};",
                       f"DELETE FROM podcasts_fts WHERE podcast_guid={q(g)};"])
    for i in sorted(recount_items - set(delta_items)):
        out.extend(_episode_upsert_sql(conn, i)
                   or [f"DELETE FROM episodes WHERE item_guid={q(i)};",
                       f"DELETE FROM episodes_fts WHERE item_guid={q(i)};"])
    return out, counts


# ── the split credits: `boost_credits` (split_credit.py) ─────────────────────
# Pushed in a batch of their own AFTER the boost delta has landed, and a failed
# credit batch is a warning, not a failed cycle: the table is new, a remote that
# has not had the schema applied answers 400 to every statement naming it, and
# that must never stop boosts reaching D1. Rows go once (`d1_synced`); a rewrite
# un-syncs them; a dropped boost's credits leave through the 'credit' kind of the
# reproject queue, drained here and nowhere else for the same reason.
# The table creates itself on first push, the way the edge's `boosts_edge` does,
# so the merge is the deploy; d1/schema.sql carries the same DDL for a rebuild.
CREDITS_DDL = [
    "CREATE TABLE IF NOT EXISTS boost_credits (event_id TEXT NOT NULL, role TEXT NOT NULL, "
    "podcast_guid TEXT, item_guid TEXT NOT NULL, sats INTEGER NOT NULL, pct REAL, "
    "method TEXT NOT NULL, PRIMARY KEY (event_id, role));",
    "CREATE INDEX IF NOT EXISTS idx_credits_podcast ON boost_credits(podcast_guid);",
    "CREATE INDEX IF NOT EXISTS idx_credits_item ON boost_credits(item_guid);",
]


def _credit_insert_sql(c):
    return ("INSERT OR REPLACE INTO boost_credits (event_id,role,podcast_guid,item_guid,"
            "sats,pct,method) VALUES ("
            f"{q(c['event_id'])},{q(c['role'])},{q(c['podcast_guid'])},{q(c['item_guid'])},"
            f"{q(c['sats'])},{q(c['pct'])},{q(c['method'])});")


def build_credits_sql(conn, queue):
    """(statements, rows to mark synced, reproject pairs to clear)."""
    out, pairs = list(CREDITS_DDL), []
    for event_id in queue.get("credit", []):
        out.append(f"DELETE FROM boost_credits WHERE event_id={q(event_id)};")
        pairs.append(("credit", event_id))
    rows = conn.execute(
        f"""SELECT c.* FROM boost_credits c JOIN boosts b ON b.event_id = c.event_id
            WHERE c.d1_synced = 0 AND {db.not_excluded('b')}""").fetchall()
    out.extend(_credit_insert_sql(c) for c in rows)
    return out, [(c["event_id"], c["role"], c["checked_at"]) for c in rows], pairs


def push_credits(conn, cf):
    """Push the credit delta; returns a log line, or None when there was nothing."""
    stmts, synced, pairs = build_credits_sql(conn, db.reproject_queue(conn))
    if len(stmts) == len(CREDITS_DDL):
        return None
    stmts = _fit(stmts)
    for i in range(0, len(stmts), 100):
        ok, detail = _d1_exec(*cf, "\n".join(stmts[i:i + 100]))
        if not ok:
            return (f"[warn] split credits not pushed (batch {i // 100}): {detail} "
                    "-- has d1/schema.sql been applied? Boosts are unaffected.")
    conn.executemany("UPDATE boost_credits SET d1_synced=1 "
                     "WHERE event_id=? AND role=? AND checked_at=?", synced)
    conn.commit()
    db.clear_reproject_queue(conn, pairs)
    return f"D1 credits: pushed {len(synced)} split credit row(s), removed {len(pairs)} boost(s)' credits"


# Every collector alias, for the site's /show redirect: a guid merged into
# another (resolve_guids `exact`, 2026-11-27) loses its podcasts row, and an old
# link should land on the show it became. Replaced whole when the set changes.
ALIASES_DDL = ["CREATE TABLE IF NOT EXISTS podcast_aliases (from_guid TEXT PRIMARY KEY, "
               "to_guid TEXT NOT NULL);"]
ALIASES_DIGEST = "d1_aliases_digest"


def alias_pairs(conn):
    """(from_guid, to_guid) for every alias, chains flattened to the end guid."""
    m = dict(conn.execute("SELECT raw_guid, canonical_guid FROM guid_aliases"))
    out = []
    for raw, canon in m.items():
        seen = {raw}
        while canon in m and canon not in seen:
            seen.add(canon)
            canon = m[canon]
        if canon != raw:
            out.append((raw, canon))
    return sorted(out)


def build_aliases_sql(pairs):
    out = list(ALIASES_DDL) + ["DELETE FROM podcast_aliases;"]
    for i in range(0, len(pairs), 100):
        out.append("INSERT INTO podcast_aliases (from_guid,to_guid) VALUES "
                   + ",".join(f"({q(a)},{q(b)})" for a, b in pairs[i:i + 100]) + ";")
    return out


def push_aliases(conn, cf):
    """Replace podcast_aliases when the alias set changed; a log line or None."""
    pairs = alias_pairs(conn)
    digest = hashlib.sha256(repr(pairs).encode()).hexdigest()
    if db.get_meta(conn, ALIASES_DIGEST) == digest:
        return None
    ok, detail = _d1_exec(*cf, "\n".join(_fit(build_aliases_sql(pairs))))
    if not ok:
        return f"[warn] podcast_aliases not pushed: {detail}"
    db.set_meta(conn, ALIASES_DIGEST, digest)
    conn.commit()
    return f"D1 aliases: replaced with {len(pairs)} row(s)"


def build_reproject_sql(conn, queue):
    """SQL for the `d1_reproject` queue — rows the boost delta can't reach.

    The projection is upsert-only and driven by boosts arriving. An exclusion does
    the opposite: a boost has to DISAPPEAR from D1, and the show, episode and
    profile behind it have to be recounted or dropped. `apply_excludes` records
    what moved (in BOTH directions, so un-listing something restores it) and this
    drains it.

    The re-derivation is not a delete: each row is recomputed from the box DB and
    upserted, and only *turns into* a delete when the recompute comes back empty —
    so a show that lost one of fifty episodes keeps its page with corrected totals,
    and a show that lost everything loses its page.

    Returns (statements, pairs) — `pairs` is what to clear once the push succeeds.
    """
    out, pairs = [], []
    for event_id in queue.get("boost", []):
        out.append(f"DELETE FROM boosts WHERE event_id={q(event_id)};")
        out.append(f"DELETE FROM boosts_fts WHERE event_id={q(event_id)};")
        pairs.append(("boost", event_id))
    for guid in queue.get("podcast", []):
        stmts = _podcast_upsert_sql(conn, guid)
        out.extend(stmts or [f"DELETE FROM podcasts WHERE podcast_guid={q(guid)};",
                             f"DELETE FROM podcasts_fts WHERE podcast_guid={q(guid)};"])
        pairs.append(("podcast", guid))
    for item in queue.get("episode", []):
        stmts = _episode_upsert_sql(conn, item)
        out.extend(stmts or [f"DELETE FROM episodes WHERE item_guid={q(item)};",
                             f"DELETE FROM episodes_fts WHERE item_guid={q(item)};"])
        pairs.append(("episode", item))
    for pubkey in queue.get("profile", []):
        p = conn.execute(
            f"""SELECT {PROFILE_COLS} FROM profiles p
               WHERE p.pubkey=? AND NOT EXISTS (SELECT 1 FROM excluded_ids x
                                                WHERE x.kind='booster' AND x.id=p.pubkey)""",
            (pubkey,)).fetchone()
        out.extend(_profile_upsert_sql(p) if p
                   else [f"DELETE FROM profiles WHERE pubkey={q(pubkey)};"])
        pairs.append(("profile", pubkey))
    return out, pairs


def _meta_sql(conn):
    s = db.stats(conn)
    return [f"INSERT OR REPLACE INTO meta (key,value) VALUES ({q(k)},{q(v)});"
            for k, v in {"generated_at": int(time.time()), "boosts": s["boosts"],
                         "total_sats": s["total_sats"], "distinct_shows": s["distinct_shows"],
                         "distinct_boosters": s["distinct_boosters"]}.items()]


# ── metadata drift (box metadata that changed after it was last projected) ────
META_WATERMARK = "meta_synced_at"
META_OVERLAP = 3600   # re-read an hour behind the watermark; upserts are idempotent


def build_meta_drift_sql(conn, since, skip_pods=(), skip_items=()):
    """Re-project rows whose BOX metadata changed since `since` (unix seconds).

    The boost delta only touches a podcast/episode/profile when a NEW boost
    arrives for it. Metadata, though, moves on its own schedule: an episode
    boosted months ago gets enriched by a later Podcast Index pass, a feed
    re-scrape changes a show's art, a booster updates their kind-0. Without this
    pass D1 keeps the stale — or entirely missing — projection until the next
    boost happens to touch that row, which for a dormant show is never.

    Watermarked on the box's own `updated_at` columns, re-read with an hour of
    overlap: a duplicate upsert is free, a missed row is invisible.

    Returns (statements, counts)."""
    out = []
    since = max(0, since - META_OVERLAP)
    counts = {"podcasts": 0, "episodes": 0, "profiles": 0}

    # Only shows that a podcasts row is actually keyed by: the projection joins
    # `shows` on the CANONICAL guid, so an alias's own show row feeds nothing.
    eg = db.effective_guid("b")
    for r in conn.execute(
        f"""SELECT s.podcast_guid FROM shows s
            WHERE s.updated_at IS NOT NULL AND s.updated_at >= ?
              AND {db.not_playlist('s.podcast_guid')}
              AND EXISTS (SELECT 1 FROM {db.credited_rows()} b
                          WHERE b.podcast_guid=s.podcast_guid)""",
            (since,)).fetchall():
        if r["podcast_guid"] in skip_pods:
            continue
        stmts = _podcast_upsert_sql(conn, r["podcast_guid"])
        out.extend(stmts)
        counts["podcasts"] += bool(stmts)

    for r in conn.execute(
        f"""SELECT e.item_guid FROM episodes e
           WHERE e.updated_at IS NOT NULL AND e.updated_at >= ?
             AND EXISTS (SELECT 1 FROM {db.credited_rows()} b
                         WHERE b.item_guid=e.item_guid)""",
            (since,)).fetchall():
        if r["item_guid"] in skip_items:
            continue
        # No skip counter here: this loop selects FROM `episodes`, so the row is
        # there by construction. The skip that matters is in the delta path — a
        # brand-new boost landing on an episode we still can't name.
        stmts = _episode_upsert_sql(conn, r["item_guid"])
        out.extend(stmts)
        counts["episodes"] += bool(stmts)

    for p in conn.execute(
        f"""SELECT {PROFILE_COLS} FROM profiles p
           WHERE updated_at IS NOT NULL AND updated_at >= ?
             AND NOT EXISTS (SELECT 1 FROM excluded_ids x
                             WHERE x.kind='booster' AND x.id = p.pubkey)""",
            (since,)).fetchall():
        out.extend(_profile_upsert_sql(p))
        counts["profiles"] += 1

    return out, counts


# ── which boosts are already in D1 (marker table in the box DB) ───────────────
def _ensure_sync_table(conn):
    conn.execute("CREATE TABLE IF NOT EXISTS d1_boosts_synced (event_id TEXT PRIMARY KEY)")
    conn.commit()


def _delta_select():
    """The boost columns the delta projects, with the show guid CANONICALIZED
    (`canonical_guid` over the as-signed `podcast_guid`). One place, because
    the edge path below has to project the same shape for one event id."""
    eg = db.effective_guid("b")
    return (f"SELECT b.event_id,b.booster_pubkey,b.booster_npub,b.created_at,b.sats,"
            f"b.amount_source,{eg} AS podcast_guid,{db.as_signed_guid('b')} AS as_signed_guid,"
            f"b.item_guid,b.item_url,b.client,"
            f"b.client_id,b.client_via,b.message FROM boosts b")


def _unsynced_boosts(conn):
    return conn.execute(
        f"""{_delta_select()} LEFT JOIN d1_boosts_synced d ON d.event_id=b.event_id
           WHERE d.event_id IS NULL AND {db.not_excluded('b')}""").fetchall()


def _mark_synced(conn, ids):
    conn.executemany("INSERT OR IGNORE INTO d1_boosts_synced (event_id) VALUES (?)",
                     [(i,) for i in ids])
    conn.commit()


def _ensure_state_table(conn):
    conn.execute("CREATE TABLE IF NOT EXISTS d1_sync_state (key TEXT PRIMARY KEY, value INTEGER)")
    conn.commit()


def _get_watermark(conn, key):
    """0 when unset — a fresh box re-projects all metadata once, which is correct."""
    _ensure_state_table(conn)
    r = conn.execute("SELECT value FROM d1_sync_state WHERE key=?", (key,)).fetchone()
    return r[0] if r else 0


def _set_watermark(conn, key, ts):
    _ensure_state_table(conn)
    conn.execute("INSERT OR REPLACE INTO d1_sync_state (key,value) VALUES (?,?)", (key, ts))
    conn.commit()


def cmd_emit_sql(args):
    conn = db.connect(DB_PATH)
    stmts = build_full_sql(conn)
    Path(args.emit_sql).write_text("\n".join(stmts) + "\n")
    print(f"wrote {len(stmts)} statements → {args.emit_sql}")


def _cf(cfg):
    """(url, headers) for the D1 HTTP query API, or None if creds are missing.
    The token lives only in the header — never logged."""
    acct, dbid, token = (cfg.get("CF_ACCOUNT_ID"), cfg.get("CF_D1_DATABASE_ID"),
                         cfg.get("CF_API_TOKEN"))
    if not all([acct, dbid, token]):
        return None
    return (f"https://api.cloudflare.com/client/v4/accounts/{acct}/d1/database/{dbid}/query",
            {"Authorization": f"Bearer {token}", "Content-Type": "application/json"})


def _d1_exec(url, hdr, sql):
    """POST one SQL chunk to D1. Returns (ok, detail). Errors surface CF's own
    message (no secrets) — the URL/token are never included."""
    import json
    import urllib.error
    import urllib.request
    req = urllib.request.Request(url, data=json.dumps({"sql": sql}).encode(),
                                 headers=hdr, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            data = json.loads(resp.read())
            return bool(data.get("success")), data.get("errors") or data.get("messages")
    except urllib.error.HTTPError as e:
        try:
            return False, json.loads(e.read()).get("errors")
        except Exception:
            return False, f"HTTP {e.code}"
    except Exception as e:
        return False, type(e).__name__


def cmd_apply_schema(args):
    cf = _cf(load_config(CREDENTIALS))
    if not cf:
        print("[error] CF_ACCOUNT_ID / CF_D1_DATABASE_ID / CF_API_TOKEN missing from credentials.env")
        return
    schema = (HERE / "d1" / "schema.sql").read_text()
    ok, detail = _d1_exec(*cf, schema)
    print("schema applied to remote D1" if ok else f"[error] schema apply failed: {detail}")


def cmd_remote(args):
    cf = _cf(load_config(CREDENTIALS))
    if not cf:
        print("[error] CF_ACCOUNT_ID / CF_D1_DATABASE_ID / CF_API_TOKEN missing from credentials.env")
        return
    conn = db.connect(DB_PATH)
    started = int(time.time())
    stmts = build_full_sql(conn)
    BATCH = 100
    sent = 0
    stmts = _fit(stmts)
    for i in range(0, len(stmts), BATCH):
        ok, detail = _d1_exec(*cf, "\n".join(stmts[i:i + BATCH]))
        if not ok:
            print(f"[error] batch {i // BATCH} failed: {detail}")
            return
        sent += len(stmts[i:i + BATCH])
        if (i // BATCH) % 50 == 0:
            print(f"  …{sent}/{len(stmts)} statements", flush=True)
    _ensure_sync_table(conn)
    # Excluded boosts are marked synced too: they are absent from the load, and the
    # marker is what keeps the next delta from re-adding them. apply_excludes
    # un-marks any that come off the list.
    _mark_synced(conn, [r["event_id"] for r in conn.execute("SELECT event_id FROM boosts").fetchall()])
    conn.execute("UPDATE boost_credits SET d1_synced=1")
    # Everything is projected as of `started`, so the drift pass starts from here.
    _set_watermark(conn, META_WATERMARK, started)
    # A full load already reflects the exclusion list; a queued re-derivation of it
    # would be a no-op at best and a stale delete at worst.
    db.clear_reproject_queue(conn, [(k, i) for k, ids in db.reproject_queue(conn).items()
                                    for i in ids])
    print(f"pushed {sent} statements to D1 (remote, full load); marked all boosts synced")


def cmd_remote_delta(args):
    cf = _cf(load_config(CREDENTIALS))
    if not cf:
        print("[error] CF_ACCOUNT_ID / CF_D1_DATABASE_ID / CF_API_TOKEN missing from credentials.env")
        return
    conn = db.connect(DB_PATH)
    _ensure_sync_table(conn)
    started = int(time.time())
    rows = _unsynced_boosts(conn)

    # Exclusions FIRST, so a delete never lands after the re-insert that undoes it
    # on an exclude→un-exclude round trip inside one cycle. Its recomputed
    # podcast/episode rows are superseded by the delta's own recompute below, which
    # reads the same box DB — duplicating an upsert is free, dropping one isn't.
    reproj, reproj_pairs = build_reproject_sql(conn, db.reproject_queue(conn))
    stmts, pods, items, skipped = (list(reproj), set(), set(), 0)
    # The edge-written rows (see the boosts_edge section): read once, replace
    # the ones the scan has since found, sweep the ones it never will. Their
    # statements sit between the exclusions and the delta on purpose — the
    # delta's replace follows the FTS delete, and its upserts win over any
    # recount of the same guid.
    edge = _edge_rows(cf)
    delta = []
    if rows:
        delta, pods, items, skipped = build_delta_sql(conn, rows, {e["event_id"] for e in edge})
    edge_stmts, edge_counts = build_edge_sql(conn, edge, rows, started, pods, items)
    stmts += edge_stmts
    stmts += delta
    # Shows emptied by guid re-keying: the projection is upsert-only, so a phantom
    # that lost all its boosts has to be deleted explicitly or its page lives on
    # in D1 double-counting them against the real show.
    orphans = [g for g in db.orphaned_podcast_guids(conn) if g not in pods]
    for g in orphans:
        stmts.append(f"DELETE FROM podcasts WHERE podcast_guid={q(g)};")
        stmts.append(f"DELETE FROM podcasts_fts WHERE podcast_guid={q(g)};")
    # Metadata moves independently of boosts — always run the drift pass, even
    # on a cycle where no new boost arrived.
    drift, counts = build_meta_drift_sql(conn, _get_watermark(conn, META_WATERMARK), pods, items)
    stmts += drift
    # An exclusion changes the published totals with no new boost behind it, and
    # `_meta_sql` otherwise only rides along with the delta path.
    if reproj and not rows:
        stmts += _meta_sql(conn)
    if not stmts:
        print("D1 delta: nothing new to sync")
        _set_watermark(conn, META_WATERMARK, started)
        for push in (push_credits, push_aliases):
            line = push(conn, cf)
            if line:
                print(line)
        return

    BATCH = 100
    stmts = _fit(stmts)
    for i in range(0, len(stmts), BATCH):
        ok, detail = _d1_exec(*cf, "\n".join(stmts[i:i + BATCH]))
        if not ok:
            print(f"[error] delta batch {i // BATCH} failed: {detail}")
            return   # neither watermark advances: the whole push retries next cycle
    _mark_synced(conn, [r["event_id"] for r in rows])
    _set_watermark(conn, META_WATERMARK, started)
    db.mark_orphaned_podcasts_deleted(conn, orphans)
    db.clear_reproject_queue(conn, reproj_pairs)
    print(f"D1 delta: pushed {len(rows)} new boost(s), refreshed "
          f"{counts['podcasts']} show(s) / {counts['episodes']} episode(s) / "
          f"{counts['profiles']} profile(s) whose metadata changed"
          + (f", deleted {len(orphans)} emptied show(s)" if orphans else "")
          + (f", re-derived {len(reproj_pairs)} row(s) for the exclusion list"
             if reproj_pairs else "")
          + (", edge: " + ", ".join(f"{v} {k}" for k, v in edge_counts.items() if v)
             if any(edge_counts.values()) else "")
          + f" ({len(stmts)} statements)")
    # Never let the un-projectable population be silent: a boosted episode with
    # no metadata row is skipped on purpose, but "on purpose" and "unnoticed" are
    # not the same thing, and the last defect here hid in exactly that gap.
    if skipped:
        print(f"  skipped {skipped} newly-boosted episode(s) with no metadata row "
              f"(standing enrichment gap: {db.enrichment_gap_size(conn)})")
    for push in (push_credits, push_aliases):
        line = push(conn, cf)
        if line:
            print(line)


def cmd_remote_podroll(args):
    """Push the podroll projection alone (full replace). Run after the collector's
    `podroll` pass; the boost delta never touches this table."""
    cf = _cf(load_config(CREDENTIALS))
    if not cf:
        print("[error] CF_ACCOUNT_ID / CF_D1_DATABASE_ID / CF_API_TOKEN missing from credentials.env")
        return
    conn = db.connect(DB_PATH)
    stmts = build_podroll_sql(conn)
    BATCH = 100
    stmts = _fit(stmts)
    for i in range(0, len(stmts), BATCH):
        ok, detail = _d1_exec(*cf, "\n".join(stmts[i:i + BATCH]))
        if not ok:
            # A missing-table error here means d1/schema.sql hasn't been applied to
            # the remote yet: run --apply-schema first (it's CREATE ... IF NOT EXISTS).
            print(f"[error] podroll batch {i // BATCH} failed: {detail}")
            return
    print(f"D1 podroll: replaced with {len(stmts) - 1} edge(s)")


def cmd_remote_publishers(args):
    """Push the publisher projection alone (full replace of both tables). Run
    after the collector's `publishers` pass; the boost delta never touches
    them. (podcasts.publisher_guid travels separately, on the metadata-drift
    pass — set_show_publisher bumps shows.updated_at when the link moves.)"""
    cf = _cf(load_config(CREDENTIALS))
    if not cf:
        print("[error] CF_ACCOUNT_ID / CF_D1_DATABASE_ID / CF_API_TOKEN missing from credentials.env")
        return
    conn = db.connect(DB_PATH)
    stmts = build_publishers_sql(conn)
    BATCH = 100
    stmts = _fit(stmts)
    for i in range(0, len(stmts), BATCH):
        ok, detail = _d1_exec(*cf, "\n".join(stmts[i:i + BATCH]))
        if not ok:
            # A missing-table error here means d1/schema.sql hasn't been applied to
            # the remote yet: run --apply-schema first (it's CREATE ... IF NOT EXISTS).
            print(f"[error] publishers batch {i // BATCH} failed: {detail}")
            return
    print(f"D1 publishers: replaced with {len(stmts) - 2} row(s) across both tables")


def cmd_remote_playlists(args):
    """Push the playlist projection: only the playlists that changed since the
    last push, each replaced whole in its own request. Run after the collector's
    `playlists` pass; the boost delta never touches these tables."""
    cf = _cf(load_config(CREDENTIALS))
    if not cf:
        print("[error] CF_ACCOUNT_ID / CF_D1_DATABASE_ID / CF_API_TOKEN missing from credentials.env")
        return
    conn = db.connect(DB_PATH)
    db.stamp_playlist_changes(conn)    # an exclusion or a song's fields may have moved since the pass
    conn.commit()
    groups = build_playlists_sql(conn)
    if not groups:
        print("D1 playlists: nothing changed")
        return
    push_playlist_groups(conn, cf, groups)


def push_playlist_groups(conn, cf, groups, log=print):
    """Send build_playlists_sql groups, each playlist in its own request(s), and
    record its hash once it landed. The 2-minute new-playlist check calls this
    with just the new playlists' groups."""
    BATCH = 100
    started, rows, done = time.time(), 0, 0
    for guid, h, stmts, n in groups:
        stmts = _fit(stmts)
        ok = True
        for i in range(0, len(stmts), BATCH):
            ok, detail = _d1_exec(*cf, "\n".join(stmts[i:i + BATCH]))
            if not ok:
                # A missing table means --apply-schema has not run on the remote yet.
                log(f"[error] playlists {guid}: batch {i // BATCH} failed: {detail}")
                break
        if not ok:
            continue
        conn.execute("UPDATE playlists SET d1_hash=? WHERE playlist_guid=?", (h, guid))
        conn.commit()
        done += 1
        rows += n
    log(f"D1 playlists: {done} of {len(groups)} changed playlist(s) replaced, "
        f"{rows} song row(s), {time.time() - started:.0f}s")
    return done


def cmd_remote_windows(args):
    """Push the windowed figures (podcast_windows, episode_windows,
    playlist_windows) that changed since the last push. Runs on every collector
    tick after --remote-delta; a tick with no new boost and nothing ageing out of
    a window writes nothing. --full first empties the three tables there and the
    local record, then sends all."""
    cf = _cf(load_config(CREDENTIALS))
    if not cf:
        print("[error] CF_ACCOUNT_ID / CF_D1_DATABASE_ID / CF_API_TOKEN missing from credentials.env")
        return
    conn = db.connect(DB_PATH)
    started = time.time()
    if args.full:
        ok, detail = _d1_exec(*cf, "DELETE FROM podcast_windows; DELETE FROM episode_windows; "
                                 "DELETE FROM playlist_windows;")
        if not ok:
            print(f"[error] windows: could not empty the tables: {detail}")
            return
        conn.execute("DELETE FROM windows_pushed")
        conn.commit()
    current = {**db.window_rows(conn), **db.playlist_window_rows(conn)}
    stmts, upserts, deletes = build_windows_sql(current, db.windows_pushed(conn))
    if not stmts:
        print("D1 windows: nothing changed")
        return
    stmts = _fit(stmts)
    BATCH = 100
    for i in range(0, len(stmts), BATCH):
        ok, detail = _d1_exec(*cf, "\n".join(stmts[i:i + BATCH]))
        if not ok:
            # Nothing recorded: the next tick sends the same difference again.
            # A missing table means --apply-schema has not run on the remote.
            print(f"[error] windows batch {i // BATCH} failed: {detail}")
            return
    db.record_windows_pushed(conn, upserts, deletes)
    conn.commit()
    print(f"D1 windows: {len(upserts)} row(s) written, {len(deletes)} removed, "
          f"{time.time() - started:.1f}s")


def cmd_remote_similar(args):
    """Push the show- and song-similarity projections alone (full replace). Run after the
    collector's `similar` pass on the daily podroll run; the boost delta
    never touches this table."""
    cf = _cf(load_config(CREDENTIALS))
    if not cf:
        print("[error] CF_ACCOUNT_ID / CF_D1_DATABASE_ID / CF_API_TOKEN missing from credentials.env")
        return
    conn = db.connect(DB_PATH)
    stmts = build_similar_sql(conn)
    BATCH = 20   # 20 statements × SIMILAR_PER_STMT rows = 1,000 rows per request
    stmts = _fit(stmts)
    for i in range(0, len(stmts), BATCH):
        ok, detail = _d1_exec(*cf, "\n".join(stmts[i:i + BATCH]))
        if not ok:
            # A missing-table error here means d1/schema.sql hasn't been applied to
            # the remote yet: run --apply-schema first (it's CREATE ... IF NOT EXISTS).
            print(f"[error] similar batch {i // BATCH} failed: {detail}")
            return
    n = conn.execute("SELECT COUNT(*) FROM show_similar").fetchone()[0]
    m = conn.execute("SELECT COUNT(*) FROM song_similar").fetchone()[0]
    print(f"D1 show_similar: replaced with {n} row(s); song_similar with {m}")


def cmd_remote_clients(args):
    """Push client attribution onto boosts D1 ALREADY HAS, as UPDATEs.

    ⚠️ THE DELTA CANNOT DO THIS. `build_delta_sql` is INSERT OR IGNORE — it
    carries NEW boosts, so a re-derived column on an existing row is silently
    dropped. Attribution is derived rather than signed, so it changes when
    clients.py changes, on rows that were pushed long ago. Hence a separate
    verb, run after `onlyboosts_globalscan.py reclassify-clients`.

    New boosts need none of this: the delta's INSERT carries the columns, so
    this is only ever for a rule change or the initial population.
    """
    cf = _cf(load_config(CREDENTIALS))
    if not cf:
        print("[error] CF_ACCOUNT_ID / CF_D1_DATABASE_ID / CF_API_TOKEN missing from credentials.env")
        return
    conn = db.connect(DB_PATH)
    rows = conn.execute(
        f"""SELECT event_id, client_id, client_via FROM boosts
            WHERE {db.not_excluded('')}""").fetchall()
    # Only rows with something to say: a NULL/NULL update over ~22k rows would be
    # thousands of statements asserting the default D1 already holds.
    rows = [r for r in rows if r["client_id"] or r["client_via"]]
    stmts = [f"UPDATE boosts SET client_id={q(r['client_id'])},"
             f"client_via={q(r['client_via'])} WHERE event_id={q(r['event_id'])};"
             for r in rows]
    print(f"pushing attribution for {len(stmts)} boost(s)...")
    BATCH = 100
    stmts = _fit(stmts)
    for i in range(0, len(stmts), BATCH):
        ok, detail = _d1_exec(*cf, "\n".join(stmts[i:i + BATCH]))
        if not ok:
            print(f"[error] batch {i // BATCH} failed: {detail}")
            return
        if (i // BATCH) % 50 == 0:
            print(f"  …{min(i + BATCH, len(stmts))}/{len(stmts)}", flush=True)
    print(f"pushed {len(stmts)} statements to D1")


def cmd_rebuild_fts(args):
    """Drop and repopulate the podcasts/episodes/publishers FTS tables.

    Needed because `CREATE VIRTUAL TABLE IF NOT EXISTS` will not reshape a table
    that already exists: adding `author` to podcasts_fts, or introducing
    episodes_fts at all, is invisible to --apply-schema on a live database.
    2026-10-17: `description` joined both (the front-door search over show
    descriptions and show notes) and publishers_fts arrived (artist names).

    Only these three — boosts_fts is untouched and far the largest, so this stays a
    few thousand statements instead of a full reload. The base tables aren't
    touched either: FTS content is derived, so rebuilding it is safe at any time
    (search is briefly empty mid-run)."""
    cf = _cf(load_config(CREDENTIALS))
    if not cf:
        print("[error] CF_ACCOUNT_ID / CF_D1_DATABASE_ID / CF_API_TOKEN missing from credentials.env")
        return
    conn = db.connect(DB_PATH)
    stmts = [
        "DROP TABLE IF EXISTS podcasts_fts;",
        "DROP TABLE IF EXISTS episodes_fts;",
        "DROP TABLE IF EXISTS publishers_fts;",
        "CREATE VIRTUAL TABLE podcasts_fts USING fts5(podcast_guid UNINDEXED, title, author, description);",
        "CREATE VIRTUAL TABLE episodes_fts USING fts5(item_guid UNINDEXED, title, show, description);",
        "CREATE VIRTUAL TABLE publishers_fts USING fts5(publisher_guid UNINDEXED, title);",
    ]
    for a in conn.execute(f"""
        SELECT b.podcast_guid AS guid, s.title, s.author, s.description
        FROM {db.credited_rows()} b LEFT JOIN shows s ON s.podcast_guid=b.podcast_guid
        WHERE b.podcast_guid IS NOT NULL AND {db.not_playlist('b.podcast_guid')}
        GROUP BY b.podcast_guid""").fetchall():
        if a["title"] or a["author"] or a["description"]:
            stmts.append("INSERT INTO podcasts_fts (podcast_guid,title,author,description) VALUES ("
                         f"{q(a['guid'])},{q(a['title'])},{q(a['author'])},{q(a['description'])});")
    for e in conn.execute(f"""
        SELECT e.item_guid, e.title, e.description, s.title AS show_title
        FROM episodes e
        LEFT JOIN shows s ON s.podcast_guid = e.podcast_guid
        WHERE (e.title IS NOT NULL OR s.title IS NOT NULL OR e.description IS NOT NULL)
          AND EXISTS (SELECT 1 FROM {db.credited_rows()} b
                      WHERE b.item_guid = e.item_guid)""").fetchall():
        stmts.append("INSERT INTO episodes_fts (item_guid,title,show,description) VALUES ("
                     f"{q(e['item_guid'])},{q(e['title'])},{q(e['show_title'])},{q(e['description'])});")
    for r in db.publisher_rows(conn):
        if r["title"]:
            stmts.append("INSERT INTO publishers_fts (publisher_guid,title) VALUES ("
                         f"{q(r['publisher_guid'])},{q(r['title'])});")

    BATCH = 100
    stmts = _fit(stmts)
    for i in range(0, len(stmts), BATCH):
        ok, detail = _d1_exec(*cf, "\n".join(stmts[i:i + BATCH]))
        if not ok:
            print(f"[error] fts batch {i // BATCH} failed: {detail}")
            return
        if (i // BATCH) % 20 == 0:
            print(f"  …{min(i + BATCH, len(stmts))}/{len(stmts)} statements", flush=True)
    print(f"rebuilt podcasts_fts + episodes_fts + publishers_fts ({len(stmts)} statements)")


def cmd_mark_all_synced(args):
    """One-time reconcile after an out-of-band full seed: mark every current boost
    as already in D1 so the first delta run doesn't re-push everything."""
    conn = db.connect(DB_PATH)
    _ensure_sync_table(conn)
    ids = [r[0] for r in conn.execute("SELECT event_id FROM boosts").fetchall()]
    _mark_synced(conn, ids)
    print(f"marked {len(ids)} boosts as already-synced to D1")


def main():
    ap = argparse.ArgumentParser(description="Sync box SQLite → Cloudflare D1")
    ap.add_argument("--emit-sql", metavar="FILE", help="write a full-load SQL file")
    ap.add_argument("--apply-schema", action="store_true", help="apply d1/schema.sql to the remote D1")
    ap.add_argument("--remote", action="store_true", help="full-load the projection to the remote D1")
    ap.add_argument("--remote-delta", action="store_true", help="push only boosts new since last sync (for the timer)")
    ap.add_argument("--remote-podroll", action="store_true",
                    help="replace the podroll projection (run after the weekly podroll pass)")
    ap.add_argument("--remote-clients", action="store_true",
                    help="push re-derived client attribution onto existing D1 boosts")
    ap.add_argument("--remote-playlists", action="store_true",
                    help="push the playlists that changed since the last push (playlists.py)")
    ap.add_argument("--remote-windows", action="store_true",
                    help="push the windowed show/episode figures that changed (every tick)")
    ap.add_argument("--full", action="store_true",
                    help="with --remote-windows: empty both tables there and send everything")
    ap.add_argument("--remote-publishers", action="store_true",
                    help="full-replace the publisher projection (run after the publishers pass)")
    ap.add_argument("--remote-similar", action="store_true",
                    help="replace the show_similar projection (after the collector's `similar` pass)")
    ap.add_argument("--rebuild-fts", action="store_true",
                    help="drop + repopulate podcasts_fts/episodes_fts (needed after a column change)")
    ap.add_argument("--mark-all-synced", action="store_true", help="one-time: mark all current boosts as already in D1")
    args = ap.parse_args()
    if args.emit_sql:
        cmd_emit_sql(args)
    elif args.apply_schema:
        cmd_apply_schema(args)
    elif args.remote:
        cmd_remote(args)
    elif args.remote_delta:
        cmd_remote_delta(args)
    elif args.remote_podroll:
        cmd_remote_podroll(args)
    elif args.remote_publishers:
        cmd_remote_publishers(args)
    elif args.remote_playlists:
        cmd_remote_playlists(args)
    elif args.remote_windows:
        cmd_remote_windows(args)
    elif args.remote_similar:
        cmd_remote_similar(args)
    elif args.remote_clients:
        cmd_remote_clients(args)
    elif args.rebuild_fts:
        cmd_rebuild_fts(args)
    elif args.mark_all_synced:
        cmd_mark_all_synced(args)
    else:
        ap.error("choose --emit-sql <file>, --apply-schema, --remote, --remote-delta, "
                 "--remote-podroll, --remote-publishers, --remote-playlists, --remote-windows, --remote-similar, --rebuild-fts, or --mark-all-synced")


if __name__ == "__main__":
    main()

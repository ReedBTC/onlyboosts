#!/usr/bin/env python3
"""Everyone's public PC 2.0 favorites (kind 10333), collected for the site's
"Most Favorited" rails (OB-web, 2026-12-24; Reed: count only people who have
boosted, which is the site's query, not this module's).

**What is read.** Kind 10333 from FAVORITES_RELAYS, every author, about hourly
(READ_EVERY). `query_relay` verifies each event (id and signature) before it
gets here. Per author the NEWEST list wins, by the replaceable rule: the later
`created_at`, then the lower `id`.

**What is kept.** The public `i` tags and nothing else. `content` is the
private half, NIP-44 encrypted to its owner; it is never stored, decrypted or
looked at. The tags parse the way the site's reference parser does
(`assets/js/favorites-merge.js`, `parseTags`):

  ["i", "podcast:guid:<feed>"]                            a feed favorite
  ["i", "podcast:guid:<feed>", "podcast:item:guid:<item>"] an item favorite (a song heart)
  ["i", "podcast:item:guid:<item>"]                        legacy item; its feed is the
                                                           last feed favorite above it,
                                                           reset by a `medium` tag

A `podcast:guid:` with something unreadable at position 2 is neither and is
skipped, as is an artist (`podcast:publisher:guid:`). Feed guids are
lowercased; item guids are kept exactly as written (opaque, sometimes URLs).

**Absence is never a removal.** A relay that fails to answer reads as "nothing
there" (`query_relay` swallows failures), so an author we did not see this pass
keeps the rows we have. Only a NEWER list replaces an author's rows, and it
replaces them whole, including a newer list with no public entries.

**What reaches D1** is the projection, not the raw list: an excluded booster's
rows are dropped, as are entries naming an excluded show or episode
(excludes.json gates every published surface), and a feed guid the collector
has aliased is written as the show it became. Each author's projection is
hashed; an author is re-pushed (DELETE then INSERT, one request) when the hash
moves, so an edited excludes.json or a new alias lands on the next tick with no
relay read. The push runs every tick; the relay read only when due.
"""

import hashlib
import json
from concurrent.futures import ThreadPoolExecutor

from collector_common import query_relay

KIND = 10333

#: The site's favorites publish set, `PUBLISH_RELAYS` in
#: assets/js/favorites-sync.js. Change the two together. BMB and the app read
#: nos.lol, primal and ditto; relay.onlyboosts.social keeps a copy of all.
FAVORITES_RELAYS = [
    "wss://relay.onlyboosts.social",
    "wss://nos.lol",
    "wss://relay.damus.io",
    "wss://relay.primal.net",
    "wss://relay.ditto.pub",
    "wss://relay.snort.social",
]

#: Seconds between relay reads. The tick is two minutes; this makes it hourly
#: with a little slack so a slow tick does not push it to the next hour.
READ_EVERY = 3300
READ_META = "favorites_read_at"

FEED = "podcast:guid:"
ITEM = "podcast:item:guid:"
PUBLISHER = "podcast:publisher:guid:"

LOCAL_DDL = """
CREATE TABLE IF NOT EXISTS favorite_lists (
    pubkey      TEXT PRIMARY KEY,
    event_id    TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    entries     TEXT NOT NULL,      -- JSON [[feed_guid, item_guid], ...], '' for a missing side
    read_at     INTEGER NOT NULL,   -- the last pass that saw this list (or a newer one)
    d1_hash     TEXT                -- hash of the projection last landed in D1
)"""

#: Created on first push, so the merge is the deploy; d1/schema.sql carries the
#: same DDL for a rebuild.
D1_DDL = [
    "CREATE TABLE IF NOT EXISTS favorites (pubkey TEXT NOT NULL, feed_guid TEXT NOT NULL, "
    "item_guid TEXT NOT NULL, list_created_at INTEGER NOT NULL, "
    "PRIMARY KEY (pubkey, feed_guid, item_guid));",
    "CREATE INDEX IF NOT EXISTS idx_favorites_item ON favorites(item_guid);",
    "CREATE INDEX IF NOT EXISTS idx_favorites_feed ON favorites(feed_guid);",
]


def ensure(conn):
    conn.execute(LOCAL_DDL)


# ── parsing ───────────────────────────────────────────────────────────────────
def _kind(v):
    if not isinstance(v, str):
        return None
    for k in (PUBLISHER, ITEM, FEED):          # longest first, as KNOWN_KINDS
        if v.startswith(k):
            return k
    return None


def parse_entries(tags):
    """[(feed_guid, item_guid)] in list order, '' for a missing side, no repeats."""
    out, seen, open_feed = [], set(), None

    def add(feed, item):
        if (feed, item) not in seen and (feed or item):
            seen.add((feed, item))
            out.append((feed, item))

    for t in tags or []:
        if not isinstance(t, list) or not t:
            continue
        name, value = t[0], (t[1] if len(t) > 1 else None)
        if name == "medium":
            open_feed = None
            continue
        if name != "i":
            continue
        kind = _kind(value)
        slot2 = t[2] if len(t) > 2 else None
        if kind == FEED:
            feed = value[len(FEED):].strip().lower()
            if isinstance(slot2, str) and slot2.startswith(ITEM):
                item = slot2[len(ITEM):]
                if feed and item:
                    add(feed, item)              # an item favorite; opens no legacy run
            elif isinstance(slot2, str) and slot2 != "":
                continue                         # unreadable position 2: neither
            elif feed:
                open_feed = feed
                add(feed, "")                    # a feed favorite
        elif kind == ITEM:
            item = value[len(ITEM):]
            if item:
                add(open_feed or "", item)       # legacy: the feed above it, if any
    return out


def newer(a, b):
    """True when list `a` replaces list `b` (both (created_at, event_id))."""
    return a[0] > b[0] or (a[0] == b[0] and a[1] < b[1])


def newest_by_author(events):
    best = {}
    for ev in events:
        pk = ev.get("pubkey")
        if ev.get("kind") != KIND or not pk:
            continue
        cur = best.get(pk)
        if cur is None or newer((ev["created_at"], ev["id"]), (cur["created_at"], cur["id"])):
            best[pk] = ev
    return best


# ── reading ───────────────────────────────────────────────────────────────────
def read_relays(relays=None, log=print):
    """(events, {relay: count}). A relay that failed shows as 0."""
    relays = relays or FAVORITES_RELAYS
    filt = {"kinds": [KIND], "limit": 5000}
    with ThreadPoolExecutor(max_workers=len(relays)) as ex:
        got = list(ex.map(lambda r: query_relay(r, filt, max_wall_seconds=45), relays))
    counts = {r: len(g) for r, g in zip(relays, got)}
    return [e for g in got for e in g], counts


def store(conn, best, now):
    """Write each author's newest list where it replaces what we hold.
    Returns (replaced, unchanged)."""
    ensure(conn)
    held = {pk: (ca, eid) for pk, eid, ca in
            conn.execute("SELECT pubkey, event_id, created_at FROM favorite_lists")}
    replaced = unchanged = 0
    for pk, ev in best.items():
        h = held.get(pk)
        if h is None or newer((ev["created_at"], ev["id"]), h):
            entries = json.dumps(parse_entries(ev.get("tags")), separators=(",", ":"))
            conn.execute(
                "INSERT INTO favorite_lists (pubkey, event_id, created_at, entries, read_at) "
                "VALUES (?,?,?,?,?) ON CONFLICT(pubkey) DO UPDATE SET event_id=excluded.event_id, "
                "created_at=excluded.created_at, entries=excluded.entries, read_at=excluded.read_at",
                (pk, ev["id"], ev["created_at"], entries, now))
            replaced += 1
        else:
            conn.execute("UPDATE favorite_lists SET read_at=? WHERE pubkey=?", (now, pk))
            unchanged += 1
    conn.commit()
    return replaced, unchanged


# ── the D1 projection ─────────────────────────────────────────────────────────
def _excluded(conn, kind):
    try:
        return {r[0] for r in conn.execute("SELECT id FROM excluded_ids WHERE kind=?", (kind,))}
    except Exception:
        return set()


def _aliases(conn):
    try:
        m = dict(conn.execute("SELECT raw_guid, canonical_guid FROM guid_aliases"))
    except Exception:
        return {}
    out = {}
    for raw in m:
        canon, seen = m[raw], {raw}
        while canon in m and canon not in seen:
            seen.add(canon)
            canon = m[canon]
        out[raw.lower()] = canon.lower()
    return out


def projections(conn):
    """{pubkey: (created_at, [(feed, item)], hash)} as D1 should hold them."""
    ensure(conn)
    boosters = _excluded(conn, "booster")
    shows = {g.lower() for g in _excluded(conn, "show")}
    feeds = _excluded(conn, "show_feed")
    if feeds:
        q = ",".join("?" * len(feeds))
        shows |= {g.lower() for (g,) in conn.execute(
            f"SELECT podcast_guid FROM shows WHERE feed_url IN ({q})", list(feeds))}
    episodes = _excluded(conn, "episode")
    alias = _aliases(conn)
    out = {}
    for pk, ca, entries in conn.execute("SELECT pubkey, created_at, entries FROM favorite_lists"):
        rows = []
        if pk not in boosters:
            for feed, item in json.loads(entries):
                feed = alias.get(feed, feed)
                if (feed and feed in shows) or (item and item in episodes):
                    continue
                if (feed, item) not in rows:
                    rows.append((feed, item))
        h = hashlib.sha256(json.dumps([ca, sorted(rows)]).encode()).hexdigest()
        out[pk] = (ca, rows, h)
    return out


def build_d1_groups(conn, q):
    """[(pubkey, hash, statements, row count)] for every author whose projection
    differs from what last landed. `q` is d1_sync.q."""
    held = dict(conn.execute("SELECT pubkey, d1_hash FROM favorite_lists"))
    groups = []
    for pk, (ca, rows, h) in sorted(projections(conn).items()):
        if held.get(pk) == h:
            continue
        stmts = [f"DELETE FROM favorites WHERE pubkey={q(pk)};"]
        for i in range(0, len(rows), 100):
            stmts.append("INSERT OR REPLACE INTO favorites (pubkey,feed_guid,item_guid,list_created_at) VALUES "
                         + ",".join(f"({q(pk)},{q(f)},{q(it)},{q(ca)})" for f, it in rows[i:i + 100]) + ";")
        groups.append((pk, h, stmts, len(rows)))
    return groups


def push(conn, cf, d1_exec, q, log=print):
    """Land every changed author. Returns (authors landed, authors tried, rows)."""
    groups = build_d1_groups(conn, q)
    if not groups:
        return 0, 0, 0
    ok, detail = d1_exec(*cf, "\n".join(D1_DDL))
    if not ok:
        log(f"[warn] favorites: D1 table not created: {detail}")
        return 0, len(groups), 0
    done = rows = 0
    for pk, h, stmts, n in groups:
        ok, detail = d1_exec(*cf, "\n".join(stmts))
        if not ok:
            log(f"[warn] favorites {pk[:12]}: not pushed: {detail}")
            continue
        conn.execute("UPDATE favorite_lists SET d1_hash=? WHERE pubkey=?", (h, pk))
        conn.commit()
        done += 1
        rows += n
    return done, len(groups), rows


def due(conn, now, get_meta):
    try:
        last = int(get_meta(conn, READ_META, "0") or 0)
    except ValueError:
        last = 0
    return now - last >= READ_EVERY


def summary(conn):
    ensure(conn)
    n_lists, n_with = conn.execute(
        "SELECT COUNT(*), SUM(entries != '[]') FROM favorite_lists").fetchone()
    return n_lists, n_with or 0


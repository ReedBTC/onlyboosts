#!/usr/bin/env python3
"""db.window_rows and d1_sync.build_windows_sql: the windowed figures D1 holds
for /api/v1/podcasts and /api/v1/episodes, over a fixture database built from
the real schema through db.connect. Run: python3 test_windows.py
"""
import os
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "..", "shared"))
import db                     # noqa: E402
import d1_sync                # noqa: E402

failures = []


def check(cond, msg):
    (print("  ok  ", msg) if cond else (failures.append(msg), print("  FAIL", msg)))


NOW = 1_800_000_000
DAY = 86400
SHOW, OTHER, SONGFEED = "show-a", "show-b", "album-c"
conn = db.connect(os.path.join(tempfile.mkdtemp(), "t.db"))


def boost(eid, pk, age_days, sats, show, item, **kw):
    conn.execute(
        "INSERT INTO boosts (event_id, booster_pubkey, created_at, sats, podcast_guid, item_guid,"
        " excluded, dup_of) VALUES (?,?,?,?,?,?,?,?)",
        (eid, pk, NOW - int(age_days * DAY), sats, show, item, kw.get("excluded", 0), kw.get("dup_of")))


boost("e1", "alice", 1, 100, SHOW, "ep1")
boost("e2", "bob", 3, 50, SHOW, "ep2")
boost("e3", "alice", 20, 1000, SHOW, "ep1")
boost("e4", "carol", 200, 7, OTHER, "ep9")
boost("e5", "dave", 2, 999, SHOW, "ep1", excluded=1)
boost("e6", "erin", 2, 21, SHOW, "ep1", dup_of="e1")
boost("e7", "frank", 400, 5, OTHER, "ep9")
# A boost during a song: 40 sats to the song's own feed, 60 to the host episode.
boost("e8", "gina", 0.5, 100, SHOW, "ep2")
conn.execute("INSERT INTO boost_credits (event_id, podcast_guid, item_guid, sats, role, pct, method,"
             " checked_at) VALUES ('e8', ?, 'song1', 40, 'track', 40, 'test', ?),"
             " ('e8', ?, 'ep2', 60, 'host', 40, 'test', ?)", (SONGFEED, NOW, SHOW, NOW))

print("figures")
w = db.window_rows(conn, NOW)
P = lambda r, k: w.get(("podcast_windows", r, k))                   # noqa: E731
E = lambda r, k: w.get(("episode_windows", r, k))                   # noqa: E731
check(P("1w", SHOW) == (3, 210, 3, 2, NOW - DAY // 2),
      "1w show: e1, e2 and e8's host side; excluded and duplicate left out; 2 episodes")
check(P("1m", SHOW) == (4, 1210, 3, 2, NOW - DAY // 2), "1m adds the 20-day boost; alice once")
check(P("1w", SONGFEED) == (1, 40, 1, 1, NOW - DAY // 2), "the song's feed gets its share")
check(P("1w", OTHER) is None and P("1y", OTHER) == (1, 7, 1, 1, NOW - 200 * DAY),
      "a 200-day boost is in 1y only; a 400-day one in none")
check(E("1w", "ep2") == (SHOW, 2, 110, 2, NOW - DAY // 2) and E("1w", "song1") == (SONGFEED, 1, 40, 1, NOW - DAY // 2),
      "episodes: host side and song side each counted under their own item")

print("diff")
stmts, ups, dels = d1_sync.build_windows_sql(w, {})
check(len(ups) == len(w) and not dels and all(s.startswith(("INSERT OR REPLACE INTO podcast_windows",
                                                            "INSERT OR REPLACE INTO episode_windows")) for s in stmts),
      "the first push sends every row")
db.record_windows_pushed(conn, ups, dels)
check(d1_sync.build_windows_sql(db.window_rows(conn, NOW), db.windows_pushed(conn))[0] == [],
      "nothing changed, nothing sent")
boost("e9", "hank", 0.1, 5, OTHER, "ep9")
stmts, ups, dels = d1_sync.build_windows_sql(db.window_rows(conn, NOW), db.windows_pushed(conn))
check(sorted(ups) == sorted([("podcast_windows", r, OTHER) for r in ("1w", "1m", "1y")]
                            + [("episode_windows", r, "ep9") for r in ("1w", "1m", "1y")]) and not dels,
      "a new boost rewrites its show's and episode's rows in each window, nothing else")
db.record_windows_pushed(conn, ups, dels)
later = NOW + 12 * DAY        # e3 (20 days old) leaves the month
stmts, ups, dels = d1_sync.build_windows_sql(db.window_rows(conn, later), db.windows_pushed(conn))
check(("podcast_windows", "1w", SHOW) in dels and ("podcast_windows", "1w", OTHER) in dels
      and ("podcast_windows", "1m", SHOW) in ups,
      "twelve days on, the 1w rows leave and the 1m figures change")
check(any(s.startswith("DELETE FROM podcast_windows WHERE (range='1w' AND podcast_guid=") for s in stmts),
      "a row with no boost left in its window is deleted there")

print()
print("all passed" if not failures else f"{len(failures)} FAILED")
sys.exit(1 if failures else 0)

#!/usr/bin/env python3
"""shows.track_count (2026-12-19): PI's episodeCount through
enrich._show_from_feed, upsert_show keeping a known count over an unknown one,
the feed's own count (podroll.count_tracks) written only where PI gave none
and only on music, and the D1 projection carrying it. Run:
python3 test_track_count.py (from this directory).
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
import enrich                 # noqa: E402
import podroll                # noqa: E402

failures = []


def check(cond, msg):
    (print("  ok  ", msg) if cond else (failures.append(msg), print("  FAIL", msg)))


def feed(medium="music", count=7, guid="M"):
    return {"podcastGuid": guid, "title": guid, "url": f"https://x/{guid}.xml", "id": 1,
            "medium": medium, "episodeCount": count}


# ── enrich._show_from_feed ───────────────────────────────────────────────────
check(enrich._show_from_feed(feed())["track_count"] == 7, "music: episodeCount is the count")
check(enrich._show_from_feed(feed(count=1))["track_count"] == 1, "a single is 1")
check(enrich._show_from_feed(feed(count=0))["track_count"] is None, "0 is unknown, never a count")
check(enrich._show_from_feed(feed(count=None))["track_count"] is None, "no count is unknown")
check(enrich._show_from_feed(feed(count="3"))["track_count"] is None, "a non-integer is unknown")
check(enrich._show_from_feed(feed(medium="podcast"))["track_count"] is None, "podcasts stay NULL")
check(enrich._show_from_feed(feed(medium=None))["track_count"] is None, "no medium is a podcast")

# ── podroll.count_tracks ─────────────────────────────────────────────────────
ITEM = '<item><title>t</title><enclosure url="https://x/a.mp3" type="audio/mpeg"/></item>'
BARE = "<item><title>no audio</title></item>"
whole = lambda body: f"<rss><channel><title>x</title>{body}</channel></rss>"  # noqa: E731
check(podroll.count_tracks(whole(ITEM * 3)) == 3, "counts items with an enclosure")
check(podroll.count_tracks(whole(ITEM + BARE)) == 1, "an item without an enclosure is not a track")
check(podroll.count_tracks(whole(BARE)) is None, "no playable item is unknown, not 0")
check(podroll.count_tracks(f"<rss><channel>{ITEM * 3}") is None, "a cut-off read is unknown")
check(podroll.count_tracks(None) is None, "no text is unknown")
check(podroll.count_tracks(whole("<item>\n<enclosure length='1' url='https://x/b.mp3'/>\n</item>")) == 1,
      "single quotes, attribute order, newlines")

# ── upsert_show / set_rss_track_count ────────────────────────────────────────
with tempfile.TemporaryDirectory() as tmp:
    conn = db.connect(os.path.join(tmp, "box.db"), apply_exclusions=False)
    tc = lambda g: tuple(conn.execute(  # noqa: E731
        "SELECT track_count, track_count_src FROM shows WHERE podcast_guid=?", (g,)).fetchone())
    up = lambda g: conn.execute("SELECT updated_at FROM shows WHERE podcast_guid=?", (g,)).fetchone()[0]  # noqa: E731

    db.upsert_show(conn, enrich._show_from_feed(feed(count=5)))
    check(tc("M") == (5, "pi"), "PI's count lands with source pi")
    conn.execute("UPDATE shows SET updated_at=1 WHERE podcast_guid='M'")
    check(db.upsert_show(conn, enrich._show_from_feed(feed(count=None))) is False and up("M") == 1,
          "PI with no count keeps the known one and is not a change")
    check(tc("M") == (5, "pi"), "…source unchanged")
    check(db.set_rss_track_count(conn, "M", 9) is False and tc("M") == (5, "pi"),
          "the feed's count never overrides PI's")
    check(db.upsert_show(conn, enrich._show_from_feed(feed(count=6))) is True and tc("M") == (6, "pi"),
          "a new PI count is a change")

    db.upsert_show(conn, enrich._show_from_feed(feed(count=None, guid="R")))
    check(tc("R") == (None, None), "PI with no count on a new row: unknown")
    conn.execute("UPDATE shows SET updated_at=1 WHERE podcast_guid='R'")
    check(db.set_rss_track_count(conn, "R", 1) is True and tc("R") == (1, "rss") and up("R") > 1,
          "the feed fills where PI gave none, and bumps updated_at")
    conn.execute("UPDATE shows SET updated_at=1 WHERE podcast_guid='R'")
    check(db.set_rss_track_count(conn, "R", 1) is False and up("R") == 1, "the same count is no change")
    check(db.set_rss_track_count(conn, "R", None) is False and tc("R") == (1, "rss"),
          "an unknown read writes nothing")
    db.upsert_show(conn, enrich._show_from_feed(feed(count=None, guid="R")))
    check(tc("R") == (1, "rss"), "PI with no count keeps the feed's count and its source")
    db.upsert_show(conn, enrich._show_from_feed(feed(count=4, guid="R")))
    check(tc("R") == (4, "pi"), "PI's count replaces the feed's once PI has one")

    db.upsert_show(conn, enrich._show_from_feed(feed(medium="podcast", guid="P")))
    check(db.set_rss_track_count(conn, "P", 12) is False and tc("P") == (None, None),
          "a podcast is never written")

    # ── the D1 projection ────────────────────────────────────────────────────
    conn.execute("""INSERT INTO boosts (event_id, booster_pubkey, created_at, sats, podcast_guid,
                    excluded) VALUES ('e1','pk',?,10,'R',0)""", (int(time.time()),))
    conn.commit()
    stmt = next(s for s in d1_sync._podcast_upsert_sql(conn, "R") if s.startswith("INSERT OR REPLACE INTO podcasts"))
    cols = stmt.split("(", 1)[1].split(")", 1)[0].split(",")
    vals = stmt.split("VALUES (", 1)[1].rsplit(");", 1)[0].split(",")
    check(len(cols) == len(vals) and vals[cols.index("track_count")] == "4",
          "the delta projection carries track_count")
    full = [s for s in d1_sync.build_full_sql(conn) if s.startswith("INSERT INTO podcasts ")]
    c2 = full[0].split("(", 1)[1].split(")", 1)[0].split(",")
    v2 = full[0].split("VALUES (", 1)[1].rsplit(");", 1)[0].split(",")
    check(v2[c2.index("track_count")] == "4", "the full load carries track_count")

print(f"\n{len(failures)} failure(s)" if failures else "\nall ok")
sys.exit(1 if failures else 0)

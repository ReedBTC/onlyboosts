#!/usr/bin/env python3
"""One-time backfill of shows.track_count (2026-12-19, Reed's songs-first go)
for boosted music feeds enriched before the column existed.

backfill_newest.py's shape, for the same reason: the show refresh gate re-reads
a dormant feed a month apart, so left to it the column would fill over a month.
Two passes:

1. Podcast Index: every boosted music show with a PI entry and no track_count
   is re-resolved through enrich.resolve_show (byguid, the call the refresh
   already makes), and the count alone is written, with updated_at bumped so
   the metadata-drift pass carries it to D1. Column-only on purpose: a bare
   resolve_show has no feed_moved_to or pinned feed (only the show refresh
   passes those), so writing the whole row could put a moved feed back on
   Podcast Index's stale entry.
2. The feed itself: whatever PI left unknown is fetched once
   (podroll.fetch_feed_head, serial per host) and counted with
   podroll.count_tracks, written through db.set_rss_track_count.

⚠️ A FAILED LOOKUP IS NOT A COUNT. Nothing here writes 0 or 1 as a guess; an
unknown stays NULL and is reported, and a re-run picks it up.

Usage:  python3 backfill_track_count.py [--limit N] [--dry-run] [--no-rss]
"""
import argparse
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "shared"))

import db                                          # noqa: E402
import enrich                                      # noqa: E402
import podroll                                     # noqa: E402
from onlyboosts_globalscan import _pi_creds, DB_PATH  # noqa: E402


def todo(conn, limit):
    rows = conn.execute(
        f"SELECT s.podcast_guid, s.feed_url, s.feed_id FROM shows s "
        f"WHERE s.medium='music' AND s.track_count IS NULL "
        f"AND {db._boosted_shows_expr()} ORDER BY s.podcast_guid").fetchall()
    return rows[:limit] if limit else rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=0, help="cap rows per pass (0 = all)")
    ap.add_argument("--dry-run", action="store_true", help="fetch but don't write")
    ap.add_argument("--no-rss", action="store_true", help="Podcast Index pass only")
    args = ap.parse_args()

    key, secret = _pi_creds()
    if not (key and secret):
        print("[error] no Podcast Index credentials", file=sys.stderr)
        return 1
    conn = db.connect(DB_PATH)

    rows = [r for r in todo(conn, args.limit) if r["feed_id"]]
    print(f"Podcast Index: {len(rows)} boosted music show(s) with a PI entry and no track_count")
    got = none = failed = 0
    pi_counted = set()
    for i, r in enumerate(rows, 1):
        info = enrich.resolve_show(r["podcast_guid"], key, secret)
        if info is None:
            failed += 1
        elif info.get("track_count") is None:
            none += 1
        else:
            got += 1
            pi_counted.add(r["podcast_guid"])
            if not args.dry_run:
                conn.execute(
                    "UPDATE shows SET track_count=?, track_count_src='pi', updated_at=? "
                    "WHERE podcast_guid=? AND track_count IS NULL",
                    (info["track_count"], int(time.time()), r["podcast_guid"]))
        if i % 100 == 0:
            if not args.dry_run:
                conn.commit()
            print(f"  …{i}/{len(rows)}", flush=True)
    print(f"  counted={got}  pi-no-count={none}  lookup-failed={failed}")

    if args.no_rss:
        return 0
    # A show whose PI lookup failed is counted from its feed too; the next
    # refresh that reaches PI replaces it (PI's answer always wins).
    rss_rows = [dict(r) for r in todo(conn, args.limit)
                if r["feed_url"] and r["podcast_guid"] not in pi_counted]
    print(f"RSS: {len(rss_rows)} feed(s) still unknown")
    results = podroll.probe_feeds(rss_rows, log=lambda m: print(m, flush=True)) if rss_rows else []
    counted = unread = 0
    for res in results:
        if not res.get("tracks"):
            unread += 1
            continue
        counted += 1
        if not args.dry_run:
            db.set_rss_track_count(conn, res["podcast_guid"], res["tracks"])
    if not args.dry_run:
        conn.commit()
    print(f"  counted={counted}  unknown={unread}"
          + ("   (dry-run, nothing written)" if args.dry_run else ""))
    left = len(todo(conn, 0))
    print(f"boosted music shows still without a track_count: {left}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

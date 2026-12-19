#!/usr/bin/env python3
"""monitor.py over a fixture box database: the one-shot burst rule (the
throwaway keys, the window, the floor, excluded and duplicate boosts out), the
report's sats evidence, one issue per incident with a later boost folded in,
and a dry run opening nothing. Run: python3 test_monitor.py (from this directory).
"""
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "..", "shared"))
import db                     # noqa: E402
import monitor                # noqa: E402

failures = []


def check(cond, msg):
    (print("  ok  ", msg) if cond else (failures.append(msg), print("  FAIL", msg)))


NOW = 1_800_000_000
with tempfile.TemporaryDirectory() as tmp:
    conn = db.connect(os.path.join(tmp, "box.db"), apply_exclusions=False)
    conn.execute("INSERT INTO shows (podcast_guid, title) VALUES ('S','Show S'),('T','Show T'),('U','Show U')")
    conn.execute("INSERT INTO episodes (item_guid, podcast_guid, title) VALUES ('ep1','S','Episode One')")
    n = [0]

    def boost(show, pk, at, sats=1000, src="amount_tag", msg="test", excluded=0, dup=None, item="ep1"):
        n[0] += 1
        conn.execute("""INSERT INTO boosts (event_id, booster_pubkey, created_at, sats, podcast_guid,
                        item_guid, message, amount_source, client_id, excluded, dup_of)
                        VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                     (f"ev{n[0]}", pk, at, sats, show, item, msg, src, "itdv", excluded, dup))
        return f"ev{n[0]}"

    # S: nine throwaway keys inside two hours, one of them with a zap receipt.
    for i in range(9):
        boost("S", f"throw{i}", NOW - 7200 + i * 600, src="zap_receipt" if i == 0 else "amount_tag")
    # A real listener boosting S nine times in the same window: one key, never one-shot.
    for i in range(9):
        boost("S", "regular", NOW - 7000 + i * 60, msg="great show")
    # T: seven throwaway keys (under the floor of eight).
    for i in range(7):
        boost("T", f"t{i}", NOW - 3600 + i * 60)
    # U: eight throwaway keys, but two are excluded and one is a duplicate.
    for i in range(8):
        boost("U", f"u{i}", NOW - 3600 + i * 60, excluded=1 if i < 2 else 0, dup="ev1" if i == 2 else None)
    # S again, long ago: outside the lookback.
    for i in range(9):
        boost("S", f"old{i}", NOW - 10 * 86400 + i * 60)
    conn.commit()

    bursts = monitor.one_shot_bursts(conn, NOW)
    check(len(bursts) == 1 and bursts[0][0]["guid"] == "S" and len(bursts[0]) == 9,
          f"one burst, on S, of the nine throwaway keys: {[(b[0]['guid'], len(b)) for b in bursts]}")
    check(all(r["booster_pubkey"] != "regular" for r in bursts[0]), "a repeat booster is never a throwaway key")

    title, body = monitor.report(conn, bursts[0])
    check("9 throwaway-key boosts on Show S" in title, f"title: {title}")
    check("**1 of 9** carry a figure read off a zap receipt" in body and "amount_tag: 8" in body,
          "the sats evidence is in the body")
    _, body2 = monitor.report(conn, [dict(r, item_guid=None) if i < 2 else r for i, r in enumerate(bursts[0])])
    check("no episode named (2)" in body2, "boosts on the show itself are listed too")
    check("Nothing has been hidden" in body and "Episode One" in body and "ev1" in body,
          "says nothing was hidden; names the episode; lists the event ids")

    opened = []
    opener = lambda t, b: (opened.append(t), "https://github.com/x/1")[1]  # noqa: E731
    check(monitor.run(conn, now=NOW, dry_run=True, opener=opener, log=lambda m: None) == 1 and not opened,
          "a dry run opens nothing")
    check(monitor.run(conn, now=NOW, opener=opener, log=lambda m: None) == 1 and len(opened) == 1,
          "the burst opens one issue")
    check(monitor.run(conn, now=NOW + 120, opener=opener, log=lambda m: None) == 0 and len(opened) == 1,
          "the next tick does not open it again")
    late = boost("S", "throw-late", NOW + 600)
    conn.commit()
    check(monitor.run(conn, now=NOW + 700, opener=opener, log=lambda m: None) == 0 and len(opened) == 1,
          "a later throwaway boost extending the burst opens no second issue")
    ids = conn.execute("SELECT event_ids FROM monitor_incidents").fetchone()[0]
    check(late in ids, "…and is folded into the incident")

    def boom(t, b):
        raise RuntimeError("gh down")
    for i in range(8):
        boost("T", f"t2{i}", NOW + 86400 + i * 60)
    conn.commit()
    check(monitor.run(conn, now=NOW + 86400 + 600, opener=boom, log=lambda m: None) == 0
          and conn.execute("SELECT COUNT(*) FROM monitor_incidents").fetchone()[0] == 1,
          "a failed open records nothing, so the next tick tries again")

print(f"\n{len(failures)} failure(s)" if failures else "\nall passed")
sys.exit(1 if failures else 0)

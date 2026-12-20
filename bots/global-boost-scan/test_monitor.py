#!/usr/bin/env python3
"""monitor.py over a fixture box database: the burner-key rule (a key new to
the index, no profile once looked up, no zap receipt; excluded and duplicate
boosts out), the report's lines and ids, one issue per incident with a later
boost folded in, and a dry run opening nothing.
Run: python3 test_monitor.py (from this directory).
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
HEX = lambda i: f"{i:064x}"   # noqa: E731
with tempfile.TemporaryDirectory() as tmp:
    conn = db.connect(os.path.join(tmp, "box.db"), apply_exclusions=False)
    conn.execute("INSERT INTO shows (podcast_guid, title) VALUES ('S','Show S'),('T','Show T'),('U','Show U')")
    conn.execute("INSERT INTO episodes (item_guid, podcast_guid, title) VALUES ('ep1','S','Episode One')")
    n = [0]

    def boost(show, pk, at, sats=1000, src="amount_tag", msg="test", excluded=0, dup=None, item="ep1"):
        n[0] += 1
        eid = HEX(n[0])
        conn.execute("""INSERT INTO boosts (event_id, booster_pubkey, created_at, sats, podcast_guid,
                        item_guid, message, amount_source, client_id, excluded, dup_of)
                        VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                     (eid, pk, at, sats, show, item, msg, src, "itdv", excluded, dup))
        return eid

    def looked(pk, name=None):
        if name is None:
            conn.execute("INSERT INTO enrich_failed (kind, id, last_try) VALUES ('profile', ?, ?)", (pk, NOW))
        else:
            conn.execute("INSERT INTO profiles (pubkey, name, checked_at) VALUES (?, ?, ?)", (pk, name, NOW))

    # S: three burner keys within two hours, one more with a zap receipt (real sats: fine).
    burners = [HEX(1000 + i) for i in range(4)]
    for i, pk in enumerate(burners):
        looked(pk)
        boost("S", pk, NOW - 7200 + i * 600, src="zap_receipt" if i == 3 else "amount_tag",
              item=None if i == 2 else "ep1")
    # A brand-new member WITH a profile, no receipt (an OnlyBoosts or LB first boost): not flagged.
    newbie = HEX(2000)
    looked(newbie, "Alice")
    boost("S", newbie, NOW - 3000, msg="first boost!")
    # A long-standing booster with no profile, boosting today: their key is not new.
    veteran = HEX(3000)
    looked(veteran)
    boost("S", veteran, NOW - 30 * 86400)
    boost("S", veteran, NOW - 3000)
    # A new key not yet looked up: waits for the next tick.
    fresh = HEX(4000)
    boost("T", fresh, NOW - 600)
    # U: burners, but one excluded and one a duplicate.
    for i in range(2):
        pk = HEX(5000 + i)
        looked(pk)
        boost("U", pk, NOW - 3600 + i * 60, excluded=1 if i == 0 else 0, dup=HEX(1) if i == 1 else None)
    # S long ago: outside the lookback.
    old = HEX(6000)
    looked(old)
    boost("S", old, NOW - 10 * 86400)
    conn.commit()

    runs = monitor.burner_boosts(conn, NOW)
    check(len(runs) == 1 and runs[0][0]["guid"] == "S" and len(runs[0]) == 3,
          f"one incident, on S, of the three unbacked burner boosts: {[(r[0]['guid'], len(r)) for r in runs]}")
    pks = {r["booster_pubkey"] for r in runs[0]}
    check(burners[3] not in pks, "a zap receipt clears a burner (real sats are fine)")
    check(newbie not in pks and veteran not in pks, "a new key with a profile, and an old key, are never flagged")
    conn.execute("INSERT INTO enrich_failed (kind, id, last_try) VALUES ('profile', ?, ?)", (fresh, NOW))
    conn.commit()
    check(any(r[0]["guid"] == "T" for r in monitor.burner_boosts(conn, NOW)),
          "a key flagged once its profile lookup has come back empty")
    conn.execute("DELETE FROM enrich_failed WHERE id=?", (fresh,))
    conn.commit()
    one = monitor.burner_boosts(conn, NOW)
    check(len(one) == 1, "…and not before")

    title, body = monitor.report(conn, runs[0])
    check("3 burner-key boosts on Show S" in title, f"title: {title}")
    check("Nothing has been hidden" in body and "`S`" in body and "`ep1`" in body,
          "says nothing was hidden; the show's and the episode's guids are printed")
    first = runs[0][0]
    check(f"`{first['event_id']}`" in body and "https://njump.me/nevent1" in body and "`npub1" in body,
          "each boost has its hex id, a nevent link and its npub")
    check("no episode named (1)" in body and "the show itself" in body, "a boost on the show itself is listed")
    check("amount_tag: 3" in body, "the sats evidence is in the body")
    _, solo = monitor.report(conn, runs[0][:1])
    check("**1 boost on Show S**" in solo and "a key new" in solo, "one boost reads in the singular")

    opened = []
    opener = lambda t, b: (opened.append(t), "https://github.com/x/1")[1]  # noqa: E731
    check(monitor.run(conn, now=NOW, dry_run=True, opener=opener, log=lambda m: None) == 1 and not opened,
          "a dry run opens nothing")
    check(monitor.run(conn, now=NOW, opener=opener, log=lambda m: None) == 1 and len(opened) == 1,
          "the incident opens one issue")
    check(monitor.run(conn, now=NOW + 120, opener=opener, log=lambda m: None) == 0 and len(opened) == 1,
          "the next tick does not open it again")
    late_pk = HEX(7000)
    looked(late_pk)
    late = boost("S", late_pk, NOW + 600)
    conn.commit()
    check(monitor.run(conn, now=NOW + 700, opener=opener, log=lambda m: None) == 0 and len(opened) == 1,
          "a later burner boost on the same show within the fold opens no second issue")
    ids = conn.execute("SELECT event_ids FROM monitor_incidents").fetchone()[0]
    check(late in ids, "…and is folded into the incident")

    def boom(t, b):
        raise RuntimeError("gh down")
    pk = HEX(8000)
    looked(pk)
    boost("T", pk, NOW + 86400)
    conn.commit()
    check(monitor.run(conn, now=NOW + 86400 + 600, opener=boom, log=lambda m: None) == 0
          and conn.execute("SELECT COUNT(*) FROM monitor_incidents").fetchone()[0] == 1,
          "a failed open records nothing, so the next tick tries again")

print(f"\n{len(failures)} failure(s)" if failures else "\nall passed")
sys.exit(1 if failures else 0)

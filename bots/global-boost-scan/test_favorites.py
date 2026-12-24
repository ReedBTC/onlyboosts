#!/usr/bin/env python3
"""favorites.py: the tag parse (against the site's reference parser's rules),
the replaceable rule, absence-is-not-removal, and the D1 projection with
exclusions and aliases, over a fixture database built through db.connect with
D1 stubbed. Run: python3 test_favorites.py  (from this directory).
"""
import json
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "..", "shared"))
import db                     # noqa: E402
import d1_sync                # noqa: E402
import favorites as fv        # noqa: E402

failures = []


def check(cond, msg):
    (print("  ok  ", msg) if cond else (failures.append(msg), print("  FAIL", msg)))


ALBUM = "2B62EF49-FCFF-523C-B81A-0A7DDE2B0609"
album = ALBUM.lower()
SHOW = "60e9fcee-0285-5ba9-870f-7e4c381ef846"
BANNED = "afbaa6da-4219-55dd-934a-96e0bc79c442"
PHANTOM = "11111111-2222-3333-4444-555555555555"
A, B, C = "a" * 64, "b" * 64, "c" * 64

print("parse")
tags = [
    ["d", "x"], ["alt", "favorites"],
    ["medium", "music"],
    ["i", f"podcast:guid:{ALBUM}"],                                         # feed favorite, opens a run
    ["i", "podcast:item:guid:track-1"],                                     # legacy: the album above
    ["i", f"podcast:guid:{ALBUM}", "podcast:item:guid:https://x.test/ep/42"],  # item favorite, URL guid
    ["i", f"podcast:guid:{SHOW}", "podcast:item:guid:Song-A"],              # item favorite: opens no run
    ["i", "podcast:item:guid:track-2"],                                     # still the ALBUM's run
    ["i", f"podcast:guid:{SHOW}", "something-new:xyz"],                     # unreadable slot 2: neither
    ["i", "podcast:publisher:guid:pub-1"],                                  # artist: skipped
    ["medium", "podcast"],                                                  # ends the run
    ["i", "podcast:item:guid:orphan"],                                      # legacy, no feed
    ["i", f"podcast:guid:{ALBUM}"],                                         # repeat: once
    ["k", "podcast:guid"], ["i", "not-a-kind:1"], ["i"],
]
rows = fv.parse_entries(tags)
check(rows[0] == (album, ""), "a feed favorite, its guid lowercased")
check((album, "track-1") in rows, "a legacy item takes the feed favorite above it")
check((album, "https://x.test/ep/42") in rows, "an item favorite keeps a URL item guid exactly")
check((SHOW, "Song-A") in rows, "item guid case kept")
check((album, "track-2") in rows, "an item favorite opens no legacy run")
check(not any(f == SHOW and i == "" for f, i in rows), "an unreadable position 2 is not a feed favorite")
check(not any("pub-1" in (f + i) for f, i in rows), "an artist entry is skipped")
check(("", "orphan") in rows, "a medium tag ends the run: legacy item with no feed")
check(rows.count((album, "")) == 1, "a repeated entry is stored once")
check(len(rows) == 6, f"six rows in all ({len(rows)})")
check(fv.parse_entries([]) == [] and fv.parse_entries(None) == [], "no tags, no rows")

print("newest")
ev = lambda pk, ca, eid, t=(): {"kind": 10333, "pubkey": pk, "created_at": ca, "id": eid, "tags": list(t)}
best = fv.newest_by_author([ev(A, 10, "e2"), ev(A, 20, "e9"), ev(A, 20, "e1"), ev(B, 5, "b1"),
                            {"kind": 1, "pubkey": C, "created_at": 99, "id": "x", "tags": []}])
check(best[A]["id"] == "e1", "newest created_at wins, then the lower id")
check(set(best) == {A, B}, "another kind is ignored")

print("store")
tmp = tempfile.mkdtemp()
conn = db.connect(os.path.join(tmp, "t.db"))
fv.ensure(conn)
fi = lambda f: ["i", f"podcast:guid:{f}"]
item = lambda f, i: ["i", f"podcast:guid:{f}", f"podcast:item:guid:{i}"]
fv.store(conn, {A: ev(A, 100, "a1", [fi(SHOW), item(album, "t1")]),
                B: ev(B, 100, "b1", [item(BANNED, "t9"), item(PHANTOM, "t5"), item(album, "t1")]),
                C: ev(C, 100, "c1", [item(album, "t1")])}, 1000)
r, u = fv.store(conn, {A: ev(A, 50, "a0", [])}, 2000)
check((r, u) == (0, 1), "an older list does not replace")
held = json.loads(conn.execute("SELECT entries FROM favorite_lists WHERE pubkey=?", (A,)).fetchone()[0])
check(len(held) == 2, "...and the held entries stay")
fv.store(conn, {A: ev(A, 100, "a1", [fi(SHOW), item(album, "t1")])}, 3000)
check(conn.execute("SELECT COUNT(*) FROM favorite_lists").fetchone()[0] == 3,
      "authors not seen on a pass keep their lists")

print("projection and push")
conn.execute("INSERT INTO excluded_ids (kind, id, reason) VALUES ('show', ?, 'test')", (BANNED,))
conn.execute("INSERT INTO excluded_ids (kind, id, reason) VALUES ('booster', ?, 'test')", (C,))
conn.execute("INSERT INTO guid_aliases (raw_guid, canonical_guid) VALUES (?, ?)", (PHANTOM, SHOW))
conn.commit()
proj = fv.projections(conn)
check(proj[C][1] == [], "an excluded booster projects no rows")
check(not any(f == BANNED for f, _ in proj[B][1]), "an entry naming an excluded show is dropped")
check((SHOW, "t5") in proj[B][1], "an aliased feed guid projects as the show it became")

sent = []


def stub(url, hdr, sql):
    sent.append(sql)
    return True, None


done, tried, n = fv.push(conn, ("u", {}), stub, d1_sync.q, log=lambda m: None)
check((done, tried) == (3, 3), f"first push lands every author ({done}/{tried})")
check(n == 2 + 2 + 0, f"row count ({n})")
check("CREATE TABLE IF NOT EXISTS favorites" in sent[0], "the D1 table creates itself")
body = "\n".join(sent[1:])
check(body.count("DELETE FROM favorites WHERE pubkey=") == 3, "each author replaced whole")
check(f"'{C}'" in body and body.count(f"({d1_sync.q(C)},") == 0, "the excluded booster's rows are deleted, none inserted")
check("content" not in body, "nothing of content reaches D1")
sent.clear()
check(fv.push(conn, ("u", {}), stub, d1_sync.q, log=lambda m: None) == (0, 0, 0) and not sent,
      "a quiet tick sends nothing")
conn.execute("DELETE FROM excluded_ids WHERE kind='booster'")
conn.commit()
done, tried, n = fv.push(conn, ("u", {}), stub, d1_sync.q, log=lambda m: None)
check((done, tried, n) == (1, 1, 1), "removing an exclusion re-pushes that author alone")
fv.store(conn, {A: ev(A, 200, "a2", [])}, 4000)
sent.clear()
done, tried, n = fv.push(conn, ("u", {}), stub, d1_sync.q, log=lambda m: None)
check((done, n) == (1, 0) and "INSERT" not in sent[-1], "a newer list with no public entries removes the rows")
fail = lambda url, hdr, sql: (("CREATE" in sql), "boom")
fv.store(conn, {B: ev(B, 300, "b3", [fi(SHOW)])}, 5000)
check(fv.push(conn, ("u", {}), fail, d1_sync.q, log=lambda m: None)[0] == 0, "a failed push lands nothing")
check(fv.push(conn, ("u", {}), stub, d1_sync.q, log=lambda m: None)[0] == 1, "...and is retried next tick")

print("due")
check(fv.due(conn, 10_000, db.get_meta), "never read: due")
db.set_meta(conn, fv.READ_META, 10_000)
check(not fv.due(conn, 10_000 + 600, db.get_meta), "read ten minutes ago: not due")
check(fv.due(conn, 10_000 + fv.READ_EVERY, db.get_meta), "an hour on: due")

print()
print("FAILED:" if failures else "all passed", *failures, sep="\n  ")
sys.exit(1 if failures else 0)

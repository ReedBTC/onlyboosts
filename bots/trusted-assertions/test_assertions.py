#!/usr/bin/env python3
"""onlyboosts_assertions.py: who may be a subject, the tags, republish on
change, and the kind-5 withdrawal, over a fixture database built through
db.connect. Run: python3 test_assertions.py  (from this directory)."""
import json
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import onlyboosts_assertions as ta  # noqa: E402
db = ta.db

failures = []


def check(cond, msg):
    (print("  ok  ", msg) if cond else (failures.append(msg), print("  FAIL", msg)))


SHOW, ALBUM, PHANTOM, OLD, BANNED, LIST = (
    "Aa000000-0000-0000-0000-000000000001", "b0000000-0000-0000-0000-000000000002",
    "c0000000-0000-0000-0000-000000000003", "d0000000-0000-0000-0000-000000000004",
    "e0000000-0000-0000-0000-000000000005", "f0000000-0000-0000-0000-000000000006")
conn = db.connect(os.path.join(tempfile.mkdtemp(), "t.db"), apply_exclusions=False)
conn.executemany("INSERT INTO shows (podcast_guid, title, medium, publisher_guid) VALUES (?,?,?,?)", [
    (SHOW, "A Show", "podcast", None), (ALBUM, "An Album", "music", "pub-1"),
    (OLD, "Moved", "podcast", None), (BANNED, "Banned", "podcast", None)])
conn.execute("INSERT INTO publishers (publisher_guid, title) VALUES ('pub-1', 'An Artist')")
conn.executemany("INSERT INTO episodes (item_guid, podcast_guid, title) VALUES (?,?,?)", [
    ("ep-1", SHOW, "Episode One"), ("song-1", ALBUM, "Song One"), ("shared", SHOW, "Shared")])
conn.execute("INSERT INTO guid_aliases (raw_guid, canonical_guid) VALUES (?,?)", (OLD, SHOW))
conn.execute("INSERT INTO excluded_ids (kind, id, reason) VALUES ('show', ?, 't')", (BANNED,))
conn.execute("INSERT INTO playlists (playlist_guid) VALUES (?)", (LIST,))
n = 0


def boost(pk, guid, item, sats, canon=None, excluded=0):
    global n
    n += 1
    conn.execute("INSERT INTO boosts (event_id, booster_pubkey, created_at, sats, podcast_guid, item_guid,"
                 " canonical_guid, excluded) VALUES (?,?,?,?,?,?,?,?)",
                 (f"e{n}", pk, 1000 + n, sats, guid, item, canon, excluded))


boost("a" * 64, SHOW, "ep-1", 100)
boost("b" * 64, SHOW, "ep-1", 50)
boost("a" * 64, OLD, "ep-1", 25, canon=SHOW)        # a merged guid counts under its show
boost("a" * 64, ALBUM, "song-1", 10)
boost("a" * 64, PHANTOM, "x", 5)                     # no titled shows row
boost("a" * 64, BANNED, None, 5, excluded=1)
boost("a" * 64, LIST, None, 5)                       # a playlist is never a subject
boost("a" * 64, "unknown:zz", "zz", 5)
boost("a" * 64, SHOW, "shared", 1)
boost("a" * 64, ALBUM, "shared", 1)                  # the same item guid under two feeds
conn.commit()

subs = ta.subjects(conn)
F = ta.FEED
check(subs[F + SHOW]["fig"][:3] == (176, 4, 2), f"a show counts its merged guid's boosts ({subs[F + SHOW]['fig'][:3]})")
check(F + SHOW in subs and F + SHOW.lower() not in subs, "the guid keeps its case")
check(F + OLD not in subs, "a merged guid is never a subject")
check(F + PHANTOM not in subs, "a guid no index resolved to a feed is not a subject")
check(F + BANNED not in subs and F + LIST not in subs, "an excluded show and a playlist are not subjects")
check(not any("unknown:" in d for d in subs), "no unknown: slot")
check(ta.ITEM + "ep-1" in subs and ta.ITEM + "shared" not in subs, "an item guid under two feeds is skipped")
check(subs[ta.PUBLISHER + "pub-1"]["fig"][:3] == (11, 2, 1), "the artist sums its music albums")
check(ta.subjects(conn, floor=2).keys() == {F + SHOW, ta.ITEM + "ep-1"}, "the booster floor")

t = ta.tags_for(ta.ITEM + "song-1", subs[ta.ITEM + "song-1"])
names = [x[0] for x in t]
check(names.index("boost_amount") < names.index("boost_cnt") < names.index("booster_cnt"), "sats, boosts, boosters")
check(["i", F + ALBUM] in t and ["k", "podcast:item:guid"] in t and ["k", "podcast:guid"] in t,
      "an item names its feed in a second i tag, with both k tags")
check(t[1][2].endswith(f"?show={ALBUM}") and "song Song One" in t[-1][1], "the url hint and the alt text")

conn.execute("INSERT INTO shows (podcast_guid, title, medium) VALUES ('nameless', NULL, 'podcast')")
conn.execute("INSERT INTO shows (podcast_guid, title, medium, podroll_status) VALUES ('gone', 'Gone', 'podcast', 'http-410')")
conn.execute("INSERT INTO episodes (item_guid, podcast_guid, title) VALUES ('gone-ep', 'gone', 'x')")
boost("a" * 64, "nameless", None, 3)
boost("a" * 64, "gone", "gone-ep", 3)
conn.commit()
NOW = 2_000_000_000
fresh_pi = {"gone": {"found": True, "last_good": NOW - 86400}}
stale_pi = {"gone": {"found": True, "last_good": NOW - 200 * 86400}}
check(F + "nameless" in ta.subjects(conn, now=NOW), "a feed with no title is still a subject")
check(F + "gone" in ta.subjects(conn, now=NOW), "our read found it gone but PI was not asked: kept")
check(F + "gone" in ta.subjects(conn, dead_info=fresh_pi, now=NOW), "gone to us, fetched by PI yesterday: kept")
sd = ta.subjects(conn, dead_info=stale_pi, now=NOW)
check(F + "gone" not in sd and ta.ITEM + "gone-ep" not in sd, "gone to us and to PI for 200 days: dead, its items too")
check(F + "gone" not in ta.subjects(conn, dead_info={"gone": {"found": False}}, now=NOW), "gone to us, PI does not list it: dead")
check(not ta.is_dead("http-502", {"found": False}, NOW), "a 5xx is never dead")
c2 = ta.pi_lookup(["gone", "x"], {"x": {"at": NOW - 60}}, NOW, lambda g: {"id": 1, "lastGoodHttpStatusTime": 5})
check(c2["gone"]["last_good"] == 5 and c2["x"] == {"at": NOW - 60}, "PI is asked at most weekly")
c3 = ta.pi_lookup(["gone"], {}, NOW, lambda g: 1 / 0)
check(c3 == {}, "a failed PI call leaves the feed unasked, so not dead")
t2 = ta.tags_for(F + "nameless", ta.subjects(conn, now=NOW)[F + "nameless"])
check(t2[-1][1] == "OnlyBoosts Nostr boost stats for a podcast", "the alt text without a title")
subs = ta.subjects(conn, dead_info=stale_pi, now=NOW)
pub, gone = ta.plan(subs, {})
check(len(pub) == len(subs) and gone == [], "first run publishes everything")
state = {d: h for d, _, h in pub}
check(ta.plan(subs, state) == ([], []), "a quiet run publishes nothing")
boost("c" * 64, SHOW, "ep-1", 7)
conn.commit()
pub, _ = ta.plan(ta.subjects(conn, dead_info=stale_pi, now=NOW), state)
check(sorted(d for d, _, _ in pub) == [F + SHOW, ta.ITEM + "ep-1"], "a new boost republishes its show and item alone")
conn.execute("INSERT INTO excluded_ids (kind, id, reason) VALUES ('episode', 'ep-1', 't')")
conn.commit()
_, gone = ta.plan(ta.subjects(conn, dead_info=stale_pi, now=NOW), state)
check(gone == [ta.ITEM + "ep-1"], "a new exclusion withdraws the subject")
dele = ta.deletion(gone, 1)
check(dele["kind"] == 5 and dele["tags"][0] == ["a", f"30385:{ta.SERVICE_PUBKEY}:podcast:item:guid:ep-1"],
      "the withdrawal names the coordinate in an a tag")

k0, k10002 = ta.profile_events(1)
check(json.loads(k0["content"])["nip05"] == "stats-alltime@onlyboosts.social" and "lud16" not in k0["content"],
      "the profile names the NIP-05 and carries no lightning address")
check(k10002["tags"] == [["r", "wss://relay.onlyboosts.social"]], "the relay list is the relay the assertions live on")

print()
print("FAILED:" if failures else "all passed", *failures, sep="\n  ")
sys.exit(1 if failures else 0)

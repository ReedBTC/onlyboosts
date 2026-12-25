#!/usr/bin/env python3
"""The Music Index fallback for a show guid Podcast Index does not hold: the
record's shape, could-not-ask versus missing, the row it writes (never a feed
URL), and Podcast Index replacing it later. Music Index is stubbed.
Run: python3 test_enrich_mi.py  (from this directory)."""
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "..", "shared"))
import db      # noqa: E402
import enrich  # noqa: E402

failures = []


def check(cond, msg):
    (print("  ok  ", msg) if cond else (failures.append(msg), print("  FAIL", msg)))


G = "0e9b6fae-b1ad-4cfd-aab2-b2f65f67c7f9"
REC = {"feed_guid": G, "feed_url": "https://evil.test/feed.xml", "title": " Jon Ross - Music ",
       "raw_medium": "music", "release_artist": "Jon Ross", "language": "en-US",
       "description": "<p>A collection</p>", "image_url": "https://x.test/a.png",
       "episode_count": 1, "newest_item_at": 1797650668, "publisher_feed_guid": "pub-9"}


class Resp:
    def __init__(self, code, body=None):
        self.status_code, self.body = code, body

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"http {self.status_code}")

    def json(self):
        return self.body


class Session:
    def __init__(self, resp):
        self.resp, self.urls = resp, []

    def get(self, url, **kw):
        self.urls.append((url, kw.get("timeout")))
        if isinstance(self.resp, Exception):
            raise self.resp
        return self.resp


RSS_OK = f"<rss><channel><title>x</title><podcast:guid>{G.upper()}</podcast:guid><item><podcast:guid>no</podcast:guid></item></channel></rss>"
RSS_OTHER = "<rss><channel><podcast:guid>11111111-2222-3333-4444-555555555555</podcast:guid></channel></rss>"
RSS_ITEM_ONLY = f"<rss><channel><title>x</title><item><podcast:guid>{G}</podcast:guid></item></channel></rss>"
fetched = []


def feed(xml):
    return lambda url: (fetched.append(url), xml)[1]


print("the record")
s = Session(Resp(200, {"data": REC}))
show, asked, verified = enrich.resolve_show_mi(G, s, fetch=feed(None))
check(asked and show["title"] == "Jon Ross - Music", "a known guid is named, title trimmed")
check(verified == "could-not-fetch" and show["feed_url"] is None and show["feed_id"] is None and show["itunes_id"] is None,
      "⚠️ an unverified feed URL stays out of feed_url, and no feed id or iTunes id")
check(show["mi_feed_url"] == "https://evil.test/feed.xml" and fetched == ["https://evil.test/feed.xml"],
      "Music Index's URL is held apart, and we fetch it ourselves")
sv, _, v = enrich.resolve_show_mi(G, Session(Resp(200, {"data": REC})), fetch=feed(RSS_OK))
check(v == "match" and sv["feed_url"] == "https://evil.test/feed.xml",
      "the RSS declares the guid (any case): verified, it becomes feed_url")
sm, _, v = enrich.resolve_show_mi(G, Session(Resp(200, {"data": REC})), fetch=feed(RSS_OTHER))
check(v == "mismatch" and sm["feed_url"] is None, "the RSS declares another guid: stays out")
si, _, v = enrich.resolve_show_mi(G, Session(Resp(200, {"data": REC})), fetch=feed(RSS_ITEM_ONLY))
check(v == "mismatch" and si["feed_url"] is None, "an item's guid is not the channel's")
sn, _, v = enrich.resolve_show_mi(G, Session(Resp(200, {"data": {**REC, "feed_url": None}})), fetch=feed(RSS_OK))
check(v == "no-url" and sn["feed_url"] is None, "no URL from Music Index: nothing to verify")
check(enrich.rss_channel_guid(f"<channel><podcast:guid><![CDATA[ {G} ]]></podcast:guid>") == G, "a CDATA guid")
check(enrich.resolve_show_mi(G, Session(Resp(200, {"data": {**REC, "raw_medium": "musicL"}})))[0] is None,
      "a musicL playlist makes no row: a playlist is never a show")
check(show["author"] == "Jon Ross" and show["medium"] == "music" and show["language"] == "en",
      "artist, medium and language")
check(show["image"] == "https://x.test/a.png" and show["description"] == "A collection", "image and plain-text description")
check(show["track_count"] == 1 and show["track_count_src"] == "mi" and show["meta_src"] == "mi", "track count and the markers")
check("publisher_guid" not in show, "no publisher guid (no publishers row to link to)")
check(s.urls[0][0].endswith(f"/music/v1/feeds/{G}") and s.urls[0][1] == enrich.MI_TIMEOUT, "one bounded call by guid")
check("value_blocks" not in s.urls[0][0], "nothing asks for value blocks")

check(enrich.resolve_show_mi(G, Session(Resp(404))) == (None, True, None), "404: asked, and missing")
check(enrich.resolve_show_mi(G, Session(Resp(502))) == (None, False, None), "502: could not ask")
check(enrich.resolve_show_mi(G, Session(TimeoutError("slow"))) == (None, False, None), "timeout: could not ask")
check(enrich.resolve_show_mi(G, Session(Resp(200, {"oops": 1}))) == (None, False, None), "no record in a 200: could not ask")
check(enrich.resolve_show_mi(G, Session(Resp(200, {"data": {**REC, "feed_guid": "other"}})), fetch=feed(None))[0] is None,
      "a record for another guid is not this show")
check(enrich.resolve_show_mi(G, Session(Resp(200, {"data": {**REC, "title": "  "}})), fetch=feed(None))[0] is None,
      "a record with no title makes no row")
check(enrich.resolve_show_mi(G.upper(), Session(Resp(200, {"data": REC})), fetch=feed(None))[0]["podcast_guid"] == G.upper(),
      "the guid is kept as we hold it")
check(enrich.resolve_show_mi(G, Session(Resp(200, {"data": {**REC, "episode_count": 0}})), fetch=feed(None))[0]["track_count"] is None,
      "a zero count is unknown")

print("the row")
conn = db.connect(os.path.join(tempfile.mkdtemp(), "t.db"), apply_exclusions=False)
db.upsert_show(conn, show)
r = conn.execute("SELECT * FROM shows WHERE podcast_guid=?", (G,)).fetchone()
check(r["title"] == "Jon Ross - Music" and r["feed_url"] is None and r["mi_feed_url"] == "https://evil.test/feed.xml",
      "unverified: written with no feed URL, Music Index's URL held apart")
check(r["meta_src"] == "mi" and r["track_count_src"] == "mi" and r["discovered_via"] == "boost", "marked mi; arrived by a boost")
check(db.show_meta_src(conn, G) == "mi" and db.show_meta_src(conn, "nope") is None, "show_meta_src")
pi = {"podcast_guid": G, "title": "Jon Ross Music", "image": None, "artwork": None,
      "feed_url": "https://www.doerfelverse.com/x.xml", "feed_id": 7, "itunes_id": None,
      "medium": "music", "author": "Jon Ross", "language": "en", "description": None,
      "newest_item_ts": None, "track_count": 2}
db.upsert_show(conn, pi)
r = conn.execute("SELECT * FROM shows WHERE podcast_guid=?", (G,)).fetchone()
check(r["feed_url"] == "https://www.doerfelverse.com/x.xml" and r["meta_src"] is None and r["track_count_src"] == "pi",
      "Podcast Index answering later replaces the row and clears the marker")

db.upsert_show(conn, sv)
check(conn.execute("SELECT feed_url FROM shows WHERE podcast_guid=?", (G,)).fetchone()[0] == "https://evil.test/feed.xml",
      "verified: the row carries it as feed_url")

print("the refresh")
import onlyboosts_globalscan as gs  # noqa: E402
conn.execute("INSERT INTO shows (podcast_guid, title, meta_src, checked_at, updated_at) VALUES ('m1', 'Old', 'mi', 0, 0)")
conn.execute("INSERT INTO shows (podcast_guid, title, feed_url, meta_src, checked_at, updated_at) VALUES ('m2', 'Verified', 'https://v.test/f', 'mi', 0, 0)")
conn.execute("INSERT INTO shows (podcast_guid, title, checked_at, updated_at) VALUES ('p1', 'Kept', 0, 0)")
conn.execute("UPDATE shows SET checked_at=0 WHERE podcast_guid=?", (G,))
for n, g in enumerate(("m1", "m2", "p1")):
    conn.execute("INSERT INTO boosts (event_id, booster_pubkey, created_at, sats, podcast_guid) VALUES (?,?,?,?,?)",
                 (f"e{n}", "a" * 64, 1000, 10, g))
conn.commit()
asked = []
enrich.resolve_show, real_rs = (lambda g, k, s, **kw: None), enrich.resolve_show
answers = {"m1": "match", "m2": "could-not-fetch"}
enrich.resolve_show_mi, real_mi = (lambda g: (asked.append(g), ({**show, "podcast_guid": g, "title": "New"}, True, answers[g]))[1]), enrich.resolve_show_mi
try:
    gs._refresh_shows(conn, "k", "s")
finally:
    enrich.resolve_show, enrich.resolve_show_mi = real_rs, real_mi
check(sorted(asked) == ["m1", "m2"], f"only the Music Index rows re-ask Music Index ({asked})")  # G has no boost: not due
check(conn.execute("SELECT title FROM shows WHERE podcast_guid='m1'").fetchone()[0] == "New", "and is refreshed")
check(conn.execute("SELECT title, feed_url FROM shows WHERE podcast_guid='m2'").fetchone()[:] == ("Verified", "https://v.test/f"),
      "a verified feed that did not answer this time keeps its row and URL")
check(conn.execute("SELECT title FROM shows WHERE podcast_guid='p1'").fetchone()[0] == "Kept",
      "a Podcast Index row PI missed is kept as it was")

print()
print("FAILED:" if failures else "all passed", *failures, sep="\n  ")
sys.exit(1 if failures else 0)

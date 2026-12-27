#!/usr/bin/env python3
"""playlists.py, the playlist rows in db.py and d1_sync's playlist projection,
over a fixture database built from the real schema through db.connect, with
every fetch stubbed. Run: python3 test_playlists.py  (from this directory).
"""
import json
import os
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "..", "shared"))
import db                     # noqa: E402
import d1_sync                # noqa: E402
import playlists as pl        # noqa: E402

failures = []


def check(cond, msg):
    (print("  ok  ", msg) if cond else (failures.append(msg), print("  FAIL", msg)))


NOW = int(time.time())
LIST = "c4194418-e8f0-4c1e-9d4b-6a8a1c0e2f11"
ALBUM = "2b62ef49-fcff-523c-b81a-0a7dde2b0609"
OTHER = "60e9fcee-0285-5ba9-870f-7e4c381ef846"
BANNED = "afbaa6da-4219-55dd-934a-96e0bc79c442"
SONG_A = "2f1fabc9-54c0-4e96-93d8-98737356b448"
SONG_B = "4554be73-db5e-40b1-aa1f-ff34fe39f1bf"
SONG_C = "a2bf5272-8811-4882-aa39-a730c290af4d"
REED_NPUB = "npub1xgyjasdztryl9sg6nfdm2wcj0j3qjs03sq7a0an32pg0lr5l6yaqxhgu7s"
REED_HEX = "32092ec1a258c9f2c11a9a5bb53b127ca20941f1803dd7f6715050ff8e9fd13a"
OTHER_NPUB = "npub1u6h46jatm7dwdxtlk6m7k5wd6aj2t4qmp2djtfdj8p5smm9v0u3qukwwl3"

# v4vmusic's shape: the podcast prefix bound to a non-standard URI, no items.
V4V_XML = f"""<?xml version="1.0"?>
<rss xmlns:podcast="https://podcastindex.org/namespace/1.0-nonstandard"
     xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"
     xmlns:atom="http://www.w3.org/2005/Atom"><channel>
  <title>Boostagram Ball &amp; Friends</title>
  <atom:link href="https://example.invalid/self.xml" rel="self"/>
  <link>https://v4vmusic.example/playlist</link>
  <description><![CDATA[<p>Songs from the ball</p>]]></description>
  <itunes:author>Kolomona</itunes:author>
  <itunes:image href="https://example.invalid/art.png"/>
  <lastBuildDate>Mon, 15 Dec 2026 12:00:00 GMT</lastBuildDate>
  <podcast:medium>MusicL</podcast:medium>
  <podcast:guid>{LIST}</podcast:guid>
  <podcast:txt purpose="source-feed">https://example.invalid/show.xml</podcast:txt>
  <podcast:person role="host">{OTHER_NPUB}</podcast:person>
  <podcast:txt purpose="npub">{REED_NPUB}</podcast:txt>
  <podcast:value type="lightning" method="keysend" suggested="0.00000005000">
    <podcast:valueRecipient name="Kolomona" type="node" address="02abc" split="95"/>
    <podcast:valueRecipient name="App" type="node" address="03def" split="5" fee="true"/>
  </podcast:value>
  <podcast:publisher>
    <podcast:remoteItem medium="publisher" feedGuid="a778e463-ecc3-5219-8f05-f33b3983e173"/>
  </podcast:publisher>
  <podcast:remoteItem feedGuid="{ALBUM}" itemGuid="{SONG_A}" feedUrl="https://example.invalid/album.xml"/>
  <podcast:remoteItem feedGuid="{OTHER}"/>
  <podcast:remoteItem feedGuid="{ALBUM}" itemGuid="{SONG_B}"/>
  <podcast:remoteItem feedGuid="{BANNED}" itemGuid="{SONG_C}" feedUrl="https://example.invalid/banned.xml"/>
</channel></rss>"""

print("parse")
meta, items = pl.parse_playlist_feed(V4V_XML)
check(meta and meta["playlist_guid"] == LIST, "musicL found under a non-standard namespace URI, case-blind")
check([i["item_guid"] for i in items] == [SONG_A, SONG_B, SONG_C],
      "the publisher link and the whole-feed entry are not songs")
check([i["position"] for i in items] == [1, 3, 4], "a position is the entry's index in the feed")
check(meta["skipped"] == 2, "skipped entries are counted")
check(meta["owner_pubkey"] == REED_HEX, "the channel's txt purpose=npub is the owner, decoded to hex")
check(meta["link"] == "https://v4vmusic.example/playlist", "<link>, not the self-closing atom:link before it")
check(meta["author"] == "Kolomona" and meta["title"] == "Boostagram Ball & Friends", "author and title")
check(meta["updated"] == 1797336000, "lastBuildDate as epoch seconds")
v = json.loads(meta["value_json"])
check(v["method"] == "keysend" and [r["split"] for r in v["recipients"]] == [95, 5]
      and v["recipients"][1].get("fee") is True, "the channel value block, as published")
no_owner = V4V_XML.replace(f'<podcast:txt purpose="npub">{REED_NPUB}</podcast:txt>', "")
check(pl.parse_playlist_feed(no_owner)[0]["owner_pubkey"] is None,
      "a podcast:person npub is never the owner")
m2, why = pl.parse_playlist_feed(V4V_XML.replace("MusicL", "music"))
check(m2 is None and why == "medium music", "an album feed is not a playlist")
check(meta["source_feed"] == "https://example.invalid/show.xml", "the channel's source-feed txt")
check(meta["language"] is None, "no <language> is NULL, never English")
check(pl.parse_playlist_feed(V4V_XML.replace("<podcast:medium>", "<language>en-US</language><podcast:medium>"))[0]
      ["language"] == "en", "<language> is kept as its primary subtag")
check(all(i["section"] is None and i["section_purpose"] is None for i in items), "no section header, no section")
# ChadF's shape: channel txt headers between the remoteItems, in document order.
CHAD_XML = V4V_XML.replace(
    f'<podcast:remoteItem feedGuid="{ALBUM}" itemGuid="{SONG_A}"',
    f'<podcast:txt purpose="episode"><![CDATA[166th  Edition]]></podcast:txt>\n'
    f'  <podcast:remoteItem feedGuid="{ALBUM}" itemGuid="{SONG_A}"').replace(
    f'<podcast:remoteItem feedGuid="{BANNED}"',
    f'<podcast:txt purpose="playcount">26 plays</podcast:txt>\n'
    f'  <podcast:txt purpose="source-feed">https://example.invalid/other.xml</podcast:txt>\n'
    f'  <podcast:remoteItem feedGuid="{BANNED}"')
cm, ci = pl.parse_playlist_feed(CHAD_XML)
check([(i["section"], i["section_purpose"]) for i in ci]
      == [("166th Edition", "episode"), ("166th Edition", "episode"), ("26 plays", "playcount")],
      "each song carries the nearest episode/playcount txt above it; other purposes are not sections")
check([i["position"] for i in ci] == [1, 3, 4], "a header is not a position")
check(cm["source_feed"] == "https://example.invalid/show.xml", "the first source-feed txt wins")
check(pl.parse_playlist_feed(CHAD_XML.replace("purpose=\"episode\">", "purpose=\"Episode\">"))[1][0]["section"]
      == "166th Edition", "purpose is matched case-blind")
check(pl.npub_hex(REED_NPUB) == REED_HEX and pl.npub_hex(REED_NPUB[:-1] + "q") is None
      and pl.npub_hex("nope") is None, "npub decoding checks the checksum")

print("sources")
PUB_XML = f"""<rss><channel><podcast:medium>publisher</podcast:medium>
  <podcast:remoteItem medium="musicL" feedGuid="{LIST}" feedUrl="https://example.invalid/one.xml"/>
  <podcast:remoteItem feedGuid="x" feedUrl="https://example.invalid/two.xml"/>
  <podcast:remoteItem medium="music" feedGuid="y" feedUrl="https://example.invalid/album.xml"/>
</channel></rss>"""
pl.fetch_feed_head = lambda url, session: (200, PUB_XML, None)
pl._get_json = lambda url, session: (200, {"playlists": [
    {"feedUrl": "https://example.invalid/bmb.xml", "ownerPubkey": REED_HEX},
    {"feedUrl": "https://example.invalid/one.xml", "ownerPubkey": "garbage"}]})
cfg = {"sources": [
    {"key": "bmb", "kind": "bmb-store", "url": "https://store.invalid"},
    {"key": "v4v", "kind": "feeds", "feeds": [{"url": "https://example.invalid/v.xml", "page": "https://p"}]},
    {"key": "chadf", "kind": "publisher", "url": "https://pub.invalid"}]}
targets, failed = pl.expand_sources(cfg, None, log=lambda m: None)
urls = [t["feed_url"] for t in targets]
check(urls == ["https://example.invalid/bmb.xml", "https://example.invalid/one.xml",
               "https://example.invalid/v.xml", "https://example.invalid/two.xml"],
      "store rows, fixed feeds, the publisher's lists; an album link and a repeat left out")
check(targets[0]["owner_pubkey"] == REED_HEX and targets[1]["owner_pubkey"] is None,
      "BMB's ownerPubkey is taken only when it is a key")
check(targets[2]["source_page"] == "https://p" and not failed, "a fixed feed keeps its page")
pl._get_json = lambda url, session: (503, None)
_, failed = pl.expand_sources(cfg, None, log=lambda m: None)
check(failed == ["bmb"], "a store that did not answer is a failed source")

print("store")
tmp = tempfile.mkdtemp()
conn = db.connect(os.path.join(tmp, "t.db"))
conn.execute("INSERT INTO shows (podcast_guid, title, image, author, feed_url, medium) "
             "VALUES (?, 'Our Album', 'https://img/album', 'The Band', 'https://example.invalid/album.xml', 'music')",
             (ALBUM,))
conn.execute("INSERT INTO episodes (item_guid, title, podcast_guid, enclosure_url, duration) "
             "VALUES (?, 'Song A', ?, 'https://a.mp3', 200)", (SONG_A, ALBUM))
conn.execute("INSERT INTO excluded_ids (kind, id) VALUES ('show', ?)", (BANNED,))
r = {"source": "v4v", "feed_url": "https://example.invalid/v.xml", "source_page": None,
     "owner_pubkey": None, "meta": meta, "items": items}
db.upsert_playlist(conn, r, NOW)
pending = db.playlist_songs_pending(conn, pl.SONG_RETRY, NOW)
check(sorted(p["item_guid"] for p in pending) == [SONG_B, SONG_C],
      "a song in `episodes` needs no lookup")
check([p["feed_url"] for p in pending if p["item_guid"] == SONG_B] == ["https://example.invalid/album.xml"],
      "an entry with no feedUrl borrows our show's")
db.store_playlist_songs(conn, [(ALBUM, SONG_B), (BANNED, SONG_C)],
                        {(ALBUM, SONG_B): {"title": "Song B", "image": None, "album_title": "Their Album",
                                           "author": "Them", "enclosure_url": "https://b.mp3",
                                           "duration": 180}}, NOW, {(ALBUM, SONG_B): "music"})
check(db.playlist_songs_pending(conn, pl.SONG_RETRY, NOW) == [], "nothing is asked twice in a day")
check([p["item_guid"] for p in db.playlist_songs_pending(conn, pl.SONG_RETRY, NOW + pl.SONG_RETRY + 1)]
      == [SONG_C], "an unanswered song is asked again after SONG_RETRY; an answered one never")
rows = db.playlist_item_rows(conn, LIST)
check([x["item_guid"] for x in rows] == [SONG_A, SONG_B], "a song in an excluded show is left out")
a, b = rows
check((a["item_title"], a["album_title"], a["author"], a["duration"], a["resolved"])
      == ("Song A", "Our Album", "The Band", 200, 1), "a song we hold carries our rows, resolved=1")
check((b["item_title"], b["album_title"], b["enclosure_url"], b["resolved"], b["item_image"])
      == ("Song B", "Our Album", "https://b.mp3", 0, "https://img/album"),
      "a looked-up song carries the cache, resolved=0; our show's title and art win")
prow = db.playlist_rows(conn)[0]
check(prow["song_count"] == 2 and prow["owner_pubkey"] == REED_HEX, "song_count counts what is shown")
check(prow["source_feed"] == "https://example.invalid/show.xml" and prow["language"] is None,
      "source_feed and language are stored")

print("failures and leaving")
db.mark_playlist_failed(conn, r["feed_url"], "err-ConnectionError", NOW)
check(conn.execute("SELECT gone, status, title FROM playlists").fetchone()[:]
      == (0, "err-ConnectionError", "Boostagram Ball & Friends"), "a failed fetch keeps the last good copy")
db.mark_playlist_failed(conn, r["feed_url"], "http-404", NOW)
check(conn.execute("SELECT gone FROM playlists").fetchone()[0] == 1
      and conn.execute("SELECT COUNT(*) FROM playlist_items").fetchone()[0] == 3,
      "a 404 marks it gone and keeps its songs")
db.upsert_playlist(conn, r, NOW)
check(db.mark_playlists_left(conn, ["chadf"], []) == 0, "another source's answer says nothing about it")
check(db.mark_playlists_left(conn, ["v4v"], ["https://example.invalid/V.xml"]) == 0,
      "still named (URL case-blind): kept")
check(db.mark_playlists_left(conn, ["v4v"], []) == 1
      and conn.execute("SELECT status FROM playlists").fetchone()[0] == "left-source",
      "its source no longer names it: gone")
db.upsert_playlist(conn, r, NOW)

print("crediting")
conn.execute("INSERT INTO boosts (event_id, booster_pubkey, created_at, sats, podcast_guid, item_guid, excluded) "
             "VALUES ('e1', 'pk', ?, 21, ?, ?, 0)", (NOW, LIST, SONG_B))
cands = db.playlist_credit_candidates(conn)
check([(c["event_id"], c["list_feed_url"]) for c in cands] == [("e1", "https://example.invalid/v.xml")],
      "a boost naming a listed playlist with no shows row is credited off its feed")

print("D1 projection")
groups = d1_sync.build_playlists_sql(conn)
check(len(groups) == 1 and groups[0][3] == 2, "the first push writes the playlist and its two songs")
stmts = groups[0][2]
check(stmts[0].startswith("DELETE FROM playlist_items WHERE playlist_guid=")
      and "INSERT OR REPLACE INTO playlists" in stmts[1], "each playlist is replaced whole")
conn.execute("UPDATE playlists SET d1_hash=?", (groups[0][1],))
check(d1_sync.build_playlists_sql(conn) == [], "nothing changed, nothing written")
conn.execute("UPDATE playlist_songs SET title='Song B (remaster)'")
check(len(d1_sync.build_playlists_sql(conn)) == 1, "a song's new title is a change")

print("playlist windows")
conn.execute("INSERT INTO boosts (event_id, booster_pubkey, created_at, sats, podcast_guid, item_guid, excluded) "
             "VALUES ('e2', 'pk2', ?, 100, ?, ?, 0), ('e3', 'pk3', ?, 7, ?, ?, 0)",
             (NOW - 40 * 86400, ALBUM, SONG_A, NOW, BANNED, SONG_C))
w = db.playlist_window_rows(conn, NOW)
check(w.get(("playlist_windows", "1w", LIST)) == (1, 21, 1, 1, NOW), "1w: e1 on song B")
check(w.get(("playlist_windows", "1y", LIST)) == (2, 121, 2, 2, NOW)
      and w.get(("playlist_windows", "all", LIST)) == (2, 121, 2, 2, NOW),
      "a 40-day boost on song A joins 1y and all; the excluded song's boost never counts")
check(("playlist_windows", "1m", LIST) in w and set(k[0] for k in w) == {"playlist_windows"}, "only this table")
stmts, ups, dels = d1_sync.build_windows_sql(w, {})
check(len(ups) == 4 and stmts[0].startswith("INSERT OR REPLACE INTO playlist_windows (range,playlist_guid,"),
      "playlist_windows rides the windows push")
conn.execute("UPDATE playlists SET gone=1")
check(db.playlist_window_rows(conn, NOW) == {}, "a gone playlist has no figures")
conn.execute("UPDATE playlists SET gone=0")

print("a playlist's own boosts (Reed 2026-12-19: counted like an album)")
SONG_X = "0d9a3a43-6c1e-4b8e-a0c4-1f0e5d4b9a77"     # a song no longer on the list
conn.execute("INSERT INTO boosts (event_id, booster_pubkey, created_at, sats, podcast_guid, item_guid, "
             "canonical_guid, excluded) VALUES ('e4', 'pk4', ?, 50, ?, NULL, NULL, 0), "
             "('e5', 'pk', ?, 9, ?, ?, ?, 0)", (NOW - 2 * 86400, LIST, NOW - 3 * 86400, LIST, SONG_X, ALBUM))
conn.execute("UPDATE boosts SET canonical_guid=? WHERE event_id='e1'", (ALBUM,))
w = db.playlist_window_rows(conn, NOW)
check(w.get(("playlist_windows", "1w", LIST)) == (3, 80, 2, 2, NOW),
      "1w: e1 once (on the list AND signed on it), the direct e4, and e5 through it off-list; "
      "boosted_songs ignores e4's NULL item")
pw = db.window_rows(conn, NOW)
check(not any(k[2] == LIST for k in pw) and ("podcast_windows", "1w", ALBUM) in pw,
      "a direct playlist boost makes no podcast_windows row; the song's album does")
check(d1_sync._podcast_upsert_sql(conn, LIST) == [], "nor a podcasts row (a reproject deletes it)")
rows = {r["event_id"]: r for r in conn.execute(d1_sync._delta_select())}
check((rows["e4"]["podcast_guid"], rows["e4"]["as_signed_guid"]) == (LIST, None)
      and (rows["e5"]["podcast_guid"], rows["e5"]["as_signed_guid"]) == (ALBUM, LIST)
      and rows["e2"]["as_signed_guid"] is None,
      "D1 gets the as-signed guid only where it differs from the effective one")
check(db.is_list_feed(conn, LIST) and not db.is_list_feed(conn, ALBUM),
      "a listed playlist is a list feed before it has a shows row")

print("changed_at (OnlyBoosts Radio refetches a playlist when it moves)")
import copy                   # noqa: E402
conn.execute("UPDATE playlists SET changed_at=NULL, content_hash=NULL")
fa = conn.execute("SELECT fetched_at FROM playlists WHERE playlist_guid=?", (LIST,)).fetchone()[0]
stamp = lambda t: db.stamp_playlist_changes(conn, t)                    # noqa: E731
changed = lambda: conn.execute("SELECT changed_at FROM playlists WHERE playlist_guid=?",  # noqa: E731
                               (LIST,)).fetchone()[0]
check(stamp(NOW + 10) == 1 and changed() == fa, "the first stamp takes fetched_at, never NULL")
check(stamp(NOW + 20) == 0 and changed() == fa, "nothing changed, nothing moves")
db.upsert_playlist(conn, r, NOW + 30)
check(stamp(NOW + 30) == 0 and changed() == fa, "an unchanged refetch moves nothing")
db.set_playlists_in_pi(conn, {LIST: False}, NOW + 40)
r_bumped = copy.deepcopy(r)
r_bumped["meta"]["updated"] = (r["meta"].get("updated") or 0) + 3600
db.upsert_playlist(conn, r_bumped, NOW + 40)
check(stamp(NOW + 40) == 0, "bookkeeping is not content: in_pi, and the curator's lastBuildDate alone")
r_swap = copy.deepcopy(r)
r_swap["items"][1]["item_guid"] = SONG_X
db.upsert_playlist(conn, r_swap, NOW + 50)
check(db.playlist_rows(conn)[0]["song_count"] == 2 and stamp(NOW + 50) == 1 and changed() == NOW + 50,
      "a swap at the same count moves it")
r_title = copy.deepcopy(r_swap)
r_title["meta"]["title"] = "Boostagram Ball, Renamed"
db.upsert_playlist(conn, r_title, NOW + 60)
check(stamp(NOW + 60) == 1 and changed() == NOW + 60, "a new title moves it")
r_art = copy.deepcopy(r_title)
r_art["meta"]["image"] = "https://img/new-cover"
db.upsert_playlist(conn, r_art, NOW + 70)
check(stamp(NOW + 70) == 1 and changed() == NOW + 70, "new art moves it")
conn.execute("UPDATE episodes SET duration=201 WHERE item_guid=?", (SONG_A,))
check(stamp(NOW + 80) == 1, "a song's own field (duration) moves it")
conn.execute("INSERT INTO excluded_ids (kind, id) VALUES ('episode', ?)", (SONG_A,))
check(stamp(NOW + 90) == 1 and changed() == NOW + 90, "a song newly excluded moves it")
conn.execute("DELETE FROM excluded_ids WHERE kind='episode' AND id=?", (SONG_A,))
db.upsert_playlist(conn, r, NOW)
stamp(NOW + 100)
check("changed_at" in d1_sync.PLAYLIST_COLS and "content_hash" not in d1_sync.PLAYLIST_COLS,
      "changed_at reaches D1; the hash stays local")
g = d1_sync.build_playlists_sql(conn)
check(g and f",{NOW + 100}," in g[0][2][1], "the pushed row carries the stamp")

print("in_pi")
answers = {LIST: {"status": "true", "feed": {"id": 7, "podcastGuid": LIST}},
           ALBUM: {"status": "true", "feed": [], "description": "No feeds match this guid."},
           OTHER: {"status": "false", "description": "Server busy"}}
real_get, real_sleep = pl.pi_get, pl.time.sleep
pl.pi_get = lambda path, params, k, s: answers[params["guid"]]
pl.time.sleep = lambda _: None
held = pl.pi_holds([LIST, ALBUM, OTHER, BANNED], "k", "s", log=lambda m: None)
check(held == {LIST: True, ALBUM: False}, "held, not held; a bad answer and an exception are left out")
db.set_playlists_in_pi(conn, held, NOW)
check(tuple(conn.execute("SELECT in_pi, pi_checked_at FROM playlists WHERE playlist_guid=?",
                   (LIST,)).fetchone()) == (1, NOW), "stored with its time")
db.set_playlists_in_pi(conn, {}, NOW + 1)
check(conn.execute("SELECT in_pi FROM playlists WHERE playlist_guid=?", (LIST,)).fetchone()[0] == 1,
      "an unanswered day keeps the last answer")
pl.pi_get, pl.time.sleep = real_get, real_sleep
check("in_pi" in d1_sync.PLAYLIST_COLS and "pi_checked_at" in d1_sync.PLAYLIST_COLS, "both reach D1")

conn.execute("UPDATE playlists SET d1_hash='x'")
conn.execute("INSERT INTO excluded_ids (kind, id) VALUES ('show', ?)", (LIST,))
g = d1_sync.build_playlists_sql(conn)
check(len(g) == 1 and g[0][1] is None and "DELETE FROM playlists" in g[0][2][1],
      "a playlist put on the exclusion list is deleted from D1")

print("opml sources and the directory (2026-12-20)")
import argparse                                   # noqa: E402
import onlyboosts_globalscan as gs                # noqa: E402
NS = 'xmlns:podcast="https://podcastindex.org/namespace/1.0"'
BMB_OPML = f"""<?xml version="1.0"?><opml version="2.0" {NS}><head><title>t</title></head><body>
  <outline type="rss" text="New One" title="New One" xmlUrl="https://bmb.invalid/new.xml" podcast:guid="AAAA-new"/>
  <outline type="rss" text="Held" title="Held" xmlUrl="https://example.invalid/v.xml" podcast:guid="{LIST}"/>
</body></opml>"""
DIR_OPML = f"""<?xml version="1.0"?><opml version="2.0" {NS}><head/><body>
  <outline text="Made on Boost Me Buddy" title="Made on Boost Me Buddy">
    <outline type="rss" text="New One" xmlUrl="https://bmb.invalid/new.xml" podcast:guid="aaaa-new"/>
  </outline>
  <outline text="Made on v4vmusic.com">
    <outline type="rss" text="Fixed" xmlUrl="https://example.invalid/v.xml"/>
    <outline type="rss" text="Only Here" xmlUrl="https://v4v.invalid/only.xml" podcast:guid="bbbb"/>
    <outline type="rss" text="Other URL" xmlUrl="https://v4v.invalid/OTHER-url.xml" podcast:guid="{LIST}"/>
  </outline>
  <outline text="Made somewhere new">
    <outline type="rss" text="Unknown" xmlUrl="https://new.invalid/x.xml"/>
  </outline>
</body></opml>"""
groups = pl.parse_opml(BMB_OPML)
check(groups[0][0] is None and [r["guid"] for r in groups[0][1]] == ["aaaa-new", LIST.lower()]
      and groups[0][1][0]["feed_url"] == "https://bmb.invalid/new.xml",
      "opml: loose outlines, guid lower-cased, feed URL kept")
dg = pl.parse_opml(DIR_OPML)
check([g for g, _ in dg] == ["Made on Boost Me Buddy", "Made on v4vmusic.com", "Made somewhere new"]
      and pl.parse_opml(DIR_OPML.replace(' podcast:guid="bbbb"', ""))[1][1][1]["guid"] is None,
      "opml: one group per source, a missing guid tolerated")
pages = {"https://bmb.invalid/list.opml": BMB_OPML, "https://bmb.invalid/directory.opml": DIR_OPML}
pl._get_text = lambda url, session: (200, pages[url]) if url in pages else (503, None)
dcfg = {"sources": [{"key": "bmb", "kind": "opml", "url": "https://bmb.invalid/list.opml"},
                    {"key": "v4v", "kind": "feeds", "feeds": [{"url": "https://example.invalid/v.xml"}]}],
        "directory": {"url": "https://bmb.invalid/directory.opml",
                      "groups": {"Made on Boost Me Buddy": "bmb", "Made on v4vmusic.com": "v4v"}}}
t, failed = pl.expand_sources(dcfg, None, log=lambda m: None)
check([x["source"] for x in t] == ["bmb", "bmb"] and [x["feed_url"] for x in t]
      == ["https://bmb.invalid/new.xml", "https://example.invalid/v.xml"] and not failed,
      "an opml source names its feeds; the held one once (first source wins)")
logs = []
extra, ok = pl.directory_targets(dcfg, None, {x["feed_url"].lower() for x in t},
                                 {LIST: "https://example.invalid/v.xml"}, log=logs.append)
check(ok and [(x["source"], x["feed_url"]) for x in extra] == [("v4v", "https://v4v.invalid/only.xml")],
      "the directory adds only what no source names, filed under its group's source; "
      "a held guid at another URL is not fetched twice")
check(any("Made somewhere new" in m and "skipped" in m for m in logs),
      "an unmapped group is logged and skipped")
pages.pop("https://bmb.invalid/directory.opml")
extra, ok = pl.directory_targets(dcfg, None, set(), {}, log=lambda m: None)
check(extra == [] and not ok, "an unread directory adds nothing and says so")
pages.pop("https://bmb.invalid/list.opml")
_, failed = pl.expand_sources(dcfg, None, log=lambda m: None)
check(failed == ["bmb"], "an unread opml source is a failed source (nothing marked gone)")
pages["https://bmb.invalid/list.opml"] = BMB_OPML
fetched = []
real_by_host = pl._by_host
pl._by_host = lambda rows, k, work, log, label: (fetched.extend(rows), [
    dict(r, status="ok", items=[], meta={"playlist_guid": "aaaa-new", "title": "New One"}) for r in rows])[1]
res, failed = pl.fetch_playlists(dcfg, log=lambda m: None, held={LIST: "https://example.invalid/v.xml"})
check(pl.DIRECTORY in failed and len(fetched) == 2, "the pass flags an unread directory to its caller")
fetched.clear()

before = conn.execute("SELECT COUNT(*) FROM playlists").fetchone()[0]
gargs = argparse.Namespace(no_push=True)
gs._playlists_new_only(gargs, conn, {"sources": [dcfg["sources"][0]]}, lambda m: None)
check(fetched == [{"source": "bmb", "feed_url": "https://bmb.invalid/new.xml", "source_page": None,
                   "owner_pubkey": None}] and conn.execute("SELECT source FROM playlists WHERE "
                   "playlist_guid='aaaa-new'").fetchone()[0] == "bmb",
      "the 2-minute check fetches and stores only the playlist we did not hold")
check(conn.execute("SELECT COUNT(*) FROM playlists").fetchone()[0] == before + 1, "…one row added")
fetched.clear()
gs._playlists_new_only(gargs, conn, {"sources": [dcfg["sources"][0]]}, lambda m: None)
check(fetched == [], "nothing new: the 2-minute check fetches no feed")
pl._by_host = lambda rows, k, work, log, label: (fetched.extend(rows), [
    dict(r, status="http-404", items=None, meta=None) for r in rows])[1]
pages["https://bmb.invalid/list.opml"] = BMB_OPML.replace("new.xml", "broken.xml").replace("AAAA-new", "cccc")
gs._playlists_new_only(gargs, conn, {"sources": [dcfg["sources"][0]]}, lambda m: None)
gs._playlists_new_only(gargs, conn, {"sources": [dcfg["sources"][0]]}, lambda m: None)
check([r["feed_url"] for r in fetched] == ["https://bmb.invalid/broken.xml"],
      "a new feed that will not fetch is not asked again on the next tick")
pl._by_host = real_by_host
conn.execute("DELETE FROM playlists WHERE playlist_guid='aaaa-new'")

print("medium (OnlyBoosts Radio shows music only, 2026-12-20)")
L2 = "dddd-medium"
conn.execute("INSERT INTO playlists (playlist_guid, feed_url, fetched_at) VALUES (?, 'https://m.invalid/l.xml', ?)",
             (L2, NOW))
for pos, fg, ig, med in [(1, "f-pod", "s1", None), (2, "f-mus", "s2", "music"), (3, ALBUM, "s3", "podcast"),
                         (4, "f-none", "s4", None), (5, "f-case", "s5", None), (6, "f-old", "s6", None)]:
    conn.execute("INSERT INTO playlist_items (playlist_guid, position, feed_guid, item_guid, feed_url, medium) "
                 "VALUES (?,?,?,?,?,?)", (L2, pos, fg, ig, f"https://{fg}.invalid/feed.xml", med))
songs = {k: {"title": k, "image": None, "album_title": None, "author": None,
             "enclosure_url": None, "duration": None} for k in ("s1", "s2", "s4", "s5")}
db.store_playlist_songs(conn, [("f-pod", "s1"), ("f-mus", "s2"), ("f-none", "s4"), ("f-case", "s5")],
                        {(fg, k): songs[k] for fg, k in [("f-pod", "s1"), ("f-mus", "s2"),
                                                         ("f-none", "s4"), ("f-case", "s5")]},
                        NOW, {("f-pod", "s1"): "podcast", ("f-mus", "s2"): "video",
                              ("f-none", "s4"): None, ("f-case", "s5"): " Music "})
# s6 was cached before the medium column: answered, never read for it.
conn.execute("INSERT INTO playlist_songs (feed_guid, item_guid, title, resolved, checked_at) "
             "VALUES ('f-old', 's6', 'Old Song', 0, ?)", (NOW - pl.SONG_RETRY - 1,))
meds = {r["item_guid"]: r["medium"] for r in db.playlist_item_rows(conn, L2)}
check(meds == {"s1": "podcast", "s2": "music", "s3": "music", "s4": None, "s5": "music", "s6": None},
      "medium: our show's, else the remoteItem's, else the song feed's own, lowercased; none is NULL")
row = [p for p in db.playlist_rows(conn) if p["playlist_guid"] == L2][0]
check((row["song_count"], row["non_music"]) == (6, 1), "non_music counts only a declared medium other than music")
pend = lambda t: sorted(p["item_guid"] for p in db.playlist_songs_pending(conn, pl.SONG_RETRY, t))  # noqa: E731
check(pend(NOW) == ["s3", "s6"], "a song cached before the column is read once more (s3: never looked up)")
db.store_playlist_songs(conn, [("f-old", "s6")], {}, NOW, {})
check(conn.execute("SELECT title, medium_at, checked_at FROM playlist_songs WHERE item_guid='s6'")
      .fetchone()[:] == ("Old Song", None, NOW), "a feed that could not be read leaves the medium unknown")
check("s6" not in pend(NOW + 60) and "s6" in pend(NOW + pl.SONG_RETRY + 1),
      "…and asks again a day later, not every run")
stamp(NOW + 200)
c0 = conn.execute("SELECT changed_at FROM playlists WHERE playlist_guid=?", (L2,)).fetchone()[0]
db.store_playlist_songs(conn, [("f-old", "s6")], {}, NOW + 300, {("f-old", "s6"): "Podcast"})
check(conn.execute("SELECT title, resolved, medium, medium_at FROM playlist_songs WHERE item_guid='s6'")
      .fetchone()[:] == ("Old Song", 0, "Podcast", NOW + 300),
      "its feed no longer lists it: the fields stay, the medium is kept")
check(pend(NOW + 300) == ["s3"], "…and it is not asked again")
check(stamp(NOW + 400) >= 1 and conn.execute("SELECT changed_at FROM playlists WHERE playlist_guid=?",
                                             (L2,)).fetchone()[0] == NOW + 400 != c0,
      "a newly known medium moves changed_at")
row = [p for p in db.playlist_rows(conn) if p["playlist_guid"] == L2][0]
check(row["non_music"] == 2 and "non_music" in d1_sync.PLAYLIST_COLS, "non_music reaches D1")
real_fetch = pl.fetch_feed
pl.fetch_feed = lambda url, session: ("<rss><channel><title>Album</title><podcast:medium>Music</podcast:medium>"
                                      "<item><guid>s9</guid><title>Nine</title></item></channel></rss>"
                                      if "up" in url else None)
found, mediums = pl.resolve_song_feeds({"https://up.invalid/f.xml": [("fu", "s9"), ("fu", "gone")],
                                        "https://down.invalid/f.xml": [("fd", "s8")]}, log=lambda m: None)
pl.fetch_feed = real_fetch
check(set(found) == {("fu", "s9")} and mediums == {("fu", "s9"): "music", ("fu", "gone"): "music"},
      "the feed's medium names every song asked of a feed that answered, listed or not; a dead feed names none")
conn.execute("DELETE FROM playlists WHERE playlist_guid=?", (L2,))

print()
print("all passed" if not failures else f"{len(failures)} FAILED")
sys.exit(1 if failures else 0)

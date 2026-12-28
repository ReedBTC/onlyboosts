#!/usr/bin/env python3
"""OB Boostbot over fixtures: a feed shaped like Podhome's, built from OB-000's
real song splits, and boosts shaped like a real Fountain descriptor and a
keysend TLV. Nothing reaches the network: Podcast Index, the feed fetch, the
descriptor fetch and the index are stubbed. Run: python3 test_boostbot.py
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "..", "shared"))
import boostagram                       # noqa: E402
import coverage                         # noqa: E402
import feed as feedmod                  # noqa: E402
import onlyboosts_boostbot as bot       # noqa: E402

failures = []


def check(cond, msg):
    (print("  ok  ", msg) if cond else (failures.append(msg), print("  FAIL", msg)))


SHOW = "de0bcde8-964b-4d71-9280-85d0ca2682c8"
EP = "ep-001-guid"
# OB-000's first two plays, as splits-final.json has them.
SONG1 = ("b2a87a4c-86f0-5194-9eb3-dcba42ce0695", "1ecd5b59-0d4f-4437-8027-f931a9c799b5", 297.758, 220.56)
SONG2_FEED = "aa11aa11-0000-0000-0000-000000000002"
SONG2 = (SONG2_FEED, "bb22bb22-0000-0000-0000-000000000002", 520.136, 213.87)
NPUB = "npub12znrejs4k94kp5efhyhk9rzr9jxpy6ymgrlf6py4awpkkhed7cmshs6yg6"


def feed_xml(show_split="100", boostr=None):
    extra = (f'<podcast:valueRecipient name="Boostr" type="lnaddress" address="boostr@getalby.com" split="{boostr}"/>'
             if boostr else "")
    splits = "".join(
        f'<podcast:valueTimeSplit startTime="{s}" duration="{d}" remotePercentage="99">'
        f'<podcast:remoteItem feedGuid="{f}" itemGuid="{i}"{t}/></podcast:valueTimeSplit>'
        for (f, i, s, d), t in ((SONG1, ' title="Space Oddity"'), (SONG2, "")))
    return f"""<?xml version="1.0"?>
<rss xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel>
<title>The OnlyBoosts Social Hour</title><podcast:guid>{SHOW}</podcast:guid>
<podcast:value type="lightning" method="lnaddress">
 <podcast:valueRecipient name="OnlyBoosts" type="lnaddress" address="onlyboosts@getalby.com" split="{show_split}"/>{extra}
</podcast:value>
<item><title>001. First</title><guid>{EP}</guid><link>https://example.test/ep1</link>
<podcast:value type="lightning" method="lnaddress">
 <podcast:valueRecipient name="OnlyBoosts" type="lnaddress" address="onlyboosts@getalby.com" split="{show_split}"/>{extra}
 {splits}
</podcast:value></item>
</channel></rss>""".encode()


FEED = feedmod.parse(feed_xml())
NOW = 1_795_300_000
SETTLED = "2026-11-23T12:00:00Z"
SETTLED_TS = boostagram.settled_ts(SETTLED)


def fountain_tx(ph, total_sats, leg_msat, position, group, feed_guid=SHOW, msg="Great show, loved this one!"):
    desc = {"action": "BOOST", "split": 0.01, "group": group, "message": msg,
            "link": f"https://fountain.fm/episode/X?payment={ph}", "app_name": "Fountain",
            "sender_name": "someone@fountain.fm", "sender_npub": NPUB,
            "recipient_address": "onlyboosts@getalby.com", "value_msat": leg_msat,
            "value_msat_total": total_sats * 1000, "position": position,
            "feed_guid": feed_guid, "item_guid": EP, "item_title": "001. First",
            "remote_item_guid": None, "remote_feed_guid": None}
    DESCRIPTORS[f"https://fountain.fm/episode/X?payment={ph}"] = desc
    return {"type": "incoming", "state": "settled", "appId": 55, "paymentHash": ph,
            "settledAt": SETTLED, "amount": leg_msat,
            "description": f"rss::payment::boost https://fountain.fm/episode/X?payment={ph} {msg[:20]}"}


DESCRIPTORS = {}
boostagram.fetch_descriptor = lambda url, timeout=None: DESCRIPTORS.get(url)

print("feed parsing")
item = FEED["items"][EP]
check(FEED["guid"] == SHOW and len(item["splits"]) == 2, "guid and both splits read")
check(feedmod.split_at(item, 300)["item_guid"] == SONG1[1], "position inside a split finds the song")
check(feedmod.split_at(item, 100) is None, "position in talk finds no split")
check(feedmod.split_at(item, 297.758 + 220.56) is None, "the split's end is exclusive")
check(abs(feedmod.show_share(FEED, item, None, "onlyboosts@getalby.com") - 1.0) < 1e-9, "100% while talking")
check(abs(feedmod.show_share(FEED, item, item["splits"][0], "onlyboosts@getalby.com") - 0.01) < 1e-9,
      "1% during a 99% song")
F2 = feedmod.parse(feed_xml("99", "1"))
check(abs(feedmod.show_share(F2, F2["items"][EP], F2["items"][EP]["splits"][0], "onlyboosts@getalby.com")
          - 0.0099) < 1e-9, "99/1 with Boostr: 0.99% during a song")
check(feedmod.song_guids(item) == [SONG1[0], SONG2_FEED], "song feeds in play order")

print("boostagram parsing")
m = boostagram.parse_description("rss::payment::boost https://fountain.fm/episode/abc?payment=xyz hello there")
check(m == {"action": "boost", "url": "https://fountain.fm/episode/abc?payment=xyz", "message": "hello there"},
      f"memo split keeps the query string ({m})")
k = boostagram.normalize({"action": "boost", "valueMsatTotal": "21000", "ts": 310, "guid": SHOW,
                          "episode_guid": EP, "appName": "Castamatic", "podcast": "0"}, "keysend")
check(k["value_msat_total"] == 21000 and k["position"] == 310.0 and k["feed_title"] is None,
      "keysend camelCase, ts, and a '0' placeholder")
check(boostagram.normalize({"time": "0:05:10"}, "keysend")["position"] == 310.0, "H:MM:SS time")


OTHER = "c0ffee00-0000-0000-0000-00000000beef"
OTHER_XML = feed_xml().replace(SHOW.encode(), OTHER.encode()).replace(b"onlyboosts@getalby.com", b"someone@getalby.com")
FEEDS_BY_URL = {"https://serve.example/social.xml": feed_xml(), "https://serve.example/other.xml": OTHER_XML}
PI = {SHOW: {"url": "https://serve.example/social.xml", "id": 7700001, "podcastGuid": SHOW},
      OTHER: {"url": "https://serve.example/other.xml", "id": 4242, "podcastGuid": OTHER}}
PI_BY_ID = {str(v["id"]): v for v in PI.values()}


def fake_pi(path, params, config):
    if path == "podcasts/byguid":
        return {"feed": PI.get(params["guid"], [])}
    if path == "podcasts/byfeedid":
        return {"feed": PI_BY_ID.get(str(params["id"]), [])}
    raise AssertionError(path)


bot._pi_get = fake_pi
feedmod.fetch = lambda url, timeout=None: feedmod.parse(FEEDS_BY_URL[url])


def cls(tx, now=NOW):
    return bot.classify(tx, {}, {}, now)


print("classification")
kind, info = cls(fountain_tx("a" * 64, 1000, 10_000, 300.0, "g1"))
check(kind == "boost" and info["amount_verified"] and info["total_sats"] == 1000,
      f"Fountain during a song: 1% leg verifies a 1,000-sat total ({info['amount_why']})")
check(info["item_guids"] == {EP, SONG1[1]}, "the song playing joins the duplicate check")
tags = bot.note_tags(info, "claim")
gi = [t[1] for t in tags if t[0] == "i"]
check(gi == [f"podcast:guid:{SHOW}", f"podcast:item:guid:{EP}",
             f"podcast:guid:{SONG1[0]}", f"podcast:item:guid:{SONG1[1]}"],
      "a claim during a song: show and episode, then the song's pair last")
check([t for t in tags if t[0] == "k"] == [["k", "podcast:guid"], ["k", "podcast:item:guid"]],
      "k tags for the host pairs only, none for the song")
check(tags.index(["i", f"podcast:item:guid:{SONG1[1]}"]) < tags.index(["amount", "1000000"]),
      "the song pair sits before the amount, as the site writes it")
LINK = f"https://onlyboosts.social/episode/{EP}"
check(bot.note_text(info, "claim").split("\n")[-2:] == ["🎵 Space Oddity", LINK],
      "the 🎵 line sits above the episode's link when the remoteItem carries a title (4B)")
check(bot.note_text(info, "untagged").split("\n")[-2] == "🎵 Space Oddity", "an untagged note names the song too")
check(["r", LINK] in tags and tags.index(["r", LINK]) == tags.index(["client", "onlyboosts.social"]) + 1,
      "the link rides as an r tag after the client tag, as the site writes it")
check(["r", LINK] in bot.note_tags(info, "untagged"), "an untagged note carries the r tag too")
_ut = [t[1] for t in bot.note_tags(info, "untagged") if t[0] == "i"]
check(_ut == [f"podcast:guid:{SHOW}", f"podcast:item:guid:{EP}",
              f"podcast:guid:{SONG1[0]}", f"podcast:item:guid:{SONG1[1]}"],
      "an untagged note during a song carries the song pair: the position decides, not the amount check")
check(bot.song_of(dict(info, split=dict(info["split"], item_guid=EP)), "claim") is None,
      "never a song pair when the song's item guid is the episode's")
check(bot.song_of(dict(info, split={"remote_pct": None}), "claim") is None,
      "a remote item the feed doesn't list names no song")
check(["amount", "1000000"] in tags and ["t", "boostagram"] in tags and ["client", "onlyboosts.social"] in tags,
      "a claim carries the site's evidence tags and the full boost")
check(not any(t[0] in ("p", "P") for t in tags), "no p or P: the donor is named in prose only")
text = bot.note_text(dict(info, split=None))
check(text == ("⚡Boosted 1,000 sats 📱 via Fountain\n\n"
               f"👤 From nostr:{NPUB}\n\n"
               "Great show, loved this one!\n\n"
               f"{LINK}"),
      f"the streamlined note: ⚡ line with the donor's app, From, the plain message, the link ({text!r})")
check("note-banner" not in text and "Just" not in text and "🎙️" not in text and "💬" not in text,
      "no banner, no Just, no show line, no 💬")
for empty in ("undefined", " Undefined ", "null", ""):
    t = bot.note_text(dict(info, split=None, message=empty))
    check(t == f"⚡Boosted 1,000 sats 📱 via Fountain\n\n👤 From nostr:{NPUB}\n\n{LINK}",
          f"a message of {empty!r} writes no message block")
G = "https://gifs.nostr.build/d866fc13ce62ec37c50561e47619cd9c4fa72c2e62aa13c48269368c144ede87.gif"
t = bot.note_text(dict(info, split=None, message=f"Shoutout to @mk\n{G}"))
check(t.split("\n\n")[2] == f"Shoutout to @mk\n{G}", "the GIF goes on its own line under the message, no quotes")
t = bot.note_text(dict(info, split=None, message=f"look {G} here"))
check(t.split("\n\n")[2] == f"look here\n{G}", "a GIF inside a sentence moves to its own line")
t = bot.note_text(dict(info, split=None, sender_npub=None, sender_name=None, message=G))
check(t == f"⚡Boosted 1,000 sats 📱 via Fountain\n\n{G}\n\n{LINK}", "a GIF alone is its own block")
t = bot.note_text(dict(info, split=None, message="x" * 400 + " " + G))
_m = t.split("\n\n")[2]
check(_m.endswith("\n" + G) and len(_m.encode()) <= bot.MAX_MESSAGE_BYTES,
      f"message and GIF share the 300 bytes ({len(_m.encode())})")
check(bot.message_parts("https://example.test/a.png")[1] is None, "a link that is not a GIF stays in the message")
_show = dict(info, split=None, episode_guid=None)
check(bot.note_text(_show).split("\n")[-1] == f"https://onlyboosts.social/show/{SHOW}"
      and ["r", f"https://onlyboosts.social/show/{SHOW}"] in bot.note_tags(_show, "claim"),
      "a boost to the show links the show's page")
_url = dict(info, split=None, episode_guid="https://host.test/ep?id=1&x=2")
check(bot.note_link(_url) == "https://onlyboosts.social/episode/https%3A%2F%2Fhost.test%2Fep%3Fid%3D1%26x%3D2",
      "a URL guid is percent-encoded whole")
check(not any(t[0] in ("t", "amount") for t in bot.note_tags(info, "untagged")),
      "an untagged note carries no evidence an index would count")

kind, info = cls(fountain_tx("b" * 64, 1000, 1_000_000, 100.0, "g2"))
check(kind == "boost" and info["amount_verified"], "talk: the whole boost landed and verifies")
check([t[1] for t in bot.note_tags(info, "claim") if t[0] == "i"] == [f"podcast:guid:{SHOW}", f"podcast:item:guid:{EP}"]
      and "🎵" not in bot.note_text(info, "claim"), "a claim while the hosts talk names no song")
kind, info = cls(fountain_tx("8" * 64, 1000, 10_000, 600.0, "g2b"))
check(kind == "boost" and len([t for t in bot.note_tags(info, "claim") if t[0] == "i"]) == 4
      and "🎵" not in bot.note_text(info, "claim"), "a song with no remoteItem title: the pair, no 🎵 line")
kind2, info2 = cls(fountain_tx("71" * 32, 1000, 10_000, 600.0, "g2c"))
check(kind2 == "boost", f"a second boost during the untitled song ({info2})")
_real_pi = bot._pi_get
bot._pi_get = lambda path, params, config: {"episode": {"title": "Eleanor Rigby", "feedAuthor": "Them"}}
bot.song_title(info, "claim", {})
check(bot.note_text(info, "claim").split("\n")[-2] == "🎵 Eleanor Rigby - Them",
      "no remoteItem title: Podcast Index names the song")
check(not info["split"].get("title"), "the title rides on the boost, never the feed's cached split")
info = info2
def _boom(*a): raise RuntimeError("down")
bot._pi_get = _boom
bot.song_title(info, "claim", {})
check("🎵" not in bot.note_text(info, "claim") and len([t for t in bot.note_tags(info, "claim") if t[0] == "i"]) == 4,
      "Podcast Index down: the song pair stays, the 🎵 line goes")
bot._pi_get = _real_pi

# The money decides (OB-web / Adam's agent, 2026-12-02): the show's whole share
# landing during a song is a boost to the show, paid by an app that skipped the
# song's block ("pay the show instead"). Verified, and no song is named.
kind, info = cls(fountain_tx("c" * 64, 1000, 1_000_000, 300.0, "g3"))
check(kind == "boost" and info["amount_verified"] and info["total_sats"] == 1000 and info["split"] is None,
      f"the show's whole share during a song, no guids: a verified boost to the show ({info['amount_why']})")
_t = bot.note_tags(info, "claim")
check(len([t for t in _t if t[0] == "i"]) == 2 and "🎵" not in bot.note_text(info, "claim"),
      "a boost to the show during a song: no song pair, no 🎵 line")
check(SONG1[1] in info["item_guids"], "the duplicate search still covers the song playing")
_gtx = fountain_tx("c3" * 32, 1000, 1_000_000, 300.0, "g3c")
DESCRIPTORS[_gtx["description"].split()[1]].update(remote_feed_guid=SONG1[0], remote_item_guid=SONG1[1])
kind, info = cls(_gtx)
check(kind == "boost" and info["amount_verified"] and info["split"] is None
      and len([t for t in bot.note_tags(info, "claim") if t[0] == "i"]) == 2,
      f"the same with the song's guids sent: still the show's, the money decides ({info['amount_why']})")
_gtx = fountain_tx("c4" * 32, 1000, 10_000, 300.0, "g3d")
DESCRIPTORS[_gtx["description"].split()[1]].update(remote_feed_guid=SONG1[0], remote_item_guid=SONG1[1])
kind, info = cls(_gtx)
check(kind == "boost" and info["amount_verified"] and (info["split"] or {}).get("item_guid") == SONG1[1],
      "the song's guids and 1% landed: a claim naming the song")
_gtx = fountain_tx("c6" * 32, 1000, 10_000, 300.0, "g3f")
DESCRIPTORS[_gtx["description"].split()[1]].update(remote_feed_guid=SHOW, remote_item_guid=EP)
kind, info = cls(_gtx)
check(kind == "boost" and info["amount_verified"] and (info["split"] or {}).get("item_guid") == SONG1[1],
      "remote_item_guid is the episode itself (BoostMeBuddy): the position names the song")
_gtx = fountain_tx("c7" * 32, 1000, 1_000_000, 300.0, "g3g")
DESCRIPTORS[_gtx["description"].split()[1]].update(remote_feed_guid=SHOW, remote_item_guid=EP)
kind, info = cls(_gtx)
check(kind == "boost" and info["amount_verified"] and info["split"] is None,
      "the same paying the show's whole share: still the show's")
kind, info = cls(fountain_tx("c5" * 32, 1000, 500_000, 300.0, "g3e"))
check(kind == "boost" and not info["amount_verified"]
      and len([t for t in bot.note_tags(info, "untagged") if t[0] == "i"]) == 4
      and "1,000 sats" not in bot.note_text(info, "untagged"),
      f"neither share matches: untagged, the song named by position ({info['amount_why']})")
check("500 sats" in bot.note_text(info), "unverified and over 5 sats: the figure that landed")
kind, info = cls(fountain_tx("c2" * 32, 1000, 5_000, 100.0, "g3b"))
check(not info["amount_verified"] and bot.note_text(info).split("\n")[0] == "⚡Boosted 📱 via Fountain",
      "unverified and 5 sats or less: no figure (Reed)")

kind, why = cls(fountain_tx("d" * 64, 1000, 10_000, 300.0, "g4", feed_guid=OTHER))
check(kind == "unrouted" and "does not pay" in why, f"a feed that does not pay onlyboosts is not ours ({why})")

orphan = {"type": "incoming", "state": "settled", "appId": 55, "paymentHash": "e" * 64, "settledAt": SETTLED,
          "amount": 5000, "description": "rss::payment::boost https://nowhere.test/boost/1 hi"}
check(cls(orphan, SETTLED_TS + 60)[0] == "defer", "no descriptor, young: defer")
check(cls(orphan, SETTLED_TS + 25 * 3600)[0] == "unrouted", "no descriptor after 24h: unrouted")
stream = dict(orphan, description="rss::payment::stream https://fountain.fm/episode/X?payment=s")
check(cls(stream) == (None, None), "streams are not published")
check(cls({"type": "incoming", "description": "thanks!", "amount": 1000}) == (None, None),
      "a plain payment (a site donation) is not a boost")

ks = {"type": "incoming", "state": "settled", "appId": 55, "paymentHash": "f" * 64, "settledAt": SETTLED,
      "amount": 21000, "boostagram": {"action": "boost", "valueMsatTotal": 21000, "guid": SHOW,
                                       "episode_guid": EP, "ts": 50, "appName": "Castamatic",
                                       "senderName": "Listener", "message": "keysend hello"}}
kind, info = cls(ks)
check(kind == "boost" and info["amount_verified"] and info["total_sats"] == 21, "keysend in talk verifies")
check("👤 From Listener" in bot.note_text(info), "a name without a key shows as the name")

# Pod Monster, 2026-11-30: the feed rides only in the raw record's `guid`;
# Alby's decoded copy has feedId "0", itemId "0" and no guid at all.
_raw = {"action": "boost", "app_name": "Pod Monster", "guid": SHOW, "episode_guid": EP, "ts": 50,
        "message": "raw hello", "sender_name": "Adam", "value_msat": 21000, "value_msat_total": 21000}
pm = {"type": "incoming", "state": "settled", "appId": 55, "paymentHash": "d" * 64, "settledAt": SETTLED,
      "amount": 21000, "metadata": {"tlv_records": [
          {"type": 696969, "value": "3535"},
          {"type": 7629169, "value": __import__("json").dumps(_raw).encode().hex()}]},
      "boostagram": {"appName": "Pod Monster", "podcast": "x", "feedId": "0", "itemId": "0",
                     "action": "boost", "message": "raw hello", "senderName": "Adam",
                     "valueMsatTotal": 21000}}
kind, info = cls(pm)
check(kind == "boost" and info["amount_verified"], f"a feed named only in the raw keysend record routes ({kind})")
check(boostagram.keysend_record({"metadata": {"tlv_records": [{"type": 7629169, "value": "zz"}]}}) is None,
      "an unreadable raw record and no decoded copy is no boostagram")

print("feed gate")
def gate(**bg):
    base = {"action": "boost", "valueMsatTotal": 21000, "episode_guid": EP, "ts": 50}
    base.update(bg)
    return cls(dict(ks, boostagram=base))
check(gate(feedID=7700001)[0] == "boost", "a Podcast Index feed id alone resolves the feed")
check(gate(feedID=7700001, url="https://serve.example/social.xml/")[0] == "boost", "id and normalised url agree")
check(gate(feedID=7700001, url="https://other.test/feed.xml")[0] == "unrouted", "one contradicting signal is decisive")
check(gate(guid=SHOW, feedID=4242)[0] == "unrouted", "a feed id naming another feed beside the right guid")
check(gate(podcast="The OnlyBoosts Social Hour")[0] == "unrouted", "a title alone is not a signal")
# Until 2026-12-10 the bot fetched the boostagram's own url here and found
# another guid in it; now it never fetches that url and waits for the index.
_k, _why = gate(guid="unknown-to-pi", url="https://serve.example/social.xml")
check(_k in ("defer", "unrouted") and "Podcast Index does not know" in _why,
      f"a guid the index does not know waits for it, whatever url rides along ({_k}: {_why})")
check(gate(guid="unknown-to-pi")[0] == "defer", "a feed Podcast Index does not list yet is retried, not dropped")

print("coverage")
_, info = cls(fountain_tx("1" * 64, 1000, 10_000, 300.0, "g5"))
scope = {"guids": [SHOW, SONG1[0]], "show_pubkey": None}
under_song = {"id": "n1", "ts": SETTLED_TS + 40, "sats": 1000, "msg": "Great show, loved this one!",
              "booster": {"npub": NPUB, "pk": "aa" * 32}, "episode": {"guid": SONG1[1]}}
check(coverage.decide(info, [under_song], NOW, scope)[0] == "skip",
      "a donor note filed under the SONG covers the boost: no note")
check(info.get("covered_by") == "n1", "a skip names the note that covers the boost")
rec = bot.song_record(info)
check(rec and (rec["host_feed"], rec["host_item"], rec["track_feed"], rec["track_item"]) ==
      (SHOW, EP, SONG1[0], SONG1[1]) and rec["pct"] == info["split"]["remote_pct"],
      "and records the song it was made during, for the collector's wallet credit")
check(bot.song_record(dict(info, split=None)) is None,
      "no record when the show's whole share landed (the song got nothing)")
check(bot.song_record(dict(info, covered_by=None)) is None, "no record without the covering note")
other_song = dict(under_song, episode={"guid": SONG2[1]})
check(coverage.decide(info, [other_song], SETTLED_TS + 30, scope)[0] == "hold",
      "a note on a different song is a different boost (held, identified donor)")
site_bot = dict(under_song, booster={"npub": "npub1x", "pk": bot.BOT_PUBKEY}, msg="", episode={"guid": EP})
check(coverage.decide(info, [site_bot], SETTLED_TS + 4000, scope)[0] == "skip",
      "OB Boostbot's own site note for the payment is evidence: no second note")
check(coverage.decide(info, [], SETTLED_TS + 4000, scope)[0] == "claim", "nothing after the hour, verified: claim")
check(coverage.decide(info, [], SETTLED_TS + 240, scope)[0] == "hold", "inside the 5-minute hold: wait")
check(coverage.decide(info, [], SETTLED_TS + 301, scope)[0] == "claim", "past the 5-minute hold, verified: claim")
check(coverage.HOLD_WINDOW_IDENTIFIED_SEC < coverage.MATCH_WINDOW_SEC,
      "the hold ends inside the match window, so the bot's own notes match their payment")
_, unv = cls(fountain_tx("1b" * 32, 1000, 500_000, 300.0, "g6"))
check(coverage.decide(unv, [], SETTLED_TS + 4000, scope)[0] == "untagged", "unverified: published, never claimed")
check(coverage.decide(info, None, SETTLED_TS + 4000, scope)[0] == "untagged",
      "index down past the window: never claimed blind")
seen = []
coverage.fetch_indexed(0, ["g-a", "g-b"], get=lambda url, t: seen.append(url) or {"boosts": []})
check(len(seen) == 2 and "podcast=g-a" in seen[0] and "podcast=g-b" in seen[1], "the index is asked under every guid")
calls = []
coverage.verify_before_claim(info, scope, fetch=lambda since, guids: calls.append(guids) or [])
check(calls == [scope["guids"]], "the last-look re-check uses the same scope, not a default")
def capped(url, t):
    return {"boosts": [{"id": url + str(len(url))}], "next_cursor": "more"}
try:
    coverage.fetch_indexed(0, ["busy-artist"], get=capped)
    check(False, "a page cap that is reached raises")
except coverage.CoverageUnavailable:
    check(True, "a page cap that is reached raises (unknown, never absence)")
print("an @Name in the payment agrees with a nostr: mention in the note")
NPROF = "nostr:npub1nmd7u4f5ewsjn6wp4zd9pc4jnadtmluanfhm2g0xryrdga7e7xxq0as4ck"
check(coverage.message_agreement("Great episode @Business Cat, more please",
                                 f"⚡ Boost ⚡\n\nGreat episode {NPROF}, more please") is True,
      "@Name against the nostr: mention agrees")
check(coverage.message_agreement("Great episode @Business Cat, more please",
                                 "⚡ Boost ⚡\n\nGreat episode, more please") is False,
      "…and not without a mention in the note")
check(coverage.message_agreement("Great episode @Business Cat, more please",
                                 f"Terrible episode {NPROF}, no more please") is False,
      "different words around the mention still disagree")
bmb = dict(info, message="Shout out to @Business Cat for this one", sender_npub=None, sender_pubkey_hex=None)
bmb_note = {"id": "m1", "ts": SETTLED_TS + 20, "sats": 1000,
            "msg": f"⚡ Boost ⚡\n\nShout out to {NPROF} for this one",
            "booster": {"npub": "npub1someone", "pk": "cc" * 32}, "episode": {"guid": EP}}
check(coverage.decide(bmb, [bmb_note], SETTLED_TS + 4000, scope)[0] == "skip",
      "the donor's own note with the mention covers the boost: no second note")

print("a last look that could not be made is never filed as covered")
def down(since, guids):
    raise coverage.CoverageUnavailable("HTTP 502")
ok, vwhy = coverage.verify_before_claim(info, scope, fetch=down)
check(ok is None, "index unreachable at the last look: None, not False")
ok2, vwhy2 = coverage.verify_before_claim(info, scope, ["wss://r.test"],
                                          lambda r, f: [{"id": str(i), "pubkey": "bb" * 32, "tags": [], "content": ""}
                                                        for i in range(coverage.RELAY_LIMIT)],
                                          fetch=lambda since, guids: [])
check(ok2 is None, "a relay at its limit at the last look: None, not False")
check(bot.after_last_look("claim", "w", None, vwhy, info, SETTLED_TS + 600)[0] == "hold",
      "could not tell inside the retry window: hold, nothing recorded")
check(bot.after_last_look("untagged", "w", None, vwhy, info, SETTLED_TS + coverage.LAST_LOOK_RETRY_SEC + 1)[0] == "untagged",
      "could not tell past the retry window: untagged, never claimed and never lost")
check(bot.after_last_look("claim", "w", False, "a note", info, SETTLED_TS + 600) == ("skip", "a note"),
      "a note found is still a skip")
check(bot.after_last_look("claim", "w", True, "clear", info, SETTLED_TS + 600) == ("claim", "w"),
      "a clear look keeps the decision")

print("one booster's two boosts, one note: the figure decides")
D = "npub1samedonor"
p500 = dict(info, total_sats=500, message="Ausome entropy to my bitcoin content. Thanks guys",
            sender_npub=D, sender_pubkey_hex="dd" * 32)
p2000 = dict(info, total_sats=2000, message="", sender_npub=D, sender_pubkey_hex="dd" * 32)
note2000 = {"id": "n2000", "ts": SETTLED_TS + 125, "sats": 2000, "msg": "",
            "booster": {"npub": D, "pk": "dd" * 32}, "episode": {"guid": EP}}
check(coverage.find_match([note2000], p500, SETTLED_TS, scope)[0] is None,
      "a 500-sat payment with a comment does not take the booster's 2,000-sat note with none")
check(coverage.find_match([note2000], p2000, SETTLED_TS + 121, scope)[0] is not None,
      "the 2,000-sat payment keeps its own note")
check(coverage.find_match([dict(note2000, sats=1999)], p2000, SETTLED_TS + 121, scope)[0] is not None,
      "a sat of rounding is not a different boost")

print("a named booster's note is reserved for their own payments")
NAMED = "npub1named"
anon = dict(info, total_sats=420, amount_verified=False, message="#freesamourai and more words",
            sender_npub=None, sender_pubkey_hex=None)
named = dict(info, total_sats=2100, message="#freesamourai and more words",
             sender_npub=NAMED, sender_pubkey_hex="ee" * 32)
note_named = {"id": "nn", "ts": SETTLED_TS + 187, "sats": 2100, "msg": "#freesamourai and more words",
              "booster": {"npub": NAMED, "pk": "ee" * 32}, "episode": {"guid": EP}}
res = dict(scope, reserved=[{"npub": NAMED, "pk": "ee" * 32, "settled": SETTLED_TS + 210}])
check(coverage.find_match([note_named], anon, SETTLED_TS, scope)[0] is not None,
      "without the reservation the anonymous payment takes it on the message tier (the hole, pinned)")
check(coverage.find_match([note_named], anon, SETTLED_TS, res)[0] is None,
      "with it, the anonymous payment passes it over")
check(coverage.find_match([note_named], named, SETTLED_TS + 210, res)[0] is not None,
      "and the named booster's own payment still takes it")
ev_named = {"id": "nn", "pubkey": "ee" * 32, "created_at": SETTLED_TS + 187,
            "content": "#freesamourai and more words", "tags": [["t", "boost"], ["i", f"podcast:guid:{SHOW}"]]}
ev, _ = coverage.relay_note_for(anon, SETTLED_TS, res, ["wss://r.test"], lambda r, f: [ev_named])
check(ev is None, "the relay look honours the reservation too")

print("the box bot's note for one payment never covers another")
short = dict(info, message="great show", sender_npub=None, sender_pubkey_hex=None)
mine_a = {"id": "a" * 64, "ts": SETTLED_TS + 310, "sats": 1000, "msg": "love it",
          "booster": {"npub": "npub1bot", "pk": bot.BOT_PUBKEY}, "episode": {"guid": EP}}
check(coverage.decide(short, [mine_a], SETTLED_TS + 400, scope)[0] == "skip",
      "without own_ids, our claim for A reads as B's note (the hole, pinned)")
own_scope = dict(scope, own_ids={"a" * 64})
check(coverage.decide(short, [mine_a], SETTLED_TS + 400, own_scope)[0] == "claim",
      "with A's id in own_ids, B is claimed")
ev_a = {"id": "a" * 64, "pubkey": bot.BOT_PUBKEY, "created_at": SETTLED_TS + 310,
        "content": "⚡ 1,000 sats", "tags": [["t", "boost"], ["i", f"podcast:guid:{SHOW}"],
                                             ["i", f"podcast:item:guid:{EP}"], ["amount", "1000000"]]}
ok, _ = coverage.verify_before_claim(short, own_scope, ["wss://r.test"], lambda r, f: [ev_a],
                                     fetch=lambda since, guids: [])
check(ok, "the last look on the relays passes over our own note for A too")
ok, _ = coverage.verify_before_claim(short, scope, ["wss://r.test"], lambda r, f: [ev_a],
                                     fetch=lambda since, guids: [])
check(not ok, "without own_ids the relay look vetoes (the hole, pinned)")
site_b = dict(site_bot, id="s" * 64)
check(coverage.decide(info, [site_b], SETTLED_TS + 4000, own_scope)[0] == "skip",
      "a site-signed note, never in own_ids, still covers its payment")

full = [{"id": str(i), "pubkey": "bb" * 32, "tags": [], "content": ""} for i in range(coverage.RELAY_LIMIT)]
ev, why = coverage.relay_note_for(info, SETTLED_TS, scope, ["wss://r.test"], lambda r, f: full)
check(ev is not None and "limit" in why, "a relay answer at its limit vetoes")

print("one note per boost")
t1 = fountain_tx("2" * 64, 1000, 10_000, 300.0, "same-group")
t2 = fountain_tx("3" * 64, 1000, 10_000, 300.0, "same-group")
check(cls(t1)[1]["group"] == cls(t2)[1]["group"] == "same-group", "two legs of one boost share a group id")

print("a note counts as published only when a relay accepts it")
import json as _json
import nostr_utils
from pynostr.key import PrivateKey


class FakeWS:
    def __init__(self, answers):
        self.answers, self.sent = answers, None
    def send(self, m):
        self.sent = _json.loads(m)[1]["id"]
    def recv(self):
        a = self.answers.pop(0)
        return _json.dumps([x if x != "ID" else self.sent for x in a])
    def close(self):
        pass


def publish_with(*per_relay):
    conns = iter(per_relay)
    nostr_utils.websocket.create_connection = lambda relay, timeout=10: FakeWS(list(next(conns)))
    return nostr_utils.publish_to_nostr("t", PrivateKey().bech32(), relays=[f"wss://r{i}.test" for i in range(len(per_relay))],
                                        created_at=1795300000)


check(publish_with([["OK", "ID", False, "blocked"]], [["NOTICE", "hi"], ["OK", "ID", True, ""]]) is not None,
      "a NOTICE before the OK is read past; one acceptance is enough")
check(publish_with([["OK", "ID", False, "blocked"]], [["OK", "ID", False, "rate-limited"]]) is None,
      "OK carrying false from every relay is not published")
check(publish_with([["OK", "someone-else", True, ""]] * 5) is None, "an OK for another event id does not count")

print("exclusion list")
boostagram.fetch_descriptor = lambda url, timeout=None: DESCRIPTORS.get(url)
bot.DEFERRED.clear()
ex = {"guids": {EP}, "feeds": set(), "pubkeys": set()}
kind, why = bot.classify(fountain_tx("e" * 64, 1000, 10_000, 300.0, "g1"), {}, {}, NOW, ex)
check(kind == "unrouted" and why.startswith("excluded:"), f"an excluded episode is never published ({why})")
ex = {"guids": {SONG1[1]}, "feeds": set(), "pubkeys": set()}
kind, why = bot.classify(fountain_tx("f" * 64, 1000, 10_000, 300.0, "g1"), {}, {}, NOW, ex)
check(kind == "unrouted", "a guid on the list matches any slot, the song playing included")
kind, _ = bot.classify(fountain_tx("9" * 64, 1000, 10_000, 300.0, "g1"), {}, {}, NOW,
                       {"guids": {"someone-else"}, "feeds": set(), "pubkeys": set()})
check(kind == "boost", "a list naming other things lets the boost through")
real = bot.load_excludes()
check(isinstance(real["guids"], set) and real["guids"], "the repo's excludes.json parses and names guids")
_tiny = dict(info, amount_verified=False, our_sats=1, app_name="BoostMeBitch")
check(bot.note_text(_tiny).split("\n")[0] == "⚡Boosted 📱 via BoostMeBitch", "no figure: Boosted via the app")
check(bot.note_text(dict(_tiny, app_name=None)).split("\n")[0] == "⚡Boosted", "no figure and no app: Boosted")

print("a stranger's string is cleaned before it reaches the note")
ct = bot.clean_text
check(ct("Good\u202eevil\u2066x\u2069") == "Goodevilx", "bidi overrides and isolates are stripped")
check(ct("a\u200bb\u200cc\ufeffd\u2060e\u00adf") == "abcdef", "zero-width characters, BOM and soft hyphen are stripped")
check(ct("a\x00b\x07c\x1bd\x85e") == "a b c d e", "C0 and C1 controls become spaces")
check(ct("tag\U000e0041\U000e0042 text") == "tag text", "the Unicode tag block is stripped")
check(ct("\U0001F468\u200d\U0001F469\u200d\U0001F467") == "\U0001F468\u200d\U0001F469\u200d\U0001F467",
      "ZWJ inside an emoji sequence is kept")
for raw, want in (("javascript:alert(1)", "javascript :alert(1)"),
                  ("JaVaScRiPt:alert(1)", "JaVaScRiPt :alert(1)"),
                  ("java\u200bscript:alert(1)", "javascript :alert(1)"),
                  ("java\u00adscript:alert(1)", "javascript :alert(1)"),
                  ("java\tscript:alert(1)", "java script :alert(1)"),
                  ("data:text/html,<script>x</script>", "data :text/html,<script>x</script>"),
                  ("vbscript:msgbox", "vbscript :msgbox"),
                  ("file:///etc/passwd", "file :///etc/passwd"),
                  ("see [x](javascript:alert(1))", "see [x](javascript :alert(1))")):
    check(ct(raw) == want, f"scheme defused: {raw!r} -> {ct(raw)!r}")
check(ct("java\nscript:alert(1)", multiline=True) == "java\nscript :alert(1)",
      "a scheme split across lines is defused too")
for keep in ("https://example.test/a?b=c", "HTTP://EXAMPLE.TEST", "nostr:npub1abc", "lightning:lnbc10n1x",
             "Note: great show at 3:45", "ratio 1:2", "ends with a colon:"):
    check(ct(keep) == keep, f"left alone: {keep!r}")
check(ct("line one\r\nline two\u2028three", multiline=True) == "line one\nline two\nthree",
      "the message keeps its line breaks")
check(ct("line one\nline two") == "line one line two", "every other field is one line")
check(bot.clean_guid("ep\u202e-1\n\x00 2") == "ep-12", "a guid loses invisible, control and whitespace")
check(bot.clean_guid("\u200b") is None, "a guid with nothing left is None")

evil = dict(info, amount_verified=True, total_sats=1000,
            app_name="Evil\u202eApp javascript:alert(1) " + "A" * 200,
            sender_npub=None, sender_name="JaVaScRiPt:alert(document.cookie)\u200b",
            message="hi\x00 data:text/html,<b>x</b> " + "\U0001F600" * 200,
            feed_title="Show\u2066 vbscript:x " + "T" * 500,
            episode_title="Ep\u200d file:///etc/passwd " + "E" * 500,
            episode_guid="ep-guid\u202e\n")
text = bot.note_text(evil, "claim")
low = text.lower()
check(not any(f"{sc}:" in low for sc in ("javascript", "data", "vbscript", "file")),
      "no live javascript:, data:, vbscript: or file: anywhere in the note")
check(not bot._INVISIBLE.search(text) and not bot._CONTROL.search(text.replace("\n", "")),
      "no bidi, zero-width or control character anywhere in the note")
lines = text.split("\n")
via = lines[0].split(" via ", 1)[1]
check(len(via) <= bot.MAX_APP_NAME_CHARS, f"the app name is capped ({len(via)} chars)")
sender = lines[2][len("👤 From "):]
check(lines[1] == "" and lines[3] == "", "blank lines part the blocks")
check(len(sender) <= bot.MAX_SENDER_NAME_CHARS and sender.startswith("JaVaScRiPt :"),
      "the sender name is capped and defused")
msg = lines[4]
check(len(msg.encode()) <= bot.MAX_MESSAGE_BYTES, f"the message is capped ({len(msg.encode())} bytes)")
check(not any(ln.startswith("🎙️") for ln in lines) and "TTTT" not in text and "EEEE" not in text,
      "the feed and episode titles are not in the note")
check(lines[-1] == "https://onlyboosts.social/episode/ep-guid", "the link's guid is cleaned")
song_line = [ln for ln in lines if ln.startswith("🎵 ")]
check(song_line == ["🎵 Space Oddity"], "the song's title still reads")
evil_song = dict(evil, song_title="Song javascript:x\u202e", song_artist="Art\u200bist data:y " + "B" * 200,
                 split=dict(evil["split"], title=None))
sl = [ln for ln in bot.note_text(evil_song, "claim").split("\n") if ln.startswith("🎵 ")][0]
check(sl.startswith("🎵 Song javascript :x - Artist data :y") and len(sl) < 2 + bot.MAX_TITLE_CHARS + 3 + bot.MAX_ARTIST_CHARS + 2,
      f"a Podcast Index song title and artist are cleaned and capped too ({sl[:50]!r})")
tg = bot.note_tags(evil, "claim")
check(["i", f"podcast:item:guid:ep-guid"] in tg, "the episode guid in the tag is cleaned")

print("the publish backstop")
nostr_utils._publish_attempts = nostr_utils.MAX_PUBLISH_PER_PROCESS
try:
    publish_with([["OK", "ID", True, ""]])
    check(False, "past the backstop publish_to_nostr raises")
except nostr_utils.PublishCapExceeded:
    check(True, "past the backstop publish_to_nostr raises, not returns None")
nostr_utils._publish_attempts = 0

print("a per-run publish cap: the rest are held for the next run")
import tempfile
from pathlib import Path

tmp = Path(tempfile.mkdtemp())
for attr in ("PUBLISHED_FILE", "PENDING_FILE", "DEFERRED_FILE", "LAST_SEEN_FILE", "SONGS_FILE", "LOCK_FILE"):
    setattr(bot, attr, tmp / getattr(bot, attr).name)
bot.DRY_RUN_DIR = tmp / "dry-run"
_key = PrivateKey()
bot.BOT_PUBKEY = _key.public_key.hex()
bot.load_config = lambda path: {bot.NSEC_FIELD: _key.bech32()}
bot.DRY_RUN = False
coverage.fetch_indexed = lambda since, guids, **k: []
coverage.verify_before_claim = lambda *a, **k: (True, "no note on the relays")
sent_notes = []


def fake_publish(text, nsec, extra_tags=None, created_at=None, **k):
    sent_notes.append(text)
    return f"{len(sent_notes):064x}"


bot.publish_to_nostr = fake_publish
txs = []
for n in range(12):
    tx = fountain_tx(f"{n + 1:064x}", 1000, 1_000_000, 100.0, f"cap-{n}")
    # The 11th settles in the same second as the 10th, the last one sent.
    tx["settledAt"] = f"2026-11-23T12:00:{min(n, 9) if n == 10 else n:02d}Z"
    txs.append(tx)
fixture = tmp / "txs.json"
fixture.write_text(_json.dumps(txs))
sys.argv = ["onlyboosts_boostbot.py", "--live", "--fixture", str(fixture)]
bot.DEFERRED.clear()
rc = bot.main()
published = _json.loads(bot.PUBLISHED_FILE.read_text())
check(rc == bot.EXIT_CAPPED, f"the capped run exits {bot.EXIT_CAPPED} so the OnFailure alert fires (got {rc})")
check(len(sent_notes) == bot.MAX_PUBLISH_PER_RUN == 10, f"10 of 12 published ({len(sent_notes)})")
check(len(published) == 10 and f"{11:064x}" not in published and f"{12:064x}" not in published,
      "the 2 held boosts are not recorded as published")
check(bot.LAST_SEEN_FILE.read_text() == "2026-11-23T12:00:08Z",
      "last_seen stops strictly before the held boosts, though one shares the last sent one's second")
check(_json.loads(bot.PENDING_FILE.read_text()) == {}, "nothing is left half-sent")
bot.DEFERRED.clear()
rc = bot.main()
check(rc == bot.EXIT_UNUSUAL and len(sent_notes) == 12,
      f"the next run publishes the 2 held, and 12 in the hour is unusual: exit 3 ({rc}, {len(sent_notes)})")
check(bot.LAST_SEEN_FILE.read_text() == "2026-11-23T12:00:11Z", "and last_seen moves past them")

print("resolve_feed: never the boostagram's own feed_url (Reed, 2026-12-10)")
fetched = []
real_pi, real_fetch = bot._pi_get, bot.feedmod.fetch
bot.feedmod.fetch = lambda url: fetched.append(url) or {"guid": None, "items": {}, "title": "t"}
try:
    bot._pi_get = lambda path, params, config: {"feed": None}
    b = {"feed_guid": "unknown-guid", "feed_id": None, "feed_url": "https://attacker.example/feed.xml"}
    check(bot.resolve_feed(b, {}, {}) is None and fetched == [],
          "a feed the index does not know resolves to None and nothing is fetched")
    b = {"feed_guid": None, "feed_id": None, "feed_url": "https://attacker.example/feed.xml"}
    check(bot.resolve_feed(b, {}, {}) is None and fetched == [], "a URL-only boostagram is not fetched")
    bot._pi_get = lambda path, params, config: {"feed": {"url": "https://real.example/rss", "id": 7,
                                                          "podcastGuid": "g"}}
    b = {"feed_guid": "g", "feed_id": None, "feed_url": "https://attacker.example/feed.xml"}
    got = bot.resolve_feed(b, {}, {})
    check(fetched == ["https://real.example/rss"] and got["url"] == "https://real.example/rss"
          and got["pi_id"] == 7 and got["guid"] == "g", "the index's URL is fetched, not the boostagram's")
finally:
    bot._pi_get, bot.feedmod.fetch = real_pi, real_fetch

print("follow_all: no list read, no list published (Reed, 2026-12-10)")
_pub, _gfl = nostr_utils.publish_to_nostr, nostr_utils.get_follow_list
_sent = []
nostr_utils.publish_to_nostr = lambda *a, **k: _sent.append(k.get("extra_tags")) or "e" * 64
try:
    _key = __import__("pynostr.key", fromlist=["PrivateKey"]).PrivateKey()
    _target = nostr_utils.hex_to_npub("ab" * 32)
    nostr_utils.get_follow_list = lambda author, relays=None: ([], "", 0, [])
    check(nostr_utils.follow_all([_target], _key.bech32()) is False and _sent == [],
          "an empty read publishes nothing")
    nostr_utils.get_follow_list = lambda author, relays=None: (["cd" * 32], "", 1_796_000_000,
                                                               [["p", "cd" * 32]])
    check(nostr_utils.follow_all([_target], _key.bech32()) is True
          and _sent == [[["p", "cd" * 32], ["p", "ab" * 32]]], "a read list is extended, never replaced")
finally:
    nostr_utils.publish_to_nostr, nostr_utils.get_follow_list = _pub, _gfl

print("unusual volume: more than ALERT_PER_HOUR notes in the trailing hour")
_now = 1_796_900_000
_recs = lambda ages: {f"p{i}": {"event_id": "e", "published_at": _now - a} for i, a in enumerate(ages)}
check(bot.published_last_hour(_recs([10] * 5), _now) == 5, "five in the hour count five")
check(bot.published_last_hour(_recs([10] * 5 + [3601, 7200]), _now) == 5, "older than an hour do not count")
check(bot.published_last_hour({"a": {"covered": "x", "published_at": _now}, "b": {"event_id": "e"}}, _now) == 0,
      "a covered record and one from before the alert do not count")

if failures:
    print(f"\n{len(failures)} failure(s)")
    sys.exit(1)
print("\nall passed")

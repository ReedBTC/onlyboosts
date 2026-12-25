#!/usr/bin/env python3
"""OnlyBoosts' Nostr figures as NIP-85 Trusted Assertions (kind 30385), one
addressable event per show, song or episode, and artist (OB-web and Reed,
2026-12-25: a design and a dry run; NOTHING IS SIGNED OR PUBLISHED until Reed
says so directly).

**The subject** is a NIP-73 identifier, the `d` tag, with the same value in an
`i` tag (a `#i` query finds it beside every other event about that podcast) and
its `k` tag. The guid is written exactly as the collector holds it, never
case-folded: a consumer queries `#d` / `#i` by exact string.

  show     podcast:guid:<feed guid>                 k podcast:guid
  item     podcast:item:guid:<item guid>            k podcast:item:guid
           plus the feed as a second `i` / `k`, since an item guid names
           no feed (161 item guids sit under more than one; those are skipped)
  artist   podcast:publisher:guid:<publisher guid>  k podcast:publisher:guid

**The figures** are the site's all-time figures, in the site's order: sats,
boosts, boosters (`boost_amount`, `boost_cnt`, `booster_cnt`), plus
`first_boost_at` / `last_boost_at`. They are counted over `db.credited_rows()`,
the rows every total on the site counts, so exclusions, duplicates, merged
guids and value-time-split credits come out the way they do on the site. No
`rank`: our chart place moves for most shows every day while their figures do
not (see the design note), which would defeat republish-on-change.

**What may be a subject.** A feed we have resolved (a `shows` row; an item needs
its `episodes` row in that feed), whether or not it has a title, and never a
dead one; never a playlist (`db.not_playlist`), never the rollup's
synthetic `unknown:` slot, never a guid the collector has folded into another
(`guid_aliases`: the canonical guid carries the figures), never a show, feed or
episode on excludes.json, and at least FLOOR_BOOSTERS boosters.

**A dead feed** (Reed, 2026-12-25: not a missing name) is one whose RSS our last
read found gone (404 or 410, `shows.podroll_status`, read daily) AND that
Podcast Index has not fetched successfully in DEAD_AFTER days, or does not list.
A 5xx, a timeout or a TLS error is never dead. Its items are left out with it.
Podcast Index is asked only about feeds our read found gone, at most weekly
(PI_CACHE_PATH). A guid no index resolved to a feed is not a subject either:
nothing says it was ever a feed (310 slugs, 110 item guids in the show slot).

**Republish only on change** (NIP-85): each subject's tag set is hashed and the
hash last published is kept in STATE_PATH. A subject that stops being one (a
new exclusion, a merge, its last boost excluded) is withdrawn with one kind-5
event whose `a` tags name each coordinate, `30385:<service pubkey>:<d>`; the
`d` value itself contains colons, so a reader splits the coordinate on the
first two only.

DRY_RUN writes the unsigned events it would publish to DRY_RUN_PATH, one JSON
per line, and moves no state. There is no publish path yet.
"""
import argparse
import hashlib
import json
import os
import sqlite3
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "global-boost-scan"))
import db  # noqa: E402  (credited_rows, not_playlist: the site's one definition)

DRY_RUN = True

KIND = 30385
SITE = "https://onlyboosts.social"
DB_PATH = os.path.join(HERE, "..", "global-boost-scan", "data", "onlyboosts.db")
STATE_PATH = os.path.join(HERE, "state_assertions.json")
PI_CACHE_PATH = os.path.join(HERE, "state_pi_dead.json")
CREDENTIALS = "/home/reed/.config/nostr-bots/credentials.env"
DEAD_AFTER = 180          # days with no good Podcast Index fetch
PI_RECHECK = 7 * 86400
GONE = ("http-404", "http-410")
DRY_RUN_PATH = os.path.join(HERE, "dry-run", "events.jsonl")

#: The service key, used for this algorithm (all-time figures) and nothing else;
#: NIP-85 wants a new key for a new algorithm (a windowed figure would be one).
NSEC_FIELD = "NSEC_ONLYBOOSTS_STATS_ALLTIME"
SERVICE_PUBKEY = "99f021997d6c4befcbe64ce98b635cb7d45eba888f68b0e1466b56a34f99c943"
SERVICE_PUBKEY_PLACEHOLDER = SERVICE_PUBKEY

#: Proposed publish set (docs/relay-sets.md: publish sets are generous).
#: relay.onlyboosts.social refuses kind 30385 until relay/policy/policy.py admits
#: it from the service key. relay.ditto.pub lists NIP-85 and already holds
#: 30385s; relay.fountain.fm and relay.damus.io are left out.
RELAYS = [
    "wss://relay.onlyboosts.social",
    "wss://relay.ditto.pub",
    "wss://nos.lol",
    "wss://relay.primal.net",
]

#: The key's profile and relay list go wider than the assertions, so a client
#: can learn who the key is (OB-web's text, 2026-12-25; the NIP-05 is live only
#: once OB-web's stats-key branch is on main, so it ships first).
PROFILE_RELAYS = RELAYS[:1] + ["wss://nos.lol", "wss://relay.ditto.pub", "wss://purplepag.es"]
PROFILE = {
    "name": "OnlyBoosts All-Time Stats",
    "about": ("All-time Nostr boost figures for podcasts and music, published by OnlyBoosts as "
              "NIP-85 trusted assertions (kind 30385) on wss://relay.onlyboosts.social. Each show, "
              "episode, song and artist carries sats, boosts and boosters. The signature says the "
              "figures are ours, not that they are right; every boost note behind them is public."),
    "nip05": "stats-alltime@onlyboosts.social",
    "website": "https://onlyboosts.social/about#signed-stats",
    # the main OnlyBoosts account's (its kind 0, 2026-12-25); no lud16: nobody zaps a stats key
    "picture": "https://pfp.nostr.build/d095a2d157cd1948c893ea533fb05322718f540fb37b701d93f661c895edec86.png",
    "banner": "https://image.nostr.build/978ac3cbc819112efe8ba05e33b05d36b0e21ac0643b51491220572f62761424.jpg",
}

FLOOR_BOOSTERS = 1

FEED, ITEM, PUBLISHER = "podcast:guid:", "podcast:item:guid:", "podcast:publisher:guid:"


# ── the subjects ──────────────────────────────────────────────────────────────
def _excluded(conn, kind):
    return {r[0] for r in conn.execute("SELECT id FROM excluded_ids WHERE kind=?", (kind,))}


def is_dead(status, pi, now):
    """Our read found the feed gone, and Podcast Index has not fetched it in
    DEAD_AFTER days (or does not list it). `pi` is {"found", "last_good"} or None
    when unasked, which is never dead."""
    if status not in GONE or pi is None:
        return False
    return not pi.get("found") or not pi.get("last_good") or now - pi["last_good"] > DEAD_AFTER * 86400


def pi_lookup(guids, cache, now, ask):
    """Fill `cache` {guid: {"found", "last_good", "at"}} for guids not asked in
    PI_RECHECK. `ask(guid)` returns PI's feed dict or None, and raises on a
    failure, which leaves that guid unasked (so not dead)."""
    for g in guids:
        if now - cache.get(g, {}).get("at", 0) < PI_RECHECK:
            continue
        try:
            f = ask(g)
        except Exception:
            continue
        cache[g] = {"found": bool(f and f.get("id")),
                    "last_good": (f or {}).get("lastGoodHttpStatusTime") or None, "at": now}
    return cache


def subjects(conn, floor=FLOOR_BOOSTERS, dead_info=None, now=None):
    """{d: {"kind": show|item|artist, "fig": (sats, boosts, boosters, first, last),
    "feed": feed guid (items), "title": str}} for everything that may be published.
    `dead_info` is the Podcast Index cache for feeds our read found gone."""
    now = now or int(time.time())
    dead_info = dead_info or {}
    src = db.credited_rows()
    np_ = db.not_playlist("x.podcast_guid")
    titled = {g: (t, m) for g, t, m, st in conn.execute(
        "SELECT podcast_guid, title, COALESCE(medium,'podcast'), podroll_status FROM shows")
        if not is_dead(st, dead_info.get(g), now)}
    episodes = {i: (g, t) for i, g, t in conn.execute(
        "SELECT item_guid, podcast_guid, title FROM episodes")}
    folded = {r[0] for r in conn.execute("SELECT raw_guid FROM guid_aliases")}
    bad_shows = {g.lower() for g in _excluded(conn, "show")}
    feeds = _excluded(conn, "show_feed")
    if feeds:
        q = ",".join("?" * len(feeds))
        bad_shows |= {g.lower() for (g,) in conn.execute(
            f"SELECT podcast_guid FROM shows WHERE feed_url IN ({q})", list(feeds))}
    bad_items = _excluded(conn, "episode")

    def show_ok(g):
        return g in titled and g not in folded and g.lower() not in bad_shows

    fig = "COALESCE(SUM(x.sats),0), COUNT(DISTINCT x.event_id), COUNT(DISTINCT x.booster_pubkey), MIN(x.created_at), MAX(x.created_at)"
    real = "x.podcast_guid IS NOT NULL AND x.podcast_guid NOT LIKE 'unknown:%'"
    out = {}
    for g, *f in conn.execute(f"SELECT x.podcast_guid, {fig} FROM {src} x WHERE {real} AND {np_} GROUP BY x.podcast_guid"):
        if show_ok(g) and f[2] >= floor:
            out[FEED + g] = {"kind": "show", "fig": tuple(f), "title": titled[g][0], "medium": titled[g][1]}

    rows = conn.execute(f"""SELECT x.podcast_guid, x.item_guid, {fig} FROM {src} x
                            WHERE {real} AND {np_} AND COALESCE(x.item_guid,'') != ''
                            GROUP BY x.podcast_guid, x.item_guid""").fetchall()
    feeds_of = {}
    for g, i, *_ in rows:
        feeds_of.setdefault(i, set()).add(g)
    for g, i, *f in rows:
        if (len(feeds_of[i]) == 1 and show_ok(g) and episodes.get(i, (None,))[0] == g
                and i not in bad_items and f[2] >= floor):
            out[ITEM + i] = {"kind": "item", "fig": tuple(f), "feed": g, "title": episodes[i][1],
                             "medium": titled[g][1]}

    for p, t, *f in conn.execute(f"""SELECT s.publisher_guid, pub.title, {fig} FROM {src} x
                                     JOIN shows s ON s.podcast_guid = x.podcast_guid
                                     JOIN publishers pub ON pub.publisher_guid = s.publisher_guid
                                     WHERE {real} AND COALESCE(s.medium,'podcast') = 'music'
                                     GROUP BY s.publisher_guid"""):
        if f[2] >= floor:
            out[PUBLISHER + p] = {"kind": "artist", "fig": tuple(f), "title": t}
    return out


# ── the events ────────────────────────────────────────────────────────────────
def page_url(d, s):
    from urllib.parse import quote
    if s["kind"] == "show":
        return f"{SITE}/show/{quote(d[len(FEED):], safe='')}"
    if s["kind"] == "item":
        return (f"{SITE}/episode/{quote(d[len(ITEM):], safe='')}"
                f"?show={quote(s['feed'], safe='')}")
    return f"{SITE}/artist/{quote(d[len(PUBLISHER):], safe='')}"


def tags_for(d, s):
    sats, boosts, boosters, first, last = s["fig"]
    k = {"show": "podcast:guid", "item": "podcast:item:guid", "artist": "podcast:publisher:guid"}[s["kind"]]
    noun = {"show": "album" if s.get("medium") == "music" else "podcast",
            "item": "song" if s.get("medium") == "music" else "episode", "artist": "artist"}[s["kind"]]
    named = f"the {noun} {s['title']}" if s.get("title") else f"an {noun}" if noun[0] in "ae" else f"a {noun}"
    tags = [["d", d], ["i", d, page_url(d, s)], ["k", k]]
    if s["kind"] == "item":
        tags += [["i", FEED + s["feed"]], ["k", "podcast:guid"]]
    tags += [["boost_amount", str(sats)], ["boost_cnt", str(boosts)], ["booster_cnt", str(boosters)],
             ["first_boost_at", str(first)], ["last_boost_at", str(last)],
             ["alt", f"OnlyBoosts Nostr boost stats for {named}"]]
    return tags


def digest(tags):
    return hashlib.sha256(json.dumps(tags, separators=(",", ":")).encode()).hexdigest()


def plan(subs, state):
    """(events to publish [(d, tags, hash)], coordinates to withdraw [d])."""
    publish = []
    for d in sorted(subs):
        t = tags_for(d, subs[d])
        h = digest(t)
        if state.get(d) != h:
            publish.append((d, t, h))
    withdraw = sorted(d for d in state if d not in subs)
    return publish, withdraw


def template(tags, now):
    return {"kind": KIND, "created_at": now, "tags": tags, "content": ""}


def deletion(ds, now, pubkey=SERVICE_PUBKEY_PLACEHOLDER):
    return {"kind": 5, "created_at": now, "content": "no longer an OnlyBoosts subject",
            "tags": [["a", f"{KIND}:{pubkey}:{d}"] for d in ds] + [["k", str(KIND)]]}


def pi_ask():
    sys.path.insert(0, os.path.join(HERE, "..", "shared"))
    from nostr_utils import load_config
    import enrich
    cfg = load_config(CREDENTIALS)
    key, secret = cfg.get("LOCAL_BITCOINERS_INDEX_KEY"), cfg.get("LOCAL_BITCOINERS_INDEX_SECRET")

    def ask(g):
        f = enrich.pi_get("podcasts/byguid", {"guid": g}, key, secret).get("feed")
        time.sleep(0.3)                     # serial, one host (third-party probe rule)
        return (f[0] if f else None) if isinstance(f, list) else f
    return ask


def profile_events(now):
    """The key's kind 0 and its kind 10002, whose one relay is where the
    assertions live (the same relay the NIP-05 hint names)."""
    return [{"kind": 0, "created_at": now, "tags": [], "content": json.dumps(PROFILE, ensure_ascii=False)},
            {"kind": 10002, "created_at": now, "tags": [["r", RELAYS[0]]], "content": ""}]


def load_state(path=STATE_PATH):
    try:
        with open(path) as f:
            return json.load(f)
    except FileNotFoundError:
        return {}


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--db", default=DB_PATH)
    ap.add_argument("--out", default=DRY_RUN_PATH)
    ap.add_argument("--floor", type=int, default=FLOOR_BOOSTERS)
    a = ap.parse_args(argv)
    if not DRY_RUN:
        sys.exit("publishing is not built: it waits on Reed's go, the service key and the relay policy")
    conn = sqlite3.connect(f"file:{a.db}?mode=ro", uri=True)
    now = int(time.time())
    gone = [g for (g,) in conn.execute(
        f"SELECT podcast_guid FROM shows WHERE podroll_status IN ({','.join('?' * len(GONE))})", GONE)]
    cache = pi_lookup(gone, load_state(PI_CACHE_PATH), now, pi_ask())
    with open(PI_CACHE_PATH, "w") as f:    # a cache, not publish state: written in a dry run too
        json.dump(cache, f)
    subs = subjects(conn, a.floor, cache, now)
    dead = sum(1 for g in gone if is_dead(dict(conn.execute(
        "SELECT podcast_guid, podroll_status FROM shows WHERE podcast_guid=?", (g,))).get(g), cache.get(g), now))
    publish, withdraw = plan(subs, load_state())
    os.makedirs(os.path.dirname(a.out), exist_ok=True)
    with open(a.out, "w") as f:
        for _, t, _ in publish:
            f.write(json.dumps(template(t, now), separators=(",", ":")) + "\n")
        if withdraw:
            f.write(json.dumps(deletion(withdraw, now), separators=(",", ":")) + "\n")
    by = {}
    for s in subs.values():
        by[s["kind"]] = by.get(s["kind"], 0) + 1
    with open(os.path.join(os.path.dirname(a.out), "profile.jsonl"), "w") as f:
        for e in profile_events(now):
            f.write(json.dumps(e, ensure_ascii=False) + "\n")
    print(f"[dry-run] dead feeds left out {dead} of {len(gone)} our read found gone")
    print(f"[dry-run] subjects {by}; would publish {len(publish)}, withdraw {len(withdraw)}; wrote {a.out}")


if __name__ == "__main__":
    main()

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

**What may be a subject.** A real feed or item we know (a titled `shows` /
`episodes` row), never a playlist (`db.not_playlist`), never the rollup's
synthetic `unknown:` slot, never a guid the collector has folded into another
(`guid_aliases`: the canonical guid carries the figures), never a show, feed or
episode on excludes.json, and at least FLOOR_BOOSTERS boosters.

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
DRY_RUN_PATH = os.path.join(HERE, "dry-run", "events.jsonl")

#: The service key's credentials.env field (proposed; the key does not exist).
NSEC_FIELD = "NSEC_ONLYBOOSTS_STATS"
SERVICE_PUBKEY_PLACEHOLDER = "<service-pubkey>"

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

FLOOR_BOOSTERS = 1

FEED, ITEM, PUBLISHER = "podcast:guid:", "podcast:item:guid:", "podcast:publisher:guid:"


# ── the subjects ──────────────────────────────────────────────────────────────
def _excluded(conn, kind):
    return {r[0] for r in conn.execute("SELECT id FROM excluded_ids WHERE kind=?", (kind,))}


def subjects(conn, floor=FLOOR_BOOSTERS):
    """{d: {"kind": show|item|artist, "fig": (sats, boosts, boosters, first, last),
    "feed": feed guid (items), "title": str}} for everything that may be published."""
    src = db.credited_rows()
    np_ = db.not_playlist("x.podcast_guid")
    titled = {g: (t, m) for g, t, m in conn.execute(
        "SELECT podcast_guid, title, COALESCE(medium,'podcast') FROM shows WHERE COALESCE(title,'') != ''")}
    episodes = {i: (g, t) for i, g, t in conn.execute(
        "SELECT item_guid, podcast_guid, title FROM episodes WHERE COALESCE(title,'') != ''")}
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
                                       AND COALESCE(pub.title,'') != ''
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
    tags = [["d", d], ["i", d, page_url(d, s)], ["k", k]]
    if s["kind"] == "item":
        tags += [["i", FEED + s["feed"]], ["k", "podcast:guid"]]
    tags += [["boost_amount", str(sats)], ["boost_cnt", str(boosts)], ["booster_cnt", str(boosters)],
             ["first_boost_at", str(first)], ["last_boost_at", str(last)],
             ["alt", f"OnlyBoosts Nostr boost stats for the {noun} {s['title'] or ''}".strip()]]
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
    subs = subjects(conn, a.floor)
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
    print(f"[dry-run] subjects {by}; would publish {len(publish)}, withdraw {len(withdraw)}; wrote {a.out}")


if __name__ == "__main__":
    main()

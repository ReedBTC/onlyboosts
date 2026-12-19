"""Show similarity by distinct-booster overlap: the data behind the
recommendation rails (Recommended For You, Because You Boosted X).

For every show with at least MIN_BOOSTERS distinct boosters, its TOP most
similar shows by cosine over the booster sets:

    score = |A ∩ B| / sqrt(|A| · |B|)

One person counts once however many times they boosted, excluded and
duplicate rows are out through db.not_excluded(), and the candidates are
partitioned by medium side the way the feeds are (COALESCE(medium,'podcast')
= 'music' against everything else), so a podcast seeds podcast neighbours and
an album seeds music neighbours.

⚠️ THE RELAY-BOT PUBLISHER KEYS ARE NOT BOOSTERS HERE. Boostr_Bot, MSP_bot and
the other republishers sign one key across every donor they relay, so each
reads as one person who boosted hundreds of shows and manufactures overlap
between shows that share no listener. Measured 2026-10-17 on the live index:
with the keys in, 234 music shows cleared the floor and 6,627 music pairs
overlapped; with them out, 203 and 4,354. The set is clients.PUBLISHER_PUBKEYS
less chadf-boostbot, the same complement functions/api/v1/_common.js#PUBLISHERS
takes for the member wall: that bot publishes Chad's own boosts, so it is one
person.

The table changes slowly and is recomputed whole on the daily podroll run
(`onlyboosts_globalscan.py similar`), then replaced wholesale in D1 by
`d1_sync.py --remote-similar`, the podroll rule. Nothing is stored per
member: the edge POSTs a member's seed shows and sums scores over the
candidates, which is why the full top 20 is stored with `shared_boosters`
rather than a floor being applied here. A single-seed rail can floor at
shared_boosters >= 2 (half of all pairs share exactly one booster; the podcast
median score is 0.09 and the music median 0.24) and the summed rail can relax
it, without a resync.

Corpus at build time (2026-10-17): 2,530 boosted shows, 1,376 with one
booster; 455 podcast + 234 music shows at the floor of three; top-20 tables of
8.3k + 4.1k rows.

SONG SIMILARITY (2026-12-19, Reed's songs-first go, shape agreed with OB-web):
the same cosine, floor, TOP and publisher-key skip, one level down: every song
(a music item_guid) with at least MIN_BOOSTERS distinct boosters, its TOP most
similar songs, stored in song_similar keyed on item_guid alone (D1's episodes
and boost_credits key). A song's boosters are read through db.credited_rows(),
so a boost during a value-time split counts on the song it played over (the
role='track' credit) as well as a direct song boost; the host side of that
split is a podcast and never enters. Same-album pairs are kept (OB-web: the
site's rail applies its own album and artist caps; the API is uncapped). Each
row carries both songs' feed guids, so the album cap needs no join. Measured
2026-12-19: 243 of 1,611 boosted songs at the floor, carrying half of all song
sats; most music feeds are singles, so the gain over show_similar is in the
multi-song feeds and the credits.
"""
import collections
import math

import clients
import db

TOP = 20
MIN_BOOSTERS = 3
MEMBER_BOT = "chadf-boostbot"


def excluded_pubkeys():
    """The relay-bot publisher keys: every registered publisher except the one
    that is also a member (see the module docstring)."""
    return {pk for pk, slug in clients.PUBLISHER_PUBKEYS.items() if slug != MEMBER_BOT}


def booster_sets(conn):
    """{show_guid: set(booster_pubkey)} over live boosts, plus {guid: side}."""
    eg = db.effective_guid("b")
    skip = excluded_pubkeys()
    sets = collections.defaultdict(set)
    side = {}
    for g, pk, sd in conn.execute(f"""
            SELECT {eg} AS g, b.booster_pubkey,
                   CASE WHEN COALESCE(s.medium,'podcast')='music'
                        THEN 'music' ELSE 'podcast' END
            FROM boosts b LEFT JOIN shows s ON s.podcast_guid = {eg}
            WHERE {eg} IS NOT NULL AND {db.not_excluded('b')} AND {db.not_playlist(eg)}"""):
        if pk in skip:
            continue
        sets[g].add(pk)
        side[g] = sd
    return sets, side


def _neighbours(sets, cand, top):
    """Cosine over `sets` among `cand`: ([(a, b, score, shared, rank)], pairs),
    rank 1..top per key, ordered by score desc, shared desc, key asc."""
    inv = collections.defaultdict(list)
    for g in cand:
        for pk in sets[g]:
            inv[pk].append(g)
    shared = collections.Counter()
    for lst in inv.values():
        lst.sort()
        for i in range(len(lst)):
            for j in range(i + 1, len(lst)):
                shared[(lst[i], lst[j])] += 1
    nb = collections.defaultdict(list)
    for (a, b), k in shared.items():
        sc = k / math.sqrt(len(sets[a]) * len(sets[b]))
        nb[a].append((sc, k, b))
        nb[b].append((sc, k, a))
    rows = []
    for g, lst in nb.items():
        lst.sort(key=lambda x: (-x[0], -x[1], x[2]))
        for rank, (sc, k, other) in enumerate(lst[:top], 1):
            rows.append((g, other, round(sc, 6), k, rank))
    return rows, len(shared), len(nb)


def compute(conn, top=TOP, min_boosters=MIN_BOOSTERS):
    """Returns (rows, stats). Rows are (podcast_guid, other_guid, score,
    shared_boosters, rank) tuples, rank 1..top per show, ordered by score
    desc, shared desc, guid asc so the output is deterministic."""
    sets, side = booster_sets(conn)
    rows = []
    stats = {"shows": len(sets), "sides": {}}
    for sd in ("podcast", "music"):
        cand = [g for g in sets if side[g] == sd and len(sets[g]) >= min_boosters]
        side_rows, pairs, with_nb = _neighbours(sets, cand, top)
        rows.extend(side_rows)
        stats["sides"][sd] = {"candidates": len(cand), "pairs": pairs,
                              "with_neighbours": with_nb, "rows": len(side_rows)}
    return rows, stats


def song_booster_sets(conn):
    """({item_guid: set(booster_pubkey)}, {item_guid: feed guid}) over live
    music boosts, credits included (see the module docstring). A song's feed is
    the one most of its rows name, ties to the smaller guid."""
    skip = excluded_pubkeys()
    sets = collections.defaultdict(set)
    feeds = collections.defaultdict(collections.Counter)
    for item, pk, g in conn.execute(f"""
            SELECT b.item_guid, b.booster_pubkey, b.podcast_guid
            FROM {db.credited_rows()} b JOIN shows s ON s.podcast_guid = b.podcast_guid
            WHERE b.item_guid IS NOT NULL AND s.medium = 'music'
              AND {db.not_playlist('b.podcast_guid')}"""):
        if pk in skip:
            continue
        sets[item].add(pk)
        feeds[item][g] += 1
    feed = {i: min(c.items(), key=lambda x: (-x[1], x[0]))[0] for i, c in feeds.items()}
    return sets, feed


def compute_songs(conn, top=TOP, min_boosters=MIN_BOOSTERS):
    """Returns (rows, stats). Rows are (item_guid, other_item_guid,
    podcast_guid, other_podcast_guid, score, shared_boosters, rank)."""
    sets, feed = song_booster_sets(conn)
    cand = [i for i in sets if len(sets[i]) >= min_boosters]
    pair_rows, pairs, with_nb = _neighbours(sets, cand, top)
    rows = [(a, b, feed[a], feed[b], sc, k, r) for a, b, sc, k, r in pair_rows]
    return rows, {"songs": len(sets), "candidates": len(cand), "pairs": pairs,
                  "with_neighbours": with_nb, "rows": len(rows)}

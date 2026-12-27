#!/usr/bin/env python3
"""Enrichment pass: Podcast Index show/episode metadata + kind-0 booster profiles.

Runs after the scan has stored boosts. Each distinct show guid, episode guid, and
booster pubkey is resolved once and cached in SQLite; re-runs only fill gaps.
Shownotes are stored in FULL (HTML stripped to plain text, but not length-capped
— OnlyBoosts wants the complete notes; truncation is a render-time concern).
"""

import hashlib
import html
import json
import re
import time

import requests
import safe_fetch

from collector_common import query_relay

PODCAST_INDEX_BASE = "https://api.podcastindex.org/api/1.0"
MUSIC_INDEX_BASE = "https://api.musicindex.org/music/v1"
MI_TIMEOUT = 10
MI_PAUSE = 0.5          # seconds between Music Index calls: it 502'd under a fast sweep
_HTML_TAG_RE = re.compile(r"<[^>]+>")


# ── Podcast Index ─────────────────────────────────────────────────────────────
def pi_headers(key, secret):
    epoch = str(int(time.time()))
    auth = hashlib.sha1((key + secret + epoch).encode()).hexdigest()
    return {"X-Auth-Date": epoch, "X-Auth-Key": key, "Authorization": auth,
            "User-Agent": "OnlyBoosts-GlobalScan/1.0"}


def pi_get(path, params, key, secret):
    r = requests.get(f"{PODCAST_INDEX_BASE}/{path}", params=params,
                     headers=pi_headers(key, secret), timeout=15)
    r.raise_for_status()
    return r.json()


def clean_html(raw):
    """HTML → plain text (tags to spaces, entities unescaped). NOT length-capped."""
    if not raw:
        return None
    text = _HTML_TAG_RE.sub(" ", raw)
    text = html.unescape(text)
    text = re.sub(r"\s+", " ", text).strip()
    return text or None


def _normalize_language(raw):
    """RSS channel <language> → primary subtag, lowercased. None when absent.

    The region is deliberately dropped: measured over all 943 titled shows in the
    index, 36 distinct raw tags describe ~21 languages — 'en', 'en-us', 'en-US',
    'en-gb', 'en-au' are one language and five filter entries, and the case varies
    by publisher. A reader filtering for German wants Einundzwanzig whether the feed
    says 'de' or 'de-de'. Anything that isn't a plausible subtag (2-3 alpha, per
    ISO 639) is dropped rather than stored — a junk value would become a junk
    filter option, and NULL already means "not declared".
    """
    tag = (raw or "").strip().lower()
    if not tag:
        return None
    primary = re.split(r"[-_]", tag, 1)[0]
    return primary if re.fullmatch(r"[a-z]{2,3}", primary) else None


def _show_from_feed(feed, podcast_guid=None):
    """Normalize a Podcast Index `feed` object into our shows-table shape. When
    `podcast_guid` is omitted it's taken from the feed's own podcastGuid (used when
    we looked the feed up by id/url and are learning its real guid)."""
    if not feed:
        return None
    guid = podcast_guid or feed.get("podcastGuid")
    if not guid:
        return None
    # PI maps RSS channel <image><url> to `image` and <itunes:image> to `artwork`.
    # Prefer `image` but keep `artwork` as a distinct second-chance URL: some feeds
    # (e.g. Homegrown Hits) list a rotted <image> alongside a live <itunes:image>,
    # so the site's <img> can fall back on a 404 instead of showing nothing. Only
    # carried when it actually differs from the chosen primary.
    image = feed.get("image") or feed.get("artwork")
    artwork = feed.get("artwork")
    return {
        "podcast_guid": guid,
        "title":     feed.get("title"),
        "image":     image,
        "artwork":   artwork if (artwork and artwork != image) else None,
        "feed_url":  feed.get("url"),
        "itunes_id": feed.get("itunesId"),
        "feed_id":   feed.get("id"),
        "medium":    feed.get("medium") or "podcast",
        # <itunes:author>: the artist on music feeds, a weak "by" line on podcasts.
        # Raw, un-filtered — the site decides whether it's worth showing (hidden when
        # it just repeats the title). NOT a podcast:person credit; PI exposes no
        # channel-level person data, and it's present on only ~6% of feeds anyway.
        "author":    (feed.get("author") or "").strip() or None,
        # When the feed's newest item was published, unix seconds. NOT on the
        # byguid answer (measured 2026-10-29: byguid and byfeedid carry only
        # lastUpdateTime, which moves on any feed edit); resolve_show fills it
        # with one episodes/byfeedid call, podcasts only. See newest_item_ts().
        "newest_item_ts": None,
        # RSS channel <language>, normalized to the primary subtag. Rides the
        # byguid call we already make, so it costs no extra request. Coverage is
        # split hard by medium — 99% of podcasts, 48% of music, because Wavlake
        # (198 of the 251 music misses) publishes no <language> at all.
        "language":  _normalize_language(feed.get("language")),
        # The channel <description>, HTML stripped the way episode show notes
        # are. Rides the same byguid answer; feeds the show page, the front-door
        # search (podcasts_fts) and nothing else. Not length-capped: measured
        # 2026-10-17, the episode column it mirrors tops out at 9.5 KB.
        "description": clean_html(feed.get("description")),
        # Music only: how many items the feed carries, so the site can tell a
        # single from an album. PI's episodeCount matched the feed's own <item>
        # count 39 of 39 on a 2026-12-19 sample. A 0 or a missing count is
        # unknown, never a guess (db.upsert_show keeps the value it had); the
        # podroll sweep's RSS count fills where PI has none.
        "track_count": _track_count(feed),
    }


def _track_count(feed):
    if (feed.get("medium") or "podcast") != "music":
        return None
    n = feed.get("episodeCount")
    return n if isinstance(n, int) and not isinstance(n, bool) and n > 0 else None


def feed_answers(feed):
    """Podcast Index's last crawl actually reached this feed: a 2xx/3xx
    `lastHttpStatus`. PI keeps a feed whose URL has been 404 for a year with
    `dead: 0`, so `dead` is not the test."""
    st = feed.get("lastHttpStatus")
    return isinstance(st, int) and 200 <= st < 400


def live_sibling(feed, key, secret, log=print):
    """A SECOND Podcast Index entry for the same podcast:guid whose feed still
    answers, or None.

    ⚠️ `podcasts/byguid` RETURNS ONE FEED PER GUID AND IT IS NOT ALWAYS THE LIVE
    ONE. A show that moves hosts and keeps its guid — Stacker News Live went
    from Anchor to a Fountain-hosted feed in August 2025 — leaves PI holding two
    feed ids under one podcastGuid, and byguid answered the Anchor one, 404 since
    2025-08-26, on every look. Every episode after the move exists only on the
    other feed, so `episodes/byguid` with our feed id said "not found" and the
    raw-RSS fallback fetched a 404, for a year. The one window the row was right
    was the two days between the Fountain resolver writing the live feed by URL
    (2026-09-01) and the show refresh writing byguid's answer back (09-03).

    The sibling is found through the identifiers the dead entry itself carries —
    its `itunesId`, then a title search — and accepted ONLY when it names the
    same podcastGuid and answers. It is then re-read through `podcasts/byfeedid`
    because the search and itunes objects are thinner (byitunesid returned
    `medium: null` for a feed byfeedid calls `podcast`), and `_show_from_feed`
    would file a music show as a podcast off the thin one. Two to three extra
    calls, on the rare path only."""
    guid, dead_id = feed.get("podcastGuid"), feed.get("id")
    if not guid:
        return None
    candidates = []
    if feed.get("itunesId"):
        try:
            candidates.append(pi_get("podcasts/byitunesid", {"id": feed["itunesId"]},
                                     key, secret).get("feed") or {})
        except Exception as e:
            log(f"  [warn] PI byitunesid lookup failed for {feed['itunesId']}: {e}")
    if feed.get("title"):
        try:
            candidates.extend(pi_get("search/byterm", {"q": feed["title"]},
                                     key, secret).get("feeds") or [])
        except Exception as e:
            log(f"  [warn] PI search failed for {feed['title']!r}: {e}")
    for c in candidates:
        if not c.get("id") or c["id"] == dead_id or c.get("podcastGuid") != guid:
            continue
        if not feed_answers(c):
            continue
        try:
            full = pi_get("podcasts/byfeedid", {"id": c["id"]}, key, secret).get("feed") or {}
        except Exception as e:
            log(f"  [warn] PI byfeedid lookup failed for {c['id']}: {e}")
            continue
        if full.get("podcastGuid") == guid and feed_answers(full):
            log(f"  show {guid}: PI byguid names feed {dead_id} "
                f"(status {feed.get('lastHttpStatus')}); taking live sibling "
                f"{full['id']} {full.get('url')}")
            return full
    return None


def moved_entry(feed, moved_to, key, secret, log=print, pinned=False):
    """The Podcast Index entry at the address the show's feed permanently
    redirects to, when it is a DIFFERENT entry for the SAME podcast:guid and
    answers; else None.

    ⚠️ A MOVED FEED CAN LEAVE BYGUID ON A STALE ENTRY THAT STILL ANSWERS.
    live_sibling covers the old entry going dead; this is the other half. When
    a host submits the new address to PI before PI's crawler meets the 301 on
    the old one, PI keeps both entries and byguid keeps answering the old one,
    which PI still crawls THROUGH the redirect (lastHttpStatus 200) but has
    stopped updating. Local Bitcoiners, Fountain to Podhome on 2026-11-25:
    byguid named 7683299, last crawled two days earlier with the show cover on
    every episode, while 8129640 at the Podhome address carried the new
    per-episode art (BMB, which also reads byguid, showed the stale art too).
    Measured over every boosted show the same day: four such pairs, every one
    a 301 chain. A redirect that lands on a different podcast:guid is a
    different show to PI and is never taken here, unless `pinned`: a hand
    decision (resolve_guids `feeds`) that the show lives at that URL whatever
    guid PI files it under."""
    if not moved_to or moved_to == feed.get("url"):
        return None
    try:
        cand = pi_get("podcasts/byfeedurl", {"url": moved_to}, key, secret).get("feed") or {}
    except Exception as e:
        log(f"  [warn] PI byfeedurl lookup failed for {moved_to}: {e}")
        return None
    if (cand.get("id") and cand["id"] != feed.get("id") and feed_answers(cand)
            and (pinned or cand.get("podcastGuid") == feed.get("podcastGuid"))):
        log(f"  show {feed.get('podcastGuid')}: feed moved to {moved_to}; taking PI entry "
            f"{cand['id']} over byguid's {feed.get('id')}")
        return cand
    return None


def resolve_show(podcast_guid, key, secret, moved_to=None, pinned_feed=None):
    """`moved_to` is shows.feed_moved_to (db.record_feed_move), `pinned_feed` a
    curated `feeds` entry, which wins and may cross guids; only the show
    refresh passes them, the one caller that re-reads rows we already have."""
    try:
        feed = (pi_get("podcasts/byguid", {"guid": podcast_guid}, key, secret)
                .get("feed") or {})
        if feed and not feed_answers(feed):
            feed = live_sibling(feed, key, secret) or feed
        if pinned_feed:
            feed = moved_entry(feed, pinned_feed, key, secret, pinned=True) or feed
        elif feed:
            feed = moved_entry(feed, moved_to, key, secret) or feed
        show = _show_from_feed(feed, podcast_guid)
    except Exception as e:
        print(f"  [warn] PI show lookup failed for {podcast_guid}: {e}")
        return None
    if show and show.get("feed_id") and (show.get("medium") or "podcast") != "music":
        show["newest_item_ts"] = newest_item_ts(show["feed_id"], key, secret)
    return show


# ── Music Index: the fallback for a show guid Podcast Index does not hold ─────
# Reed, 2026-12-25: Music Index is a source of data, "at least as a fallback or
# something to check before we say something's missing". Hey Citizen's open
# index of the V4V music feeds (Wavlake, Fountain, the self-hosted DeMu hosts);
# the site already searches tracks with it (functions/_shared/music-index.js).
# Measured 2026-12-25: of 426 UUID-shaped boosted guids Podcast Index does not
# list, Music Index knew 22.
#
# Music Index holds music only (all 8,606 recent feeds raw_medium=music; a
# podcast guid answers 404), so this helps music guids and nothing else. A
# record whose raw_medium is not "music" (a musicL playlist, say) makes no row:
# a playlist is never a show.
#
# ⚠️ MUSIC INDEX FINDS A FEED; IT NEVER DECIDES WHAT ONE PAYS (Reed,
# 2026-12-25). /api/value resolves the stored feed URL (D1 podcasts.feed_url,
# projected from shows.feed_url) before the guid and reads the value block from
# that RSS, so a URL from a second index may become shows.feed_url only after
# the collector has fetched that RSS itself and the channel's own
# <podcast:guid> equals the guid, compared case-insensitively
# (verify_mi_feed). Until then, or when the guid differs, MI's URL lives in
# shows.mi_feed_url (local only, never projected) and feed_url stays NULL; a
# boost then resolves through Podcast Index by guid as before. feed_id and
# itunes_id are never filled from here. Nothing asks for value_blocks. Podcast
# Index answering on a later refresh replaces the row whole and clears meta_src.
def mi_feed(podcast_guid, session=None, timeout=MI_TIMEOUT):
    """Music Index's record for a feed guid: the `data` dict, or None when it
    answers 404 (it does not hold the feed). Any other failure RAISES: "could not
    ask" is never "missing"."""
    from urllib.parse import quote
    get = (session or requests).get
    r = get(f"{MUSIC_INDEX_BASE}/feeds/{quote(podcast_guid, safe='')}",
            headers={"User-Agent": "OnlyBoosts-GlobalScan/1.0"}, timeout=timeout)
    if r.status_code == 404:
        return None
    r.raise_for_status()
    data = (r.json() or {}).get("data")
    if not isinstance(data, dict):
        raise ValueError("Music Index answered without a feed record")
    return data


_CHANNEL_GUID_RE = re.compile(
    r"<podcast:guid\b[^>]*>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)", re.I)


def rss_channel_guid(xml):
    """The channel's own <podcast:guid>, from before the first <item>, or None."""
    if not xml:
        return None
    head = re.split(r"<item\b", xml, 1, flags=re.I)[0]
    m = _CHANNEL_GUID_RE.search(head)
    return m.group(1).strip() if m else None


def verify_mi_feed(url, podcast_guid, fetch=None):
    """'match' when the RSS at `url`, fetched by us, declares `podcast_guid` as
    its channel <podcast:guid> (case-insensitive); 'mismatch' when it declares
    another or none; 'could-not-fetch' when it did not answer."""
    xml = (fetch or fetch_feed)(url)
    if xml is None:
        return "could-not-fetch"
    g = rss_channel_guid(xml)
    return "match" if g and g.lower() == podcast_guid.lower() else "mismatch"


def _show_from_mi(data, podcast_guid):
    """Normalize a Music Index feed record into the shows-table shape, or None
    when it names a different guid, is not music, or has no title."""
    if not data or (data.get("feed_guid") or "").lower() != podcast_guid.lower():
        return None
    if (data.get("raw_medium") or "music") != "music":
        return None
    title = (data.get("title") or "").strip() or None
    if not title:
        return None
    n = data.get("episode_count")
    return {
        "podcast_guid": podcast_guid,
        "title": title,
        "image": data.get("image_url") or None,
        "artwork": None,
        "feed_url": None,           # ⚠️ only once verified: see the money rule above
        "mi_feed_url": (data.get("feed_url") or "").strip() or None,
        "feed_id": None,
        "itunes_id": None,
        "medium": "music",
        "author": (data.get("release_artist") or "").strip() or None,
        "language": _normalize_language(data.get("language")),
        "description": clean_html(data.get("description")),
        "newest_item_ts": data.get("newest_item_at") or None,
        # MI's episode_count is the feed's item count, PI's episodeCount's
        # counterpart; 0 or missing is unknown, never a guess.
        "track_count": n if isinstance(n, int) and not isinstance(n, bool) and n > 0 else None,
        "track_count_src": "mi",
        "meta_src": "mi",
    }


def resolve_show_mi(podcast_guid, session=None, fetch=None):
    """(show dict or None, asked, verified). `asked` is False when Music Index
    could not be asked, which the caller must not record as a miss. `verified`
    is verify_mi_feed's answer for MI's feed URL ('no-url' when it gave none,
    None when there is no show); only 'match' puts the URL in feed_url."""
    try:
        show = _show_from_mi(mi_feed(podcast_guid, session), podcast_guid)
    except Exception as e:
        print(f"  [warn] Music Index show lookup failed for {podcast_guid}: {e}")
        return None, False, None
    if not show:
        return None, True, None
    if not show["mi_feed_url"]:
        return show, True, "no-url"
    verified = verify_mi_feed(show["mi_feed_url"], podcast_guid, fetch)
    if verified == "match":
        show["feed_url"] = show["mi_feed_url"]
    return show, True, verified


def newest_item_ts(feed_id, key, secret):
    """When the feed's newest item was published, off `episodes/byfeedid` with
    max=1 (PI orders newest first), unix seconds; None when PI lists no item
    or the call fails. The recommendation rails read it to pass over a
    podcast whose newest episode is over six months old (Reed's call,
    2026-10-29; podcasts only, so resolve_show asks for the not-music side
    alone and albums never go stale). One extra request per podcast refresh,
    ~0.2s measured; the show refresh gate's cadence (daily for a show with a
    recent episode, monthly for a dormant one) is what keeps it moving.
    A failed call returns None and upsert_show keeps the value it had."""
    try:
        items = (pi_get("episodes/byfeedid", {"id": feed_id, "max": 1}, key, secret)
                 .get("items") or [])
    except Exception as e:
        print(f"  [warn] PI newest-item lookup failed for feed {feed_id}: {e}")
        return None
    if not items:
        return None
    ts = items[0].get("datePublished")
    return int(ts) if ts else None


def resolve_feed_by_id(feed_id, key, secret):
    """Resolve a Podcast Index feed id → our shows-table dict (its real podcastGuid
    included). For phantom guids that are actually PI feed ids."""
    try:
        feed = (pi_get("podcasts/byfeedid", {"id": feed_id}, key, secret)
                .get("feed") or {})
        return _show_from_feed(feed)
    except Exception as e:
        print(f"  [warn] PI byfeedid lookup failed for {feed_id}: {e}")
        return None


def resolve_feed_by_url(feed_url, key, secret):
    """Resolve a feed URL → our shows-table dict (its real podcastGuid included)."""
    try:
        feed = (pi_get("podcasts/byfeedurl", {"url": feed_url}, key, secret)
                .get("feed") or {})
        return _show_from_feed(feed)
    except Exception as e:
        print(f"  [warn] PI byfeedurl lookup failed for {feed_url}: {e}")
        return None


def resolve_episode(item_guid, feed_id, key, secret):
    try:
        params = {"guid": item_guid}
        if feed_id:
            params["feedid"] = feed_id
        ep = (pi_get("episodes/byguid", params, key, secret).get("episode") or {})
        if not ep or not ep.get("id"):
            return None
        return {
            "item_guid":      item_guid,
            "title":          ep.get("title"),
            "image":          ep.get("image") or ep.get("feedImage"),
            "published":      ep.get("datePublished"),
            "duration":       ep.get("duration"),
            # PI's `duration: 0` is faithful reporting of a feed that declares
            # none — db.upsert_episode refuses to let it erase a derived one.
            "duration_src":   "pi" if ep.get("duration") else None,
            "episode_number": ep.get("episode"),
            "podcast_guid":   ep.get("podcastGuid") or None,
            "feed_id":        ep.get("feedId"),
            "enclosure_url":  ep.get("enclosureUrl"),
            "enclosure_type": ep.get("enclosureType"),
            "description":    clean_html(ep.get("description")),   # FULL shownotes
        }
    except Exception as e:
        print(f"  [warn] PI episode lookup failed for {item_guid}: {e}")
        return None


# ── raw-RSS fallback ──────────────────────────────────────────────────────────
# Podcast Index is not the whole truth. Three ways an episode we hold boosts for
# is absent from its API but present in the publisher's feed (measured
# 2026-08-04 over the 432 unenriched episodes):
#   * <podcast:liveItem> — a live show. PI's episodes API never indexes these,
#     and they are the richest per-episode boosts we have.
#   * PI simply hasn't indexed the item yet, mostly within a week of publication.
#   * the item aged out of the feed's rolling window before PI (or we) caught it
#     — unfixable after the fact, which is why this runs at scan time rather
#     than waiting on the 7-day retry cooldown.
# A bare-guid PI lookup does NOT substitute (0 hits / 12 tried): it needs feed
# context, so this path is only reachable when we know the show's feed_url.
#
# Regex parsing, deliberately — same call as podroll.py: feeds in the wild are
# too often malformed for a strict XML parser, and we want the one item we can
# match rather than an exception over the whole document.
FEED_CAP_BYTES = 8_000_000     # full item list, not just the channel header
FEED_TIMEOUT = 25
FEED_UA = {"User-Agent": "OnlyBoosts/1.0 (+https://onlyboosts.social; episode enrichment)"}

# <item> and <podcast:liveItem> both hold an episode; the namespace prefix is the
# feed's to choose, so match any.
_ITEM_BLOCK_RE = re.compile(
    r"<(?:[a-zA-Z0-9]+:)?(item|liveItem)\b([^>]*)>(.*?)</(?:[a-zA-Z0-9]+:)?\1>", re.S | re.I)
_CDATA_RE = re.compile(r"^\s*<!\[CDATA\[(.*?)\]\]>\s*$", re.S)


def _tag(block, name):
    """Text of the first <name> in `block`, CDATA unwrapped. Any ns prefix.

    Ordinary text content is entity-decoded (`&#8211;` → `–`), CDATA is not —
    CDATA is literal by definition, and decoding it would corrupt any feed that
    wraps real markup in it."""
    m = re.search(rf"<(?:[a-zA-Z0-9]+:)?{name}\b[^>]*>(.*?)</(?:[a-zA-Z0-9]+:)?{name}>",
                  block, re.S | re.I)
    if not m:
        return None
    val = m.group(1)
    cd = _CDATA_RE.match(val)
    val = cd.group(1) if cd else html.unescape(val)
    return val.strip() or None


def _attr(block, tag_name, *attrs):
    """First matching attribute value off a self-closing-ish tag (e.g. enclosure)."""
    m = re.search(rf"<(?:[a-zA-Z0-9]+:)?{tag_name}\b([^>]*)>", block, re.I)
    if not m:
        return None
    found = dict((k.split(":")[-1].lower(), v)
                 for k, v in re.findall(r'([\w:]+)\s*=\s*"([^"]*)"', m.group(1)))
    for a in attrs:
        if found.get(a):
            return found[a]
    return None


def _parse_int(raw):
    raw = (raw or "").strip()
    return int(raw) if raw.isdigit() else None


def _parse_duration(raw):
    """<itunes:duration> is either seconds or [HH:]MM:SS."""
    if not raw:
        return None
    raw = raw.strip()
    if raw.isdigit():
        return int(raw)
    parts = raw.split(":")
    try:
        parts = [int(p) for p in parts]
    except ValueError:
        return None
    secs = 0
    for p in parts:
        secs = secs * 60 + p
    return secs or None


def _parse_pubdate(raw):
    if not raw:
        return None
    try:
        from email.utils import parsedate_to_datetime
        return int(parsedate_to_datetime(raw).timestamp())
    except Exception:
        return None


def _parse_iso8601(raw):
    """A <podcast:liveItem>'s `start` attribute — its stand-in for pubDate."""
    if not raw:
        return None
    try:
        import datetime
        return int(datetime.datetime.fromisoformat(
            raw.strip().replace("Z", "+00:00")).timestamp())
    except Exception:
        return None


def parse_feed_episodes(xml):
    """{guid: episode-dict} for every <item>/<liveItem> in `xml` that has a guid.

    Fields mirror resolve_episode's shape so both paths feed db.upsert_episode
    identically — except podcast_guid/feed_id, which the caller supplies from the
    show we already resolved (a feed's items don't restate them)."""
    out = {}
    for kind, attrs, block in _ITEM_BLOCK_RE.findall(xml):
        guid = _tag(block, "guid")
        if not guid:
            continue
        live = kind.lower() == "liveitem"
        live_attrs = (dict((k.split(":")[-1].lower(), v)
                           for k, v in re.findall(r'([\w:]+)\s*=\s*"([^"]*)"', attrs))
                      if live else {})
        # A live item carries no <pubDate>; its `start` attribute is the airing.
        published = _parse_pubdate(_tag(block, "pubDate"))
        if published is None and live:
            published = _parse_iso8601(live_attrs.get("start"))
        # A live item's enclosure is the stream; some feeds spell the attribute
        # `uri` (podcast:alternateEnclosure's spelling) rather than `url`.
        # Duration ladder: the publisher's <itunes:duration> wins; failing that,
        # an ENDED liveItem's scheduled window (end - start) stands in. Gated on
        # status="ended" — crediting listening hours for a stream that has not
        # happened yet is worse than counting nothing — and it is the SCHEDULED
        # window, the publisher's own claim, same standard as the rest of the
        # pipeline. A pending/live item gets no duration at all.
        duration = _parse_duration(_tag(block, "duration"))
        duration_src = "rss" if duration else None
        if not duration and live and (live_attrs.get("status") or "").lower() == "ended":
            l_start = _parse_iso8601(live_attrs.get("start"))
            l_end = _parse_iso8601(live_attrs.get("end"))
            if l_start and l_end and l_end > l_start:
                duration, duration_src = l_end - l_start, "live"
        out[guid] = {
            "item_guid":      guid,
            "title":          _tag(block, "title"),
            "image":          _attr(block, "image", "href") or _tag(block, "image"),
            "published":      published,
            "duration":       duration,
            "duration_src":   duration_src,
            "episode_number": _parse_int(_tag(block, "episode")),
            "enclosure_url":  _attr(block, "enclosure", "url", "uri"),
            "enclosure_type": _attr(block, "enclosure", "type"),
            "description":    clean_html(_tag(block, "encoded") or _tag(block, "description")),
            "is_live":        live,
        }
    return out


def fetch_feed(url, session=None):
    """Feed body as text, or None on any failure. Never raises — a dead feed is
    an ordinary outcome here (51 of the 432 unenriched episodes sit behind one)."""
    get = (session or safe_fetch).get
    try:
        resp = get(url, headers=FEED_UA, timeout=FEED_TIMEOUT, stream=True)
        try:
            if resp.status_code != 200:
                return None
            parts, n = [], 0
            for chunk in resp.iter_content(chunk_size=65536):
                if not chunk:
                    continue
                parts.append(chunk.decode("utf-8", "replace")
                             if isinstance(chunk, bytes) else chunk)
                n += len(parts[-1])
                if n >= FEED_CAP_BYTES:
                    break
            return "".join(parts)
        finally:
            resp.close()
    except Exception:
        return None


def resolve_episodes_from_feeds(pending, log=print):
    """pending: {feed_url: [{item_guid, podcast_guid, feed_id, show_image}, ...]}
    Returns {item_guid: episode-dict} for whatever the feeds actually contain.

    One fetch per feed however many episodes we're chasing in it — the whole
    point of batching the fallback after the PI loop rather than per-episode."""
    resolved = {}
    session = safe_fetch.Session()
    for i, (feed_url, wanted) in enumerate(pending.items(), 1):
        xml = fetch_feed(feed_url, session)
        if xml is None:
            log(f"    rss: [{i}/{len(pending)}] unreachable, {len(wanted)} episode(s) left: {feed_url}")
            continue
        episodes = parse_feed_episodes(xml)
        hits = 0
        for want in wanted:
            info = episodes.get(want["item_guid"])
            if not info:
                continue
            info = dict(info)
            live = info.pop("is_live")
            info["podcast_guid"] = want["podcast_guid"]
            info["feed_id"] = want["feed_id"]
            # Plenty of items carry no art of their own; PI's episode object
            # falls back to feedImage, so do the same rather than ship a
            # picture-less card.
            info["image"] = info["image"] or want.get("show_image")
            resolved[want["item_guid"]] = info
            hits += 1
            if live:
                log(f"    rss: recovered LIVE item {want['item_guid']} — {info['title']!r}")
        if hits:
            log(f"    rss: [{i}/{len(pending)}] {hits}/{len(wanted)} recovered from {feed_url}")
    return resolved


# ── kind-0 profiles ───────────────────────────────────────────────────────────
# The fields we read out of a kind-0. `event_at` rides alongside them but is not
# one of them — see resolve_profiles.
PROFILE_CONTENT_FIELDS = ("name", "display_name", "picture", "nip05",
                          "about", "lud16", "lud06", "website", "banner")


def _profile_from_content(content):
    """kind-0 content JSON → the columns we store.

    `lud16` and `lud06` are kept SEPARATE rather than coalesced into one
    "lightning address". They are different types — lud16 is an addressable
    user@host, lud06 a bech32 LNURL blob — and they render differently: one is
    copyable text a reader can paste into a wallet, the other is a QR/scan
    payload. Collapsing them would force every consumer to re-derive which it
    got by sniffing the string shape, which is exactly the branch we'd be
    hiding rather than removing."""
    def text(key):
        # A kind 0 is whatever its author wrote: a field may be a list or a
        # number, which sqlite3 cannot bind. Only a string is a value; its
        # size and NULs are db.upsert_profile's to settle.
        v = content.get(key)
        return v if isinstance(v, str) else None

    if not isinstance(content, dict):
        content = {}
    return {
        "name":         text("name"),
        "display_name": text("display_name") or text("displayName"),
        "picture":      text("picture"),
        "nip05":        text("nip05"),
        "about":        text("about"),
        "lud16":        text("lud16"),
        "lud06":        text("lud06"),
        "website":      text("website"),
        "banner":       text("banner"),
    }


def resolve_profiles(pubkey_hexes, relays, batch_size=100, log=print):
    """Fetch newest kind-0 per pubkey across `relays`. Returns {pubkey: profile}.
    Profile fields are taken from the kind-0 content JSON — see
    `_profile_from_content` for the set.

    ⚠️ A profile that parses to NOTHING is dropped rather than returned. This
    only became load-bearing when profiles started being RE-fetched (see
    db.pubkeys_needing_profile): on a first fetch an all-null profile costs
    nothing, but on a refresh it would overwrite a good stored row with nulls
    because a relay served a kind-0 with an unparseable content field. A
    profile we failed to read is not a profile that went blank.

    Each returned profile carries `event_at`, the kind-0's own `created_at`, so
    the write side can refuse to move BACKWARDS — see db.upsert_profile. That
    matters because this reads across five relays and takes the newest of
    whatever answered: when one is down, "newest reachable" can be older than
    what we already stored. Measured on the first backfill sweep, with
    relay.damus.io 503ing throughout, four fields came back net-negative across
    the corpus (display_name 1778→1772, nip05 1304→1300). Once per 30 days
    forever, that ratchets."""
    newest = {}   # pubkey -> (created_at, parsed_profile)
    batches = [pubkey_hexes[i:i + batch_size]
               for i in range(0, len(pubkey_hexes), batch_size)]
    for bi, batch in enumerate(batches, 1):
        filt = {"kinds": [0], "authors": batch}
        for relay in relays:
            for ev in query_relay(relay, filt, max_wall_seconds=30):
                # query_relay hands back only verified kind 0s by these authors
                # (collector_common.accept_event), so pubkey and created_at are
                # a hex key and an int here.
                pk = ev["pubkey"]
                ca = ev["created_at"]
                if pk not in newest or ca > newest[pk][0]:
                    try:
                        content = json.loads(ev.get("content") or "{}")
                    except Exception:
                        content = {}
                    if not isinstance(content, dict):
                        # A kind 0 whose content is a list, a string or a
                        # number used to raise in _profile_from_content and,
                        # under `set -e`, halt the whole run. It is no profile.
                        continue
                    newest[pk] = (ca, {**_profile_from_content(content),
                                       "event_at": ca})
        log(f"    profiles: batch {bi}/{len(batches)} — {len(newest)} resolved so far")
    # Empty-parse guard, see the docstring: an all-null profile is a failed read,
    # and the caller negative-caches it rather than storing the blank. Checked
    # against the content fields only — `event_at` is always set and would make
    # every empty parse look like a result.
    return {pk: prof for pk, (_, prof) in newest.items()
            if any(prof[f] for f in PROFILE_CONTENT_FIELDS)}

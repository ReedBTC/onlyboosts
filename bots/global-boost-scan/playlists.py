#!/usr/bin/env python3
"""Playlist pass: the musicL feeds OnlyBoosts lists, and their songs.

Design record (2026-12-18). Reed: "Everything that they [Boost Me Bitch]
surface, I want to surface." The list of lists is `playlists.json` at the repo
root, maintained by the site's agent; this module reads it and fetches every
playlist feed it names, so the site can show a playlist and its songs without
a fan-out to Podcast Index per view.

Sources, by `kind` in playlists.json:

  opml       an OPML file of playlist feeds (Boost Me Buddy's
             feeds/playlists.opml, every playlist made there, newest first).
             The maker is the channel's own txt npub, which BMB's feeds carry.
             Since 2026-12-20 the `bmb` source: boostmebuddy.com/llms.txt says
             its /api routes are not a public API, so the store listing below
             is no longer read.
  bmb-store  Boost Me Bitch's store listing (JSON, /api/community-playlists).
             Each row names a feedUrl and an ownerPubkey. Kept working, unused.
  feeds      fixed feed URLs (v4vmusic.com, podtunes.app), each optionally with
             the maker's `page`.
  publisher  a publisher feed (medium publisher) whose channel-level remoteItems
             are playlists, expanded on every run so a new list appears by
             itself (ChadF's).

Discovery (2026-12-20, Reed: "keep an eye on this and add new playlists"):
playlists.json's `directory` is Chad's feeds/directory.opml, every playlist
Boost Me Buddy lists, one group per source. A feed there that no source names
is fetched under the source its group maps to (`directory.groups`); an
unmapped group is logged and skipped. The directory never marks a playlist
gone itself, and a run that could not read it marks nothing gone (a playlist
only the directory names would look dropped).

The 2-minute check (`playlists --new-only`, on the incremental tick): reads
the `opml` sources' lists only, and fetches, stores and pushes to D1 just the
playlists we do not hold, so a playlist made on Boost Me Buddy shows within a
tick or two. Its songs' display fields are resolved up to QUICK_SONG_FEEDS
song feeds; the daily pass does the rest and every edit to an existing list.

What a playlist feed looks like, measured on all 41 on 2026-12-18: medium
musicL, no <item> at all, every song a channel-level
<podcast:remoteItem feedGuid itemGuid [feedUrl]>. 13,857 entries, 4,974
distinct songs on 2,863 song feeds; Chad's per-show lists run to 2,097.

Rules:

  * Tags are matched by LOCAL NAME. v4vmusic binds the podcast namespace to a
    non-standard URI, so a namespace-exact parse finds nothing there.
  * Only medium musicL (case-blind) is a playlist. Anything else is skipped
    and logged.
  * owner_pubkey is BMB's ownerPubkey for a store row; otherwise the CHANNEL's
    <podcast:txt purpose="npub"|"nostr">, never an item's or a podcast:person's
    (the trust rule in Chad's draft, PC20-Nostr #60). Never inferred.
  * A fetch failure keeps the last good copy. A 404/410, or a playlist that
    left its source (a BMB store row or a remoteItem of Chad's publisher feed
    gone), sets gone=1 and keeps the rows.
  * An entry with medium="publisher" (an artist link) or with no itemGuid (a
    whole-feed entry) is not a song and is left out.
  * Songs in an excluded show (excludes.json) are left out at projection time;
    positions keep their feed index, so they can skip.
  * Sections (2026-12-19, OB-web for Reed's "treat each playlist as an album"):
    a channel <podcast:txt> whose purpose is episode or playcount heads the
    songs after it in document order (Chad's "166th Edition", "26 plays"),
    stored per song as section/section_purpose, NULL before the first one.
    Taken at parse time, so an exclusion never shifts a label. Measured that
    day: 10,494 songs under an episode header, 1,900 under a playcount, all 17
    of Chad's lists; nobody else's carry them.
  * source_feed is the channel txt purpose="source-feed" URL (http(s) only, 13
    lists); language is the channel <language> primary subtag, NULL when none
    is declared, never English (enrich._normalize_language).
  * Figures per boost-time window (1w/1m/1y/all) are db.playlist_window_rows,
    pushed with the show and episode windows on every tick (d1_sync
    --remote-windows), not by this daily pass. They count the songs' boosts
    and the playlist's own (signed on its guid), like an album's.
  * changed_at (2026-12-20, for OnlyBoosts Radio's copy on the phone): when the
    playlist's content last changed, stamped by db.stamp_playlist_changes at the
    end of this pass and again before the D1 push. `updated` cannot do this job:
    it is the curator's lastBuildDate and moves only when their software bumps it.
  * in_pi: whether Podcast Index holds the playlist by guid (pi_holds), asked on
    this daily pass; the site shows the favorite heart only on a held one.

Songs: the display fields a playlist page needs (title, art, album, artist,
enclosure, duration) come from `episodes` when we hold the song (resolved=1),
else from a cache, `playlist_songs`, filled by fetching each SONG FEED once
however many songs it holds (enrich.fetch_feed + parse_feed_episodes), with
Podcast Index only to find the feed URL of the ~8% of entries that carry none
(resolved=0). A song nothing answered for stays resolved=NULL and is asked
again after SONG_RETRY. The same read keeps the song feed's <podcast:medium>
(playlist_songs.medium, since 2026-12-20, for OnlyBoosts Radio's music-only
rule); a song cached before that is read once more for it. The playlist feeds hold a feedGuid that equals our
shows.podcast_guid on every host, Wavlake included (checked 2026-12-18 by
feedUrl; the publisher-feed Wavlake trap in publishers.py does not apply).

Politeness is podroll's: one connection per host at a time, HOST_DELAY between
two requests to one host, HOST_WORKERS hosts at once. Read-only against the
network; the caller (onlyboosts_globalscan.py `playlists`) owns every write.
"""

import html
import json
import re
import time
import xml.etree.ElementTree as ET
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.parse import urlparse

import safe_fetch

from enrich import (_normalize_language, _tag, clean_html, fetch_feed, parse_feed_episodes,
                    pi_get, _parse_iso8601)
from podroll import (HOST_DELAY, HOST_WORKERS, RETRY_429, _ATTR_RE, _ITEM_RE,
                     _norm, channel_head, fetch_feed_head)
from publishers import _images

LIST_PATH = Path(__file__).resolve().parent.parent.parent / "playlists.json"
STORE_MAX_BYTES = 2 * 1024 * 1024
STORE_TIMEOUT = 25
SONG_RETRY = 86400          # an unanswered song is asked again after a day
QUICK_SONG_FEEDS = 20       # song feeds the 2-minute check reads for a new playlist; the daily pass does the rest
QUICK_RETRY = 3600          # a new feed that would not fetch or parse is tried again after an hour
# boostmebuddy.com/llms.txt asks an agent to name its app, version and a link.
OPML_UA = {"User-Agent": "OnlyBoosts/1.0 (+https://onlyboosts.social; playlists)"}
PI_NS = "{https://podcastindex.org/namespace/1.0}"
PLAYLIST_MEDIUM = "musicl"

_TXT_RE = re.compile(r"<(?:[a-zA-Z0-9]+:)?txt\b([^>]*)>(.*?)</(?:[a-zA-Z0-9]+:)?txt>",
                     re.S | re.I)
# The channel's own <link>, unprefixed. `_tag` takes any prefix, and a
# self-closing <atom:link …/> before it would make it read across to </link>.
_LINK_RE = re.compile(r"<link\s*>\s*(.*?)\s*</link>", re.S | re.I)
_VALUE_RE = re.compile(r"<(?:[a-zA-Z0-9]+:)?value\b([^>]*)>(.*?)</(?:[a-zA-Z0-9]+:)?value>",
                       re.S | re.I)
_RECIPIENT_RE = re.compile(r"<(?:[a-zA-Z0-9]+:)?valueRecipient\b([^>]*?)/?>", re.I)
HEX64 = re.compile(r"^[0-9a-f]{64}$")
_B32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"


def _attrs(s):
    return {k.split(":")[-1].lower(): html.unescape(v) for k, v in _ATTR_RE.findall(s)}


def npub_hex(value):
    """64-hex pubkey from an npub (or a bare hex key), else None. Checksum-checked."""
    v = (value or "").strip().lower()
    if v.startswith("nostr:"):
        v = v[6:]
    if HEX64.match(v):
        return v
    if not v.startswith("npub1") or len(v) > 90:
        return None
    data = v[5:]
    if any(c not in _B32 for c in data):
        return None
    vals = [_B32.index(c) for c in data]

    def polymod(values):
        gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]
        chk = 1
        for x in values:
            b = chk >> 25
            chk = (chk & 0x1ffffff) << 5 ^ x
            for i in range(5):
                chk ^= gen[i] if ((b >> i) & 1) else 0
        return chk
    hrp = [ord(c) >> 5 for c in "npub"] + [0] + [ord(c) & 31 for c in "npub"]
    if polymod(hrp + vals) != 1:
        return None
    acc = bits = 0
    out = bytearray()
    for x in vals[:-6]:
        acc = (acc << 5) | x
        bits += 5
        while bits >= 8:
            bits -= 8
            out.append((acc >> bits) & 255)
    return out.hex() if len(out) == 32 else None


def _epoch(raw):
    raw = (raw or "").strip()
    if not raw:
        return None
    try:
        return int(parsedate_to_datetime(raw).timestamp())
    except (TypeError, ValueError, IndexError, OverflowError):
        return _parse_iso8601(raw)


def _value_json(head):
    """The channel podcast:value as parsed, for display only. Never rewritten."""
    m = _VALUE_RE.search(head)
    if not m:
        return None
    a = _attrs(m.group(1))
    recips = []
    for r in _RECIPIENT_RE.findall(m.group(2)):
        ra = _attrs(r)
        rec = {k: ra[k] for k in ("name", "type", "address", "customkey", "customvalue")
               if ra.get(k)}
        try:
            rec["split"] = int(float(ra.get("split", "0")))
        except ValueError:
            rec["split"] = 0
        if (ra.get("fee") or "").lower() == "true":
            rec["fee"] = True
        recips.append(rec)
    out = {k: a[k] for k in ("type", "method", "suggested") if a.get(k)}
    out["recipients"] = recips
    return json.dumps(out, separators=(",", ":"), sort_keys=True)


def channel_owner(head):
    """Hex pubkey from the CHANNEL's <podcast:txt purpose="npub"|"nostr">.

    `head` is the channel header (before the first item); a playlist feed has no
    items, and remoteItems are self-closing, so no txt in it belongs to a song.
    A podcast:person is never read."""
    for attrs, text in _TXT_RE.findall(head):
        purpose = (_attrs(attrs).get("purpose") or "").strip().lower()
        if purpose in ("npub", "nostr"):
            pk = npub_hex(html.unescape(re.sub(r"<!\[CDATA\[|\]\]>", "", text)))
            if pk:
                return pk
    return None


SECTION_PURPOSES = ("episode", "playcount")   # a channel txt with these heads the songs after it
SECTION_MAX = 200


def _txt_text(text):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<!\[CDATA\[|\]\]>", "", text))).strip()


def source_feed(head):
    """The channel's <podcast:txt purpose="source-feed"> URL (http(s) only), else None."""
    for attrs, text in _TXT_RE.findall(head):
        if (_attrs(attrs).get("purpose") or "").strip().lower() == "source-feed":
            url = _txt_text(text)
            if re.match(r"https?://", url, re.I):
                return url
    return None


def parse_playlist_feed(xml):
    """(meta, items) for a musicL feed; (None, reason) for anything else."""
    head = channel_head(xml)
    medium = (_tag(head, "medium") or "").strip().lower()
    if medium != PLAYLIST_MEDIUM:
        return None, f"medium {medium or 'none'}"
    guid = _norm(_tag(head, "guid"))
    if not guid:
        return None, "no podcast:guid"
    image, artwork = _images(head)
    link = _LINK_RE.search(head)
    meta = {
        "playlist_guid": guid,
        "title": _tag(head, "title"),
        "description": clean_html(_tag(head, "description")),
        "author": _tag(head, "author"),       # itunes:author, or a bare <author>
        "image": image or artwork,
        "link": html.unescape(link.group(1).strip()) if link and link.group(1).strip() else None,
        "owner_pubkey": channel_owner(head),
        "value_json": _value_json(head),
        "updated": _epoch(_tag(head, "lastBuildDate")) or _epoch(_tag(head, "pubDate")),
        "source_feed": source_feed(head),
        "language": _normalize_language(_tag(head, "language")),
    }
    # Section headers (ChadF's lists): a channel txt whose purpose is episode or
    # playcount labels every song after it, in document order, until the next.
    # The label is taken here, before exclusions, so a left-out song never
    # shifts it; positions still count every remoteItem.
    marks = sorted([(m.start(), "txt", m) for m in _TXT_RE.finditer(head)]
                   + [(m.start(), "item", m) for m in _ITEM_RE.finditer(head)], key=lambda t: t[0])
    items, skipped, position, section = [], 0, -1, (None, None)
    for _at, kind, m in marks:
        if kind == "txt":
            purpose = (_attrs(m.group(1)).get("purpose") or "").strip().lower()
            if purpose in SECTION_PURPOSES:
                text = _txt_text(m.group(2))[:SECTION_MAX]
                section = (text, purpose) if text else (None, None)
            continue
        position += 1
        raw = m.group(2)
        a = _attrs(raw)
        med = (_norm(a.get("medium")) or "").lower() or None
        fg, ig = _norm(a.get("feedguid")), _norm(a.get("itemguid"))
        if med == "publisher" or not (fg and ig):
            skipped += 1
            continue
        items.append({"position": position, "feed_guid": fg, "item_guid": ig,
                      "feed_url": _norm(a.get("feedurl")), "medium": med,
                      "section": section[0], "section_purpose": section[1]})
    meta["skipped"] = skipped
    return meta, items


# ── sources ──────────────────────────────────────────────────────────────────

def load_list(path=LIST_PATH):
    with open(path) as f:
        return json.load(f)


def _get_json(url, session):
    resp = session.get(url, timeout=STORE_TIMEOUT, max_bytes=STORE_MAX_BYTES)
    try:
        if resp.status_code != 200:
            return resp.status_code, None
        return 200, resp.json()
    finally:
        resp.close()


def _get_text(url, session):
    resp = session.get(url, headers=OPML_UA, timeout=STORE_TIMEOUT, max_bytes=STORE_MAX_BYTES)
    try:
        return resp.status_code, (resp.text if resp.status_code == 200 else None)
    finally:
        resp.close()


def parse_opml(text):
    """[(group, [{title, feed_url, guid}, ...]), ...] in document order. A group
    is an <outline> with no xmlUrl (its `text`); a feed outside any group is
    under None. guid is podcast:guid lower-cased, None when absent."""
    body = ET.fromstring(text.encode() if isinstance(text, str) else text).find("body")
    if body is None:
        return []
    out = []

    def feeds(node):
        rows = []
        for o in node.iter("outline"):
            url = (o.get("xmlUrl") or "").strip()
            if url:
                rows.append({"title": o.get("title") or o.get("text"), "feed_url": url,
                             "guid": _norm((o.get(PI_NS + "guid") or "").lower()) or None})
        return rows
    loose = []
    for o in body.findall("outline"):
        if (o.get("xmlUrl") or "").strip():
            loose.extend(feeds(o))
        else:
            out.append(((o.get("text") or o.get("title") or "").strip(), feeds(o)))
    if loose:
        out.insert(0, (None, loose))
    return out


def read_opml(url, session):
    """(status, groups) — groups is None unless the file answered and parsed."""
    status, text = _get_text(url, session)
    if status != 200 or not text:
        return status, None
    try:
        return status, parse_opml(text)
    except ET.ParseError:
        return "unparseable", None


def expand_sources(cfg, session, log=print):
    """[{source, feed_url, source_page, owner_pubkey}], plus the sources that
    could not be read (their playlists keep their rows, untouched).

    A source that answered is authoritative: a playlist it no longer names is
    gone. One that failed says nothing either way."""
    targets, failed = [], []
    for src in cfg.get("sources", []):
        key, kind = src.get("key"), src.get("kind")
        try:
            if kind == "bmb-store":
                status, data = _get_json(src["url"], session)
                rows = (data or {}).get("playlists") if status == 200 else None
                if not isinstance(rows, list):
                    log(f"  {key}: store unreadable (http {status})")
                    failed.append(key)
                    continue
                for p in rows:
                    if not isinstance(p, dict) or not p.get("feedUrl"):
                        continue
                    targets.append({"source": key, "feed_url": str(p["feedUrl"]).strip(),
                                    "source_page": None,
                                    "owner_pubkey": npub_hex(p.get("ownerPubkey"))})
            elif kind == "opml":
                status, groups = read_opml(src["url"], session)
                if groups is None:
                    log(f"  {key}: playlist list unreadable (http {status})")
                    failed.append(key)
                    continue
                for _g, rows in groups:
                    for r in rows:
                        targets.append({"source": key, "feed_url": r["feed_url"],
                                        "source_page": None, "owner_pubkey": None})
            elif kind == "feeds":
                for f in src.get("feeds", []):
                    if f.get("url"):
                        targets.append({"source": key, "feed_url": f["url"].strip(),
                                        "source_page": f.get("page"), "owner_pubkey": None})
            elif kind == "publisher":
                status, text, _ = fetch_feed_head(src["url"], session)
                if status != 200 or not text:
                    log(f"  {key}: publisher feed unreadable (http {status})")
                    failed.append(key)
                    continue
                head = channel_head(text)
                if (_tag(head, "medium") or "").strip().lower() != "publisher":
                    log(f"  {key}: not a publisher feed; skipped")
                    failed.append(key)
                    continue
                for _p, raw in _ITEM_RE.findall(head):
                    a = _attrs(raw)
                    url = _norm(a.get("feedurl"))
                    med = (_norm(a.get("medium")) or "").lower()
                    if url and med in ("", PLAYLIST_MEDIUM):
                        targets.append({"source": key, "feed_url": url,
                                        "source_page": None, "owner_pubkey": None})
            else:
                log(f"  {key}: unknown source kind {kind!r}; skipped")
        except Exception as e:
            log(f"  {key}: {type(e).__name__}: {str(e)[:120]}")
            failed.append(key)
    seen, out = set(), []
    for t in targets:                       # first source to name a feed wins
        k = t["feed_url"].lower()
        if k not in seen:
            seen.add(k)
            out.append(t)
    return out, failed


DIRECTORY = "directory"      # the sentinel fetch_playlists puts in `failed` when it is unread


def directory_targets(cfg, session, named, held, log=print):
    """(targets, ok): the playlists in cfg["directory"] (Chad's directory of every
    playlist Boost Me Buddy lists) that no source names, each filed under the
    source its group maps to. `named` is the lower-cased feed URLs the sources
    gave; `held` is {playlist_guid: feed_url} of what we hold, so a feed a source
    names under another URL is not fetched twice. An unknown group is logged and
    skipped: the site could not label it. ok is False when the file is unread."""
    d = cfg.get("directory") or {}
    if not d.get("url"):
        return [], True
    status, groups = read_opml(d["url"], session)
    if groups is None:
        log(f"  directory: unreadable (http {status}); the sources alone this run")
        return [], False
    keys = {s.get("key") for s in cfg.get("sources", [])}
    mapping = d.get("groups") or {}
    out, total = [], 0
    for group, rows in groups:
        total += len(rows)
        key = mapping.get(group)
        if key not in keys:
            log(f"  directory: group {group!r} maps to no source; its {len(rows)} playlist(s) skipped")
            continue
        for r in rows:
            url = r["feed_url"].lower()
            if url in named:
                continue
            if r["guid"] and (held.get(r["guid"]) or "").lower() in named:
                continue
            out.append({"source": key, "feed_url": r["feed_url"], "source_page": None,
                        "owner_pubkey": None})
    log(f"  directory: {total} playlist(s) listed, {len(out)} no source names")
    return out, True


def _fetch_one(t, session):
    """One playlist feed → a result dict. Never raises: a failure is a status."""
    out = dict(t, status=None, meta=None, items=None)
    for attempt in range(RETRY_429 + 1):
        try:
            status, text, _ = fetch_feed_head(t["feed_url"], session)
        except Exception as e:
            out["status"] = f"err-{type(e).__name__}"
            return out
        if status == 429 and attempt < RETRY_429:
            time.sleep(2 ** attempt * 3)
            continue
        if status != 200 or not text:
            out["status"] = f"http-{status}"
            return out
        meta, items = parse_playlist_feed(text)
        if meta is None:
            out["status"] = f"skip-{items}"
            return out
        out.update(status="ok", meta=meta, items=items)
        return out
    out["status"] = "http-429"
    return out


def _by_host(rows, url_key, work, log, label):
    """Run `work(row, session)` over rows: serial per host, HOST_WORKERS hosts."""
    groups = defaultdict(list)
    for r in rows:
        groups[urlparse(r[url_key]).netloc.lower()].append(r)
    results = []

    def run_host(host):
        out = []
        with safe_fetch.Session() as session:
            for i, r in enumerate(groups[host]):
                if i:
                    time.sleep(HOST_DELAY)
                out.append(work(r, session))
        return out
    if rows:
        log(f"  {len(rows)} {label} across {len(groups)} host(s)")
    with ThreadPoolExecutor(max_workers=HOST_WORKERS) as ex:
        for out in ex.map(run_host, list(groups)):
            results.extend(out)
    return results


def fetch_playlists(cfg, log=print, held=None):
    """(results, failed_sources). Each result: source fields + status, meta, items.
    DIRECTORY is in failed_sources when the directory was configured and unread;
    the caller then marks nothing gone, since a playlist only the directory
    names would look dropped."""
    with safe_fetch.Session() as session:
        targets, failed = expand_sources(cfg, session, log)
        extra, ok = directory_targets(cfg, session, {t["feed_url"].lower() for t in targets},
                                      held or {}, log)
    if not ok:
        failed.append(DIRECTORY)
    targets += extra
    results = _by_host(targets, "feed_url", _fetch_one, log, "playlist feed(s)")
    return results, failed


def new_in_quick_sources(cfg, held_urls, held_guids, log=print):
    """(targets, read_ok): a target for each playlist an `opml` source names
    that we do not hold (by feed URL or guid), for the 2-minute check. Reads
    only the `opml` sources (Boost Me Buddy's own list: one small file)."""
    targets, ok = [], True
    with safe_fetch.Session() as session:
        for src in cfg.get("sources", []):
            if src.get("kind") != "opml":
                continue
            status, groups = read_opml(src["url"], session)
            if groups is None:
                log(f"  {src.get('key')}: playlist list unreadable (http {status})")
                ok = False
                continue
            for _g, rows in groups:
                for r in rows:
                    if r["feed_url"].lower() in held_urls or (r["guid"] and r["guid"] in held_guids):
                        continue
                    targets.append({"source": src["key"], "feed_url": r["feed_url"],
                                    "source_page": None, "owner_pubkey": None})
    return targets, ok


def fetch_targets(targets, log=print):
    """The playlist feeds `targets` name, fetched with the pass's politeness."""
    return _by_host(targets, "feed_url", _fetch_one, log, "new playlist feed(s)")


# ── songs ────────────────────────────────────────────────────────────────────

def _feed_channel(xml):
    head = channel_head(xml)
    image, artwork = _images(head)
    return {"album_title": _tag(head, "title"), "author": _tag(head, "author"),
            "image": image or artwork,
            "medium": (_tag(head, "medium") or "").strip().lower() or None}


def resolve_song_feeds(pending, log=print):
    """pending: {feed_url: [(feed_guid, item_guid), ...]} → (found, mediums):
    found {(feed_guid, item_guid): fields} for each song its feed still lists;
    mediums {(feed_guid, item_guid): the feed's <podcast:medium> or None} for
    every wanted song whose feed answered, listed or not.

    One fetch per song feed however many of its songs we want."""
    rows = [{"feed_url": u, "want": w} for u, w in pending.items()]
    found, mediums = {}, {}

    def work(r, session):
        xml = fetch_feed(r["feed_url"], session)
        if not xml:
            return {}, {}
        ch = _feed_channel(xml)
        eps = parse_feed_episodes(xml)
        hits = {}
        for fg, ig in r["want"]:
            e = eps.get(ig)
            if e:
                hits[(fg, ig)] = {"title": e["title"], "image": e["image"] or ch["image"],
                                  "album_title": ch["album_title"], "author": ch["author"],
                                  "enclosure_url": e["enclosure_url"],
                                  "duration": e["duration"]}
        return hits, {k: ch["medium"] for k in r["want"]}
    for hits, meds in _by_host(rows, "feed_url", work, log, "song feed(s)"):
        found.update(hits)
        mediums.update(meds)
    return found, mediums


def pi_holds(playlist_guids, key, secret, log=print):
    """{playlist_guid: held} from Podcast Index podcasts/byguid. Boost Me Bitch
    writes a playlist favorite to kind 10333 only for a playlist PI holds, and
    the site's heart follows it. Measured 2026-12-19: held is HTTP 200 with
    `feed` an object carrying an id; not held is HTTP 200, status "true", `feed`
    an empty list ("No feeds match this guid."). Anything else is an error and
    the guid is left out, so its last answer stands."""
    out = {}
    for g in playlist_guids:
        try:
            d = pi_get("podcasts/byguid", {"guid": g}, key, secret)
            feed = (d or {}).get("feed")
            if isinstance(feed, dict) and feed.get("id"):
                out[g] = True
            elif str((d or {}).get("status")).lower() == "true" and not feed:
                out[g] = False
            else:
                log(f"    pi byguid {g}: unexpected answer, left as it was")
        except Exception as e:
            log(f"    pi byguid {g}: {type(e).__name__}, left as it was")
        time.sleep(0.25)
    return out


def feed_urls_from_pi(feed_guids, key, secret, log=print):
    """{feed_guid: url} from Podcast Index for song feeds no entry names a URL for."""
    out = {}
    for g in feed_guids:
        try:
            d = pi_get("podcasts/byguid", {"guid": g}, key, secret)
            url = ((d or {}).get("feed") or {}).get("url")
            if url:
                out[g] = url
        except Exception as e:
            log(f"    pi byguid {g}: {type(e).__name__}")
        time.sleep(0.25)
    return out

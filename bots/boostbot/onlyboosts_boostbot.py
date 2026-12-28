#!/usr/bin/env python3
"""OB Boostbot on the box: publish the boosts nobody else published, for any
feed that pays onlyboosts@getalby.com.

Reed, 2026-11-22: any podcast that puts onlyboosts@getalby.com in its value
block, for any share, gets its otherwise-unshared boosts on Nostr, the way
people used to cut Podcast Index in. The OnlyBoosts Social Hour is the first
such feed (100% while the hosts talk, 1% during a song). The notes are signed
by OB Boostbot, the key the site's edge signer already uses for boosts made
on onlyboosts.social, and take that note's shape.

    onlyboosts_boostbot.py                  dry run: notes written to ./dry-run/
    onlyboosts_boostbot.py --fixture F.json dry run over saved transactions, no hub call
    onlyboosts_boostbot.py --live           publish (needs DRY_RUN = False as well)

WHAT KEEPS IT CORRECT

  * The wallet gate. Only the onlyboosts@getalby.com wallet (Alby Hub app 55,
    confirmed by Reed 2026-11-22) counts; the hub's list is node-wide.
  * The feed gate. The boostagram names a feed (guid, Podcast Index id or
    URL); the bot resolves it, fetches the feed itself, and requires that
    every signal agrees with it and that its value block pays
    onlyboosts@getalby.com. A payment naming no feed (a site donation, a tip)
    is not a boost. A BOLT11 boost whose descriptor cannot be read is never
    published on a guess.
  * The amount check. The total an app reports is believed only when the sats
    that landed match the feed's share for onlyboosts@getalby.com at the
    moment played (time splits included). Only a verified total is claimed.
  * Only the unshared. A boost another note already covers gets no note.
    Whatever is published passes a last look at the index and the relays.
  * One note per boost. Dedupe on payment hash and on the boost's group id. A
    note counts as published only when a relay accepted it, and one no relay
    accepted is re-sent next run as the SAME event (same created_at, same id).

SONG CREDIT. A boost made during a value time split names the song too, the
way the site's and Boost Me Bitch's notes do (Reed, 2026-12-02, superseding
his 2026-11-22 "keep what we do now"): the show and episode pairs with their
`k` tags first, then the song's `podcast:guid` and `podcast:item:guid` LAST
with no `k`, never more than two items, and a "🎵 <title>" line: the
remoteItem's own title, else the song's from Podcast Index (song_title), else
no line. The collector (split_credit) then credits song and host by the
window's percentage. The boost's position alone decides it, on a claim or an
untagged note alike (Reed, 2026-12-02): this wallet's leg says nothing about
whether the song's leg landed, and an untagged note carries no amount, so no
index counts it either way. The song is the split classify() used; a remote
item the feed does not list (remote_pct None) names no song. One exception, where
our leg DOES show it: when the show's whole share landed during a song (an app
that couldn't read the song's block, or "pay the show instead"), the song got
nothing, so the boost is the show's, verified and with no song named.

The same holds for a boost ANOTHER app's note covers. Fountain's note names the
episode alone, but its payment to this wallet carries the position and the
song's guids (rev.hodl's 420 during Nate Johnivan's "The Poet Barfly", Reed,
2026-12-07). So a skip during a paid song records that note and the song in
state_songs.json, keyed by the note's event id, and the collector credits the
note to song and host as it does a note that names both. `--songs-since`
re-reads past covered payments to fill it in (it publishes nothing).
"""
import argparse
import fcntl
import hashlib
import json
import re
import sys
import time
from pathlib import Path
from urllib.parse import quote, urlsplit

import requests

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "shared"))
sys.path.insert(0, str(HERE))
from nostr_utils import (  # noqa: E402
    load_config, publish_to_nostr, hex_to_npub, npub_to_hex, NOSTR_RELAYS, get_outbox_relays,
)
from collector_common import query_relay  # noqa: E402
import boostagram  # noqa: E402
import coverage  # noqa: E402
import feed as feedmod  # noqa: E402

# ── convention: a new bot does not publish until Reed flips it ───────────────
DRY_RUN = False

CREDENTIALS_FILE = Path.home() / ".config/nostr-bots/credentials.env"
# A copy of the site's BOOSTBOT_NSEC (a Cloudflare secret today). Reed adds it;
# agents read the field name only. The bot refuses any key but OB Boostbot's.
NSEC_FIELD = "NSEC_ONLYBOOSTS_BOT"
BOT_PUBKEY = "3a87a19c801d57111b0905569225d2b20b39d154fc93bef5a8f2860c409b84d9"
# Every boost note of ours goes here first, beside the bot's outbox (Reed,
# 2026-12-14). Its OK alone counts as published: the collector scans it.
HOME_RELAY = "wss://relay.onlyboosts.social"

PUBLISHED_FILE = HERE / "state_published.json"
PENDING_FILE = HERE / "state_pending.json"     # signed-but-unconfirmed notes, by payment hash
DEFERRED_FILE = HERE / "state_deferred.json"   # BOLT11 boosts waiting on a descriptor
LAST_SEEN_FILE = HERE / "last_seen.txt"
# Another app's note that covers a boost made during a song, and the song: the
# collector's split_credit reads this (method 'wallet'). See SONG CREDIT.
SONGS_FILE = HERE / "state_songs.json"
LOCK_FILE = HERE / "boostbot.lock"
DRY_RUN_DIR = HERE / "dry-run"

SHOW_ADDRESS = "onlyboosts@getalby.com"
WALLET_APP_IDS = frozenset({55})

PAGE_LIMIT = 100
MAX_PAGES = 60
RETRY_SEC = 24 * 3600                  # a descriptor or feed that will not load, then dropped
DESCRIPTOR_BACKOFF_SEC = 1800
AMOUNT_TOLERANCE_MSAT = 2000           # per-leg rounding
AMOUNT_TOLERANCE_FRAC = 0.05
# Reed, 2026-11-22: an unverified figure of 5 sats or less reads as a tiny
# boost when it is only our leg of one; such a note has no figure.
MIN_UNVERIFIED_SATS = 6
PI_BASE = "https://api.podcastindex.org/api/1.0"

# The site's note (login-widget/src/lib/externalBoostagram.js,
# buildExternalNoteTemplate): keep the two in step. The streamlined format
# (Reed, 2026-12-28): no banner, no "Just", no 🎙️ line; the note ends with a
# link to the episode's page, which names the show and the episode.
SITE_URL = "https://onlyboosts.social"
MAX_MESSAGE_BYTES = 300
# What some apps send for "no message" (Fountain, 2026-12-03: "undefined").
EMPTY_MESSAGES = {"undefined", "null", "none"}
MAX_SENDER_NAME_CHARS = 40
# Every other boostagram- or feed-derived string in the note: what a stranger
# can type (an app name, a sender name, a message) or host (a feed and its
# titles) is capped and cleaned like the message (clean_text).
MAX_APP_NAME_CHARS = 40
MAX_TITLE_CHARS = 160
MAX_ARTIST_CHARS = 80
MAX_GUID_CHARS = 256

# ⚠️ A PER-RUN PUBLISH CAP (2026-12-10, after the Primal worm: a note token
# ran script on primal.net and reposted itself under its victims' keys). A
# bug or a flood of 1-sat boosts must not post a stream of notes under OB
# Boostbot's key. Past the cap the rest are held exactly as a `hold` decision
# is (not published, not recorded, last_seen stopped before them), the run
# exits 2 once its state is saved, and the unit's OnFailure alert fires.
# nostr_utils.MAX_PUBLISH_PER_PROCESS is the backstop behind it.
MAX_PUBLISH_PER_RUN = 10
EXIT_CAPPED = 2

# An UNUSUAL-VOLUME ALERT (Reed, 2026-12-10): more than this many notes in the
# trailing hour and the run exits 3 after finishing normally, so the unit's
# OnFailure alert opens a GitHub issue. It stops nothing and holds nothing;
# it only says "look". Normal is quiet: 11 notes from 2026-11-23 to
# 2026-12-10. Counted from `published_at`, which records written before the
# alert existed do not carry.
ALERT_PER_HOUR = 5
EXIT_UNUSUAL = 3


def published_last_hour(published, now):
    """Notes this bot published in the hour before `now`."""
    return sum(1 for r in published.values()
               if isinstance(r, dict) and r.get("event_id")
               and isinstance(r.get("published_at"), int) and r["published_at"] > now - 3600)


def log(msg=""):
    print(msg, flush=True)


# ── state ────────────────────────────────────────────────────────────────────
def load_json(path, default):
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return default


def save_json(path, doc):
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(doc, indent=1, sort_keys=True))
    tmp.replace(path)


# ── the hub ──────────────────────────────────────────────────────────────────
def fetch_transactions(config, cutoff):
    """Transactions newer than `cutoff`, paging back until a page reaches it.
    Ported from LB's boost-publisher: a stall delays notes instead of losing
    them, and a pending tx (settledAt null) never stops the crawl early."""
    url, token = config["ALBY_HUB_URL"].rstrip("/"), config["ALBY_TOKEN"]
    out = []
    for page in range(MAX_PAGES):
        r = requests.get(f"{url}/api/transactions?limit={PAGE_LIMIT}&offset={page * PAGE_LIMIT}",
                         headers={"Authorization": f"Bearer {token}"}, timeout=30)
        r.raise_for_status()
        data = r.json()
        txs = data if isinstance(data, list) else data.get("transactions", [])
        if not txs:
            break
        out.extend(txs)
        if not cutoff:
            break
        stamps = [t.get("settledAt") for t in txs if t.get("settledAt")]
        if stamps and min(stamps) <= cutoff:
            break
    else:
        log(f"[warn] hit MAX_PAGES ({MAX_PAGES}) still newer than {cutoff}")
    return out


# ── feeds ────────────────────────────────────────────────────────────────────
def _pi_get(path, params, config):
    key, secret = config.get("LOCAL_BITCOINERS_INDEX_KEY"), config.get("LOCAL_BITCOINERS_INDEX_SECRET")
    if not key or not secret:
        raise RuntimeError("no Podcast Index credentials")
    epoch = str(int(time.time()))
    auth = hashlib.sha1((key + secret + epoch).encode()).hexdigest()
    r = requests.get(f"{PI_BASE}/{path}", params=params, timeout=15, headers={
        "X-Auth-Date": epoch, "X-Auth-Key": key, "Authorization": auth,
        "User-Agent": "onlyboosts-boostbot/1.0"})
    r.raise_for_status()
    return r.json()


def _norm_url(u):
    u = (u or "").strip().lower()
    u = re.sub(r"^https?://", "", u)
    return u.rstrip("/")


class FeedPending(Exception):
    """The feed could not be resolved or fetched this run; ask again later."""


def resolve_feed(b, config, cache):
    """The feed a boostagram names, fetched and parsed, with `pi_id` and `url`.
    Podcast Index by guid, then feed id; None when the index knows neither.
    Cached per run.

    The URL is always the index's, never the boostagram's (Reed, 2026-12-10,
    after the Primal worm review). The boostagram's own `feed_url` used to be
    the fallback, so anyone could host a feed Podcast Index has never seen,
    give onlyboosts@getalby.com its value block, boost 1 sat and have this bot
    post their text under its key, and the bot fetched the URL they chose. It
    was never needed: the one feed that pays the site is in the index (The
    OnlyBoosts Social Hour, feed 8125803), and all 48 payments from 2026-11-23
    to 2026-12-10 resolved there. A brand-new feed now waits for the index, as
    a Fountain descriptor (which carries no URL) always has."""
    pi = None
    try:
        if b["feed_guid"]:
            pi = (_pi_get("podcasts/byguid", {"guid": b["feed_guid"]}, config) or {}).get("feed")
        if not (isinstance(pi, dict) and pi.get("url")) and b["feed_id"]:
            pi = (_pi_get("podcasts/byfeedid", {"id": b["feed_id"]}, config) or {}).get("feed")
    except Exception as e:
        raise FeedPending(f"Podcast Index lookup failed: {e}") from e
    pi = pi if isinstance(pi, dict) and pi.get("url") else None
    if pi is None:
        return None
    url = pi["url"]
    if url not in cache:
        try:
            cache[url] = feedmod.fetch(url)
        except feedmod.FeedUnavailable as e:
            cache[url] = FeedPending(f"feed {url} unavailable: {e}")
    got = cache[url]
    if isinstance(got, FeedPending):
        raise got
    got = dict(got, url=url, pi_id=pi.get("id"))
    if not got["guid"] and pi.get("podcastGuid"):
        got["guid"] = pi["podcastGuid"]
    return got


def feed_verdict(b, feed):
    """("ours" | "other", why). Each signal the boostagram carries either names
    this feed or contradicts it; one contradiction is decisive, at least one
    positive signal is required, and a title is never a signal."""
    checks = []
    if b["feed_guid"]:
        checks.append(("guid", b["feed_guid"] == feed["guid"], b["feed_guid"]))
    if b["feed_id"] and feed.get("pi_id"):
        checks.append(("feed id", str(b["feed_id"]) == str(feed["pi_id"]), b["feed_id"]))
    if b["feed_url"]:
        checks.append(("feed url", _norm_url(b["feed_url"]) == _norm_url(feed["url"]), b["feed_url"]))
    bad = [c for c in checks if not c[1]]
    if bad:
        return "other", "boostagram contradicts the feed (" + ", ".join(f"{n} {v}" for n, _, v in bad) + ")"
    if not checks:
        return "other", "boostagram carries no guid, feed id or url"
    return "ours", "names the feed by " + ", ".join(n for n, _, _ in checks)


def pays_us(feed):
    """Does any value block in the feed name onlyboosts@getalby.com?"""
    blocks = [feed["recipients"]] + [i["recipients"] for i in feed["items"].values() if i["recipients"]]
    return any(r["address"].lower() == SHOW_ADDRESS for rs in blocks for r in rs)


# ── classification ───────────────────────────────────────────────────────────
DEFERRED = {}    # payment hash -> next time to ask for its descriptor (loaded in main)


def _age(settled_at, now):
    ts = boostagram.settled_ts(settled_at)
    return None if ts is None else now - ts


def _pending_or_drop(tx, now, why):
    age = _age(tx.get("settledAt"), now)
    if age is not None and age < RETRY_SEC:
        return "defer", why
    return "unrouted", f"{why}; given up after 24h"


def _amount_check(feed, item, split, total, our_msats):
    """(verified, why): did this wallet's share of `total`, under `split`, land?"""
    share = feedmod.show_share(feed, item, split, SHOW_ADDRESS)
    expected = total * share
    tol = max(AMOUNT_TOLERANCE_MSAT, AMOUNT_TOLERANCE_FRAC * expected)
    if share <= 0:
        return False, f"the feed gives {SHOW_ADDRESS} no share here"
    if abs(our_msats - expected) > tol:
        return False, f"landed {our_msats} msat, expected {expected:.0f} ({share:.2%} of {total})"
    return True, f"{share:.2%} of the total landed, as the feed says"


def classify(tx, config, feeds, now, excludes=None):
    """("boost", info) | ("defer", why) | ("unrouted", why) | (None, None) not a boost."""
    desc = tx.get("description") or ""
    ph = tx.get("paymentHash") or ""
    memo = boostagram.parse_description(desc)
    if memo:
        if memo["action"] != "boost":
            return None, None                         # streams are not published
        raw = None if DEFERRED.get(ph, 0) > now else boostagram.fetch_descriptor(memo["url"])
        if raw is None:
            if DEFERRED.get(ph, 0) <= now:
                DEFERRED[ph] = now + DESCRIPTOR_BACKOFF_SEC
            return _pending_or_drop(tx, now, f"boost URL {memo['url'][:60]} gave no x-rss-payment header")
        b = boostagram.normalize(raw, "lnaddress")
        if not b["message"]:
            b["message"] = memo["message"]
    elif boostagram.keysend_record(tx):
        b = boostagram.normalize(boostagram.keysend_record(tx), "keysend")
    else:
        return None, None
    if b["action"] and b["action"] != "boost":
        return None, None
    if not (b["feed_guid"] or b["feed_id"] or b["feed_url"]):
        return "unrouted", "the boostagram names no feed"

    try:
        feed = resolve_feed(b, config, feeds)
    except FeedPending as e:
        return _pending_or_drop(tx, now, str(e))
    if feed is None:
        # Podcast Index lists a new feed hours after it publishes, and the
        # boostagram's own URL is never fetched in its place (resolve_feed).
        return _pending_or_drop(tx, now, "Podcast Index does not know "
                                f"{b['feed_guid'] or b['feed_id'] or b['feed_url']} yet")
    verdict, why = feed_verdict(b, feed)
    if verdict != "ours":
        return "unrouted", why
    if not pays_us(feed):
        return "unrouted", f"{feed['title']!r} does not pay {SHOW_ADDRESS}"

    item = feed["items"].get(b["item_guid"]) if b["item_guid"] else None
    # BoostMeBuddy sends the episode's own guid as remote_item_guid (LB-back,
    # 2026-12-09): that names no remote item, so the position decides.
    if b["remote_item_guid"] and b["remote_item_guid"] != b["item_guid"]:
        split = feedmod.split_for_remote(item, b["remote_feed_guid"], b["remote_item_guid"])
        if split is None:
            split = {"remote_pct": None}
    else:
        split = feedmod.split_at(item, b["position"]) if item is not None else None

    our_msats = int(tx.get("amount") or 0)
    total = b["value_msat_total"]
    played = split                      # the song at this moment, for the duplicate search
    verified, why = False, "no total reported"
    if total and b["recipient_address"] and b["recipient_address"].lower() != SHOW_ADDRESS:
        why = f"descriptor names recipient {b['recipient_address']}, not {SHOW_ADDRESS}"
    elif total:
        if split is not None and split.get("remote_pct") is None:
            why = "share unknown: the remote item is not in the feed's splits"
        else:
            verified, why = _amount_check(feed, item, split, total, our_msats)
        # ⚠️ THE MONEY DECIDES WHETHER THE SONG WAS PAID. An app that cannot read
        # the song's value block, or a listener who picks "pay the show
        # instead" (Pod Monster), pays the show's whole share during a song.
        # When that is what landed, it is a boost to the show: verified, and
        # no song named, guids or not, because the song got nothing from it.
        if not verified and split is not None:
            ok, show_why = _amount_check(feed, item, None, total, our_msats)
            if ok:
                verified, split = True, None
                why = f"{show_why}: the show's whole share during a song, so a boost to the show"

    npub = b["sender_npub"] if b["sender_npub"] and npub_to_hex(b["sender_npub"]) else None
    pk_hex = npub_to_hex(npub) if npub else None
    if not npub and b["sender_pubkey"] and re.fullmatch(r"[0-9a-f]{64}", b["sender_pubkey"]):
        pk_hex = b["sender_pubkey"]
        npub = hex_to_npub(pk_hex)

    info = {
        "payment_hash": ph,
        "settled_at": tx.get("settledAt") or "",
        "group": b["group"],
        "channel": b["channel"],
        "our_sats": round(our_msats / 1000),
        "total_sats": round(total / 1000) if verified else None,
        "amount_verified": verified,
        "amount_why": why,
        "sender_npub": npub,
        "sender_pubkey_hex": pk_hex,
        "sender_name": b["sender_name"],
        "message": b["message"],
        "app_name": b["app_name"] or ("Fountain" if "fountain.fm" in (b["link"] or "") else None),
        "feed_guid": feed["guid"],
        "feed_title": feed["title"] or b["feed_title"],
        "episode_guid": b["item_guid"],
        "episode_title": (item or {}).get("title") or b["item_title"],
        "split": split,
        "played": played,
        # The duplicate check: a donor's app may file its note under the song.
        "item_guids": {g for g in (b["item_guid"], (played or {}).get("item_guid")) if g},
    }
    why = excluded_why(info, b, excludes) if excludes is not None else None
    if why:
        return "unrouted", why
    return "boost", info


def with_home(relays):
    return [HOME_RELAY] + [r for r in relays if r.rstrip("/") != HOME_RELAY]


# ── the exclusion list ───────────────────────────────────────────────────────
EXCLUDES_FILE = HERE.parents[1] / "excludes.json"


def load_excludes(path=None):
    """The site's exclusion list as match sets. Like the collector, a file that
    will not parse stops the run: publishing what was meant to be hidden is the
    failure this list exists to prevent."""
    doc = json.loads(Path(path or EXCLUDES_FILE).read_text())
    guids, feeds, pubkeys = set(), set(), set()
    for e in doc.get("shows", []) + doc.get("episodes", []):
        if e.get("guid"):
            guids.add(e["guid"])
        if e.get("feed"):
            feeds.add(e["feed"])
    for e in doc.get("boosters", []):
        pk = e.get("pubkey") or (npub_to_hex(e["npub"]) if e.get("npub") else None)
        if pk:
            pubkeys.add(pk)
    return {"guids": guids, "feeds": feeds, "pubkeys": pubkeys}


def excluded_why(info, b, excludes):
    """Why this boost names something on the exclusion list, or None. A guid
    is matched against every guid slot, as the collector matches it."""
    slots = {info["feed_guid"], info["episode_guid"], b.get("feed_guid"),
             b.get("remote_feed_guid"), b.get("remote_item_guid"),
             (info["split"] or {}).get("feed_guid"), (info["split"] or {}).get("item_guid")}
    hit = (slots - {None}) & excludes["guids"]
    if hit:
        return f"excluded: {sorted(hit)[0]} is on the exclusion list"
    if b.get("feed_url") and b["feed_url"] in excludes["feeds"]:
        return f"excluded: feed {b['feed_url']} is on the exclusion list"
    if info["sender_pubkey_hex"] and info["sender_pubkey_hex"] in excludes["pubkeys"]:
        return "excluded: the sender is on the exclusion list"
    return None


# ── the note: OB Boostbot's shape ────────────────────────────────────────────
# Invisible and direction-changing characters: bidi embeddings, overrides and
# isolates and the marks (a title that renders reversed), zero-width spaces
# and joiners, the word joiner and invisible operators, the BOM, the soft
# hyphen and the Mongolian vowel separator (each hides a word inside another:
# "java\u00adscript:"), and the Unicode tag block (text no one sees, "ASCII
# smuggling"). ZWJ is kept between two non-ASCII characters, where it joins
# an emoji sequence (👨\u200d👩\u200d👧) and can hide no ASCII word.
_INVISIBLE = re.compile("[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064"
                        "\u2066-\u2069\ufeff\U000e0000-\U000e007f]")
_CONTROL = re.compile("[\x00-\x08\x0b-\x1f\x7f-\x9f]")
# A URL scheme: letters, then `:`, then something other than a space or a
# colon ("javascript:alert(1)", "data:text/html,…", "file:///"). "Note: hi"
# and "3:45" are not one: a space follows, or it starts with a digit.
_SCHEME = re.compile(r"(?<![A-Za-z0-9+.\-])([A-Za-z][A-Za-z0-9+.\-]*):(?=[^\s:])")
LIVE_SCHEMES = frozenset({"http", "https", "nostr", "lightning"})


def _keep_zwj(m):
    s, i = m.string, m.start()
    if m.group() == "\u200d" and 0 < i < len(s) - 1 and ord(s[i - 1]) > 0x7f and ord(s[i + 1]) > 0x7f:
        return m.group()
    return ""


def _defuse_scheme(m):
    """Any scheme but the four is written `name :rest`. A space before the
    colon ends the scheme for every URL parser and linkifier, and unlike a
    fullwidth colon it survives a client that NFKC-normalises before it
    linkifies; the text stays readable."""
    return m.group(0) if m.group(1).lower() in LIVE_SCHEMES else m.group(1) + " :"


def clean_text(s, max_chars=None, max_bytes=None, multiline=False):
    """A stranger's string, fit for the note: control, bidi and zero-width
    characters out, any scheme but http, https, nostr and lightning defused,
    then capped. One line unless `multiline` (the message keeps its line
    breaks; everything else is folded onto one line)."""
    s = (s or "").replace("\r\n", "\n").replace("\r", "\n").replace("\u2028", "\n").replace("\u2029", "\n")
    s = _INVISIBLE.sub(_keep_zwj, s)
    s = _CONTROL.sub(" ", s)
    if multiline:
        s = "\n".join(" ".join(line.split()) for line in s.split("\n"))
        s = re.sub(r"\n{3,}", "\n\n", s).strip()
    else:
        s = " ".join(s.split())
    s = _SCHEME.sub(_defuse_scheme, s)
    if max_chars is not None:
        s = s[:max_chars].strip()
    if max_bytes is not None:
        s = _clip_bytes(s, max_bytes).strip()
    return s


def clean_guid(g):
    """A guid for an `i` tag. It is a key, so nothing is defused, but nothing
    invisible, no whitespace and no control character rides in it either
    (the episode guid is the boostagram's own, whether or not the feed lists
    it). None when nothing is left."""
    g = _CONTROL.sub("", _INVISIBLE.sub("", g or ""))
    g = "".join(g.split())[:MAX_GUID_CHARS]
    return g or None


def _clip_bytes(s, limit):
    out, n = [], 0
    for ch in s:
        n += len(ch.encode("utf-8"))
        if n > limit:
            break
        out.append(ch)
    return "".join(out)


def _sender_line(info):
    if info["sender_npub"]:
        return f"nostr:{info['sender_npub']}"
    name = clean_text((info["sender_name"] or "").replace("\U0001F4F1", ""), MAX_SENDER_NAME_CHARS)
    return name or None


def song_of(info, decision):
    """The song a note names, or None. See SONG CREDIT in the docstring."""
    split = info.get("split") or {}
    if (split.get("remote_pct") is None
            or not (split.get("feed_guid") and split.get("item_guid"))
            or not (info["feed_guid"] and info["episode_guid"])
            or split["item_guid"] == info["episode_guid"]):
        return None
    return split


def song_title(info, decision, config):
    """Fill in the named song's title (and artist) from Podcast Index when the
    feed's remoteItem carries none; the Social Hour's never do. A failed
    lookup leaves the note without its 🎵 line, never without its tags."""
    song = song_of(info, decision)
    if not song or song.get("title"):
        return
    try:
        ep = (_pi_get("episodes/byguid", {"guid": song["item_guid"], "podcastguid": song["feed_guid"]},
                      config) or {}).get("episode") or {}
    except Exception as e:
        log(f"  [song] no title for {song['item_guid'][:12]}...: {type(e).__name__}")
        return
    if (ep.get("title") or "").strip():
        # On info, never on the split: that dict is the feed cache's own.
        info["song_title"] = ep["title"].strip()
        info["song_artist"] = (ep.get("feedAuthor") or ep.get("author") or "").strip() or None


def song_record(info):
    """What state_songs.json keeps for a covered boost made during a paid song,
    or None. The song is song_of's: none when the show's whole share landed
    (classify set split to None) or the remote item is not in the feed."""
    song = song_of(info, "skip")
    if not song or not info.get("covered_by"):
        return None
    return {"payment_hash": info["payment_hash"], "settled_at": info["settled_at"],
            "host_feed": info["feed_guid"], "host_item": info["episode_guid"],
            "track_feed": song["feed_guid"], "track_item": song["item_guid"],
            "pct": song["remote_pct"]}


def _is_gif(token):
    if not token.startswith("https://"):
        return False
    u = urlsplit(token)
    return u.netloc.lower() == "gifs.nostr.build" or u.path.lower().endswith(".gif")


def message_parts(raw):
    """The message and its GIF, apart: a GIF rides on its own line under the
    message, never inside it. At most one GIF, and the two share the 300
    bytes the message had (the site counts the GIF in the message's bytes)."""
    text = clean_text(raw, multiline=True)
    if text.strip().lower() in EMPTY_MESSAGES:
        return "", None
    gif, lines = None, []
    for line in text.split("\n"):
        kept = []
        for tok in line.split(" "):
            if _is_gif(tok):
                gif = gif or tok
            else:
                kept.append(tok)
        lines.append(" ".join(t for t in kept if t))
    if gif and len(gif.encode("utf-8")) > MAX_MESSAGE_BYTES // 2:
        gif = None
    budget = MAX_MESSAGE_BYTES - (len(gif.encode("utf-8")) + 1 if gif else 0)
    message = clean_text("\n".join(lines), max_bytes=budget, multiline=True)
    return message, gif


def note_link(info):
    """The page the note links: the episode's, or the show's for a boost on
    the show. The guid is a key, sometimes a URL, so it is percent-encoded
    whole (the site's encodeURIComponent)."""
    episode = clean_guid(info["episode_guid"])
    if episode:
        return f"{SITE_URL}/episode/{quote(episode, safe='')}"
    show = clean_guid(info["feed_guid"])
    return f"{SITE_URL}/show/{quote(show, safe='')}" if show else None


def note_text(info, decision=None):
    """The site's bot note (buildExternalNoteTemplate), with the app the donor
    used in the via line where the site writes onlyboosts.social. Blocks are
    parted by a blank line and an empty block is left out."""
    app = clean_text(info["app_name"], MAX_APP_NAME_CHARS) or None
    via = f" 📱 via {app}" if app else ""
    if info["amount_verified"]:
        head = f"⚡Boosted {info['total_sats']:,} sats{via}"
    elif info["our_sats"] >= MIN_UNVERIFIED_SATS:
        head = f"⚡Boosted {info['our_sats']:,} sats{via}"
    else:
        head = f"⚡Boosted{via}"
    blocks = [[head]]
    sender = _sender_line(info)
    if sender:
        blocks.append([f"👤 From {sender}"])
    message, gif = message_parts(info["message"])
    blocks.append([x for x in (message, gif) if x])
    end = []
    song = song_of(info, decision)
    title = song and clean_text(song.get("title") or info.get("song_title"), MAX_TITLE_CHARS)
    if title:
        artist = "" if song.get("title") else clean_text(info.get("song_artist"), MAX_ARTIST_CHARS)
        end.append(f"🎵 {title} - {artist}" if artist else f"🎵 {title}")
    link = note_link(info)
    if link:
        end.append(link)
    blocks.append(end)
    return "\n\n".join("\n".join(b) for b in blocks if b)


def note_tags(info, decision):
    tags = []
    if decision == "claim":
        tags += [["t", "boost"], ["t", "podcast"], ["t", "boostagram"], ["t", "value4value"]]
    tags.append(["client", "onlyboosts.social"])
    link = note_link(info)
    if link:
        tags.append(["r", link])
    tags += [["i", f"podcast:guid:{clean_guid(info['feed_guid'])}"], ["k", "podcast:guid"]]
    episode = clean_guid(info["episode_guid"])
    if episode:
        tags += [["i", f"podcast:item:guid:{episode}"], ["k", "podcast:item:guid"]]
    # ⚠️ THE SONG'S PAIR GOES LAST, WITH NO `k`, AND THERE ARE NEVER MORE THAN
    # TWO ITEMS: split_credit places a note naming exactly two items, filing
    # it under the last pair (the song) with the host's share as a credit row.
    song = song_of(info, decision)
    if song:
        tags += [["i", f"podcast:guid:{clean_guid(song['feed_guid'])}"],
                 ["i", f"podcast:item:guid:{clean_guid(song['item_guid'])}"]]
    if decision == "claim":
        tags.append(["amount", str(int(info["total_sats"]) * 1000)])
    # No `p` and no `P`: the site's oracle refuses a mention tag on the bot
    # route, and the bot names the donor in prose only, as the site does.
    return tags


def after_last_look(decision, why, ok, vwhy, info, now):
    """The decision once the last look has answered. A note found is a skip;
    a look that could not be made (ok None) is never filed as covered: it is
    asked again next run, and past LAST_LOOK_RETRY_SEC the boost goes out
    untagged, readable and counted by nobody, as decide() does when the index
    is down."""
    if ok:
        return decision, why
    if ok is False:
        return "skip", vwhy
    age = now - (boostagram.settled_ts(info.get("settled_at")) or now)
    if age < coverage.LAST_LOOK_RETRY_SEC:
        return "hold", f"{vwhy} — asking again next run"
    return "untagged", (f"{vwhy} — still unknown after {int(age // 60)} min: "
                        "published for readers, never claimed")


def write_preview(text, tags, suffix):
    DRY_RUN_DIR.mkdir(exist_ok=True)
    ev = {"kind": 1, "pubkey": BOT_PUBKEY, "created_at": int(time.time()), "tags": tags, "content": text}
    path = DRY_RUN_DIR / f"boost-{int(time.time() * 1000)}-{suffix}.json"
    path.write_text(json.dumps(ev, indent=2, ensure_ascii=False))
    return path


# ── the run ──────────────────────────────────────────────────────────────────
def main():
    ap = argparse.ArgumentParser(description="OB Boostbot: publish unshared boosts to feeds that pay onlyboosts.")
    ap.add_argument("--live", action="store_true", help="publish (DRY_RUN must also be False)")
    ap.add_argument("--fixture", help="read transactions from this JSON file instead of the hub")
    ap.add_argument("--since", help="dry runs only: ISO settledAt to start from, ignoring last_seen")
    ap.add_argument("--songs-since", metavar="ISO",
                    help="re-read covered payments settled since ISO and record the songs "
                         "they were made during (state_songs.json); publishes nothing")
    args = ap.parse_args()
    dry = DRY_RUN or not args.live

    lock = open(LOCK_FILE, "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        log("[skip] another run holds the lock")
        return 0

    config = load_config(CREDENTIALS_FILE)
    nsec = config.get(NSEC_FIELD)
    if nsec:
        from pynostr.key import PrivateKey
        if PrivateKey.from_nsec(nsec).public_key.hex() != BOT_PUBKEY:
            log(f"[error] {NSEC_FIELD} is not OB Boostbot's key — refusing to run")
            return 1
    elif not dry:
        log(f"[error] no {NSEC_FIELD} in credentials.env — cannot publish")
        return 1

    published = load_json(PUBLISHED_FILE, {})
    songs = load_json(SONGS_FILE, {})
    groups = {v.get("group"): k for k, v in published.items() if v.get("group")}
    own_ids = {v["event_id"] for v in published.values() if v.get("event_id")}
    pending = load_json(PENDING_FILE, {})
    DEFERRED.update(load_json(DEFERRED_FILE, {}))
    last_seen = args.since if (args.since and dry) else (
        LAST_SEEN_FILE.read_text().strip() if LAST_SEEN_FILE.exists() else None)
    if args.songs_since:
        # A re-read of payments already settled as covered: dry for everything
        # but state_songs.json, so nothing is published and last_seen stays.
        last_seen, dry = args.songs_since, True

    if args.fixture:
        txs = json.loads(Path(args.fixture).read_text())
    else:
        try:
            txs = fetch_transactions(config, last_seen)
        except Exception as e:
            hint = (" (the hub comes back locked after an LND restart; it answers 401 until unlocked)"
                    if getattr(getattr(e, "response", None), "status_code", None) == 401 else "")
            log(f"[error] could not reach the hub: {e}{hint}")
            return 1

    now = int(time.time())
    cands = sorted((tx for tx in txs
                    if tx.get("type") == "incoming" and tx.get("state") == "settled"
                    and tx.get("appId") in WALLET_APP_IDS
                    and not (last_seen and (tx.get("settledAt") or "") <= last_seen)
                    and ("covered" in published.get(tx.get("paymentHash"), {}) if args.songs_since
                         else tx.get("paymentHash") not in published)),
                   key=lambda t: t.get("settledAt") or "")
    log(f"{'DRY-RUN — ' if dry else ''}{len(cands)} new payment(s) to {SHOW_ADDRESS} (app {sorted(WALLET_APP_IDS)})")
    if not cands:
        return 0

    try:
        excludes = load_excludes()
    except (OSError, ValueError) as e:
        log(f"[error] cannot read the exclusion list {EXCLUDES_FILE}: {e} — refusing to run")
        return 1
    feeds = {}
    classified = []
    for tx in cands:
        kind, info = classify(tx, config, feeds, now, excludes)
        if kind in ("defer", "unrouted"):
            log(f"[{kind}] {(tx.get('paymentHash') or '')[:12]}... {info}")
        classified.append((tx, kind, info))

    # Notes by a booster some payment of this run names are that booster's
    # (coverage._reserved_for_another); held boosts are re-read every run.
    reserved = [{"npub": info["sender_npub"], "pk": info["sender_pubkey_hex"],
                 "settled": boostagram.settled_ts(info["settled_at"])}
                for _, kind, info in classified
                if kind == "boost" and (info["sender_npub"] or info["sender_pubkey_hex"])
                and boostagram.settled_ts(info["settled_at"]) is not None]

    # One index query per guid per run. Each boost's scope is its show plus
    # the song playing at that boost, never a whole episode's songs.
    oldest = boostagram.settled_ts(cands[0].get("settledAt")) or now
    by_guid = {}

    def indexed_for(guids):
        out, seen = [], set()
        for g in guids:
            if g not in by_guid:
                try:
                    by_guid[g] = coverage.fetch_indexed(oldest - coverage.QUERY_PAD_SEC, [g])
                except coverage.CoverageUnavailable as e:
                    by_guid[g] = None
                    log(f"[coverage] {g}: {e} — boosts that need it are held")
            if by_guid[g] is None:
                return None
            for r in by_guid[g]:
                if r.get("id") not in seen:
                    seen.add(r.get("id"))
                    out.append(r)
        return out

    consumed, newest, blocked = set(), last_seen, False
    sent, capped = 0, 0
    held_from = None          # settledAt of the first boost this run did not finish
    for tx, kind, info in classified:
        settled = tx.get("settledAt") or ""
        if kind == "defer":
            held_from = held_from or settled
            blocked = True
            continue
        if kind != "boost":
            if not blocked:
                newest = settled
            continue
        ph = info["payment_hash"]
        if info["group"] and groups.get(info["group"], ph) != ph:
            log(f"[dedupe] {ph[:12]}... is another leg of boost {info['group']} — no second note")
            if not dry:
                published[ph] = {"sibling_of": groups[info["group"]], "group": info["group"], "settled_at": settled}
                save_json(PUBLISHED_FILE, published)
            if not blocked:
                newest = settled
            continue

        split = info.get("played") or info["split"] or {}     # the song playing, even when unpaid
        scope = {"guids": [info["feed_guid"]] + ([split["feed_guid"]] if split.get("feed_guid") else []),
                 "show_pubkey": None,           # our own key is evidence: see coverage.py
                 "own_ids": own_ids,            # but not our notes for other payments
                 "reserved": reserved}
        decision, why = coverage.decide(info, indexed_for(scope["guids"]), now, scope, consumed)
        if decision in ("claim", "untagged") and ph not in pending:
            ok, vwhy = coverage.verify_before_claim(info, scope, with_home(NOSTR_RELAYS), query_relay)
            decision, why = after_last_look(decision, why, ok, vwhy, info, now)
        log(f"[{decision}] {ph[:12]}... {info['feed_title']!r} — {why} (amount: {info['amount_why']})")
        if decision == "hold":
            held_from = held_from or settled
            blocked = True
            continue
        if args.songs_since:
            rec = song_record(info) if decision == "skip" else None
            if rec:
                songs[info["covered_by"]] = rec
                save_json(SONGS_FILE, songs)
                log(f"  [song] {info['covered_by'][:12]}... during {rec['track_item'][:12]}... ({rec['pct']}%)")
            continue                            # a re-read: never publishes, never moves last_seen
        if decision == "skip":
            rec = song_record(info)
            if rec and not dry:
                songs[info["covered_by"]] = rec
                save_json(SONGS_FILE, songs)
            if rec:
                log(f"  [song] {info['covered_by'][:12]}... during {rec['track_item'][:12]}... ({rec['pct']}%)")
            if not dry:
                published[ph] = {"covered": why, "group": info["group"], "settled_at": settled}
                if info.get("covered_by"):
                    published[ph]["covered_by"] = info["covered_by"]
                save_json(PUBLISHED_FILE, published)
            if info["group"]:
                groups[info["group"]] = ph
            if not blocked:
                newest = settled
            continue

        if not dry and sent >= MAX_PUBLISH_PER_RUN:
            # Held as a `hold` is: next run reads it again (MAX_PUBLISH_PER_RUN).
            log(f"  [hold] {ph[:12]}... publish cap of {MAX_PUBLISH_PER_RUN} reached this run")
            capped += 1
            held_from = held_from or settled
            blocked = True
            continue
        if ph in pending:
            # Signed and sent before, accepted by no relay we heard from: send the
            # identical event (same text, tags and created_at, so the same id).
            text, tags, created_at = pending[ph]["text"], pending[ph]["tags"], pending[ph]["created_at"]
            log(f"  [resend] as first signed (created_at {created_at})")
        else:
            song_title(info, decision, config)
            text, tags, created_at = note_text(info, decision), note_tags(info, decision), int(time.time())
        log("─" * 50)
        log(text)
        log(f"  tags: {tags}")
        if dry:
            log(f"  [dry-run] → {write_preview(text, tags, ph[:12])}")
        else:
            pending[ph] = {"text": text, "tags": tags, "created_at": created_at}
            save_json(PENDING_FILE, pending)                # before the send, not after
            sent += 1
            event_id = publish_to_nostr(text, nsec, extra_tags=tags, created_at=created_at,
                                        relays=with_home(get_outbox_relays(BOT_PUBKEY) or NOSTR_RELAYS))
            if not event_id:
                log(f"  [error] no relay accepted {ph[:12]}...; the same event is re-sent next run")
                held_from = held_from or settled
                blocked = True
                continue
            pending.pop(ph, None)
            save_json(PENDING_FILE, pending)
            own_ids.add(event_id)
            published[ph] = {"event_id": event_id, "settled_at": settled,
                             "group": info["group"], "decision": decision,
                             "published_at": int(time.time())}
            save_json(PUBLISHED_FILE, published)            # per boost: the note is already out
        if info["group"]:
            groups[info["group"]] = ph
        if not blocked:
            newest = settled

    if held_from and newest and newest >= held_from:
        # settledAt has one-second precision and the next run reads only what
        # is AFTER last_seen, so last_seen stops strictly before the first
        # boost left unfinished. What it re-reads in that second is in
        # state_published.json and filtered out, or unrouted and unrouted again.
        newest = max((t.get("settledAt") or "" for t, _, _ in classified
                      if (t.get("settledAt") or "") < held_from), default=last_seen)
    if not dry:
        save_json(DEFERRED_FILE, {k: v for k, v in DEFERRED.items() if k not in published})
        if newest and newest != last_seen:
            LAST_SEEN_FILE.write_text(newest)
            log(f"last_seen → {newest}")
    if capped:
        log(f"[alert] publish cap: {sent} sent, {capped} held for the next run "
            "(a flood or a bug; look before the next run)")
        return EXIT_CAPPED
    loud = 0 if dry else published_last_hour(published, int(time.time()))
    if loud > ALERT_PER_HOUR:
        log(f"[alert] unusual volume: {loud} notes published in the last hour "
            f"(alert above {ALERT_PER_HOUR}); nothing was held, look at what is being boosted")
        return EXIT_UNUSUAL
    return 0


if __name__ == "__main__":
    sys.exit(main())

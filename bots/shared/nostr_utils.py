#!/usr/bin/env python3
"""
Shared Nostr utilities for all bots in this repo.
"""

import csv
import json
import re
import time
import hashlib
from datetime import datetime
from pathlib import Path
import bech32
import requests
import websocket
import safe_fetch
from coincurve import PublicKeyXOnly
from pynostr.key import PrivateKey

# Metadata lookups (kind 0, kind 3, kind 10002).
#
# Chosen by measurement rather than by reputation, 2026-08-12, against the 61
# distinct boosters behind the 100 most recent boosts — coverage per relay,
# kind 0 / kind 10002 / kind 3:
#     relay.ditto.pub    80% / 42% / 67%
#     nos.lol            78% / 59% / 75%
#     relay.mostr.pub    47% / 36% / 47%
#     relay.wavlake.com  37% / 37% / 24%
#
# ⚠️ purplepag.es was here as the one DEDICATED profile aggregator, and the
# measurement is why it is not any more: it scored 32% / 37% / 50%, and its
# MARGINAL contribution once ditto and nos.lol are present was ZERO on every
# kind. Everything it held, they held. Don't re-add it on the reasoning that an
# aggregator belongs in a list like this; re-measure instead. Dropped for the
# same reason: relay.primal.net (6% / 4% / 18%) and relay.wisp.talk (26/24/16).
#
# wavlake earns its slot on this audience specifically — our boosters are
# podcast and music listeners, so the relay their boosts live on also carries
# their profiles. It beat purplepag.es on kind 0 and matched it on kind 10002.
# relay.mostr.pub was third here; it now 301s to relay.ditto.pub, so it was
# dropped 2026-12-05 (see CORE_RELAYS in global-boost-scan/relays.py).
BOOTSTRAP_RELAYS = [
    "wss://relay.ditto.pub",
    "wss://nos.lol",
    "wss://relay.wavlake.com",
]

# Kind-1 fallback set used by `publish_to_nostr` when an account has no kind 10002
# outbox to resolve. Trimmed in 2026-04 to drop chronically-flaky relays
# (nostr.band, snort.social, oxtr.dev, current.fyi) — they timed out on every run.
# Notes are no longer routinely broadcast to this set; the outbox model handles
# the normal publish path.
#
# A relay belongs here if it accepts kind 1 AND the podcasting audience reads
# it. relay.fountain.fm stays on the first count and earns the second outright:
# measured 2026-08-12, it holds a kind 1 for 60 of the 61 boosters behind the
# most recent 100 boosts, where no general relay cleared 44%. (The older note
# here justified it as a place "Fountain users often have profiles" — it
# returned no kind 0 at all in that measurement, so keep it for the notes.)
# chadf and podtards are added on the same reasoning: the collector already
# reads boosts from them, so they are demonstrably where this audience is.
#
# ⚠️ `wss://relay.getalby.com/v1` was in this list and is REMOVED. It is NWC
# transport, not a general relay: both it and the bare host answer every single
# REQ with `blocked: Request rejected`, so no reader can ever retrieve a note
# published there. NWC is unaffected — a wallet connection carries its own relay
# in the connection string and never consults this list.
NOSTR_RELAYS = [
    "wss://relay.ditto.pub",
    "wss://nos.lol",
    "wss://relay.fountain.fm",
    "wss://chadf.nostr1.com",
    "wss://podtards.com",
]

def load_config(config_file):
    config = {}
    with open(config_file) as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                config[k.strip()] = v.strip()
    return config

def scrape_fountain_episode(episode_url, timeout=10):
    """Fetch a Fountain episode page and pull out (title, guests).
    title   — the raw og:title with trailing ' • Listen on Fountain' stripped
              and standard HTML entities decoded; None on failure.
    guests  — list of npub1... strings parsed from a '[guests: npub1..., npub1...]'
              marker in the page HTML (empty list if no marker)."""
    title  = None
    guests = []
    try:
        resp = safe_fetch.get(episode_url, timeout=timeout)
        m = re.search(r'<meta property="og:title" content="([^"]+)"', resp.text)
        if m:
            t = m.group(1)
            t = re.sub(r'\s*•\s*Listen on Fountain$', '', t)
            t = (t.replace('&amp;', '&').replace('&lt;', '<').replace('&gt;', '>')
                  .replace('&quot;', '"').replace('&#x27;', "'"))
            title = t
        g = re.search(r'\[guests:\s*([^\]]*)\]', resp.text)
        if g and g.group(1).strip():
            guests = [n.strip() for n in g.group(1).split(",") if n.strip()]
    except Exception as e:
        print(f"  [warn] Fountain scrape failed for {episode_url}: {e}")
    return title, guests

def hex_to_npub(hex_pubkey):
    data      = bytes.fromhex(hex_pubkey)
    converted = bech32.convertbits(data, 8, 5)
    return bech32.bech32_encode('npub', converted)

def npub_to_hex(npub):
    """Convert npub bech32 to hex pubkey. Returns None if `npub` isn't one.

    Malformed npubs are routine, not exceptional: they reach us verbatim from
    donor boost comments and from the RSS [guests:] marker, and a single typo'd
    character makes bech32 undecodable. Returning None lets callers skip the one
    bad npub instead of aborting a whole publish run — a trailing 'j' on Ep. 019's
    guest npub crash-looped boost-publisher for 3.5 days (2026-07-09 → 07-12)."""
    try:
        hrp, data = bech32.bech32_decode(npub)
    except Exception:
        return None
    if hrp != "npub" or data is None:
        return None
    decoded = bech32.convertbits(data, 5, 8, False)
    if decoded is None or len(decoded) != 32:
        return None
    return bytes(decoded).hex()

def event_id_to_nevent(event_id_hex, author_hex=None):
    """Encode an event id as a NIP-19 nevent1... bech32 string.
    TLV payload: type 0 = event id (required), type 2 = author pubkey
    (optional, but strongly recommended — clients use it as a hint when
    fetching the referenced event from relays)."""
    tlv = bytearray()
    event_bytes = bytes.fromhex(event_id_hex)
    tlv.append(0x00)
    tlv.append(len(event_bytes))
    tlv.extend(event_bytes)
    if author_hex:
        author_bytes = bytes.fromhex(author_hex)
        tlv.append(0x02)
        tlv.append(len(author_bytes))
        tlv.extend(author_bytes)
    converted = bech32.convertbits(bytes(tlv), 8, 5)
    return bech32.bech32_encode('nevent', converted)


def record_published_leaderboard(leaderboard_name, event_id_hex, author_hex):
    """Append a row to the leaderboard publish log at <repo>/data/leaderboards.csv
    so we have a chronological record of every leaderboard nevent. The data/
    directory lives at the repo root (sibling of bots/) so the website can
    consume it directly. Schema: Date (local, human-readable), Leaderboard
    (script base name), nevent. Creates the file with a header if it doesn't
    exist."""
    log_file = Path(__file__).resolve().parent.parent.parent / "data/leaderboards.csv"
    log_file.parent.mkdir(parents=True, exist_ok=True)
    nevent   = event_id_to_nevent(event_id_hex, author_hex=author_hex)
    # Match the existing CSV's date format ("Friday, May 1, 2026 · 8:34 PM").
    date_str = datetime.now().strftime("%A, %B %-d, %Y · %-I:%M %p")
    is_new   = not log_file.exists()
    with log_file.open("a", encoding="utf-8", newline="") as f:
        writer = csv.writer(f)
        if is_new:
            writer.writerow(["Date", "Leaderboard", "nevent"])
        writer.writerow([date_str, leaderboard_name, f"nostr:{nevent}"])


# ── event verification ────────────────────────────────────────────────────────
_HEX64 = re.compile(r"[0-9a-f]{64}")
_HEX128 = re.compile(r"[0-9a-f]{128}")


def verify_raw_event(raw):
    """True iff `raw` (a relay EVENT dict) is well formed, its `id` is the hash
    of its serialization, and its Schnorr signature checks against `pubkey`.
    Malformed events → False.

    Every event `query_relay` returns passes through this (2026-12-10, the
    Coordinator's review after the Primal worm): a relay is not a trusted
    party, and anything in a booster's kind 10002 is a relay the outbox pass
    reads, so whoever runs one could serve a boost under any pubkey, ours
    included. Until then nothing in the boost collector checked.

    The id is compared, not just recomputed. pynostr's `Event.verify()`, which
    this used to wrap, recomputes the id and checks the signature over that,
    never looking at the id the event CLAIMS; a genuine note replayed under
    any number of invented ids passed, and the boost index keys its rows by
    `event_id`. Measured on the day over all 45,781 stored boosts: every one
    verifies, 3.4s in total (~70µs each)."""
    try:
        if not isinstance(raw, dict):
            return False
        eid, pk, sig = raw.get("id"), raw.get("pubkey"), raw.get("sig")
        ts, kind, tags, content = (raw.get("created_at"), raw.get("kind"),
                                   raw.get("tags"), raw.get("content"))
        if not (isinstance(eid, str) and _HEX64.fullmatch(eid)
                and isinstance(pk, str) and _HEX64.fullmatch(pk)
                and isinstance(sig, str) and _HEX128.fullmatch(sig)):
            return False
        # bool is an int subclass; 1e999 and NaN parse to floats and fail here.
        if type(ts) is not int or type(kind) is not int or not isinstance(content, str):
            return False
        if not isinstance(tags, list) or not all(
                isinstance(t, list) and all(isinstance(x, str) for x in t) for t in tags):
            return False
        ser = json.dumps([0, pk, ts, kind, tags, content],
                         separators=(",", ":"), ensure_ascii=False)
        if hashlib.sha256(ser.encode("utf-8")).hexdigest() != eid:
            return False
        return PublicKeyXOnly(bytes.fromhex(pk)).verify(bytes.fromhex(sig), bytes.fromhex(eid))
    except Exception:
        return False


def matches_filter(ev, filt):
    """The event answers this filter's `ids`, `authors` and `kinds`. A verified
    event of another kind or author is still somebody's genuine event, but read
    as the answer to a kind-0 query it would be parsed as a profile it is not.
    Tag and time constraints are not checked: an event outside them is
    harmless to every caller, and a relay's off-by-one `until` is no attack."""
    if not isinstance(ev, dict) or not isinstance(filt, dict):
        return False
    for key, field in (("ids", "id"), ("authors", "pubkey"), ("kinds", "kind")):
        want = filt.get(key)
        if want is not None and ev.get(field) not in want:
            return False
    return True


def accept_event(ev, filters):
    """What a relay may hand a caller: a verified event answering one of `filters`."""
    return verify_raw_event(ev) and any(matches_filter(ev, f) for f in filters)


def get_lud16(hex_pubkey, relays=None):
    """Query relays for a kind 0 profile and return the lud16 if present."""
    if relays is None:
        relays = BOOTSTRAP_RELAYS
    for relay in relays:
        try:
            ws     = websocket.create_connection(relay, timeout=10)
            sub_id = "lud16_" + hex_pubkey[:8]
            filt   = {"kinds": [0], "authors": [hex_pubkey], "limit": 1}
            ws.send(json.dumps(["REQ", sub_id, filt]))
            while True:
                msg    = ws.recv()
                parsed = json.loads(msg)
                if parsed[0] == "EVENT" and len(parsed) >= 3:
                    if not accept_event(parsed[2], [filt]):
                        continue
                    content = json.loads(parsed[2].get("content", "{}"))
                    if not isinstance(content, dict):
                        continue
                    lud16   = content.get("lud16", "")
                    ws.close()
                    return lud16 if lud16 and isinstance(lud16, str) else None
                elif parsed[0] == "EOSE":
                    ws.close()
                    break
        except Exception:
            continue
    return None

def get_follow_list(author_hex, relays=None):
    """Query relays for the author's most recent kind-3 (NIP-02 contact list).
    Returns (follows_hex, content, created_at, tags) from the latest event seen
    across all queried relays, or ([], "", 0, []) if no kind-3 was found.
    Callers should treat the returned tags as authoritative current state and
    append to it — do not replace."""
    if relays is None:
        relays = BOOTSTRAP_RELAYS
    best = None
    for relay in relays:
        try:
            ws     = websocket.create_connection(relay, timeout=10)
            sub_id = "follows_" + author_hex[:8]
            filt   = {"kinds": [3], "authors": [author_hex], "limit": 1}
            ws.send(json.dumps(["REQ", sub_id, filt]))
            while True:
                msg    = ws.recv()
                parsed = json.loads(msg)
                if parsed[0] == "EVENT" and len(parsed) >= 3:
                    # follow_all republishes these tags under our key: a forged
                    # kind 3 would have us sign somebody else's follow list.
                    if not accept_event(parsed[2], [filt]):
                        continue
                    event = parsed[2]
                    if best is None or event.get("created_at", 0) > best.get("created_at", 0):
                        best = event
                elif parsed[0] == "EOSE":
                    ws.close()
                    break
        except Exception:
            continue
    if not best:
        return [], "", 0, []
    tags    = best.get("tags", [])
    follows = [t[1] for t in tags if len(t) >= 2 and t[0] == "p"]
    return follows, best.get("content", ""), best.get("created_at", 0), tags

def follow_all(target_npubs, nsec, relays=None, dry_run=False):
    """Ensure the author's kind-3 follow list includes every npub in target_npubs.
    Fetches the most recent kind-3 across relays, appends a p-tag for each target
    npub not already followed, and republishes (or writes a dry-run preview).
    The author's own pubkey is skipped. Malformed npubs are skipped with a warning.
    Returns True if a kind-3 update was published/previewed, False if no-op.
    Refuses, False, when no current kind-3 could be read from any relay."""
    if not target_npubs:
        return False

    pk         = PrivateKey.from_nsec(nsec)
    author_hex = pk.public_key.hex()

    target_hexes = []
    for n in target_npubs:
        h = npub_to_hex(n)
        if h is None:
            print(f"  [follow] skipping malformed npub: {n}")
            continue
        if h != author_hex:
            target_hexes.append(h)

    if not target_hexes:
        return False

    follows, content, read_at, tags = get_follow_list(author_hex, relays)
    if not read_at:
        # ⚠️ NO LIST READ, NO LIST PUBLISHED (Reed, 2026-12-10). A kind 3 is
        # replaced whole, so publishing on an empty read (relays down, or every
        # answer refused by the signature check) would replace the account's
        # follows with the new targets alone. Nothing calls this today; an
        # account that truly has no kind 3 yet needs its first list made by hand.
        print("  [follow] could not read the current kind-3 from any relay; "
              "refusing to publish a list that would replace it")
        return False
    follow_set = set(follows)

    # Dedupe target_hexes preserving order, then filter to only new additions.
    new_hexes = [h for h in dict.fromkeys(target_hexes) if h not in follow_set]
    if not new_hexes:
        print(f"  [follow] already following all {len(target_hexes)} target(s); no kind-3 update needed")
        return False

    new_tags = list(tags)
    for h in new_hexes:
        new_tags.append(["p", h])

    print(f"  [follow] adding {len(new_hexes)} new follow(s); prior list had {len(follows)} p-tags, new list has {sum(1 for t in new_tags if t and t[0] == 'p')}")

    if dry_run:
        path, _ = write_dry_run_event(
            content, nsec, prefix="follow-list", extra_tags=new_tags, kind=3,
        )
        print(f"  [dry-run] follow-list → {path}")
    else:
        print("  [follow] publishing updated kind-3...")
        publish_to_nostr(content, nsec, kind=3, extra_tags=new_tags, relays=relays)
    return True

def build_zap_split_tags(npubs, relays=None):
    """Build NIP-57 zap split tags for npubs that have a lud16.
    Equal weight for all. Skips npubs without a lightning address.
    `relays` doubles as the lookup pool (for kind 0 / lud16 resolution) AND the
    relay hint baked into each zap tag — defaults to BOOTSTRAP_RELAYS for both."""
    if relays is None:
        relays = BOOTSTRAP_RELAYS
    tags = []
    for npub in npubs:
        hex_pk = npub_to_hex(npub)
        if hex_pk is None:
            print(f"  [zap] skipping malformed npub: {npub[:24]}...")
            continue
        lud16  = get_lud16(hex_pk, relays)
        if lud16:
            tags.append(["zap", hex_pk, relays[0], "1"])
        else:
            print(f"  [zap] skipping {npub[:20]}... — no lud16 found")
    return tags

def build_zap_splits_for_note(note_text, nsec, relays=None):
    """Extract npubs mentioned in note text, add the author, and build zap split tags."""
    mentioned   = re.findall(r'nostr:(npub1[a-z0-9]+)', note_text)
    pk          = PrivateKey.from_nsec(nsec)
    author_npub = hex_to_npub(pk.public_key.hex())
    all_npubs   = list(dict.fromkeys(mentioned + [author_npub]))  # dedupe, preserve order
    return build_zap_split_tags(all_npubs, relays)

# Module-level cache: NIP-65 outbox relays per pubkey, populated on first lookup
# in a script run. Each bot is one-shot (systemd timer fires it as a fresh process)
# so the cache lifetime ≈ run lifetime, which is fine.
_OUTBOX_CACHE = {}

def get_outbox_relays(hex_pubkey, bootstrap_relays=None):
    """NIP-65 outbox lookup. Queries the bootstrap relay set for the latest kind 10002
    authored by hex_pubkey and returns the `r`-tagged URLs that are NOT marked `read`
    (i.e. write-marked or unmarked → publishable outbox).
    Returns [] if no 10002 is found or it has no usable relays."""
    if hex_pubkey in _OUTBOX_CACHE:
        return _OUTBOX_CACHE[hex_pubkey]
    if bootstrap_relays is None:
        bootstrap_relays = BOOTSTRAP_RELAYS

    best = None
    for relay in bootstrap_relays:
        try:
            ws = websocket.WebSocket()
            ws.connect(relay, timeout=8)
            filt = {"kinds": [10002], "authors": [hex_pubkey], "limit": 5}
            ws.send(json.dumps(["REQ", "outbox", filt]))
            while True:
                msg = json.loads(ws.recv())
                if msg[0] == "EVENT":
                    if len(msg) < 3 or not accept_event(msg[2], [filt]):
                        continue
                    ev = msg[2]
                    if best is None or ev.get("created_at", 0) > best.get("created_at", 0):
                        best = ev
                elif msg[0] == "EOSE":
                    break
            ws.close()
        except Exception:
            pass

    relays = []
    if best:
        for tag in best.get("tags", []):
            if len(tag) >= 2 and tag[0] == "r":
                marker = tag[2] if len(tag) >= 3 else ""
                if marker != "read":
                    relays.append(tag[1])

    _OUTBOX_CACHE[hex_pubkey] = relays
    return relays

def build_zap_splits_for_v4v(sender_npub, nsec, relays=None):
    """V4V 2.0 receipt note: equal-weight split between the boostagram sender
    and the publishing account. Sender is dropped if empty (anonymous boost) or
    if they have no lud16 — which collapses the split to 100% to the publisher.
    Two npubs with lud16 → 50/50."""
    pk          = PrivateKey.from_nsec(nsec)
    author_npub = hex_to_npub(pk.public_key.hex())
    npubs       = [sender_npub, author_npub] if sender_npub else [author_npub]
    return build_zap_split_tags(npubs, relays)

# Banner images prepended to STANDALONE notes so Nostr clients render them as a
# header above the text. Applied ONLY to top-level notes — never to
# megathread/board replies or leaderboard reply chains. Most clients (Damus,
# Primal, Amethyst) detect a bare image URL in content and render it inline;
# putting it first → top. One image per note type:
STANDALONE_BOOST_IMAGE = "https://i.nostr.build/a6G5FkkfTlSyfJ7z.png"  # boost-publisher standalone note
TOPEPISODES_IMAGE      = "https://i.nostr.build/FrGf0Ed65wBNuFxF.png"  # episodesats leaderboard parent
TOPBOOSTS_IMAGE        = "https://i.nostr.build/s9WPcUfwPI4x3n5Q.png"  # top-boosts leaderboard parent
BOOSTLEADERS_IMAGE     = "https://i.nostr.build/AQ6JrQJ5c2vwO5u0.png"  # boost-leaders leaderboard parent

def with_header_image(note_text, image_url):
    """Prepend the banner image URL on its own line so clients render it as a
    header image above the note. No-op if image_url is falsy. The URL adds no
    nostr: mentions or #hashtags, so build zap-split / note tags from the
    plain note text and wrap with this only at publish time."""
    if not image_url:
        return note_text
    return f"{image_url}\n{note_text}"

def write_dry_run_event(note_text, nsec, prefix, extra_tags=None, reply_to_event_id=None, suffix=None, kind=1, created_at=None):
    """Build an unsigned event preview and write it to <repo>/bots/dry-run/.
    Mirrors the tag assembly of publish_to_nostr so the preview reflects what would
    be published. Returns (path, event_id) — event_id is the deterministic NIP-01
    sha256 over the canonical serialization, usable for threading replies.
    kind defaults to 1 (text note); pass kind=3 for contact-list previews, etc.
    Pass `created_at` to override the timestamp (e.g. backdating a corrected
    republish to its original note's time); defaults to now."""
    tags = []
    if reply_to_event_id:
        tags.append(["e", reply_to_event_id, "", "root"])
    if extra_tags:
        tags.extend(extra_tags)

    pk         = PrivateKey.from_nsec(nsec)
    pubkey     = pk.public_key.hex()
    if created_at is None:
        created_at = int(time.time())

    event_data = [0, pubkey, created_at, kind, tags, note_text]
    event_json = json.dumps(event_data, separators=(",", ":"), ensure_ascii=False)
    event_id   = hashlib.sha256(event_json.encode()).hexdigest()

    event = {
        "kind":       kind,
        "pubkey":     pubkey,
        "created_at": created_at,
        "content":    note_text,
        "tags":       tags,
    }

    dry_dir = Path(__file__).resolve().parent.parent / "dry-run"
    dry_dir.mkdir(exist_ok=True)
    ts   = int(time.time() * 1000)
    name = f"{prefix}-{ts}" + (f"-{suffix}" if suffix else "") + ".json"
    path = dry_dir / name
    path.write_text(json.dumps(event, indent=2, ensure_ascii=False))
    return path, event_id

# The backstop behind a bot's own per-run cap (OB Boostbot: 10): however a
# caller loops, one process signs and sends at most this many events, and the
# next attempt RAISES rather than returning None, so the run dies loudly and
# its unit's OnFailure alert fires. Attempts count, accepted or not: a loop
# re-sending a rejected event is the same bug. 2026-12-10, after the Primal worm.
MAX_PUBLISH_PER_PROCESS = 20
_publish_attempts = 0


class PublishCapExceeded(RuntimeError):
    """This process has already tried to publish MAX_PUBLISH_PER_PROCESS events."""


def publish_to_nostr(note_text, nsec, reply_to_event_id=None, relays=None, extra_tags=None, kind=1, created_at=None):
    """Sign and broadcast a Nostr event. Returns the event_id on success, None on failure.
    kind defaults to 1 (text note); pass kind=3 for a contact list, etc.
    Pass `created_at` to override the timestamp (e.g. backdating a corrected
    republish to its original note's time); defaults to now.

    When `relays` is None, the publish target is resolved per NIP-65: the author's
    kind 10002 outbox is fetched and used. If no 10002 is found, kind-1 falls back
    to NOSTR_RELAYS with a warning; replaceable / non-kind-1 events refuse to publish
    rather than scatter copies across a hardcoded set their author hasn't opted into.
    Pass `relays=` explicitly to override entirely.

    Raises PublishCapExceeded past MAX_PUBLISH_PER_PROCESS attempts; every
    other failure returns None."""
    global _publish_attempts
    if _publish_attempts >= MAX_PUBLISH_PER_PROCESS:
        raise PublishCapExceeded(f"{_publish_attempts} publish attempts in one process "
                                 f"(MAX_PUBLISH_PER_PROCESS) — refusing to sign another")
    _publish_attempts += 1
    try:
        pk         = PrivateKey.from_nsec(nsec)
        pubkey     = pk.public_key.hex()

        if relays is None:
            relays = get_outbox_relays(pubkey)
            if not relays:
                if kind == 1:
                    print(f"  [warn] No kind 10002 outbox for {pubkey[:12]}... — falling back to NOSTR_RELAYS")
                    relays = NOSTR_RELAYS
                else:
                    raise RuntimeError(
                        f"No kind 10002 outbox for {pubkey[:12]}... — refusing to publish "
                        f"kind {kind} (replaceable) to fallback relays. Pass relays= explicitly "
                        f"or publish a kind 10002 for this account first.")
        if created_at is None:
            created_at = int(time.time())
        tags       = []

        if reply_to_event_id:
            tags.append(["e", reply_to_event_id, "", "root"])
        if extra_tags:
            tags.extend(extra_tags)

        event_data = [0, pubkey, created_at, kind, tags, note_text]
        event_json = json.dumps(event_data, separators=(",", ":"), ensure_ascii=False)
        event_id   = hashlib.sha256(event_json.encode()).hexdigest()
        sig        = pk.sign(bytes.fromhex(event_id)).hex()

        event = {
            "id":         event_id,
            "pubkey":     pubkey,
            "created_at": created_at,
            "kind":       kind,
            "tags":       tags,
            "content":    note_text,
            "sig":        sig,
        }

        msg = json.dumps(["EVENT", event])

        # Accepted means an ["OK", <this id>, true, ...] for THIS event. A relay
        # may answer with a NOTICE or AUTH first, and an OK can carry false (a
        # rejection), so neither the first message nor the word OK is enough.
        # Returns None when no relay accepted: the caller must not record the
        # note as published (LB-back's review, 2026-11-22).
        accepted = 0
        for relay in relays:
            try:
                ws = websocket.create_connection(relay, timeout=10)
                ws.send(msg)
                ok, why = False, "no OK"
                for _ in range(5):
                    parsed = json.loads(ws.recv())
                    if parsed and parsed[0] == "OK" and len(parsed) >= 3 and parsed[1] == event_id:
                        ok, why = parsed[2] is True, (parsed[3] if len(parsed) > 3 else "")
                        break
                ws.close()
                accepted += ok
                print(f"    {'✓' if ok else '✗'} {relay.split('/')[2]}{'' if ok else f': {why}'}")
            except Exception as e:
                print(f"    ✗ {relay.split('/')[2]}: {e}")

        if not accepted:
            print(f"  [error] no relay accepted {event_id[:12]}...")
            return None
        return event_id

    except Exception as e:
        print(f"  [error] Nostr publish failed: {e}")
        return None

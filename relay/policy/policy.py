#!/usr/bin/env python3
"""
strfry write-policy plugin for relay.onlyboosts.social.

The relay holds podcast and music boosts, and the OnlyBoosts sites' and app's
own data. Reed's rules, 2026-12-13:

  kind 1      a podcast boost: a NIP-73 `i` tag (podcast:item:guid: or
              podcast:guid:) plus a boost signal: t=boost|boostagram|value4value,
              an `amount` tag, or a quoted event (a q/e tag, or nostr:nevent1/
              note1 in the text: Fountain quotes its zap receipt, and 42,357 of
              the 42,358 such indexed boosts do it in the text). The relay can't
              check that the quoted event is a zap receipt; the collector does,
              and decides what the site counts. Nothing else is a kind 1 here, except
              a bug report: client tag + that client's bug `t` tag, as on
              relay.mynostr.app.
  0, 3, 10002 profiles, follows, relay lists: anyone's
  5           deletion requests (strfry deletes only the signer's own events)
  10333       PC 2.0 Favorites
  30078       app data, only under our own `d` names (APP_DATA_PREFIXES)
  30402, 10050  Western Mass Bitcoin classifieds, with client=westernmassbitcoin
  9735        zap receipts signed by the OnlyBoosts bot (BOT_PUBKEY) and no one
              else: the summary receipts its boost notes quote (/api/sign-receipt
              on the site). Reed, 2026-12-14: everything of ours that publishes
              a boost publishes it here. Also the NIP-57 receipts of Reed's
              Lightning address hub (HUB_PUBKEY, reed@ and onlyboosts@
              bitcoinreed.com), one per paid zap; their `description` is the
              whole zap request, so strfry.conf's maxTagValSize is 8192.
  30385       NIP-85 Trusted Assertions signed by the OnlyBoosts stats key
              (STATS_PUBKEY) and no one else: each show's, item's and artist's
              Nostr figures (bots/trusted-assertions/). Reed, 2026-12-25: this
              relay is where they are published.
  3369        Value Playback Receipts (ChadF's PC20-Nostr draft,
              nip-value-playback-events.md): a listener's record of sats an
              unattended payment settled, a stream interval or an auto boost.
              A podcast `i` tag (show or item), an `amount` over 0 and an
              `action` the draft names; no `p` tag. OnlyBoosts Radio and Boost
              Me Bitch write them. Reed, 2027-01-01 (to OB-app): "having the
              data out there is going to be valuable in the future."
  23369       the draft's live ticker, the same shape; ephemeral, so strfry
              only forwards it (kept 300 s, strfry.conf).
  33369       the draft's running total per feed, item or artist: a `d` that
              is a podcast id, a podcast `i` tag, an `amount` over 0, no `p`.
              Reed, 2027-01-01: host everything in the spec.

  excludes.json (the OnlyBoosts exclusion list, beside this file) gates every
  kind 1 boost, every playback receipt and every hub zap receipt (which can
  carry a boost's podcast `i` tags): the relay is a published surface.

The collector does not come through here. It feeds the relay with `strfry
import` over a forced-command SSH key, and import never runs this plugin, so
what it sends is what it publishes (boosts.excluded = 0), the 137 indexed notes
with no `i` tag included. NIP-42 cannot carry it instead: strfry 1.1.3 asks
for AUTH only when a client publishes its own protected (NIP-70) event.

Reads one JSON request per line on stdin, writes one decision per line
(https://github.com/hoytech/strfry/blob/master/docs/plugins.md). strfry
reloads this script when its mtime changes; excludes.json is re-read when its
own mtime changes. `decide()` is pure apart from the State it is handed, so
test_policy.py drives it directly.
"""
import json
import os
import re
import sys
import time
from collections import deque

HERE = os.path.dirname(os.path.abspath(__file__))
EXCLUDES_PATH = os.path.join(HERE, "excludes.json")

BOOST_TOPIC_TAGS = frozenset({"boost", "boostagram", "value4value"})  # classify.py
QUOTE_RE = re.compile(r"nostr:(?:nevent1|note1)[02-9ac-hj-np-z]+")
ITEM_PREFIX = "podcast:item:guid:"
SHOW_PREFIX = "podcast:guid:"
PUBLISHER_PREFIX = "podcast:publisher:guid:"
#: kind 3369's `action` values, as the draft lists them (the TLV's `action`).
PLAYBACK_ACTIONS = frozenset({"stream", "auto", "boost"})

# client tag -> the `t` tag its bug reports carry.
BUG_CLIENTS = {
    "mynostr": "mynostr-alpha",
    "localbitcoiners": "localbitcoiners-alpha",
    "onlyboosts": "onlyboosts-alpha",
}

APP_DATA_PREFIXES = ("onlyboosts:", "boostmebitch:")

WMB_CLIENT = "westernmassbitcoin"
WMB_KINDS = frozenset({30402, 10050})
BOT_PUBKEY = "3a87a19c801d57111b0905569225d2b20b39d154fc93bef5a8f2860c409b84d9"  # CLAUDE.md, Site Identity
#: The all-time stats key (credentials.env NSEC_ONLYBOOSTS_STATS_ALLTIME, made
#: 2026-12-25; npub1n8czrxtad397ljlxfn5ckc6ukl29aw5g3a5tpc2xddt2xnuee9psx8s7c8).
STATS_PUBKEY = "99f021997d6c4befcbe64ce98b635cb7d45eba888f68b0e1466b56a34f99c943"
#: Reed's Lightning address hub on his Start9 (reed@ and onlyboosts@bitcoinreed.com):
#: its NIP-57 zap signer, the `nostrPubkey` of /.well-known/lnurlp/reed and
#: /onlyboosts (made on the node 2027-01-02).
HUB_PUBKEY = "922b20ab2391b93fe4e0328f63e97204107ae025b27e5c56c3c0a2daffb12b2f"

# (events, seconds) per pubkey for each class, plus one ceiling per IP.
LIMITS = {
    "boost": (120, 3600),     # the busiest key in the index: 31 in an hour
    "bug": (10, 3600),
    "profile": (20, 3600),
    "delete": (30, 3600),
    "favorites": (60, 3600),
    "appdata": (60, 3600),
    "wmb": (20, 3600),
    "receipt": (120, 3600),  # the bot signs one per bot-route boost
    "hub_receipt": (120, 3600),  # one per zap paid to Reed's address hub
    "assertion": (500, 3600),  # ~85 a day; a bigger batch goes in by strfry import
    "playback": (120, 3600),  # about one per song, or per stream interval, per listener
    "ticker": (720, 3600),    # 23369, live: one every five seconds
    "summary": (120, 3600),   # 33369, republished beside each receipt
}
IP_LIMIT = (600, 3600)

NOT_HERE = ("blocked: this relay stores podcast boosts and OnlyBoosts app data only "
            "(https://onlyboosts.social/about)")


def tag_values(tags, name):
    return [t[1] for t in tags if isinstance(t, list) and len(t) >= 2 and t[0] == name
            and isinstance(t[1], str)]


DIGITS = re.compile(r"[0-9]+")


def msats(v):
    """A tag's ASCII digits as an int, else None. str.isdigit() is True for
    "²", which int() refuses (the Coordinator, 2027-01-01)."""
    return int(v) if isinstance(v, str) and DIGITS.fullmatch(v) else None


def first(tags, name):
    v = tag_values(tags, name)
    return v[0] if v else None


_BECH32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"


def npub_to_hex(npub):
    """The hex pubkey of a well-formed npub, else None (checksum verified)."""
    s = (npub or "").strip().lower()
    if not s.startswith("npub1") or any(c not in _BECH32 for c in s[5:]):
        return None
    data = [_BECH32.index(c) for c in s[5:]]
    gen = (0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3)
    chk = 1
    for v in [ord(c) >> 5 for c in "npub"] + [0] + [ord(c) & 31 for c in "npub"] + data:
        top, chk = chk >> 25, (chk & 0x1ffffff) << 5 ^ v
        for i in range(5):
            chk ^= gen[i] if (top >> i) & 1 else 0
    if chk != 1:
        return None
    acc = bits = 0
    out = bytearray()
    for v in data[:-6]:
        acc, bits = (acc << 5) | v, bits + 5
        while bits >= 8:
            bits -= 8
            out.append((acc >> bits) & 0xff)
    return out.hex() if len(out) == 32 else None


class Excludes:
    """excludes.json, matched the way the collector matches it
    (bots/global-boost-scan/db.py `_excluded_expr`): a listed show or episode
    guid in ANY podcast guid slot, a listed feed URL on a podcast:guid tag's URL
    hint, a listed booster, a listed note, or an amount over the sats cap.

    What only the collector can see (a phantom guid it has folded onto a listed
    show, a feed URL known from RSS rather than the tag) is caught after the
    fact, by deleting every event id the collector has excluded.
    """

    MAX_BOOST_MSATS = 5_000_000 * 1000      # classify.MAX_BOOST_SATS

    def __init__(self, data):
        def vals(key, field):
            return [str(e[field]).strip() for e in data.get(key, [])
                    if isinstance(e, dict) and e.get(field)]
        self.boosts = frozenset(v.lower() for v in vals("boosts", "id"))
        self.guids = frozenset(vals("shows", "guid") + vals("episodes", "guid"))
        self.feeds = frozenset(vals("shows", "feed"))
        self.boosters = frozenset([v.lower() for v in vals("boosters", "pubkey")] +
                                  [h for h in map(npub_to_hex, vals("boosters", "npub")) if h])

    def match(self, ev, cap=True):
        if (ev.get("id") or "").lower() in self.boosts:
            return "boost"
        if ev.get("pubkey") in self.boosters:
            return "booster"
        for t in ev.get("tags") or []:
            if not (isinstance(t, list) and len(t) >= 2 and t[0] == "i"):
                continue
            v = t[1] if isinstance(t[1], str) else ""
            for prefix in (ITEM_PREFIX, SHOW_PREFIX):
                if v.startswith(prefix) and v[len(prefix):] in self.guids:
                    return "guid"
            if v.startswith(SHOW_PREFIX) and len(t) >= 3 and t[2] in self.feeds:
                return "feed"
        if cap:
            amount = first(ev.get("tags") or [], "amount")
            if (msats(amount) or 0) > self.MAX_BOOST_MSATS:
                return "cap"
        return None


class State:
    def __init__(self, excludes=None, now=time.time):
        self.excludes = excludes      # None until loaded: boosts are refused
        self.now = now
        self.windows = {}
        self.seen = 0

    def allow(self, key, limit):
        count, span = limit
        t = self.now()
        dq = self.windows.setdefault(key, deque())
        while dq and t - dq[0] > span:
            dq.popleft()
        if len(dq) >= count:
            return False
        dq.append(t)
        self.seen += 1
        if self.seen % 5000 == 0:
            self.prune(t)
        return True

    def prune(self, t):
        span = max(s for _, s in list(LIMITS.values()) + [IP_LIMIT])
        for k in [k for k, dq in self.windows.items() if not dq or t - dq[-1] > span]:
            del self.windows[k]


def classify(ev):
    """(class, None) for an event this relay keeps, or (None, reason)."""
    kind = ev.get("kind")
    tags = ev.get("tags") or []

    if kind == 1:
        i_vals = tag_values(tags, "i")
        if any(v.startswith(ITEM_PREFIX) or v.startswith(SHOW_PREFIX) for v in i_vals):
            if BOOST_TOPIC_TAGS & set(tag_values(tags, "t")):
                return "boost", None
            amount = first(tags, "amount")
            if (msats(amount) or 0) > 0:
                return "boost", None
            if any(t[0] in ("q", "e") and len(t[1]) == 64 for t in tags
                   if isinstance(t, list) and len(t) >= 2 and isinstance(t[1], str)):
                return "boost", None
            if QUOTE_RE.search(ev.get("content") or ""):
                return "boost", None
            return None, ("blocked: a kind 1 here must be a boost: a podcast `i` tag plus "
                          "t=boost, an `amount` tag, or a quoted zap receipt")
        topics = set(tag_values(tags, "t"))
        for client in tag_values(tags, "client"):
            if BUG_CLIENTS.get(client) in topics:
                return "bug", None
        return None, NOT_HERE

    if kind in (0, 3, 10002):
        return "profile", None
    if kind == 5:
        return "delete", None
    if kind == 10333:
        return "favorites", None
    if kind == 30078:
        d = first(tags, "d") or ""
        if d.startswith(APP_DATA_PREFIXES):
            return "appdata", None
        return None, "blocked: app data here is OnlyBoosts' own (d tag onlyboosts:…)"
    if kind in WMB_KINDS and WMB_CLIENT in tag_values(tags, "client"):
        return "wmb", None
    if kind == 9735:
        if ev.get("pubkey") == BOT_PUBKEY:
            return "receipt", None
        if HUB_PUBKEY and ev.get("pubkey") == HUB_PUBKEY:
            return "hub_receipt", None
        return None, "blocked: zap receipts here are the OnlyBoosts bot's and Reed's address hub's own"
    if kind == 30385:
        if STATS_PUBKEY and ev.get("pubkey") == STATS_PUBKEY:
            return "assertion", None
        return None, "blocked: trusted assertions here are the OnlyBoosts stats key's own"
    if kind in PLAYBACK_KINDS:
        return playback_class(kind, tags)
    return None, NOT_HERE


#: The draft's three kinds, and the class each is counted under.
PLAYBACK_KINDS = {3369: "playback", 23369: "ticker", 33369: "summary"}


def playback_class(kind, tags):
    podcast = (ITEM_PREFIX, SHOW_PREFIX) if kind != 33369 else (ITEM_PREFIX, SHOW_PREFIX, PUBLISHER_PREFIX)
    if kind == 33369 and not (first(tags, "d") or "").startswith(podcast):
        return None, "blocked: a playback summary's `d` is the podcast id it totals"
    if not any(v.startswith(podcast) for v in tag_values(tags, "i")):
        return None, "blocked: a playback record here needs a podcast `i` tag"
    amount = first(tags, "amount")
    if not (msats(amount) or 0) > 0:
        return None, "blocked: a playback record here needs an `amount` in msats"
    if kind != 33369 and first(tags, "action") not in PLAYBACK_ACTIONS:
        return None, "blocked: a playback record's `action` is stream, auto or boost"
    if tag_values(tags, "p"):
        return None, "blocked: a playback record here carries no `p` tag"
    return PLAYBACK_KINDS[kind], None


def decide(req, state):
    """(action, msg) for one strfry request."""
    ev = req.get("event") or {}
    cls, reason = classify(ev)
    if cls is None:
        return "reject", reason

    if cls in ("boost", "playback", "ticker", "summary", "hub_receipt"):
        if state.excludes is None:
            return "reject", "error: relay policy not ready, try again shortly"
        if state.excludes.match(ev):
            return "reject", "blocked: excluded from the OnlyBoosts index"
    # A listed booster is hidden "plus their profile" (excludes.json _readme).
    if (ev.get("kind") == 0 and state.excludes is not None
            and ev.get("pubkey") in state.excludes.boosters):
        return "reject", "blocked: excluded from the OnlyBoosts index"

    if req.get("sourceType") in ("IP4", "IP6"):
        if not state.allow(("ip", req.get("sourceInfo")), IP_LIMIT):
            return "reject", "rate-limited: too many events from this address"
    pk = ev.get("pubkey")
    key = (cls, pk, first(ev.get("tags") or [], "client")) if cls == "bug" else (cls, pk)
    if not state.allow(key, LIMITS[cls]):
        return "reject", "rate-limited: try again later"
    return "accept", None


def load_excludes(path, state, mtime_seen):
    """Re-read excludes.json if it changed; keep the last good copy on error."""
    try:
        mtime = os.stat(path).st_mtime
    except OSError as e:
        if mtime_seen != -1:            # say so once, not on every event
            sys.stderr.write(f"policy: excludes.json unreadable: {e}\n")
        return -1
    if mtime == mtime_seen:
        return mtime_seen
    try:
        with open(path, encoding="utf-8") as f:
            state.excludes = Excludes(json.load(f))
    except Exception as e:
        sys.stderr.write(f"policy: excludes.json not loaded, keeping the last copy: {e}\n")
    return mtime


def main():
    state = State()
    mtime = load_excludes(EXCLUDES_PATH, state, None)
    for line in sys.stdin:
        eid = ""
        try:
            req = json.loads(line)
            eid = (req.get("event") or {}).get("id") or ""
            if req.get("type") != "new":
                sys.stderr.write(f"policy: unexpected request type {req.get('type')!r}\n")
                continue
            mtime = load_excludes(EXCLUDES_PATH, state, mtime)
            action, msg = decide(req, state)
        except Exception as e:
            sys.stderr.write(f"policy: error: {e}\n")
            action, msg = "reject", "error: internal policy error"
        out = {"id": eid, "action": action}
        if msg:
            out["msg"] = msg
        sys.stdout.write(json.dumps(out, separators=(",", ":")) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()

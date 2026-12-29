#!/usr/bin/env python3
"""Which app published a boost note — and, for relayed boosts, which app it came
from before that.

⚠️ THIS IS A DERIVED CLASSIFICATION, NOT A FIELD ANYONE PUBLISHED. The raw
`client` column stays exactly as signed (NIP-89 `["client", …]`); everything
here is our inference about it, which is why it lands in its own columns with a
`client_src` recording HOW each answer was reached. Never merge the two: a
reader has to be able to tell the publisher's own claim from our guess.

WHY IT EXISTS. The NIP-89 tag is on **1.3% of the corpus** (291 of 22,968), and
it is absent from the app that published ~94% of it. Measured across the whole
index, three signals cover almost everything:

  fountain.fm i-tag URL   21,615  94.1%   Fountain
  publisher pubkey         1,025   4.5%   relay/app accounts, below
  NIP-89 client tag          291   1.3%   apps that self-identify
  ---------------------------------------------------------------
  nothing                     ~39   0.2%

⚠️ THE PUBLISHER IS THE CLIENT; THE APP IT RELAYS IS NOT. `chadf_boostbot`
republishes boosts made in apps that do **not** speak NIP-73 — Castamatic,
StableKraft, PodcastGuru, CurioCaster, LN Beats, Podverse — and names them in
its own message body as `📱 via <App>`. Those apps therefore get `client_via`,
never `client_id`: they published nothing to Nostr, and crediting them as
clients would report six apps as supporting a spec none of them implement. The
bot is the client, and `via` is a subcategory under it.

That ordering is enforced structurally rather than by convention: the bot's
pubkey is tested FIRST, so a `client` tag naming a relayed app could never
promote it to client status. Today the bot signs no client tag at all (994 of
994), so the rule costs nothing and guards the case that would be wrong.

⚠️ `fountain.fm` AND `feeds.fountain.fm` ARE DIFFERENT THINGS. The first is the
app, linked from its own i-tags; the second is Fountain's RSS *hosting*, which
appears in a boost from any app to a show that happens to be hosted there — 24
of them, every one published by the bot. So the host is matched EXACTLY. A
substring test for "fountain.fm" reads Chad's PodcastGuru relays as Fountain.

Two signals were measured and deliberately not used. The `nostr:nevent` in a
Fountain note quotes a zap receipt whose author hint is a constant Fountain
pubkey, which sounds like a second identifier but adds **0** rows the i-tag rule
does not already have — so the bech32 decoder it would need is not worth
carrying. And a bare `via X` regex over message text finds 110 matches outside
the bot that are ordinary prose ("Ark is amazing.", "…exporting products via
NIP-99!"), so `via` is only ever read from the bot's own structured line.
"""
import re
from urllib.parse import urlparse

# Accounts that publish boosts on behalf of other apps. These ARE clients — they
# are what actually signed and published the note — and the app the boost came
# from lands in `client_via`. Identified by pubkey because neither signs a NIP-89
# tag, and because a pubkey is the one thing about a publisher that cannot be
# spoofed by note content.
#
# `chadf_boostbot@bitpunk.fm` is the big one: 994 boosts relaying six apps that
# speak no NIP-73 at all. `lnaddress music app` publishes its own, and is here
# rather than left unattributed because it does exactly what the bot does —
# signs the note, names the originating app in the body.
#
# The Local Bitcoiners SHOW ACCOUNT is the third, and it is the same case again:
# roughly a quarter of that show's boosts (Castamatic, PodcastGuru and
# CurioCaster keysends, anonymous website boosts, Fountain boosts from donors
# with no linked Nostr identity) never produced a donor-signed note, so the show
# account publishes one carrying the payment evidence and it counts as the
# boost. Those notes name the originating app in the same `📱 via <App>` line
# `_VIA_RE` already reads, so the app lands in `client_via` and never in
# `client_id` — a keysend from Castamatic published nothing to Nostr.
#
# ⚠️ THE SHOW ACCOUNT ALSO SIGNS ITS OWN BOOSTS, from the LB widget, and those
# carry no `via` line. They classify as `localbitcoiners` with no `via`, which
# is correct, so the two cases need no separating rule.
#
# ⚠️ THE PUBKEY IS TESTED BEFORE THE `client` TAG, AND THAT MATTERS HERE. These
# notes carry `["client","localbitcoiners.com"]`, which resolves to the same
# slug through SLUG_ALIASES, so today the precedence changes only `client_src`
# (client-tag → publisher-pubkey) — but it is what makes the `via` line readable
# at all, since the tag path returns before it is looked for.
# ⚠️ THE FOURTH IS OUR OWN, and it is the first one that is not somebody else's
# bot. `onlyboosts_boostbot` signs a boost note for a donor who paid a show with
# no Nostr account of their own, through the site's `/api/sign-boost` endpoint;
# the browser publishes it. Registered 2026-08-20.
#
# It takes the SAME SLUG as the donor-signed path, which is deliberate
# (boost-login.md D3): both are boosts made on this site, and splitting them
# into two clients would report one product as two. `client_src` is what tells
# them apart — `publisher-pubkey` for bot-signed, `client-tag` for donor-signed —
# and it is free, since the pubkey is tested before the tag.
#
# ⚠️ THE SELF-NAMING GUARD BELOW IS NOW LOAD-BEARING FOR OUR OWN NOTES. The
# template's attribution line reads `📱 via onlyboosts.social`, which is exactly
# the shape `_VIA_RE` reads, and `slugify` takes it to `onlyboosts` — the slug
# itself. Without `via != slug` every bot note would nest OnlyBoosts under
# OnlyBoosts on `/api/v1/clients`. Verified against a real signed event.
#
# ⚠️ THE BOOSTER IS THE BOT, NOT THE DONOR, per D2. These notes carry no claim
# about who paid, and must not gain one: nothing here can verify a donor
# authorised a note signed by a key they do not hold. Same treatment the 994
# `chadf-boostbot` rows and the LB show account already get.
# ⚠️ THE FIFTH IS BOOSTMEBITCH'S SITE ACCOUNT, the same arrangement OnlyBoosts
# has one entry up: the app publishes under the donor's own key when they are
# signed in (13 distinct pubkeys behind the `boostmebitch` slug, all via the
# `["client","BoostMeBitch"]` tag) and this key publishes for everyone else.
# Same slug as the donor-signed path, for the same reason as ours; `client_src`
# tells the two apart. Its notes carry the client tag too, so today this entry
# changes only `client_src` (client-tag → publisher-pubkey) on 35 rows — what it
# is FOR is the site's PUBLISHERS list in `functions/api/v1/_common.js`, which
# keeps single keys that sign many people's boosts off the member boards, and
# which this map must not fall behind. Registered 2026-08-24.
# ⚠️ THE SIXTH IS Boostr_Bot, a split-recipient republisher: a podcaster adds
# boostr@getalby.com as a 1% leg of their value block and the bot publishes a
# note for every boost that leg receives, whichever app sent it. Its notes
# carry `["client","Boostr_Bot"]` (slugifies to `boostr-bot`, the slug below,
# so this entry moves `client_src` only — plus the one early test note tagged
# `Boostr`) and name the origin app in an `["app", <name>, <version>]` tag
# rather than a `📱 via` line; `_app_tag` below reads it into `client_via` on
# the same terms. The body names the SENDER ("ChadF boosted 111 sats →"),
# which is text and never an identity. Registered 2026-09-10 on Reed's
# instruction, the day it went live; in dedupe.py's RELAY_PUBLISHERS the same
# day, two duplicate pairs having landed in its first hour.
# ⚠️ THE SEVENTH IS MSP_bot, Music Side Project's bot and Boostr_Bot's shape
# exactly: an artist who builds their feed at musicsideproject.com adds
# musicsideproject@getalby.com as a 1% leg and the bot publishes a note for
# every boost that leg receives, the origin app in the same `["app", <name>,
# <version>]` tag (Fountain, BoostMeBitch, Castamatic, PodcastGuru,
# v4vmusic-com, candr.space seen). Its notes carry `["client","MSP 2.0"]`,
# which slugifies to `msp-2-0`, the slug below — so this entry moves
# `client_src` only on its rows and `client_id` on none. Registered 2026-10-02
# on Reed's instruction, nine notes on the index across four music shows;
# in RELAY_PUBLISHERS the same day.
# ⚠️ THE EIGHTH IS candr_boost_bot, Chad's watcher on the Chad and Reed node:
# a node-watching republisher of listeners' boosts, chadf-boostbot's shape
# with Boostr_Bot's tags. Its notes carry `["client","candr-boost"]` (the
# slug below, so this entry moves `client_src` only) and name the origin app
# in an `["app", <name>]` tag (The Split Kit, v4vmusic-com, BoostMeBitch,
# Fountain, CurioCaster, PodcastGuru across its first 30 notes), which
# `_app_tag` reads into `client_via`. The body names the sender ("Sir Libre
# boosted 3333 sats saying ..."), text and never an identity; there is no
# `sender` tag. Each note quotes the bot's own kind-9735 receipt in a `q`
# tag. Registered 2026-10-20 after Reed saw it ranking on the Members tab:
# 30 notes, 155,224 sats, all to Pixel Palace (Jorfest 2026); in
# RELAY_PUBLISHERS the same day.
# ⚠️ THE NINTH IS BoostAfterBoost, the same software as candr_boost_bot on the
# Homegrown Hits / Bowl After Bowl node: the same `["client", ...]` + `["app",
# <name>]` + quoted-receipt `q` shape, the body "<sender> boosted N sats
# saying ... @h:mm:ss via <App>". Slug `boostafterboost`, its own tag's. Found
# 2026-10-29 in the duplicate survey behind Reed's report: 44 notes since
# 2026-09-12 across four shows, counted as a member and never droppable;
# registered the same day, in RELAY_PUBLISHERS with it.
# ⚠️ THE TENTH IS libre-relay-bot, Chad's reader of the #SirLibre IRC
# announcer (kind 0 "V4V_music_app", website v4vmusic.com): it republishes
# each announced boost as a kind 1 with `amount`, `app`, the boost hashtags and
# a `q` of its own receipt, and NO `client` tag, so no rule had ever attributed
# it and its 23 rows (2,391 sats, four shows, Lightning Thrashes 20; newest
# 2026-10-03) sat at client_id NULL, ranked as a member. `_app_tag` reads its
# `["app", <name>]` into `client_via` (Fountain, BoostMeBitch, BoostMeBuddy,
# v4vmusic-com on the index). Not to be confused with `LibreRelayBot`, Sir
# Libre's IRC nick, which is not on Nostr. Since 2026-11-08 15:05Z it writes
# `["sender", npub]` for a Fountain sender. Registered 2026-11-09 on Chad's
# request (PR #2) and Reed's instruction; in RELAY_PUBLISHERS the same day.
# ⚠️ THE ELEVENTH IS BOOST ME BUDDY'S SITE ACCOUNT (npub1payk...), the fifth's
# arrangement on Chad's newer app: it signs the note of a person who is signed
# out or boosts anonymously, for a 1% stamp (boostmebuddy.com/llms.txt). Its
# notes carry the `boostmebuddy` client tag, so this moves `client_src` only;
# what it is FOR is keeping one key that signs many people's boosts off the
# member boards and out of similarity, like the fifth. 3 notes when registered
# (2026-09-11..2026-11-21). Reed, 2026-12-20: "the Boost Me Buddy bot should
# be treated like the other bots". Not a relay publisher: it publishes the
# boost itself, so it is never a duplicate of another app's note.
PUBLISHER_PUBKEYS = {
    "f3bd42a91af5f3f1c40ca45ad2269464ab79996b32da78e8ed2ab91111b08e65": "chadf-boostbot",
    "d35ae076512c29b01a5b33aa764ed4db44a9d0bbd96009705f48101f6cfe76a2": "lnaddress-music",
    "c330881e28768381dd8bdfd274341dca0c5882c29b8642ea4bc82f7563264592": "localbitcoiners",
    "3a87a19c801d57111b0905569225d2b20b39d154fc93bef5a8f2860c409b84d9": "onlyboosts",
    "3820f4ff8587747530c7feafe47c1e592e3ce0fd2929b4f907e40714bd26f408": "boostmebitch",
    "adab4ccd313996520304a5b1ec6c4076bc271bc6a3236702321c5811009d0649": "boostr-bot",
    "ffff6a7af32ea2239cb71548f476eec0dd9ae56673abda536bef5c241276fc3e": "msp-2-0",
    "978bbd44d918cc998c21f63150171046ae1173bbea1b7d1c6500d82b1063ed36": "candr-boost",
    "48b9a2a96255f6b253f2fedffbeeaac1bdce5051daa546b198f800cb5535e80e": "boostafterboost",
    "f051ceb67c01d65e6d6168f9bb4d76222c4450e85757c93931ad2bc316cbc1cb": "libre-relay-bot",
    "0f49681278b9476945ab7860f2c700974f878ce9b8155ad893463336811739e8": "boostmebuddy",
}

# Fountain links its own episode/show pages from the URL slot of each NIP-73
# i-tag. Exact host — see the warning above.
FOUNTAIN_HOST = "fountain.fm"

# `["app", <name>, <version>]`: Boostr_Bot's structured form of the same claim,
# read for a publisher key only and only when the via line is absent. Not a
# fourth signal: an app tag on a note the pubkey rule did not match says
# nothing about who PUBLISHED it, so it never reaches `client_id`.
def _app_tag(event):
    for t in event.get("tags") or []:
        if t and len(t) >= 2 and t[0] == "app" and isinstance(t[1], str):
            return t[1]
    return None

# `📱 via <App>`, the bot's own attribution line. Anchored on the emoji rather
# than the word so it cannot match prose; the 54 bot notes without it are its
# early tests and correctly resolve to the bot with no `via`. The app ends at
# the line's end or at " · ", where the site's partial boost adds its splits
# count ("📱 via onlyboosts.social · 6 of 10 splits paid", Reed 2026-12-29).
_VIA_RE = re.compile(r"\N{MOBILE PHONE}\s*via\s+(.+?)\s*(?:\s\N{MIDDLE DOT}\s|\n|$)")

# Display names for the slugs we mint. A slug not listed here still classifies —
# it just renders as its slug — so a new client appearing in the wild is a
# missing label rather than a missing row.
DISPLAY_NAMES = {
    "fountain":        "Fountain",
    "chadf-boostbot":  "ChadF Boost Bot",
    "boostmebitch":    "BoostMeBitch",
    "localbitcoiners": "Local Bitcoiners",
    "bowlafterbowl":   "Bowl After Bowl",
    "onlyboosts":      "OnlyBoosts",
    "pv4v":            "PV4V",
    "castamatic":      "Castamatic",
    "stablekraft":     "StableKraft",
    "podcastguru":     "PodcastGuru",
    "curiocaster":     "CurioCaster",
    "ln-beats":        "LN Beats",
    "podverse":        "Podverse",
    "podcast-index":   "Podcast Index",
    "boostcli":        "BoostCLI",
    "boostr-bot":      "Boostr Bot",
    "msp-2-0":         "MSP Bot",
    "candr-boost":     "CandR Boost Bot",
    "boostafterboost": "BoostAfterBoost",
    "libre-relay-bot": "Libre Relay Bot",
    "onlyboosts-radio": "OnlyBoosts Radio",
}

# Self-identified names that are the same product under two spellings. Kept
# deliberately short: a slug is opaque and unique enough that merging two of
# them is a CLAIM about them being one app, and a wrong merge silently reports
# two projects as one. `v4v-music` / `v4vmusic-com` and `itdv-app` /
# `itdv-lightning` are each plausibly one thing and are NOT merged here for
# exactly that reason — if they are, that is a display decision made with
# knowledge this module does not have.
SLUG_ALIASES = {
    "localbitcoiners-com": "localbitcoiners",
    "onlyboosts-social":   "onlyboosts",
    "boostmebitch-com":    "boostmebitch",
    "lnbeats":             "ln-beats",
}


def slugify(name):
    """A display name → a stable lowercase slug, or None if nothing survives."""
    if not name:
        return None
    s = re.sub(r"[^a-z0-9]+", "-", str(name).strip().lower()).strip("-")
    if not s or len(s) > 40:
        return None
    return SLUG_ALIASES.get(s, s)


def display_name(slug):
    """Label for a slug. Falls back to the slug so an unlabelled client renders."""
    return DISPLAY_NAMES.get(slug, slug)


def _itag_hosts(event):
    hosts = set()
    for t in event.get("tags") or []:
        if t and len(t) >= 3 and t[0] == "i":
            url = t[2]
            if isinstance(url, str) and url.startswith(("http://", "https://")):
                try:
                    hosts.add(urlparse(url).netloc.lower())
                except ValueError:
                    pass
    return hosts


def classify_client(event):
    """Signed event → {client_id, client_via, client_src}.

    `client_src` is the provenance and is the point of the whole function:
      publisher-pubkey — the author is a known publishing account
      client-tag       — the note's own NIP-89 tag
      fountain-itag    — a fountain.fm URL in the NIP-73 i-tag
      None             — unattributed, and left that way

    Order is precedence and is load-bearing; see the module docstring.
    """
    if not isinstance(event, dict):
        return {"client_id": None, "client_via": None, "client_src": None}

    # 1. A known publisher account, first so no tag can promote a relayed app
    #    to client status.
    slug = PUBLISHER_PUBKEYS.get(event.get("pubkey"))
    if slug:
        m = _VIA_RE.search(event.get("content") or "")
        via = slugify(m.group(1)) if m else slugify(_app_tag(event))
        return {
            "client_id":  slug,
            # A publisher naming itself as the origin is not a subcategory of
            # itself — that reads as a relay of something else on every surface.
            "client_via": via if via and via != slug else None,
            "client_src": "publisher-pubkey",
        }

    # 2. The publisher's own claim.
    for t in event.get("tags") or []:
        if t and len(t) >= 2 and t[0] == "client":
            tagged = slugify(t[1])
            if tagged:
                return {"client_id": tagged, "client_via": None, "client_src": "client-tag"}

    # 3. Fountain, by the URL it links from its own i-tags. Exact host.
    if FOUNTAIN_HOST in _itag_hosts(event):
        return {"client_id": "fountain", "client_via": None, "client_src": "fountain-itag"}

    # 4. Unattributed. Deliberately not guessed — an unknown client is a fact
    #    about our coverage, and inventing one would hide it.
    return {"client_id": None, "client_via": None, "client_src": None}

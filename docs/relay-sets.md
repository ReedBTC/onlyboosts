# Relay Sets

**Moved verbatim out of `CLAUDE.md` on 2026-09-09**, when that file passed its
size budget — the same treatment the seven `docs/` files got on 2026-08-29 and
`docs/tests.md` and `docs/show-artwork.md` got the same day. Nothing was
rewritten on the way across, so `git log -S <symbol> -- CLAUDE.md` still finds
any paragraph that used to live there.

**What stayed in `CLAUDE.md` is the rule and the four findings that outlive the
numbers.** The measurement tables, the per-set inventory and the whole
`NC_RELAYS` section are here, because they are evidence rather than
instructions — and because the instruction attached to them is to
**re-measure before changing a set**, not to trust the numbers forever.

## The Rule, And The Measurement Behind It

**A relay list is defined by the kind it carries and the audience it reaches, not
by which relays are popular.** Every set in this repo was re-derived from that
rule on 2026-08-12, measured against the 61 distinct boosters behind the 100 most
recent boosts. **Re-measure before changing one**; the numbers below are the
whole argument, and reputation is a bad proxy for them.

**⚠️ Reading and publishing are different jobs and take different sets.** A read
set answers "who HAS this event", which is measurable, and a useless member costs
latency on every query. A publish set answers "who will SEE this event", which
cannot be measured from outside, and an extra member costs one socket on an
infrequent action while omitting one costs reach nobody can observe. **So the
read sets are cut to what the measurement supports and the publish sets are
deliberately generous, and a low score is not an argument against a publish
target.** One list doing both jobs is the smell that produced the split.

| Relay | kind 0 | kind 10002 | kind 3 | kind 1 |
|---|---|---|---|---|
| `relay.fountain.fm` | 0% | 0% | 4% | **98%** |
| `nos.lol` | 78% | **59%** | **75%** | 44% |
| `relay.ditto.pub` | **80%** | 42% | 67% | 32% |
| `relay.mostr.pub` | 47% | 36% | 47% | 44% |
| `relay.wavlake.com` | 37% | 37% | 24% | 14% |
| `purplepag.es` | 32% | 37% | 50% | 0% |
| `relay.primal.net` | 6% | 4% | 18% | 29% |
| `relay.nostr.band` | 0% | 0% | 0% | 0% |

`relay.mostr.pub` now answers 301 to `relay.ditto.pub` (in the collector's log since at least 2026-11-22), so its row above is history; the bots dropped it from `CORE_RELAYS`, `PROFILE_RELAYS` and `BOOTSTRAP_RELAYS` on 2026-12-05. The site's sets are a separate decision.

| Set | File | Kinds |
|---|---|---|
| `STATIC_RELAYS` | `assets/js/boosts-thread.js` | read 1 threads + 3 follows |
| `FALLBACK_RELAYS` | `login-widget/src/lib/ndk.js` | **read** 0, 10002 |
| `OUTBOX_RELAYS` | `login-widget/src/lib/ndk.js` | read 10002 only |
| `PUBLISH_RELAYS` | `login-widget/src/lib/ndk.js` | **publish** 1 boost notes; a new account's 0 and 10002; Edit profile's 0 |
| `PUBLISH_RELAYS` | `assets/js/favorites-sync.js` | **publish** 10333; 30078 `onlyboosts:settings` |
| `BOOSTAGRAM_RELAYS` | `login-widget/src/lib/boostagram.js` | publish 30078 |
| `NC_RELAYS` | `login-widget/src/components/LoginScreen.jsx` | 24133 bunker transport |
| `BUG_RELAYS` | `login-widget/src/lib/bugReport.js` | 1, tag-gated, isolated |
| `BOOTSTRAP_RELAYS` | `bots/shared/nostr_utils.py` | 0, 3, 10002 |
| `NOSTR_RELAYS` | `bots/shared/nostr_utils.py` | publish 1 |
| `CORE_` / `PROFILE_` / `RECEIPT_RELAYS` | `bots/global-boost-scan/relays.py` | 1 / 0+10002 / 9735 |
| NIP-05 hints | `.well-known/nostr.json` | mirrors `FALLBACK_RELAYS` |

Findings that outlive the numbers:

- **⚠️ `relay.damus.io` is gone and must not come back.** It answers a WebSocket
  connect with **HTTP 503**. It was first in every browser-side list.
- **⚠️ `relay.getalby.com` is NWC transport, not a relay.** Both it and `/v1`
  answer *every* REQ with `blocked: Request rejected`, so a note published there
  can never be read. NWC is unaffected either way: the wallet's relay comes from
  the connection string.
- **A relay has to accept the kind.** `purplepag.es` stores only 0/3/10002 and
  was in `BOOSTAGRAM_RELAYS`, where a kind-30078 publish could never be stored;
  `relay.fountain.fm` refuses 30078 with `kinds not supported`.
- **Aggregators are not automatically worth a slot.** `purplepag.es` scored
  respectably alone and added **zero** marginal coverage once ditto and nos.lol
  were present. Same for `relay.primal.net`, which was in five sets. That is the
  *relay*; `cache1.primal.net` behind `primal-profiles.js` is a different service.
- **⚠️ BUT THAT ZERO IS ABOUT A POPULATION, NOT ABOUT THE RELAY, AND THE TAIL
  DISAGREES.** *Re-measured 2026-09-11* against the 99 boosters who had no
  profile row at all — the residual left over after every pass, mostly the
  2024-era audience the deepscan recovered. The standing four reached 5 of them.
  `relay.fountain.fm` reached 16 (**+15** marginal) and `purplepag.es` 16
  (**+13**, overlapping 11); every other relay tried — primal, damus,
  nostr.band, snort, nostr.mom, chadf, noderunners, nostr21, lexingtonbitcoin,
  mynostr — added **zero**. 22 reachable in total, 17 of which parse to
  something storable, 77 with no kind-0 on any of 15 relays tested. So the
  whole-corpus floor is **2.6%** of boosters with no kind-0 anywhere, tighter
  than the 11% the 61-booster sample gave.

  The two were **not** added to `PROFILE_RELAYS`. The 17 were recovered by a
  one-off pass instead, because the set is queried serially at up to 30s per
  relay per batch on a 120s tick and this is a one-time tail, not a standing
  gap. Fountain is the odder miss of the two: it is already in `CORE_RELAYS`
  and `RECEIPT_RELAYS`, so it is dialled every tick and had simply never been
  asked for a kind-0 — it scores 0% on the table above because that measurement
  used recent boosters, whose profiles live elsewhere.
- **⚠️ NDK dials relays this repo never names.** It builds a second, outbox pool
  from its own `DEFAULT_OUTBOX_RELAYS` (`purplepag.es`, `nos.lol`) unless
  `outboxRelayUrls` is passed. `ndk.js` now passes the option explicitly.
- **⚠️ Publishing to Primal's RELAY is not how Primal users see a note.**
  Measured on a real boost note: absent from `relay.primal.net`, which held **0**
  of that author's kind-1s, and simultaneously **present in `cache1.primal.net`**,
  which is what the Primal client reads. `relay.primal.net` is in
  `PUBLISH_RELAYS` on the read/publish asymmetry above, not on evidence.
- **Fountain boosts are heavily `relay.fountain.fm`-only (~90%)**, which is why
  it is in `NOSTR_RELAYS` despite not being general-purpose. Don't prune it.

## OnlyBoosts' Own Relay

**`wss://relay.onlyboosts.social` went live on 2026-12-13**: OB-back's strfry
1.1.3 on the old relay's VPS, its write policy in the collector's repository
(`relay/README.md`, `relay/policy/policy.py`). It keeps a kind 1 only when it
is a podcast boost (a NIP-73 `podcast:item:guid:` or `podcast:guid:` `i` tag
plus `t=boost`, `boostagram` or `value4value`, an `amount` tag, or a quoted
event) or a bug report (`client` plus that client's bug `t` tag); kinds 0, 3,
10002, 5 and 10333 from anyone; kind 30078 only under an `onlyboosts:` or
`boostmebitch:` d tag. Everything else is answered `blocked:`. The collector
feeds it every indexed boost by `strfry import`.

**Measured 2026-12-13, by id, against four 100-boost pages of `/api/v1/boosts`:**

| Page | onlyboosts | fountain | primal | ditto | nos.lol |
|---|---|---|---|---|---|
| newest 100 | **100** | 100 | 100 | 100 | 37 |
| to 2025-08-01 | **100** | 100 | 0 | 22 | 0 |
| to 2025-01-01 | **100** | 95 | 0 | 97 | 0 |
| to 2024-08-01 (75 rows) | **75** | 59 | 0 | 73 | 0 |

It holds every boost asked for, by construction, and answered in 250 to
600ms. It added **zero** beyond the union of the other four, so it is not yet
an argument for any read set (`REPOST_LOOKUP_RELAYS` in `boost-actions.js`
already reaches every one). It holds no profiles, lists or settings yet; those
arrive as members publish.

**The write policy, run on what the site builds** (2026-12-13: the shipped
builders' templates fed to `decide()` from OB-back's `relay/policy/policy.py`,
nothing signed or sent):

| Accepted | Refused (`blocked:`) |
|---|---|
| episode, show-level and song boost notes, member-signed and on the bot route, at 90% landed or under | a site donation note |
| a new account's kind 0 and 10002 | the donation boostagram and boost receipt 30078s (d = payment hash, boost session) |
| kind 10333; 30078 `onlyboosts:settings` and `boostmebitch:wallet:spark` | a reply, a like, a #40HPW share note |
| a bug report (`t=onlyboosts-alpha` with `client=onlyboosts`) | |
| the bot's kind 9735 summary receipt (since 2026-12-14: kind 9735 under the bot's key and no one else's; OB-back's `042f8f27`) | |

**⚠️ A MEMBER'S BUG REPORTS SIT BESIDE THEIR BOOSTS THERE.** Both are kind 1
under the same key, so a future read of kind 1 by author from this relay has
to filter on the boost tags, or it shows reports as boosts.

Where it is, and where it is deliberately not:

- **In**: `ndk.js` `PUBLISH_RELAYS` (first), so boost notes, a new account's
  kind 0 and 10002, and Edit profile reach it; `favorites-sync.js`
  `PUBLISH_RELAYS` (first), for kind 10333 and `onlyboosts:settings`;
  `BUG_RELAYS` (first, `relay.mynostr.app` second until it is shut down).
- **⚠️ ITS OK ALONE IS NOT "PUBLISHED" OR "LANDED"** (`ackedWhereRead` and
  `isUnreadRelay` in `ndk.js`, `UNREAD_RELAYS` in `favorites-sync.js`). No app
  reads profiles or lists from it yet, and it answers first. A kind 0 only it
  took stays queued for a retry; a favorites publish only it took records no
  baseline, and the grace period starts on the first OK from a relay that is
  read. Every outcome is what it was without it. Lift this when a reader
  reads it. **The one reader so far is the collector's boost scan**
  (`CORE_RELAYS`, second, from 16:33 UTC on 2026-12-13), so for a boost
  note's edge ingest its OK counts (`publishSignedKindOne`); if the scan
  stops reading it, that goes back.
- **Refusals are expected and never a failure**: a site donation note (no
  podcast `i` tag; `FEED_GUID` is null) and any reply, like or repost (these go to NDK's pool; it refuses one only
  when a boost a moment earlier left it connected there, and one refusal among
  several relays is not a failure).
- **The summary receipt names it** (2026-12-14): the relay takes kind 9735
  signed by the bot, which is every receipt `/api/sign-receipt` makes, so
  `receiptRelays()` puts it first in the 9734's `relays` tag, and
  `SUMMARY_MAX_RELAYS` (the oracle's cap, `zap-receipt.js`) went from eight to
  nine with the publish set. Its OK alone still does not make the receipt
  published (`publishReceipt` reads `published`).
- **The one read set: live boosts** (`assets/js/live-boosts.js`, Reed
  2026-12-14; next section). Nothing else reads it.
- **Not in any other read set**: `FALLBACK_RELAYS` (no profiles there yet, and the
  pool is where replies and likes go), Edit profile's own read (filtered out:
  empty and fast, it would count toward the quorum), `favorites-read.js`
  `READ_RELAYS` (the same, in a quorum of two), `STATIC_RELAYS` (no replies or
  kind 3 there).
- **Not in `BOOSTAGRAM_RELAYS`**: those 30078s carry a payment hash or a boost
  session as their d tag, which the policy refuses; and nothing live publishes
  them (their only callers are LB's dead `payAllLegs.js` and `boostQueue.js`
  paths, and neither `donation_boostagram` nor `boost_receipt` is in the built
  widget).
- **Not in `ACCOUNT_RELAYS`**: a member's own relay list tells every app to
  write their notes there, and it refuses ordinary notes.
- **Not in `WALLET_BACKUP_RELAYS`**: that one list is the read and the write
  for a funded wallet's backup; a change there is Reed's call, and he kept
  the relay off it (2026-12-16).
- **`/api/data/*` stays on `relay.mynostr.app`**, which keeps serving the
  data files.

**⚠️ `publishRelaySet()` in `ndk.js` unions `PUBLISH_RELAYS` with NDK's pool, and
the union is load-bearing.** `ensureUserWriteRelays` seeds that pool with the
signed-in user's NIP-65 write relays, so a relay set built from `PUBLISH_RELAYS`
alone would replace the pool and silently stop publishing to the user's own
relays — the note still publishes, to the wrong audience, and no error is raised.

Floors worth knowing before chasing coverage: **11% of boosters have no kind 0 on
any relay tested, and 36% have no kind 10002.** No list closes that.

### Live Boosts Read It, And Only It

**Since 2026-12-14 the lists of boosts read OnlyBoosts' relay live**
(`assets/js/live-boosts.js`; Reed: "anything that just hit our relay ... you
can surface that right away"). The Boosts feed (Global and Follows) and the
`#boosts` section on `/show`, `/episode` and `/booster` each keep one
subscription to this relay, and to no other, while the list is on screen:
kind 1, newer than the newest card (at most ten minutes back), filtered by
`#i` (`podcast:guid:` on `/show`, `podcast:item:guid:` on `/episode`) or by
`authors` (`/booster`). Every figure, count, chart and rank still waits for the
index; a live card is a card in a list and nothing else.

**⚠️ THE INDEX DECIDES WHAT A LIVE CARD MAY SHOW.** The relay keeps the relay
bots' copies that the duplicate filter hides. Measured 2026-12-14 on Chad and
Reed's Podcast over a week: 53 notes on the relay, 18 in the index, the other
35 being candr-boost and Boostr_Bot copies. So each note is looked up by id
(`/api/v1/boosts?id=`) first and, when found, the index's row is the card. A
note signed by a key in `RELAY_PUBLISHER_KEYS` (dedupe.py's `RELAY_PUBLISHERS`
through clients.py's `PUBLISHER_PUBKEYS`, the only notes the filter may drop;
`test-live-boosts.mjs` holds the two equal) shows only once the index has it.
Any other note (a member's boost from this site, our bot, the Radio app)
shows at once, read off the note, and is replaced by the index's row when it
lands, or taken back after the last check (eight minutes) if the index
definitively never takes it. Run against the live relay and index the same
day: the last six hours gave 9 cards for the index's 9; the Chad and Reed's
week gave 17 (the 18th is not on the relay) and none of the 35 copies.

**What is not live:** **a boost the collector copies in** (Fountain's and
every other app's, and the relay bots' copies). The relay feed adds those with
`strfry import`, which does not reach open subscriptions: OB-back held a REQ
open across an import on 2026-12-14 and it received nothing. They show on the
next page load, inside the ten-minute lookback. Only notes published straight
to the relay over a WebSocket arrive live: the site's, our bot's, the Radio
app's. OB-back can make the feed publish over a WebSocket instead (Reed's
call); nothing here would change. Also not live: a boost filed under a show's merged guid, a song boost
credited to a host episode (`boost_credits`), and any subject whose page has
no `#boosts` section yet (no boosts). A card read off the note has the note's
`amount` tag as its figure (or none), names an app only for our own two (the
site and the Radio app, off the same `client` tag the index reads), and for a
song boost naming two shows may show the other one until the index's row
replaces it. A boost made during a song inside an episode (the note names
two items, the host's first) names the song at once, "During <song> by
<artist>", from the index's catalogue or, where the catalogue has no such
song, the note's own 🎵 line; what each side got waits for the index's row
(Reed 2026-12-29: a live card naming no song looked broken). Measured on a real note from the site's bot and one from the
Radio app, read off the note and then from the index: identical, figure,
message, show, episode and app. Anyone can write a boost-shaped note to the relay, so such a card
can come from anyone for at most eight minutes; the signature check, the
window, the 50-card cap per list and the expiry bound it.

### `NC_RELAYS` Is a Third Job, and the Signer Pays for a Bad Member

**⚠️ The `nostrconnect://` relay list is OURS, not the user's signer's.** NIP-46
requires the signer to answer on the relays named in the URI, so the relays
configured in someone's Amber do not govern that handshake; they govern the
`bunker://` path, where the pasted string carries the signer's own list.

That makes this neither a read set nor a publish set. A member has to be
reachable **by both sides** and has to carry kind 24133, which is ephemeral, so
nothing is stored and a reply arriving while nobody is subscribed is gone for
good. Re-derived by publishing a throwaway 24133 to each relay and watching a
second socket for delivery:

| Relay | Publish | Relayed |
|---|---|---|
| `relay.primal.net` | `OK: true` | yes |
| `relay.ditto.pub` | `OK: true` | yes |
| `nos.lol` | `OK: true` | yes |
| `relay.mostr.pub` | `OK: true` | yes (tested spare, not shipped) |
| `relay.nsec.app` | HTTP 502, socket closes 1006 in ~540ms | — |
| `relay.nostr.band` | TCP connect never completes; ~10s, then 1006 | — |

- **⚠️ An OK is not proof of transport.** `relay.fountain.fm` answers `OK: true`
  and then CLOSEs the subscription with `kinds not supported`. **Test the read
  side too.**
- **⚠️ A hang costs more than a refusal, and the SIGNER pays it.** A 502 is half
  a second; a connect that never completes costs the dialer's whole timeout, and
  the dialer is the signer app, off where this site cannot see or report it. That
  is what a login "taking forever and then working" looks like.

The URI also names `perms` (`get_public_key`, `sign_event`). Amber prompts once
per ungranted scope and the second prompt lands after the user has tabbed back to
the browser, which is where a connect appears to hang; naming both up front lets
one screen approve them.

Untested, and the one thing to confirm: **write policy.** Every relay above
reports open writes in NIP-11, but strfry usually leaves `restricted_writes`
unset, so a publish target is unproven until an event actually lands.


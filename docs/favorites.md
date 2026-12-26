# PC 2.0 Favorites (kind 10333)

The design record for OnlyBoosts' support of Chad Farrow's cross-app podcast
favorites. **Status, 2026-10-03: all six steps built and the migration gate
lifted.** The heart is on the show, episode and artist surfaces, the Favorites
section is on `/booster`, the account menu carries the dark-mode and
Public/Private rows, and Reed's first live test (2026-09-08) published real
lists that BoostMeBitch read back. The 2026-10-03 review against the spec's
current main (ca652a9) and both apps' current code re-vendored the reference
(31 vectors, up from 29), lifted the gate, retired the first-favorite dialog
in favour of the spec's public default, and added StableKraft's two relays
to the publish set. Open: a live test of an episode favorite reaching BMB.

| | |
|---|---|
| Spec | https://github.com/ChadFarrow/PC20-Nostr/blob/main/pc20-favorites.md (re-read it before building on this file; it moved five times in the first week of September 2026, the last a rewrite of the item entry, and three more times on 2026-09-08 after this site vendored it, which the 2026-10-03 re-vendor caught up with) |
| Vendored vectors | `scripts/vendor/pc20-favorites/` at the SHA in its `PROVENANCE` |
| The merge | `assets/js/favorites-merge.js`, the spec's reference implementation with two adaptations; `node scripts/test-favorites-merge.mjs` |
| The reader | `assets/js/favorites-read.js`, per-relay trust on raw sockets; `node scripts/test-favorites-read.mjs` |
| The writer | `assets/js/favorites-sync.js`, the cycle around `plan`: adopt, merge, encrypt, sign, publish, record; `node scripts/test-favorites-sync.mjs` |
| The heart | `assets/js/favorite-button.js` (two-sided chrome) and `assets/js/favorites-ui.js` (reveal, paint, click); `node scripts/test-favorite-button.mjs` |
| The section | `assets/js/favorites-section.js` on `/booster`, over `POST /api/v1/favorites/resolve`; `node scripts/test-favorites-section.mjs` |
| The settings | `assets/js/account-settings.js`, the account menu's settings as a NIP-78 event; `node scripts/test-account-settings.mjs` |
| Upstream | https://github.com/ChadFarrow/PC20-Nostr/issues/37, the reference's private-list removal defect |
| Other writers | BoostMeBitch (`lib/nostr/favorites-list.ts`) and StableKraft (`lib/nostr/favorites-single-list.ts`); both carry `content`, both write the `visibility` tag, both implement the private half, and both read AND write the three-element item (BMB since its PR #364, 2026-09-07; StableKraft since its PR #256, 2026-09-08), rewriting a legacy item once. Neither originates or renders the spec's artist entry (checked 2026-10-03; BMB again 2026-12-24, which carries it in its merge and shows it nowhere). **Boost Me Bitch has two artist favorites of its own, neither the spec's** (read 2026-12-24 on its main): ♡ ARTIST on an album page is kept on the device only (`bmb:artists:<npub>`, with the artist feed's URL; Chad, 2026-11-15, "until I figure out how I want to do it for the cross app favorites"), and the ordinary heart on an artist found in its search, which only Podcast Index's artist feeds reach, saves the artist's own feed as a **feed** favorite, `["i","podcast:guid:G"]` in a `publisher` run (5 entries on 2 lists that day). See Boost Me Bitch's Artist Form, below |

## What The List Is

One replaceable event per pubkey, kind 10333. **One favorite, one tag**, since
commit 9b04dfe (2026-09-07): every `i` tag is a thing the user chose, and there
is no scaffolding on the list. Three entry shapes, told apart by prefix and
element count, and a `medium` tag that runs until the next one:

| tag | what |
|---|---|
| `["i", "podcast:guid:F"]` | a feed favorite (a show or an album) |
| `["i", "podcast:guid:F", "podcast:item:guid:X"]` | item X of feed F (an episode or a song); the feed is on the tag, so nothing above it means anything |
| `["i", "podcast:item:guid:X", "", "podcast:guid:F"]` | **item-first**: item X of feed F, the same entry and key as the feed-first pair. Spec PR #59 (2026-12-13). Position 2 is `""`; a URL hint another writer put there is carried byte for byte. **Read and carried here, never written** (see The Item-First Item Tag) |
| `["i", "podcast:publisher:guid:P"]` | an artist; belongs to no feed |
| `["i", "podcast:item:guid:X"]` | **legacy**, EXACTLY two elements: an item whose feed is the entry above it. A longer tag with an item at position 1 that names no feed at position 3 is carried whole, never filed under the entry above (vector 32). Every list published before 2026-09-07 holds these; neither app writes them any more, a reader must still accept them, and a writer rewrites one on its next publish |

This is `<podcast:remoteItem>` as one tag, `feedGuid` first and `itemGuid`
second, both carrying their NIP-73 prefix. It is the flat model Reed argued
for on 2026-09-06: a show favorite and an episode favorite are two independent
tags, and a saved episode of a show you do not follow is an ordinary state.
The position-2 marker (`fav`/`placement`) that lived in the spec for one day
is gone; nothing ever published it. The list is public (tags) or private
(NIP-44 to self in `content`), whole list one mode, stated by a `visibility`
tag. Inside a medium run entries are emitted in four bands (legacy items that
name no feed, artists, feeds, then items grouped by feed) so two writers
converge on one order; rule 5 compares after reframing `alt`, `visibility` and
the `k` tags, because two conforming events differ byte for byte.

**So shows and albums are one entry type, episodes and songs are another, and
the hint separates the two sides.** On this site that is the medium partition
already in force: the `/booster` section will render four groups in the site's
vocabulary, Shows, Episodes, Albums, Songs, with the medium taken from our
index or Podcast Index rather than from the hint (the spec says the lookup
wins), and a feed with no known medium filed on the podcast side, the rule the
Shows feed already uses. **Artist favorites are written here since
2026-09-08** (Reed's call): the spec defines the entry, both apps carry it,
and neither creates or displays one yet, so an artist favorited here shows on
OnlyBoosts alone until they render it. Chad is told.

## Boost Me Bitch's Artist Form

**A feed favorite whose feed is an artist's is an artist here** (2026-12-24,
Reed: "fix our bug"). Until then Boost Me Bitch's search heart on an artist,
`["i","podcast:guid:G"]` with the hint `publisher`, filed under Shows on
`/booster` and linked a show page, and the site's own artist heart for the
same artist read as off.

- **The section** (`favorites-section.js`): a feed entry hinted `publisher` is
  asked of our artists table as well as of the feeds; it files under Artists
  when its medium (the lookup, then the hint) is `publisher`, or when our
  artists table holds the guid and the index does not hold it as a show (one
  self-hosted artist feed is "podcast" in Podcast Index). It is named and
  linked from our artist page where we have one, by Podcast Index's name with
  no link otherwise. One artist in both forms is one row. The spec's artist
  entries are asked first, so the resolver's cap of 100 never drops one for a
  hinted feed.
- **The heart** (`favorite-button.js#keysFor`): an artist heart has two keys,
  the spec's `podcast:publisher:guid:G` and the feed form `podcast:guid:G`,
  the single's rule. It is filled by either; a press that adds writes the
  spec's entry alone; a press that removes takes off exactly what the list
  holds of the two. The guid is the artist feed's own, which no album or show
  shares, so the feed key can only be that artist. Nothing is rewritten: a
  list holding Boost Me Bitch's form keeps it until the member unfavorites.
- **What it does not change**: the resolver (OnlyBoosts Radio's contract), the
  recommendations' seeds, and Latest From Podcasts You Follow, which still
  receive the artist feed's guid among the feeds and find nothing to show for it.

**Who can name an artist** (OB-back, 2026-12-24): our 408 artists come from
each boosted album's own `<podcast:publisher>` remoteItem, read directly;
Podcast Index holds 50 of them (Wavlake 1 of 306, Fountain 4 of 43, RSS Blue 7
of 12, self-hosted 38 of 47). An app that names artists through Podcast Index
alone can name 12% of the artists this site lets a member favorite, which is
Boost Me Bitch's stated reason for keeping ♡ ARTIST off the list.

## The Migration Gate, Lifted 2026-10-03

`pc20-favorites-feed-guid-migration.md` ordered the move to the three-element
item, and the order protected live data: **neither app may write the
three-element item until both read it** (stage 1), because a reader that does
not know the form sees `podcast:guid:F` at position 1 and silently converts
someone's episode favorite into a favorite of the whole show. Our module is
built on the reference, which writes only the new form and rewrites a legacy
tag on sight, so from 2026-09-08 this site refused an item favorite
(`items-gated`) and refused to publish onto any list still holding legacy
items, and kept the episode hearts hidden (`ITEMS_ALLOWED = false`).

**Both apps cleared stage 2 the week the gate was written.** BoostMeBitch
reads and writes the pair since its PR #364 (2026-09-07) and StableKraft since
its PR #256 (2026-09-08); each rewrites a legacy item once and bands each run
(stage 4), and each deliberately leaves stage 3 undone, carrying a placement
feed entry already on the wire rather than retracting it. The 2026-10-03
review found this in both headers, and the gate, the constant, the
`items-gated` status, `holdsLegacyItems` and the `itemsAllowed` dependency
came out rather than being flipped: a gate whose condition is permanently
met is a second way to read the same decision. Episode and song hearts are
revealed and written like show hearts; a legacy item on a list is rewritten on
the next publish, as vector 27 requires. `test-favorites-sync.mjs` pins the
three-element write and the rewrite.

## The Item-First Item Tag, Read Since 2026-12-13

Spec PR #59 (merged to main 2026-12-25 as 4eb9d4a1) adds a second form of the item entry:
`["i", "podcast:item:guid:X", "", "podcast:guid:F"]`. NIP-73
puts the identifier at position 1 and an optional URL hint at position 2, and
relays index position 1 alone, so in the feed-first form every other Nostr app
sees a show and a relay `#i` search for an episode finds nothing. The rollout
(https://github.com/ChadFarrow/PC20-Nostr/pull/59, and Chad's plan for Chad
and Reed): **every app READS the form before any app WRITES it.**

**Before this re-vendor the site filed an item-first episode under the album
above it**, and its next write put that wrong pair back, so the real show was
lost. The served module failed vectors 5, 6, 26, 27, 32, 33 and 34 of
e2313257. Now:

- **Read**: `parseTags` files X under F, its OWN feed (position 3), never the
  feed entry above it. It neither opens nor closes a legacy run. Every
  consumer (`adoptLocal`, the hearts, the `/booster` drawers, the resolve
  call) reads `entry.feed`, so the fix reaches them all.
- **Write**: unchanged. This site originates the feed-first pair only
  (`itemTag`). An item-first tag on the list is carried byte for byte by every
  write path: a sync cycle (`mergeHalf` pushes a read tag whole), a move
  between halves (the moving merge has `append: false`), and **Put back**,
  which re-adds a ticked extra through the merge and so would originate it
  feed-first: `carryItemFirst` in `favorites-sync.js` swaps the tag the list
  held back in. **Originating item-first is step 4 of the rollout, after a
  separate yes from Chad**, and after the served code of every app is checked.
- **Letter case**: feed and publisher guids compare without it, an item guid
  with it; `medium` runs compare without it (`musicL`, `musicl`). A tag read
  off the wire keeps its own case; `keyOfChange`, `adoptLocal` and
  `applyChange` compare through the merge's `normalId`.
- **Which copy, and when**: the reader's `newest` and both writers'
  `created_at` (`nextCreatedAt`) are the merge's own functions now, so vector
  33 tests the code that ships. The reader's two-relay quorum is unchanged
  (open decision 3 in the plan).

`test-favorites-sync.mjs` pins each write path with the tag compared byte for
byte; eleven of its twelve item-first cases fail on the served module.

**No URL in the list** (5b705e1b): when a later version turns item-first
writing on, a writer puts `""` at position 2, never a URL; an app looks each
guid up with a Podcast Index API key. A hint another writer put there is still
carried byte for byte, as above. Nothing changes here: this site writes no
item-first tag, and its feed tags are two elements.

**A size warning, not a rule** (5b705e1b): a private list of more than 40,960
bytes of plaintext makes an event above 65,536 bytes, strfry's default event
limit, and such a relay refuses it. The site's own refusal stays at the spec's
60,000-byte cap (`too-large`).

## The Old-Copy Rule, Since 2026-12-13

Spec PR #59 at 5b705e1b (vector 35, the merge's `resend`): **when a read finds
an older copy of the list on a relay it read, that relay is sent the newest
event, unchanged**: the same signed event, so no new `created_at`, no new
signature, no signer prompt. It takes no entry off the newest list, but it can
replace an older, fuller one on that relay: the gates below are for that. It is
not a publish under rule 5: nothing is signed.

- **Where**: `readList` in `favorites-sync.js`, after the guards, on every
  read of the member's own list (the hearts, the `/booster` section for its
  owner, a sync cycle, Put back's re-read). The reader returns `copies`, one
  `{ relay, event }` per relay that sent a copy; the vendored `resend` decides,
  so vector 35 runs on the code that ships. `publishEvent` sends the event
  object exactly as the relay sent it.
- **Only relays this read reached that held an older copy.** A relay that held
  nothing, or a publish-only relay, is sent nothing, and the rule adds no read.
- **⚠️ NOT ON A SHRUNK OR UNCHECKABLE LIST**, the gate the browser's copy
  already has. There the older copy on the stale relay IS the evidence the card
  counts and offers to download; sending the shorter list would replace it on
  that relay. After the member's Keep the rule applies. Not on a list dated
  past the slack, not on an untrusted read, not on a superseded cycle.
- **⚠️ ONLY OVER A VERSION THE GUARDS COUNTED.** Since main 4eb9d4a1 the
  spec's `resend` says so too: it sends only over a row marked `cleared: true`,
  and `readList` marks exactly the rows it hands in, the ones counted below.
  Removing that mark sends nothing (6 tests red); removing the counted filter
  sends over the twenty and the 81 (4 red, Reed's two repros among them).
  Guard 2 compares the newest
  list with the version before it and with the older ones it can count for
  free; an older version whose private half differs and is not the one before
  is skipped, and raises nothing. So a relay is sent the list only when its
  copy is one guard 2 compared on this read (`counted`). On a fresh browser, 81
  then a wipe to 2 then 3, all private, reads clean (the 81 is never opened: a
  gap in guard 2 that predates this rule), and the relay holding the 81 is sent
  nothing, on that load and on every later one.
- **⚠️ OLDER THAN THIS BROWSER'S COPY IS NOT COUNTED** (Reed, 2026-12-23, on
  PR #5). Until then such a version was sent the newest list too, as history the
  member had moved past. But the copy itself can be a wipe that raised no card:
  twenty on a relay the first read did not reach, a wipe to one on two others,
  and the second read overwrote the twenty. Such a relay keeps its old copy
  until the next publish.
- **Not when this browser's copy is newer than every relay** (`fromCopy`): no
  relay holds the list the read stands on, and the next publish sends it.
- **Not on someone else's list.** A `/booster` page read for a visitor has no
  store, and sends nothing. The spec lets a reader do it; this site does not.
- **Fire and forget.** The cycle does not wait on it. `OK false` (a size cap, a
  paid relay) is not an error, is not shown and is not retried: an (event id,
  relay) pair goes once per page session (`clearResent` for the test).

The shrink gate holds the spec's rule back while a card is open: a deviation
at the call site, not in the merge, and raised with Chad, who owns the spec.

## The Module

`assets/js/favorites-merge.js` is the spec's `conformance/reference/favorites.mjs`
at commit 4eb9d4a1, spec main after PR #59 merged (first lifted at 0fc52c4,
re-lifted 2026-10-03 at ca652a9, 2026-12-13 at e2313257 and then 5b705e1b from
the PR's head, and 2026-12-26 at main, which added `cleared` and nothing else), with Chad's
OK (via Reed, 2026-09-07). The reference's own header says it has never served
traffic; what makes it the right base is that every rule in it cites the spec
section it implements and the spec's 35 vectors run against it unchanged. Two
adaptations, and nothing else differs:

- **No stand-in codec.** The reference seals the private half with reversible
  base64 so its vectors need no crypto. That code lives only in the test shim
  (`scripts/favorites-conformance-adapter.mjs`) and the test scans the shipped
  module for it. Real NIP-44 goes through the signer and is **async**, so
  `plan` takes the decrypted private half in (`readPrivate`) and hands the
  plaintext to encrypt back out (`publish.privatePlaintext`, with `content`
  null). An opaque half is carried byte for byte; an empty one is `''`.
- **`plaintextBytes` counts with TextEncoder**, not Buffer.

**The deal with Chad**: anything changed here that the vectors do not cover is
a change to the spec, and it goes upstream as an issue or PR before it ships.
Re-vendoring is copying the two files, bumping the SHA in `PROVENANCE` and
running the test; a new vector going red is the spec moving under us.

## The Writer

`favorites-sync.js` (step three, 2026-09-08) is the cycle the spec describes,
with each side effect injected so the test drives the shipped code against
scripted relays, a stand-in codec and a real key:

1. **Read**, through the reader; a degraded read ends the cycle with nothing
   published and nothing recorded.
2. **Open the private half** with NIP-44 through the widget's signer
   (`LBLogin.getNDK().signer`, the same path the NWC secret uses), never
   NIP-04. A signer without NIP-44 carries the bytes and cannot write into
   that half; the cycle says so (`no-nip44`).
3. **Adopt both halves.** OnlyBoosts has no library of its own, so what it
   renders is the shared list and it claims what it renders (rule 2). Every
   cycle therefore opens with a HYDRATE pass: adopt the list and let `plan`
   record the claims when the bytes already agree. Without it, unfavoriting
   an entry another app wrote is read as "another app's, carry it" on first
   contact and silently does not stick. The private half is adopted beside
   the public one for the same reason; the merge's own `parse` reads the
   public tags only.
4. **Ask only when the list cannot answer.** A list with no `visibility` tag
   that holds entries in both halves, or a `content` this signer cannot open,
   is `needs-mode`; the caller prompts Public or Private and calls again with
   `userChose`. **An empty, untagged list is public by the spec's rule** (its
   #47, vector 16, adopted here 2026-10-03, Reed's call): the first favorite
   publishes into the tags, writes no `visibility` tag and stores no choice,
   so a new member's first heart just works and the Public/Private switch
   waits in the account menu. The dialog asked on every first favorite from
   2026-09-08 until then, on the spec's earlier "no default" rule.
5. **Merge** through `plan`, **encrypt** the returned plaintext when the
   publish needs the private half, **sign** through `LBLogin.signEvent`, and
   refuse an event the signer returns under another key.
6. **Publish** on raw sockets to nos.lol, damus, primal, ditto and snort
   plus the member's NIP-65 write relays (read off their kind 10002), one OK
   per relay. One `OK true` is landing; the baseline is
   recorded then and only then.

**Issue #37, found by the writer's test and fixed upstream the same day.**
In the two whole-list-move branches of `plan` (going private, and a licensed
private → public move) the reference merged the active half with `adoptAll`,
which kept every entry read whatever the baseline said, so **a removal from a
private list never propagated**. Chad confirmed it, and found a third case one
level down that our first patch had left open: the *moving* merge was handed
an empty local set, so an entry unfavorited in the other half rode the move
across, permanently. PR #38 (commit 0fc52c4) fixes both sites, adds vector 29
for all three cases, and writes the rule into §3 of the spec: a move between
halves is a merge, not a copy. The module here is lifted from that commit, so
there is no local departure any more; `test-favorites-merge.mjs` keeps the
first two cases as a regression beside the vectors.

**The same day, main moved three more times, and this site did not follow
until 2026-10-03.** #40 fixed three defects on the claim-back path (a
whole-list move claimed back an entry the member no longer held, and a
carried claim outlived its entry, so a removal made in the other half could
resurrect; vector 29 was rewritten and vector 31 added), #47 made an empty
untagged list public by rule and pruned an emptied `medium` run from the
private half (vectors 16 and 30: our module encrypted `[["medium","podcast"]]`
where the other apps wrote `''`, which they then read as a private half), and
#49 fixed the `visibility` tag's position (vector 21, which already passed).
Against the 31 vectors the shipped module failed 16, 29, 30 and 31. The
reference's diff (206 lines, 23 of 27 hunks code, the four rejects prose)
applied cleanly over the two adaptations; the module is now at ca652a9 and
all 31 pass. **Vendoring from a PR branch is how this slipped**: the
re-vendor rule in `PROVENANCE` is unchanged, but the SHA to take is main's.

## The Heart

**⚠️ A HEART ON A SINGLE SAVES THE SONG, SINCE 2026-12-19** (Reed: "Should
hearting a single save the song or the album? Song."; branch `songs-first`,
phase two). A single is a music feed of one track (`podcasts.track_count = 1`,
OB-back's count; NULL is unread, never a single). Its `/show` hero heart is
the song's, `data-fav="episode"` with `data-fav-single`, and writes
`["i", "podcast:guid:F", "podcast:item:guid:X"]`, the shape BMB writes for a
hearted track (its SINGLES tab). The song is the one row `episodes` holds for
the feed; with no row, or more rows than the count says, the hero keeps the
album's heart. Before that day a single was hearted as its album, and **a
stored favorite is never rewritten**, so `keysFor` gives the button two keys:

- **Read:** filled when the list holds the song OR the album.
- **Add:** writes the song alone.
- **Remove:** takes off exactly what the list holds of the two (`changesFor`),
  both in one publish when both are there, and nothing else.

A one-key button asks exactly what it asked before (`changeFor`, one change,
not a batch). Not single-aware yet: the song's own `/episode` heart (the song
key alone) and every album card (the album key alone; a card carries no item
guid). A member who hearted the album on a card and the song on the hero
holds both entries, which is two favorites, never a lost one. OnlyBoosts
Radio copies this rule.

**⚠️ A PODCAST SHOW IS FOLLOWED, EVERYTHING ELSE IS FAVORITED, SINCE
2026-11-07.** *Reed's call.* The show-level button on the podcast side
(declared `podcast`, `video`, or no medium at all: the Shows feed's partition
rule) reads **Follow / Following** with a plus that becomes a check, the
podcast-app convention (Apple Podcasts: a circled plus → check; Pocket Casts:
"+ Subscribe" → check; Spotify, X and Instagram use a text pill with no
icon). Podcast episodes, albums, songs and artists keep **Favorite /
Favorited** with the heart. `wordsFor(kind, medium)` in `favorite-button.js`
is the rule, `isFollow(btn)` reads it off a rendered button for
favorites-ui.js's toasts ("Following this podcast" / "Unfollowed"), and the
pill carries `.ob-fav-pill--follow`. **Wording and glyph only**: the event is
Chad's kind 10333 byte for byte, `changeFor` is untouched, and the other apps
see a feed favorite. The list's name on the site is **Follows and Favorites**
(the account menu's row, the public/private dialog). **On `/booster` the
section is THREE DRAWERS since 2026-11-08** (Reed's call: "I don't want to
see my favorite podcast episodes in the same list as my favorite songs"):
**Podcasts You Follow** (the owner's Import / Export OPML band, since an
OPML is podcast subscriptions and nothing else), **Favorite Podcast
Episodes**, and **Favorite Music**, which keeps the grouped shape (Artists,
Albums, Songs under their headings) and the Show menu. `DRAWERS` in
`favorites-section.js` is the table and the Function ships one `<details
data-fav-drawer>` per row; the `shows` group key keeps its name.

`favorite-button.js` is chrome on the boost-button.js pattern: two-sided and
dependency-free, because the two cards and the /show and /episode Functions
render it at the edge and a card rebuilt in the browser must match byte for
byte. An outline pill where the boost pill is solid (two filled brand
controls on one line would read as one action twice, and Boost is the
primary), the word Favorite, the heart filling when on. It carries full
NIP-73 identifiers on the element (`data-fav-id`, `data-fav-item`) and the
feed's declared medium when the surface knows it, never a default.

**It ships `hidden` and favorites-ui.js reveals it for a signed-in member
only**, reading the session pubkey the way follow-set.js does, so painting
hearts on a cold page loads no widget. The widget comes in on the first click,
through the nav's own loader, because signing needs it. The private half is
opened only once the widget is present, so a member with a private list sees
outlines until their first click on the page.

Surfaces, 2026-09-08:

| Surface | Heart | Written by |
|---|---|---|
| Shows / Albums cards | show | `show-card.js`, ahead of the boost pill on the Nostr Stats line |
| `/show` hero | show, as a `.btn` in `.show-actions` | `functions/show/[guid].js` |
| `/show` community rows | show | the same Function, ahead of the row's boost pill |
| Episodes / Songs cards, `/episode` and `/booster` cards | episode | `episode-card.js`, on the stats line and in the compact rail |
| `/episode` hero | episode | `functions/episode/[guid].js` |
| Artists cards | artist | `publisher-card.js`, alone at the right end of the stats line (no boost pill there) |
| `/artist` hero and its community rows | artist | `functions/artist/[guid].js` |
| Playlists cards (`/music/playlists`) | show, medium `musicL`, only where Podcast Index holds the playlist | `playlist-card.js`, ahead of the Boost pill |
| `/playlist` hero | show, medium `musicL`, as a `.btn` in `.show-actions`, same condition | `functions/playlist/[guid].js` |
| `/booster#playlists` rows | show, medium `musicL`, same condition | `playlist-row.js#playlistRowHtml` |

**Episode hearts are revealed like show hearts since 2026-10-03**, when the
migration gate (`ITEMS_ALLOWED`, false from 2026-09-08) came out of
favorites-ui.js; see **The Migration Gate, Lifted** above. The catalogue
drawer's un-indexed rows still have no heart: they are built by
`episode-catalogue.js` from Podcast Index on open, and a heart there is a
follow-up rather than a gate. An episode whose show the collector never
identified has no feed guid on its heart (`episode-card.js#realShowGuid`) and
cannot be favorited, which is the spec's own rule: without the feed, an item
is unresolvable by every app.

**A degraded read retries itself since 2026-10-03** (BMB's #430, on Reed's
ask). The read's guard is right and stays: an untrusted read keeps what is on
the device, paints the hearts unknown, and publishes nothing. But it was the
one reader on the page with no way back: on a phone every launch is a cold
page load against a radio that is not up yet, so the first read failed at
t=0 and the member saw unknown hearts for the life of the page or until they
pressed one. favorites-ui.js now re-asks on a ladder of three rungs (2, 8 and
20 seconds) armed when a read ends untrusted, and from the first rung again
when the page comes back (`online`, `focus`, the document turning visible).
Only a trusted read resets the budget; a retry's own pass going through
`loading` must not, or it is a retry storm (BMB measured two reads every four
seconds). The retry repeats the read that failed with the same options, so a
read that was going to open the private half still does, and a timer never
loads the widget on its own.

**A favorite on a list that cannot say which half it lives in asks Public or
Private** in a small dialog of the controller's own (`.ob-fav-ask`): no
`visibility` tag, and entries in both halves or a `content` this signer
cannot open. The answer is stored per pubkey and offered again in the account
menu (step six). An empty list never asks (public by rule, 2026-10-03). Every
outcome that is not a quiet success is a toast; a degraded read or a publish
no relay accepted changes nothing and says so.

### The First Button Starts The Read

`favorites-ui.js` reads the list lazily, when a page has a heart to paint.
On `/booster` the only buttons are the rows' own, made after the section has
read the list, so the first paint of such a button has to START the read;
until 2026-11-08 the signed-in gate came first, and a button that arrived
before any read was hidden with no read ever asked for. The owner's Follow
buttons stayed hidden on Reed's phone (a desktop passed on timing). `paint`
now asks for the read before it reads the gate.

### A Playlist Favorite

*2026-12-19, round three of playlists (`docs/playlists.md`).* Reed: "Favoriting a playlist ... if he has that in Boost Me Bitch, we should have it." Boost Me Bitch writes it as an ordinary **feed favorite in a `musicL` run**: `["medium","musicL"]` then `["i","podcast:guid:<playlist guid>"]`, and offers it only for a playlist Podcast Index holds, since another app can resolve only a feed Podcast Index knows. This site does the same.

- **The heart** is `favoriteButtonHtml({ kind: 'show', guid, medium: 'musicL' })`, on the Playlists card and the `/playlist` hero, only where `playlists.in_pi = 1` (OB-back's column: 1 held, 0 not, NULL never asked; NULL and a D1 without the column both mean no heart). It ships `hidden` and is revealed for a signed-in member, as every heart; a card painted after load is painted by the controller's observer.
- **It says Favorite, never Follow**: `wordsFor` treats `musicL` as music (case-folded for the words alone). A podcast show is still followed.
- **⚠️ The medium is never rewritten.** The heart hands the writer `musicL` exactly, and the `/booster` section keeps that spelling on its rows: `mediumOf` folds case for the heading, and a folded `musicl` handed back to the writer would open a second run beside Boost Me Bitch's `musicL`. The vendored merge is untouched and carries the entry as it carries any feed entry; `test-favorites-sync.mjs` holds a Boost Me Bitch-shaped list (podcast, `musicL` and `music` runs) through a public merge, a playlist added into the existing run and removed, a private merge, and a Put back byte for byte.
- **On `/booster`**, Favorite Music gains a **Playlists** group beside Artists, Albums and Songs (the charts' order), and the Show menu an entry for it. `/api/v1/favorites/resolve` names a playlist from our `playlists` table (title, image, `medium: musicL`, `href: /playlist/<guid>`) before Podcast Index is asked.
- **A playlist is not a subscription.** OPML export (a podcast app's follow list) skips a `musicL` entry. The Latest and recommendation rails seed by feed guid, and a playlist's guid holds no episodes, so it adds nothing there.

## The Section On `/booster`

`#favorites` (a frozen id, like every section id on the detail pages) sits
between Episodes and Boosts. The Function ships the shell hidden and
`favorites-section.js` fills it: the list read through the reader (the
private half too when the viewer is the member and the widget is loaded),
every guid resolved through **`POST /api/v1/favorites/resolve`**, and the
rows grouped by the RESOLVED medium into the site's words — Shows, Episodes,
Albums, Songs, and Artists when the list carries any — and dealt into the
three drawers (Podcasts You Follow; Favorite Podcast Episodes; Favorite
Music, the three music groups under their headings) since 2026-11-08. The lookup wins over the
list's hint, the spec's rule, and a feed with no known medium files on the
podcast side, the Shows feed's rule. Rows are on the community-row vocabulary
(`.cs-row`), link to the page here or to BoostMeBitch when there is none (the
podroll tiles' rule for a show we have no page for), and for the owner carry
the Favorite heart, painted and handled by favorites-ui.js, so a list can be
pruned from the page that shows it. A visitor to a member with an empty list
sees no section; the owner sees a line inviting the first favorite, or one
saying the list is private and the signer cannot open it.

**The drawer sits directly under the Nostr Boost Stats tiles, normally
closed, and is on screen from the first paint** (Reed, 2026-09-09): a relay
read takes seconds and a drawer that appears late reads as a page changing
under the reader, so the Function renders it with a "Loading favorites from
Nostr…" foot and the module only ever changes the foot — "No favorites yet",
"keeps their favorites private", or a couldn't-reach line, never a vanished
section. It carries a dropdown on the sort pill's chrome:
All, Shows, Episodes, Artists, Albums, Songs. All is the default so a member
whose favorites are all songs does not open on an empty Shows view; a pick
filters the groups on screen and says so when the pick has nothing.

**Per-entry public/private is tabled** (Reed, 2026-09-09). Reed's model is
NIP-51 bookmarks, where each entry chooses its half; the spec settled on one
mode for the whole list after measuring a mixed list (13 of 449 entries left
public by an app that could only move its own). Reed will take it up with
Chad before anything goes to GitHub; until then the site ships to the spec,
and the account menu's Public/Private row stays as the list's mode switch.

**The resolver is bounded on both sides.** The index side is one bound JSON
array unrolled by `json_each` per table (the follows endpoint's pattern); the
Podcast Index side is the catalogue layer's batch lookup since 2026-12-11:
shows 25 to a call, 4 calls at a time, every answer kept a day in the colo's
cache, and at most 40 episode lookups a request (episodes have no batch). It
replaced a budget of eight lookups a request spent first come, cached or not,
which named the same eight shows on every load and never the rest (Adam's
follows, 2026-12-10). Every row links a page here, a show nobody has boosted
included (docs/detail-pages.md, Pages From Podcast Index). An item is resolved as the
PAIR: the same item guid under another feed is not this favorite. A guid
nobody can name is absent from the answer and the row renders the guid,
because it is still somebody's favorite.

## The Account Menu

Two rows in the widget's identity dropdown (`IdentityDropdown.jsx`), not a
settings page (Reed, 2026-09-06). The pill at the top links to the member's
own `/booster` page, where their boosts and favorites are. **Dark mode**
presses the nav's own toggle button so `nav.js` keeps ownership of the
attribute, the storage write and the cross-tab sync. **Favorites: Public /
Private** goes through `window.OBFavorites`, the API `favorites-ui.js`
exposes for exactly this, because the widget is a React bundle that cannot
import a site module. A change there is a whole-list move on the relays and
runs the same publish cycle a heart does, with `userChose` set, since the spec
lets only a choice flip a list's half; a standing setting that disagrees with
the list is never acted on. On anything but success the stored choice is put
back. `getMode()` answers from the stored choice, else from the list itself
(its `visibility` tag, or the half that holds entries), else "not chosen".

**The settings follow the account** (Reed's ask, 2026-09-09: the wallet comes
back on its own after a login, so these should too). `account-settings.js`
keeps them in a NIP-78 event, kind 30078, `d` = `onlyboosts:settings`,
content NIP-44 encrypted to the member's own key: `{ theme, favoritesMode,
boostAmounts, updatedAt }`, plus whatever another client keeps there. The same pattern BoostMeBitch uses for its own preferences
(`lib/nostr/settings-backup.ts`, `d` = `boostmebitch:settings`). Pushed,
debounced, when a theme is chosen in the account menu (`ob:theme-change`) or the favorites mode chosen,
signed in with a NIP-44 signer; pulled on login and applied only when the
relay copy's `updatedAt` is later than this device's own last change, the
theme through the nav's own toggle. The favorites mode on the event is the
member's stored CHOICE, never something that flips a list on its own. A
signer without NIP-44 keeps the settings on the device, silently.

**The event is shared with the OnlyBoosts app since 2026-12-12** (agreed with
OB-app). Keys both clients read sit at the top level, `boostAmounts` first
(the boost window's presets, `assets/js/boost-amounts.js`); a key one client
keeps for itself goes under `web` or `app`. **This site never writes what it
has not read**: a push reads the newest copy first, waiting for every relay
before it believes there is none (`waitWhenEmpty`), carries every key it does
not know, and publishes nothing over a copy it could not read or open; until
then it wrote its own three fields and would have erased the app's on every
theme toggle. **Per key, the device that changed it wins**: each device
remembers which settings it changed since its last landed push
(`ob-settings-dirty:<pubkey>`), takes those from itself and every other known
key from the newest copy, then brings that copy's values down. **A login
never signs** (a signer app asks each time, and nothing on a page load may
ask): it reads, takes the copy's values for the keys not changed here, and
leaves the changed ones for the member's next press; the boost window's
Save pushes at once. The widget's gate (`isOwnSettingsPlaintext`) opens a
plaintext of `theme`, `favoritesMode`, `updatedAt`, `boostAmounts`, `web` and
`app` only, refuses one carrying a wallet connection or a secret key
anywhere, and caps it at 8 KB; **nothing secret ever goes in this event**.
**⚠️ A NEW TOP-LEVEL KEY NEEDS THE SITE FIRST**: a key outside that list makes
the gate refuse the whole event, and this site then neither reads nor writes
the account's settings until a deploy widens it. Another client's own
settings go under its `web` or `app` object, which the gate lets through.

**The controller is loaded on every page by `nav.js`**, through a dynamic
import at the end of its IIFE, lazily: a page with no hearts pays for the
module and makes no relay read, and the menu's rows have their API anywhere
the nav is. The two page-level imports it had on 2026-09-08 came out.

## Relays

Measured 2026-09-06 against Chad's own list (read-only): `relay.fountain.fm`
**refuses** the kind ("kinds not supported"); `nos.lol` and `relay.damus.io`
held the current event; `relay.ditto.pub` a copy 19 hours stale;
`relay.mostr.pub` a three-day-old copy from when the list was private, with
**zero public tags** (read alone it is an empty list); `relay.wavlake.com`
three weeks stale; `relay.primal.net`, `relay.snort.social` and
`theforest.nostr1.com` nothing, though both apps publish to primal.

**The reader (`favorites-read.js`, step two, 2026-09-08)** reads nos.lol,
damus, ditto and mostr (mostr left on 2026-12-05: it 301s every connection to
ditto, since at least 2026-11-22) plus the member's NIP-65 write relays through
`extraRelays`, one raw socket each, and counts for itself: a relay is
*reached* when its socket opened and has *answered* when it sent EOSE inside
the window (6s). Until 2026-10-30 the read was trusted only when **every reached relay answered
and at least two did**; a relay that never connected is out of both counts, so
a dead default does not degrade every read forever, and a relay that connected
and hung is a genuine unknown, so it does. A CLOSED (fountain's "kinds not
supported") is a refusal and is excluded rather than counted as evidence of an
empty list. Only an event of the right kind, by the right pubkey, with a
verifying signature counts; newest `created_at` wins and a tie goes to the
lowest id. An untrusted read hands the merge `null`, which is not an empty
list; a trusted read with nothing held is `{tags: [], content: ''}`. BMB's
`read-trust.ts` is the rule this restates, with the two-answer floor added
because mostr alone would have been "event in hand". The test drives the
shipped module against scripted sockets; the live smoke on 2026-09-08 read
Chad's list from five relays in under a second, with primal now holding the
current copy too.

**Damus left the read set on 2026-10-30.** It opened the socket and answered
nothing, to any REQ, so by the rule above every read was untrusted after the
full six seconds: the hearts painted unknown and a click changed nothing, or
took the second try (Reed's report: "I have to click it twice", "20+
seconds"). Measured against Reed's own list the same day: untrusted at 6.0s
with damus `hung`, trusted at 0.6s without it. It stays a publish target, and
**a publish now returns 1.5s after the first `OK true`** (`PUBLISH_GRACE_MS`)
instead of waiting out a hung relay's eight seconds; a straggler is reported
`pending` and its socket finishes on its own timer.

**The rule became a quorum on 2026-10-30** (Reed's call, the same day):
a read is trusted once two relays have answered, and the rest get
`QUORUM_GRACE_MS` (1.5s) to answer too, a newer copy among them still
winning; a relay still silent then counts as hung and no longer degrades the
read. The cost Reed accepted: an edit made in another app that reached ONLY
the silent relay is not seen, and the next click here writes over it, which
the several-relay publishing every app does makes rare. Measured against
Reed's list with damus added back as a test: trusted in 2.1s, damus `hung`.
Damus stays out of the read set anyway (it would cost every read the grace).

**Publish** (step three) goes to nos.lol, damus, primal, ditto and snort
plus the NIP-65 write relays. **Snort joined on 2026-10-03**: it is one of
StableKraft's five defaults (nos.lol, snort, primal, theforest, damus, plus
the member's own), it answered a kind-10333 REQ with EOSE that day, and it
held Reed's list after his first publish from the branch. A publish target
only, on the same reasoning as primal below; deliberately not in the read
set, where (until the quorum of 2026-10-30) every reached relay had to
answer before a read was trusted.
**Theforest (`theforest.nostr1.com`), the fifth, was added and dropped the
same day** (Reed's call): it answers a read but held nothing after the
publish, a members-only relay refusing the write, so the socket bought
nothing. A StableKraft member who is also a theforest member could still be
served a stale copy from it; nothing this site can do reaches that. **Primal joined both sets on 2026-09-08, after Reed's
first live test**: two shows favorited from the feed reached BoostMeBitch, a
show favorited from `/show` did not until it was unfavorited and re-favorited.
BMB reads damus, primal, nos.lol and fountain, takes the newest copy it hears,
and stops listening 1.5 seconds after the first event arrives; primal held a
copy we had never written to, so whenever primal answered first the stale copy
won and our favorite was invisible there. The rule that falls out: **every
relay another app reads that accepts the kind is in our publish set**, or a
stale copy is waiting to win a race. Fountain refuses the kind and stays out.

**`relay.onlyboosts.social`, OnlyBoosts' own relay, joined the publish set on
2026-12-13 and is in no read set.** It keeps a copy of the list and of
`onlyboosts:settings`, and nothing reads either there yet (not this site, BMB,
StableKraft or OnlyBoosts Radio). It answers in about 200ms, so as an ordinary
member its OK would land nearly every publish and start the grace period
before the relays that are read had answered; a list only it held would then
read back as shrunk. So **its OK alone does not land a publish**
(`UNREAD_RELAYS` in `favorites-sync.js`): it is reported, its socket is kept,
and every outcome is what it was without it. It joins a read set only once a
reader reads it, measured; empty and fast, it would be one of the two answers
a read trusts while holding nothing.
Chad's own set includes fountain and he reports it fine; his apps have a local
library to fall back on and this site does not.

The two shows favorited from the feed most likely won the same race by timing
rather than by surface; nothing in the code differs between the two surfaces
beyond the markup.

## Decisions Standing From The 2026-09-06 Session

- Favorites live on `/booster/<npub>` as a `#favorites` section, client
  rendered: the list is on relays, not D1, and ciphertext cannot be opened at
  the edge. A written exception to the rendering rule.
- **No boosts, no page, no member.** Reed's call. A member with favorites and
  no boosts has no `/booster` page and that is not changing.
- The word is **Favorite**, the glyph is a **heart**, matching both apps. The
  boost note's reaction bar already uses `♥`/`♡` for Like; the two never
  share a row and the word carries the difference.
- Settings rows in the existing identity dropdown (dark mode, Public/Private),
  not a settings page. First favorite on an untagged, empty list prompted
  Public or Private while the spec allowed no default; **the spec gained a
  public default on 2026-09-08 (#47) and this site follows it since
  2026-10-03**, Reed's call, so the dialog is reserved for a list that
  genuinely cannot say.
- Foreign entries the index cannot resolve go through a bounded Podcast Index
  lookup on `_shared/podcast-index.js#piGet` and link to BMB, the way podroll
  tiles already do for a show with no page here.
- Signed out gets nothing. The bot cannot hold favorites.
- A signer without NIP-44 is read-and-carry only, with a line on screen. The
  NIP-04 fallback in `selfEncrypt.js` is forbidden here.

## OPML Import And Export

Built 2026-11-07 (Reed's ask, after BoostMeBitch shipped the same in #508 and
#518; Chad's rules are lifted whole). OPML is the subscription list every
podcast app writes and reads; here a subscription is a followed podcast, or
a favorited album when the file lists a music feed, so an import adds feed
entries to the kind 10333 list and an export writes them out. Episodes and
songs have no place in the format.

**The rules are one dependency-free module, `assets/js/opml.js`**, served to
the browser, inlined into the link-fetching Function and run as shipped by
`test-opml.mjs`: the reader (`parseOpml`, a quote-honouring scanner rather
than DOMParser, so one copy serves both sides and a stray `&` in a title
does not lose the list), what may leave the device (`planOpmlImport`,
`opmlLinkVerdict`), what each lookup answer means (`sortOpmlAnswers`) and
the bytes an export writes (`buildOpml`).

- **⚠️ AN IMPORT ADDS AND NEVER REMOVES** (Reed's rule). The review shows what
  will be added, what is already on the list, what Podcast Index does not
  hold, and what could not be asked; nothing is written before the press,
  and the press is ONE publish: `syncFavorites` takes an array of changes
  since the same day and applies them in order into one event.
- **⚠️ A PRIVATE FEED ADDRESS IS A CREDENTIAL AND NEVER LEAVES THE DEVICE.**
  Patreon, Supercast, Supporting Cast, Memberful and Glow hosts, a `/private/`
  path, userinfo, and a query parameter named like a key (`auth`, `key`,
  `token`, `sig`, `session`…) are planned out before the first request and
  shown by host only. The resolve endpoint applies the same test again and
  never binds or sends such an address, because a route must not depend on
  who is calling it. A pasted link gets the same two tests before it is
  sent to the link route; no `https://` is guessed for a bare paste, so a
  pasted secret key is not turned into a hostname.
- **The lookup is `POST /api/v1/feeds/resolve { urls }`**: D1's
  `podcasts.feed_url` on the address's spellings (either scheme, with or
  without the trailing slash) first, then Podcast Index `podcasts/byfeedurl`
  for the rest, `PI_MAX` a request, a few at a time. Reed's own Fountain
  export measured 71 feeds: 55 matched the index by feed URL, 3 more are
  shows the index holds under a different URL, 13 unknown; that is why PI
  is the authority and the index the fast path. **⚠️ THREE STATES**: a row,
  `null` (both sides answered: no such feed), or ABSENT (not asked, or the
  ask failed). The browser asks again for the absent and never calls one
  "not found". `no-store`, since a subscription list is personal.
- **A pasted link is read by `POST /api/v1/opml/link { url }`**, on the
  server because most hosts send no CORS header: POST not `?url=`, no-store,
  an IP literal or a local name refused outright, 8 seconds, 16MB streamed,
  and ONLY OUTLINES COME BACK, never the body, so it is not a proxy.
- **⚠️ A VISITOR WITH NO NOSTR ACCOUNT CAN IMPORT.** Reed's call: the
  recommendations are the carrot, and a subscription list is enough to seed
  them. The list lives in that browser alone (`ob_local_follows`, rows the
  resolve endpoint answered), durable across sessions, is what
  `OBFavorites.feeds()` reports and `ob:favorites-read` carries (`local:
  true`) while signed out, and seeds the two Recommended rails and the
  Because rails on the homepage through the endpoint's favorites-only form;
  the follows rails stay locked. The panel's manage view removes one,
  forgets all, or exports. On the first trusted read after a login the
  controller offers the list for saving to the Nostr list (one publish),
  then clears it; "Later" asks again next page. Hearts stay hidden signed
  out, as before.
- **Three doors**: the homepage's one signed-out carrot rail ("Log in or
  import your OPML for personalized recommendations"; the two Recommended
  rails' own locked cards carried the door for a day, until the four
  personal rails became one for a signed-out visitor on 2026-11-08), the
  account menu's Podcast list row (Import / Export),
  and the owner's Import OPML / Export OPML on `/booster`'s Follows and
  Favorites band, shown over an empty list too. The panel itself is
  `assets/js/opml-import.js`, loaded on first use.
- **The export** is every feed entry on the list, named and addressed
  through `/api/v1/favorites/resolve` (whose rows carry `feed` since the same
  day) or the local list, written as OPML 2.0 with every value escaped (an
  unescaped `&` is a document the next app rejects whole), downloaded as a
  `data:` URL (the CSP admits no `blob:`), named
  `onlyboosts-podcasts-<date>.opml`. A feed the index has no address for is
  counted and left out.

## Everyone's Public Lists In D1

Since 2026-12-24 the collector reads every author's kind 10333 from the six
`PUBLISH_RELAYS`, about hourly, and keeps the public `i` tags of each author's
newest list in D1 `favorites` (pubkey, feed_guid, item_guid, list_created_at).
It is the data behind the "Most Favorited" rails; who counts is the site's
query (Reed, 2026-12-24: only people who have boosted). The private half is
never read. A relay that fails to answer removes nothing; only a newer list
replaces an author's rows. Exclusions and guid aliases are applied on the way
to D1. The rules and the parse are in the docstring of
`bots/global-boost-scan/favorites.py`; `FAVORITES_RELAYS` there and
`PUBLISH_RELAYS` in `assets/js/favorites-sync.js` change together.

## Most Favorited Songs

**A homepage rail and `GET /api/v1/discover/most-favorited`** (Reed's idea,
raised by OnlyBoosts Radio; built 2026-12-24): the songs on the most members'
favorites lists. The rule is `functions/_shared/most-favorited.js`; the rail
and the endpoint read the same rows.

- **The lists are the collector's `favorites` table** (OB-back, 2026-12-24):
  each author's newest kind 10333 from the six publish relays, its **public
  entries only**. The private half is encrypted to its owner and never read,
  so a private favorite never counts and never shows. Excluded boosters, shows
  and episodes are left out on the way in; an aliased feed is written as the
  show it became. A feed favorite (item `''`) is not a song.
- **Only members who have boosted count** (Reed, 2026-12-24: "Only count people
  who have boosted"). A favorite costs nothing, so a pile of fresh keys could
  push a song; a boost costs sats. The same rule dropped an account that had
  never boosted and carried a near-copy of another member's 250-entry list.
- **Two boosters' lists at least** (`FAVORITES_MIN`), so the rail is never one
  person's taste. Measured 2026-12-24: 44 public lists on the relays, 33 with
  public entries, 24 by boosters; 47 songs reached two, the top song four.
- **Songs the index holds, music only**: a tile needs a title, and 45 of the
  48 qualifying songs were in `episodes` that day. Ordered by favorites, then
  the song's boosters, then its sats. The figure is a count of people, not of
  entries: one person who lists a song in both the feed and the older
  feed-less form counts once.
- The endpoint answers `/api/v1/episodes`'s record plus `favorites`, edge-cached
  ten minutes; the collector refreshes the lists about hourly. A D1 without the
  table answers an empty rail rather than failing the homepage's cache.
- **The whole list is `/discover/most-favorited`** (Reed, 2026-12-24: "it might
  be cool to have a see all page"), to 100 songs, and the endpoint answers the
  same 100 by default, so the app's list holds the deeper songs too. It is the
  one `/discover` page of rows rather than show cards: a song list on this site
  is the playlist page's and `/search`'s row (`result-row.js#episodeRowHtml`),
  each saying "Favorited by N boosters". The rail heading, both of the nav's
  Music lists, the sitemap, the `/discover` index and `/about#recommendations`
  name it.

## What Is Next

1. ~~The relay reader~~ built 2026-09-08.
2. ~~The writer~~ built 2026-09-08.
3. ~~The heart~~ built 2026-09-08, show surfaces live; episode surfaces
   revealed 2026-10-03 when the gate lifted.
4. ~~The `#favorites` section~~ built 2026-09-08.
5. ~~The dropdown rows~~ built 2026-09-08.
6. Per-entry public/private (NIP-51 bookmarks' model): tabled 2026-09-09
   pending Reed's conversation with Chad; a spec change, not a site change.
7. Later, and the real reason to do it: the collector indexes public lists and
   "favorited by N members" becomes a show stat or chart component.
9. ~~OPML import and export~~ built 2026-11-07; the section above.
8. ~~The list as recommendation seeds~~ built 2026-11-07 (Reed's report that
   a followed show stayed recommended): `favorites-ui.js` keeps the list's
   feed guids (`feedGuidsOf`: feed entries and the feed of each item entry,
   artists out), fires `ob:favorites-read` on `window` after every read, and
   exposes `OBFavorites.feeds()` / `ensureRead()`; `discover.js` asks
   `/api/v1/recommend` again with them, and on `/booster` the section's
   `onEntries` hands them to `booster-page.js`, which repaints the rails with
   the two-sided `recommend-rails.js`. A seed is never recommended, so the
   heart takes a show off the rails. The event fires trusted or not, with an
   empty list when untrusted, so a listener can tell no list from no read.
   **⚠️ The guids are BARE**, the form D1 stores: a feed entry's `id` is the
   whole `podcast:guid:` identifier and `feedGuidsOf` strips it through the
   merge module's `feedGuidOf`. The first paint sent the identifier, nothing
   matched a seed, and Reed saw three followed shows still recommended the
   same day; `test-discover-home.mjs` runs the shipped function.

## A Button In Flight Keeps Its Word

A click reads the list again before it decides add or remove, and that read's first `paintAll` painted every button from the list, the pressed one included, so "Saving…" became "Follow" again for as long as the relays took (Reed, 2026-11-08: a press that looked ignored for twenty seconds). `paint` in `favorites-ui.js` leaves an `is-busy` button alone; `setBusy(btn, false)` repaints it when the cycle ends. The pill pulses while busy. A list with no private content counts as opened on the first read, so a new member's click no longer re-reads the list before writing.

## Protecting The List

**Losing a member's list is the worst outcome this site can cause** (Reed,
2026-12-05: "if I lose my favorites list, I lose my entire music library").
On 2026-11-18 BoostMeBitch published a 2-entry list over Reed's 81 after a
read that timed out (its #600, fixed in #601). Relays keep only the newest
version of a replaceable event. `relay.ditto.pub` keeps the 20 newest versions
per list, which was about one week of Reed's edits when measured on
2026-12-05, so the November list was already gone from it. The guards below
follow Amethyst's `BackupConflictGuard`, Nostur's `FollowingGuardian`, Wisp's
empty-list guard (its #309) and applesauce's timestamp rule. The header of
`favorites-sync.js` is the specification; `test-favorites-sync.mjs` and
`test-favorites-read.mjs` prove each guard by failing when it is removed, and
the cases marked `[review]` reproduce what the Coordinator's reviews found.

**These guards only ever refuse; the one way an older list is published is
the card's Put back (item 7).** A one-press Restore that merged the earlier
list with everything since was built on 2026-12-05 and went through three
review rounds, each finding new holes around private halves and mode
switches. On the Coordinator's recommendation Reed split it out that day: the
refusing guards shipped, and that Restore waits on its own branch,
`favorites-restore`. On 2026-12-10 another app published 2 over Reed's 104;
the card saved him, but its file had nowhere to go on this site, so Put back
was built narrow enough to leave the private halves alone. **The rule from
round 2 stands: where something cannot be counted or opened, nothing is
published.**

1. **The browser's copy.** The newest signed list this browser has read or
   published is kept whole in `localStorage` (`ob-fav-copy:<pubkey>`, with
   its count across both halves, checked again on the way out) and read
   beside the relays, newest first, as NIP-01 orders a replaceable event. A
   relay holding an older list cannot take this browser backwards, and
   "nobody holds a list" is not believed while the copy holds one: the next
   heart publishes the copy with the heart added. The copy moves to a newer
   list only when that list is not a shrink and could be checked, never to a
   list dated more than fifteen minutes ahead, and never down: a publish much
   shorter than a counted copy leaves it, unless the drop is the member's own
   removals in that cycle. A publish that carried a private half nobody here
   opened saves the copy uncounted.
2. **An empty read waits for every relay** (`favorites-read.js`,
   `waitWhenEmpty`, which only `readFavorites` sets). The quorum of 2026-10-30
   still ends a read 1.5 seconds after two relays answer, but only when one
   of them sent a list. When the grace runs out with no list in hand, the read
   keeps waiting until the timeout, so two fast relays that hold nothing
   cannot outrun a slow one that holds the list. The relay list (10002) and
   settings (30078) reads keep the plain quorum.
3. **The shrink and uncheckable checks.** The newest list is compared with the
   earlier versions this read can see, none older than the copy: the newest
   older version (opened if it has a private half, one signer call at most),
   every other older version with no private half or with the same private
   bytes as the newest (free to count, so a fresh browser sees a drop two
   versions back), and the copy. Both halves are
   compared when both can be counted; two
   versions whose private halves are the same bytes compare by their public
   halves; otherwise the read is `uncheckable`. A shrink is BoostMeBitch's
   threshold (#601): at least three gone and more than half. Nothing is
   published on top of a shrunk or uncheckable list. The member sees a card
   on the first read that finds a shrink and on any press:
   **Missing Follows and Favorites** (or **Follows and Favorites Changed
   Elsewhere**). Where Put back can run (item 7), the shrink card lists the
   two lists entry by entry and its answers are **Put back N**, **Leave it
   at N**, a **Download the list from <date>** link for each file it can
   offer (item 4), and Not now; otherwise it keeps the plain form, a
   **Download your list from <date>** button for each file, **Keep N** (or
   **Keep this version**), and Not now. Presses
   made while the card is up wait and go through after Keep or Put back. A
   Keep says what it answered (`{ kind: 'shrunk', id, from }` or `{ kind: 'uncheckable', id }`,
   up to six per member in `ob-fav-keeps:<pubkey>`, read fresh and joined
   with this page's own, so another tab's Keep counts and storage that
   refuses a write does not lose one; two keeps of one list both stand, and
   the larger drop answered is what is written back). A shrink Keep clears a drop on that list no
   worse than the one the member saw: a larger drop found later on the same
   list (the page-load card counted 40 public, a working signer finds 230)
   is asked about again. It makes that list the copy, unless a newer copy
   has arrived since the card went up or the list's private half also
   changed unchecked. A list both shrunk and uncheckable says both, one card
   after the other. Every earlier version compared can make a read
   uncheckable, the old public-only ones included: a public list sealed away
   into a private half looks exactly like that. An uncheckable Keep moves the
   copy to the kept list (a known gap, below). (The Coordinator's round 6
   tried holding the copy on an uncheckable Keep, matching keeps by the
   private half's bytes, and exempting old public-only versions; each
   reopened a hole round 5 had closed, and all three were reverted in
   round 7.)
4. **The download.** BoostMeBitch's restore replaces the list with the file,
   so a file is offered only when it **provably holds more favorites than the
   list does now** (`fuller`: by whole counts when both are known, by public
   counts when the private halves are the same bytes, and when only the file
   has a private half, by a strictly larger public count, since that half
   may be empty). More is a count, not the same entries: a file can lack
   favorites added since it was saved, and the card says restoring replaces
   the list. `fuller` is a partial order, so the card offers every
   qualifying version that no other qualifying version provably exceeds (up
   to three), the fullest-looking first and this browser's copy first among
   equals. With none, there is no download and the card says so. Each button
   names its own file's date and count ("5, plus a private part this page
   can't count" when the whole cannot be counted). A version with an
   unopened private half has an unknown size, never its public count. `backupFile`
   writes it as the bare signed event in NIP-01 field order, named `onlyboosts-favorites-<date>-<id8>.json`
   after the list's own date: the format BoostMeBitch's `parseFavoritesBackup`
   accepts (kind 10333, the signed-in key, a verifying signature). It
   publishes nothing. Restoring there replaces the list with the file's.
5. **The pre-sign checks.** Before signing, every entry the read held must still
   be on the list unless the member removed it in this change (`would-drop`),
   and every change must have happened (`not-applied`), compared in both
   halves by the merge's own entry keys, so a NIP-73 hint after an identifier
   or a legacy item rewritten into the three-element form is the same entry;
   an opaque private half must be carried byte for byte. No entry of the
   read's private half reaches the public tags except by the member's own
   Public choice made in that cycle; a stored setting never licenses it,
   because account-settings.js syncs it from any device. A list stated
   public that holds private entries (the site leaves one behind when a list
   is made public from a signer that cannot open its private half) is the
   member's question, **Private Favorites on a Public List**: make the whole
   list private, or make them public too (`mixed-list`); anything else
   (`would-disclose`) is a defect. The answer names the list it was asked
   about (`expectEvent`); if the list changed meanwhile nothing is saved
   (`list-changed`), and the choice is stored and synced only once its
   publish has landed. The older Public/Private question (`needs-mode`) now
   follows the same rule; on main it saved the answer first and could
   publish a list another device had made private meanwhile. An add beside a private half this signer
   did not open is refused (`private-unread`), because it could be an entry
   that half already holds. A change or a mode switch plan() declines is
   never reported as done (`not-applied`, or `too-large` at the size a
   private half can be sealed). Any failure signs nothing and says so.

   **After signing, the signed list must be the planned one, byte for byte**
   (`sign-failed`, reason `signer changed the list`; 2026-12-25). Put back
   always had this check and the main path did not. The Coordinator found the
   hole the same day: the widget signed through an `NDKEvent`, whose tag
   generation ends in NDK's `mergeTags`, and that drops any tag which is a
   prefix of another. A whole album (`["i","podcast:guid:A"]`) beside one of
   its songs (`["i","podcast:guid:A","podcast:item:guid:S"]`) lost the album
   on any heart press, after every check above had passed on the planner's
   tags; 10 of the 44 public lists the collector held that day carried such a
   pair. `LBLogin.signEvent` now signs a 10333 with `skipContentTagging`, so
   NDK leaves the tags alone, and the check means a signer that alters a list
   in any other way publishes nothing. An album lost this way before the fix
   cannot be recovered from the relays, which keep only the newest version.
6. **The signer is bounded.** Every sign, encrypt and decrypt has 60 seconds
   (`SIGNER_TIMEOUT_MS`); a timeout is said as one (`signer-timeout`), never
   as a missing capability or a change elsewhere. The page runs one publish
   at a time, and its queue stops waiting on a cycle 150 seconds after that
   cycle STARTS; the cycle then publishes nothing (`superseded`), checked
   before encrypting, just before and just after signing, and before every
   store write. Once a cycle has signed it tells the queue (`onCommit`), and
   the queue waits for its publish to finish on publishEvent's own bound. An
   opened private half is remembered per member and ciphertext.
7. **Put back** (`restoreFavorites`, Reed, 2026-12-10). On the shrink card
   only, for the first version the card offers (the fullest). The card shows
   both lists entry by entry (`compareLists`), named and with artwork through
   `/api/v1/favorites/resolve`, in three groups, one box each: **Removed**
   (on the earlier version, not on the list now; ticked to come back),
   **New** (on the list now, not on the earlier version; ticked to stay), and
   **Still on your list** (on both; ticked and fixed). Reed asked for it the
   same day, after the first form offered "Put back your list of 6" and
   "Keep 1" without saying what either held. **Put back N** republishes that
   signed version under a new timestamp (`max(now, the list now + 1)`): as it
   was when nothing is unticked, otherwise with the ticked New entries added
   and the unticked Removed ones left off. The button counts what it brings
   back and what the list will hold, and is off when nothing Removed is
   ticked. Nothing is decrypted and nothing is merged beyond the boxes:
   - A tick can only be an entry the newer list holds in its public tags and
     the earlier one lacks (`extrasOf`); an untick only an entry of the
     earlier version the newer list lacks. Boxes change only when the
     earlier version is wholly public, so no public entry lands beside a
     private part. Over an earlier version with a private part, the whole
     version goes back byte for byte, every box is fixed, and the card says
     which entries of the newer list cannot come with it.
   - Over a newer list with a private part of its own (not the earlier
     version's bytes), Put back is not offered (`putBackPlan`), since it
     would drop entries nobody here can see; the card offers the download.
   - On a list set to Private on this device, an earlier version holding
     public entries is not offered and is refused (`restore-mode`): one from
     before the switch would make them public again. The re-read before
     signing is given no decrypt, so Put back never asks the signer to open
     anything (both from the Coordinator's predeploy check, 2026-12-10).
   - The card's focus starts on its heading, never on an answer: it can come
     up on its own at page load, and a key meant for the page must not press
     Put back.
   - The newest list must still be the one the card showed
     (`list-changed`); the earlier version must verify under the member's
     key and be older (`bad-restore`); a tick or an untick the card did not
     offer is refused (`bad-change`).
   - Before signing: every entry of the earlier version but the unticked
     ones is there, every tick is there, nothing else is, and the private
     part is the earlier one's bytes (`would-drop`, `not-applied`). The
     signed event must be the one asked for.
   - Landed, it becomes the copy and the waiting presses go through on it.
     The card stays open and cannot be dismissed while it runs, and says so
     differently once the signer is the hold-up.

**The baseline the change builds on.** The cycle's change pass takes the
hydrate pass's baseline even when the list wants a rewrite (another app's tag
order, a legacy tag), recording it only when the publish lands. Handing it the
stored baseline instead left it claiming entries the read no longer held, and
the merge read an add of one of them as a removal made elsewhere and dropped
it: a heart re-adding an entry another app had removed did nothing.

**The timestamp** is `max(now, newest read + 1)`, so a device whose clock runs
slow cannot sign a list the relays would treat as older than the one they
hold. Past fifteen minutes ahead of the device's clock the publish is refused
(`future-list`), Amethyst's limit.

### Known Gaps

Listed at the Coordinator's proposal after its review rounds (2026-12-05),
for Reed to ship with or not. Production has none of this protection. Three
of these can let a shorter list be published over a longer one; the rest are
refusals with no way out, or cosmetic.

**Can publish over a shorter list:**
- **A slow ratchet.** A list cut by less than half at a time, with a page
  load between each cut (81, 42, 22, 12, 7, 4, 2), moves the copy down each
  time and raises no card. A high-water mark would close it.
- **An uncheckable Keep moves the copy.** When the member keeps a version
  whose private half this signer could not open, that version becomes the
  copy. If it was a wipe, a signer that can open the half later finds
  nothing to compare it with.
- **A two-step drop on a private list, on a fresh browser.** Only the newest
  older version is opened; an older private version with different bytes is
  not counted, so 81 (private), a wipe, then a small edit publishes over the
  wipe (the review's p5: relay a went from 81 to 4).

**Not seen, or refused with no way out:**
- **No download when nothing provably holds more.** A list whose earlier
  versions cannot be shown to hold more than it does gets the card with Keep
  and Not now only.
- **An old public-only version against a sealed half is uncheckable** even
  when nothing was lost (a private half added later looks like a public
  list sealed away). Keep this version is its way out.
- **A signer that never answers a decrypt** gives `signer-timeout` on every
  press, with no card and no download.
- **A private half no signer can open** (another app's NIP-04, a foreign
  half) refuses every add (`private-unread`); removals still work.

**Cosmetic:**
- **The Public/Private answer and the shrink card are asked separately**
  when one press meets both.
- **The publish-time "never down" check** is a backstop the read's own rules
  leave nearly unreachable.
- **The four dialogs repeat their scaffolding**, and the two questions are
  not closed by an account switch; an answer given after one is signed under
  the new key and refused (`sign-failed`), so nothing goes out.

**Considered and declined** (Reed, 2026-12-05): a version-history screen on
`/booster` ("overkill... for something that hopefully never happens"), and an
archive keeping every version of every list on the collector ("I don't want
to commit to that kind of overhead forever"). The earlier list is therefore
the browser's copy, or an older version a relay still holds. **The known
limit:** a list wiped by another app and first noticed on a browser that
never saw the good version, after every relay that held it has moved on,
cannot be recovered from here.

**The other apps, measured 2026-12-05** (BoostMeBitch main `f23ac5bc`,
StableKraft `stablekraft-app` main `5b6e2fa8`): BoostMeBitch reads and
publishes the member's NIP-65 write relays plus damus, primal, nos.lol and
fountain; it requires two empty answers before it creates a list and never
creates one on sign-in, and it confirms a removal of three or more that is
more than half (its Restore does not pass through that confirmation). Its
backup is a manual download. StableKraft reads and publishes only its five
defaults for a signer login (nos.lol, snort, primal, theforest, damus), takes
one empty answer as no list, and pulls then publishes on every page load.
`relay.snort.social` is an in-memory relay (memlay) and held no kind 10333 at
all, and theforest refuses the write, so two of those five always answer
empty. Nothing about this has gone to Chad; Reed will decide whether to raise
it. The spec (`pc20-favorites.md`) is unchanged since `ca652a9`; its
2026-11-29 review notes propose the timestamp rule and NIP-65 relays.

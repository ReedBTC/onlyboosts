# OnlyBoosts — About the Data (source material for the About / FAQ page)

> **Since 2027-01-02 the page is the docs** (`/docs` and `/docs/<page>`; `/about`
> forwards there). This file is still their factual source of record.

> **For the website agent:** this is raw source material, written to be accurate
> and complete — not final page copy. Distill, re-order, and rewrite it into an
> About / FAQ page in the site's voice. It's written to serve two audiences at
> once: Podcasting 2.0 people who may be new to Nostr, and Nostr people who may
> be new to podcast value-for-value. Keep the **What this is NOT** section
> prominent and honest — that candor is the point.

---

## In one sentence

OnlyBoosts is a searchable, near-real-time index of podcast **boosts** that
people have published to the **Nostr** network — pulled together from across the
network, cross-referenced with the Podcast Index, and served as an open feed.

---

## Quick bridge for each audience

**If you come from Podcasting 2.0 / value-for-value:** you already know boosts —
sats streamed to a show mid-episode, often with a message (a *boostagram*). What
you may not know is that several podcast apps *also* publish each boost as a
public post on **Nostr** (an open, relay-based social protocol). Those public
posts are what OnlyBoosts collects. Think of it as a cross-app boost wall,
assembled from what the apps themselves broadcast.

**If you come from Nostr:** a "boost" is a Lightning payment sent to a podcast
under the Podcasting 2.0 value-for-value model, usually split across everyone who
makes the show. Some podcast apps publish a `kind:1` note when a boost happens,
tagged (via **NIP-73**) to say which podcast and episode it was for. OnlyBoosts
indexes those notes and enriches them with real podcast metadata.

---

## What is a boost, exactly?

Podcasting 2.0 lets listeners send Bitcoin over the Lightning Network directly to
a podcast while they listen — "streaming sats" per minute, or a lump-sum **boost**
with an attached **boostagram** message. Who gets the money, and in what
proportions, is defined by a **value block** the podcaster publishes in their RSS
feed (a `<podcast:value>` block listing recipients and split percentages). A
single boost is typically **split** across many recipients — host, co-hosts,
producers, the hosting app, etc.

None of that requires Nostr. The Nostr part is optional and additive: some apps,
*after* handling the payment, also publish a public note announcing the boost.

---

## NIP-73: how a Nostr note says "this is about this podcast"

Nostr notes are normally free-form. **NIP-73 ("External Content IDs")** is a
small, open convention for pointing a note at something that lives *outside*
Nostr — a book, a URL, a movie… or a podcast. It works through two tags:

- an **`i`** tag = the external **identifier**
- a **`k`** tag = the **kind** of external thing it is

For podcasts, boost notes carry:

```
["i", "podcast:guid:<feed-guid>"]         ["k", "podcast:guid"]        ← the show
["i", "podcast:item:guid:<episode-guid>"] ["k", "podcast:item:guid"]   ← the episode
```

Those GUIDs are the **same identifiers the podcast publishes in its RSS feed**
(the Podcasting 2.0 `<podcast:guid>` and episode `<guid>`). That's the magic
link: it lets a Nostr note be tied, unambiguously and machine-readably, to a
specific podcast and episode — which is exactly what lets us match a boost to the
right show and pull in its artwork, title, and shownotes.

A **boost note**, then, is a `kind:1` note that (a) carries these NIP-73 podcast
tags and (b) shows evidence of a payment (an amount tag, a Lightning zap receipt,
or a boost-type topic tag).

---

## Where the data comes from (the pipeline, in plain terms)

1. **Scan.** We continuously ask a curated set of Nostr relays — plus the personal
   relays of everyone we've seen boost — for notes tagged as podcast boosts.
2. **Classify.** We keep the ones that are genuinely boosts (NIP-73 podcast tag +
   payment signal) and drop unrelated notes.
3. **Enrich.** We look each show/episode up in the **Podcast Index** by its GUID
   to attach the real title, artwork, air date, and shownotes, and we resolve the
   booster's public Nostr profile (name + avatar) where one exists.
4. **Serve.** The result is written out as plain JSON files and served openly.

A backfill reached back to roughly **October 2024** (as far as relays still
retain these notes). Two collectors keep it current after that:

- **Incremental scan — every 5 minutes.** Scans the curated core relay set
  (~12, chosen for boost density), enriches the new boosts, rebuilds the JSON
  shards, pushes them out, and delta-syncs the query layer behind the Follows
  feeds. A run takes about 15 seconds. This is the one that makes new boosts
  appear.
- **Outbox deep sweep — once daily, ~08:30 UTC.** Resolves each booster's own
  NIP-65 write relays and sweeps those too, catching boosts that only landed
  somewhere the core set doesn't reach. The core relays already carry ~99.6% of
  what we find, so this is a completeness backstop rather than the freshness
  path.

The published files are then CDN-cached for 5 minutes (10 for the value-split
lookup), so what a visitor sees can be one cache period behind what the
collector has. End to end: **typically 5 to 6 minutes** from a boost note being
published to it appearing on the site, and about **10 minutes** in the worst
case, where a note misses a scan by seconds and then waits out a full cache
period.

---

## Who's publishing boost notes today

As far as we can tell, four sources are publishing NIP-73 podcast-boost notes
right now, one of which is this site:

- **Fountain** — publishes a note that references a Lightning **zap receipt** for
  the amount. (This is the bulk of the data.)
- **BoostMeBitch (BMB)** — publishes a note with an explicit `amount` tag.
- **Local Bitcoiners** — its website boost widget publishes a note with an
  `amount` tag.
- **OnlyBoosts** — a boost sent from this site publishes a note when the booster
  is signed in and chooses to share it. We index our own output on the same terms
  as everyone else's: a boost sent from here and not shared to Nostr is not
  counted, the same as a boost sent from any app that publishes nothing.

That's it, today. But **NIP-73 is an open standard — any podcast app can adopt
it.** Nothing about OnlyBoosts is specific to these four; the moment another app
starts publishing boost notes the same way, they show up here automatically, and
the picture of value-for-value across podcasting gets richer and more accurate.
**The data will get better as adoption grows.**

### Becoming a member (the reader-facing half of the same fact)

The Members tab calls this "becoming a member", and it is worth keeping the two
framings separate because they answer different questions.

- **"Who publishes boost notes"** is the technical inventory above, and it has
  four entries. Local Bitcoiners is one of them.
- **"How do I become a member"** is narrower: which apps will publish a boost
  note *signed by a key the listener controls*, so the boost carries their name
  rather than somebody else's. Three do: **Fountain**, **BoostMeBitch** and
  **OnlyBoosts** when signed in. Local Bitcoiners is deliberately not on that
  list, being one show's own website widget rather than an app a listener can
  use across podcasting.

Both lists are open. Any app publishing in the NIP-73 format appears with no
registration and no coordination.

**And the /about section leads with Nostr, deliberately.** Reed, 2026-08-23:
this is one of the places where a reader has dug deep enough to be told what is
under the hood. The definition it opens on is his — *a member is anyone who has
shared a boost publicly using their Nostr account* — followed by why an ordinary
boost is private, what a boost note actually is (an announcement of a payment,
not the payment), and that the membership belongs to a keypair the reader holds
rather than to a profile on this site. It also says plainly that boosting
without publishing anything is not worse, only unrecorded.

A caveat that belongs with Fountain specifically: the key it signs with is one
Fountain manages on the listener's behalf, not an identity they brought with
them. So a Fountain booster's name here may not match the one they use
elsewhere on Nostr. This is already stated under limitations; it belongs beside
the membership claim too.

---

## Accounts that publish on behalf of other people

Distinct from the apps above, and the source of every "why is a bot at the top
of this list" question.

Most podcast apps publish nothing to Nostr at all. A handful of automated
accounts fill that gap: they watch for boosts sent from apps with no Nostr
support and publish a note for each one, so the boost is recorded rather than
lost. **Six such keys are known to this index**, and the list is maintained by
hand (`PUBLISHERS` in `functions/api/v1/_common.js`; the collector's
`PUBLISHER_PUBKEYS` is the attribution list and carries one more key, see
below). Nothing detects them
automatically and nothing should: calling an account a bot is a claim, and the
cost of getting it wrong is leaving a real person off a leaderboard.

| Key | Boosts | Sats | What it does |
|---|---|---|---|
| BoostMeBitch (site account) | 35 | 114,753 | Publishes for a boostmebitch.com listener who connected no identity. ⚠️ **The app is ALSO in the members list above** — it signs under the donor's own key when they have one, under this account when they do not. Added 2026-08-23 on Reed's instruction |
| Boostr_Bot | 6 | 611 | Publishes a note for every boost received by a value-block split naming `boostr@getalby.com`, whichever app sent it; the origin app rides an `app` tag. Live since 2026-09-10 on Chad and Reed's Podcast, an alpha by its own profile. Added 2026-09-10 on Reed's instruction |
| BoostAfterBoost | 44 | 69,179 | candr_boost_bot's software on the Homegrown Hits / Bowl After Bowl node: a note for every boost the node receives, whichever app sent it, naming the listener and their app. Added 2026-10-29 out of the duplicate survey |
| candr_boost_bot | 30 | 155,224 | Chad's watcher on the Chad and Reed node: publishes a note for every boost the node receives, whichever app sent it; the origin app rides an `app` tag and the body names the sender. Every note so far is to Pixel Palace (Jorfest 2026). Added 2026-10-20 after Reed saw it ranking on the Members tab |
| libre-relay-bot | 23 | 2,391 | Chad's reader of the #SirLibre IRC channel, where Sir Libre's node announces each boost it receives: a note for every announced boost, naming the listener and their app. No note of its since 2026-10-03 carries a NIP-73 tag, so none since then is on the index. Added 2026-11-09 at Chad's request |
| lnaddress music | 31 | 0 | Boosts sent to music feeds through a Lightning address |
| Local Bitcoiners (show account) | ~8 over 14 days | — | Publishes for a donor to that show who produced no note themselves |
| MSP_bot | 9 | 1,808 | Music Side Project's bot, Boostr_Bot's shape: an artist who builds their feed at musicsideproject.com adds `musicsideproject@getalby.com` as a 1% leg, and the bot publishes a note for every boost that leg receives, whichever app sent it; the origin app rides the same `app` tag. Four music shows on the index when registered, an alpha by its own profile. Added 2026-10-02 on Reed's instruction |
| OnlyBoosts (boost bot) | part of 23 | — | Signs a note for a boost sent from this site by someone with no Nostr identity |

Figures measured 2026-08-23 off `/api/v1/clients`; Boostr_Bot's off `/api/v1/boosters` on 2026-09-10, the day it went live; MSP_bot's off `/api/v1/members?q=` on 2026-10-02; candr_boost_bot's the same way on 2026-10-20; libre-relay-bot's off `/api/v1/boosters` on 2026-11-09.

**⚠️ ChadF Boost Bot is NOT one of these, since 2026-08-30, and it was listed
first until then.** It is a node-watching bot, but the node is Chad's own and
it publishes a note for every boost he SENDS from it, naming the sending app
(Castamatic 294, StableKraft 260, PodcastGuru 159, and so on). Those are one
person's boosts, so the key is a member and ranks like any other. The earlier
claim that it "carried boosts from roughly 34 donors" was read off a different
account's display name ("ChadF and 33 others", Chad's own key). It remains in
the collector's `PUBLISHER_PUBKEYS` for attribution, where "the publisher is
the client" still holds: the note is bot-published, and the app it names is
`client_via`. Reed's call, after the collector-side duplicate investigation.

**The booster credited is the key that signed, never the person named.** These
notes often carry a sender name, in the message body or a `From` field. Nothing
verifies that the person named authorised a note signed by a key they do not
hold, so the name is treated as text and never as an identity. Same call for
all six, including our own.

**What that costs and what it does not.** Every one of these boosts is indexed
and counted: sats totals, boost counts, show pages, episode pages, every feed
and every ranking those feeds produce. What the six keys are excluded from is
the two surfaces that rank **people** — the member wall and the #40HPW boards.
One key carrying a thousand boosts from dozens of listeners would top both on
other people's listening, which is a claim about who the top members are that
the data cannot support. They remain findable by search, because a search
result is not a claim, and each has an ordinary `/booster/<npub>` page.

**They are listed on the Members tab with their totals**, rather than silently
removed. The role they fill is real: they are the only reason a listener
without a Nostr account is represented here at all.

---

## Signed stats for other applications (2026-12-25, `/about#signed-stats`)

OnlyBoosts publishes its all-time figures for the shows, episodes, songs and
artists in its index (not every row: excluded, dead, unresolved, aliased and
multi-feed item guids are left out; 15,237 events in the 2026-12-27 dry run) as NIP-85 kind 30385 events, one per subject, keyed by the NIP-73
identifier (`podcast:guid`, `podcast:item:guid`, `podcast:publisher:guid`).
Three figures, sats, boosts, boosters (`boost_amount`, `boost_cnt`,
`booster_cnt`); all time; no rank. Signed by OnlyBoosts All-Time Stats
(`npub1n8czrxtad397ljlxfn5ckc6ukl29aw5g3a5tpc2xddt2xnuee9psx8s7c8`,
`stats-alltime@onlyboosts.social`), published to `wss://relay.onlyboosts.social`
only. A feed gone from its host and from Podcast Index is left out.
Republished only on change, checked at most hourly; a subject that leaves
(excluded, merged, dead feed) is withdrawn with a kind 5 naming its coordinate.

Reed's framing: a service. We count and sign, and any app reads our figures
instead of counting the boosts itself. The signature says a figure is ours, not
that it is right; the notes are public and anyone can recount.

---

## What this data IS

- A window into **public** boost activity across podcasting, assembled from what
  the apps themselves broadcast to Nostr.
- **Sender-authored messages**, kept **verbatim** (we never edit or strip a
  boostagram — including any mentions or links the sender wrote).
- **Best-effort and continuously updated** — an open, re-usable feed anyone can
  build on.

## What this data is NOT (please read this)

This is the important part, and we'd rather be plainly honest than oversell it.

- **It is NOT proof that any sats were actually sent or received.** A boost note
  is a *claim*, made by the sender's app and signed with the sender's Nostr key.
  Nostr and Lightning are separate systems, and there is **no cryptographic link**
  in the note proving the payment happened, that it settled, or that the recipient
  got it. We record what the app said, not an audited settlement. Treat amounts as
  a strong social signal, not a receipt.

- **The number is the *intended* boost, and splits can partially fail.** A boost
  is split across many recipients per the show's value block. Individual legs fail
  routinely (a recipient's node is offline, a route can't be found), so the sats
  that actually *land* can be **less than the total the note claims**. The note
  usually reflects what was *attempted*, not what was *delivered*.

- **It is NOT a complete record of all boosts.** We only see boosts that (a) an
  app chose to publish to Nostr as a NIP-73 note and (b) landed on a relay we
  scan. Huge amounts of boosting — keysend boosts, apps that don't post to Nostr
  at all — are simply invisible here. Absence from OnlyBoosts means nothing.

- **Amounts vary in how they're derived** (see the table below), from a structured
  tag to, in some older cases, a number parsed out of the note's text. We label
  the source so you can judge it.

- **Identity is a Nostr public key, not a verified person.** The "booster" is
  whoever controls the signing key. For Fountain, that's often a
  Fountain-managed key rather than the person's main Nostr identity, and some
  boosts are anonymous. A name/avatar shown here is self-declared profile data.

- **Podcast metadata can be missing or wrong.** Titles/art/shownotes come from the
  Podcast Index, keyed by GUID; feeds not in the Index show limited info, and some
  episode GUIDs (URLs, opaque strings) can't be resolved at all.

- **History is bounded by relay retention.** We reach back only as far as relays
  still hold these notes (~Oct 2024). Older boosts that have aged off relays are
  gone.

- **Deletions may linger.** If someone deletes their boost note on Nostr, a copy
  may persist in our cache for a while.

- **Everything here was already public.** OnlyBoosts publishes nothing private —
  these notes are openly broadcast on Nostr by design. We just gather and organize
  them.

---

## How the amount is determined (transparency)

Every boost record carries an **`amount_source`** so you can see how much to trust
the number:

| Source | Meaning | Confidence |
|---|---|---|
| `amount_tag` | The note carries a structured `amount` tag (millisats). | Strongest — an explicit machine-readable figure from the app (BMB, Local Bitcoiners). |
| `zap_receipt` | The amount is read from a Lightning **zap receipt** the note references. | Strong — a receipt exists for a paid invoice (Fountain). Still per-leg, and not proof the whole split settled. |
| `content` | The sats were **parsed from the note's text** because there was no amount tag or receipt. | Weakest — a human-readable number, no structured backing (older Local Bitcoiners notes). |
| `t_tag` / `none` | Recognized as a boost, but no amount could be determined. | Shown without a sats figure. |

In every case, remember the top-line caveat: this is the amount **claimed**, not a
**verified** transfer.

---

## The OnlyBoosts Charts (the default ranking)

Shipped 2026-08-31. Every ranked feed opens on **Chart rank**, the OnlyBoosts
Charts' composite ordering:

- **Content** (a show, an episode, an album, a song, an artist): rank in total
  sats + rank in number of boosts + rank in distinct boosters, summed; the
  lowest total is first.
- **A member** (npub): the same, with rank in **distinct shows boosted** as the
  third component, since a person has no booster count of their own.

Component ranks are the site's standard competition ranking (1-2-2-4), computed
over exactly the corpus the view names: the medium partition, the time range,
the language filter, the follow scope. Summing ranks rather than raw figures
keeps one axis from dominating — one enormous boost moves a sats rank by one
position, not by the size of the payment. Prior art worth naming: sailing's Low
Point System and cross-country team scoring are both rank sums.

Ties in the total break by the breadth key (boosters, or shows boosted), then
sats, then boosts; rows still tied after that share a place and print `T#`.

The score is corpus-relative (the Borda property): positions are the claim, and
raw scores are not comparable across views or weeks. The components behind
every position are printed on the row itself, so a placement can be checked by
hand.

## The homepage rails and the recommendations (2026-10-18)

The front page (`/`, since 2026-10-17) is a set of rails. `/about#recommendations`
states every rail's rule; this is the factual backing. Every input is an
indexed Nostr boost; nothing about a visitor is stored.

- **The featured carousel** (2026-10-19): one slide per generic rail, that
  rail's first place, in the page's rail order; the same for every visitor,
  edge-rendered from the rails' own rows. The description is the subject's
  own (`podcasts.description`, `episodes.description`, `publishers.description`,
  `profiles.about`), cut to about 220 characters. No editorial picks.
- **The head of the page** (2026-11-29, Reed's call): three slots, the
  weekly Podcast, Song and Artist boards of `/charts` (the Pacific week).
  Until **Tuesday 08:00 US Eastern** (05:00 Pacific, `WEEK_FLIP_SEC`, 29
  hours after the Pacific Monday in every week) all three show LAST WEEK'S
  FINAL board ("Last Week's Podcast Chart", "Final, Nov 23 to Nov 29,
  2026"), for the visitor who comes to see where the week landed; from then
  this week's, however full (`weekRailMode` in `assets/js/rail-tile.js`).
  `/charts` opens each board on the same week. Reed chose a fixed time over
  a ten-row guard the same day: the guard kept a thin week's song and
  artist slots on last week's until Thursday, and he wants one consistent
  moment, expecting more boosts, especially on songs. Measured 2026-11-29
  over the four weeks from 2026-10-26 (rows on the live board,
  shows/songs/artists): at Tuesday 08:00 Eastern 17-23/3-12/3-11; full
  weeks 48-50/20-48/12-28. So on today's numbers the song and artist rails
  open the week with three to twelve tiles. From 2026-11-23 to 2026-11-29
  the head was the last 7 days' podcasts and songs above all three weekly
  charts. The podcast and song slots lead a hero slide; the artist slot
  does not. The #40HPW rail under them, and the `/charts#hpw` weekly
  board, keep the same clock (Reed, 2026-11-29).
- **The chart rails** (Top Podcasts This Week, Top Albums This Month, and since
  2026-10-22 the window rails at the foot: Episodes, Songs, Albums and Shows
  over the week, the month and the year, the two already at the head not
  repeated; Top Artists This Week until 2026-10-21): the OnlyBoosts Charts
  over that window of boost time. Top Podcasts This Week is the Pacific week
  (Monday 00:00 to Sunday night); every other window is trailing (7 / 30 /
  365 days), the window of the chart view the rail links. The tile's line is
  the three component ranks (sats / boosts / boosters, printed "#6 / #2 / #3", each behind its icon; the personal rails print no line). The week and month
  rails lead no hero slide.
- **Top Podcasts by Language** (2026-10-22): three rails, the year's Shows
  chart filtered to each of the three largest non-English languages: the
  podcast side's languages by indexed boosts, `en` and NULL out, the first
  three whose year chart has >= 5 rows (Reed's floor; it was 3 for a few
  hours and seated a three-tile Italian rail). `languageRails` in
  `functions/index.js`. 2026-10-22: German (49 shows, 5,070 boosts, 10 in
  the year chart) and Spanish (15, 656, 7) qualify; Italian (3 in the year
  chart), French (4) and Dutch (3) do not, so the third slot is empty.
- **The window rails' order** is podcasts then music: episodes (week,
  month, year), shows (month, year), then songs and albums.
- **#40HPW**: the week's ten members by hours of podcasts boosted, as the
  Members tab counts them; gold past forty hours.
- **How Recommended For You works, the figure** (`/about#for-you`, Reed
  2026-12-19: "a little infographic on how the for you algorithm works ...
  show how favorites get mixed into that as well"). Five steps down, two
  example lanes across, one seeded by a boost and one by a favorite: your
  seeds; who else boosted them; what else they boosted; what is left out
  (already yours, Don't Recommend, the floor); your rails. HTML and CSS, not
  an image (`.rfy` in `assets/css/page.css`), so it wraps on a phone and
  follows the theme. The names and figures in it are labelled as examples.
  Every rail's "How this works" opens its own heading since the same day:
  the three For You rails `#for-you`, the Because rails `#because`, Latest
  `#latest-from-follows` (`recommend-rails.js#howHref`, `index.html`).
  **Favorites are seeds; the overlap is boosts only.** Measured on the
  songs-first preview 2026-12-19: a body with no pubkey and one favorited
  song (Lord Have Mercy) answered 100 songs, 67 traced to that favorite (20
  from song_similar, 47 from similar albums) and 33 from the popular fill,
  plus a "Because you favorited Lord Have Mercy" rail. Another member's
  favorites list feeds nobody's recommendations: `show_similar` and
  `song_similar` are built from boosts alone.
- **Podcasts Recommended For You / Music Recommended For You** (named
  Recommended For You / Recommended Music until 2026-10-21; the music rail
  is Songs Recommended For You since 2026-12-19, below), six steps:
  1. Daily, for every show with >= 3 distinct boosters, the collector finds its
     20 most similar shows: cosine similarity over the booster sets (members who
     boosted both / sqrt(boosters_a * boosters_b)). Podcasts against podcasts,
     albums against albums. `bots/global-boost-scan/similar.py`, table
     `show_similar`.
  2. Relay-bot publisher keys are not boosters in the sets (one key relaying
     hundreds of donors would manufacture overlap). Measured: 6,627 music pairs
     with them in, 4,354 without.
  3. Seeds = the shows the member boosted under their key, plus the feeds on
     their PC 2.0 favorites list (the podcasts they follow and the albums they
     favorited; the feed of a favorited episode counts for its show), which the
     browser passes since 2026-11-07: `favorites-ui.js` reads the list and
     fires `ob:favorites-read`, `discover.js` asks the endpoint again with the
     feeds; on `/booster` the Favorites section hands them over and the rails
     repaint. Candidate score = sum of similarity to every seed; seeds
     excluded, so following a show takes it off the rails. A visitor with no
     Nostr account can import an OPML file (2026-11-07): the followed shows
     are kept in that browser alone and are the whole seed set (the endpoint
     takes `favorites` with no pubkey), so the two Recommended rails and the
     Because rails paint for them too; the follows rails need a Nostr follow
     list and stay hidden. Signed out with nothing imported, the four
     personal rails are one locked rail, the carrot (2026-11-08); a personal
     rail is hidden until it has something to show, and the carrot stays up
     until the member has a seed on both sides, naming what is missing (log
     in; boost or follow a podcast; favorite an album). The endpoint's
     `sides` counts the seeds per medium side for it.
  4. Floor: reached from >= 2 seeds, or >= 2 shared boosters with one seed. Half
     of all pairs share exactly one booster (measured 2026-10-17).
  5. Podcasts and music ranked separately: music overlap runs ~3x the podcast
     side's.
  6. Podcast side only: a show whose newest episode is over 183 days old is
     dropped (Reed's call, 2026-10-29). The date is `podcasts.newest_item_ts`,
     the newest item's datePublished from Podcast Index's episodes/byfeedid (byguid carries no newestItemPubdate), so an unboosted new episode counts;
     NULL is kept. Music is exempt.
  Computed per request from D1 (`POST /api/v1/recommend`), nothing stored.
- **Songs Recommended For You** (Reed, 2026-12-19: "songs need to be made
  first class citizens ... they want to be recommended songs, not albums";
  the albums rail it replaced was Music Recommended For You). The
  endpoint's `songs`, `functions/_shared/song-recommend.js`, three sources
  in order, each filling what the one before left:
  1. `song_similar` (OB-back's table): every song with >= 3 distinct
     boosters, its 20 most similar songs by the same cosine over booster
     sets, daily, time-split credits counted on the song. Seeds = the songs
     the member boosted (through CREDITED) and the songs on their favorites
     list ({feed, item}, from the browser); the shows' floor of two.
  2. The album fill: `show_similar`'s music neighbours of the member's seed
     feeds (the six steps above), their boosted songs round-robin, every
     album's best-sold song first.
  3. The most boosted songs in the index, by distinct boosters then sats.
  Seeds are excluded, and so is every song of an album favorited whole (a
  favorited song takes only itself). No music seed, no songs: a podcast
  listener gets the hook, not the popular fill. The endpoint is UNCAPPED per album and
  per artist, since OnlyBoosts Radio reads it too (Reed: "what the app sees,
  I don't think we have to have that limitation"); the rails take at most 2
  songs of an album and 3 of an artist (`recommend-rails.js#capSongs`). The
  rail keeps the id `rail-recommended-music`, the nav's address.
- **Because You Boosted <song>** (Reed, 2026-12-19: "Because you boosted X
  Rails, that should be as songs, not as albums ... Switch those to songs").
  The endpoint's `because_songs`: the seed is a SONG the member boosted
  (CREDITED, most boosted first) or favorited ("favorited"); an album
  boosted with no song named is not a seed (the heading would name a song
  never boosted). A rail: the seed's `song_similar` neighbours at >= 2
  shared boosters, then the songs of `show_similar`'s neighbours of its
  album at >= 2, every album's best first. The pick is the shows' (biggest
  rail first, a song on one rail only, >= 4, up to 5, from 12 seeds),
  counted on the rail as capped (2 an album, 3 an artist). The site shows
  `because` in its order with each music rail replaced by the next song
  rail, leftovers after (`recommend-rails.js#becauseRails`); `because`
  itself is unchanged for older readers.
- **Because You Boosted X / Because You Follow X**: up to five rails, one per
  seed; each rail is that show's own top-20 list at `shared_boosters >= 2`,
  minus the member's seeds. Since 2026-11-07 the pool is the boosted seeds
  (most boosted first) followed by the favorites-list feeds; the answer's
  `why` ('boosted' | 'follow') sets the heading's verb, "favorited" for an
  album. Since 2026-10-22 the seeds are picked by size, not by boost count:
  of the member's twelve most-boosted shows with such neighbours, the one
  with the most neighbours not yet shown goes first, re-counted after every
  pick (a show appears on the first rail that reaches it only), and a rail
  under four shows is not shown. Until then: the five most-boosted seeds in
  boost order, any size.
- **Latest From Podcasts You Follow** (2026-11-08): the newest episodes of
  the list's podcast entries (an imported list's too), from Podcast Index
  at draw time (D1 holds boosted episodes only): one feed-id lookup per show
  cached a week, then one `episodes/byfeedid` for up to 40 shows, newest
  `newest_item_ts` first; the index's newest boosted episodes when PI is
  absent. `POST /api/v1/follows/latest`. The homepage shows ten; the
  member's own page (`/booster/<npub>#latest`) shows twenty and View more
  asks for more, to 100.
- **Top Podcasts From Your Nostr Follows** and **Top Songs From Your Nostr Follows**
  (2026-10-30): the Shows chart and the Songs chart over the boosts of the
  member's kind-3 contacts (the Nostr Follows scope); the member's own boosts count.
- **New and Noteworthy Podcasts / Music**: two rails, one per side of the
  medium split (2026-10-30); debuts are `first_boost_ts` within 90 days and
  >= 2 boosters. The podcast rail adds comebacks (2026-10-30): boosted within
  90 days, the previous boost 180+ days before the first of those, >= 1
  booster in the window, relay-bot publisher keys not counted; a podcast
  with no episode in 183 days is out. Ordered by boosters, then sats, in the
  window. Music is debuts only.
- **Most Favorited Songs** (2026-12-24): songs on the public half of PC 2.0
  favorites lists (kind 10333, the collector's `favorites` table, refreshed
  about hourly), counting only lists whose author has an indexed boost, a song
  on two or more such lists; ordered by lists, then boosters, then sats. Songs
  the index holds only. `/discover/most-favorited` is the whole list, to 100.
- **Podcast Movers**: this week's Shows chart against last week's to 100 places;
  climbers by places climbed, then debuts in chart order.
- **Podcasters Recommend**: podroll targets by the number of distinct listing
  shows; an unindexed target is shown, not linked.
- **Limits**: similarity sees Nostr boosts only; anonymous, private and
  never-published boosts contribute no seeds; a member with one or two boosts
  meets the floor's empty state.

---

## FAQ (seed questions — expand/trim as you like)

> **These are seeds, and the shipped set has moved past them.** `about.html` is
> what visitors read; this section is the factual backing for it, not a mirror.
> Differences that are deliberate, so nobody "restores" them from here:
> the custody question was dropped from the site (the answer is true, but the
> question is one nobody was asking); four questions were added covering why a
> show, an episode or a music release is missing and why a sats total disagrees
> with the figure a podcaster announces on air; and the app-integration question
> now leads with which apps actually publish today. Correct the *facts* here
> first, then carry them into the page.

**Is OnlyBoosts an official podcast directory or the Podcast Index?**
No. We *use* the Podcast Index for metadata, but OnlyBoosts is an independent index
of boost *activity* published to Nostr.

**Do you move money, or can I boost "through" OnlyBoosts?**
The data side is read-only — it takes no custody of funds and processes no
payments; it only reads and organizes notes that already exist publicly on Nostr.
(Any boosting the website itself offers is a separate feature of the site.)

**Why is my boost not here?**
Most likely your app didn't publish it to Nostr as a NIP-73 note, or it landed
only on a relay we don't scan. It may also be too old (aged off relays), or it was
dropped because it lacked a detectable payment signal.

**Why does an amount look off, or show as unknown?**
Amounts are self-reported by the sending app and reflect the *intended* boost;
splits can partially fail, and some notes carry no structured amount at all. See
"How the amount is determined."

**My podcast has no title/art here — why?**
The show or episode GUID isn't resolvable in the Podcast Index. The boost is still
counted; it just can't be dressed up with metadata.

**I run a podcast app — how do I get our boosts included?**
Publish a `kind:1` boost note with the NIP-73 podcast tags
(`podcast:guid` + `podcast:item:guid`) and a payment signal — ideally an `amount`
tag in millisats, like BoostMeBitch, and/or a `t:boostagram` topic tag. Do that
and your boosts will appear here automatically. No sign-up, no permission needed —
that's the point of an open standard.

**Is this private / did I consent to being here?**
Everything indexed was already broadcast publicly on Nostr by the app you used.
OnlyBoosts adds no private data.

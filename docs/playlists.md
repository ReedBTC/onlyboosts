# Playlists

Phase one of playlists, begun 2026-12-18 on branch `playlists`. Reed's brief, in his words: "Everything that they [Boost Me Bitch] surface, I want to surface." Round two (2026-12-19), after he reviewed the preview: **"treat each playlist as an album."** This document is the authority for what phase one is, where the data comes from, and the rules a change elsewhere would break; the section Round Two records what his review changed and why.

## Scope

Phase one surfaces playlists; it does not make them, pay their curators, or read them from Nostr.

**Built:**

- `/music/playlists`, the fourth view of the Music charts (Artists, Albums, Playlists, Songs): every playlist we list, ranked like an album over the Nostr boosts on its songs. `/playlists` answers 301 there, the query string carried.
- `/playlist/<guid>`, one playlist in the album page's shape: the hero, the stat tiles, the songs in order under the curator's section headers with each song's own Boost, the people who boosted its songs, the boosts on its songs, and the feed's value block for information.
- The homepage rail **Discover Playlists** (key `playlists`), the fifth rail since 2026-12-19, under #40HPW and above the personal rails so a signed-out visitor sees it (Reed; it followed New and Noteworthy Music before), in the chart's all-time order.
- `/booster/<npub>#playlists`, the playlists a member made.
- `/show/<guid>` of a playlist we list answers 302 to `/playlist/<guid>`, so a playlist has one page.
- `GET`/`POST /api/v1/playlists` (the chart) and `GET`/`POST /api/v1/playlists/<guid>` (one playlist, its songs, and a card's drawer).
- A **Music Playlists** link in the nav's Music menu (the overlay) and the Music ribbon's Discover column, both to `/music/playlists`.

**Deliberately not built (phase two, or Reed's later call):**

- **Nostr playlists (kind 30333).** Reed parked reading them until the standard is discussed. On 2026-12-18 a sample of eight public relays held one playlist-shaped 30333 event (Boost Me Bitch's "Nostr test") among at least 656 unrelated uses of the kind; Chad's draft spec is PC20-Nostr PR #60.
- **Zapping the maker.** Boost Me Bitch has it (a NIP-57 zap to the maker of a playlist made there). It moves sats, so it waits for its own round.
- *Built in round three (2026-12-19), see that section:* the playlist heart, boosting a playlist's own value block, a song boosted from a playlist's page naming the playlist, and the playlist's own boosts in its figures and its feed.
- **The footer.** The footer's Browse group lists the five sections, one entry per page of the overlay's top level; New and Noteworthy and the other Music links are not in it either, so Playlists is not.

## The Sources

`playlists.json` at the repo root lists every source, mirroring Boost Me Bitch's `/playlists` (its `lib/curated-playlists.ts` at `cab86bee`, read 2026-12-18). The collector reads it; the site reads it for each source's name and make page.

| Key | Source | Kind | Count on 2026-12-18 |
|---|---|---|---|
| `bmb` | Made on Boost Me Bitch: Boost Me Buddy's own list of the playlists made there, `https://www.boostmebuddy.com/feeds/playlists.opml` (since 2026-12-20; the store listing at `/api/community-playlists` before that, which the site's `llms.txt` says is not a public API). Checked every two minutes for a new playlist | `opml` | 4 (5 on 2026-12-20) |
| `v4vmusic` | Made on v4vmusic.com: hand-picked feeds whose owners published them (Chad's consent rule) | `feeds` | 18 |
| `podtunes` | Made on podtunes.app: its two weekly chart feeds | `feeds` | 2 |
| `chadf` | Curated by ChadF: the children of his publisher feed, expanded on every run | `publisher` | 17 |

Adding a hand-picked feed: only a `musicL` feed its owner published, and Boost Me Bitch's list is the reference. A v4vmusic `/s/<n>` link is a web page, not a feed.

**Chad's directory** (`directory` in `playlists.json`, 2026-12-20, Reed: "keep an eye on this and add new playlists"): `https://www.boostmebuddy.com/feeds/directory.opml`, every playlist Boost Me Buddy lists, one group per source. On the daily pass a feed there that no source names is fetched under the source its group maps to (`directory.groups`); a group with no mapping is logged and skipped, since the site could not label it. The directory never marks a playlist gone, and a pass that could not read it marks nothing gone. On 2026-12-20 it listed 43, every one already named by a source.

## The Data

The collector (OB-back, branch `playlists-collector`, merged 2026-12-18; round two `da62a899`, 2026-12-19) writes three tables to D1:

- `playlists`: one row per playlist feed, keyed by its channel `podcast:guid`, with `feed_url`, `title`, `description`, `author`, `image`, `link`, `source`, `source_page`, `owner_pubkey`, `value_json`, `song_count`, `updated`, `fetched_at` and `gone`.
- `playlist_items`: the songs in feed order, `(playlist_guid, position)` the key, with the song's own `feed_guid`, `item_guid` and `feed_url`, its `medium`, and the display fields `item_title`, `item_image`, `album_title`, `author`, `enclosure_url`, `duration` and `resolved`.
- **Round two:** `playlist_items.section` and `section_purpose` (`episode` or `playcount`), the label of the nearest channel-level `<podcast:txt>` header before the song in document order, NULL before the first; `playlists.source_feed` (the `purpose="source-feed"` URL, http(s) only) and `playlists.language` (the channel's `<language>`, primary subtag, NULL when none is declared, never English); and `playlist_windows(range, playlist_guid, boost_count, total_sats, booster_count, boosted_songs, latest_ts)`, the figures below per `1w`, `1m`, `1y` and `all`, written on every two-minute tick, changed rows only, a playlist with no boost in a window having no row. Measured at OB-back's first push: 146 rows (29, 35, 41, 41); 10,494 songs under `episode` headers and 1,900 under `playcount` headers across Chad's 17 lists, 1,460 with none, and no other source using headers; `source_feed` on 13 playlists, `language` `en` on 39 and NULL on 2.

The facts the pages depend on:

- **Positions skip.** Songs in an excluded show are left out and positions are not renumbered, so every read orders by `position` and pages by keyset (`position > last`), never by assuming contiguity.
- **Most songs are not in our index.** 13,854 items, 4,974 distinct songs, about 4,000 items in `episodes` on the first run. A song we lack shows the collector's display fields and no figures; one nothing has named shows its album's title, else "Unknown song".
- **`owner_pubkey` is the maker's key**: Boost Me Bitch's authenticated account for a playlist made there, otherwise the channel-level `<podcast:txt purpose="npub">` (or `nostr`), never an item's or a `podcast:person`'s. That is the trust rule in Chad's draft spec. Five playlists carry one.
- **`gone` = 1** once the feed answers 404 or 410; the row stays and nothing lists it.
- **Before the collector's first sync the tables do not exist.** Every read treats "no such table" as an empty answer: the API says `pending`, the rail and the `/booster` section render nothing, `/playlist/<guid>` is a 404.
- **A D1 from before round two lacks the columns, not the tables**, and answers "no such column". Each read that selects one has a round-one form it falls back to (`isMissingSchema`): the channel facts and the sections read null.

## The Figures

A playlist's figures are the **Nostr boosts on its songs**: sats, boosts and boosters over the credited boosts (`CREDITED`, so a boost during a value-time split counts on the song at its share) on the playlist's distinct songs, matched by `item_guid`, the key our `episodes` table and every page use for a song. A song listed twice counts once. `boosted_songs` is how many of its songs have any. Over a range, only the boosts inside it.

**⚠️ No page view computes them.** They are the collector's `playlist_windows`, one row per playlist per range, **every range, all time included** (round three: OB-back widened the definition to count the playlist's own boosts too, so round one's six-hour KV table that computed all time at the edge is retired, and the edge cannot diverge from the box). Before that table exists every range answers no rows and `pending: true`, which the feed says in words: **never a compute at the edge**, which is the read a page view cost before 2026-12-18. The one live aggregate is the Follows scope (`followsFiguresSql`, the same definition over the follow set). `/booster`'s section reads the chart.

## The Chart

Reed's ruling (2026-12-19) retired the two orders he had been comparing (total sats, sats per song): a playlist is ranked **the way an album is**. `GET /api/v1/playlists` takes the Albums chart's parameters:

- `range`: `1w`, `1m`, `1y`, `all` (default), boost time;
- `sort`: `chart` (default, the OnlyBoosts Charts: the three competition ranks summed, then boosters, sats, boosts, guid), `sats`, `boosts`, `boosters` (ties to sats, then guid), `latest` (no rank);
- `lang`: the playlist feed's own `<language>`, `unknown` for NULL; it narrows the corpus **before** ranking;
- `q`: title, curator or source, case-insensitive; it filters **after** ranking, so a hit keeps its place;
- `limit` (1 to 100, 25) and `offset`; `POST` with `{ follows }` is the Follows scope, the follow set's boosts counted live (the one live aggregate, personal and small).

**⚠️ The rank is computed in JavaScript by `rank.js`** (`functions/_shared/playlist-chart.js`), not restated in SQL: there are 41 playlists, the whole range's rows are in hand, and `rank.js` is the site's one definition of a rank. **All time lists every playlist we carry**, one with no boost yet at zero and last, because this view replaced `/playlists` as the directory ("everything they surface"); **a window lists only the playlists boosted inside it**, as a windowed Albums chart does. On the first preview (2026-12-19) all time opened on ChadF's Greatest Hits, then Mutton, Mead & Music, then ChadF Homegrown Hits; the week on Homegrown Hits.

## The Pages

- **`/music/playlists`** (the charts shell, `charts.html`, routed by `functions/_shared/charts-page.js`; renderer `assets/js/playlists-feed.js`, a copy of `artists-feed.js` with its subject swapped): the card is `assets/js/playlist-card.js`, two-sided, in the album card's classes: rank, artwork, the title to `/playlist/<guid>`, the figures in the site's order, the last boost, and a line of its size and maker ("141 songs · Curated by ChadF"). **No Boost pill and no heart** (above). Its drawer (`playlist-card-actions.js`) lists **the songs boosted in the card's range, by sats**, with that range's figures (`episode_windows` for a window, the `episodes` columns for all time, the follow set's own boosts on a Follows card), up to 10 (Reed, 2026-12-19: fifty was "way too big"), then "See the whole playlist": the rows the card's figures were computed over, the artist drawer's rule. A playlist with no boost has no drawer.
- **`/playlists`** answers 301 to `/music/playlists` (`functions/playlists.js`); `playlists.html` is gone.
- **`/playlist/<guid>`** (`functions/playlist/[guid].js`, an edge page in `EDGE_PAGES`), **in the album page's shape** (Reed: the tracks, then "the people who boost the songs in this album", then "all the boosts that have come in on all the songs", with the album page's other-albums and community-also-boosts sections left out): the hero (art, title, the maker's `/booster` link or the feed's author, the credit, the song count, **its place on the Playlist Charts**, **"Drawn from" the show it comes from** when `source_feed` is a feed we carry, when the feed last changed, the RSS feed, Share), the stat tiles for its songs (the chart's own all-time record), `#songs` (the first 100 songs under Chad's section headings; **Show More Songs** loads the next page in place from the API), `#community` (`renderSupporters`: everyone who boosted one of its songs, by sats, all time), `#boosts` (`renderBoosts`: the newest 50 boosts on its songs, the row naming the album beside the song, `b.client_id` selected), and `#value-block` when the feed carries one. The frozen ids are `#songs`, `#community`, `#boosts` and `#value-block`.
- **A song row** is the results page's song row, with the same Boost button and the same handler (`episode-card-actions.js#onBoostClick`): the song's own album guid and feed, the song's own value block, the note exactly as a Songs card's. A song we lack links to its episode page with its album (`?show=`), which asks Podcast Index, and is `nofollow`.
- **`/booster/<npub>#playlists`** follows `#favorites` directly and appears only for a member with a playlist. The frozen id is `#playlists`. **⚠️ It stays directly under Favorite Music** (Reed, 2026-12-19): the owner's browser-made rails, `#latest` and then `#recommended`, go after it, never between the two (`booster-page.js#personalSection`; test-playlists runs the shipped function).

## Round Two

Reed reviewed the preview on 2026-12-19 ("they're here, so that's pretty cool"). What he asked, and what was built:

- **"Treat each playlist as an album"**: the Playlists view of the Music charts, ranked and filtered as Albums are, with the album card and its drawer; `/playlists` folded into it. His order for the tabs: "Artists, albums, playlists, songs ... still kind of like a hierarchy."
- **The playlist page like the album page**: songs, then boosters, then boosts.
- **The rail's line is the size**, "how many songs are in each one ... so people kind of know what they're getting themselves into", not "Curated by ChadF". It is the feed's own song count, a fact about the playlist, so it does not collide with "No Episode Counts, Anywhere" (`docs/show-pages-spec.md`), which is about boosted counts passing for a catalogue.
- **Chad's sections**, which Boost Me Bitch shows ("here's the tracks from this show"): channel-level `<podcast:txt purpose="episode">166th Edition</podcast:txt>` between the songs, or `purpose="playcount"` ("26 plays") on his Greatest Hits. A heading row wherever the label changes; a later page opens with the label it continues (`section_before`, the label of the song just before it), so a heading is never repeated at a page boundary and a page that opens on a new section leads with it.

**The exceptions, each a decision:**

- **`#boosts` is a D1 list, not the live relay list** `/show`, `/episode` and `/booster` read. A relay filter is the subject's NIP-73 tags, and a playlist's subject is up to 2,097 song guids: not a filter a relay takes. The list is the newest 50, every row it shows is shipped, and there is no range or sort band.
- **The tiles carry no rank chips.** The album page's chips come from `feedRanks` over the Albums chart's KV tables; the playlist's place is printed once in the hero instead ("#2 on the Playlist Charts").
- **Rows read, measured on the preview (2026-12-19) on the largest playlist, Mutton, Mead & Music (2,097 songs):** `#community` 12,072, `#boosts` 15,706, per uncached render (the page is `max-age=300`). They are in an HTML comment at the foot of `<main>`. Both read the credited rows on the song set through each arm's item index; precomputing them is the collector's, if the numbers ever say so.

## Round Three

Reed, 2026-12-19, after round two ("I like this. This is good."): "If a playlist has a value block, you should be able to boost it. 100%. We would boost it the same way you'd boost an album ... if a playlist has a boost, it should end up in that playlist's boost feed." And: "Favoriting a playlist ... if he has that in Boost Me Bitch, we should have it." Then, asked: a song boosted from a playlist's page names the playlist ("then sure").

- **Boosting a playlist** (5 of 41 declare a channel block): the card's pill and the hero's **Boost Playlist** button, drawn only where the feed declares one, through the album card's own handler and `/api/value` (the channel block, read live from the RSS). The whole money path is `docs/money-paths.md`, **Boosting A Playlist**: the gate, the note, the song tag's shape (Boost Me Bitch's, read off its notes), where such a boost is filed and for how long, and the ingest rule.
- **The feed**: `#boosts` holds the songs' boosts and the boosts to the playlist itself (`podcast_guid` = the playlist, read off `boosts` alone on `idx_boosts_podcast`; "A boost to this playlist"), joined one row per boost. A song boost signed with this playlist's guid (OB-back's `boosts.as_signed_guid`, read by a primary-key join on the rows already fetched) reads "via this playlist"; without the column, no such label and no error. `as_signed_guid` is set on every phantom the alias pass folded (2,209 rows) and is read here only as "= this playlist's guid". `#community` adds the boosters of the songs and of the playlist itself per booster (the two sets cannot overlap). **Known gap:** a through-playlist boost on a song the playlist's items never resolved is in the figures (the collector counts it) but not in the list; listing it would need an index on `as_signed_guid`, since reading those boosts on their own scanned the table (45,075 rows a page view, measured).
- **The figures** count the playlist's own boosts, the collector's widened `playlist_windows` (above). Before OB-back's push they are identical to round two's on all 146 rows, since no playlist has been boosted directly yet.
- **The heart**: Boost Me Bitch's feed entry in a `musicL` run, on the card and the hero, only where Podcast Index holds the playlist (`in_pi = 1`); Favorite Music on `/booster` gains a Playlists group. `docs/favorites.md`, **A Playlist Favorite**.
- **A playlist is not a show, anywhere.** No `podcasts` row for a playlist guid (the collector's rule and the edge ingest's), and the two live Shows branches (Follows, an explicit `since`) skip one (`podcasts.js#NOT_A_PLAYLIST`).
- **Measured on the preview (2026-12-19), rows read per uncached render** (the comment at the foot of `<main>` names each read): Mutton, Mead & Music (2,097 songs) `#community` 12,072 + 1, `#boosts` 17,234 + 1 (round two's 15,706 plus the as-signed join, which runs before the sort); Mike's Mix Tape (181 songs) 1,510 + 1 and 2,212 + 1. A first cut read the community through one combined query and the through-playlist boosts on their own and cost 58,672 and 60,782 on Mutton, Mead & Music; both were rewritten before review. The labels checked against real data: all 11 through-playlist boosts within a page's newest 50 carry "via this playlist" (35 such boosts exist; the rest are older than the newest 50 on their playlist).

## Round Four

Reed's walkthrough of the preview (2026-12-19, ob-v476), five fixes:

- **The rail moved up.** Discover Playlists is the fifth homepage rail, under #40HPW and above the personal rails: "I want people who aren't logged in to be able to see the playlists." The first four rails still need no login; `test-discover-home.mjs` pins the order. Its heading links `/music/playlists` (it linked `/playlists`, which 301s).
- **The hero is the album's one row**: Boost Playlist, Favorite, RSS feed, Share, in `.show-actions` (Boost sat on a row of its own and the heart was missed under it). The button carries the album card's attribute contract itself.
- **`#boosts` is live.** Reed expected his two test boosts on the page at once. `playlist-page.js` now starts the album page's live watch (`boost-section.js#startLiveBoosts`) on the playlist's own guid, `#i` = `podcast:guid:<playlist>`, which both shapes carry: a boost to the playlist (its `i` and `k`) and a song boosted from this page (the playlist's guid last). A live card carries the server rows' label, read off the record (`playlist-row.js#playlistViaOf`, kept per note so the index's confirming row keeps it), and the album, through the live module's own lookup, for a song. **A song boosted elsewhere, without the playlist's tag, arrives when the index has it**, as on every page; and a playlist with no boost yet has no list for a live card to join, as on `/show`.
- **The list is still the newest 50, with no band.** The album's section sorts, ranges, searches and pages a corpus from `/api/v1/podcasts/<guid>?corpus=1`; a playlist has no corpus endpoint, so the band is taken off before the section starts. Adopting the album's section needs one, `/api/v1/playlists/<guid>?corpus=1`, the whole history (songs' boosts and boosts to the playlist, labelled) in the published record shape and paged as the album's is: proposed, not built. 27 of 42 playlists have more than 50 boosts (Mutton, Mead & Music 1,529).
- **`/booster#playlists` rows carry the card's verbs** by the card's rules: the heart only where Podcast Index holds the playlist (`in_pi`), the Boost pill only where its feed declares a value block (`boostable`), the pill paid by the album card's handler off the row's attributes. A member's own playlist that is in neither (Reed's Western Mass list) gets neither.
- **Favorite Music on `/booster`** reads "The artists, albums, playlists and songs this member favorited".

## Round Five

Reed's second walkthrough (2026-12-19, ob-v477), two changes and one deferral:

- **A playlist with no value block offers a zap to its maker, never a boost.** Reed: "if it doesn't have a value block, then maybe they did that on purpose ... But because you know their npub, you can always zap them." The `/playlist` hero shows **Zap <maker's name>** ("Zap the Curator" with no name) where it shows no Boost, when the feed names its maker's key and that key's Lightning address answers as a zap endpoint, checked in the browser at reveal. The site's zap path as a NIP-57 profile zap (`p` only, no `e`, no playlist tag); not a boost, so no note and nothing in `#boosts` or the figures. Hero only. The rules are in `docs/money-paths.md`, Zapping A Playlist's Maker.
- **The card's Boost pill sits at the right edge signed out.** A hidden heart still matched `.ob-fav-pill + .ob-boost-pill`, which took the pill's `margin-left: auto`; signed out, the pill sat against the figures and moved right once a member signed in and the heart appeared. The same rule did it on every show and album card in production. `theme.css` now skips a hidden heart (`:where(:not([hidden]))`, same specificity).
- **The playlist's boost list keeps the newest 50, with no date range, search or Load more; deferred by Reed** (2026-12-19: "we can skip the date range search and load more on Playlist Boost. We can skip that for now."). The corpus endpoint round four proposed (`/api/v1/playlists/<guid>?corpus=1`) is not built.

## For OnlyBoosts Radio

*2026-12-20.* The Android app plays playlists (Reed started it in OB-app's tab that day), and asked for what a player needs without reading 2,000 album feeds off the artists' hosts. All additive; the site's pages render none of it.

- **A song now carries `url`, `duration` and `show.single`.** `url` is the audio file: `playlist_items.enclosure_url` (the collector's copy from the song's own feed) first, then `episodes.enclosure_url`, null where neither has one. `duration` is `playlist_items.duration` in seconds, null where unknown. `show.single` is `/api/v1/episodes`' flag (the index's `track_count` of exactly 1; no index row is never a single).
- **`GET /api/v1/playlists/<guid>?limit=`** takes 1 to 500 songs a page (`SONGS_PAGE_MAX`), default 100, on the first page and on `?after=` pages alike. The largest playlist (2,096 songs) is five calls.
- **`changed`** on the directory rows and the playlist record: OB-back's `playlists.changed_at`, epoch seconds when the playlist's content last changed (its songs as projected, exclusions included; never the curator's `updated` alone, never an `in_pi` answer). The app refetches a kept playlist when it moves. Read with the round-two facts (`ROWS_SQL_CHANGED`); a D1 without the column falls back to `ROWS_SQL` and `changed` reads null, so this side can ship before the column.
- **`non_music`** on the directory rows and the playlist record (2026-12-20, for OnlyBoosts Radio, which Reed ruled plays music only: "Podcasts are out ... Music only"; the site shows every entry, unchanged): OB-back's `playlists.non_music`, how many of the songs `song_count` counts have a medium that is declared and is not music, case-folded. The collector projects each song's `playlist_items.medium` as our show's medium, else the remoteItem's attribute, else the song feed's own `<podcast:medium>` (read in its song pass), the same value a song record's `show.medium` carries, so `songs - non_music` is exactly the songs the app keeps (null and `music`). Measured on 2026-12-20 across 14,057 entries: 41 declared non-music once every song feed is read (37 podcast, 4 video), 959 still null. Read first (`ROWS_SQL_NON_MUSIC`); a D1 without the column falls back to `ROWS_SQL_CHANGED` and `non_music` reads null, which the app treats as none.
- **`X-OB-Rows-Read`** rides both GETs (`_shared/rows-read.js`, shared with `/api/v1/recommend`): D1's rows read for the call, summed over every statement. An answer the edge cached (both are: 120 s for the directory, 300 s for a playlist) carries the count of the call that filled it.

## Rules A Change Elsewhere Would Break

- **⚠️ A song's Boost pays the song, never the playlist; the playlist's Boost pays the playlist's block, never a song.** The curator's block reaches no song row (Boost Me Bitch's PR #249 draws the same line); the hero's button sits outside every song row, and no song row carries the playlist's guid or feed.
- **⚠️ A zap to a playlist's maker is never a boost.** It shows only where the hero shows no Boost, only once the maker's address answers as a zap endpoint, publishes no boost note, and counts nowhere on the page (`docs/money-paths.md`, Zapping A Playlist's Maker).
- **⚠️ The figures come from `playlist_windows`** (or, before it exists, the KV table for all time). A new playlist surface reads `playlistChart` or `chartRecord`; it never joins the items to the boosts per view for a figure.
- **⚠️ Feed text is hostile.** Every title, author, description and **section label** is escaped; every URL goes through `isSafeUrl`, and **`source_feed` never reaches an `href`**: the record keeps only an http(s) one and the page links our own `/show/<guid>` for it; the description goes through the rich-text parser; the value block prints names and shares, never an address.
- **⚠️ `result-row.js`'s new options leave `/search` byte-identical.** `sub2`, `linkShow` and `nofollow` default off; the test pins it.
- **excludes.json applies twice:** the collector leaves an excluded show's songs out, and the edge filters songs and playlists by guid once more.

## Tests

`scripts/test-playlists.mjs` (see `docs/tests.md`).

# Playlists

Phase one of playlists, begun 2026-12-18 on branch `playlists`. Reed's brief, in his words: "Everything that they [Boost Me Bitch] surface, I want to surface." This document is the authority for what phase one is, where the data comes from, and the rules a change elsewhere would break.

## Scope

Phase one surfaces playlists; it does not make them, pay their curators, or read them from Nostr.

**Built:**

- `/playlists`, every playlist we list, with the Nostr boosts on its songs and two orders to compare.
- `/playlist/<guid>`, one playlist: the hero, the stat tiles, the songs in order with each song's own Boost, and the feed's value block for information.
- The homepage rail **Discover Playlists** (key `playlists`), right after New and Noteworthy Music.
- `/booster/<npub>#playlists`, the playlists a member made.
- `/show/<guid>` of a playlist we list answers 302 to `/playlist/<guid>`, so a playlist has one page.
- `GET /api/v1/playlists` and `GET /api/v1/playlists/<guid>`.
- A **Music Playlists** link in the nav's Music menu (the overlay) and the Music ribbon's Discover column.

**Deliberately not built (phase two, or Reed's later call):**

- **Nostr playlists (kind 30333).** Reed parked reading them until the standard is discussed. On 2026-12-18 a sample of eight public relays held one playlist-shaped 30333 event (Boost Me Bitch's "Nostr test") among at least 656 unrelated uses of the kind; Chad's draft spec is PC20-Nostr PR #60.
- **Zapping the maker.** Boost Me Bitch has it (a NIP-57 zap to the maker of a playlist made there). It moves sats, so it waits for its own round.
- **The playlist heart.** Boost Me Bitch lets a listener favorite a playlist Podcast Index holds (a feed-level kind 10333 entry). It writes the member's favorites list, so it waits for its own round.
- **Curator payments.** No surface pays a playlist's value block. A song's Boost pays the song.
- **"Boosted From This Playlist" figures.** The boosts signed with a playlist's own guid number 33 in all (OB-back, 2026-12-18), nearly all one booster per playlist; D1 also carries the song's canonical guid on those rows, not the playlist's. Left out until the numbers justify it.
- **The footer.** The footer's Browse group lists the five sections, one entry per page of the overlay's top level; New and Noteworthy and the other Music links are not in it either, so Playlists is not.

## The Sources

`playlists.json` at the repo root lists every source, mirroring Boost Me Bitch's `/playlists` (its `lib/curated-playlists.ts` at `cab86bee`, read 2026-12-18). The collector reads it; the site reads it for each source's name and make page.

| Key | Source | Kind | Count on 2026-12-18 |
|---|---|---|---|
| `bmb` | Made on Boost Me Bitch: its public store listing, `https://www.boostmebuddy.com/api/community-playlists` | `bmb-store` | 4 |
| `v4vmusic` | Made on v4vmusic.com: hand-picked feeds whose owners published them (Chad's consent rule) | `feeds` | 18 |
| `podtunes` | Made on podtunes.app: its two weekly chart feeds | `feeds` | 2 |
| `chadf` | Curated by ChadF: the children of his publisher feed, expanded on every run | `publisher` | 17 |

Adding a hand-picked feed: only a `musicL` feed its owner published, and Boost Me Bitch's list is the reference. A v4vmusic `/s/<n>` link is a web page, not a feed.

## The Data

The collector (OB-back, branch `playlists-collector`) writes two tables to D1:

- `playlists`: one row per playlist feed, keyed by its channel `podcast:guid`, with `feed_url`, `title`, `description`, `author`, `image`, `link`, `source`, `source_page`, `owner_pubkey`, `value_json`, `song_count`, `updated`, `fetched_at` and `gone`.
- `playlist_items`: the songs in feed order, `(playlist_guid, position)` the key, with the song's own `feed_guid`, `item_guid` and `feed_url`, its `medium`, and the display fields `item_title`, `item_image`, `album_title`, `author`, `enclosure_url`, `duration` and `resolved`.

The facts the pages depend on:

- **Positions skip.** Songs in an excluded show are left out and positions are not renumbered, so every read orders by `position` and pages by keyset (`position > last`), never by assuming contiguity.
- **Most songs are not in our index.** 13,854 items, 4,974 distinct songs, about 4,000 items in `episodes` on the first run. A song we lack shows the collector's display fields and no figures; one nothing has named shows its album's title, else "Unknown song".
- **`owner_pubkey` is the maker's key**: Boost Me Bitch's authenticated account for a playlist made there, otherwise the channel-level `<podcast:txt purpose="npub">` (or `nostr`), never an item's or a `podcast:person`'s. That is the trust rule in Chad's draft spec. Five playlists carry one.
- **`gone` = 1** once the feed answers 404 or 410; the row stays and nothing lists it.
- **Before the collector's first sync the tables do not exist.** Every read treats "no such table" as an empty answer: the API says `pending`, `/playlists` says none yet, the rail and the `/booster` section render nothing, `/playlist/<guid>` is a 404.

## The Figures

A playlist's figures are the **Nostr boosts on its songs**, all time: sats, boosts and boosters over the credited boosts (`CREDITED`, so a boost during a value-time split counts on the song at its share) on the playlist's distinct songs, matched by `item_guid`, the key our `episodes` table and every page use for a song. A song listed twice counts once. `boosted_songs` is how many of its songs have any; `avg` is sats over `song_count`.

**⚠️ No page view computes them.** One table holds every playlist's figures, computed on a miss and kept in KV (`playlists:v1:table`, beside the chart tables' `chart:` keys in the same namespace), refreshed in the background after six hours with a lock key, as `chartTable` does. `/playlists`, the rail, the `/playlist` header and `/booster` all read it. A cold compute reads the boosts table once (about 45,000 rows in December 2026, plus the credits) and the playlist items (about 13,900); the table records D1's own `rows_read` and `/api/v1/playlists` reports it as `table.rows_read`. A missing table is never cached, so the first sync shows at once.

## The Two Orders

Reed asked to compare two orders before choosing (2026-12-18). Both are on `/playlists` behind the Order menu, and the address carries the choice (`?sort=avg`; the default is elided and the other order is `noindex`).

- **`total`, Most Sats on Its Songs** (the default): the combined sats. It favours long lists; Chad's 2,000-song show playlists lead.
- **`avg`, Most Sats per Song**: sats over the song count. It favours short lists of boosted songs.

Ties fall to sats, boosts, boosters, the title, then the guid. One comparator (`comparePlaylists` in `assets/js/playlist-row.js`) orders the list at the edge and re-orders it in the browser, so a switched order and a reloaded one agree. The rail uses the default order until Reed picks.

## The Pages

- **`/playlists`** (`functions/playlists.js`, shell `playlists.html`): the results page's rows (`result-row.js`), each with who made it and where, and a second line of the Nostr boosts on its songs in the site's order, plus sats per song.
- **`/playlist/<guid>`** (`functions/playlist/[guid].js`, an edge page in `EDGE_PAGES`): the hero (art, title, the maker's `/booster` link or the feed's author, the credit linking the playlist's page on the app it was made on or the app's make page, the song count, when the feed last changed, the RSS feed, Share), the stat tiles for its songs, `#songs` (the first 100 songs; **Show More Songs** loads the next page in place from the API), and `#value-block` when the feed carries one. The frozen ids are `#songs` and `#value-block`.
- **A song row** is the results page's song row, with the same Boost button and the same handler (`episode-card-actions.js#onBoostClick`): the song's own album guid and feed, the song's own value block, the note exactly as a Songs card's. A song we lack links to its episode page with its album (`?show=`), which asks Podcast Index, and is `nofollow`.
- **`/booster/<npub>#playlists`** follows `#favorites` and appears only for a member with a playlist. The frozen id is `#playlists`.

## Rules A Change Elsewhere Would Break

- **⚠️ A Boost on a playlist page pays the song, never the playlist.** The playlist's value block is displayed, labelled as not where a boost goes, and read by nothing that pays.
- **⚠️ The figures come from the KV table.** A new playlist surface reads `playlistTable` or `playlistList`; it never joins the items to the boosts per view.
- **⚠️ Feed text is hostile.** Every title, author and description is escaped; every URL goes through `isSafeUrl`; the description goes through the rich-text parser; the value block prints names and shares, never an address.
- **⚠️ `result-row.js`'s new options leave `/search` byte-identical.** `sub2`, `linkShow` and `nofollow` default off; the test pins it.
- **excludes.json applies twice:** the collector leaves an excluded show's songs out, and the edge filters songs and playlists by guid once more.

## Tests

`scripts/test-playlists.mjs` (see `docs/tests.md`).

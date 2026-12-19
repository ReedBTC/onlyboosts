# Don't Recommend

A member presses **Don't Recommend** on a song or an album in OnlyBoosts Radio, the Android app, and the site stops recommending it too. Reed asked for this on 2026-12-19: "when someone clicks Don't Recommend, I want it to also carry through to the website." Built on branch `dont-recommend` (ob-v478, ob-v479). The contract between the two writers is the app's `docs/dont-recommend.md` (`~/onlyboosts-app`), which this site agreed on 2026-12-12. This file covers the site's half.

## Assumptions And Limits

- **The site only reads the list.** It cannot add or undo entries; the app's Account tab does that. A manage row in the site's account menu is the next step, and it needs the writer (the set merge, the floor, the 60,000-byte cap) that the app's document specifies.
- **Only the recommendation rails honour it.** Those are the homepage's Podcasts Recommended For You, Songs Recommended For You and the Because rails, plus the owner's own `/booster#recommended`. Favorites, the follows rails, charts, search and every detail page are untouched: nothing the member chose, and nothing that is a fact.
- **Every kind of entry counts on the songs rail** (since 2026-12-19, when the music rail became songs; branch `songs-first`). A song entry removes that song, an album entry all of its songs, and an artist entry all of theirs. That is `excludesSong`, the app's match. The app's other rule holds too: a disliked song never takes its album with it, so the Because rails, which list albums and shows, lose only what is named whole. Until then, with no song rail on the site, a song entry removed nothing.
- **The app writes no artist entries yet.** "This Artist" waits on a publisher guid. The site honours one when it appears: in SQL through `podcasts.publisher_guid`, and in the browser where a row names its artist.
- **A visitor to someone else's `/booster` sees that member's recommendations unfiltered.** Only the member's own browser can open the list.

## The Event

The event is kind 30078 with d tag `onlyboosts:dont-recommend`, signed by the member. Its only tags are `d` and `alt`. The content is NIP-44 to the member's own key and holds the private half of a PC 2.0 Favorites list:

| Entry | Tag |
|---|---|
| A song | `["i", "podcast:guid:<album>", "podcast:item:guid:<item>"]` |
| An album or show | `["i", "podcast:guid:<feed>"]` |
| An artist | `["i", "podcast:publisher:guid:<publisher>"]` |

The keys are the favorites merge's (`favorites-merge.js#keyOf`):

- **An album:** its identifier.
- **A song:** `podcast:item:guid:<item> @ <album>`. An item guid is unique only inside its feed, so the pair is the song.

This is exactly what the app's `ListsCache.excludes` compares. The site lowercases both sides; a guid that differs only in case is the same guid, so the site's match is the app's and never less.

## The Read And The Copy

`assets/js/dont-recommend.js#refreshDontRecommend`:

1. **The read.** Signed out, nothing is read. Signed in, the member's event is read from the favorites read set (`favorites-read.js#readNewestEvent`, `waitWhenEmpty`). The newest `created_at` wins, ties going to the lowest id; only a verified event of this kind, author and `d` counts.
2. **The copy.** The parsed keys are kept in `localStorage` (`onlyboosts:dont-recommend`), with the member's pubkey and the id and `created_at` of the event they came from. The copy holds keys, never the ciphertext.
3. **The decrypt, once per change.** If the newest event has the kept id, nothing is opened. Otherwise the widget is asked once.
4. **What keeps the copy.** The copy in hand stays on an untrusted read, on no event at all, on an event older than the kept one, on a decrypt the signer refuses, and on a plaintext that is not a tag array. A read that cannot say never becomes "nothing excluded". The app never deletes the event (an undo writes it again, shorter), so "no event" over a kept copy means a relay lost it, not that the member cleared it.
5. **A declined decrypt.** A decrypt the signer declines, or a plaintext it cannot read, is remembered for that event in this tab session (`sessionStorage`), so a "no" is not asked on every page load. A changed list, or a new session, asks again.
6. **No NIP-44.** A signer without NIP-44 filters nothing and says nothing.
7. **One account at a time.** A logout or another account removes the copy (`lb:session-change`, and every call checks the session's pubkey).

**The signer cost:**

| Page load | Signer requests |
|---|---|
| Signed in, list unchanged | **None.** The widget is not even asked. |
| Signed in, list changed (or first visit) | **One** decrypt. |
| Signed in, that decrypt declined earlier in this tab session | **None.** |

`nip44SelfAvailable` reads the signer's capabilities locally (NDK's NIP-07, NIP-46 and private-key signers all answer without a request).

## The Gate

The decrypt is the widget's existing `decryptOwnList`: the favorites list's own gate, which returns only a plaintext that is an array of string arrays and so never the wallet backup. **`window.LBLogin` gains no method.** Before the widget is asked, the page holds the event to `isOwnDontRecommendEvent`: kind 30078, the session member as author, this `d`, a non-empty content. The read has already checked kind, author, `d` and signature, so this gate is the second line.

Nothing in `login-widget/src/lib/siteApi.js` changed and the widget was not rebuilt. The Coordinator's pre-merge check still covers the branch: the new endpoint field and a new reader of a private event.

## The Rails

- **The homepage** (`discover.js#paintPersonal`) reads the list beside the favorites. It uses the copy at once, or waits for the first read within the favorites' wait, and passes the list to `paintRecommended`. A list opened after the paint arrives as `ob:dont-recommend` and repaints the rails.
- **`/booster#recommended`** (`booster-page.js#repaintRecommended`) does the same, for the owner only.
- **Both** send `exclude` to the endpoint and run `filterRecommendations` on the answer as a backstop. The backstop catches a list past 500 entries, or an answer asked before the list was opened. A Because rail that loses every row goes; its seed stays a seed.

## The Endpoint

`POST /api/v1/recommend` takes an additive `exclude: { feeds: [guid], publishers: [guid], items: [{feed, item}] }`:

- **Cleaning.** At most 500 of each, lowercased and deduped; bad entries are dropped, as `favorites` are.
- **A song is a pair.** `items` names the song under its album, `{feed, item}`, never the item guid alone, as the keys do. `excludeBody` builds it from the item claims.
- **Where it applies.** The list is applied in SQL before the `LIMIT`, so a rail still fills. Feeds and artists cover the podcast and album lists and the Because rails' rows, through `LOWER(p.podcast_guid)` and `LOWER(COALESCE(p.publisher_guid, ''))` `NOT IN` a bound `json_each`; all three kinds cover `songs` in each of its three sources (`functions/_shared/song-recommend.js`), the pair through `json_extract` on the bound array.
- **Not stored, not logged.**
- **Without `exclude`.** An absent, empty or all-invalid `exclude` runs the statements, bindings and bytes of the endpoint before Don't Recommend, the `songs` statements and field aside. A list that names only songs runs the album and podcast statements as if there were none. `test-dont-recommend.mjs` proves both against 635a2b39, read out of git.

## Tests

`scripts/test-dont-recommend.mjs` (see `docs/tests.md`).

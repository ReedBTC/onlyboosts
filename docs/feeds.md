# The Feeds: Range, Sort, Rank, Language, Search

*Split out of `CLAUDE.md` on 2026-08-29, when that file passed its size budget.
This is the authority for the subject; `CLAUDE.md` keeps the rules a change would
break and points here for the arguments and the measurements. Nothing was rewritten
on the way across — `git log -S <symbol> -- CLAUDE.md` still finds any paragraph
that used to live there.*

---

> **2026-10-21.** The feeds are pages now (`/podcasts/shows`, `/music/albums`,
> `/boosts` …) and the view rides the query string, not the hash; see **The
> Chart Pages** in CLAUDE.md. The sections below describe the mechanism as it
> was built; the range, sort, rank, language and search rules are unchanged.

### Range and sort

Every feed carries a range and a sort dropdown, built by
`assets/js/feed-controls.js`; each renderer passes its own tooltips.

| | Range filters on | Sorts |
|---|---|---|
| Episodes / Songs | when it was **boosted** (`b.ts`) | chart rank / latest boost / latest episode / most boosters / most boosts / most sats |
| Boosts | when the boost was **sent** (`b.ts`) | latest boost / largest boost |
| Shows / Albums | when the show was **boosted** (`b.ts`) | chart rank / most boosters / boosts / sats / recently boosted |

**⚠️ `range` MEANS BOOST TIME, EVERYWHERE — one reading since 2026-08-31.**
Reed's call, retiring the air-date reading the episode feeds inherited from
Local Bitcoiners (where it served a different purpose). What forced the
decision was measured on the music side: 612 of 618 boosted tracks are older
than 30 days, so "released in this window" was a structurally near-empty
filter — Songs · 1W sat blank while 21 tracks were boosted that week. The
consequences carried through, not merely relabelled: a windowed episode view
now AGGREGATES over the window's boosts (`aggEpisodes`, the follows POST's
own path), so a 1W card's sats, boosters and inline drawer notes are the
week's, never the all-time totals filtered to recent releases; the detail
rollups window the same way client-side (`windowEpisodeItems`, which rebuilds
each surviving item's figures from the window's boosts and drops the API's
all-time `totals`). Air date survives as the **Latest episode** sort and as
the date printed on the card — chronology by release is still a view, just
not a window.

The note feed's shorter menu is not an omission — a card there is one boost, so
"most boosters" has nothing to count. **It lost "Latest episode" on 2026-12-01**,
Reed's call ("this is a boost list"): ordering every boost on the network by its
episode's air date says little there. A show's `#boosts` keeps that sort, where
it is how a podcaster reads the latest episode's boosts first.

**Every feed offers 1W/1M/1Y/All.**
On the ranked feeds the range is a **query parameter** — `RANGE_DAYS` in
`functions/api/v1/episodes.js` and `…/podcasts.js` — so a wider window is a
different `WHERE` clause and costs nothing. **Those two tables and
`RANGE_OPTIONS` move together, or a range button answers 400.** The note feed
**walks** its window instead (`ensureCoverage`), and at ~38 boosts a day a year
is ~13,900 rows: ~70 sequential requests before the first card paints.
**⚠️ THE BOOSTS NOTE FEED GOT ITS 1Y ON 2026-08-23, AND NOT BY GAINING A
QUERY.** *Reed's call, on seeing it missing beside the members wall's four
buttons.* `/api/v1/boosts` does take `since`, but `globalBoostReader` still does
not pass it — a `since`-bounded page returns no cursor, so the client could not
page back **out** when the reader widens the range again. What 1Y got instead is
**the treatment All already had**: it is not pre-walked, and (since 2026-12-01)
a non-chronological sort on it is the server's query, below.

**⚠️ `needsCoverage()` IS A FACT AND `shouldPreWalk()` IS A POLICY, and they are
separate on purpose.** The first says the loaded corpus does not yet reach the
window's cutoff; the second says we will sit and page until it does. Folding
`1y` into the fact takes the **load-older button** away from it too, because
that button is gated on the same condition — and a 1Y view that neither walks
nor offers to load more is a window the reader can never fill. `UNWALKED` is
the policy's whole content.

**⚠️ AND THE COUNT LINE KEYS ON COVERAGE, NOT ON THE RANGE.** `rangeKey !== 'all'`
was right while every bounded window was pre-walked, and would have made a
half-loaded 1Y claim completeness.

**Sorting is over the selected window, so a bounded window is paged in completely
before it's painted**; otherwise "largest boost" would rank whichever pages
happened to be loaded. A bounded window that's fully covered therefore has **no**
load-older button.

**⚠️ ON ALL AND 1Y THE SERVER SORTS (since 2026-12-01).** Those two windows are
never walked (`UNWALKED`), and until that day a non-chronological sort on them
ranked only the rows loaded, with a count line saying so. Reed found it anyway:
"Largest boost" on Global · All topped out at 90,000 sats, the largest of the
newest 200, against a 2,100,000-sat boost in the index. A caveat on the main use
of a sort is not a fix. So `sort=sats` is now an order of `/api/v1/boosts` and
`/api/v1/boosts/follows`, with a keyset cursor that resumes it (`BOOST_ORDERS`,
`orderCursorWhere` in `_common.js`), and the feed opens one
`orderedBoostReader` per window that appends pages in the order they arrive. 1W and 1M still walk and sort in the browser, which is
complete for them. A cursor minted for one order is a 400 on another, because
quietly restarting at page one would loop a paging client. `sort=sats` is served
by `idx_boosts_sats (sats DESC, created_at DESC, event_id DESC)`, which matches
its ORDER BY tiebreakers included (measured on a copy of the corpus: 1.1ms
against an 81ms full sort without it; live on D1 since 2026-12-01, applied by the
collector agent on Reed's go). **⚠️ But not for a short window**: given the index,
SQLite walks it for every unfiltered size query, and finding the top boosts of
one week that way walked 1,385 rows for the nav ribbon's five against 238 for
reading the week by time. So a window of 31 days or less orders by `+b.sats`
(`SATS_BY_TIME`), which the index cannot serve; 1Y and All walk the index (5
rows against 17,358 at 1Y). `test-boost-orders.mjs` checks the plan the shipped
query gets for each.

**⚠️ THE DETAIL PAGES' `#boosts` SORT IN THE BROWSER, OVER EVERYTHING.** `/show`,
`/artist` and `/booster` fetch the subject's whole history (`?corpus=1`) on the
first control press and sort and search it there; `/episode` already holds every
boost to the episode. Until 2026-12-01 that corpus was one response capped at
2,000, and Bitcoin And (2,607 credited rows) and one booster (2,189) had passed
it, so their oldest boosts could not be sorted, searched or reached. The cap is a
page now (`CORPUS_PAGE`, `corpusCursorWhere` in `_common.js`) and
`fetchWholeCorpus` in `boost-corpus.js` follows `next_cursor` to the end. A
credited corpus can list one boost twice (once per side of a song split), so its
order and cursor carry the credit role as the last tiebreak.

**Neither Boosts scope pages backwards hunting for matches any more.** The D1
query answers in one indexed hit, so an empty first page genuinely means empty.

### Ranking, And The One Definition Of It

**`assets/js/rank.js` is the site's single definition: standard competition
ranking (1-2-2-4).** A rank is the count of rows **strictly ahead, plus one**;
ties share the better place and the next distinct value skips the whole group.
It is two-sided and dependency-free, so the edge and the browser number a card
identically. The full argument, and the dense-ranking measurement that was
rejected, is under **The Rank Line In The Stat Tiles**.

**⚠️ The `T` is on every surface, in two forms.** A feed card prints `T4` beside
the card; a detail-page tile prints `T#4` in its chip, because the tile stands
alone where the card sits in the list it is a rank on. `T4` is golf's own form —
`T#4` would be the two conventions stacked. `rankLabel()` in `rank.js` owns both.

**⚠️ `tied` is only as complete as the rows the caller holds, so the last card of
an open-ended feed cannot see a tie continuing into rows not yet fetched.** That
direction of error is the safe one — the rank is still right and the row simply
does not yet disclose its tie — and both feeds re-sync their painted labels after
an append (`syncRankLabels`), because appending does not re-render what is
already on screen. `feeds-podcasts.js` also patches the **seam**: the server
painted the adopted block's last card without knowing what followed it, and that
card is not in `items` to be re-labelled. The `/episode` and `/booster` rollups
need none of this — `view` is their whole ordering, so every tie is marked on the
first paint.

**⚠️ THE OPENING HOMEPAGE FEED TIES HEAVILY, AND THAT IS THE DATA RATHER THAN A
BUG.** Measured against production on 2026-08-18, the first thirty cards of
Episodes · Global under the default sort (Most boosters) number:

```
1 2 3 4 5 T6 T6 8 T9 T9 T9 T12 ×6 T18 ×13
```

Booster counts are quantised — 29, 27, 25, 23, 22, 21×2, 20, 19×3, 18×6, then
**17 thirteen times** — so the bottom thirteen cards of the page genuinely share
18th. Those cards were always tied; ordinal ranking numbered them 18 through 30
as though they were not, and competition ranking is what discloses it. If it ever
reads as too heavy the honest levers are the default sort or a depth past which
no numeral is painted, **never softening the tie marking**, which would put the
invisible tiebreak back in charge.

**⚠️ `competitionRanks` assumes the list is ALREADY ORDERED BY THE VALUE IT
RANKS.** Hand it rows in another order and it returns confident nonsense rather
than an error. Every caller satisfies it by construction (the API returns the
page in the active sort, and `episodeRankValue` reads the same aggregate the
endpoint ordered by), but a new caller has to check.

**⚠️ `.pcast-rank`'s `min-width` is an alignment floor.** Each card is its own
flex row, so a wider numeral pushes that card's artwork right and the run stops
lining up. The `T` costs about a character, which is what took it from 1.6rem to
2.3rem (1.2 to 1.8 on a phone).

**⚠️ The client can compute this with no new server field, and that is what
makes it cheap.** A competition rank is the position of the first row sharing
your value, and the ranked feeds page forward from offset 0 and only ever
append, so the browser always holds every row ahead of the one it is numbering.
A `RANK()` window over the default listing was **not** used: the `q=` path's
window already reads ~31k rows against ~200 for a plain page, and that shape is
documented as not for the feed.

Four renderers stamp it, all through `competitionRanks`:

| | |
|---|---|
| `functions/_shared/episode-cards.js` | the edge's card page; `page` is a prefix from 0, so no seed |
| `feeds-podcasts.js#renumber` | Episodes / Songs, **with a seed** — see below |
| `shows-feed.js#rebuild` | Shows / Albums; never adopted, so no seed |
| `episode-section.js#stampRanks` | the `/episode` and `/booster` rollups, whole corpus in memory |

**⚠️ `lastRank` / `lastValue` ride the homepage's state element**, and they exist
for exactly one case: the homepage **adopts** thirty server-rendered cards as
markup with no data behind them, so when it fetches page two it holds no row
ahead of the first one it must number. A tie straddling that seam would restart
as a new run and every card below it would be off by the size of the tie. Both
are cleared wherever `adoptedCount` is, since they describe cards no longer on
screen.

**⚠️ `episodeRankValue` reads `totals` before the built fields**, and that is
the correctness half rather than a preference: `boosts.length` is the inline
note count, **capped at 50 per episode** by `include=boosts`, where `totals`
carries the true aggregate the server ranked by. Comparing capped counts reads
two episodes with 60 and 55 boosts as tied. It lives beside `EPISODE_SORTERS`
and `RANKED_SORTS` in `episode-card.js` so all three move together.

**⚠️ The `q=` paths use `RANK()`, never `ROW_NUMBER()`, and carry NO tiebreak
inside the window.** The tiebreak stays on the outer `ORDER BY`, where it makes
paging a total order; inside the window it would hand every member of a tie a
distinct rank again. A searched card has to agree with the number the same card
carries on the unfiltered feed. Verified against `bots/global-boost-scan/d1/schema.sql`
in local sqlite: 400 random corpora x 3 sorts, SQLite's `RANK()`, `competitionRanks` and
a brute-force reference all agreeing, plus the split-page seam.

### The OnlyBoosts Charts

The site's composite ranking, `sort=chart`, shipped 2026-08-31 to Reed's spec.
It is the ranking the definitive published lists (a Top 100 of all time, a Top
10 of the week) will be read off, and the point of it is that the formula can
be stated completely in two lines:

- **Content** (a show, an episode, an album, a song, an artist): rank in sats
  + rank in boosts + rank in boosters, summed; **the lowest total is first**.
- **A member** (npub): rank in sats + rank in boosts + rank in **shows
  boosted**, the npub breadth key, since a person has no booster count.

Each component rank is the site's standard competition ranking (see the
section above) computed over the same corpus the request names: the medium
partition, the range window, the language filter, the follow set on a POST.
The method has prior art worth naming when asked: sailing's Low Point System
and cross-country team scoring are rank sums, and the BCS standings averaged
component rankings for fifteen years. The user-facing name is **OnlyBoosts
Charts**; the sort menu label is **Chart rank**.

**Ties in the total break by the breadth key (boosters, or shows boosted),
then sats, then boosts; a row still tied after that shares its place and
prints `T#`.** Reed's spec, 2026-08-31: audience size settles a tie before
generosity does. It should be noted that the boosts level is provably
unreachable (equal sats and breadth values force equal component ranks, so an
equal total then forces equal boosts); it is kept because the published spec
names it, and it costs one ORDER BY key.

**⚠️ CHART RANK IS THE OPENING SORT ON EVERY RANKED FEED SINCE 2026-08-31**
(Reed's call, the second half of shipping the Charts): Shows, Albums, Artists,
Episodes and Songs, both scopes, the landing feed (`FEED.sort` in
`functions/index.js` — the three-declaration rule applies, and
`test-server-render.mjs` runs against a `sort=chart` capture now) and the
members wall. The default is elided from the hash, so the bare `#shows` is the
chart view's address; a link carrying an explicit `sort=boosters` still opens
exactly what it says. The edge renderer stamps chart cards from the server's
own rank and tie flag (`_shared/show-cards.js`) and emits no boundary seed,
the client renumbering nothing under this sort.

What a change would break:

- **⚠️ THE STANDING IS THE TUPLE, SO THE TIEBREAK LIVES INSIDE THE `RANK()`
  WINDOW** — `(score, breadth DESC, sats DESC, boosts DESC)` — where every
  single-column sort keeps its tiebreak OUT of the window as a paging order
  that must never decide a standing. Both rules are deliberate and they are
  opposites, because here the tiebreak IS the published standing. Only rows
  equal on all four share a place.
- **⚠️ EVERY CHART ROW CARRIES `rank` AND `tied` FROM THE SERVER, and the
  renderers never renumber chart rows.** A tuple standing cannot be re-derived
  client-side from any single figure, so the chart sort rides the same
  server-rank path a `q=` search always used: `renumber()` and
  `syncRankLabels()` return early, `markSliceTies` never runs, and the tie
  flag is corpus-true rather than slice-local.
- **The formula is in the open on every row**: `chart: { score, sats, boosts,
  boosters|shows }` beside the rank. Transparency is the feature; do not trim
  it to save bytes.
- **⚠️ `q=` KEEPS RANK RETENTION, AND `peers` IS COUNTED BEFORE THE FILTER**,
  so a searched card agrees with the unfiltered feed and a tie flag survives
  its partner being filtered out (`test-charts.mjs` pins the TieOne case).
- **One spelling, `chart`, on all four endpoints** — `/api/v1/podcasts`,
  `/api/v1/episodes`, `/api/v1/publishers`, `/api/v1/members` — so the
  `count`/`boosters` wart has no sibling.
- **Follows feeds order by chart and print no rank numbers**, the standing
  `showRanks = scope !== 'follows'` rule: a follows corpus must not tell a
  reader their favourite show is "#1".
- **The members wall opens on Chart rank** (Reed's call, 2026-08-31,
  superseding the 2026-08-23 `shows` default — see `members-board.js`), and
  the wall's chart carries the same publisher exclusion as its listing.
- **The detail pages draw a Charts window STRIP above the stat tiles** (the
  single all-time line until 2026-08-31; Reed's pick, option A of the windows
  design pass): Week · Month · Year · All time, each cell that boost-time
  window's chart place from `feedRanks(...).chartWindows`, computed by the
  same windowed GROUP BY the endpoints run so a cell agrees with the feed
  view its link opens (`?sort=chart&range=1w` — the hash already addresses
  it). The top-100 `RANK_CUTOFF` applies per window; a window past it is a
  dash `<span>` whose tooltip says which dash it is (outside the top 100, or
  no boosts in the window), and the strip is withheld entirely when no
  window charts. The label links to `/about#charts`. The all-time cell wears
  `--brand-tint`: the rolling windows are the news, all time is the record.
  `/booster` overrides every cell's target and the breadth wording
  (`chartHref`, `chartBreadth`), its chart living on the members wall.
  **Since 2026-09-03 the strip is also the tiles' window selector** (Reed's
  ask): `feedRanks(...).windows` carries each window's figures and component
  ranks, the renderer ships one row of tiles per window with all but All time
  `hidden`, and `initStatWindows` in `detail-page.js` swaps them on a cell
  click. The tint marks the selected cell now rather than the all-time one,
  and the "Rank on the all-time … feed" caption is gone. See *The Rank Line
  In The Stat Tiles* in `docs/detail-pages.md`.
- **⚠️ COMPUTED AT QUERY TIME, DELIBERATELY — no collector precompute.** The
  Follows path can only be computed per request, so the query-time SQL must
  exist regardless, and a precomputed Global table would be a second
  implementation of the one definition. Measured cost is a window scan over
  corpora of a few thousand aggregated rows. If a live measurement ever says
  otherwise, the escape hatch is a chart table pushed through `d1_sync` the
  way podroll replaces wholesale.
- **A chart score is corpus-relative** (the Borda property): adding or
  excluding one row can move others' scores, and a range or language filter
  re-ranks from scratch. Positions are the stable claim; never compare raw
  scores across corpora or weeks. A definitive published list is therefore a
  **snapshot taken at publication time**, not a live query. The year lists
  (`/charts/2026`) take theirs by themselves: fifteen minutes after the year
  closes (00:15 Pacific, Monday 2026-12-28), the first render computes the
  boards once over the closed year and writes them to KV with no expiry, and
  every render after reads that record (`yearBoardsAt` in
  `functions/_shared/year-charts.js`; Reed, 2026-12-26: no longer wait than
  the weekly charts, which wait none; a boost that misses "didn't post in
  time"). Only a complete answer is frozen; only production writes the record (`CF_PAGES_BRANCH` is `main`), and only after a read that answered "nothing there": a failed read renders the closed year live and writes nothing, so it can never overwrite the frozen list. Bumping `FROZEN_SHAPE` is the one
  way a frozen list is recomputed.

**The feed note explains the chart on screen** (2026-08-31, Reed's ask,
replacing the fixed "Ranks based on every boost in the index" line): `viewNote`
in `assets/js/feed-note.js` composes the line above the search box from the
live view — what orders the list, plus a corpus clause only when the corpus
deviates from all time/Global — and the chart sort appends an ⓘ (`CHART_INFO`)
linking to `/about#charts`, where the formula is stated in full. That section
anchor is now an address in the wild, frozen the way `/about#membership` is.

`scripts/test-charts.mjs` owns the correctness: brute-forced expectations from
an independent implementation of the rule, a micro-corpus that inverts if the
tiebreak chain is reordered, and it was confirmed red on four mutations (the
tuple tiebreak removed, the chain flipped in members.js and in feed-rank.js,
and `peers` counted post-filter).


**The weekly boards since 2026-11-21.** The Charts page carries three weekly
Top 10s: Podcasts (`shows`), and on the Music view Songs above Artists. Songs
came back for the OnlyBoosts podcast, which counts the week's Top 10 songs
down; `songs` joined `WEEKLY_KINDS`, `ONES_KINDS`, the card frames and the og
name allowlist together, and the collector's card bot must learn the kind
before a Songs share carries its own image (until then the share modal gets
the banner fallback and refuses it as the board). Each podcast row on a weekly
or year board carries the week's (or year's) **top episode**: the one with the
most boosters, then sats, then boosts (`attachTopEpisodes` in
`week-charts.js`); the 720x900 card frames leave it off, since their rows are
measured to the pixel.
#### The Charts Page

**⚠️ TORN DOWN ON 2026-09-04**, Reed's call, two days after it shipped
(2026-09-01, merge 14cbb08): the boards moved onto the homepage (below), which
made the page a second copy of three things one tab over. `/charts` and
`/charts/<date>` 302 to `/#shows`; the five card frames under
`/charts/<key>/card/<kind>` stay, being the collector bot's contract;
`week-charts.js` still serves the queries behind `/api/v1/charts`. The
renderer's page half (`sectionHtml`, `memberSectionHtml`, the stepper, the
masthead, `charts-page.js`) is in git before the teardown commit. What follows
is the design record as it stood.

`/charts/<YYYY-MM-DD>`, edge-rendered by `functions/charts/[[path]].js` on the
`/hpw` URL contract: `/charts` 302s to the live week, a mid-week or future date
302s to its canonical Monday, garbage and pre-index weeks 404, HEAD is
answered. One page carries three pairs — the **Shows** and **Artists** weekly
Top 10s on the chart rule, and the **Members 40 HPW board** — each beside a
**Weeks at #1** companion, the leaderboard idiom one URL scheme over.

- **⚠️ SINCE 2026-12-05 (branch `billboard-columns`) THE CONTENT BOARDS CARRY
  BILLBOARD'S COLUMNS AND NO WEEKS AT #1.** "Last on chart" (the rank and
  when: "#8 last week", "#4 3 weeks ago", "New this week") and weeks on chart
  per row, with the chart apps' ▲▼ under the position against last week, green
  up and red down (`--ok`, `--danger`), at every width; peak was dropped
  (Reed: little signal). The history is `chartRuns` + `chartHistory` in `week-charts.js`, behind
  `?history=1`; every completed week's Top 10 cached in KV per kind, keyed by
  the live week; the Monday rollover is seeded from last week's record plus
  the one week that completed, never the whole corpus, and read alongside the
  board rather than after it). A failed history read leaves the API board
  uncached and without columns, and makes the week card frame answer 503 so
  the bot keeps its last good card; the bot hashes `?history=1`'s rows. The Shows, Artists and Songs Weeks at #1 boards, their
  `weeks-at-1` endpoint kinds, card frames and PNG names were retired (Reed:
  weeks on chart says more); only the members' Weeks at #1 remains. The week
  share card is the page's board, at an 18px base. Songs lead `/charts`.
  Each `/charts` board has a link button beside the picture button
  (`pageLink` in `mountShare`, `shareChartLink` in `hpw-share.js`): the share
  sheet on a touch screen, a copy and a toast on desktop, the section's own
  address whatever week is shown. Older paragraphs below describe what came
  before.

- **⚠️ ONLY SHOWS, ARTISTS AND MEMBERS ARE ON THE PAGE.** *Reed's call,
  2026-08-31, the day it shipped with five*: the episode-level charts
  (Episodes, Albums, Songs) are too sparse to be interesting yet.
  `week-charts.js` still serves all five content kinds and
  `test-weekly-charts.mjs` still covers the retired three at module level, so
  restoring one is a `PAGE_KINDS` element plus a `COPY` entry, not new
  queries.
- **The week is the 40 HPW week**, Monday 00:00 US Pacific.
  `assets/js/pacific-week.js` cuts it in JS and `pacificOffsetSql` (exported
  from the hours endpoint for this) cuts it in SQL; nothing restates the DST
  rule.
- **The content ranking is `sort=chart` and nothing else.**
  `functions/_shared/week-charts.js` applies the endpoints' exact ladder —
  component ranks, tuple tiebreak inside the `RANK()` window — to a bounded
  calendar-week window, the one corpus shape the feed endpoints do not serve.
  `weeksAtNumberOne` is the same ladder `PARTITION BY wk`, counting the rank-1
  holder of every completed week.
- **⚠️ A WEEKLY ROW PRINTS COMPONENT RANKS, NOT RAW FIGURES.** *Reed's ask,
  2026-08-31*: the sats and booster figures took too much of the row, so each
  row carries its standing in the three components as `#3/#5/T#9` under a
  `rank in sats/boosts/boosters` column head (`.cb-colhead` / `.cb-ranks`),
  the head carrying the feed note's ⓘ to `/about#charts`. The `#` is the
  detail tiles' chip form, on the site's own bare-vs-# line (`rank.js`):
  these are standings in orderings that are not on screen, where the left
  column's bare position belongs to the visible list. Without both cues a
  triplet like `8/8/7` reads as counts. A component `T` is computed over the
  whole week's corpus — the `peers_*` window counts in `weeklyChart` — never
  over the visible ten. **Since 2026-11-29 (Reed's ask) the `/charts`
  boards add the raw figures back as one small line under the triplet**
  (`weekRowHtml(kind, r, { figures: true })`, passed by `charts-block.js`
  alone): sats, boosts and boosters behind the rails' three icons, rounded
  by `tightFigure` ("1.2k", "15k", "123k"), the exact count in each
  tooltip. The share cards, `/charts/<year>` and the #40HPW boards print none.
- **The Members pair ranks by HOURS, not the chart rule.** Its left board is
  `hoursBoard` rendered through `hpw-board.js`'s own `boardHtml`, identical
  to the tab's weekly 40 HPW board by construction; `hpwWeeksAtNumberOne`
  restates the hours endpoint's corpus rules (the (booster, episode) dedupe,
  usable durations only, `PUBLISHERS` excluded) and credits the hours leader
  of every completed week. Its rows wear the `.hpw-*` classes outright.
- **⚠️ WEEKS AT #1 COUNTS COMPLETED WEEKS ONLY**, on every companion. The
  live week's #1 can still change, so crediting it would hand out a week that
  might be taken back by Sunday; the weekly board beside it is where the live
  race shows. A week whose #1 is a tie credits every holder — the standing
  genuinely is shared.
- **The week picker is the tab's own.** The Function ships the `.hpw-nav`
  stepper with arrow LINKS and a static label (the no-JS page steps);
  `assets/js/charts-page.js` upgrades the label into the Members tab's picker
  — same segmented group, same `.pcast-sort-menu` — navigating to the picked
  week's page. The menu is built only when the server disclosed
  `data-charts-first`, the tab's own no-guessing rule.
- **The content boards restate the 40 HPW grammar** (`.cb-*` in
  `assets/css/chart-board.css`, kept in step with `hpw-board.css` by hand,
  the `.mb-shell` seam), with square art in place of the round face and the
  server's own rank and tie flag printed through `rankLabel` — a tuple
  standing the renderer never renumbers.
- **The renderer is two-sided since 2026-09-03** (`assets/js/chart-board.js`,
  moved out of `functions/_shared/` when the boards joined the homepage): the
  page, the homepage blocks and the card frames paint one function.
- **⚠️ THE PAGE IS COMING DOWN.** *Reed, 2026-09-03*: once the boards live on
  the feeds (below) the page is torn down, along with the CHARTS wordmark
  links. Nothing new links to it; the card frames under `/charts/<key>/card/`
  are routes in the Function and stay.

#### The chart blocks on the feeds

*2026-09-03, Reed's ask.* The three default feeds — Shows under Podcasts,
Artists under Music, and the Members tab's boosts — each read the same way:
the chart, then the search, then the sortable feed. On Shows and Artists the
chart is a block above the panel (`.charts-block` in `index.html`, one per
kind, shown by CSS for that kind's two scopes and hydrated by
`assets/js/charts-block.js` on the feed's first activation through the same
two entry points the members boards use): the #40HPW pair's grid holding the
week's Top 10, **with the week picker in its title**, beside Weeks at #1.

- **⚠️ THE LAST ANSWER PAINTS FIRST** (Reed, 2026-12-23: the Charts page
  was slow to load; "load the cached version and then lazy load any
  updates"). Each board on `/charts` (the weekly Songs, Podcasts and Artists
  charts, and the #40HPW boards) keeps the answer it opened on in this
  browser (`assets/js/last-answer.js`, `localStorage` under `ob-last:`). On
  the next visit, if that copy is under a day old, it paints at once and the
  fresh answer replaces it through the same line as before; the picker and
  the share button are wired on the fresh paint. A copy that will not paint
  is dropped inside its own guard; a failed refresh leaves the kept board up
  with a line saying it is from the last visit (nothing on `/charts` asks
  again, so the next visit is the retry). A first visit is unchanged, and the
  kept copy still waits for the board modules to load. Measured from the
  server that day, not from a phone: the page's HTML in about 0.3 s, each
  board's endpoint in 0.15 to 0.7 s, mostly edge-cache misses
  (`/api/v1/members/hours?range=all` never hit). The copy is per-viewer and
  best-effort: blocked storage paints as before.
  `scripts/test-last-answer.mjs` holds it.
- **⚠️ THE LIVE BOARDS ARE SERVED FROM KV AND REFRESHED BEHIND THE READER**
  (Reed, 2026-12-27: a first visit was still slow). The edge keeps a board
  60 s; past that, each board's endpoint waited on D1, measured on production
  that day at 0.2 to 1.3 s for the weekly charts, 0.4 to 1.9 s for this week's
  #40HPW board, 1.2 to 1.8 s for Proof of #40HPW and 0.7 to 1.2 s for Weeks at
  #1. Now `liveBoard`, `liveHours` and `liveOnes` keep each live answer whole in
  KV (`functions/_shared/stale-kv.js`, feed-rank.js's chartTable rule lifted):
  a copy under two minutes old (the collector's tick; an hour for Weeks at #1,
  which counts completed weeks) is the answer, an older one is served as it is
  and recomputed through `waitUntil` under a lock, and the key carries the live
  week, so the Monday rollover is a miss computed on the spot and last week's
  board is never served as this week's. A past week stays the edge's alone; an
  answer whose history columns failed is never kept; the `/hpw` pages and the
  card frames call the board functions directly and are unchanged. A board can
  therefore be one refresh behind the collector, at most two minutes plus the
  time since the last reader. `scripts/test-weekly-charts.mjs` holds it.
- **The data is `GET /api/v1/charts/<kind>?week=` and
  `GET /api/v1/charts/<kind>/weeks-at-1`** (`functions/api/v1/charts/`), the
  page's own `week-charts.js` queries behind JSON, in the hours endpoint's
  envelope shape (`week_start`, `current_week`, `first_week`, `is_current`) so
  the picker reads either endpoint alike and the collector's bot steps weeks
  the same way. `members` is served for weeks-at-1 only; its weekly board is
  the hours endpoint.
- **The picker is `assets/js/week-picker.js`**: `pickerHtml` and the delegate
  (`wireWeekPicker`) extracted from `members-board.js`, plus `flipHtml`, the
  same stepper over the Members tab's two stacked all-time boards. A Weeks at
  #1 row's "Last:" week is a jump button on the homepage (no `weekHref`) and a
  link on the page.
- **Every board has the share button** (`hpw-share.js`, generalized: the
  image, link, alt, tag, filename and placeholder are options with the 40
  HPW board's defaults). The image is the collector's card
  (`/api/og/charts/<key>.png`); **the link is the tab the board lives on**,
  live or past, since the Charts page is going away; the tag is `onlyboosts`.
- **The card frames** are `/charts/<date>/card/shows|artists` and
  `/charts/weeks-at-1/card/shows|artists|members`, rendered through
  `functions/_shared/card-frame.js` — the hpw card's frame, shared — with
  `data-card-list` on the list for the bot's clip guard. The PNGs land in the
  shards tree under `charts/` (`shows-<date>.png`, `artists-<date>.png`,
  `<kind>-weeks-at-1.png`) and `/api/og/charts/<name>.png` proxies them on the
  hpw route's rules. **The collector side shipped the same day** (the bot's
  commit fa2e0b6 on the collector's main): live week plus the twelve most
  recent for Shows and Artists, the three weeks-at-1 boards every cycle,
  hash-gated, the clip guard reading `[data-card-list]`. Until this branch
  is live the bot logs the chart family as a skip on the 404s and the hpw
  cards keep rendering; the first cycle after deploy renders ~27 boards in
  about 30s, checkpointing so it can span two ticks. The measured row
  ceilings are in `functions/_shared/card-frame.js`.
- **Client-rendered, deliberately**: the Shows panel is the front door and
  its first-view budget is the cards'; a crawler had the page for these rows.
- **⚠️ AN UNTITLED SHOW IS ON NO CHART BLOCK, AND ONLY THERE.** *Reed's
  call, 2026-09-11*, off a screenshot of the week of 2024-07-22: seven of the
  Shows chart's ten rows read "Untitled show", guids the collector holds
  boosts for and Podcast Index cannot identify. `TITLED` in
  `week-charts.js`'s show level (`COALESCE(pc.title,'') <> ''`) drops them
  from the week's Top 10 and, because Weeks at #1 is tallied from the same
  base, from that board too, so a titled show inherits any #1 week an
  untitled one held; the collector's card bot re-renders the affected weeks
  on its next cycle as their hashes move. The artist level has carried the
  same rule since it shipped. **Everywhere else they stay**: the Shows
  feed's own `sort=chart`, the detail pages' strip, the totals. A boost to a
  show we cannot name is still a boost; a chart is a list of names, and a
  row nobody can name is a row nobody can act on. `test-weekly-charts.mjs`
  holds it with a show that would otherwise take a week.

`scripts/test-weekly-charts.mjs` owns the correctness, brute-forced from an
independent implementation over one fixture boost list, and was confirmed red
on six isolated mutations (the chain flipped, the live week counted on the
content and member sides, the medium filter dropped, the per-week partition
removed, and the member boards' publisher exclusion dropped).

#### The Ranks Line On A Card

*Reed, 2026-12-23:* on the full charts, show "number 1 in sats, number 2 in
boosts, number 5 in boosters" for the time period picked, as the homepage
tiles already do. Under the Chart sort every list card (shows and albums,
episodes and songs, artists, playlists) prints a **Ranks:** line under its
figures: the three places the endpoint computed for the range (`chart` on
the record), in the site's one order, sats, boosts, boosters, each behind its
icon (`rail-tile.js#chartRanksHtml`). It says why a card sits where it does:
Local Bitcoiners topped the month's podcasts from #6 in sats, #2 in boosts and
#1 in boosters. Any other sort computes no places, so the line is absent
there, and the episode card prints it only with its figures (never on
`/booster`). The figures are not buttons here: the homepage's explainer is
wired only on the homepage, and a pressable figure that does nothing is
worse than a plain one. `scripts/test-chart-ranks.mjs` holds it.

### The Language Filter

`assets/js/feed-lang.js`, mounted as a third control on **all four ranked feeds**
and on none of the detail pages. `<language>` is an RSS *channel* element, so it
is a property of the SHOW and an episode inherits its feed's; the collector
stores the primary subtag only (`en`, never `en-US`), because the corpus
describes ~21 languages in 36 distinct raw tags.

**⚠️ NULL IS NOT ENGLISH.** The rule and its numbers are under **Show language:
`language`** below; what it costs this control is that the untagged bucket gets
its own menu row, **"Not tagged"**, sending `lang=unknown`. It is there for the
same reason an unidentified show is labelled rather than dropped: once a reader
has filtered, that row is the only way back to those shows.

**⚠️ `lang=all` IS NOT "no filter"; it is a well-formed subtag that matches
nothing.** `readLang` validates by shape, so `all` passes and answers **0 rows**
(verified against production). `ob-live.js` sends the parameter only when the key
is not `all`, and that guard is the whole of what stands between the opening view
and an empty feed.

**⚠️ The menu is FETCHED, never declared.** `GET /api/v1/languages` is
medium-aware and the two halves disagree, German being 38 shows on the podcast
side against 2 on music, so one shared static list would offer Albums options
matching nothing it can show. It would also go stale silently the first time
anybody boosts a show in a new language. Three things follow:

- **A null menu is a withheld control, not an error**, and there are three ways
  to get one: the endpoint failed, it 404'd, or the feed holds a single bucket.
  All three leave exactly the control bar that shipped before this existed. That
  is also the graceful path while the API half of the feature is undeployed.
- **It is inserted into the bar, never awaited.** On the adopted homepage feed
  there is no first-page fetch to hide behind, so blocking would delay
  `enhance()` and leave thirty painted cards with dead boost buttons.
- **Order in the group is filters then ordering**: range, language, sort. The
  sort pill stays at the right end, where it has always been.

**⚠️ NO LANGUAGE IS FLOORED OUT OF THE MENU, so the menu SCROLLS.** Measured live
on 2026-08-17 the endpoint answers **19 buckets** on the podcast side and 6 on
music, and **ten of the podcast languages are a single show** (ar, da, el, fi,
ja, nb, zh …). Boost-weighted the tail is nothing, which makes a floor tempting;
it is not applied, because hiding the one Japanese show's language makes that
show unfindable by the axis the control exists for, and that is the same
objection that keeps "Not tagged" in the list. Twenty rows is ~600px, so
`.pcast-lang` caps the menu at `min(60vh, 21rem)` and scrolls it. **The real
constraint was menu height, not the length of the list.**

**Changing the language is a QUERY, exactly like the range and the sort.**
Filtering the loaded pages instead would rank a German show against the English
ones it was ranked beside, and could only find the languages inside the prefix
already paged in. Two consequences the site's existing discipline demands:

- **The search carries it**, like the medium and the scope. A suggestion the feed
  then filters to nothing is the documented reason `/api/v1/search` is not used
  by these feeds.
- **The feed note gains a second sentence** rather than a rewritten first one:
  "Ranked by total sats boosted. German-language shows only." One rule covers
  every base the composed note (`viewNote`, 2026-08-31) can produce.
  `-language` is not padding; "English shows" reads as shows from England.
- **`noMatchText` gains a fourth cause, tested FIRST.** It is the narrowest
  filter and the only one whose fix is one press; under Follows plus German,
  "switch to Global" points past the filter actually hiding the reader's show.

### The Bar On A Phone

**⚠️ THREE CONTROLS DO NOT FIT ON ONE LINE AT 375px WITH THEIR DESKTOP LABELS,
and the fix is in the labels rather than the layout.** The bar has 335px inside
its padding; the range is 128px, `Language: All ▾` 124px and
`Sort: Most boosts ▾` 153px, so the group ran 421px and wrapped, putting the
sticky chrome at three rows and 200px with the nav. That is 30% of a 667px
screen before the first card. Two rows was the state before the language pill
existed, and it is the state to hold.

*(Measured while the bar was sticky chrome. Since 2026-09-03 it is the lid of
the active panel's shell and scrolls with the list, so a wrap no longer costs
sticky height; the label rules below still hold, because the lid is the same
width and a two-line lid still reads as one control set where three do not.)*

Under 640px, therefore:

- **Both pills drop their tag.** `Sort: ` and `Language: ` cost 41px and 32px
  and say what the value already implies.
- **⚠️ The language pill inverts: unset it shows its AXIS, picked it shows its
  VALUE.** A bare "All" would sit inches from the range's own All button and mean
  something else entirely, so the unset pill reads `Language ▾`.
- **⚠️ A picked language shows its SUBTAG, and this is the load-bearing part.**
  With the name in the pill only **58 of the 120** sort × language combinations
  fit on one line, because `Norwegian Bokmål` is 141px and `Recently boosted`
  another 141px. `DE` is 48px and takes it to **115 of 120**. The name is not
  lost: it is the menu row it was picked from, and the button's tooltip.
- The last ~15px comes off the range's `min-width` and the pills' padding, never
  off the type scale. Shrinking a label is what makes a control look like a
  different control.

The five that still wrap are all *unset* language plus one of the four longest
sort labels, and they wrap gracefully to a second control line. Closing them
means shortening a sort label ("Recently boosted"), which is product copy and a
separate decision. `.pcast-controls` carries `flex-wrap` for exactly this tail.

**Desktop is untouched.** There is room for the tags there, and `Sort: X ▾` is a
pattern the detail pages share.

**The Boosts feeds have no language axis**: `/api/v1/boosts` and
`/api/v1/boosts/follows` take no `lang`. That is backend work, not a decision.

### The View In The Hash

`#shows?lang=de&range=1m&sort=sats` is a shareable view: the top German shows,
this month's shows by sats. Language shipped alone on 2026-08-17, on the argument
that a language names a body of work where a range and a sort are how one reader
is looking at a list; **range and sort joined on 2026-08-27, Reed's ask**, and
the shape had been left with room for them, so it was the promised extension
rather than a redesign. They ride the ten `PARAM_FEEDS` feeds — every
Shows/Albums/Artists/Episodes/Songs key in both scopes since 2026-08-31 —
and deliberately not the two Members feeds.

**⚠️ A default value is elided, and the elision is the renderer's.** The bare
hash is the default view's address (`#shows`, never
`#shows?range=all&sort=boosters`), and the defaults are the renderers' to own —
**the episodes endpoint spells its boosters ranking `count` where the shows
endpoint says `boosters`**, so the controller validates a sort by *shape* only
(`normSort`) and passes it through; the renderer coerces an unknown key to its
default and reports back, which takes it out of the address bar. `normRange`
holds the real list (`1w|1m|1y`, mirroring `RANGE_OPTIONS`), and `range=all`
folds to no parameter the way `lang=all` does.

The pieces, and the awkward ones are all about a feed that is *already on
screen*:

- **`normLang` in the controller.** `?lang=en-US` normalizes to `en` the way the
  collector normalizes on write. **⚠️ `?lang=all` normalizes to NO FILTER**,
  because the API validates by shape and would take `all` as a well-formed subtag
  matching zero rows.
- **The opening view rides `lb:feed-activate`** into `feeds.js` and on into
  the renderer, so it reaches the **first** query. Applying it after one would
  paint the default feed and then correct itself. The cold load re-reads it off
  three body attributes (`data-feed-lang`, `data-feed-range`, `data-feed-sort`),
  the controller having dispatched during parse.
- **⚠️ A VIEW IN THE HASH REFUSES THE SERVER'S CARDS.** `functions/index.js`
  renders the opening page unfiltered at its own default range and sort, and a
  hash never reaches the server, so `adoptServerCards()` returns null whenever
  `langKey` is set or a URL-supplied range or sort differs from the state
  element's. Adopting would paint the all-time boosters board under a URL and
  controls claiming this month by sats. An explicit `?sort=boosters` that
  matches the server's view is adopted as before.
- **⚠️ `lb:set-feed-lang` and `lb:set-feed-view` exist because a hydrated feed
  cannot be re-loaded.** `feeds.js` runs each loader once, so a URL pasted into
  an open tab would move the hash and leave the cards alone. Each renderer
  module keeps a `LANG_APPLY` and a `VIEW_APPLY` map with **one** listener each,
  so a re-render replaces its entry rather than stacking a second listener that
  requeries twice. Range and sort travel as **one** event so a pasted URL costs
  one requery, and an externally-set view **rebuilds the range/sort controls**
  (the mountLangControl move), each control owning its own pressed/label state.
- **`lb:feed-lang` and `lb:feed-view` report back**, and the controller writes
  the hash from them. So a shareable URL is a side effect of using the controls,
  not something the reader assembles.

**Coercion happens twice, and both are the `#episodes-follows` precedent.** A
feed without the axes drops the parameters; and a value the feed cannot show — a
language with no menu row, a sort key the renderer's table refuses — is dropped,
reported, and taken out of the address bar. The report is what keeps the URL
from naming a view that is not on screen.

**The view does not carry across a feed switch.** Each renderer hydrates once and
owns its own controls, so carrying one would need a command channel into an
already-mounted control; the menus also differ, so a carried value could name
something the destination cannot show. `langByFeed`, `rangeByFeed` and
`sortByFeed` remember each feed's view, so returning to a feed restores both the
view and the address.

### Search

**⚠️ THE PER-FEED SEARCH BOX THIS SECTION DESCRIBES WAS REMOVED ON
2026-10-17** (Reed's call): the nav bar's site search is on every page and
`/search?q=` is the results page, so the three boxes restated one control.
`feed-search.js` and `test-feed-search.mjs` are deleted; the `q=` paths on
the ranked endpoints and their rank-retention rule stay as API behaviour, and
the renderers' pick/query state is still in place, unreachable. What follows
is the design record of the box as it was.

`assets/js/feed-search.js` is the typeahead at the head of every panel, above
the shell whose lid holds the range and sort (Reed's ask, 2026-09-03; it sat
under the bar while the bar was sticky chrome): a search is a thing you do at
the top of a list.

| Feed | Searches | A pick does | Enter does |
|---|---|---|---|
| Episodes / Songs | episode title, plus the show behind it | filters to that one episode | the feed becomes the full result list |
| Shows / Albums | show title, plus the guid | filters to that one show | the same |

**⚠️ THE MEMBERS LOOKUP IS NO LONGER IN THIS TABLE AND IS NOT A FILTER.** It
left the Boosts panel on 2026-08-23, leads the Members tab, and **navigates** to
`/booster/<npub>`. It is the same `mountFeedSearch`, so everything below about
debouncing, aborting and sequence-guarding still applies to it; nothing below
about rank retention or `noMatchText` does — **and it has no Enter-submit**,
deliberately (Reed's call, 2026-08-27: "leave npubs alone"), so there Enter
still takes the top suggestion. See **The member lookup**.

**Typing suggests, picking filters, Enter submits.** Five hits, and nothing in
the list moves until one is chosen — a pick answers "where does my show stand"
with one card carrying its rank. **Enter (2026-08-27, Reed's ask) answers the
other question**: the feed becomes the full scrollable result list for what was
typed, because five truncated hits is not an answer to "what's here about
bitcoin". Three things hold it together:

- **Results mode is the feed's own pipeline with `q=` attached** — the four
  ranked feeds' state gains a `query` beside `langKey`, every page load carries
  it, and the endpoints apply the active medium, range, sort, language and
  scope and page as usual (verified against production: `offset`/`next_offset`
  work on the `q=` path), so "Load more", the range buttons, the sort menu and
  the language pill all keep working *inside* the results.
- **⚠️ Query results are never renumbered.** Each row wears the server's
  `RANK()` over the whole ordering; `renumber()`/`competitionRanks` and the
  tie-sync are skipped. The tie flag comes from `rank.js#markSliceTies` —
  a rank repeated inside the slice is provably a tie, and a partner the query
  filtered out stays undisclosed, the same safe direction the open-ended feeds
  err in.
- **⚠️ `onSubmit` is what flips the box's Enter behaviour**, in feed-search.js:
  with it, suggestions are NOT auto-highlighted (Enter means "search what I
  typed" until the reader arrows into the menu, the submitting-combobox
  convention) and the menu grows a "See all results for …" footer row so a
  mouse-only reader can find it. Without it — the member lookup — nothing
  changed. Clearing arrives as `onPick(null)` either way, and **the renderer
  must reset its corpus when the query drops**, because `shows`/`items` hold
  RESULTS while one is active and `refetchUnfiltered`'s still-in-hand shortcut
  would repaint them as the feed.

**⚠️ Rank retention is the renderer's half of the contract, and it is an
ordering**: sort the range's full corpus, stamp each row with its position,
*then* filter to the picked key, then paint from the stamp. All three renderers
do it in that order. Reversing the middle two steps renumbers the survivor to #1,
which answers a different question.

Two fields, deliberately not the same one: `label` is shown and matched, `sub` is
shown only, `extra` is matched only. Matching what's displayed sounds friendlier
and isn't — the Shows sub-line reads "506 boosts · 12k sats", which made every
show a weak hit for "boost".

**Two backends, and which one a feed gets is not a preference.** `getEntries`
scores a corpus the caller already holds in memory. **It has no caller on the
feeds any more** — the Boosts panel was its one user and its search is gone —
but it is what `#boosts`'s message filter and any future in-memory picker want,
so it stays. Scoring is a ladder (exact / prefix / word-start / substring /
label before `extra`), not a fuzzy distance, because these queries are the
opening words of a name the user already knows. `searchRemote` is for a feed that
**pages a ranked list off the server**, where the loaded pages are a prefix of the
corpus: that is Episodes, Songs, Shows and Albums, where an in-memory index could
only find what the reader had already scrolled past. Debounced at 220ms, every
request abortable, and replies **sequence-guarded as well as aborted** — an
aborted fetch is not guaranteed to lose the race.

**⚠️ The remote source is `/api/v1/episodes?q=`, NOT `/api/v1/search?type=episodes`,
and the choice is forced.** The search endpoint is a flat relevance-ordered
lookup with **no medium filter and no follows scoping**; pointed at these feeds it
would offer Songs inside Episodes, and on a Follows feed every suggestion would
filter to an empty list. The episodes endpoint applies the active medium, range,
sort *and* scope, which is the only way a suggestion is guaranteed to be
something the feed can show. The cost is that hits come back in the feed's
**active sort** rather than by relevance.

**⚠️ A RAW SEARCH STRING IS NOT AN FTS5 QUERY**, and every endpoint that touches
one goes through `_common.js#ftsMatch`. MATCH parses its right-hand side as an
expression language, so `-` negates, `:` selects a column and `(` groups; passing
typed text through raises `SQLITE_ERROR`. Measured before it existed: `q=bitcoin`
answered 200 while `q=rabbit-hole`, `q=foo:bar` and a pasted guid all answered
**500**. `ftsMatch` quotes every token individually and puts the prefix `*`
outside the last closing quote — `"joe" "rogan"*` is an implicit AND of terms
appearing anywhere, where `"joe rogan"*` would demand adjacency.

**Shows and Albums match the guid and the author server-side.** The author is in
`podcasts_fts` beside the title. The guid is **not** indexed there and a pasted
one is all hyphens, so it is tested as a separate equality alongside the MATCH.
That is the only handle on the 33% of shows with no title.

**Notes are left off the typeahead and fetched on the pick.** Measured at 80KB
for 5 rows with `include=boosts` against 4KB without, running while someone is
typing. The pick re-issues the *same* query with notes attached, which is why the
entry carries the `query` that produced it.

**A picked card takes its rank from the server, not from its position.** An
unfiltered page is numbered by position because it arrives in rank order from
offset 0, but a searched card is one row out of a filtered query, so
`loadEpisodePage` stamps `_rank` from the response's own `rank` field.

A pick is a fetch, so it has states an array filter didn't: `pickLoading` paints
"Loading…", a resolved miss paints "Not in this range", and no search at all
paints the empty-window copy. Conflating any two tells the reader something
false.

**The no-match line is a function, not a string** (`noMatchText`), because what a
miss *means* depends on where the reader is standing. On All/Global the truth is
a **coverage boundary**: a show nobody has boosted on Nostr is not in the index
and will not be until someone does. There is no wider view to send them to.
Three strings per medium: `searchNoneAll`, `searchNoneRange`, `searchNoneFollows`.

### The Shows feed

`assets/js/shows-feed.js`. The card is the SHOW where the Episodes card is one
EPISODE — same boosts, rolled up a level. `GET /api/v1/podcasts` answers all
three ranges off D1: on All it reads the precomputed aggregate columns, on 1W/1M
it GROUPs the boosts inside the window. The card cannot tell which one answered.

Two data facts that shaped the UI:

- **462 of 1,384 shows (33%) have no title and no art.** The collector holds
  boosts tagged with their guid but Podcast Index doesn't know the feed. They're
  long tail — median 1 boost, 3.8% of all sats — and the first one doesn't appear
  until #28 on *any* sort. They're kept rather than filtered (real boosts to real
  shows) and labelled "Unidentified show" with the guid, so an unnamed card reads
  as incomplete data rather than a bug.
- **Detail shards ran 3.5KB at the median, 15KB at p90, and 1.95MB for the single
  most-boosted show.** That fetch is retired; the drawer calls
  `GET /api/v1/podcasts/<guid>?boosts=0`, which returns the episode rows only.

**Both ranges fetch the drawer**, with the window passed as `?since=<unix>` so
the rows come back scoped and recounted. A drawer showing all-time figures under
a card showing the week's would contradict the card it opened from.

**Both scopes since 2026-08-31.** The old Global-only constraint died with the
data source that imposed it: the rollup once read a published aggregate
computed over everyone, and ranking moved server-side, so the Follows scope
POSTs the contact list and `/api/v1/podcasts` aggregates the follow set's
boosts per request — the episodes endpoint's own shape, sorts and `q=`
included. Three rules carried over from the episode feeds, plus one new
mechanism:

- **Numerals are withheld on Follows** (`showRanks`): the population is
  whoever you happen to follow, so a #1 would imply a standing that does not
  exist. The order still holds.
- **Adoption is Global-only**, guarded in `adoptServerCards` — the Follows
  panel ships no state element, and the guard keeps that a fact.
- **The suggestions are scoped**: `searchShows` carries the follows list, so
  the typeahead cannot offer a show the feed then filters to nothing.
- **⚠️ THE DRAWER'S CORPUS RIDES THE LIST CONTAINER AS A JS PROPERTY
  (`obFollows`)**, read by `show-card-actions.js` at open time. An attribute
  cannot carry thousands of hex keys, and the drawer must count exactly what
  the card counted. The follows drawer path is
  `POST /api/v1/episodes?podcast=<guid>&since=<unix>` — `podcast=` scopes to
  the one show (and suspends the medium filter, which could only empty a
  single show's list), and `since=` is an explicit boost-time cutoff matching
  the card's window, the `/api/v1/podcasts/<guid>?since=` contract. Global
  lists never set the property, so that path is byte-identical to what always
  shipped.

### The Artists feed

`assets/js/artists-feed.js`, behind Artists in the feed bar — the third Music
sub-feed, shipped 2026-08-30. Music has three tiers of ownership — publisher >
album (show) > song (episode) — and `<podcast:publisher>` is the top one: in
practice the publisher is the ARTIST (Wavlake, Fountain and RSS Blue mint one
publisher feed per artist). The collector resolves the linkage from raw RSS
(Podcast Index carries no publisher field; `bots/global-boost-scan/publishers.py`
is the design record), and `GET /api/v1/publishers` aggregates the boosts to
every show declaring the publisher. Coverage, measured on the full corpus:
386 of 492 music shows (78%) declare one; 182 publishers.

The renderer is `shows-feed.js` minus the adoption machinery and the medium
split, and the two stay parallel on purpose. The card is
`assets/js/publisher-card.js` + `publisher-card-actions.js`, on the show card's
classes and discipline. What differs from the show-level rollups, each a
decision:

- **Both scopes since 2026-08-31**, like Shows and Albums and by the same
  mechanism: `/api/v1/publishers` gained the follows POST (one more WHERE on
  an endpoint that always aggregates), the numerals are withheld on Follows,
  and the drawer's follows path is
  `POST /api/v1/podcasts?publisher=<guid>&medium=music&since=<unix>` — the
  declaring MUSIC shows with the follow set's own figures (music-only since
  2026-08-31, matching the tier), carried to the drawer through the same
  `obFollows` container property the show cards use.
- **⚠️ Music only, hard-wired — no medium parameter because there is no
  choice.** Reed's call, 2026-08-31, REVERSING launch (which counted
  everything a publisher declared, the tier being ownership): the surface
  says ARTIST and sits under Music, so an artist's figures are their music's
  figures on every artist-tier surface — this listing, the follows POST, the
  detail endpoint, `/artist` (its `#shows` section removed the same day) and
  the feed-rank chips. The ~9 podcast-side declaring shows still aggregate
  into Shows/Episodes as ordinary shows. The standing partition reading
  applies, so an unidentified declaring feed is not music and does not count.
- **Always a GROUP BY.** `publishers` carries no precomputed aggregates, so
  All aggregates like the windowed ranges do. 182 publishers over an indexed
  join; the windowed show path already does this work on every 1W press.
- **`lang` runs through the declaring shows' languages**: "German artists" is
  artists ranked by their German albums' boosts, and `lang=unknown` recounts
  over only the untagged half — NULL is not English, here as everywhere. The
  menu is the music facet (`languageOptions({medium:'music'})`), which is this
  feed's facet to within those nine shows.
- **Search is a LIKE, not FTS.** 182 rows do not earn an FTS table; the title
  LIKE escapes its wildcards (`likeEscape`, members.js's rule) and a pasted
  guid matches as an equality. The `q=` path still ranks with `RANK()` over
  the whole filtered ordering — rank retention holds.
- **The card's title links to `/artist/<guid>`** (the page shipped alongside,
  2026-08-30; `show-link.js#publisherPageHref` owns the rule). The drawer is
  the inline navigation: the artist's **indexed** albums from
  `GET /api/v1/publishers/<guid>`, ranked by sats and windowed with the
  card's range (`?since`, the show drawer's contract), each row linking to
  its `/show` page, with the foot linking the artist page. A MIXED drawer —
  an artist who also declares podcasts — renders the medium partition as two
  labelled groups (Albums, then Shows); unmixed drawers carry no labels.
- **⚠️ THE DRAWER IS INDEX-ONLY.** *Reed's call, 2026-08-30.* Nothing without
  at least one Nostr boost appears anywhere on this site — the podroll is the
  one standing exception, and it is not a ranked feed. The first cut listed
  the publisher feed's own catalogue on the podroll's argument and rendered
  ~270 titleless off-index Wavlake rows linking to raw XML. The endpoint now
  reads `podcasts WHERE publisher_guid` — exactly the shows the card's
  figures were computed over — and `albumRowsHtml` has **no external-URL
  branch at all**, so the rule is structural. `publisher_albums` (the
  artist's catalogue file) stays collected and deliberately unrendered; if
  off-index content ever comes to this site, it comes site-wide, not through
  this feed.
- **No boost pill.** `/api/value` resolves through Podcast Index, which cannot
  see most publisher feeds (measured: empty object for Wavlake artist guids).
  A pill that fails for most artists is worse than none; boosting stays one
  drawer-click away, at the album and song level.
- **No album count on the card face** — same reasoning as the episode count
  the show card dropped: a catalogue size is a claim about the artist's work,
  not about boost activity, and the drawer answers it properly.

`scripts/test-publishers-api.mjs` drives both shipped handlers over a
node:sqlite build of the real schema.

### The episode feed adapter

`feeds-podcasts.js` predates this data feed: it groups a flat boost list by
`item_guid` and looks metadata up in side tables, where the feed embeds that
metadata in every boost. `ob-data.js#toEpisodeShape` adapts the data to the
consumer rather than the reverse — rewriting the UI around the new shape would
have cost the boost drawer, the range filter and the five-way sort menu.

Two fields the feed doesn't carry:

- **`feed_id` / `itunes_id`** drive the "listen on" links and the `/api/value`
  split lookup. `/api/value` also accepts `feedUrl` or `podcastGuid` and resolves
  the id server-side, so boosting works; the pod.link / PI links are omitted for
  shows we can't identify.
- **`description` / `enclosure_type`** only exist in the per-show shard, too
  expensive to fetch per card. Cards degrade to no blurb and let the browser
  sniff the audio type.

`toEpisodeShape` also returns a `profiles` map built from the embedded booster
identities, which `renderPodcasts` seeds before first paint.

### Snapshot → card

The feed carries each boost's identity and content but **not the signed event**.
Every surface builds a minimal `{id, pubkey, kind, content, created_at, tags}`
object purely to hand to `buildActionBar` — a projection, not a verified event.
Don't pass it anywhere that assumes a real one.

**⚠️ THE MISSING `sig` HAS BITTEN ONCE.** `handleRepost` embedded the original
note only when `ev.sig` was present, and no surface here has it, so every repost
published from this site was a bare kind-6 with empty content — valid NIP-18 and
still unrenderable, since 98% of boost notes live on `relay.fountain.fm` alone.
Fixed in `b6c0bd4` by fetching the original through NDK. The projection is built
in three places (`episode-card-actions.js`, `boost-note-actions.js`,
`boosts-feed.js`) and each says so; **when a new action is added, decide
explicitly whether it needs the real signed event or only the projection.**

`boosts-feed.js` builds its own card rather than calling
`boosts-thread.js#renderNoteCard`, because that function caches cards by event id
and appends the action bar itself — appending the boost-meta row afterwards would
double up on a cached repaint.

### Every Episode Link Points at `/episode/<item-guid>`

Seven surfaces name an episode and all seven resolve here: the Episodes/Songs
cards (artwork, title, "See all boosts"), `/episode`'s community cards, the
Shows/Albums episode drawer rows, the Boosts cards' meta row, the three detail
pages' boost rows, `/show`'s episode drawer rows, and the URL written into a
published boost note.

**The qualifying rule is the TITLE**, not the guid: 6,682 of the 7,182 episodes
carrying an indexed boost have one. Each surface falls back to what it linked
before rather than emitting a URL that 404s, and the fallbacks differ because
what each linked before differs.

`show-link.js#episodePageHref` owns the rule for client surfaces, next to
`showPageHref` so the two cannot drift.
`functions/show/[guid].js#episodePageUrl` restates it for the server-rendered
drawer rows, and `episode-link.js` restates it again for the note path. **Three
copies of one test, and they must agree**; each is marked.

**No surface on the show page points at boostmebitch.com any more.** "See All
Episodes" went when the podcast drawer became the catalogue (2026-09-04); the
podroll tiles and the catalogue's un-indexed rows went when every Podcast Index
show and episode got a page here (2026-12-11); "See All Tracks" went when the
album drawer became the track list (2026-12-12). The boost note's fallback is
the one BMB link left (`episode-link.js`).

**⚠️ THE NOTE'S LINK IS PERMANENT.** `episodeBoostLink` in `episode-link.js` is
the single owner of the URL written into a published boost note; three surfaces
import it. It resolved to BMB from the fork because OnlyBoosts had no per-episode
page, and the flip was held back until the pages shipped rather than being taken
as a side effect of them. **Notes already published keep pointing at BMB and
always will**: an event cannot be recalled. The URL it emits is **absolute**,
because the string is read wherever the event is rendered.

It returns null (caller sends `''`, template omits both the content link line and
the `r` tag) when there is no episode to point at, which is also what a
**show-level** boost gets. `/show/<guid>` is **not** the episode target: a boost
note is about one episode, so pointing it at the show would drop the part the
reader wants.

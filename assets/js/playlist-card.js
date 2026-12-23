/* THE PLAYLIST CARD — facts half, as an HTML string (2026-12-19, Reed: "treat
 * each playlist as an album"; docs/playlists.md).
 *
 * The album card's discipline and its classes, one tier over: rank, artwork,
 * the title linking the playlist's page, the Nostr figures on its songs in the
 * site's one order (sats, boosts, boosters), the last boost, and a line of
 * what it is (its size and who made it), then a drawer that opens to its
 * songs. A reader who screenshots a playlist card and an album card should see
 * the same component with a different subject. The verbs are next door in
 * playlist-card-actions.js.
 *
 * TWO-SIDED: relative stamped imports, en-US in UTC, no Date.now, no DOM, so a
 * card painted on hydration and the same card rebuilt after a re-sort are one
 * string, and gaining an edge render later is a change to a Function alone.
 *
 * ⚠️ THE BOOST PILL ONLY WHERE THE PLAYLIST HAS A VALUE BLOCK (round three,
 * Reed, 2026-12-19: "If a playlist has a value block, you should be able to
 * boost it ... the same way you'd boost an album"). It is the album card's
 * pill and the album card's handler (show-card-actions.js#onShowBoost), off
 * the card's own attributes: /api/value with the playlist's guid and feed
 * URL, which reads the playlist feed's CHANNEL block, live, at click time.
 * `boostable` (the server's reading of the stored block) only decides whether
 * the pill is drawn; what is paid is never the stored copy. The curator's
 * block never pays a song: a song is boosted from its own row, which pays the
 * song's own block (docs/money-paths.md, Boosting A Playlist).
 */
import { playlistPageHref } from './playlist-row.js?v=ob-v511'
import { episodePageHref } from './show-link.js?v=ob-v511'
import { coverChain } from './cover-art.js?v=ob-v511'
import { htmlEscape } from './nostr-text.js?v=ob-v511'
import { favoriteButtonHtml } from './favorite-button.js?v=ob-v511'
import { num, fmtSats, plural, shortDate } from './show-card.js?v=ob-v511'
import { chartOf, chartRanksHtml } from './rail-tile.js?v=ob-v511'
// Re-exported: playlists-feed.js reads the formatting helpers through this
// module, the arrangement artists-feed.js has with publisher-card.js. ⚠️ An
// import is not a re-export; this line missing is a link-time error that
// takes the whole feed down (the ob-v53 class).
export { num, fmtSats, plural, shortDate } from './show-card.js?v=ob-v511'

const esc = htmlEscape

export const COPY = {
  glyph: '🎵',
  unidentified: 'Untitled playlist',
  noun: 'playlist',
  drawer: 'Songs with Nostr Boosts',
  noItems: 'No song in this playlist was boosted in this range.',
  pendingItems: 'This range is still being counted. Try All.',
  untitledItem: 'Unknown song',
  drawerLoading: 'Loading songs…',
  drawerFail: 'Couldn’t load this playlist’s songs.',
  drawerFoot: 'See the whole playlist',
  rangeLabel: 'Filter by when the playlists’ songs were boosted',
  rangeTitle: (days) => (days ? `Playlists whose songs were boosted in the last ${days} days` : 'All time'),
  sortTitle: 'Sort playlists',
  noFollows: ['You’re not following anyone on Nostr yet', 'Follow some people in any Nostr app and the playlists whose songs they boost will show up here.'],
  moreLabel: (n) => `Load ${n} more playlist${n === 1 ? '' : 's'}`,
  countLine: (shown) => `Showing ${shown}`,
  loadFail: ['Couldn’t load playlists', ' The playlist index is unavailable right now. Please try again later.'],
  rangeFail: ['Couldn’t load playlists', ' The playlist index is unavailable right now. Please try again later.'],
  emptyAll: ['No playlists yet', ' Playlists arrive with the collector’s next run.'],
  emptyWindow: ['No playlists in this window', ' No song on any playlist was boosted in this time range. Try a wider one.'],
  // The collector's per-range figures are not on D1 yet: an honest "not yet",
  // never figures from another range.
  pending: ['This range is still being counted', ' The playlists’ figures for this time range arrive with the collector’s next run. All time is ready now.'],
  searchNoneAll: 'No playlist matches.',
  searchNoneRange: 'No playlist matches in this time range. Try All.',
  outOfRange: (label) => ` ${label} had no boosted song in this time range. Widen the range, or clear the search.`,
}

// The chart endpoints' keys; 'latest' is chronology and carries no rank.
export const SORT_OPTIONS = [
  ['chart', 'Chart rank'],
  ['sats', 'Most sats'],
  ['boosts', 'Most boosts'],
  ['boosters', 'Most boosters'],
  ['latest', 'Recently boosted'],
]
export const RANKED_SORTS = new Set(['chart', 'boosts', 'sats', 'boosters'])
export const PLAYLIST_CARDS_PER_PAGE = 25

export function playlistRankValue(sortKey) {
  return (p) => Number(p && p[sortKey]) || 0
}

/* An API record → the card's own shape. */
export function toCard(p) {
  return {
    guid: typeof p.guid === 'string' ? p.guid : '',
    title: typeof p.title === 'string' ? p.title : '',
    img: typeof p.img === 'string' ? p.img : '',
    credit: typeof p.credit === 'string' ? p.credit : '',
    author: typeof p.author === 'string' ? p.author : '',
    songs: num(p.songs),
    feed: typeof p.feed === 'string' ? p.feed : '',
    boostable: p.boostable === true,
    in_pi: p.in_pi === true,
    boosts: num(p.boosts),
    sats: num(p.sats),
    boosters: num(p.boosters),
    latest: num(p.latest),
    rank: Number.isFinite(p.rank) ? p.rank : null,
    tied: p.tied === true,
    // The chart sort's three places, for the Ranks line (rail-tile.js).
    chart: chartOf(p),
  }
}

function attr(name, value) {
  return value == null || value === '' ? '' : ` ${name}="${esc(value)}"`
}

/* What the playlist is: its size (the feed's own list, a fact about the
   playlist) and who made it or where. "141 songs · Curated by ChadF". */
export function playlistNote(p) {
  return [p.songs ? plural(p.songs, 'song', 'songs') : null, p.credit || (p.author ? `By ${p.author}` : null)]
    .filter(Boolean).join(' · ')
}

/* ── One card ────────────────────────────────────────────────────────── */
export function playlistCardHtml(p, { rank = null, copy = COPY } = {}) {
  const named = !!p.title
  const chain = coverChain(p.img, '')
  const mediaInner = chain.length
    ? `<img alt="" loading="lazy" referrerpolicy="no-referrer" src="${esc(chain[0])}"` + attr('data-art2', chain[1]) + ` />`
    : esc(copy.glyph)
  const media = `<div class="pcast-card-media${chain.length ? '' : ' pcast-card-media--none'}">${mediaInner}</div>`

  const href = p.guid ? playlistPageHref(p.guid) : null
  const shown = named ? p.title : copy.unidentified
  const titleEl = href
    ? `<h3 class="pcast-title"><a class="ob-show-link" href="${esc(href)}" title="Nostr boosts to the songs on ${esc(shown)}">${esc(shown)}</a></h3>`
    : `<h3 class="pcast-title ob-show-unnamed">${esc(shown)}</h3>`

  /* Ships `hidden`; playlist-card-actions.js reveals it (a verb). Drawn only
     for a playlist whose feed declares a value block, and never without a
     guid or a feed to resolve it by. */
  const pill = p.boostable && named && (p.guid || p.feed)
    ? `<button type="button" class="ob-boost-pill" hidden data-boost-show` +
      ` title="Boost ${esc(p.title)}" aria-label="Boost ${esc(p.title)}">Boost</button>`
    : ''

  /* The heart (round three): Boost Me Bitch's playlist favorite, a feed entry
     in a musicL run, offered only on a playlist Podcast Index holds (`in_pi`),
     since another app resolves only a feed Podcast Index knows. Ships hidden;
     favorites-ui.js reveals it for a signed-in member, as every heart. Ahead
     of the Boost pill, the album card's order. */
  const fav = p.in_pi && named && p.guid
    ? favoriteButtonHtml({ kind: 'show', guid: p.guid, medium: 'musicL', label: p.title })
    : ''

  const stats =
    `<div class="pcast-meta ob-show-stats">` +
      `<span class="ob-stats-label">Nostr Stats:</span>` +
      `<span class="pcast-sats">${esc(fmtSats(p.sats))}<span class="pcast-bolt" aria-hidden="true"> ⚡</span></span>` +
      `<span class="pcast-dot" aria-hidden="true">·</span>` +
      `<span>${esc(plural(p.boosts, 'boost', 'boosts'))}</span>` +
      `<span class="pcast-dot" aria-hidden="true">·</span>` +
      `<span>${esc(plural(p.boosters, 'booster', 'boosters'))}</span>` +
      fav +
      pill +
    `</div>`

  const latestEl = p.latest
    ? `<div class="ob-show-latest" data-latest-ts="${esc(String(p.latest))}">last boost ${esc(shortDate(p.latest))}</div>`
    : ''
  const note = playlistNote(p)
  const noteEl = note ? `<div class="pcast-note">${esc(note)}</div>` : ''
  const rankEl = rank == null ? '' : `<div class="pcast-rank" aria-hidden="true">${esc(String(rank))}</div>`

  const head = `<div class="pcast-card-head">${rankEl}${media}` +
    `<div class="pcast-card-body">${titleEl}${stats}${chartRanksHtml(p)}${latestEl}${noteEl}</div></div>`

  /* The drawer, only when a song was boosted (all time lists the playlists
     with none too, at zero, and a drawer there would spend a fetch to say
     nothing). Always lazy: the rows are scoped to the card's range. */
  const drawer = p.boosts
    ? `<details class="pcast-card-details">` +
        `<summary class="pcast-drawer">` +
          `<span class="pcast-drawer-caret" aria-hidden="true">▾</span>` +
          `<span>${esc(copy.drawer)}</span>` +
        `</summary>` +
        `<div class="pcast-details" data-lazy-songs>` +
          `<div class="pcast-boosts-status" data-drawer-status>${esc(copy.drawerLoading)}</div>` +
          (href ? `<div class="pcast-details-foot"><a class="pcast-seeall" href="${esc(href)}">${esc(copy.drawerFoot)} →</a></div>` : '') +
        `</div>` +
      `</details>`
    : ''

  // The album card's attribute contract with onShowBoost: guid, feed URL,
  // title, and the noun the boost screen and its toasts say.
  return `<article class="pcast-card" data-playlist-card` +
    attr('data-guid', p.guid) +
    attr('data-title', p.title) +
    attr('data-noun', copy.noun) +
    attr('data-feed-url', p.feed) +
    `>${head}${drawer}</article>`
}

/* ── The drawer's song rows ──────────────────────────────────────────────
 * The songs boosted in the card's range, by what they took: the rows the
 * card's figures were computed over, the artist drawer's rule. The album
 * drawer's classes; the line under a song names its album and artist, since a
 * playlist's songs come from many. Exported for playlist-card-actions.js, so
 * a fetched row and this module's are one string. */
export function songRowsHtml(songs, copy = COPY) {
  if (!songs.length) return `<div class="ob-show-note">${esc(copy.noItems)}</div>`
  const rows = songs.map((s) => {
    const title = s.title || copy.untitledItem
    const href = s.in_index ? episodePageHref(s.guid, s.title) : null
    const titleEl = href
      ? `<a class="ob-ep-title" href="${esc(href)}" title="Nostr boosts to ${esc(title)}">${esc(title)}</a>`
      : `<span class="ob-ep-title">${esc(title)}</span>`
    const by = [s.artist, s.album && s.album !== s.artist ? s.album : null].filter(Boolean).join(' · ')
    const meta = [by || null, s.boosts ? plural(num(s.boosts), 'boost', 'boosts') : null].filter(Boolean).join(' · ')
    return `<li class="ob-ep">` +
      `<div class="ob-ep-main">${titleEl}` +
      (meta ? `<span class="ob-ep-meta">${esc(meta)}</span>` : '') +
      `</div>` +
      (s.sats ? `<span class="ob-ep-sats">${esc(fmtSats(num(s.sats)))}<span class="pcast-bolt" aria-hidden="true"> ⚡</span></span>` : '') +
      `</li>`
  }).join('')
  return `<ul class="ob-ep-list">${rows}</ul>`
}

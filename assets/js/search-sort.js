/* The results page's sort (Reed's ask, 2026-12-06: "when you get a list of
 * results ... you should be able to sort them the way you can sort the full
 * episode chart").
 *
 * TWO-SIDED: functions/search.js reads it to order the groups and label the
 * cards, assets/js/search-page.js to build the menu. It imports nothing.
 *
 * ONE CONTROL FOR THE PAGE. Each group asks its own endpoint for the same
 * ordering under that endpoint's name for it: the episodes endpoint, and the
 * Episodes and Songs charts' URLs, spell boosters `count` and the latest boost
 * `recent`. The episode chart's "Latest episode" is not offered, because a
 * show, an album or an artist has no such date. The Members group keeps its
 * own order, by sats, and says so.
 *
 * The rank a card wears follows the sort, as it does on the charts page: its
 * place by that figure among everything in the index, all time, not its place
 * among the hits. "Recently boosted" is chronology and wears none.
 */
export const SEARCH_SORTS = [
  ['chart', 'Chart rank'],
  ['sats', 'Most sats'],
  ['boosts', 'Most boosts'],
  ['boosters', 'Most boosters'],
  ['latest', 'Recently boosted'],
]
export const DEFAULT_SEARCH_SORT = 'chart'
export const RANKED_SEARCH_SORTS = new Set(['chart', 'sats', 'boosts', 'boosters'])

/** A `sort` value from a URL, or the default when it names nothing offered. */
export function searchSortOf(value) {
  return SEARCH_SORTS.some(([k]) => k === value) ? value : DEFAULT_SEARCH_SORT
}

const EPISODE_KEYS = { boosters: 'count', latest: 'recent' }
/** The key a group's endpoint, and its chart's URL, use for `sort`. */
export function endpointSort(group, sort) {
  const s = searchSortOf(sort)
  return group === 'episodes' || group === 'songs' ? (EPISODE_KEYS[s] || s) : s
}

/* WHAT THE PAGE SEARCHES (Reed, 2026-12-22): All, Podcasts or Music, as the
 * URL's `in=` (All, the default, elided, so the nav's "See all results" is
 * the whole page it always was). Podcasts is the podcast side of the medium
 * split (Shows, Episodes, and Podcast Index's feeds that are not music); Music
 * is the music side (Songs, Albums, Artists, Podcast Index's albums and Music
 * Index). Members belong to neither side and are listed under All. */
export const SEARCH_VIEWS = [
  ['all', 'All'],
  ['podcasts', 'Podcasts'],
  ['music', 'Music'],
]
export const DEFAULT_SEARCH_VIEW = 'all'

/** An `in` value from a URL, or All when it names nothing offered. */
export function searchViewOf(value) {
  return SEARCH_VIEWS.some(([k]) => k === value) ? value : DEFAULT_SEARCH_VIEW
}

/** The results page's address for `q` under `sort` and `view`, the defaults
 * elided. */
export function searchHref(q, sort, view) {
  const s = searchSortOf(sort)
  const v = searchViewOf(view)
  return '/search?q=' + encodeURIComponent(q) + (s === DEFAULT_SEARCH_SORT ? '' : '&sort=' + s) +
    (v === DEFAULT_SEARCH_VIEW ? '' : '&in=' + v)
}

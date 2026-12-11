/* The search results page's VERBS. The facts are the charts page's own cards,
 * rendered at the edge by functions/search.js; this attaches to them exactly
 * what the feeds attach on /charts, through the same modules, so a card on a
 * results page and the same card on its feed behave identically:
 *
 *   show and album cards    show-card-actions.js   artwork fallback, the
 *                                                  relative last-boost time,
 *                                                  the boost pill, the drawer
 *   episode and song cards  episode-card-actions.js the same, plus the faces
 *                                                  and the subscribe menu; the
 *                                                  drawer's notes fetch on open
 *   artist cards            publisher-card-actions.js
 *   the members wall        supporter-wall.js      the show-more button
 *
 * Nothing here renders: a results page with this module missing is the same
 * list, readable, with its links working and its verbs absent.
 */
import { wireShowCards } from '/assets/js/show-card-actions.js?v=ob-v403'
import { wireEpisodeCards, hydrateCardProfiles, prewarmBoosting } from '/assets/js/episode-card-actions.js?v=ob-v403'
import { wirePublisherCards } from '/assets/js/publisher-card-actions.js?v=ob-v403'
import { initShowMore } from '/assets/js/supporter-wall.js?v=ob-v403'
import { sortControl } from '/assets/js/feed-controls.js?v=ob-v403'
import { SEARCH_SORTS, searchSortOf, searchHref } from '/assets/js/search-sort.js?v=ob-v403'

// The /discover pages are the same list of the same cards (2026-10-20).
const main = document.getElementById('search') || document.getElementById('discover') || document
wireShowCards(main)
wireEpisodeCards(main)
hydrateCardProfiles(main)
wirePublisherCards(main)
initShowMore()
if (main.querySelector?.('[data-episode-card], [data-show-card]')) prewarmBoosting()

/* The results page's sort (Reed's ask, 2026-12-06): the charts page's own
 * menu in the slot the Function leaves under the lead. A pick is a new page
 * load at the new address, because the order is the server's: each group is
 * re-asked under the new sort, so the hits can change, not only their order. */
const slot = main.querySelector?.('[data-search-sort]')
if (slot) {
  const q = new URL(location.href).searchParams.get('q') || ''
  const current = searchSortOf(slot.getAttribute('data-search-sort'))
  // A Podcast Index search the reader asked for stays asked across a re-sort.
  const pi = new URL(location.href).searchParams.get('pi') === '1'
  slot.append(sortControl(SEARCH_SORTS, current, (key) => {
    if (key !== current) location.assign(searchHref(q, key) + (pi ? '&pi=1' : ''))
  }, { title: 'Sort the results' }))
}

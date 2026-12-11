/* The VERBS of the search results page and of the /discover pages. The
 * facts are rendered at the edge (functions/search.js, functions/discover).
 *
 * /search's results are rows since 2026-12-11 (result-row.js): the Favorite /
 * Follow buttons are favorites-ui.js's, as on every page, and the Boost
 * buttons are wired below to the card handlers. /discover/<key> still lists
 * the charts page's cards, and the card wiring is for those:
 *
 *   show and album cards    show-card-actions.js
 *   episode and song cards  episode-card-actions.js
 *   artist cards            publisher-card-actions.js
 *   a members wall          supporter-wall.js      the show-more button
 *
 * Nothing here renders: a results page with this module missing is the same
 * list, readable, with its links working and its verbs absent.
 */
import { wireShowCards, onShowBoost } from '/assets/js/show-card-actions.js?v=ob-v406'
import { wireEpisodeCards, hydrateCardProfiles, prewarmBoosting, onBoostClick } from '/assets/js/episode-card-actions.js?v=ob-v406'
import { wirePublisherCards } from '/assets/js/publisher-card-actions.js?v=ob-v406'
import { initShowMore } from '/assets/js/supporter-wall.js?v=ob-v406'
import { sortControl } from '/assets/js/feed-controls.js?v=ob-v406'
import { SEARCH_SORTS, searchSortOf, searchHref } from '/assets/js/search-sort.js?v=ob-v406'

// The /discover pages are the same list of the same cards (2026-10-20).
const main = document.getElementById('search') || document.getElementById('discover') || document
wireShowCards(main)
wireEpisodeCards(main)
hydrateCardProfiles(main)
wirePublisherCards(main)
initShowMore()
if (main.querySelector?.('[data-episode-card], [data-show-card], [data-rr-boost]')) prewarmBoosting()

/* The result rows' Boost buttons (result-row.js, 2026-12-11). Each row
 * carries the attributes the card handlers read off a card, so the row goes
 * to the same handler: a show or album to onShowBoost, an episode or song to
 * onBoostClick. Revealed together and resolved on click, as the community
 * drawer's rows are: probing fifty rows' value blocks on load would be fifty
 * lookups, and a row with none says so in a toast. */
const rowBoosts = main.querySelectorAll?.('[data-rr-boost]') || []
for (const b of rowBoosts) b.hidden = false
if (rowBoosts.length) {
  main.addEventListener('click', (e) => {
    const btn = e.target.closest?.('[data-rr-boost]')
    if (!btn) return
    e.preventDefault()
    const row = btn.closest('[data-rr]')
    if (!row) return
    if (btn.dataset.rrBoost === 'episode') onBoostClick(row, btn)
    else onShowBoost(row, btn)
  })
}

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

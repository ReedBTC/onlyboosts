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
import { wireShowCards, onShowBoost } from '/assets/js/show-card-actions.js?v=ob-v547'
import { wireEpisodeCards, hydrateCardProfiles, prewarmBoosting, onBoostClick } from '/assets/js/episode-card-actions.js?v=ob-v547'
import { wirePublisherCards } from '/assets/js/publisher-card-actions.js?v=ob-v547'
import { initShowMore } from '/assets/js/supporter-wall.js?v=ob-v547'
import { sortControl } from '/assets/js/feed-controls.js?v=ob-v547'
import { wireArt2, blankTile } from '/assets/js/detail-page.js?v=ob-v547'
import { SEARCH_SORTS, searchSortOf, searchHref } from '/assets/js/search-sort.js?v=ob-v547'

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
/* The rows' verbs, and their artwork's fallback: a dead cover tries the
 * row's second one, then becomes the row's glyph, never a broken-image icon
 * (result-row.js). Run on the page's rows and again on rows loaded in place. */
function wireRows(root) {
  for (const b of root.querySelectorAll?.('[data-rr-boost]') || []) b.hidden = false
  for (const img of root.querySelectorAll?.('.cs-row img.cs-art') || []) {
    wireArt2(img, () => blankTile(img, 'span', `${img.className} cs-art--blank`, img.dataset.glyph || '🎙'))
  }
}
wireRows(main)
// Delegated, and attached whatever the page holds now: the Podcast Index
// rows arrive later, in place (below).
main.addEventListener?.('click', (e) => {
  const btn = e.target.closest?.('[data-rr-boost]')
  if (!btn) return
  e.preventDefault()
  const row = btn.closest('[data-rr]')
  if (!row) return
  if (btn.dataset.rrBoost === 'episode') onBoostClick(row, btn)
  else onShowBoost(row, btn)
})

/* A search loaded in place stays asked on the page's other links: All,
 * Podcasts and Music, and the other deeper search's button. Their hrefs were
 * rendered before it was asked, so without this a switch of view, or the
 * other button's no-JavaScript fallback, dropped what the reader had loaded. */
function keepAsked(param) {
  for (const a of main.querySelectorAll?.('.search-in a[href], .search-pi-go[href]') || []) {
    const u = new URL(a.getAttribute('href'), location.href)
    if (u.searchParams.get(param) === '1') continue
    u.searchParams.set(param, '1')
    a.setAttribute('href', u.pathname + u.search + u.hash)
  }
}

/* "Search Podcast Index", in place (Reed, 2026-12-11), and "Search Music
 * Index" the same way (2026-12-22): the button names its own endpoint,
 * parameter and busy line (`data-api`, `data-param`, `data-busy`), and a
 * button without them is Podcast Index's. The button is a link to
 * `&pi=1`, and following it reloaded the page: up to the top, back down past
 * the results, and every drawer the reader had folded open again. So the
 * answer is asked of /api/search-pi, the same section the page renders, and
 * put where the button was; nothing above it moves. The address takes `&pi=1`
 * (replaceState) so a reload, a re-sort or a shared link keeps the answer. If
 * the fetch itself fails, the link is followed after all. The Favorite and
 * Follow buttons in the new rows are painted by favorites-ui.js's observer. */
main.addEventListener?.('click', (e) => {
  const go = e.target.closest?.('.search-pi-go')
  if (!go || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
  if (!go.closest('.search-pi')) return
  e.preventDefault()
  askIndex(go, { auto: false })
})

/* The asking itself, for a press and for the page's own load. A press is the
 * reader's: the address takes the parameter, the other links keep it, and a
 * failed fetch follows the link. A load the page started itself (`auto`)
 * leaves the address alone, since the next visit asks again, and a failure
 * leaves the button where it was, to be pressed. */
async function askIndex(go, { auto }) {
  const section = go.closest('.search-pi')
  if (!section || go.getAttribute('aria-busy') === 'true') return
  const param = go.dataset.param || 'pi'
  const target = new URL(go.href, location.href)
  const label = go.lastChild
  const was = label?.textContent
  go.setAttribute('aria-busy', 'true')
  if (label) label.textContent = go.dataset.busy || 'Searching Podcast Index…'
  try {
    const api = new URL(go.dataset.api || '/api/search-pi', location.href)
    // The view rides along (2026-12-22): Podcasts and Music are each their
    // own section, never All's.
    for (const k of ['q', 'sort', 'in']) { const v = target.searchParams.get(k); if (v) api.searchParams.set(k, v) }
    const resp = await fetch(api, { headers: { Accept: 'application/json' } })
    const data = resp.ok ? await resp.json() : null
    if (typeof data?.html !== 'string' || !data.html) throw new Error('no section')
    const tpl = document.createElement('template')
    tpl.innerHTML = data.html
    const fresh = tpl.content.firstElementChild
    if (!fresh) throw new Error('empty section')
    // Under All, Podcast Index's Albums go under our Albums (search.js,
    // podcastIndexHtml's `part`): each group the answer names a waiting slot
    // for moves there, and is wired where it lands.
    for (const slot of main.querySelectorAll?.('[data-ext-slot]') || []) {
      const g = fresh.querySelector?.(`#${slot.dataset.extSlot}`)
      if (g) { slot.replaceWith(g); wireRows(g) }
    }
    section.replaceWith(fresh)
    wireRows(fresh)
    if (auto) return
    const here = new URL(location.href)
    here.searchParams.set(param, '1')
    here.hash = ''
    history.replaceState(history.state, '', here)
    keepAsked(param)
  } catch {
    if (!auto) location.assign(target.href)
  } finally {
    go.removeAttribute('aria-busy')
    if (label && was) label.textContent = was
  }
}

/* Podcast Index and Music Index ask themselves (Reed, 2026-12-27): once our
 * own results are on the page, every deeper-search button still showing is
 * pressed by the page, both at once. The button stays the way in without
 * JavaScript, and after a failure. A one-letter query or a key comes back
 * empty from the endpoint, which leaves the button. */
for (const go of main.querySelectorAll?.('.search-pi > .search-pi-go') || []) askIndex(go, { auto: true })

/* The results page's sort (Reed's ask, 2026-12-06): the charts page's own
 * menu in the slot the Function leaves under the lead. A pick is a new page
 * load at the new address, because the order is the server's: each group is
 * re-asked under the new sort, so the hits can change, not only their order. */
const slot = main.querySelector?.('[data-search-sort]')
if (slot) {
  const q = new URL(location.href).searchParams.get('q') || ''
  const current = searchSortOf(slot.getAttribute('data-search-sort'))
  slot.append(sortControl(SEARCH_SORTS, current, (key) => {
    if (key === current) return
    // A Podcast Index or Music Index search the reader asked for stays asked
    // across a re-sort, and so does All, Podcasts or Music. Read at the pick,
    // not at load: a search loaded in place since then is in the address.
    const here = new URL(location.href).searchParams
    const view = here.get('in')
    const asked = (here.get('pi') === '1' ? '&pi=1' : '') + (here.get('mi') === '1' ? '&mi=1' : '')
    location.assign(searchHref(q, key, view) + asked)
  }, { title: 'Sort the results' }))
}

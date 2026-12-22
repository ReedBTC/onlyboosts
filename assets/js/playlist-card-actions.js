/* The verbs on a playlist card, the other half of playlist-card.js.
 *
 *   artwork fallback     the error path needs a listener the string cannot carry
 *   the last-boost line  the absolute date is the fact; "3d ago" is a reading
 *   the drawer's rows    the songs boosted in the card's range, on first open
 *   the Boost pill       MONEY PATH: the album card's own handler, unchanged
 *                        (show-card-actions.js#onShowBoost), off the card's
 *                        attributes; drawn only on a playlist with a value block
 */
import { wireArt2 } from '/assets/js/detail-page.js?v=ob-v505'
import { getPlaylistDrawer } from '/assets/js/ob-live.js?v=ob-v505'
import { COPY, songRowsHtml } from '/assets/js/playlist-card.js?v=ob-v505'
import { num } from '/assets/js/show-card.js?v=ob-v505'
import { reportButton } from '/assets/js/bug-link.js?v=ob-v505'
import { onShowBoost } from '/assets/js/show-card-actions.js?v=ob-v505'

/** Wire every playlist card under `root` not wired yet. Idempotent. */
export function wirePlaylistCards(root) {
  const cards = Array.from(root?.querySelectorAll?.('[data-playlist-card]:not([data-wired])') || [])
  for (const card of cards) {
    card.setAttribute('data-wired', '')
    try { wireArtwork(card); wireLatest(card); wireDrawer(card); wireBoostPill(card) } catch (err) {
      console.warn('[playlist-card] wiring failed', err)
    }
  }
}

/* The album card's wiring (show-card-actions.js#wireBoostPill), for the same
   handler: there is one resolve-and-pay sequence for a feed-level boost, and
   a playlist's is an album's. */
function wireBoostPill(card) {
  const btn = card.querySelector('[data-boost-show]')
  if (!btn) return
  btn.hidden = false
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    onShowBoost(card, btn)
  })
}

function wireArtwork(card) {
  const img = card.querySelector('.pcast-card-media img')
  if (!img) return
  const media = img.closest('.pcast-card-media')
  wireArt2(img, () => {
    img.remove()
    media?.classList.add('pcast-card-media--none')
    media?.appendChild(document.createTextNode(COPY.glyph))
  })
}

// The show and artist cards' thresholds, so adjacent feeds read the same.
function wireLatest(card) {
  const el = card.querySelector('.ob-show-latest[data-latest-ts]')
  const ts = num(el?.getAttribute('data-latest-ts'))
  if (!el || !ts) return
  const sec = Math.floor(Date.now() / 1000) - ts
  const rel = sec < 60 ? 'just now' : sec < 3600 ? `${Math.floor(sec / 60)}m ago`
    : sec < 86400 ? `${Math.floor(sec / 3600)}h ago` : sec < 2592000 ? `${Math.floor(sec / 86400)}d ago` : ''
  if (rel) el.textContent = `last boost ${rel}`
}

/* Fill on first open. ⚠️ THE RANGE IS READ AT OPEN TIME, off the list
 * container (`data-range`, and `data-since` with the follow set for a
 * Follows card), the show drawer's rule: a range change moves every drawer
 * with it. A failure resets, so collapsing and reopening retries. */
function wireDrawer(card) {
  const details = card.querySelector('details.pcast-card-details')
  const body = details?.querySelector('[data-lazy-songs]')
  if (!details || !body) return
  let loaded = false
  details.addEventListener('toggle', async () => {
    if (!details.open || loaded) return
    loaded = true
    const guid = card.getAttribute('data-guid')
    const status = body.querySelector('[data-drawer-status]')
    const listEl = card.closest('[data-playlist-list]')
    const range = listEl?.getAttribute('data-range') || 'all'
    const since = num(listEl?.getAttribute('data-since')) || null
    const follows = Array.isArray(listEl?.obFollows) && listEl.obFollows.length ? listEl.obFollows : null
    try {
      const { songs, pending } = await getPlaylistDrawer({ guid, range, follows, since })
      status?.remove()
      body.insertAdjacentHTML('afterbegin', pending
        ? `<div class="ob-show-note">${COPY.pendingItems}</div>`
        : songRowsHtml(songs, COPY))
    } catch (err) {
      console.warn('[playlist-card] songs load failed', guid, err)
      loaded = false
      if (status) {
        status.textContent = COPY.drawerFail
        const rb = reportButton(`${COPY.drawerFail} ${err?.message || err}`, 'Playlist drawer')
        if (rb) status.append(' ', rb)
      }
    }
  })
}

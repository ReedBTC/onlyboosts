/* The verbs of /playlist/<guid> (docs/playlists.md). The facts are rendered
 * at the edge (functions/playlist/[guid].js); nothing here is needed to read
 * the page.
 *
 *   the songs' Boost buttons   revealed, and handed to the same handler a song
 *                              card uses (episode-card-actions.js#onBoostClick),
 *                              which pays the song's own value block
 *   Show More Songs            the next page from /api/v1/playlists/<guid>?after=,
 *                              rendered with the edge's own row and put in place,
 *                              its first heading decided by the section the page
 *                              continues (`section_before`)
 *   #community, #boosts        the album page's verbs: missing profiles filled,
 *                              each boost note's actions attached
 *
 * /playlists moved to /music/playlists with round two (2026-12-19); its
 * in-place order went with it.
 */
import { prewarmBoosting, onBoostClick } from '/assets/js/episode-card-actions.js?v=ob-v471'
import { initShare, initBackLink, initArt2, wireArt2, blankTile, hydrateProfiles } from '/assets/js/detail-page.js?v=ob-v471'
import { initBoostNoteActions } from '/assets/js/boost-note-actions.js?v=ob-v471'
import { initShowDesc } from '/assets/js/show-desc.js?v=ob-v471'
import { reportButton } from '/assets/js/bug-link.js?v=ob-v471'
import { songRowsHtml } from '/assets/js/playlist-row.js?v=ob-v471'

const main = document.querySelector('main') || document
const GUID = document.body.dataset.playlistGuid || ''

if (GUID) {
  initShare()
  initBackLink()
  initShowDesc()
  initArt2('.show-art img', 'div', 'show-art-blank')
  // The album page's two boost sections: profiles the index lacked, filled
  // after paint, and every boost note's verbs (reply, zap, repost, like).
  hydrateProfiles()
  initBoostNoteActions()
}

/* A row's verbs and its artwork's fallback: a dead cover becomes the row's
   glyph, never a broken image. Run on the page's rows and on rows loaded in
   place. */
function wireRows(root) {
  for (const b of root.querySelectorAll?.('[data-rr-boost]') || []) b.hidden = false
  for (const img of root.querySelectorAll?.('.cs-row img.cs-art') || []) {
    wireArt2(img, () => blankTile(img, 'span', `${img.className} cs-art--blank`, img.dataset.glyph || '🎵'))
  }
}
wireRows(main)
if (main.querySelector?.('[data-rr-boost]')) prewarmBoosting()

main.addEventListener?.('click', (e) => {
  const btn = e.target.closest?.('[data-rr-boost]')
  if (!btn) return
  e.preventDefault()
  const row = btn.closest('[data-rr]')
  if (row && btn.dataset.rrBoost === 'episode') onBoostClick(row, btn)
})

/* ── Show More Songs ──────────────────────────────────────────────────── */
const more = main.querySelector?.('[data-pl-more]')
const list = main.querySelector?.('[data-pl-songs]')
if (more && list && GUID) {
  more.addEventListener('click', async () => {
    if (more.getAttribute('aria-busy') === 'true') return
    const after = more.dataset.after
    if (after === '') return
    more.setAttribute('aria-busy', 'true')
    const label = more.textContent
    more.textContent = 'Loading songs…'
    more.parentElement.querySelector('.ob-report')?.remove()
    try {
      const r = await fetch(`/api/v1/playlists/${encodeURIComponent(GUID)}?after=${encodeURIComponent(after)}`, { headers: { Accept: 'application/json' } })
      if (!r.ok) throw Object.assign(new Error(`/api/v1/playlists → ${r.status}`), { reportable: r.status >= 500 })
      const j = await r.json()
      const tpl = document.createElement('template')
      tpl.innerHTML = songRowsHtml(j.songs || [], { sectionBefore: j.section_before || null })
      const fresh = [...tpl.content.children]
      list.append(...fresh)
      for (const li of fresh) wireRows(li)
      if (j.next == null) more.parentElement.hidden = true
      else more.dataset.after = String(j.next)
      more.textContent = label
    } catch (err) {
      more.textContent = 'Couldn’t load more songs. Try again'
      if (err?.reportable) {
        const rep = reportButton(`Playlist songs did not load: ${err.message}`, 'Playlist page')
        if (rep) { rep.classList.add('ob-report'); more.after(rep) }
      }
    } finally {
      more.removeAttribute('aria-busy')
    }
  })
}

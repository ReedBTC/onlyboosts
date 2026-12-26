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
import { prewarmBoosting, onBoostClick } from '/assets/js/episode-card-actions.js?v=ob-v526'
import { initShare, initBackLink, initArt2, wireArt2, blankTile, hydrateProfiles } from '/assets/js/detail-page.js?v=ob-v526'
import { initBoostNoteActions } from '/assets/js/boost-note-actions.js?v=ob-v526'
import { initBoostSection, startLiveBoosts } from '/assets/js/boost-section.js?v=ob-v526'
import { initShowDesc } from '/assets/js/show-desc.js?v=ob-v526'
import { reportButton } from '/assets/js/bug-link.js?v=ob-v526'
import { songRowsHtml, playlistViaOf } from '/assets/js/playlist-row.js?v=ob-v526'
import { onShowBoost } from '/assets/js/show-card-actions.js?v=ob-v526'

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

/* ── #boosts goes live (round four, Reed, 2026-12-19: "I thought because we
 * were posting all these notes to the relay that they would get picked up in
 * the feed automatically") ─────────────────────────────────────────────────
 * The album page's own arrangement (show-page.js): the section's handle from
 * boost-section.js, kept live off OnlyBoosts' relay by the playlist's own guid.
 * Both shapes carry it: a boost to the playlist (its podcast:guid and k) and a
 * song boosted from this page (the song's pairs, then the playlist's
 * podcast:guid last). A song boosted elsewhere, without the playlist's tag,
 * arrives when the index has it, as on every page.
 *
 * ⚠️ NO BAND AND NO LOAD MORE HERE YET. The album's section sorts, ranges and
 * searches a corpus fetched from /api/v1/podcasts/<guid>?corpus=1; a playlist
 * has no such endpoint, so its controls are taken off before the section
 * starts and the list stays the server's newest 50 (every row it holds is
 * shipped, so nothing asks for more). The live path needs neither. */
const boostSectionEl = main.querySelector?.('[data-boost-section]')
if (GUID && boostSectionEl) {
  boostSectionEl.querySelector('[data-bs-controls]')?.remove()
  const section = initBoostSection({
    fetchCorpus: async () => { throw new Error('no corpus for a playlist yet') },
    sortTitle: 'Sort the boosts to this playlist',
    emptyText: 'Nothing was boosted in this time range.',
  })
  // The label the server rows carry, read off the record: a boost filed under
  // the playlist with no song is a boost to it; one that names a song and the
  // playlist (as signed, or the playlist's guid among the note's) came
  // through it. Kept per note, so the index's row that confirms a card later
  // (after the collector's tick has moved it to the song's feed) keeps it.
  const via = new Map()
  const label = (rec) => {
    if (!rec || typeof rec !== 'object') return rec
    const v = via.get(rec.id) || playlistViaOf(rec, GUID)
    if (v) { via.set(rec.id, v); rec.pl_via = v }
    return rec
  }
  const live = section?.live
  startLiveBoosts(live && {
    live: {
      ...live,
      add: (rec, opts) => live.add(label(rec), opts),
      confirm: (rec) => live.confirm(label(rec)),
    },
  }, { '#i': [`podcast:guid:${GUID}`] })
}

/* ⚠️ MONEY PATH: Boost This Playlist (round three). The hero's button pays
   the playlist feed's own channel block through the album card's handler
   (show-card-actions.js#onShowBoost), off the button's own attributes; the
   Function draws it only for a feed that declares a block. Revealed here,
   resolved on click, as a card's pill is. A song row's Boost (below) is a
   different button and pays the song. */
const plBoost = main.querySelector?.('[data-pl-boost-target][data-boost-show]')
if (plBoost) {
  plBoost.hidden = false
  plBoost.addEventListener('click', (e) => {
    e.preventDefault()
    // The button carries the attribute contract itself (it sits in the
    // hero's one row of actions, the album's), so it is its own "card".
    onShowBoost(plBoost, plBoost)
  })
}

/* ⚠️ MONEY PATH: Zap the maker (round five). The Function draws the button only
   for a playlist with no channel value block whose feed names its maker's
   key, and ships it hidden. It appears only when the maker's Lightning address
   answers as a zap endpoint (boost-actions.js#resolveZapTarget: allowsNostr
   and a nostrPubkey, through the zap's own hostile-address handling); a failed
   check leaves no button. The tap is the site's zap path as a NIP-57 profile
   zap (the maker's `p`, no `e`): sign-in, the widget's confirmation and the
   invoice-amount check all as on a boost note's Zap. Not a boost: no note, and
   nothing here counts it. boost-actions.js loads only when there is a button. */
const plZap = main.querySelector?.('[data-pl-zap]')
if (plZap) {
  const pubkey = plZap.dataset.pubkey || ''
  import('/assets/js/boost-actions.js?v=ob-v526')
    .then(async (actions) => {
      const target = await actions.resolveZapTarget(pubkey)
      if (!target || !plZap.isConnected) return
      const title = plZap.dataset.label || 'Zap the Curator'
      plZap.hidden = false
      plZap.addEventListener('click', (e) => {
        e.preventDefault()
        actions.openZapModal({ pubkey, id: null }, { title, profile: target.profile })
      })
    })
    .catch(() => {})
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
  // A song boosted here names this playlist in the note's tags (Reed,
  // 2026-12-19); what it pays is the song's own value block, unchanged.
  if (row && btn.dataset.rrBoost === 'episode') onBoostClick(row, btn, { playlistGuid: GUID || null })
})

/* ── Show More Songs ──────────────────────────────────────────────────── */
/* ⚠️ THE BUTTON LIVES INSIDE THE SCROLLER, as the list's last item (Reed,
 * 2026-12-19): the new rows go in ABOVE it, so it moves down with them, and
 * the last page removes it. Focus: a press leaves it on the button, which
 * stays where the new songs end; when the last page removes the button, focus
 * moves to the first new song's link rather than falling to the page. */
const more = main.querySelector?.('[data-pl-more]')
const list = main.querySelector?.('[data-pl-songs]')
const moreItem = more?.closest('.pl-more')
if (more && list && moreItem && GUID) {
  more.addEventListener('click', async () => {
    if (more.getAttribute('aria-busy') === 'true') return
    const after = more.dataset.after
    if (after === '') return
    more.setAttribute('aria-busy', 'true')
    const label = more.textContent
    more.textContent = 'Loading songs…'
    moreItem.querySelector('.ob-report')?.remove()
    try {
      const r = await fetch(`/api/v1/playlists/${encodeURIComponent(GUID)}?after=${encodeURIComponent(after)}`, { headers: { Accept: 'application/json' } })
      if (!r.ok) throw Object.assign(new Error(`/api/v1/playlists → ${r.status}`), { reportable: r.status >= 500 })
      const j = await r.json()
      const tpl = document.createElement('template')
      tpl.innerHTML = songRowsHtml(j.songs || [], { sectionBefore: j.section_before || null })
      const fresh = [...tpl.content.children]
      moreItem.before(...fresh)
      for (const li of fresh) wireRows(li)
      more.textContent = label
      if (j.next == null) {
        const hadFocus = document.activeElement === more
        const first = fresh.map((li) => li.querySelector('a[href]')).find(Boolean)
        moreItem.remove()
        if (hadFocus && first) first.focus()
      } else {
        more.dataset.after = String(j.next)
      }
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

/* The hash follows the scroll: the address bar tracks the section being
 * read, by replaceState. Moved out of detail-page.js on 2026-12-05, unchanged
 * but for `selector`, so /charts can run it without loading the detail
 * pages' module (Reed: as you scroll down /charts the #section in the URL
 * should change, as it does on the detail pages). detail-page.js re-exports
 * it, so the four detail pages call it exactly as before. */

//
// The section ids are shareable URLs, and until this existed the only way to get
// one was to already know it: nothing on the page links to a section, and the
// alternative shapes all put a visible affordance on the page. A permalink glyph
// beside each heading is the documentation-site convention, but it only reaches
// the sections that have an <h2> — the drawers are `show-section--bare`, with a
// <summary> standing in for one — and it asks the reader to notice a control
// before they can use it.
//
// So the address bar simply tracks the section being read, and copying the URL
// at any point yields a link back to that spot. Nothing on the page changes
// appearance and nothing new is clickable.
//
// Two things this is honest about. On iOS Safari and Chrome for Android the URL
// bar collapses while scrolling, so most phone readers will never watch it
// happen; the payoff there is only that Share and Copy Link carry the section.
// And the hash changes without being asked for, so it reports where the reader
// stopped rather than what they chose — which is why it is replaceState and
// never pushState. Scrolling is not navigation, and a Back button that replayed
// a scroll one section at a time would be worse than the feature.
//
// ⚠️ THE LINE IS READ FROM scroll-margin-top, NOT HARDCODED. The section that
// counts as current has to be the one an anchor would have parked at, or
// following your own copied link lands you somewhere other than where you copied
// it. Those are the same 5rem, and reading the computed value is what stops them
// drifting apart the next time the sticky nav changes height.
// `selector` picks the sections: the detail pages' `.show-section[id]` by
// default; /charts passes its own.
export function initHashSpy(selector = '.show-section[id]') {
  const sections = [...document.querySelectorAll(selector)]
  if (sections.length < 2) return

  const line = parseFloat(getComputedStyle(sections[0]).scrollMarginTop) || 80
  const bare = location.pathname + location.search
  let current = null
  let queued = false

  function update() {
    queued = false
    // Last section whose top has crossed the line. Measured live rather than
    // cached at init: a drawer opening, a "Show N more" and a re-sort of the
    // community rows all move every offset below them, and an observer set up
    // once would be reporting the layout the page had on load.
    let id = ''
    for (const s of sections) {
      // A section that isn't on the page yet is skipped rather than counted.
      // /episode's community-episodes section ships `hidden` and reveals itself
      // after hydrating; display:none gives a rect of all zeroes, so a top of 0
      // is always under the line and the spy would otherwise name it while the
      // reader is still at the head of the document.
      if (!s.offsetHeight) continue
      if (s.getBoundingClientRect().top - line > 1) break
      id = s.id
    }

    // The last screenful belongs to the last section. Without this the final
    // section is the one the spy can never name: a short boost list sits
    // entirely on screen at the bottom of the document without its top ever
    // reaching the line, so scrolling to it as far as the page allows still
    // reports the section above.
    const doc = document.documentElement
    if (scrollY + innerHeight >= doc.scrollHeight - 2) id = sections[sections.length - 1].id

    if (id === current) return
    current = id
    // Only on a change, which matters: Safari throttles replaceState to ~100
    // calls per 30s and throws past it, and an unguarded call per scroll frame
    // would spend that budget in a second.
    history.replaceState(null, '', id ? `#${id}` : bare)
  }

  // rAF-throttled: the read is a handful of rects, and doing it inside the frame
  // the browser is already painting keeps it off the scroll handler's critical
  // path.
  addEventListener('scroll', () => {
    if (queued) return
    queued = true
    requestAnimationFrame(update)
  }, { passive: true })

  // No run at init, deliberately. A page opened on #boosts is still being
  // scrolled there by the browser when this module executes, and measuring
  // mid-flight would replace the hash the reader arrived on with whichever
  // section happened to be under the line. The first scroll settles it.
}

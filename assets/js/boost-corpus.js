/* The #boosts corpus behind /show, /artist and /booster, fetched whole.
 *
 * Its own module, with no imports, so scripts/test-boost-orders.mjs can run
 * the shipped walk against the shipped endpoints; boost-section.js imports
 * the DOM and cannot load in node.
 */

/* The whole corpus behind a `?corpus=1` URL, following `next_cursor` to the end.
 *
 * ⚠️ IT WAS ONE RESPONSE CAPPED AT 2,000 UNTIL 2026-12-01, and two subjects had
 * passed it (Bitcoin And at 2,607 credited rows, one booster at 2,189): their
 * oldest boosts could not be sorted, searched or reached, and "Largest boost"
 * ranked the newest 2,000. The endpoints page at CORPUS_PAGE now and this
 * walks every page, so the section's order and search are over everything.
 *
 * Reads `corpus` off each response, where all three endpoints nest it.
 * Dedupes on the event id and the credit side, because a credited corpus can
 * list one boost twice, once per side (functions/_shared/credited.js). */
export async function fetchWholeCorpus(url) {
  const boosts = []
  const names = {}
  const seen = new Set()
  let cursor = null
  for (;;) {
    const sep = url.includes('?') ? '&' : '?'
    const resp = await fetch(cursor ? `${url}${sep}cursor=${encodeURIComponent(cursor)}` : url, {
      headers: { Accept: 'application/json' },
    })
    if (!resp.ok) throw new Error(`corpus: HTTP ${resp.status}`)
    const page = (await resp.json())?.corpus || {}
    for (const b of page.boosts || []) {
      const key = `${b?.id}|${b?.credit?.role || ''}`
      if (seen.has(key)) continue
      seen.add(key)
      boosts.push(b)
    }
    Object.assign(names, page.names || {})
    const next = typeof page.next_cursor === 'string' ? page.next_cursor : null
    // A cursor that does not move would loop forever; the keyset cannot
    // produce one, but a cached or proxied response could.
    if (!next || next === cursor) break
    cursor = next
  }
  return { boosts, names, truncated: false, count: boosts.length }
}

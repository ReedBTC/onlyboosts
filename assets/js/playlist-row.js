/* Playlists, as rows and tiles: /playlists, the songs on /playlist/<guid>, and
 * the homepage's Discover Playlists rail (Reed, 2026-12-18; docs/playlists.md).
 *
 * TWO-SIDED: the Functions render with it at the edge and playlist-page.js
 * (the songs loaded in place, the order switched in place) and discover.js
 * (the rail the edge left unfilled) render with it in the browser, so a row
 * painted either way is one string. Nothing here touches the DOM or the clock,
 * and every number is formatted in en-US.
 *
 * A PLAYLIST ROW is the results page's row (result-row.js): artwork, the
 * title, a line saying who made it and where, and a line of the Nostr boosts
 * on its songs, in the site's one order, sats, boosts, boosters.
 *
 * A SONG ROW is the results page's song row: the same Boost button, wired by
 * the same handler (episode-card-actions.js#onBoostClick), which pays the
 * SONG's own value block. Never the playlist's: a playlist feed's channel
 * value block is shown on its page for information and paid by nothing here.
 * A song our index does not hold links to its episode page with its album
 * (`?show=`), which asks Podcast Index, and carries no figures.
 */
import { resultRowHtml, episodeRowHtml } from './result-row.js?v=ob-v471'
import { tileHtml, railListHtml } from './rail-tile.js?v=ob-v471'
import { num } from './boost-list.js?v=ob-v471'
import { isSafeUrl } from './nostr-text.js?v=ob-v471'

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/** /playlist/<guid>, or null for no guid. */
export function playlistPageHref(guid) {
  const g = typeof guid === 'string' ? guid.trim() : ''
  return g ? `/playlist/${encodeURIComponent(g)}` : null
}

/* Sats in a line: "93.0M", "12.3k", "950". */
export function compactSats(n) {
  const v = Number(n) || 0
  if (v >= 1e6) return `${(v / 1e6).toFixed(1).replace(/\.0$/, '')}M`
  if (v >= 1e4) return `${(v / 1e3).toFixed(1).replace(/\.0$/, '')}k`
  return num(v)
}
const plural = (n, one, many = `${one}s`) => `${num(n)} ${Number(n) === 1 ? one : many}`

/* ── The order ──────────────────────────────────────────────────────────── */

/* The two orders Reed is comparing (2026-12-18). One comparator for the edge
   and the browser, so a switched order and a reloaded one agree: the chosen
   figure, then sats, boosts, boosters, then the title, then the guid. */
export const PLAYLIST_ORDERS = [
  ['total', 'Most Sats on Its Songs'],
  ['avg', 'Most Sats per Song'],
]
export function comparePlaylists(sort) {
  const first = sort === 'avg' ? (r) => Number(r.avg) || 0 : (r) => Number(r.sats) || 0
  return (a, b) =>
    first(b) - first(a) ||
    (Number(b.sats) || 0) - (Number(a.sats) || 0) ||
    (Number(b.boosts) || 0) - (Number(a.boosts) || 0) ||
    (Number(b.boosters) || 0) - (Number(a.boosters) || 0) ||
    String(a.title || '').localeCompare(String(b.title || ''), 'en-US') ||
    (a.guid < b.guid ? -1 : a.guid > b.guid ? 1 : 0)
}

/* ── A playlist ─────────────────────────────────────────────────────────── */

/** Who made it and where: "By Aaron of Essex · Made on v4vmusic.com · 141 songs". */
export function playlistLine(p) {
  const by = p?.author ? `By ${p.author}` : null
  const songs = Number(p?.songs) ? plural(p.songs, 'song') : null
  return [by, p?.credit || null, songs].filter(Boolean).join(' · ')
}

/** The Nostr boosts on its songs, in the site's order. (Sats per song left
 *  with round two: a playlist is ranked the way an album is.) */
export function playlistFigures(p) {
  return `Nostr Boosts: ${compactSats(p?.sats)} sats · ${plural(p?.boosts, 'boost')} · ${plural(p?.boosters, 'booster')}`
}

/* The row carries its figures as data, so the browser re-orders the list
   with the comparator above and never asks the server again. */
export function playlistRowHtml(p) {
  const row = resultRowHtml({
    href: playlistPageHref(p?.guid),
    title: p?.title || 'Untitled playlist',
    sub: playlistLine(p),
    sub2: playlistFigures(p),
    img: p?.img,
    glyph: '🎵',
  })
  const data = ` data-pl-row data-guid="${esc(p?.guid || '')}" data-title="${esc(p?.title || '')}" data-sats="${Number(p?.sats) || 0}" data-boosts="${Number(p?.boosts) || 0}" data-boosters="${Number(p?.boosters) || 0}" data-avg="${Number(p?.avg) || 0}"`
  return row.replace('<li class="cs-row"', () => `<li class="cs-row"${data}`)
}

/** The list, or the honest line for none. */
export function playlistListHtml(rows) {
  if (!rows.length) return '<p class="cs-empty">No playlists here yet. They arrive with the next collector run.</p>'
  return `<ul class="ep-list cs-list pl-list" data-pl-list>${rows.map(playlistRowHtml).join('')}</ul>`
}

/* ── The homepage rail ──────────────────────────────────────────────────── */

/* The tile's line is the playlist's size, the feed's own song count (Reed,
   2026-12-19: "so people kind of know what they're getting themselves into"),
   not its curator. A count of the songs the feed LISTS, which is a fact about
   the playlist; not a boosted-song count passing for one (docs/show-pages-spec.md,
   "No Episode Counts, Anywhere"). */
export function playlistTile(p) {
  return tileHtml({
    href: playlistPageHref(p?.guid),
    title: p?.title || 'Untitled playlist',
    sub: Number(p?.songs) ? plural(p.songs, 'song') : '',
    img: p?.img,
    glyph: '🎵',
  })
}

/* The rail's whole inside: its heading and its tiles, or nothing at all, so
   an empty rail is an empty <section> and `.rail:empty` hides it (the
   language slots' arrangement). */
export function playlistRailHtml(rows, limit = 10) {
  const list = (rows || []).slice(0, limit)
  if (!list.length) return ''
  return `<div class="rail-head"><h2 id="rail-playlists"><a href="/music/playlists">Discover Playlists</a></h2>` +
    `<span class="rail-more rail-more--note">Music playlists made by listeners and curators</span></div>` +
    `<div class="rail-track">${railListHtml(list.map(playlistTile))}</div>`
}

/* ── A song ─────────────────────────────────────────────────────────────── */

/** The figures of a song our index holds; nothing for one it does not. */
export function songFigures(s) {
  if (!s?.in_index) return ''
  return `Nostr Boosts: ${compactSats(s.sats)} sats · ${plural(s.boosts, 'boost')} · ${plural(s.boosters, 'booster')}`
}

export function songRowHtml(s) {
  return episodeRowHtml(s, {
    sub2: songFigures(s),
    // A song we do not hold has its page through Podcast Index, which needs
    // the album; such a page is noindex until boosted.
    linkShow: !s?.in_index,
    nofollow: !s?.in_index,
    asSong: true,
  })
}

/* ── The curator's sections ─────────────────────────────────────────────
 * Chad's lists put a header between their songs (`<podcast:txt
 * purpose="episode">166th Edition</podcast:txt>`, or "26 plays" under
 * purpose="playcount"), and the collector stores the label each song sits
 * under (playlist_items.section). A heading row is printed wherever the label
 * changes; `sectionBefore` is the label the page continues, so a page that
 * opens mid-section prints no heading and one that opens on a new section
 * prints its own: the heading carries across a page boundary. A list with no
 * sections prints none. */
export function sectionHeadingHtml(label) {
  return `<li class="pl-section"><h3 class="pl-section-title">${esc(label)}</h3></li>`
}

/** A page of songs as rows, with the section headings. */
export function songRowsHtml(songs, { sectionBefore = null } = {}) {
  let current = sectionBefore || null
  let out = ''
  for (const s of songs || []) {
    const label = s?.section || null
    if (label && label !== current) out += sectionHeadingHtml(label)
    current = label
    out += songRowHtml(s)
  }
  return out
}

/* ── The channel value block, for information ───────────────────────────── */

export function valueBlockHtml(recipients) {
  if (!Array.isArray(recipients) || !recipients.length) return ''
  const items = recipients.map((r) =>
    `<li class="pl-value-row"><span class="pl-value-name">${esc(r.name)}</span> <span class="pl-value-pct">${esc(String(r.pct))}%</span></li>`).join('')
  return `<section class="show-section" id="value-block">
    <div class="show-section-head">
      <h2>The Playlist’s Own Value Block</h2>
      <p class="show-section-sub">The playlist’s feed names these recipients. A Boost on this page pays the song’s own value block, never this one.</p>
    </div>
    <ul class="pl-value-list">${items}</ul>
  </section>`
}

/** An external link only when it is a safe URL. */
export function safeHref(url) {
  return isSafeUrl(url) ? url : null
}

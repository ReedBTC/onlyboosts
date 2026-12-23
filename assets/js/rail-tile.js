/* The discovery homepage's tile and rail — FACTS, two-sided.
 *
 * A rail is a row of square artwork tiles with a rank badge, a title and one
 * line under it; the homepage Function renders every fact rail with this and
 * discover.js rebuilds a rail with the same function when the edge could not,
 * or when a rail is personal (Follows, Recommended) and can only be built in
 * the browser. Same source on both sides, byte-identical by construction —
 * see "One Module, Imported From Both Sides" in CLAUDE.md.
 *
 * ⚠️ TWO-SIDED RULES: siblings are imported as './x.js?v=…' (the stamper
 * rewrites the version), no clock reads, no unpinned locale, nothing from the
 * DOM. Verbs (the artwork fallback walk) are attached by discover.js.
 */
import { coverChain, withThumb } from './cover-art.js?v=ob-v513'
import { rankLabel } from './rank.js?v=ob-v513'
import { showPageHref, episodePageHref, publisherPageHref } from './show-link.js?v=ob-v513'
import { boosterPageHref } from './booster-link.js?v=ob-v513'
import { languageName } from './lang-name.js?v=ob-v513'
import { pacificWeekStart } from './pacific-week.js?v=ob-v513'

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ))
}
function attr(name, v) { return v ? ` ${name}="${esc(v)}"` : '' }

/** Compact sats: 1234 -> "1.2k", 38849 -> "38.8k", 1500000 -> "1.5M". */
export function kSats(n) {
  n = Number(n) || 0
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M'
  if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'k'
  return String(n)
}

/** "38.8k sats · 7 boosters", the one figure line an unranked tile carries.
 *  Sats first: the site's one order for the three figures is sats, boosts,
 *  boosters (Reed's call, 2026-10-29), and this line names two of them. */
export function statsLine({ boosters, sats }) {
  const parts = []
  if (sats != null) parts.push(`${kSats(sats)} sats`)
  if (boosters != null) parts.push(`${Number(boosters)} booster${Number(boosters) === 1 ? '' : 's'}`)
  return parts.join(' · ')
}

/**
 * The chart triplet under a charted tile — rank in sats / boosts / boosters,
 * which is the chart formula's own order and the order the detail pages'
 * stat tiles print (Reed's call, 2026-10-29: one order for the three figures
 * everywhere; it was sats / boosters / boosts until then). It says WHY a
 * tile is where it is. Reed's call, 2026-10-17: the "7 boosters · 38.8k
 * sats" line was unreadable at tile size. Reads either the weekly chart's
 * `r_*` columns or a ranked endpoint's `chart` object; null when the row
 * carries neither. Returns the three places as numbers; `rankTriplet` is the
 * plain-text form, `rankTripletHtml` the iconed one the tiles and the hero
 * print.
 */
function tripletOf(r) {
  const c = r && r.chart
  if (c && c.sats != null && c.boosts != null && c.boosters != null) return { sats: c.sats, boosts: c.boosts, boosters: c.boosters }
  if (r && r.r_sats != null && r.r_boosts != null && r.r_boosters != null) return { sats: r.r_sats, boosts: r.r_boosts, boosters: r.r_boosters }
  return null
}
export function rankTriplet(r) {
  const t = tripletOf(r)
  return t ? `${t.sats}/${t.boosts}/${t.boosters}` : null
}
export const TRIPLET_TITLE = 'Rank in sats / boosts / boosters'

/* ⚠️ ONE ICON PER FIGURE, AND THE SAME THREE WHEREVER THE TRIPLET IS PRINTED
 * (Reed's ask, 2026-10-29: the words do not fit at tile size, so a Bitcoin
 * sign marks sats, a speech bubble boosts and a person boosters). Lucide's
 * shapes (ISC), stroked in currentColor so they take the line's colour in
 * both themes. Each figure carries its own tooltip and the icon is hidden
 * from assistive tech, the tooltip's words being the label. */
const SVG = (d) => `<svg class="rt-ico" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${d}</svg>`
export const FIGURE_ICONS = {
  /* Drawn here rather than Lucide's: Lucide's sign is tilted and its two
     bowls the same size, which read upside down at 12px (Reed, 2026-10-29).
     Upright, the lower bowl wider and taller than the upper, as the sign is
     set in type, with the two strokes through top and bottom. */
  sats: SVG('<path d="M6 5h7a3.25 3.25 0 0 1 0 6.5H8"/><path d="M8 11.5h6a3.75 3.75 0 0 1 0 7.5H6"/><path d="M8 5v14"/><path d="M10 3v2M13.5 3v2M10 19v2M13.5 19v2"/>'),
  boosts: SVG('<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>'),
  boosters: SVG('<circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/>'),
}
/* ⚠️ THE MEDIUM BADGE ON THE ARTWORK, ON A MIXED RAIL ONLY (Reed's ask,
 * 2026-10-29; mixed rails only since 2026-10-30): New and Noteworthy and
 * Podcasters Recommend mix the two sides, and a reader who opens an album
 * expecting a show is surprised. Every other rail is one side and its
 * heading says which ("Top Podcasts This Week"), so the mappers below pass
 * no medium and only a caller that sets `medium` gets the badge: a LABEL, icon and word ("Podcast", "Music"), on
 * a light chip in the artwork's bottom-right corner. It was an icon on the
 * rank's own dark circle in the top-right for one round, and Reed read the
 * pair as one statement ("#4 and a microphone?"); the word, the light
 * chip and the far corner keep it from looking like a figure. The
 * partition rule applies: anything not `music` is the podcast side. A
 * person's tile carries none. */
const MEDIUM_BADGE = {
  podcast: { word: 'Podcast', svg: SVG('<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/>') },
  music: { word: 'Music', svg: SVG('<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>') },
}
export const mediumSide = (m) => (m === 'music' ? 'music' : 'podcast')
function mediumBadge(medium) {
  const b = medium && MEDIUM_BADGE[mediumSide(medium)]
  return b ? `<span class="rt-medium rt-medium--${mediumSide(medium)}">${b.svg}${b.word}</span>` : ''
}

const FIGURE_WORD = { sats: 'sats', boosts: 'boosts', boosters: 'boosters' }
export function rankTripletHtml(r, { plain = false } = {}) {
  const t = tripletOf(r)
  if (!t) return null
  /* "#6 / #2 / #3", each behind its icon: without the number sign the
     figures read as counts ("2 comments"), not places (Reed, 2026-10-29).
     `rt-d<n>` is the triplet's digit count, which discover.css sizes the
     line by so the longest triplet still fits the artwork's width. */
  const ks = ['sats', 'boosts', 'boosters']
  const digits = ks.reduce((n, k) => n + String(t[k]).length, 0)
  return `<span class="rt-trip rt-d${Math.min(Math.max(digits, 3), 9)}">` + ks.map((k) =>
    `<span class="rt-fig"${plain ? '' : ` role="button" tabindex="0" aria-haspopup="dialog" data-fig="${k}" data-place="${esc(t[k])}"`} title="#${esc(t[k])} in ${FIGURE_WORD[k]}">${FIGURE_ICONS[k]}<span class="rt-sr">Rank in ${FIGURE_WORD[k]}: </span><span class="rt-hash">#</span>${esc(t[k])}</span>`
  ).join('<span class="rt-slash" aria-hidden="true">/</span>') + '</span>'
}

/**
 * The chart pages' ranks line (Reed, 2026-12-23: "number 1 in sats, number 2
 * in boosts, number 5 in boosters", which the homepage tiles already say).
 * The same triplet for the range the reader picked, PLAIN: those pages wire no
 * explainer, so no figure is a button (one present and inert is worse than
 * none); each keeps its title. Empty unless the row carries the chart's three
 * places, which only the Chart sort computes. A fact, so both sides render it
 * from here; the four list cards (shows and albums, episodes and songs,
 * artists, playlists) print it under their figures.
 */
export function chartRanksHtml(r) {
  const trip = rankTripletHtml(r, { plain: true })
  return trip ? `<div class="pcast-meta ob-chart-ranks"><span class="ob-stats-label">Ranks:</span>${trip}</div>` : ''
}

/** A record's chart places as a card keeps them, or null. */
export function chartOf(p) {
  const c = p && p.chart
  return c && [c.sats, c.boosts, c.boosters].every((n) => Number.isFinite(n) && n > 0)
    ? { sats: c.sats, boosts: c.boosts, boosters: c.boosters }
    : null
}

/**
 * One tile. `rank`/`tied` come from the server's ranking (never re-derived
 * here); `href` null renders the tile as a plain figure rather than a dead
 * link. `glyph` is the no-artwork fallback text (a medium's emoji). `sub`
 * is the one line under the title; `subTitle` its tooltip; `gold` marks the
 * rank badge (a #40HPW member over the goal).
 */
/* `external` opens the link in a new tab (the /show podroll's tiles for a
 * show this site has no page for point at BoostMeBitch, 2026-11-07). */
/* `thumb` is the tile's subject ({ kind, id }, cover-art.js#thumbUrl): its
 * thumbnail leads the chain, then the picture itself, then art2. */
export function tileHtml({ rank = null, tied = false, href = null, title, sub = '', subHtml = '', subTitle = '', subClass = '', img = null, art2 = null, thumb = null, glyph = '🎙', gold = false, person = false, medium = null, external = false }) {
  const chain = withThumb(thumb, coverChain(img, art2))
  const media = chain.length
    ? `<img alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" src="${esc(chain[0])}"${attr('data-art2', chain[1])}${attr('data-art3', chain[2])} />`
    : `<span class="rt-glyph" aria-hidden="true">${esc(glyph)}</span>`
  const badge = rank != null
    ? `<span class="rt-rank${gold ? ' rt-rank--gold' : ''}"${tied ? ' data-tied="1"' : ''}>${esc(rankLabel(rank, tied))}</span>`
    : ''
  const inner =
    `<span class="rt-media${chain.length ? '' : ' rt-media--none'}">${media}${badge}${person ? '' : mediumBadge(medium)}</span>` +
    `<span class="rt-title">${esc(title || 'Untitled')}</span>` +
    (subHtml || sub ? `<span class="rt-sub${subClass ? ' ' + subClass : ''}"${attr('title', subTitle)}>${subHtml || esc(sub)}</span>` : '')
  /* A PERSON'S tile is round (Reed's call, 2026-10-18): a face in a circle
     reads as an individual where a square reads as content. The class is
     the only difference; discover.css does the rest. */
  const li = `<li class="rail-tile${person ? ' rail-tile--person' : ''}">`
  return href
    ? `${li}<a class="rt" href="${esc(href)}"${external ? ' target="_blank" rel="noopener"' : ''}>${inner}</a></li>`
    : `${li}<span class="rt">${inner}</span></li>`
}

/** The row. An empty list renders the rail's own empty line, never nothing. */
export function railListHtml(tiles, { empty = 'Nothing here yet.' } = {}) {
  if (!tiles.length) return `<p class="rail-empty">${esc(empty)}</p>`
  return `<ol class="rail-list">${tiles.join('')}</ol>`
}

/* ⚠️ THE FIGURE LINE IS FOR RANKED RAILS ONLY (Reed's call, 2026-10-29):
 * the triplet says why a tile holds its place on a chart, and a personal
 * rail (the two Recommended rails, Top Shows From Your Follows, the Because
 * rails) is not that chart, so its tiles carry the title alone. `bare(tile)`
 * wraps any mapper below; the row is flagged, never mutated. */
const BARE = Symbol('bare')
export const bare = (tile) => (r, i) => tile({ ...r, [BARE]: true }, i)

/* ── Row → tile, one mapper per subject, so the edge and the browser agree
 * on what a tile says. Each takes the row shape its endpoint answers:
 * the weekly chart's (`image`/`artwork`/`booster_count`) or the ranked
 * endpoints' records (`img`/`art2`/`boosters`); both are accepted so a rail
 * can be rebuilt from either source. `rank`/`tied` are the server's. ── */
function subOf(r, fallback) {
  if (r && r[BARE]) return {}
  const t = rankTripletHtml(r)
  return t ? { subHtml: t, subClass: 'rt-ranks' } : { sub: fallback }
}
export function showTile(r, i) {
  return tileHtml({
    rank: r.rank ?? i + 1, tied: !!r.tied,
    href: showPageHref(r.guid),
    title: r.title,
    ...subOf(r, statsLine({ boosters: r.booster_count ?? r.boosters, sats: r.total_sats ?? r.sats })),
    img: r.image ?? r.img, art2: r.artwork ?? r.art2, thumb: { kind: 'podcast', id: r.guid }, glyph: '🎙',
  })
}
export function albumTile(r, i) {
  return tileHtml({
    rank: r.rank ?? i + 1, tied: !!r.tied,
    href: showPageHref(r.guid),
    title: r.title,
    ...subOf(r, r.author || statsLine({ boosters: r.booster_count ?? r.boosters, sats: r.total_sats ?? r.sats })),
    img: r.image ?? r.img, art2: r.artwork ?? r.art2, thumb: { kind: 'podcast', id: r.guid }, glyph: '🎵',
  })
}
export function episodeTile(r, i, glyph = '🎙') {
  return tileHtml({
    rank: r.rank ?? i + 1, tied: !!r.tied,
    href: episodePageHref(r.guid, r.title),
    title: r.title,
    ...subOf(r, r.show?.title || statsLine({ boosters: r.boosters, sats: r.sats })),
    img: r.img || r.show?.img, art2: r.show?.art2, thumb: { kind: 'episode', id: r.guid }, glyph,
  })
}
/** A song row off the weekly chart (functions/_shared/week-charts.js: the
 *  episode level, so `guid` is the item guid, `p_title` the album and
 *  `p_image` its cover) as the episode tile, the triplet carried over. */
export function chartSongTile(r, i) {
  return episodeTile({ ...r, img: r.image || r.p_image, show: { title: r.p_title, img: r.p_image, art2: r.artwork } }, i, '🎵')
}
/** An episode of a followed podcast, for Latest From Podcasts You Follow
 *  (2026-11-08): no place applies, so the show's name sits under the title.
 *  The row is /api/v1/follows/latest's. */
export function latestTile(r) {
  return tileHtml({
    rank: null,
    // With its show, since most of these episodes have no boost and their page
    // is Podcast Index's (2026-12-11; Adam's 404s, 2026-12-10).
    href: episodePageHref(r.guid, r.title, r.show?.guid || null),
    title: r.title,
    sub: r.show?.title || '',
    // The row comes live from Podcast Index and its episode is rarely in D1,
    // so its thumbnail is asked of the show, and only when the tile shows
    // the show's picture (the Coordinator's check, 2026-12-10: every tile
    // here was a Function call and a 404 before its picture loaded).
    img: r.img || r.show?.img, art2: r.show?.art2,
    thumb: r.show?.guid && (!r.img || r.img === r.show?.img) ? { kind: 'podcast', id: r.show.guid } : null, glyph: '🎙',
  })
}

/** A locked rail's track: the dim placeholder tiles with a card over them,
 *  the homepage's shape (index.html ships it static; recommend-rails.js
 *  renders it for the owner's hooks on /booster). */
export function lockedRailHtml({ title, text, actions = '' }) {
  const w1 = [80, 70, 85, 65, 75, 80, 60, 85, 70, 75]
  const w2 = [50, 45, 55, 40, 50, 45, 55, 40, 50, 45]
  const ph = w1.map((w, i) => `<li class="rail-tile"><span class="rt"><span class="rt-media"></span><span class="rail-locked-ph" style="width: ${w}%"></span><span class="rail-locked-ph" style="width: ${w2[i]}%"></span></span></li>`).join('')
  return `<div class="rail-track rail-locked" data-locked><ol class="rail-list" aria-hidden="true">${ph}</ol>` +
    `<div class="rail-locked-card"><div><div><h3>${esc(title)}</h3><p>${esc(text)}</p></div>${actions ? `<span class="rail-locked-actions">${actions}</span>` : ''}</div></div></div>`
}

export function artistTile(r, i) {
  return tileHtml({
    rank: r.rank ?? i + 1, tied: !!r.tied,
    href: publisherPageHref(r.guid),
    title: r.title,
    ...subOf(r, statsLine({ boosters: r.booster_count ?? r.boosters, sats: r.total_sats ?? r.sats })),
    img: r.image ?? r.img, art2: r.artwork ?? r.art2, thumb: { kind: 'artist', id: r.guid }, glyph: '🎤',
  })
}

/** A #40HPW row (the hours endpoint's member shape) as a tile: the face, the
 *  name, "34.3 HPW", gold past the goal. Reed's call, 2026-10-17: the rail
 *  looks like every other rail, not like the board. The episode count came
 *  off the line on 2026-10-29 (Reed: it ran off the tile unread); the board
 *  and the Charts page still carry it. */
export function memberTile(m, i, goalHours = 40) {
  const h = Number(m.seconds) / 3600
  return tileHtml({
    rank: i + 1,
    href: boosterPageHref(m.npub, m.pk),
    title: m.name || (m.npub ? m.npub.slice(0, 12) + '…' : 'Unknown'),
    sub: `${h.toFixed(1)} HPW`,
    subTitle: 'Hours of podcasts boosted this week',
    img: m.pic, thumb: { kind: 'member', id: m.pk }, glyph: '👤', gold: h >= goalHours, person: true,
  })
}

/** A member from the member search (/api/v1/members?q=) as a tile. */
export function memberSearchTile(m) {
  return tileHtml({
    href: boosterPageHref(m.npub, m.pk),
    title: m.name || (m.npub ? m.npub.slice(0, 12) + '…' : 'Unknown'),
    sub: statsLine({ boosters: null, sats: m.sats }).replace(/^/, m.boosts != null ? `${Number(m.boosts)} boost${Number(m.boosts) === 1 ? '' : 's'} · ` : ''),
    img: m.pic, thumb: { kind: 'member', id: m.pk }, glyph: '👤', person: true,
  })
}

/* ── A LANGUAGE RAIL, head and track together (2026-10-22, Reed's ask: the
 * year's top podcasts in each of the three largest non-English languages).
 * The heading names the language, so the whole inside of the <section> is
 * rendered here rather than the track alone: functions/index.js fills the
 * section's marker pair with this and discover.js rebuilds it with the same
 * call when the edge could not. `n` is the slot (1..3), which is the
 * heading's id (`rail-lang-<n>`), the address the nav's Discover column
 * links. ── */
export function langChartHref(lang) {
  return `/podcasts/shows?range=1y&lang=${encodeURIComponent(lang)}`
}
export function langRailTitle(lang) {
  return `Top ${languageName(lang)} Podcasts This Year`
}
export function langRailHtml(n, lang, rows) {
  const href = langChartHref(lang)
  return `<div class="rail-head"><h2 id="rail-lang-${Number(n)}" data-lang="${esc(lang)}"><a href="${esc(href)}">${esc(langRailTitle(lang))}</a></h2>` +
    `<a class="rail-more" href="${esc(href)}">View the chart →</a></div>` +
    `<div class="rail-track">${railListHtml(rows.map(showTile), { empty: `No ${languageName(lang)}-language podcasts boosted this year.` })}</div>`
}

/* ── THE HEAD OF THE HOMEPAGE: THREE SLOTS, EACH THIS WEEK'S CHART OR LAST
 * WEEK'S FINAL ONE (Reed's call, 2026-11-29). From 2026-11-23 the page
 * opened on the last 7 days' podcasts and songs above the three weekly
 * charts, and the first four rails mostly repeated each other; the last 7
 * days were there because on a Monday morning the Pacific week has two rows
 * or none. Now each slot is a weekly board, the same one /charts shows:
 * LAST WEEK'S FINAL CHART until TUESDAY 08:00 US EASTERN (05:00 Pacific),
 * for the visitor who comes to see where the week landed, then THIS WEEK'S,
 * however full. ⚠️ ONE FIXED TIME FOR ALL THREE, NOT A ROW COUNT: Reed's
 * call the same day, after a ten-row guard held a thin week's song and
 * artist slots on last week's until Thursday ("I just want it to be
 * consistent"). 29 hours after the Pacific Monday is that moment in every
 * week: Eastern and Pacific change their clocks on the same Sundays, so
 * neither Monday nor Tuesday ever spans a change. The heading says which
 * week a slot shows. The marker pair wraps the heading, as the language
 * slots' does, and `data-window` on the h2 is the mode the browser's rank
 * explainer reads. No clock is read here: the caller passes `nowSec`. ── */
export const WEEK_RAIL_MIN = 10   // the tiles a slot shows
export const WEEK_FLIP_SEC = 29 * 3600   // Tuesday 05:00 Pacific, 08:00 Eastern
export const WEEK_RAILS = {
  'chart-shows': { kind: 'shows', noun: 'Podcast', plural: 'podcasts', hash: '#podcasts', tile: showTile },
  'chart-songs': { kind: 'songs', noun: 'Song', plural: 'songs', hash: '#songs', tile: chartSongTile },
  'chart-artists': { kind: 'artists', noun: 'Artist', plural: 'artists', hash: '#artists', tile: artistTile },
}
/** 'final' (last week's board) from the Pacific Monday until Tuesday
 *  08:00 Eastern; 'chart' (this week's) after that. */
export function weekRailMode(nowSec) {
  const t = Number(nowSec)
  return t - pacificWeekStart(t) < WEEK_FLIP_SEC ? 'final' : 'chart'
}
export function weekRailTitle(key, mode) {
  const n = WEEK_RAILS[key].noun
  return mode === 'chart' ? `OnlyBoosts Weekly ${n} Chart` : `Last Week's ${n} Chart`
}
export function weekRailEyebrow(key, mode) {
  return `#1 ${WEEK_RAILS[key].noun} ${mode === 'chart' ? 'This Week' : 'Last Week'}`
}
/* "Nov 23 to Nov 29, 2026", chart-board.js's weekSpan restated (that module
   imports this one). en-US in UTC: a Pacific Monday's UTC date is the same
   day, Pacific being behind UTC; `+ 6 days` is Sunday under either offset. */
function weekSpanOf(ws) {
  const opts = { month: 'short', day: 'numeric', timeZone: 'UTC' }
  const end = Number(ws) + 6 * 86400
  const a = new Date(Number(ws) * 1000).toLocaleDateString('en-US', opts)
  const b = new Date(end * 1000).toLocaleDateString('en-US', opts)
  return `${a} to ${b}, ${new Date(end * 1000).toLocaleDateString('en-US', { year: 'numeric', timeZone: 'UTC' })}`
}
/** One slot, head and track, from the board for the week `weekStart`. */
export function weekRailHtml(key, mode, rows, weekStart) {
  const r = WEEK_RAILS[key]
  const href = `/charts${r.hash}`
  const more = `<a class="rail-more" href="${esc(href)}">See the weekly charts →</a>`
  const head = `<div class="rail-head"><h2 id="rail-${esc(key)}" data-window="${esc(mode)}"><a href="${esc(href)}">${esc(weekRailTitle(key, mode))}</a></h2>` +
    (mode === 'chart' || !weekStart ? more : `<span class="rail-sub">Final, ${esc(weekSpanOf(weekStart))} · ${more}</span>`) + `</div>`
  const empty = mode === 'chart' ? `No ${r.plural} boosted yet this week.` : `No ${r.plural} were boosted last week.`
  return head + `<div class="rail-track">${railListHtml((rows || []).slice(0, WEEK_RAIL_MIN).map(r.tile), { empty })}</div>`
}

/* ── THE #40HPW RAIL FOLLOWS THE SAME CLOCK (Reed's call, 2026-11-29): last
 * week's final board until Tuesday 08:00 Eastern (`weekRailMode`), this
 * week's after. Its marker pair wraps the heading and the note too, since
 * both name the week. `members` are the hours endpoint's rows. ── */
export function hpwRailHtml(mode, members, goalHours, weekStart) {
  const final = mode === 'final'
  const href = '/charts#hpw'
  const more = `<a class="rail-more" href="${href}">The boards and the rules →</a>`
  const title = final ? 'Last Week&#39;s #40HPW Challenge' : 'Nostr Gang #40HPW Challenge'
  const head = `<div class="rail-head"><h2 id="rail-hpw-week" data-window="${final ? 'final' : 'chart'}"><a href="${href}">${title}</a></h2>` +
    (final && weekStart ? `<span class="rail-sub">Final, ${esc(weekSpanOf(weekStart))} · ${more}</span>` : more) + `</div>`
  const note = `<p class="rail-note">Share boosts for 40 hours of podcasts in a week. ${final ? 'Last week&#39;s final count' : 'This week so far'}, hours of podcasts boosted and the episodes that counted:</p>`
  const tiles = (members || []).slice(0, WEEK_RAIL_MIN).map((m, i) => memberTile(m, i, goalHours))
  return head + note + `<div class="rail-track">${railListHtml(tiles, { empty: final ? 'No qualifying boosts last week.' : 'No qualifying boosts yet this week.' })}</div>`
}

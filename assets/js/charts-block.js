/* The chart boards on /charts: the week's Top 10 with the week picker in its
 * title and Billboard's columns, last on chart and weeks on chart (2026-12-03,
 * peak dropped 2026-12-05; until then it sat beside Weeks at #1, the #40HPW
 * pair's arrangement). Reed's ask, 2026-09-03: the three default feeds
 * (Shows, Artists, Members' boosts) each read chart, then search, then the
 * sortable feed, and the Charts page comes down once they do.
 *
 * The rows are assets/js/chart-board.js, the two-sided module the /charts
 * page and the card frames render with, so a board here and a screenshot of
 * it are one function. The data is /api/v1/charts/<kind>, the page's own
 * queries behind JSON. The picker is week-picker.js, the members' own. The
 * share button is hpw-share.js with the chart boards' overrides.
 *
 * ⚠️ IT NEVER THROWS AND IT NEVER BLOCKS THE FEED BELOW IT — the members
 * boards' discipline: a chart that cannot load leaves the block saying so and
 * costs the reader nothing else.
 *
 * One instance per kind; the two blocks (shows, artists) are separate roots
 * with separate state, which is why this is a factory and not module state.
 */
import { boardHtml, weekRowHtml, weekSpan, weekLabel, COPY } from '/assets/js/chart-board.js?v=ob-v516'
import { weekDateString, prevWeek } from '/assets/js/pacific-week.js?v=ob-v516'
import { weekRailMode } from '/assets/js/rail-tile.js?v=ob-v516'
import { pickerHtml, wireWeekPicker, steppedWeek } from '/assets/js/week-picker.js?v=ob-v516'
import { mountShare } from '/assets/js/hpw-share.js?v=ob-v516'
import { reportButtonHtml } from '/assets/js/bug-link.js?v=ob-v516'
import { lastAnswer, keepAnswer } from '/assets/js/last-answer.js?v=ob-v516'

const API = '/api/v1/charts'
const ROWS = 10
const SITE = 'https://onlyboosts.social'
const TAB_OF = { shows: '/charts#podcasts', artists: '/charts#artists', songs: '/charts#songs' }
const PLACEHOLDER = 'Share your message about the OnlyBoosts Charts'

async function getJson(path, signal) {
  const resp = await fetch(path, { headers: { Accept: 'application/json' }, signal })
  if (!resp.ok) throw new Error(`${path}: HTTP ${resp.status}`)
  return resp.json()
}

/* The share button's options for a chart board. The image is the collector's
 * card for that board; the link is the tab the board lives on, live or past
 * (Reed, 2026-09-03: the Charts page is coming down, so no link points at it;
 * the picture names the week). */
function shareOpts(kind, { key, title, isLive }) {
  const heading = COPY.sections[kind].heading
  return {
    key, title, isLive,
    image: `/api/og/charts/${key}.png`,
    link: `${SITE}${TAB_OF[kind]}`,
    alt: `OnlyBoosts Charts: ${heading}, ${title}`,
    tag: 'onlyboosts',
    filename: `onlyboosts-charts-${key}.png`,
    placeholder: PLACEHOLDER,
  }
}

/**
 * Fill one feed's chart block. Idempotent by a marker, because the feed can
 * be activated many times and this is one fetch pair. `root` is the
 * `[data-charts-block]` element; `kind` is 'shows' | 'artists'.
 */
export async function renderChartsBlock(root, kind) {
  if (!root || root.dataset.chartsState === 'done' || root.dataset.chartsState === 'loading') return
  const host = root.querySelector('[data-charts-boards]')
  if (!host || !TAB_OF[kind]) return
  root.dataset.chartsState = 'loading'
  /* Billboard's columns need the board's whole width, so the week's Top 10
   * stands alone: its Weeks at #1 companion came off with the columns (Reed,
   * 2026-12-03: "with the billboard style charts ... we don't need the weeks
   * at number one anymore"), and the boards, their endpoint and their cards
   * were retired on 2026-12-05 (Reed: weeks on chart says more). */
  host.classList.add('cb-boards--stacked')
  host.innerHTML = '<p class="cb-empty">Loading the charts…</p>'

  /* ══ THE WEEK PICKER'S STATE ══ — the members board's four values, per
   * block. `live` and `first` come off the envelope, never off Date.now(). */
  let live = null, first = null, shown = null
  let seq = 0

  const weekBoardHtml = (ws, rows, isCurrent, empty) => boardHtml({
    board: `${kind}-week`,
    titleHtml: pickerHtml(ws, live, first),
    sub: isCurrent ? `In progress. ${weekSpan(ws)}.` : `${weekSpan(ws)}.`,
    /* The raw figures under the triplet, this page's boards only (2026-11-29),
     * and Billboard's three columns (the billboard-columns mockup, 2026-12-03). */
    rows: rows.map((r) => weekRowHtml(kind, r, { figures: true, billboard: true })),
    empty,
    colhead: true,
    billboard: true,
  })
  const shareWeek = () => {
    const el = host.querySelector(`[data-cb-board="${kind}-week"]`)
    if (!el || !shown) return
    const isLive = !live || shown >= live
    mountShare(el, {
      ...shareOpts(kind, {
        key: `${kind}-${weekDateString(shown)}`,
        title: `Week of ${weekLabel(shown)}`,
        isLive,
      }),
      /* The link button beside the picture (Reed, 2026-12-05): the section's
       * own address, whatever week is on screen, since a week has none. */
      pageLink: { url: `${SITE}${TAB_OF[kind]}`, title: root.querySelector('h2')?.textContent?.trim() || 'OnlyBoosts Charts' },
    })
  }

  /* ⚠️ THE TITLE IS REPAINTED BEFORE THE FETCH, NOT AFTER IT, and the
   * previous week's rows are not kept under the new title — members-board.js's
   * showWeek, for the same two reasons. */
  async function showWeek(ws, { scroll = false } = {}) {
    const mine = ++seq
    shown = ws
    const isCurrent = !live || ws >= live
    const paint = (html) => {
      const el = host.querySelector(`[data-cb-board="${kind}-week"]`)
      if (el) el.outerHTML = html
    }
    paint(weekBoardHtml(ws, [], isCurrent, 'Loading the chart…'))
    if (scroll) host.querySelector(`[data-cb-board="${kind}-week"]`)?.scrollIntoView({ block: 'nearest' })
    try {
      const qs = isCurrent ? '?history=1' : `?week=${weekDateString(ws)}&history=1`
      const data = await getJson(`${API}/${kind}${qs}`)
      if (mine !== seq) return
      // Render the week the SERVER resolved, never the one asked for.
      shown = data.week_start || ws
      if (data.current_week) live = data.current_week
      if (data.first_week) first = data.first_week
      const cur = data.is_current !== false
      paint(weekBoardHtml(shown, data.rows || [], cur, cur ? COPY.emptyLive : COPY.emptyPast))
      shareWeek()
    } catch (err) {
      if (mine !== seq) return
      console.warn(`[charts:${kind}] week failed`, err)
      paint(weekBoardHtml(shown, [], isCurrent, 'This week could not be loaded.'))
      host.querySelector(`[data-cb-board="${kind}-week"] .cb-empty`)?.insertAdjacentHTML('beforeend',
        reportButtonHtml(`The ${kind} chart for ${weekDateString(ws)} could not be loaded: ${err?.message || err}`, 'Weekly charts'))
    }
  }

  /* ⚠️ THE LAST ANSWER FIRST (Reed, 2026-12-23: "load the cached version
   * and then lazy load any updates"; last-answer.js). The board this browser
   * opened on last time, if under a day old, paints at once; the fresh one
   * below replaces it. Painted only: the picker and the share button are
   * wired on the fresh paint, which follows within a second. */
  const KEPT = `charts:${kind}`
  const kept = lastAnswer(KEPT)
  // ⚠️ A COPY THAT WILL NOT PAINT IS DROPPED, NOT FATAL: outside this guard a
  // throw would end the function before the fetch, and the bad copy would
  // never be replaced.
  let keptShown = false
  if (kept && Array.isArray(kept.rows)) {
    try {
      host.innerHTML = weekBoardHtml(kept.week_start || null, kept.rows, kept.is_current !== false,
        kept.is_current !== false ? COPY.emptyLive : COPY.emptyPast)
      keptShown = true
    } catch (err) {
      console.warn(`[charts:${kind}] kept board would not paint`, err)
      host.innerHTML = '<p class="cb-empty">Loading the charts…</p>'
    }
  }

  try {
    /* The first read carries the history too, even when last week is the
     * one shown: it is the fallback if that read fails, and with the
     * completed weeks in KV the columns cost the server almost nothing
     * (the Coordinator's review, 2026-12-05). */
    const finalMode = weekRailMode(Math.floor(Date.now() / 1000)) === 'final'
    let week = await getJson(`${API}/${kind}?history=1`)
    live = week.current_week || week.week_start || null
    first = week.first_week ?? null
    /* THE BOARD OPENS ON THE WEEK THE HOMEPAGE'S SLOT SHOWS (2026-11-29):
     * last week's final chart until Tuesday 08:00 Eastern (weekRailMode);
     * the picker's forward arrow reaches the week in progress. A failed
     * read keeps this week's. */
    if (live && finalMode && (first == null || prevWeek(live) >= first)) {
      week = await getJson(`${API}/${kind}?week=${weekDateString(prevWeek(live))}&history=1`)
        .catch((err) => { console.warn(`[charts:${kind}] last week failed`, err); return week })
    }
    shown = week.week_start || live
    const cur = week.is_current !== false
    keepAnswer(KEPT, week)
    host.innerHTML = weekBoardHtml(shown, week.rows || [], cur, cur ? COPY.emptyLive : COPY.emptyPast)
    wireWeekPicker(root, {
      go: (ws, { jump } = {}) => showWeek(ws, { scroll: !!jump }),
      step: (dir) => { const to = steppedWeek(shown || live, dir, { live, first }); if (to) showWeek(to) },
    })
    shareWeek()
    root.dataset.chartsState = 'done'
  } catch (err) {
    console.warn(`[charts:${kind}] boards failed`, err)
    // The kept board stays rather than giving way to an error, and says what
    // it is: nothing on /charts asks again, so the next visit is the retry.
    if (keptShown) {
      host.insertAdjacentHTML('beforeend', '<p class="cb-empty">This is the chart from your last visit; it could not be refreshed just now.' +
        reportButtonHtml(`The ${kind} charts did not refresh: ${err?.message || err}`, 'Weekly charts') + '</p>')
      root.dataset.chartsState = ''
      return
    }
    host.innerHTML = '<p class="cb-empty">The charts are unavailable right now.' +
      reportButtonHtml(`The ${kind} charts did not load: ${err?.message || err}`, 'Weekly charts') + '</p>'
    // Not 'done': approaching the feed again retries.
    root.dataset.chartsState = ''
  }
}

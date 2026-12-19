/* The Playlists chart, the fourth view of the Music charts (2026-12-19, Reed:
 * "treat each playlist as an album"; docs/playlists.md).
 *
 * A card is a music playlist, ranked the way the Albums chart ranks an album:
 * over the Nostr boosts to its songs, by the OnlyBoosts Charts by default,
 * over a boost-time range, globally or from the reader's Nostr follows.
 * Expanding a card lists the songs boosted in that range. This module is
 * artists-feed.js with its subject swapped (that file is shows-feed.js less
 * the adoption machinery and the medium split); the three stay parallel on
 * purpose, and a fix in one usually wants the others read.
 *
 * ⚠️ `pending`: until the collector's per-range figures exist the endpoint
 * answers a windowed range with no rows and `pending: true`, and this feed
 * says so in words rather than showing another range's figures.
 */
import { getPlaylistPage } from '/assets/js/ob-live.js?v=ob-v494'
import { resolveFollows } from '/assets/js/follow-set.js?v=ob-v494'
import {
  rangeDays, rangeCutoff, rangeControl, sortControl, mountFeedControls, RANGE_OPTIONS,
} from '/assets/js/feed-controls.js?v=ob-v494'
import { mountFeedNote, resetFeedNote, viewNote, CHART_INFO } from '/assets/js/feed-note.js?v=ob-v494'
import {
  LANG_ALL, languageOptions, langControl, langNote, langNoMatchText, langLabelFor,
} from '/assets/js/feed-lang.js?v=ob-v494'
import { competitionRanks, rankLabel, markSliceTies } from '/assets/js/rank.js?v=ob-v494'
import {
  COPY, toCard, playlistCardHtml, playlistRankValue,
  SORT_OPTIONS, RANKED_SORTS, PLAYLIST_CARDS_PER_PAGE,
} from '/assets/js/playlist-card.js?v=ob-v494'
import { wirePlaylistCards } from '/assets/js/playlist-card-actions.js?v=ob-v494'
import { showToast } from '/assets/js/copy-npub.js?v=ob-v494'
import { reportButton, retryButton } from '/assets/js/bug-link.js?v=ob-v494'

/* The hash's language / view on an already-hydrated feed — the same two doors
 * every ranked renderer keeps; see the twin maps in shows-feed.js. */
const LANG_APPLY = new Map()
document.addEventListener('lb:set-feed-lang', (e) => {
  const detail = e && e.detail
  const apply = detail && detail.feed && LANG_APPLY.get(detail.feed)
  if (apply) apply(detail.lang || LANG_ALL)
})
const VIEW_APPLY = new Map()
document.addEventListener('lb:set-feed-view', (e) => {
  const detail = e && e.detail
  const apply = detail && detail.feed && VIEW_APPLY.get(detail.feed)
  if (apply) apply(detail)
})

const PAGE_SIZE = PLAYLIST_CARDS_PER_PAGE

function h(tag, attrs = {}, kids = []) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue
    if (k === 'class') el.className = v
    else if (k === 'text') el.textContent = v
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v)
    else el.setAttribute(k, v)
  }
  for (const kid of [].concat(kids)) {
    if (kid == null) continue
    el.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid)
  }
  return el
}

function renderPlaceholder(list, title, body) {
  list.className = ''
  list.replaceChildren(h('div', { class: 'feed-placeholder' }, [
    h('strong', { text: title }), document.createTextNode(body || ''),
  ]))
  // A failure placeholder ("Couldn’t load …") offers the report link (bug-link.js, 2026-11-29); an empty one does not.
  const rb = /^Couldn[’']t load/.test(title) ? reportButton(`${title}.${body || ''}`, 'Playlists feed') : null
  // A failure also offers Try again (2026-12-09): an app opened from the home screen has no reload button.
  if (/^Couldn[’']t load/.test(title)) list.querySelector('.feed-placeholder')?.append(' ', retryButton())
  if (rb) list.querySelector('.feed-placeholder')?.append(' ', rb)
}


/** One page of ranked playlists, adapted into the card's shape. */
async function loadPlaylistPage({ follows = null, sort, range, lang, offset, q = null, signal }) {
  const { records, nextOffset, pending } = await getPlaylistPage({
    follows, sort, range, lang, offset, q, signal })
  const items = records.map(toCard)
  // A `q=` page's rows carry the server's rank over the FULL ordering.
  for (const it of items) if (Number.isFinite(it.rank)) it._rank = it.rank
  // The chart sort ranks EVERY row server-side; its corpus-true tie flag
  // rides beside the rank (see toCard) rather than being re-derived here.
  for (const it of items) if (it.tied) it._tied = true
  return { items, nextOffset, pending }
}

/**
 * @param {Element} [opts.panel]  the feed's panel, for its feed key
 * @param {Element} opts.list     the [data-feed-list] container to fill
 * @param {string}  [opts.lang]   the OPENING language, off the hash
 * @param {string}  [opts.range]  the OPENING range, off the hash
 * @param {string}  [opts.sort]   the OPENING sort, off the hash
 */
export async function renderPlaylists({ panel, list, scope = 'global', lang = null, range = null, sort = null } = {}) {
  if (!list) return
  const copy = COPY
  // Numerals are withheld on Follows — the shows-feed.js rule, same reason.
  const showRanks = scope !== 'follows'
  resetFeedNote(panel)

  // The follows resolution, mirrored from shows-feed.js / feeds-podcasts.js.
  let follows = null
  if (scope === 'follows') {
    const res = await resolveFollows()
    if (res.status === 'signed-out') {
      renderPlaceholder(list, 'Log in to see this feed', 'This view ranks what your Nostr follows boosted, so it needs you logged in.')
      return
    }
    if (res.status === 'unavailable') {
      renderPlaceholder(list, 'Couldn’t load your Nostr follows', 'The relays holding your Nostr follows did not answer.')
      return
    }
    if (res.status === 'empty') {
      renderPlaceholder(list, ...copy.noFollows)
      return
    }
    follows = res.follows
  }

  /* ⚠️ CHART RANK, matching every ranked feed since 2026-08-31 (Reed's
   * call) — also the endpoint's own default, and what the hash elides. It
   * was 'boosters' from this feed's first day. */
  const DEFAULT_SORT = 'chart'
  const urlRange = (typeof range === 'string' && RANGE_OPTIONS.some((o) => o[0] === range)) ? range : ''
  const urlSort = (typeof sort === 'string' && SORT_OPTIONS.some((o) => o[0] === sort)) ? sort : ''
  let rangeKey = urlRange || 'all'
  let sortKey = urlSort || DEFAULT_SORT
  const feedKey = panel?.dataset.feed || `playlists-${scope}`

  function reportView() {
    document.dispatchEvent(new CustomEvent('lb:feed-view', {
      detail: {
        feed: feedKey,
        range: rangeKey === 'all' ? '' : rangeKey,
        sort: sortKey === DEFAULT_SORT ? '' : sortKey,
      },
    }))
  }
  // A URL-supplied key the tables refused: rewrite the hash to what renders.
  if ((range && range !== urlRange) || (sort && sort !== urlSort)) reportView()

  let langKey = (typeof lang === 'string' && lang) ? lang : LANG_ALL
  let langLabel = langLabelFor(langKey)
  let langOptions = null
  let langCtl = null
  /* The music menu: a playlist is music, and the filter runs over the
   * playlist feed's own <language> server-side (NULL is unknown, never
   * English). */
  const langOptionsP = languageOptions({ medium: 'music' })

  let rows = []
  let pending = false
  let nextOffset = 0
  let loading = false
  let view = []
  let shown = 0
  let seq = 0
  let search = null
  let picked = null
  let pickedItem = null
  let pickLoading = false
  let pickSeq = 0
  let query = ''

  /* `data-playlist-list` is what a card's drawer walks up to for the active
   * window: `data-range` for the windows the collector keeps, and
   * `data-since` beside the follow set for a Follows card, read at OPEN time
   * so a range change moves every drawer with it. */
  const cards = h('div', { class: 'pcast-list', 'data-playlist-list': '' })
  // The drawer's corpus rides the container — see show-card-actions.js.
  if (follows) cards.obFollows = follows
  const moreWrap = h('div', { class: 'pcast-more-wrap' })

  const cutoff = () => rangeCutoff(rangeKey)

  function paintMore() {
    const slice = view.slice(shown, shown + PAGE_SIZE)
    if (slice.length) {
      const since = cutoff()
      cards.setAttribute('data-range', rangeKey)
      if (since) cards.setAttribute('data-since', String(since))
      else cards.removeAttribute('data-since')
      cards.insertAdjacentHTML('beforeend', slice.map((p) => playlistCardHtml(p, {
        rank: (showRanks && RANKED_SORTS.has(sortKey)) ? rankLabel(p._rank, p._tied) : null,
        copy,
      })).join(''))
      wirePlaylistCards(cards)
    }
    shown += slice.length
    moreWrap.replaceChildren()

    const local = view.length - shown
    const canFetch = !picked && nextOffset != null
    if (local <= 0 && !canFetch) return
    const batch = local > 0 ? Math.min(PAGE_SIZE, local) : PAGE_SIZE
    const btn = h('button', {
      class: 'pcast-showmore', type: 'button',
      onclick: async () => {
        if (local > 0) { paintMore(); return }
        if (loading) return
        loading = true
        btn.disabled = true
        btn.textContent = 'Loading…'
        try {
          const next = await loadPlaylistPage({ follows, sort: sortKey, range: rangeKey, lang: langKey, q: query || null, offset: nextOffset })
          rows = rows.concat(next.items)
          nextOffset = next.nextOffset
          rebuild({ keepShown: true })
        } catch (e) {
          console.warn('[playlists] load more failed', e)
          btn.disabled = false
          btn.textContent = copy.moreLabel(batch)
        } finally {
          loading = false
        }
      },
    }, copy.moreLabel(batch))
    moreWrap.appendChild(h('div', { class: 'pcast-more-group' }, [
      btn,
      h('div', { class: 'pcast-more-count', text: copy.countLine(shown) }),
    ]))
  }

  function rebuild({ keepShown = false } = {}) {
    /* Rank first, filter second — competition ranks on the unfiltered list,
     * server ranks kept verbatim on a query's rows. See shows-feed.js. */
    /* Chart rows wear the server's rank and tie flag on every row — a tuple
     * standing the client cannot re-derive — so neither branch below runs. */
    if (sortKey !== 'chart' && query && !picked) markSliceTies(rows)
    if (sortKey !== 'chart' && !picked && !query) {
      const ranks = competitionRanks(rows, playlistRankValue(sortKey))
      rows.forEach((p, i) => { p._rank = ranks[i].rank; p._tied = ranks[i].tied })
    }
    search?.refresh()
    view = picked ? (pickedItem ? [pickedItem] : []) : rows
    const from = keepShown ? shown : 0
    shown = from
    if (!keepShown) cards.replaceChildren()
    moreWrap.replaceChildren()
    if (!view.length) {
      const empty = pending ? copy.pending : rangeKey === 'all' ? copy.emptyAll : copy.emptyWindow
      cards.appendChild(pickLoading
        ? h('div', { class: 'feed-placeholder' }, [
            h('strong', { text: 'Loading…' }),
            `Fetching ${picked?.label || 'that one'}.`,
          ])
        : picked
          ? h('div', { class: 'feed-placeholder' }, [
              h('strong', { text: 'Not in this range' }),
              copy.outOfRange(picked.label),
            ])
          : query
            ? h('div', { class: 'feed-placeholder' }, [
                h('strong', { text: `No matches for “${query}”` }),
                noMatch(),
              ])
            : h('div', { class: 'feed-placeholder' }, [
                h('strong', { text: empty[0] }), empty[1],
              ]))
      return
    }
    paintMore()
  }

  /* Fetch the picked playlist under the CURRENT range and sort — re-issuing the
   * query the suggestion came from, so the row is inside the same hits. */
  async function resolvePick() {
    const mine = ++pickSeq
    if (!picked) { pickedItem = null; pickLoading = false; await refetchUnfiltered(); return }
    pickLoading = true
    pickedItem = null
    rebuild()
    try {
      const { records } = await getPlaylistPage({
        follows,
        q: picked.query, sort: sortKey, range: rangeKey, lang: langKey, limit: 5, offset: 0,
      })
      if (mine !== pickSeq) return
      const hit = records.find((r) => r.guid === picked.key)
      pickedItem = hit ? toCard(hit) : null
      if (pickedItem) { pickedItem._rank = pickedItem.rank; if (pickedItem.tied) pickedItem._tied = true }
    } catch (e) {
      if (mine !== pickSeq) return
      console.warn('[playlists] search pick failed', e)
      showToast('Couldn’t open that search result — please try again.', true)
    } finally {
      if (mine === pickSeq) { pickLoading = false; rebuild() }
    }
  }

  async function refetchUnfiltered() {
    if (rows.length) { rebuild(); return }
    try {
      const page = await loadPlaylistPage({ follows, sort: sortKey, range: rangeKey, lang: langKey, q: query || null, offset: 0 })
      rows = page.items
      nextOffset = page.nextOffset
      pending = page.pending
    } catch (e) {
      console.warn('[playlists] reload failed', e)
      showToast(copy.rangeFail[0], true)
    }
    rebuild()
  }

  /* A range or sort change is a new QUERY. Not guarded by `loading`; the
   * sequence guard makes the last press win — see the note in shows-feed.js. */
  async function requery() {
    const mine = ++seq
    loading = true
    try {
      const page = await loadPlaylistPage({ follows, sort: sortKey, range: rangeKey, lang: langKey, q: query || null, offset: 0 })
      if (mine !== seq) return
      rows = page.items
      nextOffset = page.nextOffset
      pending = page.pending
      rebuild()
      if (picked) resolvePick()
    } catch (e) {
      if (mine !== seq) return
      console.error('[playlists] requery failed', e)
      showToast(copy.rangeFail[0], true)
    } finally {
      if (mine === seq) loading = false
    }
  }

  // No adoption path: this feed is never server-rendered, so the first page
  // always fetches and is the one that can render a placeholder.
  let first
  try {
    first = await loadPlaylistPage({ follows, sort: sortKey, range: rangeKey, lang: langKey, offset: 0 })
  } catch (e) {
    console.error('[playlists] index fetch failed', e)
    renderPlaceholder(list, ...copy.loadFail)
    return
  }
  rows = first.items
  nextOffset = first.nextOffset
  pending = first.pending

  list.className = ''
  list.replaceChildren(cards, moreWrap)

  /* The note under the controls, recomposed from the live view — sort,
   * range, scope — on every change; see viewNote in feed-note.js. The chart
   * sort carries the ⓘ link to /about#charts. */
  function paintNote() {
    mountFeedNote(panel,
      langNote(viewNote({ sort: sortKey, days: rangeDays(rangeKey), follows, noun: copy.noun }),
        langKey, langLabel, copy.noun),
      sortKey === 'chart' ? { info: CHART_INFO } : undefined)
  }
  paintNote()

  function applyRange(key) {
    if (key === rangeKey) return
    rangeKey = key
    reportView()
    paintNote()
    requery()
  }
  function applySort(key) {
    if (key === sortKey) return
    sortKey = key
    reportView()
    paintNote()
    requery()
  }
  let controls = null
  function mountViewControls() {
    controls = mountFeedControls(feedKey, [
      rangeControl(rangeKey, applyRange, {
        label: copy.rangeLabel, titleFor: (key) => copy.rangeTitle(rangeDays(key)),
      }),
      sortControl(SORT_OPTIONS, sortKey, applySort, { title: copy.sortTitle }),
    ])
    mountLangControl()
  }
  mountViewControls()

  function applyLang(key, label) {
    if (key === langKey) return
    langKey = key
    langLabel = label || langLabelFor(key)
    // The note names the language filter, so it repaints with it.
    paintNote()
    document.dispatchEvent(new CustomEvent('lb:feed-lang', {
      detail: { feed: feedKey, lang: langKey === LANG_ALL ? '' : langKey },
    }))
    requery()
  }

  function mountLangControl() {
    if (!langOptions || !controls) return
    const next = langControl(langOptions, langKey, applyLang)
    if (langCtl && langCtl.parentNode === controls) controls.replaceChild(next, langCtl)
    else controls.insertBefore(next, controls.lastElementChild)
    langCtl = next
  }

  LANG_APPLY.set(feedKey, (key) => {
    const want = (key && key !== LANG_ALL && langOptions
      && !langOptions.some((o) => o[0] === key)) ? LANG_ALL : (key || LANG_ALL)
    if (want === langKey) return
    applyLang(want, langLabelFor(want))
    mountLangControl()
  })

  VIEW_APPLY.set(feedKey, (detail) => {
    const wantRange = (detail.range && RANGE_OPTIONS.some((o) => o[0] === detail.range))
      ? detail.range : 'all'
    const wantSort = (detail.sort && SORT_OPTIONS.some((o) => o[0] === detail.sort))
      ? detail.sort : DEFAULT_SORT
    if (wantRange === rangeKey && wantSort === sortKey) return
    rangeKey = wantRange
    sortKey = wantSort
    mountViewControls()
    reportView()
    paintNote()
    requery()
  })

  langOptionsP.then((opts) => {
    if (!opts || !controls) return
    langOptions = opts
    if (langKey !== LANG_ALL && !opts.some((o) => o[0] === langKey)) {
      applyLang(LANG_ALL, 'All')
    }
    mountLangControl()
  })

  function noMatch() {
    return langKey !== LANG_ALL ? langNoMatchText(langKey, langLabel, copy.noun)
      : rangeKey === 'all' ? copy.searchNoneAll
      : copy.searchNoneRange
  }

rebuild()
}

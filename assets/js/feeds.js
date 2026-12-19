/* Feed hydration for the homepage's feeds.
 *
 * Which feed is on screen is picked by the sticky tabs and the scope menu on
 * the active panel's lid — Podcasts / Music / Members across the top, each with its
 * own sub-feeds, and Global / Follows on the second axis. Scoping: "Global" is
 * unscoped; "Follows" is the signed-in user's own kind-3 contact list,
 * resolved by follow-set.js. Every feed has both scopes since 2026-08-31.
 *
 * Every feed has a loader (see LOADERS at the bottom); each lazy-imports its
 * renderer on first view. All of them read D1 through /api/v1 —
 * boosts-feed.js renders the boost notes themselves, feeds-podcasts.js the
 * per-episode rollup, shows-feed.js the per-show one.
 *
 * Two renderers, five sub-feeds: Episodes and Songs are the same
 * episode-level rollup, Shows and Albums the same show-level one, split on
 * <podcast:medium>. A "music" feed's items are tracks on an album; everything
 * else is episodes of a show. That's the `medium` argument threaded through
 * hydrate() below; it becomes a medium=music / not_medium=music query
 * parameter on /api/v1/episodes and /api/v1/podcasts, so the server answers
 * already split. The Members feeds take no medium: a boost note is a boost
 * note, so they stay the unsplit firehose.
 *
 * ⚠️ THE EVENTS PATH IS GONE (2026-08-23), and it was the last of LB's own
 * feeds in this file. `loadEvents`, the NIP-52 calendar machinery, the
 * supporter-set resolution and the streaming relay subscription were all
 * unreachable from the day the Events tab was dropped on fork — LOADERS never
 * mapped them — and two of the endpoints they read, `/api/community-events`
 * and `/api/meetups`, do not exist on this fork at all. That was ~970 lines of
 * this module, shipped to every visitor of the homepage, and the note here
 * used to call the cleanup fiddly because of a supposed circular import.
 * There was none: `calendar-events.js` had two importers, this file and
 * boosts-thread.js, which still renders a calendar event QUOTED inside a boost
 * message and is now its only consumer. `assets/js/supporter-set.js` went with
 * this, having had no other importer either. `git show 75f88ef` has all of it.
 *
 * Feeds load lazily: a feed's fetch only fires the first time it becomes
 * active (driven by the `lb:feed-activate` event dispatched from the inline
 * feed-bar controller in index.html, plus a load of whichever feed is active
 * when this module first runs).
 */
// Identity, for keeping the Follows feeds in sync with who's signed in.
import { getSessionPubkey, clearFollowCache } from '/assets/js/follow-set.js?v=ob-v482'
import { reportButton } from '/assets/js/bug-link.js?v=ob-v482'
import { initHashSpy } from '/assets/js/hash-spy.js?v=ob-v482'

// ── DOM state helpers ────────────────────────────────────────────────

function showSkeletons(list, n = 3) {
  list.className = 'feed-list'
  list.innerHTML = ''
  for (let i = 0; i < n; i++) {
    const s = document.createElement('div')
    s.className = 'feed-skeleton'
    list.appendChild(s)
  }
}

function renderPlaceholder(list, title, body) {
  list.className = ''
  list.innerHTML = ''
  const ph = document.createElement('div')
  ph.className = 'feed-placeholder'
  const strong = document.createElement('strong')
  strong.textContent = title
  ph.appendChild(strong)
  ph.appendChild(document.createTextNode(body))
  list.appendChild(ph)
  // A failure placeholder ("Couldn’t load …") offers the report link (bug-link.js, 2026-11-29); an empty one does not.
  const rb = /^Couldn[’']t load/.test(title) ? reportButton(`${title}.${body || ''}`, 'Feeds') : null
  if (rb) list.querySelector('.feed-placeholder')?.append(' ', rb)
}


// ── Feed loaders ─────────────────────────────────────────────────────
// Every renderer reads the collector's published feed through ob-data.js
// (Follows also through ob-live.js). Lazy-imported on first view so a visitor
// who only opens one feed doesn't pay for the others' modules.
async function hydrate(panelId, mod, scope, medium, view) {
  const panel = document.getElementById(panelId)
  if (!panel) return
  const list = panel.querySelector('[data-feed-list]')
  if (!list) return
  /* ⚠️ NO SKELETONS OVER A SERVER-RENDERED FEED, and this guard is load-bearing.
   * showSkeletons() clears the list, and the panel the front door opens on
   * arrives from functions/index.js with a full page of finished cards in it —
   * wiping them would destroy the page the reader is already looking at and
   * force the renderer to fetch and repaint exactly what was thrown away, which
   * is the whole cost the server render exists to remove. That panel was
   * Episodes · Global from ob-v61 and is Shows from Phase D; this guard did not
   * have to change, because it asks whether a panel was server-rendered rather
   * than which panel it is.
   *
   * The state element is the marker because it is the same one the renderer
   * adopts through, so the two cannot disagree about whether a panel was
   * server-rendered. Every other feed still gets its skeletons. */
  if (!list.querySelector('[data-feed-state]')) showSkeletons(list)
  try {
    const m = await import(mod)
    const fn = m[RENDERERS[mod]]
    if (typeof fn !== 'function') throw new Error(`no renderer export for ${mod}`)
    // Every renderer takes the panel: it carries the feed key their range/sort
    // controls are tagged with in the feed bar. `medium` is undefined for
    // the Boosts feeds, which don't split, and so is `view` — their hash
    // carries no parameters, and the inline controller strips any it is handed.
    await fn({ panel, list, scope, medium, lang: view?.lang, range: view?.range, sort: view?.sort })
  } catch (e) {
    console.error('[feeds] load failed', mod, scope, medium, e)
    renderPlaceholder(list, 'Couldn\u2019t load this feed', 'Something went wrong reaching the boosts data \u2014 please try again later.')
  }
}

// ── Lazy per-feed dispatch ───────────────────────────────────────────
const BOOSTS = '/assets/js/boosts-feed.js?v=ob-v482'
const PODCASTS = '/assets/js/feeds-podcasts.js?v=ob-v482'
const SHOWS = '/assets/js/shows-feed.js?v=ob-v482'
const ARTISTS = '/assets/js/artists-feed.js?v=ob-v482'
const PLAYLISTS = '/assets/js/playlists-feed.js?v=ob-v482'
// Each module's entry point, by module. Named rather than sniffed out of the
// path, so adding a feed is one line here instead of another branch.
const RENDERERS = {
  [BOOSTS]: 'renderBoosts',
  [PODCASTS]: 'renderPodcasts',
  [SHOWS]: 'renderShows',
  [ARTISTS]: 'renderArtists',
  [PLAYLISTS]: 'renderPlaylists',
}
// `view` is the feed's OPENING state — {lang, range, sort}, off the hash
// (`#shows?lang=de&range=1m&sort=sats`) and carried in the lb:feed-activate
// detail. It has to reach the renderer's first query rather than being applied
// afterwards, or a shared link paints the default feed and then corrects
// itself. The Boosts loaders take none: their hash carries no parameters.
const LOADERS = {
  'members-global':   () => hydrate('panel-members-global', BOOSTS, 'global'),
  'members-follows':  () => hydrate('panel-members-follows', BOOSTS, 'follows'),
  'episodes-global':  (view) => hydrate('panel-episodes-global', PODCASTS, 'global', 'other', view),
  'episodes-follows': (view) => hydrate('panel-episodes-follows', PODCASTS, 'follows', 'other', view),
  'songs-global':     (view) => hydrate('panel-songs-global', PODCASTS, 'global', 'music', view),
  'songs-follows':    (view) => hydrate('panel-songs-follows', PODCASTS, 'follows', 'music', view),
  // Both scopes since 2026-08-31 — see the scope note at the top of
  // shows-feed.js for what retired the old Global-only constraint.
  'shows-global':     (view) => hydrate('panel-shows', SHOWS, 'global', 'other', view),
  'shows-follows':    (view) => hydrate('panel-shows-follows', SHOWS, 'follows', 'other', view),
  'albums-global':    (view) => hydrate('panel-albums', SHOWS, 'global', 'music', view),
  'albums-follows':   (view) => hydrate('panel-albums-follows', SHOWS, 'follows', 'music', view),
  /* The publisher tier above Albums — <podcast:publisher>, one card per
   * artist. No medium argument because there is no choice: the tier is
   * MUSIC-ONLY server-side since 2026-08-31 (see /api/v1/publishers). */
  'artists-global':   (view) => hydrate('panel-artists', ARTISTS, 'global', undefined, view),
  'artists-follows':  (view) => hydrate('panel-artists-follows', ARTISTS, 'follows', undefined, view),
  /* Playlists (2026-12-19): the music playlists, ranked like albums over the
   * boosts to their songs. Music-only by nature, so no medium argument. */
  'playlists-global':  (view) => hydrate('panel-playlists', PLAYLISTS, 'global', undefined, view),
  'playlists-follows': (view) => hydrate('panel-playlists-follows', PLAYLISTS, 'follows', undefined, view),
}
const loaded = new Set()

function loadFeed(feed, view) {
  const loader = LOADERS[feed]
  if (!loader || loaded.has(feed)) return
  loaded.add(feed)
  loader(view)
}

// The three body attributes the controller writes for exactly this reader —
// the cold load and the account-switch re-render, both of which run after the
// activate event has already fired.
function viewFromBody() {
  const ds = document.body.dataset
  return { lang: ds.feedLang || '', range: ds.feedRange || '', sort: ds.feedSort || '' }
}

/* ── The two pages with no feed ── (2026-10-21)
 * The Charts page (/charts, one page since 2026-11-22) is the four board
 * pairs, and the Members page (/members) is the wall and the
 * bots. Neither activates a feed, so they are painted off body[data-page]
 * and body[data-view] at boot rather than off lb:feed-activate. Each loader
 * is idempotent, never awaited and never allowed to throw: a board that
 * cannot load leaves its section saying so and costs the reader nothing
 * else, the discipline the podroll queries have on /show. */
let boardsWired = false
function loadMemberBoards() {
  if (boardsWired) return
  const root = document.querySelector('[data-hpw-boards]')
  if (!root) return
  boardsWired = true
  return import('/assets/js/members-board.js?v=ob-v482')
    .then((m) => m.renderMembersBoards(root))
    .catch((err) => {
      console.warn('[feeds] member boards failed to load', err)
      boardsWired = false
    })
}
let wallWired = false
function loadMembersWall() {
  if (wallWired) return
  if (!document.querySelector('[data-members-wall]')) return
  wallWired = true
  import('/assets/js/members-board.js?v=ob-v482')
    .then((m) => m.renderMembersWall())
    .catch((err) => {
      console.warn('[feeds] members wall failed to load', err)
      wallWired = false
    })
}

/* The chart blocks (charts-block.js): the week's Top 10 with Billboard's
 * columns, one per kind, every kind on the one Charts page. */
const CHART_KINDS = ['shows', 'songs', 'artists']
const chartsWired = new Set()
function loadChartsBlock(kind) {
  if (!kind || chartsWired.has(kind)) return
  const root = document.querySelector(`[data-charts-block="${kind}"]`)
  if (!root) return
  chartsWired.add(kind)
  return import('/assets/js/charts-block.js?v=ob-v482')
    .then((m) => m.renderChartsBlock(root, kind))
    .catch((err) => {
      console.warn('[feeds] chart block failed to load', err)
      chartsWired.delete(kind)
    })
}
function loadPageSections(page, view) {
  if (page === 'charts') {
    /* ⚠️ THE BOARDS FILL AFTER THE BROWSER HAS JUMPED TO THE #SECTION, and
     * every board above it grows the page under the reader, so the section
     * is scrolled back into view once they are all in, unless the reader has
     * moved the page themselves in the meantime. */
    let moved = false
    const mark = () => { moved = true }
    for (const ev of ['wheel', 'touchmove', 'keydown', 'mousedown']) addEventListener(ev, mark, { once: true, passive: true })
    Promise.allSettled([...CHART_KINDS.map(loadChartsBlock), loadMemberBoards()]).then(() => {
      const id = decodeURIComponent((location.hash || '').slice(1))
      const el = id && document.getElementById(id)
      requestAnimationFrame(() => {
        if (el && !moved) el.scrollIntoView()
        /* The address follows the reader from here on (Reed, 2026-12-05:
         * the #section in the URL should change as you scroll, as on the
         * detail pages). ⚠️ STARTED ONLY NOW, after the boards are in and
         * the scroll-back is done: while the boards are still growing the
         * page, a spy would rewrite the #section the reader arrived on, and
         * the scroll-back above reads that hash. */
        initHashSpy('.charts-page > section[id]')
      })
    })
  } else if (page === 'members') {
    loadMembersWall()
  }
}

document.addEventListener('lb:feed-activate', (e) => {
  const feed = e?.detail?.feed
  // Only read on the FIRST activation of a feed; afterwards the mounted
  // controls own the view and the controller talks to them through
  // lb:set-feed-lang and lb:set-feed-view.
  if (feed) loadFeed(feed, { lang: e?.detail?.lang, range: e?.detail?.range, sort: e?.detail?.sort })
})

// ── Session-driven refresh ───────────────────────────────────────────
// The two Follows feeds are scoped to the signed-in npub, so signing in,
// signing out, or switching accounts invalidates whatever they last
// rendered. `loaded` makes every feed load exactly once, which is right
// for the Global feeds and wrong for these: without this, signing in from
// the nav while looking at "Sign in to see this feed" leaves that
// placeholder on screen until a manual reload.
//
// Dropping them from `loaded` re-arms both — the visible one reloads now,
// the other on its next activation, so an account switch can't leave a
// stale list behind the tab you aren't looking at.
const FOLLOWS_FEEDS = ['members-follows', 'episodes-follows', 'songs-follows', 'shows-follows', 'albums-follows', 'artists-follows', 'playlists-follows']
let lastSessionPubkey = getSessionPubkey()

function onSessionChange() {
  const pubkey = getSessionPubkey()
  if (pubkey === lastSessionPubkey) return
  lastSessionPubkey = pubkey
  // On sign-out, drop the cached follow list outright. (An account switch
  // needs no clearing — the cache is keyed by pubkey and simply misses.)
  if (!pubkey) clearFollowCache()
  for (const feed of FOLLOWS_FEEDS) loaded.delete(feed)
  const active = document.body.dataset.activeFeed
  // The view comes off the same attributes for the same reason as the cold
  // load below: an account switch re-hydrates the feed from scratch, and it must
  // come back showing the view the reader left it on.
  if (FOLLOWS_FEEDS.includes(active)) loadFeed(active, viewFromBody())
}

// Same-tab: the login widget announces every identity change (index.jsx).
window.addEventListener('lb:session-change', onSessionChange)
// Other tabs: `storage` only fires on *other* documents, so this is purely
// the "signed in on another tab" case. A null key means the whole store was
// cleared, which counts.
window.addEventListener('storage', (e) => {
  if (!e || e.key === null || e.key === 'lb_nostr_session') onSessionChange()
})

/* Load whichever feed is active when this module first runs (the inline
 * feed-bar controller has already set body[data-active-feed] and may have
 * dispatched its activation event before this listener attached).
 *
 * ⚠️ READ THE VIEW FROM THE ATTRIBUTES, NOT FROM THE EVENT. This is the cold
 * load, which is the path every shared `#shows?lang=de&range=1m` link takes,
 * and the lb:feed-activate that carried the view fired before this module
 * existed. Taking only the feed here is what made a shared link paint the
 * unfiltered feed while the URL claimed otherwise. */
const bootFeed = document.body.dataset.activeFeed || ''
if (bootFeed) loadFeed(bootFeed, viewFromBody())
/* ⚠️ AND THE PAGES WITH NO FEED, ON THIS PATH. The Charts and Members pages
 * set body[data-page] and no data-active-feed (the controller removes it),
 * so there is no activation to hook; their sections are painted here, off
 * the page and view the controller wrote during parse. A missing
 * data-active-feed means a page with no feed, never "episodes by default":
 * that fallback hydrated the Episodes panel under the Members page. */
loadPageSections(document.body.dataset.page, document.body.dataset.view)

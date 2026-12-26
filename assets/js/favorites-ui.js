/**
 * favorites-ui.js — the Favorite hearts on every page: reveal, paint, toggle.
 *
 * Loaded on EVERY page by nav.js (a dynamic import at the end of its IIFE),
 * lazily: a page with no hearts costs the module and no relay read. One
 * controller per page:
 *
 *   1. Reads the signed-in member's list ONCE (favorites-sync.js#fetchFavorites)
 *      and paints every `[data-fav]` button on the page from it: revealed,
 *      and filled where the list holds that show, episode or artist. A
 *      MutationObserver paints buttons that arrive later (a feed re-sort, a
 *      drawer opening), so no renderer has to call anything.
 *   2. Handles the click by delegation: one publish cycle through
 *      favorites-sync.js#syncFavorites, with the busy state on the button,
 *      the Public/Private question the first time, and a toast for every
 *      outcome that is not a quiet success.
 *   3. Re-reads on `lb:session-change`, so a login paints hearts and a logout
 *      hides them.
 *   4. Exposes `window.OBFavorites` — `getMode()`, `setMode(mode)`, `reload()`
 *      — for the account menu's Favorites row in the widget, which is a
 *      React component in the bundle and cannot import a site module. A mode
 *      change from the menu is a whole-list move and runs the same publish
 *      cycle as a heart, with `userChose` set, because the spec lets only a
 *      choice flip a list's half.
 *
 * ⚠️ SIGNED OUT GETS NOTHING (Reed, 2026-09-06). The buttons ship `hidden` and
 * are revealed only when a session pubkey exists. That pubkey is read the way
 * follow-set.js reads it — off localStorage, or off the widget if it happens
 * to be loaded — so painting hearts on a cold page costs no widget load. The
 * widget is loaded on the FIRST CLICK, through the nav's own loader, because
 * signing needs it; the read of the public half does not.
 *
 * THE MIGRATION GATE IS LIFTED (2026-10-03). `ITEMS_ALLOWED` kept the episode
 * hearts hidden until both shipped apps read the three-element item; both
 * have since 2026-09-08, so the three kinds are revealed alike now. See
 * docs/favorites.md.
 *
 * ⚠️ THE PRIVATE HALF IS PAINTED ONLY ONCE THE WIDGET IS LOADED, because
 * opening it needs the signer. A member with a private list sees empty hearts
 * until their first click (or a login on this page) brings the widget in,
 * after which the list is re-read with NIP-44 and the hearts fill. That is a
 * known cost of not loading 1MB to draw an outline.
 */
import { fetchFavorites, syncFavorites, widgetDeps, saveMode, loadMode, saveCopy, loadCopy, backupFile, restoreFavorites, putBackPlan, compareLists } from '/assets/js/favorites-sync.js?v=ob-v524'
import { statedVisibility, feedGuidOf } from '/assets/js/favorites-merge.js?v=ob-v524'
import { setFavoriteState, changeFor, changesFor, keyFor, keysFor, isFollow, WORD_BUSY, WORD_WAIT } from '/assets/js/favorite-button.js?v=ob-v524'
import { getSessionPubkey } from '/assets/js/follow-set.js?v=ob-v524'
import { buildOpml, opmlFilename } from '/assets/js/opml.js?v=ob-v524'
import { showToast } from '/assets/js/copy-npub.js?v=ob-v524'
import { coverChain, withThumb, wireCoverFallback } from '/assets/js/cover-art.js?v=ob-v524'
import { initAccountSettings, noteSettingsChange } from '/assets/js/account-settings.js?v=ob-v524'

const WIDGET_SRC = '/assets/widgets/login-widget.js?v=ob-v524'

const state = {
  pubkey: null,
  keys: new Set(),     // what the member's list holds, as favorites-merge keys
  feeds: [],           // the feed guids on it (feeds, and the feeds of item entries), for Latest and the seeds' count
  seeds: [],           // what /api/v1/recommend takes as favorites: feeds favorited whole, then songs as {feed, item}
  trusted: false,
  privateOpened: false,
  privateUnread: false, // the list has an encrypted half this read could not open
  loading: null,
  everRead: false,     // the lazy read: a page with no hearts never reads
  local: false,        // signed out, with a list imported from OPML in this browser (see below)
}

/* ------------------------------------------------------------------------ */
/* The local list: an OPML import with no account                            */

/* ⚠️ A VISITOR WITH NO NOSTR ACCOUNT CAN IMPORT THEIR OPML (Reed's ask,
 * 2026-11-07: the recommendations are the carrot, and a subscription list is
 * enough to seed them). The list lives in THIS BROWSER ONLY, under
 * LOCAL_KEY, as rows { guid, title, medium, image, feed }: it is what the
 * resolve endpoint answered, nothing the person typed. It is durable across
 * sessions (Reed: fine, it is not sensitive), it is the feeds `OBFavorites`
 * reports while signed out, and it is offered for saving to the Nostr list
 * on the first trusted read after a login (`offerLocalMerge`), then cleared.
 * Hearts stay hidden signed out as before; the panel is where the list is
 * managed (Forget, remove one, Export). */
const LOCAL_KEY = 'ob_local_follows'
function loadLocal() {
  try {
    const raw = localStorage.getItem(LOCAL_KEY)
    const rows = raw ? JSON.parse(raw)?.rows : null
    return Array.isArray(rows) ? rows.filter((r) => r && typeof r.guid === 'string' && r.guid) : []
  } catch { return [] }
}
function saveLocal(rows) {
  try {
    if (!rows.length) localStorage.removeItem(LOCAL_KEY)
    else localStorage.setItem(LOCAL_KEY, JSON.stringify({ v: 1, at: Date.now(), rows }))
  } catch {}
}
function addLocal(rows) {
  const have = loadLocal()
  const seen = new Set(have.map((r) => r.guid))
  let added = 0
  for (const r of rows) {
    if (!r?.guid || seen.has(r.guid)) continue
    seen.add(r.guid)
    have.push({ guid: r.guid, title: r.title ?? null, medium: r.medium ?? null, image: r.image ?? null, feed: r.feed ?? null })
    added++
  }
  saveLocal(have)
  return added
}

/* ------------------------------------------------------------------------ */
/* Painting                                                                  */

function buttons(root = document) {
  return root.querySelectorAll ? root.querySelectorAll('[data-fav]') : []
}

function allowed(btn) {
  const k = btn.dataset.fav
  return k === 'show' || k === 'episode' || k === 'artist'
}

function paint(btn) {
  if (!allowed(btn)) { btn.hidden = true; return }
  /* ⚠️ THE FIRST BUTTON ON A PAGE STARTS THE READ, BEFORE THE SIGNED-IN
   * GATE. The read is what learns the session (`state.pubkey`), so with the
   * gate first a button that arrived before any read was hidden and the read
   * never asked for: /booster's rows are made after the list is read, the
   * page has no other heart, and the owner's Follow buttons stayed hidden
   * (Reed's phone, 2026-11-08; a desktop passed on timing alone). reload()
   * sets the pubkey and paints every button synchronously before its first
   * await, so the fall-through below sees the fresh state. */
  if (!state.everRead && !state.loading) reload()
  if (!state.pubkey) { btn.hidden = true; return }
  btn.hidden = false
  /* ⚠️ A BUTTON IN FLIGHT KEEPS ITS WORD. A click re-reads the list before
   * deciding (below), and that read's first paintAll wrote "Follow" over
   * "Saving…" for the whole wait, so the press looked ignored for twenty
   * seconds (Reed, 2026-11-08). setBusy(btn, false) repaints it at the end. */
  if (btn.classList.contains('is-busy')) return
  setFavoriteState(btn, knownStateOf(btn))
}

/* What the list says about one key: true, false, or null for "cannot say".
 * ⚠️ A KEY ABSENT FROM THE PUBLIC HALF IS NOT "OFF" WHILE A PRIVATE HALF
 * SITS UNOPENED: the page reads without the signer (no prompt on page
 * load), so a private favorite is invisible until the first click opens the
 * half. Painting it off is what made a favorited show look unfavorited. */
/* One button's: any of its keys held (a single's song or its album,
 * favorite-button.js#keysFor) is on. */
function knownStateOf(btn) {
  const keys = keysFor(btn)
  if (!state.trusted) return null
  if (keys.some((k) => state.keys.has(k))) return true
  return state.privateUnread ? null : false
}

function paintAll(root = document) {
  for (const btn of buttons(root)) paint(btn)
}

/* ------------------------------------------------------------------------ */
/* Reading the list                                                          */

function keysOf(entries) {
  const keys = new Set()
  for (const e of entries ?? []) {
    if (e.kind === 'podcast:item:guid') {
      if (e.feed) keys.add(`${e.id} @ ${e.feed}`)
    } else keys.add(e.id)
  }
  return keys
}

/* The feed guids a list names: every feed entry, and the feed of every item
 * entry (a favorited episode is a signal about its show). Artists are not
 * feeds and are left out. What the recommendations take as seeds.
 *
 * ⚠️ BARE GUIDS, THE FORM D1 STORES. A feed entry's `id` is the whole
 * `podcast:guid:<guid>` identifier and an item entry's `feed` is already bare
 * (parse() strips it); the first paint of this sent the identifier, nothing
 * matched a seed, and every followed show stayed recommended (Reed's report,
 * 2026-11-07). */
export function feedGuidsOf(entries) {
  const out = new Set()
  for (const e of entries ?? []) {
    if (e.kind === 'podcast:guid') { const g = feedGuidOf(e.id); if (g) out.add(g) }
    else if (e.kind === 'podcast:item:guid' && e.feed) out.add(e.feed)
  }
  return [...out]
}

/* What POST /api/v1/recommend takes as `favorites` (2026-12-19, songs first
 * class): the feeds favorited whole as bare guids, then every item entry as
 * `{feed, item}`, both bare. The endpoint seeds its album side with both
 * kinds' feeds, exactly what feedGuidsOf sent before, and its songs with the
 * items; a feed favorited whole takes that album's songs out of the songs
 * rail, a favorited song only itself. */
const ITEM_PREFIX = 'podcast:item:guid:'
export function recommendSeedsOf(entries) {
  const out = []
  const seen = new Set()
  for (const e of entries ?? []) {
    if (e.kind !== 'podcast:guid') continue
    const g = feedGuidOf(e.id)
    if (g && !seen.has(g)) { seen.add(g); out.push(g) }
  }
  for (const e of entries ?? []) {
    if (e.kind !== 'podcast:item:guid' || !e.feed || typeof e.id !== 'string' || !e.id.startsWith(ITEM_PREFIX)) continue
    const item = e.id.slice(ITEM_PREFIX.length)
    const k = e.feed + '\n' + item
    if (item && !seen.has(k)) { seen.add(k); out.push({ feed: e.feed, item }) }
  }
  return out
}

/* ⚠️ THE LIST REACHES THE RECOMMENDATIONS THROUGH THIS EVENT (2026-11-07).
 * discover.js listens on window and asks /api/v1/recommend again with the
 * feeds, so a followed show leaves the rails and starts seeding them (the
 * endpoint always took `favorites`; nothing sent them). Fired after every
 * read, trusted or not, so a listener can tell "no list" from "no read". */
function announce() {
  try {
    window.dispatchEvent(new CustomEvent('ob:favorites-read', {
      detail: {
        pubkey: state.pubkey, trusted: state.trusted, local: state.local, feeds: state.trusted || state.local ? state.feeds.slice() : [],
        seeds: state.trusted || state.local ? state.seeds.slice() : [],
      },
    }))
  } catch (err) { console.warn('[favorites] announce', err) }
}

async function load({ withWidget = false } = {}) {
  const pubkey = getSessionPubkey()
  state.pubkey = pubkey
  state.everRead = true
  if (!pubkey) {
    const local = loadLocal()
    state.keys = new Set(); state.trusted = false; state.privateOpened = false; state.privateUnread = false
    state.local = local.length > 0
    state.feeds = local.map((r) => r.guid)
    state.seeds = state.feeds.slice()
    paintAll()
    announce()
    return
  }
  state.local = false
  // Paint the outlines at once; the fill follows the read.
  paintAll()
  const deps = withWidget && window.LBLogin ? await widgetDeps(window.LBLogin) : { pubkey }
  if (deps.pubkey && deps.pubkey !== pubkey) return // the widget knows a different account; the session change will re-run
  try {
    const r = await fetchFavorites(pubkey, { ...deps, pubkey, store: window.localStorage, keep: keepsFor(pubkey) })
    if (state.pubkey !== pubkey) return
    state.trusted = r.trusted
    if (r.trusted && r.shrunk) offerCard(pubkey, 'shrunk', r.shrunk)
    if (r.trusted) {
      state.keys = keysOf(r.entries)
      state.feeds = feedGuidsOf(r.entries)
      state.seeds = recommendSeedsOf(r.entries)
      // No private content on the list, nothing to open: a click need not
      // read the list again (a new member's every press did, 2026-11-08).
      state.privateOpened = r.parsedPrivate !== null || !r.read?.content
      state.privateUnread = !!r.read?.content && r.parsedPrivate === null
    }
  } catch (err) {
    console.warn('[favorites] read failed', err)
    state.trusted = false
  }
  paintAll()
  announce()
  if (state.trusted && state.pubkey === pubkey && loadLocal().length) offerLocalMerge(pubkey)
}

function reload(opts) {
  lastReadOpts = opts
  state.loading = load(opts).finally(() => {
    state.loading = null
    settleRetry()
  })
  return state.loading
}

/* ------------------------------------------------------------------------ */
/* A degraded read retries itself                                            */

/**
 * The read's guard is right and stays: an untrusted read keeps what is on
 * the device and the hearts paint unknown. But it was the one reader on the
 * page with no way back. On a phone, every launch is a cold page load against
 * a radio that is not up yet, so the first read fails at t=0 and the member
 * saw unknown hearts for the life of the page, or until they pressed one.
 * BMB met the same fault from Android (its #430, 2026-09-23); this is its
 * ladder: three rungs at 2, 8 and 20 seconds, armed when a read ends
 * untrusted, and re-armed from the first rung when the page comes back —
 * `online`, `focus`, or the document turning visible.
 *
 * ⚠️ ONLY A TRUSTED READ RESETS THE BUDGET. A retry's own pass goes through
 * `loading` on its way back to untrusted; resetting on anything but success
 * is a retry storm (BMB measured two reads every four seconds for as long as
 * the page was open). A wake resets it too, deliberately: the fault it is
 * about is the one a wake ends. The retry repeats the read that failed, with
 * the same options, so a read that was going to open the private half still
 * does; a timer never loads the widget on its own.
 */
const READ_RETRY_GAPS_MS = [2_000, 8_000, 20_000]
let retryStep = 0
let retryTimer = null
let lastReadOpts

function readWorthRetrying() {
  return !!state.pubkey && state.everRead && !state.trusted && !state.loading
}

function cancelRetry() {
  clearTimeout(retryTimer)
  retryTimer = null
}

function armRetry() {
  if (retryTimer || retryStep >= READ_RETRY_GAPS_MS.length) return
  retryTimer = setTimeout(() => {
    retryTimer = null
    retryStep += 1
    if (readWorthRetrying()) reload(lastReadOpts)
  }, READ_RETRY_GAPS_MS[retryStep])
}

/** After every read: a trusted one clears the ladder, an untrusted one arms
 *  the next rung. Nothing here runs a read itself. */
function settleRetry() {
  if (state.trusted || !state.pubkey) { cancelRetry(); retryStep = 0; return }
  armRetry()
}

function onWake() {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
  retryStep = 0
  cancelRetry()
  if (readWorthRetrying()) reload(lastReadOpts)
}

/* ------------------------------------------------------------------------ */
/* The widget, on the first click                                            */

function ensureWidget() {
  if (window.LBLogin) return Promise.resolve()
  if (typeof window.__lbEnsureWidget === 'function') return window.__lbEnsureWidget()
  return new Promise((resolve, reject) => {
    if (!document.querySelector('script[src*="login-widget.js"]')) {
      const s = document.createElement('script')
      s.src = WIDGET_SRC
      s.async = true
      s.onerror = () => reject(new Error('Failed to load login widget'))
      document.head.appendChild(s)
    }
    const started = Date.now()
    const iv = setInterval(() => {
      if (window.LBLogin) { clearInterval(iv); resolve(); return }
      if (Date.now() - started > 15000) { clearInterval(iv); reject(new Error('login widget load timed out')) }
    }, 60)
  })
}

/* ------------------------------------------------------------------------ */
/* The Public / Private question                                             */

/**
 * A favorite on a list that holds entries and cannot say which half it lives
 * in (no visibility tag, entries in both halves, or a content this signer
 * cannot open). The spec says ask rather than guess there, and only there: an
 * empty list is public by rule and never reaches this dialog (2026-10-03,
 * Reed's call, following the spec's #47). Resolves to 'public' | 'private' |
 * null.
 */
function askMode() {
  return new Promise((resolve) => {
    const wrap = document.createElement('div')
    wrap.className = 'ob-fav-ask'
    wrap.setAttribute('role', 'dialog')
    wrap.setAttribute('aria-modal', 'true')
    wrap.setAttribute('aria-labelledby', 'ob-fav-ask-title')
    wrap.innerHTML =
      `<div class="ob-fav-ask-card">` +
        `<h2 id="ob-fav-ask-title">Who can see your follows and favorites?</h2>` +
        `<p>The podcasts you follow and the music you favorite are saved to your Nostr account as one list, so other podcast apps can show them too. Choose once; you can change it later in the account menu.</p>` +
        `<div class="ob-fav-ask-row">` +
          `<button type="button" class="ob-fav-ask-btn" data-mode="public"><strong>Public</strong><span>Anyone can see what you follow and favorite</span></button>` +
          `<button type="button" class="ob-fav-ask-btn" data-mode="private"><strong>Private</strong><span>Encrypted so only you can read the list</span></button>` +
        `</div>` +
        `<button type="button" class="ob-fav-ask-cancel" data-cancel>Not now</button>` +
      `</div>`
    const done = (v) => { wrap.remove(); document.removeEventListener('keydown', onKey); resolve(v) }
    const onKey = (e) => { if (e.key === 'Escape') done(null) }
    wrap.addEventListener('click', (e) => {
      const b = e.target.closest?.('[data-mode]')
      if (b) { done(b.dataset.mode); return }
      if (e.target.closest?.('[data-cancel]') || e.target === wrap) done(null)
    })
    document.addEventListener('keydown', onKey)
    document.body.appendChild(wrap)
    wrap.querySelector('[data-mode="public"]')?.focus()
  })
}

/* ------------------------------------------------------------------------ */
/* The click                                                                 */

const MESSAGES = {
  degraded: 'Couldn’t reach enough relays to read your favorites safely. Nothing was changed; try again in a moment.',
  'not-landed': 'No relay accepted the update. Nothing was changed; try again in a moment.',
  'no-nip44': 'Your signer can’t encrypt a private list, so this favorite wasn’t saved.',
  'sign-failed': 'Your signer didn’t sign the update, so nothing was changed.',
  'encrypt-failed': 'Your signer couldn’t encrypt the update, so nothing was changed. Try again.',
  'bad-change': 'This one can’t be favorited.',
  // Guard 3 in favorites-sync.js: the merge would have lost an entry the
  // member did not remove. Unexpected by definition, so it offers Report this.
  'would-drop': 'Something went wrong preparing this change, so nothing was saved and your list is as it was.',
  'future-list': 'Your list was last saved with a date in the future, by an app or device whose clock is ahead, so it can’t be updated safely yet.',
  'not-applied': 'Something went wrong preparing this change, so nothing was saved and your list is as it was.',
  uncheckable: 'Your list changed in another app, and its private part can’t be opened here to check it, so nothing was changed.',
  'would-disclose': 'Something went wrong preparing this change, so nothing was saved and your private favorites stay private.',
  'too-large': 'Your private list has reached the most a private list can hold, so this one wasn’t saved.',
  shrunk: 'Nothing was saved. Your list is much shorter than it was; choose what to do with it first.',
  'private-unread': 'Your private favorites can’t be opened here, so nothing was added. Removing one still works.',
  'signer-timeout': 'Your signer didn’t answer in time, so nothing was changed. Try again.',
  superseded: 'That took too long, so nothing was saved. Try again.',
  'list-changed': 'Your list changed while you were choosing, so nothing was saved. Try again.',
}

/* ⚠️ A CLICK CAN LAND BEFORE THE SIGNER IS BACK. The widget boots on a STUB
 * user built from the profile cache and restores the real signer behind it
 * (a NIP-46 reconnect takes seconds), and a stub cannot sign or decrypt: the
 * click used to proceed anyway, read without the private half and fail or
 * misreport. So the click waits for the real session, up to SIGNER_WAIT_MS.
 * `isSessionReady` is the widget's own answer. (The fallback that read the
 * NDK signer went with `getNDK`'s removal from the global, 2026-12-10; the
 * page and the widget are stamped together, so no older bundle meets it.) */
const SIGNER_WAIT_MS = 20_000
function sessionReady() {
  const w = window.LBLogin
  if (!w) return false
  return typeof w.isSessionReady === 'function' && w.isSessionReady() === true
}
async function waitForSession() {
  const started = Date.now()
  while (!sessionReady()) {
    if (Date.now() - started > SIGNER_WAIT_MS) return false
    await new Promise((r) => setTimeout(r, 150))
  }
  return true
}

function setBusy(btn, on) {
  btn.disabled = on
  btn.classList.toggle('is-busy', on)
  const word = btn.querySelector('.ob-fav-word')
  if (on && word) word.textContent = on === 'wait' ? WORD_WAIT : WORD_BUSY
  if (!on) paint(btn)
}

/* Every publish on this page runs one at a time: a heart, a press that
 * waited on the card, an import, the Public/Private switch. Two cycles reading the same
 * list and publishing over each other is how one of them is lost. */
let queue = Promise.resolve()
/* A cycle that never settles must not hold every later press: the signer's
 * own calls are bounded in favorites-sync.js, and the queue moves on after
 * this long regardless (the Coordinator's review, round 2). */
const QUEUE_CEILING_MS = 150_000
/* The ceiling runs from when a cycle STARTS, not from when it was queued,
 * and a cycle the queue stopped waiting on is told so: it checks `live`
 * just before signing and publishes nothing (`superseded`), so the next
 * cycle never races it (the review, round 3). */
function serial(fn) {
  let release
  const slot = new Promise((r) => { release = r })
  const start = queue
  queue = queue.then(() => slot)
  return start.then(async () => {
    // `committed`: the cycle has signed and is publishing; its own 8-second
    // publish bound finishes it, and the queue waits for that rather than
    // start the next cycle over a list still landing (the review, round 4).
    const token = { live: true, committed: false }
    const ceiling = setTimeout(() => { if (token.committed) return; token.live = false; release() }, QUEUE_CEILING_MS)
    try { return await fn(token) } finally { clearTimeout(ceiling); token.live = false; release() }
  })
}

/* The sync's deps as every caller here builds them: the signer's, the
 * browser's storage, and a "Keep" made on this page. */
function baseDeps(deps) {
  return { ...deps, store: window.localStorage, keep: keepsFor(deps.pubkey) }
}

/* One cycle, with the Public/Private question when the list cannot answer
 * it. Resolves to the sync's result, or null when the member closed the
 * question. */
async function syncWithMode(change, base) {
  const cycle = (extra = {}) => serial((t) => syncFavorites(change, { ...base, ...extra, isLive: () => t.live, onCommit: () => { t.committed = true } }))
  const r = await cycle()
  if (r.status === 'mixed-list') {
    // The list says public and holds private entries; the press is the
    // member's to settle, and the answer is their choice for the whole list,
    // for THAT list (`expectEvent`), stored and synced only once it has
    // landed (the review, round 5: stored first, a failed cycle left every
    // device set to private over a list still public).
    const mode = await askMixed(r.privateCount)
    if (!mode) return null
    const done = await cycle({ mode, userChose: true, expectEvent: r.eventId })
    if (done.status === 'published' || done.status === 'unchanged') {
      saveMode(window.localStorage, base.pubkey, mode)
      noteSettingsChange('favoritesMode')
    }
    return done
  }
  if (r.status !== 'needs-mode') return r
  // The same rule as the mixed question, and for the same reason: the
  // answer is for THAT list, and is stored only once it has landed (the
  // review, round 6, found main answering Public over a list another device
  // had made private meanwhile).
  const mode = await askMode()
  if (!mode) return null
  const done = await cycle({ mode, userChose: true, expectEvent: r.eventId })
  if (done.status === 'published' || done.status === 'unchanged') {
    saveMode(window.localStorage, base.pubkey, mode)
    noteSettingsChange('favoritesMode')
  }
  return done
}

/**
 * A list stated public that holds private entries (`mixed-list`): the site
 * itself leaves one behind when the list was made public from a signer that
 * could not open its private half. Nothing private is made public without
 * the member saying so here. Resolves to 'private' | 'public' | null.
 */
function askMixed(n) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div')
    wrap.className = 'ob-fav-ask'
    wrap.setAttribute('role', 'dialog')
    wrap.setAttribute('aria-modal', 'true')
    wrap.setAttribute('aria-labelledby', 'ob-fav-mixed-title')
    const them = n === 1 ? 'it' : 'them'
    wrap.innerHTML =
      `<div class="ob-fav-ask-card">` +
        `<h2 id="ob-fav-mixed-title">Private Favorites on a Public List</h2>` +
        `<p>Your follows and favorites are set to public, but ${n} of them ${n === 1 ? 'is' : 'are'} kept private. Saving this change means choosing for the whole list.</p>` +
        `<div class="ob-fav-ask-row">` +
          `<button type="button" class="ob-fav-ask-btn" data-mode="private"><strong>Make the whole list private</strong><span>Encrypted so only you can read it</span></button>` +
          `<button type="button" class="ob-fav-ask-btn" data-mode="public"><strong>Make ${them} public too</strong><span>Anyone can see every follow and favorite</span></button>` +
        `</div>` +
        `<button type="button" class="ob-fav-ask-cancel" data-cancel>Not now</button>` +
      `</div>`
    const done = (v) => { wrap.remove(); document.removeEventListener('keydown', onKey); resolve(v) }
    const onKey = (e) => { if (e.key === 'Escape') done(null) }
    wrap.addEventListener('click', (e) => {
      const b = e.target.closest?.('[data-mode]')
      if (b) { done(b.dataset.mode); return }
      if (e.target.closest?.('[data-cancel]') || e.target === wrap) done(null)
    })
    document.addEventListener('keydown', onKey)
    document.body.appendChild(wrap)
    wrap.querySelector('[data-mode="private"]')?.focus()
  })
}

async function onClick(btn) {
  if (btn.disabled) return
  /* "Connecting…" until the signer is here, "Saving…" only once a write
     can actually happen (the Coordinator's review, 2026-10-30). */
  setBusy(btn, 'wait')
  try {
    await ensureWidget()
    const user = window.LBLogin?.getUser?.()
    if (!user?.pubkey) { window.LBLogin?.requestLogin?.(); return }
    if (!await waitForSession()) {
      showToast('Your signer is still connecting. Try again in a moment.', true)
      return
    }
    setBusy(btn, true)

    // The signer is here now: if the private half was never opened, open it
    // before deciding anything, or an entry hidden in it reads as absent.
    if (!state.privateOpened || state.pubkey !== user.pubkey) await reload({ withWidget: true })

    /* ⚠️ ADD OR REMOVE IS DECIDED HERE, AFTER THE FULL READ, never off the
     * button as it was painted before the click. A favorite in the private
     * half painted as off, so the click asked to ADD what the list already
     * held, the sync answered `unchanged`, nothing was signed, and the page
     * said nothing at all (Reed, 2026-10-29). */
    const key = keyFor(btn)
    const keys = keysFor(btn)
    const known = knownStateOf(btn)
    if (known === null) {
      showToast(state.trusted && state.privateUnread
        ? 'Your signer couldn’t open your private favorites list, so nothing was changed.'
        : MESSAGES.degraded, true)
      return
    }
    const wasOn = known

    const deps = await widgetDeps(window.LBLogin)
    const base = baseDeps(deps)
    // One key, one change, exactly as before; a single's heart removes
    // whichever of its song and album the list holds (keysFor).
    const held = wasOn ? keys.filter((k) => state.keys.has(k)) : []
    const changes = keys.length > 1 ? changesFor(btn, held) : [changeFor(btn, wasOn)]
    const r = await syncWithMode(changes.length === 1 ? changes[0] : changes, base)
    if (!r) return

    // The list lost most of itself since this browser last saw it: the heart
    // waits on the member's answer, and rides along with it.
    if (offerFor(deps.pubkey, r, { pending: changes, force: true })) return

    if (r.status === 'published' || r.status === 'unchanged') {
      if (wasOn) for (const k of (held.length ? held : [key])) state.keys.delete(k)
      else state.keys.add(key)
      state.trusted = true
      for (const b of buttons()) if (keysFor(b).some((k) => keys.includes(k))) paint(b)
      // Every outcome says something: an `unchanged` answer is the list
      // already agreeing, which the reader is owed as much as a publish.
      // A podcast show is followed, everything else favorited (Reed, 2026-11-07).
      showToast(isFollow(btn)
        ? (r.status === 'published'
            ? (wasOn ? 'Unfollowed' : 'Following this podcast')
            : (wasOn ? 'You were not following it' : 'Already following'))
        : (r.status === 'published'
            ? (wasOn ? 'Removed from your favorites' : 'Added to your favorites')
            : (wasOn ? 'Not in your favorites' : 'Already in your favorites')))
      return
    }
    showToast(MESSAGES[r.status] || 'Couldn’t update your favorites.', true)
    console.warn('[favorites] sync', r)
  } catch (err) {
    console.warn('[favorites] click failed', err)
    showToast('Couldn’t update your favorites.', true)
  } finally {
    setBusy(btn, false)
  }
}

/* ------------------------------------------------------------------------ */
/* OPML: import, export, the local list                                      */

const FEED_PREFIX = 'podcast:guid:'
let mergeOffered = null

/**
 * Add a batch of feeds to the list, ONE publish (the OPML import's Add).
 * `rows` are the resolve endpoint's { guid, title, medium, … }. Signed out,
 * they go to the local list. Resolves to { status, added }: `status` is the
 * sync's, or 'local'. Rows already on the list are left as they are; an
 * import never removes (Reed's rule).
 */
async function importFeeds(rows) {
  const user = window.LBLogin?.getUser?.()
  if (!user?.pubkey && !getSessionPubkey()) {
    const added = addLocal(rows)
    await reload()
    return { status: 'local', added }
  }
  await ensureWidget()
  if (!window.LBLogin?.getUser?.()?.pubkey) { window.LBLogin?.requestLogin?.(); return { status: 'signed-out', added: 0 } }
  if (!await waitForSession()) return { status: 'signer-wait', added: 0 }
  const me = window.LBLogin.getUser().pubkey
  if (!state.privateOpened || state.pubkey !== me) await reload({ withWidget: true })
  if (!state.trusted) return { status: 'degraded', added: 0 }
  const changes = []
  for (const r of rows) {
    if (!r?.guid) continue
    const id = FEED_PREFIX + r.guid
    if (state.keys.has(id)) continue
    changes.push({ op: 'add', kind: 'feed', id, medium: r.medium === 'music' ? 'music' : (r.medium || null) })
  }
  if (!changes.length) return { status: 'unchanged', added: 0 }
  const deps = await widgetDeps(window.LBLogin)
  const r = await syncWithMode(changes, baseDeps(deps))
  if (!r) return { status: 'cancelled', added: 0 }
  if (offerFor(deps.pubkey, r, { pending: changes, force: true })) return { status: r.status, added: 0, message: MESSAGES[r.status] }
  if (r.status === 'published' || r.status === 'unchanged') {
    for (const c of changes) state.keys.add(c.id)
    await reload({ withWidget: true })
    return { status: r.status, added: changes.length }
  }
  console.warn('[favorites] import', r)
  return { status: r.status, added: 0, message: MESSAGES[r.status] }
}

/**
 * The list as an OPML file: every FEED entry (followed podcasts and
 * favorited albums; episodes and songs have no place in the format), named
 * and addressed through /api/v1/favorites/resolve, or the local list. A
 * download, built on the device; nothing is uploaded.
 */
async function exportOpml() {
  let shows = []
  let missing = 0
  try {
    const pubkey = getSessionPubkey()
    if (pubkey) {
      const deps = window.LBLogin ? await widgetDeps(window.LBLogin) : {}
      const r = await fetchFavorites(pubkey, { ...deps, pubkey, store: window.localStorage })
      if (!r.trusted) { showToast(MESSAGES.degraded, true); return { status: 'degraded' } }
      // A playlist is not a subscription: OPML is a podcast app's follow list,
      // so a favorited playlist (musicL, by the list's hint or the lookup's)
      // is never written into it.
      const guids = [...new Set(r.entries.filter((e) => e.kind === 'podcast:guid' && !isPlaylistMedium(e.medium)).map((e) => feedGuidOf(e.id)).filter(Boolean))]
      if (!guids.length) { showToast('Nothing to export yet: follow a podcast first.', true); return { status: 'empty' } }
      const resp = await fetch('/api/v1/favorites/resolve', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ feeds: guids }),
      })
      const named = resp.ok ? (await resp.json())?.feeds || {} : {}
      for (const g of guids) {
        const row = named[g]
        if (isPlaylistMedium(row?.medium)) continue
        if (row?.feed) shows.push({ url: row.feed, title: row.title || g })
        else missing++
      }
    } else {
      const local = loadLocal()
      if (!local.length) { showToast('Nothing to export yet: import an OPML file or log in.', true); return { status: 'empty' } }
      for (const r of local) { if (r.feed) shows.push({ url: r.feed, title: r.title || r.guid }); else missing++ }
    }
    const created = new Date()
    const { xml, written } = buildOpml(shows, { title: 'OnlyBoosts podcasts', created })
    if (!written) { showToast('None of these feeds has an address the index knows yet, so there is nothing to write.', true); return { status: 'empty' } }
    saveFile(opmlFilename(created), 'text/x-opml', xml)
    showToast(missing ? `Exported ${written} podcasts; ${missing} had no feed address yet and were left out.` : `Exported ${written} podcasts.`)
    return { status: 'ok', written, missing }
  } catch (err) {
    console.warn('[favorites] export', err)
    showToast('Couldn’t build the export.', true)
    return { status: 'error' }
  }
}

/* Whether signing goes through an app that may stop and ask: a browser
   extension or a signer app on the phone. A key made on OnlyBoosts
   ('local') or pasted in (kept in memory, so no stored session) signs
   without asking, and the import told such an account its signer would ask
   (Adam's test, 2026-12-09). */
function signerMayAsk() {
  try {
    const method = JSON.parse(window.localStorage.getItem('lb_nostr_session') || 'null')?.method
    return method === 'extension' || method === 'nip46'
  } catch { return false }
}

/** The import / manage panel, loaded on first use (opml-import.js). */
async function openOpml(view) {
  try {
    const { openOpmlPanel } = await import('/assets/js/opml-import.js?v=ob-v524')
    if (!state.everRead) await reload()
    const pubkey = getSessionPubkey()
    openOpmlPanel({
      view,
      signedIn: !!pubkey,
      signerMayAsk: signerMayAsk(),
      isFollowed: (guid) => state.feeds.includes(guid) || state.keys.has(FEED_PREFIX + guid),
      local: () => loadLocal(),
      addRows: importFeeds,
      removeLocal: (guid) => { saveLocal(loadLocal().filter((r) => r.guid !== guid)); return reload() },
      forgetLocal: () => { saveLocal([]); return reload() },
      exportOpml,
      requestLogin: async () => { await ensureWidget(); window.LBLogin?.requestLogin?.() },
    })
  } catch (err) {
    console.warn('[favorites] opml panel', err)
    showToast('Couldn’t open the import.', true)
  }
}

/**
 * Signed in with a list imported before logging in: offer it to the Nostr
 * list once per account per page, then clear it on a save or a forget.
 * "Later" leaves it, and asks again on the next page.
 */
function offerLocalMerge(pubkey) {
  if (mergeOffered === pubkey) return
  mergeOffered = pubkey
  const local = loadLocal()
  const n = local.length
  const wrap = document.createElement('div')
  wrap.className = 'ob-fav-ask'
  wrap.setAttribute('role', 'dialog')
  wrap.setAttribute('aria-modal', 'true')
  wrap.innerHTML =
    `<div class="ob-fav-ask-card">` +
      `<h2>Save your imported podcasts?</h2>` +
      `<p>You imported ${n} podcast${n === 1 ? '' : 's'} from an OPML file before logging in. Save them to your podcast follows and favorites on Nostr, so every Podcasting 2.0 app that reads your list sees them too? Nothing already on your list is removed.</p>` +
      `<div class="ob-fav-ask-row">` +
        `<button type="button" class="ob-fav-ask-btn" data-do="save"><strong>Save to my list</strong><span>One signed update, published to your relays</span></button>` +
        `<button type="button" class="ob-fav-ask-btn" data-do="forget"><strong>Forget them</strong><span>Clear the imported list from this browser</span></button>` +
      `</div>` +
      `<button type="button" class="ob-fav-ask-cancel" data-cancel>Later</button>` +
    `</div>`
  const done = () => { wrap.remove(); document.removeEventListener('keydown', onKey) }
  const onKey = (e) => { if (e.key === 'Escape') done() }
  wrap.addEventListener('click', async (e) => {
    const b = e.target.closest?.('[data-do]')
    if (b) {
      done()
      if (b.dataset.do === 'forget') { saveLocal([]); showToast('Imported list forgotten'); return }
      const r = await importFeeds(local)
      if (r.status === 'published' || r.status === 'unchanged') { saveLocal([]); showToast(r.added ? `Saved ${r.added} podcasts to your list` : 'Your list already had them all') }
      else showToast(MESSAGES[r.status] || 'Couldn’t save them; the imported list is still here.', true)
      return
    }
    if (e.target.closest?.('[data-cancel]') || e.target === wrap) done()
  })
  document.addEventListener('keydown', onKey)
  document.body.appendChild(wrap)
}

/* ------------------------------------------------------------------------ */
/* A list that lost most of itself, or changed beyond checking               */

/**
 * The card for favorites-sync.js's `shrunk` and `uncheckable`. On 2026-11-18
 * another app published 2 entries over Reed's 81; this is where a member
 * finds out, after Amethyst's "you changed your list in another app" and
 * Nostur's FollowingGuardian. Nothing is saved over the list until they
 * answer.
 *
 *   Put back  the fullest earlier version, republished as it was, plus the
 *             entries of the newer list the member leaves ticked
 *             (favorites-sync.js#restoreFavorites; Reed, 2026-12-10). Not
 *             offered over a newer list with a private part of its own, and
 *             no ticks beside an earlier private part (`putBackPlan`)
 *   Download  each earlier version that provably holds more than the list
 *             does now and that no other such version exceeds, each button
 *             with its own date and count, as the signed file BoostMeBitch's Restore
 *             From Backup reads (favorites-sync.js#backupFile). Publishes
 *             nothing. The card stays up.
 *   Keep      the member made the change: remembered as what it answered,
 *             the presses that waited go through on the list, and a shrink
 *             Keep makes it this browser's copy
 *   Not now   nothing; the card comes back on the next page or press
 *
 * Shown once per page for a given list from a page-load read; a press always
 * shows it, even after "Not now".
 */
const card = { el: null, mark: null, pubkey: null, pending: [], then: [], onKey: null }
/* "Keep", remembered per member: a list of `{ kind, id, from? }` (one per
 * finding answered, so a list both shrunk and uncheckable does not
 * alternate between the two cards; the review, round 5), kept in
 * localStorage so it holds across pages, and in memory where storage is
 * blocked. The newest four. */
const KEEP_PREFIX = 'ob-fav-keeps:'
const kept = new Map() // this page's own keeps, beside what storage holds
function keepsFor(pubkey) {
  if (!pubkey) return []
  // Read fresh every time, so another tab's Keep is seen (the review, round
  // 6), together with this page's own: storage that reads but refuses writes
  // (a full quota) must not lose a Keep and loop the card (round 7). Not
  // deduplicated: two keeps of one list with different drops both stand,
  // and the larger answers more (round 8: a stale smaller one hid a newer).
  let stored = []
  try {
    const v = JSON.parse(localStorage.getItem(KEEP_PREFIX + pubkey) || '[]')
    if (Array.isArray(v)) stored = v.filter((k) => k && typeof k === 'object' && typeof k.kind === 'string')
  } catch {}
  return [...stored, ...(kept.get(pubkey) ?? [])]
}
/* Merge a keep in: one entry per (kind, id), the larger `from` winning, the
 * newest six. */
function addKeep(pubkey, keep) {
  const merged = []
  for (const k of [keep, ...keepsFor(pubkey)]) {
    const same = merged.find((m) => m.kind === k.kind && m.id === k.id)
    if (!same) merged.push({ ...k })
    else if (Number.isFinite(k.from) && !(same.from >= k.from)) same.from = k.from
  }
  const list = merged.slice(0, 6)
  kept.set(pubkey, list)
  try { localStorage.setItem(KEEP_PREFIX + pubkey, JSON.stringify(list)) } catch {}
}

function fmtWhen(sec) {
  try {
    return new Date(sec * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  } catch { return 'earlier' }
}

/**
 * Show the card. `kind` is 'shrunk' or 'uncheckable'; `info` is the sync's
 * report of it ({ reference, current, from, to, fromAt, at }). `pending`
 * holds presses that wait on the answer; `then` runs after Keep (the
 * Public/Private switch).
 */
function offerCard(pubkey, kind, info, { pending = null, force = false, then = null } = {}) {
  if (!info?.current) return
  const more = Array.isArray(pending) ? pending : []
  // A card for another account is closed first: its presses are not this
  // member's to carry (the review, round 2).
  if (card.el && card.pubkey !== pubkey) closeCard(true)
  if (card.el) { card.pending.push(...more); if (then) card.then.push(then); return }
  const mark = pubkey + ':' + info.current.id
  if (!force && card.mark === mark) return
  card.mark = mark
  card.pubkey = pubkey
  card.pending = [...more]
  card.then = then ? [then] : []

  const shrunk = kind === 'shrunk'
  const offers = Array.isArray(info.downloads) ? info.downloads : []
  // PUT BACK: the fullest earlier version, on the shrink card only (an
  // uncheckable list could not be counted, so nothing says which is fuller).
  const back = shrunk && offers[0] ? offers[0] : null
  // Not on a list set to Private here when the earlier version holds public
  // entries: putting it back would make them public again
  // (favorites-sync.js, `restore-mode`).
  const modeBars = Boolean(back) && loadMode(window.localStorage, pubkey) === 'private' &&
    back.event.tags.some((t) => t[0] === 'i')
  const how = back && !modeBars ? putBackPlan(back.event, info.current) : null
  const why = !back || how ? null : modeBars ? 'mode' : 'newer-private'
  const built = how ? listCard(info, back, how, offers) : plainCard(kind, info, why, offers)
  const wrap = document.createElement('div')
  wrap.className = 'ob-fav-ask ob-fav-guard' // the hook class; the look is .ob-fav-ask's
  wrap.setAttribute('role', 'dialog')
  wrap.setAttribute('aria-modal', 'true')
  wrap.setAttribute('aria-labelledby', 'ob-fav-card-title')
  wrap.innerHTML = built.html
  card.el = wrap
  // A put back under way holds the card open: closing it would say "nothing
  // was changed" over a list that is being republished.
  card.onKey = (e) => { if (e.key === 'Escape' && !wrap.classList.contains('is-busy')) closeCard(true) }
  wrap.addEventListener('click', (e) => {
    if (wrap.classList.contains('is-busy')) return
    const b = e.target.closest?.('[data-do]')
    if (b?.dataset.do === 'putback' && built.rows) {
      const { adds, removes } = built.choice(wrap)
      runPutBack(pubkey, info, back, { adds, removes }, wrap)
      return
    }
    if (b?.dataset.do === 'download') { const d = offers[Number(b.dataset.i)]; if (d) downloadList(d.event); return }
    if (b?.dataset.do === 'keep') {
      const { pending: carried, then: thens } = closeCard(false)
      runKeep(pubkey, kind, info, carried, thens)
      return
    }
    if (e.target.closest?.('[data-cancel]') || e.target === wrap) closeCard(true)
  })
  if (built.rows) wrap.addEventListener('change', () => built.count(wrap))
  document.addEventListener('keydown', card.onKey)
  document.body.appendChild(wrap)
  // Focus starts on the heading, never on an answer: the card can come up on
  // its own at page load, and an Enter or a Space meant for the page must
  // not press Put back (the Coordinator's predeploy check, 2026-12-10).
  wrap.querySelector('#ob-fav-card-title')?.focus()
  if (built.rows) { built.count(wrap); nameRows(wrap, built.rows) }
}

/* The shrink card with Put back (Reed, 2026-12-10: "tell me about the ones
 * that are missing"): the earlier list and the list now, entry by entry and
 * by name, in three groups (Removed, New, Still on your list), one box each.
 * A ticked box is on the list Put back saves; a box that cannot change is
 * shown disabled, ticked or not as Put back will leave it. Boxes change only
 * on a wholly public earlier list (`putBackPlan`'s `extras`); otherwise the
 * earlier list goes back as it was and the card only shows what it holds. */
function listCard(info, back, how, offers) {
  const cmp = compareLists(back.event, info.current)
  const free = how.extras
  const rows = []
  const row = (entry, group, op) => {
    const i = rows.length
    const change = entry.kind === 'item'
      ? { op, kind: 'item', feedId: entry.feedId, itemId: entry.itemId, medium: entry.medium }
      : { op, kind: entry.kind, id: entry.id, medium: entry.medium }
    rows.push({ entry, group, change })
    // Removed and New may change on a wholly public list; Still on your list
    // never does; a New entry that cannot be carried is shown unticked.
    const box = group === 'kept' || !free
      ? `<input type="checkbox" disabled${group === 'added' ? '' : ' checked'}>`
      : `<input type="checkbox" checked data-r="${i}">`
    return `<li><label>${box}<span class="ob-fav-art" data-art="${i}" aria-hidden="true"></span>` +
      `<span class="ob-fav-txt"><span class="ob-fav-t" data-name="${i}">${placeholderName(entry)}</span>` +
      `<span class="ob-fav-m" data-sub="${i}">${kindWord(entry)}</span></span></label></li>`
  }
  const more = (n, word) => n ? `<li class="ob-fav-more">${n === 1 ? 'One more' : `${n} more`} this page can’t name; ${word}</li>` : ''
  // A private part the list now lacks goes back with the rest, unopened.
  const privateGone = Boolean(back.event.content) && !info.current.content
  const section = (title, n, items) => n
    ? `<section class="ob-fav-group"><h3>${title} <span>${n}</span></h3><ul>${items}</ul></section>`
    : ''
  const goneN = cmp.gone.length + cmp.goneFixed + (privateGone ? 1 : 0)
  const groups =
    section('Removed', goneN,
      cmp.gone.map((e) => row(e, 'gone', 'remove')).join('') +
      more(cmp.goneFixed, 'it comes back as it was.') +
      (privateGone ? '<li><label><input type="checkbox" disabled checked><span class="ob-fav-art" aria-hidden="true"></span><span class="ob-fav-txt"><span class="ob-fav-t">Your private follows and favorites</span><span class="ob-fav-m">Can’t be opened here; they come back as they were</span></span></label></li>' : '')) +
    section('New', cmp.added.length + cmp.addedFixed,
      cmp.added.map((e) => row(e, 'added', 'add')).join('') +
      more(cmp.addedFixed, 'favorite it again afterwards if you want it.') +
      (!free && cmp.added.length ? `<li class="ob-fav-more">These can’t be carried back with a list that has a private part; favorite them again afterwards if you want them.</li>` : '')) +
    section('Still on your list', cmp.kept.length + cmp.keptFixed,
      cmp.kept.map((e) => row(e, 'kept', 'add')).join('') + more(cmp.keptFixed, 'it stays.'))
  const keepWord = info.to === 0 ? 'Leave it empty' : `Leave it at ${info.to}`
  const download = offers.map((d, i) =>
    `<button type="button" class="ob-fav-link" data-do="download" data-i="${i}">Download the list from ${fmtWhen(d.event.created_at)}</button>`).join('')
  const html =
    `<div class="ob-fav-ask-card ob-fav-listcard">` +
      `<h2 id="ob-fav-card-title" tabindex="-1">Missing Follows and Favorites</h2>` +
      `<p>Your list went from ${info.from} to ${info.to} on ${fmtWhen(info.at)}, possibly in another app. ` +
        `${free ? 'Ticked entries will be on your list.' : 'Put back brings the earlier list back as it was.'}</p>` +
      `<div class="ob-fav-groups">${groups}</div>` +
      `<div class="ob-fav-ask-row">` +
        `<button type="button" class="ob-fav-ask-btn ob-fav-putback" data-do="putback"><strong></strong><span></span></button>` +
        `<button type="button" class="ob-fav-ask-btn" data-do="keep"><strong>${keepWord}</strong><span>I removed them on purpose</span></button>` +
      `</div>` +
      `<div class="ob-fav-links">${download}<button type="button" class="ob-fav-link" data-cancel>Not now</button></div>` +
    `</div>`
  const ticked = (wrap, group) => rows.filter((r, i) => r.group === group && (!free || wrap.querySelector(`input[data-r="${i}"]`)?.checked))
  return {
    html,
    rows,
    choice(wrap) {
      if (!free) return { adds: [], removes: [] }
      const on = new Set([...ticked(wrap, 'gone'), ...ticked(wrap, 'added')])
      return {
        adds: rows.filter((r) => r.group === 'added' && on.has(r)).map((r) => r.change),
        removes: rows.filter((r) => r.group === 'gone' && !on.has(r)).map((r) => r.change),
      }
    },
    // The button says what it will do, and is off when nothing would come back.
    count(wrap) {
      const btn = wrap.querySelector('[data-do="putback"]')
      if (!btn || wrap.classList.contains('is-busy')) return
      const label = btn.querySelector('strong')
      const sub = btn.querySelector('span')
      if (!free) {
        label.textContent = back.count != null ? `Put back your list of ${back.count}` : 'Put back your earlier list'
        sub.textContent = `From ${fmtWhen(back.event.created_at)}, as you saved it`
        return
      }
      const k = ticked(wrap, 'gone').length + cmp.goneFixed
      const total = cmp.kept.length + cmp.keptFixed + k + ticked(wrap, 'added').length
      btn.disabled = k === 0
      label.textContent = k === 0 ? 'Nothing ticked to put back' : `Put back ${k}`
      sub.textContent = k === 0 ? 'Tick what you want back' : `Your list will have ${total}`
    },
  }
}

/* The card without the entries: the uncheckable card, and a shrink this page
 * cannot put back (the list now has a private part of its own, the list is
 * set to Private and the earlier version is public, or no earlier version
 * here holds more). `why` says which of the first two. */
const PLAIN_WHY = {
  'newer-private': 'Your newer list has a private part this page can’t carry, so it can’t be put back from here.',
  mode: 'Your list is set to Private and the earlier version is public, so putting it back here would make those entries public again.',
}
function plainCard(kind, info, why, offers) {
  const shrunk = kind === 'shrunk'
  const title = shrunk ? 'Missing Follows and Favorites' : 'Follows and Favorites Changed Elsewhere'
  // A file is offered only when it provably holds more than the list does
  // now (favorites-sync.js#fuller); with none, the card says so.
  const restoreHow = offers.length
    ? `${why ? PLAIN_WHY[why] + ' ' : ''}To put a list back, download it and open the file with Restore From Backup on BoostMeBitch’s favorites page. Restoring replaces your list with the file, so anything favorited since that version was saved is not in it.`
    : 'No earlier version this page can see is known to hold more than the list does now, so there is nothing to download here.'
  const lead = shrunk
    ? `The list on your relays now holds ${info.to}, down from ${info.from}, saved ${fmtWhen(info.at)}, possibly by another app. Nothing is saved over it until you choose.`
    : `Your list was changed on ${fmtWhen(info.at)}, possibly by another app, and its private part can’t be opened here to check what changed. Nothing is saved over it until you choose.`
  // Each file is described by its own date and count, never by another
  // version's (the review, round 6).
  const download = offers.map((d, i) =>
    `<button type="button" class="ob-fav-ask-btn" data-do="download" data-i="${i}"><strong>Download your list from ${fmtWhen(d.event.created_at)}</strong>` +
    `<span>${d.count != null ? `${d.count} follows and favorites` : `${d.pub}, plus a private part this page can’t count`}${d.mine ? ', as this browser last saw it' : ''}; signed by you</span></button>`).join('')
  const keepWord = shrunk ? `Keep ${info.to}` : 'Keep this version'
  const keepWhy = shrunk ? 'I removed them on purpose' : 'I made this change'
  return {
    html:
      `<div class="ob-fav-ask-card">` +
        `<h2 id="ob-fav-card-title" tabindex="-1">${title}</h2>` +
        `<p>${lead} ${restoreHow}</p>` +
        `<div class="ob-fav-ask-row">` +
          download +
          `<button type="button" class="ob-fav-ask-btn" data-do="keep"><strong>${keepWord}</strong><span>${keepWhy}</span></button>` +
        `</div>` +
        `<button type="button" class="ob-fav-ask-cancel" data-cancel>Not now</button>` +
      `</div>`,
    rows: null,
  }
}

/* What a row is, in a word, and what it says until its name arrives. A
   playlist (a musicL feed, round three) is its own word; an album stays
   "music if either the lookup or the list says so", as it always read. */
const isPlaylistMedium = (m) => String(m || '').trim().toLowerCase() === 'musicl'
function kindWord(c, music = c.medium === 'music', playlist = isPlaylistMedium(c.medium)) {
  if (c.kind === 'item') return music || playlist ? 'Song' : 'Episode'
  if (c.kind === 'artist') return 'Artist'
  return playlist ? 'Playlist' : music ? 'Album' : 'Podcast'
}
function placeholderName(c) {
  const music = c.medium === 'music'
  if (c.kind === 'item') return music ? 'A song' : 'An episode'
  if (c.kind === 'artist') return 'An artist'
  return isPlaylistMedium(c.medium) ? 'A playlist' : music ? 'An album' : 'A podcast'
}

/* The rows' names and artwork, from the same resolver the /booster section
 * uses; an episode or song also asks for its show, for the show's name under
 * it and its artwork when it has none. A name nobody knows stays the
 * placeholder. Written as text, never markup. */
async function nameRows(wrap, rows) {
  const bare = (id, prefix) => (typeof id === 'string' && id.startsWith(prefix) ? id.slice(prefix.length) : '')
  const req = { feeds: [], items: [], publishers: [] }
  const plan = rows.map(({ entry: c }) => {
    if (c.kind === 'feed') { const g = feedGuidOf(c.id); if (g) req.feeds.push(g); return { g } }
    if (c.kind === 'artist') { const g = bare(c.id, 'podcast:publisher:guid:'); if (g) req.publishers.push(g); return { g } }
    const f = feedGuidOf(c.feedId); const i = bare(c.itemId, 'podcast:item:guid:')
    if (f) req.feeds.push(f)
    if (f && i) req.items.push([f, i])
    return { f, i }
  })
  let named = null
  try {
    const resp = await fetch('/api/v1/favorites/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(req) })
    if (resp.ok) named = await resp.json()
  } catch {}
  rows.forEach(({ entry: c }, n) => {
    const p = plan[n]
    let title = null
    let sub = kindWord(c)
    let chain = []
    if (c.kind === 'feed' && p.g) {
      const r = named?.feeds?.[p.g]
      title = r?.title
      if (r) sub = kindWord(c, r.medium === 'music' || c.medium === 'music', isPlaylistMedium(r.medium) || isPlaylistMedium(c.medium))
      chain = withThumb({ kind: 'podcast', id: p.g }, coverChain(r?.image, r?.artwork))
    } else if (c.kind === 'artist' && p.g) {
      const r = named?.publishers?.[p.g]
      title = r?.title
      chain = withThumb({ kind: 'artist', id: p.g }, coverChain(r?.image, r?.artwork))
    } else if (c.kind === 'item') {
      const r = p.f && p.i ? named?.items?.[p.f + '|' + p.i] : null
      const show = p.f ? named?.feeds?.[p.f] : null
      title = r?.title
      const word = kindWord(c, show?.medium === 'music' || c.medium === 'music')
      sub = typeof show?.title === 'string' && show.title.trim() ? `${word} · ${show.title.trim()}` : word
      chain = p.i ? withThumb({ kind: 'episode', id: p.i }, coverChain(r?.image, show?.image, show?.artwork)) : []
    }
    const nameEl = wrap.querySelector(`[data-name="${n}"]`)
    if (nameEl && typeof title === 'string' && title.trim()) nameEl.textContent = title.trim()
    const subEl = wrap.querySelector(`[data-sub="${n}"]`)
    if (subEl) subEl.textContent = sub
    const art = wrap.querySelector(`[data-art="${n}"]`)
    if (art && chain.length) {
      const img = document.createElement('img')
      img.alt = ''
      img.loading = 'lazy'
      img.decoding = 'async'
      wireCoverFallback(img, chain, () => img.remove())
      art.appendChild(img)
    }
  })
}

/* PUT BACK. The press waits on the page's publish queue like any other, says
 * that it is working, and says so differently once the signer is the hold-up.
 * Landed: the card closes, the presses that waited go through on the list
 * put back. The list moved on meanwhile: the card closes and the page reads
 * again, which raises a new card if one is due. */
const PUTBACK_MESSAGES = {
  'list-changed': 'Your list changed since this card opened, so nothing was put back. Have a look at it again.',
  'restore-private': 'Your newer list has a private part this page can’t carry, so it can’t be put back from here. Download the earlier list instead.',
  'restore-mode': 'Your list is set to Private, and putting the earlier version back would make its entries public. Download it instead.',
  'bad-restore': 'That earlier list can’t be put back from here. Download it instead.',
  'bad-change': 'Something went wrong preparing this change, so nothing was saved and your list is as it was.',
}
async function runPutBack(pubkey, info, back, { adds = [], removes = [] } = {}, wrap) {
  const btn = wrap.querySelector('[data-do="putback"]')
  const label = btn?.querySelector('strong')
  const sub = btn?.querySelector('span')
  const was = [label?.textContent, sub?.textContent]
  // The boxes that cannot change stay disabled when the rest come back.
  const controls = [...wrap.querySelectorAll('button, input')].filter((c) => !c.disabled)
  controls.forEach((c) => { c.disabled = true })
  wrap.classList.add('is-busy')
  if (label) label.textContent = 'Putting it back…'
  const slow = setTimeout(() => { if (sub) sub.textContent = 'Waiting on your signer; approve it there if it asks.' }, 5000)
  const undo = () => {
    clearTimeout(slow)
    controls.forEach((c) => { c.disabled = false })
    wrap.classList.remove('is-busy')
    if (label) label.textContent = was[0]
    if (sub) sub.textContent = was[1]
  }
  try {
    const base = await signerDeps()
    if (!base) { undo(); return }
    if (base.pubkey !== pubkey) { clearTimeout(slow); closeCard(true); showToast('You switched accounts, so nothing was changed.', true); return }
    const r = await serial((t) => restoreFavorites({ from: back.event, expect: info.current.id, adds, removes }, { ...base, isLive: () => t.live, onCommit: () => { t.committed = true } }))
    clearTimeout(slow)
    if (r.status === 'published') {
      const { pending, then: thens } = closeCard(false)
      showToast(r.total != null ? `Your list is back: ${r.total} follows and favorites` : 'Your earlier list is back')
      await reload({ withWidget: true })
      if (pending.length) await runPending(pubkey, pending)
      for (const fn of thens) { try { await fn() } catch (err) { console.warn('[favorites] after put back', err) } }
      return
    }
    if (r.status === 'list-changed') {
      closeCard(true)
      showToast(PUTBACK_MESSAGES['list-changed'])
      card.mark = null
      await reload({ withWidget: true })
      return
    }
    undo()
    showToast(PUTBACK_MESSAGES[r.status] || MESSAGES[r.status] || 'Couldn’t put the list back. Nothing was changed.', true)
  } catch (err) {
    console.warn('[favorites] put back failed', err)
    undo()
    showToast('Couldn’t put the list back. Nothing was changed.', true)
  }
}

/* A file the member downloads: a `data:` URL, because the CSP admits no
 * `blob:`. The OPML export and the card's earlier list both use it. */
function saveFile(name, mime, text) {
  const a = document.createElement('a')
  a.href = `data:${mime};charset=utf-8,` + encodeURIComponent(text)
  a.download = name
  document.body.appendChild(a); a.click(); a.remove()
}

/* The earlier list as a file. */
function downloadList(ev) {
  try {
    const { name, text } = backupFile(ev)
    saveFile(name, 'application/json', text)
    showToast('Saved the earlier list. Open it with Restore From Backup on BoostMeBitch’s favorites page.')
  } catch (err) {
    console.warn('[favorites] download', err)
    showToast('Couldn’t build the file.', true)
  }
}

/* Close the card. `dismissed`: nothing it carried happens, and a member who
 * had pressed something is told so. Resolves to what it carried. */
function closeCard(dismissed) {
  const wrap = card.el
  if (!wrap) return { pending: [], then: [] }
  wrap.remove()
  if (card.onKey) document.removeEventListener('keydown', card.onKey)
  card.el = null
  const carried = { pending: card.pending, then: card.then }
  card.pending = []
  card.then = []
  if (dismissed && (carried.pending.length || carried.then.length)) showToast('Nothing was changed.')
  return carried
}

/* The signer is needed for a press that waited; the same wait the heart's
 * click uses. Resolves to the sync's deps, or null with a toast. */
async function signerDeps() {
  await ensureWidget()
  if (!window.LBLogin?.getUser?.()?.pubkey) { window.LBLogin?.requestLogin?.(); return null }
  if (!await waitForSession()) { showToast('Your signer is still connecting. Try again in a moment.', true); return null }
  return baseDeps(await widgetDeps(window.LBLogin))
}

/* "Keep": the list becomes this browser's copy, remembered for the page, and
 * what waited goes through on it. */
async function runKeep(pubkey, kind, info, pending, thens = []) {
  // A shrink Keep carries the drop the member saw (`from`), so a larger drop
  // found on the same list later is asked about again (the review, round 6).
  addKeep(pubkey, kind === 'shrunk' ? { kind, id: info.current.id, from: info.from } : { kind, id: info.current.id })
  // A Keep answered on an out-of-date card never moves the copy back: if a
  // newer list has become the copy since the card went up (a restore landed
  // through BoostMeBitch), it stays (the review, round 4). A shrink Keep on a
  // list whose private half also changed unchecked saves nothing either
  // (round 5); the uncheckable card comes next.
  if (kind === 'shrunk' && !info.alsoUncheckable) {
    const have = loadCopy(window.localStorage, pubkey)
    if (!have || have.event.created_at <= info.current.created_at) {
      saveCopy(window.localStorage, pubkey, info.current, info.whole ? info.to : null)
    }
  }
  if (pending.length) await runPending(pubkey, pending)
  else if (!thens.length) showToast(kind === 'shrunk' ? `Kept the list of ${info.to}` : 'Kept this version of your list')
  for (const fn of thens) { try { await fn() } catch (err) { console.warn('[favorites] after keep', err) } }
}

/* Presses that waited on the card, for the account they were made under. */
async function runPending(pubkey, pending) {
  try {
    const base = await signerDeps()
    if (!base) return
    if (base.pubkey !== pubkey) { showToast('You switched accounts, so nothing was changed.', true); return }
    const r = await syncWithMode(pending, base)
    await reload({ withWidget: true })
    if (!r) return
    if (r.status === 'published' || r.status === 'unchanged') { showToast('Saved to your follows and favorites'); return }
    if (offerFor(base.pubkey, r, { pending, force: true })) return
    showToast(MESSAGES[r.status] || 'Couldn’t update your favorites.', true)
  } catch (err) {
    console.warn('[favorites] pending change failed', err)
    showToast('Couldn’t update your favorites.', true)
  }
}

/* The card for a sync result that needs one; true when it was shown. */
function offerFor(pubkey, r, opts) {
  if (r?.status === 'shrunk') { offerCard(pubkey, 'shrunk', r.shrunk, opts); return true }
  if (r?.status === 'uncheckable') { offerCard(pubkey, 'uncheckable', r.uncheckable, opts); return true }
  return false
}

/* ------------------------------------------------------------------------ */
/* The account menu's API                                                    */

/**
 * The list's mode as this member would see it in a setting: the choice
 * stored here, else what the list itself says (its visibility tag, or the
 * half that holds entries), else null. `source` says which answered.
 */
async function getMode() {
  const pubkey = getSessionPubkey()
  if (!pubkey) return { mode: null, source: 'signed-out' }
  const stored = loadMode(window.localStorage, pubkey)
  if (stored) return { mode: stored, source: 'setting' }
  try {
    const r = await fetchFavorites(pubkey, { pubkey, store: window.localStorage })
    if (!r.trusted) return { mode: null, source: 'unknown' }
    const stated = statedVisibility(r.read.tags)
    if (stated) return { mode: stated, source: 'list' }
    const hasPublic = r.read.tags.some((t) => t[0] === 'i')
    const hasContent = !!r.read.content
    if (hasPublic && !hasContent) return { mode: 'public', source: 'list' }
    if (hasContent && !hasPublic) return { mode: 'private', source: 'list' }
    return { mode: null, source: hasPublic || hasContent ? 'ambiguous' : 'empty' }
  } catch {
    return { mode: null, source: 'unknown' }
  }
}

/**
 * Change the list's mode: a whole-list move, published through the same
 * cycle as a heart with `userChose` set. Resolves to the sync result; on
 * anything but success the stored choice is put back so the menu does not
 * show a state the list does not have.
 */
async function setMode(mode) {
  if (mode !== 'public' && mode !== 'private') return { status: 'bad-change' }
  try {
    await ensureWidget()
    const user = window.LBLogin?.getUser?.()
    if (!user?.pubkey) { window.LBLogin?.requestLogin?.(); return { status: 'signed-out' } }
    const t0 = performance.now()
    const deps = await widgetDeps(window.LBLogin)
    const previous = loadMode(window.localStorage, deps.pubkey)
    saveMode(window.localStorage, deps.pubkey, mode)
    const t1 = performance.now()
    const r = await serial((t) => syncFavorites(null, { ...baseDeps(deps), mode, userChose: true, isLive: () => t.live, onCommit: () => { t.committed = true } }))
    const t2 = performance.now()
    // Where the switch's wait goes (Adam measured about ten seconds,
    // 2026-12-09): the signer, the read-check-publish cycle, and the read
    // after it. In the site log a bug report carries.
    const ms = (a, b) => Math.round(b - a)
    if (r.status === 'published' || r.status === 'unchanged') {
      noteSettingsChange('favoritesMode')
      await reload({ withWidget: true })
      console.info('[favorites] setMode timing', { mode, status: r.status, signerMs: ms(t0, t1), syncMs: ms(t1, t2), rereadMs: ms(t2, performance.now()) })
      showToast(mode === 'private' ? 'Your follows and favorites are private now' : 'Your follows and favorites are public now')
      return r
    }
    saveMode(window.localStorage, deps.pubkey, previous)
    // The switch waits on the card, for this account and no other (the
    // review, round 4: a switch of account in between must not make
    // someone else's list public).
    const who = deps.pubkey
    if (offerFor(who, r, { force: true, then: () => (getSessionPubkey() === who ? setMode(mode) : showToast('You switched accounts, so the setting was not changed.', true)) })) return r
    showToast(MESSAGES[r.status] || 'Couldn’t change that.', true)
    console.warn('[favorites] setMode', r)
    return r
  } catch (err) {
    console.warn('[favorites] setMode failed', err)
    showToast('Couldn’t change that.', true)
    return { status: 'error' }
  }
}

/* ------------------------------------------------------------------------ */
/* Boot                                                                      */

function boot() {
  window.OBFavorites = {
    getMode, setMode, reload: () => reload({ withWidget: true }),
    /* The current list's feed guids, and a read on demand: the homepage's
     * rails carry no hearts, so nothing else would trigger the lazy read
     * there. `ensureRead` resolves to the feeds once a read has happened. */
    feeds: () => (state.trusted || state.local ? state.feeds.slice() : []),
    ensureRead: async () => {
      if (!state.everRead && !state.loading) reload()
      if (state.loading) await state.loading.catch(() => {})
      return state.trusted || state.local ? state.feeds.slice() : []
    },
    /* The recommendations' seeds (recommendSeedsOf), as of the last read. */
    seeds: () => (state.trusted || state.local ? state.seeds.slice() : []),
    /* OPML (2026-11-07): the import panel, the export, and the local list a
     * signed-out visitor imported. The panel module loads on first use. */
    importOpml: () => openOpml('import'),
    manageOpml: () => openOpml(loadLocal().length ? 'manage' : 'import'),
    exportOpml,
    localFollows: () => loadLocal(),
  }
  // The account menu's settings follow the account (account-settings.js):
  // restored on login, pushed on change.
  initAccountSettings()

  document.addEventListener('click', (e) => {
    const btn = e.target.closest?.('[data-fav]')
    if (!btn) return
    // A card behind it may be a link; a favorite must never also navigate.
    e.preventDefault()
    e.stopPropagation()
    onClick(btn)
  }, true)

  const mo = new MutationObserver((records) => {
    for (const rec of records) {
      for (const node of rec.addedNodes) {
        if (node.nodeType !== 1) continue
        if (node.matches?.('[data-fav]')) paint(node)
        paintAll(node)
      }
    }
  })
  mo.observe(document.body, { childList: true, subtree: true })

  window.addEventListener('lb:session-change', () => { closeCard(true); reload({ withWidget: true }) })
  window.addEventListener('storage', (e) => { if (e.key === 'lb_nostr_session') reload() })
  // A degraded read retries itself, and the page coming back is the moment
  // to ask again (see the ladder above).
  document.addEventListener('visibilitychange', onWake)
  window.addEventListener('focus', onWake)
  window.addEventListener('online', onWake)

  // Lazy: read only when this page has a heart to paint. A page without one
  // (about, stats) loads the module for the menu's API and nothing more.
  if (buttons().length) reload()
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot)
  else boot()
}

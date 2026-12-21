/* dont-recommend.js — the member's Don't Recommend list, read and honoured.
 *
 * OnlyBoosts Radio (the Android app) writes it when the member presses Don't
 * Recommend on a song or an album; Reed, 2026-12-19: "when someone clicks
 * Don't Recommend, I want it to also carry through to the website." The
 * contract is the app's docs/dont-recommend.md, agreed with this site on
 * 2026-12-12; docs/dont-recommend.md here is the site's half.
 *
 * THE EVENT. Kind 30078, d `onlyboosts:dont-recommend`, signed by the member,
 * tags `d` and `alt` only. Every entry is in `content`, NIP-44 to the member's
 * own key, as the private half of a PC 2.0 Favorites list: a JSON array of
 * `i` tags, `[i, podcast:guid:F, podcast:item:guid:I]` a song,
 * `[i, podcast:guid:F]` an album or show, `[i, podcast:publisher:guid:P]` an
 * artist. The entry keys are the favorites merge's (favorites-merge.js#keyOf),
 * so a key here is the key the app compares.
 *
 * WHAT IT REMOVES. Only what OnlyBoosts recommends: the homepage's Podcasts
 * and Songs Recommended For You and the Because rails, and the owner's
 * /booster#recommended. Never favorites, follows rails, charts, search or a
 * detail page: nothing the member chose and nothing that is a fact. Since the
 * music rail became songs (2026-12-19) every kind of entry counts there: a
 * song entry removes that song, an album entry its songs, an artist entry
 * theirs (`excludesSong`, the app's match). A disliked song still never takes
 * its album with it (the app's rule), so the album and Because rails lose
 * only albums and shows named whole.
 *
 * ⚠️ ONE SIGNER REQUEST PER CHANGE, NONE PER PAGE LOAD. The parsed keys are
 * kept in this browser with the id of the event they came from. A page load
 * reads the relays (no signer), and only an event with a different id is
 * decrypted. An unchanged list costs nothing; a changed one costs one
 * decrypt, and a decrypt the signer declines is not asked again for that
 * event in this tab session. Signed out, nothing is read.
 *
 * ⚠️ A READ THAT CANNOT SAY NEVER EMPTIES THE LIST. An untrusted read, no
 * event at all, an older event than the one kept, or a content this signer
 * cannot open all keep the copy in hand. The app never deletes the event (an
 * undo writes it again, shorter), so "no event" over a kept copy is a relay
 * that lost it, not a member who cleared it.
 *
 * The decrypt is the widget's `decryptOwnList`, the favorites list's own
 * gate: it opens only a plaintext that is an array of string arrays, which
 * this list is, and never the wallet backup. No new method on
 * `window.LBLogin`. The event itself is checked here first (this member's,
 * this kind, this `d`) so nothing else is ever handed to it.
 */
import { readNewestEvent } from '/assets/js/favorites-read.js?v=ob-v504'
import { decodePlaintext, parseTags, keyOf, itemClaim, feedIdOf } from '/assets/js/favorites-merge.js?v=ob-v504'

export const DONT_RECOMMEND_KIND = 30078
export const DONT_RECOMMEND_D = 'onlyboosts:dont-recommend'
/** The most of each kind the endpoint takes (`/api/v1/recommend`'s `exclude`). */
export const EXCLUDE_MAX = 500
export const CACHE_KEY = 'onlyboosts:dont-recommend'
/** sessionStorage: the one event this tab session could not open. */
export const REFUSED_KEY = 'onlyboosts:dont-recommend:declined'
/** Fired on window when a changed list has been opened: `{ pubkey, list }`. */
export const DONT_RECOMMEND_EVENT = 'ob:dont-recommend'

const FEED = 'podcast:guid:'
const ITEM = 'podcast:item:guid:'
const PUBLISHER = 'podcast:publisher:guid:'
const HEX64 = /^[0-9a-f]{64}$/

/* ------------------------------------------------------------------------ */
/* The list                                                                  */

/** This member's own Don't Recommend event, and nothing else: the kind, the
 *  author, the `d`, and a content to open. */
export function isOwnDontRecommendEvent(ev, pubkey) {
  return !!ev && typeof ev === 'object' && ev.kind === DONT_RECOMMEND_KIND &&
    typeof pubkey === 'string' && HEX64.test(pubkey) && ev.pubkey === pubkey &&
    typeof ev.content === 'string' && ev.content.length > 0 &&
    Array.isArray(ev.tags) && ev.tags.some((t) => Array.isArray(t) && t[0] === 'd' && t[1] === DONT_RECOMMEND_D)
}

/** A list from its entry keys. Keys are lowercased: the app compares guids
 *  as written, and a guid that differs only in case is the same guid, so the
 *  match here is the app's and a little more, never less. */
export function listOf(keys) {
  const set = new Set()
  for (const k of keys ?? []) if (typeof k === 'string' && k) set.add(k.toLowerCase())
  return { keys: [...set], set }
}

/** The decrypted plaintext as a list, or null when it is not a tag array
 *  (unreadable, never "empty"). Foreign tags (an `until`, anything a later
 *  writer adds) are carried by the writers and ignored here. */
export function parseDontRecommend(text) {
  if (typeof text !== 'string') return null
  const tags = decodePlaintext(text)
  if (!tags) return null
  return listOf(parseTags(tags).entries.map(keyOf))
}

const has = (list, key) => !!list && !!key && (list.set ?? new Set(list.keys)).has(key.toLowerCase())

/** A show or album row: its feed, or its artist when the row names one. */
export function excludesFeed(list, guid, publisherGuid = null) {
  if (!list?.keys?.length || typeof guid !== 'string' || !guid) return false
  return has(list, FEED + guid) || (typeof publisherGuid === 'string' && !!publisherGuid && has(list, PUBLISHER + publisherGuid))
}

/** A song, the app's ListsCache.excludes: the song itself (its item under its
 *  album) or its album; and its artist, when the row names one. */
export function excludesSong(list, { feedGuid, itemGuid, publisherGuid = null } = {}) {
  if (!list?.keys?.length || typeof feedGuid !== 'string' || !feedGuid) return false
  if (typeof itemGuid === 'string' && itemGuid && has(list, itemClaim(ITEM + itemGuid, feedGuid))) return true
  return has(list, feedIdOf(feedGuid)) || (typeof publisherGuid === 'string' && !!publisherGuid && has(list, PUBLISHER + publisherGuid))
}

/** What `/api/v1/recommend` takes, or null with nothing to exclude (and the
 *  request is then exactly what it was before this list existed). */
export function excludeBody(list) {
  if (!list?.keys?.length) return null
  const feeds = []
  const publishers = []
  const items = []
  for (const k of list.keys) {
    if (k.startsWith(FEED) && !k.includes(' @ ')) feeds.push(k.slice(FEED.length))
    else if (k.startsWith(PUBLISHER)) publishers.push(k.slice(PUBLISHER.length))
    else if (k.startsWith(ITEM)) {
      // A song's key is its item claim, `podcast:item:guid:I @ F` (the
      // feed bare): the endpoint takes it as {feed, item}, never the item
      // guid alone.
      const at = k.lastIndexOf(' @ ')
      const item = at > 0 ? k.slice(ITEM.length, at) : ''
      const feed = at > 0 ? k.slice(at + 3) : ''
      if (item && feed) items.push({ feed, item })
    }
  }
  if (!feeds.length && !publishers.length && !items.length) return null
  return {
    feeds: feeds.slice(0, EXCLUDE_MAX), publishers: publishers.slice(0, EXCLUDE_MAX),
    ...(items.length ? { items: items.slice(0, EXCLUDE_MAX) } : {}),
  }
}

/** The endpoint's answer less what the list names, in the browser: the
 *  endpoint already left them out in SQL, so this is the backstop for a list
 *  past EXCLUDE_MAX and for an answer asked before the list was opened. A
 *  Because rail that loses every row goes; its seed is the member's own
 *  show and stays a seed. */
export function filterRecommendations(answer, list) {
  if (!answer || typeof answer !== 'object' || !list?.keys?.length) return answer
  const keep = (r) => !excludesFeed(list, r?.guid)
  const keepSong = (r) => !excludesSong(list, { feedGuid: r?.show?.guid, itemGuid: r?.guid, publisherGuid: r?.show?.publisher || null })
  return {
    ...answer,
    podcasts: Array.isArray(answer.podcasts) ? answer.podcasts.filter(keep) : answer.podcasts,
    music: Array.isArray(answer.music) ? answer.music.filter(keep) : answer.music,
    ...(Array.isArray(answer.songs) ? { songs: answer.songs.filter(keepSong) } : {}),
    // The song Because rails (2026-12-19): a rail that loses every row goes.
    ...(Array.isArray(answer.because_songs) ? {
      because_songs: answer.because_songs
        .map((b) => ({ ...b, rows: Array.isArray(b?.rows) ? b.rows.filter(keepSong) : b?.rows }))
        .filter((b) => b.rows?.length),
    } : {}),
    because: Array.isArray(answer.because)
      ? answer.because.map((b) => ({ ...b, rows: Array.isArray(b?.rows) ? b.rows.filter(keep) : b?.rows })).filter((b) => b.rows?.length)
      : answer.because,
  }
}

/** A short key for "the list a paint used", so a repaint happens only when it changed. */
export const listKey = (list) => (list?.keys?.length ? list.keys.slice().sort().join('\n') : '')

/* ------------------------------------------------------------------------ */
/* The copy in this browser                                                  */

/** The kept copy for `pubkey`: `{ id, created_at, keys, set }`, or null. */
export function loadCached(store, pubkey) {
  let raw = null
  try { raw = store?.getItem?.(CACHE_KEY) } catch { return null }
  if (!raw) return null
  try {
    const c = JSON.parse(raw)
    if (!c || c.v !== 1 || c.pubkey !== pubkey || typeof c.id !== 'string' || !Array.isArray(c.keys)) return null
    return { id: c.id, created_at: Number(c.created_at) || 0, ...listOf(c.keys) }
  } catch { return null }
}

export function saveCached(store, pubkey, { id, created_at, keys }) {
  try { store?.setItem?.(CACHE_KEY, JSON.stringify({ v: 1, pubkey, id, created_at, keys })) } catch {}
}

/** One account's copy at a time: another account's, or any while signed
 *  out, is removed. */
export function clearCachedUnless(store, pubkey) {
  let raw = null
  try { raw = store?.getItem?.(CACHE_KEY) } catch { return }
  if (!raw) return
  let owner = null
  try { owner = JSON.parse(raw)?.pubkey ?? null } catch {}
  if (!pubkey || owner !== pubkey) { try { store?.removeItem?.(CACHE_KEY) } catch {} }
}

/* ------------------------------------------------------------------------ */
/* The read                                                                  */

/**
 * Read the relays and, only when the newest event is not the kept one, open
 * it. `deps`: `store`, `opener` (async, resolves to a decrypt function or
 * null when the signer has no NIP-44), and favorites-read's injectable
 * `connect`/`verify`/`now`/`relays`/`timeoutMs`. Never throws. Resolves to
 * `{ list, status, decrypts }`; `list` is the kept copy on every status but
 * 'changed', and null with nothing kept.
 */
export async function refreshDontRecommend(pubkey, deps = {}) {
  const { store, session } = deps
  const cached = loadCached(store, pubkey)
  const keep = (status, decrypts = 0) => ({ list: cached, status, decrypts })
  if (typeof pubkey !== 'string' || !HEX64.test(pubkey)) return { list: null, status: 'signed-out', decrypts: 0 }
  const opts = { dTag: DONT_RECOMMEND_D, waitWhenEmpty: true }
  for (const k of ['connect', 'verify', 'now', 'relays', 'timeoutMs', 'graceMs']) if (deps[k] !== undefined) opts[k] = deps[k]
  let r
  try { r = await readNewestEvent(pubkey, DONT_RECOMMEND_KIND, opts) } catch { return keep('degraded') }
  if (!r?.trusted) return keep('degraded')
  const ev = r.event
  if (!ev) return keep('none')
  if (cached && ev.id === cached.id) return keep('cached')
  if (cached && ev.created_at < cached.created_at) return keep('stale')
  if (!isOwnDontRecommendEvent(ev, pubkey)) return keep('refused')
  // A decrypt this event already failed in this browser session (a declined
  // prompt, a signer that cannot) is not asked again until the list changes
  // or the session ends: a "no" is never asked on every page load.
  const triedKey = `${pubkey}:${ev.id}`
  let tried = null
  try { tried = session?.getItem?.(REFUSED_KEY) } catch {}
  if (tried === triedKey) return keep('declined')
  let decrypt = null
  try { decrypt = await deps.opener?.() } catch { decrypt = null }
  if (typeof decrypt !== 'function') return keep('no-decrypt')
  let text
  try { text = await decrypt(ev.content) } catch {
    try { session?.setItem?.(REFUSED_KEY, triedKey) } catch {}
    return keep('unreadable', 1)
  }
  const list = parseDontRecommend(text)
  if (!list) {
    try { session?.setItem?.(REFUSED_KEY, triedKey) } catch {}
    return keep('unreadable', 1)
  }
  saveCached(store, pubkey, { id: ev.id, created_at: ev.created_at, keys: list.keys })
  return { list: { id: ev.id, created_at: ev.created_at, ...list }, status: 'changed', decrypts: 1 }
}

/* ------------------------------------------------------------------------ */
/* In the page                                                               */

const SESSION_KEY = 'lb_nostr_session'
const WIDGET_WAIT_MS = 15000

function sessionPubkey() {
  try {
    const pk = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null')?.pubkey
    return typeof pk === 'string' && HEX64.test(pk.toLowerCase()) ? pk.toLowerCase() : null
  } catch { return null }
}
function storage() {
  try { return window.localStorage } catch { return null }
}

/* The widget's decrypt for `pubkey`, or null. Loaded only here, on a
   changed list; waits for the widget to restore this very account. */
async function openerFor(pubkey) {
  if (!window.LBLogin && typeof window.__lbEnsureWidget === 'function') {
    try { await window.__lbEnsureWidget() } catch { return null }
  }
  const L = window.LBLogin
  if (!L) return null
  if (L.getUser?.()?.pubkey !== pubkey) {
    await new Promise((resolve) => {
      const t = setTimeout(done, WIDGET_WAIT_MS)
      function done() { clearTimeout(t); window.removeEventListener('lb:session-change', on); resolve() }
      function on(e) { if (e?.detail?.pubkey === pubkey || L.getUser?.()?.pubkey === pubkey) done() }
      window.addEventListener('lb:session-change', on)
    })
    if (L.getUser?.()?.pubkey !== pubkey) return null
  }
  let nip44 = false
  try { nip44 = (await L.nip44SelfAvailable?.()) === true } catch { nip44 = false }
  if (!nip44 || typeof L.decryptOwnList !== 'function') return null
  return (content) => L.decryptOwnList(content)
}

let inflight = null

/**
 * The signed-in member's list: `cached` at once (null with no copy), and
 * `fresh`, a promise of the list after this page's one read (the kept copy
 * when nothing changed or the read could not say; null with neither). Only
 * for the session's own account; anyone else gets nothing. A changed list
 * is also announced on window (DONT_RECOMMEND_EVENT) for a page that painted
 * before it arrived.
 */
export function dontRecommendFor(pubkey) {
  const none = { cached: null, fresh: Promise.resolve(null) }
  if (typeof window === 'undefined' || !pubkey || sessionPubkey() !== pubkey) return none
  const store = storage()
  clearCachedUnless(store, pubkey)
  const cached = loadCached(store, pubkey)
  if (!inflight || inflight.pubkey !== pubkey) {
    let session = null
    try { session = window.sessionStorage } catch {}
    const p = refreshDontRecommend(pubkey, { store, session, opener: () => openerFor(pubkey) })
      .then((r) => {
        if (r.status === 'changed') {
          try { window.dispatchEvent(new CustomEvent(DONT_RECOMMEND_EVENT, { detail: { pubkey, list: r.list } })) } catch {}
        }
        return r.list
      })
      .catch(() => cached)
    inflight = { pubkey, p }
  }
  return { cached, fresh: inflight.p }
}

/** The list a paint should use: the kept copy at once, or, with none kept,
 *  the read's answer within `waitMs` (null past it; a later answer arrives
 *  through DONT_RECOMMEND_EVENT). */
export async function dontRecommendNow(pubkey, waitMs) {
  const { cached, fresh } = dontRecommendFor(pubkey)
  if (cached) return cached
  return Promise.race([fresh, new Promise((r) => setTimeout(() => r(null), waitMs))])
}

if (typeof window !== 'undefined') {
  // A logout or another account: the copy goes, and the next read is that account's.
  window.addEventListener('lb:session-change', (e) => {
    const pk = typeof e?.detail?.pubkey === 'string' ? e.detail.pubkey : null
    clearCachedUnless(storage(), pk)
    if (inflight && inflight.pubkey !== pk) inflight = null
  })
}

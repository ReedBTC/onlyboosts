/* Follow-set resolution — the "whose" half of the four feeds.
 *
 * OnlyBoosts' Follows feeds are scoped to the signed-in user's own kind-3
 * contact list. This module is the direct replacement for localbitcoiners'
 * supporter-set.js, which resolved a fixed set (the union of p-tags across
 * the show's follow packs) that was the same for every visitor. Here the set
 * is per-user, so nothing can be resolved until someone signs in.
 *
 * Deliberately does NOT load the login widget. The widget is ~1MB and its job
 * is signing; all we need is the pubkey of whoever is already signed in, and
 * that's sitting in localStorage. Reading it directly means the Follows tabs
 * can resolve on a cold load without paying for the bundle.
 */
import { SimplePool, verifyEvent } from '/assets/widgets/nostr-tools.js?v=ob-v398'
import { STATIC_RELAYS } from '/assets/js/boosts-thread.js?v=ob-v398'

// Written by the login widget (login-widget/src/lib/sessionPersistence.js).
// If that key ever changes there, this breaks silently — the Follows tabs
// would just report "signed out" for a signed-in user.
const SESSION_KEY = 'lb_nostr_session'

const CACHE_KEY = 'ob_follows_v1'
const CACHE_MAX_AGE_MS = 30 * 60 * 1000   // 30 min
const FETCH_TIMEOUT_MS = 6000

const isHexPubkey = (pk) => typeof pk === 'string' && /^[0-9a-f]{64}$/i.test(pk)

/**
 * Hex pubkey of the signed-in user, or null. Cheap and synchronous — safe to
 * call on every render to decide between the feed and the "sign in" state.
 *
 * Two sources, in order:
 *  1. the persisted session in localStorage — works on a cold load, before
 *     the login widget has been fetched;
 *  2. the widget's in-memory user, *if* the bundle happens to be loaded.
 *
 * (2) is not redundant: an nsec login is deliberately never persisted (the
 * key stays in memory for the tab's lifetime — see LoginScreen.jsx), so
 * localStorage is empty for a user who is very much signed in. Without this
 * fallback the Follows tabs tell them to sign in while their npub is right
 * there in the nav. Reading `window.LBLogin` is free; this must never *load*
 * the widget, which is the whole reason this module exists.
 */
export function getSessionPubkey() {
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    if (raw) {
      const pk = JSON.parse(raw)?.pubkey
      if (isHexPubkey(pk)) return pk.toLowerCase()
    }
  } catch {}
  try {
    const pk = window.LBLogin?.getUser?.()?.pubkey
    if (isHexPubkey(pk)) return pk.toLowerCase()
  } catch {}
  return null
}

// Cache is keyed by pubkey so switching accounts can't serve the previous
// user's follow list. Same "never cache an empty result" rule as
// supporter-set.js: one relay hiccup returning nothing would otherwise poison
// the cache and show a signed-in user an empty feed for the next 30 minutes.
function readCache(pubkey) {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const p = JSON.parse(raw)
    if (p?.pubkey !== pubkey) return null
    if (!Array.isArray(p?.follows) || !p.follows.length) return null
    if (!Number.isFinite(p.savedAt) || Date.now() - p.savedAt > CACHE_MAX_AGE_MS) return null
    return p.follows
  } catch { return null }
}

function writeCache(pubkey, follows) {
  if (!Array.isArray(follows) || !follows.length) return
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      pubkey, follows, savedAt: Date.now(),
    }))
  } catch {}
}

/** Drop the cached list — call on sign-out or account switch. */
export function clearFollowCache() {
  try { localStorage.removeItem(CACHE_KEY) } catch {}
}

/**
 * Newest kind-3 for `pubkey` across the static relay set, and whether the
 * set ANSWERED.
 *
 * Relays are queried together and the highest created_at wins: a stale replica
 * on one relay would otherwise silently truncate the user's follow list. The
 * whole thing is bounded by FETCH_TIMEOUT_MS — the feed degrades to "couldn't
 * load" rather than hanging on an unreachable relay.
 *
 * ⚠️ EACH RELAY ON ITS OWN SUBSCRIPTION, NOT querySync. The pool reports a relay that never
 * answers exactly like one that answered "nothing here": its subscriptions
 * fake an EOSE on a timer, and a failed connection counts as one too. So a
 * brand-new account, which has no kind 3 at all because OnlyBoosts publishes
 * none, was told "the relays did not answer" on every visit (Adam's test,
 * 2026-12-09). Here each relay's subscription gets an EOSE timer longer than
 * the whole read, so an EOSE inside the read is the relay's own.
 *
 * `listless` is true only when every relay that could be reached answered,
 * at least two did, and none had a list. A relay still thinking at the
 * deadline might hold it, so that stays "unavailable". Measured 2026-12-09 on
 * the 90 most recent boosters: this set found a kind 3 for 81, and nine relays
 * together (primal, purplepag.es, nostr.wine, snort and nostr.band added)
 * found the same 81. Ditto alone found 80.
 */
async function fetchContactList(pubkey) {
  const pool = new SimplePool()
  const relays = STATIC_RELAYS
  const filter = { kinds: [3], authors: [pubkey], limit: 8 }
  let newest = null
  let answered = 0
  let settled = 0
  let primaryAnswered = false   // STATIC_RELAYS[0], Ditto: see the return below
  const take = (ev) => {
    if (ev?.kind !== 3 || ev.pubkey !== pubkey) return
    if (newest && ev.created_at <= newest.created_at) return
    // Only verify the candidate we're about to accept — verifying every
    // replica is wasted signature math on identical events.
    if (!verifyEvent(ev)) return
    newest = ev
  }
  try {
    const all = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), FETCH_TIMEOUT_MS)
      const settle = () => { if (++settled === relays.length) { clearTimeout(timer); resolve(true) } }
      for (const url of relays) {
        let done = false
        const finish = (eose) => { if (done) return; done = true; if (eose) { answered++; if (url === relays[0]) primaryAnswered = true } settle() }
        pool.ensureRelay(url, { connectionTimeout: FETCH_TIMEOUT_MS }).then((relay) => {
          relay.subscribe([filter], {
            eoseTimeout: FETCH_TIMEOUT_MS * 10,
            onevent: take,
            oneose: () => finish(true),
            onclose: () => finish(false),
          })
        }).catch(() => finish(false))
      }
    })
    // ⚠️ "NO LIST" NEEDS THE FIRST RELAY'S OWN ANSWER (the Coordinator's
    // pre-merge check, 2026-12-10). Ditto, first in STATIC_RELAYS, held 80
    // of the 81 lists the set found (measured 2026-12-09), so with Ditto
    // down two empty answers from the others said nothing, and an account
    // that follows people read as following nobody, its rails and menu
    // links hidden. Not "every relay answered": Mostr has errored on every
    // read measured (2026-12-10, twice), and that rule would send every new
    // account back to "the relays did not answer".
    return { event: newest, listless: !newest && all && answered >= 2 && primaryAnswered }
  } finally {
    try { pool.close(relays) } catch {}
  }
}

/**
 * Resolve the signed-in user's follow set.
 *
 * @returns {Promise<{ status: string, pubkey: string|null, follows: string[] }>}
 *   status is one of:
 *     'signed-out'  — nobody signed in; caller should show the sign-in prompt
 *     'ok'          — follows[] is populated
 *     'empty'       — signed in and follows nobody: a kind-3 with no p-tags,
 *                     or no kind-3 at all on relays that answered (every
 *                     account made on OnlyBoosts starts that way)
 *     'unavailable' — signed in but the relays did not answer in time
 *
 * The user's own pubkey is included in `follows`, so your own boosts appear in
 * your Follows feed. That matches what most Nostr clients do and avoids the
 * confusing case where you boost something and it doesn't show up.
 */
/* ⚠️ THE NAV HIDES ITS TWO NOSTR FOLLOWS LINKS FOR AN ACCOUNT THAT FOLLOWS
 * NOBODY (Reed, 2026-12-10): the homepage hides those two rails for it
 * (discover.js), so a link to them went nowhere. The menu is static on every
 * page and only some pages read the follow list, so the answer is remembered
 * here, as the pubkey of the account this browser saw following nobody, and
 * nav.js reads the same key. A list read later clears it; a read the relays
 * did not answer changes nothing. */
export const NO_FOLLOWS_KEY = 'ob_no_nostr_follows'
function rememberFollows(pubkey, none) {
  try {
    if (none) localStorage.setItem(NO_FOLLOWS_KEY, pubkey)
    else if (localStorage.getItem(NO_FOLLOWS_KEY) === pubkey) localStorage.removeItem(NO_FOLLOWS_KEY)
  } catch { /* storage blocked: the links stay, as before */ }
  try { window.dispatchEvent(new CustomEvent('ob:nostr-follows', { detail: { pubkey, none } })) } catch {}
}

export async function resolveFollows() {
  const pubkey = getSessionPubkey()
  if (!pubkey) return { status: 'signed-out', pubkey: null, follows: [] }

  const cached = readCache(pubkey)
  if (cached) { rememberFollows(pubkey, false); return { status: 'ok', pubkey, follows: cached } }

  let ev = null
  try {
    const got = await fetchContactList(pubkey)
    if (got.listless) { rememberFollows(pubkey, true); return { status: 'empty', pubkey, follows: [pubkey] } }
    ev = got.event
  } catch (e) {
    console.warn('[follows] contact-list fetch failed', e)
    return { status: 'unavailable', pubkey, follows: [] }
  }
  if (!ev) return { status: 'unavailable', pubkey, follows: [] }

  const set = new Set([pubkey])
  for (const t of (ev.tags || [])) {
    if (t?.[0] !== 'p') continue
    const hex = typeof t[1] === 'string' ? t[1].toLowerCase() : ''
    if (/^[0-9a-f]{64}$/.test(hex)) set.add(hex)
  }
  // size 1 == self only, i.e. the kind-3 carried no p-tags.
  if (set.size <= 1) { rememberFollows(pubkey, true); return { status: 'empty', pubkey, follows: [...set] } }

  const follows = [...set]
  writeCache(pubkey, follows)
  rememberFollows(pubkey, false)
  return { status: 'ok', pubkey, follows }
}

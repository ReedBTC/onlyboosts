/**
 * account-settings.js — the account menu's settings follow the account.
 *
 * Reed's ask, 2026-09-09: the wallet connection comes back on its own after a
 * login, so the menu's other settings should too. The wallet's copy is
 * encrypted-to-self in THIS browser's localStorage; a setting that should
 * follow the account onto another device has to live on the relays, and the
 * pattern for that already exists next door: BoostMeBitch keeps its
 * preferences in a NIP-78 event, kind 30078, `d` = `boostmebitch:settings`,
 * content NIP-44 encrypted to the member's own key (lib/nostr/settings-backup.ts).
 * This is the same shape under `onlyboosts:settings`:
 *
 *   { "theme": "dark" | "light", "favoritesMode": "public" | "private",
 *     "boostAmounts": [sats, …], "updatedAt": <unix s>,
 *     …keys other clients write, carried untouched }
 *
 * Encrypted even though nothing in it is secret, so nobody can enumerate who
 * keeps a private favorites list off a plaintext field. **Nothing secret ever
 * goes in it** (a wallet connection, a key): the widget's gate opens it for
 * the page, and refuses a plaintext that looks like one (siteApi.js).
 *
 * ⚠️ THE EVENT IS SHARED WITH THE ONLYBOOSTS APP (agreed with OB-app,
 * 2026-12-12). Keys both read sit at the top level (`boostAmounts`, the
 * member's preset amounts: boost-amounts.js); a key only one client reads
 * goes under `web` or `app`. So THIS SITE NEVER WRITES WHAT IT HAS NOT READ:
 * a push reads the newest copy first (waiting for every relay before it
 * believes there is none), carries every key it does not know, and refuses to
 * write over a copy it could not read or open. Until then it wrote only its
 * own fields, which would have erased the app's on every theme toggle.
 *
 * ⚠️ PER KEY, THE DEVICE THAT CHANGED IT WINS. A device remembers which of
 * its settings it changed since its last landed push (`ob-settings-dirty:`);
 * a push takes those from the device and every other known key from the
 * newest copy, then brings that copy's values down. A theme flipped here
 * does not undo amounts set in the app a minute earlier.
 *
 * ⚠️ TWO SOURCES, NEWEST WINS on a login with nothing changed here: the
 * device keeps `updatedAt` for its own last change; a relay copy is applied
 * only when its `updatedAt` is later. With changes waiting, a login takes the
 * copy's other keys and keeps the changed ones for the next push. **A login
 * never signs**: only the member's own press writes (noteSettingsChange).
 *
 * ⚠️ THE FAVORITES LIST'S OWN MODE IS ON THE LIST (its `visibility` tag), so
 * `favoritesMode` here is only the member's CHOICE as this site stores it,
 * used where the list itself cannot say; it never flips a list by itself
 * (the spec lets only a userChose cycle do that; see favorites-ui.js#setMode).
 *
 * ⚠️ A COPY'S THEME IS SET DIRECTLY, NEVER THROUGH window.OBTheme.set
 * (2026-12-23, when the nav button went and the device became the default):
 * OBTheme.set fires ob:theme-change, which is how a member's own choice in
 * the account menu is noted, and a copy applied through it would push itself
 * back. A device with no choice stores nothing, so it pushes no theme.
 *
 * Writes are debounced and need the widget (the signer signs, NIP-44
 * encrypts); a signer without NIP-44, or a signed-out visitor, keeps the
 * settings on this device only, silently. Reads happen on login, which is
 * also when the widget is guaranteed to be here.
 */
import { readNewestEvent, readWriteRelays, relaySet } from '/assets/js/favorites-read.js?v=ob-v525'
import { publishEvent, widgetDeps, loadMode, saveMode, isNip44Payload, PUBLISH_RELAYS } from '/assets/js/favorites-sync.js?v=ob-v525'
import { getSessionPubkey } from '/assets/js/follow-set.js?v=ob-v525'
import { cleanBoostAmounts, sameAmounts, boostAmountsKey, BOOST_AMOUNTS_EVENT } from '/assets/js/boost-amounts.js?v=ob-v525'

export const SETTINGS_KIND = 30078
export const SETTINGS_D_TAG = 'onlyboosts:settings'
export const PUSH_DELAY_MS = 1500
const TS_PREFIX = 'ob-settings-ts:'
const DIRTY_PREFIX = 'ob-settings-dirty:'
/** The keys this site reads and writes; every other key is carried. */
export const KNOWN_KEYS = Object.freeze(['theme', 'favoritesMode', 'boostAmounts'])

/* ------------------------------------------------------------------------ */
/* Pure parts                                                                */

const isTheme = (v) => v === 'dark' || v === 'light'
const isMode = (v) => v === 'public' || v === 'private'
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

/** The known fields of a settings object, each valid or null. */
function knownOf(p) {
  return {
    theme: isTheme(p.theme) ? p.theme : null,
    favoritesMode: isMode(p.favoritesMode) ? p.favoritesMode : null,
    boostAmounts: cleanBoostAmounts(p.boostAmounts),
    updatedAt: Number.isFinite(p.updatedAt) ? Math.floor(p.updatedAt) : 0,
  }
}

/**
 * The plaintext that goes to the signer: the known fields when valid, and
 * `carried`, the keys another client wrote, as they were read.
 */
export function serializeSettings({ theme, favoritesMode, boostAmounts, updatedAt }, carried = {}) {
  const out = {}
  for (const [k, v] of Object.entries(isObj(carried) ? carried : {})) {
    if (!KNOWN_KEYS.includes(k) && k !== 'updatedAt') out[k] = v
  }
  if (isTheme(theme)) out.theme = theme
  if (isMode(favoritesMode)) out.favoritesMode = favoritesMode
  const amounts = cleanBoostAmounts(boostAmounts)
  if (amounts) out.boostAmounts = amounts
  out.updatedAt = Number.isFinite(updatedAt) ? Math.floor(updatedAt) : 0
  return JSON.stringify(out)
}

/** The plaintext back, or null when it is not ours. Unknown fields ignored. */
export function parseSettings(text) {
  let p
  try { p = JSON.parse(text) } catch { return null }
  return isObj(p) ? knownOf(p) : null
}

/** The keys of a plaintext this site does not read, to be carried on a write. */
export function carriedOf(text) {
  let p
  try { p = JSON.parse(text) } catch { return {} }
  if (!isObj(p)) return {}
  const out = {}
  for (const [k, v] of Object.entries(p)) if (!KNOWN_KEYS.includes(k) && k !== 'updatedAt') out[k] = v
  return out
}

/** This device's copy of the settings for `pubkey`. */
export function localSettings(store, pubkey) {
  let theme = null
  let ts = 0
  let boostAmounts = null
  try { const t = store?.getItem?.('ob-theme'); theme = isTheme(t) ? t : null } catch {}
  try { ts = Number(store?.getItem?.(TS_PREFIX + pubkey)) || 0 } catch {}
  try { const raw = store?.getItem?.(boostAmountsKey(pubkey)); boostAmounts = raw ? cleanBoostAmounts(JSON.parse(raw)) : null } catch {}
  return { theme, favoritesMode: loadMode(store, pubkey), boostAmounts, updatedAt: ts }
}

/** Newest wins, per the header; equal timestamps keep the device's own. */
export function remoteWins(local, remote) {
  if (!remote) return false
  return (remote.updatedAt || 0) > (local?.updatedAt || 0)
}

/** The keys changed on this device since its last landed push. */
export function dirtyKeys(store, pubkey) {
  try {
    const v = JSON.parse(store?.getItem?.(DIRTY_PREFIX + pubkey) || '[]')
    return Array.isArray(v) ? v.filter((k) => KNOWN_KEYS.includes(k)) : []
  } catch { return [] }
}

/** A setting changed here: stamp the time, and remember which (every known key when unnamed). */
export function markChanged(store, pubkey, now = () => Date.now(), key = null) {
  try { store?.setItem?.(TS_PREFIX + pubkey, String(Math.floor(now() / 1000))) } catch {}
  const add = KNOWN_KEYS.includes(key) ? [key] : [...KNOWN_KEYS]
  const next = [...new Set([...dirtyKeys(store, pubkey), ...add])]
  try { store?.setItem?.(DIRTY_PREFIX + pubkey, JSON.stringify(next)) } catch {}
}

/**
 * What a push writes: the newest copy's keys (`remoteText`, null when there
 * is none), with the device's value for each key it changed (`dirty`) and the
 * newest copy's for every other known key, falling back to the device's where
 * the copy has none. `updatedAt` moves past both.
 */
export function mergeSettings(remoteText, local, dirty, nowS) {
  const remote = remoteText != null ? parseSettings(remoteText) : null
  const pick = {}
  for (const k of KNOWN_KEYS) {
    const mine = local?.[k] ?? null
    const theirs = remote?.[k] ?? null
    pick[k] = dirty.includes(k) ? mine : (theirs ?? mine)
  }
  pick.updatedAt = Math.max(nowS, (remote?.updatedAt || 0) + 1, local?.updatedAt || 0)
  return serializeSettings(pick, remoteText != null ? carriedOf(remoteText) : {})
}

/* ------------------------------------------------------------------------ */
/* Applying                                                                  */

/* The CHOICE stored on this device, not the colour on screen: a device on
 * Device can already be showing the copy's colour while nothing is chosen, and
 * comparing colours left it on Device, turning light at sunrise though the
 * account says Dark (the Coordinator's review, 2026-12-24). */
function storedTheme(store) {
  try { const t = store?.getItem?.('ob-theme'); return isTheme(t) ? t : null } catch { return null }
}

/**
 * Apply a copy to this device: the theme (only when it differs from the
 * stored choice), the favorites choice and the boost amounts into the store.
 * Returns what changed. The theme is set directly, never through
 * window.OBTheme.set: that fires ob:theme-change, which notes a change of this
 * device's and would push the copy straight back (a login never signs). It
 * fires ob:theme-applied instead, which only marks the footer's Theme line.
 */
export function applySettings(remote, { store, pubkey, doc = document }) {
  const changed = {}
  if (remote.theme && remote.theme !== storedTheme(store)) {
    if (remote.theme === 'dark') doc.documentElement.setAttribute('data-theme', 'dark')
    else doc.documentElement.removeAttribute('data-theme')
    try { store?.setItem?.('ob-theme', remote.theme) } catch {}
    changed.theme = remote.theme
    try { doc.dispatchEvent?.(new CustomEvent('ob:theme-applied', { detail: { choice: remote.theme } })) } catch {}
  }
  if (remote.favoritesMode && remote.favoritesMode !== loadMode(store, pubkey)) {
    saveMode(store, pubkey, remote.favoritesMode)
    changed.favoritesMode = remote.favoritesMode
  }
  // Amounts the copy names replace this device's; a copy without them leaves
  // this device's alone (an older copy, or a client that never set any).
  if (remote.boostAmounts) {
    const mine = localSettings(store, pubkey).boostAmounts
    if (!sameAmounts(mine, remote.boostAmounts)) {
      try { store?.setItem?.(boostAmountsKey(pubkey), JSON.stringify(remote.boostAmounts)) } catch {}
      changed.boostAmounts = remote.boostAmounts
    }
  }
  try { store?.setItem?.(TS_PREFIX + pubkey, String(remote.updatedAt || 0)) } catch {}
  return changed
}

/* ------------------------------------------------------------------------ */
/* The relay side                                                            */

/**
 * Read and open the account's settings event, raw. `deps` as favorites-sync's
 * widgetDeps plus `store`, and the injectable `connect`/`verify`/`now`/
 * `readRelays`. Resolves to one of:
 *   { status: 'degraded' }                    the relays could not say
 *   { status: 'none' }                        a trusted read with no event
 *   { status: 'unreadable', event }           an event this signer cannot open
 *   { status: 'ok', event, text }             the plaintext
 * `waitWhenEmpty` for a read before a write: "nobody holds one" is the answer
 * that would let a push drop another client's keys.
 *
 * `deps.decryptSettings(event)`, when there, opens the event itself: the
 * widget's `decryptOwnSettings`, which checks the event is this member's own
 * settings and its plaintext a settings object (login-widget/src/lib/siteApi.js,
 * 2026-12-10). Without it, `deps.decrypt(content)`.
 */
export async function readSettingsEvent(deps, { waitWhenEmpty = false } = {}) {
  const { pubkey } = deps
  let extra = []
  try { extra = await readWriteRelays(pubkey, readOpts(deps)) } catch {}
  const r = await readNewestEvent(pubkey, SETTINGS_KIND, { ...readOpts(deps), extraRelays: extra, dTag: SETTINGS_D_TAG, waitWhenEmpty })
  if (!r.trusted) return { status: 'degraded' }
  if (!r.event) return { status: 'none' }
  if (!r.event.content) return { status: 'unreadable', event: r.event }
  try {
    const text = typeof deps.decryptSettings === 'function'
      ? await deps.decryptSettings(r.event)
      : typeof deps.decrypt === 'function' ? await deps.decrypt(r.event.content) : null
    return typeof text === 'string' && parseSettings(text) ? { status: 'ok', event: r.event, text } : { status: 'unreadable', event: r.event }
  } catch {
    return { status: 'unreadable', event: r.event }
  }
}

/** The account's settings, parsed, or null (none, unreadable, no NIP-44, degraded read: nothing to apply). */
export async function pullSettings(deps) {
  if (!deps.pubkey || (typeof deps.decryptSettings !== 'function' && typeof deps.decrypt !== 'function')) return null
  const r = await readSettingsEvent(deps)
  return r.status === 'ok' ? parseSettings(r.text) : null
}

/**
 * Read, merge, encrypt, sign and publish. Resolves to `{ landed, relays }`,
 * or null when it could not or would not: nothing changed here, no NIP-44, a
 * read that could not say, or a newest copy this signer cannot open (never
 * written over). On landing, the device forgets what it changed and takes
 * the merged copy's values.
 */
export async function pushSettings(deps) {
  const { pubkey, store } = deps
  if (!pubkey || typeof deps.encrypt !== 'function' || typeof deps.sign !== 'function') return null
  const local = localSettings(store, pubkey)
  const dirty = dirtyKeys(store, pubkey)
  if (!dirty.length && !local.theme && !local.favoritesMode && !local.boostAmounts) return null
  const read = await readSettingsEvent(deps, { waitWhenEmpty: true })
  if (read.status !== 'ok' && read.status !== 'none') return null
  const nowS = Math.floor((deps.now?.() ?? Date.now()) / 1000)
  const plaintext = mergeSettings(read.status === 'ok' ? read.text : null, local, dirty, nowS)
  let content
  try { content = await deps.encrypt(plaintext) } catch { return null }
  // An error message in place of a payload would be published, and then this
  // site could never open the copy again, so never write over it.
  if (!isNip44Payload(content)) return null
  let signed
  try {
    signed = await deps.sign({
      kind: SETTINGS_KIND,
      tags: [['d', SETTINGS_D_TAG]],
      content,
      // Past the copy it replaces, so a clock running behind cannot sign an
      // event the relays would treat as older.
      created_at: Math.max(nowS, (read.event?.created_at || 0) + 1),
    })
  } catch { return null }
  if (!signed || signed.pubkey !== pubkey) return null
  let extra = []
  try { extra = await readWriteRelays(pubkey, readOpts(deps)) } catch {}
  const result = await publishEvent(signed, relaySet(deps.publishRelays ?? PUBLISH_RELAYS, extra), {
    connect: deps.connect, now: deps.now, timeoutMs: deps.publishTimeoutMs,
  })
  if (result?.landed) {
    // Changes made while this push ran stay to be pushed next time.
    const later = dirtyKeys(store, pubkey).filter((k) => !dirty.includes(k))
    try { store?.setItem?.(DIRTY_PREFIX + pubkey, JSON.stringify(later)) } catch {}
    // What the merge took from the newest copy comes down to this device,
    // except a key changed here while the push ran.
    const merged = parseSettings(plaintext)
    const doc = deps.doc ?? (typeof document !== 'undefined' ? document : null)
    if (merged && doc) {
      for (const k of later) merged[k] = null
      try { applySettings(merged, { store, pubkey, doc }) } catch {}
    }
  }
  return result
}

function readOpts(deps) {
  const o = {}
  if (deps.readRelays) o.relays = deps.readRelays
  if (deps.connect) o.connect = deps.connect
  if (deps.verify) o.verify = deps.verify
  if (deps.now) o.now = deps.now
  if (deps.readTimeoutMs) o.timeoutMs = deps.readTimeoutMs
  return o
}

/* ------------------------------------------------------------------------ */
/* Wiring, in the page                                                       */

let pushTimer = null

async function widgetOrNull() {
  const L = typeof window !== 'undefined' ? window.LBLogin : null
  if (!L?.getUser?.()?.pubkey) return null
  const deps = await widgetDeps(L)
  // The settings open through their own gate, never the favorites list's.
  const decryptSettings = deps.canDecrypt && typeof L.decryptOwnSettings === 'function' ? (ev) => L.decryptOwnSettings(ev) : null
  return deps.pubkey ? { ...deps, decryptSettings, store: window.localStorage } : null
}

/**
 * A setting changed on this device: stamp it, note which, and push it if
 * signed in, after PUSH_DELAY_MS (a theme toggled twice is one write), or at
 * once for a press that is itself the decision (`immediate`, the boost
 * window's Save).
 *
 * ⚠️ ONLY A PRESS EVER WRITES. A push signs, and a signer app or extension
 * asks the member each time; nothing on a page load may ask (the rule
 * nwcBackup.js and the starter wallet keep). A change that did not land (a
 * declined prompt, a read that could not say, a page left inside the delay)
 * waits for the member's next change.
 */
export function noteSettingsChange(key = null, { immediate = false } = {}) {
  const pubkey = getSessionPubkey()
  if (!pubkey) return
  markChanged(window.localStorage, pubkey, undefined, key)
  clearTimeout(pushTimer)
  pushTimer = setTimeout(async () => {
    const deps = await widgetOrNull()
    if (!deps || deps.pubkey !== pubkey) return
    try { await pushSettings(deps) } catch (err) { console.warn('[settings] push failed', err) }
  }, immediate ? 0 : PUSH_DELAY_MS)
}

/**
 * A login, or a page load signed in: READ ONLY, it never signs. With nothing
 * changed here, the account's copy comes down when it is newer. With changes
 * waiting, the copy's values come down for every other key and the changed
 * ones stay as they are, to go up with the member's next change.
 */
export async function restoreWith(deps) {
  const remote = await pullSettings(deps)
  if (!remote) return null
  const { store, pubkey } = deps
  const dirty = dirtyKeys(store, pubkey)
  if (!dirty.length) {
    if (!remoteWins(localSettings(store, pubkey), remote)) return null
    return applySettings(remote, { store, pubkey, doc: deps.doc })
  }
  const take = { ...remote }
  for (const k of dirty) take[k] = null
  // This device's own time stays: its changes are newer than the copy's.
  let ts = null
  try { ts = store?.getItem?.(TS_PREFIX + pubkey) } catch {}
  const changed = applySettings(take, { store, pubkey, doc: deps.doc })
  try { if (ts != null) store?.setItem?.(TS_PREFIX + pubkey, ts) } catch {}
  return changed
}

export async function restoreSettings() {
  const deps = await widgetOrNull()
  if (!deps) return null
  try {
    return await restoreWith({ ...deps, doc: document })
  } catch (err) {
    console.warn('[settings] restore failed', err)
    return null
  }
}

export function initAccountSettings() {
  if (typeof document === 'undefined') return
  // The theme changes through window.OBTheme.set (nav.js), which fires this
  // after the new choice is stored. Device (no choice) is stored as nothing,
  // so a push then carries no theme and the other devices keep their own.
  document.addEventListener('ob:theme-change', () => noteSettingsChange('theme'))
  // The boost window's Edit (the widget writes this device's copy first).
  window.addEventListener(BOOST_AMOUNTS_EVENT, () => noteSettingsChange('boostAmounts', { immediate: true }))
  window.addEventListener('lb:session-change', () => { restoreSettings() })
  if (window.LBLogin?.getUser?.()?.pubkey) restoreSettings()
}

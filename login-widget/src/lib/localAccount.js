// The account OnlyBoosts creates for a newcomer (since 2026-11-28; the
// product reasoning is in docs/onboarding.md).
//
// A newcomer who signs up gets a real Nostr key, generated in this browser
// and never sent anywhere. The site holds no copy and cannot recover it; the
// backup sheet the onboarding hands over is the only way back in from
// another browser. That is the design, not a gap: an account the site could
// recover is an account the site could take.
//
// ⚠️ THE KEY IS KEPT UNDER THE BROWSER LOCK, NOT IN THE CLEAR. Same lock as
// the phone sign-in's NIP-46 secret (lib/secretAtRest.js): AES-GCM under a
// non-extractable WebCrypto key in IndexedDB, ciphertext in localStorage,
// one slot per pubkey so a second account on the browser never overwrites
// the first. A dump of either store is useless on its own; a script running
// live on this origin can unwrap it, which is the trade any login that
// survives a page load makes on a website. When the lock is unavailable (an
// old WebView, a private window that refuses IndexedDB) the key falls back
// to sessionStorage, which lasts this tab across page loads and no longer,
// and the onboarding says so where the backup is offered.
//
// ⚠️ NOTHING HERE DROPS A KEY EXCEPT `forgetAccountKey`, and the only caller
// of that is an explicit sign-out the member confirmed. A failed restore, a
// forced logout, a signer check: none of them may take the key with them,
// because for this login method the key is the account.
//
// Pure functions and storage only: no NDK, no React, so the test can run it
// under Node with a stubbed localStorage.

import { nip19 } from 'nostr-tools'
import { generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools/pure'
import { bytesToHex, hexToBytes } from 'nostr-tools/utils'
import { storeSecretAt, readSecretAt, hasSecretAt, dropSecretAt } from './secretAtRest.js'

const HEX64 = /^[0-9a-f]{64}$/

const keySlot = (pubkey) => `lb_local_key_v1:${pubkey}`
const tabSlot = (pubkey) => `lb_local_key_tab_v1:${pubkey}`
// { [pubkey]: { createdAt, backedUpAt, name, picture, about } }. Public facts
// only: the profile mirror is what the nav shows until relays have the kind 0.
const META_KEY = 'lb_local_accounts_v1'
// Signed events that no relay has acknowledged yet, republished on the next
// page load. Public data (a kind 0 and a kind 10002), so plain storage.
const UNPUBLISHED_KEY = 'lb_local_unpublished_v1'

/**
 * The new account's relay list (kind 10002): where other apps find its notes
 * and send its mentions. Three general relays from the measured table in
 * docs/relay-sets.md (nos.lol and ditto lead kind 0 and kind 10002 coverage
 * among this site's boosters; primal.net is the Primal app's own default),
 * and Fountain's relay as a write relay, because that is where the podcast
 * audience reads kind 1. Boost notes still go to the full PUBLISH_RELAYS set
 * regardless of this list.
 */
export const ACCOUNT_RELAYS = [
  ['wss://nos.lol'],
  ['wss://relay.ditto.pub'],
  ['wss://relay.primal.net'],
  ['wss://relay.fountain.fm', 'write'],
]

export const MAX_NAME_CHARS = 50
export const MAX_ABOUT_CHARS = 300

// ── Keys ─────────────────────────────────────────────────────────────────

/** A fresh account key. Returns hex, pubkey, and both bech32 forms. */
export function newAccountKey() {
  const bytes = generateSecretKey()
  const secret = bytesToHex(bytes)
  const pubkey = getPublicKey(bytes)
  return { secret, pubkey, npub: nip19.npubEncode(pubkey), nsec: nip19.nsecEncode(bytes) }
}

/** The pubkey a hex secret belongs to. */
export function pubkeyOf(secret) {
  return getPublicKey(hexToBytes(secret))
}

/** The backup code (nsec) for a hex secret. */
export function backupCodeOf(secret) {
  return nip19.nsecEncode(hexToBytes(secret))
}

/**
 * Read a pasted or scanned backup code. Accepts the nsec form, any case and
 * with stray whitespace or a `nostr:` prefix (phones capitalise the first
 * letter, and a sheet typed in by hand arrives in groups). Throws with copy
 * the restore screen can show as is.
 */
export function decodeBackupCode(text) {
  const cleaned = String(text || '')
    .replace(/\s+/g, '')
    .replace(/^nostr:/i, '')
    .toLowerCase()
  if (!cleaned) throw new Error('Paste or type the code from your backup.')
  if (cleaned.startsWith('npub1')) {
    throw new Error('That is the public address on the sheet. The backup code is the longer one, starting with nsec1.')
  }
  if (!cleaned.startsWith('nsec1')) {
    throw new Error('A backup code starts with nsec1. Check that the whole code was copied.')
  }
  let decoded
  try { decoded = nip19.decode(cleaned) } catch {
    throw new Error('That code does not check out. A character may be missing or mistyped.')
  }
  if (decoded.type !== 'nsec') throw new Error('A backup code starts with nsec1.')
  const secret = bytesToHex(decoded.data)
  const pubkey = getPublicKey(decoded.data)
  return { secret, pubkey, npub: nip19.npubEncode(pubkey) }
}

/**
 * Keep the account's key. Tries the browser lock first; if the browser
 * refuses it, keeps a tab copy so the member stays signed in while they
 * move around the site, and reports `atRest: false` so the caller can say
 * that this browser will not remember them.
 */
export async function keepAccountKey(pubkey, secret) {
  if (!HEX64.test(pubkey) || !HEX64.test(secret)) throw new Error('bad key')
  if (pubkeyOf(secret) !== pubkey) throw new Error('key does not match account')
  const atRest = await storeSecretAt(keySlot(pubkey), secret)
  if (atRest) {
    try { sessionStorage.removeItem(tabSlot(pubkey)) } catch {}
    return { atRest: true, tab: false }
  }
  let tab = false
  try { sessionStorage.setItem(tabSlot(pubkey), secret); tab = true } catch {}
  return { atRest: false, tab }
}

/**
 * The account's key, or why there is none. `reason` is secretAtRest's
 * (`missing`, `no-key`, `bad`, `error`); `missing` only when neither the
 * lock nor the tab holds a copy. A key that does not belong to `pubkey`
 * reads as `bad`.
 */
export async function readAccountKey(pubkey) {
  if (!HEX64.test(pubkey || '')) return { secret: null, reason: 'bad' }
  const locked = await readSecretAt(keySlot(pubkey))
  let secret = locked.secret
  let reason = locked.reason
  if (!secret) {
    let tab = null
    try { tab = sessionStorage.getItem(tabSlot(pubkey)) } catch {}
    if (tab && HEX64.test(tab)) { secret = tab; reason = null }
  }
  if (secret && pubkeyOf(secret) !== pubkey) return { secret: null, reason: 'bad' }
  return { secret: secret || null, reason: secret ? null : reason }
}

/** Is a copy of this account's key held here (without opening it)? */
export function hasAccountKey(pubkey) {
  if (hasSecretAt(keySlot(pubkey))) return true
  try { return !!sessionStorage.getItem(tabSlot(pubkey)) } catch { return false }
}

/** Remove the account from this browser. ⚠️ Explicit, confirmed sign-out only. */
export function forgetAccountKey(pubkey) {
  dropSecretAt(keySlot(pubkey))
  try { sessionStorage.removeItem(tabSlot(pubkey)) } catch {}
  const all = readMeta()
  delete all[pubkey]
  writeMeta(all)
  const queue = readQueue().filter((e) => e.pubkey !== pubkey)
  writeQueue(queue)
}

// ── What this browser knows about the account ────────────────────────────

function readMeta() {
  try {
    const parsed = JSON.parse(localStorage.getItem(META_KEY) || '{}')
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch { return {} }
}
function writeMeta(all) {
  try { localStorage.setItem(META_KEY, JSON.stringify(all)) } catch {}
}

/** The account's record on this browser, or null if this browser did not
 *  create or restore it. */
export function accountMeta(pubkey) {
  const m = readMeta()[pubkey]
  return m && typeof m === 'object' ? m : null
}

export function saveAccountMeta(pubkey, fields) {
  const all = readMeta()
  all[pubkey] = { ...(all[pubkey] || {}), ...fields }
  writeMeta(all)
}

/** Record that the member took a backup (downloaded the sheet or copied the code). */
export function markBackedUp(pubkey, when = Date.now()) {
  saveAccountMeta(pubkey, { backedUpAt: when })
  try { window.dispatchEvent(new CustomEvent('lb:local-backup', { detail: { pubkey } })) } catch {}
}

/** True when this browser has seen a backup taken for the account. An
 *  account restored from a backup counts: its owner is holding one. */
export function isBackedUp(pubkey) {
  return !!accountMeta(pubkey)?.backedUpAt
}

// ── The events a new account publishes ───────────────────────────────────

/** Trim, collapse, strip control and bidi characters, cap. */
export function cleanName(s) {
  return String(s || '')
    .replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME_CHARS)
}

export function cleanAbout(s) {
  return String(s || '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_ABOUT_CHARS)
}

/** Kind 0 content: only the fields that were filled in (Sidecar's rule,
 *  so an empty field never publishes as a blank one). */
export function profileContent({ name, picture, about }) {
  const out = {}
  const n = cleanName(name)
  if (n) { out.name = n; out.display_name = n }
  if (typeof picture === 'string' && /^https:\/\//.test(picture)) out.picture = picture
  const a = cleanAbout(about)
  if (a) out.about = a
  return out
}

/** The kind 0 and kind 10002 a new account starts with, signed. */
export function signNewAccountEvents(secret, profile, now = Math.floor(Date.now() / 1000)) {
  const sk = hexToBytes(secret)
  const kind0 = finalizeEvent({
    kind: 0,
    created_at: now,
    tags: [],
    content: JSON.stringify(profileContent(profile)),
  }, sk)
  const kind10002 = finalizeEvent({
    kind: 10002,
    created_at: now,
    tags: ACCOUNT_RELAYS.map((r) => ['r', ...r]),
    content: '',
  }, sk)
  return [kind0, kind10002]
}

// ── Events no relay has taken yet ────────────────────────────────────────

function readQueue() {
  try {
    const parsed = JSON.parse(localStorage.getItem(UNPUBLISHED_KEY) || '[]')
    return Array.isArray(parsed) ? parsed.filter((e) => e && typeof e.id === 'string') : []
  } catch { return [] }
}
function writeQueue(q) {
  try {
    if (q.length) localStorage.setItem(UNPUBLISHED_KEY, JSON.stringify(q))
    else localStorage.removeItem(UNPUBLISHED_KEY)
  } catch {}
}

/** Hold signed events for a retry on the next page load. Replaceable kinds
 *  keep only the newest per kind. */
export function queueUnpublished(events) {
  const q = readQueue()
  for (const ev of events) {
    const at = q.findIndex((e) => e.pubkey === ev.pubkey && e.kind === ev.kind)
    if (at === -1) q.push(ev)
    else if ((q[at].created_at || 0) <= (ev.created_at || 0)) q[at] = ev
  }
  writeQueue(q)
}

export function unpublishedFor(pubkey) {
  return readQueue().filter((e) => e.pubkey === pubkey)
}

export function clearUnpublished(ids) {
  const drop = new Set(ids)
  writeQueue(readQueue().filter((e) => !drop.has(e.id)))
}

/** A file name for the backup sheet: `onlyboosts-backup-<name>.pdf`. */
export function backupFileName(name) {
  const slug = cleanName(name)
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return `onlyboosts-backup${slug ? '-' + slug : ''}.pdf`
}

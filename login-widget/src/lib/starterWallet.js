/**
 * The starter wallet: a Spark wallet this site can open for any signed-in
 * account, offered first to a newcomer and, for everyone else, as the option
 * after a wallet of their own (Reed, 2026-11-28/29). docs/onboarding.md, "The
 * Starter Wallet", is the authority; the rules a change here would break:
 *
 * ⚠️ IT IS THE WALLET SAVED ON THE ACCOUNT, SHARED WITH BOOST ME BITCH. The
 * words live at Boost Me Bitch's backup address (kind 30078,
 * `boostmebitch:wallet:spark`, NIP-44 to self, the bare words), which any app
 * following its lead reads. Which words: the ones saved there if any (so a
 * wallet made on Boost Me Bitch opens here); else, when this site holds the
 * key, the ones the key derives (BMB's derivation, starterDerive.js); else new
 * ones. The backup is replaceable, and a wrong publish destroys a funded
 * backup for good: new words are written only when a trustworthy read
 * (nostrSelf.js#TRUST_RELAYS both answered) found none, count as saved only
 * when both of those took the backup, and a saved backup is only ever
 * republished with its own content.
 *
 * ⚠️ RETIRED IS A TAG ON THAT BACKUP, `["status","retired"]`, SO EVERY DEVICE
 * AND EVERY APP SEES IT. Boost Me Bitch keeps its "do not restore" mark in one
 * browser, so the replaced wallet came back on the next one (Reed's report).
 * The tag is readable without decrypting, so checking it asks no signer; a
 * payment waits for this session's read of it. Reactivating republishes the
 * backup without it. The leftover balance stays on the device: a balance does
 * not belong on a public relay.
 *
 * ⚠️ ONE WALLET PAYS. The facade (wallet.js) asks NWC, then the extension,
 * then this, and this only while the device record says active. Connecting
 * another wallet retires it; the sats left in it stay on screen until moved.
 *
 * ⚠️ IT CANNOT KEYSEND. A split paid at a node address fails cleanly before
 * anything is sent (externalBoost.js#payKeysendLeg); the boost modal says so
 * before Send.
 *
 * Money semantics follow docs/money-paths.md: a send counts as paid only on a
 * status that says the recipient was paid, as failed only on one that says
 * the Lightning payment failed, and everything else stays unconfirmed.
 */
import { storeTextAt, readTextAt, hasSecretAt, dropSecretAt } from './secretAtRest.js'
import { publishSignedEvent, bolt11PaymentHash, bolt11AmountMsats, fetchLnurlMeta, fetchLnurlInvoice } from './boostagram.js'
import { identityFor, encryptSelf, decryptSelf, signTemplate, readBackup, landedWhereRead, ensureWhereRead, queryRelays as queryRelaysImpl, APP_DATA_KIND as KIND, WALLET_BACKUP_RELAYS } from './nostrSelf.js'

export const STARTER_NUDGE_SATS = 35_000
/** Boost Me Bitch's backup address. NOT per-brand there and never edited. */
export const BMB_BACKUP_D_TAG = 'boostmebitch:wallet:spark'
export const APP_DATA_KIND = KIND
export const STARTER_RELAYS = WALLET_BACKUP_RELAYS
export const RETIRED_TAG = Object.freeze(['status', 'retired'])
export const queryRelays = queryRelaysImpl

const PAY_WAIT_MS = 60_000
const STATE_KEY = (pk) => `lb_starter_v2:${pk}`      // { state, at, leftover, eventId, eventContent }
const SEED_KEY = (pk) => `lb_starter_seed_v1:${pk}`  // the words, under the browser lock

// ── Pure: what a Spark answer means ────────────────────────────────────────

const SETTLED_STATUSES = new Set(['LIGHTNING_PAYMENT_SUCCEEDED', 'PREIMAGE_PROVIDED', 'TRANSFER_COMPLETED'])
// Each of these says the Lightning payment itself failed, before or after the
// SSP tried it. TRANSFER_FAILED and PREIMAGE_PROVIDING_FAILED are NOT here:
// either can follow a payment that reached the recipient.
const FAILED_STATUSES = new Set([
  'LIGHTNING_PAYMENT_FAILED', 'USER_TRANSFER_VALIDATION_FAILED',
  'PENDING_USER_SWAP_RETURN', 'USER_SWAP_RETURNED', 'USER_SWAP_RETURN_FAILED',
])

/** A Lightning send request's status → 'settled' | 'failed' | 'pending'. */
export function classifySendStatus(status) {
  const s = String(status || '')
  if (SETTLED_STATUSES.has(s)) return 'settled'
  if (FAILED_STATUSES.has(s)) return 'failed'
  return 'pending'
}

/**
 * An error thrown by the SDK's pay call → the message the money path reads.
 * Three are thrown before anything moves (the SDK checks them first) and are
 * worded so `isCleanPaymentDecline` reads them as clean. Anything else (the
 * swap ran and the SSP was not reached, a dropped socket) stays ambiguous.
 */
export function payErrorText(err) {
  const msg = String(err?.message || err || '')
  if (/exceeds available balance/i.test(msg)) return 'Not enough balance in your starter wallet.'
  if (/does not cover fee estimate/i.test(msg)) return 'Payment declined: the network fee is higher than the starter wallet allows for this payment.'
  if (/Invalid amount/i.test(msg)) return 'Payment declined: this invoice has no amount the starter wallet can pay.'
  return `The starter wallet could not confirm this payment. It may still go through. (${msg.slice(0, 120) || 'no detail'})`
}

/** The most a leg may pay in fees. Generous: the SDK refuses before sending
 *  when its own estimate is higher, and charges the estimate, not the cap. */
export function feeCapFor(sats) {
  return Math.max(50, Math.ceil(Number(sats || 0) * 0.01))
}

/** A first guess at the fee for sending `sats`, before an invoice exists:
 *  Spark's 0.25% plus the routing allowance it recommends, max(5, 17 bps). */
export function guessFee(sats) {
  const n = Math.max(0, Math.floor(Number(sats || 0)))
  return Math.ceil(n * 0.0025) + Math.max(5, Math.ceil(n * 0.0017)) + 1
}

// ── Pure: the backup event ─────────────────────────────────────────────────

export function isRetiredEvent(ev) {
  return !!ev?.tags?.some((t) => t[0] === RETIRED_TAG[0] && t[1] === RETIRED_TAG[1])
}

/** The backup as a state: null when there is none (or BMB's empty "removed"). */
export function remoteStateOf(ev) {
  if (!ev || !ev.content) return null
  return { state: isRetiredEvent(ev) ? 'retired' : 'active', at: Number(ev.created_at) * 1000, eventId: ev.id, eventContent: ev.content }
}

/**
 * Is this backup the wallet this device knows? A restamp republishes the
 * same ciphertext under a new id, so the content is what identifies it.
 */
export function isOurBackup(ev, rec) {
  if (!ev?.content || !rec) return false
  return ev.id === rec.eventId || (!!rec.eventContent && ev.content === rec.eventContent)
}

/** The backup event's template: BMB's exact shape, plus the tag when retired. */
export function backupTemplate(content, { retired = false, nowSec = Math.floor(Date.now() / 1000) } = {}) {
  return { kind: APP_DATA_KIND, created_at: nowSec, tags: [['d', BMB_BACKUP_D_TAG], ...(retired ? [[...RETIRED_TAG]] : [])], content }
}

/**
 * The newer of the device's record and the account's. A device that cannot
 * open the wallet unattended (no seed here, no key held) never takes `active`
 * from the account: that would need a signer prompt with no press behind it.
 */
export function mergeState(device, remote, { canActivate = true } = {}) {
  if (!remote) return device || null
  const newer = !device || Number(remote.at || 0) > Number(device.at || 0)
  if (!newer) return device
  if (remote.state === 'active' && !canActivate) return device || null
  return { ...(device || {}), state: remote.state, at: remote.at, eventId: remote.eventId, eventContent: remote.eventContent, leftover: device?.leftover ?? null }
}

/**
 * Which words to open, in Boost Me Bitch's order:
 *   'cached'  this device's copy;
 *   'saved'   the wallet saved on Nostr (a wallet made on BMB opens here);
 *   'derive'  the key's derivation, when this site holds the key;
 *   'new'     new words, only when making one and only over a trustworthy
 *             absence (nostrSelf.js#TRUST_RELAYS answered);
 *   'refuse'  making one, but the absence is not trustworthy;
 *   'none'    nothing to open without asking (unattended, key not held).
 * Called twice: first without the backup (is a read needed?), then with it.
 */
export function wordsPlan({ cachedValid = false, keyHeld = false, interactive = false, backupHasContent, trustworthy = false, create = false }) {
  if (cachedValid) return 'cached'
  if (!keyHeld && !interactive) return 'none'
  if (backupHasContent === undefined) return 'read'
  if (backupHasContent) return 'saved'
  if (keyHeld) return 'derive'
  if (!create) return 'none'
  return trustworthy ? 'new' : 'refuse'
}

// ── The chunk ──────────────────────────────────────────────────────────────

// The widget's own `?v=`, read while its script is executing, so the Spark
// chunk is fetched at the same version (a URL is one version of one file).
const SELF_SRC = (() => {
  try { return document.currentScript?.src || document.querySelector('script[src*="login-widget.js"]')?.src || '' } catch { return '' }
})()
export function chunkUrl(selfSrc = SELF_SRC) {
  let v = null
  try { v = new URL(selfSrc).searchParams.get('v') } catch {}
  return `/assets/widgets/spark-wallet.js${v ? `?v=${encodeURIComponent(v)}` : ''}`
}
let chunkPromise = null
function loadChunk() {
  if (!chunkPromise) {
    chunkPromise = import(/* @vite-ignore */ chunkUrl()).catch((e) => { chunkPromise = null; throw e })
  }
  return chunkPromise
}

// ── State ──────────────────────────────────────────────────────────────────

let owner = null           // the signed-in pubkey this session serves
let handle = null          // the open wallet
let opening = null
let balance = null
let unsubBalance = null
let remoteChecked = null   // a promise: this session's read of the backup
let saved = null           // { retired } when a wallet is saved on Nostr that this device has not taken up
let openedEvent = null     // the backup the open wallet's words came from or were written to
const sendIds = new Map()  // payment hash → send request id
const listeners = new Set()

function notify() { for (const fn of listeners) { try { fn(getStatus()) } catch {} } }
export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn) }

function readDevice(pk) {
  try { const v = JSON.parse(localStorage.getItem(STATE_KEY(pk)) || 'null'); return v?.state ? v : null } catch { return null }
}
function writeDevice(pk, rec) {
  try { localStorage.setItem(STATE_KEY(pk), JSON.stringify(rec)) } catch {}
}

/** Firefox cannot reach one of Spark's three operators (BMB #304). */
export function starterAvailable(nav = (typeof navigator !== 'undefined' ? navigator : null)) {
  return !/Firefox\//i.test(String(nav?.userAgent || ''))
}

export function getStatus() {
  const rec = owner ? readDevice(owner) : null
  return {
    owner,
    state: rec?.state || null,
    active: rec?.state === 'active',
    open: !!handle,
    balance,
    leftover: rec?.state === 'retired' ? (rec.leftover ?? null) : null,
    // A wallet saved on Nostr that this device has not taken up: offered,
    // never opened unasked (it would cost a signer prompt).
    savedOnNostr: !rec && saved ? saved : null,
  }
}

/** True when this session's account has an active starter wallet here. */
export function isActiveFor(pubkey) {
  return !!pubkey && pubkey === owner && readDevice(pubkey)?.state === 'active'
}
/** The starter wallet pays only while open AND active. */
export function isPaying() {
  return !!handle && !!owner && readDevice(owner)?.state === 'active'
}

/**
 * Called by the host on every sign-in and sign-out. The backup's state is
 * read (no decrypt, so no signer prompt) at once when it can matter here:
 * `eager` (an account whose key the site holds) or a starter wallet this
 * device already uses. Anyone else is read when Connect Wallet asks
 * (`checkSaved`), so a page load costs most members no relay sockets.
 */
export function setAccount(pubkey, { eager = false } = {}) {
  const next = pubkey || null
  // The same account again (the stub, then the real login): read now if this
  // call is the first to know the key is held here.
  if (next === owner) { if (next && eager && !remoteChecked) { remoteChecked = syncFromAccount(next) } return }
  if (handle) close()
  owner = next
  balance = null
  saved = null
  openedEvent = null
  sendIds.clear()
  remoteChecked = null
  if (next && (eager || readDevice(next) || hasSecretAt(SEED_KEY(next)))) remoteChecked = syncFromAccount(next)
  notify()
}

/** The account read this session started, if any, without starting one;
 *  bounded so a hung relay never holds a connect. */
export function whenChecked(ms = 6000) {
  if (!remoteChecked) return Promise.resolve()
  return Promise.race([remoteChecked, new Promise((r) => setTimeout(r, ms))])
}

/**
 * wallet.js says whether this device already has another wallet for `pk`
 * (a connection, a saved one, an extension). ⚠️ THEN THE ACCOUNT'S READ NEVER
 * MAKES THE STARTER WALLET ACTIVE HERE: it is offered as saved on Nostr
 * instead. A read landing after another wallet connected left two active on
 * one device, and the starter wallet paid, unchosen, once the other was
 * disconnected (Coordinator's review, 2026-11-29).
 */
let otherWalletHere = () => false
export function setOtherWalletCheck(fn) { otherWalletHere = typeof fn === 'function' ? fn : () => false }

/** Read the backup's state now if this session has not. For Connect Wallet. */
export function checkSaved() {
  if (owner && !remoteChecked) remoteChecked = syncFromAccount(owner)
  return remoteChecked || Promise.resolve()
}

async function syncFromAccount(pk) {
  try {
    const { event } = await readBackup(pk, BMB_BACKUP_D_TAG)
    if (pk !== owner) return
    const remote = remoteStateOf(event)
    const id = await identityFor(pk)
    // Signed out while the key was read: forgetDevice dropped the record, and
    // writing it back would claim a wallet with no words behind it.
    if (pk !== owner) return
    const device = readDevice(pk)
    let elsewhere = false
    try { elsewhere = !!otherWalletHere(pk) } catch {}
    const canActivate = (id.keyHeld || hasSecretAt(SEED_KEY(pk))) && !elsewhere
    const merged = mergeState(device, remote, { canActivate })
    if (merged && merged !== device) writeDevice(pk, merged)
    if (!merged && remote) saved = { retired: remote.state === 'retired' }
  } catch (e) {
    console.warn('[starter] account read failed', e?.message || e)
  } finally {
    notify()
  }
}

// ── Which words ────────────────────────────────────────────────────────────

/**
 * The words to open, in Boost Me Bitch's order: this device's copy; the
 * wallet saved on Nostr; the key's derivation; new words (only when
 * `create`). Unattended (`interactive: false`) it never asks a signer.
 * Returns `{ words, event }` (the backup it came from or wrote), or null.
 */
async function resolveWords(pk, { interactive = false, create = false } = {}) {
  const cached = await readTextAt(SEED_KEY(pk))
  const chunk = await loadChunk()
  const id = await identityFor(pk)
  let plan = wordsPlan({ cachedValid: !!cached && chunk.wordsValid(cached), keyHeld: id.keyHeld, interactive })
  if (plan === 'cached') return { words: cached, event: null }
  if (plan === 'none') return null

  const { event, trustworthy } = await readBackup(pk, BMB_BACKUP_D_TAG)
  if (pk !== owner) throw new Error('The account changed while the wallet was opening.')
  plan = wordsPlan({ keyHeld: id.keyHeld, interactive, backupHasContent: !!event?.content, trustworthy, create })
  if (plan === 'saved') {
    let words = null
    try { words = String(await decryptSelf(id, event.content)).trim() } catch {}
    if (!words || !chunk.wordsValid(words)) {
      throw new Error('A wallet is saved to your Nostr account, but it could not be opened here.')
    }
    await keepSeed(pk, words)
    // Heal a backup found only off the relays it is read from (best-effort).
    ensureWhereRead(event).catch(() => {})
    return { words, event }
  }
  if (plan === 'refuse') throw new Error('Could not reach enough relays to check your Nostr account for a saved wallet. Try again in a moment.')
  if (plan === 'none') return null

  const words = plan === 'derive' ? chunk.deriveWords(id.secret) : chunk.newWords()
  let written = null
  if (trustworthy) {
    try {
      written = await signTemplate(id, backupTemplate(await encryptSelf(id, words)))
      const r = await publishSignedEvent(written)
      // Taken only by relays nobody reads it from is not saved
      // (nostrSelf.js#landedWhereRead): the same signed event goes to the
      // ones that missed it, with a longer wait, before anything is refused.
      let held = r.published ? r.relays : []
      if (!landedWhereRead(held)) held = await ensureWhereRead(written, held)
      if (pk !== owner) throw new Error('The account changed while the wallet was opening.')
      if (!landedWhereRead(held)) written = null
    } catch (e) {
      if (pk !== owner) throw e
      console.warn('[starter] backup not saved', e?.message || e)
      written = null
    }
  }
  // New words not saved where the account is read would exist only on this
  // device: say so rather than hand out a wallet nobody could recover. A copy
  // that reached some other relay is found and healed by the next press
  // ('saved'). Derived words need no backup to be recovered: the key derives
  // them again.
  if (plan === 'new' && !written) throw new Error('Your new wallet could not be saved to your Nostr account. Try again in a moment.')
  await keepSeed(pk, words)
  return { words, event: written }
}

/**
 * Keep the words on this device, only while `pk` is still the signed-in
 * account. A sign-out while the wallet opened (the 2.8 MB chunk, on a phone)
 * would otherwise put the words back after forgetDevice dropped them
 * (Coordinator's review, 2026-11-29; the NWC unlock's race, 19b4558e).
 */
async function keepSeed(pk, words) {
  if (pk !== owner) throw new Error('The account changed while the wallet was opening.')
  await storeTextAt(SEED_KEY(pk), words)
  if (pk !== owner) { dropSecretAt(SEED_KEY(pk)); throw new Error('The account changed while the wallet was opening.') }
}

// ── Open, use, retire ──────────────────────────────────────────────────────

async function openFor(pk, opts = {}) {
  if (handle) return handle
  if (opening) return opening
  opening = (async () => {
    const got = await resolveWords(pk, opts)
    if (!got) throw new Error('Open your starter wallet from Connect Wallet first.')
    const chunk = await loadChunk()
    const h = await chunk.openWallet(got.words)
    if (pk !== owner) { await h.close(); throw new Error('The account changed while the wallet was opening.') }
    handle = h
    unsubBalance = h.onBalance((b) => { balance = b; notify() })
    h.balance().then((b) => { balance = b; notify() }).catch(() => {})
    if (got.event) {
      openedEvent = got.event
      const rec = readDevice(pk)
      if (rec) writeDevice(pk, { ...rec, eventId: got.event.id, eventContent: got.event.content })
    }
    return h
  })()
  try { return await opening } finally { opening = null; notify() }
}

/**
 * Use the starter wallet: open the one saved on Nostr (or make it), mark it
 * active here, and clear a retired tag from the backup. A press is behind it,
 * so a signer may be asked.
 */
export async function activate(pk) {
  if (!pk || pk !== owner) throw new Error('Log in to use a starter wallet.')
  if (!starterAvailable()) throw new Error('The starter wallet does not work in Firefox yet. Open OnlyBoosts in another browser to use one.')
  await openFor(pk, { interactive: true, create: true })
  const prev = readDevice(pk) || {}
  writeDevice(pk, {
    ...prev,
    state: 'active',
    at: Date.now(),
    leftover: null,
    eventId: openedEvent?.id || prev.eventId || null,
    eventContent: openedEvent?.content || prev.eventContent || null,
  })
  saved = null
  notify()
  restamp(pk, { retired: false }).catch((e) => console.warn('[starter] backup not restamped', e?.message || e))
  return getStatus()
}
// The names the UI used before; kept as the same act.
export const create = activate
export const reactivate = activate

/**
 * Open for a payment, only if this device's record says active. Waits for
 * this session's read of the backup first, so a wallet retired on another
 * device (or app) never pays here. Never asks a signer.
 */
export async function ensureOpenForPayment(pk) {
  if (!pk || pk !== owner) return false
  if (remoteChecked) await Promise.race([remoteChecked, new Promise((r) => setTimeout(r, 6000))])
  if (readDevice(pk)?.state !== 'active') return false
  if (!starterAvailable()) return false
  await openFor(pk, { interactive: false })
  return isPaying()
}

/** Open without making it the paying wallet: to move sats out of a retired
 *  one, or to look at it. A press is behind it. */
export async function openForMove(pk) {
  if (!pk || pk !== owner) throw new Error('Log in to the account that owns this starter wallet.')
  return openFor(pk, { interactive: true })
}

/**
 * Another wallet now pays. The device records what was left; the backup
 * gains the retired tag (in the background: on a phone signer it is a prompt,
 * and the wallet that replaced this one must not wait on it). A wallet that
 * was not open is opened in the background to read its balance, so the
 * leftover line is a number, not a guess.
 */
export async function retire(pk) {
  if (!pk || pk !== owner) return
  const rec = readDevice(pk)
  if (rec?.state !== 'active') return
  let left = balance
  if (handle) { try { left = await handle.balance() } catch {} }
  writeDevice(pk, { ...rec, state: 'retired', at: Date.now(), leftover: Number.isFinite(left) ? left : null })
  notify()
  restamp(pk, { retired: true }).catch((e) => console.warn('[starter] retired tag not saved', e?.message || e))
  if (!handle && starterAvailable()) {
    openFor(pk, { interactive: false })
      .then((h) => h.balance())
      .then((b) => { const r = readDevice(pk); if (pk === owner && r?.state === 'retired') { writeDevice(pk, { ...r, leftover: b }); notify() } })
      .catch(() => {})
  }
}

/**
 * Republish the backup with the same content and the tag set (or cleared).
 * Only the backup this device opened, or one whose words match the open
 * wallet's: a backup someone replaced since is left alone.
 */
async function restamp(pk, { retired }) {
  const { event } = await readBackup(pk, BMB_BACKUP_D_TAG)
  if (!event?.content) return 'absent'
  if (isRetiredEvent(event) === retired) { ensureWhereRead(event).catch(() => {}); return 'same' }
  let ours = isOurBackup(event, readDevice(pk))
  if (!ours && handle) {
    const id = await identityFor(pk)
    if (id.keyHeld) { try { ours = String(await decryptSelf(id, event.content)).trim() === handle.mnemonic } catch {} }
  }
  if (!ours) return 'not-ours'
  const id = await identityFor(pk)
  const signed = await signTemplate(id, backupTemplate(event.content, { retired }))
  const r = await publishSignedEvent(signed)
  const first = r.published ? r.relays : []
  let held = first
  try { held = await ensureWhereRead(signed, first) } catch {}
  const sent = r.published || held.length > 0
  if (sent) {
    const rec = readDevice(pk)
    if (rec) writeDevice(pk, { ...rec, eventId: signed.id, eventContent: signed.content })
  }
  return sent ? 'stamped' : 'unsent'
}

/** After a move, record what is left (0 clears the leftover line). */
export async function recordLeftover(pk) {
  if (!pk || pk !== owner || !handle) return
  const rec = readDevice(pk)
  if (rec?.state !== 'retired') return
  let left = null
  try { left = await handle.balance() } catch {}
  if (Number.isFinite(left)) { writeDevice(pk, { ...rec, leftover: left }); notify() }
}

/**
 * Leave what is left behind (Reed, 2026-11-29: three sats no fee can move).
 * The sats stay in the wallet, which stays saved and retired on Nostr and
 * reopens like any retired one; only this device's leftover line goes.
 */
export function discardLeftover(pk) {
  if (!pk || pk !== owner) return
  const rec = readDevice(pk)
  if (rec?.state !== 'retired') return
  writeDevice(pk, { ...rec, leftover: 0, discarded: Number.isFinite(balance) ? balance : (rec.leftover ?? null) })
  close()
}

/** Too little to move: the first guess at the fee already takes it all. */
export function tooSmallToMove(b = balance) {
  return Number.isFinite(b) && b > 0 && b - guessFee(b) < 1
}

export function close() {
  const h = handle
  handle = null
  balance = null
  try { unsubBalance?.() } catch {}
  unsubBalance = null
  if (h) h.close()
  notify()
}

/**
 * Forget this device's copy of the words and its record (an explicit
 * sign-out). The wallet stays saved on Nostr; after the next sign-in Connect
 * Wallet offers it again, rather than this device claiming a wallet it can no
 * longer open without asking the signer.
 */
export function forgetDevice(pk) {
  if (!pk) return
  dropSecretAt(SEED_KEY(pk))
  try { localStorage.removeItem(STATE_KEY(pk)) } catch {}
  if (pk === owner) { close(); saved = null; remoteChecked = null; notify() }
}

export async function revealWords() {
  if (!handle) throw new Error('Open the starter wallet first.')
  return handle.mnemonic
}

// ── Paying ─────────────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * The facade's payInvoice: resolves `{ preimage }` once the recipient is paid,
 * throws a clean decline on an explicit failure, and an ambiguous error when
 * the send is still unresolved at the deadline.
 */
export async function payInvoice({ invoice }) {
  if (!isPaying()) throw new Error('The starter wallet is not the active wallet.')
  return sendFrom(handle, invoice, feeCapFor(Math.ceil((bolt11AmountMsats(invoice) || 0) / 1000)))
}

async function sendFrom(h, invoice, maxFeeSats, { waitMs = PAY_WAIT_MS } = {}) {
  const hash = bolt11PaymentHash(invoice)
  let r
  try {
    r = await h.payInvoice(invoice, maxFeeSats)
  } catch (e) {
    throw new Error(payErrorText(e))
  }
  if (r?.id && hash) sendIds.set(hash, r.id)
  let status = r?.status
  let preimage = r?.preimage || null
  const until = Date.now() + waitMs
  while (true) {
    const c = classifySendStatus(status)
    if (c === 'settled') { h.balance().then((b) => { balance = b; notify() }).catch(() => {}); return { preimage: preimage || '' } }
    if (c === 'failed') {
      h.balance().then((b) => { balance = b; notify() }).catch(() => {})
      throw new Error('Payment declined: the starter wallet’s Lightning payment failed, and the sats came back to it.')
    }
    if (!r?.id || Date.now() > until) {
      throw new Error('The starter wallet is still sending this payment. It may yet go through; check again shortly.')
    }
    await sleep(1000)
    try {
      const s = await h.sendRequest(r.id)
      if (s) { status = s.status; preimage = s.preimage || preimage }
    } catch {}
  }
}

/** The facade's lookupPayment: asks the SSP about a send this session made. */
export async function lookupPayment(paymentHash) {
  const id = sendIds.get(paymentHash)
  if (!id || !handle) return 'unknown'
  try {
    const s = await handle.sendRequest(id)
    if (!s) return 'unknown'
    return classifySendStatus(s.status)
  } catch { return 'unknown' }
}

// ── Receiving ──────────────────────────────────────────────────────────────

/** An invoice to add sats; resolves `{ invoice, id }`. */
export async function receiveInvoice(amountSats) {
  if (!handle) throw new Error('Open the starter wallet first.')
  const n = Math.floor(Number(amountSats))
  if (!(n > 0)) throw new Error('Enter how many sats to add.')
  const r = await handle.createInvoice(n, 'OnlyBoosts starter wallet')
  if (!r?.invoice) throw new Error('The wallet did not return an invoice. Try again.')
  return r
}

/** Has that invoice been paid? 'paid' | 'waiting'. */
export async function receiveStatus(id) {
  if (!handle || !id) return 'waiting'
  try {
    const r = await handle.receiveRequest(id)
    return r?.status === 'TRANSFER_COMPLETED' || r?.status === 'LIGHTNING_PAYMENT_RECEIVED' ? 'paid' : 'waiting'
  } catch { return 'waiting' }
}

// ── Moving the sats out ────────────────────────────────────────────────────

/**
 * Send everything to another wallet. `getInvoice(sats)` asks the destination
 * for an invoice for that many sats (an NWC wallet's make_invoice, or a
 * Lightning address). The amount is the balance less the fee: a first guess,
 * then the SSP's own quote for that invoice, and one smaller invoice if the
 * quote leaves too little. What a fee leaves behind stays in the wallet.
 */
export async function moveAll(getInvoice) {
  if (!handle) throw new Error('Open the starter wallet first.')
  const h = handle
  const bal = await h.balance()
  if (!(bal > 0)) throw new Error('The starter wallet is empty.')
  let amount = bal - guessFee(bal)
  for (let attempt = 0; attempt < 2; attempt++) {
    if (amount < 1) throw new Error('What is left would not cover the network fee to move it.')
    const invoice = await getInvoice(amount)
    if (!invoice) throw new Error('The other wallet did not return an invoice.')
    const fee = await h.feeEstimate(invoice, amount).catch(() => guessFee(amount))
    if (amount + fee <= bal) {
      await sendFrom(h, invoice, bal - amount)
      const after = await h.balance().catch(() => null)
      balance = after
      notify()
      return { sentSats: amount, feeSats: fee, leftover: after }
    }
    amount = bal - fee - 1
  }
  throw new Error('The fee changed while preparing the move. Try again.')
}

/** Pay a pasted invoice from the starter wallet (an amount must be on it). */
export async function payPastedInvoice(invoice) {
  if (!handle) throw new Error('Open the starter wallet first.')
  const sats = Math.ceil((bolt11AmountMsats(invoice) || 0) / 1000)
  if (!(sats > 0)) throw new Error('Paste an invoice that names an amount.')
  return sendFrom(handle, invoice, feeCapFor(sats))
}

/** An invoice from a Lightning address, for moveAll. */
export function lnAddressInvoicer(address) {
  return async (sats) => {
    const meta = await fetchLnurlMeta(address)
    if (!meta?.callback) throw new Error('That Lightning address did not answer.')
    const msats = sats * 1000
    if (meta.minSendable && msats < meta.minSendable) throw new Error(`That address takes at least ${Math.ceil(meta.minSendable / 1000)} sats.`)
    if (meta.maxSendable && msats > meta.maxSendable) throw new Error(`That address takes at most ${Math.floor(meta.maxSendable / 1000)} sats at a time.`)
    const { pr } = await fetchLnurlInvoice(meta.callback, msats, '', address)
    return pr
  }
}

/** At or above the nudge. */
export function shouldNudge(b = balance) { return Number.isFinite(b) && b >= STARTER_NUDGE_SATS }

/** Test seams: scripts/test-starter-wallet.mjs drives the money rules with a
 *  fake wallet handle and no SDK. Nothing in the widget calls these. */
export const _forTests = {
  setHandle(h) { handle = h },
  setOwner(pk) { owner = pk },
  sendFrom: (h, invoice, cap, opts) => sendFrom(h, invoice, cap, opts),
}

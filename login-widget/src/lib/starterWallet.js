/**
 * The starter wallet: a Spark wallet for a member who signed up here and has
 * no wallet of their own (Reed, 2026-11-28). docs/onboarding.md, "The Starter
 * Wallet", is the authority; the rules a change here would break:
 *
 * ⚠️ IT IS BOOST ME BITCH'S WALLET, SHARED ON PURPOSE. Same derivation
 * (starterDerive.js) and the same backup address (kind 30078,
 * `boostmebitch:wallet:spark`, NIP-44 to self), so the account opens the same
 * wallet on both sites. The backup is replaceable, and a wrong publish
 * destroys a funded backup for good: it is published only when a trustworthy
 * read (two or more relays answered) found none, and never over a backup
 * that holds any other seed.
 *
 * ⚠️ RETIRED MEANS RETIRED ON EVERY DEVICE. Boost Me Bitch keeps its "do not
 * restore" mark in one browser, so the replaced wallet came back on the next
 * device (Reed's report). Here the state lives on the account (kind 30078
 * `onlyboosts:wallet:starter`, NIP-44 to self), and the wallet is never
 * opened for a payment until this session has asked the relays for it.
 *
 * ⚠️ ONE WALLET PAYS. The facade (wallet.js) asks NWC, then the extension,
 * then this, and this only while the account's state is `active`. Connecting
 * another wallet retires it; the sats left in it stay on screen until moved.
 *
 * ⚠️ IT CANNOT KEYSEND. A split paid at a node address fails cleanly here,
 * before anything is sent (externalBoost.js#payKeysendLeg), and the boost
 * modal says so before Send.
 *
 * Money semantics follow docs/money-paths.md: a send counts as paid only on
 * a status that says the recipient was paid, as failed only on one that says
 * the Lightning payment failed, and everything else stays unconfirmed. Only
 * an explicit failure may ever be offered again.
 */
import { finalizeEvent, getPublicKey, nip44 } from 'nostr-tools'
import { hexToBytes } from '@noble/hashes/utils.js'
import { readAccountKey } from './localAccount.js'
import { publishSignedEvent, bolt11PaymentHash, bolt11AmountMsats, fetchLnurlMeta, fetchLnurlInvoice } from './boostagram.js'

export const STARTER_NUDGE_SATS = 35_000
export const STATE_D_TAG = 'onlyboosts:wallet:starter'
/** Boost Me Bitch's backup address. NOT per-brand there and never edited. */
export const BMB_BACKUP_D_TAG = 'boostmebitch:wallet:spark'
export const APP_DATA_KIND = 30078
/** Where the account's state and BMB's backup are READ from: relays in this
 *  site's publish set (where both are written, through publishSignedEvent)
 *  and in BMB's defaults (where its own backups land). Five sockets, once a
 *  session, for an account created here; two answers make an absence
 *  trustworthy. */
export const STARTER_RELAYS = ['wss://nos.lol', 'wss://relay.primal.net', 'wss://relay.ditto.pub', 'wss://relay.fountain.fm', 'wss://relay.damus.io']

const PAY_WAIT_MS = 60_000
const STATE_KEY = (pk) => `lb_starter_v1:${pk}`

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

/** The newer of the device's record and the account's. */
export function mergeState(device, remote) {
  if (!remote?.state) return device || null
  if (!device?.state) return { ...remote, synced: true }
  return Number(remote.at || 0) > Number(device.at || 0) ? { ...remote, synced: true } : device
}

// ── Pure: the two events ───────────────────────────────────────────────────

function selfKey(secretHex) {
  const sk = hexToBytes(secretHex)
  const pk = getPublicKey(sk)
  return { sk, pk, ck: nip44.v2.utils.getConversationKey(sk, pk) }
}

export function buildStateEvent(secretHex, record, nowSec = Math.floor(Date.now() / 1000)) {
  const { sk, ck } = selfKey(secretHex)
  const body = JSON.stringify({ v: 1, state: record.state, leftover: record.leftover ?? null, at: record.at })
  return finalizeEvent({ kind: APP_DATA_KIND, created_at: nowSec, tags: [['d', STATE_D_TAG]], content: nip44.v2.encrypt(body, ck) }, sk)
}

export function readStateEvent(secretHex, ev) {
  try {
    const { ck } = selfKey(secretHex)
    const d = JSON.parse(nip44.v2.decrypt(ev.content, ck))
    if (d?.state !== 'active' && d?.state !== 'retired') return null
    return { state: d.state, leftover: Number.isFinite(d.leftover) ? d.leftover : null, at: Number(d.at) || ev.created_at * 1000 }
  } catch { return null }
}

/** BMB's exact shape: `[['d', ...]]`, content the NIP-44 ciphertext of the words. */
export function buildBackupEvent(secretHex, mnemonic, nowSec = Math.floor(Date.now() / 1000)) {
  const { sk, ck } = selfKey(secretHex)
  return finalizeEvent({ kind: APP_DATA_KIND, created_at: nowSec, tags: [['d', BMB_BACKUP_D_TAG]], content: nip44.v2.encrypt(mnemonic, ck) }, sk)
}

/**
 * May the backup be published? Only on a trustworthy absence, or when what is
 * there already holds this very seed (then there is nothing to do).
 * @returns {'publish'|'present'|'refuse'}
 */
export function backupDecision({ answered, events }, secretHex, mnemonic) {
  const list = (events || []).filter(Boolean)
  if (list.length === 0) return answered >= 2 ? 'publish' : 'refuse'
  const newest = list.reduce((a, b) => (b.created_at > a.created_at ? b : a))
  try {
    const { ck } = selfKey(secretHex)
    return nip44.v2.decrypt(newest.content, ck).trim() === mnemonic ? 'present' : 'refuse'
  } catch { return 'refuse' }
}

/**
 * Ask each relay for events, counting the relays that finished answering
 * (EOSE). `answered` is what makes an absence trustworthy. Never rejects.
 */
export function queryRelays(relays, filter, { timeoutMs = 5000, WebSocketImpl = globalThis.WebSocket } = {}) {
  return new Promise((resolve) => {
    const events = new Map()
    let answered = 0
    let open = relays.length
    const sockets = []
    const done = () => {
      for (const ws of sockets) { try { ws.close() } catch {} }
      resolve({ events: [...events.values()], answered })
    }
    const timer = setTimeout(done, timeoutMs)
    const finish = () => { open--; if (open <= 0) { clearTimeout(timer); done() } }
    if (!WebSocketImpl || open === 0) { clearTimeout(timer); done(); return }
    for (const url of relays) {
      let ws
      let settled = false
      const settle = () => { if (!settled) { settled = true; finish() } }
      try { ws = new WebSocketImpl(url) } catch { settle(); continue }
      sockets.push(ws)
      const sub = 'st' + Math.random().toString(36).slice(2, 8)
      ws.onopen = () => { try { ws.send(JSON.stringify(['REQ', sub, filter])) } catch { settle() } }
      ws.onmessage = (m) => {
        let msg
        try { msg = JSON.parse(m.data) } catch { return }
        if (msg[0] === 'EVENT' && msg[1] === sub && msg[2]?.id) events.set(msg[2].id, msg[2])
        if (msg[0] === 'EOSE' && msg[1] === sub) { answered++; settle() }
        if (msg[0] === 'CLOSED' && msg[1] === sub) settle()
      }
      ws.onerror = settle
      ws.onclose = settle
    }
  })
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

let owner = null           // the local account's pubkey this session serves
let handle = null          // the open wallet
let opening = null
let balance = null
let unsubBalance = null
let remoteChecked = null   // a promise: this session's read of the account state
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
  }
}

/** True when this session's account has an active starter wallet. */
export function isActiveFor(pubkey) {
  return !!pubkey && pubkey === owner && readDevice(pubkey)?.state === 'active'
}
/** The starter wallet pays only while open AND active. */
export function isPaying() {
  return !!handle && !!owner && readDevice(owner)?.state === 'active'
}

/**
 * Called by the host on every sign-in and sign-out. For an account created
 * here it reads the account's state from the relays once per session, and
 * republishes a state this device holds but never got out.
 */
export function setAccount(pubkey, { local = false } = {}) {
  const next = local && pubkey ? pubkey : null
  if (next === owner) return
  if (handle) close()
  owner = next
  balance = null
  sendIds.clear()
  remoteChecked = next ? syncFromAccount(next) : null
  notify()
}

async function syncFromAccount(pk) {
  try {
    const { secret } = await readAccountKey(pk)
    if (!secret || pk !== owner) return
    const res = await queryRelays(STARTER_RELAYS, { kinds: [APP_DATA_KIND], authors: [pk], '#d': [STATE_D_TAG] })
    const newest = res.events.filter((e) => e.pubkey === pk).sort((a, b) => b.created_at - a.created_at)[0]
    const remote = newest ? readStateEvent(secret, newest) : null
    const device = readDevice(pk)
    const merged = mergeState(device, remote)
    if (merged && merged !== device) writeDevice(pk, merged)
    if (merged && merged.synced === false) await publishState(pk, secret, merged)
    if (pk === owner && merged?.state === 'retired' && handle && !opening) {
      // Another device retired it while this one had it open: stop paying.
      notify()
    }
  } catch (e) {
    console.warn('[starter] account state read failed', e?.message || e)
  } finally {
    notify()
  }
}

async function publishState(pk, secret, rec) {
  const ev = buildStateEvent(secret, rec)
  const r = await publishSignedEvent(ev).catch(() => ({ published: false }))
  writeDevice(pk, { ...rec, synced: !!r.published })
  return !!r.published
}

async function setState(pk, state, leftover = null) {
  const { secret } = await readAccountKey(pk)
  const rec = { state, leftover, at: Date.now(), synced: false }
  writeDevice(pk, rec)
  notify()
  if (secret) await publishState(pk, secret, rec)
  notify()
}

// ── Open, create, retire ───────────────────────────────────────────────────

async function openFor(pk) {
  if (handle) return handle
  if (opening) return opening
  opening = (async () => {
    const { secret } = await readAccountKey(pk)
    if (!secret) throw new Error('This browser no longer holds your Nostr key, so the starter wallet cannot open. Log in with your backup.')
    const mod = await loadChunk()
    const h = await mod.openStarterWallet(secret)
    if (pk !== owner) { await h.close(); throw new Error('The account changed while the wallet was opening.') }
    handle = h
    unsubBalance = h.onBalance((b) => { balance = b; notify() })
    h.balance().then((b) => { balance = b; notify() }).catch(() => {})
    return h
  })()
  try { return await opening } finally { opening = null; notify() }
}

/**
 * Make the starter wallet for the signed-in created account: open it, mark it
 * active on the account, and back it up where Boost Me Bitch reads it.
 */
export async function create(pk) {
  if (!pk || pk !== owner) throw new Error('Only an account created here can have a starter wallet.')
  if (!starterAvailable()) throw new Error('The starter wallet does not work in Firefox yet. Open OnlyBoosts in another browser to make one.')
  const h = await openFor(pk)
  await setState(pk, 'active')
  backUpForBmb(pk, h.mnemonic).catch((e) => console.warn('[starter] backup skipped', e?.message || e))
  return getStatus()
}

/** Reopen a retired starter wallet as the paying wallet (the caller
 *  disconnects the other wallet first: one wallet pays). */
export async function reactivate(pk) {
  await openFor(pk)
  await setState(pk, 'active')
  return getStatus()
}

/**
 * Open for a payment, only if the account's state says active. Waits for this
 * session's read of the account state first, so a wallet retired on another
 * device never pays here.
 */
export async function ensureOpenForPayment(pk) {
  if (!pk || pk !== owner) return false
  if (remoteChecked) await Promise.race([remoteChecked, new Promise((r) => setTimeout(r, 6000))])
  if (readDevice(pk)?.state !== 'active') return false
  if (!starterAvailable()) return false
  await openFor(pk)
  return isPaying()
}

/** Open without making it the paying wallet: to move sats out of a retired one. */
export async function openForMove(pk) {
  if (!pk || pk !== owner) throw new Error('Sign in to the account that owns this starter wallet.')
  return openFor(pk)
}

/**
 * Another wallet now pays. Records what was left in this one. A wallet that
 * was not open is opened in the background to read its balance, so the
 * leftover line is a number, not a guess (a balance is never hidden).
 */
export async function retire(pk) {
  if (!pk || pk !== owner) return
  if (readDevice(pk)?.state !== 'active') return
  let left = balance
  if (handle) { try { left = await handle.balance() } catch {} }
  await setState(pk, 'retired', Number.isFinite(left) ? left : null)
  if (!handle && starterAvailable()) {
    openFor(pk)
      .then((h) => h.balance())
      .then((b) => (pk === owner && readDevice(pk)?.state === 'retired' ? setState(pk, 'retired', b) : null))
      .catch(() => {})
  }
}

/** After a move, record what is left (0 clears the leftover line). */
export async function recordLeftover(pk) {
  if (!pk || pk !== owner || !handle) return
  if (readDevice(pk)?.state !== 'retired') return
  let left = null
  try { left = await handle.balance() } catch {}
  if (Number.isFinite(left)) await setState(pk, 'retired', left)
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

export async function revealWords() {
  if (!handle) throw new Error('Open the starter wallet first.')
  return handle.mnemonic
}

async function backUpForBmb(pk, mnemonic) {
  const { secret } = await readAccountKey(pk)
  if (!secret) return 'refuse'
  const res = await queryRelays(STARTER_RELAYS, { kinds: [APP_DATA_KIND], authors: [pk], '#d': [BMB_BACKUP_D_TAG] })
  const decision = backupDecision({ answered: res.answered, events: res.events.filter((e) => e.pubkey === pk) }, secret, mnemonic)
  if (decision === 'publish') await publishSignedEvent(buildBackupEvent(secret, mnemonic))
  return decision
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
      const res = await sendFrom(h, invoice, bal - amount)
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

/** Shown once per session at or above the nudge. */
export function shouldNudge(b = balance) { return Number.isFinite(b) && b >= STARTER_NUDGE_SATS }

/** Test seams: scripts/test-starter-wallet.mjs drives the money rules with a
 *  fake wallet handle and no SDK. Nothing in the widget calls these. */
export const _forTests = {
  setHandle(h) { handle = h },
  setOwner(pk) { owner = pk },
  sendFrom: (h, invoice, cap, opts) => sendFrom(h, invoice, cap, opts),
}

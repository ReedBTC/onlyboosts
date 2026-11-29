/**
 * Acting as the signed-in account on its own data: NIP-44 to self, signing a
 * template, and a relay read that says who answered. Shared by the starter
 * wallet and the import of a wallet connection saved on Nostr
 * (docs/onboarding.md).
 *
 * ⚠️ NIP-44 ONLY, NEVER THE NIP-04 FALLBACK selfEncrypt.js allows. These
 * backups live at addresses other apps read (Boost Me Bitch first), and they
 * read NIP-44. A signer that cannot do it fails here rather than writing
 * something no one else can open.
 *
 * Two kinds of account. When this site HOLDS the key (an account created here,
 * or a pasted nsec: NDK's private-key signer), every step is local and asks
 * nobody. Otherwise each step goes to the signer (extension, Amber, Nostr
 * Connect), and a phone signer prompts: callers do that only on a press.
 */
import { finalizeEvent, getPublicKey, nip44, verifyEvent } from 'nostr-tools'
import { NDKEvent, NDKPrivateKeySigner } from '@nostr-dev-kit/ndk'
import { hexToBytes } from '@noble/hashes/utils.js'
import { getNDK } from './ndk.js'
import { readAccountKey } from './localAccount.js'

export const APP_DATA_KIND = 30078

/** Where these backups are READ: relays in this site's publish set (where
 *  ours are written) and in Boost Me Bitch's defaults (where its land).
 *  `relay.fountain.fm` is not here: it refuses kind 30078 ("kinds not
 *  supported", measured 2026-11-29), so no backup is ever on it. */
export const WALLET_BACKUP_RELAYS = ['wss://nos.lol', 'wss://relay.primal.net', 'wss://relay.ditto.pub', 'wss://relay.damus.io']

/**
 * ⚠️ AN ABSENCE IS TRUSTED ONLY WHEN THESE ANSWERED. Boost Me Bitch writes its
 * backups to its default relays every time, and of those these two store this
 * kind and answered every probe (damus errored on two of three, measured
 * 2026-11-29). "Any two relays answered" let a timeout at the relay holding a
 * funded backup read as "none", and new words were written over it
 * (Coordinator's review, 2026-11-29).
 */
export const TRUST_RELAYS = ['wss://nos.lol', 'wss://relay.primal.net']

/** Does `ev` match this REQ filter (kinds, authors, `#x` tags)? */
export function matchesFilter(ev, filter) {
  if (!ev || typeof ev !== 'object') return false
  if (Array.isArray(filter.kinds) && !filter.kinds.includes(ev.kind)) return false
  if (Array.isArray(filter.authors) && !filter.authors.includes(ev.pubkey)) return false
  for (const [k, vals] of Object.entries(filter)) {
    if (k[0] !== '#' || !Array.isArray(vals)) continue
    if (!Array.isArray(ev.tags) || !ev.tags.some((t) => t[0] === k.slice(1) && vals.includes(t[1]))) return false
  }
  return true
}

function signed(ev) {
  try { return verifyEvent(ev) } catch { return false }
}

/**
 * Who can act for `pk` here: `{ pk, secret, keyHeld, signer }`. The key is
 * held when NDK's signer is a private-key signer for this pubkey, or this
 * browser keeps it for an account created here.
 */
export async function identityFor(pk) {
  const ndk = getNDK()
  const signer = ndk?.signer || null
  try {
    if (signer instanceof NDKPrivateKeySigner) {
      const secret = signer.privateKey
      if (secret && getPublicKey(hexToBytes(secret)) === pk) return { pk, secret, keyHeld: true, signer }
    }
  } catch {}
  try {
    const { secret } = await readAccountKey(pk)
    if (secret) return { pk, secret, keyHeld: true, signer }
  } catch {}
  return { pk, secret: null, keyHeld: false, signer }
}

function selfConversationKey(secretHex, pk) {
  return nip44.v2.utils.getConversationKey(hexToBytes(secretHex), pk)
}

export async function encryptSelf(id, text) {
  if (id.keyHeld) return nip44.v2.encrypt(text, selfConversationKey(id.secret, id.pk))
  if (!id.signer) throw new Error('Log in again to unlock your account.')
  return id.signer.encrypt(getNDK().getUser({ pubkey: id.pk }), text, 'nip44')
}

export async function decryptSelf(id, ciphertext) {
  if (id.keyHeld) return nip44.v2.decrypt(ciphertext, selfConversationKey(id.secret, id.pk))
  if (!id.signer) throw new Error('Log in again to unlock your account.')
  return id.signer.decrypt(getNDK().getUser({ pubkey: id.pk }), ciphertext, 'nip44')
}

/** Sign an event template as the account. Returns the signed raw event. */
export async function signTemplate(id, template) {
  if (id.keyHeld) return finalizeEvent(template, hexToBytes(id.secret))
  if (!id.signer) throw new Error('Log in again to unlock your account.')
  const ev = new NDKEvent(getNDK(), { ...template, pubkey: id.pk })
  await ev.sign()
  return ev.rawEvent()
}

/** The newest of `events` written by `pk`, or null. */
export function newestBy(events, pk) {
  return (events || []).filter((e) => e && e.pubkey === pk).sort((a, b) => b.created_at - a.created_at)[0] || null
}

/**
 * Ask each relay for events, listing the relays that finished answering
 * (EOSE). Never rejects.
 *
 * ⚠️ AN EVENT IS KEPT ONLY IF ITS SIGNATURE VERIFIES AND IT MATCHES THE
 * FILTER. A relay can send anything; one serving a newer forged backup (empty,
 * or the real content with a retired tag) would otherwise have new words
 * written over a funded wallet, or retire it everywhere (Coordinator's
 * review, 2026-11-29).
 */
export function queryRelays(relays, filter, { timeoutMs = 5000, WebSocketImpl = globalThis.WebSocket } = {}) {
  return new Promise((resolve) => {
    const events = new Map()
    const answeredRelays = new Set()
    let open = relays.length
    const sockets = []
    const done = () => {
      for (const ws of sockets) { try { ws.close() } catch {} }
      resolve({ events: [...events.values()], answeredRelays: [...answeredRelays] })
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
      const sub = 'wb' + Math.random().toString(36).slice(2, 8)
      ws.onopen = () => { try { ws.send(JSON.stringify(['REQ', sub, filter])) } catch { settle() } }
      ws.onmessage = (m) => {
        let msg
        try { msg = JSON.parse(m.data) } catch { return }
        if (msg[0] === 'EVENT' && msg[1] === sub && msg[2]?.id && matchesFilter(msg[2], filter) && signed(msg[2])) events.set(msg[2].id, msg[2])
        if (msg[0] === 'EOSE' && msg[1] === sub) { answeredRelays.add(url); settle() }
        if (msg[0] === 'CLOSED' && msg[1] === sub) settle()
      }
      ws.onerror = settle
      ws.onclose = settle
    }
  })
}

/** The newest backup at `dTag` for `pk`, read without decrypting.
 *  `trustworthy` says an absence may be written over. */
export async function readBackup(pk, dTag, opts) {
  const res = await queryRelays(WALLET_BACKUP_RELAYS, { kinds: [APP_DATA_KIND], authors: [pk], '#d': [dTag] }, opts)
  return { event: newestBy(res.events, pk), trustworthy: absenceTrustworthy(res.answeredRelays) }
}

export function absenceTrustworthy(answeredRelays) {
  return TRUST_RELAYS.every((r) => (answeredRelays || []).includes(r))
}

/** A relay URL as NDK reports it (`wss://nos.lol/`) and as this file lists it. */
function sameRelay(url) {
  return String(url || '').trim().toLowerCase().replace(/\/+$/, '')
}

/**
 * ⚠️ A NEW BACKUP COUNTS AS WRITTEN ONLY WHERE IT WILL BE READ. The publish set
 * reaches relays no reader here asks (mostr, chadf, podtards, wavlake), and a
 * publish counts as sent on any one acknowledgement. A new wallet whose backup
 * landed only there looked saved, the next device then read an absence it
 * trusted (these two answered, empty) and made a second wallet over the
 * funded one; a sign-out had already dropped this device's copy, so the
 * backup was the only way back (Coordinator's review, 2026-11-29). Boost Me
 * Bitch reads both of these too.
 */
export function landedWhereRead(ackedRelays) {
  const acked = new Set((ackedRelays || []).map(sameRelay))
  return TRUST_RELAYS.every((r) => acked.has(sameRelay(r)))
}

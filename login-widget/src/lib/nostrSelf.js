/**
 * Acting as the signed-in account on its own data: NIP-44 to self, signing a
 * template, and a relay read that counts who answered. Shared by the starter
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
import { finalizeEvent, getPublicKey, nip44 } from 'nostr-tools'
import { NDKEvent, NDKPrivateKeySigner } from '@nostr-dev-kit/ndk'
import { hexToBytes } from '@noble/hashes/utils.js'
import { getNDK } from './ndk.js'
import { readAccountKey } from './localAccount.js'

export const APP_DATA_KIND = 30078

/** Where these backups are READ: relays in this site's publish set (where
 *  ours are written) and in Boost Me Bitch's defaults (where its land). Two
 *  answers make an absence trustworthy. */
export const WALLET_BACKUP_RELAYS = ['wss://nos.lol', 'wss://relay.primal.net', 'wss://relay.ditto.pub', 'wss://relay.fountain.fm', 'wss://relay.damus.io']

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
      const sub = 'wb' + Math.random().toString(36).slice(2, 8)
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

/** The newest backup at `dTag` for `pk`, read without decrypting. */
export async function readBackup(pk, dTag, opts) {
  const res = await queryRelays(WALLET_BACKUP_RELAYS, { kinds: [APP_DATA_KIND], authors: [pk], '#d': [dTag] }, opts)
  return { event: newestBy(res.events, pk), answered: res.answered }
}

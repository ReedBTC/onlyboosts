/**
 * A wallet connection saved on Nostr, accepted here (Reed, 2026-11-29).
 *
 * Boost Me Bitch can save an NWC connection string to the account, encrypted
 * to its own key (opt-in there: "Encrypt & back up this connection to Nostr";
 * kind 30078, `d` `boostmebitch:wallet:nwc`, NIP-44 to self, `{ uri }`). When
 * one is there and this browser has no wallet, it is used, and then kept on
 * the device the way any connection is (wallet.js, nwc.js).
 *
 * ⚠️ THIS SITE READS THAT BACKUP AND NEVER WRITES ONE. A connection kept on
 * the account goes wherever the key goes, so a compromised key takes the
 * wallet too; here a connection stays on the device it was made on (Reed:
 * "I like the way we have it"). Taking one that already exists adds nothing
 * an attacker did not already have.
 *
 * ⚠️ AN EMPTY EVENT IS "REMOVED", and is honoured: Boost Me Bitch writes one
 * when the backup is switched off or the wallet disconnected.
 *
 * ⚠️ A DISCONNECT HERE IS NOT UNDONE BY THE NEXT PAGE LOAD. The backup is
 * still on the relays, so without a note the connection would come straight
 * back (the stickiness Reed found on Boost Me Bitch). This device remembers
 * the backup it declined and takes it again only when the backup changes, or
 * on a press.
 *
 * Unattended only when the site holds the key (no signer to ask); a phone
 * signer would prompt at page load, so those accounts get a button instead.
 */
import { identityFor, decryptSelf, readBackup } from './nostrSelf.js'

export const NWC_BACKUP_D_TAG = 'boostmebitch:wallet:nwc'
const AMBER_SAFE_PREFIX = 'bmb1.'
const IMPORTED_KEY = (pk) => `lb_nwc_saved_imported_v1:${pk}`
const DECLINED_KEY = (pk) => `lb_nwc_saved_declined_v1:${pk}`

function fromBase64Url(s) {
  try {
    const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)
    const bin = atob(b64)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  } catch { return null }
}

/**
 * The connection string out of a decrypted backup, or null. Boost Me Bitch
 * writes `bmb1.` + base64url(UTF-8 JSON) since it made the text Amber-safe,
 * and bare JSON before that; both are read.
 */
export function uriFromPlaintext(plaintext) {
  let text = String(plaintext || '')
  if (text.startsWith(AMBER_SAFE_PREFIX)) {
    const bytes = fromBase64Url(text.slice(AMBER_SAFE_PREFIX.length))
    if (!bytes) return null
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return null }
  }
  try {
    const uri = JSON.parse(text)?.uri
    return typeof uri === 'string' && uri.startsWith('nostr+walletconnect://') ? uri : null
  } catch { return null }
}

/** 'none' | 'removed' | 'present', and the event when present. No decrypt. */
export async function readSaved(pk) {
  const { event } = await readBackup(pk, NWC_BACKUP_D_TAG)
  if (!event) return { state: 'none', event: null }
  if (!event.content) return { state: 'removed', event: null }
  return { state: 'present', event }
}

/** The connection string in `event`. A signer may be asked (a press). */
export async function openSaved(pk, event) {
  const id = await identityFor(pk)
  const uri = uriFromPlaintext(await decryptSelf(id, event.content))
  if (!uri) throw new Error('A wallet connection is saved to your Nostr account, but it could not be read.')
  return uri
}

export function markImported(pk, eventId) {
  try { localStorage.setItem(IMPORTED_KEY(pk), eventId) } catch {}
  try { localStorage.removeItem(DECLINED_KEY(pk)) } catch {}
}

/** On a disconnect: if the connection came from the saved one, decline it here. */
export function declineIfImported(pk) {
  try {
    const id = localStorage.getItem(IMPORTED_KEY(pk))
    if (!id) return
    localStorage.setItem(DECLINED_KEY(pk), id)
    localStorage.removeItem(IMPORTED_KEY(pk))
  } catch {}
}

export function isDeclined(pk, eventId) {
  try { return !!eventId && localStorage.getItem(DECLINED_KEY(pk)) === eventId } catch { return false }
}

/** May this saved connection be taken without a press? Only with the key held. */
export async function canTakeUnattended(pk) {
  return (await identityFor(pk)).keyHeld
}

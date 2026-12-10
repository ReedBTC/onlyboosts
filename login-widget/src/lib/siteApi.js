/**
 * What the page may ask of the widget through `window.LBLogin`, and no more.
 *
 * ⚠️ ANY SCRIPT THAT RUNS ON THIS ORIGIN CAN CALL `window.LBLogin`. Until
 * 2026-12-10 that object handed out the NDK instance (`getNDK`), whose signer
 * holds the private key of an account created here or pasted as an nsec; it
 * paid any invoice through the connected wallet with no prompt, and it signed
 * any kind. The Coordinator's review after the Primal worm (2026-12-09: a
 * note token ran script on primal.net, took keys and wallet strings, drained
 * wallets and reposted itself) found all three. So the global now carries:
 *
 *   - reads (`fetchEvents`): public relay data, plain objects, no NDK;
 *   - encryption to the member's own key, and a decrypt that returns only a
 *     favorites-shaped plaintext (`isOwnListPlaintext`), so the wallet
 *     backup, which is encrypted to the same key, never comes out through it;
 *   - signing for the kinds the site's own code signs (`SITE_SIGN_KINDS`)
 *     and nothing else: no profile, no follow list, no relay list, no app
 *     data under this member's name;
 *   - a payment only after a confirmation the widget draws itself, with the
 *     amount read from the invoice (Reed: "asking every time might not be
 *     bad here").
 *
 * ⚠️ THIS LIMITS THE DAMAGE; IT IS NOT THE WALL. Script on this origin can
 * still unwrap the at-rest key the way the widget does and press any button on
 * the page, the confirmation's included. The wall is the script policy (no
 * 'unsafe-inline', test-security.mjs) and escaping what the page writes.
 *
 * Pure: imported by the widget and by scripts/test-security.mjs.
 */

/** Kinds the site's own code signs through the global: notes, replies and
 *  quotes (1), reposts (6, 16), likes (7), zap requests (9734), favorites
 *  (10333). The widget's own paths (boost notes, receipts, the wallet backup,
 *  Blossom auth, a created account's profile) sign inside the widget. */
export const SITE_SIGN_KINDS = Object.freeze([1, 6, 7, 16, 9734, 10333])

/** Every kind a remote signer is asked to sign for this site: the global's,
 *  plus the widget's own that a NIP-46 signer signs (Blossom upload auth
 *  24242, the wallet backup 30078). A created account's profile and relay
 *  list (0, 10002) are signed by its local key, never a remote signer. */
export const SIGNER_PERM_KINDS = Object.freeze([...SITE_SIGN_KINDS, 24242, 30078])

/** The `perms` a nostrconnect:// request names: one scope per kind, never a
 *  blanket `sign_event`. A signer that ignores `perms` is left as it was. */
export function signerPerms() {
  return ['get_public_key', ...SIGNER_PERM_KINDS.map((k) => `sign_event:${k}`)]
}

/** Throws unless the global may sign this template. */
export function checkSiteSignTemplate(template) {
  if (!template || typeof template !== 'object') throw new Error('Bad event template')
  if (!SITE_SIGN_KINDS.includes(template.kind)) throw new Error(`This site does not sign kind ${template.kind}`)
}

/** A favorites list's private half: a JSON array of string arrays (the
 *  NIP-51 private tags, `favorites-merge.js#decodePlaintext`). Anything else
 *  decrypted with the member's key stays inside the widget. */
export function isOwnListPlaintext(text) {
  if (typeof text !== 'string') return false
  let parsed
  try { parsed = JSON.parse(text) } catch { return false }
  return Array.isArray(parsed) && parsed.every((t) => Array.isArray(t) && t.every((v) => typeof v === 'string'))
}

/** The name a confirmation shows beside the amount: the caller's words, so
 *  display only, never trusted for anything. One line, 60 characters. */
export function payLabel(value) {
  const s = String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]+/g, ' ').replace(/\s+/g, ' ').trim()
  return s.length > 60 ? s.slice(0, 59).trimEnd() + '…' : s
}

/** An event as the global hands it out: the signed fields and the first relay
 *  it was seen on, never an NDK object. */
export function plainEvent(ev) {
  const raw = typeof ev?.rawEvent === 'function' ? ev.rawEvent() : ev
  const relay = ev?.onRelays?.[0]?.url || ev?.relay?.url || ''
  return {
    id: raw?.id, pubkey: raw?.pubkey, created_at: raw?.created_at, kind: raw?.kind,
    tags: Array.isArray(raw?.tags) ? raw.tags : [], content: raw?.content ?? '', sig: raw?.sig,
    relay: typeof relay === 'string' && /^wss:\/\//i.test(relay) ? relay : '',
  }
}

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
 *   - signing for the kinds the site's own code signs (`SITE_SIGN_KINDS`,
 *     and the account settings' one 30078) and nothing else: no profile, no
 *     follow list, no relay list, no other app data under this member's name;
 *   - the member as a frozen copy (`publicUser`), never the NDKUser that
 *     reaches the signer;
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
 *  24242, NIP-98 HTTP auth 27235 for the private feedback store since
 *  2026-12-18, the wallet backup 30078). A created account's profile and
 *  relay list (0, 10002) are signed by its local key, never a remote signer.
 *  ⚠️ 27235 IS HERE AND NOT IN SITE_SIGN_KINDS: the page asks the widget to
 *  send or read feedback (lib/feedback.js), and never holds a signature that
 *  would let it call any other endpoint as the member. Since 2026-12-19 also
 *  NIP-17's seal (13) and a member's private-message relay list (10050), for
 *  Message Me on Nostr (lib/nip17.js); the wrap (1059) and its relay auth are
 *  signed by a one-time key, never the member's. Same rule: the widget signs
 *  them, the page's `signEvent` never does. */
export const SIGNER_PERM_KINDS = Object.freeze([...SITE_SIGN_KINDS, 13, 10050, 24242, 27235, 30078])

/** The `perms` a nostrconnect:// request names: one scope per kind, never a
 *  blanket `sign_event`. A signer that ignores `perms` is left as it was. */
export function signerPerms() {
  // nip44_encrypt is named for the NIP-17 seal (and favorites' private half),
  // so a signer that honours `perms` does not prompt for each encryption.
  return ['get_public_key', 'nip44_encrypt', ...SIGNER_PERM_KINDS.map((k) => `sign_event:${k}`)]
}

/** The account settings (assets/js/account-settings.js, since 2026-09-08):
 *  theme and the favorites Public/Private choice, NIP-44 to self, in a kind
 *  30078 under this one `d`. The wallet backup is 30078 too, under its own
 *  `d`, so the global signs a 30078 only when its sole tag is this one (the
 *  Coordinator's predeploy check: the first cut refused it outright and
 *  silently stopped settings following the account between devices). */
export const SETTINGS_KIND = 30078
export const SETTINGS_D_TAG = 'onlyboosts:settings'
const isSettingsTags = (tags) => Array.isArray(tags) && tags.length === 1 &&
  Array.isArray(tags[0]) && tags[0].length === 2 && tags[0][0] === 'd' && tags[0][1] === SETTINGS_D_TAG

/** Throws unless the global may sign this template. */
export function checkSiteSignTemplate(template) {
  if (!template || typeof template !== 'object') throw new Error('Bad event template')
  if (template.kind === SETTINGS_KIND && isSettingsTags(template.tags)) return
  if (!SITE_SIGN_KINDS.includes(template.kind)) throw new Error(`This site does not sign kind ${template.kind}`)
}

/** The settings plaintext: a JSON object of the settings keys and nothing
 *  else. `theme`, `favoritesMode` and `updatedAt`, each a short string or a
 *  number; `boostAmounts`, a list of up to 16 numbers (twelve are kept); and `web` and `app`,
 *  plain objects one client keeps for itself (the event is shared with the
 *  OnlyBoosts app since 2026-12-12, assets/js/account-settings.js). The
 *  wallet backups never pass: one is words, the other `{ uri }`. And since a
 *  client's own object could hold anything, a plaintext carrying a wallet
 *  connection or a secret key anywhere is refused whole. */
const SETTINGS_TEXT_MAX = 8192
export function isOwnSettingsPlaintext(text) {
  if (typeof text !== 'string' || text.length > SETTINGS_TEXT_MAX) return false
  if (/nostr\+walletconnect|nsec1/i.test(text)) return false
  let p
  try { p = JSON.parse(text) } catch { return false }
  if (!p || typeof p !== 'object' || Array.isArray(p)) return false
  return Object.entries(p).every(([k, v]) => {
    if (k === 'theme' || k === 'favoritesMode' || k === 'updatedAt') return typeof v === 'string' ? v.length <= 32 : Number.isFinite(v)
    if (k === 'boostAmounts') return Array.isArray(v) && v.length <= 16 && v.every((n) => Number.isFinite(n))
    if (k === 'web' || k === 'app') return !!v && typeof v === 'object' && !Array.isArray(v)
    return false
  })
}

/** The settings event the page asks to open: this member's own kind 30078
 *  under the settings `d`. */
export function isOwnSettingsEvent(ev, pubkey) {
  return !!ev && typeof ev === 'object' && ev.kind === SETTINGS_KIND && ev.pubkey === pubkey &&
    typeof ev.content === 'string' && ev.content.length > 0 &&
    Array.isArray(ev.tags) && ev.tags.some((t) => Array.isArray(t) && t[0] === 'd' && t[1] === SETTINGS_D_TAG)
}

/** The signed-in member as the page sees them: the pubkey, the npub and the
 *  profile's display fields, frozen. Never the NDKUser itself, whose `.ndk`
 *  reaches the signer and with it a created or pasted account's key (the
 *  predeploy check). Only the public `getUser` and `onChange` hand this out;
 *  the widget's own listeners keep the real object, which `isStubUser`
 *  reads. */
export function publicUser(u) {
  if (!u || typeof u.pubkey !== 'string') return null
  const p = u.profile && typeof u.profile === 'object' ? u.profile : {}
  const profile = {}
  for (const k of ['name', 'displayName', 'display_name', 'image', 'picture', 'nip05', 'lud16']) {
    if (typeof p[k] === 'string') profile[k] = p[k]
  }
  let npub = null
  try { npub = typeof u.npub === 'string' ? u.npub : null } catch {}
  return Object.freeze({ pubkey: u.pubkey, npub, profile: Object.freeze(profile) })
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

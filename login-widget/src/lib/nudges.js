// The nudge bar (Reed, 2026-12-12): a quiet line under the site's bar that
// keeps reminding two kinds of member of the better setup the onboarding
// recommends, because after the onboarding that advice is otherwise lost.
//
//   'signer'  this website holds the member's secret key, however the account
//             began (Reed, 2026-12-12: "everyone, if you put your NSEC into the
//             website, you should get it, no matter where you created it").
//             Two cases, told apart by `keyHeld` because the words differ:
//               'pasted'  logged in by pasting an nsec; the tab holds it in
//                         memory and never stores it, so it is pasted again
//                         each visit.
//               'saved'   an account created here; this browser keeps its key
//                         (docs/onboarding.md) until it signs out.
//             A signer app or extension keeps the key out of every website.
//   'wallet'  the starter wallet is the account's paying wallet. It cannot pay
//             a split sent to a node address (Spark cannot keysend), and a
//             standalone wallet works in every app. The account menu says the
//             same at 35,000 sats; the bar says it at any balance.
//
// One line at a time, the key first. "Not now" hides that line for this
// account for NUDGE_SNOOZE_DAYS, after which it returns: the point is that it
// keeps reminding until the member moves. Nothing here is published or sent
// anywhere; the snooze is this browser's alone.

export const NUDGE_SNOOZE_DAYS = 7
const DAY_MS = 24 * 60 * 60 * 1000
const SNOOZE_KEY = (kind, pk) => `lb_nudge_v1:${kind}:${pk}`

/**
 * Which line to show, or null.
 * @param {{ pubkey?: string|null, keyHeld?: 'pasted'|'saved'|null, starterPaying?: boolean,
 *           snoozed?: (kind: string) => boolean }} s
 */
export function nudgeFor({ pubkey, keyHeld = null, starterPaying = false, snoozed = () => false }) {
  if (!pubkey) return null
  if ((keyHeld === 'pasted' || keyHeld === 'saved') && !snoozed('signer')) return 'signer'
  if (starterPaying && !snoozed('wallet')) return 'wallet'
  return null
}

/** True while a "Not now" for this line and account has not run out. */
export function isSnoozed(kind, pubkey, { now = Date.now(), storage = safeStorage() } = {}) {
  if (!pubkey || !storage) return false
  let at = 0
  try { at = Number(storage.getItem(SNOOZE_KEY(kind, pubkey))) || 0 } catch { return false }
  return at > 0 && now - at < NUDGE_SNOOZE_DAYS * DAY_MS && at <= now
}

/** "Not now": hide this line for this account for NUDGE_SNOOZE_DAYS. */
export function snooze(kind, pubkey, { now = Date.now(), storage = safeStorage() } = {}) {
  if (!pubkey || !storage) return
  try { storage.setItem(SNOOZE_KEY(kind, pubkey), String(now)) } catch {}
}

function safeStorage() {
  try { return typeof localStorage !== 'undefined' ? localStorage : null } catch { return null }
}

/**
 * Bug-report publisher (ported from ReedBTC/mynostr).
 *
 * Credit: the whole pipeline (frontend modal → dedicated tag-gated relay
 * → polling watcher → GitHub issues, no backend service) is inspired by
 * Plebeian Market's bug-report widget. https://plebeian.market — thanks
 * to that team for the pattern.
 *
 * OnlyBoosts' bug reports go to OnlyBoosts' own relay
 * (`wss://relay.onlyboosts.social`, since 2026-12-13) and to the dedicated
 * relay mynostr and LB use (`wss://relay.mynostr.app`), kept second until it
 * is shut down. Both accept a kind 1 here only with the literal
 * `["t", "onlyboosts-alpha"]` beside `["client", "onlyboosts"]` (each relay's
 * strfry write-policy plugin), and the bug watcher reads both. Reports are
 * kind 1 notes signed by the user's logged-in key, published *only* to these
 * relays — never to outbox, never to the pool. Isolation is the whole point:
 * bug reports don't pollute the user's feed and don't land on third-party
 * indexers. One relay taking it is enough. relay.onlyboosts.social also holds
 * boosts, under the same keys: a read of kind 1 by author there filters on the
 * boost tags (docs/relay-sets.md).
 *
 * Anti-pattern reminders (don't break these):
 *   - DO NOT publish() through the pool. Use the explicit relay set.
 *   - DO NOT add the bug relay to the user's read pool — reports leak.
 *   - DO NOT change the `t` or `client` tag without coordinating both
 *     relays' write-policy plugins (they require the literal strings) AND
 *     the bug-watcher filter.
 */
import { NDKEvent, NDKRelaySet, NDKPrivateKeySigner } from '@nostr-dev-kit/ndk'
import { getNDK, signWithTimeout } from './ndk.js'
import { withTimeout } from './utils.js'

export const BUG_RELAYS = Object.freeze(['wss://relay.onlyboosts.social', 'wss://relay.mynostr.app'])
export const BUG_TAG   = 'onlyboosts-alpha'

// The whole publish's bound. NDK waits for every relay in the set, and each
// relay's own default bound (2.5s in NDK 2.18) is what keeps one that never
// answers from failing a report the other has already taken.
const PUBLISH_TIMEOUT_MS = 10_000

/**
 * Sign + publish a bug report. The modal passes the full text (it already
 * injected browser/page context, and any optional contact npub, into the
 * body for the user to review).
 *
 * Signs with the logged-in user's key when available (so the watcher
 * attributes the issue to their real npub); otherwise signs with a
 * single-use throwaway key so a logged-OUT user can still report — the
 * relay gates on the tag, not the signer. Throws on signer failure, relay
 * reject, or 10s timeout — the modal surfaces the message inline.
 */
export async function publishBugReport(content, { anonymous = false } = {}) {
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('Bug report is empty.')
  }
  const ndk = getNDK()

  const ev = new NDKEvent(ndk)
  ev.kind    = 1
  ev.content = content
  ev.tags    = [['t', BUG_TAG], ['client', 'onlyboosts']]

  if (ndk?.signer && !anonymous) {
    await signWithTimeout(ev)
  } else {
    // Anonymous report — a fresh throwaway key, never persisted.
    await ev.sign(NDKPrivateKeySigner.generate())
  }

  const relaySet = NDKRelaySet.fromRelayUrls([...BUG_RELAYS], ndk, false)
  const publishedTo = await withTimeout(
    ev.publish(relaySet),
    PUBLISH_TIMEOUT_MS,
    'Bug-report relay didn\'t respond. Try again in a moment.',
  )

  // An empty accept-set covers several failure modes (rate-limited, wrong
  // tag, transient connect failure, malformed reject); NDK doesn't surface
  // the per-relay OK reason, so keep the message neutral.
  if (!publishedTo || publishedTo.size === 0) {
    throw new Error('Relay didn\'t accept the report. Try again in a moment, or check your network.')
  }
  return { id: ev.id }
}

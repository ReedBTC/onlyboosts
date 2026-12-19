/**
 * Which host a Lightning address's invoice request may go to.
 *
 * A Lightning address `name@domain` is read from
 * `https://domain/.well-known/lnurlp/name`, and that document names a
 * `callback` URL, which is where the invoice is asked for. LUD-06 treats the
 * callback as opaque and does not require it to share the address's host.
 * The site holds it to the address's domain (or a subdomain), so a
 * compromised address server cannot point the invoice request at an
 * arbitrary host from the booster's browser or from our edge
 * (`functions/api/lnurl.js`, which restates this rule).
 *
 * Two exceptions, each exact-match:
 *
 *   - `CALLBACK_HOST_ALLOWLIST`: one address domain whose provider issues
 *     invoices from a second domain of its own (Wallet of Satoshi).
 *
 *   - `CALLBACK_HOSTS_ANY_DOMAIN`: providers that host Lightning addresses for
 *     other people's domains. A member with their own domain copies the
 *     provider's `.well-known` document onto it, so the callback is the
 *     provider's while the address is theirs. Measured 2026-12-19:
 *     mattfinlay@phafe.com serves Alby's document, callback
 *     `https://getalby.com/lnurlp/<account>/callback`, and every boost from
 *     this site to that split failed the check while Boost Me Bitch paid it.
 *     Allowing it changes no recipient: the invoice is the one the address's
 *     own document asks for, from the account it names, and a compromised
 *     address server could already hand back any invoice it liked. What the
 *     rule still refuses is a callback on a host nobody vouched for.
 *
 * Verify a provider genuinely serves invoices from the host before adding
 * one, and add it to both copies (`scripts/test-lnurl-callback.mjs` holds
 * them equal).
 */

export const CALLBACK_HOST_ALLOWLIST = Object.freeze({
  // Wallet of Satoshi serves lud16 from walletofsatoshi.com, invoices from
  // livingroomofsatoshi.com (its long-standing API domain).
  'walletofsatoshi.com': Object.freeze(['livingroomofsatoshi.com']),
})

export const CALLBACK_HOSTS_ANY_DOMAIN = Object.freeze(['getalby.com'])

/** True when an address on `lud16Host` may ask `cbHost` for its invoice. */
export function callbackHostAllowed(lud16Host, cbHost) {
  const domain = String(lud16Host || '').toLowerCase()
  const host = String(cbHost || '').toLowerCase()
  if (!domain || !host) return false
  if (host === domain || host.endsWith('.' + domain)) return true
  if ((CALLBACK_HOST_ALLOWLIST[domain] || []).includes(host)) return true
  return CALLBACK_HOSTS_ANY_DOMAIN.includes(host)
}

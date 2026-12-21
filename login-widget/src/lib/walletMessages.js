/**
 * What a remembered wallet that did not open says, by what actually failed.
 *
 * onlyboosts#6 (2026-12-21): a listener's saved NWC connection unlocked, then
 * the wallet behind it did not answer, three times in a minute; the toast said
 * "Couldn't unlock your saved wallet connection", which sends a reader to
 * their signer when the thing to check is the wallet. `status` is
 * wallet.js#getStatus() on a remembered, unopened wallet; `nwcFailure` is
 * nwc.js's `lastFailure` for that connection. `retry` is the phrase that ends
 * the sentence, since one caller is a Boost button and the other is not.
 *
 * Pure, so scripts/test-wallet-messages.mjs runs it as shipped.
 */
export function rememberedWalletMessage(status, retry = 'press Boost again') {
  const again = String(retry || 'try again')
  const Again = again.charAt(0).toUpperCase() + again.slice(1)
  switch (status?.rememberedKind) {
    case 'nwc':
      if (status.nwcFailure === 'unreachable') {
        return `Your wallet didn't answer. Check that it's online, then ${again}.`
      }
      if (status.nwcFailure === 'signer-timeout') {
        return `Your signer didn't respond, so your saved wallet connection stayed locked. Check that your signer app is open, then ${again}.`
      }
      return `Couldn't unlock your saved wallet connection. ${Again}.`
    case 'spark':
      return `Your starter wallet didn't open. Check your connection, then ${again}.`
    default:
      return `Your wallet extension didn't respond. Check that it's unlocked, then ${again}.`
  }
}

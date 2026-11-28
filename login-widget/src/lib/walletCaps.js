// What a connected wallet can pay, read from what it said about itself.
// Pure, with no imports, so `scripts/test-keysend-upgrade.mjs` runs the real
// thing without loading the NWC SDK.

/**
 * Can this NWC wallet keysend? A tri-state, never a boolean (BMB measured
 * why, docs/money-boosts.md there): 'no' only on an explicit, non-empty
 * method list from get_info without `pay_keysend`; 'unknown' when the wallet
 * listed nothing (many omit `methods`, or grant no get_info at all), which
 * still attempts the keysend. Read by the boost modal to say BEFORE Send that
 * a split paid at a node address will not go out (docs/money-paths.md).
 */
export function keysendSupportOf(methods) {
  if (!Array.isArray(methods) || methods.length === 0) return 'unknown'
  return methods.includes('pay_keysend') ? 'yes' : 'no'
}

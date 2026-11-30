// The starter wallet's seed, derived from the account's Nostr key, exactly as
// Boost Me Bitch derives it (Reed, 2026-11-28: "share BMB's wallet"; BMB's
// `lib/v4v/spark-derive.ts`, ported from Wisp). docs/onboarding.md, "The
// Starter Wallet".
//
// ⚠️ THIS IS A CROSS-APP CONTRACT AND NONE OF IT MAY BE EDITED IN PLACE. The
// label, the hash, the truncation and the account number together name a
// wallet. Change any of them and every starter wallet opens empty, here and on
// Boost Me Bitch, with no error: the sats are not lost (the old derivation
// still reaches them) but nothing shows where they went. BMB pins the same
// three frozen vectors (`scripts/check-spark-derivation.mjs`), and so does
// `scripts/test-starter-wallet.mjs`.
//
// HMAC domain-separates the wallet seed from the signing key: the seed cannot
// be walked back to the nsec. Deterministic is the point: the backup sheet that
// holds the key also recovers the wallet, with no second set of words.
//
// Pure and import-only (no browser globals), so the test runs the real thing.

import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { hexToBytes } from '@noble/hashes/utils.js'
import { entropyToMnemonic, validateMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english.js'

/** BMB's label, unversioned by its history. Never edit. */
export const STARTER_DERIVATION_LABEL = 'bmb-spark-wallet'

/**
 * The account the Spark SDK opens the seed at: its own per-network default,
 * 1 on mainnet. Primal, Blitz and BMB use it, so the same 12 words show the
 * same balance in each. 0 on mainnet is a different, empty wallet (BMB's
 * first-cut bug).
 */
export const STARTER_ACCOUNT_MAINNET = 1

/** 64 hex characters (the account's secret key) → 12 BIP-39 words. */
export function starterMnemonicFromKey(skHex) {
  if (!/^[0-9a-fA-F]{64}$/.test(String(skHex || ''))) {
    throw new Error('Wallet derivation requires a 32-byte hex secret key')
  }
  const full = hmac(sha256, new TextEncoder().encode(STARTER_DERIVATION_LABEL), hexToBytes(skHex))
  return entropyToMnemonic(full.slice(0, 16), wordlist)
}

export function isValidMnemonic(words) {
  try { return validateMnemonic(String(words || '').trim().toLowerCase().split(/\s+/).join(' '), wordlist) } catch { return false }
}

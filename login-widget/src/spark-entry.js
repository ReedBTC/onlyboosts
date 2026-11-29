// The starter wallet's Spark half, built on its own as
// `assets/widgets/spark-wallet.js` (vite.spark.config.js) and loaded by the
// widget only when a starter wallet opens (lib/starterWallet.js). The SDK is
// about 150 KB gzipped with its signing WASM inlined; the widget loads on
// every page and must not carry it.
//
// This file is the only one that touches the SDK. It answers in plain values
// (numbers, strings, the SDK's status names) and decides nothing about money:
// what a status MEANS for a boost is lib/starterWallet.js's job, beside the
// rest of the money-path rules.
//
// Pinned at @buildonspark/spark-sdk 0.16.0, the version Boost Me Bitch runs.
// Before a bump, read BMB's docs/spark-sdk-swap.md "SDK updates" and rerun
// scripts/test-starter-wallet.mjs's derivation check against the SDK.

import { SparkWallet, SparkWalletEvent } from '@buildonspark/spark-sdk'
import { generateMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english.js'
import { starterMnemonicFromKey, STARTER_ACCOUNT_MAINNET, isValidMnemonic } from './lib/starterDerive.js'

const toSats = (v) => {
  try { return Number(typeof v === 'bigint' ? v : BigInt(v ?? 0)) } catch { return 0 }
}

/** The words a key derives (Boost Me Bitch's derivation). */
export function deriveWords(secretHex) {
  return starterMnemonicFromKey(secretHex)
}

/** Twelve new words, for an account whose key this site does not hold. */
export function newWords() {
  return generateMnemonic(wordlist, 128)
}

export function wordsValid(words) {
  return isValidMnemonic(words)
}

/** Open the wallet for an account's secret key (the derived words). */
export async function openStarterWallet(secretHex) {
  return openWallet(starterMnemonicFromKey(secretHex))
}

/**
 * Open the wallet these words name, at the SDK's default account (1 on
 * mainnet), as Boost Me Bitch, Primal and Blitz do. Returns a handle.
 */
export async function openWallet(words) {
  const mnemonic = String(words || '').trim().toLowerCase().split(/\s+/).join(' ')
  if (!isValidMnemonic(mnemonic)) throw new Error('Those are not valid wallet words.')
  const { wallet } = await SparkWallet.initialize({
    mnemonicOrSeed: mnemonic,
    accountNumber: STARTER_ACCOUNT_MAINNET,
    options: { network: 'MAINNET' },
  })
  return {
    /** The 12 words, for "Open it in Primal or Blitz". Shown only on a press. */
    mnemonic,
    /** Spendable sats now. */
    async balance() {
      const b = await wallet.getBalance()
      return toSats(b?.satsBalance?.available ?? b?.balance)
    },
    /** Start paying a BOLT11 invoice. Answers when the send STARTS. */
    async payInvoice(invoice, maxFeeSats) {
      const r = await wallet.payLightningInvoice({ invoice, maxFeeSats })
      return {
        id: r?.id || null,
        status: r?.status || null,
        preimage: r?.paymentPreimage || null,
        // A WalletTransfer (paid over Spark) has no status; never asked for
        // here (no preferSpark), but say what came back rather than guess.
        typename: r?.typename || null,
      }
    },
    /** Where a send stands now, or null if the SSP does not know it. */
    async sendRequest(id) {
      const r = await wallet.getLightningSendRequest(id)
      return r ? { status: r.status || null, preimage: r.paymentPreimage || null } : null
    },
    /** The fee the SSP quotes for paying this invoice, in sats. */
    async feeEstimate(invoice, amountSats) {
      return toSats(await wallet.getLightningSendFeeEstimate({ encodedInvoice: invoice, amountSats }))
    },
    /** A BOLT11 invoice to fund the wallet. */
    async createInvoice(amountSats, memo) {
      const r = await wallet.createLightningInvoice({ amountSats, memo })
      return { id: r?.id || null, invoice: r?.invoice?.encodedInvoice || null, status: r?.status || null }
    },
    async receiveRequest(id) {
      const r = await wallet.getLightningReceiveRequest(id)
      return r ? { status: r.status || null } : null
    },
    /** Subscribe to balance changes (sats available). Returns unsubscribe. */
    onBalance(fn) {
      const h = (b) => { try { fn(toSats(b?.available)) } catch {} }
      wallet.on(SparkWalletEvent.BalanceUpdate, h)
      return () => { try { wallet.off(SparkWalletEvent.BalanceUpdate, h) } catch {} }
    },
    async close() {
      try { await wallet.cleanup() } catch {}
    },
  }
}

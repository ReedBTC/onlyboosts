/**
 * A saved wallet that did not open says what actually failed.
 *
 * Run: node scripts/test-wallet-messages.mjs
 *
 * onlyboosts#6 (2026-12-21): a listener's saved NWC connection unlocked, and
 * the wallet behind it then failed to answer getBalance three times in a
 * minute. The toast said "Couldn't unlock your saved wallet connection",
 * which points at the signer. What this holds:
 *
 *   - nwc.js records why the last unlock failed (`lastFailure`): the signer
 *     never answering the decrypt, the decrypt failing, or the wallet not
 *     answering; a success, a connect and every teardown clear it, and an
 *     unlock that a sign-out overtook records nothing;
 *   - wallet.js hands it on as `nwcFailure`, only when the remembered wallet
 *     is that connection;
 *   - walletMessages.js turns it into the sentence, and both places in the
 *     widget that tell a member their remembered wallet did not open use it.
 *
 * nwc.js is the shipped source, copied beside stubs of its dependencies (the
 * arrangement test-wallet-signout.mjs uses), with a real timeout so the
 * signer's own timeout label is what gets classified. No network.
 */
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { rememberedWalletMessage } from '../login-widget/src/lib/walletMessages.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const LIB = join(ROOT, 'login-widget/src/lib')
const dir = mkdtempSync(join(tmpdir(), 'ob-walletmsg-'))

writeFileSync(join(dir, 'stub-sdk.js'), `
export class NWCClient {
  constructor() { this.closed = false; (globalThis.__clients ||= []).push(this) }
  getBalance() { return globalThis.__balance() }
  async getInfo() { return { alias: 'Stub wallet', methods: ['pay_invoice'] } }
  close() { this.closed = true }
}
`)
writeFileSync(join(dir, 'stub-nostr-tools.js'), `export const nip19 = { npubEncode: (pk) => 'npub_' + pk }\n`)
writeFileSync(join(dir, 'selfEncrypt.js'), `
export async function decryptFromSelf() { return globalThis.__decrypt() }
export async function encryptForSelf() { return 'ciphertext' }
`)
writeFileSync(join(dir, 'nwcStore.js'), `
export function loadEncrypted() { return globalThis.__blob || null }
export function saveEncrypted(b) { globalThis.__blob = b }
export function clearEncrypted() { globalThis.__blob = null }
`)
writeFileSync(join(dir, 'ndk.js'), `export function getNDK() { return { signer: {}, getUser: (o) => o } }\n`)
// The real withTimeout's behaviour (reject with the label), at 20 ms.
writeFileSync(join(dir, 'utils.js'), `
export function withTimeout(p, ms, label = 'timeout') {
  let t
  const timeout = new Promise((_, rej) => { t = setTimeout(() => rej(new Error(label)), 20) })
  return Promise.race([p, timeout]).finally(() => clearTimeout(t))
}
export function scrubSecrets(s) { return s }
`)
for (const f of ['paymentLookup.js', 'walletCaps.js']) writeFileSync(join(dir, f), readFileSync(join(LIB, f), 'utf8'))
writeFileSync(join(dir, 'nwc.js'), readFileSync(join(LIB, 'nwc.js'), 'utf8')
  .replace("from '@getalby/sdk'", "from './stub-sdk.js'")
  .replace("from 'nostr-tools'", "from './stub-nostr-tools.js'"))

const nwc = await import(pathToFileURL(join(dir, 'nwc.js')).href)

let passed = 0
async function test(label, fn) {
  try { await fn(); passed++; console.log(`ok ${label}`) } catch (e) { console.error(`FAIL ${label}`); throw e }
}

const URI = 'nostr+walletconnect://stub?relay=wss%3A%2F%2Fr&secret=00'
const USER = { pubkey: 'pk1', npub: 'npub_pk1' }
const never = () => new Promise(() => {})
function reset({ decrypt = async () => URI, balance = async () => ({ balance: 1000 }) } = {}) {
  nwc.lockOnLogout()
  globalThis.__clients = []
  globalThis.__blob = { ciphertext: 'ct', ownerNpub: 'npub_pk1' }
  globalThis.__decrypt = decrypt
  globalThis.__balance = balance
}
const failure = () => nwc.getStatus().lastFailure

console.log('\nnwc.js: why the saved connection did not open')
await test('a wallet that never answers getBalance is "unreachable" (the report\'s case)', async () => {
  reset({ balance: never })
  await assert.rejects(nwc.ensureReady(USER))
  assert.equal(failure(), 'unreachable')
})
await test('a wallet that answers getBalance with an error is "unreachable" too', async () => {
  reset({ balance: async () => { throw new Error('RESTRICTED') } })
  await assert.rejects(nwc.ensureReady(USER))
  assert.equal(failure(), 'unreachable')
})
await test('a signer that never answers the decrypt is "signer-timeout", read off its own timeout label', async () => {
  reset({ decrypt: never })
  await assert.rejects(nwc.ensureReady(USER))
  assert.equal(failure(), 'signer-timeout')
})
await test('a decrypt that fails outright is "locked"', async () => {
  reset({ decrypt: async () => { throw new Error('invalid MAC') } })
  await assert.rejects(nwc.ensureReady(USER))
  assert.equal(failure(), 'locked')
})
await test('a later success clears it', async () => {
  reset({ balance: never })
  await assert.rejects(nwc.ensureReady(USER))
  globalThis.__balance = async () => ({ balance: 1000 })
  assert.equal(await nwc.ensureReady(USER), true)
  assert.equal(nwc.getStatus().connected, true)
  nwc.lockOnLogout()
  assert.equal(failure(), null)
})
await test('a connect clears it', async () => {
  reset({ balance: never })
  await assert.rejects(nwc.ensureReady(USER))
  globalThis.__balance = async () => ({ balance: 1000 })
  await nwc.connect(URI, USER)
  nwc.lockOnLogout()
  assert.equal(failure(), null)
})
await test('a sign-out clears it', async () => {
  reset({ balance: never })
  await assert.rejects(nwc.ensureReady(USER))
  assert.equal(failure(), 'unreachable')
  nwc.lockOnLogout()
  assert.equal(failure(), null)
})
await test('an unlock a sign-out overtook records nothing', async () => {
  let fail
  reset({ balance: () => new Promise((_, rej) => { fail = rej }) })
  globalThis.__balance = () => new Promise((_, rej) => { fail = rej })
  // No timeout here: the wallet answers with an error after the sign-out.
  const p = nwc.ensureReady(USER).catch(() => {})
  await new Promise((r) => setTimeout(r, 5))
  nwc.lockOnLogout()
  fail?.(new Error('late'))
  await p
  assert.equal(failure(), null)
})

console.log('\nwalletMessages.js: the sentence')
const nwcStatus = (nwcFailure) => ({ remembered: true, rememberedKind: 'nwc', nwcFailure })
await test('a wallet that did not answer is told to check the wallet, not the signer', () => {
  const m = rememberedWalletMessage(nwcStatus('unreachable'))
  assert.equal(m, "Your wallet didn't answer. Check that it's online, then press Boost again.")
  assert.doesNotMatch(m, /unlock/i)
})
await test('a signer that did not answer is told to check the signer', () => {
  assert.match(rememberedWalletMessage(nwcStatus('signer-timeout')), /^Your signer didn't respond/)
})
await test('a failed decrypt, or no reason recorded, keeps the unlock wording', () => {
  assert.equal(rememberedWalletMessage(nwcStatus('locked')), "Couldn't unlock your saved wallet connection. Press Boost again.")
  assert.equal(rememberedWalletMessage(nwcStatus(null), 'try again'), "Couldn't unlock your saved wallet connection. Try again.")
})
await test('the starter wallet and an extension keep their own wording', () => {
  assert.match(rememberedWalletMessage({ rememberedKind: 'spark' }, 'try again'), /^Your starter wallet didn't open\..*then try again\.$/)
  assert.match(rememberedWalletMessage({ rememberedKind: 'webln' }), /^Your wallet extension didn't respond\..*then press Boost again\.$/)
})
await test('no message carries an em dash (site copy rule)', () => {
  for (const s of [nwcStatus('unreachable'), nwcStatus('signer-timeout'), nwcStatus('locked'), { rememberedKind: 'spark' }, { rememberedKind: 'webln' }]) {
    for (const r of ['press Boost again', 'try again']) assert.doesNotMatch(rememberedWalletMessage(s, r), /—/)
  }
})

console.log('\nthe widget uses it')
await test('wallet.js hands nwc.js\'s reason on only when the remembered wallet is that connection', () => {
  const src = readFileSync(join(LIB, 'wallet.js'), 'utf8')
  assert.match(src, /nwcFailure: nwcRemembered && !weblnRemembered \? \(nwcSnap\.lastFailure \|\| null\) : null/)
})
await test('both places in index.jsx that report a remembered wallet go through rememberedWalletMessage', () => {
  const src = readFileSync(join(ROOT, 'login-widget/src/index.jsx'), 'utf8')
  assert.equal((src.match(/rememberedWalletMessage\(status, '(press Boost again|try again)'\)/g) || []).length, 2)
  assert.doesNotMatch(src, /Couldn\\'t unlock your saved wallet/, 'no hand-written copy of the old line is left')
})

console.log(`\n${passed} passed`)

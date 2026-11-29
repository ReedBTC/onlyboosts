/**
 * A sign-out leaves no wallet connected, even one still unlocking.
 *
 * Run: node scripts/test-wallet-signout.mjs
 *
 * Reed, 2026-11-29: he signed out and his NWC wallet stayed connected. The
 * hole this pins: `nwc.ensureReady` (the page-load unlock) decrypts the saved
 * connection and then waits for the wallet's getBalance, seconds on a phone.
 * A sign-out in that window dropped the live client, and the unlock then
 * finished and put its own client back, under no one. Same for a connect in
 * flight, and for a disconnect.
 *
 * nwc.js is the shipped source, copied beside stubs of its dependencies (the
 * arrangement test-keysend-upgrade.mjs uses); the wallet answers when the
 * test says so. No network.
 */
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const LIB = join(ROOT, 'login-widget/src/lib')
const dir = mkdtempSync(join(tmpdir(), 'ob-signout-'))

writeFileSync(join(dir, 'stub-sdk.js'), `
export class NWCClient {
  constructor() { this.closed = false; (globalThis.__clients ||= []).push(this) }
  getBalance() { return globalThis.__balanceGate }
  async getInfo() { return { alias: 'Stub wallet', methods: ['pay_invoice'] } }
  close() { this.closed = true }
}
`)
writeFileSync(join(dir, 'stub-nostr-tools.js'), `export const nip19 = { npubEncode: (pk) => 'npub_' + pk }\n`)
writeFileSync(join(dir, 'selfEncrypt.js'), `
export async function decryptFromSelf() { return 'nostr+walletconnect://stub?relay=wss%3A%2F%2Fr&secret=00' }
export async function encryptForSelf() { return 'ciphertext' }
`)
writeFileSync(join(dir, 'nwcStore.js'), `
export function loadEncrypted() { return globalThis.__blob || null }
export function saveEncrypted(b) { globalThis.__blob = b }
export function clearEncrypted() { globalThis.__blob = null }
`)
writeFileSync(join(dir, 'ndk.js'), `export function getNDK() { return { signer: {}, getUser: (o) => o } }\n`)
writeFileSync(join(dir, 'utils.js'), `
export function withTimeout(p) { return p }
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

const USER = { pubkey: 'pk1', npub: 'npub_pk1' }
function gate() {
  let open
  globalThis.__balanceGate = new Promise((r) => { open = r })
  return () => open({ balance: 1000 })
}
const tick = () => new Promise((r) => setTimeout(r, 5))
function reset() {
  nwc.lockOnLogout()
  globalThis.__clients = []
  globalThis.__blob = { ciphertext: 'ct', ownerNpub: 'npub_pk1' }
}

await test('an unlock with nothing in its way connects (the control)', async () => {
  reset()
  const answer = gate()
  const p = nwc.ensureReady(USER)
  await tick()
  answer()
  assert.equal(await p, true)
  assert.equal(nwc.isReady(), true)
})

await test('a sign-out during the unlock leaves nothing connected', async () => {
  reset()
  const answer = gate()
  const p = nwc.ensureReady(USER)
  await tick()                // decrypted, waiting on the wallet
  nwc.lockOnLogout()          // the member signs out
  answer()                    // the wallet answers after
  assert.equal(await p, false)
  assert.equal(nwc.isReady(), false, 'the unlock must not put its client back')
  assert.equal(globalThis.__clients.at(-1).closed, true, 'and its socket is closed')
})

await test('a disconnect during the unlock leaves nothing connected', async () => {
  reset()
  const answer = gate()
  const p = nwc.ensureReady(USER)
  await tick()
  nwc.disconnect()
  answer()
  assert.equal(await p, false)
  assert.equal(nwc.isReady(), false)
})

await test('a sign-out during a connect leaves nothing connected', async () => {
  reset()
  globalThis.__blob = null
  const answer = gate()
  const p = nwc.connect('nostr+walletconnect://stub?relay=wss%3A%2F%2Fr&secret=00', USER)
  await tick()
  nwc.lockOnLogout()
  answer()
  await assert.rejects(p)
  assert.equal(nwc.isReady(), false)
  assert.equal(globalThis.__clients.at(-1).closed, true)
})

await test('the host signs the starter wallet out too, and before the NWC lock', () => {
  const src = readFileSync(join(ROOT, 'login-widget/src/index.jsx'), 'utf8')
  const logout = src.slice(src.indexOf('  logout() {'), src.indexOf('  logout() {') + 1600)
  assert.ok(logout.indexOf('starter.forgetDevice') > 0 && logout.indexOf('starter.forgetDevice') < logout.indexOf('wallet.lockOnLogout()'))
  assert.ok(logout.indexOf('wallet.lockOnLogout()') < logout.indexOf('setUser(null)'))
})

console.log(`\n${passed} passed`)

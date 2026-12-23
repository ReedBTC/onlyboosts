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
// The real withTimeout's behaviour (reject with the label), at 20 ms. Each
// wait it was asked for is recorded, so the test can read the bound nwc.js set.
writeFileSync(join(dir, 'utils.js'), `
export function withTimeout(p, ms, label = 'timeout') {
  ;(globalThis.__waits ||= []).push({ ms, label })
  if (globalThis.__noTimeout) return Promise.resolve(p)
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
await test('both places that report a remembered wallet go through rememberedWalletMessage', () => {
  const idx = readFileSync(join(ROOT, 'login-widget/src/index.jsx'), 'utf8')
  const modal = readFileSync(join(ROOT, 'login-widget/src/components/ExternalBoostModal.jsx'), 'utf8')
  assert.equal((idx.match(/rememberedWalletMessage\(status, 'try again'\)/g) || []).length, 1, 'the pay gate (zaps)')
  assert.equal((modal.match(/rememberedWalletMessage\(status, 'press Boost again'\)/g) || []).length, 1, 'the boost modal')
  for (const src of [idx, modal]) assert.doesNotMatch(src, /Couldn\\'t unlock your saved wallet/, 'no hand-written copy of the old line is left')
})

console.log('\nthe boost modal: a saved wallet that did not answer is not a dead end (2026-12-23)')
const IDX = readFileSync(join(ROOT, 'login-widget/src/index.jsx'), 'utf8')
const MODAL = readFileSync(join(ROOT, 'login-widget/src/components/ExternalBoostModal.jsx'), 'utf8')
function body(src, head) {
  const at = src.indexOf(head)
  assert.ok(at >= 0, `found ${head}`)
  let depth = 0
  for (let i = src.indexOf('{', at); i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) return src.slice(at, i + 1)
  }
  throw new Error(`no end to ${head}`)
}
await test('requestWalletForBoost leaves a remembered wallet to the modal: no toast, false back', () => {
  const fn = body(IDX, 'async requestWalletForBoost()')
  assert.doesNotMatch(fn, /pushToast/)
  assert.match(fn, /if \(wallet\.getStatus\(\)\.remembered\) return false\n\s*api\.openWalletConnect\(\)/)
})
await test('the modal is handed the connect modal as onConnectWallet', () => {
  assert.match(IDX, /onRequestWallet=\{\(\) => api\.requestWalletForBoost\(\)\}\s*onConnectWallet=\{\(\) => api\.openWalletConnect\(\)\}/)
  assert.match(MODAL, /export default function ExternalBoostModal\(\{[^}]*\bonConnectWallet\b/)
})
await test('a press records the reason only when the wallet is remembered and still not ready', () => {
  const fn = body(MODAL, 'async function handleBoost()')
  assert.match(fn, /setWalletStalled\(''\)/, 'each press starts clean')
  assert.match(fn, /ready = await onRequestWallet\?\.\(\)/)
  assert.match(fn, /if \(!ready && !wallet\.isReady\(\)\) \{\s*const status = wallet\.getStatus\(\)\s*if \(status\.remembered\) setWalletStalled\(rememberedWalletMessage\(status, 'press Boost again'\)\)/)
  // The resume is still the one effect: the press adds no second startPay.
  assert.equal((fn.match(/startPay\(/g) || []).length, 1)
})
await test('the reason shows above Boost with "Connect a different wallet", and the waiting line steps aside', () => {
  const block = MODAL.slice(MODAL.indexOf('{walletStalled && !walletStatus.connected && ('))
  assert.ok(MODAL.includes('{walletStalled && !walletStatus.connected && ('), 'the stalled block')
  const end = block.indexOf('</div>')
  const jsx = block.slice(0, end)
  assert.match(jsx, /\{walletStalled\}<ReportLink message=\{walletStalled\}/)
  assert.match(jsx, /onClick=\{\(\) => onConnectWallet\?\.\(\)\}[\s\S]*Connect a different wallet/)
  // What the resume makes true: a wallet connected from here pays with no second press.
  assert.match(jsx, /Connect a different wallet\s*<\/button>\{' '\}and this boost sends itself\./)
  assert.ok(MODAL.indexOf('{walletStalled && !walletStatus.connected && (') < MODAL.indexOf('<button onClick={handleBoost}'), 'above the Boost button')
  assert.match(MODAL, /\{!walletStatus\.connected && !walletStalled && \(awaitingWallet \|\| !walletStatus\.remembered\) && \(/)
})
await test('the state is declared above every read of it (no linter here)', () => {
  const decl = MODAL.indexOf("const [walletStalled, setWalletStalled] = useState('')")
  assert.ok(decl > 0)
  const firstRead = MODAL.search(/[^\w.]walletStalled[^\w,]/)
  const firstSet = MODAL.indexOf('setWalletStalled(')
  assert.ok(firstRead > decl && firstSet > decl, 'declared first')
})

await test('choosing the starter wallet over a remembered one that did not open forgets it', () => {
  const C = readFileSync(join(ROOT, 'login-widget/src/components/WalletConnectModal.jsx'), 'utf8')
  const fn = body(C, 'async function chooseStarter()')
  assert.match(fn, /const wasConnected = wallet\.getStatus\(\)\.connected\s*if \(wasConnected\) wallet\.disconnect\(user\)\s*await starter\.activate\(user\.pubkey\)\s*if \(!wasConnected\) wallet\.forgetRemembered\(user\)/, 'forgotten only after the starter wallet opened')
  const W = readFileSync(join(LIB, 'wallet.js'), 'utf8')
  const forget = body(W, 'export function forgetRemembered(currentUser)')
  assert.doesNotMatch(forget, /starter\.|retire/, 'never the starter wallet: retiring signs')
  assert.match(forget, /nwcSnap\.ownerNpub === currentUser\.npub\) \{\s*nwc\.disconnect\(\)/, 'only this user\'s saved connection')
  assert.match(forget, /webln\.hasStoredFlag\(currentUser\.pubkey\)\) \{\s*webln\.disconnect\(currentUser\.pubkey\)/)
  // (body() would stop at disconnect's destructured options, so read up to forgetRemembered.)
  const disc = W.slice(W.indexOf('export function disconnect(currentUser'), W.indexOf('export function forgetRemembered'))
  assert.match(disc, /retireStarterFor\(currentUser\?\.pubkey\)\s*return\s*\}\s*forgetRemembered\(currentUser\)\s*\}/, 'disconnect keeps its cleanup, after the starter branch, through it')
})

await test('a connect supersedes an unlock still waiting: the late answer does not replace the new wallet', async () => {
  reset()
  let answerLate
  const calls = []
  globalThis.__balance = () => {
    calls.push(calls.length)
    // The unlock's wallet answers only when told; the new wallet at once.
    return calls.length === 1 ? new Promise((r) => { answerLate = () => r({ balance: 1 }) }) : Promise.resolve({ balance: 2 })
  }
  // No 20 ms timeout for this one: the slow wallet does answer, just late.
  const realTimeout = globalThis.__noTimeout
  globalThis.__noTimeout = true
  const unlock = nwc.ensureReady(USER)
  await new Promise((r) => setTimeout(r, 1))
  await nwc.connect(URI, USER)
  const connected = globalThis.__clients[globalThis.__clients.length - 1]
  answerLate()
  assert.equal(await unlock, false, 'the late unlock keeps nothing')
  assert.equal(globalThis.__clients[0].closed, true, 'and closes its client')
  assert.equal(connected.closed, false, 'the wallet connected meanwhile stays')
  assert.equal(nwc.getStatus().connected, true)
  globalThis.__noTimeout = realTimeout
  nwc.lockOnLogout()
})

console.log('\nnwc.js: a saved connection gets as long to answer as a new one')
await test('the unlock waits WALLET_ANSWER_MS (12 s) on getBalance, the same as a first connect', async () => {
  assert.equal(nwc.WALLET_ANSWER_MS, 12000)
  reset({ balance: never })
  globalThis.__waits = []
  await assert.rejects(nwc.ensureReady(USER))
  const unlock = globalThis.__waits.find((w) => w.label === 'wallet-unreachable')
  assert.equal(unlock?.ms, nwc.WALLET_ANSWER_MS)
  reset({ balance: never })
  globalThis.__waits = []
  await assert.rejects(nwc.connect(URI, USER))
  const connect = globalThis.__waits.find((w) => /didn.t respond within/i.test(w.label))
  assert.equal(connect?.ms, nwc.WALLET_ANSWER_MS)
  nwc.lockOnLogout()
})

console.log(`\n${passed} passed`)

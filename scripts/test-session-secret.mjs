// The signer session at rest (2026-10-29): the NIP-46 client secret's
// wrapped copy, and the boot path that no longer opens the login modal.
//
//   node scripts/test-session-secret.mjs
//
// The codec (`wrapSecret` / `unwrapSecret` in login-widget/src/lib/
// secretAtRest.js) is run for real under Node's WebCrypto with a generated
// AES-GCM key: a round trip, the blob carrying no trace of the secret, a
// tampered blob and another key both answering null, a malformed secret
// refused. The browser side (IndexedDB for the key, localStorage for the
// blob) has no Node stand-in, so it and the wiring are held by text scan:
// saveSession stores the copy, clearSession drops it, restoreSession falls
// back to it when the tab's copy is gone, the built widget carries the
// storage keys, and the page-load restore's 'permanent' branch passes
// `openLogin: false` and never calls setLoginOpen(true) itself.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(path.join(root, p), 'utf8')
const { wrapSecret, unwrapSecret } = await import(path.join(root, 'login-widget/src/lib/secretAtRest.js'))

let n = 0
function test(name, fn) { return Promise.resolve().then(fn).then(() => { n++; console.log('ok', name) }) }

const subtle = globalThis.crypto.subtle
const newKey = () => subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
const secret = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('')

await test('the codec: a secret round-trips under its key', async () => {
  const key = await newKey()
  const blob = await wrapSecret(secret, key)
  assert.equal(blob.v, 1)
  assert.equal(typeof blob.iv, 'string')
  assert.equal(typeof blob.ct, 'string')
  assert.equal(await unwrapSecret(blob, key), secret)
  // Uppercase in, lowercase out: the key's bytes are what is stored.
  assert.equal(await unwrapSecret(await wrapSecret(secret.toUpperCase(), key), key), secret)
})

await test('the codec: the blob carries no trace of the secret, and two wraps differ', async () => {
  const key = await newKey()
  const a = await wrapSecret(secret, key)
  const b = await wrapSecret(secret, key)
  const text = JSON.stringify(a)
  assert.ok(!text.includes(secret))
  assert.ok(!text.includes(secret.slice(0, 16)))
  assert.notEqual(a.iv, b.iv)
  assert.notEqual(a.ct, b.ct)
})

await test('the codec: a tampered blob, another key, and a foreign shape all answer null', async () => {
  const key = await newKey()
  const other = await newKey()
  const blob = await wrapSecret(secret, key)
  const ct = Buffer.from(blob.ct, 'base64')
  ct[0] ^= 0x01
  assert.equal(await unwrapSecret({ ...blob, ct: ct.toString('base64') }, key), null)
  assert.equal(await unwrapSecret(blob, other), null)
  assert.equal(await unwrapSecret({ ...blob, v: 2 }, key), null)
  assert.equal(await unwrapSecret(null, key), null)
  assert.equal(await unwrapSecret({ v: 1, iv: 'not base64!', ct: blob.ct }, key), null)
})

await test('the codec: only a 64-hex secret is wrapped', async () => {
  const key = await newKey()
  await assert.rejects(wrapSecret('abc', key))
  await assert.rejects(wrapSecret(secret + '00', key))
  await assert.rejects(wrapSecret('', key))
  await assert.rejects(wrapSecret(null, key))
})

await test('the module imports nothing and touches no global at import time', () => {
  const raw = read('login-widget/src/lib/secretAtRest.js')
  assert.ok(!/^\s*import\s/m.test(raw), 'secretAtRest.js must import nothing')
  // Every reference to the two browser stores is inside a function body
  // (comments off first: the header names both stores in prose).
  const src = raw.replace(/\/\*[^]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  for (const g of ['indexedDB', 'localStorage']) {
    for (const m of src.matchAll(new RegExp(`\\b${g}\\b`, 'g'))) {
      const before = src.slice(0, m.index)
      const depth = (before.match(/\{/g) || []).length - (before.match(/\}/g) || []).length
      assert.ok(depth > 0, `${g} referenced at top level`)
    }
  }
})

await test('the session wiring: save stores the copy, clear drops it, restore falls back to it', () => {
  const src = read('login-widget/src/lib/sessionPersistence.js')
  assert.match(src, /import \{ storeSecret, readSecret, dropSecret \} from '\.\/secretAtRest\.js'/)
  const save = src.slice(src.indexOf('export function saveSession'), src.indexOf('export function loadSession'))
  assert.match(save, /storeSecret\(clientSecret\)/)
  const clear = src.slice(src.indexOf('export function clearSession'), src.indexOf('export function saveProfile'))
  assert.match(clear, /dropSecret\(\)/)
  const nip46 = src.slice(src.indexOf("if (record.method === 'nip46') {"), src.indexOf("return { kind: 'permanent' }\n}"))
  assert.match(nip46, /clientSecret = await readSecret\(\)/)
  // The fallback runs only when the tab's copy is missing, and a missing
  // at-rest copy is still 'permanent'.
  assert.match(nip46, /if \(!isHex64\(clientSecret\)\) \{\s*\n[^]*?clientSecret = await readSecret\(\)\s*\n\s*if \(!isHex64\(clientSecret\)\) return \{ kind: 'permanent' \}/)
  // sessionStorage is re-seeded from it.
  assert.match(nip46, /sessionStorage\.setItem\(NIP46_SECRET_KEY, clientSecret\)/)
})

await test('the boot path signs out quietly; the modal opens behind a tap only', () => {
  const src = read('login-widget/src/index.jsx')
  const fn = src.slice(src.indexOf('function forceLogoutWithMessage('), src.indexOf('function ensureRealRestore'))
  assert.match(fn, /function forceLogoutWithMessage\(message, \{ openLogin = true \} = \{\}\)/)
  assert.match(fn, /if \(openLogin\) setLoginOpen\(true\)/)
  assert.ok(!/^\s*setLoginOpen\(true\)/m.test(fn), 'the modal must be behind the flag')
  const boot = src.slice(src.indexOf('Kick off async session restore'), src.indexOf('getUser() {'))
  assert.match(boot, /forceLogoutWithMessage\([^)]*\{ openLogin: false \}\)/)
  assert.ok(!boot.includes('setLoginOpen(true)'), 'the boot path must not open the login modal')
  // The gesture-backed callers still open it.
  const demand = src.slice(src.indexOf('function ensureRealRestore'), src.indexOf('function ensureSignerVerified'))
  assert.match(demand, /forceLogoutWithMessage\('[^']+'\)/)
  assert.ok(!demand.includes('openLogin: false'))
})

await test('a restore that keeps failing stops: two tries a press, then a toast; another kind of session is signed out', async () => {
  // The shipped ensureRealRestore and pending-action queue, run against
  // stubs. A press queues its action and asks for a restore; a transient
  // restore drains the queue, and the drained action, still on the stub,
  // queues itself again. Without a stop that cycles until a reload
  // (Coordinator's review, 2026-11-29).
  const src = read('login-widget/src/index.jsx')
  const cut = (a, b) => { const i = src.indexOf(a); const j = src.indexOf(b, i); assert.ok(i >= 0 && j > i, `slice ${a}`); return src.slice(i, j) }
  const code = [
    cut('const MAX_STUB_RESTORE_ATTEMPTS', '// One-shot signer verification'),
    cut('const pendingActions = []', '// ── Standalone login prompt'),
    cut('function ensureRealRestore()', '// Lazy account-change check'),
  ].join('\n')
  // The transient branch is what runs, not the .catch beside it: a throw from
  // anything unstubbed would also drain there and pass for the real path.
  const caught = '.catch(() => {\n      if (token.cancelled) return\n      drainAfterTransient(saved)'
  assert.equal(code.split(caught).length, 2, 'one .catch to watch')
  const watched = code.replace(caught, '.catch(() => {\n      env.caught++\n      if (token.cancelled) return\n      drainAfterTransient(saved)')
  const run = async (method) => {
    const seen = { restores: 0, toasts: [], forced: [] }
    const make = new Function('env', `
      const { loadSession, restoreSession, pushToast, forceLogoutWithMessage } = env
      const isStubUser = (u) => !!u?.stub
      const setUser = () => {}, republishLocalAccount = () => {}
      const wallet = { prewarm: async () => {} }
      const LOST_ACCOUNT_MESSAGE = 'lost'
      let activeRestore = null, signerVerified = false
      let currentUser = { stub: true }
      ${watched}
      return { ensureRealRestore, setPendingAction, queued: () => pendingActions.length }
    `)
    const env = {
      caught: 0,
      loadSession: () => ({ method }),
      restoreSession: async () => { seen.restores++; return { kind: 'transient' } },
      pushToast: (t) => seen.toasts.push(t),
      forceLogoutWithMessage: (m) => seen.forced.push(m),
    }
    const host = make(env)
    const press = () => { host.setPendingAction(press); host.ensureRealRestore() }
    const settle = () => new Promise((r) => setTimeout(r, 60))
    press(); await settle()
    const first = { ...seen, toasts: [...seen.toasts], forced: [...seen.forced], queued: host.queued() }
    press(); await settle()
    assert.equal(env.caught, 0, 'no restore went through the .catch')
    return { first, second: { ...seen, queued: host.queued() } }
  }

  const local = await run('local')
  assert.equal(local.first.restores, 2, 'an account created here: two tries for the press, not a loop')
  assert.equal(local.first.forced.length, 0, 'and never signed out for it')
  assert.equal(local.first.toasts.length, 1, 'the member is told')
  assert.match(local.first.toasts[0].message, /reload/i)
  assert.equal(local.first.queued, 0, 'the queued action is dropped')
  assert.equal(local.second.restores, 4, 'the next press gets two tries again')
  assert.equal(local.second.toasts.length, 2)

  const nip07 = await run('nip07')
  assert.equal(nip07.first.restores, 2, 'any other session: two tries')
  assert.equal(nip07.first.forced.length, 1, 'then signed out, as before')
  assert.equal(nip07.first.toasts.length, 0)
})

await test('the built widget carries the at-rest copy', () => {
  const built = read('assets/widgets/login-widget.js')
  assert.ok(built.includes('lb_nostr_nip46_secret_v1'), 'blob key in the bundle')
  assert.ok(built.includes('lb_keys'), 'key database in the bundle')
  assert.ok(built.includes('Use Sign in at the top when you need it.'), 'the quiet sign-out toast')
  assert.ok(!built.includes('Saved session was invalid'), 'the old boot-path message is gone')
})

console.log(`\n${n} passed`)

#!/usr/bin/env node
// The account settings that follow the account (`assets/js/account-settings.js`):
// the NIP-78 event's plaintext both ways, newest-wins, applying a remote copy
// through the nav's own toggle, and the pull/push cycle over SCRIPTED relays
// with a real key, a stand-in codec and a fake localStorage. The shipped
// module is imported with its absolute imports repointed. Nothing here
// touches the network or a real signer.
//
// node scripts/test-account-settings.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent } from '../login-widget/node_modules/nostr-tools/lib/esm/index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const NT = pathToFileURL(path.join(root, 'login-widget/node_modules/nostr-tools/lib/esm/index.js')).href
const dataUrl = (src) => 'data:text/javascript;base64,' + Buffer.from(src, 'utf8').toString('base64')
const MERGE_URL = pathToFileURL(path.join(root, 'assets/js/favorites-merge.js')).href
const READ_URL = dataUrl(readFileSync(path.join(root, 'assets/js/favorites-read.js'), 'utf8')
  .replace(/from '\/assets\/widgets\/nostr-tools\.js[^']*'/, `from '${NT}'`)
  .replace(/from '\/assets\/js\/favorites-merge\.js[^']*'/, `from '${MERGE_URL}'`))
const SYNC_URL = dataUrl(readFileSync(path.join(root, 'assets/js/favorites-sync.js'), 'utf8')
  .replace(/from '\/assets\/js\/favorites-read\.js[^']*'/, `from '${READ_URL}'`)
  .replace(/from '\/assets\/js\/favorites-merge\.js[^']*'/, `from '${MERGE_URL}'`))
const src = readFileSync(path.join(root, 'assets/js/account-settings.js'), 'utf8')
assert.match(src, /from '\/assets\/js\/favorites-read\.js\?v=ob-v\d+'/)
const AMOUNTS_URL = pathToFileURL(path.join(root, 'assets/js/boost-amounts.js')).href
const BA = await import(AMOUNTS_URL)
const A = await import(dataUrl(src
  .replace(/from '\/assets\/js\/boost-amounts\.js[^']*'/, `from '${AMOUNTS_URL}'`)
  .replace(/from '\/assets\/js\/favorites-read\.js[^']*'/, `from '${READ_URL}'`)
  .replace(/from '\/assets\/js\/favorites-sync\.js[^']*'/, `from '${SYNC_URL}'`)
  .replace(/from '\/assets\/js\/follow-set\.js[^']*'/, "from 'data:text/javascript,export const getSessionPubkey=()=>null'")))

let failures = 0
const check = async (name, fn) => {
  try { await fn(); console.log(`ok   ${name}`) }
  catch (e) { failures++; console.log(`FAIL ${name}\n     ${String(e.stack ?? e.message).split('\n').slice(0, 2).join(' / ')}`) }
}

const sk = generateSecretKey()
const pk = getPublicKey(sk)
const sign = async (t) => finalizeEvent({ ...t }, sk)
// The stand-in codec (TEST ONLY): reversible, not encryption. Shaped as
// a NIP-44 v2 payload (version byte 2, a 32-byte nonce, at least 99 bytes)
// because the writers refuse anything else before signing (2026-12-12).
const seal = (text) => {
  const body = Buffer.from(JSON.stringify(text), 'utf8')
  return Buffer.concat([Buffer.from([2]), Buffer.alloc(32), body, Buffer.alloc(Math.max(0, 66 - body.length), 0x20)]).toString('base64')
}
const encrypt = async (text) => seal(text)
const decrypt = async (ct) => {
  if (typeof ct !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(ct)) throw new Error('not ours')
  const b = Buffer.from(ct, 'base64')
  if (b[0] !== 2 || b.length < 99) throw new Error('not ours')
  return JSON.parse(b.subarray(33).toString('utf8'))
}
const makeStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) } }

class FakeRelay {
  constructor(delay = 0) { this.held = []; this.published = []; this.delay = delay }
  hold(ev) { this.held.push(ev) }
  socket() {
    const relay = this; const h = {}
    const ws = {
      closed: false,
      addEventListener(k, fn) { (h[k] ??= []).push(fn) },
      emit(k, a) { for (const fn of h[k] ?? []) fn(a) },
      send(s) {
        const msg = JSON.parse(s)
        if (msg[0] === 'REQ') {
          const [, sub, f] = msg
          for (const ev of relay.held) {
            if (!(f.kinds ?? []).includes(ev.kind) || !(f.authors ?? []).includes(ev.pubkey)) continue
            if (f['#d'] && !ev.tags.some((t) => t[0] === 'd' && f['#d'].includes(t[1]))) continue
            q(() => ws.emit('message', { data: JSON.stringify(['EVENT', sub, ev]) }))
          }
          q(() => ws.emit('message', { data: JSON.stringify(['EOSE', sub]) }))
        } else if (msg[0] === 'EVENT') {
          relay.published.push(msg[1]); relay.held.push(msg[1])
          q(() => ws.emit('message', { data: JSON.stringify(['OK', msg[1].id, true, '']) }))
        }
      },
      close() { this.closed = true },
    }
    const q = (fn) => setTimeout(() => { if (!ws.closed) fn() }, relay.delay)
    setTimeout(() => ws.emit('open', {}), 0)
    return ws
  }
}
const world = () => { const relays = { 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay() }; return { relays, connect: (u) => relays[u].socket() } }
const deps = (w, store, extra = {}) => ({ pubkey: pk, sign, encrypt, decrypt, store, connect: w.connect, verify: verifyEvent, readRelays: ['wss://a', 'wss://b'], publishRelays: ['wss://a', 'wss://b'], readTimeoutMs: 80, publishTimeoutMs: 80, ...extra })

// ---- a stub document for applySettings
const doc = () => {
  const html = { attrs: {}, getAttribute(k) { return this.attrs[k] ?? null }, setAttribute(k, v) { this.attrs[k] = v }, removeAttribute(k) { delete this.attrs[k] } }
  const toggle = { clicks: 0, click() { this.clicks++; if (html.attrs['data-theme'] === 'dark') delete html.attrs['data-theme']; else html.attrs['data-theme'] = 'dark' } }
  const events = []
  return { documentElement: html, querySelector: (sel) => (sel === '.nav-theme-toggle' ? toggle : null), toggle, events, dispatchEvent: (e) => { events.push(e); return true } }
}

await check('the plaintext carries only known fields with valid values, both ways', () => {
  assert.equal(A.serializeSettings({ theme: 'dark', favoritesMode: 'private', updatedAt: 1700000000.7 }), '{"theme":"dark","favoritesMode":"private","updatedAt":1700000000}')
  assert.equal(A.serializeSettings({ theme: 'blue', favoritesMode: 'off', updatedAt: NaN }), '{"updatedAt":0}')
  assert.deepEqual(A.parseSettings('{"theme":"light","favoritesMode":"public","updatedAt":5,"railPref":"x"}'), { theme: 'light', favoritesMode: 'public', boostAmounts: null, updatedAt: 5 })
  assert.deepEqual(A.parseSettings('{"theme":"neon"}'), { theme: null, favoritesMode: null, boostAmounts: null, updatedAt: 0 })
  assert.deepEqual(A.parseSettings('{"boostAmounts":[2100,100,100],"updatedAt":1}').boostAmounts, [100, 2100], 'canonical: distinct, ascending')
  assert.equal(A.parseSettings('{"boostAmounts":[100,20]}').boostAmounts, null, 'one bad amount spoils the list')
  assert.equal(A.serializeSettings({ boostAmounts: [6969, 420], updatedAt: 3 }), '{"boostAmounts":[420,6969],"updatedAt":3}')
  assert.equal(A.serializeSettings({ boostAmounts: [1, 2], updatedAt: 3 }), '{"updatedAt":3}')
  assert.equal(A.parseSettings('[1]'), null)
  assert.equal(A.parseSettings('not json'), null)
})

await check('newest wins; a tie keeps the device\'s own; nothing remote applies nothing', () => {
  assert.equal(A.remoteWins({ updatedAt: 10 }, { updatedAt: 11 }), true)
  assert.equal(A.remoteWins({ updatedAt: 10 }, { updatedAt: 10 }), false)
  assert.equal(A.remoteWins({ updatedAt: 10 }, { updatedAt: 9 }), false)
  assert.equal(A.remoteWins({ updatedAt: 0 }, null), false)
})

await check('applySettings sets the theme only when it differs, directly (no event that would push it back), and stores the favorites choice', () => {
  const d = doc(); const store = makeStore()
  const c1 = A.applySettings({ theme: 'dark', favoritesMode: 'private', updatedAt: 7 }, { store, pubkey: pk, doc: d })
  assert.deepEqual(c1, { theme: 'dark', favoritesMode: 'private' })
  assert.equal(d.toggle.clicks, 0, 'no button is pressed (the nav button is gone since 2026-12-23)')
  assert.equal(d.documentElement.getAttribute('data-theme'), 'dark')
  assert.equal(store.getItem('ob-theme'), 'dark', 'a copy\'s theme is a choice on this device')
  assert.equal(store.getItem('ob-fav-mode:' + pk), 'private')
  assert.equal(store.getItem('ob-settings-ts:' + pk), '7')
  const c2 = A.applySettings({ theme: 'dark', favoritesMode: 'private', updatedAt: 8 }, { store, pubkey: pk, doc: d })
  assert.deepEqual(c2, {}, 'already there: no write')
  assert.equal(d.toggle.clicks, 0)
  assert.deepEqual(d.events.map((e) => e.type), ['ob:theme-applied'], 'one ob:theme-applied for the footer, never ob:theme-change')
})

await check('a device on Device that is already dark takes the account\'s Dark as its choice (the Coordinator, 2026-12-24)', () => {
  const d = doc(); const store = makeStore()
  d.documentElement.setAttribute('data-theme', 'dark') // the device's own dark, nothing stored
  assert.equal(store.getItem('ob-theme'), null)
  const c = A.applySettings({ theme: 'dark', updatedAt: 7 }, { store, pubkey: pk, doc: d })
  assert.deepEqual(c, { theme: 'dark' })
  assert.equal(store.getItem('ob-theme'), 'dark', 'stored, so sunrise does not turn it light')
  const light = makeStore()
  const c2 = A.applySettings({ theme: 'light', updatedAt: 7 }, { store: light, pubkey: pk, doc: doc() })
  assert.deepEqual(c2, { theme: 'light' }, 'a light device on Device takes Light too')
  assert.equal(light.getItem('ob-theme'), 'light')
})

await check('push: an encrypted kind-30078 under d=onlyboosts:settings lands on the relays, signed by the member', async () => {
  const w = world(); const store = makeStore()
  store.setItem('ob-theme', 'dark'); store.setItem('ob-fav-mode:' + pk, 'public'); store.setItem('ob-settings-ts:' + pk, '1234')
  const r = await A.pushSettings(deps(w, store, { now: () => 1000_000 }))
  assert.equal(r.landed, true)
  const ev = w.relays['wss://a'].published[0]
  assert.equal(verifyEvent(ev), true)
  assert.equal(ev.kind, 30078)
  assert.deepEqual(ev.tags, [['d', 'onlyboosts:settings']])
  assert.ok(!ev.content.includes('dark'), 'sealed by the codec, never plaintext')
  assert.deepEqual(JSON.parse(await decrypt(ev.content)), { theme: 'dark', favoritesMode: 'public', updatedAt: 1234 })
})

await check('push: nothing to say, no NIP-44, or a signer under another key publishes nothing', async () => {
  const w = world()
  assert.equal(await A.pushSettings(deps(w, makeStore())), null, 'no settings at all')
  const store = makeStore(); store.setItem('ob-theme', 'dark')
  assert.equal(await A.pushSettings(deps(w, store, { encrypt: null })), null)
  assert.equal(await A.pushSettings(deps(w, store, { sign: async (t) => finalizeEvent({ ...t }, generateSecretKey()) })), null)
  assert.equal(w.relays['wss://a'].published.length, 0)
})

await check('pull: the newest copy is decrypted and parsed; another d, another author or no NIP-44 is null', async () => {
  const w = world()
  const mine = finalizeEvent({ kind: 30078, created_at: 100, tags: [['d', 'onlyboosts:settings']], content: await encrypt('{"theme":"light","updatedAt":50}') }, sk)
  const newer = finalizeEvent({ kind: 30078, created_at: 200, tags: [['d', 'onlyboosts:settings']], content: await encrypt('{"theme":"dark","favoritesMode":"private","updatedAt":60}') }, sk)
  const other = finalizeEvent({ kind: 30078, created_at: 300, tags: [['d', 'boostmebitch:settings']], content: await encrypt('{"theme":"light","updatedAt":999}') }, sk)
  const foreign = finalizeEvent({ kind: 30078, created_at: 400, tags: [['d', 'onlyboosts:settings']], content: await encrypt('{"theme":"light","updatedAt":999}') }, generateSecretKey())
  for (const ev of [mine, newer, other, foreign]) { w.relays['wss://a'].hold(ev); w.relays['wss://b'].hold(ev) }
  const r = await A.pullSettings(deps(w, makeStore()))
  assert.deepEqual(r, { theme: 'dark', favoritesMode: 'private', boostAmounts: null, updatedAt: 60 })
  assert.equal(await A.pullSettings(deps(w, makeStore(), { decrypt: null })), null)
})

await check('round trip: what one device pushes, another device pulls and applies', async () => {
  const w = world()
  const laptop = makeStore(); laptop.setItem('ob-theme', 'dark'); laptop.setItem('ob-fav-mode:' + pk, 'private'); laptop.setItem('ob-settings-ts:' + pk, '5000')
  await A.pushSettings(deps(w, laptop, { now: () => 5000_000 }))
  const phone = makeStore(); const d = doc()
  const remote = await A.pullSettings(deps(w, phone))
  assert.equal(A.remoteWins(A.localSettings(phone, pk), remote), true)
  const changed = A.applySettings(remote, { store: phone, pubkey: pk, doc: d })
  assert.deepEqual(changed, { theme: 'dark', favoritesMode: 'private' })
  assert.equal(d.documentElement.getAttribute('data-theme'), 'dark')
  // and a phone that flipped LATER is not undone by the laptop's older copy
  const phone2 = makeStore(); phone2.setItem('ob-theme', 'light'); phone2.setItem('ob-settings-ts:' + pk, '6000')
  assert.equal(A.remoteWins(A.localSettings(phone2, pk), remote), false)
})

await check('the controller wires it: restore on login, push on the theme toggle and on a mode choice', () => {
  const ui = readFileSync(path.join(root, 'assets/js/favorites-ui.js'), 'utf8')
  assert.match(ui, /initAccountSettings\(\)/)
  assert.equal((ui.match(/noteSettingsChange\('favoritesMode'\)/g) || []).length, 3, 'the first-favorite choice and the public-list-with-private-favorites choice (both in syncWithMode, behind the heart, the OPML import and a waiting press) and setMode each note a change, by name')
  assert.equal((ui.match(/noteSettingsChange\(\)/g) || []).length, 0, 'an unnamed change would claim every key')
  assert.match(ui, /async function syncWithMode\(change, base\) \{[\s\S]*?saveMode\(window\.localStorage, base\.pubkey, mode\)\s*noteSettingsChange\('favoritesMode'\)/, 'the question is asked in one place')
  for (const caller of ['const r = await syncWithMode(changes.length === 1 ? changes[0] : changes, base)', 'const r = await syncWithMode(changes, baseDeps(deps))']) assert.ok(ui.includes(caller), caller)
  assert.match(src, /window\.addEventListener\('lb:session-change', \(\) => \{ restoreSettings\(\) \}\)/)
  assert.match(src, /document\.addEventListener\('ob:theme-change', \(\) => noteSettingsChange\('theme'\)\)/, 'a choice in the menu is noted through nav.js\'s event')
  assert.doesNotMatch(src, /OBTheme\.set\(/, 'applying a copy never goes through OBTheme.set, whose event would push it back')
  assert.match(src, /window\.addEventListener\(BOOST_AMOUNTS_EVENT, \(\) => noteSettingsChange\('boostAmounts', \{ immediate: true \}\)\)/)
  assert.doesNotMatch(src.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n'), /nip04/i)
})

// The Coordinator's predeploy check, 2026-12-10: the widget-lockdown branch
// refused kind 30078 outright and opened only favorites-shaped plaintext, and
// both errors were swallowed, so settings silently stopped following the
// account. This runs push and pull through the widget's own gates
// (login-widget/src/lib/siteApi.js) wrapped around the codec, as the widget's
// signEvent and decryptOwnSettings do, rather than through stubs.
const SA = await import('../login-widget/src/lib/siteApi.js')
const gated = (over = {}) => ({
  sign: async (t) => { SA.checkSiteSignTemplate(t); return sign(t) },
  decrypt: null,
  decryptSettings: async (ev) => {
    if (!SA.isOwnSettingsEvent(ev, pk)) throw new Error('Not the settings event')
    const text = await decrypt(ev.content)
    if (!SA.isOwnSettingsPlaintext(text)) throw new Error('Not settings this page can open')
    return text
  },
  ...over,
})
await check('through the widget\'s real gates: settings push, and pull back on another device', async () => {
  const w = world(); const store = makeStore()
  store.setItem('ob-theme', 'dark'); store.setItem('ob-fav-mode:' + pk, 'private'); store.setItem('ob-settings-ts:' + pk, '777')
  const r = await A.pushSettings(deps(w, store, gated({ now: () => 777_000 })))
  assert.equal(r?.landed, true, 'the settings 30078 passes checkSiteSignTemplate')
  const pulled = await A.pullSettings(deps(w, makeStore(), gated()))
  assert.deepEqual(pulled, { theme: 'dark', favoritesMode: 'private', boostAmounts: null, updatedAt: 777 }, 'and decryptOwnSettings opens it')
})
await check('the gates still refuse the wallet backup\'s 30078 and anything but settings', async () => {
  assert.throws(() => SA.checkSiteSignTemplate({ kind: 30078, tags: [['d', 'boostmebitch:nwc']], content: 'x' }), /kind 30078/)
  assert.throws(() => SA.checkSiteSignTemplate({ kind: 30078, tags: [['d', 'onlyboosts:settings'], ['d', 'other']], content: 'x' }), /kind 30078/)
  assert.throws(() => SA.checkSiteSignTemplate({ kind: 30078, tags: [], content: 'x' }), /kind 30078/)
  assert.equal(SA.isOwnSettingsPlaintext('nostr+walletconnect://abc?secret=def'), false)
  assert.equal(SA.isOwnSettingsPlaintext('{"nwc":"nostr+walletconnect://abc"}'), false)
  assert.equal(SA.isOwnSettingsPlaintext('["i","x"]'), false)
  assert.equal(SA.isOwnSettingsPlaintext('{"theme":"dark","favoritesMode":"public","updatedAt":5}'), true)
  const backup = finalizeEvent({ kind: 30078, created_at: 1, tags: [['d', 'boostmebitch:nwc']], content: await encrypt('{"theme":"dark"}') }, sk)
  assert.equal(SA.isOwnSettingsEvent(backup, pk), false, 'another d')
  const theirs = finalizeEvent({ kind: 30078, created_at: 1, tags: [['d', 'onlyboosts:settings']], content: 'T:x' }, generateSecretKey())
  assert.equal(SA.isOwnSettingsEvent(theirs, pk), false, 'another author')
})
await check('the page wiring hands pullSettings the settings gate, never the favorites decrypt', () => {
  assert.match(src, /const decryptSettings = deps\.canDecrypt && typeof L\.decryptOwnSettings === 'function' \? \(ev\) => L\.decryptOwnSettings\(ev\) : null/)
  assert.match(src, /typeof deps\.decryptSettings === 'function'\s*\n\s*\? await deps\.decryptSettings\(r\.event\)/)
})

// ---- The member's own boost amounts (Reed, 2026-12-12), and the event
// shared with the OnlyBoosts app: read before every write, carry what this
// site does not know, the device that changed a key wins it.
const sealed = async (obj, created_at, key = sk) => finalizeEvent({ kind: 30078, created_at, tags: [['d', 'onlyboosts:settings']], content: await encrypt(JSON.stringify(obj)) }, key)
const openPublished = async (w) => JSON.parse(await decrypt(w.relays['wss://a'].published.at(-1).content))

await check('boost amounts: one to twelve distinct whole sats from 21 to 5,000,000, ascending; the editor\'s boxes say why not', () => {
  assert.deepEqual([...BA.DEFAULT_BOOST_AMOUNTS], [100, 333, 420, 2100, 3333, 6969], 'the four the window always had, and 100 and 333 (Reed, 2026-12-12)')
  assert.deepEqual(BA.cleanBoostAmounts([6969, 21, 21]), [21, 6969])
  assert.deepEqual(BA.cleanBoostAmounts([5_000_000]), [5_000_000])
  assert.equal(BA.BOOST_AMOUNTS_MAX_COUNT, 12, 'twelve (Reed, 2026-12-12)')
  const twelve = Array.from({ length: 12 }, (_, i) => (i + 1) * 100)
  assert.deepEqual(BA.cleanBoostAmounts([...twelve].reverse()), twelve)
  for (const bad of [[], [20], [5_000_001], [1.5], ['100'], [...twelve, 1300], null, 'x']) assert.equal(BA.cleanBoostAmounts(bad), null, JSON.stringify(bad))
  // The editor adds one at a time, smallest first; the limit is said only when it is reached.
  assert.deepEqual(BA.addBoostAmount([420, 6969], ' 2100 '), { amounts: [420, 2100, 6969] })
  assert.deepEqual(BA.addBoostAmount([], '21'), { amounts: [21] })
  assert.equal(BA.addBoostAmount(twelve, '5000').error, '12 is the max. Remove one to add another.')
  assert.match(BA.addBoostAmount([100], '100').error, /100 is already on your list/)
  assert.match(BA.addBoostAmount([], '').error, /Type an amount/)
  assert.match(BA.addBoostAmount([], '2,100').error, /not a whole number/)
  assert.match(BA.addBoostAmount([], '10').error, /at least 21/)
  assert.match(BA.addBoostAmount([], '9000000').error, /at most 5,000,000/)
  assert.deepEqual(BA.removeBoostAmount([100, 333, 420], 333), [100, 420])
  const store = makeStore()
  assert.deepEqual(BA.loadBoostAmounts(pk, store), [...BA.DEFAULT_BOOST_AMOUNTS], 'nothing saved: the defaults')
  store.setItem(BA.boostAmountsKey(pk), '[1,2]')
  assert.deepEqual(BA.loadBoostAmounts(pk, store), [...BA.DEFAULT_BOOST_AMOUNTS], 'a bad copy: the defaults, never part of it')
  assert.deepEqual(BA.storeBoostAmounts(pk, [5000, 100], store), [100, 5000])
  assert.deepEqual(BA.loadBoostAmounts(pk, store), [100, 5000])
  assert.deepEqual(BA.loadBoostAmounts(null, store), [...BA.DEFAULT_BOOST_AMOUNTS], 'signed out: the defaults')
})

await check('the boost window\'s limits are the presets\' limits', () => {
  const modal = readFileSync(path.join(root, 'login-widget/src/components/ExternalBoostModal.jsx'), 'utf8')
  assert.equal(Number(modal.match(/const MIN_SATS = ([\d_]+)/)[1].replace(/_/g, '')), BA.BOOST_AMOUNT_MIN)
  assert.equal(Number(modal.match(/const MAX_SATS = ([\d_]+)/)[1].replace(/_/g, '')), BA.BOOST_AMOUNT_MAX)
})

await check('a push carries every key another client wrote, and takes the app\'s amounts unless this device changed them', async () => {
  const w = world(); const store = makeStore(); const d = doc()
  const app = await sealed({ theme: 'light', boostAmounts: [1000, 5000], app: { radio: { skip: 2 } }, web2: 'x', updatedAt: 900 }, 900)
  w.relays['wss://a'].hold(app); w.relays['wss://b'].hold(app)
  store.setItem('ob-theme', 'dark'); store.setItem(BA.boostAmountsKey(pk), '[420]')
  A.markChanged(store, pk, () => 950_000, 'theme')
  const r = await A.pushSettings(deps(w, store, { now: () => 1000_000, doc: d }))
  assert.equal(r?.landed, true)
  const out = await openPublished(w)
  assert.deepEqual(out.app, { radio: { skip: 2 } }, 'the app\'s own object rides along untouched')
  assert.equal(out.web2, 'x', 'and any key this site does not know')
  assert.equal(out.theme, 'dark', 'the key changed here is this device\'s')
  assert.deepEqual(out.boostAmounts, [1000, 5000], 'a key not changed here is the newest copy\'s')
  assert.ok(out.updatedAt > 900)
  assert.ok(w.relays['wss://a'].published.at(-1).created_at > 900)
  assert.deepEqual(A.dirtyKeys(store, pk), [], 'landed: nothing left to push')
  assert.equal(store.getItem(BA.boostAmountsKey(pk)), '[1000,5000]', 'and the app\'s amounts come down to this device')
})

await check('amounts changed here win them, and travel to another device', async () => {
  const w = world(); const store = makeStore()
  const app = await sealed({ boostAmounts: [1000], app: { a: 1 }, updatedAt: 900 }, 900)
  w.relays['wss://a'].hold(app); w.relays['wss://b'].hold(app)
  BA.storeBoostAmounts(pk, [21, 210, 2100], store)
  A.markChanged(store, pk, () => 990_000, 'boostAmounts')
  assert.equal((await A.pushSettings(deps(w, store, { now: () => 1000_000, doc: doc() })))?.landed, true)
  const out = await openPublished(w)
  assert.deepEqual(out.boostAmounts, [21, 210, 2100])
  assert.deepEqual(out.app, { a: 1 })
  const phone = makeStore()
  const remote = await A.pullSettings(deps(w, phone))
  A.applySettings(remote, { store: phone, pubkey: pk, doc: doc() })
  assert.deepEqual(BA.loadBoostAmounts(pk, phone), [21, 210, 2100])
})

await check('choosing Device after Dark pushes no theme, and the bring-down leaves the page to the device (2026-12-23)', async () => {
  // The copy on the relays says Dark, from an earlier choice; this device then
  // picks Device in the account menu: ob-theme removed, the theme marked changed.
  const w = world(); const store = makeStore(); const d = doc()
  const before = await sealed({ theme: 'dark', boostAmounts: [500], updatedAt: 900 }, 900)
  w.relays['wss://a'].hold(before); w.relays['wss://b'].hold(before)
  A.markChanged(store, pk, () => 990_000, 'theme')
  assert.equal(store.getItem('ob-theme'), null, 'Device stores nothing')
  const r = await A.pushSettings(deps(w, store, { doc: d }))
  assert.equal(r?.landed, true)
  const out = await openPublished(w)
  assert.equal('theme' in out, false, 'the pushed copy names no theme')
  assert.deepEqual(out.boostAmounts, [500], 'and keeps what it did not change')
  assert.equal(d.documentElement.getAttribute('data-theme'), null, 'the bring-down did not paint the old Dark')
  assert.equal(store.getItem('ob-theme'), null, 'nor store it as a choice')
})

await check('a push never writes blind: a read that cannot say, or a newest copy this signer cannot open, publishes nothing', async () => {
  const store = makeStore(); store.setItem('ob-theme', 'dark'); A.markChanged(store, pk, () => 1, 'theme')
  // Relays that never answer.
  const dead = { connect: () => { const ws = { addEventListener() {}, send() {}, close() {} }; return ws } }
  assert.equal(await A.pushSettings(deps(dead, store, { readTimeoutMs: 60 })), null, 'degraded read')
  // A newest copy sealed some other way.
  const w = world()
  const foreign = finalizeEvent({ kind: 30078, created_at: 900, tags: [['d', 'onlyboosts:settings']], content: 'Z:not-ours' }, sk)
  w.relays['wss://a'].hold(foreign); w.relays['wss://b'].hold(foreign)
  assert.equal(await A.pushSettings(deps(w, store)), null, 'unreadable copy')
  assert.equal(w.relays['wss://a'].published.length, 0)
  assert.deepEqual(A.dirtyKeys(store, pk), ['theme'], 'the change waits for the next chance')
})

await check('the read before a write waits for a slow relay that holds the copy, rather than believe nobody has one', async () => {
  // Two relays answer at once with nothing; the third holds the app's copy and
  // answers after the quorum's grace. Believing the two would drop the app's keys.
  const relays = { 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay(), 'wss://c': new FakeRelay(1800) }
  const w = { relays, connect: (u) => relays[u].socket() }
  const app = await sealed({ boostAmounts: [777], app: { kept: true }, updatedAt: 900 }, 900)
  relays['wss://c'].hold(app)
  const store = makeStore(); store.setItem('ob-theme', 'dark'); A.markChanged(store, pk, () => 1, 'theme')
  const r = await A.pushSettings(deps(w, store, { readRelays: ['wss://a', 'wss://b', 'wss://c'], publishRelays: ['wss://a'], readTimeoutMs: 4000, doc: doc() }))
  assert.equal(r?.landed, true)
  const out = await openPublished(w)
  assert.deepEqual(out.app, { kept: true }, 'the slow relay\'s copy was read and carried')
  assert.deepEqual(out.boostAmounts, [777])
})

await check('a push past the gates refuses a copy the gate refuses, rather than writing over it', async () => {
  const w = world(); const store = makeStore(); store.setItem('ob-theme', 'dark'); A.markChanged(store, pk, () => 1, 'theme')
  const odd = await sealed({ theme: 'light', secretThing: 'x', updatedAt: 5 }, 5)
  w.relays['wss://a'].hold(odd); w.relays['wss://b'].hold(odd)
  assert.equal(await A.pushSettings(deps(w, store, gated())), null)
  assert.equal(w.relays['wss://a'].published.length, 0)
})

await check('a login never signs: with changes waiting it takes the copy\'s other keys and keeps the changed ones', async () => {
  const w = world(); const store = makeStore(); const d = doc()
  const app = await sealed({ theme: 'light', boostAmounts: [1000, 5000], updatedAt: 900 }, 900)
  w.relays['wss://a'].hold(app); w.relays['wss://b'].hold(app)
  d.documentElement.setAttribute('data-theme', 'dark'); store.setItem('ob-theme', 'dark')
  A.markChanged(store, pk, () => 990_000, 'theme')
  let asked = 0
  const spy = { encrypt: async () => { asked++; return 'x' }, sign: async () => { asked++; throw new Error('no') }, doc: d }
  await A.restoreWith(deps(w, store, spy))
  assert.equal(asked, 0, 'neither encrypt nor sign: a page load never asks the signer')
  assert.equal(w.relays['wss://a'].published.length, 0)
  assert.equal(store.getItem(BA.boostAmountsKey(pk)), '[1000,5000]', 'a key not changed here comes down')
  assert.equal(d.documentElement.getAttribute('data-theme'), 'dark', 'the key changed here stays')
  assert.deepEqual(A.dirtyKeys(store, pk), ['theme'], 'and waits for the next change')
  assert.equal(store.getItem('ob-settings-ts:' + pk), '990', 'this device keeps its own time')
  // Nothing waiting: the newer copy comes down whole.
  const fresh = makeStore(); const d2 = doc(); d2.documentElement.setAttribute('data-theme', 'dark')
  const changed = await A.restoreWith(deps(w, fresh, { doc: d2 }))
  assert.deepEqual(changed, { theme: 'light', boostAmounts: [1000, 5000] })
  // Only a press writes; the boost window's Save goes at once.
  assert.match(src, /export async function restoreSettings\(\) \{[\s\S]*?return await restoreWith\(\{ \.\.\.deps, doc: document \}\)/)
  assert.doesNotMatch(src.slice(src.indexOf('export async function restoreWith'), src.indexOf('export function initAccountSettings')), /pushSettings\(/, 'nothing on the login path pushes')
  assert.match(src, /noteSettingsChange\('boostAmounts', \{ immediate: true \}\)/)
  const all = makeStore(); A.markChanged(all, pk, () => 1000)
  assert.deepEqual(A.dirtyKeys(all, pk).sort(), ['boostAmounts', 'favoritesMode', 'theme'], 'an unnamed change claims every key')
})

await check('the widened gate opens the shared settings and still refuses anything that could be a secret', () => {
  assert.equal(SA.isOwnSettingsPlaintext('{"theme":"dark","boostAmounts":[420,2100],"app":{"radio":{"x":1}},"web":{},"updatedAt":5}'), true)
  assert.equal(SA.isOwnSettingsPlaintext('{"app":{"nwc":"nostr+walletconnect://abc?secret=def"}}'), false, 'a wallet connection anywhere')
  assert.equal(SA.isOwnSettingsPlaintext('{"app":{"k":"nsec1xyz"}}'), false, 'a secret key anywhere')
  assert.equal(SA.isOwnSettingsPlaintext('{"uri":"x"}'), false, 'the NWC backup\'s shape')
  assert.equal(SA.isOwnSettingsPlaintext('{"theme":"dark","other":1}'), false, 'an unknown key')
  assert.equal(SA.isOwnSettingsPlaintext('{"boostAmounts":"420"}'), false)
  assert.equal(SA.isOwnSettingsPlaintext(JSON.stringify({ boostAmounts: Array.from({ length: 12 }, (_, i) => (i + 1) * 100) })), true, 'twelve amounts open')
  assert.equal(SA.isOwnSettingsPlaintext(JSON.stringify({ boostAmounts: Array.from({ length: 17 }, (_, i) => i + 21) })), false, 'a list past 16 does not')
  assert.equal(SA.isOwnSettingsPlaintext('{"app":[1]}'), false)
  assert.equal(SA.isOwnSettingsPlaintext('{"app":{"x":"' + 'a'.repeat(9000) + '"}}'), false, 'too long')
  assert.equal(SA.isOwnSettingsPlaintext('abandon ability able about above absent absorb abstract absurd abuse access accident'), false, 'the starter wallet\'s words')
})

await check('a settings push whose encrypt answers with an error message signs and publishes nothing, and the change waits', async () => {
  const w = world(); const store = makeStore(); store.setItem('ob-theme', 'dark'); A.markChanged(store, pk, () => 1, 'theme')
  let signs = 0
  const r = await A.pushSettings(deps(w, store, { encrypt: async () => 'Could not decrypt the message', sign: async (t) => { signs++; return sign(t) } }))
  assert.equal(r, null)
  assert.equal(signs, 0)
  assert.equal(w.relays['wss://a'].published.length, 0)
  assert.deepEqual(A.dirtyKeys(store, pk), ['theme'])
  assert.match(src, /if \(!isNip44Payload\(content\)\) return null/)
})

console.log(failures ? `\n${failures} FAILED` : '\nall passed')
process.exit(failures ? 1 : 0)

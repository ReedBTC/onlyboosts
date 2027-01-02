#!/usr/bin/env node
/**
 * The account OnlyBoosts creates for a newcomer (2026-11-28,
 * docs/onboarding.md): its key at rest, the backup code, the events it
 * starts with, the retry queue, the backup sheet, and the wiring that must
 * never sign a member out of an account they cannot get back.
 *
 * ⚠️ THE INDEXEDDB HERE COMMITS THE WAY THE SPEC SAYS A REAL ONE MAY: a
 * transaction finishes once a turn of the event loop passes with no request
 * pending, and a request placed after that throws TransactionInactiveError.
 * That is what makes the at-rest test worth having. `wrappingKey` used to
 * await WebCrypto between its get and its put, which Chromium tolerates and
 * the spec does not promise; this fake fails that shape, so the fix stays
 * fixed. Confirmed red with the generateKey moved back inside the
 * transaction.
 *
 * Run: node scripts/test-onboarding.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

// ── Browser stand-ins ──────────────────────────────────────────────────────
function memoryStorage() {
  const m = new Map()
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)) },
    removeItem: (k) => { m.delete(k) },
    clear: () => m.clear(),
    _map: m,
  }
}

function fakeIndexedDB() {
  const dbs = new Map()
  const inactive = () => Object.assign(new Error('TransactionInactiveError'), { name: 'TransactionInactiveError' })
  function transaction(stores) {
    const tx = { oncomplete: null, onerror: null, onabort: null, error: null }
    let pending = 0
    let finished = false
    const settleLater = () => setTimeout(() => {
      if (pending === 0 && !finished) { finished = true; tx.oncomplete?.() }
    }, 0)
    tx.objectStore = (name) => {
      const m = stores.get(name)
      const request = (fn) => {
        if (finished) throw inactive()
        const r = {}
        pending++
        setTimeout(() => {
          r.result = fn()
          pending--
          r.onsuccess?.()
          settleLater()
        }, 0)
        return r
      }
      return {
        get: (k) => request(() => m.get(k)),
        put: (v, k) => request(() => { m.set(k, v); return k }),
      }
    }
    settleLater()
    return tx
  }
  return {
    _dbs: dbs,
    open(name) {
      const req = {}
      setTimeout(() => {
        const fresh = !dbs.has(name)
        if (fresh) dbs.set(name, new Map())
        const stores = dbs.get(name)
        req.result = {
          objectStoreNames: { contains: (n) => stores.has(n) },
          createObjectStore: (n) => { stores.set(n, new Map()) },
          transaction: () => transaction(stores),
          close() {},
        }
        if (fresh) req.onupgradeneeded?.()
        req.onsuccess?.()
      }, 0)
      return req
    },
  }
}

function freshBrowser({ idb = true } = {}) {
  globalThis.localStorage = memoryStorage()
  globalThis.sessionStorage = memoryStorage()
  if (idb) globalThis.indexedDB = fakeIndexedDB()
  else delete globalThis.indexedDB
}

freshBrowser()
const acct = await import('../login-widget/src/lib/localAccount.js')
const rest = await import('../login-widget/src/lib/secretAtRest.js')
const sheet = await import('../login-widget/src/lib/backupSheet.js')
const apps = await import('../login-widget/src/lib/nostrApps.js')
const gdrive = await import('../login-widget/src/lib/googleDrive.js')
const require = createRequire(new URL('../login-widget/package.json', import.meta.url))
const { verifyEvent } = require('nostr-tools/pure')

let passed = 0
async function test(label, fn) {
  await fn()
  passed++
  console.log(`ok ${label}`)
}

// ── Keys and codes ─────────────────────────────────────────────────────────
await test('a new key, its pubkey and its backup code agree', () => {
  const k = acct.newAccountKey()
  assert.match(k.secret, /^[0-9a-f]{64}$/)
  assert.equal(acct.pubkeyOf(k.secret), k.pubkey)
  assert.equal(acct.backupCodeOf(k.secret), k.nsec)
  assert.ok(k.npub.startsWith('npub1') && k.nsec.startsWith('nsec1'))
  assert.notEqual(acct.newAccountKey().secret, k.secret)
})

await test('a backup code reads back however it was typed or pasted', () => {
  const k = acct.newAccountKey()
  const typed = sheet.groupCode(k.nsec).join('\n').toUpperCase()
  for (const form of [k.nsec, ` ${k.nsec}\n`, typed, `nostr:${k.nsec}`, k.nsec.replace(/^n/, 'N')]) {
    const d = acct.decodeBackupCode(form)
    assert.equal(d.pubkey, k.pubkey)
    assert.equal(d.secret, k.secret)
  }
  assert.throws(() => acct.decodeBackupCode(k.npub), /public address/)
  assert.throws(() => acct.decodeBackupCode(''), /Paste or type/)
  assert.throws(() => acct.decodeBackupCode('hello'), /starts with nsec1/)
  const flipped = k.nsec.slice(0, 20) + (k.nsec[20] === 'q' ? 'p' : 'q') + k.nsec.slice(21)
  assert.throws(() => acct.decodeBackupCode(flipped), /does not check out/)
})

await test('a password locks the key (NIP-49) and only that password opens it', () => {
  const k = acct.newAccountKey()
  const locked = acct.lockKey(k.secret, 'correct horse battery')
  assert.match(locked, /^ncryptsec1[02-9ac-hj-np-z]{150,}$/)
  assert.equal(locked.length, 162)
  assert.ok(!locked.includes(k.secret.slice(0, 16)))
  assert.deepEqual(acct.unlockKey(locked, 'correct horse battery'), { secret: k.secret, pubkey: k.pubkey, npub: k.npub })
  assert.throws(() => acct.unlockKey(locked, 'Correct horse battery'), /does not open this backup/)
  assert.throws(() => acct.lockKey(k.secret, 'short'), /at least 8/)
  // Read back the way a sheet arrives: grouped, uppercased, on several lines.
  const typed = sheet.groupCode(locked).join('\n').toUpperCase()
  assert.deepEqual(acct.decodeBackupCode(typed), { locked: true, ncryptsec: locked })
  assert.throws(() => acct.decodeBackupCode(locked.slice(0, 100)), /cut short/)
  // Two characters that DIFFER from the originals: a random backup ending in
  // 'qq' would otherwise be unchanged and unlock (about 1 run in 1024).
  assert.throws(() => acct.unlockKey(locked.slice(0, 160) + (locked.endsWith('qq') ? 'pp' : 'qq'), 'correct horse battery'), /does not check out|does not open/)
})

// ── The key at rest ────────────────────────────────────────────────────────
await test('a created account is kept under the browser lock and reopens', async () => {
  freshBrowser()
  const a = acct.newAccountKey()
  const b = acct.newAccountKey()
  assert.deepEqual(await acct.keepAccountKey(a.pubkey, a.secret), { atRest: true, tab: false })
  assert.deepEqual(await acct.keepAccountKey(b.pubkey, b.secret), { atRest: true, tab: false })
  assert.equal((await acct.readAccountKey(a.pubkey)).secret, a.secret, 'a second account must not overwrite the first')
  assert.equal((await acct.readAccountKey(b.pubkey)).secret, b.secret)
  // Nothing in localStorage carries the key in the clear.
  const dump = JSON.stringify([...localStorage._map])
  assert.ok(!dump.includes(a.secret) && !dump.includes(a.secret.slice(0, 16)))
  assert.ok(acct.hasAccountKey(a.pubkey))
  await assert.rejects(acct.keepAccountKey(a.pubkey, b.secret), /does not match/)
})

await test('a read says why there is no key, and only `error` is retryable', async () => {
  freshBrowser()
  const a = acct.newAccountKey()
  const b = acct.newAccountKey()
  assert.equal((await acct.readAccountKey(a.pubkey)).reason, 'missing')
  await acct.keepAccountKey(a.pubkey, a.secret)
  await acct.keepAccountKey(b.pubkey, b.secret)
  // Another account's blob in this account's slot is not this account.
  const slotA = `lb_local_key_v1:${a.pubkey}`
  const slotB = `lb_local_key_v1:${b.pubkey}`
  const saved = localStorage.getItem(slotA)
  localStorage.setItem(slotA, localStorage.getItem(slotB))
  assert.deepEqual(await acct.readAccountKey(a.pubkey), { secret: null, reason: 'bad' })
  localStorage.setItem(slotA, '{not json')
  assert.equal((await rest.readSecretAt(slotA)).reason, 'bad')
  localStorage.setItem(slotA, saved)
  // The browser lost its lock (site data half cleared): gone for good here.
  indexedDB._dbs.get('lb_keys').get('keys').delete('nip46-wrap-v1')
  assert.equal((await acct.readAccountKey(a.pubkey)).reason, 'no-key')
  // Storage that fails this once is not a lost account.
  globalThis.indexedDB = { open() { throw new Error('blocked') } }
  assert.equal((await acct.readAccountKey(a.pubkey)).reason, 'error')
})

await test('with no lock available the key lasts the tab, and says so', async () => {
  freshBrowser({ idb: false })
  const a = acct.newAccountKey()
  assert.deepEqual(await acct.keepAccountKey(a.pubkey, a.secret), { atRest: false, tab: true })
  assert.equal((await acct.readAccountKey(a.pubkey)).secret, a.secret)
  assert.ok(acct.hasAccountKey(a.pubkey))
  sessionStorage.clear()
  assert.equal((await acct.readAccountKey(a.pubkey)).secret, null)
})

await test('forgetting an account removes its key, its record and its queue', async () => {
  freshBrowser()
  const a = acct.newAccountKey()
  const b = acct.newAccountKey()
  await acct.keepAccountKey(a.pubkey, a.secret)
  await acct.keepAccountKey(b.pubkey, b.secret)
  acct.saveAccountMeta(a.pubkey, { name: 'A' })
  acct.markBackedUp(a.pubkey)
  assert.ok(acct.isBackedUp(a.pubkey))
  assert.equal(acct.isBackedUp(b.pubkey), false)
  acct.queueUnpublished(acct.signNewAccountEvents(a.secret, { name: 'A' }))
  acct.queueUnpublished(acct.signNewAccountEvents(b.secret, { name: 'B' }))
  acct.forgetAccountKey(a.pubkey)
  assert.equal((await acct.readAccountKey(a.pubkey)).reason, 'missing')
  assert.equal(acct.accountMeta(a.pubkey), null)
  assert.equal(acct.unpublishedFor(a.pubkey).length, 0)
  assert.equal((await acct.readAccountKey(b.pubkey)).secret, b.secret, 'the other account is untouched')
  assert.equal(acct.unpublishedFor(b.pubkey).length, 2)
})

// ── The events a new account starts with ───────────────────────────────────
await test('the profile publishes only what was filled in, cleaned', () => {
  const k = acct.newAccountKey()
  const [k0, k10002] = acct.signNewAccountEvents(k.secret, { name: '  Gats\u202eby  ', picture: '', about: '' })
  assert.ok(verifyEvent(k0) && verifyEvent(k10002))
  assert.equal(k0.kind, 0)
  assert.equal(k0.pubkey, k.pubkey)
  assert.deepEqual(JSON.parse(k0.content), { name: 'Gatsby', display_name: 'Gatsby' })
  assert.deepEqual(acct.profileContent({ name: 'x', picture: 'http://plain.example/a.jpg', about: 'a'.repeat(400) }),
    { name: 'x', display_name: 'x', about: 'a'.repeat(acct.MAX_ABOUT_CHARS) })
  assert.deepEqual(acct.profileContent({ name: 'x', picture: 'https://blossom.primal.net/abc.jpg' }).picture, 'https://blossom.primal.net/abc.jpg')
  assert.equal(acct.cleanName('n'.repeat(80)).length, acct.MAX_NAME_CHARS)
  assert.equal(k10002.kind, 10002)
  assert.deepEqual(k10002.tags, acct.ACCOUNT_RELAYS.map((r) => ['r', ...r]))
  assert.ok(k10002.tags.every((t) => /^wss:\/\//.test(t[1]) && (t.length === 2 || ['read', 'write'].includes(t[2]))))
})

await test('the retry queue keeps the newest of each kind and clears by id', () => {
  freshBrowser()
  const k = acct.newAccountKey()
  const older = acct.signNewAccountEvents(k.secret, { name: 'Old' }, 1000)
  const newer = acct.signNewAccountEvents(k.secret, { name: 'New' }, 2000)
  acct.queueUnpublished(newer)
  acct.queueUnpublished(older)
  const q = acct.unpublishedFor(k.pubkey)
  assert.equal(q.length, 2)
  assert.equal(JSON.parse(q.find((e) => e.kind === 0).content).name, 'New')
  acct.clearUnpublished([q[0].id])
  assert.equal(acct.unpublishedFor(k.pubkey).length, 1)
  acct.clearUnpublished([q[1].id])
  assert.equal(localStorage.getItem('lb_local_unpublished_v1'), null)
})

// ── The backup sheet ───────────────────────────────────────────────────────
function qrFor(value) {
  const { createElement } = require('react')
  const { renderToStaticMarkup } = require('react-dom/server')
  const { QRCodeSVG } = require('qrcode.react')
  const svg = renderToStaticMarkup(createElement(QRCodeSVG, { value, level: 'M' }))
  const ds = [...svg.matchAll(/ d="([^"]+)"/g)].map((m) => m[1])
  return sheet.qrFromPath(svg.match(/viewBox="([^"]+)"/)[1], ds[ds.length - 1])
}

await test("the QR is read off qrcode.react's own path, both run shapes", () => {
  assert.deepEqual(sheet.qrFromPath('0 0 25 25', 'M0 0h7v1H0zM3,4 h1v1H3z'), { size: 25, runs: [[0, 0, 7], [3, 4, 1]] })
  assert.equal(sheet.qrFromPath('0 0 25 25', ''), null)
  assert.equal(sheet.qrFromPath('nonsense', 'M0 0h7v1H0z'), null)
  const qr = qrFor(acct.newAccountKey().nsec)
  assert.ok(qr.size >= 33 && qr.runs.length > 100)
  assert.ok(qr.runs.every(([x, y, w]) => x >= 0 && y < qr.size && x + w <= qr.size))
})

await test('the sheet is a well-formed one-page PDF carrying the code and the name', () => {
  const k = acct.newAccountKey()
  const bytes = sheet.buildBackupSheet({ name: 'Andr\u00e9 the Booster', code: k.nsec, npub: k.npub, qr: qrFor(k.nsec), createdAt: Date.UTC(2026, 10, 28) })
  assert.ok(bytes.every((b) => b < 0x80), 'ASCII only, so string offsets are byte offsets')
  const pdf = Buffer.from(bytes).toString('latin1')
  assert.ok(pdf.startsWith('%PDF-1.4\n') && pdf.endsWith('%%EOF\n'))
  const startxref = Number(pdf.match(/startxref\n(\d+)\n%%EOF\n$/)[1])
  assert.equal(pdf.slice(startxref, startxref + 4), 'xref')
  const offsets = [...pdf.slice(startxref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]))
  assert.equal(offsets.length, 8)
  offsets.forEach((off, i) => assert.equal(pdf.slice(off, off + `${i + 1} 0 obj`.length), `${i + 1} 0 obj`, `object ${i + 1} offset`))
  const len = Number(pdf.match(/<< \/Length (\d+) >>\nstream\n/)[1])
  const at = pdf.indexOf('stream\n') + 'stream\n'.length
  assert.equal(pdf.slice(at + len, at + len + '\nendstream'.length), '\nendstream', 'the stream length is exact')
  for (const line of sheet.groupCode(k.nsec)) assert.ok(pdf.includes(`(${line})`), `code line ${line}`)
  assert.equal(sheet.groupCode(k.nsec).join('').replace(/ /g, ''), k.nsec)
  assert.ok(pdf.includes('(Andre the Booster)'), 'accents folded, not dropped')
  assert.ok(pdf.includes(k.npub))
  assert.ok(pdf.includes('(Logging Back In to OnlyBoosts)') && pdf.includes('(Using It in Other Nostr Apps)') && pdf.includes('(Keeping It Safe)'))
  assert.ok(!/[\u2014]/.test(pdf))
})

await test('the locked sheet carries the locked key in even groups and the password caveats', () => {
  const k = acct.newAccountKey()
  const locked = acct.lockKey(k.secret, 'correct horse battery')
  const lines = sheet.groupCode(locked)
  assert.equal(lines.length, 6)
  assert.ok(lines.every((l) => /^\S{9} \S{9} \S{9}$/.test(l)), 'six lines of three nines')
  assert.equal(lines.join('').replace(/ /g, ''), locked)
  const pdf = Buffer.from(sheet.buildBackupSheet({ name: 'Locked', code: locked, npub: k.npub, qr: qrFor(locked) })).toString('latin1')
  const startxref = Number(pdf.match(/startxref\n(\d+)\n%%EOF\n$/)[1])
  assert.equal(pdf.slice(startxref, startxref + 4), 'xref')
  for (const line of lines) assert.ok(pdf.includes(`(${line})`))
  assert.ok(pdf.includes('(Your locked Nostr key)'), 'the label names no format (Reed, 2026-12-09)')
  assert.ok(!pdf.includes('Your locked Nostr key \\(ncryptsec\\)'))
  assert.ok(pdf.includes('backup password'))
  assert.ok(!pdf.includes(k.nsec), 'the plain key is not on a locked sheet')
  const plain = Buffer.from(sheet.buildBackupSheet({ name: 'Plain', code: k.nsec, npub: k.npub, qr: qrFor(k.nsec) })).toString('latin1')
  assert.ok(plain.includes('(Your Nostr secret key \\(nsec\\))'))
  assert.ok(plain.includes('This is a private key, not a password.'))
})

await test('a sheet refuses anything but a backup code, and names a nameless account', () => {
  const k = acct.newAccountKey()
  const qr = qrFor(k.nsec)
  assert.throws(() => sheet.buildBackupSheet({ name: 'x', code: k.npub, npub: k.npub, qr }), /not a backup code/)
  assert.throws(() => sheet.buildBackupSheet({ name: 'x', code: k.nsec, npub: k.npub, qr: null }), /no QR/)
  const pdf = Buffer.from(sheet.buildBackupSheet({ name: '\u{1F3A7}\u{1F3A7}', code: k.nsec, npub: k.npub, qr })).toString('latin1')
  assert.ok(pdf.includes('(your account)'))
  assert.equal(acct.backupFileName('Andr\u00e9 & Co.'), 'nostr-key-backup-andre-co.pdf')
  assert.equal(acct.backupFileName('x', { plain: true }), 'nostr-key-backup-x-plain.pdf')
  assert.equal(acct.backupFileName('\u{1F3A7}'), 'nostr-key-backup.pdf')
})

// ── The apps the onboarding names ──────────────────────────────────────
await test('the signer list follows the device (Clave first on an iPhone); the app-store rows have icons on disk', () => {
  const ua = {
    android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
    iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    ipad: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
    firefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
    chrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
    edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0',
    safari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  }
  assert.equal(apps.detectPlatform({ userAgent: ua.android }), 'android')
  assert.equal(apps.detectPlatform({ userAgent: ua.iphone }), 'ios')
  assert.equal(apps.detectPlatform({ userAgent: ua.ipad, maxTouchPoints: 5 }), 'ios')
  assert.equal(apps.detectPlatform({ userAgent: ua.safari, maxTouchPoints: 0 }), 'safari')
  assert.equal(apps.detectPlatform({ userAgent: ua.firefox }), 'firefox')
  assert.equal(apps.detectPlatform({ userAgent: ua.chrome }), 'chromium')
  assert.equal(apps.detectPlatform({ userAgent: ua.edge }), 'chromium')
  assert.deepEqual(apps.signersFor('android').map((a) => a.name), ['Amber', 'Zapstore'])
  assert.match(apps.signersFor('android')[0].href, /^https:\/\/zapstore\.dev\/apps\/com\.greenart7c3\.nostrsigner$/)
  assert.deepEqual(apps.signersFor('ios').map((a) => a.name), ['Clave', 'Primal'])
  // Sidecar is back on Mozilla's add-on store (Reed, 2026-12-29): first on Firefox, nos2x-fox after.
  assert.deepEqual(apps.signersFor('firefox').map((a) => a.name), ['Sidecar', 'nos2x-fox', 'Coaster'])
  assert.deepEqual(apps.signersFor('chromium').map((a) => a.name), ['Sidecar', 'nos2x', 'Coaster'])
  for (const a of apps.signersFor('firefox')) assert.match(a.href, /^https:\/\/addons\.mozilla\.org\//)
  for (const p of ['android', 'ios', 'chromium', 'safari', 'other']) {
    assert.ok(!apps.signersFor(p).some((a) => a.name === 'Sidecar' && /mozilla/.test(a.href)), `the Firefox Sidecar only on Firefox, not ${p}`)
  }
  assert.match(apps.signersFor('chromium')[0].href, /chromewebstore\.google\.com/)
  assert.equal(apps.signersFor('chromium')[1].name, 'nos2x')
  // The PC 2.0 Favorites apps: Boost Me Bitch everywhere, Boost Me Buddy
  // (its Android app, on Zapstore) on Android only (Reed, 2026-11-28).
  assert.deepEqual(apps.favoritesAppsFor('android').map((a) => a.name), ['Boost Me Bitch', 'Boost Me Buddy'])
  assert.match(apps.favoritesAppsFor('android')[1].href, /^https:\/\/zapstore\.dev\/apps\/com\.boostmebuddy$/)
  assert.match(apps.favoritesAppsFor('android')[1].kind, /Android app/)
  assert.equal(apps.favoritesAppsFor('android')[0].kind, 'Website')
  for (const p of ['ios', 'firefox', 'chromium', 'safari', 'other']) {
    assert.deepEqual(apps.favoritesAppsFor(p).map((a) => a.name), ['Boost Me Bitch'], `${p}: no Android app`)
  }
  assert.ok(apps.FAVORITES_APP_POINTS.length >= 2)
  assert.deepEqual(apps.MORE_APPS.map((a) => a.name), ['V4V Music', 'Fountain', 'Primal'], "Reed's order")
  for (const p of ['android', 'ios', 'firefox', 'chromium', 'safari', 'other']) {
    for (const a of apps.signersFor(p)) assert.match(a.href, /^https:\/\//)
  }
  // Every store row has an https link, a kind, a button word, and an icon
  // that is a real PNG on disk (a missing one renders a broken image).
  const signers = ['android', 'ios', 'firefox', 'chromium', 'safari', 'other'].flatMap((p) => apps.signersFor(p))
  // The wallet lists: Reed's two groups, their line and his order
  // (2026-12-12). Only a wallet that keysends sits under "Run a Node", and
  // Alby Hub is the one measured to.
  assert.deepEqual(apps.WALLETS_RUN_A_NODE.map((a) => a.name), ['Alby Hub'])
  assert.deepEqual(apps.WALLETS_NO_NODE.map((a) => a.name), ['Minibits', 'Cashu.me', 'Primal', 'Coinos', 'Rizful'], "Reed's order")
  assert.deepEqual(apps.WALLET_GROUPS.map((g) => g.title), ['Run a Node: Most Compatible', 'No Node Solutions: Less Compatible'])
  assert.equal(apps.WALLET_GROUPS[0].apps, apps.WALLETS_RUN_A_NODE)
  assert.equal(apps.WALLET_GROUPS[1].apps, apps.WALLETS_NO_NODE)
  assert.equal(apps.WALLET_GROUPS[1].note, 'These will not pay keysend splits (still commonly used by podcasters and musicians), but can connect to other Nostr apps and are available for Lightning payments.')
  // "Pays Every Split" is not true (Reed); neither old heading survives anywhere.
  for (const f of ['components/AppRows.jsx', 'components/NudgeBar.jsx', 'components/OnboardingModal.jsx', 'components/WalletConnectModal.jsx', 'lib/nostrApps.js']) {
    const text = read(`login-widget/src/${f}`).replace(/^\s*\/\/.*$/gm, '')
    assert.ok(!/Pays Every Split|Quick to Start|WALLETS_EVERY_SPLIT|WALLETS_QUICK_START/.test(text), `${f}: an old wallet heading`)
  }
  const builtApps = read('assets/widgets/login-widget.js')
  assert.ok(!/Pays Every Split|Quick to Start/.test(builtApps), 'the built widget still carries an old wallet heading')
  for (const a of [...apps.favoritesAppsFor('android'), ...apps.MORE_APPS, ...signers, ...apps.WALLETS_RUN_A_NODE, ...apps.WALLETS_NO_NODE]) {
    assert.match(a.href, /^https:\/\//)
    assert.ok(a.kind && /^(Open|Get)$/.test(a.action), `${a.name}: kind and action`)
    assert.match(a.icon, /^\/assets\/apps\/[a-z0-9-]+\.png$/, `${a.name}: icon path`)
    const png = readFileSync(new URL(`..${a.icon}`, import.meta.url))
    assert.equal(png.subarray(1, 4).toString(), 'PNG', `${a.name}: icon is a PNG`)
  }
})

await test('Drive stays off without a client id and holds only a locked key', async () => {
  assert.equal(gdrive.driveConfigured(), gdrive.GOOGLE_CLIENT_ID !== '')
  const k = acct.newAccountKey()
  let fetched = 0
  globalThis.fetch = async () => { fetched++; return new Response('{}') }
  await assert.rejects(gdrive.saveToDrive('token', k.nsec), /Only a password-locked key/)
  assert.equal(fetched, 0, 'a plain key never reaches the network')
  const src = read('login-widget/src/lib/googleDrive.js')
  const body = src.slice(src.indexOf('export async function saveToDrive'), src.indexOf('export async function readDriveBackups'))
  assert.match(body, /JSON\.stringify\(\{ v: 1, ncryptsec, savedAt: [^}]+\}\)/, 'the file carries the lock and a date, no npub')
  assert.match(src, /const SCOPE = 'https:\/\/www\.googleapis\.com\/auth\/drive\.appdata'/)
  assert.ok(!/auth\/drive['.]|drive\.file|drive\.readonly/.test(src.replace("auth/drive.appdata", '')), 'no broader Drive scope')
  const modal = read('login-widget/src/components/OnboardingModal.jsx')
  // The Drive button sits in the lock's locked branch only (2026-12-09).
  const save = modal.slice(modal.indexOf('const renderSave = () => ('), modal.indexOf('const walletSaved = '))
  const unlocked = save.slice(save.indexOf('{!lockedKey ? ('), save.indexOf(') : ('))
  assert.ok(!unlocked.includes('Save to Google Drive') && save.includes('Save to Google Drive'), 'the Drive button is for a locked key only')
  assert.match(modal.slice(modal.indexOf('async function backupToDrive'), modal.indexOf('function leaveSave')), /if \(!lockedKey\) return/)
})

await test("⚠️ Google's sign-in script is admitted only once Drive is on, and then only /gsi/", () => {
  // Chad's security review, 2026-12-15 (M1): the whole of accounts.google.com
  // was in every page's script-src for a feature that is off. Setting
  // GOOGLE_CLIENT_ID without adding https://accounts.google.com/gsi/ to all
  // thirteen policies fails here rather than failing silently in a browser.
  const pages = ['404.html', 'docs.html', 'docs/faq.html', 'charts.html', 'charts-year.html', 'discover.html', 'index.html', 'search.html', 'stats.html',
    'functions/show/[guid].js', 'functions/episode/[guid].js', 'functions/booster/[npub].js', 'functions/hpw/[[path]].js', 'functions/artist/[guid].js']
  const driveOn = !/export const GOOGLE_CLIENT_ID = ''/.test(read('login-widget/src/lib/googleDrive.js'))
  for (const p of pages) {
    const src = (read(p).match(/script-src ([^;]*);/) || [])[1] || ''
    assert.ok(!/accounts\.google\.com(?!\/gsi\/)/.test(src), `${p}: more of accounts.google.com than /gsi/`)
    assert.equal(src.includes('https://accounts.google.com/gsi/'), driveOn, `${p}: Drive is ${driveOn ? 'on' : 'off'}`)
  }
  assert.ok(!read('functions/_shared/card-frame.js').includes('accounts.google.com'))
})

await test('the login screen: Nostr Connect first, the fallbacks in closed drawers, the sign-up card last and plain', () => {
  const src = read('login-widget/src/components/LoginScreen.jsx')
  const render = src.slice(src.indexOf('// ─── Render'))
  // Reed, 2026-11-28: Nostr Connect is how nearly everyone logs in.
  const nc = render.indexOf('{renderNostrConnectSection()}')
  const ext = render.indexOf('{renderExtensionSection()}')
  const key = render.indexOf('{renderKeySection()}')
  assert.ok(nc > 0 && nc < ext && ext < key, 'Nostr Connect, then the extension, then the nsec')
  const card = render.indexOf('Create an account')
  assert.ok(card > render.indexOf('{/* Error display */}'), 'the card comes after the methods and the error line')
  assert.ok(card > key)
  // Every drawer starts closed.
  for (const name of ['ncMore', 'ncHelp', 'keyOpen']) {
    assert.match(src, new RegExp(`const \\[${name}, set\\w+\\] = useState\\(false\\)`), `${name} starts closed`)
  }
  // The copy link and the bunker string sit behind Other options; the nsec
  // input behind its own drawer.
  const more = src.slice(src.indexOf('{ncMore && ('), src.indexOf('{ncHelp && ('))
  assert.ok(more.includes('Copy connection link') && more.includes('id="bunker-input-mobile"'))
  const keySection = src.slice(src.indexOf('const renderKeySection'), src.indexOf('const renderExtensionSection'))
  assert.ok(keySection.indexOf('{keyOpen && (') < keySection.indexOf('id="nsec-input"'))
  // The card reads like any site's sign-up; Nostr is named from the
  // onboarding's first step on.
  const cardJsx = render.slice(render.indexOf('{onCreateAccount && ('))
  assert.ok(!/Nostr/.test(cardJsx.replace(/\{\/\*[\s\S]*?\*\/\}/g, '')), 'no "Nostr" on the sign-up card')
})

await test('the sign-up ends on a wallet step, after the backup and before the finish', () => {
  const src = read('login-widget/src/components/OnboardingModal.jsx')
  assert.match(src, /const SIGNUP_STEPS = \['name', 'photo', 'about', 'save', 'wallet'\]/)
  const leave = src.slice(src.indexOf('function leaveSave()'), src.indexOf('// ── Wallet'))
  assert.match(leave, /setStep\('wallet'\)/, 'Continue from the backup goes to the wallet step')
  assert.doesNotMatch(leave, /setStep\('done'\)/)
  assert.ok(!/onClick=\{\(\) => setStep\('done'\)\} className=\{`\$\{ghostClass\} py-2\.5 text-sm`\}>Skip anyway/.test(src), 'skipping the backup still reaches the wallet step')
  const step = src.slice(src.indexOf('const walletSaved = '), src.indexOf('const renderDone = () => ('))
  assert.match(step, /connectNwcHere/)
  assert.match(step, /setStep\('done'\)/, 'the wallet step can always be skipped')
  // A standalone wallet comes first and open; the starter wallet is folded
  // under it and says what it cannot do before it is made (Reed, 2026-11-29).
  const render = step.slice(step.indexOf('const renderWallet = () => ('))
  assert.ok(render.indexOf('Connect a Standalone Wallet') > 0 && render.indexOf('Connect a Standalone Wallet') < render.indexOf('use a starter wallet'))
  assert.match(src, /const \[starterOpen, setStarterOpen\] = useState\(false\)/, 'the starter wallet starts folded')
  // What it cannot do, in Reed's words (2026-12-12).
  assert.match(step, /It will not pay keysend splits, still commonly used by podcasters and musicians/)
  assert.match(step, /starter\.starterAvailable\(\)/, 'Firefox is told, not tried')
  // Never "a wallet of your own": the starter wallet is theirs too.
  for (const f of ['OnboardingModal.jsx', 'WalletConnectModal.jsx', 'StarterWalletModal.jsx', 'StarterWalletPanel.jsx', 'IdentityDropdown.jsx']) {
    const code = read(`login-widget/src/components/${f}`).replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/^\s*\/\/.*$/gm, '')
    assert.doesNotMatch(code, /wallet of your own/i, f)
  }
  assert.match(src, /wallet\.connectNwc\(trimmed, account\?\.user \|\| null\)/, 'the connection is saved to the new account')
})

// ── The wiring ─────────────────────────────────────────────────────────────
await test('the lock makes its key before the transaction opens', () => {
  const src = read('login-widget/src/lib/secretAtRest.js')
  const fn = src.slice(src.indexOf('async function wrappingKey('), src.indexOf('export async function storeSecret('))
  assert.ok(fn.indexOf('generateKey(') < fn.indexOf('db.transaction('), 'generateKey must run before the transaction')
  assert.ok(fn.indexOf('tx.oncomplete') < fn.indexOf('store.get('), 'completion handlers attach before the first request')
})

await test('a restore signs out only for a key that is truly gone', () => {
  const src = read('login-widget/src/lib/sessionPersistence.js')
  const local = src.slice(src.indexOf("if (record.method === 'local')"), src.indexOf('// Verify the attached signer'))
  assert.match(local, /reason === 'error' \? \{ kind: 'transient' \} : \{ kind: 'permanent', lostAccount: true \}/)
  assert.ok(!/dropSecret|forgetAccountKey/.test(local), 'a restore never removes the key')
})

await test('only an explicit sign-out removes a created account', () => {
  const src = read('login-widget/src/index.jsx')
  const calls = [...src.matchAll(/forgetAccountKey\(/g)]
  assert.equal(calls.length, 1, 'one call site')
  const logout = src.slice(src.indexOf('  logout() {'), src.indexOf('  logout() {') + 1200)
  assert.ok(logout.includes("saved?.method === 'local' && saved.pubkey) forgetAccountKey(saved.pubkey)"))
  const force = src.slice(src.indexOf('function forceLogoutWithMessage('), src.indexOf('function ensureRealRestore'))
  assert.ok(!/forgetAccountKey|dropSecretAt/.test(force))
  const clear = read('login-widget/src/lib/sessionPersistence.js')
  const from = clear.indexOf('export function clearSession()')
  const clearFn = clear.slice(from, clear.indexOf('\n}\n', from))
  assert.ok(clearFn.includes('dropSecret()'), 'the slice is the function')
  assert.ok(!/AccountKey|SecretAt|lb_local/.test(clearFn), 'clearSession leaves a created account alone')
  // And the menu asks first for this kind of account.
  const menu = read('login-widget/src/components/IdentityDropdown.jsx')
  assert.match(menu, /onClick=\{\(\) => \{ if \(localAccount\) \{ setConfirmOut\(true\); return \} onClose\(\); onSignOut\(\) \}\}/)
  assert.ok(menu.includes("'Sign out anyway'"))
})

await test('the onboarding finishes on close once the account exists, and has no scrim close', () => {
  const src = read('login-widget/src/components/OnboardingModal.jsx')
  assert.match(src, /useModalTransition\(\(\) => finish\(committed \? 'closed' : 'cancelled'\)\)/)
  const shell = src.slice(src.lastIndexOf('  return ('))
  const outer = shell.slice(shell.indexOf('<div'), shell.indexOf('>', shell.indexOf('<div')))
  assert.ok(!/onMouseDown|onClick/.test(outer), 'a tap beside the card must not discard the form')
})

await test('the built widget carries the sign-up', () => {
  const built = read('assets/widgets/login-widget.js')
  for (const s of ['lb_local_key_v1', 'lb_local_accounts_v1', 'Create an account', 'Log in with your backup', 'Save Your Secret Key', 'Lock It With a Password', 'Your Nostr Account Is Ready', 'Back up your Nostr key', 'Keep Your Key in a Signer App']) {
    assert.ok(built.includes(s), s)
  }
})

await test('the backup is the plain key, copied; only a locked key makes a file (Reed, 2026-12-09)', () => {
  const src = read('login-widget/src/components/OnboardingModal.jsx')
  const save = src.slice(src.indexOf('const renderSave = () => ('), src.indexOf('const walletSaved = '))
  // The default: copy or show the plain key, no download.
  assert.ok(save.includes("onClick={() => copyText(plainCode, 'plain')}") && save.includes("'Copy secret key'"), 'Copy secret key is the default action')
  const before = save.slice(0, save.indexOf('Lock It With a Password'))
  assert.ok(!before.includes('downloadSheet'), 'nothing above the lock downloads a file')
  assert.ok(!src.includes('Download backup sheet (no password)') && !src.includes('plainMode'), 'no plain-key sheet anywhere')
  // The sheet carries the locked key and nothing else.
  const dl = src.slice(src.indexOf('function downloadSheet()'), src.indexOf('async function copyText'))
  assert.match(dl, /if \(!lockedKey\) return/)
  assert.match(dl, /code: lockedKey,/)
  // The lock is folded closed and the step before the save has no way back to it.
  assert.match(src, /const \[lockOpen, setLockOpen\] = useState\(false\)/)
  assert.ok(save.includes('{lockOpen && ('), 'the lock opens on request')
  assert.ok(!src.includes('renderProtect') && !/setStep\('protect'\)/.test(src), 'the protect step is gone')
  assert.match(src, /useState\(startAt === 'backup' \? 'save' : startAt\)/, "the account menu's backup opens the same screen")
  // Login still takes both.
  assert.ok(src.includes('Paste your secret key (nsec1…), or your locked key (ncryptsec1…) if you made one.'))
})

await test("an iPhone gets Open in Clave, through Clave's own link (Reed, 2026-12-10)", async () => {
  const apps = await import('../login-widget/src/lib/nostrApps.js')
  const uri = 'nostrconnect://abc123?relay=wss%3A%2F%2Frelay.example&secret=s1&name=OnlyBoosts'
  assert.equal(apps.claveConnectLink(uri), `https://clave.casa/connect/?uri=${encodeURIComponent(uri)}`)
  assert.equal(new URL(apps.claveConnectLink(uri)).searchParams.get('uri'), uri, 'Clave reads the request back whole')
  assert.equal(apps.claveConnectLink('bunker://x'), null)
  assert.equal(apps.claveConnectLink(''), null)
  const src = read('login-widget/src/components/LoginScreen.jsx')
  assert.match(src, /const \[onIos\] = useState\(\(\) => detectPlatform\(\) === 'ios'\)/)
  assert.ok(src.indexOf("const [onIos]") < src.indexOf('{qrUri && onIos && claveConnectLink(qrUri) && ('), 'declared above its first read')
  assert.ok(src.includes('Open in Clave'))
})

await test("a copy is not a backup: only I've saved it, the locked sheet or Drive marks it (2026-12-12)", () => {
  const src = read('login-widget/src/components/OnboardingModal.jsx')
  const copy = src.slice(src.indexOf('async function copyText'), src.indexOf('async function backupToDrive'))
  assert.ok(!copy.includes('noteBackedUp'), 'Copy alone must not mark the account backed up')
  assert.match(copy, /setKeyTaken\(which\)/)
  // The press exists beside each key, and it is what marks it.
  const confirm = src.slice(src.indexOf('const confirmSaved = '), src.indexOf('const renderSave = () => ('))
  assert.ok(confirm.includes('onClick={() => noteBackedUp()}') && confirm.includes('I&rsquo;ve saved it'))
  assert.ok(confirm.includes('!backedUp'), 'the press goes once the backup is taken')
  const save = src.slice(src.indexOf('const renderSave = () => ('), src.indexOf('const walletSaved = '))
  assert.ok(save.includes("{confirmSaved('plain')}") && save.includes("{confirmSaved('code')}"))
  // Declared above their first read (no linter here; see test-boost-modal-render.mjs).
  assert.ok(src.indexOf("const [keyTaken, setKeyTaken] = useState('')") < src.indexOf('setKeyTaken(which)'))
  assert.ok(src.indexOf('const confirmSaved = ') < src.indexOf("{confirmSaved('plain')}"))
  // The sheet and Drive still count: each is a kept copy.
  assert.match(src, /noteBackedUp\('sheet'\)/)
  assert.match(src, /noteBackedUp\('drive'\)/)
})

await test('the nudge bar: a key this website holds first, then the starter wallet, each snoozed for a week (2026-12-12)', async () => {
  const n = await import('../login-widget/src/lib/nudges.js')
  const none = () => false
  assert.equal(n.nudgeFor({ pubkey: null, keyHeld: 'pasted', starterPaying: true, snoozed: none }), null, 'nobody signed in, no bar')
  assert.equal(n.nudgeFor({ pubkey: 'a', keyHeld: 'pasted', starterPaying: true, snoozed: none }), 'signer')
  // Reed, 2026-12-12: an account created here is told too ("no matter where you created it").
  assert.equal(n.nudgeFor({ pubkey: 'a', keyHeld: 'saved', starterPaying: true, snoozed: none }), 'signer', 'a created account gets the key line')
  assert.equal(n.nudgeFor({ pubkey: 'a', keyHeld: null, starterPaying: true, snoozed: none }), 'wallet')
  assert.equal(n.nudgeFor({ pubkey: 'a', keyHeld: 'saved', starterPaying: true, snoozed: (k) => k === 'signer' }), 'wallet', 'a snoozed key line lets the wallet line through')
  assert.equal(n.nudgeFor({ pubkey: 'a', keyHeld: null, starterPaying: false, snoozed: none }), null)
  assert.equal(n.nudgeFor({ pubkey: 'a', keyHeld: 'something', starterPaying: false, snoozed: none }), null, 'only the two known cases')
  const storage = memoryStorage()
  const t0 = Date.UTC(2026, 11, 12)
  assert.equal(n.isSnoozed('wallet', 'a', { now: t0, storage }), false)
  n.snooze('wallet', 'a', { now: t0, storage })
  assert.equal(n.isSnoozed('wallet', 'a', { now: t0 + 1000, storage }), true)
  assert.equal(n.isSnoozed('wallet', 'b', { now: t0 + 1000, storage }), false, 'per account')
  assert.equal(n.isSnoozed('signer', 'a', { now: t0 + 1000, storage }), false, 'per line')
  assert.equal(n.isSnoozed('wallet', 'a', { now: t0 + n.NUDGE_SNOOZE_DAYS * 86400000 + 1, storage }), false, 'it comes back')
  // The host: a created account is 'saved', any other key-held signer 'pasted', and both reach the bar.
  const idx = read('login-widget/src/index.jsx')
  const host = idx.slice(idx.indexOf('function keyHeldFor('), idx.indexOf('let mounted = false'))
  assert.match(host, /saved\?\.method === 'local' && saved\.pubkey === pk\) return 'saved'/)
  assert.match(host, /s instanceof NDKPrivateKeySigner && s\.pubkey === pk \? 'pasted' : null/)
  assert.match(host, /keyHeld,\n/, 'the host hands keyHeld to nudgeFor')
  assert.match(host, /held=\{keyHeld\}/, 'the bar is told which words to use')
  // Above the site's bar, the slim notice Reed pointed at (2026-12-12).
  assert.ok(idx.includes("topNav.before(nudgeEl)") && idx.includes("nudgeEl.className = 'lb-w'"), 'mounted above the bar, in the widget scope')
  assert.ok(!idx.includes('topNav.after(nudgeEl)'))
  const bar = read('login-widget/src/components/NudgeBar.jsx')
  // Reed's words in the "Why?" window, both cases.
  assert.match(bar, /Your secret key \(nsec\) is not a password; it&rsquo;s what protects your Nostr identity/)
  assert.match(bar, /The more secure and convenient best practice is to use a signer app/)
  // A pasted key is held by the open tab and never saved (Reed's correction, 2026-12-12).
  assert.match(bar, /Your key is currently held in this browser tab and not with OnlyBoosts, so you will need to paste it again each visit/)
  // A created account's key is saved in this browser, and signing out removes it.
  // Round two (Reed, 2026-12-12): what to consider, then "Why? · Not now" together.
  assert.match(bar, /signer: 'You logged in by pasting your secret key; consider using a signer app\.'/)
  assert.match(bar, /signerSaved: 'Your secret key is saved in this browser; consider using a signer app\.'/)
  assert.match(bar, /wallet: 'You are boosting from the starter wallet; consider using a standalone wallet\.'/)
  assert.doesNotMatch(bar, />\s*Show me how\s*</, 'the link reads Why?')
  const line = bar.slice(bar.indexOf('{nudgeLine(kind, held)}'), bar.indexOf('</p>', bar.indexOf('{nudgeLine(kind, held)}')))
  assert.ok(line.indexOf('<WhyLink onClick={onWhy} />') > 0 && line.indexOf('Not now') > line.indexOf('<WhyLink'), 'Not now sits in the same line, right after Why?')
  assert.match(line, /onClick=\{onSnooze\}/, 'and it is the snooze')
  // Reed, the same round: "Why?" read bigger than its sentence. The widget has
  // no preflight, so a button keeps the browser's font unless told to inherit.
  const why = bar.slice(bar.indexOf('export function WhyLink('), bar.indexOf('export default function NudgeBar('))
  const buttons = [...line.matchAll(/<button[\s\S]*?className="([^"]*)"/g), ...why.matchAll(/<button[\s\S]*?className="([^"]*)"/g)].map((m) => m[1])
  assert.equal(buttons.length, 2, 'Why? and Not now')
  assert.match(why, />\s*Why\?\s*</)
  for (const c of buttons) {
    assert.match(c, /\[font:inherit\]/, 'the line\'s own font')
    assert.doesNotMatch(c, /font-(semibold|bold|medium)|text-(xs|sm|base)|decoration-2/, 'no weight, size or heavy underline of its own')
  }
  // Round three (Reed, 2026-12-12): the strip's line is centred.
  const barFn = bar.slice(bar.indexOf('export default function NudgeBar('), bar.indexOf('export function NudgeHowWindow('))
  assert.match(barFn, /py-1\.5 flex items-center justify-center gap-2\.5/)
  assert.match(barFn, /<p className="min-w-0 m-0 text-center /)
  assert.doesNotMatch(barFn, /flex-1/, 'nothing pushes the line to one side')
  // And the two lines stay in the account menu for good, one each where it
  // belongs, their "Why?" opening the bar's window through the host, which
  // owns it, so it opens after "Not now" too.
  const widgetIdx = read('login-widget/src/index.jsx')
  assert.match(widgetIdx, /const nudges = \{\s*signer: keyHeld \? nudgeLine\('signer', keyHeld\) : null,\s*wallet: starterPayingOf\(walletStatus\) \? nudgeLine\('wallet'\) : null,\s*\}/)
  assert.match(widgetIdx, /nudges=\{nudges\}\s*onWhy=\{\(kind\) => openNudgeHow\(kind\)\}/)
  const nh = widgetIdx.slice(widgetIdx.indexOf('function NudgeHost('), widgetIdx.indexOf('let mounted = false'))
  assert.match(nh, /nudgeHowListeners\.add\(setHow\)/)
  assert.match(nh, /onWhy=\{\(\) => setHow\(kind\)\}/)
  assert.match(nh, /\{how && \(\s*<NudgeHowWindow\s*kind=\{how\}\s*saved=\{how === 'signer' && keyHeld === 'saved'\}/, 'the window is the host\'s, not the bar\'s')
  assert.doesNotMatch(barFn, /HowModal|howOpen/, 'the bar does not own it, so a snoozed bar cannot take it away')
  const menu = read('login-widget/src/components/IdentityDropdown.jsx')
  // Round five (Reed, the same day): both lines stacked in one band, "where
  // you have the nsec warning", under Edit profile; the key line first.
  const bandAt = menu.indexOf('{!signedOut && (nudges?.signer || nudges?.wallet) && (')
  assert.ok(bandAt > menu.indexOf('Edit profile') && bandAt < menu.indexOf('{/* Wallet section */}'), 'the band sits under Edit profile, above the wallet section')
  const band = menu.slice(bandAt, menu.indexOf('{/* ⚠️ A CREATED ACCOUNT'))
  assert.match(band, /\{nudges\.signer && \(\s*<p [^>]*>\s*\{nudges\.signer\}\{' '\}\s*<WhyLink onClick=\{\(\) => \{ onClose\(\); onWhy\?\.\('signer'\) \}\} \/>/)
  assert.match(band, /\{nudges\.wallet && \(\s*<p [^>]*>\s*\{nudges\.wallet\}\{' '\}\s*<WhyLink onClick=\{\(\) => \{ onClose\(\); onWhy\?\.\('wallet'\) \}\} \/>/)
  assert.ok(band.indexOf('{nudges.signer}') < band.indexOf('{nudges.wallet}'), 'the key line first')
  assert.ok(!menu.slice(menu.indexOf('{/* Wallet section */}')).includes('nudges'), 'the wallet section no longer has a copy')
  assert.equal(menu.split('{nudges.wallet}').length - 1, 1, 'one wallet line in the menu')
  assert.equal(menu.split('{nudges.signer}').length - 1, 1, 'one key line in the menu')
  assert.doesNotMatch(band, /isSnoozed/, 'never hidden by Not now')
  const widget = read('login-widget/src/components/IdentityWidget.jsx')
  assert.match(widget, /nudges=\{nudges\}\s*onWhy=\{onWhy\}/)
  assert.match(bar, /Your account was created here, so your key is saved in this browser and not with OnlyBoosts\./)
  assert.match(bar, /Copy your key from the account menu under your name, and import it into the signer\./)
  assert.match(bar, /Sign out here, which removes the key from this browser/)
  assert.match(bar, /if \(kind === 'signer'\) return held === 'saved' \? LINES\.signerSaved : LINES\.signer/)
  assert.ok(!/stored in your browser/.test(bar))
  assert.match(bar, /not to your login method/)
  assert.match(bar, /The starter wallet built into OnlyBoosts is easy to set up but is not easy to use outside of\s+OnlyBoosts/)
  assert.match(bar, /<WalletGroups \/>/, 'the wallets come from the one shared list')
  // A link coloured --brand-dd fails on the dark ground; the text is --ink.
  const strip = bar.slice(bar.indexOf('role="region"'), bar.indexOf('export function NudgeHowWindow('))
  assert.ok(strip.length > 200 && strip.length < 4000, 'the strip slice is the strip')
  assert.ok(!/text-\[var\(--brand-dd/.test(strip), 'no --brand-dd text in the strip')
  const built = read('assets/widgets/login-widget.js')
  for (const s of ['lb-nudge-host', 'lb_nudge_v1', 'Move to a Standalone Wallet', 'Why?', 'consider using a signer app', 'consider using a standalone wallet', 'saved it', 'Run a Node: Most Compatible', 'No Node Solutions: Less Compatible', 'Your secret key is saved in this browser', 'which removes the key from this browser']) assert.ok(built.includes(s), s)
})

await test('a Lightning address on the bio step, and only a real one (Reed, 2026-12-12)', async () => {
  assert.equal(acct.cleanLud16(''), '')
  assert.equal(acct.cleanLud16('   '), '')
  assert.equal(acct.cleanLud16(' Reed@GetAlby.com '), 'reed@getalby.com')
  assert.equal(acct.cleanLud16('lightning:reed@getalby.com'), 'reed@getalby.com')
  assert.equal(acct.cleanLud16('reed_1.b+x@my-wallet.co.uk'), 'reed_1.b+x@my-wallet.co.uk')
  for (const bad of ['reed', 'reed@', '@getalby.com', 'reed@getalby', 'reed @getalby.com', 'lnurl1dp68gurn8ghj7', 'a@b@c.com']) {
    assert.equal(acct.cleanLud16(bad), null, bad)
  }
  assert.equal(acct.profileContent({ name: 'A', lud16: 'A@B.com' }).lud16, 'a@b.com')
  assert.ok(!('lud16' in acct.profileContent({ name: 'A', lud16: '' })), 'blank publishes nothing')
  assert.ok(!('lud16' in acct.profileContent({ name: 'A', lud16: 'nope' })), 'a mistyped one publishes nothing')
  const [k0] = acct.signNewAccountEvents(acct.newAccountKey().secret, { name: 'A', lud16: 'a@b.com' })
  assert.equal(JSON.parse(k0.content).lud16, 'a@b.com')
  const ob = read('login-widget/src/components/OnboardingModal.jsx')
  assert.match(ob, /signNewAccountEvents\(key\.secret, \{ name: n, picture, about: a, lud16: l \}\)/)
  assert.match(ob, /'Create account', createAccount, \{ disabled: lud16Bad \}\)/, 'a mistyped address holds Create account')
  assert.ok(ob.indexOf('const lud16Bad') < ob.indexOf('const renderAbout'), 'declared above its first read')
})

await test('Edit profile writes only what moved, over the newest profile found (Reed, 2026-12-12)', async () => {
  const pe = await import('../login-widget/src/lib/profileEdit.js')
  const longAbout = 'Podcasts, music and sats. '.repeat(20).trim()   // longer than the sign-up's 300
  const base = {
    name: 'reed', display_name: 'Reed L', about: longAbout, picture: 'https://img.example/r.jpg',
    banner: 'https://img.example/b.jpg', website: 'https://example.com', nip05: 'reed@example.com',
    lud06: 'lnurl1xyz', lud16: 'reed@getalby.com', bot: false, custom: { nested: [1, 2] },
  }
  const initial = pe.formFromContent(base)
  assert.deepEqual(initial, { name: 'Reed L', picture: 'https://img.example/r.jpg', about: longAbout, lud16: 'reed@getalby.com' })
  // Nothing moved: nothing to write, and the content is the base exactly.
  let r = pe.mergeProfile(base, initial, { ...initial })
  assert.deepEqual(r.changed, [])
  assert.equal(JSON.stringify(r.content), JSON.stringify(base))
  // Typed and undone, or only spaces added: still nothing.
  r = pe.mergeProfile(base, initial, { ...initial, name: ' Reed L ', about: longAbout + '  ' })
  assert.deepEqual(r.changed, [])
  // A new name: display_name moves; a `name` that was a handle stays.
  r = pe.mergeProfile(base, initial, { ...initial, name: 'Reed LaBarge' })
  assert.deepEqual(r.changed, ['name'])
  assert.equal(r.content.display_name, 'Reed LaBarge')
  assert.equal(r.content.name, 'reed', 'the handle is not the display name, so it stays')
  for (const k of ['banner', 'website', 'nip05', 'lud06', 'lud16', 'about', 'picture', 'bot', 'custom']) {
    assert.deepEqual(r.content[k], base[k], `${k} untouched`)
  }
  // Where `name` was the display name (as a sign-up here writes it), both move.
  const same = { name: 'Ann', display_name: 'Ann', displayName: 'Ann' }
  r = pe.mergeProfile(same, pe.formFromContent(same), { ...pe.formFromContent(same), name: 'Annie' })
  assert.deepEqual([r.content.name, r.content.display_name, r.content.displayName], ['Annie', 'Annie', 'Annie'])
  // A long bio written elsewhere is never cut by opening it here.
  assert.ok(pe.editCaps(initial).about >= longAbout.length)
  r = pe.mergeProfile(base, initial, { ...initial, lud16: 'new@wallet.com' })
  assert.equal(r.content.about, longAbout)
  assert.deepEqual(r.changed, ['lud16'])
  // Cleared fields leave the profile; a mistyped address throws.
  r = pe.mergeProfile(base, initial, { ...initial, lud16: '', picture: '', about: '' })
  assert.deepEqual(r.changed.sort(), ['about', 'lud16', 'picture'])
  assert.ok(!('lud16' in r.content) && !('picture' in r.content) && !('about' in r.content))
  assert.equal(r.content.lud06, 'lnurl1xyz', 'the other payment field is not ours to remove')
  assert.throws(() => pe.mergeProfile(base, initial, { ...initial, lud16: 'reed@' }))
  // The newest event wins, the lowest id on a tie (NIP-01); a replacement is newer.
  const ev = (id, t) => ({ id, created_at: t, kind: 0, content: '{}' })
  assert.equal(pe.newestEvent([ev('b', 5), ev('c', 9), ev('a', 9)]).id, 'a')
  assert.equal(pe.newestEvent([]), null)
  assert.equal(pe.createdAtFor(5000, 100), 5001)
  assert.equal(pe.createdAtFor(100, 5000), 5000)
  assert.equal(pe.parseProfile({ content: '[1]' }), null)
  assert.equal(pe.parseProfile({ content: 'not json' }), null)
  // The modal: the base's tags go back out, the publish needs a relay's yes,
  // and a blank base is the member's own press from the not-found screen.
  const m = read('login-widget/src/components/ProfileEditModal.jsx')
  assert.match(m, /tags: base\?\.tags \|\| \[\]/)
  assert.match(m, /created_at: createdAtFor\(base\?\.created_at\)/)
  assert.match(m, /if \(!ackedWhereRead\(acks\)\) throw/, 'a relay other apps read said yes')
  assert.match(m, /unpublishedFor\(pubkey\)\.filter\(\(e\) => e\.kind === 0\)/, 'a queued sign-up profile counts as found')
  assert.equal((m.match(/onClick=\{startNew\}/g) || []).length, 1)
  assert.ok(m.indexOf("phase === 'missing'") < m.indexOf('onClick={startNew}') && m.indexOf('onClick={startNew}') < m.indexOf("phase === 'form' || phase === 'saving'"), 'Start a new profile lives on the not-found screen only')
  const idx = read('login-widget/src/index.jsx')
  const host = idx.slice(idx.indexOf('function ProfileEditHost('), idx.indexOf('// ── Nudge bar host'))
  assert.match(host, /getNDK\(\)\.getUser\(\{ pubkey: pk \}\)/, 'a new user object, so every host re-renders')
  assert.match(host, /clearUnpublished\(unpublishedFor\(pk\)\.filter\(\(e\) => e\.kind === 0\)/)
  assert.match(idx, /onEditProfile=\{\(\) => api\.openProfileEdit\(\)\}/)
  assert.match(read('login-widget/src/components/IdentityWidget.jsx'), /onEditProfile=\{onEditProfile\}/)
  assert.match(read('login-widget/src/components/IdentityDropdown.jsx'), /onClick=\{\(\) => \{ onClose\(\); onEditProfile\(\) \}\}/)
  const built = read('assets/widgets/login-widget.js')
  for (const s of ['lb-profile-edit-host', 'Finding your current profile', 'Start a new profile', 'Save profile']) assert.ok(built.includes(s), s)
})

await test('Edit profile waits for the member’s write relays, and an old lud16 never holds Save (the Coordinator, 2026-12-13)', async () => {
  const pe = await import('../login-widget/src/lib/profileEdit.js')
  // A pool of relays already connected (status 5), the way NDKRelaySet finds
  // them, and a subscription the test drives: which relays have answered,
  // and when NDK's own quorum end-of-results fires.
  const fakeNdk = (urls) => {
    const relays = new Map(urls.map((u) => [u, { url: u, status: 5 }]))
    const quiet = Object.assign(() => {}, { extend: () => quiet })
    const f = { pool: { relays }, debug: quiet }
    f.subscribe = (filter, opts) => {
      f.opts = opts
      f.sub = { eosesSeen: new Set(), relayFilters: new Map(urls.map((u) => [u, [filter]])), stop() { f.stopped = true } }
      return f.sub
    }
    f.answer = (u) => f.sub.eosesSeen.add(relays.get(u))
    return f
  }
  const PK = 'a'.repeat(64)
  const k0 = (id, t) => ({ id, kind: 0, pubkey: PK, created_at: t, content: '{}' })
  const tick = (ms) => new Promise((r) => setTimeout(r, ms))
  const R = ['wss://one.example/', 'wss://two.example/', 'wss://mine.example/']

  // ⚠️ The case that reverted a field: the quorum is in from two relays, and
  // the newer profile only lives on the member's own relay, still connecting.
  let ndk = fakeNdk(R)
  let p = pe.fetchLatestProfile(ndk, PK, R, { mustHear: ['wss://mine.example'], pollMs: 5, timeoutMs: 2000 })
  ndk.opts.onEvent(k0('old', 100)); ndk.answer(R[0]); ndk.answer(R[1]); ndk.opts.onEose()
  await tick(30)
  ndk.opts.onEvent(k0('new', 200)); ndk.answer(R[2])
  let r = await p
  assert.equal(r.event.id, 'new', 'the write relay’s newer profile is read, not the quorum’s older one')
  assert.equal(r.complete, true)
  assert.ok(ndk.stopped, 'the subscription is closed')

  // Every relay answered: done at once, without waiting on NDK's quorum.
  ndk = fakeNdk(R)
  p = pe.fetchLatestProfile(ndk, PK, R, { pollMs: 5, timeoutMs: 2000 })
  for (const u of R) ndk.answer(u)
  const t0 = Date.now()
  r = await p
  assert.ok(Date.now() - t0 < 500 && r.complete === true)

  // No write relays known: the quorum alone ends it, as before.
  ndk = fakeNdk(R)
  p = pe.fetchLatestProfile(ndk, PK, R, { pollMs: 5, timeoutMs: 2000 })
  ndk.opts.onEvent(k0('q', 50)); ndk.answer(R[0]); ndk.answer(R[1]); ndk.opts.onEose()
  r = await p
  assert.equal(r.event.id, 'q')
  assert.equal(r.complete, false, 'not every relay answered')

  // A write relay that never answers costs the wait, then the read ends with what it has.
  ndk = fakeNdk(R)
  p = pe.fetchLatestProfile(ndk, PK, R, { mustHear: ['wss://mine.example/'], pollMs: 5, timeoutMs: 120 })
  ndk.opts.onEvent(k0('q', 50)); ndk.answer(R[0]); ndk.answer(R[1]); ndk.opts.onEose()
  r = await p
  assert.equal(r.event.id, 'q')
  assert.equal(r.complete, false)

  // The modal passes the write relays it just added, and NDK's quorum no longer closes the read.
  const m = read('login-widget/src/components/ProfileEditModal.jsx')
  assert.match(m, /const writeRelays = await ensureUserWriteRelays\(ndk, pubkey\)\.catch\(\(\) => \[\]\)/)
  assert.match(m, /fetchLatestProfile\(ndk, pubkey, \[\.\.\.urls\], \{ mustHear: writeRelays \|\| \[\] \}\)/)
  const src = read('login-widget/src/lib/profileEdit.js')
  assert.match(src, /closeOnEose: false/)
  assert.doesNotMatch(src, /onEose: \(\) => finish\(true\)/)

  // An existing address the rule refuses (an LNURL in lud16) never holds Save,
  // and is written back exactly as it was when another field changes.
  const base = { name: 'Ann', display_name: 'Ann', lud16: 'LNURL1DP68GURN8GHJ7' }
  const initial = pe.formFromContent(base)
  const out = pe.mergeProfile(base, initial, { ...initial, name: 'Annie' })
  assert.deepEqual(out.changed, ['name'])
  assert.equal(out.content.lud16, base.lud16)
  assert.match(m, /const lud16Bad = form\.lud16 !== initial\.lud16 && cleanLud16\(form\.lud16\) === null/)
  assert.ok(m.indexOf('const lud16Bad') < m.indexOf('const canSave'), 'declared above its first read')
})

await test("OnlyBoosts' own relay takes a copy of every profile, and its OK alone is not \"published\" (2026-12-13)", async () => {
  const n = await import('../login-widget/src/lib/ndk.js')
  assert.equal(n.PUBLISH_RELAYS[0], 'wss://relay.onlyboosts.social', 'first in the publish set')
  for (const u of ['wss://relay.onlyboosts.social', 'wss://RELAY.onlyboosts.social/', ' wss://relay.onlyboosts.social// ']) assert.equal(n.isUnreadRelay(u), true, u)
  for (const u of ['wss://nos.lol/', 'wss://relay.onlyboosts.social.example.com', 'nonsense', null]) assert.equal(n.isUnreadRelay(u), false, String(u))
  // NDK hands back a Set of relays; one URL in either form.
  assert.equal(n.ackedWhereRead(new Set([{ url: 'wss://relay.onlyboosts.social/' }])), false, 'its OK alone')
  assert.equal(n.ackedWhereRead(new Set([{ url: 'wss://relay.onlyboosts.social/' }, { url: 'wss://nos.lol/' }])), true)
  assert.equal(n.ackedWhereRead(['wss://relay.ditto.pub']), true)
  assert.equal(n.ackedWhereRead(new Set()), false)
  assert.equal(n.ackedWhereRead(undefined), false)
  // Every path that reports "published" asks the same question.
  const b = read('login-widget/src/lib/boostagram.js')
  assert.ok(b.includes('return { published: ackedWhereRead(ackd), relays }'), 'publishSignedEvent: boost notes, the new account’s 0 and 10002')
  assert.ok(b.includes('published = ackedWhereRead(ackd)'), 'publishBoostShareNote')
  // A boost note is the exception: the collector's scan reads the relay, so
  // its OK alone is enough for the edge ingest (CORE_RELAYS, 2026-12-13).
  const one = b.slice(b.indexOf('export async function publishSignedKindOne('), b.indexOf('export async function publishSignedEvent('))
  assert.ok(one.includes('return { published: r.relays.length > 0 }') && !/return \{ published: r\.published/.test(one), 'publishSignedKindOne counts any relay')
  assert.ok(!/ackd\.size > 0/.test(b), 'no bare count left')
  const m = read('login-widget/src/components/ProfileEditModal.jsx')
  assert.ok(m.includes('if (!ackedWhereRead(acks)) throw'), 'Save')
  // The read is not asked of it: empty and fast, it would count toward the quorum.
  const del = m.indexOf('for (const u of [...urls]) if (isUnreadRelay(u)) urls.delete(u)')
  assert.ok(del > m.indexOf('urls.add(u)') && del < m.indexOf('await fetchLatestProfile('), 'removed after the pool is added, before the read')
})

console.log(`\n${passed} passed`)

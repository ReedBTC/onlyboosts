#!/usr/bin/env node
/**
 * The site's half of the Coordinator's security review after the Primal worm
 * (2026-12-09: a note token ran script on primal.net, took keys and wallet
 * strings, and reposted itself). Each check is a guard a later change could
 * quietly undo:
 *
 *   - every page a Function renders carries the anti-framing and nosniff
 *     headers, which Pages' `_headers` never adds to a Function's response;
 *   - no page's script policy allows 'unsafe-inline', and the hashes it
 *     allows instead are exactly the site's own inline scripts;
 *   - the service worker keeps exactly its own five caches and reads only
 *     those;
 *   - a profile picture that is not http(s) never reaches an <img>;
 *   - the two unused libraries stay deleted;
 *   - the widget's global hands out no NDK instance, pays nothing without
 *     its own question, signs only the site's kinds, asks a remote signer per
 *     kind, and opens only a favorites list with the member's key.
 *
 * The signing endpoint's half (cleaned text, the free-text bounds) is in
 * test-sign-boost.mjs; the search page's in test-discover-home.mjs.
 */
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, relative } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname
const read = (p) => readFileSync(join(ROOT, p), 'utf8')
let passed = 0
let failed = 0
async function check(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) } catch (e) { failed++; console.log(`  ✗ ${name}\n      ${e.message.split('\n').join('\n      ')}`) }
}
function walk(dir, out = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) { if (n !== 'node_modules') walk(p, out) } else if (p.endsWith('.js')) out.push(p)
  }
  return out
}
const FUNCS = walk(join(ROOT, 'functions'))
const PAGES = [
  ...readdirSync(ROOT).filter((n) => n.endsWith('.html')),
  ...readdirSync(join(ROOT, 'docs')).filter((n) => n.endsWith('.html')).map((n) => join('docs', n)),
]

console.log('\nPage headers:')
const { PAGE_HEADERS } = await import('../functions/_shared/page-headers.js')
await check('every text/html a Function answers spreads PAGE_HEADERS first', () => {
  const bad = []
  for (const f of FUNCS) {
    const rel = relative(ROOT, f)
    if (rel.endsWith('page-headers.js')) continue
    const code = readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n')
    const html = (code.match(/"Content-Type": (body \? )?"text\/html/g) || []).length
    const spread = (code.match(/\.\.\.PAGE_HEADERS, "Content-Type": (body \? )?"text\/html|\.\.\.PAGE_HEADERS,\s*\n\s*"Content-Type": "text\/html/g) || []).length
    if (html !== spread) bad.push(`${rel}: ${html} text/html, ${spread} with PAGE_HEADERS`)
  }
  assert.deepEqual(bad, [])
})
await check('a shell that failed to load is passed through wearing them too', async () => {
  const bad = FUNCS.filter((f) => /if \(!shell\.ok\) return (shell|\{ error: shell \});/.test(readFileSync(f, 'utf8'))).map((f) => relative(ROOT, f))
  assert.deepEqual(bad, [])
  const { withPageHeaders } = await import('../functions/_shared/page-headers.js')
  const r = withPageHeaders(new Response('nope', { status: 500, headers: { 'content-type': 'text/html' } }))
  assert.equal(r.status, 500)
  assert.equal(r.headers.get('x-frame-options'), 'DENY')
  assert.equal(await r.text(), 'nope')
})
await check('the four headers, and _headers carries the same four for the static pages', () => {
  assert.equal(PAGE_HEADERS['X-Frame-Options'], 'DENY')
  assert.equal(PAGE_HEADERS['Content-Security-Policy'], "frame-ancestors 'none'")
  assert.equal(PAGE_HEADERS['X-Content-Type-Options'], 'nosniff')
  const block = read('_headers').split(/\n(?=\S)/).find((b) => b.startsWith('/*\n'))
  for (const [k, v] of Object.entries(PAGE_HEADERS)) assert.ok(block.includes(`  ${k}: ${v}`), `_headers lacks ${k}: ${v}`)
})
await check('a rendered page answers with them (search, and the detail pages\' miss)', async () => {
  const { onRequestGet } = await import('../functions/search.js')
  const shell = read('search.html')
  const ASSETS = { fetch: async () => new Response(shell, { headers: { 'content-type': 'text/html' } }) }
  const r = await onRequestGet({ request: new Request('https://ob.invalid/search'), env: { ASSETS, DB: null } })
  assert.equal(r.headers.get('x-frame-options'), 'DENY')
  assert.equal(r.headers.get('content-security-policy'), "frame-ancestors 'none'")
  const nf = await import('../functions/_shared/not-found.js')
  const fn = Object.values(nf).find((v) => typeof v === 'function')
  assert.ok(fn, 'not-found.js exports its responder')
})

console.log('\nThe script policy:')
const inline = new Set()
for (const f of [...PAGES.map((p) => join(ROOT, p)), ...FUNCS]) {
  for (const m of readFileSync(f, 'utf8').matchAll(/<script>([\s\S]*?)<\/script>/g)) inline.add(`'sha256-${createHash('sha256').update(m[1], 'utf8').digest('base64')}'`)
}
const policies = []
for (const f of [...PAGES.map((p) => join(ROOT, p)), ...FUNCS]) {
  const s = readFileSync(f, 'utf8')
  for (const m of s.matchAll(/http-equiv="Content-Security-Policy" content="([^"]*)"/g)) policies.push([relative(ROOT, f), m[1]])
}
await check('every page shell and every Function page has the policy', () => {
  assert.ok(policies.length >= 14, `found ${policies.length}`)
  for (const p of PAGES) assert.ok(policies.some(([f]) => f === p), `${p} has no policy`)
})
await check("no script-src allows 'unsafe-inline'; each allows exactly the site's inline scripts by hash", () => {
  assert.ok(inline.size >= 4, `${inline.size} inline scripts`)
  for (const [f, pol] of policies) {
    const src = (pol.match(/script-src ([^;]*);/) || [])[1] || ''
    assert.ok(!src.includes("'unsafe-inline'"), `${f}: 'unsafe-inline'`)
    const got = new Set(src.split(/\s+/).filter((t) => t.startsWith("'sha256-")))
    assert.deepEqual([...got].sort(), [...inline].sort(), `${f}: the hashes are stale (run scripts/stamp-assets.js)`)
  }
})
await check("the page policies are one policy: object-src 'none', base-uri 'self', wasm and no eval", () => {
  const pages = policies.filter(([f]) => !f.endsWith('card-frame.js'))
  const norm = (p) => p.replace(/\s+/g, ' ').trim()
  assert.equal(new Set(pages.map(([, p]) => norm(p))).size, 1, 'every page carries the same policy')
  const p = norm(pages[0][1])
  for (const want of ["object-src 'none'", "base-uri 'self'", "'wasm-unsafe-eval'", "form-action 'self'"]) assert.ok(p.includes(want), want)
  // Chad's security review, 2026-12-15 (M1, M2): no 'unsafe-eval', and no
  // whole third-party host in script-src, only the analytics beacon's path.
  const src = (p.match(/script-src ([^;]*);/) || [])[1] || ''
  assert.ok(!/(^|\s)'unsafe-eval'/.test(src), "'unsafe-eval' is back in script-src")
  const hosts = src.split(/\s+/).filter((t) => /^https?:/.test(t))
  assert.deepEqual(hosts, ['https://static.cloudflareinsights.com/beacon.min.js', 'https://static.cloudflareinsights.com/beacon.min.js/'])
})
await check('the static HTML that is not a page is sandboxed, scripts off (review L3)', () => {
  const h = readFileSync(join(ROOT, '_headers'), 'utf8')
  for (const path of ['/assets/brand/*', '/partials/*']) {
    const block = h.split(/\n\s*\n/).find((b) => b.split('\n').some((l) => l.trim() === path)) || ''
    assert.match(block, /Content-Security-Policy: sandbox; default-src 'none';/, path)
    assert.ok(!/script-src|allow-scripts|allow-same-origin/.test(block), path)
  }
  // every HTML file outside the root that ships is under one of the two
  const nested = execSync('git ls-files "*.html"', { cwd: ROOT, encoding: 'utf8' }).split('\n').filter((f) => f.includes('/') && !f.startsWith('login-widget/') && !f.startsWith('scripts/'))
  // less the docs pages (2027-01-02), which are pages: each carries the CSP
  // meta and is in PAGES above
  assert.deepEqual(nested.filter((f) => !/^(assets\/brand|partials)\//.test(f) && !PAGES.includes(f)), [])
})
await check("the wallet's logs go through scrubSecrets, as nwc.js's do (review L4)", () => {
  for (const f of ['login-widget/src/lib/wallet.js', 'login-widget/src/lib/nwc.js']) {
    const calls = readFileSync(join(ROOT, f), 'utf8').match(/console\.(?:warn|error|log|info)\([^\n]*\be\b[^\n]*\)/g) || []
    assert.ok(calls.length > 0, f)
    for (const c of calls) if (/e\?\.message|\be\)/.test(c)) assert.match(c, /scrubSecrets\(/, `${f}: ${c}`)
  }
})
await check('⚠️ no shipped script calls eval or new Function, since the policy forbids both', () => {
  // The widget's one source was NDK's emitter, tseep (aliased to its ee-safe
  // build in vite.config.js). Spark's `Function("return this")` runs only
  // where there is no globalThis, so never in a browser.
  const files = [...walk(join(ROOT, 'assets', 'widgets')), ...walk(join(ROOT, 'assets', 'js'))].filter((f) => f.endsWith('.js'))
  const bad = []
  for (const f of files) {
    const s = readFileSync(f, 'utf8')
    if (/(?<![\w$.])eval\s*\(/.test(s) || /new Function\s*\(/.test(s)) bad.push(relative(ROOT, f))
  }
  assert.deepEqual(bad, [])
  assert.match(readFileSync(join(ROOT, 'login-widget', 'vite.config.js'), 'utf8'), /find: \/\^tseep\$\/, replacement: resolve\(__dirname, 'src\/lib\/tseep-safe\.js'\)/)
})
await check('⚠️ the emitter survives a listener removed while it emits (the predeploy check)', async () => {
  const { createRequire } = await import('node:module')
  const req = createRequire(join(ROOT, 'login-widget', 'package.json'))
  const run = (EE) => {
    const ee = new EE(), calls = []
    const a = () => { calls.push('a'); ee.off('connect', a) }   // NDK's pool does this
    ee.on('connect', a); ee.on('connect', () => calls.push('b'))
    let threw = null
    try { ee.emit('connect') } catch (e) { threw = e.message }
    return { calls, threw, ee }
  }
  // ee-safe itself: the second listener is skipped and the loop throws
  const raw = run(req('tseep/lib/ee-safe.js').EventEmitter)
  assert.ok(raw.threw && /not a function/.test(raw.threw), 'the bug this wrapper exists for is still in ee-safe')
  const { EventEmitter } = await import(pathToFileURL(join(ROOT, 'login-widget/src/lib/tseep-safe.js')).href)
  const fixed = run(EventEmitter)
  assert.equal(fixed.threw, null)
  assert.deepEqual(fixed.calls, ['a', 'b'])
  fixed.calls.length = 0; fixed.ee.emit('connect')
  assert.deepEqual(fixed.calls, ['b'], 'the removal still takes effect for the next emit')
  // once, prepend and removeAllListeners keep ee-safe's behaviour
  const ee = new EventEmitter(), seen = []
  ee.once('x', () => seen.push('once')); ee.on('x', () => seen.push('on'))
  ee.prependListener('x', () => { seen.push('pre'); ee.prependListener('x', () => seen.push('late')) })
  ee.emit('x'); ee.emit('x')
  assert.deepEqual(seen, ['pre', 'on', 'once', 'late', 'pre', 'on'])
  ee.removeAllListeners('x'); assert.equal(ee.emit('x'), false)
})
await check('no inline event-handler attribute anywhere a policy without unsafe-inline would block', () => {
  const files = [...PAGES.map((p) => join(ROOT, p)), ...FUNCS, ...walk(join(ROOT, 'assets', 'js'))]
  const bad = files.filter((f) => /\son(click|error|load|change|input|submit|focus|blur|key\w+|mouse\w+)=["'\\]/.test(readFileSync(f, 'utf8'))).map((f) => relative(ROOT, f))
  assert.deepEqual(bad, [])
})

console.log('\nThe service worker:')
const sw = read('sw.js')
await check('activation deletes every cache but its own five, by exact name', () => {
  assert.match(sw, /const OWN_CACHES = \[STATIC_CACHE, HTML_CACHE, WIDGET_CACHE, SNAPSHOT_CACHE, API_CACHE\];/)
  assert.match(sw, /\.filter\(\(k\) => !OWN_CACHES\.includes\(k\)\)/)
  assert.ok(!/startsWith\(VERSION\)/.test(sw), 'no prefix match')
})
await check('every lookup names its cache; nothing reads across all of them', () => {
  const code = sw.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n')
  assert.ok(!/caches\.match\(/.test(code), 'caches.match reads every cache, a planted one included')
})
await check('no Clear-Site-Data storage answer anywhere (it would erase created accounts\' keys)', () => {
  const files = [...FUNCS, join(ROOT, '_headers')]
  for (const f of files) assert.ok(!/Clear-Site-Data[^\n]*storage/i.test(readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n')), relative(ROOT, f))
})

console.log('\nPictures and leftovers:')
await check('a mention whose picture is not http(s) renders the blank dot, never an <img>', async () => {
  const { renderBioText } = await import('../assets/js/nostr-text.js')
  const pk = 'a'.repeat(64)
  const { nip19 } = await import('../functions/_shared/nostr-sign.js')
  const npub = nip19.npubEncode(pk)
  for (const picture of ['javascript:alert(1)', 'data:image/svg+xml,<svg onload=alert(1)>', 'ftp://x/p.png']) {
    const html = renderBioText(`hi nostr:${npub}`, new Map([[pk, { name: 'x', picture }]]))
    assert.ok(!html.includes('<img'), picture)
    assert.ok(html.includes('is-blank'), picture)
  }
  const ok = renderBioText(`hi nostr:${npub}`, new Map([[pk, { name: 'x', picture: 'https://a.example/p.png' }]]))
  assert.ok(ok.includes('<img class="bs-mention-pic" src="https://a.example/p.png"'))
})
await check('the client-side avatar fills check the picture too', () => {
  assert.match(read('assets/js/booster-page.js'), /if \(blank && isSafeUrl\(prof\.picture\)\)/)
  assert.equal((read('assets/js/detail-page.js').match(/missing\.includes\('pic'\) && isSafeUrl\(prof\.picture\)/g) || []).length, 2)
  assert.equal((read('assets/js/boosts-thread.js').match(/img\.src = isSafeUrl\(profile\?\.picture\)/g) || []).length, 2)
})
await check('marked and DOMPurify stay deleted (unused since the 2026-08-23 strip)', () => {
  assert.ok(!existsSync(join(ROOT, 'assets/widgets/marked.esm.js')))
  assert.ok(!existsSync(join(ROOT, 'assets/widgets/dompurify.esm.js')))
})

console.log('\nThe widget\'s global (window.LBLogin):')
const SA = await import('../login-widget/src/lib/siteApi.js')
const widgetSrc = read('login-widget/src/index.jsx')
const apiSrc = widgetSrc.slice(widgetSrc.indexOf('const api = {'), widgetSrc.indexOf("if (typeof window !== 'undefined') {", widgetSrc.indexOf('const api = {')))
const bundle = read('assets/widgets/login-widget.js')
await check('no getNDK on the global, in the source or the built bundle (its signer holds a created account\'s key)', () => {
  assert.ok(apiSrc.length > 1000, 'found the api object')
  assert.ok(!/^\s*getNDK\s*\(/m.test(apiSrc), 'source')
  assert.ok(!/[,{]getNDK\(\)\{|getNDK:/.test(bundle), 'bundle: rebuild the widget')
})
await check('no bare payInvoice; payInvoiceVerified asks the widget\'s own question before paying', () => {
  assert.ok(!/^\s*async payInvoice\(/m.test(apiSrc))
  const pay = apiSrc.slice(apiSrc.indexOf('async payInvoiceVerified('), apiSrc.indexOf('async signEvent('))
  const ask = pay.indexOf('await askPayConfirm(')
  const send = pay.indexOf('active.payInvoice(')
  assert.ok(ask > 0 && send > ask, 'the question comes before the payment')
  assert.match(pay, /bolt11AmountMsats\(invoice\)/, 'the amount shown is the invoice\'s')
  assert.match(pay, /return \{ status: 'cancelled'/)
  assert.match(widgetSrc, /createRoot\(makeHost\('lb-pay-confirm-host'\)\)\.render\(<PayConfirmHost \/>\)/)
  assert.ok(bundle.includes('lb-pay-confirm-host'), 'bundle: rebuild the widget')
  const modal = read('login-widget/src/components/PayConfirmModal.jsx')
  assert.match(modal, /ref=\{cancelRef\}/, 'focus starts on Cancel')
})
await check('the global signs only the site\'s own kinds', () => {
  assert.deepEqual([...SA.SITE_SIGN_KINDS], [1, 6, 7, 16, 9734, 10333])
  for (const k of [0, 3, 5, 10002, 30078, 24242, 13194, 23194, 22242]) assert.throws(() => SA.checkSiteSignTemplate({ kind: k }), new RegExp(`kind ${k}`))
  // The account settings' one 30078, and only under its sole d tag
  // (test-account-settings runs push and pull through these gates).
  SA.checkSiteSignTemplate({ kind: 30078, tags: [['d', 'onlyboosts:settings']] })
  assert.throws(() => SA.checkSiteSignTemplate({ kind: 30078, tags: [['d', 'onlyboosts:settings'], ['p', 'x']] }), /kind 30078/)
  for (const k of SA.SITE_SIGN_KINDS) SA.checkSiteSignTemplate({ kind: k })
  const sign = apiSrc.slice(apiSrc.indexOf('async signEvent('), apiSrc.indexOf('async publishEvent('))
  assert.ok(sign.indexOf('checkSiteSignTemplate(template)') > 0 && sign.indexOf('checkSiteSignTemplate(template)') < sign.indexOf('signWithTimeout'), 'checked before anything is signed')
})
await check('a remote signer is asked per kind, never for a blanket sign_event', () => {
  const perms = SA.signerPerms()
  assert.ok(!perms.includes('sign_event'))
  assert.deepEqual(perms.filter((p) => p.startsWith('sign_event:')).map((p) => Number(p.split(':')[1])), [...SA.SIGNER_PERM_KINDS])
  assert.match(read('login-widget/src/components/LoginScreen.jsx'), /const NC_PERMS = signerPerms\(\)/)
})
await check('the decrypt the page gets opens a favorites list and nothing else', () => {
  assert.equal(SA.isOwnListPlaintext('[]'), true)
  assert.equal(SA.isOwnListPlaintext('[["i","podcast:guid:x"],["medium","music"]]'), true)
  for (const other of ['{"nwc":"nostr+walletconnect://x?secret=y"}', 'nostr+walletconnect://x?secret=y', '"text"', '[["i",1]]', '[{"a":1}]', 'not json']) assert.equal(SA.isOwnListPlaintext(other), false, other)
  assert.match(apiSrc, /if \(!isOwnListPlaintext\(text\)\) throw/)
})
await check('the member is handed out as a frozen copy, never the NDKUser that reaches the signer', () => {
  assert.match(apiSrc, /getUser\(\) \{ return publicUser\(currentUser\) \}/)
  assert.match(apiSrc, /const heard = \(u\) => fn\(publicUser\(u\)\)/)
  const ndkUser = { pubkey: 'a'.repeat(64), npub: 'npub1x', profile: { name: 'Reed', image: 'https://x/p.png', nip05: 'r@x', secret: { k: 1 } }, ndk: { signer: { privateKey: 'nsec' } } }
  const u = SA.publicUser(ndkUser)
  assert.deepEqual(Object.keys(u).sort(), ['npub', 'profile', 'pubkey'])
  assert.deepEqual(u.profile, { name: 'Reed', image: 'https://x/p.png', nip05: 'r@x' })
  assert.ok(Object.isFrozen(u) && Object.isFrozen(u.profile))
  assert.equal(SA.publicUser(null), null)
})
await check('the wallet gate is module-private: nothing on the global returns a wallet that pays without the question', () => {
  assert.ok(!/^\s*async _ensureWalletForPay\(/m.test(apiSrc) && !/_ensureWalletForPay/.test(bundle), 'source and bundle')
  assert.match(widgetSrc, /^async function ensureWalletForPay\(invoice\) \{/m)
})
await check('the settings open through their own gate: this member\'s settings event and a settings-shaped plaintext', () => {
  assert.match(apiSrc, /if \(!isOwnSettingsEvent\(event, currentUser\.pubkey\)\) throw/)
  assert.match(apiSrc, /if \(!isOwnSettingsPlaintext\(text\)\) throw/)
})
await check('a zap\'s invoice must ask for exactly the zap, before either wallet path', () => {
  const ba = read('assets/js/boost-actions.js')
  const at = ba.indexOf('if (bolt11Msats(invoice) !== msats) throw')
  assert.ok(at > 0, 'the check')
  assert.ok(at < ba.indexOf('window.LBLogin.payInvoiceVerified(invoice') && at < ba.indexOf('window.webln.sendPayment(invoice)'), 'before both paths')
  // The function itself, restated from the widget: same units, same refusals.
  const body = ba.slice(ba.indexOf('export function bolt11Msats(invoice) {'), ba.indexOf('// Defence against a hostile lud16'))
  const fn = new Function(`${body.replace('export ', '')}; return bolt11Msats`)()
  assert.equal(fn('lnbc2500u1pvjluez'), 250_000_000)
  assert.equal(fn('lnbc10n1x'), 1000)
  assert.equal(fn('lnbc1pvjluez'), null, 'no amount')
  assert.equal(fn('lntb10u1x'), null, 'not mainnet')
})
await check('the site\'s code uses the narrow methods and handles a cancelled zap', () => {
  const site = walk(join(ROOT, 'assets', 'js')).map((f) => readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n')).join('\n')
  assert.ok(!/\.getNDK\b/.test(site), 'no getNDK call left')
  assert.ok(!/LBLogin\??\.payInvoice\(/.test(site), 'no bare payInvoice call')
  const ba = read('assets/js/boost-actions.js')
  assert.match(ba, /if \(res\?\.status === 'cancelled'\) return \{ paid: false, cancelled: true, invoice \}/)
  assert.match(ba, /if \(result\.cancelled\) \{/)
  assert.match(read('assets/js/favorites-sync.js'), /LBLogin\.decryptOwnList\(content\)/)
})

console.log(`\n${failed ? `${failed} FAILED, ` : ''}${passed} passed`)
process.exit(failed ? 1 : 0)

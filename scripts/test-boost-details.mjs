/**
 * Boost Details, from a boost's ⋮ menu (Reed, 2026-12-23).
 *
 * Run: node scripts/test-boost-details.mjs
 *
 * Reed: a little window with "the technical details of the Boost note itself,
 * so you can see things like the timestamp and if we got the intended amount
 * wrong", Helipad's Boost Info as the model. What this holds:
 *
 *   - boost-details.js, run as shipped (its absolute imports pointed at the
 *     repo's own files, the clipboard module stubbed): a real record from
 *     `/api/v1/boosts?id=` renders the time in the reader's zone with UTC and
 *     the unix stamp, the amount with WHERE it came from in the record's own
 *     `src` words, the app by its label, the booster, show and episode with
 *     links and guids, the event id, and the note as written behind a
 *     disclosure; a song split names both sides; an unknown amount says so;
 *     a boost the index does not hold says that; everything is escaped;
 *   - both ⋮ menus (the boost cards', the episode drawer rows') offer it
 *     before Copy nevent and load the module stamped, on the press;
 *   - its styles are in theme.css (every page), with the dark link override.
 */
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8')

// The shipped file, its site-absolute imports pointed at the repo, the
// clipboard module (DOM) stubbed.
const dir = mkdtempSync(join(tmpdir(), 'ob-boostdetails-'))
writeFileSync(join(dir, 'copy-npub.js'), 'export async function copyText() { return true }\nexport function showToast() {}\n')
const src = read('assets/js/boost-details.js')
  .replace(/from '\/assets\/js\/copy-npub\.js\?v=[^']+'/, `from '${pathToFileURL(join(dir, 'copy-npub.js')).href}'`)
  .replace(/from '\/assets\/js\/([a-z-]+\.js)\?v=[^']+'/g, (_, f) => `from '${pathToFileURL(join(ROOT, 'assets/js', f)).href}'`)
writeFileSync(join(dir, 'boost-details.js'), src)
const D = await import(pathToFileURL(join(dir, 'boost-details.js')).href)

let passed = 0
function test(label, fn) {
  try { fn(); passed++; console.log(`ok ${label}`) } catch (e) { console.error(`FAIL ${label}`); throw e }
}

// As /api/v1/boosts?id= answered it on 2026-12-23 (trimmed).
const REC = {
  id: '138ae16ef56360582db5f78672447f2017442b18a628d014481bc96b78bb1985',
  ts: 1798055290, sats: 420, src: 'amount_tag',
  msg: '⚡ Boost ⚡\n\nMujina <b>firmware</b> & more\n\nrev.hodl boosted 420 sats to 137. Mining the Dip from POD256 via BoostMeBitch',
  client: 'BoostMeBitch', client_app: { id: 'boostmebitch', via: null },
  booster: { pk: '4d023ce9dfd75a7f3075b8e8e084008be17a1f750c63b5de721e6ef883adc765', npub: 'npub1f5pre6wl6ad87vr4hr5wppqq30sh58m4p33mthnjreh03qadcajs7gwt3z', name: 'rev.hodl' },
  podcast: { guid: 'c0be02f5-0e88-59a3-84cb-b76041a83264', title: 'POD256 | Bitcoin Mining' },
  episode: { guid: 'da88a51c-9a05-49fa-8d20-151b7b6329ae', title: '137. Mining the Dip' },
}
const OPTS = { locale: 'en-US', timeZone: 'UTC' }

console.log('\nthe window\'s body')
test('the time: the reader\'s zone, UTC and the unix stamp', () => {
  const w = D.whenText(1798055290, OPTS)
  assert.equal(w.utc, '2026-12-23T19:48:10Z')
  assert.equal(w.unix, '1798055290')
  assert.match(w.local, /Wednesday, December 23, 2026/)
  assert.equal(D.whenText(0), null)
  const h = D.boostDetailsHtml(REC, OPTS)
  assert.match(h, /<dt>Time<\/dt><dd>Wednesday, December 23, 2026[^<]*<br><code class="ob-details-mono">2026-12-23T19:48:10Z<\/code> · <code class="ob-details-mono">1798055290<\/code>/)
})
test('the amount, and where it came from in the record\'s own words', () => {
  const h = D.boostDetailsHtml(REC, OPTS)
  assert.match(h, /<dt>Amount<\/dt><dd><strong>420 sats<\/strong><br><span class="ob-details-sub">Read from the note’s amount tag\.<\/span>/)
  assert.match(D.boostDetailsHtml({ ...REC, src: 'zap_receipt', sats: 21000 }, OPTS), /21,000 sats[\s\S]*zap receipt the note quotes/)
  assert.match(D.boostDetailsHtml({ ...REC, src: 't_tag', sats: null }, OPTS), /<strong>Unknown<\/strong>[\s\S]*no amount tag or receipt/)
  assert.match(D.boostDetailsHtml({ ...REC, src: null }, OPTS), /No amount was found on the note\./)
  assert.deepEqual(Object.keys(D.AMOUNT_SOURCE).sort(), ['amount_tag', 'none', 't_tag', 'zap_receipt'], 'every src the collector writes (DATA-API.md)')
})
test('the app, the booster, the show and the episode, each with its guid and link', () => {
  const h = D.boostDetailsHtml(REC, OPTS)
  assert.match(h, /<dt>App<\/dt><dd>BoostMeBitch<br><span class="ob-details-sub">client tag: <code class="ob-details-mono">BoostMeBitch<\/code>/)
  assert.match(h, /<dt>Booster<\/dt><dd><a href="\/booster\/npub1f5pre6wl6ad87vr4hr5wppqq30sh58m4p33mthnjreh03qadcajs7gwt3z">rev\.hodl<\/a>/)
  assert.match(h, /<dt>Show<\/dt><dd><a href="\/show\/c0be02f5-0e88-59a3-84cb-b76041a83264">POD256 \| Bitcoin Mining<\/a><br><code class="ob-details-mono">c0be02f5/)
  assert.match(h, /<dt>Episode<\/dt><dd><a href="\/episode\/da88a51c-9a05-49fa-8d20-151b7b6329ae[^"]*">137\. Mining the Dip<\/a><br><code class="ob-details-mono">da88a51c/)
  assert.match(h, /<dt>Event ID<\/dt><dd><code class="ob-details-mono">138ae16e/)
  assert.match(D.boostDetailsHtml({ ...REC, client_app: { id: 'chadf-relay', via: 'fountain' }, client: null }, OPTS), /<dt>App<\/dt><dd>[^<]* \(via Fountain\)<\/dd>/)
})
test('the note as written, escaped, behind a disclosure', () => {
  const h = D.boostDetailsHtml(REC, OPTS)
  assert.match(h, /<details class="ob-details-raw"><summary>The note as written<\/summary><pre>⚡ Boost ⚡\n\nMujina &lt;b&gt;firmware&lt;\/b&gt; &amp; more/)
  assert.doesNotMatch(h, /<b>firmware/)
  assert.doesNotMatch(D.boostDetailsHtml({ ...REC, msg: '' }, OPTS), /ob-details-raw/)
  assert.match(D.boostDetailsHtml({ ...REC, podcast: { guid: 'g', title: '"><img src=x>' } }, OPTS), /&quot;&gt;&lt;img src=x&gt;/)
})
test('a boost during a song names both sides, from either listing', () => {
  const track = { ...REC, credit: { role: 'track', pct: 50, sats: 210, other: { sats: 210 } } }
  assert.match(D.boostDetailsHtml(track, OPTS), /<dt>During a song<\/dt><dd>210 sats to the song \(50%\), 210 sats to the show<\/dd>/)
  const host = { ...REC, credit: { role: 'host', pct: 25, sats: 315, other: { sats: 105 } } }
  assert.match(D.boostDetailsHtml(host, OPTS), /105 sats to the song \(25%\), 315 sats to the show/)
  assert.doesNotMatch(D.boostDetailsHtml(REC, OPTS), /During a song/)
})
test('a boost the index does not hold says so, with what the card knew', () => {
  const h = D.boostDetailsHtml(null, { eventId: 'abc123', ts: 1798055290, ...OPTS })
  assert.match(h, /not in the OnlyBoosts index/)
  assert.match(h, /2026-12-23T19:48:10Z/)
  assert.match(h, /<dt>Event ID<\/dt><dd><code class="ob-details-mono">abc123<\/code>/)
})

console.log('\nthe menus and the stylesheet')
test('both ⋮ menus offer it before Copy nevent, loading the module stamped on the press', () => {
  const a = read('assets/js/boost-actions.js')
  assert.match(a, /detailsItem\.textContent = 'Boost details'/)
  assert.match(a, /import\('\/assets\/js\/boost-details\.js\?v=ob-v\d+'\)\s*\.then\(\(m\) => m\.openBoostDetails\(ev\.id, \{ pubkey: ev\.pubkey, ts: ev\.created_at \}\)\)/)
  const di = a.indexOf('menu.appendChild(detailsItem)')
  assert.ok(di > 0 && di < a.indexOf('menu.appendChild(copyItem)'), 'in the menu, before Copy nevent')
  const e = read('assets/js/episode-card-actions.js')
  assert.match(e, /el\('button', \{ class: 'pcast-more-item', type: 'button' \}, 'Boost details'\)/)
  assert.match(e, /import\('\/assets\/js\/boost-details\.js\?v=ob-v\d+'\)\s*\.then\(\(m\) => m\.openBoostDetails\(eventId, \{ pubkey, ts: Number\(row\.dataset\.ts\) \|\| 0 \}\)\)/)
  assert.match(e, /menu\.appendChild\(d\)\s*const b = el\('button', \{ class: 'pcast-more-item', type: 'button' \}, 'Copy nevent'\)/, 'in the menu, before Copy nevent')
})
test('the window reads one row by id, and only the row it asked for', () => {
  assert.match(src, /fetch\(`\/api\/v1\/boosts\?id=\$\{encodeURIComponent\(eventId\)\}`/)
  assert.match(src, /j\.boosts\[0\] && j\.boosts\[0\]\.id === eventId \? j\.boosts\[0\] : null/)
})
test('styled in theme.css (every page), the links overridden in dark', () => {
  const css = read('assets/css/theme.css')
  assert.match(css, /\.ob-details \{[\s\S]*background: var\(--surface/)
  assert.match(css, /\.ob-details::backdrop/)
  // The global reset zeroes every margin; without its own margin: auto the
  // modal sits at the top left of a desktop screen (Reed, 2026-12-23).
  assert.match(css, /\*, \*::before, \*::after \{[^}]*margin: 0/, 'the reset this guards against is still there')
  const rule = css.slice(css.indexOf('.ob-details {'), css.indexOf('}', css.indexOf('.ob-details {')))
  assert.match(rule.replace(/\/\*[\s\S]*?\*\//g, ''), /\n\s*margin: auto;/, 'the dialog centres itself')
  assert.match(css, /:root\[data-theme="dark"\] \.ob-details a \{ color: var\(--brand-d\); \}/)
})

console.log(`\n${passed} passed`)

// The docs pages (2027-01-02, Reed: "about should forward entirely to docs").
//
// /about 301s to /docs (_redirects) and the browser keeps the fragment, so an
// old /about#x lands on /docs#x; docs.html's head script sends every id that
// moved to another page on to it. This holds that forward to the pages: each
// id /about carried lands on a page that carries it, and nothing on the site
// still links to /about.
//
//   node scripts/test-docs.mjs
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { execFileSync } from 'node:child_process'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8')
let passed = 0, failed = 0
function check(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`) } catch (e) { failed++; console.log(`  ✗ ${name}\n      ${e.message.split('\n').join('\n      ')}`) }
}

/* ⚠️ EVERY ID /about CARRIED ON 2027-01-02, less the nav's, the footer's and
 * the contents box's own. Each is a URL someone may hold. */
const ABOUT_IDS = ['overview', 'support', 'membership', 'bots', 'stats', 'stat-strip', 'signed-stats', 'nostr', 'nip73',
  'show-identity', 'keysend', 'pipeline', 'amounts', 'charts', 'recommendations', 'for-you', 'rfy-cap', 'podcasts-for-you',
  'songs-for-you', 'because', 'latest-from-follows', 'nostr-follows-rails', 'cannot-see', 'limits', 'faq']

const pageFile = (path) => {
  const p = path.replace(/#.*$/, '')
  if (p === '/docs') return 'docs.html'
  const m = /^\/docs\/([a-z0-9-]+)$/.exec(p)
  return m ? `docs/${m[1]}.html` : null
}
const idsOf = (file) => new Set([...read(file).matchAll(/\bid="([a-z0-9-]+)"/g)].map((m) => m[1]))

/** Runs docs.html's forward for one hash and returns where it sent the page. */
function forward(hash) {
  const src = read('docs.html')
  const m = /<!-- The old \/about addresses[\s\S]*?<script>([\s\S]*?)<\/script>/.exec(src)
  assert.ok(m, 'docs.html lost its forward script')
  let to = null
  vm.runInNewContext(m[1], { location: { hash, replace: (u) => { to = u } } })
  return to
}

check('/about 301s to /docs, and no about.html is left to shadow it', () => {
  assert.match(read('_redirects'), /^\/about \/docs 301$/m)
  assert.ok(!existsSync(join(ROOT, 'about.html')))
})

check('every old /about id lands on a page that carries it', () => {
  for (const id of ABOUT_IDS) {
    const to = forward('#' + id) || '/docs#' + id
    const file = pageFile(to)
    assert.ok(file, `#${id} → ${to} is not a docs page`)
    const frag = to.includes('#') ? to.split('#')[1] : null
    if (frag) assert.equal(frag, id, `#${id} lost its fragment on the way to ${to}`)
    assert.ok(idsOf(file).has(id), `#${id} → ${to}, and ${file} has no id="${id}"`)
  }
})

check('an id that stayed on /docs, or none, is not forwarded', () => {
  assert.equal(forward(''), null)
  assert.equal(forward('#support'), null)
  assert.equal(forward('#overview'), null)
  assert.equal(forward('#nothing-here'), null)
})

const DOCS = ['docs.html', ...readdirSync(join(ROOT, 'docs')).filter((f) => f.endsWith('.html')).map((f) => 'docs/' + f)]

check('every docs page: CSP, canonical, og:url, the contents box naming every page, the nav and footer', () => {
  const sitemap = read('functions/sitemap.xml.js')
  for (const f of DOCS) {
    const s = read(f)
    const path = f === 'docs.html' ? '/docs' : '/' + f.replace(/\.html$/, '')
    assert.match(s, /http-equiv="Content-Security-Policy"/, f)
    assert.ok(s.includes(`<link rel="canonical" href="https://onlyboosts.social${path}" />`), `${f}: canonical`)
    assert.ok(s.includes(`<meta property="og:url" content="https://onlyboosts.social${path}" />`), `${f}: og:url`)
    assert.ok(sitemap.includes(`loc: "${path}"`), `${f}: not in the sitemap`)
    assert.match(s, /<!-- NAV:START/, f)
    assert.match(s, /<!-- FOOTER:START/, f)
    assert.ok(!/—/.test(s.slice(s.indexOf('<main'), s.indexOf('</main>'))), `${f}: an em dash in the copy`)
    for (const g of DOCS) {
      const gp = g === 'docs.html' ? '/docs' : '/' + g.replace(/\.html$/, '')
      assert.ok(s.includes(`<li><a href="${gp}"`), `${f}'s contents box does not list ${gp}`)
    }
    assert.equal((s.match(/aria-current="page"/g) || []).length, 1, `${f}: one current page`)
  }
})

check('Donate still lives on /docs#support, and the footer names Docs', () => {
  assert.match(read('docs.html'), /<section id="support">[\s\S]*?data-ob-donate[\s\S]*?<\/section>/)
  assert.match(read('partials/footer.html'), /<a href="\/docs">📖 Docs<\/a>/)
})

check('every link to a docs page names an id that page carries', () => {
  const files = execFileSync('git', ['ls-files', '*.html', '*.js', '*.mjs'], { cwd: ROOT, encoding: 'utf8' }).split('\n')
    .filter((f) => f && !f.startsWith('assets/widgets/') && !f.startsWith('login-widget/') && existsSync(join(ROOT, f)))
  const bad = []
  for (const f of files) {
    const s = read(f)
    for (const m of s.matchAll(/["'`](\/docs(?:\/[a-z0-9-]+)?)(?:#([a-z0-9-]+))?["'`]/g)) {
      const file = pageFile(m[1])
      if (!file || !existsSync(join(ROOT, file))) { bad.push(`${f}: ${m[0]} (no page)`); continue }
      if (m[2] && !idsOf(file).has(m[2])) bad.push(`${f}: ${m[0]} (no id)`)
    }
    // a quoted link to /about is a link through the redirect; link the page
    for (const m of s.matchAll(/["'`]\/about(?:#[a-z0-9-]+)?["'`]/g)) if (f !== 'scripts/test-docs.mjs') bad.push(`${f}: ${m[0]}`)
  }
  assert.deepEqual(bad, [])
})

check('llms.txt: an H1, a summary, and links to every docs page', () => {
  const s = read('llms.txt')
  assert.match(s, /^# OnlyBoosts\n\n> /)
  for (const f of DOCS) {
    const path = f === 'docs.html' ? '/docs' : '/' + f.replace(/\.html$/, '')
    assert.ok(s.includes(`(https://onlyboosts.social${path})`), `llms.txt does not link ${path}`)
  }
  assert.ok(!/OVERRIDES/.test(s), 'llms.txt names the override maps')
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)

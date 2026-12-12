/**
 * /pc20-dev, Podcasting 2.0 Dev News (functions/pc20-dev/[[path]].js).
 *
 * The report is JSON another agent uploads to the static host each week, and
 * its text summarises third parties' commit messages, so the page treats it as
 * a stranger's input. This holds the rules that make that safe and the ones
 * that make the page survive a bad week:
 *
 *   - every field is escaped; no HTML or Markdown passes through
 *   - a highlight links only to the forges; any other URL is plain text
 *   - only https, no credentials, no port; a bad npub links nowhere
 *   - every string and list is cut at its cap, never a failed page
 *   - the replacements in the head are functions ($& stays literal)
 *   - a missing file is "not published", a host that is down is a 503 never
 *     cached, and a kept copy keeps serving while the host is down
 *   - the page is noindex, wears PAGE_HEADERS, and is in no sitemap, nav or footer
 *   - SOURCE is the static host (a preview's sample must not reach main)
 *
 * Run: node scripts/test-pc20-dev.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import {
  SOURCE, CAPS, MAX_REPORT_BYTES, sanitizeReport, sanitizeIndex, reportHtml, periodText, slugsFor,
  dateId, withHead, onRequestGet, onRequestHead,
} from '../functions/pc20-dev/[[path]].js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SHELL = readFileSync(join(ROOT, 'pc20-dev.html'), 'utf8')

let passed = 0, failed = 0
async function check(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) }
  catch (err) { failed++; console.error(`  ✗ ${name}\n      ${err.message}`); process.exitCode = 1 }
}

const NPUB = 'npub1gfh3zdy07r37mgk4hyr0njmajapswk4ct6anc9w407uqkn39aslqqkalqc'
function sample() {
  return {
    schema: 1,
    id: '2026-12-14',
    period_from: '2026-12-07',
    period_to: '2026-12-13',
    published_at: '2026-12-14T14:00:00Z',
    intro: 'What changed this week.',
    projects: [
      {
        name: 'Helipad',
        repo: 'https://github.com/Podcastindex-org/helipad',
        site: 'https://github.com/Podcastindex-org/helipad',
        blurb: 'A self-hosted web app.',
        maintainers: [{ name: 'ericpp', npub: NPUB }],
        highlights: [{ text: 'Reply boosts are off by default.', links: [{ label: '2255347', url: 'https://github.com/Podcastindex-org/helipad/commit/2255347264c1' }] }],
      },
      {
        name: 'Podverse',
        repo: 'https://github.com/podverse/podverse',
        site: 'https://podverse.fm',
        blurb: 'An open-source podcast app.',
        maintainers: [{ name: 'Mitch Downey' }],
        highlights: [{ text: 'Version 5.6.0 is in staging.', links: [{ label: '5.6.0-staging.28', url: 'https://github.com/podverse/podverse/releases/tag/5.6.0-staging.28' }] }],
      },
    ],
  }
}
const INDEX = { schema: 1, latest: '2026-12-14', reports: [{ id: '2026-12-14', period_from: '2026-12-07', period_to: '2026-12-13', projects: 2 }, { id: '2026-12-07', period_from: '2026-11-30', period_to: '2026-12-06', projects: 5 }] }
const render = (raw, index = INDEX) => reportHtml(sanitizeReport(raw).report, sanitizeIndex(index).index, new Set())

console.log('Sanitizing and rendering')

await check('the sample renders: names, maintainers, links, the contents box and the archive', () => {
  const h = render(sample())
  for (const s of ['Helipad', 'Podverse', 'ericpp', 'Mitch Downey', 'podverse.fm', 'Source on GitHub', '>2255347<', '>5.6.0-staging.28<', 'id="helipad"', 'href="#podverse"', 'All Reports', 'href="/pc20-dev/2026-12-07"']) {
    assert.ok(h.includes(s), `missing ${s}`)
  }
  assert.ok(h.includes(`href="/booster/${NPUB}"`), 'a maintainer with an npub links to their page')
  assert.ok(/<span class="pc20-person">[\s\S]*?Mitch Downey<\/span>/.test(h), 'a maintainer without one links nowhere')
  assert.ok(h.includes('<li aria-current="page"><strong>December 7 to December 13, 2026</strong>'), 'the current report is marked, not linked')
})

await check('a site that is the repo is shown once, as the source', () => {
  const h = render(sample())
  const helipad = h.slice(h.indexOf('id="helipad"'), h.indexOf('id="podverse"'))
  assert.equal((helipad.match(/github\.com\/Podcastindex-org\/helipad"/g) || []).length, 1)
})

await check('every text field is escaped; markup in the JSON is text on the page', () => {
  const r = sample()
  r.intro = '<script>alert(1)</script>'
  r.projects[0].name = '<img src=x onerror=alert(1)>'
  r.projects[0].blurb = '**bold** <b>b</b>'
  r.projects[0].highlights[0].text = '"><svg onload=alert(1)>'
  r.projects[0].highlights[0].links[0].label = '<i>x</i>'
  r.projects[0].maintainers[0].name = "o'<u>"
  const clean = sanitizeReport(r).report
  const h = reportHtml(clean, null, new Set()) + withHead(SHELL, clean, '/pc20-dev')
  for (const bad of ['<script>alert', '<img src=x', '<b>b</b>', '<svg onload', '<i>x</i>', "<u>"]) assert.ok(!h.includes(bad), `raw markup passed: ${bad}`)
  assert.ok(h.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))
  assert.ok(h.includes('**bold**'), 'Markdown is not interpreted')
})

await check('a highlight links only to github.com, gitlab.com and codeberg.org; anything else is plain text', () => {
  const r = sample()
  const urls = {
    ok1: 'https://gitlab.com/a/b/-/commit/1',
    ok2: 'https://codeberg.org/a/b/commit/1',
    evil: 'https://evil.example/commit/1',
    js: 'javascript:alert(1)',
    http: 'http://github.com/a/b/commit/1',
    port: 'https://github.com:8443/a/b',
    creds: 'https://user:pw@github.com/a/b',
    look: 'https://github.com.evil.example/a',
  }
  r.projects[0].highlights[0].links = Object.entries(urls).map(([label, url]) => ({ label, url }))
  const h = render(r)
  assert.ok(h.includes(`href="${urls.ok1}"`) && h.includes(`href="${urls.ok2}"`), 'the forges link')
  for (const k of ['evil', 'js', 'http', 'port', 'creds', 'look']) {
    assert.ok(!h.includes(urls[k].replace(/&/g, '&amp;')), `${k} was linked`)
    assert.ok(h.includes(`<span class="pc20-ref">${k}</span>`), `${k} is not shown as text`)
  }
})

await check('the repo must be on a forge; the site may be any https address; pictures https only', () => {
  const r = sample()
  r.projects[0].repo = 'https://evil.example/repo'
  r.projects[1].site = 'http://podverse.fm'
  r.projects[1].maintainers[0].picture = 'http://insecure.example/p.png'
  r.projects[0].maintainers[0].picture = 'https://i.nostr.build/x.png'
  const p = sanitizeReport(r).report.projects
  assert.equal(p[0].repo, null)
  assert.equal(p[0].site, 'https://github.com/Podcastindex-org/helipad', 'with no repo the site stands')
  assert.equal(p[1].site, null)
  assert.equal(p[1].maintainers[0].picture, null)
  assert.equal(p[0].maintainers[0].picture, 'https://i.nostr.build/x.png')
  const h = render(r)
  assert.ok(h.includes('referrerpolicy="no-referrer"'), 'a picture sends no referrer')
})

await check('a malformed npub links nowhere; hex is not an npub', () => {
  const r = sample()
  r.projects[0].maintainers = [{ name: 'a', npub: 'npub1xyz' }, { name: 'b', npub: '9edbee5534cba129e9c1a89a50e2b29f5abdff9d9a6fb521e61906d477d9f18c' }]
  const h = render(r)
  assert.ok(!h.includes('/booster/'), 'a bad npub was linked')
})

await check('every string and list is cut at its cap with an ellipsis, never a failed page', () => {
  const r = sample()
  r.projects[0].blurb = 'x'.repeat(5000)
  r.projects[0].highlights = Array.from({ length: 80 }, (_, i) => ({ text: `h${i}`, links: Array.from({ length: 30 }, (_, j) => ({ label: `c${j}`, url: `https://github.com/a/b/commit/${j}` })) }))
  r.projects = r.projects.concat(Array.from({ length: 150 }, (_, i) => ({ name: `P${i}` })))
  const c = sanitizeReport(r).report
  assert.equal(c.projects.length, CAPS.projects)
  assert.equal(Array.from(c.projects[0].blurb).length, CAPS.blurb)
  assert.ok(c.projects[0].blurb.endsWith('…'))
  assert.equal(c.projects[0].highlights.length, CAPS.highlights)
  assert.equal(c.projects[0].highlights[0].links.length, CAPS.links)
})

await check('a project with no name, a maintainer with neither name nor npub, a highlight with no text are dropped', () => {
  const r = sample()
  r.projects.push({ name: '   ' }, null, 'x')
  r.projects[0].maintainers.push({}, { picture: 'https://a.example/p.png' })
  r.projects[0].highlights.push({ text: '' }, { links: [] })
  const c = sanitizeReport(r).report
  assert.equal(c.projects.length, 2)
  assert.equal(c.projects[0].maintainers.length, 1)
  assert.equal(c.projects[0].highlights.length, 1)
})

await check('a file that is not a schema 1 report is an error, not a page', () => {
  assert.ok(sanitizeReport(null).error)
  assert.ok(sanitizeReport([]).error)
  assert.ok(sanitizeReport({ ...sample(), schema: 2 }).error)
  assert.ok(sanitizeReport({ ...sample(), id: '../index' }).error)
})

await check('dates: a real calendar date only', () => {
  assert.equal(dateId('2026-12-14'), '2026-12-14')
  for (const bad of ['2026-02-30', '2026-13-01', '2026-1-01', '20261214', '../x', null, 5]) assert.equal(dateId(bad), null, String(bad))
})

await check('the period reads in words, en-US in UTC, both years across a year end', () => {
  assert.equal(periodText({ id: '2026-12-14', from: '2026-12-07', to: '2026-12-13' }), 'December 7 to December 13, 2026')
  assert.equal(periodText({ id: '2027-01-04', from: '2026-12-28', to: '2027-01-03' }), 'December 28, 2026 to January 3, 2027')
  assert.equal(periodText({ id: '2026-12-14', from: null, to: null }), 'Week of December 14, 2026')
})

await check('section ids are unique and never one the page already uses', () => {
  assert.deepEqual(slugsFor(['Helipad', 'Helipad', 'BoostMeBitch / BoostMeBuddy', '***'], new Set(['top-nav'])), ['helipad', 'helipad-2', 'boostmebitch-boostmebuddy', 'project'])
  assert.deepEqual(slugsFor(['Top Nav'], new Set(['top-nav'])), ['top-nav-2'])
})

await check('the index: newest first, one per id, bad rows dropped, latest falls back to the newest', () => {
  const i = sanitizeIndex({ schema: 1, reports: [{ id: '2026-12-07' }, { id: '2026-12-14', projects: 3 }, { id: '2026-12-14' }, { id: 'x' }] }).index
  assert.deepEqual(i.reports.map((r) => r.id), ['2026-12-14', '2026-12-07'])
  assert.equal(i.latest, '2026-12-14')
  assert.ok(sanitizeIndex({ schema: 9 }).error)
})

await check('the head: the week in the title and card, $& and $\' left literal', () => {
  const r = sample()
  r.intro = 'cost $& and $\' and $`'
  const h = withHead(SHELL, sanitizeReport(r).report, '/pc20-dev/2026-12-14')
  assert.ok(h.includes('<title>Podcasting 2.0 Dev News: December 7 to December 13, 2026 — OnlyBoosts</title>'))
  assert.ok(h.includes('<meta property="og:description" content="cost $&amp; and $&#39; and $`" />'))
  assert.ok(h.includes('<meta property="og:url" content="https://onlyboosts.social/pc20-dev/2026-12-14" />'))
  assert.ok(h.includes('<p>December 7 to December 13, 2026</p>'))
})

console.log('\nThe page')

/* A stand-in for the Pages runtime: env.ASSETS serves the real shell, fetch()
   is the static host, and caches.default is a Map. */
function harness({ host = {}, fail = false, cache = null } = {}) {
  const calls = []
  globalThis.fetch = async (url) => {
    calls.push(String(url))
    if (fail) throw new Error('connect failed')
    const path = String(url).slice(SOURCE.length)
    if (!(path in host)) return new Response('not a nostr file', { status: 200, headers: { 'content-type': 'text/plain' } })
    const v = host[path]
    if (v instanceof Response) return v
    return new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  if (cache) globalThis.caches = { default: cache }
  else delete globalThis.caches
  const env = { ASSETS: { fetch: async (req) => (new URL(req.url).pathname === '/pc20-dev' ? new Response(SHELL, { status: 200, headers: { 'content-type': 'text/html' } }) : new Response('nope', { status: 404 })) } }
  const get = async (path, method = 'GET') => {
    const segs = path.replace(/^\/pc20-dev\/?/, '').split('/').filter(Boolean)
    const ctx = { request: new Request(`https://onlyboosts.social${path}`, { method }), env, params: segs.length ? { path: segs } : {}, waitUntil: () => {} }
    const r = await (method === 'HEAD' ? onRequestHead : onRequestGet)(ctx)
    return { status: r.status, headers: r.headers, body: method === 'HEAD' ? '' : await r.text() }
  }
  return { get, calls }
}
function mapCache() {
  const m = new Map()
  return {
    m,
    match: async (k) => (m.has(k.url) ? m.get(k.url).clone() : undefined),
    put: async (k, r) => { m.set(k.url, new Response(await r.text(), { headers: r.headers })) },
    delete: async (k) => m.delete(k.url),
  }
}
const host = () => ({ 'index.json': INDEX, 'reports/2026-12-14.json': sample() })

await check('/pc20-dev is the latest report: 200, noindex, the four page headers', async () => {
  const r = await harness({ host: host() }).get('/pc20-dev')
  assert.equal(r.status, 200)
  assert.ok(r.body.includes('id="helipad"') && r.body.includes('December 7 to December 13, 2026'))
  assert.equal(r.headers.get('x-robots-tag'), 'noindex')
  for (const h of ['content-security-policy', 'x-frame-options', 'x-content-type-options', 'referrer-policy']) assert.ok(r.headers.get(h), `missing ${h}`)
  assert.ok(!r.body.includes('<!--OB:PC20-->'), 'the marker pair is filled')
})

await check('/pc20-dev/<id> is that week; a date with no report is a 404 with the archive', async () => {
  const h = harness({ host: host() })
  assert.equal((await h.get('/pc20-dev/2026-12-14')).status, 200)
  const miss = await h.get('/pc20-dev/2026-11-02')
  assert.equal(miss.status, 404)
  assert.ok(miss.body.includes('There is no report for that date.') && miss.body.includes('All Reports'))
})

await check('an address that is not a date asks the host nothing and is a 404', async () => {
  const h = harness({ host: host() })
  for (const p of ['/pc20-dev/2026-02-30', '/pc20-dev/latest', '/pc20-dev/2026-12-14/x', '/pc20-dev/..%2Findex']) {
    assert.equal((await h.get(p)).status, 404, p)
  }
  assert.equal(h.calls.length, 0)
})

await check('nothing uploaded yet (the host answers text for a missing file): a plain page, not an error', async () => {
  const r = await harness({ host: {} }).get('/pc20-dev')
  assert.equal(r.status, 200)
  assert.ok(r.body.includes('No report has been published yet.'))
})

await check('the host down with nothing kept: 503, never cached; HEAD says the same', async () => {
  const h = harness({ fail: true })
  const r = await h.get('/pc20-dev')
  assert.equal(r.status, 503)
  assert.equal(r.headers.get('cache-control'), 'no-store')
  assert.equal((await h.get('/pc20-dev', 'HEAD')).status, 503)
})

await check('a report over the byte cap is refused, not read', async () => {
  const big = new Response('{}', { status: 200, headers: { 'content-type': 'application/json', 'content-length': String(MAX_REPORT_BYTES + 1) } })
  const r = await harness({ host: { 'index.json': INDEX, 'reports/2026-12-14.json': big } }).get('/pc20-dev')
  assert.equal(r.status, 503)
})

await check('a kept copy serves while the host is down, and a fresh one is not asked for again', async () => {
  const cache = mapCache()
  const up = harness({ host: host(), cache })
  assert.equal((await up.get('/pc20-dev')).status, 200)
  const again = harness({ host: host(), cache })
  assert.equal((await again.get('/pc20-dev')).status, 200)
  assert.equal(again.calls.length, 0, 'a fresh kept copy was fetched again')
  // Age every kept copy past fresh, then take the host down.
  for (const [k, v] of cache.m) {
    const hdr = new Headers(v.headers); hdr.set('X-PC20-Fetched', '0')
    cache.m.set(k, new Response(await v.clone().text(), { headers: hdr }))
  }
  const down = harness({ fail: true, cache })
  const r = await down.get('/pc20-dev')
  assert.equal(r.status, 200, 'the kept copy did not serve')
  assert.ok(r.body.includes('id="helipad"'))
  assert.ok(down.calls.length > 0, 'a stale copy was not refreshed')
})

console.log('\nGuards')

await check('SOURCE is the static host; no preview sample is in the tree', () => {
  assert.equal(SOURCE, 'https://relay.mynostr.app/pc20-dev/', 'SOURCE points somewhere else: a preview-only commit must not reach main')
  assert.ok(!existsSync(join(ROOT, 'pc20-dev-sample')), 'pc20-dev-sample/ is a preview-only sample: revert that commit before merging')
})

await check('the shell is noindex and the page is in no sitemap, nav or footer', () => {
  assert.ok(SHELL.includes('<meta name="robots" content="noindex" />'))
  assert.ok(SHELL.includes('<!--OB:PC20-->') && SHELL.includes('<!--OB:PC20-HEAD-->'))
  for (const f of ['functions/sitemap.xml.js', 'partials/nav.html', 'partials/footer.html', 'robots.txt']) {
    assert.ok(!readFileSync(join(ROOT, f), 'utf8').includes('pc20-dev'), `${f} names /pc20-dev`)
  }
})

console.log(`\n${passed} passed, ${failed} failed`)

/**
 * /pc20-dev, Podcasting 2.0 Open Source / Public Software Updates
 * (functions/pc20-dev/[[path]].js; the project is "Dev News" to the agents).
 *
 * The report is JSON another agent uploads to the static host each week, and
 * its text summarises third parties' commit messages, so the page treats it as
 * a stranger's input. This holds the rules that make that safe, the layout
 * Reed asked for on 2026-12-12, and the ones that make the page survive a bad
 * week:
 *
 *   - every field is escaped; no HTML or Markdown passes through
 *   - a highlight links only to the forges; any other URL is plain text
 *   - only https, no credentials, no port; a bad npub links nowhere; an
 *     accent is #rrggbb or the palette's
 *   - every string and list is cut at its cap, never a failed page
 *   - the layout: the week between ← and →, Updates This Week (cards with
 *     bullets only, the quiet projects on one line), The Projects (blurb,
 *     links, maintainer), Past Weeks with their counts
 *   - its own document: no script, no site nav or footer, a CSP with no
 *     script source, noindex, PAGE_HEADERS
 *   - a missing file is "not published", a host that is down is a 503 never
 *     cached, and a kept copy keeps serving while the host is down
 *   - SOURCE is pc20-dev's GitHub repository (a preview's sample must not
 *     reach main)
 *
 * Run: node scripts/test-pc20-dev.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import {
  SOURCE, CAPS, MAX_REPORT_BYTES, sanitizeReport, sanitizeIndex, reportHtml, withHead, weekRange, projectKeys, tileKeys, cardOrder,
  accentOf, dateId, cachedSource, onRequestGet, onRequestHead,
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
    id: '2026-12-15',
    title: 'Recent Updates',
    period_from: '2026-12-08',
    period_to: '2026-12-14',
    updated_at: '2026-12-12',
    published_at: '2026-12-15T14:00:00Z',
    intro: 'What changed this week.',
    projects: [
      {
        id: 'helipad',
        accent: '#F0A24A',
        kind: 'open',
        name: 'Helipad',
        repo: 'https://github.com/Podcastindex-org/helipad',
        site: 'https://github.com/Podcastindex-org/helipad',
        blurb: 'A self-hosted web app.',
        last_activity: '2026-12-11',
        maintainers: [{ name: 'ericpp', npub: NPUB }],
        highlights: [{ text: 'Reply boosts are off by default.', links: [{ label: '2255347', url: 'https://github.com/Podcastindex-org/helipad/commit/2255347264c1' }] }],
      },
      {
        id: 'podverse',
        name: 'Podverse',
        repo: 'https://github.com/podverse/podverse',
        site: 'https://podverse.fm',
        tagline: 'Open-source podcast app.',
        blurb: 'An open-source podcast app.',
        links: [
          { label: 'podverse.fm', url: 'https://podverse.fm' },
          { label: 'podverse/podverse', url: 'https://github.com/podverse/podverse' },
          { label: 'iPhone beta', url: 'https://testflight.apple.com/join/abc' },
        ],
        maintainers: [{ name: 'Mitch Downey', github: 'https://github.com/mitchdowney', picture: 'https://avatars.githubusercontent.com/u/1?v=4' }],
        highlights: [{ text: 'Version 5.6.0 is in staging.', links: [{ label: '5.6.0-staging.28', url: 'https://github.com/podverse/podverse/releases/tag/5.6.0-staging.28' }] }],
      },
      { id: 'msp', name: 'Music Side Project', repo: 'https://github.com/ChadFarrow/MSP-2.0', blurb: 'An editor.', maintainers: [], highlights: [] },
      { name: 'StableKraft', repo: 'https://github.com/ChadFarrow/stablekraft-app', blurb: 'A music app.', maintainers: [], highlights: [] },
    ],
  }
}
const INDEX = {
  schema: 1, latest: '2026-12-15',
  reports: [
    { id: '2026-12-15', period_from: '2026-12-08', period_to: '2026-12-14', projects: 4 },
    { id: '2026-12-08', period_from: '2026-12-01', period_to: '2026-12-07', projects: 7, updates: 34, active_projects: 6 },
    { id: '2026-12-01', period_from: '2026-11-24', period_to: '2026-11-30', projects: 7 },
  ],
}
const clean = (raw) => sanitizeReport(raw).report
const idx = (raw = INDEX) => sanitizeIndex(raw).index
const block = (raw, index = INDEX) => reportHtml(clean(raw), idx(index))
const between = (h, a, b) => h.slice(h.indexOf(a), b ? h.indexOf(b) : undefined)

console.log('The layout')

await check('the site nav and footer, the dark block in the middle, its name, no banner', () => {
  assert.ok(SHELL.includes('<!-- NAV:START') && SHELL.includes('<!-- FOOTER:START'), 'the shell lost the site chrome')
  assert.ok(SHELL.includes('<main class="pc20-main">') && SHELL.includes('<!--OB:PC20-->'))
  const h = block(sample())
  // Reed, 2026-12-12: the wordmark stays, in Title Case, and "Dev News" goes.
  assert.ok(h.startsWith('<div class="pc20"><h1 class="mark">Podcasting 2<b>.</b>0 Open Source / Public Software Updates</h1>'))
  assert.ok(h.endsWith('<p class="foot">Built each Monday from public repositories and public changelogs. Each update links to its source.</p></div>'))
  assert.ok(!/page-header|class="top"/.test(h + SHELL), 'a banner or the mockup header is back')
})

await check('The Apps come first: a small tile each, the tagline, and the rest behind See more', () => {
  const h = block(sample())
  assert.ok(h.indexOf('id="pc20-apps"') < h.indexOf('class="weeknav"') && h.indexOf('class="weeknav"') < h.indexOf('id="pc20-updates"'), 'the order is apps, period, updates')
  const tile = between(h, 'id="p-podverse"', 'id="p-msp"')
  assert.ok(tile.includes('<h3>Podverse</h3><p>Open-source podcast app.</p><details><summary>See more</summary><p>An open-source podcast app.</p>'))
  assert.ok(tile.includes('<a href="https://podverse.fm/" rel="noopener">podverse.fm</a><a href="https://github.com/podverse/podverse" rel="noopener">podverse/podverse</a><a href="https://testflight.apple.com/join/abc" rel="noopener">iPhone beta</a>'))
  assert.ok(tile.includes('Maintained by <span class="person">'))
  const msp = between(h, 'id="p-msp"', 'id="p-stablekraft"')
  assert.ok(msp.includes('<h3>Music Side Project</h3><p>An editor.</p><details>') && (msp.match(/An editor\./g) || []).length === 1, 'with no tagline the blurb leads and is not repeated')
})

await check('an old report with no links array falls back to its site and repo', () => {
  const r = sample()
  delete r.projects[1].links
  const tile = between(block(r), 'id="p-podverse"', 'id="p-msp"')
  assert.ok(tile.includes('<a href="https://podverse.fm/" rel="noopener">podverse.fm</a><a href="https://github.com/podverse/podverse" rel="noopener">Source</a>'))
})

/* One codebase, two apps (BoostMeBitch and BoostMeBuddy, Reed 2026-12-12):
   a tile per app, one card. */
function twoApps() {
  const r = sample()
  r.projects.splice(1, 0, {
    id: 'boostmebitch',
    name: 'BoostMeBitch / BoostMeBuddy',
    accent: '#ff6b8a',
    tagline: 'The project tagline.',
    links: [{ label: 'project link', url: 'https://project.example/' }],
    maintainers: [{ name: 'ChadF', npub: NPUB }],
    highlights: [{ text: 'Shared fix.', links: [] }],
    apps: [
      { name: 'BoostMeBitch', tagline: 'Play and boost.', blurb: 'The web app.', links: [{ label: 'boostmebitch.com', url: 'https://boostmebitch.com' }] },
      { name: 'BoostMeBuddy', tagline: 'The family-friendly edition.', accent: '#4FD1A5', links: [{ label: 'boostmebuddy.com', url: 'https://boostmebuddy.com' }] },
    ],
  })
  return r
}

await check('a project with apps: a tile per app in The Apps, its own words and links, the maintainers shared', () => {
  const h = block(twoApps())
  const apps = between(h, 'id="pc20-apps"', 'class="weeknav"')
  const bitch = between(apps, 'id="p-boostmebitch"', 'id="p-boostmebuddy"')
  const buddy = between(apps, 'id="p-boostmebuddy"', 'id="p-podverse"')
  assert.ok(bitch.startsWith('id="p-boostmebitch" style="--a:#ff6b8a"><h3>BoostMeBitch</h3><p>Play and boost.</p><details><summary>See more</summary><p>The web app.</p>'), bitch)
  assert.ok(bitch.includes('href="https://boostmebitch.com/"') && !bitch.includes('boostmebuddy.com'))
  assert.ok(buddy.startsWith('id="p-boostmebuddy" style="--a:#4fd1a5"><h3>BoostMeBuddy</h3><p>The family-friendly edition.</p>'), 'an app accent of its own, lower-cased')
  assert.ok(buddy.includes('href="https://boostmebuddy.com/"') && !buddy.includes('boostmebitch.com/'))
  for (const t of [bitch, buddy]) assert.ok(t.includes(`Maintained by <span class="person">`) && t.includes(`/booster/${NPUB}`), "an app tile lost the project's maintainers")
  assert.ok(!apps.includes('BoostMeBitch / BoostMeBuddy') && !apps.includes('The project tagline.') && !apps.includes('project.example'), 'the project tile is drawn beside its apps')
  const updates = between(h, 'id="pc20-updates"', 'id="pc20-past"')
  assert.equal((updates.match(/<article class="card"/g) || []).length, 3, 'one card for the project beside Helipad and Podverse')
  assert.equal((updates.match(/BoostMeBitch/g) || []).length, 1, 'one card, not one per app')
  assert.ok(updates.includes('<article class="card" style="--a:#ff6b8a"><h3><a href="#p-boostmebitch">BoostMeBitch / BoostMeBuddy</a></h3>'), "the card links the first app's tile")
  assert.ok(between(h, 'id="pc20-past"').includes('<span>3 updates across 3 projects</span>'), 'a project with two apps counts once')
})

await check('apps: an app with no accent takes the project\'s; no name drops it; none left draws the project; capped at five', () => {
  const r = twoApps()
  delete r.projects[1].apps[0].links
  r.projects[1].apps[0].accent = 'red'
  r.projects[1].apps.push({ tagline: 'no name' }, null, 'x')
  const c = clean(r).projects[1]
  assert.deepEqual(c.apps.map((a) => a.name), ['BoostMeBitch', 'BoostMeBuddy'])
  assert.deepEqual(c.apps[0].links, [], 'an app without links shows none')
  assert.ok(block(r).includes('id="p-boostmebitch" style="--a:#ff6b8a"><h3>BoostMeBitch</h3>'), "a bad app accent falls back to the project's")
  const none = twoApps(); none.projects[1].apps = [{ tagline: 'nameless' }]
  assert.ok(block(none).includes('id="p-boostmebitch" style="--a:#ff6b8a"><h3>BoostMeBitch / BoostMeBuddy</h3><p>The project tagline.</p>'), 'with no usable app the project tile is drawn')
  const many = twoApps(); many.projects[1].apps = Array.from({ length: 9 }, (_, i) => ({ name: `App ${i}` }))
  assert.equal(clean(many).projects[1].apps.length, CAPS.apps)
  assert.equal(CAPS.apps, 5)
})

await check('apps: escaped, https-only links, and their hosts count as a changelog app\'s own', () => {
  const r = twoApps()
  r.projects[1].apps[1].name = '<img src=x onerror=alert(1)>'
  r.projects[1].apps[1].blurb = '<script>x</script>'
  r.projects[1].apps[1].links = [{ label: 'js', url: 'javascript:alert(1)' }, { label: '<b>beta</b>', url: 'https://beta.example/' }]
  const h = block(r)
  for (const bad of ['<img src=x', '<script>x', 'javascript:', '<b>beta']) assert.ok(!h.includes(bad), `raw passed: ${bad}`)
  assert.ok(h.includes('<a href="https://beta.example/" rel="noopener">&lt;b&gt;beta&lt;/b&gt;</a>'))
  r.projects[1].highlights[0].links = [{ label: 'notes', url: 'https://beta.example/changelog' }]
  assert.ok(block(r).includes('<span class="sha">notes</span>'), 'an open project linked an app host')
  r.projects[1].kind = 'changelog'
  assert.ok(block(r).includes('<a class="sha" href="https://beta.example/changelog" rel="noopener">notes</a>'))
})

await check('tile keys: unique across every tile on the page; the first app keeps the project key', () => {
  const r = twoApps()
  r.projects.push({ name: 'BoostMeBuddy', highlights: [] }, { id: 'buddy-x', name: 'Z', apps: [{ name: 'A' }, { id: 'helipad', name: 'B' }] })
  const keys = tileKeys(clean(r).projects)
  assert.deepEqual(keys, [['helipad'], ['boostmebitch', 'boostmebuddy'], ['podverse'], ['msp'], ['stablekraft'], ['boostmebuddy-2'], ['buddy-x', 'helipad-2']])
  const flat = keys.flat()
  assert.equal(new Set(flat).size, flat.length)
  const ids = [...block(r).matchAll(/ id="(p-[^"]+)"/g)].map((m) => m[1])
  assert.equal(new Set(ids).size, ids.length, `duplicate tile ids: ${ids}`)
})

await check('a maintainer: their page here by npub, else their forge profile, else just the name', () => {
  const h = block(sample())
  assert.ok(h.includes(`<a href="/booster/${NPUB}">ericpp</a>`))
  assert.ok(h.includes('<img src="https://avatars.githubusercontent.com/u/1?v=4"') && h.includes('<a href="https://github.com/mitchdowney" rel="noopener">Mitch Downey</a>'))
  const r = sample()
  r.projects[1].maintainers[0].github = 'https://evil.example/mitch'
  assert.ok(block(r).includes('<span class="person"><span class="av" aria-hidden="true">M<img'), 'a profile off the forges is not linked')
  assert.ok(!block(r).includes('evil.example'))
})

await check('a maintainer with no npub: the page here of a show they host, before a forge profile', () => {
  const r = sample()
  r.projects[1].maintainers[0].show = '9E21636F-215C-556C-ADC4-5AFEDB8CBF49'
  assert.ok(block(r).includes('<a href="/show/9e21636f-215c-556c-adc4-5afedb8cbf49">Mitch Downey</a>'))
  r.projects[1].maintainers[0].show = '../../admin'
  assert.ok(block(r).includes('<a href="https://github.com/mitchdowney" rel="noopener">Mitch Downey</a>'), 'a bad show falls back to the forge profile')
  assert.ok(!block(r).includes('admin'))
  const n = sample()
  n.projects[0].maintainers[0].show = '9e21636f-215c-556c-adc4-5afedb8cbf49'
  assert.ok(block(n).includes(`<a href="/booster/${NPUB}">ericpp</a>`), 'an npub wins over a show')
})

await check('the period sits between ← older and newer →; the newest has no →', () => {
  const latest = block(sample())
  assert.ok(latest.includes('<a href="/pc20-dev/2026-12-08" rel="prev">← Dec 1</a><span class="cur">Dec 8–14, 2026</span><span class="off" aria-hidden="true">→</span>'))
  const mid = sample(); mid.id = '2026-12-08'; mid.period_from = '2026-12-01'; mid.period_to = '2026-12-07'
  const h = block(mid)
  assert.ok(h.includes('rel="prev">← Nov 24</a>') && h.includes('<a href="/pc20-dev/2026-12-15" rel="next">Dec 8 →</a>'))
})

await check('Recent Updates: the title, Last updated, a card per app with its last update, the quiet ones on one line', () => {
  const h = block(sample())
  const updates = between(h, 'id="pc20-updates"', 'id="pc20-past"')
  assert.ok(updates.startsWith('id="pc20-updates">Recent Updates<span class="upd">Last updated December 12, 2026</span></h2>'))
  assert.ok(updates.includes('<article class="card" style="--a:#f0a24a"><h3><a href="#p-helipad">Helipad</a><small>last update Dec 11</small></h3>'))
  assert.ok(updates.includes('<p class="quiet">No public changes in this period: Music Side Project, StableKraft.</p>'))
  assert.ok(!updates.includes('A self-hosted web app.') && !updates.includes('Maintained by'), 'descriptions belong in The Apps')
  const r = sample(); delete r.title; delete r.updated_at; r.projects[0].last_activity = 'yesterday'
  const plain = block(r)
  assert.ok(plain.includes('id="pc20-updates">Recent Updates</h2>') && plain.includes('<a href="#p-helipad">Helipad</a></h3>'), 'missing fields leave nothing behind')
})

await check('Recent Updates is newest first by last update; a tie and an undated card keep the report\'s order; The Apps and the quiet line do not move', () => {
  const r = sample()
  const hl = [{ text: 'x', links: [] }]
  r.projects.push(
    { id: 'old', name: 'Old', last_activity: '2026-12-09', highlights: hl },
    { id: 'tie-a', name: 'Tie A', last_activity: '2026-12-13', highlights: hl },
    { id: 'quiet-z', name: 'Quiet Z', last_activity: '2026-12-14', highlights: [] },
    { id: 'tie-b', name: 'Tie B', last_activity: '2026-12-13', highlights: hl },
    { id: 'undated', name: 'Undated', highlights: hl },
  )
  // Helipad Dec 11; Podverse no date; MSP and StableKraft quiet.
  const h = block(r)
  const updates = between(h, 'id="pc20-updates"', 'id="pc20-past"')
  const cards = [...updates.matchAll(/<article class="card"[^>]*><h3><a href="#p-([^"]+)"/g)].map((m) => m[1])
  assert.deepEqual(cards, ['tie-a', 'tie-b', 'helipad', 'old', 'podverse', 'undated'])
  assert.ok(updates.includes('No public changes in this period: Music Side Project, StableKraft, Quiet Z.'), 'the quiet line moved')
  const tiles = [...between(h, 'id="pc20-apps"', 'class="weeknav"').matchAll(/class="proj" id="p-([^"]+)"/g)].map((m) => m[1])
  assert.deepEqual(tiles, ['helipad', 'podverse', 'msp', 'stablekraft', 'old', 'tie-a', 'quiet-z', 'tie-b', 'undated'], 'The Apps moved')
  assert.deepEqual(cardOrder([{ lastActivity: null }, { lastActivity: '2026-01-01' }, { lastActivity: null }]), [1, 0, 2])
})

await check('Past Weeks: every week, the current one marked, counts from the report or the index', () => {
  const past = between(block(sample()), 'id="pc20-past"')
  assert.ok(past.includes('<li class="now"><a href="/pc20-dev/2026-12-15" aria-current="page">Dec 8–14, 2026</a><span>2 updates across 2 projects</span></li>'))
  assert.ok(past.includes('<a href="/pc20-dev/2026-12-08">Dec 1–7, 2026</a><span>34 updates across 6 projects</span>'))
  assert.ok(past.includes('<a href="/pc20-dev/2026-12-01">Nov 24–30, 2026</a><span>7 projects</span>'), 'an index row without counts falls back to projects')
})

await check('the head: the period in the title and the card', () => {
  const h = withHead(SHELL, clean(sample()), '/pc20-dev/2026-12-15')
  assert.ok(h.includes('<title>Podcasting 2.0 Open Source / Public Software Updates: Dec 8–14, 2026 — OnlyBoosts</title>'))
  assert.ok(h.includes('<meta property="og:title" content="Podcasting 2.0 Open Source / Public Software Updates: Dec 8–14, 2026" />'))
  assert.ok(h.includes('<meta property="og:url" content="https://onlyboosts.social/pc20-dev/2026-12-15" />'))
})

await check('week ranges: one month, two months, two years, and no period', () => {
  assert.equal(weekRange({ id: 'x', from: '2026-12-08', to: '2026-12-13' }), 'Dec 8–13, 2026')
  assert.equal(weekRange({ id: 'x', from: '2026-11-30', to: '2026-12-06' }), 'Nov 30 – Dec 6, 2026')
  assert.equal(weekRange({ id: 'x', from: '2026-12-28', to: '2027-01-03' }), 'Dec 28, 2026 – Jan 3, 2027')
  assert.equal(weekRange({ id: '2026-12-14', from: null, to: null }), 'Dec 14, 2026')
})

await check('accents: #rrggbb from the JSON, anything else the same palette colour for that name every week', () => {
  const r = sample()
  r.projects[0].accent = 'red;background:url(https://x.example/a)'
  r.projects[1].accent = '#12345'
  const c = clean(r)
  assert.equal(c.projects[0].accent, null)
  assert.equal(c.projects[1].accent, null)
  assert.match(accentOf(c.projects[0]), /^#[0-9a-f]{6}$/)
  assert.equal(accentOf(c.projects[0]), accentOf({ name: 'Helipad', accent: null }), 'the fallback is by name')
  assert.equal(accentOf(clean(sample()).projects[0]), '#f0a24a', 'a good accent is used, lower-cased')
  assert.ok(!block(r).includes('url(https://x.example'), 'an accent reached the style attribute')
})

await check('section keys: the project id where valid, else from the name, always unique', () => {
  const r = sample()
  r.projects.push({ name: 'Helipad', highlights: [] }, { id: 'Bad Id!', name: 'BoostMeBitch / BoostMeBuddy', highlights: [] })
  assert.deepEqual(projectKeys(clean(r).projects), ['helipad', 'podverse', 'msp', 'stablekraft', 'helipad-2', 'boostmebitch-boostmebuddy'])
})

console.log('\nSanitizing')

await check('every text field is escaped; markup in the JSON is text on the page', () => {
  const r = sample()
  r.intro = '<script>alert(1)</script>'
  r.projects[0].name = '<img src=x onerror=alert(1)>'
  r.projects[0].blurb = '**bold** <b>b</b>'
  r.projects[0].highlights[0].text = '"><svg onload=alert(1)>'
  r.projects[0].highlights[0].links[0].label = '<i>x</i>'
  r.projects[0].maintainers[0].name = "o'<u>"
  const h = block(r)
  for (const bad of ['<script>alert', '<img src=x', '<b>b</b>', '<svg onload', '<i>x</i>', '<u>']) assert.ok(!h.includes(bad), `raw markup passed: ${bad}`)
  assert.ok(h.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))
  assert.ok(h.includes('**bold**'), 'Markdown is not interpreted')
})

await check('$& and its kin stay literal in the title and the description', () => {
  const r = sample()
  r.intro = "cost $& and $' and $`"
  const h = withHead(SHELL, clean(r), '/pc20-dev')
  assert.ok(h.includes('<meta name="description" content="cost $&amp; and $&#39; and $`" />'))
  assert.ok(h.includes('<meta property="og:description" content="cost $&amp; and $&#39; and $`" />'))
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
  const h = block(r)
  assert.ok(h.includes(`href="${urls.ok1}"`) && h.includes(`href="${urls.ok2}"`), 'the forges link')
  for (const k of ['evil', 'js', 'http', 'port', 'creds', 'look']) {
    assert.ok(!h.includes(urls[k]), `${k} was linked`)
    assert.ok(h.includes(`<span class="sha">${k}</span>`), `${k} is not shown as text`)
  }
})

await check('a closed app with a public changelog may link its highlights to its own hosts, and only that kind may', () => {
  const r = sample()
  r.projects[1].links.push({ label: 'v4vmusic.com', url: 'https://v4vmusic.com' })
  r.projects[1].highlights[0].links = [{ label: 'changelog', url: 'https://v4vmusic.com/changelog#1.2' }, { label: 'other', url: 'https://other.example/x' }]
  const open = block(r)
  assert.ok(open.includes('<span class="sha">changelog</span>'), 'an open project linked off the forges')
  r.projects[1].kind = 'changelog'
  const h = block(r)
  assert.ok(h.includes('<a class="sha" href="https://v4vmusic.com/changelog#1.2" rel="noopener">changelog</a>'))
  assert.ok(h.includes('<span class="sha">other</span>'), 'a changelog app linked a host that is not its own')
})

await check("an app's own links may be any https address, never anything else; the repo fallback must be on a forge; pictures https only", () => {
  const r = sample()
  r.projects[1].links = [
    { label: 'ok', url: 'https://testflight.apple.com/join/x' },
    { label: 'http', url: 'http://podverse.fm' },
    { label: 'js', url: 'javascript:alert(1)' },
    { label: 'creds', url: 'https://a:b@podverse.fm' },
  ]
  r.projects[0].repo = 'https://evil.example/repo'
  r.projects[1].maintainers[0].picture = 'http://insecure.example/p.png'
  r.projects[0].maintainers[0].picture = 'https://i.nostr.build/x.png'
  const p = clean(r).projects
  assert.deepEqual(p[1].links.map((l) => l.label), ['ok'])
  assert.deepEqual(p[0].links, [{ url: 'https://github.com/Podcastindex-org/helipad', label: 'github.com' }], 'with no forge repo the site stands, under its host')
  assert.equal(p[1].maintainers[0].picture, null)
  assert.equal(p[0].maintainers[0].picture, 'https://i.nostr.build/x.png')
  assert.ok(block(r).includes('referrerpolicy="no-referrer"'), 'a picture sends no referrer')
})

await check('a malformed npub links nowhere; hex is not an npub', () => {
  const r = sample()
  r.projects[0].maintainers = [{ name: 'a', npub: 'npub1xyz' }, { name: 'b', npub: '9edbee5534cba129e9c1a89a50e2b29f5abdff9d9a6fb521e61906d477d9f18c' }]
  assert.ok(!block(r).includes('/booster/'), 'a bad npub was linked')
})

await check('every string and list is cut at its cap with an ellipsis, never a failed page', () => {
  const r = sample()
  r.projects[0].blurb = 'x'.repeat(5000)
  r.projects[0].highlights = Array.from({ length: 80 }, (_, i) => ({ text: `h${i}`, links: Array.from({ length: 30 }, (_, j) => ({ label: `c${j}`, url: `https://github.com/a/b/commit/${j}` })) }))
  r.projects = r.projects.concat(Array.from({ length: 150 }, (_, i) => ({ name: `P${i}` })))
  const c = clean(r)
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
  const c = clean(r)
  assert.equal(c.projects.length, 4)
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

await check('the index: newest first, one per id, bad rows and bad counts dropped, latest falls back to the newest', () => {
  const i = sanitizeIndex({ schema: 1, reports: [{ id: '2026-12-07', updates: -1, active_projects: 2.5 }, { id: '2026-12-14', projects: 3 }, { id: '2026-12-14' }, { id: 'x' }] }).index
  assert.deepEqual(i.reports.map((r) => r.id), ['2026-12-14', '2026-12-07'])
  assert.equal(i.reports[1].updates, null)
  assert.equal(i.reports[1].active, null)
  assert.equal(i.latest, '2026-12-14')
  assert.ok(sanitizeIndex({ schema: 9 }).error)
})

console.log('\nThe page')

/* A stand-in for the Pages runtime: fetch() is raw.githubusercontent.com as
   measured on 2026-12-12 (a missing file is a 404, every file is text/plain)
   and caches.default is a Map. */
function harness({ host = {}, fail = false, cache = null } = {}) {
  const calls = []
  globalThis.fetch = async (url) => {
    calls.push(String(url))
    if (fail) throw new Error('connect failed')
    const path = String(url).slice(SOURCE.length)
    if (!(path in host)) return new Response('404: Not Found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } })
    const v = host[path]
    if (v instanceof Response) return v
    return new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'max-age=300' } })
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
const host = () => ({ 'index.json': INDEX, 'reports/2026-12-15.json': sample() })

await check('/pc20-dev is the latest week in the shell: 200, noindex, the page headers, the title', async () => {
  const r = await harness({ host: host() }).get('/pc20-dev')
  assert.equal(r.status, 200)
  assert.ok(r.body.includes('id="p-helipad"') && r.body.includes('<span class="cur">Dec 8–14, 2026</span>'))
  assert.ok(r.body.includes('id="top-nav"') && r.body.includes('id="site-footer"'), "the site's nav and footer are gone")
  assert.ok(!r.body.includes('<!--OB:PC20-->'), 'the marker pair is not filled')
  assert.ok(r.body.includes('<title>Podcasting 2.0 Open Source / Public Software Updates: Dec 8–14, 2026 — OnlyBoosts</title>'))
  assert.equal(r.headers.get('x-robots-tag'), 'noindex')
  assert.ok(r.body.includes('<meta name="robots" content="noindex" />'))
  for (const h of ['content-security-policy', 'x-frame-options', 'x-content-type-options', 'referrer-policy']) assert.ok(r.headers.get(h), `missing ${h}`)
})

await check("the block's stylesheet reaches nothing outside .pc20", () => {
  const css = readFileSync(join(ROOT, 'assets/css/pc20-dev.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const selectors = []
  for (const m of css.matchAll(/([^{}]+)\{/g)) {
    const sel = m[1].trim()
    if (sel.startsWith('@media')) continue
    selectors.push(...sel.split(',').map((x) => x.trim()))
  }
  const loose = selectors.filter((x) => !(x === '.pc20' || x.startsWith('.pc20 ') || x === '.pc20-main'))
  assert.deepEqual(loose, [], 'a rule escapes the block')
  assert.ok(selectors.length > 20)
})

await check('/pc20-dev/<id> is that week; a week with no report is a 404 with Past Weeks', async () => {
  const h = harness({ host: host() })
  assert.equal((await h.get('/pc20-dev/2026-12-15')).status, 200)
  const miss = await h.get('/pc20-dev/2026-11-02')
  assert.equal(miss.status, 404)
  assert.ok(miss.body.includes('There is no report for that week.') && miss.body.includes('Past Weeks'))
})

await check('an address that is not a date asks the host nothing and is a 404', async () => {
  const h = harness({ host: host() })
  for (const p of ['/pc20-dev/2026-02-30', '/pc20-dev/latest', '/pc20-dev/2026-12-15/x', '/pc20-dev/..%2Findex']) {
    assert.equal((await h.get(p)).status, 404, p)
  }
  assert.equal(h.calls.length, 0)
})

await check('nothing pushed yet (the repository answers 404): a plain page, not an error', async () => {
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
  const r = await harness({ host: { 'index.json': INDEX, 'reports/2026-12-15.json': big } }).get('/pc20-dev')
  assert.equal(r.status, 503)
})

await check("a 200 that is not JSON is a failure, never a miss: 503 with nothing kept, and a kept copy is not dropped", async () => {
  const junk = () => new Response('<html>rate limited</html>', { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } })
  const r = await harness({ host: { 'index.json': junk() } }).get('/pc20-dev')
  assert.equal(r.status, 503)
  assert.ok(!r.body.includes('No report has been published yet.'), 'junk read as nothing published')
  const cache = mapCache()
  assert.equal((await harness({ host: host(), cache }).get('/pc20-dev')).status, 200)
  for (const [k, v] of cache.m) {
    const hdr = new Headers(v.headers); hdr.set('X-PC20-Fetched', '0')
    cache.m.set(k, new Response(await v.clone().text(), { headers: hdr }))
  }
  const sizeBefore = cache.m.size
  const bad = harness({ host: { 'index.json': junk(), 'reports/2026-12-15.json': junk() }, cache })
  const kept = await bad.get('/pc20-dev')
  assert.equal(kept.status, 200, 'the kept copy did not serve')
  await new Promise((res) => setTimeout(res, 10))
  assert.equal(cache.m.size, sizeBefore, 'a junk answer dropped a kept copy')
})

await check('a kept copy serves while the host is down, and a fresh one is not asked for again', async () => {
  const cache = mapCache()
  const up = harness({ host: host(), cache })
  assert.equal((await up.get('/pc20-dev')).status, 200)
  const again = harness({ host: host(), cache })
  assert.equal((await again.get('/pc20-dev')).status, 200)
  assert.equal(again.calls.length, 0, 'a fresh kept copy was fetched again')
  for (const [k, v] of cache.m) {
    const hdr = new Headers(v.headers); hdr.set('X-PC20-Fetched', '0')
    cache.m.set(k, new Response(await v.clone().text(), { headers: hdr }))
  }
  const down = harness({ fail: true, cache })
  const r = await down.get('/pc20-dev')
  assert.equal(r.status, 200, 'the kept copy did not serve')
  assert.ok(r.body.includes('id="p-helipad"'))
  assert.ok(down.calls.length > 0, 'a stale copy was not refreshed')
})

await check("a preview's own sample is cached per deploy, so a new deploy never serves the last one's", async () => {
  const cache = mapCache()
  globalThis.caches = { default: cache }
  const served = (body) => ({ fetch: async () => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }) })
  const ctx = (sha, body) => ({ env: { CF_PAGES_COMMIT_SHA: sha, ASSETS: served(body) }, request: new Request('https://preview.example/pc20-dev'), waitUntil: () => {} })
  assert.deepEqual((await cachedSource(ctx('aaa', { v: 1 }), 'index.json', 1000, '/sample/')).data, { v: 1 })
  assert.deepEqual((await cachedSource(ctx('aaa', { v: 2 }), 'index.json', 1000, '/sample/')).data, { v: 1 }, 'the same deploy keeps its copy')
  assert.deepEqual((await cachedSource(ctx('bbb', { v: 2 }), 'index.json', 1000, '/sample/')).data, { v: 2 }, "a new deploy served the last one's copy")
  delete globalThis.caches
})

console.log('\nGuards')

await check("SOURCE is pc20-dev's repository; no preview sample is in the tree", () => {
  // Reed, 2026-12-12: off relay.mynostr.app, onto GitHub.
  assert.equal(SOURCE, 'https://raw.githubusercontent.com/ReedBTC/pc20-updates/main/', 'SOURCE points somewhere else: a preview-only commit must not reach main')
  assert.ok(!existsSync(join(ROOT, 'pc20-dev-sample')), 'pc20-dev-sample/ is a preview-only sample: revert that commit before merging')
})

await check('the shell is noindex and the page is in no sitemap, nav, footer or robots.txt', () => {
  assert.ok(SHELL.includes('<meta name="robots" content="noindex" />'))
  for (const f of ['functions/sitemap.xml.js', 'partials/nav.html', 'partials/footer.html', 'robots.txt']) {
    assert.ok(!readFileSync(join(ROOT, f), 'utf8').includes('pc20-dev'), `${f} names /pc20-dev`)
  }
})

console.log(`\n${passed} passed, ${failed} failed`)

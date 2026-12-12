#!/usr/bin/env node
/* What a member with no boosts, and a reader at a dead address, get
 * (2026-12-09, after Adam's test of an account made on OnlyBoosts).
 *
 * 1. /booster/<npub> for a valid npub nobody has a boost for is a PAGE: 200,
 *    noindex, the header, the Favorites drawer and a "No boosts yet" #boosts,
 *    with no stat tiles. It used to 404, and every account made here landed
 *    on a 404 for its own page. Run through the SHIPPED handler against a
 *    node:sqlite build of the real schema.sql; a booster with a boost still
 *    gets the tiles.
 * 2. The four detail pages' misses are the site's 404.html, nav and theme
 *    boot and all, with the page's own heading, line and explanation put in
 *    (_shared/not-found.js). A `$&` in the address is printed, not read as a
 *    replacement pattern. With no static files to fetch, the plain page.
 * 3. The follow list read (follow-set.js) tells "every relay answered and
 *    none has a list" from "a relay did not answer". The stand-in pool
 *    MODELS THE REAL ONE: a relay that never answers gets an EOSE from the
 *    subscription's own timer (nostr-tools' eoseTimeout), which is the fake
 *    answer that made a new account read as "the relays did not answer".
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import * as boosterPage from '../functions/booster/[npub].js'
import * as showPage from '../functions/show/[guid].js'
import * as episodePage from '../functions/episode/[guid].js'
import * as artistPage from '../functions/artist/[guid].js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCHEMA = readFileSync(join(ROOT, 'bots/global-boost-scan/d1/schema.sql'), 'utf8')
const PAGE_404 = readFileSync(join(ROOT, '404.html'), 'utf8')

let passed = 0
async function check(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) }
  catch (err) { console.error(`  ✗ ${name}\n      ${err.message}`); process.exitCode = 1 }
}

// No upstream is reached from here.
globalThis.fetch = async () => new Response('', { status: 503 })

const ORIGIN = 'https://onlyboosts.social'
// Adam's test account, and a booster with one boost.
const NEW_NPUB = 'npub1fw59pnuf8w34gkmrsdeg3we2z4fapjxcy8476dkethwv8rj2uuuqdf24e3'
const BOOSTER_HEX = 'af7f9ca338432f5ec9bebcb55ce44d179b93f860490d91dcf0d6a077697162af'

function makeDb() {
  const db = new DatabaseSync(':memory:')
  db.exec(SCHEMA)
  db.prepare('INSERT INTO podcasts(podcast_guid,title,medium) VALUES(?,?,?)').run('show-1', 'A Show', 'podcast')
  const cols = db.prepare('PRAGMA table_info(boosts)').all().map((c) => c.name)
  const row = { event_id: 'e'.repeat(64), booster_pubkey: BOOSTER_HEX, created_at: 1796000000, sats: 100, podcast_guid: 'show-1', item_guid: 'item-1' }
  const keys = Object.keys(row).filter((k) => cols.includes(k))
  db.prepare(`INSERT INTO boosts(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`).run(...keys.map((k) => row[k]))
  return db
}
function makeEnv(db, { assets = true } = {}) {
  return {
    DB: {
      prepare: (q) => ({
        bind: (...a) => ({
          all: async () => ({ results: db.prepare(q).all(...a) }),
          first: async () => db.prepare(q).get(...a) ?? null,
          run: async () => db.prepare(q).run(...a),
        }),
        all: async () => ({ results: db.prepare(q).all() }),
        first: async () => db.prepare(q).get() ?? null,
      }),
    },
    ...(assets ? { ASSETS: { fetch: async (req) => new URL(req.url).pathname === '/404' ? new Response(PAGE_404) : new Response('', { status: 404 }) } } : {}),
  }
}
const ctx = (env, path, params) => ({ request: new Request(ORIGIN + path), env, params, waitUntil: () => {} })
const has = (html, re) => re.test(html)

console.log('/booster/<npub>')

await check('a valid npub with no boosts is a page: 200, noindex, Favorites and "No boosts yet", no tiles', async () => {
  const r = await boosterPage.onRequestGet(ctx(makeEnv(makeDb()), `/booster/${NEW_NPUB}`, { npub: NEW_NPUB }))
  assert.equal(r.status, 200)
  const html = await r.text()
  assert.ok(has(html, /<!-- NAV:END -->/), 'no nav')
  assert.ok(has(html, /<meta name="robots" content="noindex" \/>/), 'not noindex')
  assert.ok(has(html, /id="favorites"/), 'no Favorites section')
  assert.ok(has(html, /id="boosts"[\s\S]*No boosts yet/), 'no "No boosts yet" #boosts')
  assert.ok(!has(html, /data-boost-section/), 'the empty #boosts carries the list hooks')
  assert.ok(!has(html, /show-stats-title/), 'stat tiles on a page with no boosts')
  assert.ok(has(html, /No boosts recorded yet/), 'the header line')
})

await check('a booster with a boost still gets the tiles and is indexable', async () => {
  const r = await boosterPage.onRequestGet(ctx(makeEnv(makeDb()), `/booster/${BOOSTER_HEX}`, { npub: BOOSTER_HEX }))
  assert.equal(r.status, 301, 'the hex form forwards to the npub')
  const npub = new URL(r.headers.get('Location')).pathname.split('/').pop()
  const page = await boosterPage.onRequestGet(ctx(makeEnv(makeDb()), `/booster/${npub}`, { npub }))
  assert.equal(page.status, 200)
  const html = await page.text()
  assert.ok(has(html, /show-stats-title/), 'no stat tiles')
  assert.ok(!has(html, /name="robots" content="noindex"/), 'a booster page is noindex')
})

await check('an address that is not an npub is the site 404 with nav, named for this page', async () => {
  const r = await boosterPage.onRequestGet(ctx(makeEnv(makeDb()), '/booster/npub1nope', { npub: 'npub1nope' }))
  assert.equal(r.status, 404)
  const html = await r.text()
  assert.ok(has(html, /<!-- NAV:END -->/) && has(html, /ob-theme/), 'no nav or theme boot')
  assert.ok(has(html, /<title>Booster Not Found — OnlyBoosts<\/title>/))
  assert.ok(has(html, /<h1>Booster Not Found<\/h1>\s*<p><code>npub1nope<\/code> is not an npub\.<\/p>/))
  assert.ok(has(html, /<section class="soon-card">[\s\S]*href="\/members"/), 'the card was not replaced')
})

console.log('the other three misses')

const LONG = 'x$&'.repeat(200) // past every GUID_MAX, so the miss comes before the database
for (const [name, mod, h1, href] of [
  ['show', showPage, 'Show Not Found', '/podcasts/shows'],
  ['episode', episodePage, 'Episode Not Found', '/podcasts/episodes'],
  ['artist', artistPage, 'Artist Not Found', '/music/artists'],
]) {
  await check(`/${name} answers a miss with the site 404, its own heading and card, \`$&\` printed`, async () => {
    const r = await mod.onRequestGet(ctx(makeEnv(makeDb()), `/${name}/x`, { guid: LONG }))
    assert.equal(r.status, 404)
    const html = await r.text()
    assert.ok(has(html, /<!-- NAV:END -->/) && has(html, /<!-- FOOTER:START/), 'no nav or footer')
    assert.ok(has(html, new RegExp(`<h1>${h1}</h1>`)), 'heading')
    assert.ok(has(html, new RegExp(`<section class="soon-card">[\\s\\S]*href="${href}"`)), 'card')
    assert.ok(html.includes('x$&amp;x$&amp;'), 'the address was read as a replacement pattern')
  })
}

await check('with no static files to fetch, the plain page still answers 404', async () => {
  const r = await showPage.onRequestGet(ctx(makeEnv(makeDb(), { assets: false }), '/show/x', { guid: LONG }))
  assert.equal(r.status, 404)
  assert.ok(has(await r.text(), /<h1>Show Not Found<\/h1>/))
})

console.log('pages from Podcast Index (2026-12-11)')

/* A show or an episode nobody has boosted is a page built from Podcast Index,
   not a 404: noindex, no figures, the catalogue open. "Podcast Index did not
   answer" is a 503 that is never cached, never a "not found". */
const PI_FEED = { podcastGuid: 'pi-show', title: 'Unboosted Show', image: 'https://pi.example/show.jpg', url: 'https://feeds.example/rss', medium: 'podcast', author: 'A Host', description: '<p>The publisher&#39;s own words.</p>' }
const PI_EP = { guid: 'pi-ep', title: 'An Unboosted Episode', datePublished: 1796000000, duration: 3600, enclosureUrl: 'https://media.example/ep.mp3', image: 'https://pi.example/ep.jpg', description: '<p>Notes for the episode.</p>' }
let piAsked = []
function piStub(mode) {
  piAsked = []
  return async (url) => {
    const u = String(url)
    piAsked.push(u)
    if (!u.startsWith('https://api.podcastindex.org/')) return new Response('', { status: 503 })
    if (mode === 'down') return new Response('rate limited', { status: 429 })
    const ok = (b) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } })
    if (u.includes('/podcasts/byguid') && u.includes('guid=pi-show')) return ok({ status: 'true', feed: PI_FEED })
    if (u.includes('/episodes/byguid') && u.includes('guid=pi-ep') && u.includes('podcastguid=pi-show')) return ok({ status: 'true', episode: PI_EP })
    return ok({ status: 'true', feed: [], episode: [] })
  }
}
const piEnv = (db = makeDb()) => ({ ...makeEnv(db), PODCAST_INDEX_KEY: 'k', PODCAST_INDEX_SECRET: 's' })
const quiet503 = globalThis.fetch

await check('/show for a show only Podcast Index knows is a page: 200, noindex, no figures, the catalogue open', async () => {
  globalThis.fetch = piStub()
  const r = await showPage.onRequestGet(ctx(piEnv(), '/show/pi-show', { guid: 'pi-show' }))
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('X-Robots-Tag'), 'noindex, nofollow')
  const html = await r.text()
  assert.ok(has(html, /<meta name="robots" content="noindex, nofollow" \/>/), 'no robots tag')
  assert.ok(has(html, /<h1>Unboosted Show<\/h1>/), 'title')
  assert.ok(has(html, /The publisher&#39;s own words\./) || has(html, /The publisher’s own words\.|The publisher's own words\./), 'description')
  assert.ok(has(html, /<details class="ep-drawer" data-episode-drawer data-catalogue[^>]* open>/), 'the catalogue ships open')
  assert.ok(has(html, /href="https:\/\/feeds\.example\/rss"/), 'the RSS button')
  assert.ok(has(html, /data-no-value hidden/), 'the no-boosts line, hidden until the probe')
  assert.ok(!has(html, /show-stats-title/), 'stat tiles on a page with no boosts')
  assert.ok(!has(html, /data-boost-section|id="boosts"|id="community"/), 'a D1 section on a Podcast Index page')
  assert.ok(!has(html, /\b0 sats\b/), '"0 sats" printed')
  assert.ok(has(html, /No Nostr boosts yet/), 'the header line')
  globalThis.fetch = quiet503
})

await check('/show: Podcast Index has no such feed is the 404; Podcast Index down is a 503 that is never cached', async () => {
  globalThis.fetch = piStub()
  const miss = await showPage.onRequestGet(ctx(piEnv(), '/show/nobody', { guid: 'nobody' }))
  assert.equal(miss.status, 404)
  assert.ok(has(await miss.text(), /<h1>Show Not Found<\/h1>/))
  globalThis.fetch = piStub('down')
  const down = await showPage.onRequestGet(ctx(piEnv(), '/show/pi-show', { guid: 'pi-show' }))
  assert.equal(down.status, 503)
  assert.equal(down.headers.get('Cache-Control'), 'no-store')
  const html = await down.text()
  assert.ok(has(html, /<h1>Show Unavailable<\/h1>/) && has(html, /page-eyebrow">503</), 'the 503 wording')
  globalThis.fetch = quiet503
})

await check('/show for a boosted show is still the full page, indexable, with its tiles', async () => {
  globalThis.fetch = piStub()
  const r = await showPage.onRequestGet(ctx(piEnv(), '/show/show-1', { guid: 'show-1' }))
  assert.equal(r.status, 200)
  const html = await r.text()
  assert.ok(has(html, /show-stats-title/), 'no tiles')
  assert.ok(!has(html, /name="robots"/), 'a boosted show is noindex')
  assert.equal(r.headers.get('X-Robots-Tag'), null)
  globalThis.fetch = quiet503
})

await check('/episode/<item>?show=<guid> for an episode nobody has boosted is a page: noindex, player, no figures', async () => {
  globalThis.fetch = piStub()
  const env = piEnv()
  const r = await episodePage.onRequestGet({ ...ctx(env, '/episode/pi-ep?show=pi-show', { guid: 'pi-ep' }) })
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('X-Robots-Tag'), 'noindex, nofollow')
  const html = await r.text()
  assert.ok(has(html, /<h1>An Unboosted Episode<\/h1>/), 'title')
  assert.ok(has(html, /<audio class="pcast-player"[^>]*src="https:\/\/media\.example\/ep\.mp3"/), 'the player')
  assert.ok(has(html, /<link rel="canonical" href="https:\/\/onlyboosts\.social\/episode\/pi-ep\?show=pi-show" \/>/), 'canonical carries the show')
  assert.ok(has(html, /href="\/show\/pi-show"/), 'the show link')
  assert.ok(has(html, /Unboosted Show/), 'the show named from Podcast Index')
  assert.ok(!has(html, /show-stats-title|data-boost-section|id="community"/), 'a D1 section on a Podcast Index page')
  assert.ok(!has(html, /\b0 sats\b/), '"0 sats" printed')
  globalThis.fetch = quiet503
})

await check('/episode with no ?show= asks nothing of Podcast Index; a boosted-but-unnamed episode still goes to its show', async () => {
  globalThis.fetch = piStub()
  const bare = await episodePage.onRequestGet(ctx(piEnv(), '/episode/pi-ep', { guid: 'pi-ep' }))
  assert.equal(bare.status, 404)
  assert.equal(piAsked.filter((u) => u.startsWith('https://api.podcastindex.org/')).length, 0, 'Podcast Index asked without a show')
  const boosted = await episodePage.onRequestGet(ctx(piEnv(), '/episode/item-1?show=pi-show', { guid: 'item-1' }))
  assert.equal(boosted.status, 302, 'an episode with boosts in D1 is the collector’s to name, not Podcast Index’s')
  assert.equal(boosted.headers.get('Location'), '/show/show-1')
  globalThis.fetch = quiet503
})

await check('/episode?show=: Podcast Index down is a 503 that is never cached', async () => {
  globalThis.fetch = piStub('down')
  const r = await episodePage.onRequestGet(ctx(piEnv(), '/episode/pi-ep?show=pi-show', { guid: 'pi-ep' }))
  assert.equal(r.status, 503)
  assert.equal(r.headers.get('Cache-Control'), 'no-store')
  globalThis.fetch = quiet503
})

await check('/episode with no ?show= but a boost under a show D1 cannot name yet asks Podcast Index under that show (the Coordinator, 2026-12-12)', async () => {
  globalThis.fetch = piStub()
  const db = makeDb()
  const cols = db.prepare('PRAGMA table_info(boosts)').all().map((c) => c.name)
  const row = { event_id: 'f'.repeat(64), booster_pubkey: BOOSTER_HEX, created_at: 1796000100, sats: 21, podcast_guid: 'pi-show', item_guid: 'pi-ep' }
  const keys = Object.keys(row).filter((k) => cols.includes(k))
  db.prepare(`INSERT INTO boosts(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`).run(...keys.map((k) => row[k]))
  const r = await episodePage.onRequestGet(ctx(piEnv(db), '/episode/pi-ep', { guid: 'pi-ep' }))
  assert.equal(r.status, 200, 'the first boost\u2019s note link 404s until the collector catches up')
  assert.ok(has(await r.text(), /<h1>An Unboosted Episode<\/h1>/))
  globalThis.fetch = quiet503
})

// Last among these: the catalogue layer remembers the list for five minutes.
await check('an excluded show or episode is a 404, and Podcast Index is never asked for it', async () => {
  globalThis.fetch = piStub()
  const env = piEnv()
  env.ASSETS = { fetch: async (req) => {
    const path = new URL(req.url).pathname
    if (path === '/excludes.json') return new Response(JSON.stringify({ shows: [{ guid: 'pi-show', reason: 'test' }], episodes: [] }))
    return path === '/404' ? new Response(PAGE_404) : new Response('', { status: 404 })
  } }
  const show = await showPage.onRequestGet(ctx(env, '/show/pi-show', { guid: 'pi-show' }))
  assert.equal(show.status, 404)
  const ep = await episodePage.onRequestGet(ctx(env, '/episode/pi-ep?show=pi-show', { guid: 'pi-ep' }))
  assert.equal(ep.status, 404)
  assert.equal(piAsked.filter((u) => u.startsWith('https://api.podcastindex.org/')).length, 0, 'Podcast Index asked for an excluded guid')
  globalThis.fetch = quiet503
})

console.log('follow-set.js: no list, or no answer')

/* follow-set.js with its two imports replaced: nostr-tools by the stand-in
   pool, boosts-thread.js by a four-relay set; the read's deadline cut to
   300 ms so a hung relay costs a test a third of a second. */
const RELAYS = ['wss://a', 'wss://b', 'wss://c', 'wss://d']
globalThis.__plan = {}
const POOL = `
export const verifyEvent = () => true
// nostr-tools' relay.baseEoseTimeout is 4400 ms against the read's 6000:
// the library's fake EOSE lands INSIDE the read unless the subscription asks
// for a longer one. Scaled to this test's 300 ms deadline the same way.
const BASE_EOSE_TIMEOUT = 220
export class SimplePool {
  async ensureRelay(url) {
    const how = globalThis.__plan[url]
    if (how === 'fail') throw new Error('connection failed')
    return { subscribe(filters, p) {
      const pk = filters[0].authors[0]
      const fakeEose = setTimeout(() => p.oneose?.(), p.eoseTimeout || BASE_EOSE_TIMEOUT) // the library's own timer
      if (how === 'hang') return { close() { clearTimeout(fakeEose) } }
      clearTimeout(fakeEose)
      setTimeout(() => {
        if (how === 'list') p.onevent({ kind: 3, pubkey: pk, created_at: 1, tags: [['p', 'b'.repeat(64)]] })
        p.oneose?.()
      }, 5)
      return { close() {} }
    } }
  }
  async querySync(relays, filter) {
    // The old path, modelled as the library behaves: every relay "ends",
    // the hung ones on the timer, and the events arrive as one array.
    const evs = []
    for (const u of relays) if (globalThis.__plan[u] === 'list') evs.push({ kind: 3, pubkey: filter.authors[0], created_at: 1, tags: [['p', 'b'.repeat(64)]] })
    return evs
  }
  close() {}
}`
let src = readFileSync(join(ROOT, 'assets/js/follow-set.js'), 'utf8')
const asModule = (code) => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`
src = src
  .replace(/from '\/assets\/widgets\/nostr-tools\.js[^']*'/, `from '${asModule(POOL)}'`)
  .replace(/from '\/assets\/js\/boosts-thread\.js[^']*'/, `from '${asModule(`export const STATIC_RELAYS = ${JSON.stringify(RELAYS)}`)}'`)
  .replace(/const FETCH_TIMEOUT_MS = \d+/, 'const FETCH_TIMEOUT_MS = 300')
const { resolveFollows } = await import(asModule(src))

const ME = 'a'.repeat(64)
const store = new Map([['lb_nostr_session', JSON.stringify({ method: 'local', pubkey: ME })]])
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) }
const plan = (...hows) => { globalThis.__plan = Object.fromEntries(RELAYS.map((u, i) => [u, hows[i]])); store.delete('ob_follows_v1') }

await check('every relay answers and none has a list: "empty", not "unavailable" (a new account)', async () => {
  plan('empty', 'empty', 'empty', 'empty')
  const r = await resolveFollows()
  assert.equal(r.status, 'empty')
  assert.deepEqual(r.follows, [ME])
})

await check('a relay that fails to connect does not stop the others answering for the set', async () => {
  plan('empty', 'empty', 'empty', 'fail')
  assert.equal((await resolveFollows()).status, 'empty')
})

await check('a relay still silent at the deadline might hold the list: "unavailable"', async () => {
  plan('empty', 'empty', 'empty', 'hang')
  assert.equal((await resolveFollows()).status, 'unavailable')
})

await check('one answer is not enough to say there is no list', async () => {
  plan('empty', 'fail', 'fail', 'fail')
  assert.equal((await resolveFollows()).status, 'unavailable')
})

await check('the first relay (Ditto) failing means no "empty": the others alone cannot say there is no list (2026-12-10)', async () => {
  plan('fail', 'empty', 'empty', 'empty')
  assert.equal((await resolveFollows()).status, 'unavailable')
  plan('hang', 'empty', 'empty', 'empty')
  assert.equal((await resolveFollows()).status, 'unavailable')
})

await check('a list on one relay is read', async () => {
  plan('empty', 'list', 'empty', 'hang')
  const r = await resolveFollows()
  assert.equal(r.status, 'ok')
  assert.ok(r.follows.includes('b'.repeat(64)))
})

await check('the nav is told: following nobody is remembered for this account, a list clears it, no answer changes nothing (2026-12-10)', async () => {
  globalThis.window = globalThis.window || { dispatchEvent: () => true }
  store.delete('ob_no_nostr_follows')
  plan('empty', 'empty', 'empty', 'empty')
  assert.equal((await resolveFollows()).status, 'empty')
  assert.equal(store.get('ob_no_nostr_follows'), ME, 'remembered as this pubkey')
  plan('empty', 'empty', 'empty', 'hang')
  assert.equal((await resolveFollows()).status, 'unavailable')
  assert.equal(store.get('ob_no_nostr_follows'), ME, 'a read nobody answered leaves it')
  plan('empty', 'list', 'empty', 'hang')
  assert.equal((await resolveFollows()).status, 'ok')
  assert.equal(store.has('ob_no_nostr_follows'), false, 'a list clears it')
  const nav = readFileSync(join(ROOT, 'assets/js/nav.js'), 'utf8')
  assert.ok(nav.includes("localStorage.getItem('ob_no_nostr_follows') === s.pubkey") && nav.includes('a[href="/#rail-follows"], a[href="/#rail-follows-songs"]'), 'nav.js reads the same key and hides both links')
  assert.ok(!/`|\$\{/.test(nav.slice(nav.indexOf('The Nostr Follows links'))), 'no backtick or dollar-brace in nav.js')
})

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`)

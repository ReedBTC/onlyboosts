/**
 * Most Favorited Songs (Reed, 2026-12-24): the homepage rail and
 * GET /api/v1/discover/most-favorited.
 *
 * Run: node scripts/test-most-favorited.mjs
 *
 * The shipped query over the collector's schema.sql in node:sqlite, with the
 * collector's `favorites` table (OB-back's DDL, created here when schema.sql
 * does not carry it yet), so the SQL that runs is the SQL that ships. What it
 * holds:
 *
 *   - a song counts the DISTINCT boosters whose public list carries it: an
 *     author with no boost in the index does not count (Reed: "Only count
 *     people who have boosted"); a song needs FAVORITES_MIN (2) of them;
 *   - songs only: a feed favorite (item '') is not one, nor an episode of a
 *     podcast, nor an item the index does not hold; a legacy entry with no
 *     feed counts toward its song, an entry naming another feed does not;
 *   - ordered by favorites, then the song's boosters, then its sats;
 *   - the endpoint answers /api/v1/episodes's record (episodeRecord) plus
 *     `favorites`, under `episodes`; limit 100 by default and at most;
 *     edge-cached ten minutes; HEAD and OPTIONS;
 *   - the homepage rail paints the same songs in the same order, and a D1
 *     with no favorites table answers an empty rail rather than failing the
 *     page (a failed rail keeps the homepage out of its cache);
 *   - /discover/most-favorited lists them all as song rows (result-row.js),
 *     same order, each saying how many boosters' lists hold it, the rows'
 *     Boost carrying the song and its show; the heading, the nav and the
 *     sitemap link it.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { mostFavoritedRows, FAVORITES_MIN } from '../functions/_shared/most-favorited.js'
import { onRequestGet, onRequestHead, onRequestOptions, MAX_ROWS, DEFAULT_ROWS, CACHE_SECS }
  from '../functions/api/v1/discover/most-favorited.js'
import { episodeRecord } from '../functions/api/v1/episodes.js'
import { RAILS } from '../functions/index.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

let passed = 0, failed = 0
async function check(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) }
  catch (err) { failed++; console.error(`  ✗ ${name}\n      ${err.message}`); process.exitCode = 1 }
}

function makeDb({ withFavorites = true } = {}) {
  const db = new DatabaseSync(':memory:')
  db.exec(readFileSync(join(ROOT, 'bots/global-boost-scan/d1/schema.sql'), 'utf8'))
  if (withFavorites) {
    db.exec(`CREATE TABLE IF NOT EXISTS favorites (pubkey TEXT NOT NULL, feed_guid TEXT NOT NULL, item_guid TEXT NOT NULL,
      list_created_at INTEGER NOT NULL, PRIMARY KEY (pubkey, feed_guid, item_guid))`)
  }
  const stmt = (sql, args) => ({
    bind: (...a) => stmt(sql, a),
    all: async () => ({ results: db.prepare(sql).all(...(args || [])) }),
  })
  return { db, env: { DB: { prepare: (sql) => stmt(sql) } } }
}

const ALBUM = 'album-guid', SINGLE = 'single-guid', SHOW = 'podcast-guid', OTHER = 'other-album'
const [P1, P2, P3, P4, NOBOOST] = ['p1', 'p2', 'p3', 'p4', 'never-boosted'].map((s) => s.padEnd(64, '0'))
function seed(db) {
  const pod = db.prepare(`INSERT INTO podcasts (podcast_guid, title, image, artwork, feed_url, medium, author, language, track_count)
    VALUES (?, ?, ?, NULL, ?, ?, ?, 'en', ?)`)
  pod.run(ALBUM, 'The Album', 'https://img/album.jpg', 'https://feed/album.xml', 'music', 'The Band', 12)
  pod.run(SINGLE, 'The Single', 'https://img/single.jpg', 'https://feed/single.xml', 'music', 'Solo', 1)
  pod.run(SHOW, 'A Podcast', 'https://img/pod.jpg', 'https://feed/pod.xml', 'podcast', 'Host', 40)
  pod.run(OTHER, 'Another Album', 'https://img/other.jpg', 'https://feed/other.xml', 'music', 'Others', 9)
  const ep = db.prepare(`INSERT INTO episodes (item_guid, podcast_guid, title, image, enclosure_url, boost_count, total_sats, booster_count, latest_ts)
    VALUES (?, ?, ?, NULL, ?, ?, ?, ?, 1798000000)`)
  ep.run('song-a', ALBUM, 'Song A', 'https://audio/a.mp3', 9, 900, 5)
  ep.run('song-b', ALBUM, 'Song B', 'https://audio/b.mp3', 3, 300, 2)
  ep.run('song-c', ALBUM, 'Song C', 'https://audio/c.mp3', 3, 300, 2)
  ep.run('song-d', ALBUM, 'Song D', 'https://audio/d.mp3', 6, 100, 4)
  ep.run('single-s', SINGLE, 'Single S', 'https://audio/s.mp3', 2, 50, 1)
  ep.run('episode-e', SHOW, 'Episode E', 'https://audio/e.mp3', 9, 9000, 9)
  for (const [i, pk] of [P1, P2, P3, P4].entries()) {
    db.prepare(`INSERT INTO boosts (event_id, booster_pubkey, created_at, sats, podcast_guid, item_guid) VALUES (?, ?, ?, 10, ?, 'song-a')`)
      .run(`ev${i}`, pk, 1798000000 + i, ALBUM)
  }
  const fav = db.prepare(`INSERT INTO favorites (pubkey, feed_guid, item_guid, list_created_at) VALUES (?, ?, ?, 1)`)
  const put = (pk, feed, item) => fav.run(pk, feed, item)
  for (const pk of [P1, P2, P3]) put(pk, ALBUM, 'song-a')
  put(P4, '', 'song-a')                         // the legacy form, no feed: counts toward Song A
  put(P1, '', 'song-a')                         // one person in both forms is still one favorite
  for (const pk of [P1, P2, NOBOOST]) put(pk, ALBUM, 'song-b')   // two boosters: in
  for (const pk of [P1, NOBOOST]) put(pk, ALBUM, 'song-c')       // one booster: out
  for (const pk of [P3, P4]) put(pk, ALBUM, 'song-d')            // two, more boosters than B
  for (const pk of [P2, P3]) put(pk, SINGLE, 'single-s')         // a single is a song: in
  for (const pk of [P1, P2, P3, P4]) put(pk, SHOW, 'episode-e')  // a podcast episode: out
  for (const pk of [P1, P2, P3, P4]) put(pk, ALBUM, '')          // a feed favorite: out
  for (const pk of [P1, P2]) put(pk, ALBUM, 'not-in-the-index')  // no episodes row: out
  for (const pk of [P3, P4]) put(pk, OTHER, 'song-b')            // names another feed: not Song B's
}

const { db, env } = makeDb(); seed(db)
const call = (qs = '', e = env) => onRequestGet({ request: new Request(`https://onlyboosts.social/api/v1/discover/most-favorited${qs}`), env: e })

console.log('\nwho counts, and what is a song')
await check('boosters only, two lists at least, songs the index holds, ordered by favorites then boosters then sats', async () => {
  assert.equal(FAVORITES_MIN, 2)
  const rows = await mostFavoritedRows(env, 50)
  assert.deepEqual(rows.map((r) => [r.item_guid, r.favorites]), [['song-a', 4], ['song-d', 2], ['song-b', 2], ['single-s', 2]])
})

console.log('\nthe endpoint')
await check('/api/v1/episodes\'s record, plus favorites, under episodes', async () => {
  const j = await (await call()).json()
  assert.equal(j.count, 4)
  assert.equal(j.min_favorites, 2)
  const a = j.episodes[0]
  const rows = await mostFavoritedRows(env, 50)
  assert.deepEqual(a, { ...episodeRecord(rows[0]), favorites: 4 })
  assert.equal(a.guid, 'song-a'); assert.equal(a.title, 'Song A'); assert.equal(a.url, 'https://audio/a.mp3')
  assert.equal(a.img, 'https://img/album.jpg', 'a song with no art wears the album\'s')
  assert.deepEqual([a.show.guid, a.show.title, a.show.feed, a.show.medium, a.show.author, a.show.single], [ALBUM, 'The Album', 'https://feed/album.xml', 'music', 'The Band', false])
  assert.equal(j.episodes.find((r) => r.guid === 'single-s').show.single, true)
  assert.deepEqual(Object.keys(a), [...Object.keys(episodeRecord(rows[0])), 'favorites'])
})
await check('limit 100 by default and at most; edge-cached ten minutes; HEAD and OPTIONS', async () => {
  assert.deepEqual([DEFAULT_ROWS, MAX_ROWS, CACHE_SECS], [100, 100, 600])
  const seen = []
  const spy = { DB: { prepare: () => ({ bind: (...a) => { seen.push(a); return { all: async () => ({ results: [] }) } } }) } }
  for (const qs of ['', '?limit=500', '?limit=3']) await call(qs, spy)
  assert.deepEqual(seen, [[2, 100], [2, 100], [2, 3]])
  assert.deepEqual((await (await call('?limit=2')).json()).episodes.map((r) => r.guid), ['song-a', 'song-d'])
  const r = await call()
  assert.equal(r.headers.get('Cache-Control'), 'public, max-age=600')
  const h = await onRequestHead({ request: new Request('https://onlyboosts.social/api/v1/discover/most-favorited', { method: 'HEAD' }), env })
  assert.equal(h.status, 200); assert.equal(await h.text(), '')
  assert.equal((await onRequestOptions({ request: new Request('https://x/', { method: 'OPTIONS' }) })).status, 204)
})

console.log('\nthe homepage rail')
await check('the rail paints the same songs in the same order, as song tiles', async () => {
  const { html, lead } = await RAILS['most-favorited'](env)
  const order = [...html.matchAll(/href="\/episode\/([^"?/]+)/g)].map((m) => decodeURIComponent(m[1]))
  assert.deepEqual([...new Set(order)], ['song-a', 'song-d', 'song-b', 'single-s'])
  assert.match(html, /Song A/)
  assert.equal(lead, null, 'no hero slide')
})
await check('no favorites table yet: an empty rail and an empty answer, never a failure', async () => {
  const bare = makeDb({ withFavorites: false })
  const hasTable = bare.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'favorites'").get()
  if (hasTable) bare.db.exec('DROP TABLE favorites')
  const { html } = await RAILS['most-favorited'](bare.env)
  assert.match(html, /No song is on two members/)
  assert.equal((await (await call('', bare.env)).json()).count, 0)
  const broken = { DB: { prepare: () => ({ bind: () => ({ all: async () => { throw new Error('D1_ERROR: no such column: e.nope') } }) }) } }
  await assert.rejects(() => RAILS['most-favorited'](broken), /no such column/, 'any other error still fails')
})
await check('the homepage places it after New and Noteworthy Music, the browser can fill it, and the heading links the whole list', async () => {
  const index = readFileSync(join(ROOT, 'index.html'), 'utf8')
  assert.ok(index.indexOf('data-rail="most-favorited"') > index.indexOf('data-rail="new-music"'))
  assert.match(index, /<h2 id="rail-most-favorited"><a href="\/discover\/most-favorited">Most Favorited Songs<\/a><\/h2>/)
  assert.match(index, /<!--OB:RAIL:most-favorited--><p class="rail-placeholder">[^<]*<\/p><!--\/OB:RAIL:most-favorited-->/)
  assert.match(readFileSync(join(ROOT, 'assets/js/discover.js'), 'utf8'), /'most-favorited': \{ url: `\/api\/v1\/discover\/most-favorited\?limit=\$\{TILES\}`, rows: \(j\) => j\.episodes/)
})

console.log('\nthe whole list, /discover/most-favorited')
await check('every song as a row, in the rail\'s order, each saying how many boosters\' lists hold it', async () => {
  const { onRequestGet: discoverGet, PAGES } = await import('../functions/discover/[key].js')
  const shell = readFileSync(join(ROOT, 'discover.html'), 'utf8')
  const ASSETS = { fetch: async () => new Response(shell, { status: 200, headers: { 'Content-Type': 'text/html' } }) }
  const get = (e) => discoverGet({ request: new Request('https://ob.invalid/discover/most-favorited'), env: { ...e, ASSETS }, params: { key: 'most-favorited' } })
  const seen = []
  const spy = { DB: { prepare: () => ({ bind: (...a) => { seen.push(a); return { all: async () => ({ results: [] }) } } }) } }
  const empty = await (await get(spy)).text()
  assert.deepEqual(seen, [[2, 100]], 'the page asks for 100')
  assert.match(empty, /Nothing here yet\./)
  const r = await get(env); const h = await r.text()
  assert.equal(r.status, 200)
  assert.ok(h.includes('<title>Most Favorited Songs — OnlyBoosts</title>') && h.includes('/discover/most-favorited" />'))
  assert.ok(!h.includes('<!--OB:DISCOVER-->') && !h.includes('pcast-list'), 'rows, not show cards')
  assert.match(h, /<ul class="ep-list cs-list discover-rows">/)
  const order = [...h.matchAll(/<li class="cs-row"[^>]*>.*?href="\/episode\/([^"?/]+)/gs)].map((m) => decodeURIComponent(m[1]))
  assert.deepEqual(order, ['song-a', 'song-d', 'song-b', 'single-s'])
  assert.equal((h.match(/<li class="cs-row"/g) || []).length, 4)
  assert.ok(h.includes('Favorited by 4 boosters') && (h.match(/Favorited by 2 boosters/g) || []).length === 3)
  assert.match(h, /data-rr-boost="episode"/)
  assert.ok(h.includes(`data-show-guid="${ALBUM}"`) && h.includes('data-guid="song-a"'), 'the Boost carries the song and its album')
  assert.ok(PAGES['most-favorited'].html, 'a row page')
})
await check('the nav, the sitemap, /discover and /about name it', async () => {
  const nav = readFileSync(join(ROOT, 'partials/nav.html'), 'utf8')
  assert.equal((nav.match(/<a href="\/discover\/most-favorited">Most Favorited Songs<\/a>/g) || []).length, 2, 'the menu and the Music ribbon')
  assert.match(readFileSync(join(ROOT, 'functions/sitemap.xml.js'), 'utf8'), /loc: "\/discover\/most-favorited"/)
  assert.match(readFileSync(join(ROOT, 'discover.html'), 'utf8'), /<a href="\/discover\/most-favorited">Most Favorited Songs<\/a>/)
  assert.match(readFileSync(join(ROOT, 'docs', 'recommendations.html'), 'utf8'), /<h3>Most Favorited Songs<\/h3>/)
})

console.log(`\n${passed} passed, ${failed} failed`)

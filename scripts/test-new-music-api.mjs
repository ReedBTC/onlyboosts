/**
 * GET /api/v1/discover/new-music: New and Noteworthy Music as JSON
 * (2026-12-24, OnlyBoosts Radio's Discover tab; Reed asked for the rail there).
 *
 * Run: node scripts/test-new-music-api.mjs
 *
 * The shipped handler over the collector's own schema (node:sqlite behind a
 * D1 shim), so the SQL that runs is the SQL that ships. What it holds:
 *
 *   - the rows are the homepage rail's rule, newShowsRows' music side: a music
 *     feed whose first boost landed in the last 90 days, two or more boosters,
 *     a title; ordered by boosters, then sats; podcasts, older debuts, one
 *     booster and untitled feeds stay off;
 *   - the record is /api/v1/podcasts's field for field (its showRecord keys,
 *     read from podcasts.js so the two cannot drift), under `podcasts`, plus
 *     `first_boost_ts` and `single` (track_count 1 only; NULL is not a single);
 *   - `limit` defaults to and stops at 100 (what /discover/new-music lists);
 *     the answer is edge-cached ten minutes; HEAD and OPTIONS answer.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { onRequestGet, onRequestHead, onRequestOptions, newMusicRecord, MAX_ROWS, CACHE_SECS }
  from '../functions/api/v1/discover/new-music.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

let passed = 0, failed = 0
async function check(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) }
  catch (err) { failed++; console.error(`  ✗ ${name}\n      ${err.message}`); process.exitCode = 1 }
}

const db = new DatabaseSync(':memory:')
db.exec(readFileSync(join(ROOT, 'bots/global-boost-scan/d1/schema.sql'), 'utf8'))
const stmt = (sql, args) => ({
  bind: (...a) => stmt(sql, a),
  all: async () => ({ results: db.prepare(sql).all(...(args || [])) }),
  first: async () => db.prepare(sql).get(...(args || [])) ?? null,
})
const env = { DB: { prepare: (sql) => stmt(sql) } }

const DAY = 86400
const now = Math.floor(Date.now() / 1000)
const ins = db.prepare(`INSERT INTO podcasts (podcast_guid, title, image, artwork, author, medium, feed_url, publisher_guid, language,
  boost_count, total_sats, booster_count, episode_count, latest_ts, first_boost_ts, track_count)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
const row = (guid, { title = guid.toUpperCase(), medium = 'music', boosters = 3, sats = 100, first = now - 10 * DAY, tracks = 10, publisher = null, art = null } = {}) =>
  ins.run(guid, title, `https://img.example/${guid}.jpg`, art, `Artist ${guid}`, medium, `https://feed.example/${guid}.xml`, publisher, 'en',
    boosters + 1, sats, boosters, tracks, now - DAY, first, tracks)
row('album-a', { boosters: 3, sats: 500, publisher: 'pub-a', art: 'https://img.example/a2.jpg' })
row('album-b', { boosters: 3, sats: 900, first: now - 20 * DAY })
row('single-c', { boosters: 2, sats: 50, first: now - 5 * DAY, tracks: 1 })
row('unknown-h', { boosters: 2, sats: 40, tracks: null })
row('one-booster', { boosters: 1, sats: 5000 })
row('old-debut', { boosters: 9, first: now - 100 * DAY })
row('a-podcast', { medium: 'podcast', boosters: 9 })
row('no-medium', { medium: null, boosters: 9 })
row('untitled', { title: '', boosters: 9 })

const get = (qs = '') => onRequestGet({ request: new Request(`https://onlyboosts.social/api/v1/discover/new-music${qs}`), env })

console.log('\nthe rows: the homepage rail\'s rule')
await check('music debuts in the last 90 days with two or more boosters, by boosters then sats', async () => {
  const j = await (await get()).json()
  assert.deepEqual(j.podcasts.map((r) => r.guid), ['album-b', 'album-a', 'single-c', 'unknown-h'])
  assert.equal(j.count, 4)
  assert.equal(j.window_days, 90)
})

console.log('\nthe record: /api/v1/podcasts\'s, plus the debut and the single flag')
await check('every showRecord key from podcasts.js, then first_boost_ts and single, nothing else', async () => {
  const src = readFileSync(join(ROOT, 'functions/api/v1/podcasts.js'), 'utf8')
  const body = src.slice(src.indexOf('function showRecord(r)'), src.indexOf('\n}\n', src.indexOf('function showRecord(r)')))
  const keys = [...body.replace(/\/\/.*$/gm, '').matchAll(/(?:^|[\s,{])([a-z_0-9]+):/gim)].map((m) => m[1])
  assert.ok(keys.length >= 14 && keys.includes('art2') && keys.includes('publisher'), `read showRecord's keys: ${keys}`)
  const j = await (await get()).json()
  assert.deepEqual(Object.keys(j.podcasts[0]), [...keys, 'first_boost_ts', 'single'])
})
await check('the fields carry the row: art, feed, artist, publisher, figures', async () => {
  const a = (await (await get()).json()).podcasts.find((r) => r.guid === 'album-a')
  assert.equal(a.img, 'https://img.example/album-a.jpg')
  assert.equal(a.art2, 'https://img.example/a2.jpg')
  assert.equal(a.feed, 'https://feed.example/album-a.xml')
  assert.equal(a.medium, 'music')
  assert.equal(a.author, 'Artist album-a')
  assert.equal(a.publisher, 'pub-a')
  assert.equal(a.language, 'en')
  assert.deepEqual([a.sats, a.boosts, a.boosters], [500, 4, 3])
  assert.equal(a.first_boost_ts, now - 10 * DAY)
})
await check('single is true for one track only; NULL is not a single', async () => {
  const j = await (await get()).json()
  const by = Object.fromEntries(j.podcasts.map((r) => [r.guid, r.single]))
  assert.deepEqual(by, { 'album-b': false, 'album-a': false, 'single-c': true, 'unknown-h': false })
  assert.equal(newMusicRecord({ track_count: null }).single, false)
})

console.log('\nthe request')
await check('limit defaults to and stops at 100; a smaller one is honoured', async () => {
  assert.equal(MAX_ROWS, 100)
  const seen = []
  const spy = { prepare: (sql) => ({ bind: (...a) => { seen.push(a); return { all: async () => ({ results: [] }) } } }) }
  for (const qs of ['', '?limit=500', '?limit=2', '?limit=junk']) await onRequestGet({ request: new Request(`https://x/api/v1/discover/new-music${qs}`), env: { DB: spy } })
  assert.deepEqual(seen.map((a) => a[a.length - 1]), [100, 100, 2, 100])
  assert.deepEqual((await (await get('?limit=2')).json()).podcasts.map((r) => r.guid), ['album-b', 'album-a'])
})
await check('edge-cached ten minutes, JSON, with CORS', async () => {
  const r = await get()
  assert.equal(CACHE_SECS, 600)
  assert.equal(r.headers.get('Cache-Control'), 'public, max-age=600')
  assert.equal(r.headers.get('Content-Type'), 'application/json')
  assert.ok(r.headers.get('Access-Control-Allow-Origin'))
})
await check('HEAD answers the status with no body; OPTIONS is the preflight', async () => {
  const h = await onRequestHead({ request: new Request('https://onlyboosts.social/api/v1/discover/new-music', { method: 'HEAD' }), env })
  assert.equal(h.status, 200)
  assert.equal(await h.text(), '')
  const o = await onRequestOptions({ request: new Request('https://onlyboosts.social/api/v1/discover/new-music', { method: 'OPTIONS' }) })
  assert.equal(o.status, 204)
})

console.log(`\n${passed} passed, ${failed} failed`)

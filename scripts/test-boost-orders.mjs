#!/usr/bin/env node
/**
 * Every per-boost order on the site, end to end, over a `node:sqlite` build of
 * the real `schema.sql`:
 *
 *   - the Boosts feed: the SHIPPED readers in `assets/js/ob-live.js` over the
 *     SHIPPED `GET /api/v1/boosts` and `POST /api/v1/boosts/follows`;
 *   - the detail pages' #boosts: the SHIPPED `fetchWholeCorpus`
 *     (`assets/js/boost-corpus.js`) over the SHIPPED `?corpus=1` on
 *     `/api/v1/podcasts`, `/api/v1/publishers` and `/api/v1/boosters`.
 *
 * Why it exists: until 2026-12-01 the feed's "Largest boost" on All and 1Y
 * sorted only the rows the browser had loaded (90,000 sats at the top against a
 * 2,100,000-sat boost in the index), and the detail pages' corpus stopped at
 * 2,000 rows, which two subjects had passed. Both are keyset-paged now, and the
 * one thing that goes wrong with a keyset is a row skipped or repeated at a page
 * boundary, most of all at a tie, a NULL, or (on a credited corpus) one boost
 * listed twice. So the expectations are a brute-force sort, never hand-written,
 * over random corpora built to be full of all three.
 *
 *   node scripts/test-boost-orders.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { onRequestGet } from '../functions/api/v1/boosts.js'
import { onRequestPost } from '../functions/api/v1/boosts/follows.js'
import { onRequestGet as podcastGet } from '../functions/api/v1/podcasts/[guid].js'
import { onRequestGet as publisherGet } from '../functions/api/v1/publishers/[guid].js'
import { onRequestGet as boosterGet } from '../functions/api/v1/boosters/[npub].js'
import { BOOST_SELECT, BOOST_ORDERS, CORPUS_PAGE } from '../functions/api/v1/_common.js'
import { fetchWholeCorpus } from '../assets/js/boost-corpus.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCHEMA = readFileSync(join(ROOT, 'bots/global-boost-scan/d1/schema.sql'), 'utf8')

let passed = 0, failed = 0
async function check(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) }
  catch (err) { failed++; console.error(`  ✗ ${name}\n      ${err.message}`); process.exitCode = 1 }
}

// ── The database and the D1 shim ────────────────────────────────────────────
let db
const stmt = (sql, args) => ({
  bind: (...a) => stmt(sql, a),
  all: async () => ({ results: db.prepare(sql).all(...(args || [])) }),
  first: async () => db.prepare(sql).get(...(args || [])) ?? null,
})
const env = { DB: { prepare: (sql) => stmt(sql) } }

// ── The shipped reader, its one absolute import pointed at the real file ────
const dir = mkdtempSync(join(tmpdir(), 'ob-orders-'))
writeFileSync(join(dir, 'ob-live.js'), readFileSync(join(ROOT, 'assets/js/ob-live.js'), 'utf8')
  .replace(/from '\/assets\/js\/ob-data\.js[^']*'/, `from '${pathToFileURL(join(ROOT, 'assets/js/ob-data.js')).href}'`))
const { orderedBoostReader, globalBoostReader } = await import(pathToFileURL(join(dir, 'ob-live.js')).href)

// fetch → the shipped handlers. Counts requests so a test can see paging.
let requests = 0
globalThis.fetch = async (input, init = {}) => {
  requests++
  const url = new URL(String(input), 'https://onlyboosts.social')
  const request = new Request(url, init)
  if (url.pathname === '/api/v1/boosts') return onRequestGet({ request, env })
  if (url.pathname === '/api/v1/boosts/follows') return onRequestPost({ request, env })
  const m = url.pathname.match(/^\/api\/v1\/(podcasts|publishers|boosters)\/([^/]+)$/)
  if (m) {
    const key = decodeURIComponent(m[2])
    const h = { podcasts: podcastGet, publishers: publisherGet, boosters: boosterGet }[m[1]]
    return h({ request, env, params: { guid: key, npub: key }, waitUntil: () => {} })
  }
  throw new Error(`unexpected fetch ${url}`)
}
const get = (qs) => onRequestGet({ request: new Request(`https://onlyboosts.social/api/v1/boosts?${qs}`), env })
const post = (body) => onRequestPost({ request: new Request('https://onlyboosts.social/api/v1/boosts/follows', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), env })

// ── Random corpora ──────────────────────────────────────────────────────────
// mulberry32: 32-bit integer arithmetic throughout, so the stream cannot
// collapse into a short cycle the way a float LCG does past 2^53.
let seed = 20261201
const rand = () => {
  seed = (seed + 0x6D2B79F5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const pick = (a) => a[Math.floor(rand() * a.length)]
const hex = () => Array.from({ length: 64 }, () => '0123456789abcdef'[Math.floor(rand() * 16)]).join('')
const PKS = [hex(), hex(), hex(), hex()]

function build(n) {
  db = new DatabaseSync(':memory:')
  db.exec(SCHEMA)
  const items = ['i1', 'i2', 'i3', 'i4', 'i5', 'gone']   // `gone` has no episode row
  const pub = { i1: 1000, i2: 1000, i3: 2000, i4: null, i5: 500 }
  const ins = db.prepare(`INSERT INTO episodes (item_guid, title, published, podcast_guid) VALUES (?, ?, ?, 'p')`)
  for (const [k, v] of Object.entries(pub)) ins.run(k, k, v)
  const rows = []
  const b = db.prepare(`INSERT INTO boosts (event_id, booster_pubkey, created_at, sats, podcast_guid, item_guid)
                        VALUES (?, ?, ?, ?, 'p', ?)`)
  for (let i = 0; i < n; i++) {
    const r = { id: hex(), pk: pick(PKS), ts: pick([100, 200, 200, 300, 400, 400, 500]),
                sats: pick([null, 0, 21, 21, 100, 100, 5000]), item: pick(items) }
    r.pub = pub[r.item] ?? null
    b.run(r.id, r.pk, r.ts, r.sats, r.item)
    rows.push(r)
  }
  return rows
}

// The orders written out longhand, independent of the SQL. NULL sinks.
const desc = (a, b) => (a === b ? 0 : a > b ? -1 : 1)
const nullLast = (a, b) => (a == null && b == null ? 0 : a == null ? 1 : b == null ? -1 : desc(a, b))
const EXPECT = {
  recent:  (a, b) => desc(a.ts, b.ts) || desc(a.id, b.id),
  sats:    (a, b) => nullLast(a.sats, b.sats) || desc(a.ts, b.ts) || desc(a.id, b.id),
}

async function pageAll(fetchPage) {
  const ids = []
  let cursor = null
  for (let guard = 0; guard < 500; guard++) {
    const res = await fetchPage(cursor)
    assert.equal(res.status, 200, `HTTP ${res.status}`)
    const d = await res.json()
    ids.push(...d.boosts.map((x) => x.id))
    if (!d.next_cursor) return ids
    cursor = d.next_cursor
  }
  throw new Error('paging did not terminate')
}

console.log('\nThe Boosts feed orders')

await check('every order pages through the whole window exactly once (300 random corpora, both scopes)', async () => {
  for (let t = 0; t < 300; t++) {
    const rows = build(Math.floor(rand() * 40))
    const order = pick(['recent', 'sats'])
    const limit = 1 + Math.floor(rand() * 6)
    const since = pick([null, null, 200, 400])
    const authors = pick([null, [PKS[0], PKS[2]]])
    const want = rows
      .filter((r) => since == null || r.ts >= since)
      .filter((r) => !authors || authors.includes(r.pk))
      .sort(EXPECT[order]).map((r) => r.id)
    const got = await pageAll((cursor) => {
      if (authors) return post({ authors, sort: order, limit, cursor, ...(since != null ? { since } : {}) })
      const qs = new URLSearchParams({ sort: order, limit: String(limit) })
      if (cursor) qs.set('cursor', cursor)
      if (since != null) qs.set('since', String(since))
      return get(qs)
    })
    assert.deepEqual(got, want, `corpus ${t}: ${order} limit=${limit} since=${since} ${authors ? 'follows' : 'global'}`)
  }
})

await check('orderedBoostReader appends pages in the server\'s order and never re-sorts them', async () => {
  for (let t = 0; t < 40; t++) {
    const rows = build(250 + Math.floor(rand() * 200))     // past one 200-row page
    for (const sort of ['sats']) {
      const authors = pick([null, [PKS[1], PKS[3]]])
      const want = rows.filter((r) => !authors || authors.includes(r.pk)).sort(EXPECT[sort]).map((r) => r.id)
      const reader = orderedBoostReader({ sort, authors })
      requests = 0
      while (reader.hasMore) await reader.loadMore()
      assert.deepEqual(reader.rows.map((r) => r.id), want, `${sort} ${authors ? 'follows' : 'global'}`)
      assert.ok(want.length <= 200 || requests >= 2, 'a corpus past one page took more than one request')
    }
  }
})

await check('the regression itself: the largest boost leads Global · All, not the largest of the first page', async () => {
  const rows = build(0)
  const ins = db.prepare(`INSERT INTO boosts (event_id, booster_pubkey, created_at, sats) VALUES (?, ?, ?, ?)`)
  // An old giant, then 250 newer small boosts: more than the first chronological page.
  ins.run(hex(), PKS[0], 1, 2_100_000)
  for (let i = 0; i < 250; i++) ins.run(hex(), PKS[1], 1000 + i, 90_000 - i)
  const first = globalBoostReader()
  await first.loadMore()
  assert.ok(!first.rows.some((r) => r.sats === 2_100_000), 'the setup must hide the giant past page one')
  const reader = orderedBoostReader({ sort: 'sats' })
  await reader.loadMore()
  assert.equal(reader.rows[0].sats, 2_100_000)
  void rows
})

await check('a cursor from another order, or a mangled one, is a 400 on the sats order', async () => {
  build(30)
  const d = await (await get('sort=recent&limit=5')).json()
  assert.ok(d.next_cursor)
  assert.equal((await get(`sort=sats&cursor=${encodeURIComponent(d.next_cursor)}`)).status, 400, 'a default cursor on sats')
  assert.equal((await get('sort=sats&cursor=bm9wZQ%3D%3D')).status, 400, 'garbage on sats')
  const s = await (await get('sort=sats&limit=5')).json()
  // A sats cursor handed to the default order is not one it can read: the
  // default keeps its old leniency and starts again, it does not misread it.
  assert.equal((await get(`cursor=${encodeURIComponent(s.next_cursor)}`)).status, 200, 'sats cursor on default')
  assert.equal((await post({ authors: [PKS[0]], sort: 'sats', cursor: d.next_cursor })).status, 400, 'default cursor on follows sats')
  // The chronological cursor keeps its old leniency: unreadable means page one.
  assert.equal((await get('cursor=bm9wZQ%3D%3D')).status, 200)
})

await check('an unknown sort is the default order, as it always was, `episode` included since it left', async () => {
  for (const sort of ['bogus', 'episode']) {
    const rows = build(20)
    const d = await (await get(`sort=${sort}&limit=50`)).json()
    assert.deepEqual(d.boosts.map((x) => x.id), rows.sort(EXPECT.recent).map((r) => r.id))
  }
})

await check('the nav ribbon\'s call is unchanged: sort=sats&range=1w&limit=5 answers the top five of the week', async () => {
  db = new DatabaseSync(':memory:')
  db.exec(SCHEMA)
  const now = Math.floor(Date.now() / 1000)
  const ins = db.prepare(`INSERT INTO boosts (event_id, booster_pubkey, created_at, sats) VALUES (?, ?, ?, ?)`)
  ins.run(hex(), PKS[0], now - 30 * 86400, 9_999_999)       // outside the week
  const week = [10, 500, 20, 400, 30, 300, 40].map((s, i) => { ins.run(hex(), PKS[1], now - i * 3600, s); return s })
  const d = await (await get('sort=sats&range=1w&limit=5')).json()
  assert.deepEqual(d.boosts.map((x) => x.sats), week.sort((a, b) => b - a).slice(0, 5))
})

await check('idx_boosts_sats encodes BOOST_ORDERS.sats, and all time reads it with no sort', async () => {
  const m = SCHEMA.match(/CREATE INDEX IF NOT EXISTS idx_boosts_sats\s+ON boosts\(([^)]*)\)/)
  assert.ok(m, 'schema.sql declares idx_boosts_sats')
  assert.equal(m[1].replace(/\s+/g, ' ').trim(), BOOST_ORDERS.sats.replace(/b\./g, ''))
  build(50)
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${BOOST_SELECT} ORDER BY ${BOOST_ORDERS.sats} LIMIT 200`).all()
    .map((r) => r.detail).join(' | ')
  assert.match(plan, /idx_boosts_sats/)
  assert.doesNotMatch(plan, /TEMP B-TREE/)
})

await check('the shipped sats query reads the index its window calls for (SATS_BY_TIME)', async () => {
  build(60)
  // Record what the handler prepares and binds, then ask SQLite for its plan.
  const seen = []
  const rec = (sql, args) => ({
    bind: (...a) => rec(sql, a),
    all: async () => { seen.push({ sql, args: args || [] }); return { results: db.prepare(sql).all(...(args || [])) } },
  })
  const planOf = async (qs) => {
    seen.length = 0
    const res = await onRequestGet({ request: new Request(`https://onlyboosts.social/api/v1/boosts?${qs}`),
                                     env: { DB: { prepare: (sql) => rec(sql) } } })
    assert.equal(res.status, 200, qs)
    const { sql, args } = seen[0]
    return db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map((r) => r.detail).join(' | ')
  }
  const now = Math.floor(Date.now() / 1000)
  const d = await (await get('sort=sats&range=1w&limit=2')).json()
  for (const [qs, want] of [
    ['sort=sats', /idx_boosts_sats/],
    ['sort=sats&range=1y', /idx_boosts_sats/],
    [`sort=sats&since=${now - 300 * 86400}`, /idx_boosts_sats/],
    ['sort=sats&range=1w&limit=5', /idx_boosts_created/],        // the nav ribbon
    ['sort=sats&range=1m', /idx_boosts_created/],
    [`sort=sats&since=${now - 7 * 86400}`, /idx_boosts_created/],
    [`sort=sats&range=1w&cursor=${encodeURIComponent(d.next_cursor || '')}`, /idx_boosts_created/],
    [`sort=sats&podcast=p`, /idx_boosts_podcast/],
  ]) {
    assert.match(await planOf(qs), want, qs)
  }
  assert.doesNotMatch(await planOf('sort=sats'), /TEMP B-TREE/)
})

// ── The detail pages' corpus ────────────────────────────────────────────────
console.log('\nThe detail pages\' #boosts corpus')

const SHOW = 'show-a', SONGS = 'songs-b', ARTIST = 'artist-1'
/* Past one CORPUS_PAGE, with few distinct timestamps so page boundaries land
 * inside tie groups, and song splits whose BOTH sides credit the same feed so
 * one boost is two rows of one corpus. Returns the credited rows, which is
 * what /show and /artist list, and the plain rows, which is /booster's. */
function buildCorpus(n) {
  db = new DatabaseSync(':memory:')
  db.exec(SCHEMA)
  db.prepare(`INSERT INTO publishers (publisher_guid, title) VALUES (?, 'Artist')`).run(ARTIST)
  const pod = db.prepare(`INSERT INTO podcasts (podcast_guid, title, medium, publisher_guid) VALUES (?, ?, ?, ?)`)
  pod.run(SHOW, 'Show', 'podcast', null)
  pod.run(SONGS, 'Songs', 'music', ARTIST)
  const ins = db.prepare(`INSERT INTO boosts (event_id, booster_pubkey, created_at, sats, podcast_guid, item_guid)
                         VALUES (?, ?, ?, ?, ?, ?)`)
  const cr = db.prepare(`INSERT INTO boost_credits (event_id, role, podcast_guid, item_guid, sats, pct, method)
                         VALUES (?, ?, ?, ?, ?, 50, 'rss')`)
  const plain = []
  const credited = []
  for (let i = 0; i < n; i++) {
    const id = hex()
    const pk = rand() < 0.6 ? PKS[0] : pick(PKS)
    const ts = 1000 + Math.floor(rand() * 40)
    const feed = pick([SHOW, SHOW, SONGS])
    ins.run(id, pk, ts, 100, feed, 'ep')
    plain.push({ id, pk, ts, role: '' })
    const split = rand()
    if (split < 0.08) {           // both sides on this feed: one boost, two rows
      cr.run(id, 'track', feed, 'song', 50); cr.run(id, 'host', feed, 'ep', 50)
      credited.push({ id, ts, role: 'track', feed }, { id, ts, role: 'host', feed })
    } else if (split < 0.16) {    // a song on the music feed heard on the show
      cr.run(id, 'track', SONGS, 'song', 50); cr.run(id, 'host', SHOW, 'ep', 50)
      credited.push({ id, ts, role: 'track', feed: SONGS }, { id, ts, role: 'host', feed: SHOW })
    } else {
      credited.push({ id, ts, role: '', feed })
    }
  }
  return { plain, credited }
}
const corpusOrderJs = (a, b) => desc(a.ts, b.ts) || desc(a.id, b.id) || desc(a.role, b.role)
const keys = (rows) => rows.map((r) => `${r.id}|${r.role}`)

await check('fetchWholeCorpus walks every page of /show, /artist and /booster: every row once, ties and double credits included', async () => {
  for (let t = 0; t < 6; t++) {
    // Sized so all three subjects span more than one page: the artist's music
    // feed takes about a third of the rows, the main booster about two thirds.
    const { plain, credited } = buildCorpus(3 * CORPUS_PAGE + 300 + Math.floor(rand() * 1500))
    requests = 0
    const show = await fetchWholeCorpus(`/api/v1/podcasts/${SHOW}?corpus=1`)
    assert.deepEqual(keys(show.boosts.map((b) => ({ id: b.id, role: b.credit?.role || '' }))),
      keys(credited.filter((r) => r.feed === SHOW).sort(corpusOrderJs)), `show, corpus ${t}`)
    const art = await fetchWholeCorpus(`/api/v1/publishers/${ARTIST}?corpus=1`)
    assert.deepEqual(keys(art.boosts.map((b) => ({ id: b.id, role: b.credit?.role || '' }))),
      keys(credited.filter((r) => r.feed === SONGS).sort(corpusOrderJs)), `artist, corpus ${t}`)
    const who = await fetchWholeCorpus(`/api/v1/boosters/${PKS[0]}?corpus=1`)
    assert.deepEqual(who.boosts.map((b) => b.id),
      plain.filter((r) => r.pk === PKS[0]).sort(corpusOrderJs).map((r) => r.id), `booster, corpus ${t}`)
    assert.equal(show.truncated || art.truncated || who.truncated, false)
    assert.ok(requests >= 6, `every subject took more than one page (${requests} requests)`)
  }
})

await check('a page boundary BETWEEN the two rows of one double-credited boost loses neither', async () => {
  // Random corpora reach this boundary only by luck, so it is built: a page's
  // worth of newer boosts minus one, then one boost credited twice to the show
  // ('track' sorts first, so it ends page one and 'host' must open page two).
  db = new DatabaseSync(':memory:')
  db.exec(SCHEMA)
  db.prepare(`INSERT INTO podcasts (podcast_guid, title, medium) VALUES (?, 'Show', 'podcast')`).run(SHOW)
  const ins = db.prepare(`INSERT INTO boosts (event_id, booster_pubkey, created_at, sats, podcast_guid, item_guid)
                         VALUES (?, ?, ?, 100, ?, 'ep')`)
  for (let i = 0; i < CORPUS_PAGE - 1; i++) ins.run(hex(), PKS[1], 5000 + i, SHOW)
  const pair = hex()
  ins.run(pair, PKS[1], 4000, SHOW)
  const cr = db.prepare(`INSERT INTO boost_credits (event_id, role, podcast_guid, item_guid, sats, pct, method)
                         VALUES (?, ?, ?, ?, 50, 50, 'rss')`)
  cr.run(pair, 'track', SHOW, 'song'); cr.run(pair, 'host', SHOW, 'ep')
  ins.run(hex(), PKS[1], 3000, SHOW)
  const first = (await (await fetch(`/api/v1/podcasts/${SHOW}?corpus=1`)).json()).corpus
  assert.equal(first.boosts.at(-1).id, pair, 'the setup puts the pair across the boundary')
  assert.equal(first.boosts.at(-1).credit?.role, 'track')
  const all = await fetchWholeCorpus(`/api/v1/podcasts/${SHOW}?corpus=1`)
  assert.deepEqual(all.boosts.filter((b) => b.id === pair).map((b) => b.credit?.role), ['track', 'host'])
  assert.equal(all.boosts.length, CORPUS_PAGE + 2)
})

await check('a corpus under one page is one request with no cursor, as before', async () => {
  buildCorpus(50)
  requests = 0
  const r = await (await fetch(`/api/v1/podcasts/${SHOW}?corpus=1`)).json()
  assert.equal(r.corpus.next_cursor, null)
  assert.equal(r.corpus.truncated, false)
  await fetchWholeCorpus(`/api/v1/podcasts/${SHOW}?corpus=1`)
  assert.equal(requests, 2)
})

await check('a mangled corpus cursor is a 400 on all three, never a silent first page', async () => {
  buildCorpus(10)
  for (const path of [`/api/v1/podcasts/${SHOW}`, `/api/v1/publishers/${ARTIST}`, `/api/v1/boosters/${PKS[0]}`]) {
    for (const c of ['bm9wZQ%3D%3D', encodeURIComponent(btoa('corpus:12:zz:host')), encodeURIComponent(btoa('corpus:12:' + 'a'.repeat(64) + ':guest'))]) {
      assert.equal((await fetch(`${path}?corpus=1&cursor=${c}`)).status, 400, `${path} ${c}`)
    }
  }
})

console.log(`\n${passed} passed, ${failed} failed`)

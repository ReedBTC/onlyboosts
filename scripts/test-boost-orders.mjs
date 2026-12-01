#!/usr/bin/env node
/**
 * The Boosts feed's three orders, end to end: the SHIPPED readers in
 * `assets/js/ob-live.js`, over the SHIPPED `GET /api/v1/boosts` and
 * `POST /api/v1/boosts/follows`, over a `node:sqlite` build of the real
 * `schema.sql`.
 *
 * Why it exists: until 2026-12-01 "Largest boost" and "Latest episode" on
 * All and 1Y sorted only the rows the browser had loaded, so Global · All ·
 * Largest boost topped out at 90,000 sats against a 2,100,000-sat boost in
 * the index. Those orders are now the server's, each with a keyset cursor,
 * and the one thing that can go wrong with a keyset is a row skipped or
 * repeated at a page boundary, most of all at a tie or a NULL. So the
 * expectations are a brute-force sort, never hand-written, over random corpora
 * built to be full of both: few distinct amounts, few distinct timestamps,
 * NULL amounts, undated episodes and boosts with no episode row at all.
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
import { BOOST_SELECT, BOOST_ORDERS } from '../functions/api/v1/_common.js'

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
  throw new Error(`unexpected fetch ${url}`)
}
const get = (qs) => onRequestGet({ request: new Request(`https://onlyboosts.social/api/v1/boosts?${qs}`), env })
const post = (body) => onRequestPost({ request: new Request('https://onlyboosts.social/api/v1/boosts/follows', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), env })

// ── Random corpora ──────────────────────────────────────────────────────────
let seed = 20261201
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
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
  episode: (a, b) => nullLast(a.pub, b.pub) || desc(a.ts, b.ts) || desc(a.id, b.id),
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
    const order = pick(['recent', 'sats', 'episode'])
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
    for (const sort of ['sats', 'episode']) {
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

await check('a cursor from another order, or a mangled one, is a 400 on the new orders', async () => {
  build(30)
  const d = await (await get('sort=recent&limit=5')).json()
  assert.ok(d.next_cursor)
  assert.equal((await get(`sort=sats&cursor=${encodeURIComponent(d.next_cursor)}`)).status, 400)
  assert.equal((await get('sort=episode&cursor=bm9wZQ%3D%3D')).status, 400)
  const s = await (await get('sort=sats&limit=5')).json()
  assert.equal((await get(`sort=episode&cursor=${encodeURIComponent(s.next_cursor)}`)).status, 400)
  assert.equal((await post({ authors: [PKS[0]], sort: 'sats', cursor: d.next_cursor })).status, 400)
  // The chronological cursor keeps its old leniency: unreadable means page one.
  assert.equal((await get('cursor=bm9wZQ%3D%3D')).status, 200)
})

await check('an unknown sort is the default order, as it always was', async () => {
  const rows = build(20)
  const d = await (await get('sort=bogus&limit=50')).json()
  assert.deepEqual(d.boosts.map((x) => x.id), rows.sort(EXPECT.recent).map((r) => r.id))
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

console.log(`\n${passed} passed, ${failed} failed`)

/**
 * GET /api/v1/demu: OnlyBoosts' copy of Boost Me Bitch's DeMu list
 * (2026-12-21, Reed's stations plan for OnlyBoosts Radio).
 *
 * The shipped handler, with `fetch` and the KV namespace stubbed. What it
 * holds: the copy is Chad's guids lowercased, deduplicated and sorted; a good
 * answer is stored with no expiry; a stale copy answers while one background
 * attempt runs; an attempt is made at most once per lock period; and a
 * failed, unanswered (`answered: false`), empty, non-JSON or oversized answer
 * never replaces the last good copy. 503 only before the first good copy,
 * and with no KV bound, never a fetch.
 *
 * Run: node scripts/test-demu.mjs
 */
import assert from 'node:assert/strict'
import {
  onRequestGet, onRequestHead, feedsOf,
  DEMU_KEY, DEMU_LOCK, DEMU_SOURCE, FRESH_SECS, RETRY_SECS,
} from '../functions/api/v1/demu.js'

let passed = 0, failed = 0
async function check(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) }
  catch (err) { failed++; console.error(`  ✗ ${name}\n      ${err.stack || err.message}`); process.exitCode = 1 }
}

/* A KV stand-in that records every put's options, as the real one takes them. */
function makeKv(seed = {}) {
  const store = new Map(Object.entries(seed).map(([k, v]) => [k, { value: typeof v === 'string' ? v : JSON.stringify(v), opts: {} }]))
  return {
    store,
    async get(key, opts) {
      const e = store.get(key)
      if (!e) return null
      return opts?.type === 'json' ? JSON.parse(e.value) : e.value
    },
    async put(key, value, opts = {}) { store.set(key, { value, opts }) },
  }
}

const GOOD = {
  answered: true,
  fetchedAt: 1797795018003,
  albums: [
    { id: 1, podcastGuid: 'BBBBBBBB-0000-4000-8000-000000000002', title: 'B', medium: 'music' },
    { id: 2, podcastGuid: 'aaaaaaaa-0000-4000-8000-000000000001', title: 'A', medium: 'music' },
    { id: 3, podcastGuid: 'bbbbbbbb-0000-4000-8000-000000000002', title: 'B again', medium: 'music' },
    { id: 4, podcastGuid: 'has space', title: 'bad', medium: 'music' },
    { id: 5, podcastGuid: 42, title: 'not a string', medium: 'music' },
    { id: 6, title: 'no guid', medium: 'music' },
  ],
}
const GOOD_FEEDS = ['aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000002']

let calls = []
function stubFetch(respond) {
  calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return respond(url, init)
  }
}
const jsonResp = (body, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function ctx(kv, { waitUntil = true } = {}) {
  const pending = []
  return {
    request: new Request('https://onlyboosts.social/api/v1/demu'),
    env: kv ? { SIGN_RATELIMIT: kv } : {},
    ...(waitUntil ? { waitUntil: (p) => pending.push(p) } : {}),
    pending,
  }
}
const now = () => Math.floor(Date.now() / 1000)
const stored = (kv) => JSON.parse(kv.store.get(DEMU_KEY).value)

console.log('\nfeedsOf: what counts as his list')
await check('a loaded answer is its guids, lowercased, deduplicated and sorted; bad rows are dropped', () => {
  const r = feedsOf(GOOD)
  assert.deepEqual(r.feeds, GOOD_FEEDS)
  assert.equal(r.source_fetched_at, 1797795018)
})
await check('answered: false is "not loaded yet", never an empty list', () => {
  assert.equal(feedsOf({ ...GOOD, answered: false }), null)
  assert.equal(feedsOf({ albums: GOOD.albums }), null)
})
await check('no usable guid at all is no list', () => {
  assert.equal(feedsOf({ answered: true, albums: [] }), null)
  assert.equal(feedsOf({ answered: true, albums: [{ podcastGuid: '' }, { title: 'x' }] }), null)
  assert.equal(feedsOf({ answered: true }), null)
  assert.equal(feedsOf(null), null)
})

console.log('\nthe first copy')
await check('with no KV bound: 503 and no request to his site', async () => {
  stubFetch(() => jsonResp(GOOD))
  const r = await onRequestGet(ctx(null))
  assert.equal(r.status, 503)
  assert.equal(calls.length, 0)
})
await check('cold: one fetch of his list, answered and stored with no expiry; the lock holds RETRY_SECS', async () => {
  const kv = makeKv()
  stubFetch(() => jsonResp(GOOD))
  const r = await onRequestGet(ctx(kv))
  assert.equal(r.status, 200)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, DEMU_SOURCE)
  const body = await r.json()
  assert.deepEqual(body.feeds, GOOD_FEEDS)
  assert.equal(body.count, 2)
  assert.equal(body.source, DEMU_SOURCE)
  assert.ok(Math.abs(body.fetched_at - now()) <= 2)
  assert.match(r.headers.get('Cache-Control'), /max-age=600/)
  const put = kv.store.get(DEMU_KEY)
  assert.equal(put.opts.expirationTtl, undefined, 'the copy must never expire')
  assert.deepEqual(stored(kv).feeds, GOOD_FEEDS)
  assert.equal(kv.store.get(DEMU_LOCK).opts.expirationTtl, RETRY_SECS)
})
await check('cold and his site fails: 503, never cached, and nothing stored', async () => {
  const kv = makeKv()
  stubFetch(() => jsonResp({ error: 'x' }, 502))
  const r = await onRequestGet(ctx(kv))
  assert.equal(r.status, 503)
  assert.match(r.headers.get('Cache-Control'), /max-age=0/)
  assert.equal(kv.store.has(DEMU_KEY), false)
})
await check('cold, failed, then asked again inside the lock: 503 with no second request', async () => {
  const kv = makeKv()
  stubFetch(() => jsonResp({ ...GOOD, answered: false }))
  assert.equal((await onRequestGet(ctx(kv))).status, 503)
  assert.equal((await onRequestGet(ctx(kv))).status, 503)
  assert.equal(calls.length, 1)
})

console.log('\na copy already held')
const OLD = { fetched_at: now() - FRESH_SECS - 60, feeds: ['cccccccc-0000-4000-8000-000000000003'], source_fetched_at: 1 }
await check('a fresh copy answers with no request to his site', async () => {
  const kv = makeKv({ [DEMU_KEY]: { ...OLD, fetched_at: now() - 60 } })
  stubFetch(() => jsonResp(GOOD))
  const c = ctx(kv)
  const r = await onRequestGet(c)
  assert.equal(r.status, 200)
  assert.equal(calls.length, 0)
  assert.equal(c.pending.length, 0)
  assert.deepEqual((await r.json()).feeds, OLD.feeds)
})
await check('a stale copy answers at once, and one background refresh replaces it', async () => {
  const kv = makeKv({ [DEMU_KEY]: OLD })
  stubFetch(() => jsonResp(GOOD))
  const c = ctx(kv)
  const r = await onRequestGet(c)
  assert.deepEqual((await r.json()).feeds, OLD.feeds, 'the reader is never made to wait')
  assert.equal(c.pending.length, 1)
  await Promise.all(c.pending)
  assert.equal(calls.length, 1)
  assert.deepEqual(stored(kv).feeds, GOOD_FEEDS)
  assert.ok(stored(kv).fetched_at > OLD.fetched_at)
})
await check('with no waitUntil, the refresh is awaited instead of dropped', async () => {
  const kv = makeKv({ [DEMU_KEY]: OLD })
  stubFetch(() => jsonResp(GOOD))
  await onRequestGet(ctx(kv, { waitUntil: false }))
  assert.deepEqual(stored(kv).feeds, GOOD_FEEDS)
})
for (const [name, respond] of [
  ['answered: false', () => jsonResp({ ...GOOD, answered: false })],
  ['an empty album list', () => jsonResp({ answered: true, albums: [] })],
  ['an HTTP 500', () => jsonResp({ error: 'boom' }, 500)],
  ['a non-2xx status carrying a list-shaped body', () => jsonResp({ ...GOOD, albums: [{ podcastGuid: 'dddddddd-0000-4000-8000-000000000004' }] }, 503)],
  ['a body that is not JSON', () => new Response('<html>busy</html>', { status: 200 })],
  ['a body over the byte cap', () => new Response(new ReadableStream({
    start(ctrl) { const chunk = new Uint8Array(1024 * 1024).fill(32); for (let i = 0; i < 5; i++) ctrl.enqueue(chunk); ctrl.close() },
  }), { status: 200 })],
  ['a network failure', () => { throw new TypeError('fetch failed') }],
]) {
  await check(`${name} keeps the last good copy, untouched`, async () => {
    const kv = makeKv({ [DEMU_KEY]: OLD })
    const before = kv.store.get(DEMU_KEY).value
    stubFetch(respond)
    const c = ctx(kv)
    const r = await onRequestGet(c)
    await Promise.all(c.pending)
    assert.equal(r.status, 200)
    assert.deepEqual((await r.json()).feeds, OLD.feeds)
    assert.equal(kv.store.get(DEMU_KEY).value, before)
    assert.equal(calls.length, 1)
  })
}
await check('a stale copy under the lock asks his site nothing', async () => {
  const kv = makeKv({ [DEMU_KEY]: OLD, [DEMU_LOCK]: '1' })
  stubFetch(() => jsonResp(GOOD))
  const c = ctx(kv)
  await onRequestGet(c)
  await Promise.all(c.pending)
  assert.equal(calls.length, 0)
  assert.deepEqual(stored(kv).feeds, OLD.feeds)
})
await check('a burst of readers on a stale copy makes one request', async () => {
  const kv = makeKv({ [DEMU_KEY]: OLD })
  stubFetch(() => jsonResp({ ...GOOD, answered: false }))
  for (let i = 0; i < 5; i++) { const c = ctx(kv); await onRequestGet(c); await Promise.all(c.pending) }
  assert.equal(calls.length, 1)
})

console.log('\nHEAD')
await check('HEAD answers the GET\'s status with no body', async () => {
  const kv = makeKv({ [DEMU_KEY]: { ...OLD, fetched_at: now() } })
  stubFetch(() => jsonResp(GOOD))
  const r = await onRequestHead(ctx(kv))
  assert.equal(r.status, 200)
  assert.equal(await r.text(), '')
})

console.log(`\n${passed} passed, ${failed} failed`)

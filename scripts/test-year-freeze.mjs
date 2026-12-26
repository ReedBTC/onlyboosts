#!/usr/bin/env node
/**
 * The 2026 Charts freeze (Reed, 2026-12-26): `yearBoardsAt` in
 * functions/_shared/year-charts.js, with the boards' computation and KV
 * stubbed. Live until FREEZE_GRACE_SECS after the close; after it, the first
 * complete answer over the closed year is written once and every later render
 * reads it; an incomplete answer is never frozen; no KV is the live page.
 *
 * Run: node scripts/test-year-freeze.mjs
 */
import assert from 'node:assert/strict'
import { yearBoardsAt, YEARS, FREEZE_GRACE_SECS, frozenKey } from '../functions/_shared/year-charts.js'

let passed = 0, failed = 0
async function check(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) }
  catch (err) { failed++; console.error(`  ✗ ${name}\n      ${err.message}`); process.exitCode = 1 }
}

const Y = YEARS[2026]
const PROD = { CF_PAGES_BRANCH: 'main' }
function fakeKv() {
  const m = new Map(); const puts = []
  return { m, puts, get: async (k, t) => (m.has(k) ? (t === 'json' ? JSON.parse(m.get(k)) : m.get(k)) : null), put: async (k, v) => { puts.push(k); m.set(k, v) } }
}
// The computation: what it was asked for, and an answer that says so.
function fakeCompute({ stats = true } = {}) {
  const calls = []
  const fn = async (env, year, at) => { calls.push(at); return { year: Number(year), through: Math.min(Y.end, at), open: at < Y.end, songs: [{ t: at }], stats: stats ? { n: 1 } : null } }
  return { fn, calls }
}

console.log('\nthe 2026 Charts freeze')

await check('the 2026 year closes at Monday 2026-12-28 00:00 Pacific, and the freeze waits fifteen minutes', async () => {
  assert.equal(new Date(Y.end * 1000).toISOString(), '2026-12-28T08:00:00.000Z')
  assert.equal(FREEZE_GRACE_SECS, 900)
})

await check('before the freeze the page is live: computed at now, nothing written', async () => {
  const kv = fakeKv(), c = fakeCompute()
  for (const now of [Y.end - 3600, Y.end, Y.end + FREEZE_GRACE_SECS - 1]) {
    const d = await yearBoardsAt(PROD, '2026', now, { kv, compute: c.fn })
    assert.ok(!d.frozen)
  }
  assert.deepEqual(c.calls, [Y.end - 3600, Y.end, Y.end + FREEZE_GRACE_SECS - 1])
  assert.equal(kv.puts.length, 0)
})

await check('⚠️ at the freeze: computed ONCE over the closed year, written, and every later render reads the record', async () => {
  const kv = fakeKv(), c = fakeCompute()
  const t0 = Y.end + FREEZE_GRACE_SECS
  const first = await yearBoardsAt(PROD, '2026', t0, { kv, compute: c.fn })
  assert.equal(first.frozen, true); assert.equal(first.open, false); assert.equal(first.through, Y.end)
  assert.deepEqual(c.calls, [Y.end], 'the boards are computed over the closed year, not up to now')
  assert.deepEqual(kv.puts, [frozenKey(2026)])
  for (const later of [t0 + 60, t0 + 86400, t0 + 86400 * 400]) {
    const d = await yearBoardsAt(PROD, '2026', later, { kv, compute: c.fn })
    assert.equal(d.frozen, true); assert.deepEqual(d.songs, first.songs)
  }
  assert.equal(c.calls.length, 1, 'a frozen list is never recomputed')
  assert.equal(kv.puts.length, 1, 'and never rewritten')
})

await check('an answer without its stats is not frozen: the page renders it, the next request tries again', async () => {
  const kv = fakeKv()
  const bad = fakeCompute({ stats: false })
  const d = await yearBoardsAt(PROD, '2026', Y.end + FREEZE_GRACE_SECS + 5, { kv, compute: bad.fn })
  assert.ok(!d.frozen); assert.equal(kv.puts.length, 0)
  const good = fakeCompute()
  const d2 = await yearBoardsAt(PROD, '2026', Y.end + FREEZE_GRACE_SECS + 10, { kv, compute: good.fn })
  assert.equal(d2.frozen, true); assert.equal(kv.puts.length, 1)
})

await check('a failed KV read or write still renders the closed year, unfrozen', async () => {
  const c = fakeCompute()
  const broken = { get: async () => { throw new Error('kv down') }, put: async () => { throw new Error('kv down') } }
  const d = await yearBoardsAt(PROD, '2026', Y.end + 86400, { kv: broken, compute: c.fn })
  assert.equal(d.through, Y.end)
})

await check('⚠️ a failed READ after the freeze never overwrites the frozen record (the Coordinator\'s trace)', async () => {
  const kv = fakeKv(), c = fakeCompute()
  const t0 = Y.end + FREEZE_GRACE_SECS
  const first = await yearBoardsAt(PROD, '2026', t0, { kv, compute: c.fn })
  const realGet = kv.get
  kv.get = async () => { throw new Error('one bad read') }
  const tue = await yearBoardsAt(PROD, '2026', t0 + 86400, { kv, compute: c.fn })
  assert.ok(!tue.frozen); assert.equal(tue.through, Y.end)
  assert.equal(kv.puts.length, 1, 'the frozen record was rewritten after a failed read')
  kv.get = realGet
  const wed = await yearBoardsAt(PROD, '2026', t0 + 2 * 86400, { kv, compute: c.fn })
  assert.equal(wed.frozenAt, first.frozenAt)
})

await check('a record for another year is not served and not overwritten', async () => {
  const kv = fakeKv(); kv.m.set(frozenKey(2026), JSON.stringify({ year: 2025, songs: [] }))
  const d = await yearBoardsAt(PROD, '2026', Y.end + 86400, { kv, compute: fakeCompute().fn })
  assert.equal(d.year, 2026); assert.equal(kv.puts.length, 0)
})

await check('only production writes: a preview render after the freeze reads a record but never makes one', async () => {
  const kv = fakeKv()
  const prev = await yearBoardsAt({ CF_PAGES_BRANCH: 'preview' }, '2026', Y.end + 86400, { kv, compute: fakeCompute().fn })
  assert.ok(!prev.frozen); assert.equal(kv.puts.length, 0)
  await yearBoardsAt(PROD, '2026', Y.end + 86400, { kv, compute: fakeCompute().fn })
  const again = await yearBoardsAt({ CF_PAGES_BRANCH: 'preview' }, '2026', Y.end + 90000, { kv, compute: fakeCompute().fn })
  assert.equal(again.frozen, true)
})

await check('no KV bound: the closed year, computed per render', async () => {
  const c = fakeCompute()
  const d = await yearBoardsAt(PROD, '2026', Y.end + 86400, { compute: c.fn })
  assert.ok(!d.frozen); assert.equal(d.through, Y.end)
})

await check('a year with no page is null, and a record for another year is not served', async () => {
  assert.equal(await yearBoardsAt({}, '1999', Y.end + 86400, {}), null)
  const kv = fakeKv(); kv.m.set(frozenKey(2026), JSON.stringify({ year: 2025, songs: [] }))
  const c = fakeCompute()
  const d = await yearBoardsAt(PROD, '2026', Y.end + 86400, { kv, compute: c.fn })
  assert.equal(d.year, 2026); assert.equal(c.calls.length, 1)
})

await check('the page reads the boards through the freeze, never yearBoards directly', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../functions/_shared/year-page.js', import.meta.url), 'utf8')
  assert.ok(/yearBoardsAt\(env, year, Math\.floor\(Date\.now\(\) \/ 1000\), \{ kv, waitUntil \}\)/.test(src))
  assert.ok(!/\byearBoards\(/.test(src))
})

console.log(`\n${failed ? `${failed} FAILED, ` : ''}${passed} passed`)

#!/usr/bin/env node
/**
 * The OnlyBoosts Charts — `sort=chart` on all four ranked endpoints, plus the
 * chart position in feedRanks and the Charts line in renderStatTiles.
 *
 * ⚠️ IT EXERCISES THE SHIPPED HANDLERS, NOT A COPY OF THEIR SQL — the
 * test-members-search.mjs arrangement: handlers imported, `env.DB` shimmed
 * over node:sqlite, fixture built from the same schema.sql applied to the
 * live D1.
 *
 * ⚠️ EXPECTATIONS ARE BRUTE-FORCED, NOT HAND-WRITTEN. `chartOrder` below is an
 * independent JS implementation of the published rule — rank in sats + rank in
 * boosts + rank in the breadth key (boosters for content, shows boosted for a
 * member), summed, lowest total first; ties broken breadth → sats → boosts;
 * remaining ties shared (T#) — and every ordering assertion compares an
 * endpoint against it over the whole fixture, one source of truth (the boost
 * list) feeding both sides. The fixture is engineered so the interesting cases
 * exist, and the sanity checks near the end FAIL if a fixture edit ever loses
 * one: a chart order that differs from every single-axis order, a score tie
 * broken by the breadth key (s3/s4), and a full tie that shares a rank and
 * skips the next (s5/s6).
 *
 * Run: node scripts/test-charts.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { prepW } from './fill-windows.mjs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { onRequestGet as podcastsGet, onRequestPost as podcastsPost } from '../functions/api/v1/podcasts.js'
import { onRequestGet as episodesGet, onRequestPost as episodesPost } from '../functions/api/v1/episodes.js'
import { onRequestGet as publishersGet, onRequestPost as publishersPost } from '../functions/api/v1/publishers.js'
import { onRequestGet as membersGet } from '../functions/api/v1/members.js'
import { PUBLISHERS } from '../functions/api/v1/_common.js'
import { chartRanks } from '../assets/js/rank.js'
import { feedRanks, renderStatTiles, chartCacheOf } from '../functions/_shared/feed-rank.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

let passed = 0, failed = 0
function check(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`) }
  catch (err) { failed++; console.error(`  ✗ ${name}\n      ${err.message}`); process.exitCode = 1 }
}

// ── The fixture ─────────────────────────────────────────────────────────────
const db = new DatabaseSync(':memory:')
db.exec(readFileSync(join(ROOT, 'bots/global-boost-scan/d1/schema.sql'), 'utf8'))

const NOW = Math.floor(Date.now() / 1000)
const RECENT = NOW - 3600            // inside every window
const OLD = NOW - 30 * 86400         // outside 1w, inside 1y
const PUB_RECENT = NOW - 2 * 86400   // episode air dates: inside 1m
const PUB_OLD = NOW - 400 * 86400    // outside even 1y

const pkHex = (n) => n.toString(16).padStart(64, '0')
// A pool of distinct boosters for the show corpus. POOL[0] soaks up every
// boost past a show's distinct-booster quota, so `boosters` is exact.
const POOL = Array.from({ length: 24 }, (_, i) => pkHex(0x200 + i))
const M = [1, 2, 3, 4, 5].map((i) => pkHex(0x100 + i))
// BMB's site key — really in PUBLISHERS, so the members listing must drop it.
const PB = '3820f4ff8587747530c7feafe47c1e592e3ce0fd2929b4f907e40714bd26f408'

/* The show corpus, engineered (hand math in the design notes; every assertion
 * is brute-forced): chart order s2, s7, s3, s4, s8, s1, then s5/s6 tied —
 * differing from the sats order (s1 first), the boosts order (s2 then s7/s8
 * tied) and the boosters order (s7 first). s3/s4 tie on score and split on
 * boosters; s5/s6 tie on everything and share a T rank. s7's BOOSTS are old
 * (out of 1w) and its EPISODE aired long ago (out of every window). */
const SHOWS = [
  { guid: 's1', title: 'Alpha Show',   medium: 'podcast', sats: 1000, n: 10, k: 2 },
  { guid: 's2', title: 'Bravo Show',   medium: 'podcast', sats: 500,  n: 30, k: 8 },
  { guid: 's3', title: 'Charlie Show', medium: 'podcast', sats: 400,  n: 12, k: 12 },
  // Medium NULL: the partition files an unidentified show under Shows.
  { guid: 's4', title: 'Delta Show',   medium: null,      sats: 450,  n: 12, k: 9 },
  { guid: 's5', title: 'TieOne Show',  medium: 'podcast', sats: 100,  n: 5,  k: 5 },
  { guid: 's6', title: 'TieTwo Show',  medium: 'podcast', sats: 100,  n: 5,  k: 5 },
  { guid: 's7', title: 'Echo Show',    medium: 'podcast', sats: 300,  n: 20, k: 20, ts: OLD, pub: PUB_OLD },
  { guid: 's8', title: 'Foxtrot Show', medium: 'podcast', sats: 600,  n: 20, k: 1 },
  // The music side: three albums under two publishers (pu3 is the title-less
  // row the listing must drop). The engineered members below also boost a1/a2.
  { guid: 'a1', title: 'Xray Album',   medium: 'music', publisher: 'pu2', sats: 800, n: 6,  k: 3 },
  { guid: 'a2', title: 'Yankee Album', medium: 'music', publisher: 'pu1', sats: 300, n: 10, k: 2 },
  { guid: 'a3', title: 'Zulu Album',   medium: 'music', publisher: 'pu1', sats: 250, n: 6,  k: 6 },
]

/* The engineered members: m2/m3 tie in full (shared rank), and m1/m4/m5 are
 * designed toward a score tie resolved below the breadth level. All five
 * boost a1 and a2 alternately (shows = 2); m5's boosts are OLD. */
const MEMBERS = [
  { pk: M[0], sats: 100, n: 4 },
  { pk: M[1], sats: 90,  n: 5 },
  { pk: M[2], sats: 90,  n: 5 },
  { pk: M[3], sats: 80,  n: 6 },
  { pk: M[4], sats: 85,  n: 5, ts: OLD },
]

function spread(total, n) {
  const base = Math.floor(total / n)
  const out = Array(n).fill(base)
  out[0] += total - base * n
  return out
}

// One boost list is the single source of truth for both sides of every check.
const BOOSTS = []
for (const s of SHOWS) {
  const sats = spread(s.sats, s.n)
  for (let i = 0; i < s.n; i++) {
    BOOSTS.push({ pk: POOL[i < s.k ? i : 0], sats: sats[i], show: s.guid, ep: 'ep-' + s.guid, ts: s.ts || RECENT })
  }
}
for (const m of MEMBERS) {
  const sats = spread(m.sats, m.n)
  for (let i = 0; i < m.n; i++) {
    const show = i % 2 === 0 ? 'a1' : 'a2'
    BOOSTS.push({ pk: m.pk, sats: sats[i], show, ep: 'ep-' + show, ts: m.ts || RECENT })
  }
}
// The publisher key: big sats, must never reach the members listing.
BOOSTS.push({ pk: PB, sats: 2500, show: 'a1', ep: 'ep-a1', ts: RECENT })
BOOSTS.push({ pk: PB, sats: 2500, show: 'a1', ep: 'ep-a1', ts: RECENT })

let ev = 0
const insBoost = db.prepare('INSERT INTO boosts(event_id,booster_pubkey,booster_npub,created_at,sats,podcast_guid,item_guid) VALUES(?,?,?,?,?,?,?)')
for (const b of BOOSTS) insBoost.run('e' + String(ev++).padStart(63, '0'), b.pk, null, b.ts, b.sats, b.show, b.ep)

/* The podcasts/episodes aggregate columns are DERIVED from the boost list, the
 * way d1_sync keeps them true on the live D1 — so the precomputed all-time
 * path and the windowed GROUP BY describe one world by construction. */
function rollup(boosts, keyFn, breadthFn) {
  const m = new Map()
  for (const b of boosts) {
    const k = keyFn(b)
    if (!k) continue
    let e = m.get(k)
    if (!e) m.set(k, e = { id: k, sats: 0, boosts: 0, _b: new Set(), latest: 0 })
    e.sats += b.sats; e.boosts += 1; e._b.add(breadthFn(b))
    if (b.ts > e.latest) e.latest = b.ts
  }
  for (const e of m.values()) { e.breadth = e._b.size; delete e._b }
  return [...m.values()]
}

const SHOW_OF = new Map(SHOWS.map((s) => [s.guid, s]))
const showAgg = new Map(rollup(BOOSTS, (b) => b.show, (b) => b.pk).map((r) => [r.id, r]))
const insShow = db.prepare(`INSERT INTO podcasts(podcast_guid,title,image,artwork,feed_url,medium,author,language,publisher_guid,boost_count,total_sats,booster_count,episode_count,latest_ts)
                            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,1,?)`)
const insShowFts = db.prepare('INSERT INTO podcasts_fts(podcast_guid,title,author) VALUES(?,?,?)')
for (const s of SHOWS) {
  const a = showAgg.get(s.guid)
  insShow.run(s.guid, s.title, `https://example.com/${s.guid}.png`, null, `https://example.com/${s.guid}.xml`,
    s.medium, null, null, s.publisher || null, a.boosts, a.sats, a.breadth, a.latest)
  insShowFts.run(s.guid, s.title, null)
}
const epAgg = new Map(rollup(BOOSTS, (b) => b.ep, (b) => b.pk).map((r) => [r.id, r]))
const insEp = db.prepare(`INSERT INTO episodes(item_guid,podcast_guid,title,image,published,boost_count,total_sats,booster_count,latest_ts)
                          VALUES(?,?,?,?,?,?,?,?,?)`)
const insEpFts = db.prepare('INSERT INTO episodes_fts(item_guid,title,show) VALUES(?,?,?)')
for (const s of SHOWS) {
  const a = epAgg.get('ep-' + s.guid)
  const title = s.title.replace(/ (Show|Album)$/, ' Episode')
  insEp.run('ep-' + s.guid, s.guid, title, null, s.pub || PUB_RECENT, a.boosts, a.sats, a.breadth, a.latest)
  insEpFts.run('ep-' + s.guid, title, s.title)
}
const insPub = db.prepare(`INSERT INTO publishers(publisher_guid,feed_url,title,image,artwork,description,show_count)
                           VALUES(?,?,?,?,?,?,?)`)
insPub.run('pu1', 'https://example.com/pu1', 'PubOne', null, null, null, 2)
insPub.run('pu2', 'https://example.com/pu2', 'PubTwo', null, null, null, 1)
insPub.run('pu3', 'https://example.com/pu3', null, null, null, null, 1)   // bare: never listed

// ── The independent implementation of the rule ──────────────────────────────
function competition(rows, val) {
  const ranks = new Map()
  for (const r of rows) ranks.set(r.id, rows.filter((x) => val(x) > val(r)).length + 1)
  return ranks
}
/** rows: [{id, sats, boosts, breadth}] → sorted with .score/.rank/.tied. */
function chartOrder(rows) {
  const rs = competition(rows, (r) => r.sats)
  const rb = competition(rows, (r) => r.boosts)
  const rk = competition(rows, (r) => r.breadth)
  const scored = rows.map((r) => ({ ...r, score: rs.get(r.id) + rb.get(r.id) + rk.get(r.id) }))
  const cmp = (a, b) => a.score - b.score || b.breadth - a.breadth || b.sats - a.sats || b.boosts - a.boosts
  scored.sort((a, b) => cmp(a, b) || (a.id < b.id ? -1 : 1))
  for (const r of scored) {
    r.rank = scored.filter((x) => cmp(x, r) < 0).length + 1
    r.tied = scored.filter((x) => cmp(x, r) === 0).length > 1
  }
  return scored
}
const notMusic = (b) => (SHOW_OF.get(b.show)?.medium ?? 'podcast') !== 'music'
const isMusic = (b) => SHOW_OF.get(b.show)?.medium === 'music'

// ── The handler shim ────────────────────────────────────────────────────────
const env = {
  DB: {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            all: async () => ({ results: prepW(db, sql).all(...args) }),
            first: async () => prepW(db, sql).get(...args) ?? null,
          }
        },
      }
    },
  },
}
async function call(handler, url, init) {
  const res = await handler({ request: new Request('https://ob.invalid' + url, init), env })
  return { status: res.status, body: await res.json() }
}

// ── /api/v1/podcasts — the Shows and Albums charts ─────────────────────────
{
  const expected = chartOrder(rollup(BOOSTS.filter(notMusic), (b) => b.show, (b) => b.pk))
  const { status, body } = await call(podcastsGet, '/api/v1/podcasts?not_medium=music&sort=chart&limit=200')
  console.log('\npodcasts — sort=chart (Shows)')
  check('answers 200 with sort echoed', () => { assert.equal(status, 200); assert.equal(body.sort, 'chart') })
  check('⚠️ the order matches the independent implementation of the rule', () => {
    assert.deepEqual(body.podcasts.map((p) => p.guid), expected.map((e) => e.id))
  })
  check('⚠️ every row carries the rank and tie flag the rule assigns', () => {
    for (let i = 0; i < expected.length; i++) {
      assert.equal(body.podcasts[i].rank, expected[i].rank, `${expected[i].id} rank`)
      assert.equal(body.podcasts[i].tied, expected[i].tied, `${expected[i].id} tied`)
    }
  })
  check('⚠️ the score and its three components are in the open on every row', () => {
    for (let i = 0; i < expected.length; i++) {
      const c = body.podcasts[i].chart
      assert.equal(c.score, expected[i].score, `${expected[i].id} score`)
      assert.equal(c.sats + c.boosts + c.boosters, c.score, `${expected[i].id} components sum`)
    }
  })
  const bySort = (key) => [...expected].sort((a, b) => b[key] - a[key] || b.sats - a.sats || (a.id < b.id ? -1 : 1)).map((e) => e.id)
  check('fixture sanity: the chart order differs from every single-axis order', () => {
    const chart = expected.map((e) => e.id).join(',')
    assert.notEqual(chart, bySort('sats').join(','), 'vs sats')
    assert.notEqual(chart, bySort('boosts').join(','), 'vs boosts')
    assert.notEqual(chart, bySort('breadth').join(','), 'vs boosters')
  })
  check('fixture sanity: a score tie is resolved by the breadth key (s3/s4)', () => {
    const s3 = expected.find((e) => e.id === 's3'), s4 = expected.find((e) => e.id === 's4')
    assert.equal(s3.score, s4.score, 'engineered score tie lost — re-derive the fixture')
    assert.notEqual(s3.rank, s4.rank)
    assert.ok(s3.rank < s4.rank, 'more boosters wins the tie')
    assert.equal(s3.tied, false); assert.equal(s4.tied, false)
  })
  check('⚠️ a full tie shares its rank, wears the flag, and the next rank skips', () => {
    const r5 = body.podcasts.find((p) => p.guid === 's5'), r6 = body.podcasts.find((p) => p.guid === 's6')
    assert.equal(r5.rank, r6.rank)
    assert.equal(r5.tied, true); assert.equal(r6.tied, true)
    const after = body.podcasts.filter((p) => p.rank > r5.rank)
    for (const p of after) assert.ok(p.rank >= r5.rank + 2, 'competition ranking must skip past the tie group')
  })

  // The windowed path: s7's boosts are old, so the 1w chart re-ranks without it.
  const cutoff = NOW - 7 * 86400
  const expected1w = chartOrder(rollup(BOOSTS.filter((b) => notMusic(b) && b.ts >= cutoff), (b) => b.show, (b) => b.pk))
  const w = await call(podcastsGet, '/api/v1/podcasts?not_medium=music&sort=chart&range=1w&limit=200')
  check('⚠️ range=1w recomputes the chart over the window (s7 drops out)', () => {
    assert.ok(!w.body.podcasts.some((p) => p.guid === 's7'))
    assert.deepEqual(w.body.podcasts.map((p) => p.guid), expected1w.map((e) => e.id))
    for (let i = 0; i < expected1w.length; i++) assert.equal(w.body.podcasts[i].rank, expected1w[i].rank)
  })

  // Albums: the music half of the partition, members' boosts included.
  const expectedAlbums = chartOrder(rollup(BOOSTS.filter(isMusic), (b) => b.show, (b) => b.pk))
  const alb = await call(podcastsGet, '/api/v1/podcasts?medium=music&sort=chart&limit=200')
  check('the Albums chart ranks the music partition by the same rule', () => {
    assert.deepEqual(alb.body.podcasts.map((p) => p.guid), expectedAlbums.map((e) => e.id))
  })

  // Rank retention under q=: s5's tie partner is filtered out, the flag survives.
  const q = await call(podcastsGet, '/api/v1/podcasts?not_medium=music&sort=chart&q=TieOne&limit=200')
  check('⚠️ q= keeps the unfiltered rank AND the tie flag (peers counted pre-filter)', () => {
    assert.equal(q.body.podcasts.length, 1)
    const hit = q.body.podcasts[0]
    const exp = expected.find((e) => e.id === 's5')
    assert.equal(hit.guid, 's5')
    assert.equal(hit.rank, exp.rank)
    assert.equal(hit.tied, true, 'the tie flag must survive its partner being filtered out')
  })
}

// ── /api/v1/episodes — the Episodes and Songs charts ───────────────────────
{
  const epNotMusic = (b) => notMusic(b)
  const expected = chartOrder(rollup(BOOSTS.filter(epNotMusic), (b) => b.ep, (b) => b.pk))
  const { body } = await call(episodesGet, '/api/v1/episodes?not_medium=music&sort=chart&limit=200')
  console.log('\nepisodes — sort=chart (GET)')
  check('⚠️ the order, ranks and tie flags match the rule', () => {
    assert.deepEqual(body.episodes.map((e) => e.guid), expected.map((e) => e.id))
    for (let i = 0; i < expected.length; i++) {
      assert.equal(body.episodes[i].rank, expected[i].rank, `${expected[i].id} rank`)
      assert.equal(body.episodes[i].tied, expected[i].tied, `${expected[i].id} tied`)
      assert.equal(body.episodes[i].chart.score, expected[i].score, `${expected[i].id} score`)
    }
  })
  // ⚠️ range means BOOST TIME since 2026-08-31 — the one reading everywhere.
  // s7's boosts are OLD, so ep-s7 drops out of 1w however recently it aired,
  // and every surviving row's FIGURES are the window's own recomputed
  // aggregates, not the precomputed all-time columns.
  const cutoff1w = NOW - 7 * 86400
  const expected1w = chartOrder(rollup(
    BOOSTS.filter((b) => epNotMusic(b) && b.ts >= cutoff1w), (b) => b.ep, (b) => b.pk))
  const w = await call(episodesGet, '/api/v1/episodes?not_medium=music&sort=chart&range=1w&limit=200')
  check('⚠️ range=1w windows on boost time and re-ranks (ep-s7 drops out)', () => {
    assert.ok(!w.body.episodes.some((e) => e.guid === 'ep-s7'))
    assert.deepEqual(w.body.episodes.map((e) => e.guid), expected1w.map((e) => e.id))
    for (let i = 0; i < expected1w.length; i++) {
      assert.equal(w.body.episodes[i].rank, expected1w[i].rank, `${expected1w[i].id} rank`)
      assert.equal(w.body.episodes[i].sats, expected1w[i].sats, `${expected1w[i].id}: figures must be the window’s own`)
      assert.equal(w.body.episodes[i].boosters, expected1w[i].breadth, `${expected1w[i].id} boosters`)
    }
  })
  const wSats = await call(episodesGet, '/api/v1/episodes?not_medium=music&sort=sats&range=1w&limit=200')
  check('the single-column sorts ride the same windowed aggregate', () => {
    const exp = rollup(BOOSTS.filter((b) => epNotMusic(b) && b.ts >= cutoff1w), (b) => b.ep, (b) => b.pk)
      .sort((a, b) => b.sats - a.sats || (a.id < b.id ? -1 : 1))
    assert.deepEqual(wSats.body.episodes.map((e) => e.guid), exp.map((e) => e.id))
    assert.equal(wSats.body.episodes[0].sats, exp[0].sats)
  })
  const q = await call(episodesGet, '/api/v1/episodes?not_medium=music&sort=chart&q=TieOne&limit=200')
  check('q= keeps the unfiltered rank and tie flag', () => {
    const exp = expected.find((e) => e.id === 'ep-s5')
    assert.equal(q.body.episodes.length, 1)
    assert.equal(q.body.episodes[0].guid, 'ep-s5')
    assert.equal(q.body.episodes[0].rank, exp.rank)
    assert.equal(q.body.episodes[0].tied, true)
  })
}

// ── POST /api/v1/episodes — the follows-scoped chart ───────────────────────
{
  const follows = [M[0], M[1]]
  const mine = BOOSTS.filter((b) => follows.includes(b.pk))
  const expected = chartOrder(rollup(mine, (b) => b.ep, (b) => b.pk))
  const { body } = await call(episodesPost, '/api/v1/episodes?medium=music&sort=chart&limit=200', {
    method: 'POST', body: JSON.stringify({ follows }), headers: { 'content-type': 'application/json' },
  })
  console.log('\nepisodes — sort=chart (POST follows)')
  check('⚠️ the chart is computed over the follow corpus alone', () => {
    assert.equal(body.scope, 'follows')
    assert.deepEqual(body.episodes.map((e) => e.guid), expected.map((e) => e.id))
    for (let i = 0; i < expected.length; i++) assert.equal(body.episodes[i].rank, expected[i].rank)
  })
}

// ── /api/v1/publishers — the Artists chart ─────────────────────────────────
{
  const pubOf = (b) => { const s = SHOW_OF.get(b.show); return s?.publisher || null }
  const expected = chartOrder(rollup(BOOSTS.filter((b) => pubOf(b)), pubOf, (b) => b.pk))
  const { body } = await call(publishersGet, '/api/v1/publishers?sort=chart&limit=200')
  console.log('\npublishers — sort=chart')
  check('⚠️ the order, ranks and tie flags match the rule (bare row dropped)', () => {
    assert.deepEqual(body.publishers.map((p) => p.guid), expected.map((e) => e.id))
    for (let i = 0; i < expected.length; i++) {
      assert.equal(body.publishers[i].rank, expected[i].rank)
      assert.equal(body.publishers[i].tied, expected[i].tied)
    }
  })
  const q = await call(publishersGet, '/api/v1/publishers?sort=chart&q=PubOne&limit=200')
  check('q= keeps the unfiltered rank', () => {
    const exp = expected.find((e) => e.id === 'pu1')
    assert.equal(q.body.publishers.length, 1)
    assert.equal(q.body.publishers[0].guid, 'pu1')
    assert.equal(q.body.publishers[0].rank, exp.rank)
  })
}

// ── /api/v1/members — the members chart (breadth = shows boosted) ──────────
{
  const isMember = (b) => !PUBLISHERS.includes(b.pk)
  const expected = chartOrder(rollup(BOOSTS.filter(isMember), (b) => b.pk, (b) => b.show))
  const { body } = await call(membersGet, '/api/v1/members?sort=chart&limit=200')
  console.log('\nmembers — sort=chart')
  check('⚠️ the order matches the rule with breadth = SHOWS BOOSTED', () => {
    assert.deepEqual(body.members.map((m) => m.pk), expected.map((e) => e.id))
  })
  check('⚠️ every listing row carries rank, tie flag and the open formula', () => {
    for (let i = 0; i < expected.length; i++) {
      assert.equal(body.members[i].rank, expected[i].rank, `${expected[i].id.slice(0, 8)} rank`)
      assert.equal(body.members[i].tied, expected[i].tied, `${expected[i].id.slice(0, 8)} tied`)
      assert.equal(body.members[i].chart.score, expected[i].score, `${expected[i].id.slice(0, 8)} score`)
    }
  })
  check('⚠️ the publisher key never reaches the chart', () => {
    assert.ok(!body.members.some((m) => m.pk === PB))
  })
  check('fixture sanity: m2/m3 tie in full and share a T rank', () => {
    const a = body.members.find((m) => m.pk === M[1]), b = body.members.find((m) => m.pk === M[2])
    assert.equal(a.rank, b.rank)
    assert.equal(a.tied, true); assert.equal(b.tied, true)
  })
  check('fixture sanity: somewhere a score tie is resolved below the breadth level', () => {
    const hit = expected.some((e, i) => i > 0 && expected[i - 1].score === e.score
      && expected[i - 1].breadth === e.breadth && !e.tied && !expected[i - 1].tied)
    assert.ok(hit, 'engineered sats-tiebreak case lost — re-derive the fixture')
  })
  // The window drops m5 (old boosts) and recomputes everyone else.
  const cutoff = NOW - 7 * 86400
  const expected1w = chartOrder(rollup(BOOSTS.filter((b) => isMember(b) && b.ts >= cutoff), (b) => b.pk, (b) => b.show))
  const w = await call(membersGet, '/api/v1/members?sort=chart&range=1w&limit=200')
  check('range=1w recomputes the chart over the window (m5 drops out)', () => {
    assert.ok(!w.body.members.some((m) => m.pk === M[4]))
    assert.deepEqual(w.body.members.map((m) => m.pk), expected1w.map((e) => e.id))
  })
  // A search is not a population: rows carry no rank even under sort=chart.
  db.prepare('INSERT INTO profiles(pubkey,name,display_name,picture) VALUES(?,?,?,?)')
    .run(M[0], 'memberone', 'Member One', null)
  const s = await call(membersGet, '/api/v1/members?q=Member%20One&sort=chart')
  check('⚠️ a search row carries NO chart standing', () => {
    assert.equal(s.body.members.length, 1)
    assert.equal(s.body.members[0].rank, undefined)
    assert.equal(s.body.members[0].chart, undefined)
  })
  // The bots mode is its own tiny population and does rank.
  const bots = await call(membersGet, '/api/v1/members?publishers=1&sort=chart')
  check('the bots mode ranks the publisher keys among themselves', () => {
    assert.equal(bots.body.members.length, 1)
    assert.equal(bots.body.members[0].pk, PB)
    assert.equal(bots.body.members[0].rank, 1)
  })
}

// ── POST /api/v1/podcasts and /api/v1/publishers — the follows scope ───────
//
// Phase 2 of the branch: Shows/Albums/Artists · Follows. The follows corpus
// can only be aggregated per request, so both endpoints gained the episodes
// POST's shape; the charts ladder and the single-column sorts ride the same
// scoped aggregate. `publisher=` and `since=` exist for the drawers' follows
// paths — one artist's declaring shows with NO medium filter, and an explicit
// boost-time cutoff matching the card's own window.
{
  console.log('\npodcasts & publishers — POST follows')
  const post = (handler, url, follows) => call(handler, url, {
    method: 'POST', body: JSON.stringify({ follows }), headers: { 'content-type': 'application/json' },
  })
  const follows = [POOL[1], POOL[2]]
  const mine = BOOSTS.filter((b) => follows.includes(b.pk))

  const expected = chartOrder(rollup(mine.filter(notMusic), (b) => b.show, (b) => b.pk))
  const { body } = await post(podcastsPost, '/api/v1/podcasts?not_medium=music&sort=chart&limit=200', follows)
  check('⚠️ the shows chart is computed over the follow corpus alone', () => {
    assert.equal(body.scope, 'follows')
    assert.deepEqual(body.podcasts.map((p) => p.guid), expected.map((e) => e.id))
    for (let i = 0; i < expected.length; i++) assert.equal(body.podcasts[i].rank, expected[i].rank)
  })

  const sats = await post(podcastsPost, '/api/v1/podcasts?not_medium=music&sort=sats&limit=200', follows)
  check('⚠️ a single-column sort rides the same scoped aggregate, figures included', () => {
    const exp = rollup(mine.filter(notMusic), (b) => b.show, (b) => b.pk)
      .sort((a, b) => b.sats - a.sats || (a.id < b.id ? -1 : 1))
    assert.deepEqual(sats.body.podcasts.map((p) => p.guid), exp.map((e) => e.id))
    assert.equal(sats.body.podcasts[0].sats, exp[0].sats, 'the figures are the follow corpus’s own')
  })

  // pu1 declares a2 and a3; m1/m2 boost a1 and a2 — so their pu1 list is a2
  // alone, with THEIR figures, and the medium filter must not narrow it.
  const drawer = await post(podcastsPost, '/api/v1/podcasts?publisher=pu1&sort=sats&limit=200', [M[0], M[1]])
  check('⚠️ publisher= scopes to one artist’s declaring shows', () => {
    assert.deepEqual(drawer.body.podcasts.map((p) => p.guid), ['a2'])
    const exp = rollup(BOOSTS.filter((b) => [M[0], M[1]].includes(b.pk) && b.show === 'a2'), (b) => b.show, (b) => b.pk)[0]
    assert.equal(drawer.body.podcasts[0].sats, exp.sats)
    assert.equal(drawer.body.podcasts[0].boosts, exp.boosts)
  })

  // m5's boosts are OLD; an explicit boost-time cutoff drops them all.
  const win = await post(podcastsPost, `/api/v1/podcasts?medium=music&sort=sats&since=${NOW - 7 * 86400}&limit=200`, [M[4]])
  check('⚠️ since= is an explicit boost-time cutoff', () => {
    assert.equal(win.body.podcasts.length, 0)
  })

  const pubOf2 = (b) => SHOW_OF.get(b.show)?.publisher || null
  const pexp = chartOrder(rollup(mine.filter((b) => pubOf2(b)), pubOf2, (b) => b.pk))
  const pres = await post(publishersPost, '/api/v1/publishers?sort=chart&limit=200', follows)
  check('⚠️ the artists chart over the follow corpus alone', () => {
    assert.equal(pres.body.scope, 'follows')
    assert.deepEqual(pres.body.publishers.map((p) => p.guid), pexp.map((e) => e.id))
    for (let i = 0; i < pexp.length; i++) assert.equal(pres.body.publishers[i].rank, pexp[i].rank)
  })

  /* The show drawer's follows path end to end: one show, follows-scoped,
     boost-time windowed. m1 sends two RECENT boosts to a1 (25 sats each);
     m5's a1 boosts are OLD and must not count. */
  const dres = await post(episodesPost, `/api/v1/episodes?podcast=a1&sort=sats&since=${NOW - 7 * 86400}&limit=200`, [M[0], M[4]])
  check('⚠️ the drawer path: podcast= + since= over follows', () => {
    assert.equal(dres.body.episodes.length, 1)
    const row = dres.body.episodes[0]
    assert.equal(row.guid, 'ep-a1')
    assert.equal(row.boosts, 2)
    assert.equal(row.sats, 50)
  })
}

// ── The tiebreak CHAIN, on a corpus built to invert under a flip ───────────
//
// ⚠️ THE MAIN FIXTURE CANNOT CATCH A shows↔sats CHAIN FLIP for members — its
// engineered score ties resolve on pairs where the two keys agree (proved by a
// mutation run: flipping the chain in members.js stayed green). This corpus is
// three members tied on score whose breadth and sats orders are perfect
// OPPOSITES: equal boosts everywhere, so shows-first reads A,B,C and
// sats-first reads C,B,A. Hand-computed and pollution-free — sats ranks 3/2/1,
// boosts ranks all 1, shows ranks 1/2/3, so every score is 5.
{
  console.log('\nmembers — the tiebreak chain (micro-corpus)')
  const db2 = new DatabaseSync(':memory:')
  db2.exec(readFileSync(join(ROOT, 'bots/global-boost-scan/d1/schema.sql'), 'utf8'))
  const A = pkHex(0x301), B = pkHex(0x302), C = pkHex(0x303)
  const rows = [
    { pk: A, per: 10, shows: ['g1', 'g2', 'g3'] },   // 60 sats, 6 boosts, 3 shows
    { pk: B, per: 15, shows: ['g1', 'g2'] },         // 90 sats, 6 boosts, 2 shows
    { pk: C, per: 20, shows: ['g1'] },               // 120 sats, 6 boosts, 1 show
  ]
  let ev2 = 0
  const ins2 = db2.prepare('INSERT INTO boosts(event_id,booster_pubkey,created_at,sats,podcast_guid) VALUES(?,?,?,?,?)')
  for (const r of rows) for (let i = 0; i < 6; i++) ins2.run('m' + String(ev2++).padStart(63, '0'), r.pk, RECENT, r.per, r.shows[i % r.shows.length])
  const env2 = {
    DB: {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              all: async () => ({ results: prepW(db2, sql).all(...args) }),
              first: async () => prepW(db2, sql).get(...args) ?? null,
            }
          },
        }
      },
    },
  }
  const res = await membersGet({ request: new Request('https://ob.invalid/api/v1/members?sort=chart&limit=10'), env: env2 })
  const body = await res.json()
  check('⚠️ a three-way score tie resolves shows → sats → boosts, in that order', () => {
    assert.deepEqual(body.members.map((m) => m.pk), [A, B, C])
    assert.deepEqual(body.members.map((m) => m.rank), [1, 2, 3])
    assert.deepEqual(body.members.map((m) => m.tied), [false, false, false])
  })
  const chainRanks = await feedRanks(env2.DB, 'booster', { pk: A, sats: 60, boosts: 6, shows: 3 })
  check('⚠️ feedRanks applies the same chain (the breadth leader is #1)', () => {
    assert.equal(chainRanks.chart.rank, 1)
    assert.equal(chainRanks.chart.tied, false)
  })
}

// ── feedRanks — the chart position on the four detail pages ────────────────
{
  console.log('\nfeedRanks — the chart position')
  const showsChart = chartOrder(rollup(BOOSTS.filter(notMusic), (b) => b.show, (b) => b.pk))
  const epChart = chartOrder(rollup(BOOSTS.filter(notMusic), (b) => b.ep, (b) => b.pk))
  const memChart = chartOrder(rollup(BOOSTS.filter((b) => !PUBLISHERS.includes(b.pk)), (b) => b.pk, (b) => b.show))
  const pubOf = (b) => SHOW_OF.get(b.show)?.publisher || null
  const pubChart = chartOrder(rollup(BOOSTS.filter((b) => pubOf(b)), pubOf, (b) => b.pk))

  const showRow = db.prepare('SELECT * FROM podcasts WHERE podcast_guid = ?').get('s2')
  const showRanks = await feedRanks(env.DB, 'show', showRow)
  check('a show carries its chart place beside the three component ranks', () => {
    const exp = showsChart.find((e) => e.id === 's2')
    assert.equal(showRanks.chart.rank, exp.rank)
    assert.equal(showRanks.chart.tied, exp.tied)
  })
  const epRow = db.prepare(`SELECT e.*, pc.medium AS p_medium FROM episodes e
                            LEFT JOIN podcasts pc ON pc.podcast_guid = e.podcast_guid
                            WHERE e.item_guid = ?`).get('ep-s5')
  const epRanks = await feedRanks(env.DB, 'episode', epRow)
  check('a tied episode reports the shared place with the flag', () => {
    const exp = epChart.find((e) => e.id === 'ep-s5')
    assert.equal(epRanks.chart.rank, exp.rank)
    assert.equal(epRanks.chart.tied, true)
  })
  const m1agg = memChart.find((e) => e.id === M[0])
  const boosterRanks = await feedRanks(env.DB, 'booster', { pk: M[0], sats: m1agg.sats, boosts: m1agg.boosts, shows: m1agg.breadth })
  check('a member’s chart place uses the members population and breadth key', () => {
    assert.equal(boosterRanks.chart.rank, m1agg.rank)
    assert.equal(boosterRanks.chart.tied, m1agg.tied)
  })
  const pu1agg = pubChart.find((e) => e.id === 'pu1')
  const pubRanks = await feedRanks(env.DB, 'publisher', { guid: 'pu1', sats: pu1agg.sats, boosts: pu1agg.boosts, boosters: pu1agg.breadth })
  check('an artist’s chart place matches the publishers chart', () => {
    assert.equal(pubRanks.chart.rank, pu1agg.rank)
  })
  const pbRanks = await feedRanks(env.DB, 'booster', { pk: PB, sats: 5000, boosts: 2, shows: 1 })
  check('⚠️ a publisher key gets no ranks and no chart place', () => {
    assert.equal(pbRanks, null)
  })

  /* ── The windows (the Charts strip, 2026-08-31) ──────────────────────────
   * Brute-forced the same way: the independent implementation over the boost
   * list filtered to the window. Only the 1w and 1y windows are asserted —
   * OLD sits exactly on the 1m boundary, and the fixture's clock and the
   * handler's Date.now() drift by however long the test has been running, so
   * a 1m expectation would flake on the boundary row. 1w (30d >> 7d) and 1y
   * (30d << 365d) are safely inside/outside on both clocks. */
  const inWeek = (b) => b.ts >= NOW - 7 * 86400
  const weekShows = chartOrder(rollup(BOOSTS.filter((b) => notMusic(b) && inWeek(b)), (b) => b.show, (b) => b.pk))
  check('a show carries its place in the WEEK window, ranked over that week alone', () => {
    const exp = weekShows.find((e) => e.id === 's2')
    assert.equal(showRanks.chartWindows['1w'].rank, exp.rank)
    assert.equal(showRanks.chartWindows['1w'].tied, exp.tied)
  })
  check('the 1y window covers the whole fixture, so it matches the all-time place', () => {
    assert.equal(showRanks.chartWindows['1y'].rank, showRanks.chart.rank)
    assert.equal(showRanks.chartWindows.all.rank, showRanks.chart.rank)
  })
  /* ── The windows' figures and component ranks (the tiles, 2026-09-03) ──
   * `windows[key]` carries what the tiles print for that window: the
   * subject's own sats/boosts/breadth over the window's boosts, and its
   * competition rank on each, brute-forced here as "rows strictly ahead + 1"
   * over the same independent rollup the chart place is checked against. */
  const compRank = (list, id, k) => {
    const me = list.find((e) => e.id === id)
    const ahead = list.filter((e) => e[k] > me[k]).length
    const tied = list.filter((e) => e[k] === me[k]).length > 1
    return { rank: ahead + 1, tied }
  }
  check('a show’s WEEK window carries the week’s own figures under the tile keys', () => {
    const exp = weekShows.find((e) => e.id === 's2')
    const w = showRanks.windows['1w']
    assert.equal(w.sats, exp.sats)
    assert.equal(w.boosts, exp.boosts)
    assert.equal(w.boosters, exp.breadth)
  })
  check('⚠️ and its three component ranks are competition ranks over the week alone', () => {
    const w = showRanks.windows['1w']
    assert.deepEqual(w.ranks.sats, compRank(weekShows, 's2', 'sats'))
    assert.deepEqual(w.ranks.boosts, compRank(weekShows, 's2', 'boosts'))
    assert.deepEqual(w.ranks.boosters, compRank(weekShows, 's2', 'breadth'))
  })
  check('the all-time window’s component ranks agree with the chips feedRanks always gave', () => {
    const w = showRanks.windows.all
    assert.deepEqual(w.ranks.sats, showRanks.sats)
    assert.deepEqual(w.ranks.boosts, showRanks.boosts)
    assert.deepEqual(w.ranks.boosters, showRanks.boosters)
    assert.equal(w.sats, Number(showRow.total_sats))
  })
  const s7Row = db.prepare('SELECT * FROM podcasts WHERE podcast_guid = ?').get('s7')
  const s7Ranks = await feedRanks(env.DB, 'show', s7Row)
  check('⚠️ a show with no boost in the window resolves null there, not a rank', () => {
    assert.equal(s7Ranks.chartWindows['1w'], null)
    assert.ok(s7Ranks.chartWindows['1y'].rank >= 1)
    assert.equal(s7Ranks.windows['1w'], null)
  })
  const weekMems = chartOrder(rollup(BOOSTS.filter((b) => !PUBLISHERS.includes(b.pk) && inWeek(b)), (b) => b.pk, (b) => b.show))
  check('a member’s week place uses the wall’s windowed population', () => {
    const exp = weekMems.find((e) => e.id === M[0])
    assert.equal(boosterRanks.chartWindows['1w'].rank, exp.rank)
  })
  check('⚠️ a member’s window names its breadth `shows`, the /booster tile key', () => {
    const exp = weekMems.find((e) => e.id === M[0])
    const w = boosterRanks.windows['1w']
    assert.equal(w.shows, exp.breadth)
    assert.equal(w.boosters, undefined)
    assert.deepEqual(w.ranks.shows, compRank(weekMems, M[0], 'breadth'))
  })
  const m5agg = memChart.find((e) => e.id === M[4])
  const m5Ranks = await feedRanks(env.DB, 'booster', { pk: M[4], sats: m5agg.sats, boosts: m5agg.boosts, shows: m5agg.breadth })
  check('⚠️ a member whose boosts are all old resolves null for the week', () => {
    assert.equal(m5Ranks.chartWindows['1w'], null)
    assert.equal(m5Ranks.chartWindows.all.rank, m5agg.rank)
  })
  const weekPubs = chartOrder(rollup(BOOSTS.filter((b) => pubOf(b) && isMusic(b) && inWeek(b)), pubOf, (b) => b.pk))
  check('an artist’s week place matches the windowed publishers chart', () => {
    const exp = weekPubs.find((e) => e.id === 'pu1')
    assert.equal(pubRanks.chartWindows['1w'].rank, exp.rank)
  })
}

// ── renderStatTiles — the Charts line ──────────────────────────────────────
{
  console.log('\nrenderStatTiles — the Charts line')
  const stats = [
    { key: 'sats', label: 'sats', value: '1,000', exact: '1000 sats' },
    { key: 'boosts', label: 'boosts', value: '10', exact: '10 boosts' },
    { key: 'boosters', label: 'boosters', value: '2', exact: '2 boosters' },
  ]
  const win = (rank, tied = false) => (rank == null ? null : { rank, tied })
  const ranks = {
    sats: { rank: 2, tied: false }, boosts: { rank: 3, tied: false }, boosters: { rank: 1, tied: false },
    chart: { rank: 4, tied: false },
    chartWindows: { '1w': win(3, true), '1m': win(2), '1y': win(4), all: win(4) },
  }
  const html = renderStatTiles(stats, ranks, { rankFeed: 'Shows', backHref: '/podcasts/shows' })
  check('the strip renders all four windows, each cell linked to its chart view', () => {
    assert.ok(html.includes('OnlyBoosts Chart Positions'))
    // &amp; — the renderer escapes attribute values, so the test expects HTML.
    assert.ok(html.includes('href="/podcasts/shows?sort=chart&amp;range=1w"'))
    assert.ok(html.includes('href="/podcasts/shows?sort=chart&amp;range=1m"'))
    assert.ok(html.includes('href="/podcasts/shows?sort=chart&amp;range=1y"'))
    assert.ok(html.includes('href="/podcasts/shows?sort=chart"'))
  })
  check('a shared place wears the T, and the label links to /about#charts', () => {
    assert.ok(html.includes('T#3'))
    assert.ok(html.includes('href="/about#charts"'))
  })
  const deepHtml = renderStatTiles(stats, { ...ranks, chartWindows: { ...ranks.chartWindows, '1m': win(101) } }, { rankFeed: 'Shows', backHref: '/podcasts/shows' })
  check('⚠️ a window past 100 is a dash <span>, not a link — outside wording', () => {
    assert.ok(deepHtml.includes('Outside the top 100 this month'))
    assert.ok(!deepHtml.includes('href="/podcasts/shows?sort=chart&amp;range=1m"'))
  })
  const quietHtml = renderStatTiles(stats, { ...ranks, chartWindows: { ...ranks.chartWindows, '1w': null } }, { rankFeed: 'Shows', backHref: '/podcasts/shows' })
  check('⚠️ a window with no boosts is a dash too — one wording, outside the top 100', () => {
    assert.ok(quietHtml.includes('Outside the top 100 this week'))
    assert.ok(!quietHtml.includes('href="/podcasts/shows?sort=chart&amp;range=1w"'))
  })
  const overrideHtml = renderStatTiles(stats, ranks, { rankFeed: 'Members', backHref: '/members', chartHref: '/members', chartBreadth: 'shows boosted' })
  check('/booster’s overrides reach the strip: wall href on every cell, breadth wording', () => {
    assert.ok(overrideHtml.includes('href="/members"'))
    assert.ok(overrideHtml.includes('shows boosted'))
    assert.ok(!overrideHtml.includes('?sort=chart'))
  })
  const allDeep = { '1w': win(101), '1m': null, '1y': win(200), all: win(101) }
  const noneHtml = renderStatTiles(stats, { ...ranks, chart: { rank: 101, tied: false }, chartWindows: allDeep }, { rankFeed: 'Shows', backHref: '/podcasts/shows' })
  check('⚠️ no window inside the top 100 still renders the strip — it is the tiles’ selector now', () => {
    assert.ok(noneHtml.includes('OnlyBoosts Chart Positions'))
    assert.equal((noneHtml.match(/show-chart-cell--none/g) || []).length, 4)
    assert.ok(!noneHtml.includes('href="/podcasts/shows?sort=chart'))
    assert.ok(noneHtml.includes('show-stats'))
  })

  /* ── The tiles follow the strip (2026-09-03) ───────────────────────── */
  const windows = {
    all: null,
    '1w': { sats: 12345, boosts: 1, boosters: 1, ranks: { sats: { rank: 1, tied: false }, boosts: { rank: 5, tied: true }, boosters: { rank: 200, tied: false } } },
    '1m': null,
    '1y': { sats: 900, boosts: 9, boosters: 2, ranks: { sats: { rank: 2, tied: false }, boosts: { rank: 3, tied: false }, boosters: { rank: 1, tied: false } } },
  }
  const wHtml = renderStatTiles(stats, { ...ranks, windows }, { rankFeed: 'Shows', backHref: '/podcasts/shows' })
  const row = (key) => {
    const m = wHtml.match(new RegExp(`<dl class="show-stats" data-window="${key}"([^>]*)>([\\s\\S]*?)</dl>`))
    assert.ok(m, `no row for ${key}`)
    return { attrs: m[1], body: m[2] }
  }
  check('four rows of tiles ship, all time visible and the other three hidden', () => {
    assert.equal((wHtml.match(/<dl class="show-stats" data-window=/g) || []).length, 4)
    assert.equal(row('all').attrs, '')
    for (const k of ['1w', '1m', '1y']) assert.match(row(k).attrs, /\bhidden\b/)
  })
  check('the all-time row is the page’s own strings, verbatim', () => {
    const b = row('all').body
    assert.ok(b.includes('<dd title="1000 sats">1,000</dd>'))
    assert.ok(b.includes('#2 by sats on the Shows feed all time'))
  })
  check('a window row prints the window’s figures through the pages’ formatters, singularized', () => {
    const b = row('1w').body
    assert.ok(b.includes('<dd title="12,345">12k</dd>'))      // compact sats, exact tooltip
    assert.ok(b.includes('<dt>boost</dt><dd title="1">1</dd>')) // 1 boost, not "1 boosts"
    assert.ok(b.includes('<dt>booster</dt>'))
    assert.ok(b.includes('<dt>sats</dt>'))                     // sats never singularizes
  })
  check('⚠️ a window row’s chips are that window’s ranks, top-100 gated, tooltip naming the window', () => {
    const b = row('1w').body
    assert.ok(b.includes('title="#1 by sats on the Shows feed this week">#1<'))
    assert.ok(b.includes('Tied for #5 by boosts on the Shows feed this week'))
    assert.ok(!b.includes('#200'))                              // past the gate: no chip
    assert.equal((b.match(/show-stat--ranked/g) || []).length, 2)
  })
  check('⚠️ a window with no boosts is three zeros and no chips, not a missing row', () => {
    const b = row('1m').body
    assert.equal((b.match(/<dd title="0">0<\/dd>/g) || []).length, 3)
    assert.ok(!b.includes('show-stat-rank'))
    assert.ok(b.includes('<dt>boosts</dt>'))                   // zero is plural
  })
  check('the all-time cell is the current one and the strip is the picker', () => {
    assert.ok(wHtml.includes('data-window="all" aria-current="true"'))
    assert.equal((wHtml.match(/aria-current="true"/g) || []).length, 1)
    assert.ok(wHtml.includes('data-stat-window-picker'))
    assert.ok(wHtml.includes('data-stat-windows'))
  })
  check('⚠️ no caption under the tiles any more', () => {
    assert.ok(!wHtml.includes('show-stats-cap'))
    assert.ok(!wHtml.includes('Rank on the all-time'))
  })
  const bareHtml = renderStatTiles(stats, { sats: { rank: 2, tied: false }, boosts: { rank: 3, tied: false }, boosters: { rank: 1, tied: false } }, { rankFeed: 'Shows', backHref: '/podcasts/shows' })
  check('no chart data at all, no strip — the tiles render exactly as before', () => {
    assert.ok(!bareHtml.includes('OnlyBoosts Charts'))
    assert.ok(bareHtml.includes('show-stats'))
  })
}

// ── feedRanks — the chart table cache (2026-09-07) ─────────────────────────
// The population query used to run four times per page view with a single
// row kept; now each leaderboard is computed once, kept in KV, and looked
// up. What these pin: the cached answer IS the direct answer, a warm cache
// runs no chart query, a stale table is served and refreshed behind the
// reader, a refresh under way is not repeated, and a malformed entry is
// recomputed rather than trusted.
{
  console.log('\nfeedRanks — the chart table cache')
  const makeKv = () => {
    const store = new Map()
    return {
      store,
      async get(k, o) { const v = store.get(k); if (v === undefined) return null; return o && o.type === 'json' ? JSON.parse(v) : v },
      async put(k, v) { store.set(k, v) },
    }
  }
  const tables = (kv) => [...kv.store.keys()].filter((k) => !k.endsWith(':lock'))
  const stale = (kv) => { for (const k of tables(kv)) { const t = JSON.parse(kv.store.get(k)); t.t -= 400; kv.store.set(k, JSON.stringify(t)) } }
  /* Counts a chart query when it RESOLVES, on a tick's delay, so a render that
   * did not wait for the refresh is measurably ahead of it. */
  let statements = 0
  const countingDb = {
    prepare(sql) {
      const stmt = env.DB.prepare(sql)
      return { bind(...args) {
        const bound = stmt.bind(...args)
        return { ...bound, all: async () => { await new Promise((r) => setTimeout(r, 5)); statements++; return bound.all() } }
      } }
    },
  }

  const showRow = db.prepare('SELECT * FROM podcasts WHERE podcast_guid = ?').get('s2')
  const s7Row = db.prepare('SELECT * FROM podcasts WHERE podcast_guid = ?').get('s7')
  const bare = await feedRanks(env.DB, 'show', showRow)
  const bare7 = await feedRanks(env.DB, 'show', s7Row)
  const kv = makeKv()
  statements = 0
  const cold = await feedRanks(countingDb, 'show', showRow, { kv })
  check('a cold cache computes the four tables once and answers exactly what the direct path answers', () => {
    assert.deepEqual(cold, bare)
    assert.equal(statements, 4)
    assert.equal(tables(kv).length, 4)
    assert.ok(tables(kv).every((k) => k.startsWith('chart:v2:show:other:')), tables(kv).join(','))
  })
  statements = 0
  const warm = await feedRanks(countingDb, 'show', showRow, { kv })
  check('⚠️ a warm cache reads no chart rows from D1 at all', () => {
    assert.deepEqual(warm, bare)
    assert.equal(statements, 0)
  })
  statements = 0
  const other = await feedRanks(countingDb, 'show', s7Row, { kv })
  check('a second subject on the same population is a lookup, not a query', () => {
    assert.deepEqual(other, bare7)
    assert.equal(statements, 0)
  })
  const albumRow = db.prepare("SELECT * FROM podcasts WHERE medium = 'music' LIMIT 1").get()
  statements = 0
  await feedRanks(countingDb, 'show', albumRow, { kv })
  check('⚠️ the other medium side is its own set of tables, not a lookup in the wrong one', () => {
    assert.equal(statements, 4)
    assert.equal(tables(kv).filter((k) => k.startsWith('chart:v2:show:music:')).length, 4)
  })

  stale(kv)
  const pending = []
  statements = 0
  const served = await feedRanks(countingDb, 'show', showRow, { kv, waitUntil: (p) => pending.push(p) })
  check('⚠️ a stale table is served as is and refreshed behind the reader', () => {
    assert.deepEqual(served, bare)
    assert.equal(statements, 0, 'the render itself ran no chart query')
    assert.equal(pending.length, 4)
  })
  await Promise.all(pending)
  check('the background refresh rewrote the four tables and left its locks', () => {
    assert.equal(statements, 4)
    const now = Math.floor(Date.now() / 1000)
    for (const k of tables(kv).filter((k) => k.includes(':other:'))) assert.ok(now - JSON.parse(kv.store.get(k)).t <= 5, k)
    assert.equal([...kv.store.keys()].filter((k) => k.endsWith(':lock')).length, 4)
  })
  stale(kv)
  const pending2 = []
  statements = 0
  await feedRanks(countingDb, 'show', showRow, { kv, waitUntil: (p) => pending2.push(p) })
  await Promise.all(pending2)
  check('⚠️ a refresh already under way (lock held) is not repeated', () => {
    assert.equal(statements, 0)
  })
  stale(kv)
  statements = 0
  const awaited = await feedRanks(countingDb, 'show', showRow, { kv })
  check('with no waitUntil the stale refresh is awaited instead, still answering', () => {
    assert.deepEqual(awaited, bare)
  })

  const kv2 = makeKv()
  kv2.store.set('chart:v2:show:other:all', '{"nope":true}')
  kv2.store.set('chart:v2:show:other:1w', 'not json at all')
  statements = 0
  const warn = console.warn
  console.warn = () => {}   // the malformed entry is logged on its way to the recompute
  const repaired = await feedRanks(countingDb, 'show', showRow, { kv: kv2 })
  console.warn = warn
  check('a malformed cache entry is recomputed, not trusted', () => {
    assert.deepEqual(repaired, bare)
    assert.equal(statements, 4)
  })

  const epRow = db.prepare(`SELECT e.*, pc.medium AS p_medium FROM episodes e
    LEFT JOIN podcasts pc ON pc.podcast_guid = e.podcast_guid WHERE e.item_guid = ?`).get('ep-s2')
  const kv3 = makeKv()
  const direct = [
    await feedRanks(env.DB, 'episode', epRow),
    await feedRanks(env.DB, 'booster', { pk: M[0] }),
    await feedRanks(env.DB, 'publisher', { guid: 'pu1' }),
    await feedRanks(env.DB, 'booster', { pk: PB }),
  ]
  const cached = [
    await feedRanks(env.DB, 'episode', epRow, { kv: kv3 }),
    await feedRanks(env.DB, 'booster', { pk: M[0] }, { kv: kv3 }),
    await feedRanks(env.DB, 'publisher', { guid: 'pu1' }, { kv: kv3 }),
    await feedRanks(env.DB, 'booster', { pk: PB }, { kv: kv3 }),
  ]
  check('the cached answer is the direct answer for an episode, a member and an artist too', () => {
    assert.ok(direct[0] && direct[1] && direct[2], 'the fixture subjects all rank')
    assert.deepEqual(cached, direct)
    assert.equal(cached[3], null, 'a publisher key is on no table')
    assert.equal(tables(kv3).length, 12)
  })

  check('chartCacheOf: a dedicated CHART_KV wins, the oracle’s namespace is the fallback, nothing bound is no cache', () => {
    const a = makeKv(), b = makeKv()
    const ctx = { env: { CHART_KV: a, SIGN_RATELIMIT: b }, waitUntil() {} }
    assert.equal(chartCacheOf(ctx).kv, a)
    assert.equal(chartCacheOf({ env: { SIGN_RATELIMIT: b } }).kv, b)
    assert.equal(chartCacheOf({ env: { SIGN_RATELIMIT: b } }).waitUntil, null)
    assert.equal(typeof chartCacheOf(ctx).waitUntil, 'function')
    assert.equal(chartCacheOf({ env: {} }).kv, null)
    assert.equal(chartCacheOf({ env: { SIGN_RATELIMIT: { get() {} } } }).kv, null)
    assert.equal(chartCacheOf(undefined).kv, null)
  })
}

// ── rank.js#chartRanks — the drawers' chart standing, in JS ─────────────────
{
  console.log('\nrank.js#chartRanks (the detail-page drawers, 2026-09-03)')
  const of = { sats: (r) => r.sats, boosts: (r) => r.boosts, breadth: (r) => r.breadth }
  for (const [name, rows] of [
    ['shows', rollup(BOOSTS.filter(notMusic), (b) => b.show, (b) => b.pk)],
    ['members', rollup(BOOSTS.filter((b) => !PUBLISHERS.includes(b.pk)), (b) => b.pk, (b) => b.show)],
    ['episodes', rollup(BOOSTS.filter(notMusic), (b) => b.ep, (b) => b.pk)],
  ]) {
    const expect = chartOrder(rows)
    const got = chartRanks(rows, of)
    check(`${name}: the same order, ranks and tie flags as the brute force`, () => {
      // The brute force breaks a full tie by id; chartRanks keeps input order.
      // Compare the standing per id rather than the position of a tied row.
      const byId = new Map(got.map((e) => [e.row.id, e]))
      for (const r of expect) {
        assert.equal(byId.get(r.id).rank, r.rank, `${r.id} rank`)
        assert.equal(byId.get(r.id).tied, r.tied, `${r.id} tied`)
        assert.equal(byId.get(r.id).score, r.score, `${r.id} score`)
      }
      assert.deepEqual(got.map((e) => e.rank), got.map((e) => e.rank).slice().sort((a, b) => a - b), 'ordered by rank')
    })
  }
  check('⚠️ the chain: equal scores break on breadth first, then sats, then boosts', () => {
    const rows = [
      { id: 'a', sats: 300, boosts: 1, breadth: 1 },  // r: 1,2,2 = 5
      { id: 'b', sats: 200, boosts: 2, breadth: 2 },  // r: 2,1,1 = 4  -> #1 outright
      { id: 'c', sats: 100, boosts: 1, breadth: 1 },  // r: 3,2,2 = 7
    ]
    assert.deepEqual(chartRanks(rows, of).map((e) => e.row.id), ['b', 'a', 'c'])
    const tie = [
      { id: 'x', sats: 100, boosts: 1, breadth: 1 },
      { id: 'y', sats: 100, boosts: 1, breadth: 1 },
      { id: 'z', sats: 50, boosts: 1, breadth: 1 },
    ]
    const g = chartRanks(tie, of)
    assert.deepEqual(g.map((e) => [e.row.id, e.rank, e.tied]), [['x', 1, true], ['y', 1, true], ['z', 3, false]])
  })
}


// ── the windowed rollup resolves the show from the GROUP, not from a row ─────
// 2026-09-06: an episode the collector had not enriched (no `episodes` row)
// came back with show.guid null on the 1W/1M/1Y and follows paths although
// every boost named the show, and one boost carrying the client rollup's
// `unknown:<item_guid>` placeholder blanked the show's title — the `pc.*`
// columns were bare under the GROUP BY. The placeholder reached a signed note
// through that card. The all-time path reads the episodes projection and was
// never affected.
{
  console.log('\nepisodes — the windowed rollup\'s show (un-enriched episode)')
  const db3 = new DatabaseSync(':memory:')
  db3.exec(readFileSync(join(ROOT, 'bots/global-boost-scan/d1/schema.sql'), 'utf8'))
  db3.prepare("INSERT INTO podcasts(podcast_guid,title,image,medium,language) VALUES('real-show','The Real Show','https://x/s.png','podcast','en')").run()
  db3.prepare("INSERT INTO podcasts(podcast_guid,title,medium) VALUES('music-show','An Album','music')").run()
  // an enriched episode, as a control
  db3.prepare("INSERT INTO episodes(item_guid,podcast_guid,title) VALUES('ep-known','real-show','Known Episode')").run()
  const ins3 = db3.prepare('INSERT INTO boosts(event_id,booster_pubkey,created_at,sats,podcast_guid,item_guid) VALUES(?,?,?,?,?,?)')
  let n = 0
  const P = [pkHex(0x401), pkHex(0x402), pkHex(0x403)]
  // ep-new: NO episodes row. Four boosts name the show; the FIFTH carries the
  // placeholder and, being 'u…', sorts after every real guid.
  for (let i = 0; i < 4; i++) ins3.run('n' + String(n++).padStart(63, '0'), P[i % 3], RECENT, 100, 'real-show', 'ep-new')
  ins3.run('n' + String(n++).padStart(63, '0'), P[0], RECENT, 100, 'unknown:ep-new', 'ep-new')
  // ep-known: one boost, so it ranks below ep-new on every key
  ins3.run('n' + String(n++).padStart(63, '0'), P[1], RECENT, 50, 'real-show', 'ep-known')
  // a music-show episode with no row: must land under medium=music, not on Episodes
  ins3.run('n' + String(n++).padStart(63, '0'), P[2], RECENT, 70, 'music-show', 'ep-music')
  const env3 = { DB: { prepare(sql) { return { bind(...args) { return {
    all: async () => ({ results: prepW(db3, sql).all(...args) }),
    first: async () => prepW(db3, sql).get(...args) ?? null,
  } } } } } }
  const get = async (url) => (await (await episodesGet({ request: new Request('https://ob.invalid' + url), env: env3 })).json())
  const post = async (url, follows) => (await (await episodesPost({
    request: new Request('https://ob.invalid' + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ follows }) }), env: env3 })).json())

  for (const sort of ['chart', 'sats', 'boosts', 'count', 'recent']) {
    const body = await get(`/api/v1/episodes?not_medium=music&sort=${sort}&range=1w&limit=50`)
    const row = body.episodes.find((e) => e.guid === 'ep-new')
    check(`range=1w sort=${sort}: the un-enriched episode carries its show, from the boosts`, () => {
      assert.ok(row, 'ep-new missing from the window')
      assert.equal(row.show.guid, 'real-show')
      assert.equal(row.show.title, 'The Real Show')
      assert.equal(row.boosts, 5, 'the placeholder boost still counts')
      assert.equal(row.boosters, 3)
      assert.ok(!body.episodes.some((e) => e.guid === 'ep-music'), 'the music episode is on the wrong side of the partition')
    })
  }
  check('the enriched episode still reads its show off its own row', async () => {
    const body = await get('/api/v1/episodes?not_medium=music&sort=sats&range=1w&limit=50')
    const row = body.episodes.find((e) => e.guid === 'ep-known')
    assert.equal(row.show.guid, 'real-show'); assert.equal(row.title, 'Known Episode')
  })
  check('medium=music admits the row-less music episode through the resolved show', async () => {
    const body = await get('/api/v1/episodes?medium=music&sort=sats&range=1w&limit=50')
    assert.deepEqual(body.episodes.map((e) => e.guid), ['ep-music'])
    assert.equal(body.episodes[0].show.title, 'An Album')
  })
  check('lang=en filters on the resolved show too', async () => {
    const body = await get('/api/v1/episodes?not_medium=music&lang=en&sort=sats&range=1w&limit=50')
    assert.ok(body.episodes.some((e) => e.guid === 'ep-new'))
  })
  check('the follows POST resolves the show the same way', async () => {
    const body = await post('/api/v1/episodes?not_medium=music&sort=chart&range=1w&limit=50', [P[0], P[1]])
    const row = body.episodes.find((e) => e.guid === 'ep-new')
    assert.equal(row.show.guid, 'real-show'); assert.equal(row.show.title, 'The Real Show'); assert.equal(row.boosts, 4)
  })
  check('q= on the windowed path still names the show', async () => {
    db3.prepare("INSERT INTO episodes_fts(item_guid,title,show) VALUES('ep-new','fresh one','The Real Show')").run()
    const body = await get('/api/v1/episodes?not_medium=music&sort=sats&range=1w&q=fresh&limit=50')
    assert.equal(body.episodes[0]?.show.guid, 'real-show')
  })
}

console.log(`\n${failed ? `${failed} FAILED, ` : ''}${passed} passed`)

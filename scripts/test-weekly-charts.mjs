#!/usr/bin/env node
/**
 * The OnlyBoosts Charts page (/charts/<week>): run the SHIPPED Function over a
 * real D1-shaped database and hold its boards to an INDEPENDENT implementation
 * of each ranking, the test-charts.mjs discipline — one fixture boost list
 * feeds both sides, so a hand-written expectation cannot be wrong together
 * with the query.
 *
 * ⚠️ THE PAGE WAS TORN DOWN ON 2026-09-04 (Reed's call): the boards live on the
 * homepage feeds and the Members tab, and /charts/<date> 302s to the Shows
 * feed. What survives under /charts is the five CARD FRAMES, and what this
 * file holds to the brute force is those frames plus /api/v1/charts, the JSON
 * the homepage paints from — the same expectations the page carried.
 *
 * What is pinned:
 *   - the routing contract: the page's old URLs 302 to /#shows; a card for a
 *     non-Monday date 302s to its Monday keeping /card/<kind>; HEAD mirrors GET;
 *   - the retired kinds (episodes, albums, songs) stay covered at module
 *     level, since week-charts.js still serves them;
 *   - the weekly Top 10s against the brute-forced chart: order, T# on a
 *     genuinely shared place, and the per-row COMPONENT-RANK triplet under
 *     the sats/boosts/boosters column head, component ties computed over the
 *     whole week's corpus;
 *   - the medium partition (an album never on the Shows chart, video on it);
 *   - the title rule (2026-09-11): a show the index cannot name is on no
 *     chart block however it scores, and a titled show inherits its #1 week;
 *   - Billboard's columns (2026-12-05): the chart runs against every
 *     completed week brute-forced, the week shown taken from the board's own
 *     rows, the KV cache (cold, warm, stale, rollover, failing), and the
 *     week cards' last week / peak / weeks cells against a brute force;
 *   - the members' Weeks at #1 (the one left since the content boards'
 *     were retired on 2026-12-05): completed weeks only, a tied #1 crediting
 *     every holder, publisher keys excluded, whose hours would otherwise take
 *     a week from a real member;
 *
 * Run: node scripts/test-weekly-charts.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { onRequestGet, onRequestHead, ONES_KEY } from '../functions/charts/[[path]].js'
import { onRequestGet as apiGet, liveBoard, boardKey, liveOnes, onesKey } from '../functions/api/v1/charts/[[path]].js'
import { liveHours, hoursKey } from '../functions/api/v1/members/hours.js'
import { onRequestGet as ogGet, onRequestHead as ogHead, UPSTREAM_BASE, NAME_RE } from '../functions/api/og/charts/[name].js'
import { weeklyChart, chartRuns, chartHistory, bucketOf } from '../functions/_shared/week-charts.js'
import { pacificWeekStart, prevWeek, weekDateString } from '../assets/js/pacific-week.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

let passed = 0, failed = 0
function check(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`) }
  catch (err) { failed++; console.error(`  ✗ ${name}\n      ${err.message}`); process.exitCode = 1 }
}

const db = new DatabaseSync(':memory:')
db.exec(readFileSync(join(ROOT, 'bots/global-boost-scan/d1/schema.sql'), 'utf8'))

/* ── the weeks ── anchored on the shipped week rule, never on flat arithmetic:
 * a fixture that floored Mondays itself could be wrong together with the page. */
const W0 = pacificWeekStart(Math.floor(Date.now() / 1000)) // live
const W1 = prevWeek(W0)
const W2 = prevWeek(W1)
const W3 = prevWeek(W2)                                    // deliberately empty
const W4 = prevWeek(W3)                                    // the index's first week

const X = 'a'.repeat(64), Y = 'b'.repeat(64), Z = 'c'.repeat(64)
/* BMB's site account — on PUBLISHERS in _common.js, so the member boards must
 * never show it however many hours it racks up. */
const BOT = '3820f4ff8587747530c7feafe47c1e592e3ce0fd2929b4f907e40714bd26f408'

/* ── the fixture, mirrored into JS ── every boost lands in the DB and in LOG,
 * and the expectations below are computed from LOG alone. */
/* U1 has a podcasts row with no title; U2 has no podcasts row at all. Both
 * render as "Untitled show" on a card, and both are off the chart blocks. */
const MEDIUM = { P1: null, P2: 'podcast', V1: 'video', A1: 'music', A2: 'music', U1: null }
const PUBLISHER = { A1: 'PUB1', A2: 'PUB2' }
const SHOW_OF = { e1: 'P1', e2: 'P1', e3: 'P2', s1: 'A1', s2: 'A2' }
const HOUR = 3600
const DUR = { e1: HOUR, e2: HOUR, e3: 2 * HOUR, s1: HOUR / 2, s2: HOUR / 2 }
const TITLE = {
  P1: 'Alpha Show', P2: 'Beta Show', V1: 'Video Show', A1: 'Gamma Album', A2: 'Delta Album',
  PUB1: 'Artist One', PUB2: 'Artist Two',
  e1: 'Ep One', e2: 'Ep Two', e3: 'Ep Three', s1: 'Song One', s2: 'Song Two',
}
const WHO = { [X]: 'Xavier', [Y]: 'Yara', [Z]: 'Zed', [BOT]: 'bmb_site' }

for (const [g, m] of Object.entries(MEDIUM)) {
  db.prepare('INSERT INTO podcasts(podcast_guid,title,medium,publisher_guid) VALUES(?,?,?,?)')
    .run(g, TITLE[g] ?? null, m, PUBLISHER[g] ?? null)
}
db.prepare('INSERT INTO publishers(publisher_guid,title) VALUES(?,?)').run('PUB1', TITLE.PUB1)
db.prepare('INSERT INTO publishers(publisher_guid,title) VALUES(?,?)').run('PUB2', TITLE.PUB2)
db.prepare('INSERT INTO publishers(publisher_guid,title) VALUES(?,?)').run('PUBX', null) // title-less: never a row
for (const [g, p] of Object.entries(SHOW_OF)) {
  db.prepare('INSERT INTO episodes(item_guid,podcast_guid,title,duration) VALUES(?,?,?,?)')
    .run(g, p, TITLE[g], DUR[g])
}
// 'ghost' is deliberately NOT in episodes: an unenriched boost must still
// chart on the content side, and contributes no hours on the member side.
for (const [pk, dname] of Object.entries(WHO)) {
  db.prepare('INSERT INTO profiles(pubkey,display_name) VALUES(?,?)').run(pk, dname)
}

const LOG = []
let ev = 0
function boost(booster, sats, podcast, item, ts) {
  db.prepare('INSERT INTO boosts(event_id,booster_pubkey,created_at,sats,podcast_guid,item_guid) VALUES(?,?,?,?,?,?)')
    .run('e' + String(ev++).padStart(63, '0'), booster, ts, sats, podcast, item)
  LOG.push({ booster, sats, podcast, item, ts })
}

const at = (w, n) => w + 2 * 86400 + n // Wednesday of the week, plus a step

// W4 — the first week: one lone boost. Yara takes the members #1; Alpha Show
// and Ep One take the content weeks.
boost(Y, 10, 'P1', 'e1', at(W4, 0))
// W2: P2 the clear #1 show, and an albums/artists race whose #1 is decided by
// the TIEBREAK CHAIN: equal scores (4 = 4), boosters 2 v 1, sats 200 v 300 —
// boosters-first hands A1/PUB1 the week, a sats-first chain would hand it the
// other way. A mutation that flips the chain flips this credit and goes red.
boost(X, 1000, 'P2', 'e3', at(W2, 0))
boost(Y, 500, 'P2', 'e3', at(W2, 1))
boost(X, 100, 'P1', 'e1', at(W2, 2))
boost(X, 100, 'A1', 's1', at(W2, 3))
boost(Y, 100, 'A1', 's1', at(W2, 4))
boost(Z, 150, 'A2', 's2', at(W2, 5))
boost(Z, 150, 'A2', 's2', at(W2, 6))
// W2 also holds the untitled show's best week: more sats than P2 on the same
// two boosters, so it would take the Shows #1 (score 3 against P2's 4) if the
// title rule let it on. It must not, and P2 keeps the week.
boost(Z, 5000, 'U1', null, at(W2, 7))
boost(Y, 5000, 'U1', null, at(W2, 8))
// W1: a mixed shows race, a video boost, an unenriched episode, a COMPLETE tie
// between the two albums (both on T1, both credited a week), and the BOT
// racking up four hours that must be excluded from every member board while
// its boosts still count on the content charts.
boost(X, 100, 'P1', 'e1', at(W1, 0))
boost(Y, 100, 'P1', 'e2', at(W1, 1))
boost(X, 100, 'P1', 'e1', at(W1, 2))
boost(X, 250, 'P2', 'e3', at(W1, 3))
boost(X, 250, 'P2', 'e3', at(W1, 4))
boost(Z, 50, 'V1', null, at(W1, 5))
boost(Z, 75, null, 'ghost', at(W1, 6))
boost(X, 300, 'A1', 's1', at(W1, 7))
boost(Y, 300, 'A2', 's2', at(W1, 8))
boost(BOT, 10, 'P1', 'e1', at(W1, 9))
boost(BOT, 10, 'P1', 'e2', at(W1, 10))
boost(BOT, 10, 'P2', 'e3', at(W1, 11))
boost(X, 400, 'U2', null, at(W1, 12)) // a show with no podcasts row: mid-table if it were allowed on
// W0 — the LIVE week: a mega boost that must top the live weekly board (and
// Xavier's live hours) while crediting NOBODY a week at #1.
boost(X, 999999, 'P2', 'e3', W0 + 3600)

/* ── the independent chart implementation ── rank sums over a corpus, tuple
 * tiebreak (score, boosters DESC, sats DESC, boosts DESC), competition ranks
 * shared only by rows equal on the whole tuple. Each row also carries its
 * component ranks and component-tie flags, for the triplet. */
function bruteChart(rows) {
  const rk = (vals, v) => 1 + vals.filter((x) => x > v).length
  const shared = (vals, v) => vals.filter((x) => x === v).length > 1
  const S = rows.map((r) => r.sats), B = rows.map((r) => r.boosts), K = rows.map((r) => r.boosters)
  const scored = rows.map((r) => ({
    ...r,
    rSats: rk(S, r.sats), tSats: shared(S, r.sats),
    rBoosts: rk(B, r.boosts), tBoosts: shared(B, r.boosts),
    rBoosters: rk(K, r.boosters), tBoosters: shared(K, r.boosters),
  })).map((r) => ({ ...r, score: r.rSats + r.rBoosts + r.rBoosters }))
  scored.sort((a, b) => a.score - b.score || b.boosters - a.boosters
    || b.sats - a.sats || b.boosts - a.boosts || (a.guid < b.guid ? -1 : 1))
  const tup = (r) => [r.score, r.boosters, r.sats, r.boosts].join('|')
  return scored.map((r, i) => {
    const firstIdx = scored.findIndex((x) => tup(x) === tup(r))
    return {
      ...r,
      rank: firstIdx === i ? i + 1 : firstIdx + 1,
      tied: scored.filter((x) => tup(x) === tup(r)).length > 1,
    }
  })
}
const lbl = (rank, tied) => `${tied ? 'T' : ''}${rank}`
// The component form wears the # — the detail tiles' chip notation, because
// these standings are not positions in the visible list.
const hlbl = (rank, tied) => `${tied ? 'T' : ''}#${rank}`
const triplet = (r) => `${hlbl(r.rSats, r.tSats)}/${hlbl(r.rBoosts, r.tBoosts)}/${hlbl(r.rBoosters, r.tBoosters)}`

/* One content category's corpus for [ws, we) out of LOG — the query's WHERE
 * clauses, re-derived rather than copied. */
function corpus(kind, ws, we) {
  const inWin = LOG.filter((b) => b.ts >= ws && b.ts < we)
  const isMusic = (b) => (b.podcast ? MEDIUM[b.podcast] === 'music' : false)
  let keyed
  // The show levels take a NAMED show only: TITLE has no entry for U1/U2.
  if (kind === 'shows') keyed = inWin.filter((b) => b.podcast && TITLE[b.podcast] && !isMusic(b)).map((b) => [b.podcast, b])
  else if (kind === 'albums') keyed = inWin.filter((b) => b.podcast && TITLE[b.podcast] && isMusic(b)).map((b) => [b.podcast, b])
  else if (kind === 'episodes') keyed = inWin.filter((b) => b.item && !isMusic(b)).map((b) => [b.item, b])
  else if (kind === 'songs') keyed = inWin.filter((b) => b.item && isMusic(b)).map((b) => [b.item, b])
  else keyed = inWin.filter((b) => b.podcast && PUBLISHER[b.podcast]).map((b) => [PUBLISHER[b.podcast], b])
  const agg = new Map()
  for (const [g, b] of keyed) {
    const a = agg.get(g) || { guid: g, sats: 0, boosts: 0, set: new Set() }
    a.sats += b.sats; a.boosts += 1; a.set.add(b.booster)
    agg.set(g, a)
  }
  return [...agg.values()].map((a) => ({ guid: a.guid, sats: a.sats, boosts: a.boosts, boosters: a.set.size }))
}

const COMPLETED = [[W4, W3], [W3, W2], [W2, W1], [W1, W0]]

/* Brute-force the chart runs (Billboard's columns' source, 2026-12-05):
 * chart every completed week from scratch and keep its Top 10, as
 * [guid, week bucket, rank] in week, rank, guid order. */
function runsBrute(kind, size = 10) {
  const out = []
  for (const [a, b] of COMPLETED) {
    const rows = bruteChart(corpus(kind, a, b)).filter((r) => r.rank <= size)
    rows.sort((x, y) => x.rank - y.rank || (x.guid < y.guid ? -1 : 1))
    for (const r of rows) out.push([r.guid, bucketOf(a), r.rank])
  }
  return out
}
const flatRuns = (runs) => Object.entries(runs.guids)
  .flatMap(([g, list]) => list.map(([w, rank]) => [g, w, rank]))
  .sort((x, y) => x[1] - y[1] || x[2] - y[2] || (x[0] < y[0] ? -1 : 1))

/* Brute-force one week's member hours: distinct (booster, episode) with a
 * usable duration, publishers out — the hours endpoint's corpus rules. */
function memberHours(ws, we) {
  const per = new Map()
  for (const b of LOG) {
    if (b.ts < ws || b.ts >= we || !b.item || b.booster === BOT || !DUR[b.item]) continue
    const s = per.get(b.booster) || new Set()
    s.add(b.item); per.set(b.booster, s)
  }
  return [...per.entries()]
    .map(([pk, items]) => ({ pk, secs: [...items].reduce((n, g) => n + DUR[g], 0), eps: items.size }))
    .sort((a, b) => b.secs - a.secs || a.eps - b.eps || (a.pk < b.pk ? -1 : 1))
}

function memberOnesTally() {
  const tally = new Map()
  for (const [a, b] of COMPLETED) {
    const rows = memberHours(a, b)
    if (!rows.length) continue
    const top = rows[0].secs
    for (const r of rows) if (r.secs === top) {
      const t = tally.get(r.pk) || { weeks: 0, last: 0 }
      t.weeks += 1; t.last = a
      tally.set(r.pk, t)
    }
  }
  return [...tally.entries()].sort((a, b) => b[1].weeks - a[1].weeks || b[1].last - a[1].last || (a[0] < b[0] ? -1 : 1))
}

/* ── the shim and the calls ── */
const stmt = (sql, args = null) => ({
  bind: (...a) => stmt(sql, a),
  all: async () => ({ results: db.prepare(sql).all(...(args || [])) }),
  first: async () => db.prepare(sql).get(...(args || [])) ?? null,
})
const env = { DB: { prepare: (sql) => stmt(sql) } }
const get = (path) => onRequestGet({
  request: new Request('https://ob.invalid' + path),
  env,
  params: { path: path.split('/').filter(Boolean).slice(1) },
})
const head = (path) => onRequestHead({
  request: new Request('https://ob.invalid' + path, { method: 'HEAD' }),
  env,
  params: { path: path.split('/').filter(Boolean).slice(1) },
})

function boardOf(html, key) {
  let m = html.indexOf(`data-cb-board="${key}"`)
  if (m < 0) m = html.indexOf(`data-hpw-board="${key}"`)
  assert.ok(m >= 0, `board ${key} present`)
  const end = html.indexOf('</section>', m)
  return html.slice(m, end)
}
const names = (frag) => [...frag.matchAll(/class="cb-name"[^>]*>([^<]*)</g)].map((x) => x[1])
const hpwNames = (frag) => [...frag.matchAll(/class="hpw-name"[^>]*>([^<]*)</g)].map((x) => x[1])
const positions = (frag) => [...frag.matchAll(/class="cb-pos">([^<]*)</g)].map((x) => x[1])
const figs = (frag) => [...frag.matchAll(/class="cb-fig">([^<]*)</g)].map((x) => x[1])
const triplets = (frag) => [...frag.matchAll(/class="cb-ranks"[^>]*>([^<]*)</g)].map((x) => x[1])
const hpwFigs = (frag) => [...frag.matchAll(/class="hpw-hours">([^<]*)</g)].map((x) => x[1])

const loc = (resp) => new URL(resp.headers.get('location')).pathname

console.log('\nRouting — /charts is the one weekly page (2026-11-22), an old view or dated URL 302s, the card frames stay:')
{
  /* The bare path renders charts.html (née index.html) through the asset
     binding, the way `/` did until the discovery homepage took the front
     door. The shim serves the real file so the marker pair is exercised. */
  const shell = readFileSync(new URL('../charts.html', import.meta.url), 'utf8')
  const envWithAssets = { ...env, ASSETS: { fetch: async () => new Response(shell, { status: 200, headers: { 'Content-Type': 'text/html' } }) } }
  const page = await onRequestGet({ request: new Request('https://ob.invalid/charts'), env: envWithAssets, params: { path: [] } })
  const pageHtml = await page.text()
  check('/charts answers 200 with the one weekly page: every board, no view (2026-11-22)', () => {
    assert.equal(page.status, 200)
    assert.ok(pageHtml.includes('FEED BAR CONTROLLER'), 'the inline controller is in the page')
    assert.ok(pageHtml.includes('<body data-page="charts" data-view="">'), 'routed, with no feed and no view')
    assert.ok(pageHtml.includes('<title>Weekly Charts — OnlyBoosts</title>'), 'titled')
    for (const id of ['podcasts', 'songs', 'artists', 'hpw']) assert.ok(pageHtml.includes(`id="${id}"`) && pageHtml.includes(`href="#${id}"`), `#${id} is a section with a jump link`)
    const head = pageHtml.slice(pageHtml.indexOf('data-page-head="charts"'), pageHtml.indexOf('</header>', pageHtml.indexOf('data-page-head="charts"')))
    assert.ok(head && !head.includes('aria-current'), 'no tab underlined: the jump links are not tabs')
    assert.ok(!pageHtml.includes('class="feed-panel is-active"'), 'no panel is active on a boards page')
  })
  for (const [view, to] of [['podcasts', '/charts#podcasts'], ['music', '/charts#songs'], ['hpw', '/charts#hpw']]) {
    const r = await onRequestGet({ request: new Request(`https://ob.invalid/charts/${view}`), env: envWithAssets, params: { path: [view] } })
    check(`the old /charts/${view} forwards to ${to}`, () => {
      assert.equal(r.status, 302)
      const u = new URL(r.headers.get('location'))
      assert.equal(u.pathname + u.hash, to)
    })
  }
  for (const p of [`/charts/${weekDateString(W1)}`, `/charts/${weekDateString(W1 + 2 * 86400)}`, '/charts/not-a-date', `/charts/${weekDateString(W1)}/card`, `/charts/${ONES_KEY}`]) {
    const r = await get(p)
    check(`${p} 302s to the weekly boards, whose pickers reach every week`, () => {
      assert.equal(r.status, 302)
      const u = new URL(r.headers.get('location'))
      assert.equal(u.pathname + u.hash, '/charts')
    })
  }
  const h = await onRequestHead({ request: new Request('https://ob.invalid/charts', { method: 'HEAD' }), env: envWithAssets, params: { path: [] } })
  check('HEAD mirrors GET with no body', async () => {
    assert.equal(h.status, 200)
    assert.equal(await h.text(), '')
  })
  const junkCard = await get(`/charts/${weekDateString(W1)}/card/episodes`)
  check('a card for a kind that has none is 404, not a redirect', () => assert.equal(junkCard.status, 404))
}

/* The W1 boards, read off the CARD FRAMES now that the page is gone — the
 * same brute-forced expectations the page was held to. */
console.log('\nThe W1 boards, on the cards:')
const cardOf = async (kind) => (await get(`/charts/${weekDateString(W1)}/card/${kind}`)).text()
const showsCard = await cardOf('shows')
const artistsCard = await cardOf('artists')
for (const [kind, html] of [['shows', showsCard], ['artists', artistsCard]]) {
  check(`${kind} weekly Top 10 matches the brute-forced chart, triplet included`, () => {
    const expect = bruteChart(corpus(kind, W1, W0))
    assert.deepEqual(names(html), expect.map((r) => TITLE[r.guid]))
    assert.deepEqual(positions(html), expect.map((r) => lbl(r.rank, r.tied)))
    assert.deepEqual(triplets(html), expect.map(triplet))
  })
}
console.log('\nThe /charts figure line (2026-11-29):')
{
  const cb = await import('../assets/js/chart-board.js')
  const row = { guid: 'g', title: 'A Show', boost_count: 19, total_sats: 65432, booster_count: 1, r_sats: 1, r_boosts: 2, r_boosters: 1, peers_sats: 1, peers_boosts: 2, peers_boosters: 1, rank: 1, tied: false, top_ep_guid: 'e', top_ep_title: 'Ep' }
  check('tightFigure: whole under 1,000, two figures under ten of a unit, whole units above', () => {
    const got = [0, 999, 1000, 1234, 9949, 9950, 15432, 123456, 999499, 999500, 1500000, 12345678].map(cb.tightFigure)
    assert.deepEqual(got, ['0', '999', '1k', '1.2k', '9.9k', '10k', '15k', '123k', '999k', '1M', '1.5M', '12M'])
  })
  check('figures: true adds the line in sats, boosts, boosters order, each iconed, the exact count in its tooltip', () => {
    const h = cb.weekRowHtml('shows', row, { figures: true })
    const line = h.slice(h.indexOf('<span class="cb-figs">'))
    assert.ok(h.includes('<span class="cb-stand"><span class="cb-ranks"'), 'the triplet heads the column')
    assert.deepEqual([...line.matchAll(/title="([^"]+)"/g)].map((m) => m[1]), ['65,432 sats', '19 boosts', '1 booster'])
    assert.deepEqual([...line.matchAll(/<\/svg>([^<]+)</g)].map((m) => m[1]), ['65k', '19', '1'])
    assert.equal((line.match(/class="rt-ico"/g) || []).length, 3)
  })
  check('without the flag the row is the triplet alone; the share card is the page\'s row (2026-12-05)', () => {
    const plain = cb.weekRowHtml('shows', row)
    assert.ok(!plain.includes('cb-figs') && !plain.includes('cb-stand'))
    assert.ok(showsCard.includes('cb-figs') && showsCard.includes('cb-stand'), 'the card carries the figure line')
    assert.ok(showsCard.includes('Top Episode: <a'), 'and the page\'s "Top Episode:" line, not the host credit')
  })
  check('charts-block.js and the share card ask for the figures and the columns; no one else does', () => {
    const want = /weekRowHtml\(kind, r, \{ figures: true, billboard: true \}\)/
    assert.ok(want.test(readFileSync(join(ROOT, 'assets/js/charts-block.js'), 'utf8')), 'the /charts boards')
    assert.ok(want.test(readFileSync(join(ROOT, 'functions/charts/[[path]].js'), 'utf8')), 'the week card')
    assert.ok(!/weekRowHtml\([^)]*figures/.test(readFileSync(join(ROOT, 'functions/_shared/year-page.js'), 'utf8')), '/charts/<year> prints none')
    assert.ok(!readFileSync(join(ROOT, 'assets/js/hpw-board.js'), 'utf8').includes('cb-figs'), 'the #40HPW boards print none')
  })
  check('the history columns (2026-12-05): last on chart, weeks on chart; no peak', () => {
    const base = { guid: 'g', title: 'A Show', rank: 2, tied: false, r_sats: 1, r_boosts: 2, r_boosters: 3 }
    const bb = (extra) => cb.weekRowHtml('shows', { ...base, ...extra }, { figures: true, billboard: true })
    const lastCell = (h) => h.match(/class="cb-bb-c cb-bb-last[^"]*" title="([^"]*)">(.*?)<\/span><span class="cb-bb-c cb-bb-wks/).slice(1)
    const text = (html) => html.replace(/<[^>]+>/g, '')
    const held = bb({ last_rank: 8, last_ago: 1, wks: 5, debut: false })
    assert.ok(held.includes('cb-row--bb'))
    assert.deepEqual([lastCell(held)[0], text(lastCell(held)[1])], ['Last on the chart last week, at #8', '#8 last week'])
    assert.ok(held.includes('<span class="cb-bb-big">#8</span> <span class="cb-bb-small">last week</span>'), 'the big figure over its caption')
    assert.ok(held.includes('data-u="wks on chart">5<'), 'weeks, plural')
    const back = bb({ last_rank: 4, last_ago: 3, wks: 6, debut: false })
    assert.deepEqual([lastCell(back)[0], text(lastCell(back)[1])], ['Last on the chart 3 weeks ago, at #4', '#4 3 weeks ago'], 'a return says where and when')
    const debut = bb({ last_rank: null, last_ago: null, wks: 1, debut: true })
    assert.equal(text(lastCell(debut)[1]), 'New this week')
    assert.ok(debut.includes('cb-bb-wks cb-bb-wks--first" title="Weeks on the chart" data-u="wk on chart">1<'), 'one week, singular, hidden on phones')
    assert.ok(!/peak|Peak|Back|Re-entry/.test(held + back + debut), 'no peak, no Back')
    // The phone's movement arrow, only against last week.
    assert.ok(held.includes('cb-move--up" title="Up 6 from #8 last week">▲6<'))
    assert.ok(bb({ last_rank: 1, last_ago: 1, wks: 4 }).includes('cb-move--down" title="Down 1 from #1 last week">▼1<'))
    assert.ok(bb({ last_rank: 2, last_ago: 1, wks: 4 }).includes('cb-move--same'))
    assert.ok(!back.includes('cb-move') && !debut.includes('cb-move'), 'no arrow without a last-week place')
    assert.ok(!bb({}).includes('cb-move'), 'no history, no arrow')
    assert.ok(!bb({}).includes('data-u') && text(lastCell(bb({}))[1]) === '–', 'no history: dashes')
    assert.ok(!cb.weekRowHtml('shows', { ...base, last_rank: 3, last_ago: 1, wks: 5 }).includes('cb-bb'), 'off unless asked')
    const head = cb.boardHtml({ title: 'T', sub: 's', rows: [held], empty: '', colhead: true, billboard: true })
    assert.ok(head.includes('cb-board--bb') && head.includes('cb-colhead--bb'))
    assert.deepEqual([...head.matchAll(/class="cb-bb-c[^"]*">([^<]+)</g)].map((m) => m[1]), ['last on chart', 'weeks on chart'])
  })
  check('the /charts head links the year in the nav\'s gold, star and New pill', () => {
    const page = readFileSync(join(ROOT, 'charts.html'), 'utf8')
    assert.ok(page.includes('<a class="nav-2026 page-head-2026" href="/charts/2026"><span class="nav-2026-star" aria-hidden="true">✦</span><span class="nav-2026-text">The Charts of 2026</span><span class="nav-2026-new">New</span></a>'))
    assert.ok(!page.includes('The Top 33 of 2026'))
    assert.ok(readFileSync(join(ROOT, 'assets/css/nav.css'), 'utf8').includes('.page-head-sub a.page-head-2026 {'))
  })
}
check('the column head says these are ranks, and links the formula', () => {
  assert.ok(showsCard.includes('rank in sats/boosts/boosters'))
  const head = showsCard.slice(showsCard.indexOf('cb-colhead'), showsCard.indexOf('<ol'))
  assert.ok(head.includes('href="/about#charts"'))
})
/* The history columns on the W1 card, brute-forced: every completed week up
 * to W1 ranked from scratch, a subject "on the chart" in a week it placed in
 * the Top 10. The card is the page's board (2026-12-05), columns included. */
const cells = (html) => html.split('<li class="cb-row').slice(1).map((li) => {
  const last = li.match(/class="cb-bb-c cb-bb-last[^"]*"[^>]*>(.*?)<\/span><span class="cb-bb-c cb-bb-wks/)
  const wks = li.match(/class="cb-bb-c cb-bb-wks[^"]*"[^>]*>([^<]*)</)
  return [last && last[1].replace(/<[^>]+>/g, ''), wks && wks[1]]
})
const seen = []
for (const [kind, html] of [['shows', showsCard], ['artists', artistsCard]]) {
  check(`${kind} card: last on chart and weeks on chart match a brute force over every week`, () => {
    assert.ok(html.includes('cb-board--bb') && html.includes('weeks on chart') && html.includes('last on chart'), 'the columns and their head')
    const weeks = COMPLETED.filter(([ws]) => ws <= W1).map(([ws, we]) => [ws, bruteChart(corpus(kind, ws, we))])
    const expect = bruteChart(corpus(kind, W1, W0)).map((r) => {
      const on = weeks.map(([ws, rows]) => [ws, rows.find((x) => x.guid === r.guid && x.rank <= 10)]).filter(([, x]) => x)
      const before = on.filter(([ws]) => ws < W1)
      if (!before.length) return ['New this week', '1']
      const [lastWs, lastRow] = before[before.length - 1]
      const ago = Math.round((W1 - lastWs) / (7 * 86400))
      return [`#${lastRow.rank} ${ago === 1 ? 'last week' : `${ago} weeks ago`}`, String(on.length)]
    })
    assert.deepEqual(cells(html), expect)
    seen.push(...expect.map(([last]) => (last.endsWith('last week') ? 'last week' : last.endsWith('ago') ? 'ago' : last)))
  })
}
// "N weeks ago" is not in the fixture's W1 boards (W3 is empty and nothing
// returns from W4 to W1's Top 10); chartHistory's and the row's unit checks
// above hold that case.
check('the fixture reaches a last-week cell and a New on the cards', () => {
  assert.ok(seen.includes('last week') && seen.includes('New this week'), JSON.stringify(seen))
})
check('the medium partition holds: no album on Shows, video counts as a show', () => {
  assert.ok(!showsCard.includes(TITLE.A1) && !showsCard.includes(TITLE.A2))
  assert.ok(showsCard.includes(TITLE.V1))
})
// Awaited outside `check`, which is synchronous: a rejected promise inside it
// would count as a pass.
const titleW2 = await weeklyChart(env, 'shows', W2, W1)
const titleW1 = await weeklyChart(env, 'shows', W1, W0)
const titleRuns = await chartRuns(env, 'shows', W0, 10)
check('the title rule holds: an untitled show is on no chart block, however it scores', () => {
  assert.ok(!showsCard.includes('Untitled show'), 'no "Untitled show" row on the live shows card')
  // W2: U1 outscores P2 there (score 3 against 4) and must still be absent.
  assert.ok(!titleW2.some((r) => r.guid === 'U1'), 'U1 (podcasts row, null title) is off the W2 board')
  assert.equal(titleW2[0].guid, 'P2', 'P2 keeps the W2 week U1 would have taken')
  assert.ok(!titleW1.some((r) => r.guid === 'U2'), 'U2 (no podcasts row) is off the W1 board')
  assert.ok(!('U1' in titleRuns.guids) && !('U2' in titleRuns.guids), 'no untitled show in the chart runs')
  // P1 takes W1 on the tiebreak (score 4 to P2's 5), so P2's #1 IS W2: the
  // week U1 would have held. Without the rule P2 is #2 there.
  assert.deepEqual(titleRuns.guids.P2.find(([w]) => w === bucketOf(W2)), [bucketOf(W2), 1], 'P2 holds W2, inherited from U1')
})

/* The chart runs behind Billboard's columns: every completed week's Top 10,
 * brute-forced, and the KV cache in front of them (2026-12-05). */
console.log('\nThe chart runs (Billboard\'s columns), and their KV cache:')
for (const kind of ['shows', 'artists', 'songs', 'albums']) {
  const runs = await chartRuns(env, kind, W0, 10)
  check(`${kind}: the runs are every completed week's Top 10, brute-forced`, () => {
    assert.deepEqual(flatRuns(runs), runsBrute(kind))
    assert.equal(runs.live, W0)
  })
}
{
  const top2 = await chartRuns(env, 'shows', W0, 2)
  check('the cut is the size asked for (the fixture\'s weeks are shorter than ten)', () => {
    assert.deepEqual(flatRuns(top2), runsBrute('shows', 2))
    assert.ok(runsBrute('shows', 2).length < runsBrute('shows').length, 'the cut bites')
  })
  const runs = await chartRuns(env, 'shows', W0, 10)
  check('the live week is never in the runs (the board\'s own rows supply it)', () => {
    assert.ok(!flatRuns(runs).some(([, w]) => w >= bucketOf(W0)))
  })
  const albums = await chartRuns(env, 'albums', W0, 10)
  check('a tie at #1 (W1 albums) puts both holders at 1', () => {
    assert.deepEqual(['A1', 'A2'].map((g) => albums.guids[g]?.find(([w]) => w === bucketOf(W1))?.[1]), [1, 1])
  })
  check('chartHistory: the week shown comes from the rows; a row off the chart in every week is absent', () => {
    const h = chartHistory({ guids: { g: [[bucketOf(W2), 4]] } }, W1, [{ guid: 'g', rank: 2 }, { guid: 'x', rank: 11 }, { guid: 'y', rank: 3 }])
    assert.deepEqual(h.get('g'), { last_rank: 4, last_ago: 1, wks: 2, debut: false })
    assert.ok(!h.has('x'), 'rank 11 is off the chart, and it has no past')
    assert.deepEqual(h.get('y'), { last_rank: null, last_ago: null, wks: 1, debut: true })
    const back = chartHistory({ guids: { g: [[bucketOf(W4), 1]] } }, W1, [{ guid: 'g', rank: 7 }])
    assert.deepEqual(back.get('g'), { last_rank: 1, last_ago: 3, wks: 2, debut: false }, 'off last week: where and when it was last on')
    const twice = chartHistory({ guids: { g: [[bucketOf(W4), 2], [bucketOf(W2), 9]] } }, W1, [{ guid: 'g', rank: 7 }])
    assert.deepEqual(twice.get('g'), { last_rank: 9, last_ago: 1, wks: 3, debut: false }, 'the MOST RECENT week before this one')
    const later = chartHistory({ guids: { g: [[bucketOf(W2), 5], [bucketOf(W1), 1]] } }, W2, [{ guid: 'g', rank: 5 }])
    assert.deepEqual(later.get('g'), { last_rank: null, last_ago: null, wks: 1, debut: true }, 'a past week reads as it stood then')
    const proto = chartHistory({ guids: JSON.parse('{"__proto__": [[1, 1]]}') }, W1, [{ guid: 'constructor', rank: 3 }])
    assert.deepEqual(proto.get('constructor'), { last_rank: null, last_ago: null, wks: 1, debut: true }, 'an inherited name is not a guid')
  })

  /* The KV path, on a stub that models Workers KV's get/put (type json,
   * expirationTtl) and a DB that counts the runs query. */
  const store = new Map()
  const puts = []
  const kv = {
    get: async (key, opts) => {
      const v = store.has(key) ? store.get(key) : null
      return v != null && (opts === 'json' || opts?.type === 'json') ? JSON.parse(v) : v
    },
    put: async (key, value, opts) => { puts.push([key, opts]); store.set(key, value) },
  }
  let runsQueries = 0
  const countingEnv = { DB: { prepare: (sql) => { if (/PARTITION BY wk/.test(sql)) runsQueries++; return env.DB.prepare(sql) } } }
  const pending = []
  const cache = { kv, waitUntil: (p) => pending.push(p) }
  const key = `chart-runs:v1:shows:10:${W0}`
  const first = await chartRuns(countingEnv, 'shows', W0, 10, cache)
  check('a cold cache computes once and stores the record under the live week, kept 8 days', () => {
    assert.equal(runsQueries, 1)
    assert.ok(store.has(key))
    assert.deepEqual(puts.find(([k]) => k === key)[1], { expirationTtl: 8 * 86400 })
    assert.deepEqual(flatRuns(first), runsBrute('shows'))
  })
  const second = await chartRuns(countingEnv, 'shows', W0, 10, cache)
  check('a warm cache answers with no query', () => {
    assert.equal(runsQueries, 1)
    assert.deepEqual(flatRuns(second), flatRuns(first))
  })
  store.set(key, JSON.stringify({ ...JSON.parse(store.get(key)), t: Math.floor(Date.now() / 1000) - 3601 }))
  const stale = await chartRuns(countingEnv, 'shows', W0, 10, cache)
  await Promise.all(pending)
  check('a record over an hour old is served, then refreshed in the background under a lock', () => {
    assert.deepEqual(flatRuns(stale), flatRuns(first))
    assert.equal(runsQueries, 2)
    assert.ok(store.has(`${key}:lock`))
    assert.ok(Math.floor(Date.now() / 1000) - JSON.parse(store.get(key)).t < 60)
  })
  await chartRuns(countingEnv, 'shows', W1, 10, cache)
  check('a new live week is a new record (the Monday rollover)', () => {
    assert.equal(runsQueries, 3)
    assert.ok(store.has(`chart-runs:v1:shows:10:${W1}`))
  })
  const broken = { kv: { get: async () => { throw new Error('kv down') }, put: async () => { throw new Error('kv down') } } }
  const fallback = await chartRuns(countingEnv, 'shows', W0, 10, broken)
  check('a failing KV costs the cache, never the columns', () => assert.deepEqual(flatRuns(fallback), runsBrute('shows')))
  const { weekBoard } = await import('../functions/api/v1/charts/[[path]].js')
  const plain = await weekBoard(env, { kind: 'shows', week: weekDateString(W1), history: true })
  const cached = await weekBoard(countingEnv, { kind: 'shows', week: weekDateString(W1), history: true, cache })
  check('a board read through the cache has the same columns as one computed fresh', () => {
    const cols = (b) => b.body.rows.map((r) => [r.guid, r.last_rank, r.last_ago, r.wks, r.debut])
    assert.deepEqual(cols(cached), cols(plain))
    assert.ok(cols(plain).some(([, , , wks]) => wks > 0))
  })

  /* The Monday rollover is SEEDED (the Coordinator's review, 2026-12-05):
   * a miss on the new live week's key builds from last week's record plus
   * the one week that just completed, never the corpus. W1's record (live =
   * W1) is in the store from the rollover check above; W0 is the new week. */
  const sqls = []
  const seedEnv = { DB: { prepare: (sql) => { if (/PARTITION BY wk/.test(sql)) sqls.push(sql); return env.DB.prepare(sql) } } }
  const prevKey = `chart-runs:v1:shows:10:${W1}`
  const prevT = JSON.parse(store.get(prevKey)).t - 7
  store.set(prevKey, JSON.stringify({ ...JSON.parse(store.get(prevKey)), t: prevT }))
  store.delete(key)
  const seeded = await chartRuns(seedEnv, 'shows', W0, 10, cache)
  check('the rollover seeds from last week\'s record: one one-week query, the same runs as the corpus', () => {
    assert.equal(sqls.length, 1)
    assert.ok(/created_at >= \?/.test(sqls[0]), 'the seed query is bounded below')
    assert.deepEqual(flatRuns(seeded), runsBrute('shows'))
    assert.ok(flatRuns(JSON.parse(store.get(prevKey))).length < flatRuns(seeded).length, 'the week that completed was added')
  })
  /* flatRuns sorts, so it cannot see the order INSIDE a guid's list, and
   * chartHistory reads the last entry as "last on chart". Compared list by
   * list against a fresh compute, on a guid charted both before and in the
   * seeded week (the Coordinator's mutation, 2026-12-05: prepend instead of
   * append passed 99/99). */
  const freshRuns = await chartRuns(env, 'shows', W0, 10)
  check('the seed keeps each guid\'s weeks in order, as a fresh compute does', () => {
    const both = Object.entries(seeded.guids).filter(([, l]) => l.some(([w]) => w === bucketOf(W1)) && l.some(([w]) => w < bucketOf(W1)))
    assert.ok(both.length > 0, 'the fixture has a guid on the chart before and in the seeded week')
    assert.deepEqual(seeded.guids, freshRuns.guids)
    const h = chartHistory(seeded, W0, [{ guid: both[0][0], rank: 1 }])
    assert.equal(h.get(both[0][0]).last_ago, 1, 'its last week on the chart is the seeded week')
  })
  check('the seed is stored under the new week with the OLD record\'s time, so the hourly full refresh still runs', () => {
    const rec = JSON.parse(store.get(key))
    assert.equal(rec.live, W0)
    assert.equal(rec.t, prevT)
    assert.deepEqual(flatRuns(rec), runsBrute('shows'))
  })
  for (const size of [2]) {
    const k2 = `chart-runs:v1:shows:${size}:`
    await chartRuns(seedEnv, 'shows', W1, size, cache)
    store.delete(k2 + W0)
    sqls.length = 0
    const cut = await chartRuns(seedEnv, 'shows', W0, size, cache)
    check(`a seeded record keeps the cut (Top ${size})`, () => {
      assert.ok(/created_at >= \?/.test(sqls[0]))
      assert.deepEqual(flatRuns(cut), runsBrute('shows', size))
    })
  }
  store.set(prevKey, JSON.stringify({ guids: 'not an object', t: 1 }))
  store.delete(key)
  sqls.length = 0
  const unseeded = await chartRuns(seedEnv, 'shows', W0, 10, cache)
  check('an unusable previous record computes the whole history, as before', () => {
    assert.equal(sqls.length, 1)
    assert.ok(!/created_at >= \?/.test(sqls[0]))
    assert.deepEqual(flatRuns(unseeded), runsBrute('shows'))
  })

  /* When the history cannot be had (the runs query fails), the board still
   * answers, uncached, and the card frame refuses rather than be photographed
   * with its columns dashed out. */
  const failEnv = { DB: { prepare: (sql) => { if (/PARTITION BY wk/.test(sql)) throw new Error('D1 down'); return env.DB.prepare(sql) } } }
  const warn = console.warn
  console.warn = () => {}
  const failed = await weekBoard(failEnv, { kind: 'shows', week: weekDateString(W1), history: true })
  const failedApi = await apiGet({ request: new Request(`https://ob.invalid/api/v1/charts/shows?week=${weekDateString(W1)}&history=1`), env: failEnv, params: { path: ['shows'] } })
  const failedCard = await onRequestGet({ request: new Request(`https://ob.invalid/charts/${weekDateString(W1)}/card/shows`), env: failEnv, params: { path: [weekDateString(W1), 'card', 'shows'] } })
  console.warn = warn
  const okBoard = await weekBoard(env, { kind: 'shows', week: weekDateString(W1), history: true })
  check('a failed history read keeps the board, says so, and is not cached', () => {
    assert.equal(failed.historyFailed, true)
    assert.equal(failed.cache, 0)
    assert.ok(failed.body.rows.length > 0 && failed.body.rows.every((r) => r.wks === undefined))
    assert.ok(!('historyFailed' in failed.body), 'the flag never reaches the JSON')
    assert.equal(failedApi.status, 200)
    assert.equal(failedApi.headers.get('cache-control'), 'public, max-age=0')
    assert.equal(okBoard.historyFailed, false)
  })
  check('⚠️ the week card frame answers 503 when its history fails, so the bot keeps its last good card', () => {
    assert.equal(failedCard.status, 503)
    assert.equal(failedCard.headers.get('cache-control'), 'no-store')
  })
}

console.log('\nWeeks at #1 (the members\' board, the one left):')
const onesOf = async (kind) => {
  const r = await apiGet({ request: new Request(`https://ob.invalid/api/v1/charts/${kind}/weeks-at-1`), env, params: { path: [kind, 'weeks-at-1'] } })
  return (await r.json()).rows
}
{
  const mem = await onesOf('members')
  check('members Weeks at #1 matches the brute-forced tally', () => {
    const expect = memberOnesTally()
    assert.deepEqual(mem.map((r) => r.pk), expect.map(([pk]) => pk))
    assert.deepEqual(mem.map((r) => Number(r.weeks)), expect.map(([, t]) => t.weeks))
  })
  check('the BOT is excluded, hours notwithstanding', () => assert.ok(!mem.some((r) => r.pk === BOT)))
  check('the live week credits no member — Xavier holds two weeks, not three', () => {
    assert.equal(memberOnesTally().find(([pk]) => pk === X)[1].weeks, 2) // W2 and W1; the W0 mega listen buys nothing yet
    assert.equal(mem.find((r) => r.pk === X).weeks, 2)
  })
}

console.log('\nModule level — the retired kinds still serve:')
{
  const w1 = W1, w0 = W0
  for (const kind of ['episodes', 'albums', 'songs']) {
    const rows = await weeklyChart(env, kind, w1, w0, 10)
    check(`${kind} weeklyChart matches brute force for W1`, () => {
      const expect = bruteChart(corpus(kind, w1, w0))
      assert.deepEqual(rows.map((r) => r.guid), expect.map((r) => r.guid))
      assert.deepEqual(rows.map((r) => lbl(r.rank, r.tied)), expect.map((r) => lbl(r.rank, r.tied)))
    })
  }
}

console.log('\nThe live and the empty week, on the cards:')
{
  const r = await get(`/charts/${weekDateString(W0)}/card/shows`)
  const liveHtml = await r.text()
  check('⚠️ the live week’s card is no-store (the bot photographs it right after the delta) and leads with the mega boost', () => {
    assert.equal(r.headers.get('cache-control'), 'no-store')
    assert.equal(names(liveHtml)[0], TITLE.P2)
    assert.match(liveHtml, /In progress\./)
  })
  const e = await get(`/charts/${weekDateString(W3)}/card/shows`)
  const eHtml = await e.text()
  check('an empty in-range week renders the empty line, no list, and is no-store like every card', () => {
    assert.equal(e.status, 200)
    assert.ok(eHtml.includes('No Nostr boosts that week.'))
    assert.ok(!eHtml.includes('data-card-list'))
    assert.equal(e.headers.get('cache-control'), 'no-store')
  })
}

// ── /api/v1/charts — the JSON behind the homepage boards and the card bot ───
console.log('\n/api/v1/charts:')
const api = async (path) => {
  const r = await apiGet({
    request: new Request('https://ob.invalid' + path), env,
    params: { path: path.replace(/\?.*$/, '').split('/').filter(Boolean).slice(3) },
  })
  return { status: r.status, body: r.status === 200 ? await r.json() : null, cache: r.headers.get('cache-control') }
}
{
  const live = await api('/api/v1/charts/shows')
  check('the live Shows week: the hours envelope fields, the brute-forced rows, 60s', () => {
    assert.equal(live.status, 200)
    assert.equal(live.body.week_start, W0); assert.equal(live.body.current_week, W0)
    assert.equal(live.body.is_current, true); assert.equal(live.body.first_week, W4)
    assert.equal(live.body.kind, 'shows')
    const expect = bruteChart(corpus('shows', W0, W0 + 8 * 86400))
    assert.deepEqual(live.body.rows.map((r) => r.guid), expect.map((r) => r.guid))
    assert.match(live.cache, /max-age=60/)
  })
  const past = await api(`/api/v1/charts/artists?week=${weekDateString(W1 + 3 * 86400)}`)
  check('⚠️ a mid-week `week=` resolves to its Monday (the bot steps back with it); a past week is 300s', () => {
    assert.equal(past.body.week_start, W1); assert.equal(past.body.is_current, false)
    const expect = bruteChart(corpus('artists', W1, W0))
    assert.deepEqual(past.body.rows.map((r) => r.guid), expect.map((r) => r.guid))
    assert.match(past.cache, /max-age=300/)
  })
  const fut = await api('/api/v1/charts/shows?week=2099-01-04')
  check('a future week is the live one, and says so', () => assert.equal(fut.body.week_start, W0))
  const hist = await api(`/api/v1/charts/shows?week=${weekDateString(W1)}&history=1`)
  const bare = await api(`/api/v1/charts/shows?week=${weekDateString(W1)}`)
  check('&history=1 adds last_rank / last_ago / wks / debut; without it the rows the bot hashes are untouched', () => {
    assert.ok(hist.body.rows.every((r) => 'wks' in r && 'last_rank' in r && 'last_ago' in r && 'debut' in r && !('peak' in r)))
    assert.ok(bare.body.rows.every((r) => !('wks' in r) && !('last_rank' in r)))
  })
  const m = await api('/api/v1/charts/members/weeks-at-1')
  check('⚠️ members weeks-at-1 never credits a publisher key', () => {
    assert.equal(m.status, 200)
    assert.ok(m.body.rows.length > 0)
    assert.ok(!m.body.rows.some((r) => r.pk === BOT))
    assert.ok(m.body.rows.every((r) => typeof r.weeks === 'number' && r.last_week_start < W0))
  })
  for (const p of ['/api/v1/charts/members', '/api/v1/charts/episodes', '/api/v1/charts/shows/ones', '/api/v1/charts', '/api/v1/charts/shows/weeks-at-1/x',
                   '/api/v1/charts/shows/weeks-at-1', '/api/v1/charts/artists/weeks-at-1', '/api/v1/charts/songs/weeks-at-1']) {
    const r = await api(p)
    check(`${p} is 404`, () => assert.equal(r.status, 404))
  }
}

// ── the card frames ──────────────────────────────────────────────────────────
console.log('\nThe card frames (/charts/<key>/card/<kind>):')
{
  const r = await get(`/charts/${weekDateString(W1)}/card/shows`)
  const card = await r.text()
  check('a week card: 200, noindex, the frame, the ready signal, the list marked for the clip guard', () => {
    assert.equal(r.status, 200)
    assert.equal(r.headers.get('x-robots-tag'), 'noindex')
    assert.match(card, /<html lang="en" data-card>/)
    assert.match(card, /width: 720px; height: 900px; overflow: hidden/)
    assert.match(card, /setAttribute\('data-card-ready', '1'\)/)
    assert.match(card, /<ol class="cb-list" data-card-list>/)
    assert.doesNotMatch(card, /NAV:START|nav-widget-boot|sw-register|data-theme|charts-page\.js/)
  })
  check('the week card carries the same rows the page does, and names the week', () => {
    const expect = bruteChart(corpus('shows', W1, W0))
    assert.deepEqual(names(card), expect.map((r) => TITLE[r.guid]))
    assert.deepEqual(triplets(card), expect.map(triplet))
    assert.ok(card.includes('Podcasts Top 10'))
    assert.doesNotMatch(card, /This Week/)
    assert.match(card, /<footer class="card-foot">onlyboosts\.social\/charts#podcasts<\/footer>/)
  })
  const liveCard = await (await get(`/charts/${weekDateString(W0)}/card/artists`)).text()
  check('the live week card says In progress and links the artists section', () => {
    assert.match(liveCard, /In progress\./)
    assert.match(liveCard, /onlyboosts\.social\/charts#artists/)
  })
  const wed = await get(`/charts/${weekDateString(W1 + 2 * 86400)}/card/artists`)
  check('a mid-week card 302s to the Monday, keeping /card/<kind>', () => {
    assert.equal(wed.status, 302)
    assert.equal(loc(wed), `/charts/${weekDateString(W1)}/card/artists`)
  })
  const fut = await get('/charts/2099-01-04/card/shows')
  check('a future week card 302s to the live one', () => assert.equal(loc(fut), `/charts/${weekDateString(W0)}/card/shows`))
  const mr = await get(`/charts/${ONES_KEY}/card/members`)
  const mem = await mr.text()
  check('the members weeks-at-1 card: hpw rows in a cb shell, no publisher, the members tab', () => {
    assert.equal(mr.status, 200)
    assert.match(mem, /<ol class="hpw-list" data-card-list>/)
    assert.ok(!mem.includes(WHO[BOT]))
    assert.ok(hpwNames(mem).length > 0)
    assert.match(mem, /onlyboosts\.social\/charts#hpw/)
  })
  // (`/charts/${ONES_KEY}` and `/charts/${ONES_KEY}/card` are not card frames
  // and 302 to the Shows feed with the rest of the old page's URLs — above.)
  for (const p of [`/charts/${weekDateString(W1)}/card/members`, `/charts/${weekDateString(W1)}/card/episodes`,
                   `/charts/${ONES_KEY}/card/episodes`, '/charts/1999-01-04/card/shows',
                   `/charts/${ONES_KEY}/card/shows`, `/charts/${ONES_KEY}/card/artists`, `/charts/${ONES_KEY}/card/songs`]) {
    const r = await get(p)
    check(`${p} is 404`, () => assert.equal(r.status, 404))
  }
  const h = await head(`/charts/${ONES_KEY}/card/members`)
  check('HEAD on a card mirrors GET', async () => { assert.equal(h.status, 200); assert.equal(await h.text(), '') })
}

// ── the image proxy ──────────────────────────────────────────────────────────
console.log('\n/api/og/charts/<name>.png, fetch stubbed:')
{
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
  let calls = []
  let upstream = () => new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } })
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => { calls.push(String(url)); return upstream() }
  globalThis.caches = { default: { match: async () => null, put: async () => {} } }
  const assets = { fetch: async () => new Response(new Uint8Array([9, 9, 9]), { status: 200 }) }
  const og = (name) => ogGet({ request: new Request(`https://ob.invalid/api/og/charts/${name}`), env: { ASSETS: assets }, params: { name } })
  const ok = ['shows-2025-08-18.png', 'artists-2025-08-18.png', 'songs-2025-08-18.png', 'members-weeks-at-1.png']
  const bad = ['members-2025-08-18.png', 'episodes-2025-08-18.png', 'shows.png', '2025-08-18.png', 'shows-weeks-at-1', 'shows-2025-13-40.png', '../shows-weeks-at-1.png', 'shows-weeks-at-1.png.png',
               'shows-weeks-at-1.png', 'artists-weeks-at-1.png', 'songs-weeks-at-1.png']
  check('the allowlist is the shapes the collector writes (the content Weeks at #1 retired 2026-12-05)', () => {
    for (const n of ok) assert.ok(NAME_RE.test(n), n)
    for (const n of bad) assert.ok(!NAME_RE.test(n) || n === 'shows-2025-13-40.png', n)
  })
  calls = []
  for (const n of bad) {
    const r = await og(n)
    check(`${n} is 404 and fetches nothing`, () => assert.equal(r.status, 404))
  }
  check('  (nothing was fetched for any of them)', () => assert.equal(calls.length, 0))
  const wed = await og('shows-2025-08-20.png')
  check('a non-Monday weekly name 302s to the Monday file', () => {
    assert.equal(wed.status, 302); assert.match(wed.headers.get('location'), /\/api\/og\/charts\/shows-2025-08-18\.png$/)
  })
  calls = []
  const good = await og('members-weeks-at-1.png')
  check('a real PNG passes through from charts/ in the collector\'s tree, marked card', async () => {
    assert.equal(good.status, 200); assert.equal(good.headers.get('x-ob-image'), 'card')
    assert.equal(calls[0], `${UPSTREAM_BASE}members-weeks-at-1.png`)
    assert.equal(new Uint8Array(await good.arrayBuffer()).length, PNG.length)
  })
  upstream = () => new Response('Please use a Nostr client to connect.', { status: 200, headers: { 'content-type': 'text/plain' } })
  const miss = await og('shows-2025-08-18.png')
  check('⚠️ the upstream\'s 200 text/plain for a missing file is the banner', () => assert.equal(miss.headers.get('x-ob-image'), 'fallback'))
  upstream = () => new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } })
  const h = await ogHead({ request: new Request('https://ob.invalid/api/og/charts/members-weeks-at-1.png', { method: 'HEAD' }), env: { ASSETS: assets }, params: { name: 'members-weeks-at-1.png' } })
  check('HEAD is routed', () => { assert.equal(h.status, 200); assert.equal(h.body, null) })
  globalThis.fetch = realFetch
}

// ── chart-board.js is two-sided (since 2026-09-03) ───────────────────────────
console.log('\nchart-board.js is two-sided:')
{
  const src = readFileSync(join(ROOT, 'assets/js/chart-board.js'), 'utf8')
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  check('no absolute /assets/js import; every sibling import is a stamped relative one', () => {
    assert.ok(!/from\s+['"]\/assets\//.test(code))
    for (const m of code.matchAll(/from\s+['"]([^'"]+)['"]/g)) assert.match(m[1], /^\.\/[\w-]+\.js\?v=ob-v\d+$/, m[1])
  })
  check('no Date.now(), no unpinned locale call, no DOM', () => {
    assert.ok(!/Date\.now\(/.test(code))
    assert.ok(!/toLocaleDateString\(\s*(undefined|\))/.test(code))
    assert.ok(!/\bdocument\.|\bwindow\./.test(code))
  })
}

console.log('\nThe live week\'s board from KV (2026-12-27): served at once, refreshed behind the reader:')
{
  const store = new Map()
  const puts = []
  const kv = {
    get: async (key, opts) => {
      const v = store.has(key) ? store.get(key) : null
      return v != null && (opts === 'json' || opts?.type === 'json') ? JSON.parse(v) : v
    },
    put: async (key, value, opts) => { puts.push([key, opts]); store.set(key, value) },
  }
  let reads = 0
  const countingEnv = { DB: { prepare: (sql) => { reads++; return env.DB.prepare(sql) } } }
  const pending = []
  const kvc = { kv, waitUntil: (p) => pending.push(p) }
  const live = pacificWeekStart(Math.floor(Date.now() / 1000))
  const ask = { kind: 'shows', week: null, limit: 10, history: false, cache: null }
  const key = boardKey('shows', 10, false, live)

  const cold = await liveBoard(countingEnv, ask, kvc)
  const coldReads = reads
  check('a cold key computes on the spot and keeps the answer under the live week, an hour at most', () => {
    assert.ok(coldReads > 0)
    assert.ok(store.has(key))
    assert.deepEqual(puts.find(([k]) => k === key)[1], { expirationTtl: 3600 })
    assert.equal(cold.body.week_start, live)
  })
  const warm = await liveBoard(countingEnv, ask, kvc)
  check('a copy under two minutes old answers with no D1 read, the same body', () => {
    assert.equal(reads, coldReads)
    assert.deepEqual(warm.body, cold.body)
    assert.equal(warm.cache, 60)
  })
  const was = JSON.parse(store.get(key))
  store.set(key, JSON.stringify({ ...was, t: was.t - 121, body: { ...was.body, rows: [] } }))
  const stale = await liveBoard(countingEnv, ask, kvc)
  check('an older copy is served as it is, before any D1 read', () => {
    assert.deepEqual(stale.body.rows, [])
    assert.equal(reads, coldReads, 'the reader waited on nothing')
  })
  await Promise.all(pending)
  check('then it is recomputed through waitUntil under a lock, and the next reader sees the new board', () => {
    assert.ok(reads > coldReads)
    assert.ok(store.has(`${key}:lock`))
    assert.deepEqual(JSON.parse(store.get(key)).body.rows, cold.body.rows)
  })
  store.set(key, JSON.stringify({ ...JSON.parse(store.get(key)), body: { ...cold.body, week_start: prevWeek(live), rows: [] } }))
  const rolled = await liveBoard(countingEnv, ask, kvc)
  check('a record for another week under the key is never served as this week\'s', () => {
    assert.equal(rolled.body.week_start, live)
    assert.deepEqual(rolled.body.rows, cold.body.rows)
  })
  const before = reads, putsBefore = puts.length
  const past = await liveBoard(countingEnv, { ...ask, week: weekDateString(prevWeek(live)) }, kvc)
  check('a past week is computed and kept by the edge alone, never in KV', () => {
    assert.ok(reads > before)
    assert.equal(puts.length, putsBefore)
    assert.equal(past.body.is_current, false)
  })
  const brokenKv = { kv: { get: async () => null, put: async () => {} }, waitUntil: null }
  const failing = { DB: { prepare: (sql) => (/PARTITION BY wk/.test(sql) ? { bind: () => ({ all: async () => { throw new Error('d1 down') }, first: async () => { throw new Error('d1 down') } }), all: async () => { throw new Error('d1 down') } } : env.DB.prepare(sql)) } }
  const seen = []
  brokenKv.kv.put = async (k) => { seen.push(k) }
  const quietWarn = console.warn; console.warn = () => {}
  const hf = await liveBoard(failing, { ...ask, history: true, cache: { kv: null } }, brokenKv)
  console.warn = quietWarn
  check('an answer whose history columns failed is never kept', () => {
    assert.ok(cold.body.rows.length > 0, 'the fixture has a live week to fail on')
    assert.equal(hf.historyFailed, true)
    assert.ok(!seen.some((k) => k.startsWith('chart-board:')))
  })
  const nokv = await liveBoard(countingEnv, ask, { kv: null })
  check('with no KV it computes per call, as before', () => assert.deepEqual(nokv.body.rows, cold.body.rows))
  check('the API answers through liveBoard with the KV the page has', () => {
    const src = readFileSync(join(ROOT, 'functions/api/v1/charts/[[path]].js'), 'utf8')
    assert.ok(/await liveBoard\(env, ask, kvCache\)/.test(src))
  })
}

console.log('\nThe #40HPW boards and Weeks at #1 the same way (2026-12-27):')
{
  const store = new Map()
  const kv = {
    get: async (key, opts) => { const v = store.has(key) ? store.get(key) : null; return v != null && (opts === 'json' || opts?.type === 'json') ? JSON.parse(v) : v },
    put: async (key, value) => { store.set(key, value) },
  }
  let reads = 0
  const countingEnv = { DB: { prepare: (sql) => { reads++; return env.DB.prepare(sql) } } }
  const pending = []
  const kvc = { kv, waitUntil: (p) => pending.push(p) }
  const live = pacificWeekStart(Math.floor(Date.now() / 1000))
  for (const [name, call, key, list] of [
    ['this week\'s #40HPW board', () => liveHours(countingEnv, { range: 'week', week: null, limit: 10 }, kvc), hoursKey('week', 10, live), 'members'],
    ['Proof of #40HPW', () => liveHours(countingEnv, { range: 'all', week: null, limit: 10 }, kvc), hoursKey('all', 10, live), 'members'],
    ['Weeks at #1', () => liveOnes(countingEnv, { kind: 'members', limit: 10 }, kvc), onesKey('members', 10, live), 'rows'],
  ]) {
    reads = 0
    const cold = await call()
    const coldReads = reads
    const warm = await call()
    check(`${name}: kept under the live week, and a second reader is answered with no D1 read`, () => {
      assert.ok(coldReads > 0 && store.has(key))
      assert.equal(reads, coldReads)
      assert.deepEqual(warm.body, cold.body)
    })
    const rec = JSON.parse(store.get(key))
    store.set(key, JSON.stringify({ ...rec, t: rec.t - 7200, body: { ...rec.body, [list]: [] } }))
    const stale = await call()
    const staleReads = reads
    await Promise.all(pending.splice(0))
    check(`${name}: an old copy is served first, then recomputed behind the reader`, () => {
      assert.deepEqual(stale.body[list], [])
      assert.equal(staleReads, coldReads)
      assert.ok(reads > coldReads)
      assert.deepEqual(JSON.parse(store.get(key)).body[list], cold.body[list])
    })
  }
  reads = 0
  const n = store.size
  await liveHours(countingEnv, { range: 'week', week: weekDateString(prevWeek(live)), limit: 10 }, kvc)
  check('a past #40HPW week is never kept in KV', () => { assert.ok(reads > 0); assert.equal(store.size, n) })
  check('the hours endpoint and Weeks at #1 answer through the KV the page has', () => {
    assert.ok(/await liveHours\(env, \{ range, week, limit \}, chartCacheOf\(\{ env, waitUntil \}\)\)/.test(readFileSync(join(ROOT, 'functions/api/v1/members/hours.js'), 'utf8')))
    assert.ok(/await liveOnes\(env, \{ kind: segs\[0\], limit \}, chartCacheOf\(\{ env, waitUntil \}\)\)/.test(readFileSync(join(ROOT, 'functions/api/v1/charts/[[path]].js'), 'utf8')))
  })
}

console.log(`\n${failed ? `${failed} FAILED, ` : ''}${passed} passed`)

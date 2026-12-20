/**
 * The precomputed windows (2026-12-18): a 1w/1m/1y page of /api/v1/podcasts
 * and /api/v1/episodes reads `podcast_windows` / `episode_windows` instead of
 * GROUPing every boost in the window, and must answer exactly what the live
 * GROUP BY answers.
 *
 * Over a node:sqlite build of the real schema.sql, one fixture, every sort
 * (chart included), both sides of the medium partition, the language filter,
 * the publisher filter, q= search and paging, each range: the same params run
 * once down the window branch (readParams' own `window`) and once down the
 * live branch (`window: null`, the branch an explicit `since` takes), and the
 * two answers must be identical, record for record. The windows are filled by
 * fill-windows.mjs from the live definition at one instant, as the collector
 * fills them at its tick.
 *
 * ⚠️ IT ALSO PROVES WHICH BRANCH RAN. Two identical answers prove nothing if
 * both calls took the same path, so every call records the SQL it prepared:
 * the window call must read the table and never the boosts, and the live call
 * the reverse. And the cases the window must NOT serve (follows, an explicit
 * `since`, an episode list scoped to one `podcast`) are held to the live path.
 *
 * The fixture carries what makes the definition subtle: a boost split between
 * song and host (boost_credits), an episode boosted under two show guids (the
 * group's MIN), an un-enriched episode (no episodes row, its show from the
 * boosts), a NULL-medium show (filed under Shows), a NULL-language show, a
 * second language, a music publisher, and boosts placed inside 1w, inside 1m
 * only, inside 1y only and outside every window.
 *
 * Run: node scripts/test-windows.mjs
 */
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { fillWindows } from './fill-windows.mjs'
import { readParams as podcastParams, globalPodcasts } from '../functions/api/v1/podcasts.js'
import { readParams as episodeParams, globalEpisodes } from '../functions/api/v1/episodes.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

let passed = 0, failed = 0
async function check(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) }
  catch (err) { failed++; console.error(`  ✗ ${name}\n      ${err.message}`); process.exitCode = 1 }
}
function assert(cond, msg) { if (!cond) throw new Error(msg) }

// ── The fixture ─────────────────────────────────────────────────────────────
const db = new DatabaseSync(':memory:')
db.exec(readFileSync(join(ROOT, 'bots/global-boost-scan/d1/schema.sql'), 'utf8'))

const NOW = Math.floor(Date.now() / 1000)
const AGE = { w: NOW - 2 * 86400, m: NOW - 20 * 86400, y: NOW - 200 * 86400, old: NOW - 500 * 86400 }
const pk = (n) => n.toString(16).padStart(64, '0')

const SHOWS = [
  // guid, title, medium, language, publisher
  ['p1', 'Alpha Podcast', 'podcast', 'en', null],
  ['p2', 'Bravo Podcast', 'podcast', 'de', null],
  ['p3', 'Charlie Unknown', null, null, null],
  ['p4', 'Delta Video', 'video', 'en', null],
  ['m1', 'Echo Album', 'music', 'en', 'pub1'],
  ['m2', 'Foxtrot Album', 'music', 'en', 'pub1'],
  ['m3', 'Golf Album', 'music', 'es', 'pub2'],
]
const insShow = db.prepare('INSERT INTO podcasts(podcast_guid,title,medium,language,publisher_guid,feed_url,author) VALUES(?,?,?,?,?,?,?)')
const insShowFts = db.prepare('INSERT INTO podcasts_fts(podcast_guid,title,author) VALUES(?,?,?)')
for (const [g, t, m, l, pub] of SHOWS) {
  insShow.run(g, t, m, l, pub, `https://feeds.invalid/${g}.xml`, 'Some Author')
  insShowFts.run(g, t, 'Some Author')
}
db.prepare("INSERT INTO publishers(publisher_guid,title) VALUES('pub1','Pub One'),('pub2','Pub Two')").run()

// Episodes: e-x2 is boosted under two show guids (p1 and p2) and has NO
// episodes row, so its show is the group's MIN; e-un is un-enriched too.
const EPS = [
  ['e-p1a', 'p1', 'Alpha One'], ['e-p1b', 'p1', 'Alpha Two'], ['e-p2a', 'p2', 'Bravo One'],
  ['e-p3a', 'p3', 'Charlie One'], ['e-p4a', 'p4', 'Delta One'],
  ['e-m1a', 'm1', 'Echo Song'], ['e-m1b', 'm1', 'Echo Song Two'], ['e-m2a', 'm2', 'Foxtrot Song'], ['e-m3a', 'm3', 'Golf Song'],
]
const insEp = db.prepare('INSERT INTO episodes(item_guid,podcast_guid,title) VALUES(?,?,?)')
const insEpFts = db.prepare('INSERT INTO episodes_fts(item_guid,title,show) VALUES(?,?,?)')
for (const [i, g, t] of EPS) {
  insEp.run(i, g, t)
  insEpFts.run(i, t, SHOWS.find((s) => s[0] === g)[1])
}
insEpFts.run('e-x2', 'Crossover Episode', 'Alpha Podcast')

const insBoost = db.prepare('INSERT INTO boosts(event_id,booster_pubkey,created_at,sats,podcast_guid,item_guid) VALUES(?,?,?,?,?,?)')
const insCredit = db.prepare('INSERT INTO boost_credits(event_id,role,podcast_guid,item_guid,sats,pct,method) VALUES(?,?,?,?,?,?,?)')
let seq = 0
const eid = () => (++seq).toString(16).padStart(64, 'e')
function boost(booster, sats, show, item, ts) {
  const id = eid()
  insBoost.run(id, pk(booster), ts, sats, show, item)
  return id
}
// A spread engineered for ties and re-rankings across the windows: the same
// sats on two shows in one window, an order that flips between 1w and 1y.
const plan = [
  // booster, sats, show, item, age
  [1, 500, 'p1', 'e-p1a', 'w'], [2, 500, 'p2', 'e-p2a', 'w'], [3, 200, 'p1', 'e-p1b', 'w'],
  [4, 1000, 'p2', 'e-p2a', 'm'], [5, 50, 'p3', 'e-p3a', 'w'], [6, 50, 'p4', 'e-p4a', 'w'],
  [7, 3000, 'p3', 'e-p3a', 'y'], [8, 9000, 'p4', 'e-p4a', 'old'],
  [1, 100, 'p1', 'e-x2', 'w'], [2, 100, 'p2', 'e-x2', 'm'],
  [9, 70, 'p1', 'e-un', 'y'],
  [1, 300, 'm1', 'e-m1a', 'w'], [2, 300, 'm2', 'e-m2a', 'w'], [3, 300, 'm1', 'e-m1b', 'm'],
  [4, 800, 'm3', 'e-m3a', 'y'], [5, 21, 'm2', 'e-m2a', 'old'],
  [6, 33, 'm1', 'e-m1a', 'm'], [6, 33, 'm1', 'e-m1a', 'm'], [7, 10, null, 'e-orphan', 'w'],
]
for (const [b, s, g, i, a] of plan) boost(b, s, g, i, AGE[a])
// A song boost during a show (value-time split): credited 900 to the song's
// album and 100 to the host, the boosts row naming the host.
{
  const id = boost(10, 1000, 'p1', 'e-p1a', AGE.w)
  insCredit.run(id, 'track', 'm1', 'e-m1a', 900, 90, 'rss')
  insCredit.run(id, 'host', 'p1', 'e-p1a', 100, 90, 'rss')
}
// The same, percentage unknown, in 1m only.
{
  const id = boost(11, 400, 'm2', 'e-m2a', AGE.m)
  insCredit.run(id, 'track', 'm2', 'e-m2a', 400, null, 'medium')
  insCredit.run(id, 'host', 'p2', 'e-p2a', 0, null, 'medium')
}
fillWindows(db, NOW)

// ── A D1 shim that records what it was asked ────────────────────────────────
let asked = []
const env = {
  DB: {
    prepare(sql) {
      asked.push(sql)
      return {
        bind: (...args) => ({
          all: async () => ({ results: db.prepare(sql).all(...args) }),
          first: async () => db.prepare(sql).get(...args) ?? null,
        }),
        all: async () => ({ results: db.prepare(sql).all() }),
      }
    },
  },
}
async function run(fn, p) {
  asked = []
  const out = await fn(env, p)
  return { out, sql: asked.join('\n') }
}
const readsWindow = (sql, table) => sql.includes(table)
const readsBoosts = (sql) => /FROM boosts\b|FROM boost_credits\b/.test(sql)

const SORTS = ['chart', 'sats', 'boosts', 'boosters', 'latest']
const RANGES = ['1w', '1m', '1y']
const SIDES = ['not_medium=music', 'medium=music', '']
const EXTRAS = ['', 'lang=en', 'lang=unknown', 'q=alpha', 'limit=2&offset=1', 'limit=2&offset=2']

const url = (path, qs) => new URL(`https://ob.invalid${path}?${qs.filter(Boolean).join('&')}`)

console.log('test-windows')

await check('every podcasts page over a range reads podcast_windows and answers what the live GROUP BY answers', async () => {
  let n = 0
  for (const range of RANGES) for (const sort of SORTS) for (const side of SIDES) for (const extra of EXTRAS) {
    const p = podcastParams(url('/api/v1/podcasts', [`range=${range}`, `sort=${sort}`, side, extra]))
    assert(!p.error, p.error)
    assert(p.window === range, `readParams gave window ${p.window} for range ${range}`)
    const w = await run(globalPodcasts, p)
    const l = await run(globalPodcasts, { ...p, window: null })
    assert(readsWindow(w.sql, 'podcast_windows') && !readsBoosts(w.sql), `${range} ${sort} ${side} ${extra}: the window call did not read the table alone`)
    assert(!readsWindow(l.sql, 'podcast_windows') && readsBoosts(l.sql), `${range} ${sort} ${side} ${extra}: the live call read the window`)
    const a = JSON.stringify(w.out), b = JSON.stringify(l.out)
    assert(a === b, `${range} ${sort} ${side} ${extra}:\n        window ${a}\n        live   ${b}`)
    n++
  }
  assert(n === RANGES.length * SORTS.length * SIDES.length * EXTRAS.length, 'not every case ran')
})

await check('the publisher filter (an artist\'s declaring shows) agrees too', async () => {
  for (const range of RANGES) for (const sort of SORTS) {
    const p = podcastParams(url('/api/v1/podcasts', [`range=${range}`, `sort=${sort}`, 'medium=music', 'publisher=pub1']))
    const w = await run(globalPodcasts, p)
    const l = await run(globalPodcasts, { ...p, window: null })
    assert(JSON.stringify(w.out) === JSON.stringify(l.out), `${range} ${sort}: publisher pages differ`)
    assert(w.out.podcasts.every((r) => ['m1', 'm2'].includes(r.guid)), 'a show outside the publisher leaked in')
  }
})

await check('every podcasts row names its publisher, on every path, null where the index has none (2026-12-20, OnlyBoosts Radio)', async () => {
  const want = Object.fromEntries(SHOWS.map(([g, , , , pub]) => [g, pub]))
  const since = NOW - 400 * 86400
  const paths = {
    all: podcastParams(url('/api/v1/podcasts', ['range=all', 'sort=chart'])),
    allSats: podcastParams(url('/api/v1/podcasts', ['range=all', 'sort=sats'])),
    window: podcastParams(url('/api/v1/podcasts', ['range=1y', 'sort=chart'])),
    since: podcastParams(url('/api/v1/podcasts', ['range=1y', `since=${since}`])),
    follows: { ...podcastParams(url('/api/v1/podcasts', ['range=all'])), followsIn: SHOWS.map((_, i) => `'${pk(i + 1)}'`).join(',') },
    search: podcastParams(url('/api/v1/podcasts', ['range=all', 'sort=sats', 'q=album'])),
  }
  for (const [name, p] of Object.entries(paths)) {
    const r = await globalPodcasts(env, p)
    assert(r.podcasts.length > 0, `${name}: no rows to check`)
    for (const row of r.podcasts) {
      assert('publisher' in row, `${name}: ${row.guid} has no publisher key`)
      assert(row.publisher === (want[row.guid] ?? null), `${name}: ${row.guid} publisher ${row.publisher}, want ${want[row.guid] ?? null}`)
    }
  }
  const all = await globalPodcasts(env, paths.all)
  assert(all.podcasts.some((r) => r.publisher === null) && all.podcasts.some((r) => r.publisher === 'pub1'), 'the fixture lists both a null and a known publisher')
})

await check('every episodes page over a range reads episode_windows and answers what the live GROUP BY answers', async () => {
  let n = 0
  for (const range of RANGES) for (const sort of SORTS) for (const side of SIDES) for (const extra of [...EXTRAS, 'q=crossover']) {
    const p = episodeParams(url('/api/v1/episodes', [`range=${range}`, `sort=${sort}`, side, extra]))
    assert(!p.error, p.error)
    const w = await run(globalEpisodes, p)
    const l = await run(globalEpisodes, { ...p, window: null })
    assert(readsWindow(w.sql, 'episode_windows') && !readsBoosts(w.sql), `${range} ${sort} ${side} ${extra}: the window call did not read the table alone`)
    assert(!readsWindow(l.sql, 'episode_windows') && readsBoosts(l.sql), `${range} ${sort} ${side} ${extra}: the live call read the window`)
    const a = JSON.stringify(w.out), b = JSON.stringify(l.out)
    assert(a === b, `${range} ${sort} ${side} ${extra}:\n        window ${a}\n        live   ${b}`)
    n++
  }
  assert(n > 0, 'no case ran')
})

await check('the fixture exercises what it claims (a split, a crossover, an un-enriched episode, re-ranking)', async () => {
  const week = await globalEpisodes(env, episodeParams(url('/api/v1/episodes', ['range=1w', 'sort=sats'])))
  const x2 = week.episodes.find((e) => e.guid === 'e-x2' || e.item_guid === 'e-x2')
  assert(x2, 'the crossover episode is missing from 1w')
  const year = await globalPodcasts(env, podcastParams(url('/api/v1/podcasts', ['range=1y', 'sort=sats', 'not_medium=music'])))
  const wk = await globalPodcasts(env, podcastParams(url('/api/v1/podcasts', ['range=1w', 'sort=sats', 'not_medium=music'])))
  assert(year.podcasts[0].guid !== wk.podcasts[0].guid, `1w and 1y lead with the same show (${wk.podcasts[0].guid}); the fixture no longer re-ranks`)
  assert(!wk.podcasts.some((r) => r.guid === 'p4' && r.sats > 1000), 'a boost outside every window was counted')
  const albums = await globalPodcasts(env, podcastParams(url('/api/v1/podcasts', ['range=1w', 'sort=sats', 'medium=music'])))
  const m1 = albums.podcasts.find((r) => r.guid === 'm1')
  assert(m1 && m1.sats === 300 + 900, `the split's song credit is not on the album's week (m1 ${m1 && m1.sats})`)
})

await check('an explicit since, a follow set and a one-show episode list stay live', async () => {
  const since = NOW - 10 * 86400
  const ps = podcastParams(url('/api/v1/podcasts', ['range=1w', `since=${since}`]))
  assert(ps.window === null, 'an explicit since chose a window')
  const s1 = await run(globalPodcasts, ps)
  assert(!readsWindow(s1.sql, 'podcast_windows'), 'an explicit since read the window')

  const pf = { ...podcastParams(url('/api/v1/podcasts', ['range=1w'])), followsIn: `'${pk(1)}'` }
  const f1 = await run(globalPodcasts, pf)
  assert(!readsWindow(f1.sql, 'podcast_windows'), 'a follow set read the window')

  const pe = episodeParams(url('/api/v1/episodes', ['range=1m', 'podcast=p1']))
  const e1 = await run(globalEpisodes, pe)
  assert(!readsWindow(e1.sql, 'episode_windows'), 'a one-show episode list read the window')
  const ee = episodeParams(url('/api/v1/episodes', ['range=1m', `since=${since}`]))
  const e2 = await run(globalEpisodes, ee)
  assert(!readsWindow(e2.sql, 'episode_windows'), 'an episodes since read the window')
})

await check('all time is untouched: no window, no GROUP BY', async () => {
  const p = podcastParams(url('/api/v1/podcasts', ['range=all', 'sort=chart']))
  assert(p.window === null, 'all time chose a window')
  const r = await run(globalPodcasts, p)
  assert(!readsWindow(r.sql, 'podcast_windows') && !readsBoosts(r.sql), 'the all-time page changed path')
  const e = episodeParams(url('/api/v1/episodes', ['range=all']))
  const re = await run(globalEpisodes, e)
  assert(!readsWindow(re.sql, 'episode_windows') && !readsBoosts(re.sql), 'the all-time episodes page changed path')
})

console.log(`\n${passed} passed, ${failed} failed`)

#!/usr/bin/env node
/**
 * Playlists (Reed, 2026-12-18 and 2026-12-19; docs/playlists.md): the registry,
 * the figures, the Playlists chart (round two: "treat each playlist as an
 * album"), the drawer, the album-shaped page with its sections, the rail,
 * /booster's section, the redirects, run through the SHIPPED Functions over a
 * node:sqlite build of the real schema.sql.
 *
 * ⚠️ THE FIGURES AND THE ORDERS ARE CHECKED AGAINST A BRUTE FORCE, not against
 * numbers written by hand: every playlist's songs, every credited boost on
 * them, counted in plain JavaScript per range, and the chart rule restated
 * independently of rank.js (score = the three competition ranks summed, then
 * boosters, sats, boosts, guid), compared with what the endpoint answers.
 *
 * ⚠️ EVERY DECOY HAS A JOB: a song listed twice (counts once), a split boost
 * (counted through boost_credits, at the song's share), a gone playlist (never
 * listed), an excluded one, a playlist with an owner key (the /booster
 * section), hostile feed text (a title, a section label, a javascript:
 * source feed and image), positions that skip (the keyset pages), sections
 * that run across a page boundary, an excluded show's song, boosts inside 1w,
 * inside 1m only and older than a month, a NULL language, and a D1 from
 * before the collector's round two (no playlist_windows, no section or
 * channel columns), which must answer honestly rather than approximately.
 *
 * Run: node scripts/test-playlists.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { fillWindows } from './fill-windows.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8')

const shared = await import('../functions/_shared/playlists.js')
const chart = await import('../functions/_shared/playlist-chart.js')
const rowMod = await import('../assets/js/playlist-row.js')
const cardMod = await import('../assets/js/playlist-card.js')
const resultRow = await import('../assets/js/result-row.js')
const valueBlock = await import('../assets/js/value-block.js')
const boostList = await import('../assets/js/boost-list.js')
const podcastsApi = await import('../functions/api/v1/podcasts.js')
const resolveApi = await import('../functions/api/v1/favorites/resolve.js')
const favButton = await import('../assets/js/favorite-button.js')
const listApi = await import('../functions/api/v1/playlists.js')
const oneApi = await import('../functions/api/v1/playlists/[guid].js')
const oldPage = await import('../functions/playlists.js')
const onePage = await import('../functions/playlist/[guid].js')
const musicPage = await import('../functions/music/[[path]].js')
const showPage = await import('../functions/show/[guid].js')
const boosterPage = await import('../functions/booster/[npub].js')
const home = await import('../functions/index.js')

let passed = 0, failed = 0
async function check(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) }
  catch (err) { failed++; console.error(`  ✗ ${name}\n      ${err.stack || err.message}`); process.exitCode = 1 }
}

// No upstream is reached from here (Podcast Index, relays, anything).
globalThis.fetch = async () => new Response('', { status: 503 })

// ── The fixture ─────────────────────────────────────────────────────────────

const SCHEMA = read('bots/global-boost-scan/d1/schema.sql')
// schema.sql carries boosts.as_signed_guid and playlists.in_pi since OB-back's
// round three reached main; the default D1 here is the one from before it
// (each case adds them back by flag), so their definitions come out of the
// text. Fails loudly if the schema's wording moves.
const SCHEMA_BEFORE_ROUND3 = (() => {
  const out = SCHEMA
    .replace(/,(\s*--[^\n]*\n)*\s*as_signed_guid TEXT\s*\n\);/, '\n);')
    .replace(/\n\s*in_pi\s+INTEGER,/, '')
  if (/^\s*(as_signed_guid\s+TEXT|in_pi\s+INTEGER)/m.test(out)) throw new Error('schema.sql moved: update SCHEMA_BEFORE_ROUND3')
  return out
})()
const NOW = Math.floor(Date.now() / 1000)
const DAY = 86400
const T = { week: NOW - 2 * DAY, month: NOW - 20 * DAY, year: NOW - 200 * DAY }

// Reed's key, a known npub/hex pair (the footer's link).
const REED_HEX = '32092ec1a258c9f2c11a9a5bb53b127ca20941f1803dd7f6715050ff8e9fd13a'
const REED_NPUB = 'npub1xgyjasdztryl9sg6nfdm2wcj0j3qjs03sq7a0an32pg0lr5l6yaqxhgu7s'
const pk = (n) => n.toString(16).padStart(64, '0')

const SOURCES_JSON = read('playlists.json')
// ⚠️ ONE EXCLUDES FILE FOR EVERY ENV: excludedGuids (_shared/podcast-index.js)
// keeps the first answer for five minutes, module-wide, as production does.
const EXCLUDES = { shows: [{ guid: 'alb-ex', reason: 'test' }, { guid: 'pl-excl', reason: 'test' }], episodes: [] }
const HOSTILE = '<img src=x onerror=alert(1)>'

/* `tables: false` is a D1 before the collector's first playlist sync;
   `round2: false` one before OB-back's round two (no playlist_windows, no
   section or channel columns). */
function makeDb({ tables = true, round2 = true, asSigned = false, inPi = false } = {}) {
  const db = new DatabaseSync(':memory:')
  db.exec(SCHEMA_BEFORE_ROUND3)
  if (!tables) { db.exec('DROP TABLE IF EXISTS playlist_windows; DROP TABLE playlist_items; DROP TABLE playlists;'); return db }
  // Albums and songs we hold.
  const show = db.prepare(`INSERT INTO podcasts(podcast_guid,title,image,feed_url,medium,author,boost_count,total_sats,booster_count) VALUES(?,?,?,?,?,?,?,?,?)`)
  show.run('alb-a', 'Album A', 'https://img.example/a.jpg', 'https://feed.example/a.xml', 'music', 'Artist A', 0, 0, 0)
  show.run('alb-b', 'Album B', 'https://img.example/b.jpg', 'https://feed.example/b.xml', 'music', 'Artist B', 0, 0, 0)
  show.run('alb-w', 'Album W', null, 'https://feed.example/w.xml', 'music', 'Artist W', 0, 0, 0)
  show.run('alb-l', 'Album L', null, 'https://feed.example/l.xml', 'music', 'Artist L', 0, 0, 0)
  show.run('host', 'A Host Show', null, 'https://feed.example/h.xml', 'podcast', 'Host', 0, 0, 0)
  const ep = db.prepare(`INSERT INTO episodes(item_guid,podcast_guid,title,image,total_sats,boost_count,booster_count) VALUES(?,?,?,?,?,?,?)`)
  ep.run('s1', 'alb-a', 'Song One', null, 1000, 2, 2)
  ep.run('s2', 'alb-a', 'Song Two', null, 500, 1, 1)
  ep.run('s3', 'alb-b', 'Song Three', null, 700, 2, 2)
  ep.run('s4', 'alb-w', 'Song Four', null, 50, 5, 5)
  ep.run('s5', 'alb-l', 'Song Five', null, 100, 6, 1)
  ep.run('h1', 'host', 'Host Episode', null, 600, 1, 1)
  // Boosts: s1 twice by two people (1m), s2 once (older than a month), s3
  // once (1m) and a split boost on the host episode crediting s3 at 40% (1w),
  // s4 five times by five people (1w): a wide list with few sats.
  const b = db.prepare(`INSERT INTO boosts(event_id,booster_pubkey,created_at,sats,podcast_guid,item_guid,client_id) VALUES(?,?,?,?,?,?,?)`)
  b.run('e1', pk(1), T.month, 600, 'alb-a', 's1', 'fountain')
  b.run('e2', pk(2), T.month + 60, 400, 'alb-a', 's1', 'onlyboosts')
  b.run('e3', pk(1), T.year, 500, 'alb-a', 's2', 'fountain')
  b.run('e4', pk(3), T.month + 120, 300, 'alb-b', 's3', 'fountain')
  b.run('e5', pk(4), T.week, 1000, 'host', 'h1', 'fountain')
  for (let i = 0; i < 5; i++) b.run(`w${i}`, pk(10 + i), T.week + i, 10, 'alb-w', 's4', 'fountain')
  // s5: one loyal booster, six boosts (1m). The row that tells boosters from
  // boosts in the chart: with the breadth read as boosts, it leads the chart.
  for (let i = 0; i < 6; i++) b.run(`l${i}`, pk(20), T.month + 300 + i, i ? 16 : 20, 'alb-l', 's5', 'fountain')
  // A boost to a playlist ITSELF (round three): the playlist's guid is the
  // boost's guid, no item. It counts in the playlist's figures and in no
  // album's, and it is what moves pl-wide ahead of pl-long on the chart.
  b.run('d1', pk(30), T.week + 30, 21, 'pl-wide', null, 'onlyboosts')
  const c = db.prepare(`INSERT INTO boost_credits(event_id,role,podcast_guid,item_guid,sats,pct,method) VALUES(?,?,?,?,?,?,?)`)
  c.run('e5', 'track', 'alb-b', 's3', 400, 40, 'rss')
  c.run('e5', 'host', 'host', 'h1', 600, 40, 'rss')

  const pl = db.prepare(`INSERT INTO playlists(playlist_guid,feed_url,title,description,author,image,link,source,source_page,owner_pubkey,value_json,song_count,updated,fetched_at,gone,language,source_feed)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  // Long: s1 (listed twice) and s2, the most sats; drawn from Album A's feed.
  pl.run('pl-long', 'https://v4vmusic.com/playlist/long.xml', 'Long List', 'A <b>long</b> one. <a href="javascript:alert(1)">bad</a> <a href="https://good.example/x">good</a>', 'Aaron', 'https://img.example/long.jpg', null, 'v4vmusic', 'https://v4vmusic.com/?playlist=abc', null,
    JSON.stringify({ type: 'lightning', method: 'keysend', recipients: [{ name: 'Curator', split: 90, address: '02ab' }, { name: 'App', split: 10, address: '03cd' }, { name: 'Fee', split: 1, fee: true }] }),
    5, NOW - 100 * DAY, NOW, 0, 'en', 'https://feed.example/a.xml')
  // Short: s3, owned by Reed; a hostile title, image and source feed.
  pl.run('pl-short', 'https://www.boostmebuddy.com/feeds/playlists/short.xml', 'Short <script>x</script> $& List', null, 'Reed', 'javascript:alert(1)', null, 'bmb', null, REED_HEX, null, 1, NOW - 50 * DAY, NOW, 0, null, 'javascript:alert(1)')
  // Wide: s4, five boosters at ten sats; German.
  pl.run('pl-wide', 'https://example.com/wide.xml', 'Wide List', null, 'Wendy', null, null, 'podtunes', null, null, null, 1, NOW - 10 * DAY, NOW, 0, 'de', null)
  // Loyal: s5, one booster six times.
  pl.run('pl-loyal', 'https://example.com/loyal.xml', 'Loyal List', null, 'Lee', null, null, 'podtunes', null, null, null, 1, NOW - 15 * DAY, NOW, 0, 'en', null)
  // Gone: never listed. Excluded by guid: computed, never listed.
  pl.run('pl-gone', 'https://example.com/gone.xml', 'Gone List', null, null, null, null, 'chadf', null, null, null, 1, 1, 1, 1, 'en', null)
  pl.run('pl-excl', 'https://example.com/excl.xml', 'Excluded List', null, null, null, null, 'chadf', null, null, null, 1, 1, 1, 0, 'en', null)
  // Big: 230 songs on skipping positions, none we hold, under Chad's sections.
  pl.run('pl-big', 'https://raw.example/big.xml', 'Big List', null, 'ChadF', null, null, 'chadf', null, null, null, 230, NOW - 5 * DAY, NOW, 0, 'en', null)

  const it = db.prepare(`INSERT INTO playlist_items(playlist_guid,position,feed_guid,item_guid,feed_url,medium,item_title,item_image,album_title,author,resolved,section,section_purpose) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  it.run('pl-long', 0, 'alb-a', 's1', 'https://feed.example/a.xml', 'music', null, null, null, null, 1, null, null)
  it.run('pl-long', 2, 'alb-a', 's2', 'https://feed.example/a.xml', 'music', null, null, null, null, 1, null, null)
  it.run('pl-long', 5, 'alb-a', 's1', 'https://feed.example/a.xml', 'music', null, null, null, null, 1, null, null)
  it.run('pl-long', 7, 'alb-x', 'x1', 'https://feed.example/x.xml', 'music', 'Off Index Song', 'https://img.example/x.jpg', 'Album X', 'Artist X', 0, null, null)
  it.run('pl-long', 9, 'alb-ex', 'ex1', 'https://feed.example/ex.xml', 'music', 'Excluded Song', null, 'Excluded Album', 'Nobody', 0, null, null)
  it.run('pl-short', 0, 'alb-b', 's3', 'https://feed.example/b.xml', 'music', null, null, null, null, 1, null, null)
  it.run('pl-wide', 0, 'alb-w', 's4', 'https://feed.example/w.xml', 'music', null, null, null, null, 1, null, null)
  it.run('pl-loyal', 0, 'alb-l', 's5', 'https://feed.example/l.xml', 'music', null, null, null, null, 1, null, null)
  it.run('pl-excl', 0, 'alb-a', 's2', 'https://feed.example/a.xml', 'music', null, null, null, null, 1, null, null)
  it.run('pl-gone', 0, 'alb-a', 's1', null, null, null, null, null, null, 1, null, null)
  // The sections: "Edition 3" for songs 0-39, "Edition 2" for 40-119 (across
  // the first page boundary at song 100), "Edition 1" for 120-199, and a
  // hostile label from 200 on (the third page opens on it).
  const sectionOf = (i) => (i < 40 ? 'Edition 3' : i < 120 ? 'Edition 2' : i < 200 ? 'Edition 1' : HOSTILE)
  for (let i = 0; i < 230; i++) {
    it.run('pl-big', i * 3, `feed-${i}`, `big-${i}`, `https://feed.example/${i}.xml`, i === 5 ? null : 'music', i === 7 ? null : `Big Song ${i}`, null, i === 7 ? null : `Big Album ${i}`, `Big Artist ${i}`, null, sectionOf(i), 'episode')
  }
  // OB-back's round three: the as-signed guid where it differs from the
  // effective one. e2 is a song boost made THROUGH Long List (BMB's shape),
  // e4 a boost signed with some folded phantom, which must mean nothing here.
  // OB-back's round three: whether Podcast Index holds the playlist (1 held,
  // 0 not, NULL never asked). Long List is held, Wide List is not, Short List
  // never asked.
  if (inPi) {
    db.exec("ALTER TABLE playlists ADD COLUMN in_pi INTEGER")
    db.prepare("UPDATE playlists SET in_pi = 1 WHERE playlist_guid = 'pl-long'").run()
    db.prepare("UPDATE playlists SET in_pi = 0 WHERE playlist_guid = 'pl-wide'").run()
  }
  if (asSigned) {
    db.exec("ALTER TABLE boosts ADD COLUMN as_signed_guid TEXT")
    db.prepare("UPDATE boosts SET as_signed_guid = 'pl-long' WHERE event_id = 'e2'").run()
    db.prepare("UPDATE boosts SET as_signed_guid = 'phantom-guid' WHERE event_id = 'e4'").run()
  }
  if (!round2) {
    db.exec(`DROP TABLE playlist_windows;
      ALTER TABLE playlist_items DROP COLUMN section; ALTER TABLE playlist_items DROP COLUMN section_purpose;
      ALTER TABLE playlists DROP COLUMN source_feed; ALTER TABLE playlists DROP COLUMN language;`)
  }
  // The collector's tick: every window, the playlists' included.
  fillWindows(db, NOW)
  return db
}

/* A D1 stub with D1's two call shapes, and rows_read as D1 reports it. */
function makeEnv(db, { kv = null } = {}) {
  const wrap = (q, a) => ({
    all: async () => ({ results: db.prepare(q).all(...a), meta: { rows_read: 1 } }),
    first: async () => db.prepare(q).get(...a) ?? null,
  })
  return {
    DB: { prepare: (q) => ({ bind: (...a) => wrap(q, a), ...wrap(q, []) }) },
    ASSETS: {
      fetch: async (req) => {
        const p = new URL(req.url).pathname
        if (p === '/playlists.json') return new Response(SOURCES_JSON, { headers: { 'Content-Type': 'application/json' } })
        if (p === '/excludes.json') return new Response(JSON.stringify(EXCLUDES), { headers: { 'Content-Type': 'application/json' } })
        if (p === '/charts') return new Response(read('charts.html'), { headers: { 'Content-Type': 'text/html' } })
        if (p === '/' || p === '/index.html') return new Response(read('index.html'), { headers: { 'Content-Type': 'text/html' } })
        if (p === '/404') return new Response(read('404.html'), { headers: { 'Content-Type': 'text/html' } })
        return new Response('', { status: 404 })
      },
    },
    ...(kv ? { SIGN_RATELIMIT: kv } : {}),
  }
}
const ORIGIN = 'https://onlyboosts.social'
const ctx = (env, path, params = {}, init) => ({ request: new Request(ORIGIN + path, init), env, params, waitUntil: (p) => p })
const getJson = async (fn, env, path, params, init) => (await fn(ctx(env, path, params, init))).json()

// ── The brute force ─────────────────────────────────────────────────────────

/* Every credited row: a boost once, or once per side of a split. */
function creditedRows(db) {
  const credits = db.prepare('SELECT * FROM boost_credits').all()
  const split = new Set(credits.map((c) => c.event_id))
  const byId = new Map(db.prepare('SELECT * FROM boosts').all().map((b) => [b.event_id, b]))
  return [
    ...[...byId.values()].filter((b) => !split.has(b.event_id)),
    ...credits.map((c) => ({ ...byId.get(c.event_id), item_guid: c.item_guid, sats: c.sats })),
  ]
}

/* Each listed playlist's figures over its DISTINCT songs, boosts at or after
   `cutoff`, by the follow set when one is given. */
function bruteFigures(db, { cutoff = 0, follows = null } = {}) {
  const rows = creditedRows(db).filter((r) => r.created_at >= cutoff && (!follows || follows.includes(r.booster_pubkey)))
  const out = {}
  const direct = db.prepare('SELECT * FROM boosts').all().filter((r) => r.created_at >= cutoff && (!follows || follows.includes(r.booster_pubkey)))
  for (const p of db.prepare("SELECT playlist_guid FROM playlists WHERE COALESCE(gone,0) = 0 AND playlist_guid <> 'pl-excl'").all()) {
    const songs = new Set(db.prepare('SELECT item_guid FROM playlist_items WHERE playlist_guid = ?').all(p.playlist_guid).map((r) => r.item_guid))
    // Its songs' credited rows and the boosts to the playlist itself, one
    // row per boost (the larger reading where a boost is both).
    const byEvent = new Map()
    for (const r of [...rows.filter((r) => songs.has(r.item_guid)), ...direct.filter((r) => r.podcast_guid === p.playlist_guid).map((r) => ({ ...r, item_guid: null }))]) {
      const had = byEvent.get(r.event_id)
      if (!had || r.sats > had.sats) byEvent.set(r.event_id, { ...r, item_guid: had?.item_guid ?? r.item_guid })
    }
    const on = [...byEvent.values()]
    out[p.playlist_guid] = {
      sats: on.reduce((s, r) => s + r.sats, 0),
      boosts: new Set(on.map((r) => r.event_id)).size,
      boosters: new Set(on.map((r) => r.booster_pubkey)).size,
      boosted_songs: new Set(on.map((r) => r.item_guid).filter(Boolean)).size,
      latest: on.length ? Math.max(...on.map((r) => r.created_at)) : null,
    }
  }
  return out
}

/* The chart rule, restated without rank.js: each figure's competition rank,
   summed; lowest first; then boosters, sats, boosts, guid. */
function bruteChartOrder(figs) {
  const rows = Object.entries(figs).map(([guid, f]) => ({ guid, ...f }))
  const rk = (k, v) => 1 + rows.filter((r) => r[k] > v).length
  for (const r of rows) r.score = rk('sats', r.sats) + rk('boosts', r.boosts) + rk('boosters', r.boosters)
  rows.sort((a, b) => a.score - b.score || b.boosters - a.boosters || b.sats - a.sats || b.boosts - a.boosts || (a.guid < b.guid ? -1 : 1))
  return rows.map((r) => r.guid)
}

const RANGES = { all: 0, '1y': NOW - 365 * DAY, '1m': NOW - 30 * DAY, '1w': NOW - 7 * DAY }
const windowed = (figs, range) => Object.fromEntries(Object.entries(figs).filter(([, f]) => range === 'all' || f.boosts > 0))

// ── The registry ────────────────────────────────────────────────────────────
console.log('playlists.json')

await check('four sources, each with a key, a name and a kind; every feed https, none twice', () => {
  const j = JSON.parse(SOURCES_JSON)
  assert.deepEqual(j.sources.map((s) => s.key), ['bmb', 'v4vmusic', 'podtunes', 'chadf'])
  for (const s of j.sources) {
    assert.ok(s.name && s.kind, `${s.key} has a name and a kind`)
    if (s.makeUrl) assert.match(s.makeUrl, /^https:\/\//)
    if (s.url) assert.match(s.url, /^https:\/\//)
  }
  const feeds = j.sources.flatMap((s) => s.feeds || []).map((f) => f.url)
  assert.equal(feeds.length, 20, "Boost Me Bitch's twenty hand-picked feeds (lib/curated-playlists.ts @ cab86bee)")
  assert.equal(new Set(feeds).size, feeds.length, 'no feed twice')
  for (const u of feeds) assert.match(u, /^https:\/\//)
})

await check('the credit line names where a playlist was made, or its curator', async () => {
  const src = await shared.playlistSources(makeEnv(makeDb()))
  assert.equal(shared.creditFor(src.get('v4vmusic')), 'Made on v4vmusic.com')
  assert.equal(shared.creditFor(src.get('bmb')), 'Made on Boost Me Bitch')
  assert.equal(shared.creditFor(src.get('chadf')), 'Curated by ChadF', 'a curated source is named for its curator')
})

// ── The figures are the collector's ─────────────────────────────────────────
console.log('the figures')

await check('every range reads playlist_windows and nothing else: no figure is computed at the edge, all time included', async () => {
  const db = makeDb()
  const asked = []
  const base = makeEnv(db)
  const env = { ...base, DB: { prepare: (q) => { asked.push(q); return base.DB.prepare(q) } } }
  for (const range of ['all', '1y', '1m', '1w']) {
    asked.length = 0
    await listApi.onRequestGet(ctx(env, `/api/v1/playlists?range=${range}`))
    const sql = asked.join('\n')
    assert.ok(sql.includes('FROM playlist_windows'), `${range}: the windows`)
    assert.ok(!/FROM boosts|boost_credits|playlist_items/.test(sql), `${range}: no boosts, credits or items read`)
  }
  assert.equal(shared.computePlaylistTable, undefined, 'the six-hour KV table is retired')
})

// ── The chart ───────────────────────────────────────────────────────────────
console.log('the Playlists chart')

await check('every range: the figures are the brute force\'s, and the chart order is the rule\'s, not rank.js read back', async () => {
  const db = makeDb()
  const env = makeEnv(db)
  for (const [range, cutoff] of Object.entries(RANGES)) {
    const j = await getJson(listApi.onRequestGet, env, `/api/v1/playlists?range=${range}`)
    assert.equal(j.pending, false, range)
    const want = windowed(bruteFigures(db, { cutoff }), range)
    assert.deepEqual(j.playlists.map((p) => p.guid), bruteChartOrder(want), `${range}: chart order`)
    for (const p of j.playlists) {
      const w = want[p.guid]
      assert.deepEqual({ sats: p.sats, boosts: p.boosts, boosters: p.boosters, boosted_songs: p.boosted_songs, latest: p.latest },
        { sats: w.sats, boosts: w.boosts, boosters: w.boosters, boosted_songs: w.boosted_songs, latest: w.latest }, `${range} ${p.guid}`)
      assert.ok(Number.isFinite(p.rank) && p.chart && Number.isFinite(p.chart.score), 'a chart row carries its rank and its formula')
    }
  }
  // The fixture is engineered so the chart is not the sats order on all time.
  const all = await getJson(listApi.onRequestGet, env, '/api/v1/playlists')
  const bySats = all.playlists.slice().sort((a, b) => b.sats - a.sats).map((p) => p.guid)
  assert.notDeepEqual(all.playlists.map((p) => p.guid), bySats, 'the chart differs from the sats order')
  assert.deepEqual(all.playlists.map((p) => p.guid), ['pl-wide', 'pl-long', 'pl-short', 'pl-loyal', 'pl-big'],
    'worked by hand: wide 4+1+1=6 and long 1+3+2=6 split on boosters (6 to 2), short 2+4+2=8 and loyal 3+1+4=8 split on boosters, big last')
  assert.equal(all.playlists.find((p) => p.guid === 'pl-wide').sats, 71, 'its songs\' 50 and the 21 sent to the playlist itself')
  assert.ok(all.playlists.some((p) => p.guid === 'pl-big' && p.boosts === 0), 'all time lists a playlist with no boost yet')
  const week = await getJson(listApi.onRequestGet, env, '/api/v1/playlists?range=1w')
  assert.deepEqual(week.playlists.map((p) => p.guid).sort(), ['pl-short', 'pl-wide'], 'a window lists only the playlists boosted in it')
  assert.ok(!all.playlists.some((p) => ['pl-gone', 'pl-excl'].includes(p.guid)), 'gone and excluded never listed')
})

await check('the single-column sorts: value, then sats, then guid; latest carries no rank', async () => {
  const db = makeDb()
  const env = makeEnv(db)
  const want = bruteFigures(db)
  for (const sort of ['sats', 'boosts', 'boosters']) {
    const j = await getJson(listApi.onRequestGet, env, `/api/v1/playlists?sort=${sort}`)
    const order = Object.keys(want).sort((a, b) => want[b][sort] - want[a][sort] || (sort === 'sats' ? 0 : want[b].sats - want[a].sats) || (a < b ? -1 : 1))
    assert.deepEqual(j.playlists.map((p) => p.guid), order, sort)
    assert.equal(j.playlists[0].rank, 1)
  }
  const latest = await getJson(listApi.onRequestGet, env, '/api/v1/playlists?sort=latest')
  assert.equal(latest.playlists[0].guid, 'pl-wide', 'the newest boost first')
  assert.ok(latest.playlists.every((p) => p.rank == null), 'chronology is not a rank')
})

await check('lang narrows the corpus before ranking; unknown is NULL, never English', async () => {
  const env = makeEnv(makeDb())
  const de = await getJson(listApi.onRequestGet, env, '/api/v1/playlists?lang=de')
  assert.deepEqual(de.playlists.map((p) => p.guid), ['pl-wide'])
  assert.equal(de.playlists[0].rank, 1, 'ranked within the language')
  const unknown = await getJson(listApi.onRequestGet, env, '/api/v1/playlists?lang=unknown')
  assert.deepEqual(unknown.playlists.map((p) => p.guid), ['pl-short'])
  const en = await getJson(listApi.onRequestGet, env, '/api/v1/playlists?lang=en')
  assert.ok(!en.playlists.some((p) => p.guid === 'pl-short'), 'a NULL language is not English')
  assert.equal((await listApi.onRequestGet(ctx(env, '/api/v1/playlists?lang=1x'))).status, 400)
})

await check('q filters after ranking: a hit keeps its place on the full list', async () => {
  const env = makeEnv(makeDb())
  const all = await getJson(listApi.onRequestGet, env, '/api/v1/playlists')
  const wide = all.playlists.find((p) => p.guid === 'pl-wide')
  const q = await getJson(listApi.onRequestGet, env, '/api/v1/playlists?q=wide')
  assert.deepEqual(q.playlists.map((p) => p.guid), ['pl-wide'])
  assert.equal(q.playlists[0].rank, wide.rank, 'the rank it holds unfiltered')
  assert.equal((await getJson(listApi.onRequestGet, env, '/api/v1/playlists?q=wendy')).playlists[0].guid, 'pl-wide', 'the curator matches too')
  assert.equal((await listApi.onRequestGet(ctx(env, '/api/v1/playlists?q=w'))).status, 400)
})

await check('paging: limit and offset, next_offset to the end', async () => {
  const env = makeEnv(makeDb())
  const all = await getJson(listApi.onRequestGet, env, '/api/v1/playlists')
  const seen = []
  let offset = 0, pages = 0
  while (offset != null && pages < 10) {
    const page = await getJson(listApi.onRequestGet, env, `/api/v1/playlists?limit=2&offset=${offset}`)
    assert.ok(page.playlists.length <= 2)
    seen.push(...page.playlists.map((p) => p.guid))
    offset = page.next_offset
    pages++
  }
  assert.deepEqual(seen, all.playlists.map((p) => p.guid), 'the pages, joined, are the whole chart once')
  assert.equal(pages, Math.ceil(all.playlists.length / 2))
  assert.equal((await listApi.onRequestGet(ctx(env, '/api/v1/playlists?range=2y'))).status, 400)
})

await check('Follows (POST): the follow set\'s own boosts, counted live, windowed by the range', async () => {
  const db = makeDb()
  const env = makeEnv(db)
  const follows = [pk(1), pk(10)]
  for (const [range, cutoff] of Object.entries(RANGES)) {
    const j = await getJson(listApi.onRequestPost, env, `/api/v1/playlists?range=${range}`, {}, { method: 'POST', body: JSON.stringify({ follows }), headers: { 'Content-Type': 'application/json' } })
    assert.equal(j.scope, 'follows')
    const want = Object.fromEntries(Object.entries(bruteFigures(db, { cutoff, follows })).filter(([, f]) => f.boosts > 0))
    assert.deepEqual(j.playlists.map((p) => p.guid), bruteChartOrder(want), range)
    for (const p of j.playlists) assert.equal(p.sats, want[p.guid].sats, `${range} ${p.guid}`)
  }
  const bad = await listApi.onRequestPost(ctx(env, '/api/v1/playlists', {}, { method: 'POST', body: '{"follows":"x"}', headers: { 'Content-Type': 'application/json' } }))
  assert.equal(bad.status, 400)
})

await check('before round two (no playlist_windows): every range says pending, all time included, never a figure computed here', async () => {
  const db = makeDb({ round2: false })
  const env = makeEnv(db)
  for (const range of ['all', '1w', '1m', '1y']) {
    const r = await listApi.onRequestGet(ctx(env, `/api/v1/playlists?range=${range}`))
    assert.equal(r.status, 200)
    const j = await r.json()
    assert.equal(j.pending, true, range); assert.equal(j.count, 0, range)
  }
  const drawer = await getJson(oneApi.onRequestGet, env, '/api/v1/playlists/pl-long?boosted=1m', { guid: 'pl-long' })
  assert.equal(drawer.songs.length > 0, true, 'episode_windows is main\'s, so the drawer still answers')
  const songs = await shared.playlistSongs(env, 'pl-big')
  assert.ok(songs.songs.every((s) => s.section == null), 'no section column: every song unsectioned, no error')
  const page = await onePage.onRequestGet(ctx(env, '/playlist/pl-long', { guid: 'pl-long' }))
  assert.equal(page.status, 200)
})

// ── The drawer ──────────────────────────────────────────────────────────────
console.log('the drawer')

await check('?boosted=: the songs boosted in the range, by sats, with that range\'s figures', async () => {
  const db = makeDb()
  const env = makeEnv(db)
  const all = await getJson(oneApi.onRequestGet, env, '/api/v1/playlists/pl-long?boosted=all', { guid: 'pl-long' })
  assert.deepEqual(all.songs.map((s) => [s.guid, s.sats]), [['s1', 1000], ['s2', 500]], 'all time: the episodes columns, a song listed twice once')
  assert.equal(all.songs[0].album, 'Album A'); assert.equal(all.songs[0].artist, 'Artist A')
  const month = await getJson(oneApi.onRequestGet, env, '/api/v1/playlists/pl-long?boosted=1m', { guid: 'pl-long' })
  assert.deepEqual(month.songs.map((s) => [s.guid, s.sats, s.boosters]), [['s1', 1000, 2]], 'the month: s2\'s boost is older')
  const week = await getJson(oneApi.onRequestGet, env, '/api/v1/playlists/pl-short?boosted=1w', { guid: 'pl-short' })
  assert.deepEqual(week.songs.map((s) => [s.guid, s.sats]), [['s3', 400]], 'the week: the split boost at the song\'s share')
  assert.equal((await oneApi.onRequestGet(ctx(env, '/api/v1/playlists/pl-long?boosted=2y', { guid: 'pl-long' }))).status, 400)
  const f = await getJson(oneApi.onRequestPost, env, '/api/v1/playlists/pl-long', { guid: 'pl-long' }, { method: 'POST', body: JSON.stringify({ follows: [pk(2)] }), headers: { 'Content-Type': 'application/json' } })
  assert.deepEqual(f.songs.map((s) => [s.guid, s.sats]), [['s1', 400]], 'Follows: the follow set\'s boosts only')
})

await check('the card: rank, figures in the site\'s order, "N songs" and the credit; no Boost pill, no heart; a drawer only on a boosted playlist', async () => {
  const j = await getJson(listApi.onRequestGet, makeEnv(makeDb()), '/api/v1/playlists')
  const cards = j.playlists.map(cardMod.toCard)
  const long = cardMod.playlistCardHtml(cards.find((c) => c.guid === 'pl-long'), { rank: '1' })
  assert.match(long, /<div class="pcast-rank" aria-hidden="true">1<\/div>/)
  assert.match(long, /href="\/playlist\/pl-long"/)
  assert.ok(long.indexOf('pcast-sats') < long.indexOf('boosts<') && long.indexOf('boosts<') < long.indexOf('booster'), 'sats, boosts, boosters')
  assert.match(long, /<div class="pcast-note">5 songs · Made on v4vmusic.com<\/div>/)
  // Round three: a playlist whose feed declares a value block carries the
  // album card's pill, hidden until the verbs arrive, and the album card's
  // attribute contract for onShowBoost.
  assert.match(long, /<button type="button" class="ob-boost-pill" hidden data-boost-show/)
  assert.match(long, /data-guid="pl-long" data-title="Long List" data-noun="playlist" data-feed-url="https:\/\/v4vmusic.com\/playlist\/long.xml"/)
  const wide = cardMod.playlistCardHtml(cards.find((c) => c.guid === 'pl-wide'))
  assert.ok(!wide.includes('ob-boost-pill'), 'no value block, no pill')
  assert.match(long, /data-lazy-songs/)
  const big = cardMod.playlistCardHtml(cards.find((c) => c.guid === 'pl-big'))
  assert.ok(!big.includes('<details'), 'no drawer on a playlist with no boost')
  const short = cardMod.playlistCardHtml(cards.find((c) => c.guid === 'pl-short'))
  assert.ok(!short.includes('<script>') && short.includes('Short &lt;script&gt;x&lt;/script&gt; $&amp; List'))
  assert.ok(!short.includes('javascript:'), 'a javascript: image is never a src')
  const rows = cardMod.songRowsHtml([{ guid: 's1', title: 'A <b>song</b>', in_index: true, album: 'Al', artist: 'Ar', sats: 5, boosts: 1 }])
  assert.ok(rows.includes('A &lt;b&gt;song&lt;/b&gt;') && rows.includes('href="/episode/s1"'))
})

// ── Boosting a playlist (round three) ───────────────────────────────────────
console.log('boosting a playlist')

/* The five playlists that declare a channel value block, as /api/value
   answered for them on 2026-12-19 (source rss, level feed). The money path's
   parser must keep every leg, its weight and a custom key and value. */
const PLAYLIST_VALUES = {"c4194418-e8f0-4737-bfd3-ea31e3e170b7": {"level": "feed", "source": "rss", "value": {"model": {"type": "lightning", "method": "keysend", "suggested": "0.00000005000"}, "recipients": [{"name": "Sovereign Feeds", "type": "node", "address": "035ad2c954e264004986da2d9499e1732e5175e1dcef2453c921c6cdcc3536e9d8", "split": 5, "fee": false}, {"name": "Boostagram Ball", "type": "node", "address": "021f548a8ab5eb8e7cf91e4c9777c388463e213485ece9a1808e3c6850084ee630", "split": 85, "fee": false}, {"name": "IPFSPodcasting.net", "type": "node", "address": "028eb5be336f7fdf2a4e40c57ff55d3d5d71277bb4197ea14957f756bff249e623", "split": 5, "fee": false}, {"name": "kolomona@getalby.com", "type": "node", "address": "030a58b8653d32b99200a2334cfe913e51dc7d155aa0116c176657a4f1722677a3", "split": 1, "fee": false, "customKey": "696969", "customValue": "912ezE5oAMbMPuxCiHq8"}, {"name": "SirLibre", "type": "node", "address": "036342a5df26bc0f6d2368e7deeac7eadb9bfe57dffaa491cded856bcfe71125c9", "split": 4, "fee": false}]}}, "287e27fa-adc5-4762-956f-0282bba5ed77": {"level": "feed", "source": "rss", "value": {"model": {"type": "lightning", "method": "keysend", "suggested": "0.00000050000"}, "recipients": [{"name": "kolomona@fountain.fm", "type": "node", "address": "03b6f613e88bd874177c28c6ad83b3baba43c4c656f56be1f8df84669556054b79", "split": 958, "fee": false, "customKey": "906608", "customValue": "01arpnAY9hHWR1ihl8YyUr"}, {"name": "Podcastindex.org", "type": "node", "address": "03ae9f91a0cb8ff43840e3c322c4c61f019d8c1c3cea15a25cfc425ac605e61a4a", "split": 1, "fee": false}, {"name": "Sovereign Feeds-TheSplitKit", "type": "node", "address": "035ad2c954e264004986da2d9499e1732e5175e1dcef2453c921c6cdcc3536e9d8", "split": 5, "fee": false}]}}, "6b1d2f0e-8c2a-4f5e-9a4b-3e7d1c9a5f21": {"level": "feed", "source": "rss", "value": {"model": {"type": "lightning", "method": "keysend"}, "recipients": [{"name": "podtunes", "type": "node", "address": "02bbca95e84cc4fa37bb91f34b86a259fffa33f65939fbf5ce22070ad9857ce1a6", "split": 100, "fee": false, "customKey": "696969", "customValue": "11"}]}}, "a3c9e7b2-5d14-4b8f-8e61-2f9d0c4b7a83": {"level": "feed", "source": "rss", "value": {"model": {"type": "lightning", "method": "keysend"}, "recipients": [{"name": "podtunes", "type": "node", "address": "02bbca95e84cc4fa37bb91f34b86a259fffa33f65939fbf5ce22070ad9857ce1a6", "split": 100, "fee": false, "customKey": "696969", "customValue": "11"}]}}, "65b0c4fe-e65f-5642-9a28-69355b876112": {"level": "feed", "source": "rss", "value": {"model": {"type": "lightning", "method": "keysend", "suggested": "0.00000005000"}, "recipients": [{"name": "Sir Libre", "type": "node", "address": "03460a453d13c98ff06b36b3b6a8c06a7b48328ad5f983dacc3a7b0991b841bc57", "split": 95, "fee": false}, {"name": "Sovereign Feeds - StevenB++", "type": "lnaddress", "address": "steven@curiohoster.com", "split": 5, "fee": false}]}}}

await check('the five real playlist blocks parse whole: every leg, its weight, the custom keys and values; no override touches them', () => {
  assert.equal(Object.keys(PLAYLIST_VALUES).length, 5)
  for (const [guid, api] of Object.entries(PLAYLIST_VALUES)) {
    assert.equal(api.source, 'rss', `${guid}: read from the feed`)
    const parsed = valueBlock.fromApiValue(api)
    const legs = api.value.recipients.filter((r) => (r.type === 'node' || r.type === 'lnaddress') && Number(r.split) > 0)
    assert.equal(parsed.recipients.length, legs.length, guid)
    assert.deepEqual(parsed.recipients.map((r) => [r.address, r.splitWeight]), legs.map((r) => [r.address, Number(r.split)]), guid)
    assert.deepEqual(valueBlock.applyExternalOverrides(parsed.recipients), parsed.recipients, `${guid}: the overrides are a passthrough`)
  }
  const pt = valueBlock.fromApiValue(PLAYLIST_VALUES['6b1d2f0e-8c2a-4f5e-9a4b-3e7d1c9a5f21'])
  assert.equal(pt.recipients[0].customKey, '696969'); assert.equal(pt.recipients[0].customValue, '11')
  const ball = valueBlock.fromApiValue(PLAYLIST_VALUES['c4194418-e8f0-4737-bfd3-ea31e3e170b7'])
  assert.ok(ball.recipients.some((r) => r.customKey === '696969' && r.customValue === '912ezE5oAMbMPuxCiHq8'))
})

await check('the hero: a Boost Playlist button on a playlist with a value block, outside every song row, with the album card\'s attributes; none without', async () => {
  const html = await (await onePage.onRequestGet(ctx(makeEnv(makeDb()), '/playlist/pl-long', { guid: 'pl-long' }))).text()
  const m = html.match(/<button type="button" class="btn btn-boost" data-boost-show data-pl-boost-target data-guid="pl-long" data-title="Long List" data-noun="playlist" data-feed-url="https:\/\/v4vmusic.com\/playlist\/long.xml" hidden>/)
  assert.ok(m, 'the button and its attribute contract')
  // The album hero's ONE row (Reed, 2026-12-19): Boost, Favorite, RSS, Share.
  const row = html.slice(html.indexOf('<div class="show-actions">'), html.indexOf('</div>', html.indexOf('<div class="show-actions">')))
  assert.ok(row.includes('data-pl-boost-target') && row.indexOf('data-pl-boost-target') < row.indexOf('RSS feed') && row.indexOf('RSS feed') < row.indexOf('data-share-page'), 'Boost leads the one row, then RSS and Share')
  assert.ok(m.index < html.indexOf('id="songs"'), 'in the hero, above the songs')
  // ⚠️ A song's Boost pays the song: no row carries the playlist's guid or feed.
  const rows = html.slice(html.indexOf('data-pl-songs'), html.indexOf('</ul>', html.indexOf('data-pl-songs')))
  assert.ok(!rows.includes('pl-long') && !rows.includes('v4vmusic.com/playlist/long.xml'), 'no song row names the playlist')
  const wide = await (await onePage.onRequestGet(ctx(makeEnv(makeDb()), '/playlist/pl-wide', { guid: 'pl-wide' }))).text()
  assert.ok(!wide.includes('data-pl-boost-target'), 'no value block, no button')
  const j = await getJson(listApi.onRequestGet, makeEnv(makeDb()), '/api/v1/playlists')
  assert.equal(j.playlists.find((p) => p.guid === 'pl-long').boostable, true)
  assert.equal(j.playlists.find((p) => p.guid === 'pl-wide').boostable, false)
  assert.ok(!JSON.stringify(j).includes('02ab'), 'the API hands out no address: payment reads /api/value live')
})

await check('one handler: the hero and the card pay through the album card\'s onShowBoost, and the screen says "Boost playlist"', () => {
  assert.match(read('assets/js/playlist-page.js'), /onShowBoost\(plBoost, plBoost\)/)
  assert.match(read('assets/js/playlist-card-actions.js'), /onShowBoost\(card, btn\)/)
  assert.match(read('assets/js/show-card-actions.js'), /medium: noun === 'album' \? 'music' : noun === 'playlist' \? 'musicL' : ''/)
  assert.match(read('login-widget/src/components/ExternalBoostModal.jsx'), /isPlaylistFeed \? 'playlist' : isMusicFeed \? 'album' : 'show'/)
  assert.ok(/musicl/.test(read('assets/widgets/login-widget.js')), 'the built widget carries it')
})

await check('a song names the playlist only when boosted from the playlist\'s own page; payment is the song\'s, unchanged', () => {
  assert.match(read('assets/js/playlist-page.js'), /onBoostClick\(row, btn, \{ playlistGuid: GUID \|\| null \}\)/)
  for (const f of ['assets/js/search-page.js', 'assets/js/discover.js', 'assets/js/booster-page.js', 'assets/js/episode-page.js', 'assets/js/playlist-card-actions.js']) {
    assert.ok(!/playlistGuid/.test(read(f)), `${f} never names a playlist`)
  }
  // The value lookup reads the row's own feed guid and URL; the option rides
  // only into the note's episode object.
  const eca = read('assets/js/episode-card-actions.js')
  assert.ok(/const podcastGuid = d\.showGuid \|\| null/.test(eca) && /playlistGuid: playlistGuid \|\| '',/.test(eca))
})

await check('a boost to a playlist never lists the playlist as a show: all time, the windows, an explicit since, Follows', async () => {
  const env = makeEnv(makeDb())
  const guids = async (qs, init) => (await getJson(init ? podcastsApi.onRequestPost : podcastsApi.onRequestGet, env, `/api/v1/podcasts?${qs}`, {}, init)).podcasts.map((p) => p.guid)
  for (const side of ['not_medium=music', 'medium=music']) {
    for (const qs of [side, `${side}&range=1w`, `${side}&since=${NOW - 10 * DAY}`]) {
      assert.ok(!(await guids(qs)).includes('pl-wide'), qs)
    }
    const f = await guids(`${side}&range=1w`, { method: 'POST', body: JSON.stringify({ follows: [pk(30)] }), headers: { 'Content-Type': 'application/json' } })
    assert.ok(!f.includes('pl-wide'), `${side} Follows`)
  }
})

await check('#boosts and #community: a boost to the playlist itself is there, labelled; its booster is on the wall', async () => {
  const html = await (await onePage.onRequestGet(ctx(makeEnv(makeDb()), '/playlist/pl-wide', { guid: 'pl-wide' }))).text()
  const bsec = html.slice(html.indexOf('id="boosts"'))
  assert.ok(bsec.includes('data-event-id="d1"'), 'the direct boost is listed')
  assert.match(bsec, /<span class="ob-boost-show ob-boost-pl">A boost to this playlist<\/span>/)
  const wall = html.slice(html.indexOf('id="community"'), html.indexOf('id="boosts"'))
  assert.ok(wall.includes(pk(30)) || wall.includes('d1'), 'the direct booster is on the wall')
  assert.equal((bsec.match(/data-boost-note/g) || []).length, 6, 'its five song boosts and the one to the playlist, once each')
})

await check('#boosts with as_signed_guid on D1: a song boosted through the playlist is labelled "via this playlist", once; a phantom\'s as-signed guid means nothing', async () => {
  const html = await (await onePage.onRequestGet(ctx(makeEnv(makeDb({ asSigned: true })), '/playlist/pl-long', { guid: 'pl-long' }))).text()
  const bsec = html.slice(html.indexOf('id="boosts"'))
  const e2 = bsec.slice(bsec.indexOf('data-event-id="e2"'), bsec.indexOf('</article>', bsec.indexOf('data-event-id="e2"')))
  assert.match(e2, /via this playlist/)
  assert.equal((bsec.match(/data-event-id="e2"/g) || []).length, 1, 'DISTINCT event_id: the song arm and the as-signed arm list it once')
  const e1 = bsec.slice(bsec.indexOf('data-event-id="e1"'), bsec.indexOf('</article>', bsec.indexOf('data-event-id="e1"')))
  assert.ok(!/via this playlist|A boost to this playlist/.test(e1), 'an ordinary song boost carries no label')
  const short = await (await onePage.onRequestGet(ctx(makeEnv(makeDb({ asSigned: true })), '/playlist/pl-short', { guid: 'pl-short' }))).text()
  assert.ok(!/via this playlist/.test(short), 'e4\'s phantom as-signed guid labels nothing')
  // Without the column (today's D1): the same page, no "via" label, no error.
  const plain = await (await onePage.onRequestGet(ctx(makeEnv(makeDb()), '/playlist/pl-long', { guid: 'pl-long' }))).text()
  assert.ok(plain.includes('data-event-id="e2"') && !/via this playlist/.test(plain))
})

await check('the boost row\'s label is /playlist\'s alone: off by default, the state carries it only when set', () => {
  assert.match(read('functions/playlist/[guid].js'), /playlistVia: true,/)
  for (const f of ['functions/show/[guid].js', 'functions/episode/[guid].js', 'functions/booster/[npub].js']) {
    assert.ok(!/playlistVia/.test(read(f)), f)
  }
})

// ── The heart (round three) ─────────────────────────────────────────────────
console.log('the heart')

await check('a playlist\'s heart says Favorite, never Follow, and hands the writer "musicL" exactly', () => {
  const w = favButton.wordsFor('show', 'musicL')
  assert.equal(w.follow, false); assert.equal(w.off, 'Favorite')
  assert.equal(favButton.wordsFor('show', 'podcast').follow, true, 'a podcast is still followed')
  assert.equal(favButton.wordsFor('show', 'music').follow, false)
  const html = favButton.favoriteButtonHtml({ kind: 'show', guid: 'pl-long', medium: 'musicL', label: 'Long List' })
  assert.match(html, /data-fav="show" data-fav-id="podcast:guid:pl-long" data-fav-medium="musicL"/)
  assert.match(html, / hidden /, 'ships hidden, revealed for a signed-in member')
})

await check('the heart shows only where Podcast Index holds the playlist (in_pi = 1); NULL, 0, or no column is no heart', async () => {
  const card = async (env, guid) => {
    const j = await getJson(listApi.onRequestGet, env, '/api/v1/playlists')
    return cardMod.playlistCardHtml(cardMod.toCard(j.playlists.find((p) => p.guid === guid)))
  }
  const held = makeEnv(makeDb({ inPi: true }))
  assert.match(await card(held, 'pl-long'), /data-fav="show" data-fav-id="podcast:guid:pl-long" data-fav-medium="musicL"/)
  assert.ok(!(await card(held, 'pl-wide')).includes('data-fav'), 'in_pi = 0')
  assert.ok(!(await card(held, 'pl-short')).includes('data-fav'), 'in_pi NULL (never asked)')
  assert.ok(!(await card(makeEnv(makeDb()), 'pl-long')).includes('data-fav'), 'no column: no heart, nothing else changes')
  const hero = await (await onePage.onRequestGet(ctx(held, '/playlist/pl-long', { guid: 'pl-long' }))).text()
  assert.match(hero, /class="ob-fav-pill btn" hidden data-fav="show" data-fav-id="podcast:guid:pl-long" data-fav-medium="musicL"/)
  const plain = await (await onePage.onRequestGet(ctx(makeEnv(makeDb()), '/playlist/pl-long', { guid: 'pl-long' }))).text()
  assert.ok(!plain.includes('data-fav="show"'), 'no column, no hero heart')
})

await check('resolve names a favorited playlist from our table, musicL, linked to its page, before Podcast Index is asked', async () => {
  const res = await getJson(resolveApi.onRequestPost, makeEnv(makeDb()), '/api/v1/favorites/resolve', {},
    { method: 'POST', body: JSON.stringify({ feeds: ['pl-long', 'alb-a'] }), headers: { 'Content-Type': 'application/json' } })
  assert.equal(res.feeds['pl-long'].medium, 'musicL')
  assert.equal(res.feeds['pl-long'].href, '/playlist/pl-long')
  assert.equal(res.feeds['pl-long'].title, 'Long List')
})

await check('OPML export writes no playlist: a podcast app\'s follow list is subscriptions', () => {
  const ui = read('assets/js/favorites-ui.js')
  assert.match(ui, /e\.kind === 'podcast:guid' && !isPlaylistMedium\(e\.medium\)/)
  assert.match(ui, /if \(isPlaylistMedium\(row\?\.medium\)\) continue/)
})

// ── The songs and their sections ────────────────────────────────────────────
console.log('the songs')

await check('a song we hold carries its figures and our album; one we lack its display fields and no figures', async () => {
  const { songs } = await shared.playlistSongs(makeEnv(makeDb()), 'pl-long')
  assert.deepEqual(songs.map((s) => s.position), [0, 2, 5, 7], 'the excluded show\'s song (position 9) is left off')
  assert.equal(songs[0].title, 'Song One'); assert.equal(songs[0].in_index, true); assert.equal(songs[0].sats, 1000)
  const off = songs[3]
  assert.equal(off.title, 'Off Index Song'); assert.equal(off.in_index, false); assert.equal(off.sats, null)
  assert.equal(off.show.guid, 'alb-x'); assert.equal(off.show.author, 'Artist X')
})

await check('keyset pages on skipping positions: 100, 100, 30, then the end; an untitled song gets a line', async () => {
  const env = makeEnv(makeDb())
  const a = await shared.playlistSongs(env, 'pl-big')
  assert.equal(a.songs.length, 100); assert.equal(a.next, 99 * 3)
  const b = await shared.playlistSongs(env, 'pl-big', { after: a.next })
  assert.equal(b.songs[0].position, 100 * 3); assert.equal(b.songs.length, 100)
  const c = await shared.playlistSongs(env, 'pl-big', { after: b.next })
  assert.equal(c.songs.length, 30); assert.equal(c.next, null)
  assert.equal(a.songs.find((s) => s.position === 21).title, 'Unknown song')
})

await check('OnlyBoosts Radio (2026-12-20): a song carries url, duration and show.single; ?limit= to 500; X-OB-Rows-Read on both GETs', async () => {
  const db = makeDb()
  db.prepare('UPDATE playlist_items SET enclosure_url = ?, duration = ? WHERE playlist_guid = ? AND position = ?').run('https://cdn.example/s1.mp3', 215, 'pl-long', 0)
  db.prepare('UPDATE episodes SET enclosure_url = ? WHERE item_guid = ?').run('https://cdn.example/s2-index.mp3', 's2')
  db.prepare('UPDATE podcasts SET track_count = 1 WHERE podcast_guid = ?').run('alb-b')
  db.prepare('UPDATE podcasts SET track_count = 2 WHERE podcast_guid = ?').run('alb-a')
  const env = makeEnv(db)
  const res = await oneApi.onRequestGet(ctx(env, '/api/v1/playlists/pl-long', { guid: 'pl-long' }))
  assert.ok(Number(res.headers.get('X-OB-Rows-Read')) > 0, 'the cost header on the playlist GET')
  const long = await res.json()
  const at = (pos) => long.songs.find((x) => x.position === pos)
  assert.equal(at(0).url, 'https://cdn.example/s1.mp3', "the collector's copy from the song's own feed")
  assert.equal(at(0).duration, 215)
  assert.equal(at(2).url, 'https://cdn.example/s2-index.mp3', "the index's when the collector has none")
  assert.equal(at(2).duration, null)
  assert.equal(at(7).url, null, 'neither: null, never an empty string')
  assert.equal(at(0).show.single, false, 'two tracks')
  assert.equal(at(7).show.single, false, 'no index row is never a single')
  const short = await getJson(oneApi.onRequestGet, env, '/api/v1/playlists/pl-short', { guid: 'pl-short' })
  assert.equal(short.songs[0].show.single, true, 'a track count of 1')
  const big = await getJson(oneApi.onRequestGet, env, '/api/v1/playlists/pl-big?after=-1&limit=500', { guid: 'pl-big' })
  assert.equal(big.songs.length, 230); assert.equal(big.next, null)
  const fifty = await getJson(oneApi.onRequestGet, env, '/api/v1/playlists/pl-big?limit=50', { guid: 'pl-big' })
  assert.equal(fifty.songs.length, 50); assert.equal(fifty.next, 49 * 3)
  for (const bad of ['0', '501', 'x', '-5']) {
    const r = await oneApi.onRequestGet(ctx(env, `/api/v1/playlists/pl-big?limit=${bad}`, { guid: 'pl-big' }))
    assert.equal(r.status, 400, `limit=${bad}`)
  }
  const dir = await listApi.onRequestGet(ctx(env, '/api/v1/playlists?limit=100'))
  assert.ok(Number(dir.headers.get('X-OB-Rows-Read')) > 0, 'the cost header on the directory')
})

await check('changed (OB-back\'s playlists.changed_at, 2026-12-20): on the directory and the record when D1 has it; null, with language kept, when it does not', async () => {
  const before = makeEnv(makeDb())
  const dir0 = await getJson(listApi.onRequestGet, before, '/api/v1/playlists?limit=100')
  const long0 = dir0.playlists.find((p) => p.guid === 'pl-long')
  assert.equal(long0.changed, null, 'no column: null')
  assert.equal(long0.language, 'en', 'no column: the round-two facts still read (not the round-one fallback)')
  const db = makeDb()
  try { db.exec('ALTER TABLE playlists ADD COLUMN changed_at INTEGER') } catch (e) { if (!/duplicate column/.test(e.message)) throw e }
  db.prepare('UPDATE playlists SET changed_at = ? WHERE playlist_guid = ?').run(1797700000, 'pl-long')
  const env = makeEnv(db)
  const dir = await getJson(listApi.onRequestGet, env, '/api/v1/playlists?limit=100')
  assert.equal(dir.playlists.find((p) => p.guid === 'pl-long').changed, 1797700000)
  assert.equal(dir.playlists.find((p) => p.guid === 'pl-short').changed, null, 'a NULL stamp reads null')
  const one = await getJson(oneApi.onRequestGet, env, '/api/v1/playlists/pl-long', { guid: 'pl-long' })
  assert.equal(one.playlist.changed, 1797700000, 'the playlist record carries it too')
})

await check('non_music (OB-back\'s playlists.non_music, 2026-12-20): on the directory and the record when D1 has it; null, with changed kept, when it does not', async () => {
  const db0 = makeDb()
  try { db0.exec('ALTER TABLE playlists ADD COLUMN changed_at INTEGER') } catch (e) { if (!/duplicate column/.test(e.message)) throw e }
  // The collector's schema has carried non_music since 2026-12-27 (d3fbaeaf),
  // so a D1 without it is modelled as D1 answers: any select naming it fails
  // with "no such column".
  const realPrepare = db0.prepare.bind(db0)
  db0.prepare = (q) => { if (/non_music/.test(q)) throw new Error('D1_ERROR: no such column: p.non_music: SQLITE_ERROR'); return realPrepare(q) }
  db0.prepare('UPDATE playlists SET changed_at = ? WHERE playlist_guid = ?').run(1797700000, 'pl-long')
  const dir0 = await getJson(listApi.onRequestGet, makeEnv(db0), '/api/v1/playlists?limit=100')
  const long0 = dir0.playlists.find((p) => p.guid === 'pl-long')
  assert.equal(long0.non_music, null, 'no column: null')
  assert.equal(long0.changed, 1797700000, 'no column: changed still reads (one step down, not two)')
  const db = makeDb()
  try { db.exec('ALTER TABLE playlists ADD COLUMN changed_at INTEGER') } catch (e) { if (!/duplicate column/.test(e.message)) throw e }
  try { db.exec('ALTER TABLE playlists ADD COLUMN non_music INTEGER') } catch (e) { if (!/duplicate column/.test(e.message)) throw e }
  db.prepare('UPDATE playlists SET non_music = ? WHERE playlist_guid = ?').run(2, 'pl-long')
  db.prepare('UPDATE playlists SET non_music = 0 WHERE playlist_guid = ?').run('pl-big')
  const env = makeEnv(db)
  const dir = await getJson(listApi.onRequestGet, env, '/api/v1/playlists?limit=100')
  assert.equal(dir.playlists.find((p) => p.guid === 'pl-long').non_music, 2)
  assert.equal(dir.playlists.find((p) => p.guid === 'pl-big').non_music, 0, 'zero is a count, not a missing value')
  assert.equal(dir.playlists.find((p) => p.guid === 'pl-short').non_music, null, 'a NULL count reads null')
  const one = await getJson(oneApi.onRequestGet, env, '/api/v1/playlists/pl-long', { guid: 'pl-long' })
  assert.equal(one.playlist.non_music, 2, 'the playlist record carries it too')
})

await check('sections: a heading wherever the label changes, carried across a page boundary, never repeated', async () => {
  const env = makeEnv(makeDb())
  const a = await shared.playlistSongs(env, 'pl-big')
  assert.equal(a.section_before, null, 'a first page continues nothing')
  const headings = (html) => [...html.matchAll(/<h3 class="pl-section-title">([^<]*)<\/h3>/g)].map((m) => m[1])
  assert.deepEqual(headings(rowMod.songRowsHtml(a.songs)), ['Edition 3', 'Edition 2'])
  const b = await getJson(oneApi.onRequestGet, env, `/api/v1/playlists/pl-big?after=${a.next}`, { guid: 'pl-big' })
  assert.equal(b.section_before, 'Edition 2', 'the second page continues Edition 2')
  const bHtml = rowMod.songRowsHtml(b.songs, { sectionBefore: b.section_before })
  assert.deepEqual(headings(bHtml), ['Edition 1'], 'no second "Edition 2" at the top of page two')
  assert.ok(!bHtml.startsWith('<li class="pl-section"'), 'page two opens on a song, mid-section')
  const c = await getJson(oneApi.onRequestGet, env, `/api/v1/playlists/pl-big?after=${b.next}`, { guid: 'pl-big' })
  const cHtml = rowMod.songRowsHtml(c.songs, { sectionBefore: c.section_before })
  assert.ok(cHtml.startsWith('<li class="pl-section"'), 'page three opens on a new section, so its heading leads')
  // ⚠️ The Coordinator's case: a section label is third-party feed text.
  assert.ok(!cHtml.includes('<img src=x'), 'a hostile label renders inert')
  assert.ok(cHtml.includes('&lt;img src=x onerror=alert(1)&gt;'))
  const page = await (await onePage.onRequestGet(ctx(env, '/playlist/pl-big', { guid: 'pl-big' }))).text()
  assert.deepEqual(headings(page), ['Edition 3', 'Edition 2'], 'the page\'s first page, the same headings')
})

await check('a song row boosts the SONG: its own album guid and feed, never the playlist', async () => {
  const { songs } = await shared.playlistSongs(makeEnv(makeDb()), 'pl-long')
  const html = rowMod.songRowsHtml(songs)
  assert.ok(!html.includes('pl-long'), 'the playlist guid is on no row')
  assert.match(html, /data-guid="s1" data-show-guid="alb-a" data-feed-url="https:\/\/feed.example\/a.xml"/)
  assert.match(html, /href="\/episode\/x1\?show=alb-x" rel="nofollow"/, 'a song we lack links with its album, nofollow')
  assert.match(html, /Nostr Boosts: 1,000 sats · 2 boosts · 2 boosters/)
})

await check('a playlist song with no declared medium boosts as a track, and its heart declares nothing', () => {
  const s = { guid: 'u1', title: 'Unknown song', in_index: false, show: { guid: 'alb-u', title: '', medium: null, feed: 'https://f.example/u.xml' } }
  const html = rowMod.songRowHtml(s)
  assert.match(html, /data-noun="track"/)
  assert.ok(!html.includes('data-fav-medium'))
  assert.ok(html.includes('🎵') && !html.includes('🎙'))
})

await check('result-row: with no options a song row is /search\'s, byte for byte', () => {
  const e = { guid: 'i1', title: 'T', show: { guid: 'g1', title: 'A', medium: 'music', author: 'X', feed: 'https://f.example/x.xml' } }
  assert.equal(resultRow.episodeRowHtml(e, {}), resultRow.episodeRowHtml(e))
})

// ── The page ────────────────────────────────────────────────────────────────
console.log('the page')

await check('/playlist/<guid>: the album page\'s order, hero, songs, the Nostr Community, the boosts, the value block', async () => {
  const db = makeDb()
  const r = await onePage.onRequestGet(ctx(makeEnv(db), '/playlist/pl-long', { guid: 'pl-long' }))
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('X-Frame-Options'), 'DENY', 'PAGE_HEADERS')
  const html = await r.text()
  const at = (id) => html.indexOf(`id="${id}"`)
  assert.ok(at('songs') > 0 && at('songs') < at('community') && at('community') < at('boosts') && at('boosts') < at('value-block'), 'songs, community, boosts, value block')
  assert.ok(!html.includes('id="community-shows"') && !html.includes('id="podroll"'), 'no other albums, no community-also-boosts')
  // The community: everyone who boosted a song on it, the brute force's set.
  const boosters = new Set(creditedRows(db).filter((x) => ['s1', 's2'].includes(x.item_guid)).map((x) => x.booster_pubkey))
  assert.equal(boosters.size, 2)
  const sec = html.slice(at('community'), at('boosts'))
  for (const p of boosters) assert.ok(sec.includes(p) || sec.includes('npub1'), 'each booster on the wall')
  // The boosts, newest first: e2 (s1, newer) before e1 before e3.
  const bsec = html.slice(at('boosts'), at('value-block'))
  const ids = ['e2', 'e1', 'e3'].map((e) => bsec.indexOf(e))
  assert.ok(ids.every((i) => i > 0) && ids[0] < ids[1] && ids[1] < ids[2], 'newest first')
  assert.match(html, /<!-- rows read: community \d+, boosts \d+ \(community_songs \d+, community_direct \d+, boosts_songs \d+, boosts_direct \d+\) -->/)
  assert.match(html, /T?#\d+ on the Playlist Charts/, 'its place on the chart')
  assert.ok(html.includes('href="/music/playlists" data-show-back'))
  assert.ok(!/Episode \d|#\d+ Episode/.test(html), 'no episode number')
})

await check('the page\'s boost query selects b.client_id, like all four detail pages', () => {
  assert.match(shared.PLAYLIST_BOOSTS_SQL, /b\.client_id/)
})

await check('source_feed: a show we carry is "Drawn from"; a javascript: one is never a link', async () => {
  const long = await (await onePage.onRequestGet(ctx(makeEnv(makeDb()), '/playlist/pl-long', { guid: 'pl-long' }))).text()
  assert.match(long, /Drawn from <a href="\/show\/alb-a">Album A<\/a>/)
  // ⚠️ The Coordinator's case: source_feed is third-party feed text.
  const env = makeEnv(makeDb())
  const short = await (await onePage.onRequestGet(ctx(env, '/playlist/pl-short', { guid: 'pl-short' }))).text()
  assert.ok(!short.includes('Drawn from') && !short.includes('href="javascript:'), 'no link from a javascript: source feed')
  const j = await getJson(listApi.onRequestGet, env, '/api/v1/playlists')
  assert.equal(j.playlists.find((p) => p.guid === 'pl-short').source_feed, null, 'and the API never hands one out')
  assert.equal(j.playlists.find((p) => p.guid === 'pl-long').source_feed, 'https://feed.example/a.xml')
})

await check('the page: the description\'s javascript: link is text; the value block shows names and shares, never an address', async () => {
  const html = await (await onePage.onRequestGet(ctx(makeEnv(makeDb()), '/playlist/pl-long', { guid: 'pl-long' }))).text()
  assert.ok(!html.includes('href="javascript:'))
  assert.ok(html.includes('<a href="https://good.example/x" target="_blank" rel="noopener noreferrer">good</a>'))
  assert.match(html, /Curator<\/span> <span class="pl-value-pct">90%/)
  assert.ok(!html.includes('02ab') && !html.includes('Fee</span>'))
})

await check('/playlist/<guid>: the first page and Show More; the owner links their /booster page; gone, unknown and excluded are 404s', async () => {
  const big = await (await onePage.onRequestGet(ctx(makeEnv(makeDb()), '/playlist/pl-big', { guid: 'pl-big' }))).text()
  assert.equal((big.match(/class="cs-row"/g) || []).length, 100)
  assert.match(big, /data-pl-more data-after="297"/)
  // ⚠️ Inside the scroller, as its last item (Reed, 2026-12-19): a button
  // below the 32rem box grew a list nobody could see grow.
  const list = big.slice(big.indexOf('<ul class="ep-list cs-list" data-pl-songs>'))
  const end = list.indexOf('</ul>')
  assert.ok(list.indexOf('data-pl-more') > 0 && list.indexOf('data-pl-more') < end, 'Show More is inside the songs list')
  assert.match(list.slice(0, end + 5), /<li class="pl-more"><button[^>]*data-pl-more[^>]*>Show More Songs<\/button><\/li><\/ul>$/, 'and its last item')
  const long = await (await onePage.onRequestGet(ctx(makeEnv(makeDb()), '/playlist/pl-long', { guid: 'pl-long' }))).text()
  assert.ok(!long.includes('data-pl-more') && !long.includes('class="pl-more"'), 'a one-page list has no Show More at all')
  const short = await (await onePage.onRequestGet(ctx(makeEnv(makeDb()), '/playlist/pl-short', { guid: 'pl-short' }))).text()
  assert.ok(short.includes(`href="/booster/${REED_NPUB}"`))
  for (const g of ['pl-gone', 'nope', 'pl-excl']) {
    assert.equal((await onePage.onRequestGet(ctx(makeEnv(makeDb()), `/playlist/${g}`, { guid: g }))).status, 404, g)
  }
})

// ── The routes ──────────────────────────────────────────────────────────────
console.log('the routes')

await check('/playlists is a 301 to /music/playlists, the query carried', async () => {
  const r = await oldPage.onRequestGet(ctx(makeEnv(makeDb()), '/playlists?range=1m'))
  assert.equal(r.status, 301)
  assert.equal(r.headers.get('Location'), '/music/playlists?range=1m')
})

await check('/music/playlists: a Music charts view, its panel active and its tab current, in Reed\'s order: Songs Playlists Albums Artists (2026-12-19)', async () => {
  const r = await musicPage.onRequestGet({ ...ctx(makeEnv(makeDb()), '/music/playlists'), params: { path: ['playlists'] } })
  assert.equal(r.status, 200)
  const html = await r.text()
  assert.match(html, /<body data-page="music" data-view="playlists" data-active-feed="playlists-global">/)
  assert.match(html, /<section class="feed-panel is-active" id="panel-playlists"/)
  assert.match(html, /href="\/music\/playlists" data-view="playlists" aria-current="page"/)
  const tabs = [...html.matchAll(/<a href="\/music\/(\w+)" data-view="\w+"/g)].map((m) => m[1])
  assert.deepEqual(tabs.slice(0, 4), ['songs', 'playlists', 'albums', 'artists'])
  assert.match(html, /<title>Music Charts: Playlists/)
})

// ── Before the collector's first sync ───────────────────────────────────────
console.log('no tables yet')

await check('no tables: the API says pending, the pages 404, the rail and the section render nothing', async () => {
  const env = () => makeEnv(makeDb({ tables: false }))
  const r = await listApi.onRequestGet(ctx(env(), '/api/v1/playlists'))
  assert.equal(r.status, 200)
  const j = await r.json(); assert.equal(j.count, 0); assert.equal(j.pending, true)
  assert.equal((await onePage.onRequestGet(ctx(env(), '/playlist/pl-long', { guid: 'pl-long' }))).status, 404)
  assert.equal((await oneApi.onRequestGet(ctx(env(), '/api/v1/playlists/pl-long', { guid: 'pl-long' }))).status, 404)
  const rail = await home.RAILS.playlists(env(), {})
  assert.equal(rail.html, '', 'the rail is an empty section, hidden by .rail:empty')
  const b = await (await boosterPage.onRequestGet(ctx(env(), `/booster/${REED_NPUB}`, { npub: REED_NPUB }))).text()
  assert.ok(!b.includes('id="playlists"'))
})

// ── The rail, /booster, /show, the nav ──────────────────────────────────────
console.log('the rail, /booster, /show')

await check('the rail: the chart\'s all-time order, each tile "N songs", its heading the Playlists chart; the fifth rail, under #40HPW', async () => {
  const db = makeDb()
  const { html, lead } = await home.RAILS.playlists(makeEnv(db), {})
  assert.equal(lead, null, 'no hero slide')
  assert.ok(html.startsWith('<div class="rail-head"><h2 id="rail-playlists"><a href="/music/playlists">Discover Playlists</a></h2>'))
  assert.deepEqual([...html.matchAll(/href="\/playlist\/([^"]+)"/g)].map((m) => m[1]), bruteChartOrder(bruteFigures(db)))
  assert.match(html, /5 songs/)
  assert.ok(!html.includes('Curated by') && !html.includes('Made on'), 'the size, not the curator')
  const index = read('index.html')
  const order = home.railOrder(index)
  assert.equal(order[order.indexOf('hpw-week') + 1], 'playlists', 'the fifth rail, under #40HPW (Reed, 2026-12-19)')
  const all = [...index.matchAll(/data-rail="([a-z0-9-]+)"/g)].map((m) => m[1])
  assert.ok(all.indexOf('playlists') === 4 && all.indexOf('playlists') < all.indexOf('personal'), 'the fifth rail, above the personal rails: a signed-out visitor sees it')
})

await check('/booster: the owner\'s page lists their playlist under #playlists, after #favorites; others get nothing', async () => {
  const html = await (await boosterPage.onRequestGet(ctx(makeEnv(makeDb()), `/booster/${REED_NPUB}`, { npub: REED_NPUB }))).text()
  assert.match(html, /id="playlists"/)
  assert.ok(html.indexOf('id="favorites"') < html.indexOf('id="playlists"'))
  assert.match(html, /data-pl-row data-guid="pl-short"/)
  const other = 'npub1fw59pnuf8w34gkmrsdeg3we2z4fapjxcy8476dkethwv8rj2uuuqdf24e3'
  const none = await (await boosterPage.onRequestGet(ctx(makeEnv(makeDb()), `/booster/${other}`, { npub: other }))).text()
  assert.ok(!none.includes('id="playlists"'))
})

/* booster-page.js#personalSection, the SHIPPED source, run against a page
   stand-in that models the two things it uses: querySelector on a
   data-attribute, and after() moving a node into the sibling order. */
function boosterOrder(present, make) {
  const src = read('assets/js/booster-page.js')
  const start = src.indexOf('function personalSection(id, key) {')
  assert.ok(start > 0, 'personalSection is where it was')
  let depth = 0, end = start
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) { end = i + 1; break }
  }
  const order = []
  const node = (id, ds) => {
    const n = { id, dataset: ds, className: '', innerHTML: '', after(x) { const k = order.indexOf(this); const j = order.indexOf(x); if (j >= 0) order.splice(j, 1); order.splice(order.indexOf(this) + 1, 0, x) } }
    return n
  }
  const attr = (k) => 'data-' + k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())
  for (const id of present) order.push(node(id, { ['booster' + id[0].toUpperCase() + id.slice(1)]: '' }))
  const document = {
    createElement: () => node('', {}),
    querySelector: (sel) => order.find((n) => Object.keys(n.dataset).some((k) => `[${attr(k)}]` === sel)) || null,
  }
  const personalSection = new Function('document', `${src.slice(start, end)}; return personalSection`)(document)
  for (const [id, key] of make) personalSection(id, key)
  return order.map((n) => n.id)
}

await check('/booster: the owner\'s browser-made rails go after #playlists, so it stays directly under Favorite Music (Reed, 2026-12-19)', () => {
  const both = [['latest', 'boosterLatest'], ['recommended', 'boosterRecommended']]
  assert.deepEqual(boosterOrder(['favorites', 'playlists', 'shows', 'boosts'], both), ['favorites', 'playlists', 'latest', 'recommended', 'shows', 'boosts'])
  assert.deepEqual(boosterOrder(['favorites', 'shows', 'boosts'], both), ['favorites', 'latest', 'recommended', 'shows', 'boosts'], 'no playlists: after Favorites, as before')
  assert.deepEqual(boosterOrder(['favorites', 'playlists', 'boosts'], [['recommended', 'boosterRecommended']]), ['favorites', 'playlists', 'recommended', 'boosts'], 'no #latest: #recommended after #playlists')
  assert.deepEqual(boosterOrder(['favorites', 'playlists', 'boosts'], [['recommended', 'boosterRecommended'], ['latest', 'boosterLatest']]), ['favorites', 'playlists', 'latest', 'recommended', 'boosts'], '#latest painted second still lands first')
})

await check('/show/<playlist guid> is a 302 to /playlist/<guid>; a gone playlist and an ordinary miss are not', async () => {
  const r = await showPage.onRequestGet(ctx(makeEnv(makeDb()), '/show/pl-long', { guid: 'pl-long' }))
  assert.equal(r.status, 302)
  assert.equal(r.headers.get('Location'), '/playlist/pl-long')
  assert.notEqual((await showPage.onRequestGet(ctx(makeEnv(makeDb()), '/show/pl-gone', { guid: 'pl-gone' }))).status, 302)
  assert.notEqual((await showPage.onRequestGet(ctx(makeEnv(makeDb()), '/show/nothing-here', { guid: 'nothing-here' }))).status, 302)
})

await check('the nav names /music/playlists in the Music menu and the Music ribbon, and /playlists nowhere', () => {
  const nav = read('partials/nav.html')
  assert.equal((nav.match(/<a href="\/music\/playlists">Music Playlists<\/a>/g) || []).length, 2)
  assert.ok(!nav.includes('href="/playlists"'))
})

// ── Round four (Reed's walkthrough, 2026-12-19) ─────────────────────────────
console.log('round four')

await check('#boosts goes live: the page starts the relay watch on the playlist\'s own guid, its band off, and the state carries the label option', async () => {
  const page = read('assets/js/playlist-page.js')
  assert.match(page, /startLiveBoosts\(live && \{/)
  assert.match(page, /\{ '#i': \[`podcast:guid:\$\{GUID\}`\] \}/)
  assert.match(page, /boostSectionEl\.querySelector\('\[data-bs-controls\]'\)\?\.remove\(\)/, 'no band without a corpus behind it')
  const html = await (await onePage.onRequestGet(ctx(makeEnv(makeDb()), '/playlist/pl-long', { guid: 'pl-long' }))).text()
  const state = JSON.parse(html.match(/<script type="application\/json" data-boost-state>([\s\S]*?)<\/script>/)[1])
  assert.equal(state.row.playlistVia, true, 'a live row is built with the label option, as the server rows are')
})

await check('a live boost\'s label, off both of the real note shapes and off the index\'s row', async () => {
  // The browser module, its nostr-tools import pointed at the package (the
  // arrangement test-live-boosts.mjs uses).
  const NT = new URL('../login-widget/node_modules/nostr-tools/lib/esm/index.js', import.meta.url).href
  const liveSrc = read('assets/js/live-boosts.js').replace(/from '\/assets\/widgets\/nostr-tools\.js[^']*'/, `from '${NT}'`)
  const L = await import('data:text/javascript;base64,' + Buffer.from(liveSrc, 'utf8').toString('base64'))
  const { buildExternalNoteTemplate } = await import('../login-widget/src/lib/externalBoostagram.js')
  const note = (over) => ({ ...buildExternalNoteTemplate({ paidSats: 100, legsPaid: 1, legsTotal: 1, message: '', showTitle: 'S', episodeTitle: '', bmbUrl: '', ...over }), id: 'f'.repeat(64), pubkey: 'a'.repeat(64) })
  // A boost to the playlist itself: its podcast:guid and k, no item.
  const direct = L.recordFromEvent(note({ podcastGuid: 'pl-long', itemGuid: '' }))
  assert.equal(rowMod.playlistViaOf(direct, 'pl-long'), 'direct')
  // A song boosted from the page: the song's pairs, the playlist's guid last.
  const through = L.recordFromEvent(note({ podcastGuid: 'alb-a', itemGuid: 's1', episodeTitle: 'Song One', playlistGuid: 'pl-long' }))
  assert.equal(through.podcast.guid, 'alb-a', 'the card\'s show is the song\'s album')
  assert.equal(rowMod.playlistViaOf(through, 'pl-long'), 'song')
  // The index's row before the collector's tick: filed under the playlist, the song its item.
  assert.equal(rowMod.playlistViaOf({ id: 'x', podcast: { guid: 'pl-long' }, episode: { guid: 's1' } }, 'pl-long'), 'song')
  // An ordinary song boost, or another playlist's: no label.
  assert.equal(rowMod.playlistViaOf(L.recordFromEvent(note({ podcastGuid: 'alb-a', itemGuid: 's1' })), 'pl-long'), null)
  assert.equal(rowMod.playlistViaOf(through, 'pl-other'), null)
  // The row the live card is drawn with carries it, and the label shows.
  const rows = boostList.rowsFromRecords([{ ...direct, pl_via: 'direct' }, { ...through, pl_via: 'song' }])
  const html = boostList.boostRows(rows, new Map(), { noun: 'song', showTarget: true, showShow: true, playlistVia: true })
  assert.match(html, /A boost to this playlist/); assert.match(html, /via this playlist/)
  assert.ok(!/pl_via/.test(JSON.stringify(boostList.rowsFromRecords([{ id: 'y', ts: 1, podcast: {}, episode: {}, booster: {} }]))), 'absent everywhere else')
})

await check('/booster#playlists rows carry the card\'s verbs by the card\'s rules: the heart where Podcast Index holds it, the pill where its feed has a value block', async () => {
  const db = makeDb({ inPi: true })
  // Long List (held, with a value block) becomes Reed's too, beside Short List (neither).
  db.prepare("UPDATE playlists SET owner_pubkey = ? WHERE playlist_guid = 'pl-long'").run(REED_HEX)
  const html = await (await boosterPage.onRequestGet(ctx(makeEnv(db), `/booster/${REED_NPUB}`, { npub: REED_NPUB }))).text()
  const sec = html.slice(html.indexOf('id="playlists"'))
  const rowOf = (g) => { const i = sec.indexOf(`data-pl-row data-guid="${g}"`); return sec.slice(i, sec.indexOf('</li>', i)) }
  const long = rowOf('pl-long'), short = rowOf('pl-short')
  assert.match(long, /data-fav="show" data-fav-id="podcast:guid:pl-long" data-fav-medium="musicL"/)
  assert.match(long, /data-rr data-feed-url="https:\/\/v4vmusic.com\/playlist\/long.xml" data-noun="playlist"/)
  assert.match(long, /class="ob-boost-pill" hidden data-rr-boost="show"/)
  assert.ok(!short.includes('data-fav') && !short.includes('ob-boost-pill'), 'not held, no value block: neither')
  const bp = read('assets/js/booster-page.js')
  assert.match(bp, /if \(row\) onShowBoost\(row, btn\)/, 'paid by the album card\'s handler')
})

await check('/booster Favorite Music names playlists in its line', async () => {
  const html = await (await boosterPage.onRequestGet(ctx(makeEnv(makeDb()), `/booster/${REED_NPUB}`, { npub: REED_NPUB }))).text()
  assert.ok(html.includes('The artists, albums, playlists and songs this member favorited'))
})

console.log('round five')

await check('the hero zaps the maker where it offers no Boost: hidden, the maker\'s key, "Zap <name>" escaped or "Zap the Curator"; never beside a Boost, never without a key', async () => {
  const heroOf = (html) => html.slice(html.indexOf('<div class="show-actions">'), html.indexOf('</div>', html.indexOf('<div class="show-actions">')))
  // Short List: no value block, Reed's key, no profile row: the fallback label.
  const db = makeDb()
  const plain = heroOf(await (await onePage.onRequestGet(ctx(makeEnv(db), '/playlist/pl-short', { guid: 'pl-short' }))).text())
  assert.match(plain, new RegExp(`<button type="button" class="btn btn-boost" data-pl-zap data-pubkey="${REED_HEX}" data-label="Zap the Curator" hidden>`))
  assert.ok(plain.includes('Zap the Curator') && !plain.includes('data-pl-boost-target'), 'a zap, no Boost')
  assert.ok(!/Boost/.test(plain.slice(plain.indexOf('data-pl-zap'), plain.indexOf('</button>', plain.indexOf('data-pl-zap')))), 'never called a boost')
  // With a profile: its display name, escaped (feed and kind 0 text are hostile).
  db.prepare('INSERT INTO profiles(pubkey, name, display_name) VALUES(?,?,?)').run(REED_HEX, 'reed', '<b>Reed</b> & "co"')
  const named = heroOf(await (await onePage.onRequestGet(ctx(makeEnv(db), '/playlist/pl-short', { guid: 'pl-short' }))).text())
  assert.ok(named.includes('data-label="Zap &lt;b&gt;Reed&lt;/b&gt; &amp; &quot;co&quot;"'), 'the label attribute, escaped')
  assert.ok(!named.includes('<b>Reed'), 'no markup from a profile')
  // A playlist with a value block offers its Boost and no zap, whoever made it.
  db.prepare("UPDATE playlists SET owner_pubkey = ? WHERE playlist_guid = 'pl-long'").run(REED_HEX)
  const boostable = heroOf(await (await onePage.onRequestGet(ctx(makeEnv(db), '/playlist/pl-long', { guid: 'pl-long' }))).text())
  assert.ok(boostable.includes('data-pl-boost-target') && !boostable.includes('data-pl-zap'), 'Boost, never beside a zap')
  // No block and no maker's key: neither.
  const wide = heroOf(await (await onePage.onRequestGet(ctx(makeEnv(db), '/playlist/pl-wide', { guid: 'pl-wide' }))).text())
  assert.ok(!wide.includes('data-pl-zap') && !wide.includes('data-pl-boost-target'), 'no key, no zap')
  // A malformed key in the feed's row never reaches the attribute.
  db.prepare("UPDATE playlists SET owner_pubkey = 'zz\"><script>' WHERE playlist_guid = 'pl-wide'").run()
  const bad = await (await onePage.onRequestGet(ctx(makeEnv(db), '/playlist/pl-wide', { guid: 'pl-wide' }))).text()
  assert.ok(!bad.includes('data-pl-zap'), 'not a 64-hex key, no button')
})

// The browser's zap module itself, its imports stood in for: the Primal profile
// read and the relay list are boosts-thread.js's; the rest are UI.
const zapSrc = read('assets/js/boost-actions.js')
  .replace(/^import \{[\s\S]*?\} from '\/assets\/js\/boosts-thread\.js[^']*'\n/m, `
const STATIC_RELAYS = ['wss://relay.example']
const configureBoostsThread = () => {}
const fetchProfilesFromPrimal = async (pks) => globalThis.__primal(pks)
const getCachedProfile = (pk) => globalThis.__profiles.get(pk) || null
const setCachedProfile = (pk, raw) => { globalThis.__profiles.set(pk, raw) }
const registerEvent = () => {}
`)
  .replace(/^import \{ nip19 \} from .*\n/m, 'const nip19 = {}\n')
  .replace(/^import \{ attachMentionPicker \} from .*\n/m, 'const attachMentionPicker = () => ({ expand: () => \'\' })\n')
  .replace(/^import \{ reportButton \} from .*\n/m, 'const reportButton = () => null\n')
  + '\nexport { performZap, fetchPayRequest }\n'
assert.ok(!/^import /m.test(zapSrc), 'every import stood in for')
const Z = await import('data:text/javascript;base64,' + Buffer.from(zapSrc, 'utf8').toString('base64'))
const MAKER = 'b'.repeat(64)
function zapWorld({ profile = { lud16: 'ex@getalby.com', name: 'Lady Ex' }, pay = {}, ok = true } = {}) {
  const fetched = []
  globalThis.__profiles = new Map()
  globalThis.__primal = async () => new Map(profile ? [[MAKER, profile]] : [])
  globalThis.fetch = async (url) => {
    fetched.push(String(url))
    if (!ok) return { ok: false, json: async () => ({}) }
    if (String(url).includes('/.well-known/lnurlp/')) {
      return { ok: true, json: async () => ({ tag: 'payRequest', allowsNostr: true, nostrPubkey: 'c'.repeat(64), callback: 'https://getalby.com/cb', minSendable: 1000, maxSendable: 1e11, ...pay }) }
    }
    return { ok: true, json: async () => ({ pr: 'lnbc1u1pfake' }) }
  }
  return fetched
}

await check('the reveal check: a zap endpoint (allowsNostr and a 64-hex nostrPubkey) behind the maker\'s kind 0 lud16, or no button', async () => {
  let fetched = zapWorld()
  const t = await Z.resolveZapTarget(MAKER)
  assert.equal(t.profile.lud16, 'ex@getalby.com'); assert.equal(t.info.allowsNostr, true)
  assert.deepEqual(fetched, ['https://getalby.com/.well-known/lnurlp/ex'])
  zapWorld({ pay: { allowsNostr: false } }); assert.equal(await Z.resolveZapTarget(MAKER), null, 'no Nostr zaps')
  zapWorld({ pay: { nostrPubkey: undefined } }); assert.equal(await Z.resolveZapTarget(MAKER), null, 'no receipt key')
  zapWorld({ pay: { nostrPubkey: 'nothex' } }); assert.equal(await Z.resolveZapTarget(MAKER), null, 'a malformed receipt key')
  zapWorld({ pay: { tag: 'withdrawRequest' } }); assert.equal(await Z.resolveZapTarget(MAKER), null, 'not a pay request')
  zapWorld({ pay: { callback: 'http://getalby.com/cb' } }); assert.equal(await Z.resolveZapTarget(MAKER), null, 'a callback that is not https')
  fetched = zapWorld({ profile: { name: 'Dope' } }); assert.equal(await Z.resolveZapTarget(MAKER), null, 'no lud16 (Dope Ah Tracks\' maker)')
  assert.equal(fetched.length, 0, 'and nothing fetched')
  fetched = zapWorld(); assert.equal(await Z.resolveZapTarget('not-a-key'), null); assert.equal(fetched.length, 0, 'a bad key fetches nothing')
})

await check('the hostile-address rules, shared by the check and the zap: a bare host name, one @, the local part encoded', async () => {
  for (const lud16 of ['a@evil.example/x?y=', 'a@b@c.example', 'a@evil.example#frag', 'a@user:pass@evil.example', '@host.example', 'name@']) {
    const fetched = zapWorld({ profile: { lud16 } })
    assert.equal(await Z.resolveZapTarget(MAKER), null, lud16)
    assert.equal(fetched.length, 0, `${lud16}: nothing fetched`)
  }
  const fetched = zapWorld({ profile: { lud16: 'x/../y@pay.example:8443' } })
  await Z.resolveZapTarget(MAKER)
  assert.deepEqual(fetched, ['https://pay.example:8443/.well-known/lnurlp/x%2F..%2Fy'], 'the local part cannot leave the path')
})

await check('a profile zap is NIP-57\'s: one p (the maker), no e, no playlist tag; a note\'s zap still names its note', async () => {
  const signed = []
  globalThis.window = { LBLogin: { signEvent: async (t) => { signed.push(t); return { ...t, id: 'd'.repeat(64), sig: 'e'.repeat(128), pubkey: 'a'.repeat(64) } }, getNwcStatus: () => ({ connected: false }) } }
  try {
    const fetched = zapWorld()
    const res = await Z.performZap({ recipientLud16: 'ex@getalby.com', recipientPubkey: MAKER, recipientName: 'Lady Ex', targetEvent: { pubkey: MAKER, id: null }, amountSats: 100, message: '' })
    assert.equal(res.paid, false, 'no wallet here, so the invoice is handed back and nothing pays')
    const tags = signed[0].tags
    assert.equal(signed[0].kind, 9734)
    assert.deepEqual(tags.filter((t) => t[0] === 'p'), [['p', MAKER]])
    assert.ok(!tags.some((t) => t[0] === 'e' || t[0] === 'a' || t[0] === 'i'), 'no event, no playlist')
    assert.deepEqual(tags.find((t) => t[0] === 'amount'), ['amount', '100000'])
    assert.ok(fetched[1].startsWith('https://getalby.com/cb?'), 'the callback, after the pay request')
    await Z.performZap({ recipientLud16: 'ex@getalby.com', recipientPubkey: MAKER, recipientName: 'Lady Ex', targetEvent: { pubkey: MAKER, id: 'f'.repeat(64) }, amountSats: 100, message: '' })
    assert.deepEqual(signed[1].tags.filter((t) => t[0] === 'e'), [['e', 'f'.repeat(64)]], 'a boost note\'s zap is unchanged')
    // The shipped gate on window.LBLogin.signEvent takes the profile zap: the
    // request as the preview's modal built it for Lady Ex (2026-12-19), no `e`.
    const { checkSiteSignTemplate } = await import('../login-widget/src/lib/siteApi.js')
    checkSiteSignTemplate({ kind: 9734, content: '', tags: [['relays', 'wss://relay.ditto.pub', 'wss://nos.lol', 'wss://relay.fountain.fm', 'wss://relay.mostr.pub'], ['amount', '100000'], ['p', 'e6af5d4babdf9ae699794c7e3d4f91f3b8e95f853bba2459ac3f9f6f0fa82b66'], ['client', 'onlyboosts.social']] })
    checkSiteSignTemplate(signed[0])
    // The invoice-amount guard still stands in front of either wallet path.
    zapWorld(); globalThis.fetch = (orig => async (u) => String(u).includes('/cb') ? { ok: true, json: async () => ({ pr: 'lnbc2u1pfake' }) } : orig(u))(globalThis.fetch)
    await assert.rejects(Z.performZap({ recipientLud16: 'ex@getalby.com', recipientPubkey: MAKER, recipientName: 'Lady Ex', targetEvent: { pubkey: MAKER, id: null }, amountSats: 100, message: '' }), /different amount/)
  } finally { delete globalThis.window }
})

await check('the page reveals the zap only after the check, and opens the site\'s zap modal on the maker with no note', () => {
  const page = read('assets/js/playlist-page.js')
  const at = page.indexOf("querySelector?.('[data-pl-zap]')")
  assert.ok(at > 0, 'the page looks for the button')
  const block = page.slice(at, page.indexOf('\n}\n', at))
  assert.ok(block.indexOf('resolveZapTarget(pubkey)') < block.indexOf('plZap.hidden = false'), 'revealed only after the check')
  assert.match(block, /if \(!target \|\| !plZap\.isConnected\) return/, 'a failed check leaves it hidden')
  assert.match(block, /openZapModal\(\{ pubkey, id: null \}, \{ title, profile: target\.profile \}\)/)
  assert.ok(!/onShowBoost|onBoostClick/.test(block), 'never the boost path')
})

await check('a hidden heart is no neighbour: the boost pill keeps the right edge signed out', () => {
  const theme = read('assets/css/theme.css')
  assert.match(theme, /\.ob-fav-pill:where\(:not\(\[hidden\]\)\) \+ \.ob-boost-pill \{ margin-left: 0\.4rem; \}/)
  assert.ok(!/^\.ob-fav-pill \+ \.ob-boost-pill/m.test(theme), 'the old rule, which matched a hidden heart, is gone')
})

console.log(`\n${passed} passed, ${failed} failed`)

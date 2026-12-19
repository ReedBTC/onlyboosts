#!/usr/bin/env node
/**
 * Playlists, phase one (Reed, 2026-12-18; docs/playlists.md): the registry,
 * the figures and their two orders, the pages, the rail, /booster's section
 * and /show's redirect, run through the SHIPPED Functions over a node:sqlite
 * build of the real schema.sql plus the collector's two tables.
 *
 * ⚠️ THE FIGURES ARE CHECKED AGAINST A BRUTE-FORCE COUNT, not against numbers
 * written by hand: every playlist's songs, every credited boost on them, summed
 * in plain JavaScript and compared with what the SQL answers.
 *
 * ⚠️ EVERY DECOY HAS A JOB: a song listed twice (counts once), a split boost
 * (counted through boost_credits, at the song's share), a gone playlist (never
 * listed), a playlist with an owner key (the /booster section), hostile feed
 * text (escaped, and a javascript: image dropped), positions that skip (the
 * keyset pages), an excluded show's song (left off at the edge too).
 *
 * Run: node scripts/test-playlists.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8')

const shared = await import('../functions/_shared/playlists.js')
const rowMod = await import('../assets/js/playlist-row.js')
const resultRow = await import('../assets/js/result-row.js')
const listApi = await import('../functions/api/v1/playlists.js')
const oneApi = await import('../functions/api/v1/playlists/[guid].js')
const listPage = await import('../functions/playlists.js')
const onePage = await import('../functions/playlist/[guid].js')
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
// The collector's two tables, in the agreed shape. IF NOT EXISTS, so the test
// keeps running once OB-back's schema.sql carries them.
const PLAYLIST_DDL = `
CREATE TABLE IF NOT EXISTS playlists (
  playlist_guid TEXT PRIMARY KEY, feed_url TEXT, title TEXT, description TEXT, author TEXT, image TEXT, link TEXT,
  source TEXT, source_page TEXT, owner_pubkey TEXT, value_json TEXT, song_count INTEGER, updated INTEGER, fetched_at INTEGER,
  gone INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS playlist_items (
  playlist_guid TEXT NOT NULL, position INTEGER NOT NULL, feed_guid TEXT, item_guid TEXT, feed_url TEXT, medium TEXT,
  item_title TEXT, item_image TEXT, album_title TEXT, author TEXT, enclosure_url TEXT, duration INTEGER, resolved INTEGER,
  PRIMARY KEY (playlist_guid, position));
CREATE INDEX IF NOT EXISTS idx_playlist_items_item ON playlist_items(item_guid);`

// Reed's key, a known npub/hex pair (the footer's link).
const REED_HEX = '32092ec1a258c9f2c11a9a5bb53b127ca20941f1803dd7f6715050ff8e9fd13a'
const REED_NPUB = 'npub1xgyjasdztryl9sg6nfdm2wcj0j3qjs03sq7a0an32pg0lr5l6yaqxhgu7s'

const SOURCES_JSON = read('playlists.json')
// ⚠️ ONE EXCLUDES FILE FOR EVERY ENV: excludedGuids (_shared/podcast-index.js)
// keeps the first answer for five minutes, module-wide, as production does.
const EXCLUDES = { shows: [{ guid: 'alb-ex', reason: 'test' }, { guid: 'pl-excl', reason: 'test' }], episodes: [] }

function makeDb({ tables = true } = {}) {
  const db = new DatabaseSync(':memory:')
  db.exec(SCHEMA)
  // schema.sql carries the collector's playlist tables since OB-back's merge
  // (df2e5da5); "before the first sync" is a D1 without them.
  if (!tables) { db.exec('DROP TABLE IF EXISTS playlist_windows; DROP TABLE playlist_items; DROP TABLE playlists;'); return db }
  db.exec(PLAYLIST_DDL)
  // Albums and songs we hold.
  const show = db.prepare(`INSERT INTO podcasts(podcast_guid,title,image,feed_url,medium,author,boost_count,total_sats,booster_count) VALUES(?,?,?,?,?,?,?,?,?)`)
  show.run('alb-a', 'Album A', 'https://img.example/a.jpg', 'https://feed.example/a.xml', 'music', 'Artist A', 0, 0, 0)
  show.run('alb-b', 'Album B', 'https://img.example/b.jpg', 'https://feed.example/b.xml', 'music', 'Artist B', 0, 0, 0)
  show.run('host', 'A Host Show', null, 'https://feed.example/h.xml', 'podcast', 'Host', 0, 0, 0)
  const ep = db.prepare(`INSERT INTO episodes(item_guid,podcast_guid,title,image,total_sats,boost_count,booster_count) VALUES(?,?,?,?,?,?,?)`)
  ep.run('s1', 'alb-a', 'Song One', null, 1000, 2, 2)
  ep.run('s2', 'alb-a', 'Song Two', null, 500, 1, 1)
  ep.run('s3', 'alb-b', 'Song Three', null, 300, 1, 1)
  ep.run('h1', 'host', 'Host Episode', null, 700, 1, 1)
  // Boosts: s1 twice by two people, s2 once, s3 once, a split boost on the
  // host episode that credits s3 at 40%.
  const b = db.prepare(`INSERT INTO boosts(event_id,booster_pubkey,created_at,sats,podcast_guid,item_guid) VALUES(?,?,?,?,?,?)`)
  b.run('e1', 'pk1', 1796000000, 600, 'alb-a', 's1')
  b.run('e2', 'pk2', 1796000001, 400, 'alb-a', 's1')
  b.run('e3', 'pk1', 1796000002, 500, 'alb-a', 's2')
  b.run('e4', 'pk3', 1796000003, 300, 'alb-b', 's3')
  b.run('e5', 'pk4', 1796000004, 1000, 'host', 'h1')
  const c = db.prepare(`INSERT INTO boost_credits(event_id,role,podcast_guid,item_guid,sats,pct,method) VALUES(?,?,?,?,?,?,?)`)
  c.run('e5', 'track', 'alb-b', 's3', 400, 40, 'rss')
  c.run('e5', 'host', 'host', 'h1', 600, 40, 'rss')

  const pl = db.prepare(`INSERT INTO playlists(playlist_guid,feed_url,title,description,author,image,link,source,source_page,owner_pubkey,value_json,song_count,updated,fetched_at,gone)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  // Long: three songs (s1 listed twice), the most sats in all.
  pl.run('pl-long', 'https://v4vmusic.com/playlist/long.xml', 'Long List', 'A <b>long</b> one. <a href="javascript:alert(1)">bad</a> <a href="https://good.example/x">good</a>', 'Aaron', 'https://img.example/long.jpg', null, 'v4vmusic', 'https://v4vmusic.com/?playlist=abc', null,
    JSON.stringify({ type: 'lightning', method: 'keysend', recipients: [{ name: 'Curator', split: 90, address: '02ab' }, { name: 'App', split: 10, address: '03cd' }, { name: 'Fee', split: 1, fee: true }] }),
    4, 1796000000, 1796000500, 0)
  // Short: one hit song, the most sats per song.
  pl.run('pl-short', 'https://www.boostmebuddy.com/feeds/playlists/short.xml', 'Short <script>x</script> $& List', null, 'Reed', 'javascript:alert(1)', null, 'bmb', null, REED_HEX, null, 1, 1796000100, 1796000500, 0)
  // Gone: never listed.
  pl.run('pl-gone', 'https://example.com/gone.xml', 'Gone List', null, null, null, null, 'chadf', null, null, null, 1, 1, 1, 1)
  // Excluded by guid in excludes.json: computed, never listed.
  pl.run('pl-excl', 'https://example.com/excl.xml', 'Excluded List', null, null, null, null, 'chadf', null, null, null, 1, 1, 1, 0)
  // Big: 230 songs on skipping positions, none we hold, so the pages page.
  pl.run('pl-big', 'https://raw.example/big.xml', 'Big List', null, 'ChadF', null, null, 'chadf', null, null, null, 230, 1796000200, 1796000500, 0)

  const it = db.prepare(`INSERT INTO playlist_items(playlist_guid,position,feed_guid,item_guid,feed_url,medium,item_title,item_image,album_title,author,resolved) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
  it.run('pl-long', 0, 'alb-a', 's1', 'https://feed.example/a.xml', 'music', null, null, null, null, 1)
  it.run('pl-long', 2, 'alb-a', 's2', 'https://feed.example/a.xml', 'music', null, null, null, null, 1)
  it.run('pl-long', 5, 'alb-a', 's1', 'https://feed.example/a.xml', 'music', null, null, null, null, 1)
  it.run('pl-long', 7, 'alb-x', 'x1', 'https://feed.example/x.xml', 'music', 'Off Index Song', 'https://img.example/x.jpg', 'Album X', 'Artist X', 0)
  it.run('pl-long', 9, 'alb-ex', 'ex1', 'https://feed.example/ex.xml', 'music', 'Excluded Song', null, 'Excluded Album', 'Nobody', 0)
  it.run('pl-short', 0, 'alb-b', 's3', 'https://feed.example/b.xml', 'music', null, null, null, null, 1)
  it.run('pl-excl', 0, 'alb-a', 's2', 'https://feed.example/a.xml', 'music', null, null, null, null, 1)
  it.run('pl-gone', 0, 'alb-a', 's1', null, null, null, null, null, null, 1)
  for (let i = 0; i < 230; i++) {
    it.run('pl-big', i * 3, `feed-${i}`, `big-${i}`, `https://feed.example/${i}.xml`, i === 5 ? null : 'music', i === 7 ? null : `Big Song ${i}`, null, i === 7 ? null : `Big Album ${i}`, `Big Artist ${i}`, null)
  }
  return db
}

/* A D1 stub with D1's two call shapes (prepare().all() and prepare().bind().all()). */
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
        if (p === '/playlists') return new Response(read('playlists.html'), { headers: { 'Content-Type': 'text/html' } })
        if (p === '/' || p === '/index.html') return new Response(read('index.html'), { headers: { 'Content-Type': 'text/html' } })
        if (p === '/404') return new Response(read('404.html'), { headers: { 'Content-Type': 'text/html' } })
        return new Response('', { status: 404 })
      },
    },
    ...(kv ? { SIGN_RATELIMIT: kv } : {}),
  }
}
const ORIGIN = 'https://onlyboosts.social'
const ctx = (env, path, params = {}) => ({ request: new Request(ORIGIN + path), env, params, waitUntil: (p) => p })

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
  assert.equal(j.sources.find((s) => s.key === 'v4vmusic').feeds.length, 18)
  assert.equal(j.sources.find((s) => s.key === 'podtunes').feeds.length, 2)
})

await check('the credit line names where a playlist was made, or its curator', async () => {
  const src = await shared.playlistSources(makeEnv(makeDb()))
  assert.equal(shared.creditFor(src.get('v4vmusic')), 'Made on v4vmusic.com')
  assert.equal(shared.creditFor(src.get('bmb')), 'Made on Boost Me Bitch')
  assert.equal(shared.creditFor(src.get('chadf')), 'Curated by ChadF', 'a curated source is named for its curator')
})

// ── The figures ─────────────────────────────────────────────────────────────
console.log('the table')

/* Brute force: every playlist's distinct songs, every credited row on them. */
function bruteFigures(db) {
  const credits = db.prepare('SELECT * FROM boost_credits').all()
  const credited = new Set(credits.map((c) => c.event_id))
  const rows = [
    ...db.prepare('SELECT event_id, booster_pubkey, item_guid, sats FROM boosts').all().filter((b) => !credited.has(b.event_id)),
    ...credits.map((c) => ({ event_id: c.event_id, booster_pubkey: db.prepare('SELECT booster_pubkey FROM boosts WHERE event_id = ?').get(c.event_id).booster_pubkey, item_guid: c.item_guid, sats: c.sats })),
  ]
  const out = {}
  for (const p of db.prepare('SELECT playlist_guid, song_count FROM playlists WHERE COALESCE(gone,0) = 0').all()) {
    const songs = new Set(db.prepare('SELECT item_guid FROM playlist_items WHERE playlist_guid = ?').all(p.playlist_guid).map((r) => r.item_guid))
    const on = rows.filter((r) => songs.has(r.item_guid))
    const sats = on.reduce((s, r) => s + r.sats, 0)
    out[p.playlist_guid] = {
      sats, boosts: new Set(on.map((r) => r.event_id)).size, boosters: new Set(on.map((r) => r.booster_pubkey)).size,
      boosted_songs: new Set(on.map((r) => r.item_guid)).size, avg: p.song_count ? Math.round(sats / p.song_count) : 0,
    }
  }
  return out
}

await check('the figures equal a brute-force count: a song listed twice once, a split boost at the song\'s share', async () => {
  const db = makeDb()
  const t = await shared.computePlaylistTable(makeEnv(db))
  const want = bruteFigures(db)
  assert.deepEqual(t.rows.map((r) => r.guid).sort(), Object.keys(want).sort(), 'every playlist not gone, nothing else')
  for (const r of t.rows) {
    const w = want[r.guid]
    assert.deepEqual({ sats: r.sats, boosts: r.boosts, boosters: r.boosters, boosted_songs: r.boosted_songs, avg: r.avg }, w, r.guid)
  }
  const long = t.rows.find((r) => r.guid === 'pl-long')
  assert.equal(long.sats, 1500, 's1 (600 + 400) and s2 (500); s1 listed twice counts once')
  const short = t.rows.find((r) => r.guid === 'pl-short')
  assert.equal(short.sats, 700, 's3: its own 300 plus the 400 the split boost credits it')
  assert.equal(short.boosts, 2)
})

await check('the two orders: total puts the long list first, avg the short one', async () => {
  const t = await shared.computePlaylistTable(makeEnv(makeDb()))
  const ex = new Set(['pl-excl'])
  assert.deepEqual(shared.sortPlaylists(t.rows, 'total', ex).map((r) => r.guid), ['pl-long', 'pl-short', 'pl-big'])
  assert.deepEqual(shared.sortPlaylists(t.rows, 'avg', ex).map((r) => r.guid), ['pl-short', 'pl-long', 'pl-big'])
  assert.ok(shared.sortPlaylists(t.rows, 'total').some((r) => r.guid === 'pl-excl'), 'the exclusion is the caller\'s set')
  assert.equal(shared.playlistSortOf('nonsense'), 'total', 'an unknown order is the default')
})

await check('the browser\'s re-order is the edge\'s order (one comparator)', async () => {
  const t = await shared.computePlaylistTable(makeEnv(makeDb()))
  for (const sort of ['total', 'avg']) {
    const edge = shared.sortPlaylists(t.rows, sort).map((r) => r.guid)
    // (unfiltered on both sides: the comparator is what is under test)
    // What playlist-page.js reads off each row: the data attributes.
    const html = rowMod.playlistListHtml(t.rows)
    const recs = [...html.matchAll(/data-pl-row data-guid="([^"]*)" data-title="([^"]*)" data-sats="(\d+)" data-boosts="(\d+)" data-boosters="(\d+)" data-avg="(\d+)"/g)]
      .map((m) => ({ guid: m[1], title: m[2].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'), sats: +m[3], boosts: +m[4], boosters: +m[5], avg: +m[6] }))
    assert.equal(recs.length, t.rows.length)
    assert.deepEqual(recs.sort(rowMod.comparePlaylists(sort)).map((r) => r.guid), edge, sort)
  }
})

await check('owner_npub is an npub, never hex', async () => {
  const t = await shared.computePlaylistTable(makeEnv(makeDb()))
  const short = t.rows.find((r) => r.guid === 'pl-short')
  assert.equal(short.owner_npub, REED_NPUB)
  assert.ok(!JSON.stringify(t.rows).includes(REED_HEX), 'no hex key in any row')
})

await check('KV: computed once and put; a fresh hit is served without D1; a missing table is never kept', async () => {
  const store = new Map()
  const kv = { get: async (k, o) => (store.has(k) ? (o?.type === 'json' ? JSON.parse(store.get(k)) : store.get(k)) : null), put: async (k, v) => { store.set(k, v) } }
  const db = makeDb()
  const env = makeEnv(db, { kv })
  const first = await shared.playlistTable({ env })
  assert.ok(store.has(shared.PLAYLIST_TABLE_KEY))
  let asked = 0
  const counting = { ...env, DB: { prepare: (q) => { asked++; return env.DB.prepare(q) } } }
  const second = await shared.playlistTable({ env: counting })
  assert.equal(asked, 0, 'a fresh hit reads no D1')
  assert.deepEqual(second.rows, first.rows)
  // Stale: served as is, refreshed in the background once.
  const stale = JSON.parse(store.get(shared.PLAYLIST_TABLE_KEY)); stale.t -= shared.PLAYLIST_TTL_SECS + 10; store.set(shared.PLAYLIST_TABLE_KEY, JSON.stringify(stale))
  const bg = []
  const third = await shared.playlistTable({ env, waitUntil: (p) => bg.push(p) })
  assert.equal(third.t, stale.t, 'the stale copy is served')
  assert.equal(bg.length, 1); await bg[0]
  assert.ok(JSON.parse(store.get(shared.PLAYLIST_TABLE_KEY)).t > stale.t, 'and refreshed')
  // Missing tables: not kept.
  const store2 = new Map()
  const kv2 = { get: async (k) => store2.get(k) ?? null, put: async (k, v) => { store2.set(k, v) } }
  const none = await shared.playlistTable({ env: makeEnv(makeDb({ tables: false }), { kv: kv2 }) })
  assert.equal(none.missing, true)
  assert.ok(![...store2.keys()].includes(shared.PLAYLIST_TABLE_KEY), 'a missing table is not cached')
})

// ── The songs ───────────────────────────────────────────────────────────────
console.log('the songs')

await check('a song we hold carries its figures and our album; one we lack its display fields and no figures', async () => {
  const { songs } = await shared.playlistSongs(makeEnv(makeDb()), 'pl-long')
  assert.deepEqual(songs.map((s) => s.position), [0, 2, 5, 7], 'the excluded show\'s song (position 9) is left off')
  const one = songs[0]
  assert.equal(one.title, 'Song One'); assert.equal(one.in_index, true); assert.equal(one.sats, 1000)
  assert.equal(one.show.guid, 'alb-a'); assert.equal(one.show.medium, 'music')
  const off = songs[3]
  assert.equal(off.title, 'Off Index Song'); assert.equal(off.in_index, false); assert.equal(off.sats, null)
  assert.equal(off.show.guid, 'alb-x'); assert.equal(off.show.title, 'Album X'); assert.equal(off.show.author, 'Artist X')
})

await check('keyset pages on skipping positions: 100, 100, 30, then the end; an untitled song gets a line', async () => {
  const env = makeEnv(makeDb())
  const a = await shared.playlistSongs(env, 'pl-big')
  assert.equal(a.songs.length, 100); assert.equal(a.next, 99 * 3)
  const b = await shared.playlistSongs(env, 'pl-big', { after: a.next })
  assert.equal(b.songs[0].position, 100 * 3); assert.equal(b.songs.length, 100)
  const c = await shared.playlistSongs(env, 'pl-big', { after: b.next })
  assert.equal(c.songs.length, 30); assert.equal(c.next, null)
  assert.equal(a.songs.find((s) => s.position === 21).title, 'Unknown song', 'no title and no album: plainly unknown, never empty')
})

await check('an excluded show\'s song is left off at the edge too', async () => {
  const { songs } = await shared.playlistSongs(makeEnv(makeDb()), 'pl-long')
  assert.ok(!songs.some((s) => s.show.guid === 'alb-ex' || s.guid === 'ex1'))
})

await check('a song row boosts the SONG: its own album guid and feed, never the playlist', async () => {
  const { songs } = await shared.playlistSongs(makeEnv(makeDb()), 'pl-long')
  const html = rowMod.songRowsHtml(songs)
  assert.ok(!html.includes('pl-long'), 'the playlist guid is on no row')
  assert.match(html, /data-guid="s1" data-show-guid="alb-a" data-feed-url="https:\/\/feed.example\/a.xml"/)
  assert.match(html, /data-guid="x1" data-show-guid="alb-x"/)
  assert.match(html, /href="\/episode\/x1\?show=alb-x" rel="nofollow"/, 'a song we lack links with its album, nofollow')
  assert.match(html, /href="\/episode\/s1"/, 'a song we hold links plainly')
  assert.match(html, /Nostr Boosts: 1,000 sats · 2 boosts · 2 boosters/)
})

await check('a playlist song with no declared medium boosts as a track, and its heart declares nothing', () => {
  const s = { guid: 'u1', title: 'Unknown song', in_index: false, show: { guid: 'alb-u', title: '', medium: null, feed: 'https://f.example/u.xml' } }
  const html = rowMod.songRowHtml(s)
  assert.match(html, /data-noun="track"/, 'the boost screen says track, not episode')
  assert.ok(!html.includes('data-noun="episode"'))
  assert.ok(!html.includes('data-fav-medium'), 'the heart publishes only a medium the feed declared')
  assert.ok(html.includes('🎵') && !html.includes('🎙'), 'a song glyph')
})

await check('result-row: with no options a song row is /search\'s, byte for byte', () => {
  const e = { guid: 'i1', title: 'T', show: { guid: 'g1', title: 'A', medium: 'music', author: 'X', feed: 'https://f.example/x.xml' } }
  const plain = resultRow.episodeRowHtml(e)
  assert.equal(resultRow.episodeRowHtml(e, {}), plain)
  assert.ok(!plain.includes('cs-meta--figures') && !plain.includes('nofollow') && !plain.includes('?show='))
})

// ── Hostile text ────────────────────────────────────────────────────────────
console.log('hostile feed text')

await check('a title is escaped, $& survives, a javascript: image is dropped', async () => {
  const t = await shared.computePlaylistTable(makeEnv(makeDb()))
  const html = rowMod.playlistListHtml(t.rows)
  assert.ok(!html.includes('<script>'), 'no raw script')
  assert.ok(html.includes('Short &lt;script&gt;x&lt;/script&gt; $&amp; List'), 'escaped, $& kept literally')
  assert.ok(!html.includes('javascript:'), 'no javascript: URL anywhere')
})

await check('the page: the description\'s javascript: link is text, the https one a link; the value block shows names and shares, never an address', async () => {
  const r = await onePage.onRequestGet(ctx(makeEnv(makeDb()), '/playlist/pl-long', { guid: 'pl-long' }))
  assert.equal(r.status, 200)
  const html = await r.text()
  assert.ok(!html.includes('href="javascript:'), 'no javascript: href')
  assert.ok(html.includes('<a href="https://good.example/x" target="_blank" rel="noopener noreferrer">good</a>'))
  assert.match(html, /id="value-block"/)
  assert.match(html, /Curator<\/span> <span class="pl-value-pct">90%/)
  assert.match(html, /App<\/span> <span class="pl-value-pct">10%/)
  assert.ok(!html.includes('02ab') && !html.includes('Fee</span>'), 'no address, no fee recipient')
  assert.match(html, /never this one/, 'the block is labeled as not where a boost goes')
})

// ── The pages ───────────────────────────────────────────────────────────────
console.log('the pages')

await check('/playlist/<guid>: 200, hero, tiles from the table, #songs with the first page and a Show More button', async () => {
  const r = await onePage.onRequestGet(ctx(makeEnv(makeDb()), '/playlist/pl-big', { guid: 'pl-big' }))
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('X-Frame-Options'), 'DENY', 'PAGE_HEADERS')
  const html = await r.text()
  assert.ok(html.includes('<h1>Big List</h1>') && html.includes('Music Playlist'))
  assert.match(html, /id="songs"/)
  assert.equal((html.match(/class="cs-row"/g) || []).length, 100, 'the first page')
  assert.match(html, /data-pl-more data-after="297"/)
  assert.ok(html.includes('<!-- NAV:END -->') && html.includes('<!-- FOOTER:END -->'))
  assert.ok(html.includes('/assets/js/playlist-page.js?v='))
  assert.ok(!/Episode \d|#\d+ Episode/.test(html), 'no episode number')
})

await check('/playlist/<guid>: the owner links their /booster page; a short list has no Show More', async () => {
  const html = await (await onePage.onRequestGet(ctx(makeEnv(makeDb()), '/playlist/pl-short', { guid: 'pl-short' }))).text()
  assert.ok(html.includes(`href="/booster/${REED_NPUB}"`))
  assert.match(html, /<div class="pl-more" hidden>/)
  assert.ok(html.includes('Made on Boost Me Bitch'))
})

await check('/playlist/<guid>: a gone, unknown or excluded playlist is a 404', async () => {
  for (const g of ['pl-gone', 'nope', 'pl-excl']) {
    const r = await onePage.onRequestGet(ctx(makeEnv(makeDb()), `/playlist/${g}`, { guid: g }))
    assert.equal(r.status, 404, g)
  }
})

await check('/playlists: every playlist in the asked order; the non-default order is noindex', async () => {
  const r = await listPage.onRequestGet(ctx(makeEnv(makeDb()), '/playlists'))
  assert.equal(r.status, 200)
  const html = await r.text()
  const order = [...html.matchAll(/data-pl-row data-guid="([^"]+)"/g)].map((m) => m[1])
  assert.deepEqual(order, ['pl-long', 'pl-short', 'pl-big'])
  assert.match(html, /data-pl-sort="total"/)
  assert.ok(!html.includes('<meta name="robots"'), 'the default order is indexable')
  const avg = await (await listPage.onRequestGet(ctx(makeEnv(makeDb()), '/playlists?sort=avg'))).text()
  assert.deepEqual([...avg.matchAll(/data-pl-row data-guid="([^"]+)"/g)].map((m) => m[1]), ['pl-short', 'pl-long', 'pl-big'])
  assert.ok(avg.includes('<meta name="robots" content="noindex, follow" />'))
})

await check('/api/v1/playlists and /api/v1/playlists/<guid>: the records and the keyset', async () => {
  const j = await (await listApi.onRequestGet(ctx(makeEnv(makeDb()), '/api/v1/playlists?sort=avg'))).json()
  assert.equal(j.sort, 'avg'); assert.equal(j.count, 3); assert.equal(j.playlists[0].guid, 'pl-short')
  assert.equal(j.table.pending, false)
  const one = await (await oneApi.onRequestGet(ctx(makeEnv(makeDb()), '/api/v1/playlists/pl-big', { guid: 'pl-big' }))).json()
  assert.equal(one.playlist.title, 'Big List'); assert.equal(one.songs.length, 100); assert.equal(one.next, 297)
  const next = await (await oneApi.onRequestGet(ctx(makeEnv(makeDb()), '/api/v1/playlists/pl-big?after=297', { guid: 'pl-big' }))).json()
  assert.equal(next.songs[0].position, 300); assert.equal(next.playlist, undefined)
  assert.equal((await oneApi.onRequestGet(ctx(makeEnv(makeDb()), '/api/v1/playlists/pl-big?after=x', { guid: 'pl-big' }))).status, 400)
  assert.equal((await oneApi.onRequestGet(ctx(makeEnv(makeDb()), '/api/v1/playlists/pl-gone', { guid: 'pl-gone' }))).status, 404)
})

// ── Before the collector's first sync ───────────────────────────────────────
console.log('no tables yet')

await check('no tables: the API says pending, /playlists says none yet, the pages 404, the rail and the section render nothing', async () => {
  const env = () => makeEnv(makeDb({ tables: false }))
  const r = await listApi.onRequestGet(ctx(env(), '/api/v1/playlists'))
  assert.equal(r.status, 200)
  const j = await r.json(); assert.equal(j.count, 0); assert.equal(j.table.pending, true)
  const page = await listPage.onRequestGet(ctx(env(), '/playlists'))
  assert.equal(page.status, 200); assert.ok((await page.text()).includes('No playlists here yet'))
  assert.equal((await onePage.onRequestGet(ctx(env(), '/playlist/pl-long', { guid: 'pl-long' }))).status, 404)
  assert.equal((await oneApi.onRequestGet(ctx(env(), '/api/v1/playlists/pl-long', { guid: 'pl-long' }))).status, 404)
  const rail = await home.RAILS.playlists(env(), {})
  assert.equal(rail.html, '', 'the rail is an empty section, hidden by .rail:empty')
  const b = await (await boosterPage.onRequestGet(ctx(env(), `/booster/${REED_NPUB}`, { npub: REED_NPUB }))).text()
  assert.ok(!b.includes('id="playlists"'))
})

// ── The rail, /booster, /show ───────────────────────────────────────────────
console.log('the rail, /booster, /show')

await check('the rail: heading and tiles in the default order; its marker tight against its section, right after new-music', async () => {
  const { html, lead } = await home.RAILS.playlists(makeEnv(makeDb()), {})
  assert.equal(lead, null, 'no hero slide')
  assert.ok(html.startsWith('<div class="rail-head"><h2 id="rail-playlists"><a href="/playlists">Discover Playlists</a></h2>'))
  assert.deepEqual([...html.matchAll(/href="\/playlist\/([^"]+)"/g)].map((m) => m[1]), ['pl-long', 'pl-short', 'pl-big'])
  const index = read('index.html')
  assert.match(index, /<section class="rail" data-rail="playlists"[^>]*><!--OB:RAIL:playlists-->/)
  assert.match(index, /<!--\/OB:RAIL:playlists--><\/section>/)
  const order = home.railOrder(index)
  assert.equal(order[order.indexOf('new-music') + 1], 'playlists')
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

await check('/show/<playlist guid> is a 302 to /playlist/<guid>; a gone playlist and an ordinary miss are not', async () => {
  const r = await showPage.onRequestGet(ctx(makeEnv(makeDb()), '/show/pl-long', { guid: 'pl-long' }))
  assert.equal(r.status, 302)
  assert.equal(r.headers.get('Location'), '/playlist/pl-long')
  const gone = await showPage.onRequestGet(ctx(makeEnv(makeDb()), '/show/pl-gone', { guid: 'pl-gone' }))
  assert.notEqual(gone.status, 302)
  const miss = await showPage.onRequestGet(ctx(makeEnv(makeDb()), '/show/nothing-here', { guid: 'nothing-here' }))
  assert.notEqual(miss.status, 302)
  // No tables: the show page answers as before.
  const before = await showPage.onRequestGet(ctx(makeEnv(makeDb({ tables: false })), '/show/pl-long', { guid: 'pl-long' }))
  assert.notEqual(before.status, 302)
})

await check('the nav names /playlists in the Music menu and the Music ribbon', () => {
  const nav = read('partials/nav.html')
  assert.equal((nav.match(/<a href="\/playlists">Music Playlists<\/a>/g) || []).length, 2)
})

console.log(`\n${passed} passed, ${failed} failed`)

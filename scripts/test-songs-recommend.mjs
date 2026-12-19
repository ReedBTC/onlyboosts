#!/usr/bin/env node
/**
 * Songs Recommended For You (Reed, 2026-12-19: "songs need to be made first
 * class citizens"): the `songs` of POST /api/v1/recommend, run through the
 * SHIPPED handler over a node:sqlite build of the real schema.sql, with
 * song_similar created in the shape OB-back confirmed the same day; and the
 * rails' side (recommend-rails.js#capSongs, favorites-ui.js#recommendSeedsOf,
 * discover.js and booster-page.js asking for them).
 *
 *   1. Three sources in order: song_similar's neighbours of the seed songs
 *      (the shows' floor of two), then the songs of show_similar's music
 *      neighbours (every album's best-sold song first), then the most boosted
 *      songs. Every expected list below is written out by hand from the
 *      fixture, not read back from the code.
 *   2. Seeds: the songs the member boosted, a time-split credit included, and
 *      the songs on their favorites list; none of them, and no song of an
 *      album favorited whole, is ever recommended.
 *   3. UNCAPPED per album and artist (Reed: the app takes them as they come);
 *      the rails cap at 2 an album and 3 an artist.
 *   4. Don't Recommend: an album, an artist, and a song as a {feed, item} pair.
 *   5. song_similar absent (D1 before OB-back's change): the fill is the list.
 *   6. No statement scans a big table.
 *
 * Run: node scripts/test-songs-recommend.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8')

let passed = 0, failed = 0
async function check(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) }
  catch (err) { failed++; console.error(`  ✗ ${name}\n      ${err.stack || err.message}`); process.exitCode = 1 }
}

// ── The fixture ─────────────────────────────────────────────────────────────
// OB-back's table, 2026-12-19: keyed (item_guid, rank), indexed on the other side.
const SONG_SIMILAR_DDL = `CREATE TABLE song_similar (
  item_guid TEXT NOT NULL, other_item_guid TEXT NOT NULL, podcast_guid TEXT, other_podcast_guid TEXT,
  score REAL NOT NULL, shared_boosters INTEGER NOT NULL, rank INTEGER NOT NULL,
  PRIMARY KEY (item_guid, rank));
CREATE INDEX idx_song_similar_other ON song_similar(other_item_guid);`

const ME = 'a'.repeat(64)
const YOU = 'b'.repeat(64)
const nowS = 1790000000

function makeDb({ songSimilar = true } = {}) {
  const db = new DatabaseSync(':memory:')
  db.exec(read('bots/global-boost-scan/d1/schema.sql'))
  try { db.exec('ALTER TABLE podcasts ADD COLUMN newest_item_ts INTEGER') } catch (e) { if (!/duplicate column/.test(e.message)) throw e }
  // schema.sql carries OB-back's table since 2046a55f; the DDL here is its
  // shape, kept for a schema without it. songSimilar: false is a D1 before it.
  if (songSimilar) { if (!/CREATE TABLE IF NOT EXISTS song_similar/.test(read('bots/global-boost-scan/d1/schema.sql'))) db.exec(SONG_SIMILAR_DDL) }
  else db.exec('DROP TABLE IF EXISTS song_similar')
  const pod = db.prepare('INSERT INTO podcasts(podcast_guid,title,image,feed_url,medium,author,publisher_guid,total_sats,booster_count,boost_count) VALUES(?,?,?,?,?,?,?,?,?,?)')
  for (const [g, t, m, author, pub] of [
    ['alb-seed', 'Seed Album', 'music', 'Seed Artist', 'pub-s'],
    ['alb-cr', 'Credited Album', 'music', 'Cr Artist', null],
    ['alb-fav', 'Favorite Album', 'music', 'Fav Artist', null],      // favorited whole
    ['alb-f2', 'Favorite Song Album', 'music', 'F2 Artist', null],   // holds the favorited song
    ['alb-x', 'Album X', 'music', 'X Artist', null],
    ['alb-n1', 'Album N1', 'music', 'N1 Artist', 'pub-a'],
    ['alb-n2', 'Album N2', 'music', 'N2 Artist', 'pub-b'],
    ['alb-n3', 'Album N3', 'music', 'N3 Artist', null],
    ['alb-big', 'Big Album', 'music', 'Big Artist', null],
    ['alb-dr', 'Disliked Album', 'music', 'Dr Artist', null],
    ['alb-pub', 'Disliked Artist Album', 'music', 'Pub Artist', 'PUB-X'],
    ['alb-pop', 'Popular Album', 'music', 'Pop Artist', null],
    ['host', 'A Host Show', 'podcast', 'Host', null],
    ['pod2', 'Another Podcast', 'podcast', 'Pod', null],
    ['nullmed', 'Null Medium', null, 'Nobody', null],
  ]) pod.run(g, t, `https://img.example/${g}.jpg`, `https://feed.example/${g}.xml`, m, author, pub, 100, 3, 3)
  const ep = db.prepare('INSERT INTO episodes(item_guid,podcast_guid,title,image,enclosure_url,total_sats,boost_count,booster_count,episode_number,published) VALUES(?,?,?,?,?,?,?,?,?,?)')
  for (const [g, show, title, sats, boosters] of [
    ['s-seed1', 'alb-seed', 'Seed Song', 500, 9],
    ['s-seed2', 'alb-seed', 'Seed Album-mate', 400, 8],
    ['cr1', 'alb-cr', 'Credited Song', 300, 4],
    ['fav1', 'alb-fav', 'On A Favorited Album', 900, 30],
    ['f-item', 'alb-f2', 'Fav Song', 200, 3],
    ['fx', 'alb-x', 'Song X', 100, 2],
    ['n1a', 'alb-n1', 'N1 First', 300, 5],
    ['n1b', 'alb-n1', 'N1 Second', 200, 4],
    ['n2a', 'alb-n2', 'N2 Song', 150, 3],
    ['n3a', 'alb-n3', 'N3 First', 90, 2],
    ['n3b', 'alb-n3', 'N3 Second', 80, 2],
    ['big1', 'alb-big', 'Big One', 1000, 6],
    ['big2', 'alb-big', 'Big Two', 900, 6],
    ['big3', 'alb-big', 'Big Three', 800, 6],
    ['big4', 'alb-big', 'Big Four', 700, 6],
    ['big5', 'alb-big', 'Big Five', 600, 6],
    ['big-untitled', 'alb-big', '', 5000, 6],
    ['dr1', 'alb-dr', 'Disliked Song', 990, 40],
    ['pub1', 'alb-pub', 'Disliked Artist Song', 980, 39],
    ['pop1', 'alb-pop', 'Pop One', 50, 50],
    ['pop2', 'alb-pop', 'Pop Two', 40, 45],
    ['ep1', 'host', 'A Podcast Episode', 9999, 100],
    ['nm1', 'nullmed', 'Null Medium Item', 9999, 99],
  ]) ep.run(g, show, title, null, `https://cdn.example/${g}.mp3`, sats, boosters, boosters, 7, nowS)
  const boost = db.prepare('INSERT INTO boosts(event_id,booster_pubkey,created_at,sats,podcast_guid,item_guid) VALUES(?,?,?,?,?,?)')
  boost.run('e1', ME, nowS - 100, 100, 'alb-seed', 's-seed1')
  boost.run('e2', ME, nowS - 90, 100, 'host', 'ep1')         // a podcast boost; a song played during it (credits below)
  boost.run('e3', YOU, nowS - 80, 100, 'alb-big', 'big1')
  const credit = db.prepare('INSERT INTO boost_credits(event_id,role,podcast_guid,item_guid,sats,pct,method) VALUES(?,?,?,?,?,?,?)')
  credit.run('e2', 'track', 'alb-cr', 'cr1', 50, 50, 'rss')
  credit.run('e2', 'host', 'host', 'ep1', 50, 50, 'rss')
  const show = db.prepare('INSERT INTO show_similar(podcast_guid,other_guid,score,shared_boosters,rank) VALUES(?,?,?,?,?)')
  show.run('alb-seed', 'alb-big', 0.6, 3, 1)
  show.run('alb-seed', 'alb-n1', 0.5, 3, 2)
  show.run('alb-fav', 'alb-big', 0.3, 1, 1)
  show.run('alb-f2', 'alb-n3', 0.55, 2, 1)
  show.run('host', 'pod2', 0.9, 5, 1)                         // a podcast neighbour: never in the songs
  show.run('alb-seed', 'alb-dr', 0.99, 5, 3)                  // Don't Recommend's album, when it is named
  if (songSimilar) {
    const s = db.prepare('INSERT INTO song_similar(item_guid,other_item_guid,podcast_guid,other_podcast_guid,score,shared_boosters,rank) VALUES(?,?,?,?,?,?,?)')
    s.run('s-seed1', 'dr1', 'alb-seed', 'alb-dr', 0.98, 3, 1)
    s.run('s-seed1', 'pub1', 'alb-seed', 'alb-pub', 0.96, 3, 2)
    s.run('s-seed1', 'fav1', 'alb-seed', 'alb-fav', 0.95, 3, 3)       // on an album favorited whole
    s.run('s-seed1', 'n1a', 'alb-seed', 'alb-n1', 0.9, 3, 4)
    s.run('s-seed1', 's-seed2', 'alb-seed', 'alb-seed', 0.8, 2, 5)   // same-album pairs are in the table
    s.run('s-seed1', 'n2a', 'alb-seed', 'alb-n2', 0.5, 1, 6)         // one booster: under the floor alone...
    s.run('s-seed1', 'f-item', 'alb-seed', 'alb-f2', 0.7, 3, 7)      // a seed itself
    s.run('s-seed1', 'ep1', 'alb-seed', 'host', 0.97, 3, 8)          // never a podcast
    s.run('f-item', 'n2a', 'alb-f2', 'alb-n2', 0.35, 1, 1)           // ...reached from a second seed, over it
    s.run('f-item', 'fx', 'alb-f2', 'alb-x', 0.99, 5, 2)
    s.run('cr1', 'n1b', 'alb-cr', 'alb-n1', 0.7, 2, 1)
    s.run('big1', 'pop1', 'alb-big', 'alb-pop', 0.99, 9, 1)          // not a seed of ME's
  }
  return db
}

const { onRequestPost } = await import('../functions/api/v1/recommend.js')
const envOf = (db, log = []) => ({ DB: { prepare: (sql) => ({
  bind: (...a) => ({
    all: async () => { log.push([sql, a]); return { results: db.prepare(sql).all(...a) } },
    first: async () => { log.push([sql, a]); return db.prepare(sql).get(...a) ?? null },
  }),
  all: async () => { log.push([sql, []]); return { results: db.prepare(sql).all() } },
}) } })
async function post(body, { db = makeDb(), log = [] } = {}) {
  const r = await onRequestPost({ request: new Request('https://ob.invalid/api/v1/recommend', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), env: envOf(db, log) })
  return { status: r.status, j: await r.json(), log, db }
}
const ids = (songs) => songs.map((s) => s.guid)
const FAVS = ['alb-fav', { feed: 'alb-f2', item: 'f-item' }]

console.log('The three sources:')

// Written out from the fixture: the neighbours by summed score (fx .99, dr1
// .98, pub1 .96, n1a .9, n2a .5+.35, s-seed2 .8, n1b .7; fav1, ep1 and the
// seed f-item left out), then the fill round-robin by album score (Disliked
// .99, Big .6+.3, N3 .55, N1 .5: each album's best-sold first, the taken
// ones skipped), then the popular fill by boosters.
const EXPECTED = ['fx', 'dr1', 'pub1', 'n1a', 'n2a', 's-seed2', 'n1b', 'big1', 'n3a', 'big2', 'n3b', 'big3', 'big4', 'big5', 'pop1', 'pop2']

await check('neighbours, then the album fill, then the most boosted: the whole list, in order', async () => {
  const { status, j } = await post({ pubkey: ME, favorites: FAVS })
  assert.equal(status, 200)
  assert.deepEqual(ids(j.songs), EXPECTED)
})

await check('the floor: one shared booster from one seed is not enough, from two seeds it is', async () => {
  const { j } = await post({ pubkey: ME })   // without the favorited song, n2a has one seed and one booster
  const n2a = j.songs.find((r) => r.guid === 'n2a')
  assert.ok(!n2a || !n2a.because?.item, 'not a neighbour without its second seed (the popular fill may still reach it)')
  assert.ok(ids(j.songs).includes('f-item'), 'and a song on nobody\'s list here is a neighbour like any other')
  const { j: k } = await post({ pubkey: ME, favorites: FAVS })
  assert.equal(ids(k.songs).indexOf('n2a'), 4)
  assert.equal(k.songs[4].because.item, 's-seed1')
})

await check('`because` names the seed: a favorite or a boost, the song with its album, an album alone, null for the popular fill', async () => {
  const { j } = await post({ pubkey: ME, favorites: FAVS })
  const by = Object.fromEntries(j.songs.map((s) => [s.guid, s.because]))
  assert.deepEqual(by.fx, { kind: 'favorite', feed: 'alb-f2', item: 'f-item', title: 'Fav Song' })
  assert.deepEqual(by.n1a, { kind: 'boost', feed: 'alb-seed', item: 's-seed1', title: 'Seed Song' })
  assert.deepEqual(by.n1b, { kind: 'boost', feed: 'alb-cr', item: 'cr1', title: 'Credited Song' }, 'a time-split credit is a boosted song')
  assert.deepEqual(by.n2a, { kind: 'boost', feed: 'alb-seed', item: 's-seed1', title: 'Seed Song' }, 'the strongest of its two seeds')
  assert.deepEqual(by.big1, { kind: 'boost', feed: 'alb-seed', title: 'Seed Album' }, 'an album seed carries no item')
  assert.deepEqual(by.n3a, { kind: 'favorite', feed: 'alb-f2', title: 'Favorite Song Album' }, 'the album of a favorited song is a favorite')
  assert.equal(by.pop1, null)
})

await check('the row: /api/v1/episodes\' shape less the date and number; no duration, no value block', async () => {
  const { j } = await post({ pubkey: ME, favorites: FAVS })
  const s = j.songs.find((r) => r.guid === 'n1a')
  assert.deepEqual(s, {
    guid: 'n1a', title: 'N1 First', img: 'https://img.example/alb-n1.jpg', url: 'https://cdn.example/n1a.mp3',
    show: { guid: 'alb-n1', title: 'Album N1', img: 'https://img.example/alb-n1.jpg', art2: null, feed: 'https://feed.example/alb-n1.xml', medium: 'music', author: 'N1 Artist', publisher: 'pub-a', single: false },
    sats: 300, boosts: 5, boosters: 5,
    because: { kind: 'boost', feed: 'alb-seed', item: 's-seed1', title: 'Seed Song' },
  })
  for (const r of j.songs) assert.ok(!('num' in r) && !('date' in r) && !('duration' in r) && !('value' in r))
})

console.log('\nWhat is never recommended:')

await check('a seed song, a song of an album favorited whole, a podcast episode, a null-medium item, an untitled song', async () => {
  const { j } = await post({ pubkey: ME, favorites: FAVS })
  for (const g of ['s-seed1', 'cr1', 'f-item', 'fav1', 'ep1', 'nm1', 'big-untitled']) assert.ok(!ids(j.songs).includes(g), g)
  assert.ok(ids(j.songs).includes('s-seed2'), 'a seed\'s album-mate is a song like any other')
  assert.ok(ids(j.songs).includes('n3a'), 'a favorited song\'s album is a seed, not a favorite whole')
})

await check('a favorited song seeds the songs and its feed seeds the album side, which leaves the album out as a seed', async () => {
  const { j } = await post({ favorites: [{ feed: 'alb-f2', item: 'f-item' }] })
  assert.equal(j.seeds, 1)
  assert.equal(ids(j.songs)[0], 'fx', 'its neighbour first')
  assert.ok(!ids(j.songs).includes('f-item'))
  assert.ok(!j.music.some((r) => r.guid === 'alb-f2'))
})

await check('no music seed, no songs: a podcast listener gets the hook, not the most boosted songs as theirs', async () => {
  const db = makeDb()
  db.prepare('INSERT INTO boosts(event_id,booster_pubkey,created_at,sats,podcast_guid,item_guid) VALUES(?,?,?,?,?,?)').run('e9', 'd'.repeat(64), nowS, 10, 'host', 'ep1')
  assert.deepEqual((await post({ pubkey: 'd'.repeat(64) }, { db })).j.songs, [], 'boosted a podcast only')
  assert.deepEqual((await post({ favorites: ['host', { feed: 'host', item: 'ep1' }] })).j.songs, [], 'follows a podcast and favorited an episode')
  const { j } = await post({ favorites: ['alb-fav'] })
  assert.ok(j.songs.length > 0 && !ids(j.songs).includes('fav1'), 'one album favorited whole is a music seed')
  assert.ok(j.songs.every((r) => r.because === null), 'its one neighbour shares one booster, under the floor: the most boosted fill the list')
})

console.log('\nUncapped, and limited:')

await check('every song of one album is there: the endpoint has no per-album or per-artist cap', async () => {
  const { j } = await post({ pubkey: ME, favorites: FAVS })
  assert.deepEqual(ids(j.songs).filter((g) => g.startsWith('big')), ['big1', 'big2', 'big3', 'big4', 'big5'])
})

await check('songs_limit: 100 by default and at most; a smaller one is the list\'s head', async () => {
  const { j } = await post({ pubkey: ME, favorites: FAVS, songs_limit: 3 })
  assert.deepEqual(ids(j.songs), EXPECTED.slice(0, 3))
  for (const v of [0, -1, 'x', 500, undefined]) {
    const { log } = await post({ pubkey: ME, favorites: FAVS, songs_limit: v })
    const first = log.find(([s]) => s.includes('FROM song_similar'))
    assert.ok(first && first[1][1] === 100, `songs_limit ${v} is 100`)
    const pop = log.find(([s]) => s.includes('INDEXED BY idx_episodes_boosters'))
    assert.ok(pop && pop[1][0] === 3000 && pop[1][1] === 100 - EXPECTED.slice(0, -2).length, 'the popular fill asks only for the room left, off a bounded walk')
  }
})

await check('no seed, no songs; a relay bot\'s key gets nothing; a member with no boosts and no list is a 200 with none', async () => {
  const { j } = await post({ pubkey: YOU.replace(/b/g, 'c') })
  assert.deepEqual(j.songs, [])
  const { PUBLISHERS } = await import('../functions/api/v1/_common.js')
  const { j: bot } = await post({ pubkey: PUBLISHERS[0] })
  assert.deepEqual(bot.songs, [])
  assert.equal((await post({})).status, 400)
})

console.log('\nDon\'t Recommend:')

await check('exclude: an album\'s songs, an artist\'s songs (any case), and one song as its {feed, item} pair only', async () => {
  const exclude = { feeds: ['ALB-N1'], publishers: ['pub-b'], items: [{ feed: 'ALB-BIG', item: 'BIG2' }, { feed: 'alb-other', item: 'big3' }] }
  const { j } = await post({ pubkey: ME, favorites: FAVS, exclude })
  // big2 gone, big3 is Big Album's second song, beside N3's second.
  assert.deepEqual(ids(j.songs), ['fx', 'dr1', 'pub1', 's-seed2', 'big1', 'n3a', 'big3', 'n3b', 'big4', 'big5', 'pop1', 'pop2'],
    'n1a and n1b by their album, n2a by its artist, big2 by its pair; big3 under another album stays')
})

await check('the named album and artist were the neighbours\' strongest: left out in SQL, before the LIMIT, so the list still fills', async () => {
  const exclude = { feeds: ['alb-dr'], publishers: ['pub-x'] }
  const { j, log } = await post({ pubkey: ME, favorites: FAVS, songs_limit: 2, exclude })
  assert.deepEqual(ids(j.songs), ['fx', 'n1a'])
  // Every statement that lists candidate songs carries the list; the seed pick reads only the member's own songs.
  const lists = log.filter(([s]) => s.startsWith('/* songs */') && s.includes('e.enclosure_url'))
  assert.ok(lists.length >= 3 && lists.every(([s]) => s.includes('json_each(?4)') && s.includes('json_each(?5)') && s.includes('json_each(?6)')))
  // Without the list, the disliked album and artist lead.
  const { j: k } = await post({ pubkey: ME, favorites: FAVS, songs_limit: 3 })
  assert.deepEqual(ids(k.songs), ['fx', 'dr1', 'pub1'])
})

console.log('\nBefore OB-back\'s table reaches D1:')

await check('no song_similar: the read answers nothing, the fill is the list, nothing throws', async () => {
  const { status, j, log } = await post({ pubkey: ME, favorites: FAVS }, { db: makeDb({ songSimilar: false }) })
  assert.equal(status, 200)
  assert.ok(log.some(([s]) => s.includes('FROM song_similar')), 'it was asked')
  assert.deepEqual(ids(j.songs).slice(0, 8), ['dr1', 'big1', 'n3a', 'n1a', 'big2', 'n3b', 'n1b', 'big3'])
  assert.ok(j.music.length >= 1 && j.podcasts.length >= 1, 'the rest of the answer as before')
})

await check('another error is not swallowed as "no table": the songs come back empty, the rails stand', async () => {
  const db = makeDb()
  const env = envOf(db)
  const real = env.DB.prepare
  env.DB.prepare = (sql) => (sql.includes('FROM song_similar') ? { bind: () => ({ all: async () => { throw new Error('D1_ERROR: network') } }) } : real(sql))
  const r = await onRequestPost({ request: new Request('https://ob.invalid/api/v1/recommend', { method: 'POST', body: JSON.stringify({ pubkey: ME, favorites: FAVS }) }), env })
  const j = await r.json()
  assert.equal(r.status, 200)
  assert.deepEqual(j.songs, [])
  assert.ok(j.music.length >= 1)
})

console.log('\nBecause You Boosted <song> (2026-12-19):')

const rails = (j) => j.because_songs.map((b) => [b.seed.guid, b.why, ids(b.rows)])

await check('a song seeds the rail: its neighbours at two shared boosters, then its similar albums\' best; the biggest rail first, four or more', async () => {
  const { j } = await post({ pubkey: ME, favorites: FAVS })
  // s-seed1's neighbours (dr1, pub1, n1a, s-seed2; fav1 on a favorited album, the seed
  // f-item, the podcast ep1 and the one-booster n2a left out), then Big, N1 and
  // Disliked's best, round-robin. f-item's rail holds three, cr1's one: neither is shown.
  assert.deepEqual(rails(j), [['s-seed1', 'boosted', ['dr1', 'pub1', 'n1a', 's-seed2', 'big1', 'big2', 'n1b']]])
  assert.deepEqual(j.because_songs[0].seed, { guid: 's-seed1', title: 'Seed Song', feed: 'alb-seed', album: 'Seed Album', medium: 'music' })
  assert.ok(Array.isArray(j.because) && j.because.every((b) => b.seed && b.rows), 'the album and show rails are still there, as they were')
})

await check('a favorited song is a seed too ("follow", worded favorited); a song is on one rail only; every rail is capped as a rail is', async () => {
  const db = makeDb()
  const s = db.prepare('INSERT INTO song_similar(item_guid,other_item_guid,podcast_guid,other_podcast_guid,score,shared_boosters,rank) VALUES(?,?,?,?,?,?,?)')
  s.run('f-item', 'n1a', 'alb-f2', 'alb-n1', 0.3, 3, 3)    // already on the first rail
  s.run('f-item', 'pop2', 'alb-f2', 'alb-pop', 0.3, 3, 4)
  s.run('f-item', 'pop1', 'alb-f2', 'alb-pop', 0.3, 3, 5)
  // Four songs cr1's rail could still show, three of them Big Album's: capped, three.
  s.run('cr1', 'big3', 'alb-cr', 'alb-big', 0.6, 4, 2)
  s.run('cr1', 'big4', 'alb-cr', 'alb-big', 0.6, 4, 3)
  s.run('cr1', 'big5', 'alb-cr', 'alb-big', 0.6, 4, 4)
  s.run('cr1', 'n2a', 'alb-cr', 'alb-n2', 0.5, 2, 5)
  const { j } = await post({ pubkey: ME, favorites: FAVS }, { db })
  assert.deepEqual(rails(j), [
    ['s-seed1', 'boosted', ['dr1', 'pub1', 'n1a', 's-seed2', 'big1', 'big2', 'n1b']],
    ['f-item', 'follow', ['fx', 'pop2', 'pop1', 'n3a', 'n3b']],
  ], 'n1a once; cr1 holds n2a and three of Big Album (n1b is shown already), which a rail shows two of: three, under four, no rail')
  for (const b of j.because_songs) {
    const per = (k) => Object.values(b.rows.reduce((m, r) => ({ ...m, [k(r)]: (m[k(r)] || 0) + 1 }), {}))
    assert.ok(per((r) => r.show.guid).every((n) => n <= 2) && per((r) => r.show.publisher || r.show.author).every((n) => n <= 3), b.seed.guid)
  }
  const RR = await import('../assets/js/recommend-rails.js')
  assert.equal(RR.becauseVerb(j.because_songs[1].seed, j.because_songs[1].why), 'favorited')
})

await check('an album boosted with no song named is not a seed: the heading would name a song nobody boosted', async () => {
  const db = makeDb()
  db.prepare('INSERT INTO boosts(event_id,booster_pubkey,created_at,sats,podcast_guid,item_guid) VALUES(?,?,?,?,?,?)').run('e7', ME, nowS - 10, 50000, 'alb-x', null)
  db.prepare('INSERT INTO show_similar(podcast_guid,other_guid,score,shared_boosters,rank) VALUES(?,?,?,?,?)').run('alb-x', 'alb-big', 0.9, 9, 1)
  const { j } = await post({ pubkey: ME }, { db })
  assert.ok(j.because_songs.every((b) => b.seed.guid !== 'alb-x' && b.seed.feed !== 'alb-x'))
  assert.ok(j.songs.some((r) => r.because?.feed === 'alb-x' && !r.because.item), 'its album still seeds Songs Recommended For You')
})

await check('Don\'t Recommend empties the song rails too: an album, an artist, and a song as its pair', async () => {
  const { j } = await post({ pubkey: ME, favorites: FAVS, exclude: { feeds: ['alb-dr'], publishers: ['PUB-X'], items: [{ feed: 'alb-big', item: 'big2' }] } })
  // big2 gone, big3 is Big Album's second.
  assert.deepEqual(rails(j), [['s-seed1', 'boosted', ['n1a', 's-seed2', 'big1', 'big3', 'n1b']]])
})

await check('before song_similar is on D1, a rail is its similar albums\' songs alone', async () => {
  const { j } = await post({ pubkey: ME, favorites: FAVS }, { db: makeDb({ songSimilar: false }) })
  assert.deepEqual(rails(j), [['s-seed1', 'boosted', ['big1', 'n1a', 'dr1', 'big2', 'n1b']]])
})

await check('the rails shown: `because` in its order, each music rail taking the next song rail, leftovers after; an older answer as it was', async () => {
  const RR = await import('../assets/js/recommend-rails.js')
  const show = (g, medium = 'podcast') => ({ seed: { guid: g, title: g, medium }, rows: [{ guid: 'r' }], why: 'boosted' })
  const song = (g) => ({ seed: { guid: g, title: g, feed: 'f', medium: 'music' }, rows: [{ guid: 'r', show: { guid: 'a' } }], why: 'boosted' })
  const pick = (a, o) => RR.becauseRails(a, o).map((b) => `${b.song ? 'song' : 'show'}:${b.seed.guid}`)
  assert.deepEqual(pick({ because: [show('p1'), show('a1', 'music'), show('p2'), show('a2', 'music')], because_songs: [song('s1'), song('s2'), song('s3')] }),
    ['show:p1', 'song:s1', 'show:p2', 'song:s2', 'song:s3'])
  assert.deepEqual(pick({ because: [show('a1', 'music'), show('p1')], because_songs: [] }), ['show:p1'], 'a music rail with no song rail to take its place goes')
  assert.deepEqual(pick({ because: [show('p1'), show('a1', 'music')] }), ['show:p1', 'show:a1'], 'no because_songs: the answer as it was')
  assert.deepEqual(pick({ because: [], because_songs: [song('s1'), song('s2')] }, { max: 1 }), ['song:s1'])
  const html = RR.recommendRailsHtml({ podcasts: [], songs: [], because: [show('a1', 'music')], because_songs: [{ ...song('item 1'), seed: { guid: 'item 1', title: 'A <Song>', feed: 'alb', medium: 'music' }, rows: [{ guid: 'n1', title: 'Neighbour', show: { guid: 'x', title: 'X' } }] }] })
  assert.ok(html.includes('Because you boosted <a href="/episode/item%201?show=alb">A &lt;Song&gt;</a>'), html)
  assert.ok(html.includes('/episode/n1') && !html.includes('/show/a1'), 'song tiles, the album rail gone')
  const disc = read('assets/js/discover.js')
  assert.ok(disc.includes('paintBecause(because, becauseRails(j))') && disc.includes('a.href = becauseSeedHref(b)') && disc.includes('b.song ? capSongs(b.rows, { max: TILES }).map(bare(songTile))'))
})

await check('Don\'t Recommend in the browser: a song rail loses what the list names, an emptied one goes', async () => {
  const src = read('assets/js/dont-recommend.js')
  assert.ok(src.includes('because_songs: answer.because_songs') && src.includes('.filter((b) => b.rows?.length)'))
})

console.log('\nThe query plans:')

await check('no songs statement scans boosts, episodes, podcasts or song_similar; the popular fill walks its index', async () => {
  const { log, db } = await post({ pubkey: ME, favorites: FAVS })
  const songs = log.filter(([s]) => s.startsWith('/* songs */'))
  assert.equal(songs.length, 7, 'seeds, neighbours, fill, popular; and the Because rails\' pick, neighbours and fill')
  for (const [sql, args] of songs) {
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...args).map((r) => r.detail)
    // A SCAN of a co-routine or a materialized CTE reads its own rows, not a table.
    const own = new Set(plan.map((d) => /^(?:CO-ROUTINE|MATERIALIZE) (\w+)/.exec(d)?.[1]).filter(Boolean))
    for (const d of plan) {
      if (own.has(/^SCAN (\w+)/.exec(d)?.[1])) continue
      if (process.env.SHOW_PLANS) console.log('     ', d)
      // Any SCAN of a table is a full read, an index walk included; the one
      // allowed is the popular fill's walk down idx_episodes_boosters.
      assert.ok(!/^SCAN (b|c|bc|s|p|e|se|sp|ap|boosts|boost_credits|episodes|podcasts|song_similar|show_similar)\b/.test(d) || /^SCAN (e|episodes) USING INDEX idx_episodes_boosters\b/.test(d), `${d}\n${plan.join('\n')}`)
    }
    if (sql.includes('FROM song_similar')) assert.ok(plan.some((d) => /SEARCH s USING (PRIMARY KEY|INDEX sqlite_autoindex_song_similar)/.test(d)), plan.join('\n'))
    if (sql.includes('INDEXED BY idx_episodes_boosters')) assert.ok(plan.some((d) => /idx_episodes_boosters/.test(d)) && sql.includes('LIMIT ?1) e') && args[0] === 3000, 'a bounded walk')
    if (sql.includes('booster_pubkey')) assert.ok(plan.some((d) => /idx_boosts_booster/.test(d)), plan.join('\n'))
  }
})

console.log('\nThe rails:')

const RR = await import('../assets/js/recommend-rails.js')

await check('capSongs: at most two of an album and three of an artist, in the endpoint\'s order, up to max', () => {
  const s = (guid, album, publisher = null, author = null) => ({ guid, title: guid, show: { guid: album, publisher, author } })
  const songs = [
    s('a1', 'A', 'P'), s('a2', 'A', 'P'), s('a3', 'A', 'P'),       // a3: third of album A
    s('b1', 'B', 'p'), s('b2', 'B', 'P'),                            // b2: fourth of artist P (case folded)
    s('c1', 'C', null, 'Name'), s('d1', 'D', null, ' name '), s('e1', 'E', null, 'NAME'), s('f1', 'F', null, 'Name'),  // author when no publisher
    s('g1', 'G'), s('g2', 'G'), s('g3', 'G'),                        // no artist at all: the album is the artist
  ]
  assert.deepEqual(ids(RR.capSongs(songs, { max: 50 })), ['a1', 'a2', 'b1', 'c1', 'd1', 'e1', 'g1', 'g2'])
  assert.deepEqual(ids(RR.capSongs(songs, { max: 4 })), ['a1', 'a2', 'b1', 'c1'])
  assert.equal(RR.SONGS_PER_ALBUM, 2); assert.equal(RR.SONGS_PER_ARTIST, 3)
  assert.deepEqual(RR.capSongs(null), [])
})

await check('/booster#recommended: Recommended Songs, capped, bare song tiles; no songs is no rail (or the owner\'s hook)', () => {
  const song = (g, album) => ({ guid: g, title: 'Song ' + g, img: null, show: { guid: album, title: 'Album', author: 'X' }, sats: 1, boosters: 2, boosts: 3 })
  const html = RR.recommendRailsHtml({ podcasts: [], music: [{ guid: 'old-album', title: 'Old Album' }], because: [], songs: [song('s1', 'A'), song('s2', 'A'), song('s3', 'A'), song('s4', 'B')] })
  assert.ok(html.includes('<h2 id="rail-recommended-music">Recommended Songs</h2>'))
  assert.ok(html.includes('Song s1') && html.includes('Song s2') && !html.includes('Song s3') && html.includes('Song s4'), 'two of album A')
  assert.ok(!html.includes('Old Album'), 'the album list is not drawn')
  assert.ok(html.includes('/episode/') && !html.includes('rt-sub'), 'song pages, bare tiles')
  assert.equal(RR.recommendRailsHtml({ podcasts: [], music: [], because: [], songs: [] }), '')
  const owner = RR.recommendRailsHtml({ podcasts: [], music: [], because: [], songs: [], sides: { podcast: 0, music: 1 } }, { owner: true, feeds: ['x'] })
  assert.ok(owner.includes('Recommended Songs') && owner.includes(RR.HOOKS.musicThin.title))
})

await check('recommendSeedsOf: feeds favorited whole as bare guids, then every song as {feed, item}, legacy ones too', () => {
  const ui = read('assets/js/favorites-ui.js')
  const m = ui.match(/export function recommendSeedsOf\(entries\) \{[\s\S]*?\n\}/)
  assert.ok(m && ui.includes("const ITEM_PREFIX = 'podcast:item:guid:'"))
  const feedGuidOf = (id) => (typeof id === 'string' && id.startsWith('podcast:guid:') ? id.slice('podcast:guid:'.length) : null)
  const fn = new Function('feedGuidOf', "const ITEM_PREFIX = 'podcast:item:guid:';" + m[0].replace('export function', 'return function'))(feedGuidOf)
  assert.deepEqual(fn([
    { kind: 'podcast:item:guid', id: 'podcast:item:guid:i1', feed: 'f1' },
    { kind: 'podcast:guid', id: 'podcast:guid:f2' },
    { kind: 'podcast:guid', id: 'podcast:guid:f2' },
    { kind: 'podcast:publisher:guid', id: 'podcast:publisher:guid:p' },
    { kind: 'podcast:item:guid', id: 'podcast:item:guid:https://x.test/i?2', feed: 'f3', legacy: true },
    { kind: 'podcast:item:guid', id: 'podcast:item:guid:i1', feed: 'f1' },
    { kind: 'podcast:item:guid', id: 'podcast:item:guid:orphan', feed: null },
  ]), ['f2', { feed: 'f1', item: 'i1' }, { feed: 'f3', item: 'https://x.test/i?2' }])
  assert.ok(ui.includes('state.seeds = recommendSeedsOf(r.entries)') && ui.includes('seeds: () => (state.trusted || state.local ? state.seeds.slice() : [])'))
  assert.ok(/seeds: state\.trusted \|\| state\.local \? state\.seeds\.slice\(\) : \[\]/.test(ui), 'the read announces them')
})

await check('the homepage asks for a pool of songs and caps the rail; the owner\'s /booster sends the songs on the list', () => {
  const disc = read('assets/js/discover.js')
  assert.ok(disc.includes('const SONG_POOL = 40') && disc.includes('songs_limit: SONG_POOL'))
  assert.ok(disc.includes('capSongs(j.songs, { max: TILES })') && disc.includes('map(bare(songTile))'))
  assert.ok(disc.includes('paintRecommended(sections, res.pubkey, api?.seeds?.() ?? feeds, dr)'), 'the list\'s songs go as seeds')
  assert.ok(disc.includes('const seeds = Array.isArray(d.seeds) ? d.seeds : feeds'), 'and on every read')
  const bp = read('assets/js/booster-page.js')
  assert.ok(bp.includes('repaintRecommended(recommendSeedsOf(entries), !!owner)') && bp.includes('songs_limit: 60'))
  const index = read('index.html')
  assert.ok(index.includes('<h2 id="rail-recommended-music">Songs Recommended For You</h2>'), 'the rail keeps the nav\'s address')
  assert.ok(read('partials/nav.html').includes('<a href="/#rail-recommended-music">Songs Recommended For You</a>'))
  assert.ok(!read('partials/nav.html').includes('Music Recommended For You'))
})

await check('X-OB-Rows-Read: D1\'s rows_read summed over every .all(), the body untouched (2026-12-19)', async () => {
  const db = makeDb()
  let alls = 0
  const env = { DB: { prepare: (sql) => ({
    bind: (...a) => ({
      all: async () => { alls++; return { results: db.prepare(sql).all(...a), meta: { rows_read: 7 } } },
      first: async () => db.prepare(sql).get(...a) ?? null,
    }),
    all: async () => { alls++; return { results: db.prepare(sql).all(), meta: { rows_read: 7 } } },
  }) } }
  const r = await onRequestPost({ request: new Request('https://ob.invalid/api/v1/recommend', { method: 'POST', body: JSON.stringify({ pubkey: ME, favorites: FAVS }) }), env })
  assert.equal(r.status, 200)
  assert.ok(alls > 3, 'several statements ran')
  assert.equal(r.headers.get('X-OB-Rows-Read'), String(alls * 7))
  const plain = await post({ pubkey: ME, favorites: FAVS })
  assert.deepEqual(ids((await r.json()).songs), ids(plain.j.songs), 'the count changes nothing in the answer')
})

console.log(failed ? `\n${passed} passed, ${failed} failed` : `\n${passed} passed`)

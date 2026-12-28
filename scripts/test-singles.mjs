#!/usr/bin/env node
/**
 * Singles (Reed, 2026-12-19, songs first class): a music feed of exactly one
 * track, `podcasts.track_count = 1` (OB-back's column; NULL is unread and
 * NEVER a single).
 *
 *   1. Off the Albums chart, BEFORE the ranks are taken, on every path: all
 *      time, a precomputed window, an explicit since, Follows; an artist's own
 *      list (`publisher=`) keeps them; the podcast side is untouched. The rank
 *      triplets' population (feed-rank.js) agrees, so a single's page carries
 *      no album rank.
 *   2. Search: the music Albums answer leaves a single out (its song is in
 *      Songs, which now leads the music side of /search).
 *   3. A heart on a single saves the song (favorite-button.js#keysFor): filled
 *      by the song OR the album, adding writes the song, removing takes off
 *      exactly what is held. The /show hero of a single is that heart.
 *   4. /api/v1/recommend's song rows say `single`.
 *
 * Every shipped handler runs over a node:sqlite build of the real schema.sql.
 *
 * Run: node scripts/test-singles.mjs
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

const NOW = Math.floor(Date.now() / 1000)
const ME = 'a'.repeat(64)

function makeDb() {
  const db = new DatabaseSync(':memory:')
  db.exec(read('bots/global-boost-scan/d1/schema.sql'))
  try { db.exec('ALTER TABLE podcasts ADD COLUMN track_count INTEGER') } catch (e) { if (!/duplicate column/.test(e.message)) throw e }
  const pod = db.prepare('INSERT INTO podcasts(podcast_guid,title,image,feed_url,medium,author,publisher_guid,track_count,boost_count,total_sats,booster_count,episode_count,latest_ts) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
  // The single out-sells every album: with it in the corpus it would be #1.
  pod.run('single', 'The Single', null, 'https://feed.example/single.xml', 'music', 'Solo', 'pub-1', 1, 9, 9000, 9, 1, NOW - 60)
  pod.run('album-2', 'Two Tracks', null, 'https://feed.example/a2.xml', 'music', 'Duo', 'pub-1', 2, 5, 500, 5, 2, NOW - 60)
  pod.run('album-null', 'Count Unread', null, 'https://feed.example/an.xml', 'music', 'Who', null, null, 4, 400, 4, 1, NOW - 60)
  pod.run('pod-1', 'A Podcast', null, 'https://feed.example/p.xml', 'podcast', 'Host', null, 1, 3, 300, 3, 1, NOW - 60)
  const ep = db.prepare('INSERT INTO episodes(item_guid,podcast_guid,title,enclosure_url,total_sats,boost_count,booster_count,published) VALUES(?,?,?,?,?,?,?,?)')
  ep.run('single-song', 'single', 'The Single', 'https://cdn.example/s.mp3', 9000, 9, 9, NOW - 1000)
  ep.run('a2-1', 'album-2', 'Track One', 'https://cdn.example/1.mp3', 300, 3, 3, NOW - 1000)
  ep.run('a2-2', 'album-2', 'Track Two', 'https://cdn.example/2.mp3', 200, 2, 2, NOW - 1000)
  ep.run('an-1', 'album-null', 'Unread Song', 'https://cdn.example/n.mp3', 400, 4, 4, NOW - 1000)
  ep.run('p-1', 'pod-1', 'Episode', 'https://cdn.example/p.mp3', 300, 3, 3, NOW - 1000)
  const boost = db.prepare('INSERT INTO boosts(event_id,booster_pubkey,created_at,sats,podcast_guid,item_guid) VALUES(?,?,?,?,?,?)')
  let n = 0
  for (const [show, item, sats] of [['single', 'single-song', 9000], ['album-2', 'a2-1', 300], ['album-2', 'a2-2', 200], ['album-null', 'an-1', 400], ['pod-1', 'p-1', 300]]) {
    boost.run(`e${++n}`, ME, NOW - 100 - n, sats, show, item)
  }
  // The precomputed week, as the collector writes it.
  const win = db.prepare('INSERT INTO podcast_windows(range,podcast_guid,boost_count,total_sats,booster_count,episode_count,latest_ts) VALUES(?,?,?,?,?,?,?)')
  win.run('1w', 'single', 1, 9000, 1, 1, NOW - 101)
  win.run('1w', 'album-2', 2, 500, 1, 2, NOW - 102)
  win.run('1w', 'album-null', 1, 400, 1, 1, NOW - 104)
  win.run('1w', 'pod-1', 1, 300, 1, 1, NOW - 105)
  // The FTS rows the search reads.
  try {
    db.prepare('INSERT INTO podcasts_fts(podcast_guid,title,author) VALUES(?,?,?)').run('single', 'The Single', 'Solo')
    db.prepare('INSERT INTO podcasts_fts(podcast_guid,title,author) VALUES(?,?,?)').run('album-2', 'Two Tracks Single', 'Duo')
  } catch (e) { if (!/no such table/.test(e.message)) throw e }
  return db
}
const envOf = (db) => ({ DB: { prepare: (sql) => ({
  bind: (...a) => ({
    all: async () => ({ results: db.prepare(sql).all(...a) }),
    first: async () => db.prepare(sql).get(...a) ?? null,
    run: async () => db.prepare(sql).run(...a),
  }),
  all: async () => ({ results: db.prepare(sql).all() }),
  first: async () => db.prepare(sql).get() ?? null,
}) } })

const podcasts = await import('../functions/api/v1/podcasts.js')
async function list(query, { follows = null } = {}) {
  const env = envOf(makeDb())
  const req = new Request(`https://ob.invalid/api/v1/podcasts?${query}`, follows ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ follows }) } : {})
  const r = await (follows ? podcasts.onRequestPost : podcasts.onRequestGet)({ request: req, env })
  return r.json()
}
const guids = (j) => j.podcasts.map((r) => r.guid)

console.log('The Albums chart:')

await check('every path leaves the single out, keeps an unread count (NULL) and a two-track album, and ranks AFTER the cut', async () => {
  for (const [label, q, opts] of [
    ['all time', 'medium=music&sort=chart&range=all'],
    ['the week (podcast_windows)', 'medium=music&sort=chart&range=1w'],
    ['an explicit since', `medium=music&sort=chart&since=${NOW - 86400}`],
    ['Follows', 'medium=music&sort=chart&range=all', { follows: [ME] }],
    ['by sats', 'medium=music&sort=sats&range=all'],
  ]) {
    const j = await list(q, opts)
    assert.deepEqual(guids(j), ['album-2', 'album-null'], label)
    if (q.includes('sort=chart')) assert.equal(j.podcasts[0].rank, 1, `${label}: the best album is #1, never #2 behind a single`)
  }
})

await check('an artist\'s own list keeps its single; the podcast side is untouched, a one-item podcast included', async () => {
  assert.deepEqual(guids(await list('medium=music&publisher=pub-1&sort=sats&range=all')), ['single', 'album-2'])
  assert.deepEqual(guids(await list('not_medium=music&sort=sats&range=all')), ['pod-1'])
  assert.deepEqual(guids(await list('sort=sats&range=all')).sort(), ['album-2', 'album-null', 'pod-1', 'single'], 'no medium, no cut')
})

await check('the rank triplets agree: a single\'s page carries no album rank, the best album is #1 of its population', async () => {
  const { feedRanks } = await import('../functions/_shared/feed-rank.js')
  const db = envOf(makeDb()).DB
  assert.equal(await feedRanks(db, 'show', { podcast_guid: 'single', medium: 'music' }), null)
  const a = await feedRanks(db, 'show', { podcast_guid: 'album-2', medium: 'music' })
  assert.equal(a?.chart?.rank, 1, 'the two-track album leads, the single out of the population')
  assert.ok(read('functions/_shared/feed-rank.js').includes('const CHART_CACHE_VERSION = 2;'), 'the kept tables of before are not read')
})

console.log('\nSearch:')

await check('/api/v1/search?type=podcasts&medium=music leaves a single out; a podcast search and the songs are untouched', async () => {
  const { onRequestGet } = await import('../functions/api/v1/search.js')
  const env = envOf(makeDb())
  const get = async (q) => (await onRequestGet({ request: new Request(`https://ob.invalid/api/v1/search?${q}`), env })).json()
  assert.deepEqual((await get('q=single&type=podcasts&medium=music')).podcasts.map((r) => r.guid), ['album-2'])
  const src = read('functions/api/v1/search.js')
  assert.ok(/medium === "music" \? `\n\s+AND \$\{NOT_A_SINGLE\("p"\)\}` : ""/.test(src), 'the cut is the music lane\'s alone')
})

await check('/search: the groups run top down (Reed, 2026-12-28), and the Albums group is the chart\'s corpus', () => {
  const src = read('functions/search.js')
  const from = src.indexOf('const groups = [')
  const order = ['"artists"', '"shows"', '"albums"', '"episodes"', '"songs"', '"members"'].map((k) => src.indexOf(`group(${k}`, from))
  assert.ok(order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])), order.join(','))
  assert.ok(src.includes('quiet("albums", podcastsQ(env, q, "medium=music", sort))'), 'through /api/v1/podcasts, so the cut applies')
})

console.log('\nA heart on a single:')

const FB = await import('../assets/js/favorite-button.js')
function btnOf(html) {
  const attrs = {}
  for (const m of html.matchAll(/ (data-[\w-]+)(?:="([^"]*)")?/g)) attrs[m[1]] = m[2] ?? ''
  const dataset = {}
  for (const [k, v] of Object.entries(attrs)) dataset[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = v.replace(/&amp;/g, '&')
  return { dataset, hasAttribute: (a) => a in attrs }
}

await check('the button: a song heart that says single; keysFor is the song then the album; any other heart has one key', () => {
  const html = FB.favoriteButtonHtml({ kind: 'episode', guid: 'single', itemGuid: 'single-song', single: true, medium: 'music', label: 'The Single' })
  assert.ok(html.includes('data-fav="episode"') && html.includes('data-fav-item="podcast:item:guid:single-song" data-fav-single'))
  assert.ok(html.includes('>Favorite<'), 'a heart, never Follow')
  const b = btnOf(html)
  assert.deepEqual(FB.keysFor(b), ['podcast:item:guid:single-song @ single', 'podcast:guid:single'])
  const song = btnOf(FB.favoriteButtonHtml({ kind: 'episode', guid: 'album-2', itemGuid: 'a2-1', medium: 'music' }))
  assert.deepEqual(FB.keysFor(song), ['podcast:item:guid:a2-1 @ album-2'])
  const album = btnOf(FB.favoriteButtonHtml({ kind: 'show', guid: 'album-2', medium: 'music' }))
  assert.deepEqual(FB.keysFor(album), ['podcast:guid:album-2'])
  assert.ok(!FB.favoriteButtonHtml({ kind: 'show', guid: 'x', single: true }).includes('data-fav-single'), 'only a song heart can say single')
})

await check('the press: adding writes the song alone; removing takes off exactly what the list holds of the two', () => {
  const b = btnOf(FB.favoriteButtonHtml({ kind: 'episode', guid: 'single', itemGuid: 'single-song', single: true, medium: 'music' }))
  const [songKey, albumKey] = FB.keysFor(b)
  const add = { op: 'add', kind: 'item', feedId: 'podcast:guid:single', itemId: 'podcast:item:guid:single-song', medium: 'music' }
  const rmSong = { ...add, op: 'remove' }
  const rmAlbum = { op: 'remove', kind: 'feed', id: 'podcast:guid:single', medium: 'music' }
  assert.deepEqual(FB.changesFor(b, []), [add], 'nothing held: the song')
  assert.deepEqual(FB.changesFor(b, [songKey]), [rmSong], 'the song held: the song goes')
  assert.deepEqual(FB.changesFor(b, [albumKey]), [rmAlbum], 'saved as the album before: the album goes, nothing is added')
  assert.deepEqual(FB.changesFor(b, [songKey, albumKey]), [rmSong, rmAlbum], 'both held: both go, one publish')
})

await check('favorites-ui decides off every key, after the full read, and repaints every button that shares one', () => {
  const ui = read('assets/js/favorites-ui.js')
  assert.ok(/function knownStateOf\(btn\) \{\n  const keys = keysFor\(btn\)\n  if \(!state\.trusted\) return null\n  if \(keys\.some\(\(k\) => state\.keys\.has\(k\)\)\) return true\n  return state\.privateUnread \? null : false\n\}/.test(ui), 'filled by any key; unknown while a private half is unopened')
  assert.ok(ui.includes('const held = wasOn ? keys.filter((k) => state.keys.has(k)) : []'))
  assert.ok(ui.includes('const changes = keys.length > 1 ? changesFor(btn, held) : [changeFor(btn, wasOn)]'), 'a one-key button asks exactly what it asked before')
  assert.ok(ui.includes('const r = await syncWithMode(changes.length === 1 ? changes[0] : changes, base)'), 'one change rides alone, as before; two ride one publish')
  assert.ok(ui.includes('offerFor(deps.pubkey, r, { pending: changes, force: true })'), 'a shrunk list waits on the member, both changes with it')
  assert.ok(ui.indexOf('const known = knownStateOf(btn)') > ui.indexOf("if (!state.privateOpened || state.pubkey !== user.pubkey) await reload({ withWidget: true })"), 'decided after the private half is opened')
  assert.ok(ui.includes('for (const b of buttons()) if (keysFor(b).some((k) => keys.includes(k))) paint(b)'))
})

await check('/show: a single\'s hero heart is its song\'s; an album, an unread count, or a count the rows contradict keep the album\'s', async () => {
  const show = await import('../functions/show/[guid].js')
  const page = async (db, guid) => {
    const env = { ...envOf(db), ASSETS: { fetch: async () => new Response('', { status: 404 }) } }
    const r = await show.onRequestGet({ request: new Request(`https://onlyboosts.social/show/${guid}`), env, params: { guid }, waitUntil: () => {} })
    return r.text()
  }
  const hero = (h) => h.slice(h.indexOf('<div class="show-actions">'), h.indexOf('</div>', h.indexOf('<div class="show-actions">')))
  const s = hero(await page(makeDb(), 'single'))
  assert.ok(/data-fav="episode" data-fav-id="podcast:guid:single" data-fav-item="podcast:item:guid:single-song" data-fav-single/.test(s), s)
  assert.ok(/data-fav="show" data-fav-id="podcast:guid:album-2"/.test(hero(await page(makeDb(), 'album-2'))))
  assert.ok(/data-fav="show" data-fav-id="podcast:guid:album-null"/.test(hero(await page(makeDb(), 'album-null'))))
  const db = makeDb()
  db.prepare('INSERT INTO episodes(item_guid,podcast_guid,title,total_sats,boost_count,booster_count) VALUES(?,?,?,?,?,?)').run('stray', 'single', 'Another', 1, 1, 1)
  assert.ok(/data-fav="show" data-fav-id="podcast:guid:single"/.test(hero(await page(db, 'single'))), 'two rows under a count of one: not sure, the album')
})

console.log('\nThe recommended songs:')

await check('a song row says single: true on a track count of 1, false on more and on an unread count', async () => {
  const { onRequestPost } = await import('../functions/api/v1/recommend.js')
  const r = await onRequestPost({ request: new Request('https://ob.invalid/api/v1/recommend', { method: 'POST', body: JSON.stringify({ favorites: ['album-2'] }) }), env: envOf(makeDb()) })
  const j = await r.json()
  const by = Object.fromEntries(j.songs.map((s) => [s.guid, s.show.single]))
  assert.equal(by['single-song'], true)
  assert.equal(by['an-1'], false)
  assert.ok(!('a2-1' in by), 'a favorited album\'s songs are the member\'s already')
})

await check('/api/v1/episodes and type=episodes&medium=music carry show.single, on the row path and the grouped path (OB-app, 2026-12-20)', async () => {
  const { onRequestGet } = await import('../functions/api/v1/episodes.js')
  const db = makeDb()
  db.prepare('INSERT INTO episodes_fts(item_guid,title,show,description) VALUES(?,?,?,?)').run('single-song', 'The Single', 'The Single', '')
  const env = envOf(db)
  const get = async (q) => (await onRequestGet({ request: new Request(`https://ob.invalid/api/v1/episodes?${q}`), env })).json()
  for (const q of ['medium=music&sort=chart&range=all', 'medium=music&sort=sats&range=all', `medium=music&sort=sats&since=${NOW - 100000}`]) {
    const by = Object.fromEntries((await get(q)).episodes.map((e) => [e.guid, e.show.single]))
    assert.equal(by['single-song'], true, q)
    assert.equal(by['a2-1'], false, q)
    assert.equal(by['an-1'], false, `${q}: NULL is never a single`)
  }
  const search = await import('../functions/api/v1/search.js')
  const s = await (await search.onRequestGet({ request: new Request('https://ob.invalid/api/v1/search?q=single&type=episodes&medium=music'), env })).json()
  assert.equal(s.episodes.find((e) => e.guid === 'single-song')?.show.single, true)
})

console.log(failed ? `\n${passed} passed, ${failed} failed` : `\n${passed} passed`)

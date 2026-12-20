#!/usr/bin/env node
/**
 * The Android app's music search on /api/v1/search (Reed, 2026-12-18): the
 * three opt-in additions, run through the SHIPPED handler over a node:sqlite
 * build of the real schema.sql, on the members-search pattern.
 *
 *   type=episodes&medium=   songs (or episodes) of that medium with the play
 *                           fields; on music the artist's name finds the songs
 *   type=podcasts&medium=   albums (or shows) of that medium
 *   type=podcast-index      Podcast Index as JSON, the /search page's function
 *
 * ⚠️ THE ANSWERS WITHOUT `medium` ARE PINNED AS LITERALS. Reed's condition was
 * that the site's search does not change, so the old shapes are written out
 * here in full rather than derived from the code under test.
 *
 * ⚠️ EVERY DECOY HAS A JOB. A null-medium show (null is not music, and counts
 * as podcast), a podcast whose AUTHOR matches (the artist arm is music only), a
 * video, and FTS rows with no base row (an excluded show is exactly that: the
 * collector keeps it out of D1, and the search must not resurrect it from a
 * stale FTS row).
 *
 * Run: node scripts/test-music-search.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { onRequestGet } from '../functions/api/v1/search.js'
import { searchPodcastIndex } from '../functions/search.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

let passed = 0, failed = 0
async function check(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) }
  catch (err) { failed++; console.error(`  ✗ ${name}\n      ${err.message}`); process.exitCode = 1 }
}

// ── The fixture ─────────────────────────────────────────────────────────────
const db = new DatabaseSync(':memory:')
db.exec(readFileSync(join(ROOT, 'bots/global-boost-scan/d1/schema.sql'), 'utf8'))

const SHOWS = [
  // guid, title, author, medium, sats, image, artwork, feed, language
  ['alb-path', 'The Path', 'Zazawowow', 'music', 5000, 'https://img.example/path.jpg', 'https://img.example/path-2.jpg', 'https://feed.example/path.xml', null],
  ['alb-ant', 'The Antonym', 'Zazawowow', 'music', 3000, 'https://img.example/ant.jpg', null, 'https://feed.example/ant.xml', 'en'],
  ['alb-other', 'Pathways', 'Someone Else', 'music', 100, 'https://img.example/pw.jpg', null, 'https://feed.example/pw.xml', null],
  ['pod-ptb', 'The Path to Bitcoin', 'Anon', 'podcast', 9000, 'https://img.example/ptb.jpg', null, 'https://feed.example/ptb.xml', 'en'],
  // Null medium: matched by title AND by author, and still never music.
  ['pod-null', 'Path Finder Pod', 'Zaza Talks', null, 8000, 'https://img.example/pf.jpg', null, 'https://feed.example/pf.xml', 'en'],
  // A podcast whose author matches "zaza" but none of whose episodes do: the
  // artist arm must not reach it, on music or on podcast.
  ['pod-zfan', 'Morning Show', 'Zaza Fan', 'podcast', 7000, 'https://img.example/ms.jpg', null, 'https://feed.example/ms.xml', 'en'],
  ['pod-vid', 'Zaza Live', 'Cam', 'video', 50, 'https://img.example/zl.jpg', null, 'https://feed.example/zl.xml', null],
]
const EPS = [
  // item, show, title, sats, published, enclosure, image
  ['s-path', 'alb-path', 'The Path', 4000, 1790000000, 'https://cdn.example/path.mp3', null],
  ['s-path2', 'alb-path', 'Interlude', 1000, 1790000001, 'https://cdn.example/interlude.mp3', 'https://img.example/interlude.jpg'],
  ['s-ant', 'alb-ant', 'Antonym', 2000, 1790000002, 'https://cdn.example/antonym.mp3', null],
  ['s-other', 'alb-other', 'Path Song', 50, 1790000003, 'https://cdn.example/pathsong.mp3', null],
  ['e-ptb', 'pod-ptb', 'Episode 1, On the Path', 9000, 1790000004, 'https://cdn.example/ptb1.mp3', null],
  ['e-null', 'pod-null', 'Zaza on the Path', 8000, 1790000005, 'https://cdn.example/pf1.mp3', null],
  ['e-zfan', 'pod-zfan', 'Monday', 7000, 1790000006, 'https://cdn.example/ms1.mp3', null],
  ['e-vid', 'pod-vid', 'Zaza Live Set', 40, 1790000007, 'https://cdn.example/zl1.mp4', null],
]
const showStmt = db.prepare(`INSERT INTO podcasts(podcast_guid,title,author,medium,total_sats,image,artwork,feed_url,language,boost_count,booster_count,episode_count,latest_ts)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
for (const [g, t, a, m, s, img, art, feed, lang] of SHOWS) {
  showStmt.run(g, t, a, m, s, img, art, feed, lang, Math.round(s / 100), Math.round(s / 1000) + 1, 1, 1795000000 + s)
  db.prepare('INSERT INTO podcasts_fts(podcast_guid,title,author,description) VALUES(?,?,?,?)').run(g, t, a, 'words about zaza and the path')
}
const epStmt = db.prepare(`INSERT INTO episodes(item_guid,podcast_guid,title,total_sats,published,enclosure_url,image,boost_count,booster_count,latest_ts)
  VALUES(?,?,?,?,?,?,?,?,?,?)`)
const titleOf = Object.fromEntries(SHOWS.map(([g, t]) => [g, t]))
for (const [i, g, t, s, pub, enc, img] of EPS) {
  epStmt.run(i, g, t, s, pub, enc, img, Math.round(s / 100), Math.round(s / 1000) + 1, 1796000000 + s)
  db.prepare('INSERT INTO episodes_fts(item_guid,title,show,description) VALUES(?,?,?,?)').run(i, t, titleOf[g], 'zaza path notes')
}
// FTS rows with no base row: the shape of an excluded show and episode.
db.prepare('INSERT INTO podcasts_fts(podcast_guid,title,author,description) VALUES(?,?,?,?)').run('alb-ghost', 'Path Ghost', 'Zazawowow', '')
db.prepare('INSERT INTO episodes_fts(item_guid,title,show,description) VALUES(?,?,?,?)').run('s-ghost', 'Path Ghost', 'Path Ghost', '')
// ...and a song row of the excluded album whose own FTS row is gone: only
// the artist arm could reach it, through the album's stale podcasts_fts row.
// It has no podcasts row, so its medium is unknown and it is not music.
epStmt.run('s-ghost2', 'alb-ghost', 'Ghost Song', 99999, 1790000009, 'https://cdn.example/ghost.mp3', null, 1, 1, 1796000000)

const statements = []
const env = {
  DB: {
    prepare(sql) {
      return {
        bind(...args) {
          statements.push({ sql, args })
          return {
            all: async () => ({ results: db.prepare(sql).all(...args) }),
            first: async () => db.prepare(sql).get(...args) ?? null,
          }
        },
      }
    },
  },
}

const get = async (qs, e = env) => onRequestGet({ request: new Request(`https://ob.invalid/api/v1/search?${qs}`), env: e })
const body = async (qs, e) => { const r = await get(qs, e); assert.equal(r.status, 200, `${qs} answered ${r.status}`); return r.json() }
const guids = (rows) => rows.map((r) => r.guid)

// ── The site's answers, unchanged ───────────────────────────────────────────
console.log('without medium, the answers are what they were')
await check('type=episodes: the old shape, title and show only, no artist arm, most sats first', async () => {
  assert.deepEqual(await body('type=episodes&q=zaza'), {
    type: 'episodes', q: 'zaza', count: 2,
    episodes: [
      { guid: 'e-null', title: 'Zaza on the Path', img: 'https://img.example/pf.jpg', date: 1790000005,
        show: { guid: 'pod-null', title: 'Path Finder Pod', img: 'https://img.example/pf.jpg' },
        boosts: 80, sats: 8000, boosters: 9, latest: 1796008000 },
      { guid: 'e-vid', title: 'Zaza Live Set', img: 'https://img.example/zl.jpg', date: 1790000007,
        show: { guid: 'pod-vid', title: 'Zaza Live', img: 'https://img.example/zl.jpg' },
        boosts: 0, sats: 40, boosters: 1, latest: 1796000040 },
    ],
  })
})
await check('type=podcasts: the old shape, every medium, the orphan FTS row dropped', async () => {
  const j = await body('type=podcasts&q=zaza')
  assert.deepEqual(guids(j.podcasts), ['pod-null', 'pod-zfan', 'alb-path', 'alb-ant', 'pod-vid'])
  assert.deepEqual(j.podcasts[2], {
    guid: 'alb-path', title: 'The Path', img: 'https://img.example/path.jpg', feed: 'https://feed.example/path.xml',
    author: 'Zazawowow', language: null, boosts: 50, sats: 5000, boosters: 6, episodes: 1, latest: 1795005000,
  })
  assert.deepEqual(Object.keys(j), ['type', 'q', 'count', 'podcasts'])
})
await check('a stray or bad medium on type=all and type=boosts changes nothing', async () => {
  for (const t of ['all', 'boosts']) {
    const plain = await body(`type=${t}&q=zaza`)
    assert.deepEqual(await body(`type=${t}&q=zaza&medium=music`), plain, `${t} with medium=music`)
    assert.deepEqual(await body(`type=${t}&q=zaza&medium=nonsense`), plain, `${t} with a bad medium`)
  }
})

// ── type=episodes&medium= ──────────────────────────────────────────────────
console.log('type=episodes&medium=')
await check('music: the artist name finds the songs; the null-medium, podcast and video decoys stay out', async () => {
  const j = await body('type=episodes&q=zaza&medium=music')
  assert.deepEqual(guids(j.episodes), ['s-path', 's-ant', 's-path2'])
  assert.equal(j.medium, 'music')
  assert.deepEqual(j.episodes[0], {
    guid: 's-path', title: 'The Path', img: 'https://img.example/path.jpg', date: 1790000000,
    url: 'https://cdn.example/path.mp3',
    show: { guid: 'alb-path', title: 'The Path', img: 'https://img.example/path.jpg', art2: 'https://img.example/path-2.jpg',
      feed: 'https://feed.example/path.xml', medium: 'music', author: 'Zazawowow', single: false },
    boosts: 40, sats: 4000, boosters: 5, latest: 1796004000,
  })
  assert.equal(j.episodes[2].img, 'https://img.example/interlude.jpg', "a song's own art before its album's")
})
await check('show.single: true on a track count of exactly 1, false on more and on NULL (OB-app, 2026-12-20)', async () => {
  try {
    db.prepare('UPDATE podcasts SET track_count = 1 WHERE podcast_guid = ?').run('alb-path')
    const one = await body('type=episodes&q=zaza&medium=music')
    assert.equal(one.episodes.find((e) => e.guid === 's-path').show.single, true)
    assert.equal(one.episodes.find((e) => e.guid === 's-ant').show.single, false, 'NULL is never a single')
    db.prepare('UPDATE podcasts SET track_count = 2 WHERE podcast_guid = ?').run('alb-path')
    const two = await body('type=episodes&q=zaza&medium=music')
    assert.equal(two.episodes.find((e) => e.guid === 's-path').show.single, false)
  } finally {
    db.prepare('UPDATE podcasts SET track_count = NULL WHERE podcast_guid = ?').run('alb-path')
  }
})
await check('music: a song and album title match too, and nothing without a base row comes back', async () => {
  const j = await body('type=episodes&q=path&medium=music')
  assert.deepEqual(guids(j.episodes), ['s-path', 's-path2', 's-other'])
})
await check('podcast: null medium counts as podcast, and an author match pulls in no episodes', async () => {
  const j = await body('type=episodes&q=zaza&medium=podcast')
  assert.deepEqual(guids(j.episodes), ['e-null'])
  assert.equal(j.episodes[0].show.medium, 'podcast')
})
await check('video, and the limit', async () => {
  assert.deepEqual(guids((await body('type=episodes&q=zaza&medium=video')).episodes), ['e-vid'])
  const two = await body('type=episodes&q=zaza&medium=music&limit=2')
  assert.equal(two.count, 2)
  assert.deepEqual(guids(two.episodes), ['s-path', 's-ant'])
})

// ── type=podcasts&medium= ──────────────────────────────────────────────────
console.log('type=podcasts&medium=')
await check('music: the albums only, with medium and art2; the orphan dropped', async () => {
  const j = await body('type=podcasts&q=zaza&medium=music')
  assert.deepEqual(guids(j.podcasts), ['alb-path', 'alb-ant'])
  assert.deepEqual(j.podcasts[0], {
    guid: 'alb-path', title: 'The Path', img: 'https://img.example/path.jpg', art2: 'https://img.example/path-2.jpg',
    feed: 'https://feed.example/path.xml', medium: 'music', author: 'Zazawowow', language: null,
    boosts: 50, sats: 5000, boosters: 6, episodes: 1, latest: 1795005000,
  })
})
await check('podcast takes the null-medium show; video its own', async () => {
  assert.deepEqual(guids((await body('type=podcasts&q=zaza&medium=podcast')).podcasts), ['pod-null', 'pod-zfan'])
  assert.deepEqual(guids((await body('type=podcasts&q=zaza&medium=video')).podcasts), ['pod-vid'])
})
await check('a bad medium is a 400 on the three types that take one', async () => {
  for (const t of ['episodes', 'podcasts', 'podcast-index']) {
    const r = await get(`type=${t}&q=zaza&medium=nonsense`)
    assert.equal(r.status, 400, t)
  }
})

// ── The cost: FTS first, never a scan of the table ─────────────────────────
console.log('the query plan')
await check('the medium queries read the FTS matches and look rows up by key; no table is scanned', async () => {
  statements.length = 0
  await body('type=episodes&q=zaza&medium=music')
  await body('type=podcasts&q=zaza&medium=music')
  assert.equal(statements.length, 2)
  for (const { sql, args } of statements) {
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...args).map((r) => r.detail)
    const scans = plan.filter((d) => /^SCAN /.test(d) && !/VIRTUAL TABLE|^SCAN h\b|^SCAN \(subquery|^SCAN hits/.test(d))
    assert.deepEqual(scans, [], plan.join(' | '))
  }
})

// ── type=podcast-index ──────────────────────────────────────────────────────
console.log('type=podcast-index')
const EXCLUDES = { shows: [{ guid: 'g-excluded', reason: 'test' }], episodes: [] }
const ASSETS = { fetch: async () => new Response(JSON.stringify(EXCLUDES), { status: 200, headers: { 'Content-Type': 'application/json' } }) }
const piEnv = { ...env, ASSETS, PODCAST_INDEX_KEY: 'k', PODCAST_INDEX_SECRET: 's' }
const MUSIC = [
  { podcastGuid: 'g-m1', title: 'Zaza Album', author: 'Zazawowow', image: 'https://img.example/m1.jpg', url: 'https://feed.example/m1.xml', language: 'en' },
  { podcastGuid: 'g-excluded', title: 'Excluded Album' },
  { podcastGuid: 'g-dead', title: 'Dead Album', dead: 1 },
  { podcastGuid: '', title: 'No Guid Album' },
  { podcastGuid: 'g-m2', title: 'Zaza Two', artwork: 'https://img.example/m2.jpg' },
]
const TERM = [
  { podcastGuid: 'g-p1', title: 'Zaza Podcast', medium: 'podcast', url: 'https://feed.example/p1.xml' },
  { podcastGuid: 'g-m1', title: 'Zaza Album', medium: 'music' },
]
let asked = []
let down = false
const realFetch = globalThis.fetch
globalThis.fetch = async (url, init = {}) => {
  const u = String(url)
  asked.push(u)
  if (down) return new Response('', { status: 429 })
  if (u.endsWith('/podcasts/batch/byguid') && init.method === 'POST') {
    const all = [{ podcastGuid: 'g-m1', title: 'Zaza Album', valueBlock: '{"destinations":[{}]}' }, { podcastGuid: 'g-p1', title: 'Zaza Podcast', valueBlock: null }]
    return new Response(JSON.stringify({ feeds: all.filter((f) => JSON.parse(init.body).includes(f.podcastGuid)) }))
  }
  if (u.includes('/search/music/byterm')) return new Response(JSON.stringify({ feeds: MUSIC }))
  if (u.includes('/search/byterm')) return new Response(JSON.stringify({ feeds: TERM }))
  return new Response('', { status: 404 })
}
const warn = console.warn
console.warn = () => {}
try {
  await check('medium=music asks the music lane alone and answers albums as JSON; the excluded, dead and guid-less rows dropped', async () => {
    asked = []
    const r = await get('type=podcast-index&q=zaza&medium=music', piEnv)
    assert.equal(r.status, 200)
    assert.equal(r.headers.get('Cache-Control'), 'public, max-age=60')
    const j = await r.json()
    assert.ok(asked.some((u) => u.includes('/search/music/byterm')), 'the music lane was asked')
    assert.ok(!asked.some((u) => u.includes('/search/byterm')), 'the general lane was not')
    assert.deepEqual(j, {
      type: 'podcast-index', q: 'zaza', medium: 'music', ok: true, count: 2,
      podcasts: [
        { guid: 'g-m1', title: 'Zaza Album', img: 'https://img.example/m1.jpg', art2: null, feed: 'https://feed.example/m1.xml',
          medium: 'music', author: 'Zazawowow', language: 'en', has_value: true },
        { guid: 'g-m2', title: 'Zaza Two', img: 'https://img.example/m2.jpg', art2: null, feed: null,
          medium: 'music', author: null, language: null, has_value: null },
      ],
    })
  })
  await check('without medium both lanes are asked, as the /search page asks them; medium=podcast keeps the rest', async () => {
    asked = []
    const j = await body('type=podcast-index&q=zaza', piEnv)
    assert.ok(asked.some((u) => u.includes('/search/byterm')) && asked.some((u) => u.includes('/search/music/byterm')))
    assert.deepEqual(guids(j.podcasts), ['g-p1', 'g-m1', 'g-m2'])
    assert.equal(j.podcasts[0].has_value, false)
    assert.ok(!('medium' in j))
    assert.deepEqual(guids((await body('type=podcast-index&q=zaza&medium=podcast', piEnv)).podcasts), ['g-p1'])
  })
  await check("the /search page's own call still asks both lanes", async () => {
    asked = []
    const pi = await searchPodcastIndex(piEnv, 'zaza')
    assert.ok(pi.ok)
    assert.ok(asked.some((u) => u.includes('/search/byterm')) && asked.some((u) => u.includes('/search/music/byterm')))
  })
  await check('a Podcast Index failure says ok:false and is never kept', async () => {
    down = true
    const r = await get('type=podcast-index&q=zaza&medium=music', piEnv)
    down = false
    assert.equal(r.status, 200)
    assert.equal(r.headers.get('Cache-Control'), 'no-store')
    const j = await r.json()
    assert.equal(j.ok, false)
    assert.deepEqual(j.podcasts, [])
  })
  await check('a pasted npub asks Podcast Index nothing', async () => {
    asked = []
    const j = await body(`type=podcast-index&q=npub1${'q'.repeat(58)}`, piEnv)
    assert.equal(j.count, 0)
    assert.deepEqual(asked, [])
  })
  // ⚠️ THE APP DROPS ANY ROW WHOSE MEDIUM IS NOT EXACTLY "music" (OB-app,
  // 2026-12-18), so a release that reached a server without this search shows
  // nothing rather than podcasts. Every row of all three answers carries it.
  await check('every row of all three music answers says medium "music"', async () => {
    const songs = await body('type=episodes&q=path&medium=music')
    const albums = await body('type=podcasts&q=zaza&medium=music')
    const pi = await body('type=podcast-index&q=zaza&medium=music', piEnv)
    assert.ok(songs.count && albums.count && pi.count)
    for (const r of songs.episodes) assert.equal(r.show.medium, 'music', r.guid)
    for (const r of [...albums.podcasts, ...pi.podcasts]) assert.equal(r.medium, 'music', r.guid)
  })
} finally { console.warn = warn; globalThis.fetch = realFetch }

console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\n${passed} checks passed`)

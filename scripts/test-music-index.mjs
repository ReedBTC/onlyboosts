#!/usr/bin/env node
/**
 * Music Index (musicindex.org) as a song search (Reed, 2026-12-22): the
 * `type=musicindex` lane on /api/v1/search, the "Search Music Index" section
 * of /search and its /api/search-mi twin, run through the SHIPPED handlers
 * with fetch, the Cache API and excludes.json stubbed.
 *
 * ⚠️ THE STUB MODELS THE REAL API, MEASURED 2026-12-22: the search row has no
 * enclosure, track-batch answers the pairs in request order with a null track
 * for an unknown pair, `superseded_by` rides beside the track, a wordless query
 * is a 200 with no rows, and `medium` with type=track is a 400 (so a request
 * that sends it gets nothing back here, as it would there).
 *
 * What it holds:
 *   - one search call (type=track, no medium, no include) and ONE batch call
 *   - the record is type=episodes&medium=music's, less the figures
 *   - the word rule cuts a description-only hit, and keeps the order
 *   - no https enclosure, a null track or a superseded one: dropped, and a
 *     batch answer naming another feed than the pair asked for
 *   - "could not ask" is ok:false and no-store, never an empty answer and
 *     never cached; a failed BATCH is a failed search too
 *   - cached an hour per query, the exclusion list applied AFTER the cache
 *   - ⚠️ MONEY: nothing asks for a value block, and no row names a feed URL
 *     (/api/value resolves a passed URL before the guid)
 *
 * Run: node scripts/test-music-index.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { onRequestGet as apiGet } from '../functions/api/v1/search.js'
import { onRequestGet as searchGet, musicIndexHtml } from '../functions/search.js'
import { onRequestGet as miApi } from '../functions/api/search-mi.js'
import { searchMusicIndex, namesEveryWord } from '../functions/_shared/music-index.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8')

let passed = 0, failed = 0
async function check(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) }
  catch (err) { failed++; console.error(`  ✗ ${name}\n      ${err.message}`); process.exitCode = 1 }
}

// ── The fixture: Music Index as measured ────────────────────────────────────
const EXCLUDES = { shows: [{ guid: 'f-excluded', reason: 'test' }], episodes: [{ guid: 't-excluded', reason: 'test' }] }
const SHELL = read('search.html')
const ASSETS = {
  fetch: async (req) => {
    const p = new URL(req.url).pathname
    if (p === '/excludes.json') return new Response(JSON.stringify(EXCLUDES), { status: 200, headers: { 'Content-Type': 'application/json' } })
    return new Response(SHELL, { status: 200, headers: { 'Content-Type': 'text/html' } })
  },
}
// Every D1 read fails: the page's own groups are not what is under test.
const dead = { prepare: () => ({ bind: () => ({ all: async () => { throw new Error('no db') }, first: async () => { throw new Error('no db') } }), all: async () => { throw new Error('no db') }, first: async () => { throw new Error('no db') } }) }
const env = { ASSETS, DB: dead }

const hit = (id, feed, title, album, artist, extra = {}) => ({ entity_type: 'track', entity_id: id, rank: -1, quality_score: 90, feed_guid: feed, href: `/v1/feeds/${feed}/tracks/${id}`, title, feed_title: album, track_artist: artist, pub_date: 1732885430, duration_secs: 176, ...extra })
const SEARCH = [
  hit('t1', 'f1', 'Trust in Life', 'iMerica', 'Longy', { feed_image_url: 'https://img.example/f1.jpg' }),
  hit('t2', 'f2', 'Trust in Life (single)', 'Trust in Life (Single)', 'Longy', { feed_image_url: 'https://img.example/f2.jpg', track_image_url: 'https://img.example/t2.jpg' }),
  hit('t3', 'f3', 'Trust in Life', 'Http Only', 'Longy'),
  hit('t4', 'f4', 'Trust in Life', 'Gone', 'Longy'),
  hit('t5', 'f5', 'Trust in Life', 'Moved', 'Longy'),
  hit('t6', 'f-excluded', 'Trust in Life', 'Excluded Album', 'Longy'),
  hit('t-excluded', 'f7', 'Trust in Life', 'Excluded Song', 'Longy'),
  hit('t8', 'f8', 'Trust in Life', 'iMerica', 'Longy', { feed_image_url: 'http://img.example/f8.jpg' }),
  // The same pair again, a feed row, and a hit on the description alone.
  hit('t1', 'f1', 'Trust in Life', 'iMerica', 'Longy'),
  { entity_type: 'feed', entity_id: 'f1', feed_guid: 'f1', title: 'iMerica' },
  hit('t10', 'f10', 'We the Remaining Humans', 'Empire of Lies', 'Ariel Powell'),
]
const track = (id, feed, over = {}) => ({
  track_guid: id, feed_guid: feed, title: 'Trust in Life', publisher_text: 'Wavlake', track_artist: 'Longy', release_artist: 'Longy',
  pub_date: 1732885430, duration_secs: 176, track_image_url: null, feed_image_url: `https://img.example/${feed}.jpg`,
  enclosure_url: `https://op3.dev/e,pg=${feed}/https://cdn.example/${id}.mp3`, enclosure_type: 'audio/mpeg', track_number: 1,
  feed_title: 'iMerica', ...over,
})
const TRACKS = {
  't1|f1': { track: track('t1', 'f1') },
  't2|f2': { track: track('t2', 'f2', { title: 'Trust in Life (single)', feed_title: 'Trust in Life (Single)', track_image_url: 'https://img.example/t2.jpg' }) },
  't3|f3': { track: track('t3', 'f3', { enclosure_url: 'http://cdn.example/t3.mp3' }) },
  't5|f5': { track: track('t5', 'f5'), superseded_by: 'f9' },
  't6|f-excluded': { track: track('t6', 'f-excluded') },
  't-excluded|f7': { track: track('t-excluded', 'f7') },
  't8|f8': { track: track('t8', 'f8', { feed_image_url: 'http://img.example/f8.jpg', publisher_text: 'Longy' }) },
}

let asked = []
let mode = 'ok'   // 'ok' | 'search-down' | 'batch-down' | 'huge' | 'none' | 'hang'
const realFetch = globalThis.fetch
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url))
  asked.push({ url: u, init })
  if (u.hostname !== 'api.musicindex.org') return new Response('', { status: 404 })
  if (mode === 'hang') {
    return new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
  }
  if (u.pathname === '/music/v1/search') {
    if (mode === 'search-down') return new Response('', { status: 502 })
    if (u.searchParams.has('medium')) return new Response(JSON.stringify({ error: 'medium is not supported for type=track', code: 'unsupported_filter', filter: 'medium' }), { status: 400 })
    if (mode === 'huge') return new Response('x'.repeat(1024 * 1024 + 10), { status: 200 })
    const data = mode === 'none' ? [] : SEARCH.slice(0, Number(u.searchParams.get('limit')) || 10)
    return new Response(JSON.stringify({ data, pagination: { cursor: null, has_more: false }, meta: { api_version: 'v1' } }))
  }
  if (u.pathname === '/music/v1/track-batch' && init.method === 'POST') {
    if (mode === 'batch-down') return new Response('', { status: 503 })
    const pairs = JSON.parse(init.body).tracks
    const data = pairs.map((p) => ({ feed_guid: p.feed_guid, track_guid: p.track_guid, track: null, superseded_by: null, ...(TRACKS[`${p.track_guid}|${p.feed_guid}`] || {}) }))
    return new Response(JSON.stringify({ data, pagination: { cursor: null, has_more: false }, meta: { api_version: 'v1' } }))
  }
  return new Response('', { status: 404 })
}

// The Cache API, as the colo's cache: one Map, cleared per check.
const store = new Map()
globalThis.caches = {
  default: {
    match: async (key) => (store.has(String(key)) ? new Response(store.get(String(key))) : undefined),
    put: async (key, resp) => { store.set(String(key), await resp.text()) },
  },
}
const fresh = (m = 'ok') => { store.clear(); asked = []; mode = m }
// The cache write is handed to waitUntil, as the runtime does; the helper
// waits for it, as the colo would before the next reader.
const api = async (qs) => {
  const pending = []
  const r = await apiGet({ request: new Request(`https://ob.invalid/api/v1/search?${qs}`), env, waitUntil: (p) => pending.push(p) })
  await Promise.all(pending)
  return r
}
const Q = 'type=musicindex&q=' + encodeURIComponent('trust in life')

const ROW_T1 = {
  guid: 't1', title: 'Trust in Life', img: 'https://img.example/f1.jpg', date: 1732885430,
  url: 'https://op3.dev/e,pg=f1/https://cdn.example/t1.mp3', duration: 176, publisher: 'Wavlake',
  show: { guid: 'f1', title: 'iMerica', img: 'https://img.example/f1.jpg', art2: null, feed: null, medium: 'music', author: 'Longy', single: null },
}

const warn = console.warn
console.warn = () => {}
try {
  console.log('type=musicindex')
  await check('one search (type=track, no medium, no include) and ONE batch; the record is type=episodes&medium=music\'s less the figures', async () => {
    fresh()
    const r = await api(Q)
    assert.equal(r.status, 200)
    assert.equal(r.headers.get('Cache-Control'), 'public, max-age=60')
    const j = await r.json()
    const searches = asked.filter((a) => a.url.pathname === '/music/v1/search')
    const batches = asked.filter((a) => a.url.pathname === '/music/v1/track-batch')
    assert.equal(searches.length, 1); assert.equal(batches.length, 1)
    assert.deepEqual(Object.fromEntries(searches[0].url.searchParams), { q: 'trust in life', type: 'track', limit: '30' })
    assert.deepEqual(j.episodes[0], ROW_T1, 'the first row, literally')
    // The D1 lane's record keys (type=episodes&medium=music, test-music-search),
    // less the four figures, are all here, so one parser reads both lanes.
    const D1_KEYS = ['guid', 'title', 'img', 'date', 'url', 'show']
    const D1_SHOW = ['guid', 'title', 'img', 'art2', 'feed', 'medium', 'author', 'single']
    for (const e of j.episodes) {
      for (const k of D1_KEYS) assert.ok(k in e, `row lacks ${k}`)
      for (const k of D1_SHOW) assert.ok(k in e.show, `show lacks ${k}`)
      for (const k of ['boosts', 'sats', 'boosters', 'latest']) assert.ok(!(k in e), `a figure (${k}) on a row nobody boosted`)
      assert.equal(e.show.medium, 'music')
    }
    assert.deepEqual({ type: j.type, q: j.q, ok: j.ok, count: j.count }, { type: 'musicindex', q: 'trust in life', ok: true, count: 3 })
  })

  await check('dropped: no https enclosure, a null track, a superseded one, an excluded show or song, a repeat, a feed row, a description-only hit', async () => {
    fresh()
    const j = await (await api(Q)).json()
    assert.deepEqual(j.episodes.map((e) => `${e.guid}|${e.show.guid}`), ['t1|f1', 't2|f2', 't8|f8'], 'Music Index\'s order, the rest dropped')
    const body = JSON.parse(asked.find((a) => a.url.pathname === '/music/v1/track-batch').init.body)
    assert.deepEqual(body.tracks.map((p) => p.track_guid), ['t1', 't2', 't3', 't4', 't5', 't6', 't-excluded', 't8'],
      'the batch asks the kept hits once each, in order, and never the description-only hit')
  })

  // The Coordinator's review, 2026-12-22: the row's feed guid is what a Boost
  // sends /api/value, so a batch answer naming another feed must not stand.
  await check('⚠️ MONEY: a batch answer whose feed guid is not the pair asked for is dropped', async () => {
    const was = TRACKS['t1|f1']
    TRACKS['t1|f1'] = { track: track('t1', 'f-other') }
    try {
      fresh()
      const j = await (await api(Q)).json()
      assert.deepEqual(j.episodes.map((e) => `${e.guid}|${e.show.guid}`), ['t2|f2', 't8|f8'], 'a row named another feed')
    } finally { TRACKS['t1|f1'] = was }
  })

  await check('an http image is not a src: the row falls back to nothing, never to http', async () => {
    fresh()
    const j = await (await api(Q)).json()
    const t8 = j.episodes.find((e) => e.guid === 't8')
    assert.equal(t8.img, null); assert.equal(t8.show.img, null)
    assert.equal(j.episodes.find((e) => e.guid === 't2').img, 'https://img.example/t2.jpg', 'the track\'s own cover first')
  })

  await check('⚠️ MONEY: no request asks for a value block or names an include, the batch sends the pair alone, and no row names a feed URL', async () => {
    fresh()
    const j = await (await api(Q)).json()
    for (const a of asked) {
      assert.ok(!a.url.searchParams.has('include') && !/value/i.test(a.url.href), `asked ${a.url.href}`)
      if (a.init.body) for (const p of JSON.parse(a.init.body).tracks) assert.deepEqual(Object.keys(p).sort(), ['feed_guid', 'track_guid'])
    }
    assert.ok(j.episodes.every((e) => e.show.feed === null), 'a feed URL from a second index would choose the RSS a split is read from')
  })

  await check('"could not ask" is ok:false and no-store: the search down, the BATCH down (never an empty ok), a capped body, a timeout', async () => {
    for (const m of ['search-down', 'batch-down', 'huge']) {
      fresh(m)
      const r = await api(Q)
      assert.equal(r.status, 200)
      assert.equal(r.headers.get('Cache-Control'), 'no-store', `${m} was cacheable`)
      const j = await r.json()
      assert.equal(j.ok, false, `${m} answered ok`); assert.equal(j.count, 0)
      assert.equal(store.size, 0, `${m} was kept in the cache`)
    }
    fresh('hang')
    const t0 = Date.now()
    const slow = await searchMusicIndex(env, 'trust in life', { timeoutMs: 40 })
    assert.equal(slow.ok, false); assert.ok(Date.now() - t0 < 2000, 'the timeout did not bound the call')
  })

  await check('an honest no-match is ok:true, asks no batch, and is kept', async () => {
    fresh('none')
    const j = await (await api('type=musicindex&q=zzqx')).json()
    assert.deepEqual({ ok: j.ok, count: j.count }, { ok: true, count: 0 })
    assert.equal(asked.filter((a) => a.url.pathname === '/music/v1/track-batch').length, 0)
    asked = []
    await api('type=musicindex&q=zzqx')
    assert.equal(asked.length, 0, 'the no-match was asked again')
  })

  await check('cached an hour per query, in a versioned key, and the exclusion list applied AFTER the cache read', async () => {
    fresh()
    await api(Q)
    assert.equal(store.size, 1)
    const [key, text] = [...store.entries()][0]
    assert.ok(key.startsWith('https://onlyboosts.social/__mi-cache/v1/'), key)
    const kept = JSON.parse(text).rows.map((r) => r.guid)
    assert.ok(kept.includes('t6') && kept.includes('t-excluded'), 'the cache holds what Music Index said, before the list')
    asked = []
    const j = await (await api(Q)).json()
    assert.equal(asked.filter((a) => a.url.hostname === 'api.musicindex.org').length, 0, 'the second reader asked Music Index again')
    assert.deepEqual(j.episodes.map((e) => e.guid), ['t1', 't2', 't8'], 'an excluded row came back out of the cache')
  })

  await check('a wordless query and a pasted key ask nothing', async () => {
    fresh()
    const j = await (await api('type=musicindex&q=' + encodeURIComponent('!!'))).json()
    assert.deepEqual({ ok: j.ok, count: j.count }, { ok: true, count: 0 })
    const npub = 'npub1nmd7u4f5ewsjn6wp4zd9pc4jnadtmluanfhm2g0xryrdga7e7xxq0as4ck'
    const k = await (await api(`type=musicindex&q=${npub}`)).json()
    assert.equal(k.count, 0)
    assert.equal(asked.filter((a) => a.url.hostname === 'api.musicindex.org').length, 0)
  })

  await check('limit is the endpoint\'s own clamp (default 30, at most 100)', async () => {
    fresh()
    await api(Q + '&limit=500')
    assert.equal(asked.find((a) => a.url.pathname === '/music/v1/search').url.searchParams.get('limit'), '100')
  })

  await check('the word rule: every word in the title, album or artist, as the start of a word, accents folded', () => {
    assert.equal(namesEveryWord('trust in life', { title: 'Trust in Life' }), true)
    assert.equal(namesEveryWord('trust lon', { title: 'Trust in Life', track_artist: 'Longy' }), true)
    assert.equal(namesEveryWord('love song', { title: 'Love Is A War', feed_title: 'Bloodshot Lies', track_artist: 'The Doerfels' }), false)
    assert.equal(namesEveryWord('cafe', { title: 'Café Song' }), true)
    assert.equal(namesEveryWord('!!', { title: 'Anything' }), false)
  })

  console.log('/search: "Search Music Index"')
  await check('unasked, the section is the button alone, and nothing is asked', async () => {
    fresh()
    const html = await (await searchGet({ request: new Request('https://ob.invalid/search?q=trust%20in%20life'), env, waitUntil: () => {} })).text()
    assert.ok(/<section class="search-pi" id="music-index"><a class="btn btn-boost search-pi-go" rel="nofollow" href="\/search\?q=trust%20in%20life&amp;mi=1#music-index" data-api="\/api\/search-mi" data-param="mi" data-busy="Searching Music Index…"><svg[\s\S]*?<\/svg>Search Music Index<\/a><\/section>/.test(html), 'the offer')
    assert.ok(html.indexOf('id="podcast-index"') < html.indexOf('id="music-index"'), 'under the Podcast Index button')
    assert.equal(asked.filter((a) => a.url.hostname === 'api.musicindex.org').length, 0, 'Music Index asked without the reader asking')
  })

  await check('&mi=1: the songs as song rows, each linking its /episode page WITH its album, nofollow, no figures, the publisher where it tells copies apart', async () => {
    fresh()
    const r = await searchGet({ request: new Request('https://ob.invalid/search?q=trust%20in%20life&mi=1'), env, waitUntil: () => {} })
    assert.equal(r.headers.get('Cache-Control'), 'public, max-age=60')
    const html = await r.text()
    const section = html.slice(html.indexOf('id="music-index"'))
    assert.ok(section.includes('<span class="search-src">Music Index</span> Songs <small class="search-count">3</small>'))
    const links = [...section.matchAll(/<a class="cs-link" href="([^"]+)" rel="nofollow">/g)].map((m) => m[1])
    assert.deepEqual(links, ['/episode/t1?show=f1', '/episode/t2?show=f2', '/episode/t8?show=f8'])
    assert.ok(/data-guid="t1" data-show-guid="f1" data-title=/.test(section) && !section.includes('data-feed-url'), 'a Boost sends the album guid alone, never a feed URL')
    assert.ok(/Trust in Life<\/span><span class="cs-meta">iMerica · Longy<\/span><span class="cs-meta cs-meta--figures">Wavlake<\/span>/.test(section), 'Wavlake named on its copy')
    const from = section.indexOf('data-guid="t8"')
    const t8 = section.slice(from, section.indexOf('</li>', from))
    assert.ok(t8.includes('iMerica · Longy</span>') && !t8.includes('cs-meta--figures'), 'a publisher that is the artist is not repeated')
    assert.ok(!/sats|boosters/i.test(section.slice(0, section.indexOf('</section>'))), 'a figure on a song nobody boosted')
  })

  await check('each deeper search\'s link keeps the other one asked', async () => {
    fresh()
    const html = await (await searchGet({ request: new Request('https://ob.invalid/search?q=trust%20in%20life&pi=1'), env, waitUntil: () => {} })).text()
    assert.ok(html.includes('href="/search?q=trust%20in%20life&amp;pi=1&amp;mi=1#music-index"'), 'the Music Index link drops &pi=1')
  })

  await check('a failure is the retry line and no-store; a no-match says so; a pasted key renders no section', async () => {
    fresh('batch-down')
    const r = await searchGet({ request: new Request('https://ob.invalid/search?q=trust%20in%20life&mi=1'), env, waitUntil: () => {} })
    assert.equal(r.headers.get('Cache-Control'), 'no-store')
    const html = await r.text()
    assert.ok(html.includes('Music Index didn’t answer just now.') && html.includes('Try Music Index again'))
    fresh('none')
    assert.ok(musicIndexHtml('zzqx', await searchMusicIndex(env, 'zzqx'), { asked: true }).includes('Music Index has no song named like <q>zzqx</q> either.'))
    fresh()
    const npub = 'npub1nmd7u4f5ewsjn6wp4zd9pc4jnadtmluanfhm2g0xryrdga7e7xxq0as4ck'
    const key = await (await searchGet({ request: new Request(`https://ob.invalid/search?q=${npub}&mi=1`), env, waitUntil: () => {} })).text()
    assert.ok(!key.includes('id="music-index"'))
    assert.equal(asked.filter((a) => a.url.hostname === 'api.musicindex.org').length, 0)
  })

  await check('/api/search-mi answers the same section in place; its failure is not kept', async () => {
    fresh()
    const ok = await miApi({ request: new Request('https://ob.invalid/api/search-mi?q=trust%20in%20life'), env, waitUntil: () => {} })
    assert.equal(ok.headers.get('Cache-Control'), 'public, max-age=60')
    const html = (await ok.json()).html
    assert.ok(html.startsWith('<section class="search-group" id="music-index">') && html.includes('href="/episode/t1?show=f1" rel="nofollow"'))
    fresh('search-down')
    const down = await miApi({ request: new Request('https://ob.invalid/api/search-mi?q=trust%20in%20life'), env, waitUntil: () => {} })
    assert.equal(down.headers.get('Cache-Control'), 'no-store')
    assert.ok((await down.json()).html.includes('Try Music Index again'))
    assert.equal((await (await miApi({ request: new Request('https://ob.invalid/api/search-mi?q=b'), env })).json()).html, '', 'a one-letter query asks nothing')
  })

  await check('search-page.js loads either section in place off the button\'s own endpoint and parameter, and a re-sort keeps both asked', () => {
    const sp = read('assets/js/search-page.js')
    assert.ok(sp.includes("go.closest('.search-pi')") && sp.includes("new URL(go.dataset.api || '/api/search-pi', location.href)") && sp.includes("here.searchParams.set(param, '1')"))
    assert.ok(sp.includes("here.get('mi') === '1' ? '&mi=1' : ''"))
  })
} finally {
  console.warn = warn
  globalThis.fetch = realFetch
}

console.log(`\n${passed} passed, ${failed} failed`)

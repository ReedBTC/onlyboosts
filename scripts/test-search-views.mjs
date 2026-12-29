#!/usr/bin/env node
/**
 * /search's All, Podcasts and Music (Reed, 2026-12-22), and the source named
 * on every group, run through the SHIPPED handlers with D1, Podcast Index and
 * Music Index stubbed.
 *
 * What it holds:
 *   - the view is the URL's `in=`, All the default and elided, so the nav's
 *     "See all results" is the page it always was
 *   - Podcasts asks Shows and Episodes (`not_medium=music`), Music asks Songs,
 *     Albums and Artists (`medium=music`), All asks those and Members
 *   - ⚠️ Music Index is never asked under Podcasts, whatever the URL carries,
 *     on the page or through /api/search-mi
 *   - Podcast Index under Podcasts asks byterm alone and keeps what is not
 *     music; under Music it keeps only the music; under All it is two groups,
 *     Shows and Albums
 *   - the view reaches /api/search-pi and /api/search-mi (search-page.js
 *     passes `in`), so an in-place answer is the view's own section
 *   - every group names its index: OnlyBoosts Index, Podcast Index, Music Index
 *   - the toggle is links that keep the sort and the deeper searches asked
 *
 * Run: node scripts/test-search-views.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { onRequestGet as searchGet, searchEverything, resultsHtml, podcastIndexHtml, searchPodcastIndex } from '../functions/search.js'
import { onRequestGet as piApi } from '../functions/api/search-pi.js'
import { onRequestGet as miApi } from '../functions/api/search-mi.js'
import * as SS from '../assets/js/search-sort.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8')

let passed = 0, failed = 0
async function check(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) }
  catch (err) { failed++; console.error(`  ✗ ${name}\n      ${err.message}`); process.exitCode = 1 }
}

// ── Stubs ────────────────────────────────────────────────────────────────────
const SHELL = read('search.html')
const ASSETS = {
  fetch: async (req) => {
    const p = new URL(req.url).pathname
    if (p === '/excludes.json') return new Response(JSON.stringify({ shows: [], episodes: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    return new Response(SHELL, { status: 200, headers: { 'Content-Type': 'text/html' } })
  },
}
// A DB that answers nothing and keeps every statement it was handed.
const capture = () => {
  const seen = []
  const stmt = (sql) => { const o = { bind: () => o, all: async () => ({ results: [] }), first: async () => null, raw: async () => [], run: async () => ({}) }; seen.push(sql); return o }
  return { seen, DB: { prepare: stmt, batch: async (xs) => xs.map(() => ({ results: [] })) } }
}
const NOT_MUSIC = /COALESCE\(pc?\.medium,'podcast'\) <> \?/
const MUSIC = /COALESCE\(pc?\.medium,'podcast'\) = \?/

// Podcast Index as measured on production 2026-12-22: byterm answers music
// feeds too ("longy": 37 of 40), each row carrying its medium; the music lane
// answers music alone.
const BYTERM = [
  { podcastGuid: 'p-show', title: 'Longy Talks', medium: 'podcast' },
  { podcastGuid: 'p-album', title: 'Longy Album', medium: 'music' },
  { podcastGuid: 'p-null', title: 'Longy Unlabelled' },
  { podcastGuid: 'p-pub', title: 'Longy Publisher', medium: 'publisher' },
]
const MUSIC_LANE = [{ podcastGuid: 'p-lane', title: 'Longy Lane Album', medium: 'music' }, { podcastGuid: 'p-null', title: 'Longy Unlabelled' }]
const MI_ROW = { entity_type: 'track', entity_id: 't1', feed_guid: 'f1', title: 'Longy Song', feed_title: 'Album', track_artist: 'Longy', pub_date: 1732885430 }
const MI_TRACK = { track_guid: 't1', feed_guid: 'f1', title: 'Longy Song', feed_title: 'Album', track_artist: 'Longy', enclosure_url: 'https://cdn.example/t1.mp3', publisher_text: 'Wavlake' }

let asked = []
let piDown = false
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url))
  asked.push(u)
  if (u.hostname === 'api.musicindex.org') {
    if (u.pathname === '/music/v1/search') return new Response(JSON.stringify({ data: [MI_ROW] }))
    if (u.pathname === '/music/v1/track-batch') return new Response(JSON.stringify({ data: [{ feed_guid: 'f1', track_guid: 't1', track: MI_TRACK, superseded_by: null }] }))
  }
  if (u.hostname.includes('podcastindex')) {
    if (piDown) return new Response('', { status: 503 })
    if (u.pathname.endsWith('/podcasts/batch/byguid')) return new Response(JSON.stringify({ feeds: [] }))
    if (u.pathname.endsWith('/search/music/byterm')) return new Response(JSON.stringify({ feeds: MUSIC_LANE }))
    if (u.pathname.endsWith('/search/byterm')) return new Response(JSON.stringify({ feeds: BYTERM }))
  }
  return new Response('', { status: 404 })
}
const store = new Map()
globalThis.caches = { default: { match: async (k) => (store.has(String(k)) ? new Response(store.get(String(k))) : undefined), put: async (k, r) => { store.set(String(k), await r.text()) } } }
const fresh = () => { asked = []; store.clear(); piDown = false }
const miAsked = () => asked.filter((u) => u.hostname === 'api.musicindex.org').length
const piAsked = (lane) => asked.filter((u) => u.hostname.includes('podcastindex') && u.pathname.endsWith(lane)).length

const env = (DB) => ({ ASSETS, DB: DB || capture().DB, PODCAST_INDEX_KEY: 'k', PODCAST_INDEX_SECRET: 's' })
const page = async (qs, DB) => {
  const pending = []
  const r = await searchGet({ request: new Request('https://ob.invalid/search?' + qs), env: env(DB), waitUntil: (p) => pending.push(p) })
  const html = await r.text()
  await Promise.all(pending)
  return { r, html }
}
const quiet = async (fn) => { const w = console.warn; console.warn = () => {}; try { return await fn() } finally { console.warn = w } }

// ── The view ─────────────────────────────────────────────────────────────────
console.log('The view: All, Podcasts, Music')
await check('`in=` is All, Podcasts or Music; All is the default and elided from every address', () => {
  assert.deepEqual(SS.SEARCH_VIEWS.map(([k]) => k), ['all', 'podcasts', 'music'])
  assert.equal(SS.searchViewOf('junk'), 'all')
  assert.equal(SS.searchViewOf(null), 'all')
  assert.equal(SS.searchHref('a b', 'chart'), '/search?q=a%20b', 'the nav\'s address is unchanged')
  assert.equal(SS.searchHref('a b', 'chart', 'all'), '/search?q=a%20b')
  assert.equal(SS.searchHref('a b', 'sats', 'music'), '/search?q=a%20b&sort=sats&in=music')
  assert.equal(SS.searchHref('a b', 'chart', 'podcasts'), '/search?q=a%20b&in=podcasts')
})

await check('each view asks its own side of the medium split, and only All asks Members', async () => {
  await quiet(async () => {
    const sides = {}
    for (const view of ['all', 'podcasts', 'music']) {
      const c = capture()
      await searchEverything({ DB: c.DB }, new Request('https://ob.invalid/search?q=bit'), 'bit', 'chart', view)
      sides[view] = c.seen
    }
    const ranked = (xs) => xs.filter((s) => /AS rank/.test(s))
    const members = (xs) => xs.filter((s) => /FROM profiles/.test(s))
    assert.equal(ranked(sides.all).length, 5, 'All: shows, albums, episodes, songs, artists')
    assert.equal(members(sides.all).length, 1, 'All: members')
    assert.equal(ranked(sides.podcasts).length, 2, 'Podcasts: shows and episodes')
    assert.ok(ranked(sides.podcasts).every((s) => NOT_MUSIC.test(s) && !MUSIC.test(s)), 'Podcasts: not_medium=music, never medium=music')
    assert.ok(!sides.podcasts.some((s) => /publishers/.test(s)), 'Podcasts: no artists')
    assert.equal(ranked(sides.music).length, 3, 'Music: songs, albums, artists')
    assert.ok(ranked(sides.music).filter((s) => !/publishers/.test(s)).every((s) => MUSIC.test(s) && !NOT_MUSIC.test(s)), 'Music: medium=music')
    assert.equal(ranked(sides.music).filter((s) => /publishers/.test(s)).length, 1, 'Music: the artists')
    assert.equal(members(sides.podcasts).length + members(sides.music).length, 0, 'Members belong to neither side')
    // The page reads `in=` and a junk value is All.
    const c = capture()
    await page('q=bit&in=music', c.DB)
    assert.equal(ranked(c.seen).length, 3, 'the page asks the Music side for in=music')
    const j = capture()
    await page('q=bit&in=DROP', j.DB)
    assert.equal(ranked(j.seen).length, 5, 'a junk view is All')
  })
})

await check('the toggle: three links at the top, the current one marked, each keeping the sort and the deeper searches asked', async () => {
  await quiet(async () => {
    fresh()
    const { html } = await page('q=longy&sort=sats&in=music&pi=1&mi=1')
    const nav = html.match(/<nav class="pcast-range search-in" aria-label="Search in">([\s\S]*?)<\/nav>/)
    assert.ok(nav, 'the toggle')
    const links = [...nav[1].matchAll(/<a class="pcast-range-btn( is-active)?" href="([^"]+)"( aria-current="page")?>([^<]+)<\/a>/g)].map((m) => [m[4], m[2], !!m[1], !!m[3]])
    assert.deepEqual(links, [
      ['All', '/search?q=longy&amp;sort=sats&amp;pi=1&amp;mi=1', false, false],
      ['Podcasts', '/search?q=longy&amp;sort=sats&amp;in=podcasts&amp;pi=1&amp;mi=1', false, false],
      ['Music', '/search?q=longy&amp;sort=sats&amp;in=music&amp;pi=1&amp;mi=1', true, true],
    ])
    assert.ok(html.indexOf('search-in') < html.indexOf('class="search-lead"'), 'above the lead')
    const plain = (await page('q=longy')).html
    assert.ok(plain.includes('<a class="pcast-range-btn is-active" href="/search?q=longy" aria-current="page">All</a>'), 'bare /search?q= is All')
    const key = (await page('q=npub1nmd7u4f5ewsjn6wp4zd9pc4jnadtmluanfhm2g0xryrdga7e7xxq0as4ck')).html
    assert.ok(!key.includes('search-in'), 'a pasted key is a member lookup, with no toggle')
  })
})

await check('every group names its index, and no count line sits over them', () => {
  const h = resultsHtml('bit', { shows: [{ guid: 'g1', title: 'A' }], songs: [{ guid: 's1', title: 'S', show: { guid: 'a1', medium: 'music' } }] }, { view: 'all' })
  const labels = [...h.matchAll(/<summary><span class="search-label"><span class="search-src">([^<]+)<\/span> (\w+) <small class="search-count">\d+<\/small><\/span>/g)].map((m) => `${m[1]} / ${m[2]}`)
  assert.deepEqual(labels, ['OnlyBoosts Index / Shows', 'OnlyBoosts Index / Songs'])
  assert.ok(!h.includes('search-lead'), 'no count line over results (Reed, 2026-12-29)')
  assert.match(resultsHtml('zzz', {}, { view: 'podcasts' }), /No show or episode in the OnlyBoosts Index matched/)
  assert.match(resultsHtml('zzz', {}, { view: 'music' }), /No song, album or artist in the OnlyBoosts Index matched/)
})

// ── The deeper searches under each view ─────────────────────────────────────
console.log('\nPodcast Index and Music Index under each view')
await check('⚠️ Music Index is never asked under Podcasts: not by the page, not with &mi=1, not through /api/search-mi', async () => {
  await quiet(async () => {
    fresh()
    const { html } = await page('q=longy&in=podcasts&mi=1')
    assert.equal(miAsked(), 0, 'the page asked Music Index under Podcasts')
    assert.ok(!html.includes('id="music-index"'), 'no Music Index section or button under Podcasts')
    const r = await miApi({ request: new Request('https://ob.invalid/api/search-mi?q=longy&in=podcasts'), env: env(), waitUntil: () => {} })
    assert.equal((await r.json()).html, '')
    assert.equal(miAsked(), 0, '/api/search-mi asked Music Index under Podcasts')
    // ...and it is asked under Music and All.
    for (const v of ['music', 'all']) {
      fresh()
      const m = await page(`q=longy&in=${v}&mi=1`)
      assert.ok(miAsked() > 0 && m.html.includes('<span class="search-src">Music Index</span> Songs'), `${v}: Music Index asked and named`)
    }
    fresh()
    assert.ok((await page('q=longy&in=music')).html.includes('id="music-index"'), 'Music offers the button')
  })
})

await check('Podcast Index under Podcasts: byterm alone, and nothing that is music', async () => {
  await quiet(async () => {
    fresh()
    const { html } = await page('q=longy&in=podcasts&pi=1')
    assert.equal(piAsked('/search/music/byterm'), 0, 'the music lane was asked under Podcasts')
    assert.equal(piAsked('/search/byterm'), 1)
    const sec = html.slice(html.indexOf('id="podcast-index"'))
    const guids = [...sec.matchAll(/href="\/show\/([^"]+)" rel="nofollow"/g)].map((m) => m[1])
    assert.deepEqual(guids, ['p-show', 'p-null', 'p-pub'], 'the podcast side, an unlabelled feed included, no album')
    assert.ok(sec.includes('<span class="search-src">Podcast Index</span> Shows') && !sec.includes('podcast-index-albums'))
  })
})

await check('Podcast Index under Music: both lanes, only the music', async () => {
  await quiet(async () => {
    fresh()
    const { html } = await page('q=longy&in=music&pi=1')
    assert.equal(piAsked('/search/music/byterm'), 1)
    // Under Music the section sits under our Albums, above Songs and Music Index's Songs.
    const sec = html.slice(html.indexOf('id="podcast-index"'))
    const guids = [...sec.matchAll(/href="\/show\/([^"]+)" rel="nofollow"/g)].map((m) => m[1])
    assert.deepEqual(guids, ['p-album', 'p-lane', 'p-null'], 'byterm\'s album, then the lane\'s, whose copy of a feed byterm left unlabelled is music')
    assert.ok(html.indexOf('id="podcast-index"') < html.indexOf('id="music-index"'), 'Podcast Index\'s Albums under ours, above Music Index under Songs')
    assert.ok(!sec.includes('podcast-index-shows') && sec.includes('<span class="search-src">Podcast Index</span> Albums'))
  })
})

await check('Podcast Index under All: two groups, Shows then Albums, each naming Podcast Index', async () => {
  await quiet(async () => {
    fresh()
    const { html } = await page('q=longy&pi=1')
    const shows = html.slice(html.indexOf('id="podcast-index"'), html.indexOf('id="podcast-index-albums"'))
    const albums = html.slice(html.indexOf('id="podcast-index-albums"'))
    const hrefs = (x) => [...x.matchAll(/href="\/show\/([^"]+)" rel="nofollow"/g)].map((m) => m[1])
    assert.ok(shows.includes('id="podcast-index-shows"'))
    assert.deepEqual(hrefs(shows), ['p-show', 'p-null', 'p-pub'], 'its Shows in the first place')
    assert.deepEqual(hrefs(albums).slice(0, 2), ['p-album', 'p-lane'], 'its Albums in the second')
    assert.ok(html.indexOf('id="podcast-index"') < html.indexOf('id="podcast-index-albums"') && html.indexOf('id="podcast-index-albums"') < html.indexOf('id="music-index"'), 'Shows, then Albums, then Music Index (under Songs)')
  })
})

await check('each side is cut twice: searchPodcastIndex keeps its side (so the batch lookup asks for nothing else), and the section draws only its side', async () => {
  await quiet(async () => {
    fresh()
    const p = await searchPodcastIndex(env(), 'longy', { side: 'podcasts' })
    assert.deepEqual(p.rows.map((r) => r.podcast_guid), ['p-show', 'p-null', 'p-pub'])
    fresh()
    const m = await searchPodcastIndex(env(), 'longy', { side: 'music' })
    assert.deepEqual(m.rows.map((r) => r.podcast_guid), ['p-album', 'p-lane', 'p-null'])
  })
  const both = { ok: true, rows: [{ podcast_guid: 'a', title: 'A', medium: 'podcast' }, { podcast_guid: 'b', title: 'B', medium: 'music' }] }
  const mus = podcastIndexHtml('zz', both, { asked: true, view: 'music' })
  assert.ok(!mus.includes('podcast-index-shows') && mus.includes('podcast-index-albums'), 'Music draws no Shows')
  const pod = podcastIndexHtml('zz', both, { asked: true, view: 'podcasts' })
  assert.ok(pod.includes('podcast-index-shows') && !pod.includes('podcast-index-albums'), 'Podcasts draws no Albums')
})

await check('a no-match says which kind of thing, per view', () => {
  const none = { ok: true, rows: [] }
  assert.match(podcastIndexHtml('zz', none, { asked: true }), /no show or album named like/)
  assert.match(podcastIndexHtml('zz', none, { asked: true, view: 'podcasts' }), /no show named like/)
  assert.match(podcastIndexHtml('zz', none, { asked: true, view: 'music' }), /no album named like/)
  // Rows of the other side only are a no-match for this one.
  assert.match(podcastIndexHtml('zz', { ok: true, rows: [{ podcast_guid: 'x', title: 'X', medium: 'music' }] }, { asked: true, view: 'podcasts' }), /no show named like/)
})

await check('the deeper-search buttons keep the view, and the default view\'s buttons are as they were', async () => {
  await quiet(async () => {
    fresh()
    const all = (await page('q=longy')).html
    assert.ok(all.includes('href="/search?q=longy&amp;pi=1#podcast-index"') && all.includes('href="/search?q=longy&amp;mi=1#music-index"'))
    const mus = (await page('q=longy&in=music')).html
    assert.ok(mus.includes('href="/search?q=longy&amp;in=music&amp;pi=1#podcast-index"') && mus.includes('href="/search?q=longy&amp;in=music&amp;mi=1#music-index"'))
  })
})

await check('the view reaches /api/search-pi, and search-page.js sends it', async () => {
  await quiet(async () => {
    fresh()
    const r = await piApi({ request: new Request('https://ob.invalid/api/search-pi?q=longy&in=podcasts'), env: env() })
    const h = (await r.json()).html
    assert.equal(piAsked('/search/music/byterm'), 0, '/api/search-pi asked the music lane under Podcasts')
    assert.ok(h.includes('podcast-index-shows') && !h.includes('podcast-index-albums'), 'the Podcasts section')
    fresh()
    const m = (await (await piApi({ request: new Request('https://ob.invalid/api/search-pi?q=longy&in=music'), env: env() })).json()).html
    assert.ok(m.includes('podcast-index-albums') && !m.includes('podcast-index-shows'), 'the Music section')
    const sp = read('assets/js/search-page.js')
    assert.ok(sp.includes("for (const k of ['q', 'sort', 'in'])"), 'search-page.js passes the view to the section endpoints')
    assert.match(sp, /searchHref\(q, key, view\) \+ asked/, 'a re-sort keeps the view')
  })
})

// The advisor's catch before the first report: the toggle's hrefs are drawn
// before a search is loaded in place, so a switch of view dropped it.
await check('a search loaded in place stays asked on the toggle and the other button, and a re-sort reads the address at the pick', () => {
  const sp = read('assets/js/search-page.js')
  const src = sp.slice(sp.indexOf('function keepAsked(param) {'), sp.indexOf('\n}\n', sp.indexOf('function keepAsked(param) {')) + 2)
  assert.ok(src.startsWith('function keepAsked'), 'keepAsked is in search-page.js')
  const links = [
    { href: '/search?q=longy' }, { href: '/search?q=longy&in=music' }, { href: '/search?q=longy&in=podcasts&mi=1' },
    { href: '/search?q=longy&mi=1#music-index' },
  ].map((o) => ({ ...o, getAttribute() { return this.href }, setAttribute(_, v) { this.href = v } }))
  const main = { querySelectorAll: (sel) => { assert.equal(sel, '.search-in a[href], .search-pi-go[href]'); return links } }
  const keepAsked = new Function('main', 'location', `${src}; return keepAsked`)(main, { href: 'https://onlyboosts.social/search?q=longy' })
  keepAsked('pi')
  assert.deepEqual(links.map((a) => a.href), [
    '/search?q=longy&pi=1', '/search?q=longy&in=music&pi=1', '/search?q=longy&in=podcasts&mi=1&pi=1', '/search?q=longy&mi=1&pi=1#music-index',
  ])
  keepAsked('pi')
  assert.equal(links[0].href, '/search?q=longy&pi=1', 'asked once, never twice')
  assert.ok(/history\.replaceState\(history\.state, '', here\)\s*keepAsked\(param\)/.test(sp), 'called after the in-place load')
  const sortAt = sp.indexOf('slot.append(sortControl(')
  assert.ok(sortAt > 0 && sp.indexOf("const asked = (here.get('pi')") > sortAt && sp.indexOf("const view = here.get('in')") > sortAt, 'the re-sort reads pi, mi and in when picked')
})

await check('searchPodcastIndex\'s default and the app\'s music lane are unchanged', async () => {
  await quiet(async () => {
    fresh()
    const d = await searchPodcastIndex(env(), 'longy')
    assert.deepEqual(d.rows.map((r) => r.podcast_guid), ['p-show', 'p-album', 'p-null', 'p-pub', 'p-lane'])
    fresh()
    const m = await searchPodcastIndex(env(), 'longy', { musicOnly: true })
    assert.equal(piAsked('/search/music/byterm'), 1)
    assert.deepEqual(m.rows.map((r) => r.podcast_guid), ['p-lane', 'p-null'])
  })
})

// ── The deeper searches ask themselves (Reed, 2026-12-27) ───────────────────
// askIndex is lifted out of the SHIPPED search-page.js and run against a
// small DOM: a press keeps its answer in the address and follows the link on
// failure; the page's own ask does neither.
function liftAskIndex() {
  const src = read('assets/js/search-page.js')
  const at = src.indexOf('async function askIndex(')
  assert.ok(at > 0, 'askIndex is in search-page.js')
  const end = src.indexOf('\n}\n', at)
  return src.slice(at, end + 2)
}
function harness({ answer, slots = [], inside = {} }) {
  const log = { replaced: 0, replaceState: 0, assign: 0, kept: 0, wired: 0, asked: [] }
  const label = { textContent: 'Search Podcast Index' }
  const attrs = {}
  const section = { replaceWith: () => { log.replaced++ } }
  const go = {
    href: 'https://ob.invalid/search?q=longy&pi=1#podcast-index', dataset: {}, lastChild: label,
    getAttribute: (k) => attrs[k] ?? null, setAttribute: (k, v) => { attrs[k] = v }, removeAttribute: (k) => { delete attrs[k] },
    closest: (sel) => (sel === '.search-pi' ? section : null),
  }
  const env = {
    location: { href: 'https://ob.invalid/search?q=longy', assign: () => { log.assign++ } },
    history: { state: null, replaceState: () => { log.replaceState++ } },
    fetch: async (u) => { log.asked.push(String(u)); if (answer === 'down') throw new Error('offline'); return new Response(JSON.stringify({ html: answer }), { status: 200 }) },
    document: { createElement: () => { const t = { content: {} }; Object.defineProperty(t, 'innerHTML', { set(v) { t.content.firstElementChild = v ? { html: v, querySelector: (sel) => inside[sel] || null } : null } }); return t } },
    wireRows: () => { log.wired++ }, keepAsked: () => { log.kept++ },
  }
  env.main = { querySelectorAll: () => slots }
  const fn = new Function(...Object.keys(env), `${liftAskIndex()}\nreturn askIndex`)(...Object.values(env))
  return { fn, go, log, label, attrs }
}

await check('the page asks Podcast Index and Music Index itself, every button still showing, at load', async () => {
  const sp = read('assets/js/search-page.js')
  assert.ok(/for \(const go of main\.querySelectorAll\?\.\('\.search-pi > \.search-pi-go'\) \|\| \[\]\) askIndex\(go, \{ auto: true \}\)/.test(sp))
  assert.ok(/main\.addEventListener\?\.\('click', \(e\) => \{[\s\S]*?askIndex\(go, \{ auto: false \}\)/.test(sp), 'a press still asks, as a press')
})

await check('the page\'s own ask puts the answer in place and leaves the address alone', async () => {
  const h = harness({ answer: '<section class="search-ext" id="podcast-index"></section>' })
  await h.fn(h.go, { auto: true })
  assert.deepEqual([h.log.replaced, h.log.wired, h.log.replaceState, h.log.kept, h.log.assign], [1, 1, 0, 0, 0])
  assert.ok(h.log.asked[0].startsWith('https://ob.invalid/api/search-pi?q=longy'))
})

await check('the page\'s own ask that fails, or comes back empty, leaves the button to be pressed', async () => {
  for (const answer of ['down', '']) {
    const h = harness({ answer })
    await h.fn(h.go, { auto: true })
    assert.deepEqual([h.log.replaced, h.log.assign, h.log.replaceState], [0, 0, 0], `answer ${JSON.stringify(answer)}`)
    assert.equal(h.label.textContent, 'Search Podcast Index', 'the label comes back')
    assert.equal(h.attrs['aria-busy'], undefined, 'not left busy')
  }
})

await check('a press keeps its answer in the address, and follows the link when the ask fails', async () => {
  const ok = harness({ answer: '<section class="search-ext"></section>' })
  await ok.fn(ok.go, { auto: false })
  assert.deepEqual([ok.log.replaced, ok.log.replaceState, ok.log.kept, ok.log.assign], [1, 1, 1, 0])
  const down = harness({ answer: 'down' })
  await down.fn(down.go, { auto: false })
  assert.equal(down.log.assign, 1)
})

await check('robots.txt keeps crawlers off the two in-place endpoints the page now asks itself', async () => {
  const r = read('robots.txt')
  assert.ok(/User-agent: \*\nAllow: \/\nDisallow: \/api\/search-pi\nDisallow: \/api\/search-mi\n/.test(r))
})

await check('⚠️ the order under All, top down: Artists, Shows and Albums, Episodes and Songs, Members last, each outside index under ours of the same kind (Reed, 2026-12-27 and 12-28)', async () => {
  const found = {
    shows: [{ podcast_guid: 's1', title: 'S' }], albums: [{ podcast_guid: 'a1', title: 'A', medium: 'music' }],
    episodes: [{ item_guid: 'e1', title: 'E', show: { guid: 's1' } }], songs: [{ item_guid: 'g1', title: 'G', show: { guid: 'a1' } }],
    artists: [{ guid: 'p1', name: 'P' }], members: [{ pk: '0'.repeat(64), npub: 'npub1x', name: 'M' }],
  }
  const ext = { piShows: '<section id="podcast-index"></section>', mi: '<section id="music-index"></section>', piAlbums: '<div data-ext-slot="podcast-index-albums" hidden></div>' }
  const html = resultsHtml('longy', found, { ext })
  const at = (m) => { const i = html.indexOf(m); assert.ok(i >= 0, m); return i }
  const order = ['id="artists"', 'id="shows"', 'id="podcast-index"', 'id="albums"', 'data-ext-slot="podcast-index-albums"', 'id="episodes"', 'id="songs"', 'id="music-index"', 'id="members"'].map(at)
  assert.deepEqual(order, [...order].sort((a, b) => a - b))
})

await check('an in-place answer under All moves Podcast Index\'s Albums into the slot under our Albums', async () => {
  const moved = []
  const albumsGroup = { id: 'podcast-index-albums' }
  const slot = { dataset: { extSlot: 'podcast-index-albums' }, replaceWith: (g) => moved.push(g) }
  const h = harness({ answer: '<section class="search-ext"></section>', slots: [slot], inside: { '#podcast-index-albums': albumsGroup } })
  await h.fn(h.go, { auto: true })
  assert.deepEqual(moved, [albumsGroup], 'the Albums group lands in the slot')
  assert.equal(h.log.replaced, 1, 'the section itself still takes the button\'s place')
  assert.equal(h.log.wired, 2, 'both places are wired')
  const none = harness({ answer: '<section class="search-ext"></section>', slots: [slot], inside: {} })
  moved.length = 0
  await none.fn(none.go, { auto: true })
  assert.deepEqual(moved, [], 'no Albums group, the slot stays empty')
})

console.log(`\n${passed} passed, ${failed} failed`)

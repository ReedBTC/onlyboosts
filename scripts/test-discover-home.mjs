/* The discovery homepage (2026-10-17): the URL split, the rails, the tile.
 *
 * What a change elsewhere would break, held here:
 *   - every rail the Function renders has its marker pair in index.html, and
 *     every marker pair has a renderer, so a rail cannot ship blank by name;
 *   - the legacy hash forward in index.html's head covers EVERY feed key and
 *     alias charts.html's controller resolves (the hashes in the wild);
 *   - no site file still links a feed as `/#…` — the address is /charts#… ;
 *   - the tile module is two-sided: no Date.now(), no unpinned locale, and
 *     its siblings imported relatively;
 *   - injectRail swaps exactly the marked block and nothing around it;
 *   - the Function renders the page from the asset shell with every rail
 *     filled, and a failing rail leaves its placeholder for the browser;
 *   - the featured carousel (2026-10-19) is one slide per generic rail, that
 *     rail's first place, in the page's rail order, described by one lookup
 *     each that may fail; hero.js is two-sided; with nothing to show the
 *     marker stays for the browser.
 *
 * Run: node scripts/test-discover-home.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { prepW } from './fill-windows.mjs'

const ROOT = new URL('..', import.meta.url).pathname
const read = (p) => readFileSync(join(ROOT, p), 'utf8')

let failed = 0
function check(name, fn) {
  try { fn(); console.log('  ✓', name) }
  catch (e) { failed++; console.log('  ✗', name); console.log('     ', e.message) }
}
async function checkAsync(name, fn) {
  try { await fn(); console.log('  ✓', name) }
  catch (e) { failed++; console.log('  ✗', name); console.log('     ', e.message) }
}

const index = read('index.html')
const charts = read('charts.html')
const { RAILS, injectRail, onRequestGet, buildHero, blurb, railOrder, injectHero } = await import('../functions/index.js')
const tile = await import('../assets/js/rail-tile.js?v=test')
const heroMod = await import('../assets/js/hero.js?v=test')
const heroShowCard = await import('../assets/js/show-card.js')

console.log('\nThe markers and the renderers agree:')
{
  const markers = [...index.matchAll(/<!--OB:RAIL:([a-z0-9-]+)-->/g)].map((m) => m[1])
  const closers = [...index.matchAll(/<!--\/OB:RAIL:([a-z0-9-]+)-->/g)].map((m) => m[1])
  check('every marker has a closer, in order', () => {
    assert.deepEqual(markers, closers)
    for (const k of markers) assert.ok(index.indexOf(`<!--OB:RAIL:${k}-->`) < index.indexOf(`<!--/OB:RAIL:${k}-->`))
  })
  check('every marker has a renderer and every renderer a marker', () => {
    assert.deepEqual([...markers].sort(), Object.keys(RAILS).sort())
  })
  check('the first four rails need no login; the personal rails come after', () => {
    const order = [...index.matchAll(/data-rail="([a-z0-9-]+)"/g)].map((m) => m[1])
    assert.deepEqual(order.slice(0, 4), ['chart-shows', 'chart-songs', 'chart-artists', 'hpw-week'])
    const personal = [...index.matchAll(/data-rail="([a-z0-9-]+)"[^>]*data-rail-personal/g)].map((m) => m[1])
    assert.ok(personal.length >= 1, 'there is at least one personal rail')
    for (const p of personal) assert.ok(order.indexOf(p) >= 3, `${p} is the fourth rail or later`)
    assert.deepEqual(order, ['chart-shows', 'chart-songs', 'chart-artists', 'hpw-week', 'playlists', 'personal', 'follows-latest', 'recommended', 'recommended-music', 'follows', 'follows-songs', 'albums-month', 'new-shows', 'new-music', 'most-favorited', 'movers', 'podroll',
      'lang-1', 'lang-2', 'lang-3', 'because',
      'episodes-week', 'episodes-month', 'episodes-year', 'shows-month', 'shows-year', 'songs-month', 'songs-year', 'albums-week', 'albums-year'],
      "Discover Playlists the fifth rail, under #40HPW and above the personal rails (Reed, 2026-12-19: \"I want people who aren't logged in to be able to see the playlists\") in Reed's order of 2026-11-29 (the three weekly charts, last week's final until Tuesday 08:00 Eastern, and #40HPW lead) over that of 2026-11-23 (the last 7 days' podcasts and songs above the three weekly charts; Top Albums This Month above New and Noteworthy) over that of 2026-10-21 with the 2026-10-22 additions: the language rails under Podcasters Recommend, the window rails at the foot, podcasts before music; New and Noteworthy split by medium on 2026-10-30; the signed-out carrot ahead of the personal rails and Latest From Podcasts You Follow first among them on 2026-11-08; Most Favorited Songs after New and Noteworthy Music on 2026-12-24, my placement for Reed to judge")
    for (const n of [1, 2, 3]) assert.match(index, new RegExp(`<section class="rail" data-rail="lang-${n}"[^>]*><!--OB:RAIL:lang-${n}-->`), `lang-${n}'s marker is tight against its section (so .rail:empty hides an empty slot)`)
    for (const k of ['chart-shows', 'chart-songs', 'chart-artists']) {
      assert.match(index, new RegExp(`<section class="rail" data-rail="${k}"[^>]*><!--OB:RAIL:${k}--><div class="rail-head">`), `${k}'s marker wraps its heading, which names the slot's mode`)
      assert.match(index, new RegExp(`<p class="rail-placeholder">[^<]*</p></div><!--/OB:RAIL:${k}--></section>`), `${k}'s placeholder sits inside the marker pair, where fillRail looks`)
    }
    assert.ok(!/data-rail="(shows|songs)-week"/.test(index), 'the two last-week rails came off the head (2026-11-29)')
    assert.ok(read('assets/css/discover.css').includes('.rail:empty { display: none; }'), 'an empty rail takes no room')
    assert.ok(!index.includes('artists-week') && !Object.keys(RAILS).includes('artists-week'), 'Top Artists This Week came off the page')
    assert.ok(index.includes('<h2 id="rail-recommended">Podcasts Recommended For You</h2>') && index.includes('<h2 id="rail-recommended-music">Songs Recommended For You</h2>'), 'both recommendation rails say what they recommend')
  })
}

console.log('\nThe legacy hash forward covers every feed address, on / and on /charts:')
{
  /* The forward is an inline IIFE in both heads; run the SHIPPED one against
     a stub location and read where it sent the reader. The two copies must
     agree, since a /#feed link and a /charts#feed link name the same view. */
  const forwardOf = (src, name) => {
    const a = src.indexOf('THE LEGACY HASH FORWARD')
    const o = src.indexOf('<script>', a), c = src.indexOf('</script>', o)
    assert.ok(a > 0 && o > a && c > o, `${name} carries the forward`)
    const body = src.slice(o + 8, c)
    return (hash, path = "/") => {
      let to = null
      new Function('location', body)({ hash, pathname: path, replace: (u) => { to = u } })
      return to
    }
  }
  const fwd = { 'index.html': forwardOf(index, 'index.html'), 'charts.html': forwardOf(charts, 'charts.html') }
  // Every address the hash router ever resolved: the FEEDS keys, the bare
  // canonical hashes, the retired aliases, and #boosts, each with and
  // without a view.
  const WANT = {
    '#shows': '/podcasts/shows', '#shows-global': '/podcasts/shows', '#shows-follows': '/podcasts/shows?scope=follows',
    '#episodes-global': '/podcasts/episodes', '#episodes-follows': '/podcasts/episodes?scope=follows',
    '#podcasts-global': '/podcasts/episodes', '#podcasts-follows': '/podcasts/episodes?scope=follows',
    '#albums': '/music/albums', '#albums-follows': '/music/albums?scope=follows',
    '#artists': '/music/artists', '#artists-global': '/music/artists', '#artists-follows': '/music/artists?scope=follows',
    '#songs-global': '/music/songs', '#songs-follows': '/music/songs?scope=follows',
    '#members': '/charts#hpw', '#members-global': '/boosts', '#members-follows': '/boosts?scope=follows',
    '#boosts': '/boosts', '#boosts-global': '/boosts', '#boosts-follows': '/boosts?scope=follows',
    '#shows?lang=de&range=1m&sort=sats': '/podcasts/shows?lang=de&range=1m&sort=sats',
    '#episodes-follows?range=1y': '/podcasts/episodes?scope=follows&range=1y',
    '#shows?': '/podcasts/shows',
  }
  for (const [name, f] of Object.entries(fwd)) {
    check(`${name}: every hash address lands on its page`, () => {
      for (const [h, to] of Object.entries(WANT)) assert.equal(f(h), to, h)
    })
    check(`${name}: a section id or nothing does not forward`, () => {
      for (const h of ['#discover', '#rail-shows-week', '#top', '', '#shows-x-y', '#showsx', '#recommended']) assert.equal(f(h), null, h || '(empty)')
    })
    check(`${name}: on /charts, the weekly boards' sections stay put (2026-11-22)`, () => {
      for (const h of ['#podcasts', '#songs', '#artists', '#hpw']) for (const p of ['/charts', '/charts/']) assert.equal(f(h, p), null, p + h)
      assert.equal(f('#songs-follows', '/charts'), '/music/songs?scope=follows')
      assert.equal(f('#shows', '/charts'), '/podcasts/shows')
      assert.equal(f('#songs', '/'), '/music/songs')
    })
  }
  check('the controller resolves every feed type the forward names', () => {
    const ctl = charts.slice(charts.indexOf('FEED BAR CONTROLLER'))
    for (const t of ['shows', 'episodes', 'albums', 'songs', 'artists', 'members']) assert.ok(ctl.includes(`'${t}-global':`), t)
  })
}

console.log('\nNo site file still links a feed as /#… or /charts#…:')
{
  const skip = new Set(['node_modules', 'login-widget', 'docs', '.git', '.claude', 'bots', 'data', 'preview-snapshot'])
  const files = []
  const walk = (d) => {
    for (const f of readdirSync(d)) {
      if (skip.has(f)) continue
      const p = join(d, f)
      if (statSync(p).isDirectory()) walk(p)
      else if (/\.(html|js|mjs|json|webmanifest)$/.test(f) && !p.includes('/assets/widgets/')) files.push(p)
    }
  }
  walk(ROOT)
  check('every feed link is a page (the addresses since 2026-10-21)', () => {
    const bad = []
    for (const p of files) {
      const s = readFileSync(p, 'utf8')
      /* /charts#podcasts, #songs, #artists and #hpw are the weekly boards'
         own sections since 2026-11-22, not feed addresses. */
      if (/["'`(]\/#(shows|albums|artists|episodes|songs|members|podcasts|boosts)/.test(s) ||
          /["'`(]\/charts#(shows|albums|episodes|members|boosts|(artists|songs|podcasts)-)/.test(s)) bad.push(p.slice(ROOT.length))
    }
    assert.deepEqual(bad, [])
  })
}

console.log('\nThe tile is two-sided:')
{
  const src = read('assets/js/rail-tile.js')
  check('no Date.now(), no unpinned locale', () => {
    assert.ok(!/Date\.now\(/.test(src))
    assert.ok(!/toLocale(Date|Time)?String\(\)/.test(src))
  })
  check('siblings are imported relatively, stamped', () => {
    for (const m of src.matchAll(/from '([^']+)'/g)) assert.match(m[1], /^\.\/[a-z-]+\.js\?v=/)
  })
  check('a tile renders the rank, the link and the art2 tail', () => {
    const h = tile.showTile({ guid: 'g-1', title: 'A <Show>', booster_count: 7, total_sats: 38849, image: 'http://a/x.jpg', artwork: 'https://a/y.jpg', rank: 2, tied: true }, 0)
    assert.ok(h.includes('href="/show/g-1"'))
    assert.ok(h.includes('>T2<'), 'the tie marker')
    // Since 2026-12-09 the thumbnail leads (test-thumbs.mjs), then the
    // picture, promoted to https, then art2.
    assert.ok(/src="\/thumb\/podcast\?id=g-1&amp;h=[0-9a-f]{8}"/.test(h), 'the thumbnail first')
    assert.ok(h.includes('data-art2="https://a/x.jpg"'), 'http promoted to https')
    assert.ok(h.includes('data-art3="https://a/y.jpg"'))
    assert.ok(h.includes('A &lt;Show&gt;'))
    assert.ok(h.includes('38.8k sats · 7 boosters'))
  })
  check('no artwork renders the glyph, no href renders no link', () => {
    const h = tile.tileHtml({ title: 'X', glyph: '🎵' })
    assert.ok(h.includes('rt-media--none') && h.includes('🎵') && !h.includes('<a '))
  })
  check('an empty rail says so', () => {
    assert.match(tile.railListHtml([], { empty: 'Nope' }), /rail-empty.*Nope/)
  })
}

console.log('\nThe injection and the Function:')
{
  check('injectRail swaps exactly the marked block', () => {
    const html = 'a<!--OB:RAIL:k-->old<!--/OB:RAIL:k-->b'
    assert.equal(injectRail(html, 'k', 'NEW'), 'aNEWb')
    assert.throws(() => injectRail(html, 'zz', 'x'), /marker/)
  })
  const okRails = Object.fromEntries(Object.keys(RAILS).map((k) => [k, async () => `<ol class="rail-list" data-k="${k}"></ol>`]))
  const calls = []
  const ASSETS = { fetch: async (req) => { calls.push(new URL(req.url).pathname); return new Response(index, { status: 200, headers: { 'Content-Type': 'text/html' } }) } }
  // Stub the DB so every rail fails (no tables): the placeholders must survive.
  const env = { ASSETS, DB: { prepare: () => ({ bind: () => ({ all: async () => { throw new Error('no db') }, first: async () => { throw new Error('no db') } }), all: async () => { throw new Error('no db') }, first: async () => { throw new Error('no db') } }) } }
  await checkAsync('a rail that fails leaves its placeholder for the browser; the page is still 200', async () => {
    const warn = console.warn; console.warn = () => {}
    let r
    try { r = await onRequestGet({ request: new Request('https://ob.invalid/'), env }) } finally { console.warn = warn }
    assert.equal(r.status, 200)
    const html = await r.text()
    assert.equal(calls[0], '/', 'the shell is fetched as / never /index.html')
    for (const k of Object.keys(RAILS)) assert.ok(html.includes(`<!--OB:RAIL:${k}-->`), `${k} placeholder kept`)
    assert.ok(html.includes('class="rail-placeholder"'))
    assert.ok(html.includes('<!--OB:HERO--><!--/OB:HERO-->'), 'no slides: the hero marker stays for the browser')
    assert.ok(!html.includes('data-hero'), 'no empty carousel')
  })
  await checkAsync('a redirect from the asset server is never passed through', async () => {
    const error = console.error; console.error = () => {}
    let r
    try { r = await onRequestGet({ request: new Request('https://ob.invalid/'), env: { ...env, ASSETS: { fetch: async () => new Response('', { status: 308, headers: { location: '/' } }) } } }) } finally { console.error = error }
    assert.equal(r.status, 503)
  })
  void okRails

  // THE RENDERED-PAGE CACHE: one render per tick whoever asks, keyed on the
  // shell's stamp, never the query; a partial render is never kept.
  const { homeCacheKey } = await import('../functions/index.js')
  function makeKv() {
    const store = new Map()
    return {
      store,
      get: async (k) => (store.has(k) ? store.get(k).value : null),
      getWithMetadata: async (k) => (store.has(k) ? store.get(k) : { value: null, metadata: null }),
      put: async (k, value, opts = {}) => { store.set(k, { value, metadata: opts.metadata ?? null }) },
    }
  }
  // A DB where every query answers empty: each rail renders (no rows), so the page is whole.
  function emptyDb(counter) {
    const ans = { all: async () => { counter.n++; return { results: [] } }, first: async () => { counter.n++; return null } }
    return { prepare: () => ({ bind: () => ans, ...ans }), batch: async (xs) => { counter.n++; return xs.map(() => ({ results: [] })) } }
  }
  const stamp = homeCacheKey(index)
  check('the cache key is the shell\'s stamp', () => {
    assert.match(stamp || '', /^home:html:ob-v\d+$/)
    assert.equal(homeCacheKey('no stamp here'), null)
  })
  await checkAsync('a shared link with ?fbclid= is served the kept page with no D1 read', async () => {
    const kv = makeKv(); const n = { n: 0 }
    const e = { ASSETS, DB: emptyDb(n), SIGN_RATELIMIT: kv }
    const warn = console.warn; console.warn = () => {}
    let a, b
    try {
      a = await (await onRequestGet({ request: new Request('https://ob.invalid/'), env: e })).text()
      const first = n.n
      assert.ok(first > 0, 'the first visit renders')
      assert.ok(kv.store.has(stamp), 'and keeps the whole render under the stamp')
      b = await (await onRequestGet({ request: new Request('https://ob.invalid/?fbclid=IwAR' + Math.random()), env: e })).text()
      assert.equal(n.n, first, 'the second visit asks D1 nothing')
    } finally { console.warn = warn }
    assert.equal(b, a, 'byte-identical page')
  })
  await checkAsync('a render with a failed rail is served but never kept', async () => {
    const kv = makeKv()
    const warn = console.warn; console.warn = () => {}
    try {
      const r = await onRequestGet({ request: new Request('https://ob.invalid/'), env: { ...env, SIGN_RATELIMIT: kv } })
      assert.equal(r.status, 200)
    } finally { console.warn = warn }
    assert.ok(![...kv.store.keys()].some((k) => k.startsWith('home:html:') && !k.endsWith(':lock')), 'nothing kept')
  })
  await checkAsync('a stale copy is served as is and refreshed behind it', async () => {
    const kv = makeKv(); const n = { n: 0 }
    kv.store.set(stamp, { value: 'OLD PAGE', metadata: { t: Math.floor(Date.now() / 1000) - 600 } })
    const waits = []
    const warn = console.warn; console.warn = () => {}
    let body
    try {
      body = await (await onRequestGet({ request: new Request('https://ob.invalid/'), env: { ASSETS, DB: emptyDb(n), SIGN_RATELIMIT: kv }, waitUntil: (p) => waits.push(p) })).text()
      await Promise.all(waits)
    } finally { console.warn = warn }
    assert.equal(body, 'OLD PAGE', 'the visitor never waits on the render')
    assert.equal(waits.length, 1)
    assert.notEqual(kv.store.get(stamp).value, 'OLD PAGE', 'the copy was refreshed')
    assert.ok(n.n > 0)
  })
}

console.log('\nThe search page:')
{
  const { onRequestGet: searchGet, resultsHtml } = await import('../functions/search.js')
  const shell = read('search.html')
  const ASSETS = { fetch: async () => new Response(shell, { status: 200, headers: { 'Content-Type': 'text/html' } }) }
  const dead = { prepare: () => ({ bind: () => ({ all: async () => { throw new Error('no db') }, first: async () => { throw new Error('no db') } }), all: async () => { throw new Error('no db') }, first: async () => { throw new Error('no db') } }) }
  // Rows since 2026-12-11 (Reed): a hit is result-row.js's row, no rank, no
  // figures, no link to the whole chart; each group a drawer that folds.
  check('resultsHtml is a LIST of rows in open drawers: no rank, no figures, no chart links, the verbs on each row', () => {
    const NPUB = 'npub1' + 'q'.repeat(58)
    const h = resultsHtml('bit', {
      shows: [{ guid: 'g1', title: 'A Pod', img: 'https://img.example/a.jpg', feed: 'https://feed.example/rss', medium: 'podcast', author: 'Host', boosts: 4, sats: 900, boosters: 2, rank: 35, tied: true }],
      albums: [{ guid: 'g2', title: 'An Album', img: '', medium: 'music', author: 'Band', boosts: 1, sats: 50, boosters: 1, rank: 3, tied: true }],
      episodes: [{ guid: 'e1', title: 'Ep One', date: 1700000000, boosts: 1, sats: 21, boosters: 1, latest: 1700000000, rank: 74,
        show: { guid: 'g1', title: 'A Pod', feed: 'https://feed.example/rss', medium: 'podcast' } }],
      songs: [{ guid: 's1', title: 'A Song', show: { guid: 'unknown:s1', title: 'Lost Album', medium: 'music' } }],
      artists: [{ guid: 'p1', title: 'Artist', boosts: 2, sats: 100, boosters: 2, albums: 1, rank: 1 }],
      members: [{ npub: NPUB, pk: 'ab', name: 'Reed', boosts: 3, sats: 1200, shows: 2 }],
    })
    assert.ok(h.includes('<q>bit</q>'))
    for (const id of ['shows', 'albums', 'episodes', 'songs', 'artists', 'members']) {
      assert.ok(new RegExp(`<section class="search-group" id="${id}">\\s*<details class="ep-drawer cs-drawer search-drawer" open>`).test(h), `${id} is an open drawer`)
    }
    assert.ok(!/data-show-card|data-episode-card|data-publisher-card|sup-podium|pcast-list|rail-list/.test(h), 'no chart card, wall or tile rail')
    assert.ok(!/\bT35\b|#35|>35<|\b74\b|>3<|T3\b/.test(h.replace(/<small class="search-count">\d+<\/small>/g, '')), 'no rank anywhere')
    assert.ok(!/\b900\b|sats|boosters/.test(h.replace(/<p class="search-lead">[\s\S]*?<\/p>/, '')), 'no figures on a row')
    assert.ok(!/href="\/(podcasts|music)\/(shows|albums|episodes|songs|artists)/.test(h) && !h.includes('The whole chart'), 'no link to the whole chart')
    assert.ok(h.includes('<a class="cs-link" href="/show/g1">') && h.includes('<span class="cs-meta">Host</span>'), 'a show row: its page and its author')
    assert.ok(/data-rr data-guid="g1" data-feed-url="https:\/\/feed\.example\/rss" data-title="A Pod" data-noun="show"/.test(h), 'the show row carries what onShowBoost reads')
    assert.ok(/data-fav="show" data-fav-id="podcast:guid:g1"/.test(h), 'Follow on a show row')
    assert.ok(/data-rr data-guid="e1" data-show-guid="g1"[^>]*data-noun="episode" data-boost-url="https:\/\/onlyboosts\.social\/episode\/e1"/.test(h), 'the episode row carries what onBoostClick reads')
    assert.ok(h.includes('<span class="cs-meta">A Pod · Nov 14, 2023</span>'), 'an episode row names its show and air date')
    assert.ok(/data-fav="episode" data-fav-id="podcast:guid:g1" data-fav-item="podcast:item:guid:e1"/.test(h), 'Favorite on an episode row')
    // Songs lead the music side (Reed, 2026-12-19): Shows, Episodes, Songs, Albums, Artists, Members.
    assert.deepEqual(['shows', 'episodes', 'songs', 'albums', 'artists', 'members'].map((id) => h.indexOf(`id="${id}"`)).every((v, i, a) => v > 0 && (i === 0 || v > a[i - 1])), true, 'the group order')
    const song = h.slice(h.indexOf('id="songs"'), h.indexOf('id="albums"'))
    assert.ok(!song.includes('data-rr') && !song.includes('data-fav'), 'a synthetic show guid leaves the page on no verb')
    assert.ok(/data-fav="artist" data-fav-id="podcast:publisher:guid:p1"/.test(h) && h.includes('<span class="cs-meta">1 album</span>'), 'an artist row')
    assert.ok(h.includes(`href="/booster/${NPUB}"`) && h.includes('cs-art cs-art--round'), 'a member row is round and links the member')
  })
  check('an empty answer says so', () => {
    assert.match(resultsHtml('zzz', {}), /Nothing in the OnlyBoosts Index matched/)
    assert.ok(!resultsHtml('zzz', {}).includes('data-search-sort'), 'no sort over nothing')
  })

  // The sort (Reed's ask, 2026-12-06): one control for the page, every group
  // asked for the same ordering under its endpoint's own key.
  const SS = await import('../assets/js/search-sort.js')
  check('the sort keys: chart is the default and elided; the episode groups spell boosters `count` and latest `recent`', () => {
    assert.deepEqual(SS.SEARCH_SORTS.map(([k]) => k), ['chart', 'sats', 'boosts', 'boosters', 'latest'])
    assert.equal(SS.searchSortOf('nonsense'), 'chart')
    assert.equal(SS.searchSortOf('episode'), 'chart', 'Latest episode is the episode chart\'s alone')
    assert.equal(SS.endpointSort('episodes', 'boosters'), 'count')
    assert.equal(SS.endpointSort('songs', 'latest'), 'recent')
    assert.equal(SS.endpointSort('shows', 'boosters'), 'boosters')
    assert.equal(SS.endpointSort('artists', 'latest'), 'latest')
    assert.equal(SS.searchHref('a b', 'chart'), '/search?q=a%20b')
    assert.equal(SS.searchHref('a b', 'sats'), '/search?q=a%20b&sort=sats')
    assert.ok(!SS.RANKED_SEARCH_SORTS.has('latest'), 'chronology wears no rank')
  })
  check('resultsHtml under a sort: the lead names the order, the menu carries it, and no row wears a rank', () => {
    const data = {
      shows: [{ guid: 'g1', title: 'A Pod', img: '', boosts: 4, sats: 900, boosters: 2, rank: 7, tied: false }],
      episodes: [{ guid: 'e1', title: 'Ep One', boosts: 1, sats: 21, boosters: 1, latest: 1700000000, rank: 12, show: { guid: 'g1', title: 'A Pod' } }],
      artists: [{ guid: 'p1', title: 'Artist', boosts: 2, sats: 100, boosters: 2, albums: 1, rank: 4 }],
    }
    const chart = resultsHtml('bit', data)
    assert.ok(chart.includes('data-search-sort="chart"') && chart.includes('<p class="search-lead">3 results in the OnlyBoosts Index.</p>'))
    const sats = resultsHtml('bit', data, { sort: 'sats' })
    assert.ok(sats.includes('data-search-sort="sats"') && sats.includes('3 results in the OnlyBoosts Index, most sats first.'))
    const latest = resultsHtml('bit', data, { sort: 'latest' })
    assert.ok(latest.includes('most recently boosted first'))
    for (const h of [chart, sats, latest]) assert.ok(!/#7\b|>7<|#12\b|>12<|#4\b|>4</.test(h), 'no rank under any sort')
    assert.equal(resultsHtml('bit', data, { sort: 'junk' }), chart, 'a junk sort is the default')
  })
  // A DB that answers nothing and keeps every statement it was handed.
  const capture = () => {
    const seen = []
    const stmt = (sql) => { const o = { bind: () => o, all: async () => ({ results: [] }), first: async () => null, raw: async () => [], run: async () => ({}) }; seen.push(sql); return o }
    return { seen, DB: { prepare: stmt, batch: async (xs) => xs.map(() => ({ results: [] })) } }
  }
  const SUM = '(r_sats + r_boosts + r_boosters)'
  await checkAsync('every group is ASKED under the page\'s sort (the hits change, not only their order)', async () => {
    const { searchEverything } = await import('../functions/search.js')
    const warn = console.warn; console.warn = () => {}
    try {
      for (const [sort, col] of [['chart', null], ['sats', 'total_sats'], ['boosts', 'boost_count'], ['boosters', 'booster_count'], ['latest', 'latest_ts']]) {
        const c = capture()
        await searchEverything({ DB: c.DB }, new Request('https://ob.invalid/search?q=bit'), 'bit', sort)
        const ranked = c.seen.filter((s) => /_fts MATCH|publishers/.test(s) && /AS rank/.test(s))
        assert.equal(ranked.length, 5, `${sort}: shows, albums, episodes, songs and artists each ask`)
        if (!col) { assert.equal(c.seen.filter((s) => s.includes(SUM)).length, 5, 'chart: the rank sum, five times'); continue }
        assert.equal(c.seen.filter((s) => s.includes(SUM)).length, 0, `${sort}: no chart rank sum`)
        for (const s of ranked) assert.match(s, new RegExp(`RANK\\(\\) OVER \\(ORDER BY (e\\.)?${col} DESC\\) AS rank`), `${sort} ranks by ${col}`)
      }
    } finally { console.warn = warn }
  })
  await checkAsync('?sort= reaches the page, and a junk value is chart rank', async () => {
    const warn = console.warn; console.warn = () => {}
    try {
      for (const [qs, want, sums] of [['&sort=latest', 'latest', 0], ['&sort=DROP', 'chart', 5]]) {
        const c = capture()
        const r = await searchGet({ request: new Request('https://ob.invalid/search?q=bitcoin' + qs), env: { ASSETS, DB: c.DB } })
        assert.equal(r.status, 200)
        await r.text()
        assert.equal(c.seen.filter((s) => s.includes(SUM)).length, sums, qs)
      }
    } finally { console.warn = warn }
  })
  // The Coordinator's review after the Primal worm, 2026-12-10: a string
  // replacement expands $` $& $' and $$, so a query of $& closed value="…"
  // and the next words became attributes of the nav's search box.
  await checkAsync('a query is written back as text: $` $& $\' and $$ expand to nothing', async () => {
    const warn = console.warn; console.warn = () => {}
    const error = console.error; console.error = () => {}
    const escQ = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
    try {
      for (const q of ['$` autofocus onfocus=alert(1) x', '$&zz onfocus=alert(1)', "$'zz", '$$ and $1', '"><script>alert(1)</script>']) {
        const r = await searchGet({ request: new Request('https://ob.invalid/search?q=' + encodeURIComponent(q)), env: { ASSETS, DB: dead } })
        const html = await r.text()
        const field = html.match(/<input id="nav-search-q" type="search" name="q" value="([^"]*)" placeholder=/)
        assert.ok(field, `${q}: the search box is intact`)
        assert.equal(field[1], escQ(q), `${q}: the value is the query, escaped, and nothing else`)
        assert.equal(html.split('id="nav-search-q"').length, 2, `${q}: the box appears once`)
        assert.ok(html.includes(`<title>${escQ(q)} — Search — OnlyBoosts</title>`), `${q}: the title`)
        // Inside a tag, outside a quoted value: an attribute the query made.
        assert.ok(!/<[^>]*\s(onfocus|autofocus)[\s=>]/.test(html.replace(/="[^"]*"/g, '=""')), `${q}: no attribute escapes`)
        assert.ok(!html.includes('<script>alert(1)'), `${q}: no tag escapes`)
      }
    } finally { console.warn = warn; console.error = error }
  })
  // Search All of Podcast Index (Reed, 2026-12-11): ours by default, Podcast
  // Index only when the reader asks, by a link under the results.
  await checkAsync('the Podcast Index search is offered under the results and asked only on &pi=1', async () => {
    const warn = console.warn; console.warn = () => {}
    const realFetch = globalThis.fetch
    const asked = []
    const FEEDS = [
      { podcastGuid: 'g-1', title: 'Bitcoin <Show>', author: 'Host', image: 'https://img.example/1.jpg', medium: 'podcast' },
      { podcastGuid: '', title: 'No Guid Show' },
      { podcastGuid: 'g-dead', title: 'Dead Show', dead: 1 },
      { podcastGuid: 'g-2', title: 'Bitcoin Album', medium: 'music', image: 'javascript:alert(1)' },
      { podcastGuid: 'g-4', title: 'Bitcoin Talk', value: { model: {}, destinations: [] } },
      { podcastGuid: 'g-5', title: 'Bitcoin Radio' },
    ]
    let down = false
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url)
      asked.push(u)
      if (down) return new Response('', { status: 429 })
      // The batch lookup says which feeds take boosts: g-1 does, g-5 does not;
      // the rest it does not answer, so they stay unknown.
      if (u.endsWith('/podcasts/batch/byguid') && init.method === 'POST') {
        const all = [{ podcastGuid: 'g-1', title: 'Bitcoin <Show>', valueBlock: '{"destinations":[{}]}' }, { podcastGuid: 'g-5', title: 'Bitcoin Radio', valueBlock: null }]
        return new Response(JSON.stringify({ feeds: all.filter((f) => JSON.parse(init.body).includes(f.podcastGuid)) }))
      }
      if (u.includes('/search/music/byterm')) return new Response(JSON.stringify({ feeds: [FEEDS[3], { podcastGuid: 'g-3', title: 'Bitcoin Songs' }] }))
      if (u.includes('/search/byterm')) return new Response(JSON.stringify({ feeds: FEEDS }))
      return new Response('', { status: 404 })
    }
    const env = { ASSETS, DB: dead, PODCAST_INDEX_KEY: 'k', PODCAST_INDEX_SECRET: 's' }
    try {
      const plain = await (await searchGet({ request: new Request('https://ob.invalid/search?q=bitcoin'), env })).text()
      assert.ok(/<section class="search-pi" id="podcast-index"><a class="btn btn-boost search-pi-go" rel="nofollow" href="\/search\?q=bitcoin&amp;pi=1#podcast-index"><svg[\s\S]*?<\/svg>Search Podcast Index<\/a><\/section>/.test(plain), 'the offer is the button alone')
      assert.equal(asked.length, 0, 'Podcast Index asked without the reader asking')

      const r = await searchGet({ request: new Request('https://ob.invalid/search?q=bitcoin&pi=1'), env })
      const html = await r.text()
      assert.equal(r.headers.get('Cache-Control'), 'public, max-age=60')
      const section = html.slice(html.indexOf('id="podcast-index"'))
      const links = [...section.matchAll(/<a class="cs-link" href="([^"]+)" rel="nofollow">[\s\S]*?<span class="cs-title">([^<]+)<\/span>/g)].map((m) => [m[1], m[2]])
      // Split by medium since 2026-12-22, as ours are: Shows (byterm's feeds
      // that are not music, an unlabelled one included), then Albums
      // (byterm's music, then the music lane's).
      assert.deepEqual(links, [['/show/g-1', 'Bitcoin &lt;Show&gt;'], ['/show/g-4', 'Bitcoin Talk'], ['/show/g-5', 'Bitcoin Radio'], ['/show/g-2', 'Bitcoin Album'], ['/show/g-3', 'Bitcoin Songs']],
        'Shows then Albums, byterm before the music lane in each, no guid-less or dead feed, no duplicate, titles escaped')
      assert.ok(/Bitcoin Album<\/span><span class="cs-meta">Album<\/span>/.test(section), 'a music-lane row is an Album')
      assert.ok(/data-fav="show" data-fav-id="podcast:guid:g-1"/.test(section) && /data-rr data-guid="g-1"/.test(section), 'Follow and Boost on a Podcast Index row')
      assert.ok(section.includes('<details class="ep-drawer cs-drawer search-drawer" open>'), 'the same drawer as our groups')
      assert.ok(!/data-guid="g-4"/.test(section) && /data-fav-id="podcast:guid:g-4"/.test(section), 'a feed Podcast Index says has no value block gets Follow and no Boost')
      assert.ok(!/data-guid="g-5"/.test(section) && /data-fav-id="podcast:guid:g-5"/.test(section), 'a row the batch says has no value block takes no Boost')
      assert.ok(/data-guid="g-1"/.test(section) && /data-guid="g-3"/.test(section), 'a row with a value block, and a row nobody answered for, keep Boost')
      assert.equal(asked.filter((u) => u.endsWith('/podcasts/batch/byguid')).length, 1, 'one batch call names the value blocks')
      assert.ok(!section.includes('javascript:'), 'an unsafe artwork URL reaches the page')

      down = true
      const failed = await searchGet({ request: new Request('https://ob.invalid/search?q=bitcoin&pi=1'), env })
      assert.equal(failed.headers.get('Cache-Control'), 'no-store', 'a Podcast Index failure is cached')
      assert.ok((await failed.text()).includes('Podcast Index didn’t answer'))

      // In place (Reed, 2026-12-11): the button's answer comes from
      // /api/search-pi, the same section, and the page swaps it in.
      const { onRequestGet: piApi } = await import('../functions/api/search-pi.js')
      const apiDown = await piApi({ request: new Request('https://ob.invalid/api/search-pi?q=bitcoin'), env })
      assert.equal(apiDown.headers.get('Cache-Control'), 'no-store', 'the endpoint keeps no failure')
      assert.ok((await apiDown.json()).html.includes('Try Podcast Index again'), 'the failure section, with its retry button')
      down = false
      const apiOk = await piApi({ request: new Request('https://ob.invalid/api/search-pi?q=bitcoin'), env })
      assert.equal(apiOk.headers.get('Cache-Control'), 'public, max-age=60')
      const okHtml = (await apiOk.json()).html
      assert.ok(okHtml.startsWith('<section class="search-ext" id="podcast-index"><section class="search-group" id="podcast-index-shows">') && okHtml.includes('href="/show/g-1" rel="nofollow"'), 'the same section the page renders')
      assert.equal((await (await piApi({ request: new Request('https://ob.invalid/api/search-pi?q=b'), env })).json()).html, '', 'a one-letter query asks nothing')
      const sp = read('assets/js/search-page.js')
      assert.ok(sp.includes("new URL(go.dataset.api || '/api/search-pi', location.href)") && sp.includes('section.replaceWith(fresh)') && /history\.replaceState\(/.test(sp) && sp.includes("closest?.('.search-pi-go')"),
        'search-page.js loads the section in place rather than following the link')
      asked.length = 0
      const npub = 'npub1nmd7u4f5ewsjn6wp4zd9pc4jnadtmluanfhm2g0xryrdga7e7xxq0as4ck'
      const key = await (await searchGet({ request: new Request(`https://ob.invalid/search?q=${npub}&pi=1`), env })).text()
      assert.ok(!key.includes('id="podcast-index"') && asked.filter((u) => u.includes('podcastindex')).length === 0, 'a pasted key is a member lookup')
    } finally { console.warn = warn; globalThis.fetch = realFetch }
  })
  check('no edge-rendered page gives .replace() a string carrying ${…}: the replacement is a function', () => {
    for (const f of ['functions/search.js', 'functions/discover/[key].js', 'functions/_shared/year-page.js', 'functions/_shared/charts-page.js']) {
      const bad = read(f).split('\n').filter((l) => /\.replace\([^)]*?,\s*`[^`]*\$\{/.test(l) && !/,\s*\(\)\s*=>\s*`/.test(l))
      assert.deepEqual(bad, [], f)
    }
  })
  check('search-page.js mounts the charts page\'s own sort menu, from the shared list', () => {
    const src = read('assets/js/search-page.js')
    assert.match(src, /import \{ sortControl \} from '\/assets\/js\/feed-controls\.js\?v=/)
    assert.match(src, /from '\/assets\/js\/search-sort\.js\?v=/)
    assert.match(src, /slot\.append\(sortControl\(SEARCH_SORTS, current,/, 'mounted in the Function\'s slot')
    assert.match(src, /querySelector\?\.\('\[data-search-sort\]'\)/)
    assert.match(src, /location\.assign\(searchHref\(q, key, view\) \+ asked\)/, 'a re-sort keeps an asked Podcast Index or Music Index search, and the view')
    assert.ok(src.includes("(here.get('pi') === '1' ? '&pi=1' : '')"), 'the Podcast Index search among them')
    assert.ok(read('assets/css/discover.css').includes('.search-sort {'))
  })
  check('a show or artist card\'s drawer rows are styled in feed-cards.css, which every page painting those cards loads', () => {
    // Reed's screenshot, 2026-12-06: on /search the rows were a bulleted,
    // underlined list, because these rules lived in charts.html's <style>.
    const fc = read('assets/css/feed-cards.css')
    for (const sel of ['.ob-ep-list {', '.ob-ep {', '.ob-ep-main {', '.ob-ep-title {', '.ob-ep-meta {', '.ob-ep-sats {', 'a.ob-show-link {', '.ob-show-latest {', '.ob-show-note {', '.ob-show-stats {']) {
      assert.ok(fc.includes(sel), sel)
    }
    for (const page of ['search.html', 'discover.html', 'charts.html']) assert.ok(read(page).includes('/assets/css/feed-cards.css'), page)
    for (const page of ['search.html', 'discover.html', 'charts.html', 'index.html']) assert.ok(!/\.ob-ep-list\s*\{|\.ob-ep-title\s*\{/.test(read(page)), `${page}: no page-local copy`)
  })
  await checkAsync('no query serves the shell untouched; a query with a dead DB still answers 200', async () => {
    const warn = console.warn; console.warn = () => {}
    const error = console.error; console.error = () => {}
    try {
      const r0 = await searchGet({ request: new Request('https://ob.invalid/search'), env: { ASSETS, DB: dead } })
      assert.equal(r0.status, 200)
      assert.ok((await r0.text()).includes('<!--OB:SEARCH-->'))
      const r1 = await searchGet({ request: new Request('https://ob.invalid/search?q=bitcoin'), env: { ASSETS, DB: dead } })
      assert.equal(r1.status, 200)
      const html = await r1.text()
      assert.ok(html.includes('value="bitcoin"'), 'the query is back in the field')
      assert.ok(html.includes('<title>bitcoin — Search — OnlyBoosts</title>'))
    } finally { console.warn = warn; console.error = error }
  })
  check('the nav form submits to /search and the charts page carries no feed search box', () => {
    assert.ok(read('partials/nav.html').includes('action="/search"'))
    assert.ok(!charts.includes('data-feed-search'))
    assert.ok(!charts.includes('members-find'))
  })
  check('a member tile: gold past the goal, the HPW line', () => {
    const h = tile.memberTile({ npub: 'npub1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq', pk: 'ab', name: 'Reed', seconds: 41 * 3600, episodes: 26 }, 0, 40)
    assert.ok(h.includes('rt-rank--gold') && h.includes('>41.0 HPW</span>') && !h.includes('episode') && h.includes('href="/booster/npub1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq"'))
    assert.ok(h.includes('rail-tile--person'), 'a member is a person tile (round)')
    assert.ok(!tile.showTile({ guid: 'g', title: 'T' }, 0).includes('rail-tile--person'), 'a show is not')
    const h2 = tile.memberTile({ npub: 'npub1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq', pk: 'ab', name: 'Reed', seconds: 2 * 3600, episodes: 1 }, 3, 40)
    assert.ok(!h2.includes('rt-rank--gold') && h2.includes('>2.0 HPW</span>'))
  })
  check('the rank explainer: a figure click is caught, and every ranked rail names its window', () => {
    const src = readFileSync(new URL('../assets/js/discover.js', import.meta.url), 'utf8')
    assert.ok(/closest\?\.\('\.rt-ranks \.rt-fig'\)\)?[\s\S]{0,40}\n?\s*if \(fig && scopeOf\(fig\)\) \{ e\.preventDefault\(\); e\.stopPropagation\(\)/.test(src), 'the click does not follow the tile link')
    assert.ok(/\}, true\)\ndocument\.addEventListener\('keydown'/.test(src), 'caught in the capture phase')
    const body = src.slice(src.indexOf('const NOUN ='), src.indexOf('const FIG_WHAT'))
    const fakeDoc = { querySelector: (sel) => (sel.includes('lang-1') ? { dataset: { lang: 'de' } } : sel.includes('chart-songs') && sel.includes('data-window') ? { dataset: { window: 'final' } } : null) }
    const { railScope, ordinal } = new Function('document', 'languageName', body + '; return { railScope, ordinal }')(fakeDoc, (l) => ({ de: 'German' })[l] || l)
    const fake = {}
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
    const ranked = [...html.matchAll(/data-rail="([a-z0-9-]+)"/g)].map((m) => m[1])
      .filter((k) => /^(shows|albums|episodes|songs)-(week|month|year)$|^lang-\d$/.test(k))
    assert.ok(ranked.length >= 12, 'found the ranked rails')
    for (const k of ranked) assert.ok(railScope(k, fake), k)
    for (const [k, noun] of [['chart-shows', 'podcast'], ['chart-artists', 'artist']]) assert.deepEqual(railScope(k, fake), { noun, when: 'this week', span: 'since Monday, US Pacific time' }, k)
    assert.deepEqual(railScope('chart-songs', fake), { noun: 'song', when: 'last week', span: 'Monday to Sunday, US Pacific time' }, 'a head slot showing last week explains its figures in that week')
    assert.equal(railScope('albums-month', fake).when, 'this month')
    assert.equal(railScope('lang-1', fake).noun, 'German podcast')
    assert.equal(railScope('movers', fake).when, 'in the last week', 'the Movers slide is the last 7 days\' chart place')
    assert.equal(railScope('new-shows', fake), null)
    assert.ok(src.includes("removeAttribute('aria-expanded')"), 'a closed note un-expands its figure')
    assert.ok(tile.langRailHtml(1, 'de', []).includes('data-lang="de"'), 'the language rail names its subtag')
    const css = readFileSync(new URL('../assets/css/discover.css', import.meta.url), 'utf8')
    assert.ok(/\.rt-sub \{\n  position: relative;/.test(css) && css.includes('.hero-ranks { position: relative;'), 'the hidden labels stay inside the scroller')
    assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 101, 111].map(ordinal), ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '101st', '111th'])
    const movers = html.slice(html.indexOf('data-rail="movers"'), html.indexOf('</section>', html.indexOf('data-rail="movers"')))
    assert.ok(!movers.includes('/charts/podcasts') && movers.includes('rail-more--note'), 'Movers explains itself, no chart link')
  })
  check('a charted tile carries the triplet, an uncharted one the figures', () => {
    // Sats, boosts, boosters: the site's one order (Reed's call, 2026-10-29),
    // each figure behind its icon and its own tooltip.
    const figs = (h) => [...h.matchAll(/<span class="rt-sr">Rank in (\w+): <\/span><span class="rt-hash">#<\/span>(\d+)<\/span>/g)].map((m) => `${m[1]}=${m[2]}`)
    const a = tile.showTile({ guid: 'g', title: 'T', r_sats: 3, r_boosters: 1, r_boosts: 2 }, 0)
    assert.deepEqual(figs(a), ['sats=3', 'boosts=2', 'boosters=1'])
    assert.equal((a.match(/class="rt-fig"[^>]*><svg class="rt-ico"/g) || []).length, 3, 'one icon per figure')
    assert.ok(!a.includes('rt-medium') && !tile.albumTile({ guid: 'g', title: 'T' }, 0).includes('rt-medium'), 'a one-sided rail\'s mapper prints no medium badge')
    const mixed = tile.tileHtml({ title: 'T', medium: 'music' })
    assert.ok(/class="rt-medium rt-medium--music">.*Music<\/span>/.test(mixed) && tile.tileHtml({ title: 'T', medium: 'podcast' }).includes('rt-medium--podcast'), 'a mixed rail\'s badge says its word')
    const fn = readFileSync(new URL('../functions/index.js', import.meta.url), 'utf8')
    const railSrc = (k) => fn.slice(fn.indexOf(`"${k}": async`), fn.indexOf('\n  },', fn.indexOf(`"${k}": async`)))
    const newSrc = fn.slice(fn.indexOf('async function newRail('), fn.indexOf('\n}', fn.indexOf('async function newRail(')))
    assert.ok(railSrc('podroll').includes('medium: r.medium') && !/medium: "podcast",\n    \}\)\)/.test(railSrc('movers')) && !newSrc.includes('medium: r.medium'), 'the badge on the one mixed rail only (New and Noteworthy is two one-sided rails since 2026-10-30)')
    assert.ok(newSrc && !newSrc.includes('sub:'), 'New and Noteworthy prints no line under a tile')
    assert.ok(!tile.memberTile({ npub: 'npub1x', pk: 'ab', seconds: 1, episodes: 1 }, 0).includes('rt-medium'), 'a person has none')
    assert.equal((a.match(/class="rt-slash"/g) || []).length, 2, 'two slashes between three places')
    assert.ok(a.includes('rt-trip rt-d3'), 'the digit count sizes the line')
    const bareA = tile.bare(tile.showTile)({ guid: 'g', title: 'T', r_sats: 3, r_boosters: 1, r_boosts: 2, boosters: 7, sats: 9 }, 0)
    assert.ok(!bareA.includes('rt-sub') && bareA.includes('rt-title'), 'a personal rail\'s tile carries no figure line')
    const disc = readFileSync(new URL('../assets/js/discover.js', import.meta.url), 'utf8')
    // The music rail lists songs since 2026-12-19 (Reed), on the song tile, bare too.
    for (const t of ['map(bare(showTile))', 'map(bare(songTile))', "bare(b.seed.medium === 'music' ? albumTile : showTile)"]) assert.ok(disc.includes(t), t)
    assert.equal(tile.rankTriplet({ chart: { sats: 1, boosts: 2 } }), null, 'a partial chart object prints no triplet')
    assert.ok(a.includes('role="button" tabindex="0"'), 'a figure takes the keyboard')
    assert.ok(a.includes('data-fig="sats" data-place="3"') && a.includes('data-fig="boosters" data-place="1"'), 'each figure names itself for the explainer')
    assert.ok(a.includes('title="#3 in sats"') && a.includes('title="#1 in boosters"'))
    assert.deepEqual(figs(tile.showTile({ guid: 'g', title: 'T', chart: { sats: 5, boosters: 4, boosts: 6 } }, 0)), ['sats=5', 'boosts=6', 'boosters=4'])
    assert.equal(tile.rankTriplet({ r_sats: 3, r_boosters: 1, r_boosts: 2 }), '3/2/1')
    assert.ok(tile.showTile({ guid: 'g', title: 'T', boosters: 7, sats: 38849 }, 0).includes('38.8k sats · 7 boosters'))
  })
}

console.log('\nThe featured carousel:')
{
  const src = read('assets/js/hero.js')
  check('hero.js is two-sided: no Date.now(), no unpinned locale, siblings relative and stamped', () => {
    assert.ok(!/Date\.now\(/.test(src))
    assert.ok(!/toLocale(Date|Time)?String\(\)/.test(src))
    for (const m of src.matchAll(/from '([^']+)'/g)) assert.match(m[1], /^\.\/[a-z-]+\.js\?v=/)
  })
  check('the hero marker sits in index.html above the first rail', () => {
    const at = index.indexOf('<!--OB:HERO--><!--/OB:HERO-->')
    assert.ok(at > 0)
    assert.ok(at < index.indexOf('data-rail="chart-shows"'))
  })
  check('railOrder reads the generic rails in page order and skips the personal ones', () => {
    const order = railOrder(index)
    assert.deepEqual(order.slice(0, 4), ['chart-shows', 'chart-songs', 'chart-artists', 'hpw-week'])
    assert.deepEqual([...order].sort(), Object.keys(RAILS).sort(), 'every generic rail, nothing else')
    assert.ok(!order.includes('recommended') && !order.includes('because'))
  })
  check('injectHero swaps exactly the marked block', () => {
    assert.equal(injectHero('a<!--OB:HERO-->x<!--/OB:HERO-->b', 'H'), 'aHb')
    assert.throws(() => injectHero('ab', 'H'), /marker/)
  })
  check('blurb strips tags and entities and clips at a word', () => {
    assert.equal(blurb('<p>Hello &amp; <b>welcome</b></p>\n\n  to the  show'), 'Hello & welcome to the show')
    const long = blurb('word '.repeat(80), 60)
    assert.ok(long.length <= 61 && long.endsWith('…') && !long.endsWith(' …'), long)
    assert.equal(blurb(null), '')
  })
  check('the show mapper: eyebrow, triplet, Open, a Boost pill off the guid', () => {
    const s = heroMod.weekSlide('chart-shows', 'final', { guid: 'g-1', title: 'A <Show>', image: 'http://a/x.jpg', artwork: 'https://a/y.jpg', booster_count: 7, total_sats: 38849, r_sats: 1, r_boosters: 2, r_boosts: 1 })
    assert.equal(s.kind, 'show'); assert.equal(s.eyebrow, '#1 Podcast Last Week'); assert.ok(s.ranks.includes('Rank in boosts: </span><span class="rt-hash">#</span>1<') && s.ranks.indexOf('in boosts') < s.ranks.indexOf('in boosters'))
    const h = heroMod.slideHtml(s, 0, 3)
    assert.ok(h.includes('data-slide="chart-shows"') && h.includes('data-kind="show"'))
    assert.ok(h.includes('data-guid="g-1"') && h.includes('data-noun="show"') && h.includes('data-title="A &lt;Show&gt;"'), 'the show card\'s attributes for its boost handler')
    assert.ok(h.includes('class="ob-boost-pill hero-boost" data-hero-boost hidden'), 'the pill ships hidden')
    assert.ok(h.includes('>Open the show</a>') && h.includes('href="/show/g-1"'))
    assert.ok(h.includes('class="hero-bg"') && /src="\/thumb\/podcast\?id=g-1&amp;h=[0-9a-f]{8}"/.test(h) && h.includes('data-art2="https://a/x.jpg"') && h.includes('data-art3="https://a/y.jpg"'), 'thumbnail, picture, art2 (2026-12-09)')
    assert.ok(h.includes('fetchpriority="high"') && !h.includes('loading="lazy"'), 'the first slide loads eagerly')
    assert.ok(heroMod.slideHtml(s, 1, 3).includes('loading="lazy"'), 'later slides lazily')
    assert.ok(h.includes('aria-label="1 of 3: #1 Podcast Last Week"'))
  })
  check('an album slide says album; the unlinked podroll target has no Open and no Boost', () => {
    const a = heroMod.showSlide('albums-month', { guid: 'g-2', title: 'LP', author: 'Band', medium: 'music', boosters: 3, sats: 100 })
    assert.equal(a.kind, 'album'); assert.equal(a.boost.noun, 'album'); assert.equal(a.from.title, 'Band')
    const u = heroMod.showSlide('podroll', { guid: 'g-3', title: 'Elsewhere' }, { href: null, line: 'On 4 podrolls' })
    assert.equal(u.boost, null)
    const h = heroMod.slideHtml(u)
    assert.ok(!h.includes('hero-btn') && !h.includes('data-hero-boost') && h.includes('On 4 podrolls'))
  })
  check('an episode slide carries the episode card\'s attributes and its note link', () => {
    const e = heroMod.episodeSlide('episodes-year', { guid: 'ep/1', title: 'Ep One', img: 'https://a/e.jpg', show: { guid: 'g-1', title: 'A Show', feed: 'https://a/feed.xml', medium: 'podcast' }, boosters: 2, sats: 50, chart: { sats: 1, boosters: 1, boosts: 2 } })
    assert.equal(e.kind, 'episode')
    const h = heroMod.slideHtml(e)
    assert.ok(h.includes('data-guid="ep/1"') && h.includes('data-show-guid="g-1"') && h.includes('data-feed-url="https://a/feed.xml"') && h.includes('data-noun="episode"'))
    assert.ok(h.includes('data-boost-url="https://onlyboosts.social/episode/ep%2F1"'), 'episode-link.js\'s answer')
    assert.ok(h.includes('href="/episode/ep%2F1"') && h.includes('>A Show</a>') && h.includes('Rank in boosts: </span><span class="rt-hash">#</span>2<'))
    const song = heroMod.episodeSlide('songs-year', { guid: 's1', title: 'Song', show: { guid: 'g-2', title: 'LP', medium: 'music' } })
    assert.equal(song.kind, 'song'); assert.equal(song.boost.noun, 'song')
  })
  check('an artist slide has no boost; a member slide is a person, gold past the goal', () => {
    const ar = heroMod.artistSlide('artists-week', { guid: 'pub-1', title: 'Band', booster_count: 4, total_sats: 900 })
    assert.equal(ar.boost, null)
    assert.ok(heroMod.slideHtml(ar).includes('href="/artist/pub-1"'))
    const m = heroMod.memberSlide('hpw-week', { pk: 'f'.repeat(64), npub: 'npub1' + 'q'.repeat(58), name: 'Reed', pic: 'https://a/p.jpg', seconds: 41 * 3600, episodes: 26 }, 40)
    assert.ok(m.person && m.gold && m.pk === 'f'.repeat(64))
    const h = heroMod.slideHtml(m)
    assert.ok(h.includes('hero-slide--person') && h.includes('hero-slide--gold') && h.includes('41.0 hours of podcasts boosted this week · 26 episodes'))
    assert.ok(!h.includes('data-hero-boost'))
  })
  check('heroHtml renders the slides in the order given with a dot each; nothing for no slides', () => {
    const a = heroMod.showSlide('shows-week', { guid: 'g-1', title: 'One' }), b = heroMod.showSlide('movers', { guid: 'g-2', title: 'Two' })
    const h = heroMod.heroHtml([a, b])
    assert.ok(h.indexOf('data-slide="shows-week"') < h.indexOf('data-slide="movers"'))
    assert.equal((h.match(/data-hero-to="/g) || []).length, 2)
    assert.ok(h.includes('data-hero-slides') && h.includes('data-hero-dir="-1"') && h.includes('aria-roledescription="carousel"'))
    assert.equal(heroMod.heroHtml([]), '')
  })
  check('the two boost handlers the hero reuses are exported', () => {
    assert.ok(/export async function onShowBoost\(card, btn\)/.test(read('assets/js/show-card-actions.js')))
    // The playlist page's option (round three: a song boosted there names the
    // playlist) is the one argument after (card, btn); the hero passes none.
    assert.ok(/export async function onBoostClick\(card, btn(, \{ playlistGuid = null \} = \{\})?\)/.test(read('assets/js/episode-card-actions.js')))
  })

  const db = new DatabaseSync(':memory:')
  db.exec(read('bots/global-boost-scan/d1/schema.sql'))
  db.prepare('INSERT INTO podcasts(podcast_guid,title,description,feed_url) VALUES(?,?,?,?)').run('g-1', 'A Show', '<p>Long &amp; <i>rich</i> notes</p> ' + 'more words '.repeat(60), 'https://a/feed.xml')
  db.prepare('INSERT INTO episodes(item_guid,podcast_guid,title,description) VALUES(?,?,?,?)').run('ep/1', 'g-1', 'Ep One', '<b>Shownotes</b> here')
  db.prepare('INSERT INTO publishers(publisher_guid,title,description) VALUES(?,?,?)').run('pub-1', 'Band', 'A band bio')
  db.prepare('INSERT INTO profiles(pubkey,name,about) VALUES(?,?,?)').run('f'.repeat(64), 'Reed', 'Boosts a lot')
  const env = { DB: { prepare: (sql) => ({ bind: (...a) => ({ all: async () => ({ results: prepW(db, sql).all(...a) }), first: async () => prepW(db, sql).get(...a) ?? null }) }) } }
  await checkAsync('buildHero orders the slides by the page and describes each by one lookup', async () => {
    const leads = {
      'movers': heroMod.showSlide('movers', { guid: 'g-9', title: 'Nowhere' }, { medium: 'podcast' }),
      'hpw-week': heroMod.memberSlide('hpw-week', { pk: 'f'.repeat(64), npub: 'npub1' + 'q'.repeat(58), name: 'Reed', seconds: 3600, episodes: 1 }),
      'episodes-year': heroMod.episodeSlide('episodes-year', { guid: 'ep/1', title: 'Ep One', show: { guid: 'g-1', title: 'A Show' } }),
      'chart-shows': heroMod.weekSlide('chart-shows', 'chart', { guid: 'g-1', title: 'A Show' }),
    }
    const slides = await buildHero(env, leads, railOrder(index))
    assert.deepEqual(slides.map((s) => s.key), ['chart-shows', 'hpw-week', 'movers', 'episodes-year'])
    const by = Object.fromEntries(slides.map((s) => [s.key, s]))
    assert.ok(by['chart-shows'].desc.startsWith('Long & rich notes more words') && by['chart-shows'].desc.endsWith('…') && by['chart-shows'].desc.length <= 221)
    assert.equal(by['chart-shows'].boost.feed, 'https://a/feed.xml', 'the feed URL the weekly rows do not carry')
    assert.equal(by['episodes-year'].desc, 'Shownotes here')
    assert.equal(by['hpw-week'].desc, 'Boosts a lot')
    assert.equal(by['movers'].desc, undefined, 'an unknown guid: no description, the slide stays')
  })
  await checkAsync('a failing lookup leaves the slide in place', async () => {
    const warn = console.warn; console.warn = () => {}
    let slides
    try {
      slides = await buildHero({ DB: { prepare: () => ({ bind: () => ({ first: async () => { throw new Error('no db') } }) }) } },
        { 'shows-week': heroMod.showSlide('shows-week', { guid: 'g-1', title: 'A Show' }) }, ['shows-week'])
    } finally { console.warn = warn }
    assert.equal(slides.length, 1); assert.equal(slides[0].desc, undefined)
  })
}

console.log('\nThe recommendations and the data rails, over the real schema:')
{
  const db = new DatabaseSync(':memory:')
  db.exec(read('bots/global-boost-scan/d1/schema.sql'))
  const now = Math.floor(Date.now() / 1000)
  const ME = 'a'.repeat(64), YOU = 'b'.repeat(64), THEM = 'c'.repeat(64)
  const pod = db.prepare('INSERT INTO podcasts(podcast_guid,title,image,medium,total_sats,booster_count,boost_count,first_boost_ts) VALUES(?,?,?,?,?,?,?,?)')
  pod.run('show-1', 'Seed One', 'https://x/1.jpg', 'podcast', 1000, 3, 5, now - 400 * 86400)
  pod.run('show-2', 'Seed Two', 'https://x/2.jpg', 'podcast', 500, 2, 2, now - 300 * 86400)
  pod.run('show-A', 'Neighbour A', 'https://x/a.jpg', 'podcast', 900, 4, 9, now - 200 * 86400)
  pod.run('show-B', 'Neighbour B', 'https://x/b.jpg', 'podcast', 800, 2, 4, now - 200 * 86400)
  pod.run('show-C', 'Brand New', 'https://x/c.jpg', 'podcast', 300, 3, 3, now - 10 * 86400)
  pod.run('show-D', 'Lonely Debut', 'https://x/d.jpg', 'podcast', 50, 1, 1, now - 5 * 86400)
  pod.run('album-1', 'Seed Album', 'https://x/m1.jpg', 'music', 400, 2, 2, now - 100 * 86400)
  pod.run('album-A', 'Neighbour Album', 'https://x/ma.jpg', 'music', 350, 3, 3, now - 100 * 86400)
  pod.run('album-N', 'Fresh Album', 'https://x/mn.jpg', 'music', 120, 2, 2, now - 20 * 86400)
  // Comebacks (2026-10-30): back after 300 quiet days; back after only 100
  // (not one); back but dormant (no episode in a year); back on a bot alone.
  pod.run('show-R', 'Returning Show', 'https://x/r.jpg', 'podcast', 700, 5, 6, now - 800 * 86400)
  pod.run('show-S', 'Short Pause', 'https://x/s.jpg', 'podcast', 700, 5, 6, now - 800 * 86400)
  pod.run('show-Z', 'Dormant Return', 'https://x/z.jpg', 'podcast', 700, 5, 6, now - 800 * 86400)
  pod.run('show-Q', 'Bot Return', 'https://x/q.jpg', 'podcast', 700, 5, 6, now - 800 * 86400)
  const sim = db.prepare('INSERT INTO show_similar(podcast_guid,other_guid,score,shared_boosters,rank) VALUES(?,?,?,?,?)')
  sim.run('show-1', 'show-A', 0.5, 3, 1)
  sim.run('show-1', 'show-2', 0.3, 2, 2)   // a seed: never recommended back
  sim.run('show-1', 'show-B', 0.2, 1, 3)   // one booster shared, reached twice below
  sim.run('show-2', 'show-B', 0.3, 1, 1)
  sim.run('show-2', 'show-D', 0.1, 1, 2)   // one booster, one seed: under the floor
  sim.run('album-1', 'album-A', 0.4, 2, 1)
  const boost = db.prepare('INSERT INTO boosts(event_id,booster_pubkey,created_at,sats,podcast_guid,item_guid) VALUES(?,?,?,?,?,?)')
  boost.run('e1', ME, now - 100, 100, 'show-1', null)
  boost.run('e2', ME, now - 90, 100, 'show-1', null)
  boost.run('e3', ME, now - 80, 100, 'show-2', null)
  boost.run('e4', ME, now - 70, 100, 'album-1', null)
  boost.run('e5', YOU, now - 60, 100, 'show-1', null)   // this week's chart: show-1 by two boosters
  boost.run('e6', THEM, now - 50, 100, 'show-A', null)
  boost.run('r0', YOU, now - 330 * 86400, 50, 'show-R', null)
  boost.run('r1', THEM, now - 30 * 86400, 5000, 'show-R', null)
  boost.run('s0', YOU, now - 130 * 86400, 50, 'show-S', null)
  boost.run('s1', THEM, now - 30 * 86400, 5000, 'show-S', null)
  boost.run('z0', YOU, now - 330 * 86400, 50, 'show-Z', null)
  boost.run('z1', THEM, now - 30 * 86400, 5000, 'show-Z', null)
  boost.run('q0', YOU, now - 330 * 86400, 50, 'show-Q', null)
  boost.run('q1', '3a87a19c801d57111b0905569225d2b20b39d154fc93bef5a8f2860c409b84d9', now - 30 * 86400, 5000, 'show-Q', null)
  const roll = db.prepare('INSERT INTO podroll(source_guid,position,target_guid,target_title,target_image,target_linked) VALUES(?,?,?,?,?,?)')
  roll.run('show-1', 1, 'show-A', 'Neighbour A', 'https://x/a.jpg', 1)
  roll.run('show-2', 1, 'show-A', 'Neighbour A', 'https://x/a.jpg', 1)
  roll.run('show-2', 2, 'ext-1', 'Somewhere Else', null, 0)
  const env = { DB: { prepare: (sql) => ({ bind: (...a) => ({ all: async () => ({ results: prepW(db, sql).all(...a) }), first: async () => prepW(db, sql).get(...a) ?? null }), all: async () => ({ results: prepW(db, sql).all() }), first: async () => prepW(db, sql).get() ?? null }) } }
  const { onRequestPost: recommend } = await import('../functions/api/v1/recommend.js')
  const post = (body) => recommend({ request: new Request('https://ob.invalid/api/v1/recommend', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), env })

  await checkAsync('seeds are excluded, the floor holds, the media stay apart, and Because names the most-boosted seed', async () => {
    const r = await post({ pubkey: ME })
    assert.equal(r.status, 200)
    const j = await r.json()
    assert.equal(j.seeds, 3)
    assert.ok(j.sides && j.sides.podcast >= 1 && j.sides.podcast + j.sides.music <= j.seeds, `sides count the seeds by medium: ${JSON.stringify(j.sides)}`)
    const pods = j.podcasts.map((x) => x.guid)
    assert.ok(pods.includes('show-A'), 'three shared boosters with one seed')
    assert.ok(pods.includes('show-B'), 'reached from two seeds')
    assert.ok(!pods.includes('show-2') && !pods.includes('show-1'), 'a seed is never recommended')
    assert.ok(!pods.includes('show-D'), 'one booster from one seed is under the floor')
    assert.ok(!pods.includes('album-A'), 'music stays on the music side')
    assert.deepEqual(j.music.map((x) => x.guid), ['album-A'])
    // show-1 reaches show-A alone over the floor and album-1 reaches
    // album-A: one tile each, under the four-tile floor of 2026-10-22.
    assert.deepEqual(j.because, [], 'a Because rail with fewer than four tiles is not shown')
  })
  await checkAsync('a podcast with no new episode in six months is not recommended; music and an unknown date are (2026-10-29)', async () => {
    // schema.sql carries the column since bd319b4 (all NULL until set, which
    // the endpoint keeps); an older schema gets it here.
    try { db.exec('ALTER TABLE podcasts ADD COLUMN newest_item_ts INTEGER') } catch (e) { if (!/duplicate column/.test(e.message)) throw e }
    db.prepare("UPDATE podcasts SET newest_item_ts = ? WHERE podcast_guid = 'show-A'").run(now - 200 * 86400)
    db.prepare("UPDATE podcasts SET newest_item_ts = ? WHERE podcast_guid = 'album-A'").run(now - 900 * 86400)
    const j = await (await post({ pubkey: ME })).json()
    const pods = j.podcasts.map((x) => x.guid)
    assert.ok(!pods.includes('show-A'), 'newest episode 200 days old: out')
    assert.ok(pods.includes('show-B'), 'no date known: kept')
    assert.deepEqual(j.music.map((x) => x.guid), ['album-A'], 'an album never goes stale')
    db.prepare("UPDATE podcasts SET newest_item_ts = ? WHERE podcast_guid = 'show-A'").run(now - 100 * 86400)
    const j2 = await (await post({ pubkey: ME })).json()
    assert.ok(j2.podcasts.some((x) => x.guid === 'show-A'), 'newest episode 100 days old: in')
    db.prepare('UPDATE podcasts SET newest_item_ts = NULL').run()
  })
  await checkAsync('Because rails (2026-10-22): the seed with the most to show first, a show on one rail only, under four tiles no rail', async () => {
    for (const k of ['E', 'F', 'G', 'H', 'I', 'J', 'K']) pod.run(`show-${k}`, `Neighbour ${k}`, null, 'podcast', 100, 2, 2, now - 100 * 86400)
    pod.run('album-B', 'Neighbour Album B', null, 'music', 100, 2, 2, now - 100 * 86400)
    pod.run('album-C', 'Neighbour Album C', null, 'music', 100, 2, 2, now - 100 * 86400)
    // show-2 (boosted once) reaches five shows; show-1 (boosted twice) five
    // too, one of them show-A, which show-2 reaches as well.
    let r = 3
    for (const k of ['A', 'C', 'E', 'F', 'G']) sim.run('show-2', `show-${k}`, 0.4, 2, r++)
    r = 4
    for (const k of ['H', 'I', 'J', 'K']) sim.run('show-1', `show-${k}`, 0.3, 2, r++)
    // album-1 reaches three albums: under the floor.
    sim.run('album-1', 'album-B', 0.3, 2, 2)
    sim.run('album-1', 'album-C', 0.3, 2, 3)
    const j = await (await post({ pubkey: ME })).json()
    assert.deepEqual(j.because.map((b) => b.seed.guid), ['show-1', 'show-2'], 'five and five: the tie goes to the more-boosted seed; album-1 at three tiles is out')
    assert.deepEqual(j.because[0].rows.map((x) => x.guid), ['show-A', 'show-H', 'show-I', 'show-J', 'show-K'], 'in the collector\'s rank order')
    assert.deepEqual(j.because[1].rows.map((x) => x.guid), ['show-C', 'show-E', 'show-F', 'show-G'], 'show-A is on the first rail only; four left is exactly the floor')
    assert.equal(j.because[0].seed.medium, 'podcast', 'the seed carries its medium, for the tile')
    // Take show-1's own neighbours down to four and show-2 is the bigger rail and goes first.
    db.prepare("DELETE FROM show_similar WHERE podcast_guid = 'show-1' AND other_guid = 'show-K'").run()
    const j2 = await (await post({ pubkey: ME })).json()
    assert.deepEqual(j2.because.map((b) => b.seed.guid), ['show-2'], 'show-2 first with five; show-1 is left with three (A taken) and is dropped')
  })
  await checkAsync('a member with no boosts gets empty lists, a bad pubkey a 400, a publisher key nothing', async () => {
    const j = await (await post({ pubkey: 'd'.repeat(64) })).json()
    assert.deepEqual([j.seeds, j.sides, j.podcasts, j.music, j.because], [0, { podcast: 0, music: 0 }, [], [], []])
    assert.equal((await post({ pubkey: 'nope' })).status, 400)
    const { PUBLISHERS } = await import('../functions/api/v1/_common.js')
    const p = await (await post({ pubkey: PUBLISHERS[0] })).json()
    assert.equal(p.seeds, 0)
  })
  await checkAsync('favorites join the seeds and are excluded as candidates', async () => {
    const j = await (await post({ pubkey: 'd'.repeat(64), favorites: ['show-1', 'bad guid with spaces'] })).json()
    assert.equal(j.seeds, 1)
    // show-2 is a candidate HERE: this member never boosted it, so it is not a seed.
    assert.deepEqual(j.podcasts.map((x) => x.guid).sort(), ['show-2', 'show-A', 'show-H', 'show-I', 'show-J'], 'show-1\'s neighbours over the floor (H, I, J joined the fixture above)')
    // Since 2026-11-07 a favorite seeds Because too, marked so the heading can say "follow".
    assert.ok(j.because.length >= 1 && j.because.every((b) => b.why === 'follow' && b.seed.guid === 'show-1'), 'a favorite seeds a Because rail, and says why')
  })
  await checkAsync('the favorites list seeds the recommendations (2026-11-07): a favorite is never recommended, Because says why, and a list alone is enough', async () => {
    // show-A is the strongest neighbour of the boosted seed show-1; favorited, it is a seed and leaves the list.
    const j = await (await post({ pubkey: ME, favorites: ['show-A'] })).json()
    assert.ok(!j.podcasts.some((x) => x.guid === 'show-A'), 'a favorited show is a seed, never a candidate')
    for (const b of j.because) assert.ok(b.why === 'boosted' || b.why === 'follow', `why on every Because rail: ${b.why}`)
    const followed = j.because.find((b) => b.seed.guid === 'show-A')
    if (followed) assert.equal(followed.why, 'follow')
    // No key at all: the list is the whole seed set (the OPML path).
    const r2 = await post({ favorites: ['show-1'] })
    assert.equal(r2.status, 200)
    const j2 = await r2.json()
    assert.equal(j2.seeds, 1)
    assert.ok(j2.podcasts.some((x) => x.guid === 'show-A'), 'three shared boosters with the one favorited seed')
    assert.ok(!j2.podcasts.some((x) => x.guid === 'show-1'))
    for (const b of j2.because) assert.equal(b.why, 'follow')
    // Nothing to seed with is a 400, and a malformed key still is.
    assert.equal((await post({})).status, 400)
    assert.equal((await post({ pubkey: 'nope', favorites: ['show-1'] })).status, 400)
  })
  await checkAsync('Latest From Podcasts You Follow (2026-11-08): the followed podcasts, newest first, from Podcast Index in one episodes call, the index when PI is absent', async () => {
    const { onRequestPost: latest } = await import('../functions/api/v1/follows/latest.js')
    const postL = (body, e = env) => latest({ request: new Request('https://ob.invalid/api/v1/follows/latest', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), env: e })
    db.prepare("UPDATE podcasts SET feed_url = 'https://x/1.xml' WHERE podcast_guid = 'show-1'").run()
    const ep = db.prepare('INSERT INTO episodes(item_guid,podcast_guid,title,image,published) VALUES(?,?,?,?,?)')
    ep.run('ep-old', 'show-1', 'Old Boosted One', null, now - 50 * 86400)
    ep.run('ep-new', 'show-2', 'Newer Boosted Two', null, now - 5 * 86400)
    // No PI keys: the index's boosted episodes of the followed podcasts, newest first; the album is no podcast.
    let r = await postL({ feeds: ['show-1', 'show-2', 'album-1', 'nope'] })
    assert.equal(r.status, 200)
    assert.equal(r.headers.get('Cache-Control'), 'no-store')
    let j = await r.json()
    assert.equal(j.source, 'index')
    assert.equal(j.shows, 2, 'podcasts the index knows; the album and the unknown guid are not counted')
    assert.deepEqual(j.episodes.map((e) => e.guid), ['ep-new', 'ep-old'])
    assert.equal(j.episodes[0].show.title, 'Seed Two')
    assert.deepEqual(await (await postL({ feeds: [] })).json(), { episodes: [], shows: 0, source: 'index' }, 'nothing followed is empty, never an error')
    assert.equal((await postL({})).status, 400)
    // PI keys: one byfeedurl (byguid without a stored URL) per show, cached a week, then ONE episodes/byfeedid for the lot.
    const calls = []
    const realFetch = globalThis.fetch
    globalThis.fetch = async (url) => {
      const u = String(url)
      calls.push(u)
      const ok = (b) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (u.includes('/podcasts/byfeedurl?url=')) return ok({ feed: { id: 11 } })
      if (u.includes('/podcasts/byguid?guid=show-2')) return ok({ feed: { id: 22 } })
      if (u.includes('/episodes/byfeedid?id=')) return ok({ items: [
        { id: 1, guid: 'pi-a', title: 'Fresh From One', datePublished: now - 100, feedId: 11, image: 'https://x/pa.jpg' },
        { id: 2, guid: 'pi-b', title: 'Fresh From Two', datePublished: now - 50, feedId: 22, feedImage: 'https://x/pb.jpg' },
        { id: 3, guid: 'pi-x', title: 'Not Followed', datePublished: now - 10, feedId: 99 },
      ] })
      return new Response('nope', { status: 404 })
    }
    try {
      j = await (await postL({ feeds: ['show-1', 'show-2', 'album-1'], limit: 5 }, { ...env, PODCAST_INDEX_KEY: 'k', PODCAST_INDEX_SECRET: 's' })).json()
    } finally { globalThis.fetch = realFetch }
    assert.equal(j.source, 'pi')
    assert.deepEqual(j.episodes.map((e) => e.guid), ['pi-b', 'pi-a'], 'newest first; an item of a feed not followed is dropped')
    assert.equal(j.episodes[0].img, 'https://x/pb.jpg')
    assert.equal(j.episodes[1].show.guid, 'show-1')
    const idCalls = calls.filter((u) => u.includes('/episodes/byfeedid'))
    assert.equal(idCalls.length, 1, 'one episodes call for every followed show')
    assert.ok(/id=(11,22|22,11)&/.test(idCalls[0]), idCalls[0])
    assert.ok(calls.some((u) => u.includes('byfeedurl?url=' + encodeURIComponent('https://x/1.xml'))) && calls.some((u) => u.includes('byguid?guid=show-2')), 'the stored URL resolves the id; the guid when there is none')
    assert.ok(!calls.some((u) => u.includes('album-1')), 'music is never asked')
    // The homepage and the tile.
    const disc = read('assets/js/discover.js')
    assert.ok(disc.includes("getJson('/api/v1/follows/latest'") && disc.includes('paintLatest(sections, local, { local: true })') && disc.includes('paintLatest(sections, feeds, { pubkey: res.pubkey })'), 'painted for a member and for an imported list')
    assert.ok(read('assets/js/rail-tile.js').includes('export function latestTile('))
    // Ten on the homepage, linking the owner's long rail; View more there, up to the endpoint's cap (Reed, 2026-11-08).
    assert.ok(disc.includes('const LATEST_LIMIT = 10') && disc.includes("linkFullList(section, pubkey, '#latest')"), 'the homepage draws ten and links /booster#latest')
    assert.ok(disc.includes('boosterPageHref(npubEncode(pubkey), pubkey)') && !disc.includes('boosterPageHref(null'), 'the full-list link is the npub address, never hex (Reed, 2026-11-08)')
    // A hex /booster address forwards to the npub one.
    const { onRequestGet: boosterGet } = await import('../functions/booster/[npub].js')
    const hexPk = 'f7922a0adb3fa4dda5eecaa62f6f7ee6159f7f55e08036686c68e08382c34788'
    const fwd = await boosterGet({ request: new Request(`https://onlyboosts.social/booster/${hexPk}`), env: {}, params: { npub: hexPk } })
    assert.equal(fwd.status, 301)
    assert.equal(fwd.headers.get('Location'), 'https://onlyboosts.social/booster/npub177fz5zkm87jdmf0we2nz7mm7uc2e7l64uzqrv6rvdrsg8qkrg7yqx0aaq7')
    const { LIMIT_MAX } = await import('../functions/api/v1/follows/latest.js')
    assert.equal(LIMIT_MAX, 100)
    assert.equal((await (await postL({ feeds: ['show-1', 'show-2'], limit: 1 })).json()).episodes.length, 1, 'limit is honoured')
    const bp2 = read('assets/js/booster-page.js')
    assert.ok(bp2.includes("personalSection('latest', 'boosterLatest')") && bp2.includes('const LATEST_PAGE = 20') && bp2.includes(`const LATEST_MAX = ${LIMIT_MAX}`) && bp2.includes("closest?.('[data-latest-more]')"), 'the owner\'s /booster#latest pages with View more')
    const rr = read('assets/js/recommend-rails.js')
    assert.ok(rr.includes('export function latestRailHtml(') && rr.includes('data-latest-more') && rr.includes("rail('follows-latest', 'Latest From Podcasts You Follow'"), 'the long rail is two-sided too')
  })
  check('the list reaches the rails: favorites-ui announces every read, the homepage and the booster page listen, the Because verb is a slot', () => {
    const ui = read('assets/js/favorites-ui.js')
    assert.ok(ui.includes("new CustomEvent('ob:favorites-read'") && ui.includes('export function feedGuidsOf') && ui.includes('ensureRead'))
    const disc = read('assets/js/discover.js')
    assert.ok(disc.includes("window.addEventListener('ob:favorites-read', onFavoritesRead)") && disc.includes('favorites.length ? { favorites }'))
    assert.ok(read('index.html').includes('<span data-because-verb>you boosted</span>'))
    const bp = read('assets/js/booster-page.js')
    assert.ok(bp.includes('onEntries:') && bp.includes('recommendRailsHtml(') && bp.includes('...(favorites.length ? { favorites } : {}), limit: 20'))
    assert.ok(bp.includes("from '/assets/js/recommend-rails.js?v=") && read('functions/booster/[npub].js').includes('from "../../assets/js/boosted-rails.js"'), 'the owner\'s rails and the boosted rails each come out of one two-sided module')
  })
  await checkAsync('recommend-rails.js renders both paints from one function, with the verb by pool and medium', async () => {
    const { recommendRailsHtml, becauseVerb } = await import('../assets/js/recommend-rails.js')
    assert.equal(becauseVerb({ medium: 'podcast' }, 'boosted'), 'boosted')
    assert.equal(becauseVerb({ medium: 'podcast' }, 'follow'), 'follow')
    assert.equal(becauseVerb({ medium: 'music' }, 'follow'), 'favorited')
    const row = (g, t, m) => ({ guid: g, title: t, img: null, medium: m, sats: 1, boosters: 2, boosts: 3 })
    const html = recommendRailsHtml({ podcasts: [row('p1', 'Pod <1>', 'podcast')], music: [], because: [{ seed: { guid: 's1', title: 'Seed', medium: 'podcast' }, rows: [row('p2', 'Pod 2', 'podcast')], why: 'follow' }] })
    assert.ok(html.includes('<h2 id="rail-recommended">Recommended Podcasts</h2>') && html.includes('Pod &lt;1&gt;'))
    // "you" on every page, the homepage's wording (Reed's call, 2026-11-07, over "Because Reed boosted").
    assert.ok(html.includes('Because you follow <a href="/show/s1">Seed</a>'), html)
    assert.ok(html.includes('the podcasts you boost or follow'), 'the viewer is addressed')
    // Each rail's How this works opens its own part of /about (2026-12-19).
    assert.ok(html.includes('href="/about#for-you">How this works'), 'Recommended Podcasts links to #for-you')
    assert.ok(html.includes('href="/about#because">How this works'), 'a Because rail links to #because')
    assert.ok(!html.includes('rail-recommended-music'), 'an empty list is no rail')
    assert.ok(!html.includes('rt-ranks') && !html.includes('sats'), 'bare tiles')
    assert.equal(recommendRailsHtml({ podcasts: [], music: [], because: [] }), '')
  })
  check('the /show podroll is a rail of the homepage\'s tiles, every tile painted, every one a page here (2026-11-07; 2026-12-11)', () => {
    const fn = read('functions/show/[guid].js')
    assert.ok(fn.includes('from "../../assets/js/rail-tile.js"') && fn.includes('<div class="rail-track">${railListHtml(cards.map((c) => podrollTile(c)))}</div>'))
    assert.ok(fn.includes('rank: null, href: `/show/${encodeURIComponent(c.guid)}`'), 'no rank badge; a show nobody has boosted has the Podcast Index page')
    assert.ok(!/podrollTile[\s\S]{0,900}external: !ours/.test(fn), 'no tile opens away')
    assert.ok(!fn.includes('pr-grid') && !fn.includes('PODROLL_VISIBLE'), 'the grid and the toggle are gone')
    assert.ok(/<link rel="stylesheet" href="\/assets\/css\/discover\.css\?v=/.test(fn), 'the rail styles are linked')
    assert.ok(!read('assets/css/show-page.css').includes('.pr-grid {'), 'the grid rules are gone')
    assert.ok(read('assets/js/show-page.js').includes(".rail-tile .rt-media img"), 'the art2 chain is wired on the tiles')
  })
  check('feedGuidsOf hands the recommendations BARE guids: a feed entry\'s id is the whole podcast:guid: identifier (2026-11-07)', () => {
    // The shipped function, run with the merge module's real feedGuidOf. The
    // first paint sent the identifier and no followed show ever left the rails.
    const ui = read('assets/js/favorites-ui.js')
    const m = ui.match(/export function feedGuidsOf\(entries\) \{[\s\S]*?\n\}/)
    assert.ok(m, 'feedGuidsOf is in favorites-ui.js')
    assert.ok(/import \{[^}]*\bfeedGuidOf\b[^}]*\} from '\/assets\/js\/favorites-merge\.js/.test(ui), 'imports the merge module\'s feedGuidOf')
    const feedGuidOf = (id) => (typeof id === 'string' && id.startsWith('podcast:guid:') ? id.slice('podcast:guid:'.length) : null)
    const feedGuidsOf = new Function('feedGuidOf', m[0].replace('export function', 'return function'))(feedGuidOf)
    const got = feedGuidsOf([
      { kind: 'podcast:guid', id: 'podcast:guid:aaa' },
      { kind: 'podcast:item:guid', id: 'podcast:item:guid:ep1', feed: 'bbb' },
      { kind: 'podcast:item:guid', id: 'podcast:item:guid:ep2', feed: 'aaa' },
      { kind: 'podcast:publisher:guid', id: 'podcast:publisher:guid:ccc' },
      { kind: 'podcast:guid', id: 'not-an-identifier' },
    ])
    assert.deepEqual(got, ['aaa', 'bbb'])
  })

  await checkAsync('New and Noteworthy: first boost within 90 days and two boosters, newest debuts after the better-backed', async () => {
    db.prepare("UPDATE podcasts SET newest_item_ts = ? WHERE podcast_guid = 'show-Z'").run(now - 365 * 86400)
    const { html, lead } = await RAILS['new-shows'](env)
    assert.ok(html.includes('Brand New') && !html.includes('Lonely Debut') && !html.includes('Seed One'))
    assert.ok(!html.includes('Fresh Album'), 'the podcast rail holds no album (2026-10-30)')
    assert.ok(html.includes('Returning Show'), 'a comeback after six months without a boost is noteworthy (2026-10-30)')
    assert.ok(!html.includes('Short Pause') && !html.includes('Dormant Return') && !html.includes('Bot Return'), 'not after a short pause, not when dormant, not on a bot\'s boost alone')
    assert.ok(html.indexOf('Brand New') < html.indexOf('Returning Show'), 'boosters in the window first: the debut has three, the comeback one')
    const m0 = await RAILS['new-music'](env)
    assert.ok(!m0.html.includes('Returning Show'), 'music is debuts only')
    assert.ok(!html.includes('rt-sub') && !html.includes('rt-medium'), 'no line under a tile, no badge: the heading names the medium')
    assert.equal(lead.key, 'new-shows'); assert.equal(lead.title, 'Brand New'); assert.match(lead.line, /^First boost .* · \d+ boosters since$/)
    assert.equal(lead.eyebrow, 'New and Noteworthy Podcast')
    const m = await RAILS['new-music'](env)
    assert.ok(m.html.includes('Fresh Album') && !m.html.includes('Brand New') && !m.html.includes('rt-medium'), 'the music rail holds the album debut alone')
    assert.equal(m.lead.key, 'new-music'); assert.equal(m.lead.kind, 'album'); assert.equal(m.lead.eyebrow, 'New and Noteworthy Music')
  })
  await checkAsync('Podcasters Recommend: ranked by how many podrolls list a show; an unindexed target is a figure, not a link', async () => {
    const { html, lead } = await RAILS.podroll(env)
    assert.ok(html.indexOf('Neighbour A') < html.indexOf('Somewhere Else'))
    assert.ok(html.includes('On 2 podrolls') && html.includes('On 1 podroll<'))
    assert.ok(html.includes('href="/show/show-A"') && !html.includes('href="/show/ext-1"'))
    assert.equal(lead.title, 'Neighbour A'); assert.equal(lead.href, '/show/show-A'); assert.equal(lead.line, 'On 2 podrolls, more than any other show in the index')
  })
  await checkAsync('Movers: a show on this week\'s chart and not last week\'s is a debut', async () => {
    const { html, lead } = await RAILS.movers(env)
    assert.ok(html.includes('Seed One') && html.includes('New entry'))
    assert.equal(lead.eyebrow, 'New in the Top 100 of the Last Week', 'a debut leads: the eyebrow says so')
    assert.match(lead.line, /not in the top 100 of the 7 days before$/)
  })
  await checkAsync('the window rails (2026-10-22): each chart over each window, ten tiles, no hero slide', async () => {
    const { WINDOWS } = await import('../functions/index.js')
    assert.deepEqual(Object.keys(WINDOWS), ['1w', '1m', '1y'])
    const { html, lead } = await RAILS['shows-year'](env)
    assert.ok(html.includes('Seed One') && html.includes('href="/show/show-1"'), 'the year\'s shows chart')
    assert.equal(lead, null, 'no slide: the same show tops a week, a month and a year')
    const songs = await RAILS['songs-month'](env)
    assert.ok(songs.html.includes('class="rail-empty"') || songs.html.includes('rail-list'), 'a chart with nothing in the window says so')
    for (const k of ['episodes-week', 'episodes-month', 'songs-month', 'albums-week', 'albums-year', 'shows-month']) {
      const r = await RAILS[k](env)
      assert.equal(typeof r.html, 'string'); assert.equal(r.lead, null, `${k} leads no slide`)
    }
    const dsrc = read('assets/js/discover.js')
    for (const k of ['episodes-week', 'songs-month', 'albums-year', 'shows-month']) assert.ok(dsrc.includes(`'${k.split('-')[0]}:`) || dsrc.includes('WINDOW_KINDS'), k)
  })
  await checkAsync('the language rails (2026-10-22): the largest non-English languages, a slot needs five rows, the heading names the language', async () => {
    const { languageRails, languageCandidates, LANG_RAILS, LANG_MIN_ROWS } = await import('../functions/index.js')
    assert.equal(LANG_RAILS, 3); assert.equal(LANG_MIN_ROWS, 5)
    const lp = db.prepare('INSERT INTO podcasts(podcast_guid,title,image,medium,language,total_sats,booster_count,boost_count) VALUES(?,?,?,?,?,?,?,?)')
    lp.run('de-1', 'Münzweg', null, 'podcast', 'de', 900, 3, 9)
    lp.run('de-2', 'Nodesignal', null, 'podcast', 'de', 800, 2, 8)
    lp.run('de-3', 'Einundzwanzig', null, 'podcast', 'de', 700, 2, 7)
    lp.run('de-4', 'Blocktrainer', null, 'podcast', 'de', 600, 2, 6)
    lp.run('de-5', 'Bitcoin verstehen', null, 'podcast', 'de', 500, 2, 5)
    lp.run('es-1', 'Lunaticoin', null, 'podcast', 'es', 600, 2, 6)
    lp.run('es-2', 'Kapital', null, 'podcast', 'es', 100, 1, 1)
    lp.run('es-3', 'Bitcoinismo', null, 'podcast', 'es', 100, 1, 1)
    lp.run('es-4', 'CriptoMonedas TV', null, 'podcast', 'es', 100, 1, 1)
    lp.run('de-music', 'Ein Album', null, 'music', 'de', 5000, 9, 99) // the music side does not count
    lp.run('en-1', 'An English Show', null, 'podcast', 'en', 9000, 9, 99)
    let n = 100
    for (const [g, k] of [['de-1', 3], ['de-2', 2], ['de-3', 2], ['de-4', 2], ['de-5', 1], ['es-1', 2], ['es-2', 1], ['es-3', 1], ['es-4', 1], ['en-1', 4]]) {
      for (let i = 0; i < k; i++) boost.run(`lb-${n}`, String.fromCharCode(97 + i).repeat(64), now - (n++) * 60, 100, g, null)
    }
    assert.deepEqual(await languageCandidates(env), ['de', 'es'], 'by boosts on the podcast side, English and untagged out')
    const rails = await languageRails(env)
    assert.deepEqual(rails.map((r) => [r.lang, r.rows.length]), [['de', 5]], 'Spanish has four shows this year: under the floor of five')
    const ctx = {}
    const one = await RAILS['lang-1'](env, ctx)
    assert.ok(one.html.includes('<h2 id="rail-lang-1" data-lang="de"><a href="/podcasts/shows?range=1y&amp;lang=de">Top German Podcasts This Year</a></h2>'), one.html.slice(0, 200))
    assert.ok(one.html.includes('View the chart →') && one.html.includes('Münzweg') && one.html.includes('Nodesignal'))
    assert.equal(one.lead.eyebrow, '#1 German Podcast This Year'); assert.equal(one.lead.title, 'Münzweg')
    const two = await RAILS['lang-2'](env, ctx)
    assert.equal(two.html, ''); assert.equal(two.lead, null, 'an empty slot renders empty, which the CSS hides')
    // One answer per request: the three slots share ctx.
    let asked = 0
    const counting = { DB: { prepare: (sql) => { if (/GROUP BY language/.test(sql)) asked++; return env.DB.prepare(sql) } } }
    const c2 = {}
    await Promise.all([1, 2, 3].map((i) => RAILS[`lang-${i}`](counting, c2)))
    assert.equal(asked, 1, 'the candidates are read once for the three slots')
    const { langRailHtml } = tile
    assert.equal(langRailHtml(2, 'es', []), '<div class="rail-head"><h2 id="rail-lang-2" data-lang="es"><a href="/podcasts/shows?range=1y&amp;lang=es">Top Spanish Podcasts This Year</a></h2><a class="rail-more" href="/podcasts/shows?range=1y&amp;lang=es">View the chart →</a></div><div class="rail-track"><p class="rail-empty">No Spanish-language podcasts boosted this year.</p></div>')
    const ln = read('assets/js/lang-name.js')
    assert.ok(!/Date\.now\(/.test(ln) && !ln.includes('import '), 'lang-name.js is two-sided and imports nothing')
    assert.ok(read('assets/js/feed-lang.js').includes("from '/assets/js/lang-name.js?v="), 'feed-lang.js reads the same name')
  })
}

console.log('\nThe nav bar: four ribbons (Charts became one 2026-11-21), then Boosts as a plain link:')
{
  const nav = read('partials/nav.html')
  const foot = read('partials/footer.html')
  const links = nav.slice(nav.indexOf('<nav class="nav-links"'), nav.indexOf('</nav>'))
  check('the bar is Podcasts, Music, #40HPW and Charts as ribbons, then Boosts', () => {
    assert.deepStrictEqual([...links.matchAll(/<details class="nav-ribbon" data-ribbon="([a-z]+)"/g)].map((m) => m[1]), ['podcasts', 'music', 'members', 'charts'])
    assert.ok(links.includes('<summary><a href="/charts">Charts</a>') && links.includes('<a href="/boosts">Boosts</a>'))
    assert.ok(!/^\s*<a href="\/charts\/hpw">#40HPW<\/a>/m.test(links), 'the #40HPW plain link of 2026-10-20 is gone; #40HPW is the third ribbon')
    assert.ok(links.includes('<summary><a href="/charts#hpw">#40HPW</a>'), 'the third ribbon is named #40HPW and opens the boards (Reed, 2026-10-21; its section since 2026-11-22)')
    assert.ok(!links.includes('<summary><a href="/members">'), 'no ribbon is named Members any more')
    for (const [ribbon, href] of [['podcasts', '/podcasts'], ['music', '/music'], ['members', '/charts#hpw'], ['charts', '/charts']]) {
      assert.ok(links.includes(`data-ribbon="${ribbon}">\n        <summary><a href="${href}">`), `${ribbon} opens ${href}`)
    }
  })
  check('each ribbon is two list slots nav-ribbons.js can fill, a Discover column and a featured block', () => {
    const slots = [...links.matchAll(/data-ribbon-list="([a-z-]+)"/g)].map((m) => m[1])
    assert.deepStrictEqual(slots, ['shows-week', 'shows-year', 'albums-month', 'songs-year', 'hpw-week', 'boosts-week', 'songs-week', 'shows-week'])
    const src = read('assets/js/nav-ribbons.js')
    for (const k of slots) assert.ok(src.includes(`'${k}': {`), `nav-ribbons.js has a source for ${k}`)
    assert.strictEqual((links.match(/<h4>Discover<\/h4>/g) || []).length, 3)
    assert.deepStrictEqual([...links.matchAll(/data-ribbon-feat="([a-z-]+)"/g)].map((m) => m[1]), ['shows-week', 'albums-month', 'hpw-week', 'songs-week'])
  })
  check("the Podcasts ribbon's Discover column is the rails not already in its lists, plus the personal ones", () => {
    const pod = links.slice(links.indexOf('data-ribbon="podcasts"'), links.indexOf('data-ribbon="music"'))
    const disc = pod.slice(pod.indexOf('<h4>Discover</h4>'), pod.indexOf('nav-ribbon-feat'))
    for (const t of ['Top Episodes This Year', 'New and Noteworthy', 'Podcast Movers', 'Podcasters Recommend', 'Top Podcasts by Language', 'Latest From Podcasts You Follow', 'Podcasts Recommended For You', 'Top Podcasts From Your Nostr Follows']) assert.ok(disc.includes(`>${t}</a>`), t)
    assert.ok(!disc.includes('Shows Chart') && !disc.includes('Top Podcasts This Week'))
  })
  check('the #40HPW ribbon lists #40HPW and the largest boosts, and its Discover is the three Reed named (Top Members still among them)', () => {
    const mem = links.slice(links.indexOf('data-ribbon="members"'), links.indexOf('data-ribbon="charts"'))
    assert.ok(mem.includes('<h4>#40HPW This Week') && mem.includes('<h4>Largest Boosts This Week'))
    const disc = mem.slice(mem.indexOf('<h4>Discover</h4>'), mem.indexOf('nav-ribbon-feat'))
    assert.deepStrictEqual([...disc.matchAll(/>([^<]+)<\/a>/g)].map((m) => m[1]), ['#40HPW Challenge', 'Top Members', 'Boost Feed'])
    assert.deepStrictEqual([...disc.matchAll(/href="([^"]+)"/g)].map((m) => m[1]), ['/charts#hpw', '/members', '/boosts'])
    assert.ok(!mem.includes('Live'), 'Live means something else in podcasting')
  })
  check('the full charts are easy to find (2026-11-29): first in the Podcasts and Music Discover columns, all five named in the Charts ribbon and its overlay row, above the weekly ones', () => {
    for (const [r, next, href, text] of [['podcasts', 'music', '/podcasts', 'See the Full Podcast Charts'], ['music', 'members', '/music', 'See the Full Music Charts']]) {
      const rib = links.slice(links.indexOf(`data-ribbon="${r}"`), links.indexOf(`data-ribbon="${next}"`))
      assert.ok(rib.includes(`<h4>Discover</h4>\n            <a class="nav-full" href="${href}">${text} <span aria-hidden="true">→</span></a>`), `${r}: the full charts lead its Discover column`)
      assert.equal((rib.match(/class="nav-full"/g) || []).length, 1, `${r}: once`)
    }
    const FULL = [['/podcasts/shows', 'Top Podcasts'], ['/podcasts/episodes', 'Top Episodes'], ['/music/songs', 'Top Songs'], ['/music/albums', 'Top Albums'], ['/music/artists', 'Top Artists']]
    const charts = links.slice(links.indexOf('data-ribbon="charts"'))
    const overlay = nav.slice(nav.indexOf('<summary><a href="/charts"><span aria-hidden="true">📈</span> Charts</a>'), nav.indexOf('</details>', nav.indexOf('<summary><a href="/charts"><span aria-hidden="true">📈</span> Charts</a>')))
    for (const [where, block, label] of [['ribbon', charts, '<span class="nav-ribbon-group">'], ['overlay', overlay, '<span class="nav-explore-label">']]) {
      const full = block.indexOf(`${label}Full Charts</span>`), weekly = block.indexOf(`${label}Weekly Charts</span>`)
      assert.ok(full > 0 && weekly > full, `${where}: Full Charts, then Weekly Charts`)
      const between = block.slice(full, weekly)
      assert.deepEqual([...between.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)].map((m) => [m[1], m[2]]), FULL, `${where}: the five chart pages, podcasts before music`)
      assert.ok(block.indexOf('/charts/2026') < full, `${where}: the year's charts stay first`)
      assert.ok(block.indexOf('Top Songs Weekly Chart') > weekly, `${where}: the weekly boards follow`)
    }
  })
  check('every Report a bug link is a real data-lb-bug-trigger attribute (the footer\'s carried a stray quote from the fork until 2026-11-29)', () => {
    for (const f of ['partials/nav.html', 'partials/footer.html', 'index.html', 'charts.html', 'about.html']) assert.ok(!read(f).includes('data-lb-bug-trigger"'), f)
    assert.ok(foot.includes('<a href="#" data-lb-bug-trigger>🐞 Report a bug</a>'))
  })
  check("every Discover link lands on a homepage rail id or a charts view, and the rail ids exist", () => {
    for (const m of links.matchAll(/href="\/#([a-z0-9-]+)"/g)) assert.ok(index.includes(`id="${m[1]}"`), `index.html has #${m[1]}`)
  })
  check('the overlay and the footer name the same places', () => {
    const overlay = nav.slice(nav.indexOf('nav-explore-sections'), nav.indexOf('nav-explore-group">\n            <h4>Stats'))
    assert.strictEqual((overlay.match(/<details class="nav-explore-acc">/g) || []).length, 4)
    assert.ok(overlay.includes('<summary><a href="/charts#hpw"><span aria-hidden="true">👥</span> #40HPW</a>'), "the overlay's third row is #40HPW like the ribbon")
    for (const h of ['/podcasts', '/music', '/members', '/charts', '/boosts']) assert.ok(overlay.includes(`href="${h}"`) && foot.includes(`href="${h}"`), h)
    assert.ok(overlay.includes('<h4>Browse</h4>') && foot.includes('<h3>Browse</h3>'), 'the group is Browse: it holds a Charts entry now')
  })
  check('every page the bar names has a Function, and each answers HEAD', () => {
    for (const f of ['functions/podcasts/[[path]].js', 'functions/music/[[path]].js', 'functions/boosts.js', 'functions/members.js', 'functions/charts/[[path]].js']) {
      const s = read(f)
      assert.ok(s.includes('renderShellPage(') && s.includes('onRequestHead'), f)
    }
  })
}

console.log('\nThe boost feed ordered by sats over a window (the Members ribbon):')
{
  const db = new DatabaseSync(':memory:')
  db.exec(read('bots/global-boost-scan/d1/schema.sql'))
  const now = Math.floor(Date.now() / 1000)
  const ins = db.prepare('INSERT INTO boosts(event_id,booster_pubkey,created_at,sats,podcast_guid,item_guid) VALUES(?,?,?,?,?,?)')
  ins.run('big-old', 'a'.repeat(64), now - 40 * 86400, 100000, 'show-1', null)  // outside the week
  ins.run('small', 'b'.repeat(64), now - 100, 21, 'show-1', null)
  ins.run('mid', 'c'.repeat(64), now - 200, 500, 'show-1', null)
  ins.run('big', 'd'.repeat(64), now - 3 * 86400, 5000, 'show-1', null)
  const env = { DB: { prepare: (sql) => ({ bind: (...a) => ({ all: async () => ({ results: prepW(db, sql).all(...a) }) }) }) } }
  const { onRequestGet: boosts } = await import('../functions/api/v1/boosts.js')
  const get = (q) => boosts({ request: new Request('https://ob.invalid/api/v1/boosts?' + q), env }).then((r) => r.json())
  await checkAsync('sort=sats&range=1w is the week\'s boosts, biggest first, with no cursor', async () => {
    const d = await get('sort=sats&range=1w&limit=5')
    assert.deepStrictEqual(d.boosts.map((b) => b.id), ['big', 'mid', 'small'])
    assert.strictEqual(d.next_cursor, null)
  })
  await checkAsync('the default order is untouched: newest first, cursor-paged', async () => {
    const d = await get('limit=2')
    assert.deepStrictEqual(d.boosts.map((b) => b.id), ['small', 'mid'])
    assert.ok(d.next_cursor)
  })
  await checkAsync('a bad range answers 400', async () => {
    const r = await boosts({ request: new Request('https://ob.invalid/api/v1/boosts?range=2w'), env })
    assert.strictEqual(r.status, 400)
  })
}

console.log('\nThe discovery lists in full, /discover/<key> (2026-10-20):')
{
  const db = new DatabaseSync(':memory:')
  db.exec(read('bots/global-boost-scan/d1/schema.sql'))
  const now = Math.floor(Date.now() / 1000)
  const pod = db.prepare('INSERT INTO podcasts(podcast_guid,title,image,medium,feed_url,total_sats,booster_count,boost_count,first_boost_ts) VALUES(?,?,?,?,?,?,?,?,?)')
  pod.run('show-C', 'Brand New', 'https://x/c.jpg', 'podcast', 'https://x/c.xml', 300, 3, 4, now - 10 * 86400)
  pod.run('show-E', 'Newer Still', 'https://x/e.jpg', 'podcast', 'https://x/e.xml', 100, 2, 2, now - 2 * 86400)
  pod.run('show-old', 'Veteran', 'https://x/o.jpg', 'podcast', null, 9000, 30, 90, now - 400 * 86400)
  pod.run('show-A', 'Neighbour A', 'https://x/a.jpg', 'podcast', 'https://x/a.xml', 900, 4, 9, now - 200 * 86400)
  const roll = db.prepare('INSERT INTO podroll(source_guid,position,target_guid,target_title,target_image,target_linked) VALUES(?,?,?,?,?,?)')
  roll.run('show-old', 1, 'show-A', 'Neighbour A', 'https://x/a.jpg', 1)
  roll.run('show-C', 1, 'show-A', 'Neighbour A', 'https://x/a.jpg', 1)
  roll.run('show-C', 2, 'ext-1', 'Somewhere Else', null, 0)
  const boost = db.prepare('INSERT INTO boosts(event_id,booster_pubkey,created_at,sats,podcast_guid,item_guid) VALUES(?,?,?,?,?,?)')
  boost.run('d1', 'a'.repeat(64), now - 100, 100, 'show-A', null)
  boost.run('d2', 'b'.repeat(64), now - 90, 100, 'show-A', null)
  const env = { DB: { prepare: (sql) => ({ bind: (...a) => ({ all: async () => ({ results: prepW(db, sql).all(...a) }), first: async () => prepW(db, sql).get(...a) ?? null }), all: async () => ({ results: prepW(db, sql).all() }), first: async () => prepW(db, sql).get() ?? null }) } }
  const shellHtml = read('discover.html')
  const ASSETS = { fetch: async () => new Response(shellHtml, { status: 200, headers: { 'Content-Type': 'text/html' } }) }
  const { onRequestGet: discoverGet, PAGES, listHtml } = await import('../functions/discover/[key].js')
  const get = (key) => discoverGet({ request: new Request('https://ob.invalid/discover/' + key), env: { ...env, ASSETS }, params: { key } })
  await checkAsync('new-shows lists the recent debuts with two boosters, newest-by-boosters first, each with its why-line', async () => {
    const r = await get('new-shows'); const h = await r.text()
    assert.strictEqual(r.status, 200)
    assert.ok(h.includes('<title>New and Noteworthy Podcasts — OnlyBoosts</title>') && h.includes('/discover/new-shows" />'))
    assert.ok(!h.includes('<!--OB:DISCOVER-->'))
    assert.ok(h.indexOf('Brand New') < h.indexOf('Newer Still') && !h.includes('Veteran'))
    assert.ok(/pcast-note">First boost \w+ \d+ · 3 boosters since</.test(h))
    assert.ok(h.includes('data-show-card') && h.includes('pcast-rank" aria-hidden="true">1<'))
  })
  await checkAsync('podroll lists targets by how many shows list them; an unindexed target has no link and says so', async () => {
    const h = await (await get('podroll')).text()
    assert.ok(h.indexOf('Neighbour A') < h.indexOf('Somewhere Else'))
    assert.ok(h.includes('On 2 podrolls') && h.includes('On 1 podroll · not boosted on Nostr yet'))
    assert.ok(h.includes('href="/show/show-A"') && !h.includes('href="/show/ext-1"'))
  })
  await checkAsync('movers renders (an empty week is a real answer) and keeps the chart rank', async () => {
    const h = await (await get('movers')).text()
    assert.ok(h.includes('<title>Podcast Movers of the Last Week — OnlyBoosts</title>'))
    assert.ok(h.includes('Nothing here yet.') || h.includes('data-show-card'))
  })
  await checkAsync('new-music is its own page, the music side only (2026-10-30)', async () => {
    const r = await get('new-music'); const h = await r.text()
    assert.strictEqual(r.status, 200)
    assert.ok(h.includes('<title>New and Noteworthy Music — OnlyBoosts</title>') && h.includes('/discover/new-music" />'))
    assert.ok(!h.includes('Brand New') && !h.includes('Newer Still'))
  })
  await checkAsync('an unknown key is 404 and the shell keeps its marker', async () => {
    const r = await get('nope'); const h = await r.text()
    assert.strictEqual(r.status, 404)
    assert.ok(h.includes('<!--OB:DISCOVER-->'))
  })
  check('every page the Function knows is linked from the rail heads, the ribbons and the sitemap', () => {
    const nav = read('partials/nav.html'), sitemap = read('functions/sitemap.xml.js')
    for (const k of Object.keys(PAGES)) {
      assert.ok(index.includes(`<a href="/discover/${k}">`), `index.html links /discover/${k}`)
      assert.ok(nav.includes(`href="/discover/${k}"`), `the nav links /discover/${k}`)
      assert.ok(sitemap.includes(`"/discover/${k}"`), `the sitemap carries /discover/${k}`)
    }
    assert.ok(typeof listHtml === 'function')
  })
  check('a show card without a note is the string it was', () => {
    const { showCardHtml } = heroShowCard
    const s = { guid: 'g', title: 'T', img: '', art2: '', feed: '', author: '', boosts: 1, sats: 2, boosters: 1, episodes: 0, latest: 0, rank: null, tied: false }
    assert.ok(!showCardHtml(s).includes('pcast-note'))
    assert.ok(showCardHtml(s, { note: 'Up 3 places' }).includes('<div class="pcast-note">Up 3 places</div>'))
  })
}

console.log('\nThe member\'s recommendations on their own page (2026-10-20):')
{
  const src = read('functions/booster/[npub].js')
  check('the booster page renders the four boosted rails after Favorites for every reader, and the recommendations are the owner\'s view alone (2026-11-08)', () => {
    assert.ok(!src.includes('from "../api/v1/recommend.js"') && !src.includes('from "../../assets/js/recommend-rails.js"'), 'the edge renders no recommendations: they need an identity')
    assert.ok(src.indexOf('${renderFavorites()}') < src.indexOf('${renderBoosted(shows, episodes)}'))
    assert.ok(src.includes('id="shows" data-booster-boosted') && src.includes('id="episodes" data-booster-boosted'), 'the frozen ids are real sections again')
    assert.ok(src.includes('from "../../assets/js/boosted-rails.js"'))
    const br = read('assets/js/boosted-rails.js')
    assert.ok(br.includes("from './rail-tile.js?v=") && br.includes("'Podcasts Boosted'") && br.includes("'Albums Boosted'") && br.includes("'Episodes Boosted'") && br.includes("'Songs Boosted'"), 'two-sided; four rails, split on the medium (Reed, 2026-11-08)')
    const bp = read('assets/js/booster-page.js')
    assert.ok(bp.includes('if (!owner) return') && bp.includes("document.querySelectorAll('[data-booster-boosted]')) s.hidden = true") && bp.includes("personalSection('recommended', 'boosterRecommended')"), 'the owner gets #recommended in place of the boosted rails')
    // The owner's page says it is loading from the first moment of the read (Reed, 2026-11-08), and lets go on failure.
    assert.ok(bp.includes('onStart: ({ owner } = {}) => { if (owner) personalLoading(true) }') && bp.includes('onFail: ({ owner } = {}) => { if (owner) personalLoading(false, true) }') && bp.includes("carrotRailHtml('loading')"), 'the loading card over the owner\'s block')
    const fs = read('assets/js/favorites-section.js')
    assert.ok(fs.includes('onStart = null, onFail = null') && fs.includes('onStart?.({ owner })') && fs.split('onFail?.({ owner })').length === 3, 'the section announces the start of a read and both failed ends')
    // The homepage's tiles, two-sided, bare (title alone), with the Because rails.
    const rails = read('assets/js/recommend-rails.js')
    assert.ok(rails.includes("rail('recommended', 'Recommended Podcasts'") && rails.includes("rail('recommended-music', 'Recommended Songs'") && rails.includes('rail(`because-${i}`'))
    assert.ok(rails.includes("from './rail-tile.js?v=") && rails.includes('bare(showTile)') && rails.includes('bare(songTile)'), 'two-sided, bare tiles')
    assert.ok(src.includes('/assets/css/discover.css'), 'the rails need their stylesheet')
    // The drawer-era rollups are gone (2026-11-07); the ids are sections again, so no aliases.
    assert.ok(!src.includes('renderShows(') && !src.includes('renderEpisodes('))
    assert.ok(read('assets/js/booster-page.js').includes('const HASH_ALIASES = {}'))
  })
  check('the core is what the endpoint answers, and a publisher key gets nothing', async () => {
    const { recommendationsFor } = await import('../functions/api/v1/recommend.js')
    assert.strictEqual(typeof recommendationsFor, 'function')
  })
  check('candr_boost_bot is in both publisher lists', () => {
    const key = '978bbd44d918cc998c21f63150171046ae1173bbea1b7d1c6500d82b1063ed36'
    assert.ok(read('functions/api/v1/_common.js').includes(key) && read('functions/_shared/feed-rank.js').includes(key))
  })
}

console.log('\nA pasted npub is a member lookup (2026-10-22):')
{
  const { pubkeyQuery, resultsHtml } = await import('../functions/search.js')
  const NP = 'npub1xgyjasdztryl9sg6nfdm2wcj0j3qjs03sq7a0an32pg0lr5l6yaqxhgu7s'
  const HEX = '32092ec1a258c9f2c11a9a5bb53b127ca20941f1803dd7f6715050ff8e9fd13a'
  check('pubkeyQuery takes an npub, a nostr: npub and a hex pubkey, and nothing else', () => {
    assert.equal(pubkeyQuery(NP), NP)
    assert.equal(pubkeyQuery(' nostr:' + NP + ' '), NP)
    assert.equal(pubkeyQuery(HEX.toUpperCase()), HEX.toUpperCase())
    for (const q of ['npub1short', 'bitcoin', NP + 'x', HEX.slice(1), '']) assert.equal(pubkeyQuery(q), null, q)
  })
  check('the results page: a found key is the member wall, a miss says the account is not in the index', () => {
    const hit = resultsHtml(NP, { members: [{ pk: HEX, npub: NP, name: 'Reed', pic: null, sats: 1, boosts: 1, shows: 1 }] })
    assert.ok(hit.includes('id="members"') && hit.includes('This account is in the index'), hit.slice(0, 300))
    assert.ok(!hit.includes('Shows</h2>'), 'no empty chart groups for a key')
    const miss = resultsHtml(NP, { members: [] })
    assert.ok(miss.includes('is not in the index') && miss.includes('npub1xgyjasd…xhgu7s') && !miss.includes('Nothing matched'), miss)
  })
  check('the typeahead carries the same rule and asks the member endpoint alone', () => {
    const src = read('assets/js/nav-search.js')
    assert.ok(src.includes('export function pubkeyQuery(q)') && src.includes("replace(/^nostr:/i, '')"))
    assert.ok(src.includes('const key = pubkeyQuery(q)') && src.includes('is not in the index'))
    assert.ok(src.includes('highlight(0) // Enter opens the member'), 'Enter on a found member opens their page')
    const f = read('functions/search.js')
    assert.ok(f.includes('if (key) return { shows: [], albums: [], episodes: [], songs: [], artists: [], members: await findMembers(env, request, key) };'), 'the Function skips the FTS paths for a key')
  })
}

console.log('\nThe head\'s three slots: last week\'s final chart until Tuesday 08:00 Eastern, this week\'s after (2026-11-29):')
{
  const { pacificWeekStart, prevWeek } = await import('../assets/js/pacific-week.js')
  const db = new DatabaseSync(':memory:')
  db.exec(read('bots/global-boost-scan/d1/schema.sql'))
  const now = Math.floor(Date.now() / 1000)
  const ws = pacificWeekStart(now), last = prevWeek(ws)
  const pod = db.prepare('INSERT INTO podcasts(podcast_guid,title,image,medium,total_sats,booster_count,boost_count) VALUES(?,?,?,?,?,?,?)')
  const boost = db.prepare('INSERT INTO boosts(event_id,booster_pubkey,created_at,sats,podcast_guid,item_guid) VALUES(?,?,?,?,?,?)')
  const env = { DB: { prepare: (sql) => ({ bind: (...a) => ({ all: async () => ({ results: prepW(db, sql).all(...a) }), first: async () => prepW(db, sql).get(...a) ?? null }), all: async () => ({ results: prepW(db, sql).all() }), first: async () => prepW(db, sql).get() ?? null }) } }
  /* This week's boosts between Monday 00:00 and now; last week's on its Tuesday. */
  const addShows = (from, to, base, label) => {
    for (let n = from; n < to; n++) {
      pod.run(`${label}-${n}`, `${label} Show ${n}`, null, 'podcast', 100, 1, 1)
      boost.run(`${label}-e${n}`, String.fromCharCode(97 + (n % 20)).repeat(64), base === ws ? Math.min(ws + 1 + n, now) : base + 86400 + n, 1000 - n, `${label}-${n}`, null)
    }
  }
  addShows(0, 4, last, 'Final')
  addShows(0, 9, ws, 'Live')
  const MON = ws + 3600, WED = ws + 2 * 86400 + 3600
  check('the rule: last week until Tuesday 08:00 Eastern (05:00 Pacific), this week from then, in every week of the year', () => {
    assert.equal(tile.WEEK_FLIP_SEC, 29 * 3600)
    assert.equal(tile.weekRailMode(MON), 'final')
    assert.equal(tile.weekRailMode(ws + 29 * 3600 - 1), 'final', 'Tuesday 07:59:59 Eastern')
    assert.equal(tile.weekRailMode(ws + 29 * 3600), 'chart', 'Tuesday 08:00 Eastern')
    assert.equal(tile.weekRailMode(WED), 'chart')
    assert.equal(tile.weekRailMode(ws + 7 * 86400 - 1 - 3600), 'chart', 'Sunday night')
    /* The flip read on an Eastern clock, across both clock changes of 2026
       and an ordinary week each side: always Tuesday 08:00. */
    const eastern = (t) => new Date(t * 1000).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })
    for (const day of ['2026-03-02', '2026-03-09', '2026-03-16', '2026-10-26', '2026-11-02', '2026-11-09']) {
      const w = pacificWeekStart(Math.floor(Date.parse(day + 'T20:00:00Z') / 1000))
      assert.equal(eastern(w + tile.WEEK_FLIP_SEC), 'Tue 08:00', day)
      assert.equal(tile.weekRailMode(w + tile.WEEK_FLIP_SEC - 1), 'final', day)
    }
  })
  await checkAsync('on Monday the slot is last week\'s final chart: its heading, its dates, its mode and its slide say so', async () => {
    const { html, lead } = await RAILS['chart-shows'](env, { now: MON })
    assert.ok(html.startsWith('<div class="rail-head"><h2 id="rail-chart-shows" data-window="final"><a href="/charts#podcasts">Last Week&#39;s Podcast Chart</a></h2><span class="rail-sub">Final, '), html.slice(0, 260))
    assert.ok(html.includes(' · <a class="rail-more" href="/charts#podcasts">See the weekly charts →</a></span>'))
    assert.ok(html.includes('Final Show 0') && html.includes('Final Show 3') && !html.includes('Live Show'), 'last week\'s board alone')
    assert.equal(lead.key, 'chart-shows'); assert.equal(lead.eyebrow, '#1 Podcast Last Week'); assert.equal(lead.title, 'Final Show 0')
  })
  await checkAsync('after the flip the slot is this week\'s chart however short; before it, last week\'s however full', async () => {
    const { html, lead } = await RAILS['chart-shows'](env, { now: WED })
    assert.ok(html.startsWith('<div class="rail-head"><h2 id="rail-chart-shows" data-window="chart"><a href="/charts#podcasts">OnlyBoosts Weekly Podcast Chart</a></h2><a class="rail-more" href="/charts#podcasts">See the weekly charts →</a></div>'), html.slice(0, 260))
    assert.ok(!html.includes('Final Show') && !html.includes('rail-sub'))
    assert.equal((html.match(/class="rail-tile/g) || []).length, 9, 'nine rows: no waiting for ten')
    assert.equal(lead.eyebrow, '#1 Podcast This Week')
    addShows(9, 12, ws, 'Live')
    const mon = await RAILS['chart-shows'](env, { now: MON })
    assert.ok(mon.html.includes('data-window="final"') && mon.html.includes('Final Show 0'), 'a full board before the flip is still last week')
  })
  await checkAsync('the song and artist slots follow the same rule; the artist slot leads no slide', async () => {
    const songs = await RAILS['chart-songs'](env, { now: MON })
    assert.ok(songs.html.includes('data-window="final"') && songs.html.includes('Last Week&#39;s Song Chart') && songs.html.includes('No songs were boosted last week.'))
    const artists = await RAILS['chart-artists'](env, { now: MON })
    assert.ok(artists.html.includes('Last Week&#39;s Artist Chart') && artists.html.includes('href="/charts#artists"'))
    assert.equal(artists.lead, null)
  })
  await checkAsync('the #40HPW rail keeps the same clock: last week\'s final board before the flip, this week\'s after (2026-11-29)', async () => {
    const mon = await RAILS['hpw-week'](env, { now: MON })
    assert.ok(mon.html.startsWith('<div class="rail-head"><h2 id="rail-hpw-week" data-window="final"><a href="/charts#hpw">Last Week&#39;s #40HPW Challenge</a></h2><span class="rail-sub">Final, '), mon.html.slice(0, 240))
    assert.ok(mon.html.includes('Last week&#39;s final count, hours of podcasts boosted') && mon.html.includes('No qualifying boosts last week.'))
    const wed = await RAILS['hpw-week'](env, { now: WED })
    assert.ok(wed.html.startsWith('<div class="rail-head"><h2 id="rail-hpw-week" data-window="chart"><a href="/charts#hpw">Nostr Gang #40HPW Challenge</a></h2><a class="rail-more" href="/charts#hpw">The boards and the rules →</a></div>'), wed.html.slice(0, 240))
    assert.ok(wed.html.includes('This week so far, hours of podcasts boosted') && wed.html.includes('No qualifying boosts yet this week.'))
    const m = { pk: 'f'.repeat(64), npub: 'npub1' + 'q'.repeat(58), name: 'Reed', seconds: 41 * 3600, episodes: 30 }
    const h = tile.hpwRailHtml('final', [m], 40, 1795420800)
    assert.ok(h.includes('<span class="rail-sub">Final, Nov 23 to Nov 29, 2026 · <a class="rail-more" href="/charts#hpw">') && h.includes('rt-rank--gold') && h.includes('>41.0 HPW</span>'))
    const slide = heroMod.memberSlide('hpw-week', m, 40, { eyebrow: heroMod.EYEBROWS['hpw-final'], when: 'last week' })
    assert.equal(slide.eyebrow, 'Top of the #40HPW Challenge Last Week'); assert.equal(slide.line, '41.0 hours of podcasts boosted last week · 30 episodes')
    assert.equal(heroMod.memberSlide('hpw-week', m, 40).line, '41.0 hours of podcasts boosted this week · 30 episodes')
    assert.match(index, /<section class="rail" data-rail="hpw-week"[^>]*><!--OB:RAIL:hpw-week--><div class="rail-head">/, 'the marker wraps the heading and the note')
    const mb = read('assets/js/members-board.js')
    assert.ok(mb.includes("const openWeek = weekRailMode(nowSec) === 'final' ? weekDateString(prevWeek(pacificWeekStart(nowSec))) : null") && mb.includes("board('week', openWeek ? { week: openWeek } : {})"), '/charts#hpw opens on the same week')
    assert.ok(read('assets/js/discover.js').includes("section.innerHTML = hpwRailHtml(final ? 'final' : 'chart', members, j.goal_hours, j.week_start)"), 'the browser rebuilds it by the same rule')
  })
  check('the dates under a final chart are its Monday to Sunday, en-US in UTC', () => {
    const h = tile.weekRailHtml('chart-songs', 'final', [], 1795420800) // Monday 2026-11-23, Pacific
    assert.ok(h.includes('<span class="rail-sub">Final, Nov 23 to Nov 29, 2026 · '), h)
  })
  check('a song off the weekly board makes the song slide, either week', () => {
    const r = { guid: 'i-1', title: 'A Song', image: null, p_image: 'https://a/al.jpg', p_title: 'The Album', feed_guid: 'f-1', feed_url: 'https://a/f.xml', booster_count: 3, total_sats: 5221, r_sats: 2, r_boosts: 2, r_boosters: 1 }
    const s = heroMod.weekSlide('chart-songs', 'chart', r)
    assert.equal(s.kind, 'song'); assert.equal(s.eyebrow, '#1 Song This Week'); assert.equal(s.img, 'https://a/al.jpg')
    assert.deepEqual(s.from, { title: 'The Album', href: '/show/f-1' }); assert.equal(s.boost.feed, 'https://a/f.xml'); assert.equal(s.boost.showGuid, 'f-1')
    assert.equal(s.line, '5.2k sats · 3 boosters'); assert.ok(s.ranks.includes('data-place="2"'))
    assert.equal(heroMod.weekSlide('chart-songs', 'final', r).eyebrow, '#1 Song Last Week')
    assert.equal(heroMod.weekSlide('chart-artists', 'chart', { guid: 'p', title: 'X' }), null)
  })
  check('the browser rebuilds a slot by the same rule, and /charts opens its boards on the same week', () => {
    const src = read('assets/js/discover.js')
    assert.ok(src.includes('if (WEEK_RAILS[key]) return await fillWeekRail(section, key)'))
    assert.ok(src.includes("const mode = weekRailMode(now)") && src.includes('?week=${weekDateString(prevWeek(pacificWeekStart(now)))}'))
    assert.ok(src.includes('section.innerHTML = weekRailHtml(key, mode, rows, b.week_start)'), 'the whole slot, heading included')
    const cb = read('assets/js/charts-block.js')
    assert.ok(cb.includes("weekRailMode(Math.floor(Date.now() / 1000)) === 'final'") && cb.includes('?week=${weekDateString(prevWeek(live))}'))
  })
}

console.log('\nThe shell kept its address book:')
{
  check('charts.html declares /charts as its own address and carries both marker pairs', () => {
    assert.ok(charts.includes('<link rel="canonical" href="https://onlyboosts.social/charts" />'))
    assert.ok(charts.includes('<!--OB:SSR-SHOWS-->') && charts.includes('<!--OB:SSR-ALBUMS-->'))
  })
  check('index.html is the discovery page and names /', () => {
    assert.ok(index.includes('<link rel="canonical" href="https://onlyboosts.social/" />'))
    assert.ok(index.includes('class="discover"'))
    assert.ok(!index.includes('FEED BAR CONTROLLER'))
  })
}

console.log('\nThe iPhone rails (2026-12-10):')
check('a rail row is drawn only near the screen, and the search groups that do not scroll opt out', () => {
  const css = read('assets/css/discover.css')
  assert.match(css, /\.rail-list \{ content-visibility: auto; contain-intrinsic-height: auto 190px; \}/)
  assert.match(css, /\.rail-list--wrap \{[^}]*content-visibility: visible;/)
  assert.ok(!css.includes('-webkit-touch-callout'), 'the snapping trial is gone')
})
check('the lab switches and the test page are gone', () => {
  assert.ok(!read('assets/js/discover.js').includes('LAB'), 'discover.js')
  assert.ok(!read('assets/js/nav-widget-boot.js').includes('lab='), 'nav-widget-boot.js')
  assert.throws(() => read('rail-lab.html'), 'rail-lab.html')
})

console.log('\nThe Nostr Follows rails:')
check('an account following nobody on Nostr sees no Nostr Follows rails (Reed, 2026-12-10)', () => {
  const disc = read('assets/js/discover.js')
  assert.ok(disc.includes("else if (res.status === 'empty') continue"), 'the empty list leaves both rails concealed')
  assert.ok(!disc.includes("lockedCardNote(s, 'You’re not following anyone on Nostr yet'"), 'no call to action without an action')
  const at = disc.indexOf("else if (res.status === 'empty') continue")
  const from = disc.lastIndexOf('for (const k of PERSONAL) conceal(railOf(sections, k))', at)
  assert.ok(from > 0 && at - from < 900, 'the rails were concealed just above, in the same pass')
})

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed')
process.exit(failed ? 1 : 0)

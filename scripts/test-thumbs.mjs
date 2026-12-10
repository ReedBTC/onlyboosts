#!/usr/bin/env node
/* Artwork thumbnails (2026-12-09, after Adam's test: the homepage's rails
 * loaded 31.7 MB of artwork to draw ~118px tiles).
 *
 * 1. The helpers (assets/js/cover-art.js): a tile with a subject asks for
 *    /thumb/<kind>?id=&h= first, then the picture itself, then art2; a
 *    tile with no subject, or a picture that is not https, is unchanged.
 * 2. Every rail-tile mapper and carousel slide names the right subject, and
 *    a podroll target the index has no page for names none.
 * 3. The SHIPPED route (functions/thumb/[kind].js) over a node:sqlite build
 *    of the real D1 schema.sql, so a wrong column name fails here: it
 *    resizes only a picture the subject has (never an address off the query
 *    string), answers 404 for every "no" the tile gets past, and asks
 *    Cloudflare for a 480px square WebP.
 * 4. The homepage's hydrators read the third link, and the service worker
 *    leaves /thumb/ to the browser's cache.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { artHash, thumbUrl, withThumb, THUMB_SIZE } from '../assets/js/cover-art.js'
import { tileHtml, showTile, albumTile, episodeTile, latestTile, artistTile, memberTile, memberSearchTile } from '../assets/js/rail-tile.js'
import { slideHtml, showSlide, episodeSlide, artistSlide, memberSlide } from '../assets/js/hero.js'
import * as thumb from '../functions/thumb/[kind].js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8')
let failed = 0
async function check(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`) } catch (e) { failed++; console.log(`  ✗ ${name}\n      ${e.message.split('\n').join('\n      ')}`) }
}
const srcOf = (html) => (html.match(/<img[^>]*\ssrc="([^"]*)"/) || [])[1]?.replace(/&amp;/g, '&')
const attrOf = (html, a) => (html.match(new RegExp(`\\s${a}="([^"]*)"`)) || [])[1]?.replace(/&amp;/g, '&')

const ART = 'https://art.example/show.jpg'
const ART2 = 'https://other.example/show.png'
const PK = 'be131ee180b6e548422c6004d3ce5fff78aa98b55bfca270a48fe3fdff10af7c'

console.log('The helpers:')
await check('the hash is FNV-1a, eight hex digits, and stable', () => {
  assert.equal(artHash(''), '811c9dc5')
  assert.equal(artHash('a'), 'e40c292c')
  assert.match(artHash(ART), /^[0-9a-f]{8}$/)
  assert.equal(artHash(ART), artHash(String(ART)))
})
await check('a subject and an https picture make a thumbnail address; the id is encoded', () => {
  assert.equal(thumbUrl({ kind: 'episode', id: 'https://x/ep 1' }, ART), `/thumb/episode?id=${encodeURIComponent('https://x/ep 1')}&h=${artHash(ART)}`)
})
await check('no subject, an unknown kind, a long id, or a local or http picture make none', () => {
  assert.equal(thumbUrl(null, ART), null)
  assert.equal(thumbUrl({ kind: 'album', id: 'g' }, ART), null)
  assert.equal(thumbUrl({ kind: 'podcast', id: '' }, ART), null)
  assert.equal(thumbUrl({ kind: 'podcast', id: 'x'.repeat(401) }, ART), null)
  assert.equal(thumbUrl({ kind: 'podcast', id: 'g' }, '/assets/x.png'), null)
  assert.equal(thumbUrl({ kind: 'podcast', id: 'g' }, 'http://art.example/a.jpg'), null)
})
await check('the thumbnail only ever leads the chain; an empty chain stays empty', () => {
  assert.deepEqual(withThumb({ kind: 'podcast', id: 'g' }, [ART, ART2]), [thumbUrl({ kind: 'podcast', id: 'g' }, ART), ART, ART2])
  assert.deepEqual(withThumb(null, [ART]), [ART])
  assert.deepEqual(withThumb({ kind: 'podcast', id: 'g' }, []), [])
})

console.log('\nThe tiles and slides:')
await check('a tile with a subject: the thumbnail, then the picture (data-art2), then art2 (data-art3)', () => {
  const html = tileHtml({ title: 'T', img: ART, art2: ART2, thumb: { kind: 'podcast', id: 'g1' } })
  assert.equal(srcOf(html), `/thumb/podcast?id=g1&h=${artHash(ART)}`)
  assert.equal(attrOf(html, 'data-art2'), ART)
  assert.equal(attrOf(html, 'data-art3'), ART2)
})
await check('a tile with no subject is what it was: the picture, then art2', () => {
  const html = tileHtml({ title: 'T', img: ART, art2: ART2 })
  assert.equal(srcOf(html), ART)
  assert.equal(attrOf(html, 'data-art2'), ART2)
  assert.equal(attrOf(html, 'data-art3'), undefined)
})
await check('an http picture is promoted first and hashed as https', () => {
  const html = tileHtml({ title: 'T', img: 'http://art.example/show.jpg', thumb: { kind: 'podcast', id: 'g1' } })
  assert.equal(srcOf(html), `/thumb/podcast?id=g1&h=${artHash(ART)}`)
})
await check('every mapper names its subject', () => {
  const want = (html, kind, id) => assert.ok(srcOf(html).startsWith(`/thumb/${kind}?id=${encodeURIComponent(id)}&`), `${kind}: ${srcOf(html)}`)
  want(showTile({ guid: 'pg', title: 'S', image: ART }, 0), 'podcast', 'pg')
  want(albumTile({ guid: 'ag', title: 'A', image: ART }, 0), 'podcast', 'ag')
  want(episodeTile({ guid: 'eg', title: 'E', img: ART }, 0), 'episode', 'eg')
  want(episodeTile({ guid: 'eg', title: 'E', show: { img: ART } }, 0), 'episode', 'eg')
  // Latest rows come from Podcast Index: the show is the subject, and only for the show's picture.
  want(latestTile({ guid: 'lg', title: 'L', show: { guid: 'sg', img: ART } }), 'podcast', 'sg')
  want(latestTile({ guid: 'lg', title: 'L', img: ART, show: { guid: 'sg', img: ART } }), 'podcast', 'sg')
  assert.equal(srcOf(latestTile({ guid: 'lg', title: 'L', img: 'https://pi.example/ep.jpg', show: { guid: 'sg', img: ART } })), 'https://pi.example/ep.jpg', 'its own picture: no thumbnail')
  want(artistTile({ guid: 'rg', title: 'R', image: ART }, 0), 'artist', 'rg')
  want(memberTile({ pk: PK, name: 'M', pic: ART, seconds: 3600 }, 0), 'member', PK)
  want(memberSearchTile({ pk: PK, name: 'M', pic: ART }), 'member', PK)
})
await check('a slide: the thumbnail first on the art and the background, the picture behind each', () => {
  const html = slideHtml(showSlide('chart-shows', { guid: 'pg', title: 'S', image: ART, artwork: ART2 }), 0, 1)
  const art = html.match(/<img class="hero-art"[^>]*>/)[0]
  const bg = html.match(/<img class="hero-bg"[^>]*>/)[0]
  assert.equal(srcOf(art), `/thumb/podcast?id=pg&h=${artHash(ART)}`)
  assert.equal(attrOf(art, 'data-art2'), ART)
  assert.equal(attrOf(art, 'data-art3'), ART2)
  assert.equal(srcOf(bg), `/thumb/podcast?id=pg&h=${artHash(ART)}`)
  assert.equal(attrOf(bg, 'data-art2'), ART)
})
await check('each slide kind names its subject; a slide with no page names none', () => {
  assert.ok(srcOf(slideHtml(episodeSlide('songs-year', { guid: 'eg', title: 'E', img: ART, show: {} }))).startsWith('/thumb/episode?id=eg&'))
  assert.ok(srcOf(slideHtml(artistSlide('chart-artists', { guid: 'rg', title: 'R', image: ART }))).startsWith('/thumb/artist?id=rg&'))
  assert.ok(srcOf(slideHtml(memberSlide('hpw-week', { pk: PK, name: 'M', pic: ART, seconds: 3600 }))).startsWith(`/thumb/member?id=${PK}&`))
  assert.equal(srcOf(slideHtml(showSlide('podroll', { guid: 'pg', title: 'S', image: ART }, { href: null }))), ART)
})
await check('the edge-rendered rails pass subjects, and an unlinked podroll target passes none', () => {
  const idx = read('functions/index.js')
  assert.equal((idx.match(/thumb: \{ kind: "podcast", id: r\.guid \}/g) || []).length, 2, "the New and Movers rails")
  assert.ok(idx.includes('thumb: Number(r.linked) ? { kind: "podcast", id: r.guid } : null'))
  assert.ok(read('functions/show/[guid].js').includes('thumb: ours ? { kind: "podcast", id: c.guid } : null'))
})

console.log('\nThe route, over the real schema:')
const db = new DatabaseSync(':memory:')
db.exec(read('bots/global-boost-scan/d1/schema.sql'))
db.prepare('INSERT INTO podcasts(podcast_guid,title,image,artwork) VALUES(?,?,?,?)').run('show-1', 'A Show', ART, ART2)
db.prepare('INSERT INTO podcasts(podcast_guid,title,image) VALUES(?,?,?)').run('show-http', 'Old Host', 'http://art.example/show.jpg')
db.prepare('INSERT INTO episodes(item_guid,podcast_guid,title,image) VALUES(?,?,?,?)').run('ep-own', 'show-1', 'Own Art', 'https://art.example/ep.jpg')
db.prepare('INSERT INTO episodes(item_guid,podcast_guid,title) VALUES(?,?,?)').run('ep-bare', 'show-1', 'Show Art')
db.prepare('INSERT INTO publishers(publisher_guid,title,image) VALUES(?,?,?)').run('pub-1', 'An Artist', 'https://art.example/artist.jpg')
db.prepare('INSERT INTO profiles(pubkey,name,picture) VALUES(?,?,?)').run(PK, 'Member', 'https://art.example/face.jpg')
const d1 = {
  prepare: (q) => ({ bind: (...a) => ({ first: async () => db.prepare(q).get(...a) ?? null }) }),
}

let calls = []
let answer = () => new Response(new Uint8Array([82, 73, 70, 70]), { status: 200, headers: { 'Content-Type': 'image/webp', 'Content-Length': '4' } })
globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return answer(url, init) }
const get = (path, env = { DB: d1 }) => {
  const u = new URL(`https://onlyboosts.social${path}`)
  const kind = u.pathname.split('/')[2]
  return thumb.onRequestGet({ request: new Request(u), env, params: { kind } })
}
const cacheOf = (r) => r.headers.get('cache-control')

await check("a show's picture: Cloudflare is asked for a 480px square WebP of the address D1 holds", async () => {
  calls = []
  const r = await get(`/thumb/podcast?id=show-1&h=${artHash(ART)}`)
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-type'), 'image/webp')
  assert.equal(cacheOf(r), 'public, max-age=604800')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, ART)
  assert.deepEqual(calls[0].init.cf.image, { width: THUMB_SIZE, height: THUMB_SIZE, fit: 'cover', format: 'webp', quality: 80, metadata: 'none' })
})
await check("the hash picks which of the subject's pictures: art2 is reachable too", async () => {
  calls = []
  assert.equal((await get(`/thumb/podcast?id=show-1&h=${artHash(ART2)}`)).status, 200)
  assert.equal(calls[0].url, ART2)
})
await check('a hash matching none of its pictures is a 404 and nothing is fetched (no address from the query string)', async () => {
  calls = []
  const r = await get(`/thumb/podcast?id=show-1&h=${artHash('https://evil.example/x.jpg')}&u=https://evil.example/x.jpg`)
  assert.equal(r.status, 404)
  assert.equal(cacheOf(r), 'public, max-age=3600')
  assert.equal(calls.length, 0)
})
await check('an episode: its own picture, or its show\'s', async () => {
  calls = []
  assert.equal((await get(`/thumb/episode?id=ep-own&h=${artHash('https://art.example/ep.jpg')}`)).status, 200)
  assert.equal((await get(`/thumb/episode?id=ep-bare&h=${artHash(ART)}`)).status, 200)
  assert.equal((await get(`/thumb/episode?id=ep-bare&h=${artHash(ART2)}`)).status, 200)
  assert.deepEqual(calls.map((c) => c.url), ['https://art.example/ep.jpg', ART, ART2])
})
await check('an artist and a member', async () => {
  calls = []
  assert.equal((await get(`/thumb/artist?id=pub-1&h=${artHash('https://art.example/artist.jpg')}`)).status, 200)
  assert.equal((await get(`/thumb/member?id=${PK}&h=${artHash('https://art.example/face.jpg')}`)).status, 200)
  assert.deepEqual(calls.map((c) => c.url), ['https://art.example/artist.jpg', 'https://art.example/face.jpg'])
})
await check('an http picture in D1 is fetched as https, matching the tile', async () => {
  calls = []
  assert.equal((await get(`/thumb/podcast?id=show-http&h=${artHash(ART)}`)).status, 200)
  assert.equal(calls[0].url, ART)
})
await check('no such subject is a 404', async () => {
  assert.equal((await get(`/thumb/podcast?id=nobody&h=${artHash(ART)}`)).status, 404)
})
await check('a malformed request is a 400, never cached', async () => {
  for (const p of ['/thumb/album?id=show-1&h=00000000', '/thumb/podcast?id=&h=00000000', '/thumb/podcast?id=show-1&h=xyz', `/thumb/member?id=npub1abc&h=${artHash(ART)}`]) {
    const r = await get(p)
    assert.equal(r.status, 400, p)
    assert.equal(cacheOf(r), 'no-store', p)
  }
})
await check('a picture Cloudflare did not resize (not WebP, an error, too large, a throw) is a 404 the tile gets past', async () => {
  const path = `/thumb/podcast?id=show-1&h=${artHash(ART)}`
  const cases = [
    () => new Response('x', { status: 200, headers: { 'Content-Type': 'image/png' } }),
    () => new Response('9422', { status: 403, headers: { 'Content-Type': 'text/plain' } }),
    () => new Response(new Uint8Array(10), { status: 200, headers: { 'Content-Type': 'image/webp', 'Content-Length': '2000000' } }),
    () => new Response(new Uint8Array(1_600_000), { status: 200, headers: { 'Content-Type': 'image/webp' } }),
    () => { throw new Error('network') },
  ]
  for (const [i, c] of cases.entries()) {
    answer = c
    const r = await get(path)
    assert.equal(r.status, 404, `case ${i}`)
    assert.equal(cacheOf(r), 'public, max-age=3600', `case ${i}`)
  }
  answer = () => new Response(new Uint8Array([1]), { status: 200, headers: { 'Content-Type': 'image/webp' } })
})
await check('a D1 failure is a 503 nobody caches', async () => {
  const broken = { prepare: () => ({ bind: () => ({ first: async () => { throw new Error('D1') } }) }) }
  const r = await get(`/thumb/podcast?id=show-1&h=${artHash(ART)}`, { DB: broken })
  assert.equal(r.status, 503)
  assert.equal(cacheOf(r), 'no-store')
})
await check('HEAD is answered', () => assert.equal(typeof thumb.onRequestHead, 'function'))

console.log('\nThe browser side:')
await check("the homepage's tile and carousel hydrators read the third link", () => {
  const disc = read('assets/js/discover.js')
  assert.equal((disc.match(/coverChain\(img\.dataset\.art2, img\.dataset\.art3\)/g) || []).length, 2)
  assert.ok(!/coverChain\(img\.dataset\.art2\)\./.test(disc), 'a hydrator still reads data-art2 alone')
  assert.ok(read('assets/js/detail-page.js').includes('coverChain(img.dataset.art2, img.dataset.art3)'), 'wireArt2 (the show and booster pages)')
})
await check('the carousel background falls back to the picture before it gives up', () => {
  assert.ok(read('assets/js/discover.js').includes("const next = bg.dataset.art2 && bg.dataset.art2 !== bg.getAttribute('src') ? bg.dataset.art2 : null"))
})
await check('the service worker leaves /thumb/ to the browser, ahead of every cache', () => {
  const sw = read('sw.js')
  const i = sw.indexOf("if (url.pathname.startsWith('/thumb/')) return;")
  assert.ok(i > 0)
  assert.ok(i < sw.indexOf('if (isHTMLRequest(request))'))
})

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed')
process.exit(failed ? 1 : 0)

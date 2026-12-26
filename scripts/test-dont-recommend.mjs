/**
 * Don't Recommend on the site (assets/js/dont-recommend.js, the
 * `exclude` of functions/api/v1/recommend.js; docs/dont-recommend.md).
 *
 * The list is written by OnlyBoosts Radio: a kind 30078 under
 * d=onlyboosts:dont-recommend, NIP-44 to the member's own key, holding the
 * private half of a favorites list. The vectors here are built the way the
 * app builds them, with a throwaway key and real NIP-44; nothing is published.
 *
 *   1. The keys are the app's (ListsCache.excludes): a song is its item under
 *      its album, an album its feed; an item is the pair, never the guid alone.
 *   2. The read decrypts only a changed event, and keeps the copy in hand on
 *      every answer that cannot say (untrusted, none, older, unopenable).
 *   3. The gate opens this member's own event under this `d` and nothing else.
 *   4. The rails lose what the list names, and nothing else; the songs rail
 *      (2026-12-19) loses a named song, an album's songs and an artist's.
 *   5. The endpoint leaves the excluded shows, albums and artists out in SQL,
 *      the rails still fill, and a request without `exclude` runs exactly the
 *      SQL, and answers exactly the bytes, of the endpoint before this change
 *      (635a2b39, read out of git), the `songs` statements and field aside.
 *      A list naming only songs runs the album side as if there were none.
 *      The songs themselves are scripts/test-songs-recommend.mjs.
 *   6. `album_singles: false` (2026-12-20, OnlyBoosts Radio's Discover Albums)
 *      leaves singles out of `music` before the LIMIT, keeps a NULL track
 *      count, flags each row `single` off the row itself, names its `feed`
 *      (2026-12-20, so the app reads the album's RSS), and changes no other
 *      statement; any other value is no field at all (held in 5).
 */
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const NT_PATH = path.join(root, 'login-widget/node_modules/nostr-tools/lib/esm/index.js')
const NT = pathToFileURL(NT_PATH).href
const { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent, nip44 } = await import(NT)
const dataUrl = (src) => 'data:text/javascript;base64,' + Buffer.from(src, 'utf8').toString('base64')
const MERGE_URL = pathToFileURL(path.join(root, 'assets/js/favorites-merge.js')).href
const READ_URL = dataUrl(readFileSync(path.join(root, 'assets/js/favorites-read.js'), 'utf8')
  .replace(/from '\/assets\/widgets\/nostr-tools\.js[^']*'/, `from '${NT}'`)
  .replace(/from '\/assets\/js\/favorites-merge\.js[^']*'/, `from '${MERGE_URL}'`))
const SRC = readFileSync(path.join(root, 'assets/js/dont-recommend.js'), 'utf8')
assert.match(SRC, /from '\/assets\/js\/favorites-read\.js\?v=ob-v\d+'/)
assert.match(SRC, /from '\/assets\/js\/favorites-merge\.js\?v=ob-v\d+'/)
const D = await import(dataUrl(SRC
  .replace(/from '\/assets\/js\/favorites-read\.js[^']*'/, `from '${READ_URL}'`)
  .replace(/from '\/assets\/js\/favorites-merge\.js[^']*'/, `from '${MERGE_URL}'`)))
const M = await import(MERGE_URL)

let failures = 0
const check = async (name, fn) => {
  try { await fn(); console.log(`ok   ${name}`) }
  catch (e) { failures++; console.log(`FAIL ${name}\n     ${String(e.stack ?? e.message).split('\n').slice(0, 3).join(' / ')}`) }
}

// ---- the throwaway member, and the app's way of writing the list
const sk = generateSecretKey()
const pk = getPublicKey(sk)
const otherSk = generateSecretKey()
const ck = nip44.getConversationKey(sk, pk)
const seal = (text) => nip44.encrypt(text, ck)
const open = async (content) => nip44.decrypt(content, ck)
let t = 1_800_000_000
const listEvent = (tags, { key = sk, d = D.DONT_RECOMMEND_D, kind = 30078, at = ++t } = {}) => finalizeEvent({
  kind, created_at: at,
  tags: [['d', d], ['alt', 'OnlyBoosts private list (encrypted)']],
  content: nip44.encrypt(M.encodePlaintext(tags), nip44.getConversationKey(key, getPublicKey(key))),
}, key)
// The app's PrivateList.songTag / albumTag, and an artist entry.
const songTag = (album, item) => ['i', 'podcast:guid:' + album, 'podcast:item:guid:' + item]
const albumTag = (album) => ['i', 'podcast:guid:' + album]
const artistTag = (pub) => ['i', 'podcast:publisher:guid:' + pub]
const TAGS = [
  songTag('ALBUM-1', 'ITEM-1'),
  albumTag('Album-2'),
  artistTag('PUB-1'),
  songTag('album-3', 'https://x.test/ep?id=4'),   // a `?` the app writes as ?
  ['until', '1800000000', 'podcast:guid:Album-2'], // a Play Less Often expiry: foreign here
]

const makeStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m } }

class FakeRelay {
  constructor({ hang = false } = {}) { this.held = []; this.hang = hang; this.reqs = [] }
  socket() {
    const relay = this; const h = {}
    const ws = {
      closed: false,
      addEventListener(k, fn) { (h[k] ??= []).push(fn) },
      emit(k, a) { for (const fn of h[k] ?? []) fn(a) },
      send(s) {
        const msg = JSON.parse(s)
        if (msg[0] !== 'REQ') return
        const [, sub, f] = msg
        relay.reqs.push(f)
        if (relay.hang) return
        for (const ev of relay.held) {
          if (!(f.kinds ?? []).includes(ev.kind) || !(f.authors ?? []).includes(ev.pubkey)) continue
          if (f['#d'] && !ev.tags.some((x) => x[0] === 'd' && f['#d'].includes(x[1]))) continue
          q(() => ws.emit('message', { data: JSON.stringify(['EVENT', sub, ev]) }))
        }
        q(() => ws.emit('message', { data: JSON.stringify(['EOSE', sub]) }))
      },
      close() { this.closed = true },
    }
    const q = (fn) => setTimeout(() => { if (!ws.closed) fn() }, 0)
    setTimeout(() => ws.emit('open', {}), 0)
    return ws
  }
}
const world = (opts = {}) => {
  const relays = { 'wss://a': new FakeRelay(opts), 'wss://b': new FakeRelay(opts) }
  return { relays, hold: (ev) => { for (const r of Object.values(relays)) r.held.push(ev) }, connect: (u) => relays[u].socket() }
}
/* The opener as the page builds it, counted: `opened` is how often the
   widget was asked for a decrypt function, `decrypts` how often it ran. */
const counter = (fn = open) => {
  const c = { opened: 0, decrypts: 0 }
  c.opener = async () => { c.opened++; return fn ? async (ct) => { c.decrypts++; return fn(ct) } : null }
  return c
}
const deps = (w, store, c, extra = {}) => ({ store, opener: c.opener, connect: w.connect, verify: verifyEvent, relays: ['wss://a', 'wss://b'], timeoutMs: 200, graceMs: 20, ...extra })

// ---------------------------------------------------------------------------
console.log('The keys, against the app\'s:')

await check('a song is its item under its album, an album its feed, an artist its publisher guid (the favorites keys)', () => {
  const list = D.parseDontRecommend(M.encodePlaintext(TAGS))
  assert.deepEqual(list.keys.slice().sort(), [
    'podcast:guid:album-2',
    'podcast:item:guid:https://x.test/ep?id=4 @ album-3',
    'podcast:item:guid:item-1 @ album-1',
    'podcast:publisher:guid:pub-1',
  ])
  // The app's ListsCache.excludes(song): itemClaim(podcast:item:guid:<item>, album) or feedIdOf(album).
  assert.equal(D.excludesSong(list, { feedGuid: 'ALBUM-1', itemGuid: 'ITEM-1' }), true, 'the song itself')
  assert.equal(D.excludesSong(list, { feedGuid: 'ALBUM-1', itemGuid: 'ITEM-9' }), false, 'its album is not listed: the album\'s other songs stay')
  assert.equal(D.excludesSong(list, { feedGuid: 'ALBUM-9', itemGuid: 'ITEM-1' }), false, 'an item guid is the pair, never the guid alone')
  assert.equal(D.excludesSong(list, { feedGuid: 'Album-2', itemGuid: 'anything' }), true, 'an album takes its songs')
  assert.equal(D.excludesSong(list, { feedGuid: 'album-3', itemGuid: 'https://x.test/ep?id=4' }), true, 'a ? in a guid survives the \\u003f escape')
  assert.equal(D.excludesSong(list, { feedGuid: 'ALBUM-7', itemGuid: 'x', publisherGuid: 'pub-1' }), true, 'an artist takes its songs, where the row names one')
  assert.equal(D.excludesFeed(list, 'ALBUM-2'), true, 'a guid differing only in case is the same guid')
  assert.equal(D.excludesFeed(list, 'album-1'), false, 'a song never takes its album')
  assert.equal(D.excludesFeed(list, 'album-7', 'PUB-1'), true)
  assert.equal(D.excludesFeed(null, 'album-2'), false)
})

await check('the plaintext must be a tag array: anything else is unreadable, never empty', () => {
  assert.equal(D.parseDontRecommend('{"theme":"dark"}'), null)
  assert.equal(D.parseDontRecommend('not json'), null)
  assert.equal(D.parseDontRecommend(null), null)
  assert.deepEqual(D.parseDontRecommend('[]').keys, [])
})

await check('excludeBody: shows, albums and artists, lowercased, capped; songs as {feed, item} pairs (2026-12-19)', () => {
  const list = D.parseDontRecommend(M.encodePlaintext(TAGS))
  const body = D.excludeBody(list)
  assert.deepEqual({ feeds: body.feeds, publishers: body.publishers }, { feeds: ['album-2'], publishers: ['pub-1'] })
  assert.deepEqual(body.items.slice().sort((a, b) => a.feed.localeCompare(b.feed)), [
    { feed: 'album-1', item: 'item-1' }, { feed: 'album-3', item: 'https://x.test/ep?id=4' },
  ], 'the song is its item under its album, never the item guid alone; the escaped ? read back')
  assert.deepEqual(D.excludeBody(D.listOf(['podcast:item:guid:i @ f'])), { feeds: [], publishers: [], items: [{ feed: 'f', item: 'i' }] }, 'songs only: the songs go')
  assert.ok(!('items' in D.excludeBody(D.listOf(['podcast:guid:x']))), 'no song: no items key, the request as before')
  assert.equal(D.excludeBody(null), null)
  const many = D.listOf(Array.from({ length: 600 }, (_, i) => 'podcast:guid:g' + i))
  assert.equal(D.excludeBody(many).feeds.length, D.EXCLUDE_MAX)
  const songs = D.listOf(Array.from({ length: 600 }, (_, i) => `podcast:item:guid:i${i} @ f`))
  assert.equal(D.excludeBody(songs).items.length, D.EXCLUDE_MAX)
})

// ---------------------------------------------------------------------------
console.log('\nThe read, the copy, and the signer:')

await check('a first read decrypts once and keeps the keys; the same event again costs no signer request at all', async () => {
  const w = world(); const store = makeStore(); const ev = listEvent(TAGS); w.hold(ev)
  const c1 = counter()
  const r1 = await D.refreshDontRecommend(pk, deps(w, store, c1))
  assert.equal(r1.status, 'changed'); assert.equal(c1.decrypts, 1); assert.equal(r1.list.id, ev.id)
  assert.ok(D.excludesFeed(r1.list, 'album-2'))
  const kept = JSON.parse(store.getItem(D.CACHE_KEY))
  assert.equal(kept.pubkey, pk); assert.equal(kept.id, ev.id)
  assert.ok(!JSON.stringify(kept).includes(ev.content), 'the copy is the keys, not the ciphertext')
  const c2 = counter()
  const r2 = await D.refreshDontRecommend(pk, deps(w, store, c2))
  assert.equal(r2.status, 'cached'); assert.equal(c2.opened, 0, 'the widget is not even asked'); assert.equal(c2.decrypts, 0)
  assert.ok(D.excludesFeed(r2.list, 'album-2'))
  // The read asked for exactly this event.
  const f = w.relays['wss://a'].reqs.at(-1)
  assert.deepEqual([f.kinds, f.authors, f['#d']], [[30078], [pk], ['onlyboosts:dont-recommend']])
})

await check('a newer list (an undo in the app) is decrypted once and replaces the copy', async () => {
  const w = world(); const store = makeStore(); w.hold(listEvent(TAGS))
  await D.refreshDontRecommend(pk, deps(w, store, counter()))
  const newer = listEvent([albumTag('ALBUM-5')]); w.hold(newer)
  const c = counter()
  const r = await D.refreshDontRecommend(pk, deps(w, store, c))
  assert.equal(r.status, 'changed'); assert.equal(c.decrypts, 1)
  assert.equal(D.excludesFeed(r.list, 'album-2'), false, 'undone in the app, recommended again here')
  assert.equal(D.excludesFeed(r.list, 'album-5'), true)
  assert.equal(D.loadCached(store, pk).id, newer.id)
})

await check('a read that cannot say keeps the copy: untrusted, no event, an older event, an unopenable content', async () => {
  const store = makeStore(); const ev = listEvent(TAGS)
  { const w = world(); w.hold(ev); await D.refreshDontRecommend(pk, deps(w, store, counter())) }
  // Untrusted: both relays open and never answer.
  { const w = world({ hang: true }); w.hold(ev); const c = counter()
    const r = await D.refreshDontRecommend(pk, deps(w, store, c))
    assert.equal(r.status, 'degraded'); assert.equal(c.opened, 0); assert.ok(D.excludesFeed(r.list, 'album-2'), 'never "nothing excluded"') }
  // Trusted, and nobody holds an event: a relay lost it; the app never deletes it.
  { const w = world(); const r = await D.refreshDontRecommend(pk, deps(w, store, counter()))
    assert.equal(r.status, 'none'); assert.ok(D.excludesFeed(r.list, 'album-2')) }
  // Only an older copy about: the kept one is newer.
  { const w = world(); w.hold(listEvent([albumTag('OLD')], { at: ev.created_at - 100 })); const c = counter()
    const r = await D.refreshDontRecommend(pk, deps(w, store, c))
    assert.equal(r.status, 'stale'); assert.equal(c.decrypts, 0); assert.ok(D.excludesFeed(r.list, 'album-2')) }
  // A newer event this signer cannot open.
  { const w = world(); w.hold(listEvent([albumTag('X')])); const c = counter(async () => { throw new Error('denied') })
    const r = await D.refreshDontRecommend(pk, deps(w, store, c))
    assert.equal(r.status, 'unreadable'); assert.ok(D.excludesFeed(r.list, 'album-2')) }
  // A newer event whose plaintext is not a list.
  { const w = world(); const bad = finalizeEvent({ kind: 30078, created_at: ++t, tags: [['d', D.DONT_RECOMMEND_D]], content: seal('{"theme":"dark"}') }, sk); w.hold(bad)
    const r = await D.refreshDontRecommend(pk, deps(w, store, counter()))
    assert.equal(r.status, 'unreadable'); assert.ok(D.excludesFeed(r.list, 'album-2')) }
  assert.equal(D.loadCached(store, pk).id, ev.id, 'the copy never moved')
})

await check('a declined decrypt is not asked again for that event in this tab session; a changed list asks again', async () => {
  const w = world(); const store = makeStore(); const session = makeStore(); w.hold(listEvent(TAGS))
  const c = counter(async () => { throw new Error('declined') })
  const r1 = await D.refreshDontRecommend(pk, deps(w, store, c, { session }))
  assert.equal(r1.status, 'unreadable'); assert.equal(c.decrypts, 1)
  const r2 = await D.refreshDontRecommend(pk, deps(w, store, c, { session }))
  assert.equal(r2.status, 'declined'); assert.equal(c.opened, 1, 'the next page load does not ask'); assert.equal(c.decrypts, 1)
  w.hold(listEvent([albumTag('NEW')]))
  const ok = counter()
  const r3 = await D.refreshDontRecommend(pk, deps(w, store, ok, { session }))
  assert.equal(r3.status, 'changed'); assert.equal(ok.decrypts, 1)
  const r4 = await D.refreshDontRecommend(pk, deps(w, store, c, { session: makeStore() }))
  assert.equal(r4.status, 'cached', 'a new tab session with a copy in hand asks nothing either')
})

await check('no NIP-44 in the signer: nothing is filtered and nothing is said', async () => {
  const w = world(); w.hold(listEvent(TAGS)); const c = counter(null)
  const r = await D.refreshDontRecommend(pk, deps(w, makeStore(), c))
  assert.equal(r.status, 'no-decrypt'); assert.equal(r.list, null); assert.equal(c.decrypts, 0)
})

await check('signed out, or not a pubkey: nothing is read', async () => {
  const w = world(); w.hold(listEvent(TAGS))
  for (const who of [null, '', 'npub1xyz', 'A'.repeat(64)]) {
    const r = await D.refreshDontRecommend(who, deps(w, makeStore(), counter()))
    assert.equal(r.status, 'signed-out'); assert.equal(r.list, null)
  }
  assert.equal(w.relays['wss://a'].reqs.length, 0)
})

await check('one account\'s copy at a time: another account, or signed out, removes it', async () => {
  const store = makeStore()
  D.saveCached(store, pk, { id: 'e1', created_at: 1, keys: ['podcast:guid:a'] })
  assert.equal(D.loadCached(store, 'f'.repeat(64)), null, 'another account never reads it')
  D.clearCachedUnless(store, pk); assert.ok(store.getItem(D.CACHE_KEY))
  D.clearCachedUnless(store, 'f'.repeat(64)); assert.equal(store.getItem(D.CACHE_KEY), null)
  D.saveCached(store, pk, { id: 'e1', created_at: 1, keys: [] })
  D.clearCachedUnless(store, null); assert.equal(store.getItem(D.CACHE_KEY), null)
})

// ---------------------------------------------------------------------------
console.log('\nThe gate:')

await check('only this member\'s own kind 30078 under d=onlyboosts:dont-recommend is ever opened', async () => {
  const ev = listEvent(TAGS)
  assert.equal(D.isOwnDontRecommendEvent(ev, pk), true)
  assert.equal(D.isOwnDontRecommendEvent({ ...ev, kind: 30079 }, pk), false, 'another kind')
  assert.equal(D.isOwnDontRecommendEvent({ ...ev, tags: [['d', 'onlyboosts:settings']] }, pk), false, 'the settings d')
  assert.equal(D.isOwnDontRecommendEvent({ ...ev, tags: [['d', 'boostmebitch:wallet:nwc']] }, pk), false, 'the wallet backup d')
  assert.equal(D.isOwnDontRecommendEvent({ ...ev, tags: [] }, pk), false, 'no d')
  assert.equal(D.isOwnDontRecommendEvent(ev, getPublicKey(otherSk)), false, 'another author')
  assert.equal(D.isOwnDontRecommendEvent({ ...ev, content: '' }, pk), false, 'nothing to open')
  // In the read: someone else's list, signed by them, is never decrypted for this member.
  const w = world(); w.hold(listEvent(TAGS, { key: otherSk }))
  // ...nor a relay forging this member's pubkey on it.
  w.hold({ ...listEvent(TAGS, { key: otherSk }), pubkey: pk })
  w.hold(listEvent(TAGS, { d: 'onlyboosts:settings' }))
  const c = counter()
  const r = await D.refreshDontRecommend(pk, deps(w, makeStore(), c))
  assert.equal(r.status, 'none'); assert.equal(c.opened, 0)
  // The read's own checks (kind, author, d, signature) come first; what gets
  // past them still meets this gate before the widget is asked: here, this
  // member's own signed event with nothing in it to open.
  const w2 = world(); w2.hold(finalizeEvent({ kind: 30078, created_at: ++t, tags: [['d', D.DONT_RECOMMEND_D]], content: '' }, sk))
  const c2 = counter()
  const r2 = await D.refreshDontRecommend(pk, deps(w2, makeStore(), c2))
  assert.equal(r2.status, 'refused'); assert.equal(c2.opened, 0, 'the widget is never asked')
})

await check('the decrypt is the widget\'s list gate: no new method on window.LBLogin', () => {
  assert.ok(SRC.includes('L.decryptOwnList(content)'), 'the favorites list\'s decrypt')
  assert.ok(!/decryptOwnSettings|signEvent|encryptForSelf|payInvoice/.test(SRC), 'nothing else of the widget\'s')
  const api = readFileSync(path.join(root, 'login-widget/src/lib/siteApi.js'), 'utf8')
  const { isOwnListPlaintext } = { isOwnListPlaintext: (text) => { let p; try { p = JSON.parse(text) } catch { return false } return Array.isArray(p) && p.every((x) => Array.isArray(x) && x.every((v) => typeof v === 'string')) } }
  assert.ok(api.includes('export function isOwnListPlaintext'), 'the gate it relies on')
  assert.equal(isOwnListPlaintext(M.encodePlaintext(TAGS)), true, 'the list passes the widget\'s list gate')
})

// ---------------------------------------------------------------------------
console.log('\nThe rails:')

await check('each rail loses what the list names and nothing else; an emptied Because rail goes, its seed stays a seed', () => {
  const list = D.parseDontRecommend(M.encodePlaintext(TAGS))
  const row = (guid) => ({ guid, title: guid })
  const answer = {
    seeds: 4, sides: { podcast: 2, music: 2 },
    podcasts: [row('show-1'), row('ALBUM-2'), row('show-3')],
    music: [row('album-1'), row('album-2'), row('album-4')],
    because: [
      { seed: row('album-2'), why: 'boosted', rows: [row('album-9'), row('Album-2')] },
      { seed: row('show-7'), why: 'follow', rows: [row('album-2')] },
    ],
  }
  const out = D.filterRecommendations(answer, list)
  assert.deepEqual(out.podcasts.map((r) => r.guid), ['show-1', 'show-3'])
  assert.deepEqual(out.music.map((r) => r.guid), ['album-1', 'album-4'], 'album-1 holds a disliked song and stays')
  assert.deepEqual(out.because.map((b) => [b.seed.guid, b.rows.map((r) => r.guid)]), [['album-2', ['album-9']]])
  assert.equal(out.seeds, 4); assert.deepEqual(out.sides, answer.sides)
  assert.ok(!('songs' in out), 'an answer with no songs gains none')
  assert.equal(D.filterRecommendations(answer, null), answer, 'no list: the answer untouched')
  assert.equal(D.filterRecommendations(answer, D.listOf([])), answer)
})

await check('the songs rail (2026-12-19): a named song goes, an album\'s songs go, an artist\'s songs go, nothing else', () => {
  const list = D.parseDontRecommend(M.encodePlaintext(TAGS))
  const song = (guid, show, publisher = null) => ({ guid, title: guid, show: { guid: show, title: show, publisher } })
  const answer = {
    seeds: 1, sides: { podcast: 0, music: 1 }, podcasts: [], music: [], because: [],
    songs: [
      song('ITEM-1', 'album-1'),            // named: out (any case)
      song('item-2', 'album-1'),            // its album-mate stays: a song never takes its album
      song('item-1', 'album-9'),            // the same item guid under another album stays
      song('item-5', 'ALBUM-2'),            // an album named whole: out
      song('item-6', 'album-7', 'pub-1'),   // its artist named: out
      song('item-7', 'album-7', 'pub-2'),
      song('https://x.test/ep?id=4', 'album-3'),
    ],
  }
  const out = D.filterRecommendations(answer, list)
  assert.deepEqual(out.songs.map((r) => `${r.show.guid}/${r.guid}`), ['album-1/item-2', 'album-9/item-1', 'album-7/item-7'])
})

await check('only the recommendation rails read it: the homepage and the owner\'s /booster, nothing else', () => {
  const disc = readFileSync(path.join(root, 'assets/js/discover.js'), 'utf8')
  const bp = readFileSync(path.join(root, 'assets/js/booster-page.js'), 'utf8')
  for (const [name, s] of [['discover.js', disc], ['booster-page.js', bp]]) {
    assert.match(s, /from '\/assets\/js\/dont-recommend\.js\?v=ob-v\d+'/, name)
    assert.ok(s.includes('...(exclude ? { exclude } : {})'), `${name} sends exclude only when there is one`)
    assert.ok(/filterRecommendations\((answer|await resp\.json\(\)), dr\)/.test(s), `${name} filters the answer`)
  }
  assert.ok(disc.includes('const exclude = pubkey ? excludeBody(dr) : null'), 'signed out, the request is unchanged')
  assert.ok(/async function repaintRecommended\(favorites, owner = false[^)]*\) \{\n  if \(!owner\) return/.test(bp), 'a visitor\'s view is never touched')
  // Nothing else imports it.
  const users = execFileSync('git', ['grep', '--untracked', '-l', "from '/assets/js/dont-recommend.js", '--', 'assets', 'functions', '*.html'], { cwd: root, encoding: 'utf8' }).trim().split('\n').sort()
  assert.deepEqual(users, ['assets/js/booster-page.js', 'assets/js/discover.js'])
})

// ---------------------------------------------------------------------------
console.log('\nThe endpoint, over the real schema:')

const db = new DatabaseSync(':memory:')
db.exec(readFileSync(path.join(root, 'bots/global-boost-scan/d1/schema.sql'), 'utf8'))
try { db.exec('ALTER TABLE podcasts ADD COLUMN newest_item_ts INTEGER') } catch (e) { if (!/duplicate column/.test(e.message)) throw e }
const nowS = Math.floor(Date.now() / 1000)
const ME = 'a'.repeat(64), YOU = 'b'.repeat(64)
{
  const pod = db.prepare('INSERT INTO podcasts(podcast_guid,title,image,medium,total_sats,booster_count,boost_count,first_boost_ts,publisher_guid) VALUES(?,?,?,?,?,?,?,?,?)')
  pod.run('show-1', 'Seed One', null, 'podcast', 1000, 3, 5, nowS - 400 * 86400, null)
  pod.run('album-1', 'Seed Album', null, 'music', 400, 2, 2, nowS - 100 * 86400, null)
  for (const [g, sats, pub] of [['show-a', 900, null], ['show-b', 800, null], ['show-c', 700, null], ['show-d', 600, null], ['show-e', 500, null], ['show-f', 400, null]]) pod.run(g, 'Show ' + g, null, 'podcast', sats, 4, 4, nowS - 50 * 86400, pub)
  for (const [g, sats, pub] of [['album-a', 900, 'pub-x'], ['album-b', 800, 'pub-y'], ['album-c', 700, null], ['album-d', 600, 'pub-x']]) pod.run(g, 'Album ' + g, null, 'music', sats, 4, 4, nowS - 50 * 86400, pub)
  const sim = db.prepare('INSERT INTO show_similar(podcast_guid,other_guid,score,shared_boosters,rank) VALUES(?,?,?,?,?)')
  ;['show-a', 'show-b', 'show-c', 'show-d', 'show-e', 'show-f'].forEach((g, i) => sim.run('show-1', g, 0.9 - i / 10, 3, i + 1))
  ;['album-a', 'album-b', 'album-c', 'album-d'].forEach((g, i) => sim.run('album-1', g, 0.9 - i / 10, 3, i + 1))
  const boost = db.prepare('INSERT INTO boosts(event_id,booster_pubkey,created_at,sats,podcast_guid,item_guid) VALUES(?,?,?,?,?,?)')
  boost.run('e1', ME, nowS - 100, 100, 'show-1', null)
  boost.run('e2', ME, nowS - 90, 100, 'album-1', null)
  boost.run('e3', YOU, nowS - 80, 100, 'show-a', null)
}
const ran = []
const envOf = (log) => ({ DB: { prepare: (sql) => ({
  bind: (...a) => ({
    all: async () => { log.push([sql, a]); return { results: db.prepare(sql).all(...a) } },
    first: async () => { log.push([sql, a]); return db.prepare(sql).get(...a) ?? null },
  }),
  all: async () => { log.push([sql, []]); return { results: db.prepare(sql).all() } },
}) } })
const { onRequestPost: recommendNow, excludeOf } = await import('../functions/api/v1/recommend.js')
// The endpoint as it was before `exclude` (the branch's base), read out of git.
const tmp = mkdtempSync(path.join(tmpdir(), 'ob-recommend-base-'))
const baseSrc = execFileSync('git', ['show', '635a2b39:functions/api/v1/recommend.js'], { cwd: root, encoding: 'utf8' })
  .replace(/from "\.\/_common\.js"/, `from "${pathToFileURL(path.join(root, 'functions/api/v1/_common.js')).href}"`)
writeFileSync(path.join(tmp, 'recommend-base.mjs'), baseSrc)
const { onRequestPost: recommendBase } = await import(pathToFileURL(path.join(tmp, 'recommend-base.mjs')).href)
rmSync(tmp, { recursive: true, force: true })
const post = async (handler, body, log = ran) => {
  const r = await handler({ request: new Request('https://ob.invalid/api/v1/recommend', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), env: envOf(log) })
  return { status: r.status, text: await r.text() }
}

/* The songs (2026-12-19) are a field and statements of their own, each
   opening with `/* songs *\/`; everything else is held to the base. */
const notSongs = (log) => log.filter(([sql]) => !sql.trimStart().startsWith('/* songs */'))
const withoutSongs = (text) => { const j = JSON.parse(text); assert.ok(Array.isArray(j.songs) && Array.isArray(j.because_songs), 'songs and because_songs are always arrays'); delete j.songs; delete j.because_songs; return JSON.stringify(j) }
const norm = (log) => notSongs(log).map(([s, x]) => [s, x.map((v) => (typeof v === 'number' && v > 1e9 ? 'ts' : v))])

await check('without exclude, the SQL, the bindings and the answer\'s bytes are the endpoint\'s before this change, the songs aside', async () => {
  for (const body of [{ pubkey: ME, limit: 2 }, { pubkey: ME, favorites: ['album-1'], limit: 10 }, { favorites: ['show-1'] },
    { pubkey: ME, exclude: {} }, { pubkey: ME, exclude: { feeds: [], publishers: [42, '', 'x y'] } }, { pubkey: ME, exclude: ['show-a'] },
    // A list naming only songs leaves the album and podcast side as it was.
    { pubkey: ME, exclude: { items: [{ feed: 'album-a', item: 'x' }] } },
    // Only the literal false opts in to album_singles (2026-12-20); anything else is no field.
    { pubkey: ME, limit: 2, album_singles: true }, { pubkey: ME, album_singles: 'false' },
    { pubkey: ME, album_singles: 0 }, { pubkey: ME, album_singles: null }, { favorites: ['show-1'], album_singles: [] }]) {
    const a = []; const b = []
    const now = await post(recommendNow, body, a)
    const base = await post(recommendBase, { ...body, exclude: undefined }, b)
    assert.equal(now.status, 200)
    assert.equal(withoutSongs(now.text), base.text, JSON.stringify(body))
    assert.deepEqual(norm(a), norm(b), 'the same statements, the same bindings')
    assert.ok(a.length > notSongs(a).length, 'and the songs were asked for')
  }
})

await check('with exclude, the named shows, albums and artists are left out in SQL and the rails still fill', async () => {
  const before = JSON.parse((await post(recommendNow, { pubkey: ME, limit: 2 })).text)
  assert.deepEqual(before.podcasts.map((r) => r.guid), ['show-a', 'show-b'])
  assert.deepEqual(before.music.map((r) => r.guid), ['album-a', 'album-b'])
  const log = []
  const j = JSON.parse((await post(recommendNow, { pubkey: ME, limit: 2, exclude: { feeds: ['SHOW-A', 'album-b'], publishers: ['PUB-X'] } }, log)).text)
  assert.deepEqual(j.podcasts.map((r) => r.guid), ['show-b', 'show-c'], 'show-a out (any case), and the rail still holds two')
  assert.deepEqual(j.music.map((r) => r.guid), ['album-c'], 'album-b by its guid, album-a and album-d by their artist')
  // The Because rails take `limit` rows a seed and need four: ask for ten.
  const k = JSON.parse((await post(recommendNow, { pubkey: ME, limit: 10, exclude: { feeds: ['SHOW-A', 'album-b'], publishers: ['PUB-X'] } })).text)
  const rails = k.because.map((b) => [b.seed.guid, b.rows.map((r) => r.guid)])
  assert.deepEqual(rails, [['show-1', ['show-b', 'show-c', 'show-d', 'show-e', 'show-f']]], 'off the Because rails too; a seed is still a seed (the album rail falls under four and goes)')
  assert.ok(log.some(([s]) => s.includes('NOT IN (SELECT value FROM json_each(?4))')), 'in SQL, before the LIMIT')
  assert.equal(j.seeds, before.seeds)
})

await check('album_singles: false leaves singles out of the album list before the LIMIT, and nothing else moves', async () => {
  /* Its own member and seed, so the fixture above is untouched: THEM boosted
     one album, itself a single (a single still seeds), whose neighbours are
     two singles, one album with no track count yet and one with nine. */
  const THEM = 'c'.repeat(64)
  const pod = db.prepare('INSERT INTO podcasts(podcast_guid,title,image,medium,total_sats,booster_count,boost_count,first_boost_ts,publisher_guid,track_count) VALUES(?,?,?,?,?,?,?,?,?,?)')
  pod.run('seed-single', 'Seed Single', null, 'music', 300, 2, 2, nowS - 100 * 86400, null, 1)
  for (const [g, tracks] of [['single-x', 1], ['album-null', null], ['single-y', 1], ['album-nine', 9]]) pod.run(g, 'Title ' + g, null, 'music', 500, 4, 4, nowS - 50 * 86400, null, tracks)
  const sim = db.prepare('INSERT INTO show_similar(podcast_guid,other_guid,score,shared_boosters,rank) VALUES(?,?,?,?,?)')
  ;['single-x', 'album-null', 'single-y', 'album-nine'].forEach((g, i) => sim.run('seed-single', g, 0.9 - i / 10, 3, i + 1))
  db.prepare('INSERT INTO boosts(event_id,booster_pubkey,created_at,sats,podcast_guid,item_guid) VALUES(?,?,?,?,?,?)').run('e9', THEM, nowS - 70, 100, 'seed-single', null)
  db.prepare('UPDATE podcasts SET feed_url = ? WHERE podcast_guid = ?').run('https://feeds.invalid/nine.xml', 'album-nine')

  const plain = JSON.parse((await post(recommendNow, { pubkey: THEM, limit: 2 })).text)
  assert.deepEqual(plain.music.map((r) => r.guid), ['single-x', 'album-null'], 'without the field, singles stay')
  assert.ok(plain.music.every((r) => !('single' in r) && !('feed' in r)), 'and no row carries the flag or the feed')

  const onLog = []
  const off = JSON.parse((await post(recommendNow, { pubkey: THEM, limit: 10 })).text)
  const on = JSON.parse((await post(recommendNow, { pubkey: THEM, limit: 2, album_singles: false }, onLog)).text)
  assert.deepEqual(on.music.map((r) => [r.guid, r.single, r.feed]), [['album-null', false, null], ['album-nine', false, 'https://feeds.invalid/nine.xml']],
    'both singles out in SQL and the list still fills to the limit; a NULL track count is not a single; each row names its feed (null when unknown)')
  const ten = JSON.parse((await post(recommendNow, { pubkey: THEM, limit: 10, album_singles: false })).text)
  assert.deepEqual(ten.music.map((r) => r.guid), ['album-null', 'album-nine'])
  assert.deepEqual(off.music.map((r) => r.guid), ['single-x', 'album-null', 'single-y', 'album-nine'])
  assert.equal(on.seeds, off.seeds, 'the single the member boosted is still a seed')

  // Every statement but the album list's is the one asked without the field.
  const isAlbums = (sql) => sql.includes("= 'music'") && sql.includes('SUM(s.score)')
  const others = (log) => norm(log).filter(([sql]) => !isAlbums(sql))
  const plainLog = []; await post(recommendNow, { pubkey: THEM, limit: 2 }, plainLog)
  assert.deepEqual(others(onLog), others(plainLog), 'the podcast list, the Because rails and the seeds read as before')
  assert.equal(norm(onLog).length, norm(plainLog).length)
  const albumSql = onLog.find(([sql]) => isAlbums(sql))[0]
  assert.match(albumSql, /p\.track_count AS tracks, p\.feed_url,/)
  assert.match(albumSql, /AND \(p\.track_count IS NULL OR p\.track_count <> 1\)/)
  assert.ok(albumSql.indexOf('track_count <> 1') < albumSql.indexOf('LIMIT ?2'), 'before the LIMIT')
  assert.ok(on.because.every((b) => b.rows.every((r) => !('single' in r) && !('feed' in r))), 'the Because rails carry no flag and no feed')

  // The flag is read off the row, not off the filter: with the clause taken
  // out of the statement, a single comes through and says so.
  const leaky = { DB: { prepare: (sql) => envOf([]).DB.prepare(sql.replace('(p.track_count IS NULL OR p.track_count <> 1)', '1')) } }
  const r = await recommendNow({ request: new Request('https://ob.invalid/api/v1/recommend', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pubkey: THEM, limit: 10, album_singles: false }) }), env: leaky })
  assert.deepEqual(JSON.parse(await r.text()).music.map((x) => [x.guid, x.single]),
    [['single-x', true], ['album-null', false], ['single-y', true], ['album-nine', false]])
})

await check('exclude is cleaned: lowercased, deduped, capped at 500 a kind, bad entries dropped', () => {
  assert.equal(excludeOf({}), null)
  assert.equal(excludeOf({ exclude: null }), null)
  assert.equal(excludeOf({ exclude: { feeds: [1, null, '', '<x>'] } }), null)
  assert.deepEqual(excludeOf({ exclude: { feeds: ['A', 'a', 'B'] } }), { feeds: '["a","b"]', publishers: '[]', items: '[]', hasFeeds: true, hasPublishers: false })
  assert.deepEqual(JSON.parse(excludeOf({ exclude: { items: [{ feed: 'F', item: 'I' }, { feed: 'f', item: 'i' }, { item: 'lone' }, 'x', ['f', 'i'], { feed: 'a b', item: 'c' }] } }).items), [['f', 'i']],
    'a song is a {feed, item} pair, lowercased, deduped; an item alone, a bare string or a malformed guid dropped')
  const big = excludeOf({ exclude: { feeds: Array.from({ length: 700 }, (_, i) => 'g' + i), publishers: Array.from({ length: 700 }, (_, i) => 'p' + i) } })
  assert.equal(JSON.parse(big.feeds).length, 500); assert.equal(JSON.parse(big.publishers).length, 500)
})

await check('the endpoint never logs the list', () => {
  const s = readFileSync(path.join(root, 'functions/api/v1/recommend.js'), 'utf8')
  const calls = [...s.matchAll(/console\.\w+\(([^)]*)\)/g)].map((m) => m[1])
  assert.ok(calls.length >= 1)
  for (const args of calls) assert.ok(!/exclude|body|favorites/.test(args), args)
})

console.log(failures ? `\n${failures} failed` : '\nall passed')
process.exit(failures ? 1 : 0)

#!/usr/bin/env node
// The favorites writer (`assets/js/favorites-sync.js`): the whole cycle —
// read, adopt, merge, encrypt, sign, publish, record — driven end to end
// against SCRIPTED relays that answer REQs and OK (or refuse) EVENTs, with a
// real key signing real events, a stand-in codec for the private half, and a
// fake localStorage. The shipped module is imported with its two absolute
// imports repointed (and the reader's bundle import under it). Nothing here
// touches the network.
//
// node scripts/test-favorites-sync.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent, nip44 } from '../login-widget/node_modules/nostr-tools/lib/esm/index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const NT = pathToFileURL(path.join(root, 'login-widget/node_modules/nostr-tools/lib/esm/index.js')).href
const dataUrl = (src) => 'data:text/javascript;base64,' + Buffer.from(src, 'utf8').toString('base64')

const MERGE_URL = pathToFileURL(path.join(root, 'assets/js/favorites-merge.js')).href
const readSrc = readFileSync(path.join(root, 'assets/js/favorites-read.js'), 'utf8')
  .replace(/from '\/assets\/widgets\/nostr-tools\.js[^']*'/, `from '${NT}'`)
  .replace(/from '\/assets\/js\/favorites-merge\.js[^']*'/, `from '${MERGE_URL}'`)
const READ_URL = dataUrl(readSrc)
const syncSrc = readFileSync(path.join(root, 'assets/js/favorites-sync.js'), 'utf8')
assert.match(syncSrc, /from '\/assets\/js\/favorites-read\.js\?v=ob-v\d+'/, 'the reader import is stamped')
assert.match(syncSrc, /from '\/assets\/js\/favorites-merge\.js\?v=ob-v\d+'/, 'the merge import is stamped')
const S = await import(dataUrl(
  syncSrc
    .replace(/from '\/assets\/js\/favorites-read\.js[^']*'/, `from '${READ_URL}'`)
    .replace(/from '\/assets\/js\/favorites-merge\.js[^']*'/, `from '${MERGE_URL}'`),
))
const M = await import(MERGE_URL)

let failures = 0
const check = async (name, fn) => {
  S.clearOpenedHalves?.() // each case opens its own private halves
  S.clearResent?.() // and starts with no (event, relay) already sent
  try { await fn(); console.log(`ok   ${name}`) }
  catch (e) { failures++; console.log(`FAIL ${name}\n     ${String(e.stack ?? e.message).split('\n').slice(0, 2).join(' / ')}`) }
}

// ---- a real member
const sk = generateSecretKey()
const pk = getPublicKey(sk)
const sign = async (template) => finalizeEvent({ ...template }, sk)

// ---- the stand-in codec (TEST ONLY): reversible, not encryption. Shaped as
// a NIP-44 v2 payload (version byte 2, a 32-byte nonce, at least 99 bytes)
// because the writers refuse anything else before signing (2026-12-12).
const seal = (text) => {
  const body = Buffer.from(JSON.stringify(text), 'utf8')
  return Buffer.concat([Buffer.from([2]), Buffer.alloc(32), body, Buffer.alloc(Math.max(0, 66 - body.length), 0x20)]).toString('base64')
}
const encrypt = async (text) => seal(text)
const decrypt = async (ct) => {
  if (typeof ct !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(ct)) throw new Error('not ours')
  const b = Buffer.from(ct, 'base64')
  if (b[0] !== 2 || b.length < 99) throw new Error('not ours')
  return JSON.parse(b.subarray(33).toString('utf8'))
}

// ---- a fake localStorage
const makeStore = () => {
  const m = new Map()
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), dump: () => Object.fromEntries(m) }
}

// ---- scripted relays. Each holds events by kind, answers REQs, and OKs
// EVENTs (or refuses, or hangs, per its mode).
class FakeRelay {
  constructor(opts = {}) { this.held = new Map(); this.published = []; this.received = []; this.mode = opts.mode ?? 'ok'; this.reject = opts.reject ?? null; this.okDelay = opts.okDelay ?? 0 }
  hold(ev) { this.held.set(ev.kind, ev) }
  socket() {
    const relay = this
    const h = {}
    const ws = {
      closed: false,
      addEventListener(k, fn) { (h[k] ??= []).push(fn) },
      emit(k, arg) { for (const fn of h[k] ?? []) fn(arg) },
      send(s) {
        const msg = JSON.parse(s)
        if (msg[0] === 'REQ') {
          if (relay.mode === 'hang') return
          const sub = msg[1]; const filter = msg[2]
          for (const kind of filter.kinds ?? []) {
            const ev = relay.held.get(kind)
            if (ev && (filter.authors ?? []).includes(ev.pubkey)) queue(() => ws.emit('message', { data: JSON.stringify(['EVENT', sub, ev]) }))
          }
          // 'events-then-hang': sends what it holds, never EOSE (reached, not answered).
          if (relay.mode !== 'events-then-hang') queue(() => ws.emit('message', { data: JSON.stringify(['EOSE', sub]) }))
        } else if (msg[0] === 'EVENT') {
          const ev = msg[1]
          relay.received.push(s)
          if (relay.mode === 'hang-publish') return
          if (relay.reject) { queue(() => ws.emit('message', { data: JSON.stringify(['OK', ev.id, false, relay.reject]) })); return }
          relay.published.push(ev)
          const cur = relay.held.get(ev.kind)
          // NIP-01 for a replaceable event: newer wins, a tie to the lower id.
          if (!cur || ev.created_at > cur.created_at || (ev.created_at === cur.created_at && ev.id < cur.id)) relay.held.set(ev.kind, ev)
          setTimeout(() => { if (!ws.closed) ws.emit('message', { data: JSON.stringify(['OK', ev.id, true, '']) }) }, relay.okDelay)
        }
      },
      close() { this.closed = true },
    }
    const queue = (fn) => setTimeout(() => { if (!ws.closed) fn() }, 0)
    if (this.mode === 'unreachable') setTimeout(() => { ws.emit('error', {}); ws.emit('close', {}) }, 0)
    else setTimeout(() => ws.emit('open', {}), 0)
    return ws
  }
}
const world = (relays) => ({
  relays,
  connect: (url) => { const r = relays[url]; if (!r) throw new Error('no relay ' + url); return r.socket() },
})

const FEED = 'podcast:guid:aaaaaaaa-0000-0000-0000-000000000001'
const FEED2 = 'podcast:guid:bbbbbbbb-0000-0000-0000-000000000002'
const ITEM = 'podcast:item:guid:aaaaaaaa-1111-0000-0000-000000000001'
const ARTIST = 'podcast:publisher:guid:cccccccc-0000-0000-0000-000000000003'
const addFeed = (id = FEED) => ({ op: 'add', kind: 'feed', id, medium: 'podcast' })
const removeFeed = (id = FEED) => ({ op: 'remove', kind: 'feed', id })
const iTags = (ev) => ev.tags.filter((t) => t[0] === 'i')
const list = (tags, content = '', created_at = 1000) => finalizeEvent({ kind: 10333, created_at, tags, content }, sk)

let clock = 5000
const now = () => clock * 1000
const deps = (w, store, extra = {}) => ({
  pubkey: pk, sign, canDecrypt: true, decrypt, encrypt, store,
  connect: w.connect, verify: verifyEvent, now,
  readRelays: ['wss://a', 'wss://b'], publishRelays: ['wss://a', 'wss://b'],
  readTimeoutMs: 80, publishTimeoutMs: 80,
  ...extra,
})
const twoRelays = () => world({ 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay() })

// ---- refusals that need no relay
await check('signed out publishes nothing', async () => {
  assert.equal((await S.syncFavorites(addFeed(), { pubkey: null })).status, 'signed-out')
})
await check('a change naming the wrong kind of identifier is refused', async () => {
  const w = twoRelays()
  assert.equal((await S.syncFavorites({ op: 'add', kind: 'feed', id: ITEM }, deps(w, makeStore()))).status, 'bad-change')
  assert.equal((await S.syncFavorites({ op: 'add', kind: 'item', feedId: FEED, itemId: FEED }, deps(w, makeStore()))).status, 'bad-change')
  assert.equal((await S.syncFavorites({ op: 'nope', kind: 'feed', id: FEED }, deps(w, makeStore()))).status, 'bad-change')
})
await check('an item favorite publishes the three-element entry, feed first, with its k tag (the gate lifted 2026-10-03)', async () => {
  const w = twoRelays()
  const r = await S.syncFavorites({ op: 'add', kind: 'item', feedId: FEED, itemId: ITEM, medium: 'podcast' }, deps(w, makeStore()))
  assert.equal(r.status, 'published')
  assert.deepEqual(iTags(r.event), [['i', FEED, ITEM]], 'one tag, the pair; no feed entry written for a feed the member did not favorite')
  assert.ok(r.event.tags.some((t) => t[0] === 'k' && t[1] === 'podcast:item:guid'), 'the kind is the LAST identifier\'s')
  assert.equal(w.relays['wss://a'].published.length, 1)
})

// ---- the read gate
await check('a degraded read publishes nothing and records nothing', async () => {
  const w = world({ 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay({ mode: 'hang' }) })
  const store = makeStore()
  const r = await S.syncFavorites(addFeed(), deps(w, store))
  assert.equal(r.status, 'degraded')
  assert.equal(w.relays['wss://a'].published.length, 0)
  assert.deepEqual(store.dump(), {})
})

// ---- the first favorite
await check('first favorite on an empty untagged list with no stored choice: public by rule, no visibility tag, no question (spec #47, vector 16)', async () => {
  const w = twoRelays()
  const store = makeStore()
  const r = await S.syncFavorites(addFeed(), deps(w, store))
  assert.equal(r.status, 'published')
  assert.deepEqual(iTags(r.event), [['i', FEED]])
  assert.ok(!r.event.tags.some((t) => t[0] === 'visibility'), 'the default is a behaviour, not a declaration')
  assert.equal(r.event.content, '')
  assert.equal(S.loadMode(store, pk), null, 'no choice is stored for the member either')
})

await check('a list holding entries that cannot say which half it lives in (no tag, both halves) asks, publishes nothing', async () => {
  const w = twoRelays()
  const both = list([['alt', 'PC 2.0 Favorites'], ['medium', 'podcast'], ['i', FEED2], ['k', 'podcast:guid']], await encrypt(JSON.stringify([['medium', 'podcast'], ['i', ARTIST]])))
  w.relays['wss://a'].hold(both); w.relays['wss://b'].hold(both)
  const r = await S.syncFavorites(addFeed(), deps(w, makeStore()))
  assert.equal(r.status, 'needs-mode')
  assert.equal(w.relays['wss://a'].published.length, 0)
})

await check('first favorite, Public chosen: one feed tag, the visibility tag, a k tag, landed on both relays, baseline recorded', async () => {
  const w = twoRelays()
  const store = makeStore()
  const r = await S.syncFavorites(addFeed(), deps(w, store, { mode: 'public', userChose: true }))
  assert.equal(r.status, 'published')
  const ev = r.event
  assert.equal(verifyEvent(ev), true)
  assert.equal(ev.pubkey, pk)
  assert.equal(ev.kind, 10333)
  assert.deepEqual(ev.tags[0], ['alt', 'PC 2.0 Favorites'])
  assert.ok(ev.tags.some((t) => t[0] === 'visibility' && t[1] === 'public'))
  assert.deepEqual(iTags(ev), [['i', FEED]])
  assert.ok(ev.tags.some((t) => t[0] === 'k' && t[1] === 'podcast:guid'))
  assert.equal(ev.content, '')
  assert.equal(w.relays['wss://a'].published.length, 1)
  assert.equal(w.relays['wss://b'].published.length, 1)
  assert.deepEqual(S.loadBaseline(store, pk), { public: [FEED], private: [] })
  assert.deepEqual(r.relays.map((x) => x.status), ['ok', 'ok'])
})

await check('the same favorite again is unchanged: no publish, baseline kept', async () => {
  const w = twoRelays()
  const store = makeStore()
  await S.syncFavorites(addFeed(), deps(w, store, { mode: 'public', userChose: true }))
  clock += 10
  const r = await S.syncFavorites(addFeed(), deps(w, store, { mode: 'public' }))
  assert.equal(r.status, 'unchanged')
  assert.equal(w.relays['wss://a'].published.length, 1)
  assert.deepEqual(S.loadBaseline(store, pk), { public: [FEED], private: [] })
})

await check('toggle off: the feed leaves the list and the baseline', async () => {
  const w = twoRelays()
  const store = makeStore()
  await S.syncFavorites(addFeed(), deps(w, store, { mode: 'public', userChose: true }))
  clock += 10
  const r = await S.syncFavorites(removeFeed(), deps(w, store, { mode: 'public' }))
  assert.equal(r.status, 'published')
  assert.deepEqual(iTags(r.event), [])
  assert.deepEqual(S.loadBaseline(store, pk), { public: [], private: [] })
})

// ---- adopting another app's list
await check('unfavoriting an entry another app wrote sticks on FIRST contact (hydrate records the claim)', async () => {
  const w = twoRelays()
  const foreign = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['medium', 'podcast'], ['i', FEED], ['i', FEED2], ['k', 'podcast:guid']])
  w.relays['wss://a'].hold(foreign); w.relays['wss://b'].hold(foreign)
  const store = makeStore()
  const r = await S.syncFavorites(removeFeed(FEED2), deps(w, store))
  assert.equal(r.status, 'published')
  assert.deepEqual(iTags(r.event), [['i', FEED]], 'FEED2 gone, FEED carried')
  assert.deepEqual(S.loadBaseline(store, pk), { public: [FEED], private: [] })
  assert.equal(r.mode, 'public', 'the list said which half; no choice was needed')
})

await check('adding to another app\'s list keeps everything it holds, artists included, in band order', async () => {
  const w = twoRelays()
  const foreign = list([
    ['alt', 'PC 2.0 Favorites'], ['visibility', 'public'],
    ['medium', 'music'], ['i', ARTIST], ['i', FEED2],
    ['k', 'podcast:guid'], ['k', 'podcast:publisher:guid'],
  ])
  w.relays['wss://a'].hold(foreign); w.relays['wss://b'].hold(foreign)
  const r = await S.syncFavorites({ op: 'add', kind: 'feed', id: FEED, medium: 'music' }, deps(w, makeStore()))
  assert.equal(r.status, 'published')
  assert.deepEqual(iTags(r.event), [['i', ARTIST], ['i', FEED2], ['i', FEED]])
  assert.ok(r.event.tags.some((t) => t[0] === 'k' && t[1] === 'podcast:publisher:guid'), 'the artist kind survives in k')
})

await check('a list holding a legacy two-element item is rewritten on the next publish (vector 27; the gate that refused this lifted 2026-10-03)', async () => {
  const w = twoRelays()
  const legacy = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['medium', 'podcast'], ['i', FEED2], ['i', ITEM], ['k', 'podcast:guid'], ['k', 'podcast:item:guid']])
  w.relays['wss://a'].hold(legacy); w.relays['wss://b'].hold(legacy)
  const r = await S.syncFavorites(addFeed(), deps(w, makeStore()))
  assert.equal(r.status, 'published')
  assert.deepEqual(iTags(r.event), [['i', FEED2], ['i', FEED], ['i', FEED2, ITEM]], 'the legacy item is rewritten with its feed, in band 3')
})

// ---- the item-first item tag (spec PR #59): READ and CARRIED, never written.
// `['i', 'podcast:item:guid:X', <URL hint or ''>, 'podcast:guid:F']` is item X
// of feed F, filed under F (its OWN feed), never under the feed entry above it.
// This site keeps writing the feed-first form, and carries an item-first tag
// byte for byte; it never converts one back.
const ALBUM = 'podcast:guid:dddddddd-0000-0000-0000-000000000004'
const SHOW = 'podcast:guid:eeeeeeee-0000-0000-0000-000000000005'
const EP = 'podcast:item:guid:eeeeeeee-1111-0000-0000-000000000005'
const EP_FIRST = ['i', EP, '', SHOW]
const EP_HINTED = ['i', EP, 'https://example.com/ep/5', SHOW]
const holdBoth = (w, ev) => { for (const r of Object.values(w.relays)) r.hold(ev) }
const itemFirstList = (extra = [], content = '', created_at = 1000) => list([
  ['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['medium', 'music'], ['i', ALBUM], EP_FIRST, ...extra,
  ['k', 'podcast:guid'], ['k', 'podcast:item:guid'],
], content, created_at)

await check('item-first: read under its OWN show, never the album above it', async () => {
  const w = twoRelays()
  holdBoth(w, itemFirstList())
  const r = await S.fetchFavorites(pk, deps(w, makeStore()))
  assert.equal(r.trusted, true)
  const ep = r.entries.find((e) => e.id === EP)
  assert.ok(ep, 'the episode is an entry')
  assert.equal(ep.kind, 'podcast:item:guid')
  assert.equal(ep.feed, M.feedGuidOf(SHOW), 'the feed is position 3, not the album above')
  assert.notEqual(ep.feed, M.feedGuidOf(ALBUM))
  const groups = S.adoptLocal(M.parseTags(itemFirstList().tags))
  assert.deepEqual(groups.find((g) => g.id === SHOW)?.items, [EP])
  assert.deepEqual(groups.find((g) => g.id === ALBUM)?.items, [])
})
await check('item-first: a new favorite beside it is written feed-first, and the item-first tag goes back byte for byte', async () => {
  const w = twoRelays()
  holdBoth(w, itemFirstList())
  const r = await S.syncFavorites({ op: 'add', kind: 'item', feedId: FEED, itemId: ITEM, medium: 'podcast' }, deps(w, makeStore()))
  assert.equal(r.status, 'published', JSON.stringify(r).slice(0, 200))
  assert.ok(iTags(r.event).some((t) => JSON.stringify(t) === JSON.stringify(EP_FIRST)), 'the item-first tag, as read')
  assert.ok(iTags(r.event).some((t) => JSON.stringify(t) === JSON.stringify(['i', FEED, ITEM])), 'the new one feed-first')
  assert.equal(iTags(r.event).filter((t) => t[1] === EP || t[2] === EP).length, 1, 'no feed-first twin of the item-first entry')
  assert.ok(!iTags(r.event).some((t) => t[1] === ITEM), 'this site originates no item-first tag')
})
await check('item-first: a URL hint at position 2 is carried too', async () => {
  const w = twoRelays()
  const ev = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['medium', 'podcast'], EP_HINTED, ['k', 'podcast:item:guid']])
  holdBoth(w, ev)
  const r = await S.syncFavorites(addFeed(), deps(w, makeStore()))
  assert.equal(r.status, 'published')
  assert.ok(iTags(r.event).some((t) => JSON.stringify(t) === JSON.stringify(EP_HINTED)))
})
await check('item-first: favoriting the same episode again changes nothing; unfavoriting it removes the tag', async () => {
  const w = twoRelays()
  holdBoth(w, itemFirstList())
  const again = await S.syncFavorites({ op: 'add', kind: 'item', feedId: SHOW, itemId: EP, medium: 'podcast' }, deps(w, makeStore()))
  assert.notEqual(again.status, 'published', 'already on the list: nothing to publish')
  assert.equal(w.relays['wss://a'].published.length, 0)
  const off = await S.syncFavorites({ op: 'remove', kind: 'item', feedId: SHOW, itemId: EP }, deps(w, makeStore()))
  assert.equal(off.status, 'published', JSON.stringify(off).slice(0, 200))
  assert.deepEqual(iTags(off.event), [['i', ALBUM]], 'the episode is gone, the album stays')
})
await check('item-first: unfavoriting the ALBUM above it keeps the episode (it was never the album\'s)', async () => {
  const w = twoRelays()
  holdBoth(w, itemFirstList())
  const r = await S.syncFavorites(removeFeed(ALBUM), deps(w, makeStore()))
  assert.equal(r.status, 'published', JSON.stringify(r).slice(0, 200))
  assert.deepEqual(iTags(r.event), [EP_FIRST])
})
await check('item-first: both forms of one item on the list stay one favorite; nothing is converted', async () => {
  const w = twoRelays()
  holdBoth(w, itemFirstList([['i', SHOW, EP]]))
  const p = M.parseTags(itemFirstList([['i', SHOW, EP]]).tags)
  assert.equal(new Set(p.entries.filter((e) => e.id === EP).map((e) => e.key)).size, 1, 'one key for both forms')
  const r = await S.syncFavorites(addFeed(), deps(w, makeStore()))
  assert.equal(r.status, 'published')
  assert.ok(iTags(r.event).some((t) => JSON.stringify(t) === JSON.stringify(EP_FIRST)), 'the item-first tag is still there')
})
await check('item-first: both forms of one item, feed-first FIRST, stay one favorite; the item-first twin is not dropped', async () => {
  const w = twoRelays()
  const ev = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['medium', 'music'], ['i', ALBUM], ['i', SHOW, EP], EP_FIRST, ['k', 'podcast:guid'], ['k', 'podcast:item:guid']])
  holdBoth(w, ev)
  const r = await S.syncFavorites(addFeed(), deps(w, makeStore()))
  assert.equal(r.status, 'published', JSON.stringify(r).slice(0, 200))
  assert.ok(iTags(r.event).some((t) => JSON.stringify(t) === JSON.stringify(EP_FIRST)), JSON.stringify(iTags(r.event)))
  assert.ok(iTags(r.event).some((t) => JSON.stringify(t) === JSON.stringify(['i', SHOW, EP])), 'the feed-first twin is carried too')
})
await check('item-first: going public from private moves the tag whole', async () => {
  const w = twoRelays()
  const inside = M.encodePlaintext([['medium', 'music'], ['i', ALBUM], EP_FIRST])
  holdBoth(w, list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private']], await encrypt(inside)))
  const r = await S.syncFavorites(addFeed(), deps(w, makeStore(), { mode: 'public', userChose: true }))
  assert.equal(r.status, 'published', JSON.stringify(r).slice(0, 200))
  assert.ok(iTags(r.event).some((t) => JSON.stringify(t) === JSON.stringify(EP_FIRST)), JSON.stringify(iTags(r.event)))
  assert.ok(!iTags(r.event).some((t) => t[1] === SHOW && t[2] === EP), 'no feed-first copy')
})
await check('item-first in the PRIVATE half: carried byte for byte through decrypt and re-encrypt', async () => {
  const w = twoRelays()
  const inside = M.encodePlaintext([['medium', 'music'], ['i', ALBUM], EP_FIRST])
  const ev = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private']], await encrypt(inside))
  holdBoth(w, ev)
  const r = await S.syncFavorites(addFeed(), deps(w, makeStore()))
  assert.equal(r.status, 'published', JSON.stringify(r).slice(0, 200))
  assert.deepEqual(iTags(r.event), [], 'nothing disclosed into the public half')
  const after = M.decodePlaintext(await decrypt(r.event.content)).filter((t) => t[0] === 'i')
  assert.ok(after.some((t) => JSON.stringify(t) === JSON.stringify(EP_FIRST)), JSON.stringify(after))
})
await check('item-first: going private moves the tag whole, not re-written feed-first', async () => {
  const w = twoRelays()
  holdBoth(w, itemFirstList())
  const r = await S.syncFavorites(addFeed(), deps(w, makeStore(), { mode: 'private', userChose: true }))
  assert.equal(r.status, 'published', JSON.stringify(r).slice(0, 200))
  assert.deepEqual(iTags(r.event), [])
  const after = M.decodePlaintext(await decrypt(r.event.content)).filter((t) => t[0] === 'i')
  assert.ok(after.some((t) => JSON.stringify(t) === JSON.stringify(EP_FIRST)), JSON.stringify(after))
  assert.ok(!after.some((t) => t[1] === SHOW && t[2] === EP), 'no feed-first copy')
})
await check('item-first: a feed guid in upper case on the list is the same favorite (keyOfChange compares as the merge does)', async () => {
  const w = twoRelays()
  const UP = 'podcast:guid:AAAAAAAA-0000-0000-0000-000000000001'
  holdBoth(w, list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['medium', 'podcast'], ['i', UP], ['k', 'podcast:guid']]))
  assert.equal(S.keyOfChange(addFeed(UP)), S.keyOfChange(addFeed(FEED)))
  const r = await S.syncFavorites(removeFeed(FEED), deps(w, makeStore()))
  assert.equal(r.status, 'published', JSON.stringify(r).slice(0, 200))
  assert.deepEqual(iTags(r.event), [], 'the upper-case tag is the favorite the member removed')
})

// ---- the private half
await check('Private chosen: the entry goes into content through the codec, the public half stays empty', async () => {
  const w = twoRelays()
  const store = makeStore()
  const r = await S.syncFavorites(addFeed(), deps(w, store, { mode: 'private', userChose: true }))
  assert.equal(r.status, 'published')
  assert.deepEqual(iTags(r.event), [])
  assert.ok(r.event.tags.some((t) => t[0] === 'visibility' && t[1] === 'private'))
  assert.ok(S.isNip44Payload(r.event.content), 'sealed by the codec, in the shape of NIP-44')
  assert.equal('privatePlaintext' in r.event, false, 'nothing of the plan leaks onto the event')
  const inside = M.decodePlaintext(await decrypt(r.event.content))
  assert.deepEqual(inside.filter((t) => t[0] === 'i'), [['i', FEED]])
  assert.deepEqual(S.loadBaseline(store, pk), { public: [], private: [FEED] })
  // and it reads back for the owner, and stays opaque to everyone else
  const own = await S.fetchFavorites(pk, deps(w, store))
  assert.equal(own.trusted, true)
  assert.deepEqual(own.entries.map((e) => [e.id, e.half]), [[FEED, 'private']])
  const other = await S.fetchFavorites(pk, deps(w, store, { decrypt: null, canDecrypt: false }))
  assert.equal(other.readPrivate, null)
  assert.deepEqual(other.entries, [])
  assert.equal(other.parsedPrivate, null)
})

await check('unfavoriting a PRIVATE entry another app wrote sticks on first contact too', async () => {
  const w = twoRelays()
  const inside = M.encodePlaintext([['medium', 'podcast'], ['i', FEED], ['i', FEED2]])
  const foreign = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private'], ['k', 'podcast:guid']], await encrypt(inside))
  w.relays['wss://a'].hold(foreign); w.relays['wss://b'].hold(foreign)
  const store = makeStore()
  const r = await S.syncFavorites(removeFeed(FEED2), deps(w, store))
  assert.equal(r.status, 'published', JSON.stringify(r))
  assert.deepEqual(iTags(r.event), [], 'nothing disclosed into the public half')
  const after = M.decodePlaintext(await decrypt(r.event.content)).filter((t) => t[0] === 'i')
  assert.deepEqual(after, [['i', FEED]])
  assert.deepEqual(S.loadBaseline(store, pk), { public: [], private: [FEED] })
})

await check('a signer without NIP-44 cannot write the private half, and says so', async () => {
  const w = twoRelays()
  const r = await S.syncFavorites(addFeed(), deps(w, makeStore(), { mode: 'private', userChose: true, encrypt: null, decrypt: null, canDecrypt: false }))
  assert.equal(r.status, 'no-nip44')
  assert.equal(w.relays['wss://a'].published.length, 0)
})

await check('an opaque private half is carried byte for byte by a signer that cannot open it; an add beside it is refused (review round 3)', async () => {
  const w = twoRelays()
  const OPAQUE = 'AkQBsomeone-elses-nip44-bytes'
  const foreign = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['medium', 'podcast'], ['i', FEED2], ['i', FEED], ['k', 'podcast:guid']], OPAQUE)
  w.relays['wss://a'].hold(foreign); w.relays['wss://b'].hold(foreign)
  const blind = { encrypt: null, decrypt: null, canDecrypt: false }
  // The add could be an entry the unopened half already holds; written
  // public, it would disclose it. The hearts refuse this already.
  assert.equal((await S.syncFavorites(addFeed('podcast:guid:dddddddd-0000-0000-0000-000000000004'), deps(w, makeStore(), blind))).status, 'private-unread')
  const r = await S.syncFavorites(removeFeed(FEED), deps(w, makeStore(), blind))
  assert.equal(r.status, 'published')
  assert.equal(r.event.content, OPAQUE)
  assert.deepEqual(iTags(r.event), [['i', FEED2]])
})

// ---- landing
await check('no relay accepts: not-landed, and the baseline is NOT recorded', async () => {
  const w = world({ 'wss://a': new FakeRelay({ reject: 'blocked: no' }), 'wss://b': new FakeRelay({ mode: 'hang-publish' }) })
  const store = makeStore()
  const r = await S.syncFavorites(addFeed(), deps(w, store, { mode: 'public', userChose: true }))
  assert.equal(r.status, 'not-landed')
  assert.deepEqual(r.relays.map((x) => x.status).sort(), ['rejected', 'timeout'])
  assert.equal(r.relays.find((x) => x.status === 'rejected').reason, 'blocked: no')
  assert.deepEqual(S.loadBaseline(store, pk), { public: [], private: [] })
})

await check('one relay accepting is enough to land, and the refusal is reported beside it', async () => {
  const w = world({ 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay({ reject: 'kinds not supported' }) })
  const store = makeStore()
  const r = await S.syncFavorites(addFeed(), deps(w, store, { mode: 'public', userChose: true }))
  assert.equal(r.status, 'published')
  assert.deepEqual(S.loadBaseline(store, pk), { public: [FEED], private: [] })
})

await check('the member\'s NIP-65 write relays are read and published to as well', async () => {
  const mine = new FakeRelay()
  const w = world({ 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay(), 'wss://mine': mine })
  const relayList = finalizeEvent({ kind: 10002, created_at: 1, tags: [['r', 'wss://mine'], ['r', 'wss://read-only.example', 'read']], content: '' }, sk)
  w.relays['wss://a'].hold(relayList); w.relays['wss://b'].hold(relayList)
  const r = await S.syncFavorites(addFeed(), deps(w, makeStore(), { mode: 'public', userChose: true }))
  assert.equal(r.status, 'published')
  assert.equal(mine.published.length, 1, 'published to the member\'s own write relay')
  assert.ok(!r.relays.some((x) => x.url === 'wss://read-only.example'), 'a read-only relay is not a publish target')
})

await check('an event the signer returns under another key is refused before it is sent', async () => {
  const w = twoRelays()
  const otherSk = generateSecretKey()
  const r = await S.syncFavorites(addFeed(), deps(w, makeStore(), { mode: 'public', userChose: true, sign: async (t) => finalizeEvent({ ...t }, otherSk) }))
  assert.equal(r.status, 'sign-failed')
  assert.equal(w.relays['wss://a'].published.length, 0)
})

// ---- protecting the list (2026-12-05): the copy, the shrink check, the
// pre-sign check, restore, the timestamp. See the header of favorites-sync.js.
// The Coordinator's first review found the restore path passing only because
// these stores had no baseline; the cases marked [review] reproduce what it
// found, with the baseline a real browser has.
const fid = (n) => `podcast:guid:00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const feedsList = (ns, created_at, extra = []) => list([
  ['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['medium', 'podcast'],
  ...ns.map((n) => ['i', fid(n)]), ...extra, ['k', 'podcast:guid'],
], '', created_at)
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i)
const lastOf = (t) => t[t.length - 1]
const idsOf = (ev) => iTags(ev).map(lastOf)
const copyOf = (store) => S.loadCopy(store, pk, verifyEvent)
const hold = (w, ev) => { for (const r of Object.values(w.relays)) r.hold(ev) }
// What a real browser has after using the site on a list: the copy AND the
// baseline, from one ordinary cycle over it.
const visit = async (w, store, extra = {}) => {
  const r = await S.syncFavorites(null, deps(w, store, extra))
  assert.ok(['unchanged', 'published'].includes(r.status), JSON.stringify(r).slice(0, 200))
  return r
}

// A merge module that breaks in a chosen way, under the SHIPPED writer: the
// defects the pre-sign checks exist for.
const brokenWriter = async (body) => {
  const BROKEN = dataUrl(`export * from '${MERGE_URL}'\nimport { plan as realPlan } from '${MERGE_URL}'\nexport function plan(a) { const r = realPlan(a); if (r.publish) { ${body} } return r }\n`)
  return import(dataUrl(
    syncSrc
      .replace(/from '\/assets\/js\/favorites-read\.js[^']*'/, `from '${READ_URL}'`)
      .replace(/from '\/assets\/js\/favorites-merge\.js[^']*'/, `from '${BROKEN}'`),
  ))
}
await check('the browser\'s copy is a floor: relays holding an OLDER list cannot take a heart backwards', async () => {
  const w = twoRelays()
  const store = makeStore()
  hold(w, feedsList(range(1, 3), 1000))
  const mine = feedsList(range(1, 6), 2000)
  S.saveCopy(store, pk, mine, 6)
  const r = await S.syncFavorites(addFeed(fid(7)), deps(w, store))
  assert.equal(r.status, 'published', JSON.stringify(r))
  assert.deepEqual(idsOf(r.event).sort(), range(1, 7).map(fid).sort(), 'built on the copy\'s six, not the relays\' three')
  assert.ok(r.event.created_at > mine.created_at)
  assert.equal(copyOf(store).event.id, r.event.id, 'the copy follows the publish')
  assert.equal(copyOf(store).total, 7, 'with its count')
})

await check('"no list" is not believed while the copy holds one: a heart publishes the copy plus the heart', async () => {
  const w = twoRelays()
  const store = makeStore()
  S.saveCopy(store, pk, feedsList(range(1, 40), 2000))
  const r = await S.syncFavorites(addFeed(fid(41)), deps(w, store))
  assert.equal(r.status, 'published')
  assert.equal(iTags(r.event).length, 41, 'never a one-entry list over forty')
})

await check('a tampered copy is no copy; a copy saved before counts were kept still loads', async () => {
  const store = makeStore()
  const ev = feedsList(range(1, 5), 2000)
  store.setItem('ob-fav-copy:' + pk, JSON.stringify({ event: { ...ev, tags: ev.tags.slice(0, 4) }, total: 5 }))
  assert.equal(copyOf(store), null)
  store.setItem('ob-fav-copy:' + pk, '{not json')
  assert.equal(copyOf(store), null)
  store.setItem('ob-fav-copy:' + pk, JSON.stringify(ev))
  assert.deepEqual(copyOf(store), { event: ev, total: null })
})

await check('shrunk: a newer list with most of the copy gone publishes nothing and leaves the copy where it was', async () => {
  const w = twoRelays()
  const store = makeStore()
  const before = feedsList(range(1, 81), 1000)
  hold(w, before)
  await visit(w, store)
  assert.equal(copyOf(store).event.id, before.id)
  const wiped = feedsList([1, 2], 2000)
  hold(w, wiped)
  const r = await S.syncFavorites(addFeed(fid(90)), deps(w, store))
  assert.equal(r.status, 'shrunk')
  assert.deepEqual({ from: r.shrunk.from, to: r.shrunk.to, whole: r.shrunk.whole, fromAt: r.shrunk.fromAt, at: r.shrunk.at }, { from: 81, to: 2, whole: true, fromAt: 1000, at: 2000 })
  assert.equal(r.shrunk.reference.id, before.id)
  assert.equal(r.shrunk.current.id, wiped.id)
  assert.equal(w.relays['wss://a'].published.length, 0)
  assert.equal(copyOf(store).event.id, before.id, 'the copy stays the version to restore')
  const f = await S.fetchFavorites(pk, deps(w, store))
  assert.equal(f.trusted, true)
  assert.equal(f.shrunk.from, 81, 'the page-load read reports it too, for the card')
  assert.equal(f.entries.length, 2, 'and paints what the relays hold')
})

await check('shrunk on a browser with no copy: a stale relay\'s older version is the reference', async () => {
  const before = feedsList(range(1, 20), 1000)
  const wiped = feedsList([1], 2000)
  const w = twoRelays()
  w.relays['wss://a'].hold(before); w.relays['wss://b'].hold(wiped)
  const store = makeStore()
  const r = await S.syncFavorites(addFeed(fid(30)), deps(w, store))
  assert.equal(r.status, 'shrunk')
  assert.equal(r.shrunk.from, 20)
  assert.equal(copyOf(store), null, 'no copy is taken from a shrunk read')
})

await check('not a shrink: two gone, or under half, moves the copy along and publishes', async () => {
  for (const [from, to] of [[range(1, 10), range(1, 8)], [range(1, 10), range(1, 6)]]) {
    const w = twoRelays()
    const store = makeStore()
    hold(w, feedsList(from, 1000))
    await visit(w, store)
    hold(w, feedsList(to, 2000))
    const r = await S.syncFavorites(addFeed(fid(50)), deps(w, store))
    assert.equal(r.status, 'published', `${from.length} → ${to.length}`)
    assert.equal(iTags(r.event).length, to.length + 1)
  }
  assert.equal(S.isShrink(10, 4), true, 'six gone of ten')
  assert.equal(S.isShrink(10, 7), false, 'three gone of ten is under half')
  assert.equal(S.isShrink(10, 5), false, 'exactly half is not more than half')
  assert.equal(S.isShrink(4, 1), true)
  assert.equal(S.isShrink(2, 0), false, 'fewer than three gone')
  assert.equal(S.isShrink(null, 1), false, 'an uncountable side compares nothing')
})

await check('keep: the member keeps that shorter list (by its id), the heart goes on it, and the card does not return', async () => {
  const w = twoRelays()
  const store = makeStore()
  hold(w, feedsList(range(1, 81), 1000))
  await visit(w, store)
  const wiped = feedsList([1, 2], 2000)
  hold(w, wiped)
  const kept = await S.syncFavorites(addFeed(fid(90)), deps(w, store, { keep: { id: 'some-other-id', kind: 'shrunk', from: 1e6 } }))
  assert.equal(kept.status, 'shrunk', 'keep names one list and no other')
  // The card's own `from`, as the page passes it (round 7: a drift between
  // the card's count and the recomputed one would loop every member).
  const r = await S.syncFavorites(addFeed(fid(90)), deps(w, store, { keep: { id: wiped.id, kind: 'shrunk', from: kept.shrunk.from } }))
  assert.equal(r.status, 'published')
  assert.deepEqual(idsOf(r.event).sort(), [1, 2, 90].map(fid).sort())
  clock += 10
  const next = await S.syncFavorites(addFeed(fid(91)), deps(w, store))
  assert.equal(next.status, 'published', 'the kept list is the copy now')
})

await check('[review] keep works with storage blocked: the id travels in deps, not in the copy', async () => {
  const w = twoRelays()
  const blocked = { getItem: () => null, setItem: () => { throw new Error('blocked') }, removeItem: () => {} }
  w.relays['wss://a'].hold(feedsList(range(1, 20), 1000))
  const wiped = feedsList([1], 2000)
  w.relays['wss://b'].hold(wiped)
  const shr = await S.syncFavorites(addFeed(fid(30)), deps(w, blocked))
  assert.equal(shr.status, 'shrunk')
  assert.equal((await S.syncFavorites(addFeed(fid(30)), deps(w, blocked, { keep: { id: wiped.id, kind: 'shrunk', from: shr.shrunk.from } }))).status, 'published')
})

await check('[review 2] a private half that changed and cannot be opened is uncheckable: nothing published, the copy stays', async () => {
  const w = twoRelays()
  const store = makeStore()
  hold(w, feedsList(range(1, 8), 1000))
  await visit(w, store)
  hold(w, list([['alt', 'PC 2.0 Favorites'], ['i', fid(1)], ['i', fid(2)]], 'OPAQUE-not-ours', 2000))
  const r = await S.syncFavorites(addFeed(fid(9)), deps(w, store))
  assert.equal(r.status, 'uncheckable')
  assert.equal(w.relays['wss://a'].published.length, 0)
  assert.equal(copyOf(store).total, 8, 'the fuller copy stays')
})

await check('[review 2] the same private bytes compare by the public halves, and a publish carrying them saves the copy uncounted', async () => {
  const w = twoRelays()
  const store = makeStore()
  const opaque = 'OPAQUE-not-ours'
  const v1 = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ...range(1, 4).map((n) => ['i', fid(n)])], opaque, 1000)
  hold(w, v1)
  const r = await S.syncFavorites(removeFeed(fid(4)), deps(w, store))
  assert.equal(r.status, 'published')
  assert.equal(r.event.content, opaque, 'carried')
  assert.equal(copyOf(store).event.id, r.event.id)
  assert.equal(copyOf(store).total, null, 'a carried half nobody opened is not counted as empty (Q2)')
})

await check('[review 2] Q2: after a carried-half publish, a wipe is uncheckable without the key and shrunk with it', async () => {
  const w = twoRelays()
  const store = makeStore()
  const secret = await encrypt(M.encodePlaintext([['medium', 'podcast'], ...range(10, 90).map((n) => ['i', fid(n)])]))
  hold(w, list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ...range(1, 4).map((n) => ['i', fid(n)])], secret, 1000))
  const blind = { decrypt: null, canDecrypt: false, encrypt: null }
  const first = await S.syncFavorites(removeFeed(fid(4)), deps(w, store, blind))
  assert.equal(first.status, 'published', JSON.stringify(first).slice(0, 160))
  assert.equal(copyOf(store).total, null)
  clock += 10
  hold(w, feedsList([1, 2], clock - 5)) // newer than the publish above
  const blindR = await S.syncFavorites(addFeed(fid(5)), deps(w, store, blind))
  assert.equal(blindR.status, 'uncheckable', JSON.stringify(blindR).slice(0, 160))
  const seeing = await S.syncFavorites(addFeed(fid(5)), deps(w, store))
  assert.equal(seeing.status, 'shrunk')
  assert.deepEqual([seeing.shrunk.from, seeing.shrunk.to, seeing.shrunk.whole], [84, 2, true])
})

await check('[review 2] Q3: a private list wiped by a public one, older half unopenable: uncheckable, nothing published', async () => {
  const w = twoRelays()
  const secret = await encrypt(M.encodePlaintext([['medium', 'podcast'], ...range(1, 81).map((n) => ['i', fid(n)])]))
  w.relays['wss://a'].hold(list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private']], secret, 1000))
  w.relays['wss://b'].hold(feedsList([1, 2], 2000))
  for (const blind of [{ decrypt: null, canDecrypt: false }, { decrypt: async () => { throw new Error('rejected') } }]) {
    const r = await S.syncFavorites(addFeed(fid(3)), deps(w, makeStore(), blind))
    assert.equal(r.status, 'uncheckable', JSON.stringify(r).slice(0, 120))
  }
  assert.equal(w.relays['wss://a'].published.length + w.relays['wss://b'].published.length, 0)
})

await check('[review 2] the disclosure check is wired: a merge that moves a private entry public gets nothing signed', async () => {
  const SB = await brokenWriter(`r.publish.tags = [...r.publish.tags, ['i', '${fid(77)}']]`)
  const w = twoRelays()
  const secret = await encrypt(M.encodePlaintext([['medium', 'podcast'], ['i', fid(77)], ['i', fid(78)]]))
  hold(w, list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private']], secret, 1000))
  const r = await SB.syncFavorites(addFeed(fid(79)), deps(w, makeStore()))
  assert.equal(r.status, 'would-disclose')
  assert.equal(w.relays['wss://a'].published.length, 0)
})

await check('[review 2] Q6: a stale relay\'s drop between the copy and the wipe is not the version before; the copy is, and it never moves down', async () => {
  const w = world({ 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay(), 'wss://c': new FakeRelay() })
  const rel = { readRelays: ['wss://a', 'wss://b', 'wss://c'], publishRelays: ['wss://a', 'wss://b', 'wss://c'] }
  const store = makeStore()
  hold(w, feedsList(range(1, 81), 1000))
  await visit(w, store, rel)
  w.relays['wss://a'].hold(feedsList(range(1, 10), 2000))
  w.relays['wss://b'].hold(feedsList([1, 2], 3000)); w.relays['wss://c'].hold(feedsList([1, 2], 3000))
  const shr = await S.syncFavorites(null, deps(w, store, rel))
  assert.equal(shr.status, 'shrunk')
  assert.deepEqual([shr.shrunk.from, shr.shrunk.fromAt], [81, 1000], 'the copy, not the stale 10')
  assert.equal(shr.shrunk.reference.id, copyOf(store).event.id, 'the download offers the 81')
  assert.equal(copyOf(store).total, 81)
})

await check('[review 3] uncheckable has a way out: Keep that version, and the next press goes through', async () => {
  const w = twoRelays()
  const store = makeStore()
  const blind = { decrypt: null, canDecrypt: false, encrypt: null }
  hold(w, list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ...range(1, 4).map((n) => ['i', fid(n)])], 'SEALED-1', 1000))
  await visit(w, store, blind)
  // Any NIP-44 writer re-seals the same entries with a fresh nonce.
  const resealed = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ...range(1, 4).map((n) => ['i', fid(n)])], 'SEALED-2', 2000)
  hold(w, resealed)
  const r = await S.syncFavorites(removeFeed(fid(4)), deps(w, store, blind))
  assert.equal(r.status, 'uncheckable')
  assert.equal(r.uncheckable.current.id, resealed.id)
  const kept = await S.syncFavorites(removeFeed(fid(4)), deps(w, store, { ...blind, keep: { kind: 'uncheckable', id: resealed.id } }))
  assert.equal(kept.status, 'published')
  assert.equal(copyOf(store).event.id, kept.event.id, 'guard 1: the copy follows the member\'s own publish (round 6 reverted holding it)')
  clock += 10
  const next = await S.syncFavorites(removeFeed(fid(3)), deps(w, store, blind))
  assert.equal(next.status, 'published', 'then normal')
})
await check('[review 3] an import (a batch of adds) beside an unopened private half is refused, never written public', async () => {
  const w = twoRelays()
  hold(w, list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['i', fid(1)]], 'SEALED', 1000))
  const r = await S.syncFavorites([addFeed(fid(50)), addFeed(fid(51))], deps(w, makeStore(), { decrypt: null, canDecrypt: false }))
  assert.equal(r.status, 'private-unread')
  assert.equal(w.relays['wss://a'].published.length, 0)
})

await check('[review 3] a mode switch plan() cannot make is never reported as done', async () => {
  // C1: the half is not opened, so the list cannot move.
  const w = twoRelays()
  hold(w, list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['i', fid(1)]], 'SEALED', 1000))
  const c1 = await S.syncFavorites(null, deps(w, makeStore(), { decrypt: null, canDecrypt: false, mode: 'private', userChose: true }))
  assert.notEqual(c1.status, 'unchanged')
  assert.notEqual(c1.status, 'published')
  // C2: past the size a private half can hold.
  const w2 = twoRelays()
  const big = []
  for (let n = 1; M.plaintextBytes(M.encodePlaintext(big.map((x) => ['i', x]))) <= M.PRIVATE_PLAINTEXT_MAX + 500; n++) big.push(fid(n))
  hold(w2, list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ...big.map((x) => ['i', x])], '', 1000))
  const c2 = await S.syncFavorites(null, deps(w2, makeStore(), { mode: 'private', userChose: true }))
  assert.equal(c2.status, 'too-large', 'the whole list would have to fit in the private half')
  assert.equal(w2.relays['wss://a'].published.length, 0)
})

await check('[review 4] a list stated public that holds private entries is the member\'s question, and a stored setting never answers it', async () => {
  const mk = async () => {
    const w = twoRelays()
    const secret = await encrypt(M.encodePlaintext([['medium', 'podcast'], ['i', fid(10)], ['i', fid(11)]]))
    hold(w, list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['medium', 'podcast'], ['i', fid(1)], ['i', fid(2)]], secret, 1000))
    return w
  }
  const synced = makeStore(); S.saveMode(synced, pk, 'public') // what account-settings writes from any device
  const w = await mk()
  const r = await S.syncFavorites(removeFeed(fid(2)), deps(w, synced))
  assert.equal(r.status, 'mixed-list', JSON.stringify(r).slice(0, 160))
  assert.equal(r.privateCount, 2)
  assert.equal(w.relays['wss://a'].published.length, 0, 'f_stored_public_discloses: nothing went out')
  const pub = await S.syncFavorites(removeFeed(fid(2)), deps(await mk(), synced, { mode: 'public', userChose: true }))
  assert.equal(pub.status, 'published', 'the member\'s answer: make them public')
  assert.deepEqual(idsOf(pub.event).sort(), [1, 10, 11].map(fid).sort())
  const priv = await S.syncFavorites(removeFeed(fid(2)), deps(await mk(), synced, { mode: 'private', userChose: true }))
  assert.equal(priv.status, 'published', 'or make the whole list private')
  assert.deepEqual(iTags(priv.event), [])
})

await check('[review 4] the card offers the FULLEST earlier version, not the one that tripped the check', async () => {
  const w = world({ 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay(), 'wss://c': new FakeRelay() })
  const rel = { readRelays: ['wss://a', 'wss://b', 'wss://c'], publishRelays: ['wss://a', 'wss://b', 'wss://c'] }
  const store = makeStore()
  hold(w, feedsList(range(1, 81), 1000))
  await visit(w, store, rel)
  w.relays['wss://a'].hold(feedsList(range(1, 41), 1500)) // not a shrink of 81
  w.relays['wss://b'].hold(feedsList([1, 2], 2000)); w.relays['wss://c'].hold(feedsList([1, 2], 2000))
  const r = await S.syncFavorites(null, deps(w, store, rel))
  assert.equal(r.status, 'shrunk')
  assert.deepEqual([r.shrunk.from, r.shrunk.fromAt, iTags(r.shrunk.reference).length], [81, 1000, 81])
})

await check('[review 4] a Keep answers the finding it was given for: an uncheckable Keep never waves a shrink through', async () => {
  const w = twoRelays()
  const store = makeStore()
  hold(w, feedsList(range(1, 81), 1000))
  await visit(w, store)
  const wiped = feedsList([1, 2], 2000)
  hold(w, wiped)
  const r = await S.syncFavorites(addFeed(fid(90)), deps(w, store, { keep: { id: wiped.id, kind: 'uncheckable' } }))
  assert.equal(r.status, 'shrunk')
})

await check('[review 4] a fresh browser sees a drop two versions back among the public versions', async () => {
  const w = world({ 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay(), 'wss://c': new FakeRelay() })
  const rel = { readRelays: ['wss://a', 'wss://b', 'wss://c'], publishRelays: ['wss://a', 'wss://b', 'wss://c'] }
  w.relays['wss://a'].hold(feedsList(range(1, 81), 1000))
  w.relays['wss://b'].hold(feedsList([1, 2], 2000))
  w.relays['wss://c'].hold(feedsList([1, 2, 3], 2100))
  const store = makeStore()
  const r = await S.syncFavorites(addFeed(fid(4)), deps(w, store, rel))
  assert.equal(r.status, 'shrunk')
  assert.equal(r.shrunk.from, 81)
  assert.equal(copyOf(store), null)
})

await check('[review 4] the copy never moves down except by the member\'s own removals', async () => {
  const w = twoRelays()
  const store = makeStore()
  const ev = feedsList(range(1, 4), 1000)
  hold(w, ev)
  S.saveCopy(store, pk, ev, 100) // a count set high by hand: the publish is a drop from it
  const r = await S.syncFavorites(addFeed(fid(5)), deps(w, store))
  assert.equal(r.status, 'published')
  assert.equal(copyOf(store).event.id, ev.id, 'not moved down to 5')
})

await check('[review 3] a cycle the page stopped waiting on publishes nothing', async () => {
  const w = twoRelays()
  let live = true
  const r = await S.syncFavorites(addFeed(), deps(w, makeStore(), { isLive: () => live, sign: async (t) => { live = false; return sign(t) } }))
  assert.equal(r.status, 'superseded')
  assert.equal(w.relays['wss://a'].published.length, 0)
  let signs = 0
  const r2 = await S.syncFavorites(addFeed(), deps(twoRelays(), makeStore(), { isLive: () => false, sign: async (t) => { signs++; return sign(t) } }))
  assert.equal(r2.status, 'superseded')
  assert.equal(signs, 0, 'checked before the signer is asked')
  let encrypts = 0
  const r3 = await S.syncFavorites(addFeed(), deps(twoRelays(), makeStore(), { mode: 'private', userChose: true, isLive: () => false, encrypt: async (t) => { encrypts++; return encrypt(t) } }))
  assert.equal(r3.status, 'superseded')
  assert.equal(encrypts, 0, 'nor asked to encrypt (review, round 4)')
  let committed = 0
  const r4 = await S.syncFavorites(addFeed(), deps(twoRelays(), makeStore(), { onCommit: () => { committed++ } }))
  assert.equal(r4.status, 'published')
  assert.equal(committed, 1, 'the page is told once the cycle has signed and is publishing')
})

await check('[review 3] the member\'s own batch of removals moves the copy, and the next heart is not a false card', async () => {
  const w = twoRelays()
  const store = makeStore()
  hold(w, feedsList(range(1, 6), 1000))
  await visit(w, store)
  const r = await S.syncFavorites([3, 4, 5, 6].map((n) => removeFeed(fid(n))), deps(w, store))
  assert.equal(r.status, 'published')
  assert.equal(copyOf(store).event.id, r.event.id)
  clock += 60
  assert.equal((await S.syncFavorites(addFeed(fid(9)), deps(w, store))).status, 'published')
})

await check('backupFile: the bare signed event, NIP-01 field order, named for the list\'s date and id (BoostMeBitch\'s backup format)', () => {
  const ev = feedsList(range(1, 3), 1796399336)
  const f = S.backupFile({ ...ev, extra: 'never written' })
  assert.equal(f.name, `onlyboosts-favorites-2026-12-04-${ev.id.slice(0, 8)}.json`)
  const parsed = JSON.parse(f.text)
  assert.deepEqual(Object.keys(parsed), ['id', 'pubkey', 'created_at', 'kind', 'tags', 'content', 'sig'])
  assert.equal(verifyEvent(parsed), true, 'what BoostMeBitch\'s parseFavoritesBackup checks')
  assert.ok(f.text.endsWith('}\n'))
})

await check('[review 5] an answer is tied to the list it was asked about', async () => {
  const w = twoRelays()
  const secret = await encrypt(M.encodePlaintext([['i', fid(10)], ['i', fid(11)]]))
  const asked = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['i', fid(1)]], secret, 1000)
  hold(w, asked)
  const q = await S.syncFavorites(removeFeed(fid(1)), deps(w, makeStore()))
  assert.equal(q.status, 'mixed-list')
  assert.equal(q.eventId, asked.id)
  // Meanwhile another device makes the list private, with 50 entries.
  const big = await encrypt(M.encodePlaintext(range(1, 50).map((n) => ['i', fid(n)])))
  hold(w, list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private']], big, 1500))
  const r = await S.syncFavorites(removeFeed(fid(1)), deps(w, makeStore(), { mode: 'public', userChose: true, expectEvent: q.eventId }))
  assert.equal(r.status, 'list-changed')
  assert.equal(w.relays['wss://a'].published.length, 0)
})

await check('[review 5] the download is this browser\'s copy over a relay version whose whole size is unknown or smaller', async () => {
  const w = world({ 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay(), 'wss://c': new FakeRelay() })
  const rel = { readRelays: ['wss://a', 'wss://b', 'wss://c'], publishRelays: ['wss://a', 'wss://b', 'wss://c'] }
  const store = makeStore()
  const secret = await encrypt(M.encodePlaintext(range(10, 79).map((n) => ['i', fid(n)])))
  const mine = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ...range(1, 5).map((n) => ['i', fid(n)])], secret, 1000)
  S.saveCopy(store, pk, mine, null) // saved on a page-load read, its private half never opened
  w.relays['wss://a'].hold(feedsList(range(1, 41), 1500))
  w.relays['wss://b'].hold(feedsList([1, 2], 2000)); w.relays['wss://c'].hold(feedsList([1, 2], 2000))
  // The page-load read: no signer, so nothing private can be opened.
  const f = await S.fetchFavorites(pk, { ...deps(w, store, rel), decrypt: null, canDecrypt: false })
  assert.ok(f.shrunk, 'the drop is found')
  const offered = f.shrunk.downloads.map((d) => [d.event.id === mine.id ? 'copy' : iTags(d.event).length, d.count, d.pub, d.mine])
  // Neither provably holds more than the other (a partial order), so both
  // are offered, the fuller-looking first; the copy's label says 5 plus a
  // private part (round 8).
  assert.deepEqual(offered, [[41, 41, 41, false], ['copy', null, 5, true]], 'c_fullest_unknown_private: each file its own count')
})

await check('[review 5] a list both shrunk and uncheckable says both: Keep on the shrink card does not save the unchecked half', async () => {
  const w = world({ 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay(), 'wss://c': new FakeRelay() })
  const rel = { readRelays: ['wss://a', 'wss://b', 'wss://c'], publishRelays: ['wss://a', 'wss://b', 'wss://c'] }
  const store = makeStore()
  const blind = { decrypt: null, canDecrypt: false, encrypt: null }
  // The copy shares the current private bytes (its public half compares and
  // shows the drop); a newer version between them has other bytes nobody
  // here can open.
  S.saveCopy(store, pk, list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ...range(1, 40).map((n) => ['i', fid(n)])], 'SEALED-B', 1000), null)
  w.relays['wss://a'].hold(list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ...range(1, 30).map((n) => ['i', fid(n)])], 'SEALED-A', 1500))
  const now = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['i', fid(1)], ['i', fid(2)]], 'SEALED-B', 2000)
  w.relays['wss://b'].hold(now); w.relays['wss://c'].hold(now)
  const r = await S.syncFavorites(removeFeed(fid(1)), deps(w, store, { ...blind, ...rel }))
  assert.equal(r.status, 'shrunk', JSON.stringify(r).slice(0, 200))
  assert.equal(r.shrunk.alsoUncheckable, true, 'g_shrunk_keep_hides_uncheckable: the second finding is said')
  const after = await S.syncFavorites(removeFeed(fid(1)), deps(w, store, { ...blind, ...rel, keep: [{ kind: 'shrunk', id: now.id, from: r.shrunk.from }] }))
  assert.equal(after.status, 'uncheckable', 'Keep on the shrink card answers the shrink only')
  const both = await S.syncFavorites(removeFeed(fid(1)), deps(w, store, { ...blind, ...rel, keep: [{ kind: 'shrunk', id: now.id, from: r.shrunk.from }, { kind: 'uncheckable', id: now.id }] }))
  assert.equal(both.status, 'published', 'd_keep_alternates: both answers held at once')
})

await check('[review 6] an old public-only version against a sealed half is uncheckable (a known false refusal, with Keep as its way out)', async () => {
  const w = world({ 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay(), 'wss://c': new FakeRelay() })
  const rel = { readRelays: ['wss://a', 'wss://b', 'wss://c'], publishRelays: ['wss://a', 'wss://b', 'wss://c'] }
  const blind = { decrypt: null, canDecrypt: false, encrypt: null }
  w.relays['wss://a'].hold(feedsList(range(1, 3), 800))
  w.relays['wss://b'].hold(list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ...range(1, 3).map((n) => ['i', fid(n)])], 'SEALED', 900))
  const now = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ...range(1, 4).map((n) => ['i', fid(n)])], 'SEALED', 1000)
  w.relays['wss://c'].hold(now)
  const r = await S.syncFavorites(removeFeed(fid(4)), deps(w, makeStore(), { ...blind, ...rel }))
  assert.equal(r.status, 'uncheckable', 'j: the old version cannot be told from a wipe sealed away')
  const k = await S.syncFavorites(removeFeed(fid(4)), deps(w, makeStore(), { ...blind, ...rel, keep: { kind: 'uncheckable', id: now.id } }))
  assert.equal(k.status, 'published')
})

await check('[review 6] f_nonfirm: a public list sealed away on a fresh browser is uncheckable, not published over', async () => {
  const w = world({ 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay(), 'wss://c': new FakeRelay() })
  const rel = { readRelays: ['wss://a', 'wss://b', 'wss://c'], publishRelays: ['wss://a', 'wss://b', 'wss://c'] }
  const blind = { decrypt: null, canDecrypt: false, encrypt: null }
  w.relays['wss://a'].hold(feedsList(range(1, 81), 800))
  w.relays['wss://b'].hold(list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['i', fid(1)]], 'SEALED', 900))
  w.relays['wss://c'].hold(list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['i', fid(1)], ['i', fid(2)]], 'SEALED', 1000))
  const r = await S.syncFavorites(removeFeed(fid(2)), deps(w, makeStore(), { ...blind, ...rel }))
  assert.equal(r.status, 'uncheckable')
  assert.equal(w.relays['wss://a'].published.length, 0)
})

await check('[review 6] a shrink Keep answers the drop it saw: a larger drop on the same list is asked about again', async () => {
  const w = twoRelays()
  const store = makeStore()
  hold(w, feedsList(range(1, 81), 1000))
  await visit(w, store)
  const wiped = feedsList([1, 2], 2000)
  hold(w, wiped)
  const r = await S.syncFavorites(addFeed(fid(90)), deps(w, store, { keep: { kind: 'shrunk', id: wiped.id, from: 40 } }))
  assert.equal(r.status, 'shrunk', 'b_shrink_keep_hides_private: kept at 40, found at 81')
  assert.equal((await S.syncFavorites(addFeed(fid(90)), deps(w, store, { keep: { kind: 'shrunk', id: wiped.id, from: 81 } }))).status, 'published')
})

await check('[review 6] a_content_keep_wave: a Keep of one sealed version is not a Keep of another list carrying the same bytes', async () => {
  const w = twoRelays()
  const store = makeStore()
  const blind = { decrypt: null, canDecrypt: false, encrypt: null }
  hold(w, list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ...range(1, 40).map((n) => ['i', fid(n)])], 'SEALED-1', 1000))
  await visit(w, store, blind)
  const resealed = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ...range(1, 40).map((n) => ['i', fid(n)])], 'SEALED-2', 2000)
  hold(w, resealed)
  const keep = { kind: 'uncheckable', id: resealed.id }
  assert.equal((await S.syncFavorites(null, deps(w, store, { ...blind, keep }))).status, 'unchanged')
  const wipe = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['i', fid(1)], ['i', fid(2)]], 'SEALED-2', 3000)
  hold(w, wipe)
  const r = await S.syncFavorites(removeFeed(fid(1)), deps(w, store, { ...blind, keep }))
  assert.equal(r.status, 'shrunk', 'the same sealed bytes: the public halves compare, 40 to 2')
  assert.equal(w.relays['wss://a'].published.length, 0)
})

await check('[review 6] the needs-mode answer is tied to its list', async () => {
  const w = twoRelays()
  const both = list([['alt', 'PC 2.0 Favorites'], ['medium', 'podcast'], ['i', FEED2], ['k', 'podcast:guid']], await encrypt(JSON.stringify([['medium', 'podcast'], ['i', ARTIST]])), 1000)
  hold(w, both)
  const q = await S.syncFavorites(addFeed(), deps(w, makeStore()))
  assert.equal(q.status, 'needs-mode')
  assert.equal(q.eventId, both.id)
  hold(w, list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private']], await encrypt(M.encodePlaintext(range(1, 50).map((n) => ['i', fid(n)]))), 1500))
  const r = await S.syncFavorites(addFeed(), deps(w, makeStore(), { mode: 'public', userChose: true, expectEvent: q.eventId }))
  assert.equal(r.status, 'list-changed', 'e_needs_mode_race')
  assert.equal(w.relays['wss://a'].published.length, 0)
})

await check('[review 6] too-large into an empty private half', async () => {
  const w = twoRelays()
  hold(w, list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private']], '', 1000))
  const batch = range(1, 1100).map((n) => addFeed(fid(n)))
  const r = await S.syncFavorites(batch, deps(w, makeStore()))
  assert.equal(r.status, 'too-large', JSON.stringify(r).slice(0, 120))
})
await check('[review 5] too-large counts what a batch adds', async () => {
  const w = twoRelays()
  const tags = []
  for (let n = 1; M.plaintextBytes(M.encodePlaintext([...tags, ['i', fid(n)]])) <= 56_978; n++) tags.push(['i', fid(n)])
  hold(w, list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private']], await encrypt(M.encodePlaintext(tags)), 1000))
  const batch = range(100001, 100060).map((n) => addFeed(fid(n)))
  const r = await S.syncFavorites(batch, deps(w, makeStore()))
  assert.equal(r.status, 'too-large', JSON.stringify(r).slice(0, 120))
})

await check('[review 7] a download never holds less than the list does now; with nothing that provably holds more, there is none', async () => {
  const w = world({ 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay(), 'wss://c': new FakeRelay() })
  const rel = { readRelays: ['wss://a', 'wss://b', 'wss://c'], publishRelays: ['wss://a', 'wss://b', 'wss://c'] }
  const blind = { decrypt: null, canDecrypt: false, encrypt: null }
  // p6: P (40 public + a sealed half), W (a public-only 2), N (2 public + the same half).
  const P = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ...range(1, 40).map((n) => ['i', fid(n)])], 'SEALED-S', 1000)
  const W = feedsList([1, 2], 1500)
  const N = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['i', fid(1)], ['i', fid(2)]], 'SEALED-S', 2000)
  w.relays['wss://a'].hold(P); w.relays['wss://b'].hold(W); w.relays['wss://c'].hold(N)
  const r = await S.syncFavorites(removeFeed(fid(1)), deps(w, makeStore(), { ...blind, ...rel }))
  assert.ok(r.status === 'uncheckable' || r.status === 'shrunk', r.status)
  const offered = (r.uncheckable ?? r.shrunk).downloads.map((d) => d.event.id)
  assert.ok(!offered.includes(W.id), 'p6_wipe_offered: the 2 that would cost the sealed half is never offered')
  assert.deepEqual(offered, [P.id], 'the 40 with the same sealed half provably holds more')
  // p1: only an old, smaller list: no download at all.
  const w2 = world({ 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay(), 'wss://c': new FakeRelay() })
  w2.relays['wss://a'].hold(feedsList(range(1, 3), 500))
  const sealed = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ...range(1, 5).map((n) => ['i', fid(n)])], 'SEALED-T', 2000)
  w2.relays['wss://b'].hold(sealed); w2.relays['wss://c'].hold(sealed)
  const r2 = await S.syncFavorites(removeFeed(fid(1)), deps(w2, makeStore(), { ...blind, ...rel }))
  assert.equal(r2.status, 'uncheckable')
  assert.deepEqual(r2.uncheckable.downloads, [], 'nothing provably fuller: no download')
})

await check('[review 7] p2: an uncounted copy and a provably fuller version with the same sealed half are both offered', async () => {
  const w = world({ 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay(), 'wss://c': new FakeRelay() })
  const rel = { readRelays: ['wss://a', 'wss://b', 'wss://c'], publishRelays: ['wss://a', 'wss://b', 'wss://c'] }
  const blind = { decrypt: null, canDecrypt: false, encrypt: null }
  const store = makeStore()
  const C = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ...range(1, 5).map((n) => ['i', fid(n)])], 'SEALED-S', 1000)
  S.saveCopy(store, pk, C, null)
  const P = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ...range(1, 40).map((n) => ['i', fid(n)])], 'SEALED-S', 1500)
  const N = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['i', fid(1)], ['i', fid(2)]], 'SEALED-S', 2000)
  w.relays['wss://a'].hold(P); w.relays['wss://b'].hold(N); w.relays['wss://c'].hold(N)
  const r = await S.syncFavorites(removeFeed(fid(1)), deps(w, store, { ...blind, ...rel }))
  assert.equal(r.status, 'shrunk')
  assert.equal(r.shrunk.from, 40)
  assert.deepEqual(r.shrunk.downloads.map((d) => [d.event.id, d.mine]), [[P.id, false]], 'the 40 the card names is offered; the copy, provably smaller, is not (round 8)')
})

await check('[review 7] p4: a Keep survives storage that reads but refuses writes (the shipped keepsFor and addKeep)', () => {
  const ui = readFileSync(path.join(root, 'assets/js/favorites-ui.js'), 'utf8')
  const a = ui.indexOf("const KEEP_PREFIX = 'ob-fav-keeps:'"); const b = ui.indexOf('function fmtWhen(')
  const store = new Map([['ob-fav-keeps:' + pk, JSON.stringify([{ kind: 'shrunk', id: 'old', from: 3 }])]])
  const localStorage = { getItem: (k) => store.get(k) ?? null, setItem: () => { throw new Error('QuotaExceededError') } }
  const api = new Function('localStorage', ui.slice(a, b) + '; return { keepsFor, addKeep }')(localStorage)
  api.addKeep(pk, { kind: 'shrunk', id: 'new', from: 81 })
  assert.deepEqual([...new Set(api.keepsFor(pk).map((k) => k.id))].sort(), ['new', 'old'], 'the page\'s Keep and the stored one together')
})

await check('[review 8] every unbeaten version is offered: a near-wipe never hides the 81 the card names', async () => {
  const w = world({ 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay(), 'wss://c': new FakeRelay() })
  const rel = { readRelays: ['wss://a', 'wss://b', 'wss://c'], publishRelays: ['wss://a', 'wss://b', 'wss://c'] }
  const blind = { decrypt: null, canDecrypt: false, encrypt: null }
  const store = makeStore()
  const C = feedsList(range(1, 81), 1000)
  hold(w, C)
  await visit(w, store, rel)
  // A near-wipe that kept a sealed half, then the wipe: the 3+half cannot be
  // compared with the 81, so both stand.
  w.relays['wss://a'].hold(list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ...range(1, 3).map((n) => ['i', fid(n)])], 'SEALED', 1500))
  const N = feedsList([1, 2], 2000)
  w.relays['wss://b'].hold(N); w.relays['wss://c'].hold(N)
  const r = await S.syncFavorites(removeFeed(fid(1)), deps(w, store, { ...blind, ...rel }))
  assert.equal(r.status, 'shrunk')
  const ids = r.shrunk.downloads.map((d) => d.event.id)
  assert.ok(ids.includes(C.id), 'p8e: the 81 can be downloaded')
  assert.equal(ids[0], C.id, 'and comes first')
})

await check('[review 8] a file only as full as the list, plus a private half that may be empty, is not offered', async () => {
  const w = world({ 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay(), 'wss://c': new FakeRelay() })
  const rel = { readRelays: ['wss://a', 'wss://b', 'wss://c'], publishRelays: ['wss://a', 'wss://b', 'wss://c'] }
  w.relays['wss://a'].hold(feedsList(range(1, 20), 500))
  w.relays['wss://b'].hold(list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['i', fid(1)], ['i', fid(2)]], 'EMPTY-SEALED', 900))
  w.relays['wss://c'].hold(feedsList([1, 2], 1000))
  const r = await S.syncFavorites(removeFeed(fid(1)), deps(w, makeStore(), { decrypt: null, canDecrypt: false, encrypt: null, ...rel }))
  const offered = (r.shrunk ?? r.uncheckable)?.downloads ?? []
  assert.ok(offered.length, 'the 20 is offered')
  assert.ok(!offered.some((d) => d.event.content === 'EMPTY-SEALED'), 'p8d b: 2 plus a half over 2 is not provably more')
})

await check('[review 8] a version with the same opened private half counts whole: no false card over a list of 104', async () => {
  const w = world({ 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay(), 'wss://c': new FakeRelay() })
  const rel = { readRelays: ['wss://a', 'wss://b', 'wss://c'], publishRelays: ['wss://a', 'wss://b', 'wss://c'] }
  const secret = await encrypt(M.encodePlaintext(range(1, 100).map((n) => ['i', fid(n)])))
  w.relays['wss://a'].hold(list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private'], ...range(101, 110).map((n) => ['i', fid(n)])], secret, 800))
  w.relays['wss://b'].hold(list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private'], ...range(101, 108).map((n) => ['i', fid(n)])], secret, 900))
  w.relays['wss://c'].hold(list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private'], ...range(101, 104).map((n) => ['i', fid(n)])], secret, 1000))
  const f = await S.fetchFavorites(pk, deps(w, makeStore(), rel))
  assert.equal(f.shrunk, null, 'p8a: 110 to 104 is not a shrink')
})

await check('[review 8] two keeps of one list: the larger drop answered stands, whichever tab wrote it', () => {
  const ui = readFileSync(path.join(root, 'assets/js/favorites-ui.js'), 'utf8')
  const a = ui.indexOf("const KEEP_PREFIX = 'ob-fav-keeps:'"); const b = ui.indexOf('function fmtWhen(')
  const store = new Map([['ob-fav-keeps:' + pk, JSON.stringify([{ kind: 'shrunk', id: 'L', from: 230 }])]])
  const localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
  const api = new Function('localStorage', ui.slice(a, b) + '; return { keepsFor, addKeep }')(localStorage)
  api.addKeep(pk, { kind: 'shrunk', id: 'L', from: 40 }) // this tab's stale card
  const froms = api.keepsFor(pk).filter((k) => k.id === 'L').map((k) => k.from)
  assert.ok(froms.includes(230), 'p8c: the other tab\'s 230 survives')
  assert.deepEqual(JSON.parse(store.get('ob-fav-keeps:' + pk)).filter((k) => k.id === 'L').map((k) => k.from), [230], 'and is what is written back')
})

await check('[review 2/3] a signer that never answers times out instead of holding the page, and is said as that', async () => {
  const w = twoRelays()
  const t0 = Date.now()
  const r = await S.syncFavorites(addFeed(), deps(w, makeStore(), { sign: () => new Promise(() => {}), signerTimeoutMs: 50 }))
  assert.equal(r.status, 'signer-timeout')
  assert.ok(Date.now() - t0 < 2000)
  const r2 = await S.syncFavorites(addFeed(), deps(w, makeStore(), { mode: 'private', userChose: true, encrypt: () => new Promise(() => {}), signerTimeoutMs: 50 }))
  assert.equal(r2.status, 'signer-timeout')
  // A decrypt that never answers: not "changed in another app".
  const w3 = twoRelays()
  const store = makeStore()
  const secret = await encrypt(M.encodePlaintext([['i', fid(1)], ['i', fid(2)]]))
  hold(w3, list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private']], secret, 1000))
  await visit(w3, store)
  hold(w3, list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private']], await encrypt(M.encodePlaintext([['i', fid(1)], ['i', fid(2)], ['i', fid(3)]])), 2000))
  S.clearOpenedHalves()
  const r3 = await S.syncFavorites(addFeed(fid(4)), deps(w3, store, { decrypt: () => new Promise(() => {}), signerTimeoutMs: 50 }))
  assert.equal(r3.status, 'signer-timeout')
})

await check('[review 2] Q7: a private list at the size limit says so; it is never "already in your favorites"', async () => {
  const w = twoRelays()
  const tags = [['medium', 'podcast']]
  let n = 1
  while (M.plaintextBytes(M.encodePlaintext([...tags, ['i', fid(n)]])) <= M.PRIVATE_PLAINTEXT_MAX) { tags.push(['i', fid(n)]); n++ }
  hold(w, list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private']], await encrypt(M.encodePlaintext(tags)), 1000))
  const r = await S.syncFavorites(addFeed(fid(99999)), deps(w, makeStore()))
  assert.equal(r.status, 'too-large', JSON.stringify(r).slice(0, 120))
})

await check('[review 2] Q8: an opened private half is remembered per member, never across accounts', async () => {
  const sk2 = generateSecretKey(); const pk2 = getPublicKey(sk2)
  const secret = await encrypt(M.encodePlaintext([['i', fid(13)]]))
  const w = twoRelays()
  hold(w, list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private']], secret, 1000))
  const a = await S.fetchFavorites(pk, deps(w, makeStore()))
  assert.equal(a.entries.length, 1)
  const w2 = twoRelays()
  hold(w2, finalizeEvent({ kind: 10333, created_at: 1000, tags: [['visibility', 'private']], content: secret }, sk2))
  const b = await S.fetchFavorites(pk2, { ...deps(w2, makeStore()), pubkey: pk2, decrypt: async () => { throw new Error('not yours') } })
  assert.equal(b.trusted, true)
  assert.deepEqual(b.entries, [], 'B never sees A\'s opened half')
})

await check('[review] after Keep, the older fuller versions a relay still stores do not raise the card again', async () => {
  const w = twoRelays()
  const store = makeStore()
  w.relays['wss://a'].hold(feedsList(range(1, 81), 1000)) // ditto's history
  const pruned = feedsList(range(1, 30), 2000)
  w.relays['wss://b'].hold(pruned)
  const shr = await S.syncFavorites(null, deps(w, store))
  assert.equal(shr.status, 'shrunk', 'asked once, on a browser that never saw the list')
  const kept = await S.syncFavorites(null, deps(w, store, { keep: { id: pruned.id, kind: 'shrunk', from: shr.shrunk.from } }))
  assert.equal(kept.status, 'unchanged')
  assert.equal(copyOf(store).event.id, pruned.id)
  const again = await S.syncFavorites(addFeed(fid(99)), deps(w, store))
  assert.equal(again.status, 'published', 'nothing older than the copy counts')
})

await check('[review] a private list wiped on a browser with no copy is caught by opening the older version', async () => {
  const w = twoRelays()
  const secret = M.encodePlaintext([['medium', 'podcast'], ...range(1, 10).map((n) => ['i', fid(n)])])
  w.relays['wss://a'].hold(list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private']], await encrypt(secret + '  '), 1000))
  w.relays['wss://b'].hold(feedsList([1], 2000))
  const r = await S.syncFavorites(addFeed(fid(2)), deps(w, makeStore()))
  assert.equal(r.status, 'shrunk')
  assert.deepEqual([r.shrunk.from, r.shrunk.to, r.shrunk.whole], [10, 1, true])
})

await check('[review] a future-dated list never becomes the copy, so it cannot lock the member out later', async () => {
  const w = twoRelays()
  const store = makeStore()
  const F = feedsList([1, 2], clock + 86400)
  hold(w, F)
  const r1 = await S.syncFavorites(addFeed(fid(3)), deps(w, store))
  assert.equal(r1.status, 'future-list')
  assert.equal(copyOf(store), null)
  // A copy dated ahead already on disk is ignored too.
  S.saveCopy(store, pk, F, 2)
  const w2 = twoRelays()
  hold(w2, feedsList([1, 2], 1000))
  const r2 = await S.syncFavorites(addFeed(fid(3)), deps(w2, store))
  assert.equal(r2.status, 'published', JSON.stringify(r2).slice(0, 160))
})

await check('the timestamp: one past the newest read when this clock is behind, refused past fifteen minutes ahead', async () => {
  const w = twoRelays()
  const ahead = feedsList([1], clock + 100)
  hold(w, ahead)
  const r = await S.syncFavorites(addFeed(fid(2)), deps(w, makeStore()))
  assert.equal(r.status, 'published')
  assert.equal(r.event.created_at, ahead.created_at + 1, 'newer than what the relays hold, or they keep the old one')
  const w2 = twoRelays()
  hold(w2, feedsList([1], clock + 2000))
  const r2 = await S.syncFavorites(addFeed(fid(2)), deps(w2, makeStore()))
  assert.equal(r2.status, 'future-list')
  assert.equal(w2.relays['wss://a'].published.length, 0)
})

await check('droppedEntries: only what the change removed may leave, in either half, in either item form', () => {
  const pub = [['i', fid(1)], ['i', fid(2)], ['i', ITEM]] // ITEM is a legacy item of fid(2)
  const ITEM_OF_2 = ['i', fid(2), ITEM]
  const D = (publish, removed = [], readPrivate = [], readContent = '') => S.droppedEntries({ readTags: pub, readPrivate, readContent, publish, removed })
  assert.deepEqual(D({ tags: [['i', fid(1)], ['i', fid(2)], ITEM_OF_2], content: '' }), [], 'a legacy item rewritten is the same favorite')
  assert.equal(D({ tags: [['i', fid(1)], ['i', fid(2)], ['i', FEED, ITEM]], content: '' }).length, 1, 'the same item under ANOTHER feed is another favorite')
  assert.deepEqual(D({ tags: [['i', fid(1)], ITEM_OF_2], content: '' }), [fid(2)])
  assert.deepEqual(D({ tags: [['i', fid(1)], ITEM_OF_2], content: '' }, [fid(2)]), [], 'removed on purpose')
  assert.deepEqual(D({ tags: [], content: null, privatePlaintext: M.encodePlaintext([['i', fid(1)], ['i', fid(2)], ITEM_OF_2]) }), [], 'a move into the private half keeps everything')
  assert.deepEqual(D({ tags: pub, content: 'OTHER' }, [], null, 'OPAQUE'), ['<the private half>'], 'an opaque half must be carried byte for byte')
  assert.deepEqual(D({ tags: pub, content: 'OPAQUE' }, [], null, 'OPAQUE'), [])
  assert.deepEqual(D({ tags: pub, content: 'CT' }, [], [['i', ARTIST]], 'CT'), [], 'a private half carried as read keeps its entries')
  assert.deepEqual(D({ tags: pub, content: '' }, [], [['i', ARTIST]], 'CT'), [ARTIST], 'an emptied private half lost them')
})

await check('[review] NIP-73 hint forms: an add or remove beside a hinted tag is not "would-drop"', async () => {
  const hinted = [['i', 'podcast:item:guid:yyyy', 'https://example.com/ep'], ['i', FEED, ITEM, 'https://example.com/x'], ['i', FEED2, '']]
  const base = () => list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['medium', 'podcast'], ...hinted], '', 1000)
  const go = async (change) => { const w = twoRelays(); hold(w, base()); return S.syncFavorites(change, deps(w, makeStore())) }
  const add = await go(addFeed(fid(1)))
  assert.equal(add.status, 'published', JSON.stringify(add).slice(0, 200))
  const rmItem = await go({ op: 'remove', kind: 'item', feedId: FEED, itemId: ITEM })
  assert.equal(rmItem.status, 'published', JSON.stringify(rmItem).slice(0, 200))
  assert.ok(!iTags(rmItem.event).some((t) => t[2] === ITEM), 'the hinted item is gone')
  const rmFeed = await go(removeFeed(FEED2))
  assert.equal(rmFeed.status, 'published', JSON.stringify(rmFeed).slice(0, 200))
  assert.ok(!iTags(rmFeed.event).some((t) => t[1] === FEED2), 'the feed with an empty slot is gone')
})

await check('the pre-sign check is wired: a merge that drops an entry gets nothing signed', async () => {
  const SB = await brokenWriter(`const i = r.publish.tags.findIndex((t) => t[0] === 'i'); if (i >= 0) r.publish.tags = r.publish.tags.filter((_, j) => j !== i)`)
  const w = twoRelays()
  hold(w, feedsList(range(1, 5), 1000))
  let signed = 0
  const store = makeStore()
  const r = await SB.syncFavorites(addFeed(fid(6)), deps(w, store, { sign: async (t) => { signed++; return sign(t) } }))
  assert.equal(r.status, 'would-drop')
  assert.equal(r.dropped, 1)
  assert.equal(signed, 0, 'nothing reached the signer')
  assert.equal(w.relays['wss://a'].published.length, 0)
})
await check('[review] the other half: a merge that drops the ADD gets nothing signed either', async () => {
  const SB = await brokenWriter(`r.publish.tags = r.publish.tags.filter((t) => t[1] !== '${fid(6)}')`)
  const w = twoRelays()
  hold(w, feedsList(range(1, 5), 1000))
  const store = makeStore()
  const r = await SB.syncFavorites(addFeed(fid(6)), deps(w, store))
  assert.equal(r.status, 'not-applied')
  assert.equal(w.relays['wss://a'].published.length, 0)
  assert.equal(copyOf(store).event.tags.filter((t) => t[0] === 'i').length, 5, 'the copy is the list as read')
})

// ---- the pure parts
await check('adoptLocal: feeds, artists and items become groups; a legacy item with no feed is left to be carried', () => {
  const parsed = M.parseTags([['medium', 'music'], ['i', ARTIST], ['i', FEED2], ['i', FEED2, ITEM], ['medium', 'podcast'], ['i', ITEM]])
  const local = S.adoptLocal(parsed)
  assert.deepEqual(local, [
    { id: ARTIST, medium: 'music', items: [], favorited: true },
    { id: FEED2, medium: 'music', items: [ITEM], favorited: true },
  ])
  const both = S.adoptLocal(parsed, M.parseTags([['medium', 'podcast'], ['i', FEED]]))
  assert.deepEqual(both.map((g) => g.id), [ARTIST, FEED2, FEED], 'the private half is adopted beside the public one')
})
await check('a hung relay does not hold a landed publish: the rest get a grace period, then pending', async () => {
  // damus on 2026-10-30: opened, never answered. The click waited the full
  // publish timeout for it after nos.lol and primal had already said OK.
  const w = world({ 'wss://a': new FakeRelay({ mode: 'hang-publish' }), 'wss://b': new FakeRelay() })
  const ev = list([['i', FEED]])
  const t0 = Date.now()
  const r = await S.publishEvent(ev, ['wss://a', 'wss://b'], { connect: w.connect, timeoutMs: 5000, graceMs: 30 })
  const took = Date.now() - t0
  assert.ok(took < 1000, `resolved in ${took}ms, not the 5s timeout`)
  assert.equal(r.landed, true)
  assert.deepEqual(r.relays.map((x) => x.url + ':' + x.status), ['wss://a:pending', 'wss://b:ok'])
})

await check('with no OK the publish still waits for every relay', async () => {
  const w = world({ 'wss://a': new FakeRelay({ mode: 'hang-publish' }), 'wss://b': new FakeRelay({ reject: 'no' }) })
  const r = await S.publishEvent(list([['i', FEED]]), ['wss://a', 'wss://b'], { connect: w.connect, timeoutMs: 60, graceMs: 10 })
  assert.equal(r.landed, false)
  assert.deepEqual(r.relays.map((x) => x.status), ['timeout', 'rejected'])
})

await check("OnlyBoosts' own relay: its OK alone lands nothing and starts no grace period", async () => {
  // 2026-12-13: it answers in ~200ms, before the relays other apps read.
  const OB = 'wss://relay.onlyboosts.social'
  assert.deepEqual([...S.UNREAD_RELAYS], [OB])
  // Only it took the event: not landed, so no baseline is recorded.
  let w = world({ [OB]: new FakeRelay(), 'wss://b': new FakeRelay({ reject: 'no' }) })
  let r = await S.publishEvent(list([['i', FEED]]), [OB, 'wss://b'], { connect: w.connect, timeoutMs: 200, graceMs: 10 })
  assert.equal(r.landed, false)
  assert.deepEqual(r.relays.map((x) => x.status), ['ok', 'rejected'], 'its OK is still reported')
  // It answers first and a read relay answers past the grace period: the
  // grace starts on the read relay's OK, so the publish lands.
  w = world({ [OB]: new FakeRelay(), 'wss://b': new FakeRelay({ okDelay: 80 }) })
  r = await S.publishEvent(list([['i', FEED]]), [OB, 'wss://b'], { connect: w.connect, timeoutMs: 2000, graceMs: 10 })
  assert.equal(r.landed, true)
  assert.deepEqual(r.relays.map((x) => x.status), ['ok', 'ok'])
  // The same URL in another spelling (a member's NIP-65 entry) is still it.
  w = world({ 'wss://Relay.OnlyBoosts.social/': new FakeRelay() })
  r = await S.publishEvent(list([['i', FEED]]), ['wss://Relay.OnlyBoosts.social/'], { connect: w.connect, timeoutMs: 200, graceMs: 10 })
  assert.equal(r.landed, false)
})

await check('applyChange: add and remove, feeds and items, never mutating the input', () => {
  const base = [{ id: FEED, medium: 'podcast', items: [ITEM], favorited: true }]
  const a = S.applyChange(base, removeFeed(FEED))
  assert.deepEqual(a, [{ id: FEED, medium: 'podcast', items: [ITEM], favorited: false }], 'the feed favorite goes, its item stays')
  const b = S.applyChange(a, { op: 'remove', kind: 'item', feedId: FEED, itemId: ITEM })
  assert.deepEqual(b, [], 'nothing left to say')
  const c = S.applyChange([], { op: 'add', kind: 'item', feedId: FEED, itemId: ITEM, medium: 'music' })
  assert.deepEqual(c, [{ id: FEED, medium: 'music', items: [ITEM], favorited: false }], 'an item favorite does not favorite its feed')
  assert.deepEqual(base, [{ id: FEED, medium: 'podcast', items: [ITEM], favorited: true }], 'input untouched')
})
await check('the baseline store: malformed is empty, the mode is only ever public/private/null', () => {
  const store = makeStore()
  store.setItem('ob-fav-baseline:' + pk, '{not json')
  assert.deepEqual(S.loadBaseline(store, pk), { public: [], private: [] })
  store.setItem('ob-fav-baseline:' + pk, JSON.stringify({ public: ['x', 5], private: 'no' }))
  assert.deepEqual(S.loadBaseline(store, pk), { public: ['x'], private: [] })
  S.saveMode(store, pk, 'private'); assert.equal(S.loadMode(store, pk), 'private')
  S.saveMode(store, pk, 'whatever'); assert.equal(S.loadMode(store, pk), null)
  assert.equal(S.loadMode(null, pk), null)
})
await check('the publish set covers every relay BMB and StableKraft read that accepts the kind, and nothing that refuses or mirrors', () => {
  assert.deepEqual([...S.PUBLISH_RELAYS], ['wss://relay.onlyboosts.social', 'wss://nos.lol', 'wss://relay.damus.io', 'wss://relay.primal.net', 'wss://relay.ditto.pub', 'wss://relay.snort.social'])
  // BMB's DEFAULT_RELAYS less fountain, which refuses kind 10333, plus snort
  // from StableKraft's defaults (2026-10-03). A relay in either read set that
  // we never write is a stale copy waiting to win a race. theforest, the
  // other StableKraft default, refuses the write and is deliberately out.
  for (const url of ['wss://relay.damus.io', 'wss://relay.primal.net', 'wss://nos.lol', 'wss://relay.snort.social']) assert.ok(S.PUBLISH_RELAYS.includes(url), url)
  assert.ok(!S.PUBLISH_RELAYS.includes('wss://theforest.nostr1.com'))
  assert.ok(!S.PUBLISH_RELAYS.includes('wss://relay.fountain.fm'))
  assert.ok(!S.PUBLISH_RELAYS.includes('wss://relay.mostr.pub'))
})

// ---- put back (Reed, 2026-12-10): the earlier version as it was, plus only
// the newer list's public entries the member ticks. Reed's own case that
// night: another app published 2 over his 104, one of the 2 not on the 104.
const wipeAndCard = async () => {
  const w = twoRelays()
  const store = makeStore()
  const before = feedsList(range(1, 20), 1000)
  hold(w, before)
  await visit(w, store)
  const wiped = feedsList([1, 99], 2000)
  hold(w, wiped)
  const card = await S.syncFavorites(addFeed(fid(50)), deps(w, store))
  assert.equal(card.status, 'shrunk')
  return { w, store, before, wiped, card }
}
await check('put back: the card\'s earlier list goes back with the ticked entry, newer than the wipe, and the copy follows', async () => {
  const { w, store, before, wiped, card } = await wipeAndCard()
  assert.equal(card.shrunk.downloads[0].event.id, before.id)
  assert.deepEqual(S.putBackPlan(before, wiped), { extras: true })
  const { changes, uncarried } = S.extrasOf(before, wiped)
  assert.deepEqual(changes, [{ op: 'add', kind: 'feed', id: fid(99), medium: 'podcast' }], 'the one entry the wipe holds that the 20 do not')
  assert.equal(uncarried, 0)
  const r = await S.restoreFavorites({ from: before, expect: wiped.id, adds: changes }, deps(w, store))
  assert.equal(r.status, 'published', JSON.stringify(r).slice(0, 200))
  assert.deepEqual(idsOf(r.event).sort(), [...range(1, 20), 99].map(fid).sort())
  assert.ok(r.event.created_at > wiped.created_at)
  assert.equal(r.event.content, '')
  assert.equal(w.relays['wss://a'].held.get(10333).id, r.event.id, 'the relays now hold it')
  assert.equal(copyOf(store).event.id, r.event.id)
  assert.equal(copyOf(store).total, 21)
  const next = await S.syncFavorites(addFeed(fid(50)), deps(w, store))
  assert.equal(next.status, 'published', 'no card after it: the next heart goes through')
  assert.equal(iTags(next.event).length, 22)
})
await check('put back: a ticked episode the wipe holds item-first goes back as that very tag (never converted to feed-first)', async () => {
  const w = twoRelays()
  const store = makeStore()
  const before = feedsList(range(1, 20), 1000)
  hold(w, before)
  await visit(w, store)
  const wiped = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['medium', 'podcast'], ['i', fid(1)], ['i', ALBUM], EP_HINTED, ['k', 'podcast:guid'], ['k', 'podcast:item:guid']], '', 2000)
  hold(w, wiped)
  const card = await S.syncFavorites(addFeed(fid(50)), deps(w, store))
  assert.equal(card.status, 'shrunk')
  const { changes } = S.extrasOf(before, wiped)
  assert.ok(changes.some((c) => c.kind === 'item' && c.itemId === EP && c.feedId === SHOW), 'offered under its own show')
  const r = await S.restoreFavorites({ from: before, expect: wiped.id, adds: changes }, deps(w, store))
  assert.equal(r.status, 'published', JSON.stringify(r).slice(0, 200))
  assert.ok(iTags(r.event).some((t) => JSON.stringify(t) === JSON.stringify(EP_HINTED)), 'the tag as the wipe held it')
  assert.ok(!iTags(r.event).some((t) => t[1] === SHOW && t[2] === EP), 'no feed-first copy')
})
await check('put back with nothing ticked: the earlier tags and content byte for byte', async () => {
  const { w, store, before, wiped } = await wipeAndCard()
  const r = await S.restoreFavorites({ from: before, expect: wiped.id, adds: [] }, deps(w, store))
  assert.equal(r.status, 'published')
  assert.deepEqual(r.event.tags, before.tags)
  assert.equal(r.event.content, before.content)
})
await check('put back refuses when the list moved on since the card (another app, another tab)', async () => {
  const { w, store, before, wiped } = await wipeAndCard()
  const newer = feedsList(range(1, 25), 3000)
  hold(w, newer)
  const r = await S.restoreFavorites({ from: before, expect: wiped.id, adds: [] }, deps(w, store))
  assert.equal(r.status, 'list-changed')
  assert.equal(w.relays['wss://a'].published.length, 0)
  assert.equal((await S.restoreFavorites({ from: before, adds: [] }, deps(w, store))).status, 'list-changed', 'no expect, no put back')
})
await check('put back adds only what the card offered', async () => {
  const { w, store, before, wiped } = await wipeAndCard()
  const r = await S.restoreFavorites({ from: before, expect: wiped.id, adds: [addFeed(fid(77))] }, deps(w, store))
  assert.equal(r.status, 'bad-change')
  assert.equal((await S.restoreFavorites({ from: before, expect: wiped.id, adds: [removeFeed(fid(3))] }, deps(w, store))).status, 'bad-change', 'a tick is an add, never a removal')
  assert.equal(w.relays['wss://a'].published.length, 0)
})
await check('put back refuses a forged, foreign or newer "earlier" list', async () => {
  const { w, store, before, wiped } = await wipeAndCard()
  // Through JSON, the way a stored copy or a relay message arrives: a spread
  // would carry nostr-tools' cached verdict along with the edit.
  const forged = JSON.parse(JSON.stringify({ ...before, tags: [...before.tags, ['i', fid(66)]] }))
  assert.equal((await S.restoreFavorites({ from: forged, expect: wiped.id }, deps(w, store))).status, 'bad-restore', 'forged')
  const other = generateSecretKey()
  const theirs = finalizeEvent({ kind: 10333, created_at: 1000, tags: before.tags, content: '' }, other)
  assert.equal((await S.restoreFavorites({ from: theirs, expect: wiped.id }, deps(w, store))).status, 'bad-restore', 'foreign')
  const later = feedsList(range(1, 30), 2500)
  assert.equal((await S.restoreFavorites({ from: later, expect: wiped.id }, deps(w, store))).status, 'bad-restore', 'newer')
  assert.equal((await S.restoreFavorites({ from: wiped, expect: wiped.id }, deps(w, store))).status, 'bad-restore', 'the wipe over itself')
  assert.equal(w.relays['wss://a'].published.length, 0)
})
await check('put back is not offered over a newer list with a private part of its own, and refuses it', async () => {
  const w = twoRelays()
  const store = makeStore()
  const before = feedsList(range(1, 20), 1000)
  hold(w, before); await visit(w, store)
  const sealed = seal(JSON.stringify([['i', fid(70)]]))
  const wiped = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private'], ['i', fid(1)]], sealed, 2000)
  hold(w, wiped)
  assert.equal(S.putBackPlan(before, wiped), null)
  const r = await S.restoreFavorites({ from: before, expect: wiped.id }, deps(w, store))
  assert.equal(r.status, 'restore-private')
  assert.equal(w.relays['wss://a'].published.length, 0)
})
await check('put back of an earlier list with a private part: carried byte for byte, nothing opened, no ticks', async () => {
  const w = twoRelays()
  const store = makeStore()
  const sealed = 'SEALED-EARLIER'
  const before = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private'], ...range(1, 10).map((n) => ['i', fid(n)])], sealed, 1000)
  const wiped = feedsList([1, 99], 2000)
  hold(w, wiped)
  assert.deepEqual(S.putBackPlan(before, wiped), { extras: false })
  let asked = 0
  const blindish = { decrypt: async (c) => { asked++; return decrypt(c) } }
  const tick = S.extrasOf(before, wiped).changes
  assert.equal((await S.restoreFavorites({ from: before, expect: wiped.id, adds: tick }, deps(w, store, blindish))).status, 'restore-private', 'no public tick beside a private part')
  const r = await S.restoreFavorites({ from: before, expect: wiped.id }, deps(w, store, blindish))
  assert.equal(r.status, 'published', JSON.stringify(r).slice(0, 200))
  assert.equal(r.event.content, sealed)
  assert.deepEqual(r.event.tags, before.tags)
  assert.equal(asked, 0, 'nothing decrypted')
  assert.equal(copyOf(store).total, null, 'counted later, by the next read')
})
await check('put back\'s pre-sign check: a merge that drops an entry, or adds one nobody ticked, signs nothing', async () => {
  const drops = await brokenWriter(`r.publish.tags = r.publish.tags.filter((t) => t[1] !== '${fid(3)}')`)
  const adds = await brokenWriter(`r.publish.tags = [...r.publish.tags, ['i', '${fid(88)}']]`)
  for (const [W, want] of [[drops, 'would-drop'], [adds, 'not-applied']]) {
    const { w, store, before, wiped } = await wipeAndCard()
    let signedAny = false
    const r = await W.restoreFavorites({ from: before, expect: wiped.id, adds: S.extrasOf(before, wiped).changes }, deps(w, store, { sign: async (t) => { signedAny = true; return sign(t) } }))
    assert.equal(r.status, want)
    assert.equal(signedAny, false)
    assert.equal(copyOf(store).event.id, before.id, 'the copy stays the version to put back')
  }
})
await check('put back: a signer that signs something else is refused; a cycle the page gave up on signs nothing', async () => {
  const { w, store, before, wiped } = await wipeAndCard()
  const sly = async (t) => sign({ ...t, tags: t.tags.slice(0, 3) })
  assert.equal((await S.restoreFavorites({ from: before, expect: wiped.id }, deps(w, store, { sign: sly }))).status, 'sign-failed')
  let signedAny = false
  const r = await S.restoreFavorites({ from: before, expect: wiped.id }, deps(w, store, { isLive: () => false, sign: async (t) => { signedAny = true; return sign(t) } }))
  assert.equal(r.status, 'superseded')
  assert.equal(signedAny, false)
  assert.equal(w.relays['wss://a'].published.length, 0)
})
await check('put back: no relay accepts it, nothing recorded', async () => {
  const { store, before, wiped } = await wipeAndCard()
  const w = world({ 'wss://a': new FakeRelay({ reject: 'blocked' }), 'wss://b': new FakeRelay({ reject: 'blocked' }) })
  hold(w, wiped)
  const r = await S.restoreFavorites({ from: before, expect: wiped.id }, deps(w, store))
  assert.equal(r.status, 'not-landed')
  assert.equal(copyOf(store).event.id, before.id)
})
await check('extrasOf: items keep their feed, a legacy item no feed claims is counted as not carried', () => {
  const from = feedsList([1], 1000)
  const cur = list([['alt', 'PC 2.0 Favorites'], ['medium', 'music'], ['i', fid(2), ITEM], ['i', ITEM.replace('1111', '2222')], ['i', ARTIST], ['i', fid(1)]], '', 2000)
  const { changes, uncarried } = S.extrasOf(from, cur)
  assert.deepEqual(changes, [
    { op: 'add', kind: 'item', feedId: fid(2), itemId: ITEM, medium: 'music' },
    { op: 'add', kind: 'artist', id: ARTIST, medium: 'music' },
  ])
  assert.equal(uncarried, 1)
})
// The card lists what went missing, ticked to come back (Reed, round 2): an
// untick leaves that one entry off, and nothing else of the earlier list.
await check('put back with unticks: the unticked missing entries stay off, every other entry of the earlier list goes back', async () => {
  const { w, store, before, wiped } = await wipeAndCard()
  const r = await S.restoreFavorites({ from: before, expect: wiped.id, adds: [addFeed(fid(99))], removes: [removeFeed(fid(3)), removeFeed(fid(4))] }, deps(w, store))
  assert.equal(r.status, 'published', JSON.stringify(r).slice(0, 200))
  assert.deepEqual(idsOf(r.event).sort(), [...range(1, 20).filter((n) => n !== 3 && n !== 4), 99].map(fid).sort())
  assert.equal(copyOf(store).total, 19)
  const next = await S.syncFavorites(addFeed(fid(50)), deps(w, store))
  assert.equal(next.status, 'published', 'no card after it')
})
await check('put back: an untick can only be an entry that went missing, and never beside a private part', async () => {
  const { w, store, before, wiped } = await wipeAndCard()
  const tries = [
    [removeFeed(fid(1)), 'still on the list now'],
    [removeFeed(fid(77)), 'never on either list'],
    [removeFeed(fid(99)), 'on the newer list only'],
    [addFeed(fid(3)), 'an add passed as an untick'],
  ]
  for (const [c, why] of tries) {
    assert.equal((await S.restoreFavorites({ from: before, expect: wiped.id, removes: [c] }, deps(w, store))).status, 'bad-change', why)
  }
  assert.equal(w.relays['wss://a'].published.length, 0)
  const w2 = twoRelays()
  const sealedBefore = list([['alt', 'PC 2.0 Favorites'], ...range(1, 10).map((n) => ['i', fid(n)])], 'SEALED-EARLIER', 1000)
  const thin = feedsList([1], 2000)
  hold(w2, thin)
  assert.equal((await S.restoreFavorites({ from: sealedBefore, expect: thin.id, removes: [removeFeed(fid(3))] }, deps(w2, makeStore()))).status, 'restore-private')
  assert.equal(w2.relays['wss://a'].published.length, 0)
})
await check('put back\'s pre-sign check with unticks: one more entry dropped, or an untick kept, signs nothing', async () => {
  const drops = await brokenWriter(`r.publish.tags = r.publish.tags.filter((t) => t[1] !== '${fid(5)}')`)
  const keeps = await brokenWriter(`if (!r.publish.tags.some((t) => t[1] === '${fid(3)}')) r.publish.tags = [...r.publish.tags, ['i', '${fid(3)}']]`)
  for (const [W, want] of [[drops, 'would-drop'], [keeps, 'not-applied']]) {
    const { w, store, before, wiped } = await wipeAndCard()
    let signedAny = false
    const r = await W.restoreFavorites({ from: before, expect: wiped.id, removes: [removeFeed(fid(3))] }, deps(w, store, { sign: async (t) => { signedAny = true; return sign(t) } }))
    assert.equal(r.status, want)
    assert.equal(signedAny, false)
  }
})
// The Coordinator's predeploy check, 2026-12-10.
await check('put back: a list set to Private here never takes an earlier version\'s public entries back', async () => {
  const { w, store, before, wiped } = await wipeAndCard()
  S.saveMode(store, pk, 'private')
  let signedAny = false
  const r = await S.restoreFavorites({ from: before, expect: wiped.id }, deps(w, store, { sign: async (t) => { signedAny = true; return sign(t) } }))
  assert.equal(r.status, 'restore-mode')
  assert.equal(signedAny, false)
  assert.equal(w.relays['wss://a'].published.length, 0)
  // An earlier version that is all private part goes back on a Private list.
  const w2 = twoRelays()
  const store2 = makeStore()
  S.saveMode(store2, pk, 'private')
  const sealedOnly = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private']], 'SEALED-EARLIER', 1000)
  const thin = feedsList([1], 2000)
  hold(w2, thin)
  const ok = await S.restoreFavorites({ from: sealedOnly, expect: thin.id }, deps(w2, store2))
  assert.equal(ok.status, 'published', JSON.stringify(ok).slice(0, 200))
  assert.equal(ok.event.content, 'SEALED-EARLIER')
})
await check('put back opens nothing: the re-read before signing asks the signer to decrypt nothing', async () => {
  const w = twoRelays()
  const store = makeStore()
  const sealed = 'SEALED-BOTH'
  const before = list([['alt', 'PC 2.0 Favorites'], ...range(1, 10).map((n) => ['i', fid(n)])], sealed, 1000)
  const now2 = list([['alt', 'PC 2.0 Favorites'], ['i', fid(1)]], sealed, 2000)
  hold(w, now2)
  let asked = 0
  const r = await S.restoreFavorites({ from: before, expect: now2.id }, deps(w, store, { decrypt: async (c) => { asked++; return decrypt(c) } }))
  assert.equal(r.status, 'published', JSON.stringify(r).slice(0, 200))
  assert.equal(r.event.content, sealed)
  assert.deepEqual(r.event.tags, before.tags)
  assert.equal(asked, 0, 'no decrypt prompt')
})
await check('compareLists: removed, new and still there, in each list\'s order, with what cannot be named counted', () => {
  const LEGACY = ITEM.replace('1111', '2222')
  const from = list([['alt', 'PC 2.0 Favorites'], ['i', fid(1)], ['i', fid(2)], ['medium', 'music'], ['i', fid(4), ITEM], ['i', ARTIST], ['i', LEGACY]], '', 1000)
  // First, so no feed tag before it claims it (a legacy item after a feed is that feed's).
  const cur = list([['alt', 'PC 2.0 Favorites'], ['i', LEGACY], ['i', fid(99)], ['i', fid(2)]], '', 2000)
  const c = S.compareLists(from, cur)
  assert.deepEqual(c.gone.map((e) => e.id ?? e.itemId), [fid(1), ITEM, ARTIST])
  assert.deepEqual(c.gone[1], { key: c.gone[1].key, kind: 'item', feedId: fid(4), itemId: ITEM, medium: 'music' })
  assert.deepEqual(c.kept.map((e) => e.id), [fid(2)])
  assert.deepEqual(c.added.map((e) => e.id), [fid(99)])
  assert.deepEqual([c.goneFixed, c.keptFixed, c.addedFixed], [0, 1, 0], 'the legacy item is on both, unnamed')
})

// ---- source scan
const src = syncSrc.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n')
await check('no NIP-04 anywhere in the writer', () => assert.doesNotMatch(src, /nip04|nip-04/i))
// The Coordinator's review, 2026-12-12: Amber answers a failed NIP-44 encrypt
// with "Could not decrypt the message" AS the ciphertext. Any non-empty string
// used to pass, and the list would have gone out with that as its private half.
await check('an encrypt answered with an error message is refused before signing and nothing is published', async () => {
  for (const junk of ['Could not decrypt the message', 'T:' + 'A'.repeat(200), 'nope']) {
    const w = twoRelays(); const store = makeStore()
    let signs = 0
    const r = await S.syncFavorites(addFeed(), deps(w, store, { mode: 'private', userChose: true, encrypt: async () => junk, sign: async (t) => { signs++; return sign(t) } }))
    assert.equal(r.status, 'encrypt-failed', junk.slice(0, 20))
    assert.equal(signs, 0, 'nothing signed')
    assert.equal(w.relays['wss://a'].published.length + w.relays['wss://b'].published.length, 0)
  }
  const ui = readFileSync(path.join(root, 'assets/js/favorites-ui.js'), 'utf8')
  assert.match(ui, /'encrypt-failed': 'Your signer couldn’t encrypt the update, so nothing was changed\. Try again\.'/, 'the member is told')
})
await check('isNip44Payload: real NIP-44 v2 passes; error text, another version, short or malformed does not', () => {
  const a = generateSecretKey(); const b = getPublicKey(generateSecretKey())
  const key = nip44.getConversationKey(a, b)
  for (const text of ['x', 'a much longer private list '.repeat(40)]) assert.equal(S.isNip44Payload(nip44.encrypt(text, key)), true)
  const real = nip44.encrypt('x', key)
  const v1 = Buffer.from(real, 'base64'); v1[0] = 1
  assert.equal(S.isNip44Payload(v1.toString('base64')), false, 'version 1')
  assert.equal(S.isNip44Payload(real.slice(0, 128)), false, 'short')
  assert.equal(S.isNip44Payload('#' + real.slice(1)), false, 'the future-version marker')
  assert.equal(S.isNip44Payload(real.replace(/[A-Z]/, '-')), false, 'another alphabet')
  for (const bad of ['', 'Could not decrypt the message', null, undefined, 42, '?iv=abc']) assert.equal(S.isNip44Payload(bad), false, String(bad))
})
await check('no stand-in codec in the shipped writer', () => assert.doesNotMatch(src, /'T:'|base64/))

// ---- the old-copy rule (spec PR #59 at 5b705e1b, vector 35): a relay the
// read found holding an older copy is sent the newest event, unchanged. The
// send is fire and forget, so each case waits a few ticks for it.
const settle = () => new Promise((r) => setTimeout(r, 40))
const countingSign = () => { const calls = []; return { calls, sign: async (t) => { calls.push(t); return sign(t) } } }

await check('old copy: a stale relay is sent the newest event byte for byte, with no signature asked for', async () => {
  const w = twoRelays()
  const NEW = feedsList(range(1, 5), 2000)
  const OLD = feedsList(range(1, 4), 1000)
  w.relays['wss://a'].hold(NEW); w.relays['wss://b'].hold(OLD)
  const sg = countingSign()
  const r = await S.fetchFavorites(pk, deps(w, makeStore(), { sign: sg.sign }))
  assert.equal(r.trusted, true)
  await settle()
  assert.equal(w.relays['wss://a'].received.length, 0, 'the current relay is sent nothing')
  assert.equal(w.relays['wss://b'].received.length, 1, 'the stale relay is sent the list once')
  assert.equal(w.relays['wss://b'].received[0], JSON.stringify(['EVENT', NEW]), 'the event as read: same id, created_at, sig, tags, content')
  assert.equal(w.relays['wss://b'].held.get(10333).id, NEW.id, 'the stale relay now holds the newest list')
  assert.equal(sg.calls.length, 0, 'nothing was signed')
})

await check('old copy: a tie on created_at goes to the lower id, and the relay holding the higher one is sent it', async () => {
  const w = twoRelays()
  const x = feedsList(range(1, 3), 3000)
  const y = feedsList(range(2, 4), 3000)
  const [lo, hi] = x.id < y.id ? [x, y] : [y, x]
  w.relays['wss://a'].hold(hi); w.relays['wss://b'].hold(lo)
  await S.fetchFavorites(pk, deps(w, makeStore()))
  await settle()
  assert.equal(w.relays['wss://b'].received.length, 0)
  assert.equal(w.relays['wss://a'].received[0], JSON.stringify(['EVENT', lo]))
  assert.equal(w.relays['wss://a'].held.get(10333).id, lo.id)
})

await check('old copy: every relay current, or no relay holding a list, sends nothing', async () => {
  const w = twoRelays()
  hold(w, feedsList(range(1, 3), 2000))
  await S.fetchFavorites(pk, deps(w, makeStore()))
  const w2 = twoRelays()
  await S.fetchFavorites(pk, deps(w2, makeStore()))
  await settle()
  for (const r of [...Object.values(w.relays), ...Object.values(w2.relays)]) assert.equal(r.received.length, 0)
})

await check('old copy: a relay that held nothing is not sent the list (no read beyond the one made)', async () => {
  const w = world({ 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay(), 'wss://c': new FakeRelay() })
  w.relays['wss://a'].hold(feedsList(range(1, 5), 2000)); w.relays['wss://b'].hold(feedsList(range(1, 4), 1000))
  await S.fetchFavorites(pk, deps(w, makeStore(), { readRelays: ['wss://a', 'wss://b', 'wss://c'] }))
  await settle()
  assert.equal(w.relays['wss://b'].received.length, 1)
  assert.equal(w.relays['wss://c'].received.length, 0, 'an empty relay is not a stale one')
})

await check('old copy: a shrunk list is NOT sent over the fuller copy, which stays the card\'s evidence; after Keep it is', async () => {
  const before = feedsList(range(1, 20), 1000)
  const wiped = feedsList([1], 2000)
  const w = twoRelays()
  w.relays['wss://a'].hold(before); w.relays['wss://b'].hold(wiped)
  const r = await S.syncFavorites(addFeed(fid(30)), deps(w, makeStore()))
  assert.equal(r.status, 'shrunk')
  await settle()
  assert.equal(w.relays['wss://a'].received.length, 0, 'the twenty stay on the stale relay')
  assert.equal(w.relays['wss://a'].held.get(10333).id, before.id)
  const k = await S.fetchFavorites(pk, deps(w, makeStore(), { keep: { kind: 'shrunk', id: wiped.id, from: 20 } }))
  assert.equal(k.shrunk, null, 'the member kept the shorter list')
  await settle()
  assert.equal(w.relays['wss://a'].received[0], JSON.stringify(['EVENT', wiped]), 'kept: the rule applies')
})

await check('old copy: an uncheckable list is not sent', async () => {
  const w = twoRelays()
  const store = makeStore()
  hold(w, feedsList(range(1, 8), 1000))
  await visit(w, store)
  const sealed = list([['alt', 'PC 2.0 Favorites'], ['i', fid(1)], ['i', fid(2)]], 'OPAQUE-not-ours', 2000)
  w.relays['wss://b'].hold(sealed)
  for (const r of Object.values(w.relays)) r.received.length = 0
  const r = await S.syncFavorites(addFeed(fid(9)), deps(w, store))
  assert.equal(r.status, 'uncheckable')
  await settle()
  assert.equal(w.relays['wss://a'].received.length, 0)
})

await check('old copy: an untrusted read sends nothing, even to a relay that showed an older copy', async () => {
  const w = world({ 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay({ mode: 'events-then-hang' }) })
  w.relays['wss://a'].hold(feedsList(range(1, 5), 2000)); w.relays['wss://b'].hold(feedsList(range(1, 4), 1000))
  const r = await S.fetchFavorites(pk, deps(w, makeStore()))
  assert.equal(r.trusted, false)
  await settle()
  assert.equal(w.relays['wss://b'].received.length, 0)
})

await check('old copy: a list dated past the slack is not spread', async () => {
  const w = twoRelays()
  w.relays['wss://a'].hold(feedsList(range(1, 5), clock + 86400)); w.relays['wss://b'].hold(feedsList(range(1, 4), 1000))
  await S.fetchFavorites(pk, deps(w, makeStore()))
  await settle()
  assert.equal(w.relays['wss://b'].received.length, 0)
})

await check('old copy: someone else\'s list (a read with no store, the /booster page) is not sent anywhere', async () => {
  const w = twoRelays()
  w.relays['wss://a'].hold(feedsList(range(1, 5), 2000)); w.relays['wss://b'].hold(feedsList(range(1, 4), 1000))
  await S.fetchFavorites(pk, deps(w, null))
  await settle()
  assert.equal(w.relays['wss://b'].received.length, 0)
})

await check('old copy: when this browser\'s copy is newer than every relay, the read sends nothing (the next publish does)', async () => {
  const w = twoRelays()
  const store = makeStore()
  w.relays['wss://a'].hold(feedsList(range(1, 4), 1500)); w.relays['wss://b'].hold(feedsList(range(1, 3), 1000))
  S.saveCopy(store, pk, feedsList(range(1, 6), 2000), 6)
  const r = await S.fetchFavorites(pk, deps(w, store))
  assert.equal(r.trusted, true)
  await settle()
  for (const x of Object.values(w.relays)) assert.equal(x.received.length, 0)
})

await check('old copy: a relay that refuses is not sent the same event again on the next read; OK false is no error', async () => {
  const w = world({ 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay({ reject: 'blocked: too large' }) })
  const NEW = feedsList(range(1, 5), 2000)
  w.relays['wss://a'].hold(NEW); w.relays['wss://b'].hold(feedsList(range(1, 4), 1000))
  const store = makeStore()
  const r1 = await S.fetchFavorites(pk, deps(w, store))
  await settle()
  const r2 = await S.fetchFavorites(pk, deps(w, store))
  await settle()
  assert.equal(r1.trusted && r2.trusted, true)
  assert.equal(w.relays['wss://b'].received.length, 1, 'sent once this page session')
})

await check('old copy: a version two back that the shrink check never counted is not overwritten (81, then 2, then 3, private, fresh browser)', async () => {
  const w = world({ 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay(), 'wss://c': new FakeRelay() })
  const priv = async (n, at) => list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private']],
    await encrypt(M.encodePlaintext([['medium', 'podcast'], ...range(1, n).map((k) => ['i', fid(k)])])), at)
  const v81 = await priv(81, 1000)
  const v2 = await priv(2, 2000)
  const v3 = await priv(3, 3000)
  w.relays['wss://a'].hold(v81); w.relays['wss://b'].hold(v2); w.relays['wss://c'].hold(v3)
  const r = await S.fetchFavorites(pk, deps(w, makeStore(), { readRelays: ['wss://a', 'wss://b', 'wss://c'] }))
  assert.equal(r.trusted, true)
  await settle()
  assert.equal(w.relays['wss://a'].received.length, 0, 'the 81 stay on their relay')
  assert.equal(w.relays['wss://a'].held.get(10333).id, v81.id)
})

await check('old copy: a relay holding a version older than this browser\'s copy is sent nothing (no guard compares it)', async () => {
  const w = world({ 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay(), 'wss://c': new FakeRelay() })
  const store = makeStore()
  const NEW = feedsList(range(1, 6), 3000)
  S.saveCopy(store, pk, feedsList(range(1, 5), 2000), 5)
  const sealedOld = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private']], await encrypt(M.encodePlaintext([['i', fid(1)]])), 1000)
  w.relays['wss://a'].hold(NEW); w.relays['wss://b'].hold(NEW); w.relays['wss://c'].hold(sealedOld)
  const r = await S.fetchFavorites(pk, deps(w, store, { readRelays: ['wss://a', 'wss://b', 'wss://c'] }))
  assert.equal(r.trusted, true)
  await settle()
  assert.equal(w.relays['wss://c'].received.length, 0)
  assert.equal(w.relays['wss://c'].held.get(10333).id, sealedOld.id)
})

// Reed's two repros on PR #5 (2026-12-23): the first read saves a wipe as this
// browser's copy with no card, because the full list was not reached or not
// opened. An older version on a relay can then be the last good copy.
await check('[Reed 1] old copy: twenty on a relay the first read did not reach are not overwritten by the wipe on the second', async () => {
  const w = world({ 'wss://a': new FakeRelay({ mode: 'hang' }), 'wss://b': new FakeRelay(), 'wss://c': new FakeRelay() })
  const store = makeStore()
  const readRelays = ['wss://a', 'wss://b', 'wss://c']
  const full = feedsList(range(1, 20), 1000)
  const wiped = feedsList([1], 2000)
  w.relays['wss://a'].hold(full); w.relays['wss://b'].hold(wiped); w.relays['wss://c'].hold(wiped)
  const r1 = await S.fetchFavorites(pk, deps(w, store, { readRelays }))
  assert.equal(r1.trusted, true, 'two relays answered')
  assert.equal(r1.shrunk, null, 'nothing to compare the wipe with')
  assert.equal(S.loadCopy(store, pk, verifyEvent)?.event.id, wiped.id, 'the wipe is this browser\'s copy now')
  w.relays['wss://a'].mode = 'ok'
  const r2 = await S.fetchFavorites(pk, deps(w, store, { readRelays }))
  assert.equal(r2.trusted, true)
  assert.equal(r2.relays.find((x) => x.url === 'wss://a')?.status, 'answered', 'relay a answered this time')
  await settle()
  assert.equal(w.relays['wss://a'].received.length, 0, 'relay a is sent nothing')
  assert.equal(w.relays['wss://a'].held.get(10333).id, full.id, 'relay a keeps the twenty')
})

await check('[Reed 2] old copy: 81, then 2, then 3, all private, read twice in one browser: the 81 stay after both reads', async () => {
  const w = world({ 'wss://a': new FakeRelay(), 'wss://b': new FakeRelay(), 'wss://c': new FakeRelay() })
  const store = makeStore()
  const priv = async (n, at) => list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private']],
    await encrypt(M.encodePlaintext([['medium', 'podcast'], ...range(1, n).map((k) => ['i', fid(k)])])), at)
  const v81 = await priv(81, 1000)
  const v3 = await priv(3, 3000)
  w.relays['wss://a'].hold(v81); w.relays['wss://b'].hold(await priv(2, 2000)); w.relays['wss://c'].hold(v3)
  for (const load of ['first', 'second']) {
    const r = await S.fetchFavorites(pk, deps(w, store, { readRelays: ['wss://a', 'wss://b', 'wss://c'] }))
    assert.equal(r.trusted, true)
    await settle()
    assert.equal(w.relays['wss://a'].received.length, 0, `the ${load} load sends relay a nothing`)
    assert.equal(w.relays['wss://a'].held.get(10333).id, v81.id, `the 81 stay after the ${load} load`)
    assert.equal(S.loadCopy(store, pk, verifyEvent)?.event.id, v3.id, 'the 3 are this browser\'s copy')
  }
})

await check('old copy: a heart on a list a stale relay holds still publishes, and every relay ends on the new list', async () => {
  const w = twoRelays()
  const store = makeStore()
  w.relays['wss://a'].hold(feedsList(range(1, 5), 2000)); w.relays['wss://b'].hold(feedsList(range(1, 4), 1000))
  const r = await S.syncFavorites(addFeed(fid(6)), deps(w, store))
  assert.equal(r.status, 'published', JSON.stringify(r).slice(0, 200))
  await settle()
  for (const x of Object.values(w.relays)) assert.equal(x.held.get(10333).id, r.event.id)
})

// ---- A playlist favorite (round three, 2026-12-19): Boost Me Bitch writes a
// feed entry in a ["medium","musicL"] run. The vendored merge and this writer
// must carry it untouched, public and private, through a merge and a Put back:
// the run kept, its medium's case kept (a lowered "musicl" would open a second
// run beside BMB's), every other entry byte for byte.
const PL1 = 'podcast:guid:8a9e6834-f8cc-4b85-ac85-2cc718f6d04f'
const PL2 = 'podcast:guid:c4194418-e8f0-4737-bfd3-ea31e3e170b7'
const ALB = 'podcast:guid:cccccccc-0000-0000-0000-000000000003'
const bmbShaped = () => [
  ['alt', 'PC 2.0 Favorites'],
  ['medium', 'podcast'], ['i', FEED], ['i', FEED, ITEM],
  ['medium', 'musicL'], ['i', PL1],
  ['medium', 'music'], ['i', ALB],
]
const runOf = (tags, id) => {
  let medium = null
  for (const t of tags) {
    if (t[0] === 'medium') medium = t[1]
    else if (t[0] === 'i' && t[1] === id && t.length === 2) return medium
  }
  return undefined
}
const mediums = (tags) => tags.filter((t) => t[0] === 'medium').map((t) => t[1])

await check('[playlists] a public musicL entry survives a merge: one musicL run, its case kept, every other entry unchanged', async () => {
  const w = twoRelays()
  hold(w, list(bmbShaped(), '', 1000))
  const r = await S.syncFavorites(addFeed(FEED2), deps(w, makeStore()))
  assert.equal(r.status, 'published', JSON.stringify(r).slice(0, 200))
  assert.equal(runOf(r.event.tags, PL1), 'musicL', 'the playlist stays in its musicL run')
  assert.deepEqual(mediums(r.event.tags).filter((m) => /^music/i.test(m)).sort(), ['music', 'musicL'], 'one run each, no "musicl"')
  for (const t of bmbShaped().filter((x) => x[0] === 'i')) assert.ok(r.event.tags.some((u) => JSON.stringify(u) === JSON.stringify(t)), `${t.join(' ')} unchanged`)
  assert.equal(runOf(r.event.tags, ALB), 'music')
})

await check('[playlists] the heart adds a playlist INTO the existing musicL run, and removes it cleanly', async () => {
  const w = twoRelays()
  hold(w, list(bmbShaped(), '', 1000))
  const store = makeStore()
  const add = await S.syncFavorites({ op: 'add', kind: 'feed', id: PL2, medium: 'musicL' }, deps(w, store))
  assert.equal(add.status, 'published', JSON.stringify(add).slice(0, 200))
  assert.equal(runOf(add.event.tags, PL2), 'musicL')
  assert.equal(mediums(add.event.tags).filter((m) => m === 'musicL').length, 1, 'one musicL run, not a second')
  clock += 10
  const rm = await S.syncFavorites({ op: 'remove', kind: 'feed', id: PL2, medium: 'musicL' }, deps(w, store))
  assert.equal(rm.status, 'published', JSON.stringify(rm).slice(0, 200))
  assert.equal(runOf(rm.event.tags, PL2), undefined)
  assert.equal(runOf(rm.event.tags, PL1), 'musicL', 'the other playlist stays')
})

await check('[playlists] a PRIVATE musicL entry survives a merge, inside the encrypted half, case kept', async () => {
  const w = twoRelays()
  const inside = M.encodePlaintext(bmbShaped().filter((t) => t[0] !== 'alt'))
  hold(w, list([['alt', 'PC 2.0 Favorites'], ['visibility', 'private']], await encrypt(inside), 1000))
  const r = await S.syncFavorites(addFeed(FEED2), deps(w, makeStore()))
  assert.equal(r.status, 'published', JSON.stringify(r).slice(0, 200))
  assert.deepEqual(iTags(r.event), [], 'nothing disclosed into the public half')
  const after = M.decodePlaintext(await decrypt(r.event.content))
  assert.equal(runOf(after, PL1), 'musicL')
  assert.ok(!mediums(after).includes('musicl'))
})

await check('[playlists] Put back restores a list holding a musicL entry byte for byte', async () => {
  const w = twoRelays()
  const store = makeStore()
  const before = list([...bmbShaped(), ['medium', 'podcast'], ...range(1, 20).map((n) => ['i', fid(n)])], '', 1000)
  hold(w, before)
  await visit(w, store)
  const wiped = feedsList([1], 2000)
  hold(w, wiped)
  const card = await S.syncFavorites(addFeed(fid(50)), deps(w, store))
  assert.equal(card.status, 'shrunk')
  const r = await S.restoreFavorites({ from: before, expect: wiped.id, adds: [] }, deps(w, store))
  assert.equal(r.status, 'published', JSON.stringify(r).slice(0, 200))
  assert.deepEqual(r.event.tags, before.tags, 'the earlier tags, musicL run included, byte for byte')
})

// ---- an album and one of its songs (2026-12-25, the Coordinator's finding).
// NDK's mergeTags drops a tag that is a prefix of another, so a signer path
// through NDKEvent turned ['i', FEED] + ['i', FEED, ITEM] into the pair alone:
// the album was lost on any heart press. The main path now refuses a signed
// list that is not the planned one, and the widget signs 10333 as given.
const ndkCollapse = (tags) => {
  const out = []
  for (const t of tags) {
    const i = out.findIndex((o) => o.every((v, n) => v === t[n]) || t.every((v, n) => v === o[n]))
    if (i < 0) out.push(t)
    else if (t.length >= out[i].length) out[i] = t
  }
  return out
}
await check('[album and song] a heart press keeps a whole album beside one of its songs', async () => {
  const w = twoRelays()
  const store = makeStore()
  const before = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['i', FEED], ['i', FEED, ITEM]], '', 1000)
  hold(w, before)
  const r = await S.syncFavorites(addFeed(FEED2), deps(w, store))
  assert.equal(r.status, 'published', JSON.stringify(r).slice(0, 200))
  assert.ok(iTags(r.event).some((t) => t.length === 2 && t[1] === FEED), 'the album is still a favorite')
  assert.ok(iTags(r.event).some((t) => t.length === 3 && t[1] === FEED && t[2] === ITEM), 'so is its song')
  assert.ok(iTags(r.event).some((t) => t[1] === FEED2), 'and the new one is added')
})
await check('[album and song] a signer that changes the list is refused on the main path, and nothing is sent', async () => {
  const w = twoRelays()
  const store = makeStore()
  const before = list([['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['i', FEED], ['i', FEED, ITEM]], '', 1000)
  hold(w, before)
  const r = await S.syncFavorites(addFeed(FEED2), deps(w, store, { sign: async (t) => sign({ ...t, tags: ndkCollapse(t.tags) }) }))
  assert.equal(r.status, 'sign-failed')
  assert.equal(r.reason, 'signer changed the list')
  assert.equal(w.relays['wss://a'].published.length, 0)
  assert.equal(w.relays['wss://b'].published.length, 0)
})
await check('[album and song] the widget signs a 10333 through NDK without its tag generation, and NDK then keeps both tags', async () => {
  const src = readFileSync(path.join(here, '../login-widget/src/index.jsx'), 'utf8')
  const body = src.slice(src.indexOf('async signEvent(template)'), src.indexOf('async publishEvent(signedEvent)'))
  assert.match(body, /signWithTimeout\(ev, undefined, template\.kind === 10333 \? \{ skipContentTagging: true \} : undefined\)/, 'signEvent skips content tagging for a favorites list')
  const ndkSrc = readFileSync(path.join(here, '../login-widget/src/lib/ndk.js'), 'utf8')
  assert.match(ndkSrc, /export async function signWithTimeout\(event, timeoutMs = SIGN_TIMEOUT_MS, opts = undefined\)[\s\S]{0,120}event\.sign\(undefined, opts\)/, 'signWithTimeout passes the options to NDK')
  const { NDKEvent } = await import(pathToFileURL(path.join(here, '../login-widget/node_modules/@nostr-dev-kit/ndk/dist/index.mjs')).href)
  const tags = [['alt', 'PC 2.0 Favorites'], ['i', FEED], ['i', FEED, ITEM]]
  const ev = new NDKEvent(undefined, { kind: 10333, content: '', tags: tags.map((t) => [...t]), created_at: 1000, pubkey: pk })
  const raw = await ev.toNostrEvent(pk, { skipContentTagging: true })
  assert.deepEqual(raw.tags, tags, 'the tags are signed exactly as planned')
})

console.log(failures ? `\n${failures} FAILED` : '\nall passed')
process.exit(failures ? 1 : 0)

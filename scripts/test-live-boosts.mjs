#!/usr/bin/env node
// Live boosts (`assets/js/live-boosts.js`, Reed 2026-12-14): a boost shows in
// the lists the moment it reaches OnlyBoosts' relay, and the index decides
// what may show. Driven against a scripted relay socket, a scripted index
// (`/api/v1/boosts?id=`) and a manual clock, with real keys signing real
// events. The shipped module is imported with its one absolute import
// repointed. Nothing here touches the network.
//
//   - the collector's droppable keys, read out of dedupe.py and clients.py,
//     equal RELAY_PUBLISHER_KEYS
//   - recordFromEvent: what counts as a boost, the figure, the guids
//   - the watcher: index first; a relay bot's copy never shows until the index
//     has it; anyone else's shows at once and is confirmed or taken back; the
//     window, the signature, the cap, the follow-set filter, visibility
//   - the four lists are wired to it (text scan)
//
// node scripts/test-live-boosts.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { finalizeEvent, generateSecretKey, getPublicKey } from '../login-widget/node_modules/nostr-tools/lib/esm/index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const NT = pathToFileURL(path.join(root, 'login-widget/node_modules/nostr-tools/lib/esm/index.js')).href
const dataUrl = (src) => 'data:text/javascript;base64,' + Buffer.from(src, 'utf8').toString('base64')
const read = (p) => readFileSync(path.join(root, p), 'utf8')

const liveSrc = read('assets/js/live-boosts.js')
assert.match(liveSrc, /from '\/assets\/widgets\/nostr-tools\.js\?v=ob-v\d+'/, 'the nostr-tools import is stamped')
const L = await import(dataUrl(liveSrc.replace(/from '\/assets\/widgets\/nostr-tools\.js[^']*'/, `from '${NT}'`)))

let failures = 0
let passed = 0
const check = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`) }
  catch (e) { failures++; console.log(`FAIL ${name}\n     ${String(e.stack ?? e.message).split('\n').slice(0, 3).join(' / ')}`) }
}

// ── fixtures ────────────────────────────────────────────────────────────
const SHOW = '7c6f7875-2b73-491e-b32c-e2c8d6e91d53'
const ITEM = '7140a3ca-8d28-43f3-8255-016e1e8e2a85'
const NOW = 1_797_200_000
const member = generateSecretKey()
const MEMBER = getPublicKey(member)
const stranger = generateSecretKey()
// A relay bot's key cannot be signed for here; the watcher reads the pubkey
// and the signature check is stubbed for those cases (`verify` dep).
const CANDR = '978bbd44d918cc998c21f63150171046ae1173bbea1b7d1c6500d82b1063ed36'

function boostEvent({ sk = member, created_at = NOW, amount = '21000', tags = null, content = 'great show' } = {}) {
  return finalizeEvent({
    kind: 1, created_at, content,
    tags: tags ?? [
      ['i', `podcast:guid:${SHOW}`], ['k', 'podcast:guid'],
      ['i', `podcast:item:guid:${ITEM}`], ['k', 'podcast:item:guid'],
      ['t', 'boost'], ...(amount ? [['amount', amount]] : []), ['client', 'onlyboosts.social'],
    ],
  }, sk)
}
const fakeSigned = (over) => ({ ...boostEvent(), ...over })

// A relay socket the test drives: it records what the module sends, and the
// test pushes EVENT/EOSE/CLOSED frames in.
class FakeSocket {
  static all = []
  constructor(url) { this.url = url; this.sent = []; this.closed = false; FakeSocket.all.push(this); queueMicrotask(() => this.onopen?.()) }
  send(s) { this.sent.push(JSON.parse(s)) }
  close() { this.closed = true; queueMicrotask(() => this.onclose?.()) }
  get subId() { return this.sent.find((m) => m[0] === 'REQ')?.[1] }
  push(ev) { this.onmessage?.({ data: JSON.stringify(['EVENT', this.subId, ev]) }) }
  frame(...m) { this.onmessage?.({ data: JSON.stringify(m) }) }
}

// The index: `answers[id]` is a list of replies, one per lookup in order
// ('miss', 'error', or a row); the last repeats.
function fakeIndex(answers = {}, meta = {}) {
  const calls = []
  const fetch = async (url) => {
    calls.push(url)
    const u = new URL(url, 'https://onlyboosts.social')
    if (u.pathname === '/api/v1/boosts') {
      const id = u.searchParams.get('id')
      const list = answers[id] || ['miss']
      const n = calls.filter((c) => c.includes(`id=${id}`)).length - 1
      const a = list[Math.min(n, list.length - 1)]
      if (a === 'error') return { ok: false, status: 503, json: async () => ({}) }
      return { ok: true, json: async () => ({ count: a === 'miss' ? 0 : 1, boosts: a === 'miss' ? [] : [a] }) }
    }
    if (u.pathname.startsWith('/api/v1/episodes/')) {
      return meta.episode ? { ok: true, json: async () => ({ episode: meta.episode }) } : { ok: false, json: async () => ({}) }
    }
    if (u.pathname.startsWith('/api/v1/podcasts/')) {
      return meta.show ? { ok: true, json: async () => ({ show: meta.show }) } : { ok: false, json: async () => ({}) }
    }
    return { ok: false, json: async () => ({}) }
  }
  return { fetch, calls }
}

// A manual clock for the module's timers.
function clock() {
  let t = 0
  const timers = []
  return {
    setTimeout: (fn, ms) => { const h = { at: t + ms, fn }; timers.push(h); return h },
    clearTimeout: (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1) },
    async advance(ms) {
      const end = t + ms
      for (;;) {
        await flush()
        timers.sort((a, b) => a.at - b.at)
        const next = timers[0]
        if (!next || next.at > end) break
        timers.shift()
        t = next.at
        next.fn()
      }
      t = end
      await flush()
    },
    pending: () => timers.length,
  }
}
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)) }

function harness({ answers, meta, accept, isActive, known, verify, filter, since = NOW - 600, confirmAfterMs = [0, 10, 20, 30], doc } = {}) {
  FakeSocket.all = []
  const idx = fakeIndex(answers, meta)
  const c = clock()
  const out = { added: [], confirmed: [], expired: [] }
  const w = L.watchLiveBoosts({
    filter, since, accept, isActive, known,
    onAdd: (rec, o) => out.added.push({ rec, ...o }),
    onConfirm: (rec) => out.confirmed.push(rec),
    onExpire: (id) => out.expired.push(id),
    deps: {
      WebSocket: FakeSocket, fetch: idx.fetch, now: () => NOW + 5,
      setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, confirmAfterMs,
      document: doc || null, ...(verify ? { verify } : {}),
    },
  })
  return { w, idx, c, out, sock: () => FakeSocket.all[FakeSocket.all.length - 1] }
}
const indexRow = (id, extra = {}) => ({ id, ts: NOW, sats: 21, msg: 'great show', booster: { pk: MEMBER, npub: 'npub1x', name: 'Reed' }, podcast: { guid: SHOW, title: 'Chad and Reeds Podcast' }, episode: { guid: ITEM, title: '017. Poverty Buttons' }, client_app: { id: 'onlyboosts' }, ...extra })

// ── the droppable keys ──────────────────────────────────────────────────
await check('RELAY_PUBLISHER_KEYS are the keys of dedupe.py RELAY_PUBLISHERS, through clients.py PUBLISHER_PUBKEYS', () => {
  const dedupe = read('bots/global-boost-scan/dedupe.py')
  const clients = read('bots/global-boost-scan/clients.py')
  const slugsSrc = dedupe.match(/^RELAY_PUBLISHERS\s*=\s*\{([^}]*)\}/m)
  assert.ok(slugsSrc, 'RELAY_PUBLISHERS found in dedupe.py')
  const slugs = new Set([...slugsSrc[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]))
  const mapSrc = clients.match(/^PUBLISHER_PUBKEYS\s*=\s*\{([\s\S]*?)^\}/m)
  assert.ok(mapSrc, 'PUBLISHER_PUBKEYS found in clients.py')
  const keyOf = new Map([...mapSrc[1].matchAll(/"([0-9a-f]{64})"\s*:\s*"([^"]+)"/g)].map((m) => [m[2], m[1]]))
  const want = new Set([...slugs].map((s) => { assert.ok(keyOf.has(s), `a key for ${s}`); return keyOf.get(s) }))
  assert.deepEqual([...L.RELAY_PUBLISHER_KEYS].sort(), [...want].sort())
  assert.ok(!L.RELAY_PUBLISHER_KEYS.has('3a87a19c801d57111b0905569225d2b20b39d154fc93bef5a8f2860c409b84d9'), 'our own bot is never droppable')
})

// ── recordFromEvent ─────────────────────────────────────────────────────
await check('a boost note becomes a record in the published shape; the figure is the amount tag in millisats', () => {
  const ev = boostEvent({ amount: '21999' })
  const r = L.recordFromEvent(ev)
  assert.equal(r.id, ev.id); assert.equal(r.ts, NOW); assert.equal(r.sats, 21)
  assert.equal(r.podcast.guid, SHOW); assert.equal(r.episode.guid, ITEM)
  assert.equal(r.booster.pk, MEMBER); assert.equal(r.msg, 'great show')
  assert.deepEqual(r.client_app, { id: 'onlyboosts' }, 'our own client tag names our app, as the index does')
  assert.deepEqual(L.recordFromEvent(boostEvent({ tags: [['i', `podcast:guid:${SHOW}`], ['amount', '1000'], ['client', 'OnlyBoosts Radio']] })).client_app, { id: 'onlyboosts-radio' })
  assert.equal(L.recordFromEvent(boostEvent({ tags: [['i', `podcast:guid:${SHOW}`], ['amount', '1000'], ['client', 'Fountain']] })).client_app, null, 'any other app waits for the index')
  assert.equal(r.live, true)
})
await check('the boost signal: amount, a boost t tag, or a quote; without one it is not a boost', () => {
  const base = [['i', `podcast:guid:${SHOW}`]]
  assert.ok(L.recordFromEvent(boostEvent({ tags: [...base, ['t', 'Boostagram']] })))
  assert.ok(L.recordFromEvent(boostEvent({ tags: [...base, ['q', 'ab'.repeat(32)]] })))
  assert.equal(L.recordFromEvent(boostEvent({ tags: [...base, ['t', 'bitcoin']] })), null)
  const quoted = L.recordFromEvent(boostEvent({ tags: [...base, ['q', 'ab'.repeat(32)]] }))
  assert.equal(quoted.sats, null, 'no amount tag, no figure')
})
await check('Fountain’s shape: no amount, no boost tag, the receipt quoted in the text (a real note, 2026-12-14)', () => {
  const fountain = boostEvent({
    tags: [['k', 'podcast:item:guid'], ['i', `podcast:item:guid:${ITEM}`, 'https://fountain.fm/episode/1zJJ5FN3A9afzTezYx1D'],
      ['k', 'podcast:guid'], ['i', `podcast:guid:${SHOW}`, 'https://fountain.fm/show/51hgGerqfMRRaqT5npXx']],
    content: 'V4V\n\nhttps://fountain.fm/episode/1zJJ5FN3A9afzTezYx1D\n\nnostr:nevent1qvzqqqpxqupzpwrxeemtukuzv62esqjgxg4cmaxrs9sgl7j6tdrufuaturv0wea9qqsfhwh896ape2lkdps8qzkpw22tp0mqkehe87cxpxvg2hexh3w4r4gd04upr',
  })
  const r = L.recordFromEvent(fountain)
  assert.ok(r, 'a Fountain boost is a boost')
  assert.equal(r.podcast.guid, SHOW); assert.equal(r.episode.guid, ITEM); assert.equal(r.sats, null)
  assert.equal(L.recordFromEvent(boostEvent({ tags: [['i', `podcast:guid:${SHOW}`]], content: 'just a note about a show' })), null)
})
await check('a bug report, a reply and a non-podcast note are not boosts', () => {
  assert.equal(L.recordFromEvent(boostEvent({ tags: [['t', 'onlyboosts-alpha'], ['client', 'onlyboosts']] })), null)
  assert.equal(L.recordFromEvent({ ...boostEvent(), kind: 7 }), null)
  assert.equal(L.recordFromEvent(boostEvent({ tags: [['i', 'isbn:123'], ['amount', '1000']] })), null)
})
await check('a figure over the 5,000,000-sat cap is no figure', () => {
  assert.equal(L.recordFromEvent(boostEvent({ amount: String(5_000_001 * 1000) })).sats, null)
  assert.equal(L.recordFromEvent(boostEvent({ amount: String(5_000_000 * 1000) })).sats, 5_000_000)
})

// ── the watcher ─────────────────────────────────────────────────────────
await check('the REQ: one subscription to our relay, kind 1, the window, the page filter', async () => {
  const h = harness({ filter: { '#i': [`podcast:guid:${SHOW}`] } })
  await h.c.advance(0)
  const s = h.sock()
  assert.equal(s.url, 'wss://relay.onlyboosts.social')
  const req = s.sent.find((m) => m[0] === 'REQ')
  assert.deepEqual(req[2].kinds, [1]); assert.equal(req[2].since, NOW + 5 - L.LIVE_LOOKBACK_SECS)
  assert.deepEqual(req[2]['#i'], [`podcast:guid:${SHOW}`])
  assert.equal(FakeSocket.all.length, 1)
  h.w.stop()
})
await check('in the index already: the index row is the card, at once, confirmed', async () => {
  const ev = boostEvent()
  const h = harness({ answers: { [ev.id]: [indexRow(ev.id)] } })
  await h.c.advance(0); h.sock().push(ev); await h.c.advance(0)
  assert.equal(h.out.added.length, 1)
  assert.equal(h.out.added[0].confirmed, true)
  assert.equal(h.out.added[0].rec.client_app.id, 'onlyboosts')
  assert.equal(h.c.pending(), 0, 'nothing left to check')
  h.w.stop()
})
await check('a member’s boost the index has not got: shown at once off the note, with the catalogue’s titles, then replaced by the index row', async () => {
  const ev = boostEvent()
  const h = harness({
    answers: { [ev.id]: ['miss', 'miss', indexRow(ev.id)] },
    meta: { episode: { title: '017. Poverty Buttons', show: { guid: SHOW, title: 'Chad and Reeds Podcast', img: 'https://x/y.jpg' } } },
  })
  await h.c.advance(0); h.sock().push(ev); await h.c.advance(0)
  assert.equal(h.out.added.length, 1)
  const first = h.out.added[0]
  assert.equal(first.confirmed, false)
  assert.equal(first.rec.episode.title, '017. Poverty Buttons')
  assert.equal(first.rec.podcast.title, 'Chad and Reeds Podcast')
  assert.ok(first.rec.booster.npub.startsWith('npub1'))
  await h.c.advance(30)
  assert.equal(h.out.confirmed.length, 1)
  assert.equal(h.out.confirmed[0].id, ev.id)
  assert.equal(h.out.expired.length, 0)
  h.w.stop()
})
await check('the index never takes it: the card is taken back after the last definite miss', async () => {
  const ev = boostEvent()
  const h = harness({ answers: { [ev.id]: ['miss'] } })
  await h.c.advance(0); h.sock().push(ev); await h.c.advance(100)
  assert.equal(h.out.added.length, 1)
  assert.deepEqual(h.out.expired, [ev.id])
  h.w.stop()
})
await check('an index that could not be asked last time never takes a card back', async () => {
  const ev = boostEvent()
  const h = harness({ answers: { [ev.id]: ['miss', 'miss', 'miss', 'error'] } })
  await h.c.advance(0); h.sock().push(ev); await h.c.advance(100)
  assert.equal(h.out.added.length, 1)
  assert.equal(h.out.expired.length, 0)
  h.w.stop()
})
await check('a relay bot’s copy never shows until the index has it, and then as the index row', async () => {
  const ev = fakeSigned({ pubkey: CANDR, id: 'cd'.repeat(32) })
  const h = harness({ answers: { [ev.id]: ['miss', 'miss', indexRow(ev.id, { booster: { pk: CANDR } })] }, verify: () => true })
  await h.c.advance(0); h.sock().push(ev); await h.c.advance(0)
  assert.equal(h.out.added.length, 0, 'nothing while the index lacks it')
  await h.c.advance(30)
  assert.equal(h.out.added.length, 1)
  assert.equal(h.out.added[0].confirmed, true)
  assert.equal(h.out.confirmed.length, 0)
  h.w.stop()
})
await check('a relay bot’s copy the duplicate filter drops never appears and is never “taken back”', async () => {
  const ev = fakeSigned({ pubkey: CANDR, id: 'ce'.repeat(32) })
  const h = harness({ answers: { [ev.id]: ['miss'] }, verify: () => true })
  await h.c.advance(0); h.sock().push(ev); await h.c.advance(100)
  assert.equal(h.out.added.length, 0)
  assert.equal(h.out.expired.length, 0)
  h.w.stop()
})
await check('a bad signature, a note before the window or from the future, and a second copy are dropped', async () => {
  const good = boostEvent()
  const forged = { ...boostEvent({ content: 'x' }), content: 'tampered' }
  const old = boostEvent({ created_at: NOW - 601 })
  const future = boostEvent({ created_at: NOW + 5 + 301 })
  const h = harness()
  await h.c.advance(0)
  for (const ev of [forged, old, future, good, good]) h.sock().push(ev)
  await h.c.advance(0)
  assert.deepEqual(h.out.added.map((a) => a.rec.id), [good.id])
  h.w.stop()
})
await check('a forged copy carrying a real note’s id does not shadow the real note', async () => {
  const real = boostEvent({ content: 'the real one' })
  const forged = { ...real, content: 'forged' }
  const h = harness()
  await h.c.advance(0); h.sock().push(forged); h.sock().push(real); await h.c.advance(0)
  assert.deepEqual(h.out.added.map((a) => a.rec.msg), ['the real one'])
  h.w.stop()
})
await check('the page’s own scope (the Follows feed’s follow set) is applied before anything is asked', async () => {
  const mine = boostEvent()
  const theirs = boostEvent({ sk: stranger })
  const h = harness({ accept: (rec) => rec.booster.pk === MEMBER })
  await h.c.advance(0); h.sock().push(theirs); h.sock().push(mine); await h.c.advance(0)
  assert.deepEqual(h.out.added.map((a) => a.rec.id), [mine.id])
  assert.ok(!h.idx.calls.some((u) => u.includes(theirs.id)), 'no lookup for a note out of scope')
  h.w.stop()
})
await check('a note the list already holds is skipped before anything is asked', async () => {
  const held = boostEvent({ content: 'already on the page' })
  const fresh = boostEvent({ content: 'new' })
  const h = harness({ known: (id) => id === held.id })
  await h.c.advance(0); h.sock().push(held); h.sock().push(fresh); await h.c.advance(0)
  assert.deepEqual(h.out.added.map((a) => a.rec.id), [fresh.id])
  assert.ok(!h.idx.calls.some((u) => u.includes(held.id)))
  h.w.stop()
})
await check('a list that has gone lets go of its socket at the next note', async () => {
  let active = true
  const h = harness({ isActive: () => active })
  await h.c.advance(0)
  active = false
  h.sock().push(boostEvent()); await h.c.advance(0)
  assert.equal(h.out.added.length, 0)
  assert.equal(h.sock().closed, true)
  h.w.stop()
})
await check('an episode of a show the note does not name lends nothing; one it names becomes the card’s show', async () => {
  const other = { title: 'Wrong Episode', show: { guid: 'ffffffff-0000-0000-0000-000000000000', title: 'Wrong Show' } }
  const r1 = await L.enrichRecord(L.recordFromEvent(boostEvent()), fakeIndex({}, { episode: other, show: { guid: SHOW, title: 'Right Show' } }).fetch)
  assert.equal(r1.episode.title, null)
  assert.equal(r1.podcast.title, 'Right Show')
  const SONG = 'aaaaaaaa-1111-2222-3333-444444444444'
  const songNote = boostEvent({ tags: [['i', `podcast:guid:${SHOW}`], ['i', `podcast:item:guid:${ITEM}`], ['i', `podcast:guid:${SONG}`], ['amount', '1000']] })
  const r2 = await L.enrichRecord(L.recordFromEvent(songNote), fakeIndex({}, { episode: { title: 'The Song', show: { guid: SONG, title: 'The Album' } } }).fetch)
  assert.equal(r2.episode.title, 'The Song')
  assert.equal(r2.podcast.guid, SONG)
  assert.equal(r2.podcast.title, 'The Album')
})
await check('a song inside an episode is named at once: the catalogue first, the note’s 🎵 line on a miss, never on the song’s side', async () => {
  const SONG = 'aaaaaaaa-1111-2222-3333-444444444444'
  const SONG_ITEM = 'bbbbbbbb-1111-2222-3333-444444444444'
  const tags = [['i', `podcast:guid:${SHOW}`], ['i', `podcast:item:guid:${ITEM}`], ['i', `podcast:guid:${SONG}`], ['i', `podcast:item:guid:${SONG_ITEM}`], ['amount', '37000']]
  const content = '⚡Boosted 37 sats 📱 via onlyboosts.social\n\ntesting\n\n🎵 Step - Zero - The Band\nhttps://onlyboosts.social/episode/x'
  const host = { title: 'Episode 19', show: { guid: SHOW, title: 'The Show' } }
  const fetchWith = (song) => async (url) => {
    const u = new URL(url, 'https://onlyboosts.social')
    if (u.pathname === `/api/v1/episodes/${ITEM}`) return { ok: true, json: async () => ({ episode: host }) }
    if (u.pathname === `/api/v1/episodes/${SONG_ITEM}`) return song ? { ok: true, json: async () => ({ episode: song }) } : { ok: false, json: async () => ({}) }
    return { ok: false, json: async () => ({}) }
  }
  const rec = L.recordFromEvent(boostEvent({ tags, content }))
  assert.deepEqual(rec.during, { guid: SONG, item: SONG_ITEM, line: { title: 'Step - Zero', artist: 'The Band' } })
  const r1 = await L.enrichRecord(rec, fetchWith({ title: 'Catalogue Title', show: { guid: SONG, title: 'The Album', author: 'Catalogue Artist' } }))
  assert.equal(r1.podcast.guid, SHOW)
  assert.deepEqual(r1.credit, { role: 'host', pct: null, sats: null, other: { guid: SONG, item: SONG_ITEM, sats: null, title: 'Catalogue Title', show: 'The Album', author: 'Catalogue Artist' } })
  const r2 = await L.enrichRecord(L.recordFromEvent(boostEvent({ tags, content })), fetchWith(null))
  assert.equal(r2.credit.other.title, 'Step - Zero')
  assert.equal(r2.credit.other.author, 'The Band')
  assert.equal(r2.credit.other.item, null, 'a song the catalogue does not know is not linked: its page would be the not-found page')
  const wrongShow = await L.enrichRecord(L.recordFromEvent(boostEvent({ tags, content })), fetchWith({ title: 'Elsewhere', show: { guid: SHOW, title: 'x' } }))
  assert.equal(wrongShow.credit.other.title, 'Step - Zero', 'an item of another feed is not the song')
  const bare = await L.enrichRecord(L.recordFromEvent(boostEvent({ tags, content: 'no song line' })), fetchWith(null))
  assert.equal(bare.credit, undefined, 'no catalogue entry and no line: nothing claimed')
  // The host's episode unknown and the show falling to the song's feed: no "During".
  const songSide = L.recordFromEvent(boostEvent({ tags, content }))
  songSide.podcast.guid = SONG
  assert.equal((await L.enrichRecord(songSide, async () => ({ ok: false, json: async () => ({}) }))).credit, undefined)
  // One item, or the same item twice: not a song inside an episode.
  assert.equal(L.recordFromEvent(boostEvent({ tags: tags.slice(0, 3).concat([['amount', '1000']]), content })).during, null)
  assert.equal(L.recordFromEvent(boostEvent({ tags: [...tags.slice(0, 3), ['i', `podcast:item:guid:${ITEM}`], ['amount', '1000']], content })).during, null)
  assert.deepEqual(L.songLineOf('a\n🎵 Solo'), { title: 'Solo', artist: null })
  assert.equal(L.songLineOf('no line'), null)
})
await check('time order: cards arriving out of order land newest first (timeSlot, used by both lists)', () => {
  const list = []
  for (const ts of [100, 300, 200, 50, 300, 250, 400]) list.splice(L.timeSlot(list, ts), 0, ts)
  assert.deepEqual(list, [400, 300, 300, 250, 200, 100, 50])
  assert.equal(L.timeSlot(['300', '200'], 250), 1, 'data-ts strings compare as numbers')
  assert.equal(L.timeSlot([300, 200], 100), 2, 'older than everything: the end')
})
await check('one list takes at most MAX_LIVE cards', async () => {
  const h = harness()
  await h.c.advance(0)
  for (let i = 0; i < L.MAX_LIVE + 5; i++) h.sock().push(boostEvent({ content: `boost ${i}` }))
  await h.c.advance(0)
  assert.equal(h.out.added.length, L.MAX_LIVE)
  h.w.stop()
})
await check('no socket while the list is off screen or the page is hidden; one when it shows; CLOSED ends it', async () => {
  let active = false
  const listeners = []
  const doc = { visibilityState: 'visible', addEventListener: (_t, f) => listeners.push(f), removeEventListener: () => {} }
  const h = harness({ isActive: () => active, doc })
  await h.c.advance(0)
  assert.equal(FakeSocket.all.length, 0)
  active = true; h.w.recheck(); await h.c.advance(0)
  assert.equal(FakeSocket.all.length, 1)
  doc.visibilityState = 'hidden'; listeners.forEach((f) => f()); await h.c.advance(0)
  assert.equal(h.sock().closed, true)
  assert.ok(h.sock().sent.some((m) => m[0] === 'CLOSE'))
  doc.visibilityState = 'visible'; listeners.forEach((f) => f()); await h.c.advance(0)
  assert.equal(FakeSocket.all.length, 2, 'reopened')
  h.sock().frame('CLOSED', h.sock().subId, 'blocked: no')
  await h.c.advance(120000)
  assert.equal(FakeSocket.all.length, 2, 'a refused filter is not asked again')
  h.w.stop()
})
await check('a dropped socket reconnects with backoff while the list is on screen, asking the whole lookback again', async () => {
  const h = harness()
  await h.c.advance(0)
  const ev = boostEvent({ created_at: NOW })
  h.sock().push(ev); await h.c.advance(0)
  h.sock().close(); await h.c.advance(0)
  assert.equal(FakeSocket.all.length, 1)
  await h.c.advance(2000)
  assert.equal(FakeSocket.all.length, 2)
  const req = h.sock().sent.find((m) => m[0] === 'REQ')
  // Never "after the newest note seen": a note signed earlier can be
  // published later, and a relay applies since to live notes too.
  assert.equal(req[2].since, NOW + 5 - L.LIVE_LOOKBACK_SECS)
  h.w.stop()
})
await check('stop() ends the socket and every pending check', async () => {
  const ev = boostEvent()
  const h = harness({ answers: { [ev.id]: ['miss'] } })
  await h.c.advance(0); h.sock().push(ev); await h.c.advance(0)
  assert.ok(h.c.pending() > 0)
  h.w.stop()
  assert.equal(h.c.pending(), 0)
  await h.c.advance(100)
  assert.equal(h.out.expired.length, 0)
})

// ── the lists are wired to it ───────────────────────────────────────────
await check('the Boosts feed: live cards start after the first paint, newest-first only, found again by data-boost-id', () => {
  const src = read('assets/js/boosts-feed.js')
  assert.match(src, /import \{ watchLiveBoosts, timeSlot, LIVE_LOOKBACK_SECS \} from '\/assets\/js\/live-boosts\.js\?v=ob-v\d+'/)
  assert.match(src, /rows\.splice\(timeSlot\(rows\.map\(\(r\) => r\.ts\), b\.ts\), 0, b\)/)
  assert.match(src, /card\.dataset\.ts = String\(b\.ts\)/)
  assert.match(src, /known: \(id\) => liveIndex\(id\) >= 0/)
  assert.match(src, /since: Math\.floor\(Date\.now\(\) \/ 1000\) - LIVE_LOOKBACK_SECS,/)
  assert.match(src, /paint\(\)\n  startLive\(\)/)
  assert.match(src, /card\.dataset\.boostId = b\.id/)
  assert.match(src, /if \(sortKey !== 'recent'\) \{ held\.push\(b\); return \}/)
  assert.match(src, /fn\(\)\n    mergeHeld\(\)/)
  assert.match(src, /accept: \(rec\) => !followSet \|\| followSet\.has\(rec\.booster\.pk\)/)
  // `held` is read by apply and the live handlers; declared before either runs.
  assert.ok(src.indexOf('let held = []') < src.indexOf('async function apply('))
})
await check('the detail pages: each section gets its subject’s filter', () => {
  assert.match(read('assets/js/show-page.js'), /startLiveBoosts\(boostSection, \{ '#i': \[`podcast:guid:\$\{SHOW\.guid\}`\] \}\)/)
  assert.match(read('assets/js/episode-page.js'), /startLiveBoosts\(boostSection, \{ '#i': \[`podcast:item:guid:\$\{guid\}`\] \}\)/)
  assert.match(read('assets/js/booster-page.js'), /startLiveBoosts\(boostSection, \{ authors: \[PK\] \}\)/)
  const bs = read('assets/js/boost-section.js')
  assert.match(bs, /return \{ setShow, live: \{ add: addLive, confirm: confirmLive, expire: expireLive, known: knownLive \} \}/)
  assert.match(bs, /const slot = timeSlot\(cards\.map\(\(el\) => el\.dataset\.ts\), row\.created_at\)/)
  assert.match(bs, /since: Math\.floor\(Date\.now\(\) \/ 1000\) - LIVE_LOOKBACK_SECS,\n    known: live\.known,/)
  assert.match(bs, /for \(const r of liveRows\) if \(!rows\.some/)
  assert.match(bs, /function newestFirst\(\) \{ return sortKey === 'recent' && !query && !showGuid \}/)
})
await check('the service worker never stores an index-membership check', () => {
  const sw = read('sw.js')
  assert.match(sw, /function isIndexMembershipCheck\(url\) \{\n  return url\.pathname === '\/api\/v1\/boosts' && url\.searchParams\.has\('id'\);/)
  assert.match(sw, /if \(isIndexMembershipCheck\(url\)\) return; \/\/ network only, never cached/)
})
await check('the money and index endpoints are untouched: nothing under functions/ imports the module', () => {
  for (const f of ['functions/api/v1/boosts.js', 'functions/api/v1/_common.js']) {
    assert.ok(!read(f).includes('live-boosts'), f)
  }
})

console.log(failures ? `\n${failures} failed, ${passed} passed` : `\n${passed} checks passed.`)
process.exit(failures ? 1 : 0)

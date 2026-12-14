#!/usr/bin/env node
// The favorites relay reader (`assets/js/favorites-read.js`), driven against
// SCRIPTED relays: a fake socket per URL that answers, hangs, refuses, never
// connects, drops, forges or disagrees. The shipped module is imported with
// its one absolute import (the nostr-tools bundle) rewritten to the same
// library out of login-widget/node_modules, so the signature check is real
// and the events are really signed. Nothing here touches the network.
//
// node scripts/test-favorites-read.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent } from '../login-widget/node_modules/nostr-tools/lib/esm/index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const NT = pathToFileURL(path.join(root, 'login-widget/node_modules/nostr-tools/lib/esm/index.js')).href

// Import the SHIPPED source with its bundle import repointed.
const src = readFileSync(path.join(root, 'assets/js/favorites-read.js'), 'utf8')
assert.match(src, /from '\/assets\/widgets\/nostr-tools\.js\?v=ob-v\d+'/, 'the bundle import is stamped')
assert.match(src, /from '\/assets\/js\/favorites-merge\.js\?v=ob-v\d+'/, 'the merge import is stamped')
// A data: URL rather than a temp file: the module's imports are absolute,
// so nothing inside it needs a directory to resolve against.
const MERGE_URL = pathToFileURL(path.join(root, 'assets/js/favorites-merge.js')).href
const rewritten = src
  .replace(/from '\/assets\/widgets\/nostr-tools\.js[^']*'/, `from '${NT}'`)
  .replace(/from '\/assets\/js\/favorites-merge\.js[^']*'/, `from '${MERGE_URL}'`)
const R = await import('data:text/javascript;base64,' + Buffer.from(rewritten, 'utf8').toString('base64'))

let failures = 0
const check = async (name, fn) => {
  try { await fn(); console.log(`ok   ${name}`) }
  catch (e) { failures++; console.log(`FAIL ${name}\n     ${String(e.message).split('\n')[0]}`) }
}

// ---- fixtures: real keys, real signatures
const sk = generateSecretKey()
const pk = getPublicKey(sk)
const other = getPublicKey(generateSecretKey())
const list = (created_at, tags = [['alt', 'PC 2.0 Favorites'], ['i', 'podcast:guid:f1']]) =>
  finalizeEvent({ kind: 10333, created_at, tags, content: '' }, sk)
const NEW = list(2000)
const OLD = list(1000)
const FORGED_COPY = { ...list(3000), sig: '0'.repeat(128) }

// ---- a scripted socket. Each URL maps to a script: a list of steps run after
// 'open', or a mode that never opens. Steps: ['event', ev] ['eose'] ['closed', reason]
// ['notice', text] ['drop'] ['hang']
class FakeSocket {
  constructor(script) {
    this.h = {}
    this.sent = []
    this.closed = false
    this.script = script
    setTimeout(() => this.run(), 0)
  }
  addEventListener(k, fn) { (this.h[k] ??= []).push(fn) }
  emit(k, arg) { for (const fn of this.h[k] ?? []) fn(arg) }
  send(s) { this.sent.push(JSON.parse(s)) }
  close() { this.closed = true }
  run() {
    const { mode, steps = [], delayMs = 0 } = this.script
    if (delayMs && !this.waited) { this.waited = true; setTimeout(() => this.run(), delayMs); return }
    if (mode === 'unreachable') { this.emit('error', {}); this.emit('close', {}); return }
    if (mode === 'throw') return
    this.emit('open', {})
    const sub = this.sent[0]?.[1]
    for (const step of steps) {
      if (this.closed) return
      const [op, a] = step
      if (op === 'event') this.emit('message', { data: JSON.stringify(['EVENT', sub, a]) })
      else if (op === 'eose') this.emit('message', { data: JSON.stringify(['EOSE', sub]) })
      else if (op === 'closed') this.emit('message', { data: JSON.stringify(['CLOSED', sub, a]) })
      else if (op === 'notice') this.emit('message', { data: JSON.stringify(['NOTICE', a]) })
      else if (op === 'drop') { this.emit('close', {}); return }
      else if (op === 'hang') return
      else if (op === 'foreign-sub') this.emit('message', { data: JSON.stringify(['EVENT', 'someone-else', a]) })
    }
  }
}
const connectWith = (scripts) => (url) => {
  const s = scripts[url]
  if (!s) throw new Error('no script for ' + url)
  if (s.mode === 'throw') throw new Error('synchronous connect failure')
  return new FakeSocket(s)
}
const read = (scripts, opts = {}) =>
  R.readFavorites(pk, { relays: Object.keys(scripts), timeoutMs: 60, connect: connectWith(scripts), verify: verifyEvent, ...opts })
const status = (r) => Object.fromEntries(r.relays.map((x) => [x.url, x.status]))

// ---- the pure parts
await check('readIsTrustworthy: a quorum answered (2026-10-30: a silent relay no longer degrades)', () => {
  assert.equal(R.readIsTrustworthy({ reached: 2, answered: 2, relayCount: 4 }), true)
  assert.equal(R.readIsTrustworthy({ reached: 3, answered: 2, relayCount: 4 }), true, 'two answers and a hung relay: trusted')
  assert.equal(R.readIsTrustworthy({ reached: 2, answered: 1, relayCount: 4 }), false, 'one answer is not a quorum')
  assert.equal(R.readIsTrustworthy({ reached: 1, answered: 1, relayCount: 4 }), false, 'one answer is not enough in a four-relay set')
  assert.equal(R.readIsTrustworthy({ reached: 1, answered: 1, relayCount: 1 }), true, 'a one-relay set is not untrustworthy by construction')
  assert.equal(R.readIsTrustworthy({ reached: 0, answered: 0, relayCount: 4 }), false, 'offline is not an empty library')
})

await check('relaySet normalizes, dedupes and drops non-ws URLs', () => {
  assert.deepEqual(
    R.relaySet(['wss://nos.lol/', 'WSS://NOS.LOL', 'https://example.com', 'wss://relay.damus.io'], ['wss://relay.damus.io/', 'wss://mine.example/']),
    ['wss://nos.lol', 'wss://relay.damus.io', 'wss://mine.example'],
  )
})

await check('newest: created_at wins, a tie goes to the lowest id', () => {
  const a = { created_at: 5, id: 'b' }, b = { created_at: 5, id: 'a' }, c = { created_at: 4, id: '0' }
  assert.equal(R.newest([a, b, c]), b)
  assert.equal(R.newest([c, a]), a)
  assert.equal(R.newest([]), null)
})

await check('acceptsEvent: kind, author and a real signature', () => {
  assert.equal(R.acceptsEvent(pk, NEW, verifyEvent), true)
  assert.equal(R.acceptsEvent(pk, { ...NEW, kind: 1 }, verifyEvent), false)
  assert.equal(R.acceptsEvent(other, NEW, verifyEvent), false, 'someone else\'s pubkey')
  // Through JSON, the way a relay message arrives: nostr-tools caches a
  // verification on the object under a symbol, and a spread copy carries it.
  const forged = { ...JSON.parse(JSON.stringify(NEW)), content: 'x' }
  assert.equal(R.acceptsEvent(pk, forged, verifyEvent), false, 'tampered content fails the signature')
  const foreign = finalizeEvent({ kind: 10333, created_at: 9000, tags: [], content: '' }, generateSecretKey())
  assert.equal(R.acceptsEvent(pk, foreign, verifyEvent), false, 'another user\'s list, validly signed')
})

// ---- the read, against scripted relays
await check('two relays answer, one holds a newer copy: trusted, newest wins, stale relay reported', async () => {
  const r = await read({
    'wss://a': { steps: [['event', OLD], ['eose']] },
    'wss://b': { steps: [['event', NEW], ['eose']] },
  })
  assert.equal(r.trusted, true)
  assert.equal(r.event.id, NEW.id)
  assert.deepEqual(r.read, { tags: NEW.tags, content: NEW.content })
  assert.deepEqual(r.holding, ['wss://b'])
  assert.equal(r.relays.find((x) => x.url === 'wss://a').createdAt, 1000)
  assert.equal(r.relays.find((x) => x.url === 'wss://a').current, false)
})

await check('a relay that connects and hangs degrades the read: read is NULL, not an empty list', async () => {
  const r = await read({
    'wss://a': { steps: [['event', NEW], ['eose']] },
    'wss://b': { steps: [['hang']] },
  })
  assert.equal(r.trusted, false)
  assert.equal(r.read, null)
  assert.equal(r.event.id, NEW.id, 'the event is still reported, for the UI')
  assert.deepEqual(status(r), { 'wss://a': 'answered', 'wss://b': 'hung' })
})

await check('a quorum excuses a hung relay: three relays, two answer, one hangs (2026-10-30)', async () => {
  const r = await read({
    'wss://a': { steps: [['event', NEW], ['eose']] },
    'wss://b': { steps: [['eose']] },
    'wss://c': { steps: [['hang']] },
  })
  assert.equal(r.trusted, true, 'Reed\'s call: a silent relay must not break the hearts')
  assert.equal(r.event.id, NEW.id)
  assert.equal(r.reached, 3)
  assert.equal(r.answered, 2)
  assert.equal(status(r)['wss://c'], 'hung')
})

await check('a newer copy on a slower relay still wins inside the grace', async () => {
  const r = await read({
    'wss://a': { steps: [['event', OLD], ['eose']] },
    'wss://b': { steps: [['event', OLD], ['eose']] },
    'wss://c': { delayMs: 40, steps: [['event', NEW], ['eose']] },
  }, { timeoutMs: 2000, graceMs: 400 })
  assert.equal(r.trusted, true)
  assert.equal(r.event.id, NEW.id, 'the grace is what lets the late newer copy count')
})

await check('with a list in hand the quorum does not wait out the timeout for a hung relay, only the grace', async () => {
  const t0 = Date.now()
  const r = await read({
    'wss://a': { steps: [['event', NEW], ['eose']] },
    'wss://b': { steps: [['eose']] },
    'wss://c': { steps: [['hang']] },
  }, { timeoutMs: 5000, graceMs: 30 })
  const took = Date.now() - t0
  assert.ok(took < 1000, `resolved in ${took}ms, not the 5s timeout`)
  assert.equal(r.trusted, true)
  assert.equal(r.event.id, NEW.id)
})

// ---- "nobody holds a list" is the dangerous answer (2026-12-05)
await check('two fast "no list" answers do not cut off a slow relay that holds the list', async () => {
  // The 2026-11-18 wipe in one picture: the relays that answer first hold
  // nothing, the one holding the list is slow. With the quorum's grace alone
  // the read came back trusted and EMPTY, and the next heart would publish a
  // one-entry list over the real one.
  const r = await read({
    'wss://a': { steps: [['eose']] },
    'wss://b': { steps: [['eose']] },
    'wss://c': { delayMs: 120, steps: [['event', NEW], ['eose']] },
  }, { timeoutMs: 2000, graceMs: 20 })
  assert.equal(r.trusted, true)
  assert.equal(r.event?.id, NEW.id, 'the slow holder is waited for')
  assert.equal(status(r)['wss://c'], 'answered')
})

await check('an empty read waits out a hung relay, then stays trusted (the quorum rule is unchanged)', async () => {
  const t0 = Date.now()
  const r = await read({
    'wss://a': { steps: [['eose']] },
    'wss://b': { steps: [['eose']] },
    'wss://c': { steps: [['hang']] },
  }, { timeoutMs: 150, graceMs: 20 })
  const took = Date.now() - t0
  assert.ok(took >= 140, `waited the timeout (${took}ms), not just the grace`)
  assert.equal(r.trusted, true)
  assert.equal(r.event, null)
  assert.equal(status(r)['wss://c'], 'hung')
})

await check('a list arriving after the grace ran out gives the others one more grace, then stops', async () => {
  const t0 = Date.now()
  const r = await read({
    'wss://a': { steps: [['eose']] },
    'wss://b': { steps: [['eose']] },
    'wss://c': { delayMs: 60, steps: [['event', OLD], ['eose']] },
    'wss://d': { steps: [['hang']] },
  }, { timeoutMs: 5000, graceMs: 20 })
  const took = Date.now() - t0
  assert.ok(took < 1000, `stopped ${took}ms in, not at the 5s timeout`)
  assert.equal(r.event?.id, OLD.id)
  assert.equal(status(r)['wss://d'], 'hung')
})

await check('the empty-read wait is the favorites list\'s alone: other kinds end at the grace (the review, 2026-12-05)', async () => {
  const scripts = {
    'wss://a': { steps: [['eose']] },
    'wss://b': { steps: [['eose']] },
    'wss://c': { steps: [['hang']] },
  }
  const t0 = Date.now()
  const r = await R.readNewestEvent(pk, 10002, { relays: Object.keys(scripts), timeoutMs: 5000, graceMs: 20, connect: connectWith(scripts), verify: verifyEvent })
  const took = Date.now() - t0
  assert.ok(took < 1000, `a relay-list read ended in ${took}ms, not at the 5s timeout`)
  assert.equal(r.trusted, true)
})

await check('seen: every distinct verified version, newest first', async () => {
  const r = await read({
    'wss://a': { steps: [['event', OLD], ['eose']] },
    'wss://b': { steps: [['event', NEW], ['eose']] },
    'wss://c': { steps: [['event', NEW], ['eose']] },
  })
  assert.deepEqual(r.seen.map((e) => e.id), [NEW.id, OLD.id])
})

await check('copies: one row per relay that sent a copy, its newest, exactly as read; none for a relay that held nothing (vector 35\'s input)', async () => {
  const r = await read({
    'wss://a': { steps: [['event', OLD], ['eose']] },
    'wss://b': { steps: [['event', OLD], ['event', NEW], ['eose']] },
    'wss://c': { steps: [['eose']] },
    'wss://d': { steps: [['event', FORGED_COPY], ['eose']] },
  })
  assert.deepEqual(r.copies.map((c) => [c.relay, c.event.id]), [['wss://a', OLD.id], ['wss://b', NEW.id]])
  assert.equal(JSON.stringify(r.copies[1].event), JSON.stringify(NEW), 'the event as the relay sent it, sig included')
})

await check('nothing reachable is not an empty library', async () => {
  const r = await read({ 'wss://a': { mode: 'unreachable' }, 'wss://b': { mode: 'throw' } })
  assert.equal(r.trusted, false)
  assert.equal(r.read, null)
  assert.deepEqual(status(r), { 'wss://a': 'unreachable', 'wss://b': 'unreachable' })
})

await check('every relay answers with nothing: trusted, and the read IS an empty list', async () => {
  const r = await read({ 'wss://a': { steps: [['eose']] }, 'wss://b': { steps: [['eose']] } })
  assert.equal(r.trusted, true)
  assert.equal(r.event, null)
  assert.deepEqual(r.read, { tags: [], content: '' })
})

await check('one answer against an unreachable partner is not enough in a two-relay set', async () => {
  const r = await read({ 'wss://a': { steps: [['event', NEW], ['eose']] }, 'wss://b': { mode: 'unreachable' } })
  assert.equal(r.trusted, false, 'minAnswers is 2 and only one relay is alive')
  assert.equal(r.reached, 1)
})

await check('a dead entry does not degrade a read the rest of the set answered', async () => {
  const r = await read({
    'wss://a': { steps: [['event', NEW], ['eose']] },
    'wss://b': { steps: [['eose']] },
    'wss://dead': { mode: 'unreachable' },
  })
  assert.equal(r.trusted, true)
  assert.equal(r.reached, 2)
})

await check('a refusal (CLOSED "kinds not supported") is excluded, not counted as an answer', async () => {
  const r1 = await read({
    'wss://fountain': { steps: [['closed', 'kinds not supported']] },
    'wss://a': { steps: [['event', NEW], ['eose']] },
    'wss://b': { steps: [['eose']] },
  })
  assert.equal(r1.trusted, true)
  assert.equal(status(r1)['wss://fountain'], 'refused')
  assert.equal(r1.relays.find((x) => x.url === 'wss://fountain').reason, 'kinds not supported')
  const r2 = await read({
    'wss://fountain': { steps: [['closed', 'kinds not supported']] },
    'wss://a': { steps: [['eose']] },
  })
  assert.equal(r2.trusted, false, 'two refusals and one answer is one answer')
})

await check('a relay that drops after opening is reached and unanswered', async () => {
  const r = await read({ 'wss://a': { steps: [['event', NEW], ['drop']] }, 'wss://b': { steps: [['eose']] } })
  assert.equal(r.trusted, false)
  assert.equal(status(r)['wss://a'], 'closed')
})

await check('a forged, foreign or wrong-kind event is ignored; the relay still answered', async () => {
  const foreign = finalizeEvent({ kind: 10333, created_at: 9000, tags: [], content: '' }, generateSecretKey())
  const wrongKind = finalizeEvent({ kind: 30078, created_at: 9000, tags: [], content: '' }, sk)
  const tampered = { ...NEW, created_at: 9000 }
  const r = await read({
    'wss://a': { steps: [['event', foreign], ['event', wrongKind], ['event', tampered], ['event', OLD], ['eose']] },
    'wss://b': { steps: [['foreign-sub', NEW], ['eose']] },
  })
  assert.equal(r.trusted, true)
  assert.equal(r.event.id, OLD.id, 'only the genuinely signed, right-author, right-kind event survives')
})

await check('a tie on created_at goes to the lowest id on both relays', async () => {
  const x = list(3000, [['i', 'podcast:guid:x']])
  const y = list(3000, [['i', 'podcast:guid:y']])
  const lower = x.id < y.id ? x : y
  const r = await read({ 'wss://a': { steps: [['event', x], ['eose']] }, 'wss://b': { steps: [['event', y], ['eose']] } })
  assert.equal(r.event.id, lower.id)
})

await check('an addressable kind reads by d tag: the REQ carries #d and a copy under another d is refused', async () => {
  const mine = finalizeEvent({ kind: 30078, created_at: 10, tags: [['d', 'onlyboosts:settings']], content: 'x' }, sk)
  const other = finalizeEvent({ kind: 30078, created_at: 20, tags: [['d', 'other:settings']], content: 'y' }, sk)
  const seen = []
  const connect = (url) => { const s = new FakeSocket({ steps: [['event', other], ['event', mine], ['eose']] }); seen.push(s); return s }
  const r = await R.readNewestEvent(pk, 30078, { relays: ['wss://a', 'wss://b'], timeoutMs: 60, connect, verify: verifyEvent, dTag: 'onlyboosts:settings' })
  assert.equal(r.trusted, true)
  assert.equal(r.event.id, mine.id, 'the newer event under another d is not this one')
  assert.deepEqual(seen[0].sent[0][2], { kinds: [30078], authors: [pk], '#d': ['onlyboosts:settings'] })
  assert.equal(R.acceptsEvent(pk, mine, verifyEvent, 30078, 'onlyboosts:settings'), true)
  assert.equal(R.acceptsEvent(pk, mine, verifyEvent, 30078, 'other'), false)
})

await check('the REQ asks for exactly this kind and this author', async () => {
  const seen = []
  const connect = (url) => { const s = new FakeSocket({ steps: [['eose']] }); seen.push(s); return s }
  await R.readFavorites(pk, { relays: ['wss://a', 'wss://b'], timeoutMs: 60, connect, verify: verifyEvent })
  for (const s of seen) {
    assert.equal(s.sent[0][0], 'REQ')
    assert.deepEqual(s.sent[0][2], { kinds: [10333], authors: [pk] })
    assert.equal(s.closed, true, 'the socket is closed after the answer')
  }
})

await check('the timeout bounds a hung relay', async () => {
  const t0 = Date.now()
  await read({ 'wss://a': { steps: [['hang']] }, 'wss://b': { steps: [['hang']] } }, { timeoutMs: 80 })
  const took = Date.now() - t0
  assert.ok(took < 1000, `resolved in ${took}ms`)
})

await check('the default set is the measured relays, BMB\'s readable ones included, and none that refuse', () => {
  assert.deepEqual([...R.READ_RELAYS], ['wss://nos.lol', 'wss://relay.primal.net', 'wss://relay.ditto.pub'])
  assert.ok(!R.READ_RELAYS.includes('wss://relay.mostr.pub'), 'mostr 301s to ditto since 2026-11-22 and holds nothing')
  for (const url of ['wss://relay.primal.net', 'wss://nos.lol']) assert.ok(R.READ_RELAYS.includes(url), `${url}: a relay BMB reads`)
  // damus opened and answered nothing on 2026-10-30, which degrades every read
  // (a hung relay is reached, not answered); it is a publish target only.
  assert.ok(!R.READ_RELAYS.includes('wss://relay.damus.io'))
  assert.ok(!R.READ_RELAYS.includes('wss://relay.fountain.fm'))
})

console.log(failures ? `\n${failures} FAILED` : '\nall passed')
process.exit(failures ? 1 : 0)

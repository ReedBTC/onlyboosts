/**
 * Message Me on Nostr (docs/feedback.md): one private message from the
 * signed-in member to Reed, as NIP-17 says (kind 14 inside NIP-59's seal and
 * gift wrap), from the /feedback page's modal (NostrMessageModal.jsx).
 *
 * ⚠️ THE RECIPIENT IS LOCKED. `DM_RECIPIENT` is Reed's key and the only key
 * `sendToReed` will address. Nothing here is on `window.LBLogin`: the page can
 * open the modal and nothing more, so a script on the page cannot message
 * anyone as the member, Reed included, without the member typing and
 * pressing Send in a window the widget draws.
 *
 * The construction (NIP-59):
 *   rumor   kind 14, the member's pubkey, `p` = Reed, the text; unsigned, with
 *           its id, so it cannot be published as the member's note;
 *   seal    kind 13, signed by the member, no tags, content = the rumor
 *           NIP-44 encrypted by the member's signer to the recipient;
 *   wrap    kind 1059, signed by a one-time key, `p` = the recipient,
 *           content = the seal NIP-44 encrypted from that key.
 * Seal and wrap carry a created_at up to two days in the past, at random, so
 * the time of sending is not on the outside of either.
 *
 * Two wraps go out: one to Reed, delivered to his kind 10050 relays, and the
 * member's own copy, delivered to theirs, so their own messages app shows what
 * they sent. Reed's copy landing on one relay is success; the member's copy
 * is a courtesy and its failure is reported, never fatal.
 *
 * ⚠️ A MEMBER'S 10050 IS NEVER WRITTEN OVER. Their list is read from their
 * kind 10002 relays plus purplepag.es, and "they have none" is concluded only
 * when EVERY relay asked has answered (the favorites lesson: a list is not
 * empty because the fastest relay did not have it). Only then may the modal
 * offer to publish one, and `sendToReed` refuses an `addRelays` in any other
 * state. relay.onlyboosts.social is never offered: its policy refuses kind
 * 1059, and it cannot keep a reader out of someone else's messages.
 *
 * Pure parts and relay I/O are separate, and the I/O takes a WebSocket
 * constructor, so scripts/test-feedback.mjs runs all of it offline.
 */
import { generateSecretKey, finalizeEvent, getPublicKey, getEventHash, verifyEvent, nip44 } from 'nostr-tools'

export const DM_RECIPIENT = '32092ec1a258c9f2c11a9a5bb53b127ca20941f1803dd7f6715050ff8e9fd13a'
export const KIND_RUMOR = 14
export const KIND_SEAL = 13
export const KIND_WRAP = 1059
export const KIND_DM_RELAYS = 10050
export const KIND_RELAY_LIST = 10002
export const PURPLEPAGES = 'wss://purplepag.es'
// Where Reed's lists are looked for: purplepag.es (an index of exactly these
// lists) and the relays his own 10050 named on 2026-05-05, which are also the
// last resort if every read fails.
export const REED_KNOWN_DM_RELAYS = Object.freeze(['wss://nos.lol', 'wss://relay.0xchat.com', 'wss://relay.primal.net', 'wss://auth.nostr1.com'])
export const LOOKUP_RELAYS = Object.freeze([PURPLEPAGES, 'wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net'])
// What the modal offers a member with no 10050 (Reed's list, 2026-12-19).
export const SUGGESTED_DM_RELAYS = Object.freeze([
  Object.freeze({ url: 'wss://relay.0xchat.com', checked: true }),
  Object.freeze({ url: 'wss://auth.nostr1.com', checked: true }),
  Object.freeze({ url: 'wss://nos.lol', checked: true }),
  Object.freeze({ url: 'wss://relay.primal.net', checked: false }),
])
export const MESSAGE_MAX = 4000
const TWO_DAYS = 2 * 24 * 60 * 60
const MAX_RELAYS = 8
const HEX64 = /^[0-9a-f]{64}$/

const nowSecs = () => Math.floor(Date.now() / 1000)

/** NIP-59: up to two days in the past, at random. */
export function randomPast(now = nowSecs(), rand = Math.random) {
  return now - Math.floor(rand() * TWO_DAYS)
}

export function isRelayUrl(u) {
  if (typeof u !== 'string' || u.length > 200) return false
  try {
    const x = new URL(u)
    return x.protocol === 'wss:' && !!x.hostname && !/(^|\.)onlyboosts\.social$/i.test(x.hostname)
  } catch { return false }
}

const norm = (u) => u.replace(/\/+$/, '')
function uniqueRelays(list) {
  const out = []
  for (const u of list) {
    if (!isRelayUrl(u)) continue
    const n = norm(u)
    if (!out.includes(n)) out.push(n)
  }
  return out
}

/** The relays a kind 10050 names, in order. */
export function dmRelaysOf(ev) {
  return uniqueRelays((ev?.tags || []).filter((t) => t[0] === 'relay').map((t) => t[1])).slice(0, MAX_RELAYS)
}

/** A kind 10002's relays: `write` = no marker or "write"; `all` = every one. */
export function relayListOf(ev) {
  const r = (ev?.tags || []).filter((t) => t[0] === 'r' && typeof t[1] === 'string')
  return {
    write: uniqueRelays(r.filter((t) => !t[2] || t[2] === 'write').map((t) => t[1])).slice(0, MAX_RELAYS),
    all: uniqueRelays(r.map((t) => t[1])).slice(0, MAX_RELAYS),
  }
}

/** The newest event, or null. */
export function newest(events) {
  let best = null
  for (const e of events || []) if (!best || e.created_at > best.created_at) best = e
  return best
}

// ── Construction ────────────────────────────────────────────────────────────

/** The unsigned kind 14, with its id. */
export function makeRumor({ from, to, content, now = nowSecs() }) {
  if (!HEX64.test(from || '') || !HEX64.test(to || '')) throw new Error('Bad key')
  const rumor = { kind: KIND_RUMOR, pubkey: from, created_at: now, tags: [['p', to]], content: String(content) }
  rumor.id = getEventHash(rumor)
  return rumor
}

/**
 * The kind 13 for one recipient. `encrypt(pubkey, text)` and `sign(template)`
 * are the member's signer's; the result is checked before it is used, so a
 * signer that signed something else, or as someone else, is caught here.
 */
export async function sealFor(rumor, recipient, { encrypt, sign, now = nowSecs(), rand = Math.random }) {
  const content = await encrypt(recipient, JSON.stringify(rumor))
  const seal = await sign({ kind: KIND_SEAL, created_at: randomPast(now, rand), tags: [], content })
  if (!seal || seal.kind !== KIND_SEAL || seal.pubkey !== rumor.pubkey || (seal.tags || []).length || !verifyEvent(seal)) {
    throw new Error('Your signer returned an unexpected seal.')
  }
  return seal
}

/** The kind 1059 around a seal, from a one-time key. */
export function wrapFor(seal, recipient, { now = nowSecs(), rand = Math.random, sk = generateSecretKey() } = {}) {
  const ck = nip44.getConversationKey(sk, recipient)
  return finalizeEvent({
    kind: KIND_WRAP,
    created_at: randomPast(now, rand),
    tags: [['p', recipient]],
    content: nip44.encrypt(JSON.stringify(seal), ck),
  }, sk)
}

/**
 * Open a wrap as its recipient (`sk`): the seal must verify and the rumor must
 * be the seal signer's. What a messages app does; here for the test.
 */
export function unwrap(wrap, sk) {
  const seal = JSON.parse(nip44.decrypt(wrap.content, nip44.getConversationKey(sk, wrap.pubkey)))
  if (seal.kind !== KIND_SEAL || !verifyEvent(seal)) throw new Error('bad seal')
  const rumor = JSON.parse(nip44.decrypt(seal.content, nip44.getConversationKey(sk, seal.pubkey)))
  if (rumor.pubkey !== seal.pubkey) throw new Error('rumor is not the sealer\'s')
  if (rumor.id !== getEventHash(rumor)) throw new Error('rumor id')
  return { seal, rumor }
}

// ── Relay I/O ───────────────────────────────────────────────────────────────

const WSImpl = () => (typeof WebSocket !== 'undefined' ? WebSocket : null)

/**
 * Ask each relay for `filter` and wait for every one: an answer is EOSE;
 * anything else (an error, a close, the timeout) is a failure. Events that do
 * not verify are dropped. Answers { events, asked, answered, failed }.
 */
export function queryRelays(urls, filter, { timeoutMs = 6000, WS = WSImpl() } = {}) {
  const asked = uniqueRelays(urls)
  const events = new Map()
  const answered = []
  const failed = []
  if (!WS) return Promise.resolve({ events: [], asked, answered, failed: asked.slice() })
  return Promise.all(asked.map((url) => new Promise((resolve) => {
    let done = false
    let ws
    const sub = 'ob' + Math.random().toString(36).slice(2, 10)
    const finish = (ok) => {
      if (done) return
      done = true
      clearTimeout(timer)
      ;(ok ? answered : failed).push(url)
      try { ws && ws.close() } catch {}
      resolve()
    }
    const timer = setTimeout(() => finish(false), timeoutMs)
    try { ws = new WS(url) } catch { finish(false); return }
    ws.onopen = () => { try { ws.send(JSON.stringify(['REQ', sub, filter])) } catch { finish(false) } }
    ws.onmessage = (m) => {
      let msg
      try { msg = JSON.parse(m.data) } catch { return }
      if (!Array.isArray(msg) || msg[1] !== sub) return
      if (msg[0] === 'EVENT' && msg[2] && !events.has(msg[2].id)) {
        try { if (verifyEvent(msg[2])) events.set(msg[2].id, msg[2]) } catch {}
      } else if (msg[0] === 'EOSE') {
        try { ws.send(JSON.stringify(['CLOSE', sub])) } catch {}
        finish(true)
      } else if (msg[0] === 'CLOSED') {
        finish(false)
      }
    }
    ws.onerror = () => finish(false)
    ws.onclose = () => finish(false)
  }))).then(() => ({ events: [...events.values()], asked, answered, failed }))
}

/**
 * Send one event to each relay and wait for its OK. A relay that asks for
 * NIP-42 auth is answered with `authSk`'s key when one is given (the wrap's
 * one-time key: nothing about the member), and the event is sent again once.
 * Answers { ok: [urls], failed: [{ url, reason }] }.
 */
export function publishToRelays(urls, event, { timeoutMs = 8000, WS = WSImpl(), authSk = null } = {}) {
  const targets = uniqueRelays(urls)
  const ok = []
  const failed = []
  if (!WS) return Promise.resolve({ ok, failed: targets.map((url) => ({ url, reason: 'no WebSocket' })) })
  return Promise.all(targets.map((url) => new Promise((resolve) => {
    let done = false
    let ws
    let authed = false
    let resent = false
    let authId = null
    const finish = (good, reason = '') => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (good) ok.push(url)
      else failed.push({ url, reason })
      try { ws && ws.close() } catch {}
      resolve()
    }
    const timer = setTimeout(() => finish(false, 'timed out'), timeoutMs)
    const sendEvent = () => { try { ws.send(JSON.stringify(['EVENT', event])) } catch { finish(false, 'send failed') } }
    try { ws = new WS(url) } catch { finish(false, 'could not connect'); return }
    ws.onopen = sendEvent
    ws.onmessage = (m) => {
      let msg
      try { msg = JSON.parse(m.data) } catch { return }
      if (!Array.isArray(msg)) return
      if (msg[0] === 'AUTH' && typeof msg[1] === 'string' && authSk && !authed) {
        authed = true
        const auth = finalizeEvent({ kind: 22242, created_at: nowSecs(), tags: [['relay', url], ['challenge', msg[1]]], content: '' }, authSk)
        authId = auth.id
        try { ws.send(JSON.stringify(['AUTH', auth])) } catch {}
        return
      }
      if (msg[0] !== 'OK') return
      if (msg[1] === authId) { if (msg[2] === true && !resent) { resent = true; sendEvent() } return }
      if (msg[1] !== event.id) return
      if (msg[2] === true) { finish(true); return }
      const reason = String(msg[3] || 'refused')
      if (/^auth-required/i.test(reason) && authed && !resent) return // the resend after AUTH answers
      finish(false, reason)
    }
    ws.onerror = () => finish(false, 'connection error')
    ws.onclose = () => finish(false, 'closed')
  }))).then(() => ({ ok, failed }))
}

// ── The two steps the modal takes ───────────────────────────────────────────

/**
 * Where to send, read live. Reed: his 10050, else his 10002 write relays, else
 * the relays his 10050 named when this was written. The member: their 10002,
 * then their 10050 asked of those relays plus purplepag.es; `state` is 'has',
 * 'none' (every relay answered, no list) or 'unknown'.
 */
export async function inspectRelays(me, { query = queryRelays } = {}) {
  const reedLookup = uniqueRelays([...LOOKUP_RELAYS, ...REED_KNOWN_DM_RELAYS])
  const [reed10050, reed10002, my10002] = await Promise.all([
    query(reedLookup, { kinds: [KIND_DM_RELAYS], authors: [DM_RECIPIENT], limit: 4 }),
    query(reedLookup, { kinds: [KIND_RELAY_LIST], authors: [DM_RECIPIENT], limit: 4 }),
    query(LOOKUP_RELAYS, { kinds: [KIND_RELAY_LIST], authors: [me], limit: 4 }),
  ])
  let reed = { relays: dmRelaysOf(newest(reed10050.events)), source: '10050' }
  if (!reed.relays.length) reed = { relays: relayListOf(newest(reed10002.events)).write, source: '10002' }
  if (!reed.relays.length) reed = { relays: REED_KNOWN_DM_RELAYS.slice(), source: 'known' }

  const myList = newest(my10002.events)
  const mineKnown = !!myList || my10002.answered.length === my10002.asked.length
  const lists = relayListOf(myList)
  const where = uniqueRelays([...lists.all, PURPLEPAGES])
  const my10050 = await query(where, { kinds: [KIND_DM_RELAYS], authors: [me], limit: 4 })
  const found = newest(my10050.events)
  let state = 'unknown'
  if (found) state = 'has'
  else if (mineKnown && my10050.answered.length === my10050.asked.length) state = 'none'
  return {
    reed,
    mine: { state, relays: found ? dmRelaysOf(found) : [], writeRelays: uniqueRelays([...lists.write, PURPLEPAGES]) },
  }
}

/**
 * Send `content` to Reed, and the member's own copy. `addRelays`, a list of
 * relay URLs, publishes the member's kind 10050 first, and only when
 * `inspected.mine.state` is 'none'. Answers { delivered: [urls], copy:
 * 'saved' | 'failed' | 'skipped', added: [urls] | null }; throws when no relay
 * of Reed's accepted the message.
 */
export async function sendToReed({ me, content, inspected, addRelays = null, signer, publish = publishToRelays, now = nowSecs(), rand = Math.random }) {
  const text = String(content || '').trim()
  if (!text) throw new Error('Write a message first.')
  if (text.length > MESSAGE_MAX) throw new Error(`Keep it under ${MESSAGE_MAX.toLocaleString('en-US')} characters.`)
  const recipient = DM_RECIPIENT
  let myDmRelays = inspected.mine.relays
  let added = null
  if (addRelays && addRelays.length) {
    // ⚠️ THE GUARD IS HERE, NOT ONLY IN THE MODAL: a list is published only
    // over a confirmed absence, never over one that exists or might.
    if (inspected.mine.state !== 'none') throw new Error('You already have relays for private messages; nothing was added.')
    const chosen = uniqueRelays(addRelays)
    if (!chosen.length) throw new Error('Choose at least one relay to add.')
    const list = await signer.sign({ kind: KIND_DM_RELAYS, created_at: now, tags: chosen.map((u) => ['relay', u]), content: '' })
    if (!list || list.kind !== KIND_DM_RELAYS || list.pubkey !== me || !verifyEvent(list)) throw new Error('Your signer returned an unexpected relay list.')
    const r = await publish(inspected.mine.writeRelays, list)
    if (!r.ok.length) throw new Error('None of your relays accepted the relay list, so nothing was sent. Try again, or send without adding.')
    myDmRelays = chosen
    added = chosen
  }

  const rumor = makeRumor({ from: me, to: recipient, content: text, now })
  const sealReed = await sealFor(rumor, recipient, { encrypt: signer.encrypt, sign: signer.sign, now, rand })
  const skReed = generateSecretKey()
  const wrapReed = wrapFor(sealReed, recipient, { now, rand, sk: skReed })
  const sent = await publish(inspected.reed.relays, wrapReed, { authSk: skReed })
  if (!sent.ok.length) throw new Error('None of Reed’s relays accepted the message. Try again in a moment.')

  let copy = 'skipped'
  if (myDmRelays.length) {
    try {
      const sealMe = await sealFor(rumor, me, { encrypt: signer.encrypt, sign: signer.sign, now, rand })
      const skMe = generateSecretKey()
      const r = await publish(myDmRelays, wrapFor(sealMe, me, { now, rand, sk: skMe }), { authSk: skMe })
      copy = r.ok.length ? 'saved' : 'failed'
    } catch {
      copy = 'failed'
    }
  }
  return { delivered: sent.ok, copy, added }
}

export { getPublicKey }

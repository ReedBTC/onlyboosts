#!/usr/bin/env node
/**
 * The feedback store (2026-12-18, docs/feedback.md): the SHIPPED `/api/feedback`
 * and `/api/feedback/eligible` handlers, a real NIP-98 signature from a
 * generated key, a KV double that models what the handlers use (get, put with
 * a TTL, list with prefix and cursor), and the eligibility SQL over a
 * `node:sqlite` build of the real `schema.sql`.
 *
 * What it pins:
 *   - a signed send lands as one entry under `feedback:entry:<ms>:<id>`, with
 *     the signer's key, and the answer sheet cleaned to the question list
 *     (unknown questions and options dropped, order kept);
 *   - the signature is held to its request: a tampered body, another URL,
 *     another method, a stale timestamp, a replay, a bad signature and no
 *     header at all are each refused, and nothing is stored;
 *   - the daily limit, the empty and over-long sends, and a voice link that
 *     is not a blob on the site's own Blossom server (Primal's included) are
 *     refused;
 *   - calls: the offered times are the readers' to change (PUT, cleaned); an
 *     open time is booked once and leaves the public list, which never says
 *     who booked; a taken, past or never-offered time is a 409; a booking
 *     needs a call kind and a plausible email; the reader sees each time with
 *     whether it is booked;
 *   - the read answers 403 to a key that is not a reader, and newest first to
 *     one that is; both answers are `no-store` with no CORS origin;
 *   - the invitation: a key with a boost from this site is invited, a key
 *     whose boosts came from elsewhere is not, the site's bot never is, a
 *     reader always is, and the query reads an index rather than the table;
 *   - the service worker keeps `/api/feedback` out of its caches, and the
 *     page's `signEvent` refuses kind 27235 while the remote signer is asked
 *     for it.
 *
 * Confirmed red by mutation: the payload hash check removed (the tampered
 * body is stored), the reader check removed (a stranger reads every entry),
 * and the booked check removed (a second member books a taken time).
 *
 * Run: node scripts/test-feedback.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { webcrypto } from 'node:crypto'
import { finalizeEvent, getPublicKey } from '../functions/_shared/nostr-sign.js'
import { onRequestPost, onRequestGet } from '../functions/api/feedback/index.js'
import { onRequestGet as slotsGet, onRequestPut as slotsPut } from '../functions/api/feedback/slots.js'
import { onRequestGet as eligibleGet, isEligible } from '../functions/api/feedback/eligible.js'
import { FEEDBACK_READERS, FEEDBACK_BOT, ELIGIBLE_SQL, FEEDBACK_DAILY_LIMIT, ENTRY_PREFIX, SLOTS_KEY, BOOKED_PREFIX, utcDay } from '../functions/_shared/feedback.js'
import { sha256Hex, NIP98_SKEW_SECS } from '../functions/_shared/nip98.js'
import { FEEDBACK_QUESTIONS, cleanAnswers } from '../assets/js/feedback-questions.js'
import * as SA from '../login-widget/src/lib/siteApi.js'
import * as N17 from '../login-widget/src/lib/nip17.js'
import { nip44, generateSecretKey } from '../login-widget/node_modules/nostr-tools/lib/esm/index.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8')

let passed = 0, failed = 0
async function check(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) }
  catch (err) { failed++; console.error(`  ✗ ${name}\n      ${err.message}`); process.exitCode = 1 }
}

// ── A KV double: the calls the handlers make, with TTLs and a paged list ────
function makeKv({ pageSize = 3 } = {}) {
  const store = new Map()   // key -> { value, expires }
  const live = (k) => {
    const e = store.get(k)
    if (!e) return null
    if (e.expires && e.expires <= Date.now()) { store.delete(k); return null }
    return e
  }
  return {
    store,
    async get(k) { return live(k)?.value ?? null },
    async put(k, v, opts = {}) {
      if (opts.expirationTtl != null && opts.expirationTtl < 60) throw new Error('KV refuses a TTL under 60s')
      store.set(k, { value: String(v), expires: opts.expirationTtl ? Date.now() + opts.expirationTtl * 1000 : 0 })
    },
    async list({ prefix = '', cursor } = {}) {
      const names = [...store.keys()].filter((k) => k.startsWith(prefix) && live(k)).sort()
      const start = cursor ? Number(cursor) : 0
      const keys = names.slice(start, start + pageSize).map((name) => ({ name }))
      const next = start + pageSize
      return next < names.length ? { keys, list_complete: false, cursor: String(next) } : { keys, list_complete: true }
    },
    entries() { return [...store.keys()].filter((k) => k.startsWith(ENTRY_PREFIX)) },
  }
}

// ── Keys and signed requests ────────────────────────────────────────────────
const newKey = () => webcrypto.getRandomValues(new Uint8Array(32))
const MEMBER = newKey(), MEMBER_PK = getPublicKey(MEMBER)
const READER = newKey(), READER_PK = getPublicKey(READER)
const URL_ = 'https://onlyboosts.social/api/feedback'

async function signedRequest(sk, { method = 'POST', body = null, url = URL_, signUrl = url, signMethod = method, signBody = body, createdAt = Math.floor(Date.now() / 1000), tamper = false } = {}) {
  const tags = [['u', signUrl], ['method', signMethod]]
  if (signBody != null) tags.push(['payload', await sha256Hex(signBody)])
  const ev = finalizeEvent({ kind: 27235, created_at: createdAt, content: '', tags }, sk)
  if (tamper) ev.content = 'changed after signing'
  const auth = 'Nostr ' + Buffer.from(JSON.stringify(ev)).toString('base64')
  const init = { method, headers: { Authorization: auth } }
  if (body != null) { init.body = body; init.headers['Content-Type'] = 'application/json' }
  return new Request(url, init)
}

const post = async (env, sk, payload, opts = {}) => {
  const body = JSON.stringify(payload)
  const res = await onRequestPost({ request: await signedRequest(sk, { body, ...opts }), env })
  return { res, data: await res.json() }
}

const SURVEY = {
  type: 'survey',
  answers: {
    use: ['charts', 'nonsense', 'find-music'],
    navigate: 'mostly',
    phone: 'not-an-option',
    like: '  The charts.  ',
    invented: 'dropped',
    contact: 'yes',
  },
}

// ── The sends ───────────────────────────────────────────────────────────────
await check('a signed answer sheet is stored once, cleaned to the question list, under the signer\'s key', async () => {
  const kv = makeKv(); const env = { SIGN_RATELIMIT: kv }
  const { res, data } = await post(env, MEMBER, SURVEY)
  assert.equal(res.status, 200, JSON.stringify(data))
  assert.deepEqual(data, { ok: true })
  assert.equal(res.headers.get('Cache-Control'), 'no-store')
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), null)
  const keys = kv.entries()
  assert.equal(keys.length, 1)
  assert.match(keys[0], /^feedback:entry:\d{13}:[0-9a-f]{16}$/)
  const e = JSON.parse(await kv.get(keys[0]))
  assert.equal(e.pubkey, MEMBER_PK)
  assert.equal(e.type, 'survey')
  assert.equal(e.host, 'onlyboosts.social')
  // Known options in the question's own order; the unknown question, the
  // unknown options and the empty ones gone; text trimmed.
  assert.deepEqual(e.answers, { use: ['find-music', 'charts'], navigate: 'mostly', like: 'The charts.', contact: 'yes' })
})

await check('FEEDBACK_KV wins over the shared namespace when it is bound', async () => {
  const own = makeKv(), shared = makeKv()
  const { res } = await post({ FEEDBACK_KV: own, SIGN_RATELIMIT: shared }, MEMBER, { type: 'text', text: 'Hello' })
  assert.equal(res.status, 200)
  assert.equal(own.entries().length, 1)
  assert.equal(shared.entries().length, 0)
})

await check('written feedback and a voice note are stored as sent', async () => {
  const kv = makeKv(); const env = { SIGN_RATELIMIT: kv }
  assert.equal((await post(env, MEMBER, { type: 'text', text: '  More playlists, please.  ' })).res.status, 200)
  const url = `https://blossom.onlyboosts.social/${'a'.repeat(64)}`
  assert.equal((await post(env, MEMBER, { type: 'voice', voice: { url, seconds: 42.4 }, text: 'About the charts' })).res.status, 200)
  const stored = await Promise.all(kv.entries().map(async (k) => JSON.parse(await kv.get(k))))
  const text = stored.find((x) => x.type === 'text'), voice = stored.find((x) => x.type === 'voice')
  assert.equal(text.text, 'More playlists, please.')
  assert.deepEqual(voice.voice, { url, seconds: 42 })
  // Ten minutes for this voice note (Reed, 2026-12-19); the boost keeps three.
  assert.equal((await post(env, MEMBER, { type: 'voice', voice: { url, seconds: 600 } })).res.status, 200)
  assert.equal(voice.text, 'About the charts')
})

await check('the signature is held to its request: body, URL, method, clock, replay, signature, presence', async () => {
  const kv = makeKv(); const env = { SIGN_RATELIMIT: kv }
  const body = JSON.stringify({ type: 'text', text: 'real' })
  const cases = {
    'tampered body': await signedRequest(MEMBER, { body: JSON.stringify({ type: 'text', text: 'forged' }), signBody: body }),
    'another URL': await signedRequest(MEMBER, { body, signUrl: 'https://onlyboosts.social/api/other' }),
    'another method': await signedRequest(MEMBER, { body, signMethod: 'PUT' }),
    'stale': await signedRequest(MEMBER, { body, createdAt: Math.floor(Date.now() / 1000) - NIP98_SKEW_SECS - 30 }),
    'from the future': await signedRequest(MEMBER, { body, createdAt: Math.floor(Date.now() / 1000) + NIP98_SKEW_SECS + 30 }),
    'bad signature': await signedRequest(MEMBER, { body, tamper: true }),
    'no header': new Request(URL_, { method: 'POST', body }),
  }
  for (const [name, request] of Object.entries(cases)) {
    const res = await onRequestPost({ request, env })
    assert.equal(res.status, 401, name)
  }
  assert.equal(kv.entries().length, 0, 'nothing refused was stored')
  // The same signed request twice: the second is a replay.
  const once = await signedRequest(MEMBER, { body })
  const again = new Request(once.url, { method: 'POST', headers: { Authorization: once.headers.get('Authorization') }, body })
  assert.equal((await onRequestPost({ request: once, env })).status, 200)
  assert.equal((await onRequestPost({ request: again, env })).status, 401, 'replay')
  assert.equal(kv.entries().length, 1)
})

await check('empty, over-long and unusable sends are refused with a sentence, and nothing is stored', async () => {
  const kv = makeKv(); const env = { SIGN_RATELIMIT: kv }
  const bad = [
    { type: 'survey', answers: { invented: 'x', phone: 'nope' } },
    { type: 'text', text: '   ' },
    { type: 'text', text: 'x'.repeat(5001) },
    { type: 'poll' },
    { type: 'voice', voice: { url: `https://example.com/${'a'.repeat(64)}.mp3`, seconds: 10 } },
    // Primal's host is refused now: voice notes live on the site's own server.
    { type: 'voice', voice: { url: `https://blossom.primal.net/${'a'.repeat(64)}.mp3`, seconds: 10 } },
    { type: 'voice', voice: { url: `https://blossom.onlyboosts.social.evil.com/${'a'.repeat(64)}`, seconds: 10 } },
    { type: 'voice', voice: { url: 'https://blossom.onlyboosts.social/not-a-hash.mp3', seconds: 10 } },
    { type: 'voice', voice: { url: `http://blossom.onlyboosts.social/${'a'.repeat(64)}`, seconds: 10 } },
    { type: 'voice', voice: { url: `https://blossom.onlyboosts.social/${'a'.repeat(64)}`, seconds: 601 } },
    { type: 'voice', voice: { url: `https://blossom.onlyboosts.social/${'a'.repeat(64)}`, seconds: 0 } },
  ]
  for (const payload of bad) {
    const { res, data } = await post(env, MEMBER, payload)
    assert.equal(res.status, 400, JSON.stringify(payload).slice(0, 80))
    assert.equal(typeof data.error, 'string')
    assert.doesNotMatch(data.error, /—/, 'no em dash in a sentence a member reads')
  }
  assert.equal(kv.entries().length, 0)
  const big = await onRequestPost({ request: await signedRequest(MEMBER, { body: JSON.stringify({ type: 'text', text: 'x'.repeat(40000) }) }), env })
  assert.equal(big.status, 413)
})

await check(`one account sends at most ${FEEDBACK_DAILY_LIMIT} a UTC day`, async () => {
  const kv = makeKv(); const env = { SIGN_RATELIMIT: kv }
  for (let i = 0; i < FEEDBACK_DAILY_LIMIT; i++) assert.equal((await post(env, MEMBER, { type: 'text', text: `note ${i}` })).res.status, 200)
  const { res } = await post(env, MEMBER, { type: 'text', text: 'one too many' })
  assert.equal(res.status, 429)
  assert.equal(kv.entries().length, FEEDBACK_DAILY_LIMIT)
  // Another member is untouched, and the counter is keyed on the UTC day.
  assert.equal((await post(env, READER, { type: 'text', text: 'mine' })).res.status, 200)
  assert.ok(await kv.get(`feedback:count:${MEMBER_PK}:${utcDay(Date.now())}`))
})

await check('no KV is a 503, never an unreplayable proof accepted', async () => {
  const { res } = await post({}, MEMBER, { type: 'text', text: 'x' })
  assert.equal(res.status, 503)
})

// ── The read ────────────────────────────────────────────────────────────────
await check('the read is the readers\' alone: 403 to a member, newest first to a reader, no-store, no CORS', async () => {
  const kv = makeKv({ pageSize: 2 }); const env = { SIGN_RATELIMIT: kv }
  for (const t of ['first', 'second', 'third', 'fourth', 'fifth']) {
    assert.equal((await post(env, MEMBER, { type: 'text', text: t })).res.status, 200)
    await new Promise((r) => setTimeout(r, 3))
  }
  const stranger = await onRequestGet({ request: await signedRequest(MEMBER, { method: 'GET' }), env })
  assert.equal(stranger.status, 403)
  assert.equal((await stranger.json()).entries, undefined)
  const anon = await onRequestGet({ request: new Request(URL_), env })
  assert.equal(anon.status, 401)

  FEEDBACK_READERS.add(READER_PK)
  try {
    const res = await onRequestGet({ request: await signedRequest(READER, { method: 'GET' }), env })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('Cache-Control'), 'no-store')
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), null)
    const data = await res.json()
    assert.equal(data.count, 5)
    assert.deepEqual(data.entries.map((e) => e.text), ['fifth', 'fourth', 'third', 'second', 'first'], 'newest first, across list pages')
  } finally {
    FEEDBACK_READERS.delete(READER_PK)
  }
})

await check('the readers are Reed\'s key and the site\'s, as /.well-known/nostr.json names them', async () => {
  const names = JSON.parse(read('.well-known/nostr.json')).names
  assert.deepEqual([...FEEDBACK_READERS].sort(), [names._, names.onlyboosts].sort())
  assert.equal(FEEDBACK_BOT, names.boostbot)
})

// ── Calls ───────────────────────────────────────────────────────────────────
const HOUR = 3600 * 1000
const iso = (ms) => new Date(Math.floor(ms / 1000) * 1000).toISOString()
const putSlots = async (env, sk, slots) => {
  const body = JSON.stringify({ slots })
  const url = 'https://onlyboosts.social/api/feedback/slots'
  return slotsPut({ request: await signedRequest(sk, { method: 'PUT', body, url }), env })
}
const callPayload = (start, extra = {}) => ({ type: 'call', call: { start, mode: 'video', email: 'member@example.com', ...extra }, text: 'The charts' })

await check('the times offered are the readers\' to change: 403 to a member, cleaned and saved for a reader', async () => {
  const kv = makeKv(); const env = { SIGN_RATELIMIT: kv }
  const soon = iso(Date.now() + 48 * HOUR)
  assert.equal((await putSlots(env, MEMBER, [{ start: soon, minutes: 30 }])).status, 403)
  assert.equal(await kv.get(SLOTS_KEY), null, 'nothing saved for a member')
  assert.equal((await slotsPut({ request: new Request('https://onlyboosts.social/api/feedback/slots', { method: 'PUT', body: '{"slots":[]}' }), env })).status, 401)
  FEEDBACK_READERS.add(READER_PK)
  try {
    const later = iso(Date.now() + 72 * HOUR)
    const res = await putSlots(env, READER, [{ start: later, minutes: 45 }, { start: soon, minutes: 30 }, { start: soon, minutes: 30 }, { start: 'nonsense', minutes: 30 }, { start: later, minutes: 500 }])
    assert.equal(res.status, 200)
    assert.deepEqual(JSON.parse(await kv.get(SLOTS_KEY)), [{ start: soon, minutes: 30 }, { start: later, minutes: 45 }], 'one per start, in order, nonsense and an over-long call dropped')
  } finally {
    FEEDBACK_READERS.delete(READER_PK)
  }
})

/* A store with three offered times: one past, two ahead. */
function bookingEnv() {
  const kv = makeKv()
  const past = iso(Date.now() - 2 * HOUR), soon = iso(Date.now() + 24 * HOUR), later = iso(Date.now() + 48 * HOUR)
  kv.store.set(SLOTS_KEY, { value: JSON.stringify([{ start: past, minutes: 30 }, { start: soon, minutes: 30 }, { start: later, minutes: 60 }]), expires: 0 })
  return { env: { SIGN_RATELIMIT: kv }, kv, past, soon, later }
}

await check('an open time is booked once: marked, stored with its length, and gone from the public list', async () => {
  const { env, kv, soon, later } = bookingEnv()
  const before = await (await slotsGet({ env })).json()
  assert.deepEqual(before.slots.map((x) => x.start), [soon, later], 'the past time is not offered')
  const { res, data } = await post(env, MEMBER, callPayload(soon))
  assert.equal(res.status, 200, JSON.stringify(data))
  assert.equal(data.start, soon)
  assert.ok(await kv.get(BOOKED_PREFIX + soon), 'the time is marked')
  const e = JSON.parse(await kv.get(kv.entries()[0]))
  assert.deepEqual(e.call, { start: soon, minutes: 30, mode: 'video', email: 'member@example.com' })
  assert.equal(e.text, 'The charts')
  const after = await slotsGet({ env })
  assert.equal(after.headers.get('Cache-Control'), 'no-store')
  const open = await after.json()
  assert.deepEqual(open.slots, [{ start: later, minutes: 60 }], 'only the open time, and nothing about the booking')
  assert.doesNotMatch(JSON.stringify(open), /member@example|booked|pubkey|[0-9a-f]{64}/)
})

await check('a taken time, a past time and a time never offered are refused with 409 and nothing is stored', async () => {
  const { env, kv, past, soon } = bookingEnv()
  assert.equal((await post(env, MEMBER, callPayload(soon))).res.status, 200)
  const taken = await post(env, READER, callPayload(soon, { email: 'second@example.com' }))
  assert.equal(taken.res.status, 409)
  assert.match(taken.data.error, /Someone just took that time/)
  assert.equal(taken.data.refresh, true)
  const gone = await post(env, READER, callPayload(past))
  assert.equal(gone.res.status, 409)
  assert.match(gone.data.error, /already passed/)
  const never = await post(env, READER, callPayload(iso(Date.now() + 5 * HOUR)))
  assert.equal(never.res.status, 409)
  assert.match(never.data.error, /no longer offered/)
  assert.equal(kv.entries().length, 1, 'only the first booking was stored')
  assert.equal(JSON.parse(await kv.get(BOOKED_PREFIX + soon)).pubkey, MEMBER_PK, 'the mark is still the first booker\'s')
})

await check('a booking needs a video or audio call and a plausible email address', async () => {
  const { env, kv, soon } = bookingEnv()
  for (const bad of [{ mode: 'phone' }, { email: '' }, { email: 'not-an-email' }, { email: 'a@b' }, { email: `${'x'.repeat(250)}@example.com` }, { email: '<a>@b.com' }]) {
    const { res } = await post(env, MEMBER, callPayload(soon, bad))
    assert.equal(res.status, 400, JSON.stringify(bad))
  }
  assert.equal(await kv.get(BOOKED_PREFIX + soon), null, 'a refused booking takes nothing')
  assert.equal((await post(env, MEMBER, callPayload(soon, { mode: 'audio' }))).res.status, 200)
})

await check('the reader sees every offered time with whether it is booked', async () => {
  const { env, soon, later, past } = bookingEnv()
  await post(env, MEMBER, callPayload(soon))
  FEEDBACK_READERS.add(READER_PK)
  try {
    const data = await (await onRequestGet({ request: await signedRequest(READER, { method: 'GET' }), env })).json()
    assert.deepEqual(data.slots, [{ start: past, minutes: 30, booked: false }, { start: soon, minutes: 30, booked: true }, { start: later, minutes: 60, booked: false }])
    assert.equal(data.entries[0].call.email, 'member@example.com')
  } finally {
    FEEDBACK_READERS.delete(READER_PK)
  }
})

// ── Message Me on Nostr (NIP-17), offline ──────────────────────────────────
/* The member's signer as the widget's dmSigner gives it to lib/nip17.js. */
const signerFor = (sk) => ({
  encrypt: async (pk, text) => nip44.encrypt(text, nip44.getConversationKey(sk, pk)),
  sign: async (tmpl) => finalizeEvent(tmpl, sk),
})
const SENDER = generateSecretKey(), SENDER_PK = getPublicKey(SENDER)

await check('a NIP-17 message unwraps for its recipient: the text, kind 14, the p tag, the seal signed by the sender, a one-time wrap key', async () => {
  const R = generateSecretKey(), R_PK = getPublicKey(R)
  const now = Math.floor(Date.now() / 1000)
  const rumor = N17.makeRumor({ from: SENDER_PK, to: R_PK, content: 'More playlists, please.', now })
  assert.equal(rumor.sig, undefined, 'the rumor is never signed')
  const seal = await N17.sealFor(rumor, R_PK, { ...signerFor(SENDER), now })
  const wrap = N17.wrapFor(seal, R_PK, { now })
  assert.equal(wrap.kind, 1059)
  assert.deepEqual(wrap.tags, [['p', R_PK]])
  assert.notEqual(wrap.pubkey, SENDER_PK, 'the wrap is not signed by the sender')
  assert.ok(wrap.created_at <= now && wrap.created_at > now - 2 * 86400 - 1)
  assert.ok(seal.created_at <= now && seal.created_at > now - 2 * 86400 - 1)
  assert.deepEqual(seal.tags, [])
  const open = N17.unwrap(wrap, R)
  assert.equal(open.seal.pubkey, SENDER_PK)
  assert.equal(open.rumor.kind, 14)
  assert.equal(open.rumor.content, 'More playlists, please.')
  assert.deepEqual(open.rumor.tags, [['p', R_PK]])
  assert.throws(() => N17.unwrap(wrap, generateSecretKey()), 'nobody else can open it')
  // A signer that signs as someone else is caught before anything is wrapped.
  await assert.rejects(N17.sealFor(rumor, R_PK, { ...signerFor(generateSecretKey()), now }), /unexpected seal/)
})

const inspectedWith = (mine) => ({ reed: { relays: ['wss://reed-a.example', 'wss://reed-b.example'], source: '10050' }, mine })
function recordingPublish({ refuse = [] } = {}) {
  const calls = []
  const publish = async (urls, ev) => {
    calls.push({ urls, ev })
    const ok = urls.filter((u) => !refuse.some((r) => u.includes(r)))
    return { ok, failed: urls.filter((u) => !ok.includes(u)).map((url) => ({ url, reason: 'refused' })) }
  }
  return { calls, publish }
}

await check('sendToReed addresses Reed alone, to his relays, and saves the sender\'s own copy to theirs', async () => {
  const { calls, publish } = recordingPublish()
  const inspected = inspectedWith({ state: 'has', relays: ['wss://mine.example'], writeRelays: ['wss://w.example', 'wss://purplepag.es'] })
  const r = await N17.sendToReed({ me: SENDER_PK, content: '  Hello Reed  ', inspected, signer: signerFor(SENDER), publish, to: getPublicKey(generateSecretKey()) })
  assert.deepEqual(r, { delivered: ['wss://reed-a.example', 'wss://reed-b.example'], copy: 'saved', added: null })
  assert.equal(calls.length, 2, 'no relay list published: they have one')
  assert.deepEqual(calls[0].urls, inspected.reed.relays)
  assert.deepEqual(calls[0].ev.tags, [['p', N17.DM_RECIPIENT]], 'the recipient is locked, whatever the caller passes')
  assert.equal(N17.DM_RECIPIENT, '32092ec1a258c9f2c11a9a5bb53b127ca20941f1803dd7f6715050ff8e9fd13a')
  assert.deepEqual(calls[1].urls, ['wss://mine.example'])
  const mine = N17.unwrap(calls[1].ev, SENDER)
  assert.equal(mine.rumor.content, 'Hello Reed')
  assert.deepEqual(mine.rumor.tags, [['p', N17.DM_RECIPIENT]], 'the copy is the same message to Reed')
  assert.throws(() => N17.unwrap(calls[0].ev, SENDER), 'the sender cannot open Reed\'s wrap')
})

await check('success needs one of Reed\'s relays; the sender\'s copy failing is reported, never fatal', async () => {
  const inspected = inspectedWith({ state: 'has', relays: ['wss://mine.example'], writeRelays: ['wss://purplepag.es'] })
  const none = recordingPublish({ refuse: ['reed-'] })
  await assert.rejects(N17.sendToReed({ me: SENDER_PK, content: 'x', inspected, signer: signerFor(SENDER), publish: none.publish }), /None of Reed/)
  assert.equal(none.calls.length, 1, 'no copy is saved for a message that did not go')
  const one = recordingPublish({ refuse: ['reed-b', 'mine'] })
  const r = await N17.sendToReed({ me: SENDER_PK, content: 'x', inspected, signer: signerFor(SENDER), publish: one.publish })
  assert.deepEqual(r.delivered, ['wss://reed-a.example'])
  assert.equal(r.copy, 'failed')
})

await check('a relay list is published only over a confirmed absence: never over one that exists or might', async () => {
  for (const state of ['has', 'unknown']) {
    const { calls, publish } = recordingPublish()
    const inspected = inspectedWith({ state, relays: state === 'has' ? ['wss://mine.example'] : [], writeRelays: ['wss://w.example', 'wss://purplepag.es'] })
    await assert.rejects(N17.sendToReed({ me: SENDER_PK, content: 'x', inspected, addRelays: ['wss://nos.lol'], signer: signerFor(SENDER), publish }), /nothing was added/, state)
    assert.equal(calls.length, 0, `${state}: nothing published at all`)
  }
  const { calls, publish } = recordingPublish()
  const inspected = inspectedWith({ state: 'none', relays: [], writeRelays: ['wss://w.example', 'wss://purplepag.es'] })
  const r = await N17.sendToReed({ me: SENDER_PK, content: 'x', inspected, addRelays: ['wss://relay.0xchat.com', 'wss://nos.lol/', 'wss://relay.onlyboosts.social'], signer: signerFor(SENDER), publish })
  assert.equal(calls[0].ev.kind, 10050)
  assert.equal(calls[0].ev.pubkey, SENDER_PK)
  assert.deepEqual(calls[0].ev.tags, [['relay', 'wss://relay.0xchat.com'], ['relay', 'wss://nos.lol']], 'our own relay is never listed')
  assert.deepEqual(calls[0].urls, ['wss://w.example', 'wss://purplepag.es'], 'to their write relays and purplepag.es')
  assert.deepEqual(r.added, ['wss://relay.0xchat.com', 'wss://nos.lol'])
  assert.deepEqual(calls[2].urls, ['wss://relay.0xchat.com', 'wss://nos.lol'], 'their copy goes to the relays just added')
  // Without adding, a member with no list sends, and their copy is skipped.
  const skip = recordingPublish()
  const r2 = await N17.sendToReed({ me: SENDER_PK, content: 'x', inspected, signer: signerFor(SENDER), publish: skip.publish })
  assert.equal(r2.copy, 'skipped')
  assert.equal(skip.calls.length, 1)
  assert.ok(!N17.SUGGESTED_DM_RELAYS.some((x) => /onlyboosts/.test(x.url)))
  assert.deepEqual(N17.SUGGESTED_DM_RELAYS.filter((x) => x.checked).map((x) => x.url), ['wss://relay.0xchat.com', 'wss://auth.nostr1.com', 'wss://nos.lol'])
})

await check('inspectRelays: "none" only when every relay asked has answered; Reed falls back to his 10002 write relays', async () => {
  const listBy = (sk, kind, tags) => finalizeEvent({ kind, created_at: 1700000000, tags, content: '' }, sk)
  const myOutbox = listBy(SENDER, 10002, [['r', 'wss://w.example'], ['r', 'wss://readonly.example', 'read']])
  const run = async ({ my10050 = null, fail = [], reed10050 = true }) => {
    const reedSk = null
    const query = async (urls, filter) => {
      const asked = [...new Set(urls)]
      const failed = asked.filter((u) => fail.includes(u))
      const answered = asked.filter((u) => !failed.includes(u))
      let events = []
      const [kind] = filter.kinds, [author] = filter.authors
      if (author === SENDER_PK && kind === 10002) events = [myOutbox]
      if (author === SENDER_PK && kind === 10050 && my10050) events = [my10050]
      if (author === N17.DM_RECIPIENT && kind === 10050 && reed10050) events = [{ kind: 10050, created_at: 1, tags: [['relay', 'wss://nos.lol'], ['relay', 'wss://relay.0xchat.com']] }]
      if (author === N17.DM_RECIPIENT && kind === 10002) events = [{ kind: 10002, created_at: 1, tags: [['r', 'wss://reed-write.example'], ['r', 'wss://reed-read.example', 'read']] }]
      return { events, asked, answered, failed }
    }
    return N17.inspectRelays(SENDER_PK, { query })
  }
  const none = await run({})
  assert.equal(none.mine.state, 'none')
  assert.deepEqual(none.mine.writeRelays, ['wss://w.example', 'wss://purplepag.es'])
  assert.deepEqual(none.reed, { relays: ['wss://nos.lol', 'wss://relay.0xchat.com'], source: '10050' })
  assert.equal((await run({ fail: ['wss://readonly.example'] })).mine.state, 'unknown', 'one relay silent: not empty')
  const has = await run({ my10050: listBy(SENDER, 10050, [['relay', 'wss://dm.example']]), fail: ['wss://readonly.example'] })
  assert.equal(has.mine.state, 'has')
  assert.deepEqual(has.mine.relays, ['wss://dm.example'])
  assert.deepEqual((await run({ reed10050: false })).reed, { relays: ['wss://reed-write.example'], source: '10002' })
})

/* A WebSocket double: each relay's script answers what the client sends. */
function fakeSocket(scripts) {
  return class {
    constructor(url) {
      this.url = url
      const h = scripts[url]
      setTimeout(() => (h ? this.onopen?.() : this.onerror?.()), 0)
    }
    send(data) { scripts[this.url]?.(this, JSON.parse(data)) }
    emit(msg) { setTimeout(() => this.onmessage?.({ data: JSON.stringify(msg) }), 0) }
    close() {}
  }
}

await check('the relay I/O waits for every EOSE, drops forged events, and answers a relay\'s auth with the wrap\'s own key', async () => {
  const good = finalizeEvent({ kind: 10050, created_at: 1, tags: [['relay', 'wss://dm.example']], content: '' }, SENDER)
  const forged = { ...good, id: good.id, content: 'changed' }
  const WS = fakeSocket({
    'wss://a.example': (ws, m) => { if (m[0] === 'REQ') { ws.emit(['EVENT', m[1], forged]); ws.emit(['EVENT', m[1], good]); ws.emit(['EOSE', m[1]]) } },
    'wss://b.example': (ws, m) => { if (m[0] === 'REQ') ws.emit(['EOSE', m[1]]) },
  })
  const q = await N17.queryRelays(['wss://a.example', 'wss://b.example', 'wss://down.example'], { kinds: [10050] }, { WS, timeoutMs: 500 })
  assert.deepEqual(q.events.map((e) => e.id), [good.id], 'the forged copy is dropped')
  assert.deepEqual(q.answered.sort(), ['wss://a.example', 'wss://b.example'])
  assert.deepEqual(q.failed, ['wss://down.example'])

  const sk = generateSecretKey()
  const wrap = N17.wrapFor(await N17.sealFor(N17.makeRumor({ from: SENDER_PK, to: N17.DM_RECIPIENT, content: 'x' }), N17.DM_RECIPIENT, signerFor(SENDER)), N17.DM_RECIPIENT, { sk })
  let authedAs = null
  const PWS = fakeSocket({
    'wss://ok.example': (ws, m) => { if (m[0] === 'EVENT') ws.emit(['OK', m[1].id, true, '']) },
    'wss://auth.example': (ws, m) => {
      if (m[0] === 'EVENT' && !ws.authed) { ws.emit(['AUTH', 'challenge-1']); ws.emit(['OK', m[1].id, false, 'auth-required: sign in']) }
      else if (m[0] === 'AUTH') { ws.authed = true; authedAs = m[1].pubkey; ws.emit(['OK', m[1].id, true, '']) }
      else if (m[0] === 'EVENT') ws.emit(['OK', m[1].id, true, ''])
    },
    'wss://no.example': (ws, m) => { if (m[0] === 'EVENT') ws.emit(['OK', m[1].id, false, 'blocked: kind 1059']) },
  })
  const p = await N17.publishToRelays(['wss://ok.example', 'wss://auth.example', 'wss://no.example'], wrap, { WS: PWS, authSk: sk, timeoutMs: 500 })
  assert.deepEqual(p.ok.sort(), ['wss://auth.example', 'wss://ok.example'])
  assert.deepEqual(p.failed, [{ url: 'wss://no.example', reason: 'blocked: kind 1059' }])
  assert.equal(authedAs, wrap.pubkey, 'auth is by the one-time key, never the member')
})

await check('the page can open the Nostr window and nothing more; the widget signs the seal and the list, the page never does', () => {
  const api = read('login-widget/src/index.jsx')
  const apiObj = api.slice(api.indexOf('const api = {'), api.indexOf("if (typeof window !== 'undefined')"))
  assert.match(apiObj, /openNostrMessage\(\) \{/)
  assert.doesNotMatch(apiObj, /sendToReed|inspectRelays|dmSigner/, 'no sender on window.LBLogin')
  for (const k of [13, 10050]) {
    assert.ok(SA.SIGNER_PERM_KINDS.includes(k), `a remote signer is asked for ${k}`)
    assert.throws(() => SA.checkSiteSignTemplate({ kind: k }), new RegExp(`kind ${k}`))
  }
  assert.ok(SA.signerPerms().includes('nip44_encrypt'))
  const modal = read('login-widget/src/components/NostrMessageModal.jsx')
  assert.doesNotMatch(modal, /DM_RECIPIENT|recipient=|\bto:/, 'the window never chooses a recipient')
})

await check('the feedback voice note takes ten minutes; the boost recorder keeps its three', () => {
  assert.match(read('login-widget/src/components/VoiceRecorder.jsx'), /maxSeconds = VOICE_MAX_SECONDS \}\) \{/)
  assert.match(read('login-widget/src/components/FeedbackVoiceModal.jsx'), /const FEEDBACK_VOICE_MAX_SECONDS = 600\n[\s\S]*maxSeconds=\{FEEDBACK_VOICE_MAX_SECONDS\}/)
  assert.doesNotMatch(read('login-widget/src/components/ExternalBoostModal.jsx'), /maxSeconds=/, 'the boost form passes no maximum')
  assert.match(read('login-widget/src/lib/voiceMessage.js'), /export const VOICE_MAX_SECONDS = 180\n/)
})

// ── The invitation ──────────────────────────────────────────────────────────
const db = new DatabaseSync(':memory:')
db.exec(read('bots/global-boost-scan/d1/schema.sql'))
const stmt = (sql, args = []) => ({
  bind: (...a) => stmt(sql, a),
  first: async () => db.prepare(sql).get(...args) ?? null,
  all: async () => ({ results: db.prepare(sql).all(...args) }),
})
const DB = { prepare: (sql) => stmt(sql) }
const SITE_BOOSTER = 'b'.repeat(64), ELSEWHERE = 'c'.repeat(64), NOBODY = 'd'.repeat(64)
const ins = db.prepare('INSERT INTO boosts (event_id, booster_pubkey, created_at, sats, client_id) VALUES (?, ?, ?, ?, ?)')
ins.run('e1', SITE_BOOSTER, 1, 100, 'onlyboosts')
ins.run('e2', SITE_BOOSTER, 2, 100, 'fountain')
ins.run('e3', ELSEWHERE, 3, 100, 'fountain')
ins.run('e4', ELSEWHERE, 4, 100, null)
ins.run('e5', FEEDBACK_BOT, 5, 100, 'onlyboosts')

await check('invited: a boost from this site; not: boosts from elsewhere, nothing, or the site\'s bot; a reader always', async () => {
  assert.equal(await isEligible(DB, SITE_BOOSTER), true)
  assert.equal(await isEligible(DB, ELSEWHERE), false)
  assert.equal(await isEligible(DB, NOBODY), false)
  assert.equal(await isEligible(DB, FEEDBACK_BOT), false)
  for (const r of FEEDBACK_READERS) assert.equal(await isEligible(DB, r), true)
})

await check('the endpoint takes hex or npub, caches a yes for a day and a no for ten minutes, and 400s anything else', async () => {
  const ask = (q) => eligibleGet({ request: new Request(`https://onlyboosts.social/api/feedback/eligible?pubkey=${q}`), env: { DB } })
  const yes = await ask(SITE_BOOSTER)
  assert.deepEqual(await yes.json(), { eligible: true })
  assert.match(yes.headers.get('Cache-Control'), /max-age=86400/)
  const no = await ask(ELSEWHERE)
  assert.deepEqual(await no.json(), { eligible: false })
  assert.match(no.headers.get('Cache-Control'), /max-age=600/)
  const reedNpub = 'npub1xgyjasdztryl9sg6nfdm2wcj0j3qjs03sq7a0an32pg0lr5l6yaqxhgu7s'
  assert.deepEqual(await (await ask(reedNpub)).json(), { eligible: true })
  assert.equal((await ask('nope')).status, 400)
  assert.equal((await eligibleGet({ request: new Request(`https://onlyboosts.social/api/feedback/eligible?pubkey=${NOBODY}`), env: {} })).status, 503)
})

await check('the invitation query reads an index, never the whole table', () => {
  const plan = db.prepare('EXPLAIN QUERY PLAN ' + ELIGIBLE_SQL).all(SITE_BOOSTER).map((r) => r.detail).join(' | ')
  assert.match(plan, /USING (COVERING )?INDEX/, plan)
  assert.doesNotMatch(plan, /SCAN boosts(?! USING)/, plan)
})

// ── The answer sheet, the browser and the signer ───────────────────────────
await check('every question has a unique id, a known type, and unique option ids', () => {
  const ids = new Set()
  for (const q of FEEDBACK_QUESTIONS) {
    assert.ok(!ids.has(q.id), q.id); ids.add(q.id)
    assert.ok(['one', 'many', 'yesno', 'text'].includes(q.type), q.type)
    if (q.type !== 'text') {
      const o = q.options.map((x) => x.id)
      assert.equal(new Set(o).size, o.length, q.id)
    }
    for (const s of [q.prompt, q.hint, ...(q.options || []).map((x) => x.label)]) assert.doesNotMatch(s, /—/, 'no em dash in site copy')
  }
  assert.deepEqual(cleanAnswers(null), {})
  assert.deepEqual(cleanAnswers({ use: 'charts' }), {}, 'a pick-any answer must be a list')
})

await check('the service worker never stores /api/feedback, and the page cannot sign kind 27235', () => {
  const sw = read('sw.js')
  assert.match(sw, /function isPrivateFeedbackRequest\(url\) \{\n  return url\.pathname === '\/api\/feedback' \|\| url\.pathname\.startsWith\('\/api\/feedback\/'\);/)
  assert.match(sw, /if \(isPrivateFeedbackRequest\(url\)\) return; \/\/ network only, never cached/)
  assert.throws(() => SA.checkSiteSignTemplate({ kind: 27235 }), /kind 27235/)
  assert.ok(SA.SIGNER_PERM_KINDS.includes(27235), 'a remote signer is asked for it')
  const api = read('login-widget/src/index.jsx')
  assert.match(api, /async sendFeedback\(payload\) \{\n    await requireSigner\(\)/)
  assert.match(api, /async readFeedback\(\) \{\n    await requireSigner\(\)/)
})

await check('the nav button ships hidden on every page, and only feedback-nudge.js reveals it', () => {
  const nav = read('partials/nav.html')
  assert.match(nav, /<a class="nav-feedback" href="\/feedback" hidden data-feedback-button/)
  assert.match(nav, /aria-label="Take my survey">/)
  assert.match(nav, /<span class="nav-feedback-glyph" aria-hidden="true">📋<\/span>\s*<span class="nav-feedback-text">Survey<\/span>/)
  // The survey leads the page; every other way follows under one heading.
  const page = read('feedback.html')
  const order = ['id="questions"', 'Other Ways to Reach Me', 'id="call"', 'id="write"', 'id="voice"', 'id="email"', 'id="nostr"'].map((x) => page.indexOf(x))
  assert.ok(order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])), 'survey, then the other ways in order: ' + order)
  assert.match(page, /<h1>Your Opinion of OnlyBoosts<\/h1>/)
  assert.match(page, /<section class="fb-card fb-card--lead" id="questions"/)
  assert.match(page, /<section class="fb-card" id="call"/, 'the call no longer carries the accent')
  assert.doesNotMatch(page.slice(page.indexOf('<main'), page.indexOf('</main>')), /\u2014|\bwe\b|\bWe\b|\bus\b/, 'first person, no em dash in the copy')
  assert.match(read('assets/js/nav.js'), /import\('\/assets\/js\/feedback-nudge\.js\?v=/)
  for (const page of ['index.html', 'charts.html', 'feedback.html', 'about.html']) {
    assert.match(read(page), /<a class="nav-feedback" href="\/feedback" hidden data-feedback-button/, page)
  }
  const nudge = read('assets/js/feedback-nudge.js')
  assert.match(nudge, /\/api\/feedback\/eligible\?pubkey=/)
  assert.doesNotMatch(nudge, /login.?count|sign.?in.?count|visits/i, 'nothing counts sign-ins')
  for (const p of ['feedback.html', 'feedback-inbox.html']) assert.match(read(p), /<meta name="robots" content="noindex, nofollow" \/>/, p)
  assert.doesNotMatch(read('functions/sitemap.xml.js'), /\/feedback/)
})

console.log(`\n${passed} passed, ${failed} failed`)

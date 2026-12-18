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
    { type: 'voice', voice: { url: `https://blossom.onlyboosts.social/${'a'.repeat(64)}`, seconds: 181 } },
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

/**
 * favorites-read.js — read a member's PC 2.0 Favorites list (kind 10333) from
 * the relays, and say whether the answer can be believed.
 *
 * The merge (`favorites-merge.js`) never publishes on a read it does not
 * trust: rule 1 of the spec, because publishing over "the relay never
 * answered" republishes a whole library as empty, and publishing over a STALE
 * copy overwrites every favorite another app added since. Both were measured
 * on 2026-09-06 against Chad's own list: relay.fountain.fm refuses the kind
 * outright, and relay.mostr.pub held a three-day-old private-mode copy with
 * zero public tags, which read alone is an empty list. So this module does
 * the counting itself, per relay, on raw sockets — never a pool's aggregate
 * EOSE, which fires vacuously when nothing connected and cannot tell a relay
 * that answered from one that hung (BMB's `read-trust.ts` is the record).
 *
 * THE RULE. A relay is REACHED when its socket opened. It has ANSWERED when
 * it sent EOSE inside the window. The read is trustworthy when every reached
 * relay answered AND at least `minAnswers` did (two, where the set allows).
 * A relay that never connected is out of both counts, so one dead entry in
 * the default list does not degrade every read forever; a relay that
 * connected and then went silent is a genuine unknown, and degrades it. A
 * relay that CLOSED the subscription (fountain's "kinds not supported") is a
 * refusal, not an answer: it will never hold the event, so it is excluded the
 * way a dead entry is rather than counted as evidence of an empty list.
 *
 * THE EVENT. Only an event of the right kind, signed by the pubkey asked for,
 * whose signature verifies, counts at all — a relay serving another user's
 * list, or a tampered one, is ignored (the relay still answered). Among what
 * survives, newest `created_at` wins and a tie goes to the lowest id, NIP-01's
 * rule for a replaceable event.
 *
 * `connect` and `verify` are injectable so the test can script relays that
 * hang, refuse, forge and disagree; production takes the defaults.
 */
import { verifyEvent } from '/assets/widgets/nostr-tools.js?v=ob-v456'
/* The one definition of "which copy is the list": the spec's own, vendored in
 * the merge (vector 33), so the conformance suite tests the reader that ships. */
import { newest } from '/assets/js/favorites-merge.js?v=ob-v456'

/* Re-exported for the writer, which checks the browser's own copy of the
 * list with it (favorites-sync.js#loadCopy) and has no bundle import of its own. */
export { verifyEvent }

export const FAVORITES_KIND = 10333
export const RELAY_LIST_KIND = 10002

/**
 * The relays read by default: the four that held any copy of a real list on
 * 2026-09-06, plus `relay.primal.net`, which held nothing that day and the
 * CURRENT copy on 2026-09-08 (it accepts the kind; it had simply not been
 * written to yet). Primal matters for a second reason: it is in BoostMeBitch's
 * read set, and BMB takes the newest copy it hears within a short grace
 * period after the first event, so a relay it reads that we never write is a
 * stale copy that can win a race (Reed's test, 2026-09-08: a favorite made on
 * /show did not reach BMB until re-made). The writer unions the member's own
 * NIP-65 write relays through `extraRelays`. Not `relay.fountain.fm`, which
 * refuses the kind.
 *
 * ⚠️ NOT `relay.damus.io` SINCE 2026-10-30. It opened the socket and answered
 * nothing, to any REQ (kinds 0, 1 and 10333 alike, 10s each), and a relay that
 * opens and hangs is "reached, not answered", which degrades the read by the
 * rule below. So every read waited the full window and came back untrusted:
 * the hearts painted unknown and a click changed nothing (Reed's report: "I
 * have to click it twice", "20+ seconds"). Primal and nos.lol carry what BMB
 * reads there. It stays a PUBLISH target, where a hang costs nothing. Re-measure
 * before bringing it back.
 *
 * ⚠️ NOT `relay.mostr.pub` SINCE 2026-12-05. It answers every connection
 * with a 301 to relay.ditto.pub (since at least 2026-11-22, OB-back's
 * measurement; confirmed here the same day), so it never opens and holds
 * nothing. Ditto, where it points, is already in the set.
 */
export const READ_RELAYS = Object.freeze([
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://relay.ditto.pub',
])

export const DEFAULT_TIMEOUT_MS = 6000
export const MIN_ANSWERS = 2
/* Once MIN_ANSWERS relays have answered, the rest get this long and no more. */
export const QUORUM_GRACE_MS = 1500

/** `wss://Relay.Example/` → `wss://relay.example`; anything not ws(s) is dropped. */
export function normalizeRelayUrl(url) {
  if (typeof url !== 'string') return null
  let u
  try { u = new URL(url.trim()) } catch { return null }
  if (u.protocol !== 'wss:' && u.protocol !== 'ws:') return null
  u.hash = ''
  let s = u.toString()
  while (s.endsWith('/')) s = s.slice(0, -1)
  return s.toLowerCase()
}

/** Union, normalized, deduped, order kept. */
export function relaySet(base, extra = []) {
  const out = []
  const seen = new Set()
  for (const url of [...(base ?? []), ...(extra ?? [])]) {
    const n = normalizeRelayUrl(url)
    if (!n || seen.has(n)) continue
    seen.add(n)
    out.push(n)
  }
  return out
}

/**
 * Whether the ABSENCE of a newer event can be believed.
 *
 *   reached   relays whose socket opened and were not refusals
 *   answered  of those, the ones that sent EOSE inside the window
 *
 * ⚠️ A QUORUM, SINCE 2026-10-30 (Reed's call): enough relays answered, and a
 * relay that opened and stayed silent no longer degrades the read. Until then
 * every reached relay had to answer (BMB's read-trust rule), so one relay
 * that accepts a socket and never replies made every read untrusted after the
 * full window: relay.damus.io did exactly that on 2026-10-30 and the hearts
 * stopped working until it was dropped by hand. The accepted cost: if the
 * silent relay was the ONLY one holding a newer copy (an edit made in
 * another app that reached it alone), we read the older list and the next
 * click here writes over that edit. Every app writing the list publishes to
 * several relays, which is what makes that rare. `minAnswers` is clamped to
 * the set size so a one-relay set (a test, a private relay) is not
 * untrustworthy by construction.
 */
export function readIsTrustworthy({ reached, answered, minAnswers = MIN_ANSWERS, relayCount }) {
  const need = Math.max(1, Math.min(minAnswers, relayCount ?? minAnswers))
  return reached > 0 && answered >= need
}

/** The one event this read is allowed to believe: right kind, right author, real signature. */
export function acceptsEvent(pubkey, ev, verify, kind = FAVORITES_KIND, dTag = null) {
  if (!ev || typeof ev !== 'object') return false
  if (ev.kind !== kind) return false
  if (ev.pubkey !== pubkey) return false
  if (!Array.isArray(ev.tags) || typeof ev.content !== 'string') return false
  // An addressable event (kind 3xxxx) is keyed on its d tag too; one with
  // another d, or none, is a different event that happens to share the kind.
  if (dTag !== null && !ev.tags.some((t) => t[0] === 'd' && t[1] === dTag)) return false
  try { return verify(ev) === true } catch { return false }
}

/** NIP-01: for a replaceable event the newest `created_at` wins, ties to the
 *  lowest id. The merge's `newest`, re-exported for the writer. */
export { newest }

/** One relay, one REQ, one verdict. Never throws. `stops` collects a way to
 *  end the wait early (the quorum's grace running out). */
function readOne(url, pubkey, kind, { connect, verify, timeoutMs, now, dTag = null, stops = null, onAnswer = null, onEvent = null }) {
  return new Promise((resolve) => {
    const t0 = now()
    const subId = 'fav-' + Math.random().toString(36).slice(2, 10)
    const events = []
    let opened = false
    let settled = false
    let ws
    const finish = (status, extra = {}) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { ws?.close?.() } catch {}
      if (status === 'answered') onAnswer?.()
      resolve({ url, status, events, ms: now() - t0, ...extra })
    }
    stops?.push(() => finish(opened ? 'hung' : 'unreachable'))
    // 'hung' is a relay that opened and never said EOSE: reached, not answered.
    // 'unreachable' is one that never opened: out of both counts.
    const timer = setTimeout(() => finish(opened ? 'hung' : 'unreachable'), timeoutMs)
    try {
      ws = connect(url)
    } catch {
      finish('unreachable')
      return
    }
    ws.addEventListener('open', () => {
      opened = true
      try {
        ws.send(JSON.stringify(['REQ', subId, { kinds: [kind], authors: [pubkey], ...(dTag !== null ? { '#d': [dTag] } : {}) }]))
      } catch {
        finish('hung')
      }
    })
    ws.addEventListener('message', (m) => {
      let msg
      try { msg = JSON.parse(typeof m.data === 'string' ? m.data : String(m.data)) } catch { return }
      if (!Array.isArray(msg)) return
      const [type, id, payload] = msg
      if (type === 'EVENT' && id === subId) {
        if (acceptsEvent(pubkey, payload, verify, kind, dTag)) { events.push(payload); onEvent?.() }
        return
      }
      if (type === 'EOSE' && id === subId) { finish('answered'); return }
      if (type === 'CLOSED' && id === subId) { finish('refused', { reason: String(msg[2] ?? '') }); return }
      if (type === 'NOTICE' && typeof id === 'string' && /not supported|blocked|restricted/i.test(id)) {
        finish('refused', { reason: id })
      }
    })
    ws.addEventListener('error', () => finish(opened ? 'closed' : 'unreachable'))
    ws.addEventListener('close', () => finish(opened ? 'closed' : 'unreachable'))
  })
}

/**
 * Read `pubkey`'s favorites list.
 *
 * Resolves (never rejects) to:
 *   trusted   whether the merge may act on this read
 *   event     the newest verified kind-10333 event seen, or null
 *   read      what `plan()` takes: `{tags, content}` when trusted (an empty
 *             list when nobody holds one), NULL when not — and null is the
 *             point: it is not an empty list
 *   relays    one row per relay: url, status, ms, createdAt of what it held
 *   holding   relays that hold the winning event; stale ones are in `relays`
 *   seen      every distinct verified version read, newest first
 *   copies    one `{ relay, event }` per relay that returned a copy, the
 *             newest it sent, exactly as read: what the merge's `resend`
 *             takes (the old-copy rule, vector 35). A relay that held
 *             nothing has no row.
 */
export async function readFavorites(pubkey, options = {}) {
  return readNewestEvent(pubkey, FAVORITES_KIND, { waitWhenEmpty: true, ...options })
}

/**
 * The member's NIP-65 write relays, off their newest kind 10002 on the read
 * set. Best-effort: no list, or no trustworthy read, is `[]`, and the caller
 * unions the answer with the defaults either way. Capped at 16 the way the
 * widget caps its own read of the same event.
 */
export async function readWriteRelays(pubkey, options = {}) {
  const r = await readNewestEvent(pubkey, RELAY_LIST_KIND, options)
  if (!r.event) return []
  return relaySet(
    r.event.tags
      .filter((t) => t[0] === 'r' && typeof t[1] === 'string' && (!t[2] || t[2] === 'write'))
      .map((t) => t[1])
      .filter((u) => { try { const x = new URL(u); return !x.username && !x.password } catch { return false } }),
  ).slice(0, 16)
}

/** The read itself, for any replaceable kind (`dTag` for an addressable one); `readFavorites` is this with kind 10333. */
export async function readNewestEvent(pubkey, kind, {
  relays = READ_RELAYS,
  extraRelays = [],
  timeoutMs = DEFAULT_TIMEOUT_MS,
  minAnswers = MIN_ANSWERS,
  graceMs = QUORUM_GRACE_MS,
  connect = (url) => new WebSocket(url),
  verify = verifyEvent,
  now = () => Date.now(),
  dTag = null,
  waitWhenEmpty = false,
} = {}) {
  const urls = relaySet(relays, extraRelays)
  /* The quorum: once enough relays have answered, the rest get `graceMs`
     to answer too (a newer copy there still wins), then count as hung.

     ⚠️ ONLY WITH A LIST IN HAND (2026-12-05). "Nobody holds a list" is the
     one answer that can cost a member everything: the next heart publishes a
     one-entry list over the real one, which is how BoostMeBitch wiped Reed's
     81 favorites on 2026-11-18. So when the grace runs out and no relay has
     sent an event, the read keeps waiting for every relay until the timeout,
     and a holder that is merely slow still counts. A relay that hangs costs
     that wait and then counts as hung, as before; the quorum rule itself is
     unchanged. An event arriving after the grace has run out gives the rest
     one more grace, so a newer copy elsewhere still wins.

     Opt-in (`waitWhenEmpty`), and only `readFavorites` opts in: the relay
     list (10002) read before every favorites cycle and the settings event
     (30078) lose nothing to an early empty answer, and a member with no
     relay list would otherwise wait the whole timeout on a hung relay twice
     per click (the Coordinator's review, 2026-12-05). */
  const need = Math.max(1, Math.min(minAnswers, urls.length))
  const stops = []
  const stopAll = () => { for (const stop of stops) stop() }
  let answers = 0
  let grace = null
  let late = null
  let graceOver = false
  let anyEvent = false
  const onAnswer = () => {
    if (++answers === need && !grace) grace = setTimeout(() => { graceOver = true; if (anyEvent || !waitWhenEmpty) stopAll() }, graceMs)
  }
  const onEvent = () => {
    if (anyEvent) return
    anyEvent = true
    if (graceOver) late = setTimeout(stopAll, graceMs)
  }
  const opts = { connect, verify, timeoutMs, now, dTag, stops, onAnswer, onEvent }
  const rows = await Promise.all(urls.map((url) => readOne(url, pubkey, kind, opts)))
  clearTimeout(grace)
  clearTimeout(late)

  const candidates = rows.flatMap((r) => r.events)
  const event = newest(candidates)
  const reached = rows.filter((r) => r.status === 'answered' || r.status === 'hung' || r.status === 'closed').length
  const answered = rows.filter((r) => r.status === 'answered').length
  const trusted = readIsTrustworthy({ reached, answered, minAnswers, relayCount: urls.length })

  const copies = []
  const relaysOut = rows.map((r) => {
    const held = newest(r.events)
    if (held) copies.push({ relay: r.url, event: held })
    return {
      url: r.url,
      status: r.status,
      ms: r.ms,
      createdAt: held ? held.created_at : null,
      current: !!(held && event && held.id === event.id),
      ...(r.reason ? { reason: r.reason } : {}),
    }
  })
  const holding = relaysOut.filter((r) => r.current).map((r) => r.url)
  // Every distinct verified version this read saw, newest first. A stale
  // relay's older copy is how the writer notices, on a browser with no copy
  // of its own, that the newest list is much shorter than the one before it.
  const byId = new Map()
  for (const ev of candidates) if (!byId.has(ev.id)) byId.set(ev.id, ev)
  const seen = [...byId.values()].sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? -1 : 1))

  return {
    trusted,
    event,
    read: trusted ? (event ? { tags: event.tags, content: event.content } : { tags: [], content: '' }) : null,
    reached,
    answered,
    relays: relaysOut,
    holding,
    seen,
    copies,
  }
}

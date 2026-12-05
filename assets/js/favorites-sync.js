/**
 * favorites-sync.js — the writer. One favorite toggled on this site becomes
 * one publish of the member's kind-10333 list, through the spec's cycle:
 * read → merge → publish → record the baseline only when a relay took it.
 *
 * The pieces, each of which lives elsewhere and is only ORCHESTRATED here:
 *
 *   favorites-read.js    the read, and whether it can be believed
 *   favorites-merge.js   `plan`: the spec's reference merge, unchanged
 *   the widget           the signer (`LBLogin.signEvent`) and NIP-44 through
 *                        `LBLogin.getNDK().signer`; never NIP-04
 *   localStorage         the baseline, per pubkey per half, and the member's
 *                        Public/Private choice
 *
 * ONLYBOOSTS IS THE "ADOPT THE LIST" KIND OF WRITER. It has no library of its
 * own: what it renders IS the shared list, so it claims what it renders
 * (rule 2: "you may claim an entry you have adopted and will keep asserting;
 * you may never claim one you are merely carrying"). That is what lets a
 * member unfavorite here something another app added. It also means every
 * cycle starts with a HYDRATE pass: read the list, adopt it, and let `plan`
 * record the claims when the bytes already agree. A removal on a first
 * contact would otherwise be read as "another app's, carry it" and silently
 * not stick.
 *
 * THE MIGRATION GATE IS LIFTED (2026-10-03, docs/favorites.md). Until then
 * an item favorite was refused here, and so was a publish onto a list holding
 * legacy two-element items, because a reader that did not know the
 * three-element form turned an episode favorite into a favorite of the whole
 * show. BoostMeBitch has read and written `["i", feed, item]` since
 * 2026-09-07 (its PR #364) and StableKraft since 2026-09-08 (its PR #256), so
 * an item favorite is an ordinary change now and a legacy item on the list is
 * rewritten on the next publish (vector 27), as the spec requires.
 *
 * A NEW LIST IS PUBLIC. The spec's rule since its #47: an empty, untagged
 * list publishes into the tags and writes no `visibility` tag, because nobody
 * chose one. The Public/Private question (`needs-mode`) is asked only when
 * the list cannot say which half it lives in: entries in both halves with no
 * tag, or a `content` this signer cannot open.
 *
 * Every dependency with a side effect is injectable, so the test drives the
 * shipped cycle against scripted relays, a stand-in codec and a real key.
 * Nothing here is reached signed out; the bot cannot hold favorites.
 */
import { readFavorites, readWriteRelays, relaySet, acceptsEvent, newest, verifyEvent } from '/assets/js/favorites-read.js?v=ob-v361'
import {
  KIND, plan, parse, parseTags, statedVisibility, decodePlaintext, kindOf, feedIdOf, feedGuidOf,
} from '/assets/js/favorites-merge.js?v=ob-v361'

/* ⚠️ LOSING THE LIST IS THE WORST THING THIS SITE CAN DO TO A MEMBER
 * (Reed, 2026-12-05: "if I lose my favorites list, I lose my entire music
 * library... worse than losing your follower list"). On 2026-11-18 another
 * app published a 2-entry list over his 81 after a read that timed out, and
 * relays keep only the newest version (relay.ditto.pub keeps 20, about a
 * week of his edits). Five guards here, after Amethyst's BackupConflictGuard,
 * Nostur's FollowingGuardian and applesauce's timestamp rule:
 *
 *   1. THE BROWSER'S COPY. The newest signed list this browser has read or
 *      published is kept (`ob-fav-copy:<pubkey>`) and read beside the relays,
 *      newest wins (NIP-01), so a stale or empty relay answer can never take
 *      this browser backwards, and "no list" is not believed while the copy
 *      holds one.
 *   2. THE SHRINK CHECK. A newest list much shorter than the version before
 *      it (the copy, or on a browser with none an older version a stale relay
 *      still holds) is `shrunk`: the copy is not moved to it, and nothing is
 *      published on top of it until the member restores or keeps it.
 *      BoostMeBitch's threshold (its #601): at least 3 gone and more than half.
 *   3. THE PRE-SIGN CHECK. Before signing, every entry the read held must still
 *      be on the list unless the member removed it in this change, in either
 *      half; anything else is `would-drop` and nothing is signed. A defect in
 *      the merge would otherwise cost a member entries without a word.
 *   4. RESTORE ADDS, NEVER REMOVES. `restoreFrom` adds back every entry of an
 *      older version that the list no longer holds, in one publish, and a
 *      restore that brings back private entries keeps the whole list private,
 *      so restoring can never disclose anything.
 *   5. THE TIMESTAMP. A new list is signed at max(now, newest read + 1), so a
 *      slow clock cannot sign a list the relays would treat as older; past
 *      fifteen minutes ahead of this clock it refuses (`future-list`). */

/**
 * Where a list is published: the read set plus damus and snort, with the
 * member's own NIP-65 write relays unioned in. relay.mostr.pub was never a
 * publish target (it held a three-day-stale copy on 2026-09-06 and mirrored
 * rather than served) and left the read set on 2026-12-05, when it had been
 * 301ing to ditto for two weeks. Not relay.fountain.fm, which refuses the kind.
 *
 * ⚠️ EVERY RELAY THE OTHER APPS READ AND THAT ACCEPTS THE KIND IS IN HERE.
 * BoostMeBitch reads damus, primal, nos.lol and fountain (and the member's
 * NIP-65 set) and believes the newest copy it hears within a short grace
 * period; a relay in that set we do not write to is a stale copy waiting to
 * win a race. Primal was missing until 2026-09-08 and a favorite made on
 * /show did not reach BMB until it was re-made (Reed's test). StableKraft
 * reads nos.lol, snort, primal, theforest and damus (plus the member's own
 * relays); snort joined on 2026-10-03, answering a kind-10333 REQ with EOSE
 * that day and holding Reed's list after his first publish. A publish target
 * only: until 2026-10-30 the read set trusted a read only when every reached
 * relay answered, and one more relay there was one more way for a read to
 * degrade (a quorum of two since; see favorites-read.js).
 *
 * theforest.nostr1.com, StableKraft's fifth, was added the same day and
 * dropped the same day (Reed's call): it answers a read but took nothing on
 * the write (a members-only relay), so the socket bought nothing.
 */
export const PUBLISH_RELAYS = Object.freeze([
  'wss://nos.lol',
  'wss://relay.damus.io',
  'wss://relay.primal.net',
  'wss://relay.ditto.pub',
  'wss://relay.snort.social',
])

export const PUBLISH_TIMEOUT_MS = 8000
/* Once one relay has said OK the publish has landed (rule 2), so the member
 * waits this much longer for the rest and no more. A relay still pending is
 * reported `pending` and its socket is left to finish on its own timer, so a
 * slow relay still gets the event. Before this a hung relay (damus, 2026-10-30)
 * held every heart click for the full eight seconds. */
export const PUBLISH_GRACE_MS = 1500
const BASELINE_PREFIX = 'ob-fav-baseline:'
const MODE_PREFIX = 'ob-fav-mode:'
const COPY_PREFIX = 'ob-fav-copy:'
/* The shrink rule, BoostMeBitch's (its #601): at least this many gone, and
 * more than half of the list. One rule across the apps a member uses. */
export const SHRINK_MIN = 3
/* How far ahead of this clock a new list may be signed (Amethyst's limit). */
export const FUTURE_SLACK_S = 900
const EMPTY_BASELINE = Object.freeze({ public: [], private: [] })

// ---------------------------------------------------------------------------
// The device's own state: the baseline and the member's choice, per pubkey
// ---------------------------------------------------------------------------

/**
 * The baseline this device last agreed on for `pubkey`, per half. Losing it
 * is safe and guessing is not (rule 2), so anything malformed is empty.
 */
export function loadBaseline(store, pubkey) {
  try {
    const raw = store?.getItem?.(BASELINE_PREFIX + pubkey)
    if (!raw) return { public: [], private: [] }
    const p = JSON.parse(raw)
    const half = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [])
    return { public: half(p?.public), private: half(p?.private) }
  } catch {
    return { public: [], private: [] }
  }
}

export function saveBaseline(store, pubkey, baseline) {
  try {
    store?.setItem?.(BASELINE_PREFIX + pubkey, JSON.stringify({
      public: baseline?.public ?? [],
      private: baseline?.private ?? [],
    }))
  } catch {}
}

/** 'public' | 'private' | null (never chosen here). Anything else is null. */
export function loadMode(store, pubkey) {
  try {
    const v = store?.getItem?.(MODE_PREFIX + pubkey)
    return v === 'public' || v === 'private' ? v : null
  } catch {
    return null
  }
}

export function saveMode(store, pubkey, mode) {
  try {
    if (mode === 'public' || mode === 'private') store?.setItem?.(MODE_PREFIX + pubkey, mode)
    else store?.removeItem?.(MODE_PREFIX + pubkey)
  } catch {}
}

/**
 * This browser's copy of the member's list: the whole signed event, checked
 * again on the way out of storage, so an edited or foreign copy is no copy.
 */
export function loadCopy(store, pubkey, verify = verifyEvent) {
  try {
    const raw = store?.getItem?.(COPY_PREFIX + pubkey)
    if (!raw) return null
    const ev = JSON.parse(raw)
    return acceptsEvent(pubkey, ev, verify) ? ev : null
  } catch {
    return null
  }
}

export function saveCopy(store, pubkey, ev) {
  try {
    if (ev && ev.pubkey === pubkey && ev.kind === KIND) store?.setItem?.(COPY_PREFIX + pubkey, JSON.stringify(ev))
  } catch {}
}

/**
 * How many favorites an event holds: its public `i` tags plus the private
 * half's. NULL when it has a private half that was not opened, because a
 * count that leaves out a half compares nothing.
 */
export function entryCount(ev, privateTags) {
  if (!ev) return 0
  const pub = ev.tags.filter((t) => t[0] === 'i').length
  if (!ev.content) return pub
  if (!Array.isArray(privateTags)) return null
  return pub + privateTags.filter((t) => t[0] === 'i').length
}

/** At least SHRINK_MIN gone, and more than half of what there was. */
export function isShrink(from, to) {
  if (from == null || to == null) return false
  const lost = from - to
  return lost >= SHRINK_MIN && lost * 2 > from
}

/* An `i` tag's identity: its last element, the way BoostMeBitch counts. An
 * item is the same favorite in its legacy form and its three-element form. */
const identityOf = (tag) => tag[tag.length - 1]
const identities = (tags) => (tags ?? []).filter((t) => t[0] === 'i' && t.length > 1).map(identityOf)

/**
 * Guard 3: the identities the read held that the publish would not, less the
 * ones the member removed in this change. Empty means the publish is safe.
 *
 *   readTags / readPrivate   the list as read (readPrivate NULL when opaque)
 *   readContent              the read's `content`
 *   publish                  plan's publish: { tags, content, privatePlaintext }
 */
export function droppedEntries({ readTags, readPrivate, readContent, publish, removed = [] }) {
  // An opaque half is carried byte for byte (rule 4); anything else lost it.
  if (readPrivate === null && readContent) {
    if (publish.content !== readContent) return ['<the private half>']
  }
  const before = new Set([...identities(readTags), ...identities(readPrivate ?? [])])
  let afterPrivate = []
  if (typeof publish.privatePlaintext === 'string') {
    afterPrivate = decodePlaintext(publish.privatePlaintext) ?? []
  } else if (publish.content && publish.content === readContent) {
    afterPrivate = readPrivate ?? []
  }
  const after = new Set([...identities(publish.tags), ...identities(afterPrivate)])
  const allowed = new Set(removed)
  return [...before].filter((id) => !after.has(id) && !allowed.has(id))
}

/** What a change removes, as identities (the last element of its tag). */
function removedBy(changes) {
  const out = []
  for (const c of changes) {
    if (c.op !== 'remove') continue
    out.push(c.kind === 'item' ? c.itemId : c.id)
  }
  return out
}

/**
 * Guard 4: the changes that put back every entry of `reference` that
 * `current` no longer holds. Adds only. An item whose feed is unknown (a
 * legacy entry with nothing above it) cannot be placed and is left out.
 */
export function restoreChanges(current, reference) {
  const key = (e) => (e.kind === 'podcast:item:guid' ? `${e.id} @ ${e.feed ?? ''}` : e.id)
  const have = new Set((current ?? []).map(key))
  const out = []
  for (const e of reference ?? []) {
    const k = key(e)
    if (have.has(k)) continue
    have.add(k)
    if (e.kind === 'podcast:guid') out.push({ op: 'add', kind: 'feed', id: e.id, medium: e.medium ?? null })
    else if (e.kind === 'podcast:publisher:guid') out.push({ op: 'add', kind: 'artist', id: e.id, medium: e.medium ?? null })
    else if (e.kind === 'podcast:item:guid' && e.feed) out.push({ op: 'add', kind: 'item', feedId: feedIdOf(e.feed), itemId: e.id, medium: e.medium ?? null })
  }
  return out
}

/** Both halves of an event as entries, the private half when opened. */
function entriesOf(ev, privateTags) {
  if (!ev) return []
  const pub = parse({ tags: ev.tags, content: '' }).entries
  const priv = Array.isArray(privateTags) ? parseTags(privateTags).entries : []
  return [...pub, ...priv]
}

// ---------------------------------------------------------------------------
// Adopting the list, and changing it
// ---------------------------------------------------------------------------

/**
 * Both halves of the list as `plan`'s local groups: every readable entry,
 * feeds and artists as their own groups, items under their feed's group. The
 * merge's `parse` reads the public tags only, so the private half is parsed
 * here with the same grouping rules (it is a tag array) and adopted beside
 * them: a private entry another app wrote has to be claimed too, or
 * unfavoriting it here never sticks. A legacy item whose feed nobody knows
 * is not adoptable (no group can hold it); `plan` carries it untouched
 * because nothing claims it.
 */
export function adoptLocal(parsed, parsedPrivate = null) {
  const groups = new Map()
  const group = (id, medium) => {
    let g = groups.get(id)
    if (!g) {
      g = { id, medium: medium ?? null, items: [], favorited: false }
      groups.set(id, g)
    }
    return g
  }
  const entries = [...(parsed?.entries ?? []), ...(parsedPrivate?.entries ?? [])]
  for (const e of entries) {
    if (e.kind === 'podcast:publisher:guid') {
      group(e.id, e.medium).favorited = true
    } else if (e.kind === 'podcast:guid') {
      group(e.id, e.medium).favorited = true
    } else if (e.kind === 'podcast:item:guid') {
      if (!e.feed) continue
      const g = group(feedIdOf(e.feed), e.medium)
      if (!g.items.includes(e.id)) g.items.push(e.id)
    }
  }
  return [...groups.values()]
}

/**
 * One change to the adopted list.
 *
 *   { op: 'add'|'remove', kind: 'feed'|'artist', id, medium }
 *   { op: 'add'|'remove', kind: 'item', feedId, itemId, medium }
 *
 * `id`/`feedId` are full NIP-73 identifiers (`podcast:guid:…`,
 * `podcast:publisher:guid:…`), `itemId` is `podcast:item:guid:…`. Returns a
 * new local array; the input is not mutated.
 */
export function applyChange(local, change) {
  const out = (local ?? []).map((g) => ({ ...g, items: [...(g.items ?? [])] }))
  const find = (id) => out.find((g) => g.id === id)
  if (change.kind === 'feed' || change.kind === 'artist') {
    let g = find(change.id)
    if (change.op === 'add') {
      if (!g) { g = { id: change.id, medium: change.medium ?? null, items: [], favorited: true }; out.push(g) }
      g.favorited = true
      if (change.medium && !g.medium) g.medium = change.medium
    } else if (g) {
      g.favorited = false
    }
  } else if (change.kind === 'item') {
    let g = find(change.feedId)
    if (change.op === 'add') {
      if (!g) { g = { id: change.feedId, medium: change.medium ?? null, items: [], favorited: false }; out.push(g) }
      if (!g.items.includes(change.itemId)) g.items.push(change.itemId)
      if (change.medium && !g.medium) g.medium = change.medium
    } else if (g) {
      g.items = g.items.filter((id) => id !== change.itemId)
    }
  }
  // A group holding nothing contributes nothing; drop it so the local set
  // says what it means.
  return out.filter((g) => g.favorited === true || g.items.length > 0)
}

/** What the change wants, for the gate and the UI. */
export function validateChange(change) {
  if (!change || (change.op !== 'add' && change.op !== 'remove')) return 'bad-op'
  if (change.kind === 'feed') return kindOf(change.id) === 'podcast:guid' ? null : 'bad-id'
  if (change.kind === 'artist') return kindOf(change.id) === 'podcast:publisher:guid' ? null : 'bad-id'
  if (change.kind === 'item') {
    if (kindOf(change.feedId) !== 'podcast:guid') return 'bad-id'
    if (kindOf(change.itemId) !== 'podcast:item:guid') return 'bad-id'
    return null
  }
  return 'bad-kind'
}

// ---------------------------------------------------------------------------
// Publishing
// ---------------------------------------------------------------------------

/**
 * Send one signed event to each relay and wait for its OK. Resolves (never
 * rejects) to `{ landed, relays }`: `landed` is at least one `OK true`, which
 * is what allows the baseline to be recorded (rule 2). A relay that answers
 * `OK false` reports its reason; one that never answers is `timeout`.
 */
export function publishEvent(signed, relays, {
  connect = (url) => new WebSocket(url),
  timeoutMs = PUBLISH_TIMEOUT_MS,
  graceMs = PUBLISH_GRACE_MS,
  now = () => Date.now(),
} = {}) {
  const rows = new Map()
  let release = null
  let grace = null
  const one = (url) => new Promise((resolve) => {
    const t0 = now()
    let settled = false
    let opened = false
    let ws
    const finish = (status, reason) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { ws?.close?.() } catch {}
      const row = { url, status, ms: now() - t0, ...(reason ? { reason } : {}) }
      rows.set(url, row)
      if (status === 'ok' && !grace && release) grace = setTimeout(release, graceMs)
      resolve(row)
    }
    const timer = setTimeout(() => finish(opened ? 'timeout' : 'unreachable'), timeoutMs)
    try { ws = connect(url) } catch { finish('unreachable'); return }
    ws.addEventListener('open', () => {
      opened = true
      try { ws.send(JSON.stringify(['EVENT', signed])) } catch { finish('timeout') }
    })
    ws.addEventListener('message', (m) => {
      let msg
      try { msg = JSON.parse(typeof m.data === 'string' ? m.data : String(m.data)) } catch { return }
      if (!Array.isArray(msg) || msg[0] !== 'OK' || msg[1] !== signed.id) return
      if (msg[2] === true) finish('ok')
      else finish('rejected', String(msg[3] ?? ''))
    })
    ws.addEventListener('error', () => finish(opened ? 'timeout' : 'unreachable'))
    ws.addEventListener('close', () => finish(opened ? 'timeout' : 'unreachable'))
  })
  const report = () => {
    clearTimeout(grace)
    const out = relays.map((url) => rows.get(url) ?? { url, status: 'pending', ms: now() - started })
    return { landed: out.some((r) => r.status === 'ok'), relays: out }
  }
  const started = now()
  const early = new Promise((resolve) => { release = () => resolve(report()) })
  const all = Promise.all(relays.map(one)).then(report)
  return Promise.race([all, early])
}

// ---------------------------------------------------------------------------
// The cycle
// ---------------------------------------------------------------------------

/**
 * The signer-side dependencies, as production wires them off the widget. A
 * signer without NIP-44 gets `canDecrypt: false` and `encrypt: null`: it
 * carries the private half and cannot write into it, and says so on screen.
 * NIP-04 is never used here; the spec's private half is NIP-44 and a NIP-04
 * ciphertext would read as opaque to every other app.
 */
export async function widgetDeps(LBLogin) {
  const user = LBLogin?.getUser?.()
  const pubkey = user?.pubkey ?? null
  if (!pubkey) return { pubkey: null }
  const ndk = LBLogin.getNDK?.()
  const signer = ndk?.signer ?? null
  const me = ndk?.getUser?.({ pubkey }) ?? null
  let nip44 = false
  try {
    if (signer && typeof signer.encrypt === 'function') {
      if (typeof signer.encryptionEnabled === 'function') {
        const list = await signer.encryptionEnabled('nip44')
        nip44 = Array.isArray(list) ? list.includes('nip44') : true
      } else nip44 = true
    }
  } catch { nip44 = false }
  return {
    pubkey,
    sign: (template) => LBLogin.signEvent(template),
    canDecrypt: nip44,
    decrypt: nip44 ? (content) => signer.decrypt(me, content, 'nip44') : null,
    encrypt: nip44 ? (text) => signer.encrypt(me, text, 'nip44') : null,
  }
}

/**
 * Read the list for rendering. Decrypts the private half when `deps.decrypt`
 * is given (the viewer's own list); a foreign list's private half stays
 * opaque. Resolves to `{ trusted, event, entries, parsed, parsedPrivate,
 * readPrivate, relays }`: `entries` is both halves in one array, each entry
 * carrying `half: 'public' | 'private'`; `parsed` is null on an untrusted
 * read, `parsedPrivate` null when the half could not be opened.
 */
export async function fetchFavorites(pubkey, deps = {}) {
  const L = await readList(pubkey, deps)
  if (!L.trusted) return { trusted: false, event: L.relayEvent, entries: [], parsed: null, parsedPrivate: null, readPrivate: null, relays: L.relays, shrunk: null }
  const parsed = parse(L.read, L.readPrivate)
  const parsedPrivate = L.readPrivate ? parseTags(L.readPrivate) : null
  const entries = [
    ...parsed.entries.map((e) => ({ ...e, half: 'public' })),
    ...(parsedPrivate?.entries ?? []).map((e) => ({ ...e, half: 'private' })),
  ]
  return {
    trusted: true, event: L.event, entries, parsed, parsedPrivate, readPrivate: L.readPrivate,
    relays: L.relays, read: L.read, fromCopy: L.fromCopy, shrunk: L.shrunk,
  }
}

/**
 * The read every cycle starts from: the relays, with this browser's copy
 * folded in (guard 1) and the shrink check run (guard 2). Resolves to
 *
 *   trusted     as the reader says; the copy never makes a bad read good
 *   event       the newest of the relays' event and the copy
 *   read        `{tags, content}` of that event, or the empty list
 *   readPrivate its private half, opened when `deps.decrypt` can
 *   fromCopy    the copy was newer than anything a relay held
 *   shrunk      null, or { from, to, fromAt, at, reference, current } when
 *               the newest list is much shorter than the version before it
 *   relayEvent  what the relays alone answered, for the UI
 *
 * The copy moves to the newest list only when that list is not a shrink and
 * both counts could be made; a shrink leaves it where it was, as the
 * version to restore.
 */
async function readList(pubkey, deps) {
  const extra = await safeWriteRelays(pubkey, deps)
  const r = await readFavorites(pubkey, readOptions(deps, extra))
  const store = deps.store ?? null
  const copy = store ? loadCopy(store, pubkey, deps.verify ?? verifyEvent) : null
  const base = { extra, relays: r.relays, relayEvent: r.event }
  if (!r.trusted) return { ...base, trusted: false }

  let event = r.event
  let fromCopy = false
  if (copy && copy.id !== event?.id && (!event || newest([event, copy]) === copy)) {
    event = copy
    fromCopy = true
  }
  const read = event ? { tags: event.tags, content: event.content } : { tags: [], content: '' }
  const readPrivate = await openPrivateHalf(read.content, deps)

  // The version before this one: the copy when the relays hold something
  // newer, else (a browser with no copy) the fullest older version a stale
  // relay still held in this same read.
  let reference = null
  if (copy && !fromCopy && copy.id !== event?.id) reference = copy
  else if (!copy && event) {
    let best = -1
    for (const ev of r.seen ?? []) {
      if (ev.id === event.id || ev.created_at > event.created_at) continue
      const n = entryCount(ev, ev.content ? null : [])
      if (n !== null && n > best) { best = n; reference = ev }
    }
  }

  let shrunk = null
  let comparable = true
  if (reference && event) {
    const refPrivate = await openPrivateHalf(reference.content, deps)
    const from = entryCount(reference, refPrivate)
    const to = entryCount(event, readPrivate)
    comparable = from !== null && to !== null
    if (isShrink(from, to)) shrunk = { from, to, fromAt: reference.created_at, at: event.created_at, reference, current: event }
  }
  if (store && event && !fromCopy && event.id !== copy?.id && !shrunk && comparable) saveCopy(store, pubkey, event)

  return { ...base, trusted: true, event, read, readPrivate, fromCopy, shrunk }
}

/**
 * One toggle, start to finish. Resolves (never rejects) to `{ status, … }`:
 *
 *   signed-out     no pubkey
 *   bad-change     the change does not name valid identifiers
 *   degraded       the read cannot be trusted; nothing published
 *   needs-mode     the list has no visibility tag, holds entries, and cannot
 *                  say which half it lives in (entries in both halves, or a
 *                  `content` this signer cannot open), and this member has
 *                  not chosen: ask them, then call again with
 *                  `userChose: true`. An EMPTY untagged list never asks: it
 *                  is public by the spec's rule, with no tag written
 *   no-nip44       the publish needs the private half and this signer cannot
 *                  encrypt it
 *   unchanged      the bytes already say this; baseline recorded
 *   not-landed     signed, sent, no relay accepted it; baseline NOT recorded
 *   published      landed; baseline recorded
 *
 * `deps`: { pubkey, sign, canDecrypt, decrypt, encrypt } from `widgetDeps`,
 * plus `store` (localStorage), and optionally `connect`, `verify`, `now`,
 * `readRelays`, `publishRelays`, `mode`, `userChose`.
 */
export async function syncFavorites(change, deps) {
  const { pubkey, store } = deps ?? {}
  if (!pubkey) return { status: 'signed-out' }
  // One change, or an array of them applied in order and published ONCE (the
  // OPML import, 2026-11-07: a 54-show file is one event, not 54).
  // A copy: a restore puts its own changes in front, and the caller's array
  // is the caller's.
  const changes = Array.isArray(change) ? [...change] : change ? [change] : []
  for (const c of changes) {
    const why = validateChange(c)
    if (why) return { status: 'bad-change', reason: why }
  }

  const L = await readList(pubkey, deps)
  if (!L.trusted) return { status: 'degraded', relays: L.relays }
  const verify = deps.verify ?? verifyEvent

  // Guard 2: nothing is published on top of a list that just lost most of
  // itself until the member has restored it or said to keep it. A restore is
  // the answer to exactly that, so it goes through.
  const restoreFrom = deps.restoreFrom ?? null
  if (L.shrunk && !restoreFrom && !deps.acceptShrink) {
    return { status: 'shrunk', shrunk: L.shrunk, relays: L.relays }
  }

  const canReadPrivate = !!deps.canDecrypt
  const read = L.read
  const readPrivate = L.readPrivate
  const parsed = parse(read, readPrivate)
  const parsedPrivate = readPrivate ? parseTags(readPrivate) : null
  const adopted = adoptLocal(parsed, parsedPrivate)

  let mode = deps.mode !== undefined ? deps.mode : loadMode(store, pubkey)
  let userChose = !!deps.userChose

  let restoredN = 0
  // Guard 4: a restore adds back what the older version held and this one
  // does not, ahead of the member's own change, in one publish.
  if (restoreFrom) {
    if (!acceptsEvent(pubkey, restoreFrom, verify)) return { status: 'bad-change', reason: 'the version to restore is not this member\'s' }
    const refPrivate = await openPrivateHalf(restoreFrom.content, deps)
    if (restoreFrom.content && refPrivate === null) return { status: 'no-nip44' }
    const back = restoreChanges(
      [...parsed.entries, ...(parsedPrivate?.entries ?? [])],
      entriesOf(restoreFrom, refPrivate),
    )
    const valid = back.filter((c) => validateChange(c) === null)
    restoredN = valid.length
    changes.unshift(...valid)
    // Restoring entries that were private never puts them in the public tags:
    // the whole list goes private, the member's own earlier choice.
    if ((refPrivate ?? []).some((t) => t[0] === 'i') && statedVisibility(read.tags) !== 'private') {
      mode = 'private'
      userChose = true
    }
  }

  const stated = statedVisibility(read.tags)
  const hasPublic = read.tags.some((t) => t[0] === 'i')
  const hasPrivate = (readPrivate ?? []).some((t) => t[0] === 'i')
  const listMode = stated ?? (hasPublic && !hasPrivate ? 'public' : hasPrivate && !hasPublic ? 'private' : null)
  // An empty, untagged list is public by rule (the spec's vector 16), and
  // `plan` defaults it so; only a list that HOLDS something and cannot say
  // where is a question for the member.
  const listEmpty = !hasPublic && read.content === ''
  if (mode === null && listMode === null && !listEmpty) return { status: 'needs-mode' }

  const common = { read, mode, canReadPrivate, userChose, readPrivate }

  // HYDRATE: adopt what is there and record the claims when the bytes agree.
  let baseline = loadBaseline(store, pubkey)
  const hydrate = plan({ ...common, local: adopted, baseline })
  if (hydrate.publish === null) {
    baseline = hydrate.baselineIfLanded
    saveBaseline(store, pubkey, baseline)
  }
  if (!changes.length) {
    if (hydrate.publish === null) return { status: 'unchanged', event: L.event }
    // The list itself wants a rewrite (a legacy tag, a migration). Publish it.
  }

  const local = changes.reduce((acc, c) => applyChange(acc, c), adopted)
  const result = plan({ ...common, local, baseline })
  if (result.publish === null) {
    saveBaseline(store, pubkey, result.baselineIfLanded)
    return { status: 'unchanged', event: L.event }
  }

  // Guard 3: nothing the read held leaves the list unless this change
  // removed it. The merge never does that on purpose; if it ever does, the
  // member keeps their list and the site says something went wrong.
  const dropped = droppedEntries({
    readTags: read.tags, readPrivate, readContent: read.content,
    publish: result.publish, removed: removedBy(changes),
  })
  if (dropped.length) return { status: 'would-drop', dropped: dropped.length }

  // Guard 5: newer than anything read, so no relay keeps the old one instead.
  const nowS = Math.floor((deps.now?.() ?? Date.now()) / 1000)
  const createdAt = Math.max(nowS, (L.event?.created_at ?? 0) + 1)
  if (createdAt - nowS > FUTURE_SLACK_S) return { status: 'future-list', at: L.event.created_at }

  let content = result.publish.content
  if (content === null) {
    if (typeof deps.encrypt !== 'function') return { status: 'no-nip44' }
    try { content = await deps.encrypt(result.publish.privatePlaintext) } catch (e) { return { status: 'no-nip44', reason: String(e?.message ?? e) } }
    if (typeof content !== 'string' || !content) return { status: 'no-nip44' }
  }

  const template = {
    kind: KIND,
    tags: result.publish.tags,
    content,
    created_at: createdAt,
  }
  let signed
  try { signed = await deps.sign(template) } catch (e) { return { status: 'sign-failed', reason: String(e?.message ?? e) } }
  if (!acceptsEvent(pubkey, signed, verify)) return { status: 'sign-failed', reason: 'signer returned an event this member did not sign' }

  const relays = relaySet(deps.publishRelays ?? PUBLISH_RELAYS, L.extra)
  const sent = await publishEvent(signed, relays, { connect: deps.connect, now: deps.now, timeoutMs: deps.publishTimeoutMs })
  if (!sent.landed) return { status: 'not-landed', event: signed, relays: sent.relays }

  saveBaseline(store, pubkey, result.baselineIfLanded)
  saveCopy(store, pubkey, signed)
  return { status: 'published', event: signed, relays: sent.relays, mode: mode ?? listMode, ...(restoreFrom ? { restored: restoredN } : {}) }
}

// ---------------------------------------------------------------------------

function readOptions(deps, extra) {
  const o = { extraRelays: extra }
  if (deps.readRelays) o.relays = deps.readRelays
  if (deps.connect) o.connect = deps.connect
  if (deps.verify) o.verify = deps.verify
  if (deps.now) o.now = deps.now
  if (deps.readTimeoutMs) o.timeoutMs = deps.readTimeoutMs
  return o
}

async function safeWriteRelays(pubkey, deps) {
  if (deps.writeRelays === false) return []
  try { return await readWriteRelays(pubkey, readOptions(deps, [])) } catch { return [] }
}

/**
 * The private half as `plan` wants it: `[]` for no content, a tag array when
 * this signer opened it, NULL when it could not (no NIP-44, a foreign list,
 * a signer error, or bytes that are not a tag array), which `plan` carries.
 */
async function openPrivateHalf(content, deps) {
  if (!content) return []
  if (typeof deps.decrypt !== 'function') return null
  try {
    const text = await deps.decrypt(content)
    if (typeof text !== 'string') return null
    return decodePlaintext(text)
  } catch {
    return null
  }
}

export { feedGuidOf }

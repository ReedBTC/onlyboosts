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
import { readFavorites, readWriteRelays, relaySet, acceptsEvent, newest, verifyEvent } from '/assets/js/favorites-read.js?v=ob-v363'
import {
  KIND, plan, parse, parseTags, statedVisibility, decodePlaintext, kindOf, feedIdOf, feedGuidOf, itemClaim,
  encodePlaintext, plaintextBytes, PRIVATE_PLAINTEXT_MAX,
} from '/assets/js/favorites-merge.js?v=ob-v363'

/* ⚠️ LOSING THE LIST IS THE WORST THING THIS SITE CAN DO TO A MEMBER
 * (Reed, 2026-12-05: "if I lose my favorites list, I lose my entire music
 * library... worse than losing your follower list"). On 2026-11-18 another
 * app published a 2-entry list over his 81 after a read that timed out, and
 * relays keep only the newest version (relay.ditto.pub keeps 20, about a
 * week of his edits). Five guards here, after Amethyst's BackupConflictGuard,
 * Nostur's FollowingGuardian and applesauce's timestamp rule, revised after
 * the Coordinator's review the same day:
 *
 *   1. THE BROWSER'S COPY. The newest signed list this browser has read or
 *      published is kept (`ob-fav-copy:<pubkey>`, with its count) and read
 *      beside the relays, newest wins (NIP-01), so a stale or empty relay
 *      answer can never take this browser backwards, and "no list" is not
 *      believed while the copy holds one. It moves only to a list counted
 *      whole and not shrunk, never to one dated past FUTURE_SLACK_S.
 *   2. THE SHRINK CHECK. A newest list much shorter than the version before it
 *      is `shrunk`, and nothing is published on top of it until the member
 *      restores it or keeps it (`deps.keep`, that list's event id). The
 *      version before it is the newest older one this read saw that is not
 *      older than the copy, else the copy. Both halves are compared when both
 *      can be counted, the public halves otherwise. BoostMeBitch's threshold
 *      (its #601): at least 3 gone and more than half.
 *   3. THE PRE-SIGN CHECK. Before signing, every entry the read held must still
 *      be on the list unless the member removed it in this change, in either
 *      half (`would-drop`), and every change must have happened
 *      (`not-applied`); entries are compared by the merge's own keys. Either
 *      failure signs nothing and leaves the copy where it was.
 *   4. RESTORE ADDS, NEVER REMOVES. `restoreFrom` adds back every entry of the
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
/* How long a signer may take over one sign, encrypt or decrypt. A bunker or
 * an Amber prompt nobody answers must not hold the page's publish queue for
 * ever (the Coordinator's review, round 2). Long enough to switch apps and
 * approve. */
export const SIGNER_TIMEOUT_MS = 60_000

/** A signer call, bounded: rejects after `ms`. */
function timed(promise, ms) {
  let t
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(t)),
    new Promise((_, reject) => { t = setTimeout(() => reject(new Error('signer timed out')), ms) }),
  ])
}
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
 * again on the way out of storage, so an edited or foreign copy is no copy,
 * with its entry count across both halves when that was known at saving
 * (so a private list's copy is counted without asking the signer again).
 * Resolves to `{ event, total }` or null. A copy written before the count
 * was kept (a bare event) loads with `total: null`.
 */
export function loadCopy(store, pubkey, verify = verifyEvent) {
  try {
    const raw = store?.getItem?.(COPY_PREFIX + pubkey)
    if (!raw) return null
    const v = JSON.parse(raw)
    const event = v && typeof v === 'object' && v.event ? v.event : v
    if (!acceptsEvent(pubkey, event, verify)) return null
    return { event, total: Number.isInteger(v?.total) ? v.total : null }
  } catch {
    return null
  }
}

export function saveCopy(store, pubkey, ev, total = null) {
  try {
    if (!ev || ev.pubkey !== pubkey || ev.kind !== KIND) return false
    store?.setItem?.(COPY_PREFIX + pubkey, JSON.stringify({ event: ev, total: Number.isInteger(total) ? total : null }))
    return true
  } catch {
    return false
  }
}

/**
 * How many favorites an event holds: `pub`, its public `i` tags, and
 * `total`, both halves, NULL when it has a private half that was not opened.
 */
export function countOf(ev, privateTags) {
  if (!ev) return { pub: 0, total: 0 }
  const pub = ev.tags.filter((t) => t[0] === 'i').length
  if (!ev.content) return { pub, total: pub }
  if (!Array.isArray(privateTags)) return { pub, total: null }
  return { pub, total: pub + privateTags.filter((t) => t[0] === 'i').length }
}

/** At least SHRINK_MIN gone, and more than half of what there was. */
export function isShrink(from, to) {
  if (from == null || to == null) return false
  const lost = from - to
  return lost >= SHRINK_MIN && lost * 2 > from
}

/* An entry's identity is the merge's own entry key (`parseTags`): a feed or
 * an artist is its identifier, an item is the pair, the same in its legacy
 * and its three-element form. A tag the merge cannot read is carried whole,
 * so it is compared whole. Not the tag's last element: a NIP-73 hint after
 * the identifier (`['i', id, 'https://…']`) would make every entry look lost
 * (the Coordinator's review, 2026-12-05). */
function keysOf(tags) {
  const p = parseTags(tags ?? [])
  return [
    ...p.entries.map((e) => e.key),
    ...p.foreign.filter((f) => f.tag?.[0] === 'i').map((f) => 'tag:' + JSON.stringify(f.tag)),
  ]
}

/** A change's entry key, in the form `keysOf` gives. */
export function keyOfChange(c) {
  return c.kind === 'item' ? itemClaim(c.itemId, feedGuidOf(c.feedId)) : c.id
}

/** The private half plan() would publish, as tags: the new plaintext, the
 *  read's half carried as it was, or nothing. */
function publishPrivateTags(publish, readContent, readPrivate) {
  if (typeof publish.privatePlaintext === 'string') return decodePlaintext(publish.privatePlaintext) ?? []
  if (publish.content && publish.content === readContent) return readPrivate ?? []
  return []
}

/** Both halves of what plan() would publish, as entry keys. */
function publishKeys(publish, readContent, readPrivate) {
  return new Set([...keysOf(publish.tags), ...keysOf(publishPrivateTags(publish, readContent, readPrivate))])
}

/**
 * Guard 3: the entries the read held that the publish would not, less the
 * ones the member removed in this change. Empty means the publish is safe.
 *
 *   readTags / readPrivate   the list as read (readPrivate NULL when opaque)
 *   readContent              the read's `content`
 *   publish                  plan's publish: { tags, content, privatePlaintext }
 *   removed                  entry keys this change removes (`keyOfChange`)
 */
export function droppedEntries({ readTags, readPrivate, readContent, publish, removed = [], after = null }) {
  // An opaque half is carried byte for byte (rule 4); anything else lost it.
  if (readPrivate === null && readContent) {
    if (publish.content !== readContent) return ['<the private half>']
  }
  const before = new Set([...keysOf(readTags), ...keysOf(readPrivate ?? [])])
  after ??= publishKeys(publish, readContent, readPrivate)
  const allowed = new Set(removed)
  return [...before].filter((k) => !after.has(k) && !allowed.has(k))
}

/**
 * The other half of guard 3: every change must have happened. An add the
 * merge dropped (it read a stale claim as a removal made elsewhere: the
 * Coordinator's restore repro, 2026-12-05) or a remove it kept would
 * otherwise report success over a list that does not say so.
 */
export function missedChanges({ changes, publish, readContent, readPrivate, after = null }) {
  after ??= publishKeys(publish, readContent, readPrivate)
  return changes.filter((c) => (c.op === 'add') !== after.has(keyOfChange(c))).length
}

/**
 * Guard 4: the changes that put back every entry of `reference` that
 * `current` no longer holds. Adds only. An item whose feed is unknown (a
 * legacy entry with nothing above it) cannot be placed: it is counted in
 * `unplaced` and said, not dropped silently.
 */
export function restoreChanges(current, reference) {
  const have = new Set((current ?? []).map((e) => e.key))
  const changes = []
  let unplaced = 0
  for (const e of reference ?? []) {
    if (have.has(e.key)) continue
    have.add(e.key)
    if (e.kind === 'podcast:guid') changes.push({ op: 'add', kind: 'feed', id: e.id, medium: e.medium ?? null })
    else if (e.kind === 'podcast:publisher:guid') changes.push({ op: 'add', kind: 'artist', id: e.id, medium: e.medium ?? null })
    else if (e.kind === 'podcast:item:guid' && e.feed) changes.push({ op: 'add', kind: 'item', feedId: feedIdOf(e.feed), itemId: e.id, medium: e.medium ?? null })
    else unplaced++
  }
  return { changes, unplaced }
}

/** Both halves of an event as entries, the private half when opened. */
function entriesOf(ev, privateTags) {
  if (!ev) return []
  const pub = parseTags(ev.tags).entries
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
 *   shrunk      null, or { from, to, whole, fromAt, at, reference, current }
 *               when the newest list is much shorter than the version before
 *               it (`whole`: both halves were counted, else the public ones)
 *   uncheckable the list changed in a way that could not be counted (a
 *               private half that differs and cannot be opened); nothing is
 *               published on top of it
 *   copy        this browser's copy as loaded, `{ event, total }` or null
 *   relayEvent  what the relays alone answered, for the UI
 *
 * The copy moves to the newest list only when that list is not a shrink,
 * every count was of both halves, and it is not dated past the slack; a
 * shrink leaves it where it was, as the version to restore.
 */
async function readList(pubkey, deps) {
  const extra = await safeWriteRelays(pubkey, deps)
  const r = await readFavorites(pubkey, readOptions(deps, extra))
  const store = deps.store ?? null
  const nowS = Math.floor((deps.now?.() ?? Date.now()) / 1000)
  const notFuture = (ev) => ev.created_at <= nowS + FUTURE_SLACK_S
  // A copy dated past the slack is no copy: a list another app signed with a
  // fast clock must not become this browser's floor and lock every later
  // publish out once the relays have moved on (the Coordinator's review).
  const stored = store ? loadCopy(store, pubkey, deps.verify ?? verifyEvent) : null
  const copy = stored && notFuture(stored.event) ? stored : null
  const base = { extra, relays: r.relays, relayEvent: r.event, copy }
  if (!r.trusted) return { ...base, trusted: false }

  let event = r.event
  let fromCopy = false
  if (copy && copy.event.id !== event?.id && (!event || newest([event, copy.event]) === copy.event)) {
    event = copy.event
    fromCopy = true
  }
  const read = event ? { tags: event.tags, content: event.content } : { tags: [], content: '' }
  const readPrivate = await openPrivateHalf(read.content, deps)
  const now = { ev: event, cnt: countOf(event, readPrivate) }

  // THE VERSION BEFORE THIS ONE, two candidates and no more (each private
  // one may cost a signer round trip): the newest older version this read
  // saw that is not older than the copy, then the copy itself. The newest
  // first, so a restore puts back the list as it stood just before the drop
  // and an entry the member removed on another device in between stays
  // removed. Nothing older than the copy counts: once this browser has seen a
  // list, a version before it is history the member already moved past, and
  // after "Keep" the old fuller versions ditto still stores must not raise
  // the card again.
  //
  // ⚠️ WHERE SOMETHING CANNOT BE COUNTED, NOTHING IS PUBLISHED (the
  // Coordinator's review, round 2). Two versions whose private halves are the
  // same bytes compare by their public halves; two whose private halves
  // differ and cannot both be opened compare to nothing, and the read is
  // `uncheckable`: no publish on top of it, and the copy stays where it was.
  let shrunk = null
  let uncheckable = false
  if (event && !fromCopy) {
    const floorT = copy ? copy.event.created_at : -Infinity
    const cands = []
    const prior = (r.seen ?? []).find((ev) =>
      ev.id !== event.id && ev.id !== copy?.event.id && ev.created_at <= event.created_at && ev.created_at >= floorT)
    if (prior) cands.push({ ev: prior, cnt: countOf(prior, await openPrivateHalf(prior.content, deps)) })
    if (copy && copy.event.id !== event.id) {
      const cnt = copy.total != null
        ? { pub: countOf(copy.event, []).pub, total: copy.total }
        : countOf(copy.event, await openPrivateHalf(copy.event.content, deps))
      cands.push({ ev: copy.event, cnt })
    }
    // A newer version that is itself a drop from the copy (or cannot be
    // told from one) is not the version before: it is part of the damage.
    // The copy is (the review's Q6: a stale relay's 10 between the copy's 81
    // and the wipe's 2 would have restored 10 and moved the copy down to it).
    if (cands.length === 2) {
      const rel = relate(cands[1], cands[0])
      if (rel.unknown || rel.shrink) cands.shift()
    }
    for (const c of cands) {
      const rel = relate(c, now)
      if (rel.unknown) { uncheckable = true; continue }
      if (rel.shrink) {
        shrunk = { from: rel.from, to: rel.to, whole: rel.whole, fromAt: c.ev.created_at, at: event.created_at, reference: c.ev, current: event }
        break
      }
    }
  }
  // The member said keep this one ("Keep N" on the card): not a shrink, and
  // it becomes the copy. Named by event id, so it keeps that list and no other.
  if ((shrunk || uncheckable) && deps.keep && deps.keep === event.id) { shrunk = null; uncheckable = false }
  if (shrunk) uncheckable = false
  if (store && event && !fromCopy && event.id !== copy?.event.id && !shrunk && !uncheckable && notFuture(event)) {
    saveCopy(store, pubkey, event, now.cnt.total)
  }

  return { ...base, trusted: true, event, read, readPrivate, fromCopy, shrunk, uncheckable, total: now.cnt.total }
}

/**
 * Guard 2 between two versions, `from` older than `to`, each `{ ev, cnt }`.
 * Both halves when both totals are known; the public halves when the
 * private halves are the same bytes (whatever they hold, they hold the same);
 * otherwise `unknown`.
 */
function relate(from, to) {
  if (from.cnt.total != null && to.cnt.total != null) {
    return { shrink: isShrink(from.cnt.total, to.cnt.total), whole: true, from: from.cnt.total, to: to.cnt.total }
  }
  if ((from.ev.content || '') === (to.ev.content || '')) {
    return { shrink: isShrink(from.cnt.pub, to.cnt.pub), whole: false, from: from.cnt.pub, to: to.cnt.pub }
  }
  return { unknown: true }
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
 *   shrunk         the list lost most of itself since the version before it
 *                  (`shrunk`: from, to, whole, fromAt, at, reference, current);
 *                  nothing published. Answer with `restoreFrom: reference` or
 *                  `keep: current.id`
 *   uncheckable    the list changed in a way this signer cannot check
 *   would-drop     the merge would lose an entry the member did not remove
 *   not-applied    the merge would not make the change asked for
 *   too-large      the private half is at the size a signer can seal
 *   would-disclose a private entry would reach the public tags without the
 *                  member's Public choice
 *   future-list    the newest list is dated past FUTURE_SLACK_S ahead
 *   unchanged      the bytes already say this; baseline recorded
 *   not-landed     signed, sent, no relay accepted it; baseline NOT recorded
 *   published      landed; baseline recorded (with `restored`, `unplaced` and
 *                  `privateSkipped` on a restore: -1 when the older version's
 *                  private half could not be opened)
 *
 * `deps`: { pubkey, sign, canDecrypt, decrypt, encrypt } from `widgetDeps`,
 * plus `store` (localStorage), and optionally `connect`, `verify`, `now`,
 * `readRelays`, `publishRelays`, `mode`, `userChose`, `restoreFrom`, `keep`.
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
  // itself until the member has restored it or kept it (`deps.keep`, the
  // kept list's event id, settled in readList). A restore is the answer to
  // exactly that, so it goes through.
  const restoreFrom = deps.restoreFrom ?? null
  if (L.shrunk && !restoreFrom) {
    return { status: 'shrunk', shrunk: L.shrunk, relays: L.relays }
  }
  // And nothing on top of a list that changed in a way this signer cannot
  // check: a private half that differs from the version before and cannot be
  // opened (the review, round 2). Failing open here is how a private list
  // wiped by a public one went through.
  if (L.uncheckable && !restoreFrom) return { status: 'uncheckable', relays: L.relays }

  const canReadPrivate = !!deps.canDecrypt
  const read = L.read
  const readPrivate = L.readPrivate
  const parsed = parse(read, readPrivate)
  const parsedPrivate = readPrivate ? parseTags(readPrivate) : null
  const adopted = adoptLocal(parsed, parsedPrivate)

  let mode = deps.mode !== undefined ? deps.mode : loadMode(store, pubkey)
  let userChose = !!deps.userChose

  let restoredN = 0
  let unplaced = 0
  let privateSkipped = 0
  // Private keys that must not reach the public tags: the read's private half,
  // and on a restore the older version's.
  const keepPrivate = new Set(keysOf(readPrivate ?? []))
  // Guard 4: a restore adds back what the older version held and this one
  // does not, ahead of the member's own change, in one publish.
  if (restoreFrom) {
    if (!acceptsEvent(pubkey, restoreFrom, verify)) return { status: 'bad-change', reason: 'the version to restore is not this member\'s' }
    const refPrivate = await openPrivateHalf(restoreFrom.content, deps)
    const current = [...parsed.entries, ...(parsedPrivate?.entries ?? [])]
    // The older version's private entries can come back only into a private
    // half this cycle can write: one it could open, and a signer that can
    // encrypt. Otherwise the public half is restored and the rest is said
    // (the review, round 2: an opaque current half made plan() drop the
    // forced private mode, and ten private entries went out as public tags).
    const canWritePrivate = readPrivate !== null && typeof deps.encrypt === 'function'
    const refPrivateEntries = Array.isArray(refPrivate) ? parseTags(refPrivate).entries : []
    for (const e of refPrivateEntries) keepPrivate.add(e.key)
    let wanted = parseTags(restoreFrom.tags).entries
    if (restoreFrom.content && refPrivate === null) privateSkipped = -1 // could not be opened: unknown
    else if (refPrivateEntries.length && !canWritePrivate) {
      const have = new Set(current.map((e) => e.key))
      privateSkipped = refPrivateEntries.filter((e) => !have.has(e.key)).length
    } else wanted = [...wanted, ...refPrivateEntries]
    const back = restoreChanges(current, wanted)
    // A press carried with the restore wins over it: an entry the member is
    // removing right now is not added back (the review, round 2).
    const removing = new Set(changes.filter((c) => c.op === 'remove').map(keyOfChange))
    const valid = back.changes.filter((c) => validateChange(c) === null && !removing.has(keyOfChange(c)))
    restoredN = valid.length
    unplaced = back.unplaced + back.changes.filter((c) => validateChange(c) !== null).length
    changes.unshift(...valid)
    // Restoring entries that were private never puts them in the public tags:
    // the whole list goes private, the member's own earlier choice.
    if (canWritePrivate && refPrivateEntries.length && statedVisibility(read.tags) !== 'private') {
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
  //
  // ⚠️ THE CHANGE PASS BUILDS ON THE HYDRATE'S BASELINE EVEN WHEN THE BYTES
  // DISAGREE (the Coordinator's review, 2026-12-05). When the list wants a
  // rewrite (another app's tag order, a legacy tag), the hydrate's baseline
  // is not RECORDED, since nothing has landed, but it is still what the
  // adopted list claims. Handing the change pass the stored baseline instead
  // left it claiming entries the read no longer holds, and plan() read an
  // add of one of those as "claimed, missing, so removed elsewhere" and
  // dropped it: a restore reported "Restored 80" over a list of 2, and a
  // heart re-adding something another app had removed did nothing. The
  // change pass publishes everything the hydrate would have, so its own
  // baseline is recorded when, and only when, that publish lands.
  let baseline = loadBaseline(store, pubkey)
  const hydrate = plan({ ...common, local: adopted, baseline })
  baseline = hydrate.baselineIfLanded
  if (hydrate.publish === null) saveBaseline(store, pubkey, baseline)
  if (!changes.length) {
    if (hydrate.publish === null) return { status: 'unchanged', event: L.event }
    // The list itself wants a rewrite (a legacy tag, a migration). Publish it.
  }

  const local = changes.reduce((acc, c) => applyChange(acc, c), adopted)
  const result = plan({ ...common, local, baseline })
  if (result.publish === null) {
    // "Publish nothing" is not always "already so": plan() also refuses a
    // private half past the size a signer can seal. A change the list does
    // not reflect is said, never reported as done (the review, round 2).
    const now = new Set([...keysOf(read.tags), ...keysOf(readPrivate ?? [])])
    const missed = changes.filter((c) => (c.op === 'add') !== now.has(keyOfChange(c))).length
    if (missed) {
      const full = Array.isArray(readPrivate) && readPrivate.length &&
        plaintextBytes(encodePlaintext(readPrivate)) > PRIVATE_PLAINTEXT_MAX - 2_000
      return { status: full ? 'too-large' : 'not-applied', missed }
    }
    saveBaseline(store, pubkey, result.baselineIfLanded)
    return { status: 'unchanged', event: L.event }
  }

  // Guard 3: nothing the read held leaves the list unless this change
  // removed it, and every change happened. The merge never breaks either on
  // purpose; if it ever does, the member keeps their list, the copy stays
  // where it was, and the site says something went wrong.
  const after = publishKeys(result.publish, read.content, readPrivate)
  const dropped = droppedEntries({
    readTags: read.tags, readPrivate, readContent: read.content,
    publish: result.publish, removed: changes.filter((c) => c.op === 'remove').map(keyOfChange), after,
  })
  if (dropped.length) return { status: 'would-drop', dropped: dropped.length }
  const missed = missedChanges({ changes, publish: result.publish, readContent: read.content, readPrivate, after })
  if (missed) return { status: 'not-applied', missed }
  // Nothing private goes public except by the member's own Public choice
  // (the account menu's switch), and never by a restore.
  const publicNow = new Set(keysOf(read.tags))
  const publicAfter = new Set(keysOf(result.publish.tags))
  const disclosed = [...keepPrivate].filter((k) => publicAfter.has(k) && !publicNow.has(k))
  const chosepublic = userChose && mode === 'public' && !restoreFrom
  if (disclosed.length && !chosepublic) return { status: 'would-disclose', disclosed: disclosed.length }

  // Guard 5: newer than anything read, so no relay keeps the old one instead.
  const nowS = Math.floor((deps.now?.() ?? Date.now()) / 1000)
  const createdAt = Math.max(nowS, (L.event?.created_at ?? 0) + 1)
  if (createdAt - nowS > FUTURE_SLACK_S) return { status: 'future-list', at: L.event.created_at }

  const signerMs = deps.signerTimeoutMs ?? SIGNER_TIMEOUT_MS
  let content = result.publish.content
  if (content === null) {
    if (typeof deps.encrypt !== 'function') return { status: 'no-nip44' }
    try { content = await timed(deps.encrypt(result.publish.privatePlaintext), signerMs) } catch (e) { return { status: 'no-nip44', reason: String(e?.message ?? e) } }
    if (typeof content !== 'string' || !content) return { status: 'no-nip44' }
  }

  const template = {
    kind: KIND,
    tags: result.publish.tags,
    content,
    created_at: createdAt,
  }
  let signed
  try { signed = await timed(deps.sign(template), signerMs) } catch (e) { return { status: 'sign-failed', reason: String(e?.message ?? e) } }
  if (!acceptsEvent(pubkey, signed, verify)) return { status: 'sign-failed', reason: 'signer returned an event this member did not sign' }

  const relays = relaySet(deps.publishRelays ?? PUBLISH_RELAYS, L.extra)
  const sent = await publishEvent(signed, relays, { connect: deps.connect, now: deps.now, timeoutMs: deps.publishTimeoutMs })
  if (!sent.landed) return { status: 'not-landed', event: signed, relays: sent.relays }

  saveBaseline(store, pubkey, result.baselineIfLanded)
  // The copy follows a publish only when this cycle could count the whole
  // list it built on, or a restore just put it right. A publish over a list
  // whose private half this signer could not open must not replace a fuller
  // copy (the Coordinator's review): that copy is the version to restore.
  //
  // Its count is NULL when the publish carried a half nobody here opened (the
  // review, round 2: counting the carried half as empty saved 4 for a list of
  // 84, and a later wipe to 2 compared as no shrink). And the copy never moves
  // DOWN: a publish much shorter than a counted copy leaves the copy as the
  // version to restore.
  const carriedOpaque = readPrivate === null && !!read.content && result.publish.content === read.content
  const total = carriedOpaque ? null : countOf(signed, publishPrivateTags(result.publish, read.content, readPrivate)).total
  const down = L.copy?.total != null && total != null && isShrink(L.copy.total, total)
  if (!down) saveCopy(store, pubkey, signed, total)
  return {
    status: 'published', event: signed, relays: sent.relays, mode: mode ?? listMode,
    ...(restoreFrom ? { restored: restoredN, unplaced, privateSkipped } : {}),
  }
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
  // One signer round trip per ciphertext per page: a restore opens the same
  // older version the read already opened, and on Amber each one is a
  // prompt (the Coordinator's review). Only a success is kept; a NIP-44
  // ciphertext is to self, so only this member's signer ever opened it.
  // Keyed by the member AND the ciphertext: a shared tab must never hand one
  // account another's private entries (the review, round 2).
  const memo = (deps.pubkey ?? '') + '\n' + content
  if (opened.has(memo)) return opened.get(memo)
  try {
    const text = await timed(deps.decrypt(content), deps.signerTimeoutMs ?? SIGNER_TIMEOUT_MS)
    if (typeof text !== 'string') return null
    const tags = decodePlaintext(text)
    if (Array.isArray(tags)) {
      opened.set(memo, tags)
      if (opened.size > 16) opened.delete(opened.keys().next().value)
    }
    return tags
  } catch {
    return null
  }
}
const opened = new Map()
/** For the tests: forget every opened half. */
export function clearOpenedHalves() { opened.clear() }

export { feedGuidOf }

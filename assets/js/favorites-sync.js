/**
 * favorites-sync.js — the writer. One favorite toggled on this site becomes
 * one publish of the member's kind-10333 list, through the spec's cycle:
 * read → merge → publish → record the baseline only when a relay took it.
 *
 * The pieces, each of which lives elsewhere and is only ORCHESTRATED here:
 *
 *   favorites-read.js    the read, and whether it can be believed
 *   favorites-merge.js   `plan`: the spec's reference merge, unchanged
 *   the widget           the signer (`LBLogin.signEvent`) and NIP-44 to self
 *                        through `LBLogin.encryptForSelf` / `decryptOwnList`;
 *                        never NIP-04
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
import { readFavorites, readWriteRelays, relaySet, acceptsEvent, newest, verifyEvent, normalizeRelayUrl } from '/assets/js/favorites-read.js?v=ob-v524'
import {
  KIND, plan, parse, parseTags, statedVisibility, decodePlaintext, kindOf, feedIdOf, feedGuidOf, itemClaim,
  encodePlaintext, plaintextBytes, PRIVATE_PLAINTEXT_MAX, normalId, nextCreatedAt, resend,
} from '/assets/js/favorites-merge.js?v=ob-v524'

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
 *      believed while the copy holds one. It moves only to a list that is not
 *      shrunk or uncheckable, never to one dated past FUTURE_SLACK_S, and
 *      never down except by the member's own removals.
 *   2. THE SHRINK AND UNCHECKABLE CHECKS. The newest list is compared with the
 *      earlier versions this read can see (the newest older one, every older
 *      public one, and the copy; nothing older than the copy). Much shorter
 *      than any of them is `shrunk`; a private half that differs and cannot
 *      be opened is `uncheckable`. Nothing is published on top of either
 *      until the member keeps it (`deps.keep`: what the Keep answered, and
 *      for a shrink the drop it saw). BoostMeBitch's threshold (its #601): at
 *      least 3 gone and more than half. The card offers this browser's copy
 *      to download, and a counted relay version beside it when that holds
 *      more, each with its own date and count.
 *   3. THE PRE-SIGN CHECK. Before signing, every entry the read held must still
 *      be on the list unless the member removed it in this change, in either
 *      half (`would-drop`), and every change must have happened
 *      (`not-applied`); entries are compared by the merge's own keys. Either
 *      failure signs nothing and leaves the copy where it was.
 *   4. PUT BACK, AND THE DOWNLOAD. The card offers the version before as a
 *      file (`backupFile`): the bare signed event, the format BoostMeBitch's
 *      Restore From Backup reads. Since 2026-12-10 it also puts that version
 *      back from here (`restoreFavorites`): the earlier event as it was, plus
 *      only the newer list's public entries the member ticks, less only the
 *      missing entries the member unticks, nothing decrypted, and never over
 *      a newer list with a private part of its own.
 *      The 2026-12-05 restore, which merged everything since and opened
 *      private halves, stays parked on `favorites-restore` (three review
 *      rounds found its private-half handling opening new holes each time).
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
 *
 * relay.onlyboosts.social, OnlyBoosts' own relay (2026-12-13), takes kind
 * 10333 and this site's `onlyboosts:settings`, and keeps a copy. No app reads
 * either from it yet, so it is in no read set and its OK alone does not land
 * a publish (`UNREAD_RELAYS`, below).
 */
export const ONLYBOOSTS_RELAY = 'wss://relay.onlyboosts.social'

export const PUBLISH_RELAYS = Object.freeze([
  ONLYBOOSTS_RELAY,
  'wss://nos.lol',
  'wss://relay.damus.io',
  'wss://relay.primal.net',
  'wss://relay.ditto.pub',
  'wss://relay.snort.social',
])

/**
 * ⚠️ RELAYS WHOSE OK ALONE DOES NOT LAND A PUBLISH: written to, read by no app
 * yet. OnlyBoosts' own relay answers in about 200ms, so as an ordinary member
 * its OK would land nearly every publish (rule 2: the baseline is recorded)
 * and start the grace period before the relays BMB, StableKraft and this
 * site's own reader use had answered. A list only it held would then read
 * back from the others as shrunk. So its OK is recorded and its socket kept,
 * and every outcome is what it was without it. Lift this only once a reader
 * reads it, measured (docs/relay-sets.md).
 */
export const UNREAD_RELAYS = Object.freeze([ONLYBOOSTS_RELAY])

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
    new Promise((_, reject) => { t = setTimeout(() => reject(Object.assign(new Error('signer timed out'), { timeout: true })), ms) }),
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
 * A signed list as a file, for the card's download: the bare event in
 * NIP-01 field order, the format BoostMeBitch's Restore From Backup accepts
 * (its `parseFavoritesBackup`: a kind-10333 event under the signed-in key
 * whose signature verifies), named for the list's own date and the first
 * eight of its id the way BoostMeBitch names its own backups.
 */
export function backupFile(ev) {
  const d = new Date(ev.created_at * 1000)
  const pad = (n) => String(n).padStart(2, '0')
  const stamp = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
  const text = `${JSON.stringify({
    id: ev.id, pubkey: ev.pubkey, created_at: ev.created_at, kind: ev.kind,
    tags: ev.tags, content: ev.content, sig: ev.sig,
  }, null, 2)}\n`
  return { name: `onlyboosts-favorites-${stamp}-${ev.id.slice(0, 8)}.json`, text }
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

/** A change's entry key, in the form `keysOf` gives: a feed or publisher
 *  guid without letter case, as the merge's keys compare (vector 34). */
export function keyOfChange(c) {
  return c.kind === 'item' ? itemClaim(c.itemId, feedGuidOf(c.feedId)) : normalId(c.id)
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
 * Coordinator's first review, 2026-12-05) or a remove it kept would
 * otherwise report success over a list that does not say so.
 */
export function missedChanges({ changes, publish, readContent, readPrivate, after = null }) {
  after ??= publishKeys(publish, readContent, readPrivate)
  return changes.filter((c) => (c.op === 'add') !== after.has(keyOfChange(c))).length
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
  // Grouped as the merge compares: a feed or publisher guid without letter
  // case (vector 34). The group keeps the spelling it was first read in.
  const groups = new Map()
  const group = (id, medium) => {
    let g = groups.get(normalId(id))
    if (!g) {
      g = { id, medium: medium ?? null, items: [], favorited: false }
      groups.set(normalId(id), g)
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
  const find = (id) => out.find((g) => normalId(g.id) === normalId(id))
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
 * rejects) to `{ landed, relays }`: `landed` is at least one `OK true` from a
 * relay not in `unread`, which is what allows the baseline to be recorded
 * (rule 2). A relay that answers
 * `OK false` reports its reason; one that never answers is `timeout`.
 */
export function publishEvent(signed, relays, {
  connect = (url) => new WebSocket(url),
  timeoutMs = PUBLISH_TIMEOUT_MS,
  graceMs = PUBLISH_GRACE_MS,
  now = () => Date.now(),
  unread = UNREAD_RELAYS,
} = {}) {
  const uncounted = new Set(unread.map(normalizeRelayUrl).filter(Boolean))
  const counts = (url) => !uncounted.has(normalizeRelayUrl(url))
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
      if (status === 'ok' && counts(url) && !grace && release) grace = setTimeout(release, graceMs)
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
    return { landed: out.some((r) => r.status === 'ok' && counts(r.url)), relays: out }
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
/**
 * True when `content` has the shape of a NIP-44 v2 payload: the standard
 * alphabet with its padding, version byte 2, and at least 99 bytes once
 * decoded (version, 32-byte nonce, the smallest padded message, 32-byte MAC).
 *
 * ⚠️ A SIGNER CAN ANSWER AN ENCRYPT WITH AN ERROR MESSAGE. Amber hands back
 * "Could not decrypt the message" as the ciphertext when NIP-44 fails (the
 * Coordinator's review, 2026-12-12); any non-empty string used to pass, so
 * a list or a settings event could have been published with that text as
 * its private half, unreadable everywhere after. Checked before signing, in
 * both writers (this one and account-settings.js). Shape only: whether it
 * opens is the signer's business.
 */
export function isNip44Payload(content) {
  if (typeof content !== 'string' || content.length < 132 || content.length % 4 !== 0) return false
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(content)) return false
  let head
  try { head = atob(content.slice(0, 4)) } catch { return false }
  return head.charCodeAt(0) === 2
}

export async function widgetDeps(LBLogin) {
  const user = LBLogin?.getUser?.()
  const pubkey = user?.pubkey ?? null
  if (!pubkey) return { pubkey: null }
  // The widget's narrow methods (login-widget/src/lib/siteApi.js): NIP-44 to
  // the member's own key, and a decrypt that opens only a list of tags. The
  // NDK instance is no longer on the global (2026-12-10).
  let nip44 = false
  try { nip44 = (await LBLogin.nip44SelfAvailable?.()) === true } catch { nip44 = false }
  return {
    pubkey,
    sign: (template) => LBLogin.signEvent(template),
    canDecrypt: nip44,
    decrypt: nip44 ? (content) => LBLogin.decryptOwnList(content) : null,
    encrypt: nip44 ? (text) => LBLogin.encryptForSelf(text) : null,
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
 *   uncheckable null, or { reference, current, fromAt, at } when the list
 *               changed in a way that could not be counted (a private half
 *               that differs and cannot be opened); nothing is published on
 *               top of it until the member keeps it
 *   signerTimedOut  a decrypt this read asked for was not answered in time
 *   copy        this browser's copy as loaded, `{ event, total }` or null
 *   relayEvent  what the relays alone answered, for the UI
 *   resent      null, or `{ event, relays, done }` when the old-copy rule
 *               sent the newest list back to relays holding an older one
 *               (`resendOldCopies`); `done` is the send's promise, never awaited here
 *
 * The copy moves to the newest list only when that list is neither shrunk
 * nor uncheckable and is not dated past the slack; either finding leaves it
 * where it was, as the earlier list the card can offer.
 */
async function readList(pubkey, deps) {
  // A signer that did not answer in time is told apart from one that cannot
  // open a half: the first is "try again", the second is a change elsewhere
  // (the review, round 3).
  let signerTimedOut = false
  if (typeof deps.decrypt === 'function') {
    const decrypt = deps.decrypt
    const ms = deps.signerTimeoutMs ?? SIGNER_TIMEOUT_MS
    deps = { ...deps, decrypt: (c) => timed(decrypt(c), ms).catch((e) => { if (e?.timeout) signerTimedOut = true; throw e }) }
  }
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

  // THE EARLIER VERSIONS: the newest older version this read saw (opened if
  // it has a private half: one signer round trip at most), every other older
  // version with no private half (free to count), and the copy itself.
  // Nothing older than the copy counts: once this browser has seen a list, a
  // version before it is history the member already moved past, and after
  // "Keep" the old fuller versions ditto still stores must not raise the
  // card again.
  //
  // ⚠️ WHERE SOMETHING CANNOT BE COUNTED, NOTHING IS PUBLISHED (the
  // Coordinator's review, round 2). Two versions whose private halves are the
  // same bytes compare by their public halves; two whose private halves
  // differ and cannot both be opened compare to nothing, and the read is
  // `uncheckable`: no publish on top of it, and the copy stays where it was.
  let shrunk = null
  let uncheckable = null
  let downloads = []
  // The versions guard 2 compared with the newest list, by id: the old-copy
  // rule below sends only over these.
  const counted = new Set()
  if (event && !fromCopy) {
    const floorT = copy ? copy.event.created_at : -Infinity
    const older = (r.seen ?? []).filter((ev) =>
      ev.id !== event.id && ev.id !== copy?.event.id && ev.created_at <= event.created_at && ev.created_at >= floorT)
    const cands = []
    // The newest older version, opened if it must be (one signer call at most).
    const prior = older[0] ?? null
    if (prior) cands.push({ ev: prior, cnt: countOf(prior, await openPrivateHalf(prior.content, deps)) })
    // Every other older version with no private half costs nothing to count,
    // so a fresh browser sees a drop two versions back too (81, then the
    // wipe's 2, then 3: the review's h_fresh_two_step, round 4). Any of them
    // that cannot be compared makes the read uncheckable, as the prior does:
    // a public list sealed into a private half is exactly that (the
    // Coordinator's round 6 gave them an exemption; round 7 reverted it).
    // So is one whose private half is the same bytes as the newest list's:
    // its public half compares without opening anything (round 7's p6).
    for (const ev of older.slice(1)) {
      if (!ev.content) cands.push({ ev, cnt: countOf(ev, []) })
      // The same half as the newest list's: counted with it when it was
      // opened, so the two compare whole (round 8's p8a: counting it as
      // unknown raised "down from 10, now 4" over a list of 104).
      else if (event.content && ev.content === event.content) cands.push({ ev, cnt: countOf(ev, readPrivate) })
    }
    let copyCand = null
    if (copy && copy.event.id !== event.id) {
      const cnt = copy.total != null
        ? { pub: countOf(copy.event, []).pub, total: copy.total }
        : countOf(copy.event, await openPrivateHalf(copy.event.content, deps))
      copyCand = { ev: copy.event, cnt }
      cands.push(copyCand)
    }
    for (const c of cands) counted.add(c.ev.id)
    for (const c of cands) {
      const rel = relate(c, now)
      if (rel.unknown) { uncheckable = uncheckable || { reference: c.ev, current: event, fromAt: c.ev.created_at, at: event.created_at }; continue }
      // The worst drop found, so a Keep is measured against all of it.
      if (rel.shrink && (!shrunk || rel.from > shrunk.from)) {
        shrunk = { from: rel.from, to: rel.to, whole: rel.whole, fromAt: c.ev.created_at, at: event.created_at, reference: c.ev, current: event }
      }
    }
    // WHAT THE CARD OFFERS TO DOWNLOAD. BoostMeBitch's restore REPLACES the
    // list with the file, so a file is offered only when it provably holds
    // MORE favorites than the list does now (`fuller`; the review, round 7:
    // a public-only 2 was offered over 2 public and a sealed half). More is a
    // count, not the same entries: a file can lack favorites added since it
    // was saved, and the card says restoring replaces the list.
    //
    // `fuller` is a partial order, so the card offers every qualifying
    // version that no other qualifying version provably exceeds (round 8:
    // picking one "fullest" hid the 81 the card named behind a near-wipe),
    // the fullest-looking first, this browser's copy first among equals.
    // Each button names its own file's date and count. When nothing
    // qualifies there is no download, and the card says so.
    const offer = (c) => ({ event: c.ev, count: c.cnt.total, pub: c.cnt.pub, mine: c === copyCand })
    const eligible = cands.filter((c) => fuller(c, now))
    const maximal = eligible.filter((c) => !eligible.some((o) => o !== c && fuller(o, c)))
    const size = (c) => c.cnt.total ?? c.cnt.pub
    maximal.sort((a, b) => size(b) - size(a) || (b === copyCand) - (a === copyCand) || b.ev.created_at - a.ev.created_at)
    downloads = maximal.slice(0, 3).map(offer)
  }
  // The member answered the card: Keep (`deps.keep`: one keep or a list of
  // them). A keep says what it answered, and clears only that:
  //   { kind: 'shrunk', id, from }   that list, for a drop no worse than
  //                                  `from`: a larger drop on the same list
  //                                  (the page-load card counted 40 public, a
  //                                  working signer finds 230) is a new
  //                                  finding (the review, round 6)
  //   { kind: 'uncheckable', id }    that list, as it stood
  // A list both shrunk and uncheckable says both. (The Coordinator's round 6
  // also tried holding the copy on an uncheckable Keep and matching keeps by
  // the private bytes; both opened worse holes than they closed and were
  // reverted in round 7. The cost is a known gap in docs/favorites.md.)
  const keeps = [].concat(deps.keep ?? []).filter((k) => k && typeof k === 'object')
  if (event && shrunk && keeps.some((k) => k.kind === 'shrunk' && k.id === event.id && Number.isFinite(k.from) && shrunk.from <= k.from)) shrunk = null
  if (event && uncheckable && keeps.some((k) => k.kind === 'uncheckable' && k.id === event.id)) uncheckable = null
  if (shrunk) shrunk = { ...shrunk, downloads, ...(uncheckable ? { alsoUncheckable: true } : {}) }
  if (uncheckable) uncheckable = { ...uncheckable, downloads }
  const live = !deps.isLive || deps.isLive()
  if (live && store && event && !fromCopy && event.id !== copy?.event.id && !shrunk && !uncheckable && notFuture(event)) {
    saveCopy(store, pubkey, event, now.cnt.total)
  }
  // THE OLD-COPY RULE (spec, "Which copy is the list"; vector 35): a relay
  // this read found holding an older copy is sent the newest event, as read.
  // The same gate as the copy just above: never on a shrunk or uncheckable
  // list, where the older copy IS the evidence the card counts and offers to
  // download (a resend would replace it on that relay), and never on a list
  // dated past the slack. Not when the copy won: no relay holds the list this
  // read stands on, and the next publish sends it. Only on the member's own
  // read (the one given this browser's store); a list read on someone else's
  // /booster page is not sent anywhere.
  //
  // ⚠️ ONLY OVER A VERSION THE GUARDS COUNTED. Guard 2 skips an older version
  // whose private half differs from the newest list's and is not the one
  // before it (81, then a wipe to 2, then 3, all private: the 81 is never
  // opened, so no card), so a relay holding one is not sent anything; nor is
  // one holding a version this read did not compare. A version older than
  // this browser's copy is one of those: the copy can itself be a wipe that
  // raised no card, and the older version the last good list (Reed's two
  // repros on PR #5, 2026-12-23).
  const sendable = (r.copies ?? []).filter((c) => c.event.id === event?.id || counted.has(c.event.id))
    // The spec's resend sends only over a row marked cleared (main 4eb9d4a1): these are
    // exactly the rows the guards compared, so each says so.
    .map((c) => ({ ...c, cleared: true }))
  const resent = live && store && event && !fromCopy && !shrunk && !uncheckable && notFuture(event)
    ? resendOldCopies(sendable, event, deps)
    : null

  return { ...base, trusted: true, event, read, readPrivate, fromCopy, shrunk, uncheckable, signerTimedOut, total: now.cnt.total, resent }
}

/* (event id, relay) pairs already sent this page session: a relay that
   refuses the event (OK false: a size cap, a paid relay) is not sent it again
   on every read. */
const resentTo = new Set()
export function clearResent() { resentTo.clear() }

/**
 * Send the newest list, UNCHANGED, to each relay of this read that returned
 * an older copy: the merge's `resend` decides (vector 35 runs on it). The
 * event goes out exactly as a relay sent it, so nothing is signed, re-dated
 * or rebuilt, and there is no signer prompt. The relay's older copy is gone
 * after it, so the caller hands in only versions the guards compared. Relays
 * that held no copy get nothing, and nothing is read for this. Fire and forget: an
 * `OK false` or a timeout is not an error, is not shown, and is not retried.
 */
function resendOldCopies(copies, event, deps) {
  const out = resend(copies)
  if (!out.event || out.event.id !== event.id) return null
  const relays = out.relays.filter((url) => !resentTo.has(out.event.id + ' ' + url))
  if (!relays.length) return null
  for (const url of relays) resentTo.add(out.event.id + ' ' + url)
  const done = publishEvent(out.event, relays, { connect: deps.connect, now: deps.now, timeoutMs: deps.publishTimeoutMs })
    .catch(() => null)
  return { event: out.event, relays, done }
}

/**
 * Whether version `a` provably holds more favorites than version `b` (each
 * `{ ev, cnt }`): by their whole counts when both are known; by their public
 * counts when their private halves are the same bytes; and when only `a` has
 * a private half, by a strictly larger public count (the half may be empty).
 * Anything else cannot be shown, and is not. A partial order: two versions
 * can each fail to exceed the other.
 */
function fuller(a, b) {
  if (a.cnt.total != null && b.cnt.total != null) return a.cnt.total > b.cnt.total
  const ac = a.ev.content || ''
  const bc = b.ev.content || ''
  if (ac === bc) return a.cnt.pub > b.cnt.pub
  // Strictly more public entries: an extra private half may be empty (round 8).
  if (ac && !bc) return a.cnt.pub > b.cnt.pub
  return false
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
 *                  (`shrunk`: from, to, whole, fromAt, at, reference, current,
 *                  downloads, and alsoUncheckable when the read is both);
 *                  nothing published. Answered by a keep:
 *                  `{ kind: 'shrunk', id: current.id, from }`
 *   uncheckable    the list changed in a way this signer cannot check
 *                  (`uncheckable`: reference, current, fromAt, at, downloads);
 *                  answered by
 *                  `{ kind: 'uncheckable', id: current.id }`
 *   list-changed   the list is not the one a question was asked about
 *                  (`expectEvent`); nothing published
 *   mixed-list     stated public, holds private entries: the member's
 *                  question (`privateCount`, `eventId`)
 *   private-unread an add beside a private half this signer did not open
 *   signer-timeout the signer did not answer in time; try again
 *   superseded     the page stopped waiting on this cycle; nothing published
 *   would-drop     the merge would lose an entry the member did not remove
 *   not-applied    the merge would not make the change asked for
 *   too-large      the private half is at the size a signer can seal
 *   would-disclose a private entry would reach the public tags without the
 *                  member's Public choice
 *   future-list    the newest list is dated past FUTURE_SLACK_S ahead
 *   unchanged      the bytes already say this; baseline recorded
 *   encrypt-failed the signer's answer to an encrypt is not a NIP-44 payload
 *                  (an error message in its place); nothing signed
 *   sign-failed    the signer refused, or returned an event under another key
 *   not-landed     signed, sent, no relay accepted it; baseline NOT recorded
 *   published      landed; baseline recorded
 *
 * `deps`: { pubkey, sign, canDecrypt, decrypt, encrypt } from `widgetDeps`,
 * plus `store` (localStorage), and optionally `connect`, `verify`, `now`,
 * `readRelays`, `publishRelays`, `writeRelays`, `readTimeoutMs`,
 * `publishTimeoutMs`, `mode`, `userChose`, `keep`, `expectEvent`, `isLive`,
 * `onCommit`, `signerTimeoutMs`. `downloads` are `{ event, count, pub, mine }`.
 */
export async function syncFavorites(change, deps) {
  const { pubkey, store } = deps ?? {}
  if (!pubkey) return { status: 'signed-out' }
  // One change, or an array of them applied in order and published ONCE (the
  // OPML import, 2026-11-07: a 54-show file is one event, not 54).
  const changes = Array.isArray(change) ? [...change] : change ? [change] : []
  for (const c of changes) {
    const why = validateChange(c)
    if (why) return { status: 'bad-change', reason: why }
  }

  const L = await readList(pubkey, deps)
  if (!L.trusted) return { status: 'degraded', relays: L.relays }
  const verify = deps.verify ?? verifyEvent
  // Whether the page still wants this cycle (its queue's ceiling). Checked
  // before the signer is asked for anything and before every store write, so
  // a cycle the page gave up on never writes over a newer one's state.
  const live = () => !deps.isLive || deps.isLive()
  // An answer given about one list is not applied to another: the
  // Public/Private question names the list it asked about (the review,
  // round 5: a list another device made private with 50 entries while the
  // question was up would otherwise have gone public whole).
  if (deps.expectEvent && L.event?.id !== deps.expectEvent) return { status: 'list-changed' }

  // Guard 2: nothing is published on top of a list that just lost most of
  // itself until the member has kept it (`deps.keep`, the kept list's event
  // id, settled in readList), or put the earlier version back
  // (`restoreFavorites`, below; the card's Put back).
  if (L.shrunk) return { status: 'shrunk', shrunk: L.shrunk, relays: L.relays }
  // And nothing on top of a list that changed in a way this signer cannot
  // check (a private half that differs from the version before and cannot be
  // opened). Keep is its way out here too. A signer that did not answer in
  // time is said as that, not as a change made elsewhere.
  if (L.uncheckable) {
    return L.signerTimedOut
      ? { status: 'signer-timeout', relays: L.relays }
      : { status: 'uncheckable', uncheckable: L.uncheckable, relays: L.relays }
  }

  const canReadPrivate = !!deps.canDecrypt
  const read = L.read
  const readPrivate = L.readPrivate
  const parsed = parse(read, readPrivate)
  const parsedPrivate = readPrivate ? parseTags(readPrivate) : null
  const adopted = adoptLocal(parsed, parsedPrivate)

  // An add beside a private half this cycle could not open could be an entry
  // that half already holds, and plan() would then write it into the public
  // tags: a disclosure nobody could check for (the review, round 3: an OPML
  // import did exactly that). The hearts already refuse here
  // (favorites-ui.js#knownState); the writer refuses too. A removal cannot
  // disclose anything and goes through.
  if (readPrivate === null && read.content && changes.some((c) => c.op === 'add')) {
    return L.signerTimedOut ? { status: 'signer-timeout' } : { status: 'private-unread' }
  }

  const mode = deps.mode !== undefined ? deps.mode : loadMode(store, pubkey)
  const userChose = !!deps.userChose

  const stated = statedVisibility(read.tags)
  const hasPublic = read.tags.some((t) => t[0] === 'i')
  const hasPrivate = (readPrivate ?? []).some((t) => t[0] === 'i')
  const listMode = stated ?? (hasPublic && !hasPrivate ? 'public' : hasPrivate && !hasPublic ? 'private' : null)
  // An empty, untagged list is public by rule (the spec's vector 16), and
  // `plan` defaults it so; only a list that HOLDS something and cannot say
  // where is a question for the member.
  const listEmpty = !hasPublic && read.content === ''
  if (mode === null && listMode === null && !listEmpty) return { status: 'needs-mode', eventId: L.event?.id ?? null }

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
  // dropped it: a heart re-adding something another app had removed did
  // nothing. The change pass publishes everything the hydrate would have, so
  // its own baseline is recorded when, and only when, that publish lands.
  let baseline = loadBaseline(store, pubkey)
  const hydrate = plan({ ...common, local: adopted, baseline })
  baseline = hydrate.baselineIfLanded
  if (hydrate.publish === null && live()) saveBaseline(store, pubkey, baseline)
  if (!changes.length && !userChose) {
    if (hydrate.publish === null) return { status: 'unchanged', event: L.event }
    // The list itself wants a rewrite (a legacy tag, a migration). Publish it.
  }

  const local = changes.reduce((acc, c) => applyChange(acc, c), adopted)
  const result = plan({ ...common, local, baseline })
  if (result.publish === null) {
    // "Publish nothing" is not always "already so": plan() also refuses a
    // private half past the size a signer can seal, and declines a mode
    // switch it cannot make. A change or a switch the list does not reflect
    // is said, never reported as done (the review, rounds 2 and 3: the
    // account menu said "private now" over a list still public).
    const now = new Set([...keysOf(read.tags), ...keysOf(readPrivate ?? [])])
    const missed = changes.filter((c) => (c.op === 'add') !== now.has(keyOfChange(c))).length
    const switchMissed = userChose && (mode === 'public' || mode === 'private') && !listEmpty && (stated ?? listMode) !== mode
    if (missed || switchMissed) {
      // Too large: the private half as it stands, or, for a switch to
      // private, the whole list that would have to move into it.
      const added = changes.filter((c) => c.op === 'add').map((c) => (c.kind === 'item' ? ['i', c.feedId, c.itemId] : ['i', c.id]))
      // Too large, counting what this press adds (a batch from an import
      // can push a half under the line past it: the review, round 5), on a
      // list whose entries go to the private half, empty or not (round 6).
      const toPrivate = switchMissed ? mode === 'private' : (listMode ?? mode) === 'private'
      const moving = switchMissed && mode === 'private' && Array.isArray(readPrivate)
        ? [...read.tags.filter((t) => t[0] === 'i'), ...readPrivate] : (readPrivate ?? [])
      const full = toPrivate && (moving.length || added.length) &&
        plaintextBytes(encodePlaintext([...moving, ...added])) > PRIVATE_PLAINTEXT_MAX - 500
      if (full) return { status: 'too-large', missed }
      return readPrivate === null && read.content
        ? (L.signerTimedOut ? { status: 'signer-timeout' } : { status: 'private-unread' })
        : { status: 'not-applied', missed }
    }
    if (live()) saveBaseline(store, pubkey, result.baselineIfLanded)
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
  // Nothing private goes public except by the member's own Public choice,
  // made in this cycle (`userChose`). A stored setting never licenses it:
  // account-settings.js syncs that setting from any device and "never flips
  // a list by itself" (the review, round 4, which found round 3's widening
  // publishing private entries on an ordinary unfavorite). A list stated
  // public that holds private entries is the member's question, not an
  // error (`mixed-list`): make the whole list private, or make those public,
  // and either answer is a userChose cycle.
  const keepPrivate = new Set(keysOf(readPrivate ?? []))
  const publicNow = new Set(keysOf(read.tags))
  const publicAfter = new Set(keysOf(result.publish.tags))
  const disclosed = [...keepPrivate].filter((k) => publicAfter.has(k) && !publicNow.has(k))
  if (disclosed.length && !(userChose && mode === 'public')) {
    return stated === 'public' && hasPrivate
      ? { status: 'mixed-list', privateCount: keysOf(readPrivate ?? []).length, eventId: L.event?.id ?? null }
      : { status: 'would-disclose', disclosed: disclosed.length }
  }

  // Guard 5: newer than anything read, so no relay keeps the old one instead.
  const nowS = Math.floor((deps.now?.() ?? Date.now()) / 1000)
  const createdAt = nextCreatedAt(L.event, nowS)
  if (createdAt - nowS > FUTURE_SLACK_S) return { status: 'future-list', at: L.event.created_at }

  const signerMs = deps.signerTimeoutMs ?? SIGNER_TIMEOUT_MS
  let content = result.publish.content
  if (content === null) {
    // A cycle the page stopped waiting on asks the signer for nothing.
    if (!live()) return { status: 'superseded' }
    if (typeof deps.encrypt !== 'function') return { status: 'no-nip44' }
    try { content = await timed(deps.encrypt(result.publish.privatePlaintext), signerMs) } catch (e) {
      return e?.timeout ? { status: 'signer-timeout' } : { status: 'no-nip44', reason: String(e?.message ?? e) }
    }
    if (typeof content !== 'string' || !content) return { status: 'no-nip44' }
    if (!isNip44Payload(content)) return { status: 'encrypt-failed' }
  }

  // The page gave up waiting on this cycle (its queue's ceiling) and may have
  // started another: this one publishes nothing rather than race it.
  if (!live()) return { status: 'superseded' }
  const template = {
    kind: KIND,
    tags: result.publish.tags,
    content,
    created_at: createdAt,
  }
  let signed
  try { signed = await timed(deps.sign(template), signerMs) } catch (e) {
    return e?.timeout ? { status: 'signer-timeout' } : { status: 'sign-failed', reason: String(e?.message ?? e) }
  }
  if (!acceptsEvent(pubkey, signed, verify)) return { status: 'sign-failed', reason: 'signer returned an event this member did not sign' }
  // ⚠️ The signer signed what it was given, not something else (2026-12-25).
  // NDK's tag generation once collapsed ["i","podcast:guid:A"] into a longer
  // ["i","podcast:guid:A","podcast:item:guid:S"] beside it, so an album was
  // dropped whenever one of its songs was also a favorite; every check above
  // passed on the planner's tags and the shortened list went out. Put back
  // had this check; the main path did not. Nothing is published unless it is
  // byte for byte the list that was planned.
  if (signed.content !== content || JSON.stringify(signed.tags) !== JSON.stringify(template.tags)) {
    return { status: 'sign-failed', reason: 'signer changed the list' }
  }
  if (!live()) return { status: 'superseded' }
  // Signed and still wanted: from here the cycle finishes on publishEvent's
  // own bound, and the page's queue must not give up on it mid-publish and
  // start the next cycle over it (the review, round 4).
  deps.onCommit?.()

  const relays = relaySet(deps.publishRelays ?? PUBLISH_RELAYS, L.extra)
  const sent = await publishEvent(signed, relays, { connect: deps.connect, now: deps.now, timeoutMs: deps.publishTimeoutMs })
  if (!sent.landed) return { status: 'not-landed', event: signed, relays: sent.relays }

  saveBaseline(store, pubkey, result.baselineIfLanded)
  // The copy follows a landed publish: this cycle passed the shrink and
  // uncheckable checks against the copy, and the publish holds everything
  // the read held less what the member removed. Its count is NULL when the
  // publish carried a half nobody here opened (the review, round 2: counting
  // the carried half as empty saved 4 for a list of 84, and a later wipe to 2
  // compared as no shrink).
  //
  // ⚠️ AND IT NEVER MOVES DOWN, except by the member's own hand: a publish
  // much shorter than a counted copy leaves the copy where it was, unless
  // the drop is the removals the member made in this cycle (a batch of
  // presses that waited on the card; the review, round 3, found the plain
  // rule raising a false card on exactly that).
  const carriedOpaque = readPrivate === null && !!read.content && result.publish.content === read.content
  const total = carriedOpaque ? null : countOf(signed, publishPrivateTags(result.publish, read.content, readPrivate)).total
  const removedHere = changes.filter((c) => c.op === 'remove').length
  const down = L.copy?.total != null && total != null && isShrink(L.copy.total, total + removedHere)
  if (!down) saveCopy(store, pubkey, signed, total)
  return { status: 'published', event: signed, relays: sent.relays, mode: mode ?? listMode }
}

// ---------------------------------------------------------------------------
// Putting an earlier list back (Reed, 2026-12-10)
// ---------------------------------------------------------------------------

/* ⚠️ PUT BACK REPUBLISHES ONE EARLIER SIGNED VERSION AS IT WAS, PLUS ONLY THE
 * ENTRIES THE MEMBER TICKED, AND NOTHING ELSE (Reed, 2026-12-10, after another
 * app published 2 over his 104 and the card's file had nowhere to go here).
 * The 2026-12-05 restore merged the earlier list with everything since and
 * opened private halves to do it; three review rounds kept finding it losing
 * adds or publishing private entries as public, and it stays parked on
 * `favorites-restore`. This one decrypts nothing and merges nothing it was not
 * told to:
 *
 *   - the earlier version's tags and `content` go out byte for byte, under a
 *     new timestamp, when nothing is ticked;
 *   - a ticked entry can only be one the NEWER list holds in its public tags
 *     and the earlier one lacks (`extrasOf`), and is offered only when the
 *     earlier version is wholly public, so a public entry is never added
 *     beside a private part;
 *   - an unticked one (the card lists what went missing, ticked to come
 *     back; Reed, same day) can only be an entry of the earlier version the
 *     newer list lacks, on the same wholly public condition, so the member
 *     leaves off only what was already gone and only by name;
 *   - it is not offered at all over a newer list with a private part of its
 *     own, which putting back would drop unseen (`putBackPlan`);
 *   - the newest list must still be the one the card showed (`expect`);
 *   - a list set to Private on this device is never given an earlier
 *     version's public entries back (`restore-mode`);
 *   - before signing, every entry of the earlier version but the unticks is
 *     there, every tick is there, and nothing else is.
 */

/**
 * Whether the earlier version `from` can be put back over `current` from
 * here: null when it cannot (the current list has a private part that is not
 * `from`'s own bytes), else `{ extras }`, true when entries the current list
 * holds and `from` lacks may be ticked to keep.
 */
export function putBackPlan(from, current) {
  if (!from || !current) return null
  if (current.content && current.content !== from.content) return null
  return { extras: !from.content && statedVisibility(from.tags) !== 'private' }
}

/**
 * The entries `current` holds in its public tags that `from` does not, as
 * the changes that add them back (`changes`), and how many such entries
 * cannot be carried (`uncarried`: a legacy item no feed claims, a tag the
 * merge cannot read). In the current list's order.
 */
export function extrasOf(from, current) {
  const have = new Set([...keysOf(from?.tags ?? [])])
  const p = parseTags(current?.tags ?? [])
  const changes = []
  let uncarried = 0
  for (const e of p.entries) {
    if (have.has(e.key)) continue
    have.add(e.key)
    const medium = e.medium ?? null
    if (e.kind === 'podcast:guid') changes.push({ op: 'add', kind: 'feed', id: e.id, medium })
    else if (e.kind === 'podcast:publisher:guid') changes.push({ op: 'add', kind: 'artist', id: e.id, medium })
    else if (e.kind === 'podcast:item:guid' && e.feed) changes.push({ op: 'add', kind: 'item', feedId: feedIdOf(e.feed), itemId: e.id, medium })
    else uncarried++
  }
  for (const f of p.foreign) {
    if (f.tag?.[0] !== 'i') continue
    const k = 'tag:' + JSON.stringify(f.tag)
    if (!have.has(k)) { have.add(k); uncarried++ }
  }
  return { changes, uncarried }
}

/* An entry as the card shows it and as a change can name it: null for one
 * a change cannot (a legacy item no feed claims). */
function entryOf(e) {
  const medium = e.medium ?? null
  if (e.kind === 'podcast:guid') return { key: e.key, kind: 'feed', id: e.id, medium }
  if (e.kind === 'podcast:publisher:guid') return { key: e.key, kind: 'artist', id: e.id, medium }
  if (e.kind === 'podcast:item:guid' && e.feed) return { key: e.key, kind: 'item', feedId: feedIdOf(e.feed), itemId: e.id, medium }
  return null
}

/**
 * The two lists side by side, for the card (Reed, 2026-12-10: "tell me about
 * the ones that are missing"): `gone` is in `from`'s public tags and not in
 * `current`, `kept` in both, `added` in `current`'s public tags and not in
 * `from`, each in its own list's order, as `{ key, kind, id | feedId+itemId,
 * medium }`. `goneFixed`, `keptFixed`, `addedFixed` count what is there but
 * cannot be shown or named here (a legacy item, a tag the merge cannot read):
 * those go back with `from` as they were. Nothing private is read.
 */
export function compareLists(from, current) {
  const fromKeys = new Set(keysOf(from?.tags ?? []))
  const curKeys = new Set(keysOf(current?.tags ?? []))
  const out = { gone: [], kept: [], added: [], goneFixed: 0, keptFixed: 0, addedFixed: 0 }
  const seen = new Set()
  const walk = (tags, other, there, notThere, fixedThere, fixedNotThere) => {
    const p = parseTags(tags ?? [])
    for (const e of p.entries) {
      if (seen.has(e.key)) continue
      seen.add(e.key)
      const row = entryOf(e)
      const both = other.has(e.key)
      if (row) (both ? out[there] : out[notThere]).push(row)
      else out[both ? fixedThere : fixedNotThere]++
    }
    for (const f of p.foreign) {
      if (f.tag?.[0] !== 'i') continue
      const k = 'tag:' + JSON.stringify(f.tag)
      if (seen.has(k)) continue
      seen.add(k)
      out[other.has(k) ? fixedThere : fixedNotThere]++
    }
  }
  walk(from?.tags, curKeys, 'kept', 'gone', 'keptFixed', 'goneFixed')
  walk(current?.tags, fromKeys, 'kept', 'added', 'keptFixed', 'addedFixed')
  return out
}

/* A ticked item that the list now holds in the ITEM-FIRST form
 * (`['i', 'podcast:item:guid:X', <hint or ''>, 'podcast:guid:F']`, spec PR
 * #59) goes back as that very tag. The merge originates every tick
 * feed-first, and this site never converts another writer's item-first tag
 * back (it reads the form and carries it; it does not write it yet). Same
 * entry, same key, same band, same `k` tag: only the tag's shape is kept. */
function carryItemFirst(tags, current, plus) {
  const asRead = new Map()
  for (const e of parseTags(current?.tags ?? []).entries) {
    if (e.itemFirst) asRead.set(e.key, current.tags[e.index])
  }
  if (!asRead.size) return tags
  const ticked = new Set(plus.filter((c) => c.kind === 'item').map(keyOfChange))
  return tags.map((t) => {
    if (t[0] !== 'i' || t.length !== 3 || kindOf(t[1]) !== 'podcast:guid') return t
    const k = itemClaim(t[2], feedGuidOf(t[1]))
    return ticked.has(k) && asRead.has(k) ? [...asRead.get(k)] : t
  })
}

/**
 * Put `from` back over the list now on the relays, with the ticked `adds`
 * (changes from `extrasOf`) and without the unticked `removes` (entries of
 * `from` the current list lacks, which the member chose to leave off).
 * Resolves (never rejects) to `{ status, … }`:
 *
 *   signed-out      no pubkey
 *   bad-restore     `from` is not this member's signed list, or not older
 *                   than the list now
 *   bad-change      an add or a remove that is not one the card offered
 *   degraded        the read cannot be trusted; nothing published
 *   list-changed    the newest list is not `expect`, the one the card showed
 *   restore-private this put back cannot be done here (`putBackPlan`)
 *   restore-mode    the list is set to Private here and `from` holds public
 *                   entries, which putting back would make public again
 *   would-drop      the event would lack an entry of `from` the member did not
 *                   untick, or its private part
 *   not-applied     a tick is missing, an untick is still there, or something
 *                   nobody chose is there
 *   future-list     the newest list is dated past FUTURE_SLACK_S ahead
 *   signer-timeout, sign-failed, superseded, not-landed   as syncFavorites
 *   published       landed; the copy is the restored list
 *
 * `deps` as syncFavorites's.
 */
export async function restoreFavorites({ from, expect, adds = [], removes = [] } = {}, deps) {
  const { pubkey, store } = deps ?? {}
  if (!pubkey) return { status: 'signed-out' }
  const verify = deps.verify ?? verifyEvent
  if (!acceptsEvent(pubkey, from, verify)) return { status: 'bad-restore' }
  const plus = Array.isArray(adds) ? [...adds] : []
  const minus = Array.isArray(removes) ? [...removes] : []
  for (const [list, op] of [[plus, 'add'], [minus, 'remove']]) {
    for (const c of list) {
      if (c?.op !== op) return { status: 'bad-change', reason: 'bad-op' }
      const why = validateChange(c)
      if (why) return { status: 'bad-change', reason: why }
    }
  }
  const changes = [...plus, ...minus]
  // A list set to Private on this device never takes public entries back:
  // an earlier version from before the switch would republish them as
  // public tags (the Coordinator's predeploy check, 2026-12-10).
  if (loadMode(store, pubkey) === 'private' && keysOf(from.tags).length) return { status: 'restore-mode' }

  // The re-read is for the list's id and the relays only, so it is given no
  // decrypt: Put back opens nothing, and on Amber or a bunker every opening
  // is a prompt (the same check).
  const L = await readList(pubkey, { ...deps, decrypt: undefined })
  if (!L.trusted) return { status: 'degraded', relays: L.relays }
  const live = () => !deps.isLive || deps.isLive()
  const current = L.event
  if (!current || !expect || current.id !== expect) return { status: 'list-changed' }
  if (from.id === current.id || from.created_at > current.created_at) return { status: 'bad-restore' }
  const how = putBackPlan(from, current)
  if (!how || (changes.length && !how.extras)) return { status: 'restore-private' }
  const offered = new Set(extrasOf(from, current).changes.map(keyOfChange))
  if (plus.some((c) => !offered.has(keyOfChange(c)))) return { status: 'bad-change', reason: 'not-offered' }
  // An untick can only be an entry of `from` that the current list lacks:
  // the card's Removed rows, never one still on the list.
  const goneKeys = new Set(compareLists(from, current).gone.map((r) => r.key))
  if (minus.some((c) => !goneKeys.has(keyOfChange(c)))) return { status: 'bad-change', reason: 'not-offered' }

  // The event: `from` as it was, or `from` with the ticks added and the
  // unticks left off by the merge's own writer (medium runs, ordering, k
  // tags), on a wholly public list, so the private part is '' on both sides.
  let tags = from.tags
  let content = from.content
  let baselineIfLanded = null
  if (changes.length) {
    const read = { tags: from.tags, content: '' }
    const adopted = adoptLocal(parse(read, []), null)
    const common = { read, mode: 'public', canReadPrivate: true, userChose: false, readPrivate: [] }
    const hydrate = plan({ ...common, local: adopted, baseline: EMPTY_BASELINE })
    const result = plan({ ...common, local: changes.reduce((acc, c) => applyChange(acc, c), adopted), baseline: hydrate.baselineIfLanded })
    if (!result.publish || result.publish.content !== '') return { status: 'not-applied', missed: changes.length }
    tags = carryItemFirst(result.publish.tags, current, plus)
    content = ''
    baselineIfLanded = result.baselineIfLanded
  }

  // The pre-sign check: all of `from` but the unticks, every tick, nothing
  // else, and the private part byte for byte.
  const unticked = new Set(minus.map(keyOfChange))
  const fromKeys = keysOf(from.tags).filter((k) => !unticked.has(k))
  const want = new Set([...fromKeys, ...plus.map(keyOfChange)])
  const got = new Set(keysOf(tags))
  const lost = fromKeys.filter((k) => !got.has(k))
  if (lost.length || content !== from.content) return { status: 'would-drop', dropped: lost.length || 1 }
  if (plus.some((c) => !got.has(keyOfChange(c))) || [...got].some((k) => !want.has(k))) {
    return { status: 'not-applied', missed: changes.length }
  }

  // Newer than the list it replaces, so no relay keeps that one instead.
  const nowS = Math.floor((deps.now?.() ?? Date.now()) / 1000)
  const createdAt = nextCreatedAt(current, nowS)
  if (createdAt - nowS > FUTURE_SLACK_S) return { status: 'future-list', at: current.created_at }

  if (!live()) return { status: 'superseded' }
  const signerMs = deps.signerTimeoutMs ?? SIGNER_TIMEOUT_MS
  let signed
  try { signed = await timed(deps.sign({ kind: KIND, tags, content, created_at: createdAt }), signerMs) } catch (e) {
    return e?.timeout ? { status: 'signer-timeout' } : { status: 'sign-failed', reason: String(e?.message ?? e) }
  }
  if (!acceptsEvent(pubkey, signed, verify)) return { status: 'sign-failed', reason: 'signer returned an event this member did not sign' }
  // The signer signed what it was given, not something else.
  if (signed.content !== content || JSON.stringify(signed.tags) !== JSON.stringify(tags)) {
    return { status: 'sign-failed', reason: 'signer changed the list' }
  }
  if (!live()) return { status: 'superseded' }
  deps.onCommit?.()

  const relays = relaySet(deps.publishRelays ?? PUBLISH_RELAYS, L.extra)
  const sent = await publishEvent(signed, relays, { connect: deps.connect, now: deps.now, timeoutMs: deps.publishTimeoutMs })
  if (!sent.landed) return { status: 'not-landed', event: signed, relays: sent.relays }

  if (baselineIfLanded) saveBaseline(store, pubkey, baselineIfLanded)
  // Counted whole when the private part is empty or was opened on this page
  // already; otherwise the next read counts it.
  const half = content ? opened.get(pubkey + '\n' + content) : []
  const total = countOf(signed, half).total
  saveCopy(store, pubkey, signed, total)
  return { status: 'published', event: signed, relays: sent.relays, total }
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
  // One signer round trip per ciphertext per page: a click re-reads the list
  // the page-load read already opened, and on Amber each one is a prompt
  // (the Coordinator's review). Only a success is kept; a NIP-44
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

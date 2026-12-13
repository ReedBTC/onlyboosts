/**
 * Edit profile (Reed, 2026-12-12: "we should also offer them the ability to
 * edit their profile after their account is setup"). The account menu opens
 * it for any signed-in member; ProfileEditModal draws it.
 *
 * The kind 0 is the member's whole public profile, and every Nostr app they
 * use writes it. So:
 *
 * ⚠️ ONLY WHAT THE MEMBER CHANGED IS WRITTEN. The newest kind 0 found is the
 * base, and every field this form does not edit (banner, website, nip05, lud06,
 * anything another app added) goes back out exactly as it was, with the
 * event's tags. A field the form does edit is written only if its value moved;
 * typing and then undoing leaves it alone.
 *
 * ⚠️ NOTHING IS PUBLISHED FROM A BLANK BASE UNLESS THE MEMBER CHOSE TO START
 * ONE. A relay that did not answer looks exactly like a profile that does not
 * exist, and publishing over it would replace a real profile with three
 * fields. "Start a new profile" is the member's own press, under a line that
 * says what it replaces.
 *
 * The name: the form shows `display_name` (or `name` without one). A new name
 * becomes `display_name`, and `name` follows only where it was the same as the
 * old display name or missing, because elsewhere `name` is often a handle
 * ("reed") that the member did not ask to change.
 */
import { NDKRelaySet, normalizeRelayUrl } from '@nostr-dev-kit/ndk'
import { cleanName, cleanAbout, cleanLud16, MAX_NAME_CHARS, MAX_ABOUT_CHARS } from './localAccount.js'

const str = (v) => (typeof v === 'string' ? v : '')

/** The newest of a set of kind 0 events; on a tie, the lowest id (NIP-01). */
export function newestEvent(events) {
  let best = null
  for (const e of events || []) {
    if (!e || typeof e.created_at !== 'number') continue
    if (!best || e.created_at > best.created_at || (e.created_at === best.created_at && String(e.id) < String(best.id))) best = e
  }
  return best
}

/** The event's content as a plain object, or null when it is not one. */
export function parseProfile(event) {
  try {
    const c = JSON.parse(event?.content || '')
    return c && typeof c === 'object' && !Array.isArray(c) ? c : null
  } catch { return null }
}

/** The four fields the form edits, read out of a profile. */
export function formFromContent(c) {
  const p = c || {}
  return {
    name: str(p.display_name) || str(p.displayName) || str(p.name),
    picture: str(p.picture),
    about: str(p.about),
    lud16: str(p.lud16),
  }
}

/** Length caps for the form: ours, or the existing value's, whichever is
 *  longer, so a profile written elsewhere is never cut by opening it here. */
export function editCaps(initial) {
  return {
    name: Math.max(MAX_NAME_CHARS, str(initial?.name).length),
    about: Math.max(MAX_ABOUT_CHARS, str(initial?.about).length),
  }
}

/**
 * The content to publish: the base, with only the moved fields changed.
 * Returns { content, changed } where `changed` names the fields written.
 * A mistyped Lightning address throws; the form holds Save before that.
 */
export function mergeProfile(base, initial, form) {
  const out = { ...(base || {}) }
  const changed = []
  const caps = editCaps(initial)

  if (form.name !== initial.name) {
    const n = cleanName(form.name, caps.name)
    if (n && n !== initial.name) {
      const handle = str(out.name)
      if (!handle || handle === initial.name) out.name = n
      out.display_name = n
      if (typeof out.displayName === 'string') out.displayName = n
      changed.push('name')
    }
  }
  if (form.picture !== initial.picture) {
    if (/^https:\/\//.test(str(form.picture))) out.picture = form.picture
    else delete out.picture
    changed.push('picture')
  }
  if (form.about !== initial.about) {
    const a = cleanAbout(form.about, caps.about)
    if (a !== initial.about) {
      if (a) out.about = a
      else delete out.about
      changed.push('about')
    }
  }
  if (form.lud16 !== initial.lud16) {
    const l = cleanLud16(form.lud16)
    if (l === null) throw new Error('That is not a Lightning address.')
    if (l !== initial.lud16) {
      if (l) out.lud16 = l
      else delete out.lud16
      changed.push('lud16')
    }
  }
  return { content: out, changed }
}

/** A created_at that replaces the base: now, or one second past it. */
export function createdAtFor(baseCreatedAt, now = Math.floor(Date.now() / 1000)) {
  return Math.max(now, (Number(baseCreatedAt) || 0) + 1)
}

/**
 * The newest kind 0 the relays hold for `pubkey`, asked of `relayUrls` (the
 * read pool, the member's write relays and the publish set: everywhere this
 * form would write it). Resolves { event, complete }: `complete` is true only
 * when every relay answered.
 *
 * ⚠️ THE MEMBER'S OWN WRITE RELAYS ARE WAITED FOR (`mustHear`; the
 * Coordinator's check, 2026-12-13). NDK's own end-of-results fires once two
 * relays and half of those CONNECTED have answered, and the write relays
 * `ensureUserWriteRelays` added a moment before are usually still connecting,
 * so they were not counted. A newer profile that lives only there (an edit
 * made in another app) was missed, and Save wrote the older copy's website,
 * nip05 or banner back over it. So the read ends when every relay has
 * answered; or once NDK's quorum is in AND each of `mustHear` has answered;
 * or at `timeoutMs`. A dead write relay costs the wait, never a field.
 */
export function fetchLatestProfile(ndk, pubkey, relayUrls, { timeoutMs = 8000, mustHear = [], pollMs = 100 } = {}) {
  return new Promise((resolve) => {
    const seen = []
    let done = false
    let sub = null
    let timer = null
    let poll = null
    let quorum = false
    const norm = (u) => { try { return normalizeRelayUrl(u) } catch { return null } }
    const required = (Array.isArray(mustHear) ? mustHear : []).map(norm).filter(Boolean)
    const finish = (complete) => {
      if (done) return
      done = true
      clearTimeout(timer)
      clearInterval(poll)
      try { sub?.stop() } catch {}
      resolve({ event: newestEvent(seen), complete })
    }
    const check = () => {
      if (done || !sub) return
      const answered = new Set([...(sub.eosesSeen || [])].map((r) => norm(r?.url)).filter(Boolean))
      const asked = sub.relayFilters ? [...sub.relayFilters.keys()].map(norm).filter(Boolean) : []
      if (asked.length > 0 && asked.every((u) => answered.has(u))) return finish(true)
      if (quorum && required.every((u) => answered.has(u))) finish(false)
    }
    timer = setTimeout(() => finish(false), timeoutMs)
    try {
      sub = ndk.subscribe({ kinds: [0], authors: [pubkey] }, {
        relaySet: NDKRelaySet.fromRelayUrls(relayUrls, ndk, true),
        // Open past NDK's quorum, so the relays still connecting can answer.
        closeOnEose: false,
        groupable: false,
        cacheUsage: 'ONLY_RELAY',
        onEvent: (ev) => {
          const raw = typeof ev?.rawEvent === 'function' ? ev.rawEvent() : ev
          if (raw && raw.kind === 0 && raw.pubkey === pubkey) seen.push(raw)
        },
        onEose: () => { quorum = true; check() },
      })
      poll = setInterval(check, pollMs)
    } catch {
      finish(false)
    }
  })
}

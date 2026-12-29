/* Shared boost mutation handlers.
 *
 * Builds the per-card action bar (Reply / Repost / Like / Zap), wires
 * each button to the matching Nostr publish flow via window.LBLogin,
 * and runs the lazy hydration that paints "you already liked / reposted
 * this" state once the user signs in.
 *
 * Module-level state is intentional: the action handlers mutate the
 * thread's childrenOf map (optimistic insert on reply) and ask the host
 * page to repaint via the rerender callback passed to
 * configureBoostActions(). Both /boosts.html and /ep### import this
 * module — they share its singletons, so a like on the episode page
 * stays "liked" if the user navigates to the full boosts feed.
 */
import {
  STATIC_RELAYS,
  configureBoostsThread,
  fetchProfilesFromPrimal,
  getCachedProfile,
  setCachedProfile,
  registerEvent,
} from '/assets/js/boosts-thread.js?v=ob-v547'
import { nip19 } from '/assets/widgets/nostr-tools.js?v=ob-v547'
import { attachMentionPicker } from '/assets/js/mention-picker.js?v=ob-v547'
import { reportButton } from '/assets/js/bug-link.js?v=ob-v547'

// ── Module state ─────────────────────────────────────────────────────
const state = {
  rootEvent: null,        // boost mega-thread root (NIP-10 'root' marker target)
  childrenOf: new Map(),  // shared with the host page's view of the thread
}
let rerenderFn = null     // page-supplied: triggered after optimistic mutations

const likedIds    = new Set()  // event ids the signed-in user has liked (lc)
const repostedIds = new Set()  // event ids the signed-in user has reposted (lc)
let likesHydrated   = false
let repostsHydrated = false
let lastUserPubkey  = null     // detect login switches → re-hydrate

let hydrationBound = false     // bindUserStateHydration runs once total

// ── Public API ───────────────────────────────────────────────────────
export function configureBoostActions({ rootEvent, childrenOf, rerender } = {}) {
  if (rootEvent)  state.rootEvent  = rootEvent
  if (childrenOf) state.childrenOf = childrenOf
  if (typeof rerender === 'function') rerenderFn = rerender

  // Make the renderer attach our action bar to every non-root card.
  configureBoostsThread({ actionsBuilder: buildActionBar })

  // Start LBLogin onChange wiring + initial hydration. Idempotent.
  if (!hydrationBound) {
    hydrationBound = true
    bindUserStateHydration()
  }
}

function rerender() {
  if (typeof rerenderFn === 'function') rerenderFn()
}

// ── Login state hydration (likes + reposts the user has already sent) ─
async function hydrateUserLikes() {
  const user = window.LBLogin?.getUser?.()
  if (!user || !user.pubkey) return
  if (likesHydrated && lastUserPubkey === user.pubkey) return
  likedIds.clear()
  try {
    // Plain events from the widget's read method; the NDK instance is no
    // longer on the global (login-widget/src/lib/siteApi.js, 2026-12-10).
    const events = await window.LBLogin.fetchEvents({
      kinds: [7], authors: [user.pubkey], limit: 500,
    })
    for (const ev of events) {
      if (ev.content === '-') continue   // explicit dislike per NIP-25
      const eTags = (ev.tags || []).filter(t => t[0] === 'e' && /^[0-9a-f]{64}$/i.test(t[1] || ''))
      const target = eTags[eTags.length - 1]
      if (target) likedIds.add(target[1].toLowerCase())
    }
  } catch (e) {
    console.warn('[boost-actions] like hydration failed', e)
  }
  likesHydrated = true
  document.querySelectorAll('button.like-btn').forEach(btn => {
    const id = btn.dataset.noteId
    if (id && likedIds.has(id)) {
      btn.setAttribute('aria-pressed', 'true')
      const icon = btn.querySelector('.lb-icon')
      if (icon) icon.textContent = '♥'
    }
  })
}

async function hydrateUserReposts() {
  const user = window.LBLogin?.getUser?.()
  if (!user || !user.pubkey) return
  if (repostsHydrated && lastUserPubkey === user.pubkey) return
  repostedIds.clear()
  try {
    const events = await window.LBLogin.fetchEvents({
      kinds: [6], authors: [user.pubkey], limit: 500,
    })
    for (const ev of events) {
      // NIP-18: the reposted note's id is in the e-tag.
      const eTags = (ev.tags || []).filter(t => t[0] === 'e' && /^[0-9a-f]{64}$/i.test(t[1] || ''))
      const target = eTags[eTags.length - 1]
      if (target) repostedIds.add(target[1].toLowerCase())
    }
  } catch (e) {
    console.warn('[boost-actions] repost hydration failed', e)
  }
  repostsHydrated = true
  document.querySelectorAll('button.repost-btn').forEach(btn => {
    const id = btn.dataset.noteId
    if (id && repostedIds.has(id)) {
      btn.setAttribute('aria-pressed', 'true')
    }
  })
}

function bindUserStateHydration() {
  if (window.LBLogin?.onChange) {
    window.LBLogin.onChange((u) => {
      if (u) {
        lastUserPubkey = u.pubkey
        hydrateUserLikes()
        hydrateUserReposts()
      } else {
        likesHydrated   = false
        repostsHydrated = false
        lastUserPubkey  = null
        likedIds.clear()
        repostedIds.clear()
        document.querySelectorAll('button.like-btn[aria-pressed="true"]').forEach(btn => {
          btn.setAttribute('aria-pressed', 'false')
          const icon = btn.querySelector('.lb-icon')
          if (icon) icon.textContent = '♡'
        })
        document.querySelectorAll('button.repost-btn[aria-pressed="true"]').forEach(btn => {
          btn.setAttribute('aria-pressed', 'false')
        })
      }
    })
    if (window.LBLogin.getUser?.()) {
      lastUserPubkey = window.LBLogin.getUser().pubkey
      hydrateUserLikes()
      hydrateUserReposts()
    }
  } else {
    // Bounded poll — give the widget bundle ~10s to evaluate (covers a
    // slow connection or a CDN blip), then give up. Without this cap
    // the interval ran every 200ms for the page lifetime if the widget
    // script never loaded (404, AdBlock removing it, etc.).
    let attempts = 0
    const MAX_ATTEMPTS = 50  // 50 × 200ms = 10s
    const wait = setInterval(() => {
      if (window.LBLogin?.onChange) {
        clearInterval(wait)
        bindUserStateHydration()
      } else if (++attempts >= MAX_ATTEMPTS) {
        clearInterval(wait)
        console.warn('[boost-actions] login widget never appeared; hydration disabled')
      }
    }, 200)
  }
}

function ensureLoggedIn() {
  if (window.LBLogin?.getUser?.()) return true
  window.LBLogin?.requestLogin?.()
  return false
}

// ── Action bar ───────────────────────────────────────────────────────
export function buildActionBar(ev, cardEl) {
  const bar = document.createElement('div')
  bar.className = 'note-actions'

  const replyBtn = document.createElement('button')
  replyBtn.type = 'button'
  replyBtn.title = 'Reply'
  replyBtn.innerHTML = '<span class="lb-icon" aria-hidden="true">💬</span><span>Reply</span>'
  replyBtn.addEventListener('click', () => toggleReplyComposer(ev, cardEl))
  bar.appendChild(replyBtn)

  const repostBtn = document.createElement('button')
  repostBtn.type = 'button'
  repostBtn.className = 'repost-btn'
  repostBtn.dataset.noteId = ev.id.toLowerCase()
  repostBtn.title = 'Repost'
  const isReposted = repostedIds.has(ev.id.toLowerCase())
  repostBtn.setAttribute('aria-pressed', isReposted ? 'true' : 'false')
  repostBtn.innerHTML = '<span class="lb-icon" aria-hidden="true">🔁</span><span>Repost</span>'
  repostBtn.addEventListener('click', () => handleRepost(ev, repostBtn))
  bar.appendChild(repostBtn)

  const likeBtn = document.createElement('button')
  likeBtn.type = 'button'
  likeBtn.className = 'like-btn'
  likeBtn.dataset.noteId = ev.id.toLowerCase()
  likeBtn.title = 'Like'
  const isLiked = likedIds.has(ev.id.toLowerCase())
  likeBtn.setAttribute('aria-pressed', isLiked ? 'true' : 'false')
  likeBtn.innerHTML = `<span class="lb-icon" aria-hidden="true">${isLiked ? '♥' : '♡'}</span><span>Like</span>`
  likeBtn.addEventListener('click', () => handleLike(ev, likeBtn))
  bar.appendChild(likeBtn)

  const zapBtn = document.createElement('button')
  zapBtn.type = 'button'
  zapBtn.title = 'Zap'
  zapBtn.innerHTML = '<span class="lb-icon" aria-hidden="true">⚡</span><span>Zap</span>'
  zapBtn.addEventListener('click', () => openZapModal(ev))
  bar.appendChild(zapBtn)

  // Kebab (⋮) menu — lives in the card's author row (top-right), not the
  // action bar, so it reads as a card-level overflow menu. Its only item
  // copies the note's nevent. The author row already exists by the time
  // the renderer invokes this builder.
  const authorRow = cardEl.querySelector('.note-author')
  if (authorRow) authorRow.appendChild(buildMoreMenu(ev))

  return bar
}

// ── Per-card overflow (⋮) menu ───────────────────────────────────────
function buildMoreMenu(ev) {
  const wrap = document.createElement('div')
  wrap.className = 'note-more'

  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'note-more-btn'
  btn.title = 'More'
  btn.setAttribute('aria-label', 'More options')
  btn.setAttribute('aria-haspopup', 'true')
  btn.setAttribute('aria-expanded', 'false')
  btn.innerHTML = '<span class="lb-icon" aria-hidden="true">⋮</span>'
  wrap.appendChild(btn)

  const menu = document.createElement('div')
  menu.className = 'note-more-menu'
  menu.hidden = true

  /* Boost Details (Reed, 2026-12-23: the note's technical details, Helipad's
   * Boost Info as the model): the time, the amount and where it came from,
   * the app, the guids, the note as written. boost-details.js, loaded on the
   * press. */
  const detailsItem = document.createElement('button')
  detailsItem.type = 'button'
  detailsItem.className = 'note-more-item'
  detailsItem.textContent = 'Boost details'
  detailsItem.addEventListener('click', () => {
    closeMenu()
    import('/assets/js/boost-details.js?v=ob-v547')
      .then((m) => m.openBoostDetails(ev.id, { pubkey: ev.pubkey, ts: ev.created_at }))
      .catch((err) => { console.warn('[boost-details] failed to load', err); showToast('Boost details could not open', true) })
  })
  menu.appendChild(detailsItem)

  const copyItem = document.createElement('button')
  copyItem.type = 'button'
  copyItem.className = 'note-more-item'
  copyItem.textContent = 'Copy nevent'
  copyItem.addEventListener('click', () => {
    closeMenu()
    copyNevent(ev)
  })
  menu.appendChild(copyItem)
  wrap.appendChild(menu)

  function onDocPointer(e) { if (!wrap.contains(e.target)) closeMenu() }
  function onKey(e) { if (e.key === 'Escape') closeMenu() }
  function openMenu() {
    menu.hidden = false
    btn.setAttribute('aria-expanded', 'true')
    document.addEventListener('click', onDocPointer, true)
    document.addEventListener('keydown', onKey)
  }
  function closeMenu() {
    menu.hidden = true
    btn.setAttribute('aria-expanded', 'false')
    document.removeEventListener('click', onDocPointer, true)
    document.removeEventListener('keydown', onKey)
  }
  btn.addEventListener('click', (e) => {
    e.stopPropagation()  // don't trip the outside-click handler we just bound
    if (menu.hidden) openMenu()
    else closeMenu()
  })

  return wrap
}

async function copyNevent(ev) {
  let nevent = ''
  try { nevent = nip19.neventEncode({ id: ev.id, author: ev.pubkey }) } catch {}
  if (!nevent) { showToast('Could not build nevent', true); return }
  if (await copyText(nevent)) showToast('nevent copied')
  else showToast('Copy failed — clipboard blocked', true)
}

// navigator.clipboard only exists in secure contexts (HTTPS / localhost),
// so it's unavailable on plain-HTTP LAN previews and when a page blocks
// clipboard permissions. Try it first, then fall back to the legacy
// execCommand('copy') path (runs fine inside this click gesture).
async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try { await navigator.clipboard.writeText(text); return true } catch {}
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.top = '-9999px'
    document.body.appendChild(ta)
    ta.select()
    ta.setSelectionRange(0, text.length)
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}

// ── Reply ────────────────────────────────────────────────────────────
function toggleReplyComposer(parent, cardEl) {
  if (!ensureLoggedIn()) return

  // Toggle off if already open under this card.
  const existing = cardEl.querySelector(':scope > .reply-composer')
  if (existing) { existing.remove(); return }

  const composer = document.createElement('div')
  composer.className = 'reply-composer'

  const ta = document.createElement('textarea')
  ta.placeholder = 'Reply on Nostr…'
  composer.appendChild(ta)
  // `@` opens the people menu; the picker holds the labels' npubs and is
  // what the send reads. ⚠️ NEVER `ta.value` — that is `@reed`, not the note.
  const mentions = attachMentionPicker(ta)

  const actions = document.createElement('div')
  actions.className = 'rc-actions'

  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.className = 'rc-cancel'
  cancel.textContent = 'Cancel'
  cancel.addEventListener('click', () => composer.remove())
  actions.appendChild(cancel)

  const send = document.createElement('button')
  send.type = 'button'
  send.className = 'rc-send'
  send.textContent = 'Send Reply'
  send.addEventListener('click', () => sendReply(parent, mentions.expand(), send, composer, mentions.pubkeys()))
  actions.appendChild(send)

  composer.appendChild(actions)
  cardEl.appendChild(composer)
  ta.focus()
}

function buildReplyTags(parent, mentionPubkeys = []) {
  const rootId = state.rootEvent?.id
  const tags = []
  // Root e-tag (NIP-10 marked). If parent IS the root, only emit the
  // root marker — emitting both root + reply on the same id confuses
  // clients.
  if (rootId) tags.push(['e', rootId, '', 'root'])
  if (parent.id !== rootId) {
    tags.push(['e', parent.id, '', 'reply'])
  }
  // p tags: every p tag from the parent + the parent's own pubkey,
  // deduplicated.
  const seenP = new Set()
  for (const t of parent.tags || []) {
    if (t[0] === 'p' && t[1] && !seenP.has(t[1])) {
      seenP.add(t[1])
      tags.push(['p', t[1]])
    }
  }
  if (parent.pubkey && !seenP.has(parent.pubkey)) {
    seenP.add(parent.pubkey)
    tags.push(['p', parent.pubkey])
  }
  // NIP-27: everyone the text mentions as `nostr:npub1…` is tagged, so their
  // client can notify them. Same dedupe as the thread's own p tags.
  for (const pk of mentionPubkeys) {
    if (/^[0-9a-f]{64}$/i.test(pk) && !seenP.has(pk)) { seenP.add(pk); tags.push(['p', pk]) }
  }
  tags.push(['client', 'onlyboosts.social'])
  return tags
}

async function sendReply(parent, content, sendBtn, composer, mentionPubkeys = []) {
  const text = (content || '').trim()
  if (!text) return
  if (!ensureLoggedIn()) return
  sendBtn.disabled = true
  sendBtn.textContent = 'Sending…'
  try {
    const signed = await window.LBLogin.signAndPublish({
      kind: 1,
      content: text,
      tags: buildReplyTags(parent, mentionPubkeys),
    })
    // Defence-in-depth: validate the widget actually returned a
    // well-formed signed event before we splice it into the thread
    // and cache it. A future widget bug returning a forged event
    // (wrong kind, alien pubkey, missing id) would otherwise paint
    // attacker content under the user's npub.
    const expectedPubkey = window.LBLogin.getUser?.()?.pubkey
    if (
      !signed
      || typeof signed.id !== 'string'
      || !/^[0-9a-f]{64}$/i.test(signed.id)
      || typeof signed.sig !== 'string'
      || signed.kind !== 1
      || typeof signed.content !== 'string'
      || (expectedPubkey && signed.pubkey !== expectedPubkey)
    ) {
      throw new Error('signed event from widget failed shape validation')
    }
    // Make sure the user's profile is in the cache for the new card.
    const user = window.LBLogin.getUser?.()
    if (user?.pubkey && !getCachedProfile(user.pubkey)) {
      setCachedProfile(user.pubkey, {
        name:    user?.profile?.displayName || user?.profile?.name || '',
        picture: user?.profile?.image || user?.profile?.picture || null,
        nip05:   user?.profile?.nip05 || '',
        lud16:   user?.profile?.lud16 || '',
      })
    }
    // Optimistic insert under the parent — newest first.
    const list = state.childrenOf.get(parent.id) || []
    list.unshift(signed)
    state.childrenOf.set(parent.id, list)
    registerEvent(signed)
    composer.remove()
    rerender()
    showToast('Reply posted')
  } catch (e) {
    sendBtn.disabled = false
    sendBtn.textContent = 'Send Reply'
    showToast('Reply failed: ' + (e?.message || 'unknown'), true)
  }
}

// ── Like (NIP-25 kind 7) ─────────────────────────────────────────────
async function handleLike(ev, btn) {
  if (!ensureLoggedIn()) return
  const id = ev.id.toLowerCase()
  if (likedIds.has(id)) return       // already liked — no-op (no unlike yet)

  likedIds.add(id)
  btn.setAttribute('aria-pressed', 'true')
  const icon = btn.querySelector('.lb-icon')
  if (icon) icon.textContent = '♥'

  try {
    // Addressable targets (kind 30000–39999, e.g. long-form 30023) carry an
    // `a` coordinate alongside the `e` id, and the real `k`. Kind-1 stays
    // byte-identical to before (no `a`, k='1').
    const kind = ev.kind || 1
    const isAddressable = kind >= 30000 && kind < 40000
    const tags = [['e', ev.id]]
    if (isAddressable && ev.dTag) tags.push(['a', `${kind}:${ev.pubkey}:${ev.dTag}`])
    tags.push(['p', ev.pubkey], ['k', String(kind)], ['client', 'onlyboosts.social'])
    await window.LBLogin.signAndPublish({ kind: 7, content: '+', tags })
  } catch (e) {
    likedIds.delete(id)
    btn.setAttribute('aria-pressed', 'false')
    if (icon) icon.textContent = '♡'
    showToast('Like failed: ' + (e?.message || 'unknown'), true)
  }
}

// Where a boost note can be found to embed in a repost: Fountain's relay holds
// most of them, Primal's and ditto take most of the rest, nos.lol is the
// general fallback.
const REPOST_LOOKUP_RELAYS = [
  'wss://relay.fountain.fm',
  'wss://relay.primal.net',
  'wss://relay.ditto.pub',
  'wss://nos.lol',
]

// ── Repost (NIP-18 kind 6, plain — no quote/q-tag) ───────────────────
// Single-shot: once reposted we lock the button. Un-reposting would
// require publishing a kind 5 deletion which is out of scope here.
async function handleRepost(ev, btn) {
  if (!ensureLoggedIn()) return
  const id = ev.id.toLowerCase()
  if (repostedIds.has(id)) return

  repostedIds.add(id)
  btn.setAttribute('aria-pressed', 'true')

  try {
    /* ⚠️ THE CARD NEVER HAS THE SIGNED EVENT, so this had to go and fetch it.
     *
     * Every surface on this site builds a PROJECTION to hand to buildActionBar —
     * `{id, pubkey, kind, content, created_at, tags}` off a D1 row or a JSON
     * feed, with no `sig`, because the signed event is not stored anywhere we
     * read. Like and zap do not care. Repost did, silently: the guard below used
     * to be `if (ev.id && ev.pubkey && ev.sig)`, which was never true, so every
     * repost this site has ever published carried EMPTY content and an EMPTY
     * relay hint.
     *
     * That is valid NIP-18 and it still did not work, for a reason particular to
     * this site's data: a bare kind-6 tells the reader's client "go fetch note X
     * yourself", and 98% of boost notes live on relay.fountain.fm ONLY, which is
     * not a general-purpose relay and is in nobody's default set. So the repost
     * published cleanly, said "Reposted", and rendered as an empty card in every
     * client that could not reach Fountain. Reported from a /booster page on
     * 2026-08-14; it was never specific to that page.
     *
     * Fetching the original makes the repost SELF-CONTAINED, which is what
     * NIP-18 recommends and what makes it renderable by a client that has never
     * heard of Fountain. It also yields an accurate relay hint — the relay we
     * actually found it on, rather than a guess baked into this file.
     */
    let content = ''
    let relayHint = ''
    let full = ev.sig ? ev : null

    if (!full && ev.id) {
      try {
        // One event by id. Bounded, because this runs on a click and a repost
        // that hangs is worse than one that degrades.
        /* ⚠️ ASKED OF THE RELAYS THAT HOLD BOOST NOTES, NOT NDK'S OWN POOL
         * (2026-11-26). The pool is ditto, nos.lol and mostr, cut for profile
         * reads (ndk.js), and Fountain's boost notes are mostly not on it:
         * Reed's repost of a Fountain boost published with nothing attached
         * because the pool could not find the note, while relay.fountain.fm
         * and relay.primal.net both held it. `relays` replaces NDK's own
         * choice of relays for this one lookup; the widget adds the pool's
         * sockets so the user's own relays are still asked. */
        const [found] = await promiseWithTimeout(
          window.LBLogin.fetchEvents({ ids: [ev.id] }, { relays: REPOST_LOOKUP_RELAYS, timeoutMs: 6000 }),
          6500,
          'lookup timed out',
        )
        if (found?.sig) {
          full = found
          // The relay that answered first, as the widget recorded it: as good
          // a hint as any, and a fact rather than an assumption.
          if (typeof found.relay === 'string' && found.relay.startsWith('wss://')) relayHint = found.relay
        }
      } catch (e) {
        // A failed lookup must not block the repost — a bare kind-6 is still a
        // valid repost, and some clients resolve it. It just cannot be relied
        // on, which is what the toast below says.
        console.warn('[boost-actions] could not fetch the original to embed', e)
      }
    }

    if (full?.id && full?.pubkey && full?.sig) {
      try {
        content = JSON.stringify({
          id:         full.id,
          pubkey:     full.pubkey,
          created_at: full.created_at,
          kind:       full.kind,
          tags:       Array.isArray(full.tags) ? full.tags : [],
          content:    full.content || '',
          sig:        full.sig,
        })
      } catch { content = '' }
    }
    // NIP-18: kind-6 reposts kind-1 only; any other kind uses the generic
    // kind-16, and addressable targets add an `a` coordinate. Kind-1 stays
    // byte-identical (kind 6, no `a`).
    const kind = ev.kind || 1
    const isAddressable = kind >= 30000 && kind < 40000
    // ⚠️ THE THIRD ELEMENT IS THE RELAY HINT and it used to be hardcoded empty,
    // which is the other half of why these reposts did not render. It carries
    // the relay the original was actually found on now, and stays empty when the
    // lookup failed rather than guessing — a hint is only useful if it is true.
    const tags = [['e', ev.id, relayHint]]
    if (isAddressable && ev.dTag) tags.push(['a', `${kind}:${ev.pubkey}:${ev.dTag}`, relayHint])
    tags.push(['p', ev.pubkey], ['k', String(kind)], ['client', 'onlyboosts.social'])
    await window.LBLogin.signAndPublish({
      kind: kind === 1 ? 6 : 16,
      content,
      tags,
    })
    // Two different outcomes, said differently. A repost whose original could
    // not be embedded is the case the reader complained about — it publishes,
    // and then may render as an empty card in a client that cannot reach the
    // note. Saying plain "Reposted" for that is what hid the problem.
    showToast(content
      ? 'Reposted'
      : 'Reposted, but the original note couldn’t be attached — it may not show in every client.')
  } catch (e) {
    repostedIds.delete(id)
    btn.setAttribute('aria-pressed', 'false')
    showToast('Repost failed: ' + (e?.message || 'unknown'), true)
  }
}

// Generic repost usable for non-kind-1 events (e.g. NIP-52 calendar
// events). NIP-18: kind 6 reposts kind-1 only; everything else uses the
// generic kind 16, which carries a `k` tag for the reposted kind and —
// for addressable (parameterized replaceable) events — an `a` coordinate
// alongside the `e` id. Exposed so the shared calendar renderer can offer
// a Renote button without duplicating the publish flow.
//
// NOTE: hydrateUserReposts() only reads kind-6, so a calendar renote's
// "already reposted" state won't repaint on reload yet — cosmetic only.
export async function repostAnyEvent(ev, btn) {
  if (!ensureLoggedIn()) return
  const id = (ev.id || '').toLowerCase()
  if (!id || !ev.pubkey) { showToast('Nothing to repost', true); return }
  if (repostedIds.has(id)) return

  repostedIds.add(id)
  if (btn) btn.setAttribute('aria-pressed', 'true')

  try {
    const kind = ev.kind || 1
    const isAddressable = kind >= 30000 && kind < 40000
    const tags = [['e', ev.id, '']]
    if (isAddressable && ev.dTag) {
      tags.push(['a', `${kind}:${ev.pubkey}:${ev.dTag}`, ''])
    }
    tags.push(['p', ev.pubkey], ['k', String(kind)], ['client', 'onlyboosts.social'])

    await window.LBLogin.signAndPublish({
      kind: kind === 1 ? 6 : 16,
      content: '',
      tags,
    })
    showToast('Renoted')
  } catch (e) {
    repostedIds.delete(id)
    if (btn) btn.setAttribute('aria-pressed', 'false')
    showToast('Renote failed: ' + (e?.message || 'unknown'), true)
  }
}

// ── Zap (NIP-57) ─────────────────────────────────────────────────────
/* `targetEvent` is the boost note being zapped, or, for a PROFILE zap (a
 * playlist's maker, round five, 2026-12-19), `{ pubkey, id: null }`: the
 * zap request then names the person (`p`) and no event (`e`), NIP-57's own
 * profile zap. `opts.title` is the modal's heading ("Zap Lady Ex"); a
 * `profile` the caller already resolved is used as it is. */
export async function openZapModal(targetEvent, opts = {}) {
  if (!ensureLoggedIn()) return

  let profile = opts.profile || getCachedProfile(targetEvent.pubkey)
  if (!profile?.lud16 && !profile?.lud06) {
    try {
      const more = await fetchProfilesFromPrimal([targetEvent.pubkey])
      const fresh = more.get(targetEvent.pubkey)
      if (fresh) {
        setCachedProfile(targetEvent.pubkey, fresh)
        profile = getCachedProfile(targetEvent.pubkey) || fresh
      }
    } catch {}
  }
  if (!profile?.lud16 && !profile?.lud06) {
    showToast('This user hasn\'t set a Lightning address', true)
    return
  }
  if (!profile.lud16 && profile.lud06) {
    showToast('lud06-only profile — zap on njump.me instead', true)
    return
  }

  document.body.appendChild(buildZapModal(targetEvent, profile, opts))
}

/* Whether `pubkey` can be zapped: its kind 0's Lightning address (lud16)
 * resolves to a pay request that allows Nostr zaps and names the key that
 * will sign the receipt (`nostrPubkey`), through the same hostile-address
 * handling a zap uses (fetchPayRequest). For a button that should appear only
 * when a zap can work (the playlist maker's, round five): checked in the
 * browser when the button would be revealed, never per render at the edge.
 * `{ profile, info }`, or null on any failure. Never throws. */
export async function resolveZapTarget(pubkey) {
  if (typeof pubkey !== 'string' || !/^[0-9a-f]{64}$/.test(pubkey)) return null
  let profile = getCachedProfile(pubkey)
  if (!profile?.lud16) {
    try {
      const more = await fetchProfilesFromPrimal([pubkey])
      const fresh = more.get(pubkey)
      if (fresh) {
        setCachedProfile(pubkey, fresh)
        profile = getCachedProfile(pubkey) || fresh
      }
    } catch {}
  }
  if (!profile?.lud16) return null
  try {
    const info = await fetchPayRequest(profile.lud16)
    if (typeof info.nostrPubkey !== 'string' || !/^[0-9a-f]{64}$/i.test(info.nostrPubkey)) return null
    return { profile, info }
  } catch {
    return null
  }
}

function buildZapModal(targetEvent, recipientProfile, opts = {}) {
  const backdrop = document.createElement('div')
  backdrop.className = 'zap-backdrop'
  const modal = document.createElement('div')
  modal.className = 'zap-modal'
  backdrop.appendChild(modal)

  const close = () => backdrop.remove()
  backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) close() })
  document.addEventListener('keydown', function onKey(e) {
    if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onKey) }
  })

  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'zap-close'
  closeBtn.setAttribute('aria-label', 'Close')
  closeBtn.textContent = '×'
  closeBtn.addEventListener('click', close)
  modal.appendChild(closeBtn)

  const h = document.createElement('h3')
  h.textContent = opts.title || 'Zap this boost'
  modal.appendChild(h)

  const recRow = document.createElement('div')
  recRow.className = 'zap-recipient'
  const pic = document.createElement('img')
  pic.src = /^https?:\/\//i.test(recipientProfile.picture || '') ? recipientProfile.picture : '/assets/avatar-fallback.svg'
  pic.alt = ''
  pic.referrerPolicy = 'no-referrer'
  pic.onerror = () => { pic.src = '/assets/avatar-fallback.svg' }
  recRow.appendChild(pic)
  // No innerHTML on attacker-controlled fields (display name, lud16).
  const recName = document.createElement('div')
  const dispName = recipientProfile.name || (targetEvent.pubkey.slice(0, 8) + '…')
  const nameStrong = document.createElement('strong')
  nameStrong.style.color = 'var(--navy)'
  nameStrong.textContent = dispName
  recName.appendChild(nameStrong)
  recName.appendChild(document.createElement('br'))
  const lnSpan = document.createElement('span')
  lnSpan.style.fontSize = '0.78rem'
  lnSpan.style.color = 'var(--muted)'
  lnSpan.textContent = recipientProfile.lud16 || ''
  recName.appendChild(lnSpan)
  recRow.appendChild(recName)
  modal.appendChild(recRow)

  const amountLabel = document.createElement('label')
  amountLabel.textContent = 'Amount (sats)'
  modal.appendChild(amountLabel)

  const presets = document.createElement('div')
  presets.className = 'zap-amounts'
  const presetVals = [21, 100, 500, 1000, 5000, 21000]
  let selectedSats = 100
  const presetButtons = []
  for (const v of presetVals) {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = v.toLocaleString()
    if (v === selectedSats) b.classList.add('is-active')
    b.addEventListener('click', () => {
      selectedSats = v
      amountInput.value = ''
      presetButtons.forEach(pb => pb.classList.toggle('is-active', pb === b))
    })
    presetButtons.push(b)
    presets.appendChild(b)
  }
  modal.appendChild(presets)

  const amountInput = document.createElement('input')
  amountInput.type = 'number'
  amountInput.min = '1'
  amountInput.placeholder = 'Custom amount'
  amountInput.addEventListener('input', () => {
    const n = parseInt(amountInput.value, 10)
    if (Number.isFinite(n) && n > 0) {
      selectedSats = n
      presetButtons.forEach(pb => pb.classList.remove('is-active'))
    }
  })
  modal.appendChild(amountInput)

  const msgLabel = document.createElement('label')
  msgLabel.textContent = 'Message (optional)'
  modal.appendChild(msgLabel)

  const msgInput = document.createElement('textarea')
  msgInput.placeholder = 'Onward and upward!'
  modal.appendChild(msgInput)
  // The zap request's content is rendered by the recipient's client like any
  // note, so it gets the same menu and the same `nostr:npub1…` expansion. It
  // gets NO extra `p` tags: NIP-57 reads a zap request's single `p` as the
  // recipient, and a second one is a malformed request to every validator.
  const mentions = attachMentionPicker(msgInput)

  const submit = document.createElement('button')
  submit.type = 'button'
  submit.className = 'zap-submit'
  submit.textContent = '⚡ Send Zap'
  modal.appendChild(submit)

  const status = document.createElement('div')
  status.className = 'zap-status'
  modal.appendChild(status)

  const invoiceWrap = document.createElement('div')
  modal.appendChild(invoiceWrap)

  submit.addEventListener('click', async () => {
    submit.disabled = true
    status.classList.remove('is-error')
    status.textContent = 'Resolving Lightning address…'
    invoiceWrap.innerHTML = ''
    try {
      const sats = Math.max(1, parseInt(selectedSats, 10) || 0)
      if (!sats) throw new Error('Pick an amount')
      const result = await performZap({
        recipientLud16: recipientProfile.lud16,
        recipientPubkey: targetEvent.pubkey,
        recipientName: recipientProfile.name || recipientProfile.lud16 || '',
        targetEvent,
        amountSats: sats,
        message: mentions.expand() || '',
        onStatus: (msg) => { status.textContent = msg },
      })
      if (result.cancelled) {
        // Nothing left the wallet: the member said no on the widget's own
        // question. The form stays as it was, ready for another go.
        status.classList.remove('is-error')
        status.textContent = 'Zap cancelled. Nothing was sent.'
        submit.disabled = false
      } else if (result.paid) {
        status.classList.remove('is-error')
        status.textContent = '✅ Zap sent!'
        submit.style.display = 'none'
        setTimeout(close, 1800)
      } else if (result.uncertain) {
        // The wallet attempt may have settled even though we couldn't
        // confirm it. Showing the invoice here would invite paying it a
        // second time — warn instead, and don't offer a retry.
        status.classList.add('is-error')
        status.textContent = 'Couldn\'t confirm whether the zap went through. Check your wallet before zapping again — it may have already been paid.'
        submit.style.display = 'none'
      } else {
        status.textContent = 'Pay this invoice with your Lightning wallet:'
        invoiceWrap.appendChild(buildInvoiceBlock(result.invoice))
        submit.style.display = 'none'
      }
    } catch (e) {
      status.classList.add('is-error')
      status.textContent = e?.message || 'Zap failed'
      submit.disabled = false
    }
  })

  return backdrop
}

/* A bolt11's amount in millisats, or null (no amount, not mainnet, not
 * whole millisats). The widget's boostagram.js#bolt11AmountMsats, restated:
 * the site cannot import from login-widget/src. */
export function bolt11Msats(invoice) {
  const m = /^lnbc(\d+)([munp])?1/.exec(String(invoice || '').toLowerCase())
  if (!m) return null
  const value = Number(m[1])
  if (!Number.isSafeInteger(value) || value <= 0) return null
  switch (m[2]) {
    case 'm': return value * 1e8
    case 'u': return value * 1e5
    case 'n': return value * 100
    case 'p': return value % 10 === 0 ? value / 10 : null
    case undefined: return value * 1e11
    default: return null
  }
}

// Defence against a hostile lud16 returning a non-bolt11 string we'd
// otherwise concatenate into the lightning: href verbatim. BOLT11 HRP
// is `lnbc` (mainnet), `lntb` (testnet), `lnbcrt` (regtest), `lnsb`
// (simnet). Anything else: refuse to expose as a clickable wallet
// link — the textarea still shows it.
function isBolt11Invoice(s) {
  return typeof s === 'string' && /^ln(bc|tb|bcrt|sb)[0-9a-z]+$/i.test(s)
}

function buildInvoiceBlock(invoice) {
  const wrap = document.createElement('div')
  wrap.className = 'zap-invoice'

  const ta = document.createElement('textarea')
  ta.readOnly = true
  ta.value = invoice
  wrap.appendChild(ta)

  const actions = document.createElement('div')
  actions.className = 'zap-invoice-actions'

  const copyBtn = document.createElement('button')
  copyBtn.type = 'button'
  copyBtn.textContent = 'Copy invoice'
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(invoice)
      copyBtn.textContent = 'Copied!'
      setTimeout(() => { copyBtn.textContent = 'Copy invoice' }, 1500)
    } catch {
      ta.select()
    }
  })
  actions.appendChild(copyBtn)

  if (isBolt11Invoice(invoice)) {
    const open = document.createElement('a')
    open.href = `lightning:${invoice}`
    open.textContent = 'Open in wallet'
    actions.appendChild(open)
  }

  wrap.appendChild(actions)
  return wrap
}

/* 1. of a zap, shared with resolveZapTarget: the LNURL pay request behind a
 * Lightning address (lud16), validated. The address comes from an arbitrary
 * Nostr profile, so every part of it is hostile: the domain must be a bare
 * host name, the local part is encoded so it cannot smuggle path segments
 * into the .well-known URL, and the fetch is bounded so a stalling server
 * cannot pin the modal on "Fetching pay request…". Throws a reader-facing
 * message; resolves the pay request. */
async function fetchPayRequest(lud16, onStatus) {
  const [name, domain, extra] = String(lud16 || '').trim().split('@')
  if (!name || !domain || extra !== undefined) throw new Error('Invalid Lightning address')
  if (!/^[a-z0-9.-]+(:[0-9]{1,5})?$/i.test(domain)) throw new Error('Invalid Lightning address')
  const lnurlEndpoint = `https://${domain}/.well-known/lnurlp/${encodeURIComponent(name)}`

  onStatus?.('Fetching pay request…')
  const lnurlResp = await fetchLnurlWithRetry(lnurlEndpoint)
  if (!lnurlResp) throw new Error('Could not reach Lightning address')
  const lnurlInfo = await lnurlResp.json().catch(() => null)
  if (!lnurlInfo) throw new Error('Invalid pay request response')
  if (lnurlInfo.status === 'ERROR') throw new Error(lnurlInfo.reason || 'LNURL error')
  if (lnurlInfo.tag !== 'payRequest') throw new Error('Endpoint is not a pay request')
  if (!lnurlInfo.allowsNostr) throw new Error('Recipient hasn\'t enabled Nostr zaps')
  if (typeof lnurlInfo.callback !== 'string' || !lnurlInfo.callback.startsWith('https://')) {
    throw new Error('No callback URL in pay request')
  }
  return lnurlInfo
}

async function performZap({
  recipientLud16, recipientPubkey, recipientName, targetEvent, amountSats, message, onStatus,
}) {
  // 1. Resolve the LNURL pay request from lud16, hostile-address rules and all.
  const lnurlInfo = await fetchPayRequest(recipientLud16, onStatus)

  const msats = amountSats * 1000
  if (lnurlInfo.minSendable && msats < lnurlInfo.minSendable) {
    throw new Error(`Min ${Math.ceil(lnurlInfo.minSendable / 1000)} sats`)
  }
  if (lnurlInfo.maxSendable && msats > lnurlInfo.maxSendable) {
    throw new Error(`Max ${Math.floor(lnurlInfo.maxSendable / 1000)} sats`)
  }

  // 2. Build + sign the kind 9734 zap request. NIP-57: this never gets
  // published to relays — we hand it to the LNURL callback so the
  // recipient's wallet can attach a kind 9735 receipt to its invoice
  // settlement.
  onStatus?.('Signing zap request…')
  // A profile zap (a playlist's maker) names the person and no event: NIP-57's
  // own shape for zapping a profile. No playlist tag rides it (no client
  // convention for one exists to follow).
  const zapRequest = await window.LBLogin.signEvent({
    kind: 9734,
    content: message || '',
    tags: [
      ['relays', ...STATIC_RELAYS],
      ['amount', String(msats)],
      ['p', recipientPubkey],
      ...(targetEvent?.id ? [['e', targetEvent.id]] : []),
      ['client', 'onlyboosts.social'],
    ],
  })

  // 3. Request the invoice from the LNURL callback. Keep the LUD-21
  // verify URL when the endpoint offers one — it's what lets an
  // ambiguous pay attempt below be resolved as settled/unsettled
  // instead of guessing.
  onStatus?.('Requesting invoice…')
  const cbUrl = new URL(lnurlInfo.callback)
  cbUrl.searchParams.set('amount', String(msats))
  cbUrl.searchParams.set('nostr', JSON.stringify(zapRequest))
  const invResp = await fetchLnurlWithRetry(cbUrl.toString())
  if (!invResp) throw new Error('Invoice request failed')
  const invJson = await invResp.json().catch(() => null)
  if (!invJson) throw new Error('Invalid invoice response')
  if (invJson.status === 'ERROR') throw new Error(invJson.reason || 'Invoice error')
  const invoice = invJson.pr
  if (!invoice) throw new Error('No invoice returned')
  // ⚠️ THE INVOICE MUST ASK FOR EXACTLY THE ZAP (the Coordinator's predeploy
  // check, 2026-12-10). The recipient's server writes it; an amount we did
  // not ask for is refused before either wallet path, the raw WebLN one
  // included, which pays with no question of the widget's.
  if (bolt11Msats(invoice) !== msats) throw new Error('The invoice asks for a different amount than this zap. Nothing was sent.')
  const verify = (typeof invJson.verify === 'string' && invJson.verify.startsWith('https://'))
    ? invJson.verify
    : null

  // 4. Pay — one attempt, never a second backend after a failed one (the
  // first send may still settle; a second risks paying twice). Outcomes:
  //   paid       — settled (preimage, or LUD-21 confirmed it)
  //   uncertain  — attempt was ambiguous and we couldn't confirm either
  //                way. The modal must NOT show the manual invoice: the
  //                payment may already have gone through.
  //   not paid   — definitively unsettled (or no wallet tried at all);
  //                safe to fall through to the manual invoice UI.
  //
  // Prefer the widget's wallet facade whenever this user has a wallet
  // there (connected now, or remembered from a prior session — the
  // facade unlocks it behind this tap). Its payInvoiceVerified is the
  // settlement-verified primitive the merch checkout uses: a lost NWC
  // reply is checked against the verify URL instead of being reported
  // as a clean failure. The raw-WebLN branch remains only for extension
  // users who never connected a wallet through the widget.
  const walletStatus = window.LBLogin?.getNwcStatus?.()
  if ((walletStatus?.connected || walletStatus?.remembered) && window.LBLogin?.payInvoiceVerified) {
    try {
      onStatus?.('Paying…')
      // The widget asks "Zap N sats?" itself before paying (2026-12-10).
      const res = await window.LBLogin.payInvoiceVerified(invoice, { verify, label: recipientName })
      if (res?.status === 'cancelled') return { paid: false, cancelled: true, invoice }
      if (res?.status === 'paid') {
        return { paid: true, method: res.kind || walletStatus.kind || 'wallet', invoice }
      }
      if (res?.status === 'uncertain') {
        console.warn('[zap] wallet payment uncertain', res?.error)
        return { paid: false, uncertain: true, invoice }
      }
      // 'unsettled' — wallet definitively wasn't charged; manual
      // invoice below is safe.
      console.warn('[zap] wallet payment failed', res?.error)
    } catch (e) {
      // NO_WALLET / WALLET_UNRESPONSIVE / sign-in gates — nothing was
      // sent, so the manual invoice fallback is safe.
      console.warn('[zap] wallet payment not attempted', e)
    }
  } else if (typeof window !== 'undefined' && window.webln) {
    try {
      onStatus?.('Opening wallet…')
      // enable() is bounded — a wedged extension pipe otherwise pins the
      // modal on "Opening wallet…" forever. The payment call itself is
      // deliberately NOT timed out: abandoning an in-flight sendPayment
      // and showing the manual invoice invites a double-spend.
      await promiseWithTimeout(
        Promise.resolve(window.webln.enable()),
        15000,
        'Wallet extension didn\'t respond',
      )
      await window.webln.sendPayment(invoice)
      return { paid: true, method: 'webln', invoice }
    } catch (e) {
      console.warn('[zap] WebLN payment failed', e)
      // A clean decline (user hit Reject, no balance, bad route) means
      // the extension never sent the payment — manual invoice is safe.
      // Anything else is ambiguous: confirm settlement via LUD-21 when
      // we can, and refuse to re-surface the invoice when we can't.
      //
      // ⚠️ THE SECOND ALTERNATIVE IS THE NIP-47 CODES, AND IT IS NOT
      // DECORATION HERE EITHER. This is a hand-copy of the widget's
      // `utils.js#isCleanPaymentDecline`, kept because the site cannot import
      // from `login-widget/src`; it drifted the moment those codes were added
      // there. An extension backed by a hub that speaks NIP-47 surfaces
      // `FAILURE_REASON_NO_ROUTE` verbatim, and the prose patterns look for
      // `no route` with a space — so a provably-clean refusal read as
      // ambiguous and cost the user the manual invoice. The list is
      // deliberately the same three and no more: TIMEOUT and ERROR say nothing
      // about whether an HTLC survived. **The two copies must move together.**
      const msg = String(e?.message || e || '')
      const cleanDecline =
        /rejected|denied|declined|insufficient|not enough|no funds|balance too low|expired|no route|unable to find route|route not found/i.test(msg) ||
        /FAILURE_REASON_(NO_ROUTE|INSUFFICIENT_BALANCE|INCORRECT_PAYMENT_DETAILS)/i.test(msg)
      if (!cleanDecline) {
        const settled = await confirmZapSettled(verify)
        if (settled === 'settled') return { paid: true, method: 'webln', invoice }
        if (settled !== 'unsettled') return { paid: false, uncertain: true, invoice }
      }
    }
  }
  return { paid: false, invoice }
}

// Minimal LUD-21 settlement check for the raw-WebLN zap branch (the
// widget-facade branch gets this inside payInvoiceVerified). A few short,
// bounded polls; returns 'settled' | 'unsettled' | 'unknown'. Never throws.
async function confirmZapSettled(verifyUrl, { attempts = 3, intervalMs = 1500 } = {}) {
  if (typeof verifyUrl !== 'string' || !verifyUrl.startsWith('https://')) return 'unknown'
  let sawResponse = false
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await promiseWithTimeout(fetch(verifyUrl), 6000, 'verify timeout')
      if (res.ok) {
        sawResponse = true
        const data = await res.json().catch(() => null)
        if (data && data.settled) return 'settled'
      }
    } catch { /* network blip — try again */ }
    if (i < attempts - 1) await new Promise(r => setTimeout(r, intervalMs))
  }
  return sawResponse ? 'unsettled' : 'unknown'
}

// Bounded LNURL fetch with one automatic retry on a short backoff.
// Returns the ok Response, or null when both attempts failed. LNURL
// providers behind CDNs intermittently fail browser requests
// (challenge/5xx without CORS surfaces as a hard fetch error) while
// healthy for server-side callers — the 2026-07-17 getalby wobble.
async function fetchLnurlWithRetry(url) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await promiseWithTimeout(fetch(url), 10000, 'LNURL request timed out').catch(() => null)
    if (res && res.ok) return res
    if (attempt === 0) await new Promise(r => setTimeout(r, 1200))
  }
  return null
}

// Race a promise against a deadline. The underlying call is abandoned,
// not cancelled (window.nostr / window.webln expose no abort handle), so
// only use this on calls that are safe to walk away from — permission
// prompts and enables, never payments.
function promiseWithTimeout(promise, ms, message) {
  let timer
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms) }),
  ]).finally(() => clearTimeout(timer))
}

// ── Toast ────────────────────────────────────────────────────────────
/* An error the site did not expect carries a low-profile "Report this"
   (bug-link.js, 2026-11-29) and stays up longer, held while the link is
   pointed at or focused. */
function showToast(text, isError = false) {
  const t = document.createElement('div')
  t.className = 'lb-toast' + (isError ? ' is-error' : '')
  t.textContent = text
  let timer = null
  const hide = () => {
    clearTimeout(timer)
    t.classList.remove('show')
    setTimeout(() => t.remove(), 350)
  }
  const report = isError ? reportButton(text, 'Boost note menu') : null
  if (report) {
    t.append(' ', report)
    report.addEventListener('click', hide)
    report.addEventListener('pointerenter', () => clearTimeout(timer))
    report.addEventListener('focus', () => clearTimeout(timer))
    report.addEventListener('pointerleave', () => { clearTimeout(timer); timer = setTimeout(hide, 2000) })
  }
  document.body.appendChild(t)
  requestAnimationFrame(() => t.classList.add('show'))
  timer = setTimeout(hide, report ? 6000 : 3000)
}

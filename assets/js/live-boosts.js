/* Live boosts: a boost shows on the page the moment it reaches OnlyBoosts'
 * own relay, instead of when the collector next indexes it (about two
 * minutes). Reed, 2026-12-14: "anything that just hit our relay ... you can
 * surface that right away."
 *
 * ONE RELAY, AND IT IS OURS. wss://relay.onlyboosts.social (OB-back's strfry)
 * holds every indexed boost and, since 2026-12-13, everything the site and our
 * bots publish, sent there first. Nothing here asks any other relay.
 *
 * WHAT IS LIVE AND WHAT IS NOT. Only the lists of boosts: the Boosts feed and
 * the #boosts section on /show, /episode and /booster. Every figure, count,
 * chart and rank still comes from the index and moves when the collector says
 * so. A live card is a card in a list and nothing else.
 *
 * ⚠️ THE RELAY HOLDS NOTES THE INDEX HIDES, so the index decides what a live
 * card may show. Measured 2026-12-14 on Chad and Reed's Podcast over a week:
 * the relay held 53 boost notes and the index 18, the other 35 being relay
 * bots' copies (candr-boost, Boostr_Bot) of boosts whose own note the index
 * keeps. The collector's duplicate filter (`dedupe.py`) may drop a note ONLY
 * when it is signed by one of RELAY_PUBLISHER_KEYS below; every other note is
 * the payment's own and is never the droppable side. So:
 *
 *   - Every note is first looked up in the index by its id
 *     (`/api/v1/boosts?id=`). Found: that row is the card, complete.
 *   - Not found and signed by a relay bot: nothing is shown until the index
 *     has it. A copy the filter drops never appears.
 *   - Not found and signed by anyone else (a member's boost from this site,
 *     the site's own bot, the Radio app, an app that publishes here): it shows
 *     at once, read off the note itself, and is replaced by the index's row when
 *     that arrives. A note the index never takes is taken off the page once the
 *     last check says so (CONFIRM_AFTER_MS).
 *
 * ⚠️ A CARD READ OFF THE NOTE IS NOT THE INDEX'S CARD, and it is never
 * presented as more than it is. Its figure is the note's own `amount` tag
 * (millisats, at most the 5,000,000-sat cap) or no figure; it names an app only
 * for our own two (OWN_CLIENTS); its show and episode come from the index's
 * catalogue when the index knows them, and for a song boost naming two shows it
 * may pick the other one until the index's row replaces it. A boost during a
 * song inside an episode names the song at once, never what each side got.
 * Anyone can write a boost-shaped note to the relay, so such a card can come
 * from anyone; the checks below and the expiry bound it.
 *
 * Browser-only: it opens a WebSocket and reads `document`. Each page keeps one
 * subscription, closed while the page or its list is hidden (OB-back's ask: the
 * relay's VPS has one core).
 */
import { verifyEvent, nip19 } from '/assets/widgets/nostr-tools.js?v=ob-v551'

export const LIVE_RELAY = 'wss://relay.onlyboosts.social'

/* ⚠️ THE COLLECTOR'S DROPPABLE KEYS, RESTATED. `dedupe.py`'s RELAY_PUBLISHERS
 * names client slugs; `clients.py`'s PUBLISHER_PUBKEYS maps each to its one key.
 * These are the keys of those seven slugs. A bot added there must be added here,
 * or its copies show live and vanish when the index drops them;
 * `scripts/test-live-boosts.mjs` reads both Python files and fails until the
 * two agree. */
export const RELAY_PUBLISHER_KEYS = new Set([
  'f3bd42a91af5f3f1c40ca45ad2269464ab79996b32da78e8ed2ab91111b08e65', // chadf-boostbot
  'c330881e28768381dd8bdfd274341dca0c5882c29b8642ea4bc82f7563264592', // localbitcoiners
  'adab4ccd313996520304a5b1ec6c4076bc271bc6a3236702321c5811009d0649', // boostr-bot
  'ffff6a7af32ea2239cb71548f476eec0dd9ae56673abda536bef5c241276fc3e', // msp-2-0
  '978bbd44d918cc998c21f63150171046ae1173bbea1b7d1c6500d82b1063ed36', // candr-boost
  '48b9a2a96255f6b253f2fedffbeeaac1bdce5051daa546b198f800cb5535e80e', // boostafterboost
  'f051ceb67c01d65e6d6168f9bb4d76222c4450e85757c93931ad2bc316cbc1cb', // libre-relay-bot
])

/** How far back a page asks, when it opens and on every reconnect. A page
 *  served from the edge's cache can be a few minutes behind the index, and a
 *  note can be signed a while before it is published; this covers both and
 *  goes no further. What the list already holds is skipped (`known`). */
export const LIVE_LOOKBACK_SECS = 10 * 60
/** Live cards one list takes before it stops adding (a burst, or a flood). */
export const MAX_LIVE = 50
/** When each index lookup runs, in ms after the note arrived. The first is
 *  immediate; the site's own boosts reach the index at the edge within a few
 *  seconds (the edge ingest), everything else with the collector's next run,
 *  about every two minutes. After the last, a note the index definitively
 *  does not hold is taken off the page. */
export const CONFIRM_AFTER_MS = [0, 3000, 8000, 20000, 45000, 100000, 180000, 300000, 480000]
/** The boost cap, restated from `MAX_AMOUNT_MSAT` (functions/api/sign-boost.js). */
const MAX_SATS = 5_000_000
const FUTURE_SKEW_SECS = 300
const BOOST_T = new Set(['boost', 'boostagram', 'value4value'])
// Fountain's boost note carries no amount and no boost tag: its signal is the
// zap receipt it quotes in its text (`nostr:nevent1…`), the collector's third
// test (classify.py). A `q` tag is the same quote in tag form.
const QUOTE_IN_TEXT = /nostr:(?:nevent1|note1)[02-9ac-hj-np-z]{20,}/i
const HEX64 = /^[0-9a-f]{64}$/
/* Our own two apps' `client` tags and the id the index derives from each
 * (clients.py reads the same tag). Only these: any other app's chip waits for
 * the index, which also weighs the note's links and its signer. Measured
 * 2026-12-14 on a real note of each, read off the note and then from the
 * index: everything else on the card was the same. */
const OWN_CLIENTS = new Map([['onlyboosts.social', 'onlyboosts'], ['OnlyBoosts Radio', 'onlyboosts-radio']])

const tagValue = (tags, name) => {
  for (const t of tags) if (Array.isArray(t) && t[0] === name && typeof t[1] === 'string') return t[1]
  return null
}
const iValue = (tags, prefix) => {
  for (const t of tags) {
    if (Array.isArray(t) && t[0] === 'i' && typeof t[1] === 'string' && t[1].startsWith(prefix)) {
      const v = t[1].slice(prefix.length)
      if (v) return v
    }
  }
  return null
}

/**
 * A relay event → a boost record in the published shape (`/api/v1/boosts`),
 * or null when it is not a boost. The same gate the relay applies, re-checked
 * here: kind 1, a podcast `i` tag, and a boost signal (an `amount` tag, a boost
 * `t` tag, or a quoted event, in a `q` tag or in the text as Fountain writes it). A bug report has no podcast `i` tag and stops
 * at the first check. `npub` is filled by the caller that has nip19.
 */
export function recordFromEvent(ev) {
  if (!ev || ev.kind !== 1 || typeof ev.id !== 'string' || !HEX64.test(ev.id)) return null
  if (typeof ev.pubkey !== 'string' || !HEX64.test(ev.pubkey)) return null
  if (!Number.isSafeInteger(ev.created_at) || !Array.isArray(ev.tags)) return null
  const tags = ev.tags
  const podcastGuid = iValue(tags, 'podcast:guid:')
  if (!podcastGuid) return null
  const amountRaw = tagValue(tags, 'amount')
  const msats = amountRaw && /^[0-9]{1,16}$/.test(amountRaw) ? Number(amountRaw) : 0
  const boostT = tags.some((t) => Array.isArray(t) && t[0] === 't' && BOOST_T.has(String(t[1]).toLowerCase()))
  const quotes = tags.some((t) => Array.isArray(t) && t[0] === 'q' && typeof t[1] === 'string')
    || (typeof ev.content === 'string' && QUOTE_IN_TEXT.test(ev.content))
  if (!(msats > 0 || boostT || quotes)) return null
  const sats = Math.floor(msats / 1000)
  // Every show the note names: a song boost names the song's feed and the
  // host's, and the episode lookup says which one the item belongs to.
  const guids = []
  for (const t of tags) {
    if (Array.isArray(t) && t[0] === 'i' && typeof t[1] === 'string' && t[1].startsWith('podcast:guid:') && t[1].length > 13) guids.push(t[1].slice(13))
  }
  // A boost made during a song inside an episode names two items, the host's
  // first and the song's last (externalBoostagram.js; BMB's notes the same).
  // Only that pair: the index credits a note naming exactly two distinct items.
  const items = []
  for (const t of tags) {
    if (Array.isArray(t) && t[0] === 'i' && typeof t[1] === 'string' && t[1].startsWith('podcast:item:guid:') && t[1].length > 18) items.push(t[1].slice(18))
  }
  const during = items.length === 2 && items[0] !== items[1] && guids.length >= 2 && guids[guids.length - 1] !== guids[0]
    ? { guid: guids[guids.length - 1], item: items[1], line: songLineOf(ev.content) }
    : null
  return {
    id: ev.id,
    ts: ev.created_at,
    sats: sats > 0 && sats <= MAX_SATS ? sats : null,
    src: 'live',
    msg: typeof ev.content === 'string' ? ev.content : '',
    client: tagValue(tags, 'client'),
    client_app: OWN_CLIENTS.has(tagValue(tags, 'client')) ? { id: OWN_CLIENTS.get(tagValue(tags, 'client')) } : null,
    booster: { pk: ev.pubkey, npub: null, name: null, pic: null },
    podcast: { guid: podcastGuid, title: null, img: null, art2: null, feed: null },
    guids,
    episode: { guid: iValue(tags, 'podcast:item:guid:'), title: null, img: null, date: null, num: null, url: null },
    during,
    live: true,
  }
}

/** The note's own `🎵 <song> - <artist>` line, split at the last " - " (a
 *  title has dashes more often than an artist's name), or null. */
export function songLineOf(content) {
  if (typeof content !== 'string') return null
  const line = content.split('\n').find((l) => l.startsWith('🎵 '))
  const text = line ? line.slice(2).trim() : ''
  if (!text) return null
  const cut = text.lastIndexOf(' - ')
  return cut > 0 ? { title: text.slice(0, cut).trim(), artist: text.slice(cut + 3).trim() || null } : { title: text, artist: null }
}

/** Where a card with `ts` goes in a newest-first list of timestamps: before
 *  the first one older than it (after any of the same second), or at the end.
 *  Both lists place a live card with this, because cards arrive in the order
 *  their lookups finish, not in time order. */
export function timeSlot(tsList, ts) {
  const i = tsList.findIndex((t) => Number(t) < ts)
  return i < 0 ? tsList.length : i
}

/** The show and episode a raw record names, from the index's catalogue: the
 *  episode endpoint carries both; a show-level boost, or an episode the index
 *  has not seen, falls back to the show. Best effort: a miss leaves nulls,
 *  which every card already renders. Both answers are edge-cached. */
export async function enrichRecord(rec, fetchImpl) {
  const get = async (url) => {
    try {
      const resp = await fetchImpl(url, { credentials: 'omit' })
      if (!resp.ok) return null
      return await resp.json()
    } catch { return null }
  }
  let show = null
  if (rec.episode.guid) {
    const body = await get(`/api/v1/episodes/${encodeURIComponent(rec.episode.guid)}?limit=1`)
    const ep = body?.episode
    // Only an episode of a show the note itself names: an item guid is unique
    // only inside its feed. The show it belongs to becomes the card's show.
    const named = rec.guids && rec.guids.length ? rec.guids : [rec.podcast.guid]
    if (ep && typeof ep === 'object' && ep.show && named.includes(ep.show.guid)) {
      for (const k of ['title', 'img', 'url']) if (typeof ep[k] === 'string') rec.episode[k] = ep[k]
      for (const k of ['date', 'num']) if (Number.isFinite(Number(ep[k])) && ep[k] != null) rec.episode[k] = Number(ep[k])
      rec.podcast.guid = ep.show.guid
      show = ep.show
    }
  }
  if (!show) {
    const body = await get(`/api/v1/podcasts/${encodeURIComponent(rec.podcast.guid)}?boosts=0`)
    show = body?.show && body.show.guid === rec.podcast.guid ? body.show : null
  }
  if (show) for (const k of ['title', 'img', 'art2', 'feed']) if (typeof show[k] === 'string') rec.podcast[k] = show[k]
  // ⚠️ THE SONG IS NAMED AT ONCE, THE SATS WAIT FOR THE INDEX. A card on the
  // host's episode reads "During <song> by <artist>" straight away, from the
  // index's catalogue when it knows the song and from the note's 🎵 line when
  // it does not (Reed 2026-12-29: a live card naming no song looked broken).
  // No pct and no sats: what each side got is the index's to say, and its row
  // replaces this card. Only when the card's episode is the host's, the first
  // item the note names; otherwise "During" would be said of the wrong side.
  // A song the catalogue does not know has no page yet, so it is named, not linked.
  const d = rec.during
  if (d && rec.episode.guid && rec.podcast.guid !== d.guid) {
    const body = await get(`/api/v1/episodes/${encodeURIComponent(d.item)}?limit=1`)
    const ep = body?.episode
    const known = ep && typeof ep === 'object' && ep.show && ep.show.guid === d.guid && typeof ep.title === 'string' && ep.title
    const title = known ? ep.title : d.line?.title || null
    const author = known ? (typeof ep.show.author === 'string' ? ep.show.author : null) : d.line?.artist || null
    if (title) {
      rec.credit = {
        role: 'host', pct: null, sats: null,
        other: { guid: d.guid, item: known ? d.item : null, sats: null, title, show: known && typeof ep.show.title === 'string' ? ep.show.title : null, author },
      }
    }
  }
  return rec
}

/** The index's row for one note, or null for a definite miss; throws when the
 *  index could not be asked (that is never read as a miss). The `n` parameter
 *  is the attempt number: the endpoint ignores it, and it keeps each attempt
 *  out of the edge's cached answer to the one before. */
export async function lookupIndexed(id, n, fetchImpl) {
  const resp = await fetchImpl(`/api/v1/boosts?id=${id}&n=${n}`, { credentials: 'omit' })
  if (!resp.ok) throw new Error(`index ${resp.status}`)
  const body = await resp.json()
  if (!Array.isArray(body?.boosts)) throw new Error('index: no list')
  const row = body.boosts.find((b) => b && b.id === id)
  return row || null
}

/**
 * Watch the relay for one list. Returns { recheck, stop }.
 *
 * @param {object}   opts
 * @param {object}   [opts.filter]   extra REQ fields: `#i` for a show or an
 *   episode, `authors` for a booster. kinds and since are this module's.
 * @param {number}   opts.since      seconds; nothing older is shown
 * @param {Function} [opts.accept]   (record) => boolean, the list's own scope
 *   (the Follows feed's follow set)
 * @param {Function} [opts.isActive] () => boolean: the list is on screen
 * @param {Function} [opts.known]    (id) => boolean: the list already holds
 *   this note, so nothing is asked about it
 * @param {Function} opts.onAdd      (record, { confirmed }) — a new card
 * @param {Function} [opts.onConfirm] (record) — the index's row for a card
 *   added unconfirmed; replace it
 * @param {Function} [opts.onExpire] (id) — a card added unconfirmed that the
 *   index never took; remove it
 * @param {object}   [opts.deps]     injected for tests: WebSocket, fetch,
 *   verify, npubEncode, now (seconds), setTimeout, clearTimeout, document
 */
export function watchLiveBoosts({
  filter = {}, since, accept = () => true, isActive = () => true, known = () => false,
  onAdd, onConfirm = () => {}, onExpire = () => {}, deps = {},
}) {
  const WS = deps.WebSocket || globalThis.WebSocket
  const fetchImpl = deps.fetch || ((...a) => globalThis.fetch(...a))
  const verify = deps.verify || verifyEvent
  const npubEncode = deps.npubEncode || ((pk) => nip19.npubEncode(pk))
  const nowSecs = deps.now || (() => Math.floor(Date.now() / 1000))
  const setT = deps.setTimeout || ((f, ms) => setTimeout(f, ms))
  const clearT = deps.clearTimeout || ((t) => clearTimeout(t))
  const doc = deps.document || (typeof document !== 'undefined' ? document : null)
  const confirmAfter = deps.confirmAfterMs || CONFIRM_AFTER_MS

  const floor = Number.isFinite(since) ? Math.floor(since) : nowSecs() - LIVE_LOOKBACK_SECS
  const seen = new Set()
  const timers = new Set()
  let added = 0
  let ws = null
  let stopped = false
  let backoff = 0
  let reconnectTimer = null
  const subId = 'live-' + Math.random().toString(36).slice(2, 10)

  const later = (fn, ms) => {
    const t = setT(() => { timers.delete(t); if (!stopped) fn() }, ms)
    timers.add(t)
    return t
  }

  function wanted() {
    if (stopped) return false
    if (doc && doc.visibilityState === 'hidden') return false
    try { return !!isActive() } catch { return false }
  }

  function connect() {
    if (ws || !WS) return
    let sock
    try { sock = new WS(LIVE_RELAY) } catch { scheduleReconnect(); return }
    ws = sock
    sock.onopen = () => {
      // ⚠️ THE LOOKBACK, NEVER THE NEWEST NOTE SEEN. A note can be signed well
      // before it is published (the boost modal signs before it pays), and a
      // relay applies `since` to live notes too, so resuming from the newest
      // note would lose one signed earlier. The id set drops what comes twice.
      const from = Math.max(floor, nowSecs() - LIVE_LOOKBACK_SECS)
      try { sock.send(JSON.stringify(['REQ', subId, { ...filter, kinds: [1], since: from, limit: MAX_LIVE }])) } catch {}
    }
    sock.onmessage = (m) => {
      let msg
      try { msg = JSON.parse(m.data) } catch { return }
      if (!Array.isArray(msg) || msg[1] !== subId) return
      if (msg[0] === 'EVENT') { backoff = 0; handle(msg[2]) }
      else if (msg[0] === 'EOSE') backoff = 0
      // A relay that CLOSES the subscription refused the filter itself; asking
      // again would be refused again.
      else if (msg[0] === 'CLOSED') { stopped = true; drop() }
    }
    sock.onclose = () => {
      if (ws === sock) ws = null
      if (wanted()) scheduleReconnect()
    }
    sock.onerror = () => {}
  }

  function drop() {
    const sock = ws
    ws = null
    if (!sock) return
    try { sock.send(JSON.stringify(['CLOSE', subId])) } catch {}
    try { sock.close() } catch {}
  }

  function scheduleReconnect() {
    if (reconnectTimer || stopped) return
    backoff = Math.min(60000, backoff ? backoff * 2 : 2000)
    reconnectTimer = later(() => { reconnectTimer = null; recheck() }, backoff)
  }

  function handle(ev) {
    // A list that has gone (a Follows re-render, a hidden panel) lets go of
    // its socket here rather than at the next activation.
    if (!wanted()) { drop(); return }
    if (!ev || typeof ev.id !== 'string' || seen.has(ev.id)) return
    if (!Number.isSafeInteger(ev.created_at) || ev.created_at < floor || ev.created_at > nowSecs() + FUTURE_SKEW_SECS) return
    let ok = false
    try { ok = verify(ev) } catch { ok = false }
    // Seen only once it is genuine: a forged copy must not shadow the real note.
    if (!ok) return
    seen.add(ev.id)
    const rec = recordFromEvent(ev)
    if (!rec) return
    try { rec.booster.npub = npubEncode(rec.booster.pk) } catch {}
    let take = false
    try { take = accept(rec) && !known(rec.id) } catch { take = false }
    if (!take) return
    track(rec, RELAY_PUBLISHER_KEYS.has(ev.pubkey))
  }

  function add(rec, confirmed) {
    if (stopped || added >= MAX_LIVE) return false
    added++
    try { onAdd(rec, { confirmed }) } catch (e) { console.warn('[live] add failed', e) }
    return true
  }

  /* The index decides, as the head of this file says. `shown` is whether the
   * page has a card for this note; `asked` whether the last lookup got an
   * answer, since only a definite miss may take a card off the page. */
  async function track(rec, relayBot) {
    let shown = false
    let attempt = 0
    const step = async () => {
      let row = null
      let answered = true
      try { row = await lookupIndexed(rec.id, attempt, fetchImpl) } catch { answered = false }
      if (stopped) return
      if (row) {
        if (shown) { try { onConfirm(row) } catch (e) { console.warn('[live] confirm failed', e) } }
        else add(row, true)
        return
      }
      if (attempt === 0 && !relayBot) {
        await enrichRecord(rec, fetchImpl)
        if (stopped) return
        shown = add(rec, false)
      }
      attempt++
      if (attempt < confirmAfter.length) {
        later(step, Math.max(0, confirmAfter[attempt] - confirmAfter[attempt - 1]))
      } else if (shown && answered) {
        try { onExpire(rec.id) } catch (e) { console.warn('[live] expire failed', e) }
      }
    }
    await step()
  }

  function recheck() {
    if (wanted()) connect()
    else drop()
  }

  function stop() {
    stopped = true
    drop()
    for (const t of timers) clearT(t)
    timers.clear()
    if (doc) doc.removeEventListener?.('visibilitychange', recheck)
  }

  if (doc) doc.addEventListener?.('visibilitychange', recheck)
  recheck()
  return { recheck, stop }
}

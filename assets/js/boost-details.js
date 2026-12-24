/**
 * boost-details.js — Boost Details, from a boost's ⋮ menu (Reed, 2026-12-23).
 *
 * Reed: "a little info modal ... the technical details of the Boost note
 * itself, so you can see things like the timestamp and if we got the intended
 * amount wrong", with Helipad's Boost Info as the model. Helipad reads the
 * payment's own record; a Nostr boost's is the note, so this shows what the
 * index read off it: the exact time, the amount and WHERE it came from (the
 * note's amount tag, a zap receipt, or nothing), the app, the booster, the
 * show and episode with their guids, the event id and nevent, and the note's
 * text exactly as written (the cards read it down to the message).
 *
 * The record is `/api/v1/boosts?id=<event id>`, one row, the shape every
 * boost surface reads. A boost the index does not hold says so and shows the
 * little the card knew. Opened from boost-actions.js (the boost cards) and
 * episode-card-actions.js (the rows in an episode's drawer).
 *
 * Browser-only (the dialog, fetch, the reader's own time zone).
 */
import { htmlEscape as esc } from '/assets/js/nostr-text.js?v=ob-v518'
import { showPageHref, episodePageHref } from '/assets/js/show-link.js?v=ob-v518'
import { boosterPageHref } from '/assets/js/booster-link.js?v=ob-v518'
import { clientLabel } from '/assets/js/client-label.js?v=ob-v518'
import { copyText, showToast } from '/assets/js/copy-npub.js?v=ob-v518'

/* Where the figure came from, in the record's own `src` words. */
export const AMOUNT_SOURCE = {
  amount_tag: 'Read from the note’s amount tag.',
  zap_receipt: 'Read from the zap receipt the note quotes.',
  t_tag: 'The note has no amount tag or receipt; it counts as a boost by its topic tags.',
  none: 'No amount was found on the note.',
}

/** The reader's local time, and UTC, for a unix-seconds stamp. */
export function whenText(ts, { locale, timeZone } = {}) {
  if (!Number.isFinite(ts) || ts <= 0) return null
  const d = new Date(ts * 1000)
  let local = ''
  try {
    local = d.toLocaleString(locale, { dateStyle: 'full', timeStyle: 'long', ...(timeZone ? { timeZone } : {}) })
  } catch { local = d.toString() }
  return { local, utc: d.toISOString().replace('.000Z', 'Z'), unix: String(ts) }
}

const row = (label, valueHtml) => valueHtml
  ? `<div class="ob-details-row"><dt>${esc(label)}</dt><dd>${valueHtml}</dd></div>`
  : ''
const mono = (s) => `<code class="ob-details-mono">${esc(s)}</code>`
const link = (href, text) => href ? `<a href="${esc(href)}">${esc(text)}</a>` : esc(text)

/**
 * The dialog's body for a record (or null when the index has none). Pure:
 * no DOM, no clock beyond formatting the stamp it is given.
 */
export function boostDetailsHtml(rec, { eventId = '', ts = 0, locale, timeZone } = {}) {
  if (!rec) {
    const when = whenText(ts, { locale, timeZone })
    return `<p class="ob-details-note">This boost is not in the OnlyBoosts index, so only what the card shows is known.</p>` +
      `<dl class="ob-details-list">` +
      row('Time', when ? `${esc(when.local)}<br>${mono(when.utc)}` : '') +
      row('Event ID', eventId ? mono(eventId) : '') +
      `</dl>`
  }
  const when = whenText(Number(rec.ts), { locale, timeZone })
  const sats = Number.isFinite(rec.sats) ? `${rec.sats.toLocaleString('en-US')} sats` : 'Unknown'
  const src = AMOUNT_SOURCE[rec.src] || AMOUNT_SOURCE.none
  const appSlug = rec.client_app?.id || null
  const via = rec.client_app?.via || null
  const app = appSlug ? clientLabel(appSlug) + (via ? ` (via ${clientLabel(via)})` : '') : null
  const b = rec.booster || {}
  const bName = b.name || (b.npub ? b.npub.slice(0, 12) + '…' : '')
  const bHref = b.npub ? boosterPageHref(b.npub, b.pk) : null
  const show = rec.podcast || {}
  const ep = rec.episode || {}
  const showHref = show.guid ? showPageHref(show.guid) : null
  const epHref = ep.guid ? episodePageHref(ep.guid, ep.title, show.guid || null) : null
  /* A boost during a song is credited to both sides (boost_credits): the
   * record's `credit` is this listing's side, 'track' or 'host', and `other`
   * the rest. */
  const credit = rec.credit && rec.credit.role ? rec.credit : null
  const songSats = credit ? (credit.role === 'track' ? credit.sats : credit.other?.sats) : null
  const hostSats = credit ? (credit.role === 'track' ? credit.other?.sats : credit.sats) : null
  const split = credit && Number.isFinite(songSats) && Number.isFinite(hostSats)
    ? `${songSats.toLocaleString('en-US')} sats to the song${Number.isFinite(credit.pct) ? ` (${credit.pct}%)` : ''}, ${hostSats.toLocaleString('en-US')} sats to the show`
    : ''
  const id = rec.id || eventId
  return `<dl class="ob-details-list">` +
    row('Time', when ? `${esc(when.local)}<br>${mono(when.utc)} · ${mono(when.unix)}` : '') +
    row('Amount', `<strong>${esc(sats)}</strong><br><span class="ob-details-sub">${esc(src)}</span>`) +
    row('App', app ? esc(app) + (rec.client ? `<br><span class="ob-details-sub">client tag: ${mono(rec.client)}</span>` : '') : (rec.client ? mono(rec.client) : 'Not named')) +
    row('Booster', bName ? `${link(bHref, bName)}${b.npub ? `<br>${mono(b.npub)}` : ''}` : '') +
    row(show.title ? 'Show' : 'Show guid', show.guid ? `${show.title ? link(showHref, show.title) + '<br>' : ''}${mono(show.guid)}` : '') +
    row(ep.title ? 'Episode' : 'Episode guid', ep.guid ? `${ep.title ? link(epHref, ep.title) + '<br>' : ''}${mono(ep.guid)}` : '') +
    row('During a song', split ? esc(split) : '') +
    row('Event ID', id ? mono(id) : '') +
    `</dl>` +
    (typeof rec.msg === 'string' && rec.msg.trim()
      ? `<details class="ob-details-raw"><summary>The note as written</summary><pre>${esc(rec.msg)}</pre></details>`
      : '')
}

async function fetchRecord(eventId) {
  const res = await fetch(`/api/v1/boosts?id=${encodeURIComponent(eventId)}`, { headers: { Accept: 'application/json' } })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const j = await res.json()
  return Array.isArray(j?.boosts) && j.boosts[0] && j.boosts[0].id === eventId ? j.boosts[0] : null
}

async function neventOf(id, author) {
  try {
    const { nip19 } = await import('/assets/widgets/nostr-tools.js?v=ob-v518')
    return nip19.neventEncode({ id, author: author || undefined })
  } catch { return '' }
}

/**
 * Open the dialog for one boost. `pubkey` and `ts` are the card's own, shown
 * when the index has no record.
 */
export async function openBoostDetails(eventId, { pubkey = '', ts = 0 } = {}) {
  if (!eventId || typeof document === 'undefined') return
  const dlg = document.createElement('dialog')
  dlg.className = 'ob-details'
  dlg.setAttribute('aria-labelledby', 'ob-details-title')
  dlg.innerHTML =
    `<div class="ob-details-head"><h2 id="ob-details-title">Boost Details</h2>` +
    `<button type="button" class="ob-details-close" aria-label="Close">✕</button></div>` +
    `<div class="ob-details-body"><p class="ob-details-note">Loading…</p></div>` +
    `<div class="ob-details-foot">` +
      `<button type="button" class="ob-details-btn" data-copy="id">Copy event ID</button>` +
      `<button type="button" class="ob-details-btn" data-copy="nevent">Copy nevent</button>` +
    `</div>`
  document.body.appendChild(dlg)
  const close = () => { try { dlg.close() } catch {} dlg.remove() }
  dlg.addEventListener('close', () => dlg.remove())
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) { close(); return } // the backdrop
    if (e.target.closest('.ob-details-close')) { close(); return }
    const copy = e.target.closest('[data-copy]')?.dataset.copy
    if (copy === 'id') copyText(eventId).then((ok) => showToast(ok ? 'Event ID copied' : 'Copy failed: clipboard blocked', !ok))
    if (copy === 'nevent') {
      neventOf(eventId, pubkey).then((n) => (n ? copyText(n) : false))
        .then((ok) => showToast(ok ? 'nevent copied' : 'Copy failed', !ok))
    }
  })
  try { dlg.showModal() } catch { dlg.setAttribute('open', '') }
  const body = dlg.querySelector('.ob-details-body')
  let rec = null
  try { rec = await fetchRecord(eventId) } catch (err) {
    console.warn('[boost-details] record failed', err)
    if (body) body.innerHTML = `<p class="ob-details-note">The details could not be loaded just now. Close this and try again.</p>`
    return
  }
  if (body) body.innerHTML = boostDetailsHtml(rec, { eventId, ts })
}

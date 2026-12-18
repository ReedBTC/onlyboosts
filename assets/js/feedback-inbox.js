/* /feedback-inbox: the owner's reading room (docs/feedback.md).
 *
 * Asks the widget for a signed read of /api/feedback (`LBLogin.readFeedback`)
 * and draws what comes back: the upcoming calls, the times offered for one
 * (editable here, saved with `LBLogin.saveFeedbackSlots`), a tally per
 * question, then every entry, newest first. Times are drawn in the reader's
 * own zone, named. The endpoint answers only a key in FEEDBACK_READERS; anyone else
 * gets the page's one line. Everything drawn is escaped, and the only links
 * are a member's /booster page and a voice note checked by isSafeUrl.
 */
import { FEEDBACK_QUESTIONS, questionById, optionLabel } from './feedback-questions.js?v=ob-v470'
import { npubEncode } from './mention-search.js?v=ob-v470'
import { voiceClipHtml } from './voice-clip.js?v=ob-v470'
import { isSafeUrl } from './nostr-text.js?v=ob-v470'

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;')

const box = document.querySelector('[data-fb-inbox]')
const fmtN = (n) => Number(n || 0).toLocaleString('en-US')
const DATE_FMT = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

function line(text) {
  box.innerHTML = `<p class="fb-status">${esc(text)}</p>`
}

async function widget() {
  if (window.LBLogin) return window.LBLogin
  try { if (window.__lbEnsureWidget) await window.__lbEnsureWidget() } catch { /* answered below */ }
  return window.LBLogin || null
}

/* Per question: how many answered, and each option's count. Options no
 * longer in the list still count, under their bare id. */
export function tally(entries) {
  const out = new Map()
  for (const q of FEEDBACK_QUESTIONS) out.set(q.id, { q, answered: 0, counts: new Map(), texts: [] })
  for (const e of entries) {
    if (e?.type !== 'survey' || !e.answers) continue
    for (const [qid, v] of Object.entries(e.answers)) {
      const t = out.get(qid)
      if (!t) continue
      t.answered++
      if (t.q.type === 'text') { t.texts.push({ text: String(v), pubkey: e.pubkey, ts: e.ts }); continue }
      for (const id of Array.isArray(v) ? v : [v]) t.counts.set(id, (t.counts.get(id) || 0) + 1)
    }
  }
  return out
}

function memberLink(pubkey) {
  const npub = npubEncode(pubkey)
  if (!npub) return '<span>Unknown member</span>'
  return `<a href="/booster/${esc(npub)}">${esc(npub.slice(0, 12) + '…' + npub.slice(-6))}</a>`
}

function when(ts) {
  const n = Number(ts)
  return Number.isFinite(n) ? DATE_FMT.format(new Date(n)) + ' UTC' : ''
}

function tallyHtml(t, surveys) {
  const rows = []
  for (const [qid, s] of t) {
    if (s.q.type === 'text') {
      rows.push(`<section class="fb-tally"><h3>${esc(s.q.prompt)}</h3><p class="fb-tally-n">${fmtN(s.answered)} of ${fmtN(surveys)} answered; the answers are in each entry below.</p></section>`)
      continue
    }
    const ids = [...s.q.options.map((o) => o.id), ...[...s.counts.keys()].filter((id) => !s.q.options.some((o) => o.id === id))]
    const max = Math.max(1, ...s.counts.values())
    const bars = ids.map((id) => {
      const c = s.counts.get(id) || 0
      return `<li><span class="fb-bar-label">${esc(optionLabel(s.q, id))}</span><span class="fb-bar"><span style="width:${Math.round((c / max) * 100)}%"></span></span><span class="fb-bar-n">${fmtN(c)}</span></li>`
    }).join('')
    rows.push(`<section class="fb-tally" data-q="${esc(qid)}"><h3>${esc(s.q.prompt)}</h3><p class="fb-tally-n">${fmtN(s.answered)} of ${fmtN(surveys)} answered</p><ul class="fb-bars">${bars}</ul></section>`)
  }
  return rows.join('')
}

function answersHtml(answers) {
  const items = []
  for (const [qid, v] of Object.entries(answers || {})) {
    const q = questionById(qid)
    const prompt = q ? q.prompt : qid
    const value = q && q.type !== 'text'
      ? (Array.isArray(v) ? v : [v]).map((id) => optionLabel(q, id)).join(', ')
      : String(v)
    items.push(`<div class="fb-answer"><dt>${esc(prompt)}</dt><dd>${esc(value)}</dd></div>`)
  }
  return `<dl class="fb-answers">${items.join('')}</dl>`
}

const KIND_LABEL = { survey: 'Answers', text: 'Written feedback', voice: 'Voice note', call: 'Call booked' }

// ── Calls ─────────────────────────────────────────────────────────────────
const LOCAL_FMT = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
const localTime = (iso) => { const t = Date.parse(iso); return Number.isFinite(t) ? LOCAL_FMT.format(new Date(t)) : '' }
const EMAIL_OK = /^[^\s@<>()"',;:\\]+@[^\s@<>()"',;:\\]+\.[^\s@<>()"',;:\\]{2,}$/
const MODE_LABEL = { video: 'Video call', audio: 'Audio call' }

function mailLink(email) {
  const e = String(email || '')
  return EMAIL_OK.test(e) ? `<a href="mailto:${esc(e)}">${esc(e)}</a>` : esc(e)
}

function callLine(c) {
  return `<p class="fb-call-line"><strong>${esc(localTime(c.start))}</strong>${c.minutes ? `, ${esc(String(c.minutes))} min` : ''} · ${esc(MODE_LABEL[c.mode] || c.mode)} · ${mailLink(c.email)}</p>`
}

function upcomingHtml(entries, now) {
  const calls = entries.filter((e) => e?.type === 'call' && e.call && Date.parse(e.call.start) > now)
    .sort((a, b) => Date.parse(a.call.start) - Date.parse(b.call.start))
  const body = calls.length
    ? calls.map((e) => `<article class="fb-entry fb-entry--call"><header class="fb-entry-head">${memberLink(e.pubkey)}<time>booked ${esc(when(e.ts))}</time></header>${callLine(e.call)}${e.text ? `<p class="fb-entry-text">${esc(e.text)}</p>` : ''}</article>`).join('')
    : '<p class="fb-status">No calls booked.</p>'
  return `<h2 class="fb-inbox-h">Upcoming Calls</h2>${body}`
}

/* The times offered, as the editor holds them until Save. */
const editor = { slots: [], dirty: false, saving: false }

function slotsEditorHtml(now) {
  const rows = editor.slots.map((x, i) => {
    const past = Date.parse(x.start) <= now
    return `<li class="fb-slot${past ? ' is-past' : ''}"><span>${esc(localTime(x.start))}, ${esc(String(x.minutes))} min${x.booked ? ' <strong>· Booked</strong>' : ''}${past ? ' · Past' : ''}</span><button type="button" class="fb-link" data-fb-slot-remove="${i}">Remove</button></li>`
  }).join('')
  return `<h2 class="fb-inbox-h">Times Offered for a Call</h2>
    <section class="fb-tally fb-slots">
      <p class="fb-tally-n">Members see the future times that are not booked, in their own time zone. Times here are in yours.</p>
      ${rows ? `<ul class="fb-slot-list">${rows}</ul>` : '<p class="fb-status">No times offered.</p>'}
      <div class="fb-slot-add">
        <label class="fb-field"><span class="fb-label">Add a time</span><input type="datetime-local" class="fb-input" data-fb-slot-when></label>
        <label class="fb-field"><span class="fb-label">Length</span><select class="fb-input" data-fb-slot-len><option value="15">15 min</option><option value="30" selected>30 min</option><option value="45">45 min</option><option value="60">60 min</option></select></label>
        <button type="button" class="fb-secondary" data-fb-slot-add>Add</button>
      </div>
      <div class="fb-row"><p class="fb-status" data-fb-slot-status role="status">${editor.dirty ? 'Unsaved changes.' : ''}</p><button type="button" class="fb-primary" data-fb-slot-save${editor.dirty ? '' : ' disabled'}>Save Times</button></div>
    </section>`
}

function repaintEditor() {
  const el = box.querySelector('[data-fb-slots]')
  if (el) el.innerHTML = slotsEditorHtml(Date.now())
}

async function onEditorClick(t) {
  if (t.hasAttribute('data-fb-slot-remove')) {
    editor.slots.splice(Number(t.getAttribute('data-fb-slot-remove')), 1)
    editor.dirty = true; repaintEditor(); return true
  }
  if (t.hasAttribute('data-fb-slot-add')) {
    const v = box.querySelector('[data-fb-slot-when]')?.value || ''
    const minutes = Number(box.querySelector('[data-fb-slot-len]')?.value || 30)
    // datetime-local is the reader's own wall clock; Date reads it as local.
    const t0 = v ? new Date(v).getTime() : NaN
    const status = box.querySelector('[data-fb-slot-status]')
    if (!Number.isFinite(t0)) { if (status) status.textContent = 'Pick a date and time first.'; return true }
    if (t0 <= Date.now()) { if (status) status.textContent = 'That time has already passed.'; return true }
    const start = new Date(t0).toISOString()
    if (!editor.slots.some((x) => x.start === start)) editor.slots.push({ start, minutes, booked: false })
    editor.slots.sort((a, b) => (a.start < b.start ? -1 : 1))
    editor.dirty = true; repaintEditor(); return true
  }
  if (t.hasAttribute('data-fb-slot-save')) {
    if (editor.saving) return true
    editor.saving = true
    const status = box.querySelector('[data-fb-slot-status]')
    if (status) status.textContent = 'Saving…'
    try {
      const L = await widget()
      const r = await L.saveFeedbackSlots(editor.slots.map(({ start, minutes }) => ({ start, minutes })))
      editor.slots = Array.isArray(r?.slots) ? r.slots : editor.slots
      editor.dirty = false
      repaintEditor()
      const st = box.querySelector('[data-fb-slot-status]')
      if (st) st.textContent = 'Saved.'
    } catch (e) {
      if (status) status.textContent = (e && e.message) || 'Could not save. Try again.'
    } finally {
      editor.saving = false
    }
    return true
  }
  return false
}

function entryHtml(e) {
  const parts = []
  if (e.type === 'survey') parts.push(answersHtml(e.answers))
  if (e.type === 'voice' && e.voice && isSafeUrl(e.voice.url)) parts.push(`<div class="fb-voice">${voiceClipHtml(e.voice.url)}</div>`)
  if (e.type === 'call' && e.call) parts.push(callLine(e.call))
  if (e.text) parts.push(`<p class="fb-entry-text">${esc(e.text)}</p>`)
  const host = e.host && e.host !== 'onlyboosts.social' ? ` <span class="fb-entry-host">from ${esc(e.host)}</span>` : ''
  return `<article class="fb-entry"><header class="fb-entry-head"><span class="fb-entry-kind">${esc(KIND_LABEL[e.type] || e.type)}</span>${memberLink(e.pubkey)}<time>${esc(when(e.ts))}</time>${host}</header>${parts.join('')}</article>`
}

function paint(data) {
  const entries = Array.isArray(data?.entries) ? data.entries : []
  const now = Date.now()
  editor.slots = Array.isArray(data?.slots) ? data.slots.map((x) => ({ ...x })) : []
  editor.dirty = false
  const surveys = entries.filter((e) => e?.type === 'survey').length
  const members = new Set(entries.map((e) => e?.pubkey)).size
  const head = entries.length
    ? `<p class="fb-inbox-sum">${fmtN(entries.length)} ${entries.length === 1 ? 'entry' : 'entries'} from ${fmtN(members)} ${members === 1 ? 'member' : 'members'}; ${fmtN(surveys)} answered the questions.${data.truncated ? ' Only the newest are shown.' : ''}</p>`
    : '<p class="fb-inbox-sum">No feedback yet.</p>'
  box.innerHTML = head + upcomingHtml(entries, now) +
    `<div data-fb-slots>${slotsEditorHtml(now)}</div>` +
    (surveys ? `<h2 class="fb-inbox-h">The Questions</h2>${tallyHtml(tally(entries), surveys)}` : '') +
    (entries.length ? `<h2 class="fb-inbox-h">Every Entry</h2>${entries.map(entryHtml).join('')}` : '')
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function hasSavedSession() {
  try { return !!localStorage.getItem('lb_nostr_session') } catch { return false }
}

/* The widget once its session is a real signer rather than the stub the page
 * boots with; a read signed by a stub would only throw "still loading". */
async function readyWidget() {
  const L = await widget()
  for (let i = 0; L && i < 75; i++) {
    if (!L.getUser() || !L.isSessionReady || L.isSessionReady()) break
    await sleep(200)
  }
  return L
}

function signedOut() {
  box.innerHTML = '<p class="fb-status">This page is for the site\u2019s owner. <button type="button" class="fb-link" data-fb-login>Log In</button> with the owner\u2019s key to read it.</p>'
}

let loading = 0
async function load() {
  const mine = ++loading
  line('Loading your account…')
  const L = await readyWidget()
  if (mine !== loading) return
  if (!L) { line('The sign-in did not load. Reload the page and try again.'); return }
  if (!L.getUser()) { signedOut(); return }
  line('Reading…')
  try {
    const data = await L.readFeedback()
    if (mine === loading) paint(data)
  } catch (e) {
    if (mine !== loading) return
    line(e && e.status === 403 ? 'This page is for the site\u2019s owner.' : ((e && e.message) || 'Could not read the feedback. Try again.'))
  }
}

if (box) {
  box.addEventListener('click', (e) => {
    if (e.target.closest('[data-fb-login]')) { widget().then((L) => L && L.requestLogin()); return }
    const t = e.target.closest('button')
    if (t) onEditorClick(t)
  })
  // Leaving with unsaved times asks first.
  window.addEventListener('beforeunload', (e) => { if (editor.dirty) { e.preventDefault(); e.returnValue = '' } })
  window.addEventListener('lb:session-change', load)
  if (hasSavedSession() || window.LBLogin) load()
  else signedOut()
}

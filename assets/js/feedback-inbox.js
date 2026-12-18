/* /feedback-inbox: the owner's reading room (docs/feedback.md).
 *
 * Asks the widget for a signed read of /api/feedback (`LBLogin.readFeedback`)
 * and draws what comes back: a tally per question, then every entry, newest
 * first. The endpoint answers only a key in FEEDBACK_READERS; anyone else
 * gets the page's one line. Everything drawn is escaped, and the only links
 * are a member's /booster page and a voice note checked by isSafeUrl.
 */
import { FEEDBACK_QUESTIONS, questionById, optionLabel } from './feedback-questions.js?v=ob-v468'
import { npubEncode } from './mention-search.js?v=ob-v468'
import { voiceClipHtml } from './voice-clip.js?v=ob-v468'
import { isSafeUrl } from './nostr-text.js?v=ob-v468'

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

const KIND_LABEL = { survey: 'Answers', text: 'Written feedback', voice: 'Voice note' }

function entryHtml(e) {
  const parts = []
  if (e.type === 'survey') parts.push(answersHtml(e.answers))
  if (e.type === 'voice' && e.voice && isSafeUrl(e.voice.url)) parts.push(`<div class="fb-voice">${voiceClipHtml(e.voice.url)}</div>`)
  if (e.text) parts.push(`<p class="fb-entry-text">${esc(e.text)}</p>`)
  const host = e.host && e.host !== 'onlyboosts.social' ? ` <span class="fb-entry-host">from ${esc(e.host)}</span>` : ''
  return `<article class="fb-entry"><header class="fb-entry-head"><span class="fb-entry-kind">${esc(KIND_LABEL[e.type] || e.type)}</span>${memberLink(e.pubkey)}<time>${esc(when(e.ts))}</time>${host}</header>${parts.join('')}</article>`
}

function paint(data) {
  const entries = Array.isArray(data?.entries) ? data.entries : []
  if (!entries.length) { line('No feedback yet.'); return }
  const surveys = entries.filter((e) => e?.type === 'survey').length
  const members = new Set(entries.map((e) => e?.pubkey)).size
  const head = `<p class="fb-inbox-sum">${fmtN(entries.length)} ${entries.length === 1 ? 'entry' : 'entries'} from ${fmtN(members)} ${members === 1 ? 'member' : 'members'}; ${fmtN(surveys)} answered the questions.${data.truncated ? ' Only the newest are shown.' : ''}</p>`
  box.innerHTML = head +
    (surveys ? `<h2 class="fb-inbox-h">The Questions</h2>${tallyHtml(tally(entries), surveys)}` : '') +
    `<h2 class="fb-inbox-h">Every Entry</h2>${entries.map(entryHtml).join('')}`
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
    if (e.target.closest('[data-fb-login]')) widget().then((L) => L && L.requestLogin())
  })
  window.addEventListener('lb:session-change', load)
  if (hasSavedSession() || window.LBLogin) load()
  else signedOut()
}

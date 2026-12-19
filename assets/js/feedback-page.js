/* /feedback: the verbs on the page (docs/feedback.md).
 *
 * The page's facts (the ways to give feedback, their copy) are in
 * feedback.html. This adds what depends on who is looking or on a press: the
 * "Sending as" line, the guided questions, the written note's Send, the
 * voice note's recorder (the widget's, `LBLogin.openVoiceFeedback`), the
 * open call times in the viewer's own time zone, and the Copy npub. Every
 * send goes through `LBLogin.sendFeedback`, which signs it inside the widget;
 * the page never holds a signature.
 */
import { FEEDBACK_QUESTIONS, ANSWER_TEXT_MAX } from './feedback-questions.js?v=ob-v473'
import { markFeedbackSeen } from './feedback-nudge.js?v=ob-v473'
import { copyNpub } from './copy-npub.js?v=ob-v473'

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;')

const root = document.querySelector('[data-feedback-page]')

/* The widget, loaded on demand (nav-widget-boot.js shares one loader). */
async function widget() {
  if (window.LBLogin) return window.LBLogin
  try { if (window.__lbEnsureWidget) await window.__lbEnsureWidget() } catch { /* answered below */ }
  return window.LBLogin || null
}

function currentUser() {
  try { return window.LBLogin && window.LBLogin.getUser ? window.LBLogin.getUser() : null } catch { return null }
}

/* The member, or null after opening the login (the press is made again once
 * they are in; what they wrote stays on the page). */
async function member(statusEl) {
  const L = await widget()
  if (!L) { setStatus(statusEl, 'The sign-in did not load. Reload the page and try again.', true); return null }
  if (!L.getUser()) {
    setStatus(statusEl, 'Log in, then press Send again. Nothing you wrote is lost.')
    L.requestLogin()
    return null
  }
  return L
}

function setStatus(el, text, isError = false) {
  if (!el) return
  el.textContent = text || ''
  el.classList.toggle('fb-status--error', !!isError)
}

// ── Who is sending ────────────────────────────────────────────────────────
function displayName(u) {
  const p = (u && u.profile) || {}
  const name = p.displayName || p.display_name || p.name
  if (name) return name
  const npub = u && u.npub ? u.npub : ''
  return npub ? npub.slice(0, 12) + '…' + npub.slice(-6) : 'your account'
}

/* A session saved in this browser: the widget is on its way (nav-widget-boot
 * loads it eagerly), so the line waits for it rather than say "Log in". */
function hasSavedSession() {
  try { return !!localStorage.getItem('lb_nostr_session') } catch { return false }
}

function paintWho() {
  const el = root.querySelector('[data-fb-who]')
  if (!el) return
  const u = currentUser()
  if (u) {
    el.innerHTML = `Sending as <strong>${esc(displayName(u))}</strong>. What you send carries your npub, so I can reply.`
    markFeedbackSeen(u.pubkey)
  } else if (hasSavedSession() && !window.LBLogin) {
    el.textContent = 'Loading your account…'
  } else {
    el.innerHTML = 'Log in to answer the survey or send me anything here. It is sent with your npub, so I can reply. <button type="button" class="fb-link" data-fb-login>Log In</button>'
  }
}

// ── The guided questions ──────────────────────────────────────────────────
const survey = { idx: 0, answers: {}, sending: false, done: false }
const N = FEEDBACK_QUESTIONS.length

function optionsHtml(q) {
  const value = survey.answers[q.id]
  const multi = q.type === 'many'
  const picked = multi ? new Set(Array.isArray(value) ? value : []) : null
  const items = q.options.map((o) => {
    const on = multi ? picked.has(o.id) : value === o.id
    return `<button type="button" class="fb-opt${on ? ' is-on' : ''}" role="${multi ? 'checkbox' : 'radio'}" aria-checked="${on}" data-fb-opt="${esc(o.id)}">${esc(o.label)}</button>`
  }).join('')
  return `<div class="fb-opts${multi ? ' fb-opts--many' : ''}" role="${multi ? 'group' : 'radiogroup'}" aria-labelledby="fb-q-${esc(q.id)}">${items}</div>`
}

function stepHtml() {
  const q = FEEDBACK_QUESTIONS[survey.idx]
  const last = survey.idx === N - 1
  const body = q.type === 'text'
    ? `<textarea class="fb-textarea" rows="4" maxlength="${ANSWER_TEXT_MAX}" aria-labelledby="fb-q-${esc(q.id)}" data-fb-answer-text>${esc(survey.answers[q.id] || '')}</textarea>`
    : optionsHtml(q)
  return `<div class="fb-step">
    <p class="fb-progress">${survey.idx + 1} of ${N}</p>
    <h3 class="fb-q" id="fb-q-${esc(q.id)}" tabindex="-1">${esc(q.prompt)}</h3>
    ${q.hint ? `<p class="fb-hint">${esc(q.hint)}</p>` : ''}
    ${body}
    <div class="fb-step-nav">
      <button type="button" class="fb-secondary" data-fb-back${survey.idx === 0 ? ' disabled' : ''}>Back</button>
      <span class="fb-spacer"></span>
      <button type="button" class="fb-secondary" data-fb-skip>${last ? 'Skip and Send' : 'Skip'}</button>
      <button type="button" class="fb-primary" data-fb-next>${last ? 'Send Answers' : 'Next'}</button>
    </div>
    <p class="fb-status" data-fb-survey-status role="status"></p>
  </div>`
}

function paintSurvey(focus = true) {
  const box = root.querySelector('[data-fb-survey]')
  if (!box) return
  if (survey.done) {
    box.innerHTML = '<p class="fb-thanks">Thank you. Your answers were sent to me.</p>'
    return
  }
  box.innerHTML = stepHtml()
  if (focus) box.querySelector('.fb-q')?.focus()
}

function answeredCount() {
  return Object.keys(survey.answers).length
}

async function sendSurvey() {
  const status = root.querySelector('[data-fb-survey-status]')
  if (survey.sending) return
  if (!answeredCount()) { setStatus(status, 'Answer at least one question before sending.', true); return }
  const L = await member(status)
  if (!L) return
  survey.sending = true
  setStatus(status, 'Sending…')
  try {
    await L.sendFeedback({ type: 'survey', answers: survey.answers })
    survey.done = true
    paintSurvey(false)
  } catch (e) {
    setStatus(status, (e && e.message) || 'Could not send. Try again in a moment.', true)
  } finally {
    survey.sending = false
  }
}

function onSurveyClick(e) {
  const t = e.target.closest('button')
  if (!t || !root.querySelector('[data-fb-survey]').contains(t)) return
  if (t.hasAttribute('data-fb-start')) { paintSurvey(); return }
  const q = FEEDBACK_QUESTIONS[survey.idx]
  if (t.hasAttribute('data-fb-opt')) {
    const id = t.getAttribute('data-fb-opt')
    if (q.type === 'many') {
      const cur = new Set(Array.isArray(survey.answers[q.id]) ? survey.answers[q.id] : [])
      cur.has(id) ? cur.delete(id) : cur.add(id)
      if (cur.size) survey.answers[q.id] = q.options.map((o) => o.id).filter((x) => cur.has(x))
      else delete survey.answers[q.id]
    } else if (survey.answers[q.id] === id) {
      delete survey.answers[q.id]
    } else {
      survey.answers[q.id] = id
    }
    for (const b of t.parentElement.querySelectorAll('[data-fb-opt]')) {
      const bid = b.getAttribute('data-fb-opt')
      const on = q.type === 'many' ? (survey.answers[q.id] || []).includes(bid) : survey.answers[q.id] === bid
      b.classList.toggle('is-on', on)
      b.setAttribute('aria-checked', String(on))
    }
    return
  }
  if (t.hasAttribute('data-fb-back')) { if (survey.idx > 0) { survey.idx--; paintSurvey() } return }
  if (t.hasAttribute('data-fb-skip')) {
    delete survey.answers[q.id]
    if (survey.idx < N - 1) { survey.idx++; paintSurvey() } else sendSurvey()
    return
  }
  if (t.hasAttribute('data-fb-next')) {
    if (survey.idx < N - 1) { survey.idx++; paintSurvey() } else sendSurvey()
  }
}

function onSurveyInput(e) {
  if (!e.target.matches('[data-fb-answer-text]')) return
  const q = FEEDBACK_QUESTIONS[survey.idx]
  const v = e.target.value
  if (v.trim()) survey.answers[q.id] = v.slice(0, ANSWER_TEXT_MAX)
  else delete survey.answers[q.id]
}

// ── The written note ──────────────────────────────────────────────────────
let textSending = false
async function sendText() {
  const ta = root.querySelector('[data-fb-text]')
  const status = root.querySelector('[data-fb-text-status]')
  const text = ta ? ta.value.trim() : ''
  if (textSending) return
  if (!text) { setStatus(status, 'Write something before sending.', true); return }
  const L = await member(status)
  if (!L) return
  textSending = true
  setStatus(status, 'Sending…')
  try {
    await L.sendFeedback({ type: 'text', text })
    ta.value = ''
    setStatus(status, 'Thank you. Your feedback was sent to me.')
  } catch (e) {
    setStatus(status, (e && e.message) || 'Could not send. Try again in a moment.', true)
  } finally {
    textSending = false
  }
}

// ── The voice note ────────────────────────────────────────────────────────
async function openVoice() {
  const status = root.querySelector('[data-fb-voice-status]')
  const L = await widget()
  if (!L) { setStatus(status, 'The recorder did not load. Reload the page and try again.', true); return }
  if (!L.getUser()) { setStatus(status, 'Log in, then press Record again.'); L.requestLogin(); return }
  setStatus(status, '')
  if (!L.openVoiceFeedback()) setStatus(status, 'Your sign-in is still loading. Try again in a moment.')
}

// ── Book a Call With Reed ─────────────────────────────────────────────────
/* The open times come from /api/feedback/slots (no-store, never who booked)
 * and are drawn in the viewer's own zone, named, which is why this lives in a
 * browser-only module: the edge cannot know where the reader is. */
const call = { slots: null, failed: false, pick: null, mode: 'video', email: '', note: '', sending: false, done: null }
const VIEWER_TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || '' } catch { return '' } })()
const DAY_FMT = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
const TIME_FMT = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
const longTime = (iso) => { const d = new Date(iso); return `${DAY_FMT.format(d)} at ${TIME_FMT.format(d)}` }

async function loadSlots() {
  try {
    const r = await fetch('/api/feedback/slots', { cache: 'no-store' })
    if (!r.ok) throw new Error(String(r.status))
    const d = await r.json()
    call.slots = Array.isArray(d && d.slots) ? d.slots : []
    call.failed = false
  } catch {
    call.failed = true
  }
  if (call.pick && !(call.slots || []).some((x) => x.start === call.pick)) call.pick = null
  paintCall()
}

function callFormHtml() {
  const byDay = new Map()
  for (const slot of call.slots) {
    const day = DAY_FMT.format(new Date(slot.start))
    if (!byDay.has(day)) byDay.set(day, [])
    byDay.get(day).push(slot)
  }
  const days = [...byDay].map(([day, slots]) => `<div class="fb-day"><h3 class="fb-day-h" id="fb-day-${esc(slots[0].start)}">${esc(day)}</h3>` +
    `<div class="fb-opts" role="radiogroup" aria-labelledby="fb-day-${esc(slots[0].start)}">` +
    slots.map((x) => {
      const on = call.pick === x.start
      return `<button type="button" class="fb-opt${on ? ' is-on' : ''}" role="radio" aria-checked="${on}" data-fb-slot="${esc(x.start)}">${esc(TIME_FMT.format(new Date(x.start)))} <span class="fb-opt-sub">${esc(String(x.minutes))} min</span></button>`
    }).join('') + '</div></div>').join('')
  const mode = (id, label) => `<button type="button" class="fb-opt${call.mode === id ? ' is-on' : ''}" role="radio" aria-checked="${call.mode === id}" data-fb-mode="${id}">${label}</button>`
  return `<p class="fb-hint">Times are shown in your time zone${VIEWER_TZ ? ` (${esc(VIEWER_TZ.replace(/_/g, ' '))})` : ''}.</p>
    <div class="fb-days">${days}</div>
    <div class="fb-field"><span class="fb-label" id="fb-mode-l">Kind of call</span><div class="fb-opts" role="radiogroup" aria-labelledby="fb-mode-l">${mode('video', 'Video call')}${mode('audio', 'Audio call')}</div></div>
    <label class="fb-field"><span class="fb-label">Your email address, for my invitation</span><input type="email" class="fb-input" maxlength="254" autocomplete="email" data-fb-email value="${esc(call.email)}"></label>
    <label class="fb-field"><span class="fb-label">Anything you would like to cover (optional)</span><textarea class="fb-textarea" rows="3" maxlength="1000" data-fb-call-note>${esc(call.note)}</textarea></label>
    <div class="fb-row"><p class="fb-status" data-fb-call-status role="status"></p><button type="button" class="fb-primary" data-fb-book>Book This Time</button></div>`
}

function paintCall(statusText = '', isError = false) {
  const box = root.querySelector('[data-fb-call]')
  if (!box) return
  if (call.done) {
    box.innerHTML = `<p class="fb-thanks">Thank you. I will email you an invitation for ${esc(longTime(call.done))}.</p>`
    return
  }
  if (call.failed) {
    box.innerHTML = '<p class="fb-status fb-status--error">The open times could not be loaded. <button type="button" class="fb-link" data-fb-call-retry>Try again</button></p>'
    return
  }
  if (!call.slots) { box.innerHTML = '<p class="fb-status">Loading the open times…</p>'; return }
  if (!call.slots.length) {
    box.innerHTML = `<p class="fb-status">No times are open right now. Check back soon.</p>${statusText ? `<p class="fb-status${isError ? ' fb-status--error' : ''}">${esc(statusText)}</p>` : ''}`
    return
  }
  box.innerHTML = callFormHtml()
  if (statusText) setStatus(box.querySelector('[data-fb-call-status]'), statusText, isError)
}

function pickIn(attr, value) {
  for (const b of root.querySelectorAll(`[${attr}]`)) {
    const on = b.getAttribute(attr) === value
    b.classList.toggle('is-on', on)
    b.setAttribute('aria-checked', String(on))
  }
}

async function book() {
  const status = root.querySelector('[data-fb-call-status]')
  if (call.sending) return
  if (!call.pick) { setStatus(status, 'Pick a time first.', true); return }
  if (!/^\S+@\S+\.\S+$/.test(call.email.trim())) { setStatus(status, 'Enter the email address the invitation should go to.', true); return }
  const L = await member(status)
  if (!L) return
  call.sending = true
  setStatus(status, 'Booking…')
  try {
    const r = await L.sendFeedback({ type: 'call', call: { start: call.pick, mode: call.mode, email: call.email.trim() }, text: call.note.trim() })
    call.done = (r && r.start) || call.pick
    paintCall()
  } catch (e) {
    if (e && e.status === 409) {
      call.pick = null
      call.slots = null
      await loadSlots()
      paintCall((e && e.message) || 'That time is no longer open. Pick another.', true)
    } else {
      setStatus(status, (e && e.message) || 'Could not book. Try again in a moment.', true)
    }
  } finally {
    call.sending = false
  }
}

function onCallClick(t) {
  if (t.hasAttribute('data-fb-call-retry')) { call.failed = false; call.slots = null; paintCall(); loadSlots(); return true }
  if (t.hasAttribute('data-fb-slot')) { const v = t.getAttribute('data-fb-slot'); call.pick = call.pick === v ? null : v; pickIn('data-fb-slot', call.pick); return true }
  if (t.hasAttribute('data-fb-mode')) { call.mode = t.getAttribute('data-fb-mode'); pickIn('data-fb-mode', call.mode); return true }
  if (t.hasAttribute('data-fb-book')) { book(); return true }
  return false
}

function onCallInput(e) {
  if (e.target.matches('[data-fb-email]')) call.email = e.target.value
  else if (e.target.matches('[data-fb-call-note]')) call.note = e.target.value
}

// ── Message Me on Nostr ──────────────────────────────────────────────────
/* Opens the widget's window (NostrMessageModal); the page passes nothing to
 * it, so it cannot choose the recipient or the words. */
async function openNostr() {
  const status = root.querySelector('[data-fb-nostr-status]')
  const L = await widget()
  if (!L) { setStatus(status, 'The sign-in did not load. Reload the page and try again.', true); return }
  if (!L.getUser()) { setStatus(status, 'Log in, then press Write a Message again.'); L.requestLogin(); return }
  setStatus(status, '')
  if (!L.openNostrMessage()) setStatus(status, 'Your sign-in is still loading. Try again in a moment.')
}

// ── Wiring ────────────────────────────────────────────────────────────────
if (root) {
  root.addEventListener('click', (e) => {
    const t = e.target.closest('button')
    if (!t) return
    if (t.hasAttribute('data-fb-login')) { widget().then((L) => L && L.requestLogin()); return }
    if (t.hasAttribute('data-fb-send-text')) { sendText(); return }
    if (t.hasAttribute('data-fb-voice')) { openVoice(); return }
    if (t.hasAttribute('data-fb-nostr')) { openNostr(); return }
    if (t.hasAttribute('data-copy-npub')) { copyNpub(t.getAttribute('data-copy-npub')); return }
    if (onCallClick(t)) return
    onSurveyClick(e)
  })
  root.addEventListener('input', (e) => { onSurveyInput(e); onCallInput(e) })
  window.addEventListener('lb:session-change', paintWho)
  window.addEventListener('ob:feedback-sent', () => {
    setStatus(root.querySelector('[data-fb-voice-status]'), 'Thank you. Your voice note was sent to me.')
  })
  paintWho()
  // The survey leads the page (Reed, 2026-12-19), so it opens on its first
  // question; focus stays where it was, so the page does not jump.
  if (root.querySelector('[data-fb-survey][data-fb-open]')) paintSurvey(false)
  loadSlots()
}

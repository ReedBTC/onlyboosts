/* /feedback: the verbs on the page (docs/feedback.md).
 *
 * The page's facts (the ways to give feedback, their copy) are in
 * feedback.html. This adds what depends on who is looking or on a press: the
 * "Sending as" line, the guided questions, the written note's Send, and the
 * voice note's recorder (the widget's, `LBLogin.openVoiceFeedback`). Every
 * send goes through `LBLogin.sendFeedback`, which signs it inside the widget;
 * the page never holds a signature.
 */
import { FEEDBACK_QUESTIONS, ANSWER_TEXT_MAX } from './feedback-questions.js?v=ob-v469'
import { markFeedbackSeen } from './feedback-nudge.js?v=ob-v469'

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
    el.innerHTML = `Sending as <strong>${esc(displayName(u))}</strong>. What you send carries your npub, so we can reply.`
    markFeedbackSeen(u.pubkey)
  } else if (hasSavedSession() && !window.LBLogin) {
    el.textContent = 'Loading your account…'
  } else {
    el.innerHTML = 'Log in to send feedback. It is sent with your npub, so we can reply. <button type="button" class="fb-link" data-fb-login>Log In</button>'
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
    box.innerHTML = '<p class="fb-thanks">Thank you. Your answers were sent.</p>'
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
    setStatus(status, 'Thank you. Your feedback was sent.')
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

// ── Wiring ────────────────────────────────────────────────────────────────
if (root) {
  root.addEventListener('click', (e) => {
    const t = e.target.closest('button')
    if (!t) return
    if (t.hasAttribute('data-fb-login')) { widget().then((L) => L && L.requestLogin()); return }
    if (t.hasAttribute('data-fb-send-text')) { sendText(); return }
    if (t.hasAttribute('data-fb-voice')) { openVoice(); return }
    onSurveyClick(e)
  })
  root.addEventListener('input', onSurveyInput)
  window.addEventListener('lb:session-change', paintWho)
  window.addEventListener('ob:feedback-sent', () => {
    setStatus(root.querySelector('[data-fb-voice-status]'), 'Thank you. Your voice note was sent.')
  })
  paintWho()
}

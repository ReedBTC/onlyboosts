/* The nav's 📋 Survey button (Share Feedback, then Schedule Interview, until 2026-12-19): shown to members invited to give feedback,
 * and moving until they have looked (docs/feedback.md).
 *
 * Reed, 2026-12-18: "not a pop-up, but, like, maybe some movement at the top
 * of the screen ... a new fancy looking button up at the top", and only for
 * the site's own users, which he defined as members who have sent at least
 * one boost from it. The button ships `hidden` in the nav partial on every
 * page; whether to show it depends on who is looking, so it is a verb, and
 * this module is the only thing that reveals it. Nothing about it is ever in
 * server-rendered HTML (the homepage is one shared copy for everyone).
 *
 * The invitation is asked of /api/feedback/eligible once per member: a yes is
 * kept in this browser for good, a no for the rest of the UTC day. The glint
 * runs until the member has opened /feedback once (feedback-page.js sets the
 * seen flag), then the button rests. Reduced motion is honoured in nav.css.
 *
 * ⚠️ NOTHING HERE COUNTS SIGN-INS. Reed asked whether the site could know how
 * often a member logs in, and leaned against knowing; the only stored facts are the
 * invitation and whether the page was opened, both per pubkey, both in this
 * browser alone.
 */

const ELIGIBLE_KEY = 'onlyboosts:feedback:eligible:'
const SEEN_KEY = 'onlyboosts:feedback:seen:'
const HEX64 = /^[0-9a-f]{64}$/

function read(key) {
  try { return localStorage.getItem(key) } catch { return null }
}
function write(key, value) {
  try { localStorage.setItem(key, value) } catch { /* storage blocked: asked again next time */ }
}
function today() {
  return new Date().toISOString().slice(0, 10)
}

/** Whether this pubkey is invited, from this browser's copy or the endpoint. */
export async function isInvited(pubkey) {
  if (!HEX64.test(pubkey || '')) return false
  const kept = read(ELIGIBLE_KEY + pubkey)
  if (kept === 'yes') return true
  if (kept === 'no:' + today()) return false
  try {
    const r = await fetch('/api/feedback/eligible?pubkey=' + pubkey)
    if (!r.ok) return false
    const d = await r.json()
    const yes = d && d.eligible === true
    write(ELIGIBLE_KEY + pubkey, yes ? 'yes' : 'no:' + today())
    return yes
  } catch {
    return false
  }
}

/** Record that this member has opened /feedback; the glint stops for good. */
export function markFeedbackSeen(pubkey) {
  if (!HEX64.test(pubkey || '')) return
  write(SEEN_KEY + pubkey, '1')
  for (const btn of document.querySelectorAll('[data-feedback-button]')) btn.classList.remove('nav-feedback--glint')
}

function hasSeen(pubkey) {
  return read(SEEN_KEY + pubkey) === '1'
}

let current = null

async function apply(pubkey) {
  current = pubkey || null
  const buttons = document.querySelectorAll('[data-feedback-button]')
  if (!buttons.length) return
  if (!current) {
    for (const btn of buttons) { btn.hidden = true; btn.classList.remove('nav-feedback--glint', 'nav-feedback--in') }
    return
  }
  const invited = await isInvited(current)
  if (current !== pubkey) return
  const onFeedbackPage = location.pathname === '/feedback'
  for (const btn of buttons) {
    if (!invited) { btn.hidden = true; continue }
    const wasHidden = btn.hidden
    btn.hidden = false
    if (onFeedbackPage) btn.setAttribute('aria-current', 'page')
    if (wasHidden) btn.classList.add('nav-feedback--in')
    btn.classList.toggle('nav-feedback--glint', !hasSeen(pubkey) && !onFeedbackPage)
  }
}

function start() {
  if (!document.querySelector('[data-feedback-button]')) return
  window.addEventListener('lb:session-change', (e) => { apply(e && e.detail ? e.detail.pubkey : null) })
  try {
    const u = window.LBLogin && window.LBLogin.getUser ? window.LBLogin.getUser() : null
    if (u && u.pubkey) apply(u.pubkey)
  } catch { /* the widget is not here yet; its session-change event will be */ }
}

start()

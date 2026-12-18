/* The "Report this" link beside an UNEXPECTED error (Reed's ask, 2026-11-29).
 *
 * The bug-report form (the widget's BugReportModal) lived behind one footer
 * link and one account-menu row, and nobody found it. Reed's call: offer it
 * at the moment it is relevant, beside an error the site did not expect,
 * and keep it LOW PROFILE: small muted text after the message, never a
 * button that competes with the error or the way out of it. A click opens
 * the same form with the error, the page and the recent site log filled in
 * (bug-capture.js), which the person reads and edits before sending.
 *
 * ⚠️ ONLY UNEXPECTED ERRORS. An outcome the site expects is not a bug, and a
 * Report link there only invites noise: the person declined a signature,
 * the wallet is short of sats, a show has no value block, an address is
 * missing, the clipboard is blocked, a typed value is wrong. `isReportable`
 * is the one rule, a list of those expected shapes; anything else an error
 * surface prints is reportable. A surface that only ever prints expected
 * outcomes simply does not call it.
 *
 * The click is handled by nav.js's delegated `[data-lb-bug-trigger]`
 * listener (on every page), which loads the widget if it has not loaded and
 * calls `LBLogin.openBugReport({ message, where })`. The widget's own
 * surfaces import `isReportable` from here and open the form directly.
 *
 * No DOM and no clock at import: the widget bundles this file.
 */

const EXPECTED = [
  /\b(reject|rejected|denied|declined|cancel|cancell?ed|aborted|dismissed)\b/i, // the person said no
  /\bclipboard\b/i,
  /insufficient|not enough (sats|balance|funds)|balance is too low/i,
  /hasn.t set a lightning address|lud06-only/i,
  /no value block|no payable recipients|can.t identify this/i,
  /nothing to (export|repost|write)|no npub for this/i,
  /still connecting/i,
  /wrong password|incorrect password|passwords? (do not|don.t) match|not a valid|doesn.t look like/i,
  /below the minimum|above the maximum|too (small|large) for this/i, // a recipient's own limits
]

/** True for an error message the site did not expect. */
export function isReportable(message) {
  const m = String(message ?? '').trim()
  if (!m) return false
  return !EXPECTED.some((re) => re.test(m))
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ))
}

export const REPORT_LABEL = 'Report this'

/** The link as markup, for a surface that paints with innerHTML. Empty for
 *  an expected outcome. `where` names the surface for the report. */
export function reportButtonHtml(message, where = '') {
  if (!isReportable(message)) return ''
  return `<button type="button" class="ob-report" data-lb-bug-trigger data-bug-msg="${esc(message)}" data-bug-where="${esc(where)}">${REPORT_LABEL}</button>`
}

/** The link as an element (browser only), or null for an expected outcome. */
export function reportButton(message, where = '') {
  if (!isReportable(message)) return null
  const b = document.createElement('button')
  b.type = 'button'
  b.className = 'ob-report'
  b.setAttribute('data-lb-bug-trigger', '')
  b.dataset.bugMsg = String(message)
  b.dataset.bugWhere = String(where || '')
  b.textContent = REPORT_LABEL
  return b
}

/* "Try again" beside a load that failed (Adam's test, 2026-12-09). The
 * homepage and the feeds said "Reload to try again", and an app opened from
 * the home screen has no reload button and no pull-to-refresh, so the
 * sentence was a dead end. The button reloads the page; nav.js's delegated
 * `[data-ob-retry]` listener does it, on every page. `cls` lets a card that
 * already styles buttons (the homepage's locked card, `.ob-cta`) wear its
 * own; the default is the quiet inline link beside "Report this". */
export const RETRY_LABEL = 'Try again'
export function retryButtonHtml(cls = 'ob-retry') {
  return `<button type="button" class="${esc(cls)}" data-ob-retry>${RETRY_LABEL}</button>`
}
export function retryButton(cls = 'ob-retry') {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = cls
  b.setAttribute('data-ob-retry', '')
  b.textContent = RETRY_LABEL
  return b
}

/* ⚠️ A REPORT IS PUBLIC: it is a note on relay.onlyboosts.social and
 * relay.mynostr.app, and an issue on
 * the public ReedBTC/onlyboosts repository. So what is captured is scrubbed
 * of every secret shape this site handles before it reaches the form, and
 * the person still sees all of it before sending: a wallet connection
 * string (it carries the wallet's secret), a remote signer's link, a
 * private or encrypted key, a Lightning invoice, any bare 64-digit hex (a
 * key and an id look alike), a word list the length of a recovery phrase,
 * and the value after a `secret`, `preimage`, `seed`, `mnemonic`,
 * `password` or `token` label. The watcher redacts nsec again on its way to
 * GitHub; this is the first line, not the only one. */
const SECRETS = [
  [/nostr\+walletconnect:\/\/\S+/gi, '[wallet connection]'],
  [/(nostrconnect|bunker):\/\/\S+/gi, '[signer link]'],
  [/\bnsec1[0-9a-z]+/gi, '[private key]'],
  [/\bncryptsec1[0-9a-z]+/gi, '[encrypted key]'],
  [/\bln(bc|tb|bcrt|tbs)[0-9a-z]{20,}/gi, '[invoice]'],
  [/(?<![0-9a-f])[0-9a-f]{64,}(?![0-9a-f])/gi, '[hex]'],          // after 0x or sk_, and longer runs too
  /* Spaces, commas, a JSON array, a capital first word. Case-sensitive after
     the first word on purpose: with the i flag a capitalised word mid-line
     no longer broke a run and real site lines were eaten ("starter wallet
     open failed The account changed …", the Coordinator's re-check). The
     one blind spot is a phrase typed all in capitals. */
  [/\b[A-Za-z][a-z]{2,7}(?:[\s,"']+[a-z]{3,8}){11,23}\b/g, '[word list]'],
  [/\b(secret|preimage|seed|mnemonic|password|passphrase|token)(\s*["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1$2[redacted]'],
]
export function scrubForReport(text) {
  let s = String(text ?? '')
  for (const [re, to] of SECRETS) s = s.replace(re, to)
  return s
}

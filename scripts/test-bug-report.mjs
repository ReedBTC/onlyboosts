/* The "Report this" link beside an unexpected error (2026-11-29).
 *
 * What a change elsewhere would break, held here:
 *   - the rule: an expected outcome (the person said no, short of sats, no
 *     value block, a blocked clipboard, a wrong typed value) offers no
 *     link; anything else does;
 *   - the scrub: every secret shape the site handles is gone from what a
 *     report carries (wallet connection strings, signer links, private and
 *     encrypted keys, invoices, bare 64-digit hex, recovery-phrase-length
 *     word lists, labelled secrets), and ordinary text is left alone;
 *   - the capture: only the site's own tagged warnings and errors, plus
 *     uncaught errors, are kept, scrubbed, capped at thirty lines;
 *   - the wiring: nav.js passes the error into the form, both site toasts
 *     and the widget's toast carry the link, every widget error line in the
 *     login, sign-up, wallet and boost screens does, and the crash screen
 *     does;
 *   - the form: an error report leads with the error, carries the site
 *     version and the log, and is signed by a single-use key with the
 *     member's npub in the text, never by a signer prompt.
 *
 * Run: node scripts/test-bug-report.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname
const read = (p) => readFileSync(join(ROOT, p), 'utf8')

let failed = 0
function check(name, fn) {
  try { fn(); console.log('  ✓', name) }
  catch (e) { failed++; console.log('  ✗', name); console.log('     ', e.message) }
}

const bl = await import('../assets/js/bug-link.js')

console.log('\nWhich errors offer the link:')
check('an unexpected failure is reportable', () => {
  for (const m of ['Renote failed: no relay answered', 'Couldn’t load boost splits — please try again in a moment.',
    'Boost is unavailable right now.', 'This rail could not load.', 'The wallet did not return an invoice. Try again.',
    'A screen stopped working (ExternalBoostModal): x is not defined']) assert.equal(bl.isReportable(m), true, m)
})
check('an expected outcome is not', () => {
  for (const m of ['Like failed: User rejected the request', 'Copy failed — clipboard blocked', 'Insufficient balance',
    'This episode has no value block to boost.', 'This user hasn\'t set a Lightning address', 'Your signer is still connecting. Try again in a moment.',
    'Nothing to export yet: follow a podcast first.', 'That doesn’t look like an npub', 'Wrong password', 'Signing was cancelled', '', null])
    assert.equal(bl.isReportable(m), false, String(m))
})
check('the link is escaped markup, or nothing', () => {
  assert.equal(bl.reportButtonHtml('Renote failed: <b>"x"</b>', 'Boost menu'),
    '<button type="button" class="ob-report" data-lb-bug-trigger data-bug-msg="Renote failed: &lt;b&gt;&quot;x&quot;&lt;/b&gt;" data-bug-where="Boost menu">Report this</button>')
  assert.equal(bl.reportButtonHtml('Insufficient balance'), '')
})

console.log('\nThe scrub:')
check('every secret shape is removed', () => {
  const hex = '3a87a19c801d57111b0905569225d2b20b39d154fc93bef5a8f2860c409b84d9'
  const s = bl.scrubForReport(`nostr+walletconnect://${hex}?relay=wss%3A%2F%2Fr&secret=${hex} nostrconnect://${hex}?secret=a bunker://x?secret=b ` +
    'nsec1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq ncryptsec1qqqqqqqqqqqqqqqqqqqqqq ' +
    'lnbc10u1pjxyzqqqqqqqqqqqqqqqqqqqqqqqq lntbs1qqqqqqqqqqqqqqqqqqqqqqqqqqq ' + hex + ' ' +
    'abandon ability able about above absent absorb abstract absurd abuse access accident ' +
    '{"preimage":"00ff"} password=hunter2 token: abc seed=xyz')
  for (const bad of [hex, 'walletconnect://', 'nostrconnect://', 'bunker://', 'nsec1', 'ncryptsec1', 'lnbc10u', 'lntbs1', 'abandon ability', '00ff', 'hunter2', 'abc', 'xyz'])
    assert.ok(!s.includes(bad), `${bad} survived: ${s}`)
  for (const mark of ['[wallet connection]', '[signer link]', '[private key]', '[encrypted key]', '[invoice]', '[hex]', '[word list]', '[redacted]']) assert.ok(s.includes(mark), mark)
})
check('the Coordinator\'s gaps (2026-11-29): hex after 0x or sk_ or longer than 64, word lists with commas, in JSON or capitalised', () => {
  const hex = 'ab'.repeat(32)
  for (const t of [`0x${hex}`, `sk_${hex}`, `${hex}cd`, `url?k=${hex}&x=1`]) assert.ok(!bl.scrubForReport(t).includes(hex.slice(0, 40)), t)
  const words = 'abandon ability able about above absent absorb abstract absurd abuse access accident'.split(' ')
  for (const t of [words.join(', '), JSON.stringify(words), 'Abandon ' + words.slice(1).join(' '), words.join('\n')])
    assert.ok(!/abandon|ability|accident/i.test(bl.scrubForReport(t)), t)
})
check('ordinary text is left alone', () => {
  const t = '[discover] rail chart-shows Error: /api/v1/charts/shows → 503 (npub1abc, show 290e12c3-91a7-5c30)'
  assert.equal(bl.scrubForReport(t), t)
  const line = '12:01:02 warn [lb-wallet] starter wallet open failed The account changed while the wallet was opening.'
  assert.equal(bl.scrubForReport(line), line, 'a capitalised word mid-line breaks a run (the Coordinator\'s re-check)')
  const words = 'abandon ability able about above absent absorb abstract absurd abuse access accident acid acoustic acquire across act action actor actress actual adapt add addict'.split(' ')
  assert.ok(!bl.scrubForReport(words.join(' ')).includes('abandon'), 'twenty-four words')
})

console.log('\nThe capture:')
{
  const listeners = {}
  const log = []
  const origWarn = console.warn, origError = console.error
  console.warn = (...a) => log.push(['warn', a]); console.error = (...a) => log.push(['error', a])
  globalThis.window = { addEventListener: (k, fn) => { listeners[k] = fn } }
  globalThis.location = { origin: 'https://onlyboosts.social' }
  await import('../assets/js/bug-capture.js?v=ob-test')
  console.warn('[discover] rail', 'chart-shows', new Error('nsec1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq'))
  console.warn('a library line, not the site\'s')
  console.error('[lb] modal render error', { a: 1 })
  listeners.error({ message: 'x is not defined', filename: 'https://onlyboosts.social/assets/js/a.js?v=1', lineno: 7 })
  listeners.unhandledrejection({ reason: new Error('bunker://abc?secret=1') })
  const buf = window.__obLog
  /* A key straddling the old 200-character JSON cut: scrubbed whole, then
     the line is cut (Coordinator's check, 2026-11-29). */
  const key = 'cd'.repeat(32)
  console.warn('[t] body', { a: 'x'.repeat(157), k: key })
  const straddle = window.__obLog[window.__obLog.length - 1]
  for (let i = 0; i < 40; i++) console.warn(`[t] line ${i}`)
  console.warn = origWarn; console.error = origError
  check('an object is scrubbed before it is cut, so a key past the old cut cannot leave a piece behind', () => {
    assert.ok(straddle.includes('[hex]') && !/(cd){8}/.test(straddle), straddle)
  })
  check('the site\'s tagged lines and uncaught errors are kept, scrubbed; a library\'s line is not; the original console still prints', () => {
    const early = buf.join('\n')
    assert.equal(window.__obBuild, 'ob-test', 'the version off its own URL')
    assert.ok(!early.includes('nsec1') && !early.includes('bunker://'))
    assert.equal(log.length, 44, 'every call reached the console')
  })
  check('thirty lines, newest last, each stamped and levelled', () => {
    assert.equal(buf.length, 30)
    assert.match(buf[29], /^\d\d:\d\d:\d\d warn \[t\] line 39$/)
    assert.ok(!buf.some((l) => l.includes('library line')))
  })
}

console.log('\nThe wiring:')
check('nav.js loads the capture first and passes the error into the form', () => {
  const nav = read('assets/js/nav.js')
  assert.ok(nav.indexOf("import('/assets/js/bug-capture.js?v=") < nav.indexOf("details.nav-more[open]"), 'before anything else')
  assert.ok(nav.includes("t.hasAttribute('data-bug-msg')") && nav.includes('window.LBLogin.openBugReport(ctx)'))
})
check('both site toasts carry the link on an error, and stay up longer for it', () => {
  const a = read('assets/js/copy-npub.js'), b = read('assets/js/boost-actions.js')
  assert.ok(a.includes("const report = isError ? reportButton(msg, where || location.pathname) : null") && a.includes('report ? 6000 : 2200'))
  assert.ok(b.includes("const report = isError ? reportButton(text, 'Boost note menu') : null") && b.includes('report ? 6000 : 3000'))
})
check('the inline failures offer it: rails, the weekly and #40HPW boards, the drawers, the feeds', () => {
  assert.ok(read('assets/js/discover.js').includes("reportButtonHtml(`Rail ${key} could not load"))
  // Two since Weeks at #1 came off /charts (2026-12-03): the week, the boards;
  // three since 2026-12-23, a kept board that could not be refreshed (last-answer.js).
  assert.equal((read('assets/js/charts-block.js').match(/reportButtonHtml\(/g) || []).length, 3)
  // Four since 2026-12-23, the kept #40HPW boards that could not be refreshed.
  assert.equal((read('assets/js/members-board.js').match(/reportButtonHtml\(/g) || []).length, 4)
  for (const f of ['show-card-actions', 'publisher-card-actions', 'episode-card-actions']) assert.ok(read(`assets/js/${f}.js`).includes('reportButton('), f)
  for (const f of ['artists-feed', 'boosts-feed', 'feeds-podcasts', 'feeds', 'shows-feed'])
    assert.ok(/const rb = \/\^Couldn\[’'\]t load\/\.test\(title\) \? reportButton\(/.test(read(`assets/js/${f}.js`)), f)
})
check('every site module imports bug-link.js stamped and absolute; the widget relative', () => {
  for (const f of ['copy-npub', 'boost-actions', 'discover', 'charts-block', 'members-board', 'show-card-actions', 'publisher-card-actions', 'episode-card-actions', 'artists-feed', 'boosts-feed', 'feeds-podcasts', 'feeds', 'shows-feed'])
    assert.match(read(`assets/js/${f}.js`), /from '\/assets\/js\/bug-link\.js\?v=ob-v\d+'/, f)
  assert.match(read('assets/js/bug-capture.js'), /from '\.\/bug-link\.js\?v=ob-v\d+'/)
  assert.ok(read('login-widget/src/components/ReportLink.jsx').includes("from '../../../assets/js/bug-link.js'"))
})
check('every widget error line on the login, sign-up, wallet and boost screens carries it', () => {
  // ExternalBoostModal: 3 since 2026-12-23, its remembered wallet that did not
  // answer (the toast that used to say it carried the link; the modal line does now).
  const want = { LoginScreen: 1, OnboardingModal: 2, WalletConnectModal: 1, StarterWalletPanel: 4, ExternalBoostModal: 3, ToastHost: 1, ModalErrorBoundary: 1 }
  for (const [f, n] of Object.entries(want)) {
    const src = read(`login-widget/src/components/${f}.jsx`)
    assert.equal((src.match(/<ReportLink\b/g) || []).length, n, f)
    assert.ok(src.includes("import ReportLink from './ReportLink.jsx'"), `${f} imports it`)
  }
})
check('the form: the error leads, the log and version ride along, an error report needs no signature', () => {
  const m = read('login-widget/src/components/BugReportModal.jsx')
  assert.ok(m.includes('(context ? errorTemplate(context) : TEMPLATE) + buildContextBlock()'))
  assert.ok(m.includes('Error shown: ${scrubForReport(message)}') && m.includes('Site version: ${window.__obBuild}') && m.includes('Recent site log (UTC, newest last)'))
  assert.ok(m.includes('const anonymous = !!context && isLoggedIn') && m.includes('Logged in as (not signed): ${user.npub}') && m.includes('publishBugReport(finalContent, { anonymous })'))
  assert.ok(read('login-widget/src/lib/bugReport.js').includes('if (ndk?.signer && !anonymous) {'))
  const i = read('login-widget/src/index.jsx')
  assert.ok(i.includes("window.addEventListener('lb:bug-report'") && i.includes('context={state.message ? state : null}'))
})
check('the built widget carries all of it (rebuild after a src edit)', () => {
  const w = read('assets/widgets/login-widget.js')
  for (const s of ['lb:bug-report', 'Logged in as (not signed)', 'Recent site log (UTC, newest last)', 'ob-report', 'A screen stopped working']) assert.ok(w.includes(s), s)
})
check('the look is low profile and a hidden toast\'s link takes no clicks', () => {
  const css = read('assets/css/theme.css')
  assert.ok(/\.ob-report \{[^}]*opacity: 0\.72;[^}]*text-decoration: underline;/.test(css))
  assert.ok(css.includes('.pcast-toast:not(.is-visible) .ob-report, .lb-toast:not(.show) .ob-report { pointer-events: none; visibility: hidden; }'), 'out of the tab order too')
})
check('the site toast is styled on every page: its rules are in theme.css, not feed-cards.css (/show, /artist and / load only the first)', () => {
  const css = read('assets/css/theme.css')
  assert.ok(/\.pcast-toast \{\n  position: fixed;/.test(css) && css.includes('.pcast-toast.is-visible { opacity: 1;'))
  assert.ok(!/\.pcast-toast \{/.test(read('assets/css/feed-cards.css')))
  for (const page of ['index.html', 'charts.html', 'docs.html', 'docs/faq.html']) assert.ok(read(page).includes('/assets/css/theme.css?v='), page)
})
check('a report goes to OnlyBoosts’ own relay first and relay.mynostr.app second, and nowhere else', () => {
  const src = read('login-widget/src/lib/bugReport.js')
  assert.ok(src.includes("export const BUG_RELAYS = Object.freeze(['wss://relay.onlyboosts.social', 'wss://relay.mynostr.app'])"))
  assert.ok(src.includes('NDKRelaySet.fromRelayUrls([...BUG_RELAYS], ndk, false)') && src.includes('ev.publish(relaySet)'), 'only the two, never the pool')
  // Both relays' write policies admit a report by these two tags together.
  assert.ok(src.includes("ev.tags    = [['t', BUG_TAG], ['client', 'onlyboosts']]") && src.includes("export const BUG_TAG   = 'onlyboosts-alpha'"))
})
check('the form lowers the nav like every other modal, sits above them by rank, and Escape closes it only while untouched', () => {
  const m = read('login-widget/src/components/BugReportModal.jsx')
  assert.ok(m.includes("import { lockBodyScroll, unlockBodyScroll } from '../lib/scrollLock.js'") && /useEffect\(\(\) => \{\n    lockBodyScroll\(\)\n    return \(\) => unlockBodyScroll\(\)\n  \}, \[\]\)/.test(m))
  assert.ok(m.includes('z-[80]') && m.includes('z-[81]') && !m.includes('z-[71]'))
  assert.ok(m.includes("if (untouched && !submitting && !done) onClose?.()") && m.includes('e.stopPropagation()') && m.includes("document.addEventListener('keydown', onKey, true)"), 'the top layer alone')
  assert.ok(read('login-widget/src/lib/scrollLock.js').includes('data-lb-modal-open'), 'the lock is what lowers the nav')
})

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed')
process.exit(failed ? 1 : 0)

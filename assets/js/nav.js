/* Shared nav helpers. Currently just the outside-click closer for the
   "More ▾" details dropdown — clicking anywhere outside an open
   dropdown collapses it, matching the affordance users expect from
   a top-of-page menu. */
(function () {
  'use strict'
  // The recent site log a bug report carries (bug-capture.js, 2026-11-29),
  // first, so it sees as much of the page's life as it can.
  try { import('/assets/js/bug-capture.js?v=ob-v520').catch(function () {}) } catch (e) {}
  document.addEventListener('click', function (e) {
    var open = document.querySelectorAll('details.nav-more[open]')
    for (var i = 0; i < open.length; i++) {
      if (!open[i].contains(e.target)) open[i].removeAttribute('open')
    }
  })
  // Also collapse when the user picks an item — anchor clicks inside
  // the menu would otherwise leave the dropdown stuck open during
  // the same-page hash-jump.
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest && e.target.closest('.nav-more-menu a')
    if (!a) return
    var d = a.closest('details.nav-more')
    if (d) d.removeAttribute('open')
  })

  // ── "Explore" menu (homepage) — same affordances, plus Esc, the ✕
  //    close button, and a body scroll-lock for the mobile overlay. ──
  function closeExplore() {
    var open = document.querySelectorAll('details.nav-explore[open]')
    for (var i = 0; i < open.length; i++) open[i].removeAttribute('open')
  }
  // Outside-click close.
  document.addEventListener('click', function (e) {
    var open = document.querySelectorAll('details.nav-explore[open]')
    for (var i = 0; i < open.length; i++) {
      if (!open[i].contains(e.target)) open[i].removeAttribute('open')
    }
  })
  // Close on link pick or the ✕ button.
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest &&
      e.target.closest('.nav-explore-panel a, .nav-explore-close')
    if (!t) return
    var d = t.closest('details.nav-explore')
    if (d) d.removeAttribute('open')
  })
  // Esc closes.
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeExplore()
  })
  // Lock body scroll while the mobile full-screen overlay is open. The
  // `toggle` event doesn't bubble, so listen in the capture phase.
  document.addEventListener('toggle', function (e) {
    var d = e.target
    if (d && d.tagName === 'DETAILS' && d.classList && d.classList.contains('nav-explore')) {
      document.body.classList.toggle('nav-explore-open', d.open)
    }
  }, true)

  // ── Theme ──────────────────────────────────────────────────────────
  // The boot script in the nav partial sets it before first paint; this
  // owns everything after. A stored 'dark' or 'light' is a choice; nothing
  // stored follows the device (prefers-color-scheme), and keeps following it
  // live (Reed, 2026-12-23: a newcomer's first click was the toggle). The
  // control is the account menu's Theme row (IdentityDropdown.jsx), which
  // goes through window.OBTheme; the nav button is gone since that day.
  // A choice made here fires ob:theme-change on the document, which is how
  // account-settings.js learns a setting changed; nothing else fires it, so a
  // copy arriving from the relays (applySettings) never pushes one back.
  var THEME_KEY = 'ob-theme'
  var deviceDark = null
  try { deviceDark = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null } catch (err) {}
  function storedTheme() {
    try {
      var t = localStorage.getItem(THEME_KEY)
      return t === 'dark' || t === 'light' ? t : null
    } catch (err) { return null }
  }
  function applyThemeChoice(choice) {
    var dark = choice === 'dark' || (choice !== 'light' && !!(deviceDark && deviceDark.matches))
    if (dark) document.documentElement.setAttribute('data-theme', 'dark')
    else document.documentElement.removeAttribute('data-theme')
  }
  window.OBTheme = {
    /** 'device', 'light' or 'dark': what the Theme row shows as chosen. */
    choice: function () { return storedTheme() || 'device' },
    set: function (choice) {
      if (choice !== 'dark' && choice !== 'light') choice = 'device'
      // Pressing the choice already made changes nothing, so it fires
      // nothing: for a member the event queues a signed push of an identical
      // copy (the Coordinator's review, 2026-12-24).
      var before = storedTheme() || 'device'
      try {
        if (choice === 'device') localStorage.removeItem(THEME_KEY)
        else localStorage.setItem(THEME_KEY, choice)
      } catch (err) {}
      applyThemeChoice(choice)
      if (choice === before) return
      try { document.dispatchEvent(new CustomEvent('ob:theme-change', { detail: { choice: choice } })) } catch (err) {}
    }
  }
  // The device changing (a phone going dark at sunset) moves the page only
  // while nothing is chosen.
  if (deviceDark) {
    var onDeviceTheme = function () { if (!storedTheme()) applyThemeChoice('device') }
    if (deviceDark.addEventListener) deviceDark.addEventListener('change', onDeviceTheme)
    else if (deviceDark.addListener) deviceDark.addListener(onDeviceTheme)
  }
  // Another tab choosing flips this one too; same pattern the feed
  // controller uses for lb_nostr_session.
  window.addEventListener('storage', function (e) {
    if (e.key !== THEME_KEY) return
    applyThemeChoice(e.newValue === 'dark' || e.newValue === 'light' ? e.newValue : 'device')
    markFooterTheme()
  })
  // The footer's Theme line (Reed, 2026-12-23): the control a visitor
  // without the account menu has. It ships hidden; this reveals it, sends a
  // press through OBTheme.set, and keeps the current choice marked whoever
  // changes it: this line or the menu (ob:theme-change), another tab (the
  // storage handler above), or a member's saved settings arriving
  // (account-settings.js applySettings, which fires ob:theme-applied).
  function markFooterTheme() {
    if (!document.querySelectorAll) return
    var now = window.OBTheme.choice()
    var btns = document.querySelectorAll('[data-footer-theme] [data-theme-choice]')
    for (var i = 0; i < btns.length; i++) {
      btns[i].setAttribute('aria-pressed', btns[i].getAttribute('data-theme-choice') === now ? 'true' : 'false')
    }
  }
  var footerTheme = document.querySelector ? document.querySelector('[data-footer-theme]') : null
  if (footerTheme) {
    footerTheme.addEventListener('click', function (e) {
      var b = e.target && e.target.closest && e.target.closest('[data-theme-choice]')
      if (b) window.OBTheme.set(b.getAttribute('data-theme-choice'))
    })
    markFooterTheme()
    footerTheme.hidden = false
    document.addEventListener('ob:theme-change', markFooterTheme)
    document.addEventListener('ob:theme-applied', markFooterTheme)
  }

  // ── The Nostr Follows links (Reed, 2026-12-10) ─────────────────────
  // An account following nobody on Nostr has no Nostr Follows rails on the
  // homepage, so the menus stop pointing at them. follow-set.js remembers
  // that account under ob_no_nostr_follows (its pubkey). Signed out, the
  // links stay: they land on the homepage's log-in card.
  function syncFollowLinks() {
    var none = false
    try {
      var s = JSON.parse(localStorage.getItem('lb_nostr_session') || 'null')
      none = !!(s && s.pubkey) && localStorage.getItem('ob_no_nostr_follows') === s.pubkey
    } catch (err) {}
    var links = document.querySelectorAll('a[href="/#rail-follows"], a[href="/#rail-follows-songs"]')
    for (var i = 0; i < links.length; i++) links[i].style.display = none ? 'none' : ''
  }
  syncFollowLinks()
  window.addEventListener('ob:nostr-follows', syncFollowLinks)
  window.addEventListener('lb:session-change', syncFollowLinks)
  window.addEventListener('storage', function (e) {
    if (e.key === 'ob_no_nostr_follows' || e.key === 'lb_nostr_session') syncFollowLinks()
  })

  // ── "Report a bug" trigger (More ▾ dropdown item, sitewide) ──────────
  // Lazy-loads the login-widget bundle on demand and opens the bug-report
  // modal (which gates login itself). The bundle has an internal
  // double-load guard, so injecting it here is safe even when a page also
  // lazy-loads it for boosts/identity.
  function ensureWidget() {
    if (window.LBLogin) return Promise.resolve()
    if (window.__lbWidgetLoad) return window.__lbWidgetLoad
    window.__lbWidgetLoad = new Promise(function (resolve, reject) {
      // If a page loader already injected the bundle, just wait for it.
      var existing = document.querySelector('script[src*="login-widget.js"]')
      if (existing && !window.LBLogin) {
        var iv = setInterval(function () { if (window.LBLogin) { clearInterval(iv); resolve() } }, 60)
        setTimeout(function () { clearInterval(iv); window.LBLogin ? resolve() : reject(new Error('widget load timeout')) }, 15000)
        return
      }
      var s = document.createElement('script')
      s.src = '/assets/widgets/login-widget.js?v=ob-v520'
      s.async = true
      s.onload = function () { Promise.resolve().then(resolve) }
      s.onerror = function () { window.__lbWidgetLoad = null; reject(new Error('widget load failed')) }
      document.head.appendChild(s)
    })
    return window.__lbWidgetLoad
  }

  // "Try again" beside a load that failed (bug-link.js#retryButton): reload
  // the page, the one retry an app opened from the home screen cannot do
  // for itself (no reload button, no pull-to-refresh).
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest && e.target.closest('[data-ob-retry]')
    if (!t) return
    e.preventDefault()
    window.location.reload()
  })

  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest && e.target.closest('[data-lb-bug-trigger]')
    if (!t) return
    e.preventDefault()
    // A "Report this" link beside an error (bug-link.js) carries the error
    // and where it appeared; the footer's link carries nothing.
    var ctx = t.hasAttribute('data-bug-msg')
      ? { message: t.getAttribute('data-bug-msg') || '', where: t.getAttribute('data-bug-where') || '' }
      : null
    ensureWidget().then(function () {
      if (window.LBLogin && window.LBLogin.openBugReport) window.LBLogin.openBugReport(ctx)
    }).catch(function (err) { console.error('[lb] bug-report widget load failed', err) })
  })

  // The Favorite hearts and the account menu's favorites row share one
  // controller (assets/js/favorites-ui.js), and the menu is on every page, so
  // the controller is too. A dynamic import so a page with no hearts pays for
  // the module and no relay read; the stamper rewrites this URL like any other.
  try { import('/assets/js/favorites-ui.js?v=ob-v520').catch(function () {}) } catch (e) {}
  // The nav bar's search typeahead (2026-10-17), the same way: the field is
  // on every page and works as a plain form until this lands.
  try { import('/assets/js/nav-search.js?v=ob-v520').catch(function () {}) } catch (e) {}
  // The voice message player (2026-12-06): a boost message's audio link is
  // rendered as a box (voice-clip.js), and this makes every box on the page
  // playable, now and as feeds repaint. The box is a link to the file until
  // it lands.
  try { import('/assets/js/voice-player.js?v=ob-v520').catch(function () {}) } catch (e) {}
  // The section ribbons (2026-10-20): hover, close rules and the lists'
  // fetch. The caret opens a ribbon before this lands; it is a <details>.
  try { import('/assets/js/nav-ribbons.js?v=ob-v520').catch(function () {}) } catch (e) {}
})()

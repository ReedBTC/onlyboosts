/**
 * The theme follows the device until a choice is made (Reed, 2026-12-23).
 *
 * Run: node scripts/test-theme.mjs
 *
 * Reed watched a newcomer's very first click on the site be the light/dark
 * toggle. So: with nothing chosen, the page follows the device's own setting
 * (prefers-color-scheme), live; a choice of Light or Dark is kept per browser
 * under `ob-theme`; and the control moved from the nav bar into the account
 * menu's Theme row (Device, Light, Dark). What this holds:
 *
 *   - the boot script in partials/nav.html, run as shipped in a sandbox,
 *     paints the right theme for every stored value and device setting,
 *     including storage that throws and a browser with no matchMedia;
 *   - nav.js's theme section (window.OBTheme), run as shipped: the choice it
 *     reports, what `set` stores and paints, the event it fires (the one way
 *     account-settings.js learns of a change), the device changing under no
 *     choice and under one, and another tab choosing;
 *   - the nav button and its CSS are gone, and the menu row goes through
 *     OBTheme with Device first.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import vm from 'node:vm'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8')

let passed = 0
function test(label, fn) {
  try { fn(); passed++; console.log(`ok ${label}`) } catch (e) { console.error(`FAIL ${label}`); throw e }
}

/* ---- a small browser: <html>'s attributes, localStorage, matchMedia, events */
function browser({ stored = null, deviceDark = false, storageThrows = false, noMatchMedia = false } = {}) {
  const attrs = {}
  const docListeners = {}
  const winListeners = {}
  const mq = { matches: deviceDark, listeners: [], addEventListener(t, f) { if (t === 'change') this.listeners.push(f) } }
  const store = new Map(stored == null ? [] : [['ob-theme', stored]])
  const localStorage = {
    getItem(k) { if (storageThrows) throw new Error('blocked'); return store.has(k) ? store.get(k) : null },
    setItem(k, v) { if (storageThrows) throw new Error('blocked'); store.set(k, String(v)) },
    removeItem(k) { if (storageThrows) throw new Error('blocked'); store.delete(k) },
  }
  const events = []
  const document = {
    documentElement: {
      getAttribute: (k) => (k in attrs ? attrs[k] : null),
      setAttribute: (k, v) => { attrs[k] = String(v) },
      removeAttribute: (k) => { delete attrs[k] },
    },
    addEventListener: (t, f) => { (docListeners[t] ||= []).push(f) },
    dispatchEvent: (e) => { events.push(e); for (const f of docListeners[e.type] || []) f(e); return true },
  }
  const window = {
    localStorage,
    addEventListener: (t, f) => { (winListeners[t] ||= []).push(f) },
  }
  if (!noMatchMedia) window.matchMedia = (q) => { assert.equal(q, '(prefers-color-scheme: dark)'); return mq }
  class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail } }
  const ctx = { window, document, localStorage, CustomEvent }
  window.document = document
  return {
    ctx, store, events,
    dark: () => attrs['data-theme'] === 'dark',
    setDevice(d) { mq.matches = d; for (const f of mq.listeners) f({ matches: d }) },
    otherTab(newValue) {
      if (newValue == null) store.delete('ob-theme'); else store.set('ob-theme', newValue)
      for (const f of winListeners.storage || []) f({ key: 'ob-theme', newValue })
    },
  }
}

/* ---- the shipped code */
const NAV = read('partials/nav.html')
const bootMatch = NAV.match(/<!-- Theme boot\.[\s\S]*?-->\s*<script>([\s\S]*?)<\/script>/)
assert.ok(bootMatch, 'found the theme boot script in partials/nav.html')
const BOOT = bootMatch[1]
const NAVJS = read('assets/js/nav.js')
const from = NAVJS.indexOf('  // ── Theme ──')
const to = NAVJS.indexOf('  // ── The Nostr Follows links')
assert.ok(from > 0 && to > from, 'found the theme section in nav.js')
const THEME = NAVJS.slice(from, to)

function boot(opts) {
  const b = browser(opts)
  vm.runInNewContext(BOOT, { ...b.ctx, window: b.ctx.window })
  return b
}
function navTheme(opts) {
  const b = boot(opts)
  vm.runInNewContext(THEME, b.ctx)
  return b
}

console.log('\nthe boot script: before first paint')
test('nothing chosen follows the device: dark device, dark page; light device, light page', () => {
  assert.equal(boot({ deviceDark: true }).dark(), true)
  assert.equal(boot({ deviceDark: false }).dark(), false)
})
test('a choice beats the device either way', () => {
  assert.equal(boot({ stored: 'light', deviceDark: true }).dark(), false)
  assert.equal(boot({ stored: 'dark', deviceDark: false }).dark(), true)
})
test('a stored value that is neither is no choice', () => {
  assert.equal(boot({ stored: 'blue', deviceDark: true }).dark(), true)
  assert.equal(boot({ stored: 'blue', deviceDark: false }).dark(), false)
})
test('blocked storage still follows the device; no matchMedia is light', () => {
  assert.equal(boot({ storageThrows: true, deviceDark: true }).dark(), true)
  assert.equal(boot({ noMatchMedia: true }).dark(), false)
  assert.equal(boot({ noMatchMedia: true, stored: 'dark' }).dark(), true)
})
test('the boot script carries no backtick or dollar-brace (sync-partials injects it into a template literal)', () => {
  assert.doesNotMatch(BOOT, /`|\$\{/)
})

console.log('\nnav.js: window.OBTheme')
test('the choice it reports: device with nothing stored, else the stored one', () => {
  assert.equal(navTheme({}).ctx.window.OBTheme.choice(), 'device')
  assert.equal(navTheme({ stored: 'light' }).ctx.window.OBTheme.choice(), 'light')
  assert.equal(navTheme({ stored: 'nonsense' }).ctx.window.OBTheme.choice(), 'device')
})
test('set stores a choice, paints it and fires ob:theme-change once', () => {
  const b = navTheme({ deviceDark: false })
  b.ctx.window.OBTheme.set('dark')
  assert.equal(b.store.get('ob-theme'), 'dark')
  assert.equal(b.dark(), true)
  assert.equal(b.events.length, 1)
  assert.equal(b.events[0].type, 'ob:theme-change')
  assert.equal(b.events[0].detail?.choice, 'dark')
})
test('set device forgets the choice and paints the device', () => {
  const b = navTheme({ stored: 'light', deviceDark: true })
  assert.equal(b.dark(), false)
  b.ctx.window.OBTheme.set('device')
  assert.equal(b.store.has('ob-theme'), false)
  assert.equal(b.dark(), true)
  b.ctx.window.OBTheme.set('anything else')
  assert.equal(b.ctx.window.OBTheme.choice(), 'device', 'an unknown choice is device')
})
test('the device changing moves the page only while nothing is chosen', () => {
  const b = navTheme({ deviceDark: false })
  b.setDevice(true)
  assert.equal(b.dark(), true, 'no choice: follows')
  b.ctx.window.OBTheme.set('light')
  b.setDevice(false); b.setDevice(true)
  assert.equal(b.dark(), false, 'a choice holds')
  assert.equal(b.events.length, 1, 'the device changing fires no change event (nothing to push)')
})
test('another tab choosing paints this one, device included, and fires nothing here', () => {
  const b = navTheme({ deviceDark: true })
  b.otherTab('light')
  assert.equal(b.dark(), false)
  b.otherTab(null)
  assert.equal(b.dark(), true)
  assert.equal(b.events.length, 0)
})

console.log('\nthe control lives in the account menu')
test('the nav button and its CSS are gone', () => {
  assert.doesNotMatch(NAV, /nav-theme-toggle/)
  assert.doesNotMatch(read('assets/css/nav.css'), /nav-theme-toggle|ntt-(moon|sun)/)
  assert.doesNotMatch(NAVJS, /nav-theme-toggle/)
})
test('the menu row offers Device, Light, Dark (Device first) through OBTheme', () => {
  const jsx = read('login-widget/src/components/IdentityDropdown.jsx')
  assert.match(jsx, /const THEME_CHOICES = \[\['device', 'Device'\], \['light', 'Light'\], \['dark', 'Dark'\]\]/)
  assert.match(jsx, /if \(window\.OBTheme\?\.set\) window\.OBTheme\.set\(choice\)/)
  assert.match(jsx, />Theme<\/span>/)
  assert.doesNotMatch(jsx, /nav-theme-toggle/)
})

console.log(`\n${passed} passed`)

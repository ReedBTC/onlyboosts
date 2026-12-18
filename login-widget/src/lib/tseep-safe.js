/**
 * NDK's event emitter, without eval and safe to change while it emits.
 *
 * `login-widget/vite.config.js` aliases `tseep` here (2026-12-16, Chad's
 * security review, M2): tseep's default build makes its emit functions with
 * `eval`, which the site's CSP no longer allows, and its `ee-safe` build is the
 * same API without it.
 *
 * ⚠️ ONE DIFFERENCE FROM EE-SAFE, AND IT IS THE POINT OF THIS FILE. ee-safe's
 * `emit` walks the live listener array with its length read once, and its
 * `removeListener` splices that same array. A listener that removes itself or
 * another while an event is being emitted (NDK's pool does `off("connect")`
 * inside a connect handler) shortens the array under the loop: a later
 * listener is skipped and the loop calls `undefined`, which throws "ev[i] is
 * not a function". The Coordinator found it in the predeploy check; the eval
 * build never had it, because it rebuilt its listener list on every change.
 * So a removal (and a prepend, which shifts every index) copies the array
 * first: an emit already running keeps the list it started with, which is
 * also Node's own EventEmitter rule. `once` and `emit` are untouched, since
 * ee-safe's `once` switches `this.emit` by identity and an override of `emit`
 * would silently stop once-listeners firing.
 *
 * `scripts/test-security.mjs` runs the failing case against this module.
 */
import { EventEmitter } from 'tseep/lib/ee-safe.js'

const proto = EventEmitter.prototype
const baseRemove = proto.removeListener
const basePrepend = proto.prependListener

function removeListener(event, listener) {
  const list = this.events[event]
  if (list && list.indexOf(listener) !== -1) this.events[event] = list.slice()
  return baseRemove.call(this, event, listener)
}

function prependListener(event, listener, argsNum) {
  const list = this.events[event]
  if (list) this.events[event] = list.slice()
  return basePrepend.call(this, event, listener, argsNum)
}

proto.removeListener = removeListener
proto.off = removeListener
proto.prependListener = prependListener

export { EventEmitter }

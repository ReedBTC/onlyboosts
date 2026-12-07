/* The recent site log a bug report carries (Reed's ask, 2026-11-29: a report
 * should capture what the browser and the console can tell us, without the
 * person having to). Loaded on every page by nav.js, as early as it can be.
 *
 * WHAT IS KEPT, AND WHY ONLY THAT: the site's OWN warnings and errors (the
 * lines its code tags `[discover] …`, `[lb] …`, `[charts:shows] …`), every
 * uncaught error and unhandled rejection, the last LOG_MAX of them, each
 * scrubbed by bug-link.js's `scrubForReport` and cut to LINE_MAX
 * characters. Third-party libraries' logging is left out on purpose: the
 * wallet and signer libraries are the code most likely to print something
 * secret, and the site's own lines are the ones a fix needs. The buffer is
 * `window.__obLog`, which the widget's report form reads; it never leaves
 * the browser except inside a report the person sends.
 *
 * ⚠️ WRAPPING console.warn AND console.error MOVES THEIR SOURCE LINK. In the
 * DevTools console a site warning now names this file as its origin; the
 * caller is one click away in the message's expandable stack trace. That
 * is the cost of reading the console at all, and console.log is not
 * wrapped.
 */
import { scrubForReport } from './bug-link.js?v=ob-v380'

const LOG_MAX = 30
const LINE_MAX = 300

/* Bounded but NOT cut to the line's length here: record() scrubs first and
   cuts after, or a key under an unlabelled field could be cut below the
   scrub's 64 digits and pass (Coordinator's check, 2026-11-29). */
function argText(a) {
  if (a instanceof Error) return `${a.name}: ${a.message}`
  if (typeof a === 'string') return a
  try { return JSON.stringify(a)?.slice(0, 4000) ?? String(a) } catch { return String(a) }
}

function record(level, text) {
  const log = window.__obLog
  const line = `${new Date().toISOString().slice(11, 19)} ${level} ${scrubForReport(text).replace(/\s+/g, ' ').slice(0, LINE_MAX)}`
  log.push(line)
  if (log.length > LOG_MAX) log.splice(0, log.length - LOG_MAX)
}

if (!window.__obLog) {
  window.__obLog = []
  try { window.__obBuild = new URL(import.meta.url).searchParams.get('v') || '' } catch { window.__obBuild = '' }
  for (const level of ['warn', 'error']) {
    const orig = console[level]
    if (typeof orig !== 'function') continue
    console[level] = function (...args) {
      try { if (typeof args[0] === 'string' && /^\[[\w:.\/-]+\]/.test(args[0])) record(level, args.map(argText).join(' ')) } catch {}
      return orig.apply(this, args)
    }
  }
  window.addEventListener('error', (e) => {
    try {
      const where = e.filename ? ` (${String(e.filename).replace(location.origin, '')}:${e.lineno})` : ''
      record('uncaught', `${e.message || argText(e.error)}${where}`)
    } catch {}
  })
  window.addEventListener('unhandledrejection', (e) => {
    try { record('unhandled', argText(e.reason)) } catch {}
  })
}

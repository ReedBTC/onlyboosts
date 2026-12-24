/**
 * last-answer.js — a board's last answer, kept in this browser, painted first.
 *
 * Reed, 2026-12-23: the Charts page is slow to load, "like load the cached
 * version and then lazy load any updates". Each board on /charts (the weekly
 * Songs, Podcasts and Artists charts, and the #40HPW boards) keeps the answer
 * it opened on. On the next visit that copy paints at once, and the fresh
 * answer replaces it when it lands, through the same code that paints it
 * today. A first visit is unchanged.
 *
 * ⚠️ A COPY OLDER THAN A DAY IS NOT SHOWN. The boards change every collector
 * tick and the week turns over on Monday; a day bounds how wrong the first
 * second can be. A copy names its own week in the board's title, so a
 * returning reader briefly sees last week's board labelled as last week's,
 * never last week's numbers under this week's name.
 *
 * ⚠️ PER-VIEWER AND BEST-EFFORT. localStorage can be blocked, full or
 * cleared; every read and write is wrapped, and a failure means the board
 * paints the way it did before this existed. Nothing here is a source of
 * truth: the fresh answer always wins.
 *
 * Browser-only (Date.now, localStorage): never imported by a Function.
 */
const PREFIX = 'ob-last:'
export const MAX_AGE_MS = 24 * 60 * 60 * 1000

/** The kept answer under `key`, or null when there is none, it is older than
 *  a day, or storage cannot be read. */
export function lastAnswer(key, { store = globalThis.localStorage, now = Date.now() } = {}) {
  try {
    const raw = store?.getItem?.(PREFIX + key)
    if (!raw) return null
    const kept = JSON.parse(raw)
    if (!kept || !Number.isFinite(kept.at) || now - kept.at > MAX_AGE_MS || now < kept.at) return null
    return kept.data ?? null
  } catch { return null }
}

/** Keep `data` as the answer under `key`. Silent when storage refuses. */
export function keepAnswer(key, data, { store = globalThis.localStorage, now = Date.now() } = {}) {
  try { store?.setItem?.(PREFIX + key, JSON.stringify({ at: now, data })) } catch {}
}

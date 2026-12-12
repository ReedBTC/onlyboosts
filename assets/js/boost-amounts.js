/**
 * boost-amounts.js — the member's own preset amounts in the boost window.
 *
 * Reed, 2026-12-12: "users should be able to set their own", edited from a
 * small "Edit" link in the boost window, and it has to work on a phone. The
 * presets are a shortcut and nothing more: a press fills the amount field,
 * which still ships empty, and any amount can still be typed.
 *
 * ONE MODULE, TWO SIDES. The login widget bundles it (ExternalBoostModal,
 * through a relative import) and the page imports it (account-settings.js,
 * which carries the amounts in the account's settings event so they follow
 * the account to other devices and to the OnlyBoosts app). No imports here,
 * so the widget's bundle takes nothing else with it.
 *
 * THE RULES, shared with the app (agreed with OB-app, 2026-12-12): one to
 * twelve distinct whole numbers of sats, from 21 to 5,000,000, kept in
 * ascending order. Twelve since the same day (Reed, after trying four big
 * buttons: "little numbers that everybody knows are sat totals", as Wisp
 * shows them, and room for more of them). 5,000,000 is the boost window's own cap (MAX_SATS), which is the
 * signing oracle's (CLAUDE.md, Money Paths), so a preset is never an amount
 * the window would refuse.
 */

/* The four the window always had, and since 2026-12-12 100 and 333 before
 * them (Reed: little numbers take so much less space than the buttons did). */
export const DEFAULT_BOOST_AMOUNTS = Object.freeze([100, 333, 420, 2100, 3333, 6969])
export const BOOST_AMOUNT_MIN = 21
export const BOOST_AMOUNT_MAX = 5_000_000
export const BOOST_AMOUNTS_MAX_COUNT = 12

/** This device's copy for one account, as JSON; the settings event carries it between devices. */
export const boostAmountsKey = (pubkey) => `ob-boost-amounts:${pubkey}`
/** Fired on window when the member saves new amounts; account-settings.js pushes them. */
export const BOOST_AMOUNTS_EVENT = 'ob:boost-amounts-change'

const ok = (n) => Number.isInteger(n) && n >= BOOST_AMOUNT_MIN && n <= BOOST_AMOUNT_MAX

/**
 * A valid list in canonical form (distinct, ascending), or null. Anything
 * out of range, not a whole number, or a list of the wrong length is null as
 * a whole, never partly kept: a half-read list would quietly drop a preset.
 */
export function cleanBoostAmounts(v) {
  if (!Array.isArray(v)) return null
  if (!v.every(ok)) return null
  const out = [...new Set(v)].sort((a, b) => a - b)
  return out.length >= 1 && out.length <= BOOST_AMOUNTS_MAX_COUNT ? out : null
}

export const sameAmounts = (a, b) =>
  Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((n, i) => n === b[i])

/** The amounts the boost window shows for `pubkey`: theirs, else the defaults. */
export function loadBoostAmounts(pubkey, storage) {
  if (!pubkey || !storage) return [...DEFAULT_BOOST_AMOUNTS]
  try {
    const raw = storage.getItem(boostAmountsKey(pubkey))
    const clean = raw ? cleanBoostAmounts(JSON.parse(raw)) : null
    return clean || [...DEFAULT_BOOST_AMOUNTS]
  } catch { return [...DEFAULT_BOOST_AMOUNTS] }
}

/** Keep `amounts` as this device's copy for `pubkey`; the canonical list, or null when invalid or unsaved. */
export function storeBoostAmounts(pubkey, amounts, storage) {
  const clean = cleanBoostAmounts(amounts)
  if (!pubkey || !storage || !clean) return null
  try { storage.setItem(boostAmountsKey(pubkey), JSON.stringify(clean)) } catch { return null }
  return clean
}

/**
 * The editor adds one amount at a time (Reed, 2026-12-12: no grid of boxes,
 * "just lets you add one"): the list with `text` added, smallest first, or
 * the reason it cannot be. The limit is only mentioned at the moment it is
 * reached. Digits only: "2,100" is refused rather than guessed at.
 */
export function addBoostAmount(list, text) {
  const cur = Array.isArray(list) ? list : []
  const t = String(text ?? '').trim()
  if (!t) return { error: 'Type an amount to add.' }
  if (cur.length >= BOOST_AMOUNTS_MAX_COUNT) return { error: `${BOOST_AMOUNTS_MAX_COUNT} is the max. Remove one to add another.` }
  if (!/^\d+$/.test(t)) return { error: `"${t}" is not a whole number of sats.` }
  const n = Number(t)
  if (n < BOOST_AMOUNT_MIN) return { error: `Each amount must be at least ${BOOST_AMOUNT_MIN} sats.` }
  if (n > BOOST_AMOUNT_MAX) return { error: `Each amount must be at most ${BOOST_AMOUNT_MAX.toLocaleString('en-US')} sats.` }
  if (cur.includes(n)) return { error: `${n.toLocaleString('en-US')} is already on your list.` }
  return { amounts: [...cur, n].sort((a, b) => a - b) }
}

/** The list without `n`. */
export const removeBoostAmount = (list, n) => (Array.isArray(list) ? list : []).filter((x) => x !== n)

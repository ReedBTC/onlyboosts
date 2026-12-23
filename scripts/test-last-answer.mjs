/**
 * The Charts page paints each board's last answer first (Reed, 2026-12-23).
 *
 * Run: node scripts/test-last-answer.mjs
 *
 * Reed: /charts is slow to load; "load the cached version and then lazy load
 * any updates". Each board keeps the answer it opened on in this browser
 * (assets/js/last-answer.js), paints it at once on the next visit, and the
 * fresh answer replaces it. What this holds:
 *
 *   - last-answer.js, run as shipped over a stub store: a kept answer comes
 *     back under its key; one older than a day, dated in the future, corrupt
 *     or unreadable does not; a refusing store is silent both ways;
 *   - charts-block.js (the weekly Songs, Podcasts and Artists boards) and
 *     members-board.js (the #40HPW boards), by text scan: the kept copy is
 *     painted BEFORE the first fetch, the fresh answer is kept on success
 *     and painted through the same line as before, the wiring (picker,
 *     share) waits for the fresh paint; a kept copy that will not paint is
 *     dropped inside its own guard rather than ending the load; and a failed
 *     refresh leaves the kept board up, saying it is from the last visit.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { lastAnswer, keepAnswer, MAX_AGE_MS } from '../assets/js/last-answer.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8')

let passed = 0
function test(label, fn) {
  try { fn(); passed++; console.log(`ok ${label}`) } catch (e) { console.error(`FAIL ${label}`); throw e }
}
function store() {
  const m = new Map()
  return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)) } }
}
const T0 = 1_797_900_000_000

console.log('\nlast-answer.js')
test('a kept answer comes back under its own key, and only that key', () => {
  const s = store()
  keepAnswer('charts:songs', { rows: [1, 2], week_start: 100 }, { store: s, now: T0 })
  assert.deepEqual(lastAnswer('charts:songs', { store: s, now: T0 + 1000 }), { rows: [1, 2], week_start: 100 })
  assert.equal(lastAnswer('charts:shows', { store: s, now: T0 }), null)
  assert.ok(s.m.has('ob-last:charts:songs'), 'namespaced in storage')
})
test('a copy older than a day, or dated ahead of now, is not shown', () => {
  const s = store()
  keepAnswer('k', { a: 1 }, { store: s, now: T0 })
  assert.deepEqual(lastAnswer('k', { store: s, now: T0 + MAX_AGE_MS }), { a: 1 }, 'exactly a day still shows')
  assert.equal(lastAnswer('k', { store: s, now: T0 + MAX_AGE_MS + 1 }), null)
  assert.equal(lastAnswer('k', { store: s, now: T0 - 1 }), null, 'a clock that went backwards')
  assert.equal(MAX_AGE_MS, 24 * 60 * 60 * 1000)
})
test('corrupt, unreadable or refusing storage is silent and shows nothing', () => {
  const s = store()
  s.m.set('ob-last:k', '{not json')
  assert.equal(lastAnswer('k', { store: s, now: T0 }), null)
  s.m.set('ob-last:k', JSON.stringify({ at: 'yesterday', data: 1 }))
  assert.equal(lastAnswer('k', { store: s, now: T0 }), null)
  const blocked = { getItem() { throw new Error('blocked') }, setItem() { throw new Error('full') } }
  assert.equal(lastAnswer('k', { store: blocked, now: T0 }), null)
  assert.doesNotThrow(() => keepAnswer('k', { a: 1 }, { store: blocked, now: T0 }))
  assert.equal(lastAnswer('k', { store: null, now: T0 }), null)
})

console.log('\nthe weekly charts (charts-block.js)')
const CB = read('assets/js/charts-block.js')
test('imports it stamped, and keys each board by kind', () => {
  assert.match(CB, /import \{ lastAnswer, keepAnswer \} from '\/assets\/js\/last-answer\.js\?v=ob-v\d+'/)
  assert.match(CB, /const KEPT = `charts:\$\{kind\}`/)
})
test('the kept board paints before the first fetch; the fresh one is kept, then painted as before', () => {
  const paintKept = CB.indexOf('const kept = lastAnswer(KEPT)')
  const firstFetch = CB.indexOf('let week = await getJson(`${API}/${kind}?history=1`)')
  assert.ok(paintKept > 0 && firstFetch > paintKept, 'kept read before the first fetch')
  assert.match(CB.slice(paintKept, firstFetch), /if \(kept && Array\.isArray\(kept\.rows\)\) \{\s*try \{\s*host\.innerHTML = weekBoardHtml\([\s\S]*keptShown = true\s*\} catch \(err\) \{[\s\S]*host\.innerHTML = '<p class="cb-empty">Loading the charts…<\/p>'/, 'a copy that will not paint is dropped, inside its own guard')
  assert.match(CB, /keepAnswer\(KEPT, week\)\s*host\.innerHTML = weekBoardHtml\(shown, week\.rows \|\| \[\], cur,/)
  const keep = CB.indexOf('keepAnswer(KEPT, week)')
  assert.ok(CB.indexOf('wireWeekPicker(root, {') > keep, 'the picker is wired on the fresh paint')
})
test('a failed refresh leaves the kept board up, saying it is from the last visit', () => {
  assert.match(CB, /if \(keptShown\) \{\s*host\.insertAdjacentHTML\('beforeend', '<p class="cb-empty">This is the chart from your last visit; it could not be refreshed just now\.'[\s\S]*?root\.dataset\.chartsState = ''\s*return\s*\}\s*host\.innerHTML = '<p class="cb-empty">The charts are unavailable right now\.'/)
})

console.log('\nthe #40HPW boards (members-board.js)')
const MB = read('assets/js/members-board.js')
const fn = MB.slice(MB.indexOf('export async function renderMembersBoards(root)'), MB.indexOf('export async function renderMembersWall()'))
test('imports it stamped; the kept boards paint in place of "Loading", before the fetch', () => {
  assert.match(MB, /import \{ lastAnswer, keepAnswer \} from '\/assets\/js\/last-answer\.js\?v=ob-v\d+'/)
  const kept = fn.indexOf("const kept = lastAnswer('hpw:boards')")
  const fetchAt = fn.indexOf('await Promise.all([')
  assert.ok(kept > 0 && fetchAt > kept)
  assert.match(fn.slice(kept, fetchAt), /if \(kept && kept\.week && kept\.all\) \{\s*try \{[\s\S]*paintStack\(root\)\s*keptShown = true\s*\} catch \(err\) \{[\s\S]*\}\s*\}\s*if \(!keptShown\) root\.innerHTML = '<p class="hpw-empty">Loading the boards…<\/p>'/, 'guarded, and Loading when nothing painted')
})
test('the fresh answer is kept, and the picker and share are wired only after it', () => {
  const keep = fn.indexOf("keepAnswer('hpw:boards', { week, all, ones })")
  assert.ok(keep > fn.indexOf('await Promise.all(['))
  assert.ok(fn.indexOf('wireWeekPicker(root, {') > keep && fn.indexOf('mountShare(weekEl') > keep)
  assert.equal((fn.match(/wireWeekPicker\(/g) || []).length, 1, 'wired once')
})
test('a failed refresh leaves the kept boards up, saying they are from the last visit', () => {
  assert.match(fn, /if \(keptShown\) \{\s*root\.insertAdjacentHTML\('beforeend', '<p class="hpw-empty">These are the boards from your last visit; they could not be refreshed just now\.'[\s\S]*?root\.dataset\.hpwState = ''\s*return\s*\}\s*root\.innerHTML = '<p class="hpw-empty">The boards are unavailable right now\.'/)
})

console.log(`\n${passed} passed`)

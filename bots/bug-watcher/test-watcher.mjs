// node test-watcher.mjs — the watcher files only genuine, signed reports.
import { finalizeEvent, generateSecretKey } from 'nostr-tools'
import { isGenuineReport } from './watcher.js'

let failures = 0
const check = (cond, msg) => { console.log(cond ? '  ok  ' : '  FAIL', msg); if (!cond) failures++ }

const sk = generateSecretKey()
// Through JSON, as a relay's event arrives: finalizeEvent marks its result
// verified with a symbol property, which object spread would carry along.
const report = (over = {}) => JSON.parse(JSON.stringify(finalizeEvent({
  kind: 1, created_at: 1796000000, tags: [['t', 'onlyboosts-alpha']], content: 'it broke', ...over,
}, sk)))

const good = report()
check(isGenuineReport({ ...good }), 'a signed, tagged kind 1 is filed')
check(!isGenuineReport({ ...good, content: 'forged' }), 'tampered content is refused')
check(!isGenuineReport({ ...good, id: '0'.repeat(64) }), 'a replay under another id is refused')
check(!isGenuineReport({ ...good, sig: '0'.repeat(128) }), 'a bad signature is refused')
check(!isGenuineReport(report({ tags: [['t', 'other']] })), 'another tag is refused')
check(!isGenuineReport(report({ kind: 7 })), 'another kind is refused')
check(!isGenuineReport(null) && !isGenuineReport('x'), 'junk is refused')

if (failures) { console.log(`\n${failures} FAILED`); process.exit(1) }
console.log('\nall passed')

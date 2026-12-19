// The LNURL callback host rule: which host a Lightning address's invoice
// request may go to. Two copies, the widget's (login-widget/src/lib/
// callbackHost.js, the browser's direct path) and the edge proxy's
// (functions/api/lnurl.js, the CORS fallback), which cannot import each
// other; every case runs on both, so the two cannot drift.
//
//   node scripts/test-lnurl-callback.mjs
import { callbackHostAllowed as widgetRule } from '../login-widget/src/lib/callbackHost.js'
import { callbackHostAllowed as edgeRule } from '../functions/api/lnurl.js'

const cases = [
  // The address's own host, and its subdomains.
  ['getalby.com', 'getalby.com', true],
  ['example.com', 'example.com', true],
  ['example.com', 'pay.example.com', true],
  ['EXAMPLE.com', 'Pay.Example.COM', true],
  // Wallet of Satoshi: its address domain only.
  ['walletofsatoshi.com', 'livingroomofsatoshi.com', true],
  ['example.com', 'livingroomofsatoshi.com', false],
  // Alby on someone's own domain (mattfinlay@phafe.com, 2026-12-19).
  ['phafe.com', 'getalby.com', true],
  ['example.org', 'getalby.com', true],
  // Exact match only: nothing that merely contains a trusted name.
  ['phafe.com', 'getalby.com.evil.com', false],
  ['phafe.com', 'evilgetalby.com', false],
  ['phafe.com', 'api.getalby.com', false],
  ['phafe.com', 'evil.com', false],
  ['phafe.com', 'phafe.com.evil.com', false],
  ['phafe.com', 'notphafe.com', false],
  ['example.com', 'example.com.', false],
  // Nothing to compare is a refusal.
  ['', 'getalby.com', false],
  ['phafe.com', '', false],
  [null, null, false],
]

let failed = 0
for (const [domain, host, want] of cases) {
  for (const [name, rule] of [['widget', widgetRule], ['edge', edgeRule]]) {
    const got = rule(domain, host)
    if (got !== want) {
      failed++
      console.error(`FAIL ${name}: ${domain} → ${host}: got ${got}, want ${want}`)
    }
  }
}
if (failed) { console.error(`${failed} failure(s)`); process.exit(1) }
console.log(`ok: ${cases.length} cases, each on both copies of the rule`)

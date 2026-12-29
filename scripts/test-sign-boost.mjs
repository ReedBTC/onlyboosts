#!/usr/bin/env node
/**
 * The signing oracle's validator, exercised against the real note template.
 *
 * ⚠️ THE INPUT IS THE SHIPPED BUILDER, NOT A FIXTURE. `buildExternalNoteTemplate`
 * lives in the widget source and this test imports it, so a tag added there
 * without being added to the endpoint's allowlist fails HERE rather than in
 * production, where the symptom is every site-signed note silently refused.
 * That coupling is the whole point of the test.
 *
 * Run: node scripts/test-sign-boost.mjs
 */
import assert from 'node:assert/strict'
import { boostRowFromEvent } from '../functions/api/v1/boosts/ingest.js'
import { validateBoostTemplate, validateDonationTemplate, validateTemplate, secretKeyFrom, overRateLimit, onRequestPost, cleanNoteText, fitFreeText, MAX_MESSAGE_BYTES as ORACLE_MESSAGE_BYTES } from '../functions/api/sign-boost.js'
import { verifyEvent, getPublicKey, nip19 } from '../functions/_shared/nostr-sign.js'
import { buildExternalNoteTemplate, buildDonationNoteTemplate, donationHeadline, sanitizeSenderName, MAX_SENDER_NAME_CHARS, resolveNoteFigure, FULL_CREDIT_NUM, FULL_CREDIT_DEN } from '../login-widget/src/lib/externalBoostagram.js'
import { SITE_SIGN_MAX_SATS } from '../login-widget/src/lib/siteSign.js'
import { BOOST_BANNER_URL, DONATION_BANNER_URL, DONATION_URL } from '../login-widget/src/lib/externalBoostagram.js'
import { buildLnurlComment } from '../login-widget/src/lib/externalBoostagram.js'
import { GIF_URL_RE, isGifUrl, withGif, splitGif, pickedGif, sliceWholeUrls } from '../login-widget/src/lib/gif.js'
import { withVoice } from '../login-widget/src/lib/voiceMessage.js'
import { MAX_MESSAGE_BYTES } from '../login-widget/src/lib/externalBoostagram.js'
import { readFileSync, existsSync } from 'node:fs'

let passed = 0
// ⚠️ AWAITS. It used to call fn() bare, so an async assertion that failed became
// an unhandled rejection AFTER the ✓ had already printed — a test that reports
// success and then crashes, which is worse than one that fails.
async function ok(label, fn) {
  await fn()
  passed++
  console.log(`  ✓ ${label}`)
}
function rejects(label, template, expected) {
  let message = null
  try { validateBoostTemplate(template) } catch (e) { message = e.message }
  assert.notEqual(message, null, `${label}: expected a rejection, got none`)
  if (expected) assert.match(message, expected, `${label}: wrong reason (${message})`)
  passed++
  console.log(`  ✓ ${label} — ${message}`)
}

// A real template, exactly as the modal builds one.
function realTemplate(over = {}) {
  return buildExternalNoteTemplate({
    paidSats: 1000,
    legsPaid: 2,
    legsTotal: 3,
    message: 'great episode',
    showTitle: 'Chad and Reeds Podcast',
    episodeTitle: '002. Idea Economy',
    podcastGuid: '7c6f7875-2b73-491e-b32c-e2c8d6e91d53',
    itemGuid: 'a1b2c3',
    bmbUrl: 'https://onlyboosts.social/episode/a1b2c3',
    ...over,
  })
}

console.log('\nThe real template passes:')
await ok('the shipped builder’s output validates unchanged', () => {
  const t = validateBoostTemplate(realTemplate())
  assert.equal(t.kind, 1)
  assert.equal(t.content, realTemplate().content)
})
await ok('every tag it emits is in the allowlist', () => {
  // The assertion above already proves it; this one names the failure so a
  // rejected new tag reads as "add it to ALLOWED_TAGS" rather than as a puzzle.
  const names = [...new Set(realTemplate().tags.map((t) => t[0]))].sort()
  assert.deepEqual(names, ['amount', 'client', 'i', 'k', 'r', 't'])
})
await ok('a boost with no message and no episode still validates', () => {
  validateBoostTemplate(realTemplate({ message: '', episodeTitle: '', itemGuid: '', bmbUrl: '' }))
})

// ─── The note says one number (Reed's calls, 2026-11-11) ───────────────────
// A partial boost with at least 90% of its sats landed may be posted at the
// amount the donor typed; then the text, the `amount` tag and the quoted
// receipt all carry that figure and the note says nothing about splits. Under
// the floor, or on the donor's choice, it carries what settled WITH the splits
// line. `resolveNoteFigure` is the rule and the modal reads nothing else, so
// its edges are held here, and each outcome is fed through the shipped
// builder to the oracle's validator.
console.log('\nThe note says one number:')
// The tag is millisats, as a string.
const amountOf = (t) => String(Number(t.tags.find((x) => x[0] === 'amount')?.[1]) / 1000)
function noteFor(args) {
  const fig = resolveNoteFigure(args)
  const t = realTemplate({
    paidSats: fig.sats,
    legsPaid: fig.short ? fig.landedLegs : args.legsTotal,
    legsTotal: args.legsTotal,
  })
  return { fig, t }
}
await ok('the floor is nine tenths, as two integers', () => {
  assert.equal(FULL_CREDIT_NUM, 9)
  assert.equal(FULL_CREDIT_DEN, 10)
})
await ok('7 of 8 splits with 3,302 of 3,333 landed: the note carries 3,333 and no splits line', () => {
  const { fig, t } = noteFor({ paidSats: 3302, intendedSats: 3333, legsPaid: 7, legsTotal: 8 })
  assert.deepEqual(fig, { eligible: true, full: true, sats: 3333, short: false, landedSats: 3302, landedLegs: 7 })
  assert.equal(amountOf(t), '3333')
  assert.match(t.content, /3,333 sats/)
  assert.equal(/splits paid/.test(t.content), false, 'a full figure beside a shortfall line is two claims')
  assert.equal(/3,302/.test(t.content), false)
  validateBoostTemplate(t)
})
await ok('the same boost on the donor\'s choice of "paid": 3,302 with the splits line', () => {
  const { fig, t } = noteFor({ paidSats: 3302, intendedSats: 3333, legsPaid: 7, legsTotal: 8, choice: 'paid' })
  assert.deepEqual(fig, { eligible: true, full: false, sats: 3302, short: true, landedSats: 3302, landedLegs: 7 })
  assert.equal(amountOf(t), '3302')
  assert.match(t.content, /7 of 8 splits paid/)
  validateBoostTemplate(t)
})
await ok('⚠️ under the floor there is no choice: 989 of 1,111 says 989 and 3 of 5', () => {
  for (const choice of ['intended', 'paid']) {
    const { fig, t } = noteFor({ paidSats: 989, intendedSats: 1111, legsPaid: 3, legsTotal: 5, choice })
    assert.deepEqual(fig, { eligible: false, full: false, sats: 989, short: true, landedSats: 989, landedLegs: 3 })
    assert.equal(amountOf(t), '989')
    assert.match(t.content, /3 of 5 splits paid/)
    validateBoostTemplate(t)
  }
})
await ok('the edge is exact: 900 of 1,000 qualifies, 899 does not', () => {
  assert.equal(resolveNoteFigure({ paidSats: 900, intendedSats: 1000, legsPaid: 1, legsTotal: 2 }).sats, 1000)
  assert.equal(resolveNoteFigure({ paidSats: 899, intendedSats: 1000, legsPaid: 1, legsTotal: 2 }).sats, 899)
  // No float is involved: 9 of 10 and 89 of 99 land on the right side.
  assert.equal(resolveNoteFigure({ paidSats: 9, intendedSats: 10, legsPaid: 1, legsTotal: 2 }).full, true)
  assert.equal(resolveNoteFigure({ paidSats: 89, intendedSats: 99, legsPaid: 1, legsTotal: 2 }).full, false)
})
await ok('a clean boost has one number and nothing to choose', () => {
  const { fig, t } = noteFor({ paidSats: 2100, intendedSats: 2100, legsPaid: 4, legsTotal: 4 })
  assert.deepEqual(fig, { eligible: false, full: false, sats: 2100, short: false, landedSats: 2100, landedLegs: 4 })
  assert.equal(/splits paid/.test(t.content), false)
})
await ok('⚠️ nothing settled is never full credit, and a donation never is', () => {
  assert.deepEqual(resolveNoteFigure({ paidSats: 0, intendedSats: 1000, legsPaid: 0, legsTotal: 3 }),
    { eligible: false, full: false, sats: 0, short: true, landedSats: 0, landedLegs: 0 })
  assert.equal(resolveNoteFigure({ paidSats: 950, intendedSats: 1000, legsPaid: 1, legsTotal: 2, donation: true }).sats, 950)
})
await ok('a paid total at or above the typed one is never a partial', () => {
  // A paid total at or above the intended one is not a partial at all.
  assert.equal(resolveNoteFigure({ paidSats: 1000, intendedSats: 1000, legsPaid: 2, legsTotal: 2 }).sats, 1000)
  assert.equal(resolveNoteFigure({ paidSats: 1200, intendedSats: 1000, legsPaid: 2, legsTotal: 2 }).sats, 1200)
  assert.equal(resolveNoteFigure({ paidSats: 1200, intendedSats: 1000, legsPaid: 2, legsTotal: 2 }).eligible, false)
})

// ⚠️ The Coordinator's sweep, 2026-11-12: split 1 failed and was paid from a
// phone wallet by QR, splits 2-5 were never answered for by the connected
// wallet. The QR payment is real, but it is not evidence the connected
// wallet sent anything, so the four unconfirmed splits must not count.
await ok('⚠️ a split paid from another wallet does not make unconfirmed splits count', () => {
  const qrOnly = resolveNoteFigure({ paidSats: 100, walletPaidSats: 0, intendedSats: 1000, legsPaid: 1, legsTotal: 5, unconfirmedSats: 900, legsUnconfirmed: 4 })
  assert.equal(qrOnly.landedSats, 100)
  assert.equal(qrOnly.landedLegs, 1)
  assert.equal(qrOnly.full, false)
  assert.equal(qrOnly.sats, 100)
  // One split the connected wallet itself confirmed is the evidence again.
  const alive = resolveNoteFigure({ paidSats: 300, walletPaidSats: 200, intendedSats: 1000, legsPaid: 2, legsTotal: 5, unconfirmedSats: 700, legsUnconfirmed: 3 })
  assert.equal(alive.landedSats, 1000)
  // A caller that passes no walletPaidSats keeps the old reading.
  assert.equal(resolveNoteFigure({ paidSats: 300, intendedSats: 1000, legsPaid: 2, legsTotal: 5, unconfirmedSats: 700, legsUnconfirmed: 3 }).landedSats, 1000)
})
await ok('⚠️ the modal hands the rule the connected wallet\'s own figure, and marks a QR payment', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../login-widget/src/components/ExternalBoostModal.jsx', import.meta.url), 'utf8')
  assert.match(src, /walletPaidSats, attested, donation, choice: noteFigure/)
  assert.match(src, /status: STATUS\.PAID, viaQr: true/)
  assert.match(src, /!l\.viaQr/)
})

// ─── Only a split that failed reduces the note (Reed's call, 2026-11-11) ───
// His own test boost: 333 sats to five splits, four confirmed, and the fifth
// (150 sats) timed out in the wallet and was on his node as paid. The note
// went out at 183 sats with "4 of 5 splits paid". A split the wallet was
// handed and did not answer for is unconfirmed, not unpaid; it counts toward
// the figure and the split count. The one guard: beside at least one
// confirmed split, since a boost with nothing confirmed is what an offline
// wallet looks like.
console.log('\nAn unconfirmed split is not a failed one:')
await ok('⚠️ Reed\'s boost: 183 confirmed and 150 unconfirmed of 333 says 333 and no splits line', () => {
  const { fig, t } = noteFor({ paidSats: 183, intendedSats: 333, legsPaid: 4, legsTotal: 5, unconfirmedSats: 150, legsUnconfirmed: 1 })
  // Not `eligible`: nothing failed, so there is no choice to offer.
  assert.deepEqual(fig, { eligible: false, full: false, sats: 333, short: false, landedSats: 333, landedLegs: 5 })
  assert.equal(amountOf(t), '333')
  assert.match(t.content, /333 sats/)
  assert.equal(/splits paid/.test(t.content), false)
  assert.equal(/183/.test(t.content), false)
  validateBoostTemplate(t)
})
await ok('the donor\'s choice cannot subtract it either: there is no lesser figure to pick', () => {
  const fig = resolveNoteFigure({ paidSats: 183, intendedSats: 333, legsPaid: 4, legsTotal: 5, unconfirmedSats: 150, legsUnconfirmed: 1, choice: 'paid' })
  assert.equal(fig.sats, 333)
  assert.equal(fig.short, false)
})
await ok('⚠️ with nothing confirmed, nothing counts: an offline wallet earns no figure', () => {
  assert.deepEqual(
    resolveNoteFigure({ paidSats: 0, intendedSats: 333, legsPaid: 0, legsTotal: 5, unconfirmedSats: 333, legsUnconfirmed: 5 }),
    { eligible: false, full: false, sats: 0, short: true, landedSats: 0, landedLegs: 0 })
})
// ⚠️ Reed's call, 2026-11-12: where the wallet confirmed nothing, the booster
// may look in their wallet and say the payments are there. That press is the
// one thing besides a wallet confirmation that makes unconfirmed splits count.
await ok('⚠️ the booster\'s own word: one unconfirmed split, attested, posts at the amount typed', () => {
  const args = { paidSats: 0, walletPaidSats: 0, intendedSats: 333, legsPaid: 0, legsTotal: 1, unconfirmedSats: 333, legsUnconfirmed: 1 }
  assert.equal(resolveNoteFigure(args).sats, 0)
  const { fig, t } = noteFor({ ...args, attested: true })
  assert.deepEqual(fig, { eligible: false, full: false, sats: 333, short: false, landedSats: 333, landedLegs: 1 })
  assert.equal(amountOf(t), '333')
  assert.equal(/splits paid/.test(t.content), false)
  validateBoostTemplate(t)
})
await ok('⚠️ attesting never restores a FAILED split: it comes off the figure as before', () => {
  // 1,000 over three splits: nothing confirmed, 600 unconfirmed, 400 failed.
  const { fig, t } = noteFor({ paidSats: 0, walletPaidSats: 0, intendedSats: 1000, legsPaid: 0, legsTotal: 3, unconfirmedSats: 600, legsUnconfirmed: 2, attested: true })
  assert.deepEqual(fig, { eligible: false, full: false, sats: 600, short: true, landedSats: 600, landedLegs: 2 })
  assert.match(t.content, /2 of 3 splits paid/)
})
await ok('only a literal true attests, and a donation attested is still never "full"', () => {
  const args = { paidSats: 0, walletPaidSats: 0, intendedSats: 500, legsPaid: 0, legsTotal: 1, unconfirmedSats: 500, legsUnconfirmed: 1 }
  for (const junk of [1, 'true', {}, null, undefined]) assert.equal(resolveNoteFigure({ ...args, attested: junk }).sats, 0)
  const d = resolveNoteFigure({ ...args, attested: true, donation: true })
  assert.equal(d.sats, 500)
  assert.equal(d.full, false)
})
await ok('⚠️ the modal sets `attested` from one press only, offered after the watch and never on a private boost', async () => {
  const { readFileSync } = await import('node:fs')
  const modal = readFileSync(new URL('../login-widget/src/components/ExternalBoostModal.jsx', import.meta.url), 'utf8')
  assert.equal(modal.match(/setAttested\(/g).length, 1)
  assert.match(modal, /\{canAttest && \([\s\S]{0,1400}?onClick=\{\(\) => setAttested\(true\)\}/)
  assert.match(modal, /const canAttest = phase === 'done' && noteRoute !== 'none' && watchSettled && !stillChecking\s*\n\s*&& !attested && unconfirmedCount > 0 && !unconfirmedCounted\s*\n\s*&& shareState !== 'signing' && shareState !== 'shared'/)
  // The press pays nothing and moves no split: UNCERTAIN stays UNCERTAIN.
  assert.equal(/setAttested[\s\S]{0,200}STATUS\./.test(modal.match(/onClick=\{\(\) => setAttested\(true\)\}[^\n]*/)[0]), false)
})
await ok('a failed split beside an unconfirmed one, above the floor: full by default, the lesser figure counts the unconfirmed', () => {
  // 1,000 over four splits: 600 confirmed, 350 unconfirmed, 50 failed.
  const args = { paidSats: 600, intendedSats: 1000, legsPaid: 2, legsTotal: 4, unconfirmedSats: 350, legsUnconfirmed: 1 }
  const a = noteFor(args)
  assert.deepEqual(a.fig, { eligible: true, full: true, sats: 1000, short: false, landedSats: 950, landedLegs: 3 })
  assert.equal(/splits paid/.test(a.t.content), false)
  const b = noteFor({ ...args, choice: 'paid' })
  assert.equal(amountOf(b.t), '950')
  assert.match(b.t.content, /3 of 4 splits paid/)
  validateBoostTemplate(b.t)
})
await ok('and below it: the failed split is the only one the note counts against the boost', () => {
  // 1,000 over four splits: 400 confirmed, 300 unconfirmed, 300 failed.
  const { fig, t } = noteFor({ paidSats: 400, intendedSats: 1000, legsPaid: 2, legsTotal: 4, unconfirmedSats: 300, legsUnconfirmed: 1 })
  assert.deepEqual(fig, { eligible: false, full: false, sats: 700, short: true, landedSats: 700, landedLegs: 3 })
  assert.equal(amountOf(t), '700')
  assert.match(t.content, /3 of 4 splits paid/)
  validateBoostTemplate(t)
})
await ok('the floor is measured on what landed, unconfirmed included', () => {
  const at = (paid, unc) => resolveNoteFigure({ paidSats: paid, intendedSats: 1000, legsPaid: 1, legsTotal: 3, unconfirmedSats: unc, legsUnconfirmed: 1 })
  assert.equal(at(500, 400).sats, 1000)
  assert.equal(at(500, 399).sats, 899)
})
await ok('junk in the unconfirmed arguments is zero, not NaN', () => {
  const fig = resolveNoteFigure({ paidSats: 500, intendedSats: 1000, legsPaid: 1, legsTotal: 2, unconfirmedSats: 'x', legsUnconfirmed: -3 })
  assert.equal(fig.sats, 500)
  assert.equal(fig.landedLegs, 1)
})

await ok('⚠️ the modal builds its note from this function and nothing else', async () => {
  const { readFileSync } = await import('node:fs')
  const modal = readFileSync(new URL('../login-widget/src/components/ExternalBoostModal.jsx', import.meta.url), 'utf8')
  assert.match(modal, /const credit = resolveNoteFigure\(\{\s*paidSats, intendedSats, legsPaid: paidCount, legsTotal: activeCount,\s*unconfirmedSats, legsUnconfirmed: unconfirmedCount, walletPaidSats, attested, donation, choice: noteFigure,\s*\}\)/)
  assert.match(modal, /const noteSats = credit\.sats\b/)
  assert.match(modal, /const noteShort = credit\.short\b/)
  assert.match(modal, /const landedSats = credit\.landedSats\b/)
  assert.match(modal, /const landedCount = credit\.landedLegs\b/)
  // The share handler: one figure into the receipt and the template alike,
  // and the real leg counts only beside the lesser figure.
  assert.match(modal, /const figure = \{ sats: noteSats, short: noteShort, paid: landedCount, total: activeCount \}/)
  assert.equal((modal.match(/paidSats: figure\.sats/g) || []).length, 2, 'the receipt and the note')
  assert.match(modal, /legsPaid: figure\.short \? figure\.paid : figure\.total/)
  assert.equal(/FULL_CREDIT/.test(modal), false, 'the floor lives in one file')
})
await ok('⚠️ the note publishes itself only after the watch, and never beside a failed split', async () => {
  const { readFileSync } = await import('node:fs')
  const modal = readFileSync(new URL('../login-widget/src/components/ExternalBoostModal.jsx', import.meta.url), 'utf8')
  // `stillChecking` alone is false on the first render of the done phase, a
  // commit before the watcher marks what it is about to check.
  assert.match(modal, /if \(!watchSettled \|\| stillChecking \|\| landedSats <= 0\) return\s*\n\s*if \(activeCount === 0 \|\| landedCount !== activeCount\) return/)
  assert.match(modal, /if \(pre && pre\.sats === landedSats && pre\.legs === activeCount\)/)
  assert.match(modal, /if \(targets\.length === 0\) \{ setWatchSettled\(true\); return \}/)
  // Retry and the other-wallet invoice stay on FAILED alone; an unconfirmed
  // split gains credit here, never a way to be paid twice.
  assert.match(modal, /return leg\?\.status === STATUS\.FAILED && !leg\?\.qr && !leg\?\.unpayable\n\}/)
  const repay = modal.slice(modal.indexOf('function canRepayLeg('), modal.indexOf('function canCheckLeg('))
  assert.ok(repay.length > 0 && repay.length < 2000, 'the retry guard was found')
  assert.equal(/STATUS\.UNCERTAIN/.test(repay.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')), false)
})

// ─── The typed "From" name (boost-login.md D15) ────────────────────────────
// The bot path is the ONLY one that carries a name, and the name is the one
// piece of donor-typed text that becomes a line of the bot's own prose. So it
// gets its own block: the validator has to keep accepting the note, and the
// line has to stay a line.
console.log('\nThe typed sender name rides in the body and nowhere else:')
await ok('a note carrying a From line still validates', () => {
  const t = validateBoostTemplate(realTemplate({ senderName: 'Reed' }))
  assert.match(t.content, /^👤 From Reed$/m)
})
await ok('it adds NO tag, so ALLOWED_TAGS is unaffected', () => {
  const withName = realTemplate({ senderName: 'Reed' }).tags
  const without = realTemplate({ senderName: '' }).tags
  assert.deepEqual(withName, without)
})
await ok('⚠️ it is never a p tag, an author claim or a proxy field', () => {
  // D2/D15: nothing can verify that the person named authorised a note signed
  // by a key they do not hold, so the name may not reach anything the index
  // credits. A `p` tag would also be refused by the oracle's allowlist, which
  // is the second line of defence rather than the first.
  const tags = realTemplate({ senderName: 'Reed' }).tags
  assert.equal(tags.some((t) => t[0] === 'p'), false)
  assert.equal(tags.some((t) => t.includes('Reed')), false)
})
await ok('⚠️ a newline in the name cannot add a line to the note', () => {
  // The body is read line by line by consumers including our own collector,
  // so a name carrying a newline could otherwise post a whole line of its own
  // under the bot's identity.
  const t = realTemplate({ senderName: 'Reed\n🎙️ Some Other Show\nhttps://evil.example' })
  const lines = t.content.split('\n').filter((l) => l.startsWith('👤 From '))
  assert.equal(lines.length, 1)
  // Flattened onto the one line it was given, and then cut by the cap — which
  // is why the URL cannot survive whole either.
  assert.equal(lines[0], '👤 From Reed 🎙️ Some Other Show https://evil.ex')
  validateBoostTemplate(t)
})
await ok('⚠️ a 📱 in the name cannot forge the attribution line', () => {
  // `clients.py#_VIA_RE` fills `client_via` from `📱 via <App>`. It `.search`es,
  // so line 1 wins today whatever the name says; stripping the emoji is what
  // keeps that true if the lines are ever reordered.
  const t = realTemplate({ senderName: '📱 via Fountain' })
  assert.equal(t.content.split('\n').filter((l) => l.includes('📱')).length, 1)
  // Line ONE again since the banner went (2026-12-28).
  assert.match(t.content.split('\n')[0], /📱 via onlyboosts\.social(?: · \d+ of \d+ splits paid)?$/)
})
await ok('the splits count rides the headline (Reed, 2026-12-29), and the oracle holds it to fewer paid than there were', () => {
  const t = realTemplate({ paidSats: 37, legsPaid: 6, legsTotal: 10 })
  assert.equal(t.content.split('\n')[0], '⚡Boosted 37 sats 📱 via onlyboosts.social · 6 of 10 splits paid')
  assert.ok(!t.content.includes('⚠️'))
  assert.equal(validateBoostTemplate(t).content, t.content)
  const link = ['https://onlyboosts.social/episode/a1b2c3']
  assert.equal(fitFreeText(t.content, 'boost', link), t.content)
  for (const bad of [' · 10 of 10 splits paid', ' · 11 of 10 splits paid', ' · 6 of 0 splits paid', ' · 6 of 10 splits paid!', ' · six of 10 splits paid']) {
    const forged = { ...t, content: t.content.replace(/ · 6 of 10 splits paid/, bad) }
    assert.throws(() => validateBoostTemplate(forged), /not a boost note/, bad)
  }
  // The second-line form of the first draft is not accepted.
  const old = { ...t, content: t.content.replace(' · 6 of 10 splits paid', '\n⚠️ 6 of 10 splits paid') }
  assert.throws(() => fitFreeText(old.content, 'boost', link))
})
await ok('the name is capped, and the cap is applied in the builder', () => {
  const long = 'x'.repeat(200)
  const t = realTemplate({ senderName: long })
  const line = t.content.split('\n').find((l) => l.startsWith('👤 From '))
  assert.equal(line.length, '👤 From '.length + MAX_SENDER_NAME_CHARS)
  validateBoostTemplate(t)
})
await ok('a blank or whitespace name emits no line at all', () => {
  for (const name of ['', '   ', '\n\n', undefined, null]) {
    assert.equal(realTemplate({ senderName: name }).content.includes('👤'), false)
  }
  assert.equal(sanitizeSenderName('  \n  '), '')
})

// ─── The opening: the boost line first, and the old banner still accepted ──
// The format of 2026-12-28 (Reed) has no banner: the boost line is line one and
// nothing may precede it. A visitor's cached widget can still send the old
// note, banner and all, so the old grammar stays accepted, read by its own
// rules; OLD_NOTE below is that note as the builder wrote it until that day.
console.log('\nThe boost line leads the note; the old bannered note still validates:')
const OLD_NOTE = [
  BOOST_BANNER_URL,
  '⚡Just boosted 1,000 sats 📱 via onlyboosts.social',
  '💬 "great show"',
  '',
  '🎙️ Some Show • Some Episode',
  'https://onlyboosts.social/episode/a1b2c3',
].join('\n')
const oldTemplate = () => ({ ...realTemplate(), content: OLD_NOTE })
await ok('the note opens with the boost line, no banner and no "Just"', () => {
  const lines = realTemplate().content.split('\n')
  assert.equal(lines[0], '⚡Boosted 1,000 sats 📱 via onlyboosts.social · 2 of 3 splits paid')
  assert.equal(realTemplate({ legsPaid: 3 }).content.split('\n')[0], '⚡Boosted 1,000 sats 📱 via onlyboosts.social', 'every split paid: no count')
  assert.ok(!realTemplate().content.includes(BOOST_BANNER_URL))
  assert.ok(!realTemplate().content.includes('🎙️'))
})
await ok('⚠️ the oracle accepts the note the shipped builder actually emits', () => {
  validateBoostTemplate(realTemplate())
  assert.equal(fitFreeText(realTemplate().content, 'boost', ['https://onlyboosts.social/episode/a1b2c3']), realTemplate().content)
})
rejects('⚠️ any OTHER text before the boost line', {
  ...realTemplate(),
  content: 'vote for me\n' + realTemplate().content,
}, /not a boost note/)
rejects('⚠️ a banner before the NEW boost line (the old opening is the old line only)', {
  ...realTemplate(),
  content: BOOST_BANNER_URL + '\n' + realTemplate().content,
}, /not a boost note/)
rejects('a lookalike banner from another host, old format', {
  ...oldTemplate(),
  content: OLD_NOTE.replace(BOOST_BANNER_URL, 'https://evil.example/x.png'),
}, /not a boost note/)
await ok('⚠️ every banner URL on this site names a file that ships (published notes carry them forever)', () => {
  const sources = ['login-widget/src/lib/externalBoostagram.js', 'functions/api/sign-boost.js', 'assets/js/nostr-text.js']
  const re = /https:\/\/onlyboosts\.social\/(assets\/note-banner-[A-Za-z0-9._-]+)/g
  const root = new URL('../', import.meta.url)
  for (const src of sources) {
    const found = [...readFileSync(new URL(src, root), 'utf8').matchAll(re)].map((m) => m[1])
    assert.ok(found.length > 0, `${src} names no onlyboosts.social banner`)
    for (const path of found) assert.ok(existsSync(new URL(path, root)), `${src}: ${path} does not exist`)
  }
  for (const url of [BOOST_BANNER_URL, DONATION_BANNER_URL]) {
    assert.ok(existsSync(new URL(url.replace('https://onlyboosts.social/', ''), root)), url)
  }
})
await ok('the old bannered note still validates and fits (a cached widget sends it)', () => {
  validateBoostTemplate(oldTemplate())
  validateBoostTemplate({ ...oldTemplate(), content: OLD_NOTE.replace(BOOST_BANNER_URL, 'https://i.nostr.build/iQ4vHJ88xTrGZ36eey9lWJ.png') })
  assert.equal(fitFreeText(OLD_NOTE, 'boost', ['https://onlyboosts.social/episode/a1b2c3']), OLD_NOTE)
})
await ok('the old bare "Just boosted" line with no banner still validates', () => {
  validateBoostTemplate({ ...oldTemplate(), content: OLD_NOTE.split('\n').slice(1).join('\n') })
})
await ok('⚠️ the old line in the new layout is refused by the grammar (each is whole, never mixed)', () => {
  const links = ['https://onlyboosts.social/episode/a1b2c3']
  assert.throws(() => fitFreeText(realTemplate().content.replace(/^⚡Boosted /, '⚡Just boosted '), 'boost', links), /not a boost note/)
  assert.throws(() => fitFreeText(OLD_NOTE.replace('⚡Just boosted', '⚡Boosted').split('\n').slice(1).join('\n'), 'boost', links), /not a boost note|unexpected text/)
})

console.log('\nThe oracle refuses to be a general-purpose signer:')
rejects('kind 0 (profile hijack)', { ...realTemplate(), kind: 0 }, /kind 1/)
rejects('kind 4 (a DM)', { ...realTemplate(), kind: 4 }, /kind 1/)
rejects('free text that is not a boost', { ...realTemplate(), content: 'vote for me' }, /not a boost note/)
rejects('the topic markers stripped', {
  ...realTemplate(),
  tags: realTemplate().tags.filter((t) => t[1] !== 'boostagram'),
}, /not a boost note/)

console.log('\nThe two tags that make it worth attacking:')
rejects('an e tag, which would make this REPLY to any note', {
  ...realTemplate(),
  tags: [...realTemplate().tags, ['e', 'f'.repeat(64)]],
}, /unsupported tag/)
rejects('a p tag, which would make this a mention blast', {
  ...realTemplate(),
  tags: [...realTemplate().tags, ['p', 'f'.repeat(64)]],
}, /unsupported tag/)

console.log('\nThe figure this index will read off the note:')
rejects('two amount tags', {
  ...realTemplate(),
  tags: [...realTemplate().tags, ['amount', '1']],
}, /invalid amount/)
// Built by the shipped builder, so the boost line and the tag agree and the
// cap is what refuses it (the line's figure must equal the tag's since
// 2026-12-13; a tag swapped on its own is refused for that first).
rejects('an amount above the cap', realTemplate({ paidSats: SITE_SIGN_MAX_SATS + 1 }), /invalid amount/)
// ⚠️ THE ONE THING PINNING THE TWO COPIES OF THE CAP TOGETHER. The endpoint's
// `MAX_AMOUNT_MSAT` and the widget's `SITE_SIGN_MAX_SATS` live in files that
// cannot import each other, so this pair of assertions is the enforcement. If
// it fails, the modal is either promising a note it cannot get signed or
// refusing one it could.
await ok('the widget\u2019s declared cap is exactly the endpoint\u2019s', () => {
  validateBoostTemplate(realTemplate({ paidSats: SITE_SIGN_MAX_SATS }))
})

// ⚠️ THE BOOST LINE IS MATCHED WHOLE (2026-12-13). Only its opening was
// checked before, and a caller signed 1,054 characters of its own words on it.
console.log('\nThe boost line is the builder\u2019s, whole, and states the tag\u2019s figure:')
await ok('the shipped builder\u2019s line validates at every grouping', () => {
  for (const sats of [21, 999, 1000, 2100, 69420, 1000000, SITE_SIGN_MAX_SATS]) validateBoostTemplate(realTemplate({ paidSats: sats }))
})
const withLine = (line) => {
  const t = realTemplate()
  const lines = t.content.split('\n')
  lines[0] = line
  return { ...t, content: lines.join('\n') }
}
// The old note's line, for the old grammar a cached widget still sends.
const withOldLine = (line) => ({ ...oldTemplate(), content: OLD_NOTE.replace('⚡Just boosted 1,000 sats 📱 via onlyboosts.social', line) })
rejects('⚠️ free text after the opening (the page a caller could sign)', withLine('⚡Boosted ' + 'any words a caller likes, '.repeat(40)), /not a boost note/)
rejects('⚠️ the same on the old line', withOldLine('⚡Just boosted ' + 'any words a caller likes, '.repeat(40)), /not a boost note/)
rejects('words after the attribution', withLine('⚡Boosted 1,000 sats 📱 via onlyboosts.social and vote for me'), /not a boost note/)
rejects('another app named in the attribution', withLine('⚡Boosted 1,000 sats 📱 via evil.example'), /not a boost note/)
rejects('a figure grouped some other way', withLine('⚡Boosted 1.000 sats 📱 via onlyboosts.social'), /not a boost note/)
rejects('a figure with no grouping', withLine('⚡Boosted 1000 sats 📱 via onlyboosts.social'), /not a boost note/)
rejects('⚠️ a line that states a different figure from the tag', withLine('⚡Boosted 5,000,000 sats 📱 via onlyboosts.social'), /invalid amount/)
rejects('⚠️ the same on the old line', withOldLine('⚡Just boosted 5,000,000 sats 📱 via onlyboosts.social'), /invalid amount/)
rejects('the tag changed alone', {
  ...realTemplate(),
  tags: realTemplate().tags.map((t) => (t[0] === 'amount' ? ['amount', '2000000'] : t)),
}, /invalid amount/)
await ok('the old un-bannered line is held to the same shape', () => {
  const bare = (t) => ({ ...t, content: t.content.split('\n').slice(1).join('\n') })
  validateBoostTemplate(bare(oldTemplate()))
  assert.throws(() => validateBoostTemplate(bare(withOldLine('⚡Just boosted 1,000 sats 📱 via onlyboosts.social!'))), /not a boost note/)
})

rejects('a non-integer amount', {
  ...realTemplate(),
  tags: realTemplate().tags.map((t) => (t[0] === 'amount' ? ['amount', '1.5e6'] : t)),
}, /invalid amount/)
rejects('a negative amount', {
  ...realTemplate(),
  tags: realTemplate().tags.map((t) => (t[0] === 'amount' ? ['amount', '-1000'] : t)),
}, /invalid amount/)

console.log('\nWhat gets published under our own name:')
rejects('a javascript: url in an r tag', {
  ...realTemplate(),
  tags: realTemplate().tags.map((t) => (t[0] === 'r' ? ['r', 'javascript:alert(1)'] : t)),
}, /unsupported url/)
rejects('someone else’s client attribution', {
  ...realTemplate(),
  tags: realTemplate().tags.map((t) => (t[0] === 'client' ? ['client', 'evil.example'] : t)),
}, /unsupported client/)

console.log('\nSize and time:')
rejects('content past the cap', { ...realTemplate(), content: '⚡Boosted ' + 'x'.repeat(3000) }, /invalid content/)
rejects('a tag item past the cap', {
  ...realTemplate(),
  tags: [...realTemplate().tags, ['t', 'x'.repeat(600)]],
}, /invalid tags/)
rejects('a back-dated note', { ...realTemplate(), created_at: Math.floor(Date.now() / 1000) - 4000 }, /created_at/)
rejects('a post-dated note', { ...realTemplate(), created_at: Math.floor(Date.now() / 1000) + 4000 }, /created_at/)

console.log('\nThe key:')
await ok('an nsec is accepted', () => {
  const bytes = new Uint8Array(32).fill(9)
  assert.deepEqual(secretKeyFrom(nip19.nsecEncode(bytes)), bytes)
})
await ok('64-char hex is accepted', () => {
  assert.deepEqual(secretKeyFrom('0a'.repeat(32)), new Uint8Array(32).fill(10))
})
await ok('anything else reads as unconfigured, not as an error', () => {
  for (const v of ['', '   ', 'hunter2', 'npub1xxx', undefined, null, 42]) {
    assert.equal(secretKeyFrom(v), null)
  }
})

console.log('\nEnd to end, through the handler:')
const SK = new Uint8Array(32).fill(3)

// A KV namespace, near enough: get/put over a Map. The real one is eventually
// consistent, which this cannot model and which the endpoint's comment is
// honest about — the limiter is friction rather than a boundary.
function fakeKV(store = new Map()) {
  return {
    store,
    get: async (k) => (store.has(k) ? store.get(k) : null),
    put: async (k, v) => { store.set(k, v) },
  }
}
function envWith(over = {}) {
  return {
    BOOSTBOT_NSEC: nip19.nsecEncode(SK),
    SIGN_RATELIMIT: fakeKV(),
    ...over,
  }
}
function post(body, env = envWith()) {
  return onRequestPost({
    request: new Request('https://onlyboosts.social/api/sign-boost', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'CF-Connecting-IP': '203.0.113.7' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    env,
  })
}

const res = await post(realTemplate())
assert.equal(res.status, 200)
const { event } = await res.json()
await ok('the signed event verifies', () => assert.equal(verifyEvent(event), true))
await ok('it is signed by the configured key and nothing else', () => {
  assert.equal(event.pubkey, getPublicKey(SK))
})
await ok('the amount tag survives signing unchanged', () => {
  assert.equal(event.tags.find((t) => t[0] === 'amount')[1], '1000000')
})
await ok('the response is never cached', () => {
  assert.equal(res.headers.get('cache-control'), 'no-store')
})

const noKey = await post(realTemplate(), envWith({ BOOSTBOT_NSEC: '' }))
await ok('no key configured answers 503, so the feature is simply off', () => {
  assert.equal(noKey.status, 503)
})

// ⚠️ The one that would otherwise ship silently. An in-memory counter is
// per-isolate on Cloudflare and is no limit at all, so a missing binding must
// not degrade to "unlimited".
const noLimiter = await post(realTemplate(), envWith({ SIGN_RATELIMIT: undefined }))
await ok('no counter bound answers 503 rather than running unrated', () => {
  assert.equal(noLimiter.status, 503)
})

const brokenLimiter = await post(realTemplate(), envWith({
  SIGN_RATELIMIT: { get: async () => { throw new Error('kv down') }, put: async () => {} },
}))
await ok('a counter that throws answers 503, not an unrated 200', () => {
  assert.equal(brokenLimiter.status, 503)
})

const notAKV = await post(realTemplate(), envWith({ SIGN_RATELIMIT: 'true' }))
await ok('a plain text variable is not mistaken for a namespace', () => {
  assert.equal(notAKV.status, 503)
})

// The counter, exercised directly so the window boundary doesn't cost a minute.
console.log('\nThe rate limiter:')
const kv = fakeKV()
const T0 = 1_800_000_000_000
await ok('the first five requests in a window pass', async () => {
  for (let i = 0; i < 5; i++) {
    assert.equal(await overRateLimit(kv, '203.0.113.7', T0), false, `request ${i + 1}`)
  }
})
await ok('the sixth is refused', async () => {
  assert.equal(await overRateLimit(kv, '203.0.113.7', T0), true)
})
await ok('a different address has its own count', async () => {
  assert.equal(await overRateLimit(kv, '198.51.100.4', T0), false)
})
await ok('the next window starts clean', async () => {
  assert.equal(await overRateLimit(kv, '203.0.113.7', T0 + 60_000), false)
})
await ok('the key expires on its own, so nothing accumulates', async () => {
  const seen = fakeKV()
  await overRateLimit(seen, '203.0.113.7', T0)
  // put() is called with a TTL that outlives the window; KV's floor is 60s.
  assert.equal([...seen.store.keys()][0], `sign-boost:203.0.113.7:${Math.floor(T0 / 1000 / 60)}`)
})

// ⚠️ Filled at the CURRENT window, not at T0. The handler reads its own clock,
// so a counter spent in some other minute is a counter it never looks at — the
// first version of this test asserted 429 and got a clean 200.
const spent = fakeKV()
for (let i = 0; i < 5; i++) await overRateLimit(spent, '203.0.113.7', Date.now())
const limited = await post(realTemplate(), envWith({ SIGN_RATELIMIT: spent }))
await ok('over the limit the handler answers 429 and signs nothing', () => {
  assert.equal(limited.status, 429)
})

const badJson = await post('{not json')
await ok('malformed JSON answers 400, not 500', () => assert.equal(badJson.status, 400))

const rejected = await post({ ...realTemplate(), kind: 0 })
await ok('a refused template answers 400 and signs nothing', async () => {
  assert.equal(rejected.status, 400)
})


// ─── The donation family ───────────────────────────────────────────────────
//
// ⚠️ THE POINT OF THESE IS THAT THE TWO FAMILIES ARE DISJOINT. A donation note
// is not a boost note with fields left out: it must be refused by the boost
// validator and a boost note must be refused by the donation one, or the looser
// looking shape becomes a way around the stricter one. Every template below is
// built by the SHIPPED builder, so a drift between the widget's constants and
// the Function's restatements fails here rather than in production.

function donation(over = {}) {
  return buildDonationNoteTemplate({ paidSats: 2100, message: 'thanks', ...over })
}

await ok('the shipped donation builder validates', () => {
  const t = validateTemplate(donation())
  assert.equal(t.kind, 1)
  assert.equal(t.content, donation().content)
})

await ok('the headline the Function pins is the one shipped, first, with no banner', () => {
  const lines = donation({ paidSats: 2100 }).content.split('\n')
  assert.equal(lines[0], donationHeadline(2100))
  assert.equal(lines[0], '⚡Donated 2,100 sats to OnlyBoosts 📱 via onlyboosts.social')
  assert.deepEqual(lines, [lines[0], '', 'thanks', '', DONATION_URL])
  assert.equal(fitFreeText(donation().content, 'donation'), donation().content)
})

// The donation note a cached widget still sends: banner, old line, quoted message.
const OLD_DONATION = [DONATION_BANNER_URL, '⚡Just donated 2,100 sats to OnlyBoosts 📱 via onlyboosts.social', '💬 "thanks"', '', DONATION_URL].join('\n')
await ok('the old donation note still validates, both banners, as a donation', () => {
  for (const banner of [DONATION_BANNER_URL, 'https://i.nostr.build/QoXlTuDurz3b4EqNefAzoC.png']) {
    const old = { ...donation(), content: OLD_DONATION.replace(DONATION_BANNER_URL, banner) }
    assert.equal(validateTemplate(old).content, old.content)
    assert.equal(fitFreeText(old.content, 'donation'), old.content)
  }
  // The old line without its banner never was a donation note.
  assert.throws(() => validateDonationTemplate({ ...donation(), content: OLD_DONATION.split('\n').slice(1).join('\n') }), /not a donation note/)
})

await ok('the dispatcher routes by opening line, with no fallback', () => {
  // A donation reaching the boost validator, and a boost reaching the donation
  // one, must BOTH be refused. If either passed, `validateTemplate` picking the
  // wrong family would be silent.
  assert.throws(() => validateBoostTemplate(donation()))
  assert.throws(() => validateDonationTemplate(realTemplate()))
})

await ok('a donation carries none of the three markers that make it a boost', () => {
  const names = donation().tags.map((t) => t[0])
  for (const forbidden of ['amount', 'i', 'k']) {
    assert.equal(names.includes(forbidden), false, `donation note carries ${forbidden}`)
  }
  const topics = donation().tags.filter((t) => t[0] === 't').map((t) => t[1])
  for (const forbidden of ['boost', 'boostagram', 'value4value']) {
    assert.equal(topics.includes(forbidden), false, `donation note carries t=${forbidden}`)
  }
})

await ok('a boost topic tag smuggled onto a donation is refused', () => {
  // `t` IS an allowed tag name here, so the allowlist alone does not stop this.
  // Without the explicit refusal a caller could put a fabricated boost into
  // this index under the bot identity.
  for (const topic of ['boost', 'boostagram', 'value4value']) {
    const t = donation()
    t.tags = [...t.tags, ['t', topic]]
    assert.throws(() => validateTemplate(t), /unsupported topic/)
  }
})

await ok('an amount tag on a donation is refused by the allowlist', () => {
  const t = donation()
  t.tags = [...t.tags, ['amount', '2100000']]
  assert.throws(() => validateTemplate(t), /unsupported tag/)
})

await ok('a donation may point only at the site itself', () => {
  const t = donation()
  t.tags = t.tags.map((tag) => (tag[0] === 'r' ? ['r', 'https://evil.example/'] : tag))
  assert.throws(() => validateTemplate(t), /unsupported url/)
  assert.equal(donation().tags.find((tag) => tag[0] === 'r')[1], DONATION_URL)
})

await ok('the headline is matched whole, so nothing may precede or follow it', () => {
  const t = donation()
  t.content = t.content.replace(donationHeadline(2100), donationHeadline(2100) + ' and also')
  // The headline is the first line now, so a changed one no longer routes as
  // a donation at all: refused either way, and by the donation validator too.
  assert.throws(() => validateTemplate(t), /not a (donation|boost) note/)
  assert.throws(() => validateDonationTemplate(t), /not a donation note/)
  // ⚠️ Prepending text does not merely break the donation match, it routes the
  // template to the BOOST validator (the dispatcher keys on the first line), so
  // the refusal arrives under that family's wording. Either way nothing signs,
  // which is the property being asserted; pinning the message here would be
  // pinning which validator happened to answer.
  const t2 = donation()
  t2.content = 'free text\n' + t2.content
  assert.throws(() => validateTemplate(t2))
  assert.throws(() => validateDonationTemplate(t2), /not a donation note/)
})

await ok('the donation cap is the boost cap, read out of the headline', () => {
  // ⚠️ The figure has no tag to live in, so the cap is only as good as the
  // headline match. Same number as SITE_SIGN_MAX_SATS, one sat apart.
  validateTemplate(donation({ paidSats: SITE_SIGN_MAX_SATS }))
  assert.throws(() => validateTemplate(donation({ paidSats: SITE_SIGN_MAX_SATS + 1 })), /invalid amount/)
  assert.throws(() => validateTemplate(donation({ paidSats: 0 })), /invalid amount/)
})

await ok('a donation carries the typed name as prose and never as a tag', () => {
  const t = donation({ senderName: 'Reed' })
  validateTemplate(t)
  assert.match(t.content, /^👤 From Reed$/m)
  assert.equal(t.tags.some((tag) => tag[0] === 'p'), false)
  assert.equal(t.tags.some((tag) => tag.includes('Reed')), false)
})

// ─── A GIF in the boost (2026-11-12) ───────────────────────────────────────
// The picker's GIF is one link on the message's last line (gif.js#withGif).
// The note puts it under the quoted words and describes it in one `imeta`
// tag; the oracle admits that tag in exactly the builder's shape and only for
// a link the note's own text carries. The item below is a search result as
// the API returned it on 2026-11-12, less the fields nothing here reads.
console.log('\nA GIF in the boost:')
const GIF_ID = '7dc051d7361c238f30954c360077e1357e716b52070a753ce9829f385729ce19.gif'
const GIF_ITEM = {
  id: GIF_ID,
  url: `https://gifs.nostr.build/${GIF_ID}`,
  width: 450, height: 244, frames: 25, duration: 2.5, bytes: 1021553, format: 'gif',
  title: 'The Mask thanking you repeatedly',
  mp4: `https://gifs.nostr.build/mp4/orig/${GIF_ID}`,
  previews: {
    w240: { width: 240, height: 130, animated: `https://gifs.nostr.build/anim/w240/${GIF_ID}`, still: `https://gifs.nostr.build/still/w240/${GIF_ID}` },
  },
}
const GIF = pickedGif(GIF_ITEM)
const withIt = (over = {}) => realTemplate({ message: withGif('great episode', GIF.url), gif: GIF, ...over })
const imetaOf = (t) => t.tags.filter((tag) => tag[0] === 'imeta')
function swapImeta(t, fn) {
  const copy = { ...t, tags: t.tags.map((tag) => tag.slice()) }
  const at = copy.tags.findIndex((tag) => tag[0] === 'imeta')
  const next = fn(copy.tags[at])
  if (next) copy.tags[at] = next
  return copy
}

await ok('the message and its GIF are one string, and split back apart', () => {
  assert.equal(withGif('  hello  ', GIF.url), `hello\n${GIF.url}`)
  assert.equal(withGif('', GIF.url), GIF.url)
  assert.equal(withGif('hello', ''), 'hello')
  assert.equal(withGif('hello', 'https://example.com/a.gif'), 'hello', 'only a link from the GIF library is appended')
  assert.deepEqual(splitGif(`hello\n${GIF.url}`), { text: 'hello', gifUrl: GIF.url })
  assert.deepEqual(splitGif(GIF.url), { text: '', gifUrl: GIF.url })
  assert.deepEqual(splitGif(`two\nlines\n${GIF.url}`), { text: 'two\nlines', gifUrl: GIF.url })
  // Not the last line, or not the whole of it: it is ordinary text.
  assert.deepEqual(splitGif(`${GIF.url}\nhello`), { text: `${GIF.url}\nhello`, gifUrl: '' })
  assert.deepEqual(splitGif(`see ${GIF.url}`), { text: `see ${GIF.url}`, gifUrl: '' })
})
await ok('a preview or a video address is never taken for the GIF', () => {
  for (const u of [GIF_ITEM.mp4, GIF_ITEM.previews.w240.animated, GIF_ITEM.previews.w240.still,
    `http://gifs.nostr.build/${GIF_ID}`, `https://gifs.nostr.build.evil.example/${GIF_ID}`,
    `https://gifs.nostr.build/${GIF_ID}?x=1`, `https://gifs.nostr.build/${GIF_ID}#x`, 'https://gifs.nostr.build/a.png']) {
    assert.equal(isGifUrl(u), false, u)
    assert.equal(pickedGif({ ...GIF_ITEM, url: u }), null, u)
  }
  assert.equal(isGifUrl(GIF.url), true)
  assert.equal(isGifUrl(GIF.url.replace(/\.gif$/, '.webp')), true)
})
await ok('the picked item keeps the link, the size, the type and the small preview', () => {
  assert.deepEqual(GIF, {
    url: GIF_ITEM.url, width: 450, height: 244, format: 'gif', title: 'The Mask thanking you repeatedly',
    animated: GIF_ITEM.previews.w240.animated, still: GIF_ITEM.previews.w240.still,
  })
})
await ok('the oracle’s copy of the link pattern is the widget’s', () => {
  const src = readFileSync(new URL('../functions/api/sign-boost.js', import.meta.url), 'utf8')
  const m = /const GIF_IMETA_URL_RE = \/\^url \((.+)\)\$\/\n/.exec(src)
  assert.ok(m, 'GIF_IMETA_URL_RE is no longer where this test reads it')
  assert.equal(`^${m[1]}$`, GIF_URL_RE.source)
})
await ok('the note carries the GIF on its own line under the words', () => {
  const t = withIt()
  const lines = t.content.split('\n')
  const at = lines.indexOf('great episode')
  assert.notEqual(at, -1)
  assert.equal(lines[at + 1], GIF.url)
  assert.equal(lines[at + 2], '', 'and a blank line still parts the message from the link')
  assert.equal(t.content.split(GIF.url).length, 2, 'once')
  assert.equal(t.content.includes(`${GIF.url}"`), false)
})
await ok('and describes it in one four-item imeta tag, which the oracle signs', () => {
  const t = withIt()
  assert.deepEqual(imetaOf(t), [['imeta', `url ${GIF.url}`, 'm image/gif', 'dim 450x244']])
  const v = validateBoostTemplate(t)
  assert.deepEqual(v.tags, t.tags)
  assert.equal(v.content, t.content)
})
await ok('a GIF with no words is a note with the link and no empty quotation', () => {
  const t = withIt({ message: withGif('', GIF.url) })
  assert.equal(t.content.includes('💬'), false)
  assert.ok(t.content.split('\n').includes(GIF.url))
  assert.equal(imetaOf(t).length, 1)
  validateBoostTemplate(t)
})
await ok('a WebP is tagged as one', () => {
  const url = GIF.url.replace(/\.gif$/, '.webp')
  const g = pickedGif({ ...GIF_ITEM, url, format: 'webp' })
  const t = withIt({ message: withGif('hi', url), gif: g })
  assert.equal(imetaOf(t)[0][2], 'm image/webp')
  validateBoostTemplate(t)
})
await ok('no tag is written for a GIF that is not the one in the message, or has no size', () => {
  const other = { ...GIF, url: GIF.url.replace('7dc0', '0000') }
  assert.deepEqual(imetaOf(withIt({ gif: other })), [])
  assert.deepEqual(imetaOf(withIt({ gif: { ...GIF, width: 0 } })), [])
  assert.deepEqual(imetaOf(withIt({ gif: null })), [])
  assert.deepEqual(imetaOf(withIt({ message: 'great episode' })), [], 'the GIF was removed; the object alone says nothing')
  // The link still rides as text, and the note is as valid as before.
  validateBoostTemplate(withIt({ gif: null }))
})
await ok('a donation carries the GIF the same way, and validates', () => {
  const t = donation({ message: withGif('thanks', GIF.url), gif: GIF })
  const lines = t.content.split('\n')
  assert.equal(lines[lines.indexOf('thanks') + 1], GIF.url)
  assert.deepEqual(imetaOf(t), [['imeta', `url ${GIF.url}`, 'm image/gif', 'dim 450x244']])
  const v = validateTemplate(t)
  assert.deepEqual(v.tags, t.tags)
})
rejects('two imeta tags', (() => { const t = withIt(); return { ...t, tags: [...t.tags, imetaOf(t)[0]] } })(), /invalid gif/)
rejects('an imeta for a link the note does not show',
  swapImeta(withIt(), (tag) => [tag[0], tag[1].replace('7dc0', '0000'), tag[2], tag[3]]), /invalid gif/)
rejects('an imeta for a link that is only part of a line', (() => {
  const t = withIt()
  return { ...t, content: t.content.replace(`\n${GIF.url}\n`, `\nsee ${GIF.url} here\n`) }
})(), /invalid gif/)
rejects('an imeta for another host',
  swapImeta({ ...withIt(), content: withIt().content.replace(GIF.url, 'https://example.com/a.gif') },
    (tag) => [tag[0], 'url https://example.com/a.gif', tag[2], tag[3]]), /invalid gif/)
rejects('an imeta for a preview address',
  swapImeta({ ...withIt(), content: withIt().content.replace(GIF.url, GIF.animated) },
    (tag) => [tag[0], `url ${GIF.animated}`, tag[2], tag[3]]), /invalid gif/)
rejects('an imeta with a fifth item', swapImeta(withIt(), (tag) => [...tag, 'alt x']), /invalid/)
rejects('an imeta with only the link', swapImeta(withIt(), (tag) => tag.slice(0, 2)), /invalid gif/)
rejects('an imeta naming another type', swapImeta(withIt(), (tag) => [tag[0], tag[1], 'm text/html', tag[3]]), /invalid gif/)
rejects('an imeta with a size that is not one', swapImeta(withIt(), (tag) => [tag[0], tag[1], tag[2], 'dim 0x244']), /invalid gif/)
rejects('an imeta with its items in another order', swapImeta(withIt(), (tag) => [tag[0], tag[2], tag[1], tag[3]]), /invalid gif/)
await ok('a donation’s imeta is held to the same rule', () => {
  const t = donation({ message: withGif('thanks', GIF.url), gif: GIF })
  assert.throws(() => validateTemplate(swapImeta(t, (tag) => [tag[0], tag[1].replace('7dc0', '0000'), tag[2], tag[3]])), /invalid gif/)
  assert.throws(() => validateTemplate({ ...t, tags: [...t.tags, imetaOf(t)[0]] }), /invalid gif/)
})
await ok('the Lightning comment carries the GIF whole or not at all', () => {
  const msg = withGif('great episode', GIF.url)
  assert.equal(buildLnurlComment({ descriptorUrl: '', message: msg, commentAllowed: 255 }), msg)
  // 13 characters of words, a line break, 93 of link: 107. One short drops the link.
  assert.equal(msg.length, 107)
  assert.equal(buildLnurlComment({ descriptorUrl: '', message: msg, commentAllowed: 107 }), msg)
  assert.equal(buildLnurlComment({ descriptorUrl: '', message: msg, commentAllowed: 106 }), 'great episode')
  assert.equal(buildLnurlComment({ descriptorUrl: '', message: msg, commentAllowed: 20 }), 'great episode')
  assert.equal(buildLnurlComment({ descriptorUrl: '', message: GIF.url, commentAllowed: 50 }), '')
  // Beside the receipt link: the receipt first, then as much as fits whole.
  const box = 'https://boostbox.example/b/1'
  const full = buildLnurlComment({ descriptorUrl: box, message: msg, commentAllowed: 255 })
  assert.ok(full.endsWith(` ${msg}`))
  const tight = buildLnurlComment({ descriptorUrl: box, message: msg, commentAllowed: full.length - 1 })
  assert.equal(tight, full.slice(0, full.length - GIF.url.length - 1))
  const none = buildLnurlComment({ descriptorUrl: box, message: GIF.url, commentAllowed: 60 })
  assert.equal(none.includes('gifs.nostr.build'), false)
  assert.equal(none.endsWith(' '), false)
})
await ok('a cut that lands outside any link is still a plain cut', () => {
  assert.equal(sliceWholeUrls('hello world', 5), 'hello')
  assert.equal(sliceWholeUrls(`${GIF.url} and more`, GIF.url.length + 4), `${GIF.url} and`)
  assert.equal(sliceWholeUrls('hello', 0), '')
})
await ok('a mention the cut would land in is dropped whole, never cut mid-npub (2026-12-21)', () => {
  const npub = 'npub1nmd7u4f5ewsjn6wp4zd9pc4jnadtmluanfhm2g0xryrdga7e7xxq0as4ck'
  const msg = `thanks nostr:${npub} for the show`
  for (let n = 'thanks '.length + 1; n < 'thanks '.length + 'nostr:'.length + npub.length; n++) {
    assert.equal(sliceWholeUrls(msg, n), 'thanks', `cut at ${n}`)
  }
  const whole = 'thanks '.length + 'nostr:'.length + npub.length
  assert.equal(sliceWholeUrls(msg, whole), `thanks nostr:${npub}`)
  assert.equal(sliceWholeUrls(`nostr:nprofile1qqsabc and more`, 12), '')
  // Through the LNURL comment, the one caller: a short commentAllowed.
  const c = buildLnurlComment({ descriptorUrl: '', message: msg, commentAllowed: 40 })
  assert.equal(c, 'thanks')
})

// The Coordinator's review after the Primal worm, 2026-12-10: the text this
// key signs is cleaned of script-running schemes and invisible characters,
// and its free text is bounded by the note's own grammar.
console.log('\nThe text the bot key signs:')
await ok('cleanNoteText: a script-running scheme loses its colon, however it is spelled', () => {
  assert.equal(cleanNoteText('javascript:alert(1)//HTTPs://player.twitch.tv/abc'), 'javascript :alert(1)//HTTPs://player.twitch.tv/abc')
  assert.equal(cleanNoteText('x JaVaScRiPt:go'), 'x JaVaScRiPt :go')
  assert.equal(cleanNoteText('java\u200bscript:go'), 'javascript :go', 'a zero-width split is joined, then caught')
  assert.equal(cleanNoteText('"data:text/html,<b>"'), '"data :text/html,<b>"')
  assert.equal(cleanNoteText('vbscript :x'), 'vbscript :x')
  assert.equal(cleanNoteText('java\tscript:x'), 'java script:x', 'a tab is a space, which no URL parser reads as a scheme')
})
await ok('cleanNoteText: links, nostr: and lightning:, line breaks and emoji are left alone', () => {
  const keep = 'https://a.example/x:y?z=1 nostr:npub1abc lightning:lnbc1 metadata:fine\nline two 👨\u200d👩\u200d👧 ok'
  assert.equal(cleanNoteText(keep), keep)
})
await ok('cleanNoteText: bidi overrides, zero-width spaces, soft hyphens, BOM, tag characters and controls go', () => {
  assert.equal(cleanNoteText('a\u202Eb\u2066c\u200Bd\u00ADe\uFEFFf\u{E0041}g'), 'abcdefg')
  assert.equal(cleanNoteText('a\u0000b\u0007c\u2028d'), 'a b c d')
  assert.equal(cleanNoteText('a\u200Db'), 'ab', 'a joiner between two ASCII letters is no emoji')
})
await ok('the oracle restates the widget\'s message cap', () => assert.equal(ORACLE_MESSAGE_BYTES, MAX_MESSAGE_BYTES))
await ok('every note the shipped builders write passes the grammar', () => {
  const pk = getPublicKey(SK)
  const id = 'a'.repeat(64)
  const voice = 'https://blossom.primal.net/' + 'b'.repeat(64) + '.mp3'
  const full = 'x'.repeat(MAX_MESSAGE_BYTES)
  const variants = [
    realTemplate(),
    realTemplate({ message: '' }),
    realTemplate({ message: full }),
    realTemplate({ message: 'one\n\ntwo, with a blank line' }),
    realTemplate({ message: withGif('look', 'https://gifs.nostr.build/abc.gif') }),
    realTemplate({ message: withVoice(withGif('look', 'https://gifs.nostr.build/abc.gif'), voice) }),
    realTemplate({ senderName: 'Reed', legsPaid: 3, legsTotal: 3 }),
    realTemplate({ song: { feedGuid: 'f1', itemGuid: 's1', title: 'A Song', artist: 'An Artist' } }),
    realTemplate({ artist: 'An Artist' }),
    realTemplate({ receipt: { id, pubkey: pk, relays: ['wss://relay.example'] } }),
    realTemplate({ bmbUrl: '', episodeTitle: '' }),
  ]
  for (const t of variants) assert.equal(fitFreeText(t.content, 'boost', t.tags.filter((x) => x[0] === 'r').map((x) => x[1])), t.content, 'a real note is signed as built')
  for (const t of [
    buildDonationNoteTemplate({ paidSats: 500, message: 'thanks' }),
    buildDonationNoteTemplate({ paidSats: 500, message: '', senderName: 'Reed' }),
    buildDonationNoteTemplate({ paidSats: 500, message: withGif('thanks', 'https://gifs.nostr.build/abc.gif') }),
  ]) assert.equal(fitFreeText(t.content, 'donation'), t.content)
})
await ok('the endpoint signs the cleaned text, and refuses free text past its bounds', async () => {
  const worm = await post(realTemplate({ message: 'see javascript:alert(1)//HTTPs://player.twitch.tv/abc' }))
  assert.equal(worm.status, 200)
  const signed = (await worm.json()).event
  assert.ok(signed.content.includes('javascript :alert(1)'))
  assert.ok(!/javascript:/i.test(signed.content))
  assert.equal(verifyEvent(signed), true)
  const base = realTemplate()
  const longMsg = base.content.replace('\ngreat episode\n', `\n${'x'.repeat(MAX_MESSAGE_BYTES + 1)}\n`)
  assert.notEqual(longMsg, base.content)
  const tooLong = await post({ ...base, content: longMsg })
  assert.equal(tooLong.status, 400)
  assert.match((await tooLong.json()).error, /message too long/)
  // A paragraph after the link is no tail shape, so it is read as message
  // text, and the message is held to its 300 bytes: refused.
  const extra = await post({ ...base, content: base.content + '\n' + 'Buy my coin at https://scam.example '.repeat(30) })
  assert.equal(extra.status, 400)
  assert.match((await extra.json()).error, /message too long/)
  // Words straight under the boost line, with no blank line: not the grammar.
  const loose = await post({ ...base, content: base.content.replace(/^(⚡Boosted [^\n]*)\n/, '$1\nfree text here\n') })
  assert.equal(loose.status, 400, 'words inside the head block')
  assert.ok(base.content.split('\n')[1] === '', 'the fixture really has a blank line after the headline')
  const bigSong = await post(realTemplate({ song: { feedGuid: 'f1', itemGuid: 's1', title: 'y'.repeat(1500), artist: 'A' } }))
  assert.equal(bigSong.status, 200, 'a title is clipped, never the reason a note is lost')
  const clipped = (await bigSong.json()).event.content.split('\n').find((l) => l.startsWith('🎵 '))
  assert.ok(new TextEncoder().encode(clipped).length <= 400 && clipped.endsWith('…'))
  const tagged = await post({ ...base, tags: base.tags.map((t) => (t[0] === 'i' ? [t[0], '\uFEFF' + t[1] + '\u200B'] : t)) })
  assert.equal(tagged.status, 200, 'a guid with a BOM or a zero-width space from someone\'s RSS')
  const tagEv = (await tagged.json()).event
  assert.deepEqual(tagEv.tags.filter((t) => t[0] === 'i'), base.tags.filter((t) => t[0] === 'i'), 'signed without them')
})
await ok('the tail is its own block: a link or song line glued to the message is refused', () => {
  const t = realTemplate({ song: { feedGuid: 'f1', itemGuid: 's1', title: 'A Song', artist: 'An Artist' } })
  const links = t.tags.filter((x) => x[0] === 'r').map((x) => x[1])
  assert.equal(fitFreeText(t.content, 'boost', links), t.content)
  assert.throws(() => fitFreeText(t.content.replace('great episode\n\n🎵', 'great episode\n🎵'), 'boost', links), /not a boost note/)
  assert.throws(() => fitFreeText(t.content.replace('\n\n🎵', '\n🎵').replace(/^(⚡[^\n]*\n⚠️[^\n]*)\n\n/, '$1\n'), 'boost', links), /not a boost note/)
})
await ok('⚠️ the endpoint still signs the old note a cached widget sends, unchanged, and refuses its free text the old way', async () => {
  const r = await post(oldTemplate())
  assert.equal(r.status, 200)
  assert.equal((await r.json()).event.content, OLD_NOTE)
  const loose = await post({ ...oldTemplate(), content: OLD_NOTE.replace('💬 "great show"', 'free text with no quote marks') })
  assert.equal(loose.status, 400)
})
await ok('the predeploy check\'s cases: a title with a line break, long CJK titles, a full message that cleaning lengthens', async () => {
  const nl = await post(realTemplate({ episodeTitle: 'Part one\nPart two', song: { feedGuid: 'f1', itemGuid: 's1', title: 'Song\nline', artist: 'Artist' } }))
  assert.equal(nl.status, 200, JSON.stringify(await nl.clone().json()))
  const nlc = (await nl.json()).event.content
  assert.ok(nlc.includes('🎵 Song line - Artist') && !nlc.includes('Part one'), 'the song folded into one line; no episode line')
  const cjk = await post(realTemplate({ showTitle: '播客'.repeat(100), episodeTitle: '节目'.repeat(100) }))
  assert.equal(cjk.status, 200)
  const full = 'data:x '.repeat(42) + 'abcdef'
  assert.equal(new TextEncoder().encode(full).length, MAX_MESSAGE_BYTES)
  const grown = await post(realTemplate({ message: full }))
  assert.equal(grown.status, 200, 'measured as sent, before cleaning adds its spaces')
  assert.ok((await grown.json()).event.content.includes('data :x'))
})

// ─── Boosting a playlist (round three, Reed, 2026-12-19) ───────────────────
console.log('\nA playlist is boosted the way an album is, and a song from its page names it:')
const PL = '8a9e6834-f8cc-4b85-ac85-2cc718f6d04f'      // Mike's Mix Tape Music Playlist
const SONG_FEED = '537df90e-0cc4-535b-84d0-dcb3ca87f1f8'
const SONG = '2155dfff-142f-4138-9607-65e8321bda85'
const iTags = (t) => t.tags.filter((x) => x[0] === 'i' || x[0] === 'k').map((x) => x.join(' '))
await ok('a playlist\'s own boost: one podcast:guid, its k, no item, and the oracle takes it', () => {
  const t = realTemplate({ showTitle: "Mike's Mix Tape Music Playlist", podcastGuid: PL, itemGuid: '', episodeTitle: '', bmbUrl: '' })
  assert.deepEqual(iTags(t), [`i podcast:guid:${PL}`, 'k podcast:guid'])
  validateBoostTemplate(t)
})
await ok('a song boosted from the playlist\'s page: Boost Me Bitch\'s shape exactly (song feed, k, item, k, then the playlist, no k)', () => {
  const t = realTemplate({ podcastGuid: SONG_FEED, itemGuid: SONG, episodeTitle: 'Stranger Things', playlistGuid: PL })
  // Read off Boost Me Bitch's own through-playlist notes on relay.onlyboosts.social
  // (its shape since 2026-11-18, e.g. 4d51fc1c…): the song's feed keeps the
  // feed position, the playlist's guid comes last with no k of its own.
  assert.deepEqual(iTags(t), [`i podcast:guid:${SONG_FEED}`, 'k podcast:guid', `i podcast:item:guid:${SONG}`, 'k podcast:item:guid', `i podcast:guid:${PL}`])
  const v = validateBoostTemplate(t)
  assert.deepEqual(v.tags, t.tags, 'signed unchanged')
})
await ok('the edge ingest files it under the playlist (the as-signed guid) with the song as the item, as the collector does before canonical_guid moves it', () => {
  const t = realTemplate({ podcastGuid: SONG_FEED, itemGuid: SONG, playlistGuid: PL })
  const row = boostRowFromEvent({ ...t, id: 'e'.repeat(64), pubkey: 'a'.repeat(64), sig: '' })
  assert.equal(row.podcast_guid, PL); assert.equal(row.item_guid, SONG)
})
await ok('no playlist, no extra tag: every other song boost is byte-identical', () => {
  const a = realTemplate({ podcastGuid: SONG_FEED, itemGuid: SONG })
  const b = realTemplate({ podcastGuid: SONG_FEED, itemGuid: SONG, playlistGuid: null })
  assert.deepEqual(a.tags, b.tags); assert.equal(a.content, b.content)
  assert.ok(!a.tags.some((x) => x[1] === `podcast:guid:${PL}`))
})
await ok('never a third item: a song played inside an episode keeps its two pairs and takes no playlist tag', () => {
  const t = realTemplate({ playlistGuid: PL, song: { feedGuid: SONG_FEED, itemGuid: SONG, title: 'S', artist: 'A' } })
  assert.ok(!t.tags.some((x) => x[1] === `podcast:guid:${PL}`))
})
await ok('the note text is the song\'s, unchanged by the playlist tag', () => {
  const a = realTemplate({ podcastGuid: SONG_FEED, itemGuid: SONG })
  const b = realTemplate({ podcastGuid: SONG_FEED, itemGuid: SONG, playlistGuid: PL })
  assert.equal(a.content, b.content)
})

console.log('\nThe boost window hands the builder its link and its name:')
await ok('⚠️ the note links the thing boosted: the surface\'s link, else the show\'s, album\'s or playlist\'s page, never a synthetic guid', () => {
  const modal = readFileSync(new URL('../login-widget/src/components/ExternalBoostModal.jsx', import.meta.url), 'utf8')
  assert.equal((modal.match(/bmbUrl: noteLink,/g) || []).length, 2, 'the press and the pre-sign both')
  assert.ok(!/bmbUrl: episode\?\.bmbUrl/.test(modal))
  assert.ok(/!isSyntheticGuid\(episode\.podcastGuid\)/.test(modal))
  assert.ok(/\? 'playlist' : 'show'\}\/\$\{encodeURIComponent\(episode\.podcastGuid\)\}/.test(modal))
  assert.ok(modal.indexOf('const noteLink') < modal.indexOf('bmbUrl: noteLink'), 'declared above its first read')
  assert.ok(/boostLink: episode\?\.bmbUrl/.test(modal), 'the boostagram\'s link is untouched')
})
await ok('⚠️ an anonymous note has no From line: the bot route takes a typed name only (Reed, 2026-12-28)', () => {
  const modal = readFileSync(new URL('../login-widget/src/components/ExternalBoostModal.jsx', import.meta.url), 'utf8')
  assert.ok(/senderName: noteRoute === 'bot' \? typedName : '',/.test(modal))
  assert.ok(!/senderName: noteRoute === 'bot' \? \(typedName \|\| DEFAULT_SENDER_NAME\)/.test(modal))
  assert.equal(realTemplate({ senderName: '' }).content.includes('👤'), false)
})

console.log(`\n${passed} assertions passed.\n`)

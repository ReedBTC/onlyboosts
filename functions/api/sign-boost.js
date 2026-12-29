/**
 * The signing oracle for the OnlyBoosts boost bot.
 *
 * A visitor who boosted without a Nostr account has paid a show and has no way
 * to put that boost in this index, because the index counts notes and they have
 * no key to sign one with. This endpoint signs a boost note for them under a
 * dedicated bot identity, and the browser publishes it. See `boost-login.md`
 * D1 (why a separate npub), D2 (the bot owns what it publishes) and D3 (both
 * paths classify as slug `onlyboosts`, told apart by `client_src`).
 *
 * ⚠️ THE PRIVATE KEY IS SERVER-ONLY AND NEVER REACHES THE BROWSER. It is a
 * Pages secret binding, set on BOTH Preview and Production. Unconfigured, this
 * endpoint answers 503 and the feature is simply off.
 *
 * Two bindings are needed and it refuses to run without either:
 *
 *   BOOSTBOT_NSEC   secret        the bot's key, nsec or 64-char hex
 *   SIGN_RATELIMIT  KV namespace  the rate-limit counters
 *
 * The signer is `functions/_shared/nostr-sign.js`, a vendored build rather than
 * an npm import, because this repo has no root package.json and the Functions
 * have no dependencies. **Proven under `wrangler pages dev`**: the bundle
 * imports, signs and self-verifies inside workerd, which was the one assumption
 * in D5 worth testing before anything was built on top of it.
 *
 * ⚠️ WHAT THIS ENDPOINT CANNOT DO IS VERIFY THAT ANYTHING WAS PAID, and no
 * cheap version of it can. Proof-of-payment was designed and rejected on
 * 2026-08-19: a preimage proves only that someone KNOWS the preimage, which is
 * the payer or whoever issued the invoice, so an attacker self-issues an
 * invoice for any amount and passes. A LUD-21 verify URL is worse, being
 * supplied by the same caller. Binding a note to a real payment would mean this
 * server issuing the invoices, which puts it in the middle of a money path.
 *
 * So the evidence standard here is the SAME as the donor-signed path's: the
 * browser's own observation of what settled. That is deliberate rather than a
 * shortfall. On the donor-signed path, possession of the key is what makes the
 * claim accountable; here there is no key to possess, so what stands in for it
 * is containment rather than proof:
 *
 *   - every note is published by ONE identifiable pubkey, so the bot's whole
 *     output is a single filterable set (`client_src = publisher-pubkey`);
 *   - `excludes.json` can remove all of it in one edit, reversibly;
 *   - the caps and the rate limit below bound what one caller can do with it.
 *
 * Worth keeping in proportion: the index already accepts unauthenticated writes
 * from the whole of Nostr, since anyone may publish a boost note from a burner
 * key and the collector will index it. What this endpoint removes is the
 * friction of generating a key, not the capability.
 *
 * ⚠️ WHAT IT MUST NEVER BECOME is a general-purpose signer. Everything below is
 * about one shape of one kind, and the validator is an ALLOWLIST so a new tag
 * in the template fails loudly here rather than being signed silently.
 */
import { finalizeEvent, getPublicKey, nip19 } from '../_shared/nostr-sign.js'

// The exact opening `buildExternalNoteTemplate` emits. It constrains the first
// characters and nothing more: the rest is the donor's own typed message, which
// is the feature rather than a hole in it. What it does buy is that this
// endpoint cannot be repurposed to sign something that does not even look like
// a boost.
//
// ⚠️ THE BANNER IS PINNED, NOT SKIPPED, AND THAT IS THE WHOLE POINT. The note
// now opens with an image URL on its own line, so the boost line is line two.
// The lazy fix is to test `/^⚡Just boosted /m` and let anything precede it —
// which hands a caller a free paragraph of arbitrary text at the top of a note
// published under our identity, and a paragraph of arbitrary text is a far
// better vehicle for abuse than the boost line that follows it. So the only
// thing allowed before the boost line is one of the banner constants below.
//
// ⚠️ RESTATED FROM `BOOST_BANNER_URL` IN
// `login-widget/src/lib/externalBoostagram.js`. A Function cannot import from
// the widget source, so **the two must be changed together**;
// `scripts/test-sign-boost.mjs` feeds this validator from the shipped builder
// and asserts they agree, so a drift fails there rather than in production.
const BOOST_BANNER_URL = 'https://onlyboosts.social/assets/note-banner-boost-2026-12.png'
// The current banner first, then the one before 2026-12-05 (the old mark): a
// visitor's cached widget can still emit it. Each is a constant, so the second
// opens no more room than the first. The next rotation adds its URL here.
const BOOST_BANNERS = [BOOST_BANNER_URL, 'https://i.nostr.build/iQ4vHJ88xTrGZ36eey9lWJ.png']
const CONTENT_PREFIX = '⚡Just boosted '
const ALLOWED_OPENINGS = [CONTENT_PREFIX, ...BOOST_BANNERS.map((b) => `${b}\n${CONTENT_PREFIX}`)]
const MAX_CONTENT = 2000

// ⚠️ THE BOOST LINE IS MATCHED WHOLE, AND ITS FIGURE IS THE `amount` TAG'S
// (2026-12-13). Until then only its opening was checked, so the rest of the
// line was free text: a caller could follow "⚡Just boosted " with a page of
// its own words (measured: 1,054 characters signed), on the one line
// `fitFreeText` leaves to this validator. That is the room the Coordinator's
// post-worm review closed everywhere else. The line is now exactly what
// `buildExternalNoteTemplate` writes: the figure en-US grouped (pinned there
// since 2026-11-12), always whole (`resolveNoteFigure` floors it), and equal to
// the `amount` tag, the one figure a note may state (CLAUDE.md, Money Paths).
// Mirrors `DONATION_LINE_RE` below, stricter about the grouping.
const BOOST_LINE_RE = /^⚡Just boosted ([1-9][0-9]{0,2}(?:,[0-9]{3}){0,4}) sats 📱 via onlyboosts\.social$/

// ⚠️ THE NOTE FORMAT OF 2026-12-28 (Reed's, shared with OnlyBoosts Radio and
// the Boostbot): no banner, no "Just", and the boost line is the FIRST line,
// matched whole, so nothing at all may precede it. The old opening above stays
// accepted for a visitor whose cached widget still writes it; each format is
// read by its own grammar (`fitFreeText` / `fitNewFreeText`) and neither
// loosens the other. Mirrors `buildExternalNoteTemplate` and `donationHeadline`.
// The splits count rides the same line (Reed, 2026-12-29: "I like that it's on
// the same line"), only on a note at the lesser figure, and only as fewer paid
// than there were.
const NEW_BOOST_LINE_RE = /^⚡Boosted ([1-9][0-9]{0,2}(?:,[0-9]{3}){0,4}) sats 📱 via onlyboosts\.social(?: · ([0-9]{1,3}) of ([1-9][0-9]{0,2}) splits paid)?$/
const NEW_DONATION_LINE_RE = /^⚡Donated ([0-9](?:[0-9,]{0,14})) sats to OnlyBoosts 📱 via onlyboosts\.social$/
const firstLine = (content) => String(content).split('\n', 1)[0]
/** Which family and format a note's text claims: by its first line alone. */
export function noteFormatOf(content) {
  const c = String(content)
  if (NEW_DONATION_LINE_RE.test(firstLine(c))) return { family: 'donation', format: 'new' }
  if (NEW_BOOST_LINE_RE.test(firstLine(c))) return { family: 'boost', format: 'new' }
  if (DONATION_BANNERS.some((b) => c.startsWith(b))) return { family: 'donation', format: 'old' }
  return { family: 'boost', format: 'old' }
}

// ── The donation shape ───────────────────────────────────────────────────────
//
// ⚠️ A DONATION IS A SECOND TEMPLATE FAMILY, NOT A LOOSENING OF THE FIRST. Sats
// to OnlyBoosts itself are not a podcast boost, so that note deliberately
// carries no NIP-73 `i`/`k` tags, no boost topic tags and no `amount` tag —
// which is exactly the set `validateBoostTemplate` REQUIRES. The two validators
// therefore accept disjoint shapes and neither can be reached by relaxing the
// other. `buildDonationNoteTemplate` in
// `login-widget/src/lib/externalBoostagram.js` is the builder they mirror.
//
// ⚠️ RESTATED FROM `DONATION_BANNER_URL` THERE, same rule as the boost banner:
// change both in one commit, and `scripts/test-sign-boost.mjs` fails on drift.
const DONATION_BANNER_URL = 'https://onlyboosts.social/assets/note-banner-donation-2026-12.png'
// The donation banner before 2026-12-05 too, for the same cached-widget reason
// as `BOOST_BANNERS`.
const DONATION_BANNERS = [DONATION_BANNER_URL, 'https://i.nostr.build/QoXlTuDurz3b4EqNefAzoC.png']

// ⚠️ THE WHOLE LINE, NOT A PREFIX, AND THAT IS DELIBERATE. The boost family can
// afford a prefix test because its figure rides an `amount` tag this validator
// checks separately. A donation note has no such tag, so this line is the only
// place its figure exists — which means the line has to be matched whole and
// the figure read back out of it, or the cap below would be guarding nothing.
// Mirrors `donationHeadline()` in the widget source.
const DONATION_LINE_RE = /^⚡Just donated ([0-9](?:[0-9,]{0,14})) sats to OnlyBoosts 📱 via onlyboosts\.social$/

// The complete tag vocabulary of `buildDonationNoteTemplate`. Narrower than the
// boost allowlist, and every omission is load-bearing: `amount`, `i` and `k`
// are the markers that would file this as a boost, and `q` quotes a receipt a
// donation never mints. `imeta` is the picked GIF's (see `checkGifImeta`).
const DONATION_ALLOWED_TAGS = new Set(['t', 'client', 'r', 'imeta'])

// ⚠️ RESTATED FROM `BOOST_TOPIC_TAGS` IN `bots/global-boost-scan/classify.py`.
// Any one of these on a note makes this site's own collector treat it as a
// boost, so they are the exact set a donation note must never carry. This is a
// third copy of a constant that cannot be imported across the Python/JS split,
// like CALLBACK_HOST_ALLOWLIST and SITE_SIGN_MAX_SATS before it; if the
// collector's set ever grows, grow this one.
const BOOST_TOPIC_TAGS = new Set(['boostagram', 'value4value', 'boost'])
const DONATION_URL = 'https://onlyboosts.social/'

// The complete tag vocabulary of `buildExternalNoteTemplate` in
// `login-widget/src/lib/externalBoostagram.js`. An allowlist, not a denylist.
// ⚠️ IF THAT BUILDER EMITS A NEW TAG, ADD IT HERE IN THE SAME CHANGE or every
// site-signed note starts failing.
//
// `q` joined on 2026-10-03: the note quotes the summary receipt the bot signed
// for the sats that settled (`/api/sign-receipt`, `assets/js/zap-receipt.js`).
// It is admitted ONCE, and — when the oracle is the caller — only when its
// author is the bot's own key, so a note signed here can never present a
// stranger's event as the receipt for a boost. The ingest endpoint reuses the
// validator without a key and checks the shape alone; it indexes a note's
// `amount`, never its quote.
//
// `imeta` joined on 2026-11-12 with the GIF picker, and it is admitted for one
// thing only: describing a gifs.nostr.build GIF the note's own text links.
// `checkGifImeta` holds the whole rule.
const ALLOWED_TAGS = new Set(['i', 'k', 'r', 't', 'client', 'amount', 'q', 'imeta'])
const HEX64 = /^[0-9a-f]{64}$/

// ⚠️ RESTATED FROM `GIF_URL_RE` IN `login-widget/src/lib/gif.js` (a Function
// imports nothing from the widget). The host, one path segment, `.gif` or
// `.webp`: every `url` the search API returned in 1,200 sampled results, and
// nothing else. `scripts/test-sign-boost.mjs` holds the two copies together.
const GIF_IMETA_URL_RE = /^url (https:\/\/gifs\.nostr\.build\/[A-Za-z0-9][A-Za-z0-9._-]{0,199}\.(?:gif|webp))$/
const GIF_IMETA_TYPES = new Set(['m image/gif', 'm image/webp'])
const GIF_IMETA_DIM_RE = /^dim [1-9][0-9]{0,4}x[1-9][0-9]{0,4}$/

// ⚠️ `e` AND `p` ARE REFUSED BY OMISSION, AND THAT IS THE POINT OF THE
// ALLOWLIST. Our template emits neither. With an `e` tag a note signed by this
// key appears to REPLY to any note in the world; with `p` tags it becomes a
// mention blast at strangers from an identity carrying our NIP-05. Both are far
// better vehicles for harassment than a standalone post nobody follows, and
// neither is a regression to refuse, because a boost note never has one.

// ── The text this key signs (the Coordinator's review after the Primal worm,
// 2026-12-10) ─────────────────────────────────────────────────────────────────
//
// This endpoint signs, under the bot's npub, text a caller chose, with no
// payment proof (deliberately: see the header). On 2026-12-09 a note token
// like `javascript:…//HTTPs://player.twitch.tv/…` passed primal.net's
// unanchored embed regex and became an iframe's src; the script stole keys and
// wallet strings and reposted itself. So before anything is validated the text
// is CLEANED, in place, the same way OB-back's boost bot cleans its notes
// (bots/…/onlyboosts_boostbot.py#clean_text): nothing a reader would miss is
// lost, and the widget publishes whatever comes back signed.
//
//   - control characters (all but the line break) become a space;
//   - invisible characters go: bidi controls, zero-width space and joiners
//     (a zero-width JOINER between two non-ASCII characters stays, or emoji
//     families fall apart), soft hyphen, word joiner, BOM, the tag block;
//   - a script-running scheme (`javascript:`, `vbscript:`, `data:`, `file:`,
//     `blob:`, `filesystem:`, `view-source:`, `jar:`) gets a space before its
//     colon, so no URL parser reads it as a scheme. After the invisibles go,
//     so `java\u200bscript:` is caught.
//
// And the FREE TEXT is bounded by the note's own grammar (`fitFreeText`):
// the message at the widget's 300 bytes, the show and song lines clipped at
// what a real title needs, every other line one of the builder's fixed
// shapes. The 2,000-character ceiling alone left room for a page of anyone's
// words.
const CONTROL_RE = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u2028\u2029]/g
const INVISIBLE_RE = /[\u00AD\u061C\u180E\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\u{E0000}-\u{E007F}]/gu
const RUNNING_SCHEME_RE = /(^|[^a-z0-9+.\-])((?:java|vb)script|data|file|blob|filesystem|view-source|jar)\s*:/gi
const HIDDEN_ALL_RE = new RegExp(`${CONTROL_RE.source}|${INVISIBLE_RE.source}|\\u200D`, 'gu')
const nonAscii = (c) => typeof c === 'string' && c.length > 0 && c.charCodeAt(0) > 0x7f

export function cleanNoteText(text) {
  return String(text ?? '')
    .replace(CONTROL_RE, ' ')
    .replace(/\u200D/g, (m, i, str) => (nonAscii(str[i - 1]) && nonAscii(str[i + 1]) ? m : ''))
    .replace(INVISIBLE_RE, '')
    .replace(RUNNING_SCHEME_RE, (m, pre, name) => `${pre}${name} :`)
}

// ⚠️ RESTATED FROM `MAX_MESSAGE_BYTES` IN login-widget/src/lib/externalBoostagram.js;
// test-sign-boost holds the two together.
export const MAX_MESSAGE_BYTES = 300
const MAX_FROM_LINE_BYTES = 200     // "👤 From " and 40 characters
const MAX_SHOW_BLOCK_BYTES = 600    // "🎙️ show • episode": third-party titles, clipped past this
const MAX_SONG_BLOCK_BYTES = 400    // "🎵 song - artist", the same
const utf8Len = (s) => new TextEncoder().encode(s).length
const VOICE_LINE_RE = /^https:\/\/blossom\.primal\.net\/[0-9a-f]{64}\.mp3$/
// The GIF line is the imeta's URL on a line of its own: one pattern, so a
// change to the GIF rule cannot leave this reading GIF lines as message text
// (the Coordinator's predeploy check). test-sign-boost holds GIF_IMETA_URL_RE
// equal to the widget's GIF_URL_RE.
const GIF_LINE_RE = new RegExp(GIF_IMETA_URL_RE.source.replace('^url ', '^'))
const QUOTE_LINE_RE = /^nostr:nevent1[02-9ac-hj-np-z]+$/

/** `s` cut to at most `max` bytes of whole characters, with an ellipsis. */
function clipBytes(s, max) {
  if (utf8Len(s) <= max) return s
  let out = ''
  let n = utf8Len('…')
  for (const c of s) {
    const b = utf8Len(c)
    if (n + b > max) break
    out += c
    n += b
  }
  return out + '…'
}

/**
 * The note read line by line against the builder's grammar
 * (buildExternalNoteTemplate / buildDonationNoteTemplate), and fitted to it:
 * the fixed head (banner, headline, splits, From), the message with its GIF
 * and voice lines, then the fixed tail. Returns the content to sign.
 *
 * A message is the caller's own words: past 300 bytes (measured as sent,
 * before cleaning adds anything) or outside its `💬 "…"` line, the note is
 * refused. The show and song lines are a feed's titles, which a real boost
 * cannot shorten: a title's own line break is folded into a space and a title
 * past its bound is clipped, so a long or untidy title never costs a booster
 * the note (the predeploy check: 200 CJK characters, an episode title with a
 * newline). `family` is 'boost' or 'donation'; `links` the note's `r` values
 * (the one link line a boost may carry).
 */
export function fitFreeText(content, family, links = []) {
  if (noteFormatOf(content).format === 'new') return fitNewFreeText(content, family, links)
  const lines = String(content).split('\n')
  let i = 0
  if ((family === 'donation' ? DONATION_BANNERS : BOOST_BANNERS).includes(lines[0])) i++
  i++ // the headline, checked by the family's validator
  if (/^⚠️ \d{1,3} of \d{1,3} splits paid$/.test(lines[i] ?? '')) i++
  if ((lines[i] ?? '').startsWith('👤 From ')) {
    if (utf8Len(lines[i]) > MAX_FROM_LINE_BYTES) throw new Error('sender name too long')
    i++
  }
  let j = lines.length - 1
  let tail = []
  if (family === 'donation') {
    if (lines[j] !== DONATION_URL) throw new Error('not a donation note')
    tail = [lines[j]]
    j--
  } else {
    const after = []
    if (QUOTE_LINE_RE.test(lines[j] ?? '')) after.unshift(lines[j--])
    if (/^https?:\/\/\S+$/.test(lines[j] ?? '') && links.includes(lines[j])) after.unshift(lines[j--])
    // The LAST "🎙️ " line after a blank one starts the titles; every line from
    // there to the tail is a title or its continuation.
    let k = j
    while (k > i && !((lines[k] ?? '').startsWith('🎙️ ') && lines[k - 1] === '')) k--
    if (k <= i) throw new Error('not a boost note')
    const block = lines.slice(k, j + 1)
    const songAt = block.findIndex((l, n) => n > 0 && l.startsWith('🎵 '))
    const show = (songAt === -1 ? block : block.slice(0, songAt)).join(' ')
    const song = songAt === -1 ? null : block.slice(songAt).join(' ')
    tail = [clipBytes(show, MAX_SHOW_BLOCK_BYTES), ...(song ? [clipBytes(song, MAX_SONG_BLOCK_BYTES)] : []), ...after]
    j = k - 1
  }
  if (lines[j] !== '') throw new Error(family === 'donation' ? 'not a donation note' : 'not a boost note')
  const blank = j
  j--
  if (j >= i && VOICE_LINE_RE.test(lines[j])) j--
  if (j >= i && GIF_LINE_RE.test(lines[j])) j--
  if (j >= i) {
    // What is left is the message, as the builder writes it: 💬 "…", its own
    // line breaks included, at most 300 bytes inside the quotation marks.
    const msg = lines.slice(i, j + 1).join('\n')
    if (!msg.startsWith('💬 "') || !msg.endsWith('"') || msg.length < 5) throw new Error('unexpected text in the note')
    if (utf8Len(msg) - utf8Len('💬 ""') > MAX_MESSAGE_BYTES) throw new Error('message too long')
  }
  return [...lines.slice(0, blank + 1), ...tail].join('\n')
}

/**
 * The note of 2026-12-28 read against its builder's grammar: blocks separated
 * by ONE blank line, an empty block left out (buildExternalNoteTemplate /
 * buildDonationNoteTemplate). Returns the content to sign.
 *
 *   ⚡Boosted <n> sats 📱 via onlyboosts.social[ · <paid> of <total> splits paid]
 *                                                     (the family's validator matches it whole)
 *
 *   👤 From <name>                                    (optional, its own block)
 *
 *   <message, plain>                                  (optional; at most 300 bytes)
 *   <GIF line> <voice line>                           (optional, last, in that order)
 *
 *   🎵 <song> - <artist>                              (boost only, optional, clipped)
 *   <link>                                            (an `r` tag's value; a donation: the site)
 *   nostr:nevent1…                                    (boost only, optional)
 *
 * The tail is read from the end and has only those three line shapes, so the
 * one free span is the message, bounded by bytes as before. A message's own
 * blank lines stay its own: the message block runs from the line after the
 * head (or the From block) to the blank line before the tail.
 */
export function fitNewFreeText(content, family, links = []) {
  const lines = String(content).split('\n')
  const bad = () => new Error(family === 'donation' ? 'not a donation note' : 'not a boost note')
  let i = 1 // the headline, checked by the family's validator
  let j = lines.length - 1
  const tail = []
  if (family === 'donation') {
    if (lines[j] !== DONATION_URL || j < i) throw bad()
    tail.unshift(lines[j--])
  } else {
    if (j >= i && QUOTE_LINE_RE.test(lines[j] ?? '')) tail.unshift(lines[j--])
    if (j >= i && /^https?:\/\/\S+$/.test(lines[j] ?? '') && links.includes(lines[j])) tail.unshift(lines[j--])
    if (tail.length && j >= i && (lines[j] ?? '').startsWith('🎵 ')) tail.unshift(clipBytes(lines[j--], MAX_SONG_BLOCK_BYTES))
  }
  if (tail.length) {
    if (lines[j] !== '') throw bad()
    j--
  }
  // Lines i..j are the middle: nothing, or a blank line then the From block
  // and/or the message block.
  if (j >= i) {
    if (lines[i] !== '' || j === i) throw bad()
    let k = i + 1
    if ((lines[k] ?? '').startsWith('👤 From ') && (k === j || lines[k + 1] === '')) {
      if (utf8Len(lines[k]) > MAX_FROM_LINE_BYTES) throw new Error('sender name too long')
      k += 2
    }
    if (k <= j) {
      let m = j
      if (VOICE_LINE_RE.test(lines[m])) m--
      if (m >= k && GIF_LINE_RE.test(lines[m])) m--
      const msg = lines.slice(k, m + 1).join('\n')
      if (m >= k && !msg.trim()) throw new Error('unexpected text in the note')
      if (utf8Len(msg) > MAX_MESSAGE_BYTES) throw new Error('message too long')
    }
  }
  return [...lines.slice(0, j + 1 + (tail.length ? 1 : 0)), ...tail].join('\n')
}

const MAX_TAGS = 24
const MAX_TAG_ITEMS = 4
const MAX_TAG_ITEM_LEN = 512
const MAX_TAGS_TOTAL_LEN = 4096
const CREATED_AT_SKEW_SECS = 300

// ⚠️ KV, BECAUSE PAGES HAS NO RATE LIMITING BINDING. Checked against the
// supported list on 2026-08-19: KV, Durable Objects, R2, D1, Vectorize, Workers
// AI, service bindings, Queues, Hyperdrive, Analytics Engine, variables and
// secrets. Durable Objects would be the textbook counter, but a Pages Function
// can only BIND to a DO class and not define one, so it would mean standing up
// a separate Worker to host it. Don't re-propose the native binding; it isn't
// on this platform.
//
// ⚠️ AND THIS IS FRICTION, NOT A SECURITY BOUNDARY. Two reasons to hold that
// clearly. KV is eventually consistent, so a caller spread across data centres
// is undercounted, and the read-modify-write below loses concurrent increments;
// and an IP limit is bypassed by anyone with a proxy pool regardless of how
// exactly it counts. What actually contains this endpoint is D11's argument:
// one identifiable publisher, `excludes.json`, and the caps above. The limit is
// here to stop casual volume, and being approximate is fine for that.
const RATE_LIMIT = 5
const RATE_WINDOW_SECS = 60

// One boost, capped, and the cap is the modal's own ceiling rather than a
// tighter figure of this endpoint's own.
//
// ⚠️ IT IS A SHAPE BOUND, NOT AN ABUSE BOUND, AND IT WAS RAISED FROM 100k SATS
// ON 2026-08-21 ONCE IT STOPPED BEING BOTH. Reed's call. The reasoning it was
// set on — nothing here can tell a real 500k-sat boost from an invented one —
// is still true, but the escape hatch it leaned on was "above the cap the donor
// still has the donor-signed path", and Anon now routes to this endpoint too.
// So a tight cap no longer only refused fakes; it refused a real anonymous
// booster with no other route, which is the thing this project exists to
// remove.
//
// What actually contains this endpoint is D11's argument rather than this
// number: **the index already accepts unauthenticated writes from the whole of
// Nostr**, since anyone may publish a fabricated boost note from a burner key
// and the collector will index it. A cap here changes what a fake looks like,
// never whether one is possible. What it does still buy is that a single
// request cannot claim a figure the product itself would refuse, so the two
// ceilings are now deliberately the same one.
//
// ⚠️ RESTATED AS `SITE_SIGN_MAX_SATS` IN `login-widget/src/lib/siteSign.js`,
// where the modal reads it to say so in the form rather than letting a donor
// discover it as "invalid amount" after paying. A Pages Function cannot import
// from the widget source and the bundle cannot import from here, the same split
// `CALLBACK_HOST_ALLOWLIST` lives with. **The two copies must stay in step, and
// the widget's `MAX_SATS` is now a third: all three are 5,000,000 sats.**
export const MAX_AMOUNT_MSAT = 5_000_000_000   // 5M sats, matching the modal's MAX_SATS

// The attribution is OURS and is not caller-settable. A `client` tag naming
// something else would put a false publisher on a note we signed.
const CLIENT_TAG = 'onlyboosts.social'

function bad(message, status = 400) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

/** http(s) only, and parseable. An `r` tag is a link published under our own
 *  identity, so the same rule the site applies to any third-party URL applies
 *  to one we are about to sign. */
function isSafeUrl(value) {
  try {
    const u = new URL(value)
    return u.protocol === 'https:' || u.protocol === 'http:'
  } catch { return false }
}

/**
 * Bound the oracle to one shape of one kind. Throws with a caller-facing
 * message; every message is safe to return, none of them echo the input back.
 */
/**
 * Structural checks every template family shares: the tags are an array of
 * bounded string arrays, they are within the total-size budget, and every tag
 * name is in the caller's allowlist.
 *
 * ⚠️ SHARED ON PURPOSE. Two validators with their own copies of this is one
 * validator getting a fix the other does not, which in an allowlist is the
 * failure that does not announce itself. What each family may CONTAIN stays in
 * its own function; only the shape lives here.
 */
function checkTagShape(rawTags, allowed) {
  if (!Array.isArray(rawTags) || rawTags.length > MAX_TAGS) throw new Error('invalid tags')
  const shaped = rawTags.every((tag) =>
    Array.isArray(tag) &&
    tag.length > 0 &&
    tag.length <= MAX_TAG_ITEMS &&
    tag.every((x) => typeof x === 'string' && x.length <= MAX_TAG_ITEM_LEN))
  if (!shaped) throw new Error('invalid tags')
  const totalLen = rawTags.reduce((n, tag) => n + tag.reduce((m, x) => m + x.length, 0), 0)
  if (totalLen > MAX_TAGS_TOTAL_LEN) throw new Error('invalid tags')
  if (!rawTags.every((tag) => allowed.has(tag[0]))) throw new Error('unsupported tag')
  return rawTags
}

/**
 * The NIP-92 `imeta` tag of a GIF picked in the boost modal: at most one, in
 * exactly the shape `gifImetaTag` writes (the link, the type, the size).
 *
 * ⚠️ IT DESCRIBES A LINK THE NOTE ALREADY SHOWS, AND ONLY THAT. A client lays
 * a picture out from `imeta`, so an `imeta` naming a URL the text does not
 * carry, or any host but the GIF library's, would be a way to have the bot
 * attach media to a note that the reader of its text never sees named. So the
 * URL must match the library's pattern AND stand as a whole line of the
 * content. The content itself was never restricted and is not now; a note
 * with the link and no tag is as valid as it was before.
 *
 * Shared by both families for the reason `checkTagShape` is.
 */
function checkGifImeta(tags, content) {
  const metas = tags.filter((tag) => tag[0] === 'imeta')
  if (metas.length > 1) throw new Error('invalid gif')
  for (const tag of metas) {
    if (tag.length !== 4) throw new Error('invalid gif')
    const m = GIF_IMETA_URL_RE.exec(tag[1])
    if (!m || !GIF_IMETA_TYPES.has(tag[2]) || !GIF_IMETA_DIM_RE.test(tag[3])) throw new Error('invalid gif')
    if (!content.split('\n').includes(m[1])) throw new Error('invalid gif')
  }
}

/** ±5 minutes, shared by both families. A note dated outside this window is
 *  either a clock problem or an attempt to place it somewhere else in the
 *  timeline.
 *
 *  `skewSecs` widens it for ONE caller: `/api/v1/boosts/ingest` validates a
 *  note that was signed here (or by the donor) BEFORE the payment ran and is
 *  handed back after it settled, which on the UNCERTAIN path can be minutes
 *  later. The oracle itself always uses the default. */
function checkCreatedAt(value, skewSecs = CREATED_AT_SKEW_SECS) {
  const now = Math.floor(Date.now() / 1000)
  const createdAt = Number.isFinite(value) ? Math.floor(value) : now
  if (Math.abs(createdAt - now) > skewSecs) throw new Error('created_at out of range')
  return createdAt
}

export function validateBoostTemplate(body, { skewSecs, sitePubkey } = {}) {
  if (!body || typeof body !== 'object') throw new Error('bad template')
  if (body.kind !== 1) throw new Error('only kind 1 boost notes may be signed')

  if (typeof body.content !== 'string' || body.content.length > MAX_CONTENT) {
    throw new Error('invalid content')
  }
  const contentLines = body.content.split('\n')
  const isNew = NEW_BOOST_LINE_RE.test(contentLines[0] ?? '')
  if (!isNew && !ALLOWED_OPENINGS.some((p) => body.content.startsWith(p))) throw new Error('not a boost note')
  const boostLine = BOOST_BANNERS.includes(contentLines[0]) ? contentLines[1] : contentLines[0]
  const headline = isNew ? NEW_BOOST_LINE_RE.exec(contentLines[0]) : BOOST_LINE_RE.exec(boostLine ?? '')
  if (!headline) throw new Error('not a boost note')
  if (isNew && headline[2] != null && !(Number(headline[2]) < Number(headline[3]))) throw new Error('not a boost note')

  const tags = checkTagShape(body.tags, ALLOWED_TAGS)

  // The two markers every NIP-73 boost consumer keys on. Their presence is what
  // makes this a boost note rather than a kind 1 that merely opens like one.
  const hasTopic = (v) => tags.some((tag) => tag[0] === 't' && tag[1] === v)
  if (!hasTopic('boostagram') || !hasTopic('value4value')) throw new Error('not a boost note')

  for (const tag of tags) {
    if (tag[0] === 'r' && !isSafeUrl(tag[1] || '')) throw new Error('unsupported url')
    if (tag[0] === 'client' && tag[1] !== CLIENT_TAG) throw new Error('unsupported client')
  }

  // ⚠️ AT MOST ONE `q`, NIP-18's shape (id, relay hint, author), AND WHEN THE
  // ORACLE ASKS, THE AUTHOR IS THE BOT. Fountain draws a boost's figure off the
  // FIRST quoted kind 9735, so a second quote is a second claim about the
  // amount; and a quote of anyone else's event under this key would present a
  // stranger's receipt — or a stranger's note — as this boost's. The relay
  // hint may be empty: a pre-signed note names the relays the receipt is
  // bound for, and the oracle has no way to know which took it.
  const quotes = tags.filter((tag) => tag[0] === 'q')
  if (quotes.length > 1) throw new Error('invalid quote')
  for (const q of quotes) {
    if (q.length !== 4 || !HEX64.test(q[1]) || !HEX64.test(q[3])) throw new Error('invalid quote')
    if (q[2] !== '' && !/^wss:\/\//.test(q[2])) throw new Error('invalid quote')
    if (sitePubkey && q[3] !== sitePubkey) throw new Error('unsupported quote')
  }

  checkGifImeta(tags, body.content)

  // ⚠️ Exactly one `amount`, and it is the figure this index will read off the
  // published note. Two of them would let a caller decide which one the
  // collector picked up.
  const amounts = tags.filter((tag) => tag[0] === 'amount')
  if (amounts.length !== 1) throw new Error('invalid amount')
  // ⚠️ PLAIN DIGITS, NOT MERELY SOMETHING `Number()` LIKES. `Number('1.5e6')` is
  // an integer, so a shape check on the parsed value alone would sign the
  // string `1.5e6` into the tag — which reads as 1,500,000 to a JavaScript
  // consumer and raises in the collector's `int()`. The same note would then
  // mean different amounts to different indexers, which is the one thing this
  // tag cannot be allowed to do. Caught by scripts/test-sign-boost.mjs.
  const raw = amounts[0][1]
  if (typeof raw !== 'string' || !/^[0-9]{1,15}$/.test(raw)) throw new Error('invalid amount')
  const msat = Number(raw)
  if (!Number.isInteger(msat) || msat <= 0 || msat > MAX_AMOUNT_MSAT) {
    throw new Error('invalid amount')
  }
  // One figure: the boost line's and the tag's are the same number of sats.
  if (Number(headline[1].replace(/,/g, '')) * 1000 !== msat) throw new Error('invalid amount')

  const createdAt = checkCreatedAt(body.created_at, skewSecs)

  return { kind: 1, created_at: createdAt, tags, content: body.content }
}

/**
 * A SITE DONATION note: sats to OnlyBoosts itself, no podcast behind them.
 *
 * ⚠️ THIS IS NOT `validateBoostTemplate` WITH THE REQUIREMENTS REMOVED. The two
 * families accept disjoint shapes: a boost MUST carry `t=boostagram`,
 * `t=value4value` and exactly one `amount`, and a donation may carry NONE of
 * them, because those are precisely the markers that would make this site's own
 * collector file a donation as a podcast boost. Anything that satisfies one
 * validator is refused by the other, which is what stops the looser-looking
 * shape here from becoming a way around the stricter one.
 *
 * The figure is read out of the headline rather than a tag, so the amount cap
 * applies to donations exactly as it does to boosts.
 */
export function validateDonationTemplate(body) {
  if (!body || typeof body !== 'object') throw new Error('bad template')
  if (body.kind !== 1) throw new Error('only kind 1 notes may be signed')

  if (typeof body.content !== 'string' || body.content.length > MAX_CONTENT) {
    throw new Error('invalid content')
  }

  // ⚠️ A BANNER IS MANDATORY HERE, where the boost family allows the bare
  // line too. That leniency exists for boost notes published before the banner
  // did; a donation note has no such history. The two banners accepted are the
  // current one and the one a cached widget may still send (`DONATION_BANNERS`).
  // The format of 2026-12-28 has no banner: its headline is the first line,
  // matched whole, so nothing may precede it.
  const lines = body.content.split('\n')
  const isNew = NEW_DONATION_LINE_RE.test(lines[0] || '')
  if (!isNew && !DONATION_BANNERS.includes(lines[0])) throw new Error('not a donation note')
  const m = isNew ? NEW_DONATION_LINE_RE.exec(lines[0]) : DONATION_LINE_RE.exec(lines[1] || '')
  if (!m) throw new Error('not a donation note')

  // ⚠️ THE FIGURE IS RE-DERIVED FROM THE MATCHED TEXT, NOT TRUSTED AS TYPED.
  // The regex admits comma grouping because the builder emits it via
  // toLocaleString, so `1,000,000` and `1000000` both reach here; stripping the
  // separators is what makes the cap below compare numbers rather than strings.
  const sats = Number(m[1].replace(/,/g, ''))
  if (!Number.isInteger(sats) || sats <= 0 || sats * 1000 > MAX_AMOUNT_MSAT) {
    throw new Error('invalid amount')
  }

  const tags = checkTagShape(body.tags, DONATION_ALLOWED_TAGS)

  // The marker that makes this a donation note rather than a kind 1 that merely
  // opens like one, and the mirror of the boost family's topic requirement.
  if (!tags.some((tag) => tag[0] === 't' && tag[1] === 'donation')) {
    throw new Error('not a donation note')
  }
  // ⚠️ REFUSED EXPLICITLY, NOT MERELY ABSENT FROM THE ALLOWLIST. `t` IS an
  // allowed tag name here, so without this a caller could ask for
  // `t=boostagram` on a note the bot signs and put a fabricated boost into this
  // index under our own identity. The allowlist stops `i`, `k` and `amount`;
  // only this stops the third marker.
  if (tags.some((tag) => tag[0] === 't' && BOOST_TOPIC_TAGS.has(tag[1]))) {
    throw new Error('unsupported topic')
  }

  for (const tag of tags) {
    // The only URL a donation note names is the site's own front door. It is
    // published under our identity and points at us, so unlike the boost
    // family's `r` there is no third-party URL to allow.
    if (tag[0] === 'r' && tag[1] !== DONATION_URL) throw new Error('unsupported url')
    if (tag[0] === 'client' && tag[1] !== CLIENT_TAG) throw new Error('unsupported client')
  }

  checkGifImeta(tags, body.content)

  const createdAt = checkCreatedAt(body.created_at)

  return { kind: 1, created_at: createdAt, tags, content: body.content }
}

/**
 * Which family a submitted template belongs to, decided by its opening line and
 * nothing else.
 *
 * ⚠️ THERE IS NO FALLBACK BETWEEN THEM. A template that opens as a donation is
 * validated as a donation and refused if it does not hold up; it is never
 * retried against the boost validator. Trying both and accepting either would
 * turn two strict shapes into one loose one, and the error a caller sees would
 * name whichever validator happened to complain last.
 */
export function validateTemplate(body, opts = {}) {
  const content = body && typeof body.content === 'string' ? body.content : ''
  return noteFormatOf(content).family === 'donation'
    ? validateDonationTemplate(body)
    : validateBoostTemplate(body, opts)
}

/** nsec or 64-char hex, to a 32-byte key. Returns null on anything else, which
 *  the caller treats as unconfigured rather than as an error to report. */
export function secretKeyFrom(value) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return null
  try {
    if (raw.startsWith('nsec1')) {
      const { type, data } = nip19.decode(raw)
      return type === 'nsec' ? data : null
    }
    if (/^[0-9a-f]{64}$/i.test(raw)) {
      const bytes = new Uint8Array(32)
      for (let i = 0; i < 32; i++) bytes[i] = parseInt(raw.slice(i * 2, i * 2 + 2), 16)
      return bytes
    }
  } catch {}
  return null
}

/**
 * Fixed-window counter in KV. Exported for the test, which is the only way to
 * exercise the window boundary without waiting a minute.
 *
 * The window is derived from the clock rather than stored, so there is nothing
 * to initialise and an abandoned counter expires itself. `expirationTtl` is
 * twice the window because KV's minimum is 60 seconds and a key must outlive
 * the window it counts.
 */
export async function overRateLimit(kv, ip, now = Date.now(), scope = 'sign-boost') {
  const window = Math.floor(now / 1000 / RATE_WINDOW_SECS)
  const key = `${scope}:${ip}:${window}`
  const current = Number(await kv.get(key)) || 0
  if (current >= RATE_LIMIT) return true
  await kv.put(key, String(current + 1), { expirationTtl: RATE_WINDOW_SECS * 2 })
  return false
}

export async function onRequestPost({ request, env }) {
  const sk = secretKeyFrom(env.BOOSTBOT_NSEC)
  if (!sk) return bad('site signing identity not configured', 503)

  // ⚠️ FAIL CLOSED WITH NO COUNTER BOUND. An in-memory counter is per-isolate
  // on Cloudflare and is therefore no limit at all, which is the shape the plan
  // called out in BMB's version. Refusing to run is what forces the operator to
  // decide, rather than shipping an oracle with nothing in front of it.
  const kv = env.SIGN_RATELIMIT
  if (!kv || typeof kv.get !== 'function' || typeof kv.put !== 'function') {
    return bad('site signing identity not configured', 503)
  }
  // Keyed on the caller's address. CF-Connecting-IP is set by the edge and
  // cannot be spoofed by a client header, unlike X-Forwarded-For.
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown'
  try {
    if (await overRateLimit(kv, ip)) return bad('too many requests', 429)
  } catch {
    // A counter we cannot read is a counter we cannot honour. Same answer as
    // no binding at all, for the same reason.
    return bad('site signing identity not configured', 503)
  }

  let body
  try { body = await request.json() } catch { return bad('invalid JSON') }

  let template
  try {
    // Cleaned first, so every check below reads the text that will be signed.
    // Fitted to the note's grammar on the text as sent (the message measured
    // before cleaning can lengthen it), then cleaned, then validated, so every
    // check below reads the text that will be signed. A tag's hidden
    // characters go too: a guid from someone's RSS can carry a BOM, and the
    // collector strips the same ones.
    if (body && typeof body === 'object' && typeof body.content === 'string') {
      const donation = noteFormatOf(body.content).family === 'donation'
      const links = Array.isArray(body.tags) ? body.tags.filter((t) => Array.isArray(t) && t[0] === 'r').map((t) => t[1]) : []
      const content = cleanNoteText(fitFreeText(body.content, donation ? 'donation' : 'boost', links))
      const tags = Array.isArray(body.tags) ? body.tags.map((t) => (Array.isArray(t) ? t.map((v) => (typeof v === 'string' ? v.replace(HIDDEN_ALL_RE, '') : v)) : t)) : body.tags
      body = { ...body, content, tags }
    }
    template = validateTemplate(body, { sitePubkey: getPublicKey(sk) })
  } catch (e) {
    return bad(e instanceof Error ? e.message : 'invalid template')
  }

  const event = finalizeEvent(template, sk)
  // ⚠️ THE BROWSER PUBLISHES IT. This endpoint never touches a relay: an
  // outbound socket per request is a second thing to abuse, and the client
  // already holds the relay set and the publish path.
  return new Response(JSON.stringify({ event }), {
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

// Only POST is exported deliberately. A GET then falls through to the asset
// handler and answers 404, measured under `wrangler pages dev` — NOT the 405
// this comment first claimed. An `onRequest` catch-all returning 405 for other
// methods was written and removed: beside a method-specific handler its
// precedence is easy to get wrong, and 404 on a path that only exists for POST
// is an honest answer.

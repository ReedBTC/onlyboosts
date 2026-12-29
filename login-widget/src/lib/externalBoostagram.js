/**
 * Boostagram + Nostr-note builders for the EXTERNAL-episode boost flow.
 *
 * DELIBERATELY SEPARATE from lib/boostagram.js. That file drives the LB boost
 * (kind 30078 metadata for the LB bot, LB-branded kind-1 share). This file has
 * nothing to do with LB stats/bots: external boosts publish no 30078, and the
 * kind-1 note carries the *external* show's guid tags — none of the
 * OnlyBoostsEp / site-feed markers the site pipeline filters on.
 *
 * Wire format mirrors Boost Me Bitch / the Podcasting 2.0 boostagram spec so
 * the podcasters' tooling (Helipad, etc.) parses our boosts like any other.
 */

const TLV_BOOSTAGRAM = 7629169  // Podcasting 2.0 TLV record for the boostagram JSON
/**
 * ⚠️ THE MESSAGE CAP IS 300 BYTES OF UTF-8, NOT 300 CHARACTERS. Reed's call,
 * 2026-09-09, measured rather than inherited (it was 200, BMB's number).
 *
 * The only hard limit on a keysend boost is Lightning's 1,300-byte onion,
 * shared between the route's hops and the final hop's custom records, and it
 * counts bytes. A boostagram that does not fit is not truncated: the wallet
 * cannot build the onion, or finds no route short enough, and the leg fails.
 * Modelled over 800 indexed episodes with this builder's own output, a
 * five-hop reserve, `url` as the feed URL and `boost_link` as the episode
 * page: 300 bytes fits 98% of episodes at five hops and every one at four;
 * 350 fits 84%; 400 fits 28%. The lnaddress path is bounded separately by
 * each recipient's `commentAllowed` (Alby 255, Fountain 500), which
 * buildLnurlComment already honours. *The Boostagram Message Cap* in
 * docs/money-paths.md carries the measurement.
 *
 * `clipMessage` cuts on a character boundary, never inside a code point, so
 * an emoji at the edge is dropped whole rather than left as a broken byte.
 */
import { receiptQuote } from '../../../assets/js/zap-receipt.js'
import { splitGif, gifImetaTag, sliceWholeUrls } from './gif.js'
import { splitVoice } from './voiceMessage.js'

export const MAX_MESSAGE_BYTES = 300
const _enc = new TextEncoder()
export function utf8Bytes(s) { return _enc.encode(String(s || '')).length }
export function clipMessage(s, max = MAX_MESSAGE_BYTES) {
  let out = String(s || '')
  if (utf8Bytes(out) <= max) return out
  const chars = Array.from(out)
  let n = 0, i = 0
  for (; i < chars.length; i++) { const b = utf8Bytes(chars[i]); if (n + b > max) break; n += b }
  return chars.slice(0, i).join('')
}
// Rides in the TLV record, so it is what the recipient's Helipad (or any other
// boostagram reader) shows as the sending app. Left as LB's on fork; every
// boost sent before this was mislabelled to the podcaster.
const APP_NAME = 'OnlyBoosts'

/**
 * The banner every boost note opened with until 2026-12-28 (Reed's new format
 * has none). Still exported: the oracle accepts the old note from a cached
 * widget, and the tests build that note.
 *
 * A bare image URL on its own line is what Nostr clients render inline, so this
 * is the note's picture rather than a link in it. It leads the content because
 * that is where a client puts the preview.
 *
 * ⚠️ THE SIGNING ORACLE PINS THIS EXACT STRING. `functions/api/sign-boost.js`
 * refuses anything that does not open with a boost note's own shape, and with a
 * URL in front of that shape the check has to know the URL. **Change it here
 * and change `BOOST_BANNER_URL` there in the same commit**, or every site-signed
 * note starts failing; `scripts/test-sign-boost.mjs` asserts the two agree, so
 * that failure lands in the test rather than in production.
 *
 * ⚠️ IT IS NOT AN `r` TAG. `r` is the episode's own URL, which is what a client
 * and this index both read as "what this note is about". A second one pointing
 * at a decoration would make that ambiguous.
 */
// Since 2026-12-05 the banner carries the D5 mark and is served by the site itself
// (assets/brand/note_banner.html renders it). ⚠️ A PUBLISHED NOTE CARRIES THIS URL
// FOREVER: a new banner gets a new filename, never a new file at this one.
export const BOOST_BANNER_URL = 'https://onlyboosts.social/assets/note-banner-boost-2026-12.png'

/**
 * The banner a SITE DONATION note opens with.
 *
 * ⚠️ A DONATION IS NOT A BOOST, AND THE TWO NOTES ARE DELIBERATELY DIFFERENT
 * OBJECTS. A boost pays a third party's value block and belongs in this index;
 * a donation pays OnlyBoosts and must not. Giving them one banner would make
 * the one visible difference between them the wording of a single line.
 *
 * ⚠️ THE SIGNING ORACLE PINS THIS STRING TOO, exactly as it pins the boost
 * banner. `functions/api/sign-boost.js` restates it as `DONATION_BANNER_URL`;
 * change it here and there in one commit, and `scripts/test-sign-boost.mjs`
 * fails if the two drift.
 */
export const DONATION_BANNER_URL = 'https://onlyboosts.social/assets/note-banner-donation-2026-12.png'

/** Where a donation note points. The site itself: there is no episode. */
export const DONATION_URL = 'https://onlyboosts.social/'

/**
 * A typed "From" name, as it is allowed to appear in a note the BOT signs.
 *
 * ⚠️ THIS IS THE ONLY PLACE A DONOR'S TYPED TEXT BECOMES ONE OF THE BOT'S OWN
 * STRUCTURED LINES, so it is bounded here rather than at the call site. Two
 * things are stripped and both are about the collector rather than about
 * looks:
 *
 *   - **Newlines**, because the body is read line by line. A name carrying one
 *     could add a whole line of its own to a note published under our identity.
 *   - **The mobile-phone emoji**, because `📱 via <App>` is the attribution
 *     line `clients.py#_VIA_RE` reads to fill `client_via`. That regex
 *     `.search`es, so our own line 1 wins today whatever the name says; the
 *     strip is what keeps that true if the lines are ever reordered.
 *
 * The cap is 40 characters, matching the 16-character display cap on
 * `/booster` in spirit rather than in figure: this one is a line of prose in a
 * permanent public note, not a button label.
 */
export const MAX_SENDER_NAME_CHARS = 40
export function sanitizeSenderName(value) {
  return String(value || '')
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
    .replace(/\u{1F4F1}/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SENDER_NAME_CHARS)
    .trim()
}

// Hex-encode a UTF-8 string (browser — no Buffer).
export function hexEncode(str) {
  return [...new TextEncoder().encode(str)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// 32-byte random preimage, hex. Some NWC wallets (Zeus embedded node) require
// the client to supply the keysend preimage; wallets that generate their own
// ignore it and return theirs.
export function randomPreimageHex() {
  return [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Build a Podcasting 2.0 boostagram for a single leg.
 * @param {object} p
 * @param {number} p.legMsats     - this leg's amount (msats)
 * @param {number} p.totalMsats   - the whole boost's amount (msats)
 * @param {string} [p.message]
 * @param {string} [p.senderName]
 * @param {string} [p.senderPubkey] - hex pubkey when the booster is signed in
 * @param {string} [p.showTitle]
 * @param {string} [p.episodeTitle]
 * @param {string} [p.podcastGuid]
 * @param {string} [p.itemGuid]
 * @param {string} [p.feedUrl]     - the show's RSS feed URL → `url` (bLIP-10: "RSS feed URL of podcast")
 * @param {string} [p.boostLink]   - the episode's page here, or Boost Me Bitch → `boost_link`
 * @param {string} [p.recipientName]
 * @param {string} [p.boostUuid]
 * @param {number} [p.ts]             - seconds into the episode at the press, when it was playing
 * @param {string} [p.remoteFeedGuid] - the song playing then (a value time split), its feed
 * @param {string} [p.remoteItemGuid] - and its item
 */
export function buildBoostagram({
  legMsats, totalMsats, message, senderName, senderPubkey,
  showTitle, episodeTitle, podcastGuid, itemGuid, feedUrl, boostLink, recipientName, boostUuid,
  ts = null, remoteFeedGuid = null, remoteItemGuid = null,
}) {
  const b = {
    action: 'boost',
    app_name: APP_NAME,
    value_msat: legMsats,
    value_msat_total: totalMsats,
    // bLIP-10: the position in the episode. Zero, as it always was, unless the
    // /episode player was playing when Boost was pressed.
    ts: Number.isFinite(ts) && ts > 0 ? Math.floor(ts) : 0,
  }
  const msg = (message || '').trim()
  if (msg) b.message = clipMessage(msg)
  if (senderName) b.sender_name = senderName
  if (senderPubkey) b.sender_id = senderPubkey
  if (showTitle) b.podcast = showTitle
  if (episodeTitle) b.episode = episodeTitle
  if (podcastGuid) b.guid = podcastGuid
  if (itemGuid) b.episode_guid = itemGuid
  // ⚠️ TWO FIELDS, TWO LINKS. Both carried the BMB episode URL until
  // 2026-09-09, ~125 bytes twice over, in a payload whose ceiling is the onion.
  // bLIP-10 defines `url` as the podcast's RSS feed URL and `boost_link` as
  // the app's own link to the episode; Helipad reads neither by name (it keeps
  // the raw TLV), so the feed URL costs about half what the duplicate did and
  // the spec is met. `boostLink` is the note's own link: our /episode page for
  // a titled episode, BMB for one without a page.
  if (feedUrl) b.url = feedUrl
  if (boostLink) b.boost_link = boostLink
  if (recipientName) b.name = recipientName
  if (boostUuid) b.uuid = boostUuid
  // bLIP-10's two fields for a boost made during a value time split: the song
  // the window names. On every leg of the boost, the song's and the show's,
  // since they describe the moment rather than the recipient; the show's own
  // `guid` / `episode_guid` above stay the show's.
  if (remoteFeedGuid && remoteItemGuid) {
    b.remote_feed_guid = remoteFeedGuid
    b.remote_item_guid = remoteItemGuid
  }
  return b
}

// NWC pay_keysend TLV records — values HEX-encoded per NIP-47.
export function toTlvHex(boostagram, recipient) {
  const records = [{ type: TLV_BOOSTAGRAM, value: hexEncode(JSON.stringify(boostagram)) }]
  if (recipient.customKey && recipient.customValue) {
    const ck = Number(recipient.customKey)
    if (Number.isFinite(ck)) records.push({ type: ck, value: hexEncode(recipient.customValue) })
  }
  return records
}

// WebLN keysend customRecords — PLAIN UTF-8. WebLN providers (Alby, Mutiny)
// hex-encode internally; pre-hexing here double-encodes and the receiver
// can't JSON.parse the boostagram.
export function toWeblnRecords(boostagram, recipient) {
  const records = { [String(TLV_BOOSTAGRAM)]: JSON.stringify(boostagram) }
  if (recipient.customKey && recipient.customValue) records[recipient.customKey] = recipient.customValue
  return records
}

// ⚠️ THE FULL-CREDIT FLOOR, Reed's call, 2026-11-11: a boost with at least
// this share of its sats landed may be posted at the amount the donor typed.
// Kept as a fraction of two integers so the comparison never touches a float.
// See "The Note Says One Number" in docs/money-paths.md.
export const FULL_CREDIT_NUM = 9
export const FULL_CREDIT_DEN = 10

/**
 * Which figure a boost's note carries, and whether it discloses a shortfall.
 * Pure, so the rule the modal shows and the rule the note is built from are
 * one function and `test-sign-boost.mjs` can hold its edges.
 *
 * ⚠️ A SPLIT THE WALLET WAS HANDED AND NEVER ANSWERED FOR COUNTS AS LANDED,
 * SINCE 2026-11-11 (Reed's call, the evening of the day the floor shipped).
 * His first real boost on it: 333 sats over five splits, four confirmed, and
 * the fifth (150 sats) left unconfirmed by a wallet that did not answer in
 * time. The note went out as "183 sats, 4 of 5 splits paid". His node showed
 * the fifth as paid. That is the second measured timeout of this kind and the
 * second that was a settled payment (see paymentLookup.js, 2026-09-04); none
 * measured so far was a payment that did not happen. So the published record
 * was wrong in the one direction boosters complain about, on no evidence.
 * His rule: "we better be damn sure that the thing failed if we're going to
 * mark it as failed", and if still unsure after a wait, count it.
 *
 * Three states, then. CONFIRMED (`paidSats`, `legsPaid`): the wallet or the
 * recipient's server said so. FAILED: the wallet said no, or never sent it;
 * that is the only state that takes sats off the note. UNCONFIRMED
 * (`unconfirmedSats`, `legsUnconfirmed`): sent, no answer either way; it
 * counts.
 *
 * ⚠️ BUT ONLY BESIDE AT LEAST ONE CONFIRMED SPLIT. A wallet that is offline
 * leaves EVERY split unconfirmed, and a note for that boost would index sats
 * that never moved. One confirmed split is the evidence the wallet was alive
 * and paying during this boost; with none, nothing counts and no note goes
 * out, as before.
 *
 * ⚠️ AND THE EVIDENCE IS THE CONNECTED WALLET'S OWN. A split paid from
 * another wallet by QR is PAID and counts toward `paidSats`, but it says
 * nothing about whether the connected wallet sent the splits it never
 * answered for; with that wallet quiet, one QR payment would otherwise lift
 * every unconfirmed split into the note at the full figure. The caller passes
 * `walletPaidSats`, the PAID splits the connected wallet itself sent, and only
 * that may make unconfirmed splits count. It defaults to `paidSats` for a
 * caller with no QR path.
 *
 * ⚠️ OR THE BOOSTER'S OWN WORD, WHERE THE WALLET GAVE NONE (Reed's call,
 * 2026-11-12). With nothing confirmed the app cannot tell an offline wallet
 * from one that paid and never answered (a browser-extension wallet has no
 * way to be asked afterwards), but the booster can open their wallet and
 * look. `attested` is their press on "It went through in my wallet": the
 * unconfirmed splits then count exactly as they would beside a confirmed
 * one. It is never set by anything but that press, a FAILED split still
 * comes off the figure, and no split's status changes because of it.
 *
 *   - `landedSats`, `landedLegs`: confirmed plus counted-unconfirmed. These
 *     are what the note, the screen and the 90% floor all read;
 *   - `eligible`: a PARTIAL boost (some split FAILED) with at least 90% of
 *     the intended sats landed. Never a donation (one leg, so there is no
 *     partial), never a boost where nothing confirmed, never one where
 *     everything landed (nothing to choose);
 *   - `full`: eligible and the booster did not pick the lesser figure;
 *   - `sats`: the note's one number, in the text, the `amount` tag and the
 *     quoted receipt alike;
 *   - `short`: the note prints "N of M splits paid", N being `landedLegs`.
 *     Only ever beside the LESSER figure; a full-credit note says nothing
 *     about splits.
 *
 * `choice` is 'intended' (the default) or 'paid'. It is read only when the
 * boost is eligible, so a stale choice cannot lift a boost under the floor.
 */
export function resolveNoteFigure({
  paidSats, intendedSats, legsPaid, legsTotal,
  unconfirmedSats = 0, legsUnconfirmed = 0, walletPaidSats, attested = false,
  donation = false, choice = 'intended',
}) {
  const whole = (n) => Math.max(0, Math.floor(Number(n) || 0))
  const paid = whole(paidSats)
  const intended = whole(intendedSats)
  const counts = attested === true
    || whole(walletPaidSats === undefined ? paidSats : walletPaidSats) > 0
  const landedSats = paid + (counts ? whole(unconfirmedSats) : 0)
  const landedLegs = whole(legsPaid) + (counts ? whole(legsUnconfirmed) : 0)
  const eligible = !donation && landedSats > 0 && landedSats < intended
    && landedSats * FULL_CREDIT_DEN >= intended * FULL_CREDIT_NUM
  const full = eligible && choice !== 'paid'
  return {
    eligible,
    full,
    sats: full ? intended : landedSats,
    short: !full && landedLegs < whole(legsTotal),
    landedSats,
    landedLegs,
  }
}

/**
 * Unsigned kind-1 "I boosted" note for an external episode. Uses the external
 * show's NIP-73 guid tags + the Boost Me Bitch episode URL; keeps
 * client=onlyboosts.social; NO `nostr:` mention (external shows have no
 * Nostr identity we can vouch for). Published only when the booster is signed
 * in (user-signed), after settlement confirms — the caller enforces that.
 *
 * ⚠️ `paidSats` IS THE NOTE'S ONE FIGURE, AND THE CALLER DECIDES WHICH FIGURE
 * THAT IS. It is printed in the text and written to the `amount` tag, which is
 * exactly what the collector and the edge ingest read, so it becomes a row in
 * this site's own dataset. A boost distributes across a show's value block and
 * any leg of it can fail, so what settled and what the donor typed differ on
 * every partial. The rule since 2026-11-11 (Reed's call, after boosters said
 * the old one was unforgiving and that the number they typed is the point of
 * the boost):
 *
 *   - at least 90% of the intended sats settled: the note may carry the
 *     INTENDED total, and then it says nothing about splits. The caller
 *     passes the intended sats with `legsPaid === legsTotal`;
 *   - otherwise, or when the booster picks it: the note carries what
 *     SETTLED, with the splits line below. The caller passes the settled
 *     sats and the real counts.
 *
 * One figure, in every place a figure goes, and no second tag recording the
 * other one (Reed: other apps would see it and wonder what it is). Until that
 * day the figure was always what settled. `resolveNoteFigure` below owns the
 * threshold; this builder only prints what it is handed. The caller recomputes from live leg state at the moment of
 * sharing, so a leg that succeeded on retry is counted.
 *
 * `legsPaid` / `legsTotal` disclose a shortfall in words, and ONLY ride a
 * note whose figure is the lesser one: a full-credit note with "7 of 8
 * splits paid" under it contradicts itself. `legsTotal` excludes legs
 * allocated zero sats: a leg that was never attempted did not fail, and
 * counting it would understate the outcome.
 */
export function buildExternalNoteTemplate({
  paidSats, legsPaid, legsTotal, message, senderName, showTitle, episodeTitle, podcastGuid, itemGuid, bmbUrl,
  mentionPubkeys = [], receipt = null, gif = null, song = null, artist = null, playlistGuid = null,
}) {
  const sats = Number(paidSats) || 0
  const paid = Number(legsPaid) || 0
  const total = Number(legsTotal) || 0
  // A picked GIF arrives as the message's last line (gif.js#withGif). It goes
  // on a line of its own under the quoted words, never inside the quotation
  // marks, where a client's link parser would take the closing mark with it.
  // A voice clip's link (voiceMessage.js#withVoice, 2026-12-06) is the line
  // after the GIF's and is treated the same way: split off first, printed
  // last. No `imeta` is written for it; an .mp3 link is enough for every
  // client that plays one, and the oracle admits `imeta` for a GIF only.
  const { text: rest, voiceUrl } = splitVoice(message)
  const { text: msg, gifUrl } = splitGif(rest)
  const from = sanitizeSenderName(senderName)
  // ⚠️ THE NOTE'S FORMAT IS REED'S (2026-12-28), SHARED WITH ONLYBOOSTS RADIO
  // AND THE BOOSTBOT: blocks separated by one blank line, an empty block left
  // out. No banner, no 🎙️ show line: the link's preview names the thing.
  //
  //   ⚡Boosted <n> sats 📱 via onlyboosts.social · <paid> of <total> splits paid
  //                                        (the count only on a note at the lesser figure;
  //                                         on the same line, Reed 2026-12-29)
  //
  //   👤 From <name>                       (only on the bot route, with a name)
  //
  //   <message, plain, its own line breaks kept>
  //   <GIF link> <voice link>
  //
  //   🎵 <song> - <artist>                 (a song inside an episode whose split landed)
  //   <link: the thing boosted>
  //   <receipt reference>
  //
  // `functions/api/sign-boost.js` (fitNewFreeText) reads this grammar back.
  // "splits" rather than "legs": it is the word the value-block spec and the
  // podcast apps use, and this line is read by people outside this codebase.
  const splits = total > 0 && paid < total ? ` · ${paid} of ${total} splits paid` : ''
  const head = [`⚡Boosted ${sats.toLocaleString('en-US')} sats 📱 via onlyboosts.social${splits}`]
  // ⚠️ THE NAME IS PROSE AND NOTHING ELSE — no `p` tag, no author claim, no
  // `proxy_for_pubkey` (boost-login.md D2/D15). Nothing can verify that the
  // person named authorised a note signed by a key they do not hold, so the
  // booster this index credits is the signing identity and only that. The line
  // exists so a reader of the note can see who the sats came from.
  //
  // Only the caller on the bot path passes it, and only a name somebody typed
  // (Reed, 2026-12-28: an anonymous boost has no From line). A donor-signed
  // note is already from the donor.
  const fromBlock = from ? [`👤 From ${from}`] : []
  const body = []
  if (msg) body.push(clipMessage(msg))
  if (gifUrl) body.push(gifUrl)
  if (voiceUrl) body.push(voiceUrl)
  const tail = []
  // ⚠️ A SONG INSIDE AN EPISODE IS NAMED ONLY WHEN THE CALLER SAYS ITS SPLIT LANDED, and
  // the caller decides that from live leg state (BMB's rule). A note naming a
  // song that was never paid would credit it with sats it did not get. The
  // link stays the episode's (Reed, 2026-12-28, "4B"): the line says which
  // song. One line: a title's own breaks are folded.
  const songPair = song && song.feedGuid && song.itemGuid && song.itemGuid !== itemGuid
  const oneLine = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '')
  if (songPair && oneLine(song.title)) {
    tail.push(`🎵 ${oneLine(song.title)}${oneLine(song.artist) ? ` - ${oneLine(song.artist)}` : ''}`)
  }
  if (bmbUrl) tail.push(bmbUrl)
  // ⚠️ THE ONE RECEIPT THIS NOTE QUOTES: the bot-signed summary for the
  // note's own figure (summaryReceipt.js, assets/js/zap-receipt.js). Fountain lists
  // the note off the `q` tag below and draws its ⚡ figure off THIS line, so
  // both halves are written. Never a leg's own receipt: Fountain renders the
  // first quote and nothing else, and a leg's figure is not the boost's. A
  // boost with no receipt (the oracle off, no relay took it, the signer
  // declined the 9734) has no reference line; the collector reads `amount`,
  // never the quote.
  const quote = receipt?.id && receipt?.pubkey ? receiptQuote(receipt) : null
  if (quote) tail.push(quote.line)
  const lines = [head, fromBlock, body, tail].filter((b) => b.length).map((b) => b.join('\n'))

  const tags = [
    ['t', 'boost'],
    ['t', 'podcast'],
    // Topic tags NIP-73 boost consumers key on to tell a boost note from any
    // other kind 1. Our own collector also accepts a bare `t=boost`
    // (classify.py#BOOST_TOPIC_TAGS), but nothing else does, so a note without
    // these is invisible to every indexer but ours.
    ['t', 'boostagram'],
    ['t', 'value4value'],
    ['client', 'onlyboosts.social'],
  ]
  if (bmbUrl) tags.push(['r', bmbUrl])
  if (podcastGuid) { tags.push(['i', `podcast:guid:${podcastGuid}`]); tags.push(['k', 'podcast:guid']) }
  if (itemGuid) { tags.push(['i', `podcast:item:guid:${itemGuid}`]); tags.push(['k', 'podcast:item:guid']) }
  // ⚠️ THE SONG'S PAIR GOES LAST, AND THERE ARE NEVER MORE THAN TWO ITEMS.
  // The collector (split_credit) credits a note naming exactly two distinct
  // items by finding one in the other's feed's time splits, and both it and
  // the edge ingest file the boost under the LAST pair: the song, as they do
  // Boost Me Bitch's. The host's share is its boost_credits row. Same shape
  // as BMB's notes, host first.
  if (songPair && podcastGuid && itemGuid) {
    tags.push(['i', `podcast:guid:${song.feedGuid}`])
    tags.push(['i', `podcast:item:guid:${song.itemGuid}`])
  }
  // ⚠️ A SONG BOOSTED FROM A PLAYLIST'S PAGE NAMES THE PLAYLIST, AFTER THE SONG
  // (Reed, 2026-12-19: "if you boost a song while you're viewing it from the
  // playlist page ... then sure"). Boost Me Bitch's shape since 2026-11-18,
  // read off its notes on relay.onlyboosts.social: the song's own feed and
  // item, each with its `k`, then the playlist's `podcast:guid` with no `k` of
  // its own. The song's feed stays in the feed position, where every other
  // app credits a boost; the playlist guid last is what the collector and
  // the edge ingest file as the boost's as-signed guid, and the collector
  // credits it to the song through canonical_guid. Only on a plain song
  // boost: a song played inside an episode already names two items, and a
  // note never names more. Tags only: what is paid is the song's own block.
  if (playlistGuid && !songPair && podcastGuid && itemGuid && playlistGuid !== podcastGuid) {
    tags.push(['i', `podcast:guid:${playlistGuid}`])
  }
  tags.push(['amount', String(Math.round(sats * 1000))])
  if (quote) tags.push(quote.tag)
  const imeta = gifImetaTag(gif, gifUrl)
  if (imeta) tags.push(imeta)
  for (const t of mentionTags(mentionPubkeys)) tags.push(t)

  return { kind: 1, created_at: Math.floor(Date.now() / 1000), content: lines.join('\n\n'), tags }
}

/**
 * NIP-27: a `p` tag for every person the message mentions as `nostr:npub1…`,
 * so their client can notify them. ⚠️ THE DONOR ROUTE ONLY. The caller passes
 * the list when the donor's own key signs, and nothing when the site's bot
 * does: `functions/api/sign-boost.js` refuses `p` outright, because a note
 * that mentions strangers under an identity carrying our NIP-05 is the
 * harassment vehicle its allowlist exists to close. The mention still rides
 * in the text on that route and renders as one; it just notifies nobody.
 * The default is empty so the oracle's test, fed by this builder, sees the
 * shape it validates.
 */
function mentionTags(pubkeys) {
  const out = []
  for (const pk of Array.isArray(pubkeys) ? pubkeys : []) {
    const hex = String(pk || '').toLowerCase()
    if (/^[0-9a-f]{64}$/.test(hex) && !out.some((t) => t[1] === hex)) out.push(['p', hex])
  }
  return out
}

/**
 * The Nostr note for a SITE DONATION: sats to OnlyBoosts itself, one leg at
 * 100% to `RECIPIENT_LUD16`, no podcast and no episode behind it.
 *
 * It is the boost note's twin by design — same banner-then-⚡-line shape, same
 * `👤 From` line on the bot path, same `💬 "…"` message — because a reader
 * should recognise it instantly as the same site speaking. What differs is
 * every machine-readable part, and that is the whole point of it being a
 * separate builder:
 *
 * ⚠️ IT CARRIES NO NIP-73 TAGS, NO BOOST TOPIC TAGS AND NO `amount` TAG, AND
 * ALL THREE OMISSIONS ARE LOAD-BEARING. This site's own collector decides what
 * is a boost in two places, and a donation must fail both:
 *
 *   - `scan.py` REQs `{kinds:[1], "#k": BOOST_FILTER_K}`, so a note with no `k`
 *     tag is never even fetched. That is what keeps the existing site tip out
 *     of the index today, and it is the outer guard here.
 *   - `classify.py` then sets `is_boost` from EITHER a `t` tag in
 *     {boostagram, value4value, boost} OR a positive `amount` tag. So carrying
 *     either one would make a donation an indexed boost the moment anything
 *     widened that filter — a boost to no show, in an index whose whole subject
 *     is podcast boosts.
 *
 * This follows the decision `FEED_GUID = null` already records: OnlyBoosts is a
 * client, not a podcast, so it has nothing to claim a boost against. The sats
 * figure lives in the note's own text, where a reader can see it and no indexer
 * will mistake it for a boostagram.
 *
 * ⚠️ AND IT IS WHY THE ORACLE NEEDS A SECOND SHAPE. `validateBoostTemplate`
 * REQUIRES `t=boostagram`, `t=value4value` and exactly one `amount` — the exact
 * three things this note must not have — so a donation cannot be signed by the
 * bot through the boost path. See `validateDonationTemplate` there.
 */
export function buildDonationNoteTemplate({ paidSats, message, senderName, mentionPubkeys = [], gif = null }) {
  const sats = Number(paidSats) || 0
  const { text: msg, gifUrl } = splitGif(message)   // as in the boost note
  const from = sanitizeSenderName(senderName)
  // The boost note's format (Reed, 2026-12-28): blocks, one blank line
  // between, no banner. Same rule for the name: prose only, never a `p` tag or
  // an author claim, and only a name somebody typed on the bot path.
  const blocks = [[donationHeadline(sats)]]
  if (from) blocks.push([`👤 From ${from}`])
  const body = []
  if (msg) body.push(clipMessage(msg))
  if (gifUrl) body.push(gifUrl)
  if (body.length) blocks.push(body)
  blocks.push([DONATION_URL])
  const lines = blocks.map((b) => b.join('\n'))

  const tags = [
    // `donation` and `onlyboosts` are deliberately outside the collector's
    // BOOST_TOPIC_TAGS set. Do not add `boost`, `boostagram` or `value4value`
    // here to "make it findable"; that is the one change that files a donation
    // as a podcast boost.
    ['t', 'donation'],
    ['t', 'onlyboosts'],
    ['client', 'onlyboosts.social'],
    ['r', DONATION_URL],
  ]
  const imeta = gifImetaTag(gif, gifUrl)
  if (imeta) tags.push(imeta)
  for (const t of mentionTags(mentionPubkeys)) tags.push(t)   // donor route only; see mentionTags

  return { kind: 1, created_at: Math.floor(Date.now() / 1000), content: lines.join('\n\n'), tags }
}

/**
 * The donation note's second line, and the ONLY place its wording is decided.
 *
 * ⚠️ THE ORACLE MATCHES THIS LINE WHOLE, NOT AS A PREFIX. A donation note
 * carries no `amount` tag, so this string is where the figure lives, and
 * `functions/api/sign-boost.js` reads the sats back out of it to apply the same
 * cap the boost path applies to its tag. Change the wording here and the
 * regex there in one commit; `scripts/test-sign-boost.mjs` feeds the validator
 * from this builder, so a drift fails the test rather than production.
 */
export function donationHeadline(sats) {
  return `⚡Donated ${Number(sats || 0).toLocaleString('en-US')} sats to OnlyBoosts 📱 via onlyboosts.social`
}

/**
 * The LNURL comment an lnaddress leg sends, carrying a BoostBox descriptor when
 * one could be stored.
 *
 * Helipad reads `rss::payment::boost <url>` out of the invoice memo, HEADs that
 * URL and pulls the full boostagram from an `x-rss-payment` header. That is the
 * only channel an lnaddress leg has: a keysend leg carries its metadata inline
 * in the TLV, and this one has nothing but the comment.
 *
 * ⚠️ THE DESCRIPTOR IS WHOLE OR IT IS ABSENT, AND THAT IS THE ENTIRE POINT OF
 * THIS FUNCTION. The obvious version is `${desc} ${message}`.slice(0, allowed),
 * and it is wrong in a way that looks fine: `commentAllowed` is 255 at Alby, a
 * truncation cuts from the RIGHT, and the descriptor is on the left — so a long
 * message does not lose its own tail, it shortens the URL into a dead link
 * while having spent the whole allowance on it. The podcaster then gets a
 * comment that is mostly a broken URL and a fetch that 404s, which is worse
 * than the bare message they get today.
 *
 * So: if the descriptor does not fit whole, it is dropped and the message takes
 * the full allowance. If it fits, the message takes whatever is left.
 *
 * ⚠️ A LINK IN THE MESSAGE IS HELD TO THE SAME RULE (2026-11-12, when the GIF
 * picker made a link the message's last line): `sliceWholeUrls` drops a link
 * the cut would land in rather than shortening it. The words before it stay.
 *
 * ⚠️ AND A MISSING DESCRIPTOR IS NEVER FATAL. `/api/boostbox` fails closed on an
 * unconfigured key, a timeout or an upstream refusal, and every one of those
 * arrives here as an empty `descriptorUrl`. The leg still pays and the
 * podcaster still gets the message, which is exactly what shipped before any of
 * this existed.
 */
export function buildLnurlComment({ descriptorUrl, message, commentAllowed }) {
  const allowed = Number(commentAllowed) || 0
  if (allowed <= 0) return ''
  const msg = clipMessage((message || '').trim())
  const url = (descriptorUrl || '').trim()
  if (!url) return sliceKeepingVoice(msg, allowed)

  const descriptor = `rss::payment::boost ${url}`
  // Not merely "too long to be useful": a partial URL is an active harm,
  // because the recipient's tooling will try to fetch it.
  if (descriptor.length > allowed) return sliceKeepingVoice(msg, allowed)
  if (!msg) return descriptor

  // One space between them, so the remaining budget is what is left after it.
  const remaining = allowed - descriptor.length - 1
  if (remaining <= 0) return descriptor
  const rest = sliceKeepingVoice(msg, remaining)
  return rest ? `${descriptor} ${rest}` : descriptor
}

/**
 * `sliceWholeUrls`, except that a voice clip's link, the message's last line
 * (voiceMessage.js#withVoice), is kept whole while it fits and the cut falls
 * on what comes before it. Without this, a comment cut short of a long
 * message dropped the clip with the words after the cut, and the podcaster
 * whose app reads the comment never heard it (Local Bitcoiners'
 * `sliceKeepingLinks`, the Coordinator's review there, 2026-12-06).
 */
export function sliceKeepingVoice(text, max) {
  const s = String(text || '')
  const n = Math.floor(Number(max) || 0)
  if (n <= 0) return ''
  if (s.length <= n) return s
  const { text: rest, voiceUrl } = splitVoice(s)
  if (!voiceUrl || voiceUrl.length > n) return sliceWholeUrls(s, n)
  const head = sliceWholeUrls(rest, n - voiceUrl.length - 1).trimEnd()
  return head ? `${head}\n${voiceUrl}` : voiceUrl
}

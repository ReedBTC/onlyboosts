/* Boost messages, bios and the identifiers inside them, as HTML.
 *
 * ⚠️ THIS MODULE IS IMPORTED FROM BOTH SIDES, and it is the first one that is.
 * `functions/_shared/detail-page.js` imports it by relative path, which esbuild
 * resolves off the filesystem when wrangler bundles the Pages Functions; the
 * browser imports it as `/assets/js/nostr-text.js?v=<VERSION>` like any other
 * module. Two rules follow from that and both are load-bearing:
 *
 *   1. NO DOM, NO `env`, NO `fetch`. Everything here is a pure string→string
 *      function, so the same call produces the same bytes at the edge and in the
 *      browser. That is the whole point: one message renderer rather than two
 *      that agree by inspection.
 *   2. IMPORTS ARE RELATIVE AND STAMPED — `'./thing.js?v=ob-v61'`. The browser
 *      resolves that against this module's own URL and gets the stamped absolute
 *      form; esbuild strips the query and reads the file. An ABSOLUTE
 *      `/assets/js/…` import would resolve in the browser and fail to bundle, so
 *      it is the one form a two-sided module may not use. scripts/stamp-assets.js
 *      knows about both shapes. Its one import is voice-clip.js, the voice
 *      message's box, which is two-sided on the same terms.
 *
 * WHERE IT CAME FROM. Every function below was `functions/_shared/detail-page.js`'s
 * and moved here unchanged when the episode card became one definition — the card
 * renders boost messages, and it renders them at the edge and in the browser, so
 * the tokenizer had to be reachable from both. That file re-exports all of it, so
 * nothing that imported these from there had to change.
 *
 * WHAT THE CLIENT FEEDS USED TO DO INSTEAD, and why they stopped. The homepage
 * built boost messages with `boosts-thread.js#parseSegments`, which decodes with
 * nostr-tools and paints the same `.nostr-mention` chip. Two renderers for one
 * string is exactly the drift the rendering rule exists to prevent, and this is
 * the one of the two that can run in both places — parseSegments needs 102KB of
 * nostr-tools and a DOM. One visible consequence: a `nostr:note1…` or
 * `nostr:nevent1…` inside a boost message became a chip linking to njump on the
 * homepage as it already was on /show and /episode, rather than a quoted-note
 * chip. That was a convergence onto the behaviour three of the four surfaces
 * already had.
 *
 * ⚠️ A NOTE REFERENCE IS NOT SHOWN AT ALL SINCE 2026-10-29 (Reed's ask). The
 * boost note quotes its zap receipt in the body as a final `nostr:nevent1…`
 * because Fountain draws the sats figure off the first quoted receipt and
 * nothing else (see *The Note Quotes One Receipt* in docs/money-paths.md);
 * Fountain, Boost Me Buddy, the relay bots and this site all write it, and
 * on the 200 newest boosts 55 messages ended in one. Rendered as
 * `@nevent1qvz…` it meant nothing to a reader, so `stripNoteRefs` drops
 * every note, nevent and naddr reference, with the whitespace before it,
 * before the message is tokenized; people (npub, nprofile) stay chips. The
 * Boosts page's cards apply the same strip ahead of their own tokenizer. A
 * message that was only the reference renders empty, and the callers emit
 * no body for it. The note itself is untouched: this is only how a message
 * looks here.
 *
 * SINCE 2026-11-07 APP BOILERPLATE GOES THE SAME WAY, AND AN IMAGE URL IS
 * THE PICTURE: see `stripBoilerplate` and `isImageUrl` below. Every renderer
 * calls `tidyBoostMessage`, which is both strips in order.
 */

import { isAudioUrl, voiceClipHtml } from "./voice-clip.js?v=ob-v551";
export { isAudioUrl };

export function htmlEscape(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Matches assets/js/boosts-feed.js#isSafeUrl. Every image and link on these
// pages originates in third-party RSS by way of Podcast Index, so none of it
// reaches href/src unchecked.
export function isSafeUrl(url) {
  if (typeof url !== "string") return false;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch { return false; }
}

export function truncate(s, n) {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  return t.length <= n ? t : t.slice(0, n - 1).trimEnd() + "…";
}

// ── nostr: URIs in boost messages ────────────────────────────────────────────
//
// Only bech32 DECODE is implemented, and only far enough to recover a pubkey.
// Links use the identifier exactly as it appeared in the note, so nothing has
// to be re-encoded; the decode exists purely to look a display name up.

const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

// Returns the data part as bytes, or null. The checksum is verified: an
// identifier that fails it is left as plain text rather than being linked,
// since a corrupted npub would otherwise resolve to somebody else's profile.
function bech32ToBytes(str) {
  const s = String(str).toLowerCase();
  const sep = s.lastIndexOf("1");
  if (sep < 1 || sep + 7 > s.length || s.length > 2000) return null;

  const words = [];
  for (let i = sep + 1; i < s.length; i++) {
    const v = BECH32_CHARSET.indexOf(s[i]);
    if (v === -1) return null;
    words.push(v);
  }

  // bech32 (not bech32m): the polymod of hrp-expansion ++ data must be 1.
  const hrp = s.slice(0, sep);
  const expanded = [];
  for (let i = 0; i < hrp.length; i++) expanded.push(hrp.charCodeAt(i) >> 5);
  expanded.push(0);
  for (let i = 0; i < hrp.length; i++) expanded.push(hrp.charCodeAt(i) & 31);
  let chk = 1;
  for (const v of expanded.concat(words)) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3][i];
  }
  if (chk !== 1) return null;

  // 5-bit groups back to 8-bit, dropping the 6-word checksum.
  const data = words.slice(0, -6);
  const out = [];
  let acc = 0, bits = 0;
  for (const v of data) {
    acc = (acc << 5) | v;
    bits += 5;
    while (bits >= 8) { bits -= 8; out.push((acc >> bits) & 0xff); }
  }
  // Any leftover must be zero padding, per the spec.
  if (bits >= 5 || ((acc << (8 - bits)) & 0xff)) return null;
  return out;
}

const toHex = (bytes) => bytes.map((b) => b.toString(16).padStart(2, "0")).join("");

// npub → the pubkey. nprofile → the pubkey in its TLV type-0 record.
function pubkeyFromBech32(id) {
  const bytes = bech32ToBytes(id);
  if (!bytes) return null;
  if (/^npub1/i.test(id)) return bytes.length === 32 ? toHex(bytes) : null;
  if (/^nprofile1/i.test(id)) {
    for (let i = 0; i + 2 <= bytes.length; ) {
      const type = bytes[i], len = bytes[i + 1];
      if (i + 2 + len > bytes.length) return null;
      if (type === 0) return len === 32 ? toHex(bytes.slice(i + 2, i + 34)) : null;
      i += 2 + len;
    }
  }
  return null;
}

const NOSTR_URI_RE = /nostr:((?:npub|nprofile|note|nevent|naddr)1[023456789acdefghjklmnpqrstuvwxyz]+)/gi;
const URL_RE = /https?:\/\/[^\s<>"']+/gi;
// A reference to a NOTE (not a person), with the whitespace run before it.
const NOTE_REF_RE = /\s*nostr:(?:note|nevent|naddr)1[023456789acdefghjklmnpqrstuvwxyz]+/gi;

/* A boost message with its note references removed: the quoted zap receipt
 * at the foot of most boost notes, and any other note1/nevent1/naddr1 token,
 * which no card here can render as anything a reader can use. Only when
 * something was removed is the result trimmed, so a message with no
 * reference renders byte for byte as before. */
export function stripNoteRefs(text) {
  const src = String(text == null ? "" : text);
  const out = src.replace(NOTE_REF_RE, "");
  return out === src ? src : out.trim();
}

// Every pubkey mentioned across a set of boost messages, for the name lookup.
export function mentionedPubkeys(messages) {
  const out = new Set();
  for (const m of messages) {
    for (const match of String(m || "").matchAll(NOSTR_URI_RE)) {
      const pk = pubkeyFromBech32(match[1]);
      if (pk) out.add(pk);
    }
  }
  return [...out];
}

/* ⚠️ A BIO IS TYPED BY A HUMAN, SO ITS MENTIONS HAVE NO `nostr:` PREFIX.
 *
 * NIP-27 says a CLIENT composing note content emits `nostr:npub1…`, which is
 * what NOSTR_URI_RE above matches and why boost messages tokenize correctly. A
 * kind-0 `about` is not composed by a client — someone types it into a profile
 * editor — so the overwhelmingly common form there is a naked `npub1…`, or one
 * with a leading `@`. Measured on a live profile in the index
 * (npub1yvscx9v…, Sir Spencer): two mentions in the bio, both bare, both
 * rendering as 63 characters of raw bech32 because this pattern demanded the
 * scheme.
 *
 * Only npub and nprofile, because only those are PEOPLE. A `note1…` in a bio has
 * no face and no name to show, and pubkeyFromBech32 returns null for it anyway,
 * so it stays text.
 *
 * The lookbehind keeps `foonpub1…` from matching mid-token. The bech32 checksum
 * gate in the renderer is the real guard against a false positive: a word that
 * merely begins `npub1` fails it and degrades to text.
 *
 * An npub sitting INSIDE a URL (njump.me/npub1…) is handled by the ordering in
 * scanSpans rather than by this pattern: the URL span starts earlier, wins the
 * cursor, and the mention span inside it is skipped.
 */
const BIO_MENTION_RE = /(?<![0-9a-z])(?:nostr:|@)?((?:npub|nprofile)1[023456789acdefghjklmnpqrstuvwxyz]+)/gi;

/* Find the mentions and bare URLs in a string, in document order.
 *
 * Shared by renderMessage and renderBioText, which tokenize identically and
 * differ only in what they emit — and in which mention pattern they pass, which
 * is the whole reason it is a parameter. A URL that falls inside a mention span
 * is skipped rather than double-matched.
 */
function scanSpans(src, mentionRe = NOSTR_URI_RE) {
  const spans = [];
  for (const m of src.matchAll(mentionRe)) spans.push({ start: m.index, end: m.index + m[0].length, id: m[1], value: m[0], kind: "nostr" });
  for (const m of src.matchAll(URL_RE)) {
    if (spans.some((s) => m.index >= s.start && m.index < s.end)) continue;
    spans.push({ start: m.index, end: m.index + m[0].length, id: m[0], kind: "url" });
  }
  spans.sort((a, b) => a.start - b.start);
  return spans;
}

/* One link, escaped and bounded. Shared by renderMessage and renderBioText.
 *
 * ⚠️ TRAILING SENTENCE PUNCTUATION IS NOT PART OF THE URL. The URL pattern is
 * greedy to the next whitespace, so "book at https://example.com/hire." put the
 * full stop inside the href and produced a link that 404s. It is trimmed back
 * and re-emitted as text after the anchor, which is what linkifyNotes on
 * /episode/<guid> has always done and what this had not.
 *
 * This corrects boost messages on every surface, since all of them now share
 * this function — the same defect was live on every message carrying a
 * sentence-final URL.
 */
function linkOut(url, media = false) {
  const raw = String(url).replace(/[.,;:!?)\]]+$/, "");
  const tail = String(url).slice(raw.length);
  if (!isSafeUrl(raw)) return htmlEscape(raw) + htmlEscape(tail);
  if (media && isImageUrl(raw)) {
    return `<a class="msg-media" href="${htmlEscape(raw)}" target="_blank" rel="noopener noreferrer">` +
      `<img src="${htmlEscape(raw)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" /></a>` + htmlEscape(tail);
  }
  // A voice message (or any audio link): the player's box, which
  // voice-player.js makes playable in the browser. See voice-clip.js.
  if (media && isAudioUrl(raw)) return voiceClipHtml(raw) + htmlEscape(tail);
  return `<a href="${htmlEscape(raw)}" title="${htmlEscape(raw)}" target="_blank" rel="noopener noreferrer">${htmlEscape(linkLabel(raw))}</a>` + htmlEscape(tail);
}

/* A booster's kind-0 `about` as HTML, for the header on /booster/<npub>.
 *
 * Same tokenizer as renderMessage, one deliberate difference in what it emits:
 *
 * ⚠️ A MENTION LINKS TO NJUMP, AND THAT REVERSES AN EARLIER DECISION. It used to
 * emit no link at all. The reasoning was sound on its own terms — /booster/<npub>
 * only exists for people who have BOOSTED, which a mentioned npub need never have
 * done, so linking there would 404 for most of them — but it went on to reject
 * njump as well, on the grounds that "a row of outbound chips would read as the
 * bio's main content". That objection was about the CHIP: a rounded pill with a
 * tinted background sitting in the middle of a sentence. The treatment is inline
 * link-coloured text now (see `.bs-mention` in booster-page.css), so the reason
 * not to link went away with the pill — and a mention styled as a link that is
 * not one is a worse affordance than either.
 *
 * njump rather than /booster/<npub> for the original reason, which still holds:
 * njump resolves ANY npub, so every mention gets the same destination rather than
 * some linking and some not. It is also what a boost message's mentions have
 * always done, so the site now has one answer instead of two.
 *
 * ⚠️ IT SHOWS A FACE. The chip is a small avatar plus the display name, which is
 * how every Nostr client renders a mention and is why the profile lookup
 * returns pictures. A mention we cannot resolve degrades to `@npub1abc…`, and
 * carries data-pk/data-missing so booster-page.js can fill it from Primal in the
 * same batch it already fetches the subject with — most mentioned npubs are not
 * in our index at all, so that fallback is the common path rather than the edge.
 *
 * Truncated far longer than a boost message's 420: bios run to a measured
 * maximum of 4,965 characters, and the two-line clamp is what actually bounds
 * what a reader sees.
 */
export function renderBioText(text, profiles) {
  const src = truncate(String(text || ""), 2000);
  let out = "", cursor = 0;
  // BIO_MENTION_RE, not the scheme-only pattern the boost messages use — see
  // the warning over it. This is the difference between a bio's mentions
  // rendering and not.
  for (const s of scanSpans(src, BIO_MENTION_RE)) {
    if (s.start < cursor) continue;
    out += htmlEscape(src.slice(cursor, s.start));
    cursor = s.end;
    if (s.kind === "url") { out += linkOut(s.id); continue; }

    // Same checksum gate as renderMessage: a corrupted identifier is text, not
    // a mis-resolved person. It also fixes the one tokenizing edge case, where
    // two mentions run together capture one character too many.
    const pk = bech32ToBytes(s.id) ? pubkeyFromBech32(s.id) : null;
    if (!pk) { out += htmlEscape(s.value ?? s.id); continue; }

    const prof = profiles?.get(pk) || null;
    const label = prof?.name ? "@" + prof.name : "@" + s.id.slice(0, 14) + "…";
    // A picture is a third party's URL: http(s) only, like every src here.
    const pic = isSafeUrl(prof?.picture) ? prof.picture : null;
    const missing = [prof?.name ? null : "name", pic ? null : "pic"].filter(Boolean).join(" ");
    // The identifier exactly as it appeared, never re-encoded — the decode above
    // exists only to look a name up. booster-page.js#fillMention reaches the two
    // inner spans by class, so the wrapper being an <a> costs it nothing.
    out += `<a class="bs-mention" href="https://njump.me/${htmlEscape(s.id)}" target="_blank" rel="noopener noreferrer"` +
      (missing ? ` data-pk="${htmlEscape(pk)}" data-missing="${htmlEscape(missing)}"` : "") + `>` +
      (pic
        ? `<img class="bs-mention-pic" src="${htmlEscape(pic)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
        : `<span class="bs-mention-pic is-blank" aria-hidden="true"></span>`) +
      `<span class="bs-mention-name">${htmlEscape(label)}</span></a>`;
  }
  return out + htmlEscape(src.slice(cursor));
}

/* How much of a boost message is rendered.
 *
 * ⚠️ 420 CUT 6.9% OF REAL MESSAGES, which is not a guard, it is a policy nobody
 * chose. That number came from the server-side renderer this was extracted from,
 * so /show and /episode had been clipping one note in fourteen mid-sentence; when
 * the episode card became one definition the same cut reached the feeds, where
 * the client tokenizer had never truncated at all, and it showed immediately.
 *
 * Measured over 1,682 messages across the 2,000 most recent boosts: median 121
 * characters, p90 368, p99 759, longest 4,045. A cap of 2,000 clips 2 of them —
 * 0.12% — so it bounds the pathological case, which is all a cap is for, and is
 * invisible on everything else. It is the same number renderBioText uses.
 */
const MESSAGE_MAX = 2000;

/* The same cap, but keeping the line breaks the author typed.
 *
 * ⚠️ `truncate` COLLAPSES ALL WHITESPACE, AND renderMessage USED IT. Every
 * `.pcast-boost-msg` and `.note-body` already carries `white-space: pre-wrap`,
 * so the CSS was ready and the newlines were being destroyed one layer above
 * it — a multi-line boost note arrived as one run-on paragraph. That is
 * invisible on the ~84% of boosts with no message and on most of the rest,
 * which are a single line; it shows up hard on a structured note, which is what
 * this site's own bot publishes.
 *
 * Runs of blank lines collapse to one, because a note padded with six of them
 * would otherwise push everything after it off the card. Spaces and tabs still
 * collapse; only the newline survives, which is the character carrying meaning.
 */
function capMessage(s, n) {
  const t = String(s || "")
    .replace(/\r\n?/g, "\n")
    .replace(/[^\S\n]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^[ \n]+|[ \n]+$/g, "");
  return t.length <= n ? t : t.slice(0, n - 1).trimEnd() + "\u2026";
}

/* ⚠️ A BARE IMAGE URL RENDERS AS THE PICTURE SINCE 2026-11-07, AND THIS
 * REVERSES A CALL. Rendering an `<img>` for an image URL shipped on
 * 2026-08-21 and came straight back out the same day: it made the notes too
 * big. Reed asked for it back on 2026-11-07, because sharing a GIF in a boost
 * has caught on (36 giphy links in the 2,000 newest boosts) and a GIF shown
 * as its URL is a line of blue text that says nothing. What answers the old
 * objection is the size: the picture is bounded to a 200px box (`.msg-media`
 * in theme.css), about what other clients show, and the app boilerplate that
 * made most image URLs a restatement of the card is stripped first (below),
 * so a picture on a card is one the booster chose.
 *
 * Decided by the URL alone, never by a fetch: the path ends in an image
 * extension. A link to a page that merely contains a picture stays a link. */
const IMAGE_PATH_RE = /\.(?:gif|png|jpe?g|webp|avif)$/i;

export function isImageUrl(url) {
  if (!isSafeUrl(url)) return false;
  try { return IMAGE_PATH_RE.test(new URL(url).pathname); } catch { return false; }
}

/* A URL that renders as a block of its own rather than a link: a picture, or
 * an audio file as the voice message's player (voice-clip.js, 2026-12-06). */
export function isMediaUrl(url) {
  return isImageUrl(url) || (isSafeUrl(url) && isAudioUrl(url));
}

/* ⚠️ APP BOILERPLATE IS STRIPPED FROM A MESSAGE BEFORE IT IS RENDERED, SINCE
 * 2026-11-07 (Reed's ask: "all that block of blue text"). Measured on the
 * 2,000 newest boosts: 668 messages carry a URL, and nearly every one is
 * something the boosting app appends to every note, restating what the card
 * already shows beside it:
 *
 *   - a SHARE-CARD IMAGE, a picture of the boost itself (`/og/boost.png` on
 *     tardbox, BoostMeBuddy and BoostMeBitch; 346 of them);
 *   - an APP BANNER, the brand image a publisher opens its notes with (this
 *     site's own two, `BOOST_BANNER_URL` and `DONATION_BANNER_URL` in
 *     externalBoostagram.js, and Local Bitcoiners' bot);
 *   - a LISTEN LINK to the boosted show or episode in some app (Podcast Index,
 *     Fountain, pod.link, BoostMeBuddy's `?podcast=`, Castamatic, Podcast
 *     Guru, Podhome, Wavlake, this site's own episode page); the card links
 *     the show and the episode already.
 *
 * A share card or banner goes wherever it sits. A listen link goes only when
 * it is ALONE ON ITS LINE (an emoji in front allowed, `🔗 https://…`), which
 * is how every template writes it; one inside the booster's own sentence is
 * their prose and stays. The "🎧 Find it on <app>" line the relay bots write
 * above their link goes with it. Matching by host is a judgement about what
 * an app appends, not a guarantee: a booster pasting a Fountain link on its
 * own line to some other episode loses it here, and keeps it on Nostr. The
 * note itself is untouched; this is only how a message looks here. */
const SHARE_CARD_PATH_RE = /\/og\/boost\.png$/i;
const APP_BANNERS = new Set([
  "https://onlyboosts.social/assets/note-banner-boost-2026-12.png", // OnlyBoosts, a boost
  "https://onlyboosts.social/assets/note-banner-donation-2026-12.png", // OnlyBoosts, a donation
  "https://i.nostr.build/iQ4vHJ88xTrGZ36eey9lWJ.png", // OnlyBoosts, a boost, before 2026-12-05
  "https://i.nostr.build/QoXlTuDurz3b4EqNefAzoC.png", // OnlyBoosts, a donation, before 2026-12-05
  "https://i.nostr.build/a6G5FkkfTlSyfJ7z.png",       // Local Bitcoiners' bot
]);
const LISTEN_LINK_RE = new RegExp("^(?:https?://)?(?:www\\.)?(?:" + [
  "podcastindex\\.org/podcast/",
  "fountain\\.fm/(?:show|episode|track|album|artist)/",
  "boostmebuddy\\.com/\\?podcast=",
  "boostmebitch\\.com/\\?podcast=",
  "pod\\.link/",
  "castamatic\\.com/guid/",
  "app\\.podcastguru\\.io/podcast/",
  "serve\\.podhome\\.fm/episodepage/",
  "wavlake\\.com/(?:track|album)/",
  "onlyboosts\\.social/(?:episode|show|playlist)/",
].join("|") + ")", "i");
// A line that is nothing but a URL, with at most a symbol or emoji before it.
// Boost Me Bitch and BoostMeBuddy write theirs with no scheme
// (`www.boostmebuddy.com/?podcast=…`), which nothing turns into a link, so
// a `www.` line counts too (2026-12-23).
const LINK_LINE_RE = /^[^\p{L}\p{N}\s]*\s*((?:https?:\/\/|www\.)\S+)\s*$/u;
const FIND_IT_RE = /^\s*\S*\s*Find it on\b/i;

function isBoilerplateImage(url) {
  if (APP_BANNERS.has(url)) return true;
  try { return SHARE_CARD_PATH_RE.test(new URL(url).pathname); } catch { return false; }
}

export function stripBoilerplate(text) {
  const src = String(text == null ? "" : text);
  if (!/https?:\/\/|www\./i.test(src)) return src;
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const keep = [];
  let changed = false;
  for (const line of lines) {
    const m = line.match(LINK_LINE_RE);
    if (m && (LISTEN_LINK_RE.test(m[1]) || isBoilerplateImage(m[1]))) {
      if (keep.length && FIND_IT_RE.test(keep[keep.length - 1])) keep.pop();
      changed = true;
      continue;
    }
    keep.push(line);
  }
  let out = keep.join("\n");
  // A share card or banner mid-line (rare) goes too, with the space before it.
  out = out.replace(URL_RE, (u) => (isBoilerplateImage(u) ? ((changed = true), "") : u));
  return changed ? out.replace(/\n[ \t]*(?:\n[ \t]*){2,}/g, "\n\n").trim() : src;
}

/* Everything a boost message loses before it is tokenized: note references
 * (`stripNoteRefs`) and app boilerplate (`stripBoilerplate`). Every boost
 * renderer calls this, the Boosts page's cards included, so a message reads
 * the same on every surface. */
/**
 * The splits count a partial boost's note states, as `{ paid, total }`, or
 * null. The card prints it beside the sats (Reed, 2026-12-29: the note says
 * "6 of 10 splits paid" and the site should too), since the stripper takes
 * the line out of the message. Read from the note's own words, two shapes:
 * the headline's tail since 2026-12-28 (the site's and OnlyBoosts Radio's,
 * "⚡Boosted 37 sats 📱 via onlyboosts.social · 6 of 10 splits paid"), and the
 * older note's own "⚠️ 6 of 10 splits paid" line among its first three.
 * Only ever fewer paid than there were.
 */
const HEAD_SPLITS_RE = /^⚡Boosted\b.* · (\d{1,3}) of (\d{1,3}) splits paid\s*$/;
const LINE_SPLITS_RE = /^⚠️ (\d{1,3}) of (\d{1,3}) splits paid\s*$/;
export function splitsPaidOf(text) {
  if (typeof text !== "string" || !text) return null;
  const lines = text.split("\n", 3);
  const m = HEAD_SPLITS_RE.exec(lines[0]) || lines.map((l) => LINE_SPLITS_RE.exec(l)).find(Boolean);
  if (!m) return null;
  const paid = Number(m[1]), total = Number(m[2]);
  return total > 0 && paid < total ? { paid, total } : null;
}

export function tidyBoostMessage(text, signer) {
  // Note references go before the app templates are read, so a template's
  // trailing lines are found under a receipt reference (the relay bot's).
  return stripBoilerplate(stripAppTemplate(stripNoteRefs(stripOwnTemplate(text)), BOT_SIGNERS.has(signer)));
}

/* ⚠️ A BOT-SIGNED NOTE KEEPS THE NAME OF THE PERSON IT CAME FROM (Reed,
 * 2027-01-01: the strip of 2026-12-23 took "⚡ 333 sats from Salty Crayon via
 * PodcastGuru" off the libre relay bot's card, and the card's booster is the
 * bot). When the signer is one of these keys and the template's stripped line
 * named a sender, the message opens "👤 From <name>", the line this site's own
 * bot-signed note carries. A person's own note never gets one: its card
 * already names them. THIS IS `PUBLISHERS` IN functions/api/v1/_common.js,
 * restated because a two-sided module imports siblings only;
 * test-boost-row.mjs fails until the two agree. */
export const BOT_SIGNERS = new Set([
  "d35ae076512c29b01a5b33aa764ed4db44a9d0bbd96009705f48101f6cfe76a2",
  "c330881e28768381dd8bdfd274341dca0c5882c29b8642ea4bc82f7563264592",
  "3a87a19c801d57111b0905569225d2b20b39d154fc93bef5a8f2860c409b84d9",
  "3820f4ff8587747530c7feafe47c1e592e3ce0fd2929b4f907e40714bd26f408",
  "adab4ccd313996520304a5b1ec6c4076bc271bc6a3236702321c5811009d0649",
  "ffff6a7af32ea2239cb71548f476eec0dd9ae56673abda536bef5c241276fc3e",
  "978bbd44d918cc998c21f63150171046ae1173bbea1b7d1c6500d82b1063ed36",
  "48b9a2a96255f6b253f2fedffbeeaac1bdce5051daa546b198f800cb5535e80e",
  "f051ceb67c01d65e6d6168f9bb4d76222c4450e85757c93931ad2bc316cbc1cb",
  "0f49681278b9476945ab7860f2c700974f878ce9b8155ad893463336811739e8",
]);

/* The name a template's summary line gives, or null: an app's placeholder
 * for someone signed out ("boostmebitch.com user") names nobody. */
function senderOf(name) {
  const n = String(name || "").trim();
  if (!n || /^\S+\.\S+ user$/i.test(n)) return null;
  return n;
}

/* ⚠️ THIS SITE'S OWN BOOST NOTE IS READ DOWN TO THE BOOSTER'S WORDS, SINCE
 * 2026-11-25 (Reed's ask: an OnlyBoosts boost "isn't formatted the same as the
 * other boosts", which show the message alone). The note externalBoostagram.js
 * builds, Local Bitcoiners' identical one, and OnlyBoosts Radio's (the
 * Android app, header "via OnlyBoosts Radio", since 2026-12-14), restates the
 * card around the message:
 *
 *   <banner>
 *   ⚡Just boosted 420 sats 📱 via onlyboosts.social
 *   ⚠️ 4 of 5 splits paid          (only when a split failed)
 *   👤 From <name>                  (only on the bot route)
 *   💬 "<message>"                  (only with a message; may run several lines)
 *   <gif url>                       (only with a GIF)
 *   <voice clip url>                (only with a voice message, 2026-12-06)
 *
 *   🎙️ <show> • <episode>
 *   🎵 <song> - <artist>            (a song split that landed, or a music feed's own song)
 *   <receipt reference>
 *
 * The figure, the app, the show, the episode and the song are on the card
 * already. What stays is the message, the GIF, the voice message and the
 * From line, which names
 * the person a bot-signed boost came from and is shown nowhere else. The
 * banner and the receipt reference are left for the two strips after this
 * one. A text that is not this template, to the line, comes back as it was:
 * the header must match whole and the show line must follow it. The note
 * itself is untouched; this is only how a message looks here. */
// Any app in the via line (2026-12-23): OnlyBoosts' boost bot writes the
// same template for a boost sent from another app, naming that app
// ("via Castamatic", "via Pod Monster"), and "⚡Boosted via <app>" when it
// has no figure to print (bots/boostbot, note_text). The structure below
// still has to hold, to the line.
const OWN_HEADER_RE = /^⚡(?:Just boosted [\d,]+ sats(?: 📱 via \S.*?)?|Boosted(?: via \S.*?)?)\s*$/;
const OWN_SPLITS_RE = /^⚠️ \d+ of \d+ splits paid\s*$/;

/* ⚠️ AND THE FORMAT OF 2026-12-28 (Reed's; the site, OnlyBoosts Radio and the
 * Boostbot write it): no banner, no 🎙️ line, blocks parted by a blank line.
 *
 *   ⚡Boosted 420 sats 📱 via onlyboosts.social     (or "⚡Boosted 📱 via <app>", or "⚡Boosted")
 *   ⚠️ 4 of 5 splits paid
 *
 *   👤 From <name>
 *
 *   <message, plain>
 *   <gif url> <voice clip url>
 *
 *   🎵 <song> - <artist>          (a song inside an episode)
 *   <link>
 *   <receipt reference>
 *
 * Only when the header is the note's first line: the header and the splits
 * line go, and the 🎵 line that opens the tail block; the link and the receipt
 * reference are left for the strips after this one. */
const NEW_HEADER_RE = /^⚡Boosted(?: [\d,]+ sats)?(?: 📱 via \S.*?)?\s*$/;

function stripNewTemplate(lines) {
  if (!NEW_HEADER_RE.test(lines[0] || "")) return null;
  const body = lines.slice(1);
  while (body.length && OWN_SPLITS_RE.test(body[0])) body.shift();
  let t = body.length - 1;
  while (t >= 0 && /^(?:https?:\/\/\S+|nostr:nevent1\w+)\s*$/.test(body[t].trim())) t--;
  if (t < body.length - 1 && t >= 0 && body[t].startsWith("🎵 ") && (t === 0 || !body[t - 1].trim())) body.splice(t, 1);
  return body.join("\n").trim();
}

export function stripOwnTemplate(text) {
  const src = String(text == null ? "" : text);
  if (!src.includes("Just boosted") && !src.includes("⚡Boosted")) return src;
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const h = lines.findIndex((l) => OWN_HEADER_RE.test(l));
  let e = -1;
  if (h >= 0) for (let i = lines.length - 1; i > h; i--) if (lines[i].startsWith("🎙️ ")) { e = i; break; }
  if (e < 0) {
    const fresh = stripNewTemplate(lines);
    return fresh == null ? src : fresh;
  }
  const body = lines.slice(h + 1, e).filter((l) => !OWN_SPLITS_RE.test(l));
  while (body.length && !body[body.length - 1].trim()) body.pop();
  const m = body.findIndex((l) => l.startsWith('💬 "'));
  if (m >= 0) {
    body[m] = body[m].slice('💬 "'.length);
    // The closing mark is on the message's last line, which is the body's last
    // unless a GIF URL, a voice clip's URL or both follow it, each on a line
    // of its own.
    let q = body.length - 1;
    while (q > m && /^https?:\/\/\S+$/.test(body[q].trim())) q--;
    if (body[q].endsWith('"')) body[q] = body[q].slice(0, -1);
  }
  const after = lines.slice(e + 1).filter((l) => !l.startsWith("🎵 "));
  return [...lines.slice(0, h), ...body, ...after].join("\n").trim();
}

/* ⚠️ OTHER APPS' NOTE TEMPLATES ARE READ DOWN TO THE MESSAGE TOO (Reed,
 * 2026-12-23: boosts should be "mostly just the message and not so much of
 * that metadata"). Each family is recognised by its own first line, and only
 * then are its other lines taken away, so a message that merely says
 * "boosted 21 sats to" is left alone. The families, as measured on 1,000
 * recent boosts that day:
 *
 *   "⚡ Boost ⚡" first: Boost Me Bitch, BoostMeBuddy, Castamatic's boost
 *   bot, v4vmusic.com, Boostr, candr.space.
 *     ⚡ Boost ⚡
 *     <message>
 *     <name> boosted 210 sats to <episode> from <show> via BoostMeBuddy
 *       or <name> boosted 77 sats → <show>, then 📻 <episode>
 *     🎧 Find it on …, www.boostmebuddy.com/?podcast=…, a site link
 *     nostr:npub1… lines (the podcasters, tagged), or 👥 nostr:npub1… …
 *   Local Bitcoiners' and You Are The Algorithm's sites:
 *     Just boosted ⚡ 420 sats to nostr:npub1… for Ep. 15
 *     "<episode title>"
 *     🎵 <song>                        (when a song was playing)
 *     <message>
 *     https://localbitcoiners.com
 *   The libre relay bot:
 *     ⚡ 1333 sats from <name> via <app>
 *     🎵 <show>, 🎧 <episode>, 🎶 <song>
 *     💬 <message>
 *     #V4V
 *     https://v4vmusic.com
 *   Local Bitcoiners' and You Are The Algorithm's boost bots:
 *     ⚡ New boost on Local Bitcoiners!
 *     💰 101 sats 📱 via <app>
 *     👤 <who>                         (kept: it names the booster)
 *     💬 <message>
 *     🎙️ <episode>
 *     🔗 https://localbitcoiners.com/ep041
 *     #LocalBitcoiners
 *   StableKraft: ⚡ 21 sats • "<song>" by <artist>, an npub, an album link.
 *   Bullish Boosts: ⚡ Boosted 500 sats to "<episode>" — <show>.
 *   Chad and Reeds' Helipad bot, one line:
 *     ⚡ [<show>] [<episode>] <name> boosted 100 sats saying "<message>" via <app>
 *
 * What goes is what the card already says (the figure, the app, the show,
 * the episode, the song, who boosted) or what no reader can use (a link that
 * does not render, the podcasters' npubs). A line after the summary that is
 * none of those stays. The note itself is untouched; this is only how a
 * message looks here. */
const BOOST_CARD_RE = /^⚡\s*Boost\s*⚡$/;
const SUMMARY_RE = /^(?:.*\S )?boosted [\d,]+ sats (?:to .+ via \S.*|→ .+)$/i;
const CARD_TAIL_RE = /^(?:📻|🎧|👥)\s/u;
const MENTIONS_ONLY_RE = /^(?:👥\s*)?(?:nostr:npub1[02-9ac-hj-np-z]+[\s,]*)+$/;
const ALONE_LINK_RE = /^(?:https?:\/\/|www\.)\S+$/i;
const SITE_ORIGIN_RE = /^https?:\/\/[^\/\s]+\/?$/i;
const SITE_HEAD_RE = /^Just boosted ⚡ [\d,]+ sats to .+$/;
const QUOTED_RE = /^["“].*["”]$/;
const RELAY_HEAD_RE = /^⚡ [\d,]+ sats from .+ via .+$/;
const RELAY_TAIL_RE = /^(?:🎵|🎧|🎶)\s/u;
const KRAFT_HEAD_RE = /^⚡ [\d,]+ sats • .+$/;
const BOT_HEAD_RE = /^⚡ New boost on .+!$/;
const BOT_DROP_RE = /^(?:💰|🎙️|🔗)\s/u;
const BULLISH_HEAD_RE = /^⚡ Boosted [\d,]+ sats to .+$/;
const HELIPAD_LINE_RE = /^⚡ \[[^\]]*\] (?:\[[^\]]*\] )?(.+?) boosted [\d,]+ sats(?: saying "([\s\S]*)")? via [^"]+$/;
const SENDER_RE = /^(.*\S) boosted [\d,]+ sats /i;
const RELAY_SENDER_RE = /^⚡ [\d,]+ sats from (.+) via .+$/;

function dropTail(lines, drop) {
  const out = lines.slice();
  while (out.length && (!out[out.length - 1].trim() || drop(out[out.length - 1].trim()))) out.pop();
  return out;
}

export function stripAppTemplate(text, keepSender = false) {
  const src = String(text == null ? "" : text);
  if (!src.includes("⚡")) return src;
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  // The family's first line: the first that is neither blank nor a link (a
  // banner image may sit above it; the link strip takes that later).
  const h = lines.findIndex((l) => l.trim() && !ALONE_LINK_RE.test(l.trim()));
  if (h < 0) return src;
  const head = lines[h].trim();
  const before = lines.slice(0, h);
  const rest = lines.slice(h + 1);
  let body = null;
  let sender = null;
  if (BOOST_CARD_RE.test(head)) {
    let sum = -1;
    for (let i = rest.length - 1; i >= 0; i--) if (SUMMARY_RE.test(rest[i].trim())) { sum = i; break; }
    if (sum < 0) body = rest;
    else {
      sender = senderOf((SENDER_RE.exec(rest[sum].trim()) || [])[1]);
      const tail = rest.slice(sum + 1).filter((l) => {
        const t = l.trim();
        return t && !CARD_TAIL_RE.test(t) && !MENTIONS_ONLY_RE.test(t) && !ALONE_LINK_RE.test(t);
      });
      body = [...rest.slice(0, sum), ...tail];
    }
  } else if (SITE_HEAD_RE.test(head)) {
    /* The quoted title is written only for an episode boost, whose header
     * ends "for Ep. N" (Local Bitcoiners' boostagram.js, `if (title)`); the
     * donation note has none, so there a quoted first line is the donor's
     * message and stays. */
    const t = rest.findIndex((l) => l.trim());
    const titled = / for Ep\. \S+$/.test(head);
    let r = titled && t >= 0 && QUOTED_RE.test(rest[t].trim()) ? rest.slice(t + 1) : rest;
    let i = 0;
    while (i < r.length && (!r[i].trim() || /^🎵\s/u.test(r[i].trim()))) i++;
    r = r.slice(i);
    body = dropTail(r, (l) => SITE_ORIGIN_RE.test(l));
  } else if (RELAY_HEAD_RE.test(head)) {
    sender = senderOf((RELAY_SENDER_RE.exec(head) || [])[1]);
    let i = 0;
    while (i < rest.length && (!rest[i].trim() || RELAY_TAIL_RE.test(rest[i].trim()))) i++;
    body = dropTail(rest.slice(i), (l) => SITE_ORIGIN_RE.test(l) || l === "#V4V")
      .map((l) => l.replace(/^💬\s?/u, ""));
  } else if (BOT_HEAD_RE.test(head)) {
    body = dropTail(rest.filter((l) => !BOT_DROP_RE.test(l.trim())), (l) => /^#[\p{L}\p{N}_]+$/u.test(l))
      .map((l) => l.replace(/^💬\s?/u, ""));
  } else if (KRAFT_HEAD_RE.test(head)) {
    body = dropTail(rest, (l) => MENTIONS_ONLY_RE.test(l) || ALONE_LINK_RE.test(l));
  } else if (BULLISH_HEAD_RE.test(head)) {
    body = rest;
  } else {
    const m = HELIPAD_LINE_RE.exec(lines.slice(h).join("\n").trim());
    if (!m) return src;
    body = m[2] ? [m[2]] : [];
    sender = senderOf(m[1]);
    if (keepSender && sender) body.unshift("👤 From " + sender);
    return [...before, ...body].join("\n").trim();
  }
  // A message that already says who ("Auto boost from Bob 🤖 for …",
  // Music Side Project's line) needs no second line saying it.
  if (keepSender && sender && !body.join("\n").toLowerCase().includes("from " + sender.toLowerCase())) {
    while (body.length && !body[0].trim()) body.shift();
    body.unshift("👤 From " + sender);
  }
  return [...before, ...body].join("\n").replace(/\n[ \t]*(?:\n[ \t]*){2,}/g, "\n\n").trim();
}

/* What a link reads as: the host (no scheme, no `www.`) and as much of the
 * path as fits. The full URL stays in the href and the title. */
export function linkLabel(url, n = 48) {
  try {
    const u = new URL(url);
    const rest = (u.pathname === "/" ? "" : u.pathname) + u.search;
    return truncate(u.host.replace(/^www\./i, "") + rest, n);
  } catch { return truncate(url, n); }
}

/* A boost message as HTML: nostr: URIs become @Name chips, bare URLs become
 * links, everything else is escaped text.
 *
 * `names` is a Map of hex pubkey → display name. Both sides fill it from what
 * they already hold — the edge from a `profiles` lookup, the browser from the
 * identities the collector embeds in every boost record — so the same message
 * renders the same way in both places.
 */
export function renderMessage(text, names, signer) {
  const src = capMessage(tidyBoostMessage(text, signer), MESSAGE_MAX);
  const spans = scanSpans(src);

  let out = "", cursor = 0;
  for (const s of spans) {
    if (s.start < cursor) continue;
    if (s.kind === "url" && isMediaUrl(s.id.replace(/[.,;:!?)\]]+$/, ""))) {
      // The picture (or the voice message's player) is a block, so the line
      // breaks around its URL would each add an empty line: one on either
      // side is swallowed.
      const before = src.slice(cursor, s.start).replace(/\n$/, "");
      out += htmlEscape(before);
      out += linkOut(s.id, true);
      cursor = src[s.end] === "\n" ? s.end + 1 : s.end;
      continue;
    }
    out += htmlEscape(src.slice(cursor, s.start));
    cursor = s.end;
    if (s.kind === "url") { out += linkOut(s.id); continue; }
    // An identifier that fails its checksum is left as plain text rather than
    // linked. It would only ever open an empty njump tab, and it is also how
    // the one tokenizing edge case resolves itself: bech32's charset includes
    // `n`, so two mentions run together with no space ("…ckn ostr:npub1…")
    // greedily match one character too many. That over-long capture fails the
    // checksum, so it degrades to text instead of pointing at the wrong person.
    if (!bech32ToBytes(s.id)) { out += htmlEscape(s.value ?? s.id); continue; }
    const pk = pubkeyFromBech32(s.id);
    const name = pk ? names?.get(pk) : null;
    const label = name ? "@" + name : "@" + s.id.slice(0, 14) + "…";
    // An unresolved mention carries its pubkey so the client can ask Primal for
    // the name and swap the label in. A mentioned npub need never have boosted
    // anything, so missing from `profiles` is the normal case here rather than
    // the exceptional one.
    const hook = !name && pk ? ` data-pk="${htmlEscape(pk)}" data-missing="name"` : "";
    out += `<a class="nostr-mention" href="https://njump.me/${htmlEscape(s.id)}" target="_blank" rel="noopener noreferrer"${hook}>${htmlEscape(label)}</a>`;
  }
  out += htmlEscape(src.slice(cursor));
  return out;
}

// Shared helpers for the OnlyBoosts /api/v1 data endpoints (Cloudflare Pages
// Functions over the D1 `DB` binding). Underscore-prefixed → not routed, only
// imported. PRIVATE to the site for now: exact-origin CORS, no public keys.
// Records match the static-shard shape so consumers learn one data model.

const ALLOWED_ORIGINS = new Set([
  "https://onlyboosts.social",
  "http://localhost:8765",
  "http://127.0.0.1:8765",
  "http://localhost:8788", // wrangler pages dev default
  "http://localhost:5173",
  "http://127.0.0.1:5173",
]);

import { CREDITED, CREDIT_ROW_COLS, CREDIT_ROW_JOINS } from "../../_shared/credited.js";

export function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "";
  const allow = ALLOWED_ORIGINS.has(origin) ? origin : "https://onlyboosts.social";
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  };
}

export function json(request, data, { status = 200, cache = 30 } = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": `public, max-age=${cache}`,
      ...corsHeaders(request),
    },
  });
}

export function preflight(request) {
  return new Response(null, { status: 204, headers: corsHeaders(request) });
}

// ── pubkey input: accept npub or 64-char hex ──────────────────────────────────
const B32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
function convertbits(data, from, to) {
  let acc = 0, bits = 0; const ret = []; const maxv = (1 << to) - 1;
  for (const v of data) {
    acc = (acc << from) | v; bits += from;
    while (bits >= to) { bits -= to; ret.push((acc >> bits) & maxv); }
  }
  return ret;
}
export function toHexPubkey(s) {
  if (!s) return null;
  s = s.trim();
  if (/^[0-9a-f]{64}$/i.test(s)) return s.toLowerCase();
  if (!s.toLowerCase().startsWith("npub1")) return null;
  const low = s.toLowerCase();
  const pos = low.lastIndexOf("1");
  const data = [];
  for (const c of low.slice(pos + 1)) { const v = B32.indexOf(c); if (v < 0) return null; data.push(v); }
  const bytes = convertbits(data.slice(0, -6), 5, 8); // drop 6-char checksum
  if (bytes.length < 32) return null;
  return bytes.slice(0, 32).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ── cursor pagination (created_at + event_id, newest-first) ───────────────────
export function encodeCursor(row) {
  return row ? btoa(`${row.created_at}:${row.event_id}`) : null;
}
export function decodeCursor(c) {
  if (!c) return null;
  try {
    const [ts, id] = atob(c).split(":");
    const n = parseInt(ts, 10);
    if (!Number.isFinite(n) || !id) return null;
    return { ts: n, id };
  } catch { return null; }
}

// ── the boost feed's three orders, each with its own keyset cursor ────────────
//
// The note feed offers Latest boost and Largest boost. Until 2026-12-01 only the
// first was a query; the second sorted whatever pages the browser had loaded, so
// on All "Largest boost" ranked the newest 200 boosts and missed every bigger one
// (90,000 sats at the top, against a 2,100,000-sat boost in the index). Each order
// is now an ORDER BY with a cursor that resumes it.
//
// ⚠️ NO `episode` ORDER. It was built alongside `sats` the same day and dropped
// before it shipped, with "Latest episode" leaving the feed's menu (Reed: "this is
// a boost list"). It also had no index to use, since its key lives on the joined
// episodes table, so every all-time page sorted the table. A show's #boosts keeps
// that sort in the browser, over the show's own corpus.
//
// ⚠️ NULL SINKS, AS IT DID IN THE BROWSER. `sats` is null on ~100 boosts; SQLite
// puts NULL last under DESC, and the cursor carries the null as an empty field.
//
// ⚠️ `sats` IS SERVED BY idx_boosts_sats (sats DESC, created_at DESC, event_id
// DESC), which encodes this ORDER BY tiebreakers included. Change them together.
export const BOOST_ORDERS = {
  recent:  "b.created_at DESC, b.event_id DESC",
  sats:    "b.sats DESC, b.created_at DESC, b.event_id DESC",
};

/* The same `sats` order, written so idx_boosts_sats cannot serve it (`+b.sats`
 * is the same value, but SQLite matches an index to a bare column only).
 *
 * ⚠️ FOR A SHORT WINDOW, AND MEASURED, NOT GUESSED. Given idx_boosts_sats, the
 * planner takes it for every unfiltered `sats` query, and walking it in size
 * order until LIMIT rows fall inside a window costs rows in proportion to how
 * rare the window is. On the 2026-12-01 corpus: the nav ribbon's 1W top five
 * walked 1,385 rows against 238 for reading the week by time and sorting it, and
 * a 1W page of 200 walked 34,675; a 1M page of 200 walked 9,579 against 1,149.
 * At 1Y the size walk wins outright (422 rows against 17,358). So a window of
 * SHORT_WINDOW_DAYS or less reads idx_boosts_created and sorts, and anything
 * wider, or no window, walks idx_boosts_sats. A show, booster or follow-set
 * filter needs neither: those take their own equality index either way. */
export const SATS_BY_TIME = "+b.sats DESC, b.created_at DESC, b.event_id DESC";
export const SHORT_WINDOW_DAYS = 31;
const ORDER_KEY = { sats: "sats" };
const ORDER_COL = { sats: "b.sats" };

/** The order a request asked for; anything unrecognised is the default. */
export function boostOrder(raw) {
  return Object.hasOwn(BOOST_ORDERS, raw) ? raw : "recent";
}

/** The cursor that resumes `order` after `row` (a raw SQL row). */
export function encodeOrderCursor(order, row) {
  if (!row) return null;
  if (order === "recent") return encodeCursor(row);
  const v = row[ORDER_KEY[order]];
  return btoa(`${order}:${v == null ? "" : v}:${row.created_at}:${row.event_id}`);
}

/**
 * Adds the WHERE term that resumes `order` from cursor `c`, pushing its binds
 * onto `args`. Returns true when the cursor is usable or absent, false when it
 * is malformed or minted for another order, which the caller answers 400:
 * quietly restarting from the first page would hand a paging client the same
 * rows forever.
 */
export function orderCursorWhere(order, c, where, args) {
  if (!c) return true;
  const tail = "(b.created_at < ? OR (b.created_at = ? AND b.event_id < ?))";
  if (order === "recent") {
    // The original cursor keeps its original leniency: an unreadable one has
    // always meant the first page, and other callers may rely on that.
    const cur = decodeCursor(c);
    if (cur) { where.push(tail); args.push(cur.ts, cur.ts, cur.id); }
    return true;
  }
  let parts;
  try { parts = atob(c).split(":"); } catch { return false; }
  if (parts.length !== 4 || parts[0] !== order) return false;
  const v = parts[1] === "" ? null : Number(parts[1]);
  const ts = Number(parts[2]);
  const id = parts[3];
  if ((v !== null && !Number.isInteger(v)) || !Number.isInteger(ts) || !/^[0-9a-f]{64}$/.test(id)) return false;
  const col = ORDER_COL[order];
  if (v === null) {
    where.push(`(${col} IS NULL AND ${tail})`);
    args.push(ts, ts, id);
  } else {
    where.push(`(${col} < ? OR (${col} = ? AND ${tail}) OR ${col} IS NULL)`);
    args.push(v, v, ts, ts, id);
  }
  return true;
}

// ── the detail pages' corpus, paged ────────────────────────────────────────────
//
// /show, /artist and /booster sort and search their #boosts section in the
// browser, over every boost to the subject, fetched as `?corpus=1`. Until
// 2026-12-01 that was ONE response capped at 2,000, "a guard against a future
// outlier"; the outliers arrived (Bitcoin And 2,607 credited rows, one booster
// 2,189), and past the cap the oldest boosts could not be sorted, searched or
// reached at all. The cap is now a PAGE: a response holds up to CORPUS_PAGE rows
// and a `next_cursor` when there are more, and the browser follows it to the end
// (boost-section.js#fetchWholeCorpus).
//
// ⚠️ A CREDITED CORPUS CAN HOLD ONE BOOST TWICE. Both sides of a song-split boost
// can land on the same feed (functions/_shared/credited.js), as two rows with one
// event id, so the order and the cursor carry the credit role as a last
// tiebreak; without it a page boundary between the two would drop one.
export const CORPUS_PAGE = 2000;

/** The corpus order: newest first, a total order on credited rows too. */
export function corpusOrder(credited) {
  return credited
    ? "b.created_at DESC, b.event_id DESC, COALESCE(b.credit_role, '') DESC"
    : "b.created_at DESC, b.event_id DESC";
}

/** The cursor that resumes a corpus after `row` (a raw SQL row). */
export function encodeCorpusCursor(row) {
  return row ? btoa(`corpus:${row.created_at}:${row.event_id}:${row.credit_role || ""}`) : null;
}

/** Adds the corpus cursor's WHERE term; false on a malformed cursor (a 400). */
export function corpusCursorWhere(c, credited, where, args) {
  if (!c) return true;
  let parts;
  try { parts = atob(c).split(":"); } catch { return false; }
  if (parts.length !== 4 || parts[0] !== "corpus") return false;
  const ts = Number(parts[1]);
  const id = parts[2];
  const role = parts[3];
  if (!Number.isInteger(ts) || !/^[0-9a-f]{64}$/.test(id) || !/^(|track|host)$/.test(role)) return false;
  if (credited) {
    where.push("(b.created_at < ? OR (b.created_at = ? AND (b.event_id < ? OR "
      + "(b.event_id = ? AND COALESCE(b.credit_role, '') < ?))))");
    args.push(ts, ts, id, id, role);
  } else {
    where.push("(b.created_at < ? OR (b.created_at = ? AND b.event_id < ?))");
    args.push(ts, ts, id);
  }
  return true;
}

export function clampLimit(v, def = 50, max = 200) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.min(n, max);
}

/**
 * Turn a raw search box string into an FTS5 MATCH expression, or null when
 * there is nothing left to match on.
 *
 * ⚠️ A USER STRING IS NOT AN FTS5 QUERY. MATCH parses its right-hand side as an
 * expression language — `-` negates, `:` selects a column, `(` groups, `*`
 * is a prefix operator — so passing typed text through raises
 * `SQLITE_ERROR` and the endpoint 500s on input a person would obviously type.
 * Measured against production before this existed: `q=bitcoin` answered 200
 * while `q=rabbit-hole`, `q=foo:bar` and a pasted show guid all answered 500.
 *
 * The fix is to quote every token, which demotes all of it to literal text, and
 * to put the prefix `*` OUTSIDE the closing quote of the last one so a partial
 * final word still matches the way a search box implies.
 *
 * Tokens are quoted INDIVIDUALLY rather than the whole string being wrapped as
 * one phrase, and that difference is the search's semantics: `"joe" "rogan"*`
 * is an implicit AND of terms appearing anywhere in any indexed column, which is
 * what the client-side ladder did, where `"joe rogan"*` would demand they be
 * adjacent. Verified across `-`, `:`, `(`, `***`, bare `OR` and a full guid:
 * every one either matches or returns nothing, and none of them errors.
 */
export function ftsMatch(raw, cols = null) {
  if (typeof raw !== "string") return null;
  // The double quote is the one character that cannot survive: it is the
  // quoting mechanism itself, and FTS5 offers no escape for it.
  const parts = raw.replace(/"/g, " ").split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  const expr = parts.map((t, i) => `"${t}"${i === parts.length - 1 ? "*" : ""}`).join(" ");
  // `cols` restricts the match to those FTS columns: `{title author} : (…)`.
  // Since 2026-10-17 podcasts_fts and episodes_fts also carry `description`
  // (show descriptions and show notes, for the front-door search), and a bare
  // MATCH reads every column — so a feed typeahead that means "title or
  // author" has to say so, or a word in a show's notes would list the episode
  // under the same sats ordering as a title hit. Column names come from the
  // schema, never from the request.
  if (!cols || !cols.length) return expr;
  return `{${cols.join(" ")}} : (${expr})`;
}

/**
 * Read the `lang` filter. Returns `{ lang }` (null = no filter) or `{ error }`.
 *
 * RSS <language>, stored as the PRIMARY SUBTAG only — 'en', 'de' — because the
 * feeds describe ~21 languages in 36 distinct raw tags ('en', 'en-us', 'en-US',
 * 'en-gb'), and a reader filtering for German wants the show whether its feed
 * says 'de' or 'de-de'. The collector normalizes on write; this only ever sees
 * the normalized form.
 *
 * ⚠️ NULL IS NOT ENGLISH, AND IT IS NOT A ROUNDING ERROR. 52% of music feeds
 * declare no language at all (Wavlake, which hosts most of the music corpus,
 * emits none), against 1% of podcasts. So an untagged show is a real, populous
 * state and not a gap to be defaulted away: `lang=en` deliberately excludes it
 * rather than assuming, and `lang=unknown` is how a caller asks for exactly that
 * bucket. A UI that offers language must therefore either keep an "unknown"
 * option or say that filtering hides untagged shows — silently folding NULL into
 * a language would put half the Albums feed under a claim its publisher never
 * made. Same partition reasoning as `medium`, where the unidentified shows are
 * why the Shows feed is `not_medium=music` rather than `medium=podcast`.
 *
 * Validated by SHAPE (ISO 639 is 2-3 alpha) rather than against a fixed list:
 * the set of languages present grows as shows are indexed, and a hardcoded
 * whitelist here would silently 400 the first Korean show anyone boosts. An
 * unknown-but-well-formed subtag simply matches nothing.
 */
export function readLang(u) {
  const raw = (u.searchParams.get("lang") || "").trim().toLowerCase();
  if (!raw) return { lang: null };
  if (raw === "unknown") return { lang: "unknown" };
  // A full tag is normalized rather than rejected, the same way the collector
  // normalizes on write: nothing is stored as 'en-us', so `lang=en-US` could only
  // ever match zero rows, and 400ing input that plainly means English would be a
  // trap for anyone who passed a value straight back from an RSS feed.
  const primary = raw.split(/[-_]/)[0];
  if (!/^[a-z]{2,3}$/.test(primary)) {
    return { error: "bad lang (2-3 letter subtag, or 'unknown')" };
  }
  return { lang: primary };
}

/** SQL fragment for `lang`, given the column to test. Pushes its own bind. */
export function langWhere(lang, col, args) {
  if (!lang) return null;
  if (lang === "unknown") return `${col} IS NULL`;
  args.push(lang);
  return `${col} = ?`;
}

// The SELECT used by every boost-returning endpoint: joins display fields so a
// row maps straight to the shard record shape.
export const BOOST_SELECT = `
  SELECT b.event_id, b.booster_pubkey, b.booster_npub, b.created_at, b.sats,
         b.amount_source, b.podcast_guid, b.item_guid, b.item_url, b.client, b.message,
         b.client_id, b.client_via,
         p.title AS p_title, p.image AS p_image, p.feed_url AS p_feed,
         e.title AS e_title, e.image AS e_image, e.published AS e_pub,
         e.episode_number AS e_num, e.enclosure_url AS e_url,
         pr.name AS pr_name, pr.display_name AS pr_dname, pr.picture AS pr_pic
  FROM boosts b
  LEFT JOIN podcasts p ON p.podcast_guid = b.podcast_guid
  LEFT JOIN episodes e ON e.item_guid    = b.item_guid
  LEFT JOIN profiles pr ON pr.pubkey     = b.booster_pubkey`;

/* BOOST_SELECT for a list about ONE show, episode, song or artist: the same
 * columns over the credited rows (functions/_shared/credited.js), so a boost
 * made during a song is listed on the song AND the host episode, each row
 * naming the other side. `sats` stays what the booster sent. Never for the
 * Boosts feed or a booster's own list, which list each boost once. */
export const CREDITED_BOOST_SELECT = `
  SELECT b.event_id, b.booster_pubkey, b.booster_npub, b.created_at,
         ${CREDIT_ROW_COLS},
         b.amount_source, b.podcast_guid, b.item_guid, b.item_url, b.client, b.message,
         b.client_id, b.client_via,
         p.title AS p_title, p.image AS p_image, p.feed_url AS p_feed,
         e.title AS e_title, e.image AS e_image, e.published AS e_pub,
         e.episode_number AS e_num, e.enclosure_url AS e_url,
         pr.name AS pr_name, pr.display_name AS pr_dname, pr.picture AS pr_pic
  FROM ${CREDITED} b
  LEFT JOIN podcasts p ON p.podcast_guid = b.podcast_guid
  LEFT JOIN episodes e ON e.item_guid    = b.item_guid
  LEFT JOIN profiles pr ON pr.pubkey     = b.booster_pubkey${CREDIT_ROW_JOINS}`;

/* The split of a boost made during a song, on a record from a credited list;
 * absent on every other record. `role` is which side this listing is: the
 * 'track' (the song) or the 'host' (the show's episode). `pct` is the song's
 * share as the feed wrote it, null when unknown. */
export function creditRecord(r) {
  if (!r.credit_role) return null;
  return {
    role: r.credit_role, pct: r.credit_pct ?? null, sats: r.credit_sats ?? null,
    other: {
      guid: r.other_guid ?? null, item: r.other_item ?? null, sats: r.other_sats ?? null,
      title: r.other_title ?? null, show: r.other_show ?? null,
      author: r.other_author ?? null,
    },
  };
}

export function boostRecord(r) {
  return {
    id: r.event_id,
    ts: r.created_at,
    sats: r.sats,
    src: r.amount_source,
    msg: r.message,
    // The publisher's own NIP-89 tag, as signed — present on ~1.3% of boosts.
    client: r.client,
    // DERIVED attribution (collector's clients.py): `id` is the app that
    // PUBLISHED the note, `via` the app a relayed boost came from. A null `id`
    // is unattributed and must not be rendered as any app.
    client_app: { id: r.client_id || null, via: r.client_via || null },
    /* ⚠️ `dname` IS ADDITIVE AND `name` DID NOT CHANGE MEANING. The three detail
     * pages print `display_name` in preference to `name` — that is what
     * boost-list.js#displayName does, and it is what those pages have always
     * shipped — while this record carried only `name`. So a boost row rebuilt in
     * the browser from a corpus response would have RENAMED every booster whose
     * kind-0 sets both fields, which is the one component rendering two ways that
     * the rendering rule exists to prevent.
     *
     * Adding the field rather than reordering the existing one: `name` is the
     * collector's published shape (see DATA-API.md) and every feed on the site
     * reads it, so the fix belongs where the difference is rather than in a
     * value 22k records already carry. Nullable, like every display field. */
    booster: { pk: r.booster_pubkey, npub: r.booster_npub, name: r.pr_name, dname: r.pr_dname ?? null, pic: r.pr_pic },
    podcast: { guid: r.podcast_guid, title: r.p_title, img: r.p_image, feed: r.p_feed },
    episode: {
      guid: r.item_guid, title: r.e_title, img: r.e_image || r.p_image,
      date: r.e_pub, num: r.e_num, url: r.e_url || r.item_url,
    },
    ...(r.credit_role ? { credit: creditRecord(r) } : {}),
  };
}

/* ⚠️ A BOARD OF PEOPLE MUST NOT RANK A BOT, AND THESE SIX ARE PUBLISHERS.
 * Each is a single key that signs boosts made by many different people. The
 * site's standing rule is that the booster is the bot and never the donor —
 * right for attribution, and a category error on a leaderboard of listeners,
 * where it would sum many people's weeks into one row.
 *
 * ⚠️ chadf-boostbot (f3bd42a9…08e65) IS DELIBERATELY NOT HERE. Reed's call,
 * 2026-08-30. It led this list from the day the boards shipped, on the claim
 * that it "carries 1,012 boosts from roughly 34 donors" — a number read off a
 * DIFFERENT account's display name ("ChadF and 33 others", f7922a0a…4788,
 * Chad's own key); the bot's notes carry no sender at all. How it actually
 * works: it watches Chad's node and publishes a note for every boost SENT from
 * it, naming the sending app as `📱 via <App>`. One person's boosts, so the
 * key is a member. It STAYS in the collector's PUBLISHER_PUBKEYS (attribution:
 * the note is bot-published) and in dedupe.py's RELAY_PUBLISHERS (it also
 * republishes the boosts he sends through BoostMeBitch, OnlyBoosts and
 * StableKraft, which publish their own notes), so this list and the collector's
 * differ by ONE ENTRY BY DESIGN. He appears as two members — this key for the
 * Castamatic/PodcastGuru/StableKraft listening, his own key for the rest — and
 * nothing here merges them.
 *
 * ⚠️ IT IS A PUBKEY LIST AND NOT A `client_id` FILTER, deliberately. D1 does not
 * carry `client_src`, and `client_id = 'onlyboosts'` covers BOTH the bot-signed
 * path and every donor who boosted from this site — filtering on it would drop
 * real people. `localbitcoiners` is the same shape: its top three pubkeys are
 * three humans, not the show account. See "Who published a boost" in CLAUDE.md.
 * Verified against the live corpus: each of these is exactly one pubkey.
 *
 * ⚠️ THE FIFTH IS Boostr_Bot (adab4ccd…0649), REGISTERED 2026-09-10 ON REED'S
 * INSTRUCTION. A split-recipient republisher: a podcaster adds
 * boostr@getalby.com as a 1% leg of their value block and the bot publishes a
 * note for every boost that leg receives, whichever app sent it (the origin
 * app rides an `["app", <name>, <version>]` tag). Every note is signed by the
 * one key, and the sender it names in the body ("ChadF boosted 111 sats →")
 * is text, never an identity — the same rule as the other four. It went live
 * on 2026-09-10 against Chad and Reed's Podcast and is the same shape as the
 * Local Bitcoiners show account, one node's boosts published by one key.
 *
 * ⚠️ THE SIXTH IS MSP_bot (ffff6a7a…fc3e), REGISTERED 2026-10-02 ON REED'S
 * INSTRUCTION. Music Side Project's bot, and Boostr_Bot's shape exactly: a
 * podcaster who builds their RSS feed at musicsideproject.com adds
 * musicsideproject@getalby.com as a 1% leg and the bot publishes a note for
 * every boost that leg receives, naming the origin app in the same
 * `["app", <name>, <version>]` tag (Fountain, BoostMeBitch, Castamatic,
 * PodcastGuru, v4vmusic-com, candr.space seen on its first weeks of notes).
 * Its notes carry `["client","MSP 2.0"]`, so the slug is `msp-2-0`. The
 * sender it names in the body ("quincy@fountain.fm boosted 500 sats →") is
 * text, never an identity. Nine notes on the index the day it was registered,
 * across four music shows.
 *
 * ⚠️ THE NINTH IS libre-relay-bot (f051ceb6…c1cb), REGISTERED 2026-11-09 ON
 * REED'S INSTRUCTION, at Chad's request (ReedBTC/onlyboosts PR #2). Chad's
 * reader of the #SirLibre IRC channel, where Sir Libre's node announces each
 * boost it receives; the bot republishes each line as a kind 1 under this one
 * key, naming the listener and their app in the body (text, never an
 * identity; its kind 0 calls itself "V4V_music_app"). It has no client tag,
 * so nothing attributed it: 23 notes and 2,391 sats ranked as a member until
 * this entry. Nothing it has published since 2026-10-03 carries a NIP-73 tag,
 * so no new note of its indexes until Chad fixes the bot; this entry cleans
 * up the history and is ready for the day the tags return.
 *
 * ⚠️ THE TENTH IS BOOST ME BUDDY'S SITE ACCOUNT (0f496812…39e8), REGISTERED
 * 2026-12-20 ON REED'S INSTRUCTION ("the Boost Me Buddy bot should be treated
 * like the other bots", in OB-back's tab, relayed). Per boostmebuddy.com's
 * llms.txt it signs the boost note of anyone signed out or boosting
 * anonymously there: BoostMeBitch's site account's role, one app over. Its
 * notes carry client `boostmebuddy`; 3 in the index on the day. The collector
 * registers it in clients.PUBLISHER_PUBKEYS (OB-back's bmb-buddy-bot); it is
 * not a relay publisher, so the live boost lists' RELAY_PUBLISHER_KEYS leave it out. */
export const PUBLISHERS = [
  "d35ae076512c29b01a5b33aa764ed4db44a9d0bbd96009705f48101f6cfe76a2", // lnaddress-music
  "c330881e28768381dd8bdfd274341dca0c5882c29b8642ea4bc82f7563264592", // Local Bitcoiners show account
  "3a87a19c801d57111b0905569225d2b20b39d154fc93bef5a8f2860c409b84d9", // OnlyBoosts' own bot
  "3820f4ff8587747530c7feafe47c1e592e3ce0fd2929b4f907e40714bd26f408", // BoostMeBitch's site account
  "adab4ccd313996520304a5b1ec6c4076bc271bc6a3236702321c5811009d0649", // Boostr_Bot
  "ffff6a7af32ea2239cb71548f476eec0dd9ae56673abda536bef5c241276fc3e", // MSP_bot
  "978bbd44d918cc998c21f63150171046ae1173bbea1b7d1c6500d82b1063ed36", // candr_boost_bot (Chad and Reed's show, 2026-10-20)
  "48b9a2a96255f6b253f2fedffbeeaac1bdce5051daa546b198f800cb5535e80e", // BoostAfterBoost (the Homegrown Hits / Bowl After Bowl node, candr's software, 2026-10-29)
  "f051ceb67c01d65e6d6168f9bb4d76222c4450e85757c93931ad2bc316cbc1cb", // libre-relay-bot (Chad's reader of the #SirLibre IRC announcer on Sir Libre's node, 2026-11-09)
  "0f49681278b9476945ab7860f2c700974f878ce9b8155ad893463336811739e8", // Boost Me Buddy's site account (2026-12-20)
];

/* ⚠️ BOOSTMEBITCH IS IN BOTH LISTS AND THAT IS NOT A CONTRADICTION. The app
 * publishes under the donor's OWN key when they are signed in — 13 distinct
 * pubkeys behind the `boostmebitch` slug — and its site account publishes for
 * everyone else, exactly the arrangement this site has. So `boostmebitch` is an
 * application a listener can become a member through, AND `3820f4ff…f408` is a
 * publisher key that must not rank. Reed's call, 2026-08-23. Do not "resolve"
 * the apparent duplication by removing either one. */

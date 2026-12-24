// GET  /api/v1/episodes — the per-episode rollup behind the Episodes and Songs feeds.
// POST /api/v1/episodes — same, scoped to a follow set (body: {"follows":[npub|hex,…]}).
//
// WHY THIS EXISTS. The feeds used to build this rollup client-side from the
// windowed boost feed (latest.json + three month archives), which meant the
// ranking was computed over ~11% of the corpus and was not merely sparse but
// WRONG: 7 of the true all-time top 10 episodes were absent, and one that ranked
// #7 all-time showed at #128 because only its last-three-months sats were
// counted. Ranking needs the whole corpus, so the aggregation belongs where the
// whole corpus is. The client gets the answer instead of the inputs.
//
// TWO PATHS, and the split is not an optimization — it's what can be
// precomputed at all:
//   • Global · All — reads the precomputed `episodes` aggregate columns, kept
//     correct by d1_sync (every delta recomputes the rows its new boosts
//     touched). Every ranked sort has an index, so this is a bounded read off
//     the index head rather than a scan-and-sort of all ~6.7k episodes.
//   • Everything else — a windowed range, a follow set, or both — GROUPs over
//     `boosts` (aggEpisodes below). A boost-time window and a per-user corpus
//     both have figures no precomputed column can answer, so the aggregates
//     are the filtered boosts' own: a 1W card's numbers are that week's.
// All paths return the same record shape; only the corpus differs.
import { json, preflight, clampLimit, toHexPubkey, ftsMatch, readLang, langWhere, creditRecord } from "./_common.js";

import { headOf } from "../../_shared/head.js";
import { CREDITED, CREDIT_ROW_COLS, CREDIT_ROW_JOINS } from "../../_shared/credited.js";
export async function onRequestOptions({ request }) { return preflight(request); }

// Sort keys are the frontend's own (SORT_OPTIONS in feeds-podcasts.js) so the
// two can't drift. `episode` ranks by air date; every other key ranks by an
// aggregate over the episode's boosts.
// `agg` is the follows-path expression, computed inside the GROUP BY. `alias` is
// the name that expression is projected under — the only form usable OUTSIDE the
// aggregation, which is what the ranking CTE for q= selects from. An aggregate
// function cannot be referenced from a query reading already-grouped rows.
const SORTS = {
  recent:  { col: "e.latest_ts",     agg: "MAX(b.created_at)",               alias: "latest_ts" },
  episode: { col: "e.published",     agg: "e.published",                     alias: "published" },
  count:   { col: "e.booster_count", agg: "COUNT(DISTINCT b.booster_pubkey)", alias: "booster_count" },
  boosts:  { col: "e.boost_count",   agg: "COUNT(DISTINCT b.event_id)",      alias: "boost_count" },
  sats:    { col: "e.total_sats",    agg: "COALESCE(SUM(b.sats),0)",         alias: "total_sats" },
  // ⚠️ THE ONLYBOOSTS CHARTS: rank in sats + rank in boosts + rank in
  // boosters, summed, lowest total first — see "The OnlyBoosts Charts" in
  // docs/feeds.md. Not a single-column ranking, so no col/agg/alias; both
  // query builders branch on the key before reading either.
  chart:   { chart: true },
};
const DEFAULT_SORT = "boosts";      // the API's default for callers passing none; the feed itself always passes its opening sort (`count`, see functions/index.js)

// ⚠️ BOOST-TIME windows since 2026-08-31 — Reed's call, retiring the air-date
// reading this endpoint inherited from Local Bitcoiners: an episode is in the
// 1W view because someone BOOSTED it this week, however long ago it aired, and
// its figures are that week's figures. This is now the ONE reading of `range`
// on the whole site, the same one /api/v1/podcasts, /api/v1/publishers,
// /api/v1/members and every `#boosts` section always had. (Measured before the
// flip: 612 of 618 boosted music tracks were older than 30 days, so air-date
// windows on the music side were structurally near-empty.) Air date survives
// as the `episode` SORT — chronology by release is still a view, just not a
// window. The keys match RANGE_OPTIONS in feed-controls.js.
const RANGE_DAYS = { "1w": 7, "1m": 30, "1y": 365, all: null };

const MEDIA = new Set(["podcast", "music", "video"]);
const MAX_FOLLOWS = 5000;

// ── ?include=boosts ──────────────────────────────────────────────────────────
// The feed card isn't a row of figures: it opens a drawer of the actual boost
// notes with a reply/like/repost/zap bar each, and its collapsed state shows
// booster avatars. Aggregates can't produce either, so the notes ride along
// with the page that needs them instead of costing a second round trip.
//
// Capped PER EPISODE, not per page: one 300-boost episode must not starve the
// other 29 cards. 50 matches what the drawer already lives with, and the card's
// `boosts` total is the full count — so `boosts_inline.length < boosts` is how a
// client knows it was truncated and should link out to /episode/<guid>.
const BOOSTS_PER_EPISODE = 50;
// D1 hard-caps bound parameters at exactly 100 per statement (verified: 100 OK,
// 101 → "too many SQL variables"). A page can carry up to `limit` = 200
// episodes, so the guid list is chunked rather than bound in one go. The guids
// are NOT interpolated: 9% of them contain a slash and some are full URLs, so
// they stay opaque bound values.
const GUID_CHUNK = 90;

function inlineBoostRecord(r) {
  return {
    id: r.event_id,
    ts: r.created_at,
    sats: r.sats,
    src: r.amount_source,
    msg: r.message,
    client: r.client,
    booster: { pk: r.booster_pubkey, npub: r.booster_npub, name: r.pr_name, pic: r.pr_pic },
    ...(r.credit_role ? { credit: creditRecord(r) } : {}),
  };
}

/**
 * Attach each episode's boost notes in place. `followsIn` is a pre-validated,
 * already-escaped SQL fragment (or null) — when the page is follows-scoped the
 * notes are scoped the same way, so the drawer can't show boosts the card's own
 * numbers didn't count. `cutoff` (boost time) scopes them to the window for
 * the same reason: a 1W card's drawer holds the week's notes, not all of them.
 */
async function attachBoosts(env, episodes, followsIn, cutoff = null) {
  if (!episodes.length) return;
  const byGuid = new Map(episodes.map((e) => [e.guid, e]));
  for (const e of episodes) e.boosts_inline = [];

  const guids = [...byGuid.keys()];
  const chunks = [];
  for (let i = 0; i < guids.length; i += GUID_CHUNK) chunks.push(guids.slice(i, i + GUID_CHUNK));

  // ROW_NUMBER partitioned by episode is what makes the per-episode cap one
  // query instead of one per card (verified supported on D1).
  const results = await Promise.all(chunks.map((chunk) => {
    const ph = chunk.map(() => "?").join(",");
    return env.DB.prepare(`
      SELECT item_guid, event_id, booster_pubkey, booster_npub, created_at, sats,
             amount_source, client, message, pr_name, pr_pic,
             credit_sats, credit_role, credit_pct, other_sats, other_item, other_guid,
             other_title, other_show, other_author
      FROM (
        SELECT b.item_guid, b.event_id, b.booster_pubkey, b.booster_npub, b.created_at,
               ${CREDIT_ROW_COLS}, b.amount_source, b.client, b.message,
               pr.name AS pr_name, pr.picture AS pr_pic,
               ROW_NUMBER() OVER (PARTITION BY b.item_guid
                                  ORDER BY b.created_at DESC, b.event_id DESC) AS rn
        FROM ${CREDITED} b
        LEFT JOIN profiles pr ON pr.pubkey = b.booster_pubkey${CREDIT_ROW_JOINS}
        WHERE b.item_guid IN (${ph})
          ${followsIn ? `AND b.booster_pubkey IN (${followsIn})` : ""}
          ${cutoff ? "AND b.created_at >= ?" : ""}
      )
      WHERE rn <= ?
      ORDER BY item_guid, created_at DESC`)
      .bind(...chunk, ...(cutoff ? [cutoff] : []), BOOSTS_PER_EPISODE).all();
  }));

  for (const { results: rows } of results) {
    for (const r of rows) byGuid.get(r.item_guid)?.boosts_inline.push(inlineBoostRecord(r));
  }
}

export function episodeRecord(r) {
  return {
    guid: r.item_guid,
    title: r.title,
    // Episode art falls back to the show's, same as the shards.
    img: r.image || r.p_image,
    date: r.published,
    num: r.episode_number,
    url: r.enclosure_url,
    show: {
      // `feed` is not cosmetic: the card's boost button resolves splits through
      // /api/value, which prefers ?feedUrl= and only falls back to
      // ?podcastGuid=. Matches the show object /api/v1/episodes/<guid> emits.
      guid: r.podcast_guid, title: r.p_title, img: r.p_image,
      art2: r.p_artwork || null, feed: r.p_feed,
      medium: r.p_medium || "podcast", author: r.p_author,
      // The show's RSS <language>; null means its feed declares none, NOT English.
      language: r.p_language || null,
      // A one-track release (OB-app's request, 2026-12-20: the radio's heart
      // follows the site's single rule, docs/favorites.md): true only on a
      // track count of exactly 1; an unread count (NULL) is false.
      single: r.p_tracks === 1,
    },
    boosts: r.boost_count,
    sats: r.total_sats,
    boosters: r.booster_count,
    latest: r.latest_ts,
  };
}

/** Shared query params, or an {error} to return verbatim.
 *
 * ⚠️ EXPORTED, because functions/index.js server-renders the homepage's opening
 * feed and has to ask this endpoint's question without making an HTTP request to
 * it. It builds a URL, reads it through here, and runs globalEpisodes below — so
 * the front door's list is produced by the same parameter parsing, the same SQL
 * and the same record shape as the one the browser fetches on the next page.
 */
export function readParams(u) {
  const sortKey = SORTS[u.searchParams.get("sort")] ? u.searchParams.get("sort") : DEFAULT_SORT;
  const range = u.searchParams.get("range") || "all";
  if (!(range in RANGE_DAYS)) return { error: "bad range (1w|1m|1y|all)" };
  // The medium split is a PARTITION: `music` goes to Songs/Albums, everything
  // else — podcast, video, and feeds Podcast Index can't identify — goes to
  // Episodes/Shows. So the Episodes half is `not_medium=music`, not
  // `medium=podcast`: an exact match would strand the video and unknown-medium
  // shows in neither feed. Same rule as boosts/music.json; see DATA-API.md.
  const medium = u.searchParams.get("medium");
  if (medium && !MEDIA.has(medium)) return { error: "bad medium (podcast|music|video)" };
  const notMedium = u.searchParams.get("not_medium");
  if (notMedium && !MEDIA.has(notMedium)) return { error: "bad not_medium (podcast|music|video)" };
  // Language is a property of the SHOW, so an episode inherits its feed's — the
  // same join `medium` rides. An episode of an untagged show is untagged.
  const { lang, error: langError } = readLang(u);
  if (langError) return { error: langError };
  const podcast = u.searchParams.get("podcast") || null;
  /* `since` is an explicit BOOST-TIME cutoff (unix seconds) — the show
   * drawer's follows path asks for one show's episodes counted over exactly
   * the window the card's own figures were (data-since, the
   * /api/v1/podcasts/<guid>?since= contract). Same axis as `range` now (one
   * reading everywhere since 2026-08-31); this is the exact-cutoff form of
   * it, honoured on every aggregating path. */
  const since = parseInt(u.searchParams.get("since"), 10) || 0;
  const days = RANGE_DAYS[range];
  const include = new Set((u.searchParams.get("include") || "").split(",").filter(Boolean));
  // Free-text over episode title + show name. See _common.js#ftsMatch: a raw
  // user string is an EXPRESSION to MATCH, not a literal, so `-`, `:` and `(`
  // used to raise SQLITE_ERROR here — `q=rabbit-hole` 500'd in production while
  // `q=bitcoin` answered 200.
  const rawQ = (u.searchParams.get("q") || "").trim();
  if (rawQ && rawQ.length < 2) return { error: "q must be >= 2 chars" };
  // A query that tokenizes to nothing takes the unfiltered path rather than an
  // empty MATCH, which is a syntax error.
  // Title and show only: episodes_fts also holds the show notes (2026-10-17),
  // and a searched card has to be one whose NAME matched, as the feed promises.
  const match = rawQ ? ftsMatch(rawQ, ["title", "show"]) : null;
  return {
    q: match ? rawQ : null,
    match,
    sortKey, range, medium, notMedium, lang, podcast,
    since: since > 0 ? since : null,
    withBoosts: include.has("boosts"),
    // Cutoff is computed per request; the response is cached briefly, so a
    // window can lag its own edge by the cache TTL. That's invisible at 7-day
    // granularity and keeps this a pure function of the URL.
    cutoff: days ? Math.floor(Date.now() / 1000) - days * 86400 : null,
    // The precomputed window (`episode_windows.range`) aggEpisodes may read
    // instead of grouping the boosts; it decides when (no follows, no
    // `since`, no `podcast`). See the note there.
    window: days ? range : null,
    limit: clampLimit(u.searchParams.get("limit")),
    offset: Math.max(0, parseInt(u.searchParams.get("offset"), 10) || 0),
  };
}

export async function onRequestGet({ request, env }) {
  const u = new URL(request.url);
  const p = readParams(u);
  if (p.error) return json(request, { error: p.error }, { status: 400 });

  const { episodes, nextOffset } = await globalEpisodes(env, p);
  return json(request, {
    count: episodes.length,
    scope: "global",
    sort: p.sortKey,
    range: p.range,
    ...(p.lang ? { lang: p.lang } : {}),
    ...(p.q ? { q: p.q } : {}),
    next_offset: nextOffset,
    episodes,
  }, { cache: 120 });
}

/** One page of the global ranking, as records. See readParams above for why
 *  this is separate from the handler that serves it over HTTP. */
export async function globalEpisodes(env, p) {
  /* ⚠️ A WINDOWED RANGE AGGREGATES — the precomputed columns are all-time
   * totals, and since 2026-08-31 the window means BOOST TIME, so a 1W card's
   * figures have to be recomputed over the week's boosts. Same delegation the
   * follows POST always made, minus the author filter. */
  if (p.cutoff || p.since) return aggEpisodes(env, p, null);

  // No `boost_count > 0` guard: every episodes row is derived from a boost, so
  // it matches everything — and its presence steered the planner onto the
  // boost_count index and away from the one matching the ORDER BY.
  const where = [];
  const args = [];
  if (p.medium) { where.push("COALESCE(pc.medium,'podcast') = ?"); args.push(p.medium); }
  if (p.notMedium) { where.push("COALESCE(pc.medium,'podcast') <> ?"); args.push(p.notMedium); }
  // No COALESCE: NULL is its own state, reachable only as lang=unknown.
  { const w = langWhere(p.lang, "pc.language", args); if (w) where.push(w); }
  if (p.podcast) { where.push("e.podcast_guid = ?"); args.push(p.podcast); }

  const col = SORTS[p.sortKey].col;
  // Ties break on total_sats then item_guid: without a total order, two rows of
  // equal rank can swap between pages and the same episode appears twice.
  //
  // The sort column is NOT repeated in the tiebreakers — naming it twice stops
  // SQLite matching the covering index and it falls back to a temp B-tree over
  // every episode (measured: 19,499 rows read vs 202). Each idx_episodes_* is
  // (sort col, total_sats, item_guid) precisely so this ORDER BY is an index
  // walk; changing one without the other silently reintroduces the scan.
  const tiebreak = col === "e.total_sats" ? "e.item_guid" : "e.total_sats DESC, e.item_guid";
  const SELECT_COLS = `
           e.item_guid, e.podcast_guid, e.title, e.image, e.published,
           e.episode_number, e.enclosure_url,
           e.boost_count, e.total_sats, e.booster_count, e.latest_ts,
           pc.title AS p_title, pc.image AS p_image, pc.artwork AS p_artwork,
           pc.feed_url AS p_feed, pc.medium AS p_medium, pc.author AS p_author,
           pc.language AS p_language, pc.track_count AS p_tracks`;
  const whereSql = where.length ? "WHERE " + where.join(" AND ") : "";

  let sql;
  /* ⚠️ THE ONLYBOOSTS CHARTS SORT — see the chart note in podcasts.js; the
   * ladder is identical. The narrow base CTE keeps the window scan to the
   * three aggregates; display columns join back on afterwards, the q= CTE's
   * own shape. Rank and tie flag ride EVERY row (a tuple standing the client
   * cannot re-derive from one figure), and `peers` is counted before the q=
   * filter so a tie flag survives its partner being filtered out. */
  if (p.sortKey === "chart") {
    sql = `
      WITH base AS (
        SELECT e.item_guid,
               COALESCE(e.total_sats,0)    AS c_sats,
               COALESCE(e.boost_count,0)   AS c_boosts,
               COALESCE(e.booster_count,0) AS c_boosters
        FROM episodes e
        LEFT JOIN podcasts pc ON pc.podcast_guid = e.podcast_guid
        ${whereSql}
      ),
      scored AS (
        SELECT base.*,
               RANK() OVER (ORDER BY c_sats DESC)     AS r_sats,
               RANK() OVER (ORDER BY c_boosts DESC)   AS r_boosts,
               RANK() OVER (ORDER BY c_boosters DESC) AS r_boosters
        FROM base
      ),
      chart AS (
        SELECT scored.*,
               (r_sats + r_boosts + r_boosters) AS score,
               RANK() OVER (ORDER BY (r_sats + r_boosts + r_boosters),
                            c_boosters DESC, c_sats DESC, c_boosts DESC) AS rank
        FROM scored
      ),
      tied AS (
        SELECT chart.*, COUNT(*) OVER (PARTITION BY rank) AS peers FROM chart
      )
      SELECT ${SELECT_COLS}, t.rank, t.peers, t.score, t.r_sats, t.r_boosts, t.r_boosters
      FROM tied t
      JOIN episodes e ON e.item_guid = t.item_guid
      LEFT JOIN podcasts pc ON pc.podcast_guid = e.podcast_guid
      ${p.match ? "WHERE e.item_guid IN (SELECT item_guid FROM episodes_fts WHERE episodes_fts MATCH ?)" : ""}
      ORDER BY t.rank, e.item_guid
      LIMIT ? OFFSET ?`;
    if (p.match) args.push(p.match);
    args.push(p.limit, p.offset);
  } else if (p.match) {
    // Search answers "where does my show stand", so a hit is useless without its
    // position in the FULL ordering — the client is holding a filtered list and
    // can no longer count rows itself. `rank` is computed over every episode the
    // non-q filters admit, then the matches are picked out of it.
    //
    // This is deliberately the expensive path: ROW_NUMBER() over the whole
    // filtered set reads every one of those rows, where the unfiltered feed
    // walks an index and reads only its page. Measured ~31k rows read for
    // q=bitcoin against ~200 for the same page unfiltered. Acceptable because
    // search is user-initiated and rare next to feed loads — but do not reuse
    // this shape for the default listing. (Dropping the podcasts join from the
    // CTE when no medium filter needs it was measured and changes nothing.)
    //
    // Results stay in the ACTIVE SORT, not relevance order: the feed reads as
    // the same leaderboard with non-matches removed, which is what makes the
    // rank numbers legible.
    // ⚠️ RANK(), NOT ROW_NUMBER(), AND NO TIEBREAK INSIDE THE WINDOW. SQLite's
    // RANK() is standard competition ranking, which is the site's one
    // definition (see assets/js/rank.js): ties share the better place and the
    // next distinct value skips the group. The tiebreak stays on the OUTER
    // ORDER BY, where it exists to make paging a total order — putting it in
    // the window would hand every member of a tie a distinct rank again, which
    // is exactly the bug this replaced. A searched card must agree with the
    // number the same card carries on the unfiltered feed.
    sql = `
      WITH ranked AS (
        SELECT e.item_guid,
               RANK() OVER (ORDER BY ${col} DESC) AS rank
        FROM episodes e
        LEFT JOIN podcasts pc ON pc.podcast_guid = e.podcast_guid
        ${whereSql}
      )
      SELECT ${SELECT_COLS}, r.rank
      FROM episodes_fts f
      JOIN episodes e ON e.item_guid = f.item_guid
      JOIN ranked r ON r.item_guid = e.item_guid
      LEFT JOIN podcasts pc ON pc.podcast_guid = e.podcast_guid
      WHERE episodes_fts MATCH ?
      ORDER BY ${col} DESC, ${tiebreak}
      LIMIT ? OFFSET ?`;
    // The filters are bound once, for the CTE; the outer query re-applies none of
    // them because JOIN ranked already restricts to exactly those rows.
    args.push(p.match, p.limit, p.offset);
  } else {
    sql = `
      SELECT ${SELECT_COLS}
      FROM episodes e
      LEFT JOIN podcasts pc ON pc.podcast_guid = e.podcast_guid
      ${whereSql}
      ORDER BY ${col} DESC, ${tiebreak}
      LIMIT ? OFFSET ?`;
    args.push(p.limit, p.offset);
  }

  const { results } = await env.DB.prepare(sql).bind(...args).all();
  const episodes = results.map((r) => {
    const rec = episodeRecord(r);
    if (p.sortKey === "chart") {
      rec.rank = r.rank;
      rec.tied = r.peers > 1;
      // The formula in the open: the three component ranks and their sum.
      rec.chart = { score: r.score, sats: r.r_sats, boosts: r.r_boosts, boosters: r.r_boosters };
    } else if (p.match) rec.rank = r.rank;   // position in the unfiltered ordering
    return rec;
  });
  if (p.withBoosts) await attachBoosts(env, episodes, null, null);
  return {
    episodes,
    nextOffset: episodes.length === p.limit ? p.offset + p.limit : null,
  };
}

/* ── The aggregating path ──────────────────────────────────────────────────
 *
 * One query family serves every corpus the precomputed columns cannot: a
 * boost-time window (the GET's 1w/1m/1y since 2026-08-31), a follow set (the
 * POST), or both at once. The aggregates are recomputed over exactly the
 * boosts the filters admit — the card's figures are the window's own — and
 * the inline notes are scoped the same way, so a drawer can never show a
 * boost the card's numbers didn't count.
 *
 * `followsIn` is a pre-validated, already-escaped SQL fragment (or null);
 * see the interpolation note in onRequestPost. */
async function aggEpisodes(env, p, followsIn) {
  // Two WHERE clauses, because the aggregate is now two queries deep (see
  // AGG_SELECT): the boost-level filters prune rows BEFORE the GROUP BY, the
  // show-level ones (medium, language) apply to the show the GROUP resolved
  // to, after it. Their bound arguments are concatenated in that order.
  const inner = ["b.item_guid IS NOT NULL"];
  const outer = [];
  if (followsIn) inner.unshift(`b.booster_pubkey IN (${followsIn})`);
  const innerArgs = [], outerArgs = [];
  // ⚠️ BOOST TIME, both of them: `range`'s bucket cutoff and the drawer
  // path's exact `since` are the same axis in two forms.
  if (p.cutoff) { inner.push("b.created_at >= ?"); innerArgs.push(p.cutoff); }
  if (p.since) { inner.push("b.created_at >= ?"); innerArgs.push(p.since); }
  if (p.podcast) { inner.push("b.podcast_guid = ?"); innerArgs.push(p.podcast); }
  if (p.medium) { outer.push("COALESCE(pc.medium,'podcast') = ?"); outerArgs.push(p.medium); }
  if (p.notMedium) { outer.push("COALESCE(pc.medium,'podcast') <> ?"); outerArgs.push(p.notMedium); }
  { const w = langWhere(p.lang, "pc.language", outerArgs); if (w) outer.push(w); }
  /* ⚠️ A BARE RANGE BUCKET READS THE PRECOMPUTED WINDOW (2026-12-18, after D1
   * reads tripled). `episode_windows` holds exactly the `g` subquery below for
   * each 1w/1m/1y, per episode: the same credited rows, COUNT(DISTINCT
   * event_id), and `b_podcast_guid` as MIN(podcast_guid), computed by the
   * collector on every two-minute tick (schema.sql, "Windowed figures"). So
   * it stands in for `g` only when `g` would have been that and nothing
   * narrower: no follow set (personal), no explicit `since` (arbitrary), no
   * `podcast` (its filter is per boost row, which a grouped row cannot
   * restate). Everything after `g` (the show resolved from the group, the
   * medium and language filters on that show, the sorts, the ladder) is
   * untouched, and test-windows.mjs holds the two forms to the same answer.
   * The inline notes (`include=boosts`) stay live; they are per episode and
   * capped. */
  const useWindow = !followsIn && p.window && !p.since && !p.podcast;
  const args = useWindow ? [p.window, ...outerArgs] : [...innerArgs, ...outerArgs];
  const G = useWindow
    ? `
      SELECT item_guid, b_podcast_guid, boost_count, total_sats, booster_count, latest_ts
      FROM episode_windows
      WHERE range = ?`
    : `
      SELECT b.item_guid,
             MIN(b.podcast_guid)                 AS b_podcast_guid,
             COUNT(DISTINCT b.event_id)          AS boost_count,
             COALESCE(SUM(b.sats),0)             AS total_sats,
             COUNT(DISTINCT b.booster_pubkey)    AS booster_count,
             MAX(b.created_at)                   AS latest_ts
      FROM ${CREDITED} b
      WHERE ${inner.join(" AND ")}
      GROUP BY b.item_guid`;

  // Aggregates are recomputed over the filtered boosts — the precomputed
  // columns are global all-time totals and would be wrong for any corpus this
  // path serves. Same tiebreak discipline as the precomputed path (a total
  // order, sort key not repeated); no index can serve a GROUP BY, so here it
  // is for stable paging rather than speed.
  //
  // ⚠️ THE SHOW IS RESOLVED FROM THE GROUP, NOT FROM AN ARBITRARY ROW OF IT
  // (2026-09-06). This used to select `e.podcast_guid` and the `pc.*` columns
  // under the GROUP BY with `pc` joined on `b.podcast_guid`. For an episode
  // the collector has not enriched yet — no `episodes` row — the card's show
  // guid came back null although every boost in the group named the show;
  // and the bare `pc.*` columns came from whichever row SQLite happened to
  // land on, so one boost carrying the rollup's `unknown:` placeholder was
  // enough to blank the show's title on the whole card. Now the boosts are
  // grouped first, the show guid is the episode row's or else the group's
  // (MIN: deterministic, and a real guid sorts before the placeholder), and
  // `episodes` and `podcasts` are joined to the resolved guid outside the
  // aggregate. The medium and language filters apply to THAT show, which is
  // why they sit in the outer WHERE.
  const AGG_SELECT = `
    SELECT g.item_guid                         AS item_guid,
           COALESCE(e.podcast_guid, g.b_podcast_guid) AS podcast_guid,
           e.title, e.image, e.published, e.episode_number, e.enclosure_url,
           g.boost_count                       AS boost_count,
           g.total_sats                        AS total_sats,
           g.booster_count                     AS booster_count,
           g.latest_ts                         AS latest_ts,
           pc.title AS p_title, pc.image AS p_image, pc.artwork AS p_artwork,
           pc.feed_url AS p_feed, pc.medium AS p_medium, pc.author AS p_author,
           pc.language AS p_language, pc.track_count AS p_tracks
    FROM (${G}
    ) g
    LEFT JOIN episodes e  ON e.item_guid    = g.item_guid
    LEFT JOIN podcasts pc ON pc.podcast_guid = COALESCE(e.podcast_guid, g.b_podcast_guid)
    ${outer.length ? "WHERE " + outer.join(" AND ") : ""}`;

  let sql;
  /* The charts ladder over the aggregate — see the chart notes in podcasts.js
   * and on the precomputed path above. */
  if (p.sortKey === "chart") {
    const ladder = `
      WITH agg AS (${AGG_SELECT}),
      scored AS (
        SELECT agg.*,
               RANK() OVER (ORDER BY total_sats DESC)    AS r_sats,
               RANK() OVER (ORDER BY boost_count DESC)   AS r_boosts,
               RANK() OVER (ORDER BY booster_count DESC) AS r_boosters
        FROM agg
      ),
      chart AS (
        SELECT scored.*,
               (r_sats + r_boosts + r_boosters) AS score,
               RANK() OVER (ORDER BY (r_sats + r_boosts + r_boosters),
                            booster_count DESC, total_sats DESC, boost_count DESC) AS rank
        FROM scored
      ),
      tied AS (
        SELECT chart.*, COUNT(*) OVER (PARTITION BY rank) AS peers FROM chart
      )`;
    sql = p.match
      ? `${ladder}
      SELECT t.* FROM tied t
      JOIN episodes_fts f ON f.item_guid = t.item_guid
      WHERE episodes_fts MATCH ?
      ORDER BY t.rank, t.item_guid
      LIMIT ? OFFSET ?`
      : `${ladder}
      SELECT * FROM tied
      ORDER BY rank, item_guid
      LIMIT ? OFFSET ?`;
    if (p.match) args.push(p.match);
    args.push(p.limit, p.offset);
  } else if (p.match) {
    // Same contract as the precomputed path: `rank` is the position in this
    // corpus's FULL ordering. The aggregate is already a full scan over the
    // admitted boosts, so wrapping it in a CTE and numbering the rows costs
    // essentially nothing beyond what this path always pays.
    // Outside the GROUP BY the sort key exists only under its projected alias.
    const a = SORTS[p.sortKey].alias;
    // ⚠️ RANK(), NOT ROW_NUMBER(), AND NO TIEBREAK INSIDE THE WINDOW — the
    // site's one definition of a rank; see the twin note above.
    sql = `
      WITH agg AS (${AGG_SELECT}),
      ranked AS (
        SELECT agg.*, RANK() OVER (ORDER BY ${a} DESC) AS rank
        FROM agg
      )
      SELECT r.* FROM ranked r
      JOIN episodes_fts f ON f.item_guid = r.item_guid
      WHERE episodes_fts MATCH ?
      ORDER BY r.${a} DESC, ${a === "total_sats" ? "" : "r.total_sats DESC, "}r.item_guid
      LIMIT ? OFFSET ?`;
    args.push(p.match, p.limit, p.offset);
  } else {
    // Outside the aggregate the sort key exists only under its projected
    // alias (the `agg` expression names `b`, which is inside the subquery).
    sql = `${AGG_SELECT}
    ORDER BY ${SORTS[p.sortKey].alias} DESC, total_sats DESC, item_guid
    LIMIT ? OFFSET ?`;
    args.push(p.limit, p.offset);
  }

  const { results } = await env.DB.prepare(sql).bind(...args).all();
  const episodes = results.map((r) => {
    const rec = episodeRecord({ ...r, item_guid: r.item_guid });
    if (p.sortKey === "chart") {
      rec.rank = r.rank;
      rec.tied = r.peers > 1;
      rec.chart = { score: r.score, sats: r.r_sats, boosts: r.r_boosts, boosters: r.r_boosters };
    } else if (p.match) rec.rank = r.rank;
    return rec;
  });
  // Notes scoped exactly as the aggregates above — window and follow set both.
  if (p.withBoosts) await attachBoosts(env, episodes, followsIn, p.cutoff || p.since);
  return {
    episodes,
    nextOffset: episodes.length === p.limit ? p.offset + p.limit : null,
  };
}

// Follows scope. POST because a kind-3 contact list runs to thousands of
// pubkeys — too long for a query string, and it's caller state rather than a
// resource identifier.
export async function onRequestPost({ request, env }) {
  const u = new URL(request.url);
  const p = readParams(u);
  if (p.error) return json(request, { error: p.error }, { status: 400 });

  let body;
  try { body = await request.json(); }
  catch { return json(request, { error: "body must be JSON" }, { status: 400 }); }

  const raw = Array.isArray(body?.follows) ? body.follows : null;
  if (!raw) return json(request, { error: "follows must be an array" }, { status: 400 });
  if (raw.length > MAX_FOLLOWS) {
    return json(request, { error: `too many follows (max ${MAX_FOLLOWS})` }, { status: 400 });
  }
  // Normalize npub→hex and drop anything that isn't a pubkey. Deduped because a
  // contact list can repeat one.
  const hexes = [...new Set(raw.map(toHexPubkey).filter(Boolean))];
  if (!hexes.length) {
    return json(request, { count: 0, scope: "follows", sort: p.sortKey, range: p.range,
                           ...(p.q ? { q: p.q } : {}),
                           next_offset: null, episodes: [] }, { cache: 0 });
  }

  // The pubkeys are interpolated, not bound: D1 caps bound parameters per
  // statement well below a realistic follow set. That is only safe because
  // toHexPubkey has already reduced every element to /^[0-9a-f]{64}$/ — the
  // regex is the sanitizer, so do not relax it or accept these from anywhere
  // that skips it.
  const inList = hexes.map((h) => `'${h}'`).join(",");

  const { episodes, nextOffset } = await aggEpisodes(env, p, inList);
  return json(request, {
    count: episodes.length,
    scope: "follows",
    follows: hexes.length,
    sort: p.sortKey,
    range: p.range,
    ...(p.lang ? { lang: p.lang } : {}),
    // Echoed for the same reason as the GET path: a caller that asked to filter
    // must be able to see, from the response alone, that filtering happened.
    ...(p.q ? { q: p.q } : {}),
    next_offset: nextOffset,
    episodes,
  // Per-user and POSTed: not shared-cacheable.
  }, { cache: 0 });
}

// The GET's status and headers, no body — see _shared/head.js.
export const onRequestHead = headOf(onRequestGet);

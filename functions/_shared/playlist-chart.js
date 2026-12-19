// THE PLAYLISTS CHART: /music/playlists, the homepage rail, /api/v1/playlists
// (Reed, 2026-12-19: "treat each playlist as an album"; docs/playlists.md).
//
// A playlist is ranked the way an album is: over the Nostr boosts on its
// songs, by the OnlyBoosts Charts (rank in sats + rank in boosts + rank in
// boosters, the tuple standing of assets/js/rank.js#chartRanks), over a
// boost-time range (1w/1m/1y/all), with the same four single-column sorts and
// the same language and search filters the Albums chart has.
//
// ⚠️ THE FIGURES ARE THE COLLECTOR'S, READ AND NEVER COMPUTED HERE.
// `playlist_windows` holds, per playlist and per range, the figures over the
// DISTINCT songs it lists (the credited rows on each song's item_guid), written
// by the collector on every two-minute tick (schema.sql, "Playlist windows").
// A page view reads one row per playlist. The one live aggregate is the
// Follows scope, which is personal and has nothing to precompute.
//
// ⚠️ UNTIL THAT TABLE EXISTS THE ANSWER IS HONEST, NOT APPROXIMATE. All time
// falls back to the six-hour KV table every playlist surface has read since
// round one (_shared/playlists.js#playlistTable, the same definition); a
// windowed range answers no rows and `pending: true`, which the feed says in
// words. Never a windowed compute at the edge: that is the read a page view
// cost before 2026-12-18.
//
// ⚠️ THE RANK IS COMPUTED HERE, IN JAVASCRIPT, BY rank.js. There are 41
// playlists, not 1,700 shows, so the whole range's rows are in hand and the
// site's one definition of a rank applies to them directly, rather than a SQL
// restatement of it. The language filter narrows the corpus BEFORE ranking (a
// corpus filter, as `lang` is in /api/v1/podcasts' base); a search query
// filters AFTER ranking, so a searched playlist keeps the place it holds on
// the unfiltered list (the rank-retention rule of every q= path).
//
// WHICH PLAYLISTS ARE LISTED. All time lists every playlist we carry, a
// playlist with no boost yet at zero and last: this view is also the
// directory that /playlists was ("everything they surface"). A window lists
// only the playlists with a boost on one of their songs inside it, as a
// windowed Albums chart lists only the albums boosted inside it.
import { CREDITED } from "./credited.js";
import { excludedGuids } from "./podcast-index.js";
import { chartRanks, competitionRanks } from "../../assets/js/rank.js";
import {
  PLAYLIST_ROWS_SQL, playlistSources, tableRow, playlistTable, isMissingSchema,
} from "./playlists.js";

export const PLAYLIST_RANGE_DAYS = Object.freeze({ "1w": 7, "1m": 30, "1y": 365, all: null });
export const PLAYLIST_CHART_SORTS = Object.freeze(["chart", "sats", "boosts", "boosters", "latest"]);
export const DEFAULT_CHART_SORT = "chart";
export const PLAYLIST_CHART_PAGE = 25;
export const PLAYLIST_CHART_MAX = 100;

/* The playlists, with round two's two channel facts. A D1 that has not taken
   OB-back's columns yet answers "no such column"; the round-one select stands
   in, and both facts read null. */
const ROWS_SQL = `
  SELECT p.playlist_guid AS guid, p.feed_url, p.title, p.description, p.author,
         p.image, p.link, p.source, p.source_page, p.owner_pubkey,
         p.song_count, p.updated, p.language, p.source_feed
    FROM playlists p
   WHERE COALESCE(p.gone, 0) = 0`;

const WINDOW_SQL = `
  SELECT playlist_guid AS guid, total_sats AS sats, boost_count AS boosts,
         booster_count AS boosters, boosted_songs, latest_ts AS latest
    FROM playlist_windows
   WHERE range = ?`;

/* The Follows scope's figures: the follow set's boosts on each playlist's
   songs, over the same DISTINCT song set the collector's windows count.
   `followsIn` is a pre-validated, already-escaped SQL fragment of hex pubkeys
   (onRequestPost builds it from toHexPubkey's output, the podcasts POST's
   discipline); never caller text. */
export function followsFiguresSql(followsIn, cutoff) {
  return `
  SELECT s.playlist_guid AS guid,
         COALESCE(SUM(b.sats), 0) AS sats,
         COUNT(DISTINCT b.event_id) AS boosts,
         COUNT(DISTINCT b.booster_pubkey) AS boosters,
         COUNT(DISTINCT b.item_guid) AS boosted_songs,
         MAX(b.created_at) AS latest
    FROM (SELECT DISTINCT pi.playlist_guid, pi.item_guid
            FROM playlist_items pi
            JOIN playlists p ON p.playlist_guid = pi.playlist_guid
           WHERE COALESCE(p.gone, 0) = 0 AND pi.item_guid IS NOT NULL) s
    JOIN ${CREDITED} b ON b.item_guid = s.item_guid
   WHERE b.booster_pubkey IN (${followsIn})${cutoff ? "\n     AND b.created_at >= ?" : ""}
   GROUP BY s.playlist_guid`;
}

/** `{ rows }` of the playlists, the channel facts null on an older D1. */
async function playlistRows(env) {
  try {
    const r = await env.DB.prepare(ROWS_SQL).all();
    return { rows: r.results || [], rows_read: Number(r.meta?.rows_read) || 0 };
  } catch (err) {
    if (!/no such column/i.test(String(err?.message || err))) throw err;
    const r = await env.DB.prepare(PLAYLIST_ROWS_SQL).all();
    return { rows: r.results || [], rows_read: Number(r.meta?.rows_read) || 0 };
  }
}

/* One record: tableRow's (the shape every playlist surface already reads)
   plus the range's latest boost and the two channel facts. */
function record(p, f, sources) {
  const r = tableRow(p, f, sources);
  r.latest = Number(f?.latest) || null;
  r.language = typeof p.language === "string" && p.language ? p.language : null;
  r.source_feed = typeof p.source_feed === "string" && /^https?:\/\//i.test(p.source_feed) ? p.source_feed : null;
  delete r.avg;
  return r;
}

/**
 * The figures for one range: `{ byGuid, source, pending, rows_read }`.
 * `source` names where they came from: 'windows', 'kv' (all time, before the
 * windows exist) or 'follows'. `byGuid` is null when the range has no answer.
 */
async function figuresFor(context, { range, followsIn, cutoff }) {
  const env = context.env;
  if (followsIn) {
    const sql = followsFiguresSql(followsIn, cutoff);
    const stmt = env.DB.prepare(sql);
    const r = await (cutoff ? stmt.bind(cutoff) : stmt).all();
    return {
      byGuid: new Map((r.results || []).map((f) => [f.guid, f])),
      source: "follows", pending: false, rows_read: Number(r.meta?.rows_read) || 0,
    };
  }
  try {
    const r = await env.DB.prepare(WINDOW_SQL).bind(range).all();
    return {
      byGuid: new Map((r.results || []).map((f) => [f.guid, f])),
      source: "windows", pending: false, rows_read: Number(r.meta?.rows_read) || 0,
    };
  } catch (err) {
    if (!isMissingSchema(err)) throw err;
  }
  if (range !== "all") return { byGuid: null, source: "kv", pending: true, rows_read: 0 };
  const table = await playlistTable(context);
  if (table.failed) throw new Error("playlist table unavailable");
  return {
    byGuid: new Map((table.rows || []).map((t) => [t.guid, t])),
    source: "kv", pending: false, rows_read: 0,
  };
}

/* The order and the rank of every sort, over rows already filtered to the
   ranked corpus. Ties on a single column break on sats, then guid: a total
   order, so paging never shows one playlist twice (the endpoints' rule). */
export function rankPlaylists(rows, sort) {
  if (sort === "chart") {
    // chartRanks keeps the caller's order through a full tie; handing it the
    // rows in guid order makes that order a total one (the endpoints' `ORDER
    // BY rank, guid`), whatever order D1 returned them in.
    const byGuid = rows.slice().sort((a, b) => (a.guid < b.guid ? -1 : a.guid > b.guid ? 1 : 0));
    return chartRanks(byGuid, { sats: (r) => r.sats, boosts: (r) => r.boosts, breadth: (r) => r.boosters })
      .map((x) => ({
        ...x.row, rank: x.rank, tied: x.tied,
        chart: { score: x.score, sats: x.rSats, boosts: x.rBoosts, boosters: x.rBreadth },
      }));
  }
  const key = sort === "latest" ? "latest" : sort;
  const ordered = rows.slice().sort((a, b) =>
    (Number(b[key]) || 0) - (Number(a[key]) || 0) ||
    (key === "sats" ? 0 : (Number(b.sats) || 0) - (Number(a.sats) || 0)) ||
    (a.guid < b.guid ? -1 : a.guid > b.guid ? 1 : 0));
  if (sort === "latest") return ordered.map((r) => ({ ...r }));
  const ranks = competitionRanks(ordered, (r) => Number(r[key]) || 0);
  return ordered.map((r, i) => ({ ...r, rank: ranks[i].rank, tied: ranks[i].tied }));
}

function matchesQuery(r, q) {
  const needle = q.toLowerCase();
  return [r.title, r.author, r.source_name].some((s) => typeof s === "string" && s.toLowerCase().includes(needle));
}

/**
 * One page of the chart.
 *
 * @returns {{ rows, total, nextOffset, pending, source, rows_read }}
 *   `total` is the ranked corpus after the language filter and the search.
 */
export async function playlistChart(context, {
  range = "all", sort = DEFAULT_CHART_SORT, lang = null, q = null,
  followsIn = null, cutoff = null, offset = 0, limit = PLAYLIST_CHART_PAGE,
} = {}) {
  const env = context.env;
  let lists;
  try { lists = await playlistRows(env); }
  catch (err) {
    // Before the collector's first playlist sync there is no table at all:
    // the same honest "not yet" a missing window gets.
    if (isMissingSchema(err)) return { rows: [], total: 0, nextOffset: null, pending: true, source: null, rows_read: 0 };
    throw err;
  }
  const [figures, sources, excluded] = await Promise.all([
    figuresFor(context, { range, followsIn, cutoff }),
    playlistSources(env),
    excludedGuids(env),
  ]);
  const rows_read = lists.rows_read + figures.rows_read;
  if (!figures.byGuid) {
    return { rows: [], total: 0, nextOffset: null, pending: true, source: figures.source, rows_read };
  }
  const everyone = range === "all" && !followsIn;
  let corpus = lists.rows
    .filter((p) => p.guid && !excluded.has(p.guid))
    .map((p) => record(p, figures.byGuid.get(p.guid), sources))
    .filter((r) => everyone || r.boosts > 0);
  if (lang === "unknown") corpus = corpus.filter((r) => r.language == null);
  else if (lang) corpus = corpus.filter((r) => r.language === lang);

  let ranked = rankPlaylists(corpus, sort);
  if (q) ranked = ranked.filter((r) => matchesQuery(r, q));
  const page = ranked.slice(offset, offset + limit);
  return {
    rows: page,
    total: ranked.length,
    nextOffset: offset + page.length < ranked.length ? offset + page.length : null,
    pending: false,
    source: figures.source,
    rows_read,
  };
}

/** The playlist's all-time chart record (rank, figures), or null. Exported
 *  for the page and the one-playlist API, so both name one figure. */
export async function chartRecord(context, guid) {
  try {
    const out = await playlistChart(context, { range: "all", sort: "chart", limit: 1000 });
    return out.rows.find((r) => r.guid === guid) || null;
  } catch (err) {
    console.warn("[playlists] chart record failed", err);
    const table = await playlistTable(context);
    return (table.rows || []).find((r) => r.guid === guid) || null;
  }
}

// THE PLAYLISTS CHART: /music/playlists, the homepage rail, /api/v1/playlists
// (Reed, 2026-12-19: "treat each playlist as an album"; docs/playlists.md).
//
// A playlist is ranked the way an album is: over the Nostr boosts on its
// songs and on the playlist itself (round three), by the OnlyBoosts Charts (rank in sats + rank in boosts + rank in
// boosters, the tuple standing of assets/js/rank.js#chartRanks), over a
// boost-time range (1w/1m/1y/all), with the same four single-column sorts and
// the same language and search filters the Albums chart has.
//
// ⚠️ THE FIGURES ARE THE COLLECTOR'S, READ AND NEVER COMPUTED HERE, FOR EVERY
// RANGE, ALL TIME INCLUDED. `playlist_windows` holds, per playlist and per
// range, the figures over the DISTINCT songs it lists (the credited rows on
// each song's item_guid) and the boosts sent to the playlist itself (round
// three: its own guid, as signed or as the effective guid), written by the
// collector on every two-minute tick (schema.sql, "Playlist windows"). A page
// view reads one row per playlist. The one live aggregate is the Follows
// scope, which is personal and has nothing to precompute; it restates the
// definition (followsFiguresSql).
//
// ⚠️ UNTIL THAT TABLE EXISTS THE ANSWER IS HONEST, NOT APPROXIMATE: every
// range answers no rows and `pending: true`, which the feed says in words.
// Round one's six-hour KV table that computed all time at the edge is
// retired (round three, OB-back's call): one definition, the box's, so the
// edge cannot diverge from it when a boost to a playlist itself lands. Never
// a compute at the edge: that is the read a page view cost before 2026-12-18.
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
import { npubEncode } from "../../assets/js/mention-search.js";
import {
  PLAYLIST_ROWS_SQL, playlistSources, tableRow, isMissingSchema,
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
         p.image, p.link, p.source, p.source_page, p.owner_pubkey, p.value_json,
         p.song_count, p.updated, p.language, p.source_feed
    FROM playlists p
   WHERE COALESCE(p.gone, 0) = 0`;
/* ROWS_SQL plus OB-back's `changed_at` (2026-12-20, for OnlyBoosts Radio):
   when the playlist's content last changed, its songs included, which the
   curator's own `updated` does not track. Asked first; a D1 without the
   column falls back to ROWS_SQL, so `changed` reads null and nothing else
   changes until the column lands. */
const ROWS_SQL_CHANGED = ROWS_SQL.replace("p.language, p.source_feed", "p.language, p.source_feed, p.changed_at");
/* ROWS_SQL_CHANGED plus OB-back's `non_music` (2026-12-20, for OnlyBoosts
   Radio, which plays music only): how many of the playlist's songs declare a
   medium that is not music, counted by the collector over the same rows as
   `song_count` with the same derivation each song record carries, so
   `songs - non_music` is what the app keeps. Asked first; a D1 without the
   column falls back a step and `non_music` reads null. */
const ROWS_SQL_NON_MUSIC = ROWS_SQL_CHANGED.replace("p.changed_at", "p.changed_at, p.non_music");

const WINDOW_SQL = `
  SELECT playlist_guid AS guid, total_sats AS sats, boost_count AS boosts,
         booster_count AS boosters, boosted_songs, latest_ts AS latest
    FROM playlist_windows
   WHERE range = ?`;

/* The Follows scope's figures, the collector's definition restated over the
   follow set: each playlist's hits are the credited rows on its DISTINCT
   songs, the boosts whose effective guid is the playlist (a boost to the
   playlist itself), and, where D1 carries it, the boosts AS SIGNED with the
   playlist's guid (a song boosted through it, filed under the song's feed).
   One row per (playlist, boost) before the sums, so a boost that is both a
   song's and the playlist's counts once; its sats there are the larger of the
   two readings (a split boost's song share against its whole). `followsIn` is
   a pre-validated, already-escaped SQL fragment of hex pubkeys
   (onRequestPost builds it from toHexPubkey's output, the podcasts POST's
   discipline); never caller text. */
export function followsFiguresSql(followsIn, cutoff, { asSigned = true } = {}) {
  const when = cutoff ? "\n         AND b.created_at >= ?" : "";
  const signed = asSigned ? `
      UNION ALL
      SELECT p.playlist_guid, b.event_id, b.booster_pubkey, NULL AS item_guid, b.sats, b.created_at
        FROM playlists p
        JOIN boosts b ON b.as_signed_guid = p.playlist_guid
       WHERE COALESCE(p.gone, 0) = 0 AND b.booster_pubkey IN (${followsIn})${when}` : "";
  return `
  SELECT playlist_guid AS guid,
         COALESCE(SUM(sats), 0) AS sats,
         COUNT(*) AS boosts,
         COUNT(DISTINCT booster_pubkey) AS boosters,
         COUNT(DISTINCT item_guid) AS boosted_songs,
         MAX(created_at) AS latest
    FROM (
      SELECT playlist_guid, event_id, MAX(booster_pubkey) AS booster_pubkey, MAX(item_guid) AS item_guid,
             MAX(sats) AS sats, MAX(created_at) AS created_at
        FROM (
      SELECT s.playlist_guid, b.event_id, b.booster_pubkey, b.item_guid, b.sats, b.created_at
        FROM (SELECT DISTINCT pi.playlist_guid, pi.item_guid
                FROM playlist_items pi
                JOIN playlists p ON p.playlist_guid = pi.playlist_guid
               WHERE COALESCE(p.gone, 0) = 0 AND pi.item_guid IS NOT NULL) s
        JOIN ${CREDITED} b ON b.item_guid = s.item_guid
       WHERE b.booster_pubkey IN (${followsIn})${when}
      UNION ALL
      SELECT p.playlist_guid, b.event_id, b.booster_pubkey, NULL AS item_guid, b.sats, b.created_at
        FROM playlists p
        JOIN boosts b ON b.podcast_guid = p.playlist_guid
       WHERE COALESCE(p.gone, 0) = 0 AND b.booster_pubkey IN (${followsIn})${when}${signed}
        )
       GROUP BY playlist_guid, event_id
    )
   GROUP BY playlist_guid`;
}

/* The playlists Podcast Index holds (`in_pi = 1`, OB-back's round three; NULL
   is "never asked" and counts as not held). The heart is offered on those
   alone: Boost Me Bitch's rule, since another app can resolve only a feed
   Podcast Index knows. Its own read, so a D1 without the column (before
   OB-back's push) answers an empty set, no heart, and nothing else changes. */
export async function heldByPodcastIndex(env) {
  try {
    const r = await env.DB.prepare("SELECT playlist_guid FROM playlists WHERE in_pi = 1").all();
    return new Set((r.results || []).map((x) => x.playlist_guid));
  } catch (err) {
    if (/no such (column|table)/i.test(String(err?.message || err))) return new Set();
    throw err;
  }
}

/** `{ rows }` of the playlists, the channel facts null on an older D1. */
async function playlistRows(env) {
  const noColumn = (err) => /no such column/i.test(String(err?.message || err));
  for (const sql of [ROWS_SQL_NON_MUSIC, ROWS_SQL_CHANGED, ROWS_SQL]) {
    try {
      const r = await env.DB.prepare(sql).all();
      return { rows: r.results || [], rows_read: Number(r.meta?.rows_read) || 0 };
    } catch (err) {
      if (!noColumn(err)) throw err;
    }
  }
  const r = await env.DB.prepare(PLAYLIST_ROWS_SQL).all();
  return { rows: r.results || [], rows_read: Number(r.meta?.rows_read) || 0 };
}

/* One record: tableRow's (the shape every playlist surface already reads)
   plus the range's latest boost and the two channel facts. */
function record(p, f, sources) {
  const r = tableRow(p, f, sources);
  r.latest = Number(f?.latest) || null;
  r.language = typeof p.language === "string" && p.language ? p.language : null;
  r.source_feed = typeof p.source_feed === "string" && /^https?:\/\//i.test(p.source_feed) ? p.source_feed : null;
  // When the content last changed (epoch seconds), null before OB-back's column.
  r.changed = Number(p.changed_at) > 0 ? Number(p.changed_at) : null;
  // Songs declaring a medium other than music, null before OB-back's column.
  r.non_music = p.non_music != null && Number.isInteger(Number(p.non_music)) && Number(p.non_music) >= 0 ? Number(p.non_music) : null;
  return r;
}

/**
 * The figures for one range: `{ byGuid, source, pending, rows_read }`.
 * `source` names where they came from: 'windows' or 'follows'. `byGuid` is
 * null when the range has no answer (no playlist_windows on this D1).
 */
async function figuresFor(context, { range, followsIn, cutoff }) {
  const env = context.env;
  if (followsIn) {
    // The cutoff binds once per arm (two, or three with the as-signed one).
    const run = async (asSigned) => {
      const stmt = env.DB.prepare(followsFiguresSql(followsIn, cutoff, { asSigned }));
      return cutoff ? stmt.bind(...Array(asSigned ? 3 : 2).fill(cutoff)).all() : stmt.all();
    };
    let r;
    try { r = await run(true); }
    catch (err) {
      // A D1 without OB-back's `boosts.as_signed_guid`: the two arms it has.
      if (!/no such column/i.test(String(err?.message || err))) throw err;
      r = await run(false);
    }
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
  return { byGuid: null, source: "windows", pending: true, rows_read: 0 };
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
  const [figures, sources, excluded, held] = await Promise.all([
    figuresFor(context, { range, followsIn, cutoff }),
    playlistSources(env),
    excludedGuids(env),
    heldByPodcastIndex(env),
  ]);
  const rows_read = lists.rows_read + figures.rows_read;
  if (!figures.byGuid) {
    return { rows: [], total: 0, nextOffset: null, pending: true, source: figures.source, rows_read };
  }
  const everyone = range === "all" && !followsIn;
  let corpus = lists.rows
    .filter((p) => p.guid && !excluded.has(p.guid))
    .map((p) => ({ ...record(p, figures.byGuid.get(p.guid), sources), in_pi: held.has(p.guid) }))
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
 *  for the page and the one-playlist API, so both name one figure. Null too
 *  when the windows are not on D1 yet: the page then prints zeros, the honest
 *  reading of "not counted yet", never another source's figure. */
export async function chartRecord(context, guid) {
  try {
    const out = await playlistChart(context, { range: "all", sort: "chart", limit: 1000 });
    return out.rows.find((r) => r.guid === guid) || null;
  } catch (err) {
    console.warn("[playlists] chart record failed", err);
    return null;
  }
}

/** The playlists one person made (owner_pubkey), in the chart's all-time
 *  order: /booster's #playlists. */
export async function playlistsOwnedBy(context, hex) {
  const npub = npubEncode(hex);
  if (!npub) return [];
  const out = await playlistChart(context, { range: "all", sort: "chart", limit: 1000 });
  return out.rows.filter((r) => r.owner_npub === npub);
}

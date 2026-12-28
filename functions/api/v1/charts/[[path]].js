// GET /api/v1/charts/<kind>?week=YYYY-MM-DD      one week's Top 10 on the chart rule
//                       &history=1   plus last_rank / last_ago / wks / debut per row (the history columns)
// GET /api/v1/charts/members/weeks-at-1          the members' Weeks at #1 (40 HPW)
//
// The JSON behind the chart boards on the Shows and Artists feeds
// (assets/js/charts-block.js) and the #40HPW section's Weeks at #1 board
// (members-board.js), and the change-detection source for the collector's
// card bot (bots/hpw-cards/), which hashes `rows` (asked with history=1, so
// the columns the card draws are in it) and re-renders a card only when they
// move. The queries are functions/_shared/week-charts.js's — the
// /charts page's own — so a board on the tab, on the page and in a screenshot
// is one computation.
//
//   kind   shows | artists | songs for the weekly board; members alone for
//          weeks-at-1 (the content kinds' Weeks at #1 was retired on 2026-12-05,
//          Reed: weeks on chart says more; a retired kind is a 404). Songs joined on 2026-11-21 (Reed's call: the
//          OnlyBoosts podcast counts down the week's Top 10 songs). The members' WEEKLY board is the 40 HPW board and lives
//          at /api/v1/members/hours, which this deliberately does not restate.
//   week   any date; resolved to the Pacific Monday of the week containing
//          it, a future or unparseable week to the live one, the hours
//          endpoint's envelope rule — these travel in links, so the caller is
//          often a reader, and the client renders `week_start` off the
//          response, never off what it asked for.
//
// ⚠️ THE ENVELOPE'S WEEK FIELDS ARE THE HOURS ENDPOINT'S, BY NAME: week_start,
// week_end, is_current, current_week, first_week. The week picker
// (week-picker.js) reads exactly those off either endpoint, and the bot steps
// weeks by asking for the date three days before `week_start`.

import { json, preflight, clampLimit } from "../_common.js";
import { pacificWeekStart, nextWeek, weekStartFromDate } from "../../../../assets/js/pacific-week.js";
import { weeklyChart, hpwWeeksAtNumberOne, chartRuns, chartHistory } from "../../../_shared/week-charts.js";
import { chartCacheOf } from "../../../_shared/feed-rank.js";
import { servedStale } from "../../../_shared/stale-kv.js";

import { headOf } from "../../../_shared/head.js";
const WEEKLY_KINDS = new Set(["shows", "artists", "songs"]);
const ONES_KINDS = new Set(["members"]);
/* A week's chart is its Top 10; "on the chart" in the history columns means that. */
const CHART_SIZE = 10;

export async function onRequestOptions({ request }) { return preflight(request); }

export async function onRequestGet({ request, env, params, waitUntil }) {
  let segs = params.path;
  if (segs == null) segs = [];
  if (!Array.isArray(segs)) segs = [segs];
  segs = segs.filter((s) => s !== "");
  const u = new URL(request.url);
  const limit = clampLimit(u.searchParams.get("limit"), 10, 50);

  if (segs.length === 2 && segs[1] === "weeks-at-1" && ONES_KINDS.has(segs[0])) {
    try {
      const { body, cache } = await liveOnes(env, { kind: segs[0], limit }, chartCacheOf({ env, waitUntil }));
      return json(request, body, { cache });
    } catch (err) {
      console.error("[charts] weeks-at-1 query failed", err);
      return json(request, { error: "query failed" }, { status: 500, cache: 0 });
    }
  }
  if (segs.length === 1 && WEEKLY_KINDS.has(segs[0])) {
    try {
      const history = u.searchParams.get("history") === "1";
      const kvCache = chartCacheOf({ env, waitUntil });
      const ask = {
        kind: segs[0], week: u.searchParams.get("week"), limit, history,
        cache: history ? kvCache : null,
      };
      const { body, cache } = await liveBoard(env, ask, kvCache);
      return json(request, body, { cache });
    } catch (err) {
      console.error("[charts] week query failed", err);
      return json(request, { error: "query failed" }, { status: 500, cache: 0 });
    }
  }
  return json(request, { error: "not found" }, { status: 404, cache: 0 });
}

/* The oldest boost in the index, so the picker knows where to stop stepping
 * back. Allowed to fail quietly: it bounds a control, where the board is the
 * thing the reader came for. */
function firstWeekOf(env) {
  return env.DB.prepare("SELECT MIN(created_at) AS t FROM boosts").first()
    .then((r) => (r && r.t ? pacificWeekStart(r.t) : null))
    .catch(() => null);
}

/** One week's Top `limit` for `kind`, in the hours endpoint's envelope shape.
 *  Exported for the card frames in functions/charts/[[path]].js, which render
 *  the same envelope rather than fetching this over the network.
 *  `historyFailed` (beside `body`, never in it) says the columns were asked
 *  for and could not be had: the API then answers uncached, and the card
 *  frame answers 503 so the bot keeps its last good card. */
export async function weekBoard(env, { kind, week = null, limit = 10, history = false, cache = null } = {}) {
  const live = pacificWeekStart(Math.floor(Date.now() / 1000));
  const asked = weekStartFromDate(week);
  const ws = (asked === null || asked > live) ? live : asked;
  const isCurrent = ws === live;
  const we = nextWeek(ws);
  /* Billboard's columns, on request only: the /charts page's boards and the
   * card bot pass `history=1`, and the week card frames ask for them
   * directly. The completed weeks do not depend on this week's rows, so they
   * are read alongside the board, not after it. A failure costs the columns,
   * never the board. */
  const runsP = history
    ? chartRuns(env, kind, live, CHART_SIZE, cache || {}).catch((err) => {
        console.warn("[charts] history failed", err);
        return null;
      })
    : null;
  const [rows, first, runs] = await Promise.all([weeklyChart(env, kind, ws, we, limit), firstWeekOf(env), runsP]);
  let historyFailed = false;
  if (history && rows.length) {
    if (runs) {
      const h = chartHistory(runs, ws, rows, CHART_SIZE);
      for (const r of rows) {
        const x = h.get(r.guid);
        if (x) Object.assign(r, { last_rank: x.last_rank, last_ago: x.last_ago, wks: x.wks, debut: x.debut });
      }
    } else {
      historyFailed = true;
    }
  }
  return {
    historyFailed,
    cache: historyFailed ? 0 : isCurrent ? 60 : 300,
    body: {
      kind,
      week_start: ws,
      week_end: we,
      is_current: isCurrent,
      current_week: live,
      first_week: first,
      count: rows.length,
      rows,
    },
  };
}

/* ⚠️ THE WEEK SHOWN IS SERVED FROM KV, STALE BY ONE TICK AT MOST, AND REFRESHED
 * BEHIND THE READER (Reed, 2026-12-27: /charts was slow on a first visit).
 * The edge keeps a board 60 s; past that a first visitor waited on D1 for each
 * board, 0.2 to 1.3 s apiece (measured on production that day). So the live
 * week's whole answer, rows and history columns together (a row's position
 * and its history can never disagree), is kept in KV under the live week, and
 * a copy older than BOARD_FRESH_SECS (the collector's two-minute tick, the
 * chart strip's own rule in feed-rank.js) is served as it is and recomputed
 * through waitUntil (_shared/stale-kv.js). The key carries the live week, so the Monday rollover is
 * a miss, computed on the spot, and last week's board is never shown as this
 * week's. A past week is the edge's alone (300 s), as before. An answer whose
 * history failed is never kept. Without KV it computes per call. */
const BOARD_VERSION = 1;
const BOARD_FRESH_SECS = 120;
export const boardKey = (kind, limit, history, live) =>
  `chart-board:v${BOARD_VERSION}:${kind}:${limit}:${history ? 1 : 0}:${live}`;

export async function liveBoard(env, ask, kvCache = {}) {
  const live = pacificWeekStart(Math.floor(Date.now() / 1000));
  const asked = weekStartFromDate(ask.week);
  if (!kvCache.kv || !(asked === null || asked >= live)) return weekBoard(env, ask);
  return servedStale(kvCache, boardKey(ask.kind, ask.limit ?? 10, ask.history, live), () => weekBoard(env, ask), {
    freshSecs: BOARD_FRESH_SECS,
    valid: (body) => Array.isArray(body.rows) && body.week_start === live,
    keep: (out) => !out.historyFailed && out.body.is_current === true && out.body.week_start === live,
  });
}

/* Weeks at #1 counts completed weeks only, so it moves on a late boost and at
 * the Monday rollover: kept the same way, fresh for an hour (week-charts.js's
 * RUNS_FRESH_SECS), keyed by the live week it was counted before. */
const ONES_FRESH_SECS = 3600;
export const onesKey = (kind, limit, live) => `ones-board:v1:${kind}:${limit}:${live}`;
export async function liveOnes(env, ask, kvCache = {}) {
  const live = pacificWeekStart(Math.floor(Date.now() / 1000));
  return servedStale(kvCache, onesKey(ask.kind, ask.limit, live), () => onesBoard(env, ask), {
    freshSecs: ONES_FRESH_SECS, keepSecs: 86400, hitCache: 300,
    valid: (body) => Array.isArray(body.rows) && body.before === live,
    keep: (out) => out.body.before === live,
  });
}

/** The members' Weeks at #1 board, counted over completed weeks before the
 *  live week's Monday: the hours leader's, not the chart rule's. The content
 *  kinds' boards were retired on 2026-12-05. */
export async function onesBoard(env, { kind = "members", limit = 10 } = {}) {
  const live = pacificWeekStart(Math.floor(Date.now() / 1000));
  const rows = await hpwWeeksAtNumberOne(env, live, limit);
  return {
    cache: 300,
    body: { kind, before: live, current_week: live, count: rows.length, rows },
  };
}

// The GET's status and headers, no body — see _shared/head.js.
export const onRequestHead = headOf(onRequestGet);

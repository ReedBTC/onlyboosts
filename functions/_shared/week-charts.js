// The OnlyBoosts Charts page's two query families, one per board shape:
//
//   weeklyChart(env, kind, ws, we)   the Top 10 for one Pacific calendar week —
//                                    the chart ladder (sort=chart's exact rule)
//                                    computed over the boosts in [ws, we).
//   chartRuns + chartHistory         Billboard's columns for a week's rows:
//                                    last on chart and weeks on chart, from
//                                    every COMPLETED week's Top 10 (KV-cached).
//
// The content boards' Weeks at #1 (weeksAtNumberOne) was retired on
// 2026-12-05 (Reed: weeks on chart says more); git has it. The members'
// Weeks at #1 on the 40 HPW board stays, hpwWeeksAtNumberOne below.
//
// ⚠️ THE RANKING IS sort=chart AND NOTHING ELSE: rank in sats + rank in boosts
// + rank in boosters, lowest total first; ties break boosters → sats → boosts
// inside the RANK() window, the tuple standing (see "The OnlyBoosts Charts" in
// docs/feeds.md). The ladder here is the endpoints' ladder verbatim, applied to
// a bounded calendar-week window rather than a trailing range — the one shape
// the feed endpoints do not serve, which is why this module exists rather than
// the page fetching /api/v1/* with a range it cannot express.
//
// ⚠️ THE WEEK IS THE 40 HPW WEEK: Monday 00:00 US Pacific, from
// assets/js/pacific-week.js (JS side) and pacificOffsetSql out of the hours
// endpoint (SQL side). Nothing here restates the DST rule.
//
// ⚠️ THE MEMBERS' WEEKS AT #1 COUNTS COMPLETED WEEKS ONLY (`before`, the live
// week's Monday). The live week's #1 can still change, so crediting it would
// hand out a week that might be taken back by Sunday. A week whose #1 is a
// tie credits every holder with the week; the standing genuinely is shared.
//
// The medium partition matches the feeds exactly: `music` to Albums/Songs,
// everything else (video and unidentified included) to Shows/Episodes, artists
// music-only server-side. Literal predicates rather than bound, the
// publishers.js precedent, so extracted-SQL tests keep their parameter shape.

import { WEEK, MONDAY_EPOCH, PST, pacificOffset, prevWeek } from "../../assets/js/pacific-week.js";
import { pacificOffsetSql } from "../api/v1/members/hours.js";
import { PUBLISHERS } from "../api/v1/_common.js";
import { CREDITED } from "./credited.js";

export const KINDS = ["shows", "episodes", "artists", "albums", "songs"];

/* Back a SQL week bucket out to the real instant of its Monday 00:00 Pacific —
 * the JS twin of the expression the hours endpoint's all-time board uses. */
export function weekStartOfBucket(wk) {
  const wall = Number(wk) * WEEK + MONDAY_EPOCH;
  return wall - pacificOffset(wall - PST);
}

const MUSIC = (yes) => `COALESCE(pc.medium,'podcast') ${yes ? "=" : "<>"} 'music'`;

/* One shape per aggregation level. `select` are the display columns carried
 * through the ladder; `from`/`where` build the corpus; `key` is what a chart
 * row is. The GROUP BY key is `guid` in every level so the ladder above is one
 * string. `meta` re-joins display fields for the weeks-at-#1 outer SELECT,
 * where the inner grouping is (wk, guid) and carrying them through would work
 * but reads worse than one join at the end. */
/* ⚠️ A SHOW ON A CHART BLOCK HAS A TITLE. Reed's call, 2026-09-11, off a
 * screenshot of the week of 2024-07-22 on the Shows feed: seven of the ten
 * rows read "Untitled show" — guids the collector holds boosts for and Podcast
 * Index cannot identify. They stay everywhere else (the Shows feed's own
 * sort=chart, the detail pages, the totals): a boost to a show we cannot name
 * is still a boost. But a chart is a list of names, and a row that cannot be
 * named is a row nobody can act on, so the two boards built here — the week's
 * Top 10 and Weeks at #1, which is tallied from the same base — drop them,
 * and a titled show inherits any #1 week an untitled one held. The artist
 * level below has carried the same rule since it shipped. */
const TITLED = `COALESCE(pc.title,'') <> ''`;

const LEVELS = {
  show: (music) => ({
    key: "b.podcast_guid",
    select: `pc.title AS title, pc.image AS image, pc.artwork AS artwork, pc.author AS author,
             NULL AS p_title`,
    from: `FROM ${CREDITED} b
           LEFT JOIN podcasts pc ON pc.podcast_guid = b.podcast_guid`,
    where: [`b.podcast_guid IS NOT NULL`, TITLED, MUSIC(music)],
    meta: {
      select: `pc.title AS title, pc.image AS image, pc.artwork AS artwork, pc.author AS author,
               NULL AS p_title`,
      join: `LEFT JOIN podcasts pc ON pc.podcast_guid = c.guid`,
    },
  }),
  episode: (music) => ({
    key: "b.item_guid",
    /* feed_guid … duration (2026-11-21) let the podcast's song segment play
     * a row without a second join through /api/v1/boosts; the value block
     * is not in D1 and stays /api/value's. feed_guid is the credited feed,
     * the playlist rule's canonical_guid, never an alias. */
    select: `e.title AS title, e.image AS image, pc.image AS p_image, pc.artwork AS artwork,
             NULL AS author, pc.title AS p_title, pc.author AS p_author,
             pc.publisher_guid AS p_publisher, b.podcast_guid AS feed_guid, pc.feed_url AS feed_url,
             e.enclosure_url AS enclosure_url, e.duration AS duration`,
    from: `FROM ${CREDITED} b
           LEFT JOIN episodes e  ON e.item_guid     = b.item_guid
           LEFT JOIN podcasts pc ON pc.podcast_guid = b.podcast_guid`,
    where: [`b.item_guid IS NOT NULL`, MUSIC(music)],
    meta: {
      select: `e.title AS title, e.image AS image, pc.image AS p_image, pc.artwork AS artwork,
               NULL AS author, pc.title AS p_title`,
      join: `LEFT JOIN episodes e  ON e.item_guid     = c.guid
             LEFT JOIN podcasts pc ON pc.podcast_guid = e.podcast_guid`,
    },
  }),
  /* The artist tier is music-only server-side (Reed's call, 2026-08-31) and a
   * card needs a title — both rules restated from /api/v1/publishers. */
  publisher: () => ({
    key: "pub.publisher_guid",
    select: `pub.title AS title, pub.image AS image, pub.artwork AS artwork,
             NULL AS author, NULL AS p_title`,
    from: `FROM publishers pub
           JOIN podcasts pc ON pc.publisher_guid = pub.publisher_guid
           JOIN ${CREDITED} b ON b.podcast_guid  = pc.podcast_guid`,
    where: [`pub.title IS NOT NULL`, MUSIC(true)],
    meta: {
      select: `pub.title AS title, pub.image AS image, pub.artwork AS artwork,
               NULL AS author, NULL AS p_title`,
      join: `JOIN publishers pub ON pub.publisher_guid = c.guid`,
    },
  }),
};

const KIND_LEVEL = {
  shows: () => LEVELS.show(false),
  albums: () => LEVELS.show(true),
  episodes: () => LEVELS.episode(false),
  songs: () => LEVELS.episode(true),
  artists: () => LEVELS.publisher(),
};

/* The sort=chart ladder, verbatim from the four endpoints. `part` is empty for
 * one week's chart and `PARTITION BY wk ` for the every-week form — the only
 * difference between the two. These aggregates are never NULL (COUNT /
 * COALESCE(SUM)), so no COALESCE, the publishers.js reading. */
function ladder(part) {
  return `
    scored AS (
      SELECT base.*,
             RANK() OVER (${part}ORDER BY total_sats DESC)    AS r_sats,
             RANK() OVER (${part}ORDER BY boost_count DESC)   AS r_boosts,
             RANK() OVER (${part}ORDER BY booster_count DESC) AS r_boosters
      FROM base
    ),
    chart AS (
      SELECT scored.*,
             (r_sats + r_boosts + r_boosters) AS score,
             RANK() OVER (${part}ORDER BY (r_sats + r_boosts + r_boosters),
                          booster_count DESC, total_sats DESC, boost_count DESC) AS rank
      FROM scored
    )`;
}

/** The Top `limit` of one calendar week's chart. `ws`/`we` are the week's
 *  bounds as unix seconds — [inclusive, exclusive), both required: a missing
 *  ceiling is the failure that looks like nothing (see the hours endpoint). */
export async function weeklyChart(env, kind, ws, we, limit = 10) {
  const L = KIND_LEVEL[kind]();
  const sql = `
    WITH base AS (
      SELECT ${L.key} AS guid,
             ${L.select},
             COUNT(DISTINCT b.event_id)       AS boost_count,
             COALESCE(SUM(b.sats),0)          AS total_sats,
             COUNT(DISTINCT b.booster_pubkey) AS booster_count
      ${L.from}
      WHERE ${L.where.join(" AND ")}
        AND b.created_at >= ? AND b.created_at < ?
      GROUP BY ${L.key}
    ),${ladder("")},
    tied AS (SELECT chart.*,
                    COUNT(*) OVER (PARTITION BY rank)       AS peers,
                    /* Per-COMPONENT tie flags for the row's rank triplet.
                       RANK() hands equal ranks to equal values only, so
                       partitioning on the component rank counts exactly the
                       rows sharing that component's value — including ones
                       past the LIMIT, which is what makes a lone T honest. */
                    COUNT(*) OVER (PARTITION BY r_sats)     AS peers_sats,
                    COUNT(*) OVER (PARTITION BY r_boosts)   AS peers_boosts,
                    COUNT(*) OVER (PARTITION BY r_boosters) AS peers_boosters
             FROM chart)
    SELECT * FROM tied
    ORDER BY rank, guid
    LIMIT ?`;
  const { results } = await env.DB.prepare(sql).bind(ws, we, limit).all();
  const rows = results.map((r) => ({ ...r, tied: r.peers > 1 }));
  /* The second line's query binds one guid per row, so a board past 50 rows
   * (the homepage's 100-row read) would overrun D1's 100 bound parameters;
   * those callers never print the line. */
  if (rows.length && rows.length <= 50) {
    if (kind === "shows") await attachTopEpisodes(env, rows, ws, we);
    else if (kind === "artists") await attachTopSongs(env, rows, ws, we);
  }
  return rows;
}

/** The episode that drove each show's week (Reed's ask, 2026-11-21): within
 *  [ws, we), the show's episode with the most boosters, then sats, then
 *  boosts, the chart's own tiebreak order. Sets `top_ep_guid` and
 *  `top_ep_title` on each row, or leaves them unset for a show whose week was
 *  boosted only at the show level. One query for the whole board; a guid list
 *  of at most 50 (the endpoint's limit cap) plus two bounds stays under D1's
 *  100 bound parameters. A failure costs the line, never the board. */
export async function attachTopEpisodes(env, rows, ws, we) {
  const guids = rows.map((r) => r.guid).filter(Boolean);
  if (!guids.length) return;
  const sql = `
    WITH per AS (
      SELECT b.podcast_guid AS show, b.item_guid AS item,
             ROW_NUMBER() OVER (PARTITION BY b.podcast_guid
                                ORDER BY COUNT(DISTINCT b.booster_pubkey) DESC,
                                         COALESCE(SUM(b.sats),0) DESC, COUNT(DISTINCT b.event_id) DESC, b.item_guid) AS rn
      FROM ${CREDITED} b
      WHERE b.podcast_guid IN (${guids.map(() => "?").join(",")})
        AND b.item_guid IS NOT NULL
        AND b.created_at >= ? AND b.created_at < ?
      GROUP BY b.podcast_guid, b.item_guid
    )
    SELECT per.show, per.item, e.title
    FROM per LEFT JOIN episodes e ON e.item_guid = per.item
    WHERE per.rn = 1`;
  try {
    const { results } = await env.DB.prepare(sql).bind(...guids, ws, we).all();
    const by = new Map(results.map((x) => [x.show, x]));
    for (const r of rows) {
      const hit = by.get(r.guid);
      if (hit && hit.title) { r.top_ep_guid = hit.item; r.top_ep_title = hit.title; }
    }
  } catch (err) {
    console.warn("[week-charts] top episodes failed", err);
  }
}

/** The artist's song of the period (Reed's ask, 2026-11-22): the
 *  attachTopEpisodes rule one tier up, over the artist's music feeds. Sets
 *  the same `top_ep_guid` / `top_ep_title`, which the board prints as
 *  "Top Song:". A failure costs the line, never the board. */
export async function attachTopSongs(env, rows, ws, we) {
  const guids = rows.map((r) => r.guid).filter(Boolean);
  if (!guids.length) return;
  const sql = `
    WITH per AS (
      SELECT pc.publisher_guid AS pub, b.item_guid AS item,
             ROW_NUMBER() OVER (PARTITION BY pc.publisher_guid
                                ORDER BY COUNT(DISTINCT b.booster_pubkey) DESC,
                                         COALESCE(SUM(b.sats),0) DESC, COUNT(DISTINCT b.event_id) DESC, b.item_guid) AS rn
      FROM ${CREDITED} b
      JOIN podcasts pc ON pc.podcast_guid = b.podcast_guid
      WHERE pc.publisher_guid IN (${guids.map(() => "?").join(",")})
        AND ${MUSIC(true)}
        AND b.item_guid IS NOT NULL
        AND b.created_at >= ? AND b.created_at < ?
      GROUP BY pc.publisher_guid, b.item_guid
    )
    SELECT per.pub, per.item, e.title
    FROM per LEFT JOIN episodes e ON e.item_guid = per.item
    WHERE per.rn = 1`;
  try {
    const { results } = await env.DB.prepare(sql).bind(...guids, ws, we).all();
    const by = new Map(results.map((x) => [x.pub, x]));
    for (const r of rows) {
      const hit = by.get(r.guid);
      if (hit && hit.title) { r.top_ep_guid = hit.item; r.top_ep_title = hit.title; }
    }
  } catch (err) {
    console.warn("[week-charts] top songs failed", err);
  }
}

/** The week's bucket number, the SQL `wk` expression's own arithmetic on the
 *  JS side: the Pacific wall clock at `ws`, floored to its Monday. */
export function bucketOf(ws) {
  const local = Number(ws) + pacificOffset(Number(ws));
  return Math.floor((local - MONDAY_EPOCH) / WEEK);
}

/* ══ THE HISTORY COLUMNS ══ (Reed's ask, 2026-12-03; peak dropped and "last
 * week" made "last on chart" on 2026-12-05): for each row of one week's
 * board, WHERE AND WHEN it was last on the chart before this week
 * (`last_rank`, `last_ago` in weeks, 1 being last week) and its WEEKS ON the
 * chart, counted through the week shown and no further, so a past week reads
 * as it stood then.
 *
 * "On the chart" is the board's own Top `size` on the chart rule, every week
 * ranked with the weekly board's exact ladder and corpus. A tie at the cut
 * counts as charted, as RANK() places it. `wks` includes the week shown;
 * `debut` marks its first week ever (New), when `last_*` are null.
 *
 * ⚠️ THE COMPLETED WEEKS ARE CACHED IN KV, THE WEEK SHOWN NEVER IS. Ranking
 * every week since the index began is a full-corpus query (0.2 to 0.35s on
 * D1 in December 2026), and a D1 read per page view has cost a month's
 * budget in a day before (feed-rank.js's chartTable). So `chartRuns` keeps
 * every COMPLETED week's Top `size` per kind in one KV record, keyed by the
 * live week so the Monday rollover starts a new one, and refreshed in the
 * background after RUNS_FRESH_SECS for boosts that land late. The week shown
 * comes from the board's own rows, so a row's position and its history can
 * never disagree. Without a KV binding (tests, a bare preview) it computes per
 * call. Verified against the per-view query it replaced (2026-12-05).
 *
 * ⚠️ THE MONDAY ROLLOVER IS SEEDED, NOT RECOMPUTED. The new live week's key
 * starts empty, and until the first put lands every request misses (the
 * bot's history reads alone are dozens a tick). So a miss builds the record
 * from LAST week's, still in KV, plus the one week that just completed: a
 * one-week query, not the corpus. The seed keeps the old record's `t`, so
 * the hourly full refresh, under its lock, still catches late boosts. A
 * miss with no previous record (a first deploy, a quiet week) computes it
 * all, as before. The Coordinator's review, 2026-12-05. */
const RUNS_VERSION = 1;
const RUNS_FRESH_SECS = 3600;
const RUNS_KV_TTL_SECS = 8 * 86400;
const RUNS_LOCK_SECS = 60;

/** Every completed week's Top `size` for `kind`, before `live` (the live
 *  week's Monday): `{ t, live, guids: { <guid>: [[wk, rank], ...] } }`, each
 *  list in week order. */
async function computeRuns(env, kind, live, size, from = null) {
  const L = KIND_LEVEL[kind]();
  const wk = `(b.created_at + ${pacificOffsetSql("b.created_at")} - ${MONDAY_EPOCH}) / ${WEEK}`;
  const sql = `
    WITH base AS (
      SELECT ${L.key} AS guid,
             ${wk} AS wk,
             COUNT(DISTINCT b.event_id)       AS boost_count,
             COALESCE(SUM(b.sats),0)          AS total_sats,
             COUNT(DISTINCT b.booster_pubkey) AS booster_count
      ${L.from}
      WHERE ${L.where.join(" AND ")}
        AND b.created_at < ?${from == null ? "" : `
        AND b.created_at >= ?`}
      GROUP BY wk, ${L.key}
    ),${ladder("PARTITION BY wk ")}
    SELECT guid, wk, rank FROM chart
    WHERE rank <= ?
    ORDER BY wk, rank, guid`;
  const binds = from == null ? [live, size] : [live, from, size];
  const { results } = await env.DB.prepare(sql).bind(...binds).all();
  const by = new Map();
  for (const r of results || []) {
    if (r.guid == null) continue;
    const g = String(r.guid);
    if (!by.has(g)) by.set(g, []);
    by.get(g).push([Number(r.wk), Number(r.rank)]);
  }
  return { t: Math.floor(Date.now() / 1000), live, guids: Object.fromEntries(by) };
}

async function refreshRuns(env, kv, key, kind, live, size, background) {
  if (background) {
    const lock = `${key}:lock`;
    if (await kv.get(lock).catch(() => null)) return null;
    await kv.put(lock, "1", { expirationTtl: RUNS_LOCK_SECS }).catch(() => {});
  }
  const runs = await computeRuns(env, kind, live, size);
  await kv.put(key, JSON.stringify(runs), { expirationTtl: RUNS_KV_TTL_SECS }).catch((err) => {
    console.warn("[week-charts] runs cache put failed", err);
  });
  return runs;
}

/** The completed weeks' charts for `kind`, from KV when `cache.kv` is bound
 *  (`chartCacheOf` in feed-rank.js makes `cache`). Throws only if the query
 *  itself fails. */
export async function chartRuns(env, kind, live, size = 10, cache = {}) {
  const kv = cache && cache.kv;
  if (!kv) return computeRuns(env, kind, live, size);
  const key = `chart-runs:v${RUNS_VERSION}:${kind}:${size}:${live}`;
  let hit = null;
  try {
    hit = await kv.get(key, { type: "json", cacheTtl: 60 });
  } catch (err) {
    console.warn("[week-charts] runs cache get failed", err);
  }
  if (hit && hit.guids && typeof hit.guids === "object" && Number.isFinite(hit.t)) {
    if (Math.floor(Date.now() / 1000) - hit.t > RUNS_FRESH_SECS) {
      const refresh = refreshRuns(env, kv, key, kind, live, size, true)
        .catch((err) => console.warn("[week-charts] runs refresh failed", err));
      if (cache.waitUntil) cache.waitUntil(refresh); else await refresh;
    }
    return hit;
  }
  const seeded = await seedRuns(env, kv, kind, live, size).catch((err) => {
    console.warn("[week-charts] runs seed failed", err);
    return null;
  });
  if (seeded) return seeded;
  return refreshRuns(env, kv, key, kind, live, size, false);
}

/** The rollover's record: last week's (`live`'s previous Monday) plus the
 *  week that just completed, put under this week's key with the old `t`.
 *  null when there is no usable previous record. */
async function seedRuns(env, kv, kind, live, size) {
  const prevLive = prevWeek(live);
  const prev = await kv.get(`chart-runs:v${RUNS_VERSION}:${kind}:${size}:${prevLive}`, { type: "json" });
  if (!prev || !prev.guids || typeof prev.guids !== "object" || !Number.isFinite(prev.t)) return null;
  const week = await computeRuns(env, kind, live, size, prevLive);
  const guids = {};
  for (const [g, list] of Object.entries(prev.guids)) guids[g] = list.slice();
  for (const [g, list] of Object.entries(week.guids)) (guids[g] || (guids[g] = [])).push(...list);
  const runs = { t: prev.t, live, guids };
  const key = `chart-runs:v${RUNS_VERSION}:${kind}:${size}:${live}`;
  await kv.put(key, JSON.stringify(runs), { expirationTtl: RUNS_KV_TTL_SECS }).catch((err) => {
    console.warn("[week-charts] runs cache put failed", err);
  });
  return runs;
}

/** The history for `rows` (one week's board, the week starting `ws`), from
 *  `runs` (chartRuns) for the weeks before it and from each row's own rank
 *  for the week itself. A Map of guid → { last_rank, last_ago, wks, debut };
 *  a row never on the chart through this week is absent. */
export function chartHistory(runs, ws, rows, size = 10) {
  const cur = bucketOf(ws);
  const guids = (runs && runs.guids) || {};
  const out = new Map();
  for (const r of rows) {
    if (r.guid == null || out.has(r.guid)) continue;
    const g = String(r.guid);
    const past = Object.prototype.hasOwnProperty.call(guids, g) ? guids[g] : [];
    const weeks = past.filter(([w]) => w < cur);
    if (Number(r.rank) <= size) weeks.push([cur, Number(r.rank)]);
    if (!weeks.length) continue;
    const before = weeks.filter(([w]) => w < cur);
    const last = before.length ? before[before.length - 1] : null;
    out.set(r.guid, {
      last_rank: last ? last[1] : null,
      last_ago: last ? cur - last[0] : null,
      wks: weeks.length,
      debut: weeks[0][0] === cur,
    });
  }
  return out;
}

/** The members companion: who has finished #1 on the weekly 40 HPW board the
 *  most completed weeks. NOT the chart ladder — the 40 HPW board ranks by
 *  HOURS, so its #1 is the hours leader, and this restates the hours
 *  endpoint's own corpus rules: dedupe (booster, episode) inside the week,
 *  episodes with a usable duration only, publisher keys excluded. A week
 *  whose hours lead is shared credits every holder, the content boards'
 *  reading. */
export async function hpwWeeksAtNumberOne(env, before, limit = 10) {
  const holes = PUBLISHERS.map(() => "?").join(",");
  const wk = `(b.created_at + ${pacificOffsetSql("b.created_at")} - ${MONDAY_EPOCH}) / ${WEEK}`;
  const sql = `
    WITH d AS (
      SELECT DISTINCT b.booster_pubkey AS pk, b.item_guid AS ig, ${wk} AS wk
      FROM boosts b
      WHERE b.item_guid IS NOT NULL
        AND b.booster_pubkey NOT IN (${holes})
        AND b.created_at < ?
    ),
    w AS (
      SELECT d.pk, d.wk, SUM(e.duration) AS secs
      FROM d
      JOIN episodes e ON e.item_guid = d.ig
      WHERE e.duration IS NOT NULL AND e.duration > 0
      GROUP BY d.pk, d.wk
    ),
    r AS (SELECT w.*, RANK() OVER (PARTITION BY wk ORDER BY secs DESC) AS rank FROM w),
    counts AS (
      SELECT pk, COUNT(*) AS weeks, MAX(wk) AS last_wk
      FROM r WHERE rank = 1
      GROUP BY pk
    )
    SELECT c.pk, c.weeks, c.last_wk,
           p.display_name AS dname, p.name AS name, p.picture AS pic,
           (SELECT b2.booster_npub FROM boosts b2
             WHERE b2.booster_pubkey = c.pk AND b2.booster_npub IS NOT NULL
             LIMIT 1) AS npub
    FROM counts c
    LEFT JOIN profiles p ON p.pubkey = c.pk
    ORDER BY c.weeks DESC, c.last_wk DESC, c.pk
    LIMIT ?`;
  const { results } = await env.DB.prepare(sql).bind(...PUBLISHERS, before, limit).all();
  return results.map((r) => ({
    pk: r.pk,
    npub: r.npub || null,
    name: r.dname || r.name || null,
    pic: r.pic || null,
    weeks: r.weeks,
    last_week_start: weekStartOfBucket(r.last_wk),
  }));
}

// GET / — THE DISCOVERY HOMEPAGE, its fact rails rendered at the edge.
//
// Since 2026-10-17 (Reed's call, the Rotten Tomatoes model): the front door
// is a page of rails. Since 2026-11-29 it opens on three slots, podcasts,
// songs and artists, each last week's final chart until Tuesday 08:00
// Eastern and this week's after, then the #40HPW week, then the personal
// rails. The feed experience that was `/` is `/charts` now
// (functions/_shared/charts-page.js) and every hash it had forwards there.
//
// ⚠️ THE PAGE IS STILL index.html. This Function does not build a homepage;
// it fetches the static file through env.ASSETS and drops each rail's rows
// into that rail's marker pair. The rails' words, their order, the locked
// cards and the scripts are all in the file and are edited there.
//
// ⚠️ EVERY RAIL IS A FAST PATH, NOT A DEPENDENCY. The rails run together and
// each failure — a query, a missing marker — leaves that rail's placeholder in
// place, which assets/js/discover.js fetches and paints with the same tile
// module. The page is never an error, and no rail waits on another.
//
// ⚠️ THE TILE IS TWO-SIDED (assets/js/rail-tile.js): the edge renders it, and
// a rail the browser rebuilds is byte-identical by construction.
//
// THE FEATURED CAROUSEL (Reed's call, 2026-10-19) sits above the rails: one
// slide per generic rail, the rail's FIRST PLACE, in the page's rail order.
// Each rail hands back its first row beside its HTML, so the hero costs no
// chart query; the one thing it adds is a description per slide (the one
// column the rails do not carry), looked up by primary key and allowed to
// fail quietly. The slide is assets/js/hero.js, two-sided like the tile. A
// rail with no rows has no slide, and with no slides at all the marker is
// left for the browser, like a rail's placeholder.
//
// THE WINDOW RAILS (2026-10-22, Reed's ask: "let people scroll and scroll"):
// after the Because rails the page runs the year's, the month's and the
// week's chart for episodes, songs, albums and shows, ten tiles each, every
// one the ranked endpoint's own query with the arguments the link beside it
// opens. Of these only the two year rails lead a hero slide: the same show
// or episode tops a week, a month and a year more often than not, and the
// carousel was nine slides already.
//
// THE LANGUAGE RAILS (2026-10-22, Reed's ask): the year's top podcasts in
// each of the three largest non-English languages, one rail per language,
// under Podcasters Recommend. Which three is the index's answer, not a
// list: the podcast side's languages by boosts, English and the untagged
// bucket skipped, each kept only if its year chart has LANG_MIN_ROWS rows
// (Reed's floor, five: Italian's three-tile rail came off the same day it
// went up). Measured 2026-10-22: German (10) and Spanish (7) qualify; Italian
// (3), French (4) and Dutch (3) do not, so the third slot is empty until a
// language grows into it. The three sections
// are slots, `lang-1` to `lang-3`, whose marker pair wraps the HEADING too,
// since the heading names the language; a slot with no language renders
// empty and discover.css hides an empty rail.
//
// WHAT IT COSTS. The weekly charts are the same windowed queries
// /api/v1/charts answers; the month, year and #40HPW rails are the ranked
// endpoints' own functions with the same arguments the links beside each
// rail open; the response is cached 120s at the edge (the collector's tick),
// so this is a handful of queries per colo per two minutes, not per visitor.
import { weekBoard } from "./api/v1/charts/[[path]].js";
import { weeklyChart } from "./_shared/week-charts.js";
import { pacificWeekStart, prevWeek, weekDateString } from "../assets/js/pacific-week.js";
import { readParams as podcastParams, globalPodcasts } from "./api/v1/podcasts.js";
import { readParams as episodeParams, globalEpisodes, episodeRecord } from "./api/v1/episodes.js";
import { mostFavoritedRows } from "./_shared/most-favorited.js";
import { hoursBoard } from "./api/v1/members/hours.js";
import { railListHtml, tileHtml, showTile, albumTile, episodeTile, langRailHtml, weekRailHtml, weekRailMode, WEEK_RAILS, hpwRailHtml } from "../assets/js/rail-tile.js";
import { languageName } from "../assets/js/lang-name.js";
import { showPageHref } from "../assets/js/show-link.js";
import { heroHtml, showSlide, episodeSlide, memberSlide, weekSlide, EYEBROWS } from "../assets/js/hero.js";
import { headOf, assetGet } from "./_shared/head.js";
import { PUBLISHERS } from "./api/v1/_common.js";
import { CREDITED } from "./_shared/credited.js";
import { PAGE_HEADERS, withPageHeaders } from "./_shared/page-headers.js";
import { playlistChart } from "./_shared/playlist-chart.js";
import { playlistRailHtml } from "../assets/js/playlist-row.js";

const TILES = 10;

/* ── The rails, keyed by the marker in index.html ───────────────────────── */

async function rankedPodcasts(env, query) {
  const u = new URL("https://ob.invalid/api/v1/podcasts?" + query);
  const p = podcastParams(u);
  if (p.error) throw new Error(p.error);
  const { podcasts } = await globalPodcasts(env, p);
  return podcasts || [];
}
async function rankedEpisodes(env, query) {
  const u = new URL("https://ob.invalid/api/v1/episodes?" + query);
  const p = episodeParams(u);
  if (p.error) throw new Error(p.error);
  const res = await globalEpisodes(env, p);
  return res?.episodes || res?.items || [];
}

/** A rail's answer: its HTML and, for the hero, its first row as a slide
 *  spec (null when the rail is empty). */
const rail = (html, lead) => ({ html, lead: lead || null });

/* NEW AND NOTEWORTHY, one rail per side of the medium split (2026-10-30).
   No line under a tile (Reed's call, 2026-10-30): the debut date is the
   rail's premise rather than news about one tile, and the heading names the
   medium, so no badge either. */
async function newRail(env, key, side) {
  const rows = await newShowsRows(env, TILES, side);
  const glyph = side === "music" ? "🎵" : "🎙";
  return rail(railListHtml(rows.map((r, i) => tileHtml({
    rank: i + 1, href: showPageHref(r.guid), title: r.title,
    img: r.image, art2: r.artwork, thumb: { kind: "podcast", id: r.guid }, glyph,
  })), { empty: side === "music" ? "No album had its first boost in the last 90 days." : "No podcast had its first boost in the last 90 days." }),
    rows[0] && showSlide(key, rows[0], { medium: side, line: whyNew(rows[0]) }));
}

/* ── The three discovery rails' rows, shared with /discover/<key>, which
   lists them in full (2026-10-20, Reed's ask: ten tiles is the homepage's
   shape; the whole list is a page). Each takes the row count. ── */

/** NEW AND NOTEWORTHY: one side of the medium split per rail since
 *  2026-10-30 (Reed's call: two rails, Podcasts and Music, rather than one
 *  mixed rail wearing badges); `side` is 'podcast' (everything not music,
 *  the partition rule) or 'music'.
 *
 *  A DEBUT is a show whose FIRST boost landed in the last 90 days, with two
 *  or more distinct boosters. On the podcast side a COMEBACK counts too
 *  (Reed's call, 2026-10-30, after the debut rule alone held five tiles): a
 *  show boosted in the last 90 days whose previous boost was six months or
 *  more before the first of those, one booster enough since the show already
 *  has a history, the relay-bot publisher keys not counted as boosters. A
 *  podcast with no new episode in six months is left out, the
 *  recommendations' rule. OB-back measured it on the collector the same day:
 *  5 debuts, 25 comebacks at one booster, 21 tiles once the dormant are out;
 *  music stays debuts only (13), its "comebacks" being one listener browsing
 *  an old catalogue. Each row says which it is in `kind`, ordered by
 *  boosters then sats inside the window (a debut's whole history is the
 *  window). */
export const COMEBACK_GAP_S = 180 * 86400;
export async function newShowsRows(env, limit, side) {
  const now = Math.floor(Date.now() / 1000);
  const since = now - 90 * 86400;
  /* publisher, language, episode_count, latest_ts and track_count are read
   * by /api/v1/discover/new-music only (the app's Discover tab, 2026-12-24),
   * which answers in /api/v1/podcasts's record; the rails ignore them. */
  const cols = `p.podcast_guid AS guid, p.title, p.image, p.artwork, p.author, p.medium, p.feed_url AS feed,
            p.total_sats, p.booster_count, p.boost_count, p.first_boost_ts,
            p.publisher_guid AS publisher, p.language, p.episode_count, p.latest_ts, p.track_count`;
  if (side === "music") {
    const { results } = await env.DB.prepare(
      `SELECT ${cols}, 'debut' AS kind, p.first_boost_ts AS since_ts, NULL AS prev_ts
         FROM podcasts p
        WHERE p.first_boost_ts >= ? AND p.booster_count >= 2 AND COALESCE(p.title, '') <> '' AND p.medium = 'music'
        ORDER BY p.booster_count DESC, p.total_sats DESC, p.first_boost_ts DESC LIMIT ?`
    ).bind(since, limit).all();
    return results || [];
  }
  const bots = PUBLISHERS.map((k) => `'${k}'`).join(",");
  const podcast = `COALESCE(p.title, '') <> '' AND COALESCE(p.medium, 'podcast') <> 'music'
          AND (p.newest_item_ts IS NULL OR p.newest_item_ts >= ?4)`;
  /* The window is counted through the credits (a show whose week was a run of
   * songs played on it is active that week); the look-back for its previous
   * boost stays on `boosts`, since a correlated lookup into the credited
   * UNION ALL cannot use idx_boosts_podcast and would read every boost. */
  const { results } = await env.DB.prepare(
    `WITH w AS (
       SELECT podcast_guid AS guid, MIN(created_at) AS first_in, COALESCE(SUM(sats), 0) AS sats_w,
              COUNT(DISTINCT CASE WHEN booster_pubkey NOT IN (${bots}) THEN booster_pubkey END) AS boosters_w
         FROM ${CREDITED} cb WHERE created_at >= ?1 AND podcast_guid IS NOT NULL GROUP BY podcast_guid
     ), back AS (
       SELECT w.*, (SELECT MAX(b.created_at) FROM boosts b WHERE b.podcast_guid = w.guid AND b.created_at < w.first_in) AS prev_ts FROM w
     )
     SELECT ${cols}, 'debut' AS kind, p.first_boost_ts AS since_ts, NULL AS prev_ts,
            p.booster_count AS boosters_w, p.total_sats AS sats_w
       FROM podcasts p
      WHERE p.first_boost_ts >= ?1 AND p.booster_count >= 2 AND ${podcast}
     UNION ALL
     SELECT ${cols}, 'comeback' AS kind, back.first_in AS since_ts, back.prev_ts,
            back.boosters_w, back.sats_w
       FROM back JOIN podcasts p ON p.podcast_guid = back.guid
      WHERE back.prev_ts IS NOT NULL AND back.prev_ts <= back.first_in - ?2 AND back.boosters_w >= 1
        AND COALESCE(p.first_boost_ts, 0) < ?1 AND ${podcast}
     ORDER BY boosters_w DESC, sats_w DESC, since_ts DESC LIMIT ?3`
  ).bind(since, COMEBACK_GAP_S, limit, now - 183 * 86400).all();
  return results || [];
}
const shortDate = (ts) => new Date(ts * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
export const firstBoost = (r) => "First boost " + shortDate(r.first_boost_ts);
/** Why a show is on New and Noteworthy, in one line: the debut's first boost
 *  and its boosters, or the comeback's return and the silence before it. */
export function whyNew(r) {
  if (r.kind === "comeback") {
    const months = Math.floor((r.since_ts - r.prev_ts) / (30.44 * 86400));
    return `Boosted again ${shortDate(r.since_ts)} after ${months} months without a boost`;
  }
  return `${firstBoost(r)} · ${r.booster_count} boosters since`;
}

/** MOVERS: this week's Shows chart against last week's, to 100 places:
 *  climbers by places climbed, then this week's debuts in chart order.
 *  Answers the picks and last week's places. */
/* MOVERS compares the LAST 7 DAYS against the 7 days before them (Reed's
   call, 2026-11-23), not the Pacific week against the last one: on a Monday
   morning the week's chart has nothing to move. */
const DAY = 86400;
export async function moversRows(env, limit) {
  const t = Math.floor(Date.now() / 1000);
  const [now, before] = await Promise.all([
    weeklyChart(env, "shows", t - 7 * DAY, t, 100),
    weeklyChart(env, "shows", t - 14 * DAY, t - 7 * DAY, 100),
  ]);
  const was = new Map(before.map((r) => [r.guid, r.rank]));
  const climbers = now.filter((r) => was.has(r.guid) && was.get(r.guid) > r.rank)
    .map((r) => ({ r, climb: was.get(r.guid) - r.rank }))
    .sort((a, b) => b.climb - a.climb || a.r.rank - b.r.rank);
  const debuts = now.filter((r) => !was.has(r.guid)).map((r) => ({ r, climb: null }));
  return { picks: [...climbers, ...debuts].slice(0, limit), was };
}

/** PODCASTERS RECOMMEND: podroll targets by how many shows list them. An
 *  unindexed target (`linked` 0) has no page and no figures. */
export async function podrollRows(env, limit) {
  const { results } = await env.DB.prepare(
    `SELECT r.target_guid AS guid, MAX(r.target_title) AS title, MAX(r.target_image) AS image,
            MAX(r.target_artwork) AS artwork, MAX(r.target_linked) AS linked, MAX(r.target_medium) AS medium,
            COUNT(DISTINCT r.source_guid) AS n,
            MAX(p.total_sats) AS total_sats, MAX(p.booster_count) AS booster_count, MAX(p.boost_count) AS boost_count,
            MAX(p.feed_url) AS feed
       FROM podroll r LEFT JOIN podcasts p ON p.podcast_guid = r.target_guid
      WHERE r.target_guid IS NOT NULL AND COALESCE(r.target_title, '') <> ''
      GROUP BY r.target_guid
      ORDER BY n DESC, title ASC LIMIT ?`
  ).bind(limit).all();
  return results || [];
}
export const onN = (r) => `On ${r.n} podroll${Number(r.n) === 1 ? "" : "s"}`;

/* ── The window rails: one chart, one window, ten tiles, no slide ──────── */
export const WINDOWS = { "1w": "this week", "1m": "this month", "1y": "this year" };
const WINDOW_KINDS = {
  episodes: { side: "not_medium=music", fetch: rankedEpisodes, tile: (r, i) => episodeTile(r, i, "🎙"), noun: "episodes" },
  songs:    { side: "medium=music",     fetch: rankedEpisodes, tile: (r, i) => episodeTile(r, i, "🎵"), noun: "songs" },
  albums:   { side: "medium=music",     fetch: rankedPodcasts, tile: albumTile, noun: "albums" },
  shows:    { side: "not_medium=music", fetch: rankedPodcasts, tile: showTile, noun: "shows" },
};
async function windowRail(env, kind, range) {
  const k = WINDOW_KINDS[kind];
  const rows = await k.fetch(env, `${k.side}&sort=chart&range=${range}&limit=${TILES}`);
  return rail(railListHtml(rows.map(k.tile), { empty: `No ${k.noun} boosted ${WINDOWS[range]}.` }), null);
}

/* ── The language rails ──────────────────────────────────────────────────── */
export const LANG_RAILS = 3;
export const LANG_MIN_ROWS = 5;
const LANG_CANDIDATES = 8;

/** The podcast side's non-English languages by boosts, largest first, the
 *  untagged bucket out: the same aggregate /api/v1/languages answers. */
export async function languageCandidates(env, limit = LANG_CANDIDATES) {
  const { results } = await env.DB.prepare(
    `SELECT language AS lang, COALESCE(SUM(boost_count), 0) AS boosts, COUNT(*) AS shows
       FROM podcasts
      WHERE COALESCE(medium, 'podcast') <> 'music' AND language IS NOT NULL AND language <> 'en'
      GROUP BY language ORDER BY boosts DESC, shows DESC, lang LIMIT ?`
  ).bind(limit).all();
  return (results || []).map((r) => r.lang);
}

/** The rails: the first LANG_RAILS candidates whose year chart has at least
 *  LANG_MIN_ROWS rows, each `{ lang, rows }`. One query per candidate, read
 *  in order and stopped at the third that qualifies. */
export async function languageRails(env) {
  const out = [];
  for (const lang of await languageCandidates(env)) {
    if (out.length >= LANG_RAILS) break;
    const rows = await rankedPodcasts(env, `not_medium=music&sort=chart&range=1y&limit=${TILES}&lang=${encodeURIComponent(lang)}`);
    if (rows.length >= LANG_MIN_ROWS) out.push({ lang, rows });
  }
  return out;
}

/* The three slots share one answer per request: `ctx` is the per-request
   memo onRequestGet hands every rail (tests may pass none). */
async function langRail(env, ctx, n) {
  ctx = ctx || {};
  ctx.langRails ??= languageRails(env);
  const one = (await ctx.langRails)[n - 1];
  if (!one) return rail("", null);
  const lead = n === 1 && one.rows[0]
    ? showSlide(`lang-${n}`, one.rows[0], { medium: "podcast", eyebrow: `#1 ${languageName(one.lang)} Podcast This Year` })
    : null;
  return rail(langRailHtml(n, one.lang, one.rows), lead);
}

/* ── THE HEAD OF THE PAGE: three slots, each this week's board or last
   week's final one (Reed's call, 2026-11-29; the rule is weekRailMode in
   rail-tile.js: last week's until Tuesday 08:00 Eastern, this week's
   after, for all three at once). One board query either way. The podcast
   and song slots lead a hero slide in either mode, the artist slot none.
   `ctx.now` is the tests' clock for the mode; the week itself is the real
   clock's, as weekBoard's is. ──── */
export async function weekRail(env, key, ctx) {
  const { kind } = WEEK_RAILS[key];
  const real = Math.floor(Date.now() / 1000);
  const mode = weekRailMode(ctx?.now ?? real);
  const b = (await weekBoard(env, mode === "chart"
    ? { kind, limit: TILES }
    : { kind, week: weekDateString(prevWeek(pacificWeekStart(real))), limit: TILES })).body;
  return rail(weekRailHtml(key, mode, b.rows, b.week_start), b.rows[0] && weekSlide(key, mode, b.rows[0]));
}

export const RAILS = {
  /* THE HEAD: this week's chart from Tuesday once it fills a rail, last
     week's final chart until then (Reed's call, 2026-11-29; from
     2026-11-23 the last 7 days' podcasts and songs sat above all three). */
  "chart-shows":   (env, ctx) => weekRail(env, "chart-shows", ctx),
  "chart-songs":   (env, ctx) => weekRail(env, "chart-songs", ctx),
  "chart-artists": (env, ctx) => weekRail(env, "chart-artists", ctx),
  "albums-month": async (env) => {
    const rows = await rankedPodcasts(env, `medium=music&sort=chart&range=1m&limit=${TILES}`);
    return rail(railListHtml(rows.map(albumTile), { empty: "No albums boosted yet this month." }),
      rows[0] && showSlide("albums-month", rows[0], { medium: "music" }));
  },
  /* The #40HPW week as a rail of faces, not the board: Reed's call,
     2026-10-17, every rail the same shape. Gold past the goal. Since
     2026-11-29 it keeps the head slots' clock: last week's final board
     until Tuesday 08:00 Eastern (hpwRailHtml in rail-tile.js). */
  "hpw-week": async (env, ctx) => {
    const real = Math.floor(Date.now() / 1000);
    const final = weekRailMode(ctx?.now ?? real) === "final";
    const { body } = await hoursBoard(env, final
      ? { range: "week", week: weekDateString(prevWeek(pacificWeekStart(real))), limit: TILES }
      : { range: "week", limit: TILES });
    const top = body.members[0];
    return rail(hpwRailHtml(final ? "final" : "chart", body.members, body.goal_hours, body.week_start),
      top && memberSlide("hpw-week", top, body.goal_hours, final ? { eyebrow: EYEBROWS["hpw-final"], when: "last week" } : {}));
  },
  "episodes-year": async (env) => {
    const rows = await rankedEpisodes(env, `not_medium=music&sort=chart&range=1y&limit=${TILES}`);
    return rail(railListHtml(rows.map((r, i) => episodeTile(r, i, "🎙")), { empty: "No episodes boosted this year." }),
      rows[0] && episodeSlide("episodes-year", rows[0]));
  },
  "songs-year": async (env) => {
    const rows = await rankedEpisodes(env, `medium=music&sort=chart&range=1y&limit=${TILES}`);
    return rail(railListHtml(rows.map((r, i) => episodeTile(r, i, "🎵")), { empty: "No songs boosted this year." }),
      rows[0] && episodeSlide("songs-year", rows[0]));
  },
  /* The rest of the window rails: no hero slide (see the header). */
  "episodes-week":  (env) => windowRail(env, "episodes", "1w"),
  "episodes-month": (env) => windowRail(env, "episodes", "1m"),
  "songs-month":    (env) => windowRail(env, "songs", "1m"),
  "albums-week":    (env) => windowRail(env, "albums", "1w"),
  "albums-year":    (env) => windowRail(env, "albums", "1y"),
  "shows-month":    (env) => windowRail(env, "shows", "1m"),
  "shows-year":     (env) => windowRail(env, "shows", "1y"),
  /* The three language slots. The first carries the hero slide. */
  "lang-1": (env, ctx) => langRail(env, ctx, 1),
  "lang-2": (env, ctx) => langRail(env, ctx, 2),
  "lang-3": (env, ctx) => langRail(env, ctx, 3),
  /* NEW AND NOTEWORTHY: shows whose FIRST boost ever landed in the last 90
     days, two or more distinct boosters, by boosters then sats. The all-time
     charts bury a debut; this is the Billboard instrument. 90 days and the
     floor are the collector's measurement (2026-10-17: 41 debuts in 30 days,
     3 of them with three boosters; 21 in 90 days with two). */
  "new-shows": (env) => newRail(env, "new-shows", "podcast"),
  "new-music": (env) => newRail(env, "new-music", "music"),
  /* MOST FAVORITED SONGS (Reed, 2026-12-24): the songs on the most members'
     PC 2.0 favorites lists, counting only members who have boosted, two
     lists at least (functions/_shared/most-favorited.js has the rule). No
     line under a tile and no hero slide, as New and Noteworthy. */
  "most-favorited": async (env) => {
    const rows = (await mostFavoritedRows(env, TILES)).map(episodeRecord);
    return rail(railListHtml(rows.map((r, i) => episodeTile(r, i, "🎵")),
      { empty: "No song is on two members' favorites lists yet." }), null);
  },
  /* DISCOVER PLAYLISTS (Reed, 2026-12-18; docs/playlists.md): the playlists
     we list in the Playlists chart's own order, Chart rank over all time, the
     Music charts' opening view (round two, 2026-12-19: "treat each playlist
     as an album"), each tile saying how many songs it holds. Its marker wraps
     the heading: no playlists, an empty <section>, hidden. No hero slide: a
     playlist is not a chart place on the homepage. */
  "playlists": async (env) => {
    const out = await playlistChart({ env }, { range: "all", sort: "chart", limit: TILES });
    return rail(playlistRailHtml(out.rows, TILES), null);
  },
  /* MOVERS: the biggest climbs on this week's Shows chart against last
     week's, then this week's debuts in chart order. Both weeks are the
     same query /api/v1/charts answers, read to 100 places. */
  "movers": async (env) => {
    const { picks, was } = await moversRows(env, TILES);
    const top = picks[0];
    return rail(railListHtml(picks.map(({ r, climb }) => tileHtml({
      rank: r.rank, tied: !!r.tied, href: showPageHref(r.guid), title: r.title,
      sub: climb != null ? `▲ ${climb} · now #${r.rank}` : "New entry",
      subTitle: climb != null ? "Places climbed since the 7 days before, and its place now" : "Not in the top 100 of the 7 days before",
      img: r.image, art2: r.artwork, thumb: { kind: "podcast", id: r.guid }, glyph: "🎙",
    })), { empty: "Nothing has moved in the last week." }),
      top && showSlide("movers", top.r, {
        medium: "podcast",
        eyebrow: top.climb != null ? EYEBROWS.movers : "New in the Top 100 of the Last Week",
        line: top.climb != null
          ? `Up ${top.climb} place${top.climb === 1 ? "" : "s"} to #${top.r.rank} in the last week`
          : `#${top.r.rank} in the last week, not in the top 100 of the 7 days before`,
      }));
  },
  /* PODCASTERS RECOMMEND: the shows most often listed on other shows'
     podrolls, the one editorial signal publishers wrote themselves. A
     target the index has no page for is a figure, not a link. */
  "podroll": async (env) => {
    const rows = await podrollRows(env, TILES);
    return rail(railListHtml(rows.map((r, i) => tileHtml({
      rank: i + 1, href: Number(r.linked) ? showPageHref(r.guid) : null, title: r.title,
      sub: onN(r),
      subTitle: "How many shows list it on their podroll",
      img: r.image, art2: r.artwork, thumb: Number(r.linked) ? { kind: "podcast", id: r.guid } : null, glyph: (r.medium === "music" ? "🎵" : "🎙"), medium: r.medium,
    })), { empty: "No podroll in the index yet." }),
      rows[0] && showSlide("podroll", rows[0], {
        href: Number(rows[0].linked) ? showPageHref(rows[0].guid) : null,
        line: `${onN(rows[0])}, more than any other show in the index`,
      }));
  },
};

/* ── The hero ────────────────────────────────────────────────────────────── */

/** A description cut for a slide: tags off, entities decoded, whitespace
 *  collapsed, clipped at a word boundary. The podcasts column is stored
 *  stripped; an episode's shownotes are not, and a publisher's bio and a
 *  member's about field can be anything. */
export function blurb(text, max = 220) {
  let t = String(text ?? '').replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#0*39;|&apos;/g, "'")
    .replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.lastIndexOf(' ', max);
  return t.slice(0, cut > max * 0.6 ? cut : max).replace(/[\s,;:.]+$/, '') + '…';
}

/* The one lookup a slide adds: the subject's description by primary key.
   A show slide also picks up the feed URL, which the weekly chart's rows
   do not carry and the boost pill prefers. Any failure leaves the slide as
   it was. */
const DESCRIBE = {
  show:    (env, s) => env.DB.prepare(`SELECT description AS d, feed_url AS feed FROM podcasts WHERE podcast_guid = ?`).bind(s.guid || '').first(),
  album:   (env, s) => DESCRIBE.show(env, s),
  episode: (env, s) => env.DB.prepare(`SELECT description AS d FROM episodes WHERE item_guid = ?`).bind(s.guid || '').first(),
  song:    (env, s) => DESCRIBE.episode(env, s),
  artist:  (env, s) => env.DB.prepare(`SELECT description AS d FROM publishers WHERE publisher_guid = ?`).bind(s.guid || '').first(),
  member:  (env, s) => env.DB.prepare(`SELECT about AS d FROM profiles WHERE pubkey = ?`).bind(s.pk || '').first(),
};

/** The slides in `order` (the page's rail order), each described. */
export async function buildHero(env, leads, order) {
  const slides = order.map((k) => leads[k]).filter(Boolean);
  await Promise.all(slides.map(async (s) => {
    try {
      const row = await DESCRIBE[s.kind]?.(env, s);
      if (!row) return;
      const d = blurb(row.d);
      if (d) s.desc = d;
      if (row.feed && s.boost && !s.boost.feed) s.boost.feed = row.feed;
    } catch (e) { console.warn(`[home] slide ${s.key} not described`, e?.message); }
  }));
  return slides;
}

/** The page's rail order, read off the shell so the slides follow the
 *  sections as Reed placed them, personal rails skipped. */
export function railOrder(html) {
  return [...html.matchAll(/<section[^>]*data-rail="([a-z0-9-]+)"(?![^>]*data-rail-personal)/g)].map((m) => m[1]);
}

export function injectHero(html, block) {
  const open = "<!--OB:HERO-->", close = "<!--/OB:HERO-->";
  const start = html.indexOf(open), end = html.indexOf(close);
  if (start === -1 || end === -1 || end < start) throw new Error("hero marker not found");
  return html.slice(0, start) + block + html.slice(end + close.length);
}

/* ── The injection ───────────────────────────────────────────────────────── */

export function injectRail(html, key, block) {
  const open = `<!--OB:RAIL:${key}-->`;
  const close = `<!--/OB:RAIL:${key}-->`;
  const start = html.indexOf(open);
  const end = html.indexOf(close);
  if (start === -1 || end === -1 || end < start) throw new Error(`marker ${key} not found`);
  return html.slice(0, start) + block + html.slice(end + close.length);
}

/* ⚠️ ASK THE ASSET SERVER FOR `/`, NEVER FOR `/index.html`, AND NEVER RETURN
 * A REDIRECT FROM IT. Pages 308-redirects `/index.html` to `/`, and `/` is
 * this Function: the loop shipped once as ERR_TOO_MANY_REDIRECTS on the front
 * door. `env.ASSETS.fetch` resolves `/` to the file with a 200 and bypasses
 * Functions routing, and the guard below is the belt to that brace. */
/* ── THE RENDERED-PAGE CACHE (2026-12-18) ──────────────────────────────────
 *
 * ⚠️ ONE RENDER PER TICK, WHOEVER ASKS. The page is the same for every visitor
 * (the facts; the personal rails are painted in the browser), so the whole
 * rendered HTML is kept in KV and a request reads it there. Before this, the
 * zone cache held "/" per data center and keyed on the query string, so every
 * shared link Facebook's crawler fetched (`?fbclid=…`, a new string each
 * time) and every data center's first visitor after two minutes re-ran every
 * rail's windowed queries: D1 reads tripled between 2026-12-15 and 12-17
 * (OB-back's measurement, 0.43B to about 1.3B rows a day; 1,100 of 1,540
 * homepage hits on 12-17 were facebookexternalhit). Don't block that crawler;
 * it is what draws the link previews.
 *
 * THE KEY IS THE SHELL'S STAMP, never the request's query: nothing on the page
 * reads the query string, and a deploy changes the stamp, so a copy can never
 * outlive the assets it names. THE CHART CACHE'S FRESHNESS RULES (feed-rank.js):
 * two minutes, the collector's tick; a stale copy is served as is and refreshed
 * behind it with a 60-second lock; only a cold key waits on a render.
 * ⚠️ ONLY A WHOLE RENDER IS KEPT. A rail or the hero that failed leaves its
 * placeholder for the browser; that page is served but never stored, so one
 * bad query never sticks for a tick. */
const HOME_TTL_SECS = 120;
const HOME_KV_TTL_SECS = 3600;
const HOME_LOCK_SECS = 60;

export function homeCacheKey(shellHtml) {
  const m = /\?v=(ob-v\d+)/.exec(shellHtml || "");
  return m ? `home:html:${m[1]}` : null;
}

/** The rails and the hero dropped into the shell; `complete` is false when any part failed. */
export async function renderHome(env, shellHtml) {
  let html = shellHtml;
  let complete = true;
  const keys = Object.keys(RAILS);
  const ctx = {}; // the per-request memo the language slots share
  const settled = await Promise.allSettled(keys.map((k) => RAILS[k](env, ctx)));
  const leads = {};
  settled.forEach((s, i) => {
    if (s.status !== "fulfilled") { complete = false; console.warn(`[home] rail ${keys[i]} not rendered`, s.reason); return; }
    const v = typeof s.value === "string" ? { html: s.value, lead: null } : s.value;
    try { html = injectRail(html, keys[i], v.html); leads[keys[i]] = v.lead; }
    catch (err) { complete = false; console.warn(`[home] rail ${keys[i]} not injected`, err); }
  });

  // The hero, from the rails' first rows; nothing rendered leaves the marker.
  try {
    const slides = await buildHero(env, leads, railOrder(html));
    if (slides.length) html = injectHero(html, heroHtml(slides));
  } catch (err) { complete = false; console.warn("[home] hero not rendered", err); }
  return { html, complete };
}

function homeKvOf(env) {
  const kv = env?.CHART_KV || env?.SIGN_RATELIMIT || null;
  return kv && typeof kv.getWithMetadata === "function" && typeof kv.put === "function" ? kv : null;
}

async function renderAndKeep(env, kv, key, shellHtml) {
  const r = await renderHome(env, shellHtml);
  if (kv && key && r.complete) {
    await kv.put(key, r.html, { expirationTtl: HOME_KV_TTL_SECS, metadata: { t: Math.floor(Date.now() / 1000) } })
      .catch((err) => console.warn("[home] page cache put failed", err));
  }
  return r.html;
}

async function refreshInBackground(env, kv, key, shellHtml) {
  const lock = `${key}:lock`;
  if (await kv.get(lock).catch(() => null)) return;
  await kv.put(lock, "1", { expirationTtl: HOME_LOCK_SECS }).catch(() => {});
  await renderAndKeep(env, kv, key, shellHtml);
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const shell = await env.ASSETS.fetch(assetGet(request, "/"));

  if (shell.status >= 300 && shell.status < 400) {
    console.error("[home] asset server redirected / to", shell.headers.get("location"));
    return new Response("The homepage is temporarily unavailable.", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
  if (!shell.ok) return withPageHeaders(shell);

  const shellHtml = await shell.text();
  const kv = homeKvOf(env);
  const key = kv ? homeCacheKey(shellHtml) : null;
  let html = null;
  if (kv && key) {
    let hit = null;
    try { hit = await kv.getWithMetadata(key, { type: "text", cacheTtl: 60 }); }
    catch (err) { console.warn("[home] page cache get failed", err); }
    const t = Number(hit?.metadata?.t);
    if (typeof hit?.value === "string" && hit.value && Number.isFinite(t)) {
      html = hit.value;
      if (Math.floor(Date.now() / 1000) - t > HOME_TTL_SECS) {
        const refresh = refreshInBackground(env, kv, key, shellHtml)
          .catch((err) => console.warn("[home] page refresh failed", err));
        if (typeof context.waitUntil === "function") context.waitUntil(refresh); else await refresh;
      }
    }
  }
  if (html == null) html = await renderAndKeep(env, kv, key, shellHtml);

  return new Response(html, {
    status: 200,
    headers: {
      ...PAGE_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
      // Two minutes is the collector's tick; honored at the edge since the
      // zone Cache Rule of 2026-09-07, so it is how stale a copy can be.
      "Cache-Control": "public, max-age=120",
    },
  });
}

// The GET's status and headers, no body — see _shared/head.js.
export const onRequestHead = headOf(onRequestGet);

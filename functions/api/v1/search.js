// GET /api/v1/search?q=&type=boosts|podcasts|episodes|all — FTS5 search over
// boostagram text, podcast titles/authors, or episode titles. Descriptions and
// show notes are in the FTS tables too (2026-10-17) and deliberately NOT
// matched here; the ordering is sats, so a show-notes hit would outrank the
// title hit a typed query means. The front-door search is the surface for them.
import { json, preflight, BOOST_SELECT, boostRecord, clampLimit, ftsMatch } from "./_common.js";

//
// THE APP'S MUSIC SEARCH (Reed, 2026-12-18, for the Android app only; the
// site's own search does not use it). Three opt-in additions, each behind a
// parameter no site caller sends, so the nav typeahead (type=all), the
// /search page (search-all.js) and every answer without `medium` are
// unchanged:
//   type=episodes&medium=   songs or episodes of that medium, with what a
//                           player needs (url, show.feed, show.author); on
//                           music, an artist name finds their songs too
//   type=podcasts&medium=   shows or albums of that medium
//   type=podcast-index      Podcast Index's feeds as JSON, the same
//                           searchPodcastIndex the /search page uses;
//                           medium=music asks its music lane alone
//   type=musicindex         Music Index's songs (musicindex.org, 2026-12-22):
//                           the songs nobody has boosted yet, in the
//                           type=episodes&medium=music record, no figures
// All three are FTS-first or Podcast Index calls: they read the matching rows,
// never the whole ranked table the /api/v1/episodes?q= leaderboard path reads.
import { headOf } from "../../_shared/head.js";
import { searchAll } from "../../_shared/search-all.js";
import { searchPodcastIndex, pubkeyQuery, MAX_Q } from "../../search.js";
import { NOT_A_SINGLE } from "../../_shared/singles.js";
import { searchMusicIndex } from "../../_shared/music-index.js";
export async function onRequestOptions({ request }) { return preflight(request); }

// The medium partition's values, as /api/v1/episodes and /podcasts take them.
const MEDIA = new Set(["podcast", "music", "video"]);

export async function onRequestGet({ request, env, waitUntil }) {
  const u = new URL(request.url);
  const q = (u.searchParams.get("q") || "").trim();
  if (q.length < 2) return json(request, { error: "q must be >= 2 chars" }, { status: 400 });
  const TYPES = new Set(["boosts", "podcasts", "episodes", "all", "podcast-index", "musicindex"]);
  const asked = u.searchParams.get("type");
  const type = TYPES.has(asked) ? asked : "boosts";
  const limit = clampLimit(u.searchParams.get("limit"), 30, 100);
  // Read only where a branch honours it, so a stray `medium` on type=all or
  // type=boosts changes nothing, as before.
  const medium = u.searchParams.get("medium") || null;
  const badMedium = () => json(request, { error: "bad medium (podcast|music|video)" }, { status: 400 });

  if (type === "podcast-index") {
    if (medium && !MEDIA.has(medium)) return badMedium();
    return podcastIndexJson(request, env, q, medium);
  }
  if (type === "musicindex") return musicIndexJson(request, env, q, limit, waitUntil);
  if (medium && (type === "episodes" || type === "podcasts")) {
    if (!MEDIA.has(medium)) return badMedium();
    return type === "episodes"
      ? json(request, await episodesOfMedium(env, q, medium, limit))
      : json(request, await podcastsOfMedium(env, q, medium, limit));
  }
  // FTS5 MATCH. See ftsMatch: a raw user string is an EXPRESSION to MATCH, so
  // `-`, `:` and `(` used to raise SQLITE_ERROR and 500 this endpoint.
  const match = ftsMatch(q);
  // Nothing tokenizable survived (all punctuation, or a lone quote). No hits is
  // the honest answer; an empty MATCH string is a syntax error.
  if (!match) return json(request, { type, q, count: 0, [type]: [] });
  // Column-scoped forms for the two tables that carry `description`.
  const matchEpisodes = ftsMatch(q, ["title", "show"]);
  const matchPodcasts = ftsMatch(q, ["title", "author"]);

  /* type=all — THE NAV BAR'S TYPEAHEAD (assets/js/nav-search.js) and the
   * /search page share functions/_shared/search-all.js: shows, episodes and
   * artists, a handful of each here, ordered by sats within each group.
   * Members come from /api/v1/members?q= in the same breath. */
  if (type === "all") {
    const each = clampLimit(u.searchParams.get("limit"), 5, 10);
    const all = await searchAll(env, q, each);
    return json(request, { type, q, ...all });
  }

  if (type === "episodes") {
    // Flat relevance-ordered lookup. The ranked, sort-aware version lives on
    // /api/v1/episodes?q= — use that one for the feed, where the question is
    // "where does this stand" rather than "does this exist".
    const { results } = await env.DB.prepare(
      `SELECT e.item_guid, e.podcast_guid, e.title, e.image, e.published,
              e.boost_count, e.total_sats, e.booster_count, e.latest_ts,
              p.title AS p_title, p.image AS p_image
       FROM episodes_fts f
       JOIN episodes e ON e.item_guid = f.item_guid
       LEFT JOIN podcasts p ON p.podcast_guid = e.podcast_guid
       WHERE episodes_fts MATCH ? ORDER BY e.total_sats DESC LIMIT ?`
    ).bind(matchEpisodes, limit).all();
    return json(request, {
      type, q, count: results.length,
      episodes: results.map((r) => ({
        guid: r.item_guid, title: r.title, img: r.image || r.p_image,
        date: r.published,
        show: { guid: r.podcast_guid, title: r.p_title, img: r.p_image },
        boosts: r.boost_count, sats: r.total_sats, boosters: r.booster_count,
        latest: r.latest_ts,
      })),
    });
  }

  if (type === "podcasts") {
    const { results } = await env.DB.prepare(
      // author is both RETURNED and MATCHED: podcasts_fts carries it alongside
      // title (see d1/schema.sql), so an artist name finds its feed here.
      `SELECT p.podcast_guid, p.title, p.image, p.feed_url, p.author, p.language, p.boost_count, p.total_sats,
              p.booster_count, p.episode_count, p.latest_ts
       FROM podcasts_fts f JOIN podcasts p ON p.podcast_guid = f.podcast_guid
       WHERE podcasts_fts MATCH ? ORDER BY p.total_sats DESC LIMIT ?`
    ).bind(matchPodcasts, limit).all();
    return json(request, {
      type, q, count: results.length,
      podcasts: results.map((r) => ({
        guid: r.podcast_guid, title: r.title, img: r.image, feed: r.feed_url,
        author: r.author, language: r.language || null,
        boosts: r.boost_count, sats: r.total_sats, boosters: r.booster_count,
        episodes: r.episode_count, latest: r.latest_ts,
      })),
    });
  }

  const { results } = await env.DB.prepare(
    `${BOOST_SELECT}
     JOIN boosts_fts f ON f.event_id = b.event_id
     WHERE boosts_fts MATCH ? ORDER BY b.created_at DESC LIMIT ?`
  ).bind(match, limit).all();
  return json(request, { type, q, count: results.length, boosts: results.map(boostRecord) });
}

/* type=episodes&medium= : the matches of that medium, most sats first.
 *
 * ⚠️ FTS FIRST, THEN THE MEDIUM. The matching item guids are collected from
 * the FTS tables, and only those rows are joined and filtered, so the rows
 * read grow with the matches and not with the table. Do not rewrite it as
 * the /api/v1/episodes?q= shape, which ranks every episode first (~26k rows a
 * call, 2026-12-17).
 *
 * ON MUSIC, THE ARTIST'S NAME FINDS THE SONGS. episodes_fts holds the song's
 * title and its album's, not the artist, so "zaza" found none of Zazawowow's
 * songs (measured on production, 2026-12-18). The second arm matches the
 * album's `author` in podcasts_fts and takes that album's songs. It is music
 * only: on a podcast an author match would pull in every episode of a show. */
async function episodesOfMedium(env, q, medium, limit) {
  const matchEpisodes = ftsMatch(q, ["title", "show"]);
  if (!matchEpisodes) return { type: "episodes", q, medium, count: 0, episodes: [] };
  const byArtist = medium === "music";
  const args = [matchEpisodes];
  if (byArtist) args.push(ftsMatch(q, ["author"]));
  args.push(medium, limit);
  const { results } = await env.DB.prepare(
    `WITH hits(item_guid) AS (
       SELECT item_guid FROM episodes_fts WHERE episodes_fts MATCH ?
       ${byArtist ? `UNION
       SELECT e2.item_guid FROM podcasts_fts pf
         JOIN episodes e2 ON e2.podcast_guid = pf.podcast_guid
        WHERE podcasts_fts MATCH ?` : ""}
     )
     SELECT e.item_guid, e.podcast_guid, e.title, e.image, e.published, e.enclosure_url,
            e.boost_count, e.total_sats, e.booster_count, e.latest_ts,
            p.title AS p_title, p.image AS p_image, p.artwork AS p_artwork,
            p.feed_url AS p_feed, p.medium AS p_medium, p.author AS p_author,
            p.track_count AS p_tracks
       FROM hits h
       JOIN episodes e ON e.item_guid = h.item_guid
       LEFT JOIN podcasts p ON p.podcast_guid = e.podcast_guid
      WHERE COALESCE(p.medium,'podcast') = ?
      ORDER BY e.total_sats DESC, e.item_guid
      LIMIT ?`
  ).bind(...args).all();
  return {
    type: "episodes", q, medium, count: results.length,
    episodes: results.map((r) => ({
      guid: r.item_guid, title: r.title, img: r.image || r.p_image,
      date: r.published,
      url: r.enclosure_url,
      show: {
        guid: r.podcast_guid, title: r.p_title, img: r.p_image,
        art2: r.p_artwork || null, feed: r.p_feed,
        medium: r.p_medium || "podcast", author: r.p_author,
        // A one-track release (OB-app, 2026-12-20); NULL is never a single.
        single: r.p_tracks === 1,
      },
      boosts: r.boost_count, sats: r.total_sats, boosters: r.booster_count,
      latest: r.latest_ts,
    })),
  };
}

/* type=podcasts&medium= : the shows or albums of that medium, most sats
 * first, matched on title and author as type=podcasts is. */
/* ⚠️ A SINGLE IS A SONG, NOT AN ALBUM, IN SEARCH TOO (Reed, 2026-12-19, songs
 * first class): `medium=music` leaves out a feed of one track (_shared/singles.js),
 * whose song type=episodes&medium=music already finds. A podcast or video
 * search, and every answer without `medium`, are untouched. */
async function podcastsOfMedium(env, q, medium, limit) {
  const matchPodcasts = ftsMatch(q, ["title", "author"]);
  if (!matchPodcasts) return { type: "podcasts", q, medium, count: 0, podcasts: [] };
  const { results } = await env.DB.prepare(
    `SELECT p.podcast_guid, p.title, p.image, p.artwork, p.feed_url, p.medium, p.author, p.language,
            p.boost_count, p.total_sats, p.booster_count, p.episode_count, p.latest_ts
       FROM podcasts_fts f JOIN podcasts p ON p.podcast_guid = f.podcast_guid
      WHERE podcasts_fts MATCH ? AND COALESCE(p.medium,'podcast') = ?${medium === "music" ? `
        AND ${NOT_A_SINGLE("p")}` : ""}
      ORDER BY p.total_sats DESC, p.podcast_guid
      LIMIT ?`
  ).bind(matchPodcasts, medium, limit).all();
  return {
    type: "podcasts", q, medium, count: results.length,
    podcasts: results.map((r) => ({
      guid: r.podcast_guid, title: r.title, img: r.image, art2: r.artwork || null,
      feed: r.feed_url, medium: r.medium || "podcast", author: r.author,
      language: r.language || null,
      boosts: r.boost_count, sats: r.total_sats, boosters: r.booster_count,
      episodes: r.episode_count, latest: r.latest_ts,
    })),
  };
}

/* type=podcast-index : Podcast Index's feeds as JSON, through the same
 * searchPodcastIndex the /search page's section uses, so the exclusion list,
 * the dead-feed and duplicate rules and the value-block lookup are the same.
 * A row carries no figures (Podcast Index has none of ours), and `has_value`
 * is true, false, or null where Podcast Index did not say. Some rows are shows
 * D1 also holds; the caller merges by guid.
 *
 * A failure answers ok:false and is never kept (the catalogue layer's third
 * rule, _shared/podcast-index.js). Each call asks Podcast Index, cached an
 * hour per query and colo, so it is for a search the listener sends, not for
 * every pause in their typing. */
async function podcastIndexJson(request, env, rawQ, medium) {
  const q = rawQ.slice(0, MAX_Q);
  const empty = { type: "podcast-index", q, ...(medium ? { medium } : {}), ok: true, count: 0, podcasts: [] };
  // A pasted key is a member lookup, as on the /search page.
  if (pubkeyQuery(q)) return json(request, empty, { cache: 300 });
  const pi = await searchPodcastIndex(env, q, { musicOnly: medium === "music" });
  const rows = pi.rows.filter((r) => !medium || (r.medium || "podcast") === medium);
  const body = {
    ...empty, ok: pi.ok, count: rows.length,
    podcasts: rows.map((r) => ({
      guid: r.podcast_guid, title: r.title, img: r.image, art2: r.artwork || null,
      feed: r.feed_url, medium: r.medium || null, author: r.author,
      language: r.language || null, has_value: typeof r.has_value === "boolean" ? r.has_value : null,
    })),
  };
  const res = json(request, body, { cache: 60 });
  if (!pi.ok) res.headers.set("Cache-Control", "no-store");
  return res;
}

/* type=musicindex : Music Index's songs as JSON (Reed, 2026-12-22), through
 * the same searchMusicIndex the /search page's section uses, so the exclusion
 * list, the word rule and the audio check are the same. Each row is the
 * record type=episodes&medium=music answers, so one parser reads both, with
 * no figures and two fields only this lane has: `duration` (seconds) and
 * `publisher` (who the feed names, which tells one copy of a song from
 * another). `show.feed` is null and `show.single` null: see the module's
 * header for why a second index never names the feed a boost reads.
 *
 * Several rows can be one song: the artist's own feed, the Wavlake copy, a
 * single. Their feed guids differ, so none is a duplicate of another; some are
 * songs D1 also holds, and the caller merges by item guid.
 *
 * A failure answers ok:false and is never kept; `medium` is not read here
 * (every row is music). Cached an hour per query and colo, so it is for a
 * search the listener sends, not for every pause in their typing. */
async function musicIndexJson(request, env, rawQ, limit, waitUntil) {
  const q = rawQ.slice(0, MAX_Q);
  const empty = { type: "musicindex", q, ok: true, count: 0, episodes: [] };
  if (pubkeyQuery(q)) return json(request, empty, { cache: 300 });
  const mi = await searchMusicIndex(env, q, { limit, waitUntil });
  const res = json(request, { ...empty, ok: mi.ok, count: mi.rows.length, episodes: mi.rows }, { cache: 60 });
  if (!mi.ok) res.headers.set("Cache-Control", "no-store");
  return res;
}

// The GET's status and headers, no body — see _shared/head.js.
export const onRequestHead = headOf(onRequestGet);

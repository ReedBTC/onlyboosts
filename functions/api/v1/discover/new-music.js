// GET /api/v1/discover/new-music: New and Noteworthy Music as JSON
// (2026-12-24, for OnlyBoosts Radio's Discover tab; Reed asked for the rail
// there, relayed by OB-app).
//
// THE ROWS ARE THE HOMEPAGE RAIL'S, and /discover/new-music's: newShowsRows in
// functions/index.js, the music side. An album (or a single's feed) whose FIRST
// boost ever landed in the last 90 days, with two or more boosters, ordered by
// boosters, then sats, then the newest debut; music counts debuts only, never
// comebacks. One definition, so the app and the site cannot disagree on what
// is new.
//
// THE RECORD IS /api/v1/podcasts's, field for field, under the same key
// (`podcasts`), so the app reads both with one parser: guid, title, img, art2,
// feed, medium, author, publisher, language, boosts, sats, boosters, episodes,
// latest. Two fields more: `first_boost_ts`, the debut, and `single`, true
// where the feed holds one track (track_count = 1; NULL is never a single). A
// single is a song, not an album (Reed, 2026-12-19): the homepage rail lists
// it like any debut, and the flag lets the app treat it as the song it is.
// Excluded shows never reach D1, so excludes.json holds here as everywhere.
//
// CHEAP: one query on `podcasts` (no boost rows read), edge-cached ten
// minutes; the list changes when a feed debuts, a few times a week.
import { json, preflight, clampLimit } from "../_common.js";
import { headOf } from "../../../_shared/head.js";
import { newShowsRows } from "../../../index.js";

/* /discover/new-music lists 100; so does this, at most. */
export const MAX_ROWS = 100;
export const CACHE_SECS = 600;
export const WINDOW_DAYS = 90;

export function newMusicRecord(r) {
  return {
    guid: r.guid,
    title: r.title,
    img: r.image,
    art2: r.artwork || null,
    feed: r.feed,
    medium: r.medium, author: r.author,
    publisher: r.publisher ?? null,
    language: r.language || null,
    boosts: r.boost_count, sats: r.total_sats, boosters: r.booster_count,
    episodes: r.episode_count ?? null, latest: r.latest_ts ?? null,
    first_boost_ts: r.first_boost_ts,
    single: r.track_count === 1,
  };
}

export async function onRequestOptions({ request }) { return preflight(request); }

export async function onRequestGet({ request, env }) {
  const u = new URL(request.url);
  const limit = clampLimit(u.searchParams.get("limit"), MAX_ROWS, MAX_ROWS);
  const rows = await newShowsRows(env, limit, "music");
  const podcasts = rows.map(newMusicRecord);
  return json(request, { count: podcasts.length, window_days: WINDOW_DAYS, podcasts }, { cache: CACHE_SECS });
}

export const onRequestHead = headOf(onRequestGet);

// GET /api/v1/discover/most-favorited: Most Favorited Songs as JSON, for
// OnlyBoosts Radio's Discover tab and anyone else (2026-12-24, Reed's idea).
//
// The rows are the homepage rail's (functions/_shared/most-favorited.js has the
// rule: public favorites, boosters only, two or more lists, songs the index
// holds). THE RECORD IS /api/v1/episodes's, field for field (episodeRecord),
// under the same key, so a reader parses both with one parser; plus
// `favorites`, how many boosters' lists carry the song.
//
// The whole list by default, to 100 songs, the same as /discover/most-favorited
// and /api/v1/discover/new-music (Reed, 2026-12-24: the deeper songs belong in
// the app's list too, not only the ten on the rail).
//
// Edge-cached ten minutes; the collector refreshes the lists about hourly.
import { json, preflight, clampLimit } from "../_common.js";
import { headOf } from "../../../_shared/head.js";
import { episodeRecord } from "../episodes.js";
import { mostFavoritedRows, FAVORITES_MIN } from "../../../_shared/most-favorited.js";

export const MAX_ROWS = 100;
export const DEFAULT_ROWS = 100;
export const CACHE_SECS = 600;

export const favoritedRecord = (r) => ({ ...episodeRecord(r), favorites: Number(r.favorites) || 0 });

export async function onRequestOptions({ request }) { return preflight(request); }

export async function onRequestGet({ request, env }) {
  const u = new URL(request.url);
  const limit = clampLimit(u.searchParams.get("limit"), DEFAULT_ROWS, MAX_ROWS);
  const rows = await mostFavoritedRows(env, limit);
  const episodes = rows.map(favoritedRecord);
  return json(request, { count: episodes.length, min_favorites: FAVORITES_MIN, episodes }, { cache: CACHE_SECS });
}

export const onRequestHead = headOf(onRequestGet);

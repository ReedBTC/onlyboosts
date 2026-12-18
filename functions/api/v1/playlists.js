// GET /api/v1/playlists — every playlist OnlyBoosts lists, with the Nostr
// boosts on its songs (Reed, 2026-12-18; docs/playlists.md).
//
//   ?sort=total   the combined sats on its songs (the default)
//   ?sort=avg     sats per song
//
// One record per playlist: guid, title, author, img, feed, source and
// source_name (playlists.json's key and name), credit ("Made on v4vmusic.com",
// "Curated by ChadF"), source_page, make_url, owner_npub (an npub, never hex),
// songs, updated, and the figures sats, boosts, boosters, boosted_songs, avg.
//
// ⚠️ THE FIGURES COME OUT OF THE KV TABLE (_shared/playlists.js), never a
// join per request. `table.rows_read` is what the last compute read.
import { json, preflight } from "./_common.js";
import { headOf } from "../../_shared/head.js";
import { playlistList, playlistSortOf } from "../../_shared/playlists.js";

export async function onRequestOptions({ request }) { return preflight(request); }

export async function onRequestGet(context) {
  const { request } = context;
  const sort = playlistSortOf(new URL(request.url).searchParams.get("sort"));
  const list = await playlistList(context, sort);
  if (list.failed) return json(request, { error: "playlists unavailable" }, { status: 503, cache: 0 });
  return json(request, {
    sort,
    count: list.rows.length,
    table: { computed_at: list.t ?? null, rows_read: list.rows_read ?? null, pending: !!list.missing },
    playlists: list.rows,
  }, { cache: 300 });
}

export const onRequestHead = headOf(onRequestGet);

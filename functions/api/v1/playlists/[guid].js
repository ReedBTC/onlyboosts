// GET /api/v1/playlists/<guid> — one playlist and its first page of songs, or
// with ?after=<position> the next page of songs alone (docs/playlists.md).
//
// The playlist record is /api/v1/playlists' (figures from the KV table) plus
// description, link and `value`, the recipients of the playlist feed's own
// value block, names and shares only, for information: nothing pays it.
//
// A song is { position, guid, title, img, in_index, sats, boosts, boosters,
// show: { guid, title, img, art2, feed, medium, author } }: the figures only
// for a song our index holds. `next` is the position to ask after, null at
// the end. A page is SONGS_PAGE songs, read by keyset on position.
import { json, preflight } from "../_common.js";
import { headOf } from "../../../_shared/head.js";
import { excludedGuids } from "../../../_shared/podcast-index.js";
import {
  GUID_MAX, SONGS_PAGE, playlistByGuid, playlistSongs, playlistTable, valueRecipients, isMissingTable,
} from "../../../_shared/playlists.js";

export async function onRequestOptions({ request }) { return preflight(request); }

export async function onRequestGet(context) {
  const { request, env, params } = context;
  let guid = params.guid;
  if (Array.isArray(guid)) guid = guid[0];
  try { guid = decodeURIComponent(guid); } catch { /* keep the raw form */ }
  if (!guid || guid.length > GUID_MAX) return json(request, { error: "bad guid" }, { status: 400 });

  const u = new URL(request.url);
  const afterRaw = u.searchParams.get("after");
  const after = afterRaw == null ? null : Number.parseInt(afterRaw, 10);
  if (afterRaw != null && !(Number.isInteger(after) && after >= -1)) return json(request, { error: "bad after" }, { status: 400 });

  try {
    const one = await playlistByGuid(env, guid);
    if (one?.missing) return json(request, { error: "playlists not collected yet" }, { status: 404, cache: 60 });
    if (!one || Number(one.gone) || (await excludedGuids(env)).has(guid)) {
      return json(request, { error: "playlist not found" }, { status: 404, cache: 60 });
    }
    const page = await playlistSongs(env, guid, { after: after ?? -1, limit: SONGS_PAGE });
    if (after != null) return json(request, { guid, songs: page.songs, next: page.next }, { cache: 300 });

    const table = await playlistTable(context);
    const row = (table.rows || []).find((r) => r.guid === guid) || null;
    return json(request, {
      playlist: {
        ...(row || { guid, title: one.title, author: one.author, img: one.image, feed: one.feed_url, songs: Number(one.song_count) || 0 }),
        description: one.description || null,
        link: one.link || null,
        value: valueRecipients(one.value_json),
      },
      songs: page.songs,
      next: page.next,
    }, { cache: 300 });
  } catch (err) {
    if (isMissingTable(err)) return json(request, { error: "playlists not collected yet" }, { status: 404, cache: 60 });
    console.warn("[api/playlists] failed", err);
    return json(request, { error: "playlist unavailable" }, { status: 503, cache: 0 });
  }
}

export const onRequestHead = headOf(onRequestGet);

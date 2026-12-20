// GET /api/v1/playlists/<guid> — one playlist and its first page of songs, or
// with ?after=<position> the next page of songs alone (docs/playlists.md).
//
// The playlist record is /api/v1/playlists' (figures from the KV table) plus
// description, link and `value`, the recipients of the playlist feed's own
// value block, names and shares only, for information: nothing pays it.
//
// A song is { position, guid, title, img, in_index, sats, boosts, boosters,
// section, section_purpose, url, duration, show: { guid, title, img, art2,
// feed, medium, author, single } } (`url` the audio file, `duration` seconds,
// `single` the index's one-track flag, all three since 2026-12-20 for
// OnlyBoosts Radio; `?limit=` up to 500 the same day): the figures only for a song our index holds; `section` is the
// curator's section header it sits under (Chad's "166th Edition"), or null.
// `next` is the position to ask after, null at the end; `section_before` is
// the section a later page continues. A page is SONGS_PAGE songs, read by
// keyset on position.
//
// ?boosted=1w|1m|1y|all — THE DRAWER on a /music/playlists card (round two):
// the songs with a boost in that range, by sats, with that range's figures,
// up to DRAWER_SONGS. POST the same with { follows, since? } for a Follows
// card: the follow set's boosts, counted live.
import { json, preflight } from "../_common.js";
import { withRowsRead } from "../../../_shared/rows-read.js";
import { headOf } from "../../../_shared/head.js";
import { excludedGuids } from "../../../_shared/podcast-index.js";
import { toHexPubkey } from "../_common.js";
import {
  GUID_MAX, SONGS_PAGE, SONGS_PAGE_MAX, DRAWER_SONGS, playlistByGuid, playlistSongs, valueRecipients,
  isMissingTable, isMissingSchema, playlistBoostedSongs,
} from "../../../_shared/playlists.js";
import { chartRecord } from "../../../_shared/playlist-chart.js";

const RANGES = new Set(["1w", "1m", "1y", "all"]);
const MAX_FOLLOWS = 5000;

function guidOf(params) {
  let guid = params.guid;
  if (Array.isArray(guid)) guid = guid[0];
  try { guid = decodeURIComponent(guid); } catch { /* keep the raw form */ }
  return guid && guid.length <= GUID_MAX ? guid : null;
}

/* The drawer's answer. A range whose windows are not on D1 yet answers
   `pending`, like the chart: never a windowed compute at the edge. */
async function drawer(request, env, guid, { range, followsIn = null, cutoff = null }, cache) {
  try {
    const { songs } = await playlistBoostedSongs(env, guid, { range, followsIn, cutoff, limit: DRAWER_SONGS });
    return json(request, { guid, range, songs, pending: false }, { cache });
  } catch (err) {
    if (isMissingSchema(err)) return json(request, { guid, range, songs: [], pending: true }, { cache: 60 });
    console.warn("[api/playlists] drawer failed", err);
    return json(request, { error: "playlist unavailable" }, { status: 503, cache: 0 });
  }
}

export async function onRequestOptions({ request }) { return preflight(request); }

async function getOne(context) {
  const { request, env, params } = context;
  const guid = guidOf(params);
  if (!guid) return json(request, { error: "bad guid" }, { status: 400 });

  const u = new URL(request.url);
  const boosted = u.searchParams.get("boosted");
  if (boosted != null) {
    if (!RANGES.has(boosted)) return json(request, { error: "bad boosted (1w|1m|1y|all)" }, { status: 400 });
    return drawer(request, env, guid, { range: boosted }, 120);
  }
  const afterRaw = u.searchParams.get("after");
  const after = afterRaw == null ? null : Number.parseInt(afterRaw, 10);
  if (afterRaw != null && !(Number.isInteger(after) && after >= -1)) return json(request, { error: "bad after" }, { status: 400 });
  // ?limit= (1-SONGS_PAGE_MAX, SONGS_PAGE): a player queueing the whole list
  // asks for fewer, larger pages (OB-app, 2026-12-20).
  const limitRaw = u.searchParams.get("limit");
  const limit = limitRaw == null ? SONGS_PAGE : Number.parseInt(limitRaw, 10);
  if (!(Number.isInteger(limit) && limit >= 1 && limit <= SONGS_PAGE_MAX)) return json(request, { error: `bad limit (1-${SONGS_PAGE_MAX})` }, { status: 400 });

  try {
    const one = await playlistByGuid(env, guid);
    if (one?.missing) return json(request, { error: "playlists not collected yet" }, { status: 404, cache: 60 });
    if (!one || Number(one.gone) || (await excludedGuids(env)).has(guid)) {
      return json(request, { error: "playlist not found" }, { status: 404, cache: 60 });
    }
    const page = await playlistSongs(env, guid, { after: after ?? -1, limit });
    if (after != null) return json(request, { guid, songs: page.songs, next: page.next, section_before: page.section_before }, { cache: 300 });

    const row = await chartRecord(context, guid);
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

/* The Follows drawer: POST { follows, since? }. */
export async function onRequestPost(context) {
  const { request, env, params } = context;
  const guid = guidOf(params);
  if (!guid) return json(request, { error: "bad guid" }, { status: 400 });
  let body;
  try { body = await request.json(); }
  catch { return json(request, { error: "body must be JSON" }, { status: 400 }); }
  const raw = Array.isArray(body?.follows) ? body.follows : null;
  if (!raw) return json(request, { error: "follows must be an array" }, { status: 400 });
  if (raw.length > MAX_FOLLOWS) return json(request, { error: `too many follows (max ${MAX_FOLLOWS})` }, { status: 400 });
  const hexes = [...new Set(raw.map(toHexPubkey).filter(Boolean))];
  if (!hexes.length) return json(request, { guid, range: "follows", songs: [], pending: false }, { cache: 0 });
  const since = Number.parseInt(body?.since, 10);
  const cutoff = Number.isFinite(since) && since > 0 ? since : null;
  // Interpolated from toHexPubkey's /^[0-9a-f]{64}$/ output only; see the
  // podcasts POST.
  const followsIn = hexes.map((h) => `'${h}'`).join(",");
  return drawer(request, env, guid, { range: "follows", followsIn, cutoff }, 0);
}

/* X-OB-Rows-Read on the GET (OB-app, 2026-12-20; _shared/rows-read.js). */
export const onRequestGet = withRowsRead(getOne);
export const onRequestHead = headOf(onRequestGet);

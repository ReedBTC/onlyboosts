// GET /api/v1/playlists — THE PLAYLISTS CHART (Reed, 2026-12-19: "treat each
// playlist as an album"; docs/playlists.md). The Albums chart's parameters:
//
//   ?range=1w|1m|1y|all   boost time, as everywhere (default all)
//   ?sort=chart|sats|boosts|boosters|latest   (default chart, the OnlyBoosts Charts)
//   ?lang=<subtag>|unknown   the playlist feed's own <language>; NULL is unknown
//   ?q=<text>             title, curator or source, case-insensitive; filters
//                         AFTER ranking, so a hit keeps its place
//   ?limit= (1-100, 25) &offset=
//
// POST, the same query string, body { follows: [npub|hex, ...] }: the Follows
// scope, the follow set's boosts on each playlist's songs, counted live.
//
// One record per playlist: guid, title, author, img, feed, source and
// source_name, credit ("Made on v4vmusic.com", "Curated by ChadF"),
// source_page, make_url, owner_npub (never hex), songs (the feed's own list),
// updated, language, source_feed, and the range's figures sats, boosts,
// boosters, boosted_songs, latest, then rank and tied on a ranked sort and
// `chart` { score, sats, boosts, boosters } on the chart sort.
//
// `pending: true` means the range has no answer yet (the collector's
// playlist_windows table is not on D1); the list is empty, never approximate.
// See functions/_shared/playlist-chart.js.
import { json, preflight, readLang, clampLimit, toHexPubkey } from "./_common.js";
import { withRowsRead } from "../../_shared/rows-read.js";
import { headOf } from "../../_shared/head.js";
import {
  playlistChart, PLAYLIST_RANGE_DAYS, PLAYLIST_CHART_SORTS, DEFAULT_CHART_SORT,
  PLAYLIST_CHART_PAGE, PLAYLIST_CHART_MAX,
} from "../../_shared/playlist-chart.js";

const MAX_FOLLOWS = 5000;

export async function onRequestOptions({ request }) { return preflight(request); }

/** The query string, or `{ error }`. Exported for the homepage rail and the tests. */
export function readPlaylistParams(u) {
  const range = u.searchParams.get("range") || "all";
  if (!(range in PLAYLIST_RANGE_DAYS)) return { error: "bad range (1w|1m|1y|all)" };
  const rawSort = u.searchParams.get("sort");
  const sort = PLAYLIST_CHART_SORTS.includes(rawSort) ? rawSort : DEFAULT_CHART_SORT;
  const { lang, error } = readLang(u);
  if (error) return { error };
  const q = (u.searchParams.get("q") || "").trim();
  if (q && q.length < 2) return { error: "q must be >= 2 chars" };
  if (q.length > 200) return { error: "q too long" };
  const days = PLAYLIST_RANGE_DAYS[range];
  return {
    range, sort, lang, q: q || null,
    // Only the Follows scope reads this; the windows carry their own cutoff.
    cutoff: days ? Math.floor(Date.now() / 1000) - days * 86400 : null,
    limit: clampLimit(u.searchParams.get("limit"), PLAYLIST_CHART_PAGE, PLAYLIST_CHART_MAX),
    offset: Math.max(0, parseInt(u.searchParams.get("offset"), 10) || 0),
  };
}

function answer(request, p, out, extra = {}, cache = 120) {
  if (out.failed) return json(request, { error: "playlists unavailable" }, { status: 503, cache: 0 });
  return json(request, {
    count: out.rows.length,
    ...extra,
    sort: p.sort,
    range: p.range,
    ...(p.lang ? { lang: p.lang } : {}),
    ...(p.q ? { q: p.q } : {}),
    total: out.total,
    next_offset: out.nextOffset,
    pending: out.pending,
    playlists: out.rows,
  // Two minutes is the collector's tick, as on the other chart endpoints.
  }, { cache });
}

async function getList(context) {
  const { request } = context;
  const p = readPlaylistParams(new URL(request.url));
  if (p.error) return json(request, { error: p.error }, { status: 400 });
  let out;
  try { out = await playlistChart(context, p); }
  catch (err) { console.warn("[api/playlists] failed", err); out = { failed: true }; }
  return answer(request, p, out);
}

export async function onRequestPost(context) {
  const { request } = context;
  const p = readPlaylistParams(new URL(request.url));
  if (p.error) return json(request, { error: p.error }, { status: 400 });
  let body;
  try { body = await request.json(); }
  catch { return json(request, { error: "body must be JSON" }, { status: 400 }); }
  const raw = Array.isArray(body?.follows) ? body.follows : null;
  if (!raw) return json(request, { error: "follows must be an array" }, { status: 400 });
  if (raw.length > MAX_FOLLOWS) return json(request, { error: `too many follows (max ${MAX_FOLLOWS})` }, { status: 400 });
  const hexes = [...new Set(raw.map(toHexPubkey).filter(Boolean))];
  if (!hexes.length) {
    return answer(request, p, { rows: [], total: 0, nextOffset: null, pending: false },
      { scope: "follows", follows: 0 }, 0);
  }
  // Interpolated, not bound (D1 caps bound parameters far below a follow set);
  // toHexPubkey has reduced every element to /^[0-9a-f]{64}$/, which is the
  // sanitizer. The podcasts POST's discipline.
  const followsIn = hexes.map((h) => `'${h}'`).join(",");
  let out;
  try { out = await playlistChart(context, { ...p, followsIn }); }
  catch (err) { console.warn("[api/playlists] follows failed", err); out = { failed: true }; }
  // Per-member and POSTed: not shared-cacheable.
  return answer(request, p, out, { scope: "follows", follows: hexes.length }, 0);
}

/* X-OB-Rows-Read on the GET (OB-app, 2026-12-20: the radio reads the
   directory; _shared/rows-read.js). */
export const onRequestGet = withRowsRead(getList);
export const onRequestHead = headOf(onRequestGet);

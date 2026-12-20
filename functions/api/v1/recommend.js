// POST /api/v1/recommend — RECOMMENDED FOR YOU, and BECAUSE YOU BOOSTED X.
//
//   body  { pubkey?: <hex|npub>, favorites?: [feedGuid | {feed, item}], limit?: n,   (pubkey or favorites)
//           songs_limit?: n (default and most 100),
//           exclude?: { feeds?: [feedGuid], publishers?: [publisherGuid], items?: [{feed, item}] },
//           album_singles?: false }
//   200   { seeds, sides: { podcast, music }, podcasts: [row], music: [row], because: [{ seed, rows, why }],  (up to five)
//           songs: [song], because_songs: [{ seed: { guid, title, feed, album, medium }, rows: [song], why }] }
//
// `songs` (2026-12-19, Reed: songs first class) is Songs Recommended For You,
// the homepage's music rail and OnlyBoosts Radio's For You; how it is built is
// functions/_shared/song-recommend.js. A song row is /api/v1/episodes' shape
// less the date and number: { guid, title, img, url, show: { guid, title,
// img, art2, feed, medium, author, publisher }, sats, boosts, boosters,
// because: { kind: 'favorite'|'boost', feed, item?, title } | null }. A
// favorite `{feed, item}` seeds the songs and its feed seeds the album side,
// as a favorited episode's feed always did; a bare feed guid favorited whole
// takes its songs out of `songs`. `because_songs` (Reed, 2026-12-19: "Because
// you boosted X Rails, that should be as songs") is up to five Because rails
// seeded by a SONG, each capped as a rail is (2 an album, 3 an artist) and at
// most `limit` long; the site shows them where `because` has a music rail,
// which an older reader still finds there unchanged.
//
// `album_singles: false` (2026-12-20, Reed via OnlyBoosts Radio: "the album
// discovery should not include singles") leaves singles out of `music`, the
// album list alone, by the Albums chart's own rule (_shared/singles.js:
// track_count = 1, NULL is not a single), in the WHERE before the LIMIT, so
// the list still fills. The opted-in answer's music rows also carry
// `single: true|false`, read off the row and not off the filter, the app's
// second guard, and `feed`, the feed URL (podcasts.feed_url, the key
// /api/v1/podcasts and search rows use; null when unknown), so the app reads
// a recommended album's songs off its RSS with no second call. Only the literal `false` opts in; a request without it runs
// byte for byte the SQL and the answer it ran before (test-dont-recommend.mjs).
// The podcast list, the Because rails and the songs are untouched.
//
// `pubkey` is optional since 2026-11-07 (Reed's ask): a visitor with no
// Nostr account can hand over the feeds of an imported OPML file alone and
// get the two lists, the favorites being the whole seed set. `why` on a
// Because rail is 'boosted' or 'follow' (the seed came from the favorites
// list), which decides the heading's verb.
//
// The homepage's personal rails (2026-10-17). The collector computes, for
// every show with three or more distinct boosters, its twenty most similar
// shows by DISTINCT-booster overlap (cosine; bots/global-boost-scan/similar.py,
// the show_similar table, a full replace on the daily run). This endpoint
// sums those scores over a member's SEEDS — the shows they have boosted, plus
// the feeds on their PC 2.0 favorites list when the browser hands them over,
// since that list is a Nostr event only the browser reads — and ranks the
// candidates that are not already a seed. `because` is one rail per seed,
// the seeds with the most neighbours to show first (up to five, 2026-10-18;
// biggest first and a floor of four since 2026-10-22). Partitioned by medium side, like
// the table itself: a podcast's neighbours are podcasts and an album's are
// albums, and the two scores are not comparable (music's median overlap is
// nearly three times a podcast's), so they are two lists, never one.
//
// ⚠️ THE FLOOR IS TWO. Half of all pairs in the table share exactly one
// booster (measured 2026-10-17), which is one person's taste rather than an
// audience's. A candidate ranks when it is reached from two or more seeds, or
// shares two or more boosters with one seed; `because` applies the second
// test alone, since it has one seed by construction.
//
// `exclude` is the member's Don't Recommend list (2026-12-19, Reed: a Don't
// Recommend pressed in OnlyBoosts Radio carries through to the site;
// docs/dont-recommend.md). The list is NIP-44 to the member, so only their
// browser can open it and hands over its feeds and artists here. They are
// left out in SQL, before the LIMIT, so a rail still fills; never stored,
// never logged. A song entry stays in the browser: no rail here lists songs,
// and a disliked song never takes its album with it. A request without
// `exclude` runs exactly the SQL it ran before (test-dont-recommend.mjs).
//
// Nothing is stored per member. The seeds ride as one bound JSON array
// unrolled by json_each (the follows endpoint's pattern: 100 binds and 100KB
// of statement text are the two D1 limits an IN list hits). The booster's
// own boosts are read through idx_boosts_booster; show_similar is read by
// its primary key. Cached 60s per body at the edge is pointless for a POST,
// so it is not cached; it is one member's one request.
import { json, preflight, toHexPubkey, clampLimit, PUBLISHERS } from "./_common.js";
import { recommendSongs, SONGS_MAX } from "../../_shared/song-recommend.js";
import { countingDb } from "../../_shared/rows-read.js";
import { NOT_A_SINGLE } from "../../_shared/singles.js";

const MAX_FAVORITES = 500;
const MAX_EXCLUDE = 500;
const GUID = /^[^\s"'<>]{1,512}$/;
const TILE_COLS = `p.podcast_guid AS guid, p.title, p.image, p.artwork, p.author, p.medium,
                   p.total_sats, p.booster_count, p.boost_count`;

export async function onRequestOptions({ request }) { return preflight(request); }

function record(r) {
  return {
    guid: r.guid, title: r.title, img: r.image, art2: r.artwork || null, author: r.author,
    medium: r.medium || null, sats: r.total_sats, boosters: r.booster_count, boosts: r.boost_count,
    score: r.score != null ? Number(Number(r.score).toFixed(4)) : undefined,
    shared: r.shared ?? undefined, via: r.via ?? undefined,
    // Only an `album_singles: false` statement reads `tracks` and `feed_url` (recommendFor).
    single: r.tracks !== undefined ? r.tracks === 1 : undefined,
    feed: r.feed_url !== undefined ? r.feed_url : undefined,
  };
}

/** The member's seeds: every show they have boosted, plus the favorites the
 *  browser handed over. Publisher keys (relay bots) have no taste of their own
 *  and get nothing, which the member wall already decided. */
async function seedsOf(env, hex, favorites) {
  const { results } = hex ? await env.DB.prepare(
    `SELECT podcast_guid AS guid, COUNT(*) AS n FROM boosts
      WHERE booster_pubkey = ? AND podcast_guid IS NOT NULL
      GROUP BY podcast_guid ORDER BY n DESC, MAX(created_at) DESC`
  ).bind(hex).all() : { results: [] };
  const boosted = (results || []).map((r) => r.guid);
  const set = new Set(boosted);
  for (const g of favorites) set.add(g);
  return { seeds: [...set], boosted };
}

/* ⚠️ A PODCAST WITH NO NEW EPISODE IN SIX MONTHS IS NOT RECOMMENDED (Reed's
 * call, 2026-10-29), on the podcast side only: an album is finished work and
 * never goes stale. `podcasts.newest_item_ts` is Podcast Index's
 * episodes/byfeedid newest item's datePublished (byguid carries no
 * newestItemPubdate, measured by the collector), stored by the collector; it is the show's newest
 * episode, boosted or not, which nothing else in D1 knows (`latest_ts` is the
 * newest BOOST, and `episodes` holds boosted episodes only). NULL is kept:
 * a date we do not have is not a dormant show.
 *
 * ⚠️ THE COLUMN IS ADDED OUT-OF-BAND ON THE REMOTE, so until it exists the
 * query falls back to the unfiltered form rather than answering 500; the
 * fallback is keyed on SQLite's own "no such column" and nothing else. */
export const STALE_PODCAST_DAYS = 183;
/* The Don't Recommend clause, appended to a line that is already there so a
 * request without `exclude` runs byte-for-byte the SQL it ran before. Always
 * ?4 and ?5, after whatever the statement already binds (exclusionArgs). */
const EXCLUDE_SQL = `
        AND LOWER(p.podcast_guid) NOT IN (SELECT value FROM json_each(?4))
        AND LOWER(COALESCE(p.publisher_guid, '')) NOT IN (SELECT value FROM json_each(?5))`;
const exclusionArgs = (exclude, args) => (exclude ? [...args, ...Array(3 - args.length).fill(null), exclude.feeds, exclude.publishers] : args);

async function recommendFor(env, seedsJson, music, limit, now = Date.now(), exclude = null, noSingles = false) {
  const side = music ? "= 'music'" : "<> 'music'";
  const fresh = !music;
  // A constant fragment with no bindings, so ?3 to ?5 are numbered as before.
  const albumsOnly = music && noSingles;
  const run = (withFresh) => env.DB.prepare(
    `WITH seeds AS (SELECT value AS guid FROM json_each(?1))
     SELECT ${TILE_COLS},${albumsOnly ? " p.track_count AS tracks, p.feed_url," : ""}
            SUM(s.score) AS score, MAX(s.shared_boosters) AS shared, COUNT(*) AS via
       FROM show_similar s
       JOIN seeds ON seeds.guid = s.podcast_guid
       JOIN podcasts p ON p.podcast_guid = s.other_guid
      WHERE s.other_guid NOT IN (SELECT guid FROM seeds)
        AND COALESCE(p.medium, 'podcast') ${side}
        AND COALESCE(p.title, '') <> ''${albumsOnly ? `
        AND ${NOT_A_SINGLE("p")}` : ""}
        ${withFresh ? "AND (p.newest_item_ts IS NULL OR p.newest_item_ts >= ?3)" : ""}${exclude ? EXCLUDE_SQL : ""}
      GROUP BY s.other_guid
     HAVING COUNT(*) >= 2 OR MAX(s.shared_boosters) >= 2
      ORDER BY score DESC, via DESC, p.total_sats DESC
      LIMIT ?2`
  ).bind(...exclusionArgs(exclude, [seedsJson, limit, ...(withFresh ? [Math.floor(now / 1000) - STALE_PODCAST_DAYS * 86400] : [])])).all();
  let res;
  try { res = await run(fresh); }
  catch (e) {
    if (!fresh || !/no such column/i.test(String(e?.message))) throw e;
    res = await run(false);
  }
  return (res.results || []).map(record);
}

/** Because you boosted X: up to BECAUSE_MAX rails, one per seed, each the
 *  seed's neighbours sharing two or more boosters with it, minus the
 *  member's seeds. Reed's call, 2026-10-18: five of these rails, one per
 *  show, in place of the boost rows the homepage's foot carried.
 *
 *  ⚠️ THE SEEDS ARE THE MEMBER'S SHOWS WITH THE MOST TO RECOMMEND, NOT THE
 *  MOST BOOSTED (Reed's call, 2026-10-22: "we should pick the biggest ones").
 *  Until then the rails were the five most-boosted seeds in boost order,
 *  which put a two-tile rail on the page beside a ten-tile one and left Reed
 *  asking why those five. Now the BECAUSE_POOL most-boosted seeds with
 *  neighbours are read, and the rails are picked greedily: the seed with
 *  the most neighbours not yet shown first, then the next, until five or
 *  until no seed has BECAUSE_MIN left. A rail under the floor is not shown.
 *
 *  ⚠️ A SHOW APPEARS ON ONE RAIL ONLY. The member's shows share an audience,
 *  so their neighbour lists overlap heavily; a neighbour is shown under the
 *  rail picked first and dropped from the rest, which is why the pick is
 *  re-counted after every rail rather than ordered once. */
const BECAUSE_MAX = 5;
const BECAUSE_MIN = 4;
const BECAUSE_POOL = 12;
async function becauseOf(env, hex, seedsJson, boosted, favorites, limit, exclude = null) {
  /* Two pools, the boosted seeds first (most boosted first) and then the
   * favorites not already among them (list order), each remembering which
   * it came from: the heading reads "Because you boosted X" or "Because you
   * follow X" (2026-11-07). The greedy pick below is blind to the pool; a
   * followed show with the most to show goes first. */
  const mine = [...boosted.slice(0, 50)];
  const whyOf = new Map(mine.map((g) => [g, "boosted"]));
  for (const g of favorites) if (!whyOf.has(g) && mine.length < 100) { mine.push(g); whyOf.set(g, "follow"); }
  if (!mine.length) return [];
  const { results: seeded } = await env.DB.prepare(
    `WITH mine AS (SELECT value AS guid, key AS ord FROM json_each(?1))
     SELECT mine.guid, mine.ord FROM mine
      WHERE EXISTS (SELECT 1 FROM show_similar s WHERE s.podcast_guid = mine.guid AND s.shared_boosters >= 2)
      ORDER BY mine.ord LIMIT ?2`
  ).bind(JSON.stringify(mine), BECAUSE_POOL).all();
  const seedGuids = (seeded || []).map((r) => r.guid);
  if (!seedGuids.length) return [];
  const perSeed = await Promise.all(seedGuids.map((seed) => Promise.all([
    env.DB.prepare(
      `WITH seeds AS (SELECT value AS guid FROM json_each(?1))
       SELECT ${TILE_COLS}, s.score AS score, s.shared_boosters AS shared
         FROM show_similar s JOIN podcasts p ON p.podcast_guid = s.other_guid
        WHERE s.podcast_guid = ?2 AND s.shared_boosters >= 2
          AND s.other_guid NOT IN (SELECT guid FROM seeds)
          AND COALESCE(p.title, '') <> ''${exclude ? EXCLUDE_SQL : ""}
        ORDER BY s.rank LIMIT ?3`
    ).bind(...exclusionArgs(exclude, [seedsJson, seed, limit])).all(),
    env.DB.prepare(`SELECT ${TILE_COLS} FROM podcasts p WHERE p.podcast_guid = ?`).bind(seed).all(),
  ])));
  const pool = perSeed
    .map(([{ results: rows }, { results: seedRow }], ord) => ({ ord, seed: seedRow?.[0], rows: rows || [] }))
    .filter((c) => c.seed);
  const shown = new Set();
  const out = [];
  while (out.length < BECAUSE_MAX && pool.length) {
    // The biggest rail left, counted against what earlier rails took; a tie
    // goes to the seed the member boosted more.
    for (const c of pool) c.fresh = c.rows.filter((r) => !shown.has(r.guid));
    pool.sort((a, b) => b.fresh.length - a.fresh.length || a.ord - b.ord);
    const pick = pool.shift();
    if (pick.fresh.length < BECAUSE_MIN) break;
    for (const r of pick.fresh) shown.add(r.guid);
    out.push({ seed: record(pick.seed), rows: pick.fresh.map(record), why: whyOf.get(pick.seed.guid) || "boosted" });
  }
  return out;
}

/** The whole answer for one member, the shape the endpoint returns. Also
 *  what /booster/<npub> renders as its #recommended section (2026-10-20,
 *  Reed's ask: a member with recommendations has a page here already, so
 *  the recommendations belong on it). `favorites` is empty there: the list
 *  is a Nostr event only the browser reads, and booster-page.js asks again
 *  with it. `hex` may be null for a favorites-only visitor (2026-11-07). */
export async function recommendationsFor(env, hex, favorites = [], limit = 10, exclude = null, songs = null, { noSingles = false } = {}) {
  const empty = { seeds: 0, sides: { podcast: 0, music: 0 }, podcasts: [], music: [], because: [], songs: [], because_songs: [] };
  if (hex && PUBLISHERS.includes(hex)) return empty;
  const { seeds, boosted } = await seedsOf(env, hex, favorites);
  if (!seeds.length) return empty;
  const seedsJson = JSON.stringify(seeds);
  // The album and podcast side see the feeds and artists alone: a request
  // whose list names only songs runs the statements it ran before.
  const showExclude = exclude && (exclude.hasFeeds || exclude.hasPublishers) ? exclude : null;
  const [podcasts, music, because, sides, songRows] = await Promise.all([
    recommendFor(env, seedsJson, false, limit, undefined, showExclude),
    recommendFor(env, seedsJson, true, limit, undefined, showExclude, noSingles),
    becauseOf(env, hex, seedsJson, boosted, favorites, limit, showExclude).catch((e) => { console.warn("[recommend] because", e?.message); return []; }),
    sidesOf(env, seedsJson).catch((e) => { console.warn("[recommend] sides", e?.message); return { podcast: 0, music: 0 }; }),
    recommendSongs(env, hex, { feeds: seeds, albumFavs: songs?.albumFavs ?? favorites, favItems: songs?.favItems ?? [] }, exclude, songs?.limit ?? SONGS_MAX, { becauseLimit: limit })
      .catch((e) => { console.warn("[recommend] songs", e?.message); return { songs: [], because: [] }; }),
  ]);
  return { seeds: seeds.length, sides, podcasts, music, because, songs: songRows.songs, because_songs: songRows.because };
}

/** How many seeds sit on each side of the medium split (the index's rows
 *  only; a guid the index does not hold counts nowhere). The homepage's
 *  carrot rail reads it to say what the member has not done yet: no podcast
 *  seed, "boost or follow a podcast"; no music seed, "favorite an album"
 *  (Reed's ask, 2026-11-08). */
async function sidesOf(env, seedsJson) {
  const { results } = await env.DB.prepare(
    `SELECT CASE WHEN COALESCE(medium, 'podcast') = 'music' THEN 'music' ELSE 'podcast' END AS side, COUNT(*) AS n
       FROM podcasts WHERE podcast_guid IN (SELECT value FROM json_each(?1)) GROUP BY side`,
  ).bind(seedsJson).all();
  const sides = { podcast: 0, music: 0 };
  for (const r of results ?? []) sides[r.side] = Number(r.n) || 0;
  return sides;
}

/** The body's `exclude`, cleaned: up to MAX_EXCLUDE guids of each kind,
 *  lowercased (the clause compares lowercased), bound as JSON arrays. Null
 *  with nothing usable, so the request runs as it did without one. Bad
 *  entries are dropped, not refused, as `favorites` are. */
export function excludeOf(body) {
  const ex = body?.exclude;
  if (!ex || typeof ex !== "object" || Array.isArray(ex)) return null;
  const clean = (a) => Array.isArray(a)
    ? [...new Set(a.filter((g) => typeof g === "string" && GUID.test(g)).map((g) => g.toLowerCase()))].slice(0, MAX_EXCLUDE)
    : [];
  const feeds = clean(ex.feeds);
  const publishers = clean(ex.publishers);
  // A song is its item UNDER its album (the app's rule), so a pair, never
  // the item guid alone.
  const seen = new Set();
  const items = [];
  for (const p of Array.isArray(ex.items) ? songPairs(ex.items) : []) {
    const k = `${p.feed.toLowerCase()}\n${p.item.toLowerCase()}`;
    if (seen.has(k) || items.length >= MAX_EXCLUDE) continue;
    seen.add(k);
    items.push([p.feed.toLowerCase(), p.item.toLowerCase()]);
  }
  if (!feeds.length && !publishers.length && !items.length) return null;
  return {
    feeds: JSON.stringify(feeds), publishers: JSON.stringify(publishers), items: JSON.stringify(items),
    hasFeeds: feeds.length > 0, hasPublishers: publishers.length > 0,
  };
}

/** `{feed, item}` entries, both guids well formed; anything else dropped. */
function songPairs(list) {
  return list.filter((p) => p && typeof p === "object" && !Array.isArray(p)
    && typeof p.feed === "string" && GUID.test(p.feed) && typeof p.item === "string" && GUID.test(p.item))
    .map((p) => ({ feed: p.feed, item: p.item }));
}

/** The body's favorites: feed guids favorited whole, and songs as {feed, item},
 *  MAX_FAVORITES in all. The album side's seeds are both kinds' feeds, which
 *  is what the site sent before it sent songs apart (feedGuidsOf). */
export function favoritesOf(body) {
  const raw = Array.isArray(body?.favorites) ? body.favorites : [];
  const albumFavs = raw.filter((g) => typeof g === "string" && GUID.test(g)).slice(0, MAX_FAVORITES);
  const favItems = songPairs(raw).slice(0, MAX_FAVORITES - albumFavs.length);
  const feeds = [...albumFavs];
  for (const s of favItems) if (!feeds.includes(s.feed)) feeds.push(s.feed);
  return { feeds, albumFavs, favItems };
}

export async function onRequestPost({ request, env }) {
  let body;
  try { body = await request.json(); }
  catch { return json(request, { error: "body must be JSON" }, { status: 400, cache: 0 }); }
  const hex = typeof body?.pubkey === "string" && body.pubkey ? toHexPubkey(body.pubkey) : null;
  if (typeof body?.pubkey === "string" && body.pubkey && !hex) return json(request, { error: "pubkey must be a hex pubkey or npub" }, { status: 400, cache: 0 });
  const limit = clampLimit(body?.limit, 10, 50);
  const { feeds: favorites, albumFavs, favItems } = favoritesOf(body);
  // A visitor with no key and no list has nothing to seed with.
  if (!hex && !favorites.length) return json(request, { error: "pubkey or favorites required" }, { status: 400, cache: 0 });
  const songs = { albumFavs, favItems, limit: clampLimit(body?.songs_limit, SONGS_MAX, SONGS_MAX) };
  // X-OB-Rows-Read: what this call cost on D1 (_shared/rows-read.js).
  const tally = { rows: 0 };
  const counted = { ...env, DB: countingDb(env.DB, tally) };
  const res = json(request, await recommendationsFor(counted, hex, favorites, limit, excludeOf(body), songs, { noSingles: body?.album_singles === false }), { cache: 0 });
  res.headers.set("X-OB-Rows-Read", String(tally.rows));
  return res;
}

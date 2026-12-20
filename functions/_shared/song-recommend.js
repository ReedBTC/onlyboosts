/* Songs Recommended For You: the `songs` half of POST /api/v1/recommend.
 *
 * Reed, 2026-12-19: "songs need to be made first class citizens ... they want
 * to be recommended songs, not albums." The homepage's music rail and the
 * owner's /booster#recommended list songs, and OnlyBoosts Radio (the Android
 * app) reads the same list for its For You station. One answer serves all
 * three, so it is UNCAPPED per album and per artist (Reed: "if you're talking
 * about like what the app sees, I don't think we have to have that
 * limitation"); the site's rails cap it themselves (recommend-rails.js,
 * `capSongs`).
 *
 * THE SEEDS. The songs the member boosted, counted through CREDITED: a boost
 * made while a song played inside an episode names the song too, and the
 * collector's song_similar counts those boosters on the song (OB-back,
 * 2026-12-19), so a seed here is exactly a song whose booster set holds this
 * member. That is a set of songs, never a total, so it does not break the rule
 * that a query about a person stays on `boosts`. Then the songs on their
 * favorites list, which only the browser (or the app) can read and hands over
 * as {feed, item}. Every seed is left out of the answer, and so is every song
 * of an album the member favorited whole.
 *
 * THREE SOURCES, IN ORDER, each filling what the one before left:
 *   1. song_similar: the collector's per-song neighbours by booster overlap
 *      (cosine; top 20 a song, songs with three or more boosters, daily),
 *      summed over the seed songs, the shows' floor of two (two seeds reach
 *      it, or one shares two boosters). ⚠️ THE TABLE IS NOT ON D1 UNTIL
 *      OB-back's change reaches main; until then the read throws "no such
 *      table" and the fill below is the whole answer (`neighbourSongs`).
 *   2. The album fill: show_similar's music neighbours of the member's seed
 *      feeds (the same floor), and their boosted songs not already listed,
 *      every album's best-sold song first, then every album's second, and so
 *      on. That is an ORDER, not a cap: every song can appear.
 *   3. The most boosted songs in the index (by boosters, then sats), with
 *      `because: null`, so a member with seeds always gets a list.
 * A member with no MUSIC seed gets no songs, so a podcast listener is shown
 * the hook that asks for one rather than the most boosted songs as theirs.
 *
 * Don't Recommend (docs/dont-recommend.md): `exclude.feeds` drops an album's
 * songs, `exclude.publishers` an artist's, `exclude.items` one song under its
 * album ({feed, item}, the app's rule: a song is its item under its album,
 * never the item guid alone). In SQL, before the LIMIT, in all three sources.
 *
 * Every statement opens with `/* songs *\/` so test-dont-recommend.mjs can
 * hold the endpoint's older statements byte-identical beside these. */
import { CREDITED } from "./credited.js";
import { capSongs } from "../../assets/js/song-caps.js";

export const SONGS_MAX = 100;
/** How many seed songs and seed feeds the queries take. */
const SEED_MAX = 500;
/** Albums the fill reads songs from. */
const FILL_ALBUMS = 60;
/* ⚠️ THE POPULAR FILL READS AT MOST POPULAR_WALK EPISODES. It walks
 * idx_episodes_boosters, where podcast episodes far outnumber songs: measured
 * on production 2026-12-19, the 10th song by boosters was the 88th episode,
 * the 40th the 607th, and the first 1,600 held 94. The walk is cut here so
 * one request never reads the table; a member it leaves short simply gets
 * fewer songs. */
const POPULAR_WALK = 3000;

const SONG_COLS = `e.item_guid, e.title, e.image, e.enclosure_url,
       e.total_sats, e.boost_count, e.booster_count,
       p.podcast_guid, p.title AS p_title, p.image AS p_image, p.artwork AS p_artwork,
       p.feed_url AS p_feed, p.medium AS p_medium, p.author AS p_author, p.publisher_guid AS p_publisher,
       p.track_count AS p_tracks`;

/* ?3 album favorites (feed guids), ?4 excluded feeds, ?5 excluded artists,
 * ?6 excluded songs ([feed, item] pairs), all lowercased by the caller but
 * ?3; ?7 the seed songs and every song an earlier source already took, so
 * each source's LIMIT counts only songs it can add. */
const SONG_FILTER = `
        AND COALESCE(p.medium, '') = 'music'
        AND COALESCE(e.title, '') <> ''
        AND e.item_guid NOT IN (SELECT value FROM json_each(?7))
        AND e.podcast_guid NOT IN (SELECT value FROM json_each(?3))
        AND LOWER(p.podcast_guid) NOT IN (SELECT value FROM json_each(?4))
        AND LOWER(COALESCE(p.publisher_guid, '')) NOT IN (SELECT value FROM json_each(?5))
        AND NOT EXISTS (SELECT 1 FROM json_each(?6) x
                         WHERE json_extract(x.value, '$[0]') = LOWER(e.podcast_guid)
                           AND json_extract(x.value, '$[1]') = LOWER(e.item_guid))`;

function songRecord(r, because) {
  return {
    guid: r.item_guid,
    title: r.title,
    img: r.image || r.p_image,
    url: r.enclosure_url || null,
    show: {
      guid: r.podcast_guid, title: r.p_title, img: r.p_image, art2: r.p_artwork || null,
      feed: r.p_feed, medium: r.p_medium || "music", author: r.p_author,
      publisher: r.p_publisher || null,
      // A one-track release (OB-app's flag, 2026-12-19): true only on a
      // track count of exactly 1; an unread count (NULL) is false.
      single: r.p_tracks === 1,
    },
    sats: r.total_sats, boosts: r.boost_count, boosters: r.booster_count,
    because,
  };
}

/** The songs the member boosted, most boosted first. */
async function boostedSongs(env, hex) {
  if (!hex) return [];
  const { results } = await env.DB.prepare(
    `/* songs */ SELECT b.item_guid AS item, b.podcast_guid AS feed, COUNT(DISTINCT b.event_id) AS n, MAX(b.created_at) AS last
       FROM ${CREDITED} b
       JOIN podcasts p ON p.podcast_guid = b.podcast_guid
      WHERE b.booster_pubkey = ?1 AND b.item_guid IS NOT NULL
        AND COALESCE(p.medium, '') = 'music'
      GROUP BY b.item_guid
      ORDER BY n DESC, last DESC
      LIMIT ?2`
  ).bind(hex, SEED_MAX).all();
  return (results || []).map((r) => ({ feed: r.feed, item: r.item }));
}

/** Source 1, song_similar. Its one reader: the shape OB-back confirmed on
 *  2026-12-19 is (item_guid, other_item_guid, podcast_guid,
 *  other_podcast_guid, score, shared_boosters, rank), keyed (item_guid, rank),
 *  indexed on other_item_guid. Absent table, no rows. */
async function neighbourSongs(env, seedItemsJson, args, limit) {
  try {
    const { results } = await env.DB.prepare(
      `/* songs */ WITH seeds AS (SELECT value AS item FROM json_each(?1)),
       pairs AS (
         SELECT s.other_item_guid AS guid, s.item_guid AS seed, s.score, s.shared_boosters,
                ROW_NUMBER() OVER (PARTITION BY s.other_item_guid ORDER BY s.score DESC, s.item_guid) AS rn
           FROM song_similar s JOIN seeds ON seeds.item = s.item_guid
          WHERE s.other_item_guid NOT IN (SELECT item FROM seeds)
       ),
       cands AS (
         SELECT guid, SUM(score) AS score, COUNT(*) AS via, MAX(CASE WHEN rn = 1 THEN seed END) AS seed
           FROM pairs GROUP BY guid
         HAVING COUNT(*) >= 2 OR MAX(shared_boosters) >= 2
       )
       SELECT ${SONG_COLS}, cands.score, cands.via, cands.seed, se.title AS seed_title, se.podcast_guid AS seed_feed
         FROM cands
         JOIN episodes e ON e.item_guid = cands.guid
         JOIN podcasts p ON p.podcast_guid = e.podcast_guid
         LEFT JOIN episodes se ON se.item_guid = cands.seed
        WHERE 1 = 1${SONG_FILTER}
        ORDER BY cands.score DESC, cands.via DESC, e.total_sats DESC, e.item_guid
        LIMIT ?2`
    ).bind(seedItemsJson, limit, ...args).all();
    return results || [];
  } catch (e) {
    if (/no such table/i.test(String(e?.message))) return [];
    throw e;
  }
}

/** Source 2, the album fill. */
async function albumFillSongs(env, seedFeedsJson, args, limit) {
  const { results } = await env.DB.prepare(
    `/* songs */ WITH seeds AS (SELECT value AS guid FROM json_each(?1)),
     pairs AS (
       SELECT s.other_guid AS guid, s.podcast_guid AS seed, s.score, s.shared_boosters,
              ROW_NUMBER() OVER (PARTITION BY s.other_guid ORDER BY s.score DESC, s.podcast_guid) AS rn
         FROM show_similar s JOIN seeds ON seeds.guid = s.podcast_guid
         JOIN podcasts ap ON ap.podcast_guid = s.other_guid
        WHERE s.other_guid NOT IN (SELECT guid FROM seeds)
          AND COALESCE(ap.medium, '') = 'music'
     ),
     albums AS (
       SELECT guid, SUM(score) AS score, MAX(CASE WHEN rn = 1 THEN seed END) AS seed
         FROM pairs GROUP BY guid
       HAVING COUNT(*) >= 2 OR MAX(shared_boosters) >= 2
       ORDER BY score DESC LIMIT ${FILL_ALBUMS}
     ),
     songs AS (
       SELECT ${SONG_COLS}, albums.score, albums.seed, sp.title AS seed_title,
              ROW_NUMBER() OVER (PARTITION BY e.podcast_guid ORDER BY e.total_sats DESC, e.item_guid) AS pos
         FROM albums
         JOIN podcasts p ON p.podcast_guid = albums.guid
         JOIN episodes e ON e.podcast_guid = albums.guid
         LEFT JOIN podcasts sp ON sp.podcast_guid = albums.seed
        WHERE 1 = 1${SONG_FILTER}
     )
     SELECT * FROM songs ORDER BY pos, score DESC, total_sats DESC, item_guid
     LIMIT ?2`
  ).bind(seedFeedsJson, limit, ...args).all();
  return results || [];
}

/** Source 3, the most boosted songs, off the first POPULAR_WALK episodes. */
async function popularSongs(env, args, limit) {
  const { results } = await env.DB.prepare(
    `/* songs */ SELECT ${SONG_COLS}
       FROM (SELECT item_guid, podcast_guid, title, image, enclosure_url, total_sats, boost_count, booster_count
               FROM episodes INDEXED BY idx_episodes_boosters
              ORDER BY booster_count DESC, total_sats DESC, item_guid
              LIMIT ?1) e
       JOIN podcasts p ON p.podcast_guid = e.podcast_guid
      WHERE 1 = 1${SONG_FILTER}
      ORDER BY e.booster_count DESC, e.total_sats DESC, e.item_guid
      LIMIT ?2`
  ).bind(POPULAR_WALK, limit, ...args).all();
  return results || [];
}

/**
 * The member's recommended songs.
 *
 * @param env
 * @param {string|null} hex        the member, or null for a favorites-only visitor
 * @param {object} seeds
 *   feeds       every seed feed of the album side (boosted shows, favorites,
 *               the feeds of favorited songs), the endpoint's own seed set
 *   albumFavs   feeds favorited whole: their songs are the member's already
 *   favItems    [{feed, item}] favorited songs
 * @param {object|null} exclude    { feeds, publishers, items } JSON strings, lowercased
 * @param {number} limit
 */
export async function recommendSongs(env, hex, seeds = {}, exclude = null, limit = SONGS_MAX, { becauseLimit = 0 } = {}) {
  const boosted = await boostedSongs(env, hex);
  const [songs, because] = await Promise.all([
    songList(env, boosted, seeds, exclude, limit),
    becauseLimit > 0 ? becauseSongs(env, boosted, seeds, exclude, becauseLimit) : [],
  ]);
  return { songs, because };
}

async function songList(env, boosted, { feeds = [], albumFavs = [], favItems = [] } = {}, exclude = null, limit = SONGS_MAX) {
  const favSet = new Set(favItems.map((s) => s.item));
  const feedOf = new Map([...boosted, ...favItems].map((s) => [s.item, s.feed]));
  const seedItems = [...new Set([...favItems.map((s) => s.item), ...boosted.map((s) => s.item)])].slice(0, SEED_MAX);
  const seedFeeds = [...new Set([...feeds, ...boosted.map((s) => s.feed).filter(Boolean)])].slice(0, SEED_MAX);
  if (!seedItems.length && !seedFeeds.length) return [];
  // A boosted song is music by construction; otherwise one seed feed must be.
  if (!boosted.length) {
    const music = await env.DB.prepare(
      `/* songs */ SELECT 1 AS music FROM podcasts
        WHERE podcast_guid IN (SELECT value FROM json_each(?1)) AND COALESCE(medium, '') = 'music' LIMIT 1`
    ).bind(JSON.stringify(seedFeeds)).first();
    if (!music) return [];
  }
  const favFeeds = new Set([...albumFavs, ...favItems.map((s) => s.feed)]);
  const fixed = [JSON.stringify(albumFavs), exclude?.feeds ?? "[]", exclude?.publishers ?? "[]", exclude?.items ?? "[]"];
  const out = [];
  const taken = new Set();
  // ?3..?7: the filter's binds, ?7 growing with every song taken.
  const args = () => [...fixed, JSON.stringify([...seedItems, ...taken])];
  const add = (r, because) => {
    if (out.length >= limit || taken.has(r.item_guid)) return;
    taken.add(r.item_guid);
    out.push(songRecord(r, because));
  };
  if (seedItems.length) {
    for (const r of await neighbourSongs(env, JSON.stringify(seedItems), args(), limit)) {
      add(r, { kind: favSet.has(r.seed) ? "favorite" : "boost", feed: r.seed_feed ?? feedOf.get(r.seed) ?? null, item: r.seed, title: r.seed_title ?? null });
    }
  }
  if (out.length < limit && seedFeeds.length) {
    for (const r of await albumFillSongs(env, JSON.stringify(seedFeeds), args(), limit - out.length)) {
      add(r, { kind: favFeeds.has(r.seed) ? "favorite" : "boost", feed: r.seed, title: r.seed_title ?? null });
    }
  }
  if (out.length < limit) {
    for (const r of await popularSongs(env, args(), limit - out.length)) add(r, null);
  }
  return out;
}

/* ── Because You Boosted <song> (Reed, 2026-12-19: "Because you boosted X
 * Rails, that should be as songs, not as albums ... Switch those to songs").
 *
 * THE SEED IS A SONG: one the member boosted (most boosted first, a
 * time-split credit included), then one on their favorites list (`why`
 * 'follow', which the heading words "favorited"). An album boosted with no
 * song named is NOT a seed here: the heading would name a song the member
 * never boosted. Its music still seeds Songs Recommended For You.
 *
 * A seed's rail: its song_similar neighbours sharing two or more boosters
 * (the Because floor; absent table, none), then the songs of the albums
 * similar to the seed's album at the same floor, every album's best first.
 * Left out, as everywhere: the member's seed songs, every song of an album
 * favorited whole, and Don't Recommend's albums, artists and songs.
 *
 * THE PICK IS THE SHOWS' (becauseOf in recommend.js), counted on what a
 * CAPPED rail shows (song-caps.js, Reed: the caps are the homepage rails'):
 * of up to BECAUSE_POOL seeds that have neighbours, the rail with the most
 * songs not already shown goes first, recounted after every rail, BECAUSE_MIN
 * or more, BECAUSE_MAX rails. A song is on one rail only. Three statements
 * for the lot, not two per seed. */
const BECAUSE_MAX = 5;
const BECAUSE_MIN = 4;
const BECAUSE_POOL = 12;
const BECAUSE_FILL_PER_ALBUM = 2;

async function becauseSongs(env, boosted, { albumFavs = [], favItems = [] } = {}, exclude = null, limit = 10) {
  const why = new Map();
  for (const s of boosted.slice(0, 50)) why.set(s.item, "boosted");
  for (const s of favItems) if (!why.has(s.item) && why.size < 100) why.set(s.item, "follow");
  if (!why.size) return [];
  const mine = [...why.keys()];
  const seedItems = [...new Set([...favItems.map((s) => s.item), ...boosted.map((s) => s.item)])].slice(0, SEED_MAX);
  const args = [JSON.stringify(albumFavs), exclude?.feeds ?? "[]", exclude?.publishers ?? "[]", exclude?.items ?? "[]", JSON.stringify(seedItems)];
  const pick = (withSongs) => env.DB.prepare(
    `/* songs */ WITH mine AS (SELECT value AS item, key AS ord FROM json_each(?1))
     SELECT mine.item, mine.ord, e.title, e.podcast_guid AS feed, p.title AS album
       FROM mine
       JOIN episodes e ON e.item_guid = mine.item
       JOIN podcasts p ON p.podcast_guid = e.podcast_guid
      WHERE COALESCE(p.medium, '') = 'music' AND COALESCE(e.title, '') <> ''
        AND (${withSongs ? "EXISTS (SELECT 1 FROM song_similar s WHERE s.item_guid = mine.item AND s.shared_boosters >= 2) OR " : ""}EXISTS (SELECT 1 FROM show_similar ss WHERE ss.podcast_guid = e.podcast_guid AND ss.shared_boosters >= 2))
      ORDER BY mine.ord
      LIMIT ?2`
  ).bind(JSON.stringify(mine), BECAUSE_POOL).all();
  let seeded;
  let haveSongs = true;
  try { seeded = (await pick(true)).results || []; }
  catch (e) {
    if (!/no such table/i.test(String(e?.message))) throw e;
    haveSongs = false;
    seeded = (await pick(false)).results || [];
  }
  if (!seeded.length) return [];
  const poolJson = JSON.stringify(seeded.map((r) => r.item));
  const [near, fill] = await Promise.all([
    haveSongs ? env.DB.prepare(
      `/* songs */ WITH pool AS (SELECT value AS item FROM json_each(?1))
       SELECT s.item_guid AS seed, s.rank AS r, ${SONG_COLS}
         FROM pool
         JOIN song_similar s ON s.item_guid = pool.item
         JOIN episodes e ON e.item_guid = s.other_item_guid
         JOIN podcasts p ON p.podcast_guid = e.podcast_guid
        WHERE s.shared_boosters >= 2 AND s.rank <= ?2${SONG_FILTER}
        ORDER BY s.item_guid, s.rank`
    ).bind(poolJson, 20, ...args).all().then((r) => r.results || []).catch((e) => {
      if (/no such table/i.test(String(e?.message))) return [];
      throw e;
    }) : [],
    env.DB.prepare(
      `/* songs */ WITH pool AS (SELECT value AS item FROM json_each(?1)),
       albums AS (
         SELECT pool.item AS seed, ss.other_guid AS guid, ss.rank AS arank
           FROM pool
           JOIN episodes se ON se.item_guid = pool.item
           JOIN show_similar ss ON ss.podcast_guid = se.podcast_guid
          WHERE ss.shared_boosters >= 2
       ),
       songs AS (
         SELECT albums.seed, albums.arank, ${SONG_COLS},
                ROW_NUMBER() OVER (PARTITION BY albums.seed, e.podcast_guid ORDER BY e.total_sats DESC, e.item_guid) AS pos
           FROM albums
           JOIN podcasts p ON p.podcast_guid = albums.guid
           JOIN episodes e ON e.podcast_guid = albums.guid
          WHERE 1 = 1${SONG_FILTER}
       )
       SELECT * FROM songs WHERE pos <= ?2 ORDER BY seed, pos, arank, item_guid`
    ).bind(poolJson, BECAUSE_FILL_PER_ALBUM, ...args).all().then((r) => r.results || []),
  ]);
  const rowsOf = new Map(seeded.map((r) => [r.item, []]));
  for (const r of [...near, ...fill]) {
    const list = rowsOf.get(r.seed);
    if (list && !list.some((x) => x.guid === r.item_guid)) list.push(songRecord(r, null));
  }
  const pool = seeded.map((r) => ({
    ord: Number(r.ord),
    seed: { guid: r.item, title: r.title, feed: r.feed, album: r.album, medium: "music" },
    why: why.get(r.item) || "boosted",
    rows: rowsOf.get(r.item) || [],
  }));
  const shown = new Set();
  const out = [];
  while (out.length < BECAUSE_MAX && pool.length) {
    for (const c of pool) c.fresh = capSongs(c.rows.filter((r) => !shown.has(r.guid)), { max: limit });
    pool.sort((a, b) => b.fresh.length - a.fresh.length || a.ord - b.ord);
    const next = pool.shift();
    if (next.fresh.length < BECAUSE_MIN) break;
    for (const r of next.fresh) shown.add(r.guid);
    out.push({ seed: next.seed, why: next.why, rows: next.fresh });
  }
  return out;
}

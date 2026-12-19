// Playlists, phase one (Reed, 2026-12-18): the reads behind /playlists,
// /playlist/<guid>, /api/v1/playlists, the homepage rail and /booster's
// #playlists section. docs/playlists.md is the authority.
//
// THE DATA. The collector (OB-back) reads every source in playlists.json at
// the repo root, the same playlists Boost Me Bitch lists, and writes two
// tables to D1:
//
//   playlists       one row per playlist feed (musicL), keyed by its channel
//                   podcast:guid; `gone` = 1 once the feed answers 404/410
//   playlist_items  its songs in feed order (position), each with the song's
//                   own feed_guid / item_guid and display fields for the songs
//                   our episodes table does not hold (most of them)
//
// Songs in an excluded show are left out by the collector; the edge filters
// excludes.json once more, as every Podcast Index read does.
//
// ⚠️ UNTIL THE COLLECTOR'S FIRST SYNC THE TABLES DO NOT EXIST. Every read here
// treats "no such table" as an honest empty answer, never a 500: /playlists
// says there are none yet, the rail renders nothing, /booster has no section.
//
// ⚠️ THE FIGURES ARE COMPUTED ONCE AND KEPT IN KV, NEVER PER VIEW. A
// playlist's figures are the Nostr boosts on its songs: every playlist's
// distinct songs joined to the credited boosts, about 13,900 items across 41
// playlists (OB-back, 2026-12-18). That is the chartTable arrangement
// (functions/_shared/feed-rank.js): one table for all playlists, served from
// KV, refreshed in the background when it is older than PLAYLIST_TTL_SECS,
// with a lock key so a burst at expiry refreshes once. /playlists, the rail
// and the /playlist header all read the same table. Crawlers multiplied by
// big reads tripled D1's reads the week this was built, so no page view runs
// the join. The table records the rows the compute read (`rows_read`, D1's
// own meta) so the cost is measured, not guessed.
import { CREDITED, CREDIT_ROW_COLS, CREDIT_ROW_JOINS } from "./credited.js";
import { excludedGuids } from "./podcast-index.js";
import { npubEncode } from "../../assets/js/mention-search.js";
import { comparePlaylists, PLAYLIST_ORDERS } from "../../assets/js/playlist-row.js";

/* Hours, per the brief: a playlist changes weekly at most (Chad's on Mondays,
   podtunes' on Fridays), and a boost moves a playlist's figure by a few sats
   out of thousands. The KV entry outlives the logical TTL so a stale copy is
   there to serve while it refreshes. */
export const PLAYLIST_TTL_SECS = 6 * 3600;
const PLAYLIST_KV_TTL_SECS = 48 * 3600;
const PLAYLIST_LOCK_SECS = 120;
const PLAYLIST_CACHE_VERSION = 1;
export const PLAYLIST_TABLE_KEY = `playlists:v${PLAYLIST_CACHE_VERSION}:table`;

/* The two orders Reed is comparing (2026-12-18): the combined sats on a
   playlist's songs, which favours the long lists, and the sats per song,
   which favours short lists of hits. `total` is the default. */
export const PLAYLIST_SORTS = Object.fromEntries(PLAYLIST_ORDERS);
export const DEFAULT_PLAYLIST_SORT = "total";
export function playlistSortOf(raw) {
  return Object.prototype.hasOwnProperty.call(PLAYLIST_SORTS, raw) ? raw : DEFAULT_PLAYLIST_SORT;
}

/* A page of songs on /playlist/<guid>: the edge renders the first page and
   the rest load in place from /api/v1/playlists/<guid>?after=<position>. A
   keyset on position, never OFFSET, so a later page reads only its rows. */
export const SONGS_PAGE = 100;
export const GUID_MAX = 200;

export function isMissingTable(err) {
  return /no such table/i.test(String(err?.message || err));
}

/* A D1 that has not taken round two's schema (OB-back's playlist_windows, the
   section and channel columns) answers "no such table" for the one and "no
   such column" for the others. Either means: read the round-one shape. */
export function isMissingSchema(err) {
  return /no such (table|column)/i.test(String(err?.message || err));
}

/* ── The sources, off playlists.json ────────────────────────────────────── */

let sourcesMemo = null;
let sourcesAt = 0;
const SOURCES_TTL_MS = 5 * 60 * 1000;

/** key → { key, name, kind, makeUrl } for every source in playlists.json. */
export async function playlistSources(env) {
  if (sourcesMemo && Date.now() - sourcesAt < SOURCES_TTL_MS) return sourcesMemo;
  const out = new Map();
  try {
    const r = await env?.ASSETS?.fetch(new Request("https://onlyboosts.social/playlists.json"));
    if (r?.ok) {
      const data = await r.json();
      for (const s of Array.isArray(data?.sources) ? data.sources : []) {
        if (typeof s?.key === "string" && typeof s?.name === "string") {
          out.set(s.key, { key: s.key, name: s.name, kind: s.kind || null, makeUrl: typeof s.makeUrl === "string" ? s.makeUrl : null });
        }
      }
    }
  } catch (err) {
    console.warn("[playlists] sources not read", err);
    return out;
  }
  sourcesMemo = out;
  sourcesAt = Date.now();
  return out;
}

/* The credit line's words for a source: "Made on v4vmusic.com", "Curated by
   ChadF". A curated source is named for its curator, never "Made on". */
export function creditFor(source) {
  if (!source) return null;
  if (source.kind === "publisher") return source.name;
  return `Made on ${source.name}`;
}

/* ── The table ─────────────────────────────────────────────────────────── */

/* Every playlist that is not gone, with the Nostr boosts on its songs. A
   song is matched by item_guid, the key our episodes table and every page
   use for a song (an episode's PK); a feed_guid pair would miss a song whose
   album was merged into another guid. DISTINCT per playlist, so a song
   listed twice counts once. */
export const PLAYLIST_ROWS_SQL = `
  SELECT p.playlist_guid AS guid, p.feed_url, p.title, p.description, p.author,
         p.image, p.link, p.source, p.source_page, p.owner_pubkey,
         p.song_count, p.updated
    FROM playlists p
   WHERE COALESCE(p.gone, 0) = 0`;

export const PLAYLIST_FIGURES_SQL = `
  SELECT s.playlist_guid AS guid,
         COALESCE(SUM(b.sats), 0) AS sats,
         COUNT(DISTINCT b.event_id) AS boosts,
         COUNT(DISTINCT b.booster_pubkey) AS boosters,
         COUNT(DISTINCT b.item_guid) AS boosted_songs
    FROM (SELECT DISTINCT pi.playlist_guid, pi.item_guid
            FROM playlist_items pi
            JOIN playlists p ON p.playlist_guid = pi.playlist_guid
           WHERE COALESCE(p.gone, 0) = 0 AND pi.item_guid IS NOT NULL) s
    JOIN ${CREDITED} b ON b.item_guid = s.item_guid
   GROUP BY s.playlist_guid`;

/* The figures for one playlist as a row of the table: avg is sats per song
   over the songs the feed lists (song_count, which the collector counts after
   the exclusions), so a playlist with no song has no average. */
export function tableRow(p, f, sources) {
  const src = sources.get(p.source) || null;
  const songs = Number(p.song_count) || 0;
  const sats = Number(f?.sats) || 0;
  return {
    guid: p.guid,
    title: p.title || null,
    author: p.author || null,
    img: p.image || null,
    feed: p.feed_url || null,
    source: p.source || null,
    source_name: src ? src.name : null,
    credit: creditFor(src),
    source_page: p.source_page || null,
    make_url: src ? src.makeUrl : null,
    owner_npub: npubEncode(p.owner_pubkey) || null,
    songs,
    updated: Number(p.updated) || null,
    sats,
    boosts: Number(f?.boosts) || 0,
    boosters: Number(f?.boosters) || 0,
    boosted_songs: Number(f?.boosted_songs) || 0,
    avg: songs ? Math.round(sats / songs) : 0,
  };
}

/** Computes the table: `{ t, rows, rows_read, missing }`. */
export async function computePlaylistTable(env) {
  const t = Math.floor(Date.now() / 1000);
  let lists, figures;
  try {
    [lists, figures] = await Promise.all([
      env.DB.prepare(PLAYLIST_ROWS_SQL).all(),
      env.DB.prepare(PLAYLIST_FIGURES_SQL).all(),
    ]);
  } catch (err) {
    if (isMissingTable(err)) return { t, rows: [], rows_read: 0, missing: true };
    throw err;
  }
  const sources = await playlistSources(env);
  const byGuid = new Map((figures.results || []).map((f) => [f.guid, f]));
  const rows = (lists.results || []).map((p) => tableRow(p, byGuid.get(p.guid), sources));
  const rowsRead = (Number(lists.meta?.rows_read) || 0) + (Number(figures.meta?.rows_read) || 0);
  console.log(`[playlists] table computed: ${rows.length} playlists, ${rowsRead} rows read`);
  return { t, rows, rows_read: rowsRead, missing: false };
}

/* KV: the chart table's namespace choice (CHART_KV, else the oracle's
   SIGN_RATELIMIT; keys `playlists:` sit beside `chart:` and `rl:`). */
export function playlistCacheOf(context) {
  const env = context?.env || {};
  const kv = env.CHART_KV || env.SIGN_RATELIMIT || null;
  const usable = kv && typeof kv.get === "function" && typeof kv.put === "function";
  return {
    kv: usable ? kv : null,
    waitUntil: typeof context?.waitUntil === "function" ? context.waitUntil.bind(context) : null,
  };
}

async function refresh(env, kv, background) {
  if (background) {
    const lock = `${PLAYLIST_TABLE_KEY}:lock`;
    if (await kv.get(lock).catch(() => null)) return null;
    await kv.put(lock, "1", { expirationTtl: PLAYLIST_LOCK_SECS }).catch(() => {});
  }
  const table = await computePlaylistTable(env);
  // A missing table is not kept: the first sync must show at once, not
  // hours later.
  if (!table.missing) {
    await kv.put(PLAYLIST_TABLE_KEY, JSON.stringify(table), { expirationTtl: PLAYLIST_KV_TTL_SECS }).catch((err) => {
      console.warn("[playlists] cache put failed", err);
    });
  }
  return table;
}

/** The table, from KV when there is one. Never throws: a failure is an
 *  empty table with `failed: true`, which every surface renders honestly. */
export async function playlistTable(context) {
  const env = context?.env || {};
  const { kv, waitUntil } = playlistCacheOf(context);
  try {
    if (!kv) return await computePlaylistTable(env);
    let hit = null;
    try {
      hit = await kv.get(PLAYLIST_TABLE_KEY, { type: "json", cacheTtl: 60 });
    } catch (err) {
      console.warn("[playlists] cache get failed", err);
    }
    if (hit && Array.isArray(hit.rows) && Number.isFinite(hit.t)) {
      if (Math.floor(Date.now() / 1000) - hit.t > PLAYLIST_TTL_SECS) {
        const p = refresh(env, kv, true).catch((err) => console.warn("[playlists] refresh failed", err));
        if (waitUntil) waitUntil(p); else await p;
      }
      return hit;
    }
    return await refresh(env, kv, false);
  } catch (err) {
    console.warn("[playlists] table failed", err);
    return { t: Math.floor(Date.now() / 1000), rows: [], rows_read: 0, missing: false, failed: true };
  }
}

/* The table's rows in one of the two orders, excluded playlists out. The
   comparator is playlist-row.js's, which the browser re-sorts with, so a
   switched order and a reloaded one agree. */
export function sortPlaylists(rows, sort, excluded = new Set()) {
  return rows
    .filter((r) => r && r.guid && !excluded.has(r.guid))
    .slice()
    .sort(comparePlaylists(playlistSortOf(sort)));
}

/** The sorted list every surface reads: `{ rows, missing, failed, t }`. */
export async function playlistList(context, sort) {
  const table = await playlistTable(context);
  const excluded = await excludedGuids(context?.env);
  return { ...table, rows: sortPlaylists(table.rows || [], sort, excluded) };
}

/* ── One playlist ───────────────────────────────────────────────────────── */

export const PLAYLIST_ONE_SQL = `
  SELECT playlist_guid AS guid, feed_url, title, description, author, image, link,
         source, source_page, owner_pubkey, value_json, song_count, updated, fetched_at, gone,
         source_feed, language
    FROM playlists WHERE playlist_guid = ?`;
// Before OB-back's round-two columns: the same row, the channel facts null.
const PLAYLIST_ONE_SQL_V1 = PLAYLIST_ONE_SQL.replace("gone,\n         source_feed, language", "gone,\n         NULL AS source_feed, NULL AS language");

/* A page of songs, in feed order, after a position. Each song is joined to
   our own rows where we have it (the song's figures, its album's art and
   feed); otherwise the collector's display fields stand. The album guid the
   Boost button pays is the episode row's when we hold the song (the guid D1
   counts it under), else the playlist's own feedGuid for it. */
export const PLAYLIST_SONGS_SQL = `
  SELECT pi.position, pi.feed_guid, pi.item_guid, pi.feed_url, pi.medium,
         pi.item_title, pi.item_image, pi.album_title, pi.author, pi.duration,
         pi.section, pi.section_purpose,
         e.item_guid AS e_guid, e.title AS e_title, e.image AS e_image, e.podcast_guid AS e_show,
         e.total_sats, e.boost_count, e.booster_count,
         pc.title AS p_title, pc.image AS p_image, pc.artwork AS p_art2,
         pc.feed_url AS p_feed, pc.medium AS p_medium, pc.author AS p_author
    FROM playlist_items pi
    LEFT JOIN episodes e ON e.item_guid = pi.item_guid
    LEFT JOIN podcasts pc ON pc.podcast_guid = COALESCE(e.podcast_guid, pi.feed_guid)
   WHERE pi.playlist_guid = ? AND pi.position > ?
   ORDER BY pi.position
   LIMIT ?`;
/* The same page on a D1 without the section columns (before OB-back's
   round-two schema): every song reads as having no section. */
const PLAYLIST_SONGS_SQL_V1 = PLAYLIST_SONGS_SQL.replace(
  "pi.section, pi.section_purpose,", "NULL AS section, NULL AS section_purpose,");

/* The section a page opens inside: the label of the song just before
   `after`, so a page that starts mid-section can name the section it
   continues (Chad's "166th Edition" headers, round two). */
const SECTION_BEFORE_SQL = `
  SELECT section, section_purpose FROM playlist_items
   WHERE playlist_guid = ? AND position <= ?
   ORDER BY position DESC LIMIT 1`;

/** A song row → the record the page and the API both render. */
export function songRecord(r) {
  const inIndex = r.e_guid != null;
  const showGuid = r.e_show || r.feed_guid || null;
  const medium = r.p_medium || r.medium || null;
  return {
    position: Number(r.position),
    guid: r.item_guid || null,
    // A song nothing has named yet (the collector's display pass fills them
    // from the songs' own feeds) still gets a line: its album, else plainly
    // unknown, never an empty row.
    title: r.e_title || r.item_title || r.album_title || "Unknown song",
    img: r.e_image || r.item_image || r.p_image || null,
    in_index: inIndex,
    sats: inIndex ? Number(r.total_sats) || 0 : null,
    boosts: inIndex ? Number(r.boost_count) || 0 : null,
    boosters: inIndex ? Number(r.booster_count) || 0 : null,
    // Chad's section headers (`<podcast:txt purpose="episode">` or
    // "playcount" between the remoteItems): the label this song sits under,
    // or null. The page prints a heading wherever it changes.
    section: typeof r.section === "string" && r.section.trim() ? r.section.trim() : null,
    section_purpose: r.section_purpose === "episode" || r.section_purpose === "playcount" ? r.section_purpose : null,
    show: {
      guid: showGuid,
      title: r.p_title || r.album_title || null,
      img: r.p_image || null,
      art2: r.p_art2 || null,
      feed: r.p_feed || r.feed_url || null,
      medium,
      author: r.p_author || r.author || null,
    },
  };
}

/** One playlist row, or null; `{ missing: true }` when the table is absent. */
export async function playlistByGuid(env, guid) {
  try {
    return await env.DB.prepare(PLAYLIST_ONE_SQL).bind(guid).first();
  } catch (err) {
    if (isMissingTable(err)) return { missing: true };
    if (!/no such column/i.test(String(err?.message || err))) throw err;
    return await env.DB.prepare(PLAYLIST_ONE_SQL_V1).bind(guid).first();
  }
}

/** A page of songs after `after` (a position), excluded songs out.
 *  `{ songs, next, section_before }`: `next` is the position to ask after,
 *  or null at the end; `section_before` is the section the page continues
 *  (the label of the last song before it), null on a first page or a page
 *  that opens on a new section. */
export async function playlistSongs(env, guid, { after = -1, limit = SONGS_PAGE } = {}) {
  let results, before = null;
  try {
    ({ results } = await env.DB.prepare(PLAYLIST_SONGS_SQL).bind(guid, after, limit).all());
    if (after >= 0) before = await env.DB.prepare(SECTION_BEFORE_SQL).bind(guid, after).first();
  } catch (err) {
    if (!/no such column/i.test(String(err?.message || err))) throw err;
    ({ results } = await env.DB.prepare(PLAYLIST_SONGS_SQL_V1).bind(guid, after, limit).all());
    before = null;
  }
  const rows = results || [];
  const excluded = await excludedGuids(env);
  const songs = rows
    .filter((r) => !excluded.has(r.item_guid) && !excluded.has(r.feed_guid) && !excluded.has(r.e_show))
    .map(songRecord);
  const next = rows.length === limit ? Number(rows[rows.length - 1].position) : null;
  const sectionBefore = typeof before?.section === "string" && before.section.trim() ? before.section.trim() : null;
  return { songs, next, section_before: sectionBefore };
}

/* ── The songs as the boosts see them ──────────────────────────────────────
   Every query below takes the playlist's songs as one DISTINCT set of item
   guids (a song listed twice counts once), the set its chart figures are
   computed over, and filters the credited rows on it in a WHERE: the pushdown
   credited.js describes keeps each arm of the UNION on its item index. */
const SONG_SET = `SELECT DISTINCT item_guid FROM playlist_items
   WHERE playlist_guid = ? AND item_guid IS NOT NULL`;

/* The drawer on a /music/playlists card: the songs boosted in the card's
   range, by what they took, with the figures of that range (episode_windows
   for 1w/1m/1y, the episodes columns for all time, the follow set's own
   boosts for Follows). The rows are what the card's own figures were
   computed over, the artist drawer's rule one tier over. */
export const DRAWER_SONGS = 50;
/* A boosted song has an episodes row (every row there comes from a boost),
   so the display fields come from it and its album; the playlist's own
   display fields are not joined back, which would cost a lookup per row. */
const DRAWER_COLS = `e.title AS e_title, COALESCE(e.podcast_guid, x.b_show) AS show_guid,
         pc.title AS p_title, pc.author AS p_author, pc.medium AS p_medium`;
const DRAWER_JOINS = `
    LEFT JOIN episodes e ON e.item_guid = x.item_guid
    LEFT JOIN podcasts pc ON pc.podcast_guid = COALESCE(e.podcast_guid, x.b_show)`;

export function drawerSongsSql(range, followsIn, cutoff) {
  if (followsIn) {
    return `
  SELECT x.*, ${DRAWER_COLS}
    FROM (SELECT b.item_guid, MIN(b.podcast_guid) AS b_show,
                 COALESCE(SUM(b.sats), 0) AS sats, COUNT(DISTINCT b.event_id) AS boosts,
                 COUNT(DISTINCT b.booster_pubkey) AS boosters
            FROM ${CREDITED} b
           WHERE b.item_guid IN (${SONG_SET})
             AND b.booster_pubkey IN (${followsIn})${cutoff ? "\n             AND b.created_at >= ?" : ""}
           GROUP BY b.item_guid) x${DRAWER_JOINS}
   ORDER BY x.sats DESC, x.boosts DESC, x.item_guid
   LIMIT ?`;
  }
  if (range === "all") {
    return `
  SELECT x.*, ${DRAWER_COLS}
    FROM (SELECT e0.item_guid, e0.podcast_guid AS b_show, COALESCE(e0.total_sats, 0) AS sats,
                 COALESCE(e0.boost_count, 0) AS boosts, COALESCE(e0.booster_count, 0) AS boosters
            FROM episodes e0
           WHERE e0.item_guid IN (${SONG_SET}) AND COALESCE(e0.boost_count, 0) > 0) x${DRAWER_JOINS}
   ORDER BY x.sats DESC, x.boosts DESC, x.item_guid
   LIMIT ?`;
  }
  return `
  SELECT x.*, ${DRAWER_COLS}
    FROM (SELECT w.item_guid, w.b_podcast_guid AS b_show, w.total_sats AS sats,
                 w.boost_count AS boosts, w.booster_count AS boosters
            FROM episode_windows w
           WHERE w.range = ? AND w.item_guid IN (${SONG_SET})) x${DRAWER_JOINS}
   ORDER BY x.sats DESC, x.boosts DESC, x.item_guid
   LIMIT ?`;
}

/** The drawer's rows: `{ songs, rows_read }`, excluded songs out. */
export async function playlistBoostedSongs(env, guid, { range = "all", followsIn = null, cutoff = null, limit = DRAWER_SONGS } = {}) {
  const sql = drawerSongsSql(range, followsIn, cutoff);
  const args = [];
  if (followsIn) { args.push(guid); if (cutoff) args.push(cutoff); }
  else if (range === "all") args.push(guid);
  else args.push(range, guid);
  args.push(limit);
  const r = await env.DB.prepare(sql).bind(...args).all();
  const excluded = await excludedGuids(env);
  const songs = (r.results || [])
    .filter((x) => !excluded.has(x.item_guid) && !excluded.has(x.show_guid))
    .map((x) => ({
      guid: x.item_guid,
      title: x.e_title || "Unknown song",
      in_index: x.e_title != null,
      album: x.p_title || null,
      artist: x.p_author || null,
      sats: Number(x.sats) || 0,
      boosts: Number(x.boosts) || 0,
      boosters: Number(x.boosters) || 0,
    }));
  return { songs, rows_read: Number(r.meta?.rows_read) || 0 };
}

/* The page's two boost sections, the album page's, over the playlist's songs.
   #community: everyone who boosted one of its songs, ranked by sats sent to
   them, all time (renderSupporters' row shape). #boosts: the newest boosts on
   its songs (renderBoosts' row shape, `b.client_id` selected like all four
   detail pages, p_title so the row names the album beside the song). */
export const PLAYLIST_BOOSTS_SHOWN = 50;
export const PLAYLIST_COMMUNITY_SQL = `
  SELECT b.booster_pubkey, b.booster_npub,
         SUM(COALESCE(b.sats, 0)) AS sats,
         COUNT(DISTINCT b.event_id) AS boosts,
         pr.name, pr.display_name, pr.picture
    FROM ${CREDITED} b
    LEFT JOIN profiles pr ON pr.pubkey = b.booster_pubkey
   WHERE b.item_guid IN (${SONG_SET})
   GROUP BY b.booster_pubkey
   ORDER BY sats DESC, boosts DESC, b.booster_pubkey
   LIMIT 500`;
export const PLAYLIST_BOOSTS_SQL = `
  SELECT b.event_id, b.booster_pubkey, b.booster_npub, b.created_at,
         ${CREDIT_ROW_COLS},
         b.item_guid, b.podcast_guid, b.message, b.client_id,
         e.title AS e_title, e.episode_number AS e_num,
         p.title AS p_title,
         pr.name AS pr_name, pr.display_name AS pr_dname, pr.picture AS pr_pic
    FROM ${CREDITED} b
    LEFT JOIN episodes e ON e.item_guid = b.item_guid
    LEFT JOIN podcasts p ON p.podcast_guid = b.podcast_guid
    LEFT JOIN profiles pr ON pr.pubkey = b.booster_pubkey${CREDIT_ROW_JOINS}
   WHERE b.item_guid IN (${SONG_SET})
   ORDER BY b.created_at DESC, b.event_id DESC
   LIMIT ?`;

/** `{ community, boosts, rows_read }` for the page. */
export async function playlistBoostSections(env, guid, { limit = PLAYLIST_BOOSTS_SHOWN } = {}) {
  const [c, b] = await Promise.all([
    env.DB.prepare(PLAYLIST_COMMUNITY_SQL).bind(guid).all(),
    env.DB.prepare(PLAYLIST_BOOSTS_SQL).bind(guid, limit).all(),
  ]);
  return {
    community: c.results || [],
    boosts: b.results || [],
    rows_read: { community: Number(c.meta?.rows_read) || 0, boosts: Number(b.meta?.rows_read) || 0 },
  };
}

/** The playlists one person made (owner_pubkey), table order. */
export async function playlistsOwnedBy(context, hex) {
  const npub = npubEncode(hex);
  if (!npub) return [];
  const { rows } = await playlistList(context, DEFAULT_PLAYLIST_SORT);
  return rows.filter((r) => r.owner_npub === npub);
}

/* ── The channel value block, for display only ──────────────────────────── */

/* The collector stores the channel's <podcast:value> as JSON. The shape is
   read defensively: an object with a recipients list under any of the names
   the namespace and the collector might use. Each recipient keeps its name
   and its share of the splits; an address is never printed. Nothing here is
   ever paid: a song's Boost pays that song's own value block. */
export function valueRecipients(valueJson) {
  let v = valueJson;
  if (typeof v === "string") {
    try { v = JSON.parse(v); } catch { return []; }
  }
  if (Array.isArray(v)) v = v[0];
  if (!v || typeof v !== "object") return [];
  const list = [v.recipients, v.valueRecipients, v.valueRecipient, v.destinations].find(Array.isArray) || [];
  const rows = list
    .filter((r) => r && typeof r === "object")
    .map((r) => ({ name: typeof r.name === "string" ? r.name.trim() : "", split: Number(r.split) || 0, fee: r.fee === true || r.fee === "true" }))
    .filter((r) => r.split > 0 && !r.fee);
  const total = rows.reduce((s, r) => s + r.split, 0);
  return rows.map((r) => ({ name: r.name || "Unnamed recipient", pct: total ? Math.round((r.split / total) * 1000) / 10 : 0 }));
}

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
// ⚠️ THE FIGURES ARE THE COLLECTOR'S, NEVER THE EDGE'S (round three,
// 2026-12-19). A playlist's figures are the Nostr boosts on its songs and on
// the playlist itself, per range, in OB-back's `playlist_windows`, which
// _shared/playlist-chart.js reads for EVERY range, all time included. The
// six-hour KV table that computed all time at the edge (round one) is
// retired, so the edge can never diverge from the box when the first boost
// to a playlist itself lands. This module keeps the playlists' rows, their
// songs, the drawer's and the page's reads, and the value block's display.
import { CREDITED, CREDIT_ROW_COLS, CREDIT_ROW_JOINS } from "./credited.js";
import { excludedGuids } from "./podcast-index.js";
import { npubEncode } from "../../assets/js/mention-search.js";

/* A page of songs on /playlist/<guid>: the edge renders the first page and
   the rest load in place from /api/v1/playlists/<guid>?after=<position>. A
   keyset on position, never OFFSET, so a later page reads only its rows. */
export const SONGS_PAGE = 100;
/* The largest page `?limit=` may ask for (OB-app, 2026-12-20: the radio
   queues a whole playlist for Shuffle; the largest, 2,096 songs, is five
   calls at this size, twenty-one at the page's hundred). */
export const SONGS_PAGE_MAX = 500;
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
         p.image, p.link, p.source, p.source_page, p.owner_pubkey, p.value_json,
         p.song_count, p.updated
    FROM playlists p
   WHERE COALESCE(p.gone, 0) = 0`;

/* One playlist as a record: its row and one range's figures (`f`, a
   playlist_windows row or the Follows aggregate). `boostable` says the feed
   declares a channel value block, the gate for showing a Boost on a
   playlist (round three): a fact for every visitor, so the server decides it,
   while what a boost pays is always the live /api/value answer, never this
   stored copy. */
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
    boostable: valueRecipients(p.value_json).length > 0,
  };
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
         pi.enclosure_url,
         pi.section, pi.section_purpose,
         e.item_guid AS e_guid, e.title AS e_title, e.image AS e_image, e.podcast_guid AS e_show,
         e.enclosure_url AS e_url,
         e.total_sats, e.boost_count, e.booster_count,
         pc.title AS p_title, pc.image AS p_image, pc.artwork AS p_art2,
         pc.feed_url AS p_feed, pc.medium AS p_medium, pc.author AS p_author,
         pc.track_count AS p_tracks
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
    // What a player needs to queue the song without reading its album's feed
    // (OB-app, 2026-12-20): the audio file, the collector's copy from the
    // song's own feed first and the index's second, and its length in
    // seconds, null where neither knows.
    url: r.enclosure_url || r.e_url || null,
    duration: Number.isFinite(Number(r.duration)) && Number(r.duration) > 0 ? Math.round(Number(r.duration)) : null,
    show: {
      guid: showGuid,
      title: r.p_title || r.album_title || null,
      img: r.p_image || null,
      art2: r.p_art2 || null,
      feed: r.p_feed || r.feed_url || null,
      medium,
      author: r.p_author || r.author || null,
      // A one-track release, /api/v1/episodes' flag: the index's track count
      // of exactly 1; NULL (or no index row) is never a single.
      single: r.p_tracks === 1,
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
export const DRAWER_SONGS = 10;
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

/* The page's two boost sections, the album page's, over everything the
   playlist's figures count (round three, 2026-12-19): its songs' boosts (the
   credited rows on its song set), the boosts sent to the playlist itself
   (`podcast_guid` = the playlist: a direct boost, no song), and, where D1
   carries OB-back's `boosts.as_signed_guid`, the songs boosted THROUGH it
   (signed with the playlist's guid, filed under the song's feed). Each set is
   its own indexed read; they are joined in JavaScript, one row per boost
   (DISTINCT event_id), so no OR defeats an index.
   #community: everyone behind those boosts, ranked by sats, all time
   (renderSupporters' row shape). #boosts: the newest of them, each marked
   `pl_via` 'direct' or 'song' for the row's label (renderBoosts' shape,
   `b.client_id` selected like all four detail pages, p_title so the row names
   the album beside the song). ⚠️ `as_signed_guid` is set on every phantom the
   collector's alias pass folded (2,209 rows), not only playlists; it is read
   here only as "= this playlist's guid", never as a playlist marker. */
export const PLAYLIST_BOOSTS_SHOWN = 50;
const BOOST_ROW_SELECT = `
  SELECT b.event_id, b.booster_pubkey, b.booster_npub, b.created_at,
         ${CREDIT_ROW_COLS},
         b.item_guid, b.podcast_guid, b.message, b.client_id,
         e.title AS e_title, e.episode_number AS e_num,
         p.title AS p_title,
         pr.name AS pr_name, pr.display_name AS pr_dname, pr.picture AS pr_pic
    FROM ${CREDITED} b
    LEFT JOIN episodes e ON e.item_guid = b.item_guid
    LEFT JOIN podcasts p ON p.podcast_guid = b.podcast_guid
    LEFT JOIN profiles pr ON pr.pubkey = b.booster_pubkey${CREDIT_ROW_JOINS}`;
const NEWEST = `ORDER BY b.created_at DESC, b.event_id DESC LIMIT ?`;
export const PLAYLIST_BOOSTS_SQL = `${BOOST_ROW_SELECT}
   WHERE b.item_guid IN (${SONG_SET})
   ${NEWEST}`;
/* The same rows, each with its boost's as-signed guid (OB-back's
   `boosts.as_signed_guid`, a primary-key lookup per row), so a song boosted
   THROUGH this playlist is labelled from what was already read. Measured on
   the preview (2026-12-19): reading the through-playlist boosts on their own
   scanned the boosts table (45,075 rows a page view, the column has no
   index); this costs about 1,500 rows more than the plain read on the
   largest playlist (17,234 against 15,706: the join runs before the sort). A
   D1 without the column answers
   "no such column" and the plain read stands in. */
export const PLAYLIST_BOOSTS_SIGNED_SQL = PLAYLIST_BOOSTS_SQL
  .replace("pr.name AS pr_name,", "ab.as_signed_guid AS as_signed, pr.name AS pr_name,")
  .replace("LEFT JOIN profiles pr ON pr.pubkey = b.booster_pubkey", "LEFT JOIN boosts ab ON ab.event_id = b.event_id\n    LEFT JOIN profiles pr ON pr.pubkey = b.booster_pubkey");
/* A boost to the playlist itself is never split (it names no song), so it is
   read off `boosts` alone, where idx_boosts_podcast (podcast_guid,
   created_at DESC) serves both the filter and the order; the credited view
   would put a UNION ALL between the index and the ORDER BY. Its credit
   columns are the plain boost's. */
export const PLAYLIST_DIRECT_BOOSTS_SQL = `
  SELECT b.event_id, b.booster_pubkey, b.booster_npub, b.created_at,
         b.sats AS sats, b.sats AS credit_sats, NULL AS credit_role, NULL AS credit_pct,
         NULL AS other_sats, NULL AS other_item, NULL AS other_guid,
         NULL AS other_title, NULL AS other_show, NULL AS other_author,
         b.item_guid, b.podcast_guid, b.message, b.client_id,
         NULL AS e_title, NULL AS e_num, NULL AS p_title,
         pr.name AS pr_name, pr.display_name AS pr_dname, pr.picture AS pr_pic
    FROM boosts b
    LEFT JOIN profiles pr ON pr.pubkey = b.booster_pubkey
   WHERE b.podcast_guid = ?
   ORDER BY b.created_at DESC, b.event_id DESC LIMIT ?`;

/* The community: the round-two read over the songs' credited rows, and the
   boosts to the playlist itself, each grouped by booster in its own indexed
   read and added together here. The two sets cannot overlap (a boost to the
   playlist names no song), so nothing is counted twice. A song boosted
   THROUGH the playlist is a boost on one of its songs and is already in the
   first. */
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
export const PLAYLIST_DIRECT_COMMUNITY_SQL = `
  SELECT b.booster_pubkey, b.booster_npub,
         SUM(COALESCE(b.sats, 0)) AS sats,
         COUNT(DISTINCT b.event_id) AS boosts,
         pr.name, pr.display_name, pr.picture
    FROM boosts b
    LEFT JOIN profiles pr ON pr.pubkey = b.booster_pubkey
   WHERE b.podcast_guid = ?
   GROUP BY b.booster_pubkey`;

const noSuchColumn = (err) => /no such column/i.test(String(err?.message || err));

/** `{ community, boosts, as_signed, rows_read }` for the page. */
export async function playlistBoostSections(env, guid, { limit = PLAYLIST_BOOSTS_SHOWN } = {}) {
  const read = (q, ...a) => env.DB.prepare(q).bind(...a).all();
  // The songs' boosts with their as-signed guid where D1 carries it; a D1
  // without OB-back's column reads them plain, and nothing is labelled "via".
  let asSigned = true;
  let songs;
  try { songs = await read(PLAYLIST_BOOSTS_SIGNED_SQL, guid, limit); }
  catch (err) {
    if (!noSuchColumn(err)) throw err;
    asSigned = false;
    songs = await read(PLAYLIST_BOOSTS_SQL, guid, limit);
  }
  const [cSongs, cDirect, direct] = await Promise.all([
    read(PLAYLIST_COMMUNITY_SQL, guid),
    read(PLAYLIST_DIRECT_COMMUNITY_SQL, guid),
    read(PLAYLIST_DIRECT_BOOSTS_SQL, guid, limit),
  ]);
  // ⚠️ "as signed with THIS playlist's guid", never "has an as-signed guid":
  // the column is set on every phantom the alias pass folded (2,209 rows).
  const byEvent = new Map();
  for (const r of songs.results || []) {
    if (!byEvent.has(r.event_id)) byEvent.set(r.event_id, { ...r, pl_via: r.as_signed === guid ? "song" : null });
  }
  for (const r of direct.results || []) {
    if (!byEvent.has(r.event_id)) byEvent.set(r.event_id, { ...r, pl_via: "direct" });
  }
  const boosts = [...byEvent.values()]
    .sort((a, b) => (b.created_at - a.created_at) || (a.event_id < b.event_id ? 1 : a.event_id > b.event_id ? -1 : 0))
    .slice(0, limit);
  // The wall: the two groupings added per booster, then the round-two order.
  const byBooster = new Map();
  for (const r of [...(cSongs.results || []), ...(cDirect.results || [])]) {
    const had = byBooster.get(r.booster_pubkey);
    if (!had) byBooster.set(r.booster_pubkey, { ...r, sats: Number(r.sats) || 0, boosts: Number(r.boosts) || 0 });
    else { had.sats += Number(r.sats) || 0; had.boosts += Number(r.boosts) || 0; }
  }
  const community = [...byBooster.values()]
    .sort((a, b) => b.sats - a.sats || b.boosts - a.boosts || (a.booster_pubkey < b.booster_pubkey ? -1 : 1))
    .slice(0, 500);
  const rr = (x) => Number(x?.meta?.rows_read) || 0;
  return {
    community,
    boosts,
    as_signed: asSigned,
    rows_read: {
      community: rr(cSongs) + rr(cDirect),
      boosts: rr(songs) + rr(direct),
      parts: { community_songs: rr(cSongs), community_direct: rr(cDirect), boosts_songs: rr(songs), boosts_direct: rr(direct) },
    },
  };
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

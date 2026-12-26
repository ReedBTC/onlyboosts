// Music Index (musicindex.org): a song-title search across the V4V music
// feeds, for the songs nobody has boosted yet (Reed, 2026-12-22, with Hey
// Citizen's yes).
//
// WHY A SECOND INDEX. Song search reads D1's episodes_fts, which holds only
// boosted songs (1,562 on 2026-12-22), and Podcast Index cannot fill the gap:
// its /search/byterm and /search/music/byterm match a feed's title, author and
// description, never a track title. Music Index is Hey Citizen's open index
// (his stophammer code) and searches individual tracks across about ten
// thousand music feeds: Wavlake, Fountain and the self-hosted DeMu hosts.
// "Trust in Life" finds Longy's five versions there; D1 has one.
//
// TWO CALLS, ONE ANSWER. The search row has no audio URL, so the matches go
// once through /track-batch (100 pairs at most, answered in request order,
// an unknown pair null), which has the enclosure. A row with no playable https
// enclosure is dropped; a failed batch is a failed search, never an empty one.
//
// ⚠️ A RESULT SAYS WHERE A SONG IS, NEVER WHAT IT PAYS. Nothing here asks for
// `value_blocks` or any other `include=`, and `show.feed` is null on purpose:
// /api/value resolves a passed feed URL before the guid, so a URL from a
// second index would choose which RSS a boost's split is read from (the
// Stacker News Live case, docs/money-paths.md). A Boost on one of these rows
// sends the podcast guid alone, which /api/value resolves through Podcast
// Index to the feed's own RSS: 30 of 30 sampled songs (15 self-hosted, 15
// Wavlake) found their split that way, 29 from the RSS (2026-12-22). A feed
// Podcast Index does not hold (2 of 80 sampled) gets "no value block".
// Since 2026-12-25 /api/value asks musicIndexFeedUrl (the foot of this file)
// for such a feed's ADDRESS, server-side, and pays only when that RSS names
// the same guid; the rows here still name no feed.
//
// ⚠️ `medium` IS "music" BY MEASUREMENT. The /music/v1 namespace is the music
// one (/podcast/v1 is its sibling), and 178 of 178 sampled feeds answered
// raw_medium "music" (2026-12-22). `medium=music` itself is a 400 with
// type=track, so it is not sent.
//
// CACHED AN HOUR PER QUERY AND COLO, the composed answer in the Cache API
// (the batch is a POST, which the fetch cache does not keep), and only when
// both calls answered: "could not ask" is never kept (the catalogue layer's
// third rule, _shared/podcast-index.js). The exclusion list is applied after
// the cache read, so an entry added to excludes.json takes effect at once.
import { readBounded, excludedGuids } from "./podcast-index.js";

const MI_BASE = "https://api.musicindex.org/music/v1";
const UA = "OnlyBoosts-Search/1.0";
// The shape is in the key: preview and production share the Cache API, so a
// changed record must not be served from the other one's copy.
const CACHE_ROOT = "https://onlyboosts.social/__mi-cache/v1/";
const TTL = 3600;
export const MI_MAX = 100;

/** An https URL safe to put in src/href, or null. http is refused: img-src
 * is https only, and an http enclosure is mixed content in the player. */
function httpsUrl(u) {
  if (typeof u !== "string" || !u || u.length > 2048) return null;
  try {
    const p = new URL(u);
    return p.protocol === "https:" && !p.username && !p.password ? u : null;
  } catch {
    return null;
  }
}

const str = (s) => (typeof s === "string" && s.trim() ? s.trim() : null);

/* The words of a string, case and accents folded, as FTS5's unicode61 folds
 * them on our side. */
function words(s) {
  return String(s || "").normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
}

/* ⚠️ THE SAME QUESTION OUR OWN SONG SEARCH ASKS: every word of the query in
 * the song's title, its album's title or its artist, each as the start of a
 * word. Music Index also matches a description, and those hits
 * come after the title and artist hits ("A hit in the title or in the artist
 * name comes first", its API notes): for "trust in life" rows 6 to 8 were a
 * Bible reading and two songs without the words. Measured on seven queries
 * (2026-12-22), every dropped row sat after every kept one, so the filter
 * keeps Music Index's order and cuts its tail. */
export function namesEveryWord(q, row) {
  const want = words(q);
  if (!want.length) return false;
  const have = [...words(row?.title), ...words(row?.feed_title), ...words(row?.track_artist)];
  return want.every((w) => have.some((h) => h.startsWith(w)));
}

/* One bounded call: a timeout, a byte cap, a streamed read. null for anything
 * that is not a clean 2xx JSON answer. */
async function miFetchJson(url, init, { timeoutMs, maxBytes }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { ...init, headers: { "User-Agent": UA, Accept: "application/json", ...(init?.headers || {}) }, signal: ctrl.signal });
    if (!resp.ok) return null;
    const text = await readBounded(resp, ctrl, maxBytes);
    return text === null ? null : JSON.parse(text);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/* A track-batch answer → the record /api/v1/search?type=episodes&medium=music
 * answers, so a caller reads both lanes with one parser. No figures: Music
 * Index has none of ours, and a song nobody boosted has none. */
function recordOf(hit, t) {
  const url = httpsUrl(t.enclosure_url);
  const guid = str(t.track_guid) || str(hit.entity_id);
  const showGuid = str(t.feed_guid) || str(hit.feed_guid);
  if (!url || !guid || !showGuid) return null;
  const albumImg = httpsUrl(t.feed_image_url) || httpsUrl(hit.feed_image_url);
  return {
    guid,
    title: str(t.title) || str(hit.title),
    img: httpsUrl(t.track_image_url) || httpsUrl(hit.track_image_url) || albumImg,
    date: Number.isFinite(t.pub_date) ? t.pub_date : (Number.isFinite(hit.pub_date) ? hit.pub_date : null),
    url,
    duration: Number.isFinite(t.duration_secs) ? t.duration_secs : null,
    // Who the feed names as its publisher ("Wavlake", "New Music Nudge
    // Unit"): what tells one copy of a song from another.
    publisher: str(t.publisher_text),
    show: {
      guid: showGuid,
      title: str(t.feed_title) || str(hit.feed_title),
      img: albumImg,
      art2: null,
      feed: null,
      medium: "music",
      author: str(t.track_artist) || str(hit.track_artist) || str(t.release_artist),
      // Music Index's search row does not say how many tracks the release has.
      single: null,
    },
  };
}

async function cacheRead(key) {
  try {
    const c = globalThis.caches?.default;
    if (!c) return undefined;
    const r = await c.match(key);
    if (!r) return undefined;
    const j = await r.json();
    return Array.isArray(j?.rows) ? j.rows : undefined;
  } catch {
    return undefined;
  }
}

function cacheWrite(key, rows, waitUntil) {
  const c = globalThis.caches?.default;
  if (!c) return;
  const p = c.put(key, new Response(JSON.stringify({ rows }), {
    headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${TTL}` },
  })).catch(() => {});
  if (typeof waitUntil === "function") waitUntil(p);
}

/**
 * The songs Music Index has for `q`, most relevant first: { ok, rows }.
 * `ok: false` is "could not ask" (a timeout, an error, a capped body, a failed
 * batch) and is never cached; an honest no-match is `ok: true` with no rows.
 */
export async function searchMusicIndex(env, rawQ, { limit = 30, timeoutMs = 4000, waitUntil } = {}) {
  const q = String(rawQ || "").replace(/\s+/g, " ").trim();
  const n = Math.max(1, Math.min(MI_MAX, Number(limit) || 30));
  if (!words(q).length) return { ok: true, rows: [] };
  const key = `${CACHE_ROOT}search?q=${encodeURIComponent(q)}&limit=${n}`;

  let rows = await cacheRead(key);
  if (rows === undefined) {
    const found = await miFetchJson(`${MI_BASE}/search?${new URLSearchParams({ q, type: "track", limit: String(n) })}`,
      {}, { timeoutMs, maxBytes: 1024 * 1024 });
    if (!Array.isArray(found?.data)) return { ok: false, rows: [] };
    const seen = new Set();
    const hits = [];
    for (const h of found.data) {
      if (h?.entity_type !== "track" || !str(h.entity_id) || !str(h.feed_guid)) continue;
      if (!namesEveryWord(q, h)) continue;
      const pair = `${h.feed_guid}\n${h.entity_id}`;
      if (seen.has(pair)) continue;
      seen.add(pair);
      hits.push(h);
    }
    rows = [];
    if (hits.length) {
      const batch = await miFetchJson(`${MI_BASE}/track-batch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tracks: hits.map((h) => ({ feed_guid: h.feed_guid, track_guid: h.entity_id })) }),
      }, { timeoutMs, maxBytes: 2 * 1024 * 1024 });
      if (!Array.isArray(batch?.data)) return { ok: false, rows: [] };
      hits.forEach((h, i) => {
        const r = batch.data[i];
        // A null track is a pair the index no longer holds; a superseded one
        // has moved to another guid, which is not this row's to follow.
        if (!r?.track || r.superseded_by) return;
        // ⚠️ BOTH GUIDS MUST BE THE PAIR ASKED FOR: the row's feed guid is what
        // a Boost sends /api/value, so a batch answer naming another feed
        // would pay that feed's split (the Coordinator's review, 2026-12-22).
        if (r.track.track_guid && r.track.track_guid !== h.entity_id) return;
        if (r.track.feed_guid && r.track.feed_guid !== h.feed_guid) return;
        const rec = recordOf(h, r.track);
        if (rec) rows.push(rec);
      });
    }
    cacheWrite(key, rows, waitUntil);
  }

  // An excluded show or song is off every surface, this one included.
  const excluded = await excludedGuids(env);
  return { ok: true, rows: rows.filter((r) => !excluded.has(r.show.guid) && !excluded.has(r.guid)) };
}

/* ⚠️ THE ONE MONEY-PATH USE OF MUSIC INDEX: A FEED'S ADDRESS, NEVER ITS SPLIT
 * (Reed, 2026-12-25, superseding "names no feed" for this one fallback).
 * /api/value asks this only when Podcast Index holds no record of the guid
 * (2 of 80 sampled songs on 2026-12-22, both Wavlake), and it trusts the
 * answer only after the RSS at that address names the same <podcast:guid>;
 * the split is then read from that RSS. `value_blocks` is never asked for.
 * GET /feeds/<guid> answers { data: { feed_guid, feed_url, ... } }, 404 for a
 * guid it does not hold (measured 2026-12-25). Null on any doubt. */
export async function musicIndexFeedUrl(podcastGuid, { timeoutMs = 4000 } = {}) {
  const g = str(podcastGuid);
  if (!g || g.length > 400) return null;
  const j = await miFetchJson(`${MI_BASE}/feeds/${encodeURIComponent(g)}`, { cf: { cacheTtl: 600, cacheEverything: true } }, { timeoutMs, maxBytes: 256 * 1024 });
  const d = j?.data;
  if (!d || (str(d.feed_guid) || "").toLowerCase() !== g.toLowerCase()) return null;
  const u = str(d.feed_url);
  if (!u || u.length > 2048) return null;
  try {
    const p = new URL(u);
    return (p.protocol === "https:" || p.protocol === "http:") && !p.username && !p.password ? u : null;
  } catch {
    return null;
  }
}

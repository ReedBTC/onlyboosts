/**
 * POST /api/v1/favorites/resolve — name the entries on a member's favorites list.
 *
 * A kind-10333 list carries guids and nothing else: a feed guid, an item guid
 * under its feed, a publisher guid. This turns them into what a page can show
 * (title, artwork, medium, and where the row links), from the index first and
 * from Podcast Index for what the index has never seen. The spec says the
 * lookup wins over the list's medium hint, and this is that lookup.
 *
 *   body   { feeds: [guid], items: [[feedGuid, itemGuid]], publishers: [guid] }
 *   200    { feeds: {guid: row}, items: {"feedGuid|itemGuid": row}, publishers: {guid: row} }
 *
 * A feed row is { title, image, artwork, medium, author, feed, single, href, indexed }
 * (`feed`, the feed URL, since 2026-11-07, for the OPML export). ⚠️ `author`
 * IS CONTRACT: OnlyBoosts Radio names an album's artist, and a song's through
 * its feed row, off it (OB-app, 2026-12-14); tell the app before it changes
 * or moves. An item row is { title, image, href, indexed } and a publisher
 * row { title, image, artwork, medium, href, indexed }. `href` is the page
 * here: since 2026-12-11 every show and episode Podcast Index can name has
 * one (functions/show, functions/episode), so nothing here links to Boost Me
 * Bitch any more. `indexed` says which side answered. A guid nobody could name
 * is absent from the answer, and the client renders the guid.
 *
 * ⚠️ BOUNDED ON BOTH SIDES. The index side is one bound JSON array unrolled by
 * json_each (the follows endpoint's pattern: 100 binds and 100KB of statement
 * text are the two D1 limits an IN list hits). The Podcast Index side is the
 * catalogue layer (_shared/podcast-index.js): shows in batches of 25, 4 at a
 * time, every answer kept a day in the colo's cache, so a list of 500 shows
 * is at most 20 batch calls once and none after. Episodes have no batch
 * lookup, so at most PI_ITEMS_MAX are asked a request; the cache means the
 * next load asks only the ones still unnamed.
 *
 * ⚠️ UNTIL 2026-12-11 THIS NAMED THE SAME 8 SHOWS EVERY TIME. The cap was
 * spent first come on every request, cached or not, so shows 9 and after
 * never resolved however often the page loaded (Adam's follows, 2026-12-10:
 * rows of bare guids). A cache hit costs nothing against a budget now.
 *
 * Not `/api/catalogue`'s job: that one resolves ONE feed's whole episode list.
 *
 * Cached 5 minutes. Nothing here is per viewer.
 */
import { json, preflight } from "../_common.js";
import { piShowsByGuid, piEpisodesByGuid } from "../../../_shared/podcast-index.js";

export const MAX_FEEDS = 500;
export const MAX_ITEMS = 500;
export const MAX_PUBLISHERS = 100;
// Episode lookups asked of Podcast Index in one request (one call each).
export const PI_ITEMS_MAX = 40;

const GUID = /^[^\s"'<>]{1,512}$/;
const okGuid = (g) => typeof g === "string" && GUID.test(g);

export async function onRequestOptions({ request }) { return preflight(request); }

export async function onRequestPost({ request, env, waitUntil }) {
  let body;
  try { body = await request.json(); } catch { return json(request, { error: "bad json" }, { status: 400, cache: 0 }); }
  if (!body || typeof body !== "object") return json(request, { error: "bad body" }, { status: 400, cache: 0 });

  const feeds = uniq((Array.isArray(body.feeds) ? body.feeds : []).filter(okGuid)).slice(0, MAX_FEEDS);
  const items = uniqPairs((Array.isArray(body.items) ? body.items : [])
    .filter((p) => Array.isArray(p) && okGuid(p[0]) && okGuid(p[1]))).slice(0, MAX_ITEMS);
  const publishers = uniq((Array.isArray(body.publishers) ? body.publishers : []).filter(okGuid)).slice(0, MAX_PUBLISHERS);

  if (!env.DB) return json(request, { error: "no database" }, { status: 503, cache: 0 });

  const out = { feeds: {}, items: {}, publishers: {} };
  const untitled = new Map();

  // Items name a feed too; resolve those feeds for the row's show line.
  const feedSet = uniq([...feeds, ...items.map((p) => p[0])]);

  if (feedSet.length) {
    const { results } = await env.DB.prepare(
      `SELECT podcast_guid, title, image, artwork, medium, author, feed_url, track_count
       FROM podcasts WHERE podcast_guid IN (SELECT value FROM json_each(?))`,
    ).bind(JSON.stringify(feedSet)).all();
    for (const r of results ?? []) {
      // A row with no title is a guid the collector could not name; Podcast
      // Index is asked below, and this row answers only if it cannot.
      if (r.title) out.feeds[r.podcast_guid] = feedRow(r, true);
      else untitled.set(r.podcast_guid, r);
    }
  }

  if (items.length) {
    const { results } = await env.DB.prepare(
      `SELECT item_guid, podcast_guid, title, image
       FROM episodes WHERE item_guid IN (SELECT value FROM json_each(?))`,
    ).bind(JSON.stringify(uniq(items.map((p) => p[1])))).all();
    const byItem = new Map((results ?? []).map((r) => [r.item_guid, r]));
    for (const [feed, item] of items) {
      const r = byItem.get(item);
      // The pair is the identity: an item guid is unique only inside its feed,
      // so a row under another feed is not this favorite.
      if (!r || (r.podcast_guid && r.podcast_guid !== feed)) continue;
      out.items[feed + "|" + item] = itemRow(r, feed, true);
    }
  }

  if (publishers.length) {
    const { results } = await env.DB.prepare(
      `SELECT publisher_guid, title, image, artwork
       FROM publishers WHERE publisher_guid IN (SELECT value FROM json_each(?))`,
    ).bind(JSON.stringify(publishers)).all();
    for (const r of results ?? []) {
      out.publishers[r.publisher_guid] = {
        title: r.title || null, image: r.image || null, artwork: r.artwork || null, medium: "publisher",
        href: r.title ? `/artist/${encodeURIComponent(r.publisher_guid)}` : null, indexed: true,
      };
    }
  }

  // Our playlists (round three, 2026-12-19): a feed favorite in a musicL run
  // is a playlist we carry, named from `playlists` and linked to its own
  // page, before Podcast Index is asked. Its own read; a D1 without the table
  // asks Podcast Index as before.
  const notShows = feedSet.filter((g) => !out.feeds[g]);
  if (notShows.length) {
    try {
      const { results } = await env.DB.prepare(
        `SELECT playlist_guid, title, image, author, feed_url
         FROM playlists WHERE playlist_guid IN (SELECT value FROM json_each(?)) AND COALESCE(gone, 0) = 0`,
      ).bind(JSON.stringify(notShows)).all();
      for (const r of results ?? []) {
        out.feeds[r.playlist_guid] = {
          title: r.title || null, image: r.image || null, artwork: null, medium: "musicL",
          author: r.author || null, feed: r.feed_url || null,
          href: `/playlist/${encodeURIComponent(r.playlist_guid)}`, indexed: true,
        };
      }
    } catch (err) {
      if (!/no such table/i.test(String(err?.message || err))) throw err;
    }
  }

  // Podcast Index, for what the index has never seen: the shows first (the
  // items' show lines need them too), then the episodes.
  const lists = { ua: "OnlyBoosts-Favorites/1.0", waitUntil: typeof waitUntil === "function" ? waitUntil : undefined };
  const unknownFeeds = feedSet.filter((g) => !out.feeds[g]);
  if (unknownFeeds.length) {
    const named = await piShowsByGuid(env, unknownFeeds, lists);
    for (const g of unknownFeeds) {
      const r = named.get(g);
      if (r) out.feeds[g] = feedRow({ ...r, podcast_guid: g }, false);
      else if (untitled.has(g)) out.feeds[g] = feedRow(untitled.get(g), true);
    }
  }
  const unknownItems = items.filter(([f, i]) => !out.items[f + "|" + i]);
  if (unknownItems.length) {
    const named = await piEpisodesByGuid(env, unknownItems, { ...lists, max: PI_ITEMS_MAX });
    for (const [feed, item] of unknownItems) {
      const e = named.get(feed + "|" + item);
      if (e) out.items[feed + "|" + item] = itemRow({ item_guid: item, podcast_guid: feed, title: e.title, image: e.image }, feed, false);
    }
  }

  return json(request, out, { cache: 300 });
}

function feedRow(r, indexed) {
  const title = r.title || null;
  return {
    title,
    image: r.image || null,
    artwork: r.artwork || null,
    medium: r.medium || null,
    author: r.author || null,
    feed: r.feed_url || null,
    // A one-track release (OB-app's request, 2026-12-20): the index's track
    // count of exactly 1. A feed only Podcast Index names is never one, as
    // on its /show page, where a single's heart needs the index's rows.
    single: indexed && r.track_count === 1,
    // Every named show has a page here, boosted (D1's) or not (Podcast
    // Index's), at the same address.
    href: title ? `/show/${encodeURIComponent(r.podcast_guid)}` : null,
    indexed,
  };
}

function itemRow(r, feed, indexed) {
  const title = r.title || null;
  return {
    title,
    image: r.image || null,
    // The qualifying rule for an episode page is the TITLE
    // (show-link.js#episodePageHref). An episode nobody has boosted is found
    // by Podcast Index only under its show, so its address carries the show.
    href: title
      ? `/episode/${encodeURIComponent(r.item_guid)}` + (indexed ? "" : `?show=${encodeURIComponent(feed)}`)
      : null,
    indexed,
  };
}

function uniq(arr) { return [...new Set(arr)]; }
function uniqPairs(pairs) {
  const seen = new Set();
  const out = [];
  for (const p of pairs) {
    const k = p[0] + "|" + p[1];
    if (seen.has(k)) continue;
    seen.add(k);
    out.push([p[0], p[1]]);
  }
  return out;
}

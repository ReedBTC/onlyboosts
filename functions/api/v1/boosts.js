import { headOf } from "../../_shared/head.js";
import { attachSplits } from "../../_shared/credited.js";
// GET /api/v1/boosts — the boost feed, filterable + cursor-paginated (newest first).
// Query params: id=<event id> podcast=<guid> item=<guid> booster=<npub|hex>
//               since= until= cursor= limit=
//               sort=recent|sats range=1w|1m|1y
// `sort=sats` began as the biggest boosts of a window for the nav's Members
// ribbon (2026-10-20). Since 2026-12-01 every order pages: `next_cursor` resumes
// the order that minted it (BOOST_ORDERS in _common.js), and a cursor from
// another order is a 400.
import { json, preflight, BOOST_SELECT, boostRecord, toHexPubkey,
         BOOST_ORDERS, boostOrder, encodeOrderCursor, orderCursorWhere,
         SATS_BY_TIME, SHORT_WINDOW_DAYS, clampLimit } from "./_common.js";

const RANGE_DAYS = { "1w": 7, "1m": 30, "1y": 365 };

export async function onRequestOptions({ request }) { return preflight(request); }

export async function onRequestGet({ request, env }) {
  const u = new URL(request.url);
  const limit = clampLimit(u.searchParams.get("limit"));
  const where = [];
  const args = [];

  /* `id` is an exact lookup on the note's event id, and it exists to answer one
   * question for another publisher: IS THIS NOTE ALREADY INDEXED? Local
   * Bitcoiners' bot publishes a boost note on the show's behalf only when the
   * donor's app published none, and it asks here first. Its previous check was a
   * fuzzy amount-and-identity match over a `podcast=…&since=…` page; an event id
   * makes it exact, so a note the index already holds cannot be published twice.
   *
   * ⚠️ A MISS IS `200` WITH AN EMPTY LIST, NOT A `404`. "Not indexed" is the
   * answer the caller acts on, so it has to arrive as data rather than as an
   * error a client might retry or treat as an outage.
   *
   * Validated as 64 hex on shape alone — a nostr event id is a sha256 and
   * nothing else, and `event_id` is the table's primary key, so a well-formed
   * id that is not ours costs one index probe.
   */
  const id = (u.searchParams.get("id") || "").trim().toLowerCase();
  if (id) {
    if (!/^[0-9a-f]{64}$/.test(id)) {
      return json(request, { error: "bad id (64-char hex event id)" }, { status: 400 });
    }
    where.push("b.event_id = ?"); args.push(id);
  }
  const podcast = u.searchParams.get("podcast");
  if (podcast) { where.push("b.podcast_guid = ?"); args.push(podcast); }
  const item = u.searchParams.get("item");
  if (item) { where.push("b.item_guid = ?"); args.push(item); }
  const booster = u.searchParams.get("booster");
  if (booster) {
    const hex = toHexPubkey(booster);
    if (!hex) return json(request, { error: "bad booster (npub or hex)" }, { status: 400 });
    where.push("b.booster_pubkey = ?"); args.push(hex);
  }
  const since = parseInt(u.searchParams.get("since"), 10);
  if (Number.isFinite(since)) { where.push("b.created_at >= ?"); args.push(since); }
  const until = parseInt(u.searchParams.get("until"), 10);
  if (Number.isFinite(until)) { where.push("b.created_at <= ?"); args.push(until); }

  const order = boostOrder(u.searchParams.get("sort"));
  const now = Math.floor(Date.now() / 1000);
  // The window's start, from `since` or `range`, whichever is later; it picks
  // the index the `sats` order reads (SATS_BY_TIME in _common.js says why).
  let windowStart = Number.isFinite(since) ? since : null;
  const range = u.searchParams.get("range");
  if (range) {
    const days = RANGE_DAYS[range];
    if (!days) return json(request, { error: "bad range (1w|1m|1y)" }, { status: 400 });
    const cut = now - days * 86400;
    where.push("b.created_at >= ?"); args.push(cut);
    windowStart = Math.max(windowStart ?? cut, cut);
  }
  const shortWindow = windowStart != null && windowStart >= now - SHORT_WINDOW_DAYS * 86400;
  const orderBy = order === "sats" && shortWindow ? SATS_BY_TIME : BOOST_ORDERS[order];

  if (!orderCursorWhere(order, u.searchParams.get("cursor"), where, args)) {
    return json(request, { error: `bad cursor for sort=${order}` }, { status: 400 });
  }

  const sql = `${BOOST_SELECT}
    ${where.length ? "WHERE " + where.join(" AND ") : ""}
    ORDER BY ${orderBy} LIMIT ?`;
  args.push(limit);

  const { results } = await env.DB.prepare(sql).bind(...args).all();
  // A split boost names the other side (credited.js#attachSplits): read after
  // the list, so the rows, their order and the cursor are exactly as before.
  await attachSplits(env.DB, results);
  const boosts = results.map(boostRecord);
  return json(request, {
    count: boosts.length,
    next_cursor: boosts.length === limit ? encodeOrderCursor(order, results[results.length - 1]) : null,
    boosts,
  }, order === "recent" ? {} : { cache: 120 });
}

// The GET's status and headers, no body — see _shared/head.js.
export const onRequestHead = headOf(onRequestGet);

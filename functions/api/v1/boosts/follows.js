// POST /api/v1/boosts/follows — the boost feed filtered to a follow set.
// Body: { authors: [npub|hex, ...], since?, until?, sort?, cursor?, limit? }
// Follow lists get large, so this is a POST (server does an indexed IN query —
// the thing that's painful to do client-side). `sort` is recent|sats, the same
// orders and cursors as GET /api/v1/boosts (BOOST_ORDERS).
import { attachSplits } from "../../../_shared/credited.js";
import { json, preflight, BOOST_SELECT, boostRecord, toHexPubkey,
         BOOST_ORDERS, boostOrder, encodeOrderCursor, orderCursorWhere,
         clampLimit } from "../_common.js";

export async function onRequestOptions({ request }) { return preflight(request); }

// ── How the follow set reaches SQLite ─────────────────────────────────────────
//
// D1 imposes two limits that a large `IN (...)` runs into from opposite sides:
// at most 100 bound parameters per statement, and at most 100,000 bytes of SQL
// statement text.
//
// Binding one parameter per author hits the first at 99 follows — an ordinary
// follow list — and hits it harder mid-pagination, where the cursor adds three
// more binds. Interpolating the authors into the statement instead trades that
// for the second limit: at ~67 bytes per author the text runs out around 1,480,
// which is why this endpoint used to truncate at 1,000.
//
// Passing the whole list as ONE bound parameter — a JSON array, unrolled by
// json_each — escapes both. The statement text is a fixed ~180 bytes however
// many authors there are, and parameter *values* don't count toward the
// statement-length limit. Verified against SQLite 3.51: the plan still resolves
// through idx_boosts_booster (`SEARCH b USING INDEX idx_boosts_booster`) rather
// than degrading to a table scan, and results are identical to the interpolated
// form.
//
// json_each is part of the JSON1 extension, which D1 documents as supported,
// but Cloudflare does not enumerate the table-valued functions specifically.
// So correctness does not rest on it: if D1 rejects the statement, runFallback
// below reproduces the previous interpolated-and-truncated behaviour. The
// fallback is a strict regression to what shipped before, never worse.
const HEX64 = /^[0-9a-f]{64}$/;

// Not a technical limit — the JSON path has no author ceiling worth naming.
// This is an abuse guard, so a client can't post a million pubkeys and make us
// build a query out of them. Well beyond any real Nostr contact list.
const MAX_AUTHORS = 10000;

// The fallback path is still bounded by statement text, so it keeps the old
// ceiling. Only reachable if json_each is unavailable.
const MAX_AUTHORS_FALLBACK = 1000;

// ── Why this endpoint's page can be much larger than 200 ──────────────────────
//
// The shared clampLimit default (200) is sized for a feed that renders
// incrementally: a screenful at a time, more on scroll. The podcasts rollup is
// the opposite — it must group and range-filter a whole corpus before it can
// paint one card, so a small page size just means more round trips.
//
// Round trips are the entire cost here. Measured against production, TTFB for
// this query is ~215ms whether it returns 10 rows or 200: the time is worker
// invocation plus the edge→D1 hop, and the rows themselves are nearly free.
// Eight serial pages of 200 therefore cost ~2.2s to deliver a corpus one query
// could have answered in ~0.3s.
//
// Nothing in D1 argues for 200. The documented limits that could bite are the
// 30s statement duration and the 2MB per-row cap, neither of which is remotely
// in play; there is no documented result-set ceiling. The real cost of a bigger
// page is response bytes, and brotli takes ~1.2KB/row down to ~270, so the full
// corpus lands around 400KB. So the ceiling is set where the transfer starts to
// matter rather than where the database does.
const MAX_CORPUS_LIMIT = 2000;

// `order` has been validated by the caller, cursor included, so the cursor term
// cannot fail here.
function buildTail(body, order, args) {
  const where = [];
  if (Number.isFinite(body.since)) { where.push("b.created_at >= ?"); args.push(body.since); }
  if (Number.isFinite(body.until)) { where.push("b.created_at <= ?"); args.push(body.until); }
  orderCursorWhere(order, body.cursor, where, args);
  return where;
}

// Primary: the follow set travels as a single bound JSON array.
async function runJsonEach(env, hexes, body, order, limit) {
  const args = [JSON.stringify(hexes)];
  const where = ["b.booster_pubkey IN (SELECT value FROM json_each(?))", ...buildTail(body, order, args)];
  const sql = `${BOOST_SELECT} WHERE ${where.join(" AND ")}
    ORDER BY ${BOOST_ORDERS[order]} LIMIT ?`;
  args.push(limit);
  return { ...(await env.DB.prepare(sql).bind(...args).all()), used: hexes.length };
}

// Fallback: authors interpolated into the statement, so the list must be
// truncated to keep the SQL under 100KB. Safe to interpolate because every
// value has been through toHexPubkey and re-tested against HEX64 — both
// branches of that helper return hex-only strings by construction, so nothing
// can carry a quote or comma into the SQL. Do not generalize the pattern.
async function runInterpolated(env, hexes, body, order, limit) {
  const used = hexes.slice(0, MAX_AUTHORS_FALLBACK);
  const args = [];
  const where = [
    `b.booster_pubkey IN (${used.map((h) => `'${h}'`).join(",")})`,
    ...buildTail(body, order, args),
  ];
  const sql = `${BOOST_SELECT} WHERE ${where.join(" AND ")}
    ORDER BY ${BOOST_ORDERS[order]} LIMIT ?`;
  args.push(limit);
  return { ...(await env.DB.prepare(sql).bind(...args).all()), used: used.length };
}

export async function onRequestPost({ request, env }) {
  let body;
  try { body = await request.json(); } catch { return json(request, { error: "invalid JSON" }, { status: 400 }); }
  const raw = Array.isArray(body?.authors) ? body.authors : null;
  if (!raw || raw.length === 0) return json(request, { error: "authors[] required" }, { status: 400 });

  const hexes = [...new Set(raw.map(toHexPubkey).filter(Boolean))]
    .filter((h) => HEX64.test(h))
    .slice(0, MAX_AUTHORS);
  if (hexes.length === 0) return json(request, { error: "no valid authors" }, { status: 400 });

  const limit = clampLimit(body.limit, 50, MAX_CORPUS_LIMIT);
  const order = boostOrder(body.sort);
  if (!orderCursorWhere(order, body.cursor, [], [])) {
    return json(request, { error: `bad cursor for sort=${order}` }, { status: 400 });
  }

  let out;
  try {
    out = await runJsonEach(env, hexes, body, order, limit);
  } catch (e) {
    // Only a missing json_each should land here. Anything else (a genuine
    // query error, a D1 outage) will fail the retry the same way and surface
    // as a 500, which is what it should be.
    console.warn("[follows] json_each unavailable, falling back:", e?.message);
    out = await runInterpolated(env, hexes, body, order, limit);
  }

  // A split boost names the other side, as on /api/v1/boosts.
  await attachSplits(env.DB, out.results);
  const boosts = out.results.map(boostRecord);
  return json(request, {
    // What the query actually filtered on. Equals the caller's deduped list
    // unless something truncated it, so a client can tell the difference.
    matched_authors: out.used,
    count: boosts.length,
    next_cursor: boosts.length === limit ? encodeOrderCursor(order, out.results[out.results.length - 1]) : null,
    boosts,
  });
}

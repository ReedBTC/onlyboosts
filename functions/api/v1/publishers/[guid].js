// GET /api/v1/publishers/:guid — one artist: the publisher row plus their
// INDEXED albums, ranked by sats. Serves the Artists feed's drawer.
//
// ⚠️ INDEX-ONLY, REED'S CALL 2026-08-30. Nothing without at least one Nostr
// boost appears anywhere on this site (the podroll is the one standing
// exception, and it is not a ranked feed). The first cut listed the publisher
// feed's own full catalogue on the podroll's argument and rendered ~270
// titleless off-index Wavlake albums linking to raw XML; if off-index content
// ever comes to this site it will come SITE-WIDE, not through this feed. So
// the album list is `podcasts WHERE publisher_guid = ?` — exactly the shows
// whose boosts built the card's figures — and `publisher_albums` (the
// artist's own catalogue file, still collected) is deliberately NOT read here.
//
// ⚠️ MUSIC ONLY, like every artist-tier surface since 2026-08-31 (Reed's
// call; the header of ../publishers.js is the design record): the album list,
// the windowed recount and the #boosts corpus all filter to the declaring
// MUSIC shows, so the drawer, the page and the card describe one corpus.
//
// `?since=<unix>` windows the list to the boosts inside it and recomputes each
// album's figures over the window — the same contract, for the same reason, as
// /api/v1/podcasts/<guid>?since: the card above the drawer shows the range's
// numbers, and a drawer of all-time ones would contradict the card it opened
// from.
import { json, preflight, CREDITED_BOOST_SELECT, boostRecord,
         CORPUS_PAGE, corpusOrder, encodeCorpusCursor, corpusCursorWhere } from "../_common.js";
import { CREDITED } from "../../../_shared/credited.js";
// Dependency-free on both sides, which is what keeps this module importable by
// node for scripts/test-publishers-api.mjs — _shared/detail-page.js re-exports
// through modules whose stamped sibling imports node cannot resolve, so the
// mention-name lookup below is a local copy instead (the booster page's
// toHexPubkey arrangement; the three-copies rule applies).
import { mentionedPubkeys } from "../../../../assets/js/nostr-text.js";

export async function onRequestOptions({ request }) { return preflight(request); }

export async function onRequestGet({ request, env, params }) {
  const guid = params.guid;
  const u = new URL(request.url);

  const pub = await env.DB.prepare(
    `SELECT publisher_guid, feed_url, title, image, artwork, description, show_count
     FROM publishers WHERE publisher_guid = ?`
  ).bind(guid).first();
  if (!pub) return json(request, { error: "publisher not found" }, { status: 404 });

  // ?corpus=1 answers /artist's #boosts section and nothing else — no album
  // list. Same door, same reason, as /api/v1/podcasts/<guid>?corpus=1.
  if (u.searchParams.get("corpus") === "1") {
    const corpus = await fetchPublisherCorpus(env, guid, { cursor: u.searchParams.get("cursor") });
    if (!corpus) return json(request, { error: "bad cursor" }, { status: 400 });
    return json(request, { corpus });
  }

  const since = parseInt(u.searchParams.get("since"), 10);
  const windowed = Number.isFinite(since) && since > 0;
  const { results } = windowed
    ? await env.DB.prepare(
        `SELECT b.podcast_guid AS guid, pc.title, pc.image, pc.artwork, pc.medium,
                COUNT(DISTINCT b.event_id) AS boost_count,
                COALESCE(SUM(b.sats),0) AS total_sats
         FROM ${CREDITED} b
         JOIN podcasts pc ON pc.podcast_guid = b.podcast_guid
         WHERE b.podcast_guid IN (SELECT podcast_guid FROM podcasts WHERE publisher_guid = ? AND COALESCE(medium,'podcast') = 'music') AND b.created_at >= ?
         GROUP BY b.podcast_guid
         ORDER BY total_sats DESC LIMIT 200`
      ).bind(guid, since).all()
    : await env.DB.prepare(
        `SELECT podcast_guid AS guid, title, image, artwork, medium,
                boost_count, total_sats
         FROM podcasts WHERE publisher_guid = ?
           AND COALESCE(medium,'podcast') = 'music'
         ORDER BY total_sats DESC LIMIT 200`
      ).bind(guid).all();

  return json(request, {
    publisher: {
      guid: pub.publisher_guid,
      title: pub.title,
      img: pub.image,
      art2: pub.artwork || null,
      feed: pub.feed_url,
      description: pub.description || null,
      albums: pub.show_count,
    },
    albums: results.map((a) => ({
      guid: a.guid,
      title: a.title,
      img: a.image,
      art2: a.artwork || null,
      // Always 'music' since 2026-08-31 (the tier counts music only); the
      // field stays so the renderers' partition machinery keeps its shape.
      medium: a.medium || null,
      boosts: a.boost_count,
      sats: a.total_sats,
    })),
    // A windowed answer is a live aggregate; the plain one is a precomputed read.
  }, { cache: windowed ? 120 : 300 });
}

// The GET's status and headers, no body — see the HEAD convention in CLAUDE.md.
export async function onRequestHead(ctx) {
  const r = await onRequestGet(ctx);
  return new Response(null, { status: r.status, headers: r.headers });
}

/* Every boost sent to this artist's albums, newest-first, a page of
 * CORPUS_PAGE at a time — the publisher-tier twin of fetchShowCorpus, serving
 * /artist's #boosts section through ?corpus=1 and exported so the page Function
 * could one day run it in its own Promise.all. `names` rides along for the same
 * one-component-two-renders reason fetchShowCorpus documents. It was one
 * response capped at 2,000 until 2026-12-01; see CORPUS_PAGE in _common.js. */

async function lookupNames(env, messages) {
  const names = {};
  const mentioned = mentionedPubkeys(messages).slice(0, 90);
  if (!mentioned.length) return names;
  const { results } = await env.DB.prepare(
    `SELECT pubkey, name, display_name FROM profiles
     WHERE pubkey IN (${mentioned.map(() => "?").join(",")})`
  ).bind(...mentioned).all();
  for (const p of results || []) {
    const n = p.display_name || p.name;
    if (n) names[p.pubkey] = n;
  }
  return names;
}

export async function fetchPublisherCorpus(env, guid, { cursor = null } = {}) {
  const where = ["b.podcast_guid IN (SELECT podcast_guid FROM podcasts WHERE publisher_guid = ? AND COALESCE(medium,'podcast') = 'music')"];
  const args = [guid];
  if (!corpusCursorWhere(cursor, true, where, args)) return null;
  const { results } = await env.DB.prepare(
    `${CREDITED_BOOST_SELECT}
     WHERE ${where.join(" AND ")}
     ORDER BY ${corpusOrder(true)} LIMIT ?`
  ).bind(...args, CORPUS_PAGE + 1).all();

  const rows = results || [];
  const truncated = rows.length > CORPUS_PAGE;
  const kept = truncated ? rows.slice(0, CORPUS_PAGE) : rows;
  const names = await lookupNames(env, kept.map((r) => r.message));
  return {
    boosts: kept.map(boostRecord), truncated, count: kept.length, names,
    next_cursor: truncated ? encodeCorpusCursor(kept[kept.length - 1]) : null,
  };
}

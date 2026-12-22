// GET /api/search-mi?q=<query>[&sort=<key>][&in=<view>] — the "Search Music Index"
// section of /search, rendered on its own (Reed, 2026-12-22).
//
// /api/search-pi's twin, for the same reason: the button under our results
// loads its answer in place (assets/js/search-page.js), so the page does not
// reload and the drawers the reader folded stay folded. The HTML is the full
// page's own function (functions/search.js#musicIndexHtml), so the two cannot
// drift; this endpoint adds nothing but the envelope.
//
//   200 { html }   the section: the songs, the no-match line, or the
//                  "didn't answer" line with its retry button
//
// Cached a minute like the page, except a Music Index failure, which is
// never kept (the catalogue layer's third rule, _shared/podcast-index.js).
import { musicIndexHtml, pubkeyQuery, MAX_Q, MI_EACH } from "../search.js";
import { searchMusicIndex } from "../_shared/music-index.js";
import { searchSortOf, searchViewOf } from "../../assets/js/search-sort.js";
import { headOf } from "../_shared/head.js";

export async function onRequestGet({ request, env, waitUntil }) {
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") || "").trim().slice(0, MAX_Q);
  const sort = searchSortOf(url.searchParams.get("sort"));
  // All, Podcasts or Music, as the page's own `in=` (2026-12-22): the answer
  // is the page's section for that view, never another one's.
  const view = searchViewOf(url.searchParams.get("in"));
  const answer = (html, cache) => new Response(JSON.stringify({ html }), {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": cache },
  });
  // A pasted key is a member lookup; the page offers no Music Index search
  // for one, and neither does this. Nor under Podcasts: Music Index holds
  // music alone.
  if (q.length < 2 || pubkeyQuery(q) || view === "podcasts") return answer("", "public, max-age=300");
  const mi = await searchMusicIndex(env, q, { limit: MI_EACH, waitUntil });
  return answer(musicIndexHtml(q, mi, { asked: true, sort, view }), mi.ok ? "public, max-age=60" : "no-store");
}

export const onRequestHead = headOf(onRequestGet);

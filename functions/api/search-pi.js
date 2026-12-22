// GET /api/search-pi?q=<query>[&sort=<key>][&in=<view>] — the "Search Podcast Index"
// section of /search, rendered on its own.
//
// The results page offers Podcast Index as one button under our results
// (functions/search.js#podcastIndexHtml). Followed as a link it reloads the
// page with `&pi=1`, which scrolled the reader to the top and back and
// reopened every drawer they had folded (Reed, 2026-12-11). So
// assets/js/search-page.js asks here instead and puts the answer where the
// button was. The HTML is the same function's output as the full page's, so
// the two cannot drift; this endpoint adds nothing but the envelope.
//
//   200 { html }   the section: the rows, the no-match line, or the
//                  "didn't answer" line with its retry button
//
// Cached a minute like the page, except a Podcast Index failure, which is
// never kept (the catalogue layer's third rule, _shared/podcast-index.js).
import { searchPodcastIndex, podcastIndexHtml, pubkeyQuery, MAX_Q } from "../search.js";
import { searchSortOf, searchViewOf } from "../../assets/js/search-sort.js";
import { headOf } from "../_shared/head.js";

export async function onRequestGet({ request, env }) {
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
  // A pasted key is a member lookup; the page offers no Podcast Index search
  // for one, and neither does this.
  if (q.length < 2 || pubkeyQuery(q)) return answer("", "public, max-age=300");
  const pi = await searchPodcastIndex(env, q, { side: view });
  return answer(podcastIndexHtml(q, pi, { asked: true, sort, view }), pi.ok ? "public, max-age=60" : "no-store");
}

export const onRequestHead = headOf(onRequestGet);

// Sitemap. Static pages plus one entry per show landing page.
//
// The show pages (functions/show/[guid].js) are what made this dynamic: ~922 of
// them, generated entirely from indexed data, and a sitemap is how they get
// found. They're enumerated from D1 rather than from
// /api/data/podcasts/index.json so the qualifying rule lives in one place —
// `title IS NOT NULL`, the same test the page itself applies. A show with no
// title has no artwork, feed or Podcast Index record and its page serves a 404,
// so listing it would advertise a dead URL.
//
// The episode pages (functions/episode/[guid].js) are enumerated too, but NOT
// all of them, and the floor is the interesting part. 6,682 episodes qualify for
// a page against 934 shows, and the distribution is long-tailed: the median
// episode carrying an indexed boost has ONE booster and TWO boosts. A page built
// on one person's boost is a real page worth existing — it is what a shared link
// resolves to, and it carries a proper Open Graph card — but it is a thin page
// to put in front of a crawler, and 6,682 of them would be the bulk of what this
// document advertises.
//
// So the sitemap lists the episodes with something to read: EPISODE_MIN_BOOSTERS
// or more distinct boosters, which is 2,027 of the 6,682. The rest are indexable
// and are found by link, from a show page or a feed; they are simply not
// promoted. Both halves carry canonical and OG tags either way, because those
// are about the share card rather than about crawling.
//
// Total at those numbers is ~2,963 URLs, still well inside the 50,000-URL
// sitemap limit and needing no sitemap index.
//
// Cached at the edge for 1 hour.

const SITE_ORIGIN = "https://onlyboosts.social";

// Hard cap so a runaway podcasts table can't produce a multi-megabyte document.
// Far above the current 922; if it's ever hit, it's time for a sitemap index.
const MAX_SHOWS = 20000;

// The floor and the cap for episode pages. Three boosters rather than two: two
// is 3,165 rows and includes a great many episodes whose second booster is the
// same person's second app. Three is where a page starts having a community
// section worth crawling.
const EPISODE_MIN_BOOSTERS = 3;
const MAX_EPISODES = 20000;

// The eight feeds are hash routes on "/" (#members etc.), and crawlers
// don't index fragments separately — listing them would just be duplicate
// entries for the same URL.
//
// /stats is deliberately absent: it is a coming-soon placeholder and carries
// `noindex` itself. Add it here when it has a feature behind it.
//
// /boosters was the second such placeholder. It was DELETED on 2026-08-23
// rather than redirected — the homepage's Members tab answers what it promised
// (the member lookup, the top-members wall, the #40HPW boards), and a page that
// was noindex, out of this sitemap and linked from nowhere but the nav and
// footer has no inbound traffic to preserve. `/api/v1/boosters/<npub>` is a
// different path entirely and is live; do not confuse the two.
//
// /shows was a third such placeholder and is now a 301 to /#shows, since the
// Shows feed replaced it. The idea it was holding open is still open, and is
// still worth doing: a crawlable directory page that LINKS the ~930 show pages,
// rather than leaving them reachable only through this sitemap. If that gets
// built it needs a real path of its own and an entry in this list; it is not a
// reason to keep an empty page parked on the URL in the meantime.
const STATIC_URLS = [
  { loc: "/", changefreq: "hourly", priority: "1.0" },
  { loc: "/docs", changefreq: "monthly", priority: "0.6" },
  { loc: "/docs/glossary", changefreq: "monthly", priority: "0.5" },
  { loc: "/docs/membership", changefreq: "monthly", priority: "0.5" },
  { loc: "/docs/the-index", changefreq: "monthly", priority: "0.5" },
  { loc: "/docs/nostr", changefreq: "monthly", priority: "0.5" },
  { loc: "/docs/charts", changefreq: "monthly", priority: "0.5" },
  { loc: "/docs/recommendations", changefreq: "monthly", priority: "0.5" },
  { loc: "/docs/stats", changefreq: "monthly", priority: "0.5" },
  { loc: "/docs/limits", changefreq: "monthly", priority: "0.5" },
  { loc: "/docs/faq", changefreq: "monthly", priority: "0.5" },
  { loc: "/docs/developers", changefreq: "monthly", priority: "0.5" },
  // The chart pages (2026-10-21): the feeds the hash-routed /charts held,
  // one page per chart, and the weekly boards' three views.
  { loc: "/podcasts/shows", changefreq: "hourly", priority: "0.9" },
  { loc: "/podcasts/episodes", changefreq: "hourly", priority: "0.8" },
  { loc: "/music/artists", changefreq: "hourly", priority: "0.8" },
  { loc: "/music/albums", changefreq: "hourly", priority: "0.8" },
  { loc: "/music/songs", changefreq: "hourly", priority: "0.8" },
  { loc: "/playlists", changefreq: "daily", priority: "0.7" },
  { loc: "/boosts", changefreq: "hourly", priority: "0.8" },
  { loc: "/members", changefreq: "daily", priority: "0.7" },
  { loc: "/charts", changefreq: "daily", priority: "0.8" },
  { loc: "/charts/2026", changefreq: "daily", priority: "0.7" },
  // The discovery lists (2026-10-20, most-favorited 2026-12-24): the homepage's rails in full.
  { loc: "/discover/new-shows", changefreq: "daily", priority: "0.7" },
  { loc: "/discover/new-music", changefreq: "daily", priority: "0.7" },
  { loc: "/discover/movers", changefreq: "daily", priority: "0.7" },
  { loc: "/discover/podroll", changefreq: "weekly", priority: "0.6" },
  { loc: "/discover/most-favorited", changefreq: "daily", priority: "0.6" },
];

export async function onRequest({ env }) {
  const today = new Date().toISOString().slice(0, 10);

  const urls = STATIC_URLS.map((u) => ({
    loc: `${SITE_ORIGIN}${u.loc}`,
    // A page that changes monthly or less (/about) carries no lastmod: stamping
    // it with today's date on every fetch teaches Google to ignore the field.
    lastmod: u.changefreq === "monthly" || u.changefreq === "yearly" ? null : today,
    changefreq: u.changefreq,
    priority: u.priority,
  }));

  // Best-effort by design: a D1 hiccup costs the show entries, not the whole
  // document. Throwing here would drop the static pages out of the index too,
  // which is a worse outcome than a temporarily short sitemap.
  try {
    const { results } = await env.DB.prepare(
      `SELECT podcast_guid, latest_ts FROM podcasts
       WHERE title IS NOT NULL AND title <> ''
       ORDER BY total_sats DESC LIMIT ?`
    ).bind(MAX_SHOWS).all();

    for (const r of results || []) {
      if (!r.podcast_guid) continue;
      urls.push({
        loc: `${SITE_ORIGIN}/show/${encodeURIComponent(r.podcast_guid)}`,
        lastmod: tsToDate(r.latest_ts) || today,
        changefreq: "weekly",
        priority: "0.7",
      });
    }
  } catch (err) {
    console.warn("[sitemap] show enumeration failed", err);
  }

  // Separate try, and separate on purpose: this one is a GROUP BY over the whole
  // boosts table where the shows query is a single indexed scan, so it is the
  // half more likely to be slow or to fail. A failure here must not cost the
  // show entries that already succeeded.
  //
  // The join to `episodes` is also the filter — an episode with no title has no
  // page (the same qualifying rule /episode/<guid> applies), so listing one
  // would advertise a 404.
  try {
    const { results } = await env.DB.prepare(
      `SELECT b.item_guid, MAX(b.created_at) AS latest
       FROM boosts b
       JOIN episodes e ON e.item_guid = b.item_guid
       WHERE e.title IS NOT NULL AND e.title <> ''
       GROUP BY b.item_guid
       HAVING COUNT(DISTINCT b.booster_pubkey) >= ?
       ORDER BY SUM(COALESCE(b.sats, 0)) DESC
       LIMIT ?`
    ).bind(EPISODE_MIN_BOOSTERS, MAX_EPISODES).all();

    for (const r of results || []) {
      if (!r.item_guid) continue;
      urls.push({
        // encodeURIComponent, not a template: 9% of item guids contain a slash
        // and 30 are full URLs. See the note at the top of the page Function.
        loc: `${SITE_ORIGIN}/episode/${encodeURIComponent(r.item_guid)}`,
        lastmod: tsToDate(r.latest) || today,
        // An episode's page changes when it gets a new boost, which is rarer
        // than a show's — a show accumulates every one of its episodes'.
        changefreq: "monthly",
        priority: "0.5",
      });
    }
  } catch (err) {
    console.warn("[sitemap] episode enumeration failed", err);
  }

  // The artist pages (functions/artist/[guid].js). The qualifying rule is the
  // page's own: a titled publisher with at least one boost on one of its music
  // feeds. Until 2026-12-12 this listed every titled publisher, and the seven
  // with no boosts on a music feed were 404s in the sitemap (the SEO audit).
  // The figures are the collector's precomputed all-time columns, one
  // definition with the page's CREDITED count, so this reads the podcasts
  // table and never scans boosts. lastmod is the newest boost, as for a show.
  // Separate try for the same reason the episode one has its own: a failure
  // must not cost the entries that already succeeded.
  try {
    const { results } = await env.DB.prepare(
      `SELECT pu.publisher_guid, MAX(p.latest_ts) AS latest
       FROM publishers pu
       JOIN podcasts p ON p.publisher_guid = pu.publisher_guid
       WHERE pu.title IS NOT NULL AND p.medium = 'music' AND p.boost_count > 0
       GROUP BY pu.publisher_guid
       LIMIT 5000`
    ).all();

    for (const r of results || []) {
      if (!r.publisher_guid) continue;
      urls.push({
        loc: `${SITE_ORIGIN}/artist/${encodeURIComponent(r.publisher_guid)}`,
        lastmod: tsToDate(r.latest) || today,
        changefreq: "weekly",
        priority: "0.6",
      });
    }
  } catch (err) {
    console.warn("[sitemap] publisher enumeration failed", err);
  }

  return new Response(renderSitemap(urls), {
    status: 200,
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
}

function tsToDate(ts) {
  if (!ts) return null;
  const d = new Date(Number(ts) * 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

function xmlEscape(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function renderSitemap(urls) {
  const entries = urls
    .map(
      (u) => `  <url>
    <loc>${xmlEscape(u.loc)}</loc>
${u.lastmod ? `    <lastmod>${xmlEscape(u.lastmod)}</lastmod>\n` : ""}    <changefreq>${xmlEscape(u.changefreq)}</changefreq>
    <priority>${xmlEscape(u.priority)}</priority>
  </url>`
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries}
</urlset>
`;
}

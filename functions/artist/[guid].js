// GET /artist/:guid — one artist (publisher), server-rendered at the edge.
//
// The fourth detail page, and deliberately the same page as the other three:
// the back link, the stat tiles, the drawer chrome and the hash machinery come
// out of the shared modules unchanged. The subject is the PUBLISHER tier —
// <podcast:publisher>, the level above an album, which in practice is the
// ARTIST. The surface says "artist" and the data says "publisher", the same
// product/module seam as Podcasts → Episodes.
//
//   /show/<guid>      a show, and the episodes / audience under it
//   /episode/<guid>   one episode, and the audience under that
//   /booster/<npub>   one person, and everything they have boosted
//   /artist/<guid>    one ARTIST, and the albums / audience under them
//
// THE SECTIONS, the show page's set one tier up (Reed's spec): "Albums with
// Nostr Boosts", then "Other Artists This Community Boosts", the Nostr
// Community wall, and #boosts with the shared range/sort machinery.
//
// ⚠️ MUSIC ONLY, EVERYWHERE ON THIS PAGE — Reed's call, 2026-08-31, reversing
// the launch arrangement (a #shows section for the not-music declaring shows
// beside #albums, with the tiles aggregating both halves, the tier being
// ownership). The surface says ARTIST and lives under Music, so every query
// here filters the declaring shows to COALESCE(medium,'podcast') = 'music':
// the tiles, the album list, the community rollup, the wall and the boost
// list all describe one music corpus, matching /api/v1/publishers. An
// artist's podcast-side shows still exist on Shows/Episodes and their own
// /show pages; they are simply not part of the artist tier. The #shows
// section is GONE (a removal, not a rename — the frozen-id rule guards
// renames); its id lives on at /show, where it always also existed.
//
// ⚠️ INDEX-ONLY, like the Artists feed's drawer (Reed's call, 2026-08-30): the
// album list is `podcasts WHERE publisher_guid` — the shows whose boosts are
// this page's own figures — and never `publisher_albums`, the artist's
// catalogue file, which stays collected and unrendered.
//
// ⚠️ NO BOOST BUTTON, deliberately. /api/value resolves through Podcast Index,
// which cannot see most publisher feeds (measured: empty object for Wavlake
// artist guids, the majority of the corpus). A button that fails for most
// artists is worse than none; every album row below leads to a page that
// carries one.
//
// NAV/FOOTER markup between the marker comments is GENERATED — edit
// partials/nav.html or partials/footer.html and run scripts/sync-partials.js.
// Do not hand-edit it here.
import {
  htmlEscape, isSafeUrl, truncate, num, compact, relTime, jsonForScript,
  renderSupporters, renderBoosts, lookupMentionNames,
} from "../_shared/detail-page.js";
import { feedRanks, renderStatTiles, chartCacheOf } from "../_shared/feed-rank.js";
import { CREDITED, CREDIT_ROW_COLS, CREDIT_ROW_JOINS } from "../_shared/credited.js";
// The two drawers open on the chart formula over their own rows (2026-09-03).
import { chartRanks, rankLabel } from "../../assets/js/rank.js";
import { favoriteButtonHtml } from "../../assets/js/favorite-button.js";
import { detailNotFound } from "../_shared/not-found.js";
import { PAGE_HEADERS } from "../_shared/page-headers.js";

const SITE_ORIGIN = "https://onlyboosts.social";
const OG_FALLBACK = `${SITE_ORIGIN}/assets/og/onlyboosts.png`; // the generic preview card (assets/brand/og_card.html)

// ⚠️ EVERY SECTION id ON THIS PAGE IS A PUBLIC URL, exactly as on the other
// three, and frozen from the day it ships:
//
//   #albums   #community-artists
//
// `#albums` is this page's own (no other page lists albums under a heading);
// `#community-artists` follows `#community-shows` / `#community-episodes` on
// the other pages — the same KIND of section takes the same-shaped id.

// A publisher guid is a UUID everywhere observed; the cap is a guard against a
// kilobyte string reaching a bound query, not a real length.
const GUID_MAX = 200;

// Distinct declaring shows per publisher tops out at 12 today (Haleen's 49 is
// catalogue, not indexed shows); 400 matches the booster page's SHOWS_CAP as a
// guard against a future outlier rather than a window.
const ALBUMS_CAP = 400;

// The community rollup's length. The show page caps at 40; an artist's
// audience is usually smaller and the list is one level more aggregated, so
// this is generous already.
const COMMUNITY_LIMIT = 40;

// The wall's guard against a pathological artist, not a page size — the same
// number and reasoning as SUPPORTER_CAP on /api/v1/podcasts/<guid>.
const SUPPORTER_CAP = 500;

// The boost list at the foot opens on the newest 24, the number every other
// detail page opens on; boost-section.js pages the rest through ?corpus=1.
const BOOSTS_SHOWN = 24;

export async function onRequestGet(context) {
  const { env, params } = context;
  let guid = params.guid;
  if (Array.isArray(guid)) guid = guid[0];
  try { guid = decodeURIComponent(guid); } catch { /* keep the raw form */ }
  if (!guid || guid.length > GUID_MAX) return notFound(context, guid);

  const [pub, albums, totals, community, supporters, boosts] = await Promise.all([
    env.DB.prepare(
      `SELECT publisher_guid, feed_url, title, image, artwork, description, show_count
       FROM publishers WHERE publisher_guid = ?`
    ).bind(guid).first(),

    // The indexed MUSIC albums, ranked by what they took — the same list, in
    // the same order, as /api/v1/publishers/<guid> serves the feed card's
    // drawer. Filters literal, not bound: the extracted-SQL tests keep their
    // parameter shape.
    env.DB.prepare(
      `SELECT podcast_guid, title, image, artwork, medium,
              boost_count, total_sats, booster_count, latest_ts
       FROM podcasts WHERE publisher_guid = ?
         AND COALESCE(medium,'podcast') = 'music'
       ORDER BY total_sats DESC, podcast_guid LIMIT ?`
    ).bind(guid, ALBUMS_CAP).all(),

    // The stat tiles: aggregated live rather than summed from the precomputed
    // columns, so the figures and the community rollup are computed over the
    // same rows in the same render.
    env.DB.prepare(
      `SELECT COUNT(DISTINCT b.event_id) AS boosts, COALESCE(SUM(b.sats), 0) AS sats,
              COUNT(DISTINCT b.booster_pubkey) AS boosters,
              MAX(b.created_at) AS latest_ts
       FROM ${CREDITED} b
       WHERE b.podcast_guid IN (SELECT podcast_guid FROM podcasts WHERE publisher_guid = ? AND COALESCE(medium,'podcast') = 'music')`
    ).bind(guid).first(),

    // What else this artist's community boosts — the show page's community
    // rollup, one tier up. The community is everyone who boosted any of this
    // artist's albums; the rollup is every OTHER artist those people boost.
    //
    // ALL TIME ONLY, the show page's reasoning verbatim: audience overlap is a
    // standing fact, not a recent one.
    //
    // ⚠️ NOT SPLIT ON MEDIUM, and unlike the /show rollup's history this is
    // not a decision waiting to be reversed: every row here is a PUBLISHER,
    // one pool with no partition to cross — the 9 podcast-side declaring
    // shows aggregate into their artists like everything else. The medium
    // split separates kinds of SHOW; this list holds none.
    //
    // Every row is titled by the WHERE (the qualifying rule /artist itself
    // applies), so every row links. Fails quietly: a rollup below the fold
    // must never cost a reader the page they came for.
    env.DB.prepare(
      `WITH community AS (
         SELECT DISTINCT b.booster_pubkey
         FROM ${CREDITED} b
         WHERE b.podcast_guid IN (SELECT podcast_guid FROM podcasts WHERE publisher_guid = ? AND COALESCE(medium,'podcast') = 'music')
       )
       SELECT pc.publisher_guid, pub.title, pub.image, pub.artwork,
              COUNT(*)                         AS cs_boosts,
              SUM(COALESCE(b.sats, 0))         AS cs_sats,
              COUNT(DISTINCT b.booster_pubkey) AS cs_members
       FROM boosts b
       JOIN community c    ON c.booster_pubkey   = b.booster_pubkey
       JOIN podcasts pc    ON pc.podcast_guid    = b.podcast_guid
       JOIN publishers pub ON pub.publisher_guid = pc.publisher_guid
       WHERE pc.publisher_guid <> ?
         AND pub.title IS NOT NULL
         AND COALESCE(pc.medium,'podcast') = 'music'
       GROUP BY pc.publisher_guid
       ORDER BY cs_members DESC, cs_boosts DESC, cs_sats DESC, pc.publisher_guid
       LIMIT ?`
    ).bind(guid, guid, COMMUNITY_LIMIT).all().catch((err) => {
      console.warn("[artist] community rollup failed", err);
      return { results: [] };
    }),

    // The Nostr Community wall: boosters ranked by sats sent to this artist's
    // albums, all time — fetchSupporters on /api/v1/podcasts/<guid>, one tier
    // up, with the same total order so an edge-cached render cannot swap ties.
    env.DB.prepare(
      `SELECT b.booster_pubkey, b.booster_npub,
              SUM(COALESCE(b.sats, 0)) AS sats,
              COUNT(DISTINCT b.event_id) AS boosts,
              MAX(b.created_at)        AS latest,
              pr.name, pr.display_name, pr.picture
       FROM ${CREDITED} b
       LEFT JOIN profiles pr ON pr.pubkey = b.booster_pubkey
       WHERE b.podcast_guid IN (SELECT podcast_guid FROM podcasts WHERE publisher_guid = ? AND COALESCE(medium,'podcast') = 'music')
       GROUP BY b.booster_pubkey
       ORDER BY sats DESC, boosts DESC, b.booster_pubkey
       LIMIT ?`
    ).bind(guid, SUPPORTER_CAP).all(),

    // The newest 24 boosts to any of the artist's albums. The show is SELECTed
    // (p_title) because each row's album is new information here, the same
    // reasoning as /booster's list; the whole corpus is behind ?corpus=1.
    env.DB.prepare(
      `SELECT b.event_id, b.booster_pubkey, b.booster_npub, b.created_at,
              ${CREDIT_ROW_COLS},
              b.item_guid, b.podcast_guid, b.message, b.client_id,
              e.title AS e_title, e.episode_number AS e_num,
              p.title AS p_title,
              pr.name AS pr_name, pr.display_name AS pr_dname, pr.picture AS pr_pic
       FROM ${CREDITED} b
       JOIN podcasts p ON p.podcast_guid = b.podcast_guid
       LEFT JOIN episodes e ON e.item_guid = b.item_guid
       LEFT JOIN profiles pr ON pr.pubkey = b.booster_pubkey${CREDIT_ROW_JOINS}
       WHERE b.podcast_guid IN (SELECT podcast_guid FROM podcasts WHERE publisher_guid = ? AND COALESCE(medium,'podcast') = 'music')
       ORDER BY b.created_at DESC, b.event_id DESC LIMIT ?`
    ).bind(guid, BOOSTS_SHOWN).all(),
  ]);

  // The qualifying rule: a publisher row WITH a title. The one bare row (a
  // stale link resolving to a non-publisher feed) 404s, matching the listing
  // endpoint's `title IS NOT NULL` — a page with no name, no art and no
  // description is not a page. And no boosts means no figures to be a page
  // about, same as /booster.
  if (!pub || !pub.title) return notFound(context, guid);
  if (!totals || !Number(totals.boosts)) return notFound(context, guid);

  const boostRows = boosts.results || [];
  // The second batch, needing the first's results — the booster page's shape.
  // feedRanks never throws; null renders tiles with no rank line.
  const [names, ranks] = await Promise.all([
    lookupMentionNames(env, boostRows.map((r) => r.message)),
    feedRanks(env.DB, "publisher", {
      guid,
      sats: totals.sats,
      boosts: totals.boosts,
      boosters: totals.boosters,
    }, chartCacheOf(context)),
  ]);

  const html = renderArtistPage({
    pub,
    albums: albums.results || [],
    totals,
    community: community.results || [],
    /* ⚠️ RAW ROWS, NEVER REMAPPED. supporterCard reads the D1 column names
     * (booster_pubkey, booster_npub, picture, display_name) — the shape /show
     * passes. The first cut remapped to the API's {pk, npub, pic} shape and
     * every avatar rendered the blank circle with its link gone, while the
     * names survived by field-name coincidence. Caught by Reed on the preview,
     * 2026-08-30; the test now pins the pass-through. */
    supporters: supporters.results || [],
    boosts: boostRows,
    names,
    ranks,
  });

  return new Response(html, {
    status: 200,
    headers: {
      ...PAGE_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
      // Two minutes is the collector's tick; same as /show, and honored at
      // the edge since the zone Cache Rule of 2026-09-07.
      "Cache-Control": "public, max-age=120",
    },
  });
}

// The GET's status and headers, no body — see the HEAD convention in CLAUDE.md.
export async function onRequestHead(ctx) {
  const r = await onRequestGet(ctx);
  return new Response(null, { status: r.status, headers: r.headers });
}

// ── the page ─────────────────────────────────────────────────────────────────

function renderArtistPage({ pub, albums, totals, community, supporters, boosts, names, ranks }) {
  const title = pub.title;
  // Every row is music by the query's own filter; the variable keeps its name
  // because everything downstream reads it.
  const albumRows = albums;
  const pageUrl = `${SITE_ORIGIN}/artist/${encodeURIComponent(pub.publisher_guid)}`;
  const art = isSafeUrl(pub.image) ? pub.image : null;
  const art2 = isSafeUrl(pub.artwork) && pub.artwork !== art ? pub.artwork : null;

  const ogTitle = `${title} — Boosts on Nostr | OnlyBoosts`;
  // The one string that travels without the page around it — full scope
  // sentence, never trimmed. Same rule as every other detail page.
  const albumCount = albumRows.length;
  const one = totals.boosters === 1;
  const ogDesc =
    `${num(totals.boosters)} Nostr booster${one ? " has" : "s have"} sent ` +
    `${num(totals.sats)} sats to ${title}’s albums across ` +
    `${num(totals.boosts)} boost${totals.boosts === 1 ? "" : "s"}. Counts cover ` +
    `only boosts published to Nostr; most boosting is keysend and never appears.`;

  const ld = {
    "@context": "https://schema.org",
    "@type": "MusicGroup",
    name: title,
    url: pageUrl,
    ...(art ? { image: art } : {}),
    ...(isSafeUrl(pub.feed_url) ? { mainEntityOfPage: pageUrl } : {}),
  };

  const stats = [
    { key: "sats", label: "sats", value: compact(totals.sats), exact: num(totals.sats) },
    { key: "boosts", label: totals.boosts === 1 ? "boost" : "boosts", value: num(totals.boosts), exact: num(totals.boosts) },
    { key: "boosters", label: totals.boosters === 1 ? "booster" : "boosters", value: num(totals.boosters), exact: num(totals.boosters) },
  ];

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />

  <!-- Shared CSP. Every page carries the same policy so tightening happens in
       lockstep; see CLAUDE.md. -->
  <meta http-equiv="Content-Security-Policy" content="
    default-src 'self';
    script-src 'self' 'sha256-0N+ktSxMf5YL0mcjPDWNYAZM5Z66bJSQsmSfYEjcgVs=' 'sha256-29YR7Ci1Vl9DYcpuiU8/teUvvkrKWzsTeGHAGSWMPXc=' 'sha256-JK0vRd1SPXjCMxgasUq0gSIEWjDD4MdYOz3tJ88uCFQ=' 'sha256-Q+rIPr7va4/cNYOVM5sqH6uH+jY9upPS2Txgn35WLJA=' 'sha256-jLpPx4uxwRWERu5QpUY5T0y8S2xAs7oBZSugfu1PQjo=' 'sha256-xl5E3xMk154vWl/wNJ2Qg+j7NUv/7eRuEbq/3fiiV3U=' 'wasm-unsafe-eval' https://static.cloudflareinsights.com/beacon.min.js https://static.cloudflareinsights.com/beacon.min.js/;
    style-src 'self' 'unsafe-inline';
    img-src 'self' data: https:;
    font-src 'self' data:;
    connect-src 'self' https: wss:;
    media-src 'self' https: blob:;
    base-uri 'self';
    form-action 'self';
    object-src 'none';
  " />

  <title>${htmlEscape(ogTitle)}</title>
  <meta name="description" content="${htmlEscape(ogDesc)}" />
  <link rel="canonical" href="${htmlEscape(pageUrl)}" />
  <link rel="icon" type="image/png" href="/assets/onlyboosts_favicon.png?v=d5" />

  <link rel="manifest" href="/manifest.webmanifest" />
  <meta name="theme-color" content="#00aff0" />
  <link rel="apple-touch-icon" href="/assets/onlyboosts_pfp.png?v=d5" />
  <meta name="mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <meta name="apple-mobile-web-app-title" content="OnlyBoosts" />

  <meta property="og:type" content="website" />
  <meta property="og:url" content="${htmlEscape(pageUrl)}" />
  <meta property="og:title" content="${htmlEscape(ogTitle)}" />
  <meta property="og:description" content="${htmlEscape(ogDesc)}" />
  <meta property="og:site_name" content="OnlyBoosts" />
  <meta property="og:image" content="${htmlEscape(art || OG_FALLBACK)}" />
  <meta property="og:image:alt" content="${htmlEscape(art ? `Artwork for ${title}` : "OnlyBoosts")}" />
  <!-- The card type follows the image: artist artwork is square (it is podcast
       artwork one tier up), so a large card would slice it into a band. Same
       rule, same reasoning, as the other three pages. -->
  <meta name="twitter:card" content="${art ? "summary" : "summary_large_image"}" />
  <meta name="twitter:title" content="${htmlEscape(ogTitle)}" />
  <meta name="twitter:description" content="${htmlEscape(ogDesc)}" />
  <meta name="twitter:image" content="${htmlEscape(art || OG_FALLBACK)}" />
  <meta name="twitter:image:alt" content="${htmlEscape(art ? `Artwork for ${title}` : "OnlyBoosts")}" />
  ${isSafeUrl(pub.feed_url) ? `<link rel="alternate" type="application/rss+xml" title="${htmlEscape(title)}" href="${htmlEscape(pub.feed_url)}" />` : ""}

  <script type="application/ld+json">
  ${jsonForScript(ld)}
  </script>

  <link rel="preload" as="font" type="font/woff2" href="/assets/fonts/source-serif-4.woff2" crossorigin />
  <link rel="preload" as="font" type="font/woff2" href="/assets/fonts/playfair-display.woff2" crossorigin />

  <link rel="stylesheet" href="/assets/css/nav.css?v=ob-v553" />
  <link rel="stylesheet" href="/assets/css/footer.css?v=ob-v553" />
  <link rel="stylesheet" href="/assets/css/theme.css?v=ob-v553" />
  <link rel="stylesheet" href="/assets/css/page.css?v=ob-v553" />
  <link rel="stylesheet" href="/assets/css/show-page.css?v=ob-v553" />
  <link rel="stylesheet" href="/assets/css/supporter-wall.css?v=ob-v553" />
  <!-- The boost note card and its reaction bar, for #boosts — the same
       .note-card every other detail page's list paints. -->
  <link rel="stylesheet" href="/assets/css/boosts-thread.css?v=ob-v553" />
  <link rel="stylesheet" href="/assets/css/boost-actions.css?v=ob-v553" />
</head>
<body data-artist-guid="${htmlEscape(pub.publisher_guid)}">

<!-- NAV:START (generated by scripts/sync-partials.js — edit the partial) -->
<!-- ══════════════════════════════ NAV ══════════════════════════════
     SHARED NAV — single source of truth. Do NOT edit the copies inside the
     page files; edit THIS file, then run scripts/sync-partials.js to
     push it into every page (between the NAV:START / NAV:END markers).
     Styles live in /assets/css/nav.css; behavior in /assets/js/nav.js and
     /assets/js/nav-search.js.

     THE BAR, SINCE 2026-10-17 (Reed's pick, direction A of the discovery
     homepage mockups): logo and wordmark, the sections, the site search in
     the middle, then an About link and the account control (Donate moved to
     /about#support on 2026-11-26, Reed's call; the theme toggle moved into
     the account menu on 2026-12-23). On a
     phone the links fold into the hamburger's overlay (the Explore menu,
     which is also the site map the footer mirrors) and the search drops to
     its own full-width row under the bar.

     THE RIBBONS, SINCE 2026-10-20 (Reed's call, after Rotten Tomatoes' section
     menus): Podcasts, Music and #40HPW each open a ribbon under the bar with
     two top-five lists, a Discover column of that side's rails, and the first
     list's #1 at the right. Each ribbon is a <details>, so it opens with no
     script; /assets/js/nav-ribbons.js adds hover, Escape, outside-click and
     fills the lists from the chart endpoints the first time a ribbon opens
     (the lists are data and the nav is a partial on every page, static ones
     included, so they are never rendered at the edge). Boosts is a plain link
     and Charts was one until it got its own ribbon on 2026-11-21 (2026-10-21): the weekly boards' own page, where the #40HPW
     link of 2026-10-20 landed once the boards moved there, and the boost
     feed's own page, the two places people kept asking for. Every section
     is a PAGE since 2026-10-21 (/podcasts, /music, /members, /charts,
     /boosts); the hash-routed charts page is forwarded. THE THIRD RIBBON IS
     NAMED #40HPW AND OPENS /charts#hpw SINCE 2026-11-22, /charts/hpw FROM 2026-10-21 (Reed's call: the
     challenge is what people open that ribbon for, and its board is the
     ribbon's first list); it was Members for one day. Its key stays
     data-ribbon="members", its Discover column still carries Top Members,
     and the footer keeps the Members entry, /members being a page. The desktop links,
     the overlay's groups and the footer's Browse group name the same
     places; change them together.
     ⚠️ A RIBBON'S LIST SLOT IS data-ribbon-list="<key>" AND THE KEYS ARE
     nav-ribbons.js's SOURCES. The Discover links are static. -->
<!-- Theme boot. Runs before the nav (the first visible element) is parsed,
     so a dark page never flashes light. A choice is per-browser
     (localStorage key ob-theme, 'dark' or 'light'); with none, the page
     follows the device's own setting (prefers-color-scheme), since
     2026-12-23: Reed watched a newcomer's very first click be the theme
     toggle. The control is the account menu's Theme row (Device, Light,
     Dark), for a member or a visitor with a wallet, and the footer's Theme
     line for everyone; nav.js owns everything after this (window.OBTheme, the device
     listener, cross-tab sync, the footer line).
     ⚠️ No backticks or dollar-brace in this file — sync-partials.js injects
     it into the edge Functions inside a template literal and exits nonzero
     if either appears. -->
<script>
(function () {
  var t = null;
  try { t = localStorage.getItem('ob-theme'); } catch (e) { /* storage blocked: the device decides */ }
  var device = false;
  try { device = !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches); } catch (e) {}
  if (t === 'dark' || (t !== 'light' && device)) {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
})();
</script>
<header id="top-nav">
  <div class="nav-inner">
    <!-- The site map behind one trigger: a hamburger and a full-screen
         overlay on a phone, hidden on a desktop where the links are inline.
         The Feeds group mirrors the footer's; they are regrouped together
         or not at all. -->
    <details class="nav-explore">
      <summary aria-label="Open the site menu">
        <span class="nav-explore-glyph" aria-hidden="true">☰</span>
      </summary>
      <div class="nav-explore-panel">
        <div class="nav-explore-head">
          <span>OnlyBoosts</span>
          <button type="button" class="nav-explore-close" aria-label="Close menu">✕</button>
        </div>
        <a class="nav-explore-home" href="/"><span aria-hidden="true">🏠</span> Home</a>
        <div class="nav-explore-groups">
          <!-- ⚠️ ONE ENTRY PER PAGE. Each section is a page since 2026-10-21
               and its bare path opens on its first chart (PAGES in
               charts.html's controller): /podcasts on Shows (Reed, 2026-09-03),
               /music on Songs (2026-12-19), /charts on the Podcasts boards.
               The Global vs Follows axis stays absent: it is a control on the page. -->
          <!-- The three sections are accordions on a phone (Rotten Tomatoes'
               app pattern, Reed's pick 2026-10-20): the row itself opens the
               section's page; the chevron opens that side's Discover links,
               the same links the desktop ribbon's Discover column carries. -->
          <div class="nav-explore-group nav-explore-sections">
            <h4>Browse</h4>
            <details class="nav-explore-acc">
              <summary><a href="/podcasts"><span aria-hidden="true">🎙</span> Podcasts</a><span class="nav-explore-chev" aria-hidden="true">⌄</span></summary>
              <div class="nav-explore-sub">
                <a class="nav-full" href="/podcasts">See the Full Podcast Charts <span aria-hidden="true">→</span></a>
                <a href="/charts#podcasts">Top Podcasts Weekly Chart</a>
                <a href="/podcasts/shows?range=1y">Top Podcasts This Year</a>
                <a href="/podcasts/episodes?range=1y">Top Episodes This Year</a>
                <a href="/discover/new-shows">New and Noteworthy</a>
                <a href="/discover/movers">Podcast Movers</a>
                <a href="/discover/podroll">Podcasters Recommend</a>
                <a href="/#rail-lang-1">Top Podcasts by Language</a>
                <a href="/#rail-follows-latest">Latest From Podcasts You Follow</a>
                <a href="/#rail-recommended">Podcasts Recommended For You</a>
                <a href="/#rail-follows">Top Podcasts From Your Nostr Follows</a>
                <a href="/#rail-because">Because You Boosted</a>
              </div>
            </details>
            <details class="nav-explore-acc">
              <summary><a href="/music"><span aria-hidden="true">🎵</span> Music</a><span class="nav-explore-chev" aria-hidden="true">⌄</span></summary>
              <div class="nav-explore-sub">
                <a class="nav-full" href="/music">See the Full Music Charts <span aria-hidden="true">→</span></a>
                <a href="/music/albums?range=1m">Top Albums This Month</a>
                <a href="/music/songs?range=1y">Top Songs This Year</a>
                <a href="/charts#artists">Top Artists Weekly Chart</a>
                <a href="/discover/new-music">New and Noteworthy</a>
                <a href="/discover/most-favorited">Most Favorited Songs</a>
                <a href="/music/playlists">Music Playlists</a>
                <a href="/#rail-recommended-music">Songs Recommended For You</a>
                <a href="/#rail-follows-songs">Top Songs From Your Nostr Follows</a>
                <a href="/#rail-because">Because You Boosted</a>
              </div>
            </details>
            <details class="nav-explore-acc">
              <summary><a href="/charts#hpw"><span aria-hidden="true">👥</span> #40HPW</a><span class="nav-explore-chev" aria-hidden="true">⌄</span></summary>
              <div class="nav-explore-sub">
                <a href="/charts#hpw">#40HPW Challenge</a>
                <a href="/members">Top Members</a>
                <a href="/boosts">Boost Feed</a>
              </div>
            </details>
            <details class="nav-explore-acc">
              <summary><a href="/charts"><span aria-hidden="true">📈</span> Charts</a><span class="nav-explore-chev" aria-hidden="true">⌄</span></summary>
              <div class="nav-explore-sub">
                <a class="nav-2026" href="/charts/2026"><span class="nav-2026-star" aria-hidden="true">✦</span><span class="nav-2026-text">The Charts of 2026</span><span class="nav-2026-new">New</span></a>
                <span class="nav-explore-label">Full Charts</span>
                <a href="/podcasts/shows">Top Podcasts</a>
                <a href="/podcasts/episodes">Top Episodes</a>
                <a href="/music/songs">Top Songs</a>
                <a href="/music/albums">Top Albums</a>
                <a href="/music/artists">Top Artists</a>
                <span class="nav-explore-label">Weekly Charts</span>
                <a href="/charts#songs">Top Songs Weekly Chart</a>
                <a href="/charts#podcasts">Top Podcasts Weekly Chart</a>
                <a href="/charts#artists">Top Artists Weekly Chart</a>
                <a href="/charts#hpw">#40HPW Weekly Chart</a>
              </div>
            </details>
            <a href="/boosts"><span aria-hidden="true">⚡</span> Boosts</a>
          </div>
          <!-- Stats: the aggregate view over the same data. A coming-soon
               page for now (noindex, out of the sitemap). -->
          <div class="nav-explore-group">
            <h4>Stats</h4>
            <a href="/stats"><span aria-hidden="true">📊</span> Boost Stats</a>
          </div>
          <div class="nav-explore-group">
            <h4>More</h4>
            <a href="/docs"><span aria-hidden="true">ℹ️</span> About</a>
            <a href="https://github.com/ReedBTC/onlyboosts" target="_blank" rel="noopener"><span aria-hidden="true">💻</span> Source</a>
            <a href="#" data-lb-bug-trigger><span aria-hidden="true">🐞</span> Report a bug</a>
          </div>
        </div>
      </div>
    </details>
    <a class="nav-logo" href="/" aria-label="OnlyBoosts home">
      <img src="/assets/onlyboosts_pfp.png" alt="" />
    </a>
    <a class="nav-site-name" href="/">OnlyBoosts</a>
    <nav class="nav-links" aria-label="Main navigation">
      <details class="nav-ribbon" data-ribbon="podcasts">
        <summary><a href="/podcasts">Podcasts</a><span class="nav-ribbon-caret" aria-hidden="true">▾</span></summary>
        <div class="nav-ribbon-panel">
          <div class="nav-ribbon-col">
            <h4>Top Podcasts This Week <a href="/charts#podcasts">View all</a></h4>
            <ol class="nav-ribbon-list" data-ribbon-list="shows-week"></ol>
          </div>
          <div class="nav-ribbon-col">
            <h4>Top Podcasts This Year <a href="/podcasts/shows?range=1y">View all</a></h4>
            <ol class="nav-ribbon-list" data-ribbon-list="shows-year"></ol>
          </div>
          <div class="nav-ribbon-col nav-ribbon-discover">
            <h4>Discover</h4>
            <a class="nav-full" href="/podcasts">See the Full Podcast Charts <span aria-hidden="true">→</span></a>
            <a href="/podcasts/episodes?range=1y">Top Episodes This Year</a>
            <a href="/discover/new-shows">New and Noteworthy</a>
            <a href="/discover/movers">Podcast Movers</a>
            <a href="/discover/podroll">Podcasters Recommend</a>
            <a href="/#rail-lang-1">Top Podcasts by Language</a>
            <a href="/#rail-follows-latest">Latest From Podcasts You Follow</a>
            <a href="/#rail-recommended">Podcasts Recommended For You</a>
            <a href="/#rail-follows">Top Podcasts From Your Nostr Follows</a>
            <a href="/#rail-because">Because You Boosted</a>
          </div>
          <div class="nav-ribbon-feat" data-ribbon-feat="shows-week" hidden>
            <span class="nav-ribbon-eyebrow">#1 Podcast This Week</span>
            <a class="nav-ribbon-feat-art" data-ribbon-feat-art href="#"></a>
            <a class="nav-ribbon-feat-title" data-ribbon-feat-title href="#"></a>
            <span class="nav-ribbon-feat-line" data-ribbon-feat-line></span>
          </div>
        </div>
      </details>
      <details class="nav-ribbon" data-ribbon="music">
        <summary><a href="/music">Music</a><span class="nav-ribbon-caret" aria-hidden="true">▾</span></summary>
        <div class="nav-ribbon-panel">
          <div class="nav-ribbon-col">
            <h4>Top Albums This Month <a href="/music/albums?range=1m">View all</a></h4>
            <ol class="nav-ribbon-list" data-ribbon-list="albums-month"></ol>
          </div>
          <div class="nav-ribbon-col">
            <h4>Top Songs This Year <a href="/music/songs?range=1y">View all</a></h4>
            <ol class="nav-ribbon-list" data-ribbon-list="songs-year"></ol>
          </div>
          <div class="nav-ribbon-col nav-ribbon-discover">
            <h4>Discover</h4>
            <a class="nav-full" href="/music">See the Full Music Charts <span aria-hidden="true">→</span></a>
            <a href="/charts#artists">Top Artists Weekly Chart</a>
            <a href="/discover/new-music">New and Noteworthy</a>
            <a href="/discover/most-favorited">Most Favorited Songs</a>
            <a href="/music/playlists">Music Playlists</a>
            <a href="/#rail-recommended-music">Songs Recommended For You</a>
            <a href="/#rail-follows-songs">Top Songs From Your Nostr Follows</a>
            <a href="/#rail-because">Because You Boosted</a>
          </div>
          <div class="nav-ribbon-feat" data-ribbon-feat="albums-month" hidden>
            <span class="nav-ribbon-eyebrow">#1 Album This Month</span>
            <a class="nav-ribbon-feat-art" data-ribbon-feat-art href="#"></a>
            <a class="nav-ribbon-feat-title" data-ribbon-feat-title href="#"></a>
            <span class="nav-ribbon-feat-line" data-ribbon-feat-line></span>
          </div>
        </div>
      </details>
      <details class="nav-ribbon" data-ribbon="members">
        <summary><a href="/charts#hpw">#40HPW</a><span class="nav-ribbon-caret" aria-hidden="true">▾</span></summary>
        <div class="nav-ribbon-panel">
          <div class="nav-ribbon-col">
            <h4>#40HPW This Week <a href="/charts#hpw">View all</a></h4>
            <ol class="nav-ribbon-list" data-ribbon-list="hpw-week"></ol>
          </div>
          <div class="nav-ribbon-col">
            <h4>Largest Boosts This Week <a href="/boosts">View all</a></h4>
            <ol class="nav-ribbon-list" data-ribbon-list="boosts-week"></ol>
          </div>
          <div class="nav-ribbon-col nav-ribbon-discover">
            <h4>Discover</h4>
            <a href="/charts#hpw">#40HPW Challenge</a>
            <a href="/members">Top Members</a>
            <a href="/boosts">Boost Feed</a>
          </div>
          <div class="nav-ribbon-feat" data-ribbon-feat="hpw-week" hidden>
            <span class="nav-ribbon-eyebrow">Leading #40HPW This Week</span>
            <a class="nav-ribbon-feat-art" data-ribbon-feat-art href="#"></a>
            <a class="nav-ribbon-feat-title" data-ribbon-feat-title href="#"></a>
            <span class="nav-ribbon-feat-line" data-ribbon-feat-line></span>
          </div>
        </div>
      </details>
      <!-- The Charts ribbon (Reed, 2026-11-21): the weekly boards and the
           year's, one gesture from anywhere. Top Songs This Week first, the
           board the podcast counts down. ⚠️ THE FULL CHARTS ARE NAMED HERE,
           ALL FIVE, ABOVE THE WEEKLY ONES (Reed, 2026-11-29: he could not
           find them; the two "See the Full … Charts" lines at the foot of
           the columns were not enough). -->
      <details class="nav-ribbon" data-ribbon="charts">
        <summary><a href="/charts">Charts</a><span class="nav-ribbon-caret" aria-hidden="true">▾</span></summary>
        <div class="nav-ribbon-panel">
          <div class="nav-ribbon-col">
            <h4>Top Songs This Week <a href="/charts#songs">View all</a></h4>
            <ol class="nav-ribbon-list" data-ribbon-list="songs-week"></ol>
          </div>
          <div class="nav-ribbon-col">
            <h4>Top Podcasts This Week <a href="/charts#podcasts">View all</a></h4>
            <ol class="nav-ribbon-list" data-ribbon-list="shows-week"></ol>
          </div>
          <div class="nav-ribbon-col nav-ribbon-discover">
            <h4>Charts</h4>
            <a class="nav-2026" href="/charts/2026"><span class="nav-2026-star" aria-hidden="true">✦</span><span class="nav-2026-text">The Charts of 2026</span><span class="nav-2026-new">New</span></a>
            <span class="nav-ribbon-group">Full Charts</span>
            <a href="/podcasts/shows">Top Podcasts</a>
            <a href="/podcasts/episodes">Top Episodes</a>
            <a href="/music/songs">Top Songs</a>
            <a href="/music/albums">Top Albums</a>
            <a href="/music/artists">Top Artists</a>
            <span class="nav-ribbon-group">Weekly Charts</span>
            <a href="/charts#songs">Top Songs Weekly Chart</a>
            <a href="/charts#podcasts">Top Podcasts Weekly Chart</a>
            <a href="/charts#artists">Top Artists Weekly Chart</a>
            <a href="/charts#hpw">#40HPW Weekly Chart</a>
          </div>
          <div class="nav-ribbon-feat" data-ribbon-feat="songs-week" hidden>
            <span class="nav-ribbon-eyebrow">#1 Song This Week</span>
            <a class="nav-ribbon-feat-art" data-ribbon-feat-art href="#"></a>
            <a class="nav-ribbon-feat-title" data-ribbon-feat-title href="#"></a>
            <span class="nav-ribbon-feat-line" data-ribbon-feat-line></span>
          </div>
        </div>
      </details>
      <a href="/boosts">Boosts</a>
    </nav>
    <!-- The site search. nav-search.js turns typing into a grouped menu
         (shows, episodes, artists, members); Enter, or the form with no
         script, lands on /search?q=, the full results page. -->
    <form class="nav-search" role="search" action="/search" method="get" data-nav-search autocomplete="off">
      <svg class="nav-search-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-3.5-3.5"></path></svg>
      <label class="nav-sr-only" for="nav-search-q">Search OnlyBoosts</label>
      <input id="nav-search-q" type="search" name="q" placeholder="Search shows, episodes, artists, members" autocomplete="off" spellcheck="false" />
      <div class="nav-search-menu" role="listbox" aria-label="Search results" hidden></div>
    </form>
    <!-- About, where Donate sat until 2026-11-26 (Reed's call: the button
         moved to /about#support and a small link to that page took its
         place). The overlay and the footer carry About as well. The theme
         toggle that sat between it and the account control moved into the
         account menu on 2026-12-23 (Theme: Device, Light, Dark). -->
    <a class="nav-about" href="/docs">About</a>
    <div id="lb-identity-slot" aria-label="Account">
      <!-- Static placeholder swapped out by IdentityWidget once the
           bundle loads. Picks shimmer vs sign-in based on whether a
           saved session exists; populated by inline script below. -->
    </div>
  </div>
</header>
<!-- NAV:END -->

<main class="show-main">

  <a class="show-back" href="/music/artists" data-show-back>
    <span class="show-back-arrow" aria-hidden="true">←</span><span data-back-label>All Artists</span>
  </a>

  ${renderHeader(pub, art, art2, title, albumCount, totals, stats, ranks)}

  ${renderAlbums(albumRows)}

  ${renderSupporters(supporters, {
    sub: `Everyone who has boosted ${htmlEscape(title)}’s albums on Nostr, ranked by sats sent, all time.`,
    empty: `No boosters recorded for this artist yet.`,
  })}

  <!-- Below the wall since 2026-09-03, with /show and /episode. -->
  ${renderCommunityArtists(community)}

  ${renderBoosts(boosts, names, {
    heading: "Boosts",
    sub: `Every boost sent to ${htmlEscape(title)}’s albums, as published to Nostr.`,
    noun: "album",
    // TRUE twice: every row here targets a different track and a different
    // album, so both halves are the row's content rather than a repeat of the
    // <h1> — the /booster arrangement, minus its linkBooster exception.
    showTarget: true,
    showShow: true,
    total: totals.boosts,
    state: { page: BOOSTS_SHOWN },
  })}

</main>

<!-- FOOTER:START (generated by scripts/sync-partials.js — edit the partial) -->
<!-- ══════════════════════════════ FOOTER ══════════════════════════════
     SHARED FOOTER — single source of truth. Do NOT edit the copies inside
     the page files; edit THIS file, then run scripts/sync-partials.js
     to push it into every page (between FOOTER:START / FOOTER:END markers).
     Styles live in /assets/css/footer.css. -->
<footer id="site-footer">
  <div class="footer-top">

    <div class="footer-col footer-about">
      <h3>OnlyBoosts</h3>
      <p>A Nostr client for only podcast boosts. Every Podcasting 2.0 boostagram published to Nostr, cached and indexed for stats by episode, show and booster. Sort, filter, search, view all or just see boosts from your Nostr follows.</p>
    </div>

    <!-- Same two groups as the nav's Explore menu, in the same order — the
         footer is the nav's site map repeated, so they're regrouped together
         or not at all. -->
    <div class="footer-col">
      <!-- ⚠️ ONE ENTRY PER PAGE, and it mirrors the nav's Explore menu exactly.
           The two are the site map and are regrouped together or not at all;
           each section is a page since 2026-10-21 and its bare path opens on
           its first chart. See partials/nav.html. -->
      <h3>Browse</h3>
      <ul>
        <li><a href="/podcasts">🎙 Podcasts</a></li>
        <li><a href="/music">🎵 Music</a></li>
        <li><a href="/members">👥 Members</a></li>
        <li><a href="/charts">📈 Charts</a></li>
        <li><a href="/boosts">⚡ Boosts</a></li>
      </ul>
    </div>

    <div class="footer-col">
      <h3>Stats</h3>
      <ul>
        <li><a href="/stats">📊 Boost Stats</a></li>
      </ul>
    </div>

    <div class="footer-col">
      <h3>Connect</h3>
      <ul>
        <li><a href="/docs">📖 Docs</a></li>
        <li><a href="https://github.com/ReedBTC/onlyboosts" target="_blank" rel="noopener">💻 Site Source</a></li>
        <li><a href="#" data-lb-bug-trigger>🐞 Report a bug</a></li>
      </ul>
    </div>

  </div>
  <div class="footer-bottom">
    <!-- The Theme line (Reed, 2026-12-23): the one theme control a visitor
         who never logs in has, since the account menu's Theme row opens only
         for a member or a visitor with a wallet. On every page, for everyone;
         the same three choices as the menu, through window.OBTheme. Ships
         hidden, so a page without nav.js shows no dead buttons; nav.js
         reveals it and marks the current choice. -->
    <div class="footer-theme" role="group" aria-label="Theme" data-footer-theme hidden>
      <span class="footer-theme-label">Theme:</span>
      <button type="button" data-theme-choice="device" aria-pressed="false">Device</button>
      <button type="button" data-theme-choice="light" aria-pressed="false">Light</button>
      <button type="button" data-theme-choice="dark" aria-pressed="false">Dark</button>
    </div>
    <p class="footer-made">
      Made with <span role="img" aria-label="love">💜</span> by
      <a class="footer-maker" href="https://njump.me/npub1xgyjasdztryl9sg6nfdm2wcj0j3qjs03sq7a0an32pg0lr5l6yaqxhgu7s" target="_blank" rel="noopener">
        <img src="/assets/reed_pfp.png" alt="" width="24" height="24" loading="lazy" />
        Reed
      </a>
    </p>
  </div>
</footer>
<!-- FOOTER:END -->

<script src="/assets/js/nav.js?v=ob-v553" defer></script>
<script src="/assets/js/artist-page.js?v=ob-v553" type="module"></script>
<!-- Lazy widget bootstrap. Plain (non-defer) script at the end of body, as on
     every page — see CLAUDE.md. -->
<script src="/assets/js/nav-widget-boot.js?v=ob-v553"></script>
<script src="/assets/js/sw-register.js?v=ob-v553" defer></script>
</body>
</html>`;
}

// ── The header ───────────────────────────────────────────────────────────────
//
// The show hero's shape with the artist as subject. The sub-line counts the
// INDEXED albums — every one has a boost, so the number is a claim about this
// index and not about the artist's catalogue, which is the same honesty rule
// that keeps episode counts off every surface.
function renderHeader(pub, art, art2, title, albumCount, totals, stats, ranks) {
  return `<header class="show-hero">
    <div class="show-hero-inner">
      <div class="show-art">${
        art
          ? `<img src="${htmlEscape(art)}"${art2 ? ` data-art2="${htmlEscape(art2)}"` : ""} alt="" width="180" height="180" loading="eager" />`
          : `<div class="show-art-blank" aria-hidden="true">🎤</div>`
      }</div>
      <div class="show-ident">
        <p class="show-eyebrow">Artist</p>
        <h1>${htmlEscape(title)}</h1>
        <p class="show-sub">${
          [
            `${num(albumCount)} album${albumCount === 1 ? "" : "s"} with Nostr Boosts`,
            totals.latest_ts ? `Last boosted ${htmlEscape(relTime(totals.latest_ts))}` : null,
          ].filter(Boolean).join(" · ")
        }</p>
        <div class="show-actions">
          ${favoriteButtonHtml({ kind: "artist", guid: pub.publisher_guid, label: title, extraClass: "btn" })}
          ${isSafeUrl(pub.feed_url)
            ? `<a class="btn btn-quiet" href="${htmlEscape(pub.feed_url)}" target="_blank" rel="noopener">RSS feed</a>`
            : ""}
          <button type="button" class="btn btn-quiet" data-share-page>Share</button>
        </div>
      </div>
    </div>
    ${renderDescription(pub.description)}
    <h2 class="show-stats-title">
      <a href="/docs/the-index#keysend">Nostr Boost</a> Stats
    </h2>
    ${renderStatTiles(stats, ranks, { rankFeed: "Artists", backHref: "/music/artists" })}
  </header>`;
}

/* The artist's own bio, off their publisher feed — plain text (the collector
 * strips markup on the way in), paragraphs on blank lines. The same clamp
 * machinery as the show description: show-desc.js adds the More control only
 * when the text overflows, and with no JavaScript it renders in full. */
function renderDescription(description) {
  const text = String(description || "").trim();
  if (!text) return "";
  const body = text.split(/\n\s*\n/).map((p) => {
    const t = p.trim();
    return t ? `<p>${htmlEscape(t)}</p>` : "";
  }).filter(Boolean).join("");
  if (!body) return "";
  return `<div class="show-desc" data-show-desc>
      <div class="show-desc-body" data-show-desc-body>${body}</div>
    </div>`;
}

// ── Albums with Nostr Boosts ─────────────────────────────────────────────────
//
// The show page's episode drawer, one tier up: each row is an ALBUM (a show),
// ranked by sats, linking to its /show page. Every row is indexed by
// construction. No "See All Albums" band link — the catalogue file is
// deliberately unrendered (index-only), so there is nothing off-site to point
// at that this page's rule would allow.
//
// Ships CLOSED, like /show's episode drawer (Reed's call, 2026-09-04); it
// opened by default from launch until then. A #albums deep link still opens
// it through revealHashTarget() in detail-page.js.
function renderAlbums(rows) {
  if (!rows.length) return "";

  return `<section class="show-section show-section--bare" id="albums">
    <details class="ep-drawer" data-artist-albums>
      <summary>Albums with Nostr Boosts<span class="drawer-hint" aria-hidden="true"></span></summary>
      <!-- Ships hidden: a sort control that cannot sort is worse than none.
           artist-page.js reveals it when there are at least two rows. -->
      <div class="cs-controls" data-al-controls hidden></div>
      <ul class="ep-list" data-al-list>
        ${chartRanks(rows, { sats: (a) => a.total_sats, boosts: (a) => a.boost_count, breadth: (a) => a.booster_count })
          .map((e) => albumRow(e.row)).join("\n        ")}
      </ul>
    </details>
  </section>`;
}

/* The #shows section (the not-music declaring shows) lived here from launch
 * to 2026-08-31, when Reed made the artist tier music-only — see the header.
 * A removal, not a rename; git has the section if the tier ever widens. */

function albumRow(a) {
  const art = isSafeUrl(a.image) ? a.image : null;
  const art2 = isSafeUrl(a.artwork) && a.artwork !== art ? a.artwork : null;
  const titled = Boolean(String(a.title || "").trim());
  const music = a.medium === "music";
  const title = titled ? truncate(a.title, 120) : (music ? "Untitled release" : "Unidentified show");
  const boosts = Number(a.boost_count || 0);
  const sats = Number(a.total_sats || 0);
  const boosters = Number(a.booster_count || 0);

  // boosters,boosts,sats,latest — the axes the drawer's sort reorders on,
  // packed the way the show page's episode rows pack theirs.
  const pack = [boosters, boosts, sats, Number(a.latest_ts || 0)].join(",");

  const meta = `${num(sats)} sats · ${num(boosts)} boost${boosts === 1 ? "" : "s"} · ` +
    `${num(boosters)} booster${boosters === 1 ? "" : "s"}`;

  // A declaring show without a title has no /show page (the qualifying rule is
  // the title) and renders as plain text — indexed, so it is still a row.
  return `<li class="ep-row" data-al="${pack}">
          ${art
            ? `<img class="ep-art" src="${htmlEscape(art)}"${art2 ? ` data-art2="${htmlEscape(art2)}"` : ""} alt="" width="44" height="44" loading="lazy" referrerpolicy="no-referrer" />`
            : `<span class="ep-art ep-art--blank" aria-hidden="true">${music ? "💿" : "🎙️"}</span>`}
          <div class="ep-main">
            <p class="ep-title">${
              titled
                ? `<a class="ep-title-link" href="/show/${encodeURIComponent(a.podcast_guid)}" title="Nostr boosts to ${htmlEscape(title)}">${htmlEscape(title)}</a>`
                : htmlEscape(title)
            }</p>
            <p class="ep-meta">${htmlEscape(meta)}</p>
          </div>
        </li>`;
}

// ── Other artists this community boosts ──────────────────────────────────────
//
// The show page's community rollup, one tier up, on the same chrome
// (.cs-drawer / .cs-row) so a reader who screenshots the two cannot tell the
// component apart — only the subject differs. Every figure is scoped to this
// artist's community by the query's join.
function communityMeta(members, boosts, sats) {
  return `${num(members)} community booster${members === 1 ? "" : "s"} · ` +
    `${num(boosts)} boost${boosts === 1 ? "" : "s"} · ${compact(sats)} sats`;
}

function communityArtistRow(r, rank) {
  const art = isSafeUrl(r.image) ? r.image : null;
  const art2 = isSafeUrl(r.artwork) && r.artwork !== art ? r.artwork : null;
  const title = truncate(r.title, 120);
  const members = Number(r.cs_members || 0);
  const boosts = Number(r.cs_boosts || 0);
  const sats = Number(r.cs_sats || 0);

  // No boost pill — the page-wide decision; the artist's own page is one
  // click away and its album rows lead to pages that carry one.
  return `<li class="cs-row" data-cs="${boosts},${sats},${members}">
    <a class="cs-link" href="/artist/${encodeURIComponent(r.publisher_guid)}">
      <span class="cs-rank" aria-hidden="true">${rank}</span>
      ${art
        ? `<img class="cs-art" src="${htmlEscape(art)}"${art2 ? ` data-art2="${htmlEscape(art2)}"` : ""} alt="" width="44" height="44" loading="lazy" referrerpolicy="no-referrer" />`
        : `<span class="cs-art cs-art--blank" aria-hidden="true">🎤</span>`}
      <span class="cs-main">
        <span class="cs-title">${htmlEscape(title)}</span>
        <span class="cs-meta">${htmlEscape(communityMeta(members, boosts, sats))}</span>
      </span>
    </a>
    ${favoriteButtonHtml({ kind: "artist", guid: r.publisher_guid, label: title })}
  </li>`;
}

function renderCommunityArtists(rows) {
  if (!rows.length) return "";

  return `<section class="show-section show-section--bare" id="community-artists">
    <details class="ep-drawer cs-drawer" open data-community-artists>
      <summary>Other Artists This Community Boosts<span class="drawer-hint" aria-hidden="true"></span></summary>
      <div class="cs-controls" data-cs-controls hidden></div>
      <ul class="ep-list cs-list" data-cs-list>
        ${chartRanks(rows, { sats: (r) => r.cs_sats, boosts: (r) => r.cs_boosts, breadth: (r) => r.cs_members })
          .map((e) => communityArtistRow(e.row, rankLabel(e.rank, e.tied))).join("\n        ")}
      </ul>
    </details>
  </section>`;
}

// A guid with no titled publisher behind it. A real 404: the one bare row and
// every unknown guid have nothing to render.
function notFound(context, guid) {
  return detailNotFound(context, {
    title: "Artist Not Found",
    line: `No indexed artist matches <code>${htmlEscape(truncate(String(guid || ""), 80))}</code>.`,
    card: `<p>This page exists for artists whose albums carry at least one Nostr
         boost, linked through the feed's own <code>podcast:publisher</code>
         tag. An artist nobody has boosted has nothing to show here.</p>
      <p><a href="/music/artists">Browse all artists →</a></p>`,
  });
}

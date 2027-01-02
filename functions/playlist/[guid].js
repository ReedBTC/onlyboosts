// GET /playlist/:guid — one music playlist, server-rendered at the edge
// (Reed, 2026-12-18; docs/playlists.md is the authority).
//
// ⚠️ SHAPED LIKE THE ALBUM PAGE (Reed, 2026-12-19: "treat each playlist as an
// album"): the album page's hero and tiles, then its tracks, then the people
// who boosted them, then the boosts on them; the album page's "other albums"
// and "this community also boosts" are left out, at his word. The sections
// come out of the same shared modules as /show's (renderSupporters,
// renderBoosts), over the playlist's songs.
//
//   the hero       art, title, who made it and where, its songs, its place on
//                  the Playlists chart, the show it is drawn from when we
//                  carry it, when its feed last changed, its feed, Share
//   the tiles      the Nostr boosts on its SONGS, all time: the chart's own
//                  record (_shared/playlist-chart.js), one figure everywhere
//   #songs         the songs in the playlist's own order under the curator's
//                  section headers, the first page rendered here, the rest
//                  loaded in place by playlist-page.js
//   #community     everyone who boosted one of its songs, by sats, all time
//   #boosts        the newest boosts on its songs (D1, not the live relay
//                  list: a relay filter over up to 2,097 song guids is not a
//                  filter a relay takes; docs/playlists.md, Round Two)
//   #value-block   the playlist feed's own value block, names and shares,
//                  information only
//
// ⚠️ A BOOST HERE PAYS THE SONG, NEVER THE PLAYLIST. Each song row is the
// results page's song row, wired to the same handler as every song card
// (episode-card-actions.js#onBoostClick): the song's own value block, the
// note exactly as a Songs card's. Nothing on this page reads the playlist's
// value block for a payment, and the note names no playlist.
//
// ⚠️ NO PAGE VIEW RUNS THE CHART'S FIGURES. The tiles and the place come from
// the collector's playlist_windows (or the six-hour KV table before it
// exists); the songs are one keyset page on (playlist_guid, position). The two
// boost sections read the credited rows on the playlist's song set, through
// each arm's item index; the rows each read are in the HTML comment at the
// foot of <main>, which is how they are measured (docs/playlists.md).
//
// NAV/FOOTER markup between the marker comments is GENERATED — edit
// partials/nav.html or partials/footer.html and run scripts/sync-partials.js.
// Do not hand-edit it here.
import {
  htmlEscape, isSafeUrl, truncate, num, compact, jsonForScript, fmtDate,
  lookupMentionNames, renderSupporters, renderBoosts,
} from "../_shared/detail-page.js";
import { renderStatTiles } from "../_shared/feed-rank.js";
import { parseNotes } from "../_shared/rich-text.js";
import { detailNotFound } from "../_shared/not-found.js";
import { PAGE_HEADERS } from "../_shared/page-headers.js";
import { headOf } from "../_shared/head.js";
import { excludedGuids } from "../_shared/podcast-index.js";
import {
  GUID_MAX, SONGS_PAGE, playlistByGuid, playlistSongs, valueRecipients,
  playlistBoostSections, PLAYLIST_BOOSTS_SHOWN,
} from "../_shared/playlists.js";
import { chartRecord } from "../_shared/playlist-chart.js";
import { showPageHref } from "../../assets/js/show-link.js";
import { favoriteButtonHtml } from "../../assets/js/favorite-button.js";
import { songRowsHtml, valueBlockHtml, playlistPageHref } from "../../assets/js/playlist-row.js";
import { boosterPageHref } from "../../assets/js/booster-link.js";

const SITE_ORIGIN = "https://onlyboosts.social";
const OG_FALLBACK = `${SITE_ORIGIN}/assets/og/onlyboosts.png`;

export async function onRequestGet(context) {
  const { env, params } = context;
  let guid = params.guid;
  if (Array.isArray(guid)) guid = guid[0];
  try { guid = decodeURIComponent(guid); } catch { /* keep the raw form */ }
  if (!guid || guid.length > GUID_MAX) return notFound(context, guid);

  let one;
  try {
    one = await playlistByGuid(env, guid);
  } catch (err) {
    console.warn("[playlist] lookup failed", err);
    return unavailable();
  }
  if (!one || one.missing || Number(one.gone) || (await excludedGuids(env)).has(guid)) return notFound(context, guid);

  let page, row, sections, source;
  try {
    [page, row, sections, source] = await Promise.all([
      playlistSongs(env, guid, { limit: SONGS_PAGE }),
      chartRecord(context, guid),
      // The two boost sections may fail alone: the page is the songs first.
      playlistBoostSections(env, guid).catch((err) => {
        console.warn("[playlist] boost sections failed", err);
        return null;
      }),
      sourceShow(env, one.source_feed),
    ]);
  } catch (err) {
    console.warn("[playlist] songs failed", err);
    return unavailable();
  }
  const names = sections ? await lookupMentionNames(env, sections.boosts.map((r) => r.message)) : new Map();

  // The maker's name, when the feed names a key: the profile's, else the
  // feed's own author line.
  let maker = null;
  if (row?.owner_npub && one.owner_pubkey) {
    try {
      const prof = await env.DB.prepare(`SELECT name, display_name FROM profiles WHERE pubkey = ?`).bind(one.owner_pubkey).first();
      maker = { npub: row.owner_npub, name: prof?.display_name || prof?.name || null };
    } catch { maker = { npub: row.owner_npub, name: null }; }
  }

  const html = renderPlaylistPage({ one, row, page, maker, sections, names, source });
  return new Response(html, {
    status: 200,
    headers: {
      ...PAGE_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    },
  });
}

export const onRequestHead = headOf(onRequestGet);

function unavailable() {
  return new Response("This playlist is unavailable right now. Try again in a minute.", {
    status: 503,
    headers: { ...PAGE_HEADERS, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/* The show a playlist is drawn from (`<podcast:txt purpose="source-feed">`,
   on 13 of Chad's lists): linked when our index carries a titled show at that
   feed URL, so the hero can say "Drawn from Mutton, Mead & Music". One read of
   `podcasts` by feed URL, only on a playlist that names one; a miss, or a D1
   without the column, is no link. */
async function sourceShow(env, feedUrl) {
  if (typeof feedUrl !== "string" || !/^https?:\/\//i.test(feedUrl)) return null;
  try {
    const r = await env.DB.prepare(
      `SELECT podcast_guid, title FROM podcasts WHERE feed_url = ? AND title IS NOT NULL AND title <> '' LIMIT 1`
    ).bind(feedUrl).first();
    return r ? { guid: r.podcast_guid, title: r.title } : null;
  } catch (err) {
    console.warn("[playlist] source show lookup failed", err);
    return null;
  }
}

// ── the page ─────────────────────────────────────────────────────────────────

function renderPlaylistPage({ one, row, page, maker, sections, names, source }) {
  const title = one.title || "Untitled playlist";
  const guid = one.guid;
  const pageUrl = `${SITE_ORIGIN}${playlistPageHref(guid)}`;
  const art = isSafeUrl(one.image) ? one.image : null;
  const songs = Number(one.song_count) || 0;
  const figures = {
    sats: Number(row?.sats) || 0,
    boosts: Number(row?.boosts) || 0,
    boosters: Number(row?.boosters) || 0,
    boosted: Number(row?.boosted_songs) || 0,
  };

  const ogTitle = `${title} — Music Playlist | OnlyBoosts`;
  const ogDesc =
    `A music playlist of ${num(songs)} song${songs === 1 ? "" : "s"}${one.author ? ` by ${one.author}` : ""}. ` +
    `Its songs have received ${num(figures.sats)} sats from ${num(figures.boosters)} Nostr booster${figures.boosters === 1 ? "" : "s"} ` +
    `across ${num(figures.boosts)} boost${figures.boosts === 1 ? "" : "s"}. Counts cover only boosts published to Nostr; most boosting is keysend and never appears.`;

  const ld = {
    "@context": "https://schema.org",
    "@type": "MusicPlaylist",
    name: title,
    url: pageUrl,
    numTracks: songs,
    ...(art ? { image: art } : {}),
  };

  const stats = [
    { key: "sats", label: "sats", value: compact(figures.sats), exact: num(figures.sats) },
    { key: "boosts", label: figures.boosts === 1 ? "boost" : "boosts", value: num(figures.boosts), exact: num(figures.boosts) },
    { key: "boosters", label: figures.boosters === 1 ? "booster" : "boosters", value: num(figures.boosters), exact: num(figures.boosters) },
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
  <meta name="twitter:card" content="${art ? "summary" : "summary_large_image"}" />
  <meta name="twitter:title" content="${htmlEscape(ogTitle)}" />
  <meta name="twitter:description" content="${htmlEscape(ogDesc)}" />
  <meta name="twitter:image" content="${htmlEscape(art || OG_FALLBACK)}" />
  <meta name="twitter:image:alt" content="${htmlEscape(art ? `Artwork for ${title}` : "OnlyBoosts")}" />
  ${isSafeUrl(one.feed_url) ? `<link rel="alternate" type="application/rss+xml" title="${htmlEscape(title)}" href="${htmlEscape(one.feed_url)}" />` : ""}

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
  <!-- The album page's two boost sections bring their own sheets: the
       Nostr Community wall's, and the boost cards' (/show's pair). -->
  <link rel="stylesheet" href="/assets/css/supporter-wall.css?v=ob-v553" />
  <link rel="stylesheet" href="/assets/css/boosts-thread.css?v=ob-v553" />
  <link rel="stylesheet" href="/assets/css/boost-actions.css?v=ob-v553" />
</head>
<body data-playlist-guid="${htmlEscape(guid)}">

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

  <a class="show-back" href="/music/playlists" data-show-back>
    <span class="show-back-arrow" aria-hidden="true">←</span><span data-back-label>Playlist Charts</span>
  </a>

  ${renderHeader(one, row, art, title, songs, figures, stats, maker, source)}

  ${renderSongs(page, songs)}

  ${sections ? renderSupporters(sections.community, {
    sub: `Everyone who has boosted ${htmlEscape(title)} or one of its songs on Nostr, ranked by sats, all time.`,
    empty: "No boosters recorded for this playlist or its songs yet.",
  }) : ""}

  ${sections ? renderBoosts(sections.boosts, names, {
    heading: "Boosts to This Playlist and Its Songs",
    sub: sections.boosts.length >= PLAYLIST_BOOSTS_SHOWN
      ? `The newest ${PLAYLIST_BOOSTS_SHOWN} boosts sent to this playlist or to one of its songs, wherever the song was played, as published to Nostr.`
      : "Every boost sent to this playlist or to one of its songs, wherever the song was played, as published to Nostr.",
    noun: "song",
    // The row names the album beside the song: a playlist's songs come from
    // many albums, the one surface besides /booster where that line earns
    // its place.
    showShow: true,
    // Round three: a boost to the playlist itself, and a song boosted through
    // it (where D1 carries the as-signed guid), say so.
    playlistVia: true,
    // Every row painted is every row shipped: no load-more on this page.
    total: sections.boosts.length,
    state: { page: sections.boosts.length },
  }) : ""}

  ${valueBlockHtml(valueRecipients(one.value_json))}
${sections ? `
  <!-- rows read: community ${sections.rows_read.community}, boosts ${sections.rows_read.boosts} (${Object.entries(sections.rows_read.parts || {}).map(([k, v]) => `${k} ${v}`).join(", ")}) -->` : ""}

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
<script src="/assets/js/playlist-page.js?v=ob-v553" type="module"></script>
<!-- Lazy widget bootstrap. Plain (non-defer) script at the end of body, as on
     every page — see CLAUDE.md. -->
<script src="/assets/js/nav-widget-boot.js?v=ob-v553"></script>
<script src="/assets/js/sw-register.js?v=ob-v553" defer></script>
</body>
</html>`;
}

// ── The header ───────────────────────────────────────────────────────────────

/* Who made it and where. The credit links the playlist's page on the app it
   was made on when the source gives one, else the app's own make page; a
   curated source names its curator. A key in the feed's channel
   (<podcast:txt purpose="npub">, or Boost Me Bitch's own account) links the
   maker's /booster page. */
function creditHtml(one, row, maker) {
  const parts = [];
  if (maker?.npub) {
    const href = boosterPageHref(maker.npub, null);
    const name = maker.name || one.author || `${maker.npub.slice(0, 12)}…`;
    parts.push(`Made by ${href ? `<a href="${htmlEscape(href)}">${htmlEscape(truncate(name, 80))}</a>` : htmlEscape(truncate(name, 80))}`);
  } else if (one.author) {
    parts.push(`By ${htmlEscape(truncate(one.author, 80))}`);
  }
  if (row?.credit) {
    const link = isSafeUrl(row.source_page) ? row.source_page : isSafeUrl(row.make_url) ? row.make_url : null;
    parts.push(link
      ? `<a href="${htmlEscape(link)}" target="_blank" rel="noopener">${htmlEscape(row.credit)}</a>`
      : htmlEscape(row.credit));
  }
  return parts.length ? `<p class="show-credit">${parts.join(" · ")}</p>` : "";
}

/* ⚠️ MONEY PATH: BOOST THIS PLAYLIST (round three, Reed, 2026-12-19: "If a
   playlist has a value block, you should be able to boost it ... the same way
   you'd boost an album"). Drawn only when the feed declares a channel value
   block; it ships `hidden` and playlist-page.js reveals it, as the /show
   hero's does. It leads the album hero's one row of actions (Boost, Favorite,
   RSS feed, Share; Reed, 2026-12-19: it sat on a row of its own and the heart
   was missed below it). The button carries the album card's attribute
   contract itself (guid, feed URL, title, noun), so the album's own handler,
   show-card-actions.js#onShowBoost, pays it: /api/value with this playlist's
   guid and feed URL, the channel block read live from the feed. Outside every
   song row (`[data-rr]`): a song's Boost pays the song, never this block. */
function boostButtonHtml(one, title) {
  if (!valueRecipients(one.value_json).length || !(one.guid || isSafeUrl(one.feed_url))) return "";
  return `<button type="button" class="btn btn-boost" data-boost-show data-pl-boost-target data-guid="${htmlEscape(one.guid || "")}" data-title="${htmlEscape(title)}" data-noun="playlist" data-feed-url="${isSafeUrl(one.feed_url) ? htmlEscape(one.feed_url) : ""}" hidden>
            <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" width="14" height="14"><path fill-rule="evenodd" d="M14.615 1.595a.75.75 0 0 1 .359.852L12.982 9.75h7.268a.75.75 0 0 1 .548 1.262l-10.5 11.25a.75.75 0 0 1-1.272-.71l1.992-7.302H3.75a.75.75 0 0 1-.548-1.262l10.5-11.25a.75.75 0 0 1 .913-.143Z" clip-rule="evenodd"/></svg>
            Boost Playlist
          </button>`;
}

/* ⚠️ MONEY PATH: Zap the maker (round five, 2026-12-19). A playlist whose feed
   declares no channel value block may be one its maker chose not to make
   boostable (Reed), so there is no Boost; when the feed names its maker's key
   there is a NIP-57 profile zap to that person instead. Exactly when there is
   no Boost button, never beside one. It is never called a boost: no boost
   note, nothing in this page's boosts or figures. Ships hidden;
   playlist-page.js reveals it only once the maker's Lightning address answers
   as a zap endpoint (allowsNostr and a nostrPubkey), in the browser, because
   that is a verb. "Zap <name>" with the profile's name, else "Zap the
   Curator". docs/money-paths.md, Zapping A Playlist's Maker. */
function zapButtonHtml(one, maker) {
  if (valueRecipients(one.value_json).length) return "";
  const hex = String(one.owner_pubkey || "").toLowerCase();
  if (!maker?.npub || !/^[0-9a-f]{64}$/.test(hex)) return "";
  const name = maker.name ? truncate(String(maker.name).trim(), 40) : "";
  const label = name ? `Zap ${name}` : "Zap the Curator";
  return `<button type="button" class="btn btn-boost" data-pl-zap data-pubkey="${hex}" data-label="${htmlEscape(label)}" hidden>
            <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" width="14" height="14"><path fill-rule="evenodd" d="M14.615 1.595a.75.75 0 0 1 .359.852L12.982 9.75h7.268a.75.75 0 0 1 .548 1.262l-10.5 11.25a.75.75 0 0 1-1.272-.71l1.992-7.302H3.75a.75.75 0 0 1-.548-1.262l10.5-11.25a.75.75 0 0 1 .913-.143Z" clip-rule="evenodd"/></svg>
            ${htmlEscape(label)}
          </button>`;
}

/* The heart (round three, 2026-12-19): Boost Me Bitch's playlist favorite, a
   feed entry in a musicL run, as a .btn in .show-actions like /show's. Only
   for a playlist Podcast Index holds (the chart record's `in_pi`, OB-back's
   column; NULL or absent is no heart). Ships hidden; favorites-ui.js reveals
   it for a signed-in member. */
function heartHtml(one, row, title) {
  if (!row?.in_pi || !one.guid) return "";
  return favoriteButtonHtml({ kind: "show", guid: one.guid, medium: "musicL", label: title, extraClass: "btn" });
}

function renderHeader(one, row, art, title, songs, figures, stats, maker, source) {
  const updated = Number(one.updated) ? fmtDate(Number(one.updated)) : null;
  // The playlist's place on the all-time Playlists chart, the album page's
  // "#3 on Albums" line in words; nothing for a playlist with no boost yet.
  const place = row && Number.isFinite(row.rank) && row.boosts > 0
    ? `<a href="/music/playlists">${row.tied ? "T" : ""}#${num(row.rank)} on the Playlist Charts</a>`
    : null;
  const drawnFrom = source?.guid && source.title
    ? `<p class="show-credit">Drawn from <a href="${htmlEscape(showPageHref(source.guid))}">${htmlEscape(truncate(source.title, 80))}</a></p>`
    : "";
  return `<header class="show-hero">
    <div class="show-hero-inner">
      <div class="show-art">${
        art
          ? `<img src="${htmlEscape(art)}" alt="" width="180" height="180" loading="eager" />`
          : `<div class="show-art-blank" aria-hidden="true">🎵</div>`
      }</div>
      <div class="show-ident">
        <p class="show-eyebrow">Music Playlist</p>
        <h1>${htmlEscape(title)}</h1>
        <p class="show-sub">${
          [
            `${num(songs)} song${songs === 1 ? "" : "s"}`,
            figures.boosted ? `${num(figures.boosted)} with Nostr Boosts` : null,
            place,
            updated ? `Updated ${htmlEscape(updated)}` : null,
          ].filter(Boolean).join(" · ")
        }</p>
        ${creditHtml(one, row, maker)}
        ${drawnFrom}
        <div class="show-actions">
          ${boostButtonHtml(one, title)}
          ${zapButtonHtml(one, maker)}
          ${heartHtml(one, row, title)}
          ${isSafeUrl(one.feed_url)
            ? `<a class="btn btn-quiet" href="${htmlEscape(one.feed_url)}" target="_blank" rel="noopener">RSS feed</a>`
            : ""}
          <button type="button" class="btn btn-quiet" data-share-page>Share</button>
        </div>
      </div>
    </div>
    ${renderDescription(parseNotes(one.description))}
    <h2 class="show-stats-title">
      <a href="/docs/the-index#keysend">Nostr Boost</a> Stats for Its Songs
    </h2>
    ${renderStatTiles(stats, null, { rankFeed: "Playlists", backHref: "/music/playlists" })}
  </header>`;
}

/* The description: publisher text through the rich-text parser, every token
   escaped and every link through isSafeUrl (the /show rule). */
function renderDescription(paragraphs) {
  if (!Array.isArray(paragraphs) || !paragraphs.length) return "";
  const body = paragraphs.map((para) => {
    const inner = para.map((tok) => {
      const v = htmlEscape(String(tok?.v ?? ""));
      if (!v) return "";
      return tok.t === "link" && isSafeUrl(tok.href)
        ? `<a href="${htmlEscape(tok.href)}" target="_blank" rel="noopener noreferrer">${v}</a>`
        : v;
    }).join("");
    return inner ? `<p>${inner}</p>` : "";
  }).filter(Boolean).join("");
  if (!body) return "";
  return `<div class="show-desc" data-show-desc>
      <div class="show-desc-body" data-show-desc-body>${body}</div>
    </div>`;
}

// ── #songs ───────────────────────────────────────────────────────────────────

/* The first page of songs, in the playlist's own order; the button loads the
   next page in place (playlist-page.js), never a reload. A real link to the
   API's next page is not offered: without JavaScript the first page is the
   page.

   ⚠️ THE BUTTON IS THE LIST'S LAST ITEM, INSIDE THE SCROLLER (Reed,
   2026-12-19: "the show more songs should go at the bottom of the scroll feed
   inside the drawer"). `.ep-list` scrolls at 32rem; a button below the box
   lengthened a list the reader could not see grow, so the press read as doing
   nothing. Inside it, the new songs land above it and it moves down with
   them; the last page removes it. */
function renderSongs(page, songs) {
  const rows = songRowsHtml(page.songs);
  const more = page.next == null ? ""
    : `<li class="pl-more"><button type="button" class="btn btn-quiet" data-pl-more data-after="${page.next}">Show More Songs</button></li>`;
  return `<section class="show-section" id="songs">
    <div class="show-section-head">
      <h2>Songs</h2>
      <p class="show-section-sub">In the playlist’s own order. Each Boost pays that song’s own value block.</p>
    </div>
    ${rows
      ? `<ul class="ep-list cs-list" data-pl-songs>${rows}${more}</ul>`
      : `<p class="cs-empty">No songs listed in this playlist yet.</p>`}
    <p class="cs-note">${num(songs)} song${songs === 1 ? "" : "s"} in all.</p>
  </section>`;
}

// A guid we do not list: the site's 404 with this page's wording.
function notFound(context, guid) {
  return detailNotFound(context, {
    title: "Playlist Not Found",
    line: `No playlist we list has the guid <code>${htmlEscape(truncate(guid || "", 80))}</code>.`,
    card: `<p>OnlyBoosts lists the music playlists Boost Me Bitch lists: made on Boost Me Bitch, v4vmusic.com and podtunes.app, and curated by ChadF.</p>
      <p><a href="/music/playlists">Browse the playlists →</a></p>`,
  });
}

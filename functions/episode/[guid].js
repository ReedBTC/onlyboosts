// GET /episode/:guid — one episode's landing page, server-rendered at the edge.
//
// The episode-level counterpart of functions/show/[guid].js, and deliberately
// the same page: the hero, the stat tiles, the Nostr Community wall and the
// boost list are the same components off functions/_shared/detail-page.js, and
// the client half shares detail-page.js on the other side too. What differs is
// the subject, three sections that do not apply, and one that only exists here.
//
// WHY SERVER-RENDERED, when every other page on this site is static HTML plus a
// client fetch: the Open Graph card. This page exists to be shared, and a
// crawler handed an empty shell produces a blank preview, which defeats the
// point. See the same note on the show page.
//
// ⚠️ THE URL KEY IS THE RSS `item_guid`, AND IT IS NOT ALWAYS A UUID. 9% of the
// distinct guids in the index contain a slash and 30 of them are full http(s)
// URLs, which is why it is only ever encoded and bound, never parsed or split.
// Cloudflare Pages keeps an encoded %2F inside a single path segment rather than
// splitting the route on it, so `params.guid` arrives encoded and
// decodeURIComponent recovers the original. Verified against production before
// this page was written.
//
// NAV/FOOTER markup between the marker comments is GENERATED — edit
// partials/nav.html or partials/footer.html and run scripts/sync-partials.js.
// Do not hand-edit it here.
import {
  htmlEscape, jsonForScript, isSafeUrl, num, compact, fmtDate, relTime,
  fmtDuration, truncate, lookupMentionNames,
  renderSupporters, renderBoosts,
} from "../_shared/detail-page.js";
import { itemsFromBoosts, renderCardPage, CARDS_PER_PAGE } from "../_shared/episode-cards.js";
// The stat tiles, each carrying its all-time global rank; /show shares it.
import { feedRanks, renderStatTiles, chartCacheOf } from "../_shared/feed-rank.js";
import { fetchCommunityBoosts } from "../api/v1/episodes/[guid].js";
import { COPY as CARD_COPY } from "../../assets/js/episode-card.js";
import { favoriteButtonHtml } from "../../assets/js/favorite-button.js";

import { headOf } from "../_shared/head.js";
import { detailNotFound } from "../_shared/not-found.js";
import { CREDITED, CREDIT_ROW_COLS, CREDIT_ROW_JOINS } from "../_shared/credited.js";
import { PAGE_HEADERS } from "../_shared/page-headers.js";
import { piCreds, piEpisodeByGuid, piShowByGuid } from "../_shared/podcast-index.js";
import { parseNotes } from "../_shared/rich-text.js";
const SITE_ORIGIN = "https://onlyboosts.social";

// ⚠️ EVERY SECTION id ON THIS PAGE IS A PUBLIC URL, exactly as on /show/<guid>:
// `/episode/<guid>#community` is how someone shares one part of it. The three
// ids below are a contract with links in the wild and **must not be renamed**:
//
//   #community   #community-episodes   #boosts
//
// Two of them are the show page's ids, and that is on purpose — the same
// section keeps the same name on both pages, so a reader who has learned one
// URL has learned both. #community-episodes is this page's own; the show page's
// equivalent is #community-shows, and the two are different sections listing
// different things, so they do not share an id either.
//
// Three pieces of support live elsewhere and go with them: `scroll-margin-top`
// on .show-section in show-page.css (the nav is sticky, so a bare anchor puts
// the heading behind it), and initHashRouting() / initHashSpy() in
// detail-page.js, which open a collapsed drawer that is linked to and keep the
// address bar tracking the section being read.
//
// All three resolve with JavaScript off. #community-episodes was the exception
// until the episode card became one shared definition; see the note over
// renderCommunityEpisodes below.
const OG_FALLBACK = `${SITE_ORIGIN}/assets/og/onlyboosts.png`; // the generic preview card (assets/brand/og_card.html)

// Episode guids are UUIDs at 36 characters and run to 101 in the live index
// (the longest is a `<pubkey>:<uuid>` pair). The cap leaves generous slack for
// the odd-but-real values without letting a kilobyte string reach a bound query.
const GUID_MAX = 400;

// Every boost to this episode, not a page of them: the user-facing promise of
// the section is that it lists all of them, and it can keep it — the busiest
// episode in the index has 55 boosts and the median has 2. This is a guard
// against a pathological row rather than a page size.
const BOOSTS_CAP = 500;

export async function onRequestGet(context) {
  const { env, params, request } = context;
  let guid = params.guid;
  if (Array.isArray(guid)) guid = guid[0];
  try { guid = decodeURIComponent(guid); } catch { /* keep the raw form */ }
  if (!guid || guid.length > GUID_MAX) return notFound(context, guid);

  const ep = await env.DB.prepare(
    // `description` is the one heavy column on `episodes` and the API endpoints
    // fetch it only on request (?shownotes=). Here it is always wanted — the
    // notes drawer is server-rendered, which is what lets it read with
    // JavaScript off — and it costs nothing extra: this is already the row.
    `SELECT e.item_guid, e.podcast_guid, e.title, e.image, e.published, e.duration,
            e.episode_number, e.enclosure_url, e.description, e.boost_count, e.total_sats,
            e.booster_count,
            p.title AS p_title, p.image AS p_image, p.artwork AS p_artwork,
            p.feed_url AS p_feed, p.medium AS p_medium, p.author AS p_author
     FROM episodes e
     LEFT JOIN podcasts p ON p.podcast_guid = e.podcast_guid
     WHERE e.item_guid = ?`
  ).bind(guid).first();

  // The qualifying rule, and the whole of it — the same one the show page
  // applies. 6,682 of the 7,182 episodes carrying an indexed boost have a
  // title; the other 500 are boosts tagged with an item guid Podcast Index
  // can't identify, so there is genuinely nothing to render. They keep their
  // boosts in every feed; they just have no page.
  //
  // A missing SHOW is not disqualifying. 23 titled episodes carry no podcast
  // guid, and the page degrades cleanly: no eyebrow link, no boost button, and
  // the community sections work unchanged because they are keyed on the
  // episode.
  if (!ep || !ep.title) return await noEpisodePage(env, guid, context, showParam(request));

  /* ⚠️ THE COMMUNITY CORPUS IS FETCHED HERE NOW, inside the same Promise.all as
   * everything else, because #community-episodes is SERVER-RENDERED. It used to
   * be the one section on either detail page that was not, on the reasoning that
   * its card was a JavaScript artifact — which it no longer is.
   *
   * It is the most expensive query on the page: every boost this episode's
   * boosters have sent anywhere else, a median of 248 rows and up to the 2,000
   * cap. Running it in parallel means the page pays max() rather than sum(), and
   * the 300s edge cache means one reader per colo pays it at all. Measured
   * against production before the change: the endpoint answers a heavy episode
   * (834 rows, 1.1MB) in ~190ms, against a page TTFB of ~170ms.
   *
   * ⚠️ IT NEVER REJECTS. A failure here must cost the section and nothing else —
   * the rest of the page is complete without it, and a reader who came for this
   * episode's own boosts must not get a 500 because a rollup below the fold
   * could not be built. Same discipline as the two podroll queries on /show. */
  const [sups, boosts, boosters, community, ranks] = await Promise.all([
    env.DB.prepare(
      // Ranked by sats sent to THIS EPISODE, all time. idx_boosts_item covers
      // the WHERE. The ORDER BY is a total order deliberately: this response is
      // edge-cached, and a tie on both sats and boosts would otherwise let two
      // boosters swap places between renders.
      `SELECT b.booster_pubkey, b.booster_npub,
              SUM(COALESCE(b.sats, 0)) AS sats,
              COUNT(DISTINCT b.event_id) AS boosts,
              pr.name, pr.display_name, pr.picture
       FROM ${CREDITED} b
       LEFT JOIN profiles pr ON pr.pubkey = b.booster_pubkey
       WHERE b.item_guid = ?
       GROUP BY b.booster_pubkey
       ORDER BY sats DESC, boosts DESC, b.booster_pubkey
       LIMIT ?`
    ).bind(guid, BOOSTS_CAP).all(),
    env.DB.prepare(
      `SELECT b.event_id, b.booster_pubkey, b.booster_npub, b.created_at,
              ${CREDIT_ROW_COLS},
              b.message, b.client_id, pr.name AS pr_name, pr.display_name AS pr_dname,
              pr.picture AS pr_pic
       FROM ${CREDITED} b
       LEFT JOIN profiles pr ON pr.pubkey = b.booster_pubkey${CREDIT_ROW_JOINS}
       WHERE b.item_guid = ?
       ORDER BY b.created_at DESC, b.event_id DESC LIMIT ?`
    ).bind(guid, BOOSTS_CAP).all(),
    // booster_count is NOT a column on `episodes` — the collector stores boosts
    // and sats per episode but not distinct boosters — so the third stat tile
    // is derived. One indexed lookup through idx_boosts_item.
    env.DB.prepare(
      `SELECT COUNT(DISTINCT booster_pubkey) AS n, MAX(created_at) AS latest
       FROM ${CREDITED} cb WHERE item_guid = ?`
    ).bind(guid).first(),
    fetchCommunityBoosts(env, guid, ep.podcast_guid, ep.p_medium).catch((err) => {
      console.warn("[episode] community corpus unavailable", err);
      return null;
    }),
    // The episode's all-time rank on Episodes or Songs, by boosts, sats and
    // boosters, compared on the same `episodes` aggregate columns the feed
    // sorts on. Never rejects; the header prints no row for null.
    feedRanks(env.DB, "episode", ep, chartCacheOf(context)),
  ]);

  const boostRows = boosts.results || [];
  const names = await lookupMentionNames(env, boostRows.map((r) => r.message));

  const html = renderEpisodePage({
    ep,
    supporters: sups.results || [],
    boosts: boostRows,
    boosterCount: boosters?.n || 0,
    latestTs: boosters?.latest || null,
    names,
    community,
    ranks,
  });

  return new Response(html, {
    status: 200,
    headers: {
      ...PAGE_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
      // Two minutes is the collector's tick (2026-09-06), and since the zone
      // Cache Rule of 2026-09-07 this header is honored at the edge, so it is
      // how stale a visitor's copy can be. Reed's call.
      "Cache-Control": "public, max-age=120",
    },
  });
}

// ── Copy ─────────────────────────────────────────────────────────────────────
//
// Everything that differs between a podcast episode and a music track. Nothing
// structural does, which is the same arrangement as the COPY tables in
// functions/show/[guid].js, shows-feed.js and feeds-podcasts.js: the medium
// changes the words, never the layout, so a third medium is a third entry here
// rather than a second page.
//
// The medium comes from `<podcast:medium>` on the SHOW, projected onto the
// podcasts table by the collector — an episode carries no medium of its own,
// because the medium is a property of the feed it belongs to. copyFor() defaults
// to `podcast`, matching the namespace default and the partition rule in
// CLAUDE.md: an episode whose show we cannot identify is not called a track.
const COPY = {
  podcast: {
    eyebrow: "Episode",
    noun: "episode",
    glyph: "🎙",
    boostBtn: "Boost this Episode",
    boostsHeading: "Episode Boosts",
    // The community rollup's heading. Split on medium since 2026-08-24, and the
    // heading and the corpus query's medium filter are ONE decision — change
    // either alone and the section names something it isn't. See
    // fetchCommunityBoosts in ../api/v1/episodes/[guid].js.
    communityHeading: "Other Episodes This Community Boosts",
    // The sub-line under it. "Other shows'" rather than "Other show's": the
    // episodes belong to several other shows, not to one.
    communitySub: "Other shows' episodes",
    ldType: "PodcastEpisode",
    seriesType: "PodcastSeries",
    seriesProp: "partOfSeries",
    // Where the back link points for a visitor who has nowhere to go back TO
    // (a shared link, a search result). detail-page.js swaps it for
    // history.back() when the previous document was ours.
    backHref: "/podcasts/episodes",
    backLabel: "All Episodes",
    // The rank line in each stat tile, and the shared caption under the row,
    // both name this feed and link to backHref. See _shared/feed-rank.js.
    rankFeed: "Episodes",
    // Deliberately "By", never "Host" or "Creator". The source is
    // <itunes:author> on the show, whoever the publisher named there: usually
    // the host, sometimes a network ("Jupiter Broadcasting"), occasionally a
    // tagline. "By Jupiter Broadcasting" is true of all three; "Host:" is not.
    credit: "By",
    dated: "Aired",
    notes: "Show Notes",
    // The quiet button beside Boost. It used to read "All boosts to this show",
    // which described the destination's contents where the reader wants to know
    // where the link goes; the show page is a page about the show, and naming it
    // is the shorter and truer label.
    viewShow: "View Show",
  },
  music: {
    eyebrow: "Track",
    noun: "track",
    glyph: "💿",
    boostBtn: "Boost this Track",
    boostsHeading: "Track Boosts",
    // "Songs", matching the feed these cards belong to, where the noun for one
    // item on this page is "track". The heading names the LIST, and the list is
    // the Songs feed's rows.
    communityHeading: "Other Songs This Community Boosts",
    communitySub: "Other albums' tracks",
    ldType: "MusicRecording",
    seriesType: "MusicAlbum",
    seriesProp: "inAlbum",
    backHref: "/music/songs",
    backLabel: "All Songs",
    rankFeed: "Songs",
    // On a music feed <itunes:author> IS the artist, and cleanly so: 97.4% of
    // album pages carry a usable one. The stronger label is earned here in a
    // way it is not on the podcast side.
    credit: "Artist",
    dated: "Released",
    viewShow: "View Album",
    // "Track Notes" rather than "Liner Notes": the source is the item's own
    // <description>, so the notes belong to this track, where liner notes are
    // an album-level form. Same literalism as "Track 3" over "Ep. 3".
    notes: "Track Notes",
  },
};

const copyFor = (medium) => (medium === "music" ? COPY.music : COPY.podcast);

// The show's credit line, or "" when there is nothing honest to print. Two
// rejections, both deliberate: an EMPTY author, and one that merely repeats the
// SHOW title (~7% of rows) after normalizing case, punctuation and a leading
// "The". Note it is compared against the show's title and not the episode's —
// "By Bowl After Bowl" under an episode heading is a real credit, where the same
// string on the show's own page is noise.
//
// Nothing else is filtered. A tagline like "Bitcoin is for Everyone" reads oddly
// and still ships, because any rule sharp enough to catch it also eats real
// names, and a wrongly suppressed credit is worse than an awkward one.
function usableAuthor(ep) {
  const author = String(ep.p_author || "").trim();
  if (!author) return "";
  const norm = (v) => String(v || "").toLowerCase().replace(/^the\s+/, "").replace(/[^a-z0-9]+/g, "");
  return norm(author) === norm(ep.p_title) ? "" : author;
}

// ── the page ─────────────────────────────────────────────────────────────────

function renderEpisodePage({ ep, supporters, boosts, boosterCount, latestTs, names, community, ranks, piOnly = false }) {
  const copy = copyFor(ep.p_medium);
  const title = ep.title;
  const showTitle = ep.p_title || "";
  // A Podcast Index page's address carries its show, because that is the only
  // way Podcast Index can find the episode; see catalogueEpisodePage.
  const pageUrl = `${SITE_ORIGIN}/episode/${encodeURIComponent(ep.item_guid)}` +
    (piOnly && ep.podcast_guid ? `?show=${encodeURIComponent(ep.podcast_guid)}` : "");
  const showUrl = ep.podcast_guid ? `/show/${encodeURIComponent(ep.podcast_guid)}` : null;

  // The art chain, which is one link longer than the show page's. An episode
  // with no art of its own falls back to the show's, and only then to the
  // show's second-chance <itunes:image> — the same order ob-data.js builds for
  // the feed cards, so the two surfaces recover from a dead URL identically.
  const chain = [ep.image, ep.p_image, ep.p_artwork]
    .filter((u) => isSafeUrl(u))
    .filter((u, i, a) => a.indexOf(u) === i);
  const [art, art2, art3] = chain;

  // A music release leads with its artist, the way every music service titles
  // one. 97.4% of music feeds carry a usable artist; the rest fall back to the
  // standard form rather than printing a dangling separator.
  //
  // og:image stays on the PRIMARY, deliberately: a crawler cannot run the error
  // handler, and art2's presence means the feed publishes two different URLs
  // rather than that the first is dead. Four of the five shows carrying one have
  // a perfectly good primary.
  const artist = copy.ldType === "MusicRecording" ? usableAuthor(ep) : "";
  const ogTitle = artist
    ? `${artist} — ${title} | OnlyBoosts`
    : showTitle
      ? `${title} — ${showTitle} | OnlyBoosts`
      : `${title} — Boosts on Nostr | OnlyBoosts`;

  // Synthesized from the boost data rather than copied from the episode's own
  // shownotes. THE SCOPE HAS TO BE INSIDE THE SENTENCE, not merely on the page:
  // this is the one string that travels without the page around it, into a Nostr
  // client's preview card or a group chat, where nothing else qualifies it. A
  // bare "3 boosters have sent…" reads as a verdict on the episode's whole
  // audience. Don't trim it.
  const one = boosterCount === 1;
  const ogDesc = piOnly
    ? (notesExcerpt(ep.description, 200) || `Listen to ${title}${showTitle ? ` from ${showTitle}` : ""} and send its first Nostr boost on OnlyBoosts.`)
    : boosterCount
    ? `${num(boosterCount)} Nostr booster${one ? " has" : "s have"} sent ` +
      `${num(ep.total_sats)} sats to ${title}${showTitle ? ` (${showTitle})` : ""} across ` +
      `${num(ep.boost_count)} boost${ep.boost_count === 1 ? "" : "s"}. Counts cover only ` +
      `boosts published to Nostr; most boosting is keysend and never appears.`
    : `Boosts published to Nostr for ${title}, indexed by OnlyBoosts.`;

  const ld = {
    "@context": "https://schema.org",
    "@type": copy.ldType,
    name: title,
    url: pageUrl,
    ...(ep.published ? { datePublished: new Date(Number(ep.published) * 1000).toISOString().slice(0, 10) } : {}),
    ...(ep.episode_number ? { episodeNumber: ep.episode_number } : {}),
    ...(art ? { image: art } : {}),
    ...(showTitle ? { [copy.seriesProp]: { "@type": copy.seriesType, name: showTitle, ...(showUrl ? { url: SITE_ORIGIN + showUrl } : {}) } } : {}),
    ...(artist ? { byArtist: { "@type": "MusicGroup", name: artist } } : {}),
  };

  // MONEY PATH INPUT. /api/value resolves this episode's own value block from
  // Podcast Index at click time, keyed on the show's guid and/or feed URL plus
  // the item guid. An episode with no block of its own falls back to the feed's
  // server-side, so an episode of a boostable show is boostable.
  const boostPayload = {
    guid: ep.podcast_guid || null,
    title: showTitle,
    feed: isSafeUrl(ep.p_feed) ? ep.p_feed : null,
    img: art || null,
    itemGuid: ep.item_guid,
    episodeTitle: title,
    // A music feed's song names its artist in the boost note (the feed's
    // author; Reed, 2026-12-16). Null for a podcast episode.
    artist: ep.p_medium === "music" ? (String(ep.p_author || "").trim() || null) : null,
    // The feed's medium: the boost screen says "song" for a music feed's item.
    medium: ep.p_medium || null,
    // The player draws chapter ticks and song windows before the audio has
    // loaded (it is preload="none"), so it needs a length to scale them by.
    duration: Number(ep.duration) > 0 ? Number(ep.duration) : null,
  };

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
${piOnly ? `  <!-- ⚠️ NOINDEX UNTIL ITS FIRST BOOST, as on a Podcast Index show page;
       see the note there (functions/show/[guid].js). -->
  <meta name="robots" content="noindex, nofollow" />
` : ""}  <link rel="canonical" href="${htmlEscape(pageUrl)}" />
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
  <!-- ⚠️ THE CARD TYPE FOLLOWS THE IMAGE. A large-image card crops to roughly
       1.91:1, and podcast artwork is SQUARE by specification — Apple requires
       1400x1400 to 3000x3000, and 12 of 12 sampled from the live index are
       exactly 1.00. So the large card was slicing a horizontal band out of the
       middle of every cover, which reads as a broken image rather than a missing
       one. The summary card is the square thumbnail this artwork actually is.

       The fallback keeps the large card: OG_FALLBACK is the 1800x600 site
       banner, the one image here that belongs in a wide frame. Same rule, and
       the same reasoning, as on functions/booster/[npub].js. -->
  <meta name="twitter:card" content="${art ? "summary" : "summary_large_image"}" />
  <meta name="twitter:title" content="${htmlEscape(ogTitle)}" />
  <meta name="twitter:description" content="${htmlEscape(ogDesc)}" />
  <meta name="twitter:image" content="${htmlEscape(art || OG_FALLBACK)}" />
  <meta name="twitter:image:alt" content="${htmlEscape(art ? `Artwork for ${title}` : "OnlyBoosts")}" />
  ${isSafeUrl(ep.p_feed) ? `<link rel="alternate" type="application/rss+xml" title="${htmlEscape(showTitle || title)}" href="${htmlEscape(ep.p_feed)}" />` : ""}

  <script type="application/ld+json">
  ${jsonForScript(ld)}
  </script>

  <link rel="preload" as="font" type="font/woff2" href="/assets/fonts/source-serif-4.woff2" crossorigin />
  <link rel="preload" as="font" type="font/woff2" href="/assets/fonts/playfair-display.woff2" crossorigin />

  <link rel="stylesheet" href="/assets/css/nav.css?v=ob-v553" />
  <link rel="stylesheet" href="/assets/css/footer.css?v=ob-v553" />
  <link rel="stylesheet" href="/assets/css/theme.css?v=ob-v553" />
  <link rel="stylesheet" href="/assets/css/page.css?v=ob-v553" />
  <!-- The hero, the community wall and the boost list are the show page's, so
       this page links its stylesheet and adds only the deltas. -->
  <link rel="stylesheet" href="/assets/css/show-page.css?v=ob-v553" />
  <link rel="stylesheet" href="/assets/css/supporter-wall.css?v=ob-v553" />
  <!-- The episode card, for the community-episodes section: the same chrome
       feeds-podcasts.js paints on the homepage. -->
  <link rel="stylesheet" href="/assets/css/feed-cards.css?v=ob-v553" />
  <!-- The boost thread inside a card's drawer, and its reply / like / repost /
       zap bar. Only this page's community section needs them; /show does not. -->
  <link rel="stylesheet" href="/assets/css/boosts-thread.css?v=ob-v553" />
  <link rel="stylesheet" href="/assets/css/boost-actions.css?v=ob-v553" />
  <link rel="stylesheet" href="/assets/css/episode-page.css?v=ob-v553" />
</head>
<body data-episode-guid="${htmlEscape(ep.item_guid)}"${ep.podcast_guid ? ` data-show-guid="${htmlEscape(ep.podcast_guid)}"` : ""}${piOnly ? " data-pi-only" : ""}>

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

<main class="show-main show-main--episode">

  <!-- Ships as a real link to the feed, which is what a visitor who arrived on
       a shared link should get; detail-page.js relabels it "Back" and wires
       history.back() when the previous document was one of ours. The href stays
       either way, so a middle-click still opens the feed in a new tab. -->
  <a class="show-back" href="${copy.backHref}" data-show-back>
    <span class="show-back-arrow" aria-hidden="true">←</span><span data-back-label>${copy.backLabel}</span>
  </a>

  ${renderHeader(ep, { art, art2, art3, copy, showTitle, showUrl, boosterCount, latestTs, ranks, piOnly })}

  ${piOnly ? "" : renderSupporters(supporters, {
    sub: `Everyone who has boosted ${htmlEscape(truncate(title, 90))} on Nostr, ranked by sats sent, all time.`,
    empty: `No boosters recorded for this ${copy.noun} yet.`,
  })}

  <!-- Below the wall since 2026-09-03 (Reed's call), the same order /show
       takes: the wall names the community, this says what else it boosts. -->
  ${piOnly ? "" : renderCommunityEpisodes(copy, community)}

  ${piOnly ? "" : renderBoosts(boosts, names, {
    heading: copy.boostsHeading,
    // "Every", not "the most recent": this list is not truncated in practice.
    // The busiest episode in the index carries 55 boosts against a cap of 500.
    sub: `Every boost sent to this ${copy.noun}, as published to Nostr, newest first.`,
    noun: copy.noun,
    // The target line would name this same episode on every row.
    showTarget: false,
    /* ⚠️ EVERY ROW IS A PAGE HERE, where the other two pages open on 24. The
     * sub-line above promises every boost and the page keeps it — the busiest
     * episode in the index carries 55 against a cap of 500 — so a re-sort must
     * not silently cut the list to 24 and grow a "Load more" this page has never
     * had. The number is the server's to declare for exactly that reason. */
    state: { page: BOOSTS_CAP },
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

<script type="application/json" id="episode-boost-payload">${jsonForScript(boostPayload)}</script>

<script src="/assets/js/nav.js?v=ob-v553" defer></script>
<script src="/assets/js/episode-page.js?v=ob-v553" type="module"></script>
<!-- Lazy widget bootstrap. Plain (non-defer) script at the end of body, as on
     every page — see CLAUDE.md. -->
<script src="/assets/js/nav-widget-boot.js?v=ob-v553"></script>
<script src="/assets/js/sw-register.js?v=ob-v553" defer></script>
</body>
</html>`;
}

function creditLine(ep, copy) {
  const author = usableAuthor(ep);
  if (!author) return "";
  return `<p class="show-credit"><span class="show-credit-label">${htmlEscape(copy.credit)}</span> ${htmlEscape(truncate(author, 120))}</p>`;
}

function renderHeader(ep, { art, art2, art3, copy, showTitle, showUrl, boosterCount, latestTs, ranks, piOnly = false }) {
  // The same three tiles as the show page, scoped to this episode, under the
  // same heading. THE STAT HEADING IS THIS PAGE'S QUALIFIER: "Nostr Boost Stats"
  // with the link carrying what the numbers exclude, rather than a caveat
  // paragraph under them. See the vocabulary note in CLAUDE.md — the pattern
  // across every surface is a short label at the point of the numbers.
  const stats = [
    { key: "sats", label: "sats", value: compact(ep.total_sats), exact: num(ep.total_sats) },
    { key: "boosts", label: ep.boost_count === 1 ? "boost" : "boosts", value: num(ep.boost_count), exact: num(ep.boost_count) },
    { key: "boosters", label: boosterCount === 1 ? "booster" : "boosters", value: num(boosterCount), exact: num(boosterCount) },
  ];

  // The show's name is the eyebrow, where /show puts the bare word "Show". It
  // is the one thing on this page that says which feed the episode belongs to,
  // and it is a link when the show has a page of its own — 23 titled episodes
  // carry no podcast guid, and those print the eyebrow's default instead.
  const eyebrow = showTitle
    ? (showUrl
        ? `<a href="${htmlEscape(showUrl)}" title="Nostr boosts to ${htmlEscape(showTitle)}">${htmlEscape(truncate(showTitle, 80))}</a>`
        : htmlEscape(truncate(showTitle, 80)))
    : copy.eyebrow;

  // Air date and run time on one line, then how long ago it was last boosted.
  // The show page's sub-line carries only the boost recency; an episode has
  // facts of its own worth stating, and they are what identify it among a
  // show's other episodes.
  //
  // ⚠️ THE EPISODE NUMBER IS DELIBERATELY NOT AMONG THEM. It used to lead this
  // line as "Ep. 42", directly under an <h1> that in most cases already reads
  // "Episode 42: The Thing", because publishers put the number in the title
  // they wrote. Reed's call, 2026-08-24: the number is dropped everywhere it
  // was rendered, here and on the /show drawer rows and the boost rows, and the
  // titles are left to speak for themselves. `episodes.episode_number` is still
  // stored, still selected and still published on /api/v1; nothing renders it.
  const bits = [
    ep.published ? `${copy.dated} ${fmtDate(ep.published)}` : null,
    fmtDuration(ep.duration) || null,
    latestTs ? `Last boosted ${relTime(latestTs)}` : piOnly ? "No Nostr boosts yet" : null,
  ].filter(Boolean);

  // Native controls, no preload until played, and no JavaScript involved — an
  // episode page that cannot play the episode is missing the obvious thing. It
  // sits under the hero rather than in it so a long title never squeezes it.
  const audio = isSafeUrl(ep.enclosure_url)
    ? `<div class="ep-player-row"><audio class="pcast-player" controls preload="none" src="${htmlEscape(ep.enclosure_url)}"></audio></div>`
    : "";

  // THE PLAYER CARD. One bordered surface carrying the artwork, the title, the
  // actions, the player and the two drawers, the way localbitcoiners' episode
  // pages do it: everything about the RECORDING is one object, and the stat
  // tiles below it — which are about its boosts — sit on the page as they do on
  // /show. The show page's hero has no card because it has nothing to enclose;
  // this one does, which is why .ep-card is a delta in episode-page.css rather
  // than a change to the shared .show-hero.
  return `<header class="show-hero">
    <div class="ep-card">
    <div class="show-hero-inner">
      <div class="show-art">${
        art
          ? `<img src="${htmlEscape(art)}"${art2 ? ` data-art2="${htmlEscape(art2)}"` : ""}${art3 ? ` data-art3="${htmlEscape(art3)}"` : ""} alt="" width="180" height="180" loading="eager" />`
          : `<div class="show-art-blank" aria-hidden="true">${copy.glyph}</div>`
      }</div>
      <div class="show-ident">
        <p class="show-eyebrow">${eyebrow}</p>
        <h1>${htmlEscape(ep.title)}</h1>
        ${creditLine(ep, copy)}
        <p class="show-sub">${bits.map(htmlEscape).join(" · ") || "No Nostr boosts yet"}</p>
        <div class="show-actions">
          <button type="button" class="btn btn-boost" data-episode-boost hidden>
            <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" width="14" height="14"><path fill-rule="evenodd" d="M14.615 1.595a.75.75 0 0 1 .359.852L12.982 9.75h7.268a.75.75 0 0 1 .548 1.262l-10.5 11.25a.75.75 0 0 1-1.272-.71l1.992-7.302H3.75a.75.75 0 0 1-.548-1.262l10.5-11.25a.75.75 0 0 1 .913-.143Z" clip-rule="evenodd"/></svg>
            ${copy.boostBtn}
          </button>
          ${favoriteButtonHtml({ kind: "episode", guid: ep.podcast_guid, itemGuid: ep.item_guid, medium: ep.p_medium ?? null, label: ep.title, extraClass: "btn" })}
          ${showUrl
            ? `<a class="btn btn-quiet" href="${htmlEscape(showUrl)}">${htmlEscape(copy.viewShow)}</a>`
            : ""}
          <button type="button" class="btn btn-quiet" data-share-page>Share</button>
        </div>
        <!-- Revealed by episode-page.js when /api/value finds no value block,
             the probe that decides the Boost button (2026-12-11). -->
        <p class="show-novalue" data-no-value hidden>This ${copy.noun} doesn’t accept boosts yet.</p>
      </div>
    </div>
    ${audio}
    ${renderChaptersDrawer(ep)}
    ${renderNotesDrawer(ep, copy)}
    </div>${piOnly ? "" : `
    <h2 class="show-stats-title">
      <a href="/docs/the-index#keysend">Nostr Boost</a> Stats
    </h2>
    ${renderStatTiles(stats, ranks, copy)}`}
  </header>`;
}

// ── The two drawers under the player ─────────────────────────────────────────
//
// Both sit inside the hero, between the audio element and the stat tiles, which
// is where localbitcoiners' episode pages put them and for the same reason: they
// are about the recording, and everything below the tiles is about its boosts.
// Both ship COLLAPSED. LB opens its chapter list by default, but that page is
// one show's own episode page with nothing under it; here a forty-row list would
// push the stats, the community wall and the boosts off the first screen of a
// page whose subject is the boosts.
//
// They use .ep-drawer, the show page's drawer — the sunken band, the SHOW/HIDE
// word and the rotating chevron, unchanged. A reader who has opened the episode
// drawer on /show has already learned this control.
//
// NEITHER SUMMARY CARRIES A COUNT, which is now the rule on every drawer the
// site has. The chapters one shipped with a chapter count for a day and it came
// off: it is defensible on its own terms (a chapter count is a complete fact
// about the publisher's file, not a figure bounded by our coverage the way the
// show page's would be), but a lid that sometimes carries a number and sometimes
// does not is a worse rule than one that never does.

/* Show notes. Server-rendered from D1's `episodes.description`, so this drawer
 * works with JavaScript off.
 *
 * ⚠️ WHAT THIS TEXT IS, precisely: the episode description as Podcast Index
 * returns it, run through the collector's clean_html — tags stripped, entities
 * decoded, ALL whitespace collapsed to single spaces. Two consequences that are
 * not bugs and cannot be fixed here. The publisher's paragraph breaks are gone,
 * so this renders as one block rather than LB's paragraph list; and links
 * survive only as bare URLs, which is why they are linkified below. Measured
 * over 2,218 episodes in the live index: 99.5% carry notes, median 590
 * characters, and PI caps the field near 1,000, which clips 0.6% of them
 * mid-sentence.
 */
function renderNotesDrawer(ep, copy) {
  const text = typeof ep.description === "string" ? ep.description.trim() : "";
  // Emitted either way. With text it ships visible and readable; without, it
  // ships hidden and empty for episode-page.js to fill from /api/episode-meta,
  // which sometimes has notes for an episode whose D1 row does not.
  return `<details class="ep-drawer ep-notes" data-notes${text ? "" : " hidden"}>
      <summary>${htmlEscape(copy.notes)}<span class="drawer-hint" aria-hidden="true"></span></summary>
      <div class="ep-notes-body" data-notes-body>${text ? `<p>${linkifyNotes(text)}</p>` : ""}</div>
    </details>`;
}

// Bare URLs → links, everything else escaped. renderMessage() in
// _shared/detail-page.js does this and more for a boost message, but it
// truncates at 420 characters, which is under the median length of a show note.
// The mention half of that function is not wanted here either: an npub inside a
// publisher's description is not a boost mention and has no name to resolve.
const NOTES_URL_RE = /https?:\/\/[^\s<>"']+/g;
function linkifyNotes(text) {
  let out = "";
  let cursor = 0;
  for (const m of text.matchAll(NOTES_URL_RE)) {
    out += htmlEscape(text.slice(cursor, m.index));
    cursor = m.index + m[0].length;
    // A trailing sentence period is punctuation, not part of the URL.
    const raw = m[0].replace(/[.,;:)\]]+$/, "");
    const tail = m[0].slice(raw.length);
    out += isSafeUrl(raw)
      ? `<a href="${htmlEscape(raw)}" target="_blank" rel="noopener noreferrer">${htmlEscape(truncate(raw, 60))}</a>`
      : htmlEscape(raw);
    out += htmlEscape(tail);
  }
  return out + htmlEscape(text.slice(cursor));
}

/* Chapters. THE ONE THING ON THIS PAGE THAT DOES NOT EXIST WITHOUT JAVASCRIPT,
 * alongside #community-episodes, and for a data reason rather than a rendering
 * one: nothing in D1 knows this episode's <podcast:chapters> URL.
 * /api/episode-meta resolves it through Podcast Index at request time and
 * episode-page.js reveals this drawer only if rows come back — so the server cannot know whether there
 * is a drawer to draw.
 *
 * It therefore ships EMPTY and HIDDEN, which is the opposite of the choice
 * #community-episodes makes and correct for the same reason. That section is
 * hydrated by an IntersectionObserver, and an observer never fires on a hidden
 * target, so it needs a zero-height sentinel with a position. This one is
 * fetched unconditionally on load — it sits above the fold — so nothing has to
 * observe it, and a visible-but-empty drawer would be a lid over nothing on the
 * ~55% of episodes that publish no chapters.
 *
 * Withheld entirely when there is no enclosure to seek. A chapter list is a
 * control for the player; without one it is a table of timestamps pointing at
 * audio the page cannot play.
 */
function renderChaptersDrawer(ep) {
  if (!isSafeUrl(ep.enclosure_url)) return "";
  return `<details class="ep-drawer ep-chapters" data-chapters hidden>
      <summary>Chapters<span class="drawer-hint" aria-hidden="true"></span></summary>
      <ol class="ep-chapters-list" data-chapters-list></ol>
    </details>`;
}

// ── Other episodes this community boosts ─────────────────────────────────────
//
// The episode-level counterpart of the show page's "Other Shows This
// Community Boosts", and the one section on this page that page has no version
// of. The community is the set of pubkeys that boosted THIS episode; the rollup
// is every other episode those pubkeys have boosted, ranked.
//
// IT IS THE SAME OBJECT AS ITS SHOW-PAGE COUNTERPART, down to the class list: an
// .ep-drawer with the heading as its <summary>, the sort band inside the lid,
// and the list beneath — the same box the show page's community drawer and its
// episode drawer both are. It shipped first as a plain <section> with an <h2>
// and a control row, which made one component look like two things depending on
// which page you were reading. The drawer is the site's established form for a
// ranked list under a heading, so this is it.
//
// EVERY FIGURE IS COMMUNITY-SCOPED BY CONSTRUCTION. The query behind it
// (functions/api/v1/episodes/[guid].js) joins through the community set, so a
// card's boosters, boosts and sats are what THESE people sent that episode,
// never its global totals — the same property the show page's version has, and
// the reason the sort tag reads "Community Sort:" rather than "Sort:".
//
// ⚠️ IT IS SERVER-RENDERED NOW, and closing that was the point of the whole
// change. It used to be the one section on either detail page that was not, on
// the reasoning that a row here is the full Episodes-feed card — artwork, an
// audio player, the ⋮ subscribe menu, a boost pill and a drawer of boost notes
// with a reaction bar on each — and that card was a JavaScript artifact whose
// second implementation would drift from the one the homepage paints. CLAUDE.md
// recorded that as the rendering rule's one standing exception, tolerated
// because the section is a derived list below the fold, with instructions to
// close it rather than add a second.
//
// The fix was the one named there: split the card along the facts/verbs line.
// assets/js/episode-card.js builds it as an HTML string with no DOM, so it runs
// here and in the browser and there is no second implementation to drift —
// literally the same module, imported by relative path at the edge and by
// stamped URL in the page. episode-card-actions.js attaches the pill, the menus
// and the reaction bars to whichever side rendered it.
//
// So the drawer ships OPEN with thirty ranked cards in it, and a reader with no
// JavaScript gets the list, the artwork, the figures and every boost note. What
// they don't get is the re-sort, the range and the reactions, which is exactly
// the line the rule draws.
//
// ⚠️ SPLIT ON MEDIUM SINCE 2026-08-24, and it was the one rollup here that
// deliberately wasn't. The heading read "Other Episodes/Songs This Community
// Boosts" on both mediums and the corpus carried both. Reed reversed it, the
// same call renderCommunityShows takes on the show page: the homepage separates
// podcasts from music and these pages now do too. The heading comes off the
// COPY table and the FILTER lives in fetchCommunityBoosts — they are one
// decision, so changing either alone leaves the section naming something it
// isn't.
function renderCommunityEpisodes(copy, community) {
  // A community that has boosted nothing else has no section, which is a truer
  // answer than a heading over an empty list. Measured over a 900-page sample,
  // 6.1% of episodes land here — mostly communities that have boosted only this
  // show, which is excluded wholesale by the query. A failed corpus fetch takes
  // the same exit: `community` is null and the page is complete without it.
  // Chart rank since 2026-09-03 (Reed's ask); Most boosts until then.
  const { items, profiles } = itemsFromBoosts(community?.boosts, { sort: "chart" });
  if (!items.length) return "";

  return `<section class="show-section show-section--bare" id="community-episodes" data-community-episodes${
      community?.truncated ? " data-truncated" : ""}>
    <details class="ep-drawer" open data-ce-body>
      <!-- The summary IS the heading, exactly as on the show page's community
           drawer, which is why the section is --bare and carries no <h2>. The
           sub-line sits under the title INSIDE the summary rather than in a band
           of its own: it qualifies what the list is, so it belongs against the
           name of the list, and putting it in the toolbar below would crowd the
           range buttons off a phone. The hint is aria-hidden — <details>
           announces its own expanded state. -->
      <summary>
        <span class="cs-head">
          <span class="cs-head-title">${htmlEscape(copy.communityHeading)}</span>
          <span class="cs-head-sub">${htmlEscape(copy.communitySub)} boosted by people who boosted this ${htmlEscape(copy.noun)}</span>
        </span>
        <span class="drawer-hint" aria-hidden="true"></span>
      </summary>
      <!-- The range buttons and the sort pill mount here, the same pair the
           Episodes feed carries and in the same order, on the same band the show
           page's two drawers use. Ships hidden because both are VERBS: the list
           beneath is already ranked, and a control that cannot act is worse than
           none. episode-page.js reveals them. -->
      <div class="cs-controls ce-controls" data-ce-controls hidden></div>
      <!-- The cards and their "Load N more" live inside ONE scroll container,
           the same shape the show page's community drawer uses (.ep-list caps at
           32rem and scrolls). The load-more is inside it rather than under it so
           the drawer is a single box: a button below a scrolling window reads
           as belonging to the page, not to the list. -->
      <div class="ce-scroll" data-ce-scroll tabindex="0" role="region"
           aria-label="Other episodes and songs this community boosts">
        <div class="pcast-list" data-ce-list>${renderCardPage(items, {
          // NOT split on medium, unlike every other rollup on this site, so the
          // copy is the podcast table on both — see the note above. The cards
          // themselves say "episode" and a track among them reads correctly,
          // which is the same call renderCommunityShows makes on /show.
          copy: CARD_COPY.other,
          profiles,
          sort: "chart",
          range: "all",
          limit: CARDS_PER_PAGE,
          // The figures STAY: they are community-scoped by construction, so
          // "27 boosters" here is what these people sent that episode and is the
          // whole point of the section.
          // The figures STAY and the layout goes compact — see CARD_PARTS.
          parts: { stats: true, layout: "compact" },
          state: { surface: "community-episodes", truncated: !!community?.truncated },
        })}</div>
        <div data-ce-more></div>
      </div>
    </details>
  </section>`;
}

// A guid with no page. Deliberately a real 404 rather than a shell of empty
// fields: 500 of the 7,182 episodes carrying an indexed boost have no title,
// artwork or Podcast Index record, so there is genuinely nothing to show.
/* No page for this episode. Send the reader to its SHOW when we can name one.
 *
 * ⚠️ THIS EXISTS BECAUSE THE TWO HALVES OF THE PIPELINE CAN DISAGREE, and the
 * disagreement is invisible from here. A feed card links an episode when the
 * BOOST RECORD carries a title, which comes from the collector's static exports;
 * this page renders from D1's `episodes` table. Those are normally the same set
 * and are not guaranteed to be: measured 2026-08-01, the manifest reported 6,755
 * enriched episodes against 6,688 rows in D1, so ~1% of the links the site
 * renders resolved to nothing. The cause is upstream — `d1_sync.py`'s delta path
 * pushes an episode only in the tick where a boost for it arrives, and silently
 * skips it when enrichment has not yet written the local row, never revisiting
 * it — and the fix belongs there. This is the graceful failure while any such
 * skew exists, not a substitute for fixing it.
 *
 * It covers the other miss too, and that one is permanent: 434 episodes carry
 * boosts under an item guid Podcast Index cannot identify, so they have no
 * title, no page and nothing to enrich. Their show is usually known perfectly
 * well, and a reader who followed a link to one is better served by the show
 * than by a dead end.
 *
 * 302, NEVER 301. Both cases are expected to resolve — the first when the
 * collector catches up, the second if Podcast Index ever learns the episode —
 * and a permanent redirect is cached by browsers indefinitely, so it would keep
 * sending readers to the show long after the episode page started working.
 *
 * The target is the bare `/show/<guid>`, not `#episodes`. That anchor opens the
 * show's episode drawer, and the drawer is built from the same `episodes` table
 * that just missed, so it is precisely the list this episode is NOT in.
 */
async function noEpisodePage(env, guid, context, show = null) {
  // One indexed lookup through idx_boosts_item, and only on the miss path. The
  // join to `podcasts` is what makes this a redirect rather than a guess: it
  // confirms the show has a title, which is exactly the rule /show/<guid>
  // applies, so this can never hand the reader a second 404.
  let row = null;
  try {
    row = await env.DB.prepare(
      `SELECT b.podcast_guid AS guid
       FROM ${CREDITED} b
       JOIN podcasts p ON p.podcast_guid = b.podcast_guid
       WHERE b.item_guid = ? AND b.podcast_guid IS NOT NULL
         AND p.title IS NOT NULL AND p.title <> ''
       LIMIT 1`
    ).bind(guid).first();
  } catch (err) {
    // A failed lookup is a 404, not a 500: the reader asked for a page that
    // does not exist either way, and this query only ever improves the answer.
    console.warn("[episode] show fallback lookup failed", err);
  }

  // ⚠️ NO PAGE FROM D1, SO ASK PODCAST INDEX (Reed, 2026-12-11), when the link
  // named the show. The order matters: an episode with boosts in D1 under a
  // titled show but no row yet is the collector's to repair and still goes to
  // its show above, because a Podcast Index page here would show none of the
  // boosts it has.
  //
  // ⚠️ AND WHEN IT DID NOT, A BOOST MAY NAME THE SHOW (the Coordinator,
  // 2026-12-12). A boost note links /episode/<item-guid> with no ?show=, and
  // the first boost of an episode whose show is not in D1 yet lands at the
  // edge before the collector names either: the join above finds no titled
  // show, and the link 404'd until the collector caught up. The boost row
  // carries the show's guid, which is all Podcast Index needs. One more
  // indexed read, on this miss path only. The published note is unchanged.
  let showGuid = show;
  if (!row?.guid && !showGuid) {
    try {
      const b = await env.DB.prepare(
        `SELECT b.podcast_guid AS guid FROM ${CREDITED} b
         WHERE b.item_guid = ? AND b.podcast_guid IS NOT NULL LIMIT 1`
      ).bind(guid).first();
      showGuid = b?.guid || null;
    } catch (err) {
      console.warn("[episode] boost show lookup failed", err);
    }
  }
  if (!row?.guid && showGuid) {
    const page = await catalogueEpisodePage(context, guid, showGuid);
    if (page) return page;
  }

  if (!row?.guid) return notFound(context, guid);

  return new Response(null, {
    status: 302,
    headers: {
      Location: `/show/${encodeURIComponent(row.guid)}`,
      // Short, and shorter than the page's own 300s for the same reason the
      // status is 302: this answer is expected to stop being the right one.
      "Cache-Control": "public, max-age=120",
    },
  });
}

// The `?show=` a link to an episode nobody has boosted carries, or null.
function showParam(request) {
  let v = null;
  try { v = new URL(request.url).searchParams.get("show"); } catch { /* none */ }
  v = typeof v === "string" ? v.trim() : "";
  return v && v.length <= 200 ? v : null;
}

/* ── An episode nobody has boosted yet ───────────────────────────────────────
 *
 * The /show counterpart of the same name (Reed, 2026-12-11): the player card
 * with Podcast Index's facts (title, art, date, length, audio, notes, and the
 * chapters and songs the browser fetches as it does for every episode), Boost
 * when the show has a value block, Favorite, View Show and Share. No figures,
 * no stat tiles, no Nostr Community and no boost list; see the note over
 * catalogueShowPage in functions/show/[guid].js.
 *
 * Podcast Index finds an episode only under its show, so the link carries the
 * show (`/episode/<item-guid>?show=<podcast-guid>`). The show's own facts come
 * from D1 when the show has boosts (one primary-key read) and from Podcast
 * Index when it has none.
 *
 * Answers the page, or a 503 when Podcast Index could not be asked, or null
 * when it answered and has no such episode (the caller's 404).
 */
async function catalogueEpisodePage(context, guid, showGuid) {
  const { env } = context;
  let d1Show = null;
  try {
    d1Show = await env.DB.prepare(
      `SELECT podcast_guid, title, image, artwork, feed_url, medium, author
       FROM podcasts WHERE podcast_guid = ?`
    ).bind(showGuid).first();
  } catch { /* Podcast Index below */ }
  const [pe, ps] = await Promise.all([
    piEpisodeByGuid(env, guid, showGuid),
    d1Show?.title ? Promise.resolve(null) : piShowByGuid(env, showGuid),
  ]);
  if (pe === undefined) return piCreds(env) ? unreachable(context, guid) : null;
  if (!pe) return null;
  const show = d1Show?.title ? d1Show : ps || null;

  const notes = parseNotes(pe.description);
  const ep = {
    ...pe,
    item_guid: guid,
    podcast_guid: show?.podcast_guid || showGuid,
    // The notes drawer's no-JavaScript reading: the paragraphs as plain text,
    // which renderNotesDrawer linkifies. episode-page.js replaces them with the
    // publisher's own paragraphs from /api/episode-meta, as on every page.
    description: notes.map((p) => p.map((t) => String(t?.v ?? "")).join("")).join(" ").replace(/\s+/g, " ").trim() || null,
    boost_count: 0,
    total_sats: 0,
    booster_count: 0,
    p_title: show?.title || null,
    p_image: show?.image || null,
    p_artwork: show?.artwork || null,
    p_feed: show?.feed_url || null,
    p_medium: show?.medium || null,
    p_author: show?.author || null,
  };

  const html = renderEpisodePage({
    ep, supporters: [], boosts: [], boosterCount: 0, latestTs: null,
    names: new Map(), community: null, ranks: null, piOnly: true,
  });
  return new Response(html, {
    status: 200,
    headers: {
      ...PAGE_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
      "X-Robots-Tag": "noindex, nofollow",
      "Cache-Control": "public, max-age=120",
    },
  });
}

// The share card's line for a Podcast Index episode: the notes' first `max`
// characters, cut at a word.
function notesExcerpt(text, max) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s.,;:]+$/, "") + "…";
}

// Podcast Index did not answer: unknown, not absent. A 503, never cached.
function unreachable(context, guid) {
  return detailNotFound(context, {
    status: 503,
    cache: "no-store",
    title: "Episode Unavailable",
    line: `Podcast Index didn't answer just now, so <code>${htmlEscape(truncate(guid || "", 80))}</code> couldn't be loaded.`,
    card: `<p>Episodes nobody has boosted yet are loaded from Podcast Index when the
         page is opened. Try again in a minute.</p>
      <p><a href="/podcasts/episodes">Browse all episodes →</a></p>`,
  });
}

// A miss: the site's 404 page with this page's wording (_shared/not-found.js).
function notFound(context, guid) {
  return detailNotFound(context, {
    title: "Episode Not Found",
    line: `No episode matches <code>${htmlEscape(truncate(guid || "", 80))}</code>.`,
    card: `<p>Some boosts in the index carry an episode identifier that Podcast Index
         doesn't recognise, so the episode has no title, artwork or air date and
         therefore no page of its own. Those boosts still appear in the feeds.</p>
      <p><a href="/podcasts/episodes">Browse all episodes →</a></p>`,
  });
}

// The GET's status and headers, no body — see _shared/head.js.
export const onRequestHead = headOf(onRequestGet);

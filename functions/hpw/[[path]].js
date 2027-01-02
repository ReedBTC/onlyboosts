// /hpw/<YYYY-MM-DD>, /hpw/high-scores, and the /card variant of each: the 40
// HPW boards as pages of their own, rendered at the edge.
//
// THE WEEK PICKER ON THE MEMBERS TAB IS DELIBERATELY NOT IN THE HASH (Reed,
// 2026-08-24), and this is the address a week has instead. A shared link
// needs somewhere to land and an og:image to preview with, and a hash
// parameter on the tab could offer neither; a page can. The tab is still
// where the boards are USED — this page links back to it and carries no
// picker of its own beyond the two arrows.
//
//   /hpw/<date>          the board for the week containing that day. Not a
//                        Monday? A future date? 302 to the canonical Monday,
//                        or to the live week, so one week has one URL.
//   /hpw/high-scores     Proof of #40HPW, with each row's best week linking
//                        to that week's page. ⚠️ THE PATH IS THE OLD NAME AND
//                        STAYS THAT WAY: the board was renamed on 2026-09-01,
//                        the URL is in the wild, and the collector's card bot
//                        (bots/hpw-cards/) screenshots this literal.
//   /hpw/<key>/card      THE SHARE CARD. The same board in a fixed 720x900
//                        frame with no nav, no footer and no theme toggle,
//                        which the collector's bot (bots/hpw-cards/) loads in
//                        headless Chromium and screenshots at 2x. It sets
//                        `data-card-ready="1"` on <html> once fonts and faces
//                        have settled; the bot waits on that selector.
//                        noindex — the page is the thing to index.
//   /hpw                 302 to the live week.
//
// ⚠️ THE ROWS ARE `assets/js/hpw-board.js`, THE SAME MODULE THE TAB PAINTS
// WITH, imported here by relative path so esbuild inlines it. A row here and a
// row on the tab are one function; a screenshot of either must not be
// distinguishable from the other. The query is `hoursBoard` out of the
// endpoint the tab fetches, for the same reason.
//
// The share control (Post to Nostr / Copy link / Share image) is a verb and is
// attached by /assets/js/hpw-page.js; the page ships the slot for it.

import { hoursBoard } from "../api/v1/members/hours.js";
import {
  pacificWeekStart, prevWeek, nextWeek, weekStartFromDate, weekDateString,
} from "../../assets/js/pacific-week.js";
import { boardHtml, weekLabel, weekSpan, hours, COPY } from "../../assets/js/hpw-board.js";
import { htmlEscape } from "../../assets/js/nostr-text.js";
import { cardHtml, CARD_W, CARD_H } from "../_shared/card-frame.js";
import { PAGE_HEADERS } from "../_shared/page-headers.js";
export { CARD_W, CARD_H };

export const SITE_ORIGIN = "https://onlyboosts.social";
const HIGH = "high-scores";
const ROWS = 10;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// The card's frame (720x900, portrait) is functions/_shared/card-frame.js's;
// CARD_W / CARD_H are re-exported above for the test.

export async function onRequestGet({ request, env, params }) {
  let segs = params.path;
  if (segs == null) segs = [];
  if (!Array.isArray(segs)) segs = [segs];
  segs = segs.filter((s) => s !== "");

  const live = pacificWeekStart(Math.floor(Date.now() / 1000));
  if (segs.length === 0) return redirect(request, `/hpw/${weekDateString(live)}`);
  if (segs.length > 2 || (segs.length === 2 && segs[1] !== "card")) return notFound();
  const card = segs.length === 2;
  const key = segs[0];
  const tail = card ? "/card" : "";

  if (key === HIGH) {
    let data;
    try { data = await hoursBoard(env, { range: "all", limit: ROWS }); }
    catch (err) { console.error("[hpw] all-time board failed", err); return unavailable(); }
    const html = card ? renderCard({ kind: "all", body: data.body, live }) : renderPage({ kind: "all", body: data.body, live });
    return page(html, data.cache, { noindex: card, card });
  }

  if (!DATE_RE.test(key)) return notFound();
  const ws = weekStartFromDate(key);
  if (ws === null) return notFound();
  if (ws > live) return redirect(request, `/hpw/${weekDateString(live)}${tail}`);
  const canon = weekDateString(ws);
  if (canon !== key) return redirect(request, `/hpw/${canon}${tail}`);

  let data;
  try { data = await hoursBoard(env, { range: "week", week: key, limit: ROWS }); }
  catch (err) { console.error("[hpw] week board failed", err); return unavailable(); }
  const body = data.body;
  /* The endpoint deliberately has no floor (an empty board is a true answer
     for the tab's arrows), but a PAGE for a week before the index began is a
     URL with nothing behind it, and a crawler would walk them back forever
     through the ‹ arrow. */
  if (body.first_week != null && ws < body.first_week) return notFound();

  const view = { kind: "week", ws, live, first: body.first_week ?? null, body };
  const html = card ? renderCard(view) : renderPage(view);
  // An empty past week stays reachable but is not worth an index entry.
  return page(html, data.cache, { noindex: card || !(body.members || []).length, card });
}

/* ⚠️ PAGES ROUTES BY METHOD, AND A HEAD FALLS THROUGH TO THE STATIC 404 WHEN
   ONLY onRequestGet IS EXPORTED. The two OG image routes learned this from the
   collector's bot on 2026-08-29 and this page repeated it on 2026-08-30: a
   `curl -I` on /hpw/high-scores answered 404 while GET answered 200. Same
   status and headers, no body. */
export async function onRequestHead(ctx) {
  const resp = await onRequestGet(ctx);
  return new Response(null, { status: resp.status, headers: resp.headers });
}

// ── the responses ────────────────────────────────────────────────────────────

/* ⚠️ A CARD FRAME IS no-store (2026-09-07). It exists to be photographed by
   the collector's bot right after the D1 delta, and a zone Cache Rule now
   caches /hpw/* at Cloudflare's edge on its max-age — so a cached frame would
   photograph the PREVIOUS board while the hash said the board changed. The
   bot also cache-busts every URL it loads; this is the frame's own word. */
function page(html, maxAge, { noindex = false, card = false } = {}) {
  const headers = {
    ...PAGE_HEADERS,
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": card ? "no-store" : `public, max-age=${maxAge}`,
  };
  if (noindex) headers["X-Robots-Tag"] = "noindex";
  return new Response(html, { status: 200, headers });
}

function redirect(request, path) {
  const url = new URL(request.url);
  url.pathname = path;
  url.search = "";
  return new Response(null, {
    status: 302,
    // The live week moves every Monday, so nothing here is worth caching
    // longer than the board it points at.
    headers: { Location: url.toString(), "Cache-Control": "public, max-age=60" },
  });
}

function unavailable() {
  return new Response(shell({
    title: "Board unavailable — OnlyBoosts",
    eyebrow: "503",
    h1: "The board is unavailable",
    lead: "The index did not answer. Try again in a moment.",
    body: `<div class="soon-card"><p><a href="/charts#hpw">Back to the #40HPW boards</a></p></div>`,
    noindex: true,
  }), { status: 503, headers: { ...PAGE_HEADERS, "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

function notFound() {
  return new Response(shell({
    title: "Week not found — OnlyBoosts",
    eyebrow: "404",
    h1: "Week not found",
    lead: "The boards are addressed by a week's Monday, as /hpw/YYYY-MM-DD, or as /hpw/high-scores.",
    body: `<div class="soon-card"><p><a href="/charts#hpw">The #40HPW boards on the Charts page</a></p></div>`,
    noindex: true,
  }), { status: 404, headers: { ...PAGE_HEADERS, "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=300" } });
}

// ── the page ─────────────────────────────────────────────────────────────────

/* What the two shapes share: the board itself, and the words around it. */
function describe(view) {
  const { kind, body, live } = view;
  const members = body.members || [];
  const goal = body.goal_hours || 40;
  if (kind === "all") {
    return {
      goal, members,
      key: HIGH,
      title: COPY.proofTitle,
      sub: COPY.proofSub(goal),
      empty: COPY.emptyAll,
      isCurrent: false,
      ogTitle: `Nostr Gang: ${COPY.proofTitle}`,
      lead: leadSentence(members, null, goal),
    };
  }
  const ws = view.ws;
  const isCurrent = ws >= live;
  return {
    goal, members,
    key: weekDateString(ws),
    /* The page names the week where the tab says "This Week": a link is read
       later, by somebody who was not there, and "This Week" on a page opened
       next month is wrong in a way a date never is. The tab's relative title
       is kept for its own picker. */
    title: `Week of ${weekLabel(ws)}`,
    sub: COPY.weekSub(ws, isCurrent),
    empty: isCurrent ? COPY.emptyLive : COPY.emptyPast,
    isCurrent,
    ogTitle: `Nostr Gang #40HPW: Week of ${weekLabel(ws)}`,
    lead: leadSentence(members, ws),
  };
}

/* The og:description, and the one sentence on the page that says what the
   figures are. It carries the qualifier in full because it is the string that
   travels without the page around it. */
function leadSentence(members, ws, goal = 40) {
  const top = members[0];
  const rule = "Boost an episode on Nostr and the board assumes you listened to all of it.";
  if (!top) return `${rule} Nobody is on this board yet.`;
  const name = top.name || "Somebody";
  /* Proof ranks by a count of weeks, so the sentence has to name that count
     rather than the hours: "leads with 58.4 hours" over a board ordered by
     something else is a description of a different table. */
  if (ws === null && top.weeks != null) {
    const n = top.weeks;
    return `${rule} ${members.length} member${members.length === 1 ? " has" : "s have"} cleared ` +
      `${goal} hours in a week. ${name} leads with ${n} such week${n === 1 ? "" : "s"}, ` +
      `the best of them ${hours(top.seconds)} hours.`;
  }
  const when = ws ? ` for the week of ${weekLabel(ws)}` : " of all time";
  return `${rule} ${name} leads${when} with ${hours(top.seconds)} hours across ` +
    `${top.episodes} episode${top.episodes === 1 ? "" : "s"}.`;
}

function arrowsHtml(view) {
  const { ws, live, first } = view;
  const prev = prevWeek(ws), next = nextWeek(ws);
  const prevOff = first != null && prev < first;
  const nextOff = next > live;
  const arrow = (off, href, glyph, label) => off
    ? `<span class="hpw-arrow" aria-disabled="true" aria-label="${htmlEscape(label)}">${glyph}</span>`
    : `<a class="hpw-arrow" href="${htmlEscape(href)}" aria-label="${htmlEscape(label)}" title="${htmlEscape(label)}">${glyph}</a>`;
  return `<span class="hpw-nav">` +
    arrow(prevOff, `/hpw/${weekDateString(prev)}`, "‹", "Previous week") +
    `<span class="hpw-pick-wrap"><span class="hpw-pick hpw-pick--static">Week of ${htmlEscape(weekLabel(ws))}</span></span>` +
    arrow(nextOff, `/hpw/${weekDateString(next)}`, "›", "Next week") +
    `</span>`;
}

export function renderPage(view) {
  const d = describe(view);
  const pageUrl = `${SITE_ORIGIN}/hpw/${d.key}`;
  const image = `${SITE_ORIGIN}/api/og/hpw/${d.key}.png`;
  const board = boardHtml({
    board: view.kind === "all" ? "all" : "week",
    title: d.title,
    titleHtml: view.kind === "week" ? arrowsHtml(view) : null,
    sub: d.sub,
    members: d.members,
    goal: d.goal,
    empty: d.empty,
    // On Proof of #40HPW a row's best week links to that week's page.
    weekHref: view.kind === "all" ? (date) => `/hpw/${date}` : null,
  });
  const body = `
<div class="hpw-page" data-hpw-page="${htmlEscape(d.key)}"${d.isCurrent ? ' data-hpw-live="1"' : ""} data-hpw-image="${htmlEscape(image)}" data-hpw-url="${htmlEscape(pageUrl)}">
  <div class="hpw-boards hpw-boards--page">${board}</div>
  <!-- The share control mounts here: Post to Nostr, Copy link, Share image.
       A verb, so hpw-page.js attaches it; empty in the document. -->
  <div class="hpw-share" data-hpw-share hidden></div>
  <p class="hpw-page-links">
    <a href="/members">The live boards on the Members tab</a>
    ${view.kind === "week" ? ` · <a href="/hpw/${HIGH}">${htmlEscape(COPY.proofTitle)}</a>` : ""}
  </p>
</div>`;
  return shell({
    title: `${d.ogTitle} — OnlyBoosts`,
    eyebrow: COPY.challenge,
    h1: d.title,
    lead: COPY.intro,
    body,
    canonical: pageUrl,
    og: { title: d.ogTitle, description: d.lead, image, url: pageUrl },
    scripts: `<script src="/assets/js/hpw-page.js?v=ob-v553" type="module"></script>`,
    extraCss: `
    /* The tab supplies the accent family off body[data-active-feed]; this page
       has no active feed and supplies the brand, as .show-main does. */
    .hpw-page { --accent: var(--brand); --accent-d: var(--brand-d); --accent-dd: var(--brand-dd); --tint: rgba(0, 175, 240, 0.1); }
    .hpw-boards--page { grid-template-columns: 1fr; }
    .hpw-page-links { margin: 1.25rem 0 0; font-size: 0.86rem; color: var(--muted); text-align: center; }
    .hpw-page-links a { color: var(--brand-dd); }
    :root[data-theme="dark"] .hpw-page-links a { color: var(--brand-d); }`,
  });
}

// ── the card ─────────────────────────────────────────────────────────────────

/* The frame the bot screenshots is functions/_shared/card-frame.js since
   2026-09-03 (the chart cards share it); this supplies the 40 HPW board and
   the rules that size its rows to the frame. The numbers are the ones the
   collector measured (see the frame's note); change one and have the bot
   re-measure. */
export function renderCard(view) {
  const d = describe(view);
  const board = boardHtml({
    board: view.kind === "all" ? "all" : "week",
    title: d.title,
    sub: view.kind === "week" && d.isCurrent
      ? `In progress. ${weekSpan(view.ws)}.`
      : d.sub,
    members: d.members,
    goal: d.goal,
    empty: d.empty,
    card: true,
  });
  return cardHtml({
    title: d.ogTitle,
    kicker: COPY.challenge,
    kickerSub: COPY.intro,
    board,
    footer: "onlyboosts.social/charts#hpw",
    links: `  <link rel="stylesheet" href="/assets/css/hpw-board.css?v=ob-v553" />
  <link rel="stylesheet" href="/assets/css/theme.css?v=ob-v553" />`,
    css: `
    .card .hpw-board { flex: 1; min-height: 0; display: flex; flex-direction: column; padding: 0.7rem 1.1rem 0.6rem; }
    .card .hpw-title { margin-bottom: 0.4rem; flex: none; font-size: 1.1rem; }
    .card .hpw-list { flex: 1; min-height: 0; overflow: hidden; }
    .card .hpw-row { padding: 0.22rem 0.5rem; gap: 0.55rem; }
    .card .hpw-face { width: 40px; height: 40px; }
    .card .hpw-face--none { font-size: 0.85rem; }
    .card .hpw-who { line-height: 1.2; }
    .card .hpw-name { font-size: 0.95rem; }
    .card .hpw-week, .card .hpw-week-jump { font-size: 0.62rem; }
    .card .hpw-hours { font-size: 1.05rem; }`,
  });
}

// ── the shell ────────────────────────────────────────────────────────────────

/* The plain content-page chrome (page.css: navy header, cream main, a 640px
   column), the same shape /about and /stats wear. The board sits in that
   column at the width it has on the tab. */
function shell({ title, eyebrow, h1, lead, body, canonical = null, og = null, scripts = "", extraCss = "", noindex = false }) {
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

  <title>${htmlEscape(title)}</title>
  ${noindex ? `<meta name="robots" content="noindex" />` : ""}
  ${og ? `<meta name="description" content="${htmlEscape(og.description)}" />` : ""}
  ${canonical ? `<link rel="canonical" href="${htmlEscape(canonical)}" />` : ""}
  <link rel="icon" type="image/png" href="/assets/onlyboosts_favicon.png?v=d5" />

  <link rel="manifest" href="/manifest.webmanifest" />
  <meta name="theme-color" content="#00aff0" />
  <link rel="apple-touch-icon" href="/assets/onlyboosts_pfp.png?v=d5" />
  <meta name="mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <meta name="apple-mobile-web-app-title" content="OnlyBoosts" />
${og ? `
  <meta property="og:type" content="website" />
  <meta property="og:url" content="${htmlEscape(og.url)}" />
  <meta property="og:title" content="${htmlEscape(og.title)}" />
  <meta property="og:description" content="${htmlEscape(og.description)}" />
  <meta property="og:site_name" content="OnlyBoosts" />
  <!-- The card is PORTRAIT (720x900 at 2x), so it takes the square summary
       thumbnail, as the square artwork on the other detail pages does: a
       large card crops a wide band out of the middle of a tall board, where
       the square loses a little top and bottom. Nostr clients and chat apps
       show the image at its own shape and are unaffected. -->
  <meta property="og:image" content="${htmlEscape(og.image)}" />
  <meta property="og:image:alt" content="${htmlEscape(og.title)}" />
  <meta name="twitter:card" content="summary" />
  <meta name="twitter:title" content="${htmlEscape(og.title)}" />
  <meta name="twitter:description" content="${htmlEscape(og.description)}" />
  <meta name="twitter:image" content="${htmlEscape(og.image)}" />
` : ""}
  <link rel="preload" as="font" type="font/woff2" href="/assets/fonts/source-serif-4.woff2" crossorigin />
  <link rel="preload" as="font" type="font/woff2" href="/assets/fonts/playfair-display.woff2" crossorigin />

  <link rel="stylesheet" href="/assets/css/nav.css?v=ob-v553" />
  <link rel="stylesheet" href="/assets/css/footer.css?v=ob-v553" />
  <!-- feed-cards.css for the share pill and its menu; boost-actions.css for
       the composer behind Post to Nostr. Both are the same chrome the tab
       already has. -->
  <link rel="stylesheet" href="/assets/css/feed-cards.css?v=ob-v553" />
  <link rel="stylesheet" href="/assets/css/boost-actions.css?v=ob-v553" />
  <link rel="stylesheet" href="/assets/css/hpw-board.css?v=ob-v553" />
  <link rel="stylesheet" href="/assets/css/theme.css?v=ob-v553" />
  <link rel="stylesheet" href="/assets/css/page.css?v=ob-v553" />
  ${extraCss ? `<style>${extraCss}\n  </style>` : ""}
</head>
<body>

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

<section class="page-header">
  <p class="page-eyebrow">${htmlEscape(eyebrow)}</p>
  <h1>${htmlEscape(h1)}</h1>
  <p>${htmlEscape(lead)}</p>
</section>

<main class="page-main">
  <div class="page-inner">
${body}
  </div>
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
${scripts}
<script src="/assets/js/nav-widget-boot.js?v=ob-v553"></script>
<script src="/assets/js/sw-register.js?v=ob-v553" defer></script>
</body>
</html>`;
}

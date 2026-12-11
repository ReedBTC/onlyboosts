// /charts/<key>/card/<kind> — THE CHART SHARE-CARD FRAMES, and nothing else.
//
//   /charts/<YYYY-MM-DD>/card/shows      that week's Shows Top 10 (chart rule)
//   /charts/<YYYY-MM-DD>/card/artists    that week's Artists Top 10
//   /charts/<YYYY-MM-DD>/card/songs      that week's Songs Top 10 (2026-11-21)
//   /charts/weeks-at-1/card/members      Members: Weeks at #1 on the 40 HPW board
//
// The Shows, Artists and Songs Weeks at #1 cards were retired on 2026-12-05
// with their boards (Reed: weeks on chart says more); those URLs are 404s.
//
// A week card is the /charts page's board, columns and figure line included
// (Reed, 2026-12-05: a share card should look like a screenshot). Each is the
// board in the fixed 720x900 frame (functions/_shared/card-frame.js)
// the collector's bot (bots/hpw-cards/) screenshots at 2x and publishes as
// shards/charts/<key>.png, which /api/og/charts/<key>.png proxies and the
// share modal (hpw-share.js) uploads to Blossom. noindex. A non-Monday date
// 302s to its Monday keeping /card/<kind>; a future date to the live week; a
// week before the index, or an unknown kind, is a 404.
//
// Beside the frames, this Function routes the pages: the bare /charts is the
// Weekly Charts (one page since 2026-11-22, every board at its #section),
// /charts/<year> the year's Top 33s, and the old view paths, dated weeks and
// anything else forward to /charts (see onRequestGet). The dated weekly page
// that lived here from 2026-09-02 to 2026-09-04 is in git history.
//
// ⚠️ THE WEEK IS THE 40 HPW WEEK: Monday 00:00 US Pacific, cut by
// assets/js/pacific-week.js. The ranking is sort=chart and nothing else.

import { pacificWeekStart, weekStartFromDate, weekDateString } from "../../assets/js/pacific-week.js";
import { memberOnesBoardHtml, boardHtml, weekRowHtml, weekLabel, weekSpan, COPY } from "../../assets/js/chart-board.js";
import { weekBoard, onesBoard } from "../api/v1/charts/[[path]].js";
import { chartCacheOf } from "../_shared/feed-rank.js";
import { cardHtml } from "../_shared/card-frame.js";
import { renderShellPage, resolveRoute } from "../_shared/charts-page.js";
import { renderYearPage, isChartYear } from "../_shared/year-page.js";
import { PAGE_HEADERS } from "../_shared/page-headers.js";

const ROWS = 10;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// The card frames' kinds. The members' WEEKLY card is /hpw/<date>/card; only
// their Weeks at #1 board is a chart card.
const WEEK_CARD_KINDS = new Set(["shows", "artists", "songs"]);
const ONES_CARD_KINDS = new Set(["members"]);
// ⚠️ A PATH SEGMENT IN THE WILD: the collector's bot screenshots the literal,
// on the /hpw/high-scores rule. It does not move.
export const ONES_KEY = "weeks-at-1";
// Where a dated /charts/<date> URL lands: the weekly boards, which carry
// the week pickers that reach every past week.
const HOME = "/charts";
/* ⚠️ THE THREE VIEW PATHS OF 2026-10-21 ARE IN THE WILD (share notes, the
 * #40HPW posts, the nav of every cached page). Since 2026-11-22 the boards
 * are one page (Reed's call: one weekly charts page, each board at its own
 * #address to share), so each path forwards to its section. */
export const VIEW_ANCHOR = { podcasts: "/charts#podcasts", music: "/charts#songs", hpw: "/charts#hpw" };

export async function onRequestGet({ request, env, params, waitUntil }) {
  let segs = params.path;
  if (segs == null) segs = [];
  if (!Array.isArray(segs)) segs = [segs];
  segs = segs.filter((s) => s !== "");

  /* THE BARE /charts IS THE WEEKLY CHARTS PAGE: the Podcasts, Songs,
     Artists and #40HPW boards on one page since 2026-11-22, each at its own
     #section (Reed: "one weekly charts page ... with its own hashtag
     address, so you can still share the address"); three views of one shell
     from 2026-10-21, the hash-routed feed page from 2026-10-17 before that.
     Its shell is the one every chart page shares (_shared/charts-page.js).
     Anything else that is not a card frame is an old address, or garbage
     under one, and lands on the boards. */
  if (segs.length === 0) return renderShellPage({ request, env }, resolveRoute("charts"));
  /* /charts/<year>: the year's Top 33s (2026-11-21), its own shell. */
  if (segs.length === 1 && isChartYear(segs[0])) return renderYearPage({ request, env, waitUntil }, segs[0]);
  if (segs.length === 1 && VIEW_ANCHOR[segs[0]]) return redirect(request, VIEW_ANCHOR[segs[0]], 86400);
  const card = segs.length === 3 && segs[1] === "card";
  if (!card) return redirect(request, HOME, 60);
  const key = segs[0];
  const kind = segs[2];

  if (key === ONES_KEY) {
    if (!ONES_CARD_KINDS.has(kind)) return notFound();
    let data;
    try { data = await onesBoard(env, { kind, limit: ROWS }); }
    catch (err) { console.error("[charts] weeks-at-1 card failed", err); return unavailable(); }
    return page(renderOnesCard({ kind, rows: data.body.rows }), data.cache);
  }

  if (!DATE_RE.test(key) || !WEEK_CARD_KINDS.has(kind)) return notFound();
  const ws = weekStartFromDate(key);
  if (ws === null) return notFound();
  const live = pacificWeekStart(Math.floor(Date.now() / 1000));
  if (ws > live) return redirect(request, `/charts/${weekDateString(live)}/card/${kind}`);
  const canon = weekDateString(ws);
  if (canon !== key) return redirect(request, `/charts/${canon}/card/${kind}`);

  let data;
  try { data = await weekBoard(env, { kind, week: canon, limit: ROWS, history: true, cache: chartCacheOf({ env, waitUntil }) }); }
  catch (err) { console.error("[charts] week card failed", err); return unavailable(); }
  /* A card with its columns dashed out would be photographed and kept, and a
   * share uploads it for good; a 503 leaves the bot's last good card standing
   * and it retries next tick. */
  if (data.historyFailed) return unavailable();
  const b = data.body;
  /* A card for a week before the index began is a URL with nothing behind it. */
  if (b.first_week != null && ws < b.first_week) return notFound();
  return page(renderWeekCard({ kind, ws, isCurrent: b.is_current, rows: b.rows }), data.cache);
}

/* ⚠️ Pages routes by method; a HEAD with no handler falls through to the
   static 404. Same status and headers as the GET, no body. */
export async function onRequestHead(ctx) {
  const resp = await onRequestGet(ctx);
  return new Response(null, { status: resp.status, headers: resp.headers });
}

// ── the responses ────────────────────────────────────────────────────────────

/* Every page this Function still serves is a card frame, and a card frame is
   no-store (2026-09-07): the collector's bot photographs it right after the
   D1 delta, and an edge-cached frame would photograph the previous board.
   `maxAge` is kept in the signature because the data envelope still carries
   it and the JSON endpoint still uses it; the frame ignores it. */
function page(html, maxAge) { // eslint-disable-line no-unused-vars
  return new Response(html, {
    status: 200,
    headers: {
      ...PAGE_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      // The card is the thing the bot photographs, never a page to index.
      "X-Robots-Tag": "noindex",
    },
  });
}

function redirect(request, path, maxAge = 60) {
  const url = new URL(request.url);
  const [pathname, hash] = path.split("#");
  url.pathname = pathname;
  url.search = "";
  url.hash = hash ? `#${hash}` : "";
  return new Response(null, {
    status: 302,
    headers: { Location: url.toString(), "Cache-Control": `public, max-age=${maxAge}` },
  });
}

/* Plain answers: a card frame has no nav to dress a 404 or 503 in, and the
   only readers of these URLs are the bot and a share modal that has already
   fetched the PNG. */
function notFound() {
  return new Response("Not found", {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=300", "X-Robots-Tag": "noindex" },
  });
}
function unavailable() {
  return new Response("The index did not answer. Try again in a moment.", {
    status: 503,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

// ── the cards ────────────────────────────────────────────────────────────────

/* Both cards link both board stylesheets: the content boards are .cb-* with
   the stepper's .hpw-nav grammar, the members board is .hpw-* rows in a
   .cb-board shell. Written here so scripts/stamp-assets.js sees an href it
   can restamp. */
const CARD_LINKS = `  <link rel="stylesheet" href="/assets/css/hpw-board.css?v=ob-v406" />
  <link rel="stylesheet" href="/assets/css/chart-board.css?v=ob-v406" />
  <link rel="stylesheet" href="/assets/css/theme.css?v=ob-v406" />`;

/* The rows sized to the frame. ⚠️ MEASURED BY THE BOT, 2026-09-03: the weekly
   cards' list box is 296.9 → 829 (the column head costs 27.4px), ceiling
   53.3px a row against rows of 49.2–50.2px — 3.1px in hand before the tenth
   show drops off the card (the week card's own numbers since 2026-12-05 are
   at WEEK_CARD_CSS). The weeks-at-1 cards have the hpw card's 56.0px
   ceiling. Change a number here and have the bot re-measure
   (bots/hpw-cards/test-clip-guard.py) before believing a budget. */
const CARD_CSS = `
    .card .cb-board, .card .hpw-board { flex: 1; min-height: 0; display: flex; flex-direction: column; padding: 0.7rem 1.1rem 0.6rem; }
    .card .cb-head, .card .hpw-title { margin-bottom: 0.4rem; flex: none; font-size: 1.1rem; }
    .card .cb-colhead { flex: none; }
    .card .cb-list, .card .hpw-list { flex: 1; min-height: 0; overflow: hidden; }
    .card .cb-row { padding: 0.22rem 0.5rem; gap: 0.55rem; }
    .card .cb-art { width: 40px; height: 40px; border-radius: 8px; }
    .card .cb-art--none { font-size: 1rem; }
    .card .cb-name { font-size: 0.95rem; }
    .card .cb-sub { font-size: 0.62rem; }
    .card .cb-ranks, .card .cb-fig { font-size: 1rem; }
    .card .hpw-row { padding: 0.22rem 0.5rem; gap: 0.55rem; }
    .card .hpw-face { width: 40px; height: 40px; }
    .card .hpw-face--none { font-size: 0.85rem; }
    .card .hpw-name { font-size: 0.95rem; }
    .card .hpw-week, .card .hpw-week-jump { font-size: 0.62rem; }
    .card .hpw-hours { font-size: 1.05rem; }`;

/* ⚠️ THE WEEK CARD IS THE /charts PAGE'S BOARD (Reed, 2026-12-05: a share
   card should look like a screenshot): the same rows, with the figure line,
   "Top Episode:" / "Top Song:" and Billboard's three columns. Those columns
   do not fit the frame's 21px base, so the week card is set at 18px with the
   wide board's columns forced on (`container-type: normal` switches off
   chart-board.css's narrow-board layout, which would cost the tenth row),
   and the frame's own head and footer are restated at their 21px sizes so
   the card still matches the #40HPW and Weeks at #1 cards. The history
   columns are last on chart and weeks on chart since 2026-12-05.
   ⚠️ MEASURED 2026-12-05 with the bot's own clip_report at its viewport,
   on all three kinds, live and past: list box 285 → 831 (546.2px), rows
   50.8–51.8px, ceiling 54.6px, so 2.8px in hand. Re-measure
   (bots/hpw-cards/test-clip-guard.py) after touching any number here. */
const WEEK_CARD_CSS = `
    html { font-size: 18px; }
    .card-kicker { font-size: 1.4rem; }
    .card-kicker small { font-size: 0.863rem; }
    .card-foot { font-size: 0.84rem; }
    .card .cb-board--bb { container-type: normal; }
    .card .cb-row { padding-top: 0.3rem; padding-bottom: 0.3rem; }
    .card .cb-ranks { font-size: 0.9rem; }
    .card .cb-bb-c { width: 3rem; }
    .card .cb-bb-last { width: 4.4rem; }`;

/* The footer names the board's section of the Charts page (its #address
   since 2026-11-22, its view 2026-10-21, the feed tab before that), which is
   the share note's link. */
const TAB_OF = { shows: "/charts#podcasts", artists: "/charts#artists", songs: "/charts#songs", members: "/charts#hpw" };

export function renderWeekCard({ kind, ws, isCurrent, rows }) {
  const heading = COPY.sections[kind].heading;
  const board = boardHtml({
    board: `${kind}-week`,
    title: `Week of ${weekLabel(ws)}`,
    sub: isCurrent ? `In progress. ${weekSpan(ws)}.` : `${weekSpan(ws)}.`,
    rows: rows.map((r) => weekRowHtml(kind, r, { figures: true, billboard: true })),
    empty: isCurrent ? COPY.emptyLive : COPY.emptyPast,
    colhead: true,
    card: true,
    billboard: true,
  });
  return cardHtml({
    title: `OnlyBoosts Charts: ${heading}, Week of ${weekLabel(ws)}`,
    kicker: COPY.eyebrow,
    kickerSub: `${heading} Top 10`,
    board,
    footer: `onlyboosts.social${TAB_OF[kind]}`,
    links: CARD_LINKS,
    css: CARD_CSS + WEEK_CARD_CSS,
  });
}

/* The members' Weeks at #1, the one Weeks at #1 card left (2026-12-05). No
   weekHref: a row's "Last:" week renders as the tab's jump button, which the
   frame's css makes inert. */
export function renderOnesCard({ kind = "members", rows }) {
  const heading = COPY.sections[kind].heading;
  const board = memberOnesBoardHtml(rows, { card: true });
  return cardHtml({
    title: `OnlyBoosts Charts: ${heading}, Weeks at #1`,
    kicker: COPY.eyebrow,
    kickerSub: `${heading}: Weeks at #1`,
    board,
    footer: `onlyboosts.social${TAB_OF[kind]}`,
    links: CARD_LINKS,
    css: CARD_CSS,
  });
}

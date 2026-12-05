// The OnlyBoosts Charts boards' rows, as HTML strings — the FACTS half of the
// charts, on the hpw-board.js pattern. The boards live on the homepage (the
// Shows and Artists feeds, the Members tab) and in the share cards; the
// /charts page they were written for was torn down on 2026-09-04.
//
// ⚠️ TWO-SIDED SINCE 2026-09-03. It was functions/_shared/chart-board.js,
// server-only, while the /charts page was the boards' one surface; the move
// it was written to allow happened when the boards joined the Shows and
// Artists feeds on the homepage (Reed's ask): assets/js/charts-block.js
// paints them in the browser from /api/v1/charts, and functions/charts/
// [[path]].js keeps importing this by relative path for the page and the
// card frames, so a row on the tab, on the page and in a screenshot is one
// function. The discipline is hpw-board.js's, enforced the same way by
// scripts/test-weekly-charts.mjs: siblings imported as './x.js?v=…', no DOM,
// no fetch, no Date.now(), every locale pinned to en-US in UTC.
//
// The classes are .cb-*, restating the .hpw-* grammar in
// assets/css/chart-board.css the way .mb-shell restates .bs-shell: the boards
// must LOOK like the 40 HPW boards (Reed's spec) without the members' CSS
// growing content-row rules. The two stylesheets stay in step by hand. The
// MEMBERS pair is the exception that imports rather than restates: its left
// board IS hpw-board.js's boardHtml, and its Weeks at #1 rows wear the .hpw-*
// classes outright, so a member row here and on the tab are one grammar.
//
// ⚠️ THE WEEKLY ROWS PRINT COMPONENT RANKS, NOT RAW FIGURES (Reed's ask,
// 2026-08-31): a `sats/boosts/boosters` column head on the board, and each
// row's standing in the three components as `3/5/T9` — the formula in the
// open at the row, where the raw figures took too much room. A component T
// is computed over the whole week's corpus (peers_* from week-charts.js),
// never over the visible ten.
//
// THE RAW FIGURES CAME BACK ON /charts ALONE, UNDER THE TRIPLET (Reed's ask,
// 2026-11-29): `figures: true` adds one small line, sats / boosts /
// boosters behind the rails' three icons, rounded (`tightFigure`) with the
// exact count in the tooltip. charts-block.js and the share cards pass it
// (the cards since 2026-12-05: a card is the page's board); /charts/<year>
// rows are unchanged, and the #40HPW boards are hpw-board.js's and carry
// none.

import { htmlEscape, isSafeUrl } from './nostr-text.js?v=ob-v352';
import { httpsUrl } from './cover-art.js?v=ob-v352';
import { showPageHref, episodePageHref, publisherPageHref } from './show-link.js?v=ob-v352';
import { boosterPageHref } from './booster-link.js?v=ob-v352';
import { rankLabel, competitionRanks } from './rank.js?v=ob-v352';
import { weekDateString } from './pacific-week.js?v=ob-v352';
import { initials } from './hpw-board.js?v=ob-v352';
import { FIGURE_ICONS } from './rail-tile.js?v=ob-v352';

const esc = htmlEscape;

/* en-US in UTC — safe for a Pacific Monday because Pacific is BEHIND UTC; see
 * weekLabel in hpw-board.js for the one-directional argument. */
export function weekLabel(unixSec) {
  if (!unixSec) return "";
  const d = new Date(Number(unixSec) * 1000);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
  });
}

/* The span a week covers. `+ 6 days` rather than `+ WEEK` — still Sunday
 * whichever DST offset is in force; the hpw-board.js reasoning. */
export function weekSpan(ws) {
  const end = Number(ws) + 6 * 86400;
  const opts = { month: "short", day: "numeric", timeZone: "UTC" };
  const a = new Date(Number(ws) * 1000).toLocaleDateString("en-US", opts);
  const b = new Date(end * 1000).toLocaleDateString("en-US", opts);
  const year = new Date(end * 1000).toLocaleDateString("en-US", { year: "numeric", timeZone: "UTC" });
  return `${a} to ${b}, ${year}`;
}

const fmt = (n) => Number(n || 0).toLocaleString("en-US");

/* A song's credit line, "Artist · Album" (Reed, 2026-11-22), the album
 * alone when the feed names no artist, and the artist alone when the album
 * repeats it (a single released under the artist's own name). Each half is a
 * quiet link (the Top Episode line's): the artist to /artist when the feed
 * names its publisher, the album to /show by the credited feed. */
function songCreditHtml(r) {
  const artist = (r.p_author || "").trim();
  const album = (r.p_title || "").trim();
  const link = (text, href) => href ? `<a href="${esc(href)}">${esc(text)}</a>` : esc(text);
  const a = artist ? link(artist, publisherPageHref(r.p_publisher)) : "";
  const b = album ? link(album, showPageHref(r.feed_guid)) : "";
  const line = !a ? b : !b || album.toLowerCase() === artist.toLowerCase() ? a : `${a} · ${b}`;
  return line ? `<span class="cb-sub cb-drove">${line}</span>` : "";
}

/* Title + href per kind. The linking rules are show-link.js's, restated only
 * in WHICH function each kind calls; the title checks are the callers' duty
 * there and are made here. */
function subject(kind, r) {
  const title = (r.title || "").trim();
  if (kind === "episodes" || kind === "songs") {
    return {
      title: title || (kind === "songs" ? "Untitled track" : "Untitled episode"),
      href: episodePageHref(r.guid, title),
      sub: (r.p_title || "").trim() || null,
      glyph: kind === "songs" ? "🎵" : "🎙",
    };
  }
  if (kind === "artists") {
    return { title: title || "Unknown artist", href: title ? publisherPageHref(r.guid) : null, sub: null, glyph: "🎤" };
  }
  // shows / albums. The sub-line is the author credit, suppressed when it
  // repeats the title — the creditLine rule's mechanical half.
  const author = (r.author || "").trim();
  const rep = author && author.replace(/^the\s+/i, "").toLowerCase() === title.replace(/^the\s+/i, "").toLowerCase();
  return {
    title: title || (kind === "albums" ? "Untitled album" : "Untitled show"),
    href: title ? showPageHref(r.guid) : null,
    sub: author && !rep ? author : null,
    glyph: kind === "albums" ? "🎵" : "🎙",
  };
}

/* Square artwork, not the members' round face: these rows are shows and
 * episodes, whose art is square by specification. Promoted to https, then held
 * to http(s) — third-party feed content, the hpw face's own discipline. No
 * error wiring: the page ships no facts-side JS, and a dead URL here costs one
 * thumbnail, the same trade the hpw faces make. */
function art(r, glyph) {
  const src = [r.image, r.artwork, r.p_image].map(httpsUrl).find((u) => u && isSafeUrl(u)) || null;
  return src
    ? `<img class="cb-art" src="${esc(src)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
    : `<span class="cb-art cb-art--none" aria-hidden="true">${glyph}</span>`;
}

function who(kind, r, subline, extra = "") {
  const s = subject(kind, r);
  const name = s.href
    ? `<a class="cb-name" href="${esc(s.href)}">${esc(s.title)}</a>`
    : `<span class="cb-name">${esc(s.title)}</span>`;
  const sub = subline !== undefined ? subline : (s.sub ? `<span class="cb-sub">${esc(s.sub)}</span>` : "");
  return { html: `<span class="cb-who">${name}${sub}${extra}</span>`, glyph: s.glyph };
}

/* ⚠️ THE EPISODE THAT DROVE A SHOW'S WEEK (Reed's ask, 2026-11-21): under each
 * show on the weekly Podcasts board, the one episode with the most boosters
 * that week (then sats, then boosts: the chart's own tiebreak order), from
 * `top_ep_guid` / `top_ep_title` on the row (week-charts.js). A show boosted
 * only at the show level has none, and the line is simply absent. It
 * replaces the host credit rather than adding a line, so the share card,
 * whose rows are measured to the pixel against the 720x900 frame, carries it
 * too (2026-12-05). */
function droveHtml(r, label = "Top Episode") {
  const title = (r.top_ep_title || "").trim();
  if (!r.top_ep_guid || !title) return "";
  return `<span class="cb-sub cb-drove">${esc(label)}: ` +
    `<a href="${esc(episodePageHref(r.top_ep_guid, title))}">${esc(title)}</a></span>`;
}

/* A figure rounded for the row's figure line: whole under 1,000, two
 * significant figures under ten of a unit ("1.2k", "9.9k"), whole units
 * above ("15k", "123k", "12M"). Reed, 2026-11-29: tight, not to the sat. */
export function tightFigure(n) {
  n = Math.max(0, Math.round(Number(n) || 0));
  if (n < 1000) return String(n);
  const [div, unit] = n < 999500 ? [1e3, "k"] : [1e6, "M"];
  const v = n / div;
  return (v < 9.95 ? v.toFixed(1).replace(/\.0$/, "") : String(Math.round(v))) + unit;
}
const FIG_NOUN = { sats: ["sat", "sats"], boosts: ["boost", "boosts"], boosters: ["booster", "boosters"] };
function figuresHtml(r) {
  const figs = [["sats", r.total_sats], ["boosts", r.boost_count], ["boosters", r.booster_count]];
  return `<span class="cb-figs">` + figs.map(([k, v]) => {
    const noun = FIG_NOUN[k][Number(v) === 1 ? 0 : 1];
    return `<span class="cb-fign" title="${esc(fmt(v))} ${noun}">${FIGURE_ICONS[k]}${esc(tightFigure(v))}<span class="cb-sr"> ${noun}</span></span>`;
  }).join("") + `</span>`;
}

/* ⚠️ BILLBOARD'S THREE COLUMNS (Reed's ask, 2026-12-03, a mockup on branch
 * billboard-columns): last week's place, the peak place, and weeks on the
 * chart, from `lw` / `peak` / `wks` / `debut` on the row
 * (week-charts.js#chartHistory, through the week shown). A subject that was
 * not on last week's chart reads "New" on its first week ever and
 * "Re-entry" after that, Billboard's two labels. On a wide board these are
 * columns under the head's labels. On a narrow board (phones) chart-board.css
 * shows last week as the chart apps' movement marker under the position
 * (moveHtml: ▲6, ▼2, –, New, Back) and folds peak and weeks into one short
 * line under the title, where `data-l` / `data-u` supply the words the
 * column head supplies above. A row the history did not reach prints
 * dashes rather than guessing.
 *
 * "Back" is Billboard's re-entry (Reed, 2026-12-03: "re-entry" was not
 * obvious): on the chart before, off it last week, on it again now. */
function billboardHtml(r) {
  const has = Number.isFinite(Number(r.wks)) && Number(r.wks) > 0;
  const cell = (cls, text, title, attrs = "") =>
    `<span class="cb-bb-c ${cls}" title="${esc(title)}"${attrs}>${esc(text)}</span>`;
  let lw;
  if (!has) lw = cell("cb-bb-lw", "–", "Last week's position");
  else if (r.debut) lw = cell("cb-bb-lw cb-bb-new", "New", "New this week: first week on the chart");
  else if (r.lw == null) lw = cell("cb-bb-lw cb-bb-re", "Back", "Back on the chart: off it last week, on it before");
  else lw = cell("cb-bb-lw", String(r.lw), "Last week's position", ` data-l="Last week"`);
  const peak = has ? cell("cb-bb-peak", String(r.peak), "Peak position", ` data-l="Peak"`)
    : cell("cb-bb-peak", "–", "Peak position");
  const wks = has
    ? cell("cb-bb-wks", String(r.wks), "Weeks on the chart", ` data-u="${Number(r.wks) === 1 ? "week" : "weeks"}"`)
    : cell("cb-bb-wks", "–", "Weeks on the chart");
  return `<span class="cb-bb">${lw}${peak}${wks}</span>`;
}

/* Last week as a movement marker, for the narrow board's position column
 * (hidden on a wide board, where the Last Week column says it). Up is the
 * accent, down and unchanged are muted. Nothing when the history is absent. */
function moveHtml(r) {
  if (!(Number(r.wks) > 0)) return "";
  const m = (cls, text, title) => `<span class="cb-move ${cls}" title="${esc(title)}">${esc(text)}</span>`;
  if (r.debut) return m("cb-move--new", "New", "New this week: first week on the chart");
  if (r.lw == null) return m("cb-move--back", "Back", "Back on the chart: off it last week, on it before");
  const d = Number(r.lw) - Number(r.rank);
  if (d > 0) return m("cb-move--up", `▲${d}`, `Up ${d} from #${r.lw} last week`);
  if (d < 0) return m("cb-move--down", `▼${-d}`, `Down ${-d} from #${r.lw} last week`);
  return m("cb-move--same", "–", `Same as last week, #${r.lw}`);
}

/* One weekly-chart row. The position is the SERVER's rank and tie flag — a
 * tuple standing the renderer must never renumber (docs/feeds.md, the Charts
 * section) — and the triplet is the row's standing in each component, in the
 * column head's order: sats / boosts / boosters, the chart formula's own
 * (Reed's call, 2026-10-29: one order for the three figures site-wide). */
export function weekRowHtml(kind, r, { figures = false, billboard = false } = {}) {
  /* A podcast's board row names the show and its top episode, no host credit
   * (Reed, 2026-11-21); an artist's names its top song the same way
   * (2026-11-22), from attachTopSongs. The share card is the page's row since
   * 2026-12-05 (Reed: a share card should look like a screenshot). */
  const w = kind === "shows" ? who(kind, r, "", droveHtml(r))
    : kind === "artists" ? who(kind, r, "", droveHtml(r, "Top Song"))
    : kind === "songs" ? who(kind, r, songCreditHtml(r))
    : who(kind, r);
  /* `#2`, or `T#9` when the component place is shared — the detail tiles'
   * chip form (feed-rank.js), and the site's own line: a bare numeral belongs
   * to a position in the visible list, where these are standings in three
   * orderings that are NOT on screen, so each wears the #. The left column's
   * bare position keeps the feed-card form for exactly the same reason. */
  const c = (rank, peers) => `${Number(peers) > 1 ? "T" : ""}#${rank}`;
  const ranks = `<span class="cb-ranks" title="Rank in sats / boosts / boosters">` +
      `${esc(c(r.r_sats, r.peers_sats))}/${esc(c(r.r_boosts, r.peers_boosts))}/${esc(c(r.r_boosters, r.peers_boosters))}` +
    `</span>`;
  const bb = billboard;
  return `<li class="cb-row${bb ? " cb-row--bb" : ""}">` +
    `<span class="cb-pos">${esc(rankLabel(r.rank, r.tied))}${bb ? moveHtml(r) : ""}</span>` +
    art(r, w.glyph) +
    w.html +
    (figures ? `<span class="cb-stand">${ranks}${figuresHtml(r)}</span>` : ranks) +
    (bb ? billboardHtml(r) : "") +
    `</li>`;
}

/* The most recent #1 week under a weeks-at-#1 row: the Proof of #40HPW
 * board's discovery idiom, one board over. `weekHref(dateString)` makes it a
 * LINK (the /charts page, where every week has a URL); omitted, it is the
 * picker's jump BUTTON (`data-hpw-goweek`, the tab's delegate), which shows
 * that week on the Top 10 board beside it — hpw-board.js's exact rule. */
function lastWeek(cls, r, weekHref) {
  const date = weekDateString(r.last_week_start);
  const label = `Last: ${esc(weekLabel(r.last_week_start))}`;
  return weekHref
    ? `<a class="${cls} hpw-week-jump" href="${esc(weekHref(date))}" title="Show the whole board for this week">${label}</a>`
    : `<button type="button" class="${cls} hpw-week-jump" data-hpw-goweek="${esc(date)}" title="Show the whole board for this week">${label}</button>`;
}

/* One weeks-at-#1 row. The sub-line is the most recent #1 week (see lastWeek).
 * Ranks are competitionRanks over the weeks figure, computed by the caller so
 * a board is ranked once, not per row. */
export function onesRowHtml(kind, r, rk, { weekHref = null } = {}) {
  const sub = lastWeek("cb-sub", r, weekHref);
  const w = who(kind, r, sub);
  return `<li class="cb-row">` +
    `<span class="cb-pos">${esc(rankLabel(rk.rank, rk.tied))}</span>` +
    art(r, w.glyph) +
    w.html +
    `<span class="cb-fig">${esc(fmt(r.weeks))}<span class="cb-unit"> wk${Number(r.weeks) === 1 ? "" : "s"}</span></span>` +
    `</li>`;
}

/* `title` is escaped text; `titleHtml` is markup and overrides it — only the
 * tab's weekly board passes the second, and only because its title IS the
 * week picker (hpw-board.js's rule). `card` marks the list for the
 * collector's clip guard (`data-card-list`); only a card frame passes it. */
export function boardHtml({ title, titleHtml, sub, rows, empty, board, colhead = false, card = false, colheadLabel = "sats/boosts/boosters", list = "cb-list", billboard = false }) {
  const body = rows.length
    ? `<ol class="${esc(list)}"${card ? " data-card-list" : ""}>${rows.join("")}</ol>`
    : `<p class="cb-empty">${esc(empty)}</p>`;
  /* "rank in" is what stops the triplet reading as counts (`8/8/7` lies
   * without it); the ⓘ is the feed note's own explainer link, same target,
   * same new-tab call — a reader mid-browse gets the formula beside the
   * board, not over it. */
  const info = `<a class="cb-colhead-info" href="/about#charts" target="_blank" rel="noopener"` +
    ` title="How the OnlyBoosts Charts work" aria-label="How the OnlyBoosts Charts work">ⓘ</a>`;
  /* With Billboard's columns the head is a row of its own: the triplet's
   * label ends over the triplet, and the three labels sit over their columns
   * (the same fixed widths as the cells, so they line up by construction). */
  const head = billboard
    ? `<div class="cb-colhead cb-colhead--bb"><span class="cb-colhead-ranks">rank in ${esc(colheadLabel)} ${info}</span>` +
      `<span class="cb-bb cb-bb-head" aria-hidden="true"><span class="cb-bb-c">last week</span>` +
      `<span class="cb-bb-c">peak</span><span class="cb-bb-c">weeks on chart</span></span></div>`
    : `<div class="cb-colhead">rank in ${esc(colheadLabel)} ${info}</div>`;
  return `<section class="cb-board${billboard ? " cb-board--bb" : ""}"${board ? ` data-cb-board="${esc(board)}"` : ""}>` +
    `<h3 class="cb-head">${titleHtml || esc(title)}<small>${esc(sub)}</small></h3>` +
    (colhead && rows.length ? head : "") +
    body +
    `</section>`;
}

/* sectionHtml — one content category's h2 over its pair of boards — was the
 * /charts page's and went with it (2026-09-04); the homepage block builds its
 * pair from boardHtml directly. */

/* One member's weeks-at-#1 row, wearing the .hpw-* classes outright — a
 * member row here and on the tab must be one grammar, and this board differs
 * from a tab row only in its figure (weeks, not hours). */
export function memberOnesRowHtml(m, rk, { weekHref = null } = {}) {
  const href = boosterPageHref(m.npub, m.pk);
  const name = m.name || (m.npub ? m.npub.slice(0, 12) + "…" : (m.pk || "").slice(0, 12) + "…");
  const upgraded = httpsUrl(m.pic);
  const pic = upgraded && isSafeUrl(upgraded) ? upgraded : null;
  const face = pic
    ? `<img class="hpw-face" src="${esc(pic)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
    : `<span class="hpw-face hpw-face--none" aria-hidden="true">${esc(initials(m.name, m.pk))}</span>`;
  const whoM = href
    ? `<a class="hpw-name" href="${esc(href)}">${esc(name)}</a>`
    : `<span class="hpw-name">${esc(name)}</span>`;
  const week = lastWeek("hpw-week", m, weekHref);
  return `<li class="hpw-row">` +
    `<span class="hpw-pos">${esc(rankLabel(rk.rank, rk.tied))}</span>` +
    face +
    `<span class="hpw-who">${whoM}${week}</span>` +
    `<span class="hpw-hours">${esc(String(m.weeks))}<span class="hpw-unit"> wk${Number(m.weeks) === 1 ? "" : "s"}</span></span>` +
    `</li>`;
}

/* The members' Weeks at #1 board on its own: the page's right-hand board,
 * the Members tab's second stacked board (charts-block.js / members-board.js)
 * and the members-weeks-at-1 card are all this. `.hpw-*` rows inside a
 * `.cb-board` shell, the page's own arrangement. */
export function memberOnesBoardHtml(ones, { weekHref = null, titleHtml = null, card = false } = {}) {
  const ranks = competitionRanks(ones, (r) => Number(r.weeks));
  const body = ones.length
    ? `<ol class="hpw-list"${card ? " data-card-list" : ""}>${ones.map((m, i) => memberOnesRowHtml(m, ranks[i], { weekHref })).join("")}</ol>`
    : `<p class="cb-empty">${esc(COPY.emptyOnes)}</p>`;
  return `<section class="cb-board" data-cb-board="members-ones">` +
    `<h3 class="cb-head">${titleHtml || "Weeks at #1"}<small>${esc(COPY.sections.members.onesSub)}</small></h3>` +
    body +
    `</section>`;
}

/* One booster on a year board (/charts/<year>, 2026-11-21): the member row's
 * face and name, and the members chart's own triplet, rank in sats / boosts /
 * shows (the Members wall's sort=chart rule), in the weekly rows' place. */
export function memberChartRowHtml(m) {
  const { face, whoM } = memberFaceName(m);
  const c = (rank, peers) => `${Number(peers) > 1 ? "T" : ""}#${rank}`;
  return `<li class="hpw-row">` +
    `<span class="hpw-pos">${esc(rankLabel(m.rank, m.tied))}</span>` +
    face +
    `<span class="hpw-who">${whoM}<span class="cb-sub">${fmt(m.sats)} sats · ${fmt(m.boosts)} boosts · ${fmt(m.shows)} shows</span></span>` +
    `<span class="cb-ranks" title="Rank in sats / boosts / shows">` +
      `${esc(c(m.r_sats, m.peers_sats))}/${esc(c(m.r_boosts, m.peers_boosts))}/${esc(c(m.r_shows, m.peers_shows))}` +
    `</span>` +
    `</li>`;
}

/* A member's face and linked name, the member rows' own: the year page's
 * #40HPW finisher rows use it too. */
export function memberFaceName(m) {
  const href = boosterPageHref(m.npub, m.pk);
  const name = m.dname || m.name || (m.npub ? m.npub.slice(0, 12) + "…" : (m.pk || "").slice(0, 12) + "…");
  const upgraded = httpsUrl(m.pic);
  const pic = upgraded && isSafeUrl(upgraded) ? upgraded : null;
  const face = pic
    ? `<img class="hpw-face" src="${esc(pic)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
    : `<span class="hpw-face hpw-face--none" aria-hidden="true">${esc(initials(m.name, m.pk))}</span>`;
  const whoM = href
    ? `<a class="hpw-name" href="${esc(href)}">${esc(name)}</a>`
    : `<span class="hpw-name">${esc(name)}</span>`;
  return { face, whoM };
}

/* memberSectionHtml — the page's Members pair — went with the page too; the
 * tab paints the weekly 40 HPW board itself and stacks memberOnesBoardHtml
 * behind Proof of #40HPW. */

/* The words, in one place. Every string is user-visible board copy. The
 * qualifier rides the lead sentence and the og:description; the boards
 * themselves say what each figure is at the point of the number, the
 * vocabulary rule's short-label form.
 *
 * ⚠️ SHOWS, ARTISTS, SONGS AND MEMBERS ARE ON THE PAGE. Reed cut the
 * episode-level charts on 2026-08-31 as too sparse, and brought Songs back on
 * 2026-11-21 for the OnlyBoosts podcast, which counts down the week's Top 10
 * songs. Episodes and Albums stay off; week-charts.js still serves all five. */
export const COPY = {
  eyebrow: "OnlyBoosts Charts",
  sections: {
    shows: { heading: "Podcasts", onesSub: "Most weeks finishing #1 on the weekly Podcasts chart. Completed weeks only." },
    artists: { heading: "Artists", onesSub: "Most weeks finishing #1 on the weekly Artists chart. Completed weeks only." },
    songs: { heading: "Songs", onesSub: "Most weeks finishing #1 on the weekly Songs chart. Completed weeks only." },
    members: { heading: "Members", onesSub: "Most weeks finishing #1 on the weekly 40 HPW board. Completed weeks only." },
  },
  emptyLive: "No Nostr boosts yet this week.",
  emptyPast: "No Nostr boosts that week.",
  emptyOnes: "No completed weeks yet.",
};

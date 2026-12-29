// GET /search?q= — THE FULL RESULTS PAGE behind the nav bar's search.
//
// Reed's call, 2026-10-17: Enter on the search field is a page of every hit,
// not a jump to the first row. And on 2026-10-18: a LIST, not rails of tiles.
//
// ⚠️ A RESULT IS A ROW, NOT A CHART CARD, SINCE 2026-12-11 (Reed, after the
// Podcast Index list shipped beside the cards: "this is actually a lot
// cleaner"). A search is for finding the thing, so a hit is
// assets/js/result-row.js's row (artwork, name, one line, Follow or Favorite,
// Boost) and wears no rank, no figures and no link to the whole chart; a rank
// like "T35" means nothing out of the chart it came from. Each group is a
// drawer, open, so a reader after a show can fold the episodes away. Until
// that date every hit was the charts page's own card with its chart rank.
//
//   shows and albums      the podcasts endpoint's q= path
//   episodes and songs    the episodes endpoint's q= path
//   artists               the publishers endpoint's q= path
//   members               /api/v1/members?q=
//
// ⚠️ ALL, PODCASTS OR MUSIC IS THE URL'S (`?in=`, Reed 2026-12-22; All, the
// default, elided, so "See all results" in the nav is the page it always
// was). Podcasts asks Shows and Episodes, Music asks Songs, Albums and Artists
// (the medium split, `not_medium=music` and `medium=music`), and All asks both
// and Members, who belong to neither side. The view reaches the two deeper
// searches too: Podcasts asks Podcast Index's keyword lane alone and keeps its
// feeds that are not music, Music keeps only its music, and Music Index is
// never asked under Podcasts. A switch is a new page load, as a re-sort is.
//
// ⚠️ EVERY GROUP NAMES ITS SOURCE (Reed, 2026-12-22): three indexes answer on
// this page, so a heading is "OnlyBoosts Index" over "Songs", and Podcast
// Index's and Music Index's groups say theirs the same way.
//
// ⚠️ THE PAGE IS STILL search.html. This fetches the static shell through
// env.ASSETS, fills the one marker pair, puts the query back into the nav's
// field and the <title>, and serves it. noindex: a hit has its own address.
// assets/js/search-page.js attaches the verbs.
//
// ⚠️ THE SORT IS THE URL'S (`?sort=`, Reed's ask 2026-12-06; the default,
// chart rank, is elided). One control for the page, from
// assets/js/search-sort.js: every group is asked for the same ordering under
// its endpoint's own name for it. The order is the chart's; the number is not
// shown. Members keep their order.
//
// What it costs: under All, five ranked queries (each the endpoint's own q=
// path, each capped at EACH rows) and one member search; under Podcasts two,
// under Music three; cached 60s. No query runs nothing. Podcast Index is asked
// only on `&pi=1`, Music Index only on `&mi=1` (below).
import { readParams as podcastParams, globalPodcasts } from "./api/v1/podcasts.js";
import { readParams as episodeParams, globalEpisodes } from "./api/v1/episodes.js";
import { readParams as publisherParams, globalPublishers } from "./api/v1/publishers.js";
import { onRequestGet as membersGet } from "./api/v1/members.js";
import { showRowHtml, episodeRowHtml, artistRowHtml, memberRowHtml } from "../assets/js/result-row.js";
import { headOf, assetGet } from "./_shared/head.js";
import { searchSortOf, endpointSort, DEFAULT_SEARCH_SORT, SEARCH_VIEWS, searchViewOf, searchHref, DEFAULT_SEARCH_VIEW } from "../assets/js/search-sort.js";
import { PAGE_HEADERS, withPageHeaders } from "./_shared/page-headers.js";
import { piCreds, piHeaders, piGet, showFromPi, excludedGuids, piShowsByGuid } from "./_shared/podcast-index.js";
import { searchMusicIndex } from "./_shared/music-index.js";

export const EACH = 50;
export const MAX_Q = 120;
const OPEN = "<!--OB:SEARCH-->";
const CLOSE = "<!--/OB:SEARCH-->";

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* One group: a drawer, open, its summary the heading and the count. The
   show pages' drawer (.ep-drawer, show-page.css), so the caret, the Show/Hide
   hint and the fold are the ones a reader has met on /show. The index it came
   from sits over the heading in small capitals (Reed, 2026-12-22), on a line
   of its own so "OnlyBoosts Index" does not push "Episodes" onto two lines on
   a phone. */
export const OB_INDEX = "OnlyBoosts Index";
function group(id, label, count, rows, source = OB_INDEX) {
  if (!count) return "";
  return `<section class="search-group" id="${id}">
    <details class="ep-drawer cs-drawer search-drawer" open>
      <summary><span class="search-label"><span class="search-src">${esc(source)}</span> ${esc(label)} <small class="search-count">${count}</small></span><span class="drawer-hint" aria-hidden="true"></span></summary>
      <ul class="ep-list cs-list">${rows}</ul>
    </details>
  </section>`;
}

/* A pasted key (an npub, a `nostr:npub…`, a 64-hex pubkey) is a member
   lookup, not a search (Reed's ask, 2026-10-22): the FTS tables cannot
   match one, so only the member endpoint is asked, and a miss says what it
   means rather than "Nothing matched". Mirrors pubkeyQuery in nav-search.js. */
const NPUB = /^npub1[02-9ac-hj-np-z]{58}$/i;
const HEX64 = /^[0-9a-f]{64}$/i;
export function pubkeyQuery(q) {
  const s = String(q || "").trim().replace(/^nostr:/i, "");
  return NPUB.test(s) || HEX64.test(s) ? s : null;
}

/* The lead under the heading: how many of OUR hits, and in what order when
   it is not the default. It names the index, because Podcast Index's and
   Music Index's rows below are not in the count. */
const ORDER = { sats: "most sats first", boosts: "most boosts first", boosters: "most boosters first", latest: "most recently boosted first" };
const NONE = {
  all: "Nothing in the OnlyBoosts Index matched. Try fewer or different words; the search matches titles, artist names and member names.",
  podcasts: "No show or episode in the OnlyBoosts Index matched. Try fewer or different words.",
  music: "No song, album or artist in the OnlyBoosts Index matched. Try fewer or different words.",
};
function leadHtml(total, sort, view) {
  if (!total) return NONE[view] || NONE.all;
  const n = `${total} result${total === 1 ? "" : "s"} in the ${OB_INDEX}`;
  return ORDER[sort] ? `${n}, ${ORDER[sort]}.` : `${n}.`;
}

/* All, Podcasts, Music: links, so a reader without search-page.js switches
   too, in the charts page's segment style (.pcast-range). `asked` carries the
   deeper searches the reader already asked for, so a switch keeps them. */
function viewsHtml(q, sort, view, asked) {
  const links = SEARCH_VIEWS.map(([k, label]) => {
    const on = k === view;
    return `<a class="pcast-range-btn${on ? " is-active" : ""}" href="${esc(searchHref(q, sort, k) + asked)}"${on ? ' aria-current="page"' : ""}>${esc(label)}</a>`;
  }).join("");
  return `<nav class="pcast-range search-in" aria-label="Search in">${links}</nav>`;
}

/* /api/v1/podcasts' record → the row's show. */
const showOf = (r) => ({ guid: r.guid, title: r.title, img: r.img, art2: r.art2, feed: r.feed, medium: r.medium, author: r.author });

/**
 * The whole results block. Every argument is the records its endpoint
 * answers (`shows`/`albums` from /api/v1/podcasts?q=, `episodes`/`songs` from
 * /api/v1/episodes?q=, `artists` from /api/v1/publishers?q=, `members` from
 * /api/v1/members?q=).
 */
export function resultsHtml(q, { shows = [], albums = [], episodes = [], songs = [], artists = [], members = [] }, { sort: askedSort, view: askedView, asked = "", ext = {} } = {}) {
  const sort = searchSortOf(askedSort);
  const view = searchViewOf(askedView);
  const key = pubkeyQuery(q);
  if (key) {
    const short = key.length > 20 ? key.slice(0, 12) + "…" + key.slice(-6) : key;
    const lead = members.length
      ? `This account is in the index. A member here is any account with at least one boost published to Nostr; the page linked below carries every boost indexed under it.`
      : `<strong>${esc(short)}</strong> is not in the index: no boost published to Nostr under this account has been indexed yet. A member here is any account with at least one indexed boost, so the account may exist on Nostr and still have no page.`;
    return `<h1>Results for <q>${esc(short)}</q></h1><p class="search-lead">${lead}</p>` +
      group("members", "Members", members.length, members.map(memberRowHtml).join(""));
  }
  /* ⚠️ THE ORDER IS TOP DOWN, REED'S (2026-12-28): Artists, then Shows and
     Albums, then Episodes and Songs, then Members last. A single is a song, so
     it is not an album here (the Albums group is the Albums chart's corpus,
     _shared/singles.js). Each outside index's group sits under ours of the
     same kind (Reed, 2026-12-27): Podcast Index's Shows under Shows, its
     Albums under Albums, Music Index's Songs under Songs. A thing in two
     indexes shows in both; it is not deduplicated (Reed, the same day:
     people would think it is missing from the other index). `ext` carries
     those sections, rendered by the Function or loaded in place. */
  const groups = [
    group("artists", "Artists", artists.length, artists.map(artistRowHtml).join("")),
    group("shows", "Shows", shows.length, shows.map((r) => showRowHtml(showOf(r))).join("")),
    ext.piShows || "",
    group("albums", "Albums", albums.length, albums.map((r) => showRowHtml(showOf(r))).join("")),
    ext.piAlbums || "",
    group("episodes", "Episodes", episodes.length, episodes.map(episodeRowHtml).join("")),
    group("songs", "Songs", songs.length, songs.map(episodeRowHtml).join("")),
    ext.mi || "",
    group("members", "Members", members.length, members.map(memberRowHtml).join("")),
  ];
  const total = shows.length + albums.length + episodes.length + songs.length + artists.length + members.length;
  const head = `<h1>Results for <q>${esc(q)}</q></h1>
    <div class="search-bar">${viewsHtml(q, sort, view, asked)}` +
    (total ? `<div class="search-sort" data-search-sort="${esc(sort)}"></div>` : "") + `</div>` +
    /* No count line over the results (Reed, 2026-12-29: "just let the results
       be the results"); each group carries its own count and the sort menu
       its order. The line stays only where there is nothing else to read. */
    (total ? "" : `
    <p class="search-lead">${leadHtml(total, sort, view)}</p>`);
  return head + groups.join("");
}

async function findMembers(env, request, q) {
  try {
    const u = new URL("/api/v1/members", request.url);
    u.searchParams.set("q", q);
    u.searchParams.set("limit", String(EACH));
    const r = await membersGet({ request: new Request(u, { headers: request.headers }), env });
    if (!r.ok) return [];
    const j = await r.json();
    return Array.isArray(j.members) ? j.members : [];
  } catch (e) {
    console.warn("[search] members", e?.message);
    return [];
  }
}

/* The three ranked endpoints' own q= paths, in process: the same params the
   charts page's feeds send (chart rank, all time), so a hit's figures and
   standing are the feed's. Each group fails alone to an empty list. */
const quiet = (what, p) => p.catch((e) => { console.warn(`[search] ${what}`, e?.message); return []; });

function podcastsQ(env, q, side, sort) {
  const u = new URL(`https://ob.invalid/api/v1/podcasts?${side}&sort=${endpointSort("shows", sort)}&range=all&limit=${EACH}`);
  u.searchParams.set("q", q);
  const p = podcastParams(u);
  if (p.error) return Promise.resolve([]);
  return globalPodcasts(env, p).then((r) => r.podcasts || []);
}
function episodesQ(env, q, side, sort) {
  // No include=boosts since 2026-12-11: a result row carries no boost notes.
  const u = new URL(`https://ob.invalid/api/v1/episodes?${side}&sort=${endpointSort("episodes", sort)}&range=all&limit=${EACH}`);
  u.searchParams.set("q", q);
  const p = episodeParams(u);
  if (p.error) return Promise.resolve([]);
  return globalEpisodes(env, p).then((r) => r.episodes || []);
}
function publishersQ(env, q, sort) {
  const u = new URL(`https://ob.invalid/api/v1/publishers?sort=${endpointSort("artists", sort)}&range=all&limit=${EACH}`);
  u.searchParams.set("q", q);
  const p = publisherParams(u);
  if (p.error) return Promise.resolve([]);
  return globalPublishers(env, p).then((r) => r.publishers || []);
}

// `view` asks one side of the medium split, or both and the members (All).
export async function searchEverything(env, request, q, sort = DEFAULT_SEARCH_SORT, view = DEFAULT_SEARCH_VIEW) {
  const key = pubkeyQuery(q);
  if (key) return { shows: [], albums: [], episodes: [], songs: [], artists: [], members: await findMembers(env, request, key) };
  const v = searchViewOf(view);
  const pod = v !== "music";
  const mus = v !== "podcasts";
  const none = Promise.resolve([]);
  const [shows, albums, episodes, songs, artists, members] = await Promise.all([
    pod ? quiet("shows", podcastsQ(env, q, "not_medium=music", sort)) : none,
    mus ? quiet("albums", podcastsQ(env, q, "medium=music", sort)) : none,
    pod ? quiet("episodes", episodesQ(env, q, "not_medium=music", sort)) : none,
    mus ? quiet("songs", episodesQ(env, q, "medium=music", sort)) : none,
    mus ? quiet("artists", publishersQ(env, q, sort)) : none,
    v === "all" ? findMembers(env, request, q) : none,
  ]);
  return { shows, albums, episodes, songs, artists, members };
}

/* ── Search All of Podcast Index ──────────────────────────────────────────────
 *
 * Reed's call, 2026-12-11: the search is ours by default (fast, and every hit
 * carries its figures), and Podcast Index is the fallback a reader asks for,
 * by a link under the results, when what they want has never been boosted.
 * Never the default: Podcast Index's keyword search is weaker than ours and
 * slower, and it is asked only when the reader says so (`&pi=1`).
 *
 * TWO LANES, as Boost Me Bitch runs them (docs/feeds.md there):
 * `/search/byterm` is Podcast Index's ranked answer and has no medium
 * parameter, so `/search/music/byterm` runs beside it and its albums are added
 * after byterm's rows. Both answer FEEDS only. Podcast Index has no keyword
 * search for single episodes, and the section says so.
 *
 * A row links /show/<podcast-guid>, the page Podcast Index fills when the show
 * has no boost, so a row with no podcast guid has nowhere to go and is left
 * out, as is a feed Podcast Index marks dead. The links are rel="nofollow":
 * the pages behind them are noindex until boosted (functions/show/[guid].js).
 */
const PI_EACH = 40;
// Music Index's songs on this page (the API lane takes its own limit).
export const MI_EACH = 40;
const PI_MUSIC_EACH = 20;

// `musicOnly` asks the music lane alone: the Android app's album search
// (/api/v1/search?type=podcast-index&medium=music, Reed 2026-12-18). The
// default asks both lanes as before. `side` is this page's view (2026-12-22):
// "podcasts" asks byterm alone and keeps the feeds that are not music (byterm
// answers albums too: 37 of "longy"'s 40 rows were music, measured on
// production 2026-12-22); "music" asks both lanes and keeps only the music,
// so a Music page lists every album All would.
export async function searchPodcastIndex(env, q, { musicOnly = false, side = DEFAULT_SEARCH_VIEW } = {}) {
  const creds = piCreds(env);
  if (!creds) return { ok: false, rows: [] };
  const headers = await piHeaders(creds.key, creds.secret, "OnlyBoosts-Search/1.0");
  const opts = { timeoutMs: 4000, cacheTtl: 3600, maxBytes: 2 * 1024 * 1024 };
  const enc = encodeURIComponent(q);
  const [term, music] = await Promise.all([
    musicOnly ? null : piGet(`/search/byterm?q=${enc}&max=${PI_EACH}`, headers, opts),
    side === "podcasts" && !musicOnly ? null : piGet(`/search/music/byterm?q=${enc}&max=${PI_MUSIC_EACH}`, headers, opts),
  ]);
  if (!term && !music) return { ok: false, rows: [] };
  const rows = [];
  // An excluded show is off every surface, this list included.
  const seen = new Set(await excludedGuids(env));
  const take = (feeds, musicLane) => {
    for (const f of Array.isArray(feeds) ? feeds : []) {
      if (!f || Number(f.dead) === 1) continue;
      const g = typeof f.podcastGuid === "string" ? f.podcastGuid.trim() : "";
      if (!g || seen.has(g)) continue;
      const row = showFromPi(f, g);
      if (!row) continue;
      const medium = musicLane ? "music" : row.medium;
      // The medium split, as everywhere: music is music, anything else (null
      // included) is the podcast side. Checked before `seen`, so a feed byterm
      // left unlabelled can still come in through the music lane.
      if (side === "podcasts" && medium === "music") continue;
      if (side === "music" && medium !== "music") continue;
      seen.add(g);
      rows.push({ ...row, medium });
    }
  };
  take(term?.feeds, false);
  take(music?.feeds, true);
  // ⚠️ WHETHER A ROW TAKES BOOSTS. A search record does not say (measured on
  // preview, 2026-12-11: every row came back without `value`, and byterm's
  // `val=any` did not narrow the answer), so the rows are named once more
  // through the batch lookup, whose `valueBlock` does: a string or null, per
  // Boost Me Bitch's measurement. Batches of 25, cached a day per show, so a
  // repeat search asks nothing. A row the batch does not answer keeps
  // `has_value` null and its Boost button, which finds out on click.
  const unknown = rows.filter((r) => typeof r.has_value !== "boolean").map((r) => r.podcast_guid);
  if (unknown.length) {
    const named = await piShowsByGuid(env, unknown, { ua: "OnlyBoosts-Search/1.0", maxSingles: 0, timeoutMs: 3000 });
    for (const r of rows) {
      const n = named.get(r.podcast_guid);
      if (typeof r.has_value !== "boolean" && typeof n?.has_value === "boolean") r.has_value = n.has_value;
    }
  }
  return { ok: true, rows };
}

// `also` keeps the other deeper search asked ("&mi=1" on the Podcast Index
// link, "&pi=1" on Music Index's), so following one never drops the other;
// `view` keeps All, Podcasts or Music.
function piHref(q, sort, param = "pi", id = "podcast-index", also = "", view) {
  return `${searchHref(q, sort, view)}${also}&${param}=1#${id}`;
}

/* The deeper search, offered as one button under our results (Reed,
   2026-12-11: no paragraph beside it, which read as an error message; it is
   a way to dig further, so it looks like a primary action). The button is a
   real link to `&pi=1`, which is what a reader without JavaScript follows;
   with it, search-page.js loads the answer in place through /api/search-pi
   (the same function below), so the page does not reload and the drawers
   the reader folded stay folded. */
const GLASS = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-3.5-3.5"></path></svg>`;
const goButton = (q, sort, label, also = "", view) =>
  `<a class="btn btn-boost search-pi-go" rel="nofollow" href="${esc(piHref(q, sort, "pi", "podcast-index", also, view))}">${GLASS}${esc(label)}</a>`;
// The same button for Music Index: its own parameter, its own section, its
// own endpoint and busy line, read by search-page.js off the button.
const miButton = (q, sort, label, also = "", view) =>
  `<a class="btn btn-boost search-pi-go" rel="nofollow" href="${esc(piHref(q, sort, "mi", "music-index", also, view))}" data-api="/api/search-mi" data-param="mi" data-busy="Searching Music Index…">${GLASS}${esc(label)}</a>`;

/* A Podcast Index row → the row's show. */
const piShowOf = (r) => ({
  guid: r.podcast_guid, title: r.title, img: r.image, art2: r.artwork, feed: r.feed_url,
  medium: r.medium, author: r.author, hasValue: r.has_value,
});

/** The section under the results: the button, or Podcast Index's answer.
 * The answer is two groups, Shows and Albums, split by medium as ours are
 * (Reed, 2026-12-22), in one section so the page swaps it in whole; each
 * view shows its own side. */
const PI_NONE = { all: "show or album", podcasts: "show", music: "album" };
/* ⚠️ UNDER ALL, PODCAST INDEX'S TWO GROUPS SIT IN TWO PLACES (Reed, 2026-12-27:
 * "surface them near each other"): its Shows under our Shows, its Albums under
 * our Albums. `part` says which half this call renders: "shows" is the section
 * (the button, a failure, a none, or the Shows group), "albums" is only the
 * Albums group once asked, and before that an empty `data-ext-slot` the
 * in-place load fills (search-page.js moves the Albums group there). The
 * endpoint and a one-sided view render the whole section ("all"). */
export function podcastIndexHtml(q, pi, { asked = false, sort, also = "", view: askedView, part = "all" } = {}) {
  const view = searchViewOf(askedView);
  if (part === "albums") {
    if (asked && pi?.ok) return albumsOf(pi, view, q);
    return `<div data-ext-slot="podcast-index-albums" hidden></div>`;
  }
  if (!asked) {
    return `<section class="search-pi" id="podcast-index">${goButton(q, sort, "Search Podcast Index", also, view)}</section>`;
  }
  if (!pi?.ok) {
    return `<section class="search-pi" id="podcast-index">
    <p class="search-lead">Podcast Index didn’t answer just now.</p>
    ${goButton(q, sort, "Try Podcast Index again", also, view)}
  </section>`;
  }
  const row = (r) => showRowHtml(piShowOf(r), { pi: true });
  const shows = view === "music" ? [] : pi.rows.filter((r) => r.medium !== "music");
  const albums = view === "podcasts" ? [] : pi.rows.filter((r) => r.medium === "music");
  if (!shows.length && !albums.length) {
    return `<section class="search-pi" id="podcast-index">
    <p class="search-lead">Podcast Index has no ${PI_NONE[view]} named like <q>${esc(q)}</q> either.</p>
  </section>`;
  }
  return `<section class="search-ext" id="podcast-index">` +
    group("podcast-index-shows", "Shows", shows.length, shows.map(row).join(""), "Podcast Index") +
    (part === "shows" ? "" : group("podcast-index-albums", "Albums", albums.length, albums.map(row).join(""), "Podcast Index")) +
    `</section>`;
}
function albumsOf(pi, view, q) {
  if (view === "podcasts") return "";
  const albums = pi.rows.filter((r) => r.medium === "music");
  return group("podcast-index-albums", "Albums", albums.length, albums.map((r) => showRowHtml(piShowOf(r), { pi: true })).join(""), "Podcast Index");
}

/* Music Index's songs (musicindex.org, Reed 2026-12-22): the songs nobody has
 * boosted yet, which neither our index nor Podcast Index can find by title
 * (_shared/music-index.js). The same button, the same three answers and the
 * same in-place load as Podcast Index above. A row is a song row that carries
 * its album (`linkShow`), because its /episode page is Podcast Index's until
 * the first boost, and that lookup needs the album's guid; nofollow, as the
 * Podcast Index rows are. Its second line names the feed's publisher where
 * that says something the first line does not, which is what tells the
 * artist's own copy of a song from the Wavlake one. Not merged with the Songs
 * group above: a song in both shows in both, as a show does with Podcast
 * Index. */
const sameName = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
export function musicIndexHtml(q, mi, { asked = false, sort, also = "", view } = {}) {
  if (!asked) {
    return `<section class="search-pi" id="music-index">${miButton(q, sort, "Search Music Index", also, view)}</section>`;
  }
  if (!mi?.ok) {
    return `<section class="search-pi" id="music-index">
    <p class="search-lead">Music Index didn’t answer just now.</p>
    ${miButton(q, sort, "Try Music Index again", also, view)}
  </section>`;
  }
  if (!mi.rows.length) {
    return `<section class="search-pi" id="music-index">
    <p class="search-lead">Music Index has no song named like <q>${esc(q)}</q> either.</p>
  </section>`;
  }
  return group("music-index", "Songs", mi.rows.length, mi.rows.map((e) => {
    const pub = e.publisher && !sameName(e.publisher, e.show?.author) && !sameName(e.publisher, e.show?.title) ? e.publisher : "";
    return episodeRowHtml(e, { linkShow: true, nofollow: true, sub2: pub });
  }).join(""), "Music Index");
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") || "").trim().slice(0, MAX_Q);
  const sort = searchSortOf(url.searchParams.get("sort"));

  const shell = await env.ASSETS.fetch(assetGet(request, "/search"));
  if (shell.status >= 300 && shell.status < 400) {
    console.error("[search] asset server redirected /search to", shell.headers.get("location"));
    return new Response("Search is temporarily unavailable.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  }
  if (!shell.ok) return withPageHeaders(shell);
  let html = await shell.text();

  const view = searchViewOf(url.searchParams.get("in"));
  const piAsked = url.searchParams.get("pi") === "1";
  const miInUrl = url.searchParams.get("mi") === "1";
  // ⚠️ MUSIC INDEX IS NEVER ASKED UNDER PODCASTS, whatever the URL carries:
  // it holds music alone, so a Podcasts page has nothing to show from it.
  const miAsked = miInUrl && view !== "podcasts";
  let piFailed = false;
  if (q.length >= 2) {
    try {
      // A pasted key is a member lookup; Podcast Index has nothing to add.
      const key = pubkeyQuery(q);
      const [found, pi, mi] = await Promise.all([
        searchEverything(env, request, q, sort, view),
        piAsked && !key ? searchPodcastIndex(env, q, { side: view }) : null,
        miAsked && !key ? searchMusicIndex(env, q, { limit: MI_EACH, waitUntil: context.waitUntil }) : null,
      ]);
      piFailed = (piAsked && !key && !pi?.ok) || (miAsked && !key && !mi?.ok);
      // The deeper searches already asked, kept by the All/Podcasts/Music links.
      const asked = (piAsked ? "&pi=1" : "") + (miInUrl ? "&mi=1" : "");
      const piOpts = { asked: piAsked, sort, view, also: miInUrl ? "&mi=1" : "" };
      // Under All the Podcast Index section splits in two (podcastIndexHtml);
      // under Podcasts it is Shows alone, under Music Albums alone, so whole.
      const ext = key ? {} : {
        piShows: view === "music" ? "" : podcastIndexHtml(q, pi, { ...piOpts, part: view === "all" ? "shows" : "all" }),
        piAlbums: view === "music" ? podcastIndexHtml(q, pi, piOpts) : view === "all" ? podcastIndexHtml(q, pi, { ...piOpts, part: "albums" }) : "",
        mi: view === "podcasts" ? "" : musicIndexHtml(q, mi, { asked: miAsked, sort, view, also: piAsked ? "&pi=1" : "" }),
      };
      const block = resultsHtml(q, found, { sort, view, asked, ext });
      const start = html.indexOf(OPEN);
      const end = html.indexOf(CLOSE);
      if (start !== -1 && end > start) html = html.slice(0, start) + block + html.slice(end + CLOSE.length);
      // ⚠️ A FUNCTION, NEVER A STRING, AS THE REPLACEMENT: a string expands
      // $` $& $' and $$, and esc() leaves `$` alone, so a query of $& put the
      // matched markup inside value="…" and closed the attribute (a reflected
      // XSS on production until 2026-12-10, the Coordinator's review after
      // the Primal worm). test-discover-home pins it.
      html = html.replace("<title>Search — OnlyBoosts</title>", () => `<title>${esc(q)} — Search — OnlyBoosts</title>`);
      // The query back in the field, so the page reads as the search it is.
      html = html.replace('id="nav-search-q" type="search" name="q"', () => `id="nav-search-q" type="search" name="q" value="${esc(q)}"`);
    } catch (err) {
      console.warn("[search] results not rendered", err);
    }
  }

  return new Response(html, {
    status: 200,
    // A Podcast Index or Music Index answer that did not come is not kept
    // (the catalogue layer's third rule, _shared/podcast-index.js).
    headers: { ...PAGE_HEADERS, "Content-Type": "text/html; charset=utf-8", "Cache-Control": piFailed ? "no-store" : q ? "public, max-age=60" : "public, max-age=300" },
  });
}

export const onRequestHead = headOf(onRequestGet);

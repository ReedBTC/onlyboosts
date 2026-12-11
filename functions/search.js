// GET /search?q= — THE FULL RESULTS PAGE behind the nav bar's search.
//
// Reed's call, 2026-10-17: Enter on the search field is a page of every hit,
// not a jump to the first row. And on 2026-10-18: A LIST, LIKE THE CHARTS
// PAGE, not rails of tiles. The sideways tile rail is the homepage's shape;
// anything deeper (a search, the full charts, research) is a list. So every
// hit here is the charts page's own card, rendered at the edge by the same
// two-sided module the feed renders it with in the browser:
//
//   shows and albums      show-card.js, through the podcasts endpoint's q= path
//   episodes and songs    episode-card.js, through the episodes endpoint's q=
//                         path with its boost notes (the homepage's lazy
//                         drawer variant)
//   artists               publisher-card.js, through the publishers endpoint
//   members               supporter-wall.js, the Members tab's own wall, from
//                         /api/v1/members?q=
//
// ⚠️ A HIT CARRIES ITS CHART RANK. The three ranked endpoints' q= paths
// answer each row's position in the UNFILTERED all-time chart (RANK() over
// the whole corpus, never ROW_NUMBER() over the hits; see docs/feeds.md),
// so a card here shows the same number it shows on the charts page. The
// members wall prints no rank anywhere, and does not start here.
//
// ⚠️ THE PAGE IS STILL search.html. This fetches the static shell through
// env.ASSETS, fills the one marker pair, puts the query back into the nav's
// field and the <title>, and serves it. noindex: a hit has its own address.
// assets/js/search-page.js attaches the cards' verbs (drawers, boost pills,
// the wall's show-more), the same modules the charts page uses.
//
// ⚠️ THE SORT IS THE URL'S (`?sort=`, Reed's ask 2026-12-06; the default,
// chart rank, is elided). One control for the page, from assets/js/search-sort.js:
// every group is asked for the same ordering under its endpoint's own name for
// it, and a card's rank is its place by that figure in the whole index, as on
// the charts page. "Recently boosted" wears no rank. Members keep their order.
//
// What it costs: five ranked queries (each the endpoint's own q= path, each
// capped at EACH rows) and one member search, cached 60s. No query runs
// nothing.
import { readParams as podcastParams, globalPodcasts } from "./api/v1/podcasts.js";
import { readParams as episodeParams, globalEpisodes } from "./api/v1/episodes.js";
import { readParams as publisherParams, globalPublishers } from "./api/v1/publishers.js";
import { onRequestGet as membersGet } from "./api/v1/members.js";
import { cardsFromPodcasts } from "./_shared/show-cards.js";
import { itemsFromBoosts } from "./_shared/episode-cards.js";
import { COPY as SHOW_COPY, renderShowCards } from "../assets/js/show-card.js";
import { COPY as EPISODE_COPY, renderEpisodeCards, HOME_CARD_PARTS } from "../assets/js/episode-card.js";
import { COPY as PUBLISHER_COPY, toCard as toPublisherCard, publisherCardHtml } from "../assets/js/publisher-card.js";
import { renderSupporters } from "../assets/js/supporter-wall.js";
import { episodeApiToBoosts } from "../assets/js/ob-data.js";
import { rankLabel } from "../assets/js/rank.js";
import { headOf, assetGet } from "./_shared/head.js";
import { searchSortOf, endpointSort, RANKED_SEARCH_SORTS, DEFAULT_SEARCH_SORT } from "../assets/js/search-sort.js";
import { PAGE_HEADERS, withPageHeaders } from "./_shared/page-headers.js";
import { piCreds, piHeaders, piGet, showFromPi, excludedGuids } from "./_shared/podcast-index.js";
import { isSafeUrl } from "../assets/js/nostr-text.js";

export const EACH = 50;
const MAX_Q = 120;
const OPEN = "<!--OB:SEARCH-->";
const CLOSE = "<!--/OB:SEARCH-->";

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* The rank label a hit wears: the server's standing on the unfiltered chart,
   with its corpus-true tie flag. A row with no rank (the endpoint could not
   place it) wears none rather than a made-up one. */
const labelOf = (r) => (Number.isFinite(r?.rank) ? rankLabel(r.rank, r.tied === true) : null);

/* One group: the charts page's list box under a rail heading. `href` is the
   charts view the group's cards come from, so a reader can step from the hits
   to the whole chart. */
function group(id, label, href, count, body) {
  if (!count) return "";
  return `<section class="rail search-group" id="${id}" aria-labelledby="rail-${id}">
    <div class="rail-head"><h2 id="rail-${id}"><a href="${esc(href)}">${esc(label)}</a> <small>${count}</small></h2><a class="rail-more" href="${esc(href)}">The whole chart →</a></div>
    <div class="pcast-list">${body}</div>
  </section>`;
}

/* /api/v1/episodes records (with include=boosts) → ranked card items, the
   chain the old homepage ran: the endpoint's grouped shape back to flat boost
   records, then the same build the browser does, then the endpoint's order
   restored (buildEpisodes sorts by recency on its way through). */
function episodeItems(records, label = labelOf) {
  const { boosts, totals } = episodeApiToBoosts(records);
  const built = itemsFromBoosts(boosts, { sort: "chart" });
  const byGuid = new Map(built.items.map((it) => [it.guid, it]));
  const items = [];
  const ranks = new Map();
  for (const r of records) {
    const it = byGuid.get(r.guid);
    if (!it) continue;
    it.totals = totals.get(r.guid) || null;
    ranks.set(r.guid, label(r));
    items.push(it);
  }
  return { items, profiles: built.profiles, rankOf: (it) => ranks.get(it.guid) ?? null };
}

function episodeGroup(id, label, href, records, copy, rankLabelOf = labelOf) {
  const { items, profiles, rankOf } = episodeItems(records, rankLabelOf);
  return group(id, label, href, items.length, renderEpisodeCards(items, { copy, profiles, parts: HOME_CARD_PARTS, rankOf }));
}

function showGroup(id, label, href, records, copy, rankLabelOf = labelOf) {
  const cards = cardsFromPodcasts(records);
  return group(id, label, href, cards.length, renderShowCards(cards, { copy, rankOf: (s) => rankLabelOf(s) }));
}

/* The Members tab's wall, in the shape renderSupporters reads (D1 column
   names, the adapter members-board.js#wallRows keeps for the same reason). */
function wallRows(members) {
  return members.map((m) => ({
    booster_pubkey: m.pk, booster_npub: m.npub, display_name: m.name, name: null,
    picture: m.pic, sats: m.sats, boosts: m.boosts, shows: m.shows,
  }));
}

/**
 * The whole results block. Every argument is the records its endpoint
 * answers (`shows`/`albums` from /api/v1/podcasts?q=, `episodes`/`songs` from
 * /api/v1/episodes?q=&include=boosts, `artists` from /api/v1/publishers?q=,
 * `members` from /api/v1/members?q=).
 */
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

/* A group's chart, opened on the page's sort (the chart's own key for it,
   the default elided as the charts page's URLs elide it). */
export function chartHref(path, groupKey, sort) {
  const k = endpointSort(groupKey, sort);
  return k === DEFAULT_SEARCH_SORT ? path : `${path}?sort=${k}`;
}

/* The lead under the heading: what the order is and what the number on each
   card means under it. */
const FIGURE = { sats: "sats", boosts: "boosts", boosters: "boosters" };
function leadHtml(total, sort) {
  if (!total) return "Nothing matched. Try fewer or different words; the search matches titles, artist names and member names.";
  const hits = `${total} hit${total === 1 ? "" : "s"}`;
  if (sort === "latest") return `${hits}, most recently boosted first.`;
  if (FIGURE[sort]) return `${hits}, most ${FIGURE[sort]} first. Each card carries the rank it holds by ${FIGURE[sort]} among every show, album, episode, song or artist in the index, all time, so a hit here reads exactly as it does on the charts page sorted the same way.`;
  return `${hits}. Each card carries the <a href="/about#charts">OnlyBoosts Charts</a> rank it holds among every show, album, episode, song or artist in the index, all time, so a hit here reads exactly as it does on the charts page.`;
}

export function resultsHtml(q, { shows = [], albums = [], episodes = [], songs = [], artists = [], members = [] }, { sort: askedSort } = {}) {
  const sort = searchSortOf(askedSort);
  const rankLabelOf = RANKED_SEARCH_SORTS.has(sort) ? labelOf : () => null;
  const key = pubkeyQuery(q);
  if (key) {
    const short = key.length > 20 ? key.slice(0, 12) + "…" + key.slice(-6) : key;
    const lead = members.length
      ? `This account is in the index. A member here is any account with at least one boost published to Nostr; the page linked below carries every boost indexed under it.`
      : `<strong>${esc(short)}</strong> is not in the index: no boost published to Nostr under this account has been indexed yet. A member here is any account with at least one indexed boost, so the account may exist on Nostr and still have no page.`;
    return `<h1>Results for <q>${esc(short)}</q></h1><p class="search-lead">${lead}</p>` +
      (members.length ? renderSupporters(wallRows(members), {
        heading: "Members", id: "members", sectionClass: "rail search-group search-wall", metric: "sats",
        sub: "The account the key names.",
      }) : "");
  }
  const groups = [
    showGroup("shows", "Shows", chartHref("/podcasts/shows", "shows", sort), shows, SHOW_COPY.other, rankLabelOf),
    showGroup("albums", "Albums", chartHref("/music/albums", "albums", sort), albums, SHOW_COPY.music, rankLabelOf),
    episodeGroup("episodes", "Episodes", chartHref("/podcasts/episodes", "episodes", sort), episodes, EPISODE_COPY.other, rankLabelOf),
    episodeGroup("songs", "Songs", chartHref("/music/songs", "songs", sort), songs, EPISODE_COPY.music, rankLabelOf),
    group("artists", "Artists", chartHref("/music/artists", "artists", sort), artists.length,
      artists.map(toPublisherCard).map((p) => publisherCardHtml(p, { rank: rankLabelOf(p), copy: PUBLISHER_COPY })).join("")),
    members.length
      ? renderSupporters(wallRows(members), {
          heading: "Members", id: "members", sectionClass: "rail search-group search-wall", metric: "sats",
          sub: `${members.length} member${members.length === 1 ? "" : "s"} whose name matched, by sats.`,
        })
      : "",
  ];
  const total = shows.length + albums.length + episodes.length + songs.length + artists.length + members.length;
  // The menu itself is a verb, mounted here by search-page.js; the order it
  // names is already the page's.
  const head = `<h1>Results for <q>${esc(q)}</q></h1>
    <p class="search-lead">${leadHtml(total, sort)}</p>` +
    (total ? `<div class="search-sort" data-search-sort="${esc(sort)}"></div>` : "");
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
  const u = new URL(`https://ob.invalid/api/v1/episodes?${side}&sort=${endpointSort("episodes", sort)}&range=all&include=boosts&limit=${EACH}`);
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

export async function searchEverything(env, request, q, sort = DEFAULT_SEARCH_SORT) {
  const key = pubkeyQuery(q);
  if (key) return { shows: [], albums: [], episodes: [], songs: [], artists: [], members: await findMembers(env, request, key) };
  const [shows, albums, episodes, songs, artists, members] = await Promise.all([
    quiet("shows", podcastsQ(env, q, "not_medium=music", sort)),
    quiet("albums", podcastsQ(env, q, "medium=music", sort)),
    quiet("episodes", episodesQ(env, q, "not_medium=music", sort)),
    quiet("songs", episodesQ(env, q, "medium=music", sort)),
    quiet("artists", publishersQ(env, q, sort)),
    findMembers(env, request, q),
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
const PI_MUSIC_EACH = 20;

export async function searchPodcastIndex(env, q) {
  const creds = piCreds(env);
  if (!creds) return { ok: false, rows: [] };
  const headers = await piHeaders(creds.key, creds.secret, "OnlyBoosts-Search/1.0");
  const opts = { timeoutMs: 4000, cacheTtl: 3600, maxBytes: 2 * 1024 * 1024 };
  const enc = encodeURIComponent(q);
  const [term, music] = await Promise.all([
    piGet(`/search/byterm?q=${enc}&max=${PI_EACH}`, headers, opts),
    piGet(`/search/music/byterm?q=${enc}&max=${PI_MUSIC_EACH}`, headers, opts),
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
      seen.add(g);
      rows.push({ ...row, medium: musicLane ? "music" : row.medium });
    }
  };
  take(term?.feeds, false);
  take(music?.feeds, true);
  return { ok: true, rows };
}

function piHref(q, sort) {
  const s = searchSortOf(sort);
  return `/search?q=${encodeURIComponent(q)}${s === DEFAULT_SEARCH_SORT ? "" : `&sort=${s}`}&pi=1#podcast-index`;
}

function piRow(r) {
  const music = r.medium === "music";
  const art = isSafeUrl(r.image) ? r.image : null;
  const meta = [r.author, music ? "Album" : "Podcast"].filter(Boolean).join(" · ");
  return `<li class="ep-row">
      ${art
        ? `<img class="ep-art" src="${esc(art)}" alt="" width="44" height="44" loading="lazy" referrerpolicy="no-referrer" />`
        : `<span class="ep-art ep-art--blank" aria-hidden="true">${music ? "💿" : "🎙"}</span>`}
      <div class="ep-main">
        <p class="ep-title"><a class="ep-title-link" rel="nofollow" href="/show/${esc(encodeURIComponent(r.podcast_guid))}">${esc(r.title)}</a></p>
        <p class="ep-meta">${esc(meta)}</p>
      </div>
    </li>`;
}

/** The section under the results: the offer, or Podcast Index's answer. */
export function podcastIndexHtml(q, pi, { asked = false, sort } = {}) {
  const head = `<div class="rail-head"><h2 id="rail-podcast-index">From Podcast Index${asked && pi?.ok && pi.rows.length ? ` <small>${pi.rows.length}</small>` : ""}</h2></div>`;
  if (!asked) {
    return `<section class="search-pi" id="podcast-index">
    <div class="search-pi-offer">
      <p>Not finding it? This search covers what has been boosted on Nostr. Podcast Index lists nearly every podcast and album, boosted or not.</p>
      <a class="btn btn-quiet" rel="nofollow" href="${esc(piHref(q, sort))}">Search all of Podcast Index</a>
    </div>
  </section>`;
  }
  if (!pi?.ok) {
    return `<section class="search-pi" id="podcast-index" aria-labelledby="rail-podcast-index">${head}
    <div class="search-pi-offer">
      <p>Podcast Index didn’t answer just now.</p>
      <a class="btn btn-quiet" rel="nofollow" href="${esc(piHref(q, sort))}">Try again</a>
    </div>
  </section>`;
  }
  if (!pi.rows.length) {
    return `<section class="search-pi" id="podcast-index" aria-labelledby="rail-podcast-index">${head}
    <p class="search-lead">Podcast Index has no show or album matching <q>${esc(q)}</q> either.</p>
  </section>`;
  }
  return `<section class="search-pi" id="podcast-index" aria-labelledby="rail-podcast-index">${head}
    <p class="search-lead">Shows and albums whose names match, in Podcast Index’s order. Podcast Index searches names, not single episodes.</p>
    <ul class="ep-list">${pi.rows.map(piRow).join("")}</ul>
  </section>`;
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

  const piAsked = url.searchParams.get("pi") === "1";
  let piFailed = false;
  if (q.length >= 2) {
    try {
      // A pasted key is a member lookup; Podcast Index has nothing to add.
      const key = pubkeyQuery(q);
      const [found, pi] = await Promise.all([
        searchEverything(env, request, q, sort),
        piAsked && !key ? searchPodcastIndex(env, q) : null,
      ]);
      piFailed = piAsked && !key && !pi?.ok;
      const block = resultsHtml(q, found, { sort }) + (key ? "" : podcastIndexHtml(q, pi, { asked: piAsked, sort }));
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
    // A Podcast Index answer that did not come is not kept (the catalogue
    // layer's third rule, _shared/podcast-index.js).
    headers: { ...PAGE_HEADERS, "Content-Type": "text/html; charset=utf-8", "Cache-Control": piFailed ? "no-store" : q ? "public, max-age=60" : "public, max-age=300" },
  });
}

export const onRequestHead = headOf(onRequestGet);

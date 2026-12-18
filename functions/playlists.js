// GET /playlists — every music playlist OnlyBoosts lists (Reed, 2026-12-18;
// docs/playlists.md is the authority).
//
// THE PAGE IS playlists.html. This fetches the static shell through
// env.ASSETS, fills the one marker pair with the list, and serves it;
// assets/js/playlist-page.js attaches the verbs (the order switched in place).
//
// One list, every playlist the collector holds, each the results page's row
// (playlist-row.js): who made it and where, and the Nostr boosts on its songs
// in the site's order. Two orders for Reed to compare (2026-12-18), the
// address's `?sort=` (the default, `total`, elided):
//
//   total   the combined sats on its songs (favours the long lists)
//   avg     sats per song (favours short lists of hits)
//
// ⚠️ THE FIGURES COME OUT OF THE KV TABLE (_shared/playlists.js); a view
// reads one KV key and joins nothing.
import { headOf, assetGet } from "./_shared/head.js";
import { PAGE_HEADERS, withPageHeaders } from "./_shared/page-headers.js";
import { playlistList, playlistSortOf, DEFAULT_PLAYLIST_SORT } from "./_shared/playlists.js";
import { playlistListHtml } from "../assets/js/playlist-row.js";

const OPEN = "<!--OB:PLAYLISTS-->";
const CLOSE = "<!--/OB:PLAYLISTS-->";

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* The page's inside: the heading, one lead line, the order control's slot,
   and the list in a drawer like the results page's groups. A failed table
   says so, never "none". */
export function playlistsHtml(list, sort) {
  const head = `<h1>Music Playlists</h1>
  <p class="search-lead">Made by listeners on Boost Me Bitch, v4vmusic.com and podtunes.app, and curated by ChadF: every playlist Boost Me Bitch lists. Under each, the Nostr boosts on its songs.</p>`;
  if (list.failed) {
    return `${head}
  <p class="cs-empty">The playlists could not be read just now. Try again in a minute.</p>`;
  }
  const rows = list.rows || [];
  if (!rows.length) {
    return `${head}
  <p class="cs-empty">No playlists here yet. They arrive with the next collector run.</p>`;
  }
  return `${head}
  <div class="search-sort" data-pl-sort="${esc(sort)}"></div>
  <section class="search-group" id="list">
    <details class="ep-drawer cs-drawer search-drawer" open>
      <summary>All Playlists <small class="search-count">${rows.length}</small><span class="drawer-hint" aria-hidden="true"></span></summary>
      ${playlistListHtml(rows)}
    </details>
  </section>`;
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const sort = playlistSortOf(new URL(request.url).searchParams.get("sort"));

  const shell = await env.ASSETS.fetch(assetGet(request, "/playlists"));
  if (shell.status >= 300 && shell.status < 400) {
    console.error("[playlists] asset server redirected /playlists to", shell.headers.get("location"));
    return new Response("Playlists are temporarily unavailable.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  }
  if (!shell.ok) return withPageHeaders(shell);
  let html = await shell.text();

  const list = await playlistList(context, sort);
  const start = html.indexOf(OPEN);
  const end = html.indexOf(CLOSE);
  if (start !== -1 && end > start) html = html.slice(0, start) + playlistsHtml(list, sort) + html.slice(end + CLOSE.length);
  // The non-default order is its own address but not its own page.
  if (sort !== DEFAULT_PLAYLIST_SORT) {
    html = html.replace('<link rel="canonical"', () => '<meta name="robots" content="noindex, follow" />\n  <link rel="canonical"');
  }

  return new Response(html, {
    status: 200,
    headers: { ...PAGE_HEADERS, "Content-Type": "text/html; charset=utf-8", "Cache-Control": list.failed ? "no-store" : "public, max-age=300" },
  });
}

export const onRequestHead = headOf(onRequestGet);

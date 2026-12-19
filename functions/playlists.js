// /playlists → /music/playlists, permanently (Reed, 2026-12-19: playlists are
// a music feature and "just part of the music thing": Artists, Albums,
// Playlists, Songs). The page that lived here for round one is the fourth view
// of the Music charts now; see functions/_shared/charts-page.js and
// docs/playlists.md. The query string is carried, so a shared link keeps
// whatever view it named.
import { headOf } from "./_shared/head.js";

export async function onRequestGet({ request }) {
  const u = new URL(request.url);
  return new Response(null, {
    status: 301,
    headers: { Location: `/music/playlists${u.search}`, "Cache-Control": "public, max-age=3600" },
  });
}

export const onRequestHead = headOf(onRequestGet);

// MOST FAVORITED SONGS (Reed, 2026-12-24; his idea, raised by OnlyBoosts
// Radio): the songs on the most PC 2.0 favorites lists (kind 10333), for the
// homepage rail and GET /api/v1/discover/most-favorited.
//
// THE LISTS ARE THE COLLECTOR'S `favorites` TABLE (OB-back, 2026-12-24): every
// author's newest list, its PUBLIC entries only (the private half is encrypted
// to its owner and never read), excluded boosters, shows and episodes left out
// on the way in, aliased feeds written as the show they became. A song entry is
// a row with an item guid; '' there is a feed favorite, which is not a song.
//
// WHO COUNTS (Reed, 2026-12-24: "Only count people who have boosted"): an
// author with at least one boost in the index. A favorite costs nothing, so a
// pile of fresh keys could push a song; a boost costs sats. The rule also drops
// a never-boosting account that carried a near-copy of another member's list.
//
// THE FLOOR: a song needs FAVORITES_MIN boosters' lists, so the rail is never
// one person's list. Measured 2026-12-24: 24 boosters' lists count, 47 songs
// reach two, the top song four.
//
// Songs only (the show is medium music), and only songs the index holds, since
// a tile needs a title; 45 of the 48 that qualified that day were. Ordered by
// favorites, then the song's boosters, then its sats.
//
// Cost: one pass over `favorites` (about 1,600 rows), an index probe into
// `boosts` per row (idx_boosts_booster), primary-key lookups into `episodes`
// and `podcasts`. The homepage keeps the rendered page; the endpoint is
// edge-cached.

export const FAVORITES_MIN = 2;

export const MOST_FAVORITED_SQL = `
  SELECT e.item_guid, e.title, e.image, e.published, e.episode_number, e.enclosure_url,
         e.boost_count, e.total_sats, e.booster_count, e.latest_ts,
         e.podcast_guid, p.title AS p_title, p.image AS p_image, p.artwork AS p_artwork,
         p.feed_url AS p_feed, p.medium AS p_medium, p.author AS p_author,
         p.language AS p_language, p.track_count AS p_tracks,
         COUNT(DISTINCT f.pubkey) AS favorites
    FROM favorites f
    JOIN episodes e ON e.item_guid = f.item_guid
    JOIN podcasts p ON p.podcast_guid = e.podcast_guid
   WHERE f.item_guid <> ''
     AND (f.feed_guid = '' OR f.feed_guid = e.podcast_guid)
     AND p.medium = 'music'
     AND EXISTS (SELECT 1 FROM boosts b WHERE b.booster_pubkey = f.pubkey)
   GROUP BY e.item_guid
  HAVING COUNT(DISTINCT f.pubkey) >= ?
   ORDER BY favorites DESC, e.booster_count DESC, e.total_sats DESC, e.item_guid
   LIMIT ?`;

/**
 * The rows, most favorited first. A D1 with no `favorites` table yet (the
 * collector's table, created on its side) answers no rows rather than failing,
 * because a failed rail keeps the whole homepage out of its page cache; any
 * other error is thrown.
 */
export async function mostFavoritedRows(env, limit) {
  try {
    const { results } = await env.DB.prepare(MOST_FAVORITED_SQL).bind(FAVORITES_MIN, limit).all();
    return results || [];
  } catch (err) {
    if (/no such table:\s*favorites/i.test(String(err?.message || err))) return [];
    throw err;
  }
}

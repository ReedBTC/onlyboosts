/**
 * Fill a test database's `podcast_windows` and `episode_windows` the way the
 * collector fills D1's: per show and per episode, per 1w/1m/1y, the figures
 * the live windowed GROUP BY computes over the credited rows, with the cutoff
 * taken at one instant (the collector's tick; here, `now`).
 *
 * Not a test itself (no `test-` prefix): the tests that build a fixture and
 * then ask a 1w/1m/1y page call it, because since 2026-12-18 a range bucket
 * reads these tables instead of grouping the boosts (podcasts.js
 * globalPodcasts, episodes.js aggEpisodes). The SQL is the edge's own live
 * definition, the branch an explicit `since` still takes, so a fixture filled
 * here is the answer the live branch would give; test-windows.mjs holds the
 * two branches to that. The collector's own computation (db.credited_rows in
 * bots/global-boost-scan/db.py) is held to D1's live query by OB-back's
 * comparison, not by anything here.
 */
import { CREDITED } from '../functions/_shared/credited.js'

// RANGE_DAYS in the endpoints, less `all` (the podcasts and episodes columns).
export const WINDOW_DAYS = Object.freeze({ '1w': 7, '1m': 30, '1y': 365 })

export function fillWindows(db, now = Math.floor(Date.now() / 1000)) {
  db.exec('DELETE FROM podcast_windows; DELETE FROM episode_windows;')
  // The collector's rule since round three: a boost whose guid is a playlist
  // never makes a podcast_windows row (the edge's live branches hold the same
  // rule, podcasts.js#NOT_A_PLAYLIST).
  const hasPlaylists = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'playlists'").get()
  const shows = db.prepare(`
    INSERT INTO podcast_windows (range, podcast_guid, boost_count, total_sats, booster_count, episode_count, latest_ts)
    SELECT ?, b.podcast_guid,
           COUNT(DISTINCT b.event_id), COALESCE(SUM(b.sats), 0),
           COUNT(DISTINCT b.booster_pubkey), COUNT(DISTINCT b.item_guid), MAX(b.created_at)
      FROM ${CREDITED} b
     WHERE b.created_at >= ? AND b.podcast_guid IS NOT NULL${hasPlaylists ? `
       AND NOT EXISTS (SELECT 1 FROM playlists pl WHERE pl.playlist_guid = b.podcast_guid)` : ''}
     GROUP BY b.podcast_guid`)
  const episodes = db.prepare(`
    INSERT INTO episode_windows (range, item_guid, b_podcast_guid, boost_count, total_sats, booster_count, latest_ts)
    SELECT ?, b.item_guid, MIN(b.podcast_guid),
           COUNT(DISTINCT b.event_id), COALESCE(SUM(b.sats), 0),
           COUNT(DISTINCT b.booster_pubkey), MAX(b.created_at)
      FROM ${CREDITED} b
     WHERE b.created_at >= ? AND b.item_guid IS NOT NULL
     GROUP BY b.item_guid`)
  for (const [range, days] of Object.entries(WINDOW_DAYS)) {
    const cutoff = now - days * 86400
    shows.run(range, cutoff)
    episodes.run(range, cutoff)
  }
  fillPlaylistWindows(db, now)
}

/* `playlist_windows` (OB-back's round two, 2026-12-19; round three widened
 * it): per playlist and per 1w/1m/1y/all, the figures over the credited rows
 * on its DISTINCT songs AND the boosts sent to the playlist itself (its guid
 * as the boost's effective guid, or as signed where D1 carries
 * `boosts.as_signed_guid`), one row per (playlist, boost) before the sums.
 * The edge's Follows restatement is _shared/playlist-chart.js#followsFiguresSql;
 * this is the same definition over everyone. A no-op on a database without
 * the table, so a fixture built before round two, or one that drops it on
 * purpose, is left as it is. */
export function fillPlaylistWindows(db, now = Math.floor(Date.now() / 1000)) {
  const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'playlist_windows'").get()
  if (!has) return
  const signed = db.prepare("SELECT 1 FROM pragma_table_info('boosts') WHERE name = 'as_signed_guid'").get()
  db.exec('DELETE FROM playlist_windows;')
  const arm = (join) => `
      SELECT p.playlist_guid, b.event_id, b.booster_pubkey, NULL AS item_guid, b.sats, b.created_at
        FROM playlists p JOIN boosts b ON ${join}
       WHERE COALESCE(p.gone, 0) = 0 AND b.created_at >= ?`
  const ins = db.prepare(`
    INSERT INTO playlist_windows (range, playlist_guid, boost_count, total_sats, booster_count, boosted_songs, latest_ts)
    SELECT ?, playlist_guid, COUNT(*), COALESCE(SUM(sats), 0), COUNT(DISTINCT booster_pubkey),
           COUNT(DISTINCT item_guid), MAX(created_at)
      FROM (
        SELECT playlist_guid, event_id, MAX(booster_pubkey) AS booster_pubkey, MAX(item_guid) AS item_guid,
               MAX(sats) AS sats, MAX(created_at) AS created_at
          FROM (
            SELECT s.playlist_guid, b.event_id, b.booster_pubkey, b.item_guid, b.sats, b.created_at
              FROM (SELECT DISTINCT pi.playlist_guid, pi.item_guid
                      FROM playlist_items pi
                      JOIN playlists p ON p.playlist_guid = pi.playlist_guid
                     WHERE COALESCE(p.gone, 0) = 0 AND pi.item_guid IS NOT NULL) s
              JOIN ${CREDITED} b ON b.item_guid = s.item_guid
             WHERE b.created_at >= ?
            UNION ALL${arm('b.podcast_guid = p.playlist_guid')}${signed ? `
            UNION ALL${arm('b.as_signed_guid = p.playlist_guid')}` : ''}
          )
         GROUP BY playlist_guid, event_id
      )
     GROUP BY playlist_guid`)
  const run = (range, cutoff) => ins.run(range, ...Array(signed ? 3 : 2).fill(cutoff))
  for (const [range, days] of Object.entries(WINDOW_DAYS)) run(range, now - days * 86400)
  run('all', 0)
}

/** `db.prepare(sql)` for a test's D1 shim, refilling the windows first when
 *  the statement reads them, so a fixture changed after it was built is never
 *  answered from a stale window (the collector refills on its tick; a test has
 *  no tick). Every other statement is prepared untouched. */
export function prepW(db, sql) {
  if (/\b(podcast|episode|playlist)_windows\b/.test(sql)) fillWindows(db)
  return db.prepare(sql)
}

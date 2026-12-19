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
  const shows = db.prepare(`
    INSERT INTO podcast_windows (range, podcast_guid, boost_count, total_sats, booster_count, episode_count, latest_ts)
    SELECT ?, b.podcast_guid,
           COUNT(DISTINCT b.event_id), COALESCE(SUM(b.sats), 0),
           COUNT(DISTINCT b.booster_pubkey), COUNT(DISTINCT b.item_guid), MAX(b.created_at)
      FROM ${CREDITED} b
     WHERE b.created_at >= ? AND b.podcast_guid IS NOT NULL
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
}

/** `db.prepare(sql)` for a test's D1 shim, refilling the windows first when
 *  the statement reads them, so a fixture changed after it was built is never
 *  answered from a stale window (the collector refills on its tick; a test has
 *  no tick). Every other statement is prepared untouched. */
export function prepW(db, sql) {
  if (/\b(podcast|episode)_windows\b/.test(sql)) fillWindows(db)
  return db.prepare(sql)
}

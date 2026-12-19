/* ⚠️ A SINGLE IS NOT ON THE ALBUMS CHART (Reed, 2026-12-19: "Yes, take singles
 * off the albums chart"). A single is a music feed of exactly one track,
 * `podcasts.track_count = 1` (OB-back: Podcast Index's episodeCount, the RSS
 * item count as fallback); its song is on the Songs chart, where it belongs.
 * NULL is a count not yet read, never a single. Applied to every music list
 * that is the chart (all time, the windows, an explicit since, Follows), in
 * the WHERE, so it narrows the corpus BEFORE the ranks are taken; an
 * artist's own album list (`publisher=`) keeps its singles. The rank
 * triplets agree: feed-rank.js leaves singles out of the album population.
 *
 * ⚠️ track_count IS OB-back's COLUMN (2026-12-19); a statement naming it
 * fails on a D1 without it, so nothing reading it ships before it is there. */
export const NOT_A_SINGLE = (alias) => `(${alias}.track_count IS NULL OR ${alias}.track_count <> 1)`;

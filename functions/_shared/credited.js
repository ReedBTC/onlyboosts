/* The boosts, counted the way a show, an episode and a song are counted.
 *
 * A boost made while a song played inside a show (a <podcast:valueTimeSplit>
 * window) is credited to BOTH: the song for its share, the host episode for
 * the rest. The collector writes those two credits to `boost_credits`, one row
 * per side, and leaves the `boosts` row itself untouched (so `/api/v1/boosts`,
 * and Local Bitcoiners' bot reading it, see the same rows in the same order;
 * since 2026-12-21 a split boost's row there also carries `credit`, naming the
 * other side, which `attachSplits` at the foot of this file adds).
 * Reed's rule, 2026-11-23: the sats divide by the window's `remotePercentage`;
 * the boost and its booster count on both sides. An unknown percentage gives
 * the song the whole boost and the host 0 sats. The reasoning and the
 * measurements are in docs/data-pipeline.md, "Songs Played Inside An Episode"
 * and its "Reading The Credits At The Edge".
 *
 * `CREDITED` is a drop-in for `boosts` in any query that COUNTS BY SUBJECT
 * (a show, an episode, a song, an artist): `FROM ${CREDITED} b` yields one
 * row per counted side, carrying every `boosts` column under its own name,
 * with `podcast_guid`, `item_guid` and `sats` replaced by the credit's on a
 * credited boost. It is the collector's `db.credited_rows()`, so the edge's
 * windowed figures and the collector's precomputed all-time columns are one
 * definition.
 *
 * ⚠️ A QUERY ABOUT A PERSON STAYS ON `boosts`. A booster's own totals, the
 * member wall, the hours board, /stats and the app breakdown count each boost
 * once, at what the booster sent; reading this there would count a song boost
 * twice for the person who made it.
 *
 * ⚠️ COUNT A BOOST AS `COUNT(DISTINCT b.event_id)`, NEVER `COUNT(*)`. Both
 * sides of one boost can land on the same feed (a single listed under two
 * feed ids credits the side its `boosts` row already counted it under), and
 * a group over that feed would see the boost twice.
 *
 * Extra columns on every row:
 *   credit_role  'track' | 'host' | NULL (an ordinary boost)
 *   credit_pct   the song's share, 0-100, as the feed wrote it; NULL when
 *                unknown or when the boost is not split
 *   boost_sats   what the booster sent, whichever side this row is. A boost
 *                row on the page shows this figure; the totals add `sats`.
 *
 * Index use was checked with EXPLAIN QUERY PLAN against the D1 schema: an
 * outer `b.podcast_guid = ?`, `b.item_guid = ?` or `b.created_at >= ?` is
 * pushed into both arms of the UNION ALL, so the first arm keeps its boosts
 * index and the second reads idx_credits_* (or the whole credits table,
 * which is a few hundred rows). `CREDITED_BY_TIME` is the same thing with
 * the first arm pinned to idx_boosts_created, for the windowed GROUP BYs that
 * already name that index (see feed-rank.js for why they do). */

const COLS = (pg, ig, sats, role, pct) => `
    b.event_id, b.booster_pubkey, b.booster_npub, b.created_at,
    ${sats} AS sats, b.amount_source, ${pg} AS podcast_guid, ${ig} AS item_guid,
    b.item_url, b.client, b.client_id, b.client_via, b.message,
    ${role} AS credit_role, ${pct} AS credit_pct, b.sats AS boost_sats`;

function credited(indexed) {
  return `(
  SELECT ${COLS("b.podcast_guid", "b.item_guid", "b.sats", "NULL", "NULL")}
    FROM boosts b${indexed ? ` INDEXED BY ${indexed}` : ""}
   WHERE NOT EXISTS (SELECT 1 FROM boost_credits bc WHERE bc.event_id = b.event_id)
  UNION ALL
  SELECT ${COLS("c.podcast_guid", "c.item_guid", "c.sats", "c.role", "c.pct")}
    FROM boost_credits c
    JOIN boosts b ON b.event_id = c.event_id
)`;
}

export const CREDITED = credited(null);
export const CREDITED_BY_TIME = credited("idx_boosts_created");

/* A boost ROW on a page about a show, an episode or a song, read off
 * `${CREDITED} b`. `sats` is what the booster sent (the figure the row
 * prints and sorts on); `credit_sats` is this side's share; the `other_*`
 * columns name the other side, so the row can say where the rest went:
 * "During <song> by <artist>" on the show's page, "Heard on <episode>" on
 * the song's. `other_author` is the other feed's <itunes:author>, the artist
 * on a song's side and printed only there (Reed, 2026-12-07).
 * An ordinary boost has NULL in every one of them. Use with
 * CREDIT_ROW_JOINS after `FROM ${CREDITED} b`. */
export const CREDIT_ROW_COLS = `b.boost_sats AS sats, b.sats AS credit_sats,
         b.credit_role, b.credit_pct,
         oc.sats AS other_sats, oc.item_guid AS other_item, oc.podcast_guid AS other_guid,
         oe.title AS other_title, op.title AS other_show, op.author AS other_author`;
export const CREDIT_ROW_JOINS = `
  LEFT JOIN boost_credits oc ON oc.event_id = b.event_id AND oc.role <> b.credit_role
  LEFT JOIN episodes oe ON oe.item_guid = oc.item_guid
  LEFT JOIN podcasts op ON op.podcast_guid = oc.podcast_guid`;

/* The other side of a split boost, for a list that reads plain `boosts`: the
 * Boosts feed (`/api/v1/boosts`, its Follows half) and a booster's boosts
 * (`/booster`, `/api/v1/boosters/<npub>`). Reed, 2026-12-21: a boost sent
 * while a song played on a show reached the Boosts feed naming the song and
 * its artist and nothing of the show it was heard on.
 *
 * ⚠️ A SECOND QUERY, NEVER A JOIN ON THE LIST. `/api/v1/boosts` is load-bearing
 * for Local Bitcoiners' publish decision (a dropped row there is a duplicate
 * note there), so its row set, order and cursor are left exactly as they were:
 * this reads `boost_credits` for the page's own event ids after the list is
 * read, and only ever ADDS the columns `CREDIT_ROW_COLS` names (credit_role,
 * credit_pct, credit_sats, other_*), which `boostRecord` publishes as
 * `credit` and boost-list.js#splitLineHtml prints. `sats` stays what the
 * booster sent. A failed read adds nothing and fails nothing.
 *
 * The row's own side is the credit whose `item_guid` is the row's: the
 * `boosts` row can sit on either side (the host-primary case), and both sides
 * can name one feed. A boost with any other shape (one credit, neither or
 * both item guids matching) gets no line rather than a guessed one. And none
 * of it counts anything: a person's figures still count each boost once, on
 * `boosts` (the rule at the top of this file). */
export const SPLIT_SIDES_SQL = `SELECT c.event_id, c.role, c.podcast_guid, c.item_guid, c.sats, c.pct,
         e.title AS e_title, p.title AS p_title, p.author AS p_author
    FROM boost_credits c
    LEFT JOIN episodes e ON e.item_guid = c.item_guid
    LEFT JOIN podcasts p ON p.podcast_guid = c.podcast_guid
   WHERE c.event_id IN (SELECT value FROM json_each(?))`;

export async function attachSplits(db, rows) {
  const list = Array.isArray(rows) ? rows : [];
  const ids = [...new Set(list.map((r) => r && r.event_id).filter((id) => typeof id === "string" && id))];
  if (!ids.length || !db) return list;
  let found;
  try {
    found = (await db.prepare(SPLIT_SIDES_SQL).bind(JSON.stringify(ids)).all()).results || [];
  } catch (err) {
    console.warn("[credited] split sides", err?.message || err);
    return list;
  }
  const byEvent = new Map();
  for (const c of found) {
    if (!byEvent.has(c.event_id)) byEvent.set(c.event_id, []);
    byEvent.get(c.event_id).push(c);
  }
  for (const r of list) {
    const sides = r && byEvent.get(r.event_id);
    if (!sides || sides.length !== 2 || r.item_guid == null) continue;
    const mine = sides.filter((c) => c.item_guid === r.item_guid);
    if (mine.length !== 1) continue;
    const self = mine[0];
    const other = sides.find((c) => c !== self);
    if (!["track", "host"].includes(self.role) || !["track", "host"].includes(other.role)) continue;
    r.credit_role = self.role;
    r.credit_pct = self.pct ?? null;
    r.credit_sats = self.sats ?? null;
    r.other_sats = other.sats ?? null;
    r.other_item = other.item_guid ?? null;
    r.other_guid = other.podcast_guid ?? null;
    r.other_title = other.e_title ?? null;
    r.other_show = other.p_title ?? null;
    r.other_author = other.p_author ?? null;
  }
  return list;
}

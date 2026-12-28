/* A board's last answer, kept in KV, served at once and refreshed behind the
 * reader (Reed, 2026-12-27: /charts was slow on a first visit, each board
 * waiting 0.2 to 1.9 s on D1 once the edge's 60-second copy had gone, as
 * measured on production that day).
 *
 * The rule is feed-rank.js's chartTable, which the chart strip has run since
 * 2026-09-07, lifted so the /charts boards can share it:
 *
 *   - a record under `freshSecs` old is the answer, with no D1 read;
 *   - an older one is served AS IS and recomputed through `waitUntil` (or
 *     awaited, with none), under a `:lock` key so a burst at expiry computes
 *     once, best-effort;
 *   - no record, or one `valid` refuses, is computed on the spot;
 *   - an answer `keep` refuses (a failed part, a week that is not the live
 *     one) is answered and never stored;
 *   - no KV: computed per call.
 *
 * The caller's key carries everything the answer depends on, the live week
 * included, so the Monday rollover is a miss and last week's board is never
 * served as this week's. `compute` resolves `{ body, cache, ... }`, the
 * endpoints' own shape; a hit answers `{ body, cache: hitCache }`.
 */
export async function servedStale(
  { kv = null, waitUntil = null } = {},
  key,
  compute,
  { freshSecs, keepSecs = 3600, lockSecs = 60, hitCache = 60, valid = () => true, keep = () => true } = {},
) {
  if (!kv) return compute();
  const store = async (background) => {
    if (background) {
      const lock = `${key}:lock`;
      if (await kv.get(lock).catch(() => null)) return null;
      await kv.put(lock, "1", { expirationTtl: lockSecs }).catch(() => {});
    }
    const out = await compute();
    if (out && out.body && keep(out)) {
      const rec = { t: Math.floor(Date.now() / 1000), body: out.body };
      await kv.put(key, JSON.stringify(rec), { expirationTtl: keepSecs }).catch((err) => {
        console.warn("[stale-kv] put failed", key, err);
      });
    }
    return out;
  };
  let hit = null;
  try {
    hit = await kv.get(key, { type: "json", cacheTtl: 60 });
  } catch (err) {
    console.warn("[stale-kv] get failed", key, err);
  }
  if (hit && hit.body && typeof hit.body === "object" && Number.isFinite(hit.t) && valid(hit.body)) {
    if (Math.floor(Date.now() / 1000) - hit.t > freshSecs) {
      const refresh = store(true).catch((err) => console.warn("[stale-kv] refresh failed", key, err));
      if (waitUntil) waitUntil(refresh); else await refresh;
    }
    return { body: hit.body, cache: hitCache };
  }
  return store(false);
}

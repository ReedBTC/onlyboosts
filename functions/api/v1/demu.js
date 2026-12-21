// GET /api/v1/demu — Boost Me Bitch's DeMu list, as OnlyBoosts' own copy.
//
//   200  { fetched_at, source, count, feeds: [feedGuid, ...] }
//   503  { error } only before the first good copy exists
//
// Reed, 2026-12-21, approving OnlyBoosts Radio's stations plan: a station's
// DeMu Only switch follows Chad's list as Chad curates it ("let him curate
// that for us"; Chad pointed Reed to this list himself). ⚠️ DEMU IS CHAD'S
// LIST, NEVER OUR RULE. His rule drops Wavlake, Fountain, Podhome and Epoch
// Radio by generator or host, plus albums he removes by hand, and it changed
// twice in December 2026; copying the list keeps us on his current answer,
// and re-deriving the rule here would drift from it.
//
// `feeds` is every album's `podcastGuid` (Podcast Index's podcast:guid, the
// index's own podcasts.podcast_guid), lowercased, deduplicated and sorted.
// Measured 2026-12-21: 544 albums, every one with a guid; 205 of the 1,059
// feeds on the all-time song chart are on it. `fetched_at` is when this copy
// was taken (unix seconds), so a reader can tell a stale copy.
//
// THE COPY. One KV record, written with no expiry, so the last good copy is
// never lost. It is refreshed when it is more than FRESH_SECS old, in the
// background (waitUntil) while the stale copy answers. ⚠️ A FAILED, UNANSWERED
// OR EMPTY FETCH NEVER REPLACES THE COPY: Chad's `answered: false` means "not
// loaded yet", never "there is no DeMu music" (his route says so), and an
// empty or unparseable answer is a fault on the way, not his curation. A
// `:lock` key held for RETRY_SECS bounds the upstream calls to one per half
// hour whatever happens, so his rate limit (30) never sees a burst and a
// failing site is not asked on every request. Phones never call his site;
// they call this, about once a day (OB-app).
//
// No KV bound (a local run without the binding): 503, never a fetch per
// request, which would put every caller's traffic on his site.
import { json, preflight } from "./_common.js";
import { headOf } from "../../_shared/head.js";
import { readBounded } from "../../_shared/podcast-index.js";

export const DEMU_SOURCE = "https://www.boostmebitch.com/api/demu";
export const DEMU_KEY = "demu:v1";
export const DEMU_LOCK = "demu:v1:lock";
export const FRESH_SECS = 6 * 3600;
export const RETRY_SECS = 1800;
const TIMEOUT_MS = 15000;
const MAX_BYTES = 4 * 1024 * 1024;
const GUID = /^[^\s"'<>]{1,512}$/;
const CACHE_SECS = 600;

export async function onRequestOptions({ request }) { return preflight(request); }

/** The KV namespace the chart cache uses (feed-rank.js#chartCacheOf). */
function kvOf(env) {
  const kv = env?.CHART_KV || env?.SIGN_RATELIMIT || null;
  return kv && typeof kv.get === "function" && typeof kv.put === "function" ? kv : null;
}

/** His list as `{ feeds, source_fetched_at }`, or null for anything short of
 *  a loaded, non-empty answer. Exported for the test. */
export function feedsOf(body) {
  if (!body || typeof body !== "object" || body.answered !== true || !Array.isArray(body.albums)) return null;
  const set = new Set();
  for (const a of body.albums) {
    const g = a && typeof a.podcastGuid === "string" ? a.podcastGuid.trim().toLowerCase() : "";
    if (g && GUID.test(g)) set.add(g);
  }
  if (!set.size) return null;
  const ms = Number(body.fetchedAt);
  return {
    feeds: [...set].sort(),
    source_fetched_at: Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : null,
  };
}

async function fetchList() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const resp = await fetch(DEMU_SOURCE, {
      headers: { Accept: "application/json", "User-Agent": "OnlyBoosts/1.0 (+https://onlyboosts.social)" },
      signal: ctrl.signal,
    });
    if (!resp.ok) return null;
    const text = await readBounded(resp, ctrl, MAX_BYTES);
    return text === null ? null : feedsOf(JSON.parse(text));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** One attempt, unless one ran in the last RETRY_SECS. The new record, or
 *  null with the stored copy untouched. */
async function refresh(kv, now) {
  if (await kv.get(DEMU_LOCK).catch(() => null)) return null;
  await kv.put(DEMU_LOCK, "1", { expirationTtl: RETRY_SECS }).catch(() => {});
  const list = await fetchList();
  if (!list) {
    console.warn("[api/demu] refresh failed; the last good copy stays");
    return null;
  }
  const rec = { fetched_at: now, ...list };
  await kv.put(DEMU_KEY, JSON.stringify(rec)).catch((err) => console.warn("[api/demu] put failed", err));
  return rec;
}

function answer(request, rec) {
  return json(request, {
    fetched_at: rec.fetched_at,
    source: DEMU_SOURCE,
    count: rec.feeds.length,
    feeds: rec.feeds,
  }, { cache: CACHE_SECS });
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const kv = kvOf(env);
  if (!kv) return json(request, { error: "DeMu list unavailable" }, { status: 503, cache: 0 });
  const now = Math.floor(Date.now() / 1000);
  let rec = null;
  try {
    rec = await kv.get(DEMU_KEY, { type: "json", cacheTtl: 60 });
  } catch (err) {
    console.warn("[api/demu] get failed", err);
  }
  if (rec && Array.isArray(rec.feeds) && rec.feeds.length && Number.isFinite(rec.fetched_at)) {
    if (now - rec.fetched_at > FRESH_SECS) {
      const job = refresh(kv, now).catch((err) => console.warn("[api/demu] refresh threw", err));
      if (typeof context.waitUntil === "function") context.waitUntil(job); else await job;
    }
    return answer(request, rec);
  }
  const fresh = await refresh(kv, now).catch(() => null);
  if (fresh) return answer(request, fresh);
  return json(request, { error: "DeMu list not copied yet; try again later" }, { status: 503, cache: 0 });
}

export const onRequestHead = headOf(onRequestGet);

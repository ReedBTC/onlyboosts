// Podcast Index auth, a bounded GET, and the catalogue layer every page uses
// to name a show or an episode nobody has boosted.
//
// THE FIRST CALLERS asked Podcast Index for text the collector does not store
// (/api/episode-meta's chapters and notes, /show's description) and treated a
// failure as "we learned nothing". Since 2026-12-11 the site also serves every
// show and episode Podcast Index has, the way Boost Me Bitch does (Reed's
// call): a page D1 cannot answer asks Podcast Index before it 404s. That half
// is "The Catalogue Layer" at the foot of this file, and it is where the three
// rules for asking Podcast Index live.
//
// ⚠️ /api/value KEEPS ITS OWN COPY OF THIS, DELIBERATELY. That endpoint
// resolves value blocks, where a wrong answer moves sats; a metadata lookup
// must never share a code path with it. The duplication is the boundary.

const PI_BASE = "https://api.podcastindex.org/api/1.0";

// The default is the one /api/episode-meta has always used. A caller on a
// page's render path passes its own, much shorter — see fetchShowNotes in
// functions/show/[guid].js, where this fetch is racing a reader's TTFB rather
// than filling a drawer after paint.
const DEFAULT_TIMEOUT_MS = 10_000;

async function sha1Hex(str) {
  const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Podcast Index auth: X-Auth-Key + X-Auth-Date + Authorization=sha1(key+secret+date).
// The keys are Cloudflare secrets and never reach the browser.
export async function piHeaders(key, secret, userAgent = "OnlyBoosts/1.0") {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    "User-Agent": userAgent,
    "X-Auth-Key": key,
    "X-Auth-Date": String(nowSec),
    Authorization: await sha1Hex(String(key) + String(secret) + String(nowSec)),
  };
}

/* One PI call. Returns the parsed body, or null for anything that is not a
 * clean answer — a non-2xx, a timeout, a body that will not parse, or a body
 * past `maxBytes`. The caller cannot tell those apart on purpose: every one of
 * them means the same thing to a surface that is additive, and collapsing them
 * here is what keeps that decision out of the callers.
 *
 * cacheEverything puts the response in the colo's cache for an hour, which is
 * what makes a per-request lookup affordable: the first reader of a show pays
 * the round trip and the rest of that hour's readers in the same colo do not.
 *
 * `maxBytes` is the bounded read every upstream fetch here is held to (see
 * CLAUDE.md, "Pages Functions bound every upstream fetch"). The body is
 * streamed and abandoned the moment it passes the cap, because resp.json()
 * buffers the whole thing before anything can be measured. The two lookups
 * that predate the option answer a single record each and pass none; the
 * catalogue lookup (/api/catalogue) answers with up to a thousand and passes
 * one. A capped body is a null like any other miss.
 */
export async function piGet(path, headers, { timeoutMs = DEFAULT_TIMEOUT_MS, cacheTtl = 3600, maxBytes = 0 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(PI_BASE + path, {
      headers,
      // ⚠️ ONLY A 2xx IS KEPT (2026-12-11). A bare cacheTtl kept every status
      // for the hour, so one 429 or 502 from Podcast Index answered that
      // colo's readers as a miss until it expired. Podcast Index answers "no
      // such feed" with a 200 and an empty record, so the answers worth
      // keeping are all 2xx; an error is asked again on the next request.
      cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": cacheTtl, "300-599": -1 } },
      signal: ctrl.signal,
    });
    if (!resp.ok) return null;
    if (!maxBytes) return await resp.json();
    const text = await readBounded(resp, ctrl, maxBytes);
    return text === null ? null : JSON.parse(text);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Stream the body, bailing once cumulative bytes exceed the cap. The same shape
// as readBounded() in functions/api/data/[[path]].js, which is the reference.
export async function readBounded(resp, ctrl, maxBytes) {
  const reader = resp.body?.getReader?.();
  if (!reader) {
    const text = await resp.text();
    return text.length > maxBytes ? null : text;
  }
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try { ctrl.abort(); } catch {}
      try { reader.cancel(); } catch {}
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return new TextDecoder().decode(out);
}

/* ── The Catalogue Layer ──────────────────────────────────────────────────────
 *
 * D1 holds what has been boosted. Everything else Podcast Index knows is served
 * live through here (Reed, 2026-12-11): /show and /episode for a show or an
 * episode with no boost yet, the names on a favorites list, the Podcast Index
 * search. Three rules, each learned the hard way by someone:
 *
 *   1. A FEW AT A TIME. Podcast Index rate-limits a key, and a rate-limited
 *      lookup reads exactly like "no such feed". The collector asks 4 at a time
 *      for that reason (onlyboosts_globalscan.py, "concurrent PI sweeps get
 *      rate-limited into silent failures"), and Boost Me Bitch measured an
 *      unbounded burst of 99 resolving "4 of 228, the SAME 4 every session".
 *      PI_FANOUT is the collector's number.
 *
 *   2. ASK ONCE. A show's name and artwork change rarely, so a lookup is kept
 *      in the colo's cache (the Cache API, which costs nothing: no KV write, no
 *      D1 row) for a day, and a "Podcast Index has no such feed" for six hours.
 *      A GET is also kept by the fetch itself (piGet); a POST is not, which is
 *      why the batch lookup keeps its answers per guid here.
 *
 *   3. "COULD NOT ASK" IS NEVER "NOT FOUND". Every lookup here answers in three
 *      states: the record, `null` (Podcast Index answered and has no such
 *      thing), or `undefined` (a timeout, an error, a rate limit, or a budget
 *      spent). Only `null` may be cached or shown as a miss; `undefined` is asked
 *      again by the next request, and a page says "try again", never "no such
 *      show".
 */

export const PI_FANOUT = 4;

// `/podcasts/batch/byguid` answers at most 25 feeds a request; Boost Me Bitch
// measured 30, 50 and 100, and every one stopped at 26 (lib/pi.ts).
export const PI_BATCH = 25;

const FOUND_TTL = 24 * 3600;
const MISS_TTL = 6 * 3600;

// The cache keys live under the site's own origin on a path nothing serves.
// The Cache API is per colo and does nothing on a *.pages.dev host, where every
// lookup simply goes to Podcast Index.
const CACHE_ROOT = "https://onlyboosts.social/__pi-cache/";

/* ⚠️ THE EXCLUSION LIST GATES THIS LAYER TOO. `excludes.json` keeps a show
 * or episode off every published surface, and the collector keeps it out of
 * D1, so an excluded guid is exactly a D1 miss: without this check the miss
 * would fall through to a Podcast Index page. An excluded guid answers `null`
 * here (no such thing), the same as Podcast Index saying it has none. The
 * file is a static asset, read once an isolate every five minutes; an
 * unreadable file excludes nothing and is not remembered. */
const EXCLUDES_TTL_MS = 5 * 60 * 1000;
let excludesMemo = null;
let excludesAt = 0;
export async function excludedGuids(env) {
  if (excludesMemo && Date.now() - excludesAt < EXCLUDES_TTL_MS) return excludesMemo;
  const out = new Set();
  try {
    const r = await env?.ASSETS?.fetch(new Request("https://onlyboosts.social/excludes.json"));
    if (!r?.ok) return out;
    const data = await r.json();
    for (const list of ["shows", "episodes"]) {
      for (const e of Array.isArray(data?.[list]) ? data[list] : []) {
        if (typeof e?.guid === "string" && e.guid) out.add(e.guid);
      }
    }
  } catch {
    return out;
  }
  excludesMemo = out;
  excludesAt = Date.now();
  return out;
}

/** The Podcast Index credentials, or null when the deployment has none. */
export function piCreds(env) {
  const key = env?.PODCAST_INDEX_KEY;
  const secret = env?.PODCAST_INDEX_SECRET;
  return key && secret ? { key, secret } : null;
}

/** Run `fn` over `items`, at most `limit` at a time, results in input order. */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

function cacheKey(kind, id) {
  return new Request(CACHE_ROOT + kind + "/" + encodeURIComponent(id));
}

// `undefined` when there is no entry (or no cache); otherwise the stored value,
// which may be null (a remembered "Podcast Index has no such thing").
async function cacheRead(kind, id) {
  try {
    const c = globalThis.caches?.default;
    if (!c) return undefined;
    const r = await c.match(cacheKey(kind, id));
    if (!r) return undefined;
    const j = await r.json();
    return j && "v" in j ? j.v : undefined;
  } catch {
    return undefined;
  }
}

function cacheWrite(kind, id, value, waitUntil) {
  if (value === undefined) return; // rule 3: a failure is never remembered
  const c = globalThis.caches?.default;
  if (!c) return;
  const ttl = value === null ? MISS_TTL : FOUND_TTL;
  const p = c.put(cacheKey(kind, id), new Response(JSON.stringify({ v: value }), {
    headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${ttl}` },
  })).catch(() => {});
  if (typeof waitUntil === "function") waitUntil(p);
}

/* A Podcast Index feed record → the `podcasts` row shape the pages already
 * render (D1's column names), plus what only Podcast Index knows. The figures
 * are absent rather than zero: a show nobody has boosted HAS no figures here,
 * and no page may print "0 sats" for one. */
export function showFromPi(f, guid) {
  if (!f || typeof f !== "object" || Array.isArray(f)) return null;
  const title = typeof f.title === "string" ? f.title.trim() : "";
  if (!title) return null;
  const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const image = str(f.image) || str(f.artwork);
  const artwork = str(f.artwork);
  return {
    podcast_guid: str(f.podcastGuid) || guid,
    title,
    image,
    artwork: artwork && artwork !== image ? artwork : null,
    feed_url: str(f.url),
    medium: str(f.medium),
    author: str(f.author),
    description: typeof f.description === "string" ? f.description : null,
    language: str(f.language),
    pi_id: Number.isInteger(f.id) ? f.id : null,
    // The collector's `podcasts.newest_item_ts` is this same field.
    newest_item_ts: Number(f.newestItemPubdate) > 0 ? Number(f.newestItemPubdate) : null,
    // Whether the feed has a value block, where the record says: `value` on a
    // lookup, `valueBlock` (a JSON string or null) on the batch. null when the
    // record does not say, which is not "no".
    has_value: "value" in f
      ? !!(f.value && typeof f.value === "object" && Array.isArray(f.value.destinations) && f.value.destinations.length)
      : "valueBlock" in f ? !!f.valueBlock : null,
  };
}

/* An episode record → the `episodes` row shape /episode renders. */
export function episodeFromPi(e, podcastGuid, itemGuid = null) {
  if (!e || typeof e !== "object" || Array.isArray(e)) return null;
  const title = typeof e.title === "string" ? e.title.trim() : "";
  if (!title) return null;
  const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const int = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : null);
  return {
    item_guid: str(e.guid) || itemGuid,
    podcast_guid: str(e.podcastGuid) || podcastGuid || null,
    title,
    image: str(e.image) || str(e.feedImage),
    published: int(e.datePublished),
    duration: int(e.duration),
    episode_number: int(e.episode),
    enclosure_url: str(e.enclosureUrl),
    description: typeof e.description === "string" ? e.description : null,
    feed_id: int(e.feedId),
  };
}

/**
 * One show, by its podcast:guid, with the full description. Three states:
 * the row, null (Podcast Index has no feed under this guid), undefined (could
 * not ask). The same URL /show's description fetch has always used, so the
 * fetch cache is shared between the two.
 */
export async function piShowByGuid(env, guid, { timeoutMs = 2500, ua = "OnlyBoosts-ShowPage/1.0" } = {}) {
  const creds = piCreds(env);
  if (!creds || !guid) return undefined;
  if ((await excludedGuids(env)).has(guid)) return null;
  const headers = await piHeaders(creds.key, creds.secret, ua);
  const r = await piGet(`/podcasts/byguid?fulltext&guid=${encodeURIComponent(guid)}`, headers, { timeoutMs, cacheTtl: FOUND_TTL, maxBytes: 512 * 1024 });
  if (!r || typeof r !== "object") return undefined;
  return showFromPi(r.feed, guid);
}

/**
 * One episode, by its item guid under its show. Podcast Index cannot find an
 * episode by its guid alone; it needs the show, which is why a link to an
 * episode page D1 does not hold carries `?show=<podcast-guid>`. Three states,
 * as above. The URL is /api/episode-meta's, so the page's render warms the
 * cache for the chapters fetch that follows it in the browser.
 */
export async function piEpisodeByGuid(env, itemGuid, podcastGuid, { timeoutMs = 2500, ua = "OnlyBoosts-EpisodePage/1.0" } = {}) {
  const creds = piCreds(env);
  if (!creds || !itemGuid || !podcastGuid) return undefined;
  const excluded = await excludedGuids(env);
  if (excluded.has(itemGuid) || excluded.has(podcastGuid)) return null;
  const headers = await piHeaders(creds.key, creds.secret, ua);
  const r = await piGet(
    `/episodes/byguid?fulltext&guid=${encodeURIComponent(itemGuid)}&podcastguid=${encodeURIComponent(podcastGuid)}`,
    headers, { timeoutMs, cacheTtl: FOUND_TTL, maxBytes: 512 * 1024 },
  );
  if (!r || typeof r !== "object") return undefined;
  return episodeFromPi(r.episode, podcastGuid, itemGuid);
}

async function piPostJson(path, headers, body, { timeoutMs, maxBytes }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(PI_BASE + path, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!resp.ok) return null;
    const text = await readBounded(resp, ctrl, maxBytes);
    return text === null ? null : JSON.parse(text);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Many shows by podcast:guid, for a list (a member's follows, an OPML file).
 * Answers a Map of guid → row | null; a guid absent from the Map could not be
 * asked this time (rule 3), and the caller says so rather than calling it
 * unknown.
 *
 * Cache first; then `/podcasts/batch/byguid` in chunks of 25, PI_FANOUT at a
 * time, at most `maxBatches` of them; then a plain `/podcasts/byguid` for any
 * guid the batch did not name, at most `maxSingles`. The second pass is what
 * makes a batch answer trustworthy as a miss: only the single lookup's
 * "nothing under this guid" is remembered as one.
 */
export async function piShowsByGuid(env, guids, {
  ua = "OnlyBoosts-Lists/1.0", timeoutMs = 5000, maxBatches = 20, maxSingles = 24, waitUntil,
} = {}) {
  const out = new Map();
  const excluded = await excludedGuids(env);
  const want = [];
  for (const g of new Set((guids || []).filter((g) => typeof g === "string" && g))) {
    if (excluded.has(g)) out.set(g, null);
    else want.push(g);
  }
  if (!want.length) return out;

  const cached = await Promise.all(want.map((g) => cacheRead("show", g)));
  const todo = [];
  want.forEach((g, i) => (cached[i] === undefined ? todo.push(g) : out.set(g, cached[i])));

  const creds = piCreds(env);
  if (!todo.length || !creds) return out;
  const headers = await piHeaders(creds.key, creds.secret, ua);

  const chunks = [];
  for (let i = 0; i < todo.length && chunks.length < maxBatches; i += PI_BATCH) chunks.push(todo.slice(i, i + PI_BATCH));
  const answers = await mapLimit(chunks, PI_FANOUT, (chunk) =>
    piPostJson("/podcasts/batch/byguid", headers, chunk, { timeoutMs, maxBytes: 4 * 1024 * 1024 }));

  const lower = new Map(todo.map((g) => [g.toLowerCase(), g]));
  const unnamed = [];
  chunks.forEach((chunk, n) => {
    const feeds = Array.isArray(answers[n]?.feeds) ? answers[n].feeds : null;
    const named = new Set();
    for (const f of feeds || []) {
      const g = typeof f?.podcastGuid === "string" ? lower.get(f.podcastGuid.toLowerCase()) : null;
      const row = g ? showFromPi(f, g) : null;
      if (!g || !row) continue;
      named.add(g);
      out.set(g, row);
      cacheWrite("show", g, row, waitUntil);
    }
    for (const g of chunk) if (!named.has(g)) unnamed.push(g);
  });

  // The batch's silence is not an answer; ask those one at a time.
  const singles = unnamed.slice(0, maxSingles);
  const one = await mapLimit(singles, PI_FANOUT, async (g) => {
    const r = await piGet(`/podcasts/byguid?guid=${encodeURIComponent(g)}`, headers, { timeoutMs, cacheTtl: FOUND_TTL, maxBytes: 256 * 1024 });
    if (!r || typeof r !== "object") return undefined;
    return showFromPi(r.feed, g);
  });
  singles.forEach((g, i) => {
    if (one[i] === undefined) return;
    out.set(g, one[i]);
    cacheWrite("show", g, one[i], waitUntil);
  });
  return out;
}

/**
 * Many episodes, each by [podcastGuid, itemGuid]. One lookup per pair (there
 * is no batch for episodes), PI_FANOUT at a time, at most `max`; a Map keyed
 * "feed|item" in the same three states.
 */
export async function piEpisodesByGuid(env, pairs, { ua = "OnlyBoosts-Lists/1.0", timeoutMs = 5000, max = 40, waitUntil } = {}) {
  const out = new Map();
  const excluded = await excludedGuids(env);
  const want = [];
  const seen = new Set();
  for (const p of pairs || []) {
    if (!Array.isArray(p) || typeof p[0] !== "string" || typeof p[1] !== "string" || !p[0] || !p[1]) continue;
    const k = p[0] + "|" + p[1];
    if (seen.has(k)) continue;
    seen.add(k);
    if (excluded.has(p[0]) || excluded.has(p[1])) { out.set(k, null); continue; }
    want.push([p[0], p[1], k]);
  }
  if (!want.length) return out;

  const cached = await Promise.all(want.map((w) => cacheRead("episode", w[2])));
  const todo = [];
  want.forEach((w, i) => (cached[i] === undefined ? todo.push(w) : out.set(w[2], cached[i])));

  const creds = piCreds(env);
  if (!todo.length || !creds) return out;
  const headers = await piHeaders(creds.key, creds.secret, ua);
  const asked = todo.slice(0, max);
  const got = await mapLimit(asked, PI_FANOUT, async ([feed, item]) => {
    const r = await piGet(`/episodes/byguid?guid=${encodeURIComponent(item)}&podcastguid=${encodeURIComponent(feed)}`,
      headers, { timeoutMs, cacheTtl: FOUND_TTL, maxBytes: 256 * 1024 });
    if (!r || typeof r !== "object") return undefined;
    return episodeFromPi(r.episode, feed, item);
  });
  asked.forEach((w, i) => {
    if (got[i] === undefined) return;
    out.set(w[2], got[i]);
    cacheWrite("episode", w[2], got[i], waitUntil);
  });
  return out;
}

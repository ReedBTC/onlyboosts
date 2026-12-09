// /thumb/<kind>?id=<id>&h=<hash>: a 480px square WebP of one subject's
// artwork, made by Cloudflare Image Transformations (switched on for the zone
// 2026-12-09). The rail tiles and the carousel ask for it first; the reasoning
// is in assets/js/cover-art.js (Thumbnails) and docs/show-artwork.md.
//
// ⚠️ A SUBJECT, NEVER AN ADDRESS. The picture is read from D1 by the subject's
// key and must hash to `h`; a URL on the query string would make this an open
// resizer on the site's allowance, which the booster share card refused too.
//
// ⚠️ EVERY "NO" IS A 404 THE TILE GETS PAST. No row, no matching picture, a
// dead or oversized source, the month's free resizes used up: 404, cached an
// hour, and the browser moves on to the picture itself. Only a malformed
// request is a 400, and a D1 failure a 503 that is never cached.
//
// ⚠️ THE ZONE'S CACHE RULE CARRIES /thumb/ (2026-12-09, Reed's go), so a
// thumbnail runs this Function about once a week per Cloudflare location
// rather than once per view. Without it each tile on each page view is a
// Functions request against the free plan's 100,000 a day.
import { headOf } from "../_shared/head.js";
import { THUMB_SIZE, THUMB_KINDS, artHash, httpsUrl } from "../../assets/js/cover-art.js";

const TIMEOUT_MS = 8000;
const MAX_BYTES = 1_500_000;
const WEEK = 7 * 24 * 3600;
const HOUR = 3600;

// Each kind's pictures, in the order its tiles use them.
const PICTURES = {
  podcast: ["SELECT image, artwork FROM podcasts WHERE podcast_guid = ?", (r) => [r.image, r.artwork]],
  episode: [
    "SELECT e.image AS image, p.image AS p_image, p.artwork AS artwork FROM episodes e LEFT JOIN podcasts p ON p.podcast_guid = e.podcast_guid WHERE e.item_guid = ?",
    (r) => [r.image, r.p_image, r.artwork],
  ],
  artist: ["SELECT image, artwork FROM publishers WHERE publisher_guid = ?", (r) => [r.image, r.artwork]],
  member: ["SELECT picture FROM profiles WHERE pubkey = ?", (r) => [r.picture]],
};

function none(status, maxAge = 0) {
  return new Response(null, {
    status,
    headers: { "Cache-Control": maxAge ? `public, max-age=${maxAge}` : "no-store" },
  });
}

/** The subject's picture whose https address hashes to `h`, or null. */
export function pickPicture(kind, row, h) {
  if (!row || !PICTURES[kind]) return null;
  for (const raw of PICTURES[kind][1](row)) {
    const u = httpsUrl(raw);
    if (typeof u !== "string" || !u.startsWith("https://") || u.length > 2048) continue;
    let parsed;
    try { parsed = new URL(u); } catch { continue; }
    if (parsed.username || parsed.password) continue;
    if (artHash(u) === h) return u;
  }
  return null;
}

export async function onRequestGet({ request, env, params }) {
  const kind = String(params?.kind || "");
  const q = new URL(request.url).searchParams;
  const id = (q.get("id") || "").trim();
  const h = q.get("h") || "";
  if (!THUMB_KINDS.includes(kind) || !PICTURES[kind]) return none(400);
  if (!id || id.length > 400 || !/^[0-9a-f]{8}$/.test(h)) return none(400);
  if (kind === "member" && !/^[0-9a-f]{64}$/.test(id)) return none(400);
  if (!env?.DB) return none(503);

  let row;
  try {
    row = await env.DB.prepare(PICTURES[kind][0]).bind(id).first();
  } catch {
    return none(503);
  }
  const src = pickPicture(kind, row, h);
  if (!src) return none(404, HOUR);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(src, {
      headers: { Accept: "image/*" },
      cf: { image: { width: THUMB_SIZE, height: THUMB_SIZE, fit: "cover", format: "webp", quality: 80, metadata: "none" } },
      signal: ctrl.signal,
      redirect: "follow",
    });
    // A resize that happened answers WebP. Anything else (an error page, the
    // original passed through, a 9422 once the free allowance is spent) is
    // a picture the browser should fetch itself.
    if (!res.ok || !(res.headers.get("content-type") || "").startsWith("image/webp")) return none(404, HOUR);
    const declared = Number(res.headers.get("content-length") || 0);
    if (declared > MAX_BYTES) return none(404, HOUR);
    const reader = res.body?.getReader?.();
    if (!reader) return none(404, HOUR);
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_BYTES) { try { reader.cancel(); } catch {} return none(404, HOUR); }
      chunks.push(value);
    }
    const buf = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
    return new Response(buf, {
      status: 200,
      headers: {
        "Content-Type": "image/webp",
        "Cache-Control": `public, max-age=${WEEK}`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return none(404, HOUR);
  } finally {
    clearTimeout(timer);
  }
}

export const onRequestHead = headOf(onRequestGet);

// NIP-98 HTTP auth: a request signed by a Nostr key, checked at the edge.
//
// The feedback endpoints are the first Functions to need WHO is asking
// rather than what (docs/feedback.md). The member's signer signs a kind 27235
// event naming the exact URL, the method and, for a body, its sha256; the
// widget sends it as `Authorization: Nostr <base64 of the event>`. Nothing
// here is a session: every request carries its own proof, and the proof is
// good for one request only.
//
// What a valid header proves, and nothing more: the holder of this pubkey's
// key (or a signer acting for it) asked for THIS method on THIS URL with THIS
// body within the last five minutes, and has not asked with the same event
// before. Signer apps show the kind as an HTTP auth prompt; the widget asks
// for it by kind in a remote signer's perms (SIGNER_PERM_KINDS), and the
// page's own `signEvent` refuses it, so a script on the page cannot mint one.
import { verifyEvent } from "./nostr-sign.js";

export const NIP98_KIND = 27235;
// The clock window either side of now. NIP-98 suggests a minute; a phone's
// remote signer can sit on a prompt longer than that.
export const NIP98_SKEW_SECS = 300;
// How long a used event id is remembered: past the window either side, so an
// event cannot be replayed while its timestamp would still pass.
export const NIP98_REPLAY_TTL_SECS = 900;

const HEX64 = /^[0-9a-f]{64}$/;

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text)));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The event inside an `Authorization: Nostr <base64>` header, or null. */
export function decodeAuthHeader(header) {
  if (typeof header !== "string") return null;
  const m = /^Nostr\s+([A-Za-z0-9+/=_-]+)$/.exec(header.trim());
  if (!m || m[1].length > 8000) return null;
  try {
    const b64 = m[1].replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const ev = JSON.parse(new TextDecoder().decode(bytes));
    return ev && typeof ev === "object" && !Array.isArray(ev) ? ev : null;
  } catch {
    return null;
  }
}

function tagValue(ev, name) {
  const t = Array.isArray(ev.tags) ? ev.tags.find((x) => Array.isArray(x) && x[0] === name) : null;
  return t && typeof t[1] === "string" ? t[1] : null;
}

function sameUrl(a, b) {
  try { return new URL(a).href === new URL(b).href; } catch { return false; }
}

const fail = (status, error) => ({ ok: false, status, error });

/**
 * Check a request's NIP-98 header. `body` is the raw request body as read
 * (POST), or null. `kv` records the event id so it is good once; without a
 * KV the check refuses rather than accept a replayable proof.
 *
 * Answers { ok: true, pubkey, id } or { ok: false, status, error }.
 */
export async function verifyNip98(request, { body = null, kv = null, now = Date.now() } = {}) {
  const ev = decodeAuthHeader(request.headers.get("Authorization"));
  if (!ev) return fail(401, "Sign in to continue.");
  if (ev.kind !== NIP98_KIND) return fail(401, "That is not a request signature.");
  if (typeof ev.pubkey !== "string" || !HEX64.test(ev.pubkey)) return fail(401, "The signature names no key.");
  let valid = false;
  try { valid = verifyEvent(ev); } catch { valid = false; }
  if (!valid) return fail(401, "The signature does not verify.");
  const t = Number(ev.created_at);
  if (!Number.isFinite(t) || Math.abs(now / 1000 - t) > NIP98_SKEW_SECS) {
    return fail(401, "The signature is out of date. Check your device's clock and try again.");
  }
  if (!sameUrl(tagValue(ev, "u"), request.url)) return fail(401, "The signature is for a different address.");
  if ((tagValue(ev, "method") || "").toUpperCase() !== request.method.toUpperCase()) {
    return fail(401, "The signature is for a different kind of request.");
  }
  if (body != null) {
    const want = await sha256Hex(body);
    if (tagValue(ev, "payload") !== want) return fail(401, "The signature does not match what was sent.");
  }
  if (!kv) return fail(503, "Not available right now.");
  const seenKey = `nip98:seen:${ev.id}`;
  if (await kv.get(seenKey)) return fail(401, "That signature was already used. Try again.");
  await kv.put(seenKey, "1", { expirationTtl: NIP98_REPLAY_TTL_SECS });
  return { ok: true, pubkey: ev.pubkey, id: ev.id };
}

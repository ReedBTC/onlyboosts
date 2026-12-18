// /api/feedback: a member sends feedback (POST); the site's owner reads it
// (GET). Both are signed with NIP-98 (functions/_shared/nip98.js), and the
// design record is docs/feedback.md.
//
// ⚠️ PRIVATE, SO NO CORS AND NO CACHE. Neither answer carries an
// Access-Control-Allow-Origin, so no other origin can read one; both are
// `no-store`; and the service worker leaves `/api/feedback` alone
// (`isPrivateFeedbackRequest` in sw.js), so the reader's copy never sits in a
// browser cache either.
//
// ⚠️ ANY SIGNED-IN MEMBER MAY SEND. The invitation (the nav's Share Feedback
// button) is what is limited to members who have boosted from the site; the
// form is not, and a signature plus the daily limit is what holds it.
import { headOf } from "../../_shared/head.js";
import { verifyNip98 } from "../../_shared/nip98.js";
import {
  FEEDBACK_READERS, FEEDBACK_BODY_MAX, FEEDBACK_DAILY_LIMIT, FEEDBACK_READ_CAP, ENTRY_PREFIX,
  feedbackKvOf, buildEntry, entryKey, utcDay, readSlots, bookedKey, slotsWithBookings,
} from "../../_shared/feedback.js";

function reply(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  });
}

export async function onRequestPost({ request, env }) {
  const kv = feedbackKvOf(env);
  if (!kv) return reply({ error: "Feedback is not available right now." }, 503);
  const declared = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > FEEDBACK_BODY_MAX) return reply({ error: "That is too long to send." }, 413);
  const body = await request.text();
  if (body.length > FEEDBACK_BODY_MAX) return reply({ error: "That is too long to send." }, 413);

  const auth = await verifyNip98(request, { body, kv });
  if (!auth.ok) return reply({ error: auth.error }, auth.status);

  let data;
  try { data = JSON.parse(body); } catch { return reply({ error: "Nothing was sent." }, 400); }
  const ts = Date.now();
  const built = buildEntry(data, { pubkey: auth.pubkey, id: auth.id, ts, host: new URL(request.url).host });
  if (built.error) return reply({ error: built.error }, 400);

  const countKey = `feedback:count:${auth.pubkey}:${utcDay(ts)}`;
  const sent = Number(await kv.get(countKey)) || 0;
  if (sent >= FEEDBACK_DAILY_LIMIT) {
    return reply({ error: "That is the most feedback one account can send in a day. Thank you; try again tomorrow." }, 429);
  }
  const entry = built.entry;
  if (entry.type === "call") {
    const refused = await bookSlot(kv, entry, ts);
    if (refused) return reply({ error: refused, refresh: true }, 409);
  }
  await kv.put(countKey, String(sent + 1), { expirationTtl: 2 * 86400 });
  await kv.put(entryKey(ts, auth.id), JSON.stringify(entry));
  return reply(entry.type === "call" ? { ok: true, start: entry.call.start, minutes: entry.call.minutes } : { ok: true });
}

/**
 * Take the time a call asks for, or say why not. The time must be one Reed
 * offers, still ahead, and not already taken; it is then marked taken under
 * its own key until a week after it, and the entry carries the slot's length.
 *
 * ⚠️ KV HAS NO TRANSACTION. Two members pressing Book on the same time in
 * the same second, at different Cloudflare locations, could both be told yes;
 * the read-back below narrows that to the moment the two writes cross. Both
 * bookings land in the inbox either way, so Reed sees the clash and writes to
 * one of them. At a handful of calls a week this is the honest trade.
 */
export async function bookSlot(kv, entry, now) {
  const start = entry.call.start;
  const slot = (await readSlots(kv)).find((x) => x.start === start);
  if (!slot) return "That time is no longer offered. Pick another from the list.";
  if (Date.parse(start) <= now) return "That time has already passed. Pick another from the list.";
  const key = bookedKey(start);
  if (await kv.get(key)) return "Someone just took that time. Pick another from the list.";
  const until = Math.max(60, Math.floor((Date.parse(start) - now) / 1000) + 7 * 86400);
  await kv.put(key, JSON.stringify({ id: entry.id, pubkey: entry.pubkey }), { expirationTtl: until });
  try {
    const mark = JSON.parse((await kv.get(key)) || "{}");
    if (mark.id && mark.id !== entry.id) return "Someone just took that time. Pick another from the list.";
  } catch { /* an unreadable mark is ours; the write above succeeded */ }
  entry.call.minutes = slot.minutes;
  return null;
}

/** Every stored entry, newest first, for a reader. */
export async function readEntries(kv, cap = FEEDBACK_READ_CAP) {
  const names = [];
  let cursor;
  let truncated = false;
  for (;;) {
    const page = await kv.list({ prefix: ENTRY_PREFIX, cursor });
    for (const k of page.keys || []) names.push(k.name);
    if (page.list_complete || !page.cursor) break;
    if (names.length >= cap) { truncated = true; break; }
    cursor = page.cursor;
  }
  names.sort().reverse();
  if (names.length > cap) { names.length = cap; truncated = true; }
  const entries = [];
  for (let i = 0; i < names.length; i += 50) {
    const batch = await Promise.all(names.slice(i, i + 50).map((n) => kv.get(n)));
    for (const raw of batch) {
      if (!raw) continue;
      try { entries.push(JSON.parse(raw)); } catch { /* a damaged entry is skipped, not fatal */ }
    }
  }
  return { entries, truncated };
}

export async function onRequestGet({ request, env }) {
  const kv = feedbackKvOf(env);
  if (!kv) return reply({ error: "Feedback is not available right now." }, 503);
  if (typeof kv.list !== "function") return reply({ error: "Feedback is not available right now." }, 503);
  const auth = await verifyNip98(request, { kv });
  if (!auth.ok) return reply({ error: auth.error }, auth.status);
  if (!FEEDBACK_READERS.has(auth.pubkey)) return reply({ error: "This page is for the site's owner." }, 403);
  const { entries, truncated } = await readEntries(kv);
  const slots = await slotsWithBookings(kv);
  return reply({ count: entries.length, truncated, entries, slots });
}

export const onRequestHead = headOf(onRequestGet);

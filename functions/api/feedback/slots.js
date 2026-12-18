// /api/feedback/slots: the times Reed offers for a call (docs/feedback.md,
// Book a Call With Reed).
//
//   GET  public: the times still open (ahead of now, not booked), and nothing
//        about who booked any of them. no-store, so a time taken a moment ago
//        is never offered again from a cache; the service worker leaves the
//        path alone too (isPrivateFeedbackRequest).
//   PUT  readers only, NIP-98 signed with the body's hash: replace the whole
//        list with { slots: [{ start, minutes }] }, cleaned (cleanSlots). A
//        booked time removed from the list keeps its booking in the inbox.
import { headOf } from "../../_shared/head.js";
import { verifyNip98 } from "../../_shared/nip98.js";
import { FEEDBACK_READERS, FEEDBACK_BODY_MAX, SLOTS_KEY, feedbackKvOf, cleanSlots, openSlots, slotsWithBookings } from "../../_shared/feedback.js";

function reply(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  });
}

export async function onRequestGet({ env }) {
  const kv = feedbackKvOf(env);
  if (!kv) return reply({ error: "Booking is not available right now." }, 503);
  return reply({ slots: await openSlots(kv) });
}

export const onRequestHead = headOf(onRequestGet);

export async function onRequestPut({ request, env }) {
  const kv = feedbackKvOf(env);
  if (!kv) return reply({ error: "Booking is not available right now." }, 503);
  const body = await request.text();
  if (body.length > FEEDBACK_BODY_MAX) return reply({ error: "That is too long to save." }, 413);
  const auth = await verifyNip98(request, { body, kv });
  if (!auth.ok) return reply({ error: auth.error }, auth.status);
  if (!FEEDBACK_READERS.has(auth.pubkey)) return reply({ error: "Only the site's owner can change the times." }, 403);
  let data;
  try { data = JSON.parse(body); } catch { return reply({ error: "Nothing was sent." }, 400); }
  if (!Array.isArray(data?.slots)) return reply({ error: "Send the times as a list." }, 400);
  await kv.put(SLOTS_KEY, JSON.stringify(cleanSlots(data.slots)));
  return reply({ slots: await slotsWithBookings(kv) });
}

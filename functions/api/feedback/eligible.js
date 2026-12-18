// GET /api/feedback/eligible?pubkey=<hex|npub>: is this member invited to
// share feedback (docs/feedback.md)?
//
// The invitation goes to members who have sent at least one boost from this
// site (Reed, 2026-12-18), and to the store's readers so they can see what
// members see. The answer is a public fact about public notes, so it is
// cacheable; the browser also keeps a yes for good and a no for a UTC day
// (assets/js/feedback-nudge.js), so a member costs this one indexed read
// about once a day at most, and nothing at all once invited.
//
// ⚠️ NO LOGIN IS COUNTED, HERE OR ANYWHERE. Whether someone signs in, and how
// often, is not recorded by the site; Reed asked whether it could be and
// leaned against knowing, so the boost rule stands.
import { json, preflight, toHexPubkey } from "../v1/_common.js";
import { headOf } from "../../_shared/head.js";
import { FEEDBACK_READERS, FEEDBACK_BOT, ELIGIBLE_SQL } from "../../_shared/feedback.js";

export async function onRequestOptions({ request }) { return preflight(request); }

/** The answer for one hex pubkey, given a D1 handle. Exported for the test. */
export async function isEligible(db, pubkey) {
  if (pubkey === FEEDBACK_BOT) return false;
  if (FEEDBACK_READERS.has(pubkey)) return true;
  const row = await db.prepare(ELIGIBLE_SQL).bind(pubkey).first();
  return !!row;
}

export async function onRequestGet({ request, env }) {
  const pubkey = toHexPubkey(new URL(request.url).searchParams.get("pubkey"));
  if (!pubkey) return json(request, { error: "pubkey must be an npub or 64 hex characters" }, { status: 400, cache: 3600 });
  if (!env.DB) return json(request, { error: "index unavailable" }, { status: 503, cache: 0 });
  const eligible = await isEligible(env.DB, pubkey);
  return json(request, { eligible }, { cache: eligible ? 86400 : 600 });
}

export const onRequestHead = headOf(onRequestGet);

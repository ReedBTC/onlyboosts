// The feedback store: who may read it, where it lives, and what an entry is.
// The design record is docs/feedback.md.
//
// ⚠️ FEEDBACK IS PRIVATE AND NOTHING HERE PUBLISHES IT. The bug report is a
// kind 1 note that the watcher turns into a public GitHub issue; feedback is
// the opposite by design. It is posted to the site's own endpoint, kept in
// KV, and handed back only to a request signed by a key in FEEDBACK_READERS.
// No relay, no D1 table (D1 is the public index), no cache.
import { cleanAnswers } from "../../assets/js/feedback-questions.js";

// The keys whose signed request may read every entry: Reed's own (the `_`
// name in /.well-known/nostr.json) and the site's.
export const FEEDBACK_READERS = new Set([
  "32092ec1a258c9f2c11a9a5bb53b127ca20941f1803dd7f6715050ff8e9fd13a",
  "9edbee5534cba129e9c1a89a50e2b29f5abdff9d9a6fb521e61906d477d9f18c",
]);

// The site's boost bot signs anonymous boosts made here; it is not a member,
// and an anonymous booster leaves no npub to invite.
export const FEEDBACK_BOT = "3a87a19c801d57111b0905569225d2b20b39d154fc93bef5a8f2860c409b84d9";

// One question, asked of D1, decides who is invited: has this key ever sent a
// boost from this site. `client_id = 'onlyboosts'` is the collector's slug for
// both of the site's publish paths (docs/boost-clients.md).
export const ELIGIBLE_SQL =
  "SELECT 1 AS hit FROM boosts WHERE booster_pubkey = ? AND client_id = 'onlyboosts' LIMIT 1";

export const ENTRY_PREFIX = "feedback:entry:";
export const FEEDBACK_TYPES = new Set(["survey", "text", "voice"]);
export const FEEDBACK_TEXT_MAX = 5000;
export const FEEDBACK_BODY_MAX = 32 * 1024;
// Sends per member per UTC day, all three kinds together. Friction against a
// runaway script, not a security boundary: every send is signed.
export const FEEDBACK_DAILY_LIMIT = 10;
export const FEEDBACK_READ_CAP = 2000;
export const VOICE_SECONDS_MAX = 180;

// What blossom.primal.net answers for an upload: the server, the blob's
// sha256 and an extension. The recorder's own uploads are .mp3.
const VOICE_URL_RE = /^https:\/\/blossom\.primal\.net\/[0-9a-f]{64}(?:\.[a-z0-9]{2,4})?$/;

/** The KV namespace the store lives in. CHART_KV is unbound on this project,
 *  so the one bound namespace carries it, as it carries the homepage. */
export function feedbackKvOf(env) {
  const kv = env?.FEEDBACK_KV || env?.SIGN_RATELIMIT;
  return kv && typeof kv.get === "function" && typeof kv.put === "function" ? kv : null;
}

/** `feedback:entry:<13-digit ms>:<16 of the event id>`: lexical order is time
 *  order, and two sends in one millisecond still get two keys. */
export function entryKey(ts, id) {
  return `${ENTRY_PREFIX}${String(Math.max(0, Math.floor(ts))).padStart(13, "0")}:${String(id).slice(0, 16)}`;
}

export function utcDay(ts) {
  return new Date(ts).toISOString().slice(0, 10);
}

/**
 * The entry to store for one signed send, or { error } for a send that has
 * nothing a reader could use. Unknown answer ids are dropped by cleanAnswers.
 */
export function buildEntry(data, { pubkey, id, ts, host }) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return { error: "Nothing was sent." };
  const type = data.type;
  if (!FEEDBACK_TYPES.has(type)) return { error: "Unknown kind of feedback." };
  const entry = { v: 1, id, pubkey, ts, type, answers: null, text: null, voice: null, host: host || null };
  const text = typeof data.text === "string" ? data.text.trim() : "";
  if (text.length > FEEDBACK_TEXT_MAX) return { error: `Keep it under ${FEEDBACK_TEXT_MAX.toLocaleString("en-US")} characters.` };
  if (type === "survey") {
    const answers = cleanAnswers(data.answers);
    if (!Object.keys(answers).length) return { error: "Answer at least one question before sending." };
    entry.answers = answers;
  } else if (type === "text") {
    if (!text) return { error: "Write something before sending." };
    entry.text = text;
  } else {
    const v = data.voice;
    const url = v && typeof v.url === "string" ? v.url : "";
    const seconds = Math.round(Number(v?.seconds));
    if (!VOICE_URL_RE.test(url)) return { error: "That recording's address is not one this form makes." };
    if (!Number.isFinite(seconds) || seconds < 1 || seconds > VOICE_SECONDS_MAX) return { error: "A voice note runs one second to three minutes." };
    entry.voice = { url, seconds };
    if (text) entry.text = text;
  }
  return { entry };
}

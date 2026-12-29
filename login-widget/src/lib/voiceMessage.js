/**
 * Voice boosts: where a recorded clip goes in the boost, which shows take one,
 * and the small rules both need, kept pure so `scripts/test-voice-message.mjs`
 * can hold them in Node.
 *
 * Local Bitcoiners' feature (their voice-boosts merge, lb-v120, 2026-12-06),
 * ported 2026-12-06 at Reed's ask. A voice message is an MP3 on
 * blossom.primal.net whose link rides in the boost MESSAGE, as its last line.
 * That one choice is why so little else changes: the message already reaches
 * every place a boost lands (the keysend TLV, the LNURL comment and the
 * BoostBox record behind it, the note, the edge ingest), and the boost cards
 * turn a link to an audio file into a player (assets/js/voice-clip.js).
 * Fountain, Helipad and other Nostr clients show it as a link; Primal,
 * Amethyst and Wisp draw their own player for it (Reed's test on LB,
 * 2026-12-06).
 *
 * ⚠️ ONLY A SHOW THAT ASKED FOR IT (`VOICE_SHOWS`). Reed's rule, 2026-12-06:
 * not every podcaster wants voice messages read into their boosts, so the
 * recorder appears only on a show whose podcaster said yes, and on no song
 * boost (a song's splits pay the artist, who was not asked) and no donation.
 *
 * ⚠️ THE CLIP'S LINE COUNTS TOWARD THE 300 BYTES, AND NOTHING IS CUT TO MAKE
 * ROOM. This is where OnlyBoosts differs from Local Bitcoiners, whose show
 * note takes 1,500 characters and cuts the words. Here the message is held to
 * MAX_MESSAGE_BYTES before it leaves the form (externalBoostagram.js), and a
 * GIF that does not fit is declined rather than anything shortened. The clip
 * is reserved the same way from the moment it is attached: `withVoice` with
 * VOICE_PLACEHOLDER measures exactly what the real link will cost, so the
 * counter, the field's limit and a GIF or mention pick all see it.
 */

// Reed's limit on LB, 2026-11-27. The recorder stops itself here and an
// attached file longer than this (plus the slack below) is refused.
export const VOICE_MAX_SECONDS = 180
// A file a few hundred milliseconds over is a three-minute recording made
// elsewhere, not a longer one.
export const VOICE_FILE_SLACK_SECONDS = 1

export const VOICE_BLOSSOM_SERVER = 'https://blossom.primal.net'

/**
 * The shows whose boost form offers a voice message, by podcast guid. A show
 * is added when its podcaster asks for it, and only then.
 */
export const VOICE_SHOWS = new Set([
  // Local Bitcoiners, Reed's show with Rev Hodl, whose own site takes voice
  // boosts already (Reed, 2026-12-07). The OnlyBoosts Social Hour was the
  // first entry for a day and came out at Reed's word: it has no time on air
  // for three-minute recordings.
  '56fbb1aa-da79-5e4b-bebc-3b934ab8914c',
  // Chad and Reeds Podcast, Reed's show with ChadF (Reed, 2026-12-17).
  '7c6f7875-2b73-491e-b32c-e2c8d6e91d53',
  // YATA - You Are The Algorithm (Permanerd & Oshi), Reed, 2026-12-29: their
  // own site, a fork of Local Bitcoiners', takes voice boosts now, which he
  // reads as the ask. The OnlyBoosts Social Hour, on for its end-of-year show
  // (2026-12-24), came out again the same day.
  'cb8c973f-ed99-4658-b0d8-51524529a31d',
])

/** Whether this boost's form shows the recorder. */
export function voiceAllowed({ podcastGuid, song = null, donation = false } = {}) {
  if (donation || song) return false
  return typeof podcastGuid === 'string' && VOICE_SHOWS.has(podcastGuid)
}

// What Primal answers for an audio/mpeg upload: the server, the blob's
// sha256, ".mp3". Checked before the link goes into a payment, so a changed
// or hostile answer can never put some other URL into the boost.
const VOICE_URL_RE = /^https:\/\/blossom\.primal\.net\/([0-9a-f]{64})\.mp3$/

export function voiceClipHash(url) {
  const m = VOICE_URL_RE.exec(String(url || ''))
  return m ? m[1] : ''
}

// A link is "https://blossom.primal.net/" (27) + 64 + ".mp3" (4) = 95
// characters, all ASCII, so 95 bytes; with the line break before it, 96.
export const VOICE_URL_LENGTH = 95
// Stands in for the link until the upload answers, so the form measures what
// the message will cost before anything has left the browser.
export const VOICE_PLACEHOLDER = `${VOICE_BLOSSOM_SERVER}/${'0'.repeat(64)}.mp3`

/**
 * The message with the clip's link on a line of its own after it (after the
 * GIF's line, when there is one: words, GIF, clip, the order LB sends). The
 * bare link when there are no words; the message alone when there is no
 * clip. Only a link of the shape `voiceClipHash` accepts is ever added.
 */
export function withVoice(text, url) {
  const t = String(text || '').trim()
  if (!voiceClipHash(url)) return t
  return t ? `${t}\n${url}` : url
}

/** `withVoice` undone: the rest of the message, and the clip's link when the
 *  message ends on one. The note builders use it to put the link on its own
 *  line outside the quotation marks, before splitting off the GIF. */
export function splitVoice(message) {
  const m = String(message || '').trim()
  const at = m.lastIndexOf('\n')
  const last = at < 0 ? m : m.slice(at + 1)
  if (!voiceClipHash(last)) return { text: m, voiceUrl: '' }
  return { text: at < 0 ? '' : m.slice(0, at).trimEnd(), voiceUrl: last }
}

// "1:05", seconds floored. The recorder's countdown passes Math.ceil(left), so
// it reads 3:00 through the first second and 0:00 only at the cut.
export function formatClock(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

// The name a saved copy gets.
export function voiceFilename() {
  return 'onlyboosts-voice-boost.mp3'
}

// The loudness of each ~85 ms batch, bucketed into `bars` values between 0
// and 1 for the review player's waveform. The loudest bar is 1; silence stays
// a sliver so the shape still reads as a recording.
export function bucketPeaks(levels, bars = 48) {
  const src = Array.isArray(levels) ? levels : Array.from(levels || [])
  if (!src.length) return Array(bars).fill(0.06)
  const out = []
  for (let b = 0; b < bars; b++) {
    const from = Math.floor((b * src.length) / bars)
    const to = Math.max(from + 1, Math.floor(((b + 1) * src.length) / bars))
    let peak = 0
    for (let i = from; i < to && i < src.length; i++) peak = Math.max(peak, Number(src[i]) || 0)
    out.push(peak)
  }
  const top = Math.max(...out)
  return out.map(v => Math.max(0.06, top > 0 ? v / top : 0))
}

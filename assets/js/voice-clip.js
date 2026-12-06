/* A voice message inside a boost, the half that renders at the edge.
 *
 * Local Bitcoiners shipped voice boosts on 2026-12-06 (their voice-boosts
 * merge, lb-v120): the booster records up to three minutes, the clip goes to
 * blossom.primal.net as an MP3, and its link rides as the last line of the
 * boost message. Any app shows that as a link; a reader here sees a player.
 * Every audio link in a boost message gets the same treatment, whoever wrote
 * it: a pasted .mp3 or .m4a is a recording someone wanted heard.
 *
 * ⚠️ TWO-SIDED, LIKE nostr-text.js, WHICH IMPORTS IT. No DOM, no fetch, no
 * clock; the same call gives the same bytes at the edge and in the browser.
 *
 * The rendering rule applied: that a boost carries a voice message is a fact,
 * so the box, its label and its flat waveform are rendered here. Playing,
 * seeking and saving are verbs, so `assets/js/voice-player.js` (browser only,
 * loaded on every page by nav.js) replaces each `[data-voice-src]` box with
 * the working player once it lands, wherever the box came from: an edge
 * render, a feed repaint or the Boosts page's cards. The two are the same box
 * at the same size, so nothing moves when the swap happens. Without
 * JavaScript the play button and the save button are links to the file.
 */

const AUDIO_PATH_RE = /\.(?:mp3|m4a|aac|oga|ogg|opus|wav|flac)$/i

/* Decided by the URL's path alone, never by a fetch, as isImageUrl is. */
export function isAudioUrl(url) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false
  try { return AUDIO_PATH_RE.test(new URL(url).pathname) } catch { return false }
}

// Local Bitcoiners' player's icons (their assets/js/voice-player.js).
export const VOICE_ICON_PATHS = {
  play: 'M7 4.5v15a1 1 0 0 0 1.52.85l12-7.5a1 1 0 0 0 0-1.7l-12-7.5A1 1 0 0 0 7 4.5Z',
  pause: 'M6.7 4h2.6c.66 0 1.2.54 1.2 1.2v13.6c0 .66-.54 1.2-1.2 1.2H6.7c-.66 0-1.2-.54-1.2-1.2V5.2C5.5 4.54 6.04 4 6.7 4Zm8 0h2.6c.66 0 1.2.54 1.2 1.2v13.6c0 .66-.54 1.2-1.2 1.2h-2.6c-.66 0-1.2-.54-1.2-1.2V5.2c0-.66.54-1.2 1.2-1.2Z',
  mic: 'M12 2a3.5 3.5 0 0 0-3.5 3.5v6a3.5 3.5 0 0 0 7 0v-6A3.5 3.5 0 0 0 12 2ZM6.25 11a.75.75 0 0 0-1.5 0 7.25 7.25 0 0 0 6.5 7.21V21h-2.5a.75.75 0 0 0 0 1.5h6.5a.75.75 0 0 0 0-1.5h-2.5v-2.79a7.25 7.25 0 0 0 6.5-7.21.75.75 0 0 0-1.5 0 5.75 5.75 0 0 1-11.5 0Z',
  save: 'M12 3a1 1 0 0 1 1 1v9.59l3.3-3.3a1 1 0 1 1 1.4 1.42l-5 5a1 1 0 0 1-1.4 0l-5-5a1 1 0 1 1 1.4-1.42l3.3 3.3V4a1 1 0 0 1 1-1ZM5 19a1 1 0 0 1 1 1h12a1 1 0 1 1 2 0 2 2 0 0 1-2 2H6a2 2 0 0 1-2-2 1 1 0 0 1 1-1Z',
}

// The height a bar has before the clip is measured, as a fraction of the
// waveform's; voice-player.js draws the same floor.
export const WAVE_FLOOR = 0.12
// Flat bars in the edge-rendered box. The player redraws one bar per 6 px of
// its width; the bars are flex items, so any count fills the row.
const SHELL_BARS = 48

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function voiceIconSvg(name, size) {
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="currentColor" aria-hidden="true"><path d="${VOICE_ICON_PATHS[name]}"/></svg>`
}

/* The box, as HTML, for a URL isAudioUrl accepted. No whitespace between
 * tags: it sits inside a `white-space: pre-wrap` message body. */
export function voiceClipHtml(url) {
  const u = esc(url)
  const bar = `<span style="height:${Math.round(WAVE_FLOOR * 100)}%"></span>`
  return `<span class="voice-clip" data-voice-src="${u}">` +
    `<a class="vc-play" href="${u}" target="_blank" rel="noopener noreferrer" aria-label="Play voice message">${voiceIconSvg('play', 16)}</a>` +
    `<span class="vc-main"><span class="vc-head"><span class="vc-label">${voiceIconSvg('mic', 12)}Voice message</span><span class="vc-time"></span></span>` +
    `<span class="vc-wave"><span class="vc-bars" aria-hidden="true">${bar.repeat(SHELL_BARS)}</span></span></span>` +
    `<a class="vc-save" href="${u}" target="_blank" rel="noopener noreferrer" download title="Save the voice message" aria-label="Save the voice message">${voiceIconSvg('save', 16)}</a>` +
    `</span>`
}

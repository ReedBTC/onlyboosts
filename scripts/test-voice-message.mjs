// Voice boosts: the player every boost card shows for an audio link, the
// rules that put a recorded clip's link into a boost on a show that asked for
// it, and the page wiring that fails silently if lost.
//
//   node scripts/test-voice-message.mjs
//
// Local Bitcoiners' feature (lb-v120), ported 2026-12-06. The clip's link is
// the boost message's last line, after the words and the GIF; it counts
// toward the 300 bytes from the moment it is attached and nothing is cut to
// make room. The note prints it on its own line outside the quotation marks,
// the LNURL comment keeps it whole, and the boost cards turn it into a
// player. Every page's CSP must allow blob: media, or the recorder's review
// player is refused without a word.

import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import {
  voiceAllowed, VOICE_SHOWS, withVoice, splitVoice, voiceClipHash, voiceFilename, formatClock, bucketPeaks,
  VOICE_URL_LENGTH, VOICE_PLACEHOLDER, VOICE_MAX_SECONDS,
} from '../login-widget/src/lib/voiceMessage.js'
import { withGif } from '../login-widget/src/lib/gif.js'
import { buildExternalNoteTemplate, buildLnurlComment, sliceKeepingVoice, utf8Bytes, MAX_MESSAGE_BYTES } from '../login-widget/src/lib/externalBoostagram.js'
import { validateBoostTemplate } from '../functions/api/sign-boost.js'
import { renderMessage, tidyBoostMessage, isAudioUrl } from '../assets/js/nostr-text.js'
import { voiceClipHtml } from '../assets/js/voice-clip.js'
import { voiceSaveName, waveformPeaks, poolPeaks, barsFor, WAVE_BARS, WAVE_RES } from '../assets/js/voice-player.js'

let passed = 0
function ok(label, fn) {
  try { fn(); passed++; console.log(`  ✓ ${label}`) }
  catch (err) { console.error(`  ✗ ${label}\n    ${err.message}`); process.exitCode = 1 }
}
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

const HASH = '2973aed99108267b2b1c4cd1e4749b8edb1fe62d1c96a0cf2b152cb6926e23bb'
const CLIP = `https://blossom.primal.net/${HASH}.mp3`
const GIF = 'https://gifs.nostr.build/3863d3f6b85b2cfbf1e32ea90ebcbbc7f252844c085e0fa8491a79d7a2cac72e.gif'
const LOCAL_BITCOINERS = '56fbb1aa-da79-5e4b-bebc-3b934ab8914c'
const SOCIAL_HOUR = 'de0bcde8-964b-4d71-9280-85d0ca2682c8'
const YATA = 'cb8c973f-ed99-4658-b0d8-51524529a31d'
const CHAD_AND_REED = '7c6f7875-2b73-491e-b32c-e2c8d6e91d53'

console.log('which boosts offer a voice message')
ok('Local Bitcoiners, Chad and Reeds Podcast and You Are The Algorithm, and only they (the Social Hour out again, Reed 2026-12-29)', () => {
  assert.deepEqual([...VOICE_SHOWS], [LOCAL_BITCOINERS, CHAD_AND_REED, YATA])
  assert.equal(voiceAllowed({ podcastGuid: LOCAL_BITCOINERS }), true)
  assert.equal(voiceAllowed({ podcastGuid: CHAD_AND_REED }), true)
  assert.equal(voiceAllowed({ podcastGuid: YATA }), true)
  assert.equal(voiceAllowed({ podcastGuid: SOCIAL_HOUR }), false)
  assert.equal(voiceAllowed({ podcastGuid: 'some-other-show' }), false)
  assert.equal(voiceAllowed({ podcastGuid: '' }), false)
  assert.equal(voiceAllowed({}), false)
})
ok('never a song boost (the artist was not asked) and never a donation', () => {
  assert.equal(voiceAllowed({ podcastGuid: LOCAL_BITCOINERS, song: { feedGuid: 'f', itemGuid: 'i' } }), false)
  assert.equal(voiceAllowed({ podcastGuid: LOCAL_BITCOINERS, donation: true }), false)
})

console.log('voiceClipHash')
ok('Primal’s answer for an MP3 is accepted and yields its hash', () => {
  assert.equal(CLIP.length, VOICE_URL_LENGTH)
  assert.equal(voiceClipHash(CLIP), HASH)
})
ok('any other host, scheme, extension or hash shape is refused', () => {
  assert.equal(voiceClipHash(CLIP.replace('https:', 'http:')), '')
  assert.equal(voiceClipHash(CLIP.replace('blossom.primal.net', 'evil.test')), '')
  assert.equal(voiceClipHash(CLIP.replace('.mp3', '.mp4')), '')
  assert.equal(voiceClipHash(CLIP.replace(HASH, HASH.toUpperCase())), '')
  assert.equal(voiceClipHash(CLIP.replace(HASH, HASH.slice(1))), '')
  assert.equal(voiceClipHash(`${CLIP}?x=1`), '')
  assert.equal(voiceClipHash(''), '')
})
ok('the placeholder the form measures with is a link of exactly the real length', () => {
  assert.equal(VOICE_PLACEHOLDER.length, VOICE_URL_LENGTH)
  assert.notEqual(voiceClipHash(VOICE_PLACEHOLDER), '')
  assert.equal(utf8Bytes(withVoice('hello', VOICE_PLACEHOLDER)), utf8Bytes(withVoice('hello', CLIP)))
})

console.log('withVoice and splitVoice')
ok('words, then the GIF, then the clip, each on its own line', () => {
  const msg = withVoice(withGif('  Great episode!  ', GIF), CLIP)
  assert.equal(msg, `Great episode!\n${GIF}\n${CLIP}`)
  assert.deepEqual(splitVoice(msg), { text: `Great episode!\n${GIF}`, voiceUrl: CLIP })
})
ok('no words is the link alone; no clip is the words alone; a foreign link is never added', () => {
  assert.equal(withVoice('', CLIP), CLIP)
  assert.equal(withVoice('   ', CLIP), CLIP)
  assert.equal(withVoice('hello', ''), 'hello')
  assert.equal(withVoice('hello', 'https://evil.test/x.mp3'), 'hello')
  assert.deepEqual(splitVoice(CLIP), { text: '', voiceUrl: CLIP })
  assert.deepEqual(splitVoice('hello\nhttps://evil.test/x.mp3'), { text: 'hello\nhttps://evil.test/x.mp3', voiceUrl: '' })
})
ok('the clip costs 96 bytes beside words and 95 alone, within the 300', () => {
  assert.equal(utf8Bytes(withVoice('a', CLIP)) - utf8Bytes('a'), VOICE_URL_LENGTH + 1)
  assert.equal(utf8Bytes(withVoice('', CLIP)), VOICE_URL_LENGTH)
  assert.equal(MAX_MESSAGE_BYTES, 300)
})

console.log('the note carries the link whole, outside the quotes')
function note(message, over = {}) {
  return buildExternalNoteTemplate({
    paidSats: 2100, legsPaid: 1, legsTotal: 1, message,
    showTitle: 'Local Bitcoiners', episodeTitle: 'Episode 3',
    podcastGuid: LOCAL_BITCOINERS, itemGuid: 'item-3', bmbUrl: 'https://onlyboosts.social/episode/item-3',
    ...over,
  })
}
ok('words, GIF and clip: the words, the GIF, the clip, then a blank line before the link', () => {
  const tpl = note(withVoice(withGif('Loved this one', GIF), CLIP))
  const lines = tpl.content.split('\n')
  const at = lines.indexOf('Loved this one')
  assert.ok(at > 0, tpl.content)
  assert.deepEqual(lines.slice(at + 1, at + 3), [GIF, CLIP])
  assert.ok(at + 3 === lines.length || lines[at + 3] === '', tpl.content)
})
ok('a clip alone is its own line and no 💬 line', () => {
  const tpl = note(withVoice('', CLIP))
  assert.ok(tpl.content.split('\n').includes(CLIP))
  assert.ok(!tpl.content.includes('💬'))
})
ok('no imeta is written for the clip, and the oracle signs the note unchanged', () => {
  const tpl = note(withVoice(withGif('Loved this one', GIF), CLIP), { senderName: 'Sam' })
  assert.equal(tpl.tags.filter((t) => t[0] === 'imeta').length, 0)
  const signed = validateBoostTemplate(tpl)
  assert.equal(signed.content, tpl.content)
})
ok('the site reads its own note back down to the words, the GIF and the clip', () => {
  const tpl = note(withVoice(withGif('Loved this one', GIF), CLIP))
  assert.equal(tidyBoostMessage(tpl.content), `Loved this one\n${GIF}\n${CLIP}`)
  assert.equal(tidyBoostMessage(note(withVoice('Hi', CLIP)).content), `Hi\n${CLIP}`)
})

console.log('the LNURL comment keeps the clip whole')
const DESC = 'https://boostbox.example/boost/0123456789abcdef0123456789abcdef'
ok('a cut lands on the words, never the clip', () => {
  const msg = withVoice('x'.repeat(200), CLIP)
  const c = buildLnurlComment({ descriptorUrl: DESC, message: msg, commentAllowed: 255 })
  assert.ok(c.length <= 255, String(c.length))
  assert.ok(c.endsWith(`\n${CLIP}`), c)
  assert.ok(c.startsWith(`rss::payment::boost ${DESC} x`), c)
})
ok('with no descriptor, the same', () => {
  // 150 + 96 = 246 bytes: a message the form allows.
  const c = buildLnurlComment({ descriptorUrl: '', message: withVoice('y'.repeat(150), CLIP), commentAllowed: 150 })
  assert.ok(c.length <= 150)
  assert.ok(c.endsWith(`\n${CLIP}`), c)
})
ok('a GIF before the clip goes whole or not at all, the clip stays', () => {
  const c = sliceKeepingVoice(withVoice(withGif('words', GIF), CLIP), 140)
  assert.equal(c, `words\n${CLIP}`)
})
ok('room for less than the clip falls back to the plain whole-link cut', () => {
  assert.equal(sliceKeepingVoice(withVoice('hello there', CLIP), 50), 'hello there')
  assert.equal(sliceKeepingVoice('short', 50), 'short')
})

console.log('the boost cards show a player')
ok('an audio link renders as the player box, at the edge and in the feeds', () => {
  const html = renderMessage(`Listen\n${CLIP}\nthanks`, new Map())
  assert.ok(html.startsWith('Listen<span class="voice-clip" data-voice-src="'), html.slice(0, 120))
  assert.ok(html.includes(`<a class="vc-play" href="${CLIP}"`))
  assert.ok(html.includes('Voice message'))
  // A block: the line breaks either side are swallowed, like a picture's.
  assert.ok(html.endsWith('</span>thanks'), html.slice(-40))
})
ok('the GIF and the clip both render, in order', () => {
  const html = renderMessage(withVoice(withGif('hi', GIF), CLIP), new Map())
  assert.ok(html.indexOf('class="msg-media"') < html.indexOf('class="voice-clip"'))
})
ok('any audio extension, by path only; anything else stays a link', () => {
  for (const ext of ['mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wav', 'flac', 'MP3']) {
    assert.equal(isAudioUrl(`https://x.test/a.${ext}`), true, ext)
  }
  assert.equal(isAudioUrl('https://x.test/a.mp3?dl=1'), true)
  assert.equal(isAudioUrl('https://x.test/a.mp4'), false)
  assert.equal(isAudioUrl('https://x.test/mp3'), false)
  assert.equal(isAudioUrl('javascript:alert(1)//a.mp3'), false)
  assert.ok(!renderMessage('https://x.test/page', new Map()).includes('voice-clip'))
})
ok('a sentence’s full stop after the link stays text after the box', () => {
  const html = renderMessage(`hear https://x.test/a.mp3.`, new Map())
  assert.ok(html.includes('data-voice-src="https://x.test/a.mp3"'))
  assert.ok(html.endsWith('</span>.'))
})
ok('the box escapes what it is given', () => {
  const html = voiceClipHtml('https://x.test/a"b<c>.mp3')
  assert.ok(!html.includes('"b<c>'))
  assert.ok(html.includes('a&quot;b&lt;c&gt;.mp3'))
})
ok('the Boosts page’s tokenizer renders the same box', () => {
  const src = read('assets/js/boosts-thread.js')
  assert.match(src, /import \{ isAudioUrl, voiceClipHtml \} from '\/assets\/js\/voice-clip\.js\?v=/)
  assert.match(src, /isSafeUrl\(url\) && isAudioUrl\(url\)[\s\S]{0,400}voiceClipHtml\(url\)/)
})
ok('nav.js loads the player on every page', () => {
  assert.match(read('assets/js/nav.js'), /import\('\/assets\/js\/voice-player\.js\?v=ob-v\d+'\)/)
})
ok('the player swaps only an edge-rendered box, once', () => {
  const src = read('assets/js/voice-player.js')
  assert.match(src, /querySelectorAll\('\.voice-clip\[data-voice-src\]'\)/)
  assert.match(src, /box\.removeAttribute\('data-voice-src'\)/)
  assert.match(src, /\nwatchVoiceClips\(\)\n?$/)
})

console.log('the form, by text scan')
const modal = read('login-widget/src/components/ExternalBoostModal.jsx')
const startPay = modal.slice(modal.indexOf('  async function startPay(sats) {'), modal.indexOf('  // The resume.'))
ok('the clip is uploaded before the note is pre-signed and before any payment', () => {
  const up = startPay.indexOf('await uploadBlob(clip.blob')
  assert.ok(up > 0, 'no upload in startPay')
  assert.ok(up < startPay.indexOf('await presignNote(sats, sentMessage)'))
  assert.ok(up < startPay.indexOf('payExternalBoost('))
})
ok('anonymous and signed-out uploads use a throwaway key', () => {
  assert.match(startPay, /uploadBlob\(clip\.blob, \{ throwaway: !usingProfile,/)
})
ok('the answered link must name the bytes sent', () => {
  assert.match(startPay, /if \(voiceClipHash\(up\.url\) !== up\.sha256\) throw/)
})
ok('a failed upload pays nothing and frees the press', () => {
  const fail = startPay.slice(startPay.indexOf('} catch (e) {'), startPay.indexOf('} finally {'))
  assert.match(fail, /payStartedRef\.current = false\s+setPayPending\(false\)\s+return/)
})
ok('the recorder is locked from the press until the payment starts or the press is abandoned', () => {
  assert.match(startPay, /payStartedRef\.current = true\s+setPayPending\(true\)/)
  const frees = startPay.match(/payStartedRef\.current = false/g) || []
  const freesWithLock = startPay.match(/payStartedRef\.current = false\s+setPayPending\(false\)/g) || []
  assert.ok(frees.length >= 3)
  assert.equal(freesWithLock.length, frees.length, 'a path frees the press but leaves the recorder locked')
  assert.match(modal, /<VoiceRecorder[\s\S]{0,400}disabled=\{voiceUploading \|\| payPending\}/)
})
ok('a form closed while the signer asks sends nothing to the server', () => {
  assert.match(startPay, /uploadBlob\(clip\.blob, \{[^}]*isCancelled: \(\) => cancelledRef\.current \}\)/)
  const blossom = read('login-widget/src/lib/blossom.js')
  const fn = blossom.slice(blossom.indexOf('export async function uploadBlob('))
  const signed = fn.indexOf('await buildAuthEvent('), asked = fn.indexOf('if (isCancelled?.()) throw'), sent = fn.indexOf('await fetch(')
  assert.ok(signed > 0 && asked > signed && sent > asked, 'the cancel check must sit between the signature and the PUT')
})
ok('the payment and the pre-signed note carry the composed message', () => {
  assert.match(startPay, /message: sentMessage,/)
  assert.ok(!/message: expandedMessage/.test(startPay))
  assert.match(modal, /async function presignNote\(sats, sentMessage = expandedMessage\)/)
})
ok('the recorder is gated, and Boost waits on it', () => {
  assert.match(modal, /const allowVoice = voiceAllowed\(\{ podcastGuid: episode\?\.podcastGuid, song: episode\?\.song, donation \}\)/)
  assert.match(modal, /\{allowVoice && \(\s+<VoiceRecorder/)
  assert.match(modal, /if \(voiceBusy \|\| voiceUploading\) return/)
  assert.match(modal, /if \(voiceBusy \|\| voiceUploading \|\| messageOver\) \{ setAwaitingWallet\(false\); return \}/)
})
ok('every limit check measures the message with the clip', () => {
  assert.equal((modal.match(/utf8Bytes\(sentFor\(/g) || []).length, 4)
})

console.log('page wiring')
const PAGES = [
  'index.html', 'charts.html', 'charts-year.html', 'docs.html', 'docs/faq.html', 'search.html', 'discover.html', 'stats.html', '404.html',
  'functions/show/[guid].js', 'functions/episode/[guid].js', 'functions/booster/[npub].js', 'functions/artist/[guid].js', 'functions/hpw/[[path]].js',
]
ok('every page’s CSP lets the review player play an object URL', () => {
  for (const p of PAGES) assert.match(read(p), /media-src 'self' https: blob:;/, p)
})
ok('the worklet, the encoder and lamejs are where the recorder loads them', () => {
  const rec = read('login-widget/src/lib/voiceRecorder.js')
  for (const f of ['voice-capture-worklet.js', 'voice-encoder-worker.js', 'lamejs.js']) {
    assert.ok(existsSync(new URL(`../assets/widgets/${f}`, import.meta.url)), f)
  }
  assert.match(rec, /'\/assets\/widgets\/voice-capture-worklet\.js\?v=1'/)
  assert.match(rec, /'\/assets\/widgets\/voice-encoder-worker\.js\?v=1'/)
  assert.match(read('assets/widgets/voice-encoder-worker.js'), /importScripts\('\/assets\/widgets\/lamejs\.js'\)/)
  assert.match(read('assets/widgets/voice-capture-worklet.js'), /registerProcessor\('lb-voice-capture'/)
  assert.match(rec, /new AudioWorkletNode\(ctx, 'lb-voice-capture'/)
})
ok('lamejs is the vendored upstream file', () => {
  const src = read('assets/widgets/lamejs.js')
  const body = src.slice(src.indexOf('*/\n') + 3)
  assert.equal(createHash('sha256').update(body).digest('hex').length, 64)
  assert.match(src, /lamejs 1\.2\.7 \(@breezystack\/lamejs/)
})
ok('the built widget carries the recorder and the gate', () => {
  const bundle = read('assets/widgets/login-widget.js')
  // The rebuilt widget carries the list as the source has it (a source edit
  // changes nothing until built).
  for (const g of [LOCAL_BITCOINERS, CHAD_AND_REED, YATA]) assert.ok(bundle.includes(g), `${g} in the built gate`)
  assert.ok(!bundle.includes(SOCIAL_HOUR), 'the Social Hour is out of the built gate')
  assert.ok(bundle.includes('/assets/widgets/voice-encoder-worker.js?v=1'))
  assert.ok(bundle.includes('Upload voice boost'))
})

console.log('small helpers')
ok('formatClock', () => {
  assert.equal(formatClock(0), '0:00')
  assert.equal(formatClock(65.9), '1:05')
  assert.equal(formatClock(VOICE_MAX_SECONDS), '3:00')
  assert.equal(formatClock(-3), '0:00')
})
ok('voiceFilename', () => assert.equal(voiceFilename(), 'onlyboosts-voice-boost.mp3'))
ok('waveformPeaks: one bar per slice, loudest at 1, quiet lifted, silence flat', () => {
  const rate = 8000
  const samples = new Float32Array(rate * 4)
  for (let i = 0; i < samples.length; i++) {
    const amp = [0, 0.1, 0.8, 0.1][Math.floor(i / rate)]
    samples[i] = amp * Math.sin(i / 3)
  }
  const peaks = waveformPeaks(samples, 8)
  assert.equal(peaks.length, 8)
  assert.equal(Math.max(...peaks), 1)
  assert.ok(peaks[0] < peaks[2] && peaks[2] < peaks[4], peaks.join(' '))
  assert.ok(peaks[2] > 0.3, String(peaks[2]))
  assert.ok(peaks[0] > 0 && peaks[0] === peaks[1], peaks.join(' '))
  const empty = waveformPeaks(new Float32Array(0))
  assert.equal(empty.length, WAVE_BARS)
  assert.ok(empty.every((p) => p === empty[0] && p > 0))
})
ok('a player draws one bar per 6 px, pooled from the finer peaks by their loudest', () => {
  assert.equal(barsFor(0), WAVE_BARS)
  assert.equal(barsFor(60), 24)
  assert.equal(barsFor(300), 50)
  assert.equal(barsFor(5000), WAVE_RES)
  assert.deepEqual(poolPeaks([0.2, 0.9, 0.3, 0.4], 2), [0.9, 0.4])
  assert.deepEqual(poolPeaks([0.5], 3), [0.5, 0.5, 0.5])
  assert.equal(poolPeaks([], 4).length, 4)
})
ok('voiceSaveName shortens a Blossom hash and keeps other names', () => {
  assert.equal(voiceSaveName(CLIP), 'voice-boost-2973aed9.mp3')
  assert.equal(voiceSaveName('https://x.test/show/memo.m4a'), 'memo.m4a')
})
ok('bucketPeaks scales to the loudest bar and keeps silence visible', () => {
  const bars = bucketPeaks([0, 0.1, 0.2, 0.4, 0.2, 0.1, 0, 0], 4)
  assert.equal(bars.length, 4)
  assert.equal(Math.max(...bars), 1)
  assert.ok(bars.every(v => v >= 0.06 && v <= 1))
  assert.deepEqual(bucketPeaks([], 3), [0.06, 0.06, 0.06])
})

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`)

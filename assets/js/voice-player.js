/* The player a boost shows for a link to an audio file: a voice boost's clip
 * on blossom.primal.net, or any .mp3 / .m4a / … someone pasted.
 *
 * Local Bitcoiners' player (their assets/js/voice-player.js, lb-v120),
 * ported as it stands: one big play button, a waveform that is also the seek
 * bar, the time, and a Save button that downloads the file. The box spans the
 * message's width.
 *
 * HOW IT REACHES A BOOST. voice-clip.js renders the box as HTML wherever a
 * boost message is rendered (nostr-text.js#renderMessage at the edge and in
 * the feeds, boosts-thread.js on the Boosts page), marked
 * `[data-voice-src]`. nav.js imports this module on every page, as it does
 * favorites-ui.js; on import it swaps every box already on the page for the
 * working player and watches for boxes that arrive later (a feed repaint, a
 * drawer opening, "Load more"), so no renderer has to call anything.
 *
 * Things that fail silently if missed:
 *   - Nothing is fetched until the box nears the viewport or until play.
 *     Near the viewport the clip is fetched once per page (a 3:00 clip at
 *     64 kbps is ~1.4 MB) and decoded in the browser for the waveform, which
 *     is why a file over WAVE_MAX_BYTES (a pasted episode .mp3) keeps flat
 *     bars: a wall of cards is not a wall of downloads. The waveform is
 *     decoded with an OfflineAudioContext, which needs no user gesture and
 *     plays nothing.
 *   - One clip plays at a time on the page; starting one pauses the last.
 *   - Save fetches the file into a blob first. The `download` attribute is
 *     ignored cross-origin, and a plain link would open the browser's own
 *     player instead of saving. Primal answers with CORS `*`, so the fetch is
 *     allowed; if it fails anyway the file opens in a new tab.
 *   - A clip that will not load (Primal dropped it, a dead host) turns back
 *     into the plain link the note carried, like a dead image does.
 *   - A plain `http://` link is asked for over https. The page's CSP admits
 *     `https:` media only, and browsers upgrade mixed audio anyway; a host
 *     with no https fails the load and the box becomes the original link.
 *     Found on the first preview: a pasted jingle at http://media.phoneboy.com,
 *     which answers on https.
 */
import { VOICE_ICON_PATHS, WAVE_FLOOR, isAudioUrl } from './voice-clip.js?v=ob-v493'
import { linkLabel } from './nostr-text.js?v=ob-v493'

const NS = 'http://www.w3.org/2000/svg'

function icon(name, size) {
  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('fill', 'currentColor')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(NS, 'path')
  path.setAttribute('d', VOICE_ICON_PATHS[name])
  svg.appendChild(path)
  return svg
}

function clock(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

// "voice-boost-2973aed9.mp3" for a Blossom clip (the hash's head), else the
// file's own name.
export function voiceSaveName(url) {
  let name = ''
  try { name = decodeURIComponent(new URL(url).pathname.split('/').pop() || '') } catch {}
  const m = /^([0-9a-f]{64})(\.[a-z0-9]{2,5})$/i.exec(name)
  if (m) return `voice-boost-${m[1].slice(0, 8)}${m[2].toLowerCase()}`
  return name || 'voice-boost.mp3'
}

// ── The waveform ────────────────────────────────────────────────────
// The clip is measured once at WAVE_RES slices, each the RMS of its slice,
// scaled to the loudest and lifted by a square root so quiet speech still
// shows. A player draws one bar per BAR_SLOT_PX of its width (barsFor),
// pooled from those slices, and redraws when its width changes, so a bar
// looks the same on a phone and on a wide card. Flat bars stand in until the
// clip is decoded, and for good when it cannot be.
export const WAVE_BARS = 64
export const WAVE_RES = 240
const BAR_SLOT_PX = 6
const WAVE_MAX_BYTES = 5 * 1024 * 1024

export function barsFor(width) {
  const w = Number(width) || 0
  if (w <= 0) return WAVE_BARS
  return Math.max(24, Math.min(WAVE_RES, Math.floor(w / BAR_SLOT_PX)))
}

// n bars from finer peaks, each the loudest slice it covers.
export function poolPeaks(peaks, n) {
  const src = Array.isArray(peaks) ? peaks : []
  if (!src.length || n <= 0) return Array(Math.max(0, n)).fill(WAVE_FLOOR)
  const out = []
  for (let b = 0; b < n; b++) {
    const from = Math.floor((b * src.length) / n)
    const to = Math.max(from + 1, Math.floor(((b + 1) * src.length) / n))
    let top = 0
    for (let i = from; i < to && i < src.length; i++) top = Math.max(top, src[i])
    out.push(top)
  }
  return out
}

export function waveformPeaks(samples, bars = WAVE_BARS) {
  const n = samples?.length || 0
  if (!n) return Array(bars).fill(WAVE_FLOOR)
  const out = []
  for (let b = 0; b < bars; b++) {
    const from = Math.floor((b * n) / bars)
    const to = Math.max(from + 1, Math.floor(((b + 1) * n) / bars))
    let sum = 0
    let count = 0
    // Every fourth sample is plenty for a bar a few pixels wide.
    for (let i = from; i < to && i < n; i += 4) {
      const v = Number(samples[i]) || 0
      sum += v * v
      count++
    }
    out.push(count ? Math.sqrt(sum / count) : 0)
  }
  const top = Math.max(...out)
  return out.map((v) => (top > 0 ? Math.max(WAVE_FLOOR, Math.sqrt(v / top)) : WAVE_FLOOR))
}

// The clip's bytes, or null past WAVE_MAX_BYTES (read in chunks, since a
// host may not say the length).
async function fetchCapped(url) {
  const res = await fetch(url, { mode: 'cors' })
  if (!res.ok) return null
  const said = Number(res.headers.get('content-length'))
  if (said > WAVE_MAX_BYTES) { try { await res.body?.cancel() } catch {} return null }
  const reader = res.body?.getReader?.()
  if (!reader) {
    const buf = await res.arrayBuffer()
    return buf.byteLength > WAVE_MAX_BYTES ? null : buf
  }
  const chunks = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > WAVE_MAX_BYTES) { try { await reader.cancel() } catch {} return null }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const c of chunks) { out.set(c, at); at += c.byteLength }
  return out.buffer
}

// { peaks, duration } per URL, once per page; null when the clip cannot be
// fetched or decoded (the bars stay flat and the player still plays).
const waveByUrl = new Map()
function loadWave(url) {
  if (!waveByUrl.has(url)) {
    waveByUrl.set(url, (async () => {
      const Ctx = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext
      if (!Ctx) return null
      const bytes = await fetchCapped(url)
      if (!bytes) return null
      const ctx = new Ctx(1, 1, 44100)
      // Older Safari has only the callback form.
      const buf = await new Promise((resolve, reject) => {
        const p = ctx.decodeAudioData(bytes, resolve, reject)
        if (p && typeof p.then === 'function') p.then(resolve, reject)
      })
      return { peaks: waveformPeaks(buf.getChannelData(0), WAVE_RES), duration: buf.duration }
    })().catch(() => null))
  }
  return waveByUrl.get(url)
}

function fillBars(layer, peaks) {
  layer.replaceChildren(...peaks.map((p) => {
    const bar = document.createElement('span')
    bar.style.height = `${Math.round(p * 100)}%`
    return bar
  }))
}

let playing = null

// Cards are built off-screen and appended later, so the observer is shared and
// created on first use.
let observer = null
function whenNear(el, fn) {
  if (typeof IntersectionObserver === 'undefined') { fn(); return }
  if (!observer) {
    observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue
        observer.unobserve(e.target)
        e.target.__obNear?.()
      }
    }, { rootMargin: '400px 0px' })
  }
  el.__obNear = fn
  observer.observe(el)
}

async function saveClip(url, btn) {
  btn.disabled = true
  try {
    const res = await fetch(url, { mode: 'cors' })
    if (!res.ok) throw new Error(String(res.status))
    // ⚠️ RETYPED, NEVER THE HOST'S TYPE (Chad's security review, 2026-12-15,
    // L1). A blob: URL is this origin's, and a clip host answering text/html
    // would make it a page here if anything ever opened it rather than saved
    // it; `download` makes it a save in current browsers, and this makes that
    // the only thing it can be.
    const blob = new Blob([await res.arrayBuffer()], { type: 'application/octet-stream' })
    const href = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = href
    a.download = voiceSaveName(url)
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(href), 60_000)
  } catch {
    window.open(url, '_blank', 'noopener')
  } finally {
    btn.disabled = false
  }
}

export function buildVoicePlayer(url) {
  const box = document.createElement('span')
  box.className = 'voice-clip'
  // What is played, measured and saved; the fallback link keeps `url`.
  const src = String(url).replace(/^http:\/\//i, 'https://')

  const audio = document.createElement('audio')
  audio.preload = 'none'
  audio.src = src

  const play = document.createElement('button')
  play.type = 'button'
  play.className = 'vc-play'
  play.setAttribute('aria-label', 'Play voice message')
  play.appendChild(icon('play', 16))

  const main = document.createElement('span')
  main.className = 'vc-main'
  const head = document.createElement('span')
  head.className = 'vc-head'
  const label = document.createElement('span')
  label.className = 'vc-label'
  label.appendChild(icon('mic', 12))
  label.appendChild(document.createTextNode('Voice message'))
  const time = document.createElement('span')
  time.className = 'vc-time'
  head.append(label, time)

  // Two identical rows of bars: the muted one, and the played one over it,
  // clipped to the position.
  const track = document.createElement('span')
  track.className = 'vc-wave'
  const bars = document.createElement('span')
  bars.className = 'vc-bars'
  bars.setAttribute('aria-hidden', 'true')
  const fill = document.createElement('span')
  fill.className = 'vc-bars vc-played'
  fill.setAttribute('aria-hidden', 'true')
  // Drawn for the track's width once it has one (cards are built off-screen).
  let fine = null
  let drawn = 0
  function draw(force = false) {
    const n = barsFor(track.clientWidth)
    if (n === drawn && !force) return
    const peaks = fine ? poolPeaks(fine, n) : Array(n).fill(WAVE_FLOOR)
    fillBars(bars, peaks)
    fillBars(fill, peaks)
    drawn = n
  }
  draw()
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => draw()).observe(track)
  const seek = document.createElement('input')
  seek.type = 'range'
  seek.className = 'vc-seek'
  seek.min = '0'
  seek.max = '1000'
  seek.step = '1'
  seek.value = '0'
  seek.setAttribute('aria-label', 'Position in the voice message')
  track.append(bars, fill, seek)
  main.append(head, track)

  const save = document.createElement('button')
  save.type = 'button'
  save.className = 'vc-save'
  save.title = 'Save the voice message'
  save.setAttribute('aria-label', 'Save the voice message')
  save.appendChild(icon('save', 16))

  box.append(play, main, save, audio)

  // The decoded length stands in until the element knows its own.
  let decoded = 0
  const duration = () => (Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : decoded)
  let started = false
  let frame = 0

  function paint() {
    const d = duration()
    const frac = d ? Math.min(1, audio.currentTime / d) : 0
    fill.style.clipPath = `inset(0 ${(100 - frac * 100).toFixed(2)}% 0 0)`
    if (document.activeElement !== seek) seek.value = String(Math.round(frac * 1000))
    time.textContent = started ? `${clock(audio.currentTime)} / ${d ? clock(d) : '–:––'}` : (d ? clock(d) : '')
  }

  function tick() {
    paint()
    frame = audio.paused ? 0 : requestAnimationFrame(tick)
  }

  function setPlayingFace(on) {
    play.replaceChildren(icon(on ? 'pause' : 'play', 16))
    play.setAttribute('aria-label', on ? 'Pause voice message' : 'Play voice message')
    box.classList.toggle('is-playing', on)
  }

  play.addEventListener('click', (e) => {
    // A boost card may sit inside something clickable; the button is its own.
    e.stopPropagation()
    if (audio.paused) {
      started = true
      audio.play().catch(() => {})
    } else {
      audio.pause()
    }
  })
  audio.addEventListener('play', () => {
    if (playing && playing !== audio) playing.pause()
    playing = audio
    setPlayingFace(true)
    if (!frame) frame = requestAnimationFrame(tick)
  })
  audio.addEventListener('pause', () => {
    if (playing === audio) playing = null
    setPlayingFace(false)
    paint()
  })
  audio.addEventListener('ended', () => {
    audio.currentTime = 0
    started = false
    paint()
  })
  audio.addEventListener('loadedmetadata', paint)
  audio.addEventListener('durationchange', paint)
  audio.addEventListener('error', () => {
    if (playing === audio) playing = null
    const link = document.createElement('a')
    link.href = url
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.title = url
    link.textContent = linkLabel(url)
    box.replaceWith(link)
  })

  seek.addEventListener('input', () => {
    const d = duration()
    if (!d) return
    started = true
    audio.currentTime = (Number(seek.value) / 1000) * d
    paint()
  })

  save.addEventListener('click', (e) => { e.stopPropagation(); saveClip(src, save) })

  whenNear(box, () => {
    if (audio.readyState === 0) {
      audio.preload = 'metadata'
      audio.load()
    }
    loadWave(src).then((wave) => {
      if (!wave) return
      fine = wave.peaks
      draw(true)
      if (Number.isFinite(wave.duration) && wave.duration > 0) decoded = wave.duration
      paint()
    })
  })

  return box
}

// ── The upgrade ─────────────────────────────────────────────────────
// Every edge-rendered box under `root` becomes the working player. The
// player carries no `data-voice-src`, so a box is swapped once.
export function upgradeVoiceClips(root = document) {
  const boxes = []
  if (root.nodeType === 1 && root.matches?.('.voice-clip[data-voice-src]')) boxes.push(root)
  if (root.querySelectorAll) boxes.push(...root.querySelectorAll('.voice-clip[data-voice-src]'))
  for (const box of boxes) {
    const url = box.getAttribute('data-voice-src') || ''
    box.removeAttribute('data-voice-src')
    if (!isAudioUrl(url)) continue
    try { box.replaceWith(buildVoicePlayer(url)) } catch (err) { console.warn('[voice] player failed', err) }
  }
}

let watching = false
export function watchVoiceClips() {
  if (watching || typeof document === 'undefined' || !document.body) return
  watching = true
  upgradeVoiceClips(document)
  new MutationObserver((records) => {
    for (const rec of records) {
      for (const node of rec.addedNodes) {
        if (node.nodeType === 1) upgradeVoiceClips(node)
      }
    }
  }).observe(document.body, { childList: true, subtree: true })
}

watchVoiceClips()

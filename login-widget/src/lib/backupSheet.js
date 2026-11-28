// The printable backup sheet a new account is handed (since 2026-11-28).
//
// One US Letter page: the account's name, its backup code as a QR and as
// grouped text, how to log back in, and why the sheet is private. Sidecar's
// idea (dmnyc/sidecar, pdf-backup.js), written fresh in this site's look:
// Sidecar's sheet is a telegram pastiche, this one is plain.
//
// ⚠️ A HAND-WRITTEN PDF, ON PURPOSE. PDF 1.4 is a text format and this page
// needs nothing past the standard-14 fonts every reader ships (Helvetica,
// Helvetica-Bold, Courier), ruled lines, and rectangles for the QR. A PDF
// library would be a few hundred KB in a bundle every page loads, and a new
// supply-chain surface in the one file that ever holds a member's key. The
// QR is vector rectangles read off the QR the onboarding already renders
// (qrcode.react's SVG path), so it prints crisp at any size.
//
// ⚠️ THE SHEET IS BUILT IN MEMORY AND HANDED TO THE BROWSER AS A DOWNLOAD;
// NOTHING IS UPLOADED. Every string on it is folded to ASCII, because the
// standard fonts under WinAnsiEncoding have no glyphs past Latin-1 and a
// name in another script would print as mojibake. A name with nothing left
// after folding prints as "your account".
//
// Pure: no DOM except `qrFromSvg`, which reads an element it is handed.

const PAGE_W = 612
const PAGE_H = 792
const MARGIN = 60

// The site's palette, as PDF RGB fractions (theme.css: --ink, --muted,
// --brand-dd, --modal-line).
const INK = '0.059 0.153 0.200'
const MUTED = '0.353 0.455 0.533'
const BRAND = '0.039 0.435 0.659'
const LINE = '0.725 0.831 0.902'

// Standard AFM advance widths, 1/1000 em, for ASCII 32..126 under
// WinAnsiEncoding (so 39 is quotesingle and 96 is grave). Used to wrap
// paragraphs; Courier needs none, every glyph is 600.
const HELV = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
]
const HELV_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
  611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
]

/** Fold to printable ASCII: curly quotes and dashes to plain, accents dropped. */
export function ascii(s) {
  return String(s == null ? '' : s)
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\x20-\x7e]/g, '')
}

const esc = (s) => ascii(s).replace(/([\\()])/g, '\\$1')

function widthOf(str, size, table) {
  let w = 0
  for (const ch of ascii(str)) w += table[ch.charCodeAt(0) - 32] || 556
  return (w / 1000) * size
}

/** Greedy word wrap to `maxW` points. */
export function wrap(str, size, maxW, table = HELV) {
  const words = ascii(str).split(/\s+/).filter(Boolean)
  const lines = []
  let line = ''
  for (const w of words) {
    const next = line ? line + ' ' + w : w
    if (line && widthOf(next, size, table) > maxW) { lines.push(line); line = w }
    else line = next
  }
  if (line) lines.push(line)
  return lines
}

/**
 * The QR's dark modules as runs, read off a qrcode.react <svg>: its viewBox
 * is the module count and its second path is the dark modules, one
 * `M{x} {y}h{w}v1H{x}z` per horizontal run (the last-column runs are written
 * `M{x},{y} h{w}v1H{x}z`). Returns { size, runs: [[x, y, w]] }, or null.
 */
export function qrFromPath(viewBox, d) {
  const size = Number(String(viewBox || '').trim().split(/\s+/)[2])
  if (!Number.isInteger(size) || size < 21) return null
  const runs = []
  for (const m of String(d || '').matchAll(/M(\d+)[ ,](\d+)\s?h(\d+)v1H\d+z/g)) {
    runs.push([Number(m[1]), Number(m[2]), Number(m[3])])
  }
  return runs.length ? { size, runs } : null
}

export function qrFromSvg(svg) {
  if (!svg) return null
  const paths = svg.querySelectorAll('path')
  const dark = paths[paths.length - 1]
  return qrFromPath(svg.getAttribute('viewBox'), dark?.getAttribute('d'))
}

/** The code in seven-character groups, three groups a line (an nsec is 63). */
export function groupCode(code) {
  const groups = String(code || '').match(/.{1,7}/g) || []
  const lines = []
  for (let i = 0; i < groups.length; i += 3) lines.push(groups.slice(i, i + 3).join(' '))
  return lines
}

function formatDate(ms) {
  try {
    return new Date(ms).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })
  } catch { return '' }
}

/**
 * The sheet's PDF bytes.
 *
 * @param {object} a
 * @param {string} a.name       the account's display name
 * @param {string} a.code       the backup code (nsec)
 * @param {string} a.npub       the public address, printed small
 * @param {{size:number, runs:number[][]}} a.qr  from qrFromSvg
 * @param {number} [a.createdAt]
 * @returns {Uint8Array}
 */
export function buildBackupSheet({ name, code, npub, qr, createdAt = Date.now() }) {
  if (!/^nsec1[02-9ac-hj-np-z]{58}$/.test(code || '')) throw new Error('not a backup code')
  if (!qr || !qr.size || !qr.runs?.length) throw new Error('no QR')
  const who = ascii(name).trim() || 'your account'
  const ops = []
  const y = (top) => (PAGE_H - top).toFixed(2)
  const text = (x, top, str, size, font, color = INK) => {
    ops.push(`${color} rg BT /${font} ${size} Tf ${x.toFixed(2)} ${y(top)} Td (${esc(str)}) Tj ET`)
  }
  const rule = (top, color = LINE, w = 0.75) => {
    ops.push(`${color} RG ${w} w ${MARGIN} ${y(top)} m ${PAGE_W - MARGIN} ${y(top)} l S`)
  }
  const para = (top, str, size, maxW, x = MARGIN, color = INK, lead = 1.38) => {
    const lines = wrap(str, size, maxW)
    lines.forEach((l, i) => text(x, top + i * size * lead, l, size, 'F1', color))
    return top + lines.length * size * lead
  }

  // The band and the letterhead.
  ops.push(`${BRAND} rg 0 ${PAGE_H - 10} ${PAGE_W} 10 re f`)
  text(MARGIN, 64, 'OnlyBoosts', 22, 'F2', BRAND)
  const label = 'ACCOUNT BACKUP'
  ops.push(`${MUTED} rg BT /F2 9 Tf 2 Tc ${(PAGE_W - MARGIN - widthOf(label, 9, HELV_BOLD) - 2 * (label.length - 1)).toFixed(2)} ${y(60)} Td (${label}) Tj ET`)
  ops.push('0 Tc')

  // Whose sheet it is.
  text(MARGIN, 108, 'This sheet logs you back in to', 11, 'F1', MUTED)
  const nameSize = widthOf(who, 28, HELV_BOLD) > PAGE_W - 2 * MARGIN ? 20 : 28
  text(MARGIN, 108 + nameSize + 8, who, nameSize, 'F2')
  const dateLine = formatDate(createdAt)
  text(MARGIN, 108 + nameSize + 30, dateLine ? `on OnlyBoosts. Made ${dateLine}.` : 'on OnlyBoosts.', 11, 'F1', MUTED)
  rule(200)

  // The QR on the left, the code on the right.
  const qrTop = 226
  const qrSide = 180
  const mod = qrSide / qr.size
  ops.push(`${INK} rg`)
  for (const [mx, my, mw] of qr.runs) {
    ops.push(`${(MARGIN + mx * mod).toFixed(3)} ${(PAGE_H - qrTop - (my + 1) * mod).toFixed(3)} ${(mw * mod).toFixed(3)} ${mod.toFixed(3)} re`)
  }
  ops.push('f')
  const colX = MARGIN + qrSide + 32
  const colW = PAGE_W - MARGIN - colX
  text(colX, qrTop + 12, 'Your backup code', 12, 'F2')
  groupCode(code).forEach((l, i) => text(colX, qrTop + 44 + i * 24, l, 15, 'F3'))
  para(qrTop + 132, 'The square holds the same code. Spaces between the groups are only there to make it easier to read.', 10, colW, colX, MUTED)
  rule(qrTop + qrSide + 26)

  // How to log back in.
  let top = qrTop + qrSide + 54
  text(MARGIN, top, 'Logging Back In', 13, 'F2')
  top += 24
  const steps = [
    'Go to onlyboosts.social and press Log in.',
    'Choose Log in with your backup.',
    'Type the backup code exactly as printed. Apps that can scan a login code can read the square instead.',
  ]
  steps.forEach((s, i) => {
    text(MARGIN, top, `${i + 1}.`, 11, 'F2', BRAND)
    top = para(top, s, 11, PAGE_W - 2 * MARGIN - 20, MARGIN + 20) + 2
  })

  // Why it is private.
  top += 10
  text(MARGIN, top, 'Keeping This Sheet Safe', 13, 'F2')
  top += 24
  const cautions = [
    'Anyone holding this code can use your account: post as you, boost as you, and change your profile. Keep the sheet with your passport or your bank papers, not on the fridge.',
    'OnlyBoosts does not have a copy and cannot reset it. If this sheet and your browser are both lost, the account is gone, and the boosts and stats attached to it with it.',
    'Type the code only on the OnlyBoosts log in screen, or in an app you already trust. Nobody from OnlyBoosts will ever ask you for it.',
  ]
  for (const c of cautions) {
    ops.push(`${BRAND} rg ${MARGIN + 2} ${(PAGE_H - top + 3).toFixed(2)} 4 4 re f`)
    top = para(top, c, 11, PAGE_W - 2 * MARGIN - 20, MARGIN + 20) + 6
  }

  // The footnote for the reader who later meets Nostr elsewhere.
  rule(PAGE_H - 92)
  para(PAGE_H - 74, 'Your OnlyBoosts account is a Nostr account, so it works in other Nostr apps too. Those apps call the backup code an "nsec" and accept it as a login.', 8.5, PAGE_W - 2 * MARGIN, MARGIN, MUTED, 1.35)
  text(MARGIN, PAGE_H - 46, `Public address: ${npub || ''}`, 8, 'F3', MUTED)

  const stream = ops.join('\n')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 4 0 R /F2 5 0 R /F3 6 0 R >> >> /Contents 7 0 R >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Title (OnlyBoosts account backup) /Producer (OnlyBoosts) >>',
  ]
  let out = '%PDF-1.4\n'
  const offsets = []
  objects.forEach((body, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xrefAt = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 8 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`
  // Every byte is ASCII by construction (esc folds the strings), so the
  // string length is the byte length the xref offsets were counted in.
  const bytes = new Uint8Array(out.length)
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0x7f
  return bytes
}

/** Hand the sheet to the browser as a file. */
export function downloadBytes(bytes, filename, type = 'application/pdf') {
  const blob = new Blob([bytes], { type })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}

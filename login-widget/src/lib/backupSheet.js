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
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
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

/** The code in even groups, three a line: an nsec (63 characters) in nines
 *  of seven, an ncryptsec (162) in eighteen of nine. Both divide exactly, so
 *  no line ends on a stray character. */
export function groupCode(code) {
  const str = String(code || '')
  const size = str.startsWith('ncryptsec1') ? 9 : 7
  const groups = str.match(new RegExp(`.{1,${size}}`, 'g')) || []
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
 * The sheet's PDF bytes. A locked key (ncryptsec) prints with the password
 * caveats; a plain key (nsec) prints with the "anyone holding this" ones.
 * Since 2026-12-09 the sign-up offers the sheet for a locked key only (Reed:
 * a plain key in a downloaded file is forgotten in a phone's Downloads); the
 * plain variant stays because the tests and older callers build it. The words are Nostr's own,
 * on purpose (Reed, same day): the member must know this is a Nostr private
 * key that other apps log in with, not a site password.
 *
 * @param {object} a
 * @param {string} a.name       the account's display name
 * @param {string} a.code       the key: ncryptsec (locked) or nsec (plain)
 * @param {string} a.npub       the public address, printed small
 * @param {{size:number, runs:number[][]}} a.qr  from qrFromSvg, of `code`
 * @param {number} [a.createdAt]
 * @returns {Uint8Array}
 */
export function buildBackupSheet({ name, code, npub, qr, createdAt = Date.now() }) {
  const locked = /^ncryptsec1[02-9ac-hj-np-z]{150,}$/.test(code || '')
  if (!locked && !/^nsec1[02-9ac-hj-np-z]{58}$/.test(code || '')) throw new Error('not a backup code')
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
  const para = (top, str, size, maxW, x = MARGIN, color = INK, lead = 1.36) => {
    const lines = wrap(str, size, maxW)
    lines.forEach((l, i) => text(x, top + i * size * lead, l, size, 'F1', color))
    return top + lines.length * size * lead
  }
  const bullets = (top, items, size = 10.5) => {
    for (const c of items) {
      ops.push(`${BRAND} rg ${MARGIN + 2} ${(PAGE_H - top + 3).toFixed(2)} 4 4 re f`)
      top = para(top, c, size, PAGE_W - 2 * MARGIN - 20, MARGIN + 20) + 5
    }
    return top
  }

  // The band and the letterhead.
  ops.push(`${BRAND} rg 0 ${PAGE_H - 10} ${PAGE_W} 10 re f`)
  text(MARGIN, 64, 'OnlyBoosts', 22, 'F2', BRAND)
  const label = 'NOSTR KEY BACKUP'
  ops.push(`${MUTED} rg BT /F2 9 Tf 2 Tc ${(PAGE_W - MARGIN - widthOf(label, 9, HELV_BOLD) - 2 * label.length).toFixed(2)} ${y(60)} Td (${label}) Tj ET`)
  ops.push('0 Tc')

  // Whose key it is.
  text(MARGIN, 104, 'The Nostr account of', 11, 'F1', MUTED)
  const nameSize = widthOf(who, 28, HELV_BOLD) > PAGE_W - 2 * MARGIN ? 20 : 28
  text(MARGIN, 104 + nameSize + 8, who, nameSize, 'F2')
  const dateLine = formatDate(createdAt)
  text(MARGIN, 104 + nameSize + 30, dateLine ? `Created on OnlyBoosts, ${dateLine}.` : 'Created on OnlyBoosts.', 11, 'F1', MUTED)
  rule(192)

  // The QR on the left, the key on the right.
  const qrTop = 214
  const qrSide = 180
  const mod = qrSide / qr.size
  ops.push(`${INK} rg`)
  for (const [mx, my, mw] of qr.runs) {
    ops.push(`${(MARGIN + mx * mod).toFixed(3)} ${(PAGE_H - qrTop - (my + 1) * mod).toFixed(3)} ${(mw * mod).toFixed(3)} ${mod.toFixed(3)} re`)
  }
  ops.push('f')
  const colX = MARGIN + qrSide + 28
  const colW = PAGE_W - MARGIN - colX
  text(colX, qrTop + 12, locked ? 'Your locked Nostr key' : 'Your Nostr secret key (nsec)', 12, 'F2')
  const codeLines = groupCode(code)
  const codeSize = locked ? 12 : 15
  const codeLead = locked ? 18 : 24
  codeLines.forEach((l, i) => text(colX, qrTop + 38 + i * codeLead, l, codeSize, 'F3'))
  const afterCode = qrTop + 38 + codeLines.length * codeLead + 2
  para(afterCode, locked
    ? 'It opens only with your backup password, which is not on this sheet. The square holds the same key.'
    : 'This is the key itself: anyone holding it can use the account. The square holds the same key.', 9.5, colW, colX, MUTED)
  rule(qrTop + qrSide + 22)

  // How to log back in.
  let top = qrTop + qrSide + 50
  text(MARGIN, top, 'Logging Back In to OnlyBoosts', 13, 'F2')
  top += 22
  const steps = [
    'Go to onlyboosts.social and press Log in.',
    'Choose Log in with your backup.',
    locked
      ? 'Type the key exactly as printed (the spaces do not matter), then your backup password.'
      : 'Type the key exactly as printed. The spaces do not matter.',
  ]
  steps.forEach((s, i) => {
    text(MARGIN, top, `${i + 1}.`, 10.5, 'F2', BRAND)
    top = para(top, s, 10.5, PAGE_W - 2 * MARGIN - 20, MARGIN + 20) + 2
  })

  // Using it elsewhere.
  top += 12
  text(MARGIN, top, 'Using It in Other Nostr Apps', 13, 'F2')
  top += 22
  top = para(top, locked
    ? 'This is a standard Nostr key, so the account works in any Nostr app: Boost Me Bitch, Primal and Fountain, and signer apps such as Amber, Clave and Sidecar, which hold the key and log you in to the rest. An app that accepts a locked key (an ncryptsec) asks for the password; one that wants the plain key (nsec) can be given it from the OnlyBoosts account menu while you are logged in.'
    : 'This is a standard Nostr key, so the account works in any Nostr app: Boost Me Bitch, Primal and Fountain, and signer apps such as Amber, Clave and Sidecar, which hold the key and log you in to the rest.', 10.5, PAGE_W - 2 * MARGIN) + 4

  // Why it is private.
  top += 12
  text(MARGIN, top, 'Keeping It Safe', 13, 'F2')
  top += 22
  bullets(top, locked
    ? [
        'This is a private key, not a password. It cannot be reset or changed, and whoever opens it is you.',
        'Keep the password apart from this sheet. Without it the backup cannot be opened, and nobody can reset it.',
        'OnlyBoosts keeps no copy of the key or the password, and will never ask you for either.',
      ]
    : [
        'This is a private key, not a password. It cannot be reset or changed, and anyone holding this sheet can use the account.',
        'Store it like a passport, not on the fridge. OnlyBoosts keeps no copy and cannot recover it.',
        'Type it only into apps you trust. OnlyBoosts will never ask you for it.',
      ])

  rule(PAGE_H - 62)
  text(MARGIN, PAGE_H - 44, `Public address (npub): ${npub || ''}`, 8, 'F3', MUTED)

  const stream = ops.join('\n')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 4 0 R /F2 5 0 R /F3 6 0 R >> >> /Contents 7 0 R >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Title (Nostr key backup) /Producer (OnlyBoosts) >>',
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

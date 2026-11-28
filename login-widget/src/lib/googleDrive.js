// The Google Drive backup of a created Nostr account (since 2026-11-28;
// docs/onboarding.md).
//
// What Google holds: one small file in the account's Drive `appDataFolder`,
// the hidden per-app folder that never appears in the Drive UI and that no
// other app can read. The file carries the PASSWORD-LOCKED key (NIP-49
// `ncryptsec`) and nothing else that names the account; the pubkey exists
// only inside the ciphertext. Google cannot open it, and neither can we: the
// password never leaves the page. No server is involved; the browser talks to
// Google's REST API with a short-lived token held in memory.
//
// The construction follows BMB's (lib/nostr/drive-backup.ts, ported from
// Wisp), with one change: BMB locks its blob with a PIN under Argon2id salted
// by the Google account id; this one stores the same NIP-49 lock the backup
// sheet carries, under the same password, so the member has one password and
// one format, and any NIP-49 app can open the file if they ever download it.
//
// ⚠️ `appDataFolder` BELONGS TO THE GOOGLE CLOUD PROJECT, NOT TO THE DOMAIN.
// A backup saved here can be restored only through OnlyBoosts' own OAuth
// client; Boost Me Bitch's Google sign-in cannot see it, and ours cannot see
// theirs. It is a recovery route for this site, not a way to carry the
// account elsewhere; the key itself does that.
//
// Scope: `drive.appdata` only, which Google classes as non-sensitive, so the
// consent screen needs brand verification and nothing heavier (BMB's
// docs/ops.md, measured on their project 2026-07-29).
//
// ⚠️ THE FEATURE IS OFF UNTIL `GOOGLE_CLIENT_ID` IS SET. Every Drive button
// reads `driveConfigured()`, so with an empty id nothing about Google renders.

export const GOOGLE_CLIENT_ID = ''

const GIS_SRC = 'https://accounts.google.com/gsi/client'
const SCOPE = 'https://www.googleapis.com/auth/drive.appdata'
const FILES_URL = 'https://www.googleapis.com/drive/v3/files'
const UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files'
const REQUEST_TIMEOUT_MS = 30000
const TOKEN_TIMEOUT_MS = 90000
const MAX_FILE_BYTES = 64 * 1024
const MAX_LIST_BYTES = 256 * 1024
const MAX_FILES_READ = 10

export function driveConfigured() {
  return !!GOOGLE_CLIENT_ID
}

let gisPromise = null
/** Load Google's sign-in script once. Called early (when the step that offers
 *  Drive mounts) so the button press can open the consent popup inside the
 *  gesture, which is what keeps Safari from blocking it. */
export function preloadGoogle() {
  if (!driveConfigured()) return Promise.resolve(false)
  if (typeof window === 'undefined') return Promise.resolve(false)
  if (window.google?.accounts?.oauth2) return Promise.resolve(true)
  if (gisPromise) return gisPromise
  gisPromise = new Promise((resolve, reject) => {
    const el = document.createElement('script')
    el.src = GIS_SRC
    el.async = true
    el.onload = () => resolve(true)
    el.onerror = () => {
      gisPromise = null
      reject(new Error('Google sign-in could not load. A content blocker may be stopping it.'))
    }
    document.head.appendChild(el)
  })
  return gisPromise
}

let cachedToken = null   // { token, expiresAt }, memory only

/** An access token for drive.appdata. Must be called from a click handler
 *  with the script already loaded, or the popup is blocked. */
export function requestDriveToken() {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60000) return Promise.resolve(cachedToken.token)
  return new Promise((resolve, reject) => {
    const gis = window.google?.accounts?.oauth2
    if (!gis) { reject(new Error('Google sign-in has not loaded yet. Try again in a moment.')); return }
    let settled = false
    const finish = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v) } }
    const timer = setTimeout(() => finish(reject, new Error("Google didn't respond. Check for a blocked popup, then try again.")), TOKEN_TIMEOUT_MS)
    const client = gis.initTokenClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: SCOPE,
      callback: (r) => {
        if (r?.access_token) {
          cachedToken = { token: r.access_token, expiresAt: Date.now() + (Number(r.expires_in) || 3000) * 1000 }
          finish(resolve, r.access_token)
        } else {
          finish(reject, new Error('Google did not allow access to Drive.'))
        }
      },
      error_callback: (e) => {
        const type = e?.type || 'unknown'
        console.warn(`[google] token request failed: type=${type} origin=${window.location.origin}`)
        finish(reject, new Error(type === 'popup_failed_to_open'
          ? 'Your browser blocked the Google window. Allow popups for this site, then try again.'
          : "Google sign-in didn't finish. Try again."))
      },
    })
    client.requestAccessToken({ prompt: '' })
  })
}

async function driveFetch(url, token, init = {}) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS)
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal, headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` } })
    if (res.status === 401) { cachedToken = null; throw new Error('Google access expired. Try again.') }
    return res
  } finally {
    clearTimeout(timer)
  }
}

async function cappedText(res, max) {
  const text = await res.text()
  if (text.length > max) throw new Error('Google sent more than a backup holds.')
  return text
}

/** Save a locked key to the hidden app folder. Returns the file id. */
export async function saveToDrive(token, ncryptsec) {
  if (!/^ncryptsec1[02-9ac-hj-np-z]+$/.test(ncryptsec || '')) throw new Error('Only a password-locked key is saved to Drive.')
  const boundary = 'ob' + Math.random().toString(36).slice(2)
  // An opaque name: nothing in the file's metadata says whose key it is.
  const name = 'ob-' + Math.random().toString(36).slice(2, 10) + '.json'
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
    JSON.stringify({ name, parents: ['appDataFolder'], mimeType: 'application/json' }) +
    `\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n` +
    JSON.stringify({ v: 1, ncryptsec, savedAt: new Date().toISOString().slice(0, 10) }) +
    `\r\n--${boundary}--`
  const res = await driveFetch(`${UPLOAD_URL}?uploadType=multipart&fields=id`, token, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  })
  if (!res.ok) throw new Error(`Saving to Google Drive failed (${res.status}).`)
  const json = JSON.parse(await cappedText(res, 16 * 1024))
  return json.id
}

/** The locked keys in the hidden app folder, newest first. */
export async function readDriveBackups(token) {
  const q = new URLSearchParams({ spaces: 'appDataFolder', fields: 'files(id,name,createdTime)', orderBy: 'createdTime desc', pageSize: String(MAX_FILES_READ) })
  const res = await driveFetch(`${FILES_URL}?${q}`, token)
  if (!res.ok) throw new Error(`Reading Google Drive failed (${res.status}).`)
  const files = JSON.parse(await cappedText(res, MAX_LIST_BYTES)).files || []
  const out = []
  for (const f of files.slice(0, MAX_FILES_READ)) {
    try {
      const r = await driveFetch(`${FILES_URL}/${encodeURIComponent(f.id)}?alt=media`, token)
      if (!r.ok) continue
      const blob = JSON.parse(await cappedText(r, MAX_FILE_BYTES))
      if (typeof blob?.ncryptsec === 'string' && blob.ncryptsec.startsWith('ncryptsec1')) {
        out.push({ id: f.id, ncryptsec: blob.ncryptsec, createdTime: f.createdTime || '' })
      }
    } catch {}
  }
  return out
}

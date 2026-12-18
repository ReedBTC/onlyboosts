/**
 * Feedback to the site's own store (docs/feedback.md): a send from the
 * /feedback page (a call booking included), the owner's read on
 * /feedback-inbox, and the owner's edit of the times offered for a call.
 *
 * Every request is signed here, inside the widget, as a NIP-98 HTTP auth
 * event (kind 27235) naming the exact URL, the method and the body's sha256;
 * the endpoint checks it (functions/_shared/nip98.js). The kind is in the
 * remote signer's perms (SIGNER_PERM_KINDS) and NOT in what the page's
 * `signEvent` will sign (SITE_SIGN_KINDS), so a script on the page can ask
 * for a send or a read through `window.LBLogin` but cannot mint a signature
 * for anything else.
 *
 * ⚠️ NOT THE BUG REPORT'S ROUTE. A bug report is a public note; feedback is
 * posted to the site and never published anywhere.
 */
import { NDKEvent } from '@nostr-dev-kit/ndk'
import { getNDK, signWithTimeout } from './ndk.js'

export const FEEDBACK_PATH = '/api/feedback'
export const NIP98_KIND = 27235
const FEEDBACK_TIMEOUT_MS = 20_000

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

function base64Utf8(text) {
  const bytes = new TextEncoder().encode(text)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin)
}

/** `Authorization: Nostr <base64>` for one request, signed by the member. */
export async function nip98Header(url, method, body = null) {
  const tags = [['u', url], ['method', method]]
  if (body != null) tags.push(['payload', await sha256Hex(body)])
  const ev = new NDKEvent(getNDK())
  ev.kind = NIP98_KIND
  ev.content = ''
  ev.tags = tags
  ev.created_at = Math.floor(Date.now() / 1000)
  await signWithTimeout(ev)
  return 'Nostr ' + base64Utf8(JSON.stringify(await ev.toNostrEvent()))
}

export const SLOTS_PATH = '/api/feedback/slots'

async function request(method, payload = null, path = FEEDBACK_PATH) {
  const url = window.location.origin + path
  const body = payload == null ? null : JSON.stringify(payload)
  const auth = await nip98Header(url, method, body)
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), FEEDBACK_TIMEOUT_MS)
  let res
  try {
    res = await fetch(url, {
      method,
      headers: body == null ? { Authorization: auth } : { Authorization: auth, 'Content-Type': 'application/json' },
      body: body == null ? undefined : body,
      cache: 'no-store',
      signal: ctrl.signal,
    })
  } catch (e) {
    throw new Error(e?.name === 'AbortError' ? 'The site took too long to answer. Try again.' : 'Could not reach the site. Check your connection and try again.')
  } finally {
    clearTimeout(timer)
  }
  let data = null
  try { data = await res.json() } catch {}
  if (!res.ok) {
    const err = new Error((data && typeof data.error === 'string' && data.error) || `The site answered ${res.status}.`)
    err.status = res.status
    err.data = data
    throw err
  }
  return data || {}
}

/** Send one piece of feedback ({ type, answers | text | voice }). */
export function postFeedback(payload) { return request('POST', payload) }

/** Every entry and every offered time, for a reader; 403 for anyone else. */
export function getFeedback() { return request('GET') }

/** Replace the times offered for a call (readers only). */
export function putSlots(slots) { return request('PUT', { slots }, SLOTS_PATH) }

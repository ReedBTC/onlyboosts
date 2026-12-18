/**
 * Blossom upload — NIP-94 / BUD-02 upload to blossom.primal.net.
 *
 * Ported from mynostr/src/lib/blossom.js. Same server, same auth shape
 * (kind 24242 with sha256 hash + 5-min expiration). Images (the bug report's
 * screenshot, the onboarding's photo) sign with the logged-in user's signer,
 * or with the onboarding's explicit one. A voice boost (2026-12-06, Local
 * Bitcoiners' `uploadBlob` ported with it) signs with the user's signer when
 * they boost as themselves and with a throwaway key otherwise
 * (`throwaway: true`), because a boost sent anonymously or signed out must
 * not put the person's npub on the upload.
 */
import { getNDK, signWithTimeout } from './ndk.js'
import { NDKEvent } from '@nostr-dev-kit/ndk'
import { generateSecretKey, finalizeEvent } from 'nostr-tools'

const BLOSSOM_SERVER = 'https://blossom.primal.net'

async function sha256Hex(buffer) {
  if (!crypto?.subtle) {
    throw new Error('Image upload requires HTTPS or localhost. LAN access over HTTP is not supported.')
  }
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer)
  return Array.from(new Uint8Array(hashBuffer))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
}

async function buildAuthEvent(fileHash, { signer = null, throwaway = false, content = 'Upload image' } = {}) {
  const expiration = Math.floor(Date.now() / 1000) + 60 * 5
  const tags = [
    ['t', 'upload'],
    ['x', fileHash],
    ['expiration', String(expiration)],
  ]
  if (throwaway) {
    return JSON.stringify(finalizeEvent({
      kind: 24242,
      created_at: Math.floor(Date.now() / 1000),
      content,
      tags,
    }, generateSecretKey()))
  }

  const ndk = getNDK()
  const event = new NDKEvent(ndk)
  event.kind = 24242
  event.content = content
  event.tags = tags
  // An explicit signer is the onboarding's: the new account's key signs
  // its own photo upload before the account is the session's signer.
  if (signer) await event.sign(signer)
  else await signWithTimeout(event)
  return JSON.stringify(await event.toNostrEvent())
}

export async function uploadToBlossom(file, opts = {}) {
  const { url } = await uploadBlob(file, opts)
  return url
}

/**
 * Upload and answer { url, sha256 }: the hash is the one computed here, and a
 * server that reports a different one is refused, so a caller can trust that
 * the URL names these bytes. `timeoutMs` bounds the whole PUT.
 * `isCancelled`, when given, is asked once more after the signature and
 * before anything is sent: a person who closed the form while their signer
 * was asking has changed their mind, and nothing goes to the server.
 * `server` is Primal's unless the caller names another: the feedback voice
 * note goes to the site's own (blossom.onlyboosts.social, 2026-12-18); every
 * other upload, the voice boost's included, is unchanged. A refusal throws an
 * Error carrying the server's `status` and its `X-Reason` as `reason`, so a
 * caller can say what happened in its own words.
 */
export async function uploadBlob(file, { signer = null, throwaway = false, content, timeoutMs = 90_000, isCancelled = null, server = BLOSSOM_SERVER } = {}) {
  const buffer = await file.arrayBuffer()
  const hash = await sha256Hex(buffer)
  const authEventJson = await buildAuthEvent(hash, { signer, throwaway, content })
  if (isCancelled?.()) throw new Error('cancelled')
  const authHeader = 'Nostr ' + btoa(authEventJson)

  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  let res
  try {
    res = await fetch(`${server}/upload`, {
      method: 'PUT',
      headers: {
        'Authorization': authHeader,
        'Content-Type': file.type || 'application/octet-stream',
      },
      body: buffer,
      signal: ac.signal,
    })
  } catch (e) {
    throw new Error(ac.signal.aborted ? 'Blossom upload timed out' : `Blossom upload failed: ${e?.message || e}`)
  } finally {
    clearTimeout(timer)
  }

  if (!res.ok) {
    const reason = (res.headers.get('x-reason') || '').slice(0, 200)
    const msg = (reason || await res.text().catch(() => '')).slice(0, 200)
    const err = new Error(`Blossom upload failed (${res.status})${msg ? ': ' + msg : ''}`)
    err.status = res.status
    err.reason = reason
    throw err
  }

  const data = await res.json()
  const url = data.url || data.nip94_event?.tags?.find(t => t[0] === 'url')?.[1]
  if (!url) throw new Error('Blossom response missing URL')
  if (data.sha256 && data.sha256 !== hash) throw new Error('Blossom stored different bytes than were sent')
  return { url, sha256: hash }
}

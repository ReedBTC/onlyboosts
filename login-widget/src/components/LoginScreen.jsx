import { useState, useEffect, useRef } from 'react'
import { NDKNip07Signer, NDKPrivateKeySigner } from '@nostr-dev-kit/ndk'
import { nip19 } from 'nostr-tools'
import { createNostrConnectURI } from 'nostr-tools/nip46'
import { QRCodeSVG } from 'qrcode.react'
import { getNDK, resetNDK, connectAndWait, ensureUserWriteRelays } from '../lib/ndk.js'
import { withTimeout } from '../lib/utils.js'
import { useIsMobile } from '../hooks/useIsMobile.js'
import {
  connectViaBunkerUrl,
  connectViaNostrConnectUri,
  generateSecretKey,
  getPublicKey,
  bytesToHex,
  hexToBytes,
} from '../lib/nip46Signer.js'
import {
  saveSession,
  buildExtensionRecord,
  buildNip46Record,
  fetchUserProfile,
} from '../lib/sessionPersistence.js'
import ReportLink from './ReportLink.jsx'
import { detectPlatform, claveConnectLink } from '../lib/nostrApps.js'
import { signerPerms } from '../lib/siteApi.js'

// Mobile NIP-46 flows need to survive tab reloads and WebSocket suspensions
// — user taps a signer app, approves, comes back, but the browser tab was
// reaped or the relay socket was suspended while they were away. If we
// generate a fresh local secret on every mount, the bunker's reply (sent to
// the old #p filter) is invisible to the new subscription.
//
// Persist enough to rebuild the SAME nostrconnect URI: the client secret
// (hex) and the URI string itself (which carries the shared secret, relays,
// and client pubkey). On restore, reuse both so the bunker's already-
// published response event arrives at a filter that matches.
//
// sessionStorage (not localStorage) because the clientSecret is the hex
// secret key of the ephemeral identity and the URI query-string carries the
// handshake secret — both sensitive and only needed for the duration of the
// in-flight login. sessionStorage dies with the tab, which is the right
// lifetime.
const PENDING_NIP46_KEY = 'lb_pending_nip46'
const PENDING_NIP46_MAX_AGE_MS = 10 * 60 * 1000

function savePendingNip46(state) {
  try {
    if (!state?.clientSecret || !state?.nostrConnectUri) return
    sessionStorage.setItem(PENDING_NIP46_KEY, JSON.stringify({
      clientSecret: state.clientSecret,
      nostrConnectUri: state.nostrConnectUri,
      createdAt: Date.now(),
    }))
  } catch {}
}

function loadPendingNip46() {
  try {
    const raw = sessionStorage.getItem(PENDING_NIP46_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed?.clientSecret || !parsed?.nostrConnectUri) return null
    if (Date.now() - Number(parsed.createdAt) > PENDING_NIP46_MAX_AGE_MS) {
      sessionStorage.removeItem(PENDING_NIP46_KEY)
      return null
    }
    return parsed
  } catch {
    return null
  }
}

function clearPendingNip46() {
  try { sessionStorage.removeItem(PENDING_NIP46_KEY) } catch {}
}

// Top-level (stable identity) — safe to use as a JSX element type. The
// stateful sections below it are deliberately render *helpers* called as
// `{renderKeySection()}`, NOT components used as `<KeySection />`: an
// arrow component defined inside LoginScreen gets a new function identity
// every render, so React treats it as a different element type and
// unmounts/remounts the whole subtree — which drops input focus (and the
// mobile keyboard) on every keystroke in the nsec/bunker fields. Calling
// them as functions inlines their elements into LoginScreen's own tree,
// so <input> identity is stable across renders.
/**
 * ⚠️ THE RULES WERE WHITE ON A WHITE PANEL, so this rendered as a bare "or"
 * floating between two blocks. The mechanical dark-to-light recolour took the
 * dark theme's `bg-neutral-800` (a line lighter than its page) to
 * `--modal-field`, which on the light theme is the brightest surface there is.
 *
 * It matters more here than the same pattern did in the boost modal, where a
 * divider was removed for reading as a section break: **these three ARE
 * different sections.** An extension, a pasted key and a remote signer are
 * three unrelated ways in, not two halves of one choice, so the break is the
 * information rather than noise.
 */
const Divider = () => (
  <div className="flex items-center gap-3" aria-hidden="true">
    <div className="flex-1 h-px bg-[var(--modal-line,#b9d4e6)]" />
    <span className="text-[10px] uppercase tracking-wider text-[var(--muted,#5a7488)]">or</span>
    <div className="flex-1 h-px bg-[var(--modal-line,#b9d4e6)]" />
  </div>
)

export default function LoginScreen({ onLogin, onCreateAccount, onRestoreBackup, embedded = false }) {
  const isMobile = useIsMobile()
  // An iPhone gets a second button, Open in Clave (nostrApps.js#claveConnectLink).
  const [onIos] = useState(() => detectPlatform() === 'ios')
  const [nsecValue, setNsecValue] = useState('')
  const [bunkerValue, setBunkerValue] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  // Mid-flow loading sub-state — tells the user *what* we're waiting on.
  // Especially valuable for the extension flow on mobile where a permission
  // popup may have appeared in a place the user can't easily see (Firefox
  // Android tucks them under the menu).
  const [loadingStep, setLoadingStep] = useState('')
  const [hasExtension, setHasExtension] = useState(false)
  const [ncTab, setNcTab] = useState(null) // 'qr' | 'paste' — set after mount based on device
  const [qrUri, setQrUri] = useState(null)
  const [qrWaiting, setQrWaiting] = useState(false)
  const [copied, setCopied] = useState(false)
  // Bunker/NIP-46 can request user-approval via a web URL (nsec.app etc).
  // On mobile, window.open from an async callback is blocked by popup blockers,
  // so we surface the URL in the UI for the user to tap manually. The *user
  // gesture* of tapping the rendered link bypasses the blocker.
  const [authUrl, setAuthUrl] = useState(null)
  const qrSignerRef = useRef(null)
  // Bus the active QR flow listens to for "resubscribe now" signals.
  // Fired by the visibilitychange handler when the tab returns from
  // background — tears down the bunker-reply WebSocket pool and rebuilds
  // it, in case the OS killed the original sockets.
  const qrResubscribeBusRef = useRef(null)
  // "Did your approval seem to get lost?" prompt visibility.
  // Set when, after a tab-return resubscribe on mobile, the bunker still
  // hasn't replied within ~10s — the irrecoverable ephemeral-event case
  // (NIP-46 24133 isn't retained by relays per NIP-01). User taps Retry
  // to start a fresh URI + fresh approval.
  const [qrStuckPrompt, setQrStuckPrompt] = useState(false)
  const qrStuckTimerRef = useRef(null)
  // The first screen's drawers (Reed, 2026-11-28: "I don't want people to
  // have to scroll a mile"). Open in Signer App is the button nearly everyone
  // presses, so the copy link, the bunker string, the troubleshooting notes
  // and the pasted nsec each sit one press away, closed by default.
  const [ncMore, setNcMore] = useState(false)
  const [ncHelp, setNcHelp] = useState(false)
  const [keyOpen, setKeyOpen] = useState(false)
  // Token for the extension-detection poll so a competing login flow can abort it.
  const extPollTokenRef = useRef({ aborted: true })

  function abortExtensionPoll() {
    extPollTokenRef.current.aborted = true
  }

  useEffect(() => {
    if (window.nostr) { setHasExtension(true); return }
    const interval = setInterval(() => {
      if (window.nostr) { setHasExtension(true); clearInterval(interval) }
    }, 100)
    const timeout = setTimeout(() => clearInterval(interval), 3000)
    return () => { clearInterval(interval); clearTimeout(timeout) }
  }, [])

  // Default Nostr Connect tab based on device
  useEffect(() => {
    setNcTab(isMobile ? 'paste' : 'qr')
  }, [isMobile])

  // Auto-start the QR flow ONLY on mobile — pre-generating the
  // nostrconnect:// URI so the first tap of "Open in Signer App"
  // navigates immediately instead of stalling on link generation.
  useEffect(() => {
    if (isMobile) startQrFlow()
    return () => {
      if (qrSignerRef.current) {
        try { qrSignerRef.current.abort?.() } catch {}
        qrSignerRef.current = null
      }
    }
  }, [isMobile]) // eslint-disable-line react-hooks/exhaustive-deps

  // Mobile NIP-46 recovery. Background tabs on iOS Safari / Chrome iOS
  // get their WebSockets killed within ~30s. The bunker's reply (kind
  // 24133) is ephemeral so any reply that arrived while we were
  // suspended is gone from the relay — but the bunker may still be
  // online and willing to retry on reconnect, OR the user may need to
  // re-approve. Two-stage recovery on visibility resume:
  //
  //   1. Fire 'resubscribe' on the active flow's bus → connectViaNostr-
  //      ConnectUri rebuilds its pool with fresh sockets.
  //   2. Arm a 10s timer. If still waiting at the end, surface a "Did
  //      your approval get lost?" retry prompt.
  useEffect(() => {
    function onVis() {
      if (document.visibilityState !== 'visible') return
      if (!qrWaiting) return
      if (qrResubscribeBusRef.current) {
        try {
          qrResubscribeBusRef.current.dispatchEvent(new Event('resubscribe'))
        } catch {}
      }
      if (qrStuckTimerRef.current) clearTimeout(qrStuckTimerRef.current)
      // 5s on mobile (was 10s) — when the user comes back from the signer
      // app and we haven't received the response, it's almost always
      // because the OS killed the WebSocket while they were tabbed away
      // and the bunker's reply landed on a now-dead socket. Faster prompt
      // = faster path to "fresh URI, try once more" recovery.
      const stuckDelay = isMobile ? 5000 : 10000
      qrStuckTimerRef.current = setTimeout(() => {
        qrStuckTimerRef.current = null
        if (qrSignerRef.current && qrWaiting) {
          setQrStuckPrompt(true)
        }
      }, stuckDelay)
    }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [qrWaiting, isMobile])

  function cancelActiveQrFlow() {
    if (qrSignerRef.current) {
      try { qrSignerRef.current.abort?.() } catch {}
      qrSignerRef.current = null
    }
    setQrWaiting(false)
    clearPendingNip46()
    abortExtensionPoll()
  }

  // Detect Firefox WebExtensions message-channel errors that fire when the
  // extension opened a permission popup but the user hasn't tapped it yet.
  // Once the user approves the origin, subsequent calls succeed silently.
  function isExtensionApprovalPendingError(msg) {
    return /onMessage listener went out of scope|message channel closed|Receiving end does not exist/i.test(msg || '')
  }

  // The actual NIP-07 handshake. Pulled out of loginWithExtension so we
  // can call it twice for the auto-retry on the "approval pending" error.
  async function performExtensionLogin() {
    resetNDK()
    const signer = new NDKNip07Signer()
    const ndk = getNDK()
    ndk.signer = signer
    setLoadingStep('Approve in your extension…')
    // 60s ceiling because mobile users may have to dig through a menu
    // to find the extension's approval popup (Firefox Android tucks it
    // under the main menu). The timeout is only hit on failure, so a
    // longer ceiling doesn't slow down the happy path.
    await withTimeout(signer.blockUntilReady(), 60000, '__timeout__')
    setLoadingStep('Connecting to relays…')
    await connectAndWait(ndk)
    const pubkey = await signer.user()
    await ensureUserWriteRelays(ndk, pubkey.pubkey)
    const user = await fetchUserProfile(ndk, pubkey.pubkey)
    saveSession(buildExtensionRecord(pubkey.pubkey))
    return user
  }

  async function loginWithExtension() {
    setError('')
    setLoading(true)
    setLoadingStep('Looking for your extension…')
    const token = { aborted: false }
    extPollTokenRef.current = token
    // 3000ms (was 1500) — content-script injection on mobile (especially
    // Firefox Android with nos2x-fox) can take 2–3s on slow devices, and
    // bailing too early gave a misleading "no extension detected" error
    // even when the extension was installed and working.
    if (!window.nostr) {
      const start = Date.now()
      while (!window.nostr && !token.aborted && Date.now() - start < 3000) {
        await new Promise(r => setTimeout(r, 100))
      }
    }
    if (token.aborted) { setLoading(false); setLoadingStep(''); return }
    if (!window.nostr) {
      const insecureOrigin = typeof window !== 'undefined'
        && window.location?.protocol === 'http:'
        && window.location?.hostname !== 'localhost'
        && window.location?.hostname !== '127.0.0.1'
      const base = 'No Nostr extension detected. Supported: Alby, nos2x, keys.band, Nostore.'
      const originHint = insecureOrigin
        ? ' If you have one installed, this page origin may not be permitted — try http://localhost instead of a LAN IP, or use HTTPS.'
        : ''
      setError(base + originHint)
      setLoading(false)
      setLoadingStep('')
      return
    }
    try {
      const user = await performExtensionLogin()
      onLogin(user)
    } catch (err) {
      const msg = err?.message || 'unknown error'
      if (msg === '__timeout__') {
        setError('Extension did not respond in time. If you are using keys.band, open the extension and approve this site first, then try again.')
      } else if (isExtensionApprovalPendingError(msg)) {
        // First attempt failed because of the message-channel race. Show
        // the helpful prompt, then auto-retry once after a 5s delay —
        // that's typically enough time for the user to find and tap the
        // approval popup. If THAT fails, we keep the error and let the
        // user retry manually.
        setLoadingStep('Waiting for extension approval…')
        setError('Your extension needs to approve this site. Open the extension (Firefox menu → Extensions → nos2x / Alby / etc.), tap Allow on the pending prompt — we\'ll retry automatically.')
        await new Promise(r => setTimeout(r, 5000))
        try {
          const user = await performExtensionLogin()
          setError('')
          onLogin(user)
        } catch (retryErr) {
          const retryMsg = retryErr?.message || 'unknown error'
          if (isExtensionApprovalPendingError(retryMsg)) {
            setError('Still waiting on your extension. Open it, tap Allow on the pending prompt for this site, then click Login again.')
          } else if (retryMsg === '__timeout__') {
            setError('Extension did not respond in time. Try opening the extension manually and approving this site, then click Login again.')
          } else {
            setError('Extension login failed: ' + retryMsg)
          }
        }
      } else {
        setError('Extension login failed: ' + msg)
      }
    } finally {
      setLoading(false)
      setLoadingStep('')
    }
  }

  async function loginWithKey() {
    setError('')
    cancelActiveQrFlow()
    // Lowercase the value before bech32 decode. Bech32 is case-sensitive
    // in the sense that mixed-case strings are invalid — and iOS likes
    // to capitalize the first character of pasted text, producing
    // "Nsec1..." which fails decode with a confusing "Invalid checksum".
    // All-lowercase is what nip19.decode wants.
    const val = nsecValue.trim().toLowerCase()
    if (!val) {
      setError('Please paste your nsec key.')
      return
    }
    setLoading(true)
    try {
      resetNDK()
      const decoded = nip19.decode(val)
      const ndk = getNDK()

      if (decoded.type !== 'nsec') {
        throw new Error('Input must be an nsec private key.')
      }

      const signer = new NDKPrivateKeySigner(decoded.data)
      ndk.signer = signer
      await connectAndWait(ndk)
      const ndkUser = await signer.user()
      await ensureUserWriteRelays(ndk, ndkUser.pubkey)
      const user = await fetchUserProfile(ndk, ndkUser.pubkey)
      // nsec is in-memory only — intentionally not persisted.
      onLogin(user)
    } catch (err) {
      setError(err.message || 'Invalid key.')
    } finally {
      setLoading(false)
      setNsecValue('')
    }
  }

  function switchNcTab(tab) {
    if (qrSignerRef.current) {
      try { qrSignerRef.current.abort?.() } catch {}
      try { qrSignerRef.current.close?.() } catch {}
      qrSignerRef.current = null
    }
    setQrUri(null)
    setQrWaiting(false)
    setError('')
    clearPendingNip46()
    setNcTab(tab)
  }

  async function startQrFlow() {
    setError('')
    setQrStuckPrompt(false)
    if (qrStuckTimerRef.current) {
      clearTimeout(qrStuckTimerRef.current)
      qrStuckTimerRef.current = null
    }
    setQrWaiting(true)
    const aborter = new AbortController()
    const resubscribeBus = new EventTarget()
    qrResubscribeBusRef.current = resubscribeBus
    const handle = { abort: () => aborter.abort(), close: () => aborter.abort() }
    qrSignerRef.current = handle
    try {
      const ndk = getNDK()
      await connectAndWait(ndk)

      // The nostrconnect:// transport set. ⚠️ This list is OURS, not the
      // signer's: NIP-46 requires the signer to answer on the relays named
      // in the URI, so on this path the user's own Amber/nsec.app relay
      // settings do not govern the handshake. The bunker:// path below is
      // the reverse — those relays come out of the pasted string.
      //
      // A member has to be reachable BY BOTH SIDES and has to carry kind
      // 24133, which is ephemeral, so nothing is stored and a reply that
      // lands while nobody is subscribed is gone for good. Measured
      // 2026-08-12 by publishing a throwaway 24133 to each and watching a
      // second socket on the same relay for delivery:
      //
      //   relay.primal.net   OK: true, relayed
      //   relay.ditto.pub    OK: true, relayed
      //   nos.lol            OK: true, relayed
      //   relay.mostr.pub    OK: true, relayed   (tested spare, not shipped)
      //   relay.nsec.app     HTTP 502, socket closes 1006 in ~540ms
      //   relay.nostr.band   TCP connect never completes; ~10s, then 1006
      //
      // ⚠️ An OK is not proof of transport. relay.fountain.fm answers
      // `OK: true` to the publish and then CLOSEs the subscription with
      // "kinds not supported", so the event is accepted and never
      // delivered. Test the read side too before adding a member.
      //
      // The two that were dropped were both dead before this measurement
      // and neither was the recent damus.io → ditto.pub swap. nostr.band
      // is the expensive one: a refusal costs half a second, a connect
      // that hangs costs the dialer's full timeout, and the signer pays
      // that wait where this page cannot see it.
      const NC_RELAYS = [
        'wss://relay.primal.net',
        'wss://relay.ditto.pub',
        'wss://nos.lol',
      ]

      // Amber prompts once per scope it hasn't been granted, and the second
      // prompt lands after the user has already tabbed back here, which is
      // where a connect appears to hang. Naming both scopes up front lets
      // the signer approve them on one screen. A signer that ignores `perms`
      // is left exactly where it was, so this cannot regress the handshake.
      //
      // ⚠️ ONE SCOPE PER KIND, NEVER A BLANKET `sign_event` (2026-12-10, the
      // Coordinator's review after the Primal worm): a signer that honours
      // `perms` then signs this site's kinds without asking and asks about
      // anything else, a profile or a follow list included. lib/siteApi.js
      // holds the list beside the global's own.
      const NC_PERMS = signerPerms()

      // Reuse the saved secret + URI if we published one recently.
      let clientSecretKey
      let clientSecret
      let nostrConnectUri
      const pending = loadPendingNip46()
      if (pending) {
        try {
          clientSecretKey = hexToBytes(pending.clientSecret)
          clientSecret = pending.clientSecret
          nostrConnectUri = pending.nostrConnectUri
        } catch {
          clearPendingNip46()
        }
      }
      if (!clientSecretKey) {
        clientSecretKey = generateSecretKey()
        clientSecret = bytesToHex(clientSecretKey)
        const clientPubkey = getPublicKey(clientSecretKey)
        const secretBytes = new Uint8Array(16)
        crypto.getRandomValues(secretBytes)
        const secret = bytesToHex(secretBytes)
        nostrConnectUri = createNostrConnectURI({
          clientPubkey,
          relays: NC_RELAYS,
          perms: NC_PERMS,
          secret,
          name: 'OnlyBoosts',
          url: 'https://onlyboosts.social',
        })
        savePendingNip46({ clientSecret, nostrConnectUri })
      }
      setQrUri(nostrConnectUri)

      const signer = await connectViaNostrConnectUri({
        ndk,
        connectionUri: nostrConnectUri,
        clientSecretKey,
        signal: aborter.signal,
        resubscribeBus,
        onAuthUrl: (url) => {
          try {
            const parsed = new URL(url)
            if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return
            if (!isMobile) {
              window.open(url, '_blank', 'width=600,height=700,noopener,noreferrer')
            }
            setAuthUrl(url)
          } catch {}
        },
        timeoutMs: 300000,
      })

      if (qrSignerRef.current !== handle) {
        try { await signer.close() } catch {}
        return
      }
      qrSignerRef.current = signer
      qrResubscribeBusRef.current = null
      setQrStuckPrompt(false)
      if (qrStuckTimerRef.current) {
        clearTimeout(qrStuckTimerRef.current)
        qrStuckTimerRef.current = null
      }

      setQrWaiting(false)
      setLoading(true)
      ndk.signer = signer
      await connectAndWait(ndk)
      await ensureUserWriteRelays(ndk, signer.pubkey)
      const user = await fetchUserProfile(ndk, signer.pubkey)
      const nip46Record = buildNip46Record({
        clientSecret,
        bunkerPointer: signer.bunkerPointer,
        userPubkey: signer.pubkey,
      })
      if (nip46Record) saveSession(nip46Record)
      clearPendingNip46()
      onLogin(user)
    } catch (err) {
      if (qrSignerRef.current !== handle) return
      setQrWaiting(false)
      qrResubscribeBusRef.current = null
      if (qrStuckTimerRef.current) {
        clearTimeout(qrStuckTimerRef.current)
        qrStuckTimerRef.current = null
      }
      setError('QR login failed: ' + (err.message || 'unknown error'))
    } finally {
      setLoading(false)
    }
  }

  function cancelQrFlow() {
    if (qrSignerRef.current) {
      try { qrSignerRef.current.abort?.() } catch {}
      try { qrSignerRef.current.close?.() } catch {}
      qrSignerRef.current = null
    }
    qrResubscribeBusRef.current = null
    if (qrStuckTimerRef.current) {
      clearTimeout(qrStuckTimerRef.current)
      qrStuckTimerRef.current = null
    }
    setQrStuckPrompt(false)
    setQrUri(null)
    setQrWaiting(false)
    setError('')
    clearPendingNip46()
    startQrFlow()
  }

  async function copyQrUri() {
    if (!qrUri) return
    try {
      await navigator.clipboard.writeText(qrUri)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setError('Could not access the clipboard — select and copy manually.')
    }
  }

  // No openInSignerApp() function — the "Open in Signer App" button is
  // rendered as an actual <a href={qrUri}> below. Anchor taps register as
  // genuine user gestures with the browser, so iOS Safari and Firefox
  // Android won't silently no-op the navigation the way they sometimes
  // do for `window.location.href = scheme://...` from a button onClick.

  async function loginWithBunker() {
    setError('')
    setAuthUrl(null)
    cancelActiveQrFlow()
    const token = bunkerValue.trim()
    if (!token) {
      setError('Please paste your bunker:// connection string.')
      return
    }
    if (!token.startsWith('bunker://')) {
      setError('Connection string must start with bunker://')
      return
    }
    setLoading(true)
    setLoadingStep('Sending connect request…')
    let authRequested = false
    const clientSecretKey = generateSecretKey()
    const clientSecret = bytesToHex(clientSecretKey)
    try {
      resetNDK()
      const ndk = getNDK()
      const signer = await connectViaBunkerUrl({
        ndk,
        bunkerUrl: token,
        clientSecretKey,
        onAuthUrl: (url) => {
          authRequested = true
          try {
            const parsed = new URL(url)
            if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return
            setAuthUrl(url)
            if (!isMobile) {
              try { window.open(url, '_blank', 'width=600,height=700,noopener,noreferrer') } catch {}
            }
          } catch {}
        },
        // Stage labels distinguish "waiting on connect ack" (first
        // Amber prompt) from "waiting on get_public_key ack" (often a
        // SECOND Amber prompt that users miss because they returned
        // to the browser after approving the first one). Without this,
        // a stuck second-prompt looks identical to a stuck connect.
        onStage: (stage) => {
          if (stage === 'connect') {
            setLoadingStep('Waiting for approval in your signer app…')
          } else if (stage === 'get_public_key') {
            setLoadingStep('Got connect ack — waiting for read-pubkey approval (check your signer for a SECOND prompt)')
          }
        },
        timeoutMs: 180000,
      })
      setLoadingStep('Connecting to relays…')
      ndk.signer = signer
      await connectAndWait(ndk)
      await ensureUserWriteRelays(ndk, signer.pubkey)
      const user = await fetchUserProfile(ndk, signer.pubkey)
      const nip46Record = buildNip46Record({
        clientSecret,
        bunkerPointer: signer.bunkerPointer,
        userPubkey: signer.pubkey,
      })
      if (nip46Record) saveSession(nip46Record)
      onLogin(user)
    } catch (err) {
      const msg = err?.message || 'unknown error'
      if (/return the user pubkey/i.test(msg)) {
        // Specific failure: connect succeeded (we'd have errored on
        // bs.connect() otherwise) but get_public_key never returned.
        // 95% of the time this is "user didn't see the second prompt
        // in their signer app". Tell them exactly what to look for.
        setError('Connect was acknowledged, but the signer didn\'t return your pubkey. Open your signer app — there\'s usually a SECOND prompt asking to read your pubkey. Approve it, then try again.')
      } else if (/timeout|did not/i.test(msg)) {
        setError(authRequested
          ? 'Bunker requested approval but never completed. Tap the approval link above, then try again.'
          : 'Bunker did not respond in time. Check that the connection string is valid and the bunker is online.')
      } else {
        setError('Bunker login failed: ' + msg)
      }
    } finally {
      setLoading(false)
      setLoadingStep('')
      setBunkerValue('')
      setAuthUrl(null)
    }
  }

  // ─── Shared render helpers (see the note above Divider — these must be
  // called as functions, never used as JSX element types) ─────────────────

  const chevron = (open) => (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}>
      <path d="M6 9l6 6 6-6" />
    </svg>
  )

  const drawerToggle = (open, setOpen, label, controls) => (
    <button
      type="button"
      onClick={() => setOpen((v) => !v)}
      aria-expanded={open}
      aria-controls={controls}
      className="inline-flex items-center gap-1 bg-transparent p-0 text-xs text-[var(--brand-dd,#0a6fa8)] hover:text-[var(--brand-ddd,#095e90)]"
    >
      {label}
      {chevron(open)}
    </button>
  )

  const renderKeySection = () => (
    <div className="space-y-3">
      <button
        type="button"
        onClick={() => setKeyOpen((v) => !v)}
        aria-expanded={keyOpen}
        aria-controls="lb-key-drawer"
        className="w-full flex items-center justify-between gap-2 py-2.5 px-4 rounded-lg bg-transparent border border-[var(--modal-line,#b9d4e6)] text-sm text-[var(--ink,#0f2733)] hover:bg-[var(--modal-inset,#e6f1f9)] transition-colors"
      >
        <span>Paste your nsec</span>
        {chevron(keyOpen)}
      </button>
      {keyOpen && (
        <div id="lb-key-drawer" className="space-y-3">
          <div className="space-y-1">
            <label htmlFor="nsec-input" className="sr-only">Private key (nsec)</label>
            <input
              autoFocus
              id="nsec-input"
              type="password"
              value={nsecValue}
              onChange={e => setNsecValue(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && loginWithKey()}
              placeholder="nsec1..."
              autoComplete="off"
              spellCheck={false}
              inputMode="text"
              autoCapitalize="none"
              autoCorrect="off"
              className="w-full px-4 py-3 rounded-lg bg-[var(--modal-field,#ffffff)] border border-[var(--modal-line,#b9d4e6)] text-[var(--ink,#0f2733)] placeholder-[var(--muted,#5a7488)] focus:outline-none focus:border-[var(--brand,#00aff0)] focus:ring-2 focus:ring-[var(--brand-ring,rgba(0,175,240,0.32))] font-mono text-sm"
              aria-label="Nostr nsec input"
            />
          </div>

          {/* ⚠️ NOT `--warn`. This is reassurance — nothing is stored, nothing can
              leak — and in warning colour it read as an error the reader had
              caused. Warn is UNCERTAIN and danger is FAILED on the boost path, and
              spending either on a calm fact is what makes them stop meaning
              anything. Muted, in an inset panel, is what a footnote looks like. */}
          <p className="text-xs text-[var(--muted,#5a7488)] leading-relaxed rounded-lg bg-[var(--modal-inset,#e6f1f9)] px-3 py-2">
            Your key is held in memory only and cleared when you close this page. Never stored.
          </p>

          <button
            onClick={loginWithKey}
            disabled={loading || !nsecValue.trim()}
            className="w-full py-3 px-4 rounded-lg bg-[var(--modal-inset,#e6f1f9)] hover:bg-[var(--brand-tint,rgba(0,175,240,0.12))] text-[var(--brand-dd,#0a6fa8)] font-semibold transition-colors border border-[var(--brand,#00aff0)] disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {loading ? 'Connecting...' : 'Login with Key'}
          </button>
        </div>
      )}
    </div>
  )

  const renderExtensionSection = () => (
    <div className="space-y-3">
      <button
        onClick={loginWithExtension}
        disabled={loading}
        className="w-full py-3 px-4 rounded-lg bg-[var(--brand-dd,#0a6fa8)] hover:bg-[var(--brand-ddd,#095e90)] disabled:opacity-40 disabled:cursor-not-allowed text-white font-medium transition-colors"
      >
        {loading ? 'Connecting...' : 'Login with Extension'}
      </button>
      {/* Loading sub-state — visible only during an extension login.
          Tells the user *what* we're waiting on, especially valuable
          on mobile where the extension's permission popup may not be
          obvious (Firefox Android tucks them under the menu). */}
      {loading && loadingStep && (
        <p className="text-xs text-[var(--brand-d,#068ace)] flex items-center gap-1.5 justify-center">
          <span className="inline-block w-1.5 h-1.5 rounded-full bg-[var(--brand,#00aff0)] animate-pulse" />
          {loadingStep}
        </p>
      )}
      {!hasExtension && !isMobile && (
        <p className="text-xs text-[var(--muted,#5a7488)] text-center">
          Works with Alby, nos2x, Nostore, keys.band, and other NIP-07 extensions.
        </p>
      )}
    </div>
  )

  const renderNostrConnectSection = () => (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-sm text-[var(--muted,#5a7488)]">Nostr Connect</span>
        {!isMobile && (
          <div className="flex rounded-md overflow-hidden border border-[var(--modal-line,#b9d4e6)] text-xs">
            <button
              onClick={() => switchNcTab('qr')}
              className={`px-3 py-1.5 transition-colors ${ncTab === 'qr' ? 'bg-[var(--brand-dd,#0a6fa8)] text-white font-semibold' : 'bg-[var(--modal-field,#ffffff)] text-[var(--muted,#5a7488)] hover:text-[var(--ink,#0f2733)]'}`}
            >
              Scan QR
            </button>
            <button
              onClick={() => switchNcTab('paste')}
              className={`px-3 py-1.5 transition-colors border-l border-[var(--modal-line,#b9d4e6)] ${ncTab === 'paste' ? 'bg-[var(--brand-dd,#0a6fa8)] text-white font-semibold' : 'bg-[var(--modal-field,#ffffff)] text-[var(--muted,#5a7488)] hover:text-[var(--ink,#0f2733)]'}`}
            >
              Paste string
            </button>
          </div>
        )}
      </div>

      {/* Mobile: signer app launch + paste input. The launch is an actual
          <a href> so the browser treats the tap as a real user gesture —
          this avoids silent no-ops on iOS Safari / Firefox Android that
          can happen when navigating to a custom scheme via window.location
          from a button's onClick. While the URI is still being generated
          we render a disabled-style button as a placeholder. */}
      {isMobile && (
        <div className="space-y-3">
          {qrUri ? (
            <a
              href={qrUri}
              className="w-full py-3 px-4 rounded-lg bg-[var(--brand-dd,#0a6fa8)] hover:bg-[var(--brand-ddd,#095e90)] text-white font-medium transition-colors flex items-center justify-center gap-2"
              style={{ textDecoration: 'none' }}
              aria-label="Open in signer app"
            >
              Open in Signer App
            </a>
          ) : (
            <button
              type="button"
              disabled
              className="w-full py-3 px-4 rounded-lg bg-[var(--brand-dd,#0a6fa8)] opacity-40 cursor-not-allowed text-white font-medium flex items-center justify-center gap-2"
            >
              <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
            </button>
          )}
          {/* iOS gives nostrconnect:// to one app of its choosing, often
              Primal; Clave takes the request through its own link. */}
          {qrUri && onIos && claveConnectLink(qrUri) && (
            <a
              href={claveConnectLink(qrUri)}
              className="w-full py-2.5 px-4 rounded-lg bg-[var(--modal-inset,#e6f1f9)] hover:bg-[var(--brand-tint,rgba(0,175,240,0.12))] border border-[var(--brand,#00aff0)] text-[var(--brand-dd,#0a6fa8)] font-medium transition-colors flex items-center justify-center gap-2"
              style={{ textDecoration: 'none' }}
            >
              Open in Clave
            </a>
          )}
          {qrWaiting && qrUri && !qrStuckPrompt && (
            <div className="flex items-center justify-center gap-2 text-xs text-[var(--muted,#5a7488)]">
              <span className="inline-block w-2 h-2 rounded-full bg-[var(--brand,#00aff0)] animate-pulse" />
              Waiting for signer...
            </div>
          )}

          {qrWaiting && qrUri && qrStuckPrompt && (
            <div className="space-y-2 px-3 py-2.5 rounded-lg border border-[#d8a76a] bg-[rgba(180,83,9,0.08)]">
              <p className="text-xs text-[var(--warn,#b45309)] leading-snug">
                Didn't see your approval. Mobile can drop the connection
                while you're in the signer; try again with a fresh
                connection link.
              </p>
              <button
                type="button"
                onClick={cancelQrFlow}
                className="w-full py-1.5 px-3 rounded-lg text-xs bg-[var(--warn,#b45309)] hover:bg-[#96490a] text-white transition-colors"
              >
                Try again
              </button>
            </div>
          )}

          <div className="flex items-center justify-between gap-3">
            {drawerToggle(ncMore, setNcMore, 'Other options', 'lb-nc-more')}
            {drawerToggle(ncHelp, setNcHelp, 'Troubleshooting', 'lb-nc-help')}
          </div>

          {/* The two fallbacks, for a signer the link did not open: copy the
              nostrconnect link into it, or paste the bunker string it made. */}
          {ncMore && (
            <div id="lb-nc-more" className="space-y-3 rounded-lg border border-[var(--modal-line,#b9d4e6)] p-3">
              {qrUri && (
                <button
                  onClick={copyQrUri}
                  disabled={loading}
                  className="w-full py-2 px-4 rounded-lg bg-[var(--modal-field,#ffffff)] hover:bg-[var(--modal-inset,#e6f1f9)] disabled:opacity-40 disabled:cursor-not-allowed text-[var(--ink,#0f2733)] text-xs border border-[var(--modal-line,#b9d4e6)] transition-colors"
                >
                  {copied ? 'Copied!' : 'Copy connection link'}
                </button>
              )}

              <div className="space-y-2">
                <label htmlFor="bunker-input-mobile" className="block text-xs text-[var(--muted,#5a7488)]">
                  Or paste a bunker string
                </label>
                <input
                  id="bunker-input-mobile"
                  type="password"
                  value={bunkerValue}
                  onChange={e => setBunkerValue(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && loginWithBunker()}
                  placeholder="bunker://..."
                  autoComplete="off"
                  spellCheck={false}
                  inputMode="text"
                  autoCapitalize="none"
                  autoCorrect="off"
                  className="w-full px-4 py-3 rounded-lg bg-[var(--modal-field,#ffffff)] border border-[var(--modal-line,#b9d4e6)] text-[var(--ink,#0f2733)] placeholder-[var(--muted,#5a7488)] focus:outline-none focus:border-[var(--brand,#00aff0)] focus:ring-2 focus:ring-[var(--brand-ring,rgba(0,175,240,0.32))] font-mono text-sm"
                />
                <button
                  onClick={loginWithBunker}
                  disabled={loading || !bunkerValue.trim()}
                  className="w-full py-3 px-4 rounded-lg bg-[var(--modal-field,#ffffff)] hover:bg-[var(--modal-inset,#e6f1f9)] disabled:opacity-40 disabled:cursor-not-allowed text-[var(--ink,#0f2733)] font-medium transition-colors border border-[var(--modal-line,#b9d4e6)]"
                >
                  {loading ? 'Connecting...' : 'Connect'}
                </button>
                {/* Stage label during bunker URL connect. Amber on Android
                    often shows TWO permission prompts in sequence (connect,
                    then get_public_key). Without a stage label, the second
                    one is invisible to the user — they think login is stuck
                    when really there's a prompt waiting in their signer. */}
                {loading && loadingStep && (
                  <p className="text-xs text-[var(--brand-d,#068ace)] flex items-center gap-1.5 leading-snug">
                    <span className="inline-block w-1.5 h-1.5 rounded-full bg-[var(--brand,#00aff0)] animate-pulse flex-shrink-0 mt-0.5" />
                    <span>{loadingStep}</span>
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Amber-specific guidance. Amber on Android frequently fails on
              the first connect because (a) the user has to find the
              Approve button in Amber, return here, and the OS may have
              killed our WebSocket meanwhile, and (b) Amber may prompt a
              second time for the get_public_key permission scope. The
              recommended fallback (the bunker:// URL flow under Other
              options) avoids all of this: Amber generates a stable URL with
              the user's pubkey already embedded, no relay round-trip
              handshake. */}
          {ncHelp && (
            <div id="lb-nc-help" className="space-y-2 rounded-md border border-[var(--modal-line,#b9d4e6)] bg-[var(--modal-inset,#e6f1f9)] px-3 py-2 text-[11px] text-[var(--muted,#5a7488)] leading-relaxed">
              <p>
                Your phone opens whichever signer app claimed the nostrconnect link. On an
                iPhone that is often Primal, so Clave has its own button. Using a different
                signer? Copy the link under Other options and paste it in.
              </p>
              <p>
                <strong className="text-[var(--ink,#0f2733)]">Amber on Android?</strong> If login gets stuck, tap Open in Signer App again; Amber remembers your approval and reconnects quickly. Still stuck? Use a <strong>bunker URL</strong> instead: in Amber, go to Settings → Connected Apps → Generate bunker URL, then paste it under{' '}
                <button
                  type="button"
                  onClick={() => setNcMore(true)}
                  className="bg-transparent p-0 text-[11px] text-[var(--brand-dd,#0a6fa8)] underline underline-offset-2"
                >
                  Other options
                </button>. That path is more reliable on mobile.
              </p>
            </div>
          )}
        </div>
      )}

      {/* Desktop: QR code tab */}
      {!isMobile && ncTab === 'qr' && (
        <div className="space-y-3">
          {qrWaiting && qrUri ? (
            <>
              <div className="flex flex-col items-center gap-3 py-2">
                <div className="p-3 bg-white rounded-lg">
                  <QRCodeSVG value={qrUri} size={200} />
                </div>
                <p className="text-xs text-[var(--muted,#5a7488)] text-center">
                  Scan with Amber, Primal, or any NIP-46 signer app
                </p>
                <div className="flex gap-2 w-full">
                  <button
                    onClick={copyQrUri}
                    className="flex-1 py-2 px-3 rounded-lg bg-[var(--modal-field,#ffffff)] hover:bg-[var(--modal-inset,#e6f1f9)] text-[var(--ink,#0f2733)] text-xs border border-[var(--modal-line,#b9d4e6)] transition-colors"
                  >
                    {copied ? 'Copied!' : 'Copy link'}
                  </button>
                  <button
                    onClick={cancelQrFlow}
                    className="flex-1 py-2 px-3 rounded-lg bg-[var(--modal-field,#ffffff)] hover:bg-[var(--modal-inset,#e6f1f9)] text-[var(--ink,#0f2733)] text-xs border border-[var(--modal-line,#b9d4e6)] transition-colors"
                  >
                    Refresh QR
                  </button>
                </div>
                {!qrStuckPrompt && (
                  <div className="flex items-center gap-2 text-xs text-[var(--muted,#5a7488)]">
                    <span className="inline-block w-2 h-2 rounded-full bg-[var(--brand,#00aff0)] animate-pulse" />
                    Waiting for signer to connect...
                  </div>
                )}
                {qrStuckPrompt && (
                  <div className="w-full space-y-2 px-3 py-2.5 rounded-lg border border-[#d8a76a] bg-[rgba(180,83,9,0.08)]">
                    <p className="text-xs text-[var(--warn,#b45309)] leading-snug">
                      Didn't see your approval. The connection may have
                      been dropped while you were in the signer — try
                      again with a fresh QR.
                    </p>
                    <button
                      type="button"
                      onClick={cancelQrFlow}
                      className="w-full py-1.5 px-3 rounded-lg text-xs bg-[var(--warn,#b45309)] hover:bg-[#96490a] text-white transition-colors"
                    >
                      Try again
                    </button>
                  </div>
                )}
              </div>
            </>
          ) : qrWaiting ? (
            <div className="flex flex-col items-center py-4">
              <div className="w-8 h-8 border-2 border-[var(--brand,#00aff0)] border-t-transparent rounded-full animate-spin" />
              <p className="text-xs text-[var(--muted,#5a7488)] mt-2">Generating QR...</p>
            </div>
          ) : (
            <div className="flex flex-col items-center py-4 gap-2">
              <button
                type="button"
                onClick={startQrFlow}
                className="py-2 px-4 text-sm rounded-lg bg-[var(--modal-inset,#e6f1f9)] hover:bg-[var(--brand-tint,rgba(0,175,240,0.12))] text-[var(--brand-dd,#0a6fa8)] font-semibold transition-colors border border-[var(--brand,#00aff0)]"
              >
                Generate QR code
              </button>
              <p className="text-[11px] text-[var(--muted,#5a7488)] text-center max-w-[260px]">
                Click to open a one-time NIP-46 signer invite.
              </p>
            </div>
          )}
        </div>
      )}

      {/* Desktop: paste bunker string tab */}
      {!isMobile && ncTab === 'paste' && (
        <div className="space-y-3">
          <div className="space-y-1">
            <label htmlFor="bunker-input" className="block text-xs text-[var(--muted,#5a7488)]">
              Paste your bunker:// connection string
            </label>
            <input
              id="bunker-input"
              type="password"
              value={bunkerValue}
              onChange={e => setBunkerValue(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && loginWithBunker()}
              placeholder="bunker://..."
              autoComplete="off"
              spellCheck={false}
              inputMode="text"
              autoCapitalize="none"
              autoCorrect="off"
              className="w-full px-4 py-3 rounded-lg bg-[var(--modal-field,#ffffff)] border border-[var(--modal-line,#b9d4e6)] text-[var(--ink,#0f2733)] placeholder-[var(--muted,#5a7488)] focus:outline-none focus:border-[var(--brand,#00aff0)] focus:ring-2 focus:ring-[var(--brand-ring,rgba(0,175,240,0.32))] font-mono text-sm"
            />
          </div>
          <p className="text-xs text-[var(--muted,#5a7488)] leading-relaxed">
            Generate a connection string from Nsec.app or any NIP-46 bunker, then paste it here.
          </p>
          <button
            onClick={loginWithBunker}
            disabled={loading || !bunkerValue.trim()}
            className="w-full py-3 px-4 rounded-lg bg-[var(--modal-field,#ffffff)] hover:bg-[var(--modal-inset,#e6f1f9)] disabled:opacity-40 disabled:cursor-not-allowed text-[var(--ink,#0f2733)] font-medium transition-colors border border-[var(--modal-line,#b9d4e6)]"
          >
            {loading ? 'Connecting...' : 'Login with Bunker'}
          </button>
          {loading && loadingStep && (
            <p className="text-xs text-[var(--brand-d,#068ace)] flex items-center gap-1.5 leading-snug">
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-[var(--brand,#00aff0)] animate-pulse flex-shrink-0 mt-0.5" />
              <span>{loadingStep}</span>
            </p>
          )}
        </div>
      )}
    </div>
  )

  // ─── Render ─────────────────────────────────────────────────────────────────

  const outerClass = embedded
    ? 'flex flex-col items-center px-4'
    : 'flex flex-col items-center justify-center min-h-screen px-4'

  return (
    <div className={outerClass}>
      <div className="w-full max-w-md space-y-6">

        {/* Logo */}
        <div className="text-center">
          <img src="/assets/onlyboosts_pfp.png" alt="OnlyBoosts" className="h-14 w-14 mx-auto rounded-full" />
          {/* The reader pressed a button reading "Log in", so this says the
              same thing. The methods below still name themselves honestly —
              extension, key, Nostr Connect — because those ARE what they are;
              the vocabulary rule is about the way in, not about hiding the
              mechanism from someone already looking at it. */}
          <h2 className="mt-3 text-lg font-semibold text-[var(--ink,#0f2733)] font-[family-name:var(--font-display,'Playfair_Display',Georgia,serif)]">Log in to OnlyBoosts</h2>
        </div>

        {/* ⚠️ NOSTR CONNECT IS FIRST (Reed, 2026-11-28: "the primary way I
            think everyone's logging into OnlyBoosts"), then the extension
            (on a phone only when one is there), then the pasted nsec, closed
            in its drawer. Only the order and the drawers changed that day;
            every way in behaves as it did. */}
        {renderNostrConnectSection()}
        {(hasExtension || !isMobile) && (
          <>
            <Divider />
            {renderExtensionSection()}
          </>
        )}
        <Divider />
        {renderKeySection()}

        {/* Bunker requested web approval — surface the URL as a real <a>
            so mobile popup blockers don't eat it. */}
        {authUrl && (
          <div className="rounded-lg border border-[var(--brand,#00aff0)] bg-[var(--brand-tint,rgba(0,175,240,0.12))] p-3 text-center space-y-2">
            <p className="text-xs text-[var(--brand-dd,#0a6fa8)]">
              Your bunker is asking you to approve this connection.
            </p>
            <a
              href={authUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-block w-full py-2 px-4 rounded-lg bg-[var(--brand-d,#068ace)] hover:bg-[var(--brand-dd,#0a6fa8)] text-white text-sm font-medium transition-colors"
            >
              Open approval page
            </a>
            <p className="text-[11px] text-[var(--muted,#5a7488)] leading-relaxed">
              Approve in the new tab, then return here. Login finishes automatically.
            </p>
          </div>
        )}

        {/* Error display */}
        {error && (
          <p className="text-sm text-[var(--danger,#b3261e)] text-center" role="alert">
            {error}<ReportLink message={error} where="Log in" />
          </p>
        )}

        {/* ⚠️ THE SIGN-UP DOOR IS LAST (Reed, 2026-11-28). Most people pressing
            Log in already have a Nostr login, and even a newcomer makes an
            account here once and logs in every time after, so the everyday
            path stays on top.

            ⚠️ THIS CARD SAYS "ACCOUNT", NOT NOSTR (Reed, the same day): on the
            login screen it should read like any site's sign-up, and the
            onboarding names the Nostr account from its first step on
            (docs/onboarding.md). The backup login is the way back into one
            made here. */}
        {onCreateAccount && (
          <>
            <Divider />
            <div className="rounded-lg border border-[var(--modal-line,#b9d4e6)] bg-[var(--modal-field,#ffffff)] p-4 space-y-3">
              <p className="font-semibold text-[var(--ink,#0f2733)]">Don't have an account?</p>
              <button
                type="button"
                onClick={onCreateAccount}
                disabled={loading}
                className="w-full py-3 px-4 rounded-lg bg-[var(--modal-inset,#e6f1f9)] hover:bg-[var(--brand-tint,rgba(0,175,240,0.12))] text-[var(--brand-dd,#0a6fa8)] font-semibold transition-colors border border-[var(--brand,#00aff0)] disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Create an account
              </button>
              {onRestoreBackup && (
                <p className="text-xs text-center text-[var(--muted,#5a7488)]">
                  Made one here before?{' '}
                  <button
                    type="button"
                    onClick={onRestoreBackup}
                    className="bg-transparent p-0 text-xs text-[var(--brand-dd,#0a6fa8)] underline underline-offset-2 hover:text-[var(--brand-ddd,#095e90)]"
                  >
                    Log in with your backup
                  </button>
                </p>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

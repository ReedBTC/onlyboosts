import './styles.css'
import { createRoot } from 'react-dom/client'
import { useState, useEffect, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { NDKEvent, NDKPrivateKeySigner } from '@nostr-dev-kit/ndk'
import BoostButton from './components/BoostButton.jsx'
import LoginModal from './components/LoginModal.jsx'
import ExternalBoostModal from './components/ExternalBoostModal.jsx'
import ModalErrorBoundary from './components/ModalErrorBoundary.jsx'
import IdentityWidget from './components/IdentityWidget.jsx'
import WalletConnectModal from './components/WalletConnectModal.jsx'
import StarterWalletModal from './components/StarterWalletModal.jsx'
import ToastHost from './components/ToastHost.jsx'
import BoostProgressBanner from './components/BoostProgressBanner.jsx'
import NudgeBar, { NudgeHowWindow, nudgeLine } from './components/NudgeBar.jsx'
import { nudgeFor, isSnoozed, snooze } from './lib/nudges.js'
import BugReportModal from './components/BugReportModal.jsx'
import OnboardingModal from './components/OnboardingModal.jsx'
import PayConfirmModal from './components/PayConfirmModal.jsx'
import ProfileEditModal from './components/ProfileEditModal.jsx'
import FeedbackVoiceModal from './components/FeedbackVoiceModal.jsx'
import NostrMessageModal from './components/NostrMessageModal.jsx'
import { inspectRelays, sendToReed } from './lib/nip17.js'
import { postFeedback, getFeedback, putSlots } from './lib/feedback.js'
import {
  loadSession, restoreSession, clearSession,
  saveProfile, loadCachedProfile, clearProfile,
  verifySignerMatches,
} from './lib/sessionPersistence.js'
import { markStubUser, isStubUser } from './lib/stubUser.js'
import { getNDK, resetNDK, connectAndWait, signWithTimeout } from './lib/ndk.js'
import * as wallet from './lib/wallet.js'
import * as starter from './lib/starterWallet.js'
import { bolt11PaymentHash, bolt11AmountMsats, confirmInvoiceSettled, RECIPIENT_LUD16, publishSignedEvent } from './lib/boostagram.js'
import { checkSiteSignTemplate, isOwnListPlaintext, isOwnSettingsPlaintext, isOwnSettingsEvent, payLabel, plainEvent, publicUser } from './lib/siteApi.js'
import {
  readAccountKey, accountMeta, saveAccountMeta, isBackedUp, forgetAccountKey,
  unpublishedFor, clearUnpublished,
} from './lib/localAccount.js'
import { isCleanPaymentDecline, withTimeout } from './lib/utils.js'
import { applyRecipientOverrides } from './lib/recipientOverrides.js'
import { pushToast } from './lib/toast.js'
import { uploadToBlossom } from './lib/blossom.js'
// Side-effect import: installs a same-origin click interceptor that
// briefly holds nav (≤2s) when a boost is in flight, so a user who
// clicks Boost and immediately clicks a nav link doesn't reload the
// page before the NWC relay acks the publish.
import './lib/navigationGuard.js'

// ── Shared user state ────────────────────────────────────────────────────
// Tri-state:
//   undefined — restore in flight on initial page load (only set when a
//               saved session record exists but no cached profile).
//               The IdentityWidget renders a shimmering placeholder.
//   null      — logged out. Default when no saved session, or after a
//               failed restore, or after explicit logout.
//   {object}  — Either a stub built from the localStorage profile cache
//               (rendered immediately at page boot for fast cross-page
//               navigation) or a real NDKUser after restoreSession
//               finishes. Stub membership is tracked via the WeakSet
//               below + the isStubUser() helper so consumers that
//               need the real signer can wait or fail gracefully.
//
// Why the stub: every page navigation re-mounts NDK from scratch,
// which means a fresh handshake to relays + a kind 0 fetch — that's
// the ~1-2s lag the user used to see. Caching the profile fields lets
// us render the avatar instantly while the real restore runs async.

const listeners = new Set()

function buildStubUser(cachedProfile) {
  if (!cachedProfile?.pubkey) return null
  return markStubUser({
    pubkey: cachedProfile.pubkey,
    npub: cachedProfile.npub,
    profile: {
      displayName: cachedProfile.displayName,
      name: cachedProfile.name,
      image: cachedProfile.image,
    },
  })
}

function initialUser() {
  const session = loadSession()
  if (!session) return null
  const cached = loadCachedProfile()
  // Cache is only valid if it matches the session's pubkey. A mismatch
  // means the user logged in as someone else from another tab — drop
  // the cache and fall through to the session-only stub.
  if (cached && cached.pubkey === session.pubkey) {
    return buildStubUser(cached)
  }
  // No matching profile cache — fall back to a session-only stub
  // (pubkey + npub, no display name yet). The IdentityWidget shows a
  // generic avatar instead of a perpetual shimmer. fetchUserProfile in
  // the background restore will fill in the name/image when it lands.
  if (session.pubkey) {
    return buildStubUser({ pubkey: session.pubkey, npub: session.npub })
  }
  return null
}

let currentUser = initialUser()
// initialUser() bypasses setUser(), so seed the facade here as well —
// otherwise the identity dot can't see a remembered wallet until the
// background restore finishes.
wallet.setUserContext(currentUser || null)
syncStarterAccount(currentUser)

// The starter wallet serves whoever is signed in (docs/onboarding.md). Told
// on every identity change; for an account created here it reads the saved
// wallet's state at once, for anyone else when Connect Wallet opens.
// ⚠️ WHERE THIS SITE HOLDS THE KEY, THE ACCOUNT'S STARTER WALLET IS READ AT
// LOGIN. An account created here, or a pasted nsec: reading and opening the
// backup asks nobody, so the wallet saved on Nostr is found the moment they
// log in (Reed, 2026-11-29: a wallet made on his phone was not found after he
// pasted the same nsec into his desktop browser; only Connect Wallet read it).
// A signer is never asked unprompted: there it waits for Connect Wallet.
function syncStarterAccount(u) {
  try {
    const pk = u?.pubkey || null
    const saved = loadSession()
    const created = !!pk && saved?.method === 'local' && saved.pubkey === pk
    let keyHeld = false
    try { const s = getNDK()?.signer; keyHeld = !!pk && s instanceof NDKPrivateKeySigner && s.pubkey === pk } catch {}
    starter.setAccount(pk, { eager: created || keyHeld })
  } catch {}
}

// Last pubkey broadcast on `lb:session-change` (see setUser). Seeded from
// the restored session so a stub→real upgrade on page boot isn't announced
// as a login — the identity didn't change, only the profile filled in.
let lastBroadcastPubkey = (currentUser && currentUser.pubkey) || null

function setUser(u) {
  // Coerce any falsy non-undefined value to null so consumers can
  // discriminate "restoring" (undefined) from "logged out" (null).
  currentUser = (u === undefined) ? undefined : (u || null)
  // The WebLN at-rest flag is per-pubkey, so the wallet facade needs to
  // know who's signed in before it can report a remembered extension.
  wallet.setUserContext(currentUser || null)
  syncStarterAccount(currentUser)
  for (const fn of listeners) {
    try { fn(currentUser) } catch {}
  }
  // Refresh the cached profile snapshot whenever a real user lands —
  // keeps next page boot's stub data current with relay state. Skip
  // stubs (they came from the cache to begin with) and clear on
  // explicit logout.
  if (u && !isStubUser(u)) {
    saveProfile({
      pubkey: u.pubkey,
      npub: u.npub,
      displayName: u.profile?.displayName || '',
      name: u.profile?.name || '',
      image: u.profile?.image || '',
    })
  } else if (u === null) {
    clearProfile()
  }
  // Tell the non-React half of the site that the identity changed. The
  // Follows feeds (assets/js/feeds.js) are scoped to the signed-in npub
  // and render long before the bundle loads, so this event is their only
  // way to learn about a sign-in that happens after they've painted —
  // otherwise "Sign in to see this feed" survives the login until reload.
  //
  // Fires on identity changes only. setUser also runs for profile
  // refreshes and stub→real restores, which don't invalidate a feed;
  // `undefined` means "restoring" and isn't an identity at all.
  if (currentUser !== undefined) {
    const pk = (currentUser && currentUser.pubkey) || null
    if (pk !== lastBroadcastPubkey) {
      lastBroadcastPubkey = pk
      try {
        window.dispatchEvent(new CustomEvent('lb:session-change', { detail: { pubkey: pk } }))
      } catch {}
    }
  }
}

// Per-attempt cancellation token. Each call to mount() creates a fresh
// token; abortRestore() flips the *current* token's cancelled flag. The
// token-object pattern means a stale cancellation can't suppress future
// restore attempts.
let activeRestore = null
function abortRestore() {
  if (activeRestore) activeRestore.cancelled = true
}

// Cap on-demand restore retries per page load. Without this, a session
// that can't be restored (extension uninstalled, bunker unreachable,
// etc.) drives an infinite loop: queued action fires → still a stub →
// queues again → triggers another restore → fails → repeat. Two attempts
// is enough to cover a one-off relay flake; beyond that we treat the
// session as broken and force re-auth so the user gets a clear next
// step instead of a silently-stuck UI.
const MAX_STUB_RESTORE_ATTEMPTS = 2
let stubRestoreAttempts = 0

// One-shot signer verification per in-memory session. Set true once we
// confirm the attached signer reports the same pubkey our saved record
// claims (either via verifySignerMatches before an action, or implicitly
// via a fresh login flow that produced the pubkey from the signer).
// Reset on logout / force-logout / each new restore attempt — anywhere
// the signer instance changes.
let signerVerified = false

// The account OnlyBoosts created for this member is gone from this browser
// (its storage was cleared). Said in what it costs and how to get it back.
const LOST_ACCOUNT_MESSAGE = 'This browser no longer has your Nostr key. Log in with your backup to get the account back.'

// A created account's first events (its profile and relay list) that no
// relay took at sign-up wait in this browser; each page load that restores
// the account offers them again, until one relay acknowledges each.
function republishLocalAccount(record) {
  if (record?.method !== 'local') return
  const pending = unpublishedFor(record.pubkey)
  if (!pending.length) return
  Promise.all(pending.map((ev) => publishSignedEvent(ev).then((r) => (r.published ? ev.id : null)).catch(() => null)))
    .then((ids) => clearUnpublished(ids.filter(Boolean)))
    .catch(() => {})
}

// Force a clean logout from any code path that detects the saved session
// can no longer be honored (permanent restore failure, signer/account
// mismatch). Mirrors api.logout()'s teardown plus a user-facing toast
// and re-opens the login modal so the next step is obvious.
// ⚠️ THE LOGIN MODAL OPENS BEHIND A TAP, NEVER ON PAGE LOAD (Reed,
// 2026-10-29: "tone down the aggressiveness on asking people to log in"; a
// phone that had dropped its signer session was greeted by the modal on
// every open). The callers that reach this from a gesture (a boost or a
// wallet unlock finding the session dead, a signer on another account)
// keep `openLogin`; the ambient restore at boot passes false, and the
// member sees a toast and the Sign in pill, which is right there.
function forceLogoutWithMessage(message, { openLogin = true } = {}) {
  // HARD disconnect — not lockOnLogout. lockOnLogout is the "user
  // clicked Sign Out and might log back in as the same npub" path,
  // which deliberately preserves at-rest credentials. forceLogout
  // is "the saved session is BROKEN" (account mismatch, structural
  // failure) — the credentials encrypted to the now-defunct pubkey
  // must be wiped, not preserved for whoever signs in next on this
  // browser. Same shape as the WebLN cross-user leak fixed earlier.
  const userBeforeWipe = currentUser || null
  clearSession()
  clearProfile()
  resetNDK()
  try { wallet.disconnect(userBeforeWipe, { forced: true }) } catch {}
  cancelPendingAction()
  signerVerified = false
  setUser(null)
  if (message) {
    try { pushToast({ kind: openLogin ? 'error' : 'info', message }) } catch {}
  }
  if (openLogin) setLoginOpen(true)
}

// On-demand restore. Called when a user-initiated action (boost, wallet
// unlock) discovers we're still on a stub — the ambient page-load
// restore may have failed silently or never completed. Idempotent: if a
// restore is already in flight, just lets it resolve. If we already have
// a real user, no-op. The pending-action queue will flush when this
// resolves, so the action that triggered the retry runs once we land.
function ensureRealRestore() {
  if (activeRestore) return
  if (currentUser && !isStubUser(currentUser)) return
  const saved = loadSession()
  if (!saved) return
  // ⚠️ AN ACCOUNT CREATED HERE IS NEVER SIGNED OUT FOR A STORAGE HICCUP.
  // Its restore answers `transient` when the key's storage failed this time
  // (sessionPersistence.js), and its key cannot be typed back in by a member
  // with no backup; capping it signed such a member out after two taps
  // (Coordinator's review, 2026-11-29). It keeps the stub, and the cap ends
  // the retries instead (`giveUpForNow`): the queued actions are dropped and
  // the next press tries again. Only a truly gone key (`lostAccount`) ends it.
  if (stubRestoreAttempts >= MAX_STUB_RESTORE_ATTEMPTS && saved.method !== 'local') {
    forceLogoutWithMessage('Session expired — please sign in again.')
    return
  }
  const token = { cancelled: false }
  activeRestore = token
  stubRestoreAttempts += 1
  signerVerified = false   // fresh signer instance after resetNDK in restoreSession
  restoreSession(saved)
    .then((result) => {
      if (token.cancelled) return
      if (result?.kind === 'ok' && result.user) {
        stubRestoreAttempts = 0
        setUser(result.user)
        republishLocalAccount(saved)
        // Pre-warm wallet: NWC opens its relay socket + handshake; WebLN
        // re-enables silently against the browser extension. Either
        // path makes the next boost publish instantly instead of
        // paying the unlock cost on the click. ensureReady is
        // idempotent and short-circuits when nothing is configured.
        wallet.prewarm(result.user).catch(() => {})
        consumePendingAction()
      } else if (result?.kind === 'permanent' && result.lostAccount) {
        forceLogoutWithMessage(LOST_ACCOUNT_MESSAGE)
      } else if (result?.kind === 'permanent') {
        forceLogoutWithMessage('Session expired — please sign in again.')
      } else {
        // transient — keep the stub. The drained action re-queues and
        // comes back here; once the counter caps, the branch above
        // force-logs out, or for an account created here giveUpForNow
        // stops the retries.
        drainAfterTransient(saved)
      }
    })
    .catch(() => {
      if (token.cancelled) return
      drainAfterTransient(saved)
    })
    .finally(() => { if (activeRestore === token) activeRestore = null })
}

// ⚠️ A RESTORE THAT KEEPS FAILING FOR AN ACCOUNT CREATED HERE STOPS, IT DOES
// NOT LOOP. That account is exempt from the cap's sign-out, so without this
// the drained action found the stub again, queued itself, started another
// restore, and the page cycled through storage opens and NDK resets until a
// reload (Coordinator's review, 2026-11-29). At the cap the queued actions
// are dropped, the counter resets, and the member is told; their next press
// gets the same two tries.
function drainAfterTransient(saved) {
  if (saved?.method === 'local' && stubRestoreAttempts >= MAX_STUB_RESTORE_ATTEMPTS) {
    giveUpForNow()
    return
  }
  consumePendingAction()
}
function giveUpForNow() {
  cancelPendingAction()
  stubRestoreAttempts = 0
  try { pushToast({ kind: 'error', message: 'Couldn’t open your account in this browser just now. Try again, or reload the page.' }) } catch {}
}

// Lazy account-change check. Run once per page load just before the
// first sign-gated action so we catch "extension is now signed in as
// someone else" before we sign / encrypt under the wrong pubkey. No-op
// after the first success. Treats transient failures as "probably fine,
// let the action proceed" — the action's own sign call will surface
// real errors.
async function ensureSignerVerified() {
  if (signerVerified) return true
  const saved = loadSession()
  if (!saved) return true
  if (!currentUser || isStubUser(currentUser)) return true
  const result = await verifySignerMatches(getNDK(), saved)
  if (result.kind === 'ok') {
    signerVerified = true
    return true
  }
  if (result.kind === 'permanent') {
    forceLogoutWithMessage('Your signer is set to a different account. Please sign in again.')
    return false
  }
  return true
}

// A failed wallet unlock at a boost gate is ambiguous: "no wallet
// configured" (route to the connect modal) vs "wallet configured but
// the unlock stalled" — a remembered extension or saved NWC blob that
// didn't answer in time. The second case used to fall into the first
// branch, so a slow extension turned into a connect modal telling a
// connected user they had no wallet. Surface a retryable error toast
// instead; the user's next tap re-runs the unlock behind a fresh
// gesture. Deliberately does NOT queue the action — there's no gate
// completion coming to consume it, and a queued boost popping open
// minutes later would be a surprise.
function handleWalletGateFailure(retryAction) {
  const status = wallet.getStatus()
  if (status.remembered) {
    const msg = status.rememberedKind === 'nwc'
      ? 'Couldn\'t unlock your saved wallet connection — tap Boost to try again.'
      : 'Your wallet extension didn\'t respond — check that it\'s unlocked, then tap Boost to try again.'
    try { pushToast({ kind: 'error', message: msg }) } catch {}
    return
  }
  setPendingAction(retryAction)
  api.openWalletConnect()
}

// Tiny hook every internal component uses to track the shared user.
function useSharedUser() {
  const [user, setLocal] = useState(currentUser)
  useEffect(() => {
    const fn = (u) => setLocal(u)
    listeners.add(fn)
    return () => { listeners.delete(fn) }
  }, [])
  return user
}

// ── Pending-action queue ─────────────────────────────────────────────────
// FIFO queue of actions deferred until the next gate completes.
// Multiple slots so a user clicking "Boost Episode" then "Connect
// Wallet" in quick succession during the stub window doesn't lose
// the first click. Each action runs in order on consume.
const pendingActions = []
function setPendingAction(fn) {
  if (typeof fn !== 'function') return
  pendingActions.push(fn)
}
function consumePendingAction() {
  if (pendingActions.length === 0) return
  // Drain into a local copy so callbacks that re-enqueue (e.g. a gated
  // open* call that re-hits another gate) don't race with this
  // loop. Defer one tick so React state from the gate completion has
  // a chance to settle before each action checks currentUser / nwc.
  const drained = pendingActions.splice(0, pendingActions.length)
  setTimeout(() => {
    for (const fn of drained) {
      try { fn() } catch (e) { console.warn('[lb] pendingAction failed', e) }
    }
  }, 0)
}
function cancelPendingAction() {
  pendingActions.length = 0
}

// ── Standalone login prompt ──────────────────────────────────────────────
const loginOpenListeners = new Set()
let loginIsOpen = false
function setLoginOpen(v) {
  loginIsOpen = !!v
  for (const fn of loginOpenListeners) {
    try { fn(loginIsOpen) } catch {}
  }
}

function LoginPromptHost() {
  const [open, setOpenLocal] = useState(loginIsOpen)
  useEffect(() => {
    const fn = (v) => setOpenLocal(v)
    loginOpenListeners.add(fn)
    return () => { loginOpenListeners.delete(fn) }
  }, [])
  if (!open) return null
  return createPortal(
    <div className="lb-w"><LoginModal
      onCreateAccount={() => api.openSignup()}
      onRestoreBackup={() => api.openBackupLogin()}
      onLogin={(u) => {
        abortRestore()
        // Fresh login — pubkey came from the signer itself, so we can
        // skip the ensureSignerVerified prompt on the first sign-gated
        // action this session.
        signerVerified = true
        stubRestoreAttempts = 0
        setUser(u)
        setLoginOpen(false)
        // Pre-warm wallet: NWC may have a stored blob for this npub;
        // WebLN re-enables silently if the user previously enabled it
        // here. No-op for fresh accounts that haven't connected
        // either.
        wallet.prewarm(u).catch(() => {})
        // If a boost or wallet-connect was waiting on login, run it now.
        consumePendingAction()
      }}
      onClose={() => {
        setLoginOpen(false)
        // User dismissed the login modal — abandon any pending action
        // so they're not surprised by a modal opening minutes later.
        //
        // ⚠️ Unless the wallet-connect modal is still open behind us.
        // Its "Sign in with Nostr first" link opens this modal over a
        // flow the user is in the middle of, and a boost queued at the
        // wallet gate has to survive them backing out of the login —
        // otherwise connecting the wallet completes a gate with nothing
        // left to run, and the boost they clicked never opens.
        if (!walletConnectIsOpen) cancelPendingAction()
      }}
    /></div>,
    document.body,
  )
}

// ── Onboarding host (sign up, log in with a backup, back up) ─────────────
// Since 2026-11-28; docs/onboarding.md. State: null when closed, else
// { startAt, suggestedName, existing, seq }.
//
// ⚠️ THE SITE'S SIGN-IN LANDS WHEN THE MODAL CLOSES, NOT WHEN THE ACCOUNT IS
// MADE. The account exists (key kept, session saved, profile published) from
// the Create press, and a page load after that restores it like any session;
// but setUser waits for onFinish so nothing reacts to the login (the
// imported-podcasts offer, the feeds repainting, a queued action opening a
// modal) while the member is still on the backup step.
const onboardingListeners = new Set()
let onboardingState = null
let onboardingSeq = 0
function setOnboardingState(v) {
  onboardingState = v ? { ...v, seq: ++onboardingSeq } : null
  for (const fn of onboardingListeners) {
    try { fn(onboardingState) } catch {}
  }
}
// The name typed in the boost modal when its Log in was pressed, carried
// into a sign-up started from the login modal that press opened.
let loginSuggestedName = ''

function OnboardingHost() {
  const [state, setLocalState] = useState(onboardingState)
  useEffect(() => {
    const fn = (v) => setLocalState(v)
    onboardingListeners.add(fn)
    return () => { onboardingListeners.delete(fn) }
  }, [])
  if (!state) return null
  const backupOnly = state.startAt === 'backup'
  return createPortal(
    <div className="lb-w"><ModalErrorBoundary label="OnboardingModal" onClose={() => setOnboardingState(null)}>
      <OnboardingModal
        key={state.seq}
        startAt={state.startAt}
        suggestedName={state.suggestedName || ''}
        existing={state.existing || null}
        onSwitchToLogin={backupOnly ? null : () => { setOnboardingState(null); setLoginOpen(true) }}
        onFinish={(user, how) => {
          setOnboardingState(null)
          if (backupOnly) return
          if (user) {
            abortRestore()
            // The pubkey came from a key this page holds, so there is no
            // signer to cross-check on the first action.
            signerVerified = true
            stubRestoreAttempts = 0
            loginSuggestedName = ''
            setUser(user)
            wallet.prewarm(user).catch(() => {})
            if (how === 'restored') {
              const n = user.profile?.displayName || user.profile?.name
              try { pushToast({ kind: 'info', message: n ? `Logged in as ${n}.` : 'Logged in.' }) } catch {}
            }
            consumePendingAction()
          } else if (!walletConnectIsOpen) {
            // Cancelled before an account existed: same as backing out of
            // the login modal, and the same exception for a wallet flow.
            cancelPendingAction()
          }
        }}
      />
    </ModalErrorBoundary></div>,
    document.body,
  )
}

// ── Wallet connect host ──────────────────────────────────────────────────
const walletConnectOpenListeners = new Set()
let walletConnectIsOpen = false
function setWalletConnectOpen(v) {
  walletConnectIsOpen = !!v
  for (const fn of walletConnectOpenListeners) {
    try { fn(walletConnectIsOpen) } catch {}
  }
}

function WalletConnectHost() {
  const user = useSharedUser()
  const [open, setOpenLocal] = useState(walletConnectIsOpen)
  useEffect(() => {
    const fn = (v) => setOpenLocal(v)
    walletConnectOpenListeners.add(fn)
    return () => { walletConnectOpenListeners.delete(fn) }
  }, [])
  if (!open) return null
  return createPortal(
    <div className="lb-w"><WalletConnectModal
      user={user || null}
      localAccount={!!user?.pubkey && api.getAccountInfo().local}
      onRequestSignIn={() => api.requestLogin()}
      onConnected={() => {
        // NWC successfully connected. Run any pending action that was
        // gated on having a wallet (e.g. an episode boost the user
        // initiated before connecting).
        consumePendingAction()
      }}
      onClose={() => {
        setWalletConnectOpen(false)
        // If user dismissed the wallet modal mid-pending, drop the
        // queued action so a stray click later doesn't surprise them.
        cancelPendingAction()
      }}
    /></div>,
    document.body,
  )
}

// ── Starter wallet host ──────────────────────────────────────────────────
// The account menu's window onto the starter wallet (docs/onboarding.md).
const starterOpenListeners = new Set()
let starterOpenPurpose = null
function setStarterOpen(purpose) {
  starterOpenPurpose = purpose || null
  for (const fn of starterOpenListeners) {
    try { fn(starterOpenPurpose) } catch {}
  }
}

function StarterWalletHost() {
  const user = useSharedUser()
  const [purpose, setPurpose] = useState(starterOpenPurpose)
  useEffect(() => {
    const fn = (v) => setPurpose(v)
    starterOpenListeners.add(fn)
    return () => { starterOpenListeners.delete(fn) }
  }, [])
  if (!purpose || !user?.pubkey) return null
  return createPortal(
    <div className="lb-w"><StarterWalletModal
      pubkey={user.pubkey}
      purpose={purpose}
      onConnectOwn={() => api.openWalletConnect()}
      onClose={() => setStarterOpen(null)}
    /></div>,
    document.body,
  )
}

// ── The nav's Donate button ──────────────────────────────────────────────
function BoostApp() {
  // ⚠️ THIS IS THE NAV'S DONATE BUTTON, AND IT IS THE ONE THAT ACTUALLY RUNS.
  // React mounts over `#lb-boost-slot` as soon as the bundle lands, replacing
  // the static placeholder — so `nav-widget-boot.js`'s click handler governs
  // only the first press, before this exists. Pointing that handler at the new
  // flow and leaving this one alone is why Donate still opened the login modal
  // after the rest of the work was done, and the fallback branch over there
  // made it look like a plausible wiring rather than a miss.
  //
  // ⚠️ `openSiteDonation` IS NOW THE ONLY OPTION, AND THAT IS WHY THIS COMMENT
  // SURVIVES. It used to say "never `openShowBoost`", which was a live trap:
  // that flow's Gate 1 was a bare `api.requestLogin()`, because
  // `MultiLegBoostForm` signed its kind-1 BEFORE paying and needed a signer by
  // construction. Both were deleted on 2026-08-23, so the wrong call no longer
  // exists to be made — but the reasoning is why Donate must stay ungated:
  // donating is a payment, a payment needs no Nostr identity, the wallet gate
  // belongs behind the Boost press inside the modal, and the note is decided in
  // the form. `test-boost-modal-render.mjs` still pins this call.
  return <BoostButton onOpen={() => api.openSiteDonation()} />
}

// ── External-episode boost host (other podcasts, via /feeds) ─────────────
// Separate signal + host from EpisodeBoostHost so the LB episode-boost path
// is untouched. State: { episode, recipientsBundle } or null when closed.
const externalBoostListeners = new Set()
let externalBoostState = null
function setExternalBoostState(v) {
  externalBoostState = v || null
  for (const fn of externalBoostListeners) {
    try { fn(externalBoostState) } catch {}
  }
}

function ExternalBoostHost() {
  const user = useSharedUser()
  const [state, setLocalState] = useState(externalBoostState)
  useEffect(() => {
    const fn = (v) => setLocalState(v)
    externalBoostListeners.add(fn)
    return () => { externalBoostListeners.delete(fn) }
  }, [])
  if (!state) return null
  // ⚠️ THE BOUNDARY IS NOT DECORATION — SEE ITS OWN HEADER. A render error in
  // this modal used to unmount this whole root, which meant the modal vanished
  // mid-payment AND the page's Boost button stopped working until a reload,
  // because nothing was left here to answer the next open. Of every modal in
  // this widget this is the one where that matters most: it is the only one a
  // payment is running underneath.
  return createPortal(
    <div className="lb-w"><ModalErrorBoundary label="ExternalBoostModal" onClose={() => setExternalBoostState(null)}>
      <ExternalBoostModal
        user={user || null}
        onRequestSignIn={(opts) => api.requestLogin(opts)}
        onRequestWallet={() => api.requestWalletForBoost()}
        onClose={() => setExternalBoostState(null)}
        episode={state.episode}
        recipientsBundle={state.recipientsBundle}
        donation={!!state.donation}
      />
    </ModalErrorBoundary></div>,
    document.body,
  )
}

// ── Bug-report modal host ────────────────────────────────────────────────
const bugReportListeners = new Set()
let bugReportState = null   // {} when open, null when closed
function setBugReportState(v) {
  bugReportState = v || null
  for (const fn of bugReportListeners) {
    try { fn(bugReportState) } catch {}
  }
}

function BugReportHost() {
  const user = useSharedUser()
  const realUser = (user && !isStubUser(user)) ? user : null
  const [state, setLocalState] = useState(bugReportState)
  useEffect(() => {
    const fn = (v) => setLocalState(v)
    bugReportListeners.add(fn)
    return () => { bugReportListeners.delete(fn) }
  }, [])
  if (!state) return null
  return createPortal(
    <div className="lb-w"><BugReportModal user={realUser} context={state.message ? state : null} onClose={() => setBugReportState(null)} /></div>,
    document.body,
  )
}
// ── Voice feedback host (docs/feedback.md) ───────────────────────────────────
const voiceFeedbackListeners = new Set()
let voiceFeedbackOpen = false
function setVoiceFeedbackOpen(v) {
  voiceFeedbackOpen = !!v
  for (const fn of voiceFeedbackListeners) {
    try { fn(voiceFeedbackOpen) } catch {}
  }
}

function VoiceFeedbackHost() {
  const [open, setOpen] = useState(voiceFeedbackOpen)
  useEffect(() => {
    const fn = (v) => setOpen(v)
    voiceFeedbackListeners.add(fn)
    return () => { voiceFeedbackListeners.delete(fn) }
  }, [])
  if (!open) return null
  return createPortal(
    <div className="lb-w">
      <FeedbackVoiceModal
        onClose={() => setVoiceFeedbackOpen(false)}
        onSent={() => {
          try { window.dispatchEvent(new CustomEvent('ob:feedback-sent', { detail: { type: 'voice' } })) } catch {}
        }}
      />
    </div>,
    document.body,
  )
}

// ── Message Me on Nostr host (lib/nip17.js, docs/feedback.md) ────────────────
// ⚠️ THE SENDER IS NOT ON window.LBLogin. The page's `openNostrMessage` opens
// this window and nothing more; the recipient is fixed in lib/nip17.js, and
// the member's signer is reached only from here, after they type and press
// Send.
const nostrMessageListeners = new Set()
let nostrMessageOpen = false
function setNostrMessageOpen(v) {
  nostrMessageOpen = !!v
  for (const fn of nostrMessageListeners) {
    try { fn(nostrMessageOpen) } catch {}
  }
}

// The member's signer as lib/nip17.js needs it: NIP-44 to one key, and a
// template signed as is (a seal's tags must stay empty; no client tag is
// added, as this NDK has no clientName). Each call is bounded.
function dmSigner() {
  const ndk = getNDK()
  return {
    encrypt: (pubkey, text) => withTimeout(ndk.signer.encrypt(ndk.getUser({ pubkey }), text, 'nip44'), 60_000, 'Your signer did not answer. Try again.'),
    sign: async (tmpl) => {
      const ev = new NDKEvent(ndk)
      ev.kind = tmpl.kind
      ev.content = tmpl.content
      ev.tags = tmpl.tags
      ev.created_at = tmpl.created_at
      await signWithTimeout(ev)
      return ev.rawEvent()
    },
  }
}

function NostrMessageHost() {
  const user = useSharedUser()
  const realUser = (user && !isStubUser(user)) ? user : null
  const [open, setOpen] = useState(nostrMessageOpen)
  useEffect(() => {
    const fn = (v) => setOpen(v)
    nostrMessageListeners.add(fn)
    return () => { nostrMessageListeners.delete(fn) }
  }, [])
  const me = realUser?.pubkey || null
  const inspect = useCallback(() => (me ? inspectRelays(me) : Promise.reject(new Error('Log in to continue.'))), [me])
  const send = useCallback(async (text, addRelays, inspected) => {
    await requireSigner()
    if (!me || currentUser?.pubkey !== me) throw new Error('Your account changed. Close this and try again.')
    return sendToReed({ me, content: text, inspected, addRelays, signer: dmSigner() })
  }, [me])
  if (!open || !me) return null
  return createPortal(
    <div className="lb-w"><NostrMessageModal inspect={inspect} send={send} onClose={() => setNostrMessageOpen(false)} /></div>,
    document.body,
  )
}

// ── Payment confirmation host (lib/siteApi.js) ────────────────────────────────
// A payment the page asks for through the global waits on this: the widget
// draws the question itself, and only a press on its own button answers yes.
const payConfirmListeners = new Set()
let payConfirmState = null   // { sats, label, resolve } while asking
function setPayConfirmState(v) {
  payConfirmState = v || null
  for (const fn of payConfirmListeners) {
    try { fn(payConfirmState) } catch {}
  }
}
/** Resolves true on the widget's own Zap button, false on anything else. One
 *  question at a time: a second ask while one is open is answered no. */
function askPayConfirm({ sats, label }) {
  if (payConfirmState) return Promise.resolve(false)
  return new Promise((resolve) => {
    setPayConfirmState({
      sats, label,
      resolve: (yes) => { setPayConfirmState(null); resolve(yes === true) },
    })
  })
}
function PayConfirmHost() {
  const [state, setLocalState] = useState(payConfirmState)
  useEffect(() => {
    const fn = (v) => setLocalState(v)
    payConfirmListeners.add(fn)
    return () => { payConfirmListeners.delete(fn) }
  }, [])
  if (!state) return null
  return createPortal(
    <div className="lb-w"><PayConfirmModal sats={state.sats} label={state.label} onConfirm={() => state.resolve(true)} onCancel={() => state.resolve(false)} /></div>,
    document.body,
  )
}

/* A "Report this" link inside the widget (components/ReportLink.jsx) asks
   for the form by event, so no component imports this file. */
try {
  window.addEventListener('lb:bug-report', (e) => {
    const d = e?.detail || {}
    setBugReportState(d.message ? { message: String(d.message), where: String(d.where || '') } : {})
  })
} catch {}

// ── Identity slot host ───────────────────────────────────────────────────
// Mounted into #lb-identity-slot. Reads user state + NWC state and
// renders the persistent identity widget. All actions wired through the
// API (sign in / connect wallet / disconnect / sign out) so the widget
// itself doesn't need to know about module-level signals.
function IdentityHost() {
  const user = useSharedUser()
  const [walletStatus, setWalletStatus] = useState(() => wallet.getStatus())
  useEffect(() => wallet.onChange(setWalletStatus), [])
  // Re-read the backup state when a backup is taken (localAccount.js fires it).
  const [, setBackupTick] = useState(0)
  useEffect(() => {
    const fn = () => setBackupTick((n) => n + 1)
    window.addEventListener('lb:local-backup', fn)
    return () => window.removeEventListener('lb:local-backup', fn)
  }, [])
  const account = api.getAccountInfo()
  // The bar's two lines stay in the account menu for good, whatever "Not
  // now" said (Reed, 2026-12-12), each in its own section: the key line at
  // the key, the wallet line in the wallet. Their "Why?" opens the bar's
  // own window, through the nudge host.
  const keyHeld = keyHeldFor(user)
  const nudges = {
    signer: keyHeld ? nudgeLine('signer', keyHeld) : null,
    wallet: starterPayingOf(walletStatus) ? nudgeLine('wallet') : null,
  }

  return (
    <IdentityWidget
      user={user}
      account={account}
      nudges={nudges}
      onWhy={(kind) => openNudgeHow(kind)}
      onBackup={() => api.openAccountBackup()}
      onEditProfile={() => api.openProfileEdit()}
      walletStatus={walletStatus}
      onSignInClick={() => api.requestLogin()}
      onConnectWallet={() => api.openWalletConnect()}
      onDisconnectWallet={() => api.disconnectWallet()}
      onStarterWallet={(purpose) => api.openStarterWallet(purpose)}
      onSignOut={() => api.logout()}
    />
  )
}


// ── Edit profile host ────────────────────────────────────────────────────
// lib/profileEdit.js has the rules. Open for the signed-in pubkey only; a
// sign-out or account switch while it is open closes it.
const profileEditListeners = new Set()
let profileEditFor = null
function setProfileEditFor(pk) {
  profileEditFor = pk || null
  for (const fn of profileEditListeners) {
    try { fn(profileEditFor) } catch {}
  }
}

function ProfileEditHost() {
  const user = useSharedUser()
  const [pk, setPk] = useState(profileEditFor)
  useEffect(() => {
    profileEditListeners.add(setPk)
    return () => { profileEditListeners.delete(setPk) }
  }, [])
  if (!pk || !user || isStubUser(user) || user.pubkey !== pk) return null
  const saved = loadSession()
  const local = saved?.method === 'local' && saved.pubkey === pk
  return createPortal(
    <div className="lb-w"><ModalErrorBoundary label="ProfileEditModal" onClose={() => setProfileEditFor(null)}>
      <ProfileEditModal
        key={pk}
        pubkey={pk}
        localMeta={local ? accountMeta(pk) : null}
        onClose={() => setProfileEditFor(null)}
        onSaved={(content, changed) => {
          // The menu, the boost modal and the cached pill read user.profile;
          // a new user object is what makes every host re-render.
          if (currentUser?.pubkey !== pk) return
          const next = getNDK().getUser({ pubkey: pk })
          const profile = { ...(currentUser.profile || {}) }
          if (changed.includes('name')) { profile.displayName = content.display_name; profile.name = content.name }
          if (changed.includes('picture')) profile.image = content.picture || ''
          if (changed.includes('about')) profile.about = content.about || ''
          if (changed.includes('lud16')) profile.lud16 = content.lud16 || ''
          next.profile = profile
          if (local) {
            saveAccountMeta(pk, { name: content.display_name || content.name || '', picture: content.picture || '', about: content.about || '' })
          }
          // An older kind 0 still queued from the sign-up would go out on the
          // next page load; the saved one supersedes it.
          clearUnpublished(unpublishedFor(pk).filter((e) => e.kind === 0).map((e) => e.id))
          setUser(next)
          try { pushToast({ kind: 'info', message: 'Profile saved.' }) } catch {}
        }}
      />
    </ModalErrorBoundary></div>,
    document.body,
  )
}

// ── Nudge bar host ───────────────────────────────────────────────────────
// Mounted right before #top-nav (lib/nudges.js has the rules). Where this
// website holds the key: 'saved' for an account created here (this browser
// keeps it, the session saved as `local`), 'pasted' for a key-held signer on
// any other session (the nsec paste is never persisted). Both get the signer
// line since 2026-12-12 (Reed); only the words differ.
function keyHeldFor(u) {
  try {
    const pk = u?.pubkey
    if (!pk || isStubUser(u)) return null
    const saved = loadSession()
    if (saved?.method === 'local' && saved.pubkey === pk) return 'saved'
    const s = getNDK()?.signer
    return s instanceof NDKPrivateKeySigner && s.pubkey === pk ? 'pasted' : null
  } catch { return null }
}

// The same test the account menu uses to offer "Switch to a standalone wallet".
function starterPayingOf(walletStatus) {
  return (walletStatus?.kind || (walletStatus?.remembered ? walletStatus.rememberedKind : null)) === 'spark'
}

// The "Why?" window is opened from the bar and from the account menu; the
// host below owns it, so it opens whether or not the bar is showing.
const nudgeHowListeners = new Set()
function openNudgeHow(kind) { for (const fn of nudgeHowListeners) { try { fn(kind) } catch {} } }

function NudgeHost() {
  const user = useSharedUser()
  const [walletStatus, setWalletStatus] = useState(() => wallet.getStatus())
  useEffect(() => wallet.onChange(setWalletStatus), [])
  const [, setTick] = useState(0)
  const [how, setHow] = useState(null)
  useEffect(() => {
    nudgeHowListeners.add(setHow)
    return () => { nudgeHowListeners.delete(setHow) }
  }, [])
  const pk = user && user !== undefined ? user.pubkey : null
  const starterPaying = starterPayingOf(walletStatus)
  const keyHeld = keyHeldFor(user)
  const kind = nudgeFor({
    pubkey: pk,
    keyHeld,
    starterPaying,
    snoozed: (k) => isSnoozed(k, pk),
  })
  return (
    <>
      <NudgeBar
        kind={kind}
        held={keyHeld}
        onSnooze={() => { snooze(kind, pk); setTick((n) => n + 1) }}
        onWhy={() => setHow(kind)}
      />
      {how && (
        <NudgeHowWindow
          kind={how}
          saved={how === 'signer' && keyHeld === 'saved'}
          onClose={() => setHow(null)}
          onConnectWallet={() => api.openWalletConnect()}
        />
      )}
    </>
  )
}

let mounted = false

/**
 * ⚠️ MODULE-PRIVATE (the predeploy check): on the global it handed out a
 * wallet whose payInvoice paid without the question.
 *
 * Shared login + wallet gating for the pay methods. Restores an
 * at-rest wallet, and on failure throws the same coded errors both
 * callers translate: NO_WALLET (opens connect modal), WALLET_UNRESPONSIVE
 * (remembered wallet whose unlock stalled — retryable, do NOT reconnect).
 * Returns the active wallet adapter on success.
 */
async function ensureWalletForPay(invoice) {
  if (typeof invoice !== 'string' || !invoice) throw new Error('Missing invoice')
  if (!currentUser || currentUser === undefined) {
    api.requestLogin()
    throw new Error('Sign in with Nostr first')
  }
  if (isStubUser(currentUser)) throw new Error('Session still restoring — try again in a moment')
  await wallet.ensureReady(currentUser).catch(() => {})
  if (!wallet.isReady()) {
    // Same ambiguity as handleWalletGateFailure: a remembered wallet
    // whose unlock stalled is not "no wallet" — throw a retryable
    // error for the caller's UI instead of opening the connect modal
    // over a checkout that already has a wallet.
    const status = wallet.getStatus()
    if (status.remembered) {
      const err = new Error(status.rememberedKind === 'nwc'
        ? 'Couldn\'t unlock your saved wallet connection. Try again.'
        : 'Your wallet extension didn\'t respond. Check that it\'s unlocked, then try again.')
      err.code = 'WALLET_UNRESPONSIVE'
      throw err
    }
    api.openWalletConnect()
    const err = new Error('Connect a Lightning wallet to pay')
    err.code = 'NO_WALLET'
    throw err
  }
  return wallet.getActiveWallet()
}

// The guard every signed request from the page goes through: a real member
// (not the stub the page boots with), whose signer is the one they signed in
// with. Throws with a sentence the page can show.
async function requireSigner() {
  if (!currentUser) throw new Error('Log in to continue.')
  if (isStubUser(currentUser)) throw new Error('Your sign-in is still loading. Try again in a moment.')
  if (!await ensureSignerVerified()) throw new Error('Your signer is set to a different account.')
  if (!getNDK().signer) throw new Error('No signer available.')
}

const api = {
  /**
   * Mount the React surfaces into their slots. Idempotent — safe to
   * call multiple times. Triggered automatically on module load via
   * DOMContentLoaded or immediately when imported after the page is
   * already interactive (the lazy-load path).
   */
  mount() {
    if (mounted) return
    mounted = true

    // Boost-the-show button
    const boostEl = document.getElementById('lb-boost-slot')
    if (boostEl) {
      // Wipe any static placeholder before rendering the React tree.
      boostEl.replaceChildren()
      createRoot(boostEl).render(<BoostApp />)
    }

    // Identity widget
    const identityEl = document.getElementById('lb-identity-slot')
    if (identityEl) {
      identityEl.replaceChildren()
      createRoot(identityEl).render(<IdentityHost />)
    }

    // The nudge bar, in the page's flow above the site's bar (Reed,
    // 2026-12-12: the slim notice Slack and Gmail put at the very top). It
    // scrolls away and the bar, sticky at top 0, stays. Pages without the
    // bar (the share-card frames) get none.
    const topNav = document.getElementById('top-nav')
    if (topNav) {
      const nudgeEl = document.createElement('div')
      nudgeEl.id = 'lb-nudge-host'
      nudgeEl.className = 'lb-w'
      topNav.before(nudgeEl)
      createRoot(nudgeEl).render(<NudgeHost />)
    }

    // Always-mounted hosts for portal modals. We attach hidden divs
    // to the body so they work even on pages that don't have the
    // boost slot or identity slot.
    function makeHost(id) {
      const el = document.createElement('div')
      el.id = id
      // ⚠️ THE SCOPE FOR THE WIDGET'S OWN CSS RESET. See `.lb-w` in
      // styles.css: without it every button and input in this bundle wears
      // the browser's native chrome.
      el.className = 'lb-w'
      el.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;'
      document.body.appendChild(el)
      return el
    }
    createRoot(makeHost('lb-login-prompt-host')).render(<LoginPromptHost />)
    createRoot(makeHost('lb-external-boost-host')).render(<ExternalBoostHost />)
    createRoot(makeHost('lb-wallet-connect-host')).render(<WalletConnectHost />)
    createRoot(makeHost('lb-starter-wallet-host')).render(<StarterWalletHost />)
    createRoot(makeHost('lb-onboarding-host')).render(<OnboardingHost />)
    createRoot(makeHost('lb-bug-report-host')).render(<BugReportHost />)
    createRoot(makeHost('lb-voice-feedback-host')).render(<VoiceFeedbackHost />)
    createRoot(makeHost('lb-nostr-message-host')).render(<NostrMessageHost />)
    createRoot(makeHost('lb-pay-confirm-host')).render(<PayConfirmHost />)
    createRoot(makeHost('lb-profile-edit-host')).render(<ProfileEditHost />)
    createRoot(makeHost('lb-toast-host')).render(<ToastHost />)
    createRoot(makeHost('lb-boost-progress-host')).render(<BoostProgressBanner />)

    // Kick off async session restore in the background. The identity
    // widget already renders the cached avatar/name as a stub at this
    // point (see initialUser()), so this just refreshes signer state
    // + relay pool + latest profile data. When it completes we fire
    // any pendingAction queued during the stub window — e.g. a user
    // who clicked "Boost Episode" before the signer was ready.
    const saved = loadSession()
    if (saved) {
      const token = { cancelled: false }
      activeRestore = token
      signerVerified = false
      restoreSession(saved)
        .then((result) => {
          if (token.cancelled) return
          // 'ok'        → upgrade stub to real user
          // 'transient' → keep the stub; a later action will retry via
          //               ensureRealRestore (capped to avoid loops) and
          //               eventually force re-auth if it never lands
          // 'permanent' → saved record is unusable; clear it so the
          //               user isn't left with a phantom identity, say
          //               so in a toast, and OPEN NO MODAL: nobody
          //               asked to log in, and the Sign in pill is in
          //               the bar when they need it (Reed, 2026-10-29)
          if (result?.kind === 'ok' && result.user) {
            setUser(result.user)
            // Pre-warm wallet — see the equivalent call in
            // ensureRealRestore for the rationale.
            wallet.prewarm(result.user).catch(() => {})
            republishLocalAccount(saved)
          } else if (result?.kind === 'permanent') {
            forceLogoutWithMessage(result.lostAccount ? LOST_ACCOUNT_MESSAGE : 'Your sign-in ended. Use Sign in at the top when you need it.', { openLogin: false })
          }
          consumePendingAction()
        })
        .catch(() => {
          if (token.cancelled) return
          // Treat as transient — keep the stub.
          consumePendingAction()
        })
        .finally(() => { if (activeRestore === token) activeRestore = null })
    }
  },

  /** Currently logged-in NDKUser, or null. */
  // A frozen copy, never the NDKUser: its `.ndk` reaches the signer (lib/siteApi.js).
  getUser() { return publicUser(currentUser) },

  /**
   * True once the session is a real signer-backed user, not the stub the
   * page boots with from the profile cache. A caller that is about to sign
   * (the Favorite heart, favorites-ui.js) waits on this rather than acting
   * on a stub, whose sign throws "Session still restoring".
   */
  isSessionReady() { return !!currentUser && !isStubUser(currentUser) },

  /** Subscribe to login/logout. Returns an unsubscribe fn. */
  onChange(fn) {
    // The page's listener hears the frozen copy; the widget's own listeners
    // (added directly to `listeners`) keep the real object isStubUser reads.
    const heard = (u) => fn(publicUser(u))
    listeners.add(heard)
    return () => listeners.delete(heard)
  },

  // ⚠️ NO `getNDK` HERE, EVER AGAIN (lib/siteApi.js): its signer holds a
  // created or pasted account's private key. The page gets these instead.

  /** Events matching `filter`, as plain objects with the first relay each was
   *  seen on. `relays` adds relays to ask beside the pool's own; `timeoutMs`
   *  bounds the wait. Public data, so no limit on what is asked. */
  async fetchEvents(filter, opts = {}) {
    if (!filter || typeof filter !== 'object') throw new Error('Bad filter')
    const ndk = getNDK()
    const extra = Array.isArray(opts.relays) ? opts.relays.filter((u) => typeof u === 'string' && /^wss:\/\//i.test(u)) : []
    let relayUrls = null
    if (extra.length) {
      const set = new Set(extra)
      for (const url of ndk?.pool?.relays?.keys() || []) if (typeof url === 'string' && /^wss:\/\//i.test(url)) set.add(url)
      relayUrls = [...set]
    }
    const read = ndk.fetchEvents(filter, relayUrls ? { relayUrls } : undefined)
    const ms = Number(opts.timeoutMs)
    const found = Number.isFinite(ms) && ms > 0
      ? await Promise.race([read, new Promise((_, rej) => setTimeout(() => rej(new Error('lookup timed out')), Math.min(ms, 60000)))])
      : await read
    return [...(found || [])].map(plainEvent)
  },

  /** Whether the member's signer can encrypt to themselves with NIP-44. */
  async nip44SelfAvailable() {
    if (!currentUser || isStubUser(currentUser)) return false
    const signer = getNDK().signer
    if (!signer || typeof signer.encrypt !== 'function') return false
    if (typeof signer.encryptionEnabled !== 'function') return true
    try {
      const list = await signer.encryptionEnabled('nip44')
      return Array.isArray(list) ? list.includes('nip44') : true
    } catch { return false }
  },

  /** NIP-44 to the member's own key (the favorites list's private half). */
  async encryptForSelf(text) {
    if (!currentUser || isStubUser(currentUser)) throw new Error('Not signed in')
    const ndk = getNDK()
    if (!ndk.signer) throw new Error('No signer available')
    return ndk.signer.encrypt(ndk.getUser({ pubkey: currentUser.pubkey }), String(text), 'nip44')
  },

  /** A private half the member encrypted to themselves, opened ONLY if it is
   *  a list of tags (a favorites list). The wallet backup is encrypted to the
   *  same key and never comes out through here. */
  async decryptOwnList(ciphertext) {
    if (!currentUser || isStubUser(currentUser)) throw new Error('Not signed in')
    const ndk = getNDK()
    if (!ndk.signer) throw new Error('No signer available')
    const text = await ndk.signer.decrypt(ndk.getUser({ pubkey: currentUser.pubkey }), String(ciphertext), 'nip44')
    if (!isOwnListPlaintext(text)) throw new Error('Not a list this page can open')
    return text
  },

  /** The account settings event (assets/js/account-settings.js), opened only
   *  when it is this member's own kind 30078 under the settings `d` and its
   *  plaintext is a settings object. The wallet backup never opens here. */
  async decryptOwnSettings(event) {
    if (!currentUser || isStubUser(currentUser)) throw new Error('Not signed in')
    if (!isOwnSettingsEvent(event, currentUser.pubkey)) throw new Error('Not the settings event')
    const ndk = getNDK()
    if (!ndk.signer) throw new Error('No signer available')
    const text = await ndk.signer.decrypt(ndk.getUser({ pubkey: currentUser.pubkey }), event.content, 'nip44')
    if (!isOwnSettingsPlaintext(text)) throw new Error('Not settings this page can open')
    return text
  },

  /**
   * Open the standalone login modal. No-op if already logged in.
   */
  requestLogin(opts) {
    if (currentUser && currentUser !== undefined) return
    // Callers pass a click event as often as options; only a string counts.
    loginSuggestedName = typeof opts?.suggestedName === 'string' ? opts.suggestedName : ''
    abortRestore()
    setLoginOpen(true)
  },

  /**
   * Open the sign-up (docs/onboarding.md). From the login modal's Create an
   * account, or from anywhere that wants a newcomer to make one. Closes the
   * login modal WITHOUT its onClose, so an action queued behind the login
   * survives into the sign-up and runs when the account lands.
   */
  openSignup(opts) {
    if (currentUser && currentUser !== undefined) return
    abortRestore()
    const suggestedName = typeof opts?.suggestedName === 'string' ? opts.suggestedName : loginSuggestedName
    setLoginOpen(false)
    setOnboardingState({ startAt: 'name', suggestedName })
  },

  /** Open "Log in with your backup", the way back into a created account. */
  openBackupLogin() {
    if (currentUser && currentUser !== undefined) return
    abortRestore()
    setLoginOpen(false)
    setOnboardingState({ startAt: 'restore' })
  },

  /**
   * The signed-in member's account, as the account menu needs it: whether
   * it is one this site created (`local`), so it has a backup to take and a
   * sign-out that removes it, and whether a backup has been taken here.
   */
  getAccountInfo() {
    const saved = loadSession()
    if (!currentUser || saved?.method !== 'local' || saved.pubkey !== currentUser.pubkey) {
      return { local: false, backedUp: false }
    }
    return { local: true, backedUp: isBackedUp(saved.pubkey) }
  },

  /** Open Edit Profile for the signed-in member (lib/profileEdit.js). */
  openProfileEdit() {
    if (!currentUser?.pubkey || isStubUser(currentUser)) return
    setProfileEditFor(currentUser.pubkey)
  },

  /** Open the backup step for the signed-in created account. */
  async openAccountBackup() {
    const saved = loadSession()
    if (!currentUser || saved?.method !== 'local') return
    const { secret } = await readAccountKey(saved.pubkey)
    if (!secret) {
      try { pushToast({ kind: 'error', message: 'Your Nostr key could not be opened to back it up. Reload the page and try again.' }) } catch {}
      return
    }
    const meta = accountMeta(saved.pubkey)
    setOnboardingState({
      startAt: 'backup',
      existing: {
        pubkey: saved.pubkey,
        npub: saved.npub,
        secret,
        name: currentUser.profile?.displayName || currentUser.profile?.name || meta?.name || '',
        createdAt: meta?.createdAt || Date.now(),
      },
    })
  },

  /**
   * Open the wallet-connect modal.
   *
   * ⚠️ NOT LOGIN-GATED. A visitor with no Nostr identity can connect a
   * wallet and boost with it; the connection is session-only, because
   * the at-rest scheme encrypts the NWC URI to the user's own signer and
   * there isn't one (see the header in lib/wallet.js). Requiring a login
   * to reach a payment control was the single largest reason someone
   * bounced off a boost.
   *
   * The gates below still run for a user who IS signed in: the encrypted
   * path needs the real signer, and it must be the right one.
   */
  /** Open the starter wallet's window: 'manage' while it pays, 'backup' for
   *  its backup, 'move' to empty a retired one. Any signed-in account. */
  openStarterWallet(purpose = 'manage') {
    if (!currentUser?.pubkey) return
    setStarterOpen(purpose === 'move' || purpose === 'backup' ? purpose : 'manage')
  },

  async openWalletConnect() {
    if (currentUser === undefined) {
      // Restore in flight — we don't yet know whether this is a signed-in
      // user whose wallet should persist. Queue and let the restore land;
      // ensureRealRestore is what guarantees something drains the queue if
      // the ambient restore already failed silently.
      setPendingAction(() => api.openWalletConnect())
      ensureRealRestore()
      return
    }
    if (!currentUser) {
      setWalletConnectOpen(true)
      return
    }
    if (isStubUser(currentUser)) {
      // Restore still running — encrypting the URI needs the real
      // signer. Queue the action; consumePendingAction fires when
      // restoreSession completes. ensureRealRestore guards against
      // the case where the ambient restore failed silently and we'd
      // otherwise be stuck waiting forever.
      setPendingAction(() => api.openWalletConnect())
      ensureRealRestore()
      return
    }
    // Catches "extension is now signed in as someone else" before we
    // encrypt an NWC URI under the wrong pubkey. No-op after first ok.
    if (!await ensureSignerVerified()) return
    setWalletConnectOpen(true)
  },

  /** Disconnect whichever wallet is active — NWC wipes the encrypted
   *  blob, WebLN clears its per-pubkey enabled-flag (extension's
   *  per-domain permission grant is outside our control). Passes the
   *  current user so the WebLN flag is wiped under the right scope
   *  on a shared browser. */
  disconnectWallet() {
    wallet.disconnect(currentUser || null)
  },

  /**
   * Sign the current user out. Clears persisted session, drops the
   * NDK instance, soft-locks the wallet (NWC's encrypted blob and
   * WebLN's enabled-flag both stay at rest, ready to silently
   * resume when the same user signs back in).
   */
  logout() {
    if (!currentUser || currentUser === undefined) return
    const saved = loadSession()
    clearSession()
    // ⚠️ A CREATED ACCOUNT LEAVES THE BROWSER ON SIGN-OUT, AND ONLY HERE. The
    // account menu confirms first and says whether a backup exists; nothing
    // else (a failed restore, a forced logout) ever removes the key.
    if (saved?.method === 'local' && saved.pubkey) forgetAccountKey(saved.pubkey)
    // This device's copy of the starter wallet's words goes with a sign-out;
    // the wallet itself stays saved on Nostr, to open again after a sign-in.
    if (saved?.pubkey) starter.forgetDevice(saved.pubkey)
    resetNDK()
    wallet.lockOnLogout()
    cancelPendingAction()
    signerVerified = false
    stubRestoreAttempts = 0
    setUser(null)
  },

  /**
   * Open the EXTERNAL-episode boost modal (another podcast's episode, from
   * /feeds). Renders ExternalBoostModal and applies NO recipient
   * overrides.
   *
   * ⚠️ ITS GATE CHAIN IS NOT THE ONE THE LB MODALS HAD. Both the login gate
   * (Phase 1) and the wallet gate (D13) are gone from in front of the modal:
   * a boost is a payment, a payment needs no Nostr identity, and asking for a
   * wallet before the reader has seen the amount is the wrong order. What
   * remains is conditional on there BEING an identity, and each part still
   * earns its place for a signed-in user.
   *
   * Nothing here rewrites a leg: the caller (value-block.js) hands over the
   * show's published value block verbatim, and its own override map is empty
   * by design. See the warning there before adding one.
   *
   * @param {object} args
   * @param {object} args.episode          - { showTitle, episodeTitle, podcastGuid, itemGuid, bmbUrl, feedUrl }
   *   `bmbUrl` is the note's link and the boostagram's `boost_link`; `feedUrl`
   *   is the show's RSS URL and becomes the boostagram's `url` (bLIP-10).
   * @param {object} args.recipientsBundle - { recipients, totalWeight }
   */
  async openExternalBoost({ episode, recipientsBundle, donation = false }) {
    // ⚠️ A DONATION HAS NO EPISODE, AND THAT IS THE ONLY THING IT RELAXES HERE.
    // The recipients requirement is unchanged, because a payment with no
    // recipients is the one payload this flow can do nothing with.
    if ((!episode && !donation) || !recipientsBundle || !Array.isArray(recipientsBundle.recipients) || recipientsBundle.recipients.length === 0) {
      console.warn('[LBLogin] openExternalBoost: missing episode/recipients payload')
      return
    }
    const args = { episode, recipientsBundle, donation }

    // ⚠️ THERE IS NO LONGER A LOGIN GATE ON THIS PATH. A boost is a
    // payment, and a payment does not need a Nostr identity: the
    // boostagram's sender fields are optional, and the note is decided
    // inside the modal. A signed-out booster types a name or leaves it
    // blank, and OnlyBoosts signs the note for them (Phase 2 /
    // `/api/sign-boost`), so the boost reaches this index either way.
    //
    // The identity gates below are therefore conditional on there BEING
    // an identity, and each still earns its place for a signed-in user:
    // the stub can't unlock the encrypted NWC blob, and a signer that
    // has switched accounts would sign a payload claiming the wrong
    // pubkey. They are skipped, not weakened.
    if (currentUser === undefined) {
      // Restore in flight. Wait for it rather than treating a returning
      // user as signed out — their remembered wallet is one tick away,
      // and routing them to the connect modal would ask them to paste a
      // URI they already saved.
      setPendingAction(() => api.openExternalBoost(args))
      ensureRealRestore()
      return
    }
    if (currentUser) {
      // Gate 1.5: stub user — wait for real restore (NWC unlock needs the real signer).
      if (isStubUser(currentUser)) {
        setPendingAction(() => api.openExternalBoost(args))
        ensureRealRestore()
        return
      }
      // Gate 1.75: signer-account match (the boostagram embeds the sender pubkey).
      if (!await ensureSignerVerified()) return
    }

    // ⚠️ AND THERE IS NO LONGER A WALLET GATE HERE EITHER — see D13 in
    // boost-login.md. It used to run before the modal ever mounted, so a
    // visitor who pressed Boost was asked to paste an NWC connection string
    // before seeing what they were boosting or what it would cost. Compose
    // first, pay second: the gate now lives behind the modal's own Boost
    // button (`api.requestWalletForBoost`), where the connect modal arrives
    // at the moment its purpose is obvious.
    //
    // ⚠️ THE RESUME MUST NOT COME BACK THROUGH HERE. `pendingAction` re-enters
    // an api method from the top, and re-entering this one with the modal
    // already open would mount a second one over the first. The modal stays
    // mounted underneath the connect modal instead (`WalletConnectModal` is
    // z-[78/79] against this one's z-[70/71]), keeps its state, and resumes
    // off its own `wallet.onChange` subscription.
    setExternalBoostState({ episode, recipientsBundle, donation })
  },

  /**
   * A donation to OnlyBoosts itself, behind the nav's Donate button.
   *
   * ⚠️ IT IS THE BOOST FLOW WITH ONE LEG, NOT A SECOND FLOW. Everything a
   * donor gets on a podcast boost they get here: the wallet gate behind the
   * button, the four note outcomes, anonymity, the private-boost opt-out, the
   * per-leg retry, the 90-second watcher and the site-signed note for someone
   * with no account. Writing a parallel modal would have meant maintaining two
   * copies of a money path, and the copy that is exercised less is the one
   * that rots.
   *
   * ⚠️ IT REPLACED `openShowBoost`, WHICH IS NOW DELETED (2026-08-23). That
   * one signed its kind-1 BEFORE paying and batched the approval with the
   * receipts, so its content was frozen before any outcome was known — safe
   * only because a single leg at 100% cannot partial, and login-gated by
   * construction, which is the whole thing this replacement undid. It went
   * with `BoostModal`, `MultiLegBoostForm`, `EpisodeBoostModal` and the LB
   * meetup flows once nothing on this fork had called any of them for months.
   * `git show 75f88ef` has all of it if the presign-then-publish design is
   * ever wanted again.
   *
   * ⚠️ THE SPLIT IS BUILT HERE AND NEVER FETCHED. A podcast boost resolves its
   * value block from the show's own RSS through `/api/value`; this one is
   * OnlyBoosts paying OnlyBoosts, so there is no third party's block to read
   * and nothing that could reroute it. One leg, 100%, to the address the site
   * publishes. `applyExternalOverrides` is not in this path because there is no
   * external recipient to override.
   */
  async openSiteDonation() {
    if (!RECIPIENT_LUD16) {
      console.warn('[LBLogin] openSiteDonation: no recipient address configured')
      return
    }
    return api.openExternalBoost({
      episode: null,
      donation: true,
      recipientsBundle: {
        recipients: [{
          name: 'OnlyBoosts',
          type: 'lnaddress',
          address: RECIPIENT_LUD16,
          splitWeight: 100,
          fee: false,
        }],
        totalWeight: 100,
        level: 'site',
      },
    })
  },

  /**
   * Engage a wallet on behalf of a boost modal that is ALREADY OPEN (D13).
   *
   * Everything the retired Gate 2 did, minus the part that re-opened the
   * modal: try the at-rest restore first, so a returning visitor with a saved
   * NWC blob or a remembered extension never sees the connect modal at all;
   * fall back to the connect modal for someone who genuinely has no wallet;
   * and keep `handleWalletGateFailure`'s distinction between those two, since
   * a slow extension that is merely stalled must not be told it has no wallet.
   *
   * ⚠️ IT QUEUES NO PENDING ACTION, and that is the difference from the gate
   * it replaces. There is nothing to re-run: the caller is a mounted component
   * watching `wallet.onChange`, and it resumes itself when a wallet lands.
   * Queueing as well would run the boost twice.
   *
   * @returns {Promise<boolean>} true if a wallet is ready NOW. False means
   *   either the connect modal is open or a retry toast was shown; the caller
   *   waits on its own wallet subscription rather than on this promise.
   */
  async requestWalletForBoost() {
    if (wallet.isReady()) return true
    try {
      if (await wallet.ensureReady(currentUser || null)) return true
    } catch (e) {
      console.warn('[lb] wallet ensureReady failed', e?.message || e)
    }
    const status = wallet.getStatus()
    if (status.remembered) {
      const msg = status.rememberedKind === 'nwc'
        ? 'Couldn\'t unlock your saved wallet connection. Press Boost to try again.'
        : status.rememberedKind === 'spark'
          ? 'Your starter wallet didn\'t open. Check your connection, then press Boost again.'
          : 'Your wallet extension didn\'t respond. Check that it\'s unlocked, then press Boost again.'
      try { pushToast({ kind: 'error', message: msg }) } catch {}
      return false
    }
    api.openWalletConnect()
    return false
  },

  /**
   * Open the bug-report modal. NOT login-gated on purpose — a user who
   * can't log in (e.g. the bug IS the login) still needs to report it.
   * The modal signs with the user's key if logged in (attributed), else
   * with a throwaway key (anonymous) + an optional npub for follow-up.
   * `ctx` ({ message, where }) is the error a "Report this" link beside it
   * passes (assets/js/bug-link.js, 2026-11-29); the footer's link passes
   * none.
   */
  openBugReport(ctx) {
    setBugReportState(ctx && ctx.message ? { message: String(ctx.message), where: String(ctx.where || '') } : {})
  },

  /**
   * Feedback to the site's private store (lib/feedback.js, docs/feedback.md).
   * Each request is signed here as NIP-98 HTTP auth (kind 27235), a kind the
   * page's own `signEvent` refuses. `sendFeedback` takes { type, answers |
   * text | voice }; `readFeedback` answers only for a key in the store's
   * readers, and the endpoint says 403 to anyone else.
   */
  async sendFeedback(payload) {
    await requireSigner()
    return postFeedback(payload)
  },
  async readFeedback() {
    await requireSigner()
    return getFeedback()
  },
  /** Replace the times offered for a call ([{ start, minutes }]); readers only. */
  async saveFeedbackSlots(slots) {
    await requireSigner()
    return putSlots(Array.isArray(slots) ? slots : [])
  },
  /** Open Message Me on Nostr (lib/nip17.js). Opens the window and nothing
   *  more: the page cannot pass a recipient or a message. Signed out, it
   *  opens the login instead and answers false. */
  openNostrMessage() {
    if (!currentUser || isStubUser(currentUser)) {
      if (!currentUser) api.requestLogin()
      return false
    }
    setNostrMessageOpen(true)
    return true
  },
  /** Open Leave a Voice Note. Signed out, it opens the login instead and
   *  answers false; the page offers the button again after the login. */
  openVoiceFeedback() {
    if (!currentUser || isStubUser(currentUser)) {
      if (!currentUser) api.requestLogin()
      return false
    }
    setVoiceFeedbackOpen(true)
    return true
  },

  /** Upload a File to Blossom under the signed-in user's key (kind 24242
   *  auth), resolving to its content-addressed URL. The same helper the
   *  bug-report modal uses; exposed for the 40 HPW share modal, which
   *  freezes the board's image at the moment of sharing. Rejects when there
   *  is no signer. */
  uploadToBlossom(file) { return uploadToBlossom(file) },

  /** Wallet status snapshot for consumers that want to render wallet
   *  state. Now includes a `kind` field ('nwc' | 'webln' | null). */
  getNwcStatus() { return wallet.getStatus() },

  /** Subscribe to wallet connect/disconnect events (either backend).
   *  Returns unsubscribe. */
  onNwcChange(fn) { return wallet.onChange(fn) },

  // ⚠️ NO BARE `payInvoice` (lib/siteApi.js): it paid any invoice with no
  // prompt. The one pay method the page has is payInvoiceVerified, which asks.


  /**
   * Settlement-verified pay. The safe primitive for one-shot payments
   * like the merch checkout, where a naive `await payInvoice` is a
   * double-spend hazard: over a flaky NWC link the payment can settle
   * on Lightning while the wallet's reply (preimage) is lost, so
   * payInvoice throws even though money moved. A caller that treats
   * that throw as "failed, safe to retry" re-pays a fresh invoice and
   * charges the recipient twice (or four times — see the merch bug).
   *
   * This mirrors what payAllLegs does for boosts: a missing preimage is
   * NEVER assumed to be a failure. We classify the outcome instead of
   * throwing, so the caller can decide whether a retry is safe:
   *   { status: 'paid',      preimage } — settled (preimage or LUD-21 verify)
   *   { status: 'unsettled', error }    — definitively NOT paid, safe to retry
   *   { status: 'uncertain', error }    — unknown; may have paid. Do NOT
   *                                       silently re-pay; warn + confirm first.
   *
   * NO_WALLET / WALLET_UNRESPONSIVE still throw (the caller handles the
   * wallet-connect prompt); only genuine pay-time outcomes are returned.
   *
   * ⚠️ IT ASKS FIRST, EVERY TIME (Reed, 2026-12-10; lib/siteApi.js). Once the
   * wallet is ready, the widget shows "Zap N sats?" with N read from the
   * invoice, and pays only on its own button. Anything else answers
   * `{ status: 'cancelled' }`: nothing was sent. An invoice with no amount is
   * refused; a zap always names one.
   *
   * @param {string} invoice  bolt11 to pay
   * @param {{verify?: string, label?: string}} [opts]  `label` is the name the
   *        confirmation shows beside the amount (display only).
   *        `verify` is the LUD-21 verify URL for this invoice,
   *        if the LNURL endpoint provided one — used to confirm settlement
   *        after an ambiguous pay attempt.
   */
  async payInvoiceVerified(invoice, opts = {}) {
    const msats = bolt11AmountMsats(invoice)
    if (!Number.isFinite(msats) || msats <= 0) throw new Error('This invoice names no amount')
    const active = await ensureWalletForPay(invoice)
    const sats = Math.ceil(msats / 1000)
    if (!await askPayConfirm({ sats, label: payLabel(opts?.label) })) {
      return { status: 'cancelled', preimage: null, kind: active.kind }
    }
    const verify = opts?.verify || null
    const paymentHash = bolt11PaymentHash(invoice)

    let preimage = null
    let payError = null
    try {
      const res = await active.payInvoice({ invoice })
      preimage = res?.preimage || null
    } catch (e) {
      payError = e
    }
    if (preimage) return { status: 'paid', preimage, kind: active.kind }

    // No clean preimage. A clean decline (user rejected the prompt,
    // insufficient balance, expired invoice, no route) means the payment
    // definitively never left the wallet → safe to report unsettled
    // without a verify round-trip.
    const payMsg = String(payError?.message || payError || '')
    if (isCleanPaymentDecline(payMsg)) return { status: 'unsettled', preimage: null, kind: active.kind, error: payMsg }

    // Ambiguous (timeout, lost reply, no preimage). Confirm out-of-band
    // via LUD-21 before deciding anything.
    const settlement = await confirmInvoiceSettled(verify, paymentHash)
    if (settlement === 'settled') return { status: 'paid', preimage: null, kind: active.kind }
    if (settlement === 'unsettled') return { status: 'unsettled', preimage: null, kind: active.kind, error: payMsg }
    // 'unknown' — verify URL missing/unreachable. We genuinely can't tell.
    return { status: 'uncertain', preimage: null, kind: active.kind, error: payMsg }
  },

  /**
   * Sign a raw event template using the current user's signer.
   * Throws if no user is logged in.
   */
  async signEvent(template) {
    // The kinds the site's own code signs, and no other (lib/siteApi.js).
    checkSiteSignTemplate(template)
    if (!currentUser || currentUser === undefined) throw new Error('Not signed in')
    if (isStubUser(currentUser)) throw new Error('Session still restoring')
    if (!await ensureSignerVerified()) throw new Error('Signer account mismatch')
    const ndk = getNDK()
    if (!ndk.signer) throw new Error('No signer available')
    const ev = new NDKEvent(ndk)
    ev.kind        = template.kind
    ev.content     = template.content || ''
    ev.tags        = Array.isArray(template.tags) ? template.tags : []
    ev.created_at  = template.created_at || Math.floor(Date.now() / 1000)
    // Bounded like every internal sign path — a wedged extension pipe or
    // backgrounded remote signer otherwise hangs the caller's UI forever
    // (this API serves the zap/reply/repost/like bars and merch checkout).
    await signWithTimeout(ev)
    return ev.rawEvent()
  },

  /**
   * Publish a pre-signed event to the user's outbox. Returns a Set of
   * relays that ack'd the event.
   */
  async publishEvent(signedEvent) {
    if (!signedEvent?.id || !signedEvent?.sig) {
      throw new Error('Event is not signed')
    }
    const ndk = getNDK()
    await connectAndWait(ndk).catch(() => {})
    const ev = new NDKEvent(ndk, signedEvent)
    return ev.publish()
  },

  /** Convenience: sign + publish in one call. */
  async signAndPublish(template) {
    const signed = await this.signEvent(template)
    await this.publishEvent(signed)
    return signed
  },
}

if (typeof window !== 'undefined') {
  // Guard against a second bundle injection (e.g. one loader injects it for
  // a boost while the nav's bug-report trigger injects it again): the first
  // execution wins, so we never double-mount the React hosts.
  if (!window.LBLogin) {
    window.LBLogin = api
    document.addEventListener('DOMContentLoaded', () => api.mount())
    if (document.readyState !== 'loading') api.mount()
  }
}

export default api

/**
 * The nudge bar (lib/nudges.js has the rules): one slim line across the top of
 * every page, above the site's bar, for a member whose setup the onboarding
 * would have steered elsewhere.
 *
 * ⚠️ THE SHAPE IS REED'S (2026-12-12): the slim account notice Slack, Discord
 * and Gmail put above their bar, after the first version (a fuller line under
 * the bar) read too large. A brand-tinted strip, an info mark, one sentence,
 * then "Why? · Not now" inline (round two, the same day: the sentence says
 * what to consider, and "Not now" at the strip's far end was too far away to
 * dismiss easily). The tint is the one accent at
 * low strength, so it stays inside the site's palette in both themes; the text
 * is --ink, because --brand-dd as text fails on a dark ground.
 *
 * "Why?" opens the onboarding's own advice for that case, in Reed's words:
 * why, then how, in one window; "Not now" hides the line for a week.
 *
 * Mounted into a host placed right before #top-nav, so it sits in the page's
 * flow and scrolls away; the bar stays the only sticky thing.
 */
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { lockBodyScroll, unlockBodyScroll } from '../lib/scrollLock.js'
import { useModalTransition } from '../lib/useModalTransition.js'
import { detectPlatform, signersFor } from '../lib/nostrApps.js'
import { NUDGE_SNOOZE_DAYS } from '../lib/nudges.js'
import { StoreList, WalletGroups } from './AppRows.jsx'

// Reed's words, 2026-12-12 (second round): the line says what to consider,
// and "Why?" opens the window that explains it and shows how.
const LINES = {
  signer: 'You logged in by pasting your secret key; consider using a signer app.',
  // An account created here: its key is kept by this browser, not pasted.
  signerSaved: 'Your secret key is saved in this browser; consider using a signer app.',
  wallet: 'You are boosting from the starter wallet; consider using a standalone wallet.',
}

/** The line for `kind` ('signer' | 'wallet'), with the saved-key wording for an account created here. */
export function nudgeLine(kind, held) {
  if (kind === 'signer') return held === 'saved' ? LINES.signerSaved : LINES.signer
  return kind === 'wallet' ? LINES.wallet : ''
}

/** The "Why?" link, in the line's own font (the widget has no preflight). */
export function WhyLink({ onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="bg-transparent p-0 [font:inherit] text-[var(--ink,#0f2733)] underline decoration-[color:var(--brand-d,#068ace)] underline-offset-2 hover:decoration-[color:var(--ink,#0f2733)]"
    >
      Why?
    </button>
  )
}

/* ⚠️ CENTRED (Reed, 2026-12-12, round three): the line and its links sit in
   the middle of the strip, as the account notices he pointed at do. */
export default function NudgeBar({ kind, held, onSnooze, onWhy }) {
  if (!kind) return null
  return (
    <div className="bg-[var(--brand-tint,rgba(0,175,240,0.12))] border-b border-[var(--border,#cfe2ee)]" role="region" aria-label={kind === 'signer' ? 'Your secret key' : 'Your wallet'}>
      <div className="max-w-[1240px] mx-auto px-4 sm:px-6 py-1.5 flex items-center justify-center gap-2.5">
        <svg className="shrink-0 text-[var(--brand-d,#068ace)]" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5" /><path d="M12 11v5.5" /><path d="M12 7.6v.01" /></svg>
        {/* "Not now" sits right after "Why?" (Reed, 2026-12-12: at the
            far end of the strip it was too far away to dismiss easily).
            ⚠️ [font:inherit] on both: the widget has no preflight, so a button
            keeps the browser's own font and "Why?" read bigger than its
            sentence. Same size and weight as the line; the underline says
            it is a link. */}
        <p className="min-w-0 m-0 text-center text-[13px] leading-snug text-[var(--ink,#0f2733)]">
          {nudgeLine(kind, held)}{' '}
          <span className="whitespace-nowrap">
            <WhyLink onClick={onWhy} />
            <span className="text-[var(--muted,#5a7488)]" aria-hidden="true"> · </span>
            <button
              type="button"
              onClick={onSnooze}
              title={`Hide this for ${NUDGE_SNOOZE_DAYS} days`}
              className="bg-transparent p-0 [font:inherit] text-[var(--muted,#5a7488)] underline decoration-[color:var(--modal-line,#b9d4e6)] underline-offset-2 hover:text-[var(--ink,#0f2733)] transition-colors"
            >
              Not now
            </button>
          </span>
        </p>
      </div>
    </div>
  )
}

/**
 * The "Why?" window, mounted by the nudge host so the bar and the account
 * menu open the same one (the menu keeps both lines for good, Reed
 * 2026-12-12, so it opens even after "Not now").
 */
export function NudgeHowWindow({ kind, saved, onClose, onConnectWallet }) {
  if (kind !== 'signer' && kind !== 'wallet') return null
  return createPortal(
    <div className="lb-w">
      <HowModal kind={kind} saved={saved} onClose={onClose} onConnectWallet={onConnectWallet} />
    </div>,
    document.body,
  )
}

function HowModal({ kind, saved, onClose, onConnectWallet }) {
  const { visible, requestClose } = useModalTransition(onClose)
  const [platform] = useState(() => detectPlatform())
  useEffect(() => {
    lockBodyScroll()
    return () => unlockBodyScroll()
  }, [])
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') requestClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [requestClose])

  const phone = platform === 'android' || platform === 'ios'
  const title = kind === 'signer' ? 'Keep Your Key in a Signer App' : 'Move to a Standalone Wallet'

  return (
    <>
      <div
        className={`fixed inset-0 bg-[var(--scrim,rgba(11,58,82,0.55))] z-[78] transition-opacity duration-200 ${visible ? 'opacity-100' : 'opacity-0'}`}
        onClick={requestClose}
        aria-hidden="true"
      />
      <div className="fixed inset-0 z-[79] flex items-start sm:items-center justify-center p-3 pt-16 sm:p-4 pointer-events-none" role="dialog" aria-modal="true" aria-label={title}>
        <div className={`pointer-events-auto bg-[var(--modal-bg,#f4fafd)] border border-[var(--modal-line,#b9d4e6)] rounded-lg w-full max-w-md flex flex-col max-h-[calc(100dvh-4.75rem)] sm:max-h-[calc(100dvh-2rem)] shadow-[0_24px_60px_-12px_rgba(11,58,82,0.28),0_0_0_1px_rgba(11,58,82,0.06)] transition-[opacity,transform] duration-200 ${visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2'}`}>
          <div className="flex items-center justify-between px-4 sm:px-6 py-4 border-b border-[var(--modal-line,#b9d4e6)]">
            <h2 className="text-base font-semibold text-[var(--ink,#0f2733)] font-[family-name:var(--font-display,'Playfair_Display',Georgia,serif)]">{title}</h2>
            <button
              type="button"
              onClick={requestClose}
              className="bg-transparent text-[var(--muted,#5a7488)] hover:text-[var(--ink,#0f2733)] transition-colors text-lg leading-none"
              aria-label="Close"
            >
              ✕
            </button>
          </div>
          <div className="px-4 sm:px-6 py-5 space-y-4 overflow-y-auto overscroll-contain">
            {kind === 'signer' ? (
              <>
                {/* Reed's words, 2026-12-12. */}
                <p className="text-sm text-[var(--ink,#0f2733)] leading-relaxed">
                  Your secret key (nsec) is not a password; it&rsquo;s what protects your Nostr identity, and it
                  cannot be changed or revoked.{' '}
                  {saved
                    ? 'Your account was created here, so your key is saved in this browser and not with OnlyBoosts.'
                    : 'Your key is currently held in this browser tab and not with OnlyBoosts, so you will need to paste it again each visit.'}
                </p>
                <p className="text-sm text-[var(--ink,#0f2733)] leading-relaxed">
                  The more secure and convenient best practice is to use a signer app to store your secret key,
                  and they can be used for other Nostr apps. Your account stays the same: your boosts, follows and
                  favorites are all tied to the key, not to your login method.
                </p>
                <Steps
                  items={saved ? [
                    phone ? 'Get a signer app for this phone.' : 'Add a signer extension to this browser.',
                    'Copy your key from the account menu under your name, and import it into the signer.',
                    phone
                      ? 'Sign out here, which removes the key from this browser, then log in with Nostr Connect. The signer app approves it.'
                      : 'Sign out here, which removes the key from this browser, then log in with the browser extension.',
                  ] : [
                    phone ? 'Get a signer app for this phone.' : 'Add a signer extension to this browser.',
                    'Add your existing key to it: each one has an option to import a key (nsec).',
                    phone
                      ? 'Sign out here, then log in with Nostr Connect. The signer app approves it.'
                      : 'Sign out here, then log in with the browser extension.',
                  ]}
                />
                <StoreList apps={signersFor(platform)} />
                {!phone && (
                  <p className="text-xs text-[var(--muted,#5a7488)] leading-relaxed">
                    On a phone, the signer apps are Amber on Android and Clave on iPhone.
                  </p>
                )}
              </>
            ) : (
              <>
                {/* Reed's words, 2026-12-12. */}
                <p className="text-sm text-[var(--ink,#0f2733)] leading-relaxed">
                  The starter wallet built into OnlyBoosts is easy to set up but is not easy to use outside of
                  OnlyBoosts. A standalone Lightning wallet with Nostr Wallet Connect (NWC) is the recommended
                  good practice; it can be connected to other Nostr apps and is available for other Lightning
                  payments.
                </p>
                <Steps
                  items={[
                    'Get a wallet below.',
                    'In the wallet, create a Nostr Wallet Connect (NWC) connection and copy it.',
                    'Press Connect a standalone wallet and paste it. The starter wallet stops paying, and its sats move across in one step.',
                  ]}
                />
                <WalletGroups />
                <button
                  type="button"
                  onClick={() => { requestClose(); onConnectWallet() }}
                  className="w-full py-3 px-4 rounded-lg bg-[var(--brand-dd,#0a6fa8)] hover:bg-[var(--brand-ddd,#095e90)] text-white font-semibold transition-colors"
                >
                  Connect a standalone wallet
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </>
  )
}

function Steps({ items }) {
  return (
    <ol className="list-none m-0 p-0 space-y-2">
      {items.map((line, i) => (
        <li key={line} className="flex items-start gap-2.5 text-sm text-[var(--ink,#0f2733)] leading-snug">
          <span className="shrink-0 w-5 h-5 rounded-full bg-[var(--brand-tint,rgba(0,175,240,0.12))] text-[var(--brand-dd,#0a6fa8)] text-[11px] font-bold flex items-center justify-center mt-px">{i + 1}</span>
          <span>{line}</span>
        </li>
      ))}
    </ol>
  )
}

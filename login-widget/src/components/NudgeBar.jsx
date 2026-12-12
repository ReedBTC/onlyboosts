/**
 * The nudge bar (lib/nudges.js has the rules): one quiet line under the
 * site's bar, on every page, for a member whose setup the onboarding would
 * have steered elsewhere. Not a warning: the page's own ground, a hairline,
 * the one accent on the button. "Show me how" opens the onboarding's own
 * advice for that case; "Not now" hides the line for a week.
 *
 * Mounted into a host placed right after #top-nav, so it sits in the page's
 * flow and scrolls away with it; the bar stays the only sticky thing.
 */
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { lockBodyScroll, unlockBodyScroll } from '../lib/scrollLock.js'
import { useModalTransition } from '../lib/useModalTransition.js'
import { detectPlatform, signersFor, WALLETS_EVERY_SPLIT, WALLETS_QUICK_START } from '../lib/nostrApps.js'
import { NUDGE_SNOOZE_DAYS } from '../lib/nudges.js'
import { StoreList } from './AppRows.jsx'

const LINES = {
  signer: 'You logged in by pasting your secret key. A signer app keeps the key out of websites, and you never paste it again.',
  wallet: 'You are boosting from the starter wallet, which is made for getting started. A standalone wallet works in every app you use.',
}

export default function NudgeBar({ kind, onSnooze, onConnectWallet }) {
  const [howOpen, setHowOpen] = useState(false)
  if (!kind) return null
  return (
    <>
      <div className="border-b border-[var(--border,#cfe2ee)]" role="region" aria-label={kind === 'signer' ? 'Your secret key' : 'Your wallet'}>
        <div className="max-w-[1240px] mx-auto px-4 sm:px-6 py-2.5 flex items-start sm:items-center gap-3">
          <span className="shrink-0 mt-0.5 sm:mt-0 text-[var(--brand-dd,#0a6fa8)]" aria-hidden="true">
            {kind === 'signer' ? (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="8" cy="15" r="4" /><path d="M10.85 12.15 19 4M18 5l2 2M15 8l2 2" /></svg>
            ) : (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path fillRule="evenodd" d="M14.615 1.595a.75.75 0 0 1 .359.852L12.982 9.75h7.268a.75.75 0 0 1 .548 1.262l-10.5 11.25a.75.75 0 0 1-1.272-.71l1.992-7.302H3.75a.75.75 0 0 1-.548-1.262l10.5-11.25a.75.75 0 0 1 .913-.143Z" clipRule="evenodd" /></svg>
            )}
          </span>
          <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
            <p className="flex-1 min-w-0 m-0 text-sm text-[var(--ink,#0f2733)] leading-snug">{LINES[kind]}</p>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setHowOpen(true)}
                className="px-3 py-1.5 rounded-md bg-[var(--brand-dd,#0a6fa8)] hover:bg-[var(--brand-ddd,#095e90)] text-white text-xs font-semibold transition-colors"
              >
                Show me how
              </button>
              <button
                type="button"
                onClick={onSnooze}
                title={`Hide this for ${NUDGE_SNOOZE_DAYS} days`}
                className="px-2 py-1.5 rounded-md bg-transparent text-[var(--muted,#5a7488)] hover:text-[var(--ink,#0f2733)] text-xs font-medium transition-colors"
              >
                Not now
              </button>
            </div>
          </div>
        </div>
      </div>
      {howOpen && createPortal(
        <div className="lb-w">
          <HowModal kind={kind} onClose={() => setHowOpen(false)} onConnectWallet={onConnectWallet} />
        </div>,
        document.body,
      )}
    </>
  )
}

function HowModal({ kind, onClose, onConnectWallet }) {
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
                <p className="text-sm text-[var(--ink,#0f2733)] leading-relaxed">
                  Your secret key (nsec) is your whole account: anyone who has it can post and boost as
                  you, and it cannot be changed. Pasting it into a website hands it to that site for as long as
                  the page is open. OnlyBoosts never stores a pasted key, which is also why you paste it
                  again each visit.
                </p>
                <p className="text-sm text-[var(--ink,#0f2733)] leading-relaxed">
                  A signer app holds the key instead. Websites ask it to approve a login or a boost, and the
                  key itself never leaves it. Your account stays the same: your boosts, follows and favorites
                  are all tied to the key, not to how you log in.
                </p>
                <Steps
                  items={[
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
                <p className="text-sm text-[var(--ink,#0f2733)] leading-relaxed">
                  The starter wallet is built into OnlyBoosts to get you boosting quickly. It cannot pay a split
                  sent to a node address, and on the 40 most-boosted podcasts 58% of a boost&rsquo;s sats go to
                  splits like that (measured November 2026). A standalone wallet connects to OnlyBoosts and to
                  every other app that uses Nostr Wallet Connect (NWC).
                </p>
                <Steps
                  items={[
                    'Get a wallet below.',
                    'In the wallet, create a Nostr Wallet Connect (NWC) connection and copy it.',
                    'Press Connect a standalone wallet and paste it. The starter wallet stops paying, and its sats move across in one step.',
                  ]}
                />
                <p className="text-xs font-semibold text-[var(--ink,#0f2733)] pt-1 m-0">Pays Every Split</p>
                <StoreList apps={WALLETS_EVERY_SPLIT} />
                <p className="text-xs font-semibold text-[var(--ink,#0f2733)] pt-1 m-0">Quick to Start</p>
                <p className="text-xs text-[var(--muted,#5a7488)] leading-relaxed m-0">
                  These may not pay a split sent to a node address either, but they work in every app.
                </p>
                <StoreList apps={WALLETS_QUICK_START} />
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

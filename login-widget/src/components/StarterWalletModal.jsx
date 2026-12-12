/**
 * StarterWalletModal — the account menu's window onto the starter wallet:
 * manage it while it is the paying wallet, or move out what a retired one
 * still holds. The panel does the work (StarterWalletPanel.jsx); this is the
 * frame, matching WalletConnectModal's.
 *
 * No backdrop close: a stray tap must not drop an invoice someone is paying.
 */
import { useEffect } from 'react'
import * as wallet from '../lib/wallet.js'
import StarterWalletPanel from './StarterWalletPanel.jsx'
import { lockBodyScroll, unlockBodyScroll } from '../lib/scrollLock.js'
import { useModalTransition } from '../lib/useModalTransition.js'

export default function StarterWalletModal({ pubkey, purpose = 'manage', onClose, onConnectOwn }) {
  const { visible, requestClose } = useModalTransition(onClose)
  useEffect(() => {
    lockBodyScroll()
    return () => unlockBodyScroll()
  }, [])

  const status = wallet.getStatus()
  // A retired starter wallet moves its sats into whichever wallet now pays.
  const invoicer = purpose === 'move' ? wallet.receivingInvoicer() : null
  const destination = status.connected && status.kind !== 'spark' ? (status.alias || (status.kind === 'webln' ? 'your browser extension' : 'your wallet')) : ''

  return (
    <>
      <div
        className={`fixed inset-0 bg-[var(--scrim,rgba(11,58,82,0.55))] z-[78] transition-opacity duration-200 ${visible ? 'opacity-100' : 'opacity-0'}`}
        aria-hidden="true"
      />
      <div className="fixed inset-0 z-[79] flex items-start sm:items-center justify-center p-3 pt-16 sm:p-4" role="dialog" aria-label="Starter wallet">
        <div className={`bg-[var(--modal-bg,#f4fafd)] border border-[var(--modal-line,#b9d4e6)] rounded-lg w-full max-w-sm flex flex-col max-h-[calc(100dvh-4.75rem)] sm:max-h-[calc(100dvh-2rem)] shadow-[0_24px_60px_-12px_rgba(11,58,82,0.28),0_0_0_1px_rgba(11,58,82,0.06)] transition-[opacity,transform] duration-200 ${visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2'}`}>
          <div className="flex items-center justify-between px-4 sm:px-6 py-4 border-b border-[var(--modal-line,#b9d4e6)]">
            <h2 className="text-base font-semibold text-[var(--ink,#0f2733)] font-[family-name:var(--font-display,'Playfair_Display',Georgia,serif)]">
              {purpose === 'move' ? 'Move Your Starter Wallet’s Sats' : purpose === 'backup' ? 'Back Up Your Starter Wallet' : 'Starter Wallet'}
            </h2>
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
            {purpose === 'manage' && (
              <p className="text-xs text-[var(--muted,#5a7488)] leading-relaxed">
                The starter wallet built into OnlyBoosts is easy to set up but is not easy to use outside of
                OnlyBoosts, and it will not pay keysend splits. A standalone Lightning wallet with Nostr Wallet
                Connect (NWC) can be connected to other Nostr apps and is available for other Lightning payments.
              </p>
            )}
            <StarterWalletPanel pubkey={pubkey} purpose={purpose} invoicer={invoicer} destinationLabel={destination} onDiscarded={() => setTimeout(requestClose, 1800)} />
            {purpose === 'manage' && onConnectOwn && (
              <div className="pt-4 border-t border-[var(--modal-line,#b9d4e6)] space-y-2">
                <p className="text-xs font-semibold text-[var(--ink,#0f2733)]">Switch to a Standalone Wallet</p>
                <p className="text-xs text-[var(--muted,#5a7488)] leading-relaxed">
                  Connect it and the starter wallet stops paying; you can then move its sats across in one step.
                </p>
                <button
                  type="button"
                  onClick={() => { requestClose(); onConnectOwn() }}
                  className="w-full py-2.5 px-4 rounded-lg bg-[var(--modal-inset,#e6f1f9)] hover:bg-[var(--brand-tint,rgba(0,175,240,0.12))] text-[var(--brand-dd,#0a6fa8)] text-sm font-semibold transition-colors border border-[var(--brand,#00aff0)]"
                >
                  Connect a standalone wallet
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  )
}

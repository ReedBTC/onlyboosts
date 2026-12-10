import { useEffect, useRef } from 'react'
import { lockBodyScroll, unlockBodyScroll } from '../lib/scrollLock.js'

/**
 * "Zap 1,000 sats?" — the widget's own confirmation before a payment the page
 * asked for through `window.LBLogin.payInvoiceVerified` (the zap button; Reed,
 * 2026-12-10: ask every time). Boosts never come here: the boost modal is the
 * widget's own and its Boost press is the confirmation.
 *
 * The amount is read from the invoice by the caller of this component, never
 * taken from the page. The name beside it is the page's words and says so
 * only as a label.
 *
 * Focus starts on Cancel, so an Enter meant for something else pays nothing;
 * Escape and the backdrop cancel. Stacked above the site's zap window
 * (z-index 300 in boost-actions.css).
 */
export default function PayConfirmModal({ sats, label, onConfirm, onCancel }) {
  const cancelRef = useRef(null)
  useEffect(() => {
    lockBodyScroll()
    cancelRef.current?.focus()
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onCancel?.()
    }
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      unlockBodyScroll()
    }
  }, [onCancel])
  const amount = Number(sats).toLocaleString('en-US')
  return (
    <>
      <div className="fixed inset-0 bg-[var(--scrim,rgba(11,58,82,0.55))] z-[500]" aria-hidden="true" onClick={() => onCancel?.()} />
      <div className="fixed inset-0 z-[501] flex items-center justify-center p-4 pointer-events-none" role="dialog" aria-modal="true" aria-label={`Zap ${amount} sats`}>
        <div className="pointer-events-auto bg-[var(--modal-bg,#f4fafd)] border border-[var(--modal-line,#b9d4e6)] rounded-lg w-full max-w-sm p-5 space-y-4 shadow-[0_24px_60px_-12px_rgba(11,58,82,0.28)]">
          <div className="space-y-1">
            <p className="text-base font-semibold text-[var(--ink,#0f2733)]">Zap {amount} sats?</p>
            {label ? <p className="text-sm text-[var(--muted,#5a7488)] break-words">To {label}</p> : null}
            <p className="text-xs text-[var(--muted,#5a7488)]">Paid from your connected wallet.</p>
          </div>
          <div className="flex gap-2">
            <button
              ref={cancelRef}
              type="button"
              onClick={() => onCancel?.()}
              className="flex-1 py-2.5 rounded-lg border border-[var(--modal-line,#b9d4e6)] text-sm text-[var(--ink,#0f2733)] hover:bg-[var(--modal-inset,#e6f1f9)] transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => onConfirm?.()}
              className="flex-1 py-2.5 rounded-lg bg-[var(--brand-dd,#0a6fa8)] hover:bg-[var(--brand-ddd,#095e90)] text-sm font-medium text-white transition-colors"
            >
              Zap {amount} sats
            </button>
          </div>
        </div>
      </div>
    </>
  )
}

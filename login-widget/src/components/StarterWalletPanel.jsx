/**
 * StarterWalletPanel — the starter wallet's balance, adding sats, moving them
 * out, and the 12 words. One panel in three places: the onboarding's wallet
 * step, the account menu's Starter Wallet window, and the move screen after a
 * wallet of the member's own is connected. docs/onboarding.md is the
 * authority; lib/starterWallet.js holds the money rules.
 *
 * `purpose`:
 *   'manage'  the active starter wallet: balance, add sats, move out, backup.
 *   'fund'    the onboarding's short form: balance, add sats, backup.
 *   'move'    a retired one: balance and move out only.
 *   'backup'  the account menu's "Back up starter wallet": balance, backup.
 *
 * Render helpers are called as functions, never used as components, so an
 * input keeps its focus across renders (the reason LoginScreen gives).
 */
import { useEffect, useRef, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import * as starter from '../lib/starterWallet.js'
import ReportLink from './ReportLink.jsx'

const inputClass = 'w-full px-3 py-2.5 rounded-lg bg-[var(--modal-field,#ffffff)] border border-[var(--modal-line,#b9d4e6)] text-[var(--ink,#0f2733)] placeholder-[var(--muted,#5a7488)] focus:outline-none focus:border-[var(--brand,#00aff0)] focus:ring-2 focus:ring-[var(--brand-ring,rgba(0,175,240,0.32))] text-sm'
const primaryClass = 'w-full py-2.5 px-4 rounded-lg bg-[var(--brand-dd,#0a6fa8)] hover:bg-[var(--brand-ddd,#095e90)] disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-semibold transition-colors'
const secondaryClass = 'w-full py-2.5 px-4 rounded-lg bg-[var(--modal-inset,#e6f1f9)] hover:bg-[var(--brand-tint,rgba(0,175,240,0.12))] text-[var(--brand-dd,#0a6fa8)] text-sm font-semibold transition-colors border border-[var(--brand,#00aff0)] disabled:opacity-40 disabled:cursor-not-allowed'
const ghostClass = 'py-2 px-3 rounded-lg bg-transparent border border-[var(--modal-line,#b9d4e6)] text-[var(--ink,#0f2733)] text-xs font-medium hover:bg-[var(--modal-inset,#e6f1f9)] transition-colors disabled:opacity-40'
const labelClass = 'text-xs font-semibold text-[var(--ink,#0f2733)]'
const noteClass = 'text-xs text-[var(--muted,#5a7488)] leading-relaxed'

const fmtSats = (n) => (Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '…')

export default function StarterWalletPanel({ pubkey, purpose = 'manage', destinationLabel = '', invoicer = null, onMoved, onDiscarded }) {
  const [st, setSt] = useState(() => starter.getStatus())
  const [openError, setOpenError] = useState('')
  const [amount, setAmount] = useState('')
  const [receive, setReceive] = useState(null)          // { invoice, id }
  const [received, setReceived] = useState(false)
  const [receiveBusy, setReceiveBusy] = useState(false)
  const [receiveError, setReceiveError] = useState('')
  const [copied, setCopied] = useState(false)
  const [dest, setDest] = useState('')
  const [moveBusy, setMoveBusy] = useState(false)
  const [moveError, setMoveError] = useState('')
  const [moveResult, setMoveResult] = useState(null)    // { sentSats, feeSats, leftover }
  const [words, setWords] = useState('')
  const [wordsError, setWordsError] = useState('')
  const [discarded, setDiscarded] = useState(false)
  const pollRef = useRef(null)

  useEffect(() => starter.onChange(setSt), [])

  // Open the wallet on mount (it may already be open). Opening is what reads
  // the balance; a wallet that cannot open says why, here.
  useEffect(() => {
    let live = true
    starter.openForMove(pubkey).catch((e) => { if (live) setOpenError(e?.message || 'The starter wallet did not open. Check your connection and try again.') })
    return () => { live = false }
  }, [pubkey])

  // While an invoice is on screen, ask whether it was paid.
  useEffect(() => {
    if (!receive?.id || received) return undefined
    let tries = 0
    pollRef.current = setInterval(async () => {
      tries++
      if ((await starter.receiveStatus(receive.id)) === 'paid') { setReceived(true); clearInterval(pollRef.current) }
      if (tries > 300) clearInterval(pollRef.current)
    }, 2000)
    return () => clearInterval(pollRef.current)
  }, [receive?.id, received])

  async function getInvoice() {
    setReceiveError('')
    setReceiveBusy(true)
    try {
      const r = await starter.receiveInvoice(amount)
      setReceive({ ...r, amount: Math.floor(Number(amount)) })
      setReceived(false)
    } catch (e) {
      setReceiveError(e?.message || 'The wallet did not return an invoice. Try again.')
    } finally {
      setReceiveBusy(false)
    }
  }

  async function copyInvoice() {
    try { await navigator.clipboard.writeText(receive.invoice); setCopied(true); setTimeout(() => setCopied(false), 1500) } catch {}
  }

  async function runMove(kind) {
    setMoveError('')
    setMoveResult(null)
    setMoveBusy(true)
    try {
      let res
      if (kind === 'connected') {
        res = await starter.moveAll(invoicer)
      } else {
        const v = dest.trim().replace(/^lightning:/i, '')
        if (/^ln(bc|tb|bcrt)/i.test(v)) {
          await starter.payPastedInvoice(v)
          res = { sentSats: null, feeSats: null, leftover: null }
        } else if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) {
          res = await starter.moveAll(starter.lnAddressInvoicer(v))
        } else {
          throw new Error('Paste a Lightning address (name@domain) or an invoice (lnbc…).')
        }
      }
      setMoveResult(res)
      await starter.recordLeftover(pubkey)
      onMoved?.(res)
    } catch (e) {
      setMoveError(e?.message || 'The move did not go through.')
    } finally {
      setMoveBusy(false)
    }
  }

  const balanceLine = () => (
    <div className="flex items-baseline justify-between gap-3">
      <span className={labelClass}>Balance</span>
      <span className="text-sm font-semibold text-[var(--ink,#0f2733)]">
        {st.open ? `${fmtSats(st.balance)} sats` : (openError ? 'Not open' : 'Opening…')}
      </span>
    </div>
  )

  const nudge = () => starter.shouldNudge(st.balance) && purpose !== 'move' && (
    <p className="text-xs text-[var(--ink,#0f2733)] leading-relaxed rounded-lg border border-[var(--brand,#00aff0)] bg-[var(--brand-tint,rgba(0,175,240,0.12))] px-3 py-2">
      <strong className="font-semibold">Time to move these sats.</strong>{' '}
      A starter wallet is for getting going; a balance this size belongs in a standalone wallet.
    </p>
  )

  const addSection = () => (
    <div className="space-y-2">
      <p className={labelClass}>Add Sats</p>
      {!receive ? (
        <div className="flex gap-2">
          <input
            type="number"
            inputMode="numeric"
            min="1"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="Amount in sats"
            aria-label="Amount in sats"
            className={inputClass}
          />
          <button type="button" onClick={getInvoice} disabled={receiveBusy || !st.open || !(Number(amount) > 0)} className={`${ghostClass} shrink-0 px-4`}>
            {receiveBusy ? 'One moment…' : 'Get invoice'}
          </button>
        </div>
      ) : received ? (
        // Paid: the invoice gives way to a check you cannot miss (Reed,
        // 2026-11-29: a small green line under a QR still on screen was not
        // enough to tell it had arrived).
        <div className="flex flex-col items-center gap-2 rounded-lg border border-[var(--ok,#0b7a4b)] bg-[var(--modal-field,#ffffff)] px-3 py-5 text-center" role="status">
          <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="text-[var(--ok,#0b7a4b)]">
            <circle cx="12" cy="12" r="10" /><path d="M7.5 12.5l3 3 6-6.5" />
          </svg>
          <p className="text-sm font-semibold text-[var(--ok,#0b7a4b)]">Received {fmtSats(receive.amount)} sats</p>
          <button type="button" onClick={() => { setReceive(null); setReceived(false); setAmount('') }} className={ghostClass}>Add more</button>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-col items-center gap-2 rounded-lg border border-[var(--modal-line,#b9d4e6)] bg-[var(--modal-field,#ffffff)] p-3">
            <div className="bg-white p-2 rounded"><QRCodeSVG value={receive.invoice} size={168} level="M" /></div>
            <p className="font-mono text-[10px] text-[var(--muted,#5a7488)] break-all select-all leading-snug">{receive.invoice}</p>
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={copyInvoice} className={`${ghostClass} flex-1`}>{copied ? 'Copied' : 'Copy invoice'}</button>
            <button type="button" onClick={() => { setReceive(null); setReceived(false) }} className={ghostClass}>New amount</button>
          </div>
          <p className={noteClass}>Pay it from any Lightning wallet. Waiting for the payment…</p>
        </div>
      )}
      {receiveError && <p className="text-xs text-[var(--danger,#b3261e)]" role="alert">{receiveError}<ReportLink message={receiveError} where="Starter wallet: receive" /></p>}
    </div>
  )

  const moveSection = () => (
    <div className="space-y-2">
      <p className={labelClass}>Move Sats Out</p>
      {invoicer && (
        <button type="button" onClick={() => runMove('connected')} disabled={moveBusy || !st.open || !(st.balance > 0)} className={primaryClass}>
          {moveBusy ? 'Moving…' : `Move everything to ${destinationLabel || 'your wallet'}`}
        </button>
      )}
      <p className={noteClass}>
        {invoicer ? 'Or send everything to a Lightning address, or pay an invoice:' : 'Send everything to a Lightning address, or pay an invoice:'}
      </p>
      <div className="flex gap-2">
        <input
          type="text"
          value={dest}
          onChange={(e) => setDest(e.target.value)}
          placeholder="name@domain or lnbc…"
          aria-label="Lightning address or invoice"
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          className={`${inputClass} font-mono text-xs`}
        />
        <button type="button" onClick={() => runMove('pasted')} disabled={moveBusy || !st.open || !dest.trim()} className={`${ghostClass} shrink-0 px-4`}>
          {moveBusy ? '…' : 'Send'}
        </button>
      </div>
      {moveResult && (
        <p className="text-xs text-[var(--ok,#0b7a4b)]">
          {moveResult.sentSats != null
            ? `Moved ${fmtSats(moveResult.sentSats)} sats (fee ${fmtSats(moveResult.feeSats)}).${moveResult.leftover > 0 ? ` ${fmtSats(moveResult.leftover)} sats stay behind, too few to cover another fee.` : ''}`
            : 'Paid.'}
        </p>
      )}
      {moveError && <p className="text-xs text-[var(--danger,#b3261e)]" role="alert">{moveError}<ReportLink message={moveError} where="Starter wallet: move" /></p>}
      {/* Reed, 2026-11-29: three sats no fee can move are stuck for good, so
          leaving them is a choice the panel offers. They stay in the wallet,
          which stays saved on Nostr; only the leftover line goes. */}
      {purpose === 'move' && st.open && (starter.tooSmallToMove(st.balance) || /would not cover the network fee/.test(moveError)) && (
        <div className="rounded-lg border border-[var(--modal-line,#b9d4e6)] px-3 py-2.5 space-y-2">
          <p className="text-xs text-[var(--ink,#0f2733)] leading-relaxed">
            {fmtSats(st.balance)} sats is less than the fee to move it.
          </p>
          <button type="button" onClick={() => { starter.discardLeftover(pubkey); setDiscarded(true); onDiscarded?.() }} className={ghostClass}>
            Leave these {fmtSats(st.balance)} sats behind
          </button>
        </div>
      )}
      <p className={noteClass}>Each payment from the starter wallet costs about 0.25% plus a few sats to route it.</p>
    </div>
  )

  // ⚠️ THE BACKUP IS SHOWN WHERE THE WALLET IS MADE AND IN THE ACCOUNT MENU
  // (Reed, 2026-11-29: he made one, looked for a backup step, and found the
  // words only at the bottom of "Add or move sats"). It is already saved on
  // Nostr; the words are the copy that does not depend on Nostr.
  const backupSection = () => (
    <div className="space-y-2">
      <p className={labelClass}>Back Up Your Starter Wallet</p>
      <p className={noteClass}>
        It is saved, encrypted, to your Nostr account, so logging in on another device brings it back.
        For a copy that does not depend on Nostr, write down its 12 words; they also open this wallet,
        with its balance, in Primal or Blitz.
      </p>
      {!words ? (
        <>
          <button type="button" onClick={async () => { setWordsError(''); try { setWords(await starter.revealWords()) } catch (e) { setWordsError(e?.message || 'The words could not be shown. Try again.') } }} disabled={!st.open} className={ghostClass}>
            Show the 12 words
          </button>
          {wordsError && <p className="text-xs text-[var(--danger,#b3261e)]" role="alert">{wordsError}<ReportLink message={wordsError} where="Starter wallet: recovery words" /></p>}
        </>
      ) : (
        <>
          <p className="text-xs text-[var(--warn,#b45309)]">Anyone who sees these words can spend this wallet.</p>
          <ol className="list-none m-0 p-0 grid grid-cols-3 gap-1.5 font-mono text-xs text-[var(--ink,#0f2733)]">
            {words.split(' ').map((w, i) => (
              <li key={i} className="rounded border border-[var(--modal-line,#b9d4e6)] bg-[var(--modal-field,#ffffff)] px-2 py-1"><span className="text-[var(--muted,#5a7488)]">{i + 1}.</span> {w}</li>
            ))}
          </ol>
          <button type="button" onClick={() => setWords('')} className={ghostClass}>Hide</button>
        </>
      )}
    </div>
  )

  if (discarded) {
    return (
      <p className="text-sm text-[var(--ink,#0f2733)] leading-relaxed" role="status">
        Left behind. The starter wallet keeps them, saved on Nostr, and your account menu no longer counts them.
      </p>
    )
  }

  return (
    <div className="space-y-4">
      {balanceLine()}
      {openError && <p className="text-xs text-[var(--danger,#b3261e)]" role="alert">{openError}<ReportLink message={openError} where="Starter wallet: open" /></p>}
      {nudge()}
      {(purpose === 'manage' || purpose === 'fund') && addSection()}
      {(purpose === 'manage' || purpose === 'move') && (
        <div className={purpose === 'manage' ? 'pt-4 border-t border-[var(--modal-line,#b9d4e6)]' : ''}>{moveSection()}</div>
      )}
      {purpose === 'backup' && backupSection()}
      {(purpose === 'manage' || purpose === 'fund') && <div className="pt-4 border-t border-[var(--modal-line,#b9d4e6)]">{backupSection()}</div>}
    </div>
  )
}

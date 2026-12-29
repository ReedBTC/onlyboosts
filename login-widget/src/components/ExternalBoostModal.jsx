/**
 * ExternalBoostModal — boost another podcast's episode (Podcasting 2.0 V4V).
 *
 * DELIBERATELY SEPARATE from EpisodeBoostModal / MultiLegBoostForm (the LB
 * boost path, untouched). This runs the external orchestrator (lib/
 * externalBoost.js): pays the episode's value-block recipients via LNURL
 * (lnaddress) and keysend (node), publishes NO kind 30078, and posts a kind-1
 * note tagged to the external show's guid + episode URL. Nothing here touches
 * LB stats/bots.
 *
 * ⚠️ WHAT IS DECLARED IN THE FORM AND WHAT WAITS FOR SETTLEMENT ARE DIFFERENT
 * THINGS, and the distinction is the whole design of this file. The INTENT —
 * whether a note is posted at all, and whose identity signs it — is declared
 * in the form, because it is a choice about the donor rather than about the
 * outcome, and asking for it on the done screen charges the friction to the
 * newcomer this flow exists for. The FIGURES are recomputed at the moment of
 * publishing, because a note reports what settled and no earlier moment knows
 * that (see `handleShare` and D14 in boost-login.md).
 *
 * ⚠️ ANONYMOUS AND PRIVATE ARE DIFFERENT ANSWERS TO DIFFERENT QUESTIONS, and
 * conflating them is what this file used to do. **Anonymous** is about WHOSE
 * name is on the boost: not your Nostr account, and optionally a name you type
 * instead. **Private** is about whether a note exists at all. So an anonymous
 * boost is still published, by OnlyBoosts, with no npub attached — which is the
 * whole point, because it means an anonymous booster still counts in the feeds
 * and the totals.
 *
 * The outcomes, all falling out of two controls:
 *
 *   as yourself, note on    the donor's own npub signs it, on their press
 *   anon + name, note on    OnlyBoosts signs it, the name is a line of prose
 *   anon, no name, note on  OnlyBoosts signs it with no name at all
 *   note off                nothing is published from any key
 *
 * Signed out there is no "as yourself", so the first row simply does not
 * arise; everything else is identical.
 *
 * Progress UI is self-contained (not the LB BoostProgressView) so the external
 * leg shape / skipped legs / keysend-uncertain retry rules stay independent.
 */

import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { lockBodyScroll, unlockBodyScroll } from '../lib/scrollLock.js'
import { useModalTransition } from '../lib/useModalTransition.js'
import { isSafeUrl } from '../lib/utils.js'
import * as wallet from '../lib/wallet.js'
import { payExternalBoost, distributeSats, minBoostSats, STATUS, confirmLegSettled, legIsCheckable, requestLegInvoice, newBoostUuid } from '../lib/externalBoost.js'
import { QRCodeSVG } from 'qrcode.react'
import { buildExternalNoteTemplate, buildDonationNoteTemplate, resolveNoteFigure, sanitizeSenderName, MAX_MESSAGE_BYTES, utf8Bytes, MAX_SENDER_NAME_CHARS } from '../lib/externalBoostagram.js'
import { withGif } from '../lib/gif.js'
import GifPicker from './GifPicker.jsx'
import VoiceRecorder from './VoiceRecorder.jsx'
import { voiceAllowed, withVoice, voiceClipHash, voiceFilename, VOICE_PLACEHOLDER } from '../lib/voiceMessage.js'
import { uploadBlob } from '../lib/blossom.js'
import { signKindOneShareWithUser, publishSignedKindOne, fetchLnurlMeta, SITE_URL } from '../lib/boostagram.js'
import { signKindOneWithSite } from '../lib/siteSign.js'
import { mintSummaryReceipt, publishReceipt } from '../lib/summaryReceipt.js'
import { ingestBoostNote } from '../lib/siteIngest.js'
import { setBoostModalProgressVisible } from '../lib/boostModalSignal.js'
import { fireConfetti } from '../lib/confetti.js'
import { DEFAULT_BOOST_AMOUNTS, BOOST_AMOUNTS_EVENT, cleanBoostAmounts, loadBoostAmounts, storeBoostAmounts, addBoostAmount, removeBoostAmount } from '../../../assets/js/boost-amounts.js'
import ConfirmLeaveOverlay from './ConfirmLeaveOverlay.jsx'
import LoginButton from './LoginButton.jsx'
import MentionAutocomplete from './MentionAutocomplete.jsx'
import { createMentionMap, insertMention, mentionedPubkeys, emoticonAt } from '../../../assets/js/mention-search.js'
import ReportLink from './ReportLink.jsx'
import { isSyntheticGuid } from '../../../assets/js/show-link.js'
import { rememberedWalletMessage } from '../lib/walletMessages.js'

// ⚠️ WHAT A BOOST IS "FROM" WHEN NOBODY TYPED ANYTHING. It fills the
// boostagram's `sender_name` only — the field a podcaster's Helipad prints —
// and never the note, whose author is already the OnlyBoosts bot, where a
// "From onlyboosts.social user" line would be the account restating itself.
//
// It names the site rather than a person, so it takes nothing away from an
// anonymous boost; what it buys is that the boost presents as one consistent
// thing instead of blank in one aggregator and "Unknown" in the next.
const DEFAULT_SENDER_NAME = 'onlyboosts.social user'

// ⚠️ THE AMOUNT SHIPS EMPTY, DELIBERATELY. It was prefilled at 1000, which is a
// number nobody chose and which a donor in a hurry sends by accident. The
// presets are the fast path instead; the field stays free text, so any amount
// is still one tap away.
//
// THE PRESETS ARE THE MEMBER'S OWN since 2026-12-12 (Reed: "users should be
// able to set their own"), from the small Edit beside "Amount (sats)", and
// follow the account (assets/js/boost-amounts.js, account-settings.js). A
// signed-out visitor, or a member who never set any, gets
// DEFAULT_BOOST_AMOUNTS: the four this row always had, and 100 and 333. A preset
// still only fills the field.
const safeStorage = () => { try { return typeof localStorage !== 'undefined' ? localStorage : null } catch { return null } }

const MIN_SATS = 21
// ⚠️ `SITE_SIGN_MAX_SATS` IS THE SAME NUMBER AND IS MEANT TO BE. The signing
// oracle refuses an `amount` above its own cap, and the two were 5M and 100k
// until 2026-08-21, so a large signed-out or Anon boost paid fine and then
// could not be posted. Keeping them equal is what makes the advisory lines
// below dead code in practice; they are kept because the two constants live in
// files that cannot import each other, so nothing enforces the equality.
const MAX_SATS = 5_000_000
const WORKING = STATUS.PAYING
// How long an unconfirmed leg keeps being checked after the run ends, and how
// long a donor-pressed re-check runs for. Both are wall-clock budgets rather
// than attempt counts: what matters is how long Lightning is given to settle,
// not how many times we asked.
const WATCH_MS = 90_000
const RECHECK_MS = 30_000
// How long an invoice handed to ANOTHER wallet is watched for (see QrPanel).
// The donor is finding a second wallet, opening it and scanning, so this is
// minutes where the two above are seconds; after it the panel offers a manual
// look, which costs nothing. Only the recipient's verify URL is polled.
const QR_WATCH_MS = 600_000
const QR_POLL_MS = 5000

// A window's percentage as the feed states it: whole numbers plain, anything
// finer to one place.
function fmtPct(p) {
  const n = Math.max(0, Math.min(100, Number(p) || 0))
  return `${Number.isInteger(n) ? n : n.toFixed(1)}%`
}

function fmtSats(n) { return Number(n || 0).toLocaleString() }

/**
 * ⚠️ WAITING IS NOT THE SAME EVENT AS GIVING UP, AND THE OLD SCREEN SAID BOTH
 * AT ONCE. An unconfirmed leg arrived carrying "Don't re-send; it may already
 * be on its way" the instant the pay run ended, on a screen headed "Still
 * checking the rest — don't re-send them", in warning amber, and then held
 * that for up to ninety seconds without changing. Every word of it was true.
 * It still read as a fault, and it read as a *stuck* fault, because a screen
 * that cannot be hurried and never changes is indistinguishable from one that
 * has stopped working. Observed on a real boost, 2026-08-19: a leg to a slow
 * provider settled after about a minute, and the wait was the only part of the
 * boost that felt broken.
 *
 * So the two are separated. While the background watcher is running the donor
 * has NO decision to make — there is no Retry on an unconfirmed leg by design
 * — so the screen only reports that it is still working, and does it in copy
 * that CHANGES, which is the part that proves it is alive. The warning belongs
 * at the end of the watch, where a decision finally arrives, and that is where
 * it still is (see the give-up text the watcher writes).
 *
 * The stages escalate in patience, never in alarm. The one thing they must
 * keep carrying is that the sats may already be moving, since the double-pay
 * risk here is not a button — it is a donor who closes this modal and boosts
 * the episode again.
 */
/**
 * ⚠️ THE LONGEST WAIT IS BEFORE THE WATCHER EVER STARTS, and CHECK_STAGES did
 * not cover it. Measured on a real boost, 2026-08-19, four legs through one
 * WebLN extension:
 *
 *   greyturkey26@primal.net   invoice 1.9s   pay  2.3s
 *   chadf@getalby.com         invoice 0.6s   pay 45.5s   → uncertain, settled later
 *   reed@getalby.com          invoice 0.8s   pay  0.4s
 *
 * So the donor sat in front of a spinner and one unchanging line for
 * three-quarters of a minute, and the escalating copy only began once the run
 * ended. **The hang is inside the wallet's own `sendPayment`** — same
 * extension, same session, two sibling legs answering in seconds — so nothing
 * here can hurry it, shorten it, or see progress inside it. What it can do is
 * say how long it has been going, which is the whole of CHECK_STAGES' argument
 * arriving one state earlier.
 *
 * ⚠️ The first stage is deliberately SILENT. A normal leg pays in one to four
 * seconds, and a reassurance that flashes up and vanishes is noise that makes
 * a fast boost look eventful. The line appears only once the wait is long
 * enough to be worth explaining.
 *
 * The ceiling these run under is the wallet adapter's, not this file's: 90s for
 * WebLN, ~60s for NWC's SDK. **Do not shorten either to make this tidier** —
 * the leg above took 45.5 seconds and then paid, and a tighter bound would have
 * turned a successful payment into an UNCERTAIN one.
 */
const PAY_STAGES = [
  { at: 0, text: null },
  { at: 12, text: (name) => `Still waiting on your wallet for ${name}. That happens when a route is slow.` },
  { at: 30, text: (name) => `Still trying to reach ${name}. Nothing has failed; some destinations take longer than others.` },
  { at: 60, text: (name) => `Still going. If ${name} doesn\u2019t answer shortly we\u2019ll move on and tell you exactly where it stands.` },
]
function payStageText(seconds, name) {
  let fn = null
  for (const stage of PAY_STAGES) {
    if (seconds >= stage.at) fn = stage.text
  }
  return typeof fn === 'function' ? fn(name || 'this recipient') : null
}

const CHECK_STAGES = [
  { at: 0,  text: 'Waiting for their wallet to confirm this one.' },
  { at: 15, text: 'Still waiting. Some wallets take a minute to confirm, and nothing has failed.' },
  { at: 35, text: 'Still working on it. Hang tight — the sats may already be on their way.' },
  { at: 60, text: 'Still going. We\u2019ll stop checking shortly and tell you exactly where it stands.' },
]
function checkStageText(seconds) {
  let text = CHECK_STAGES[0].text
  for (const stage of CHECK_STAGES) {
    if (seconds >= stage.at) text = stage.text
  }
  return text
}

/**
 * ⚠️ TWO DIFFERENT AFFORDANCES, AND THE SPLIT BETWEEN THEM IS THE DOUBLE-PAY
 * GUARD. They used to be one "Retry" button and that is what paid a recipient
 * twice on 2026-08-19.
 *
 * A FAILED leg is one we know did not pay: it fell over before an invoice was
 * ever handed to the wallet, or the wallet cleanly declined it. Re-paying is
 * safe, because nothing is in flight.
 *
 * An UNCERTAIN leg is one an invoice WAS handed over for and no settlement has
 * been observed. Nothing can prove that leg unpaid — LUD-21 has no negative
 * signal, see confirmInvoiceSettled — so **it is never re-paid from this UI**.
 * The only offer is to look again, which is free and cannot go wrong. If it
 * truly did not land, the donor boosts again from the top, which is one
 * deliberate act rather than a button that quietly risks their money.
 */
function canRepayLeg(recipient, leg) {
  // ⚠️ AND NOT ONCE AN INVOICE FOR IT HAS BEEN HANDED TO ANOTHER WALLET. That
  // invoice may be paid at any moment from a wallet this page cannot see, so a
  // Retry beside it is two payments for one split. The `qr` field is set by
  // handleQr and nothing ever clears it.
  //
  // ⚠️ NOR WHEN THE RECIPIENT CANNOT TAKE THE AMOUNT AT ALL (`unpayable`,
  // 2026-11-11; see externalBoost.js#sendableLimit). That answer comes off
  // metadata already in hand, so a Retry returned the same sentence in the
  // same tick and the button looked dead. This narrows the rule and never
  // widens it: FAILED is still the only status that can be re-paid.
  return leg?.status === STATUS.FAILED && !leg?.qr && !leg?.unpayable
}

/** An unconfirmed leg can be re-checked only when there is something to check
 *  against. Since 2026-09-04 that is the WALLET as well as LUD-21: an NWC
 *  wallet answers lookup_invoice by payment hash for every leg it was asked
 *  to pay, keysend included, so a keysend leg and an lnaddress leg whose
 *  provider returns no verify URL (Primal) are checkable there. A WebLN
 *  keysend still has nothing to ask. See externalBoost.js#legIsCheckable. */
function canCheckLeg(recipient, leg) {
  return leg?.status === STATUS.UNCERTAIN && legIsCheckable(leg)
}

/** What a check answered, applied to the leg. `failed` is the wallet's own
 *  explicit verdict that the sats never left (paymentLookup.js), which is the
 *  standing a clean decline has and so hands the row its Retry; it is the one
 *  path that moves an UNCERTAIN leg to FAILED, and it moves on evidence. */
function applyCheck(updateLeg, i, res) {
  if (res === 'settled') updateLeg(i, { status: STATUS.PAID, error: null })
  else if (res === 'failed') updateLeg(i, { status: STATUS.FAILED, error: 'Your wallet reports this payment failed.' })
  else updateLeg(i, { error: 'Still unconfirmed. Check your wallet before sending anything again; this may already have gone through.' })
}

/**
 * One failed split's invoice, for a wallet other than the connected one.
 *
 * Reed's ask, 2026-11-11: a split the connected wallet cannot pay is often
 * the wallet's fault and not the recipient's, and the donor has no way to
 * tell which. A second wallet answers that, and pays the split.
 *
 * ⚠️ ONLY EVER FOR A `FAILED` LEG, the one status that means the connected
 * wallet never sent anything. An UNCERTAIN leg may already be paid, and a
 * second invoice for it is the double payment of 2026-08-19 with a QR code
 * on it.
 *
 * The payment is SEEN through the recipient's verify URL and nothing else.
 * The connected wallet did not pay this invoice, so asking it (`lookup: null`
 * below) could only ever answer "not found".
 *
 * ⚠️ WHERE IT CANNOT BE SEEN, THE BOOSTER'S WORD COUNTS (Reed's call,
 * 2026-12-06, after paying a Primal split by QR and getting no tick: "an
 * honor system here for self-reporting once you've paid it is probably
 * fine"). This reverses the 2026-11-11 rule that there was no "I paid it"
 * button. A provider that publishes no verify URL (Primal) offers the button
 * beside the invoice; one that does offers it once its watch has ended
 * without seeing the payment, never while the watch can still turn the row
 * green on its own. The press (`onSelfReport`) makes the split PAID with
 * `viaQr` and `selfReported`: it counts in the note's figure like a split
 * the verify URL saw, it is still not evidence that the connected wallet was
 * alive for the splits it never answered for (`walletPaidSats`), and a boost
 * that holds one is "sent", never "delivered", the word for a boost every
 * split of which was seen to land.
 */
function QrPanel({ qr, sats, locked, onSettled, onSelfReport, reportLabel }) {
  const [copied, setCopied] = useState(false)
  const [round, setRound] = useState(0)
  const watchable = !!qr.paymentHash && /^https:\/\//i.test(qr.verifyUrl || '')
  // ⚠️ WATCHING FROM THE FIRST PAINT (the Coordinator's review, 2026-12-06).
  // Started false and set by the effect, a watchable panel painted "No
  // payment seen yet" and "I paid this invoice" for a frame before its watch
  // began, and the panel mounts after an async fetch, so that frame shows.
  const [watching, setWatching] = useState(watchable && !locked)
  const settledRef = useRef(onSettled)
  settledRef.current = onSettled
  useEffect(() => {
    // ⚠️ NOT ONCE THE NOTE IS GOING OUT. Its figure is fixed from that
    // moment, so a split settling afterwards would flip the row and the
    // header beside a note that says otherwise; the offer is withdrawn instead.
    if (!watchable || locked) return
    const ctrl = new AbortController()
    setWatching(true)
    confirmLegSettled({ paymentHash: qr.paymentHash, verifyUrl: qr.verifyUrl }, {
      deadlineMs: round === 0 ? QR_WATCH_MS : RECHECK_MS, intervalMs: QR_POLL_MS, signal: ctrl.signal, lookup: null,
    }).then((res) => {
      if (ctrl.signal.aborted) return
      setWatching(false)
      if (res === 'settled') settledRef.current?.()
    }).catch(() => { if (!ctrl.signal.aborted) setWatching(false) })
    return () => ctrl.abort()
  }, [watchable, locked, round, qr.paymentHash, qr.verifyUrl])

  async function copy() {
    try {
      await navigator.clipboard.writeText(qr.invoice)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { /* clipboard refused; the QR and the link are still there */ }
  }

  if (locked) {
    return (
      <p className="mt-2 ml-6 text-[10px] text-[var(--muted,#5a7488)] leading-snug">
        Your note is going out without this split, so this invoice is withdrawn. Don’t pay it now.
      </p>
    )
  }

  const btn = 'flex-1 py-2 px-3 rounded-lg bg-[var(--modal-field,#ffffff)] hover:bg-[var(--modal-inset,#e6f1f9)] text-[var(--ink,#0f2733)] text-xs text-center border border-[var(--modal-line,#b9d4e6)] transition-colors'
  return (
    <div className="mt-2 ml-6 rounded-lg border border-[var(--modal-line,#b9d4e6)] bg-[var(--modal-inset,#e6f1f9)] p-3 space-y-2">
      <p className="text-[11px] text-[var(--ink,#0f2733)] leading-snug">
        Scan this with another Lightning wallet to pay this split{sats != null ? ` (${fmtSats(sats)} sats)` : ''}.
        Retry is off for it now, so it can’t be paid twice.
      </p>
      <div className="flex justify-center">
        {/* Uppercased for the QR alone: bech32 is case-insensitive and an
            all-caps payload encodes in the denser alphanumeric mode. */}
        <div className="p-3 bg-white rounded-lg">
          <QRCodeSVG value={qr.invoice.toUpperCase()} size={184} />
        </div>
      </div>
      <div className="flex gap-2">
        <button type="button" onClick={copy} className={btn}>{copied ? 'Copied' : 'Copy invoice'}</button>
        <a href={`lightning:${qr.invoice}`} className={btn}>Open in a wallet</a>
      </div>
      {!watchable ? (
        <p className="text-[10px] text-[var(--muted,#5a7488)] leading-snug">
          This recipient’s provider doesn’t tell us when it’s paid. Once your other wallet
          shows it paid, press I paid this invoice.
        </p>
      ) : watching ? (
        <p className="text-[10px] text-[var(--muted,#5a7488)] leading-snug">
          Watching for the payment. Pay it before you post the note and it will count.
        </p>
      ) : (
        <div className="flex items-center gap-2">
          <p className="flex-1 text-[10px] text-[var(--muted,#5a7488)] leading-snug">
            No payment seen yet. If your other wallet shows it paid, press I paid this invoice.
          </p>
          <button type="button" onClick={() => setRound((n) => n + 1)}
            className="shrink-0 text-[11px] px-2 py-0.5 rounded-lg border border-[var(--modal-line,#b9d4e6)] bg-[var(--modal-field,#ffffff)] text-[var(--ink,#0f2733)] hover:border-[var(--brand,#00aff0)] transition-colors">
            Check for payment
          </button>
        </div>
      )}
      {/* Never while the watch runs: it turns the row green by itself. */}
      {!!onSelfReport && (!watchable || !watching) && (
        <button type="button" onClick={onSelfReport} className={`${btn} w-full font-medium`}>
          {reportLabel || 'I paid this invoice'}
        </button>
      )}
    </div>
  )
}

// One per-recipient row in the progress list.
function LegRow({ recipient, leg, onRepay, onCheck, checking, locked, onQr, qrBusy, retried, onQrSettled, onSelfReport, reportLabel, counted }) {
  const status = leg?.status || STATUS.PENDING
  const sats = leg?.sats
  const repayable = !!onRepay && canRepayLeg(recipient, leg)
  const checkable = !!onCheck && canCheckLeg(recipient, leg)
  // ⚠️ Suppressed while the watcher runs. The row's own message is the
  // give-up message, and showing it mid-watch is the confusion described on
  // CHECK_STAGES. The spinner and the label carry the row; the one escalating
  // line under the list carries the explanation, once, however many legs are
  // in flight.
  //
  // ⚠️ AN UNCONFIRMED SPLIT THAT COUNTS IS NOT A WARNING (Reed's call,
  // 2026-11-11, after a split his node had paid was shown in amber and
  // reported as unpaid in his note). The wallet did not answer in time, which
  // is not evidence the sats stayed home; every such split measured so far
  // had settled. So where the boost counts it (`counted`, the note rule's own
  // answer) the row is calm: a quiet tick, one fixed line, and the wallet's
  // words kept as the tooltip. Where nothing at all is confirmed the wallet
  // may simply be offline, and the row keeps its warning.
  const calm = status === STATUS.UNCERTAIN && !!counted && !checking
  const showError = !checking && !calm && (status === STATUS.FAILED || status === STATUS.UNCERTAIN) && !!leg?.error
  // ⚠️ THE OTHER-WALLET OFFER COMES AFTER A RETRY HAS FAILED, NOT BEFORE
  // (Reed's framing, 2026-11-11): Retry is the cheap fix and most declines
  // clear on it, so the heavier path stays out of the way until it has not.
  // A split that pays a node directly has no invoice anybody could scan, and
  // says so once rather than leaving the row with a Retry that keeps failing.
  //
  // ⚠️ AND ONLY WHERE THE CONNECTED WALLET DECLINED AN INVOICE IT WAS HANDED
  // (2026-11-11, the day the offer shipped). `noInvoice` marks a split that
  // failed before any invoice was issued: the recipient's provider refused,
  // or could not be reached. A second wallet asking that server gets the same
  // answer, so the button fetched, was refused, wrote the row's existing
  // sentence back and changed nothing on screen. Reed pressed it and saw
  // exactly that. The row says why there is no offer instead.
  const stuck = status === STATUS.FAILED && !leg?.qr && !!retried && !locked && !checking
  const invoiceable = recipient?.type === 'lnaddress'
  const canQr = stuck && !!onQr && invoiceable && !leg?.noInvoice
  const spinner = (
    <svg className="animate-spin w-3.5 h-3.5 text-[var(--brand-d,#068ace)]" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 0 1 8-8V0C5.373 0 0 5.373 0 12h4z" />
    </svg>
  )
  // ⚠️ A PENDING LEG HAD NO MARK AT ALL. The empty ring was a 1px border on a
  // near-white field, which is invisible — so a queued recipient rendered as a
  // name floating in space with a gap where the others have a tick. Filled and
  // ringed, it reads as "waiting its turn", which is what it is.
  let icon = <span className="inline-block w-3 h-3 rounded-full bg-[var(--modal-inset,#e6f1f9)] ring-1 ring-[var(--modal-line,#b9d4e6)]" aria-hidden="true" />
  if (status === STATUS.PAID) icon = <span className="text-[var(--ok,#0b7a4b)]" aria-hidden="true">✓</span>
  else if (status === STATUS.FAILED) icon = <span className="text-[var(--danger,#b3261e)]" aria-hidden="true">✕</span>
  else if (status === STATUS.UNCERTAIN) {
    icon = checking ? spinner
      : calm ? <span className="text-[var(--muted,#5a7488)]" aria-hidden="true">✓</span>
        : <span className="text-[var(--warn,#b45309)]" aria-hidden="true">!</span>
  }
  else if (status === WORKING) icon = spinner

  // One button slot. `locked` keeps it on screen but inert once the note has
  // been published, because a leg that changed afterwards could not be
  // reflected in an event that cannot be edited.
  let action = null
  if (checking) {
    // Orange, not amber: this is the working tone the sending phase uses, not
    // the warning tone a shortfall uses.
    action = <span className="shrink-0 text-[11px] px-2 py-0.5 text-[var(--brand-d,#068ace)]">Checking…</span>
  } else if (repayable || checkable) {
    action = (
      <button onClick={locked || qrBusy ? undefined : (repayable ? onRepay : onCheck)} disabled={locked || !!qrBusy}
        title={locked ? 'Your note is already published, so a change here couldn’t be reflected in it.' : undefined}
        className="shrink-0 text-[11px] px-2 py-0.5 rounded-lg border border-[var(--modal-line,#b9d4e6)] text-[var(--ink,#0f2733)] hover:border-[var(--brand,#00aff0)] hover:text-[var(--brand-dd,#0a6fa8)] disabled:opacity-40 disabled:hover:border-[var(--modal-line,#b9d4e6)] disabled:hover:text-[var(--muted,#5a7488)] disabled:cursor-not-allowed transition-colors">
        {repayable ? 'Retry' : 'Check again'}
      </button>
    )
  }

  // A leg that has not been reached yet is deliberately quieter than one that
  // has: the eye should land on what is happening now, not on the queue.
  const idle = status === STATUS.PENDING
  return (
    <li className="py-2.5 text-xs">
      <div className="flex items-center gap-2.5">
        <span className="w-4 flex justify-center shrink-0">{icon}</span>
        <span className={`flex-1 min-w-0 truncate ${idle ? 'text-[var(--muted,#5a7488)]' : 'text-[var(--ink,#0f2733)] font-medium'}`}>
          {/* A split of the song playing when Boost was pressed, rather than
              of the show (value-block.js#combineTimeSplit). */}
          {recipient?.group === 'track' ? '♪ ' : ''}{recipient?.name || recipient?.address || 'Recipient'}
        </span>
        {sats != null && (
          <span className={`shrink-0 tabular-nums ${status === STATUS.PAID ? 'text-[var(--ink,#0f2733)] font-semibold' : 'text-[var(--muted,#5a7488)]'}`}>
            {fmtSats(sats)} sats
          </span>
        )}
        {action}
      </div>
      {/* The wallet's own reason, shown rather than hidden: it is the only
          account of why a leg didn't land, and on a leg with no button
          it is the entire response the row has to give. */}
      {showError && (
        <p className={`mt-1 ml-6 text-[11px] leading-snug ${status === STATUS.UNCERTAIN ? 'text-[var(--warn,#b45309)]' : 'text-[var(--danger,#b3261e)]'}`}>
          {leg.error}
        </p>
      )}
      {calm && (
        <p className="mt-1 ml-6 text-[11px] leading-snug text-[var(--muted,#5a7488)]" title={leg?.error || undefined}>
          Sent. Your wallet has not confirmed this one yet; it still counts toward your boost.
        </p>
      )}
      {status === STATUS.PAID && !!leg?.selfReported && (
        <p className="mt-1 ml-6 text-[11px] leading-snug text-[var(--muted,#5a7488)]">
          You marked this paid from another wallet.
        </p>
      )}
      {canQr && (
        <button type="button" onClick={qrBusy ? undefined : onQr} disabled={!!qrBusy}
          className="mt-1.5 ml-6 text-[11px] px-2 py-0.5 rounded-lg border border-[var(--modal-line,#b9d4e6)] text-[var(--ink,#0f2733)] hover:border-[var(--brand,#00aff0)] hover:text-[var(--brand-dd,#0a6fa8)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
          {qrBusy ? 'Getting an invoice…' : 'Pay this split from another wallet'}
        </button>
      )}
      {/* ⚠️ A FAILED INVOICE REQUEST GETS ITS OWN LINE, NEVER THE ROW'S
          (`qrError`, not `error`). Written over the row's sentence, a request
          that failed for the reason already printed left the screen exactly
          as it was. */}
      {canQr && !qrBusy && !!leg?.qrError && (
        <p className="mt-1 ml-6 text-[11px] leading-snug text-[var(--danger,#b3261e)]" role="status">
          Couldn’t get an invoice for another wallet. {leg.qrError}
        </p>
      )}
      {stuck && !canQr && !!onQr && !invoiceable && (
        <p className="mt-1 ml-6 text-[10px] text-[var(--muted,#5a7488)] leading-snug">
          This split pays a Lightning node directly, so there is no invoice another wallet could pay.
        </p>
      )}
      {stuck && !canQr && !!onQr && invoiceable && (
        <p className="mt-1 ml-6 text-[10px] text-[var(--muted,#5a7488)] leading-snug">
          The recipient’s side would not issue an invoice, so another wallet would get the same answer.
        </p>
      )}
      {leg?.qr && status === STATUS.FAILED && (
        <QrPanel qr={leg.qr} sats={sats} locked={locked} onSettled={onQrSettled} onSelfReport={onSelfReport} reportLabel={reportLabel} />
      )}
    </li>
  )
}

export default function ExternalBoostModal({ user, onClose, onRequestSignIn, onRequestWallet, onConnectWallet, episode, recipientsBundle, donation = false }) {
  const { visible, requestClose } = useModalTransition(onClose)
  const cancelledRef = useRef(false)
  useEffect(() => () => { cancelledRef.current = true }, [])

  const donorNpub = user?.npub || ''
  const signedIn = !!donorNpub
  const profile = user?.profile

  const recipients = recipientsBundle?.recipients || []
  const totalWeight = recipientsBundle?.totalWeight || 0
  // ⚠️ THE NOTE LINKS THE THING BOOSTED (Reed, 2026-12-28): the episode's or
  // song's page as the surface gave it, and with no episode, the show's,
  // album's or playlist's own page. The note's alone: the boostagram's link
  // (`boostLink`) stays the surface's. Never a synthetic `unknown:` guid.
  const noteLink = episode?.bmbUrl
    || (!episode?.itemGuid && episode?.podcastGuid && !isSyntheticGuid(episode.podcastGuid)
      ? `https://onlyboosts.social/${/^musicl$/i.test(String(episode?.medium || '')) ? 'playlist' : 'show'}/${encodeURIComponent(episode.podcastGuid)}`
      : null)
  // Every split gets at least one sat (Reed, 2026-12-27), so a show with more
  // splits than the site's minimum needs that many sats (distributeSats).
  const minSats = minBoostSats(recipients, MIN_SATS)
  const minSatsMessage = minSats > MIN_SATS
    ? `This boost pays ${minSats} splits, so the minimum boost is ${minSats} sats: at least one for each.`
    : `Minimum boost is ${MIN_SATS} sats.`
  // What every split's boostagram says about the moment of the press: the
  // seconds into the episode, and the song then playing (bLIP-10's ts and
  // remote_* fields). The same on a first payment, a Retry and a QR invoice,
  // since all three are the one boost.
  const songMeta = donation ? {} : {
    ts: Number.isFinite(episode?.ts) ? episode.ts : null,
    remoteFeedGuid: episode?.song?.feedGuid || null,
    remoteItemGuid: episode?.song?.itemGuid || null,
  }
  const hasValue = recipients.length > 0 && totalWeight > 0

  const [amount, setAmount] = useState('')
  // The member's preset amounts, read when the window opens, and the editor's state.
  const [presets, setPresets] = useState(() => loadBoostAmounts(user?.pubkey, safeStorage()))
  const [editingPresets, setEditingPresets] = useState(false)
  const [presetDraft, setPresetDraft] = useState([])
  const [presetNew, setPresetNew] = useState('')
  const [presetError, setPresetError] = useState('')
  const [message, setMessage] = useState('')
  /**
   * @mentions. The field shows `@reed`; the note and the boostagram carry
   * `nostr:npub1…` (Reed's rule, 2026-09-09: the NIP-27 form is what Helipad
   * and every client render as a mention). `mentionMap` holds the labels
   * picked from the menu and `expandedMessage` is the only form of the
   * message anything below this line reads — the TLV, the note template, the
   * counter. ⚠️ THE CAP IS MEASURED ON THE EXPANDED TEXT, IN BYTES: 300 bytes
   * is what the onion leaves for a message (MAX_MESSAGE_BYTES carries the
   * measurement), an npub is 69 of them and an emoji four, so the field's
   * own character count is not the number that matters. `onChange` refuses an edit whose
   * expansion would not fit and a pick that would not fit is declined with a
   * line under the field, since a mention cut mid-npub names nobody.
   */
  const mentionMapRef = useRef(null)
  if (!mentionMapRef.current) mentionMapRef.current = createMentionMap()
  const messageRef = useRef(null)
  const [caret, setCaret] = useState(0)
  const [mentionNotice, setMentionNotice] = useState('')
  /**
   * The GIF picked for this boost (`GifPicker.jsx`, 2026-11-12), or null.
   *
   * ⚠️ IT IS PART OF THE MESSAGE, NOT A FIELD BESIDE IT. `withGif` puts its
   * link on a line of its own after the words, and that one string is still
   * the only form anything below reads. So the show's app receives the link in
   * the boostagram, the note is built from the same text, and the link counts
   * toward the 300 bytes like every other character: a pick that does not fit
   * is declined, and nothing is shortened to make room for it. The object is
   * kept only for the preview under the field and the note's `imeta` tag.
   */
  const [gif, setGif] = useState(null)
  const [gifOpen, setGifOpen] = useState(false)
  const gifButtonRef = useRef(null)
  /**
   * The voice message (`VoiceRecorder.jsx`, Local Bitcoiners' feature, ported
   * 2026-12-06), offered only on a show whose podcaster asked for it
   * (`voiceAllowed`, lib/voiceMessage.js), never on a song boost or a
   * donation. The clip is { blob, url, seconds, peaks }; its object URL is
   * revoked when it is replaced or the modal closes.
   *
   * ⚠️ LIKE THE GIF, IT IS PART OF THE MESSAGE: its link is the last line
   * (`withVoice`), after the words and the GIF. And like the GIF it counts
   * toward the 300 bytes, from the moment it is attached: until the upload
   * answers, `VOICE_PLACEHOLDER` stands in for the link at its exact length,
   * so the counter, the field and every pick measure the message that will be
   * sent. Nothing is cut to make room; a message over the limit with the clip
   * says so and the Boost press refuses it.
   *
   * ⚠️ THE UPLOAD HAPPENS IN `startPay`, BEFORE THE PRE-SIGNED NOTE AND BEFORE
   * ANY PAYMENT, and a failed upload stops the press with nothing paid. Once
   * it answers, `voiceSent` holds the link for this clip, and `expandedMessage`
   * carries it, so the note, a Retry and a QR invoice all send the same text
   * the first pass sent. A clip from a boost that is never sent never leaves
   * the browser (nothing on Primal can be deleted).
   */
  const allowVoice = voiceAllowed({ podcastGuid: episode?.podcastGuid, song: episode?.song, donation })
  const [voiceClip, setVoiceClipState] = useState(null)
  const voiceClipRef = useRef(null)
  const setVoiceClip = useCallback((next) => {
    const prev = voiceClipRef.current
    if (prev?.url && prev.url !== next?.url) URL.revokeObjectURL(prev.url)
    voiceClipRef.current = next
    setVoiceClipState(next)
  }, [])
  useEffect(() => () => { if (voiceClipRef.current?.url) URL.revokeObjectURL(voiceClipRef.current.url) }, [])
  // True while the recorder is starting, recording or finishing a clip:
  // Boost waits, so a half-made clip can never leave with a payment.
  const [voiceBusy, setVoiceBusy] = useState(false)
  const [voiceUploading, setVoiceUploading] = useState(false)
  const [voiceSent, setVoiceSent] = useState(null)   // { blob, url } once uploaded
  // From the Boost press until the payment starts or the press is abandoned.
  // The recorder is locked for that stretch (the upload, then the signer's
  // prompts): a clip removed or replaced there would leave the payment with
  // the link and a Retry, a QR invoice or the note without it.
  const [payPending, setPayPending] = useState(false)
  const hasClip = !!(allowVoice && voiceClip)
  const voiceUrl = hasClip && voiceSent?.blob === voiceClip.blob ? voiceSent.url : ''
  // The message as it will be sent, for any words and GIF: the clip's real
  // link once uploaded, its placeholder while attached, nothing without one.
  const sentFor = useCallback(
    (text, gifUrl) => withVoice(withGif(mentionMapRef.current.expand(text), gifUrl), hasClip ? (voiceUrl || VOICE_PLACEHOLDER) : ''),
    [hasClip, voiceUrl],
  )
  const wordsAndGif = useMemo(() => withGif(mentionMapRef.current.expand(message), gif?.url), [message, gif])
  const expandedMessage = useMemo(() => withVoice(wordsAndGif, voiceUrl), [wordsAndGif, voiceUrl])
  // What the link costs out of the cap: its own bytes, and the line break
  // when there are words above it.
  const gifBytes = useMemo(() => (gif ? utf8Bytes(wordsAndGif) - utf8Bytes(withGif(mentionMapRef.current.expand(message), '')) : 0), [wordsAndGif, message, gif])
  const messageBytes = useMemo(() => utf8Bytes(sentFor(message, gif?.url)), [sentFor, message, gif])
  const messageOver = messageBytes > MAX_MESSAGE_BYTES
  const mentionPubkeys = useMemo(() => mentionedPubkeys(expandedMessage), [expandedMessage])
  function onMessageChange(e) {
    let next = e.target.value
    let at = e.target.selectionStart
    // A just-typed `:)` becomes 🙂 (mention-search.js#emoticonAt, Reed's ask
    // 2026-10-22); the caret is put back after React repaints the field.
    const sw = emoticonAt(next, at)
    if (sw) {
      next = sw.text
      at = sw.caret
      requestAnimationFrame(() => messageRef.current?.setSelectionRange(at, at))
    }
    setCaret(at)
    if (next.length < message.length || utf8Bytes(sentFor(next, gif?.url)) <= MAX_MESSAGE_BYTES) {
      setMessage(next)
      setMentionNotice('')
    }
  }
  const isMentionPicked = useCallback((label) => mentionMapRef.current.has(label), [])
  const onMentionPick = useCallback((profile, range) => {
    const map = mentionMapRef.current
    const label = map.label(profile)
    const { text, caret: nextCaret } = insertMention(message, range, label)
    if (utf8Bytes(sentFor(text, gif?.url)) > MAX_MESSAGE_BYTES) {
      // `nostr:` + a 63-character npub, which is what the wire carries.
      setMentionNotice(`No room for @${label}: a mention takes 69 of the ${MAX_MESSAGE_BYTES}.`)
      return
    }
    setMessage(text)
    setCaret(nextCaret)
    setMentionNotice('')
    requestAnimationFrame(() => {
      const ta = messageRef.current
      if (ta) { ta.focus(); ta.setSelectionRange(nextCaret, nextCaret) }
    })
  }, [message, gif, sentFor])
  // Focus goes back to the button the picker was opened from, on a pick and
  // on a cancel alike; the form under the picker is inert until then.
  function closeGifPicker() {
    setGifOpen(false)
    requestAnimationFrame(() => gifButtonRef.current?.focus())
  }
  function onGifPick(picked) {
    const words = mentionMapRef.current.expand(message)
    const whole = utf8Bytes(sentFor(message, picked.url))
    if (whole > MAX_MESSAGE_BYTES) {
      setMentionNotice(`No room for that GIF: its link takes ${utf8Bytes(withGif(words, picked.url)) - utf8Bytes(withGif(words, ''))} of the ${MAX_MESSAGE_BYTES}. Shorten the message and pick it again.`)
    } else {
      setGif(picked)
      setMentionNotice('')
    }
    closeGifPicker()
  }
  const [anonymous, setAnonymous] = useState(false)
  // The signed-out identity route: a name, or nothing. Held raw so the field
  // behaves like a field; every read of it goes through `typedName`.
  const [nameInput, setNameInput] = useState('')
  // The note control, unchecked by default. ⚠️ IT SUPPRESSES THE NOTE AND
  // NOTHING ELSE — see D12. `anonymous` is about the BOOSTAGRAM, which is what
  // the show's own app receives, and this is about NOSTR. A donor may
  // reasonably want the show to know who boosted while wanting nothing
  // published, and folding the two together leaves no way to say that. The
  // cost accepted is that the word "privately" does not cover the wire, which
  // is why the label carries its own scope rather than reading "Boost
  // privately" alone.
  const [noNote, setNoNote] = useState(false)
  const [error, setError] = useState('')

  const typedName = sanitizeSenderName(nameInput)

  /**
   * ⚠️ THE ONE QUESTION EVERYTHING ELSE HANGS OFF: is this boost going out
   * under the donor's Nostr account, or not?
   *
   * Signed out it never is, because there is no account. Signed in it is
   * unless they pressed Anon. Everything below reads this rather than testing
   * `signedIn` and `anonymous` separately, because the two cases where it is
   * false behave identically and had drifted apart once already.
   */
  const usingProfile = signedIn && !anonymous

  /**
   * ⚠️ THE TWO WIRE SITES, DERIVED ONCE. `sender_name` and `sender_id` in the
   * boostagram TLV, on the first pass and on a retry. They must not be
   * recomputed at a call site: Boost Me Bitch shipped this promise broken
   * twice, each time because one surface learned a rule another didn't (read
   * the header of its `use-share-picker.ts`).
   *
   * ⚠️ ANONYMOUS DOES NOT MEAN UNPUBLISHED, and it does not mean nameless
   * either. Pressing Anon detaches the Nostr account; OnlyBoosts still posts
   * the note, so the boost still counts, and the boostagram still carries a
   * name. What suppresses the note is the private checkbox, and only that.
   *
   * ⚠️ A BLANK NAME IS REPLACED, NOT OMITTED. An empty `sender_name` renders as
   * blank in one aggregator and "Unknown" in the next, so a boost with nobody's
   * name on it presents differently everywhere it lands. `DEFAULT_SENDER_NAME`
   * makes it one consistent thing, and it names the SITE rather than a person,
   * so it discloses nothing the note's own author does not. Same call BMB makes.
   */
  const wireSenderName = usingProfile
    ? (profile?.displayName || profile?.name || '')
    : (typedName || DEFAULT_SENDER_NAME)
  // ⚠️ NEVER A PUBKEY WITHOUT THE PROFILE BEHIND IT. `sender_id` is what
  // recipient aggregators resolve to an avatar and a name, so carrying it on an
  // Anon boost would undo the anonymity in the one place the donor cannot see.
  // That is the exact leak BMB shipped twice.
  const wireSenderPubkey = usingProfile ? (user?.pubkey || '') : ''

  /**
   * ⚠️ WHO SIGNS THE NOTE, AND WHETHER THERE IS ONE. Three values, and every
   * surface below reads this rather than re-deriving it:
   *
   *   'donor'  the donor's own npub signs it, on their press
   *   'bot'    OnlyBoosts signs it through /api/sign-boost, published per D14
   *   'none'   nothing is published, from any key
   *
   * ⚠️ THE INTENT IS DECLARED IN THE FORM; THE FIGURES ARE NOT. That is the
   * correction to the rule this file used to state as "the share is a verb, not
   * a checkbox", and the reasoning under that rule is untouched: a note reports
   * what SETTLED, which is unknown until every leg has run and the donor has
   * finished retrying, and an event cannot be edited. So the numbers are still
   * recomputed at the moment of publishing (`handleShare`). What moved into the
   * form is the *choice*, because it is a choice about the donor rather than
   * about the outcome. Asking a newcomer to press a second button after the
   * payment charges the friction to precisely the visitor this flow exists for.
   *
   * ⚠️ ANON ROUTES TO THE BOT, IT DOES NOT SUPPRESS. Reed's call, 2026-08-21,
   * correcting the shape this shipped with hours earlier. Signing with the
   * donor's own npub would undo the anonymity they chose one field up — that
   * part was always right — but the conclusion drawn from it was that no note
   * should exist, which quietly cost an anonymous booster their place in the
   * index. Anonymity is about attribution; the bot route is what serves it.
   * **`'none'` is reachable only through the checkbox.**
   *
   * Nothing is ever in 'none' by accident, which matters most for a signed-out
   * booster: with no key to sign with, the bot route is the only thing standing
   * between a wallet-only boost and this index holding no record of it at all.
   */
  const noteRoute = noNote ? 'none' : (usingProfile ? 'donor' : 'bot')
  const canShareToFeed = noteRoute === 'donor'
  const [shareState, setShareState] = useState('idle')   // 'idle' | 'signing' | 'shared' | 'error'
  const [shareError, setShareError] = useState('')
  // Which total a PARTIAL boost's note carries, when the donor is allowed the
  // choice (`fullCreditOk` below): the amount they typed, or what landed.
  // The typed amount is the default, Reed's call.
  const [noteFigure, setNoteFigure] = useState('intended')   // 'intended' | 'paid'
  // What the note that went out actually said, frozen at the publish. The
  // "Posted" line reads this and never live leg state, so a split that
  // settles afterwards cannot rewrite an account of an event nobody can edit.
  const [postedFigure, setPostedFigure] = useState(null)
  // The booster's own word that the payments their wallet never confirmed
  // did go through; set only by the press on the done screen (`canAttest`).
  // See resolveNoteFigure.
  const [attested, setAttested] = useState(false)
  // Per-leg: a Retry was pressed and the leg is still FAILED (the gate on
  // the other-wallet offer), and an invoice for that offer is being fetched.
  const [retried, setRetried] = useState({})
  const [qrBusy, setQrBusy] = useState({})

  const [phase, setPhase] = useState('form')       // 'form' | 'sending' | 'done'
  const [legs, setLegs] = useState([])             // per-recipient live state (aligned to recipients)
  const [confirmLeave, setConfirmLeave] = useState(false)

  useEffect(() => { lockBodyScroll(); return () => unlockBodyScroll() }, [])

  // Resolve every lnaddress recipient's LNURL endpoint in parallel as soon as
  // the modal mounts, so the orchestrator can skip its own resolve step at pay
  // time. Two round trips per leg used to happen while the booster watched a
  // spinner; this moves them to the seconds spent typing an amount. Same
  // arrangement EpisodeBoostModal has had — the external path was the one that
  // never got it.
  //
  // Only lnaddress legs: a node recipient's `address` is a node pubkey, and a
  // keysend has no LNURL step to prefetch. A failed fetch is stored as null
  // rather than omitted, which is the same instruction to the orchestrator
  // either way (fetch it live) and keeps the two cases from looking different.
  const [lnurlCache, setLnurlCache] = useState({})
  useEffect(() => {
    if (recipients.length === 0) return
    let cancelled = false
    const next = {}
    Promise.all(recipients.map(async (r) => {
      if (r?.type !== 'lnaddress' || !r.address) return
      try { next[r.address] = await fetchLnurlMeta(r.address) }
      catch { next[r.address] = null }
    })).then(() => { if (!cancelled) setLnurlCache(next) })
    return () => { cancelled = true }
    // The bundle's own array, not the `|| []` fallback above — that allocates a
    // fresh array on every render and would re-run this effect each time.
  }, [recipientsBundle?.recipients])

  const progressActive = phase === 'sending'
  useEffect(() => {
    setBoostModalProgressVisible(phase !== 'form')
    return () => setBoostModalProgressVisible(false)
  }, [phase])

  const [walletStatus, setWalletStatus] = useState(() => wallet.getStatus())
  useEffect(() => wallet.onChange(setWalletStatus), [])

  // ⚠️ SAID BEFORE SEND, NOT DISCOVERED AFTER (Reed, 2026-11-28). A wallet
  // that has said it cannot keysend cannot pay a split addressed to a node,
  // and on the top 40 podcasts that is 58% of a boost by sats (17 of 39 pay
  // nodes only; measured 2026-11-28, docs/money-paths.md). Only an explicit
  // 'no' counts: a wallet that said nothing still attempts the keysend.
  // Nothing about the payment changes; this is what the reader sees first.
  const unreachableLegs = walletStatus.connected && walletStatus.keysend === 'no'
    ? recipients.filter((r) => r?.type === 'node')
    : []
  const unreachableShare = totalWeight > 0
    ? unreachableLegs.reduce((a, r) => a + (Number(r.splitWeight) || 0), 0) / totalWeight
    : 0

  const guardedClose = () => {
    if (progressActive) setConfirmLeave(true)
    else requestClose()
  }

  const updateLeg = useCallback((index, patch) => {
    if (cancelledRef.current) return
    setLegs((prev) => { const next = prev.slice(); next[index] = { ...next[index], ...patch }; return next })
  }, [])

  // The live tally, recomputed every render off leg state, which is what makes
  // a successful Retry count toward the note. Declared here rather than beside
  // the render so `handleShare` and the summary line read the same numbers;
  // two derivations of "how much actually landed" is how the reported figure
  // drifts from the published one.
  //
  // SKIPPED legs are excluded from the denominator: those were allocated zero
  // sats by the split and never attempted, so counting them as unpaid would
  // report a shortfall that never happened.
  const visibleLegs = phase !== 'form'
    ? recipients.map((r, i) => ({ r, leg: legs[i] })).filter(({ leg }) => leg && leg.status !== STATUS.SKIPPED)
    : []
  const paidCount = legs.filter((l) => l?.status === STATUS.PAID).length
  const activeCount = visibleLegs.length
  const paidSats = legs.reduce((a, l) => a + (l?.status === STATUS.PAID ? (l.sats || 0) : 0), 0)
  // The same, less any split paid from another wallet by QR (`viaQr`): only
  // the connected wallet's own confirmations are evidence that it was alive
  // for the splits it never answered for. See resolveNoteFigure.
  const walletPaidSats = legs.reduce((a, l) => a + (l?.status === STATUS.PAID && !l.viaQr ? (l.sats || 0) : 0), 0)
  // The splits the wallet was handed and never answered for. Not failures:
  // see the rule's own note in externalBoostagram.js.
  const unconfirmedCount = visibleLegs.filter(({ leg }) => leg?.status === STATUS.UNCERTAIN).length
  const unconfirmedSats = visibleLegs.reduce((a, { leg }) => a + (leg?.status === STATUS.UNCERTAIN ? (leg.sats || 0) : 0), 0)
  // ⚠️ THE NOTE SAYS ONE NUMBER, AND ABOVE THE FLOOR THE DONOR MAY MAKE IT THE
  // ONE THEY TYPED (Reed's calls, 2026-11-11). `intendedSats` is every leg
  // this boost attempted; distributeSats hands the remainder back, so it is
  // exactly the typed amount less any skipped leg. With 90% of it landed the
  // note may carry the whole of it, in the text, the `amount` tag and the
  // quoted receipt alike, and then carries NO "N of M splits paid" line: a
  // full figure beside a shortfall line is two claims. Below the floor, or on
  // the donor's own choice, it carries what settled and the line, as it has
  // since 2026-08-19. There is deliberately no second tag for the other
  // number. A donation is one leg, so it can never be partial; the guard is
  // for the reader.
  //
  // ⚠️ ONLY A SPLIT THAT FAILED REDUCES THE FIGURE (Reed's call, 2026-11-11,
  // the same day: "we better be damn sure that the thing failed if we're
  // going to mark it as failed"). An UNCERTAIN leg is handed to the rule as
  // unconfirmed, and the rule counts it as landed beside at least one
  // confirmed split. `landedSats` and `landedCount` are its answers, and
  // every line on the done screen that says how much of the boost went
  // through reads those two, never `paidSats` / `paidCount`, which stay the
  // confirmed figures (the confetti). The gate on having a note at all is
  // `landedSats`, which is the confirmed figure until the booster attests.
  const intendedSats = visibleLegs.reduce((a, { leg }) => a + (leg?.sats || 0), 0)
  const credit = resolveNoteFigure({
    paidSats, intendedSats, legsPaid: paidCount, legsTotal: activeCount,
    unconfirmedSats, legsUnconfirmed: unconfirmedCount, walletPaidSats, attested, donation, choice: noteFigure,
  })
  const fullCreditOk = credit.eligible
  const noteSats = credit.sats
  const noteShort = credit.short
  const landedSats = credit.landedSats
  const landedCount = credit.landedLegs
  // Read off the rule's answer rather than restated, so the rows and the
  // note cannot disagree about whether an unconfirmed split counts.
  const unconfirmedCounted = landedCount > paidCount
  // ⚠️ THE NOTE NAMES THE SONG ONLY IF ONE OF ITS SPLITS LANDED, read from
  // live leg state like every other figure here (BMB's rule). `episode.song`
  // is the song that was on when Boost was pressed (episode-page.js); its
  // splits are the ones marked `group: 'track'`. A song whose splits all
  // failed leaves a note about the show alone, which is what was paid.
  const songLanded = !donation && !!episode?.song && recipients.some((r, i) =>
    r?.group === 'track' && (legs[i]?.status === STATUS.PAID ||
      (unconfirmedCounted && legs[i]?.status === STATUS.UNCERTAIN)))

  /**
   * ⚠️ DECLARED ABOVE ITS FIRST READ, AND THAT IS THE WHOLE POINT OF WHERE IT
   * SITS. `paySeconds` below reads `payTick`, and this `useState` used to come
   * after it — a temporal dead zone that threw `Cannot access 'payTick' before
   * initialization` **during render**.
   *
   * It hid for two days because the read is inside a ternary:
   * `payingLeg?.startedAt ? (… payTick …) : 0`. With no leg paying the branch
   * is never evaluated, so the form, the done screen and every test rendered
   * fine. It threw only once a leg was actually in flight, about a second into
   * a real boost — and a render error with no boundary above it **unmounts the
   * React root**, so the symptom was: the modal vanishes mid-payment, the
   * payment completes anyway (the promise is detached and does not care), no
   * note is ever published because `phase` never reaches 'done', and the page's
   * Boost button is dead until a reload because the host root is gone.
   *
   * `scripts/test-boost-modal-render.mjs` now fails on any binding in this
   * component read before its declaration. There is no linter in this repo, so
   * that scan is the only thing standing between here and a repeat.
   *
   * The ticker itself just forces a re-render once a second while a payment is
   * outstanding, so the pay-stage copy can be computed from the leg's own
   * `startedAt` rather than from a second clock kept in step with it.
   */
  const [payTick, setPayTick] = useState(0)
  useEffect(() => {
    if (phase !== 'sending') return
    const id = setInterval(() => setPayTick(Date.now()), 1000)
    return () => clearInterval(id)
  }, [phase])

  // The leg the wallet is currently working on, and how long it has been at
  // it. Legs are paid sequentially (see D9 in boost-login.md), so there is at
  // most one, and its own `startedAt` is the clock — the ticker above only
  // forces the re-render that re-reads it.
  const payingIndex = legs.findIndex((l) => l?.status === WORKING)
  const payingLeg = payingIndex >= 0 ? legs[payingIndex] : null
  const payingName = payingIndex >= 0
    ? (recipients[payingIndex]?.name || recipients[payingIndex]?.address || '')
    : ''
  const paySeconds = payingLeg?.startedAt
    ? Math.floor(((payTick || Date.now()) - payingLeg.startedAt) / 1000)
    : 0
  const payNote = phase === 'sending' ? payStageText(paySeconds, payingName) : null

  /**
   * ⚠️ THE OTHER HALF OF THE DOUBLE-PAY FIX. A leg can settle after the 4.5
   * seconds the payment path is willing to wait inline, and the donor is left
   * looking at a screen that has to say something in the meantime. Rather than
   * guess, keep asking: every unconfirmed lnaddress leg is polled to a
   * 90-second budget and flips itself to Paid if it lands late. Most of these
   * resolve with no decision from the donor at all, which is the point — the
   * bug was a screen that asked them to decide on bad information.
   *
   * Keyed on `phase` only. Depending on `legs` would restart the watcher on
   * every poll result it wrote, so the targets are read through a ref at the
   * moment the run finishes.
   */
  const legsRef = useRef(legs)
  legsRef.current = legs
  // The boost's own identity, set once when the payment starts and handed to
  // every later request for one of its legs (a Retry, an other-wallet
  // invoice), so the recipient's Helipad files it under the same boost at the
  // same total. Until 2026-11-11 a Retry sent a fresh id and the LEG's amount
  // as the total, and a podcaster saw a second, smaller boost at 100%.
  const boostRef = useRef(null)
  // ⚠️ ONE WAY TO PAY A SPLIT AT A TIME, HELD SYNCHRONOUSLY. State lags a
  // click by a render, and two presses inside that render (Retry, then the
  // other-wallet button, or the reverse) would otherwise both proceed: one
  // payment in flight from the connected wallet and one invoice on screen for
  // another. `repayingRef` holds a leg for the length of a Retry; `qrLockRef`
  // holds it from the invoice request on, and for good once one is shown.
  const repayingRef = useRef(new Set())
  const qrLockRef = useRef(new Set())
  const [checking, setChecking] = useState({})
  const stillChecking = Object.values(checking).some(Boolean)
  // ⚠️ TRUE ONCE THE DONE-PHASE WATCHER HAS HAD ITS TURN, and the reason it is
  // not simply `!stillChecking`: the watcher's `setChecking` and the
  // auto-publish effect run in the same commit, so on the first render of the
  // done phase `stillChecking` is still false for a boost the watcher is about
  // to check. That was harmless while only an all-confirmed boost published
  // itself (it has nothing to watch). Now that an unconfirmed split counts,
  // the note would go out before the ninety seconds that might confirm it or
  // show it failed.
  const [watchSettled, setWatchSettled] = useState(false)

  // Seconds since the current watch began, which is the only input the stage
  // copy needs. Keyed on `stillChecking` rather than on the checking map, so a
  // second leg finishing does not restart the clock on the one still running.
  const [checkSeconds, setCheckSeconds] = useState(0)
  useEffect(() => {
    if (!stillChecking) { setCheckSeconds(0); return }
    const startedAt = Date.now()
    setCheckSeconds(0)
    const id = setInterval(() => {
      setCheckSeconds(Math.floor((Date.now() - startedAt) / 1000))
    }, 1000)
    return () => clearInterval(id)
  }, [stillChecking])

  /**
   * ⚠️ ONE CELEBRATION PER BOOST, LATCHED. It used to fire the moment the first
   * pass returned and again after every retry that landed, so a boost with a
   * failed leg could burst two or three times for one payment.
   *
   * Keyed on `paidCount` rather than on the pass finishing, so a leg the
   * background watcher resolves late still earns the burst if nothing had
   * landed yet — and the ref means it cannot earn a second one.
   */
  const celebratedRef = useRef(false)
  useEffect(() => {
    if (phase !== 'done' || paidCount === 0 || celebratedRef.current) return
    celebratedRef.current = true
    fireConfetti()
  }, [phase, paidCount])

  useEffect(() => {
    if (phase !== 'done') return
    const targets = recipients
      .map((r, i) => ({ r, i }))
      .filter(({ r, i }) => canCheckLeg(r, legsRef.current[i]))
    if (targets.length === 0) { setWatchSettled(true); return }
    const ctrl = new AbortController()
    setChecking(Object.fromEntries(targets.map(({ i }) => [i, true])))
    const watches = targets.map(({ i }) => {
      const leg = legsRef.current[i]
      return confirmLegSettled(leg, {
        deadlineMs: WATCH_MS, intervalMs: 3000, signal: ctrl.signal,
      }).then((res) => {
        if (ctrl.signal.aborted || cancelledRef.current) return
        applyCheck(updateLeg, i, res)
        setChecking((prev) => ({ ...prev, [i]: false }))
      }).catch(() => {
        if (ctrl.signal.aborted || cancelledRef.current) return
        setChecking((prev) => ({ ...prev, [i]: false }))
      })
    })
    Promise.all(watches).then(() => {
      if (ctrl.signal.aborted || cancelledRef.current) return
      setWatchSettled(true)
    })
    return () => ctrl.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase])

  /**
   * The note this modal publishes, for whichever subject it is boosting.
   *
   * ⚠️ ONE BUILDER FOR BOTH CALL SITES, and that is the point of it existing.
   * The template is built twice — once by `presignNote` before the first leg,
   * once by `handleShare` at publish time — and the publish step re-checks that
   * the pre-signed note's figures still hold. Two separate construction sites
   * choosing their own builder is how a donation gets pre-signed as a boost and
   * then published as a donation, or the reverse.
   *
   * ⚠️ A DONATION IS NOT A BOOST WITH THE SHOW LEFT BLANK. It carries no NIP-73
   * tags, no boost topic tags and no `amount` tag, because this site's own
   * collector would otherwise index sats paid to OnlyBoosts as a podcast boost
   * to no show. `buildDonationNoteTemplate` carries the full argument, and
   * `functions/api/sign-boost.js` validates the two families as disjoint
   * shapes, so passing the wrong one here fails at the oracle rather than
   * publishing something wrong.
   */
  /**
   * The show and item the receipt names, in the 9734's NIP-73 pairs: the same
   * guids the note tags, with the episode page as the item hint and the show
   * page as the show hint. A donation has none and mints no receipt.
   */
  function receiptRefs() {
    const podcastGuid = episode?.podcastGuid || undefined
    return {
      podcastGuid,
      episodeGuid: episode?.itemGuid || undefined,
      episodeUrl: episode?.bmbUrl || undefined,
      podcastUrl: podcastGuid ? `${SITE_URL}/show/${encodeURIComponent(podcastGuid)}` : undefined,
    }
  }

  function noteTemplate(args) {
    if (donation) {
      const { paidSats, message: msg, senderName, mentionPubkeys: mentioned } = args
      return buildDonationNoteTemplate({ paidSats, message: msg, senderName, mentionPubkeys: mentioned, gif })
    }
    // `gif` is added here, once, rather than at each call: the link is already
    // in every caller's `message`, and this is only what the `imeta` tag says
    // about it.
    return buildExternalNoteTemplate({ ...args, gif })
  }

  /**
   * Publish the kind-1 boost note, by whichever route the form declared.
   *
   * ⚠️ THE FIGURES COME FROM LIVE LEG STATE, NOT FROM THE FORM, and that has
   * not changed. `paidSats` and the leg counts are recomputed on every render,
   * so publishing after a successful Retry reports the retried leg. The bug
   * this closed is worth restating because Phase 2 moved a *different* control
   * into the form: the old pre-flight checkbox fired the note with the TYPED
   * amount the instant the first pass ended, which overstated every partial and
   * could never see a retry. What the form declares now is the intent; the
   * numbers are still read here, at the moment of publishing.
   *
   * Failure is reported rather than swallowed to the console. On the donor
   * route they asked for this explicitly, so a silent no-op would leave them
   * believing they had shared; on the bot route the publish was automatic, so
   * silence would leave them believing it worked. ⚠️ EITHER WAY THE SATS ARE
   * ALREADY GONE, which is why a failure offers another attempt at the NOTE
   * and never anything that resembles unwinding a payment.
   *
   * ⚠️ SINCE 2026-11-11 THE FIGURE IS `noteSats`, WHICH IS STILL DERIVED FROM
   * LIVE LEG STATE: what settled, or, with 90% of the boost landed and the
   * donor's say-so, everything the boost attempted. The receipt, the text and
   * the `amount` tag take the same number, so no app reading any one of them
   * disagrees with another. See the derivation beside `paidSats`.
   */
  // The figure as of the latest render, for handleShare's last look before it
  // publishes: a background watch can still move a split while the signer
  // prompt is open, and the figure frozen at the press must not outlive that.
  const figureNowRef = useRef(null)
  figureNowRef.current = { sats: noteSats, short: noteShort, paid: landedCount, total: activeCount }

  async function handleShare() {
    if (noteRoute === 'none' || shareState === 'signing' || shareState === 'shared') return
    if (landedSats <= 0) return
    const figure = { sats: noteSats, short: noteShort, paid: landedCount, total: activeCount }
    setShareState('signing')
    setShareError('')
    try {
      // ⚠️ THE RECEIPT FIRST, FOR THE NOTE'S OWN FIGURE, ON THE SAME ROUTE AS
      // THE NOTE: the donor signs its 9734 where the donor signs the note, the
      // bot authors it where the bot signs the note. Published before the note
      // so the quote points at something, and null on any failure, in which
      // case the note quotes nothing (summaryReceipt.js). A donation skips it.
      const minted = donation ? null : await mintSummaryReceipt({
        paidSats: figure.sats, refs: receiptRefs(), as: noteRoute === 'donor' ? 'self' : 'site', publish: true,
      })
      if (cancelledRef.current) return
      const template = noteTemplate({
        paidSats: figure.sats,
        // Equal counts are what make the builder leave the shortfall line out.
        legsPaid: figure.short ? figure.paid : figure.total,
        legsTotal: figure.total,
        message: expandedMessage,
        receipt: minted?.quote || null,
        // ⚠️ DONOR ROUTE ONLY. The oracle refuses `p` (see mentionTags in
        // externalBoostagram.js); on the bot route the mention is text alone.
        mentionPubkeys: noteRoute === 'donor' ? mentionPubkeys : [],
        // ⚠️ BOT ROUTE ONLY, and it is a line of prose rather than any kind of
        // claim (D15). A donor-signed note is already from the donor, so a
        // "From" line on it would be the author naming themselves in the third
        // person; and nothing anywhere may turn this string into a `p` tag or
        // an author field, because nothing can verify that the person named
        // authorised a note signed by a key they do not hold.
        //
        // ⚠️ A TYPED NAME ONLY, NEVER THE DEFAULT (Reed, 2026-12-28: an
        // anonymous boost has no From line). The default still fills the
        // boostagram's sender_name, where a podcaster's Helipad prints it.
        senderName: noteRoute === 'bot' ? typedName : '',
        showTitle: episode?.showTitle,
        episodeTitle: episode?.episodeTitle,
        podcastGuid: episode?.podcastGuid,
        itemGuid: episode?.itemGuid,
        bmbUrl: noteLink,
        song: songLanded ? episode.song : null,
        // A music feed's own song names its artist (the caller passes it only then).
        artist: episode?.artist || null,
        // A song boosted from a playlist's page names the playlist (tags only).
        playlistGuid: episode?.playlistGuid || null,
      })
      // The only difference between the two routes is where the signature
      // comes from. Both produce a signed event and both publish it from the
      // browser through the same relay set, so a bot-signed boost reaches the
      // same audience a donor-signed one does.
      const signed = noteRoute === 'bot'
        ? await signKindOneWithSite(template)
        : await signKindOneShareWithUser(template)
      if (cancelledRef.current) return
      // ⚠️ THE LAST LOOK. The rows are locked while this runs, but the
      // done-phase watch is not, and a split it learned FAILED lowers the
      // figure. A note that would now say more than landed is not published;
      // the donor posts again on the figure the screen shows. A figure that
      // only rose is published as signed: it under-reports, never over.
      const now = figureNowRef.current
      if (now && (now.sats < figure.sats || (now.short && !figure.short))) {
        setShareError('A split changed while the note was being signed. Check the figure and post again.')
        setShareState('error')
        return
      }
      const published = await publishSignedKindOne(signed)
      // ⚠️ NOT AWAITED AND NOT ON THE SHARE STATE. The note is on Nostr; this
      // only decides whether it is on the site's feeds now or after the
      // collector's next cycle, and it never fails visibly (siteIngest.js).
      void ingestBoostNote(signed, published, episode)
      if (cancelledRef.current) return
      setPostedFigure(figure)
      setShareState('shared')
    } catch (e) {
      console.warn('[lb] external boost share note failed', e?.message || e)
      if (cancelledRef.current) return
      setShareError(e?.message || 'Couldn\u2019t post the note. Your boost still went through.')
      setShareState('error')
    }
  }

  /** The note signed before the payment ran, or null. `{ event, sats, legs,
   *  receipt }` — the two figures ride along so the publish step can re-check
   *  that they still describe what happened, and `receipt` is the signed,
   *  unpublished kind 9735 the note quotes (null when none was minted). Built by `presignNote`, which carries the
   *  reasoning; declared up here because both the effect below and
   *  `publishPresigned` read it, and a `const` read above its declaration is
   *  the exact shape that took the whole widget down on 2026-08-21. */
  const presignedRef = useRef(null)

  /** Publish a note that was signed before the payment. Same reporting rules as
   *  `handleShare` from here on: it is the same event shape, published through
   *  the same relay set, and a failure is a failure to POST rather than to pay. */
  async function publishPresigned(pre) {
    setShareState('signing')
    setShareError('')
    // The receipt the pre-signed note quotes was signed and HELD before the
    // payment (summaryReceipt.js, `publish: false`); it goes on the relays
    // now, ahead of the note. If no relay takes it, the quote would point at
    // nothing — so the pre-signed note is dropped and `handleShare` signs a
    // fresh one from live leg state, minting again on the way.
    if (pre.receipt) {
      const landed = await publishReceipt(pre.receipt)
      if (cancelledRef.current) return
      if (!landed) {
        presignedRef.current = null
        setShareState('idle')
        return handleShare()
      }
    }
    const event = pre.event
    try {
      const published = await publishSignedKindOne(event)
      void ingestBoostNote(event, published, episode)   // same rule as handleShare
      if (cancelledRef.current) return
      setShareState('shared')
    } catch (e) {
      console.warn('[lb] publishing the pre-signed note failed', e?.message || e)
      if (cancelledRef.current) return
      // ⚠️ Dropped, so the retry button signs a FRESH note rather than
      // re-publishing this one. By the time a donor presses it the leg state
      // may have moved, and a stale pre-signed event cannot reflect that.
      presignedRef.current = null
      setShareError(e?.message || 'Couldn\u2019t post the note. Your boost still went through.')
      setShareState('error')
    }
  }

  /**
   * ⚠️ A CLEAN BOOST PUBLISHES ITS NOTE BY ITSELF, ON BOTH ROUTES. Reed's call,
   * 2026-08-21, correcting the version that auto-published only the bot route:
   * *"shouldn't the opt-in to share be enough?"*
   *
   * It is, and the argument for the exception does not survive contact with the
   * form. The press was kept on the donor path because a signer prompt has to
   * be ASKED for, an approval dialog arriving unannounced after a payment being
   * worse than a button. But the ask now happens in the form, one field above
   * the amount: leaving the private box unchecked IS the request. A second
   * press afterwards asks the same question twice and reads as the first answer
   * not having counted.
   *
   * ⚠️ IT STILL FIRES ONLY WHERE THE PRESS COULD NOT HAVE CHANGED THE ANSWER:
   * no split FAILED, the watcher has had its turn and nothing is still being
   * checked. A failed split is exactly the state in which the donor may still
   * retry and change what the note should say, so that gets the button. That
   * is the "reports what settled" rule with the press removed from every case
   * where it was ceremony.
   *
   * ⚠️ AN UNCERTAIN LEG NO LONGER HOLDS THE NOTE BACK (Reed's call,
   * 2026-11-11). It can never be retried from here, so the press beside it
   * changed nothing; and holding the note, then publishing it short, told the
   * network a split had not been paid when the donor's own node showed it
   * had. Beside at least one confirmed split it counts (`landedCount`), and a
   * boost with nothing failed goes out at the amount typed once the
   * ninety-second watch is over. With nothing confirmed at all the wallet may
   * be offline, `landedCount` stays at zero, and nothing publishes; unless
   * the booster says their wallet shows the payments (`attested`), which makes
   * them count and brings the boost through this same effect.
   *
   * The one thing this costs is that a NIP-07 or NIP-46 signer prompt now
   * arrives without a press behind it. It is not unannounced — the donor asked
   * for the note in the form — and the screen names what it is waiting for. A
   * signer that times out lands in `shareState === 'error'`, which offers the
   * press back.
   *
   * `autoSharedRef` is what stops a late-settling leg from firing a second
   * publish. `shareState` latches at 'shared' as well, so one boost publishes
   * at most one note either way.
   */
  const autoSharedRef = useRef(false)
  useEffect(() => {
    if (phase !== 'done' || noteRoute === 'none') return
    if (autoSharedRef.current || shareState !== 'idle') return
    if (!watchSettled || stillChecking || landedSats <= 0) return
    if (activeCount === 0 || landedCount !== activeCount) return
    autoSharedRef.current = true
    // ⚠️ THE IDENTITY IS RE-CHECKED HERE, NOT ASSUMED. A pre-signed note claims
    // the full typed amount with no shortfall line, which is true only if no
    // attempted leg failed. `landedCount === activeCount` is already
    // established above; this adds the figure itself, because a leg that paid
    // a different amount than it was allocated would satisfy the count and not
    // the total.
    const pre = presignedRef.current
    if (pre && pre.sats === landedSats && pre.legs === activeCount) {
      publishPresigned(pre)
      return
    }
    // It did not hold, or there was nothing pre-signed. `handleShare` signs
    // fresh from live leg state, which is the accurate version by construction.
    presignedRef.current = null
    handleShare()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, noteRoute, watchSettled, stillChecking, landedCount, activeCount, landedSats, paidSats, shareState])

  /**
   * ⚠️ THE WALLET GATE LIVES HERE NOW, NOT IN FRONT OF THE MODAL (D13). It ran
   * inside `openExternalBoost` until Phase 2, so a visitor who pressed Boost
   * was asked to paste an NWC connection string before seeing what they were
   * boosting or what it would cost. Compose first, pay second.
   *
   * ⚠️ THE RESUME IS THE EFFECT BELOW, NOT A CALLBACK AND NOT A pendingAction.
   * `WalletConnectModal` opens OVER this one (z-[78/79] against z-[70/71]), so
   * this modal stays mounted with its state intact and there is nothing to
   * save or restore; re-entering `openExternalBoost` to resume would mount a
   * second modal over the first. What resumes the boost is this component's
   * own `wallet.onChange` subscription seeing a wallet arrive.
   */
  const payStartedRef = useRef(false)
  const [awaitingWallet, setAwaitingWallet] = useState(false)
  /* ⚠️ A SAVED WALLET THAT DID NOT ANSWER IS NOT A DEAD END (onlyboosts#6,
   * reported 2026-12-21, fixed 2026-12-23). A listener's saved connection (a
   * phone wallet) opened and the wallet behind it never answered; the only way
   * on was Boost again, which asked the same wallet again, so they boosted the
   * episode from another app three minutes later. A press that finds no wallet opens the
   * connect modal; a press that finds a remembered one that stays silent
   * used to say so in a toast and stop. Now the reason stays here, above the
   * Boost button, with "Connect a different wallet" beside it. A wallet
   * connected from there lands through the resume effect below, the same as
   * any other, so this adds no second way into `startPay`. The sentence is
   * still walletMessages.js's. */
  const [walletStalled, setWalletStalled] = useState('')

  async function handleBoost() {
    setError('')
    setWalletStalled('')
    const sats = parseInt(amount, 10)
    if (!Number.isFinite(sats) || sats < minSats) { setError(minSatsMessage); return }
    if (sats > MAX_SATS) { setError(`Max ${MAX_SATS.toLocaleString()} sats per boost.`); return }
    // The clip is still being made, or the message with it would not fit.
    if (voiceBusy || voiceUploading) return
    if (messageOver) { setError(`Your message is ${messageBytes - MAX_MESSAGE_BYTES} over the ${MAX_MESSAGE_BYTES} a boost can carry with the voice message. Shorten it, or remove the clip.`); return }

    if (!wallet.isReady()) {
      // Fire and forget. It either unlocks a remembered wallet (in which case
      // the effect below picks the boost straight back up), opens the connect
      // modal, or reports a stalled extension in a toast. Its promise is
      // deliberately not the resume signal: a second path into `startPay`
      // would be a second way to pay twice.
      setAwaitingWallet(true)
      let ready = false
      try { ready = await onRequestWallet?.() } catch {}
      if (!ready && !wallet.isReady()) {
        const status = wallet.getStatus()
        if (status.remembered) setWalletStalled(rememberedWalletMessage(status, 'press Boost again'))
      }
      return
    }
    startPay(sats)
  }

  /**
   * ⚠️ THE DONOR'S SIGNATURE IS ASKED FOR AT THE PRESS, NOT AFTER THE PAYMENT.
   * Reed's call, 2026-08-21, from watching it land: *"the prompt to publish the
   * note from the signer was awkwardly late."* It was. Auto-publishing at the
   * end put an approval dialog on screen up to a minute after the donor thought
   * they were done, with nothing on screen having asked for it.
   *
   * ⚠️ AND IT DOES NOT REOPEN THE PHASE 0 BUG, BECAUSE OF ONE IDENTITY.
   * `distributeSats` floors every leg and then hands the remainder back a sat
   * at a time, so **the legs it will attempt sum to exactly the typed amount**
   * (a leg allocated zero is skipped and contributes zero). So a note signed now
   * for the full amount, with no shortfall line, is precisely correct in one
   * case: every attempted leg pays. The publish step re-checks that identity
   * and **discards this note if it does not hold**, falling back to the button,
   * which signs fresh against live leg state.
   *
   * So the rule survives intact: *the note reports what settled.* What changed
   * is that the common case is signed in advance rather than after, and the
   * uncommon case still cannot publish a stale figure.
   *
   * Nothing here is fatal. A declined prompt, a signer timeout, a dismissed
   * extension — all leave `presignedRef` null, the boost proceeds regardless
   * (the payment was never contingent on it) and the done screen offers the
   * press. **A boost must never fail because a note could not be signed.**
   */
  async function presignNote(sats, sentMessage = expandedMessage) {
    presignedRef.current = null
    if (noteRoute !== 'donor') return
    const plan = distributeSats(sats, recipients, totalWeight)
    const projected = plan.filter((l) => l.sats > 0).length
    if (projected === 0) return
    // Signed in advance for the case where every split pays, so the song is
    // in it exactly when the song has a split to pay.
    const songProjected = !!episode?.song && plan.some((l) => l.sats > 0 && l.recipient?.group === 'track')
    try {
      // The receipt for the typed amount, signed now (a second prompt, before
      // the note's) and held unpublished until the pre-signed note is about to
      // go out — which is only when every leg paid exactly this figure, or
      // the booster said they paid one by QR ("I paid this invoice", Reed's
      // call 2026-12-06: those sats are on the receipt by their word, not by
      // a settlement this page saw). Declined or failed, the note is still
      // signed, quoting nothing.
      const minted = donation ? null : await mintSummaryReceipt({
        paidSats: sats, refs: receiptRefs(), as: 'self', publish: false,
      })
      if (cancelledRef.current) return
      const template = noteTemplate({
        paidSats: sats,
        receipt: minted?.quote || null,
        // Equal on purpose: a pre-signed note is only ever published when
        // nothing fell short, so it must carry no shortfall line.
        legsPaid: projected,
        legsTotal: projected,
        // The message as `startPay` composed it: with the voice clip's link,
        // which this render's `expandedMessage` does not hold yet.
        message: sentMessage,
        mentionPubkeys,   // presign runs on the donor route alone
        senderName: '',
        showTitle: episode?.showTitle,
        episodeTitle: episode?.episodeTitle,
        podcastGuid: episode?.podcastGuid,
        itemGuid: episode?.itemGuid,
        bmbUrl: noteLink,
        song: songProjected ? episode.song : null,
        artist: episode?.artist || null,
        playlistGuid: episode?.playlistGuid || null,
      })
      const signed = await signKindOneShareWithUser(template)
      if (cancelledRef.current) return
      presignedRef.current = { event: signed, sats, legs: projected, receipt: minted?.event || null }
    } catch (e) {
      console.warn('[lb] pre-sign declined or failed; the note falls back to a press', e?.message || e)
    }
  }

  async function startPay(sats) {
    if (payStartedRef.current) return
    payStartedRef.current = true
    setPayPending(true)
    setAwaitingWallet(false)

    // ⚠️ THE VOICE CLIP GOES UP FIRST, BEFORE THE NOTE IS SIGNED AND BEFORE
    // ANY PAYMENT: its link is part of the message both carry. A failed upload
    // stops here with nothing paid and the form as it was. Boosting as
    // yourself signs the upload (kind 24242) with your key; Anon and
    // signed-out boosts use a throwaway key, never the site's, so the upload
    // carries no npub the boost does not. The answered link must name the
    // bytes sent (`voiceClipHash`) or it never reaches a payment. One upload
    // per clip: a second press after a failed payment start reuses it.
    let sentMessage = expandedMessage
    const clip = hasClip ? voiceClipRef.current : null
    if (clip) {
      let clipUrl = voiceSent?.blob === clip.blob ? voiceSent.url : ''
      if (!clipUrl) {
        setVoiceUploading(true)
        try {
          // Closed while the signer was asking: nothing is sent.
          const up = await uploadBlob(clip.blob, { throwaway: !usingProfile, content: 'Upload voice boost', isCancelled: () => cancelledRef.current })
          if (voiceClipHash(up.url) !== up.sha256) throw new Error('the server answered with an unexpected address')
          clipUrl = up.url
          setVoiceSent({ blob: clip.blob, url: clipUrl })
        } catch (e) {
          console.warn('[lb] voice upload failed', e?.message || e)
          if (!cancelledRef.current) {
            setError(`Your voice message couldn\u2019t be uploaded (${e?.message || 'unknown error'}). Nothing was paid. Press Boost to try again, or remove the clip to boost without it.`)
          }
          payStartedRef.current = false
          setPayPending(false)
          return
        } finally {
          setVoiceUploading(false)
        }
      }
      sentMessage = withVoice(wordsAndGif, clipUrl)
      // The form held the placeholder's length, which is the link's; this
      // cannot be over unless something above has changed shape.
      if (utf8Bytes(sentMessage) > MAX_MESSAGE_BYTES) {
        setError(`Your message is ${utf8Bytes(sentMessage) - MAX_MESSAGE_BYTES} over the ${MAX_MESSAGE_BYTES} a boost can carry with the voice message. Shorten it, or remove the clip.`)
        payStartedRef.current = false
        setPayPending(false)
        return
      }
    }
    if (cancelledRef.current) return

    // ⚠️ BEFORE THE PAYMENT, AND AWAITED. Two prompts back to back is the
    // checkout shape a donor expects; a signer prompt arriving after the sats
    // have gone is the thing being fixed. It cannot fail the boost.
    await presignNote(sats, sentMessage)
    if (cancelledRef.current) return

    // Seed one pending row per recipient so the list renders immediately.
    // ⚠️ A SPLIT OWED NOTHING IS NEVER ON THE LIST (Reed, 2026-12-28): a
    // weight of zero (the show's legs under a 100% song window) is seeded
    // SKIPPED, the state the payer gives it anyway, so it never shows as a
    // pending row that then vanishes. A small share is not zero; it gets a sat.
    setLegs(recipients.map((r) => ({ status: r?.splitWeight > 0 ? STATUS.PENDING : STATUS.SKIPPED })))
    setPhase('sending')
    boostRef.current = { uuid: newBoostUuid(), totalSats: sats, totalWeight }

    let result
    try {
      result = await payExternalBoost({
        boost: boostRef.current,
        recipients,
        totalWeight,
        totalSats: sats,
        message: sentMessage,
        senderName: wireSenderName,
        senderPubkey: wireSenderPubkey,
        meta: {
          showTitle: episode?.showTitle,
          episodeTitle: episode?.episodeTitle,
          podcastGuid: episode?.podcastGuid,
          itemGuid: episode?.itemGuid,
          feedUrl: episode?.feedUrl,
          boostLink: episode?.bmbUrl,
          ...songMeta,
        },
        // ⚠️ A DONATION SKIPS THE BOOSTBOX DESCRIPTOR. That descriptor exists so
        // a PODCASTER's Helipad can resolve who boosted them and for what; on a
        // donation the recipient is OnlyBoosts, so there is no third party to
        // inform and the record would be metadata about ourselves, spending the
        // rate budget to say nothing.
        donation,
        lnurlCache,
        onLeg: (i, legState) => updateLeg(i, legState),
      })
    } catch (e) {
      setError(e?.message || 'Boost failed to start')
      setPhase('form')
      payStartedRef.current = false
      setPayPending(false)
      return
    }
    if (cancelledRef.current) return
    setPhase('done')
  }

  // The resume. Keyed on the wallet actually being connected rather than on
  // whatever `onRequestWallet` reported, so a connection made in the modal, an
  // at-rest unlock and a wallet connected in another tab all land the same way.
  useEffect(() => {
    if (!awaitingWallet || !walletStatus.connected) return
    if (phase !== 'form' || payStartedRef.current) return
    // A clip still being made, or a message over the limit with one, waits
    // for the next press rather than paying from the background.
    if (voiceBusy || voiceUploading || messageOver) { setAwaitingWallet(false); return }
    const sats = parseInt(amount, 10)
    if (!Number.isFinite(sats) || sats < minSats || sats > MAX_SATS) { setAwaitingWallet(false); return }
    startPay(sats)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awaitingWallet, walletStatus.connected, phase, voiceBusy, voiceUploading, messageOver])

  /**
   * Re-pay a leg. ⚠️ FAILED ONLY — see canRepayLeg. There is deliberately no
   * branch here for an unconfirmed leg: the version of this function that had
   * one decided it was "safe to re-pay" off a LUD-21 `settled: false`, which
   * is not a statement that the payment failed, and a recipient was paid
   * twice as a result.
   */
  async function handleRepay(index) {
    const recipient = recipients[index]
    const leg = legs[index]
    if (!recipient || !leg) return
    if (!canRepayLeg(recipient, leg)) return
    if (shareState === 'shared' || shareState === 'signing') return
    // See repayingRef: never while a Retry of this leg is already running, and
    // never once an invoice for it is, or is about to be, in another wallet.
    if (repayingRef.current.has(index) || qrLockRef.current.has(index) || legsRef.current[index]?.qr) return
    if (!wallet.isReady()) {
      updateLeg(index, { status: STATUS.FAILED, error: 'Wallet not connected' })
      setRetried((p) => ({ ...p, [index]: true }))
      return
    }
    repayingRef.current.add(index)
    // Where this attempt ended, read off the library's own reports; a second
    // clean decline is what opens the other-wallet offer on the row.
    let last = null
    let lastLeg = leg
    updateLeg(index, { status: STATUS.PAYING, error: null, qrError: null })
    try {
      await payExternalBoost({
        boost: boostRef.current,
        recipients: [recipient],
        totalWeight: recipient.splitWeight || 1,
        totalSats: leg.sats || 0,
        message: expandedMessage,
        senderName: wireSenderName,
        senderPubkey: wireSenderPubkey,
        meta: {
          showTitle: episode?.showTitle, episodeTitle: episode?.episodeTitle,
          podcastGuid: episode?.podcastGuid, itemGuid: episode?.itemGuid, feedUrl: episode?.feedUrl, boostLink: episode?.bmbUrl,
          ...songMeta,
        },
        donation,
        // A leg that failed at the LNURL step has a null cache entry, so a
        // retry re-fetches it live; one that failed at the payment reuses the
        // metadata it already had. Both are what the retry wants.
        lnurlCache,
        onLeg: (_i, ls) => {
          last = ls?.status || last
          lastLeg = { ...lastLeg, ...ls, sats: leg.sats }
          updateLeg(index, { ...ls, sats: leg.sats })
          // ⚠️ IN THE SAME TICK AS THE STATUS, so the two land in one render.
          // An unconfirmed split counts toward the note now, and a Retry that
          // ends unconfirmed can be the last thing the note was waiting on;
          // marked a moment later, the note would go out before the watch
          // below had started.
          if (ls?.status === STATUS.UNCERTAIN) setChecking((p) => ({ ...p, [index]: true }))
        },
      })
    } catch (e) {
      // ⚠️ Never downgrade a leg that already reported in. payExternalBoost
      // throws only on its own pre-flight validation, so today this cannot
      // clobber anything — but `onLeg` writes leg state on the way through, and
      // turning an UNCERTAIN leg into a FAILED one hands it back a re-pay
      // button it must not have.
      const cur = legsRef.current[index]?.status
      if (cur === STATUS.PAID) {
        if (!cancelledRef.current) setChecking((p) => ({ ...p, [index]: false }))
        last = STATUS.PAID
      } else if (cur === STATUS.UNCERTAIN) {
        // Left unconfirmed: it gets the watch below, which clears the check.
        last = STATUS.UNCERTAIN
      } else {
        updateLeg(index, { status: STATUS.FAILED, error: e?.message || 'Retry failed' })
        last = STATUS.FAILED
      }
    } finally {
      repayingRef.current.delete(index)
    }
    if (last === STATUS.FAILED && !cancelledRef.current) setRetried((p) => ({ ...p, [index]: true }))
    // A retried split that the wallet did not answer for gets the watch the
    // first pass's splits get (the done-phase effect runs once, on the phase).
    // It looks and never pays; a split with nothing to ask is released at once.
    if (last === STATUS.UNCERTAIN && !cancelledRef.current) {
      let res = null
      try {
        if (legIsCheckable(lastLeg)) res = await confirmLegSettled(lastLeg, { deadlineMs: WATCH_MS, intervalMs: 3000 })
      } catch { /* learned nothing; the split stays unconfirmed */ }
      if (cancelledRef.current) return
      if (res) applyCheck(updateLeg, index, res)
      // The wallet's explicit `failed` makes the split FAILED again, and a
      // Retry that ends there opens the other-wallet offer like any other.
      if (res === 'failed') setRetried((p) => ({ ...p, [index]: true }))
      setChecking((p) => ({ ...p, [index]: false }))
    }
  }

  /**
   * Ask a failed split's recipient for a fresh invoice and put it on screen
   * for another wallet (QrPanel). Pays nothing itself.
   *
   * ⚠️ `FAILED` ONLY, the same line Retry is held to and for the same reason:
   * it is the one status that says the connected wallet sent nothing. The
   * status is read off `legsRef`, not the render's `legs`, so a leg that
   * moved since the last paint is judged on where it is now.
   *
   * ⚠️ FROM HERE ON THE LEG CAN NEVER BE RETRIED. The lock is taken before
   * the request and released only if no invoice came back; once one is on
   * screen `leg.qr` closes `canRepayLeg` for good, because the page cannot
   * know whether a wallet it has never seen has paid it.
   *
   * The invoice is built by the same code a first attempt uses, with the
   * boost's own id and total (`boostRef`), so the recipient's Helipad gets
   * the message and files the split under the boost it belongs to. A split
   * that reached keysend on the first pass is asked for an invoice here: a
   * keysend has no invoice, and the address is still the recipient's own.
   */
  async function handleQr(index) {
    const recipient = recipients[index]
    const leg = legsRef.current[index]
    if (!recipient || !leg) return
    if (recipient.type !== 'lnaddress') return
    if (leg.status !== STATUS.FAILED || leg.qr) return
    if (shareState === 'shared' || shareState === 'signing') return
    if (repayingRef.current.has(index) || qrLockRef.current.has(index)) return
    qrLockRef.current.add(index)
    setQrBusy((p) => ({ ...p, [index]: true }))
    updateLeg(index, { qrError: null })
    try {
      const got = await requestLegInvoice({
        recipient,
        sats: leg.sats || 0,
        message: expandedMessage,
        senderName: wireSenderName,
        senderPubkey: wireSenderPubkey,
        meta: {
          showTitle: episode?.showTitle, episodeTitle: episode?.episodeTitle,
          podcastGuid: episode?.podcastGuid, itemGuid: episode?.itemGuid, feedUrl: episode?.feedUrl, boostLink: episode?.bmbUrl,
          ...songMeta,
        },
        donation,
        lnurlCache,
        boost: boostRef.current,
      })
      // The string is about to become a QR code and a `lightning:` link, so
      // it is held to an invoice's alphabet here as well as in the fetch.
      if (!/^ln[a-z0-9]+$/i.test(got?.invoice || '')) throw new Error('That didn’t come back as a Lightning invoice.')
      updateLeg(index, { qr: { invoice: got.invoice, verifyUrl: got.verifyUrl, paymentHash: got.paymentHash }, error: null, qrError: null })
    } catch (e) {
      qrLockRef.current.delete(index)
      // ⚠️ `qrError`, NOT `error`: the row's own sentence is the connected
      // wallet's reason and stays; this one is drawn under the button, so a
      // press that got nowhere always changes the screen.
      updateLeg(index, { qrError: e?.message || 'No invoice came back.' })
    } finally {
      if (!cancelledRef.current) setQrBusy((p) => ({ ...p, [index]: false }))
    }
  }

  /**
   * "I paid this invoice": the booster's word for a split paid by QR that the
   * page could not see (QrPanel). Pays nothing. It moves exactly what a
   * settled verify URL would (`onQrSettled`), plus `selfReported`, so the
   * row, the totals and the note all follow, and a boost it completes posts
   * its note through the ordinary auto-publish.
   *
   * ⚠️ READ OFF `legsRef` AND HELD TO THE PANEL'S OWN CONDITIONS: a FAILED
   * leg with an invoice on screen, and a note not yet going out. Once the
   * note is signing its figure is fixed, and the panel has withdrawn the
   * invoice; a press then would change a row beside a note that says
   * otherwise.
   */
  function handleSelfReport(index) {
    const leg = legsRef.current[index]
    if (!leg || leg.status !== STATUS.FAILED || !leg.qr) return
    if (shareState === 'shared' || shareState === 'signing') return
    updateLeg(index, { status: STATUS.PAID, viaQr: true, selfReported: true, error: null, paymentHash: leg.qr.paymentHash || null, verifyUrl: leg.qr.verifyUrl || null })
  }

  /** Look at an unconfirmed leg again. Pays nothing and can never pay anything;
   *  it asks the wallet about the ORIGINAL payment hash and re-polls the
   *  invoice's verify URL, so the worst outcome is learning nothing new. */
  async function handleCheck(index) {
    const recipient = recipients[index]
    const leg = legs[index]
    if (!canCheckLeg(recipient, leg)) return
    if (shareState === 'shared' || shareState === 'signing' || checking[index]) return
    setChecking((prev) => ({ ...prev, [index]: true }))
    try {
      const res = await confirmLegSettled(leg, { deadlineMs: RECHECK_MS, intervalMs: 3000 })
      if (cancelledRef.current) return
      applyCheck(updateLeg, index, res)
    } finally {
      if (!cancelledRef.current) setChecking((prev) => ({ ...prev, [index]: false }))
    }
  }

  const isMusicFeed = episode?.medium === 'music'
  // A playlist (a musicL feed, round three, 2026-12-19): its own boost, with
  // no item, says "Boost playlist". Only the words; the subject's value block
  // and the note are the album-level boost's exactly.
  const isPlaylistFeed = /^musicl$/i.test(String(episode?.medium || ''))
  const boostNoun = episode?.song ? 'song'
    : episode?.itemGuid ? ((isMusicFeed || isPlaylistFeed) ? 'song' : 'episode')
    : (isPlaylistFeed ? 'playlist' : isMusicFeed ? 'album' : 'show')
  // ⚠️ ONE COPY TABLE, THE SAME PATTERN THE FEED RENDERERS USE. The donation
  // and the boost are one flow with one subject swapped, so the wording is a
  // lookup rather than a branch scattered through the markup. Anything that
  // differs beyond these strings is a sign the subjects have really diverged.
  const copy = donation
    ? {
        header: '⚡ Donate to OnlyBoosts',
        subject: 'OnlyBoosts',
        subjectNote: 'Every sat goes to the site. There are no other splits.',
        noteHint: 'Posts a note saying you donated to OnlyBoosts. It carries no podcast tags, so it does not appear in the boost feeds.',
      }
    : {
        // A song's own Boost button (the chapters list, the player bar) opens
        // this screen with `episode.song`; the screen is then about the song.
        // ⚠️ THE NOUN IS THE SUBJECT'S, NOT THE PODCAST'S (Reed, 2026-12-16:
        // "Boost episode" on a song was left over from a podcasts-only site).
        // A music feed's own item is a song and the feed an album; with no
        // item the boost is the show's or the album's. `episode.medium` is the
        // feed's, which every caller passes.
        header: `⚡ Boost ${boostNoun}`,
        subject: episode?.showTitle || '',
        subjectNote: '',
        noteHint: '',
      }
  const headerTitle = copy.header
  // The picker belongs to the form and to nothing after it: once a payment
  // starts the message is spent, and the card must never sit inert under it.
  const pickingGif = gifOpen && hasValue && phase === 'form'
  // "Delivered" is said only where every split was seen to land; a split the
  // booster marked paid (`selfReported`) makes the boost "sent".
  const allPaid = phase === 'done' && activeCount > 0 && paidCount === activeCount
    && !legs.some((l) => l?.status === STATUS.PAID && l.selfReported)
  // Nothing failed, and what is not confirmed counts: a success, said as one
  // (see the calm row in LegRow). "Sent" rather than "delivered", because
  // delivered is the word for a boost every split of which was seen to land.
  const allSent = phase === 'done' && !allPaid && watchSettled && !stillChecking
    && activeCount > 0 && landedCount === activeCount

  // ⚠️ THE BOOSTER MAY VOUCH FOR WHAT THE WALLET NEVER CONFIRMED (Reed's
  // call, 2026-11-12). Offered only where the unconfirmed splits do not
  // already count, which is a boost with nothing the connected wallet
  // confirmed, and only once the watch has had its turn. The press sets
  // `attested` and nothing else: no split changes status, nothing is paid,
  // and the note then follows the ordinary path (it publishes itself with
  // nothing failed, and stops for the Post press beside a failed split).
  const canAttest = phase === 'done' && noteRoute !== 'none' && watchSettled && !stillChecking
    && !attested && unconfirmedCount > 0 && !unconfirmedCounted
    && shareState !== 'signing' && shareState !== 'shared'
  const attestPosts = paidCount + unconfirmedCount === activeCount
  const attestClaim = unconfirmedCount === 1 ? 'It went through in my wallet' : `All ${unconfirmedCount} went through in my wallet`
  const attestLabel = attestPosts ? `${attestClaim}, post my ${donation ? 'donation' : 'boost'}` : attestClaim
  // The QR panel's "I paid this invoice" says so too when it is the press
  // that completes the boost: the one split not yet counted, so the
  // auto-publish follows it (see handleSelfReport).
  const selfReportPosts = phase === 'done' && noteRoute !== 'none' && shareState === 'idle' && !autoSharedRef.current
    && watchSettled && !stillChecking && landedCount + 1 === activeCount
  const selfReportLabel = selfReportPosts ? `I paid this invoice, post my ${donation ? 'donation' : 'boost'}` : 'I paid this invoice'

  // ⚠️ THE SUMMARY MUST NOT TELL THE DONOR TO RE-SEND A LEG WE CANNOT PROVE
  // UNPAID. It used to say "Retry any that didn't", which on an unconfirmed
  // leg was advice to pay twice. So the three states are named separately: a
  // leg still being checked is not a shortfall yet, a re-payable leg is one
  // the wallet declined, and an unconfirmed one points at the wallet.
  const repayableCount = visibleLegs.filter(({ r, leg }) => canRepayLeg(r, leg)).length
  const qrOpenCount = visibleLegs.filter(({ leg }) => leg?.status === STATUS.FAILED && !!leg?.qr).length
  // Failed on the recipient's side with nothing the donor can press; the row
  // carries the reason, and the line must not send them to their wallet.
  const unpayableCount = visibleLegs.filter(({ leg }) => leg?.status === STATUS.FAILED && !leg?.qr && !!leg?.unpayable).length
  let tail
  let onlyUnpayable = false
  // ⚠️ Calm while the watcher runs. This line is the loudest thing on the
  // screen, and a leg that is merely slow is not a shortfall yet. See
  // CHECK_STAGES.
  const checkingCount = Object.values(checking).filter(Boolean).length
  if (stillChecking) tail = checkingCount === 1 ? 'Still confirming the last one.' : 'Still confirming the rest.'
  else if (repayableCount > 0) tail = 'Retry any that were declined.'
  else if (qrOpenCount > 0) tail = 'Pay the open invoice below to finish it.'
  else if (unconfirmedCount > 0) tail = 'Check your wallet before sending anything again; this may already have gone through.'
  else if (unpayableCount > 0) {
    onlyUnpayable = true
    tail = unpayableCount === 1 ? 'One recipient could not take the payment; the reason is below.' : 'Some recipients could not take the payment; the reasons are below.'
  }
  else tail = 'Check your wallet for the rest.'
  // While the watcher runs the count is the confirmed one, since the splits
  // being confirmed are the subject of the sentence. Afterwards it is the
  // landed one, so the only splits the line counts against the boost are the
  // ones that failed.
  let summaryLine
  if (landedCount === 0) summaryLine = onlyUnpayable ? `Nothing was sent. ${tail}` : `Nothing confirmed yet. ${tail}`
  else if (stillChecking) summaryLine = `${paidCount - legs.filter((l) => l?.status === STATUS.PAID && l.selfReported).length} of ${activeCount} splits confirmed. ${tail}`
  else summaryLine = `${landedCount} of ${activeCount} splits sent. ${tail}`

  return (
    <>
      <div className={`fixed inset-0 bg-[var(--scrim,rgba(11,58,82,0.55))] z-[70] transition-opacity duration-200 ${visible ? 'opacity-100' : 'opacity-0'}`} aria-hidden="true" />
      <div className="fixed inset-0 z-[71] flex items-center justify-center p-3 sm:p-4 overflow-hidden" role="dialog" aria-label={headerTitle}>
        <div className={`relative bg-[var(--modal-bg,#f4fafd)] border border-[var(--modal-line,#b9d4e6)] rounded-lg w-full max-w-lg max-h-[calc(100dvh-1.5rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col shadow-[0_24px_60px_-12px_rgba(11,58,82,0.28),0_0_0_1px_rgba(11,58,82,0.06)] transition-[opacity,transform] duration-200 ${visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2'} ${pickingGif ? 'min-h-[min(36rem,calc(100dvh-1.5rem))]' : ''}`}>
          {/* `inert` on the two halves of the form while the GIF picker lies
              over them: nothing under it takes a tab stop, a tap or a screen
              reader's cursor. An empty string, because React 18 drops a
              boolean on an attribute it does not know. */}
          <div inert={pickingGif ? '' : undefined} className="flex items-center justify-between px-4 sm:px-6 py-4 border-b border-[var(--modal-line,#b9d4e6)] shrink-0">
            <h2 className="text-base font-semibold text-[var(--ink,#0f2733)] font-[family-name:var(--font-display,'Playfair_Display',Georgia,serif)]">{headerTitle}</h2>
            <button onClick={guardedClose} className="text-[var(--muted,#5a7488)] hover:text-[var(--ink,#0f2733)] transition-colors text-lg leading-none" aria-label="Close">✕</button>
          </div>

          {/* And while a voice clip uploads: the message is final from the
              press, so nothing in the form may change under the upload. */}
          <div inert={pickingGif || voiceUploading ? '' : undefined} className="px-4 sm:px-6 py-5 space-y-4 flex-1 min-h-0 overflow-y-auto">
            {/* A song's boost names the song first, then the episode it was
                heard on, then how the feed divides it (Reed, 2026-11-25: the
                screen should say plainly which one is being boosted). */}
            {!donation && episode?.song && (
              <div className="text-xs text-[var(--muted,#5a7488)] leading-snug">
                <span className="font-semibold text-[var(--ink,#0f2733)]">
                  ♪ {episode.song.title || 'This song'}{episode.song.artist ? ` - ${episode.song.artist}` : ''}
                </span>
                <span className="block mt-0.5">
                  on {episode?.episodeTitle ? <span className="italic">"{episode.episodeTitle}"</span> : 'this episode'}{copy.subject ? ` (${copy.subject})` : ''}
                </span>
                <span className="block mt-0.5">{fmtPct(episode.song.pct)} to the song, {fmtPct(100 - episode.song.pct)} to the show</span>
              </div>
            )}
            {copy.subject && !(!donation && episode?.song) && (
              <div className="text-xs text-[var(--muted,#5a7488)] leading-snug">
                <span className="font-semibold text-[var(--ink,#0f2733)]">{copy.subject}</span>
                {!donation && episode?.episodeTitle && <span className="block italic mt-0.5">"{episode.episodeTitle}"</span>}
                {copy.subjectNote && <span className="block mt-0.5">{copy.subjectNote}</span>}
              </div>
            )}

            {!hasValue && (
              <div className="space-y-3 text-center py-2">
                <p className="text-sm text-[var(--muted,#5a7488)]">{donation ? "OnlyBoosts' own Lightning address isn't configured, so there's nothing to donate to." : `This ${boostNoun} doesn't have a Podcasting 2.0 value block, so there's no split to boost to.`}</p>
                <button onClick={requestClose} className="px-4 py-2 rounded-lg bg-[var(--modal-inset,#e6f1f9)] hover:bg-[var(--border,#cfe2ee)] text-sm text-[var(--ink,#0f2733)] transition-colors">Close</button>
              </div>
            )}

            {hasValue && phase === 'form' && (
              <>
                <div>
                  <div className="flex items-baseline justify-between gap-2 mb-1.5">
                    <label htmlFor="ob-boost-amount" className="block text-xs font-medium text-[var(--muted,#5a7488)]">Amount (sats)</label>
                    {/* The member's own presets (Reed, 2026-12-12). Signed in
                        only: they are saved with the account. */}
                    {signedIn && user?.pubkey && !editingPresets && (
                      <button type="button"
                        onClick={() => { setPresetDraft([...presets]); setPresetNew(''); setPresetError(''); setEditingPresets(true) }}
                        className="bg-transparent p-0 text-xs font-medium text-[var(--muted,#5a7488)] underline decoration-[color:var(--modal-line,#b9d4e6)] underline-offset-2 hover:text-[var(--ink,#0f2733)] hover:decoration-[color:var(--ink,#0f2733)]">
                        Edit
                      </button>
                    )}
                  </div>
                  {/* The presets come first because they are the fast path and
                      the field is the fallback, not the other way round. A
                      pressed preset stays lit, so the row doubles as the
                      current-value readout for the common case. */}
                  {editingPresets ? (
                    /* ADD ONE, REMOVE ONE (Reed, 2026-12-12, after a grid of
                       twelve boxes: "how about it just lets you add one").
                       The amounts as the row shows them, smallest first, each
                       with its ×; one field to add another. The limit is said
                       only when someone reaches it. The field is 16px on a
                       phone so iOS does not zoom into it. */
                    <div className="mb-2 rounded-lg border border-[var(--modal-line,#b9d4e6)] bg-[var(--modal-inset,#e6f1f9)] p-2.5 space-y-2">
                      <div className="flex flex-wrap items-center gap-x-1 gap-y-1">
                        {presetDraft.map((n) => (
                          <span key={n} className="inline-flex items-center pl-1.5 text-sm font-semibold tabular-nums text-[var(--ink,#0f2733)]">
                            {n.toLocaleString()}
                            <button type="button" aria-label={`Remove ${n.toLocaleString()}`}
                              onClick={() => { setPresetDraft(removeBoostAmount(presetDraft, n)); setPresetError('') }}
                              className="ml-0.5 inline-flex items-center justify-center w-6 h-6 rounded bg-transparent text-[var(--muted,#5a7488)] hover:text-[var(--danger,#b3261e)]">
                              ×
                            </button>
                          </span>
                        ))}
                        {!presetDraft.length && <span className="text-xs text-[var(--muted,#5a7488)]">No amounts. Add one below.</span>}
                      </div>
                      <div className="flex gap-1.5">
                        <input type="text" inputMode="numeric" pattern="[0-9]*" autoComplete="off"
                          aria-label="Add an amount" placeholder="Add an amount"
                          value={presetNew}
                          onChange={(e) => { setPresetNew(e.target.value.replace(/[^0-9]/g, '')); setPresetError('') }}
                          onKeyDown={(e) => {
                            // Enter adds to the list here and does nothing else: there is
                            // no form, so it cannot reach the boost.
                            if (e.key !== 'Enter') return
                            e.preventDefault()
                            const r = addBoostAmount(presetDraft, presetNew)
                            if (r.error) { setPresetError(r.error); return }
                            setPresetDraft(r.amounts); setPresetNew(''); setPresetError('')
                          }}
                          className="min-w-0 flex-1 bg-[var(--modal-field,#ffffff)] border border-[var(--modal-line,#b9d4e6)] rounded-md px-2.5 py-2 text-base sm:text-sm tabular-nums text-[var(--ink,#0f2733)] focus:outline-none focus:border-[var(--brand,#00aff0)] focus:ring-2 focus:ring-[var(--brand-ring,rgba(0,175,240,0.32))]" />
                        <button type="button"
                          onClick={() => {
                            const r = addBoostAmount(presetDraft, presetNew)
                            if (r.error) { setPresetError(r.error); return }
                            setPresetDraft(r.amounts); setPresetNew(''); setPresetError('')
                          }}
                          className="shrink-0 px-3 py-2 rounded-md border border-[var(--modal-line,#b9d4e6)] bg-[var(--modal-field,#ffffff)] text-xs font-semibold text-[var(--ink,#0f2733)] hover:border-[var(--brand,#00aff0)]">
                          Add
                        </button>
                      </div>
                      {presetError && <p role="alert" className="m-0 text-xs text-[var(--danger,#b3261e)]">{presetError}</p>}
                      <div className="flex items-center gap-2 flex-wrap">
                        <button type="button" onClick={() => { setPresetDraft([...DEFAULT_BOOST_AMOUNTS]); setPresetNew(''); setPresetError('') }}
                          className="mr-auto bg-transparent p-0 py-2 text-xs text-[var(--muted,#5a7488)] underline underline-offset-2 hover:text-[var(--ink,#0f2733)]">
                          Use the defaults
                        </button>
                        <button type="button" onClick={() => { setEditingPresets(false); setPresetError('') }}
                          className="bg-transparent px-3 py-2 text-xs font-medium text-[var(--muted,#5a7488)] hover:text-[var(--ink,#0f2733)]">
                          Cancel
                        </button>
                        <button type="button"
                          onClick={() => {
                            const amounts = cleanBoostAmounts(presetDraft)
                            if (!amounts) { setPresetError('Add at least one amount.'); return }
                            const saved = storeBoostAmounts(user?.pubkey, amounts, safeStorage())
                            setPresets(saved || amounts)
                            setEditingPresets(false)
                            setPresetError('')
                            // The page carries them to the account's settings event.
                            try { window.dispatchEvent(new CustomEvent(BOOST_AMOUNTS_EVENT, { detail: { pubkey: user?.pubkey } })) } catch {}
                          }}
                          className="px-4 py-2 rounded-md bg-[var(--brand-dd,#0a6fa8)] text-xs font-semibold text-white">
                          Save
                        </button>
                      </div>
                    </div>
                  ) : (
                  /* LITTLE NUMBERS, NOT BUTTONS (Reed, 2026-12-12, after
                     trying four big buttons: "little numbers that everybody
                     knows are sat totals", as Wisp shows them, and up to
                     twelve of them). Plain figures that wrap; a press fills
                     the field and does nothing else.

                     ⚠️ THE PICKED ONE IS FILLED --brand-dd WITH WHITE, NOT A
                     TINT AND NOT --brand. White on --brand is 2.50:1; Reed
                     called the picked amount "basically invisible" at that,
                     twice (here and the wallet menu's log-in button in
                     `b7cba03`). --brand-dd is 5.45:1 and reads as pressed.
                     Unpicked figures are --ink, underlined, so they read as
                     links on the panel in both themes. */
                  <div className="flex flex-wrap items-center gap-x-1 gap-y-1 mb-2" role="group" aria-label="Amounts">
                    {presets.map((n) => {
                      const active = amount === String(n)
                      return (
                        <button key={n} type="button" onClick={() => { setAmount(String(n)); setError('') }}
                          aria-pressed={active}
                          className={`px-1.5 py-1 rounded-md text-sm font-semibold tabular-nums transition-colors ${active
                            ? 'bg-[var(--brand-dd,#0a6fa8)] text-white'
                            : 'bg-transparent text-[var(--ink,#0f2733)] underline decoration-[color:var(--modal-line,#b9d4e6)] underline-offset-4 hover:decoration-[color:var(--brand-d,#068ace)] hover:decoration-2'}`}>
                          {n.toLocaleString()}
                        </button>
                      )
                    })}
                  </div>
                  )}
                  <input id="ob-boost-amount" type="number" inputMode="numeric" min={minSats} max={MAX_SATS}
                    value={amount} onChange={(e) => setAmount(e.target.value)}
                    className="w-full bg-[var(--modal-field,#ffffff)] border border-[var(--modal-line,#b9d4e6)] rounded-lg px-3 py-2.5 text-sm text-[var(--ink,#0f2733)] focus:outline-none focus:border-[var(--brand,#00aff0)] focus:ring-2 focus:ring-[var(--brand-ring,rgba(0,175,240,0.32))]"
                    placeholder="Or type any amount" />
                </div>

                {signedIn && (
                <div>
                  <label className="block text-xs text-[var(--muted,#5a7488)] mb-1.5">Boost as</label>
                  <div className="flex gap-2 text-xs">
                    <button onClick={() => setAnonymous(false)} aria-pressed={!anonymous}
                      className={`flex-1 flex items-center justify-center gap-1.5 py-3 px-3 rounded-md border transition-colors ${!anonymous ? 'bg-[var(--brand-tint,rgba(0,175,240,0.12))] border-[var(--brand,#00aff0)] text-[var(--brand-dd,#0a6fa8)] font-semibold' : 'bg-[var(--modal-field,#ffffff)] border-[var(--modal-line,#b9d4e6)] text-[var(--muted,#5a7488)] hover:text-[var(--ink,#0f2733)] hover:border-[var(--brand,#00aff0)]'}`}>
                      {profile?.image && isSafeUrl(profile.image) && <img src={profile.image} alt="" className="w-4 h-4 rounded-full object-cover" onError={(e) => { e.target.style.display = 'none' }} />}
                      <span className="truncate max-w-[140px]">{profile?.displayName || profile?.name || 'Your npub'}</span>
                    </button>
                    <button onClick={() => setAnonymous(true)} aria-pressed={anonymous}
                      className={`flex-1 py-3 px-3 rounded-md border transition-colors ${anonymous ? 'bg-[var(--brand-tint,rgba(0,175,240,0.12))] border-[var(--brand,#00aff0)] text-[var(--brand-dd,#0a6fa8)] font-semibold' : 'bg-[var(--modal-field,#ffffff)] border-[var(--modal-line,#b9d4e6)] text-[var(--muted,#5a7488)] hover:text-[var(--ink,#0f2733)] hover:border-[var(--brand,#00aff0)]'}`}>Anon</button>
                  </div>
                </div>
                )}

                {/* ⚠️ THE NAME FIELD BELONGS TO "NOT UNDER A NOSTR ACCOUNT",
                    NOT TO "SIGNED OUT". A signed-in donor who presses Anon is
                    in exactly the same position as a signed-out one: their
                    account is detached from the boost, and a typed name is the
                    only attribution left. Rendering it only when signed out
                    would have made Anon mean "no name, ever", which is a
                    narrower thing than the button says.

                    ⚠️ AND IT IS EXCLUSIVE WITH THE PROFILE, which is why it is
                    absent rather than disabled while the profile is in use: a
                    typed name beside a signed-in identity would be a second
                    identity claim on one note.

                    Vocabulary is deliberate. "Your name" and "Log in", never
                    anything about keys — this may be someone's first contact
                    with Nostr and they need not know that is what it is. */}
                {!usingProfile && (
                  <div>
                    <label htmlFor="ob-boost-from" className="block text-xs font-medium text-[var(--muted,#5a7488)] mb-1.5">From</label>
                    {/* ⚠️ ONE LINE, BECAUSE THEY ARE ONE CHOICE. A full-width
                        divider above the button read as a section break, which
                        made the two halves look like unrelated things — the
                        opposite of what it was for. Side by side with a small
                        "or", the name field and the button are visibly two
                        ways of answering the same question. */}
                    <div className="flex items-stretch gap-2.5">
                    {/* ⚠️ EVERY ATTRIBUTE HERE IS A PASSWORD MANAGER OPT-OUT,
                        AND `autoComplete="off"` ALONE IS NOT ONE. LastPass
                        ignores it outright and was offering to fill this field;
                        1Password and Dashlane read their own attributes. The
                        `id` is also deliberately not `name` or `user`, since
                        several managers match on the token in the id before
                        they look at anything else. */}
                    <input
                      id="ob-boost-from"
                      type="text"
                      value={nameInput}
                      onChange={(e) => setNameInput(e.target.value.slice(0, MAX_SENDER_NAME_CHARS))}
                      maxLength={MAX_SENDER_NAME_CHARS}
                      autoComplete="off"
                      autoCorrect="off"
                      spellCheck={false}
                      data-lpignore="true"
                      data-1p-ignore=""
                      data-bwignore="true"
                      data-form-type="other"
                      className="flex-1 min-w-0 bg-[var(--modal-field,#ffffff)] border border-[var(--modal-line,#b9d4e6)] rounded-lg px-3 py-2.5 text-sm text-[var(--ink,#0f2733)] focus:outline-none focus:border-[var(--brand,#00aff0)] focus:ring-2 focus:ring-[var(--brand-ring,rgba(0,175,240,0.32))]"
                      placeholder={DEFAULT_SENDER_NAME} />
                      {!signedIn && onRequestSignIn && (
                        <>
                          <span className="self-center text-[10px] uppercase tracking-wider text-[var(--muted,#5a7488)] shrink-0" aria-hidden="true">or</span>
                          {/* The typed name travels with the press, so a newcomer who
                              goes on to create an account starts with it filled in. */}
                          <LoginButton variant="checkout" onClick={() => onRequestSignIn({ suggestedName: typedName })} className="shrink-0" />
                        </>
                      )}
                    </div>
                    <p className="mt-1.5 text-[10px] text-[var(--muted,#5a7488)] leading-snug">
                      Left blank, boosts are sent as “{DEFAULT_SENDER_NAME}”.
                    </p>

                  </div>
                )}

                <div>
                  <label className="block text-xs text-[var(--muted,#5a7488)] mb-1.5">Message (optional)</label>
                  {/* `relative` is the menu's anchor. The counter reads the
                      EXPANDED length: it is the boostagram's own figure, and
                      `@reed` in the field is 63 characters longer on the wire. */}
                  <div className="relative">
                    <textarea ref={messageRef} value={message} onChange={onMessageChange}
                      onClick={(e) => setCaret(e.target.selectionStart)}
                      onKeyUp={(e) => { if (/^Arrow|^Home$|^End$/.test(e.key)) setCaret(e.target.selectionStart) }}
                      rows={3}
                      className="w-full bg-[var(--modal-field,#ffffff)] border border-[var(--modal-line,#b9d4e6)] rounded-lg px-3 py-2 text-sm text-[var(--ink,#0f2733)] focus:outline-none focus:border-[var(--brand,#00aff0)] focus:ring-2 focus:ring-[var(--brand-ring,rgba(0,175,240,0.32))] resize-none leading-relaxed"
                      placeholder="Say something to the show (rides along with the boost). Type @ to mention someone." />
                    <MentionAutocomplete textareaRef={messageRef} value={message} caret={caret} onPick={onMentionPick} isPicked={isMentionPicked} />
                  </div>
                  <div className="mt-1 flex items-baseline justify-between gap-3">
                    <div className="min-w-0 flex items-baseline gap-2">
                      <button ref={gifButtonRef} type="button" onClick={() => setGifOpen(true)} aria-label={gif ? 'Change the GIF' : 'Add a GIF'}
                        className="shrink-0 px-2 py-0.5 rounded-md border border-[var(--modal-line,#b9d4e6)] text-[11px] font-semibold tracking-wide text-[var(--muted,#5a7488)] hover:text-[var(--ink,#0f2733)] hover:border-[var(--brand,#00aff0)] transition-colors">GIF</button>
                      <p className="text-[10px] text-[var(--muted,#5a7488)] leading-snug" aria-live="polite">{mentionNotice}</p>
                    </div>
                    <p className={`text-[10px] text-right shrink-0 ${messageOver ? 'text-[var(--danger,#b3261e)] font-semibold' : 'text-[var(--muted,#5a7488)]'}`}>{messageBytes}/{MAX_MESSAGE_BYTES}</p>
                  </div>
                  {/* One animated <img>, the small preview and never the
                      original file (often megabytes). The grid's rule against
                      animated images is about hundreds of them. */}
                  {gif && (
                    <div className="mt-2 flex items-center gap-3">
                      <img src={gif.animated || gif.still || gif.url} alt={gif.title || 'The GIF you picked'}
                        className="h-20 w-auto max-w-[9rem] rounded-lg object-cover bg-[var(--modal-inset,#e6f1f9)]" />
                      <div className="min-w-0 text-[11px] text-[var(--muted,#5a7488)] leading-snug">
                        <p>The GIF is sent as a link at the end of your message and takes {gifBytes} of the {MAX_MESSAGE_BYTES}.</p>
                        <button type="button" onClick={() => { setGif(null); setMentionNotice('') }}
                          className="mt-1 underline text-[var(--brand-d,#068ace)] hover:text-[var(--ink,#0f2733)]">Remove the GIF</button>
                      </div>
                    </div>
                  )}
                  {/* Only when a clip made the message too long: an edit in
                      the field can never go over, and a clip attached to words
                      already near the limit is the one way there. */}
                  {hasClip && messageOver && (
                    <p className="mt-1.5 text-[11px] text-[var(--danger,#b3261e)] leading-snug">
                      With the voice message, this boost is {messageBytes - MAX_MESSAGE_BYTES} over the {MAX_MESSAGE_BYTES} it can carry. Shorten your message to send it.
                    </p>
                  )}
                </div>

                {/* The voice message, on a show that asked for it
                    (`allowVoice`). Its link is the message's last line and is
                    counted in the figure above from the moment it is
                    attached. */}
                {allowVoice && (
                  <VoiceRecorder
                    clip={voiceClip}
                    onChange={(next) => { setVoiceClip(next); setError('') }}
                    filename={voiceFilename()}
                    disabled={voiceUploading || payPending}
                    onBusyChange={setVoiceBusy}
                  />
                )}

                {/* ⚠️ THE LABEL CARRIES ITS OWN SCOPE, and a bare "Boost
                    privately" is not allowed to replace it (D12). This
                    suppresses the NOTE. The sats and the message still cross
                    Lightning to the show's own app, which is the half the word
                    "privately" does not cover, so the parenthesis is the whole
                    point of the string rather than decoration on it.

                    ⚠️ IT IS NEVER IMPLIED BY ANON. Anonymous is about whose
                    name is on the boost; private is about whether a note
                    exists. This is the only control that reaches 'none', which
                    is what lets an anonymous booster still count. */}
                <label className={`flex items-start gap-2.5 rounded-md border px-3 py-2.5 cursor-pointer transition-colors ${noNote ? 'border-[var(--modal-line,#b9d4e6)] bg-[var(--modal-inset,#e6f1f9)]' : 'border-[var(--modal-line,#b9d4e6)] bg-[var(--modal-field,#ffffff)] hover:border-[var(--brand,#00aff0)]'}`}>
                  <input
                    type="checkbox"
                    checked={noNote}
                    onChange={(e) => setNoNote(e.target.checked)}
                    className="mt-0.5 w-3.5 h-3.5 shrink-0 accent-[var(--brand,#00aff0)]" />
                  <span className="min-w-0">
                    <span className="block text-xs font-medium text-[var(--ink,#0f2733)] leading-snug">Private Boost</span>
                    {/* One line, and no explanation of the unticked case.
                        The default IS the unticked case, so describing it here
                        was explaining the absence of a choice. */}
                    <span className="block text-[10px] text-[var(--muted,#5a7488)] leading-snug mt-0.5">Do not share to nostr.</span>
                  </span>
                </label>

                {unreachableLegs.length > 0 && (
                  <p className="text-[11px] text-[var(--ink,#0f2733)] leading-snug rounded-lg border border-[var(--modal-line,#b9d4e6)] bg-[var(--modal-inset,#e6f1f9)] px-3 py-2">
                    {unreachableLegs.length === recipients.length
                      ? 'Your wallet can\u2019t pay these splits: they all go to node addresses, which need a wallet that can keysend, such as your own node or Alby Hub. Nothing would be sent.'
                      : `Your wallet can\u2019t pay ${unreachableLegs.length} of ${recipients.length} splits (${unreachableShare >= 0.995 ? 99 : Math.max(1, Math.round(unreachableShare * 100))}% of this boost): they go to node addresses, which need a wallet that can keysend, such as your own node or Alby Hub. The rest will be sent.`}
                  </p>
                )}

                {error && <p className="text-xs text-[var(--danger,#b3261e)]">{error}<ReportLink message={error} where="Boost" /></p>}

                {walletStalled && !walletStatus.connected && (
                  <div className="flex flex-col items-start gap-1.5">
                    <p className="text-xs text-[var(--danger,#b3261e)]">{walletStalled}<ReportLink message={walletStalled} where="Boost" /></p>
                    {/* Said, because it is what happens: `awaitingWallet` is still
                        set, so a wallet connected from here pays through the
                        resume effect with no second press. */}
                    <p className="text-xs text-[var(--muted,#5a7488)]">
                      <button type="button" onClick={() => onConnectWallet?.()}
                        className="font-medium text-[var(--brand-dd,#0a6fa8)] underline underline-offset-2 hover:text-[var(--brand-ddd,#095e90)]">
                        Connect a different wallet
                      </button>{' '}and this boost sends itself.
                    </p>
                  </div>
                )}

                <button onClick={handleBoost} disabled={voiceBusy || voiceUploading}
                  className="w-full inline-flex items-center justify-center gap-2 py-3 rounded-lg bg-[var(--brand-dd,#0a6fa8)] hover:bg-[var(--brand-ddd,#095e90)] disabled:opacity-60 disabled:cursor-not-allowed text-sm font-medium text-white transition-colors">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path fillRule="evenodd" d="M14.615 1.595a.75.75 0 0 1 .359.852L12.982 9.75h7.268a.75.75 0 0 1 .548 1.262l-10.5 11.25a.75.75 0 0 1-1.272-.71l1.992-7.302H3.75a.75.75 0 0 1-.548-1.262l10.5-11.25a.75.75 0 0 1 .913-.143Z" clipRule="evenodd"/></svg>
                  {voiceUploading
                    ? (usingProfile ? 'Uploading your voice message (approve it in your signer if asked)\u2026' : 'Uploading your voice message\u2026')
                    : `Boost ${boostNoun}`}
                </button>
                {/* Said before the press rather than only after it, because
                    the wallet gate now sits behind this button: a reader who
                    has none should know one more step is coming rather than
                    meeting a second modal unannounced. The awaiting line stays
                    until the wallet lands, and pressing Boost again re-opens
                    the connect modal, so a dismissed one is never a dead end.

                    ⚠️ REMEMBERED IS NOT DISCONNECTED, and this line said it was.
                    `connected` means a live client; a saved NWC blob or an
                    enabled extension reports `remembered` and engages on the
                    first press. The old gate ran that unlock BEFORE the modal
                    mounted, so the distinction never surfaced here; now the
                    modal opens first, and a returning user with a wallet — with
                    the identity dot showing green — was being told they had
                    none. They are one press from paying, so the honest thing is
                    to say nothing at all. */}
                {!walletStatus.connected && !walletStalled && (awaitingWallet || !walletStatus.remembered) && (
                  <p className="text-[10px] text-[var(--muted,#5a7488)] leading-snug text-center">
                    {awaitingWallet
                      ? 'Waiting for a wallet. Connect one and this boost sends itself.'
                      : 'No wallet connected yet. We\u2019ll ask for one when you press Boost.'}
                  </p>
                )}
              </>
            )}

            {hasValue && phase !== 'form' && (
              <div className="flex flex-col gap-3 min-h-[280px]">
                {phase === 'sending' && (
                  <div className="rounded-lg bg-[var(--brand-tint,rgba(0,175,240,0.12))] border border-[var(--brand,#00aff0)] px-3 py-2.5">
                    <p className="text-sm font-semibold text-[var(--brand-dd,#0a6fa8)]">Sending your boost</p>
                    <p className="text-[11px] text-[var(--muted,#5a7488)] mt-0.5">Keep this window open.</p>
                  </div>
                )}
                {/* Silent on a normal leg; see PAY_STAGES. It sits under the
                    headline rather than on the row, because the row already
                    carries the spinner that says WHICH leg, and one moving
                    line beats the same sentence repeated per row. */}
                {payNote && (
                  <p className="text-[11px] text-[var(--muted,#5a7488)] leading-snug">{payNote}</p>
                )}
                {allPaid && <p className="text-base font-semibold text-[var(--ok,#0b7a4b)]">⚡ Boost delivered!</p>}
                {allSent && <p className="text-base font-semibold text-[var(--ok,#0b7a4b)]">⚡ Boost sent!</p>}
                {phase === 'done' && !allPaid && !allSent && (
                  <p className={`text-sm font-semibold ${stillChecking ? 'text-[var(--brand-d,#068ace)]' : 'text-[var(--warn,#b45309)]'}`}>
                    {summaryLine}
                  </p>
                )}
                {/* ⚠️ THE LIST IS A CARD, NOT LOOSE TEXT. Four names and four
                    figures floating on the panel with invisible rules between
                    them read as an unfinished screen rather than as a payment
                    running — and this is the surface a donor watches for up to
                    ninety seconds while their sats move. A filled, bordered,
                    rounded container is what says "these four things belong
                    together and something is happening to them". */}
                <ul className="flex-1 min-h-0 overflow-y-auto rounded-lg border border-[var(--modal-line,#b9d4e6)] bg-[var(--modal-field,#ffffff)] px-3 divide-y divide-[var(--modal-line,#b9d4e6)]">
                  {visibleLegs.map(({ r, leg }) => {
                    const realIndex = recipients.indexOf(r)
                    return <LegRow key={`${r.address}-${realIndex}`} recipient={r} leg={leg}
                      onRepay={phase === 'done' ? () => handleRepay(realIndex) : null}
                      onCheck={phase === 'done' ? () => handleCheck(realIndex) : null}
                      checking={!!checking[realIndex]}
                      locked={shareState === 'shared' || shareState === 'signing'}
                      onQr={phase === 'done' ? () => handleQr(realIndex) : null}
                      qrBusy={!!qrBusy[realIndex]}
                      retried={!!retried[realIndex]}
                      counted={unconfirmedCounted}
                      onQrSettled={() => updateLeg(realIndex, { status: STATUS.PAID, viaQr: true, selfReported: false, error: null, paymentHash: leg?.qr?.paymentHash || null, verifyUrl: leg?.qr?.verifyUrl || null })}
                      onSelfReport={phase === 'done' ? () => handleSelfReport(realIndex) : null}
                      reportLabel={selfReportLabel} />
                  })}
                </ul>
                {/* The share control. Withheld until something actually paid,
                    because a note about a boost that didn't land is worse than
                    no note. Withheld entirely on an anonymous boost — see the
                    canShareToFeed note above. */}
                {/* ⚠️ NOT OFFERED WHILE A LEG IS STILL BEING CHECKED. The
                    note is a final statement about the boost, and a leg that
                    settles thirty seconds from now would make it wrong with no
                    way to correct it. */}
                {/* The one line that changes. Rendered for every donor, not
                    only one who can share: an anonymous booster is watching
                    the same spinner and is owed the same account of it. */}
                {phase === 'done' && stillChecking && (
                  <p className="text-[11px] text-[var(--muted,#5a7488)] leading-snug">
                    {checkStageText(checkSeconds)}
                    {noteRoute !== 'none' && ' The Nostr note waits for this.'}
                  </p>
                )}
                {canAttest && (
                  <div className="rounded-md border border-[var(--modal-line,#b9d4e6)] bg-[var(--modal-field,#ffffff)] p-3 space-y-2">
                    <p className="text-[11px] text-[var(--muted,#5a7488)] leading-snug">
                      {unconfirmedCount === 1
                        ? 'Your wallet never confirmed this payment, so it has not been posted. Open your wallet and check: if the payment is there, you can post it.'
                        : `Your wallet never confirmed these ${unconfirmedCount} payments, so they have not been posted. Open your wallet and check: if all ${unconfirmedCount} are there, you can post them.`}
                    </p>
                    <button onClick={() => setAttested(true)}
                      className="w-full py-2 rounded-lg border border-[var(--modal-line,#b9d4e6)] text-xs font-medium text-[var(--ink,#0f2733)] hover:border-[var(--brand,#00aff0)] hover:text-[var(--brand-dd,#0a6fa8)] transition-colors">
                      {attestLabel}
                    </button>
                  </div>
                )}
                {phase === 'done' && noteRoute !== 'none' && landedSats > 0 && !stillChecking && (
                  <div className="rounded-md border border-[var(--modal-line,#b9d4e6)] bg-[var(--modal-field,#ffffff)] p-3 space-y-2">
                    {shareState === 'shared' ? (
                      <p className="text-xs text-[var(--ok,#0b7a4b)] leading-snug">
                        {noteRoute === 'bot'
                          ? `\u2713 Posted to Nostr by OnlyBoosts${postedFigure?.short ? ` (${fmtSats(postedFigure.sats)} sats, ${postedFigure.paid} of ${postedFigure.total} splits)` : ''}.`
                          : `\u2713 Posted to your feed${postedFigure?.short ? ` (${fmtSats(postedFigure.sats)} sats, ${postedFigure.paid} of ${postedFigure.total} splits)` : ''}.`}
                        {noteRoute === 'bot' && (
                          <span className="block text-[10px] text-[var(--muted,#5a7488)] mt-1">
                            Your boost is in the OnlyBoosts feeds and totals.
                            {signedIn
                              ? ' It went out under the OnlyBoosts account, so your own account is not on it.'
                              : ' It went out under the OnlyBoosts account, since this browser has none of its own.'}
                          </span>
                        )}
                      </p>
                    ) : shareState === 'signing' ? (
                      /* ⚠️ THE AUTO-PUBLISH WINDOW, AND ON THE DONOR ROUTE IT
                         CARRIES AN INSTRUCTION RATHER THAN A STATUS. Nothing
                         was pressed, so a signer prompt is about to appear with
                         no obvious cause; a donor who does not know to go and
                         approve it will simply watch this time out. The bot
                         route has nothing to approve and says so. */
                      <p className="text-xs text-[var(--ink,#0f2733)] leading-snug">
                        {noteRoute === 'bot'
                          ? 'Posting your boost to Nostr…'
                          : 'Approve this in your signer to post it to Nostr…'}
                      </p>
                    ) : (
                      <>
                        <p className="text-xs text-[var(--ink,#0f2733)] leading-snug">
                          {shareState === 'error'
                            ? 'The note didn’t post'
                            : (donation ? 'Post this donation to Nostr?' : 'Post this boost to Nostr?')}
                          <span className="block text-[10px] text-[var(--muted,#5a7488)] mt-1">
                            {/* ⚠️ A DONATION'S NOTE MAKES THE OPPOSITE PROMISE
                                TO A BOOST'S, so it cannot share the boost copy.
                                A boost note is what puts a boost in the feeds
                                and the totals; a donation note deliberately
                                carries no podcast tags and so appears in
                                neither. Telling a donor otherwise would be
                                selling them a place in an index they will then
                                go and fail to find themselves in. */}
                            {donation
                              ? `${copy.noteHint}${noteRoute === 'bot' ? ` It posts under the OnlyBoosts account${signedIn ? ', not yours' : ''}.` : ''}`
                              : noteRoute === 'bot'
                                ? `OnlyBoosts counts boosts it can find on Nostr, so this is what puts yours in the feeds and the totals. It posts under the OnlyBoosts account${signedIn ? ', not yours' : ''}.`
                                : `Posts a note from your own account, tagged to this ${boostNoun}. OnlyBoosts counts boosts it can find on Nostr, so this is what puts yours in the feeds and the totals.`}
                          </span>
                        </p>
                        {/* ⚠️ WHY IT IS ASKING AT ALL, ON EITHER ROUTE. A clean
                            boost publishes itself, and so does one whose only
                            open splits are unconfirmed, so reaching this branch
                            means a split FAILED: exactly the state in which a
                            retry would change what the note should say. Saying
                            so is what makes the button read as a decision
                            rather than a step appearing at random, which is the
                            whole reason the press was removed from the clean
                            case. */}
                        {shareState !== 'error' && (
                          <p className="text-[10px] text-[var(--warn,#b45309)] leading-snug">
                            {fullCreditOk
                              ? 'Waiting on you because not every split landed. Most of your boost did, so the note can go out at the full amount. Retry what you can first.'
                              : 'Waiting on you because not every split landed. Retry what you can first; the note reports whatever has gone through when you press.'}
                          </p>
                        )}
                        {/* ⚠️ THE ONE PLACE THE DONOR IS ASKED WHICH NUMBER, and
                            only above the 90% floor (Reed's calls, 2026-11-11).
                            A clean boost has one number and never reaches this
                            branch; below the floor the note says what settled.
                            The typed amount leads and is the default. */}
                        {fullCreditOk && (
                          <div role="radiogroup" aria-label="Amount on the note" className="grid grid-cols-2 gap-2">
                            {[
                              { key: 'intended', sats: intendedSats, sub: 'Your full boost. Nearly all of it landed, so it counts in full.' },
                              { key: 'paid', sats: landedSats, sub: `What has landed so far, shown as ${landedCount} of ${activeCount} splits paid.` },
                            ].map((o) => {
                              const on = noteFigure === o.key
                              return (
                                <button key={o.key} type="button" role="radio" aria-checked={on}
                                  onClick={() => setNoteFigure(o.key)} disabled={shareState === 'signing'}
                                  className={`text-left rounded-lg border px-2.5 py-2 transition-colors ${on
                                    ? 'border-[var(--brand-dd,#0a6fa8)] bg-[var(--modal-inset,#e6f1f9)]'
                                    : 'border-[var(--modal-line,#b9d4e6)] bg-[var(--modal-field,#ffffff)] hover:border-[var(--brand,#00aff0)]'}`}>
                                  <span className="block text-xs font-medium tabular-nums text-[var(--ink,#0f2733)]">{fmtSats(o.sats)} sats</span>
                                  <span className="block text-[10px] text-[var(--muted,#5a7488)] leading-snug mt-0.5">{o.sub}</span>
                                </button>
                              )
                            })}
                          </div>
                        )}
                        {/* Naming the figure the note will carry, before it is
                            signed. On a partial the number is not the one the
                            donor typed, and finding that out by reading their
                            own published note is the wrong order. */}
                        <p className="text-[10px] text-[var(--muted,#5a7488)] leading-snug">
                          The note will say <span className="tabular-nums text-[var(--muted,#5a7488)]">{fmtSats(noteSats)} sats</span>
                          {noteShort && <> and <span className="text-[var(--muted,#5a7488)]">{landedCount} of {activeCount} splits paid</span></>}
                          {noteRoute === 'bot' && <>, from <span className="text-[var(--muted,#5a7488)]">{typedName || DEFAULT_SENDER_NAME}</span></>}.
                        </p>
                        {/* ⚠️ A FAILED SIGN IS NOT A FAILED BOOST, and the copy
                            has to say so or a donor reads it as their sats
                            being lost. The sats are gone either way, which is
                            why the offer is another attempt at the note rather
                            than anything that looks like unwinding a payment. */}
                        {shareState === 'error' && shareError && (
                          <p className="text-[11px] text-[var(--danger,#b3261e)] leading-snug">{shareError}<ReportLink message={shareError} where="Boost note" /></p>
                        )}
                        <button onClick={handleShare} disabled={shareState === 'signing'}
                          className="w-full py-2 rounded-lg bg-[var(--brand-dd,#0a6fa8)] hover:bg-[var(--brand-ddd,#095e90)] disabled:bg-[var(--modal-inset,#e6f1f9)] disabled:text-[var(--muted,#5a7488)] text-xs font-medium text-white transition-colors">
                          {shareState === 'error' ? 'Try posting again' : 'Post to Nostr'}
                        </button>
                      </>
                    )}
                  </div>
                )}
                {/* ⚠️ SILENCE IS WHAT A FAILURE LOOKS LIKE, so the suppressed
                    case says out loud that nothing was posted and that it was
                    the donor's own choice. Without it the screen a private
                    boost ends on is identical to the screen a broken one would
                    end on. */}
                {phase === 'done' && noteRoute === 'none' && paidSats > 0 && !stillChecking && (
                  <p className="text-[11px] text-[var(--muted,#5a7488)] leading-snug">
                    Nothing was posted to Nostr, as you asked. Your sats and your message reached
                    the show, and this boost stays out of the OnlyBoosts feeds and totals.
                  </p>
                )}
                {/* The booster's own copy of what they sent (LB's done screen,
                    Reed's ask there 2026-11-28): the recording, from the
                    browser, which is the file that was uploaded. */}
                {phase === 'done' && voiceUrl && voiceClip?.url && (
                  <a href={voiceClip.url} download={voiceFilename()}
                    className="block w-full py-2.5 no-underline rounded-lg border border-[var(--modal-line,#b9d4e6)] bg-[var(--modal-field,#ffffff)] hover:border-[var(--brand,#00aff0)] text-center text-sm text-[var(--ink,#0f2733)] transition-colors">
                    Save a copy of your voice message
                  </a>
                )}
                {phase === 'done' && (
                  <button onClick={requestClose} className="mt-1 w-full py-2.5 rounded-lg bg-[var(--modal-inset,#e6f1f9)] hover:bg-[var(--border,#cfe2ee)] text-sm text-[var(--ink,#0f2733)] transition-colors">Done</button>
                )}
              </div>
            )}
          </div>

          {confirmLeave && progressActive && (
            <ConfirmLeaveOverlay paid={paidCount} total={activeCount || recipients.length} onStay={() => setConfirmLeave(false)} onLeave={requestClose} />
          )}
          {pickingGif && <GifPicker onPick={onGifPick} onClose={closeGifPicker} />}
        </div>
      </div>
    </>
  )
}

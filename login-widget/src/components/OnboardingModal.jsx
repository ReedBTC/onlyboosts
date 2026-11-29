/**
 * OnboardingModal — create a Nostr account on OnlyBoosts, back up its key, or
 * log back in with that backup. Since 2026-11-28; docs/onboarding.md is the
 * authority.
 *
 * The order is Sidecar's (dmnyc/sidecar), which Reed picked: name, photo,
 * bio, then the key's backup, so the backup sheet carries the name the
 * member just chose. Photo and bio are optional and publish only when filled
 * in. The wallet step Sidecar ends on is deliberately not here yet (Reed,
 * 2026-11-28: "let's hold off on the wallet").
 *
 * ⚠️ IT SAYS NOSTR, ON PURPOSE (Reed, reviewing the first preview the same
 * day). The account is portable: the favorites move to Boost Me Bitch, the
 * key logs in to Primal and Fountain. Hidden, that reads as an odd cross-site
 * account; named, it is the point. So the copy calls it a Nostr account and
 * its key a Nostr secret key (nsec), says once that it is a private key and
 * not a password, and ends on the other apps it works in. What it still
 * avoids is jargon that means nothing to a newcomer (relays, NIP numbers,
 * kinds, bunkers).
 *
 * ⚠️ THE BACKUP IS PASSWORD-LOCKED BY DEFAULT (Reed: "password protected"),
 * as NIP-49 (`ncryptsec`), the standard other Nostr apps read. The sheet, the
 * Drive copy and the copy button all carry the locked key. The plain key is
 * one deliberate press away, because most signer apps ask for it.
 *
 * ⚠️ THE ACCOUNT EXISTS FROM THE MOMENT "Create account" IS PRESSED, NOT
 * BEFORE. Until then the key lives only in this component (it signs the
 * photo upload and nothing else), and closing the modal discards it. After
 * it, the key is kept under the browser lock, the session is saved, and the
 * profile is published; closing the modal on a backup step therefore
 * FINISHES the sign-up rather than cancelling it, and `onFinish` is how the
 * host learns of the account. The host holds the site's sign-in until then,
 * so nothing reacts to the new login (the favorites offer, a feed repaint)
 * while the member is still reading the backup steps.
 *
 * Steps are render helpers called as functions, never components, for the
 * reason LoginScreen gives: an inner component remounts every render and
 * drops input focus on each keystroke.
 */
import { useEffect, useRef, useState } from 'react'
import { NDKPrivateKeySigner } from '@nostr-dev-kit/ndk'
import { QRCodeSVG } from 'qrcode.react'
import { getNDK, resetNDK, connectAndWait, ensureUserWriteRelays } from '../lib/ndk.js'
import { saveSession, buildLocalRecord, fetchUserProfile } from '../lib/sessionPersistence.js'
import { publishSignedEvent } from '../lib/boostagram.js'
import { uploadToBlossom } from '../lib/blossom.js'
import { squareAvatar } from '../lib/squareImage.js'
import {
  newAccountKey, backupCodeOf, decodeBackupCode, unlockKey, lockKey, keepAccountKey,
  saveAccountMeta, markBackedUp, isBackedUp, cleanName, cleanAbout, signNewAccountEvents,
  queueUnpublished, backupFileName, MAX_NAME_CHARS, MAX_ABOUT_CHARS, MIN_PASSWORD_CHARS,
} from '../lib/localAccount.js'
import { buildBackupSheet, qrFromSvg, groupCode, downloadBytes } from '../lib/backupSheet.js'
import { driveConfigured, preloadGoogle, requestDriveToken, saveToDrive, readDriveBackups } from '../lib/googleDrive.js'
import { detectPlatform, signersFor, favoritesAppsFor, FAVORITES_APP_POINTS, MORE_APPS, WALLETS_EVERY_SPLIT, WALLETS_QUICK_START } from '../lib/nostrApps.js'
import * as wallet from '../lib/wallet.js'
import * as starter from '../lib/starterWallet.js'
import StarterWalletPanel from './StarterWalletPanel.jsx'
import { lockBodyScroll, unlockBodyScroll } from '../lib/scrollLock.js'
import { useModalTransition } from '../lib/useModalTransition.js'
import { withTimeout } from '../lib/utils.js'

const SIGNUP_STEPS = ['name', 'photo', 'about', 'protect', 'save', 'wallet']

const inputClass = 'w-full px-4 py-3 rounded-lg bg-[var(--modal-field,#ffffff)] border border-[var(--modal-line,#b9d4e6)] text-[var(--ink,#0f2733)] placeholder-[var(--muted,#5a7488)] focus:outline-none focus:border-[var(--brand,#00aff0)] focus:ring-2 focus:ring-[var(--brand-ring,rgba(0,175,240,0.32))]'
const primaryClass = 'w-full py-3 px-4 rounded-lg bg-[var(--brand-dd,#0a6fa8)] hover:bg-[var(--brand-ddd,#095e90)] disabled:opacity-40 disabled:cursor-not-allowed text-white font-semibold transition-colors'
const secondaryClass = 'w-full py-3 px-4 rounded-lg bg-[var(--modal-inset,#e6f1f9)] hover:bg-[var(--brand-tint,rgba(0,175,240,0.12))] text-[var(--brand-dd,#0a6fa8)] font-semibold transition-colors border border-[var(--brand,#00aff0)] disabled:opacity-40 disabled:cursor-not-allowed'
const ghostClass = 'py-3 px-4 rounded-lg bg-transparent border border-[var(--modal-line,#b9d4e6)] text-[var(--ink,#0f2733)] font-medium hover:bg-[var(--modal-inset,#e6f1f9)] transition-colors disabled:opacity-40'
const linkClass = 'bg-transparent p-0 text-sm text-[var(--brand-dd,#0a6fa8)] underline underline-offset-2 hover:text-[var(--brand-ddd,#095e90)]'
const headingClass = "text-xl font-semibold text-[var(--ink,#0f2733)] font-[family-name:var(--font-display,'Playfair_Display',Georgia,serif)]"
const subheadingClass = 'text-sm font-semibold text-[var(--ink,#0f2733)]'
const leadClass = 'text-sm text-[var(--muted,#5a7488)] leading-relaxed'
const noteBoxClass = 'text-sm text-[var(--ink,#0f2733)] leading-relaxed rounded-lg bg-[var(--modal-inset,#e6f1f9)] px-3 py-3'

/** One frame for a spinner to paint before CPU-bound work (scrypt). */
const nextFrame = () => new Promise((r) => setTimeout(r, 30))

/**
 * @param {object} p
 * @param {'name'|'restore'|'backup'} [p.startAt]
 * @param {string} [p.suggestedName]  the name typed in the boost modal, if any
 * @param {object} [p.existing]       for startAt 'backup': { pubkey, npub, name, secret, createdAt }
 * @param {(user: object|null, how: string) => void} p.onFinish  called once, on close
 * @param {() => void} [p.onSwitchToLogin]
 */
export default function OnboardingModal({ startAt = 'name', suggestedName = '', existing = null, onFinish, onSwitchToLogin }) {
  const [step, setStep] = useState(startAt === 'backup' ? 'protect' : startAt)
  const [nameText, setNameText] = useState(() => cleanName(suggestedName))
  const [about, setAbout] = useState('')
  const [picture, setPicture] = useState('')
  const [preview, setPreview] = useState('')
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState('')
  const [busyLine, setBusyLine] = useState('')
  // The account once it exists: { user, pubkey, npub, secret, name, createdAt, storage }.
  const [account, setAccount] = useState(() => (existing ? {
    user: null,
    pubkey: existing.pubkey,
    npub: existing.npub,
    secret: existing.secret,
    name: existing.name || '',
    createdAt: existing.createdAt || Date.now(),
    storage: 'at-rest',
  } : null))
  const [backedUp, setBackedUp] = useState(() => (existing ? isBackedUp(existing.pubkey) : false))
  // The backup: a password-locked key unless the member chose plain.
  const [password, setPassword] = useState('')
  const [password2, setPassword2] = useState('')
  const [locking, setLocking] = useState(false)
  const [lockedKey, setLockedKey] = useState('')
  const [plainMode, setPlainMode] = useState(false)
  const [showCode, setShowCode] = useState(false)
  const [showPlain, setShowPlain] = useState(false)
  const [copied, setCopied] = useState('')
  const [saved, setSaved] = useState({ sheet: false, drive: false })
  const [driveBusy, setDriveBusy] = useState(false)
  const [confirmSkip, setConfirmSkip] = useState(false)
  // Restore: the pasted key, its password if locked, Drive's candidates.
  const [codeInput, setCodeInput] = useState('')
  const [pendingLocked, setPendingLocked] = useState('')
  const [driveCandidates, setDriveCandidates] = useState(null)
  const [restorePassword, setRestorePassword] = useState('')
  const [restoring, setRestoring] = useState(null)   // { secret, pubkey, npub, profile }
  const [choices, setChoices] = useState(null)       // several Drive backups opened by one password
  const [platform] = useState(() => detectPlatform())
  // The wallet step (Reed, 2026-11-28: a newcomer is here to boost, and a
  // boost needs a wallet). It connects through the same facade as the
  // account menu's Connect Wallet, with the new account's signer already on
  // the NDK, so the connection is saved to the account like any other.
  const [walletSnap, setWalletSnap] = useState(() => wallet.getStatus())
  const [nwcUri, setNwcUri] = useState('')
  const [walletBusy, setWalletBusy] = useState(false)
  const [walletError, setWalletError] = useState('')
  const [weblnHere] = useState(() => wallet.isWeblnAvailable())
  const [starterBusy, setStarterBusy] = useState(false)
  const [ownWalletOpen, setOwnWalletOpen] = useState(false)
  const [walletListOpen, setWalletListOpen] = useState(false)
  useEffect(() => wallet.onChange(setWalletSnap), [])
  // The starter wallet serves the account being created; the host's own
  // sign-in lands only when this modal closes, so tell it here.
  useEffect(() => {
    if (step === 'wallet' && account?.pubkey) starter.setAccount(account.pubkey, { eager: true })
  }, [step, account?.pubkey])

  // The new account's key, made once and only when first needed (the photo
  // upload or the create press). A Back press never makes a second one.
  const keyRef = useRef(null)
  const qrHolderRef = useRef(null)
  const fileRef = useRef(null)
  const nameRef = useRef(null)
  const finishedRef = useRef(false)

  const committed = !!account
  const working = step === 'creating' || step === 'restoring' || uploading || locking || driveBusy
  const backupOnly = startAt === 'backup'
  const driveOn = driveConfigured()

  function finish(how) {
    if (finishedRef.current) return
    finishedRef.current = true
    onFinish(account?.user || null, how)
  }
  // Closing is cancelling before the account exists, finishing after.
  const { visible, requestClose } = useModalTransition(() => finish(committed ? 'closed' : 'cancelled'))
  function close() {
    if (working) return
    // The X on a sign-up with no backup yet asks once, like "Skip for now",
    // on whichever backup step it was pressed.
    if ((step === 'protect' || step === 'save') && !backupOnly && !backedUp && !confirmSkip) {
      setConfirmSkip(true)
      return
    }
    requestClose()
  }

  useEffect(() => {
    function onKey(e) { if (e.key === 'Escape') close() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  useEffect(() => {
    lockBodyScroll()
    return () => unlockBodyScroll()
  }, [])

  useEffect(() => {
    setError('')
    if (step === 'name') setTimeout(() => nameRef.current?.focus(), 40)
    // Google's script loads ahead of the Drive button, so the press opens
    // its window inside the gesture (Safari blocks one opened later).
    if (driveOn && (step === 'save' || step === 'restore')) preloadGoogle().catch(() => {})
  }, [step])

  function accountKey() {
    if (!keyRef.current) keyRef.current = newAccountKey()
    return keyRef.current
  }

  // ── Photo ──────────────────────────────────────────────────────────────
  async function onPickPhoto(e) {
    const file = e.target.files && e.target.files[0]
    e.target.value = ''
    if (!file) return
    setError('')
    setUploading(true)
    try {
      const prepared = await squareAvatar(file)
      setPreview(prepared.preview)
      const signer = new NDKPrivateKeySigner(accountKey().secret)
      const url = await withTimeout(uploadToBlossom(prepared.file, { signer }), 30000)
      if (!url || !/^https:\/\//.test(url)) throw new Error('The upload did not return a link.')
      setPicture(url)
    } catch (err) {
      setPreview('')
      setPicture('')
      const msg = err?.message || ''
      setError(/not an image|could not be|Try a/.test(msg) ? msg : 'The photo did not upload. Check your connection and try again, or skip it for now.')
    } finally {
      setUploading(false)
    }
  }

  // ── Create ─────────────────────────────────────────────────────────────
  async function createAccount() {
    const n = cleanName(nameText)
    if (!n) { setStep('name'); return }
    const key = accountKey()
    const a = cleanAbout(about)
    setStep('creating')
    setBusyLine('Creating your Nostr key…')
    let storage
    try {
      const kept = await keepAccountKey(key.pubkey, key.secret)
      storage = kept.atRest ? 'at-rest' : kept.tab ? 'tab' : 'none'
      saveAccountMeta(key.pubkey, { createdAt: Date.now(), name: n, picture, about: a })
      saveSession(buildLocalRecord(key.pubkey))
    } catch (err) {
      console.warn('[onboarding] create failed', err)
      setError('Something went wrong creating the account. Nothing was saved; try again.')
      setBusyLine('')
      setStep('about')
      return
    }

    // From here the account exists. A failure below costs the profile's
    // first publish, never the account: whatever no relay took is queued
    // and goes out on the next page load.
    setBusyLine('Publishing your Nostr profile…')
    const events = signNewAccountEvents(key.secret, { name: n, picture, about: a })
    let user = null
    try {
      resetNDK()
      const ndk = getNDK()
      ndk.signer = new NDKPrivateKeySigner(key.secret)
      await connectAndWait(ndk)
      const results = await Promise.all(events.map((ev) => withTimeout(publishSignedEvent(ev), 12000).catch(() => ({ published: false }))))
      const missed = events.filter((_, i) => !results[i]?.published)
      if (missed.length) queueUnpublished(missed)
      user = ndk.getUser({ pubkey: key.pubkey })
    } catch (err) {
      console.warn('[onboarding] publish failed; queued for the next page load', err)
      queueUnpublished(events)
      const ndk = getNDK()
      if (!ndk.signer) ndk.signer = new NDKPrivateKeySigner(key.secret)
      user = ndk.getUser({ pubkey: key.pubkey })
    }
    user.profile = { name: n, displayName: n, image: picture, about: a }
    setAccount({ user, pubkey: key.pubkey, npub: key.npub, secret: key.secret, name: n, createdAt: Date.now(), storage })
    setBusyLine('')
    setStep('protect')
  }

  // ── Protect and save ───────────────────────────────────────────────────
  const plainCode = account?.secret ? backupCodeOf(account.secret) : ''
  const code = plainMode ? plainCode : lockedKey

  async function lockBackup() {
    setError('')
    if (password.length < MIN_PASSWORD_CHARS) { setError(`Use at least ${MIN_PASSWORD_CHARS} characters.`); return }
    if (password !== password2) { setError('The two passwords do not match.'); return }
    setLocking(true)
    await nextFrame()
    try {
      const ncryptsec = lockKey(account.secret, password)
      // Prove the lock opens before anyone relies on it.
      if (unlockKey(ncryptsec, password).secret !== account.secret) throw new Error('round trip')
      setLockedKey(ncryptsec)
      setPlainMode(false)
      setPassword('')
      setPassword2('')
      setStep('save')
    } catch (err) {
      console.warn('[onboarding] lock failed', err)
      setError('The backup could not be locked in this browser. Try again, or back up without a password.')
    } finally {
      setLocking(false)
    }
  }

  function choosePlain() {
    setPlainMode(true)
    setLockedKey('')
    setPassword('')
    setPassword2('')
    setStep('save')
  }

  function noteBackedUp(what) {
    if (!account) return
    markBackedUp(account.pubkey)
    setBackedUp(true)
    setConfirmSkip(false)
    if (what) setSaved((s) => ({ ...s, [what]: true }))
  }

  function downloadSheet() {
    setError('')
    try {
      const svg = qrHolderRef.current?.querySelector('svg')
      const bytes = buildBackupSheet({
        name: account.name || account.user?.profile?.displayName || '',
        code,
        npub: account.npub,
        qr: qrFromSvg(svg),
        createdAt: account.createdAt,
      })
      downloadBytes(bytes, backupFileName(account.name, { plain: plainMode }))
      noteBackedUp('sheet')
    } catch (err) {
      console.warn('[onboarding] sheet failed', err)
      setError('The backup sheet could not be made in this browser. Copy the key instead and keep it somewhere private.')
    }
  }

  async function copyText(text, which) {
    setError('')
    try {
      await navigator.clipboard.writeText(text)
      setCopied(which)
      setTimeout(() => setCopied(''), 2500)
      noteBackedUp()
    } catch {
      if (which === 'plain') setShowPlain(true)
      else setShowCode(true)
      setError('Copying is blocked here. The key is shown below; select it and copy it by hand.')
    }
  }

  async function backupToDrive() {
    setError('')
    if (!lockedKey) return
    setDriveBusy(true)
    try {
      const token = await requestDriveToken()
      await saveToDrive(token, lockedKey)
      noteBackedUp('drive')
    } catch (err) {
      setError(err?.message || 'Saving to Google Drive did not finish. Try again.')
    } finally {
      setDriveBusy(false)
    }
  }

  function leaveSave() {
    if (backupOnly) { close(); return }
    if (!backedUp && !confirmSkip) { setConfirmSkip(true); return }
    setStep('wallet')
  }

  // ── Wallet ─────────────────────────────────────────────────────────────
  function walletMessage(e, fallback) {
    const msg = String(e?.message || '')
    return msg.length > 0 && msg.length < 200 && !/Error:|stack|undefined/i.test(msg) ? msg : fallback
  }

  async function connectNwcHere() {
    setWalletError('')
    const trimmed = nwcUri.trim()
    if (!trimmed) { setWalletError('Paste the connection string from your wallet.'); return }
    setWalletBusy(true)
    try {
      await wallet.connectNwc(trimmed, account?.user || null)
      setNwcUri('')
    } catch (e) {
      setWalletError(walletMessage(e, 'Couldn\u2019t connect to your wallet. Check the connection string and that your wallet is online.'))
    } finally {
      setWalletBusy(false)
    }
  }

  async function makeStarterHere() {
    setWalletError('')
    setStarterBusy(true)
    try {
      starter.setAccount(account.pubkey, { eager: true })
      await starter.create(account.pubkey)
    } catch (e) {
      setWalletError(walletMessage(e, 'The starter wallet did not open. Check your connection and try again.'))
    } finally {
      setStarterBusy(false)
    }
  }

  async function connectWeblnHere() {
    setWalletError('')
    setWalletBusy(true)
    try {
      await wallet.connectWebln(account?.user || null)
    } catch (e) {
      setWalletError(walletMessage(e, 'Couldn\u2019t enable your browser extension. Make sure it\u2019s unlocked and try again.'))
    } finally {
      setWalletBusy(false)
    }
  }

  // ── Restore ────────────────────────────────────────────────────────────
  async function lookUp(decoded) {
    setStep('restoring')
    setBusyLine('Looking up the account…')
    let profile = null
    try {
      const ndk = getNDK()
      await connectAndWait(ndk)
      const u = await fetchUserProfile(ndk, decoded.pubkey)
      profile = u?.profile || null
    } catch {}
    setBusyLine('')
    return { ...decoded, profile }
  }

  async function checkCode() {
    setError('')
    let decoded
    try { decoded = decodeBackupCode(codeInput) } catch (err) {
      setError(err.message)
      return
    }
    if (decoded.locked) {
      setPendingLocked(decoded.ncryptsec)
      setDriveCandidates(null)
      setRestorePassword('')
      setStep('restore-password')
      return
    }
    setRestoring(await lookUp(decoded))
    setStep('restore-confirm')
  }

  async function fromDrive() {
    setError('')
    setDriveBusy(true)
    try {
      const token = await requestDriveToken()
      const found = await readDriveBackups(token)
      if (!found.length) {
        setError('This Google account has no OnlyBoosts backup in its Drive.')
        return
      }
      setDriveCandidates(found)
      setPendingLocked('')
      setRestorePassword('')
      setStep('restore-password')
    } catch (err) {
      setError(err?.message || 'Reading Google Drive did not finish. Try again.')
    } finally {
      setDriveBusy(false)
    }
  }

  async function unlockRestore() {
    setError('')
    if (!restorePassword) return
    setLocking(true)
    await nextFrame()
    try {
      if (pendingLocked) {
        let opened
        try { opened = unlockKey(pendingLocked, restorePassword) } catch (err) {
          setError(err.message)
          return
        }
        setLocking(false)
        setRestoring(await lookUp(opened))
        setStep('restore-confirm')
        return
      }
      // Drive: every backup this password opens, one per account.
      const opened = new Map()
      for (const c of driveCandidates || []) {
        try {
          const o = unlockKey(c.ncryptsec, restorePassword)
          if (!opened.has(o.pubkey)) opened.set(o.pubkey, o)
        } catch {}
        await nextFrame()
      }
      if (!opened.size) {
        setError('That password does not open any backup in this Drive.')
        return
      }
      setLocking(false)
      if (opened.size === 1) {
        setRestoring(await lookUp([...opened.values()][0]))
        setStep('restore-confirm')
        return
      }
      setStep('restoring')
      setBusyLine('Looking up the accounts…')
      const list = []
      for (const o of opened.values()) {
        let profile = null
        try { profile = (await fetchUserProfile(getNDK(), o.pubkey))?.profile || null } catch {}
        list.push({ ...o, profile })
      }
      setBusyLine('')
      setChoices(list)
      setStep('restore-choose')
    } finally {
      setLocking(false)
    }
  }

  async function restoreAccount() {
    if (!restoring) return
    const { secret, pubkey, npub, profile } = restoring
    setStep('restoring')
    setBusyLine('Logging you in…')
    try {
      const kept = await keepAccountKey(pubkey, secret)
      const n = profile?.displayName || profile?.name || ''
      // Restored from a backup, so its owner is holding one.
      saveAccountMeta(pubkey, { restoredAt: Date.now(), backedUpAt: Date.now(), name: n, picture: profile?.image || '', about: profile?.about || '' })
      saveSession(buildLocalRecord(pubkey))
      resetNDK()
      const ndk = getNDK()
      ndk.signer = new NDKPrivateKeySigner(secret)
      await connectAndWait(ndk)
      await ensureUserWriteRelays(ndk, pubkey)
      const user = ndk.getUser({ pubkey })
      user.profile = profile || {}
      setCodeInput('')
      setRestorePassword('')
      setAccount({ user, pubkey, npub, secret, name: n, createdAt: Date.now(), storage: kept.atRest ? 'at-rest' : kept.tab ? 'tab' : 'none' })
      finishedRef.current = true
      onFinish(user, 'restored')
    } catch (err) {
      console.warn('[onboarding] restore failed', err)
      setError('Logging in did not finish. Check your connection and try again.')
      setStep('restore-confirm')
    } finally {
      setBusyLine('')
    }
  }

  // ── Pieces ─────────────────────────────────────────────────────────────
  const progress = () => {
    const at = SIGNUP_STEPS.indexOf(step)
    if (at === -1 || startAt !== 'name') return null
    return (
      <div className="flex items-center gap-2" aria-label={`Step ${at + 1} of ${SIGNUP_STEPS.length}`}>
        {SIGNUP_STEPS.map((s, i) => (
          <span
            key={s}
            className={`h-1.5 flex-1 rounded-full ${i <= at ? 'bg-[var(--brand,#00aff0)]' : 'bg-[var(--modal-line,#b9d4e6)]'}`}
            aria-hidden="true"
          />
        ))}
        <span className="text-[11px] text-[var(--muted,#5a7488)] whitespace-nowrap pl-1">Step {at + 1} of {SIGNUP_STEPS.length}</span>
      </div>
    )
  }

  const avatar = (src, label, size = 72) => (
    <span
      className="inline-flex items-center justify-center rounded-full overflow-hidden bg-[var(--modal-inset,#e6f1f9)] border border-[var(--modal-line,#b9d4e6)] text-[var(--brand-dd,#0a6fa8)] font-semibold shrink-0"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }}
      aria-hidden="true"
    >
      {src
        ? <img src={src} alt="" referrerPolicy="no-referrer" className="w-full h-full object-cover" />
        : ((Array.from(cleanName(label))[0] || '?').toUpperCase())}
    </span>
  )

  const errorLine = () => error && (
    <p className="text-sm text-[var(--danger,#b3261e)]" role="alert">{error}</p>
  )

  const backRow = (onBack, primaryLabel, onPrimary, { disabled = false } = {}) => (
    <div className="flex gap-3">
      <button type="button" onClick={onBack} disabled={working} className={ghostClass}>Back</button>
      <button type="button" onClick={onPrimary} disabled={disabled || working} className={`${primaryClass} flex-1`}>{primaryLabel}</button>
    </div>
  )

  const codeBlock = (value) => (
    <div className="rounded-lg border border-[var(--modal-line,#b9d4e6)] bg-[var(--modal-field,#ffffff)] p-4 flex flex-col sm:flex-row items-center gap-4">
      <div className="bg-white p-2 rounded shrink-0">
        <QRCodeSVG value={value} size={132} level="M" />
      </div>
      <div className="font-mono text-xs text-[var(--ink,#0f2733)] leading-6 select-all break-all">
        {groupCode(value).map((l) => <div key={l}>{l}</div>)}
      </div>
    </div>
  )

  const checkLine = (label) => (
    <p className="text-sm text-[var(--ok,#0b7a4b)] flex items-center gap-2">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7" /></svg>
      {label}
    </p>
  )

  // Every app the onboarding names is a row like an app store's (Reed,
  // 2026-11-28: "a nice square with rounded corners logo, like an app store
  // would have it"): the icon, the name, what it is, and a button word. The
  // whole row is the link.
  const storeRow = (a, size) => (
    <a
      href={a.href}
      target="_blank"
      rel="noopener noreferrer"
      className="group flex items-center gap-3 no-underline"
    >
      <img
        src={a.icon}
        alt=""
        width={size}
        height={size}
        decoding="async"
        className="block shrink-0 rounded-[22%] border border-[var(--modal-line,#b9d4e6)]"
        style={{ width: size, height: size }}
      />
      <span className="flex-1 min-w-0">
        <span className="block text-[15px] font-semibold leading-tight text-[var(--ink,#0f2733)]">{a.name}</span>
        <span className="block text-xs text-[var(--muted,#5a7488)] mt-0.5">{a.kind}</span>
        {a.note && <span className="block text-xs text-[var(--muted,#5a7488)] leading-snug mt-1">{a.note}</span>}
      </span>
      <span className="shrink-0 rounded-full bg-[var(--brand-tint,rgba(0,175,240,0.12))] group-hover:bg-[var(--brand-dd,#0a6fa8)] text-[var(--brand-dd,#0a6fa8)] group-hover:text-white text-xs font-bold uppercase tracking-wide px-3.5 py-1.5 transition-colors">
        {a.action}
      </span>
    </a>
  )

  const storeList = (apps) => (
    <ul className="list-none m-0 p-0">
      {apps.map((a, i) => (
        <li key={a.href} className={i ? 'py-3 border-t border-[var(--modal-line,#b9d4e6)]' : 'py-3'}>
          {storeRow(a, 48)}
        </li>
      ))}
    </ul>
  )

  const checkList = (lines, textClass = 'text-xs') => (
    <ul className="list-none m-0 p-0 space-y-1.5">
      {lines.map((line) => (
        <li key={line} className={`flex items-start gap-2 ${textClass} text-[var(--ink,#0f2733)] leading-snug`}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`shrink-0 ${textClass === 'text-sm' ? 'mt-[3px]' : 'mt-px'} text-[var(--brand-dd,#0a6fa8)]`}><path d="M5 12l5 5L20 7" /></svg>
          <span>{line}</span>
        </li>
      ))}
    </ul>
  )

  // ── Steps ──────────────────────────────────────────────────────────────
  const renderName = () => (
    <div className="space-y-5">
      {progress()}
      <div className="space-y-2">
        <h2 className={headingClass}>Create Your Nostr Account</h2>
        <p className={leadClass}>
          Nostr is an open network for social apps, and OnlyBoosts runs on it. An account you
          create here is yours, not ours: it logs you in to other Nostr apps too. Start with the
          name people will see on your boosts.
        </p>
      </div>
      <div className="space-y-1">
        <label htmlFor="ob-signup-name" className="block text-sm text-[var(--muted,#5a7488)]">Your name</label>
        <input
          id="ob-signup-name"
          ref={nameRef}
          type="text"
          value={nameText}
          maxLength={MAX_NAME_CHARS}
          onChange={(e) => setNameText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && cleanName(nameText)) setStep('photo') }}
          placeholder="A name or a nickname"
          autoComplete="nickname"
          className={inputClass}
        />
      </div>
      {errorLine()}
      <button type="button" onClick={() => setStep('photo')} disabled={!cleanName(nameText)} className={primaryClass}>
        Continue
      </button>
      <div className="pt-1 space-y-2 text-center">
        <p className="text-sm text-[var(--muted,#5a7488)]">
          Made one here before?{' '}
          <button type="button" className={linkClass} onClick={() => setStep('restore')}>Log in with your backup</button>
        </p>
        {onSwitchToLogin && (
          <p className="text-sm text-[var(--muted,#5a7488)]">
            Already use a Nostr app?{' '}
            <button type="button" className={linkClass} onClick={onSwitchToLogin}>Log in with it</button>
          </p>
        )}
      </div>
    </div>
  )

  const renderPhoto = () => (
    <div className="space-y-5">
      {progress()}
      <div className="space-y-2">
        <h2 className={headingClass}>Add a Photo</h2>
        <p className={leadClass}>Optional. It becomes your Nostr profile picture, so other apps show it too.</p>
      </div>
      <div className="flex items-center gap-4">
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          disabled={uploading}
          className="relative rounded-full bg-transparent p-0"
          aria-label={preview ? 'Change photo' : 'Choose a photo'}
        >
          {avatar(preview, nameText, 88)}
          {uploading && (
            <span className="absolute inset-0 rounded-full bg-[rgba(11,58,82,0.45)] flex items-center justify-center">
              <span className="w-6 h-6 rounded-full border-2 border-white border-t-transparent animate-spin" />
            </span>
          )}
        </button>
        <div className="space-y-1 min-w-0">
          <button type="button" onClick={() => fileRef.current?.click()} disabled={uploading} className={linkClass}>
            {uploading ? 'Uploading…' : preview ? 'Change photo' : 'Choose a photo'}
          </button>
          <p className="text-xs text-[var(--muted,#5a7488)]">JPG, PNG or GIF. It is cropped to a square.</p>
          {preview && !uploading && (
            <button type="button" onClick={() => { setPicture(''); setPreview('') }} className="bg-transparent p-0 text-xs text-[var(--muted,#5a7488)] underline underline-offset-2">Remove</button>
          )}
        </div>
        <input ref={fileRef} type="file" accept="image/*" onChange={onPickPhoto} className="hidden" />
      </div>
      {errorLine()}
      {backRow(() => setStep('name'), picture ? 'Continue' : 'Skip for now', () => setStep('about'), { disabled: uploading })}
    </div>
  )

  const renderAbout = () => (
    <div className="space-y-5">
      {progress()}
      <div className="space-y-2">
        <h2 className={headingClass}>About You</h2>
        <p className={leadClass}>Optional. A line or two for your profile, such as the shows you never miss.</p>
      </div>
      <div className="space-y-1">
        <label htmlFor="ob-signup-about" className="block text-sm text-[var(--muted,#5a7488)]">Bio</label>
        <textarea
          id="ob-signup-about"
          value={about}
          maxLength={MAX_ABOUT_CHARS}
          rows={3}
          onChange={(e) => setAbout(e.target.value)}
          className={`${inputClass} resize-none text-sm`}
        />
        <p className="text-[11px] text-[var(--muted,#5a7488)] text-right">{about.length} / {MAX_ABOUT_CHARS}</p>
      </div>
      <div className="flex items-center gap-3 rounded-lg bg-[var(--modal-inset,#e6f1f9)] px-3 py-3">
        {avatar(preview, nameText, 44)}
        <div className="min-w-0">
          <p className="font-semibold text-[var(--ink,#0f2733)] truncate">{cleanName(nameText)}</p>
          <p className="text-xs text-[var(--muted,#5a7488)] truncate">{cleanAbout(about) || 'No bio yet'}</p>
        </div>
      </div>
      <p className="text-xs text-[var(--muted,#5a7488)] leading-relaxed">
        Your name, photo and bio make up your public Nostr profile, and the boosts you send are public too.
      </p>
      {errorLine()}
      {backRow(() => setStep('photo'), 'Create account', createAccount)}
    </div>
  )

  const renderBusy = () => (
    <div className="py-10 flex flex-col items-center gap-4 text-center" aria-live="polite">
      <span className="w-8 h-8 rounded-full border-2 border-[var(--brand,#00aff0)] border-t-transparent animate-spin" />
      <p className="text-sm text-[var(--ink,#0f2733)]">{busyLine || 'One moment…'}</p>
    </div>
  )

  const storageWarning = () => (
    <>
      {account?.storage === 'tab' && (
        <p className="text-sm text-[var(--warn,#b45309)] leading-relaxed rounded-lg bg-[var(--modal-inset,#e6f1f9)] px-3 py-2">
          This browser will not remember the account after this tab closes (a private window, or
          site storage turned off). Save the backup now.
        </p>
      )}
      {account?.storage === 'none' && (
        <p className="text-sm text-[var(--danger,#b3261e)] leading-relaxed rounded-lg bg-[var(--modal-inset,#e6f1f9)] px-3 py-2">
          This browser refused to store the account, so it lasts only while this page is open.
          Save the backup now, or the account is lost when you leave.
        </p>
      )}
    </>
  )

  const renderProtect = () => (
    <div className="space-y-5">
      {progress()}
      <div className="space-y-2">
        <h2 className={headingClass}>{backupOnly ? 'Back Up Your Nostr Key' : 'Protect Your Nostr Key'}</h2>
      </div>
      <div className={noteBoxClass}>
        Your account is a Nostr key. Its public half is your address; its secret half, the{' '}
        <strong>secret key</strong> (nsec), is what proves you are you. It is a private key, not a
        password: it can&rsquo;t be reset or changed, anyone who has it can use your account, and
        OnlyBoosts keeps no copy. This browser holds it for now. The backup is how you keep it.
      </div>
      {storageWarning()}
      <p className={leadClass}>
        Choose a backup password. It locks the backup, so a lost sheet or file is no use to whoever finds it.
      </p>
      <div className="space-y-3">
        <div className="space-y-1">
          <label htmlFor="ob-backup-pw" className="block text-sm text-[var(--muted,#5a7488)]">Backup password</label>
          <input id="ob-backup-pw" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" className={inputClass} />
        </div>
        <div className="space-y-1">
          <label htmlFor="ob-backup-pw2" className="block text-sm text-[var(--muted,#5a7488)]">Type it again</label>
          <input
            id="ob-backup-pw2"
            type="password"
            value={password2}
            onChange={(e) => setPassword2(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') lockBackup() }}
            autoComplete="new-password"
            className={inputClass}
          />
        </div>
        <p className="text-xs text-[var(--warn,#b45309)] leading-relaxed">
          Write the password down somewhere apart from the backup. Forget it and the backup can&rsquo;t
          be opened; nobody can reset it.
        </p>
      </div>
      {errorLine()}
      {confirmSkip && !backedUp && (
        <div className="rounded-lg border border-[var(--warn,#b45309)] bg-[var(--modal-inset,#e6f1f9)] p-3 space-y-3">
          <p className="text-sm text-[var(--ink,#0f2733)] leading-relaxed">
            Leave without a backup? Clearing this browser&rsquo;s data or losing this device would
            lose the account for good. You can back up later from your account menu.
          </p>
          <div className="flex gap-3">
            <button type="button" onClick={() => setConfirmSkip(false)} className={`${primaryClass} flex-1 py-2.5 text-sm`}>Stay and back up</button>
            <button type="button" onClick={requestClose} className={`${ghostClass} py-2.5 text-sm`}>Leave anyway</button>
          </div>
        </div>
      )}
      <button type="button" onClick={lockBackup} disabled={locking || !password || !password2} className={primaryClass}>
        {locking ? 'Locking…' : 'Lock my backup'}
      </button>
      <p className="text-center">
        <button type="button" onClick={choosePlain} disabled={locking} className="bg-transparent p-0 text-xs text-[var(--muted,#5a7488)] underline underline-offset-2">
          Back up without a password instead
        </button>
      </p>
    </div>
  )

  const renderSave = () => (
    <div className="space-y-4">
      {progress()}
      <div className="space-y-1.5">
        <h2 className={headingClass}>Save Your Backup</h2>
        <p className={leadClass}>
          {plainMode
            ? 'This is your secret key itself, with no password; anyone who finds it can use your account.'
            : 'Locked with your password. Keep it in more than one place.'}
        </p>
      </div>
      {storageWarning()}
      <div className="space-y-2">
        <button type="button" onClick={downloadSheet} className={primaryClass}>
          {plainMode ? 'Download backup sheet (no password)' : 'Download backup sheet'}
        </button>
        {driveOn && !plainMode && (
          <button type="button" onClick={backupToDrive} disabled={driveBusy} className={secondaryClass}>
            {driveBusy ? 'Saving to Google Drive…' : 'Save to Google Drive'}
          </button>
        )}
        <div className="flex gap-3">
          <button type="button" onClick={() => copyText(code, 'code')} className={`${ghostClass} flex-1 py-2.5 text-sm`}>
            {copied === 'code' ? 'Copied' : plainMode ? 'Copy secret key' : 'Copy locked key'}
          </button>
          <button type="button" onClick={() => setShowCode((v) => !v)} className={`${ghostClass} py-2.5 text-sm`}>
            {showCode ? 'Hide' : 'Show'}
          </button>
        </div>
      </div>
      {showCode && code && codeBlock(code)}
      {saved.sheet && checkLine('Backup sheet downloaded.')}
      {saved.drive && checkLine('Saved to Google Drive, in a hidden app folder that only OnlyBoosts can open.')}
      {backedUp && !saved.sheet && !saved.drive && checkLine('Backup taken. Keep it somewhere only you can reach.')}

      <div className="space-y-2 pt-4 border-t border-[var(--modal-line,#b9d4e6)]">
        <p className="text-xs text-[var(--muted,#5a7488)] leading-relaxed">
          <strong className="font-semibold text-[var(--ink,#0f2733)]">Keep Your Key in a Signer App.</strong>{' '}
          It holds your key and logs you in to other Nostr apps without pasting it. For this device:
        </p>
        {storeList(signersFor(platform))}
        {!plainMode && (
          <div className="space-y-2">
            <p className="text-xs text-[var(--muted,#5a7488)] leading-relaxed">
              Signer apps ask for the unlocked secret key (nsec).
            </p>
            <div className="flex gap-3">
              <button type="button" onClick={() => setShowPlain((v) => !v)} className={`${ghostClass} flex-1 py-2 text-xs`}>
                {showPlain ? 'Hide secret key' : 'Show secret key (nsec)'}
              </button>
              <button type="button" onClick={() => copyText(plainCode, 'plain')} className={`${ghostClass} py-2 text-xs`}>
                {copied === 'plain' ? 'Copied' : 'Copy'}
              </button>
            </div>
            {showPlain && (
              <>
                <p className="text-xs text-[var(--warn,#b45309)]">This is the unlocked key. Anyone who sees it can use your account.</p>
                {codeBlock(plainCode)}
              </>
            )}
          </div>
        )}
      </div>

      {errorLine()}
      {confirmSkip && !backedUp && (
        <div className="rounded-lg border border-[var(--warn,#b45309)] bg-[var(--modal-inset,#e6f1f9)] p-3 space-y-3">
          <p className="text-sm text-[var(--ink,#0f2733)] leading-relaxed">
            Without a backup, clearing this browser&rsquo;s data or losing this device loses the
            account for good, with its boosts and favorites. You can back up later from your account menu.
          </p>
          <div className="flex gap-3">
            <button type="button" onClick={downloadSheet} disabled={!code} className={`${primaryClass} flex-1 py-2.5 text-sm`}>Back up now</button>
            <button type="button" onClick={() => setStep('wallet')} className={`${ghostClass} py-2.5 text-sm`}>Skip anyway</button>
          </div>
        </div>
      )}
      {!confirmSkip && (
        <div className="flex gap-3">
          {!backupOnly && <button type="button" onClick={() => setStep('protect')} className={ghostClass}>Back</button>}
          <button type="button" onClick={leaveSave} className={backedUp ? `${primaryClass} flex-1` : `${ghostClass} flex-1`}>
            {backupOnly ? 'Done' : backedUp ? 'Continue' : 'Skip for now'}
          </button>
        </div>
      )}
      {/* The sheet's QR, drawn off-screen for the PDF writer to read. */}
      <div ref={qrHolderRef} className="hidden" aria-hidden="true">
        {code && <QRCodeSVG value={code} level="M" />}
      </div>
    </div>
  )

  const walletSaved = walletSnap.connected && !walletSnap.sessionOnly
  const usingStarter = walletSnap.connected && walletSnap.kind === 'spark'

  const chevron = (open) => (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}><path d="M6 9l6 6 6-6" /></svg>
  )

  const ownWalletForm = () => (
    <div className="space-y-2">
      {weblnHere && (
        <button type="button" onClick={connectWeblnHere} disabled={walletBusy} className={primaryClass}>
          Use my browser extension
        </button>
      )}
      <label htmlFor="ob-nwc-uri" className="block text-sm text-[var(--muted,#5a7488)]">Connection string (Nostr Wallet Connect)</label>
      <textarea
        id="ob-nwc-uri"
        rows={2}
        value={nwcUri}
        onChange={(e) => setNwcUri(e.target.value)}
        placeholder="nostr+walletconnect://…"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        className={`${inputClass} font-mono text-xs`}
      />
      <button type="button" onClick={connectNwcHere} disabled={walletBusy || !nwcUri.trim()} className={weblnHere ? secondaryClass : primaryClass}>
        {walletBusy ? 'Connecting…' : 'Connect wallet'}
      </button>
      {walletSnap.connected && walletSnap.sessionOnly && (
        <p className="text-xs text-[var(--muted,#5a7488)] leading-relaxed">
          The wallet you connected before signing up lasts this tab only. Paste its connection string here to keep it.
        </p>
      )}
      <button
        type="button"
        onClick={() => setWalletListOpen((v) => !v)}
        aria-expanded={walletListOpen}
        className="inline-flex items-center gap-1 bg-transparent p-0 text-xs text-[var(--brand-dd,#0a6fa8)] hover:text-[var(--brand-ddd,#095e90)]"
      >
        Wallets you can connect {chevron(walletListOpen)}
      </button>
      {walletListOpen && (
        <div className="space-y-2">
          <p className="text-xs text-[var(--muted,#5a7488)] leading-relaxed">
            Each gives you a connection string: find Nostr Wallet Connect (or NWC) in the wallet, create a connection, and paste it above.
          </p>
          <p className="text-xs font-semibold text-[var(--ink,#0f2733)] pt-1">Pays Every Split</p>
          {storeList(WALLETS_EVERY_SPLIT)}
          <p className="text-xs font-semibold text-[var(--ink,#0f2733)] pt-1">Quick to Start</p>
          <p className="text-xs text-[var(--muted,#5a7488)] leading-relaxed">
            These may not pay a split sent to a node address, which some podcasts use.
          </p>
          {storeList(WALLETS_QUICK_START)}
        </div>
      )}
    </div>
  )

  // ⚠️ THE STARTER WALLET COMES FIRST HERE, because a newcomer has no wallet
  // (Reed, 2026-11-28; docs/onboarding.md "The Starter Wallet"). It is named a
  // starter wallet everywhere, and what it cannot do is said before it is made.
  const renderWallet = () => (
    <div className="space-y-4">
      {progress()}
      <div className="space-y-1.5">
        <h2 className={headingClass}>Connect a Wallet</h2>
        <p className={leadClass}>
          Boosts are paid from a Lightning wallet. Start with a starter wallet here, or connect one of your own.
        </p>
      </div>

      {walletSaved && !usingStarter ? (
        checkLine(walletSnap.alias ? `Wallet connected: ${walletSnap.alias}.` : 'Wallet connected.')
      ) : (
        <>
          <section className="rounded-xl border border-[var(--brand,#00aff0)] bg-[var(--modal-field,#ffffff)] p-4 space-y-3">
            <p className="text-sm font-semibold text-[var(--ink,#0f2733)]">Starter Wallet</p>
            {usingStarter ? (
              <StarterWalletPanel pubkey={account?.pubkey} purpose="fund" />
            ) : (
              <>
                {checkList([
                  'Ready in seconds, inside OnlyBoosts. Your backup sheet recovers it.',
                  'Pays most splits. A split sent to a node address needs a wallet of your own.',
                  'Move your sats to a wallet of your own whenever you are ready.',
                ])}
                {starter.starterAvailable() ? (
                  <button type="button" onClick={makeStarterHere} disabled={starterBusy || walletBusy} className={primaryClass}>
                    {starterBusy ? 'Opening your starter wallet…' : 'Make a starter wallet'}
                  </button>
                ) : (
                  <p className="text-xs text-[var(--muted,#5a7488)]">The starter wallet does not work in Firefox yet. Connect a wallet of your own below, or make one later in another browser.</p>
                )}
              </>
            )}
          </section>

          <div className="space-y-2">
            <button
              type="button"
              onClick={() => setOwnWalletOpen((v) => !v)}
              aria-expanded={ownWalletOpen}
              className="w-full flex items-center justify-between gap-2 py-2.5 px-4 rounded-lg bg-transparent border border-[var(--modal-line,#b9d4e6)] text-sm text-[var(--ink,#0f2733)] hover:bg-[var(--modal-inset,#e6f1f9)] transition-colors"
            >
              <span>{usingStarter ? 'Use a wallet of your own instead' : 'Connect a wallet of your own'}</span>
              {chevron(ownWalletOpen)}
            </button>
            {ownWalletOpen && ownWalletForm()}
          </div>
        </>
      )}
      {walletError && <p className="text-sm text-[var(--danger,#b3261e)]" role="alert">{walletError}</p>}

      <div className="flex gap-3">
        <button type="button" onClick={() => setStep('save')} disabled={walletBusy || starterBusy} className={ghostClass}>Back</button>
        <button type="button" onClick={() => setStep('done')} disabled={walletBusy || starterBusy} className={walletSnap.connected ? `${primaryClass} flex-1` : `${ghostClass} flex-1`}>
          {walletSnap.connected ? 'Continue' : 'Skip for now'}
        </button>
      </div>
    </div>
  )

  const renderDone = () => (
    <div className="space-y-5">
      <div className="flex flex-col items-center text-center gap-3 pt-2">
        {avatar(account?.user?.profile?.image || picture || preview, account?.name || nameText, 80)}
        <div className="space-y-1">
          <h2 className={headingClass}>Your Nostr Account Is Ready</h2>
          <p className="font-semibold text-[var(--ink,#0f2733)]">{account?.name || cleanName(nameText)}</p>
        </div>
      </div>
      {/* Two short lines, not a paragraph (Reed: "no one's going to read that
          in like paragraph format"). */}
      {checkList([
        'Your boosts on OnlyBoosts now go out under this account.',
        'It is a Nostr account, so it logs you in to other apps that support Nostr.',
      ], 'text-sm')}

      {/* The apps that share the favorites list, named by the protocol they
          implement (Reed, 2026-11-28): not "Companion App", never agreed with
          Chad, and not "Other PC 2.0 Favorites Apps", which read as people's
          favorite apps. Kind 10333 is the event the PC 2.0 Favorites spec
          defines; "compatible" says these apps speak it, as OnlyBoosts does. */}
      <section className="rounded-xl border border-[var(--brand,#00aff0)] bg-[var(--modal-field,#ffffff)] p-4 space-y-4">
        <span className="inline-block rounded-full bg-[var(--brand-tint,rgba(0,175,240,0.12))] text-[var(--brand-dd,#0a6fa8)] text-[11px] font-bold uppercase tracking-wider px-2.5 py-1">
          Kind 10333 Compatible
        </span>
        <div className="space-y-3">
          {favoritesAppsFor(platform).map((a) => <div key={a.href}>{storeRow(a, 56)}</div>)}
        </div>
        <div className="pt-3 border-t border-[var(--modal-line,#b9d4e6)]">
          {checkList(FAVORITES_APP_POINTS)}
        </div>
        <p className="text-xs text-[var(--muted,#5a7488)] leading-snug">
          Log in there with a signer app, such as the one the backup step named for this device.
        </p>
      </section>

      <section className="space-y-1">
        <h3 className={subheadingClass}>Other Apps With Nostr Login</h3>
        {storeList(MORE_APPS)}
      </section>

      <button type="button" onClick={close} className={primaryClass}>Done</button>
    </div>
  )

  const renderRestore = () => (
    <div className="space-y-5">
      <div className="space-y-2">
        <h2 className={headingClass}>Log In With Your Backup</h2>
        <p className={leadClass}>
          Type or paste the Nostr key from your backup: the locked key (ncryptsec1…) or the secret
          key (nsec1…). The spaces between groups do not matter.
        </p>
      </div>
      <div className="space-y-1">
        <label htmlFor="ob-restore-code" className="block text-sm text-[var(--muted,#5a7488)]">Your Nostr key</label>
        <textarea
          id="ob-restore-code"
          value={codeInput}
          rows={4}
          onChange={(e) => setCodeInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); checkCode() } }}
          placeholder="ncryptsec1… or nsec1…"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className={`${inputClass} font-mono text-sm resize-none`}
        />
      </div>
      {errorLine()}
      <button type="button" onClick={checkCode} disabled={!codeInput.trim() || working} className={primaryClass}>Continue</button>
      {driveOn && (
        <button type="button" onClick={fromDrive} disabled={working} className={secondaryClass}>
          {driveBusy ? 'Reading Google Drive…' : 'Restore from Google Drive'}
        </button>
      )}
      <div className="pt-1 space-y-2 text-center">
        <p className="text-sm text-[var(--muted,#5a7488)]">
          No account yet?{' '}
          <button type="button" className={linkClass} onClick={() => setStep('name')}>Create one</button>
        </p>
        {onSwitchToLogin && (
          <p className="text-sm text-[var(--muted,#5a7488)]">
            Already use a Nostr app?{' '}
            <button type="button" className={linkClass} onClick={onSwitchToLogin}>Log in with it</button>
          </p>
        )}
      </div>
    </div>
  )

  const renderRestorePassword = () => (
    <div className="space-y-5">
      <div className="space-y-2">
        <h2 className={headingClass}>Unlock Your Backup</h2>
        <p className={leadClass}>
          {driveCandidates
            ? `Found ${driveCandidates.length === 1 ? 'a backup' : `${driveCandidates.length} backups`} in your Google Drive. Enter the backup password you chose when you made it.`
            : 'This key is locked. Enter the backup password you chose when you made it.'}
        </p>
      </div>
      <div className="space-y-1">
        <label htmlFor="ob-restore-pw" className="block text-sm text-[var(--muted,#5a7488)]">Backup password</label>
        <input
          id="ob-restore-pw"
          type="password"
          value={restorePassword}
          onChange={(e) => setRestorePassword(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') unlockRestore() }}
          autoComplete="current-password"
          className={inputClass}
        />
      </div>
      {errorLine()}
      {backRow(() => setStep('restore'), locking ? 'Unlocking…' : 'Unlock', unlockRestore, { disabled: !restorePassword })}
    </div>
  )

  const renderRestoreChoose = () => (
    <div className="space-y-5">
      <div className="space-y-2">
        <h2 className={headingClass}>Choose an Account</h2>
        <p className={leadClass}>That password opens more than one backup in this Drive.</p>
      </div>
      <ul className="space-y-2 list-none m-0 p-0">
        {(choices || []).map((c) => {
          const n = c.profile?.displayName || c.profile?.name || 'Unnamed account'
          return (
            <li key={c.pubkey}>
              <button
                type="button"
                onClick={() => { setRestoring(c); setStep('restore-confirm') }}
                className="w-full flex items-center gap-3 rounded-lg border border-[var(--modal-line,#b9d4e6)] bg-[var(--modal-field,#ffffff)] px-3 py-3 text-left hover:border-[var(--brand,#00aff0)] transition-colors"
              >
                {avatar(c.profile?.image || '', n, 40)}
                <span className="min-w-0">
                  <span className="block font-semibold text-[var(--ink,#0f2733)] truncate">{n}</span>
                  <span className="block text-xs text-[var(--muted,#5a7488)] font-mono truncate">{`${c.npub.slice(0, 12)}…${c.npub.slice(-6)}`}</span>
                </span>
              </button>
            </li>
          )
        })}
      </ul>
      <button type="button" onClick={() => setStep('restore')} className={`${ghostClass} w-full`}>Back</button>
    </div>
  )

  const renderRestoreConfirm = () => {
    const p = restoring?.profile
    const n = p?.displayName || p?.name || ''
    return (
      <div className="space-y-5">
        <div className="space-y-2">
          <h2 className={headingClass}>Is This Your Account?</h2>
          <p className={leadClass}>
            {n
              ? 'This is the Nostr account the key opens.'
              : 'The key is valid, but no profile was found for it yet. That is normal for an account that has never published one.'}
          </p>
        </div>
        <div className="flex items-center gap-4 rounded-lg bg-[var(--modal-inset,#e6f1f9)] px-4 py-4">
          {avatar(p?.image || '', n, 56)}
          <div className="min-w-0">
            <p className="font-semibold text-[var(--ink,#0f2733)] truncate">{n || 'Unnamed account'}</p>
            <p className="text-xs text-[var(--muted,#5a7488)] font-mono truncate">{restoring?.npub ? `${restoring.npub.slice(0, 12)}…${restoring.npub.slice(-6)}` : ''}</p>
          </div>
        </div>
        <p className="text-xs text-[var(--muted,#5a7488)] leading-relaxed">
          This browser will keep you logged in until you sign out from the account menu.
        </p>
        {errorLine()}
        {backRow(() => { setRestoring(null); setStep('restore') }, 'Log in', restoreAccount)}
      </div>
    )
  }

  const body = () => {
    switch (step) {
      case 'name': return renderName()
      case 'photo': return renderPhoto()
      case 'about': return renderAbout()
      case 'creating':
      case 'restoring': return renderBusy()
      case 'protect': return renderProtect()
      case 'save': return renderSave()
      case 'wallet': return renderWallet()
      case 'done': return renderDone()
      case 'restore': return renderRestore()
      case 'restore-password': return renderRestorePassword()
      case 'restore-choose': return renderRestoreChoose()
      case 'restore-confirm': return renderRestoreConfirm()
      default: return null
    }
  }

  const restoreSteps = step === 'restore' || step === 'restore-password' || step === 'restore-choose' || step === 'restore-confirm'

  return (
    // Same stacking as LoginModal (z-[80]), above an open boost modal, which
    // is where a sign-up started from the boost's Log in button lands.
    // ⚠️ NO CLOSE ON A SCRIM CLICK: a stray tap beside the card would throw
    // away a name, a photo and a bio. The X and Escape still close.
    //
    // ⚠️ THE CARD'S MAX HEIGHT IS THE VIEWPORT LESS THE OVERLAY'S PADDING AND
    // THE CARD'S MARGINS (phone: pt-16 + pb-3; wider: p-4 + my-8), so a tall
    // step scrolls inside the card and the overlay never scrolls behind it.
    // It used to allow 100dvh - 2rem inside 6.75rem of padding and margin, so
    // on a phone the card and the overlay both scrolled (Reed, 2026-11-28).
    <div
      className={`fixed inset-0 bg-[var(--scrim,rgba(11,58,82,0.55))] flex items-start sm:items-center justify-center z-[80] p-3 pt-16 sm:p-4 overflow-y-auto overflow-x-hidden transition-opacity duration-200 ${visible ? 'opacity-100' : 'opacity-0'}`}
      role="dialog"
      aria-modal="true"
      aria-label={restoreSteps ? 'Log in with your backup' : 'Create a Nostr account'}
    >
      <div
        className={`relative bg-[var(--modal-bg,#f4fafd)] border border-[var(--modal-line,#b9d4e6)] rounded-lg shadow-[0_24px_60px_-12px_rgba(11,58,82,0.28),0_0_0_1px_rgba(11,58,82,0.06)] w-full max-w-md my-0 sm:my-8 max-h-[calc(100dvh-4.75rem)] sm:max-h-[calc(100dvh-6rem)] flex flex-col overflow-hidden transition-[opacity,transform] duration-200 ${visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2'}`}
      >
        <button
          type="button"
          onClick={close}
          disabled={working}
          className="absolute top-3 right-3 z-10 bg-transparent text-[var(--muted,#5a7488)] hover:text-[var(--ink,#0f2733)] transition-colors disabled:opacity-30"
          aria-label="Close"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="6" y1="6" x2="18" y2="18" />
            <line x1="18" y1="6" x2="6" y2="18" />
          </svg>
        </button>
        <div className="px-5 py-6 sm:px-6 sm:py-7 flex-1 min-h-0 overflow-y-auto overscroll-contain">
          {body()}
        </div>
      </div>
    </div>
  )
}

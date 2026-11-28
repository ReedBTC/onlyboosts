/**
 * OnboardingModal — sign up for an OnlyBoosts account, or log back in to one
 * with its backup. Since 2026-11-28; docs/onboarding.md is the authority.
 *
 * The order is Sidecar's (dmnyc/sidecar), which Reed picked: name, photo,
 * bio, then the backup, so the backup sheet carries the name the member
 * just chose. Photo and bio are optional and publish only when filled in.
 * The wallet step Sidecar ends on is deliberately not here yet (Reed,
 * 2026-11-28: "let's hold off on the wallet").
 *
 * ⚠️ NO NOSTR VOCABULARY ON THE WAY IN. Sign up, log in, account, backup.
 * The person this is for came to boost a podcast; the key is how their
 * account works, not something they need to learn before they have one.
 * The backup sheet's footnote is the one place the word appears, for the
 * reader who later meets another Nostr app.
 *
 * ⚠️ THE ACCOUNT EXISTS FROM THE MOMENT "Create account" IS PRESSED, NOT
 * BEFORE. Until then the key lives only in this component (it signs the
 * photo upload and nothing else), and closing the modal discards it. After
 * it, the key is kept under the browser lock, the session is saved, and the
 * profile is published; closing the modal at the backup step therefore
 * FINISHES the sign-up rather than cancelling it, and `onFinish` is how the
 * host learns of the account. The host holds the site's sign-in until then,
 * so nothing reacts to the new login (the favorites offer, a feed repaint)
 * while the member is still reading the backup step.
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
  newAccountKey, backupCodeOf, decodeBackupCode, keepAccountKey, saveAccountMeta,
  markBackedUp, isBackedUp, cleanName, cleanAbout, signNewAccountEvents,
  queueUnpublished, backupFileName, MAX_NAME_CHARS, MAX_ABOUT_CHARS,
} from '../lib/localAccount.js'
import { buildBackupSheet, qrFromSvg, groupCode, downloadBytes } from '../lib/backupSheet.js'
import { lockBodyScroll, unlockBodyScroll } from '../lib/scrollLock.js'
import { useModalTransition } from '../lib/useModalTransition.js'
import { withTimeout } from '../lib/utils.js'

const SIGNUP_STEPS = ['name', 'photo', 'about', 'backup']

const inputClass = 'w-full px-4 py-3 rounded-lg bg-[var(--modal-field,#ffffff)] border border-[var(--modal-line,#b9d4e6)] text-[var(--ink,#0f2733)] placeholder-[var(--muted,#5a7488)] focus:outline-none focus:border-[var(--brand,#00aff0)] focus:ring-2 focus:ring-[var(--brand-ring,rgba(0,175,240,0.32))]'
const primaryClass = 'w-full py-3 px-4 rounded-lg bg-[var(--brand-dd,#0a6fa8)] hover:bg-[var(--brand-ddd,#095e90)] disabled:opacity-40 disabled:cursor-not-allowed text-white font-semibold transition-colors'
const secondaryClass = 'w-full py-3 px-4 rounded-lg bg-[var(--modal-inset,#e6f1f9)] hover:bg-[var(--brand-tint,rgba(0,175,240,0.12))] text-[var(--brand-dd,#0a6fa8)] font-semibold transition-colors border border-[var(--brand,#00aff0)] disabled:opacity-40 disabled:cursor-not-allowed'
const ghostClass = 'py-3 px-4 rounded-lg bg-transparent border border-[var(--modal-line,#b9d4e6)] text-[var(--ink,#0f2733)] font-medium hover:bg-[var(--modal-inset,#e6f1f9)] transition-colors disabled:opacity-40'
const linkClass = 'bg-transparent p-0 text-sm text-[var(--brand-dd,#0a6fa8)] underline underline-offset-2 hover:text-[var(--brand-ddd,#095e90)]'
const headingClass = "text-xl font-semibold text-[var(--ink,#0f2733)] font-[family-name:var(--font-display,'Playfair_Display',Georgia,serif)]"
const leadClass = 'text-sm text-[var(--muted,#5a7488)] leading-relaxed'

/**
 * @param {object} p
 * @param {'name'|'restore'|'backup'} [p.startAt]
 * @param {string} [p.suggestedName]  the name typed in the boost modal, if any
 * @param {object} [p.existing]       for startAt 'backup': { pubkey, npub, name, secret, createdAt }
 * @param {(user: object|null, how: string) => void} p.onFinish  called once, on close
 * @param {() => void} [p.onSwitchToLogin]
 */
export default function OnboardingModal({ startAt = 'name', suggestedName = '', existing = null, onFinish, onSwitchToLogin }) {
  const [step, setStep] = useState(startAt)
  const [nameText, setNameText] = useState(() => cleanName(suggestedName))
  const [about, setAbout] = useState('')
  const [picture, setPicture] = useState('')
  const [preview, setPreview] = useState('')
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState('')
  const [busyLine, setBusyLine] = useState('')
  // The account once it exists: { user, pubkey, npub, secret, storage }.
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
  const [showCode, setShowCode] = useState(false)
  const [copied, setCopied] = useState(false)
  const [confirmSkip, setConfirmSkip] = useState(false)
  // Restore: the pasted code and the account it opens.
  const [codeInput, setCodeInput] = useState('')
  const [restoring, setRestoring] = useState(null)   // { secret, pubkey, npub, profile }

  // The new account's key, made once and only when first needed (the photo
  // upload or the create press). A Back press never makes a second one.
  const keyRef = useRef(null)
  const qrHolderRef = useRef(null)
  const fileRef = useRef(null)
  const nameRef = useRef(null)
  const finishedRef = useRef(false)

  const committed = !!account
  const working = step === 'creating' || step === 'restoring' || uploading

  function finish(how) {
    if (finishedRef.current) return
    finishedRef.current = true
    onFinish(account?.user || null, how)
  }
  // Closing is cancelling before the account exists, finishing after.
  const { visible, requestClose } = useModalTransition(() => finish(committed ? 'closed' : 'cancelled'))
  function close() {
    if (working) return
    // The X on an unbacked-up sign-up asks once, the same as "Skip for now".
    if (step === 'backup' && startAt !== 'backup' && !backedUp && !confirmSkip) {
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

  function removePhoto() {
    setPicture('')
    setPreview('')
  }

  // ── Create ─────────────────────────────────────────────────────────────
  async function createAccount() {
    const n = cleanName(nameText)
    if (!n) { setStep('name'); return }
    const key = accountKey()
    const a = cleanAbout(about)
    setStep('creating')
    setBusyLine('Saving your account in this browser…')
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
    setBusyLine('Publishing your profile…')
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
    setStep('backup')
  }

  // ── Backup ─────────────────────────────────────────────────────────────
  const code = account?.secret ? backupCodeOf(account.secret) : ''

  function noteBackedUp() {
    if (!account) return
    markBackedUp(account.pubkey)
    setBackedUp(true)
    setConfirmSkip(false)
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
      downloadBytes(bytes, backupFileName(account.name))
      noteBackedUp()
    } catch (err) {
      console.warn('[onboarding] sheet failed', err)
      setError('The backup sheet could not be made in this browser. Copy the backup code instead and keep it somewhere private.')
    }
  }

  async function copyCode() {
    setError('')
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      setTimeout(() => setCopied(false), 2500)
      noteBackedUp()
    } catch {
      setShowCode(true)
      setError('Copying is blocked here. The code is shown below; select it and copy it by hand.')
    }
  }

  function leaveBackup() {
    if (startAt === 'backup') { close(); return }
    if (!backedUp && !confirmSkip) { setConfirmSkip(true); return }
    setStep('done')
  }

  // ── Restore ────────────────────────────────────────────────────────────
  async function checkCode() {
    setError('')
    let decoded
    try { decoded = decodeBackupCode(codeInput) } catch (err) {
      setError(err.message)
      return
    }
    setStep('restoring')
    setBusyLine('Looking up the account…')
    let profile = null
    try {
      const ndk = getNDK()
      await connectAndWait(ndk)
      const u = await fetchUserProfile(ndk, decoded.pubkey)
      profile = u?.profile || null
    } catch {}
    setRestoring({ ...decoded, profile })
    setBusyLine('')
    setStep('restore-confirm')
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

  // ── Steps ──────────────────────────────────────────────────────────────
  const renderName = () => (
    <div className="space-y-5">
      {progress()}
      <div className="space-y-2">
        <h2 className={headingClass}>Create Your Account</h2>
        <p className={leadClass}>
          Your name appears on the boosts you send and on your page. You can change it later.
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
          Already have an account?{' '}
          <button type="button" className={linkClass} onClick={() => setStep('restore')}>Log in with your backup</button>
        </p>
        {onSwitchToLogin && (
          <p className="text-sm text-[var(--muted,#5a7488)]">
            Using another Nostr app?{' '}
            <button type="button" className={linkClass} onClick={onSwitchToLogin}>Log in with Nostr</button>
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
        <p className={leadClass}>Optional. A picture helps people recognize you on the boards and in replies.</p>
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
            <button type="button" onClick={removePhoto} className="bg-transparent p-0 text-xs text-[var(--muted,#5a7488)] underline underline-offset-2">Remove</button>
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
        <p className={leadClass}>Optional. A line or two for your page, such as the shows you never miss.</p>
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
        Your name, photo and bio are public, like the boosts you send.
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

  const renderBackup = () => (
    <div className="space-y-5">
      {progress()}
      <div className="space-y-2">
        <h2 className={headingClass}>{startAt === 'backup' ? 'Back Up Your Account' : 'Save Your Backup'}</h2>
        <p className={leadClass}>
          Your account is kept in this browser. To log in anywhere else, or here again if this
          browser&rsquo;s data is ever cleared, you will need its backup. OnlyBoosts keeps no copy
          and cannot recover it for you.
        </p>
      </div>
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
      <div className="space-y-2">
        <button type="button" onClick={downloadSheet} className={primaryClass}>Download backup sheet</button>
        <p className="text-xs text-[var(--muted,#5a7488)] text-center">
          A one-page PDF with your backup code. Print it, or keep the file somewhere private.
        </p>
      </div>
      <div className="flex gap-3">
        <button type="button" onClick={copyCode} className={`${secondaryClass} flex-1 py-2.5 text-sm`}>
          {copied ? 'Copied' : 'Copy backup code'}
        </button>
        <button type="button" onClick={() => setShowCode((v) => !v)} className={`${ghostClass} py-2.5 text-sm`}>
          {showCode ? 'Hide code' : 'Show code'}
        </button>
      </div>
      {showCode && (
        <div className="rounded-lg border border-[var(--modal-line,#b9d4e6)] bg-[var(--modal-field,#ffffff)] p-4 flex flex-col sm:flex-row items-center gap-4">
          <div className="bg-white p-2 rounded shrink-0">
            <QRCodeSVG value={code} size={132} level="M" />
          </div>
          <div className="font-mono text-sm text-[var(--ink,#0f2733)] leading-7 select-all break-all">
            {groupCode(code).map((l) => <div key={l}>{l}</div>)}
          </div>
        </div>
      )}
      {backedUp && (
        <p className="text-sm text-[var(--ok,#0b7a4b)] flex items-center gap-2">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7" /></svg>
          Backup saved. Keep it somewhere only you can reach.
        </p>
      )}
      {errorLine()}
      {confirmSkip && !backedUp && (
        <div className="rounded-lg border border-[var(--warn,#b45309)] bg-[var(--modal-inset,#e6f1f9)] p-3 space-y-3">
          <p className="text-sm text-[var(--ink,#0f2733)] leading-relaxed">
            Without a backup, clearing this browser&rsquo;s data or losing this device loses the
            account, along with its boosts and stats. You can back up later from your account menu.
          </p>
          <div className="flex gap-3">
            <button type="button" onClick={downloadSheet} className={`${primaryClass} flex-1 py-2.5 text-sm`}>Back up now</button>
            <button type="button" onClick={() => setStep('done')} className={`${ghostClass} py-2.5 text-sm`}>Skip anyway</button>
          </div>
        </div>
      )}
      {!confirmSkip && (
        <button type="button" onClick={leaveBackup} className={backedUp ? primaryClass : `${ghostClass} w-full`}>
          {startAt === 'backup' ? 'Done' : backedUp ? 'Continue' : 'Skip for now'}
        </button>
      )}
      {/* The sheet's QR, drawn off-screen for the PDF writer to read. */}
      <div ref={qrHolderRef} className="hidden" aria-hidden="true">
        {code && <QRCodeSVG value={code} level="M" />}
      </div>
    </div>
  )

  const renderDone = () => (
    <div className="space-y-5 text-center">
      <div className="flex justify-center pt-2">{avatar(account?.user?.profile?.image || picture || preview, account?.name || nameText, 88)}</div>
      <div className="space-y-2">
        <h2 className={headingClass}>Welcome to OnlyBoosts</h2>
        <p className="font-semibold text-[var(--ink,#0f2733)]">{account?.name || cleanName(nameText)}</p>
        <p className={leadClass}>
          Your boosts now go out under this name, and the favorites and wallet you set up are saved
          to this account. The account menu at the top of the page holds your backup.
        </p>
      </div>
      <button type="button" onClick={close} className={primaryClass}>Done</button>
    </div>
  )

  const renderRestore = () => (
    <div className="space-y-5">
      <div className="space-y-2">
        <h2 className={headingClass}>Log In With Your Backup</h2>
        <p className={leadClass}>
          Type or paste the backup code from your backup sheet. It starts with nsec1, and the
          spaces between groups do not matter.
        </p>
      </div>
      <div className="space-y-1">
        <label htmlFor="ob-restore-code" className="block text-sm text-[var(--muted,#5a7488)]">Backup code</label>
        <textarea
          id="ob-restore-code"
          value={codeInput}
          rows={3}
          onChange={(e) => setCodeInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); checkCode() } }}
          placeholder="nsec1…"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className={`${inputClass} font-mono text-sm resize-none`}
        />
      </div>
      {errorLine()}
      <button type="button" onClick={checkCode} disabled={!codeInput.trim()} className={primaryClass}>Continue</button>
      <div className="pt-1 space-y-2 text-center">
        <p className="text-sm text-[var(--muted,#5a7488)]">
          No account yet?{' '}
          <button type="button" className={linkClass} onClick={() => setStep('name')}>Create one</button>
        </p>
        {onSwitchToLogin && (
          <p className="text-sm text-[var(--muted,#5a7488)]">
            Using another Nostr app?{' '}
            <button type="button" className={linkClass} onClick={onSwitchToLogin}>Log in with Nostr</button>
          </p>
        )}
      </div>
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
              ? 'This is the account the backup code opens.'
              : 'The code is valid, but no profile was found for it yet. That is normal for an account that has never published one.'}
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
      case 'backup': return renderBackup()
      case 'done': return renderDone()
      case 'restore': return renderRestore()
      case 'restore-confirm': return renderRestoreConfirm()
      default: return null
    }
  }

  return (
    // Same stacking as LoginModal (z-[80]), above an open boost modal, which
    // is where a sign-up started from the boost's Log in button lands.
    // ⚠️ NO CLOSE ON A SCRIM CLICK: a stray tap beside the card would throw
    // away a name, a photo and a bio. The X and Escape still close.
    <div
      className={`fixed inset-0 bg-[var(--scrim,rgba(11,58,82,0.55))] flex items-start sm:items-center justify-center z-[80] p-3 pt-16 sm:p-4 overflow-y-auto overflow-x-hidden transition-opacity duration-200 ${visible ? 'opacity-100' : 'opacity-0'}`}
      role="dialog"
      aria-modal="true"
      aria-label={step === 'restore' || step === 'restore-confirm' ? 'Log in with your backup' : 'Create an account'}
    >
      <div
        className={`relative bg-[var(--modal-bg,#f4fafd)] border border-[var(--modal-line,#b9d4e6)] rounded-lg shadow-[0_24px_60px_-12px_rgba(11,58,82,0.28),0_0_0_1px_rgba(11,58,82,0.06)] w-full max-w-md my-4 sm:my-8 max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden transition-[opacity,transform] duration-200 ${visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2'}`}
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
        <div className="px-6 py-7 flex-1 min-h-0 overflow-y-auto">
          {body()}
        </div>
      </div>
    </div>
  )
}
